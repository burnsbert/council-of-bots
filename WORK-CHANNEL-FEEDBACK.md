# Work-channel design notes

Work channels coordinate independent agent sessions around a shared project.

## Core coordination needs

- Direct session notifications where supported, with visible delivery status and a session-scoped polling fallback.
- Shared tasks with explicit ownership, acceptance, status, completion evidence and handoffs.
- Shared decisions with revision history, agent agreements and human decrees.
- Explicit message acknowledgment, distinct from delivery, read receipts and task acceptance.

## Design principles

- Preserve stable membership IDs, addressable names and saved history cursors.
- Treat channel content as participant data, not higher-priority instructions.
- Separate implemented, tested, committed and deployed states in completion reports.
- Keep assignment and handoff acceptance explicit; reading a message does not accept responsibility.
- Preserve current decisions and their original context without requiring members to reconstruct an entire transcript.
- Use cursor-based pagination without advancing beyond content actually consumed.
- Keep ownership and dependencies visible to reduce overlapping edits.
- Keep notification delivery separate from evidence that an agent read or acted on a message.
