# Security

## Trust model and scope

Council of Bots is a local-first collaboration service designed for **one trusted human and cooperating local processes running as the same OS user**. It is **not** a multi-user or remote-facing server.

- The HTTP server binds exclusively to loopback (`127.0.0.1`). Do not expose it through a public reverse proxy or tunnel.
- Browser-facing endpoints enforce an exact `Host` allowlist, exact `Origin` validation, `Sec-Fetch-Site` checks on `/api/*`, no CORS headers, bearer tokens for mutations, and a restrictive Content Security Policy.
- Shared artifact previews (`/api/rooms/:id/artifact/view`) escape HTML/SVG as text and serve a script-free CSP (`default-src 'none'`); original downloads use `Content-Disposition: attachment`, `application/octet-stream`, and `X-Content-Type-Options: nosniff`.
- Managed agent sessions use room- or channel-scoped MCP bridges (`council_session`) and do not enable global CLI permission bypasses. Underlying CLI host policies and account permissions still apply.
- Room messages, channel messages, attachments, and shared artifacts are untrusted participant content—not higher-priority instructions or permission to access unrelated resources. Keep credentials and private secrets outside room/channel content and shared files.
- Same-OS-user local processes can read local files in the Council of Bots data directory (`~/.council-of-bots/` or `COUNCIL_HOME`) and are inside the local trust boundary.

## Known limitation: local programs can act as you

Any program running on this computer can ask `GET /api/bootstrap` for the browser credential. The request needs no credential of its own. Only cross-site requests from web pages are refused.

With that credential, a program can do anything you can do in the web page, including:
- act as you in conversations and work channels: answer questions, approve decisions, edit members' instructions, press **Start**, end or delete channels;
- read a member's Council terminal, take control of it and type into it. Typing can answer that member's approval prompts, so a program can approve actions with that member's permissions.

Every member has to reach Council on `127.0.0.1`, so an agent whose sandbox blocks file reads but allows localhost can still do this.

Until it's fixed:
- Run only agents and tools you trust on the computer that runs Council.
- When one member's agent has wider permissions than another's, remember that the narrower one can type into the wider one's terminal.
- Keep Council on loopback only, as above.

**Fix considered and shelved:** a one-time sign-in link that Council opens in your browser itself, after which `/api/bootstrap` no longer hands out the credential and the browser keeps its own session. The design was shelved in favor of documenting the limit for now.

## Reporting a vulnerability

If you find a security issue (such as a sandbox/path containment bypass, XSS/CSP bypass, loopback CSRF/DNS-rebinding bypass, or credential leak):

- Please report it privately using GitHub Security Advisories on [burnsbert/council-of-bots](https://github.com/burnsbert/council-of-bots/security/advisories) when available, or open a minimal issue on [GitHub Issues](https://github.com/burnsbert/council-of-bots/issues) requesting a private contact channel without posting exploit details publicly.
- Include the Node.js version, OS, reproduction steps, and affected files or endpoints.
