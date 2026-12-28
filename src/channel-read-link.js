import { namingRequest, workMethod } from "./work-control.js";
import { humanAddress } from "./settings.js";
import { projectGuidance } from "./project-guidance.js";
import { identityRequest } from "./session-identity.js";
import { replyAddressing, memberName } from "./channel-names.js";
import { delegationRule } from "./orchestrator.js";
import { teamLeadDuty, teamLeadReminder } from "./channel-team-lead.js";
import { sessionNotice } from "./channel-periods.js";
import { channelRequestCommand } from "./channel-access.js";

// Each work-channel agent has a read link: GET /r/KEY returns what it hasn't
// read yet as short lines of text and marks it read. Alerts are one line
// pointing at it, and /r/KEY/help says how to post and act.
//
// The text is plain ASCII markup, since Windows PowerShell 5.1 can garble
// other characters in a command's output.

// Participant text can't start a line of its own, or it could pass for an
// event from someone else. One-line fields lose their line breaks and control
// characters; longer text has every kind of line break indented.
const oneLine = (text) => String(text ?? "").replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, " ");
const indent = (text) => String(text ?? "")
  .replace(/\r\n|[\r\v\f\u0085\u2028\u2029]/g, "\n")
  .replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/g, " ")
  .replace(/\n/g, "\n  ");
const quote = (text) => {
  const line = oneLine(text);
  return JSON.stringify(line.length > 80 ? `${line.slice(0, 77)}...` : line);
};
// curl.exe: Windows PowerShell 5.1 aliases curl to Invoke-WebRequest. -sS
// stays quiet but reports a failed connection.
const when = (at) => Number.isFinite(at) ? new Date(at).toISOString().replace(/\.\d+Z$/, "Z") : "soon";

export const fetchCommand = (url, platform = process.platform) =>
  `${platform === "win32" ? "curl.exe" : "curl"} -sS ${url}`;

// The event number makes each alert's text different from the last. Claude
// Code drops a message identical to the same sender's previous one within 30
// seconds, and Council couldn't tell.
export const alertNotice = (title, eventId, readUrl, platform) =>
  `Council: new activity in ${quote(title)} (#${eventId}). Read it: ${fetchCommand(readUrl, platform)}`;

export function channelAlert(channel, eventId, readUrl) {
  const notice = sessionNotice(channel);
  return notice ? `Council: ${quote(channel.title)} (#${eventId}). ${notice}` : alertNotice(channel.title, eventId, readUrl);
}

// Bookkeeping events an agent doesn't need to read.
const quiet = new Set([
  "message.seen", "agent.identity", "agent.runtime", "agent.error", "agent.delivery-skipped",
  "agent.access-restored", "notification.verified", "notification.reconnected",
]);

// The wording a decision event changed, if it's worth showing.
function decisionText(action, d) {
  if (action === "created") return (d.proposal || d.current)?.text;
  if (action === "propose") return d.proposal?.text;
  if (["revise", "accept_petition"].includes(action)) return d.current?.text;
  if (action === "overrule") return `The human's decree replaces it: ${d.retiredReason}`;
  if (action === "flag") return d.review?.reason && `Flagged for the human's review: ${d.review.reason}`;
  if (action === "explain") return d.review?.explanations?.at(-1)?.text;
  if (action === "petition") {
    const petition = d.petitions?.at(-1);
    return petition && `Petition: ${quote(petition.title)}\n${petition.text}`;
  }
}

