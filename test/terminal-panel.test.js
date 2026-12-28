import test from "node:test";
import assert from "node:assert/strict";
import { LIMITS, clampGeometry, splitUtf8, createLineReader, createSequencer, createInputQueue, terminalView, keySequence, ctrlChar, keyAction, createDrawQueue, followsLaunch, mergeable, arrowKey } from "../web/channel-terminal.js";

const bytes = (s) => new TextEncoder().encode(s).length;

test("geometry stays within the contract's bounds", () => {
  assert.deepEqual(clampGeometry(500, 300), { cols: 240, rows: 100 });
  assert.deepEqual(clampGeometry(1, 0.5), { cols: 2, rows: 2 });
  assert.deepEqual(clampGeometry(NaN, undefined), { cols: 80, rows: 24 });
  assert.deepEqual(clampGeometry(97.8, 31.2), { cols: 97, rows: 31 });
});

test("input splits into pieces of at most 16 KiB of UTF-8, never inside a character", () => {
  assert.deepEqual(splitUtf8("abc", 2), ["ab", "c"]);
  // 東 is three bytes and 😀 four; neither may be cut.
  assert.deepEqual(splitUtf8("a東😀", 4), ["a東", "😀"]);
  const paste = "東".repeat(6000); // 18,000 bytes
  const pieces = splitUtf8(paste);
  assert.equal(pieces.join(""), paste);
  assert.ok(pieces.every((p) => bytes(p) <= LIMITS.inputBytes));
  assert.equal(pieces.length, 2);
  assert.deepEqual(splitUtf8(""), []);
});

test("frames come from NDJSON lines split anywhere, including inside a character", () => {
  const frames = [];
  const push = createLineReader((f) => frames.push(f));
  const wire = new TextEncoder().encode('{"type":"output","seq":1,"data":"東京"}\n{"type":"ping"}\n\n{"type":"res');
  push(wire.slice(0, 33)); // ends inside 京
  push(wire.slice(33));
  assert.deepEqual(frames, [{ type: "output", seq: 1, data: "東京" }, { type: "ping" }]);
  push(new TextEncoder().encode('ize","seq":2,"cols":90,"rows":30}\n'));
  assert.deepEqual(frames.at(-1), { type: "resize", seq: 2, cols: 90, rows: 30 });
});

test("output and resize must follow the checkpoint in one unbroken sequence", () => {
  const s = createSequencer();
  assert.equal(s.accept({ type: "output", seq: 1 }), "gap", "nothing applies before a checkpoint");
  assert.equal(s.accept({ type: "checkpoint", seq: 7 }), "replace");
  assert.equal(s.accept({ type: "output", seq: 8 }), "apply");
  assert.equal(s.accept({ type: "resize", seq: 9 }), "apply");
  assert.equal(s.accept({ type: "output", seq: 11 }), "gap");
  assert.equal(s.accept({ type: "lease", writer: true }), "control");
  assert.equal(s.seq, 9);
});

test("the writer sends one request at a time in exact order, merging keys typed meanwhile", async () => {
  const sent = [];
  let release;
  const post = (kind, body) => { sent.push({ kind, ...body }); return new Promise((r) => { release = r; }); };
  const q = createInputQueue({ post, onLost: () => assert.fail("not lost") });
  assert.equal(q.type("x"), false, "no lease, nothing sent");
  q.setLease({ leaseId: "L", nextOrder: 1 });
  q.type("a");
  q.type("b"); q.resize(90, 30); q.type("c"); q.type("d");
  await Promise.resolve();
  assert.equal(sent.length, 1, "only one request out");
  release(); await new Promise((r) => setTimeout(r));
  release(); await new Promise((r) => setTimeout(r));
  release(); await new Promise((r) => setTimeout(r));
  release(); await new Promise((r) => setTimeout(r));
  assert.deepEqual(sent, [
    { kind: "input", leaseId: "L", order: 1, data: "a" },
    { kind: "input", leaseId: "L", order: 2, data: "b" },
    { kind: "resize", leaseId: "L", order: 3, cols: 90, rows: 30 },
    { kind: "input", leaseId: "L", order: 4, data: "cd" },
  ]);
});

test("a long paste goes in 16 KiB pieces with consecutive orders", async () => {
  const sent = [];
  const q = createInputQueue({ post: async (kind, body) => { sent.push(body); }, onLost: () => {} });
  q.setLease({ leaseId: "L", nextOrder: 1 });
  q.type("é".repeat(10000)); // 20,000 bytes
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent.map((b) => b.order), [1, 2]);
  assert.equal(sent.map((b) => b.data).join(""), "é".repeat(10000));
});

