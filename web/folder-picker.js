// Choose a project folder by browsing this computer's folders through Council's
// server: a web page can't ask the browser for a folder's full path.
export function createFolderPicker({ api }) {
  const dialog = document.createElement("dialog");
  dialog.id = "folder-picker";
  dialog.className = "channel-dialog folder-picker";
  dialog.setAttribute("aria-labelledby", "folder-picker-heading");
  dialog.innerHTML = `<form id="folder-picker-form"><h2 id="folder-picker-heading">Choose project folder</h2><label for="folder-picker-path">Folder</label><div class="folder-picker-row"><input id="folder-picker-path" autocomplete="off" spellcheck="false"><button type="button" id="folder-picker-go">Go</button></div><div class="folder-picker-row"><button type="button" id="folder-picker-up">↑ Up</button><button type="button" id="folder-picker-home">Home</button><select id="folder-picker-drive" aria-label="Drive" hidden></select></div><ul id="folder-picker-list" class="folder-picker-list" aria-label="Folders inside this one"></ul><p id="folder-picker-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" id="folder-picker-cancel">Cancel</button><button type="submit" class="primary">Choose this folder</button></div></form>`;
  document.body.append(dialog);
  const $ = (id) => dialog.querySelector(`#${id}`);
  let current = null, settle = null;
  const error = (text = "") => { $("folder-picker-error").textContent = text; $("folder-picker-error").hidden = !text; };
  async function show(path) {
    try {
      const listed = await api(`/folders?path=${encodeURIComponent(path || "")}`);
      current = listed; error();
      $("folder-picker-path").value = listed.path;
      $("folder-picker-up").disabled = !listed.parent;
      // Windows drives: pick one to open it; the current one is selected.
      const drive = $("folder-picker-drive");
      drive.hidden = !listed.drives?.length;
      // A network path is on no drive: say so rather than show the wrong one.
      const here = (listed.drives || []).find((root) => listed.path.toUpperCase().startsWith(root.toUpperCase()));
      drive.replaceChildren(...(here ? [] : [new Option("Drive…", "", true, true)]), ...(listed.drives || []).map((root) => new Option(`Drive ${root.slice(0, 2)}`, root)));
      if (here) drive.value = here;
      const list = $("folder-picker-list");
      list.replaceChildren();
      if (!listed.folders.length) {
        const empty = document.createElement("li");
        empty.className = "folder-picker-empty";
        empty.textContent = "No folders inside this one.";
        list.append(empty);
      }
      for (const folder of listed.folders) {
        const item = document.createElement("li"), open = document.createElement("button");
        open.type = "button"; open.textContent = `📁 ${folder.name}`;
        open.onclick = () => show(folder.path);
        item.append(open); list.append(item);
      }
      list.scrollTop = 0;
      return true;
    } catch (e) {
      error(e.message);
      return false;
    }
  }
  const finish = (value) => { const done = settle; settle = null; if (dialog.open) dialog.close(); done?.(value); };
  $("folder-picker-go").onclick = () => show($("folder-picker-path").value.trim());
  $("folder-picker-path").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); show($("folder-picker-path").value.trim()); } };
  $("folder-picker-up").onclick = () => current?.parent && show(current.parent);
  $("folder-picker-home").onclick = () => show(current?.home || "");
  $("folder-picker-drive").onchange = () => $("folder-picker-drive").value && show($("folder-picker-drive").value);
  $("folder-picker-cancel").onclick = () => finish(null);
  dialog.addEventListener("close", () => finish(null));
  $("folder-picker-form").onsubmit = (e) => { e.preventDefault(); finish(current?.path || null); };
  // Opens at the folder already typed, or the home folder; resolves to the chosen path or null.
  async function pick(start = "") {
    if (!(await show(start)) && start) {
      const reason = $("folder-picker-error").textContent;
      if (await show("")) error(`${reason}. Showing your home folder instead.`);
    }
    dialog.showModal();
    $("folder-picker-list").querySelector("button")?.focus();
    return new Promise((resolve) => { settle = resolve; });
  }
  // A Browse button that fills an input with the chosen folder.
  function attach(input, button) {
    button.onclick = async () => {
      const chosen = await pick(input.value.trim());
      if (chosen) { input.value = chosen; input.dispatchEvent(new Event("input", { bubbles: true })); }
      input.focus();
    };
  }
  return { pick, attach };
}
