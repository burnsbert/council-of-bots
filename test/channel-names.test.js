import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { ChannelSessions } from "../src/channel-sessions.js";
import { channelNames, channelNamePlatform, channelSlotName, MAX_CHANNEL_AGENTS, validateChannelNames, resolveChannelNames } from "../src/channel-names.js";
import { invitationPlatforms } from "../src/notification-instructions.js";
import { readSettings, saveSettings } from "../src/settings.js";
import { startServer } from "../src/server.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-names-"));
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Names and slots" }).channel.id;
  const add = (engine = "codex", extra = {}, managed = false) => c.join(id, { invite: c.channel(id).invite, engine, ...extra }, managed).self;
  return { get c() { return c; }, root, id, add, restart() {
    c.close(); c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  } };
}

test("every invitation platform has ten distinct A-J names without default persona collisions", () => {
  const personaNames = readdirSync(new URL("../persona-templates/", import.meta.url))
    .filter((f) => f.endsWith(".md"))
    .map((f) => readFileSync(new URL(`../persona-templates/${f}`, import.meta.url), "utf8").match(/^name:\s*["']?([^\r\n"']+)/m)?.[1].trim().toLowerCase());
  assert.ok(personaNames.length >= 28);
  assert.ok(personaNames.every(Boolean));
  assert.deepEqual(new Set(Object.keys(channelNames)), new Set(invitationPlatforms.map((p) => p.id)));
  const used = new Set();
  for (const p of invitationPlatforms) {
    assert.equal(channelNamePlatform(p.id), p.id);
    assert.equal(channelNamePlatform(p.urlId), p.id);
    assert.equal(channelNames[p.id].length, MAX_CHANNEL_AGENTS);
    channelNames[p.id].forEach((name, slot) => {
      assert.equal(name[0], String.fromCharCode(65 + slot));
      assert.equal(channelSlotName(p.urlId, slot), name);
      assert.ok(!used.has(name.toLowerCase()), `Repeated name: ${name}`);
      assert.ok(!personaNames.includes(name.toLowerCase()), `Persona collision: ${name}`);
      used.add(name.toLowerCase());
    });
  }
  assert.equal(used.size, 120);
  assert.equal(channelSlotName("unknown platform", 0), "Annabel");
  assert.equal(channelSlotName("constructor", 0), "Annabel");
  assert.equal(channelSlotName("GitHub Copilot CLI", 2), "Colin");
  assert.equal(channelSlotName("Claude Code", 2), "Chloe");
  assert.throws(() => channelSlotName("codex", 10));
});

test("slot is channel-wide, platform supplies name, and ten active agents include the orchestrator", (t) => {
  const { c, id, add } = fixture(t);
  const a = add("codex", {}, true);
  c.orchestrator(id, a.id);
  const b = add("antigravity_cli"), third = add("cursor_ide");
  assert.equal(a.name, "Alex"); assert.equal(a.slotLetter, "A");
  assert.equal(b.name, "Bethany"); assert.equal(b.slotLetter, "B");
  assert.equal(third.name, "Cedric"); assert.equal(third.slotLetter, "C");
  for (let i = 3; i < 10; i++) add();
  assert.equal(c.snapshot(id).channel.maxAgents, 10);
  for (const managed of [false, true]) assert.throws(() => add("claude", {}, managed), (e) => e.status === 409 && /10 active agents/.test(e.message));
  const second = c.create({ title: "Independent capacity" }).channel.id;
  assert.equal(c.join(second, { invite: c.channel(second).invite, engine: "claude" }).self.name, "Alice");
});

test("vacant slots are reused without renaming survivors or leaking a former member's DMs", (t) => {
  const f = fixture(t), { c, id, add } = f;
  const a = add(), b = add(), third = add();
  const old = c.message(id, null, { text: "Old private direction", to: b.name });
  c.leave(id, b.id);
  const replacement = add();
  assert.equal(replacement.name, b.name); assert.equal(replacement.slot, 1);
  assert.notEqual(replacement.id, b.id);
  assert.equal(c.agent(id, third.id).name, "Callum");
  assert.equal(c.resolveRecipient(id, b.name), replacement.id);
  assert.equal(c.message(id, null, { text: "New direction", to: b.name }).recipientId, replacement.id);
  assert.ok(!c.history(id, replacement).events.some((e) => e.id === old.id));
  assert.equal(c.history(id, null).events.find((e) => e.id === old.id).recipientId, b.id);
  f.restart();
  assert.equal(f.c.agent(id, a.id).slot, 0);
  assert.equal(f.c.agent(id, replacement.id).slot, 1);
  assert.equal(f.c.agent(id, third.id).slot, 2);
});

test("automatic platform corrections keep the letter; manual names and history stay intact", (t) => {
  const { c, id, add } = fixture(t);
  const a = add();
  const event = c.message(id, a, { text: "Original author" });
  assert.equal(c.updateIdentity(id, a.id, { engine: "claude_code" }).name, "Alice");
  assert.equal(c.agent(id, a.id).slotLetter, undefined); // Slot letter is a public presentation field.
  assert.equal(c.agent(id, a.id).slot, 0);
  assert.equal(c.history(id, null).events.find((e) => e.id === event.id).payload.author, "Alex");
  c.rename(id, a.id, "Custom");
  assert.equal(c.updateIdentity(id, a.id, { engine: "antigravity" }).name, "Custom");
  const explicit = add("codex", { name: "Other" });
  assert.equal(c.updateIdentity(id, explicit.id, { engine: "claude" }).name, "Other");
});

test("legacy members receive stable slots without being renamed; removed agents do not take a slot", (t) => {
  const f = fixture(t), { c, id, add } = f;
  const a = add("codex", { name: "Legacy" }), b = add("claude", { name: "Old" }), third = add("codex", { name: "Original" });
  c.leave(id, b.id);
  c.run("UPDATE agents SET slot=NULL,autoNamed=0 WHERE channelId=?", id);
  f.restart();
  assert.equal(f.c.agent(id, a.id).name, "Legacy");
  assert.equal(f.c.agent(id, a.id).slot, 0);
  assert.equal(f.c.agent(id, third.id).slot, 1);
  assert.equal(f.add("claude").name, "Chloe");
});

test("managed launches reject full channels before discovery and recheck after asynchronous discovery", async (t) => {
  const { c, root, id, add } = fixture(t);
  for (let i = 0; i < 9; i++) add();
  let resolve, discovered = 0, started = 0;
  const sessions = new ChannelSessions(c, { root, catalog: { resolve: () => {
    discovered++;
    return new Promise((r) => { resolve = r; });
  } }, sessionFactory: () => { started++; throw new Error("Must not launch"); } });
  try {
    const pending = sessions.launch(id, { engine: "claude" });
    add();
    resolve({ engine: { label: "Claude Code" }, model: {} });
    await assert.rejects(pending, (e) => e.status === 409 && /10 active/.test(e.message));
    await assert.rejects(sessions.launch(id, { engine: "claude" }), (e) => e.status === 409);
    assert.equal(discovered, 1); assert.equal(started, 0); assert.equal(sessions.live.size, 0);
  } finally { await sessions.close(); }
});

test("custom lists validate slot initials, first names, reserved names and cross-platform uniqueness", () => {
  const custom = resolveChannelNames();
  custom.codex[0] = "Alfred";
  assert.equal(validateChannelNames(custom).codex[0], "Alfred");
  assert.equal(channelNames.codex[0], "Alex");
  for (const invalid of [null, [], "names", { constructor: [] }, { codex: ["Alfred"] }])
    assert.throws(() => validateChannelNames(invalid));
  for (const [name, message] of [["Bob", /begin with A/], ["Ada", /reserved/], ["Alice", /already used/], ["A Name", /first name/], ["A".repeat(41), /40/]]) {
    const invalid = resolveChannelNames(); invalid.codex[0] = name;
    assert.throws(() => validateChannelNames(invalid), message);
  }
  assert.equal(validateChannelNames({ codex: custom.codex }).claude[0], "Alice");
});

test("saved names affect new memberships immediately without renaming existing automatic or manual names", (t) => {
  const f = fixture(t), { c, id, add, root } = f;
  const existing = add();
  const custom = resolveChannelNames();
  custom.codex[0] = "Alfred"; custom.codex[1] = "Brenda"; custom.claude[0] = "Annette";
  saveSettings(root, { channelNames: custom, orchestratorGuidance: "Keep this", port: 1234 });
  assert.equal(c.updateIdentity(id, existing.id, { model: "changed-model" }).name, "Alex");
  assert.equal(c.updateIdentity(id, existing.id, { engine: "Codex CLI" }).name, "Alex");
  assert.equal(add().name, "Brenda");
  assert.equal(c.updateIdentity(id, existing.id, { engine: "claude_code" }).name, "Annette");
  c.rename(id, existing.id, "Manual");
  assert.equal(c.updateIdentity(id, existing.id, { engine: "codex" }).name, "Manual");
  f.restart();
  assert.equal(f.c.agent(id, existing.id).name, "Manual");
  f.c.leave(id, existing.id);
  assert.equal(f.add().name, "Alfred");
  const restored = saveSettings(root, { channelNames: resolveChannelNames() });
  assert.equal(restored.port, 1234); assert.equal(restored.orchestratorGuidance, "Keep this");
  assert.equal(f.c.agent(id, f.c.snapshot(id).agents.find((a) => a.name === "Brenda").id).name, "Brenda");
  assert.equal(readSettings(root).channelNames.codex[0], "Alex");
});

test("settings API restricts writes to the human, persists all lists, and rejects invalid edits atomically", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-name-settings-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const call = async (body, token = app.control) => {
    const response = await fetch(app.url + "/api/settings", {
      method: body === undefined ? "GET" : "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  const first = await call();
  assert.equal(first.status, 200); assert.equal(first.data.namePlatforms.length, 12);
  assert.deepEqual(first.data.channelNames, first.data.defaultChannelNames);
  const names = first.data.channelNames; names.codex[0] = "Alfred"; names.cursor_ide[9] = "Jillian";
  assert.equal((await call({ channelNames: names }, "wrong-token")).status, 401);
  const id = app.channels.create({ title: "Configuration test" }).channel.id;
  const agent = app.channels.join(id, { engine: "codex", invite: app.channels.channel(id).invite });
  assert.equal((await call({ channelNames: names }, agent.token)).status, 401);
  assert.equal((await call({ channelNames: names, orchestratorGuidance: "Saved brief" })).status, 200);
  assert.deepEqual(readSettings(root).channelNames, names);
  const invalid = structuredClone(names); invalid.codex[0] = "Ada";
  const rejected = await call({ channelNames: invalid, orchestratorGuidance: "Must not save" });
  assert.equal(rejected.status, 400); assert.match(rejected.data.error, /reserved/);
  assert.equal(readSettings(root).orchestratorGuidance, "Saved brief");
  assert.equal(readSettings(root).channelNames.codex[0], "Alfred");
  assert.equal((await call({ orchestratorGuidance: "Changed brief" })).data.channelNames.codex[0], "Alfred");
  await app.close(); app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  const persisted = await call();
  assert.equal(persisted.data.channelNames.cursor_ide[9], "Jillian");
  assert.equal(persisted.data.defaultChannelNames.codex[0], "Alex");
  assert.equal(app.channels.agent(id, agent.self.id).name, "Alex");
  assert.equal((await call({ channelNames: persisted.data.defaultChannelNames })).data.channelNames.codex[0], "Alex");
  assert.equal(readSettings(root).orchestratorGuidance, "Changed brief");
});


test("human address preference defaults, persists, and reaches existing and invited channel agents", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-human-name-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const call = async (path, body, token = app.control) => {
    const response = await fetch(app.url + path, {
      method: body === undefined ? "GET" : "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await call("/api/settings")).data.humanName, "Human");
  const c = app.channels;
  const id = c.create({ title: "Address preference" }).channel.id;
  const archived = c.create({ title: "Archived preference" }).channel.id;
  c.archive(archived, true);
  const joined = c.join(id, { engine: "codex", sessionName: "test-human-address", invite: c.channel(id).invite });
  const agent = c.agent(id, joined.self.id);
  assert.equal(joined.humanName, "Human");
  const connection = c.notifications.register(agent, { engine: "codex", sessionId: agent.sessionName });
  assert.equal((await call("/api/settings", { humanName: "Captain" }, joined.token)).status, 401);
  const saved = await call("/api/settings", { humanName: "  Captain  ", orchestratorGuidance: "Keep this" });
  assert.equal(saved.status, 200); assert.equal(saved.data.humanName, "Captain");
  const events = c.history(id, agent).events.filter(e => e.type === "human.address-changed");
  assert.equal(events.length, 1); assert.equal(events[0].payload.humanName, "Captain");
  assert.equal(c.history(archived, null).events.filter(e => e.type === "human.address-changed").length, 0);
  assert.ok(c.notifications.read(agent, connection.connectionId).alerts.some(e => e.id === events[0].id));
  const history = (await call(`/api/channels/${id}/history`, undefined, joined.token)).data;
  assert.equal(history.humanName, "Captain"); assert.match(history.humanAddressInstructions, /Address the human user as "Captain"/);
  assert.equal(c.snapshot(id, agent).humanName, "Captain");
  for (const platform of ["general", "codex", "cursor_ide"]) {
    const invite = (await call(`/api/channels/${id}/invite?platform=${platform}`)).data;
    assert.match(invite.instructions, /Address the human user as "Captain"/);
    assert.match(await (await fetch(invite.url)).text(), /Address the human user as "Captain"/);
  }
  const dm = c.message(id, agent, { to: "human", text: "Hello Captain" });
  assert.equal(dm.recipientId, "human");
  await call("/api/settings", { humanName: "Captain" });
  assert.equal(c.history(id, agent).events.filter(e => e.type === "human.address-changed").length, 1);
  for (const humanName of [null, 23, "a".repeat(81), "line\nbreak"]) {
    assert.equal((await call("/api/settings", { humanName, orchestratorGuidance: "Must not save" })).status, 400);
    assert.equal(readSettings(root).orchestratorGuidance, "Keep this");
  }
  await app.close(); app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  assert.equal((await call("/api/settings")).data.humanName, "Captain");
  assert.equal(app.channels.snapshot(id).humanName, "Captain");
  assert.equal((await call("/api/settings", { humanName: "" })).data.humanName, "Human");
});