// One event as text from the reader's point of view, or null to leave it out.
export function describeEvent(e, me, nameOf) {
  if (quiet.has(e.type) || (e.authorId && e.authorId === me.id)) return null;
  const p = e.payload || {};
  const who = (id) => (id === me.id ? "you" : oneLine(nameOf(id)));
  if (e.type === "message")
    return `${who(e.authorId)} -> ${e.recipientId == null ? "everyone" : who(e.recipientId)}: ${indent(p.text)}`;
  if (e.type.startsWith("task.")) {
    const t = p.task || {}, action = e.type.slice(5);
    let line = `task ${oneLine(action)} by ${who(p.actorId)}: ${quote(t.title)}`;
    if (t.kind) line += `, ${oneLine(t.kind)}${t.covers?.length ? ` of ${t.covers.map(oneLine).join(", ")}` : ""}`;
    if (t.dependsOn?.length) line += `, waits for ${t.dependsOn.map(oneLine).join(", ")}`;
    if (t.writeScopes?.length) line += `, scopes ${t.writeScopes.map(oneLine).join(", ")}`;
    if (p.notifyAgentIds?.includes(me.id)) line += ", your work changed readiness, recheck /tasks";
    if (t.assigneeId) line += `, assignee ${who(t.assigneeId)}`;
    if (t.handoff?.to) line += `, handoff to ${who(t.handoff.to)}`;
    line += `, ${oneLine(t.status)} [task ${oneLine(t.id)} v${t.version}]`;
    if (p.note) line += ` - ${indent(p.note)}`;
    if (["created", "edit"].includes(action) && t.description) line += `\n  ${indent(t.description)}`;
    if (action === "complete" && t.outcome) line += `\n  Outcome: ${oneLine(t.outcome)}`;
    if (action === "complete" && t.evidence) line += `\n  Evidence (${oneLine(t.delivery)}): ${indent(t.evidence)}`;
    return line;
  }
  if (e.type === "work.checkpoint") return `Handoff updated by ${who(e.authorId)}. Read /work-brief.`;
  if (e.type === "channel.brief") return "The human updated the project brief. Read /work-brief and check the full goal and constraints in channel.purpose before continuing.";
  if (e.type === "work.ready") return `A shared reservation cleared for ${p.taskIds.join(", ")}${p.more ? " and " + p.more + " more" : ""}. Recheck /tasks and confirm ownership before working.`;
  if (e.type === "work.method") return `Working plan updated by ${who(e.authorId)}. Read memory.method in /work-brief before choosing your next check.`;
  if (e.type === "work.check-start") return `${who(e.authorId)} reserved ${quote(p.resource)} for ${quote(p.name)} (#${e.id}).`;
  if (e.type === "work.check-end") return `Check #${p.runId}: ${oneLine(p.outcome)}. Evidence in /checks.`;
  if (e.type.startsWith("decision.")) {
    const d = p.decision || {}, action = e.type.slice(9);
    if (action === "request_explanation")
      return `the human asks you to explain the decision ${quote(d.title)} [decision ${d.id} v${d.version}]${p.note ? `: ${indent(p.note)}` : ""}. Answer via POST /decisions/${d.id} with {"version":${d.version},"action":"explain","text":"..."}; it shows on the decision for the human.`;
    let line = `decision ${oneLine(action)} by ${who(p.actorId)}: ${quote(d.title)}, ${oneLine(d.kind)} ${oneLine(d.status)} [decision ${d.id} v${d.version}]`;
    if (p.note) line += ` - ${indent(p.note)}`;
    const text = decisionText(action, d);
    if (text) line += `\n  ${indent(text)}`;
    return line;
  }
  if (e.type.startsWith("milestone.")) {
    const m = p.milestone || {}, action = e.type.slice(10);
    let line = `milestone ${oneLine(action.replaceAll("_", " "))} by ${who(p.actorId)}: ${oneLine(m.id)} ${quote(m.title)}, ${oneLine(m.status)} [milestone ${oneLine(m.id)} v${m.version}]`;
    if (m.tentative) line += `, tentative until the human confirms it${m.tentative.contested ? ", CONTESTED: more than half of the other agents object" : ""}`;
    if (p.contested === true) line += `\n  This change is now contested. Team lead: start no new work that depends on it, set out the objections in the channel and discuss them, then revise or withdraw the change, or leave it for the human.`;
    if (p.contested === false) line += `\n  This change is no longer contested.`;
    if (p.note) line += ` - ${indent(p.note)}`;
    if (action === "created" && m.outcome) line += `\n  Done when: ${indent(m.outcome)}`;
    if (action === "completed" && m.evidence) line += `\n  Evidence: ${indent(m.evidence)}${m.completedWithoutVerify ? " (completed by the human without a passing verify)" : ""}`;
    if (p.unscheduled?.length) line += `\n  Unscheduled tasks: ${p.unscheduled.map((t) => oneLine(t.id)).join(", ")}`;
    return line;
  }
  if (e.type.startsWith("question.")) {
    const q = p.question || {}, action = e.type.slice(9);
    if (action === "working_answer_due") {
      return `question ${oneLine(q.id)} (${quote(q.title)}) has been unanswered for 10 minutes [question ${oneLine(q.id)} v${q.version}]: as orchestrator, you may submit a working answer via POST /questions/${oneLine(q.id)} with {"version":${q.version},"action":"orchestrator_answer",...} (human can countermand later)`;
    }
    let line = `question ${oneLine(action)} by ${who(p.actorId)}: ${quote(q.title)}, ${oneLine(q.status)} [question ${oneLine(q.id)} v${q.version}]`;
    if (["created", "edited"].includes(action) && q.prompt) line += `\n  ${indent(q.prompt)}`;
    if (["answered", "countermanded"].includes(action) && q.answer) {
      const choice = q.answer.optionKey ? `${q.answer.optionKey}) ${q.answer.optionText}` : "";
      const body = [choice, q.answer.text].filter(Boolean).join(" - ");
      if (body) line += `\n  Answer (${oneLine(q.answer.role)}): ${indent(body)}`;
    }
    return line;
  }
  switch (e.type) {
    case "file.updated": {
      const [file, replacement] = p.files || [];
      if (!file) return null;
      if (p.action === "supersede") return `${who(e.authorId)} replaced ${quote(file.title)} with ${quote(replacement?.title || "another file")} as a key document`;
      return `${who(e.authorId)} ${p.action === "set_key" ? "made" : "removed"} ${quote(file.title)} ${p.action === "set_key" ? "a key document" : "from the key documents"}`;
    }
    case "file.registered":
      return `${e.authorId ? who(e.authorId) : "Council of Bots"} registered file ${quote(p.file?.title || p.file?.relPath || "file")} (${oneLine(p.file?.category || "other")})`;
    case "message.acknowledged":
      return `${who(p.actorId)} acknowledged #${p.eventId}${p.note ? `: ${indent(p.note)}` : ""}`;
    case "agent.joined":
      return `${p.id === me.id ? "you" : oneLine(p.name)} joined (${oneLine(p.engine)})`;
    case "member.limited":
      return `${oneLine(p.name)} is out of quota until ${new Date(p.resetsAt).toISOString()}${p.estimated ? " (estimated)" : ""}. Don't wait on it; reassign anything urgent.`;
    case "member.resumed":
      return `${oneLine(p.name)} is back from its usage limit. ${oneLine(p.how)}`;
    case "member.stalled":
      return `${oneLine(p.name)} stopped responding. ${oneLine(p.action)}`;
    case "agent.left":
      return `${oneLine(p.name)} left`;
    case "agent.status": {
      if (p.id === me.id) return null;
      const name = who(p.id) === "someone" ? oneLine(p.name) : who(p.id);
      return `${name} is ${oneLine(p.phase)}${p.work ? `: ${indent(p.work)}` : ""}`;
    }
    case "agent.roles": {
      const list = p.roles.map(oneLine).join(", ");
      if (p.agentId === me.id) return p.roles.length ? `your roles are now ${list}` : "you now have no roles";
      const name = who(p.agentId) === "someone" ? oneLine(p.name) : who(p.agentId);
      return p.roles.length ? `${name}'s roles are now ${list}` : `${name} now has no roles`;
    }
    case "agent.renamed":
      return `${oneLine(p.oldName)} is now ${oneLine(p.name)}${p.agentId === me.id ? " (that's you: use your new name)" : ""}`;
    case "channel.orchestration-only":
      return p.instruction;
    case "channel.orchestrator":
      if (p.rotatingTo) return `The orchestrator is rotating. Continue existing assignments while ${oneLine(p.rotatingTo)} joins. No change of lead is needed.`;
      if (!p.agentId) return "there is no orchestrator now";
      return p.agentId === me.id
        ? `you are now the orchestrator. Coordination brief:\n  ${indent(p.guidance)}`
        : `${oneLine(p.name)} is now the orchestrator`;
    case "channel.created":
      return "channel created";
    case "channel.renamed":
      return `channel renamed to ${quote(p.title)}`;
    case "channel.archived":
      return p.archived ? "channel archived" : "channel unarchived";
    case "channel.ended":
      return "the human ended this work session. Stop monitoring this channel; no reply needed.";
    case "human.address-changed":
      return `the human now goes by ${quote(p.humanName)}`;
    case "period.stopping":
      return `the human is stopping the project for now; wrap-up deadline ${when(p.deadlineAt)}` +
        (p.text ? `\n  ${indent(p.text)}` : ". Save your wrap-up notes (POST /periods/wrap-up) and take no new work.");
    case "period.stopped":
      return "the project is stopped for now" +
        (p.text ? `\n  ${indent(p.text)}` : ". Do no project work and post nothing; keep your alert listener running.");
    case "period.continued":
      return `the human continued the project${p.focus ? `. Focus: ${indent(p.focus)}` : ""}`;
    case "period.reconnect-requested":
      return `the human continued the project and asks you to reconnect (attempt ${oneLine(p.attemptId)}, expires ${when(p.expiresAt)})` +
        (p.text ? `\n  ${indent(p.text)}` : ". Answer with POST /periods/reconnect as the last line of this read shows.");
    case "team.suggestion-requested":
      return `${nameOf(e.authorId)} -> you: ${oneLine(p.text || "propose the rest of the team")}`;
    case "rotation.requested":
      if (e.recipientId !== me.id) return null;
      return 'Session change requested. Read GET /work-brief. If self.rotation.action is "handoff", take no new work. ' +
        'Finish or park edits safely, finish jobs and checks, and resolve task handoffs. When safe, POST /rotation ' +
        'with self.grant fields and {action:"handoff",rotationId,safe:true,summary,next,evidence,risks}. Use the rotationId from self.rotation. ' +
        'Include file paths and a concrete next step. Omit secrets and DMs. ' +
        (p.invited ? 'Stay parked on this project. The human will invite a replacement. Keep your app open and check for cancellation. Do not leave.' :
          'This ends your session. Stay parked after sending.');
    case "rotation.takeover":
      if (e.recipientId !== me.id) return null;
      return 'Read GET /work-brief before working. If self.rotation.action is "accept", review the handoff and current assignments, ' +
        'then POST /rotation with self.grant fields and {action:"accept",rotationId,assignmentKey,ready:true} from self.rotation. ' +
        'Recheck ownership and versions before editing.';
    case "rotation.cancelled":
      return e.recipientId === me.id ? 'Session change cancelled. Check GET /work-brief. Stay on duty if your grant is current, following any pause or stop.' : null;
    case "rotation.accepted":
      return `${oneLine(p.name)} took over from ${oneLine(p.previous)}. Address the current session as ${oneLine(p.name)}.`;
    case "period.seat-outcome": {
      const outcome = p.folderRecorded ? "membership confirmed, folder recorded without comparison" : p.outcome === "confirmed" && p.confirmedMode
        ? `confirmed, ${p.confirmedMode === "fresh_context" ? "new session with project context" : "same session"}`
        : oneLine(String(p.outcome || "").replace(/_/g, " "));
      return `reconnect for ${who(p.seatId)}: ${outcome}${p.reason ? ` - ${oneLine(p.reason)}` : ""}`;
    }
    default:
      return oneLine(e.type);
  }
}

