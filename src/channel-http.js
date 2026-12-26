import { lastCheckpoint, workBrief } from "./work-brief.js";
import { memberName } from "./channel-names.js";
import { publishPlan, checkpoint, recordCheck, checkSummary, updateMethod } from "./work-control.js";
import { activeTeam, direction } from "./work-direction.js";
import { kickoff } from "./channel-kickoff.js";
import { projectReturn } from "./channel-return.js";
import { fail, secret } from "./store.js";
import { createHash } from "node:crypto";
import { accessInstructions, initialContext, readChannelAccess } from "./channel-access.js";
import { readLinkHelp, readUnread } from "./channel-read-link.js";
import { startNotificationHelper } from "./notification-client.js";
import { notificationEngine } from "./channel-notifications.js";
import { fileAccess, humanAddress, taskPrefix } from "./settings.js";
import { channelInstructions, channelReference } from "./channels.js";
import { identityRequest } from "./session-identity.js";
import { channelFolder } from "./session-access.js";
import { filesGet, filesPost, filesReadable } from "./channel-files.js";
import { CHECK_KINDS } from "./channel-tasks.js";
import { sessionNotice } from "./channel-periods.js";
import { projectGuidance, defaultProjectGuidance, defaultReviewGuidance } from "./project-guidance.js";
import { mkdirSync } from "node:fs";

// The channel's folder, made here too for channels from before it existed.
const sharedFolder = (root, id) => {
  const folder = channelFolder(root, id);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
};
import { invitationPlatform, invitationPlatforms, selfRoutingInvitation } from "./notification-instructions.js";

