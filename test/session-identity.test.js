import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  SessionIdentityResolver,
  identityRequest,
} from "../src/session-identity.js";
import { Channels } from "../src/channels.js";
import { channelMessageIdentity, channelMemberLabel } from "../web/channels.js";
import { engineNames } from "../src/engines.js";

const id = "11111111-2222-4333-8444-555555555555";
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-identity-"));
  let close = () => {};
  t.after(() => {
    close();
    rmSync(root, { recursive: true, force: true });
  });
  let now = 0;
  return {
    root,
    resolver: new SessionIdentityResolver({
      userHome: root,
      env: {},
      now: () => now,
    }),
    expire: () => {
      now += 16000;
    },
    onClose: (fn) => {
      close = fn;
    },
  };
}
function write(root, path, value) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(
    full,
    typeof value === "string" ? value : JSON.stringify(value),
    "utf8",
  );
}
function db(root, path, init) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  const database = new DatabaseSync(full);
  try {
    init(database);
  } finally {
    database.close();
  }
}
const protobuf = (field, text) => {
  const bytes = Buffer.isBuffer(text) ? text : Buffer.from(text);
  const integer = (n) => {
    const out = [];
    do {
      let b = n & 127;
      n = Math.floor(n / 128);
      out.push(b | (n ? 128 : 0));
    } while (n);
    return Buffer.from(out);
  };
  return Buffer.concat([integer(field * 8 + 2), integer(bytes.length), bytes]);
};

test("local session identity readers use exact IDs and session metadata", (t) => {
  const { root, resolver, expire } = fixture(t);
  db(root, ".codex/state_5.sqlite", (d) => {
    d.exec("CREATE TABLE threads(id TEXT,model TEXT,reasoning_effort TEXT)");
    d.prepare("INSERT INTO threads VALUES(?,?,?)").run(
      id,
      "fixture-codex",
      "high",
    );
  });
  assert.deepEqual(resolver.resolve("Codex", id), {
    model: "fixture-codex",
    effort: "high",
  });
  assert.equal(resolver.resolve("Codex", "../../secret").model, undefined);
  assert.equal(resolver.resolve("Codex", id.replace(/^1/, "9")).model, "");
  db(root, `.gemini/antigravity-cli/conversations/${id}.db`, (d) => {
    d.exec("CREATE TABLE gen_metadata(idx INTEGER,data BLOB)");
    d.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(
      1,
      protobuf(
        1,
        Buffer.concat([
          protobuf(19, "fixture-neon"),
          protobuf(21, "Fixture Neon (XHigh)"),
        ]),
      ),
    );
  });
  assert.deepEqual(resolver.resolve("Antigravity", id), {
    model: "fixture-neon",
    effort: "xhigh",
  });
  write(
    root,
    `.claude/projects/project/${id}.jsonl`,
    [
      {
        sessionId: id,
        type: "assistant",
        message: { model: "fixture-claude" },
      },
      { sessionId: id, type: "user", message: { model: "must-ignore" } },
    ]
      .map(JSON.stringify)
      .join("\n"),
  );
  assert.deepEqual(resolver.resolve("Claude Code", id), {
    model: "fixture-claude",
    effort: "",
  });
  write(
    root,
    `.gemini/tmp/project/chats/session-today-${id.slice(0, 8)}.json`,
    { sessionId: id, messages: [{ type: "gemini", model: "fixture-gemini" }] },
  );
  assert.deepEqual(resolver.resolve("Gemini CLI", id), {
    model: "fixture-gemini",
    effort: "",
  });
  write(
    root,
    `.copilot/session-state/${id}/events.jsonl`,
    [
      {
        type: "session.start",
        data: { sessionId: id, selectedModel: "old", reasoningEffort: "low" },
      },
      {
        type: "session.model_change",
        data: { newModel: "fixture-copilot", reasoningEffort: "high" },
      },
      {
        type: "session.model_change",
        agentId: "child",
        data: { newModel: "ignore-subagent" },
      },
    ]
      .map(JSON.stringify)
      .join("\n"),
  );
  assert.deepEqual(resolver.resolve("GitHub Copilot CLI", id), {
    model: "fixture-copilot",
    effort: "high",
  });
  db(root, ".local/share/opencode/opencode.db", (d) => {
    d.exec("CREATE TABLE session_v2(id TEXT,model TEXT)");
    d.prepare("INSERT INTO session_v2 VALUES(?,?)").run(
      "ses_fixture",
      JSON.stringify({
        id: "fixture-open",
        providerID: "provider",
        variant: "high",
      }),
    );
  });
  assert.deepEqual(resolver.resolve("OpenCode v2", "ses_fixture"), {
    model: "provider/fixture-open",
    effort: "high",
  });
  // Re-read after the cache window; do not permanently cache a missing runtime.
  db(root, ".codex/state_5.sqlite", (d) =>
    d
      .prepare("UPDATE threads SET model=?,reasoning_effort=? WHERE id=?")
      .run("changed", "low", id),
  );
  expire();
  assert.deepEqual(resolver.resolve("codex", id), {
    model: "changed",
    effort: "low",
  });
});

