# Conductor · Product decisions and evaluation log

The first section records the priorities and second-round experiments. The original review follows it. Its findings and line references describe the baseline. See [the operating guide](CONDUCTOR.md) for current behavior.

## The next five investments, in order

1. **Orchestration.** Before assigning work, identify the biggest unknown, the observable outcome, parallel paths, integration owner and cheapest credible test. Match work to demonstrated knowledge, model, effort, availability and zero to two optional primary roles. Revisit the method when evidence or workload changes. Roles are advice. Retain normal names and generation numbers.
2. **Durable memory and recovery.** Preserve human constraints, current objectives, decisions and rejected approaches, outstanding risks, evidence and a concrete next action across compactions and reboots. Rotate one responsive seat at a time with a targeted handoff. Keep invited processes under their owner's control. Expose missing state and recover safely.
3. **Proportionate QA.** Choose verification for the kind of project, share evidence, batch costly work and follow defects through repair and equivalent retest. A green result must explain what it covers.
4. **Independent progress.** Detect forgotten assignments, stale reservations, circular dependencies and silent sessions. Prefer reversible recovery with bounded retries and independent progress. Ask for one consequential decision when necessary. Respect human authority.
5. **Human experience.** Prioritize the outcome, progress, team activity, risk and decisions needed. Give brainstorms their own entrance. Let users promote selected ideas without inheriting trust or permissions. Offer an offline, redacted session export and a retrospective useful to a human or a CLI.

The second round focuses on the first three and critical bugs. Keep the other two as explicit follow-ups. The proving ground is a mixed team that survives handoffs, interruption and a failed check, repairs the problem and completes an observable outcome. Compare rework, device time, redundant activity, human interventions, time to useful work after a return and final product quality.

## Round two · What changed and why

### 1. Orchestration

Start from the observable result and the most consequential unknown. The team can now agree on an approach, a fast check, a point for checking the whole result and a shared budget. The default follows the project brief. It is a small keyword-based suggestion, so the lead or human can change it without rebuilding the team. The team sees updates and the event history preserves earlier approaches.

The lead and the human see recommendations for open work. Each suggestion has a reason. Readiness, exclusive scopes, urgent rechecks and work that unlocks dependencies narrow the queue. Current grants, optional roles, ownership of inputs, workload, recent contact, thinking level and model diversity inform the choice. The last two are signals for judgment. It would be misleading to rank unfamiliar models on their names. An offer still requires explicit acceptance.

During the walkthrough, a tentative suggestion for an unrelated task counted as real work when ranking reviewers for a future check. That put the orchestrator ahead of an available QA specialist. Future checks now use actual assignments. A newly rotated author still counts as the same seat when assessing independence. The working-method editor now previews changes to its advice immediately and preserves explicit overrides.

### 2. Durable memory and recovery

Keep durable human constraints separate from the summary of recent activity. Work briefs, initial context and return paths carry the working method and active human decrees. Whole rules that do not fit in the brief trigger an explicit direction to read the rest. A handoff includes evidence, risks and the next action. Superseded notes remain history. A current final instruction takes priority over routine suggestions when the queue is empty. A condensed managed prompt and the copyable brief preserve the full checkpoint, even when the short display clips its last sentence.

Rotation still concerns one seat at a time. The continuity peer must have made contact recently. A missing outgoing response triggers a reminder followed by deferral of an automatic request. A stalled incoming terminal stays fenced until it confirms or a human closes that exact launch and retries. A new shared instruction invalidates a previously reviewed takeover. An early implementation treated internal Pause and Resume messages as changes of scope. The regression case now distinguishes them from real human directions.

Continue shows remaining work, gaps, saved lessons and who can actually return. Unavailable seats stay offline. A batch of assignments can be offered to returning members of the same seats, with an all-or-nothing check on ownership, session and task versions. Reassignment does not silently grant permission to begin.

### 3. Proportionate QA

