import { randomInt, randomUUID } from "node:crypto";
import { summaryInstructions } from "./summary.js";
import {
  DEFAULT_ROUND_BUDGET,
  MAX_ROUND_BUDGET,
  fail,
  roomReadOnly,
  string,
} from "./store.js";

// One speaking policy for every room member. Runtime rounds deliberately stop on
// daemon restart; their bids, orders and passes remain in the durable event log.
export class Discussion {
  constructor(store, { random = (n) => randomInt(n) } = {}) {
    this.store = store;
    this.random = random;
    this.rooms = new Map();
    this.suspended = new Set();
    this.preparations = new Map();
    this.research = new Map();
    this.closed = false;
    this.onEvent = (e) => {
      if (this.closed) return;
      if (e.type === "member.joined" || e.type === "member.left") {
        if (e.type === "member.joined")
          this.beginPreparation(e.roomId, e.payload);
        else {
          this.cancelWork(e.payload.id, "Agent disconnected");
          this.preparations.delete(e.payload.id);
          this.research.delete(e.payload.id);
          this.suspended.delete(e.payload.id);
        }
        this.reconcile(e.roomId);
      } else if (e.type === "message") {
        if (e.payload.author.engine === "Human") {
          const r = this.get(e.roomId);
          const budget = r.active
            ? 1
            : this.store.room(e.roomId).roundBudget || DEFAULT_ROUND_BUDGET;
          this.queue(e.roomId, budget, true);
        } else if (e.payload.kind === "summary") {
          const r = this.get(e.roomId);
          if (r.summary?.id === e.payload.summaryId) {
            r.summary = { ...r.summary, status: "complete", messageId: e.id };
            this.emit(e.roomId);
          }
        } else this.complete(e.roomId, e.payload.author.id, true);
      } else if (
        e.type === "stick.released" &&
        ["released", "expired"].includes(e.payload.reason)
      ) {
        const r = this.get(e.roomId);
        const currentId = r.order[r.index]?.memberId;
        if (
          r.phase === "speaking" &&
          currentId &&
          (!e.payload.memberId || e.payload.memberId === currentId)
        )
          this.complete(e.roomId, currentId, false);
      }
    };
    store.on("event", this.onEvent);
    this.onDeleted = ({ roomId, memberIds }) => {
      this.rooms.delete(roomId);
      for (const id of memberIds) {
        clearTimeout(this.preparations.get(id)?.timer);
        clearTimeout(this.research.get(id)?.timer);
        this.preparations.delete(id);
        this.research.delete(id);
        this.suspended.delete(id);
      }
    };
    store.on("room.deleted", this.onDeleted);
    store.discussion = this;
  }
  get(roomId) {
    this.store.room(roomId);
    if (!this.rooms.has(roomId))
      this.rooms.set(roomId, {
        active: false,
        completed: 0,
        total: 0,
        remaining: 0,
        exhausted: false,
        stoppedEarly: null,
        summary: null,
        paused: false,
        bidRoundId: randomUUID(),
        roundId: null,
        phase: "bidding",
        bids: [],
        arrivals: 0,
        order: [],
        index: 0,
        spoke: false,
        passed: new Set(),
        submitted: new Map(),
      });
    return this.rooms.get(roomId);
  }
  members(roomId) {
    return this.store
      .all(
        "SELECT id,name FROM members WHERE roomId=? AND leftAt IS NULL ORDER BY joinedAt",
        roomId,
      )
      .filter((m) => !this.suspended.has(m.id));
  }
  snapshot(roomId) {
    const r = this.get(roomId),
      members = this.members(roomId);
    const activeNames = new Map(members.map((m) => [m.id, m.name]));
    const allNames = new Map(
      this.store
        .all("SELECT id,name FROM members WHERE roomId=?", roomId)
        .map((m) => [m.id, m.name]),
    );
    return {
      active: r.active,
      completed: r.completed,
      total: r.total,
      remaining: r.remaining,
      exhausted: r.exhausted,
      stoppedEarly: r.stoppedEarly,
      summary: r.summary
        ? { ...r.summary, instructions: summaryInstructions }
        : null,
      paused: r.paused,
      phase: r.phase,
      preparation: members
        .map((m) => this.preparations.get(m.id))
        .filter(Boolean)
        .map(({ timer, ...p }) => p),
      researching: members
        .map((m) => this.research.get(m.id))
        .filter((w) => w?.status === "running")
        .map(({ timer, ...w }) => w),
      bidRoundId: r.bidRoundId,
      roundId: r.roundId,
      bids: r.bids
        .filter((b) => activeNames.has(b.memberId))
        .map((b) => ({ ...b, name: activeNames.get(b.memberId) })),
      pendingBids: members.filter(
        (m) =>
          !this.needsPreparation(m) &&
          this.research.get(m.id)?.status !== "running" &&
          !r.bids.some((b) => b.memberId === m.id),
      ),
      order: r.order.map((b, i) => ({
        ...b,
        name: allNames.get(b.memberId) || b.name,
        done: i < r.index,
      })),
      currentMemberId:
        r.phase === "speaking" && !r.paused
          ? r.order[r.index]?.memberId || null
          : null,
      eligibleCount: members.length,
    };
  }
  emit(roomId) {
    if (!this.closed)
      this.store.event(roomId, "room.rounds", this.snapshot(roomId));
  }
  needsBid(m) {
    const r = this.get(m.roomId);
    return (
      !this.closed &&
      !r.paused &&
      !this.suspended.has(m.id) &&
      !this.needsPreparation(m) &&
      this.research.get(m.id)?.status !== "running" &&
      !r.bids.some((b) => b.memberId === m.id) &&
      (r.phase !== "speaking" || !r.order.some((b) => b.memberId === m.id))
    );
  }
  bid(m, { roundId, value }) {
    this.store.requireActiveMember(m);
    if (typeof roundId !== "string" || !roundId)
      fail(400, "roundId is required");
    const r = this.get(m.roomId);
    if (!Number.isInteger(value) || value < 1 || value > 10)
      fail(400, "Bid must be an integer from 1 to 10");
    const receiptKey = `${roundId}:${m.id}`;
    const previous = r.submitted.get(receiptKey);
    if (previous) {
      if (previous.value !== value) fail(409, "Your bid is already submitted");
      return { ...previous, roundId };
    }
    if (roundId !== r.bidRoundId)
      fail(409, "Stale bidding round", this.snapshot(m.roomId));
    // An external agent's first bid also acknowledges that its round-zero study is done.
    if (!r.paused && !this.suspended.has(m.id)) this.prepared(m);
    if (!this.needsBid(m))
      fail(409, "Bidding is not open for you", this.snapshot(m.roomId));
    const arrival = ++r.arrivals,
      bonus = Math.max(0, 11 - arrival);
    const bid = { memberId: m.id, value, arrival, bonus, score: value + bonus };
    r.bids.push(bid);
    r.submitted.set(receiptKey, bid);
    if (r.submitted.size > 1000)
      r.submitted.delete(r.submitted.keys().next().value);
    this.store.event(m.roomId, "round.bid", { ...bid, roundId });
    this.advance(m.roomId);
    this.emit(m.roomId);
    return { ...bid, roundId };
  }
  queue(roomId, count = 1, fromHuman = false) {
    const r = this.get(roomId);
    if (this.closed || roomReadOnly(this.store.room(roomId))) return;
    if (!Number.isInteger(count) || count < 1 || count > MAX_ROUND_BUDGET)
      fail(400, `rounds must be an integer between 1 and ${MAX_ROUND_BUDGET}`);
    if (r.paused) {
      if (fromHuman) return;
      fail(409, "Resume this room first");
    }
    if (!this.members(roomId).length) {
      if (fromHuman) return;
      fail(409, "Add or resume a teammate before continuing the discussion");
    }
    if (r.active) {
      // Coalesce human interruptions into one additional round. Already queued
      // rounds will see the new message without changing the current order.
      if (!fromHuman || (r.phase === "speaking" && r.remaining === 0)) {
        r.remaining += count;
        r.total += count;
      }
      if (fromHuman) r.spoke = true;
    } else {
      if (r.summary?.status === "pending")
        this.store.releaseClaims(r.summary.memberId, "summary superseded");
      Object.assign(r, {
        active: true,
        completed: 0,
        total: count,
        remaining: count,
        exhausted: false,
        stoppedEarly: null,
        summary: null,
      });
    }
    this.advance(roomId);
    this.emit(roomId);
    return this.snapshot(roomId);
  }
  advance(roomId) {
    if (this.closed) return;
    const r = this.get(roomId),
      members = this.members(roomId);
    const ids = new Set(members.map((m) => m.id));
    if (!ids.size) {
      Object.assign(r, {
        active: false,
        remaining: 0,
        phase: "bidding",
        roundId: null,
        stoppedEarly: null,
        spoke: false,
        order: [],
        index: 0,
        exhausted: false,
        summary: null,
        bids: [],
        arrivals: 0,
        bidRoundId: randomUUID(),
      });
      return;
    }
    if (r.paused) return;
    if (r.phase === "speaking") {
      while (r.index < r.order.length && !ids.has(r.order[r.index].memberId))
        r.index++;
      if (r.index < r.order.length) return;
      r.completed++;
      this.store.event(roomId, "round.completed", {
        roundId: r.roundId,
        spoke: r.spoke,
      });
      if (!r.spoke) {
        r.remaining = 0;
        r.stoppedEarly = "quiet";
      }
      if (!r.remaining) {
        r.active = false;
        r.exhausted = true;
      }
      r.phase = "bidding";
    }
    if (members.some((m) => this.needsPreparation(m))) {
      r.phase = "preparing";
      return;
    }
    if (members.some((m) => this.research.get(m.id)?.status === "running")) {
      r.phase = "researching";
      return;
    }
    if (
      !r.active &&
      r.exhausted &&
      (!r.summary ||
        (r.summary.status === "pending" && !ids.has(r.summary.memberId)))
    ) {
      const managed = new Set(
        this.store
          .all("SELECT id FROM participants WHERE roomId=?", roomId)
          .map((p) => p.id),
      );
      const member = members.find((m) => managed.has(m.id)) || members[0];
      r.summary = {
        id: randomUUID(),
        memberId: member.id,
        name: member.name,
        status: "pending",
      };
      this.store.event(roomId, "summary.requested", {
        ...r.summary,
        instructions: summaryInstructions,
      });
    }
    const ready = members.every((m) => r.bids.some((b) => b.memberId === m.id));
    if (!ready) {
      r.phase = "bidding";
      return;
    }
    if (!r.active || !r.remaining) {
      r.phase = "ready";
      return;
    }
    const order = r.bids
      .filter((b) => ids.has(b.memberId))
      .map((b) => ({ ...b }));
    // Shuffle once before the stable sort: equal scores receive a fair random
    // order that cannot change when clients refresh or retry a request.
    for (let i = order.length - 1; i > 0; i--) {
      const j = this.random(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    order.sort((a, b) => b.score - a.score);
    Object.assign(r, {
      order,
      index: 0,
      roundId: r.bidRoundId,
      bidRoundId: randomUUID(),
      bids: [],
      arrivals: 0,
      phase: "speaking",
      spoke: false,
    });
    r.remaining--;
    this.store.event(roomId, "round.started", { roundId: r.roundId, order });
  }
  requireTurn(m, roundId) {
    const r = this.get(m.roomId);
    if (
      !this.closed &&
      !r.paused &&
      !this.suspended.has(m.id) &&
      !r.active &&
      r.summary?.status === "pending" &&
      r.summary.memberId === m.id &&
      (roundId === undefined || roundId === r.summary.id)
    )
      return;
    if (
      this.closed ||
      r.paused ||
      this.suspended.has(m.id) ||
      !r.active ||
      r.phase !== "speaking" ||
      r.order[r.index]?.memberId !== m.id ||
      (roundId !== undefined && roundId !== r.roundId)
    )
      fail(409, "Wait for your bid-ranked turn", this.snapshot(m.roomId));
  }
  failSummary(roomId, summaryId, error) {
    const r = this.get(roomId);
    if (r.summary?.id !== summaryId || r.summary.status !== "pending") return;
    r.summary = {
      ...r.summary,
      status: "failed",
      error: String(error).slice(0, 500),
    };
    this.store.releaseClaims(r.summary.memberId, "summary failed");
    this.store.event(roomId, "summary.failed", {
      name: r.summary.name,
      error: r.summary.error,
    });
    this.emit(roomId);
  }
  complete(roomId, memberId, spoke) {
    const r = this.get(roomId);
    if (r.phase !== "speaking" || r.order[r.index]?.memberId !== memberId)
      return;
    r.spoke ||= spoke;
    r.index++;
    this.advance(roomId);
    this.emit(roomId);
  }
  pass(m, roundId) {
    this.store.requireActiveMember(m);
    if (typeof roundId !== "string" || !roundId)
      fail(400, "roundId is required");
    const r = this.get(m.roomId),
      key = `${roundId}:${m.id}`;
    if (r.passed.has(key)) return { ok: true, roundId };
    if (!r.active && r.summary?.status === "pending")
      fail(409, "The assigned agent must write the wrap-up summary, not pass");
    this.requireTurn(m, roundId);
    const stick = this.store.get(
      "SELECT token FROM sticks WHERE roomId=? AND memberId=?",
      m.roomId,
      m.id,
    );
    if (stick) this.store.release(m, stick.token, "passed");
    r.passed.add(key);
    if (r.passed.size > 1000) r.passed.delete(r.passed.values().next().value);
    this.store.event(m.roomId, "round.passed", { memberId: m.id, roundId });
    this.complete(m.roomId, m.id, false);
    return { ok: true, roundId };
  }
  reconcile(roomId) {
    const r = this.get(roomId),
      ids = new Set(
        this.store
          .all(
            "SELECT id FROM members WHERE roomId=? AND leftAt IS NULL",
            roomId,
          )
          .map((m) => m.id),
      );
    r.bids = r.bids.filter((b) => ids.has(b.memberId));
    this.advance(roomId);
    this.emit(roomId);
  }
  suspend(m, value) {
    if (value) this.suspended.add(m.id);
    else this.suspended.delete(m.id);
    if (value) this.cancelWork(m.id, "Agent paused");
    else if (this.preparations.get(m.id)?.status === "Agent paused")
      this.beginPreparation(m.roomId, m);
    this.reconcile(m.roomId);
  }
  pause(roomId) {
    const r = this.get(roomId);
    Object.assign(r, {
      paused: true,
      active: false,
      remaining: 0,
      exhausted: false,
      stoppedEarly: null,
      summary: null,
      spoke: false,
      phase: "bidding",
      roundId: null,
      order: [],
      index: 0,
      bids: [],
      arrivals: 0,
      bidRoundId: randomUUID(),
    });
    for (const m of this.members(roomId)) {
      this.cancelWork(m.id, "Room paused");
      this.store.releaseClaims(m.id, "room paused");
    }
    this.emit(roomId);
  }
  resume(roomId) {
    const r = this.get(roomId);
    r.paused = false;
    for (const m of this.members(roomId))
      if (
        ["Room paused", "Agent paused"].includes(
          this.preparations.get(m.id)?.status,
        )
      )
        this.beginPreparation(roomId, m);
    if (!r.active && this.members(roomId).length) this.queue(roomId);
    else {
      this.advance(roomId);
      this.emit(roomId);
    }
  }
  close() {
    this.closed = true;
    for (const work of [
      ...this.preparations.values(),
      ...this.research.values(),
    ])
      clearTimeout(work.timer);
    this.store.off("event", this.onEvent);
    this.store.off("room.deleted", this.onDeleted);
  }
  beginPreparation(roomId, member) {
    if (this.get(roomId).paused) {
      this.preparations.set(member.id, {
        memberId: member.id,
        name: member.name,
        roomId,
        status: "Room paused",
        deadline: null,
      });
      return;
    }
    const p = {
      memberId: member.id,
      name: member.name,
      roomId,
      status: "pending",
      deadline:
        this.store.now() + this.store.room(roomId).maxPrepMinutes * 60000,
    };
    this.preparations.set(member.id, p);
    p.timer = setTimeout(
      () => this.prepared(member, "timed out"),
      Math.max(0, p.deadline - this.store.now()),
    );
    p.timer.unref?.();
    this.store.event(roomId, "prep.started", {
      memberId: member.id,
      name: member.name,
      deadline: p.deadline,
    });
  }
  needsPreparation(m) {
    return this.preparations.get(m.id)?.status === "pending";
  }
  prepared(m, reason = "ready") {
    const p = this.preparations.get(m.id);
    if (!p || p.status !== "pending") return { ok: true };
    clearTimeout(p.timer);
    p.status = reason;
    this.store.event(p.roomId, "prep.finished", {
      memberId: m.id,
      name: p.name,
      reason,
    });
    this.advance(p.roomId);
    this.emit(p.roomId);
    return { ok: true };
  }
  startResearch(m, { roundId, topic }) {
    this.store.requireActiveMember(m);
    if (typeof roundId !== "string" || !roundId)
      fail(400, "roundId is required");
    topic = string(topic, "research topic", 160);
    const old = this.research.get(m.id);
    if (old && old.roundId === roundId) {
      if (old.topic !== topic) fail(409, "Research topic is already selected");
      const { timer, ...result } = old;
      return result;
    }
    if (!this.get(m.roomId).active)
      fail(409, "Research requires an active discussion round");
    this.requireTurn(m, roundId);
    const w = {
      id: randomUUID(),
      memberId: m.id,
      name: m.name,
      roomId: m.roomId,
      roundId,
      topic,
      status: "running",
      deadline:
        this.store.now() + this.store.room(m.roomId).maxPrepMinutes * 60000,
    };
    this.research.set(m.id, w);
    w.timer = setTimeout(
      () => this.cancelWork(m.id, "Research time limit reached", true),
      Math.max(0, w.deadline - this.store.now()),
    );
    w.timer.unref?.();
    const stick = this.store.get(
      "SELECT token FROM sticks WHERE roomId=? AND memberId=?",
      m.roomId,
      m.id,
    );
    if (stick) this.store.release(m, stick.token, "researching");
    this.store.event(m.roomId, "research.started", {
      memberId: m.id,
      name: m.name,
      topic,
      researchId: w.id,
    });
    this.complete(m.roomId, m.id, true);
    const { timer, ...result } = w;
    return result;
  }
  finishResearch(m, { researchId, content }) {
    this.store.requireActiveMember(m);
    const w = this.research.get(m.id);
    if (!w || w.id !== researchId) fail(409, "Unknown or stale research task");
    if (w.status === "complete") return w.attachment;
    if (
      w.status !== "running" ||
      this.store.now() >= w.deadline ||
      this.get(m.roomId).paused ||
      this.suspended.has(m.id)
    )
      fail(409, "Research task is no longer active");
    content = string(content, "research document", 1000000);
    return this.publishResearch(w, content, "complete");
  }
  publishResearch(w, content, status) {
    clearTimeout(w.timer);
    w.attachment = this.store.addAttachment(
      w.roomId,
      {
        name: `${w.name}-research.md`,
        bytes: Buffer.from(
          `# ${w.topic}\n\nResearch by ${w.name}\n\n${content}\n`,
        ),
        mime: "text/markdown",
      },
      w.memberId,
      "research",
    );
    w.status = status;
    this.store.event(w.roomId, "research.finished", {
      ...w.attachment,
      memberId: w.memberId,
      name: w.name,
      topic: w.topic,
      status,
    });
    this.advance(w.roomId);
    this.emit(w.roomId);
    return w.attachment;
  }
  cancelWork(memberId, reason, timeout = false) {
    const w = this.research.get(memberId);
    if (w?.status === "running")
      this.publishResearch(
        w,
        `${reason}. No completed research results were submitted.`,
        timeout ? "timed out" : "cancelled",
      );
    const p = this.preparations.get(memberId);
    if (p?.status === "pending") this.prepared({ id: memberId }, reason);
  }
}
