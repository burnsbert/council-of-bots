const groups = [
  ["unanswered", "Unanswered"],
  ["orchestrator_answered", "Orchestrator answered"],
  ["human_answered", "Human answered"],
  ["withdrawn", "Withdrawn"],
];

function formatAnswer(answer) {
  return [
    answer.optionKey && `${answer.optionKey}) ${answer.optionText}`,
    answer.text,
  ].filter(Boolean).join(" — ");
}

const when = (ms) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const sentence = (parts) => parts.length ? parts[0][0].toUpperCase() + parts.join(" · ").slice(1) : "";

// When a question was first asked, last reworded and answered.
export function questionTimes(question, fmt = when) {
  const first = (question.history || []).find((h) => h.askedAt)?.askedAt;
  const parts = [`asked ${fmt(first ?? question.askedAt)}`];
  if (first && question.askedAt !== first) parts.push(`reworded ${fmt(question.askedAt)}`);
  if (question.answer?.answeredAt) parts.push(`answered ${fmt(question.answer.answeredAt)}`);
  return sentence(parts);
}

// Who gave the answer now in force, as its heading on the card.
export function answerLabel(answer) {
  if (answer.role === "human") return "Your answer";
  return answer.endorsedAt ? "Orchestrator's answer · endorsed by you" : "Orchestrator's working answer";
}

// The Activity line for a question event.
export function questionActivity(type, question, actor) {
  const q = question || {};
  const name = `${q.id} "${q.title}"`;
  const full = q.answer ? formatAnswer(q.answer) : "";
  const answer = full.length > 300 ? full.slice(0, 299) + "…" : full;
  switch (type) {
    case "question.created": return `${actor} asked ${name}${q.requiresHuman ? " (needs your answer)" : ""}`;
    case "question.edited": return `${actor} reworded ${name}`;
    case "question.withdrawn": return `${actor} withdrew ${name}`;
    case "question.working_answer_due": return `${name} has waited 10 minutes; the orchestrator may now give a working answer`;
    case "question.answered":
      return q.answer?.role === "orchestrator" ? `${actor} gave a working answer to ${name}: ${answer}` : `${actor} answered ${name}: ${answer}`;
    case "question.countermanded": return `${actor} replaced the orchestrator's working answer to ${name}: ${answer}`;
    case "question.endorsed": return `${actor} endorsed the orchestrator's working answer to ${name}: ${answer}`;
    default: return `${actor}: question ${type.slice(9).replaceAll("_", " ")} - ${name}`;
  }
}

// The line under an unanswered question: who may answer, and when.
export function waitingNote(question, orchestratorMode, now) {
  if (question.requiresHuman) return "Only you can answer this. No working answer will be given.";
  if (!orchestratorMode) return "";
  const minutes = Math.ceil((question.askedAt + 600000 - now) / 60000);
  return minutes > 0 ? `Working answer eligible in ${minutes} min` : "Ten-minute waiting period elapsed";
}

// Questions only the Human can answer, still unanswered: pinned above the message
// box in every view, so they aren't missed in the Q&A tab or the scroll of Activity.
export function pinnedQuestions(questions = [], locked = false) {
  return locked ? [] : questions.filter((q) => q.status === "unanswered" && q.requiresHuman);
}

// Which pinned cards stay as they are (with whatever is typed in them), which are
// built new, and which go. A card whose question changed version is rebuilt.
export function pinnedChanges(shown, items) {
  const current = new Map(items.map((q) => [q.id, q.version]));
  return {
    keep: items.filter((q) => shown.get(q.id) === q.version).map((q) => q.id),
    build: items.filter((q) => shown.get(q.id) !== q.version).map((q) => q.id),
    remove: [...shown].filter(([id, version]) => current.get(id) !== version).map(([id]) => id),
  };
}