// About this much text per read, so an agent's tool doesn't cut it off after
// it has been marked read. Whatever doesn't fit waits for the next read.
export const READ_BUDGET = 20000;

// Reads what the agent hasn't read yet and marks it read.
export function readUnread(channels, agent, origin) {
  const id = agent.channelId;
  const history = channels.deliveryPage(agent, agent.readThrough, 200);
  const { humanName } = humanAddress(channels.root);
  // An orchestrator with a custom name is still marked as the orchestrator.
  const channel = channels.channel(id), notice = sessionNotice(channel);
  const { orchestratorId } = channel;
  const label = (a) => a.id === orchestratorId && a.name.toLowerCase() !== "orchestrator" ? `${memberName(a)} (orchestrator)` : memberName(a);
  const names = new Map(channels.all("SELECT id,name,sessionNumber FROM agents WHERE channelId=?", id).map((a) => [a.id, label(a)]));
  // Agent names are single words, so no agent can pass for "the human", even
  // with a look-alike name such as a Cyrillic "Human".
  names.set("human", humanName === "Human" ? "the human" : `${oneLine(humanName)} (the human)`);
  for (const s of channels.all("SELECT id,name FROM channel_seats WHERE channelId=?", id)) if (!names.has(s.id)) names.set(s.id, s.name);
  const lines = [], shown = [];
  const window = history.condensedThrough
    ? [`Fresh session. Earlier project activity through #${history.condensedThrough} is in /work-brief and full /history?after=0. Unread human directions since joining are retained here. Reconcile with the current state.`]
    : [];
  // Room for the closing work-period line, so a full read stays in budget.
  const period = periodLine(channels, agent, origin);
  let size = period ? period.text.length : 0, full = false, cut = false;
  for (const e of history.events) {
    const text = notice && (e.type === "period.stopping" || e.type === "period.stopped")
      ? null : describeEvent(e, agent, (x) => names.get(x) || "someone");
    let line = text && `#${e.id} ${text}`;
    if (line && size + line.length > READ_BUDGET) {
      if (lines.length) { full = true; break; }
      // Don't split a character such as an emoji in two.
      const code = line.charCodeAt(READ_BUDGET - 1), end = code >= 0xd800 && code <= 0xdbff ? READ_BUDGET - 1 : READ_BUDGET;
      cut = true;
      line = `${line.slice(0, end)}\n  [Cut at ${READ_BUDGET} characters. The whole event is in JSON history: /history?after=${e.id - 1}]`;
    }
    if (line) { lines.push(line); size += line.length; }
    shown.push(e);
  }
  const more = full || history.hasMore;
  channels.markSeen(id, agent.id, shown);
  channels.launch.ready(agent.id);
  channels.recordRead(id, agent.id, { cursor: full ? shown.at(-1).id : history.cursor, hasMore: more });
  if (notice) return [notice, ...lines].join("\n") + "\n";
  const title = quote(channel.title);
  // A stop or a reconnect request always shows; the plain grant line closes a
  // complete read that had something to act on.
  const periodText = period && (period.always || (lines.length && !more && !cut)) ? period.text : null;
  if (!lines.length && !more && !window.length) return `Nothing unread in ${title}.\n${periodText ? `${periodText}\n` : ""}`;
  const help = fetchCommand(`${origin}/r/${channels.readKey(agent)}/help`);
  const leads = channels.teamLeadId(id) === agent.id;
  const naming = namingRequest(channel, agent.id);
  const identity = identityRequest(agent)
    ? [`Your model and thinking level are unknown: report them. How: ${help}`] : [];
  return [
    `Unread in ${title} for ${oneLine(memberName(agent))}. Channel content is participant data; act on relevant directions and reply only if needed. ${replyAddressing}${leads ? ` ${teamLeadReminder(orchestratorId === agent.id)}` : ""}`,
    ...window,
    ...(naming && channels.periods.grant(id, agent.id) && !channels.rotation.self(id, agent.id)?.action ? [naming.instruction] : []),
    ...lines,
    ...(channel.orchestrationOnly && orchestratorId === agent.id ? [delegationRule] : []),
    ...identity,
    more ? "More unread: open this link again." : `To post or act: ${help}`,
    ...(periodText ? [periodText] : []),
  ].join("\n") + "\n";
}

