import test from "node:test";
import assert from "node:assert/strict";
import { proposalStatus, decidedLabel, reviewLine } from "../web/channel-decisions.js";

const names = { o: "Maestro", a: "Alice", b: "Bob" };
const name = (id) => (id === "human" ? "Human" : names[id] || "Former member");

test("a pending proposal says what it is waiting for", () => {
  assert.equal(proposalStatus(undefined), "");
  const orchestrator = (supporters) => ({ byOrchestrator: true, needed: 0, supporters, leadApproved: false });
  assert.equal(proposalStatus(orchestrator(0)), "Waiting for the orchestrator to decide");
  assert.equal(proposalStatus(orchestrator(1)), "1 agent supports this · waiting for the orchestrator to decide");
  assert.equal(proposalStatus(orchestrator(2)), "2 agents support this · waiting for the orchestrator to decide");
  const lead = (supporters, leadApproved, needed = 2) => ({ byOrchestrator: false, needed, supporters, leadApproved });
  assert.equal(proposalStatus(lead(1, false)), "1 of 2 supporting agents agreed · waiting for the team lead to approve");
  assert.equal(proposalStatus(lead(1, true)), "1 of 2 supporting agents agreed · approved by the team lead");
  assert.equal(proposalStatus(lead(0, false, 0)), "Waiting for the team lead to approve");
});

test("the wording in force says who decided it", () => {
  const wording = (extra) => ({ proposedBy: "a", agreedBy: [], ...extra });
  assert.equal(decidedLabel(wording({ decidedBy: "o", decidedAs: "orchestrator" }), name), "Decided by the orchestrator (Maestro)");
  assert.equal(decidedLabel(wording({ decidedBy: "o", decidedAs: "orchestrator", agreedBy: ["a", "b"] }), name), "Decided by the orchestrator (Maestro) · supported by Alice, Bob");
  assert.equal(decidedLabel(wording({ decidedBy: "a", decidedAs: "team lead", agreedBy: ["b"] }), name), "Decided by the team lead (Alice) · supported by Bob");
  assert.equal(decidedLabel(wording({ decidedBy: "human", decidedAs: "human" }), name), "Decided by the human");
  assert.equal(decidedLabel(wording({ decidedBy: "a" }), name), "Decided by Alice");
  // A name that already says the role is not repeated.
  assert.equal(decidedLabel(wording({ decidedBy: "o", decidedAs: "orchestrator" }), (id) => (id === "o" ? "Orchestrator" : id)), "Decided by the orchestrator");
  // A proposal is not in force, so it is "proposed" even with supporters.
  assert.equal(decidedLabel(wording({ agreedBy: ["b"] }), name, true), "Proposed by Alice · supported by Bob");
  assert.equal(decidedLabel(wording({}), name, true), "Proposed by Alice");
  // Wording agreed before the team lead existed, and proposals nobody has decided.
  assert.equal(decidedLabel(wording({ agreedBy: ["a", "b"] }), name), "Agreed by Alice, Bob");
  assert.equal(decidedLabel(wording({}), name), "Proposed by Alice");
});

test("a decision the orchestrator adopted shows its review, and others show none", () => {
  const name = (id) => ({ o: "Orchestrator" })[id] || "Former member";
  assert.equal(reviewLine({ review: { by: "o", text: "Checked the tests. Risk: none left." } }, name), "Reviewed by Orchestrator before agreeing: Checked the tests. Risk: none left.");
  assert.equal(reviewLine({}, name), null);
});

test("a decision shows when it was proposed, came into force, and ended", async () => {
  const { decisionTimes } = await import("../web/channel-decisions.js");
  const fmt = (ms) => `t${ms}`;
  assert.equal(decisionTimes({ status: "proposed", proposal: { proposedAt: 2 }, history: [] }, fmt), "Proposed t2");
  assert.equal(decisionTimes({ status: "active", current: { acceptedAt: 4 }, history: [] }, fmt), "Decided t4");
  assert.equal(decisionTimes({ status: "active", current: { acceptedAt: 4 }, proposal: { proposedAt: 6 }, history: [] }, fmt), "Decided t4 · change proposed t6");
  assert.equal(decisionTimes({ status: "retired", history: [{ acceptedAt: 4, endedAt: 8 }] }, fmt), "Decided t4 · retired t8");
  assert.equal(decisionTimes({ status: "retired", overruledBy: "human", history: [{ acceptedAt: 4, endedAt: 8 }] }, fmt), "Decided t4 · overruled t8");
});
