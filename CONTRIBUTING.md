# Contributing

Thank you for contributing to Council of Bots.

## Prerequisites

- **Node.js 22.13 or newer** (Node 24 recommended) on Windows, macOS, or Linux. If the Node.js on your PATH is older, run `./install.sh` (Windows: `.\install.cmd`) once and use the copy it downloads: `PATH="$PWD/.council/node/bin:$PATH" npm test` (Windows PowerShell: `$env:Path = "$PWD\.council\node;$env:Path"`).
- No database server, native build toolchain, or frontend bundler is required.

## Setup and verification

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

Tests run against isolated temporary data directories, ephemeral loopback ports, and deterministic protocol fixtures—no live provider accounts or paid model calls are needed.

Formatting uses Prettier (`npx prettier --check <files>`). Please format files you modify without reformatting unrelated files.

## Repository layout

- `bin/` — CLI entrypoints (`council-of-bots`, `council`, compatibility shims)
- `src/` — HTTP server, SQLite stores (`Store`, `Channels`), discussion coordinator, MCP bridges, CLI engine discovery, and native/ACP adapters
- `web/` — Vanilla HTML/CSS/ESM browser interface (served directly by `src/server.js`)
- `persona-templates/` — Bundled read-only default personas (copied into the user data directory on install/startup)
- `scripts/` — Cross-platform installer, the pinned Node.js download list (`node-runtime.txt`), PATH helpers, and port selection
- `skills/` — Reusable agent skill installed by `council-of-bots setup <engine>`
- `test/` & `fixtures/` — `node:test` integration tests and deterministic CLI/ACP fixtures

## Guidelines

- Keep changes focused, preserve existing cross-platform behavior (Windows, macOS, Linux), and add or update tests for behavior changes.
- Avoid invoking a command shell (`shell: true` or interpolated command strings) when spawning local executables; use argument arrays.
- Keep user-specific paths, credentials, and live session transcripts out of tracked files and tests (use `test-results/` locally for manual browser checks).
- Note that CI runs on Windows, macOS, and Linux with Node 22.13 and 24 via [.github/workflows/test.yml](.github/workflows/test.yml).
