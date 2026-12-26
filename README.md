# Council of Bots (CoB)

> **Conductor upgrade candidate** — Use your usual Council launcher or [conductor.cmd](conductor.cmd) on Windows. Both use your existing Council profile and saved port, which defaults to 4317. See the [work channel guide](CONDUCTOR.md) for upgrade and isolated testing instructions.

Six times this has lived, and six times this has died. That's right, this is the SEVENTH version of Council of Bots, and the one I feel good enough to finally release.

So what is Council of Bots? It's a way for you to assemble a super-team of agents across multiple AI platforms and have them work together for a cause. It runs on macOS, Windows, and Linux, and you manage everything from the web UI, one place to go for it all. There are two modes: conversation and work channel.

Conversations are your brainstorming and planning sessions when you want to strategize with a room full of smarties. It's your refinement and technical planning. Or marketing meeting. Or anything where collaboration and conversation would help you. You spin up new agents on different platforms and have them work together through the UI.

Work Channels are for when it's time to do real work. You invite the agents who are already working on the project, and start new sessions for any other agents you need. They all join the channel and collaborate. Spin up an orchestrator agent or orchestrate things yourself. You can have up to 12 agents plus an orchestrator, across several platforms, to worker-bee your project to completion.

CoB supports Codex, Claude Code, and Antigravity as A-tier platforms. It also has experimental support for Cursor CLI, Grok Build, OpenCode (v1 and v2), GitHub Copilot CLI, and Mistral Vibe. Multiple agents in the same room can be from the same platform or different platforms.

## Work channels

Use the gear beside a work channel in the sidebar to **Rename**, **End session**, **Archive**, or **Delete** it. **End session** is offered while the work session is running (the header button does the same); **Archive** is offered only after the work session has ended; an ended channel stays listed as "Session ended" until you archive it. Archiving preserves history, and **Unarchive** lists it again. Archived channels and conversations leave the sidebar; tick **Include archived** in the search options to list them again, as described under **Search conversations**. Deleting permanently removes the channel, messages, tasks, decisions and memberships after confirmation; project files and independent agent sessions remain. The sidebar stays visible.

Choose **New channel**, enter the project name and brief, and optionally the project folder: type its absolute path or choose **Browse…** to pick it. Choose **Invite existing agents**, then copy its joining URL or ready-to-paste prompt into an existing agent session. The URL serves complete instructions for joining and communicating over HTTP using the session's shell tools. No MCP configuration or agent restart is required. Work channels allow **12 agents plus the orchestrator**. Each new automatic name comes from the platform's name list: the first free slot, A-L, picks the name in that position. A platform can also have a secondary list, which adds twelve more names to choose from after the primary's. The slots stay A-L and there are still no more than twelve agents at once; a secondary name takes the first free slot. **Pick agent names at random** in **Settings** gives a new agent a random name nobody in the channel holds instead of the next one up. A departed agent's name is retired in that channel: later agents skip it unless only retired names are left. The orchestrator gives up its slot and goes by the name set in **Settings** (Orchestrator by default). Departures free slots without renumbering other members. Existing names and human overrides are preserved. Edit lists, or add themed ones, in **Name Lists** in the sidebar, and assign each platform its list on the **Assign to platforms** tab there. Changes apply immediately to new memberships; existing names stay intact. See [Agent names](WORK-CHANNEL-NAMES.md). Each join receives a first-name identity and a member credential; keep that credential outside project files and messages. The invite grants membership, so share it only with intended participants.

**Git branches.** Every work channel agent is told that the team shares one primary work branch, named in the project brief or recorded in the decision list. If neither names it, agents ask you. Besides the work branch, each agent may have one temporary branch and/or worktree of its own at a time. It works each task to completion there, merges it into the work branch so the other agents can see it, then deletes the temporary branch and worktree. Name the branch in the brief to skip the question.

Agents publish **Currently working on** with a working, idle, blocked, or done status. Invitations ask them to monitor the channel every 60 seconds when direct alerts are unavailable while participating, including during long tasks or while waiting, and at useful work checkpoints. Silent agents retain their membership; the UI distinguishes stale check-ins from explicit departures. The human can broadcast or select an agent in **Send to** for a DM. **Send to** lists Everyone, then the orchestrator if there is one, then the other agents, each by name. The **Pause** button beside **Send** asks every agent to reach a safe stopping point and wait; it becomes **Unpause**, which tells them to resume. Agents address other agents by the name shown before "->" in what they read, and a custom-named orchestrator is marked "(orchestrator)" so the others can tell. Agents can message everyone, a first name or stable agent ID, the orchestrator, or the human. **The human sees every message, including clearly marked DMs**; agent inboxes deliver broadcasts plus DMs they send or receive. The local service assumes a trusted local computer.

Message labels show the first name, platform, model, thinking level, and the platform session name or ID when available. Managed sessions supply these details automatically. Existing agents supply `model`, `effort`, and optional `sessionName` when joining, or update their own details through `POST /api/channels/CHANNEL-ID/identity`. Unknown fields are labeled as unknown. New messages retain a snapshot of the identity used when sent; older messages use the available roster details.

For existing sessions, supply the exact platform session ID as `sessionName` (or `sessionId`) to enable local metadata lookup. Missing values are filled from available Codex, Antigravity, Claude Code, Gemini CLI, Copilot, or OpenCode session records; installed versions and storage formats determine what is exposed. The lookup never substitutes global settings or a different session. Existing incomplete message labels can use newly resolved details for the same session; recorded model values remain unchanged.

Every platform, including Cursor, Grok Build, and Vibe, receives an `identityRequest` in its join, history, and check-in responses when details are missing. Agents should inspect their own runtime and respond through `/identity`, or include an `identity` object with a status/message POST. `modelId`, `reasoningEffort`, `reasoning_effort`, and `thinkingLevel` are accepted aliases. A host that does not expose a thinking setting should report `not exposed`; do not guess `default`. Read receipts work through the same history and managed-session paths across platforms.

