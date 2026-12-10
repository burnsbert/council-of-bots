# Technical design: project planning in work channels

Date: 2026-12-09. Status: draft for review. Nothing here is implemented yet.

**Base:** branch `revised-work-channels` at `afc3bfa`. Work happens on that branch. Line references are to that commit.

This design replaces the earlier draft, which was written against `main`. That branch already built three of the ideas we discussed, so this plan builds on them instead of adding parallel features.

## What we want

1. **Research, requirements and design** are named parts of the work, before or during the project. Review and verify are named too.
2. **Milestones:** ordered goals along the way, one active at a time, on their own tab.
3. **Key reference documents** that are easy to find, for the human and for agents.
4. **Waiting on the human only when it's truly needed.**

## What `revised-work-channels` already gives us

| Built on the branch | What it covers | What's still missing for our goals |
|---|---|---|
| **Q&A tab** (`src/channel-questions.js`). Versioned questions with lettered options, a `recommended` option and `blocksTaskIds`. The orchestrator may give a *working answer* after 10 minutes, and the human can countermand it at any time. | Most of "don't wait on the human" | (a) The shared guidance still tells agents to ask by DM (`src/channels.js:43`). (b) Nothing marks a question that must not get a working answer, such as a deploy. (c) Agents aren't told to keep working on the recommended answer while they wait. |
| **Files tab** (`src/channel-files.js`). Registered files plus files found automatically in the channel folder, with categories `notes`, `tech-design`, `project-plan`, `report`, `handoff`, `review`, `other`. Reads are checked against the channel and project folders on every request. Raw files are served sandboxed. | The storage, safety and viewer for documents | There's no notion of a *key* document: every file is listed equally, newest first. No `requirements` or `research` category. No "current" or "superseded" state. Agents' channel snapshot doesn't include documents. |
| **Summary tab** (`src/channel-summary.js`). Goals and progress kept by the team lead, refreshed on a schedule. | Where the project's goals are written down | No ordered milestones and no notion of what the team is focused on now. |
| **Unified tool list** (`channelToolDefinitions`, `src/channel-bound-mcp.js:20`). Shared by launched orchestrators and by `council-of-bots mcp` in agents' own sessions. | New tools reach every agent in one place | The tool list itself is all that's needed. |
| **Relevance-filtered wakes** (`src/channel-notifications.js:28-38`, `:274-365`, `:419-422`). | Agents are woken only by events that concern them | New event types need relevance rules. |
| **Continue in a new channel** (`src/channel-continue.js`). Hands off to a new channel, with a handoff document written by a short-lived supervisor agent. | Carrying work forward | The handoff doesn't know about milestones or key documents. |

Still unchanged from `main`:
- Tasks have no kind (`src/channel-tasks.js`).
- The team lead duty, including the "defer to the human" rules for a lead with no orchestrator (`src/channel-team-lead.js:52-53`).
- The rule to ask the human which git branch to use (`src/channels.js:32`).

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Not waiting on the human is done through Q&A.** No "assumed decisions". | Q&A already has versions, a recommended option, working answers and countermands. Two mechanisms for one job would confuse agents. |
| D2 | **Key documents are a layer on the Files registry**: a `key` flag, a `status` and two new categories. No separate documents table. | Files already solves storage, path safety, previews and discovery. A second registry would point at the same files. |
| D3 | **Milestones get their own table and their own tab.** The Summary tab links to the active milestone. | You asked for milestones as their own tab. The Summary tab stays the short readout of goals and progress. |
| D4 | **Task kind is an optional field in the task's JSON**: `research`, `requirements`, `design`, `build`, `review`, `verify`, or none. Older tasks keep no kind. | Tasks are stored as JSON, so this needs no migration. Guessing a kind for old tasks would mislabel them. |
| D5 | **Each kind changes behavior**: what completing it requires, who should own it, and whether it may run ahead of the active milestone. | A kind that changes nothing is just a label. |
| D6 | **The server enforces only "a milestone completes after a passing verify"**, and the human can override it. Focus and reviewer independence are guidance plus UI cues. | Hard rules deadlock small teams. The verify rule is the one that keeps "done" honest. |
| D7 | **One helper, `src/channel-event-types.js`, decides which event types count as coordination events.** | The same list is hand-written in five places today: `src/channel-sessions.js:23` and `:25`, and `src/channel-notifications.js:28-38` and `:419-422`, with the HTTP allowlist and `src/channel-access.js:86` covering the matching routes. Adding milestones would mean adding a prefix in each place. |
| D9 | **With no orchestrator, the human is a co-lead.** Important decisions are flagged for review without blocking, and one "Needs you" strip shows everything waiting on the human. With an orchestrator, important decisions are still flagged and shown, already approved, with Endorse selected. | Eric (2026-12-09): with no orchestrator the user is likely watching and weighing in on implementation decisions. Flagging keeps them in the loop without stalling the team. |
| D8 | **New lead rules go in the team lead duty** (`src/channel-team-lead.js`), not in the orchestrator guidance. | The orchestrator guidance can be replaced in Settings (`src/orchestrator.js:13-18`), so anyone who customized it would miss these rules. |

