// The button belongs to the ended channel. The dialog captures its source ID
// so an asynchronous catalog or preview cannot target a different session.
export function createContinueUI({ api, getState, getEngines, onCreated }) {
  const dialog = document.createElement("dialog");
  dialog.className = "channel-dialog";
  dialog.setAttribute("aria-labelledby", "continue-channel-heading");
  dialog.innerHTML = `<form><h2 id="continue-channel-heading">Continue in a new channel</h2>
    <p data-project></p><p data-summary></p>
    <section data-previous hidden><h3>Existing continuations</h3><ul></ul></section>
    <label data-existing hidden>Handoff file<select name="handoff"></select></label>
    <fieldset hidden><legend>Handoff supervisor</legend>
      <p>No handoff was found. The supervisor writes one from the channel’s shared history and then stops.</p>
      <label>Tool<select name="engine"></select></label>
      <label>Model<select name="model"></select></label>
      <label>Thinking level<select name="effort"></select></label></fieldset>
    <p role="status"></p><p role="alert"></p>
    <div class="channel-dialog-actions"><button type="button">Cancel</button>
    <button type="submit" class="primary">Continue</button></div></form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const { engine, model, effort, handoff } = form.elements;
  const submit = form.querySelector("[type=submit]");
  const cancel = form.querySelector("[type=button]");
  const status = form.querySelector("[role=status]");
  const error = form.querySelector("[role=alert]");
  const supervisor = form.querySelector("fieldset");
  const previous = form.querySelector("[data-previous]");
  const existing = form.querySelector("[data-existing]");
  let engines = [], source = null, requestKey = null, sending = false, generation = 0;
  cancel.onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (sending) event.preventDefault(); };
  dialog.onclose = () => { generation++; };

  function updateEfforts() {
    const entry = engines.find((e) => e.id === engine.value)?.models.find((m) => m.id === model.value);
    effort.replaceChildren(new Option("Model default", ""), ...(entry?.efforts ?? []).map((v) => new Option(v, v)));
    effort.value = entry?.defaultEffort || "";
  }
  function updateModels() {
    const entry = engines.find((e) => e.id === engine.value);
    model.replaceChildren(...(entry?.models ?? []).map((m) => new Option(m.label || m.id, m.id)));
    updateEfforts();
  }
  engine.onchange = updateModels;
  model.onchange = updateEfforts;

  async function open() {
    if (dialog.open || getState()?.channel.endedAt == null) return;
    const version = ++generation;
    source = getState().channel.id;
    requestKey = crypto.randomUUID();
    engines = [];
    supervisor.hidden = existing.hidden = previous.hidden = true;
    submit.textContent = "Continue";
    error.textContent = "";
    status.textContent = "Checking for a handoff…";
    form.querySelector("[data-project]").textContent = getState().channel.title;
    form.querySelector("[data-summary]").textContent = "";
    submit.disabled = true;
    cancel.disabled = false;
    dialog.showModal();
    try {
      const preview = await api(`/channels/${source}/continue-preview`);
      if (generation !== version) return;
      form.querySelector("[data-summary]").textContent =
        `${preview.openTasksCount} open tasks · ${preview.activeDecisionsCount} active decisions`;
      const list = previous.querySelector("ul");
      list.replaceChildren();
      for (const child of preview.continuations ?? []) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = `#channel=${child.channelId}`;
        link.textContent = child.title;
        link.onclick = (event) => {
          if (sending) event.preventDefault();
          else dialog.close();
        };
        const state = child.archived ? "Archived" : child.endedAt != null ? "Ended" : "Active";
        item.append(link, document.createTextNode(` · ${state} · ${new Date(child.createdAt).toLocaleString()}`));
        list.append(item);
      }
      previous.hidden = !list.childElementCount;
      if (!previous.hidden) submit.textContent = "Create another channel";
      if (preview.hasHandoff) {
        existing.hidden = false;
        handoff.replaceChildren(...preview.handoffFiles.map((f) => new Option(f.relPath || f.title, f.id)));
        status.textContent = "The selected handoff will be copied into the new channel.";
      } else {
        supervisor.hidden = false;
        const available = await getEngines();
        if (generation !== version) return;
        engines = available.filter((e) => e.installed && !e.error && e.auth !== "required" && e.models?.length);
        if (!engines.length) throw new Error("No supervisor is available. Sign in to a supported CLI or add a handoff document to the source channel folder.");
        engine.replaceChildren(...engines.map((e) => new Option(e.label || e.id, e.id)));
        updateModels();
        status.textContent = "";
      }
      submit.disabled = false;
    } catch (err) {
      if (generation === version) { error.textContent = err.message; status.textContent = ""; }
    }
  }

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (sending || submit.disabled) return;
    sending = submit.disabled = cancel.disabled = true;
    error.textContent = "";
    const generate = !supervisor.hidden;
    status.textContent = generate ? "Generating the handoff and creating the new channel…" : "Copying the handoff and creating the new channel…";
    try {
      const choice = generate ? { engine: engine.value, model: model.value, effort: effort.value } : { handoffId: handoff.value };
      const result = await api(`/channels/${source}/continue`, { key: requestKey, ...choice });
      dialog.close();
      await onCreated(result.channelId);
    } catch (err) {
      error.textContent = err.message;
      status.textContent = "";
    } finally { sending = submit.disabled = cancel.disabled = false; }
  };
  return { open };
}
