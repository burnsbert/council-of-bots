import { showHandoffs } from "./work-rotation.js";

const duration = (ms) => ms < 60000 ? "<1 min" : ms < 3600000 ? `${Math.floor(ms / 60000)} min` : `${Math.floor(ms / 3600000)}h ${Math.floor(ms / 60000) % 60}m`;
const stamp = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function workReview({ api, node, button, action, heading, getState, toast, openTool, refresh, askLead, answer }) {
  const dialog = node("dialog", undefined, "channel-dialog work-modal");
  document.body.append(dialog);
  let epoch = 0, watching = null;
  const note = (text) => node("p", text, "work-note");
  const line = (...children) => {
    const row = node("div", undefined, "work-line");
    row.append(...children);
    return row;
  };

  function edit(title, intro, fields, save, handle) {
    const form = node("form");
    const titleNode = node("h2", title);
    titleNode.id = "work-editor-title";
    dialog.setAttribute("aria-labelledby", titleNode.id);
    form.append(titleNode, note(intro));
    for (const [name, label, value, options] of fields) {
      const tag = options?.choices ? "select" : options?.rows ? "textarea" : "input";
      const control = node(tag);
      const text = node("label", label);
      if (options?.choices) {
        for (const [v, l] of options.choices) control.append(new Option(l, v));
      } else {
        control.maxLength = options?.max || 1000;
        if (options?.rows) control.rows = options.rows;
        control.placeholder = options?.hint || "";
      }
      control.required = !options?.optional;
      control.value = value || "";
      control.name = name;
      text.append(control);
      form.append(text);
    }
    const cancel = button("Cancel", () => dialog.close());
    const submit = node("button", save, "primary");
    submit.type = "submit";
    const error = node("p");
    error.setAttribute("role", "alert");
    error.hidden = true;
    form.append(error, line(cancel, submit));
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await handle(Object.fromEntries(new FormData(form)));
        if (dialog.firstChild === form) dialog.close();
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
      } finally { submit.disabled = false; }
    };
    dialog.replaceChildren(form);
    dialog.showModal();
    return form;
  }

  function handoff(target, data, id, reload) {
    const saved = data.checkpoint;
    const channel = getState().channel;
    const { rules, method, requiredReading } = data.memory;
    const fullNote = saved && [saved.summary, saved.next, saved.risks].some(value => value && !data.text.includes(value))
      ? ["Full handoff #" + saved.eventId + (saved.current ? "" : " · earlier context"), saved.summary,
        "Suggested next · " + saved.next, saved.risks && "Risks · " + saved.risks] : [];
    const portable = [data.text, ...fullNote, "Working method · " + method.label,
      method.target, method.approach, "Fast check · " + method.quick, "Integrated check · " + method.integrated,
      method.budgetMinutes && "Shared check minutes per session · " + method.budgetMinutes,
      method.lessons && "Lessons · " + method.lessons, ...rules.map(r => "Human rule · " + r.title + " — " + r.text),
      requiredReading].filter(Boolean).join("\n");
    const copy = action("Copy brief", async () => {
      try {
        await navigator.clipboard.writeText(portable);
        toast("Shared brief copied. It excludes direct messages.");
      } catch { toast("Select the brief below to copy it manually."); }
    });
    const actions = line(copy);
    const ask = askLead("Draft handoff request", "Please update the shared handoff with the current branch and changes, evidence, remaining risks, any running checks and the first action for a fresh session. Leave private messages and credentials out.");
    if (ask) actions.prepend(ask);
    if (!channel.archived && ["working", "paused"].includes(data.state)) {
      actions.prepend(button(saved ? "Update handoff" : "Write handoff", () =>
        edit("Shared handoff", "Everyone in this channel can read this. Include branch and evidence. Leave out private messages, credentials and terminal output.", [
          ["summary", "Where things stand", saved?.summary, { rows: 4 }],
          ["next", "First action on return", saved?.next, { rows: 3, max: 800 }],
          ["risks", "Open risks or running jobs (optional)", saved?.risks, { rows: 2, max: 600, optional: true }],
        ], "Save handoff", async (values) => {
          await api(`/channels/${id}/checkpoint`, { ...values, after: saved?.eventId || 0 });
          reload();
        })));
    }
    target.append(heading("Next step", actions), node("p", data.next, "work-highlight"));
    if (rules.length || method.lessons || requiredReading) {
      const memory = node("section", undefined, "work-memo");
      memory.append(node("strong", "Keep in mind"));
      if (method.lessons) memory.append(node("p", method.lessons));
      for (const rule of rules) memory.append(node("p", rule.title + " · " + rule.text));
      if (requiredReading) memory.append(button("Read all human rules →", () => openTool("decisions")));
      target.append(memory);
    }
    if (saved) {
      const memo = node("section", undefined, "work-memo");
      memo.append(node("strong", `${saved.author} · ${stamp(saved.at)}`), node("p", saved.summary), node("b", "Next"), node("p", saved.next));
      if (saved.risks) memo.append(node("b", "Open risks"), node("p", saved.risks));
      target.append(memo);
    }
    const brief = node("pre", portable, "work-brief");
    target.append(heading("Fresh session brief", button("Work history", () => document.getElementById("channel-work-history").click())),
      note(`${portable.length.toLocaleString()} characters · through event #${data.throughEventId}${data.truncated ? " · condensed" : ""}. Agents can request their own version with channel_work_brief.`), brief);
  }

  // Load only the cited event. A historical failure must still show the
  // original evidence after the task has been reopened or renamed.
  function record(eventId) {
    const control = button(`#${eventId}`, async () => {
      const id = getState().channel.id, generation = epoch;
      control.disabled = true;
      try {
        const page = await api(`/channels/${id}/history?after=${eventId - 1}&throughEventId=${eventId}`);
        if (generation !== epoch || getState()?.channel.id !== id || dialog.open) return;
        const event = page.events.find((e) => e.id === eventId && !e.recipientId);
        if (!event) throw new Error("This record is unavailable.");
        const p = event.payload, t = p.task, q = p.question, m = p.milestone;
        const subject = t || q || m;
        const actor = event.authorId === "human" ? "You" : getState().agents.find((a) => a.id === event.authorId)?.name;
        const title = node("h2", subject ? `${subject.id} · ${subject.title}` : p.name || (p.runId ? `Check #${p.runId}` : "Session record"));
        title.id = "work-record-title";
        dialog.setAttribute("aria-labelledby", title.id);
        const article = node("article", undefined, "wd-record");
        article.append(title, note([`#${event.id}`, stamp(event.createdAt), actor, event.type].filter(Boolean).join(" · ")));
        const fields = [
          ["Scope", t?.description], ["Question", q?.prompt], ["Answer", q?.answer?.text || q?.answer?.optionText],
          ["Outcome", t?.outcome || p.outcome || m?.outcome], ["Delivery", t?.delivery],
          ["Checks", t?.covers?.join(", ")], ["Resource", p.resource], ["Revision", p.revision],
          ["Repeat reason", p.repeatReason], ["Evidence", t?.evidence || p.evidence || m?.evidence],
          ["Note", p.note || p.summary || p.reason], ["Next step", p.next], ["Risks", p.risks],
        ];
        for (const [key, value] of fields) if (typeof value === "string" && value)
          article.append(node("h3", key, "work-label"), node("p", value));
        article.append(button("Close", () => dialog.close()));
        dialog.replaceChildren(article);
        dialog.showModal();
      } catch (e) { toast(e.message); }
      finally { control.disabled = false; }
    }, "work-link");
    control.title = "Inspect the original record";
    return control;
  }

  function insights(target, info, reload) {
    const picker = node("select");
    picker.setAttribute("aria-label", "Work session");
    for (const p of info.periods) picker.append(new Option(`Session ${p.number} · ${stamp(p.startedAt)}`, p.id));
    if (info.olderId) picker.append(new Option("Older sessions…", info.olderId));
    if (info.newerId) picker.append(new Option("Newer sessions…", info.newerId));
    if (info.selectedId) picker.value = info.selectedId;
    picker.onchange = () => reload(picker.value);
    function totals(label, values) {
      const box = node("div", undefined, "work-metrics");
      for (const [number, title] of values) {
        const metric = node("div");
        metric.append(node("strong", String(number)), node("small", title));
        box.append(metric);
      }
      target.append(node("h3", label, "work-label"), box);
    }
    const p = info.project;
    totals("Whole project", [[p.periods,"Sessions"],[duration(p.elapsedMs),"Elapsed"],[p.completed,"Completions"],[p.reopened,"Reopens"]]);
    const selected = info.periods.find((p) => p.id === info.selectedId);
    if (!selected) { target.append(note("No recorded work sessions.")); return; }
    target.append(heading(`Session ${selected.number}`, picker));
    if (selected.focus) {
      const focus = node("details", undefined, "work-highlight");
      focus.append(node("summary", "Session focus"), node("p", info.focus));
      focus.open = info.focus.length < 220;
      target.append(focus);
    }
    totals("This session", [[duration(selected.elapsedMs),"Elapsed"],[selected.completed,"Completions"],[selected.checksStarted,"Reserved checks"],[selected.repeats,"Repeat runs"]]);
    target.append(note(`${selected.created} task${selected.created === 1 ? "" : "s"} added · ${selected.blocked} blocks · ${selected.failedChecks} failed reviews or QA tasks · ${selected.messages} messages · ${selected.questions} questions`));
    if (info.rotations?.length) {
      const { total, completed } = info.rotations[0], channelId = getState().channel.id;
      const log = node("ol", undefined, "wd-log");
      for (const r of info.rotations) {
        const row = node("li");
        const outcome = r.state === "accepted" ? "Confirmed" : r.state === "failed" ? "Needs attention" : r.state[0].toUpperCase() + r.state.slice(1);
        row.append(line(node("strong", r.state === "cancelled" ? r.name : `${r.name} → ${r.nextName}`), node("span", outcome)),
          note([r.reason, r.endedAt && duration(r.endedAt - r.requestedAt) + " elapsed",
            r.transferred != null && `${r.transferred} task${r.transferred === 1 ? "" : "s"} transferred`].filter(Boolean).join(" · ")),
          node("small", stamp(r.requestedAt)));
        if (r.hasHandoff) row.append(button("View handoff", () =>
          showHandoffs(channelId, r.seatId, r.state === "accepted" ? r.nextName : r.name, { node, line, note, button, api }, r.id), "work-link"));
        log.append(row);
      }
      target.append(heading("Session rotations"), note(`${completed} of ${total} confirmed. ${total > info.rotations.length ? "Showing the latest 12. " : ""}Elapsed time includes the wait for a safe handoff.`), log);
    }
    if (info.signals.length) target.append(heading("What to revisit"));
    for (const issue of info.signals) {
      const card = node("article", undefined, "work-signal");
      card.append(node("strong", issue.title), node("p", issue.detail), note(issue.action), ...issue.eventIds.map(record));
      const draft = askLead("Draft review request", `Please review the session ${selected.number} finding “${issue.title}” against the current evidence (${issue.eventIds.map((id) => "#" + id).join(", ")}). What still needs action, and how can the team avoid repeating it?`);
      if (draft) card.append(draft);
      target.append(card);
    }
    if (info.deliveries.length) {
      target.append(heading("Delivery record"), note("Latest 12 outcomes and handoffs from this session. Select an event number to inspect the original."));
      const history = node("ol", undefined, "wd-log");
      for (const item of info.deliveries) {
        const row = node("li"), title = node("strong", item.title);
        const result = node("span", item.result.replaceAll("_", " "), "work-" + item.result);
        row.append(line(title, result), note(item.detail), record(item.eventId), node("small", stamp(item.at)));
        history.append(row);
      }
      target.append(history);
    } else if (!info.signals.length) target.append(note("No deliveries or problems recorded this session."));
    if (info.members.length) {
      target.append(heading("Participation"));
      if (selected.members > info.members.length) target.append(note(`Showing ${info.members.length} of ${selected.members} sessions, starting with current members and recent departures.`));
      const table = node("table");
      const header = table.createTHead().insertRow();
      for (const col of ["Member", "Messages", "Blocks", "Completions"]) header.append(node("th", col));
      const body = table.createTBody();
      for (const m of info.members) {
        const row = body.insertRow();
        for (const value of [`${m.name} · ${m.engine}`, m.messages, m.blocked, m.completed]) row.insertCell().textContent = value;
      }
      target.append(table);
    }
    target.append(note(info.basis));
  }

  function hold(task, id, reload) {
    const q = getState().questions.find(q => task.readiness.approvals.includes(q.id));
    return q ? button("Review " + q.id, () => answer(q, id, reload)) : button("Review hold", () => openTool("questions"));
  }

  function recheck(task, id, reload) {
    return button("Request recheck…", () => edit("Recheck " + task.id,
      "This keeps the earlier evidence and all original subjects. Add any repairs to verify in the same pass. The team must accept the check again.",
      [
        ["note", "What changed and what should be tested?", "", { rows: 3, max: 8000 }],
        ["repairs", "Additional repair task IDs (optional)", "", { max: 2000, optional: true, hint: "Separate IDs with commas" }],
      ], "Request recheck", async ({ note, repairs }) => {
        const covers = repairs.trim().split(/[,\s]+/).filter(Boolean);
        await api(`/channels/${id}/tasks/${task.id}`, { action: "recheck", version: task.version, note, covers });
        await refresh();
        reload?.();
      }));
  }

  function checks(target, data, id, reload) {
    const state = getState(), ch = state.channel;
    const writable = !ch.endedAt && !ch.archived;
    const canStart = writable && !ch.pausedAt && !ch.stoppedAt && !ch.stoppingAt;
    const save = async (body) => {
      await api(`/channels/${id}/checks`, body);
      await refresh();
      reload();
    };
    const start = () => edit("Reserve a check", "For expensive shared runs such as an iOS simulation. This reserves the resource in Council. You still run the check yourself.", [
      ["name", "Check and target", "", { max: 120, hint: "Checkout regression on iOS 18" }],
      ["resource", "Exclusive resource", "", { max: 80, hint: "ios-simulator" }],
      ["revision", "Code, input and environment revision", "", { max: 160, hint: "Commit or content ID + exact configuration" }],
      ["repeatReason", "Reason to repeat a passing run (optional)", "", { max: 400, optional: true }],
      ["justification", "Why this run is needed", "", { max: 400, hint: "What can only this check establish?", optional: !data.spend.overBudget }],
    ], "Reserve", (values) => save({ action: "start", ...values }));
    const finish = (run) => edit(`Close check #${run.id}`, `${run.name} · ${run.revision}. Confirm the job has stopped first. Releasing the reservation does not stop a process.`, [
      ["outcome","Result", "", { choices: [["", "Choose…"], ...(!ch.stoppedAt ? [["pass","Passed"],["fail","Failed"]] : []), ["cancelled","Cancelled"]] }],
      ["evidence","Evidence or reason", "", { rows: 4 }],
    ], "Record result", (values) => save({ action: "finish", runId: run.id, ...values }));
    target.append(heading("Expensive checks", canStart && action("Reserve check", start)),
      note("Run quick checks locally. Reserve shared equipment once for the integrated change. Reuse evidence only when the target, revision and environment match."));
    const { spend } = data;
    const method = state.memory.method;
    const box = node("section", undefined, "wm-plan");
    box.append(line(node("strong", method.label, "work-label"), node("small", spend.runs + " reserved · " + spend.repeats + " repeated")),
      node("p", "Fast check · " + method.quick), node("p", "Integrated check · " + method.integrated));
    const minutes = spend.reservedMs / 60000;
    if (spend.budgetMinutes) {
      const budget = node("progress");
      budget.max = spend.budgetMinutes;
      budget.value = Math.min(minutes, budget.max);
      budget.setAttribute("aria-label", "Shared check minutes used");
      box.append(budget);
    }
    box.append(note(minutes.toFixed(1) + (spend.budgetMinutes ? " of " + spend.budgetMinutes : "") + " reserved minutes this session · includes waiting time"));
    if (spend.overBudget) box.append(node("p", "Budget reached. Reuse existing evidence or explain the need for another run.", "wd-reason"));
    target.append(box);
    function rows(runs) {
      for (const run of runs) {
        const card = node("article", undefined, "work-receipt");
        const owner = run.by === "human" ? "You" : state.agents.find((a) => a.id === run.by)?.name || "Former member";
        const result = node("strong", run.outcome, `work-${run.outcome}`);
        card.append(line(node("b", `#${run.id} · ${run.name}`), result),
          note(`${owner} · ${run.resource} · ${stamp(run.startedAt)}`),
          node("code", run.revision));
        if (run.previous) card.append(note(`After #${run.previous}${run.repeatReason ? " · " + run.repeatReason : ""}`));
        if (run.orphaned) card.append(node("p", "No active owner. Check whether the external job has stopped before releasing this reservation.", "wd-reason"));
        if (run.justification) card.append(note(run.justification));
        if (run.endedAt) card.append(note("Reserved for " + duration(run.endedAt - run.startedAt)));
        if (run.evidence) card.append(node("p", run.evidence));
        if (run.outcome === "running" && writable) card.append(button("Record result", () => finish(run)));
        target.append(card);
      }
    }
    if (!data.running.length) target.append(node("p", "No resources reserved.", "work-highlight"));
    rows(data.running);
    const qa = state.tasks.filter((t) => ["review", "verify"].includes(t.kind));
    target.append(heading("Review & verification", button("Task list", () => openTool("tasks"))));
    if (!qa.length) target.append(note("Use the Plan tab to group related changes for one review or verification."));
    const needsAttention = t => ["failed", "stale"].includes(t.readiness?.state);
    qa.reverse().sort((a,b) => Number(needsAttention(b)) - Number(needsAttention(a)));
    for (const task of qa.slice(0, 25)) {
      const held = task.readiness?.approvals?.length;
      const status = task.readiness?.state === "stale" ? "outdated" : task.outcome || task.status.replaceAll("_", " ");
      const card = node("article", undefined, "work-receipt");
      card.append(line(node("strong", `${task.id} · ${task.title}`), node("b", held ? "on hold" : status, `work-${status}`)), note(`${task.kind} · ${task.covers?.join(", ") || "No target recorded"}`));
      if (task.evidence) card.append(node("p", task.evidence));
      if (task.rechecking) card.append(note("Recheck · " + task.rechecking.note), note("Earlier evidence · " + task.rechecking.evidence));
      if (canStart && held) card.append(hold(task, id, reload));
      else if (canStart && needsAttention(task)) card.append(recheck(task, id, reload));
      target.append(card);
    }
    if (qa.length > 25) target.append(note("Showing 25 of " + qa.length + " checks. Open the task list for all results."));
    if (data.recent.length) {
      target.append(heading("Recent runs"), note(`${data.total} reservations · ${data.repeats} repeats · showing up to 24 closed runs`));
      rows(data.recent);
      if (data.before) target.append(button("Earlier runs", () => reload(String(data.before))));
      if (data.paged) target.append(button("Latest runs", () => reload("")));
    }
  }

  async function render(tab, target, periodId) {
    const token = ++epoch;
    watching = null;
    const id = getState().channel.id;
    const reload = (period) => { if (token === epoch) void render(tab, target, typeof period === "string" ? period : periodId); };
    target.replaceChildren(note("Reading project records…"));
    try {
      const path = tab === "checks" ? "checks" + (periodId ? `?before=${encodeURIComponent(periodId)}` : "") : "work-brief" + (periodId ? `?periodId=${encodeURIComponent(periodId)}` : "");
      const data = await api(`/channels/${id}/${path}`);
      if (token !== epoch || id !== getState()?.channel.id) return;
      const buttonRefresh = button("Refresh", reload);
      buttonRefresh.setAttribute("aria-live", "polite");
      watching = { tab, through: data.throughEventId, button: buttonRefresh };
      target.replaceChildren(line(note(`As of ${stamp(data.asOf || Date.now())}`), buttonRefresh));
      if (tab === "handoff") handoff(target, data, id, reload);
      if (tab === "insights") insights(target, data.insights, reload);
      if (tab === "checks") checks(target, { ...data, paged: !!periodId }, id, reload);
    } catch (error) {
      if (token === epoch) target.replaceChildren(note(error.message), button("Retry", reload));
    }
  }
  // A teammate can change the record while the human reads an old result
  // or writes a handoff. Flag newer evidence without replacing the open view.
  function changed(events) {
    if (!watching) return;
    const { tab, through, button } = watching;
    const relevant = (e) => {
      if (e.id <= through) return false;
      if (tab === "checks") return /^(work\.(check-|method)|task\.|question\.|channel\.brief)/.test(e.type);
      if (e.type === "message") return tab === "insights" || (!e.recipientId && e.authorId === "human");
      return /^(task|work|period|milestone|question|decision|file|channel|rotation)\./.test(e.type) || ["agent.joined", "agent.left", "agent.renamed"].includes(e.type);
    };
    if (!events.some(relevant)) return;
    button.textContent = "New activity · Refresh";
    button.classList.add("primary");
    watching = null;
  }
  return { render, edit, recheck, hold, changed, reset() { ++epoch; watching = null; if (dialog.open) dialog.close(); } };
}
