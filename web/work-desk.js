import { bot } from "./work-home.js";
import { primaryRolesButton } from "./work-roles.js";
import { workReview } from "./work-review.js";
import { workMethodUI } from "./work-method.js";
import { rotationPanel, showHandoffs, seatRotation, parked } from "./work-rotation.js";
import { runLine, startable } from "./channel-setup.js";
import { awaitsReview } from "./channel-attention.js";
import { assigneeLabel, taskStatusLabels } from "./channel-tasks.js";

const $ = (id) => document.getElementById(id);
const closed = (task) => ["completed", "cancelled"].includes(task.status);
const order = ["active","blocked","handoff","ready","waiting","stale","failed","completed","cancelled"];
const labels = { active: "In progress", ready: "Ready", waiting: "Waiting", handoff: "Handoff", stale: "Outdated", blocked: "Blocked", completed: "Done", failed: "Failed", cancelled: "Cancelled" };
const taskState = (t) => t.readiness?.state || t.status;
const blocked = (t) => ["failed","stale","blocked"].includes(taskState(t));
const tabs = { now: "Overview", plan: "Plan", checks: "Checks", handoff: "Handoff", insights: "Insights", full: "Back to channel" };
const phase = (c) => c.archived ? "Archived" : c.endedAt ? "Ended" : c.stoppedAt ? "Stopped" : c.stoppingAt ? "Stopping" : c.pausedAt ? "Paused" : "Open";

