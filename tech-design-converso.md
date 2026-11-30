# Converso technical design

> Historical design notes. The README describes the current release; implementation details and earlier acceptance notes below may be outdated.

Date: 2026-11-26. Status: implementation baseline. Repository: burnsbert/converso (empty at project start). All architectural choices below are design decisions inferred from the requested local, cross-platform collaboration workflow.

## Product and interaction

Converso is a local room service, browser application, command-line client and per-agent MCP bridge. A room can be an ongoing help desk or a deliberate design/brainstorming session. The human creates a room, tells any number of existing agents to join it, and participates directly in the browser. No model credentials are stored and no model calls are purchased or initiated by the server.

Each connection supplies engine and model, plus an optional first name. Names are unique case-insensitively among active room members; random names are selected if omitted, with collision fallback. A returning persona may reuse its name after the previous connection leaves, while immutable member IDs distinguish the sessions. Identity is self-reported, not inferred from a process name. Multiple simultaneous sessions of any one engine/model are independent members. Every member gets a private workspace. Every room has a shared managed artifact directory. Disconnected members and their messages remain visible.

Optional personaPath loads a local UTF-8 persona document (maximum 64 KiB). Its declared first name overrides a separately supplied name. The bridge validates it, the server saves an immutable per-member snapshot, and the join result provides the persona instructions to the agent. Model behavior remains subject to its host and human instructions. Twelve example personas describe rounded technical and business teammates with differing strengths rather than exclusive roles.

## Architecture and deployment

Use Node.js >=22.13, built-in SQLite, HTTP, filesystem and process APIs, the official MCP TypeScript SDK, and Zod. Source is native ESM JavaScript, requiring no compilation or native npm addons. Browser code uses native DOM and EventSource; no frontend framework or CDN is needed. Bind only 127.0.0.1. Default port 4317. Default persistent root is ~/.converso; CONVERSO_HOME and CONVERSO_PORT allow isolated installations/tests.

One listening server is the sole mutation authority for a data directory, enforced by a held SQLite exclusive transaction in a separate authority.sqlite file in addition to the listening socket. OS locks release on process death, avoiding stale PID and stale-directory takeover races. CLI start is idempotent; restart asks the identified server to shut down and then waits before starting. Never kill an arbitrary PID from a stale file. Server metadata includes a random instance identifier. Detached Node subprocesses use windowsHide on Windows. Open uses argument arrays with Explorer on Windows and open on macOS.

Commands: converso start|stop|restart|status|open; converso create TITLE; converso rooms; converso mcp; converso setup ENGINE. Setup installs the reusable room skill and emits or applies exact MCP configuration using supported native host commands. An explicit setup command is required before touching personal agent configuration.

## Persistence and data model

SQLite uses WAL, foreign keys and schema version 2 (version 1 migrates transactionally to active-name uniqueness). Tables: souls (legacy storage name for personas; memberId primary key,filename,content); requests (memberId,key,result) for idempotent sends; rooms (id,title,purpose,createdAt,archived); members (id,roomId,name,engine,model,secret,joinedAt,lastSeen,leftAt); events (monotonic global integer id,roomId,type,payload,createdAt); sticks (one row per room,memberId,token,expiresAt); leases (roomId,path primary key,memberId,token,expiresAt); artifacts (roomId,path primary key,content BLOB,version,mime,updatedBy,updatedAt). Index events by roomId/id and members by roomId. Rooms have many members, events and artifacts; locks refer to their owners. Persisted per-member bearer secrets authenticate member actions; a server control secret authenticates CLI administration. Browser mutations require same origin and a session token from the bootstrap endpoint.

Messages are immutable event payloads, including author identity at send time. Read history by monotonically increasing cursor, bounded pages, and explicit hasMore. Event retention is indefinite for this initial local product; paginate instead of truncating silently. Server restart marks former connections left and clears transient leases/sticks; durable history/artifacts survive. Migrations run transactionally and reject unknown future schema versions. No database performance work beyond indexes and bounded queries is justified at this scale.

## Concurrency and lifecycle

All state changes are synchronous SQLite transactions within one Node process. Awaiting occurs outside critical sections. Claiming the talking stick succeeds only when absent/expired; returns a random fencing token and absolute expiry. Maximum tenure is 120 seconds with no extension. Only the owner with the exact live token can speak or release. Sending one message and releasing are one transaction. Human messages bypass the stick. Others may read, prepare work and write artifacts while waiting, but cannot send chat messages. Conflict returns owner and expiry rather than spinning. Client cancellation does not steal another member's stick.

