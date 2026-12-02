import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { channelNames } from "../src/channel-names.js";
import { nameListThemes } from "../src/name-list-themes.js";
import {
  builtInLists,
  createNameList,
  deleteNameList,
  deletedThemeCount,
  listNameLists,
  checkOrchestratorName,
  normalizeAssignments,
  resetNameList,
  resolveNameLists,
  restoreNameLists,
  updateNameList,
} from "../src/name-lists.js";
import { Channels } from "../src/channels.js";
import { Store } from "../src/store.js";
import { readSettings, saveSettings } from "../src/settings.js";
import { startServer } from "../src/server.js";

const personaDir = new URL("../persona-templates/", import.meta.url);
const personaFiles = readdirSync(personaDir).filter((f) => f.endsWith(".md"));
const personaNames = personaFiles.map((f) =>
  readFileSync(new URL(f, personaDir), "utf8").match(/^name:\s*["']?([^\r\n"']+)/m)?.[1].trim().toLowerCase(),
);
const key = (name) => name.normalize("NFKC").toLowerCase();
// Closes what the test opened, then removes its folder. In that order:
// Windows can't delete open files, and a cleanup step that throws stops the
// rest, which would leave a server running and the test process hanging.
const tempRoot = (t, prefix, close = () => {}) => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  return root;
};
const crew = ["Kirk", "Ripley", "Dallas", "Lambert", "Parker", "Brett", "Ash", "Kane", "Jonesy", "Mother", "Hicks", "Bishop"];
const trek = builtInLists.find((list) => list.id === "star-trek");

test("built-in lists: a default per platform plus themes, with every name distinct", () => {
  const defaults = builtInLists.filter((list) => list.kind === "default");
  assert.deepEqual(defaults.map((list) => list.platform), Object.keys(channelNames));
  for (const list of defaults) {
    assert.equal(list.id, `${list.platform}-default`);
    assert.match(list.title, / Default$/);
    assert.deepEqual(list.names, channelNames[list.platform]);
  }
  assert.equal(builtInLists.find((list) => list.id === "claude-default").title, "Claude Code Default");
  assert.equal(builtInLists.filter((list) => list.kind === "theme").length, nameListThemes.length);
  assert.ok(nameListThemes.length >= 20);
  assert.equal(new Set(builtInLists.map((list) => list.id)).size, builtInLists.length);
  assert.equal(new Set(builtInLists.map((list) => key(list.title))).size, builtInLists.length);
  assert.ok(personaNames.length >= 28 && personaNames.every(Boolean));
  const used = new Set([...personaNames, "human", "everyone", "orchestrator"]);
  for (const list of builtInLists) {
    assert.equal(list.names.length, 12, list.title);
    for (const name of list.names) {
      assert.match(name, /^\p{L}[\p{L}\p{M}'-]*$/u, `${list.title}: ${name}`);
      assert.ok(!used.has(key(name)), `${list.title}: ${name} is used elsewhere`);
      used.add(key(name));
    }
  }
});

test("the library creates, edits, resets, deletes and restores lists, and keeps them on disk", (t) => {
  const root = tempRoot(t, "council-lists-");
  assert.equal(listNameLists(root).length, builtInLists.length);
  assert.ok(!existsSync(join(root, "name-lists.json")));

  const made = createNameList(root, { title: "  Nostromo  ", names: crew.map((n) => ` ${n} `) });
  const titles = listNameLists(root).map((list) => list.title);
  assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })));
  assert.ok(titles.indexOf("Nostromo") > titles.indexOf("Mathematicians") && titles.indexOf("Nostromo") < titles.indexOf("OpenCode v1 Default"));
  assert.match(made.id, /^list-[a-f0-9]+$/);
  assert.deepEqual({ title: made.title, names: made.names, kind: made.kind, builtIn: made.builtIn }, { title: "Nostromo", names: crew, kind: "theme", builtIn: false });
  for (const [input, status, message] of [
    [{ title: "", names: crew }, 400, /title/],
    [{ title: "x".repeat(61), names: crew }, 400, /title/],
    [{ title: "st*r tr*k", names: crew }, 409, /already a list called/],
    [{ title: "Short", names: crew.slice(0, 11) }, 400, /exactly twelve/],
    [{ title: "Spaces", names: ["A Name", ...crew.slice(1)] }, 400, /Slot A: use a first name/],
    [{ title: "Reserved", names: [...crew.slice(0, 11), "Ada"] }, 400, /Slot L: Ada is reserved/],
    [{ title: "Twice", names: [...crew.slice(0, 11), "kirk"] }, 400, /Slot L: kirk is already in this list/],
    [null, 400, /title and twelve names/],
  ]) assert.throws(() => createNameList(root, input), (e) => e.status === status && message.test(e.message));

  // Editing a built-in list records an edit; editing it back drops the edit.
  const reordered = [...trek.names].reverse();
  const edited = updateNameList(root, "star-trek", { title: "Trek", names: reordered });
  assert.deepEqual({ title: edited.title, names: edited.names, edited: edited.edited }, { title: "Trek", names: reordered, edited: true });
  assert.equal(updateNameList(root, "star-trek", { title: trek.title, names: trek.names }).edited, false);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "name-lists.json"), "utf8")).edited, {});
  updateNameList(root, "star-trek", { title: "Trek", names: reordered });
  assert.deepEqual(resetNameList(root, "star-trek").names, trek.names);
  assert.throws(() => resetNameList(root, made.id), (e) => e.status === 409);
  assert.equal(updateNameList(root, made.id, { title: "Sulaco", names: crew }).title, "Sulaco");
  assert.throws(() => updateNameList(root, "nope", { title: "X", names: crew }), (e) => e.status === 404);

  // Defaults can't be deleted; themes can, and built-in themes come back on restore.
  assert.throws(() => deleteNameList(root, "codex-default"), (e) => e.status === 409 && /can be edited or reset, but not deleted/.test(e.message));
  updateNameList(root, "muppets", { title: "Muppet Show", names: [...builtInLists.find((l) => l.id === "muppets").names].reverse() });
  deleteNameList(root, "muppets");
  deleteNameList(root, made.id);
  assert.ok(!listNameLists(root).some((list) => list.id === "muppets" || list.id === made.id));
  assert.equal(deletedThemeCount(root), 1);
  assert.deepEqual(restoreNameLists(root), { restored: 1 });
  const muppets = listNameLists(root).find((list) => list.id === "muppets");
  assert.equal(muppets.title, "The M*ppets");
  assert.equal(muppets.edited, false);
  assert.equal(listNameLists(root).length, builtInLists.length);
});