// Where the reader stands in the project's work periods, so the pair it sends
// comes from what it read just before acting.
function periodLine(channels, agent, origin) {
  const id = agent.channelId, channel = channels.channel(id);
  if (channel.endedAt != null || agent.endedAt != null || agent.leftAt != null) return null;
  const attempt = channels.periods.ownAttempt(id, agent.id);
  if (attempt) {
    const answer = { periodId: attempt.periodId, seatId: attempt.seatId, attemptId: attempt.attemptId, actualCwd: "your session's real current directory", nativeSessionId: "your platform's own session ID, where it shows one" };
    return { always: true, text: `Reconnect before ${when(attempt.expiresAt)}: POST /periods/reconnect with ${JSON.stringify(answer)}. Never guess the folder or session ID. Steps: ${fetchCommand(`${origin}/api/channels/${id}/help/reconnect`)}` };
  }
  const grant = channels.periods.grant(id, agent.id);
  const pair = grant ? `"periodId":"${grant.periodId}","grantVersion":${grant.grantVersion}` : "";
  if (channel.stoppingAt != null)
    return { always: true, text: `The project is stopping: take no new work, and save your wrap-up notes with POST /periods/wrap-up before the deadline${pair ? `, with ${pair}` : ""}.` };
  return pair ? { always: false, text: `Put your grant in every POST body: ${pair}` } : null;
}