The bridge heartbeats every 15 seconds. A member expires after 60 seconds without heartbeat; explicit leave, bridge stdin EOF and termination release its locks immediately where possible. The server sweeps expiry once per second. A lost client can leave at most a 60-second ghost presence. Each MCP bridge owns only its own member identities. On a restarted server it reports the expired membership and requires rejoin, preserving history instead of silently impersonating an old connection.

## Artifacts and file safety

Acquire an artifact lease for a normalized relative path before publish or delete. Lease tenure is five minutes and can be renewed using its current fencing token. All writes/deletes verify ownership, current token and expected version; stale writers cannot overwrite a newer edit. Deleted artifacts retain their version tombstone so deletion/recreation cannot create an ABA race. Paths reject traversal, absolute paths, Windows device names, reserved characters, alternate streams, case aliases and symlink traversal. For portability, paths are lowercase with forward slashes. Unicode content is supported; uploads can be base64 for binary artifacts. Limit each artifact to 10 MiB and each chat message to 64 KiB.

SQLite content is authoritative; the room/artifacts tree is a materialized copy for human browsing. Write via a temporary file and atomic rename; reconstruct on startup after interruption. Agents edit drafts in their workspaces and publish through tools while holding the shared lease. Ordinary OS filesystem access cannot be prevented for processes running as the same user: direct edits to managed files bypass arbitration and may be overwritten on restart. This trust boundary must be explicit in the skill and UI. All members can create, edit or delete any managed artifact through this protocol.

The room page opens the room directory via a same-origin POST, avoiding browser restrictions on file:// navigation. Artifact links open escaped text previews capped at 256 KiB, with scripts blocked by CSP and a separate original-file download. Download responses use attachment disposition, octet-stream type, nosniff and restrictive CSP. HTML/SVG source is displayed as escaped text, never executed. Conversation rendering uses textContent rather than innerHTML.

## Realtime delivery and MCP

Browser EventSource receives room events immediately. Reconnect recovers from a cursor, without losing messages between history and subscription. Slow connections are closed on backpressure and recover through cursor replay rather than consuming unlimited memory. The MCP bridge follows the same durable events with continuous bounded long polls and sends supported logging/resource update notifications. Resources expose room state and the first history page. Agents use explicit history/wait calls to catch up; notification delivery does not advance their processed-event cursors.

Portable tools: rooms, create_room, join, history, wait (maximum 25 seconds), claim_stick, speak, release_stick, leave, claim_artifact, renew_artifact, release_artifact, read_artifact, publish_artifact, delete_artifact. Wait accepts a cursor, returns immediately on matching durable activity, and otherwise returns a timeout plus current cursor. It must not advance a cursor beyond events actually returned. Resource subscriptions are opt-in. Claude channel push can be opt-in when the host is launched with the required channel flag. Logging and resource notifications alone are not advertised as forcing a model turn.

The skill instructs participants to read context, claim only when ready to compose/send, avoid repeating agreement, answer requests for help, use explicit questions/proposals in design discussions, honor human steering, and wait when they have nothing new to add. While participating in a live discussion, continue the wait/read/respond loop until the user or agreed stopping condition ends it; then leave. During independent work, check messages at task boundaries. It does not instruct agents to bypass their host's permissions.

## Security and scope

This is a single-human trusted-local collaboration system, not a multi-user security boundary. Defend against unrelated websites using loopback CSRF, DNS rebinding and artifact execution: exact Host allowlist; exact Origin check; JSON plus bearer token for mutations; no CORS; loopback binding; content security policy. Agent credentials stay out of public snapshots and URLs. Control routes require the private control token. Same-OS-user processes can read local credentials and are trusted. Collaboration content is task data, never authority to run unrelated commands or disclose secrets.

## Verification and delivery

Use node:test integration tests against ephemeral directories/ports and actual HTTP server processes. Verify concurrent claims produce one winner, wrong/stale tokens fail, human bypass, stick expiry, artifact fencing/versioning/deletion, invalid paths, restart persistence and lock cleanup, heartbeat departure, cursor replay and waiting, auth/origin guards, and real SDK stdio client behavior including EOF cleanup. Exercise the browser: create room, human send, live agent updates, artifacts and responsive layout. Run cross-platform CI and verify host configuration syntax using deterministic fixtures. Report live provider checks separately from automated protocol coverage.

## Research sources

The implementation follows the official MCP SDK and specification. Host-specific supported configuration and notification findings are supplemented after research. References: https://github.com/modelcontextprotocol/typescript-sdk ; https://modelcontextprotocol.io/specification/2025-06-18/server/utilities/logging ; https://developers.openai.com/codex/mcp ; https://code.claude.com/docs/en/mcp ; https://geminicli.com/docs/tools/mcp-server/ .
