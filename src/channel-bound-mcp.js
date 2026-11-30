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
tool("channel_tasks", "Read shared tasks and their versions. Reading does not accept an assignment.", {}, "/tasks", "GET");
tool("channel_task_create", "Create a shared task; assignment awaits the assignee's explicit acceptance. Do not copy private messages into tasks.", {
  title: z.string(), description: z.string().optional(), assigneeId: z.string().optional(), sourceMessageId: z.number().int().positive().optional(),
}, "/tasks");
tool("channel_task_update", "Change a task using its current version. Only assignee may accept; only handoff recipient may accept_handoff. Handoffs retain the old owner until accepted. Completion requires evidence and delivery stage. On 409 refresh tasks, reconcile, then retry.", {
  taskId: z.string().uuid(), version: z.number().int().positive(),
  action: z.enum(["edit", "assign", "accept", "decline", "block", "resume", "handoff", "accept_handoff", "decline_handoff", "cancel_handoff", "complete", "cancel", "reopen"]),
  title: z.string().optional(), description: z.string().optional(), assigneeId: z.string().nullable().optional(), to: z.string().optional(), note: z.string().optional(), evidence: z.string().optional(), delivery: z.enum(["implemented", "committed", "live", "not_applicable"]).optional(),
}, (a) => `/tasks/${a.taskId}`);
tool("channel_acknowledge", "Explicitly acknowledge a received message. This does not accept responsibility or complete a task.", { messageId: z.number().int().positive(), note: z.string().optional() }, (a) => `/messages/${a.messageId}/ack`);
tool("channel_decisions", "Read current decisions, proposed revisions, petitions and history. Pending proposals never override current wording.", {}, "/decisions", "GET");
tool("channel_decision_create", "Propose an agent agreement. Two active agents must explicitly agree before it takes effect. Agents cannot create human decrees.", {
  kind: z.literal("agreement").default("agreement"), title: z.string(), text: z.string(), reason: z.string(), sourceMessageId: z.number().int().positive().optional(),
}, "/decisions");
tool("channel_decision_update", "Use current version. Agree explicitly, propose an agreement revision/retirement, or petition a human decree. Petitions do not change decrees; only the human can resolve them. Refresh and reconcile version conflicts.", {
  decisionId: z.string().uuid(), version: z.number().int().positive(),
  action: z.enum(["agree", "propose", "propose_retirement", "withdraw_proposal", "petition", "withdraw_petition"]),
  title: z.string().optional(), text: z.string().optional(), reason: z.string().optional(), petitionId: z.string().uuid().optional(), sourceMessageId: z.number().int().positive().optional(),
}, (a) => `/decisions/${a.decisionId}`);
await server.connect(new StdioServerTransport());
const close = () => void server.close();
process.stdin.once("end", close);
process.once("SIGTERM", close);
process.once("SIGINT", close);