test("platforms can share a list, but different lists in use never share a name", (t) => {
  const root = tempRoot(t, "council-list-picks-");
  const lists = () => listNameLists(root);
  assert.deepEqual(normalizeAssignments({ codex: "star-trek", claude: "", grok: null, vibe: "vibe-default" }, lists()), { codex: "star-trek" });
  assert.deepEqual(normalizeAssignments({ codex: "star-trek", claude: "star-trek" }, lists()), { codex: "star-trek", claude: "star-trek" });
  assert.deepEqual(normalizeAssignments({ codex: "claude-default" }, lists()), { codex: "claude-default" });
  assert.throws(() => normalizeAssignments({ codex: "nope" }, lists()), (e) => e.status === 400 && /Codex: unknown name list/.test(e.message));
  assert.throws(() => normalizeAssignments({ nowhere: "star-trek" }, lists()), (e) => e.status === 400);
  for (const invalid of [null, [], "star-trek"]) assert.throws(() => normalizeAssignments(invalid, lists()), (e) => e.status === 400);
  const alien = createNameList(root, { title: "Nostromo", names: crew });
  assert.throws(() => normalizeAssignments({ codex: "star-trek", claude: alien.id }, lists()), (e) => e.status === 409 && /Kirk is in both St\*r Tr\*k \(Codex\) and Nostromo \(Claude Code\)/.test(e.message));

  // A list in use can't be edited into a clash, and nothing is saved.
  saveSettings(root, { nameLists: { codex: "star-trek" } });
  const claude = [...channelNames.claude];
  claude[4] = "Picard";
  assert.throws(() => updateNameList(root, "claude-default", { title: "Claude Code Default", names: claude }), (e) => e.status === 409 && /Picard/.test(e.message));
  assert.equal(resolveNameLists(root).claude[4], channelNames.claude[4]);
  // Unused lists can repeat names freely.
  assert.equal(updateNameList(root, "philosophers", { title: "Philosophers", names: ["Picard", ...builtInLists.find((l) => l.id === "philosophers").names.slice(1)] }).names[0], "Picard");

  // Deleting a list in use puts its platform back on its default list...
  assert.deepEqual(deleteNameList(root, "star-trek").freed, ["codex"]);
  assert.deepEqual(readSettings(root).nameLists, {});
  assert.equal(resolveNameLists(root).codex[0], "Alex");
  // ...unless that default would clash, and then nothing changes.
  saveSettings(root, { nameLists: { codex: "greek-gods" } });
  const clash = [...channelNames.claude];
  clash[0] = "Alex";
  updateNameList(root, "claude-default", { title: "Claude Code Default", names: clash });
  assert.throws(() => deleteNameList(root, "greek-gods"), (e) => e.status === 409 && /Alex/.test(e.message));
  assert.ok(listNameLists(root).some((list) => list.id === "greek-gods"));
  assert.deepEqual(readSettings(root).nameLists, { codex: "greek-gods" });
});

