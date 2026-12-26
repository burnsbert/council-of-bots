# Council of Bots · Conductor

A project can outlast any one agent session. Conductor keeps the decisions, assignments, test results and next action in the work channel so a fresh team can pick them up.

## Try it

Open [Conductor](http://127.0.0.1:4389/) if it is running. Otherwise double-click [conductor.cmd](conductor.cmd) on Windows or run `npm run conductor` from this checkout. A fresh checkout needs Node 22.13 or later and `npm ci --ignore-scripts`. The Windows launcher prefers the bundled runtime when available.

**Start with a trusted folder.** Hosted CLI agents use your signed-in accounts, consume quota and skip interactive approvals. They can change files outside the project. Hosted Codex runs without its sandbox. Choose **Invite** to bring in an existing session under its own permissions. Keep invitation prompts, read links and access files private. Humans can see all channel DMs.

1. Describe the outcome and choose the existing project folder. The first line supplies the channel name if you leave it blank. If another channel uses that same path, you can return to it here.
2. Pick **Solo** to explore with a lead or **Pair** to add a builder. **Trio** adds a reviewer, **Quartet** adds a second builder, and **Quintet** adds a research and design specialist. Choose the CLI, model and thinking level per member. Switching sizes keeps your choices for each role. **Make default** remembers the selected team in this browser. It leaves the project details and launch decision out.
3. **Save team for later** creates the channel and seats without starting sessions. Review the setup in **Overview** and choose **Start team** when ready. To start immediately, use **Start team** on the opening form. Quick start supports Codex, Claude Code and Antigravity. **Advanced setup** and **Conversations & tools** retain the other workflows.
4. The orchestrator starts first. A launched process still has to join. Look under **Terminal** for a trust prompt or **Get command** for manual startup. If the lead needs a manual start, join it before starting the remaining members. A partial startup keeps the saved team. Check the member status before retrying.
5. Send direction in **Messages**. The recipient defaults to the active orchestrator unless you have picked someone else for this session. Check it before sending. A drafted follow-up stays in the composer for you to review.

### A first brief you can adapt

> Make the reading list work offline. Preserve existing highlights and support upgrades from the current format. First reproduce a cold launch with Wi-Fi off. Decide how to resolve simultaneous edits before implementing sync. Keep storage and migration under one owner. Run quick tests on each change and reserve one simulator pass for the integrated journey. Deliver a reproducible result and record any risk that remains. Work on the current branch and do not publish.

## Run the project

| If you need to… | Go to |
| --- | --- |
| See who is working and answer a question | **Overview** shows the latest handoff, decisions that need attention, people and delivery status. Expand the brief or a task for details. |
| Sequence work | **Plan → + Task**. Give a concrete acceptance test, one owner, prerequisite IDs and one exclusive path or resource per line. Assignment needs explicit acceptance. |
| Check several changes at once | Select the related tasks in **Plan**, then **Check together**. Choose review or verification and an independent owner where possible. Use **Finished** to group work already delivered. |
| Avoid repeating a costly run | In **Checks**, compare the evidence with the exact target, code, inputs and environment. Reserve before running. Record pass, fail or cancellation with evidence when the job finishes. |
| Find a file, full discussion or older events | **Full channel** opens the complete workspace. **Open full history** loads earlier activity on demand. The compact feed starts with the newest page. |
| Understand a delay or failure | **Insights** shows project totals and a session picker. Open the event number on a finding or delivery to inspect the original evidence, including results that were later superseded. |

A declared `src/storage` scope conflicts with `src/storage/db.js`. Use `.` for every file or a separate name such as `@ios-simulator` for equipment. Acceptance checks both dependencies and overlapping reservations. A blocked owner or pending handoff keeps the claim. To release it, agree on a handoff, update the scope, or explicitly reassign or finish the task. Reopening or changing a prerequisite can make downstream evidence **Outdated**. Recheck the affected work before relying on it.

For an expensive test, use the same resource name across tasks and checks. Record a revision that identifies the actual contents, including uncommitted changes, test inputs and the runtime or device. A repeated passing check with the same name and revision needs a reason. The reservation coordinates one channel. It cannot lock files, control another channel, run a simulator, verify a reported test result or kill an external job. Confirm a stranded job is stopped before cancelling its reservation.

## Pause, replace a session or return tomorrow

- **Pause** asks members to park safely. Resume with the same team. An outside process can keep running.
- At a useful boundary, ask the lead to update **Handoff**. Record the branch, changes, evidence, remaining risks and one specific next action. The lead or human can save it. Two writers cannot silently overwrite each other.
- **Stop for now** offers an immediate stop, a quick wrap-up, or a wrap-up with a retrospective. The last option saves a report in Files. Allow hosted terminals to close. You control invited sessions and external jobs.
- Open a stopped project from **Recent work**. Review **Handoff**, any unfinished checks and missing notes. Choose **Continue…**, use the suggested next step or set a new focus, then select the members to bring back. You can leave everyone offline and invite replacements.
- Watch for reconnect prompts. An open invited session may need a reconnect instruction. A closed hosted session can start fresh. An old assignment stays with its recorded owner until explicitly transferred. Offer it to the returning member in **Plan** and wait for acceptance.

The shared brief is assembled from channel records. It prioritizes the reader's tasks and shows omissions. It excludes DM contents and credentials, and reading it does not acknowledge messages. Review private directions separately. Automatic delivery to Council-started sessions limits old activity and preserves unseen human directions for the membership. Full history is still available. Council does not erase a provider's context or rotate agents on a timer.

**Insights** counts recorded actions. Counts include repeat completions, failed results and message counts including DMs. Elapsed time includes pauses and wrap-up, excluding gaps between work sessions. No token cost or productive hours are inferred. Similar coverage is a reason to inspect two checks before deciding they duplicated work.

## For orchestrators and tool authors

The new calls use the existing membership, scoped MCP tools or the `channel-request` helper supplied at join. Paths below are relative to the channel. Keep `self.grant.periodId` and `self.grant.grantVersion` from the state you decided on in every ordinary write. On a stale grant, stop and reconcile. Read a task's current version before each change.

| MCP | Request | Purpose |
| --- | --- | --- |
| `channel_work_brief` | `GET /work-brief` | Get shared state, the latest checkpoint and your current grant. Read your unread link before working. |
| `channel_plan` | `POST /plan` | Lead or human publishes up to 16 tasks atomically. Later tasks can refer to earlier ones by local reference. |
| `channel_checkpoint` | `POST /checkpoint` | Lead or human saves `summary`, `next`, optional `risks`, and `after` equal to the last checkpoint event ID or zero. |
| `channel_checks` | `GET /checks` | Read open reservations and recent results. Use the returned `before` ID for older pages. |
| `channel_check` | `POST /checks` | Start with `name`, `resource` and `revision`. Finish by `runId` with `outcome` and `evidence`. |
| `channel_period_check` | `POST /periods/check` | Check the original grant immediately before an expensive or external stage. Proceed only on `active: true`. |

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

## Running alongside an installation

Use the Conductor launcher for this branch. It selects `~/.council-conductor`, a separate persona directory and loopback port 4389. The usual Council launcher and installed MCP registrations keep their existing configuration. Set `COUNCIL_CONDUCTOR_HOME` or `COUNCIL_CONDUCTOR_PORT` before launch to override those defaults. Use the invitation and helper issued by the correct server. Do not point both versions at the same data directory.

Use `npm run conductor -- status`, `npm run conductor -- start` (no browser), `npm run conductor -- restart` or `npm run conductor -- stop`. Check for active work first. A running server serves the frontend it started with.

## What informed this version

[Anthropic's multi-agent research account](https://www.anthropic.com/engineering/multi-agent-research-system) informed the choice to start small and separate independent questions. [Its long-running agent experiments](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) informed the emphasis on explicit progress, verification and recoverable state.

In a disposable project, a Codex pair built a CLI and a fresh pair extended it after Stop and Continue. The second team used the channel handoff and current assignments without the original transcript. The exercise exposed a previous orchestrator name blocking a replacement and unclear instructions for writes. Both led to changes. The first delivery passed 15 tests and the second passed 19. These were small engineering trials. They do not establish how a long production project, a specific provider's interactive prompts or mixed-provider costs will behave.

Run `npm run check` and `npm test` for the repository checks. The terminal integration test uses three deterministic stand-ins in real pseudo-terminals, exercises the protected join helper and wake-up path, then checks shutdown. It does not start a paid model session.
