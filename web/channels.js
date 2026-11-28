export function createChannelUI({
  api,
  node,
  toast,
  safely,
  renderMarkdown,
  getEngines,
  onListChanged,
}) {
  const $ = (id) => document.getElementById(id);
  let current = null,
    state = null,
    cursor = 0,
    generation = 0,
    loading = false,
    renameId = null,
    invite = null,
    catalog = [],
    sending = false,
    rosterKey = "";
  const drafts = new Map();
  $("collaboration").innerHTML = `
    <header class="channel-header"><div><div class="eyebrow">WORK CHANNEL</div><h1 id="channel-title"></h1><p id="channel-brief"></p></div><div class="channel-header-actions"><button type="button" id="channel-show-rail">Sidebar</button><button type="button" id="channel-invite">Invite existing agent</button><button type="button" id="channel-archive">Archive</button></div></header>
    <div class="channel-layout"><div class="channel-feed"><div class="channel-feed-note">Asynchronous project work · no rounds. You can see every message, including DMs.</div><p id="channel-error" role="alert" hidden></p><div id="channel-messages" role="log" aria-label="Channel activity" aria-live="polite"></div><form id="channel-composer"><div class="channel-recipient"><label for="channel-to">Send to</label><select id="channel-to"><option value="everyone">Everyone</option></select><span id="channel-dm-note">Broadcast to all agents</span></div><textarea id="channel-message" rows="2" maxlength="64000" placeholder="Give direction, share a decision, or ask for an update…" aria-label="Channel message" required></textarea><div class="channel-send-row"><small>Enter to send · Shift+Enter for a new line</small><button type="submit" id="channel-send" class="primary">Send</button></div></form></div><aside class="channel-team" aria-label="Project team"><div class="channel-team-heading"><h2>Who’s working on what</h2><span id="channel-agent-count"></span></div><p id="channel-project-path"></p><div id="channel-orchestrator"></div><button type="button" id="channel-launch">Launch orchestrator</button><div id="channel-agents"></div></aside></div>`;
  const dialogs = document.createElement("div");
  dialogs.innerHTML = `
    <dialog id="channel-create-dialog" class="channel-dialog" aria-labelledby="channel-create-heading"><form id="channel-create-form"><h2 id="channel-create-heading">New work channel</h2><p class="channel-help">Start empty. Invite agents from sessions already working on your project. Add an orchestrator whenever you need one. Agents keep their existing instructions; no persona or temperament is assigned.</p><label for="channel-create-title">Project name</label><input id="channel-create-title" maxlength="160" required placeholder="Website redesign"><label for="channel-create-brief">Project brief</label><textarea id="channel-create-brief" maxlength="12000" rows="4" placeholder="Goal, constraints, and what agents should coordinate on"></textarea><label for="channel-create-path">Project directory <small>(optional)</small></label><input id="channel-create-path" placeholder="Absolute project directory"><p class="channel-help">Shared context for joining agents. Each session keeps its own workspace access and permissions.</p><p id="channel-create-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="channel-create-dialog">Cancel</button><button type="submit" class="primary">Create channel</button></div></form></dialog>
    <dialog id="channel-invite-dialog" class="channel-dialog" aria-labelledby="channel-invite-heading"><h2 id="channel-invite-heading">Bring an existing agent</h2><p class="channel-help">Paste this prompt into Codex, Claude Code, Copilot, Vibe, or another agent session with shell access. No restart or MCP setup needed.</p><label for="channel-invite-url">Joining URL</label><input id="channel-invite-url" readonly><button id="channel-copy-url" type="button">Copy URL</button><label for="channel-invite-prompt">Ready-to-paste prompt</label><textarea id="channel-invite-prompt" rows="5" readonly></textarea><p class="channel-help">This URL grants channel membership. It works on this computer; remote sessions need a separately configured trusted connection. Human sees all DMs.</p><details><summary>Complete agent instructions</summary><pre id="channel-invite-instructions"></pre></details><div class="channel-dialog-actions"><button type="button" data-close="channel-invite-dialog">Close</button><button id="channel-copy-prompt" class="primary" type="button">Copy prompt</button></div></dialog>
    <dialog id="channel-rename-dialog" class="channel-dialog" aria-labelledby="channel-rename-heading"><form id="channel-rename-form"><h2 id="channel-rename-heading">Rename agent</h2><p class="channel-help">The agent receives a rename event and its current name with its next inbox check. Its identity and existing DMs stay intact.</p><label for="channel-new-name">First name</label><input id="channel-new-name" maxlength="40" required><p id="channel-rename-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="channel-rename-dialog">Cancel</button><button type="submit" class="primary">Save name</button></div></form></dialog>
    <dialog id="channel-launch-dialog" class="channel-dialog" aria-labelledby="channel-launch-heading"><form id="channel-launch-form"><h2 id="channel-launch-heading">Launch an orchestrator</h2><p class="channel-help">Creates one coordinator using an installed CLI and its account. It coordinates through the channel when you send direction or it receives a DM. No persona, temperament, rounds, or continuous inference. Coordination guidance can be customized in workspace Settings.</p><label for="channel-launch-name">First name <small>(optional)</small></label><input id="channel-launch-name" maxlength="40"><label for="channel-launch-engine">Tool</label><select id="channel-launch-engine" required></select><label for="channel-launch-model">Model</label><select id="channel-launch-model" required></select><label for="channel-launch-effort">Thinking level</label><select id="channel-launch-effort"></select><p id="channel-launch-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="channel-launch-dialog">Cancel</button><button type="submit" id="channel-launch-submit" class="primary">Launch orchestrator</button></div></form></dialog>
    <dialog id="channel-confirm-dialog" class="channel-dialog" aria-labelledby="channel-confirm-heading"><h2 id="channel-confirm-heading"></h2><p id="channel-confirm-description"></p><div class="channel-dialog-actions"><button type="button" data-close="channel-confirm-dialog">Cancel</button><button id="channel-confirm-action" type="button" class="danger">Confirm</button></div></dialog>`;
  document.body.append(dialogs);
  for (const button of dialogs.querySelectorAll("[data-close]"))
    button.onclick = () => $(button.dataset.close).close();
  async function confirmAction(title, description, action) {
    $("channel-confirm-heading").textContent = title;
    $("channel-confirm-description").textContent = description;
    $("channel-confirm-action").onclick = safely(async () => {
      $("channel-confirm-action").disabled = true;
      try {
        await action();
        $("channel-confirm-dialog").close();
      } finally {
        $("channel-confirm-action").disabled = false;
      }
    });
    $("channel-confirm-dialog").showModal();
  }
  function error(id, text = "") {
    $(id).textContent = text;
    $(id).hidden = !text;
  }
  function create() {
    $("channel-create-form").reset();
    error("channel-create-error");
    $("channel-create-dialog").showModal();
  }
  $("new-channel").onclick = create;
  for (const button of document.querySelectorAll("[data-new-channel]"))
    button.onclick = create;
  $("channel-create-form").onsubmit = async (e) => {
    e.preventDefault();
    const button = e.submitter;
    button.disabled = true;
    error("channel-create-error");
    try {
      const result = await api("/channels", {
        title: $("channel-create-title").value,
        purpose: $("channel-create-brief").value,
        ...($("channel-create-path").value.trim()
          ? { projectPath: $("channel-create-path").value.trim() }
          : {}),
      });
      $("channel-create-dialog").close();
      location.hash = `channel=${result.channel.id}`;
    } catch (e) {
      error("channel-create-error", e.message);
    } finally {
      button.disabled = false;
    }
  };
  async function refresh(id = current, epoch = generation) {
    if (!id || loading) return;
    loading = true;
    try {
      const result = await api(`/channels/${id}`);
      if (id !== current || epoch !== generation) return;
      state = result;
      renderState();
      let page;
      do {
        page = await api(`/channels/${id}/history?after=${cursor}`);
        if (id !== current || epoch !== generation) return;
        const feed = $("channel-messages"),
          bottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
        for (const event of page.events) appendEvent(event);
        cursor = page.cursor;
        if (bottom) feed.scrollTop = feed.scrollHeight;
      } while (page.hasMore);
      error("channel-error");
    } catch (e) {
      if (id === current && epoch === generation)
        error("channel-error", e.message);
    } finally {
      loading = false;
    }
  }
  function renderState() {
    const { channel, agents } = state,
      active = agents.filter((a) => !a.leftAt);
    $("channel-title").textContent = channel.title;
    $("channel-brief").textContent = channel.purpose;
    document.title = `${channel.title} · Work channel`;
    $("channel-project-path").textContent = channel.projectPath
      ? `Project: ${channel.projectPath}`
      : "";
    $("channel-agent-count").textContent = active.length;
    $("channel-archive").textContent = channel.archived ? "Reopen" : "Archive";
    $("channel-message").disabled = !!channel.archived;
    $("channel-send").disabled = !!channel.archived || sending;
    $("channel-invite").disabled = !!channel.archived;
    $("channel-launch").disabled =
      !!channel.archived ||
      active.some(
        (a) => a.managed && ["starting", "idle", "working"].includes(a.runtime),
      );
    const orchestrator = agents.find((a) => a.id === channel.orchestratorId);
    $("channel-orchestrator").textContent = orchestrator
      ? `${orchestrator.name} is orchestrating this project.`
      : "No orchestrator assigned. Work independently, assign a joined agent, or launch one.";
    const nextRosterKey = JSON.stringify({
      archived: channel.archived,
      role: channel.orchestratorId,
      agents: agents.map(({ lastSeen, ...a }) => ({
        ...a,
        stale: !a.managed && Date.now() - lastSeen > 300000,
      })),
    });
    if (nextRosterKey === rosterKey) return;
    rosterKey = nextRosterKey;
    const selected = $("channel-to").value;
    $("channel-to").replaceChildren(
      new Option("Everyone", "everyone"),
      ...agents.map((a) => {
        const option = new Option(
          `${a.name}${a.id === channel.orchestratorId ? " · orchestrator" : ""}${a.leftAt ? " · left" : ""}`,
          a.id,
        );
        option.disabled = !!a.leftAt;
        return option;
      }),
    );
    if ([...$("channel-to").options].some((o) => o.value === selected))
      $("channel-to").value = selected;
    updateRecipient();
    const list = $("channel-agents");
    list.replaceChildren();
    if (!active.length)
      list.append(
        node(
          "p",
          "This channel is empty. Copy the invitation into an agent session to bring it onto the project.",
          "channel-help",
        ),
      );
    for (const a of agents) {
      const card = node(
        "article",
        undefined,
        "channel-agent" + (a.leftAt ? " is-left" : ""),
      );
      const title = node("div", undefined, "channel-agent-title");
      title.append(node("strong", a.name));
      if (a.id === channel.orchestratorId)
        title.append(node("span", "Orchestrator", "channel-role"));
      card.append(
        title,
        node(
          "small",
          `${a.engine}${a.managed ? " · managed" : ""}${a.leftAt ? " · left" : a.runtime ? ` · ${a.runtime}` : ""}`,
        ),
      );
      const phase = a.leftAt
        ? "Left"
        : a.phase[0].toUpperCase() + a.phase.slice(1);
      card.append(
        node("p", a.work || "No work status posted yet.", "channel-work"),
        node(
          "small",
          `${phase} · updated ${new Date(a.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${Date.now() - a.lastSeen > 300000 && !a.leftAt && !a.managed ? " · last check-in over 5 minutes ago" : ""}`,
        ),
      );
      if (!a.leftAt && !channel.archived) {
        const actions = node("div", undefined, "channel-agent-actions");
        const dm = node("button", "DM");
        dm.type = "button";
        dm.setAttribute("aria-label", `DM ${a.name}`);
        dm.onclick = () => {
          $("channel-to").value = a.id;
          updateRecipient();
          $("channel-message").focus();
        };
        const rename = node("button", "Rename");
        rename.type = "button";
        rename.setAttribute("aria-label", `Rename ${a.name}`);
        rename.onclick = () => {
          renameId = a.id;
          $("channel-new-name").value = a.name;
          error("channel-rename-error");
          $("channel-rename-dialog").showModal();
        };
        const role = node(
          "button",
          a.id === channel.orchestratorId ? "Unassign" : "Make orchestrator",
        );
        role.type = "button";
        role.onclick = safely(async () => {
          await api(`/channels/${current}/orchestrator`, {
            agentId: a.id === channel.orchestratorId ? null : a.id,
          });
          await refresh();
        });
        const remove = node(
          "button",
          a.managed && ["starting", "idle", "working"].includes(a.runtime)
            ? "Stop"
            : "Remove",
        );
        remove.type = "button";
        remove.onclick = () =>
          confirmAction(
            `Remove ${a.name}?`,
            "This ends channel membership and stops its managed session, if any. An external agent process stays under its existing host’s control.",
            async () => {
              await api(`/channels/${current}/agents/${a.id}/remove`, {});
              await refresh();
            },
          );
        actions.append(dm, rename, role, remove);
        card.append(actions);
      }
      list.append(card);
    }
  }
  function updateRecipient() {
    const to = $("channel-to");
    $("channel-dm-note").textContent =
      to.value === "everyone"
        ? "Broadcast to all agents"
        : `DM to ${to.selectedOptions[0]?.textContent || "agent"} · visible to you`;
  }
  $("channel-to").onchange = updateRecipient;
  function appendEvent(e) {
    const feed = $("channel-messages"),
      p = e.payload;
    if (e.type === "message") {
      const article = node(
        "article",
        undefined,
        "channel-message" + (e.recipientId ? " is-dm" : ""),
      );
      article.dataset.eventId = e.id;
      const header = node("div", undefined, "channel-message-meta");
      header.append(
        node("strong", p.author),
        node("span", e.recipientId ? `DM → ${p.recipient}` : "Everyone"),
        node(
          "time",
          new Date(e.createdAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        ),
      );
      article.append(header, renderMarkdown(p.text));
      feed.append(article);
    } else {
      const descriptions = {
        "channel.created": () =>
          `Channel created. Invite existing agents to begin.`,
        "agent.joined": () => `${p.name} joined · ${p.engine}`,
        "agent.renamed": () =>
          `${p.oldName} is now ${p.name}. The agent is notified in its inbox.`,
        "agent.left": () => `${p.name} left the channel.`,
        "channel.orchestrator": () =>
          p.name
            ? `${p.name} is now the orchestrator.`
            : "Orchestrator role is unassigned.",
        "channel.archived": () =>
          p.archived ? "Channel archived." : "Channel reopened.",
        "agent.error": () => `Orchestrator error: ${p.message}`,
      };
      if (descriptions[e.type])
        feed.append(node("p", descriptions[e.type](), "channel-system-event"));
    }
  }
  $("channel-composer").onsubmit = async (e) => {
    e.preventDefault();
    if (sending || !current) return;
    const text = $("channel-message").value.trim();
    if (!text) return;
    const id = current,
      to = $("channel-to").value;
    sending = true;
    $("channel-send").disabled = true;
    try {
      await api(`/channels/${id}/messages`, {
        text,
        to,
        key: crypto.randomUUID(),
      });
      drafts.delete(id);
      if (current === id) {
        $("channel-message").value = "";
        await refresh();
        $("channel-messages").scrollTop = $("channel-messages").scrollHeight;
      }
      void onListChanged();
    } catch (e) {
      error("channel-error", e.message);
    } finally {
      sending = false;
      if (current === id)
        $("channel-send").disabled = !!state?.channel.archived;
    }
  };
  $("channel-message").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("channel-composer").requestSubmit();
    }
  };
  $("channel-show-rail").onclick = () => {
    document.body.classList.remove("rail-collapsed");
    try {
      localStorage.setItem("council-rail-collapsed", "0");
    } catch {}
  };
  $("channel-rename-form").onsubmit = async (e) => {
    e.preventDefault();
    e.submitter.disabled = true;
    try {
      await api(`/channels/${current}/agents/${renameId}/rename`, {
        name: $("channel-new-name").value,
      });
      $("channel-rename-dialog").close();
      await refresh();
    } catch (e) {
      error("channel-rename-error", e.message);
    } finally {
      e.submitter.disabled = false;
    }
  };
  $("channel-invite").onclick = safely(async () => {
    invite = await api(`/channels/${current}/invite`);
    $("channel-invite-url").value = invite.url;
    $("channel-invite-prompt").value = invite.prompt;
    $("channel-invite-instructions").textContent = invite.instructions;
    $("channel-invite-dialog").showModal();
  });
  $("channel-copy-url").onclick = safely(async () => {
    await navigator.clipboard.writeText(invite.url);
    toast("Joining URL copied.");
  });
  $("channel-copy-prompt").onclick = safely(async () => {
    await navigator.clipboard.writeText(invite.prompt);
    toast("Agent prompt copied.");
  });
  $("channel-archive").onclick = () =>
    confirmAction(
      state.channel.archived ? "Reopen channel?" : "Archive channel?",
      state.channel.archived
        ? "Agents can post and work in this channel again."
        : "History stays available. Managed coordination stops; agents cannot post until you reopen.",
      async () => {
        await api(`/channels/${current}/archive`, {
          archived: !state.channel.archived,
        });
        await refresh();
        await onListChanged();
      },
    );
  function renderEfforts() {
    const m = catalog
      .find((e) => e.id === $("channel-launch-engine").value)
      ?.models.find((m) => m.id === $("channel-launch-model").value);
    $("channel-launch-effort").replaceChildren(
      new Option("Default", ""),
      ...(m?.efforts || []).map((e) => new Option(e, e)),
    );
  }
  function renderModels() {
    const engine = catalog.find(
      (e) => e.id === $("channel-launch-engine").value,
    );
    $("channel-launch-model").replaceChildren(
      ...(engine?.models || []).map((m) => new Option(m.label || m.id, m.id)),
    );
    renderEfforts();
    $("channel-launch-submit").disabled = !engine?.models?.length;
  }
  $("channel-launch-engine").onchange = renderModels;
  $("channel-launch-model").onchange = renderEfforts;
  $("channel-launch").onclick = safely(async () => {
    $("channel-launch-form").reset();
    error("channel-launch-error");
    $("channel-launch-dialog").showModal();
    $("channel-launch-submit").disabled = true;
    try {
      catalog = (await getEngines()).filter(
        (e) =>
          e.installed && !e.error && e.auth !== "required" && e.models?.length,
      );
      $("channel-launch-engine").replaceChildren(
        ...catalog.map((e) => new Option(e.label, e.id)),
      );
      renderModels();
      if (!catalog.length)
        error(
          "channel-launch-error",
          "No usable tool found. Install or sign in to a supported CLI, then refresh tool detection on the home page.",
        );
    } catch (e) {
      error("channel-launch-error", e.message);
    }
  });
  $("channel-launch-form").onsubmit = async (e) => {
    e.preventDefault();
    $("channel-launch-submit").disabled = true;
    error("channel-launch-error");
    try {
      await api(`/channels/${current}/launch`, {
        engine: $("channel-launch-engine").value,
        model: $("channel-launch-model").value,
        effort: $("channel-launch-effort").value,
        ...($("channel-launch-name").value.trim()
          ? { name: $("channel-launch-name").value.trim() }
          : {}),
      });
      $("channel-launch-dialog").close();
      await refresh();
    } catch (e) {
      error("channel-launch-error", e.message);
    } finally {
      $("channel-launch-submit").disabled = false;
    }
  };
  setInterval(() => void refresh(), 2500);
  return {
    async select(id) {
      if (current) drafts.set(current, $("channel-message").value);
      current = id;
      generation++;
      cursor = 0;
      state = null;
      rosterKey = "";
      $("collaboration").hidden = !id;
      if (!id) return;
      $("channel-title").textContent = "Loading channel…";
      $("channel-brief").textContent = "";
      $("channel-agents").replaceChildren();
      $("channel-messages").replaceChildren();
      $("channel-message").value = drafts.get(id) || "";
      // A previous request may still be finishing; its generation guard discards it.
      while (loading) await new Promise((r) => setTimeout(r, 30));
      await refresh(id, generation);
    },
    renderList(channels, query) {
      $("channel-total").textContent = channels.length;
      const list = $("channel-list");
      list.replaceChildren();
      if (!channels.length)
        list.append(
          node(
            "p",
            query ? "No matching channels." : "Bring existing agents together.",
            "rail-empty",
          ),
        );
      for (const c of channels) {
        const link = node(
          "a",
          undefined,
          "room-link channel-link" + (c.id === current ? " active" : ""),
        );
        link.href = `#channel=${c.id}`;
        link.append(
          node("span", "#", "channel-hash"),
          node("div", undefined, "room-link-body"),
        );
        link.lastChild.append(
          node("strong", c.title),
          node(
            "small",
            c.archived
              ? "Archived"
              : `${c.agentCount} agent${c.agentCount === 1 ? "" : "s"} · no rounds`,
          ),
        );
        list.append(link);
      }
    },
  };
}