test("a failed request gives up the lease and drops what's queued, so nothing is sent twice or late", async () => {
  const sent = [];
  let lost = null, fail;
  const post = (kind, body) => { sent.push(body.data); return new Promise((_, reject) => { fail = reject; }); };
  const q = createInputQueue({ post, onLost: (e) => { lost = e; } });
  q.setLease({ leaseId: "L", nextOrder: 1 });
  q.type("a"); q.type("b");
  await Promise.resolve();
  fail(Object.assign(new Error("order"), { status: 409, code: "order_mismatch" }));
  await new Promise((r) => setTimeout(r));
  assert.equal(lost.code, "order_mismatch");
  assert.equal(q.writer, false);
  assert.equal(q.type("c"), false);
  assert.deepEqual(sent, ["a"]);
});

test("a new lease restarts the order and drops keys queued under the old one", async () => {
  const sent = [];
  let release;
  const q = createInputQueue({ post: (kind, body) => { sent.push(body); return new Promise((r) => { release = r; }); }, onLost: () => {} });
  q.setLease({ leaseId: "A", nextOrder: 1 });
  q.type("a"); q.type("stale");
  await Promise.resolve();
  q.setLease({ leaseId: "B", nextOrder: 1 });
  release(); await new Promise((r) => setTimeout(r));
  q.type("b");
  await Promise.resolve();
  assert.deepEqual(sent.map((b) => [b.leaseId, b.order, b.data]), [["A", 1, "a"], ["B", 1, "b"]]);
});

