import test from "node:test";
import assert from "node:assert/strict";
import { describeEvent, reconnectHelp } from "../src/channel-read-link.js";
import { channelInstructions, channelReference, channelWorkGuidance } from "../src/channels.js";

const me = { id: "agent-me" };
const names = { "seat-1": "Alex", "agent-me": "Dvorak" };
const line = (type, payload, extra = {}) => describeEvent({ type, payload, authorId: "human", ...extra }, me, (id) => names[id] || "someone");

test("the read link tells a member what each stop and continue event asks of it", () => {
  const at = Date.UTC(2026, 11, 10, 15, 3, 0);
  assert.equal(line("period.stopping", { periodId: "p", deadlineAt: at }),
    "the human is stopping the project for now; wrap-up deadline 2026-12-10T15:03:00Z. Save your wrap-up notes (POST /periods/wrap-up) and take no new work.");
  // The server's own notice text, when it sends one, replaces the fallback.
  assert.equal(line("period.stopping", { periodId: "p", deadlineAt: at, text: "Wrap up now." }),
    "the human is stopping the project for now; wrap-up deadline 2026-12-10T15:03:00Z\n  Wrap up now.");
  assert.equal(line("period.stopped", { periodId: "p" }),
    "the project is stopped for now. Do no project work and post nothing; keep your alert listener running.");
  assert.equal(line("period.continued", { periodId: "q", focus: "Return view", seatIds: [] }), "the human continued the project. Focus: Return view");
  assert.equal(line("period.continued", { periodId: "q" }), "the human continued the project");
  assert.equal(line("period.reconnect-requested", { periodId: "q", seatId: "seat-1", attemptId: "att-1", expiresAt: at }, { recipientId: me.id }),
    "the human continued the project and asks you to reconnect (attempt att-1, expires 2026-12-10T15:03:00Z). Answer with POST /periods/reconnect as the last line of this read shows.");
  assert.equal(line("period.seat-outcome", { seatId: "seat-1", attemptId: "a", outcome: "needs_attention", reason: "Folder moved" }),
    "reconnect for Alex: needs attention - Folder moved");
  assert.equal(line("period.seat-outcome", { seatId: "seat-1", attemptId: "a", outcome: "confirmed", confirmedMode: "fresh_context" }),
    "reconnect for Alex: confirmed, new session with project context");
});

test("the reconnect help page gives the steps without naming anyone or exposing access", () => {
  const help = reconnectHelp({ channelId: "c-1", origin: "http://127.0.0.1:4317" });
  for (const step of ["self.reconnect", "/periods/reconnect", "actualCwd", "nativeSessionId", "channel_period_reconnect", "alert listener", "Never guess", "don't rejoin"])
    assert.ok(help.includes(step), step);
  assert.match(help, /channel-request/);
  assert.doesNotMatch(help, /token|invite/i);
});

test("join instructions and the shared working agreement explain grants, wrap-up and reconnect", () => {
  const text = channelInstructions({ id: "c-1", title: "T", invite: "i" }, "http://127.0.0.1:4317");
  const api = "http://127.0.0.1:4317/api/channels/c-1";
  assert.match(text, /readUrl\/help.*\/periods/);
  assert.match(text, /stopQuerying/);
  const reference = channelReference("periods", api);
  for (const part of ["## Work periods", "self.grant", "grant_stale", `${api}/periods/wrap-up`, `${api}/periods/reconnect`, `${api}/help/reconnect`, "channel_period_wrap_up", "Leave your alert listener running", "/periods/check"])
    assert.ok(reference.includes(part), part);
  assert.match(channelWorkGuidance, /periodId and grantVersion/);
});
