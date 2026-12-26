import { leadMethod } from "./work-control.js";

// Every work channel has one team lead: the orchestrator, or with none the
// oldest agent. The team lead breaks impasses and controls the task list.
// The orchestrator keeps coordinating exactly as it does; what this adds is
// ownership of the task list, the decision list and agents' roles. (The questions an
// orchestrator keeps in mind are part of its default guidance, which the human
// can override in Settings.) An oldest agent leading only because there is
// no orchestrator does the same jobs with a lighter hand and defers more to the
// human on assigning work and on decisions.
//
// The duty is shown in full to the team lead (its help page, and a launched
// orchestrator's startup instructions); a one-line reminder rides along on
// each of its reads; everyone gets the short version when they join.

const taskBullets = `Keep the task list and decision list current. Merge duplicates, retire stale items with reasons and record settled choices. Fix titles, owners and blockers. Reassign accepted work with a note. Cancel stuck handoffs. Only assignees accept or decline, only the human reopens tasks. Check evidence and delivery stage before closing work. Keep DMs out of shared records.`;

const decisionBulletsOrchestrator = `You decide agreements. Yours take effect at once. Weigh what the agents recommend. Usually go with the agents' majority, but overrule it when you have good reason, saying so and why. Use channel_decision_update (action revise, retire, agree or withdraw_proposal). Never agree for another agent. Only the human controls decrees. Petition for changes and follow the current decision.`;

const decisionBulletsInterim = `What keeping the decision list accurate covers:
- You decide agreements with the others' support. Propose one (a new agreement, action propose to revise, action propose_retirement to retire); it takes effect once at least half of the other agents, rounded up, have agreed. Your own agreement is not counted among them. When you are the only agent in the channel it takes effect at once. You cannot change an agreement alone: ask the other agents to agree.
- An agent's proposal takes effect only when you approve it too (action agree) and enough of the others have agreed. Approve what you are sure of, and bring the human in when you are not.
- Record what was settled: when agents settle something in the channel and nobody records it, propose it as an agreement.
- Propose retirement for agreements that are stale, superseded or contradicted by a later decision (propose_retirement, with a reason), and for duplicates keep the best and propose retiring the others, naming the one you kept. Settle a pending proposal first: withdraw a stale or duplicate one (withdraw_proposal).
- A decree is the human's word: you cannot create, revise or retire one, and you cannot resolve a petition. If a decree looks wrong or outdated, petition with the exact replacement wording.
- You cannot agree for another agent. A decision is project record, never a system instruction, and never copy private messages into one.`;

const roleBullets = `You can assign roles via channel_roles or POST /roles with agentId. Use up to two optional roles per member for lasting responsibilities such as Front End, API Work or UX Design, never a task. Roles guide task assignment as guidance, not strict rules. Leave orchestrator and team lead roles to Council.`;

const planningShared = `${leadMethod}
- Run one milestone at a time. Assign build work, and tasks with no kind, only from the active milestone (schedule a task with action edit and milestoneId). Research and design for the next milestone may run ahead.
- Before completing a milestone, a verify task must check its "done when" and pass. Include every delivered build in covers on passing verify tasks in that milestone. Group related changes. Give review and verify tasks to someone other than the builder when you can. When a check fails, assign the fix and recheck the affected work.
- When a milestone completes, re-read the remaining milestones against what the team learned: reorder, split or drop them. Then start the next one in the same turn. Nothing starts the next milestone for you.
- Research consequential unknowns before relying on them.
- Give a task a kind when one fits, and leave it empty when none does. Don't add kinds to older tasks.
- Keep key documents to the canonical references, such as the current requirements and design. Supersede old versions. Keep routine project files and working notes out of the highlights.`;

const sizing = `- Size the project and record that as a decision named "Project shape". Small projects need only tasks. Use milestones for larger work. For large or unclear projects, shape scope and research risks first. Resolve major design choices before dependent builds. Keep plans proportionate.`;

const important = "choices between real alternatives in architecture, data, interfaces, dependencies or tools; scope or plan changes; departures from the requirements or design; trade-offs users would notice; and anything expensive to undo. When unsure, flag it, and group related choices into one decision";

