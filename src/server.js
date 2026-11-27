import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store, fail, secret } from "./store.js";
import { home, port as defaultPort, ensureHome, openTarget } from "./config.js";
import { Participants } from "./participants.js";
import {
  createPersona,
  defaultPersonasDir,
  deletePersona,
  listPersonas,
  missingDefaultPersonas,
  parsePersona,
  seedPersonas,
  updatePersona,
} from "./persona.js";

const web = fileURLToPath(new URL("../web/", import.meta.url));
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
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
  soulsDir,
  personasDir = soulsDir ||
    participantOptions.personasDir ||
    participantOptions.soulsDir ||
    defaultPersonasDir(),
} = {}) {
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
  let stopping = false;
  const participants = new Participants(store, {
    ...participantOptions,
    personasDir,
  });
  const streams = new Set();
  const waiters = new Set();
  let origin;
  const json = (res, status, data) => {
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
  };
  const server = http.createServer(async (req, res) => {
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
      if (stopping && path !== "/api/health") fail(503, "Server is stopping");
      const token = req.headers.authorization?.replace(/^Bearer /, "");
      const isControl = token === control,
        isBrowser = token === browserToken;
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
          body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch {
          fail(400, "Invalid JSON");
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
      if (req.method === "GET" && path === "/api/personas")
        return json(res, 200, {
          [legacyPersonasRoute ? "souls" : "personas"]: listPersonas({
            dir: personasDir,
            includeContent: true,
          }),
          missingDefaultsCount: missingDefaultPersonas(personasDir).length,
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
        const engines = await participants.catalog.list(req.method === "POST");
        return json(res, 200, {
          engines: participants.catalog.public(engines),
        });
      }
      if (req.method === "POST" && path === "/api/shutdown") {
        if (!isControl) fail(401, "Control token required");
        json(res, 200, { ok: true });
        setTimeout(() => close(), 30);
        return;
      }
      if (path === "/api/rooms") {
        if (req.method === "GET") {
          store.sweep();
          return json(res, 200, { rooms: store.list() });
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
        if (req.method === "GET") {
          if (!action)
            return json(res, 200, {
              ...store.snapshot(id),
              participants: participants.list(id),
              rounds: participants.roundState(id),
            });
          if (action === "history")
            return json(
              res,
              200,
              store.history(id, Number(url.searchParams.get("after") || 0)),
            );
          if (action === "round")
            return json(res, 200, participants.roundState(id));
          if (action === "wait") {
            store.auth(token, id);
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
            if (first.events.length) return json(res, 200, first);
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
                json(res, 200, store.history(id, after));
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
              streams.delete(res);
            };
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
            action === "shutdown" ||
            action?.startsWith("participants/")
          ) {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            if (action === "participants")
              return json(res, 201, await participants.add(id, body));
            if (action === "continue") {
              if (store.room(id).archived) fail(409, "Reopen this room first");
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
            if (action === "shutdown") {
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
                  archived: false,
                  remainingExternal,
                });
              if (!store.room(id).archived) store.archive(id, true);
              return json(res, 200, {
                ok: true,
                stopped,
                archived: true,
                remainingExternal: 0,
              });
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
          if (action === "archive") {
            if (!isBrowser && !isControl) fail(401, "Human session required");
            if (body.archived) {
              participants.touch();
              store.sweep();
              const active = store.all(
                "SELECT id FROM members WHERE roomId=? AND leftAt IS NULL",
                id,
              );
              if (active.some((m) => !participants.live.has(m.id)))
                fail(409, "Wait for participants to leave before archiving");
              await participants.stopRoom(id);
            }
            const result = store.archive(id, !!body.archived);
            if (!body.archived) {
              participants.discussion.get(id).paused = false;
              participants.discussion.emit(id);
            }
            return json(res, 200, result);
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
      if (
        req.method === "GET" &&
        ["/", "/app.js", "/theme.js", "/style.css"].includes(path)
      ) {
        const name = path === "/" ? "index.html" : path.slice(1);
        const ext = "." + name.split(".").at(-1);
        res.writeHead(200, { "Content-Type": types[ext] });
        res.end(readFileSync(join(web, name)));
        return;
      }
      fail(404, "Not found");
    } catch (e) {
      if (!res.headersSent)
        json(res, e.status || 500, {
          error: e.status ? e.message : "Internal server error",
          details: e.details,
        });
      else res.destroy();
      if (!e.status) console.error(e);
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        origin = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  } catch (e) {
    await participants.close();
    store.close();
    authority.close();
    throw e;
  }
  participants.url = origin;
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
    try {
      for (const abortWait of [...waiters]) abortWait();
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
    url: origin,
    control,
    browserToken,
    instance,
    close,
    closed,
  };
}
