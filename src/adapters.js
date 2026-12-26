import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonProcess } from "./process.js";
import { engineEnvironment } from "./engine-environment.js";
import { acpAccessAllowed, claudeAccess } from "./session-access.js";
import {
  initializeCodex,
  initializeClaude,
  initializeAcp,
  findAcpConfigOption,
  isAcpEngine,
  acpLaunchArgs,
} from "./engines.js";

const BOUND_COUNCIL_TOOL_RE =
  /^(?:mcp__council_session__|mcp_council_session\.|council_session(?::\s*|__|[/:._-]))(?:room|history|claim_artifact|renew_artifact|release_artifact|read_artifact|publish_artifact|delete_artifact|channel|channel_period_check|channel_work_brief|channel_set_title|channel_checkpoint|channel_plan|channel_checks|channel_check|channel_history|channel_message|channel_status|channel_identity|channel_tasks|channel_task_create|channel_task_update|channel_acknowledge|channel_decisions|channel_decision_create|channel_decision_update|channel_roles|channel_questions|channel_question_create|channel_question_update|channel_summary|channel_summary_update|channel_files|channel_file_register)$/i;

function mergeAcpToolCall(previous, incoming) {
  const prev = previous && typeof previous === "object" ? previous : {};
  const next = incoming && typeof incoming === "object" ? incoming : {};
  const fields = Object.fromEntries(
    Object.entries(next).filter(([, value]) => value != null),
  );
  const prevMeta =
    prev._meta && typeof prev._meta === "object" ? prev._meta : null;
  const nextMeta =
    fields._meta && typeof fields._meta === "object"
      ? Object.fromEntries(
          Object.entries(fields._meta).filter(([, value]) => value != null),
        )
      : null;
  return {
    ...prev,
    ...fields,
    ...(prevMeta || nextMeta ? { _meta: { ...prevMeta, ...nextMeta } } : {}),
  };
}

function isScopedCouncilTool(toolCall) {
  if (!toolCall || typeof toolCall !== "object") return false;
  if (toolCall.kind === "execute") return false;
  // Check only the host-reported tool identity, never model-controlled rawInput.
  const candidates = [
    toolCall.toolName,
    toolCall.name,
    toolCall._meta?.tool_name,
    toolCall._meta?.toolName,
  ].filter((v) => typeof v === "string" && v.trim());
  if (!candidates.length && typeof toolCall.title === "string")
    candidates.push(toolCall.title);
  return candidates.some((s) => BOUND_COUNCIL_TOOL_RE.test(s.trim()));
}
// access is the file access of an agent Council launched, when it has any.
export function acpPermissionOutcome(params, access) {
  const options = Array.isArray(params?.options) ? params.options : [];
  if (isScopedCouncilTool(params?.toolCall) || acpAccessAllowed(params?.toolCall, access)) {
    const allow = options.find(
      (o) => o?.kind === "allow_once" || o?.kind === "allow_always",
    );
    if (allow?.optionId)
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
  }
  const reject = options.find(
    (o) => o?.kind === "reject_once" || o?.kind === "reject_always",
  );
  if (reject?.optionId)
    return { outcome: { outcome: "selected", optionId: reject.optionId } };
  return { outcome: { outcome: "cancelled" } };
}
function extractAcpMessageText(update) {
  if (!update || typeof update !== "object") return "";
  const kind = update.sessionUpdate || update.sessionUpdateType || update.type;
  if (kind !== "agent_message_chunk") return "";
  const content = update.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("");
  if (content?.type === "text" && typeof content.text === "string")
    return content.text;
  return "";
}