export function createQuestionUI({ api, node, getState, refresh, readOnly, orchestratorMode = () => false }) {
  const host = document.getElementById("channel-question-board");
  const tab = document.getElementById("channel-questions-tab");
  const pinned = document.getElementById("channel-human-questions");
  const cards = new Map();
  let lastChannel = null, pinnedChannel = null;
  const pinnedCards = new Map(); // question id → { version, box }

  function reset() {
    cards.clear();
    lastChannel = null;
    host.replaceChildren();
    pinnedChannel = null;
    pinnedCards.clear();
    if (pinned) { pinned.replaceChildren(); pinned.hidden = true; }
  }

  // Each card is rebuilt only when its own question changes, and unchanged cards stay
  // in place (moving one would drop the keyboard), so an answer being typed survives.
  function renderPinned(state, locked) {
    if (!pinned) return;
    if (pinnedChannel !== state.channel.id) { pinnedChannel = state.channel.id; pinnedCards.clear(); pinned.replaceChildren(); }
    const items = pinnedQuestions(state.questions, locked);
    const { build, remove } = pinnedChanges(new Map([...pinnedCards].map(([id, c]) => [id, c.version])), items);
    for (const id of remove) { pinnedCards.get(id).box.remove(); pinnedCards.delete(id); }
    for (const question of items.filter((q) => build.includes(q.id))) pinnedCards.set(question.id, { version: question.version, box: pinnedCard(state, question) });
    let before = pinned.firstChild;
    for (const question of items) {
      const { box } = pinnedCards.get(question.id);
      if (box === before) before = box.nextSibling;
      else pinned.insertBefore(box, before);
    }
    pinned.hidden = !items.length;
  }
  function pinnedCard(state, question) {
    const box = node("article", undefined, "channel-human-question");
    const asker = (state.agents || []).find((a) => a.id === question.askedBy)?.name;
    box.append(node("div", `Needs your answer${asker ? ` · asked by ${asker}` : ""}`, "eyebrow"), node("h3", `${question.id} · ${question.title}`), node("p", questionTimes(question), "channel-help"), node("p", question.prompt));
    if (question.blocksTaskIds.length) box.append(node("p", "Blocks " + question.blocksTaskIds.join(", "), "channel-help"));
    const form = answerForm(state.channel.id, question);
    form.querySelector("button[type=submit]")?.classList.add("primary");
    box.append(form);
    return box;
  }

  function answerForm(channelId, question) {
    const form = document.createElement("form");
    const controls = document.createElement("fieldset");
    controls.append(node("legend", question.answer ? "Your new answer" : "Your answer"));
    for (const option of question.options) {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "answerOption";
      radio.value = option.key;
      label.append(radio, document.createTextNode(` ${option.key}) ${option.text}${option.recommended ? " (recommended)" : ""}`));
      controls.append(label, document.createElement("br"));
    }
    const other = question.options.find((option) => option.text.trim().toLowerCase() === "other");
    const label = document.createElement("label");
    const caption = document.createTextNode(question.options.length ? "Written answer or additional context" : "");
    label.append(caption);
    const text = document.createElement("textarea");
    text.maxLength = 8000;
    text.rows = question.options.length ? 2 : 4;
    if (!question.options.length) {
      text.setAttribute("aria-label", "Your answer");
      text.placeholder = "Write your answer";
    }
    if (other) controls.onchange = () => {
      const custom = form.elements.answerOption.value === other.key;
      caption.textContent = custom ? "Your other answer (required)" : "Written answer or additional context";
      error.textContent = "";
    };
    label.append(text);
    const working = question.status === "orchestrator_answered";
    const submit = node("button", working ? "Submit answer" : question.answer ? "Update answer" : "Answer");
    submit.type = "submit";
    const error = node("p", "", "channel-help");
    error.setAttribute("role", "alert");
    controls.append(label);
    const disposition = question.requiresHuman && question.blocksTaskIds.length ? node("select") : null;
    if (disposition) {
      const choice = node("label", "Permission for " + question.blocksTaskIds.join(", "));
      disposition.required = true;
      disposition.append(new Option("Choose what happens next", ""), new Option("Keep work on hold", "hold"), new Option("Allow work to proceed", "allow"));
      choice.append(disposition);
      controls.append(choice);
    }
    controls.append(submit);
    form.append(controls, error);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (controls.disabled) return;
      const optionKey = new FormData(form).get("answerOption");
      if ((!optionKey || optionKey === other?.key) && !text.value.trim()) {
        error.textContent = optionKey || !question.options.length ? "Enter your answer." : "Choose an option or enter an answer.";
        if (optionKey || !question.options.length) text.focus();
        return;
      }
      controls.disabled = true;
      try {
        await api(`/channels/${channelId}/questions/${question.id}`, {
          action: working ? "countermand" : "answer", version: question.version,
          optionKey, text: text.value.trim(),
          ...(disposition ? { allowWork: disposition.value === "allow" } : {}),
        });
        if (getState()?.channel.id === channelId) await refresh();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        controls.disabled = false;
      }
    };
    return form;
  }

  // An answered question: its answer form opens from a button. A working
  // answer can also be endorsed as it stands.
  function answerActions(channelId, question) {
    const row = node("div", undefined, "channel-decision-review-actions");
    const form = answerForm(channelId, question);
    form.hidden = true;
    const working = question.status === "orchestrator_answered";
    const toggle = node("button", working ? "Provide user answer" : "Change answer");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.onclick = () => {
      form.hidden = !form.hidden;
      toggle.setAttribute("aria-expanded", String(!form.hidden));
      if (!form.hidden) form.querySelector("input, textarea")?.focus();
    };
    row.append(toggle);
    const error = node("p", "", "channel-help");
    error.setAttribute("role", "alert");
    if (working) {
      const endorse = node("button", "Endorse current answer", "primary");
      endorse.type = "button";
      endorse.onclick = async () => {
        endorse.disabled = true;
        try {
          await api(`/channels/${channelId}/questions/${question.id}`, { action: "endorse", version: question.version });
          if (getState()?.channel.id === channelId) await refresh();
        } catch (err) {
          error.textContent = err.message;
          endorse.disabled = false;
        }
      };
      row.append(endorse);
    }
    return [row, error, form];
  }

  function cardFor(channelId, question, locked) {
    const card = node("article", undefined, `channel-task-card${question.requiresHuman ? " is-human-only" : ""}`);
    const heading = node("h4", `${question.id} · ${question.title}`);
    if (question.requiresHuman) heading.append(" ", node("span", "Needs your answer", "channel-task-state channel-question-human-only"));
    card.append(heading, node("p", questionTimes(question), "channel-help channel-question-times"), node("p", question.prompt));
    if (question.blocksTaskIds.length) card.append(node("p", "Blocks " + question.blocksTaskIds.join(", "), "channel-help"));
    const clock = node("p", "", "channel-help");
    if (question.status === "unanswered") card.append(clock);
    // The answer in force is always shown in full.
    if (question.answer) {
      const box = node("div", undefined, "channel-question-answer");
      if (question.requiresHuman && question.blocksTaskIds.length)
        box.append(node("strong", question.answer.allowWork ? "Work approved" : "On hold · update your answer to allow work"));
      box.append(node("p", answerLabel(question.answer), "channel-question-answer-label"), node("p", formatAnswer(question.answer), "channel-question-answer-text"));
      card.append(box);
    }
    const superseded = question.history.filter((entry) => entry.answer);
    if (superseded.length) {
      const details = document.createElement("details");
      details.append(node("summary", "Earlier answers"));
      for (const { answer } of superseded)
        details.append(node("p", `${answer.role} · ${new Date(answer.answeredAt).toLocaleString()} · ${formatAnswer(answer)}`));
      card.append(details);
    }
    if (!locked && question.status === "unanswered") card.append(answerForm(channelId, question));
    else if (!locked && question.status !== "withdrawn") card.append(...answerActions(channelId, question));
    else for (const option of question.options) card.append(node("p", `${option.key}) ${option.text}`));
    return { card, clock, version: question.version, locked };
  }

  function render() {
    const state = getState();
    if (!state) return;
    const id = state.channel.id;
    if (lastChannel !== id) {
      reset();
      lastChannel = id;
      for (const [status, title] of groups) {
        const section = document.createElement("section");
        section.dataset.status = status;
        section.append(node("h3", title), node("p", "No questions.", "channel-help"));
        host.append(section);
      }
    }
    const questions = state.questions ?? [];
    tab.textContent = `Q&A (${questions.length})`;
    const locked = readOnly(state.channel);
    renderPinned(state, locked);
    for (const section of host.children) {
      const status = section.dataset.status;
      const items = questions.filter((q) => q.status === status);
      section.hidden = status === "withdrawn" && !items.length;
      section.children[1].hidden = items.length > 0;
      for (const question of items) {
        let view = cards.get(question.id);
        if (!view || view.version !== question.version || view.locked !== locked) {
          view?.card.remove();
          view = cardFor(id, question, locked);
          cards.set(question.id, view);
          section.append(view.card);
        }
        if (status === "unanswered") {
          view.clock.textContent = waitingNote(question, orchestratorMode(getState()), Date.now());
          view.clock.hidden = !view.clock.textContent;
        }
      }
    }
  }

  return { render, reset };
}