The lead can group delivered changes into one check, name the exact subjects and assign an independent reviewer. A verification waits for the work it names, even when a client passes an empty dependency list. An early design review can still run ahead. A failed check has a repair path on the original task. Add repair IDs, keep the original coverage and earlier evidence, then ask for fresh verification. A side check cannot turn an unresolved failure or an uncovered build into a successful milestone.

The iOS default starts with a shared allowance of 20 reserved minutes per work session. This is a tunable starting point. There is no field evidence for an optimal threshold yet. Reservations share common simulator names, count waiting and cancelled time and require a reason for an extra run after the budget. The system never infers a pass from elapsed time. File and resource conflicts apply to other open channels in the same checkout on this server. Stop releases file claims. An unfinished external job keeps its reservation.

### Bugs and recovery rules

| Failure observed | Current behavior |
| --- | --- |
| A human decision was bypassed by a task transition | Human-only questions linked to work require explicit permission. A held answer stays accessible in Overview. Unrelated work can proceed. |
| An unrelated green result masked a failure | Completion checks unfinished work, outstanding results, coverage and the latest verification. The human can override with evidence. |
| A silent agent blocked the rotation queue | Automatic requests can defer. Lost takeovers have a targeted recovery path and retain the handoff. |
| An interrupted check had no owner | A lead can cancel an orphan only after confirming the process has stopped and supplying evidence. |
| Two rapid stops could replace one report | Each report has a unique work-period identity. Repeating the same write preserves its original contents. |
| The count of open questions drifted | Reports use question state at the stop, including earlier open questions and withdrawals. |

### What we exercised

- A local HTTP rehearsal with simulated Codex and Claude memberships combined two changes, recorded a failure, stopped and restarted the server, reconnected the members and added a repair. The milestone stayed blocked until a passing recheck covered the original changes and repair. The test uses real service routes and synthetic evidence.
- A synthetic five-member trial used twelve store reopens, three simulated days between sessions, 60 reconnects, 108 builds and 12 integrated checks. Each attempted unexplained repeat of a passing run was rejected. At 19,880 events, the final full snapshot was 126,795 serialized characters and the condensed lead prompt was 6,939. All 60 brief reads retained the original privacy decree and latest checkpoint. A private message stayed out of the brief. These figures describe one fixture. The regression test checks preservation and a relative size bound, which are more useful than exact timing or token estimates.
- Desktop and narrow-screen browser trials used a disposable channel. They exercised a method change, overrides, offers, group checks, held permission and release, a repair with retained evidence, the handoff and a return with no members selected. An additional long note put critical instructions at the end to check the copied text.
- The automated rotation exercises include a quintet, repeated changes of lead and worker, stale takeover reviews, offline peers, late confirmation, retry and a real local pseudo-terminal running a stand-in. No provider usage or real device time is inferred from those exercises.

### Remaining field work

Run the same representative project with real providers and an actual device. Compare time to first useful assignment, costly runs and minutes, defects that escape, rework, human interventions and time to resume after an OS reboot. Ask whether the suggestions were followed and why. Validate both a non-code project and a long mixed-provider one. The mechanism can validate who reported evidence, which tasks it names and when the state changed. Its accuracy still depends on the evidence agents supply and their use of Council before touching shared resources.

Priorities four and five remain open. Investigate bounded recovery from ignored work beyond rotation, a simpler entry for brainstorming, opt-in promotion to a project and an offline, redacted analysis export. Keep the raw event log independent of judgments about performance.

## Conversation mode · Ideas for a later round

26 December 2026 · Design notes only · No implementation started

**Start with the question the human wants answered.** Put **Brainstorm** beside **Start work** on the home screen. A conversation needs a topic and a lineup. Keep the existing persona library, moderator-designed teams, attachments and invited sessions. Let people keep the familiar open discussion or choose a guided format. A room can end with a useful idea and no project.