## 1. Not waiting on the human (Q&A gaps)

- **Ask through Q&A, not by DM.** Rewrite `channelQuestionGuidance` (`src/channels.js:43`) to say:
  - ask with `channel_question_create` or `POST /questions`
  - always mark one option `recommended`
  - list `blocksTaskIds` only for work that truly can't go on without the answer
  - keep working on everything else meanwhile, and on blocked work assume the recommended answer where that can easily be undone
  - only true hard stops wait
  This text reaches the orchestrator prompt, the invitation prompt and the join instructions, so all of them change together.
- **Hard stops.** Add a hard-stop list to `channelWorkGuidance` (`src/channels.js:30`). Only these wait for the human:
  - actions that reach outside or can't be undone (deploy, publish, deleting data, pushing anywhere except the work branch)
  - money, credentials or access the team doesn't have
  - changing the project's goal
- **`requiresHuman` on questions.** A new boolean, set when the question is created or edited. While it is set, `orchestrator_answer` is refused with 409 ("This question needs the human's answer"), and the Q&A tab marks the question "Needs you". The 10-minute reminder (`src/channel-questions.js:44-67`) skips these questions.
- **No working answers without an orchestrator (O2, decided).** Leaving out the orchestrator is how the human says they want to stay involved and sign off as the project unfolds. So only the orchestrator gives working answers, as the branch does now. In a channel with no orchestrator, questions wait for the human. Agents keep working on everything the question doesn't block, but nobody answers it in the human's place.
- **Git branch** (`src/channels.js:32`). With an orchestrator: if the brief names no branch, the orchestrator picks one, records it in the decision list, and tells the human in the channel. With no orchestrator: agents keep asking the human, as today.
- **A lead with no orchestrator** (`src/channel-team-lead.js:52-53`, O3). Unchanged: it keeps deferring to the human on assigning work and on decisions, for the same reason as O2.

## 1b. The human as co-lead when there's no orchestrator

Having no orchestrator means the human wants to stay involved. They act as a co-lead alongside the team lead, are more likely to be watching, and are more likely to weigh in on implementation decisions. So **important decisions are flagged to the human**, and the human has one place to see everything that wants them.

Mockups: https://claude.ai/artifact/BNN65fZ7RhTBWF6LZr78UA

**Flagging decisions** (`src/channel-decisions.js`), in both modes:
- **A new `review` field on a decision:** `{ flaggedBy, reason, at, endorsedAt, overruledAt, explainRequestedAt, explanations }`.
- **Who flags:** any agent, with a short reason. With an orchestrator, the guidance asks the orchestrator to flag. Without one, it asks whoever records the decision.
- **`unflag`:** the team lead, for a flag made by mistake.
- **Flagging doesn't block anything.** The decision still takes effect by the usual rules. With no orchestrator, that means once at least half of the other agents agree (`src/channel-decisions.js:29-33`).
- **The kinds of decision below are guidance only.** They aren't stored on the flag or shown on the card (Eric, 2026-12-09: the tags made the cards confusing).

**What the human can do with a flagged decision:** three buttons, the same in both modes (Eric, 2026-12-09).
- **Overrule.** Opens a text box: "Tell the team what to do instead." Submitting needs text. It ends the decision, with disposition `overruled`, and records the text as a human decree that links to the decision it overrules. Both use what's already there: a direct retire and a decree. Every agent is woken, as for any decree.
- **Endorse.** Records `endorsedAt`, and the card says "You endorsed this decision · time · The agents aren't told." **No agent is told:**
  - The endorse path still writes a `decision.endorse` event, because every decision change goes through `commit` (`src/channel-decisions.js:76-90`) and the browser updates from events.
  - The agent paths drop that event type: no wake, no alert, and it's left out of the history agents read. I believe that means the alert filter (`src/channel-notifications.js:28-38`) plus the history read, but I haven't traced the history path yet.
  - Endorsing changes no decision rule. It doesn't count as an agent's agreement on a proposal.
- **Explain more.** Asks for more detail. It goes to the orchestrator if there is one, otherwise to the agent that proposed the decision, and wakes that agent. The agent answers with a new `explain` action, and its text is added to `explanations` and shown on the card. Until then the card says "You asked … to explain more · time · Its answer will show here." Nothing is paused meanwhile.

**How the two modes differ:**

| | No orchestrator | With an orchestrator |
|---|---|---|
| Where it shows | "For your review" on the Decisions tab, counted in the strip | "Important decisions" on the Decisions tab. No strip, and nothing is counted as waiting. |
| Approval line | None. The status chip shows where the agreement stands. | "The Orchestrator has approved this decision." Shown only when the orchestrator did approve it. |
| Endorse | Not selected until the human clicks it. Clicking it clears the decision from the strip. | **Selected by default**, because the human delegated to the orchestrator. Clicking it anyway does no harm. It records the endorsement and shows the notice. |

- **Tentative milestone changes count as flagged automatically** (section 3).

