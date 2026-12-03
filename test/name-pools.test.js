import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { channelNames, channelSlotName } from "../src/channel-names.js";
import { Channels } from "../src/channels.js";
import { Store } from "../src/store.js";
import {
  assignedSecondaryLists,
  builtInLists,
  checkOrchestratorName,
  createNameList,
  deleteNameList,
  listNameLists,
  normalizePicks,
  resolveNameLists,
  updateNameList,
} from "../src/name-lists.js";
import { readSettings, saveSettings } from "../src/settings.js";
import { startServer } from "../src/server.js";

const list = (id) => builtInLists.find((l) => l.id === id);
const trek = list("star-trek").names, muppets = list("muppets").names, philosophers = list("philosophers").names;
const crew = ["Kirk", "Ripley", "Dallas", "Lambert", "Parker", "Brett", "Ash", "Kane", "Jonesy", "Mother", "Hicks", "Bishop"];

// Closes what the test opened, then removes its folder, in that order.
function tempRoot(t, close = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "council-pools-"));
  t.after(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}
// A work channel whose random choices the test controls.
function channel(t, random = () => 0) {
  const root = tempRoot(t, () => c.close());
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) }, random });
  const id = c.create({ title: "Pools" }).channel.id;
  const add = (engine = "codex", extra = {}) => c.join(id, { invite: c.channel(id).invite, engine, ...extra }).self;
  return { get c() { return c; }, root, id, add };
}
const names = (agents) => agents.map((a) => a.name);

test("a platform's names are its primary list's twelve followed by its secondary list's twelve", (t) => {
  const root = tempRoot(t);
  assert.deepEqual(resolveNameLists(root).codex, channelNames.codex, "no secondary: just the twelve");
  saveSettings(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  assert.deepEqual(resolveNameLists(root).codex, [...trek, ...muppets]);
  assert.equal(resolveNameLists(root).claude.length, 12, "other platforms are unchanged");
  // A secondary with no primary pick follows the platform's own default list.
  saveSettings(root, { nameLists: {}, secondaryNameLists: { claude: "muppets" } });
  assert.deepEqual(resolveNameLists(root).claude, [...channelNames.claude, ...muppets]);
  assert.deepEqual(assignedSecondaryLists(root).claude, list("muppets").id);
  assert.equal(assignedSecondaryLists(root).codex, "", "blank means none");
  assert.equal(resolveNameLists(root).claude.length, 24, "more names, but still twelve slots");
  assert.equal(channelSlotName("claude", 11, resolveNameLists(root)), channelNames.claude[11]);
  assert.throws(() => channelSlotName("claude", 12, resolveNameLists(root)), /Invalid work-channel slot/, "slots stop at L: the extra names are not slots");
  // A secondary that was deleted is ignored.
  saveSettings(root, { secondaryNameLists: { claude: "no-such-list" } });
  assert.equal(resolveNameLists(root).claude.length, 12);
  // So is one that repeats the primary, as a hand-edited settings file could have it.
  saveSettings(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "star-trek" } });
  assert.deepEqual(resolveNameLists(root).codex, trek);
});