export class AgentSession {
  constructor(config) {
    this.config = config;
    this.stopped = false;
    this.sentInstructions = false;
    this.deferredInstructions = "";
    this.acpToolCalls = new Map();
  }
  async start() {
    const c = this.config;
    const bridge = c.setupOnly
      ? null
      : {
          command: process.execPath,
          args: [
            c.bridgeScript ||
              fileURLToPath(new URL("./bound-mcp.js", import.meta.url)),
          ],
          env: { COUNCIL_BINDING: c.bindingPath },
        };
    let args;
    const acp = isAcpEngine(c.engine);
    if (c.engine === "codex") args = ["app-server"];
    else if (c.engine === "claude") {
      // Avoid Windows' 32 KiB CreateProcessW command-line limit for large PERSONA.md files.
      let systemPrompt = c.instructions;
      if (process.platform === "win32" && c.instructions.length > 20000) {
        systemPrompt = c.baseInstructions || "";
        this.deferredInstructions = c.personaInstructions || c.instructions;
      }
      // An agent Council launches gets file tools limited by its access; see session-access.js.
      const files = claudeAccess(c.access);
      const allowedTools = [...(bridge ? ["mcp__council_session__*"] : []), ...(files?.rules || [])];
      args = [
        "--print",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        c.model,
        ...(c.effort ? ["--effort", c.effort] : []),
        "--strict-mcp-config",
        "--mcp-config",
        JSON.stringify({
          mcpServers: bridge ? { council_session: bridge } : {},
        }),
        "--permission-mode",
        "dontAsk",
        ...(files ? ["--tools", files.tools.join(",")] : []),
        ...(allowedTools.length ? ["--allowedTools", ...allowedTools] : []),
        ...(files?.deny.length ? ["--disallowedTools", ...files.deny] : []),
        ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
      ];
    } else if (c.engine === "cursor") {
      mkdirSync(join(c.workspace, ".cursor"), { recursive: true });
      writeFileSync(
        join(c.workspace, ".cursor", "mcp.json"),
        JSON.stringify(
          { mcpServers: bridge ? { council_session: bridge } : {} },
          null,
          2,
        ),
      );
      args = ["acp"];
    } else if (acp) {
      args = acpLaunchArgs(c.engine);
    } else {
      mkdirSync(join(c.workspace, ".agents"), { recursive: true });
      writeFileSync(
        join(c.workspace, ".agents", "mcp_config.json"),
        JSON.stringify(
          { mcpServers: bridge ? { council_session: bridge } : {} },
          null,
          2,
        ),
      );
      args = [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--model",
        c.model,
        "--mode",
        "accept-edits",
        "--settings",
        JSON.stringify({
          permissions: { allow: bridge ? ["mcp(council_session/*)"] : [] },
        }),
        "--disable-slash-commands",
      ];
    }
    if (this.stopped) throw new Error("Session stopped");
    this.p = new JsonProcess(
      c.executable.command,
      [...c.executable.args, ...args],
      { cwd: c.workspace, jsonrpc: acp, env: engineEnvironment(c.engine) },
    );
    this.p.on("message", (m) => {
      if (this.stopped || this.p.closed || this.p.lastError) return;
      try {
        if (
          acp &&
          m.method === "session/update" &&
          m.params?.sessionId === this.sessionId
        ) {
          const update = m.params.update;
          if (
            ["tool_call", "tool_call_update"].includes(update?.sessionUpdate) &&
            update.toolCallId
          ) {
            this.acpToolCalls.set(
              update.toolCallId,
              mergeAcpToolCall(
                this.acpToolCalls.get(update.toolCallId),
                update,
              ),
            );
          }
        }
        // No hidden approval UI: deny unsupported interactive requests explicitly.
        if (c.engine === "codex" && m.id != null && m.method) {
          if (m.method === "item/permissions/requestApproval")
            this.p.send({ id: m.id, result: { permissions: {} } });
          else if (/requestApproval$/.test(m.method))
            this.p.send({ id: m.id, result: { decision: "decline" } });
          else
            this.p.send({
              id: m.id,
              error: {
                code: -32601,
                message:
                  "Interactive input is unavailable in this managed session",
              },
            });
        } else if (acp && m.id != null && m.method) {
          if (m.method === "session/request_permission")
            this.p.send({
              jsonrpc: "2.0",
              id: m.id,
              result: acpPermissionOutcome(
                {
                  ...m.params,
                  toolCall:
                    !c.setupOnly && m.params?.sessionId === this.sessionId
                      ? mergeAcpToolCall(
                          this.acpToolCalls.get(m.params?.toolCall?.toolCallId),
                          m.params?.toolCall,
                        )
                      : null,
                },
                c.access,
              ),
            });
          else
            this.p.send({
              jsonrpc: "2.0",
              id: m.id,
              error: {
                code: -32601,
                message:
                  "Interactive client capability is unavailable in this managed session",
              },
            });
        } else if (c.engine === "claude" && m.type === "control_request") {
          this.p.send({
            type: "control_response",
            response: {
              subtype: "success",
              request_id: m.request_id,
              response: {
                behavior: "deny",
                message:
                  "Interactive approval is unavailable in this managed session",
              },
            },
          });
        }
      } catch {}
    });
    if (c.engine === "codex") {
      await initializeCodex(this.p);
      // An agent works from its own folder, which the sandbox lets it write along
      // with temp space, plus the project for project-write, or everything for
      // all-write. Codex's sandbox does not limit reading.
      const access = c.access;
      const roots = access?.mode === "project-write" ? access.readDirs : [];
      const config = {
        ...(bridge
          ? {
              "mcp_servers.council_session": {
                ...bridge,
                enabled: true,
                default_tools_approval_mode: "approve",
              },
            }
          : {}),
        ...(roots.length ? { "sandbox_workspace_write.writable_roots": roots } : {}),
      };
      const r = await this.p.request("thread/start", {
        model: c.model,
        cwd: access?.folder || c.workspace,
        approvalPolicy: "never",
        sandbox: !access ? "read-only" : access.writeAll ? "danger-full-access" : "workspace-write",
        developerInstructions: c.instructions,
        ...(Object.keys(config).length ? { config } : {}),
      });
      this.sessionId = r.thread.id;
    } else if (acp) {
      await initializeAcp(this.p);
      const created = await this.p.request("session/new", {
        cwd: c.workspace,
        mcpServers: bridge
          ? [
              {
                name: "council_session",
                command: bridge.command,
                args: bridge.args,
                env: [{ name: "COUNCIL_BINDING", value: c.bindingPath }],
              },
            ]
          : [],
      });
      this.sessionId = created.sessionId;
      let configOptions = created.configOptions || [];
      const modelOpt = findAcpConfigOption(configOptions, "model");
      const modelConfigId =
        modelOpt?.id || modelOpt?.configId || c.modelConfigId || "";
      if (c.model) {
        if (modelConfigId) {
          const updated = await this.p.request("session/set_config_option", {
            sessionId: this.sessionId,
            configId: modelConfigId,
            value: c.model,
          });
          if (Array.isArray(updated?.configOptions))
            configOptions = updated.configOptions;
          else if (Array.isArray(updated)) configOptions = updated;
        } else if (created.models) {
          await this.p.request("session/set_model", {
            sessionId: this.sessionId,
            modelId: c.model,
          });
        } else
          throw new Error(
            "This CLI does not expose ACP model selection; cannot apply the selected model",
          );
      }
      if (c.effort && !c.effortEmbedded) {
        const thoughtOpt = findAcpConfigOption(configOptions, "thought_level");
        const effortConfigId =
          thoughtOpt?.id || thoughtOpt?.configId || c.effortConfigId || "";
        if (effortConfigId)
          await this.p.request("session/set_config_option", {
            sessionId: this.sessionId,
            configId: effortConfigId,
            value: c.effort,
          });
        else
          throw new Error(
            "This CLI does not expose the selected thinking level",
          );
      }
    } else if (c.engine === "claude") await initializeClaude(this.p);
  }
  async turn(text, { timeoutMs = 600000, onAccepted } = {}) {
    const { engine, model, effort, instructions } = this.config;
    if (this.stopped) throw new Error("Session stopped");
    let accepted = false;
    const accept = () => {
      if (accepted) return;
      accepted = true;
      onAccepted?.();
    };
    if (engine === "codex") {
      let reply = "";
      const listener = (m) => {
        if (
          m.method === "item/completed" &&
          m.params?.item?.type === "agentMessage" &&
          (!m.params?.threadId || m.params.threadId === this.sessionId)
        ) {
          const item = m.params.item;
          if (
            typeof item.text === "string" &&
            (!item.phase || item.phase === "final_answer")
          )
            reply = item.text;
        }
      };
      this.p.on("message", listener);
      const ac = new AbortController();
      const done = this.p.waitFor(
        (m) =>
          m.method === "turn/completed" &&
          m.params?.threadId === this.sessionId,
        timeoutMs,
        ac.signal,
      );
      // Attach immediately: a process exit may precede the request response.
      done.catch(() => {});
      try {
        const started = await this.p.request("turn/start", {
          threadId: this.sessionId,
          model,
          ...(effort ? { effort } : {}),
          input: [{ type: "text", text }],
        });
        this.turnId = started.turn.id;
        accept();
        const result = (await done).params.turn;
        if (result.status !== "completed")
          throw new Error(result.error?.message || `Turn ${result.status}`);
        return reply;
      } finally {
        ac.abort();
        this.p.off("message", listener);
      }
    }
    if (isAcpEngine(engine)) {
      this.acpToolCalls.clear();
      let reply = "";
      const listener = (m) => {
        if (
          m.method === "session/update" &&
          (!m.params?.sessionId || m.params.sessionId === this.sessionId)
        ) {
          if (["agent_message_chunk", "agent_thought_chunk", "tool_call"].includes(m.params?.update?.sessionUpdate))
            accept();
          reply += extractAcpMessageText(m.params?.update);
        }
      };
      this.p.on("message", listener);
      try {
        let content = text;
        if (!this.sentInstructions) {
          content = `${instructions}\n\n${text}`;
          this.sentInstructions = true;
        }
        const result = await this.p.request(
          "session/prompt",
          {
            sessionId: this.sessionId,
            prompt: [{ type: "text", text: content }],
          },
          timeoutMs,
        );
        if (
          !reply.trim() &&
          result?.stopReason &&
          !["end_turn", "max_tokens"].includes(result.stopReason)
        )
          throw new Error(`Turn ${result.stopReason}`);
        accept();
        return reply;
      } finally {
        this.p.off("message", listener);
      }
    }
    const ac = new AbortController();
    const done = this.p.waitFor(
      (m) => m.type === "result" || m.event === "result",
      timeoutMs,
      ac.signal,
    );
    done.catch(() => {});
    const onActivity = (m) => {
      if (m.type === "assistant" || (m.type === "stream_event" && m.event?.type === "content_block_delta"))
        accept();
    };
    this.p.on("message", onActivity);
    try {
      let content = text;
      if (engine === "claude" && this.deferredInstructions) {
        content = `${this.deferredInstructions}\n\n${text}`;
        this.deferredInstructions = "";
      } else if (engine === "antigravity" && !this.sentInstructions) {
        content = `${instructions}\n\n${text}`;
        this.sentInstructions = true;
      }
      this.p.send(
        engine === "claude"
          ? { type: "user", message: { role: "user", content } }
          : { event: "user", message: { content } },
      );
      const envelope = await done;
      const result = engine === "antigravity" ? envelope.result : envelope;
      if (!result || typeof result !== "object")
        throw new Error("Malformed agent result envelope");
      this.sessionId =
        result.session_id || result.conversation_id || this.sessionId;
      if (result.is_error || (result.status && result.status !== "SUCCESS"))
        throw new Error(
          result.error || result.result || `Agent result: ${result.status}`,
        );
      const reply = engine === "antigravity" ? result.response : result.result;
      if (typeof reply !== "string")
        throw new Error("Agent completed without a text response");
      accept();
      return reply;
    } finally {
      ac.abort();
      this.p.off("message", onActivity);
    }
  }
  async stop() {
    this.stopped = true;
    await this.p?.stop();
  }
}
