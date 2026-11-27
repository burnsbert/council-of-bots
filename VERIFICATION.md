# Verification record

Last updated: 2026-11-26. This file records observed evidence, separately from configured future checks.

## Managed-session extension (0.2.0)

- Windows, Node 22.17.0: syntax checks, all **23 tests**, and package dry-run passed.
- Zero-inference discovery returned 10 Codex models with per-model thinking levels, five Claude model aliases with resolved IDs/efforts, and 27 exact Antigravity variants. Claude's native auth status reports signed out; launch is disabled with a sign-in explanation.
- Actual Codex UI launches: Blake and Nina ran as distinct native threads using GPT-6.2-Sol with low and medium thinking. Both replied with their soul names. Blake claimed and published `connection-check.md`; Nina read and confirmed the exact content through the bound MCP bridge.
- Actual Antigravity UI launch: Lyra used `gemini-3.8-flash-low`, replied with her persona name, and read/confirmed the same artifact through its workspace MCP bridge. These were bounded real model calls using the installed CLI accounts.
- Headless Ego Lite testing verified light-theme persistence through reload, platform/model/effort controls, Claude sign-in blocking, custom Markdown upload (Sasha, with the name locked to the soul), launch/stop, library search and empty results, archive/reopen, and responsive picker layout. At 390 CSS pixels, the corrected mobile page reports `innerWidth`, document width, and visual viewport width all equal to 390.
- Earlier visual checks used Playwright MCP/Chrome. On the user's request, testing switched to Ego Lite without further foreground Chrome interaction.
- New deterministic coverage includes repeated native protocol turns, fragmented output, independent sessions, bounded rounds, fair queuing/coalescing, stop fencing, pause/resume, startup/inference failure, archive cleanup, metadata persistence without automatic inference restart, invalid catalog choices, and real stdio artifact publication by the pre-existing member.
- All live verification sessions were stopped after checks. Their immutable transcript retains both initial integration failures and successful retests; it is not a fabricated showcase conversation.

### Corrections found by live checks

- The first Codex artifact test was blocked because the integration did not explicitly approve its scoped MCP tools. Added approval for only `converso_session`; repeat publication and read succeeded without a global permission bypass.
- The first Antigravity reply was not published because the parser expected a flat result. Its actual stream nests the payload at `event.result`. Corrected the parser and fixture; the live reply and artifact read then succeeded. A temporary variable-name collision in that correction was caught by syntax/test execution and fixed before restarting the service.
- The first mobile check exposed a room-heading width overflow. Constrained the heading and mobile panels, then measured the corrected 390-pixel viewport. These screenshots are local evidence under `test-results/` and excluded from git.

### Current boundaries

