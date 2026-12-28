import { methods, methodDefaults } from "../src/method-options.js";
import { seatRotation } from "./work-rotation.js";

// Human-facing controls for the same working plan used by the lead.
// All recommendations are drafts. They never claim a task or start a check.
export function workMethodUI({ api, refresh, review, node, button, heading, line, note, link, choose, askLead, batch }) {
  function edit(state) {
    const m = state.memory.method;
    const override = (k) => m.overrides.includes(k) ? String(m[k]) : "";
    const form = review.edit("Working method", "The team sees these settings. Changing the kind of work updates the suggestions. Clear a field to use its default.", [
      ["mode", "Kind of work", m.mode, { choices: [["auto", "Infer from brief"], ...Object.entries(methods).map(([key, [label]]) => [key, label])] }],
      ["target", "Done when", m.target, { rows: 2, max: 400, optional: true, hint: "One observable outcome" }],
      ["approach", "How to divide the work", override("approach"), { rows: 3, max: 600, optional: true, hint: m.approach }],
      ["quick", "Fast check", override("quick"), { rows: 2, max: 400, optional: true, hint: m.quick }],
      ["integrated", "When to test the whole result", override("integrated"), { rows: 3, max: 500, optional: true, hint: m.integrated }],
      ["budgetMinutes", "Shared check minutes per session · 0 for unlimited", override("budgetMinutes"),
        { optional: true, max: 5, hint: m.budgetMinutes ? String(m.budgetMinutes) : "Unlimited" }],
      ["lessons", "What we learned and what to avoid", m.lessons, { rows: 4, max: 1600, optional: true, hint: "Which approach failed, why, and what worked instead?" }],
    ], "Save method", async fields => {
      if (fields.budgetMinutes && !/^\d+$/.test(fields.budgetMinutes)) throw Error("Enter a whole number of minutes.");
      await api("/channels/" + state.channel.id + "/method", { ...fields, after: m.eventId,
        budgetMinutes: fields.budgetMinutes ? Number(fields.budgetMinutes) : null });
      await refresh();
    });
    const fields = form.elements;
    const preview = () => {
      const defaults = methodDefaults(fields.mode.value, state.channel.purpose);
      for (const key of ["approach", "quick", "integrated"]) fields[key].placeholder = defaults[key];
      fields.budgetMinutes.placeholder = defaults.budgetMinutes ? String(defaults.budgetMinutes) : "Unlimited";
    };
    fields.mode.addEventListener("change", preview);
    preview();
  }

  function plan(state, canEdit) {
    const m = state.memory.method, d = state.direction;
    const box = node("section", undefined, "wm-plan");
    const label = node("strong", m.label, "work-label");
    const summary = node("details");
    const title = node("summary", "How we’ll check the work");
    title.dataset.key = "checks-method";
    summary.append(title);
    for (const [key, text] of [["Fast check", m.quick], ["Integrated check", m.integrated], ["Lessons", m.lessons]])
      if (text) summary.append(node("b", key), node("p", text));
    summary.append(note(m.budgetMinutes ? "Justify further reservations after " + m.budgetMinutes + " shared check minutes per session." : "No shared check limit."));
    box.append(line(label, canEdit && link("Edit method", () => edit(state))), node("p", m.target || m.approach));
    if (m.target) box.append(note(m.approach));
    box.append(summary);
    if (!canEdit) return box;
    if (d.alerts.length) box.append(...d.alerts.map(a => node("p", a.text, "wd-reason")));
    if (d.suggestions.length) box.append(node("h3", "Suggested assignments", "work-label"));
    for (const s of d.suggestions) {
      const t = state.tasks.find(t => t.id === s.taskId);
      const copy = node("div");
      copy.append(node("strong", s.taskId + " · " + t.title), note(s.why + (s.unlocks ? " · Unblocks " + s.unlocks : "")));
      const assign = button("Offer to " + s.name, async () => {
        assign.disabled = true;
        try {
          await api("/channels/" + state.channel.id + "/tasks/" + s.taskId,
            { action: "assign", version: s.version, assigneeId: s.memberId, note: "Offered from the working plan" });
          await refresh();
        } catch (err) {
          assign.disabled = false;
          box.append(node("p", err.message, "work-fail"));
        }
      });
      box.append(line(copy, assign));
    }
    const v = d.verification;
    if (v) {
      const copy = node("div");
      copy.append(node("strong", "Verify together · " + v.covers.join(", ")),
        note(v.waitingFor.length ? "Consider waiting for " + v.waitingFor.join(", ") + " before the integrated run." :
          v.candidate ? v.candidate.name + " · " + v.candidate.why : "Choose an owner for the integrated check."));
      box.append(line(copy, button("Draft check…", () => batch(state, v))));
    }
    if (!state.tasks.length) {
      const draft = askLead("Draft planning request", "Use the working method to identify the riskiest assumption, prove one representative example, then propose independent assignments and an integration check. Keep the first plan small.");
      if (draft) box.append(draft);
    }
    return box;
  }

  function overview(state) {
    const m = state.memory.method, d = state.direction;
    const box = node("div", undefined, "wm-next");
    box.append(line(node("strong", m.label + " · Next", "work-label"), link("Working plan →", () => choose("plan"))),
      node("p", d.action));
    return box;
  }

  function returning(state) {
    const { channel, rotation } = state;
    const offers = [];
    for (const task of state.tasks) {
      if (!["assigned","in_progress"].includes(task.status) || !task.assigneeSeatId || task.rechecking || task.handoff ||
          task.readiness.state === "waiting" || seatRotation(rotation, task.assigneeSeatId)) continue;
      const seat = state.seats.find(s => s.id === task.assigneeSeatId && !s.retiredAt);
      if (!seat?.agentId || seat.agentId === task.assigneeId || channel.orchestrationOnly && channel.orchestratorId === seat.agentId) continue;
      offers.push({ seatId: seat.id, memberId: seat.agentId, taskId: task.id, version: task.version });
      if (offers.length === 50) break;
    }
    if (!offers.length) return null;
    const box = node("article", undefined, "work-signal");
    const names = offers.map(o => o.taskId + " → " + (state.agents.find(a => a.id === o.memberId)?.name ?? "Returning member"));
    box.append(node("strong", "Returning members have unfinished work"), note(names.join(" · ")),
      button("Review assignments…", () => review.edit("Offer unfinished work?", names.join(" · ") +
        ". Each member must accept again. Resolve pending handoffs, blocked work and rechecks individually.", [], "Offer these tasks", async () => {
        await api("/channels/" + channel.id + "/plan", { action: "restore", periodId: channel.currentPeriodId, offers });
        await refresh();
      })));
    return box;
  }
  return { plan, overview, returning };
}
