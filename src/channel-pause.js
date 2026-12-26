// What every agent is told when the human pauses and unpauses a channel. They
// go out as ordinary broadcasts, so alerts, read receipts and a launched
// orchestrator's wake-ups all work as they do for any human message.
export const channelPauseText =
  "PAUSE requested by the human. Get to a safe stopping point now: finish or cleanly park what you are doing so nothing is left half-edited, half-committed or half-deployed. Post one short note saying where you stopped and what remains, then stop working and wait. Start no new work until the human unpauses.";
export const channelResumeText =
  "The human has unpaused the channel. Resume work: re-read the channel for anything that changed while you were paused, then continue your current responsibility.";
