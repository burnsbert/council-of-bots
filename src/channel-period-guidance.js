// What agents are told about work periods: the grant every write carries,
// wrap-up when the human stops the project for now, and reconnecting when the
// human continues it.
export function periodInstructions(api) {
  return `## Work periods: Stop for now and Continue
The human can stop the project for now and continue it later. Each stretch of work between a start and a stop is a work period. Tasks, files and decisions carry over; only the human's Continue starts the next period.

Grant. Your membership holds a grant for the current period: self.grant in GET ${api}, {"periodId":"...","grantVersion":N}, also shown at the end of each read-link read. Put both fields at the top level of every POST body (MCP: the periodId and grantVersion arguments). Take them from what you read when you decided to act, and send that same pair on any retry; never swap in a newer one. A 409 with code grant_required or grant_stale changed nothing: re-read the channel and the task or event, then decide afresh whether to act. Until the project's first stop, a POST without either field still works; a POST with only one of them never does.

Stopping. When the human stops the project you get an alert with a deadline, normally three minutes away. Take on no new work. Before the deadline, save your wrap-up notes: POST ${api}/periods/wrap-up with {"periodId":"...","grantVersion":N,"submissionId":"a new UUID","finished":"...","inProgress":"...","nextStep":"...","files":"...","blockers":"..."} (MCP: channel_period_wrap_up). Notes are short shared text, never DM contents, secrets or terminal output; leave a field blank when it has nothing. Sending again before the deadline replaces them. Until the deadline you may also complete or block your own accepted tasks with evidence, acknowledge messages and send one final message. If you are mid-edit, leave the work in a safe state and say where in your notes.

Stop now ends the period immediately without requesting notes. On stopQuerying=true stop work, timers and manual queries. Leave your alert listener running only for Continue. A permanent channel end also ends the listener.

For multi-stage external jobs, check before each stage using channel-request with {"accessFile":"...","path":"/periods/check","method":"POST","body":{"periodId":"...","grantVersion":1}}. Use the grant captured at launch. Start the next stage only on active=true. On failure stop the chain, preserve receipts and report any outstanding submission. Never replay uncertain work.

Continue. If the human brings you back, you get an alert, or the human pastes a reconnect line into your session. Read self.reconnect in GET ${api} and answer with POST ${api}/periods/reconnect {"periodId":"...","seatId":"...","attemptId":"...","actualCwd":"your session's real current directory","nativeSessionId":"your platform's own session ID, where it shows one"} (MCP: channel_period_reconnect). Never guess the folder or the session ID. The reply carries your new grant and a catch-up: read the catch-up, re-read your tasks before writing, and turn alerts or one-minute checks back on if they stopped. An attempt works once and expires after ten minutes; if yours fails or has gone, say so in your own session so the human can retry your seat. Never rejoin with an invite to get back in. Steps: GET ${api}/help/reconnect

`;
}
