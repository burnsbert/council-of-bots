import { policies } from "../src/rotation-options.js";

const span = (minutes) => [minutes >= 60 ? `${Math.floor(minutes / 60)} h` : "", minutes % 60 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ");

const stages = {
  requested: ["Handoff requested", "Waiting for a safe stopping point. The current session keeps its work until then."],
  inviting: ["Ready to invite", "The original member is parked. Paste a private prompt into a fresh session on the same platform. You can cancel until it confirms."],
  parked: ["Handoff saved", "Work is parked. Council will check that a fresh session can start."],
  closing: ["Closing the old session", "Waiting for the original terminal to exit."],
  launching: ["Opening a fresh session", "Keeping the same role, folder and launch settings."],
  joining: ["Waiting for the new session", "Check Terminal if the CLI asks you to sign in or trust a folder."],
  accepting: ["Reviewing the handoff", "Waiting for the new session to confirm its assignments."],
  failed: ["Rotation needs attention", "Check the terminal before retrying."],
};
const stamp = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function seatRotation(rotation, seatId) {
  if (!seatId) return null;
  if (rotation?.current?.seatId === seatId) return rotation.current;
  const held = rotation?.deferred?.find(r => r.seatId === seatId);
  return held ? { ...held, state: "held" } : null;
}
export const parked = r => r?.state === "held" || (!!r?.handoff && r.state !== "accepting");

export function memberTiming(m, mode, now = Date.now()) {
  const age = span(Math.max(0, Math.floor((now - m.joinedAt) / 60000))) || "0 min";
  const parts = [age];
  if (m.invited) parts.push("Invited");
  if (m.reason && (m.invited || m.tracking == null)) parts.push("Due");
  if (m.signal) parts.push(`${m.compactions} compaction${m.compactions === 1 ? "" : "s"}${m.signal === "reported" ? " reported" : ""}`);
  if (mode !== "manual" && !m.invited) {
    const tracking = { missing: "Session ID missing", pending: "Checking count", unavailable: "Auto count unavailable",
      reported: m.signal ? "" : "Reports only" };
    parts.push(tracking[m.tracking]);
    if (m.eligibleAt != null) parts.push(m.eligibleAt <= now ? (m.overdue ? "Overdue" : "Due now") :
      (m.eligibleAt === m.maximumAt ? "Due by " : "Eligible ") + stamp(m.eligibleAt));
  }
  return parts.filter(Boolean).join(" · ");
}

function handoff(r, node, note) {
  const details = node("details", undefined, "wr-note");
  details.append(node("summary", `Read ${r.name}’s handoff`));
  for (const [field, title] of [["summary", "Progress"], ["next", "Next action"], ["evidence", "Files and evidence"], ["risks", "Risks"]])
    if (r.handoff[field]) details.append(node("b", title), note(r.handoff[field]));
  return details;
}

// Fetch the private notes only when the human opens this member's history.
export function showHandoffs(channelId, seatId, name, { node, line, note, button, api }, rotationId) {
  const dialog = node("dialog", undefined, "channel-dialog work-modal wr-history");
  const title = node("h2", name + (rotationId ? " · Handoff" : " · Handoffs"));
  title.id = "wr-history-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const list = node("div"), status = note("Loading handoffs…");
  status.setAttribute("role", "status");
  const more = button("Older handoffs", () => load());
  const close = button("Close", () => dialog.close());
  more.hidden = true;
  dialog.append(line(title, close), note("Each successor takes over the same role with fresh context."), list, status, more);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  let cursor;
  async function load() {
    more.disabled = true;
    try {
      const query = new URLSearchParams({ seatId });
      if (cursor) query.set("before", cursor);
      if (rotationId) query.set("rotationId", rotationId);
      const page = await api(`/channels/${channelId}/rotation?${query}`);
      if (!dialog.open) return;
      for (const r of page.handoffs) {
        const entry = node("article");
        const when = new Date(r.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        const summary = r.state === "accepted" ? "Confirmed" : r.state === "cancelled" ? "Cancelled" : stages[r.state][0];
        const body = handoff(r, node, note);
        body.open = !list.childElementCount;
        entry.append(line(node("strong", `${r.name} → ${r.nextName}`), node("small", summary)), note(`${when} · ${r.reason}`));
        if (r.transferred?.length) entry.append(note("Tasks transferred · " + r.transferred.join(", ")));
        entry.append(body);
        list.append(entry);
      }
      cursor = page.before;
      more.textContent = "Older handoffs";
      more.hidden = !cursor;
      status.textContent = list.childElementCount ? "" : "No handoff notes were saved for this seat.";
    } catch (error) {
      status.textContent = error.message;
      more.textContent = "Try again";
      more.hidden = false;
    } finally { more.disabled = false; }
  }
  void load();
}

export function rotationPanel(state, { node, line, note, button, api, refresh, toast, review }) {
  const { channel, rotation } = state;
  const { current, members, deferred = [], mode, completed, last, stints = { min: 180, max: 360 } } = rotation;
  const active = !channel.pausedAt && !channel.stoppedAt && !channel.stoppingAt && !channel.endedAt && !channel.archived;
  const policy = policies[mode];
  const hasInvites = members.some((m) => m.invited);
  const hasHosted = members.some((m) => !m.invited);
  const root = node("section", undefined, "wr-panel");
  const notice = node("p", undefined, "work-fail");
  notice.setAttribute("role", "alert");
  const send = async (action, values = {}) => {
    await api(`/channels/${channel.id}/rotation`, { action, periodId: channel.currentPeriodId, rotationId: current?.id, ...values });
    await refresh();
  };
  function submit(label, action, values, cls) {
    const b = button(label, async () => {
      b.disabled = true;
      try {
        await send(action, values);
        if (action === "remind") toast("Reminder sent to this session.");
      } catch (error) { notice.textContent = error.message; toast(error.message); }
      finally { b.disabled = false; }
    }, cls);
    return b;
  }
  async function openPrompt() {
    const r = current;
    const dialog = node("dialog", undefined, "channel-dialog work-modal wr-invite");
    dialog.dataset.rotationId = r.id;
    const title = node("h2", "Invite " + r.nextName);
    title.id = "wr-invite-title";
    dialog.setAttribute("aria-labelledby", title.id);
    const status = note("Preparing a private prompt…");
    status.setAttribute("role", "status");
    const close = button("Close", () => dialog.close());
    dialog.append(line(title, close), status);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    try {
      const data = await api(`/channels/${channel.id}/rotation`, {
        action: "invite", periodId: channel.currentPeriodId, rotationId: r.id,
      });
      void refresh();
      if (!dialog.open) return;
      dialog.dataset.expires = data.expiresAt;
      const profile = [data.engine, data.model, data.effort].filter(Boolean).join(" · ");
      const prompt = node("textarea");
      prompt.readOnly = true;
      prompt.value = data.prompt;
      prompt.rows = 6;
      prompt.setAttribute("aria-label", "One-use replacement prompt");
      const copy = button("Copy prompt", async () => {
        try {
          await navigator.clipboard.writeText(data.prompt);
          status.textContent = "Copied. Paste into the fresh session. Once it confirms, the original membership ends.";
        } catch {
          prompt.focus();
          prompt.select();
          status.textContent = "Copy the selected prompt, then paste it into the fresh session.";
        }
      }, "primary");
      status.textContent = `Only share this prompt with the replacement. It grants access to the handoff and this role until ${stamp(data.expiresAt)}.`;
      dialog.insertBefore(node("strong", profile), status);
      dialog.insertBefore(note("Open a fresh session with the same platform and settings" +
        (data.folder ? " in this folder.\n" + data.folder : " in your authorized workspace.")), status);
      const expiry = setTimeout(() => {
        prompt.value = "";
        copy.disabled = true;
        status.textContent = "This prompt expired. Close this window to create another.";
      }, Math.max(0, data.expiresAt - Date.now()));
      dialog.onclose = () => { clearTimeout(expiry); dialog.remove(); };
      dialog.append(prompt, line(note("One use · expires at " + stamp(data.expiresAt)), copy));
    } catch (error) { status.textContent = error.message; }
  }
  if (current) {
    const r = current, [stage, tip] = stages[r.state];
    const card = node("article", undefined, "wr-live" + (r.error ? " wr-error" : ""));
    card.append(line(node("strong", `${r.name} → ${r.nextName} · ${stage}`), node("small", r.reason)), note(r.error || tip));
    if (r.handoff) card.append(handoff(r, node, note));
    if (active && r.invited && r.state === "requested") {
      const wake = node("details", undefined, "wr-note");
      const message = node("textarea");
      message.readOnly = true;
      message.rows = 5;
      message.setAttribute("aria-label", "Handoff reminder");
      message.value = `As ${r.name} in Council of Bots, use your existing access to check your unread link and GET /work-brief. Follow self.rotation if it requests a handoff. Safely finish your current step before parking. Do not rejoin, leave or launch a replacement.`;
      message.onfocus = () => message.select();
      wake.append(node("summary", "No response?"), note("Paste this into the original session."), message);
      card.append(wake);
    }
    const commands = line();
    if (active && ["requested", "accepting"].includes(r.state)) commands.append(submit("Remind", "remind"));
    if (active && r.recoveryRunId) commands.append(button("Close replacement…", () =>
      review.edit("Close " + r.nextName + "?", "This ends only the unconfirmed terminal. The saved handoff and work stay reserved for a retry.", [],
        "Close replacement", () => send("retire-successor", { runId: r.recoveryRunId }))));
    else if (active && !r.invited && r.state === "failed" && r.handoff) commands.append(submit("Retry rotation", "retry"));
    if (active && r.state === "inviting") {
      const existing = r.expiresAt > Date.now();
      if (r.expiresAt) card.append(note(existing ? "Prompt issued · expires at " + stamp(r.expiresAt) + ". Creating another invalidates it." :
        "Prompt expired. Create a new one without repeating the handoff."));
      commands.append(button(existing ? "Replace prompt" : "Create one-use prompt", openPrompt, "primary"));
    }
    if (!r.recoveryRunId && ["requested", "parked", "failed", "inviting"].includes(r.state)) {
      const cancel = r.state === "failed" && r.handoff ?
        button("End rotation…", () => review.edit("End this rotation?", "This releases the rotation hold. It won’t restart an offline member or transfer unfinished assignments. Check the team afterward.", [], "End rotation", () => send("cancel"))) :
        submit("Cancel rotation", "cancel");
      commands.append(cancel);
    }
    if (commands.childElementCount) card.append(commands);
    root.append(card);
  }
  const details = node("details", undefined, "wr-settings");
  const summary = node("summary");
  summary.dataset.key = "rotation";
  const title = node("span", "Session rotation");
  const count = members.filter(m => m.seatId !== current?.seatId &&
    (m.eligibleAt != null ? m.eligibleAt <= Date.now() : (m.invited || m.tracking == null) && m.reason)).length;
  const label = [policy.label, count && active ? `${count} due` : "", deferred.length ? `${deferred.length} held` : "",
    completed ? `${completed} completed` : ""].filter(Boolean);
  summary.append(title, node("span", label.join(" · ")));
  details.append(summary);
  const controls = node("div", undefined, "work-switch");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Rotation schedule");
  for (const [id, opt] of Object.entries(policies)) {
    const b = submit(opt.label, "configure", { mode: id });
    b.setAttribute("aria-pressed", String(mode === id));
    b.disabled = mode === id;
    controls.append(b);
  }
  if (!channel.stoppedAt && !channel.endedAt && !channel.stoppingAt && !channel.archived) details.append(controls);
  details.append(note(mode === "manual" ? "Only rotate on request. Council waits for a safe handoff and a confirmed takeover." :
    `Rotate after ${policy.compactions} compaction${policy.compactions === 1 ? "" : "s"} and at least ${span(stints.min)}. At ${span(Math.max(stints.min, stints.max))}, finish the current task and hand off.` +
    (hasHosted ? ` One at a time, ${policy.gapMinutes} min apart. Overdue teammates go first and skip the gap.` : "")));
  if (hasInvites) details.append(note("You decide when to replace invited members. Council leaves their apps open and skips local compaction scans."));
  for (const held of deferred) {
    const row = node("div", undefined, "wr-member");
    const copy = node("div");
    copy.append(node("strong", held.name), note("Handoff held · assignments reserved"));
    row.append(copy);
    if (active) {
      const resume = submit("Resume handoff", "resume", { rotationId: held.id });
      resume.disabled = !!current;
      resume.title = current ? "Wait for the active handoff to finish" : "Reopen the handoff without launching a new session";
      row.append(resume);
    }
    details.append(row);
  }
  if (active && hasHosted && members.filter((m) => m.online).length < 2)
    details.append(note("Rotation needs another teammate who checked in within five minutes. A running terminal alone is insufficient."));
  if (!current && last?.state === "cancelled" && last.error) details.append(note(last.name + " · " + last.error));
  // A refreshed member keeps the same place in the team list.
  const order = new Map(state.seats.map((seat, i) => [seat.id, seat.id === channel.leadSeatId ? -1 : i]));
  for (const member of [...members].sort((a, b) => order.get(a.seatId) - order.get(b.seatId))) {
    const { agentId, name, blocker } = member;
    const row = node("div", undefined, "wr-member");
    const copy = node("div");
    copy.append(node("strong", name), note(memberTiming(member, mode)));
    if (blocker) copy.append(note(blocker));
    row.append(copy);
    if (!current && !blocker && active && (member.invited || members.some((m) => m.seatId !== member.seatId && m.online))) {
      const explanation = member.invited ?
        "Ask this member to park and save a handoff. Then paste a one-use prompt into a fresh session on the same platform. The original keeps its place until the replacement confirms. Both apps stay under your control." :
        "Ask for a handoff now. Once this member confirms it’s safe to stop, Council will close its terminal and start a fresh session with the same settings. Other members keep working.";
      const rotate = button(member.invited ? "Replace…" : "Rotate…", () => review.edit((member.invited ? "Replace " : "Rotate ") + name + "?", explanation, [], "Request handoff", () => send("request", { agentId })));
      rotate.setAttribute("aria-label", (member.invited ? "Replace " : "Rotate ") + name);
      row.append(rotate);
    } else if (current?.seatId === member.seatId) {
      row.append(node("small", "Rotating"));
    }
    details.append(row);
  }
  if (last) {
    details.append(note(last.state === "accepted" ?
      `${last.nextName} took over from ${last.name} at ${stamp(last.updatedAt)} · ${last.transferred.length} open task${last.transferred.length === 1 ? "" : "s"} transferred` :
      `${last.name} · rotation cancelled at ${stamp(last.updatedAt)}`));
    if (last.handoff) details.append(handoff(last, node, note));
  }
  root.append(details, notice);
  return root;
}
