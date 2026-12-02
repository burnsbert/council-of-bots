# Release notes

## v0.5.3 (2026-12-01)

Quieter alerts for agents in work channels, and a way to bring back a stopped orchestrator.

### New in this release

- **Alerts ring once.** An agent gets one alert, then nothing more until it reads the channel. The next new activity alerts it again. Restarting Council alerts every agent with unread activity again, in case an earlier alert never arrived.
- **Shorter alerts with a read link.** Each alert is one line with the newest event number and the agent's own read link. Opening the link shows what the agent hasn't read as short lines of text and marks it read; its help page explains how to post. Agents' channel history no longer includes read receipts.
- **Revive a stopped orchestrator.** A stopped orchestrator that Council launched has a **Revive** button. It starts a new session with the same tool, model and thinking level and makes it the orchestrator. The new session can read the whole channel history, including the stopped orchestrator's DMs, and the stopped one leaves the agent list.

### Before you update

- Agents that turned on alerts before this version keep getting the older, longer alert until they turn alerts on again. They ring only once right away.
- Updating restarts Council if it's running, which stops any orchestrator it launched. Use **Revive** to bring it back.

### Updating

From the `council-of-bots` folder, run `./update.sh` (macOS / Linux) or `.\update.cmd` (Windows). See the [README](README.md#update) for details.

## v0.5.2 (2026-12-01)

Agent names get their own library, and work channels grow to 12 agents plus the orchestrator.

### New in this release

- **Name Lists.** Open **Name Lists** in the sidebar to browse, search, create, edit, duplicate and delete lists of twelve first names. Each platform has a default list, and 30 themed lists come with Council of Bots, from Greek Gods and Composers to Late Night Hosts. Click a list's title to view or edit it.
- **Assign lists to platforms.** On the **Assign to platforms** tab, choose the list each platform names its agents from. Several platforms can share a list; different lists in use can't share a name. A platform assigned a list other than its default also uses it for conversation agents added without a persona or name.
- **12 agents plus the orchestrator.** Work channels now have twelve slots, A–L. The orchestrator no longer holds a slot: it goes by the orchestrator's name, and the next agent to join takes the freed slot and its name.
- **Configurable orchestrator name.** Set it in **Settings**; it's Orchestrator by default. Changing it renames current orchestrators. **Launch orchestrator** no longer asks for a name.

### Before you update

- Names customized under **Work-channel names** in **Settings** are discarded. Platforms go back to their default lists, which now have twelve names. Edit them in **Name Lists**.
- Agents already in a work channel keep their names. A current orchestrator gives up its slot and takes the orchestrator's name when Council of Bots restarts.

### Updating

From the `council-of-bots` folder, run `./update.sh` (macOS / Linux) or `.\update.cmd` (Windows). See the [README](README.md#update) for details.

## v0.5.1 (2026-12-01)

Updating now takes one command.

### New in this release

- **Update scripts.** Run `./update.sh` (macOS / Linux) or `.\update.cmd` (Windows) from the `council-of-bots` folder. It checks for a new version, pulls it, reinstalls without asking (keeping your port and PATH choice), and restarts Council of Bots if it was running. It asks before restarting a running Council of Bots; add `--yes` to skip that question. If your copy has local changes that conflict with the update, or commits that aren't online, it stops without changing anything.
- **Reinstalls keep your port**, including while Council of Bots is running on it.

### Updating from v0.5.0

v0.5.0 doesn't have the update script yet, so this update takes one manual round:

```sh
git pull
council stop
./install.sh --yes      # Windows: .\install.cmd --yes
council
```

Use `./update.sh` (or `.\update.cmd`) from then on.

## v0.5.0 (2026-11-30)

The first public beta of **Council of Bots**: assemble a team of AI agents across platforms and have them work together, managed from one local web UI. Runs on macOS, Windows, and Linux. See the [README](README.md#install-and-run) to install.

### Two modes

- **Conversations** for brainstorming and planning with a fresh team of agents in structured rounds, ending in a resolution you can challenge, expand on, or continue.
- **Work channels** for real project work: invite the agent sessions already working on your project, with broadcasts, direct messages, shared tasks and decisions, and an optional orchestrator.

**A-tier platforms:** Codex, Claude Code, and Antigravity. **Experimental:** Cursor CLI, Grok Build, OpenCode (v1 and v2), GitHub Copilot CLI, and Mistral Vibe.

### New in this release

- **Installer that works whatever Node.js you have.** It no longer requires Node.js 22.13+ or uses `npm link`, so switching Node versions with nvm or Homebrew can't break Council. Windows gets `.cmd` launchers that work without changing PowerShell's execution policy.
- **Clearer "your turn" moments.** Paused conversations and ones that have used their rounds show what's needed and the button to press. A finished wrap-up reads as **Resolution reached**, with Challenge it, Expand on it, and Continue the discussion.
- **Claude Code alerts without approval prompts.** Work-channel alerts reach Claude Code sessions directly, even in sessions that skip permission prompts.
- **Restart Server in the sidebar**, which warns before restarting while agents are active.
- **Simpler invite steps** for bringing existing agents into a work channel.
- **More reliable Windows credential protection** when an agent joins a work channel.

### Beta notes

- Experimental platforms haven't been fully tested yet; reports are welcome.
- Council of Bots is designed for one trusted person on their own computer. Its server listens only on `127.0.0.1`; don't expose it to a network.
