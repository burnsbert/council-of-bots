import { randomInt, randomUUID } from "node:crypto";
import { DEFAULT_ROUND_BUDGET, MAX_ROUND_BUDGET, fail } from "./store.js";

// One speaking policy for every room member. Runtime rounds deliberately stop on
// daemon restart; their bids, orders and passes remain in the durable event log.
export class Discussion {
  constructor(store, { random = (n) => randomInt(n) } = {}) {
    this.store = store;
    this.random = random;
    this.rooms = new Map();
    this.suspended = new Set();
    this.closed = false;
    this.onEvent = (e) => {
      if (this.closed) return;
      if (e.type === "member.joined" || e.type === "member.left") {
        this.reconcile(e.roomId);
      } else if (e.type === "message") {
        if (e.payload.author.engine === "Human") {
          const r = this.get(e.roomId);
          const budget = r.active
            ? 1
            : this.store.room(e.roomId).roundBudget || DEFAULT_ROUND_BUDGET;
          this.queue(e.roomId, budget, true);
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
      paused: r.paused,
      phase: r.phase,
      bidRoundId: r.bidRoundId,
      roundId: r.roundId,
      bids: r.bids
        .filter((b) => activeNames.has(b.memberId))
        .map((b) => ({ ...b, name: activeNames.get(b.memberId) })),
      pendingBids: members.filter(
        (m) => !r.bids.some((b) => b.memberId === m.id),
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
    if (this.closed || this.store.room(roomId).archived) return;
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
      Object.assign(r, {
        active: true,
        completed: 0,
        total: count,
        remaining: count,
        exhausted: false,
        stoppedEarly: null,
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
    if (typeof roundId !== "string") fail(400, "roundId is required");
    const r = this.get(m.roomId),
      key = `${roundId}:${m.id}`;
    if (r.passed.has(key)) return { ok: true, roundId };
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
      spoke: false,
      phase: "bidding",
      roundId: null,
      order: [],
      index: 0,
      bids: [],
      arrivals: 0,
      bidRoundId: randomUUID(),
    });
    for (const m of this.members(roomId))
      this.store.releaseClaims(m.id, "room paused");
    this.emit(roomId);
  }
  resume(roomId) {
    const r = this.get(roomId);
    r.paused = false;
    if (!r.active && this.members(roomId).length) this.queue(roomId);
    else {
      this.advance(roomId);
      this.emit(roomId);
    }
  }
  close() {
    this.closed = true;
    this.store.off("event", this.onEvent);
  }
}