export function createWorkDesk({ api, node, toast, getState, refresh, setupUI, tasksUI, showView, seeAll, direct, showTerminal }) {
  const host = $("collaboration");
  const bar = node("div", undefined, "work-bar");
  bar.innerHTML = `<div id="wd-project" class="work-line"><div class="wd-heading">
  <div class="work-label"><span id="wd-phase"></span><span id="wd-path"></span></div><h1 id="wd-title"></h1></div><div id="wd-controls"></div></div>
  <nav id="wd-nav" aria-label="Project views"></nav>`;
  host.prepend(bar);
  const deck = node("div", undefined, "work-deck");
  deck.innerHTML = `<section id="wd-main" aria-label="Project details"></section><aside id="wd-chat" aria-label="Messages">
  <div id="wd-chat-head" class="work-line"><h2>Messages</h2><select aria-label="Show messages" id="wd-filter"><option value="mine">My DMs & broadcasts</option><option value="all">All messages</option><option value="events">All activity</option></select></div>
  <button class="work-link" id="wd-earlier" hidden>Open full history</button>
  <div id="wd-empty" class="work-note">New messages will appear here.</div></aside>`;
  host.append(deck);
  const panel = $("wd-main"), chat = $("wd-chat"), feed = $("channel-messages"), composer = $("channel-composer"), error = $("channel-error");
  const original = feed.parentElement;
  let tab = "now", key = "", headerKey = "", ticket = null, filter = "open", first = true;
  const selection = new Set();
  let starting = null, lastPhase = "";
  const button = (text, fn, cls = "") => {
    const b = node("button", text, cls);
    b.type = "button";
    b.onclick = fn;
    return b;
  };
  const action = (text, fn) => button(text, fn, "primary");
  const line = (...children) => {
    const row = node("div", undefined, "work-line");
    row.append(...children.filter(Boolean));
    return row;
  };
  const heading = (title, ...rest) => {
    const row = line(node("h2", title), ...rest);
    row.classList.add("wd-section");
    return row;
  };
  const note = (text) => node("p", text, "work-note");
  const click = (id) => () => $(id).click();
  const link = (text, handler) => button(text, handler, "work-link");
  const name = (id) => id === "human" ? "You" : getState().agents.find((a) => a.id === id)?.name || "Unassigned";
  const openTool = (view) => {
    choose("full");
    showView(view);
  };
  function askLead(label, suggestion) {
    const state = getState(), c = state.channel, lead = c.orchestratorId;
    if (!lead || phase(c) !== "Open" || !state.seats.some((s) => s.agentId === lead)) return null;
    const draft = button(label, () => {
      if (getState()?.channel.orchestratorId !== lead) return toast("The lead changed. Refresh first.");
      direct(lead, suggestion);
    }, "work-link wd-ask");
    draft.title = "Draft a direct message for you to review before sending";
    return draft;
  }
  const review = workReview({ api, node, button, heading, action, getState, refresh, openTool, toast, askLead, answer });
  const methodUI = workMethodUI({ api, refresh, review, node, button, line, note, link, choose, askLead, batch });

  function choose(next) {
    if (!getState()) return;
    tab = next;
    key = "";
    headerKey = "";
    review.reset();
    const full = tab === "full";
    host.classList.toggle("on-desk", !full);
    deck.hidden = full;
    if (full && chat.contains(feed)) {
      original.insertBefore(error, $("channel-human-questions"));
      original.insertBefore(feed, $("channel-human-questions"));
      original.append(composer);
      void seeAll();
    } else if (!full && !chat.contains(feed)) {
      chat.append(feed, error, composer);
      showView("activity");
    }
    for (const b of $("wd-nav").children) b.setAttribute("aria-pressed", String(b.value === next));
    panel.scrollTop = 0;
    deck.scrollTop = 0;
    if (["checks", "handoff", "insights"].includes(tab)) void review.render(tab, panel);
    render();
    feed.scrollTop = feed.scrollHeight;
  }

  function controls(state) {
    const { channel: c } = state;
    const pendingName = !!c.titleRequestId && !c.endedAt;
    const next = JSON.stringify([c.title, pendingName, phase(c), c.projectPath, c.currentPeriodId, state.terminalAvailability, tab, $("channel-show-terminal").hidden, $("channel-invite").disabled, $("channel-period-continue").hidden, $("channel-stop").hidden]);
    if (next === headerKey) return;
    headerKey = next;
    $("wd-title").textContent = c.title;
    $("wd-title").title = pendingName ? "The orchestrator will name this channel from the brief. You can rename it at any time." : c.title;
    $("wd-phase").textContent = phase(c) + (pendingName ? " · Temporary name" : "");
    $("wd-path").textContent = c.projectPath || "Work channel";
    $("wd-path").title = c.projectPath || "";
    const buttons = $("wd-controls");
    buttons.replaceChildren();
    const jump = button("Messages ↓", () => {
      chat.scrollIntoView({ block: "start" });
      feed.scrollTop = feed.scrollHeight;
    }, "work-link");
    jump.id = "wd-jump";
    buttons.append(jump);
    if (!$("channel-show-terminal").hidden) buttons.append(button("Terminals", () => { openTool("activity"); $("channel-show-terminal").click(); }));
    if (!$("channel-invite").hidden && !$("channel-invite").disabled) buttons.append(button("Invite", click("channel-invite")));
    if (!$("channel-stop").hidden) {
      buttons.append(button(c.pausedAt ? "Resume" : "Pause", click("channel-pause")), button("Stop for now", click("channel-stop")));
    }
    if (!$("channel-period-continue").hidden) buttons.append(action("Continue…", click("channel-period-continue")));
    if (c.endedAt && !c.archived) buttons.append(button("Continue in new channel", click("channel-continue")));
  }

  function answer(q, id, reload) {
    const fields = [];
    if (q.options.length) fields.push(["optionKey","Choose an option", q.answer?.optionKey || "", { optional: true, choices: [["","Write your own answer"], ...q.options.map((o) => [o.key, `${o.key} · ${o.text}`])] }]);
    fields.push(["text", q.options.length ? "Answer or extra context" : "Answer", q.answer?.text || "", { optional: !!q.options.length, rows: 4, max: 8000 }]);
    if (q.requiresHuman && q.blocksTaskIds.length) fields.push(["permission", "Permission for " + q.blocksTaskIds.join(", "), "",
      { choices: [["", "Choose what happens next"], ["hold", "Keep work on hold"], ["allow", "Allow work to proceed"]] }]);
    review.edit(q.title, q.prompt, fields, "Send answer", async (data) => {
      await api(`/channels/${id}/questions/${q.id}`, { action: "answer", version: q.version, text: data.text, optionKey: data.optionKey || null, allowWork: data.permission === "allow" });
      await refresh();
      reload?.();
    });
  }

  function batch(state, suggested = null) {
    const ids = suggested?.covers ?? [...selection];
    const selected = state.tasks.filter((t) => ids.includes(t.id));
    const milestone = selected[0]?.milestoneId;
    const milestoneId = milestone && selected.every(t => t.milestoneId === milestone) &&
      state.milestones.some(m => m.id === milestone && ["active","planned"].includes(m.status)) ? milestone : null;
    const owners = new Set(selected.map((t) => t.assigneeId));
    for (const seat of state.seats) if (seat.agentId && selected.some((t) => t.assigneeSeatId === seat.id)) owners.add(seat.agentId);
    const roster = state.agents.filter((a) => !a.leftAt && state.seats.some((s) => s.agentId === a.id) && !(state.channel.orchestrationOnly && state.channel.orchestratorId === a.id));
    const choices = [["", "Leave unassigned"], ["human", "Me"], ...roster.map((a) => [a.id, assigneeLabel(a, owners.has(a.id) ? " (also built this)" : "")])];
    review.edit("Check changes together", `Check ${ids.join(", ")} in one pass. Choose an independent reviewer when possible.`, [
      ["kind", "Check", "verify", { choices: [["verify", "Verify the integrated result"], ["review", "Review the changes"]] }],
      ["title", "Title", suggested ? ("Verify " + (state.memory.method.target || selected[0].title)).slice(0,200) : "", { max: 200, hint: "Check the complete sign-in flow" }],
      ["assigneeId", "Owner", suggested?.candidate?.memberId ?? roster.find((a) => !owners.has(a.id))?.id, { choices, optional: true }],
      ["description", "What would prove this works?", suggested ? state.memory.method.integrated : "", { rows: 3, max: 8000 }],
    ], "Create check", async (values) => {
      await api(`/channels/${state.channel.id}/plan`, { tasks: [{ ...values, assigneeId: values.assigneeId || null, covers: ids, milestoneId }],
        ...(suggested ? { expectedCoverage: selected.map(t => ({ id: t.id, version: t.version })) } : {}) });
      selection.clear();
      filter = "open";
      await refresh();
    });
  }

  function taskRow(t, select = false) {
    const state = getState(), c = state.channel;
    const card = node("article", undefined, "wd-task");
    const status = taskState(t);
    const title = node("strong", t.title);
    const held = t.readiness?.approvals?.length;
    const flag = node("span", held ? "On hold" : labels[status] || taskStatusLabels[t.status], `wd-state is-${status}`);
    const top = line(title, flag);
    if (select && !["cancelled"].includes(t.status) && !["review", "verify"].includes(t.kind)) {
      const check = node("input");
      check.type = "checkbox";
      check.setAttribute("aria-label", `Include ${t.id} in group check`);
      check.checked = selection.has(t.id);
      check.onchange = () => {
        if (check.checked) selection.add(t.id);
        else selection.delete(t.id);
        syncSelection();
      };
      top.prepend(check);
    }
    const details = node("details");
    const summary = node("summary", `${t.id}  ·  ${name(t.assigneeId)}${t.kind ? "  ·  " + t.kind : ""}${t.status === "assigned" ? "  ·  Not accepted" : ""}`);
    details.append(summary);
    if (t.description) details.append(node("p", t.description));
    if (t.handoff) details.append(note(`Handoff to ${name(t.handoff.to)} · ${t.handoff.note}`));
    if (t.covers?.length) details.append(note(`Checks ${t.covers.join(", ")}`));
    if (t.evidence) details.append(node("p", `${t.delivery || ""} · ${t.evidence}`));
    if (t.rechecking) details.append(note("Recheck · " + t.rechecking.note), note("Earlier evidence · " + t.rechecking.evidence));
    if (!c.archived && !c.endedAt) details.append(button(closed(t) ? "Reopen…" : "Edit or update…", () => tasksUI.open(t)));
    card.append(top, details);
    const scopes = t.writeScopes || [];
    if (scopes.length) card.append(node("div", `${t.readiness?.holdsScopes ? "Holds" : "Scope"} · ${scopes.join(", ")}`, "wd-code"));
    if (t.dependsOn?.length) card.append(note(`Requires ${t.dependsOn.join(", ")}`));
    if (t.readiness?.reasons?.length) card.append(node("p", t.readiness.reasons.join(" "), "wd-reason"));
    if (held && phase(c) === "Open") {
      card.append(review.hold(t, c.id));
    } else if (blocked(t)) {
      if (t.outcome && closed(t) && phase(c) === "Open")
        card.append(review.recheck(t, c.id));
      const draft = askLead("Draft a follow-up", `Please check ${t.id} against the latest changes. If the issue is still open, identify its owner and the smallest test that would confirm the fix. Reuse relevant evidence before scheduling new runs.`);
      if (draft) card.append(draft);
    }
    if (!closed(t) && t.assigneeId && t.assigneeId !== "human" && !c.endedAt && !c.stoppedAt && !c.stoppingAt &&
        !state.seats.some((s) => s.agentId === t.assigneeId)) {
      const replacement = state.seats.find((s) => s.id === t.assigneeSeatId && !s.retiredAt)?.agentId;
      const rotating = seatRotation(state.rotation, t.assigneeSeatId);
      const issue = node("p", rotating ? "Session rotation in progress. Ownership stays reserved until takeover." :
        `${name(t.assigneeId)} has no current work grant.`, "wd-reason");
      card.append(issue);
      if (!rotating && replacement && !t.handoff && !c.pausedAt && !c.archived && !(c.orchestrationOnly && c.orchestratorId === replacement)) {
        card.append(button(`Offer to ${name(replacement)}’s new session…`, () => {
          const prior = t.blocker ? " Prior blocker · " + t.blocker : "";
          review.edit("Offer work to the returning member", `${name(replacement)} must accept ${t.id} again. This releases any previous ownership and clears its blocker.${prior}`, [
            ["note", "Handoff note", `Resume from the last handoff. Confirm progress before editing.${prior}`, { rows: 3, max: 8000 }],
          ], "Offer task", async ({ note }) => {
            await api(`/channels/${c.id}/tasks/${t.id}`, { version: t.version, action: "assign", assigneeId: replacement, returningSeat: t.assigneeSeatId, note });
            await refresh();
          });
        }));
      }
    }
    return card;
  }
  function syncSelection() {
    const btn = $("wd-batch");
    if (btn) {
      btn.textContent = selection.size ? `Check together (${selection.size})` : "Check together";
      btn.disabled = !selection.size || selection.size > 50;
    }
  }
  function plan(state, readonly) {
    const items = state.tasks;
    const canBatch = !readonly && !state.channel.pausedAt && !state.channel.stoppingAt && !state.channel.stoppedAt;
    const add = canBatch && action("+ Task", () => tasksUI.open());
    panel.append(heading("Work plan", button("Milestones", () => openTool("milestones")), add));
    if (state.memory && state.direction) panel.append(methodUI.plan(state, canBatch));
    const tools = node("div", undefined, "work-switch");
    for (const [id, label] of [["open","Current"], ["all","All"], ["done","Finished"]]) {
      const b = button(label, () => { filter = id; key = ""; render(); });
      b.setAttribute("aria-pressed", String(filter === id));
      tools.append(b);
    }
    const batchButton = button("Check together", () => batch(state));
    batchButton.id = "wd-batch";
    panel.append(line(tools, canBatch && batchButton));
    for (const id of selection) if (!items.some((t) => t.id === id && t.status !== "cancelled")) selection.delete(id);
    syncSelection();
    const visible = items.filter((t) => filter === "all" || (filter === "done" ? closed(t) : !closed(t) || blocked(t)));
    if (canBatch && items.length) panel.append(note("Select related tasks for one review or verification. Expand a task ID for details and actions."));
    if (!visible.length) panel.append(node("p", "No tasks in this view.", "work-highlight"));
    for (const status of order) {
      const group = visible.filter((t) => taskState(t) === status);
      if (!group.length) continue;
      panel.append(node("h3", `${labels[status]} · ${group.length}`, "work-label"));
      for (const t of group) panel.append(taskRow(t, canBatch));
    }
  }

  async function startTeam(id, seats, leadFirst) {
    if (starting) return;
    const requestId = crypto.randomUUID();
    starting = requestId;
    key = "";
    render();
    try {
      const result = await api(`/channels/${id}/seats/start`, { seatIds: seats.map((s) => s.id), requestId, leadFirst });
      if (getState()?.channel.id !== id) return;
      ticket = result;
      const failures = result.results.filter((r) => r.code);
      if (failures.length) toast(failures[0].error);
      else toast(result.results.some((r) => r.mode === "manual") ? "Use Get command for manual sessions." : "Started. Waiting for members to join.");
    } catch (e) {
      toast(e.message);
    } finally {
      if (starting === requestId) {
        starting = null;
        key = "";
        await refresh();
        render();
      }
    }
  }
  function overview(state, readonly) {
    const { channel: c, seats, tasks, agents, questions, decisions, milestones } = state;
    const active = seats.filter((s) => !s.retiredAt).sort((a, b) => Number(b.id === c.leadSeatId) - Number(a.id === c.leadSeatId));
    const joined = active.filter((s) => s.agentId);
    const run = !readonly && !c.stoppedAt && !c.stoppingAt;
    const pending = questions.filter((q) => q.status === "unanswered");
    const flagged = decisions.filter(awaitsReview);
    const milestone = milestones.find((m) => m.status === "active");
    const goal = node("details", undefined, "wd-goal");
    const focus = state.currentPeriod?.focus || milestone?.title || c.purpose || "Project brief";
    goal.append(node("summary", focus));
    if (state.currentPeriod?.focus) goal.append(node("p", "Session focus · " + state.currentPeriod.focus));
    goal.append(node("p", c.purpose || "No brief yet."));
    if (milestone) goal.append(note(`${milestone.id} · ${milestone.title} · ${milestone.outcome}`));
    if (run) goal.append(link("Edit brief", () => review.edit("Edit project brief", "Saving a change alerts the team to reread the goal and constraints.", [
      ["purpose", "Goal and constraints", c.purpose, { rows: 7, max: 12000 }],
    ], "Save brief", async (body) => { await api(`/channels/${c.id}/brief`, body); await refresh(); })));
    panel.append(goal);
    if (state.memory && state.direction && phase(c) === "Open") {
      panel.append(methodUI.overview(state));
      const restore = methodUI.returning(state);
      if (restore) panel.append(restore);
    }
    if (!readonly && pending.length) {
      panel.append(heading("Your input", link(`Q&A (${pending.length})`, () => openTool("questions"))));
      for (const q of pending.slice(0, 3)) {
        const card = node("article", undefined, "work-signal");
        card.append(line(node("strong", q.title), button("Answer", () => answer(q, c.id))), note(`${q.id}${q.requiresHuman ? " · Only you can answer" : ""} · ${q.prompt.slice(0, 190)}`));
        panel.append(card);
      }
    }
    const held = questions.filter(q => q.status === "human_answered" && q.requiresHuman && !q.answer?.allowWork &&
      tasks.some(t => t.readiness?.approvals?.includes(q.id)));
    if (run && held.length) {
      const box = node("details", undefined, "wd-goal");
      box.append(node("summary", "On hold by your decision · " + held.length));
      for (const q of held) box.append(line(note(q.id + " · " + q.title), button("Update answer", () => answer(q, c.id))));
      panel.append(box);
    }
    if (flagged.length) panel.append(button(`${flagged.length} flagged decision${flagged.length === 1 ? "" : "s"} · ${flagged[0].title} →`, () => openTool("decisions"), "work-signal"));
    const saved = state.checkpoint;
    if (saved) {
      const earlier = saved.eventId < state.currentPeriod?.firstEventId;
      const stamp = new Date(saved.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const memo = node("article", undefined, "wd-latest");
      memo.append(line(note(`${earlier ? "Earlier session" : "Latest handoff"} · ${saved.author} · ${stamp}`), link("Read handoff →", () => choose("handoff"))),
        node("p", saved.summary, "wd-summary"));
      panel.append(memo);
    }
    const setup = !$("channel-setup").hidden && run && button("Set up team", click("channel-setup"));
    const edit = !$("channel-edit-team").hidden && run && link("Edit team", click("channel-edit-team"));
    panel.append(heading(`Team${active.length ? " · " + joined.length + "/" + active.length + " joined" : ""}`, edit, setup));
    if (state.rotation && (state.rotation.current || state.rotation.deferred?.length || state.rotation.last || state.rotation.members.length || active.some((s) => ["planned", "terminal"].includes(s.hostKind))))
      panel.append(rotationPanel(state, { node, line, note, button, api, refresh, toast, review }));
    if (!active.length) {
      const empty = node("div", undefined, "work-memo");
      empty.append(node("strong", "Bring in your first agent"), note("Invite sessions from other tools or launch a managed orchestrator here."));
      if (run) empty.append(line(action("Invite sessions", click("channel-invite")), button("Launch orchestrator", click("channel-launch"))));
      panel.append(empty);
    }
    const available = joined.filter(s => !seatRotation(state.rotation, s.id));
    if (run && !c.orchestratorId && !c.pausedAt && available.length && !seatRotation(state.rotation, c.leadSeatId) && !active.some((s) => s.id === c.leadSeatId && s.run?.state === "starting")) {
      const choices = available.map((s) => [s.agentId, `${name(s.agentId)} · ${s.engine}`]);
      panel.append(line(note("No orchestrator is directing this session."), link("Choose orchestrator", () => {
        review.edit("Choose an orchestrator", "The selected member becomes the team lead and takes the orchestrator name. Assignments stay with their current owners.", [
          ["agentId", "Active member", choices[0][0], { choices }],
        ], "Assign lead", async (body) => { await api(`/channels/${c.id}/orchestrator`, body); await refresh(); });
      })));
    }
    const staged = active.filter((s) => !seatRotation(state.rotation, s.id) && startable(s, agents));
    const lead = active.find((s) => s.id === c.leadSeatId);
    if (run && !c.pausedAt && staged.length && lead?.leadKind === "orchestrator") {
      const invite = node("div", undefined, "work-memo");
      const leadFirst = lead === staged[0];
      const label = staged.length === active.length ? "Start team" : `Start ${staged.length} remaining`;
      const start = action(starting ? "Starting…" : label, () => startTeam(c.id, staged, leadFirst));
      start.disabled = !!starting;
      invite.append(node("strong", staged.length === active.length ? "Team staged" : "Ready to start"),
        note(staged.map((s) => `${s.name} · ${s.engine}`).join("  /  ")));
      if (!leadFirst && !lead.agentId) invite.append(note("Waiting for the orchestrator to join first."));
      else invite.append(note("Starting uses your accounts, skips approvals and lets agents edit outside the folder. Codex runs without its sandbox."), start);
      panel.append(invite);
    }
    const absent = node("details", undefined, "wd-absent");
    const absentLabel = node("summary");
    absent.append(absentLabel);
    const returning = new Set(state.operation?.seats?.filter((entry) => entry.outcome && entry.outcome !== "confirmed").map((entry) => entry.seatId));
    const unfinished = new Set(tasks.filter((t) => !closed(t)).flatMap((t) => [t.assigneeSeatId, t.handoff?.toSeatId]));
    let workerIndex = 0;
    active.forEach((s) => {
      const a = agents.find((a) => a.id === s.agentId && !a.leftAt);
      const stale = a && !a.managed && Date.now() - a.lastSeen > 300000;
      const runStatus = runLine(s.run);
      const staged = s.hostKind === "planned";
      const lead = s.id === c.leadSeatId || (a && a.id === c.orchestratorId);
      const rotation = seatRotation(state.rotation, s.id);
      const status = rotation?.state === "held" ? "Handoff held" :
        rotation?.state === "accepting" ? "Reviewing handoff" : ["parked", "inviting"].includes(rotation?.state) ? "Parked" :
        a ? stale ? "No recent check-in" : a.phase : staged ? "Staged" : s.run?.state || "Offline";
      const failed = ticket?.results.find((r) => r.seatId === s.id && r.code);
      const card = node("article", undefined, "wd-agent");
      const info = node("div");
      const controls = node("div", undefined, "wd-agent-actions");
      const label = node("strong", a?.name || s.displayName || s.name);
      const prior = !a && !rotation && agents.filter((m) => m.seatId === s.id && m.sessionNumber > 1)
        .sort((x, y) => y.sessionNumber - x.sessionNumber)[0];
      if (a?.sessionNumber > 1 || prior) {
        const currentName = (a || prior).name;
        const history = link(currentName, () => showHandoffs(c.id, s.id, currentName, { node, line, note, button, api }));
        history.classList.add("wr-name");
        history.title = `View ${currentName}’s handoffs`;
        history.setAttribute("aria-label", history.title);
        history.setAttribute("aria-haspopup", "dialog");
        label.replaceChildren(history);
      }
      const { engine, model, effort } = a || s;
      const identity = [engine, model && model !== "not exposed" && model, effort && effort !== "not exposed" && effort].filter(Boolean).join(" · ");
      const details = note(identity);
      if (lead && s.leadKind !== "directed") {
        if (s.name !== "Orchestrator") details.prepend("Orchestrator · ");
      } else {
        if (run && !rotation && (a || staged)) {
          const edit = primaryRolesButton(node, { id: `wd-edit-roles-${s.id}`, title: `${a?.name || s.name} · ${identity}`, compact: true, roles: s.roles,
            async save(roles) {
              await api(`/channels/${c.id}/seats/${s.id}`, { action: "roles", roles, agentId: s.agentId, version: s.version });
              await refresh();
            },
          });
          details.prepend(edit, " · ");
        } else if (s.roles.length) details.prepend(s.roles.join(", ") + " · ");
        if (lead) details.prepend("Team lead · ");
      }
      info.append(line(label, node("small", status, `wd-state is-${stale ? "waiting" : status}`)), details);
      const current = tasks.filter((t) => a && t.assigneeId === a.id && !closed(t));
      const msg = runStatus?.text || (!a && !s.run && failed?.error) || a?.work || (current.length ? `${current[0].id} · ${current[0].title}` : "");
      if (msg) info.append(node("p", msg, "wd-work"));
      if (s.run?.state === "starting" && s.run.mode === "terminal" && s.cwdOwner === "human")
        info.append(note("Open Terminal to check for a folder trust prompt."));
      if (a && ["error", "queued", "disconnected"].includes(a.notification?.state))
        info.append(node("p", "Direct alert delivery unconfirmed. Check the full channel.", "wd-reason"));
      if (a && run && !parked(rotation)) controls.append(link("Message", () => direct(a.id)));
      if (s.terminal && s.run?.mode === "terminal" && ["starting","joined","unknown"].includes(s.run.state))
        controls.append(link("Terminal", () => { openTool("activity"); showTerminal(s.id); }));
      if (run && rotation?.state !== "held" && runStatus?.action === "command") controls.append(button("Get command", () => setupUI.openCommand(s.id)));
      if (run && rotation?.state !== "held" && runStatus?.action === "renew") controls.append(button("Renew link", async () => {
        try { await setupUI.renew(s.id, s.run.startId); } catch (e) { toast(e.message); }
      }));
      card.append(bot(lead ? 0 : ++workerIndex), info, controls);
      const inactive = joined.length && !a && !lead && s.hostKind === "invited" && !unfinished.has(s.id) && !returning.has(s.id);
      (inactive ? absent : panel).append(card);
    });
    if (absent.childElementCount > 1) {
      absentLabel.textContent = `Offline members without open tasks (${absent.childElementCount - 1})`;
      panel.append(absent);
    }
    if (run && active.length && !joined.length && active.every((s) => s.hostKind === "invited"))
      panel.append(note("No one is here to receive messages yet. Invite a session or set up a team. Earlier assignments keep their owners."));
    const finished = tasks.filter((t) => t.status === "completed" && !blocked(t));
    const total = tasks.filter((t) => t.status !== "cancelled").length;
    panel.append(heading("Delivery", link("View plan →", () => choose("plan"))));
    if (total) {
      const progress = node("progress");
      progress.max = total;
      progress.value = finished.length;
      progress.setAttribute("aria-label", "Tasks completed");
      panel.append(line(progress, note(`${finished.length} of ${total} done`)));
      const focus = tasks.filter((t) => blocked(t) || !closed(t)).sort((a, b) => Number(blocked(b)) - Number(blocked(a)) || order.indexOf(taskState(a)) - order.indexOf(taskState(b)));
      for (const task of (focus.length ? focus : finished.slice(-3).reverse()).slice(0, 5)) panel.append(taskRow(task));
    } else {
      panel.append(line(note(c.orchestratorId ? "Waiting for the first assignment from the lead." : "No tasks yet."), run && link("Add task", () => tasksUI.open())));
    }
    const tools = node("div", undefined, "wd-tools");
    for (const [view, title] of [["questions","Q&A"],["milestones","Milestones"],["decisions","Decisions"],["files","Files"]]) tools.append(button(title, () => openTool(view)));
    panel.append(tools);
  }

  function render() {
    const state = getState();
    if (!state) return;
    const prompt = document.querySelector(".wr-invite[open]");
    const rotation = state.rotation?.current;
    if (prompt && (rotation?.state !== "inviting" || rotation.id !== prompt.dataset.rotationId ||
        state.channel.pausedAt || (prompt.dataset.expires && Number(prompt.dataset.expires) !== rotation.expiresAt))) prompt.close();
    const before = lastPhase;
    lastPhase = phase(state.channel);
    if (first) {
      first = false;
      // The channel's home is Activity: the stream and the composer, front and center.
      choose("full");
      if (ticket?.invite) $("channel-invite").click();
      return;
    }
    if (before !== lastPhase && tab !== "full") {
      if (lastPhase === "Stopped") return choose("handoff");
      // After Continue the Human watches the team come back: the channel's Activity.
      if (before === "Stopped" && lastPhase === "Open") return openTool("activity");
      if (["checks", "handoff", "insights"].includes(tab)) void review.render(tab, panel);
    }
    controls(state);
    if (!["now", "plan"].includes(tab)) return;
    const c = state.channel;
    const ageMinute = tab === "now" && panel.querySelector(".wr-settings[open]") ? Math.floor(Date.now() / 60000) : null;
    const next = JSON.stringify([tab, phase(c), state.memory?.method.eventId, state.direction, ageMinute, tab === "now" && state.rotation, rotation?.expiresAt > Date.now(),
      state.rotation?.nextAt > Date.now(), state.checkpoint?.eventId, state.operation?.seats?.map((s) => [s.seatId, s.outcome]), c.purpose, c.orchestratorId, c.leadSeatId, c.orchestrationOnly, state.currentPeriod?.focus, state.seats.map((s) => [s.id,s.agentId,s.retiredAt,s.name,s.roles,s.run,s.version]), state.agents.map((a) => [a.id,a.work,a.phase,a.name,a.leftAt,a.model,a.engine,a.effort,a.notification?.state,Date.now() - a.lastSeen > 300000]), state.tasks.map((t) => [t.id, t.version, taskState(t), t.readiness?.reasons]), ...[state.questions,state.milestones,state.decisions].map((list) => list.map((item) => [item.id,item.version]))]);
    if (key === next) return;
    key = next;
    const scroll = panel.scrollTop;
    const expanded = new Set([...panel.querySelectorAll("details[open] > summary")].map((s) => s.dataset.key || s.textContent));
    panel.replaceChildren();
    const readonly = c.endedAt || c.archived;
    if (tab === "plan") plan(state, readonly);
    else overview(state, readonly);
    for (const summary of panel.querySelectorAll("details summary")) if (expanded.has(summary.dataset.key || summary.textContent)) summary.parentElement.open = true;
    panel.scrollTop = scroll;
  }
  for (const [id, label] of Object.entries(tabs)) {
    const b = button(label, () => choose(id));
    b.value = id;
    $("wd-nav").append(b);
  }
  $("wd-earlier").onclick = () => openTool("activity");
  function messages(earlier) {
    if (earlier != null) $("wd-earlier").hidden = !earlier;
    const mode = $("wd-filter").value;
    chat.dataset.filter = mode;
    $("wd-empty").hidden = !!feed.querySelector(mode === "mine" ? ".channel-message:not(.wd-private), .wr-divider" : mode === "all" ? ".channel-message, .wr-divider" : "*");
  }
  $("wd-filter").onchange = () => { messages(); feed.scrollTop = feed.scrollHeight; };
  return {
    render, messages, openTool, changed: review.changed,
    rotation() {
      choose("now");
      const details = panel.querySelector(".wr-settings");
      if (!details) return toast("No members are available for rotation.");
      details.open = true;
      details.querySelector("summary").focus({ preventScroll: true });
      details.parentElement.scrollIntoView({ block: "nearest" });
    },
    handoff: (channelId, p) => showHandoffs(channelId, p.seatId, p.name, { node, line, note, button, api }, p.rotationId),
    active: () => tab !== "full",
    show: (view) => choose(view),
    reset(result) {
      ticket = result;
      starting = null;
      lastPhase = "";
      first = true;
      selection.clear();
      filter = "open";
      tab = "full";
      headerKey = key = "";
      review.reset();
      panel.replaceChildren();
      $("wd-title").textContent = "Loading…";
      for (const id of ["wd-controls","wd-phase","wd-path"]) $(id).replaceChildren();
      $("wd-filter").value = "mine";
      messages(false);
      host.classList.remove("on-desk");
      deck.hidden = true;
      if (chat.contains(feed)) {
        original.insertBefore(error, $("channel-human-questions"));
        original.insertBefore(feed, $("channel-human-questions"));
        original.append(composer);
      }
    },
  };
}
