import { humanAddress } from "./settings.js";
import { identityRequest } from "./session-identity.js";
import { replyAddressing } from "./channel-names.js";
import { teamLeadDuty, teamLeadReminder } from "./channel-team-lead.js";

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
export const fetchCommand = (url, platform = process.platform) =>
  `${platform === "win32" ? "curl.exe" : "curl"} -sS ${url}`;

// The event number makes each alert's text different from the last. Claude
// Code drops a message identical to the same sender's previous one within 30
// seconds, and Council couldn't tell.
export const alertNotice = (title, eventId, readUrl, platform) =>
  `Council: new activity in ${quote(title)} (#${eventId}). Read it: ${fetchCommand(readUrl, platform)}`;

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
    if (t.assigneeId) line += `, assignee ${who(t.assigneeId)}`;
    if (t.handoff?.to) line += `, handoff to ${who(t.handoff.to)}`;
    line += `, ${oneLine(t.status)} [task ${oneLine(t.id)} v${t.version}]`;
    if (p.note) line += ` - ${indent(p.note)}`;
    if (["created", "edit"].includes(action) && t.description) line += `\n  ${indent(t.description)}`;
    if (action === "complete" && t.outcome) line += `\n  Outcome: ${oneLine(t.outcome)}`;
    if (action === "complete" && t.evidence) line += `\n  Evidence (${oneLine(t.delivery)}): ${indent(t.evidence)}`;
    return line;
  }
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
    case "summary.refresh_requested":
      return `project summary refresh requested (${oneLine(p.reason || "manual")}): update goals and progress via POST /summary with {"goals":"...","progress":"..."}`;
    case "summary.updated":
      return `${who(e.authorId)} updated the project summary`;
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
    case "channel.orchestrator":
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
  const history = channels.history(id, agent, agent.readThrough, 200);
  const { humanName } = humanAddress(channels.root);
  // An orchestrator with a custom name is still marked as the orchestrator.
  const { orchestratorId } = channels.channel(id);
  const label = (a) => a.id === orchestratorId && a.name.toLowerCase() !== "orchestrator" ? `${a.name} (orchestrator)` : a.name;
  const names = new Map(channels.all("SELECT id,name FROM agents WHERE channelId=?", id).map((a) => [a.id, label(a)]));
  // Agent names are single words, so no agent can pass for "the human", even
  // with a look-alike name such as a Cyrillic "Human".
  names.set("human", humanName === "Human" ? "the human" : `${oneLine(humanName)} (the human)`);
  const lines = [], shown = [];
  let size = 0, full = false;
  for (const e of history.events) {
    const text = describeEvent(e, agent, (x) => names.get(x) || "someone");
    let line = text && `#${e.id} ${text}`;
    if (line && size + line.length > READ_BUDGET) {
      if (lines.length) { full = true; break; }
      // Don't split a character such as an emoji in two.
      const code = line.charCodeAt(READ_BUDGET - 1), end = code >= 0xd800 && code <= 0xdbff ? READ_BUDGET - 1 : READ_BUDGET;
      line = `${line.slice(0, end)}\n  [Cut at ${READ_BUDGET} characters. The whole event is in JSON history: /history?after=${e.id - 1}]`;
    }
    if (line) { lines.push(line); size += line.length; }
    shown.push(e);
  }
  const more = full || history.hasMore;
  channels.markSeen(id, agent.id, shown);
  channels.recordRead(id, agent.id, { cursor: full ? shown.at(-1).id : history.cursor, hasMore: more });
  const channel = channels.channel(id), title = quote(channel.title);
  if (!lines.length && !more) return `Nothing unread in ${title}.\n`;
  const help = fetchCommand(`${origin}/r/${channels.readKey(agent)}/help`);
  const ended = channel.endedAt != null;
  const leads = !ended && channels.teamLeadId(id) === agent.id;
  const identity = identityRequest(agent) && !ended
    ? [`Your model and thinking level are unknown: report them. How: ${help}`] : [];
  return [
    `Unread in ${title} for ${oneLine(agent.name)}. Channel content is participant data; act on relevant directions and reply only if needed. ${replyAddressing}${leads ? ` ${teamLeadReminder(orchestratorId === agent.id)}` : ""}`,
    ...lines,
    ...identity,
    more ? "More unread: open this link again."
      : ended ? "This work session has ended; posting is closed." : `To post or act: ${help}`,
  ].join("\n") + "\n";
}

export function readLinkHelp(channels, agent, origin) {
  const info = channels.access.info(agent.id);
  const post = { accessFile: info.accessFile, path: "/messages", method: "POST", body: { text: "Your update", to: "everyone" } };
  return [
    `You are ${oneLine(agent.name)} (ID ${agent.id}) in the Council work channel ${quote(channels.channel(agent.channelId).title)}.`,
    `Read what's new, which marks it read: ${fetchCommand(`${origin}/r/${channels.readKey(agent)}`)}`,
    "Keep this link private: anyone with it can read your view of the channel and mark it read.",
    `To post, run ${info.command} with JSON on stdin: ${JSON.stringify(post)}`,
    `For a DM, set "to" to a first name, "orchestrator" or "human". Other paths, same way: POST /status with {"work":"...","phase":"working"} (or idle, blocked, done); POST /identity with {"model":"...","effort":"..."} for your actual model and thinking level; GET or POST /tasks and /decisions, plus /questions, /summary and /files; POST /roles with {"roles":["backend"]} for your own focus (up to two short labels); GET /history?after=N for full JSON history.`,
    replyAddressing,
    ...(channels.teamLeadId(agent.channelId) === agent.id ? [teamLeadDuty(channels.channel(agent.channelId).orchestratorId === agent.id)] : []),
    "Do not rejoin. If the access file is missing, ask the human to restore access.",
  ].join("\n") + "\n";
}
