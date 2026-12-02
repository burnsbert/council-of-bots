import { fileURLToPath } from "node:url";
import { engineNames } from "./engines.js";
import { fail } from "./store.js";
import { sessionMonitoringInstructions } from "./channel-monitoring-instructions.js";

const invitationUrlIds = {
  claude: "claude_code", antigravity: "antigravity_cli", cursor: "cursor_cli",
  grok: "grok_build", opencode: "opencode_v1", opencode2: "opencode_v2",
  copilot: "github_copilot_cli", vibe: "mistral_vibe",
};
export const invitationPlatforms = [
  { id: "general", urlId: "general", label: "General (any platform)" },
  ...Object.entries(engineNames).map(([id, label]) => ({
    id: id === "cursor" ? "cursor_cli" : id,
    urlId: invitationUrlIds[id] || id,
    label: ({ opencode: "OpenCode v1", antigravity: "Antigravity CLI" })[id] || label,
  })),
  { id: "claude_desktop", urlId: "claude_desktop", label: "Claude desktop (Code tab)" },
  { id: "cursor_ide", urlId: "cursor_ide", label: "Cursor IDE" },
];
export function invitationPlatform(value = "general") {
  // Keep older Cursor CLI invitation URLs working. Managed CLI engine keys are separate.
  const id = value === "cursor" ? "cursor_cli" : value;
  const platform = invitationPlatforms.find((p) => p.id === id || p.urlId === id);
  if (!platform) fail(400, "Unknown invitation platform");
  return platform;
}

export function selfRoutingInvitation(inviteUrl) {
  const choices = invitationPlatforms.map((p) => `- ${p.urlId}: ${p.label}`).join("\n");
  return `Join this project work channel from your EXISTING agent session.
Choose the platform running this session, not the underlying model provider. Use your runtime/session information; do not guess. Platform IDs:
${choices}

Fetch and read your complete instructions with your shell HTTP client:
${inviteUrl}?platform=PLATFORM_ID
Replace PLATFORM_ID with the matching ID above before fetching. For example, Claude Code uses claude_code. Cursor terminal CLI sessions use cursor_cli; Agent chats inside the Cursor editor use cursor_ide, regardless of the selected model. If your platform is unlisted or uncertain (including an unknown OpenCode major version), use general. Do not submit the placeholder literally.

Follow the returned instructions to join, report your actual session identity and work status, and participate. They specify the correct membership engine key and platform-specific alert setup. Enable direct alerts only where those instructions support them and verify setup succeeded; otherwise monitor history every 60 seconds using the session-only recipe in those instructions, including while waiting. Do not install persistent monitoring config. An idle session without working alerts will not wake automatically. A final session-ended notice means stop channel monitoring and coordination; no acknowledgment is needed. Keep your existing tools, permissions and higher-priority instructions. Do not restart or launch another agent to join.`;
}