test("secondary lists follow the same rules as primary ones", (t) => {
  const root = tempRoot(t);
  assert.deepEqual(normalizePicks(root, { secondaryNameLists: { codex: "", claude: null } }, "Orchestrator"), { secondaryNameLists: {} });
  assert.deepEqual(normalizePicks(root, { nameLists: { codex: "star-trek" } }, "Orchestrator"), { nameLists: { codex: "star-trek" } });
  assert.deepEqual(normalizePicks(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } }, "Orchestrator"),
    { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  // A platform's own default list can be its secondary, and platforms can share one.
  assert.deepEqual(normalizePicks(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "codex-default", claude: "muppets", grok: "muppets" } }, "Orchestrator").secondaryNameLists,
    { codex: "codex-default", claude: "muppets", grok: "muppets" });
  const bad = (body, status, pattern) => assert.throws(() => normalizePicks(root, body, "Orchestrator"), (e) => e.status === status && pattern.test(e.message), JSON.stringify(body));
  bad({ secondaryNameLists: { codex: "nope" } }, 400, /Codex: unknown name list/);
  bad({ secondaryNameLists: { nowhere: "muppets" } }, 400, /Unknown platform/);
  for (const invalid of [null, [], "muppets"]) bad({ secondaryNameLists: invalid }, 400, /map platforms to list IDs/);
  // The same list can't be both lists, whether picked together or against what is saved.
  bad({ nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "star-trek" } }, 409, /Codex: the secondary list must be different from the primary list/);
  bad({ secondaryNameLists: { codex: "codex-default" } }, 409, /Codex: the secondary list must be different from the primary list/);
  saveSettings(root, { nameLists: { codex: "star-trek" } });
  bad({ secondaryNameLists: { codex: "star-trek" } }, 409, /secondary list must be different/);
  // Different lists in use can't share a name, in either position.
  const alien = createNameList(root, { title: "Nostromo", names: crew });
  bad({ secondaryNameLists: { claude: alien.id } }, 409, /Kirk is in both St\*r Tr\*k \(Codex\) and Nostromo \(Claude Code secondary\)/);
  bad({ nameLists: { codex: "star-trek", claude: alien.id } }, 409, /Kirk is in both St\*r Tr\*k \(Codex\) and Nostromo \(Claude Code\)/);
  saveSettings(root, { nameLists: { codex: "claude-default" }, secondaryNameLists: { claude: alien.id } });
  assert.throws(() => normalizePicks(root, { nameLists: { codex: "star-trek" } }, "Orchestrator"), (e) => e.status === 409 && /Kirk/.test(e.message), "checked against the saved secondary");
  // The orchestrator's name can't be in a secondary list either.
  saveSettings(root, { nameLists: {}, secondaryNameLists: { codex: "muppets" } });
  assert.throws(() => checkOrchestratorName(root, "kermit"), (e) => e.status === 409 && /kermit is in the names for Codex/.test(e.message));
  assert.throws(() => normalizePicks(root, { secondaryNameLists: { grok: "lord-of-the-rings" } }, "Gandalf"), (e) => e.status === 409 && /Gandalf is in the names for Grok Build/.test(e.message));
});

test("editing, resetting or deleting a list in use looks at secondary lists too", (t) => {
  const root = tempRoot(t);
  saveSettings(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { claude: "muppets", grok: "muppets" } });
  // An edit can't bring a name into a pool it would clash with.
  const edited = [...list("muppets").names];
  edited[0] = "Kirk";
  assert.throws(() => updateNameList(root, "muppets", { title: "Muppets", names: edited }), (e) => e.status === 409 && /Kirk is in both/.test(e.message));
  // Deleting a list in use puts its platforms back: no secondary for them.
  assert.deepEqual(deleteNameList(root, "muppets").freed.sort(), ["claude", "grok"]);
  assert.deepEqual(readSettings(root).secondaryNameLists, {});
  assert.deepEqual(readSettings(root).nameLists, { codex: "star-trek" });
  assert.equal(resolveNameLists(root).claude.length, 12);
  assert.ok(!listNameLists(root).some((l) => l.id === "muppets"));
});

test("settings keep secondary lists and the random-names choice, and refuse malformed ones", (t) => {
  const root = tempRoot(t);
  assert.equal(readSettings(root).randomizeNames, undefined, "off unless chosen");
  assert.equal(saveSettings(root, { randomizeNames: true }).randomizeNames, true);
  assert.equal(readSettings(root).randomizeNames, true);
  assert.equal(saveSettings(root, { randomizeNames: false }).randomizeNames, false);
  for (const randomizeNames of ["yes", 1, null, []])
    assert.throws(() => saveSettings(root, { randomizeNames }), /randomizeNames must be true or false/);
  for (const secondaryNameLists of [[], null, { nowhere: "muppets" }, { codex: 7 }])
    assert.throws(() => saveSettings(root, { secondaryNameLists }), /secondaryNameLists must map platforms/);
  assert.deepEqual(saveSettings(root, { secondaryNameLists: { codex: "muppets" } }).secondaryNameLists, { codex: "muppets" });
  writeFileSync(join(root, "settings.json"), JSON.stringify({ secondaryNameLists: { codex: ["muppets"] } }));
  assert.throws(() => readSettings(root), /Invalid Council of Bots settings: secondaryNameLists must map platforms/);
  writeFileSync(join(root, "settings.json"), JSON.stringify({ randomizeNames: "yes" }));
  assert.throws(() => readSettings(root), /Invalid Council of Bots settings: randomizeNames must be true or false/);
});

