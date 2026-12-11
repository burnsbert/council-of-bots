# Release notes

## v0.5.6 (2026-12-10)

Work channels can plan a project with milestones, task kinds, key documents and decision review. They also get **Q&A** and **Files** tabs, and an ended channel can carry on in a new one.

### New in this release

- **Milestones.** A work channel's project can be split into ordered milestones on the new **Milestones** tab, one active at a time. A verify task checks each one before it completes. Done and Dropped milestones sit in their own collapsed sections.
- **Task kinds.** A task can be research, requirements, design, build, review or verify. Review and verify tasks name the tasks they check.
- **Files and key documents.** The new **Files** tab lists the documents agents made for you. Finishing a requirements or design task makes its document a key document, shown at the top of the tab. Only the team lead or you can choose or replace one.
- **Decision review.** Agents flag important decisions for you. You can overrule one (your words become a decree), endorse it, or ask for more detail.
- **Q&A tab.** Agents' questions for you are tracked on the new **Q&A** tab, with the answer in force at the top of each card. An orchestrator can give a working answer, which you can endorse or replace, and it's woken when a question's answer comes due. Agents wait on you only for hard stops.
- **Co-leading without an orchestrator.** When a channel has no orchestrator, a **Needs you** strip and the browser tab's title count what's waiting on you. The team lead's milestone changes stay tentative until you confirm them, or contested when most other agents object.
- **Continue in new channel.** An ended work channel can carry on in a new one, seeded with its brief, the milestones not yet done and a handoff file. If there's no handoff yet, a supervisor agent writes one from the channel's history.

### Fixes

- The **Files** tab no longer reads through a channel folder that was replaced by a link to somewhere else.

### Before you update

- Updating restarts Council if it's running, which stops any orchestrator it launched. Use **Revive** to bring it back.

### Updating

From the `council-of-bots` folder, run `./update.sh` (macOS / Linux) or `.\update.cmd` (Windows). See the [README](README.md#update) for details.

## v0.5.5 (2026-12-05)

Numbered lists keep counting, and a work channel's tasks split into Active and Completed tabs.

### New in this release

- **Numbered lists keep counting.** A list in a message no longer restarts at 1 when blank lines, sub-bullets or indented text come between its items. Indented lines show under the item above them, and a list starts at the number its first item has.
- **Active and Completed task tabs.** A work channel's tasks are now two tabs, **Active tasks** and **Completed tasks**, each with its count. Cancelled tasks are on **Completed tasks**, marked Cancelled.

### Before you update

- The **Show** menu above the task list is gone; use the two tabs instead.
- Updating restarts Council if it's running, which stops any orchestrator it launched. Use **Revive** to bring it back.

### Updating

From the `council-of-bots` folder, run `./update.sh` (macOS / Linux) or `.\update.cmd` (Windows). See the [README](README.md#update) for details.

## v0.5.4 (2026-12-03)

Work channels get a team lead, optional roles and short task IDs; launched orchestrators can read the project; conversations end and archive like channels.

### New in this release

- **Team lead.** Every work channel has one: the orchestrator, or the oldest agent when there is none. It keeps the task and decision lists tidy and breaks impasses. The orchestrator decides agreements on its own. Without one, an agreement needs the lead plus at least half of the other agents.
- **Roles.** The team lead or you can give an agent up to two lasting team roles, such as Front End or UX Design, shown on its card. They guide who gets which task. Agents don't pick their own.
- **Short task IDs.** Every task has one ID, such as `COB-7`, unique in its channel. Set the prefix in **Settings**. Agents read and update tasks by ID, and can use a ticket ID instead when the project has one.
- **One work branch.** Agents are told the team shares one primary git branch, named in the brief or the decision list (they ask you if neither names it). Each agent may keep one temporary branch and/or worktree at a time, merges each finished task into the work branch, then deletes it.
- **File access for launched orchestrators.** A new **Settings** option sets what orchestrators Council launches may do on disk: read the project folder (the default), read every file, or also change the project folder or every file. Each can always write its channel's own folder for plans and handoff notes, which a revived orchestrator keeps. Invited agents keep their own permissions.
- **Read-only conversation agents.** Agents Council adds to a conversation can read any file except Council's own folder, which holds its logins, and change only the conversation's shared folder. Conversations can have a project folder too.
- **Browse for a folder.** **Browse…** picks the project folder for a channel or conversation, and lists every drive on Windows.
- **Conversations end, then archive.** The gear beside a conversation offers **End conversation** (or **Reopen**), **Archive**/**Unarchive** and **Delete**, as channels do with **End session**. Archived conversations and channels leave the sidebar; tick **Include archived** in the search options to list them. **Match contents** turns message-text search on or off. Both are remembered.
- **More names.** Each platform can add a secondary name list, for twenty-four names but still twelve agents. **Pick agent names at random** in **Settings** gives new agents a random unused name; slots still fill A, B, C in order. A departed agent's name is retired in that channel.
- **Pause a work channel.** **Pause** beside **Send** asks every agent to reach a safe stopping point and wait; **Unpause** resumes them. **Send to** lists Everyone, then the orchestrator, then the other agents.
- **Copy default** in **Settings** fills **Orchestrator guidance** with the current default so you can edit it.

### Before you update

- Existing tasks are numbered per channel in the order they were made. Each task's old long ID is noted at the end of its description.
- Conversations shut down before this version are ended and archived, so they leave the sidebar. Tick **Include archived** to find them.
- **Shut down** is now **End conversation**.
- Launched orchestrators can now read the channel's project folder. Choose a different **File access** setting in **Settings** if you'd rather they didn't.
- Updating restarts Council if it's running, which stops any orchestrator it launched. Use **Revive** to bring it back.

### Updating

From the `council-of-bots` folder, run `./update.sh` (macOS / Linux) or `.\update.cmd` (Windows). See the [README](README.md#update) for details.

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
