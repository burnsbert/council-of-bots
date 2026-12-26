import { readFileSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { questionFormatGuidance } from "./channel-question-guidance.js";
import { fileGuidance } from "./channel-file-guidance.js";
import { isSupportedChannelPath } from "./channel-access.js";
import { packageVersion } from "./version.js";

const schedulingFields = {
  dependsOn: z.array(z.string()).optional().describe("Prerequisite task IDs. Wait for successful completion."),
  writeScopes: z.array(z.string()).optional().describe("Exclusive project-relative files, directories or @resource names while accepted."),
};
const ACCESS_FILE_FIELD = z
  .string()
  .optional()
  .describe(
    "Absolute path to your session accessFile from /join or /r/.../help. Optional after calling channel_connect.",
  );

// Every write carries the work period it was decided in: self.grant from the
// channel snapshot the agent read before acting. The bridge sends the agent's
// own pair as given and never looks up a newer one.
const GRANT_FIELDS = {
  periodId: z
    .string()
    .optional()
    .describe(
      "self.grant.periodId from the channel snapshot you read before deciding to act. Leave both grant fields out only before the project's first Stop.",
    ),
  grantVersion: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("self.grant.grantVersion from the same snapshot as periodId."),
};

// Shared work-channel tool definitions used by both managed orchestrators
// (COUNCIL_BINDING) and local external sessions (council-of-bots mcp via
// accessFile). Additional tools (e.g. questions, files) can be
// appended here or passed via registerChannelTools(..., { extraTools }).
export const channelToolDefinitions = [
  {
    name: "channel",
    description:
      "Read your current name, role, project brief, roster and work status. self.grant holds the periodId and grantVersion your writes carry; self.reconnect is a pending request to reconnect after the Human continues the project.",
    schema: {},
    action: "",
    method: "GET",
  },
  {
    name: "channel_history",
    description:
      "Read broadcasts and your DMs; paginate using cursor while hasMore.",
    schema: { after: z.number().int().nonnegative().default(0) },
    action: (a) => `/history?after=${a.after}`,
    method: "GET",
  },
  {
    name: "channel_message",
    description:
      "Broadcast or DM a first name, agent ID, orchestrator or human. Human sees all DMs.",
    schema: {
      text: z.string(),
      to: z.string().optional(),
      key: z.string().optional(),
    },
    action: "/messages",
    method: "POST",
  },
  {
    name: "channel_identity",
    description:
      "Update your actual platform, model, thinking level or platform session name. Omit unknown fields; never guess.",
    schema: {
      engine: z.string().optional(),
      model: z.string().optional(),
      effort: z.string().optional(),
      sessionName: z.string().optional(),
    },
    action: "/identity",
    method: "POST",
  },
  {
    name: "channel_status",
    description: "Keep your current responsibility up to date.",
    schema: {
      work: z.string(),
      phase: z.enum(["working", "idle", "blocked", "done"]).default("working"),
    },
    action: "/status",
    method: "POST",
  },
  {
    name: "channel_roles",
    description:
      "Roles are optional: lasting parts someone plays on the team, such as Front End, API Work or UX Design, never tasks. Set up to two for another agent if you are the orchestrator or team lead (then pass agentId); give yourself one only if the orchestrator, team lead or human asks. Where roles exist they mainly guide task assignment: they are guidance, not strict rules. The orchestrator's roles are fixed. An empty list clears them.",
    schema: {
      roles: z.array(z.string()),
      agentId: z.string().optional(),
    },
    action: "/roles",
    method: "POST",
  },
  {
    name: "channel_work_brief",
    description: "Compact shared handoff with self.grant, self.reconnect and any self.rotation instructions. Leads also get team with current models, thinking levels, roles and workload for assignments. Does not mark messages read. Get current tasks and unread directions before working.",
    schema: {}, action: "/work-brief", method: "GET",
  },
  {
    name: "channel_set_title",
    description: "Orchestrator only. When self.naming is present, name the channel once from the project brief. Send self.naming.titleRequestId and the current grant. Use a short, specific title without secrets.",
    schema: { titleRequestId: z.number().int().positive(), title: z.string().min(1).max(80) },
    action: "/title", method: "POST",
  },
  {
    name: "channel_rotation",
    description: "Invited and Council terminal members. Use self.grant and self.rotation from channel_work_brief. Report observed session compactions. For handoff, finish jobs, edits, checks and task handoffs first, then send rotationId, safe=true, summary and next. Omit secrets and DMs. Stay parked. Council closes hosted terminals only. Invited members wait for the human’s replacement or cancellation. To accept in a hosted terminal, review the handoff and assignments, then send rotationId, assignmentKey and ready=true.",
    schema: {
      periodId: z.string(), grantVersion: z.number().int().positive(),
      action: z.enum(["report", "handoff", "accept"]),
      compactions: z.number().int().nonnegative().optional().describe("Total observed in this session. Never estimate."),
      rotationId: z.string().optional(),
      safe: z.literal(true).optional(),
      summary: z.string().min(1).max(1800).optional(), next: z.string().min(1).max(800).optional(),
      evidence: z.string().max(1000).optional(), risks: z.string().max(1000).optional(),
      assignmentKey: z.string().optional(), ready: z.literal(true).optional(),
    },
    action: "/rotation",
  },
  {
    name: "channel_method",
    description: "Lead only. Refine the shared method from channel_work_brief.memory.method. Use its eventId as after. Omitted fields persist. Capture discoveries and rejected approaches in lessons. No private text.",
    schema: {
      after: z.number().int().nonnegative(), mode: z.enum(["auto","general","software","ios","research","design","incident"]).optional(),
      target: z.string().max(400).optional(), approach: z.string().max(600).optional(), quick: z.string().max(400).optional(),
      integrated: z.string().max(500).optional(), lessons: z.string().max(1600).optional(),
      budgetMinutes: z.number().int().min(0).max(10080).nullable().optional(),
    },
    action: "/method",
  },
  {
    name: "channel_checkpoint",
    description: "Lead only. Save a rolling, public handoff. Use the latest work brief's checkpoint.eventId as after, or 0 for the first. Never include DMs or secrets.",
    schema: { after: z.number().int().nonnegative(), summary: z.string(), next: z.string(), risks: z.string().optional() },
    action: "/checkpoint",
  },
  {
    name: "channel_plan",
    description: "Lead only. Create up to 16 related tasks together or none. Reference earlier tasks by $ref in dependsOn and covers. Checks default to waiting on covers. Assignees still accept explicitly.",
    schema: {
      tasks: z.array(z.object({
        ...schedulingFields, ref: z.string().optional(), id: z.string().optional(),
        title: z.string(), description: z.string().optional(), assigneeId: z.string().optional(),
        kind: z.enum(["research","requirements","design","build","review","verify"]).optional(),
        covers: z.array(z.string()).optional(), milestoneId: z.string().optional(),
      })).min(1).max(16),
    },
    action: "/plan",
  },
  {
    name: "channel_checks",
    description: "List running and recent expensive checks and evidence. Verify the exact revision and environment before reuse.",
    schema: { before: z.number().int().positive().optional().describe("Use the previous page's before ID for older results") },
    action: (a) => a.before ? `/checks?before=${a.before}` : "/checks", method: "GET",
  },
  {
    name: "channel_check",
    description: "Reserve an expensive check before running (name, resource, revision identifying code and environment, repeatReason for repeats). Finish by runId with outcome and evidence. This tool does not execute tests or stop processes.",
    schema: {
      action: z.enum(["start","finish"]), name: z.string().optional(), resource: z.string().optional(),
      justification: z.string().max(400).optional().describe("What justifies a run beyond the session budget"),
      confirmedStopped: z.boolean().optional().describe("Lead only for cancelling an orphaned run after observing external job exit"),
      revision: z.string().max(160).optional(), repeatReason: z.string().max(400).optional(), runId: z.number().int().positive().optional(),
      outcome: z.enum(["pass","fail","cancelled"]).optional(), evidence: z.string().optional(),
    },
    action: "/checks",
  },
  {
    name: "channel_tasks",
    description:
      "Read shared tasks and their versions. Reading does not accept an assignment.",
    schema: {},
    action: "/tasks",
    method: "GET",
  },
  {
    name: "channel_task_create",
    description:
      "Create a shared task; assignment awaits the assignee's explicit acceptance. Do not copy private messages into tasks. Every task has exactly one ID, unique in this channel: leave id out to get the next number under the prefix set in Settings, or pass one that follows this project's own naming convention, such as a ticket ID. Never put an ID, step number or plan code in the title. Give a kind when one fits: research, requirements or design tasks finish with a document; review or verify tasks name the tasks they check in covers and finish with a pass or fail; build is everything else that produces the product. Leave kind out when none fits.",
    schema: {
      ...schedulingFields,
      kind: z.enum(["research", "requirements", "design", "build", "review", "verify"]).nullable().optional().describe("What kind of work this is; leave it out (or null) when none fits"),
      covers: z.array(z.string()).optional().describe("Review and verify tasks only: the IDs of the tasks being checked"),
      milestoneId: z.string().optional().describe("The planned or active milestone it belongs to, such as M-2"),
      title: z.string(),
      description: z.string().optional(),
      assigneeId: z.string().optional(),
      sourceMessageId: z.number().int().positive().optional(),
      id: z
        .string()
        .optional()
        .describe("The task's ID. Omit it for the next number."),
    },
    action: "/tasks",
    method: "POST",
  },
  {
    name: "channel_task_update",
    description:
      "Change a task using its current version. Only assignee may accept; only handoff recipient may accept_handoff. The team lead (the orchestrator, or the oldest agent when there is none) controls any task: edit, block, resume, complete, cancel, reassign with a note, cancel_handoff. In orchestration-only mode the orchestrator must delegate every task and cannot accept or complete work. Handoffs retain the old owner until accepted. Completion requires evidence and delivery stage, except: a research, requirements or design task completes with file (the document's path) or fileId, which registers it in Files; a review or verify task completes with outcome pass or fail and evidence. Those default delivery to not_applicable. The lead can use recheck with a note on a failed or stale check to reset that same task for fresh evidence. On recheck, covers adds repair task IDs and preserves earlier subjects. Explicit human approval is required on gated tasks. With edit, kind changes the kind (null clears it) and covers replaces the checked tasks. On 409 refresh tasks, reconcile, then retry.",
    schema: {
      taskId: z.string().describe("The task's ID, such as COB-7"),
      version: z.number().int().positive(),
      action: z.enum([
        "edit",
        "assign",
        "accept",
        "decline",
        "block",
        "resume",
        "handoff",
        "accept_handoff",
        "decline_handoff",
        "cancel_handoff",
        "complete",
        "cancel",
        "reopen",
        "recheck",
      ]),
      id: z.string().optional().describe("With action edit: the task's new ID"),
      title: z.string().optional(),
      description: z.string().optional(),
      assigneeId: z.string().nullable().optional(),
      to: z.string().optional(),
      note: z.string().optional(),
      evidence: z.string().optional(),
      delivery: z
        .enum(["implemented", "committed", "live", "not_applicable"])
        .optional(),
      ...schedulingFields,
      kind: z.enum(["research", "requirements", "design", "build", "review", "verify"]).nullable().optional().describe("What kind of work this is; leave it out (or null) when none fits"),
      covers: z.array(z.string()).optional(),
      outcome: z.enum(["pass", "fail"]).optional().describe("Completing a review or verify task: did the work pass?"),
      file: z.string().optional().describe("Completing a research, requirements or design task: the document's path"),
      fileId: z.string().optional().describe("Or the ID of the document already in Files"),
      milestoneId: z.string().nullable().optional().describe("With edit: the milestone to schedule it in, or null to unschedule it"),
    },
    action: (a) => `/tasks/${a.taskId}`,
    method: "POST",
  },
  {
    name: "channel_milestones",
    description:
      "Read the project's milestones in order, with each one's outcome (done when), status, task progress, latest verify result and any tentative change awaiting the human.",
    schema: {},
    action: "/milestones",
    method: "GET",
  },
  {
    name: "channel_team_propose",
    description:
      "Lead seat only: propose the rest of the team for the Human to review. One entry per member: up to two roles, instructions, engine, model and effort from the installed tools, an absolute folder or empty for Council's own, and why. Council names each member from the Human's name lists for its tool: leave name empty, and refer to other members by role in instructions. The reply shows the names. A proposal starts nothing and replaces your open one; the Human edits it and creates the seats.",
    schema: {
      summary: z.string().optional().describe("A short overview of the team and why"),
      members: z.array(z.object({
        name: z.string().optional().describe("Leave empty: Council names the member from the Human's name lists"), roles: z.array(z.string()).optional(), instructions: z.string().optional(),
        engine: z.string(), model: z.string().optional(), effort: z.string().optional(),
        requestedCwd: z.string().optional().describe("An absolute folder, or empty for Council's own folder"),
        reason: z.string().optional(),
      })).min(1),
    },
    action: "/team/proposals",
    method: "POST",
  },
  {
    name: "channel_milestone_create",
    description:
      "Team lead or human only: add a milestone, a stage of the project with an outcome that says when it's done. It goes at the end unless before names a milestone. With no orchestrator, the team lead's milestone changes are tentative until the human confirms them.",
    schema: {
      title: z.string(),
      outcome: z.string().describe("Done when: what must be true for this milestone to be complete"),
      before: z.string().optional().describe("A milestone ID to insert before, such as M-2"),
    },
    action: "/milestones",
    method: "POST",
  },
  {
    name: "channel_milestone_update",
    description:
      "Change a milestone using its current version. Team lead or human: edit (title, outcome), move (before or position), start (no other may be active), complete (evidence; finish all scheduled tasks, resolve failed or stale checks and pass the latest verification), drop (note; its unfinished tasks become unscheduled), reopen (note), undo (note; withdraws the lead's own tentative change). Other agents: object (reason) to the team lead's tentative change, or withdraw_objection. When more than half of the other agents object, the change is contested: the lead discusses the objections with the team before going on. Nothing starts the next milestone automatically. On 409 refresh and reconcile.",
    schema: {
      milestoneId: z.string().describe("The milestone's ID, such as M-2"),
      version: z.number().int().positive(),
      action: z.enum(["edit", "move", "start", "complete", "drop", "reopen", "undo", "object", "withdraw_objection"]),
      title: z.string().optional(),
      outcome: z.string().optional(),
      before: z.string().optional(),
      position: z.number().int().nonnegative().optional(),
      evidence: z.string().optional(),
      note: z.string().optional(),
      reason: z.string().optional(),
    },
    action: (a) => `/milestones/${a.milestoneId}`,
    method: "POST",
  },
  {
    name: "channel_acknowledge",
    description:
      "Explicitly acknowledge a received message. This does not accept responsibility or complete a task.",
    schema: {
      messageId: z.number().int().positive(),
      note: z.string().optional(),
    },
    action: (a) => `/messages/${a.messageId}/ack`,
    method: "POST",
  },
  {
    name: "channel_decisions",
    description:
      "Read current decisions, proposed revisions, petitions and history. Pending proposals never override current wording.",
    schema: {},
    action: "/decisions",
    method: "GET",
  },
  {
    name: "channel_decision_create",
    description:
      "Propose an agent agreement. The team lead decides it: it takes effect at once when the orchestrator proposes it, and with no orchestrator once the oldest agent (the lead) has approved it and at least half of the other agents have agreed. A lone lead decides alone. Agents cannot create human decrees.",
    schema: {
      kind: z.literal("agreement").default("agreement"),
      title: z.string(),
      text: z.string(),
      reason: z.string(),
      sourceMessageId: z.number().int().positive().optional(),
    },
    action: "/decisions",
    method: "POST",
  },
  {
    name: "channel_decision_update",
    description:
      "Use current version. Agree explicitly, propose an agreement revision/retirement, or petition a human decree. Agreements are decided by the team lead: other agents' agreements are support, and the orchestrator's own agreement adopts a proposal. Review another agent's proposal adversarially before agreeing as lead; the orchestrator's agree on another agent's proposal must include review (what you checked, what risk remains and any conditions). The orchestrator can also change an agreement directly with action revise (complete title, text, reason) or retire (reason); with no orchestrator the lead proposes and needs support. Petitions do not change decrees; only the human can resolve them. Flag an important agreement for the human's review with action flag and reason: a choice between real alternatives (architecture, data, interfaces, libraries, tools), a scope or milestone change, a departure from the requirements or design, something users would notice, or something hard to undo. When unsure, flag it. Flagging stops nothing. The team lead or the flagger may unflag (reason). When the human asks you to explain a flagged decision, answer with action explain and text. Refresh and reconcile version conflicts.",
    schema: {
      decisionId: z.string().uuid(),
      version: z.number().int().positive(),
      action: z.enum([
        "agree",
        "propose",
        "propose_retirement",
        "withdraw_proposal",
        "revise",
        "retire",
        "petition",
        "withdraw_petition",
        "flag",
        "unflag",
        "explain",
      ]),
      title: z.string().optional(),
      text: z.string().optional(),
      reason: z.string().optional(),
      petitionId: z.string().uuid().optional(),
      sourceMessageId: z.number().int().positive().optional(),
      review: z.string().optional().describe("Required when the orchestrator agrees to another agent's proposal: what you checked, what risk remains and any conditions"),
    },
    action: (a) => `/decisions/${a.decisionId}`,
    method: "POST",
  },
  {
    name: "channel_questions",
    description:
      "Read Human Q&A items (unanswered, orchestrator_answered, human_answered) and their current versions.",
    schema: {},
    action: "/questions",
    method: "GET",
  },
  {
    name: "channel_question_create",
    description:
      `Ask the human a question in the Q&A tab. ${questionFormatGuidance} Set requiresHuman for hard stops only (deploys or anything outside the repo that can't be undone, money, credentials or access, changing the project's goal): nobody may give a working answer to those.`,
    schema: {
      requiresHuman: z.boolean().optional(),
      title: z.string(),
      prompt: z.string(),
      options: z
        .array(
          z.object({
            key: z.string(),
            text: z.string(),
            recommended: z.boolean().optional(),
          }),
        )
        .optional(),
      blocksTaskIds: z.array(z.string()).optional(),
    },
    action: "/questions",
    method: "POST",
  },
  {
    name: "channel_question_update",
    description:
      "Update an open question using its current version: edit, withdraw, or (as active orchestrator after 10 minutes unanswered) submit orchestrator_answer as a working answer that the human may countermand at any time. Questions marked requiresHuman never take a working answer.",
    schema: {
      requiresHuman: z.boolean().optional(),
      questionId: z.string().describe("Question ID, such as Q-1"),
      version: z.number().int().positive(),
      action: z.enum(["edit", "withdraw", "orchestrator_answer"]),
      title: z.string().optional(),
      prompt: z.string().optional(),
      options: z
        .array(
          z.object({
            key: z.string(),
            text: z.string(),
            recommended: z.boolean().optional(),
          }),
        )
        .optional(),
      blocksTaskIds: z.array(z.string()).optional(),
      optionKey: z.string().optional(),
      text: z.string().optional(),
    },
    action: (a) => `/questions/${a.questionId}`,
    method: "POST",
  },
  {
    name: "channel_files",
    description:
      "List current highlights, key documents first. Request all files only to locate a specific item outside the highlights.",
    schema: { all: z.boolean().optional() },
    action: ({ all }) => all ? "/files" : "/files?view=highlights",
    method: "GET",
  },
  {
    name: "channel_file_register",
    description:
      `${fileGuidance} Use category reference, image or design for those materials. Routine notes and uncategorized files appear only under All files unless marked key.`,
    schema: {
      path: z.string(),
      title: z.string().optional(),
      category: z
        .enum([
          "requirements",
          "research",
          "notes",
          "tech-design",
          "reference",
          "image",
          "design",
          "project-plan",
          "report",
          "handoff",
          "review",
          "other",
        ])
        .optional(),
      description: z.string().optional(),
      taskId: z.string().optional(),
    },
    action: "/files",
    method: "POST",
  },
  {
    name: "channel_file_update",
    description:
      "Team lead or human only: choose the key documents, the canonical references the snapshot lists as keyFiles. set_key makes a file key, unset_key removes it, and supersede marks it replaced by another file (by: its ID), which becomes key. Keep working notes out of the key documents.",
    schema: {
      fileId: z.string().describe("The file's ID from channel_files"),
      action: z.enum(["set_key", "unset_key", "supersede"]),
      by: z.string().optional().describe("With supersede: the replacement's file ID"),
    },
    action: (a) => `/files/${a.fileId}`,
    method: "POST",
  },
  {
    name: "channel_period_check",
    description: "Before a costly or external stage, verify your original work grant is still active. Stop on error.",
    schema: { periodId: z.string(), grantVersion: z.number().int().positive() },
    action: "/periods/check",
  },
  {
    name: "channel_period_wrap_up",
    description:
      "While the project is stopping, save your wrap-up notes before the deadline: short shared text, never DM contents, secrets or terminal output. Use the periodId and grantVersion you held when the stop began. Sending again before the deadline replaces your earlier notes.",
    schema: {
      periodId: z.string(),
      grantVersion: z.number().int().positive(),
      submissionId: z
        .string()
        .optional()
        .describe("Your ID for this submission; sending the same ID again returns the recorded result. Omit it for a new one."),
      finished: z.string().default(""),
      inProgress: z.string().default(""),
      nextStep: z.string().default(""),
      files: z
        .string()
        .default("")
        .describe("Files you changed or that the next work period needs"),
      blockers: z.string().default(""),
      // Stop / With Retro: the stop's text asks for these as well.
      wentWell: z.string().optional().describe("Retrospective, when the stop asks for one: what worked, citing #event numbers"),
      wentPoorly: z.string().optional().describe("Retrospective: what slowed or broke the work"),
      councilIssues: z.string().optional().describe("Retrospective: anything in Council itself that got in the way"),
      suggestion: z.string().optional().describe("Retrospective: one change that would most improve the next session"),
    },
    action: "/periods/wrap-up",
    method: "POST",
    body: (a) => ({ ...a, submissionId: a.submissionId ?? randomUUID() }),
  },
  {
    name: "channel_period_reconnect",
    description:
      "Answer the Human's Continue: confirm you are the same session coming back. Take periodId, seatId and attemptId from self.reconnect in the channel snapshot, and report your actual current working directory and, where your platform shows it, your native session ID; never guess either. Returns your new grant and a catch-up: read the catch-up and re-read your tasks before writing.",
    schema: {
      periodId: z.string(),
      seatId: z.string(),
      attemptId: z.string(),
      actualCwd: z
        .string()
        .describe("Absolute path of your session's current working directory"),
      nativeSessionId: z
        .string()
        .optional()
        .describe("Your platform's own session ID, where it shows one"),
    },
    action: "/periods/reconnect",
    method: "POST",
    grant: false,
  },
];

export async function fetchChannelJson(
  { channelUrl, token },
  path,
  method = "GET",
  body,
) {
  if (!isSupportedChannelPath(path) || !["GET", "POST"].includes(method))
    throw new Error("Use a supported path within this work channel");
  const response = await fetch(`${channelUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(
      `Unexpected non-JSON response (${response.status}): ${text.slice(0, 200)}`,
    );
  }
  return { ok: response.ok, status: response.status, data };
}

export function registerChannelTools(
  server,
  resolveCredentials,
  { includeAccessFile = false, extraTools = [] } = {},
) {
  for (const def of [...channelToolDefinitions, ...extraTools]) {
    const method = def.method ?? "POST";
    const schema =
      method === "POST" && def.grant !== false
        ? { ...GRANT_FIELDS, ...def.schema }
        : def.schema;
    const inputSchema = includeAccessFile
      ? { ...schema, accessFile: ACCESS_FILE_FIELD }
      : schema;
    server.registerTool(
      def.name,
      { description: def.description, inputSchema },
      async (args) => {
        try {
          const raw = args && typeof args === "object" ? args : {};
          const { accessFile, ...rest } = raw;
          const params = includeAccessFile ? rest : raw;
          const credentials = await resolveCredentials({
            accessFile: includeAccessFile ? accessFile : undefined,
          });
          const path =
            typeof def.action === "function" ? def.action(params) : def.action;
          const res = await fetchChannelJson(
            credentials,
            path,
            method,
            method === "POST" ? (def.body ? def.body(params) : params) : undefined,
          );
          return {
            content: [{ type: "text", text: JSON.stringify(res.data) }],
            ...(!res.ok ? { isError: true } : {}),
          };
        } catch (e) {
          return {
            isError: true,
            content: [{ type: "text", text: e.message }],
          };
        }
      },
    );
  }
}

export async function runBoundChannelMcp({ extraTools = [] } = {}) {
  if (!process.env.COUNCIL_BINDING)
    throw new Error("COUNCIL_BINDING environment variable is required");
  const binding = JSON.parse(readFileSync(process.env.COUNCIL_BINDING, "utf8"));
  const credentials = {
    channelUrl: `${binding.url.replace(/\/+$/, "")}/api/channels/${binding.channelId}`,
    token: binding.token,
  };
  const server = new McpServer({
    name: "council-channel-session",
    version: packageVersion,
  });
  registerChannelTools(server, async () => credentials, { extraTools });
  await server.connect(new StdioServerTransport());
  const close = () => void server.close();
  process.stdin.once("end", close);
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}

function isEntrypoint(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl))
    );
  } catch {
    return false;
  }
}

if (isEntrypoint(import.meta.url)) {
  await runBoundChannelMcp();
}
