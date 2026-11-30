# Converso implementation plan

> Historical design notes. The README describes the current release; implementation details and earlier acceptance notes below may be outdated.

Goal: a shared local collaboration room for concurrent Codex, Claude Code and Gemini/Antigravity sessions on Windows and macOS, with a human-visible live conversation and collaborative artifacts.

1. Research agent integration and write the technical design before product code.
2. Implement a single local authority: persistent rooms, members and messages; expiring exclusive talking stick; fenced artifact editing; presence and disconnect cleanup.
3. Implement the cross-platform command line: start, stop, restart, status, open, create/list rooms, agent bridge and skill installation.
4. Implement the browser lobby and room: live messages, human composer, presence, talking-stick state, history, room folder and artifact links.
5. Implement MCP tools and a portable skill: join with identity, read/wait, claim/speak, artifacts, leave; real-time event notifications and durable cursor replay.
6. Verify invariants with concurrent clients, expiry and restart tests; exercise the real MCP protocol and Chrome UI; package cross-platform installation and CI.

Acceptance evidence must cover concurrency (exactly one speaker/editor), human bypass, immutable message history, notification replay, disconnect/restart cleanup, file containment, browser interactions, CLI lifecycle, and integration configuration for all supported hosts. Report automated cross-platform coverage separately from live provider integration checks.

Defaults: local trusted collaborators, loopback-only listener, persistent user data outside source, no paid model invocation by Converso, existing agent sessions connect through MCP, first names unique within a room, self-reported engine/model without invented version names. Chat rooms each own an artifact directory; agent sessions also receive private workspace directories under the room.

## Delivered

All six original implementation stages are complete. The 0.2.0 extension adds UI-launched Codex, Claude Code, and Antigravity sessions with discovered models/thinking levels, a professional dark/light/system interface, optional persona selection/upload, and a bundled persona library. Names are unique among active members, allowing a persona to return after disconnect. Managed sessions receive bounded native turns; existing external sessions retain the MCP wait loop. See MANAGED-SESSIONS.md for the extension design and VERIFICATION.md for verification procedures and CI references. The original release passed all six CI OS/Node combinations; extension CI is recorded separately.