test("the lists in use can't include the orchestrator's name", (t) => {
  const root = tempRoot(t, "council-list-orchestrator-");
  const lists = () => listNameLists(root);
  saveSettings(root, { nameLists: { codex: "star-trek" } });
  assert.throws(() => checkOrchestratorName(root, "spock"), (e) => e.status === 409 && /spock is in the names for Codex/.test(e.message));
  checkOrchestratorName(root, "Gandalf");
  assert.throws(() => normalizeAssignments({ claude: "lord-of-the-rings" }, lists(), "Gandalf"), (e) => e.status === 409 && /Gandalf/.test(e.message));
  saveSettings(root, { orchestratorName: "Gandalf" });
  // Edits, resets and deletes that would bring the name into use are refused.
  const claude = [...channelNames.claude];
  claude[3] = "Gandalf";
  assert.throws(() => updateNameList(root, "claude-default", { title: "Claude Code Default", names: claude }), (e) => e.status === 409 && /Gandalf is in the names for Claude Code/.test(e.message));
  assert.equal(updateNameList(root, "lord-of-the-rings", { title: "LOTR", names: builtInLists.find((l) => l.id === "lord-of-the-rings").names }).title, "LOTR");
  saveSettings(root, { orchestratorName: "Alex", nameLists: { codex: "star-trek" } });
  assert.throws(() => deleteNameList(root, "star-trek"), (e) => e.status === 409 && /Alex is in the names for Codex/.test(e.message));
  saveSettings(root, { orchestratorName: "Conductor", nameLists: {} });
  updateNameList(root, "codex-default", { title: "Codex Default", names: ["Zed", ...channelNames.codex.slice(1)] });
  saveSettings(root, { orchestratorName: "Alex" });
  assert.throws(() => resetNameList(root, "codex-default"), (e) => e.status === 409 && /Alex is in the names for Codex/.test(e.message));
});

test("work channels name new members from their platform's list by slot", (t) => {
  const root = tempRoot(t, "council-list-channel-", () => c.close());
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  const id = c.create({ title: "Lists" }).channel.id;
  const add = (engine) => c.join(id, { invite: c.channel(id).invite, engine }).self;
  saveSettings(root, { nameLists: { codex: "star-trek", claude: "philosophers" } });
  const kirk = add("codex"), plato = add("Claude Code");
  assert.equal(kirk.name, "Kirk");
  assert.equal(plato.name, "Plato");
  assert.equal(add("antigravity").name, "Caleb");
  assert.equal(add("codex").name, "Data");
  // A platform correction takes the new platform's name for the slot.
  assert.equal(c.updateIdentity(id, plato.id, { engine: "codex" }).name, "Spock");
  // Picking another list leaves existing members alone.
  saveSettings(root, { nameLists: { codex: "muppets" } });
  assert.equal(c.agent(id, kirk.id).name, "Kirk");
  assert.equal(add("codex").name, "Animal");
  c.close();
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.equal(c.agent(id, kirk.id).name, "Kirk");
  // Platforms sharing a list take different names from it by slot.
  saveSettings(root, { nameLists: { codex: "muppets", claude: "muppets", grok: "muppets" } });
  const shared = c.create({ title: "Shared" }).channel.id;
  const enter = (engine) => c.join(shared, { invite: c.channel(shared).invite, engine }).self.name;
  assert.deepEqual([enter("codex"), enter("Claude Code"), enter("grok"), enter("codex")], ["Kermit", "Piggy", "Fozzie", "Gonzo"]);
});

