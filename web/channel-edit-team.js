// Edit team: one window listing every member on the team, with its terminal,
// closing its session, its setup, and taking it off the team, plus Add member.
// It only gathers controls the team panel and terminal already have.
import { editTeamRows, seatIdentity } from "./channel-team.js";
import { runLine, YOLO_WARNING } from "./channel-setup.js";

export function createEditTeamUI({ node, getState, canStart, removeMember, teamUI, terminalUI, setupUI }) {
  const $ = (id) => document.getElementById(id);
  const holder = document.createElement("div");
  holder.innerHTML = `<dialog id="edit-team-dialog" class="channel-dialog edit-team" aria-labelledby="edit-team-heading"><button type="button" class="channel-dialog-x" data-close="edit-team-dialog" aria-label="Close" title="Close">×</button><h2 id="edit-team-heading">Edit team</h2><p class="channel-help">Open a member's terminal, close its session, change its setup, or take it off the team.</p><p class="setup-warning" role="note">${YOLO_WARNING}</p><ul id="edit-team-list" class="edit-team-list"></ul><div class="channel-dialog-actions"><button type="button" id="edit-team-add">Add member…</button><button type="button" class="primary" data-close="edit-team-dialog">Done</button></div></dialog>`;
  document.body.append(...holder.children);
  const dialog = $("edit-team-dialog");
  for (const button of dialog.querySelectorAll("[data-close]")) button.onclick = () => dialog.close();
  $("edit-team-add").onclick = () => void teamUI.open();
  let key = "";

  function rows() {
    const state = getState();
    return editTeamRows(state?.agents, state?.seats, { canStart, runText: (seat) => runLine(seat.run)?.text || "" });
  }

  function row({ seat, agent, name, state, actions }) {
    const item = node("li", undefined, "edit-team-row");
    const who = node("div", undefined, "edit-team-who");
    who.append(node("strong", name), node("small", seat ? seatIdentity(seat) : [agent.engine, agent.model].filter(Boolean).join(" · ")), node("small", state, "edit-team-state"));
    const buttons = node("div", undefined, "edit-team-actions");
    const button = (text, label, onclick) => {
      const b = node("button", text); b.type = "button"; b.setAttribute("aria-label", label); b.onclick = onclick;
      buttons.append(b);
    };
    for (const action of actions) {
      if (action === "terminal") button("Open terminal", `Open ${name}'s terminal`, () => { dialog.close(); void terminalUI.open(seat.id); });
      if (action === "close") button("Close session", `Close ${name}'s session`, () => terminalUI.closeSession(seat.id));
      if (action === "start") button(seat.run ? "Start again" : "Start", `Start ${name}`, () => void setupUI.startOne(seat));
      if (action === "edit") button("Edit", `Edit ${name}`, () => teamUI.open(seat));
      if (action === "remove") {
        const stop = agent?.managed && ["starting", "idle", "working"].includes(agent.runtime);
        button(stop ? "Stop" : "Remove from team", `${stop ? "Stop" : "Remove"} ${name}${stop ? "" : " from the team"}`, () => agent ? removeMember(agent, seat) : teamUI.retire(seat));
      }
    }
    item.append(who, buttons);
    return item;
  }

  function render() {
    if (!dialog.open) return;
    const list = rows();
    const next = JSON.stringify(list.map((r) => [r.seat?.id, r.seat?.version, r.seat?.terminal?.status, r.seat?.run?.state, r.agent?.id, r.agent?.runtime, r.name, r.state, r.actions]));
    if (next === key) return;
    key = next;
    $("edit-team-list").replaceChildren(...(list.length ? list.map(row) : [node("li", "Nobody is on the team yet. Add a member to start.", "edit-team-empty")]));
  }

  function open() {
    key = "";
    dialog.showModal();
    render();
  }

  return { open, render };
}
