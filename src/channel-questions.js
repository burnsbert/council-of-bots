import { fail, string } from "./store.js";

export const WORKING_ANSWER_DELAY = 10 * 60 * 1000;

function optionsFor(input) {
  if (!Array.isArray(input) || input.length > 26) fail(400, "Supply up to 26 lettered options");
  const keys = new Set();
  return input.map((option) => {
    if (!option || typeof option.key !== "string" || !/^[a-z]$/.test(option.key) || keys.has(option.key))
      fail(400, "Option keys must be unique lowercase letters");
    if (option.recommended != null && typeof option.recommended !== "boolean")
      fail(400, "recommended must be true or false");
    keys.add(option.key);
    return { key: option.key, text: string(option.text, "Option text", 2000), recommended: option.recommended === true };
  });
}

function wording(channels, channelId, input) {
  const ids = input.blocksTaskIds ?? [];
  if (!Array.isArray(ids)) fail(400, "blocksTaskIds must be an array");
  if (input.requiresHuman != null && typeof input.requiresHuman !== "boolean") fail(400, "requiresHuman must be true or false");
  return {
    title: string(input.title, "Question title"),
    prompt: string(input.prompt, "Question prompt", 8000),
    options: optionsFor(input.options ?? []),
    blocksTaskIds: [...new Set(ids.map((id) => channels.tasks.get(channelId, id).id))],
    // Only the human may answer it: a hard stop such as a deploy, money or
    // access. No working answer is allowed and no reminder is sent.
    requiresHuman: input.requiresHuman === true,
  };
}