test("conversation agents without a persona or name use the list Settings picked for their platform", (t) => {
  const root = tempRoot(t, "council-list-room-", () => store.close());
  const store = new Store(root);
  const roomId = store.create({ title: "Listed room" }).room.id;
  const join = (input) => store.join(roomId, { model: "test", ...input }).member;
  saveSettings(root, { nameLists: { claude: "star-trek", general: "muppets" } });
  const kirk = join({ engine: "Claude Code" });
  assert.equal(kirk.name, "Kirk");
  assert.equal(join({ engine: "Claude Code" }).name, "Spock");
  assert.equal(join({ engine: "Claude Code", name: "Picard" }).name, "Picard");
  const persona = readFileSync(new URL(personaFiles[0], personaDir), "utf8");
  assert.equal(key(join({ engine: "Claude Code", persona: { content: persona, filename: personaFiles[0] } }).name), personaNames[0]);
  assert.equal(join({ engine: "Some new tool" }).name, "Kermit");
  // A platform on its own default list keeps the usual random names.
  t.mock.method(Math, "random", () => 0.999);
  assert.equal(join({ engine: "Codex" }).name, "Zoe");
  t.mock.restoreAll();
  store.leave(kirk.id);
  assert.equal(join({ engine: "Claude Code", name: "" }).name, "Kirk");
});

test("settings refuse malformed list picks and orchestrator names", (t) => {
  const root = tempRoot(t, "council-list-file-");
  for (const orchestratorName of [null, 7, "Two words", "x".repeat(41), "Ada", "human", "Everyone"])
    assert.throws(() => saveSettings(root, { orchestratorName }), /orchestrator/);
  assert.equal(saveSettings(root, { orchestratorName: "  Conductor " }).orchestratorName, "Conductor");
  assert.equal(saveSettings(root, { orchestratorName: "" }).orchestratorName, "Orchestrator");
  assert.equal(saveSettings(root, { orchestratorName: "orchestrator" }).orchestratorName, "orchestrator");
  // Names customized in Settings before Name Lists are dropped.
  writeFileSync(join(root, "settings.json"), JSON.stringify({ channelNames: { codex: ["Alfred"] }, humanName: "Captain" }));
  assert.deepEqual(readSettings(root), { humanName: "Captain" });
  saveSettings(root, {});
  assert.ok(!readFileSync(join(root, "settings.json"), "utf8").includes("Alfred"));
  for (const nameLists of [[], { nowhere: "star-trek" }, { codex: 7 }])
    assert.throws(() => saveSettings(root, { nameLists }), /nameLists must map platforms/);
  writeFileSync(join(root, "settings.json"), JSON.stringify({ nameLists: { codex: ["star-trek"] } }));
  assert.throws(() => readSettings(root), /Invalid Council of Bots settings: nameLists must map platforms/);
});

