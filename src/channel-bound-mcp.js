import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { isSupportedChannelPath } from "./channel-access.js";
import { packageVersion } from "./version.js";

const ACCESS_FILE_FIELD = z
  .string()
  .optional()
  .describe(
    "Absolute path to your session accessFile from /join or /r/.../help. Optional after calling channel_connect.",
  );

// Shared work-channel tool definitions used by both managed orchestrators
// (COUNCIL_BINDING) and local external sessions (council-of-bots mcp via
// accessFile). Additional tools (e.g. questions, summary, files) can be
// appended here or passed via registerChannelTools(..., { extraTools }).
export const channelToolDefinitions = [
  {
    name: "channel",
    description:
      "Read your current name, role, project brief, roster and work status.",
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
      "Create a shared task; assignment awaits the assignee's explicit acceptance. Do not copy private messages into tasks. Every task has exactly one ID, unique in this channel: leave id out to get the next number under the prefix set in Settings, or pass one that follows this project's own naming convention, such as a ticket ID. Never put an ID, step number or plan code in the title.",
    schema: {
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
      "Change a task using its current version. Only assignee may accept; only handoff recipient may accept_handoff. The team lead (the orchestrator, or the oldest agent when there is none) controls any task: edit, block, resume, complete, cancel, reassign with a note, cancel_handoff. Handoffs retain the old owner until accepted. Completion requires evidence and delivery stage. On 409 refresh tasks, reconcile, then retry.",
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
    },
    action: (a) => `/tasks/${a.taskId}`,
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
      "Use current version. Agree explicitly, propose an agreement revision/retirement, or petition a human decree. Agreements are decided by the team lead: other agents' agreements are support, and the orchestrator's own agreement adopts a proposal. The orchestrator can also change an agreement directly with action revise (complete title, text, reason) or retire (reason); with no orchestrator the lead proposes and needs support. Petitions do not change decrees; only the human can resolve them. Refresh and reconcile version conflicts.",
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
      ]),
      title: z.string().optional(),
      text: z.string().optional(),
      reason: z.string().optional(),
      petitionId: z.string().uuid().optional(),
      sourceMessageId: z.number().int().positive().optional(),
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
      "Ask a question for the human so it appears in the Q&A tab. Include optional lowercase-lettered choices and blocked task IDs.",
    schema: {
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
      "Update an open question using its current version: edit, withdraw, or (as active orchestrator after 10 minutes unanswered) submit orchestrator_answer as a working answer that the human may countermand at any time.",
    schema: {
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
    name: "channel_summary",
    description:
      "Read the Project Summary (concise goals, progress, update interval, and last updated timestamp).",
    schema: {},
    action: "/summary",
    method: "GET",
  },
  {
    name: "channel_summary_update",
    description:
      "As orchestrator or team lead, update the concise project goals and progress shown in the Project Summary tab.",
    schema: {
      goals: z.string().optional(),
      progress: z.string().optional(),
    },
    action: "/summary",
    method: "POST",
  },
  {
    name: "channel_files",
    description:
      "List human-facing files registered or discovered in this channel's Files tab.",
    schema: {},
    action: "/files",
    method: "GET",
  },
  {
    name: "channel_file_register",
    description:
      "Register a new human-facing file (notes, tech-design, project-plan, report, handoff, review, other) in the Files tab.",
    schema: {
      path: z.string(),
      title: z.string().optional(),
      category: z
        .enum([
          "notes",
          "tech-design",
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
    const inputSchema = includeAccessFile
      ? { ...def.schema, accessFile: ACCESS_FILE_FIELD }
      : def.schema;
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
          const method = def.method ?? "POST";
          const res = await fetchChannelJson(
            credentials,
            path,
            method,
            method === "POST" ? params : undefined,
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
