import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channels } from "../src/channels.js";
import { ChannelContinue } from "../src/channel-continue.js";
import { channelFolder } from "../src/session-access.js";

function fixture(t, turn = async () => "# Handoff\nVerify the release.") {
  const root = mkdtempSync(join(tmpdir(), "council-continue-test-"));
  const channels = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  const source = channels.create({ title: "Release", purpose: "Verify release.", projectPath: root }).channel.id;
  const agent = channels.join(source, { invite: channels.channel(source).invite, engine: "codex", sessionName: "fixture" }).self;
  channels.message(source, null, { text: "Public direction." });
  channels.message(source, agent, { to: "human", text: "PRIVATE-DIRECTION" });
  channels.tasks.create(source, agent, { title: "Check release" });
  const sessions = [];
  const flow = new ChannelContinue(channels, {
    catalog: { resolve: async () => ({ engine: { executable: {} }, model: { defaultEffort: "medium" } }) },
    sessionFactory: (config) => {
      const session = { config, stops: 0, start: async () => {}, turn, stop: async () => { session.stops++; } };
      sessions.push(session);
      return session;
    },
  });
  t.after(async () => { await flow.close(); channels.close(); rmSync(root, { recursive: true, force: true }); });
  return { channels, flow, source, dir: channelFolder(root, source), sessions };
}

test("continuation context puts key references first and omits working files", (t) => {
  const { channels, flow, source, dir } = fixture(t);
  const add = (path, category) => {
    writeFileSync(join(dir, path), "fixture");
    return channels.files.register(source, null, { path, category });
  };
  const key = add("contract.json", "other");
  channels.files.update(source, null, key.id, { action: "set_key" });
  add("design.js");
  add("draft.md", "notes");
  add("sample.csv", "reference");
  const image = add("mockup.png");
  assert.equal(channels.files.raw(source, image.id).contentType, "image/png");
  writeFileSync(join(dir, "unregistered.png"), "fixture");
  add("layout.fig", "design");
  writeFileSync(join(dir, "scratch.txt"), "scratch");
  channels.end(source);
  const paths = flow.context(source).files.map((file) => file.relPath);
  assert.equal(paths[0], "contract.json");
  assert.deepEqual(paths.slice(1).sort(), ["layout.fig", "mockup.png", "sample.csv"]);
  assert.equal(channels.files.list(source).length, 7);
});

test("continuing requires an ended channel and reuses the selected document without a supervisor", async (t) => {
  const { channels, flow, source, dir, sessions } = fixture(t);
  assert.throws(() => flow.preview(source), { status: 409 });
  writeFileSync(join(dir, "HANDOFF-final.md"), "# Ready");
  channels.end(source);
  const preview = flow.preview(source);
  assert.equal(preview.openTasksCount, 1);
  assert.equal(preview.hasHandoff, true);
  const input = { key: "retry", handoffId: preview.handoffFiles[0].id };
  const result = await flow.continue(source, input);
  assert.deepEqual(await flow.continue(source, input), result);
  assert.equal(sessions.length, 0);
  assert.equal(readFileSync(join(channelFolder(channels.root, result.channelId), result.handoffFile), "utf8"), "# Ready");
  const fresh = channels.snapshot(result.channelId);
  assert.equal(fresh.agents.length, 0);
  assert.deepEqual(fresh.tasks, []);
  assert.equal(fresh.channel.projectPath, channels.root);
  assert.ok(fresh.channel.purpose.includes(source));
  assert.ok(fresh.channel.purpose.includes(result.handoffFile));
});

test("one transient supervisor uses public data, joins no channel, stops, and writes both handoffs", async (t) => {
  let resolveTurn, prompt, started;
  const ready = new Promise((resolve) => { started = resolve; });
  const { channels, flow, source, dir, sessions } = fixture(t, (text) => {
    prompt = text;
    started();
    return new Promise((resolve) => { resolveTurn = resolve; });
  });
  channels.end(source);
  assert.equal(flow.preview(source).hasHandoff, false);
  const input = { key: "same", engine: "codex", model: "demo", effort: "high" };
  const a = flow.continue(source, input), b = flow.continue(source, input);
  await ready;
  await assert.rejects(flow.continue(source, { ...input, key: "other" }), { status: 409 });
  assert.ok(prompt.includes("Public direction."));
  assert.ok(!prompt.includes("PRIVATE-DIRECTION"));
  assert.ok(!prompt.includes(channels.channel(source).invite));
  assert.ok(!prompt.includes(channels.root));
  resolveTurn("# Handoff\nNext step.");
  const [result, repeated] = await Promise.all([a, b]);
  assert.deepEqual(result, repeated);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].config.effort, "high");
  assert.equal(sessions[0].config.setupOnly, true);
  assert.equal(sessions[0].stops, 1);
  assert.equal(existsSync(sessions[0].config.workspace), false);
  for (const folder of [dir, channelFolder(channels.root, result.channelId)])
    assert.equal(readFileSync(join(folder, "HANDOFF.md"), "utf8"), "# Handoff\nNext step.\n");
  assert.equal(channels.snapshot(result.channelId).agents.length, 0);
});

