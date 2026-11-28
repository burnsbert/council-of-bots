import { fail } from "./store.js";
import { channelInstructions } from "./channels.js";

export async function channelHttp({
  req,
  res,
  url,
  body,
  isHuman,
  token,
  channels,
  sessions,
  origin,
  json,
  waiters,
}) {
  const path = url.pathname;
  const invitation = path.match(/^\/join-channel\/([a-f0-9]{64})$/);
  if (invitation && req.method === "GET") {
    const c = channels.get(
      "SELECT * FROM channels WHERE invite=?",
      invitation[1],
    );
    if (!c) fail(404, "Invitation not found");
    if (c.archived) fail(409, "Channel is archived");
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Referrer-Policy": "no-referrer",
    });
    res.end(channelInstructions(c, origin));
    return true;
  }
  if (path === "/api/channels") {
    if (!isHuman) fail(401, "Human session required");
    if (req.method === "GET") {
      json(res, 200, {
        channels: channels.list(url.searchParams.get("q") || ""),
      });
      return true;
    }
    if (req.method === "POST") {
      json(res, 201, channels.create(body));
      return true;
    }
  }
  const match = path.match(/^\/api\/channels\/([a-f0-9-]{36})(?:\/(.*))?$/);
  if (!match) return false;
  const [, id, action = ""] = match;
  channels.channel(id);
  if (action === "join" && req.method === "POST") {
    json(res, 201, channels.join(id, body));
    return true;
  }
  const agent = isHuman ? null : channels.auth(id, token);
  const human = () => {
    if (!isHuman) fail(403, "Only the human can manage this channel");
  };
  if (req.method === "GET") {
    if (!action) {
      json(res, 200, channels.snapshot(id, agent));
      return true;
    }
    if (action === "invite") {
      human();
      const c = channels.channel(id),
        inviteUrl = `${origin}/join-channel/${c.invite}`;
      json(res, 200, {
        url: inviteUrl,
        prompt: `Join this project work channel from your current session: ${inviteUrl}\nFetch that URL with your shell HTTP client and follow its joining instructions. Keep your current work status updated and check messages at useful work checkpoints. Continue using your existing project tools and permissions.`,
        instructions: channelInstructions(c, origin),
      });
      return true;
    }
    if (action === "history") {
      const after = Number(url.searchParams.get("after") || 0),
        wait = Number(url.searchParams.get("wait") || 0);
      if (!Number.isInteger(wait) || wait < 0 || wait > 25)
        fail(400, "wait must be 0–25 seconds");
      const read = () => channels.history(id, agent, after);
      const history = read();
      if (history.events.length || !wait) {
        json(res, 200, history);
        return true;
      }
      await new Promise((resolve) => {
        let done = false,
          timer;
        const cleanup = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          channels.off("event", changed);
          res.off("close", closed);
          waiters.delete(stopping);
        };
        const finish = () => {
          if (done) return;
          cleanup();
          try {
            if (agent) channels.auth(id, token);
            json(res, 200, read());
          } catch (e) {
            json(res, e.status || 500, { error: e.message });
          }
          resolve();
        };
        const changed = (e) => {
          if (e.channelId !== id) return;
          if (
            agent &&
            e.recipientId &&
            e.recipientId !== agent.id &&
            e.authorId !== agent.id
          )
            return;
          finish();
        };
        const closed = () => {
          cleanup();
          resolve();
        };
        const stopping = () => {
          cleanup();
          json(res, 503, { error: "Server is stopping" });
          resolve();
        };
        channels.on("event", changed);
        res.once("close", closed);
        waiters.add(stopping);
        timer = setTimeout(finish, wait * 1000);
      });
      return true;
    }
  }
  if (req.method === "POST") {
    let result;
    if (action === "messages") result = channels.message(id, agent, body);
    else if (action === "status") {
      if (!agent) fail(400, "Work status belongs to an agent");
      result = channels.status(id, agent.id, body);
    } else if (action === "leave") {
      if (!agent) fail(400, "Use agent removal for a human action");
      result = channels.leave(id, agent.id);
    } else if (action === "orchestrator") {
      human();
      result = channels.orchestrator(id, body.agentId);
    } else if (action === "launch") {
      human();
      result = await sessions.launch(id, body);
    } else if (action === "archive") {
      human();
      if (body.archived === true)
        await Promise.all(
          [...sessions.live.values()]
            .filter((p) => p.channelId === id)
            .map((p) => sessions.stop(p.id)),
        );
      result = channels.archive(id, body.archived);
    } else if (action === "rotate-invite") {
      human();
      const { secret } = await import("./store.js");
      channels.run("UPDATE channels SET invite=? WHERE id=?", secret(), id);
      result = { ok: true };
    } else {
      const member = action.match(
        /^agents\/([a-f0-9-]{36})\/(rename|remove|stop)$/,
      );
      if (!member) fail(404, "Unknown channel operation");
      human();
      channels.agent(id, member[1]);
      if (member[2] === "rename")
        result = channels.rename(id, member[1], body.name);
      else {
        await sessions.stop(member[1]);
        result =
          member[2] === "remove" ? channels.leave(id, member[1]) : { ok: true };
      }
    }
    json(res, 200, result);
    return true;
  }
  fail(404, "Unknown channel operation");
}
