import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  symlinkSync,
  mkdirSync,
  rmdirSync,
  lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { parsePersona, templatesDir } from "../src/persona.js";
import http from "node:http";

async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "converso-test-"));
  let now = 1000000;
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    storeOptions: { now: () => now, ...options },
    open: async () => {},
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (path, body, token = app.control) => {
    // These tests exercise the stick/lease primitives. Open an explicitly bid
    // round before the first claim; dedicated discussion tests verify ordering.
    if (path.endsWith("/claim") && !path.includes("artifact/")) {
      const roomId = path.split("/")[2];
      const rounds = app.participants.discussion;
      const state = rounds.snapshot(roomId);
      if (state.phase !== "speaking" && !state.paused) {
        for (const row of app.store.all(
          "SELECT * FROM members WHERE roomId=? AND leftAt IS NULL",
          roomId,
        )) {
          rounds.prepared(row);
          if (rounds.needsBid(row))
            rounds.bid(row, { roundId: state.bidRoundId, value: 5 });
        }
        if (!rounds.snapshot(roomId).active && rounds.members(roomId).length)
          rounds.queue(roomId);
      }
    }
    const response = await fetch(app.url + "/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const room = (await call("/rooms", { title: "Test room" })).data.room.id;
  const connect = async (name, extra = {}) => {
    const r = await call(`/rooms/${room}/join`, {
      name,
      engine: "Codex",
      model: "same-model",
      ...extra,
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  return { root, app, call, room, connect, tick: (ms) => (now += ms) };
}
test("brand assets and design stylesheet are served without exposing other local files", async (t) => {
  const { app } = await fixture(t);
  for (const path of [
    "/assets/brand/council-of-bots-square.png",
    "/assets/brand/council-of-bots-titlebar.png",
  ]) {
    const response = await fetch(app.url + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.deepEqual(
      [...new Uint8Array(await response.arrayBuffer()).slice(0, 8)],
      [137, 80, 78, 71, 13, 10, 26, 10],
    );
  }
  const css = await fetch(app.url + "/design.css");
  assert.equal(css.status, 200);
  assert.equal(css.headers.get("content-type"), "text/css");
  assert.match(await css.text(), /welcome-opening/);
  for (const [path, type, content] of [
    ["/channels.css", "text/css", "channel-layout"],
    ["/channels.js", "text/javascript", "createChannelUI"],
  ]) {
    const response = await fetch(app.url + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), type);
    assert.ok((await response.text()).includes(content));
  }
  for (const path of [
    "/assets/brand/missing.png",
    "/assets/brand/README.md",
    "/src/config.js",
  ])
    assert.equal((await fetch(app.url + path)).status, 404);
});

test("same-platform sessions have independent identities and only one concurrent speaker", async (t) => {
  const { call, room, connect } = await fixture(t);
  const alice = await connect("Alice"),
    bob = await connect("Bob");
  assert.notEqual(alice.token, bob.token);
  assert.notEqual(alice.workspace, bob.workspace);
  const claims = await Promise.all(
    [alice, bob].map((m) => call(`/rooms/${room}/claim`, {}, m.token)),
  );
  assert.deepEqual(claims.map((c) => c.status).sort(), [200, 409]);
  const i = claims.findIndex((c) => c.status === 200),
    winner = [alice, bob][i],
    loser = [alice, bob][1 - i],
    stick = claims[i].data;
  const bad = await call(
    `/rooms/${room}/speak`,
    { token: stick.token, text: "wrong owner", requestId: "bad" },
    loser.token,
  );
  assert.equal(bad.status, 409);
  assert.equal(
    (await call(`/rooms/${room}/human`, { text: "Human can interrupt" }))
      .status,
    200,
  );
  const body = {
    token: stick.token,
    text: "A useful contribution",
    requestId: "repeat",
  };
  const sent = await call(`/rooms/${room}/speak`, body, winner.token);
  assert.equal(sent.status, 200);
  assert.deepEqual(
    (await call(`/rooms/${room}/speak`, body, winner.token)).data,
    sent.data,
  );
  const history = (await call(`/rooms/${room}/history`)).data.events.filter(
    (e) => e.type === "message",
  );
  assert.equal(history.length, 2);
  assert.equal(
    (await call(`/rooms/${room}/claim`, {}, loser.token)).status,
    200,
  );
  const snapshot = (await call(`/rooms/${room}`)).data;
  assert.equal(snapshot.members.length, 2);
  assert.ok(snapshot.members.every((m) => !("secret" in m)));
  assert.ok(!("token" in snapshot.stick));
});
test("120 second stick expiry fences old sender; heartbeats preserve presence", async (t) => {
  const { call, room, connect, tick } = await fixture(t, {
    presenceMs: 300000,
  });
  const a = await connect("Alice"),
    b = await connect("Bob");
  const held = (await call(`/rooms/${room}/claim`, {}, a.token)).data;
  tick(120001);
  assert.equal(
    (
      await call(
        `/rooms/${room}/speak`,
        { token: held.token, text: "too late", requestId: "late" },
        a.token,
      )
    ).status,
    409,
  );
  assert.equal((await call(`/rooms/${room}/claim`, {}, b.token)).status, 200);
});
test("artifact claims fence stale writers, retain deletion versions, and materialize bytes", async (t) => {
  const { call, room, connect, tick, root } = await fixture(t, {
    presenceMs: 1000000,
  });
  const a = await connect("Alice"),
    b = await connect("Bob"),
    path = "notes/design.md";
  const claims = await Promise.all(
    [a, b].map((m) => call(`/rooms/${room}/artifact/claim`, { path }, m.token)),
  );
  assert.deepEqual(claims.map((c) => c.status).sort(), [200, 409]);
  const i = claims.findIndex((c) => c.status === 200),
    owner = [a, b][i],
    other = [a, b][1 - i],
    old = claims[i].data;
  tick(300001);
  const fresh = (
    await call(`/rooms/${room}/artifact/claim`, { path }, other.token)
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { path, token: old.token, version: 0, content: "stale" },
        owner.token,
      )
    ).status,
    409,
  );
  const result = await call(
    `/rooms/${room}/artifact/publish`,
    { path, token: fresh.token, version: fresh.version, content: "Latest ✓" },
    other.token,
  );
  assert.equal(result.status, 200);
  assert.equal(result.data.version, 1);
  assert.equal(
    readFileSync(join(root, "rooms", room, "artifacts", path), "utf8"),
    "Latest ✓",
  );
  const next = (
    await call(`/rooms/${room}/artifact/claim`, { path }, owner.token)
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/delete`,
        { path, token: next.token, version: 0 },
        owner.token,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/delete`,
        { path, token: next.token, version: 1 },
        owner.token,
      )
    ).data.version,
    2,
  );
  const recreate = (
    await call(`/rooms/${room}/artifact/claim`, { path }, other.token)
  ).data;
  assert.equal(recreate.version, 2);
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { path, token: recreate.token, version: 2, content: "Recreated" },
        other.token,
      )
    ).data.version,
    3,
  );
});
test("artifact path validation and symlink containment", async (t) => {
  const { call, room, connect, root } = await fixture(t);
  const a = await connect("Alice");
  for (const path of [
    "../outside",
    "/absolute",
    "a//b",
    "a/../b",
    "C:/x",
    "CON.txt",
    "nul",
    "com1.txt",
    "Upper.txt",
    "a:b",
    "a\\b",
    "a.",
  ])
    assert.equal(
      (await call(`/rooms/${room}/artifact/claim`, { path }, a.token)).status,
      400,
      path,
    );
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(
    outside,
    join(root, "rooms", room, "artifacts", "escape"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const lease = (
    await call(
      `/rooms/${room}/artifact/claim`,
      { path: "escape/file.txt" },
      a.token,
    )
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        {
          path: "escape/file.txt",
          token: lease.token,
          version: 0,
          content: "bad",
        },
        a.token,
      )
    ).status,
    400,
  );
});
test("wait alerts on human messages, preserves cursors, and history pages do not lose events", async (t) => {
  const { call, room, connect, app } = await fixture(t);
  const a = await connect("Alice");
  const cursor = (await call(`/rooms/${room}`)).data.cursor;
  const waiting = call(
    `/rooms/${room}/wait?after=${cursor}&timeout=5000`,
    undefined,
    a.token,
  );
  await call(`/rooms/${room}/human`, { text: "New question" });
  const result = (await waiting).data;
  assert.equal(result.events[0].payload.text, "New question");
  for (let i = 0; i < 205; i++) app.store.human(room, `message ${i}`);
  const first = (await call(`/rooms/${room}/history?after=${result.cursor}`))
    .data;
  assert.equal(first.events.length, 200);
  assert.equal(first.hasMore, true);
  let last = first;
  const replay = [...first.events];
  while (last.hasMore) {
    last = (await call(`/rooms/${room}/history?after=${last.cursor}`)).data;
    replay.push(...last.events);
  }
  assert.deepEqual(
    replay.filter((e) => e.type === "message").map((e) => e.payload.text),
    Array.from({ length: 205 }, (_, i) => `message ${i}`),
  );
  const timeout = (
    await call(
      `/rooms/${room}/wait?after=${last.cursor}&timeout=1`,
      undefined,
      a.token,
    )
  ).data;
  assert.equal(timeout.cursor, last.cursor);
  assert.equal(timeout.events.length, 0);
});
test("SSE replays and streams ordered events", async (t) => {
  const { call, room, app } = await fixture(t);
  const ac = new AbortController();
  t.after(() => ac.abort());
  await call(`/rooms/${room}/human`, { text: "Before subscribe" });
  const response = await fetch(app.url + `/api/rooms/${room}/events?after=0`, {
    signal: ac.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  let text = "";
  while (!text.includes("Before subscribe"))
    text += new TextDecoder().decode((await reader.read()).value);
  await call(`/rooms/${room}/human`, { text: "After subscribe" });
  while (!text.includes("After subscribe"))
    text += new TextDecoder().decode((await reader.read()).value);
  const rows = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5)));
  assert.ok(rows.length >= 3);
  assert.deepEqual(
    rows.map((r) => r.id),
    [...rows.map((r) => r.id)].sort((a, b) => a - b),
  );
  ac.abort();
});
test("leave and missed heartbeat release claims while preserving history", async (t) => {
  const { call, room, connect, tick } = await fixture(t);
  const a = await connect("Alice");
  await call(`/rooms/${room}/claim`, {}, a.token);
  await call(`/rooms/${room}/artifact/claim`, { path: "draft.txt" }, a.token);
  tick(60001);
  const snapshot = (await call(`/rooms/${room}`)).data;
  assert.ok(snapshot.members[0].leftAt);
  assert.equal(snapshot.stick, null);
  assert.equal(snapshot.leases.length, 0);
  assert.equal(
    (await call(`/rooms/${room}/heartbeat`, {}, a.token)).status,
    401,
  );
  assert.equal(
    (
      await call(`/rooms/${room}/join`, {
        name: "alice",
        engine: "Codex",
        model: "same",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/rooms/${room}/join`, {
        name: "Alice",
        engine: "Codex",
        model: "same",
      })
    ).status,
    409,
  );
});
test("restart preserves messages, persona and artifacts, invalidates sessions, and rejects duplicate authorities", async (t) => {
  const f = await fixture(t);
  const { call, room, connect, root, app } = f;
  const a = await connect("Override", {
    persona: {
      filename: "lucy.md",
      content: "---\nname: Lucy\n---\nA pragmatic teammate.",
    },
  });
  assert.equal(a.member.name, "Lucy");
  assert.match(a.persona.content, /pragmatic/);
  assert.match(
    readFileSync(join(a.workspace, "PERSONA.md"), "utf8"),
    /pragmatic/,
  );
  await call(`/rooms/${room}/human`, { text: "Remember this" });
  const lease = (
    await call(`/rooms/${room}/artifact/claim`, { path: "note.md" }, a.token)
  ).data;
  await call(
    `/rooms/${room}/artifact/publish`,
    { path: "note.md", token: lease.token, version: 0, content: "persistent" },
    a.token,
  );
  await assert.rejects(
    startServer({ root, port: 0, personasDir: join(root, "personas") }),
    /already owns/,
  );
  await app.close();
  const again = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
  });
  t.after(() => again.close());
  assert.equal(
    again.store.history(room).events.filter((e) => e.type === "message").length,
    1,
  );
  assert.equal(again.store.snapshot(room).artifacts.length, 1);
  assert.ok(again.store.snapshot(room).members[0].leftAt);
  assert.throws(() => again.store.auth(a.token, room), /expired/);
  await again.close();
});
test("auth and browser protections prevent cross-origin or unauthenticated mutations", async (t) => {
  const { call, room, app } = await fixture(t);
  assert.equal(
    (
      await call(
        `/rooms/${room}/join`,
        { name: "Alice", engine: "Codex", model: "x" },
        "wrong",
      )
    ).status,
    401,
  );
  const bad = await fetch(app.url + "/api/rooms", {
    method: "POST",
    headers: {
      Origin: "https://evil.example",
      "Content-Type": "application/json",
      Authorization: `Bearer ${app.control}`,
    },
    body: '{"title":"bad"}',
  });
  assert.equal(bad.status, 403);
  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.get(
      app.url + "/api/rooms",
      { headers: { Host: "evil.example" } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
  });
  assert.equal(hostStatus, 403);
  assert.equal(
    (await fetch(app.url + "/api/rooms", { method: "POST", body: "{}" }))
      .status,
    415,
  );
  assert.equal(
    (
      await fetch(app.url + "/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "[",
      })
    ).status,
    400,
  );
});
test("persona parsing supports explicit first names and rejects ambiguous documents", () => {
  for (const content of [
    "---\nfirst_name: Lucy\n---\n# Systems thinker",
    '---\nname: "Lucy"\n---',
    "\uFEFF---\r\nname: Lucy\r\nfocus: Systems\r\n---\r\nBody",
    "\uFEFFName: Lucy\nA teammate",
    "\uFEFF# Lucy\nA teammate",
    "Name: Lucy\nA teammate",
    "# Lucy\nA teammate",
  ]) {
    const parsed = parsePersona(content);
    assert.equal(parsed.name, "Lucy");
    assert.ok(!parsed.content.startsWith("\uFEFF"));
  }
  const withFocus = parsePersona(
    "\uFEFF---\r\nfirst_name: D'Andre\r\nfocus: Distributed systems\r\n---\r\nNotes",
    null,
  );
  assert.equal(withFocus.name, "D'Andre");
  assert.equal(withFocus.focus, "Distributed systems");
  assert.equal(withFocus.filename, "PERSONA.md");
  assert.equal(
    parsePersona('---\nname: "D\'Andre"\n---\nNotes', "").name,
    "D'Andre",
  );
  assert.throws(
    () => parsePersona("# Product Strategist\nNo first name"),
    /first name/,
  );
});

test("artifact previews escape executable markup and preserve binary downloads", async (t) => {
  const { call, room, connect, app } = await fixture(t);
  const a = await connect("Alice");
  const lease = (
    await call(
      `/rooms/${room}/artifact/claim`,
      { path: "unsafe.html" },
      a.token,
    )
  ).data;
  const content =
    "<script>globalThis.compromised=true</script><img src=x onerror=alert(1)>";
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { ...lease, content, mime: "text/html" },
        a.token,
      )
    ).status,
    200,
  );
  const preview = await fetch(
    app.url + `/api/rooms/${room}/artifact/view?path=unsafe.html`,
  );
  const html = await preview.text();
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.match(
    preview.headers.get("content-security-policy"),
    /default-src 'none'/,
  );
  const original = await fetch(
    app.url + `/api/rooms/${room}/artifact?path=unsafe.html`,
  );
  assert.equal(await original.text(), content);
  assert.match(original.headers.get("content-disposition"), /attachment/);
  const bytes = Buffer.from([0, 255, 12, 128]);
  const binary = (
    await call(`/rooms/${room}/artifact/claim`, { path: "bytes.bin" }, a.token)
  ).data;
  await call(
    `/rooms/${room}/artifact/publish`,
    {
      ...binary,
      content: bytes.toString("base64"),
      encoding: "base64",
      mime: "application/octet-stream",
    },
    a.token,
  );
  const downloaded = await fetch(
    app.url + `/api/rooms/${room}/artifact?path=bytes.bin`,
  );
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
});

test("SSE delivers messages larger than 16 KiB during both replay and live streaming", async (t) => {
  const { call, room, app } = await fixture(t);
  const ac = new AbortController();
  t.after(() => ac.abort());
  const largeA = "A".repeat(32000);
  const largeB = "B".repeat(32000);
  assert.equal(
    (await call(`/rooms/${room}/human`, { text: largeA })).status,
    200,
  );
  const response = await fetch(app.url + `/api/rooms/${room}/events?after=0`, {
    signal: ac.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const rows = [];
  const readUntil = async (needle) => {
    while (!rows.some((r) => r.payload?.text === needle)) {
      const chunk = await reader.read();
      assert.ok(!chunk.done, "SSE closed before delivering 32 KiB message");
      buffer += decoder.decode(chunk.value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n"))
          if (line.startsWith("data:")) rows.push(JSON.parse(line.slice(5)));
      }
    }
  };
  await readUntil(largeA);
  assert.equal(
    (await call(`/rooms/${room}/human`, { text: largeB })).status,
    200,
  );
  await readUntil(largeB);
  assert.ok(rows.some((r) => r.payload.text === largeA));
  assert.ok(rows.some((r) => r.payload.text === largeB));
  ac.abort();
});

test("artifact tombstone/directory replacements survive restart and dangling symlinks are rejected", async (t) => {
  const { call, room, connect, root, app } = await fixture(t);
  const a = await connect("Alice");
  // Path A: publish file -> delete file -> publish nested file under that path name.
  let lease = (
    await call(`/rooms/${room}/artifact/claim`, { path: "foo" }, a.token)
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { ...lease, content: "one" },
        a.token,
      )
    ).status,
    200,
  );
  lease = (
    await call(`/rooms/${room}/artifact/claim`, { path: "foo" }, a.token)
  ).data;
  assert.equal(
    (await call(`/rooms/${room}/artifact/delete`, lease, a.token)).status,
    200,
  );
  lease = (
    await call(
      `/rooms/${room}/artifact/claim`,
      { path: "foo/bar.txt" },
      a.token,
    )
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { ...lease, content: "nested" },
        a.token,
      )
    ).status,
    200,
  );
  // Path B: publish nested file -> delete nested file -> publish file at the old directory name.
  lease = (
    await call(
      `/rooms/${room}/artifact/claim`,
      { path: "sub/item.txt" },
      a.token,
    )
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { ...lease, content: "inside" },
        a.token,
      )
    ).status,
    200,
  );
  lease = (
    await call(
      `/rooms/${room}/artifact/claim`,
      { path: "sub/item.txt" },
      a.token,
    )
  ).data;
  assert.equal(
    (await call(`/rooms/${room}/artifact/delete`, lease, a.token)).status,
    200,
  );
  lease = (
    await call(`/rooms/${room}/artifact/claim`, { path: "sub" }, a.token)
  ).data;
  const subPub = await call(
    `/rooms/${room}/artifact/publish`,
    { ...lease, content: "now-a-file" },
    a.token,
  );
  assert.equal(subPub.status, 200);
  assert.equal(subPub.data.materializationWarning, undefined);
  // Dangling symlink must be rejected even though existsSync() is false.
  const vanish = join(root, "vanish-dir");
  mkdirSync(vanish);
  symlinkSync(
    vanish,
    join(root, "rooms", room, "artifacts", "broken"),
    process.platform === "win32" ? "junction" : "dir",
  );
  rmdirSync(vanish);
  lease = (
    await call(
      `/rooms/${room}/artifact/claim`,
      { path: "broken/x.txt" },
      a.token,
    )
  ).data;
  assert.equal(
    (
      await call(
        `/rooms/${room}/artifact/publish`,
        { ...lease, content: "escape" },
        a.token,
      )
    ).status,
    400,
  );
  // Restart must rematerialize cleanly without throwing on tombstones or replaced paths.
  await app.close();
  const restarted = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    open: async () => {},
  });
  t.after(() => restarted.close());
  assert.equal(
    readFileSync(
      join(root, "rooms", room, "artifacts", "foo", "bar.txt"),
      "utf8",
    ),
    "nested",
  );
  assert.ok(lstatSync(join(root, "rooms", room, "artifacts", "sub")).isFile());
  assert.equal(
    readFileSync(join(root, "rooms", room, "artifacts", "sub"), "utf8"),
    "now-a-file",
  );
  await restarted.close();
});

test("stick release, lease renew/release, archived human block, wait validation, and Sec-Fetch-Site", async (t) => {
  const { call, room, connect, tick, app } = await fixture(t, {
    presenceMs: 1000000,
  });
  const a = await connect("Alice");
  const b = await connect("Bob");
  // Talking stick release allows another member to claim immediately.
  const stick = (await call(`/rooms/${room}/claim`, {}, a.token)).data;
  assert.equal(
    (await call(`/rooms/${room}/release`, { token: stick.token }, a.token))
      .status,
    200,
  );
  const stickB = (await call(`/rooms/${room}/claim`, {}, b.token)).data;
  assert.ok(stickB.token);
  assert.equal(
    (await call(`/rooms/${room}/release`, { token: stickB.token }, b.token))
      .status,
    200,
  );
  // Lease renew extends expiry and release frees it for another member.
  const lease = (
    await call(`/rooms/${room}/artifact/claim`, { path: "plan.md" }, a.token)
  ).data;
  tick(200000);
  const renewed = await call(`/rooms/${room}/artifact/renew`, lease, a.token);
  assert.equal(renewed.status, 200);
  assert.ok(renewed.data.expiresAt > lease.expiresAt);
  tick(200000);
  assert.equal(
    (await call(`/rooms/${room}/artifact/claim`, { path: "plan.md" }, b.token))
      .status,
    409,
  );
  assert.equal(
    (await call(`/rooms/${room}/artifact/release`, lease, a.token)).status,
    200,
  );
  assert.equal(
    (await call(`/rooms/${room}/artifact/claim`, { path: "plan.md" }, b.token))
      .status,
    200,
  );
  // Invalid wait timeout returns 400.
  assert.equal(
    (await call(`/rooms/${room}/wait?after=0&timeout=abc`, undefined, a.token))
      .status,
    400,
  );
  // Cross-site Sec-Fetch-Site on /api/* is rejected; case-insensitive JSON Content-Type accepted.
  const crossSite = await fetch(`${app.url}/api/engines`, {
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(crossSite.status, 403);
  const mixedCt = await fetch(`${app.url}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "Application/JSON; charset=utf-8",
      Authorization: `Bearer ${app.control}`,
    },
    body: JSON.stringify({ title: "Case CT room" }),
  });
  assert.equal(mixedCt.status, 201);
  // Ended and archived rooms reject human messages until reopened.
  await call(`/rooms/${room}/leave`, {}, a.token);
  await call(`/rooms/${room}/leave`, {}, b.token);
  assert.equal((await call(`/rooms/${room}/end`, {})).status, 200);
  assert.equal(
    (await call(`/rooms/${room}/human`, { text: "Blocked" })).status,
    409,
  );
  assert.equal(
    (await call(`/rooms/${room}/archive`, { archived: true })).status,
    200,
  );
  assert.equal(
    (await call(`/rooms/${room}/human`, { text: "Still blocked" })).status,
    409,
  );
  assert.equal((await call(`/rooms/${room}/reopen`, {})).status, 200);
  assert.equal(
    (await call(`/rooms/${room}/human`, { text: "Allowed" })).status,
    200,
  );
  // Store.tx() recovers cleanly after an inner failure and continues emitting events.
  let seen = 0;
  app.store.on("event", () => seen++);
  assert.throws(() =>
    app.store.tx(() => {
      throw new Error("boom");
    }),
  );
  app.store.human(room, "After rollback");
  assert.equal(seen, 1);
});

test("persona library API supports browsing, creating, editing, deleting, and restoring without altering repo templates", async (t) => {
  const { app, root } = await fixture(t);
  const yuiTemplateBefore = readFileSync(join(templatesDir, "yui.md"), "utf8");
  const req = async (path, method = "GET", body, token = app.browserToken) => {
    const res = await fetch(app.url + "/api" + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };

  // Initial list seeds 28 defaults into the isolated personasDir.
  const initial = await req("/personas");
  assert.equal(initial.status, 200);
  assert.equal(initial.data.personas.length, 28);
  assert.equal(initial.data.missingDefaultsCount, 0);

  // Unauthenticated mutation is rejected.
  assert.equal(
    (await req("/personas", "POST", { name: "Quinn", body: "Architect" }, ""))
      .status,
    401,
  );

  // Create a new persona.
  const created = await req("/personas", "POST", {
    name: "Quinn",
    subtitle: "Systems Thinking",
    focus: "Systems & clarity",
    body: "You are Quinn, focused on crisp decomposition and verifiable designs.",
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.id, "quinn.md");
  assert.equal(created.data.name, "Quinn");
  assert.equal(created.data.focus, "Systems & clarity");
  assert.equal(created.data.subtitle, "Systems Thinking");
  assert.equal(
    readFileSync(join(root, "personas", "quinn.md"), "utf8"),
    created.data.content,
  );

  // Duplicate name is rejected with 409.
  assert.equal(
    (await req("/personas", "POST", { name: "quinn", body: "Duplicate" }))
      .status,
    409,
  );

  // Edit a default persona in place without modifying persona-templates/.
  const edited = await req("/personas/yui.md", "PUT", {
    name: "Yui",
    subtitle: "Interaction Craft",
    focus: "Custom UX focus",
    body: "Updated Yui instructions.",
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.focus, "Custom UX focus");
  assert.equal(edited.data.subtitle, "Interaction Craft");
  assert.equal(
    readFileSync(join(templatesDir, "yui.md"), "utf8"),
    yuiTemplateBefore,
  );

  // Invalid / traversal / reserved persona IDs are rejected.
  assert.equal((await req("/personas/con.md", "DELETE")).status, 400);
  assert.equal((await req("/personas/..%2Fevil.md", "DELETE")).status, 400);
  assert.equal((await req("/personas/missing.md", "DELETE")).status, 404);

  // Delete a custom persona and a default persona.
  assert.equal((await req("/personas/quinn.md", "DELETE")).status, 200);
  assert.equal((await req("/personas/archie.md", "DELETE")).status, 200);
  const afterDelete = await req("/personas");
  assert.equal(afterDelete.data.personas.length, 27);
  assert.equal(afterDelete.data.missingDefaultsCount, 1);

  // Restore missing defaults brings back archie.md without overwriting edited yui.md.
  const restored = await req("/personas/restore", "POST", {});
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.data.restored, ["archie.md"]);
  assert.equal(restored.data.missingDefaultsCount, 0);
  assert.equal(
    restored.data.personas.find((s) => s.id === "yui.md").focus,
    "Custom UX focus",
  );
  assert.equal(
    readFileSync(join(templatesDir, "yui.md"), "utf8"),
    yuiTemplateBefore,
  );
});