| What the human wants | How to run the discussion | What to leave behind |
| --- | --- | --- |
| Explore possibilities | Gather independent ideas, then combine the most promising ones. Ask what everyone overlooked. | A shortlist with a concrete example of each idea, including an unusual option worth keeping. |
| Make a decision | Compare two or three alternatives against the same constraints. Ask what evidence would change the recommendation. | A recommendation, the strongest remaining objection and the cheapest way to resolve it. |
| Stress-test a plan | Invite each participant to name a different way the plan could fail. Investigate the most consequential plausible failure. | A prioritized list of risks, evidence and proposed changes. |

### First experiment I would try

Use the first speaking round for **independent opening views**. Today, earlier bids get a bonus and later speakers can see earlier replies. Test whether slower participants contribute more distinct ideas when everyone starts from the same question and sources. Count this as round one. Keep preparation available for research.

Show who has responded, passed or timed out. Reveal the openings together, then return to normal discussion. Keep unrevealed text out of other agents’ history, prompts, notifications and shared files. A missing participant should never hold the room indefinitely. If the human changes the question partway through, mark which answers addressed the earlier version.

### Make the next round earn its cost

At each round boundary, show what changed and the most useful question still open. If the round produced only endorsements or repeated points, offer to wrap up early. Respect pending research, the round limit and the human’s choice to continue. Count preparation, bids, research and the wrap-up when comparing cost.

Build on the existing **Resolution**. Link key claims and objections to the messages or research behind them. Preserve dissent and distinguish a recommendation from human approval. Let **Challenge it** reopen one specific assumption. On return, show the last conclusion, what changed since and who would need to reconnect before any new spending.

For example, a team weighing offline draft storage might favor local saves but disagree about shared-device privacy. A useful ending identifies that risk and proposes testing account switching on a shared device before committing to the design.

### Optional handoff and evaluation

**Start work from these ideas** could open an editable brief containing only selected conclusions, constraints and uncertainties. Preview the exact text. Leave the transcript, attachments, membership, credentials and permissions behind. Choosing a folder, assembling a team and authorizing launch remain separate human decisions.

Compare the current room and guided format on the same open-ended idea, disputed decision and flawed plan. Keep the lineup and budget fixed. Have a reader judge the anonymized results for distinct useful ideas, preserved objections and a clear next step. Track time, model calls and repeated arguments. Keep the extra structure only where it improves the result.

