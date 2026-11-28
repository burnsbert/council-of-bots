// Protocol contract fixture; never invokes a model or a real CLI.
const { appendFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { engine, log, scenario = "normal" } = globalThis.harnessFixture;
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + "\n");
record({ argv: process.argv.slice(2) });
if (process.argv.includes("--version")) {
  console.log("fixture 1.0");
  process.exit(0);
}
let model = "standard",
  thinking = "off",
  bridge,
  promptId,
  decisions = [];
const options = () => [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: model,
    options: ["standard", "reasoner"].map((value) => ({ value, name: value })),
  },
  {
    id: "thinking",
    category: "thinking",
    type: "select",
    currentValue: thinking,
    options: (model === "reasoner" ? ["off", "high"] : ["off"]).map(
      (value) => ({ value, name: value }),
    ),
  },
];
const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = (data, sessionId = "session-1") =>
  send({ method: "session/update", params: { sessionId, update: data } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  record(m);
  if (m.method === "initialize")
    send({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") {
    bridge = m.params.mcpServers;
    if (scenario === "auth")
      return send({
        id: m.id,
        error: { code: -32000, message: "Authentication required: sign in" },
      });
    send({
      id: m.id,
      result: {
        sessionId: "session-1",
        ...(scenario === "empty"
          ? {}
          : engine === "vibe"
            ? { configOptions: options() }
            : {
                models: {
                  currentModelId: "standard",
                  availableModels: ["standard", "reasoner"].map((modelId) => ({
                    modelId,
                    name: modelId,
                  })),
                },
              }),
      },
    });
  } else if (m.method === "session/set_config_option") {
    if (m.params.configId === "model") model = m.params.value;
    if (m.params.configId === "thinking") thinking = m.params.value;
    send({ id: m.id, result: { configOptions: options() } });
  } else if (m.method === "session/set_model") {
    model = m.params.modelId;
    send({ id: m.id, result: {} });
  } else if (m.method === "session/prompt") {
    promptId = m.id;
    decisions = [];
    // Vibe reports tool identity in a preceding update, with ID-only approval.
    update({
      sessionUpdate: "tool_call",
      toolCallId: "shared",
      kind: "other",
      title: "Publishing research",
      _meta: { tool_name: "mcp_council_session.publish_artifact" },
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "shared",
      title: null,
      _meta: {},
      status: "in_progress",
    });
    update(
      {
        sessionUpdate: "tool_call",
        toolCallId: "wrong-session",
        title: "council_session/read_artifact",
      },
      "another-session",
    );
    const calls = [
      engine === "vibe"
        ? { toolCallId: "shared", title: null, _meta: null }
        : { title: "council_session-publish_artifact" },
      {
        title: "shell",
        rawInput: { tool: "council_session/publish_artifact" },
      },
      { toolCallId: "unknown" },
      { toolCallId: "wrong-session" },
      { title: "council_session/read_artifact", _meta: { tool_name: "bash" } },
      { title: "council_session/delete_artifact", kind: "execute" },
      { title: "council_session/exec_shell" },
    ];
    calls.forEach((toolCall, index) =>
      send({
        id: 700 + index,
        method: "session/request_permission",
        params: {
          sessionId: "session-1",
          toolCall,
          options: [
            { kind: "allow_once", optionId: "allow" },
            { kind: "reject_once", optionId: "deny" },
          ],
        },
      }),
    );
  } else if (m.id >= 700) {
    decisions.push(m.result.outcome.optionId);
    if (decisions.length === 7) {
      update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Hidden thinking" },
      });
      update({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: JSON.stringify({ model, thinking, bridge, decisions }),
        },
      });
      send({ id: promptId, result: { stopReason: "end_turn" } });
    }
  } else if (m.id != null)
    send({
      id: m.id,
      error: { code: -32601, message: "Unsupported fixture method" },
    });
});
