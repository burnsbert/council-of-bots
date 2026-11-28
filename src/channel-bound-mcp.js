import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const binding = JSON.parse(readFileSync(process.env.COUNCIL_BINDING, "utf8"));
const server = new McpServer({
  name: "council-channel-session",
  version: "0.2.0",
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
        const data = await response.json();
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
  "channel_status",
  "Keep your current responsibility up to date.",
  {
    work: z.string(),
    phase: z.enum(["working", "idle", "blocked", "done"]).default("working"),
  },
  "/status",
);
await server.connect(new StdioServerTransport());
const close = () => void server.close();
process.stdin.once("end", close);
process.once("SIGTERM", close);
process.once("SIGINT", close);
