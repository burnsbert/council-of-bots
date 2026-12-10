const groups = [
  ["unanswered", "Unanswered"],
  ["orchestrator_answered", "Orchestrator answered · countermandable"],
  ["human_answered", "Human answered"],
  ["withdrawn", "Withdrawn"],
];

function formatAnswer(answer) {
  return [
    answer.optionKey && `${answer.optionKey}) ${answer.optionText}`,
    answer.text,
  ].filter(Boolean).join(" — ");
}

// The line under an unanswered question: who may answer, and when.
export function waitingNote(question, orchestratorMode, now) {
  if (question.requiresHuman) return "Only you can answer this. No working answer will be given.";
  if (!orchestratorMode) return "";
  const minutes = Math.ceil((question.askedAt + 600000 - now) / 60000);
  return minutes > 0 ? `Working answer eligible in ${minutes} min` : "Ten-minute waiting period elapsed";
}

export function createQuestionUI({ api, node, getState, refresh, readOnly, orchestratorMode = () => false }) {
  const host = document.getElementById("channel-question-board");
  const tab = document.getElementById("channel-questions-tab");
  const cards = new Map();
  let lastChannel = null;

  function reset() {
    cards.clear();
    lastChannel = null;
    host.replaceChildren();
  }

  function answerForm(channelId, question) {
    const form = document.createElement("form");
    const controls = document.createElement("fieldset");
    controls.append(node("legend", question.answer ? "Your updated answer" : "Your answer"));
    for (const option of question.options) {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "answerOption";
      radio.value = option.key;
      label.append(radio, document.createTextNode(` ${option.key}) ${option.text}${option.recommended ? " (recommended)" : ""}`));
      controls.append(label, document.createElement("br"));
    }
    const label = node("label", "Written answer or additional context");
    const text = document.createElement("textarea");
    text.maxLength = 8000;
    text.rows = 2;
    label.append(text);
    const working = question.status === "orchestrator_answered";
    const submit = node("button", working ? "Countermand working answer" : question.answer ? "Update answer" : "Answer");
    submit.type = "submit";
    const error = node("p", "", "channel-help");
    error.setAttribute("role", "alert");
    controls.append(label, submit);
    form.append(controls, error);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (controls.disabled) return;
      const optionKey = new FormData(form).get("answerOption");
      if (!optionKey && !text.value.trim()) {
        error.textContent = "Choose an option or enter an answer.";
        return;
      }
      controls.disabled = true;
      try {
        await api(`/channels/${channelId}/questions/${question.id}`, {
          action: working ? "countermand" : "answer", version: question.version,
          optionKey, text: text.value.trim(),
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

  function cardFor(channelId, question, locked) {
    const card = node("article", undefined, `channel-task-card${question.requiresHuman ? " is-human-only" : ""}`);
    const heading = node("h4", `${question.id} · ${question.title}`);
    if (question.requiresHuman) heading.append(" ", node("span", "Needs your answer", "channel-task-state channel-question-human-only"));
    card.append(heading, node("p", question.prompt));
    if (question.blocksTaskIds.length) card.append(node("p", "Blocks " + question.blocksTaskIds.join(", "), "channel-help"));
    const clock = node("p", "", "channel-help");
    if (question.status === "unanswered") card.append(clock);
    if (question.answer) {
      const who = question.answer.role === "human" ? "Human answer" : "Orchestrator working answer";
      card.append(node("p", `${who}: ${formatAnswer(question.answer)}`));
    }
    const superseded = question.history.filter((entry) => entry.answer);
    if (superseded.length) {
      const details = document.createElement("details");
      details.append(node("summary", "Earlier answers"));
      for (const { answer } of superseded)
        details.append(node("p", `${answer.role} · ${new Date(answer.answeredAt).toLocaleString()} · ${formatAnswer(answer)}`));
      card.append(details);
    }
    if (!locked && question.status !== "withdrawn") card.append(answerForm(channelId, question));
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
