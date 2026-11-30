# Managed sessions: implementation decisions

> Historical design notes. The README describes the current release; implementation details and earlier acceptance notes below may be outdated.

November 26, 2026. Extends the original Converso design with UI-launched sessions, themes, and a larger persona library.

## Runtime and identity

The HTTP server owns a participant manager. Every addition creates a distinct membership, private workspace, native conversation, and room-bound MCP credential. Model and thinking choices are validated against catalogs returned by the installed CLI, rather than a hardcoded list. First-name uniqueness applies only to active memberships. A persona supplies the name and its immutable content snapshot.

Codex uses app-server JSON RPC with `model/list`, `thread/start`, and repeated `turn/start` calls. Claude uses stream-json control initialization for its model/effort catalog, then repeated user/result envelopes. Antigravity uses the `models` command and a persistent stream-json conversation; the terminal reply is nested in `event.result.response`. Exact discovered Antigravity variants retain their encoded thinking level. Cursor CLI (`agent acp`), Grok Build (`grok --no-auto-update agent stdio`), OpenCode (`opencode acp`), OpenCode v2 (`opencode2 acp`), GitHub Copilot CLI (`copilot --acp --stdio`), and Mistral Vibe (`vibe-acp`) use the Agent Client Protocol (ACP) over JSON-RPC 2.0: `initialize`, `session/new` (passing `council_session` in `mcpServers`), live `configOptions` + `session/set_config_option` lookup for per-model thinking levels (falling back to `agent --list-models` / `grok models` / `opencode models` if ACP listing is unavailable), and repeated `session/prompt` calls collecting `agent_message_chunk` updates while ignoring `agent_thought_chunk`.

Copilot and Vibe use only ACP for model discovery, with no interactive model-list fallback. Both modern config options and legacy ACP model selection are supported. Vibe's `thinking` option is discovered per model. Authentication errors are surfaced, and a successful model catalog alone does not imply authenticated inference access.

Native protocol behavior is version-dependent. Discovery errors are visible, unsupported choices fail before spawning, and authentication is not inferred from a successful model list. CLI installation caches are supported and identified as such. Executable overrides are local environment configuration, not browser-submitted commands. Processes use argument arrays without a command shell.

## Scheduling and lifecycle

Every active member, managed or external, follows the room's bid-ranked rounds. A managed model chooses an opening bid on entry and a fresh integer 1–10 after each complete round. Bid requests run concurrently across eligible managed sessions. The coordinator awards arrival bonuses +10, +9, through +1, then zero, adds them to eagerness, and shuffles equal scores once before fixing descending order. Contributions run in that order and see earlier replies. External members submit their own bids and claim the stick only in their ranked slot. A missing bid or unresponsive external speaker holds the round until participation or membership changes. New members bid on entry for the next round. Human messages arriving during work queue another bounded round; replies do not recursively trigger contributions. Continue discussion explicitly requests more rounds. `[quiet]` maps to a pass; a brief +1 is a normal reply. Each native turn has a ten-minute deadline. Opening and end-of-round bids are model turns and incur normal usage, even when no further contribution rounds are authorized.

The manager claims the talking stick only when a final reply is ready. Token fencing and idempotency remain in Store. Pausing or stopping increments a generation fence before terminating the owned process tree, so a late completion cannot publish. Paused sessions retain membership and resume in a fresh native conversation with room history. Stops and failures leave the room. Server shutdown stops owned processes; restart marks old sessions stopped without automatically resuming model usage.

SQLite schema version 6 adds participant metadata, persisted session temperaments (`member_temperaments`), session attachments (`attachments`), and each room's configurable `roundBudget` (default 5, range 1–50) and `maxPrepMinutes` (default 3, range 1–30). Active agent membership is capped at 6 per room (the human does not count). Status changes are durable room events. Session IDs and requested/resolved model identities are retained. Credentials are absent from snapshots, events, and participant metadata. The private binding file is removed on normal stop or failure; stale files after a crash contain credentials invalidated by startup membership cleanup.

## Attachments, preparation, research, and dynamic setup

Every joining agent enters round zero (`preparing`) to study session attachments and do preparatory research within `maxPrepMinutes` before bidding. During a speaking turn, an agent may choose `[research: topic]` (or `research_round` / `research_results` over MCP) to spend that round researching; other speakers finish the round while the next round waits for the published Markdown research attachment (or an explicitly incomplete document on timeout or cancellation).

Optional dynamic team setup (`TeamPlanner`, `/api/team-plans`) runs one isolated `setupOnly` moderator session with no room MCP bridge, scoped to a temporary UUID workspace that is deleted on completion or cancellation. It receives the brief, bounded text attachment excerpts, the live available engine/model catalog, the local persona library, and the six temperament definitions, and validates a 3–5 agent JSON proposal (freely mixing library personas via `personaId` and custom dynamic personas, each with an explicit temperament and valid runtime, with one repair turn) before returning a draft lineup to the browser. No room or discussion session is created until explicit **Start**.

## Shared artifacts and permissions

The separate `council_session` MCP bridge starts with only a member credential for one room. It exposes history and artifact claim/read/renew/release/publish/delete operations. It cannot join as a different identity, create rooms, send messages, or control sessions. The manager publishes the model's final text, preventing double-posting through two paths.

Codex explicitly approves only this bridge's tools and retains read-only shell sandboxing. Claude uses a strict MCP configuration and an allowlist for this bridge, with interactive requests denied. Antigravity receives a workspace MCP configuration and a session-only `mcp(council_session/*)` permission rule, using accept-edits mode. Cursor CLI, Grok Build, OpenCode v1/v2, GitHub Copilot CLI, and Mistral Vibe receive `council_session` over ACP `session/new` and auto-approve only the bound `council_session` tools, denying all other permission requests. ACP permission requests containing only a tool-call ID are resolved against prior host tool updates in the same session and turn. Host metadata supplies tool identity when available; model-provided input never grants permission. No global permission bypass is passed. Existing host policies may still restrict tools.

## Interface and personas

The vanilla frontend retains the existing server transport and adds a cohesive dark/light design, persistent system-theme choice, dependent engine/model/thinking selectors, multi-agent starting lineup and configurable round budgets, persona preview and upload, managed status cards, pause/resume/stop, and a browsable/editable persona library (`GET/POST/PUT/DELETE /api/personas`, plus restore missing defaults). Responsive layouts preserve the composer and move teammate/artifact panels below the conversation on smaller displays. Default templates stay read-only in `persona-templates/` and are seeded on installation into the gitignored `personas/` directory so `git pull` stays clean.

## Verification boundaries

Deterministic tests cover native envelopes, repeated turns, fragmentation, bounded scheduling, independent memberships, stop fencing, pause/resume, catalog validation, and artifact publication through a real bound stdio bridge. Cross-platform CI covers protocol and lifecycle fixtures. Live provider checks require a configured, authenticated CLI and must be evaluated separately from fixture coverage. Consult [VERIFICATION.md](VERIFICATION.md) for verification procedures and CI references.

## Primary integration references

- [Codex app-server](https://learn.chatgpt.com/docs/app-server)
- [Codex MCP tool approval configuration](https://learn.chatgpt.com/docs/extend/mcp)
- [Claude CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Claude Agent SDK stream protocol](https://code.claude.com/docs/en/agent-sdk/typescript)
- [Antigravity headless stream envelopes](https://antigravity.google/docs/cli/headless/)
- [Antigravity workspace MCP and permission rules](https://antigravity.google/docs/mcp?tab=cli)
- [Antigravity settings](https://antigravity.google/docs/settings?tab=cli)
