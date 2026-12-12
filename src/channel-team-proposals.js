import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { MAX_CHANNEL_AGENTS, channelNamePlatform } from "./channel-names.js";
import { cleanRoles } from "./channel-roles.js";
import { orchestratorName, readSettings } from "./settings.js";
import { fail, string } from "./store.js";

const refuse = (status, code, message) => fail(status, message, { code });
const key = (value) => String(value).normalize("NFKC").toLowerCase();
const optional = (value, label, max) => (value == null || value === "" ? "" : string(value, label, max));

// The lead's team proposal (team-setup-contract.md section 6). A proposal grants
// nothing and starts nothing: the Human creates the kept entries as planned seats.
export class ChannelTeamProposals {
  constructor(channels) {
    this.channels = channels;
    // server.js wires the engine catalog; it must accept engine, model and effort.
    this.resolve = async () => { throw new Error("No tool catalog"); };
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_team_proposals(
      id TEXT PRIMARY KEY,channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,seatId TEXT NOT NULL,agentId TEXT NOT NULL,
      version INTEGER NOT NULL,summary TEXT NOT NULL,members TEXT NOT NULL,state TEXT NOT NULL,createdAt INTEGER NOT NULL,closedAt INTEGER);
      CREATE INDEX IF NOT EXISTS proposals_by_channel ON channel_team_proposals(channelId);
      CREATE TABLE IF NOT EXISTS channel_team_suggestions(channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      requestId TEXT NOT NULL,eventId INTEGER,PRIMARY KEY(channelId,requestId));`);
  }
  view(row) { return { ...row, members: JSON.parse(row.members) }; }
  list(channelId) {
    return this.channels.all("SELECT * FROM channel_team_proposals WHERE channelId=? ORDER BY createdAt,rowid", channelId).map((r) => this.view(r));
  }
  // Agents not counting the orchestrator: present members plus seats no member holds.
  freeSlots(channelId) {
    const c = this.channels, ch = c.channel(channelId);
    const members = c.get("SELECT COUNT(*) AS n FROM agents WHERE channelId=? AND leftAt IS NULL AND id IS NOT ?", channelId, ch.orchestratorId).n;
    const emptySeats = c.seats.list(channelId).filter((s) => s.retiredAt == null && !s.agentId && s.leadKind !== "orchestrator").length;
    return Math.max(0, MAX_CHANNEL_AGENTS - members - emptySeats);
  }
  // Checks that need the tool catalog run before the transaction; the rest inside it.
  async validate(channelId, body) {
    if (JSON.stringify(body ?? {}).length > 200000) fail(400, "The proposal is too large");
    const summary = optional(body.summary, "Summary", 4000);
    if (!Array.isArray(body.members) || !body.members.length) fail(400, "Propose at least one member");
    const members = [];
    for (const [index, raw] of body.members.entries()) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(400, `Member ${index + 1} must be an object`);
      const label = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 40) : `Member ${index + 1}`;
      const entryFail = (message) => fail(400, `${label}: ${message}`);
      const name = optional(raw.name, `${label}: name`, 40);
      let roles;
      try { roles = cleanRoles(raw.roles ?? []); } catch (error) { entryFail(`roles: ${error.message}`); }
      if (roles.length > 2) entryFail("roles: at most two roles");
      if (typeof (raw.instructions ?? "") !== "string" || (raw.instructions ?? "").length > 12000) entryFail("instructions must be text of at most 12,000 characters");
      const engine = string(raw.engine, `${label}: engine`, 100), model = optional(raw.model, `${label}: model`, 200), effort = optional(raw.effort, `${label}: effort`, 100);
      try { await this.resolve(engine, model, effort); } catch (error) { entryFail(`${engine}${model ? " " + model : ""}: ${error.message}`); }
      const requestedCwd = optional(raw.requestedCwd, `${label}: folder`, 4096);
      if (requestedCwd && !isAbsolute(requestedCwd)) entryFail("folder must be an absolute path, or empty for Council's own folder");
      let folderMissing = false;
      try { folderMissing = !!requestedCwd && !(existsSync(requestedCwd) && statSync(requestedCwd).isDirectory()); } catch { folderMissing = true; }
      members.push({ name, roles, instructions: raw.instructions ?? "", engine, model, effort, requestedCwd, reason: optional(raw.reason, `${label}: reason`, 2000), folderMissing });
    }
    return { summary, members };
  }
  async propose(channelId, agent, body) {
    const c = this.channels;
    const { summary, members } = await this.validate(channelId, body);
    return c.atomic(() => {
      c.periods.requireGrant(channelId, agent.id, body, "team/proposals");
      const ch = c.writable(channelId), seatId = c.seats.seatId(agent.id);
      if (!ch.leadSeatId || seatId !== ch.leadSeatId || c.seats.get(channelId, seatId).agentId !== agent.id)
        refuse(403, "not_lead", "Only the member on the lead seat proposes the team");
      const free = this.freeSlots(channelId);
      if (members.length > free) fail(400, `Only ${free} more agents fit in this channel; propose ${free} or fewer`);
      const taken = new Set(c.seats.list(channelId).filter((s) => s.retiredAt == null).map((s) => key(s.name)));
      for (const a of c.all("SELECT name FROM agents WHERE channelId=? AND leftAt IS NULL", channelId)) taken.add(key(a.name));
      const seen = new Set(), orchestrator = key(orchestratorName(c.root));
      // Council names the members from the Human's name lists for each tool, as it
      // names agents who join on their own. A name the lead took from the list is kept.
      const pools = c.nameLists(), random = readSettings(c.root).randomizeNames === true;
      const retired = new Set(c.all("SELECT name FROM agents WHERE channelId=? AND leftAt IS NOT NULL", channelId).map((a) => key(a.name)));
      const usable = (name) => !taken.has(key(name)) && !seen.has(key(name)) && key(name) !== orchestrator;
      for (const member of members) {
        const pool = pools[channelNamePlatform(member.engine)] || [];
        if (!(member.name && pool.some((n) => key(n) === key(member.name)) && usable(member.name))) {
          const free = pool.filter(usable), fresh = free.filter((n) => !retired.has(key(n)));
          const choices = fresh.length ? fresh : free;
          if (choices.length) member.name = random ? choices[Math.floor(c.random() * choices.length)] : choices[0];
        }
        if (!member.name) fail(400, "Give each member a name: no names are left on the lists for its tool");
        if (key(member.name) === orchestrator) fail(400, `${member.name}: that is the orchestrator's name`);
        try { c.validName(channelId, member.name); } catch (error) { fail(400, `${member.name}: ${error.message}`); }
        if (taken.has(key(member.name))) fail(400, `${member.name}: that name is already used in this channel`);
        if (seen.has(key(member.name))) fail(400, `${member.name}: the proposal names it twice`);
        seen.add(key(member.name));
      }
      c.run("UPDATE channel_team_proposals SET state='superseded',closedAt=? WHERE channelId=? AND state='open'", c.now(), channelId);
      const id = randomUUID();
      c.run("INSERT INTO channel_team_proposals VALUES(?,?,?,?,1,?,?,'open',?,NULL)", id, channelId, seatId, agent.id, summary, JSON.stringify(members), c.now());
      c.event(channelId, "team.proposed", { proposalId: id, seatId, count: members.length }, agent.id);
      return { proposal: this.view(c.get("SELECT * FROM channel_team_proposals WHERE id=?", id)) };
    });
  }
  close(channelId, proposalId, body) {
    const c = this.channels;
    return c.atomic(() => {
      c.writable(channelId);
      const row = c.get("SELECT * FROM channel_team_proposals WHERE id=? AND channelId=?", proposalId, channelId);
      if (!row) fail(404, "Proposal not found");
      if (body.action !== "close" || !["applied", "discarded"].includes(body.outcome)) fail(400, "Close a proposal as applied or discarded");
      if (body.version !== row.version || row.state !== "open") refuse(409, "stale_proposal", "This proposal changed or is no longer open");
      c.run("UPDATE channel_team_proposals SET state=?,version=version+1,closedAt=? WHERE id=?", body.outcome, c.now(), proposalId);
      return { proposal: this.view(c.get("SELECT * FROM channel_team_proposals WHERE id=?", proposalId)) };
    });
  }
  // The Human asks the lead (again); the event wakes it through its alerts.
  suggest(channelId, body) {
    const c = this.channels;
    return c.atomic(() => {
      const ch = c.writable(channelId), requestId = string(body.requestId, "requestId", 100), note = optional(body.note, "Note", 4000);
      const prior = c.get("SELECT eventId FROM channel_team_suggestions WHERE channelId=? AND requestId=?", channelId, requestId);
      if (prior) return { ok: true, eventId: prior.eventId };
      const seat = ch.leadSeatId ? c.seats.get(channelId, ch.leadSeatId) : null, lead = seat?.agentId ?? null;
      if (!lead) {
        // A lead Council started that hasn't joined yet: its join reply carries the
        // ask, since the instructions on its run are read when it claims the seat.
        const run = seat && c.get("SELECT id,mode FROM channel_seat_runs WHERE seatId=? AND state='starting' AND agentId IS NULL ORDER BY rowid DESC LIMIT 1", seat.id);
        if (!run) refuse(409, "no_lead", "There is no lead on the channel to ask");
        c.run("UPDATE channel_seat_runs SET suggestTeam=1,instructions=? WHERE id=?", c.launch.instructions(channelId, seat, true, run.mode), run.id);
        c.run("INSERT INTO channel_team_suggestions VALUES(?,?,NULL)", channelId, requestId);
        return { ok: true, deferred: true };
      }
      const event = c.event(channelId, "team.suggestion-requested", {
        note, text: `The Human asks you to propose the rest of the team${note ? `: ${note}` : ""}. Use channel_team_propose (or POST team/proposals) with one entry per member.`,
      }, "human", lead);
      c.run("INSERT INTO channel_team_suggestions VALUES(?,?,?)", channelId, requestId, event.id);
      return { ok: true, eventId: event.id };
    });
  }
}
