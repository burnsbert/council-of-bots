import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const windows = process.platform === "win32";
const run = (file, args) =>
  execFileSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 6000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LC_ALL: "C" },
  });

// Read only OS ownership metadata. No command lines, process environments or terminal contents.
function processes() {
  if (windows) {
    // ConPTY / CIM / taskkill need native Windows verification before release.
    const script =
      "Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId,$_.ParentProcessId,$_.CreationDate.ToUniversalTime().Ticks }";
    return run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ])
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const [pid, parent, start] = line.trim().split(/\s+/);
        return { pid: Number(pid), parent: Number(parent), start };
      });
  }
  return run("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid=,tty=,stat=,lstart="])
    .split("\n")
    .flatMap((line) => {
      const match =
        /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
      if (!match || match[5].startsWith("Z")) return [];
      return [
        {
          pid: +match[1],
          parent: +match[2],
          group: +match[3],
          tty: match[4],
          start: match[6],
        },
      ];
    });
}

export function observeProcess(pid) {
  try {
    return processes().find((row) => row.pid === pid) ?? null;
  } catch {
    return null;
  }
}

function descendants(rows, root, known) {
  const owned = new Set();
  for (const row of rows) {
    if (
      known.get(row.pid) === row.start ||
      (!windows && row.group === root.pid)
    )
      owned.add(row.pid);
  }
  const leader = rows.find((row) => row.pid === root.pid);
  if (leader && leader.start === root.start) {
    owned.add(root.pid);
    if (!windows && leader.tty && !["??", "?"].includes(leader.tty))
      for (const row of rows) if (row.tty === leader.tty) owned.add(row.pid);
  }
  let size;
  do {
    size = owned.size;
    for (const row of rows) if (owned.has(row.parent)) owned.add(row.pid);
  } while (size !== owned.size);
  return rows.filter((row) => owned.has(row.pid));
}

function hasTerminal(rows, tty) {
  return (
    !!tty && tty !== "?" && tty !== "??" && rows.some((row) => row.tty === tty)
  );
}

// unjoined: the CLI never joined, so it was never given work. That lets Windows
// accept a dead process with no children, which it otherwise can't prove.
export function treeAbsent(record, { unjoined = false } = {}) {
  if (!record?.pid) return false;
  try {
    const rows = processes();
    const leader = rows.find((p) => p.pid === record.pid);
    if (
      leader &&
      (!record.processIdentity || leader.start === record.processIdentity)
    )
      return false;
    // With no live ConPTY owner, CIM cannot prove that an orphan was in its console.
    if (windows) return unjoined && !rows.some((p) => p.parent === record.pid);
    // A shell can give a foreground job its own process group. A still-used
    // controlling terminal is ambiguous even after the group leader has gone.
    if (hasTerminal(rows, record.processTty)) return false;
    return !rows.some(
      (p) =>
        p.group === record.pid &&
        (!leader || leader.start === record.processIdentity),
    );
  } catch {
    return false;
  }
}

export async function stopTree(owner) {
  if (!owner.start) return false;
  const known = new Map([[owner.pid, owner.start]]);
  try {
    let rows = processes();
    const leader = rows.find((row) => row.pid === owner.pid);
    if (leader && leader.start !== owner.start) return false;
    let members = descendants(rows, owner, known);
    for (const row of members) known.set(row.pid, row.start);
    if (windows) {
      if (!leader) return false;
      run("taskkill.exe", ["/PID", String(owner.pid), "/T", "/F"]);
    } else {
      // forkpty creates a new session and group whose leader is the owned PID.
      if (leader && leader.group !== owner.pid) return false;
      for (const signal of ["SIGTERM", "SIGKILL"]) {
        if (!members.length) return !hasTerminal(rows, owner.tty);
        if (members.some((row) => row.group === owner.pid)) {
          try {
            process.kill(-owner.pid, signal);
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
        for (const row of members.filter(
          (member) => member.group !== owner.pid,
        )) {
          if (observeProcess(row.pid)?.start === row.start) {
            try {
              process.kill(row.pid, signal);
            } catch (error) {
              if (error.code !== "ESRCH") throw error;
            }
          }
        }
        for (let i = 0; i < 8; i++) {
          await delay(60);
          rows = processes();
          if (
            rows.some(
              (row) => row.pid === owner.pid && row.start !== owner.start,
            )
          )
            return false;
          members = descendants(rows, owner, known);
          if (!members.length) return !hasTerminal(rows, owner.tty);
          for (const row of members) known.set(row.pid, row.start);
        }
      }
      return false;
    }
    for (let i = 0; i < 15; i++) {
      await delay(80);
      if (!processes().some((row) => known.get(row.pid) === row.start))
        return true;
    }
  } catch {
    /* Missing OS evidence leaves the process unknown and its directory intact. */
  }
  return false;
}