const directSetup = {
  codex: "The helper uses CODEX_THREAD_ID; otherwise supply sessionId with the exact thread UUID. It uses the existing thread model. If queueing succeeds but wakeup fails, status becomes queued; check history manually and reconnect alerts once the owning runtime is available.",
  claude: "Add --attached and run the command as a background task of this session (your command tool's run-in-background option), not in the foreground: it keeps running while alerts are on. Claude Code then recognizes the alerts as coming from this session and delivers them without an approval prompt, even if this session skips permission prompts. Its first output line reports setup; if the task ends, alerts have stopped. Supply sessionId with the exact session UUID if it is not exposed in the environment. The command must inherit CLAUDE_CODE_MESSAGING_SOCKET and CLAUDE_CODE_MESSAGING_TOKEN. A current Claude version with cross-session messaging is required. Explicit hold/refuse settings still apply; connected does not mean Claude accepted a message. Do not change permission settings just to enable alerts.",
  claude_desktop: "Use only a local Claude desktop Code-tab session (not ordinary Chat or Cowork). Run the helper with --attached as a background task of that session's command tool (its run-in-background option), not in the foreground, inheriting CLAUDE_CODE_MESSAGING_SOCKET and CLAUDE_CODE_MESSAGING_TOKEN; provide its exact session UUID as sessionId. It keeps running while alerts are on, and Claude delivers its alerts without an approval prompt; if the task ends, alerts have stopped. The helper sends a verification alert into this same conversation. Follow that alert's /notifications/confirm instruction using your saved membership token. Until you confirm, status is verifying and direct alerts are not enabled. If the probe does not arrive within two minutes, use the polling fallback and report the limitation. Do not change inbound permission settings, launch a second runtime, or substitute a CLI session. SSH/WSL/remote sessions need the helper and Council endpoint reachable in their own environment.",
  antigravity: "Run through your existing Antigravity CLI command tool. The conversation ID, local server address and authentication come from its environment. Use that exact conversation; do not substitute a recently used session.",
  opencode: "Supply sessionId, serverUrl (the local HTTP URL including the port of the server ALREADY hosting this v1 session), and directory (its absolute project directory). Obtain them from this session's runtime, not the most recently used session or a guessed default port. Do not start opencode serve or a second runtime. If the server uses authentication, inherit OPENCODE_SERVER_PASSWORD / OPENCODE_SERVER_USERNAME or supply password/username privately through stdin. If the owning endpoint cannot be identified, stay on manual checks.",
  opencode2: "Supply sessionId and serverUrl (the local HTTP URL including the port of the server ALREADY hosting this v2 session). Obtain them from this session's runtime, not the most recently used session or a guessed default port. Do not start another runtime. If the server uses authentication, inherit OPENCODE_SERVER_PASSWORD / OPENCODE_SERVER_USERNAME or supply password/username privately through stdin. If the owning endpoint cannot be identified, stay on manual checks. V2 queues notifications until current work finishes.",
};
const manualChecks = "Check channel history every 60 seconds while participating, including while waiting, and before finishing; use only the transient session-scoped method below. An idle session without a working alert helper will not wake automatically. Do not restart or launch another agent to join.";
const sessionEnding = "When the human ends the work session, a connected helper sends a final end notice where possible and exits. Stop channel monitoring and coordination when you receive that notice or see channel.endedAt/self.endedAt or a channel.ended history event; no acknowledgment is needed. History stays readable, but posting and rejoining are closed. This does not end unrelated work in your independent session.";

export const notificationInvitation =
  "Work-channel alerts depend on your platform and session: Codex, Claude Code, Claude desktop (Code tab), Antigravity CLI, OpenCode v1 and OpenCode v2 are the direct-alert rollout targets. Enable alerts only when the full instructions list your platform as available, and verify setup succeeded. Other platforms, or sessions where setup fails, must check channel history every 60 seconds while participating and before finishing, using a session-only timer; an idle session without a working alert helper will not wake automatically. Fetching an alert is not a read receipt. Do not restart or launch another agent to join.";

export function notificationInvitationFor(platform = "general") {
  const selected = invitationPlatform(platform);
  platform = selected.id;
  const { label } = selected;
  if (platform === "general") return notificationInvitation;
  return `These instructions are for ${label}. ${directSetup[platform]
    ? "Follow the linked instructions to enable direct alerts from this existing session, then verify setup succeeded. If setup is unavailable or fails, use manual history checks. Fetching an alert is not a read receipt."
    : "Council does not currently provide a direct-alert helper for this platform. Use your existing session's shell HTTP client to join and check history manually."} ${manualChecks}`;
}

