import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, rmSync, existsSync, realpathSync, statSync } from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Store, fail, roomReadOnly, secret } from "./store.js";
import { home, port as defaultPort, ensureHome, openTarget } from "./config.js";
import { Participants } from "./participants.js";
import { TeamPlanner } from "./team-planner.js";
import { Channels } from "./channels.js";
import { ChannelSessions } from "./channel-sessions.js";
import { ChannelContinue } from "./channel-continue.js";
import { ChannelTerminalHost } from "./channel-terminal-host.js";
import { TerminalWake } from "./channel-terminal-wake.js";
import { ChannelClaudeBackground, ChannelSeatHosts } from "./channel-claude-background.js";
import { channelHttp } from "./channel-http.js";
import { listFolders } from "./folders.js";
import { readSettings, saveSettings, validateHumanName, validateOrchestratorName, validateTaskPrefix, taskPrefix, orchestratorName, humanAddress, validateFileAccess, fileAccess, validateMinStint, minStintMinutes, validateMaxStint, maxStintMinutes, validateStints } from "./settings.js";
import {
  assignedLists,
  assignedSecondaryLists,
  checkOrchestratorName,
  createNameList,
  deleteNameList,
  deletedThemeCount,
  listNameLists,
  normalizePicks,
  resetNameList,
  restoreNameLists,
  updateNameList,
} from "./name-lists.js";
import { invitationPlatforms } from "./notification-instructions.js";
import { defaultOrchestratorGuidance } from "./orchestrator.js";
import { defaultProjectGuidance } from "./project-guidance.js";
import { restartProcess } from "./restart.js";
import {
  createPersona,
  defaultPersonasDir,
  deletePersona,
  listPersonas,
  missingDefaultPersonas,
  parsePersona,
  seedPersonas,
  updatePersona,
  temperaments,
} from "./persona.js";

import { engineNames } from "./engines.js";

const web = fileURLToPath(new URL("../web/", import.meta.url));

