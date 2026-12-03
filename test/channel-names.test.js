import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { ChannelSessions } from "../src/channel-sessions.js";
import { channelNames, channelNamePlatform, channelSlotName, MAX_CHANNEL_AGENTS } from "../src/channel-names.js";
import { invitationPlatforms } from "../src/notification-instructions.js";
import { readSettings, saveSettings } from "../src/settings.js";
import { resetNameList, resolveNameLists, updateNameList } from "../src/name-lists.js";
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

test("every invitation platform has twelve distinct A-L names without default persona collisions", () => {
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
  assert.equal(used.size, 144);
  assert.equal(channelSlotName("unknown platform", 0), "Annabel");
  assert.equal(channelSlotName("constructor", 0), "Annabel");
  assert.equal(channelSlotName("GitHub Copilot CLI", 2), "Colin");
  assert.equal(channelSlotName("Claude Code", 2), "Chloe");
  assert.equal(channelSlotName("codex", 11), "Lydia");
  assert.equal(channelSlotName("codex", 12), undefined, "a default list has no name past the twelfth slot");
  assert.throws(() => channelSlotName("codex", 24));
  assert.throws(() => channelSlotName("codex", -1));
});

test("slot is channel-wide, platform supplies name, and twelve agents fit besides the orchestrator", (t) => {
  const { c, id, add } = fixture(t);
  const a = add("codex"), b = add("antigravity_cli"), third = add("cursor_ide");
  assert.equal(a.name, "Alex"); assert.equal(a.slotLetter, "A");
  assert.equal(b.name, "Bethany"); assert.equal(b.slotLetter, "B");
  assert.equal(third.name, "Cedric"); assert.equal(third.slotLetter, "C");
  c.orchestrator(id, b.id);
  assert.equal(add().name, "Bianca");
  for (let i = 4; i < 13; i++) add();
  const agents = c.snapshot(id).agents;
  assert.equal(c.snapshot(id).channel.maxAgents, 12);
  assert.equal(agents.length, 13);
  assert.deepEqual(agents.filter((a) => a.slotLetter).map((a) => a.slotLetter).join(""), "ABCDEFGHIJKL");
  assert.equal(agents.find((a) => a.slotLetter === "L").name, "Lydia");
  for (const managed of [false, true]) assert.throws(() => add("claude", {}, managed), (e) => e.status === 409 && /12 agents plus the orchestrator/.test(e.message));
  const second = c.create({ title: "Independent capacity" }).channel.id;
  assert.equal(c.join(second, { invite: c.channel(second).invite, engine: "claude" }).self.name, "Alice");
});

