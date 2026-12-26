import { fail } from "./store.js";

const refuse = (status, code, message) => fail(status, message, { code });
const KINDS = ["orchestrator", "directed"];

// The lead seat (team-setup-contract.md section 2, decision 75c5ecce). One seat at
// most is the lead, as an orchestrator or a directed lead. Never two orchestrators:
// choosing one while another exists is refused unless the Human confirms with
// replace: true, which ends or unassigns the other in the same transaction.
export class ChannelLead {
  constructor(channels) { this.channels = channels; }
  current(channelId) {
    const c = this.channels, ch = c.channel(channelId);
    const orchestrator = ch.orchestratorId ? c.get("SELECT * FROM agents WHERE id=? AND leftAt IS NULL", ch.orchestratorId) : null;
    const seat = ch.leadSeatId ? c.get("SELECT * FROM channel_seats WHERE id=? AND retiredAt IS NULL", ch.leadSeatId) : null;
    return { orchestrator, seat };
  }
  // How the orchestrator runs: hidden (Launch orchestrator), terminal (its own
  // session and approvals, started by Council or joined), or null.
  kind(channelId) {
    const { orchestrator, seat } = this.current(channelId);
    if (orchestrator) return orchestrator.managed ? "hidden" : "terminal";
    return seat?.leadKind === "orchestrator" ? "terminal" : null;
  }
  // Unassign whoever holds the orchestrator role or seat. A replaced Council-started
  // orchestrator's terminal is returned for the caller to close after the transaction.
  release(channelId, orchestrator, seat) {
    const c = this.channels;
    const terminalSeat = orchestrator ? c.seats.seatId(orchestrator.id) : seat?.id;
    if (orchestrator) c.orchestrator(channelId, null);
    c.run("UPDATE channel_seats SET leadKind=NULL,version=version+1 WHERE channelId=? AND leadKind IS NOT NULL", channelId);
    c.run("UPDATE channels SET leadSeatId=NULL WHERE id=?", channelId);
    const kind = terminalSeat && c.get("SELECT hostKind FROM channel_seats WHERE id=?", terminalSeat)?.hostKind;
    return kind === "terminal" ? terminalSeat : null;
  }
  set(channelId, seatId, input) {
    const c = this.channels;
    return c.atomic(() => {
      c.writable(channelId);
      c.rotation.guardLead(channelId, seatId);
      const seat = c.seats.get(channelId, seatId), kind = input.leadKind;
      if (!KINDS.includes(kind)) fail(400, "leadKind must be orchestrator or directed");
      if (seat.retiredAt != null) refuse(409, "retired_seat", "This seat was removed");
      if (input.version !== seat.version) refuse(409, "stale_seat", `${seat.name} changed since you looked; review it and try again`);
      const { orchestrator, seat: leadSeat } = this.current(channelId);
      const ownOrchestrator = orchestrator && seat.agentId === orchestrator.id;
      const otherOrchestratorSeat = leadSeat?.leadKind === "orchestrator" && leadSeat.id !== seatId ? leadSeat : null;
      // An orchestrator stays only if it is this seat's member and stays orchestrator.
      const loses = orchestrator && !(kind === "orchestrator" && ownOrchestrator) ? orchestrator.name
        : otherOrchestratorSeat ? `${otherOrchestratorSeat.name} (the orchestrator seat)` : null;
      if (loses && input.replace !== true)
        refuse(409, "orchestrator_exists", kind === "orchestrator"
          ? `${loses} is already the orchestrator. Making ${seat.name} the orchestrator replaces ${loses}; confirm to replace.`
          : `${loses} is the orchestrator. Making ${seat.name} a directed lead unassigns ${loses}; confirm to replace.`);
      let closeSeat = null;
      if (loses) closeSeat = this.release(channelId, ownOrchestrator ? null : orchestrator, otherOrchestratorSeat);
      if (kind === "directed" && ownOrchestrator) c.orchestrator(channelId, null);
      c.run("UPDATE channel_seats SET leadKind=NULL,version=version+1 WHERE channelId=? AND leadKind IS NOT NULL AND id<>?", channelId, seatId);
      c.run("UPDATE channel_seats SET leadKind=?,version=version+1 WHERE id=?", kind, seatId);
      c.run("UPDATE channels SET leadSeatId=? WHERE id=?", seatId, channelId);
      // A live member on an orchestrator lead seat is assigned now (section 2, Choose).
      if (kind === "orchestrator" && seat.agentId && !ownOrchestrator) c.orchestrator(channelId, seat.agentId);
      c.event(channelId, "seat.updated", { seat: c.seats.get(channelId, seatId) });
      return { closeSeat: closeSeat === seatId ? null : closeSeat, seat: c.seats.get(channelId, seatId) };
    });
  }
  clear(channelId, seatId, input) {
    const c = this.channels;
    return c.atomic(() => {
      c.writable(channelId);
      c.rotation.guardLead(channelId, seatId);
      const seat = c.seats.get(channelId, seatId);
      if (input.version !== seat.version) refuse(409, "stale_seat", `${seat.name} changed since you looked; review it and try again`);
      if (!seat.leadKind) refuse(409, "not_lead", `${seat.name} isn't the lead`);
      const { orchestrator } = this.current(channelId);
      if (orchestrator && seat.agentId === orchestrator.id) c.orchestrator(channelId, null);
      c.run("UPDATE channel_seats SET leadKind=NULL,version=version+1 WHERE id=?", seatId);
      c.run("UPDATE channels SET leadSeatId=NULL WHERE id=? AND leadSeatId=?", channelId, seatId);
      c.event(channelId, "seat.updated", { seat: c.seats.get(channelId, seatId) });
      return { closeSeat: null, seat: c.seats.get(channelId, seatId) };
    });
  }
  // Launch orchestrator (the hidden kind) while a seat is the orchestrator lead.
  hiddenLaunch(channelId, replace) {
    const c = this.channels;
    return c.atomic(() => {
      const { seat } = this.current(channelId);
      if (!seat || seat.leadKind !== "orchestrator" || seat.hostKind === "managed") return { closeSeat: null };
      c.rotation.guardLead(channelId, seat.id);
      if (replace !== true)
        refuse(409, "orchestrator_exists", `${seat.name} is the orchestrator seat. Launching a hidden orchestrator replaces it; confirm to replace.`);
      const member = c.seats.get(channelId, seat.id).agentId;
      const orchestrator = member && c.channel(channelId).orchestratorId === member ? c.agent(channelId, member) : null;
      return { closeSeat: this.release(channelId, orchestrator, seat) };
    });
  }
}