// Browsers block navigation from HTTP to file URLs. Only open local review
// files in this conversation's folders, never arbitrary OS commands or shares.
function chatFileUrl({ url, channelId, roomId }, channels, store) {
  let link, path;
  try {
    link = new URL(url);
    if (link.protocol !== "file:" || link.host || link.pathname.startsWith("//")) throw new Error();
    path = fileURLToPath(link);
  } catch { fail(400, "Expected a local file URL"); }
  const reviewFile = (p) => !/[\x00-\x1f]/.test(p) &&
    (process.platform !== "win32" || (/^[A-Za-z]:\\/.test(p) && !p.slice(2).includes(":"))) &&
    /\.(?:html?|pdf|md|txt|json|csv|png|jpe?g|gif|webp|avif|bmp)$/i.test(p);
  if (!reviewFile(path)) fail(400, "Only local documents and images can be opened from chat");
  // roots are real paths; named are the same folders as stored, which may sit
  // behind a link (/var → /private/var on macOS).
  let roots, named;
  if (channelId) {
    roots = channels.files.roots(channelId).map(r => r.path);
    const project = channels.channel(channelId).projectPath;
    named = [channels.files.folder(channelId), ...(project && isAbsolute(project) ? [project] : [])];
  } else {
    if (!roomId) fail(400, "Choose a conversation first");
    const room = store.room(roomId);
    const folder = realpathSync(store.roomDir(roomId));
    if (folder !== join(realpathSync(store.root), "rooms", roomId)) fail(403, "Conversation folder has moved");
    roots = [folder];
    named = [store.roomDir(roomId)];
    if (room.projectPath && existsSync(room.projectPath)) {
      roots.push(realpathSync(room.projectPath));
      named.push(room.projectPath);
    }
  }
  const inside = (p, list = roots) => list.some(root => {
    const rel = relative(root, p);
    return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
  });
  const outside = "This file is outside the project and chat folders";
  // A missing file is a 404 only inside the folders, so nothing says what exists outside them.
  if (!existsSync(path)) {
    if (inside(path, [...roots, ...named])) fail(404, "File no longer exists");
    fail(403, outside);
  }
  // Compare real paths: a link may name the folder through a symbolic link.
  const real = realpathSync(path);
  if (!inside(real)) fail(403, outside);
  if (!reviewFile(real) || !statSync(real).isFile()) fail(403, "Cannot open this file from chat");
  const target = pathToFileURL(real);
  target.search = link.search;
  target.hash = link.hash;
  return target.href;
}
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".png": "image/png",
};
const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export async function startServer({
  root = home,
  port = defaultPort,
  storeOptions = {},
  open = openTarget,
  participantOptions = {},
  restart = restartProcess,
  soulsDir,
  personasDir = soulsDir ||
    participantOptions.personasDir ||
    participantOptions.soulsDir ||
    defaultPersonasDir(root),
} = {}) {
  // Serve one coherent UI revision for the lifetime of this daemon. Reading
  // changing source files per request can mix new HTML with an older API/router.
  const assets = new Map(
    [
      "/",
      "/app.js",
      "/work-home.js",
      "/work-roles.js",
      "/work-desk.js",
      "/work-method.js",
      "/work-review.js",
      "/work-rotation.js",
      "/work.css",
      "/round-progress.js",
      "/theme.js",
      "/style.css",
      "/design.css",
      "/channels.js",
      "/channel-tasks.js",
      "/channel-decisions.js",
      "/channel-questions.js",
      "/channel-files.js",
      "/channel-continue.js",
      "/channel-attention.js",
      "/channel-milestones.js",
      "/read-receipts.js",
      "/archived-filter.js",
      "/folder-picker.js",
      "/channel-team.js",
      "/channel-period.js",
      "/channel-terminal.js",
      "/channel-setup.js",
      "/channel-edit-team.js",
      "/markdown-lists.js",
      "/markdown-links.js",
      "/room-lifecycle.js",
      "/channels.css",
      "/assets/brand/council-of-bots-square.png",
      "/assets/brand/council-of-bots-titlebar.png",
    ].map((path) => {
      const name = path === "/" ? "index.html" : path.slice(1);
      return [
        path,
        {
          content: readFileSync(join(web, name)),
          type: types["." + name.split(".").at(-1)],
        },
      ];
    }),
  );
  for (const file of ["rotation-options.js", "method-options.js"]) {
    assets.set("/src/" + file, { content: readFileSync(new URL("./" + file, import.meta.url)), type: types[".js"] });
  }
  for (const [route, specifier, type] of [
    ["/vendor/xterm.mjs", "@xterm/xterm/lib/xterm.mjs", types[".js"]],
    ["/vendor/xterm.css", "@xterm/xterm/css/xterm.css", types[".css"]],
    ["/vendor/addon-fit.mjs", "@xterm/addon-fit/lib/addon-fit.mjs", types[".js"]],
    ["/vendor/addon-unicode11.mjs", "@xterm/addon-unicode11/lib/addon-unicode11.mjs", types[".js"]],
  ]) assets.set(route, { content: readFileSync(new URL(import.meta.resolve(specifier))), type });
  ensureHome(root);
  // An OS-backed SQLite lock has no stale PID or stale-directory takeover race.
  // Keep it on a separate database so ordinary state transactions can commit.
  let authority, lockError;
  for (let attempt = 0; attempt < 15; attempt++) {
    const candidate = new DatabaseSync(join(root, "authority.sqlite"));
    try {
      candidate.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;");
      authority = candidate;
      break;
    } catch (e) {
      candidate.close();
      if (e.errcode !== 5 && e.errcode !== 6) throw e;
      lockError = e;
      // Simultaneous first opens can all hold shared locks while upgrading.
      // Close the losing handle before jittered retries to let a winner emerge.
      await new Promise((resolve) =>
        setTimeout(resolve, 40 + Math.random() * 100),
      );
    }
  }
  if (!authority)
    throw new Error("Council of Bots already owns this data directory", {
      cause: lockError,
    });
  let store;
  try {
    store = new Store(root, storeOptions);
  } catch (e) {
    authority.close();
    throw e;
  }
  const control = secret(),
    browserToken = secret(),
    instance = secret();
  let stopping = false,
    restartPending = false,
    mutations = 0;
  const participants = new Participants(store, {
    ...participantOptions,
    personasDir,
  });
  const teamPlanner = new TeamPlanner({
    root,
    catalog: participants.catalog,
    sessionFactory: participants.sessionFactory,
    personasDir,
  });
  let channels;
  try {
    channels = new Channels(root);
    channels.questions.start();
  } catch (error) {
    await teamPlanner.close();
    await participants.close();
    store.close();
    authority.close();
    throw error;
  }
  // Council terminals, plus Claude's background host (switched off until its live
  // test passes). Routes and lifecycle paths see one host that picks the owner per seat.
  const ptyHost = new ChannelTerminalHost(channels);
  const backgroundHost = new ChannelClaudeBackground(channels);
  backgroundHost.claude = async () => (await channels.launch.tools("claude"))?.executable ?? null;
  const terminalHost = new ChannelSeatHosts(ptyHost, backgroundHost);
  channels.terminalHost = terminalHost;
  // Council types a wake-up into an idle terminal member that has something new.
  const terminalWake = new TerminalWake(channels, ptyHost);
  terminalWake.start();
  // Council-started seats (channel-launch.js): the engine catalog supplies the tool,
  // the launch layer owns which runs take input and what an exit means.
  const engineInfo = async (engine, refresh = false) => participants.catalog.lookup
    ? participants.catalog.lookup(engine, refresh)
    : (await participants.catalog.list(refresh)).find((e) => e.id === engine);
  channels.launch.tools = async (engine) => {
    const entry = await engineInfo(engine);
    return entry?.installed ? { executable: entry.executable, auth: entry.auth, error: entry.error, version: entry.version ?? null, models: entry.models ?? [] } : { executable: null };
  };
  terminalHost.inputAllowed = (channelId, seatId, launchId) => channels.launch.inputAllowed(channelId, seatId, launchId);
  // A team proposal names only tools, models and thinking levels this computer offers.
  channels.proposals.resolve = async (engine, model, effort) => {
    if (model) return void (await participants.catalog.resolve(engine, model, effort));
    const found = await engineInfo(engine);
    if (!found?.installed || found.error) throw new Error(found?.error || `${engine} isn't installed`);
    if (effort) throw new Error("Choose a model before a thinking level");
  };
  terminalHost.on("exit", (event) => { try { channels.launch.exited(event); } catch (error) { console.error("Could not record a terminal exit", error); } });
  const channelSessions = new ChannelSessions(channels, {
    root,
    catalog: participants.catalog,
    sessionFactory: participants.sessionFactory,
  });
  const channelContinue = new ChannelContinue(channels, {
    catalog: participants.catalog,
    sessionFactory: participants.sessionFactory,
  });
  const streams = new Set();
  const waiters = new Set();
  let origin;
  const serverStatus = (ownMutation = 0) => {
    store.sweep();
    const activeRooms = store.get(
      "SELECT COUNT(DISTINCT roomId) AS n FROM members WHERE leftAt IS NULL",
    ).n;
    const activeChannels = channels.get(
      "SELECT COUNT(DISTINCT channelId) AS n FROM agents WHERE leftAt IS NULL",
    ).n;
    // Setup and in-flight changes block every restart; running agents and
    // active rooms or channels only block one the person hasn't confirmed.
    const settling = !!(
      channelSessions.starting.size ||
      channels.rotation.jobs.size ||
      teamPlanner.active ||
      mutations > ownMutation
    );
    // A restart ends Council terminals only; Claude background sessions keep running.
    const ownedTerminals = terminalHost.restartOwners().length;
    const busy = !!(
      ownedTerminals ||
      participants.live.size ||
      channelSessions.live.size ||
      settling
    );
    return {
      instance,
      activeRooms,
      activeChannels,
      ownedTerminals,
      busy,
      restartAllowed:
        !stopping &&
        !restartPending &&
        !activeRooms &&
        !activeChannels &&
        !busy,
      forceAllowed: !stopping && !restartPending && !settling,
    };
  };
  const json = (res, status, data) => {
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
  };
  const server = http.createServer(async (req, res) => {
    let mutation = false;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    try {
      if (req.headers.host !== new URL(origin).host)
        fail(403, "Invalid Host header");
      if (req.headers.origin && req.headers.origin !== origin)
        fail(403, "Cross-origin requests are not allowed");
      const url = new URL(req.url, origin);
      const legacyPersonasRoute = /^\/api\/souls(?:\/|$)/.test(url.pathname);
      const path = legacyPersonasRoute
        ? url.pathname.replace(/^\/api\/souls/, "/api/personas")
        : url.pathname;
      const fetchSite = req.headers["sec-fetch-site"];
      if (
        path.startsWith("/api/") &&
        fetchSite &&
        !["same-origin", "none"].includes(fetchSite)
      )
        fail(403, "Cross-site API requests are not allowed");
      if ((stopping || restartPending) && path !== "/api/health")
        fail(503, "Server is restarting or stopping");
      const token = req.headers.authorization?.replace(/^Bearer /, "");
      const isControl = token === control,
        isBrowser = token === browserToken;
      if (["POST", "PUT", "DELETE"].includes(req.method)) {
        mutation = true;
        mutations++;
      }
      let body = {};
      if (req.method === "POST" || req.method === "PUT") {
        if (
          !/^application\/json(?:\s*;|$)/i.test(
            req.headers["content-type"] || "",
          )
        )
          fail(415, "JSON required");
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 15 * 1024 * 1024) fail(413, "Request too large");
          chunks.push(chunk);
        }
        try {
          body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) || "{}");
        } catch {
          fail(400, "Invalid JSON or UTF-8 encoding");
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          fail(400, "JSON object required");
      }
      if (req.method === "GET" && path === "/api/health")
        return json(res, 200, {
          service: "council-of-bots",
          version: 1,
          instance,
          pid: process.pid,
        });
      if (req.method === "GET" && path === "/api/bootstrap")
        return json(res, 200, { token: browserToken });
      if (req.method === "POST" && path === "/api/open-chat-file") {
        if (!isBrowser) fail(401, "Browser session required");
        await open(chatFileUrl(body, channels, store));
        return json(res, 200, { ok: true });
      }
      if (path === "/api/server-status" && req.method === "GET") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        return json(res, 200, serverStatus());
      }
      // The folder picker in the new conversation and work channel forms.
      if (path === "/api/folders" && req.method === "GET") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        return json(res, 200, listFolders(url.searchParams.get("path") || ""));
      }
      if (path === "/api/settings" && ["GET", "PUT"].includes(req.method)) {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        if (req.method === "PUT") {
          const patch = {};
          const previousHumanName = humanAddress(root).humanName;
          if (Object.hasOwn(body, "humanName")) {
            try { patch.humanName = validateHumanName(body.humanName); }
            catch (error) { fail(400, error.message); }
          }
          for (const [key, label, stock] of [
            ["projectGuidance", "Project", defaultProjectGuidance],
            ["orchestratorGuidance", "Orchestrator", defaultOrchestratorGuidance],
          ]) {
            if (!Object.hasOwn(body, key)) continue;
            if (typeof body[key] !== "string" || body[key].length > 16000)
              fail(400, `${label} guidance must be text up to 16000 characters`);
            const text = body[key].replace(/\r\n?/g, "\n").trim();
            patch[key] = text === stock ? "" : text;
          }
          if (Object.hasOwn(body, "channelNames"))
            fail(400, "Name lists are now edited in the Name Lists library. Reload this page.");
          const previousOrchestrator = orchestratorName(root);
          if (Object.hasOwn(body, "orchestratorName")) {
            try { patch.orchestratorName = validateOrchestratorName(body.orchestratorName); }
            catch (error) { fail(400, error.message); }
          }
          const orchestrator = patch.orchestratorName ?? previousOrchestrator;
          if (Object.hasOwn(body, "taskPrefix")) {
            try { patch.taskPrefix = validateTaskPrefix(body.taskPrefix); }
            catch (error) { fail(400, error.message); }
          }
          if (Object.hasOwn(body, "fileAccess")) {
            try { patch.fileAccess = validateFileAccess(body.fileAccess); }
            catch (error) { fail(400, error.message); }
          }
          if (Object.hasOwn(body, "minStintMinutes")) {
            try { patch.minStintMinutes = validateMinStint(body.minStintMinutes); }
            catch (error) { fail(400, error.message); }
          }
          if (Object.hasOwn(body, "maxStintMinutes")) {
            try { patch.maxStintMinutes = validateMaxStint(body.maxStintMinutes); }
            catch (error) { fail(400, error.message); }
          }
          if (Object.hasOwn(body, "randomizeNames")) {
            if (typeof body.randomizeNames !== "boolean") fail(400, "Random names must be on or off");
            patch.randomizeNames = body.randomizeNames;
          }
          if (Object.hasOwn(body, "nameLists") || Object.hasOwn(body, "secondaryNameLists"))
            Object.assign(patch, normalizePicks(root, body, orchestrator));
          else if (orchestrator !== previousOrchestrator) checkOrchestratorName(root, orchestrator);
          if (orchestrator !== previousOrchestrator) {
            const channel = channels.orchestratorNameInUse(orchestrator);
            if (channel) fail(409, `${orchestrator} is already an agent's name in ${channel}. Choose another name for the orchestrator.`);
          }
          if (!Object.keys(patch).length) fail(400, "No supported settings supplied");
          try { validateStints({ ...readSettings(root), ...patch }); }
          catch (error) { fail(400, error.message); }
          saveSettings(root, patch);
          if (orchestrator !== previousOrchestrator) channels.renameOrchestrators();
          if (patch.humanName !== undefined && patch.humanName !== previousHumanName) {
            for (const channel of channels.all("SELECT id FROM channels WHERE archived=0 AND endedAt IS NULL"))
              channels.event(channel.id, "human.address-changed", { ...humanAddress(root), oldName: previousHumanName }, "human");
          }
        }
        const settings = readSettings(root);
        return json(res, 200, {
          projectGuidance: settings.projectGuidance || "",
          defaultProjectGuidance,
          orchestratorGuidance: settings.orchestratorGuidance || "",
          defaultOrchestratorGuidance,
          humanName: settings.humanName || "Human",
          orchestratorName: settings.orchestratorName || "Orchestrator",
          nameLists: assignedLists(root),
          secondaryNameLists: assignedSecondaryLists(root),
          randomizeNames: settings.randomizeNames === true,
          taskPrefix: taskPrefix(root),
          fileAccess: fileAccess(root),
          minStintMinutes: minStintMinutes(root),
          maxStintMinutes: maxStintMinutes(root),
          lists: listNameLists(root).map(({ id, title, names, kind }) => ({ id, title, names, kind })),
          namePlatforms: invitationPlatforms.map(({ id, label }) => ({ id, label })),
        });
      }
      if (path === "/api/name-lists" || path.startsWith("/api/name-lists/")) {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        const library = () => {
          const lists = listNameLists(root), assigned = assignedLists(root, lists), secondary = assignedSecondaryLists(root, lists);
          return {
            lists: lists.map((list) => ({
              ...list,
              usedBy: Object.keys(assigned).filter((p) => assigned[p] === list.id),
              secondaryFor: Object.keys(secondary).filter((p) => secondary[p] === list.id),
            })),
            platforms: invitationPlatforms.map(({ id, label }) => ({ id, label })),
            deletedThemes: deletedThemeCount(root),
          };
        };
        const match = path.match(/^\/api\/name-lists\/([^/]+)(\/reset)?$/);
        const id = match && decodeURIComponent(match[1]);
        if (path === "/api/name-lists" && req.method === "GET") return json(res, 200, library());
        if (path === "/api/name-lists" && req.method === "POST") return json(res, 201, { list: createNameList(root, body), ...library() });
        if (path === "/api/name-lists/restore" && req.method === "POST") return json(res, 200, { ...restoreNameLists(root), ...library() });
        if (match && match[2] && req.method === "POST") return json(res, 200, { list: resetNameList(root, id), ...library() });
        if (match && !match[2] && req.method === "PUT") return json(res, 200, { list: updateNameList(root, id, body), ...library() });
        if (match && !match[2] && req.method === "DELETE") return json(res, 200, { ...deleteNameList(root, id), ...library() });
        fail(404, "Not found");
      }
      if (path === "/api/restart" && req.method === "POST") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        const status = serverStatus(1);
        const force = body.force === true;
        if (!status.restartAllowed && !(force && status.forceAllowed))
          fail(
            409,
            force
              ? "Restart unavailable while setup or another change is in progress; try again in a moment"
              : "Restart unavailable while rooms, work channels, or setup tasks are active",
          );
        restartPending = true;
        if (status.ownedTerminals) {
          try {
            await Promise.all(ptyHost.owners().map(r => ptyHost.close(r.channelId, r.seatId, r.launchId)));
            if (ptyHost.owners().length) fail(409, "Could not confirm all terminal exits. Reconcile them before restart.");
          } catch (error) { restartPending = false; throw error; }
        }
        json(res, 202, { ok: true, instance });
        setTimeout(async () => {
          try {
            await close();
            await restart({
              root,
              port: Number(new URL(origin).port),
              personasDir,
            });
          } catch (error) {
            console.error("Server restart failed:", error);
          }
        }, 100);
        return;
      }
      if (req.method === "GET" && path === "/api/personas")
        return json(res, 200, {
          [legacyPersonasRoute ? "souls" : "personas"]: listPersonas({
            dir: personasDir,
            includeContent: true,
          }),
          missingDefaultsCount: missingDefaultPersonas(personasDir).length,
          temperaments,
        });
      if (req.method === "POST" && path === "/api/personas") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        return json(res, 201, createPersona(body, personasDir));
      }
      if (req.method === "POST" && path === "/api/personas/parse") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        try {
          return json(res, 200, parsePersona(body.content, body.filename));
        } catch (e) {
          fail(400, e.message);
        }
      }
      if (req.method === "POST" && path === "/api/personas/restore") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        const { copied } = seedPersonas(personasDir, { restoreMissing: true });
        return json(res, 200, {
          ok: true,
          restored: copied,
          [legacyPersonasRoute ? "souls" : "personas"]: listPersonas({
            dir: personasDir,
            includeContent: true,
          }),
          missingDefaultsCount: missingDefaultPersonas(personasDir).length,
        });
      }
      const personaMatch = path.match(/^\/api\/personas\/([^/]+)$/);
      if (personaMatch && (req.method === "PUT" || req.method === "DELETE")) {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        let personaId;
        try {
          personaId = decodeURIComponent(personaMatch[1]);
        } catch {
          fail(400, "Invalid persona ID");
        }
        if (req.method === "PUT")
          return json(res, 200, updatePersona(personaId, body, personasDir));
        return json(res, 200, deletePersona(personaId, personasDir));
      }
      if (path === "/api/engines" && ["GET", "POST"].includes(req.method)) {
        if (req.method === "POST" && !isBrowser && !isControl)
          fail(401, "Authentication required");
        const id = url.searchParams.get("engine");
        if (id !== null && !Object.hasOwn(engineNames, id)) fail(400, "Unknown platform");
        const engines = id === null ? await participants.catalog.list(req.method === "POST")
          : [await engineInfo(id, req.method === "POST")].filter(Boolean);
        return json(res, 200, {
          engines: participants.catalog.public(engines),
        });
      }
      if (req.method === "POST" && path === "/api/team-plans") {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        const attachments = body.attachments ?? [];
        if (!Array.isArray(attachments) || attachments.length > 20)
          fail(400, "Attach up to 20 files");
        const files = attachments.map((a) => store.attachmentInput(a));
        if (files.reduce((n, f) => n + f.bytes.length, 0) > 10 * 1024 * 1024)
          fail(413, "Attachments exceed 10 MiB total");
        return json(res, 202, teamPlanner.create(body, files));
      }
      const planMatch = path.match(/^\/api\/team-plans\/([a-f0-9-]{36})$/);
      if (planMatch && ["GET", "DELETE"].includes(req.method)) {
        if (!isBrowser && !isControl) fail(401, "Authentication required");
        return json(
          res,
          200,
          req.method === "DELETE"
            ? await teamPlanner.cancel(planMatch[1])
            : teamPlanner.get(planMatch[1]),
        );
      }
      if (req.method === "POST" && path === "/api/shutdown") {
        if (!isControl) fail(401, "Control token required");
        json(res, 200, { ok: true });
        setTimeout(() => close(), 30);
        return;
      }
      if (
        await channelHttp({
          req,
          res,
          url,
          body,
          isHuman: isControl || isBrowser,
          isBrowser,
          terminalHost,
          token,
          channels,
          sessions: channelSessions,
          continuation: channelContinue,
          origin,
          json,
          waiters,
        })
      )
        return;
      if (path === "/api/rooms") {
        if (req.method === "GET") {
          store.sweep();
          return json(res, 200, {
            rooms: store.list(url.searchParams.get("q") || "", { contents: url.searchParams.get("contents") !== "0" }),
            total: store.get("SELECT COUNT(*) AS count FROM rooms").count,
          });
        }
        if (req.method === "POST") {
          if (!isControl && !isBrowser) fail(401, "Authentication required");
          return json(res, 201, store.create(body));
        }
      }
      const match = path.match(/^\/api\/rooms\/([a-f0-9-]{36})(?:\/(.*))?$/);
      if (match) {
        const [, id, action] = match;
        store.room(id);
        if (req.method === "DELETE" && !action) {
          if (!isControl && !isBrowser) fail(401, "Human session required");
          if ([...participants.live.values()].some((p) => p.data.roomId === id))
            fail(409, "Shut down the conversation before deleting it");
          return json(res, 200, store.deleteRoom(id));
        }
        if (req.method === "GET") {
          if (!action)
            return json(res, 200, {
              ...store.snapshot(id),
              participants: participants.list(id),
              rounds: participants.roundState(id),
            });
          const deliverHistory = (history, member) => {
            if (member && url.searchParams.get("observe") !== "1") {
              store.markSeen(member, history.events);
              store.receipts.decorate(history.events);
            }
            return history;
          };
          if (action === "history") {
            const member = token && !isControl && !isBrowser ? store.auth(token, id) : null;
            return json(res, 200, deliverHistory(
              store.history(id, Number(url.searchParams.get("after") || 0)), member,
            ));
          }
          if (action === "round")
            return json(res, 200, participants.roundState(id));
          if (action === "wait") {
            const member = store.auth(token, id);
            const after = Number(url.searchParams.get("after") || 0);
            const rawTimeout = url.searchParams.get("timeout");
            const parsedTimeout =
              rawTimeout === null || rawTimeout === ""
                ? 25000
                : Number(rawTimeout);
            if (!Number.isFinite(parsedTimeout) || parsedTimeout < 1)
              fail(400, "Invalid timeout");
            const wait = Math.min(25000, Math.floor(parsedTimeout));
            const first = store.history(id, after);
            if (first.events.length) return json(res, 200, deliverHistory(first, member));
            let timer,
              done = false;
            const cleanup = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              store.off("event", onEvent);
              waiters.delete(abortWait);
            };
            const abortWait = () => {
              cleanup();
              json(res, 503, { error: "Server is stopping" });
            };
            const finish = () => {
              if (done) return;
              cleanup();
              if (stopping || res.destroyed || res.writableEnded) return;
              try {
                json(res, 200, deliverHistory(store.history(id, after), store.auth(token, id)));
              } catch {
                res.destroy();
              }
            };
            const onEvent = (e) => {
              if (e.roomId === id) finish();
            };
            waiters.add(abortWait);
            store.on("event", onEvent);
            timer = setTimeout(finish, wait);
            res.once("close", cleanup);
            return;
          }
          if (action === "events") {
            let cursor = Number(
              req.headers["last-event-id"] ||
                url.searchParams.get("after") ||
                0,
            );
            store.history(id, cursor, 1);
            res.writeHead(200, {
              "Content-Type": "text/event-stream",
              Connection: "keep-alive",
            });
            res.flushHeaders();
            streams.add(res);
            const maxBuffered = 4 * 1024 * 1024;
            let closed = false;
            let keepAlive;
            const writeChunk = (chunk) => {
              if (closed || res.destroyed || res.writableEnded) return false;
              if (res.writableLength > maxBuffered) {
                res.destroy();
                return false;
              }
              return res.write(chunk);
            };
            const send = (e) => {
              if (e.id <= cursor || e.roomId !== id) return;
              cursor = e.id;
              writeChunk(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`);
            };
            const cleanup = () => {
              if (closed) return;
              closed = true;
              clearInterval(keepAlive);
              store.off("event", send);
              store.off("room.deleted", onDeleted);
              streams.delete(res);
            };
            const onDeleted = (e) => {
              if (e.roomId !== id) return;
              writeChunk(
                `event: room-deleted\ndata: ${JSON.stringify({ roomId: id })}\n\n`,
              );
              cleanup();
              res.end();
            };
            store.on("room.deleted", onDeleted);
            res.once("close", cleanup);
            res.once("error", cleanup);
            let batch;
            do {
              batch = store.history(id, cursor);
              for (const e of batch.events) {
                if (closed || res.destroyed || res.writableEnded) break;
                cursor = e.id;
                const ok = writeChunk(
                  `id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`,
                );
                if (!ok && !closed && !res.destroyed && !res.writableEnded) {
                  await new Promise((resolve) => {
                    const done = () => {
                      res.off("drain", done);
                      res.off("close", done);
                      res.off("error", done);
                      resolve();
                    };
                    res.once("drain", done);
                    res.once("close", done);
                    res.once("error", done);
                  });
                }
              }
            } while (
              batch.hasMore &&
              !closed &&
              !res.destroyed &&
              !res.writableEnded
            );
            if (closed || res.destroyed || res.writableEnded) return;
            store.on("event", send);
            do {
              batch = store.history(id, cursor);
              for (const e of batch.events) {
                if (closed || res.destroyed || res.writableEnded) break;
                send(e);
              }
            } while (
              batch.hasMore &&
              !closed &&
              !res.destroyed &&
              !res.writableEnded
            );
            if (closed || res.destroyed || res.writableEnded) return;
            keepAlive = setInterval(() => {
              writeChunk(": heartbeat\n\n");
            }, 15000);
            return;
          }
          if (action === "artifact/view") {
            const a = store.readArtifact(id, url.searchParams.get("path"));
            const text =
              a.mime.startsWith("text/") ||
              [
                "application/json",
                "application/xml",
                "application/javascript",
                "image/svg+xml",
              ].includes(a.mime) ||
              /\.(md|txt|json|csv|js|mjs|cjs|ts|tsx|jsx|py|html|svg|css|yaml|yml|xml|toml|sql|sh|rs|go|diff|patch|log)$/i.test(
                a.path,
              );
            const content = text
              ? `<pre>${escapeHtml(Buffer.from(a.content).subarray(0, 262144).toString("utf8"))}</pre>${a.content.length > 262144 ? "<p>Preview limited to 256 KiB. Download the original for the complete file.</p>" : ""}`
              : `<p>Binary artifact · ${a.content.length} bytes. Download the original to open it.</p>`;
            res.setHeader(
              "Content-Security-Policy",
              "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
            );
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(
              `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(a.path)} · Council of Bots</title><link rel="stylesheet" href="/style.css"></head><body class="artifact-preview"><main><a href="/#room=${id}">← Back to conversation</a><h1>${escapeHtml(a.path)}</h1><p>Version ${a.version} · ${a.content.length} bytes · displayed as text, never executed</p><a href="/api/rooms/${id}/artifact?path=${encodeURIComponent(a.path)}" download>Download original</a>${content}</main></body></html>`,
            );
            return;
          }
          if (action === "artifact") {
            const a = store.readArtifact(id, url.searchParams.get("path"));
            res.setHeader(
              "Content-Security-Policy",
              "default-src 'none'; sandbox allow-downloads",
            );
            res.writeHead(200, {
              "Content-Type": "application/octet-stream",
              "Content-Disposition": `attachment; filename="${a.path.split("/").at(-1)}"`,
            });
            res.end(Buffer.from(a.content));
            return;
          }
        }
        if (req.method === "POST") {
          if (
            action === "participants" ||
            action === "continue" ||
            action === "pause" ||
            action === "resume" ||
            action === "end" ||
            action === "shutdown" ||
            action === "reopen" ||
            action?.startsWith("participants/")
          ) {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            if (action === "participants")
              return json(res, 201, await participants.add(id, body));
            if (action === "continue") {
              if (roomReadOnly(store.room(id))) fail(409, "Reopen this conversation first");
              const rounds =
                body.rounds === undefined
                  ? 1
                  : typeof body.rounds === "number"
                    ? body.rounds
                    : NaN;
              return json(res, 200, {
                ok: true,
                rounds: participants.queue(id, rounds),
              });
            }
            if (action === "pause")
              return json(res, 200, await participants.pauseRoom(id));
            if (action === "resume")
              return json(res, 200, await participants.resumeRoom(id));
            // "shutdown" is the route's old name.
            if (action === "end" || action === "shutdown") {
              const stopped = await participants.stopRoom(id);
              participants.touch();
              store.sweep();
              const remainingExternal = store.all(
                "SELECT id FROM members WHERE roomId=? AND leftAt IS NULL",
                id,
              ).length;
              if (remainingExternal > 0)
                return json(res, 200, {
                  ok: true,
                  stopped,
                  ended: false,
                  remainingExternal,
                });
              store.end(id);
              return json(res, 200, {
                ok: true,
                stopped,
                ended: true,
                remainingExternal: 0,
              });
            }
            if (action === "reopen") {
              const wasClosed = roomReadOnly(store.room(id));
              const result = store.reopen(id);
              if (wasClosed) {
                participants.discussion.get(id).paused = false;
                participants.discussion.emit(id);
              }
              return json(res, 200, result);
            }
            const controlMatch = action.match(
              /^participants\/([a-f0-9-]{36})\/(stop|pause|resume)$/,
            );
            if (!controlMatch) fail(404, "Unknown session action");
            return json(
              res,
              200,
              await participants.control(id, controlMatch[1], controlMatch[2]),
            );
          }
          if (action === "human") {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            return json(res, 200, store.human(id, body.text));
          }
          if (action === "open-folder") {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            await open(store.roomDir(id), true);
            return json(res, 200, { ok: true });
          }
          if (action === "rename") {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            return json(res, 200, store.rename(id, body.title));
          }
          if (action === "archive") {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            return json(res, 200, store.archive(id, !!body.archived));
          }
          if (action === "join") {
            if (!isControl) fail(401, "Local bridge credentials required");
            if (
              body.bid !== undefined &&
              (!Number.isInteger(body.bid) || body.bid < 1 || body.bid > 10)
            )
              fail(400, "Bid must be an integer from 1 to 10");
            if (body.bid !== undefined && participants.roundState(id).paused)
              fail(409, "Resume this room before joining with an opening bid");
            const joined = store.join(id, body);
            if (body.bid !== undefined) {
              try {
                participants.discussion.bid(store.auth(joined.token, id), {
                  roundId: participants.roundState(id).bidRoundId,
                  value: body.bid,
                });
              } catch (e) {
                store.leave(joined.member.id, "opening bid failed");
                throw e;
              }
            }
            return json(res, 200, {
              ...joined,
              rounds: participants.roundState(id),
            });
          }
          const m = store.auth(token, id);
          const managed = participants.live.get(m.id);
          if (
            managed &&
            ["paused", "stopped", "error"].includes(managed.data.status)
          )
            fail(409, "Managed session is paused or stopped");
          let result;
          switch (action) {
            case "prepare":
              if (participants.roundState(id).paused)
                fail(409, "Resume this room first");
              result = participants.discussion.prepared(m);
              break;
            case "research/start":
              result = participants.discussion.startResearch(m, body);
              break;
            case "research/finish":
              result = participants.discussion.finishResearch(m, body);
              break;
            case "bid":
              result = participants.discussion.bid(m, body);
              break;
            case "pass":
              result = participants.discussion.pass(m, body.roundId);
              break;
            case "heartbeat":
              result = store.heartbeat(m);
              break;
            case "leave":
              result = store.leave(m.id);
              break;
            case "claim":
              result = store.claim(m);
              break;
            case "release":
              result = store.release(m, body.token);
              break;
            case "speak":
              result = store.speak(m, body);
              break;
            case "artifact/claim":
              result = store.claimArtifact(m, body.path);
              break;
            case "artifact/renew":
              result = store.lease(m, body, true);
              break;
            case "artifact/release":
              result = store.lease(m, body, false);
              break;
            case "artifact/publish":
              result = store.publish(m, body);
              break;
            case "artifact/delete":
              result = store.publish(m, body, true);
              break;
            case "artifact/read": {
              const a = store.readArtifact(id, body.path);
              result = {
                path: a.path,
                version: a.version,
                mime: a.mime,
                content: Buffer.from(a.content).toString(
                  body.encoding === "base64" ? "base64" : "utf8",
                ),
              };
              break;
            }
            default:
              fail(404, "Unknown operation");
          }
          return json(res, 200, result);
        }
      }
      if (req.method === "GET" && assets.has(path)) {
        const asset = assets.get(path);
        res.writeHead(200, { "Content-Type": asset.type });
        res.end(asset.content);
        return;
      }
      fail(404, "Not found");
    } catch (e) {
      if (!res.headersSent)
        json(res, e.status || 500, {
          error: e.status ? e.message : "Internal server error",
          details: e.details,
          ...(e.details?.code ? { code: e.details.code } : {}),
        });
      else res.destroy();
      if (!e.status) console.error(e);
    } finally {
      if (mutation) mutations--;
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        origin = `http://127.0.0.1:${server.address().port}`;
        channels.origin = () => origin;
        resolve();
      });
    });
  } catch (e) {
    terminalWake.stop();
    await terminalHost.shutdown();
    await channelContinue.close();
    await channelSessions.close();
    channels.close();
    await teamPlanner.close();
    await participants.close();
    store.close();
    authority.close();
    throw e;
  }
  participants.url = origin;
  channelSessions.url = origin;
  const runtimePath = join(root, "server.json");
  writeFileSync(
    runtimePath,
    JSON.stringify(
      { pid: process.pid, instance, url: origin, token: control },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  // The launcher contains only a loopback address, never credentials.
  writeFileSync(
    join(root, "open.html"),
    `<!doctype html><meta charset="utf-8"><title>Open Council of Bots</title><meta http-equiv="refresh" content="0;url=${origin}"><a href="${origin}">Open Council of Bots</a>`,
  );
  channels.rotation.start();
  const sweep = setInterval(() => {
    participants.touch();
    store.sweep();
  }, 1000);
  let resolveClosed;
  const closed = new Promise((r) => (resolveClosed = r));
  async function close() {
    if (stopping) return closed;
    stopping = true;
    clearInterval(sweep);
    terminalWake.stop();
    try {
      for (const abortWait of [...waiters]) abortWait();
      await channels.rotation.close();
      await terminalHost.shutdown();
      await channelContinue.close();
      await channelSessions.close();
      channels.close();
      await teamPlanner.close();
      await participants.close();
      for (const m of store.all("SELECT id FROM members WHERE leftAt IS NULL"))
        store.leave(m.id, "server stopped");
      for (const res of [...streams]) res.end();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      try {
        store.close();
      } catch {}
      try {
        if (
          existsSync(runtimePath) &&
          JSON.parse(readFileSync(runtimePath, "utf8")).instance === instance
        )
          rmSync(runtimePath, { force: true });
      } catch {}
    } finally {
      try {
        authority.close();
      } catch {}
      resolveClosed();
    }
    return closed;
  }
  return {
    server,
    store,
    participants,
    channels,
    channelSessions,
    terminalHost,
    url: origin,
    control,
    browserToken,
    instance,
    close,
    closed,
  };
}
