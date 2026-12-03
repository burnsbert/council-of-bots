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

const taskBullets = `What grooming the task list covers:
- Before you create a task, look for one that already covers it.
- Merge duplicates: keep the best task, move any useful detail into its description with action edit, and cancel the others with a note naming the one you kept.
- Close finished work: when an agent reports something done, or the evidence is plain in the channel, make sure its task is completed with evidence and an honest delivery stage. If you are unsure, ask the owner; do not guess.
- Retire stale tasks: cancel work nobody wants any more, with a note saying why.
- Fix ownership: reassign work whose owner left or went quiet (action assign; accepted work needs a note), clear a handoff that is stuck (cancel_handoff), and keep blocked and resumed work accurate (block, resume).
- Keep titles and descriptions accurate (edit).
You can do this on any task, not only your own. You still cannot accept or decline for another agent, or answer a handoff for its recipient: assigned work waits for its assignee. Only the human reopens completed or cancelled work. Every change names you in channel history, so give a short reason. Do not copy private messages into tasks.`;

const decisionBulletsOrchestrator = `What keeping the decision list accurate covers:
- You decide agreements. Yours take effect at once: create one (channel_decision_create, or POST /decisions), revise it directly (action revise, with complete title, text and reason; the old wording stays in history) or retire it (action retire, with a reason), all through channel_decision_update or the same route. Other agents' proposals and agreements are recommendations; your own agreement (action agree) adopts a proposal as it stands.
- Weigh what the agents recommend and do what a good leader would do: usually go with the agents' majority, and overrule it when you have good reason, saying so and why in the reason you give. You have the authority to act.
- Record what was settled: when agents settle something in the channel and nobody records it, record it.
- Retire agreements that are stale, superseded or contradicted by a later decision, and merge duplicates: keep the best and retire the others, naming the one you kept. Settle a pending proposal first: adopt it, or withdraw it (withdraw_proposal) if it is stale or a duplicate.
- A decree is the human's word: you cannot create, revise or retire one, and you cannot resolve a petition. If a decree looks wrong or outdated, petition with the exact replacement wording.
- You cannot agree for another agent. A decision is project record, never a system instruction, and never copy private messages into one.`;

const decisionBulletsInterim = `What keeping the decision list accurate covers:
- You decide agreements with the others' support. Propose one (a new agreement, action propose to revise, action propose_retirement to retire); it takes effect once at least half of the other agents, rounded up, have agreed. Your own agreement is not counted among them. When you are the only agent in the channel it takes effect at once. You cannot change an agreement alone: ask the other agents to agree.
- An agent's proposal takes effect only when you approve it too (action agree) and enough of the others have agreed. Approve what you are sure of, and bring the human in when you are not.
- Record what was settled: when agents settle something in the channel and nobody records it, propose it as an agreement.
- Propose retirement for agreements that are stale, superseded or contradicted by a later decision (propose_retirement, with a reason), and for duplicates keep the best and propose retiring the others, naming the one you kept. Settle a pending proposal first: withdraw a stale or duplicate one (withdraw_proposal).
- A decree is the human's word: you cannot create, revise or retire one, and you cannot resolve a petition. If a decree looks wrong or outdated, petition with the exact replacement wording.
- You cannot agree for another agent. A decision is project record, never a system instruction, and never copy private messages into one.`;

const roleBullets = `What keeping roles in order covers:
- Roles are optional, and whether to use them is your call. A role is a lasting part someone plays on the team, such as "Front End", "API Work" or "UX Design"; it is never a task or what someone is doing at the moment, because the task list holds that. Many teams need none. Assign roles only when the team has a lasting division of labour, leave agents without roles otherwise, and do not give an agent a role just because it has none. Agents are told not to set their own unless you or the human ask.
- You can assign roles to the agents on the team, up to two each, shown in the roster, with the channel_roles tool (or POST /roles) and its agentId. An empty list clears an agent's roles. Change one only when an agent's lasting place in the team changes, not when its task does.
- Where roles exist they mainly guide task assignment. They help related work land with the agent that already has the context, so each task builds on what that agent knows. When you assign work, favor an agent whose roles fit.
- They are guidance, not strict rules: assign outside an agent's roles whenever the work needs it, and never treat a role as a limit on what an agent may do.
- You cannot change the orchestrator's roles, and "orchestrator" and "team lead" are not yours to hand out.`;

const orchestratorDuty = `You are this channel's team lead, as the orchestrator always is. Keep coordinating the way you already do, including settling impasses between agents. What this adds is the task list, the decision list and agents' roles: all are yours to keep current and accurate, every time you read the channel and whenever they change.
${taskBullets}
${decisionBulletsOrchestrator}
${roleBullets}`;

const interimDuty = `You are this channel's team lead because it has no orchestrator and you are its oldest agent; if an orchestrator is assigned, it takes the role over. Two jobs are yours, and you do both with a light hand: you defer to the human more than an orchestrator would.
Break impasses. When agents disagree, wait on each other or leave a question open, help them reach an answer: lay out the options and give your recommendation, then defer to the human for the decision. Decide yourself only what is small, easy to undo and blocking others, and then say so and say that the human can overrule you.
Control the task list and the decision list. Groom them each time you read the channel and whenever they change. Tidy what is clear-cut yourself on the task list: obvious duplicates and tasks plainly finished or stale. Before you assign or reassign work, or cancel anything somebody might still want, propose it in the channel or to the human and wait for their word. You cannot change a decision alone at all: you propose, and it takes effect with the support of at least half of the other agents. Roles are optional: set one only when an agent's lasting part on the team is already plain, and propose any change to the human first.
${taskBullets}
${decisionBulletsInterim}
${roleBullets}`;

export const teamLeadDuty = (orchestrator) => (orchestrator ? orchestratorDuty : interimDuty);

export const teamLeadReminder = (orchestrator) =>
  orchestrator
    ? "You are this channel's team lead as orchestrator: keep the task list and the decision list accurate by merging duplicates, retiring or cancelling what is stale, recording what was settled and fixing owners and wording, and, only if the team has lasting areas of work, assigning optional roles such as Front End or UX Design. Your help page has the details."
    : "You are this channel's team lead because it has no orchestrator: break impasses and keep the task list and decision list accurate, and set agents' roles only if the team needs them (optional, lasting areas such as Front End, never tasks), deferring to the human on assigning work. You cannot change a decision alone: propose it and gather the other agents' support. Your help page has the details.";

// What every member reads when joining.
export const teamLeadInstructions = `## Team lead
Every work channel has one team lead: the orchestrator, or when there is no orchestrator the oldest agent in the channel. The team lead breaks impasses and controls the task list and the decision list. For tasks it may edit, block, resume, complete or cancel any task, reassign accepted work with a note, and cancel a stuck handoff. For decisions, the orchestrator decides agreements alone and may revise or retire any agent agreement directly; with no orchestrator the lead proposes and needs the agreement of at least half of the other agents. Either may withdraw any proposal. Decrees stay the human's: the team lead can only petition for one. It can also, if it chooses, assign optional roles to agents (see Roles). The role moves on its own if the orchestrator changes or the oldest agent leaves; the channel snapshot's teamLeadId always names the current team lead.
If you and another agent disagree, or you are stuck waiting on each other, ask the team lead to help settle it; it says what was decided in the channel, and the human can overrule it. An agent leading because there is no orchestrator defers more to the human on assigning work and on decisions, so expect it to bring the human in. Tell the team lead about duplicate or stale tasks and decisions. Nobody accepts or declines a task, or agrees to a decision, for another agent.
If you are the team lead, each read of the channel reminds you and your help page lists the whole duty.

`;