export class ChannelQuestions {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_questions(
      channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      id TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(channelId,id))`);
    if (!channels.all("PRAGMA table_info(channel_questions)").some((col) => col.name === "notifiedVersion"))
      channels.db.exec("ALTER TABLE channel_questions ADD COLUMN notifiedVersion INTEGER NOT NULL DEFAULT 0");
    this.timer = null;
    channels.once("closing", () => this.close());
  }

  // Persist the wake and its version marker together. A restart, a second
  // tick, or a second server must not issue the same reminder twice.
  tick() {
    const c = this.channels;
    c.periods.tick();
    const events = [];
    c.db.exec("BEGIN IMMEDIATE");
    try {
      const due = c.all(`SELECT q.channelId,q.id,q.version,q.data,ch.orchestratorId
        FROM channel_questions q
        JOIN channels ch ON ch.id=q.channelId
        JOIN agents a ON a.id=ch.orchestratorId AND a.channelId=ch.id AND a.leftAt IS NULL
        WHERE ch.endedAt IS NULL AND ch.pausedAt IS NULL AND ch.stoppedAt IS NULL AND ch.stoppingAt IS NULL AND ch.archived=0
        AND q.notifiedVersion<>q.version AND json_extract(q.data,'$.status')='unanswered'
        AND COALESCE(json_extract(q.data,'$.requiresHuman'),0)=0
        AND json_extract(q.data,'$.askedAt')<=?`, c.now() - WORKING_ANSWER_DELAY);
      for (const row of due) {
        c.run("UPDATE channel_questions SET notifiedVersion=? WHERE channelId=? AND id=?", row.version, row.channelId, row.id);
        events.push(c.event(row.channelId, "question.working_answer_due",
          { question: JSON.parse(row.data) }, null, row.orchestratorId, false));
      }
      c.db.exec("COMMIT");
    } catch (error) {
      c.db.exec("ROLLBACK");
      throw error;
    }
    for (const event of events) c.emit("event", event);
  }

  start(intervalMs = 5000) {
    this.close();
    this.timer = setInterval(() => {
      try { this.tick(); }
      catch (error) { process.emitWarning(`Could not schedule question reminders: ${error.message}`); }
    }, intervalMs);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
  }

  list(channelId) {
    this.channels.channel(channelId);
    return this.channels.all("SELECT data FROM channel_questions WHERE channelId=? ORDER BY rowid", channelId)
      .map((row) => JSON.parse(row.data));
  }

  get(channelId, id) {
    const row = this.channels.get("SELECT data FROM channel_questions WHERE channelId=? AND id=?", channelId, id);
    if (!row) fail(404, "Question not found in this channel");
    return JSON.parse(row.data);
  }

  write(channelId, agent, change) {
    const c = this.channels;
    let event, question;
    c.db.exec("SAVEPOINT channel_questions_change");
    try {
      const actorId = c.tasks.actor(channelId, agent);
      const result = change(actorId, c.now());
      question = result.question;
      c.run(`INSERT INTO channel_questions(channelId,id,version,data) VALUES(?,?,?,?) ON CONFLICT(channelId,id)
        DO UPDATE SET version=excluded.version,data=excluded.data`,
        channelId, question.id, question.version, JSON.stringify(question));
      event = c.event(channelId, "question." + result.action, { question, actorId }, actorId, result.recipientId ?? null, false);
      c.db.exec("RELEASE channel_questions_change");
    } catch (error) {
      c.db.exec("ROLLBACK TO channel_questions_change; RELEASE channel_questions_change");
      throw error;
    }
    c.emit("event", event);
    return question;
  }

  create(channelId, agent, input) {
    return this.write(channelId, agent, (actorId, now) => {
      const { count } = this.channels.get("SELECT COUNT(*) AS count FROM channel_questions WHERE channelId=?", channelId);
      return { action: "created", question: {
        channelId, id: `Q-${count + 1}`, version: 1, ...wording(this.channels, channelId, input),
        status: "unanswered", askedBy: actorId, askedAt: now, answer: null, history: [],
      } };
    });
  }

  update(channelId, id, agent, input) {
    return this.write(channelId, agent, (actorId, now) => {
      const q = this.get(channelId, id);
      if (input.version !== q.version) fail(409, "Question changed or version missing. Refresh before answering.");
      if (q.status === "withdrawn") fail(409, "This question has been withdrawn");
      const human = actorId === "human";
      const orchestrator = this.channels.channel(channelId).orchestratorId === actorId;
      let action, recipientId = null;
      if (input.action === "endorse") {
        // The human makes the working answer final. Agents already act on it,
        // so the record is the human's own: no agent is woken or alerted.
        if (!human) fail(403, "Only the human can endorse a working answer");
        if (q.status !== "orchestrator_answered") fail(409, "No working answer to endorse");
        q.answer = { ...q.answer, endorsedAt: now };
        q.status = "human_answered";
        action = "endorsed";
        recipientId = "human";
      } else if (input.action === "edit" || input.action === "withdraw") {
        if (!human && (q.askedBy === "human" || (q.requiresHuman && q.blocksTaskIds.length)))
          fail(403, "Only the human can change or withdraw this decision.");
        if (!human && actorId !== q.askedBy && !orchestrator) fail(403, "Only the asker, human or orchestrator may change the question");
        if (q.status !== "unanswered") fail(409, "Only unanswered questions can change");
        if (input.action === "edit") {
          const revised = wording(this.channels, channelId, { ...q, ...input });
          q.history.push({ version: q.version, title: q.title, prompt: q.prompt, options: q.options,
            blocksTaskIds: q.blocksTaskIds, requiresHuman: !!q.requiresHuman, askedAt: q.askedAt, revisedBy: actorId, revisedAt: now });
          Object.assign(q, revised, { askedAt: now });
          action = "edited";
        } else {
          q.status = "withdrawn";
          action = "withdrawn";
        }
      } else {
        if (input.action === "orchestrator_answer") {
          if (!orchestrator) fail(403, "Only the current orchestrator can give a working answer");
          if (q.status !== "unanswered") fail(409, "This question already has an answer");
          if (q.requiresHuman) fail(409, "This question needs the human's answer");
          const left = q.askedAt + WORKING_ANSWER_DELAY - now;
          if (left > 0) {
            const seconds = Math.ceil(left / 1000);
            fail(409, `Working answer available in ${seconds} second${seconds === 1 ? "" : "s"}`);
          }
        } else if (input.action === "answer" || input.action === "countermand") {
          if (!human) fail(403, "Only the human can give this answer");
          if (input.action === "countermand" && q.status !== "orchestrator_answered") fail(409, "No working answer to countermand");
        } else fail(400, "Unknown question action");
        const option = q.options.find((o) => o.key === input.optionKey);
        if (input.optionKey != null && !option) fail(400, "Choose an option from the current question");
        const text = input.text == null || input.text === "" ? "" : string(input.text, "Answer", 8000);
        if (!text && (!q.options.length || option?.text.trim().toLowerCase() === "other"))
          fail(400, "Enter your answer");
        if (!text && !option) fail(400, "Select an option or enter an answer");
        action = q.status === "orchestrator_answered" ? "countermanded" : "answered";
        if (q.answer) q.history.push({ version: q.version, answer: q.answer });
        const role = human ? "human" : "orchestrator";
        q.answer = { by: actorId, role, optionKey: option?.key ?? null, optionText: option?.text ?? null,
          text, answeredAt: now, questionVersion: q.version };
        if (human && q.requiresHuman && q.blocksTaskIds.length) {
          if (input.allowWork !== undefined && typeof input.allowWork !== "boolean")
            fail(400, "Choose whether the linked work may proceed.");
          // Free text, including a negative answer, is never authorisation.
          q.answer.allowWork = input.allowWork === true;
        }
        q.status = role + "_answered";
      }
      q.version++;
      return { action, question: q, recipientId };
    });
  }
}