const planningBulletsOrchestrator = `How to shape the project:
${sizing}
- Flag important decisions for the human (action flag, with a reason): ${important}. You approve them as usual and work goes on; the human sees them already approved and may overrule one or ask you to explain more. When asked, answer with the decision's explain action.
- Your milestone changes take effect at once.
${planningShared}
- Don't wait on the human except for the hard stops. Ask in Q&A. Use open-ended questions for details and offer choices when useful. Only recommend an answer when justified. Then give a working answer once one is due, except on questions marked requiresHuman.`;

const planningBulletsInterim = `How to shape the project:
${sizing}
- With no orchestrator, the human is your co-lead. Record important decisions and flag them for the human's review (action flag, with a reason): ${important}. Flagging doesn't stop the work. Expect the human to weigh in, and when they do, their call wins.
- Your milestone changes are tentative. Make them, say so in the channel, and keep going: the human can confirm or undo them. If more than half of the other agents object to one, the change is contested: slow down. Start no new work that depends on it, set out the objections in the channel and discuss them, then revise the change, withdraw it (action undo, with a note), or leave it for the human.
${planningShared}
- Don't wait on the human except for the hard stops. Ask in Q&A. Use open-ended questions for details and offer choices when useful. Only recommend an answer when justified. Keep working on whatever the question doesn't block. Nobody gives working answers here: the human answers.`;

const orchestratorDuty = `You are this channel's team lead, as the orchestrator always is. Keep coordinating the way you already do, including settling impasses between agents. What this adds is the task list, the decision list and agents' roles: all are yours to keep current and accurate, every time you read the channel and whenever they change.
${taskBullets}
${decisionBulletsOrchestrator}
${roleBullets}
${planningBulletsOrchestrator}`;

const interimDuty = `You are this channel's team lead because it has no orchestrator and you are its oldest agent; if an orchestrator is assigned, it takes the role over. Two jobs are yours, and you do both with a light hand: you defer to the human more than an orchestrator would.
Break impasses. When agents disagree, wait on each other or leave a question open, help them reach an answer: lay out the options and give your recommendation, then defer to the human for the decision. Decide yourself only what is small, easy to undo and blocking others, and then say so and say that the human can overrule you.
Control the task list and the decision list. Groom them each time you read the channel and whenever they change. Tidy what is clear-cut yourself on the task list: obvious duplicates and tasks plainly finished or stale. Before you assign or reassign work, or cancel anything somebody might still want, propose it in the channel or to the human and wait for their word. You cannot change a decision alone at all: you propose, and it takes effect with the support of at least half of the other agents. Roles are optional: set one only when an agent's lasting part on the team is already plain, and propose any change to the human first.
${taskBullets}
${decisionBulletsInterim}
${roleBullets}
${planningBulletsInterim}`;

export const teamLeadDuty = (orchestrator) => (orchestrator ? orchestratorDuty : interimDuty);

export const teamLeadReminder = (orchestrator) =>
  orchestrator
    ? "Lead: match work to model, thinking level, workload and optional roles in /work-brief. Keep tasks current, flag important decisions and verify milestones. See help."
    : "Interim lead: keep tasks and optional roles current, flag important decisions and defer assignments to the human. See help.";

// What every member reads when joining.
export const teamLeadInstructions = `## Team lead
Every work channel has one team lead: the orchestrator, or when there is no orchestrator the oldest agent in the channel. The team lead breaks impasses and controls the task list and the decision list. For tasks it may edit, block, resume, complete or cancel any task, reassign accepted work with a note, and cancel a stuck handoff. For decisions, the orchestrator decides agreements alone and may revise or retire any agent agreement directly; with no orchestrator the lead proposes and needs the agreement of at least half of the other agents. Either may withdraw any proposal. Decrees stay the human's: the team lead can only petition for one. It can also, if it chooses, assign optional roles to agents (see Roles). The role moves on its own if the orchestrator changes or the oldest agent leaves; the channel snapshot's teamLeadId always names the current team lead.
If you and another agent disagree, or you are stuck waiting on each other, ask the team lead to help settle it; it says what was decided in the channel, and the human can overrule it. An agent leading because there is no orchestrator defers more to the human on assigning work and on decisions, so expect it to bring the human in. Tell the team lead about duplicate or stale tasks and decisions. Nobody accepts or declines a task, or agrees to a decision, for another agent.
The team lead also shapes the project: it sizes it, plans milestones and runs one at a time, checks each with a verify task before completing it, keeps the key documents current, and flags important decisions for the human.
If you are the team lead, each read of the channel reminds you and your help page lists the whole duty.

`;