test("a full channel reuses the only vacant slot without renaming survivors or leaking a former member's DMs", (t) => {
  const f = fixture(t), { c, id, add } = f;
  const a = add(), b = add(), third = add();
  for (let i = 3; i < 12; i++) add();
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

test("a name is retired when its agent leaves: later agents skip it unless only retired names are left", (t) => {
  const f = fixture(t), { c, id, add, root } = f;
  saveSettings(root, { nameLists: { codex: "philosophers" } });
  const socrates = add(), plato = add();
  assert.deepEqual([socrates.name, plato.name], ["Socrates", "Plato"]);
  c.leave(id, socrates.id);
  const next = add();
  assert.equal(next.name, "Aristotle", "Plato is here and Socrates is retired");
  assert.equal(c.agent(id, next.id).slot, 2);
  f.restart();
  assert.equal(f.add().name, "Descartes", "retirement survives a restart");
  // An explicit name still gets the first free slot, and slots stay free for reuse.
  const named = f.add("codex", { name: "Manual" });
  assert.equal(f.c.agent(id, named.id).slot, 0);
  f.c.leave(id, named.id);
  assert.equal(f.add().name, "Confucius", "slot 0 is free again, but Socrates is still retired");
});

test("when every free slot has a retired name, the first free slot is used", (t) => {
  const { c, id, add, root } = fixture(t);
  saveSettings(root, { nameLists: { codex: "philosophers" } });
  const agents = Array.from({ length: 12 }, () => add());
  assert.equal(agents[0].name, "Socrates");
  c.leave(id, agents[3].id);
  c.leave(id, agents[0].id);
  assert.equal(add().name, "Socrates");
  assert.equal(add().name, "Descartes");
});

test("a former orchestrator that takes a slot back also skips retired names", (t) => {
  const { c, id, add, root } = fixture(t);
  saveSettings(root, { nameLists: { codex: "philosophers" } });
  const socrates = add(), plato = add(), aristotle = add();
  c.orchestrator(id, aristotle.id);
  assert.equal(c.agent(id, aristotle.id).name, "Orchestrator");
  c.leave(id, socrates.id);
  c.orchestrator(id, null);
  assert.equal(c.agent(id, aristotle.id).name, "Aristotle", "slot 0 is vacant but its name is retired");
  assert.equal(c.agent(id, plato.id).name, "Plato");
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

test("a launched orchestrator needs no slot, but the invited orchestrator it replaces does, before and after discovery", async (t) => {
  const { c, root, id, add } = fixture(t);
  const invited = add();
  c.orchestrator(id, invited.id);
  for (let i = 0; i < 11; i++) add();
  let resolve, discovered = 0, started = 0;
  const sessions = new ChannelSessions(c, { root, catalog: { resolve: () => {
    discovered++;
    return new Promise((r) => { resolve = r; });
  } }, sessionFactory: () => { started++; throw new Error("Must not launch"); } });
  try {
    const pending = sessions.launch(id, { engine: "claude" });
    add();
    resolve({ engine: { label: "Claude Code" }, model: {} });
    await assert.rejects(pending, (e) => e.status === 409 && /All 12 slots are taken, so Orchestrator can't stop orchestrating/.test(e.message));
    await assert.rejects(sessions.launch(id, { engine: "claude" }), (e) => e.status === 409);
    assert.equal(discovered, 1); assert.equal(started, 0); assert.equal(sessions.live.size, 0);
  } finally { await sessions.close(); }
});

test("the orchestrator gives up its slot and goes by the orchestrator name; leaving the role takes a free slot", (t) => {
  const f = fixture(t), { c, id, add } = f;
  const pick = (agentId) => { const a = f.c.agent(id, agentId); return { name: a.name, slot: a.slot }; };
  const a = add("codex"), b = add("claude"), third = add("codex");
  c.orchestrator(id, b.id);
  assert.deepEqual(pick(b.id), { name: "Orchestrator", slot: null });
  const renamed = c.history(id, null).events.filter((e) => e.type === "agent.renamed").at(-1).payload;
  assert.deepEqual({ oldName: renamed.oldName, name: renamed.name }, { oldName: "Benjamin", name: "Orchestrator" });
  assert.match(renamed.instruction, /Benjamin is now the orchestrator and goes by Orchestrator/);
  // The next agent takes the freed slot and its name.
  const next = add("claude");
  assert.deepEqual(pick(next.id), { name: "Benjamin", slot: 1 });
  assert.equal(c.resolveRecipient(id, "Orchestrator"), b.id);
  // No one else can take the name, and it can't be changed per channel.
  assert.throws(() => add("codex", { name: "orchestrator" }), (e) => e.status === 400);
  assert.throws(() => c.rename(id, a.id, "Orchestrator"), (e) => e.status === 400);
  assert.throws(() => c.rename(id, b.id, "Bob"), (e) => e.status === 409 && /set in Settings/.test(e.message));
  assert.equal(c.rename(id, b.id, "Orchestrator").name, "Orchestrator");
  assert.equal(c.updateIdentity(id, b.id, { engine: "codex" }).name, "Orchestrator");
  // Moving the role: the former orchestrator takes the first free slot, the
  // one the new orchestrator left, and that slot's name for its platform.
  c.orchestrator(id, a.id);
  assert.deepEqual(pick(a.id), { name: "Orchestrator", slot: null });
  assert.deepEqual(pick(b.id), { name: "Alex", slot: 0 }); // b's platform is now Codex.
  // Leaving the role needs a free slot.
  const fillers = Array.from({ length: 9 }, () => add());
  assert.throws(() => c.orchestrator(id, null), (e) => e.status === 409 && /All 12 slots are taken, so Orchestrator can't stop orchestrating/.test(e.message));
  assert.equal(c.channel(id).orchestratorId, a.id);
  assert.deepEqual(pick(a.id), { name: "Orchestrator", slot: null });
  c.leave(id, fillers[4].id);
  c.orchestrator(id, null);
  assert.deepEqual(pick(a.id), { name: fillers[4].name, slot: fillers[4].slot });
  f.restart();
  assert.deepEqual(pick(a.id), { name: fillers[4].name, slot: fillers[4].slot });
  assert.equal(f.c.channel(id).orchestratorId, null);
});

test("orchestrators assigned before this version give up their slots, and ten-slot databases allow twelve", (t) => {
  const f = fixture(t), { c, id, add, root } = f;
  const a = add("codex"), b = add("claude");
  // An orchestrator from an earlier version kept its slot and name.
  c.run("UPDATE channels SET orchestratorId=? WHERE id=?", b.id, id);
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  db.exec(`DROP INDEX agents_active_slot;
    ALTER TABLE agents RENAME COLUMN slot TO newSlot;
    ALTER TABLE agents ADD COLUMN slot INTEGER CHECK(slot >= 0 AND slot < 10);
    UPDATE agents SET slot=newSlot;
    ALTER TABLE agents DROP COLUMN newSlot;`);
  assert.throws(() => db.exec("UPDATE agents SET slot=11 WHERE slot=0"));
  db.close();
  f.restart();
  assert.deepEqual([f.c.agent(id, a.id).slot, f.c.agent(id, b.id).slot, f.c.agent(id, b.id).name], [0, null, "Orchestrator"]);
  assert.ok(f.c.history(id, null).events.some((e) => e.type === "agent.renamed" && e.payload.oldName === "Benjamin"));
  for (let i = 0; i < 11; i++) f.add();
  assert.equal(f.c.snapshot(id).agents.find((agent) => agent.slotLetter === "L").name, "Lydia");
  assert.throws(() => f.add(), (e) => e.status === 409);
});

test("edited name lists affect new memberships immediately without renaming existing automatic or manual names", (t) => {
  const f = fixture(t), { c, id, add, root } = f;
  const existing = add();
  const codex = [...channelNames.codex], claude = [...channelNames.claude];
  codex[0] = "Alfred"; codex[1] = "Brenda"; claude[0] = "Annette";
  updateNameList(root, "codex-default", { title: "Codex Default", names: codex });
  updateNameList(root, "claude-default", { title: "Claude Code Default", names: claude });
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
  resetNameList(root, "codex-default");
  assert.equal(f.c.agent(id, f.c.snapshot(id).agents.find((a) => a.name === "Brenda").id).name, "Brenda");
  assert.equal(resolveNameLists(root).codex[0], "Alex");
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
  // Archiving needs an ended session now; this row stands in for one archived before that rule.
  c.run("UPDATE channels SET archived=1 WHERE id=?", archived);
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

test("Settings name the orchestrator, refuse names in use, and rename current orchestrators", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-orchestrator-name-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const put = async (body, token = app.control) => {
    const response = await fetch(app.url + "/api/settings", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const c = app.channels, id = c.create({ title: "Conducted" }).channel.id;
  const enter = (extra = {}) => c.join(id, { engine: "codex", invite: c.channel(id).invite, ...extra });
  const worker = enter(), lead = enter();
  c.orchestrator(id, lead.self.id);
  assert.equal(c.agent(id, lead.self.id).name, "Orchestrator");
  assert.equal((await put({ orchestratorName: "Conductor" }, worker.token)).status, 401);
  const saved = await put({ orchestratorName: " Conductor " });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.orchestratorName, "Conductor");
  assert.equal(c.agent(id, lead.self.id).name, "Conductor");
  assert.ok(c.history(id, c.agent(id, worker.self.id)).events.some((e) => e.type === "agent.renamed" && e.payload.name === "Conductor"));
  assert.equal(c.resolveRecipient(id, "conductor"), lead.self.id);
  assert.throws(() => enter({ name: "Conductor" }), (e) => e.status === 409 && /orchestrator's name/.test(e.message));
  // Refused: a name from a list in use, an agent's name, or not a first name.
  c.rename(id, worker.self.id, "Maestro");
  for (const [orchestratorName, status, message] of [
    ["Alex", 409, /Alex is in the names for Codex/],
    ["maestro", 409, /maestro is already an agent's name in Conducted/],
    ["Two words", 400, /first name/],
    ["Ada", 400, /reserved/],
  ]) {
    const refused = await put({ orchestratorName, orchestratorGuidance: "Must not save" });
    assert.equal(refused.status, status, orchestratorName);
    assert.match(refused.data.error, message);
    assert.equal(readSettings(root).orchestratorName, "Conductor");
    assert.equal(readSettings(root).orchestratorGuidance, undefined);
  }
  // A list pick in the same request is checked against the new name.
  assert.equal((await put({ orchestratorName: "Kirk", nameLists: { claude: "star-trek" } })).status, 409);
  await app.close();
  app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  assert.equal(app.channels.agent(id, lead.self.id).name, "Conductor");
  assert.equal((await put({ orchestratorName: "" })).data.orchestratorName, "Orchestrator");
  assert.equal(app.channels.agent(id, lead.self.id).name, "Orchestrator");
});
