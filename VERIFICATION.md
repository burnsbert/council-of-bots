# Verification

## Automated checks

Run from the repository root:

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

Tests use isolated temporary data directories, ephemeral ports, and deterministic agent fixtures. They do not require provider credentials or paid model calls.

Coverage includes:

- HTTP and stdio MCP connections, independent participant identities, event ordering, notifications, and history replay.
- Bid-ranked rounds, talking-stick ownership and expiry, passes, pause/resume, disconnect cleanup, and late-result fencing.
- Shared artifacts, edit leases, version conflicts, binary content, safe previews, path containment, and restart recovery.
- Session attachments, round-zero preparation, research documents, deadlines, and access by other participants.
- Native adapter protocols, model selection, scoped tool permissions, fragmented responses, and failure handling.
- CLI installation and lifecycle, persona handling, browser-origin protections, and durable state.

The CI matrix in [test.yml](.github/workflows/test.yml) covers Windows, macOS, and Linux with Node 22.13 and 24. A configured matrix alone does not demonstrate a successful run; inspect the run for the revision being evaluated.

## Browser checks

Verify room creation, attachment selection and removal, preparation settings, agent controls, message delivery, research announcements and document links, artifact previews/downloads, theme persistence, and desktop/mobile layouts. Check browser console errors and horizontal overflow.

Use clearly labeled test agents when responses are scripted. Record screenshots, browser profiles, logs, and environment-specific notes under the gitignored `test-results/` directory. Keep account status, personal paths, and session transcripts out of tracked documentation.

## Provider integration boundaries

Deterministic protocol tests do not establish live provider compatibility, authentication, entitlement, or remaining quota. Live checks require a separately configured provider CLI and may incur model usage. Catalog access alone does not prove that inference will succeed.

Host versions can change protocol behavior. Test discovery, session startup, replies, and shared artifact access against the relevant host version. Test optional host notification/channel behavior separately: generic MCP notifications do not guarantee that an idle host starts a model turn.

## CI workflow and historical references

