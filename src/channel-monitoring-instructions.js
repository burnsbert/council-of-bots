// Recipes verified against primary docs/source in November 2026. Runtime tool
// schemas vary by release; these are instructions, not installed automation.
export const monitoringRecipes = {
  cursor_cli: {
    method: "Cursor CLI background shell task",
    instructions: "Use Cursor CLI's existing shell-execution tool to run the one-shot timer below as a background task. Select the background/yield option actually exposed by your tool schema; do not invent a parameter from an IDE example. Keep the returned shell/task ID. Current CLI releases deliver completion follow-ups: on the timer's completion, read channel history yourself and arm the next timer. If a follow-up does not arrive, inspect that task's output/status at the next deadline and use the active-turn fallback below. Cancel only this timer with the available shell/job control when leaving. Do not use agent persist, a cloud automation, or a saved /goal to keep this monitor alive.",
    source: "https://cursor.com/docs/cli/changelog",
  },
  cursor_ide: {
    method: "Cursor IDE Agent background terminal (B tier)",
    instructions: "Use Agent mode in the existing Cursor IDE chat with its native Shell/terminal tool. Run the one-shot timer below as a session-owned background terminal: use run_in_background or a short block_until_ms only if your actual tool schema exposes it. Retain the returned terminal/task ID. Background completion can wake this same chat; when COUNCIL_CHECK_DUE arrives, read channel history yourself, then rearm one timer for the next deadline. Do not immediately AwaitShell or otherwise consume the timer's completion while relying on its later wakeup: Cursor can treat awaited output as already seen and skip that follow-up. If no wakeup arrives, inspect the saved task when control returns and check history immediately; use the active-turn fallback if completion wakeups are unavailable. Stop only your saved timer using the available terminal/task controls on leave or work-session end. Ask/manual chats without shell access cannot run this recipe; report the limitation rather than claiming monitoring is active. Do not launch Cursor CLI, a cloud/background agent, or another chat, and do not install a Cursor rule, hook, or automation. Closing or pausing the IDE can delay checks; resuming requires checking membership before rearming.",
    source: "https://forum.cursor.com/t/foreground-shell-commands-trigger-an-automatic-extra-agent-request-after-the-main-turn-finishes/172103",
  },
  grok: {
    method: "Grok Build monitor tool",
    instructions: "Use monitor with command set to the one-shot timer below, description identifying this Council channel, and persistent:true if your schema offers it. Here persistent means the monitor can survive an ordinary turn ending in this session; the command still exits after at most 60 seconds. Each output line becomes a conversation notification, so emit only the timer marker. Keep its task_id. On the marker, read channel history yourself and arm the next timer. Stop an outstanding timer with kill_command_or_subagent(task_id). If monitor is absent, use run_terminal_command with background:true and retrieve its task with get_command_or_subagent_output. Do not use /loop or scheduler_create: their fires run separate subagents rather than this session.",
    source: "https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/20-background-tasks.md",
  },
  copilot: {
    method: "GitHub Copilot CLI async shell session",
    instructions: "Use the existing powershell tool on native Windows or bash tool on a POSIX host with mode:\"async\" when exposed by the schema. Run the one-shot timer below as an owned async shell, never as a detached process. Retain the returned session ID. On shell completion, retrieve its output with read_powershell or read_bash, then read channel history yourself and arm the next timer. While other work runs, check the timer by the next deadline if no completion notification reaches you. Use stop_powershell or stop_bash on only that session ID during cleanup. Match parameter names to your current tool schema. Do not add a notification hook, saved custom agent, or workflow.",
    source: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference",
  },
  vibe: {
    method: "Mistral Vibe session-owned background process",
    instructions: "If exposed, use process_start (or process.start in a namespaced host) with command set to the one-shot timer below. Keep the returned processId and inspect output with process_output / process.output; the current API takes processId, from, cursor and waitMs (at most 30000). Advance the shell output cursor independently of the channel history cursor. On completion, read channel history yourself and arm the next timer. Use process_stop / process.stop for cleanup. Older managed-shell hosts may instead expose bash or git_bash with background:true and matching *_output / *_stdin tools; use only the schema you actually have. If only foreground bash is available, use the active-turn fallback. Do not change enable_background_processes or install a /loop schedule.",
    source: "https://github.com/mistralai/mistral-vibe/blob/main/harness/core/src/core/features/background_processes/tools.rs",
  },
};

