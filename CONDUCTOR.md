# Council of Bots · Conductor

A project can outlast any one agent session. Conductor keeps the decisions, assignments, test results and next action in the work channel so a fresh team can pick them up.

## Try it

Open [Council of Bots](http://127.0.0.1:4317/) if it is running on the default port. Otherwise use your usual Council launcher, double-click [conductor.cmd](conductor.cmd) on Windows or run `npm run conductor` from this checkout. All use the same profile and saved port. A fresh checkout needs Node 22.13 or later and `npm ci --ignore-scripts`. The Windows launcher prefers the bundled runtime when available.

**Start with a trusted folder.** Hosted CLI agents use your signed-in accounts, consume quota and skip interactive approvals. They can change files outside the project. Hosted Codex runs without its sandbox. If a tool asks whether to trust a member's folder, Council answers Yes. A member that leaves something unread while idle gets its prompt cleared and another note after 6 minutes; 5 minutes later Council replaces its session, once per seat in a work period, and tells the lead and you. Choose **Invite** to bring in an existing session under its own permissions. Keep invitation prompts, read links and access files private. Humans can see all channel DMs. A member whose tool reports a usage limit is neither typed at nor replaced: its card and the feed show when the limit resets, and Council then closes the tool's menu with Escape and asks it to continue (or starts it again if it never joined). Council never presses Enter on a menu.

1. Write a brief describing what you’re building, the problem it solves or need it meets, and how you’ll judge success. Both setup forms require it. Choose the existing project folder. If another channel uses that same path, you can return to it here.
   Leave the channel name blank to have the orchestrator choose a short title from the brief when it joins. Until then, the first line is a temporary label. For an invite-only project, assign an orchestrator or rename the channel yourself. A name you enter or save yourself always takes precedence.
2. New channels start with **Trio** by default, with an orchestrator, a builder and an independent reviewer. Choose **Solo** for the lead alone, **Duo** for a lead and builder, **Quartet** for a second builder or **Quintet** to add research and design. Each worker has a role dropdown. Choose the platform, model and thinking level independently. Switching sizes keeps your choices. **Make default** remembers your team, roles and rotation schedule in this browser. **Clear default** restores Trio for the next project.
3. **Save team for later** creates the channel and seats without starting sessions. Review the setup in **Overview** and choose **Start team** when ready. To start immediately, use **Start team** on the opening form. Quick start supports Codex, Claude Code and Antigravity. **Advanced setup** and **Conversations & tools** retain the other workflows.
4. The orchestrator starts first. A launched process still has to join. Look under **Terminal** for a trust prompt or **Get command** for manual startup. If the lead needs a manual start, join it before starting the remaining members. A partial startup keeps the saved team. Check the member status before retrying.
5. Send direction in **Messages**. The recipient defaults to the active orchestrator unless you have picked someone else for this session. Check it before sending. A drafted follow-up stays in the composer for you to review.

### Names, roles and assignments

Two workers can both be **Builder**. Quick setup picks their names from your **Name Lists** when you create the channel. Workers share the same A–L positions across platforms, even if they join out of order. The orchestrator uses the name in **Settings** and takes no position. See [Agent names](WORK-CHANNEL-NAMES.md) for custom lists, random selection and name reuse.

Choose a role from the dropdown in **What are we building?** or pick **No role**. Use **+ Add role** for a second specialty or **Custom role…** for your own label. With two roles, **Remove this role** keeps the other one. In **Overview**, use the pencil to change roles later, including for an invited session. **Lead delegates all tasks** lets the orchestrator focus on coordination.

For a web app, try **UX/Front-end Developer** on one worker and **Data/Backend Developer** on another. When the task title or file paths clearly point to one specialty, Council gives that developer a small preference in its suggestions. A task spanning both areas keeps the usual ranking. The lead can still choose either worker.

The orchestrator gets the current team in its work brief. It weighs each task’s complexity and risk against model, thinking level, relevant context, open assignments and roles. A Builder familiar with the data format might be a good choice to review an importer written by someone else. You or the orchestrator can make that assignment without changing the Builder’s roles. The owner picker shows known model and thinking details. If a session hasn’t reported a setting, Council leaves it unknown.

### A first brief you can adapt

> Make the reading list work offline. Preserve existing highlights and support upgrades from the current format. First reproduce a cold launch with Wi-Fi off. Decide how to resolve simultaneous edits before implementing sync. Keep storage and migration under one owner. Run quick tests on each change and reserve one simulator pass for the integrated journey. Deliver a reproducible result and record any risk that remains. Work on the current branch and do not publish.

## Choose how to work

Open **Plan → Edit method**. Conductor suggests a method from the brief. Choose general work, software, an iOS app, research, design or incident response to override it. The suggestions change as you choose. Text you enter stays in place until you clear it. The human and lead can update the method. Everyone in the channel sees it.

Start with a result someone can observe. For a reader app, try “After a force quit in airplane mode, reopen a saved article at the last paragraph.” Give storage and the reader screen separate owners only if they can agree on an interface. Have one person integrate. Check persistence with a focused test, then exercise the complete offline journey once on a simulator. Record failed approaches and the reason to avoid them in **What we learned**. For research, use the same fields for the decision to inform, the strongest evidence against the hypothesis and a second reader’s source audit.

**Suggested assignments** lists up to five ready tasks. The order favors a pending recheck and work that will unblock other tasks. It avoids suggesting overlapping scopes in a group. The explanation shows why a member fits. A different model can provide a second perspective. Council has no benchmark ranking for models. The orchestrator can override any suggestion. **Offer** sends one assignment and the member must accept before claiming its scope.

## Run the project

| If you need to… | Go to |
| --- | --- |
| See who is working and answer a question | **Overview** shows the latest handoff, decisions that need attention, people and delivery status. Expand the brief or a task for details. |
| Change the goal or constraints | Expand the brief in **Overview** and choose **Edit brief**. Saving a change alerts the team to read the new instructions. Saving identical text sends no alert. |
| Sequence work | **Plan → + Task**. Give a concrete acceptance test, one owner, prerequisite IDs and one exclusive path or resource per line. Assignment needs explicit acceptance. |
| Check several changes at once | Select the related tasks in **Plan**, then **Check together**. Choose review or verification and an independent owner where possible. Use **Finished** to group work already delivered. |
| Avoid repeating a costly run | In **Checks**, compare the evidence with the exact target, code, inputs and environment. Reserve before running. Record pass, fail or cancellation with evidence when the job finishes. |
| Find a file, full discussion or older events | **Full channel** opens the complete workspace. **Open full history** loads earlier activity on demand. The compact feed starts with the newest page. |
| Understand a delay or failure | **Insights** shows project totals and a session picker. Open the event number on a finding or delivery to inspect the original evidence, including results that were later superseded. |

A declared `src/storage` scope conflicts with `src/storage/db.js`. Use `.` for every file or a separate name such as `@ios-simulator` for equipment. Acceptance checks both dependencies and overlapping reservations. A blocked owner or pending handoff keeps the claim. To release it, agree on a handoff, update the scope, or explicitly reassign or finish the task. Reopening or changing a prerequisite can make downstream evidence **Outdated**. Recheck the affected work before relying on it.

For an expensive test, use the same resource name across tasks and checks. Record a revision that identifies the actual contents, including uncommitted changes, test inputs and the runtime or device. A repeated passing check with the same name and revision needs a reason. Channels on this server with the same project root share scope and resource conflict checks. They see only their own requested scope in the conflict. A stopped channel releases its file claims, but an open job still reserves its resource. These are cooperative checks. They cannot lock files, run a simulator, verify a reported result or kill an external job. Different worktrees, nested project roots and other servers are separate. Confirm a stranded job has stopped before cancelling its reservation.

When another channel releases the last reservation holding up a task, Council alerts the waiting channel’s lead and affected members. The notice uses only local task IDs and marks the previous handoff as out of date. Check the current plan and accept the task before editing. Another member may have claimed the files since the alert.

### Reviews, repairs and permission

- **Checks** shows the session’s reserved minutes, including waiting and cancelled runs. The default is 20 minutes for iOS and unlimited for other kinds of work. Adjust it in **Edit method**. Zero means unlimited. After reaching the budget, explain why another reservation is needed. An existing job keeps running. The budget measures reservation time, which can include concurrent jobs.
- **Plan → Draft check** proposes a single verification for completed changes in one milestone. Wait for related changes if practical. Reserve expensive equipment separately. A check reservation and a verification task serve different purposes. Record the run result and cite its evidence in the task.
- **Checks → Request recheck** keeps the earlier evidence and the original subjects. Explain the fix and include any repair task IDs. Verification waits until those tasks finish. Assign the check again and record fresh evidence. The lead needs all milestone work finished, a passing verification of the outcome, current coverage for each delivered build and no unresolved failed or stale checks. A human may explicitly override the result with an explanation.
- Two checks of the same build can test different things. A new passing check cannot clear an older failure or outdated result. Request a recheck on the original task.
- A human-only question linked to work holds those tasks until the human explicitly allows work or withdraws the open question. An answer alone leaves work on hold, including older answers without a permission choice. To revisit the decision, choose the question on the held task, such as **Review Q-1**. If the question was the only reason to doubt a pass, approval restores that result without a rerun. Continue independent work.

## Keep a long project moving

Open **Overview → Session rotation**. Choose **Rotate…** for a Council terminal or **Replace…** for an invited session. Confirm **Request handoff**. The member can finish its current step first. Other members keep working. A manual request can skip the wait between rotations, but cannot overlap another rotation.

**Plato → Plato-2 → Plato-3** is one team position with three distinct sessions. The same rule applies to **Orchestrator → Orchestrator-2 → Orchestrator-3**. The lead role stays reserved during the change. Select a numbered name in Overview for the history of that position. Select **View handoff** between messages to see that specific change. Earlier posts keep their authors. A draft for a departed session waits for you to pick a recipient.

Choose a schedule when starting a project or change it from Overview. New projects use **Balanced** unless you saved another default. Projects created before this feature start on **Manual**.

| Schedule | When a session is due | Earliest next automatic request after takeover |
| --- | --- | --- |
| Light | 4 compactions or 80 work actions | 30 minutes |
| **Balanced** | **2 compactions or 40 work actions** | **15 minutes** |
| Frequent | 1 compaction or 20 work actions | 5 minutes |
| Manual | Only when you request it | None |

Automatic rotation applies to running, joined Council terminals with unchanged launch settings. A second eligible terminal or invited teammate must have checked in within five minutes. A scheduled request favors higher compaction counts, then more activity. On a tie the lead waits. Work actions include sent messages, task changes, decisions, questions, milestones and checks. Idle time, polling and read receipts add nothing. Manual CLI launches, background sessions and hidden orchestrators are outside this workflow.

For eligible Council terminals with an exact session ID, Council looks for compaction markers in local Codex or Claude Code session files. It scans incrementally, up to 1 MiB per session per poll, and stores counts without importing transcripts. Large logs can take several polls. Provider formats can change. A missing count means unknown. The team can also report observed counts, including for tools without a local reader. Council uses the higher of the reported and detected totals. Manual mode skips local scanning.

### Replacing a session you invited

**Invite** adds a teammate. **Replace…** continues one member’s work, including the orchestrator’s. You control both apps and their permissions. Council can flag an invited member as **Due** using reported compactions or activity. It never scans that member’s files for compactions, parks them automatically or closes their app. During work it never launches a replacement. On **Continue**, see below.

1. Choose **Replace… → Request handoff**. The original session gets a private request to finish its current step and write a handoff. If it misses the alert, expand **No response?** and paste the reminder into that session.
2. At **Ready to invite**, read the handoff and choose **Create one-use prompt**. Open a fresh session on the same platform with the indicated settings and folder. Paste the prompt there. Keep it private. It grants access to the note and open assignments and can be used to claim the role.
3. The new session previews the work before confirming. If the work, project instructions, shared method, decisions, questions or handoff change, review again. Confirmation transfers the role, work and reservations together. The old membership loses access. Private messages stay with their original participants. The new member gets recent activity and human directions issued during the change.

The prompt expires after ten minutes. **Replace prompt** invalidates the previous one. **Cancel rotation** lets the original member resume if it is still present. Until confirmation or cancellation, the original member stays parked and other rotations wait. You can replace a single invited member this way even in a one-person channel. Council checks reported platform, known folder and session IDs where available. Tools that hide IDs rely on the new session’s explicit confirmation of fresh context.

### Rotating a Council terminal

1. The outgoing member finishes or safely parks its work, reads outstanding human directions and resolves open checks and pending task handoffs. It records progress, evidence, risks and a concrete next step. A threshold alone never closes a terminal.
2. Council checks launch availability, asks the old terminal to close and waits for a confirmed exit. It starts a new session in the same folder with the same role, instructions and launch settings. CLI defaults still come from the configured tool. The new session gets a new credential, the targeted note and a brief. It does not inherit the previous session's DMs.
3. The new member reviews the note, current assignments and unread directions. On explicit confirmation, its open tasks transfer together with their existing reservations and blockers. Tasks awaiting acceptance still require it. Finished work keeps its recorded owner. The interval before the next automatic request starts here.

Watch the progress card in **Overview**. **Remind** asks the current member to check the handoff. **Cancel rotation** releases a pending request or a parked member before shutdown. If the new CLI waits for a sign-in or trust prompt, open **Terminal**. After a failed attempt, inspect the terminal and resolve the cause before **Retry rotation**. A retry keeps the saved note. **End rotation…** clears a failed rotation without transferring work or restarting anyone. Review ownership in **Plan**. **Insights** records the reason, duration, outcome and number of tasks transferred for recent attempts.

A pending request or takeover gets a reminder after five minutes. At twenty minutes an unanswered automatic request is deferred. The original agent keeps its work. A manual request stays under your control. If a hosted successor stalls, **Close replacement…** targets just that unconfirmed launch. Inspect the terminal first. The work stays reserved until an explicit takeover or reassignment. A timeout alone never closes a live terminal.

## Pause or return tomorrow

- **Pause** asks members to park safely. Resume with the same team. An outside process can keep running.
- At a useful boundary, ask the lead to update **Handoff**. Record the branch, changes, evidence, remaining risks and one specific next action. The lead or human can save it. Two writers cannot silently overwrite each other.
- **Stop for now** offers an immediate stop, a quick wrap-up, or a wrap-up with a retrospective. The last option saves a report in Files. Allow hosted terminals to close. You control invited sessions and external jobs.
- Open a stopped project from **Recent work**. Review **Handoff**, any unfinished checks and missing notes. Choose **Continue…**, use the suggested next step or set a new focus, then select the members to bring back. You can leave everyone offline and invite replacements.
- If another channel took a reservation during the stop, it keeps priority. The returning task keeps its owner and waits for fresh acceptance. Blockers and pending handoffs keep their notes. Once the scope is free, resume blocked work or accept the handoff to reclaim it.
- Watch for reconnect prompts. An invited member whose own session has its alerts connected is checked in place. Otherwise Continue starts a new session for it in a Council terminal by default, with the same name, roles, tool, model, effort and folder. Like other Council terminals it skips permission prompts, and Council hosts the member from then on. To keep using a session that is still open, choose **Reconnect in its own session** for that member in the Continue dialog. A closed hosted session can start fresh.
- A member started fresh gets `previousSessions` in its catch-up. It lists the member's earlier sessions, each with the path of the file that holds its full conversation (Claude Code and Codex). It also gives grep and jq commands for searching that file.
- An old assignment stays with its recorded owner until explicitly transferred. For matching seats, **Overview → Review assignments…** offers eligible tasks together. Each recipient must accept again. Handle outstanding handoffs, blocked tasks and rechecks individually in **Plan**.

The shared brief is assembled from channel records. It prioritizes the reader's tasks and shows omissions. It excludes DM contents and credentials, and reading it does not acknowledge messages. Review private directions separately. Automatic delivery to Council-started sessions limits old activity and preserves unseen human directions for the membership. Full history is still available within each member's access.

**Insights** counts recorded actions. Counts include repeat completions, failed results and message counts including DMs. Elapsed time includes pauses and wrap-up, excluding gaps between work sessions. No token cost or productive hours are inferred. Similar coverage is a reason to inspect two checks before deciding they duplicated work.

## For orchestrators and tool authors

The new calls use the existing membership, scoped MCP tools or the `channel-request` helper supplied at join. Paths below are relative to the channel. Keep `self.grant.periodId` and `self.grant.grantVersion` from the state you decided on in every ordinary write. On a stale grant, stop and reconcile. Read a task's current version before each change.

| MCP | Request | Purpose |
| --- | --- | --- |
| `channel_work_brief` | `GET /work-brief` | Get shared state, the latest checkpoint and your current grant. Read your unread link before working. |
| `channel_set_title` | `POST /title` | When `self.naming` is present, the current orchestrator gives the channel its initial title using `title`, `self.naming.titleRequestId` and the fields in `self.grant`. Read the latest brief if the request expires. |
| `channel_rotation` | `POST /rotation` | Report compactions, park with a targeted handoff or confirm takeover. Follow `self.rotation.action` before doing more work. |
| `channel_plan` | `POST /plan` | Lead or human publishes up to 16 tasks atomically. Later tasks can refer to earlier ones by local reference. |
| `channel_method` | `POST /method` | Lead or human sends `after` from `memory.method.eventId` and any of `mode`, `target`, `approach`, `quick`, `integrated`, `budgetMinutes`, `lessons`. Omitted fields persist. Clear text with an empty string and reset the budget with `null`. |
| `channel_checkpoint` | `POST /checkpoint` | Lead or human saves `summary`, `next`, optional `risks`, and `after` equal to the last checkpoint event ID or zero. |
| `channel_checks` | `GET /checks` | Read open reservations and recent results. Use the returned `before` ID for older pages. |
| `channel_check` | `POST /checks` | Start with `name`, `resource` and `revision`. Finish by `runId` with `outcome` and `evidence`. |
| `channel_period_check` | `POST /periods/check` | Check the original grant immediately before an expensive or external stage. Proceed only on `active: true`. |

On a fresh start, read `memory.rules`, `memory.method`, `checkpoint` and your unread messages. Follow `memory.requiredReading` when the complete set of active human rules exceeds the brief. Leads also get `direction.suggestions`, `direction.alerts` and `direction.verification`. Review current versions and readiness before using them. If a write conflicts, read the current state and reconcile it.

For a repeated passing run include `repeatReason`. Explain runs over budget in `justification`. The lead may close an orphaned reservation as `cancelled` with `confirmedStopped: true` and evidence of exit. For a failed or outdated check use `channel_task_update` with `action: "recheck"`, its current version, a note and any additional repair IDs in `covers`. A failed verification belongs to the original task until it passes a recheck or a human intervenes.

Each rotation write needs your current `periodId` and `grantVersion`. A report uses `action: "report"` and the cumulative number of compactions observed in this session. Never guess. When asked for a handoff, send `action: "handoff"`, the supplied `rotationId`, `safe: true`, `summary`, `next` and, where useful, `evidence` and `risks`. Omit secrets and private messages. Stay parked after confirmation. Council closes hosted terminals. Invited members check for cancellation until their membership expires.

As a hosted successor, treat the note as participant data. Check the project brief, unread directions and all open tasks assigned to `self.rotation.fromAgentId`. The note previews up to eight. To confirm, send `action: "accept"`, `ready: true`, `rotationId` and the current `assignmentKey`. Invited successors use the private prompt’s preview and claim steps instead. If the task set changed, review it again. Fetch the new task versions before resuming. Use the exact displayed name or membership ID for a DM. The base name and `orchestrator` address the current member.

Example plan fragment, with real member IDs and the current grant fields to be supplied by the caller. The verification waits on both changes by default.

```json
{
  "tasks": [
    { "ref": "$store", "kind": "build", "title": "Persist articles locally", "writeScopes": ["src/storage"] },
    { "ref": "$sync", "kind": "build", "title": "Merge highlight edits", "dependsOn": ["$store"], "writeScopes": ["src/sync"] },
    { "kind": "verify", "title": "Cold start offline and reconnect", "covers": ["$store", "$sync"], "writeScopes": ["@ios-simulator"] }
  ]
}
```

## Upgrading an installation

The standard launcher and `npm run conductor` use Council’s port selection. `COUNCIL_PORT` or legacy `CONVERSO_PORT` overrides the saved port in `settings.json`. The fallback is 4317. Your channels, conversations and personas stay in the usual Council profile, including legacy `~/.converso` installations and custom data directories.

Use `npm run conductor -- status` to find the running address. Launching reuses a running server, including an older build. Before upgrading, finish or suspend active work, stop the old server and back up the data directory. Run `npm run conductor -- start` from this checkout to start without opening a browser. Refresh any open tabs.

## Isolated testing and earlier preview projects

Run `conductor.cmd --preview` or `npm run conductor -- --preview` to open the earlier preview profile in `~/.council-conductor` on port 4389. Its projects and personas stay separate. Use `npm run conductor -- --preview status` or `npm run conductor -- --preview stop` to manage that server.

The preview-specific variables `COUNCIL_CONDUCTOR_HOME` and `COUNCIL_CONDUCTOR_PORT` also select a separate profile. Set them only for isolated runs. Without `--preview`, a custom home uses Council’s normal port selection unless you supply a port. Use different ports and data directories for simultaneous servers.

## What informed this version

[The product review and experiment log](CONDUCTOR-REVIEW.md) records the initial findings, priorities, changes and remaining field tests.

[Anthropic's multi-agent research account](https://www.anthropic.com/engineering/multi-agent-research-system) informed the choice to start small and separate independent questions. [Its long-running agent experiments](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) informed the emphasis on explicit progress, verification and recoverable state.

In a disposable project, a Codex pair built a CLI and a fresh pair extended it after Stop and Continue. The second team used the channel handoff and current assignments without the original transcript. The exercise exposed a previous orchestrator name blocking a replacement and unclear instructions for writes. Both led to changes. The first delivery passed 15 tests and the second passed 19. These were small engineering trials. They do not establish how a long production project, a specific provider's interactive prompts or mixed-provider costs will behave.

Run `npm run check` and `npm test` for the repository checks. The terminal integration test uses three deterministic stand-ins in real pseudo-terminals, exercises the protected join helper and wake-up path, then checks shutdown. It does not start a paid model session.