test("failed model or registration leaves the source intact, without a new channel or orphan files", async (t) => {
  let failTurn = true;
  const { channels, flow, source, dir, sessions } = fixture(t, () => {
    if (failTurn) throw new Error("Model unavailable");
    return "# Handoff";
  });
  channels.end(source);
  const input = { key: "resubmit", engine: "codex", model: "demo" };
  await assert.rejects(flow.continue(source, input), /Model unavailable/);
  assert.equal(sessions[0].stops, 1);
  failTurn = false;
  channels.files = { findHandoffFiles: () => [], list: () => [], registerHandoff: () => { throw new Error("File registration failed"); } };
  await assert.rejects(flow.continue(source, input), /File registration failed/);
  assert.equal(sessions[1].stops, 1);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(channels.get("SELECT COUNT(*) n FROM channels").n, 1);
  channels.files = undefined;
  assert.ok((await flow.continue(source, input)).channelId);
});

test("preview lets the human return to actual child channels with their current names and states", async (t) => {
  const { channels, flow, source, dir } = fixture(t);
  writeFileSync(join(dir, "HANDOFF.md"), "# Next");
  channels.end(source);
  assert.deepEqual(flow.preview(source).continuations, []);
  const first = await flow.continue(source, { key: "first" });
  const second = await flow.continue(source, { key: "second" });
  channels.renameChannel(first.channelId, "Release verification");
  channels.end(first.channelId);
  const children = flow.preview(source).continuations;
  assert.deepEqual(children.map((child) => child.channelId), [second.channelId, first.channelId]);
  assert.equal(children[0].endedAt, null);
  assert.equal(children[1].title, "Release verification");
  assert.ok(children[1].endedAt);
  assert.deepEqual(flow.preview(first.channelId).continuations, []);
});

test("milestones reach the supervisor's input, and the new brief lists those not yet done without copying them", async (t) => {
  let prompt;
  const { channels, flow, source, sessions } = fixture(t, async (text) => { prompt = text; return "# Handoff"; });
  const m = (title, outcome) => channels.milestones.create(source, null, { title, outcome });
  const done = m("Discover", "Questions answered"), active = m("Build", "Feature works"), later = m("Ship", "Released");
  const act = (x, action, extra = {}) => channels.milestones.update(source, x.id, null, { version: channels.milestones.get(source, x.id).version, action, ...extra });
  act(done, "start"); act(done, "complete", { evidence: "Notes written" });
  act(active, "start");
  void later;
  channels.end(source);
  const context = flow.context(source);
  assert.deepEqual(context.milestones.map((x) => [x.id, x.status]), [["M-1", "done"], ["M-2", "active"], ["M-3", "planned"]]);
  const result = await flow.continue(source, { key: "plan", engine: "codex", model: "m" });
  assert.equal(sessions.length, 1);
  assert.match(prompt, /Feature works/);
  const fresh = channels.snapshot(result.channelId);
  assert.match(fresh.channel.purpose, /Milestones not yet done:\n- Build \(was active\): done when Feature works\n- Ship: done when Released/);
  assert.doesNotMatch(fresh.channel.purpose, /Discover/);
  assert.deepEqual(fresh.milestones, [], "they are not copied into the new channel");
});

test("a channel continued from an invite-only channel stays invite-only", async (t) => {
  const { channels, flow, source, dir } = fixture(t);
  writeFileSync(join(dir, "HANDOFF.md"), "# Next");
  channels.run("UPDATE channels SET teamSetup=0 WHERE id=?", source);
  channels.end(source);
  const child = await flow.continue(source, { key: "k" });
  assert.equal(channels.channel(child.channelId).teamSetup, 0);
});