**What counts as important** (settled by judgment 2026-12-09 at Eric's request). This lives in the team lead instructions for both modes, and in the shared work guidance for any agent that records a decision. The Decisions tab shows the same list, as plain text, under "What gets flagged?" so the human knows what to expect. Flag a decision when it:
- picks between real alternatives: architecture, data model, interfaces or APIs, libraries, tools
- adds or drops scope, or changes the milestones or the "Project shape" decision
- goes against the requirements or design document
- changes something users would notice: behavior, UX, performance, security or privacy
- is hard to undo: data formats, migrations, public interfaces, or anything outside the repo

- **Not flagged:** naming, internal structure that is easy to change, test layout, the order work gets done in, and choices the requirements or design already made.
- **When unsure, flag it.** A missed flag costs the human more than an extra one.
- **Group related choices** into one decision instead of flagging each one, so the review list stays short.

Agents record those implementation choices as decisions, so they can be flagged. Today many are only mentioned in messages.

**The "Needs you" strip**, built in `web/channels.js`, sits above the tabs **only in channels with no orchestrator**, next to a note saying the human leads the project with the team lead. It is the attention strip from the Dec 6 vNext proposal (2.2), which that branch didn't build. It shows counts that link to the matching tab:
- questions waiting for an answer
- decisions for review
- tentative or contested milestones
- tasks and handoffs assigned to the human
- open petitions

The browser tab title starts with the total, for example "(3) Scout QA agent · Work channel", so a human watching another tab sees it. The client works all of this out from the snapshot, with no new server state.

**Where this lives:**
- **The strip exists only when there's no orchestrator** (decided 2026-12-09).
- **Flagging works in both modes.** Eric (2026-12-09) asked for flagged decisions to show with an orchestrator too, with its approval stated and Endorse selected. This replaces the earlier rule that refused `flag` while there's an orchestrator.
- If an orchestrator is assigned later, the strip disappears. Flagged decisions move to "Important decisions". Endorse is selected by default only on the ones the orchestrator approved.

## 2. Task kinds

New fields in `channel_tasks.data` (`src/channel-tasks.js:137-144`):

| Field | Values | Notes |
|---|---|---|
| `kind` | `research`, `requirements`, `design`, `build`, `review`, `verify`, `null` | Optional. A missing field (older tasks) or `null` means no kind fits. Set on create, and changed or cleared with `edit`. An unknown value returns 400. |
| `milestoneId` | milestone ID or `null` | Added in slice 3. Set with `edit`. The milestone must be planned or active. |
| `covers` | list of task IDs | Review and verify tasks only: the work being checked. When `edit` changes a task's ID, every `covers` list that names it is rewritten in the same transaction. |
| `outcome` | `pass`, `fail` or `null` | Required when completing a review or verify task. |
| `fileId` | Files registry ID or `null` | Set when a research, requirements or design task is completed. |

Completing a task (`src/channel-tasks.js:218-224`) now depends on its kind:

- **research, requirements, design:** completion needs a `file` (a path, as `POST /files` accepts) or a `fileId`.
  - In the same transaction, the server registers the file in Files and sets `taskId`. The category comes from the kind: research → `research`, requirements → `requirements`, design → `tech-design`.
  - Requirements and design documents are registered as key and current. Research documents are not key unless the lead marks them.
  - `delivery` defaults to `not_applicable`. If `evidence` is left out, it becomes "Document: PATH".
- **review, verify:** completion needs `outcome` and `evidence`. `delivery` defaults to `not_applicable`.
- **build, and tasks with no kind:** unchanged from today.

**Reviewer independence (D5, D6):** if a review or verify task's owner also owns a task in its `covers`, the card is flagged "checked by its builder". This is shown, not enforced.

**Tools and UI:**
- `channel_task_create` and `channel_task_update` (`src/channel-bound-mcp.js:92`, `:109`) take `kind`, `covers`, `outcome` and `file`. Their descriptions state the completion rules.
- Task cards show a kind chip, and no chip for a task with no kind.
- The task tabs get a kind filter that includes "No kind".
- The task dialog shows a kind field, empty by default with "No kind" as a real choice. Its completion fields change by kind: a file path for document kinds, and pass/fail for review and verify.

## 3. Milestones

**New table and module**, `src/channel-milestones.js`, following the task table's pattern:

```sql
CREATE TABLE IF NOT EXISTS channel_milestones(
  channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  id TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL, position INTEGER NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY(channelId,id));
```

**Fields:**
- `id`: `M-1`, `M-2`…, matching `Q-1`. IDs are never reused, and the order lives in `position`, so reordering never renames anything.
- `title`: up to 200 characters.
- `outcome`: "done when", up to 4000 characters.
- `status`: `planned`, `active`, `done` or `dropped`.
- `evidence`, `createdBy`, timestamps and `version`.

**Worked out on each read:**
- `tasks: { total, finished }`
- `lastVerify: { taskId, outcome } | null`

**Actions** (each needs the current version; a mismatch returns 409):

| Action | Rule |
|---|---|
| `create` | Added at the end, or `before` a named milestone |
| `edit` | title and outcome |
| `move` | `before: ID` or `position`. Positions are renumbered in one transaction. |
| `start` | Must be planned, with no other milestone active (otherwise 409) |
| `complete` | Must be active and needs `evidence`. The latest completed verify task in it must have passed. The human may complete it without one, and that is recorded. |
| `drop` | Needs a note. Its unfinished tasks become unscheduled, with their IDs listed in the event. |
| `reopen` | Needs a note. The milestone goes back to planned. |

**Who can act:** the team lead and the human. Other agents read milestones and suggest changes in the channel.

Nothing starts the next milestone automatically. The lead replans, then starts the next one, in the same turn.

### Tentative changes when there's no orchestrator (O8)

With an orchestrator, its milestone changes are simply in effect, as with its decisions.

**With no orchestrator, every milestone change the team lead makes is tentative.** It takes effect at once, so the team keeps moving, but stays marked tentative until the human confirms it:

- **Recording it:** the milestone gets `tentative: { action, by, at, previous, objections: [] }`. `previous` holds the `status` and `position` it had before, so the change can be undone in one step.
- **The human:**
  - `confirm` clears the mark.
  - `undo` puts back `previous` (for example a started milestone goes back to planned, or a dropped one comes back) and records why. Unscheduled tasks from a drop are not reattached automatically; the event lists them.
  - The human's own changes are never tentative.
- **Other agents:**
  - Any other active agent can `object`, with a reason, and can `withdraw_objection`.
  - When **more than half** of the other active agents object, the milestone is marked **contested**.
- **When a change is contested, the team slows down and discusses:**
  - The lead starts no new work that depends on the change.
  - It sets out the objections in the channel and discusses them with the team.
  - Then it revises the change (a new tentative change), withdraws it (`undo` by the lead), or leaves it for the human.
  - The change stays in place meanwhile, and the human can settle it with `confirm` or `undo`.
- **Where this lives:** the slowing down is guidance. The server only records objections and works out whether a change is contested (D6).
- **Key documents are not tentative.** Making a document key or superseding one stays plain bookkeeping, and the human can unmark either.
- **Wake rules:**
  - an objection wakes the lead
  - a change becoming contested wakes every agent and shows on the human's Milestones tab
  - the human's `confirm` or `undo` wakes the lead
- **UI:** a "Tentative" chip with Confirm and Undo buttons for the human, an Object button for other agents, and a "Contested" chip that lists the objections.

**Wiring:**
- **HTTP routes:** `GET/POST /milestones` and `GET/POST /milestones/:mid`. The GET routes go in the ended-channel read list.
- **Path allowlist:** `src/channel-access.js:86`.
- **Tools:** `channel_milestones`, `channel_milestone_create` and `channel_milestone_update`, added to `channelToolDefinitions`.
- **Snapshot:** add `milestones` (`src/channels.js:398`).
- **Deleting a channel:** remove its milestones too (`src/channels.js:877`).
- **Join instructions:** a new `milestoneInstructions(api)` section.
- **Text reads:** `describeEvent` (`src/channel-read-link.js:54`) gets wording for milestone events.
- **Wake rules** (`src/channel-notifications.js`, through the D7 helper), in addition to the tentative-change rules above:
  - the team lead wakes on every milestone event
  - a worker wakes on `milestone.started` and `milestone.completed` only if it owns an unfinished task in that milestone
  - a worker wakes on `milestone.dropped` if one of its tasks was unscheduled
- **Summary** (`summaryInstructions`, `src/channel-summary.js:166`): progress is written against the active milestone. The Summary tab shows a "Current milestone" line that links to the Milestones tab.
- **Continuing a channel** (`src/channel-continue.js:69-76`):
  - the supervisor's input data includes milestones
  - the new channel's brief lists the milestones not yet done
  - copying them into the new channel automatically is left for later (see O7)
- **UI:** a new `web/channel-milestones.js` module, registered in `src/server.js` and the `package.json` check script.
  - The tab sits after Activity: Activity, **Milestones**, Active tasks, Completed tasks, Decisions, Q&A, Summary, Files.
  - The active milestone is at the top, expanded: "done when", progress, its tasks and the latest verify result.
  - Planned milestones follow in order, with up/down buttons.
  - Done and dropped milestones are collapsed at the bottom.
  - The channel header shows "M-2 · Title · 3/7" under the brief.
- **Task tabs:** active tasks are grouped by milestone (active first, then unscheduled, then later ones), and each card gets a milestone chip.

## 4. Key documents (in the Files tab)

Changes to the Files registry (`src/channel-files.js`):
- **Categories:** add `requirements` and `research` to `CATEGORIES` (`:8`). Update `guessCategory` so names containing "requirements" or "prd" map to requirements, and names containing "research" map to research.
- **New fields** on registered files: `key` (boolean), `status` (`current` or `superseded`) and `supersededBy` (a file ID).
- **New action** `POST /files/:id` with `{ action: "set_key" | "unset_key" | "supersede", by? }`, for the team lead and the human only. Registering a file stays open to every member. Agents can't make their own file key; they ask the lead.
- **Superseding** a document clears `key` on the old one and sets it on the replacement.
- **Snapshot:** `keyFiles`, only the key and current documents, as `{ id, title, category, relPath, description }`. Agents learn about the canonical documents without having to list every file. Kept small: descriptions are already capped at 2000 characters, and the snapshot copy cuts them to 300.
- **Files tab** (`web/channel-files.js`): a **Key documents** section at the top, grouped by category, with buttons for the lead and the human to make a document key or supersede it. All other files stay below, newest first, as now.
- **Tools:** `channel_file_update`, for key and supersede. `channel_file_register` (`src/channel-bound-mcp.js:286`) gains the two new categories.
- **Where documents go:** the guidance says the channel folder by default. If the brief asks, they go in the project folder, and Files already reads both.

## 5. Lead guidance

Add a `planningBullets` block to both duties in `src/channel-team-lead.js`. Add one line each to the short `teamLeadInstructions` and to `teamLeadReminder`. Draft:

> How to shape the project:
> - **At the start, size it, and record that as a decision named "Project shape".**
>   - Small (a clear goal, a few deliverables): tasks only.
>   - Medium: milestones, plus research tasks for anything you would otherwise guess, and a short design document if there are real choices.
>   - Large or unclear: M-1 is "Shape the project". It holds research tasks, a requirements task if *what* to build is unclear, and a design task if *how* has real alternatives. Its documents become key files and the plan for M-2 onward.
> - **With no orchestrator, the human is your co-lead.** Record important decisions and flag them for the human's review. That means choices between real alternatives in architecture, data, interfaces, dependencies or tools; scope or plan changes; departures from the requirements or design; trade-offs users would notice; and anything expensive to undo. When unsure, flag it, and group related choices into one decision. Flagging doesn't stop the work. Expect the human to weigh in, and when they do, their call wins.
> - **With an orchestrator, you (the orchestrator) flag important decisions too,** using the same list. You approve them as usual. The human sees them already approved and may overrule one or ask you to explain more. When asked, answer with the decision's `explain` action.
> - **With no orchestrator, your milestone changes are tentative.** Make them, say so in the channel, and keep going: the human can confirm or undo them. If more than half of the other agents object to one, slow down. Start no new work that depends on it, set out the objections, and discuss them. Then revise the change, withdraw it, or leave it for the human.
> - **Run one milestone at a time.**
>   - Assign build work, and tasks with no kind, only from the active milestone.
>   - Research and design for the next milestone may run ahead.
> - **Before completing a milestone, a verify task must check its "done when" and pass.**
>   - Give review and verify tasks to someone other than the builder when you can.
>   - When a check fails, open build tasks for what failed and verify again.
> - **When a milestone completes:**
>   - Re-read the remaining milestones against what the team learned. Reorder, split or drop them.
>   - Start the next one, and update the summary, in the same turn.
> - **Open a research task whenever the plan rests on a guess**, at any point in the project.
> - **Give a task a kind when one fits, and leave it empty when none does.** Don't add kinds to older tasks.
> - **Keep key documents to the canonical references.** Supersede old versions, and leave working notes unmarked.
> - **Don't wait on the human except for the hard stops.** Ask in Q&A with a recommended answer, and keep going. If you are the orchestrator, give a working answer once it is due. With no orchestrator, the human answers: keep working on what the question doesn't block.

## Delivery

All slices go on `revised-work-channels`, one commit (or more) per slice. Each slice ends with `npm run check`, the full `npm test`, and a usability pass in the running UI. That pass means restarting your server on this branch, after checking for launched orchestrators.

1. **Foundation, not waiting on you, and you as co-lead.** Flagging decisions, the "Needs you" strip and the browser tab title count (milestone counts join in slice 3). The D7 helper (behavior unchanged, existing tests must still pass). The question guidance and hard stops. `requiresHuman`. The orchestrator picking the branch.
2. **Task kinds.** Kinds, `covers`, `outcome`, the completion rules, tools and UI. Until slice 4 lands, document kinds use plain registration through Files.
3. **Milestones.** The table, routes, tools, tab, header, verify rule, wake rules, Summary line and continuation input.
4. **Key documents.** The categories, key and supersede, `keyFiles` in the snapshot, the Files tab section, and registering documents when document tasks complete.
5. **Lead guidance.** `planningBullets`, written last so it describes what actually exists.

### Tests

New tests follow the existing `node --test` pattern. Each one is proven by introducing a deliberate bug, watching the test fail the expected way, then reverting.

| Test | Covers |
|---|---|
| `test/channel-decisions.test.js` (extend) | Flag needs a reason, in both modes. Unflag is lead only. Endorse, overrule and explain-request are human only. Overrule needs text, ends the decision as `overruled` and creates a linked decree. Endorse sends agents nothing: no wake, no alert, and not in the history they read. Explain wakes the orchestrator, or the proposer when there's no orchestrator. `explain` appends text. Flagging changes no decision rule. |
| `test/needs-you-strip.test.js` (new) | Strip counts and links for each source; title count; nothing shows when nothing is waiting; never shown when there's an orchestrator; an endorsed or overruled decision leaves the count |
| `test/channel-questions.test.js` (extend) | `requiresHuman` refuses working answers and skips the reminder; a team lead that isn't the orchestrator still cannot give a working answer |
| `test/channel-tasks.test.js` (extend) | No kind on old rows, never rewritten; clearing a kind; rejecting an unknown kind; document-kind completion registers the file; review and verify need an outcome; `covers` is rewritten when a task ID changes |
| `test/channel-milestones.test.js` (new) | Lead changes are tentative only when there's no orchestrator; confirm and undo are human-only, and undo restores status and position; the contested threshold (more than half of the other active agents); objections from agents who left don't count; One active milestone; reorder renumbering; complete needs a passing verify, with the human override; drop unschedules tasks; permissions; version conflicts; events |
| `test/channel-files.test.js` (extend) | The new categories; key and supersede permissions; `keyFiles` in the snapshot; path safety still holds |
| `test/notifications.test.js` (extend) | Who wakes for each milestone event; the helper keeps every current wake decision the same |
| `test/channel-mcp.test.js`, `test/revised-channels-integration.test.js` (extend) | New tools work through both the launched orchestrator and `council-of-bots mcp`; milestones survive continuation input and channel deletion |

## Open decisions

| # | Question | Recommendation |
|---|---|---|
| O1 | Key documents as a section of the Files tab, or a separate Documents tab | **Decided 2026-12-09: a section at the top of the Files tab** (mockup option A). |
| O2 | Whether the team lead can give working answers when there's no orchestrator | **Decided 2026-12-09: no.** Having no orchestrator means the human wants involvement and sign-off. |
| O3 | Whether a lead with no orchestrator assigns unowned work without waiting | **Decided 2026-12-09: no.** It follows from O2: the lead keeps deferring to the human. |
| O4 | Whether the 10-minute working-answer delay stays fixed | Keep it fixed for now. Make it a setting if it proves wrong in use. |
| O5 | Whether `release` is a task kind | No. The hard stops and `requiresHuman` cover it. |
| O6 | Whether the server rejects build tasks outside the active milestone | Not yet. Guidance and UI only, and harden it if leads ignore them. |
| O7 | Whether continuing a channel copies unfinished milestones into the new channel | Not in this pass. Listing them in the new brief is enough until we see how it gets used. |
| O8 | With no orchestrator, whether the team lead may change milestones by itself | **Decided 2026-12-09:** yes, as tentative changes. The human can undo them, and if more than half of the other agents object, the team slows down and discusses (section 3). |
| O9 | Whether decisions with no orchestrator should move to the same tentative model | Not in this pass. Today such a lead's agreements wait for support from at least half of the other agents before taking effect. Revisit once the milestone version has been used. |

## Alternatives rejected

- **Assumed decisions** (the earlier draft): duplicates Q&A.
- **A separate documents registry** (the earlier draft): duplicates Files.
- **Milestones inside the Summary tab:** you asked for their own tab, and Summary should stay a one-minute read.
- **Milestones as parent tasks:** accept and handoff don't apply to them, and they would clutter the task tabs.
- **A channel-wide phase field:** too rigid. The "Shape the project" milestone covers it.

## Risks

- **Snapshot size:** the snapshot is sent every orchestrator turn and now includes questions too. This is why only key documents go in it, and why milestone task counts are computed rather than full task lists.
- **Leads may skip sizing or the focus rule:** watch real use before adding server rules (O6).
- **The branch is already large** (32 files, about 3,800 lines added) and not yet merged into `development`. Adding more before it's proven in use makes it harder to review. The alternative is to merge it into `development` first and build this as a second branch.

## Implementation log (decisions made while building, 2026-12-09)

Eric asked me to build all five slices and decide open questions myself, keeping track of each call. Each entry says what I decided and why.

| # | Question | What I decided | Why |
|---|---|---|---|
| L1 | Commit the work? | **Left uncommitted** on `revised-work-channels` for Eric to review. | His standing rule: commit and push only when he asks. |
| L2 | Does Endorse reach agents when there's no orchestrator? | **No, in both modes.** The endorse event is addressed to the human alone (`recipientId: "human"`), so every agent path already skips it: history, alerts, long polls and the orchestrator's wakes. | Endorsing changes nothing the agents must act on. One rule for both modes is easier to trust. |
| L3 | O4–O7, O9 | **Took each recommendation:** keep the 10-minute delay fixed (O4); no `release` kind (O5); the focus rule is guidance only (O6); continuing a channel lists unfinished milestones in the new brief but doesn't copy them (O7); decisions keep their current rules (O9). | They were the recommendations, and none blocks anything. |
| L4 | Baseline | `npm test` before any change: 416 tests, 413 pass, 2 skipped, 1 failure in `test/participants.test.js:685` ("Agent process exited (null)"). That failure predates this work. | So later results can be compared. |
| L5 | Can the human overrule an agreement nobody flagged? | **Yes, any agreement in force or proposed.** Decrees can't be overruled; the human revises them instead. | The human could already retire any agreement. Overrule only adds the decree that says what to do instead. |
| L6 | Who removes a flag? | **The team lead, or the agent who flagged it.** The plan said lead only. | The flagger fixing their own mistake shouldn't need the lead. |
| L7 | Who answers "Explain more" with no orchestrator? | **The agent who proposed the wording; the team lead if that agent has left.** Asking again while an answer is pending changes nothing. | The proposer knows why. |
| L8 | Endorse an unflagged decision? | **No (409).** Endorse and Explain more appear only on flagged decisions. | Matches the mockup; unflagged decisions show the usual controls. |
| L9 | Where does an endorsed decision go? | **No orchestrator:** it leaves "For your review" and shows "You endorsed this decision · time" in the main list. **Orchestrator:** it stays in "Important decisions", as the record of what mattered. | The strip and the review list count only what still waits on the human. |
| L10 | Does an endorsement survive a wording change? | **No.** When new wording takes effect on a flagged decision, `endorsedAt` clears and it returns to review. | The human endorsed the words they read. |
| L11 | Q&A countdown with no orchestrator | **Hidden.** It said "Working answer eligible in N min", but with no orchestrator nobody gives one (O2). Questions marked `requiresHuman` show "Needs your answer" and "Only you can answer this." | The countdown promised something that wouldn't happen. |
| L12 | Existing tests that quoted the old wording | **Updated** `test/channels.test.js` to check the new rules (asking in Q&A, the orchestrator picks the branch, the hard-stop list). | The wording change was the point of the plan. |
| L13 | When do the `requirements` and `research` file categories arrive? | **Slice 2**, not 4. | Document tasks register their file under those categories when they complete. Key and status still arrive in slice 4. |
| L14 | Renaming a task that other tasks check | Every `covers` list naming it is rewritten in the same transaction, and those tasks' versions go up, with no event of their own. | The bumped version makes stale copies refetch. The rename's own event already tells everyone. |
| L15 | A review task's kind changes to one that checks nothing | Its `covers` list is dropped. Sending `covers` with such a kind is refused (400). | `covers` only means something on review and verify tasks. |
| L16 | Completing a document task with a file already in Files | It keeps its title and description; its category follows the task's kind and it links to the task. | The kind says what the document is. A title the agent chose is worth keeping. |
| L17 | Reopening a finished document or check task | Its `outcome` and `fileId` clear. The document stays in Files. | Reopening means the work isn't done; the document still exists. |
| L18 | What the completion form asks for | Document kinds: the path, with evidence optional. Check kinds: Pass or Fail plus evidence. Both hide "Completion stage", which defaults to Not applicable. Other tasks are unchanged. | It asks only for what each kind needs. |
| L19 | Is the lead's *new* milestone tentative too? | **Yes.** Every plan change is: create, edit, move, start, complete, drop, reopen. Undoing a tentative create drops the milestone and keeps its record. | Adding a stage changes the plan as much as moving one does. |
| L20 | What does undo restore? | Everything the change touched: status, position, title, outcome and the timestamps. If the lead makes a second change before the human answers, the first restore point is kept, so undo goes back to what was last settled. Each new change clears the objections. | Undoing only the latest of two tentative changes would leave half a change in place. |
| L21 | The human changes a milestone that has a tentative change | That settles it (the mark clears, recorded as confirmed). | The human acting on it has taken the change on. |
| L22 | Undo would make a second milestone active | **Refused (409)**, naming the active one. | One active milestone at a time. |
| L23 | Who can undo? | The human, and the team lead for its own change (with a note). Only the human confirms. | Matches O8: the lead may withdraw a contested change. |
| L24 | Can a task be put in a milestone when it's created? | **Yes**, with `milestoneId` on create as well as edit. The milestone must be planned or active. | It saves a second call. |
| L25 | Wake on `undone` | Besides the lead, a worker wakes if it has unfinished work in the milestone. | Undoing a start or drop changes what that worker should do. |
| L26 | The orchestrator's event pump filter (`channel-sessions.js` pump) | **Left as is.** It only picks who a reply goes to, and widening it to all coordination types would make the reminder (which has no author) send replies to nobody. | D7 said behavior must not change. |
| L27 | Continuing a channel | The supervisor's input includes every milestone. The new brief lists those still planned or active, with their done-when text; none are copied (O7). | As planned. |
| L28 | Move up and Move down on the Milestones tab | They step past the neighbouring *planned* milestone, not the raw position, so moves past a done milestone still change what you see. | A raw position counts done and dropped milestones too. |
| L29 | Making a key document of a file that was only found in the channel folder | It's registered on the way, by whoever made it key. | The human sees found files in the tab and shouldn't have to register one first. |
| L30 | Re-registering a superseded document | It stays superseded (and not key) until the lead or the human makes it key again, which also clears "superseded". | Registering again shouldn't quietly bring back an old version. |
| L31 | Do key document changes wake agents? | **No.** They're recorded in activity (`file.updated`), and agents see the current list as `keyFiles` in the snapshot. | Nothing in the plan asked for a wake; agents read the snapshot when they plan. |
| L32 | Document tasks and key | Completing a requirements or design task makes its document key. Research documents aren't key. | As planned. |
| L33 | Buttons on a decision under review | **Only Overrule, Endorse and Explain more.** Propose revision, Retire and Withdraw proposal are hidden there. | Per the human's direction that those three are enough. Flagged decisions show only in the review section, and Overrule works on any agreement, proposed or in force. |
| L34 | Where review notices sit | "You endorsed…" and "You asked … to explain more" sit right under the buttons, above the Overrule form. | They were below the open form, where they read as part of it. |
| L35 | Q&A tab layout | Added styles for the Q&A board (padding and scrolling like the other boards, radio buttons next to their choices, Answer button not stretched). | The board had no styles since it was added (commit 7ec3bfb): radios floated away from their labels. The "Needs you" strip sends the human straight there. Pre-existing, so easy to revert if unwanted. |
| L36 | Replacing a key document | The picker starts on "Choose a file…" and Replace stays disabled until a file is chosen. Files of the same category come first and superseded ones last. Escape closes it. | It used to preselect the first file in the list, so one quick click could replace requirements with an old design. |
| L37 | A check task naming an unknown task | The error names it: "NOPE-1 isn't a task in this channel". | The generic "Task not found" didn't say which ID in the list was wrong. |
| L38 | Order of task groups | Active milestone, then unscheduled tasks, then later milestones in order. | Unscheduled work (research running ahead, chores) can be picked up now; later milestones can't. |
| L39 | Activity lines for review events | Read as sentences: `Bob flagged the decision "Payment provider" for your review - reason`, `Human endorsed the decision "…"`. | The first wording ran the verb and the title together. |
| L40 | Can agents see an endorsement? (review finding) | **They can read it, and that's fine.** No event, alert or wake reaches them, but `review.endorsedAt` is stored on the decision, so agents see it in `GET /decisions` and the snapshot. Eric (2026-12-09): keeping it secret isn't critical. What matters is no special notification, and that a decision isn't any less decided without an endorsement when there's an orchestrator. Both hold: endorsing changes no decision rule. This corrects L2. | |
| L41 | A key document whose file is deleted or moved | It stays in `keyFiles`, marked `missing: true`, so the lead notices (Eric's choice). The lead or the human can remove it (`unset_key`) or replace it (`supersede`); a missing file can't be made key or used as the replacement. The Files tab shows Remove and Replace on it. | Before, both refused with 409, so it was stuck. |
| L42 | Finishing a document task with a path | The file keeps the title and description it was registered with, as with `fileId`. | The path form, which agents use most, replaced them with the file name and a blank. |
| L43 | Overrule's decree title | Every new decision gets its title when it's built, so the overrule decree has one ("Overrules: …"). | It had none: agents read `""` and Activity showed "undefined". |
| L44 | The milestone dialog after a save | Save is enabled again each time the dialog opens. | It stayed disabled after the first successful save, until a reload. |
| L45 | Review findings not fixed | Typed overrule text lost when the cards are rebuilt (Eric: having the submitted overrule in history is enough; it is, with its text). Clearing `requiresHuman` by the orchestrator, junk milestone action names, a stuck "Explain more" when the agent asked leaves, lowercase milestone IDs through MCP: all real but minor. | |
| L46 | Q&A cards after an answer (Eric, 2026-12-09) | The answer in force is always shown in full, in a highlighted box at the top of the card ("Your answer", "Orchestrator's working answer", or "Orchestrator's answer · endorsed by you"). The answer form is hidden behind a button, so an answered question no longer looks unanswered. A working answer has **Provide user answer** and **Endorse current answer**; any other answered question has **Change answer**. "Countermand" no longer appears to the human. | Every answered card used to end in a blank "Your updated answer" form. |
| L47 | Endorsing a working answer | A new human-only `endorse` action. It works only on an `orchestrator_answered` question and makes it `human_answered`. The working answer stays the answer, stamped `endorsedAt`. Like endorsing a decision (L40), the event is addressed to the human: no agent is woken or alerted, and agents see the question as answered. The human can still change it later. | Agents are already acting on the working answer, so nothing changes for them. |
| L48 | Q&A in Activity | Question events read as sentences with the answer, cut to 300 characters: "Human answered Q-1 "…": a) …", "Orchestrator gave a working answer to …", "Human replaced the orchestrator's working answer to …", "Human endorsed …". | The old lines ("Human: question countermanded - Q-1 …") didn't read as answers. |
| L49 | Milestones list (Eric) | Done and Dropped are separate collapsed sections. Every milestone's task list is collapsed, the active one's included. Sections and lists the human opens stay open when the list is redrawn. | |
| L50 | Project summary removed (Eric: "get rid of that, with its 15 min update") | The Summary tab, the scheduled and manual refresh requests, the summary API and its MCP tools, and the agents' and lead's instructions to write one are all removed. Continue now seeds the new channel with its brief and the milestones not yet done, without goals and progress. Older databases keep their `channel_summaries` table; deleting a channel still clears its rows there, because foreign keys would otherwise block the delete. | Nothing showed a summary any more, so agents writing one would be wasted work. |