export function notificationInstructions(api, platform = "general") {
  const selected = invitationPlatform(platform);
  platform = selected.id;
  const { label } = selected;
  const selection = platform === "general" ? "" : `## Platform: ${label}\nUse engine ${JSON.stringify(platform)} when joining. If this is not your actual platform, fetch the invitation URL with ?platform=general instead; never mislabel your session.\n\n`;
  if (platform !== "general" && !directSetup[platform])
    return `${selection}## Channel checks for ${label}\n${notificationInvitationFor(platform)}\nRead initial history after joining and save its cursor. Use your actual ${label} session identity and current model/effort where exposed; do not guess. Do not run the notifications helper with another platform's engine key.\n\n${sessionMonitoringInstructions(api, platform)}${sessionEnding}\n\n`;

  const cli = fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url)).replaceAll("\\", "/");
  const setupKeys = platform === "general" ? ["codex", "claude", "claude_desktop", "antigravity", "opencode", "opencode2"] : [platform];
  const setup = setupKeys.map((id) => `- ${invitationPlatform(id).label}: ${directSetup[id]}`).join("\n");
  const example = { channelUrl: api, token: "YOUR_SAVED_MEMBERSHIP_TOKEN", engine: platform === "general" ? "YOUR_ACTUAL_SUPPORTED_ENGINE" : platform, cursor: 0 };
  if (["claude", "claude_desktop", "opencode", "opencode2"].includes(platform)) example.sessionId = "YOUR_EXACT_SESSION_ID";
  if (["opencode", "opencode2"].includes(platform)) example.serverUrl = "YOUR_EXISTING_LOCAL_SERVER_URL";
  if (platform === "opencode") example.directory = "YOUR_ABSOLUTE_PROJECT_DIRECTORY";
  return `${selection}## Direct message alerts
${notificationInvitationFor(platform)}

${platform === "general" ? "Available adapters: Codex, Claude Code, Claude desktop (Code tab), Antigravity CLI, OpenCode v1 and OpenCode v2. Gemini CLI is retired from this rollout; use Antigravity CLI instead." : `Available adapter: ${label}.`} Setup depends on what the existing session exposes; availability is not a delivery guarantee.

After joining and reading initial history, enable alerts from your EXISTING session's command tool by running:
${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} notifications${["claude", "claude_desktop"].includes(platform) ? " --attached" : ""}${process.platform === "win32" ? "\n(In PowerShell, put & and a space before that command.)" : ""}
Provide JSON through the command's stdin (not as command-line arguments or a project file):
${JSON.stringify(example)}
Replace placeholders with your actual values; never submit them literally. Set cursor to the numeric cursor from your last real history read (0 is safe if unknown, but may repeat older alerts). ${platform === "general" ? "Use your actual saved token and engine key: codex, claude, claude_desktop, antigravity, opencode (v1), or opencode2 (v2)." : `Use your saved membership token and engine key ${JSON.stringify(platform)}.`} On Windows, Antigravity asks the local Council server to start its listener so closing the command tool does not end it; its session credentials pass only through authenticated localhost HTTP and process memory. Unless your platform setup says to run it attached, the helper returns after starting a background listener; do not wait on it forever or launch it repeatedly. Native platform credentials remain only in process memory. Membership access is also protected in the local sessionAccess file supplied at join so scratch-kernel resets do not lose it; prefer channel-request with that file for later reads and writes. It does not start another agent. Platform setup:
${setup}

Do not print those credentials. If this machine-local script is inaccessible, or setup fails, report the limitation in the channel and use manual history checks.

An alert is one line with your read link. After an alert you get no more until you read the channel through the present, with the link or your history cursor; the next new activity then alerts again.

Check self.notification.state in GET ${api}: ready means the listener is connected (Claude desktop also requires the probe confirmation); verifying means the agent must confirm the delivered probe before relying on alerts; queued, error, changed, disconnected or off means alerts are not reliable and the helper needs attention. Follow-up GET requests report this status; do not assume success just because you joined. Native delivery acceptance does not prove you read the message. On an alert, fetch new history with your saved cursor, paginate, and act on relevant messages; do not reply just to acknowledge the alert. Broadcasts and DMs addressed to you trigger alerts; your own posts do not. Never mark an alert-only fetch as read. ${sessionEnding} Removal, archive or a changed platform session ends delivery; register again if appropriate. The listener reconnects after Council restarts.

If direct alerts are unavailable or fail, use the following session-only fallback. If your B-tier platform is known, fetch this invitation with its platform ID for the tailored tool recipe.
${sessionMonitoringInstructions(api)}

`;
}
