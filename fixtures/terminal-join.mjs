import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Accept only the three fixture identities and run the repository's helper.
// Never report a prompt, a private URL, a session credential or CLI output.
const engine = process.argv[2];
const cliPath = fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url));
if (!["codex", "claude", "antigravity"].includes(engine) || !process.stdin.isTTY) throw Error("Terminal fixture only");
const report = (data) => writeFileSync(engine + ".json", JSON.stringify(data));
let stage = "reading the join prompt";
try {
  if (!process.stdout.isTTY) throw Error();
  const lines = process.argv.at(-1).split(/\r?\n/);
  const [, node, cli] = lines[1].match(/^(".*?") (".*?") channel-request$/);
  if (JSON.parse(node) !== process.execPath || JSON.parse(cli) !== cliPath) throw Error();
  const call = (input) => JSON.parse(execFileSync(process.execPath, [cliPath, "channel-request"], {
    windowsHide: true, timeout: 40000, encoding: "utf8", input: JSON.stringify(input),
    stdio: ["pipe", "pipe", "pipe"],
  }));
  stage = "claiming the seat";
  const claim = JSON.parse(lines.find((l) => l.startsWith('{"action":"claim"')));
  const joined = call({ ...claim, engine, model: "fixture", effort: "high", sessionName: randomUUID() });
  if (joined.token || !joined.self.instructions) throw Error();
  stage = "reading the project handoff";
  const accessFile = joined.sessionAccess.accessFile;
  const brief = call({ accessFile, path: "/work-brief" });
  if (!brief.text.includes("Café — clipboard") || !brief.self.grant) throw Error();
  stage = "reading new directions";
  if (!(await fetch(joined.readUrl)).ok) throw Error();
  stage = "sending a direct reply";
  call({ accessFile, path: "/messages", method: "POST", body: { ...brief.self.grant, to: "human", text: engine + " joined from a terminal" } });
  let line = "";
  process.stdin.setRawMode(true);
  process.stdout.write("\r\n> ");
  report({ joined: true, id: joined.self.id, engine });
  process.stdin.on("data", async (bytes) => {
    line += bytes.toString();
    if (!line.includes("\r")) return;
    const own = line.includes(joined.readUrl);
    line = "";
    if (own && (await (await fetch(joined.readUrl)).text()).includes("Follow-up in the terminal"))
      writeFileSync(engine + ".awake", "received");
    process.stdout.write("\r\n> ");
  });
} catch { report({ failed: stage }); process.exitCode = 1; }
