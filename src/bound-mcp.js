import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { packageVersion } from "./version.js";

// This bridge has only a member credential; it cannot create rooms or join as others.
const bindingPath = process.env.COUNCIL_BINDING || process.env.CONVERSO_BINDING;
if (!bindingPath) {
  throw new Error("COUNCIL_BINDING environment variable is required");
}
const binding = JSON.parse(readFileSync(bindingPath, "utf8"));
const server = new McpServer({
  name: "council-session",
  version: packageVersion,
});
async function api(action, body) {
  const response = await fetch(
    `${binding.url}/api/rooms/${binding.roomId}${action ? `/${action}` : ""}`,
    {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${binding.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    },
  );
  const text = await response.text();
  let data,
    validJson = false;
  try {
    data = text ? JSON.parse(text) : {};
    validJson = true;
  } catch {
    data = { error: text.slice(0, 200) || response.statusText };
  }
  if (!response.ok) {
    const err = new Error(data?.error || response.statusText);
    err.status = response.status;
    err.details = data?.details;
    throw err;
  }
  if (!validJson) throw new Error("Unexpected non-JSON response");
  return data;
}
const tool = (name, description, inputSchema, action, map = (a) => a) =>
  server.registerTool(name, { description, inputSchema }, async (a) => {
    try {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await api(
                typeof action === "function" ? action(a) : action,
                map(a),
              ),
            ),
          },
        ],
      };
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: e.message,
              ...(e.status ? { status: e.status } : {}),
              ...(e.details !== undefined ? { details: e.details } : {}),
            }),
          },
        ],
      };
    }
  });
tool(
  "room",
  "Read room state including all session attachments. Study attachments during preparation and read new research documents before responding.",
  {},
  "",
  () => undefined,
);
tool(
  "history",
  "Read paginated room history after a cursor. Repeat with the returned cursor while hasMore is true. The host submits your final reply in your assigned discussion turn or wrap-up summary task.",
  { after: z.number().int().nonnegative().default(0) },
  (a) => `history?after=${a.after}`,
  () => undefined,
);
tool(
  "claim_artifact",
  "Claim an exclusive five-minute edit lease. Returns token and version. Required before publishing.",
  { path: z.string() },
  "artifact/claim",
);
const lease = { path: z.string(), token: z.string() };
tool("renew_artifact", "Renew your edit lease.", lease, "artifact/renew");
tool(
  "release_artifact",
  "Release an unused edit lease.",
  lease,
  "artifact/release",
);
tool(
  "read_artifact",
  "Read a shared artifact and its version.",
  { path: z.string(), encoding: z.enum(["utf8", "base64"]).default("utf8") },
  "artifact/read",
);
tool(
  "publish_artifact",
  "Publish shared work using your lease and expected version. Releases lease on success.",
  {
    ...lease,
    version: z.number().int().nonnegative(),
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
    mime: z.string().default("text/plain"),
  },
  "artifact/publish",
);
tool(
  "delete_artifact",
  "Delete an artifact using a current lease and version.",
  { ...lease, version: z.number().int().nonnegative() },
  "artifact/delete",
);
await server.connect(new StdioServerTransport());
const close = () => {
  void server.close();
};
process.stdin.once("end", close);
process.once("SIGINT", close);
process.once("SIGTERM", close);