test("without the random option, new work-channel members take the next free name, then the secondary list", (t) => {
  const { c, id, add, root } = channel(t);
  saveSettings(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  const crewMembers = Array.from({ length: 12 }, () => add());
  assert.deepEqual(names(crewMembers), trek);
  assert.equal(crewMembers.at(-1).slotLetter, "L");
  // Kirk leaves and his name is retired, so the next agent takes the secondary list's first name.
  c.leave(id, crewMembers[0].id);
  const next = add();
  assert.equal(next.name, "Kermit");
  assert.equal(next.slotLetter, "A", "a secondary name takes the first free slot; slots stay A-L");
  assert.equal(c.agent(id, next.id).slot, 0);
  // The channel still holds twelve agents however long the list is.
  assert.throws(() => add(), (e) => e.status === 409 && /12 agents plus the orchestrator/.test(e.message));
  c.leave(id, crewMembers[1].id);
  const piggy = add();
  assert.equal(piggy.name, "Piggy", "Spock is retired too");
  assert.equal(piggy.slotLetter, "B");
  // Without a secondary list nothing changes: a full list reuses the retired name.
  const plain = channel(t);
  const twelve = Array.from({ length: 12 }, () => plain.add("claude"));
  plain.c.leave(plain.id, twelve[3].id);
  assert.equal(plain.add("claude").name, twelve[3].name);
});

test("with the random option, new members take a random free name from the whole list", (t) => {
  // random() = 0.999 picks the last name that is still free.
  const { c, id, add, root } = channel(t, () => 0.999);
  saveSettings(root, { randomizeNames: true });
  const first = add();
  assert.equal(first.name, "Lydia");
  assert.equal(first.slotLetter, "A", "a random name takes the first free slot");
  const second = add();
  assert.equal(second.name, "Kieran", "Lydia is taken, so the last free name is Kieran");
  assert.equal(second.slotLetter, "B", "slots fill in order");
  // With a secondary list the pool is twenty-four names.
  saveSettings(root, { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  const third = add();
  assert.equal(third.name, "Rizzo");
  assert.equal(third.slotLetter, "C", "the last name of twenty-four, in the first free one of twelve slots");
  assert.equal(c.agent(id, third.id).slot, 2);
  // random() = 0 picks the first free name.
  const low = channel(t, () => 0);
  saveSettings(low.root, { randomizeNames: true, nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  assert.deepEqual([low.add().name, low.add().name], ["Kirk", "Spock"]);
  // Names are unclaimed when no current member holds them, and a departed member's name stays retired.
  low.c.leave(low.id, low.c.snapshot(low.id).agents[0].id);
  const names24 = [...trek, ...muppets];
  const picked = [];
  const mid = channel(t, () => 0.5);
  saveSettings(mid.root, { randomizeNames: true, nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  const gone = mid.add();
  mid.c.leave(mid.id, gone.id);
  for (let i = 0; i < 11; i++) picked.push(mid.add().name);
  assert.ok(!picked.includes(gone.name), "a retired name is skipped while other names are free");
  assert.equal(new Set(picked).size, picked.length, "no name is given twice");
  assert.ok(picked.every((name) => names24.includes(name)));
});

test("a name a current member holds is never given again, even where a shared list has it at another position", (t) => {
  const { c, id, add, root } = channel(t, () => 0.5);
  // Muppets are Claude's first twelve names and Codex's last twelve: Kermit is slot A for Claude, a secondary name for Codex.
  saveSettings(root, { nameLists: { claude: "muppets", codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
  assert.equal(add("Claude Code").name, "Kermit");
  // Random picks from the names nobody holds, so it can't land on Kermit.
  saveSettings(root, { randomizeNames: true });
  const codex = add("codex");
  // Twenty-three names are free (Kirk too: a random name isn't tied to slot A), and 0.5 picks the twelfth.
  assert.equal(codex.name, "Sulu");
  assert.equal(codex.slotLetter, "B", "a random name takes the first free slot");
  assert.equal(new Set(names(c.snapshot(id).agents)).size, 2);
});

test("an agent that chooses its own name still takes the first free slot, random or not", (t) => {
  const { c, id, add, root } = channel(t, () => 0.999);
  saveSettings(root, { randomizeNames: true });
  const named = add("codex", { name: "Manual" });
  assert.equal(c.agent(id, named.id).slot, 0);
  assert.equal(named.slotLetter, "A");
});

test("a platform correction gives an automatically named agent its slot's name on the new platform, even from a secondary name", (t) => {
  const { c, id, add, root } = channel(t, () => 0.999);
  saveSettings(root, { randomizeNames: true, nameLists: { claude: "star-trek" }, secondaryNameLists: { claude: "muppets" } });
  const agent = add("Claude Code");
  assert.equal(agent.name, "Rizzo");
  assert.equal(c.agent(id, agent.id).slot, 0);
  // Slot A on Codex is Alex, however the agent came by its old name.
  assert.equal(c.updateIdentity(id, agent.id, { engine: "codex" }).name, channelNames.codex[0]);
  saveSettings(root, { randomizeNames: false });
  const second = add("Claude Code");
  assert.equal(c.updateIdentity(id, second.id, { engine: "codex" }).name, channelNames.codex[c.agent(id, second.id).slot]);
});

test("a work channel never has more than twelve slots, A to L, however many names a platform has", (t) => {
  for (const randomizeNames of [false, true]) {
    const { c, id, add, root } = channel(t, () => 0.37);
    saveSettings(root, { randomizeNames, nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" } });
    const agents = Array.from({ length: 12 }, () => add());
    // Retire a few names, so that later agents come from the secondary list.
    for (const i of [2, 5, 9]) c.leave(id, agents[i].id);
    for (let i = 0; i < 3; i++) add();
    const roster = c.snapshot(id).agents.filter((a) => !a.leftAt);
    assert.equal(roster.length, 12);
    assert.deepEqual(roster.map((a) => a.slotLetter).sort().join(""), "ABCDEFGHIJKL", `random=${randomizeNames}: every slot once, none past L`);
    assert.ok(roster.every((a) => c.agent(id, a.id).slot < 12));
    assert.equal(new Set(names(roster)).size, 12, "no name twice");
    assert.ok(roster.every((a) => [...trek, ...muppets].includes(a.name)));
    assert.throws(() => add(), (e) => e.status === 409 && /12 agents plus the orchestrator/.test(e.message));
  }
});

test("conversation agents take the next free name from the combined list, or a random one", (t) => {
  const root = tempRoot(t, () => store.close());
  let draw = 0;
  const store = new Store(root, { random: () => draw });
  const roomId = store.create({ title: "Pooled room" }).room.id;
  const join = (engine = "Claude Code") => store.join(roomId, { model: "test", engine }).member;
  saveSettings(root, { nameLists: { claude: "star-trek" }, secondaryNameLists: { claude: "muppets" } });
  const room = Array.from({ length: 6 }, () => join().name);
  assert.deepEqual(room, trek.slice(0, 6), "next one up, in order");
  // Only a secondary list picked: the platform's default list comes first.
  saveSettings(root, { nameLists: {}, secondaryNameLists: { codex: "muppets" } });
  const other = store.create({ title: "Codex room" }).room.id;
  assert.equal(store.join(other, { model: "test", engine: "Codex" }).member.name, channelNames.codex[0]);
  // Random: the last name still free, from all twenty-four.
  saveSettings(root, { randomizeNames: true, nameLists: { claude: "star-trek" }, secondaryNameLists: { claude: "muppets" } });
  draw = 0.999;
  const second = store.create({ title: "Random room" }).room.id;
  const pick = () => store.join(second, { model: "test", engine: "Claude Code" }).member.name;
  assert.deepEqual([pick(), pick()], ["Rizzo", "Bunsen"]);
  draw = 0;
  assert.equal(pick(), "Kirk");
  // Random never gives a name an active member holds.
  assert.ok(![pick(), pick(), pick()].some((name) => ["Rizzo", "Bunsen", "Kirk"].includes(name)));
});

test("the settings API saves and reports secondary lists and the random option", async (t) => {
  const root = tempRoot(t, () => app.close());
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  const call = async (path, method = "GET", body) => {
    const response = await fetch(app.url + path, {
      method,
      headers: { Authorization: `Bearer ${app.control}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  const initial = (await call("/api/settings")).data;
  assert.equal(initial.randomizeNames, false);
  assert.equal(initial.secondaryNameLists.codex, "");
  const saved = await call("/api/settings", "PUT", { nameLists: { codex: "star-trek" }, secondaryNameLists: { codex: "muppets" }, randomizeNames: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.randomizeNames, true);
  assert.equal(saved.data.secondaryNameLists.codex, "muppets");
  assert.equal(saved.data.secondaryNameLists.claude, "");
  assert.deepEqual(readSettings(root).secondaryNameLists, { codex: "muppets" });
  const library = (await call("/api/name-lists")).data;
  assert.deepEqual(library.lists.find((l) => l.id === "muppets").secondaryFor, ["codex"]);
  assert.deepEqual(library.lists.find((l) => l.id === "muppets").usedBy, []);
  assert.deepEqual(library.lists.find((l) => l.id === "star-trek").usedBy, ["codex"]);
  // A refused request saves nothing, including the random option sent with it.
  const clash = await call("/api/settings", "PUT", { secondaryNameLists: { codex: "star-trek" }, randomizeNames: false });
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, /secondary list must be different/);
  assert.equal(readSettings(root).randomizeNames, true);
  assert.equal((await call("/api/settings", "PUT", { randomizeNames: "yes" })).status, 400);
  assert.equal((await call("/api/settings", "PUT", { secondaryNameLists: { codex: "" } })).data.secondaryNameLists.codex, "");
  assert.deepEqual(readSettings(root).secondaryNameLists, {});
  // Clearing the orchestrator-name check: a secondary list's name can't be the orchestrator's.
  const taken = await call("/api/settings", "PUT", { secondaryNameLists: { grok: "muppets" }, orchestratorName: "Kermit" });
  assert.equal(taken.status, 409);
  assert.match(taken.data.error, /Kermit is in the names for Grok Build/);
});

test("a work channel database from the build that allowed twenty-four slots is brought back to twelve", (t) => {
  const root = tempRoot(t, () => c?.close());
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  const id = c.create({ title: "Old" }).channel.id;
  const joinAgent = () => c.join(id, { invite: c.channel(id).invite, engine: "codex" }).self;
  const first = joinAgent(), second = joinAgent();
  c.close();
  c = undefined;
  // Put the slot column back the way that build left it, with an agent in a slot past the twelfth.
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  db.exec(`DROP INDEX IF EXISTS agents_active_slot;
    ALTER TABLE agents RENAME COLUMN slot TO previousSlot;
    ALTER TABLE agents ADD COLUMN slot INTEGER CHECK(slot >= 0 AND slot < 24);
    UPDATE agents SET slot=previousSlot;
    ALTER TABLE agents DROP COLUMN previousSlot;`);
  db.prepare("UPDATE agents SET slot=15 WHERE id=?").run(second.id);
  db.close();
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.equal(c.agent(id, first.id).slot, 0, "a slot within A-L is kept");
  assert.equal(c.agent(id, second.id).slot, 1, "an agent in a slot past L moves to the first free slot");
  assert.equal(c.agent(id, second.id).name, second.name, "and keeps its name");
  assert.throws(() => c.run("UPDATE agents SET slot=12 WHERE id=?", second.id), /CHECK/, "the database allows only twelve slots again");
});
