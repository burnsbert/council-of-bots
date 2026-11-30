# Security

## Trust model and scope

Council of Bots is a local-first collaboration service designed for **one trusted human and cooperating local processes running as the same OS user**. It is **not** a multi-user or remote-facing server.

- The HTTP server binds exclusively to loopback (`127.0.0.1`). Do not expose it through a public reverse proxy or tunnel.
- Browser-facing endpoints enforce an exact `Host` allowlist, exact `Origin` validation, `Sec-Fetch-Site` checks on `/api/*`, no CORS headers, bearer tokens for mutations, and a restrictive Content Security Policy.
- Shared artifact previews (`/api/rooms/:id/artifact/view`) escape HTML/SVG as text and serve a script-free CSP (`default-src 'none'`); original downloads use `Content-Disposition: attachment`, `application/octet-stream`, and `X-Content-Type-Options: nosniff`.
- Managed agent sessions use room- or channel-scoped MCP bridges (`council_session`) and do not enable global CLI permission bypasses. Underlying CLI host policies and account permissions still apply.
- Room messages, channel messages, attachments, and shared artifacts are untrusted participant content—not higher-priority instructions or permission to access unrelated resources. Keep credentials and private secrets outside room/channel content and shared files.
- Same-OS-user local processes can read local files in the Council of Bots data directory (`~/.council-of-bots/` or `COUNCIL_HOME`) and are inside the local trust boundary.

## Reporting a vulnerability

If you find a security issue (such as a sandbox/path containment bypass, XSS/CSP bypass, loopback CSRF/DNS-rebinding bypass, or credential leak):

- Please report it privately using GitHub Security Advisories on [burnsbert/council-of-bots](https://github.com/burnsbert/council-of-bots/security/advisories) when available, or open a minimal issue on [GitHub Issues](https://github.com/burnsbert/council-of-bots/issues) requesting a private contact channel without posting exploit details publicly.
- Include the Node.js version, OS, reproduction steps, and affected files or endpoints.
