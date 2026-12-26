import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, delimiter, dirname, isAbsolute } from "node:path";
import { JsonProcess, capture, stripAnsi } from "./process.js";
import { packageVersion } from "./version.js";
import { engineEnvironment } from "./engine-environment.js";

export const engineNames = {
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity",
  cursor: "Cursor CLI",
  grok: "Grok Build",
  opencode: "OpenCode",
  opencode2: "OpenCode v2",
  copilot: "GitHub Copilot CLI",
  vibe: "Mistral Vibe",
};
const acpCommands = {
  cursor: ["acp"],
  grok: ["--no-auto-update", "agent", "stdio"],
  opencode: ["acp"],
  opencode2: ["acp"],
  copilot: ["--acp", "--stdio"],
  vibe: [], // vibe-acp is a separate executable, not a vibe subcommand.
};
export const isAcpEngine = (engine) => Object.hasOwn(acpCommands, engine);
export const acpLaunchArgs = (engine) => [...acpCommands[engine]];
const entries = (path) => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
const isRunnable = (path) => {
  if (!isFile(path)) return false;
  if (process.platform !== "win32" && !/\.[cm]?js$/i.test(path)) {
    try {
      accessSync(path, constants.X_OK);
    } catch {
      return false;
    }
  }
  return true;
};
const mtime = (path) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};
const shellScriptRe = /\.(cmd|bat|ps1|sh|bash|zsh)$/i;
function nativePackage(root, engine) {
  if (engine === "copilot") {
    const loader = join(root, "@github", "copilot", "npm-loader.js");
    if (isFile(loader)) return loader;
  }
  if (engine === "codex") {
    const base = join(root, "@openai", "codex", "node_modules", "@openai");
    for (const pkg of entries(base).filter((s) => s.startsWith("codex-"))) {
      for (const triple of entries(join(base, pkg, "vendor"))) {
        const file = join(
          base,
          pkg,
          "vendor",
          triple,
          "bin",
          process.platform === "win32" ? "codex.exe" : "codex",
        );
        if (existsSync(file)) return file;
      }
    }
    const js = join(root, "@openai", "codex", "bin", "codex.js");
    if (existsSync(js)) return js;
  }
  if (engine === "claude") {
    for (const pkg of entries(join(root, "@anthropic-ai")).filter((s) =>
      s.startsWith("claude-code-"),
    )) {
      const file = join(
        root,
        "@anthropic-ai",
        pkg,
        process.platform === "win32" ? "claude.exe" : "claude",
      );
      if (existsSync(file)) return file;
    }
    const js = join(root, "@anthropic-ai", "claude-code", "cli.js");
    if (existsSync(js)) return js;
  }
  if (engine === "grok") {
    for (const pkg of entries(join(root, "@xai-official")).filter((s) =>
      s.startsWith("grok"),
    )) {
      for (const candidate of [
        join(
          root,
          "@xai-official",
          pkg,
          "bin",
          process.platform === "win32" ? "grok.exe" : "grok",
        ),
        join(root, "@xai-official", pkg, "bin", "grok.js"),
        join(root, "@xai-official", pkg, "dist", "cli.js"),
      ])
        if (existsSync(candidate)) return candidate;
    }
  }
  if (engine === "opencode") {
    const bin = process.platform === "win32" ? "opencode.exe" : "opencode";
    for (const candidate of [
      join(root, "opencode-ai", "bin", bin),
      join(root, "@opencode-ai", "cli", "bin", bin),
      join(root, "@opencode", "cli", "bin", bin),
    ])
      if (existsSync(candidate)) return candidate;
    const subBase = join(root, "opencode-ai", "node_modules");
    for (const pkg of entries(subBase).filter((s) =>
      s.startsWith("opencode-"),
    )) {
      const candidate = join(subBase, pkg, "bin", bin);
      if (existsSync(candidate)) return candidate;
    }
  }
  if (engine === "opencode2") {
    const bin = process.platform === "win32" ? "opencode2.exe" : "opencode2";
    const direct = join(root, "@opencode", "cli", "bin", bin);
    if (existsSync(direct)) return direct;
    const subBase = join(root, "@opencode", "cli", "node_modules", "@opencode");
    for (const pkg of entries(subBase).filter((s) => s.startsWith("cli-"))) {
      const candidate = join(subBase, pkg, "bin", bin);
      if (existsSync(candidate)) return candidate;
    }
  }
}
function findCursorWindows(baseDir, source) {
  const versionsDir = join(baseDir, "versions");
  const candidates = entries(versionsDir)
    .map((name) => {
      const dir = join(versionsDir, name);
      const entry = join(dir, "index.js");
      return isFile(entry) ? { name, dir, entry, mtime: mtime(entry) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.name.localeCompare(a.name) || b.mtime - a.mtime);
  const latest = candidates[0];
  if (!latest) return null;
  const entryPath = realpathSync(latest.entry);
  const bundledNode = join(latest.dir, "node.exe");
  const command = isRunnable(bundledNode)
    ? realpathSync(bundledNode)
    : process.execPath;
  return { command, args: [entryPath], path: entryPath, source };
}
function isGrokDir(folder) {
  return /(?:^|[\\/])\.grok(?:[\\/]|$)/i.test(folder);
}
export function findEngine(engine) {
  if (!(engine in engineNames)) return null;
  const wrap = (file, source) => {
    const path = realpathSync(file);
    return {
      command: /\.[cm]?js$/i.test(path) ? process.execPath : path,
      args: /\.[cm]?js$/i.test(path) ? [path] : [],
      path,
      source,
    };
  };
  const override =
    process.env[`COUNCIL_${engine.toUpperCase()}_PATH`] ||
    process.env[`CONVERSO_${engine.toUpperCase()}_PATH`];
  if (override) {
    if (
      !isAbsolute(override) ||
      !isRunnable(override) ||
      shellScriptRe.test(override)
    )
      throw new Error(
        "Executable override must be an absolute native executable or JavaScript entrypoint",
      );
    const resolved = wrap(override, "Configured executable");
    if (shellScriptRe.test(resolved.path))
      throw new Error(
        "Executable override must be an absolute native executable or JavaScript entrypoint",
      );
    return resolved;
  }
  const names =
    engine === "antigravity"
      ? ["agy", "antigravity"]
      : engine === "cursor"
        ? ["cursor-agent", "agent"]
        : engine === "vibe"
          ? ["vibe-acp"]
          : [engine];
  for (const folder of (process.env.PATH || "").split(delimiter)) {
    if (!folder) continue;
    // Cursor CLI on Windows installs versioned index.js + node.exe under cursor-agent/versions,
    // while Grok Build also installs an agent.exe inside ~/.grok/bin.
    if (engine === "cursor" && process.platform === "win32") {
      const fromVersions = findCursorWindows(folder, "PATH");
      if (fromVersions) return fromVersions;
    }
    for (const name of names) {
      if (engine === "cursor" && name === "agent" && isGrokDir(folder))
        continue;
      const path = join(
        folder,
        name + (process.platform === "win32" ? ".exe" : ""),
      );
      if (isRunnable(path)) return wrap(path, "PATH");
    }
    const file = nativePackage(join(folder, "node_modules"), engine);
    if (file && isRunnable(file)) return wrap(file, "Installed npm package");
  }
  if (engine === "cursor" && process.platform === "win32") {
    const fromLocal = findCursorWindows(
      join(process.env.LOCALAPPDATA || homedir(), "cursor-agent"),
      "Local installation",
    );
    if (fromLocal) return fromLocal;
  }
  const exe = (n) => n + (process.platform === "win32" ? ".exe" : "");
  const native =
    engine === "antigravity"
      ? [
          ...(process.platform === "win32"
            ? [
                join(
                  process.env.LOCALAPPDATA || homedir(),
                  "agy",
                  "bin",
                  "agy.exe",
                ),
              ]
            : []),
          join(homedir(), ".local", "bin", "agy"),
        ]
      : engine === "cursor"
        ? [
            ...(process.platform === "win32"
              ? [
                  join(
                    process.env.LOCALAPPDATA || homedir(),
                    "cursor-agent",
                    "agent.exe",
                  ),
                ]
              : []),
            join(homedir(), ".cursor", "bin", exe("agent")),
            join(homedir(), ".local", "bin", exe("cursor-agent")),
            join(homedir(), ".local", "bin", exe("agent")),
          ]
        : engine === "grok"
          ? [
              join(homedir(), ".grok", "bin", exe("grok")),
              join(homedir(), ".local", "bin", exe("grok")),
            ]
          : engine === "opencode" || engine === "opencode2"
            ? [
                join(homedir(), ".opencode", "bin", exe(engine)),
                join(homedir(), ".local", "bin", exe(engine)),
              ]
            : names.map((name) => join(homedir(), ".local", "bin", exe(name)));
  for (const path of native)
    if (isRunnable(path)) return wrap(path, "Local installation");
  const roots = [
    ...(process.platform === "win32"
      ? [join(process.env.APPDATA || homedir(), "npm", "node_modules")]
      : [
          join(dirname(process.execPath), "..", "lib", "node_modules"),
          "/usr/local/lib/node_modules",
          "/opt/homebrew/lib/node_modules",
        ]),
    join(dirname(process.execPath), "node_modules"),
  ];
  for (const root of roots) {
    const path = nativePackage(root, engine);
    if (path && isRunnable(path)) return wrap(path, "Installed npm package");
  }
  const cache =
    process.platform === "win32"
      ? join(
          process.env.LOCALAPPDATA || join(homedir(), ".npm"),
          "npm-cache",
          "_npx",
        )
      : join(homedir(), ".npm", "_npx");
  for (const dir of entries(cache)
    .map((n) => join(cache, n))
    .sort((a, b) => mtime(b) - mtime(a))) {
    const path = nativePackage(join(dir, "node_modules"), engine);
    if (path && isRunnable(path)) return wrap(path, "npm execution cache");
  }
  return null;
}
export async function initializeCodex(p) {
  await p.request("initialize", {
    clientInfo: {
      name: "council-of-bots",
      title: "Council of Bots",
      version: packageVersion,
    },
    capabilities: { experimentalApi: true },
  });
  p.send({ method: "initialized", params: {} });
}
export async function initializeClaude(p) {
  const ac = new AbortController();
  const response = p.waitFor(
    (m) =>
      m.type === "control_response" &&
      m.response?.request_id === "council-init",
    30000,
    ac.signal,
  );
  response.catch(() => {});
  try {
    p.send({
      type: "control_request",
      request_id: "council-init",
      request: { subtype: "initialize", hooks: {} },
    });
    const data = (await response).response;
    if (data.subtype === "error") throw new Error(data.error);
    return data.response;
  } finally {
    ac.abort();
  }
}
export async function initializeAcp(p) {
  return p.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: {
      name: "council-of-bots",
      title: "Council of Bots",
      version: packageVersion,
    },
  });
}
function flattenSelectOptions(options) {
  const flat = [];
  for (const item of options || []) {
    if (Array.isArray(item?.options)) {
      for (const nested of item.options)
        if (nested?.value != null) flat.push(nested);
    } else if (item?.value != null) flat.push(item);
  }
  return flat;
}
export function findAcpConfigOption(configOptions, kind) {
  const list = Array.isArray(configOptions) ? configOptions : [];
  if (kind === "model")
    return list.find(
      (o) =>
        o?.category === "model" ||
        (o?.id || o?.configId)?.toLowerCase() === "model",
    );
  return list.find(
    (o) =>
      ["thought_level", "thinking", "reasoning_effort"].includes(o?.category) ||
      /thought|think|effort|reason/i.test(o?.id || o?.configId || ""),
  );
}
function embeddedEffort(id) {
  const m =
    String(id).match(/-(low|medium|high|xhigh|max|ultra|thinking)$/i)?.[1] ||
    String(id).match(
      /\[[^\]]*(?:reasoning|effort|thought)=(low|medium|high|xhigh|max|ultra)[^\]]*\]/i,
    )?.[1];
  return m ? m.toLowerCase() : "";
}
export function parseAcpCatalog(sessionResult) {
  const configOptions = sessionResult?.configOptions || [];
  const modelOpt = findAcpConfigOption(configOptions, "model");
  const thoughtOpt = findAcpConfigOption(configOptions, "thought_level");
  const thoughtValues = flattenSelectOptions(thoughtOpt?.options).map((o) =>
    String(o.value),
  );
  const rawThoughtDefault = thoughtOpt?.currentValue
    ? String(thoughtOpt.currentValue)
    : "";
  const thoughtDefault = thoughtValues.includes(rawThoughtDefault)
    ? rawThoughtDefault
    : "";
  const modelConfigId = modelOpt?.id || modelOpt?.configId || "";
  const effortConfigId = thoughtOpt?.id || thoughtOpt?.configId || "";
  const fromConfig = flattenSelectOptions(modelOpt?.options).map((o) => {
    const id = String(o.value);
    const embedded = thoughtValues.length ? "" : embeddedEffort(id);
    return {
      id,
      label: o.name || id,
      resolvedModel: id,
      efforts: thoughtValues.length
        ? thoughtValues
        : embedded
          ? [embedded]
          : [],
      defaultEffort: thoughtValues.length ? thoughtDefault : embedded,
      effortEmbedded: !thoughtValues.length && !!embedded,
      isDefault: id === String(modelOpt?.currentValue ?? ""),
      ...(modelConfigId ? { modelConfigId } : {}),
      ...(effortConfigId ? { effortConfigId } : {}),
    };
  });
  if (fromConfig.length)
    return { models: fromConfig, modelConfigId, effortConfigId };
  const legacy = sessionResult?.models?.availableModels || [];
  const currentId = sessionResult?.models?.currentModelId || "";
  return {
    models: legacy
      .filter((m) => m?.modelId || m?.id)
      .map((m) => {
        const id = String(m.modelId || m.id);
        const embedded = thoughtValues.length ? "" : embeddedEffort(id);
        return {
          id,
          label: m.name || id,
          resolvedModel: id,
          efforts: thoughtValues.length
            ? thoughtValues
            : embedded
              ? [embedded]
              : [],
          defaultEffort: thoughtValues.length ? thoughtDefault : embedded,
          effortEmbedded: !thoughtValues.length && !!embedded,
          isDefault: id === currentId,
          ...(effortConfigId ? { effortConfigId } : {}),
        };
      }),
    modelConfigId: "",
    effortConfigId,
  };
}
export function parseCliModelLines(output) {
  const seen = new Set();
  const models = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, "").trim();
    if (!line || /^(available|loading|models|usage|error|no )/i.test(line))
      continue;
    let id, label, isDefault;
    // Formats: "id - Label (default)", "- id (default)", "id\tLabel", or bare "model-id"
    const dash = line.match(
      /^(?:[-*•]\s+)?([a-z0-9][a-z0-9._:/[\]=+-]*)\s+[-–—]\s+(.+)$/i,
    );
    const tab = line.match(
      /^(?:[-*•]\s+)?([a-z0-9][a-z0-9._:/[\]=+-]*)\t+(.+)$/i,
    );
    const bullet = line.match(/^[-*•]\s+(.+)$/);
    if (dash) {
      id = dash[1];
      label = dash[2];
    } else if (tab) {
      id = tab[1];
      label = tab[2];
    } else if (bullet) {
      const cleaned = bullet[1]
        .replace(/\s*\((?:default|current)\)\s*/gi, "")
        .trim();
      if (!/^[a-z0-9][a-z0-9._:/[\]=+-]{2,}$/i.test(cleaned)) continue;
      isDefault = /\((?:default|current)\)/i.test(bullet[1]);
      id = cleaned;
      label = cleaned;
    } else if (/^[a-z0-9][a-z0-9._:/[\]=+-]{2,}$/i.test(line)) {
      id = line;
      label = line;
    } else continue;
    isDefault ||= /\((?:default|current)\)/i.test(label);
    label = label.replace(/\s*\((?:default|current)\)\s*/gi, "").trim() || id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const embedded = embeddedEffort(id);
    models.push({
      id,
      label,
      resolvedModel: id,
      efforts: embedded ? [embedded] : [],
      defaultEffort: embedded,
      effortEmbedded: !!embedded,
      isDefault: !!isDefault,
    });
  }
  return models;
}
export function parseAntigravityModels(output) {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(/^([a-z0-9][a-z0-9._-]+)\t+(.+)$/);
    if (!match) return [];
    const effort = match[1].match(/-(low|medium|high|xhigh|max|ultra)$/)?.[1];
    return [
      {
        id: match[1],
        label: match[2],
        resolvedModel: match[1],
        efforts: effort ? [effort] : [],
        defaultEffort: effort || "",
        effortEmbedded: true,
      },
    ];
  });
}
export class EngineCatalog {
  constructor() {
    this.entries = new Map();
    this.pending = new Map();
  }
  // One slow CLI must not hold up an unrelated team. Share a provider probe
  // across the quick picker, the full catalog and concurrent launch requests.
  async lookup(id, refresh = false) {
    if (!Object.hasOwn(engineNames, id)) return undefined;
    if (this.pending.has(id)) return this.pending.get(id);
    const entry = this.entries.get(id);
    if (!refresh && entry && Date.now() - entry.at < 300000) return entry.engine;
    if (refresh) this.entries.delete(id);
    const request = this.discover(id);
    this.pending.set(id, request);
    try {
      const engine = await request;
      this.entries.set(id, { engine, at: Date.now() });
      return engine;
    } finally {
      this.pending.delete(id);
    }
  }
  async list(refresh = false) {
    const ids = Object.keys(engineNames);
    const engines = await Promise.all(ids.map((id) => this.lookup(id, refresh)));
    // A quick picker refresh can overtake a slower full discovery.
    return Promise.all(ids.map((id, i) =>
      this.pending.get(id) || this.entries.get(id)?.engine || engines[i],
    ));
  }
  async discover(id) {
    let p;
    const base = {
      id,
      label: engineNames[id],
      installed: false,
      models: [],
      auth: "unknown",
    };
    try {
      const executable = findEngine(id);
      if (!executable)
        return {
          ...base,
          error: "Not installed. Install this CLI, then refresh.",
        };
      Object.assign(base, {
        installed: true,
        source: executable.source,
        executable,
      });
      const env = engineEnvironment(id);
      if (id === "antigravity") {
        base.models = parseAntigravityModels(
          await capture(executable.command, [...executable.args, "models"]),
        );
      } else if (isAcpEngine(id)) {
        base.version = (
          await capture(
            executable.command,
            [...executable.args, "--version"],
            { env },
            15000,
            true,
          ).catch(() => "")
        ).slice(0, 100);
        if (id === "cursor") {
          const status = await capture(
            executable.command,
            [...executable.args, "status"],
            { env },
            15000,
            true,
          ).catch(() => "");
          if (
            /not logged in|not authenticated|sign in|login required/i.test(
              status,
            )
          )
            base.auth = "required";
          else if (/logged in|authenticated/i.test(status)) base.auth = "ready";
        } else if (id === "opencode" || id === "opencode2") {
          const authList = await capture(
            executable.command,
            [...executable.args, "auth", "list"],
            { env },
            10000,
            true,
          ).catch(() => "");
          if (/\b(?:stored|environment|credentials|api)\b/i.test(authList))
            base.auth = "ready";
        }
        p = new JsonProcess(
          executable.command,
          [...executable.args, ...acpLaunchArgs(id)],
          { jsonrpc: true, env },
        );
        try {
          await initializeAcp(p);
          const created = await p.request("session/new", {
            cwd: tmpdir(),
            mcpServers: [],
          });
          const parsed = parseAcpCatalog(created);
          // Look up per-model thinking/effort options live when the agent exposes configOptions.
          if (
            parsed.modelConfigId &&
            created?.sessionId &&
            parsed.models.length <= 300
          ) {
            const effortDeadline = Date.now() + 15000;
            for (const m of parsed.models) {
              if (Date.now() > effortDeadline) break;
              try {
                const updated = await p.request(
                  "session/set_config_option",
                  {
                    sessionId: created.sessionId,
                    configId: parsed.modelConfigId,
                    value: m.id,
                  },
                  5000,
                );
                const opts = updated?.configOptions || updated;
                if (Array.isArray(opts)) {
                  const thought = findAcpConfigOption(opts, "thought_level");
                  if (thought) {
                    const vals = flattenSelectOptions(thought.options).map(
                      (o) => String(o.value),
                    );
                    const rawDefault = thought.currentValue
                      ? String(thought.currentValue)
                      : "";
                    m.efforts = vals;
                    m.defaultEffort = vals.includes(rawDefault)
                      ? rawDefault
                      : "";
                    m.effortEmbedded = false;
                    m.effortConfigId =
                      thought.id || thought.configId || m.effortConfigId;
                  } else {
                    const embedded = embeddedEffort(m.id);
                    m.efforts = embedded ? [embedded] : [];
                    m.defaultEffort = embedded;
                    m.effortEmbedded = !!embedded;
                    delete m.effortConfigId;
                  }
                }
              } catch {
                if (p.closed || p.failed) break;
              }
            }
          }
          base.models = parsed.models;
          if (base.auth === "unknown" && created?.sessionId) {
            const grokAuthFile = join(
              process.env.GROK_HOME || join(homedir(), ".grok"),
              "auth.json",
            );
            base.auth =
              id === "grok" &&
              (process.env.XAI_API_KEY ||
                process.env.GROK_CODE_XAI_API_KEY ||
                isFile(grokAuthFile))
                ? "ready"
                : "unknown";
          }
        } catch (acpErr) {
          if (
            /auth|login|sign.?in|unauthenticated|api.?key|unauthorized/i.test(
              acpErr.message,
            )
          )
            base.auth = "required";
          // These hosts have no compatible CLI model-list fallback. Never
          // accidentally launch an interactive prompt during discovery.
          if (id === "copilot" || id === "vibe") throw acpErr;
          // Fall back to CLI model listing when ACP session/new is unavailable or signed out.
          const fallbackArgs =
            id === "cursor"
              ? [...executable.args, "--list-models"]
              : [...executable.args, "models"];
          const raw = await capture(
            executable.command,
            fallbackArgs,
            { env },
            20000,
            true,
          ).catch(() => "");
          base.models = parseCliModelLines(raw);
          if (!base.models.length && base.auth !== "required") throw acpErr;
        }
      } else {
        base.version = (
          await capture(executable.command, [...executable.args, "--version"])
        ).slice(0, 100);
        p = new JsonProcess(executable.command, [
          ...executable.args,
          ...(id === "codex"
            ? ["app-server"]
            : [
                "--print",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--strict-mcp-config",
                "--mcp-config",
                '{"mcpServers":{}}',
              ]),
        ]);
        if (id === "codex") {
          await initializeCodex(p);
          let cursor;
          const seenCursors = new Set();
          for (let pageCount = 0; pageCount < 20; pageCount++) {
            const page = await p.request("model/list", {
              limit: 100,
              ...(cursor ? { cursor } : {}),
            });
            base.models.push(
              ...(page?.data || []).map((m) => ({
                id: m.model,
                label: m.displayName || m.model,
                resolvedModel: m.model,
                efforts: (m.supportedReasoningEfforts || [])
                  .map((e) => e?.reasoningEffort)
                  .filter(Boolean),
                defaultEffort: m.defaultReasoningEffort || "",
                isDefault: !!m.isDefault,
              })),
            );
            cursor = page?.nextCursor;
            if (!cursor || seenCursors.has(cursor)) break;
            seenCursors.add(cursor);
          }
          const account = await p
            .request("account/read", { refreshToken: false })
            .catch(() => null);
          if (account)
            base.auth =
              account.account || account.requiresOpenaiAuth === false
                ? "ready"
                : "required";
        } else {
          const info = await initializeClaude(p);
          base.models = (info.models || []).map((m) => ({
            id: m.value,
            label: m.displayName,
            resolvedModel: m.resolvedModel || m.value,
            efforts: m.supportsEffort ? m.supportedEffortLevels || [] : [],
            defaultEffort: "",
          }));
          const auth = await capture(
            executable.command,
            [...executable.args, "auth", "status"],
            {},
            20000,
            true,
          ).catch(() => "");
          try {
            base.auth = JSON.parse(auth).loggedIn ? "ready" : "required";
          } catch {}
        }
      }
      if (!base.models.length)
        base.error =
          "This CLI returned no model catalog. Update or sign in, then refresh.";
      return base;
    } catch (e) {
      const msg = stripAnsi(e.message || "")
        .replace(/\r?\n+/g, " ")
        .trim();
      const sqliteDetail = msg.match(/no such (?:column|table):[^.\n]*/i)?.[0];
      if (id === "opencode" && sqliteDetail) {
        return {
          ...base,
          error: `OpenCode v1 database schema error (${sqliteDetail.trim()}). Council uses its own opencode-v1.db; inspect that database and the installed CLI version.`,
        };
      }
      return { ...base, error: msg.slice(0, 1200) };
    } finally {
      await p?.stop();
    }
  }
  async resolve(engine, model, effort) {
    const found = await this.lookup(engine);
    if (!found?.installed || found.error)
      throw new Error(found?.error || "Engine unavailable");
    if (found.auth === "required")
      throw new Error(
        `Sign in to ${found.label} in a terminal, then refresh engines.`,
      );
    const selected = found.models.find((m) => m.id === model);
    if (!selected)
      throw new Error("Choose a model from the installed CLI catalog");
    if (
      effort !== undefined &&
      effort !== "" &&
      (typeof effort !== "string" || !selected.efforts.includes(effort))
    )
      throw new Error("This model does not support that thinking level");
    return { engine: found, model: selected };
  }
  public(engines) {
    return engines.map(({ executable, ...e }) => e);
  }
}