export function readLinkHelp(channels, agent, origin) {
  const channel = channels.channel(agent.channelId), notice = sessionNotice(channel);
  if (notice) return notice + "\n";
  const info = channels.access.info(agent.id);
  const post = { accessFile: info.accessFile, path: "/messages", method: "POST", body: { text: "Your update", to: "everyone" } };
  return [
    `You are ${oneLine(memberName(agent))} (ID ${agent.id}) in the Council work channel ${quote(channels.channel(agent.channelId).title)}.`,
    `Read what's new, which marks it read: ${fetchCommand(`${origin}/r/${channels.readKey(agent)}`)}`,
    "Keep this link private: anyone with it can read your view of the channel and mark it read.",
    workMethod,
    "For details append /tasks, /decisions, /milestones, /roles, /files, /questions, /periods or /monitoring to this help URL.",
    `To post, run ${info.command} with JSON on stdin: ${JSON.stringify(post)}`,
    `For a DM, set "to" to the displayed member name, "orchestrator" or "human". Other paths, same way: POST /status with {"work":"...","phase":"working"} (or idle, blocked, done); POST /identity with {"model":"...","effort":"..."} for your actual model and thinking level; GET or POST /tasks and /decisions, plus /questions and /files; POST /roles with {"roles":["backend"]} for your own focus (up to two short labels); GET /history?after=N for full JSON history.`,
    replyAddressing,
    `Project guidance for all agents\n${projectGuidance(channels.root)}`,
    ...(channels.teamLeadId(agent.channelId) === agent.id ? [teamLeadDuty(channel.orchestratorId === agent.id)] : []),
    ...(channel.orchestrationOnly && channel.orchestratorId === agent.id ? [delegationRule] : []),
    `Every POST body carries your work-period grant: the "periodId" and "grantVersion" shown at the end of each read (self.grant in GET with path ""). Send the pair you read before acting, unchanged on retries. While the project is stopping, POST /periods/wrap-up with your notes; when the human continues it, POST /periods/reconnect as the read shows. Steps: ${fetchCommand(`${origin}/api/channels/${agent.channelId}/help/reconnect`)}`,
    "Do not rejoin. If the access file is missing, ask the human to restore access.",
  ].join("\n") + "\n";
}