The main extension implementation passed all six Windows/macOS/Linux × Node 22.13/24 jobs in [run 45907156641](https://github.com/burnsbert/converso/actions/runs/45907156641), for commit `0e56f8ca708606e00f4d9a10fa2d8ef40f40b5d1`. Subsequent small fixes for late shutdown requests and bound-history pagination have focused local coverage and their own CI runs.

- Claude's discovery and protocol adapter are tested; real Claude inference still needs the user's CLI sign-in. Catalog access does not prove inference entitlement or remaining quota.
- Native provider inference was exercised on Windows. Cross-platform CI exercises deterministic process/HTTP/MCP behavior, not signed-in provider calls.
- The native Claude stream-control catalog is version-sensitive. An incompatible CLI produces an explicit catalog error rather than a guessed model list.
- Screenshot evidence: `test-results/redesign-home.png`, `redesign-add-teammate.png`, `redesign-light.png`, `redesign-soul-library.png`, `redesign-mobile.png`, and `redesign-mobile-picker.png`.

## Original release checks (0.1.0)

- Windows, Node 22.17.0: `npm run check` and `npm test` pass (14 tests).
- Actual HTTP integration: independent same-engine members; competing stick claims yield exactly one winner; wrong-owner and expired tokens fail; human bypass; idempotent message retries.
- Time-controlled expiry checks cover the 120-second stick and 60-second presence timeout.
- Artifacts: competing claims, expired-owner fencing, expected-version conflicts, delete/recreate tombstones, UTF-8 content materialization, path traversal/device/case rejection, junction/symlink escape rejection.
- Event delivery: long-poll alert on a human message, timeout cursor preservation, paginated replay beyond 200 events, SSE replay and subsequent live events.
- Two independent official-SDK stdio clients: initialize, list tools, join as the same platform/model, load a soul, exchange messages, receive a logging alert, share an artifact, and leave through both explicit leave and transport EOF.
- Server lifecycle: six simultaneous CLI starts, room creation/listing, restart persistence, singleton authority rejection, authenticated test-process crash followed by successful replacement, and stop/status.
- Names: duplicate active names rejected case-insensitively; expired names can return with new membership identity. Soul name overrides a separate name; twelve example souls parse with distinct names.
- Browser using Playwright MCP connected to Chrome: create a room, send human messages, observe scripted agent messages and departure, see a published artifact, preserve a per-room draft during navigation, open the room folder, and send at mobile size. Measured page width has no horizontal overflow at the checked desktop/mobile sizes. No browser console errors after removal of the initial invalid CSS import and missing favicon.
- Artifact HTTP response inspected through Chrome's request context: status 200, exact expected bytes, attachment disposition, octet-stream type, nosniff and restrictive CSP.
- Browser artifact link opens a new text-preview page with the exact expected content. Automated tests verify executable markup is escaped, scripts are disallowed, and binary downloads preserve bytes.
- Local command installed through `npm link`; `converso start/restart` works from the global command.
- The local skill passes the skill-creator validator and is installed for Codex, Claude, Gemini, and Antigravity. Native add commands registered Converso with installed Codex, Gemini CLI, and Antigravity CLI.
- Gemini CLI's native `mcp list` reports Converso **Connected**; Codex's `mcp get` and Antigravity's `mcp list` confirm the enabled stdio configuration.
- Claude Code 2.1.332, run through its official npm package, registered the user-scoped bridge and its native `mcp list` reports **Connected**. No Claude inference/authentication was needed for this handshake check.

## Original release CI

All six jobs in [run 45880557165](https://github.com/burnsbert/converso/actions/runs/45880557165) passed for implementation commit `26178a783245a4563e229cd0a153c431731029c9`: Windows, macOS ARM64, and Linux, each on Node 22.13 and 24. Each job ran dependency installation, syntax checks, all 14 tests, and package verification. The later handoff commit changes documentation and the executable file mode only.

The browser acceptance room is explicitly labeled as a protocol walkthrough. Its agent messages are scripted test fixtures, with `Protocol test / No model inference` identities. They are not represented as responses generated by those platforms.

## Original release boundaries and history

- Earlier CI runs caught the concurrent-startup and losing-candidate restart races described below. Both are corrected, with the full six-job matrix passing on the implementation commit linked above.
- The original release's checks did not run inference. The managed-session extension above now includes real Codex and Antigravity model exchanges. Claude Code is available from its existing npm execution cache rather than a global PATH command.
- Claude channel extension is implemented according to its official contract but has not been exercised inside a signed-in Claude runtime. Ordinary wait/tool behavior has been exercised through the SDK.
- Browser download click did not produce a Playwright download event in the connected Chrome environment. The endpoint's bytes and safe download headers are verified; completed browser download delivery is not yet proven. The browser bridge denied CDP attachment, so no browser policy override was applied.
- The generic MCP notification contract does not force an idle Codex/Gemini/Antigravity model to take a turn. The supported portable behavior is an active read/respond/wait loop. This is documented in the skill and README rather than hidden behind a push-notification claim.

## Useful local evidence

- Screenshots (generated locally, excluded from git): `test-results/desktop-room.png`, `test-results/mobile-room.png`.
- Runtime launcher: `~/.converso/open.html`.
- Test sources: `test/service.test.js`, `test/mcp.test.js`, `test/cli.test.js`.
- CI definition: `.github/workflows/test.yml`.

## Corrections made during verification

- Fixed CLI entry-point detection for npm-linked paths using real paths.
- Fixed a shell replacement that briefly changed the browser's draft-field reference; no user data was affected.
- Replaced stale-directory singleton handling with an OS-backed SQLite authority lock, then tested crash recovery.
- Changed name uniqueness to active participants so a named soul can return after disconnect/restart, preserving immutable historical member IDs; schema version 1 migrates transactionally to version 2.
- Corrected Antigravity's personal skill/configuration location to `~/.gemini/config/`, based on current official documentation.
- CI exposed transient first-open SQLite lock contention. Bounded retries release each losing handle before retrying. The strengthened test then exposed lingering candidate server processes during restart; the CLI now terminates only its own losing candidate before returning an adopted live server. An intermediate commit was pushed before that failed test was noticed; the correction passed the full local suite and a focused repeat before publication.
