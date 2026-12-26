// The Roles field in Edit identity: names separated by commas.
export const parseRoleList = (text = "") => String(text ?? "").split(",").map((r) => r.trim()).filter(Boolean);

// The Edit identity roles field, checked with the server's rules so a bad list
// stops the whole save instead of saving only the identity half.
export function validateRoles(roles = []) {
  const seen = new Set(), kept = [];
  for (const role of roles.map((r) => r.trim().replace(/ {2,}/g, " ")).filter(Boolean)) {
    if (role.length > 40) return "A role is a short label, at most 40 characters";
    if (["orchestrator", "team lead"].includes(role.toLowerCase())) return `"${role}" is a role the channel assigns by itself`;
    if (!seen.has(role.toLowerCase())) { seen.add(role.toLowerCase()); kept.push(role); }
  }
  return kept.length > 2 ? "An agent can have up to 2 roles" : "";
}

const suggestions = [
  "Builder", "UX/Front-end Developer", "Data/Backend Developer", "Review & QA",
  "Research & Design", "Researcher", "Product & Requirements", "UX Designer",
  "Architect", "DevOps", "Data Analyst", "Writer", "Editor",
];

// Keep a saved custom label (including its spelling) in its own menu. Only
// exclude the other role on this member. Two workers may share any specialty.
export function roleChoices(roles, index) {
  const current = roles[index], other = roles[1 - index]?.toLowerCase();
  const choices = suggestions.filter(role => role.toLowerCase() !== other);
  if (current && !choices.includes(current)) {
    const match = choices.findIndex(role => role.toLowerCase() === current.toLowerCase());
    if (match < 0) choices.unshift(current);
    else choices[match] = current;
  }
  return choices;
}

export function setupRolePicker(node, { id, title, roles, save }, index) {
  const select = node("select", undefined, index ? "wh-second-role" : "wh-first-role");
  select.id = id;
  select.setAttribute("aria-label", `${index ? "Second" : "First"} role for ${title}`);
  const current = roles[index] || "";
  const empty = roles.length === 2 ? "Remove this role" : index ? "+ Add role" : "No role";
  const custom = new Option("Custom role…");
  select.add(new Option(empty, ""));
  for (const label of roleChoices(roles, index)) select.add(new Option(label, label));
  select.add(custom);
  select.value = current;
  select.title = current || (index ? "Add a second role" : "Choose a role");
  select.onchange = () => {
    if (select.selectedOptions[0] === custom) {
      select.value = current;
      editRoles(node, id, title, roles, save, index);
      return;
    }
    const next = [...roles];
    next[index] = select.value;
    save(next.filter(Boolean));
  };
  return select;
}

// Live roster, including invited sessions. Custom roles in setup use the
// same editor and validation.
export function primaryRolesButton(node, { id, title, roles, save, compact = false }) {
  const button = node("button", undefined, "wh-role");
  button.id = id;
  button.type = "button";
  button.title = "Edit primary roles";
  button.setAttribute("aria-label", `Edit primary roles for ${title}, ${roles.join(", ") || "none"}`);
  button.setAttribute("aria-haspopup", "dialog");
  button.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="m2 11 9-9a1.5 1.5 0 0 1 2 0l1 1a1.5 1.5 0 0 1 0 2l-9 9-4 1zM9 4l3 3"/></svg>';
  button.prepend(node(compact ? "span" : "strong", roles.join(" · ") || "Add roles"));
  button.onclick = () => editRoles(node, id, title, roles, save);
  return button;
}

function editRoles(node, id, title, roles, save, index = 0) {
  const editor = node("dialog", undefined, "channel-dialog work-modal");
  editor.id = "wh-roles";
  editor.setAttribute("aria-labelledby", "wh-roles-title");
  editor.innerHTML = `
  <form id="wh-roles-form">
    <div><div class="work-label" id="wh-roles-member"></div><h2 id="wh-roles-title">Primary roles</h2></div>
    <p class="work-note">Choose up to two or leave both blank. The orchestrator considers roles, model, thinking level and workload. You and the orchestrator can assign work outside these roles.</p>
    <label>First role<input id="wh-role-first" maxlength="40" autocomplete="off" placeholder="e.g. Builder"></label>
    <label>Second role<input id="wh-role-second" maxlength="40" autocomplete="off" placeholder="e.g. Accessibility"></label>
    <div id="wh-roles-error" role="alert" hidden></div>
    <div class="channel-dialog-actions"><button type="button" id="wh-roles-clear" class="work-link">Clear roles</button>
      <button type="button" id="wh-roles-cancel">Cancel</button>
      <button type="submit" class="primary">Save roles</button></div>
  </form>`;
  const field = (id) => editor.querySelector("#wh-" + id);
  field("roles-member").textContent = title;
  const first = field("role-first"), second = field("role-second"), error = field("roles-error");
  first.value = roles[0] || "";
  second.value = roles[1] || "";
  const form = field("roles-form");
  const report = (text) => {
    error.textContent = text;
    error.hidden = !text;
  };
  form.oninput = () => report("");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    const labels = [first, second].flatMap((input) => parseRoleList(input.value)).map((s) => s.replace(/ {2,}/g, " "));
    const problem = validateRoles(labels);
    if (problem) return report(problem);
    const unique = labels.filter((label, i) => labels.findIndex((l) => l.toLowerCase() === label.toLowerCase()) === i);
    form.inert = true;
    try {
      if (JSON.stringify(unique) !== JSON.stringify(roles)) await save(unique);
      editor.close();
    } catch (e) {
      report(e.message);
    } finally { form.inert = false; }
  };
  field("roles-cancel").onclick = () => editor.close();
  field("roles-clear").onclick = () => {
    first.value = second.value = "";
    report("");
    first.focus();
  };
  editor.oncancel = (event) => { if (form.inert) event.preventDefault(); };
  editor.onclose = () => {
    editor.remove();
    // Saving can redraw the roster and replace the original trigger.
    if (document.activeElement === document.body) document.getElementById(id)?.focus({ preventScroll: true });
  };
  document.body.append(editor);
  editor.showModal();
  (index ? second : first).select();
}
