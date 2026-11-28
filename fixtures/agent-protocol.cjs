// Deterministic native protocol fixture; never invokes a model.
const readline = require("node:readline");
const engine = process.argv[2];
const send = (value) => {
  const line = JSON.stringify(value) + "\n";
  process.stdout.write(line.slice(0, 7));
  process.stdout.write(line.slice(7));
};
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const m = JSON.parse(line);
  if (engine === "codex") {
    if (m.method === "initialize") send({ id: m.id, result: {} });
    if (m.method === "thread/start")
      send({ id: m.id, result: { thread: { id: "thread-" + process.pid } } });
    if (m.method === "turn/start") {
      send({ id: m.id, result: { turn: { id: "turn" } } });
      send({
        method: "item/completed",
        params: {
          item: {
            type: "agentMessage",
            phase: "commentary",
            text: "Do not publish this commentary.",
          },
        },
      });
      send({
        method: "item/completed",
        params: {
          item: {
            type: "agentMessage",
            phase: "final_answer",
            text: "Native codex final reply",
          },
        },
      });
      send({
        method: "turn/completed",
        params: {
          threadId: m.params.threadId,
          turn: { id: "turn", status: "completed" },
        },
      });
    }
  } else if (engine === "claude") {
    if (m.type === "control_request")
      send({
        type: "control_response",
        response: {
          request_id: m.request_id,
          subtype: "success",
          response: { models: [] },
        },
      });
    if (m.type === "user")
      send({
        type: "result",
        session_id: "claude-" + process.pid,
        result: "Native claude final reply",
        is_error: false,
      });
  } else if (
    engine === "cursor" ||
    engine === "grok" ||
    engine === "opencode" ||
    engine === "opencode2" ||
    engine === "copilot" ||
    engine === "vibe"
  ) {
    if (m.method === "initialize")
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: { protocolVersion: 1, agentInfo: { name: engine } },
      });
    else if (m.method === "session/new")
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          sessionId: `${engine}-${process.pid}`,
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: `${engine}-reason`,
              options: [
                { value: `${engine}-reason`, name: `${engine} Reason` },
                { value: `${engine}-fast`, name: `${engine} Fast` },
              ],
            },
            {
              id: "thought_level",
              category: "thought_level",
              type: "select",
              currentValue: "medium",
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
              ],
            },
          ],
        },
      });
    else if (m.method === "session/set_config_option")
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          configOptions: [
            {
              id: "thought_level",
              category: "thought_level",
              type: "select",
              currentValue: "low",
              options: [{ value: "low", name: "Low" }],
            },
          ],
        },
      });
    else if (m.method === "session/prompt") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: m.params.sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "Private thought not published." },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: m.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `Native ${engine} ` },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: m.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "final reply" },
          },
        },
      });
      send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
    }
  } else if (m.event === "user")
    send({
      event: "result",
      result: {
        conversation_id: "agy-" + process.pid,
        status: "SUCCESS",
        response: "Native antigravity final reply",
      },
    });
});