test("panel states follow the spec: typing only while live, running or starting, and the project working", () => {
  const view = (o) => terminalView({ name: "Ada", status: "running", phase: "working", connection: "live", writer: false, held: false, ...o });
  assert.deepEqual([view().state, view().canType, view().takeOver], ["Running", true, false]);
  assert.match(view().typing, /Type in the terminal to control Ada's CLI/);
  assert.match(view({ writer: true }).typing, /^Typing here goes to Ada's CLI\. Ctrl\+\] leaves the terminal\.$/);
  assert.deepEqual([view({ held: true }).typing, view({ held: true }).takeOver], ["Another browser view is typing here.", true]);
  assert.match(view({ status: "starting" }).note, /login or trust prompts/);
  assert.equal(view({ status: "starting" }).canType, true);
  for (const phase of ["stopping", "stopped"]) assert.deepEqual([view({ phase }).state, view({ phase }).canType], ["Stopped for now", false]);
  assert.equal(view({ phase: "finished" }).state, "Project ended");
  assert.deepEqual([view({ connection: "lost" }).state, view({ connection: "lost" }).canType], ["Browser disconnected", false]);
  assert.equal(view({ connection: "connecting" }).state, "Connecting");
  assert.deepEqual([view({ status: "exited", exitCode: 3 }).state, view({ status: "exited", exitCode: 3 }).canType], ["Session exited", false]);
  assert.match(view({ status: "exited", exitCode: 3 }).note, /Exit code 3\..*Start again on its card/);
  assert.deepEqual([view({ status: "exited", exitCode: 0, closedByYou: true }).state, view({ status: "exited", closedByYou: true }).canType], ["Closed by you", false]);
  assert.match(view({ status: "exited", exitCode: 3 }).note, /^Exit code 3\..*never restarts it by itself/);
  assert.equal(view({ status: "unknown" }).state, "Needs attention");
  assert.equal(view({ status: "closing" }).canType, false);
});

test("on-screen keys send the CLI's cursor-key form and control characters", () => {
  assert.equal(keySequence("up", false), "\x1b[A");
  assert.equal(keySequence("left", true), "\x1bOD");
  assert.equal(keySequence("escape"), "\x1b");
  assert.equal(keySequence("tab"), "\t");
  assert.equal(ctrlChar("c"), "\x03");
  assert.equal(ctrlChar("C"), "\x03");
  assert.equal(ctrlChar("["), "\x1b");
  assert.equal(ctrlChar(" "), "\x00");
  assert.equal(ctrlChar("1"), "1");
});

test("keys typed while this view's own claim is out wait for it, even once the lease shows as held", () => {
  const key = (o) => keyAction({ writer: false, claiming: false, canType: true, othersHold: false, ...o });
  assert.equal(key({ writer: true }), "send");
  assert.equal(key({}), "claim");
  assert.equal(key({ claiming: true, othersHold: true }), "buffer");
  assert.equal(key({ othersHold: true }), "drop", "another view is typing: Take control instead");
  assert.equal(key({ canType: false }), "drop", "never kept for later");
});

test("output that piles up during a draw joins one write, in order with resizes", async () => {
  const drawn = [], waits = [];
  const q = createDrawQueue((f) => { drawn.push(f.type === "output" ? f.data : `resize ${f.cols}`); return new Promise((r) => waits.push(r)); }, () => assert.fail("no error"));
  q.push({ type: "output", seq: 1, data: "a" });
  q.push({ type: "output", seq: 2, data: "b" });
  await new Promise((r) => setTimeout(r));
  q.push({ type: "output", seq: 3, data: "c" });
  q.push({ type: "output", seq: 4, data: "d" });
  q.push({ type: "resize", seq: 5, cols: 90, rows: 30 });
  q.push({ type: "output", seq: 6, data: "e" });
  for (let i = 0; i < 4; i++) { waits.shift()?.(); await new Promise((r) => setTimeout(r)); }
  assert.deepEqual(drawn, ["ab", "cd", "resize 90", "e"]);
});

test("after a reconnect, frames the old stream queued aren't drawn, and the draw under way finishes first", async () => {
  const drawn = [], waits = [];
  const q = createDrawQueue((f) => { drawn.push(f.data ?? f.type); return new Promise((r) => waits.push(r)); }, () => {});
  q.push({ type: "output", seq: 1, data: "old 1" });
  await new Promise((r) => setTimeout(r));
  q.push({ type: "resize", seq: 2, cols: 90, rows: 30 });
  q.push({ type: "output", seq: 3, data: "old 3" });
  q.restart();
  q.push({ type: "checkpoint", seq: 9, data: "new screen" });
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(drawn, ["old 1"], "the checkpoint waits for the draw under way");
  waits.shift()(); await new Promise((r) => setTimeout(r));
  assert.deepEqual(drawn, ["old 1", "new screen"]);
});

test("a view whose session ended follows the seat's next launch, and only then", () => {
  const ended = { launchId: "L1", connection: "ended" };
  assert.equal(followsLaunch(ended, { launchId: "L2", status: "running" }), true);
  assert.equal(followsLaunch({ launchId: "L1", connection: "closed" }, { launchId: "L2" }), true);
  assert.equal(followsLaunch(ended, { launchId: "L1" }), false, "same launch");
  assert.equal(followsLaunch(ended, null), false, "no terminal now");
  for (const connection of ["live", "connecting", "lost"]) assert.equal(followsLaunch({ launchId: "L1", connection }, { launchId: "L2" }), false, connection);
  assert.equal(followsLaunch({ launchId: null, connection: "ended" }, { launchId: "L2" }), false, "never attached");
});

test("keys typed meanwhile merge only as plain text: a control key is always its own write", async () => {
  const sent = [];
  let release;
  const post = (kind, body) => { sent.push(body.data); return new Promise((r) => { release = r; }); };
  const q = createInputQueue({ post, onLost: () => assert.fail("not lost") });
  q.setLease({ leaseId: "L", nextOrder: 1 });
  q.type("x"); // in flight
  for (const key of ["e", "m", "o", "j", "i", "\r", "\u001b[A", "u", "l", "\u0003", "\u007f", "z"]) q.type(key);
  for (let i = 0; i < 9; i++) { release?.(); await new Promise((r) => setTimeout(r)); }
  assert.deepEqual(sent, ["x", "emoji", "\r", "\u001b[A", "ul", "\u0003", "\u007f", "z"]);
  assert.equal(mergeable("ab", "c"), true);
  assert.equal(mergeable("ab", "\r"), false);
  assert.equal(mergeable("line\rnext", "z"), false, "a pasted chunk with Enter stays whole and alone");
});

test("a plain arrow on the member list is for the terminal; Alt+Down still opens the list", () => {
  assert.equal(arrowKey({ key: "ArrowDown" }), "down");
  assert.equal(arrowKey({ key: "ArrowUp" }), "up");
  assert.equal(arrowKey({ key: "ArrowDown", altKey: true }), null);
  assert.equal(arrowKey({ key: "Enter" }), null);
});