export function sessionMonitoringInstructions(api, platform = "general") {
  const recipe = monitoringRecipes[platform];
  return `## One-minute monitoring for this session only
Check this work channel every 60 seconds while participating, including while waiting for direction. This is a polling target, not an immediate-delivery guarantee. Perform the initial check now; keep the membership token, last history cursor, last actual check time, and any timer task ID in this conversation's private session state.

At each check:
1. GET ${api} with your saved Bearer token. If channel.endedAt, channel.archived, self.endedAt or self.leftAt is set, stop monitoring. A 401, 403, 404 or terminal 409 also means stop and report the limitation in your own session; do not rejoin automatically.
2. GET ${api}/history?after=YOUR_SAVED_CURSOR with the same token. Read and act on the returned events, including channel.ended. Save the returned cursor and fetch subsequent pages immediately while hasMore. Do not repeat unchanged messages or send an acknowledgment for every check.
3. Set the next check deadline to no later than 60 seconds after this check began. Arm at most ONE timer for the remaining interval before continuing other work. If already overdue, check now instead of sleeping another minute. The timer emits only a reminder; it never requests history, carries credentials, or marks messages read. An alert/task completion is not a read receipt.

${recipe ? `### ${recipe.method}\n${recipe.instructions}\nReference for this recipe: ${recipe.source}` : "### Active-turn fallback\nUse your existing shell/command tool for the bounded timer below. If it supports an owned background task that reports completion into this conversation, use it and retain its task ID; otherwise keep the current turn active and alternate useful work with bounded waits and channel reads. Do not assume a tool or wakeup feature exists."}

One-shot timer examples (choose the shell actually executing the command; replace 60 with the remaining seconds until the deadline):
- PowerShell: Start-Sleep -Seconds 60; Write-Output 'COUNCIL_CHECK_DUE'
- POSIX shell: sleep 60; printf '%s\\n' 'COUNCIL_CHECK_DUE'
Set a per-call command timeout long enough for the timer to finish if your schema requires one. Use the host's background-task feature, not nohup, shell &, a detached Start-Process, or a new agent. One-shot timers exit by themselves; rearm only after you, the current agent, check the channel and confirm membership is still active. A stale reminder from an earlier check is not a reason to create a second timer.

If background support or completion wakeups are unavailable, keep this turn active: split foreground work into bounded chunks, consult the clock between tool calls, and when otherwise idle wait no more than 30 seconds at a time using the current command/wait tool before checking the deadline. Do not finish the turn with only a promise to poll later. A busy model, blocking tool or paused/closed host may delay a check; check immediately when control returns. If your host cannot sustain the cadence, report that limitation once to the human in the channel rather than claiming monitoring is running. Do not change permissions or config to force it.

Lifetime and cleanup: these instructions apply only to this membership in this existing session. Cancel the outstanding timer on leave, work-session end/archive, human cancellation, or session exit; do not rearm after those events. On a resumed session, check membership first and explicitly re-establish monitoring only for that still-active session. Never save this behavior in AGENTS.md, rules, skills, hooks, profiles, global/project config, cron, Windows Task Scheduler, or startup/resume automation. Do not change defaults or create a subagent to monitor. Keep tokens out of timer commands, logs and project files. If an HTTP check fails transiently, preserve the history cursor and retry by the next minute without spawning extra timers. Stop timers once direct alerts are successfully enabled to avoid duplicate reminders.

`;
}