Current behavior to revisit · [Lineups and rounds](README.md#add-teammates-in-the-ui), [preparation and research](README.md#attachments-preparation-and-research), [speaking order](src/discussion.js) and [resolution instructions](src/summary.js).

---

# Council of Bots · Conductor review

26 December 2026 · `experiment/conductor` at `1e5290e` · Review and proposed changes

**Verdict.** I would use this prototype for supervised multi-day work. I would keep final approval and unattended release decisions with a human until the first three findings below are resolved. The team can start quickly, divide a project and carry responsibility across a change of session. It can still declare success with a serious unresolved failure or quietly stop making progress.

**The most useful change would be one reliable answer to “What can safely happen next?”** Today the brief, task actions, milestone completion and check reservations each decide part of this independently. A member can receive a correct instruction to wait and a successful response when it does the opposite. I would put the decision in the service, return its reasons to every client and use it to decide who should wake up.

## What I checked

- 153 existing tests passed in 18 targeted test files, with no failures or skips. They cover kickoff, milestones, Q&A, periods, sessions, rotation, invitations, readiness, work briefs, checks, conversations and round progress.
- I ran 13 additional diagnostic scenarios in disposable projects, including local HTTP requests, database close and reopen, simulated elapsed time, hosted terminal doubles and a synthetic long project. Reproducing a failure is evidence of the problem. It does not turn that behavior into a passing requirement.
- The rotation tests exercised ten successive changes in a quintet and history beyond fifty changes. In my takeover probe the old grant was gone before acceptance, the assignment remained reserved and the successor took the same in-progress task and file scope on confirmation. Preserve that ordering.
- I inspected the product code and the changes from development. This pass did not reboot Windows, run paid agents, drive a physical device, or perform another visual browser review. Interface observations below come from the implemented flows. I have not measured actual token savings or improvements in judgment across providers.

## Fix first

### 1. A task can finish while its human approval is unanswered

**Reproduced through the HTTP API.** The human created a question with `requiresHuman: true` linked to a task via `blocksTaskIds`. The worker's brief said to wait. Both accept and complete returned HTTP 200. The task was completed while the question was unanswered. The lead could also withdraw the human-authored question, with HTTP 200. This test changed only Council records. No external publishing or deployment was attempted.

**Change.** Distinguish advice from a required decision. For a required decision, make task readiness, acceptance, resumption, completion and the linked release condition consult the same rule. If a question arrives mid-task, allow parking, status updates and a handoff. Preserve unrelated work. Only the human should be able to remove, weaken or waive a human-owned requirement. Keep the task blocked after a negative decision. A free-text reply alone is ambiguous. Use an explicit disposition for approval gates.

**Acceptance test.** Repeat this through HTTP and MCP, including a stale client, a change of owner and a changed question. The blocked action returns the decision ID and a useful reason. Independent tasks still proceed. Council cannot prevent arbitrary shell commands outside its control, so consequential tools need their own permission boundary.

Source anchors · `src/channel-questions.js:18–30,145–162`, `src/work-brief.js:45–51`, `src/channel-tasks.js:318–323,358–406`, `src/task-readiness.js:129–187`.

### 2. An unrelated pass can make a milestone look successful

**Reproduced.** I started a milestone whose outcome was no data loss, left an implementation task assigned, completed a failing data-loss verification and then passed a typography check. The orchestrator completed the milestone. The stored states were `done`, `fail` and `assigned`. The service follows its documented latest-verification rule. That rule does not establish the outcome.

**Change.** Declare the small set of required outcomes up front. Tie verification to an outcome, the work it covers and a specific revision. Keep a failure open until equivalent evidence supersedes it, the outcome is explicitly deferred with an owner, or a human grants a recorded exception. Optional exploration should never hold up delivery. Show the same unresolved failures in the lead's brief and the human view.

**Acceptance test.** A passing font check leaves the data-loss failure visible and blocks completion. A repair and a fresh test covering the relevant paths clear it. Changing the implementation invalidates that proof. An unrelated optional experiment remains open without blocking the milestone.

Source anchors · `src/channel-milestones.js:176–190`, `src/work-brief.js:87–95`, `src/task-readiness.js:75–105`.

### 3. One stalled replacement can block every later rotation

**Reproduced with a simulated clock.** An unanswered handoff was still requested after a day. A new terminal that never claimed its start was still joining a day later, even though the claim had expired. A replacement that joined but did not accept was still accepting after a day with another teammate due. Cancellation was refused in the latter two states. Separately, the only other hosted terminal in a duo had last been seen seven hours earlier and still counted as continuity. The rotation closed the outgoing terminal.

**Change.** Keep one rotation at a time. Before closing the predecessor, require recent evidence that a peer is responsive. Give each phase a deadline and one bounded reminder. Treat an expired claim as a visible failure. For a live but silent successor, show the terminal and distinguish authentication, startup and takeover. Preserve the parked assignment, revoke or reconcile the old grant and confirm process exit before any retry. Never start a second writer on a timeout alone. Where the old member is safely still working, defer that request and let the lead move unrelated work forward.

**Acceptance test.** Inject silence before parking, during startup and after a claim. Also kill and restart the server in each state. Every case must lead to continued work or one visible, actionable recovery choice with its saved handoff. No duplicate writers or simultaneous team resets.

Source anchors · `src/channel-rotation.js:219–232,359–400`, `src/rotation-policy.js:10–34`, `src/rotation-work.js:8–35`.

## More failures and recovery gaps

| Priority | What happened | Recommended change and test |
| --- | --- | --- |
| High | **Orphaned reservation.** A worker reserved an iOS simulator and left. After Stop, four simulated days, database reopen and Continue, the reconnected lead got 403 trying to cancel the run and 409 trying to reserve the device for a new revision. The old grant correctly returned 409 `grant_stale`. | Show the owner, external job handle and last observation at resume. Let the lead reconcile a provably finished job with an audit entry. Require confirmation when process state is unknown. Never free a device merely because its owner stopped responding. Test dead owners with both running and exited jobs. See `src/work-control.js:75–140` and `src/channel-periods.js:402–458,670–740`. |
| High | **Report overwrite.** Stopping two periods with retrospectives five seconds apart produced two database rows and one Markdown path. The second write changed the contents at the first path. | Include the immutable period ID in the filename. Create the report exclusively and make retries for the same period idempotent. Test identical timestamps with different content. See `src/channel-session-report.js:49–86`. |
| Medium | **Question count is wrong.** One question was asked and withdrawn. The report showed one open question while the actual unanswered count was zero. The calculation also cannot represent questions carried between periods. | Count state at the period boundary. Separate new, answered, withdrawn and still open. Keep wrap-up actions and the cutoff consistent with Insights or label the two windows clearly. See `src/channel-session-report.js:27–48` and `src/work-insights.js:164–209`. |
| Medium | **Verification can be wasted before work starts.** A directly created verification covering an unfinished implementation was ready, could be accepted and passed, then immediately showed stale. The batch planner defaults dependencies to coverage, and the individual form submits the two lists separately. | Default verification to waiting for covered work everywhere. Offer an explicit early design review for legitimate exceptions. Test equal behavior in the form, individual API and batch plan. See `web/channel-tasks.js:131–133`, `src/channel-tasks.js:235–240` and `src/work-control.js:44–50`. |
| Medium | **Two channels can claim the same file.** I opened two channels for one project folder and accepted work on the identical relative path in both. Both were in progress. The existing warning accurately describes this limitation. | Check live claims by resolved workspace and path, including parent and child paths. Offer to join the existing channel, open a separate worktree, or deliberately coordinate shared access. Keep independent worktrees independent. See `web/work-home.js:26–36,262–274` and `src/task-readiness.js:109–128`. |

## Assessment against the nine goals

### 1. Ease of use

Keep the goal, folder and saved team as the fast path. Solo through Quintet and Invite are useful choices. The setup still asks users to reason about provider, model, effort, roles, rotation and delegation before they have seen any work. Start with a one-line team summary, show exceptions such as a missing sign-in and expand configuration on demand. Show a preview of the actual names separately from primary roles. Two Builders should look deliberate.

After launch, count people who are ready to act. Separate installed, started, joined, received instructions and accepted work. A stalled start needs a visible reason and one recovery action. Put the one consequential decision, current outcome, next evidence and lead message box together. Keep the full channel available for inspection.

### 2. Adaptability

Team size and the method of working are different decisions. Keep roles optional, editable and nonexclusive. Have the lead explain a surprising assignment in one sentence using model, effort, relevant knowledge, current load and need for independent judgment. Unknown capabilities should stay unknown.

Let the lead propose a short, editable definition of done. Research needs sources, disagreement and an uncertainty statement. Design needs representative states and visual review. Implementation needs acceptance examples and a targeted regression check. Incident response needs containment, recovery evidence and a follow-up. Let the method change at a milestone without rebuilding the team. Bring in specialists when their work becomes independent.

### 3. Long-term judgment and continuity

Keep Balanced as a provisional default. It requests a change at two recorded compactions or 40 qualifying actions with a 15-minute gap. Light uses 4, 80 and 30 minutes. Frequent uses 1, 20 and 5 minutes. Manual is available. Codex and Claude have local compaction readers. Unsupported or unrecognized sessions rely on reports and activity. An action count is a rough proxy. A verbose coordinator can cross it quickly while a worker reading a large codebase can stay below it.

Show the stable name, generation, role and current model separately. Keep the earlier generation in history. Hosted replacements can be scheduled. For invited sessions keep the explicit, expiring replacement invitation and user control of the original process. A fresh invitation must never imply access to the predecessor's DMs.

**Observed gap.** With five active human decrees, the member brief showed the newest three. An older privacy rule dropped out. The brief signaled truncation and the full record was still available. The large-join fallback also omitted decisions. This is a discoverability failure during a fresh start.

Pin durable prohibitions and unresolved failures ahead of recent activity. Give a successor its exact assignment, files, remaining risks, rejected approaches, evidence linked to the current revision and one next action. Ask it to confirm the first action and the constraints that matter before enabling writes. Measure time to the first useful result, repeated mistakes and rework after each rotation. Tune thresholds from that evidence.

Sources · `src/rotation-options.js`, `src/rotation-compactions.js:126–160`, `src/channel-access.js:145–158`, `src/work-brief.js:119–151,175–230`.

### 4. Methodology and expensive checks

The check ledger already prevents a second reservation on the same resource and asks why an identical passing check should run again. Matching depends on names and the supplied revision. A new commit, a spelling change or work done outside Council can defeat the intended economy.

For an iOS project, give one person responsibility for the integrated simulator run. Use a quick local check for a copy change, focused unit tests for logic, and one integrated run for a coherent group of navigation or platform changes. Reopen only affected tests on failure. Allow immediate escalation for a device-specific bug. Show why the method changed.

Give expensive checks stable names, resource aliases, relevant inputs, environment identity, estimated time and an evidence link. Track cumulative device minutes. A soft budget should make the lead justify the next expensive run and choose a cheaper diagnostic where useful. Never reuse a pass after a relevant input changes.

### 5. User experience and code quality

Separate observable product acceptance from implementation evidence. A unit test can prove a formatter works. A person still needs to see whether the result is legible, the empty state makes sense, keyboard navigation works and a user can recover from failure. Put a short demonstration, the exact tested revision, any missing checks and unresolved defects beside each outcome. Give high-risk changes an independent reviewer. Small low-risk changes can use focused checks without convening the whole team.

In the code, centralize the relevant readiness, permission and completion rules. Keep the existing transactional grants and version checks. Add transition tests for interrupted handoffs, edits during verification, stale clients and simultaneous channels. Test these shared rules through the UI, HTTP and MCP.

**Scale observation.** In an isolated fixture with 200 completed tasks, 2,000 synthetic messages and 200 check pairs, the project reached 3,012 events. The serialized core snapshot grew from 7,019 to 396,892 bytes. The member brief stayed at 1,392 bytes. Median local construction plus serialization for the loaded snapshot was 2.1 ms over nine measured samples. That shows payload growth. I did not measure browser latency. The channel view requests a full snapshot every 2.5 seconds. Use a revision marker to skip unchanged snapshots and page completed work. Profile browser rendering before optimizing database code.

Sources · `src/channels.js:519–550`, `web/channels.js:448–477,1435`, `web/work-desk.js:445–458`.

### 6. Suspend and resume

Pause asks members to park. Stop ends the work period and invalidates old grants. The distinction matters for external processes. Use plain descriptions such as “Pause this team” and “Save and stop for later.” On stop, show which people saved notes, which processes actually exited and what may still be running. A missing note should be conspicuous but should not prevent saving other work.

On return, offer one preflight showing the old branch and current branch, working directory, local changes, last proven revision, outstanding checks, changed instructions, task owners and seats that need reconnection. Offer a single action to continue with all safe members. For each new membership, prepare the old assignments for explicit acceptance as a group. Keep writes disabled when a previous process may still own the work. An unavailable provider should only block the affected assignments.

The four-day simulation verified persistence and rejection of stale grants. It did not exercise a literal OS restart or provider authentication. A release rehearsal should stop a mixed hosted and invited team, reboot, alter one file, leave one provider unavailable and confirm that the rest resume once without duplicating work.

Sources · `src/channel-periods.js:132–174,402–458,505–555,742–770`.

### 7. Logs for human and external review

Insights already exposes evidence, failure and rework signals. Counts alone can reward chatter. A project with one minute of active clock time and a three-day pause reported 72 hours and one minute elapsed. That matches the documented definition. It gives no measure of productive time. Show wall time, paused time, waiting for approval, waiting for another task, observed check time and unknown time separately. Avoid treating silence as inactivity.

Offer a read-only, versioned export with a manifest, ordered JSONL events and a short Markdown summary. Include stable project, period, seat, generation and task IDs, model and effort when known, timestamps, causal links, task transitions, review scope, check identity, duration and outcome, and rotation cause and recovery. Include actual provider usage only when observed. Mark missing data explicitly. Default to omitting DM content, raw terminal text, session access, full local paths and prompts. Make free-text inclusion an explicit previewed choice.

An external CLI should be able to reconstruct why a milestone closed, which tests ran twice, where work waited, whether a rotation helped and which changes caused rework, without write access or a running Council server. Test the export with known secrets in private sample data and compare reconstructed totals to the UI.

Sources · `src/work-insights.js:27–104,166–209`, `src/channel-session-report.js:27–48`, `bin/council-of-bots.js:179–215`, `src/channel-access.js:107–139`.

### 8. Progress without constant human involvement

Notifications can wake a member. A running process alone does not establish that the member understood a request. Track the last meaningful transition and the next expected event for each task. Distinguish an unaccepted assignment, work in progress, an external job with a known duration, waiting on an owner and a genuine human decision.

At a missed expectation, check state once, ask the owner once, then have the lead reconcile evidence or transfer the work safely. Keep adjacent work moving. Escalate one precise question only when an authority decision or failed recovery actually requires it. Bound automatic retries and reminders so a stuck team cannot consume the night talking to itself. A healthy project should also know when to finish and stop spending.

### 9. Brainstorming

Preserve separate conversation rooms. They already support a lineup, distinct viewpoints, rounds, passing, early settlement and pause or resume. The round machinery was largely unchanged by this branch. The work home places “Conversations & tools” beside Recent work. Make “Brainstorm” and “Start work” equally discoverable while remembering the last mode.

Give brainstorms a focused optional format. Collect independent first takes before revealing them, compare two or three alternatives, invite one dissenting case and close with the best-supported choice, key uncertainty and a cheap experiment. Stop when another round adds no new evidence or the budget is used. Offer “Start work from these ideas” with editable, selected material only. Leave membership, credentials, private notes, decision authority and spending permission in the original room. A conversation must be able to end with no project at all.

Sources · `web/work-home.js:94,283`, `web/app.js:1603–1626`, `README.md:158–176`, conversation lifecycle and round progress tests.

## Delivery order and proof

1. **Make completion trustworthy.** Fix the approval and milestone rules, report collisions and question accounting. Run cross-client regression cases for earlier failures, withdrawn approvals and same-minute reports.
2. **Make recovery bounded.** Reconcile stalled rotations and abandoned checks. Carry durable constraints through handoffs. Rehearse a full restart and a provider outage. Every outstanding assignment should have one owner or an explicit recovery action.
3. **Make good methods inexpensive.** Align verification defaults, share check identity and detect cross-channel workspace conflicts. Run the same small multi-change project with and without batching. Compare device minutes, missed defects and time to useful evidence.
4. **Make improvement measurable.** Add the offline export and test it against a known project. Streamline launch and return, then give brainstorming its own front door and opt-in handoff.

For the next real trial I would compare three projects on the same hardware and provider settings where possible. Use a research decision with conflicting sources, an application change with a costly integration check and a multi-day mixed-provider project with a failed takeover. Record time to the first accepted assignment, time to the first useful result after a return, duplicate expensive checks, unresolved failures at completion, human interventions and reopened defects. Count a run as successful only when the user-visible outcome also passes review.