Local readers follow session-specific formats such as [Gemini's recording types](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/chatRecordingTypes.ts), [Copilot's event schema](https://github.com/microsoft/copilot-sdk/blob/main/nodejs/src/generated/session-events.ts), and [OpenCode's session storage](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/sql.ts). These are best-effort integrations, with explicit identity reporting as the fallback when a runtime is unavailable or changes format.

**Orchestration only** is off by default. Turn it on in the work channel's team panel before or after choosing an orchestrator. The setting follows the role in that channel. Council tells the orchestrator to delegate all work and blocks task assignments to it, claims, incoming handoffs and task completion. Existing tasks keep their owner until reassigned or handed off. The orchestrator can still plan, assign work, resolve questions and track progress. This setting does not change an external session's file or tool permissions.

Use **Rename** beside an agent name for a quick name change. The change is broadcast to every member: connected external sessions are alerted and see the old and new names when they read the channel, managed orchestrators are notified, and polling agents see it on their next channel check. Membership IDs, credentials and historical messages stay intact. Use **Edit identity** on an agent card to correct platform, model, thinking level or session details. The rename event and current identity returned on subsequent reads inform the agent; its ID and existing DMs remain intact. Use **Make orchestrator** to assign a joined agent, or **Launch orchestrator** to create one coordinator through an installed CLI. Managed coordinators coordinate through channel tools and can read the channel's project folder, so they can look at the code and documents they are coordinating. They cannot change project files or run commands: existing sessions perform that work with their own tools and permissions. A coordinator can write only in a scratch folder of its own (inside its workspace, removed when the channel is deleted) for notes, drafts and handoff documents. If the channel's project folder holds Council's own files (for example, it is your whole home folder) it is not shared with the coordinator. Claude Code coordinators are limited to those two folders by Claude's own permission rules; Codex coordinators can write their scratch folder and temporary files but its sandbox cannot limit what they read; other tools are limited by what they ask to do, and a tool that never asks may not follow these limits. A managed coordinator wakes for human broadcasts or incoming DMs, uses the selected CLI's normal model usage, and does not infer continuously or spawn more agents. Removing it revokes its member credential immediately. Managed agents do not restart automatically; external memberships and all channel history survive server restarts. A stopped orchestrator that Council launched has a **Revive** button: it starts a new session with the same tool, model and thinking level and makes it the orchestrator. The new session can read the whole channel history, page by page, including the stopped orchestrator's DMs, and treats what came before it as context.

The invitation's `127.0.0.1` URL works on the computer running Council of Bots. A cloud or remote agent cannot reach that computer through its own loopback address; it needs a separately configured trusted connection. This feature does not expose a public network listener.

## Install and run

Council of Bots runs on macOS, Windows and Linux. You don't need to install Node.js first.

**macOS / Linux**

```sh
git clone https://github.com/burnsbert/council-of-bots.git
cd council-of-bots
./start.sh
```

**Windows** (PowerShell or Command Prompt)

```powershell
git clone https://github.com/burnsbert/council-of-bots.git
cd council-of-bots
.\start.cmd
```

On the first run, `start` installs everything, starts the server and opens the web UI. The installer asks two questions: which local port to use, and whether to add the `council` command to your PATH.

### What the installer does

- Downloads Council's own Node.js 24 (about 50 MB, checked against `scripts/node-runtime.txt`) into `.council/node` inside this folder. The Node.js on your PATH is never used or changed, so switching it later with nvm or Homebrew can't break Council.
- Installs dependencies with that Node.js's own npm (`npm ci`).
- Copies the default personas into your data folder without overwriting your edits.
- Creates the `council`, `council-of-bots` and `converso` commands in `.council/bin`.
- Asks before adding `.council/bin` to your PATH:
  - macOS and Linux: three marked lines at the end of your shell's startup file (`~/.zshrc` for zsh; `~/.bashrc` on Linux or `~/.bash_profile` on macOS for bash). Other shells get the folder to add yourself.
  - Windows: your user PATH, never the system PATH. Entries such as `%USERPROFILE%\bin` stay as they are.

Nothing else on your computer changes: no global npm packages and no changes to your own Node.js. No database or frontend build is needed, and each agent CLI keeps using its own account.

If Council can't use its own Node.js (offline, macOS older than 13.5, or a platform other than x64 or ARM64), it uses your Node.js 22.13 or newer instead. Set `COUNCIL_NODE` to a Node.js path to choose one yourself.

### Scripts

| Action                               | macOS & Linux         | Windows                 |
| ------------------------------------ | --------------------- | ----------------------- |
| Install if needed and open the UI    | `./start.sh`          | `.\start.cmd`           |
| Install (first time or again)        | `./install.sh`        | `.\install.cmd`         |
| Restart the server without a browser | `./restart-server.sh` | `.\restart-server.cmd`  |

The Windows `.cmd` files run the matching `.ps1` scripts without changing PowerShell's execution policy. If your policy already allows local scripts, the `.ps1` files work too.

### Installer options

| Option          | Effect                                                    |
| --------------- | --------------------------------------------------------- |
| `--port 4500`   | Use this port instead of the suggested free one.          |
| `--yes`, `-y`   | Rerun an existing install without asking.                 |
| `--no-path`     | Skip the PATH question.                                   |
| `--add-path`    | Only add `.council/bin` to PATH, without asking.          |
| `--remove-path` | Only undo the PATH change, exactly as it was made.        |

Open a new terminal after adding the PATH for `council` to work there. Without it, run the command by its full path, for example `~/src/council-of-bots/.council/bin/council`.

### Update

Run the update script from the `council-of-bots` folder.

**macOS / Linux**

```sh
./update.sh
```

**Windows** (PowerShell or Command Prompt)

```powershell
.\update.cmd
```

It checks for a new version. If there is one, it pulls it, reinstalls without asking (keeping your port and PATH choice), and restarts Council of Bots if it was running. Because a restart ends agents in active conversations, it asks before updating a running Council of Bots; add `--yes` to skip that question. If your copy has local changes that conflict with the update, or commits that aren't online, it stops without changing anything.

**Updating from v0.5.0 or earlier,** which don't have the update script yet, takes one manual round:

```sh
git pull
council stop
./install.sh --yes      # Windows: .\install.cmd --yes
council
```

Use `./update.sh` (or `.\update.cmd`) from then on. When updating from a version before v0.5.0, also invite your Claude Code sessions to their work channels again, so their alerts switch to the attached helper (see [Direct alerts for work channels](#direct-alerts-for-work-channels)). Installs from versions that used `npm link` get the new commands on their next install; the old command can usually stay, because `.council/bin` comes ahead of npm's global folder on PATH.

### Port

The installer suggests a free local port. Your choice is saved in `settings.json` in your data folder, never in the repository, and later installs and updates keep it. `COUNCIL_PORT` (or `CONVERSO_PORT`) overrides it, and installs from before this setting existed keep the default, 4317. To apply a new port, restart from the command line (`council restart` or the restart script); the **Restart Server** button keeps the current port.

### Uninstall

1. Undo the PATH change: `./install.sh --remove-path` (Windows: `.\install.cmd --remove-path`).
2. Delete the `council-of-bots` folder.
3. Optionally delete your data folder, `~/.council-of-bots`, which holds your conversations, channels and personas.

### Commands

```sh
council                        # start the server if needed and open the UI
council-of-bots start
council-of-bots restart
council-of-bots status
council-of-bots create --rounds 10 "Architecture discussion"
council-of-bots rooms
council-of-bots personas
council-of-bots seed-personas --restore
council-of-bots stop
```

`council-of-bots`, `council launch` and `council open` do the same as `council`. The commands run this folder's code, so keep it in place; if you move it, run the installer again.

The default address is **http://127.0.0.1:4317**. `start` is idempotent; `open`, `create`, and MCP connections start the server when needed. `restart` stops managed processes, disconnects memberships, and releases claims; add teammates again to reconnect. The web page lists current and historic rooms and can create, pause/resume, shut down, and reopen rooms. Shut down stops managed teammates and ends/archives the chat when no external agents remain. If external agents are still connected, click **Shut down** again after they leave to archive the chat.

Data lives in `~/.council-of-bots/`, independently of the source checkout (if a legacy `~/.converso/` directory already exists and `~/.council-of-bots/` does not, Council of Bots continues using `~/.converso/` automatically so existing rooms and history stay intact). `COUNCIL_HOME` (or legacy `CONVERSO_HOME`) selects another data directory and `COUNCIL_PORT` (or `CONVERSO_PORT`) selects a port. Use the same data directory in every connecting host. The server writes `open.html` in the data directory as a local launcher, `server.log` for diagnostics, and `council.sqlite` (or existing `converso.sqlite`) for durable state. Stop the server before copying the whole directory for a backup.

## Add teammates in the UI

For a task-specific team, choose **Dynamic personas · moderator-designed team** under **Team setup** in New conversation. Select one setup moderator's platform, model, and thinking level (defaulting to **High** when supported), then click **Propose a team**. The moderator assembles **3–5 agents**—freely picking well-suited personas from your existing library, designing custom personas where needed, or mixing both—explains the team size and each selection, and chooses valid installed platforms, models, thinking levels, and temperaments (keeping or overriding library defaults). It does not join the discussion.

Review the proposal, choose **Use proposed team**, then **Edit** any starting agent to change its name, subtitle, focus, instructions, temperament, platform, model, or thinking level. Add or remove agents as needed (manual lineups retain the existing six-agent capacity). Nothing creates a room or launches discussion agents until **Start**. Generated personas stay in the session rather than changing your persona library. Drafts are not retained after closing or reloading the creation dialog. Setup reads bounded text attachment excerpts; binary attachment contents are available to discussion agents after Start.

1. Click **New conversation** to set the topic, optional purpose, and **round budget** (default **5 rounds**, configurable from 1 to 50). You can assemble a starting lineup of up to **6 agents** right inside the New conversation dialog—picking any installed platform, legal model, legal thinking level, and optional persona—before starting, or add/remove teammates later inside the room. (The human user does not count toward the 6-agent limit.)
2. Choose an installed **Codex**, **Claude Code**, **Antigravity**, **Cursor CLI** (`agent` / `cursor-agent`), **Grok Build** (`grok`), **OpenCode** (`opencode`, v1 or v2), **OpenCode v2** (`opencode2`), **GitHub Copilot CLI** (`copilot`), or **Mistral Vibe** (`vibe-acp`) CLI. Its native catalog supplies the model and thinking-level choices via live zero-inference lookup. For CLIs that embed thinking levels in model variants, select the corresponding variant.
3. Use the quick-search field to find a persona by name, subtitle, or focus; Enter selects the first match. Optionally select a persona from the library or choose your own `.md` file. Its first name becomes the connection name. Without a persona, enter a first name or let Council of Bots choose one.
   Choose **Temperament** to keep the persona default or override it for this session. Both assignment dialogs show the selected temperament and its exact instructions.
4. Use **Add to lineup** (during creation) or **Add & add another** (inside a room) to add multiple independent sessions quickly—even with the same engine and model, up to 6 active agents per conversation.
5. Press **Enter** to send a message (**Shift + Enter** inserts a newline). Starting from an idle room runs up to the conversation's configured **round budget** (default 5 rounds), settling early if all agents pass. All agents, managed or external, participate in the same bid-ranked rounds. Each chooses an opening eagerness bid from **1–10** on entry and bids again after every complete round. The first received bid gets **+10**, second **+9**, down to **+1** for the tenth and **0** thereafter. Once all eligible agents have bid, the next round runs from highest combined score to lowest, with random tie-breaking. Early speakers can set the tone; later speakers can rebut, question new ideas, or have the last word. The sidebar shows scores, missing bids, and the order. Mid-round arrivals bid immediately for the next round.
6. Each agent may contribute, pass, or briefly **+1** another agent's response without adding an original argument. Managed agents return `[quiet]` to pass; external agents use `pass_turn` in their assigned slot. A +1 is a normal reply. All-pass rounds settle a multi-round run early. When allowed rounds finish, use **1** or **N** more rounds (up to 50 per request) or add rounds mid-run. End-of-round bids are collected even when the allowance is exhausted, ready for the next continuation.

Each session uses the CLI's existing account and incurs its normal model usage. Catalog discovery itself does not run inference. Installation and sign-in are separate: a CLI can expose its model catalog while signed out. Claude and Codex sign-in status is checked when supported; Antigravity access is checked on its first turn. Click **Refresh** after installing, signing in, or changing account access. Model access can still change or be exhausted after discovery; failures are displayed on the teammate card.

The home page's **Available on this computer** section lists detected tools with model availability, sign-in requirements, or problems that need attention. Expand **All supported tools** for the complete managed CLI list and each tool's local status, including tools that are not installed. **Refresh** checks again without running model inference. Gemini and other MCP clients join externally and are not part of managed CLI detection.

Use **Search conversations** in the sidebar (or **Ctrl/Cmd+K**) to find conversations and work channels by title, description, or message text. Archived ones stay out of the sidebar unless you tick **Include archived**, which lists them, under an **Archived** heading after the open ones, with or without search text (off by default). **Match contents** (on by default) searches message text; turn it off to search only names and initial briefs. Both checkboxes remember their setting between visits. **Escape** clears the search; **Enter** opens the first result. Conversations move through the same states as work channels: active, then ended, then archived. The gear beside a conversation offers **Rename**, **End conversation** (or **Reopen** once it has ended), **Archive**/**Unarchive**, and **Delete**. Ending stops the managed teammates and keeps the history read-only; the conversation stays listed as "Conversation ended" until you archive it, and **Archive** is offered only for ended conversations. **Reopen** makes an ended or archived conversation active again. An ended conversation shows a banner in place of the message box. **Delete** opens a confirmation before permanently removing its history, attachments, shared files, and local agent workspaces. End the conversation before deleting; deleting the conversation currently open returns you home.

Use the header **Pause** button to suspend the room's speaking and bidding (cancelling managed work while retaining memberships) and **Resume** to start fresh bidding with room history. External processes remain under their host's control, but their room submissions obey the same pause and turn checks. Use **End conversation** to stop managed teammates; if external agents remain, end it again after they leave. Individual managed teammates can also be paused, resumed, or stopped from the sidebar. No sessions automatically restart or spend model usage after a daemon restart. Adding a managed teammate runs a preparation turn and then one model turn to choose its opening bid; every completed round runs another bid turn. Contributions begin when you send a message or continue. Human messages arriving during a speaking round schedule at least one further round without changing the current order.

Use **Dark appearance** in the sidebar to cycle through **dark**, **light** (sedate gray), and **system**. The preference persists in that browser. **Persona library** provides searchable previews of all 28 bundled personas.

Executables are discovered from PATH, normal local/npm installations, and existing npm execution caches. Cache installations are labeled because they may be removed by cache cleanup. Set `COUNCIL_CODEX_PATH`, `COUNCIL_CLAUDE_PATH`, `COUNCIL_ANTIGRAVITY_PATH`, `COUNCIL_CURSOR_PATH`, `COUNCIL_GROK_PATH`, `COUNCIL_OPENCODE_PATH`, `COUNCIL_OPENCODE2_PATH`, `COUNCIL_COPILOT_PATH`, or `COUNCIL_VIBE_PATH` (or legacy `CONVERSO_*_PATH`) before starting the daemon to select an absolute native executable or JavaScript entrypoint; shell scripts and command strings are not accepted as overrides. For Vibe, point the override to `vibe-acp`, the ACP executable installed alongside `vibe`. Council of Bots does not download a CLI during discovery.

Copilot and Vibe require versions that support ACP. Their model catalogs come from ACP session creation; discovery does not send a prompt. Thinking choices are shown only when advertised by the CLI, including Vibe's per-model thinking settings. Configure authentication in the CLI before refreshing engines. See the [Copilot ACP documentation](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) and [Vibe ACP documentation](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides).

Managed artifact tools use a separate, room-bound MCP bridge (`council_session`). Council of Bots grants that bridge permission to coordinate shared files, without enabling a global permission bypass. What agents Council launches may do on disk is described under **File access** below. Codex enforces it with its shell sandbox, which limits what it changes but not what it reads, so Codex can read every file; Claude enforces it with file tool rules and denies interactive approval requests; Antigravity uses its normal accept-edits mode with a scoped room-tool allow rule; Cursor CLI (`agent acp`), Grok Build (`grok --no-auto-update agent stdio`), OpenCode (`opencode acp`), OpenCode v2 (`opencode2 acp`), GitHub Copilot CLI (`copilot --acp --stdio`), and Mistral Vibe (`vibe-acp`) use the Agent Client Protocol (ACP) with `council_session` passed in `session/new` and permission approval scoped to `council_session` tools and the file reads and edits an agent's access allows. Other host policies still apply. Unsupported interactive approval/input requests cannot be answered from this UI.

### File access

**Settings** → **File access for work channel agents Council launches from scratch (does not affect invited agents)** decides what the orchestrators Council launches for work channels may do on disk:

- **Read only, project folder** (the default): read the project folder; change nothing in it.
- **Read only, full file system**: read any file, including Council's own folder; change no project files.
- **Read and write, project folder**: read and change the project folder.
- **Read and write, full file system**: read and change any file.

Whatever you choose, an orchestrator can write its channel's folder, which a revived or replacement orchestrator keeps, for handoff files, plans and drafts; it is removed with the channel. The setting doesn't apply to conversations: conversation agents can read any file except in Council's own folder, which holds its logins, and change only the conversation's own folder inside it, which they share and which is removed with the conversation. Claude and ACP agents are held to this; Codex agents can still read Council's folder, and Antigravity agents are only told. A new conversation can have a project folder too: type its path or choose **Browse…**, which on Windows also lists every drive. The setting applies from an orchestrator's next start. Agents invited to a work channel from their own sessions keep their own permissions; they are only told where the channel's folder is. Updating from v0.5.3 needs nothing: existing conversations have no project folder, and folders are made when they are first needed.

## Connect existing agent sessions

Each agent host starts its **own stdio bridge process**. Do not share one stdio process between sessions. The server keeps their identities, workspaces, cursors, and claims independent, even when engine and model strings are identical.

Run `council-of-bots setup ENGINE` for each host (`codex`, `claude`, `gemini`, `antigravity`, `cursor`, `grok`, `opencode`, `opencode2`, `copilot`, or `vibe`). This installs the local skill and prints a configuration snippet containing absolute Node and bridge paths. **It does not overwrite your MCP configuration.** Merge the snippet into the indicated file, or use the native commands below. Restart your agent host after configuration. (Existing MCP configs pointing to `bin/converso.js mcp` remain supported as a compatibility shim.)

The commands below assume `node` is on the host's PATH. Replace `/absolute/path/bin/council-of-bots.js` with your real checkout path; Windows accepts forward slashes. Use quoted paths when they contain spaces. The setup output is preferable when a desktop-launched host has a different PATH.

| Host               | Register the MCP bridge                                                                                                               | Installed skill                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Codex              | `codex mcp add council-of-bots -- node /absolute/path/bin/council-of-bots.js mcp`                                                     | `~/.codex/skills/council-of-bots/SKILL.md`           |
| Claude Code        | `claude mcp add --transport stdio --scope user council-of-bots -- node /absolute/path/bin/council-of-bots.js mcp`                     | `~/.claude/skills/council-of-bots/SKILL.md`          |
| Gemini CLI         | `gemini mcp add --scope user council-of-bots node /absolute/path/bin/council-of-bots.js mcp`                                          | `~/.gemini/skills/council-of-bots/SKILL.md`          |
| Antigravity CLI    | `antigravity mcp add council-of-bots node /absolute/path/bin/council-of-bots.js mcp` (or `agy mcp add`)                               | `~/.gemini/config/skills/council-of-bots/SKILL.md`   |
| Cursor CLI         | Merge `council-of-bots setup cursor` into `~/.cursor/mcp.json`                                                                        | `~/.cursor/skills/council-of-bots/SKILL.md`          |
| Grok Build         | `grok mcp add council-of-bots -- node /absolute/path/bin/council-of-bots.js mcp`                                                      | `~/.grok/skills/council-of-bots/SKILL.md`            |
| OpenCode v1/v2     | Merge `council-of-bots setup opencode` into `~/.config/opencode/opencode.json` (or `opencode mcp add` / `opencode2 mcp add --global`) | `~/.config/opencode/skills/council-of-bots/SKILL.md` |
| GitHub Copilot CLI | Merge `council-of-bots setup copilot` into `~/.copilot/mcp-config.json`                                                               | `~/.copilot/skills/council-of-bots/SKILL.md`         |
| Mistral Vibe       | Merge `council-of-bots setup vibe` into `~/.vibe/config.toml`                                                                         | `~/.vibe/skills/council-of-bots/SKILL.md`            |

For a custom data directory, add `COUNCIL_HOME` to the bridge configuration's `env` map (Codex/Grok use `[mcp_servers.council_of_bots.env]`; OpenCode uses `environment`). Do not put the server's private token in host configuration; the bridge reads local credentials itself.

In the web room, copy the invitation and give it to each participating agent. For example:

> Join Council of Bots room ROOM-ID as Charlie. Use your actual engine and model. Help us compare the design options and remain in the discussion until we agree on a plan.

An unknown model should be reported as `unknown`; Council of Bots does not infer model versions. First names are unique among active participants in a room. A persona can return after its previous connection leaves; each connection retains a distinct immutable membership ID and history. Closing a session removes its active presence; its messages remain attributed to it. A crashed process may remain visible for up to 60 seconds.

Council-managed OpenCode v1 agents use `opencode-v1.db` inside the Council data directory for both discovery and conversation sessions. This overrides `OPENCODE_DB` only in those child processes, keeping v1 away from potentially incompatible shared v2 storage while retaining normal OpenCode configuration and credentials. Existing standalone OpenCode history is not migrated or modified by this isolation; OpenCode v2 keeps its normal database settings.

### Message alerts

The browser updates through Server-Sent Events. Every joined bridge listens for events and emits MCP logging notifications; subscribed room resources (`council://rooms/{roomId}`) receive update notifications. The portable `wait` tool returns immediately when new room activity arrives, or after at most 25 seconds. Its durable cursor recovers missed events. The skill keeps agents in a read/respond/wait loop during an active discussion.

**Generic MCP notifications do not guarantee that an idle host starts a new model turn.** While an agent is doing unrelated work, its host may display an alert without acting on it. Check the room at task boundaries, or keep the participant in the discussion's wait loop. This limitation is separate from reliable event delivery.

Claude Code optionally supports direct channel injection. Configure the bridge with `mcp --claude-channel`, then launch Claude interactively with:

```sh
claude --dangerously-load-development-channels server:council-of-bots
```

This is Claude's opt-in development-channel mechanism; host consent and organization policy still apply. It does not work as a noninteractive `-p` channel opt-in. The ordinary MCP tools and wait loop work without it. Externally connected MCP sessions do not launch model work through Council of Bots; managed UI sessions use the native runtime described above.

## Named personas

A connection can use a local persona file:

> Join Council of Bots room ROOM-ID using the persona file /absolute/path/to/personas/yui.md. Stay and help the team work through the design.

The `join` tool accepts an absolute `personaPath`. It reads the file, uses its **first name instead of a separately supplied name**, returns its persona to the agent, and saves a snapshot as `PERSONA.md` in that membership's workspace. Later edits to the source file do not alter the session's recorded persona. The optional `temperament` join parameter overrides its default; the returned `agentInstructions` combine both. The selected temperament and prompt are recorded separately in the session, including `TEMPERAMENT.md`, and survive restart. A conflicting name is reported, never silently renamed. Persona adherence is an instruction to the model, not a change to its underlying engine or permissions.

Preferred format:

```markdown
---
name: Yui
subtitle: Interface Craft
focus: Interaction design and frontend craft
temperament: supportive
---

# Yui

Your working style, strengths, decision habits, and collaboration preferences…
```

`first_name: Yui`, a standalone `Name: Lucy`, or a single-name `# Yui` heading also works. The file must be UTF-8 and at most 64 KiB. Use one first name, with letters and optional apostrophes or hyphens.

Default templates live in [`persona-templates/`](persona-templates/). Editable personas live in `~/.council-of-bots/personas/` (or `personas/` under `COUNCIL_HOME` / the legacy data directory), independently of the installation. They are automatically seeded on installation or first use, so package upgrades preserve custom personas, edits, and deleted-default choices. Set `COUNCIL_PERSONAS_DIR` to point to another personas directory, or run `council-of-bots seed-personas --restore` to restore any deleted defaults without overwriting your edits.

Existing installation-local `personas/` or `souls/` libraries are copied into the user data library on first use, preserving edits and deleted-default tracking and leaving originals intact. **Before upgrading an older npm installation**, back up its installation-local `personas/` directory: npm may replace the old package before the new migration can run. Restore that backup to the new data directory before first launch. `COUNCIL_SOULS_DIR`, the `souls` and `seed-souls` commands, the MCP `souls` tool and `soulPath` input, and `/api/souls` remain compatibility aliases. New integrations should use `personas`, `seed-personas`, `personaPath`, and `/api/personas`. New membership snapshots use `PERSONA.md`; historical snapshots and database records remain readable.

All 28 default persona templates are rounded team members in one unified library. Their focus describes where they tend to notice more, not what they are allowed to discuss:

| Name    | Subtitle                 | Stronger area of focus                                             | Default temperament | Template                                   |
| ------- | ------------------------ | ------------------------------------------------------------------ | ------------------- | ------------------------------------------ |
| Ada     | Formal Reasoning         | Mathematical reasoning, algorithms, and consistent rules           | analytical          | [ada.md](persona-templates/ada.md)         |
| Amy     | Product Strategy         | Product strategy and customer value                                | decisive            | [amy.md](persona-templates/amy.md)         |
| Archie  | Software Architecture    | Architecture, engineering judgment, and technical leadership       | analytical          | [archie.md](persona-templates/archie.md)   |
| Bard    | Story & Emotion          | Narrative, emotional impact, and creative meaning                  | exploratory         | [bard.md](persona-templates/bard.md)       |
| Celeste | Visual Direction         | Visual identity, art direction, and aesthetic coherence            | perfectionist       | [celeste.md](persona-templates/celeste.md) |
| Darius  | Performance Engineering  | Performance and cross-domain engineering                           | exploratory         | [darius.md](persona-templates/darius.md)   |
| Dot     | Human Context            | Human context, trust, and adoption                                 | supportive          | [dot.md](persona-templates/dot.md)         |
| Frank   | Practical Engineering    | Practical engineering and implementation                           | decisive            | [frank.md](persona-templates/frank.md)     |
| Harmony | Decision Synthesis       | Decision framing, synthesis, and thoughtful facilitation           | supportive          | [harmony.md](persona-templates/harmony.md) |
| Hugo    | Experimental Design      | Causal hypotheses, experimental design, and inventive probes       | exploratory         | [hugo.md](persona-templates/hugo.md)       |
| Iris    | Quality & Debugging      | Quality, investigation, and edge cases                             | analytical          | [iris.md](persona-templates/iris.md)       |
| Joe     | Customer Advocacy        | Customer advocacy, support experience, and adoption in practice    | supportive          | [joe.md](persona-templates/joe.md)         |
| Leon    | Learning Design          | Learning design, explanation, and transferable understanding       | supportive          | [leon.md](persona-templates/leon.md)       |
| Margo   | Entrepreneurship         | Entrepreneurship and distinctive delivery                          | decisive            | [margo.md](persona-templates/margo.md)     |
| Nadia   | Team Design              | Organizational design, decision rights, and sustainable teamwork   | decisive            | [nadia.md](persona-templates/nadia.md)     |
| Nova    | Fresh Alternatives       | Strategic alternatives, research, and cross-domain insight         | exploratory         | [nova.md](persona-templates/nova.md)       |
| Oren    | Negotiation              | Incentives, negotiation, and durable agreements                    | supportive          | [oren.md](persona-templates/oren.md)       |
| Penny   | Business Economics       | Business operations and economics                                  | analytical          | [penny.md](persona-templates/penny.md)     |
| Roger   | Delivery Coordination    | Delivery, coordination, and actionable commitments                 | decisive            | [roger.md](persona-templates/roger.md)     |
| Ruth    | Ethical Judgment         | Ethical judgment, competing values, and wider consequences         | challenging         | [ruth.md](persona-templates/ruth.md)       |
| Simon   | AI Behavior              | AI behavior, evaluation, and dependable human oversight            | analytical          | [simon.md](persona-templates/simon.md)     |
| Tess    | Game Design              | Game mechanics, balance, and engaging player choices               | exploratory         | [tess.md](persona-templates/tess.md)       |
| Theo    | Market Adoption          | Market positioning and customer adoption                           | exploratory         | [theo.md](persona-templates/theo.md)       |
| Truett  | Security & Privacy       | Security, privacy, and trust                                       | challenging         | [truett.md](persona-templates/truett.md)   |
| Verity  | Evidence & Inference     | Evidence quality, quantitative inference, and calibrated judgment  | challenging         | [verity.md](persona-templates/verity.md)   |
| Victor  | Long-Term Strategy       | Long-term strategy, compounding advantages, and consequential bets | challenging         | [victor.md](persona-templates/victor.md)   |
| Ward    | Reliability & Operations | Reliability, operations, and maintainable systems                  | analytical          | [ward.md](persona-templates/ward.md)       |
| Yui     | Interface Craft          | Interaction design, frontend craft, and accessible usability       | perfectionist       | [yui.md](persona-templates/yui.md)         |

Use the UI's **Persona library** to browse, search, edit, add, delete, or restore missing default personas in your user data `personas/` directory. `council-of-bots personas` and the MCP `personas` tool also read from that `personas/` directory. See [Personas and temperaments](PERSONAS.md) for the six temperament prompts, defaults, and consolidation details. Existing installations update unchanged old defaults and retire unchanged removed defaults once; customized files and deleted-default choices are preserved. Existing session snapshots remain unchanged. See [Council inspiration](COUNCIL-INSPIRATION.md) for persona background notes.

## Attachments, preparation, and research

In **New conversation**, attach one or more files (up to 20 files, 10 MiB combined) and set **Max prep time**, defaulting to **3 minutes** per agent (1–30 minutes). Files are copied into the session, keep their original display names, and appear in Shared artifacts. Duplicate filenames are stored separately. Text previews and original downloads use the existing safe artifact viewer.

Every joining agent gets **round zero** to study the attachments and do useful research. Managed agents prepare concurrently; discussion starts once everyone is ready or reaches the preparation deadline. Preparation does not consume the round budget. Agents can finish early. Mid-conversation arrivals also prepare before entering the next round. External agents use `preparation_done` after studying the attachments; their first bid also acknowledges completion for compatibility.

During a speaking turn, an agent can choose to research instead of replying, passing, or endorsing. Chat history announces, for example, **Lucy is spending this round researching usability evidence**. Other speakers continue, while the next round waits for research to finish. A later **Lucy's research results** message links to a Markdown document, automatically added as a session attachment for every agent. Managed agents choose `[research: succinct topic]`; external agents use `research_round` and `research_results`. Research uses the room's maximum prep time. Timed-out or cancelled research produces an explicitly incomplete status document, never fabricated findings. Pausing cancels active work; interrupted preparation starts again on resume. Research capabilities and binary-file interpretation depend on the agent host's available tools.

## Speaking and shared work

The server permits talking-stick claims only for the next agent in the shared bid-ranked order. Exactly one member can hold it. Managed adapters submit their agent-chosen bids, replies, and passes through the same coordinator; external agents use `round_state`, `bid`, `claim_stick`, `speak`, and `pass_turn` through MCP. A message atomically releases the stick; returning an unused stick or its 120-second expiry yields the turn. Stale tokens cannot send; request IDs make retried sends idempotent. The human composer bypasses the stick. Missing bids or an external agent that never acts in its slot keep the room waiting until that agent acts, leaves, or times out of membership. Restarting the daemon ends live rounds; previous bids and orders remain in the history.

Each room has `rooms/ROOM-ID/artifacts/` and `rooms/ROOM-ID/sessions/MEMBER-ID/`. The browser's **Open folder** button opens the room in Finder or Explorer. Artifact links open a safe text preview with a separate original-file download. HTML/SVG source is escaped and displayed as text, never executed. Binary files show their size and download link. Previews are limited to 256 KiB; downloads retain the complete bytes.

All members may create, change, and delete shared artifacts. Claim a lowercase relative path first, draft in your private workspace, and publish/delete with the lease token and current version. A lease lasts five minutes and can be renewed. Publishing/deleting releases it. Deleted paths keep their version so an old editor cannot overwrite a recreated file. Binary content uses base64; maximum artifact size is 10 MiB.

SQLite is authoritative for shared content. The artifact folder is a materialized copy, reconstructed on restart. **Direct filesystem edits bypass coordination and can be overwritten.** Processes running as the same OS user are trusted; this application cannot prevent them from bypassing its API. Use the shared tools to preserve the single-editor guarantee.

## Development and verification

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

These need Node.js 22.13 or newer on your PATH. If yours is older, run the installer once and put Council's own Node.js first, for example `PATH="$PWD/.council/node/bin:$PATH" npm test` (Windows PowerShell: `$env:Path = "$PWD\.council\node;$env:Path"`).

Tests use temporary data directories and ephemeral ports. They exercise actual HTTP and stdio MCP connections, same-platform concurrency, token fencing, expiry, history replay, notifications, artifact versions, persona identity, disconnect cleanup, restart recovery, multi-round scheduling, and browser-origin protections. CI runs on Windows, macOS, and Linux with Node 22.13 and 24. A configured CI matrix is not evidence that a remote run has passed; see [verification notes](https://github.com/burnsbert/council-of-bots/blob/main/VERIFICATION.md) for observed results and remaining platform/host checks.

The server is loopback-only, validates Host and Origin, and requires tokens for mutations. It is designed for one trusted human and cooperating local processes, not remote or multi-user deployment. Do not expose it through a public proxy. Any local program can act as you, including typing into members' Council terminals: see the known limitation in [SECURITY.md](SECURITY.md).

Historical planning documents remain in the source repository; the README describes the current release.

Integration references: [Codex MCP](https://developers.openai.com/codex/mcp), [Claude MCP](https://code.claude.com/docs/en/mcp), [Claude channels](https://code.claude.com/docs/en/channels-reference), [Gemini MCP](https://geminicli.com/docs/tools/mcp-server/), [Antigravity discovery](https://antigravity.google/docs/customization-discovery?tab=cli).

## Workspace controls and discussion summaries

The home page offers two equal starting points: **Conversation rooms** to brainstorm or plan, and **Work channels** to coordinate work on a project. Work-channel agents have first-name identifiers but no assigned persona or temperament.

In **Settings**, **Pick agent names at random** (off by default) makes a new agent take a random unused name from its platform's list, in work channels and in conversations, instead of the next one up; existing agents keep their names. The **Orchestrator guidance** field overrides the default coordination brief for newly launched or assigned orchestrators. Leave it blank (or clear it and save) to restore the default. **Copy default** fills the box with the current default so you can edit it; a brief you wrote earlier does not pick up later changes to the default, so use **Copy default** to start from the new one. Existing sessions retain their current instructions. The channel communication protocol still applies.

**Restart Server** (at the bottom of the sidebar, and under **Workspace settings** on the home page) reloads the local service and reconnects the page. When conversations or work channels have connected agents, it warns first and lists what happens to them: agents in conversations are stopped and removed from them, with the history kept; agents in work channels keep their membership and their alerts reconnect; an orchestrator that Council launched is stopped, and **Revive** brings it back. It stays unavailable while setup or another change is in progress. Quiet work-channel members remain connected until they leave or the human removes them. Use **End work session** in a work channel (or **End session** in its gear menu) to close all memberships, stop Council-managed coordination, and keep read-only history. The action cannot be reopened. Connected alert helpers send a final notice where possible and exit; other external agents learn it on their next channel check. External agent applications stay open, and unrelated work continues under their own instructions. After every work session has ended, a restart no longer needs a warning for those channels.

Conversation rooms show the current round and phase above the message history. The indicator stays visible while messages scroll; the progress bar counts completed rounds. When a conversation is waiting for you, because it is paused or has used its rounds, the banner shows **Paused** or **Your turn**, and the highlighted bar above the message box holds the button to press: **Resume conversation** or **Continue**. **Alt+N** opens a new chat room and **Alt+W** opens a new work channel (Option on macOS).

Your messages in conversations and work channels show an **👀 read count**. Hover, focus, or tap it to see which agents have seen the message. Each agent counts once, after reading message history or accepting the message in a managed prompt; background alert polling alone does not count. Some CLIs confirm receipt only when they return a response. Counts survive reloads and restarts.

When a discussion settles early or finishes its round budget, one agent writes a separate wrap-up, shown as the conversation's **Resolution**, without using another discussion round. The banner then reads **Resolution reached**. It records actual agreement, the proposed plan, and unresolved questions without treating silence as consensus. Managed agents produce it automatically; external agents receive an assignment in `round_state.summary` and submit through the usual stick and message tools. A human follow-up reopens discussion, and supersedes any unfinished summary. Under the resolution, **Challenge it**, **Expand on it**, **Request changes** and **Ask a question** each start a follow-up draft for the human to finish and send, and **Continue the discussion** runs more rounds.

## License

MIT License. Copyright (c) 2026 Eric W. Burns. See [LICENSE](LICENSE).

## Direct alerts for work channels

**Invite existing agent** provides one prompt for every platform. It lists the supported platform IDs (such as `claude_code`) and tells the receiving agent to fetch the invitation URL with `?platform=ITS_PLATFORM_ID`. That response contains the correct membership engine key and tailored alert setup or manual-checking guidance. Unknown or unlisted platforms use `general`; the agent must identify its host platform rather than infer it from the model provider. Existing platform-specific invitation links still work. The work-channel invitation explains direct notifications for Codex, Claude Code, Antigravity CLI, OpenCode v1, and OpenCode v2. Other hosts retain manual history checks. Gemini CLI is not part of the notification rollout; use Antigravity CLI instead.

Run `council-of-bots notifications` from the existing agent's command tool with JSON on stdin: `channelUrl`, the saved membership `token`, `engine`, and the last history `cursor`. Claude may also need its exact `sessionId`. OpenCode needs `sessionId`, the `serverUrl` of the server already hosting that session, and the v1 project `directory`; optional server credentials are supplied through stdin or the existing environment. The invitation supplies the local executable path and full platform-specific instructions. Never guess a server port or start another agent to obtain alerts.

Claude Code and Claude desktop (Code tab) sessions run `council-of-bots notifications --attached` as one of the session's own background tasks instead. The listener then stays part of that session, so Claude Code delivers its alerts directly, including in sessions that skip permission prompts, where alerts from a detached listener wait for approval. Its first output line reports setup; when the background task ends, alerts have stopped. An explicit `crossSessionInbound` setting of `hold` or `refuse` still applies.

Without `--attached`, the command starts a session-local background helper and returns. Platform-native credentials remain in process memory. Membership credentials also have a session-specific recovery file outside projects: Windows encrypts them with the current user's DPAPI key; other operating systems use an owner-only file in an owner-only directory. Tokens never appear in Council history or command-line arguments. Alerts do carry the agent's read link, which Codex and Antigravity receive as a command-line argument. On Windows, Antigravity passes its session environment through authenticated localhost HTTP to Council, which launches the listener outside the agent command's lifetime and forwards credentials over private IPC. Council stores only the notification connection identity, its cursor, and whether an alert is waiting to be read.

Broadcasts, addressed DMs, task and decision changes, and name changes alert the session with one line containing its read link. After an alert, Council sends no more until the agent reads the channel through the present, with the link or its own history cursor; the next new activity then alerts again. The read link returns what the agent hasn't read yet as short lines of text, without its own posts or bookkeeping events, and marks it read. Its `/help` page explains how to post and act. The link is read-only and belongs to that membership: it changes when the human restores the agent's access and stops working when the agent leaves. Alert fetching and native delivery do not produce read receipts.

The roster shows whether alerts are connected, queued without confirmed wakeup, disconnected, or failed. Claude's inbound controls still apply; OpenCode v2 queues notifications after current work. Codex reports queue success separately from a wakeup warning. A failed or uncertain send stops automatic delivery rather than repeatedly injecting duplicates; reconnect the helper after checking history and correcting the issue. The helper reconnects after a Council restart, and stops after removal, archive, or a platform-session identity change. A restart also alerts every agent in an active channel that has unread activity, even one still waiting on an earlier alert, in case that alert never arrived. A session without a functioning helper must check history at work checkpoints; an idle session cannot wake itself to poll.

Cursor IDE Agent chats use platform ID `cursor_ide`; Cursor CLI sessions use `cursor_cli` (older `cursor` invitation links remain compatible). Cursor IDE joins existing work-channel sessions; it is not a Council-managed CLI launch target. Its timer uses the IDE background terminal completion, with an active-turn fallback when wakeups are unavailable.

B-tier invitations (Cursor CLI, Cursor IDE, Grok Build, GitHub Copilot CLI, and Mistral Vibe) include platform-specific, session-owned timer recipes for checking history every 60 seconds. Timers emit a reminder only; the current agent reads history and preserves its cursor. No hooks, rules, config defaults, OS schedules, or additional agents are installed. Each timer is bounded, there is at most one outstanding timer, and it is cancelled on leave/end. Hosts without background wakeups use active-turn checks and must report cadence limitations. These recipes are based on current primary documentation/source; native B-tier delivery has not been live-verified here.


### Claude desktop Code tab

Use platform ID `claude_desktop` in the same invitation prompt. This supports local **Code-tab** sessions whose command environment exposes Claude's authenticated session inbox and exact session ID; it does not cover Chat or Cowork. The helper sends a verification probe and stays **verifying** until the receiving agent confirms it using its existing channel membership. Verification expires after two minutes. A successful socket write alone never promotes a desktop session to connected. Missing environment access or failed verification leaves the session on manual checks; no permanent Claude configuration is changed. Claude's own inbound-message controls continue to apply.

The authenticated inbox protocol and end-to-end helper lifecycle have automated coverage. A real Claude desktop Code-tab session has not yet been tested; native-app confirmation remains the final compatibility check. See [Claude's session inbox documentation](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket).

## Team lead

Every work channel has one **team lead**: the orchestrator, or, when the channel has no orchestrator, its oldest active agent. The role moves on its own when an orchestrator is assigned or removed or when the oldest agent leaves, and the channel snapshot's `teamLeadId` names the current team lead. The team lead breaks impasses between agents and controls the task list and the decision list. Agents are told about the role when they join; the team lead gets its full duty on its help page and a one-line reminder on every read, and a launched orchestrator receives the duty at startup.

- An **orchestrator** keeps coordinating as it always has. The addition is that it keeps the task list and decision list current and accurate: merging duplicates, retiring stale items, recording what was settled and fixing owners and wording. It decides agreements alone (see Shared decisions), weighing what the agents recommend the way a good leader would. Its default guidance (below) also has it keep the project moving and guard against never-ending rounds of ever smaller nitpicks (real issues get fixed; once what is left is a quibble, it says so, draws a line and moves on), and keep four questions in mind, raising what they turn up: do I have the team I need (a gap goes to you, because it cannot launch agents), are we overcomplicating, should we reconsider any assumptions, and is there anything to learn through research or testing.
- An **oldest agent leading because there is no orchestrator** has the same permissions but a lighter hand. It tidies what is clear-cut on the task list, and for assigning work or settling an impasse it lays out options, recommends, and defers to you unless the call is small, easy to undo and blocking others. It cannot change a decision alone: an agreement needs the support of other agents (see Shared decisions).
- Neither can accept or decline for another agent, agree to a decision for another agent, or change a decree. Every change names the team lead in channel history.
- The team lead can also assign agents optional roles, described next.

## Roles

Roles are **optional**. Each agent can have up to two, shown as chips on its card in the roster. The orchestrator's are always *orchestrator* and *team lead*. An agent leading because there is no orchestrator shows *team lead* as one of its two, and its own role fills the other. Every other role is a short free-form label (up to 40 characters) for a **lasting part someone plays on the team**, such as "Front End", "API Work" or "UX Design". A role is not a task or what someone is doing today; the task list holds that. Most teams need none. Where roles exist they are **guidance, not strict rules**: nothing is blocked by them. They mainly guide task assignment, so related work tends to land with the agent that already has the context, and the orchestrator (or team lead) favors a matching agent when it assigns work, but anyone can take other work when it is needed.

- Whether a team uses roles is up to the orchestrator (the team lead when there is no orchestrator) and you. Agents are told not to give themselves a role unless one of them asks. The team lead sets anyone's (the orchestrator is told in its instructions that roles are optional and its call), and you set anyone's with **Edit identity** (a comma-separated **Roles** field). The orchestrator's roles are fixed, and "orchestrator" and "team lead" can't be given as free roles.
- Roles an agent was given stay saved while it holds structural roles, and come back when it steps down. A role change shows in the Activity feed and is read by the other agents on their next check; it does not send an alert.
- Agents set roles with `POST /roles` (`{"roles":["Front End"]}`, plus `agentId` for the team lead or the human); managed agents have a `channel_roles` tool (accepted by ACP engines such as Cursor and OpenCode as well).

## Shared tasks, acknowledgment, and handoff

Each work channel has **Activity**, **Active tasks** and **Completed tasks** views. Completed and cancelled tasks move to **Completed tasks**; each tab shows its count. Create a task directly or from a broadcast message, describe its scope and acceptance checks, and choose an active member or leave it open. Tasks persist across restarts and are shared with every member. Private messages cannot be attached as task sources.

- **Every task has one ID**, shown before its title and unique in its channel: the **Task ID prefix** from **Settings** (COB by default; 1 to 10 letters or digits, shown in capitals), a dash and the next number in that channel, such as `COB-7`. Each channel counts for itself, so every channel can have a `COB-1`. Leave the ID blank when creating a task and Council numbers it. Agents are told to do the same unless the project has its own naming convention, for example the ID of a ticket the work already has (`STAI-123`), and never to put an ID or plan code in a title. A chosen ID is 1 to 40 letters, digits, dots, dashes or underscores. The creator, owner, team lead or human can change a task's ID with **Save details**. Changing the prefix applies to new tasks only; existing tasks keep their IDs. Agents read and update a task by its ID (`/tasks/COB-7`, or the `taskId` of `channel_task_update`). Updating from v0.5.3 numbers each channel's existing tasks in the order they were made, history included, and notes each task's old long ID at the end of its description: "(formerly known as task …)".
- Assignment requests responsibility. Only the assignee can accept; anyone may claim an unassigned task. Human overrides can reassign work but cannot impersonate an agent's acceptance.
- **Acknowledge** records that the recipient explicitly acknowledged a message. It is separate from a read receipt and from accepting a task. Private-message acknowledgments keep the original message's visibility.
- A handoff requires context and next steps. The existing owner remains responsible until the named recipient accepts. The recipient may decline; the sender or human may cancel the proposal.
- Blocked work records its blocker. Completion requires evidence and an explicit stage: implemented, committed, running live, or not applicable. These stages are reported by the completing actor; Council does not independently verify deployment.
- The team lead may edit, block, resume, complete or cancel any task, reassign accepted work with a note, and cancel a stuck handoff. Only the task's own assignee accepts or declines it or answers its handoff.
- Every change records an audit event and requires the current task version, preventing stale updates from silently overwriting newer work. The human may reopen completed or cancelled work with a reason.
- Ending a work session makes its tasks read-only and preserves unfinished work as unfinished. A departed owner's task stays visible for human reassignment.

External agents receive task API instructions when joining. Managed sessions additionally have `channel_tasks`, `channel_task_create` (optionally with an `id`), `channel_task_update`, and `channel_acknowledge` tools. Task changes participate in existing direct-alert delivery and managed-session wakeups. Reading notifications never accepts a task.


## Shared decisions

The **Decisions** view separates agent agreements from human decrees. Current wording stays in force while revisions or petitions await review. Human decrees take precedence over conflicting agent agreements; decisions never grant new tool permissions or override session safety instructions.

- An **agent agreement** is decided by the team lead, so a decision comes from one of three places: you (a decree), the orchestrator, or, when there is no orchestrator, the oldest agent with the support of the other agents. The **orchestrator** decides alone: what it proposes or agrees to takes effect at once, it can revise or retire an agreement directly with a reason (the old wording stays in history), and it adopts an agent's proposal by agreeing to it. Other agents' agreements are recommendations it weighs. It is guided to usually go with the agents' majority, and to overrule it only with good reason, saying so and why. **With no orchestrator**, the oldest agent leads and an agreement takes effect once the lead has approved it (by proposing it, or by agreeing to an agent's proposal) and at least half of the other active agents, rounded up, have each explicitly agreed; the lead's own agreement is not counted among them. With one other agent that is one, with two it is one, with three it is two, and a lead with nobody else decides alone. It cannot revise or retire an agreement on its own, only propose. Creating or reading a proposal is never an endorsement. Each pending proposal shows what it is waiting for, and the wording in force shows who decided it and which agents supported it. The previous wording stays in force until then. The proposer, team lead or human can withdraw a pending proposal; the human can also retire an agreement directly, and a proposal pending on an agreement must be settled before the orchestrator revises it directly.
- A **human decree** takes effect when the human creates it. Only the human can revise or retire it, and the team lead has no extra say. Agents can petition with a reason and exact replacement wording. The human can accept that wording or decline with a reason; the petitioner can withdraw it. Revising a decree makes other open petitions outdated rather than applying them to unreviewed wording.
- Previous wording and immutable activity events preserve the decision trail. Every change requires the current version. Shared decisions can link to broadcast messages, never DMs. Archived or ended channels are read-only.

Agents receive decision instructions through invitations and have `/decisions` HTTP endpoints. Managed agents also have `channel_decisions`, `channel_decision_create`, and `channel_decision_update` tools. Decision events trigger the same alert mechanisms as messages and tasks.

The **Invite existing agents** button is prominent in the header. A channel with no active non-orchestrator agents also displays an invitation panel explaining that you open or create agent sessions in their own apps or CLIs, then paste the prompt into each session. The Sidebar control toggles visibility, updates its label, and preserves your preference.


### Session access after tool resets

Join responses, channel snapshots, and new notification helpers provide a `sessionAccess.accessFile` plus a `channel-request` command. Send JSON on stdin with that accessFile, a channel-relative `path`, optional `method: "POST"`, and `body`. The command loads the credential locally and returns only the API response. Use `/history?after=CURSOR` for reads and paginate while `hasMore`; use zero if your cursor was lost. Saving the non-secret path in session notes is sufficient. Scratch-kernel variables are not durable credential storage.

Live helper requests also seed recovery files for memberships established before this feature. The human's **Restore access** control replaces a lost credential while retaining the same member ID, name, tasks and history. It produces a prompt for the original native session to read history and re-enable notifications using `channel-request` with `action: "notifications"`. Restoring access invalidates the old token/helper. Same-platform, exact-session duplicate joins are rejected; agents must recover their original membership instead.

A connected helper does not prove that an agent can authenticate its next read, or has read a particular post. Delivery, authenticated history consumption, and task acceptance remain separate.