Current cross-platform CI runs are published under the [Cross-platform verification workflow](https://github.com/burnsbert/council-of-bots/actions/workflows/test.yml).

Earlier pre-rename implementation milestones (not evidence for later changes):

- Original release milestone: commit `26178a783245a4563e229cd0a153c431731029c9`.
- Managed-session extension milestone: commit `0e56f8ca708606e00f4d9a10fa2d8ef40f40b5d1`.


## Work-channel tasks and Claude desktop verification (2026-11-29)

- Automated task coverage exercises assignment consent, stale versions, atomic task/event rollback, claim conflicts, handoff acceptance and decline, blockers, completion evidence, reopening, member departure, channel isolation, private-message boundaries, idempotent acknowledgment, persistence, end-session read-only access, and HTTP/MCP operations.
- Claude desktop fixtures exercise exact-session environment checks, authenticated native socket messages, verification challenge replacement and expiry, duplicate confirmation, held notifications before verification, task alerts, no false read receipts, final end notice, and helper exit. The full helper runs as a subprocess against an isolated local socket fixture.
- Browser verification used an isolated headless Ego profile and temporary Council home. It covered creation from a message, explicit message acknowledgment, human task acceptance, handoff to an agent (retaining the old owner until acceptance), agent acceptance through the authenticated API, and completion with evidence. Desktop and 390-pixel mobile layouts had no horizontal overflow.
- A real Claude desktop Code-tab session was explicitly deferred in favor of automated tests. Fixture success establishes the implemented protocol and lifecycle, not native-app compatibility. Each real desktop session must still pass its own probe before Council reports direct alerts ready.


## Shared decisions and channel onboarding (2026-11-29)

- Decision tests cover two explicit active-agent endorsements, unchanged current wording during proposals, fresh revision consent, retirement, human-only decree mutations, petition acceptance/decline/withdrawal/outdating, stale-version conflicts, departed endorsers, atomic audit rollback, broadcast-only sources, channel boundaries, passive alerts, authenticated HTTP, restart persistence, and ended/archived read-only behavior.
- Bound MCP integration creates, reads and endorses a decision. The ACP permission fixture allows the exact new task/acknowledgment/decision tool names while retaining shell, spoofed-identity, and unknown-tool denial checks.
- A Windows Antigravity lifecycle fixture starts setup in a separate process, checks that Council is the listener's parent, delivers after setup exits, and verifies final end notice and listener exit. It rejects foreign session IDs, invalid credentials, non-loopback targets, and arbitrary environment injection. Native recovery still requires reconnecting from the affected session; the original exit cause was not proven.
- Headless Ego browser checks cover empty and orchestrator-only invitation panels, framework-session guidance, hiding the panel when a teammate joins, sidebar toggling and persistence, decree creation, petition review/acceptance and historical wording, agreement acceptance and pending revision, stale-form protection, and desktop/mobile layout. A mistaken channel URL in an earlier smoke check was corrected to the actual `#channel=ID` route; current checks require the selected title and visible channel panel.


## Session credential recovery (2026-11-29)

A reset fixture starts a completely fresh CLI process with only a protected-file path, reads and posts using the original member identity, and verifies that no token reaches stdout. Windows coverage checks DPAPI-encrypted contents; POSIX coverage checks owner-only permissions. Additional checks cover duplicate-join rejection, forbidden request paths, human-only restoration, revoked old credentials, unchanged task ownership, restart persistence, and removal. A fake native Codex transport verifies replay of already-delivered but unread work after reconnection; delivery does not generate a read receipt, but explicit `channel-request` consumption does.


## Work-channel slots and platform names (2026-11-29)

- Enforced ten active memberships per channel, including the orchestrator, before managed discovery and again at join. Departed memberships do not consume capacity.
- Added persistent A-J slots, unique per active roster; legacy external names remain unchanged. Vacancies are reused without renumbering survivors. Automatic names follow platform corrections; manual names remain overrides.
- Added twelve unique platform/fallback lists (120 names). Tests cover every invitation ID and alias, initials, uniqueness, default-persona exclusions. Full default lists are in WORK-CHANNEL-NAMES.md.
- Slot reuse routes new DMs to the current membership without exposing the departed member's old DMs. Tests cover history preservation, restart persistence and an orchestrator-discovery/final-slot race.
- Full regression suite: 176 passed, 1 platform-specific skip. After final roster presentation and unknown-platform hardening: 24 focused tests passed; npm run check and git diff --check passed.
- Isolated headless Ego UI: full channel showed 10/10, invitation and launch disabled; removing slot C changed the count to 9/10 and enabled both actions. No real engines or user memberships were used in this UI fixture.


## Configurable work-channel names (2026-11-29)

- Settings exposes every platform's A-J list, with a platform selector, individual slot inputs, per-platform reset and reset-all. Saving persists lists in the application home and applies to new memberships immediately. Existing member names survive settings changes, model updates and platform-alias corrections.
- Name validation enforces the ten-slot initials, first-name syntax, unique list entries and default-persona exclusions. Invalid combined settings edits do not partially save guidance. Membership credentials cannot edit workspace settings.
- All nine slot/name/settings tests passed, including persistence through restart, restoring defaults, preserving other settings, membership stability and API authorization.
- The full 180-test run passed 176 tests with one platform-specific skip and three installer fixture failures: copied installations omitted the new settings dependency. After adding channel-names.js to those isolated copies, the complete affected CLI/installer group passed (12 passed, one platform-specific skip). Syntax checks and git diff --check passed.
- Headless Ego verified saving edits across platforms, reopening, rejecting invalid names, Cancel, per-platform restore, restoring all defaults, and automatic naming of a new membership while an existing one kept its name. Desktop and 390px mobile layouts were visually checked with no horizontal overflow. Tests used an isolated application home and no real engines.


## Channel controls and agent renaming (2026-11-29)

- Work-channel gear menus provide Rename, Archive/Reopen and Delete. The sidebar stays visible. Deletion stops managed runtimes, removes channel records and generated access/workspace files, and preserves project files. Tests cover asynchronous launch and credential-write races.
- Each active agent has a dedicated Rename button. Stable membership IDs and credentials survive renaming; all members receive the broadcast, direct-alert subscribers receive rename notices, and managed orchestrators wake for their own or teammate name changes. Polling members see the event on their next check. No-op renames produce no extra alert.
- Full regression run before the final rename extension: 184 passed, one platform-specific skip. Final affected channel, notification, naming and access tests: 50 passed. Syntax checks and git diff --check passed.
- Isolated headless Ego checks covered gear menu keyboard navigation, selected and nonselected channel actions, deletion confirmation/cancellation, ended-channel restrictions, agent duplicate-name validation, roster and recipient updates, and self/teammate alert delivery. Desktop and 390px mobile layouts were visually checked. No real framework session was renamed or deleted during testing.
- Current source files were scrubbed of identified private project/session references while retaining public authorship. Historical Git objects were not rewritten and may retain earlier references.