test("Name Lists and Settings APIs are human-only, report usage and save atomically", async (t) => {
  const root = tempRoot(t, "council-list-api-", () => app.close());
  const legacy = structuredClone(channelNames);
  legacy.grok[0] = "Agatha";
  writeFileSync(join(root, "settings.json"), JSON.stringify({ channelNames: legacy }));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  const call = async (path, method = "GET", body, token = app.control) => {
    const response = await fetch(app.url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  const channel = app.channels.create({ title: "API" }).channel.id;
  const agent = app.channels.join(channel, { engine: "codex", invite: app.channels.channel(channel).invite });
  for (const token of ["wrong", agent.token]) {
    assert.equal((await call("/api/name-lists", "GET", undefined, token)).status, 401);
    assert.equal((await call("/api/name-lists", "POST", { title: "X", names: crew }, token)).status, 401);
    assert.equal((await call("/api/settings", "PUT", { nameLists: { codex: "star-trek" } }, token)).status, 401);
  }
  const first = (await call("/api/name-lists")).data;
  assert.equal(first.lists.length, builtInLists.length);
  assert.equal(first.platforms.length, 12);
  assert.equal(first.deletedThemes, 0);
  assert.deepEqual(first.lists.find((l) => l.id === "codex-default").usedBy, ["codex"]);
  assert.deepEqual(first.lists.find((l) => l.id === "star-trek").usedBy, []);
  // Names customized in Settings before Name Lists are ignored.
  const grok = first.lists.find((l) => l.id === "grok-default");
  assert.deepEqual({ name: grok.names[0], edited: grok.edited }, { name: channelNames.grok[0], edited: false });

  const created = await call("/api/name-lists", "POST", { title: "Nostromo", names: crew });
  assert.equal(created.status, 201);
  const id = created.data.list.id;
  assert.ok(created.data.lists.some((l) => l.id === id));
  assert.equal((await call("/api/name-lists", "POST", { title: "Nostromo", names: crew })).status, 409);
  assert.equal((await call(`/api/name-lists/${id}`, "PUT", { title: "Sulaco", names: crew })).data.list.title, "Sulaco");
  assert.equal((await call("/api/name-lists/star-trek", "PUT", { title: "Trek", names: trek.names })).data.list.edited, true);
  assert.equal((await call("/api/name-lists/star-trek/reset", "POST", {})).data.list.title, trek.title);
  assert.equal((await call("/api/name-lists/nope", "PUT", { title: "X", names: crew })).status, 404);
  assert.equal((await call("/api/name-lists/codex-default", "DELETE")).status, 409);

  await call("/api/settings", "PUT", { orchestratorGuidance: "Brief" });
  const picked = await call("/api/settings", "PUT", { nameLists: { codex: "star-trek", claude: id } });
  assert.equal(picked.status, 409);
  assert.match(picked.data.error, /Kirk is in both St\*r Tr\*k \(Codex\) and Sulaco \(Claude Code\)/);
  const saved = await call("/api/settings", "PUT", { nameLists: { codex: "star-trek", claude: "claude-default" }, orchestratorGuidance: "Changed" });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.nameLists.codex, "star-trek");
  assert.equal(saved.data.nameLists.claude, "claude-default");
  assert.equal(saved.data.lists.length, builtInLists.length + 1);
  assert.deepEqual(readSettings(root).nameLists, { codex: "star-trek" });
  const rejected = await call("/api/settings", "PUT", { nameLists: { codex: "star-trek", grok: id }, orchestratorGuidance: "Must not save" });
  assert.equal(rejected.status, 409);
  assert.equal(readSettings(root).orchestratorGuidance, "Changed");
  const stale = await call("/api/settings", "PUT", { channelNames: legacy, orchestratorGuidance: "Must not save" });
  assert.equal(stale.status, 400);
  assert.match(stale.data.error, /Name Lists library/);
  assert.equal(readSettings(root).orchestratorGuidance, "Changed");

  const removed = await call("/api/name-lists/star-trek", "DELETE");
  assert.deepEqual(removed.data.freed, ["codex"]);
  assert.equal(removed.data.deletedThemes, 1);
  assert.equal((await call("/api/name-lists/restore", "POST", {})).data.restored, 1);
  await app.close();
  app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  const after = (await call("/api/name-lists")).data;
  assert.ok(after.lists.some((l) => l.id === id && l.title === "Sulaco"));
  assert.equal(after.lists.find((l) => l.id === "grok-default").names[0], channelNames.grok[0]);
  assert.equal(app.channels.join(channel, { engine: "grok", invite: app.channels.channel(channel).invite }).self.name, channelNames.grok[1]);
});