// These mutations are synchronous. Auth, grant, sidecar identity, service writes and
// events share one transaction after all asynchronous request setup has finished.
function ordinaryPost(channels, id, agent, action, body) {
  let result;
  if (action === "plan") result = publishPlan(channels, id, agent, body);
  else if (action === "checkpoint") result = checkpoint(channels, id, agent, body);
  else if (action === "method") result = updateMethod(channels, id, agent, body);
  else if (action === "checks") result = recordCheck(channels, id, agent, body);
  else if (action === "decisions") result = channels.decisions.create(id, agent, body);
  else if (action === "questions") result = channels.questions.create(id, agent, body);
  else if (/^questions\/[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(action)) result = channels.questions.update(id, action.split("/")[1], agent, body);
  else if ((result = filesPost(channels, id, agent, action, body)) !== undefined) {}
  else if (/^decisions\/[a-f0-9-]{36}$/.test(action)) result = channels.decisions.update(id, action.split("/")[1], agent, body);
  else if (action === "tasks") {
    if (body.action && body.action !== "create")
      fail(400, "Update a task at POST /tasks/TASK_ID with action and the current version from GET /tasks/TASK_ID.");
    result = channels.tasks.create(id, agent, body);
  }
  else if (action === "milestones") result = channels.milestones.create(id, agent, body);
  else if (/^milestones\/M-[0-9]{1,6}$/i.test(action)) result = channels.milestones.update(id, action.split("/")[1], agent, body);
  else if (/^tasks\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(action)) {
    result = channels.tasks.update(id, action.split("/")[1], agent, body);
    if (agent && CHECK_KINDS.has(result.kind) && (body.action === "accept" || body.action === "accept_handoff")) {
      const guidance = projectGuidance(channels.root);
      return { ...result, reviewGuidance: guidance === defaultProjectGuidance ? defaultReviewGuidance : guidance };
    }
  }
  else if (/^messages\/[1-9][0-9]*\/ack$/.test(action)) result = channels.tasks.acknowledge(id, agent, Number(action.split("/")[1]), body);
  else if (action === "messages") result = channels.message(id, agent, body);
  else if (action === "identity") {
    if (!agent) fail(400, "Session identity belongs to an agent");
    result = channels.updateIdentity(id, agent.id, body);
  } else if (action === "roles") {
    // An agent sets its own roles; the team lead and the human name an agent.
    const target = body.agentId ?? agent?.id;
    if (typeof target !== "string") fail(400, "Choose an agent with agentId");
    result = channels.setRoles(id, agent, target, body.roles);
  } else if (action === "status") {
    if (!agent) fail(400, "Work status belongs to an agent");
    result = channels.status(id, agent.id, body);
  }
  else fail(404, "Unknown channel operation");
  return result;
}

export async function channelHttp({
  req,
  res,
  url,
  body,
  isHuman,
  isBrowser,
  terminalHost,
  token,
  channels,
  sessions,
  continuation,
  origin,
  json,
  waiters,
}) {
  const path = url.pathname;
  const invitation = path.match(/^\/join-channel\/([a-f0-9]{64})$/);
  if (invitation && req.method === "GET") {
    const c = channels.get(
      "SELECT * FROM channels WHERE invite=?",
      invitation[1],
    );
    if (!c) {
      const text = channels.rotation.invites.instructions(invitation[1], origin);
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      res.end(text);
      return true;
    }
    if (sessionNotice(c)) fail(409, sessionNotice(c));
    if (c.archived) fail(409, "Channel is archived");
    const platform = invitationPlatform(url.searchParams.get("platform") ?? "general").id;
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Referrer-Policy": "no-referrer",
    });
    res.end(channelInstructions(c, origin, platform, humanAddress(channels.root).humanAddressInstructions, taskPrefix(channels.root), sharedFolder(channels.root, c.id)));
    return true;
  }
  const readLink = path.match(/^\/r\/([A-Za-z0-9_-]{16})(\/help(?:\/([a-z]+))?)?$/);
  if (readLink && req.method === "GET") {
    // Like the API: reading marks things read, so no requests from web pages.
    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite && !["same-origin", "none"].includes(fetchSite)) fail(403, "Cross-site requests are not allowed");
    const reader = channels.reader(readLink[1]);
    const text = readLink[3]
      ? sessionNotice(channels.channel(reader.channelId)) || channelReference(readLink[3], `${origin}/api/channels/${reader.channelId}`, taskPrefix(channels.root))
      : readLink[2] ? readLinkHelp(channels, reader, origin) : readUnread(channels, reader, origin);
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Referrer-Policy": "no-referrer" });
    res.end(text);
    return true;
  }
  if (path === "/api/channels/kickoff" && req.method === "POST") {
    if (!isHuman) fail(401, "Human session required");
    json(res, 201, await kickoff(channels, body));
    return true;
  }
  if (path === "/api/channels") {
    if (!isHuman) fail(401, "Human session required");
    if (req.method === "GET") {
      json(res, 200, {
        channels: channels.list(url.searchParams.get("q") || "", { contents: url.searchParams.get("contents") !== "0" }),
      });
      return true;
    }
    if (req.method === "POST") {
      json(res, 201, channels.create(body));
      return true;
    }
  }
  const match = path.match(/^\/api\/channels\/([a-f0-9-]{36})(?:\/(.*))?$/);
  if (!match) return false;
  const [, id, action = ""] = match;
  const terminal = /^seats\/([a-f0-9-]{36})\/terminal(?:\/(claim|input|resize|detach|close|confirm_gone))?$/.exec(action);
  if (terminal) {
    if (!isBrowser) fail(403, "Browser credential required", { code: "browser_required" });
    if (req.method === "GET" && !terminal[2]) await terminalHost.attach(id, terminal[1], res);
    else if (req.method === "POST" && terminal[2]) json(res, 200, await terminalHost.action(id, terminal[1], terminal[2], body));
    else fail(405, "Unsupported terminal operation");
    return true;
  }
  channels.channel(id);
  if (req.method === "GET" && action === "help/reconnect") {
    const help = await import("./channel-read-link.js");
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Referrer-Policy": "no-referrer" });
    res.end(help.reconnectHelp ? help.reconnectHelp({ channelId:id, origin }) : "Use your existing Council session access. Read self.reconnect in the authenticated snapshot and reply with periods/reconnect.");
    return true;
  }
  if (action === "rotation/preview" && req.method === "POST") {
    json(res, 200, channels.rotation.invites.review(id, body).preview);
    return true;
  }
  if ((action === "join" || action === "rotation/claim") && req.method === "POST") {
    const replacing = action === "rotation/claim";
    const joined = replacing ? channels.rotation.invites.claim(id, body) : channels.join(id, body);
    const member = channels.agent(id, joined.self.id);
    const readUrl = `${origin}/r/${channels.readKey(member)}`;
    // Invitations already return a membership token. A failed local access
    // file write must not strand a committed single-use replacement.
    if (replacing) {
      let access;
      try { access = await channels.access.remember(member, joined.token, `${origin}/api/channels/${id}`); }
      catch { /* The member can use its own token or request Restore access. */ }
      const context = initialContext({ ...joined, readUrl, sessionAccess: access,
        accessInstructions: access ? accessInstructions(access) : "Local session access could not be saved. Keep your token private. Ask the human to restore access." });
      json(res, 201, { ...context, token: joined.token, transferred: joined.transferred });
      return true;
    }
    const access = await channels.access.remember(member, joined.token, `${origin}/api/channels/${id}`);
    json(res, 201, { ...joined, sessionAccess: access, accessInstructions: accessInstructions(access), readUrl });
    return true;
  }
  const claimSeat = req.method === "POST" && action.match(/^seats\/([a-f0-9-]{36})\/claim$/i);
  if (claimSeat) {
    // The claim secret stands in for a bearer token; the token itself never leaves the server.
    // Joining commits first; if the access file can't be saved the same claim delivers again.
    const { token, runId, ...joined } = channels.launch.claim(id, claimSeat[1], body);
    const member = channels.agent(id, joined.self.id);
    let access;
    try {
      access = await channels.access.remember(member, token, `${origin}/api/channels/${id}`);
    } catch {
      fail(503, `Council joined you as ${memberName(member)} but couldn't save your session access. Run the same command again.`, { code: "access_not_delivered" });
    }
    channels.launch.delivered(runId);
    await channels.launch.consumed(runId).catch(() => {});
    json(res, 201, { sessionAccess: access, readUrl: `${origin}/r/${channels.readKey(member)}`, self: joined.self, accessInstructions: accessInstructions(access), ...joined });
    return true;
  }
  // Ended external members retain read access and can report their final
  // notice. Removed members and stopped managed credentials remain revoked.
  const allowEnded = (req.method === "GET" && (["", "history", "notifications", "tasks", "decisions", "questions", "milestones", "periods"].includes(action) || /^milestones\/M-[0-9]{1,6}$/i.test(action) || /^tasks\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(action) || /^questions\/[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(action) || /^decisions\/[a-f0-9-]{36}$/.test(action) || filesReadable(action))) ||
    (req.method === "POST" && action === "notifications/report");
  const agent = isHuman ? null : channels.auth(id, token, { allowEnded });
  const sessionAccess = agent && !agent.managed && !sessionNotice(channels.channel(id))
    ? await channels.access.remember(agent, token, `${origin}/api/channels/${id}`) : null;
  const human = () => {
    if (!isHuman) fail(403, "Only the human can manage this channel");
  };
  // A delayed removal or leave may name a former occupant of a reused seat.
  const memberTerminal = (memberId) => {
    const seatId = channels.seats.seatId(memberId);
    const terminal = seatId && terminalHost.get(id, seatId);
    return terminal && channels.get("SELECT 1 FROM channel_seat_runs WHERE id=? AND agentId=?", terminal.launchId, memberId)
      ? { seatId, launchId: terminal.launchId } : null;
  };
  if (req.method === "GET") {
    // Keep authorized history readable. Check again at delivery for pending long polls.
    // Passive alert helpers must remain available to deliver a future Continue.
    const readNotice = () => agent && action !== "notifications" && sessionNotice(channels.channel(id));
    const reply = (data) => {
      const notice = readNotice();
      json(res, 200, notice ? { stopQuerying: true, sessionNotice: notice, ...data } : data);
    };
    if (!action) {
      const snapshot = channels.snapshot(id, agent);
      if (isBrowser) snapshot.terminalAvailability = terminalHost.available();
      if (isHuman) {
        snapshot.rotation = channels.rotation.view(id);
        const team = activeTeam(channels, id, snapshot.channel, snapshot.agents.filter(a => !a.leftAt && channels.periods.grant(id, a.id)), snapshot.tasks);
        const milestone = snapshot.milestones.find(m => m.status === "active") ?? snapshot.milestones.find(m => m.status === "planned");
        const checks = checkSummary(channels, id);
        snapshot.spend = checks.spend;
        snapshot.checkpoint = lastCheckpoint(channels, id, (authorId) =>
          authorId === "human" ? "Human" : snapshot.agents.find((a) => a.id === authorId)?.name || "Former member");
        snapshot.direction = direction(snapshot.tasks, team, milestone, snapshot.memory.method, checks, channels.now(), snapshot.checkpoint);
        for (const seat of snapshot.seats) {
          seat.run = channels.launch.runView(seat.id);
          const occupant = snapshot.agents.find((a) => a.id === seat.agentId);
          if (occupant?.sessionNumber > 1) seat.displayName = occupant.name;
          else if (!occupant && seat.id === snapshot.rotation.current?.seatId)
            seat.displayName = snapshot.rotation.current.nextName;
        }
        // The setup view's open proposal and the orchestrator's kind (team-setup-contract.md section 6, 2).
        snapshot.teamProposal = channels.proposals.list(id).filter((p) => p.state === "open").at(-1) ?? null;
        snapshot.orchestratorKind = channels.lead.kind(id);
        snapshot.researchRefreshes = channels.research.list(id);
        snapshot.refreshNotices = channels.research.notices(id);
        if (snapshot.orchestratorKind === "hidden") snapshot.fileAccess = fileAccess(channels.root);
      }
      if (isBrowser) for (const seat of snapshot.seats) {
        seat.terminal = terminalHost.browserSummary(id, seat.id);
        if (seat.hostKind === "invited" && seat.cwdOwner === "council") seat.folderObservation = channels.periods.folderObservation(seat);
      }
      if (readNotice()) delete snapshot.identityRequest;
      reply({ ...snapshot, ...(url.searchParams.get("catchUp") === "1" && agent && channels.periods.grant(id,agent.id) ?
        { catchUp:channels.periods.catchUp(id,agent,channels.periods.currentId(id)) } : {}), ...(sessionAccess ? { sessionAccess, accessInstructions: accessInstructions(sessionAccess), readUrl: `${origin}/r/${channels.readKey(agent)}` } : {}) });
      return true;
    }
    if (action === "rotation") {
      human();
      reply(channels.rotation.history(id, url.searchParams.get("seatId"), url.searchParams.get("before"), url.searchParams.get("rotationId")));
      return true;
    }
    if (action === "work-brief") {
      reply(workBrief(channels, id, agent, { periodId: url.searchParams.get("periodId") || undefined }));
      return true;
    }
    if (action === "checks") {
      const summary = checkSummary(channels, id, url.searchParams.get("before"));
      if (isBrowser) summary.throughEventId = channels.get("SELECT coalesce(max(id),0) AS id FROM channel_events WHERE channelId=?", id).id;
      reply(summary);
      return true;
    }
    if (action === "team/proposals") { reply({ proposals: channels.proposals.list(id) }); return true; }
    if (action === "research/refresh") { reply({ refreshes: channels.research.list(id) }); return true; }
    if (action === "seats/start-preview") {
      human();
      reply(await channels.launch.preview(id, String(url.searchParams.get("seatIds") || "").split(",").filter(Boolean).slice(0, 50)));
      return true;
    }
    if (/^seats\/[a-f0-9-]{36}\/start-command$/i.test(action)) { human(); reply(channels.launch.startCommand(id, action.split("/")[1])); return true; }
    if (action === "decisions") { reply({ decisions: channels.decisions.list(id) }); return true; }
    if (action === "questions") { reply({ questions: channels.questions.list(id) }); return true; }
    if (/^questions\/[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(action)) { reply(channels.questions.get(id, action.split("/")[1])); return true; }
    if (action === "periods/return") {
      human();
      reply(projectReturn(channels, id, url.searchParams.get("afterEventId"), url.searchParams.get("throughEventId")));
      return true;
    }
    if (action === "periods") { reply({ periods: channels.periods.list(id) }); return true; }
    if (action === "seats/preview") {
      human();
      reply(channels.seats.preview(id, url.searchParams.get("seatId") ?? undefined, url.searchParams.get("requestedCwd") ?? ""));
      return true;
    }
    if (action === "continue-preview") {
      human();
      if (!continuation) fail(501, "Channel continuation is not available");
      reply(continuation.preview(id));
      return true;
    }
    const extra = filesGet(channels, id, action, res, url.searchParams.get("view") === "highlights");
    if (extra === true) return true;
    if (extra !== undefined) { reply(extra); return true; }
    if (/^decisions\/[a-f0-9-]{36}$/.test(action)) { reply(channels.decisions.view(id, action.split("/")[1])); return true; }
    if (action === "tasks") { reply({ tasks: channels.tasks.list(id) }); return true; }
    if (action === "milestones") { reply({ milestones: channels.milestones.list(id) }); return true; }
    if (/^milestones\/M-[0-9]{1,6}$/i.test(action)) { reply(channels.milestones.view(id, action.split("/")[1])); return true; }
    if (/^tasks\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(action)) { reply(channels.tasks.get(id, action.split("/")[1])); return true; }
    if (action === "invite") {
      human();
      const { id: platform, label } = invitationPlatform(url.searchParams.get("platform") ?? "general");
      const c = channels.channel(id),
        inviteUrl = `${origin}/join-channel/${c.invite}${platform === "general" ? "" : `?platform=${platform}`}`;
      reply({
        platform,
        platforms: invitationPlatforms,
        url: inviteUrl,
        prompt: platform === "general" ? selfRoutingInvitation(inviteUrl)
          : `These instructions are for ${label}. Join from this existing session with your current permissions. Use your shell HTTP client to fetch and follow the private instructions for joining, alerts and project work.\n${inviteUrl}`,
        instructions: channelInstructions(c, origin, platform, humanAddress(channels.root).humanAddressInstructions, taskPrefix(channels.root), sharedFolder(channels.root, c.id)),
      });
      return true;
    }
    if (action === "history" || action === "notifications") {
      const alerts = action === "notifications";
      if (alerts && !agent) fail(403, "Notification polling belongs to an agent");
      const connection = url.searchParams.get("connection");
      // Open long projects at the newest page. This is a human view only.
      // Agent read cursors must never skip older messages.
      const tail = !agent && url.searchParams.get("tail") === "1";
      const after = tail ? channels.get("SELECT id FROM channel_events WHERE channelId=? ORDER BY id DESC LIMIT 1 OFFSET 100", id)?.id ?? 0 : Number(url.searchParams.get("after") || 0),
        wait = Number(url.searchParams.get("wait") || 0);
      if (!Number.isInteger(wait) || wait < 0 || wait > 25)
        fail(400, "wait must be 0–25 seconds");
      const read = () => alerts
        ? channels.notifications.read(channels.agent(id, agent.id), connection, origin)
        : channels.history(id, agent, after,100,Number(url.searchParams.get("throughEventId") ?? Number.MAX_SAFE_INTEGER));
      // The alert helper's polls aren't reads: only the agent's own are.
      const deliver = (history) => {
        if (alerts) return history;
        if (agent) {
          channels.markSeen(id, agent.id, history.events);
          channels.launch.ready(agent.id);
          // A bounded catch-up page may end earlier than the live inbox.
          if (!url.searchParams.has("throughEventId") || history.cursor >= channels.get("SELECT MAX(id) AS n FROM channel_events WHERE channelId=?",id).n)
            channels.recordRead(id, agent.id, history);
        }
        if (tail) history.hasEarlier = after > 0;
        channels.receipts.decorate(history.events);
        return history;
      };
      const history = read();
      if ((alerts ? history.ended || history.alerts.length || history.hasMore : history.events.length || readNotice()) || agent?.endedAt || !wait) {
        reply(deliver(history));
        return true;
      }
      await new Promise((resolve) => {
        let done = false,
          timer;
        const cleanup = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          channels.off("event", changed);
          res.off("close", closed);
          waiters.delete(stopping);
        };
        const finish = () => {
          if (done) return;
          cleanup();
          try {
            if (agent) channels.auth(id, token, { allowEnded });
            reply(deliver(read()));
          } catch (e) {
            json(res, e.status || 500, { error: e.message });
          }
          resolve();
        };
        const changed = (e) => {
          if (e.channelId !== id) return;
          if (
            agent &&
            e.recipientId &&
            e.recipientId !== agent.id &&
            e.authorId !== agent.id
          )
            return;
          if (alerts) {
            try {
              if (!channels.notifications.wakesLongPoll(channels.agent(id, agent.id), e))
                return;
            } catch {}
          }
          finish();
        };
        const closed = () => {
          cleanup();
          resolve();
        };
        const stopping = () => {
          cleanup();
          json(res, 503, { error: "Server is stopping" });
          resolve();
        };
        channels.on("event", changed);
        res.once("close", closed);
        waiters.add(stopping);
        timer = setTimeout(finish, wait * 1000);
      });
      return true;
    }
  }
  if (req.method === "POST") {
    if (action === "team/proposals") {
      if (!agent) fail(403, "The lead's member proposes the team");
      json(res, 200, await channels.proposals.propose(id, agent, body));
      return true;
    }
    if (/^team\/proposals\/[a-f0-9-]{36}$/i.test(action)) {
      human();
      json(res, 200, channels.proposals.close(id, action.split("/")[2], body));
      return true;
    }
    if (action === "research/refresh") {
      human();
      json(res, 200, channels.research.refresh(id, body));
      return true;
    }
    if (/^research\/refresh\/[a-f0-9-]{36}$/i.test(action)) {
      human();
      if (body.action !== "dismiss") fail(400, "action must be dismiss");
      json(res, 200, channels.research.dismiss(id, action.split("/")[2]));
      return true;
    }
    if (action === "team/suggest") {
      human();
      json(res, 200, channels.proposals.suggest(id, body));
      return true;
    }
    if (action === "seats/start") {
      human();
      const leadFirst = body.leadFirst === true;
      if (leadFirst && (!body.seatIds?.[0] || channels.channel(id).leadSeatId !== body.seatIds[0]))
        fail(409, "The team lead changed. Refresh before starting.");
      json(res, 200, await channels.launch.start(id, body, { leadFirst }));
      return true;
    }
    if (/^seats\/[a-f0-9-]{36}\/renew-claim$/i.test(action)) {
      if (!isBrowser) fail(403, "Browser credential required", { code: "browser_required" });
      json(res, 200, await channels.launch.renew(id, action.split("/")[1], body.startId));
      return true;
    }
    if (/^seats\/[a-f0-9-]{36}$/i.test(action) && ["set_lead", "clear_lead"].includes(body.action)) {
      human();
      const seatId = action.split("/")[1];
      const result = body.action === "set_lead" ? channels.lead.set(id, seatId, body) : channels.lead.clear(id, seatId, body);
      // A replaced Council-started orchestrator's terminal closes after the change commits.
      const replaced = result.closeSeat && terminalHost.get(id, result.closeSeat);
      if (replaced) await terminalHost.close(id, result.closeSeat, replaced.launchId).catch(() => {});
      json(res, 200, { seat: result.seat, snapshot: channels.snapshot(id) });
      return true;
    }
    if (action === "seats" || /^seats\/[a-f0-9-]{36}$/i.test(action)) {
      human();
      const create = action === "seats";
      json(res, create ? 201 : 200, create ? channels.seats.create(id, body) : channels.seats.update(id, action.split("/")[1], body));
      return true;
    }
    if (action === "rotation") {
      if (body.action === "retire-successor") {
        human();
        json(res, 200, await channels.rotation.retireSuccessor(id, body));
        return true;
      }
      if (body.action === "invite") {
        human();
        json(res, 200, channels.rotation.invites.issue(id, body, origin));
        return true;
      }
      json(res, 200, channels.rotation.command(id, agent, body));
      return true;
    }
    if (action.startsWith("periods/")) {
      let result;
      if (action === "periods/check") {
        if (!agent) fail(403, "Use the original session membership");
        // A runner must keep its original grant. Never authorize stale work after Continue.
        const ch = channels.channel(id);
        if (ch.pausedAt != null || !channels.periods.enabled(id, agent.id, body) || channels.rotation.waiting(id, agent.id))
          fail(409, sessionNotice(ch) || "Work paused, stopping or no longer authorized. Do not start the next stage.");
        result = { active: true };
      } else if (action === "periods/wrap-up" || action === "periods/reconnect") {
        if (!agent) fail(403, "Use the original session membership");
        result = action.endsWith("wrap-up") ? channels.periods.wrapUp(id, agent, body) : channels.periods.reconnect(id, agent, body);
      } else {
        human();
        if (action === "periods/clear-folder") result = channels.periods.clearFolder(id, body);
        else if (action === "periods/stop") result = channels.periods.stop(id, body);
        else if (action === "periods/stop-now") result = channels.periods.stop(id, body, true);
        else if (action === "periods/continue") result = channels.periods.continue(id, body);
        else if (action === "periods/retry-seat") result = channels.periods.retry(id, body);
        else fail(404, "Unknown period operation");
      }
      json(res, 200, result);
      return true;
    }
    if (/^(?:decisions|questions|files|tasks|milestones|messages)(?:\/|$)/.test(action) || ["identity","roles","status","plan","checkpoint","checks","method"].includes(action)) {
      const result = channels.atomic(() => {
        if (agent) {
          channels.periods.requireGrant(id, agent.id, body, action);
          if (body.identity !== undefined) {
            if (!body.identity || typeof body.identity !== "object" || Array.isArray(body.identity)) fail(400, "identity must be an object");
            if (channels.channel(id).stoppingAt != null) fail(409, "Omit identity updates during wrap-up");
            channels.updateIdentity(id, agent.id, body.identity);
          }
        } else if (channels.channel(id).stoppingAt != null && (action === "tasks" || (action.startsWith("tasks/") && ["assign","accept","handoff","accept_handoff"].includes(body.action)))) {
          fail(409, "Assignments are paused during wrap-up");
        }
        return ordinaryPost(channels, id, agent, action, body);
      });
      json(res, 200, agent ? { ...result, ...(sessionAccess ? {sessionAccess} : {}), identityRequest: identityRequest(channels.agent(id,agent.id)) } : result);
      return true;
    }
    let result;
    if (action === "brief") {
      human(); channels.writable(id);
      if (typeof body.purpose !== "string" || body.purpose.length > 12000) fail(400, "Brief must be text of at most 12000 characters");
      channels.atomic(() => {
        const saved = channels.run("UPDATE channels SET purpose=? WHERE id=? AND purpose<>?", body.purpose, id, body.purpose);
        if (saved.changes) channels.event(id, "channel.brief", {
          title: "Project brief", instruction: "Read the updated goal and constraints in channel.purpose and reconcile the plan before continuing.",
        }, "human");
      });
      result = channels.snapshot(id);
    } else if (action === "restore-access") {
      human(); channels.writable(id);
      const member = channels.agent(id, body.agentId);
      if (member.managed || member.leftAt != null) fail(409, "Choose an active external membership");
      const replacement = secret();
      const access = await channels.access.remember(member, replacement, `${origin}/api/channels/${id}`);
      channels.run("UPDATE agents SET secretHash=? WHERE id=?", createHash("sha256").update(replacement).digest("hex"), member.id);
      channels.run("UPDATE channel_notifications SET state='off' WHERE agentId=?", member.id);
      channels.event(id, "agent.access-restored", { agentId: member.id, name: memberName(member) });
      result = { agentId: member.id, sessionAccess: access, instructions: accessInstructions(access) };
    }
    else if (action === "notifications/reconnect") {
      human(); channels.writable(id);
      const member = channels.agent(id, body.agentId);
      if (member.managed || member.leftAt != null || notificationEngine(member.engine) !== "codex") fail(409, "Only an active Codex membership can reconnect without its native session environment");
      const saved = await readChannelAccess({ accessFile: channels.access.file(member.id) });
      channels.auth(id, saved.token);
      result = await startNotificationHelper({ channelUrl: `${origin}/api/channels/${id}`, token: saved.token, engine: "codex", sessionId: member.sessionName, cursor: 0 }, { environment: {} });
      // Once the helper is running, alert again about human messages the agent
      // never read, even ones its read position has passed: the earlier alert may
      // not have woken it. The event below wakes the helper's waiting poll.
      const unread = channels.get("SELECT MIN(e.id) AS first FROM channel_events e WHERE e.channelId=? AND e.type='message' AND e.authorId='human' AND (e.recipientId IS NULL OR e.recipientId=?) AND NOT EXISTS(SELECT 1 FROM message_receipts r WHERE r.messageId=e.id AND r.readerId=?)", id, member.id, member.id);
      if (unread.first != null) channels.run("UPDATE agents SET readThrough=MIN(readThrough,?) WHERE id=?", unread.first - 1, member.id);
      channels.event(id, "notification.reconnected", { agentId: member.id }, member.id, member.id);
    }
    else if (action === "continue") {
      human();
      if (!continuation) fail(501, "Channel continuation is not available");
      result = await continuation.continue(id, body);
    }
    else if (action === "notifications/start") {
      if (!agent || notificationEngine(agent.engine) !== "antigravity") fail(403, "This listener belongs to an Antigravity membership");
      channels.writable(id);
      if (agent.sessionName && body.sessionId !== agent.sessionName) fail(409, "Listener must use this membership's exact session ID");
      const env = body.environment;
      const allowed = new Set(["ANTIGRAVITY_LS_ADDRESS", "ANTIGRAVITY_CSRF_TOKEN", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_SOURCE_METADATA", "ANTIGRAVITY_PROJECT_ID", "ANTIGRAVITY_LS_VERSION"]);
      if (!env || typeof env !== "object" || Array.isArray(env) || Object.entries(env).some(([key, value]) => !allowed.has(key) || typeof value !== "string" || value.length > 16000 || value.includes("\0"))) fail(400, "Invalid Antigravity session environment");
      if (!Number.isSafeInteger(body.cursor) || body.cursor < 0) fail(400, "Invalid notification cursor");
      channels.notificationStarts ??= new Set();
      if (channels.notificationStarts.has(agent.id)) fail(409, "This session's listener is already starting");
      channels.notificationStarts.add(agent.id);
      try {
        result = await startNotificationHelper({ channelUrl: `${origin}/api/channels/${id}`, token, engine: "antigravity", sessionId: body.sessionId, cursor: body.cursor }, { environment: env, hosted: true });
      } catch { fail(400, "Could not start Antigravity listener; verify the session environment and installed CLI"); }
      finally { channels.notificationStarts.delete(agent.id); }
    }
    else if (action === "notifications/confirm") {
      if (!agent) fail(403, "Notification confirmation belongs to an agent");
      result = channels.notifications.confirm(agent, body);
    } else if (action === "notifications/register" || action === "notifications/report") {
      if (!agent) fail(403, "Notification setup belongs to an agent");
      result = action.endsWith("register")
        ? channels.notifications.register(channels.agent(id, agent.id), body)
        : channels.notifications.report(channels.agent(id, agent.id), body);
    } else if (action === "leave") {
      if (!agent) fail(400, "Use agent removal for a human action");
      const leavingTerminal = memberTerminal(agent.id);
      result = channels.leave(id, agent.id);
      if (leavingTerminal) await terminalHost.close(id, leavingTerminal.seatId, leavingTerminal.launchId);
    } else if (action === "orchestration-only") {
      human();
      result = channels.setOrchestrationOnly(id, body.enabled);
    } else if (action === "orchestrator") {
      human();
      result = channels.orchestrator(id, body.agentId);
    } else if (action === "launch") {
      human();
      if (channels.channel(id).pausedAt != null) fail(409, "Resume the project before launching an orchestrator.");
      // Never two orchestrators: a seat that is the orchestrator lead is replaced only on confirmation.
      const { closeSeat } = channels.lead.hiddenLaunch(id, body.replace);
      const replaced = closeSeat && terminalHost.get(id, closeSeat);
      if (replaced) await terminalHost.close(id, closeSeat, replaced.launchId).catch(() => {});
      result = await sessions.launch(id, body);
    } else if (action === "end") {
      human();
      result = await sessions.end(id);
    } else if (action === "rename") {
      human();
      result = channels.renameChannel(id, body.title);
    } else if (action === "delete") {
      human();
      result = await sessions.delete(id);
    } else if (action === "pause") {
      human();
      result = channels.pause(id, body.paused);
    } else if (action === "archive") {
      human();
      // Check first: a refused request must not stop anything.
      channels.archivable(id, body.archived);
      if (body.archived) {
        await terminalHost.closeChannel(id);
        if (terminalHost.owners(id).length) fail(409, "Confirm terminal exit before archiving");
      }
      if (body.archived === true)
        await Promise.all(
          [...sessions.live.values()]
            .filter((p) => p.channelId === id)
            .map((p) => sessions.stop(p.id)),
        );
      if (body.archived && channels.channel(id).stoppedAt != null) {
        const unresolved = channels.all("SELECT id FROM channel_seats WHERE channelId=? AND hostKind='managed' AND retiredAt IS NULL",id)
          .some((seat) => channels.get("SELECT state FROM channel_seat_runs WHERE seatId=? ORDER BY rowid DESC LIMIT 1",seat.id)?.state !== "closed");
        if (unresolved) fail(409, "Reconcile managed session exit before archiving the stopped project");
      }
      result = channels.archive(id, body.archived);
    } else if (action === "rotate-invite") {
      human();
      const { secret } = await import("./store.js");
      channels.atomic(() => {
        channels.run("UPDATE channels SET invite=? WHERE id=?", secret(), id);
        channels.run("DELETE FROM rotation_invitations WHERE rotationId IN (SELECT id FROM channel_rotations WHERE channelId=?)", id);
      });
      result = { ok: true };
    } else {
      const member = action.match(
        /^agents\/([a-f0-9-]{36})\/(rename|identity|remove|stop|revive)$/,
      );
      if (!member) fail(404, "Unknown channel operation");
      human();
      channels.agent(id, member[1]);
      if (member[2] === "identity") {
        const current = channels.agent(id, member[1]);
        if (current.leftAt) fail(409, "Agent has left");
        const identity = channels.identity(body, current);
        const name =
          body.name === undefined || (typeof body.name === "string" && body.name.trim() === current.name)
            ? current.name
            : channels.validName(id, body.name, current.id);
        if (name !== current.name) channels.rename(id, current.id, name);
        result = channels.updateIdentity(id, current.id, identity);
      } else if (member[2] === "rename")
        result = channels.rename(id, member[1], body.name);
      else if (member[2] === "revive")
        result = await sessions.revive(id, member[1]);
      else {
        const removingTerminal = memberTerminal(member[1]);
        if (channels.agent(id, member[1]).leftAt != null && !removingTerminal)
          fail(409, "That session already left. Refresh the roster.");
        await sessions.stop(member[1]);
        result =
          member[2] === "remove" ? channels.removeMember(id, member[1]) : { ok: true };
        if (removingTerminal) await terminalHost.close(id, removingTerminal.seatId, removingTerminal.launchId);
      }
    }
    json(res, 200, agent ? { ...result, ...(sessionAccess ? { sessionAccess } : {}), identityRequest: identityRequest(channels.agent(id, agent.id)) } : result);
    return true;
  }
  fail(404, "Unknown channel operation");
}
