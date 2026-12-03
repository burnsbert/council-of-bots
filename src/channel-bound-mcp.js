import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { packageVersion } from "./version.js";
if (!process.env.COUNCIL_BINDING)
  throw new Error("COUNCIL_BINDING environment variable is required");
const binding = JSON.parse(readFileSync(process.env.COUNCIL_BINDING, "utf8"));
const server = new McpServer({
  name: "council-channel-session",
  version: packageVersion,
});
function tool(name, description, schema, action, method = "POST") {
  server.registerTool(
    name,
    { description, inputSchema: schema },
    async (args) => {
      try {
        const response = await fetch(
          `${binding.url}/api/channels/${binding.channelId}${typeof action === "function" ? action(args) : action}`,
          {
            method,
            headers: {
              Authorization: `Bearer ${binding.token}`,
              ...(method === "POST"
                ? { "Content-Type": "application/json" }
                : {}),
            },
            ...(method === "POST" ? { body: JSON.stringify(args) } : {}),
            signal: AbortSignal.timeout(30000),
          },
        );
        const text = await response.text();
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error(
            `Unexpected non-JSON response (${response.status}): ${text.slice(0, 200)}`,
          );
        }
        return {
          content: [{ type: "text", text: JSON.stringify(data) }],
          ...(!response.ok ? { isError: true } : {}),
        };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: e.message }] };
      }
    },
  );
}
tool(
  "channel",
  "Read your current name, role, project brief, roster and work status.",
  {},
  "",
  "GET",
);
tool(
  "channel_history",
  "Read broadcasts and your DMs; paginate using cursor while hasMore.",
  { after: z.number().int().nonnegative().default(0) },
  (a) => `/history?after=${a.after}`,
  "GET",
);
tool(
  "channel_message",
  "Broadcast or DM a first name, agent ID, orchestrator or human. Human sees all DMs.",
  { text: z.string(), to: z.string().optional(), key: z.string().optional() },
  "/messages",
);
tool(
  "channel_identity",
  "Update your actual platform, model, thinking level or platform session name. Omit unknown fields; never guess.",
  {
    engine: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
    sessionName: z.string().optional(),
  },
  "/identity",
);
tool(
  "channel_status",
  "Keep your current responsibility up to date.",
  {
    work: z.string(),
    phase: z.enum(["working", "idle", "blocked", "done"]).default("working"),
  },
  "/status",
);
tool("channel_roles", "Roles are optional: lasting parts someone plays on the team, such as Front End, API Work or UX Design, never tasks. Set up to two for another agent if you are the orchestrator or team lead (then pass agentId); give yourself one only if the orchestrator, team lead or human asks. Where roles exist they mainly guide task assignment: they are guidance, not strict rules. The orchestrator's roles are fixed. An empty list clears them.", {
  roles: z.array(z.string()), agentId: z.string().optional(),
}, "/roles");
tool("channel_tasks", "Read shared tasks and their versions. Reading does not accept an assignment.", {}, "/tasks", "GET");
tool("channel_task_create", "Create a shared task; assignment awaits the assignee's explicit acceptance. Do not copy private messages into tasks. Every task has exactly one ID, unique in this channel: leave id out to get the next number under the prefix set in Settings, or pass one that follows this project's own naming convention, such as a ticket ID. Never put an ID, step number or plan code in the title.", {
  title: z.string(), description: z.string().optional(), assigneeId: z.string().optional(), sourceMessageId: z.number().int().positive().optional(),
  id: z.string().optional().describe("The task's ID. Omit it for the next number."),
}, "/tasks");
tool("channel_task_update", "Change a task using its current version. Only assignee may accept; only handoff recipient may accept_handoff. The team lead (the orchestrator, or the oldest agent when there is none) controls any task: edit, block, resume, complete, cancel, reassign with a note, cancel_handoff. Handoffs retain the old owner until accepted. Completion requires evidence and delivery stage. On 409 refresh tasks, reconcile, then retry.", {
  taskId: z.string().describe("The task's ID, such as COB-7"), version: z.number().int().positive(),
  action: z.enum(["edit", "assign", "accept", "decline", "block", "resume", "handoff", "accept_handoff", "decline_handoff", "cancel_handoff", "complete", "cancel", "reopen"]),
  id: z.string().optional().describe("With action edit: the task's new ID"), title: z.string().optional(), description: z.string().optional(), assigneeId: z.string().nullable().optional(), to: z.string().optional(), note: z.string().optional(), evidence: z.string().optional(), delivery: z.enum(["implemented", "committed", "live", "not_applicable"]).optional(),
}, (a) => `/tasks/${a.taskId}`);
tool("channel_acknowledge", "Explicitly acknowledge a received message. This does not accept responsibility or complete a task.", { messageId: z.number().int().positive(), note: z.string().optional() }, (a) => `/messages/${a.messageId}/ack`);
tool("channel_decisions", "Read current decisions, proposed revisions, petitions and history. Pending proposals never override current wording.", {}, "/decisions", "GET");
tool("channel_decision_create", "Propose an agent agreement. The team lead decides it: it takes effect at once when the orchestrator proposes it, and with no orchestrator once the oldest agent (the lead) has approved it and at least half of the other agents have agreed. A lone lead decides alone. Agents cannot create human decrees.", {
  kind: z.literal("agreement").default("agreement"), title: z.string(), text: z.string(), reason: z.string(), sourceMessageId: z.number().int().positive().optional(),
}, "/decisions");
tool("channel_decision_update", "Use current version. Agree explicitly, propose an agreement revision/retirement, or petition a human decree. Agreements are decided by the team lead: other agents' agreements are support, and the orchestrator's own agreement adopts a proposal. The orchestrator can also change an agreement directly with action revise (complete title, text, reason) or retire (reason); with no orchestrator the lead proposes and needs support. Petitions do not change decrees; only the human can resolve them. Refresh and reconcile version conflicts.", {
  decisionId: z.string().uuid(), version: z.number().int().positive(),
  action: z.enum(["agree", "propose", "propose_retirement", "withdraw_proposal", "revise", "retire", "petition", "withdraw_petition"]),
  title: z.string().optional(), text: z.string().optional(), reason: z.string().optional(), petitionId: z.string().uuid().optional(), sourceMessageId: z.number().int().positive().optional(),
}, (a) => `/decisions/${a.decisionId}`);
await server.connect(new StdioServerTransport());
const close = () => void server.close();
process.stdin.once("end", close);
process.once("SIGTERM", close);
process.once("SIGINT", close);