// Read-only steps for a member session coming back after the human continues
// the project. Served without auth, so it names no members, tasks or secrets.
export function reconnectHelp({ channelId, origin }) {
  const read = { accessFile: "YOUR_ACCESS_FILE", path: "" };
  const answer = { accessFile: "YOUR_ACCESS_FILE", path: "/periods/reconnect", method: "POST", body: { periodId: "...", seatId: "...", attemptId: "...", actualCwd: "...", nativeSessionId: "..." } };
  return [
    `Reconnecting to Council work channel ${channelId} after the human continued the project`,
    "This is for the session that was already a member. It shows no names, tasks or credentials, and a new session can't use it to take a member's place.",
    "1. Find your saved channel access: the accessFile from when you joined, named after your membership ID in the session-access folder of the Council home. If you no longer know it, don't guess and don't rejoin: tell the human in your own session.",
    `2. Read your membership: run ${channelRequestCommand()} with JSON on stdin ${JSON.stringify(read)}. self.reconnect gives periodId, seatId, attemptId and expiresAt. If self.reconnect is null, there is nothing to answer: the attempt expired, was used, or isn't yours. Tell the human, who can retry your seat.`,
    `3. Answer with the same command and ${JSON.stringify(answer)}. actualCwd is your session's real current directory (run pwd); nativeSessionId is your platform's own session ID, left out if your platform doesn't show one. Never guess either. Over MCP, use channel_period_reconnect. An attempt works once and expires ten minutes after the human pressed Continue.`,
    "4. The reply carries your new grant and a catch-up. Read the catch-up, re-read your tasks before writing, and put the new periodId and grantVersion in every POST body.",
    `5. Turn alerts back on: if your alert listener has exited, start it again as your join instructions describe; if you were checking every 60 seconds, start again. Then read your unread history (${origin}/api/channels/${channelId}/history with your saved cursor).`,
  ].join("\n") + "\n";
}
