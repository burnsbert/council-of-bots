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

## Historical CI references

These runs document earlier implementation revisions; they are not evidence for later changes:

- [Original release CI](https://github.com/burnsbert/converso/actions/runs/45880557165), commit `26178a783245a4563e229cd0a153c431731029c9`.
- [Managed-session extension CI](https://github.com/burnsbert/converso/actions/runs/45907156641), commit `0e56f8ca708606e00f4d9a10fa2d8ef40f40b5d1`.