test("all platforms accept identity aliases and request missing runtime details without guessing", (t) => {
  const { root, resolver, onClose } = fixture(t),
    channels = new Channels(root, { identityResolver: resolver });
  onClose(() => channels.close());
  const channel = channels.create({ title: "Platforms" }).channel.id;
  for (const engine of [...Object.values(engineNames), "Gemini CLI"]) {
    const joined = channels.join(channel, {
      engine,
      invite: channels.channel(channel).invite,
      sessionId: id,
    });
    assert.equal(joined.self.model, "");
    assert.deepEqual(joined.identityRequest.fields, ["model", "effort"]);
    const updated = channels.updateIdentity(channel, joined.self.id, {
      modelId: "reported-runtime",
      reasoningEffort: "high",
    });
    assert.equal(updated.model, "reported-runtime");
    assert.equal(updated.effort, "high");
    assert.equal(identityRequest(updated), undefined);
  }
  assert.equal(
    identityRequest({ model: "real", effort: "not exposed" }),
    undefined,
  );
});

test("backfill repairs incomplete saved message labels and never replaces known historical models", (t) => {
  const { root, resolver, expire, onClose } = fixture(t),
    channels = new Channels(root, { identityResolver: resolver });
  onClose(() => channels.close());
  const channel = channels.create({ title: "Migration" }).channel.id;
  const joined = channels.join(channel, {
    engine: "Codex",
    invite: channels.channel(channel).invite,
    sessionName: id,
  });
  const sent = channels.message(channel, joined.self, {
    text: "Initially unreported",
  });
  db(root, ".codex/state_5.sqlite", (d) => {
    d.exec("CREATE TABLE threads(id TEXT,model TEXT,reasoning_effort TEXT)");
    d.prepare("INSERT INTO threads VALUES(?,?,?)").run(
      id,
      "actual-model",
      "high",
    );
  });
  expire();
  const current = channels.snapshot(channel).agents[0];
  assert.equal(current.model, "actual-model");
  assert.equal(
    channelMessageIdentity(sent.payload.authorIdentity, current).effort,
    "high",
  );
  assert.equal(sent.payload.authorIdentity.model, ""); // Stored history untouched.
  assert.equal(
    channelMessageIdentity(
      { ...sent.payload.authorIdentity, model: "prior-model" },
      current,
    ).model,
    "prior-model",
  );
  channels.updateIdentity(channel, current.id, {
    model: "explicit-other-model",
    effort: "",
  });
  assert.equal(channels.snapshot(channel).agents[0].effort, ""); // No unrelated effort.
});


test("history name labels track the current member without changing the saved identity", () => {
  const agents = [{ id: "member-a", name: "Zack" }, { id: "member-b", name: "Alex" }];
  assert.equal(channelMemberLabel(agents, "member-a", "Alex"), "Zack (formerly Alex)");
  assert.equal(channelMemberLabel(agents, "member-a", "Zack"), "Zack");
  assert.equal(channelMemberLabel(agents, "member-b", "Alex"), "Alex");
  assert.equal(channelMemberLabel(agents, "human", "Human"), "Human");
  assert.equal(channelMemberLabel(agents, "missing", "Alex"), "Alex");
  agents[0].name = "Theo";
  assert.equal(channelMemberLabel(agents, "member-a", "Alex"), "Theo (formerly Alex)");
  assert.equal(channelMemberLabel(agents, "member-a", "Zack"), "Theo (formerly Zack)");
});
