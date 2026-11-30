#!/usr/bin/env node
// Phase 0 assumption probes for the installer redesign (plan v3, Phase 0).
// Records facts about the runner; never fails the job. Output: console log,
// $GITHUB_STEP_SUMMARY table, and $RUNNER_TEMP/assumptions-<os>.json.
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const win = process.platform === "win32";
const mac = process.platform === "darwin";
const linux = process.platform === "linux";
const only = process.argv.slice(2);
const results = [];
const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "assume-"));
const runnerName = process.env.RUNNER_LABEL || `${process.platform}-${process.arch}`;

async function check(id, title, fn) {
  if (only.length && !only.includes(id)) return;
  const started = Date.now();
  let status = "ok";
  let detail;
  try {
    detail = await fn();
  } catch (e) {
    status = "error";
    detail = (e && e.stack) || String(e);
  }
  results.push({ id, title, status, ms: Date.now() - started, detail });
  console.log(`\n===== ${id} ${title} [${status}] =====`);
  console.log(typeof detail === "string" ? detail : JSON.stringify(detail, null, 2));
}

function run(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 180000,
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  return {
    code: r.status,
    signal: r.signal,
    out: (r.stdout || "").trim(),
    err: (r.stderr || "").trim().slice(0, 1500),
    error: r.error ? r.error.message : undefined,
  };
}

function winEnvWithPath(prepend) {
  const env = { ...process.env };
  let current = "";
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === "path") {
      current = env[k];
      delete env[k];
    }
  }
  env.Path = prepend ? `${prepend};${current}` : current;
  return env;
}

const sysroot = process.env.SystemRoot || "C:\\Windows";
const powershell = path.join(sysroot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
const tarExe = path.join(sysroot, "System32", "tar.exe");

// Run PowerShell code from a file (UTF-8 with BOM so 5.1 reads non-ASCII correctly).
let psCounter = 0;
function ps(shell, code, opts = {}) {
  const file = path.join(tmp, `ps${++psCounter}.ps1`);
  fs.writeFileSync(file, "\ufeff" + code);
  return run(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], opts);
}

async function fetchText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.text();
}
async function download(url, dest) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  return dest;
}
async function nodeAsset(major, suffix) {
  const base = `https://nodejs.org/dist/latest-v${major}.x/`;
  const sums = await fetchText(base + "SHASUMS256.txt");
  const line = sums.split("\n").find((l) => l.trim().endsWith(`-${suffix}`));
  if (!line) throw new Error(`no ${suffix} in v${major}`);
  const [sha, file] = line.trim().split(/\s+/);
  return { url: base + file, file, sha };
}
const cache = {};
async function cachedAsset(major, suffix) {
  const key = `${major}-${suffix}`;
  if (!cache[key]) {
    const a = await nodeAsset(major, suffix);
    a.path = await download(a.url, path.join(tmp, a.file));
    cache[key] = a;
  }
  return cache[key];
}
function npmCli() {
  const dir = path.dirname(process.execPath);
  return win
    ? path.join(dir, "node_modules", "npm", "bin", "npm-cli.js")
    : path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}
function tryDo(fn) {
  try {
    return fn();
  } catch (e) {
    return `ERR ${e.code || ""} ${e.message}`;
  }
}

// ---------------------------------------------------------------- all OSes

await check("S13", "Node 20 via setup-node, and which PATH dirs hold node", async () => {
  const dirs = (process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean);
  const exe = win ? "node.exe" : "node";
  const nodeDirs = dirs.filter((d) => fs.existsSync(path.join(d, exe)));
  const tools = win
    ? ["curl.exe", "tar.exe", "powershell.exe", "pwsh.exe", "where.exe"]
    : ["curl", "wget", "tar", "xz", "gzip", "sha256sum", "shasum", "openssl", "sh", "uname", "getconf", "mktemp", "awk", "sed", "readlink", "git"];
  const lostIfScrubbed = {};
  for (const t of tools) {
    const all = dirs.filter((d) => fs.existsSync(path.join(d, t)));
    const remaining = all.filter((d) => !nodeDirs.includes(d));
    if (all.length && !remaining.length) lostIfScrubbed[t] = all;
  }
  return {
    setupNode20Outcome: process.env.NODE20_OUTCOME,
    node20Version: process.env.NODE20_VERSION,
    activeNode: process.version,
    nodeDirs,
    lostIfScrubbed,
  };
});

await check("S2", "npm link creates a link that a non-recursive unlink removes without touching the target", async () => {
  const clone = path.join(tmp, "S2clone");
  const prefix = path.join(tmp, "S2prefix");
  fs.mkdirSync(path.join(clone, "bin"), { recursive: true });
  fs.mkdirSync(prefix, { recursive: true });
  fs.writeFileSync(
    path.join(clone, "package.json"),
    JSON.stringify({ name: "@burnsbert/council-of-bots", version: "0.0.0", bin: { council: "bin/council-of-bots.js", "council-of-bots": "bin/council-of-bots.js" } }),
  );
  fs.writeFileSync(path.join(clone, "bin", "council-of-bots.js"), "#!/usr/bin/env node\nconsole.log('ok')\n");
  fs.writeFileSync(path.join(clone, "sentinel.txt"), "keep me");
  const r = run(process.execPath, [npmCli(), "link", "--no-audit", "--no-fund"], {
    cwd: clone,
    env: { ...process.env, npm_config_prefix: prefix },
  });
  const link = win
    ? path.join(prefix, "node_modules", "@burnsbert", "council-of-bots")
    : path.join(prefix, "lib", "node_modules", "@burnsbert", "council-of-bots");
  const binDir = win ? prefix : path.join(prefix, "bin");
  const st = fs.lstatSync(link);
  const info = {
    npmCode: r.code,
    npmErr: r.err.slice(0, 300),
    isSymbolicLink: st.isSymbolicLink(),
    isDirectory: st.isDirectory(),
    readlink: tryDo(() => fs.readlinkSync(link)),
    realpathEqualsClone: tryDo(() => fs.realpathSync.native(link) === fs.realpathSync.native(clone)),
    binEntries: fs.readdirSync(binDir),
  };
  if (win) info.cmdShim = tryDo(() => fs.readFileSync(path.join(prefix, "council.cmd"), "utf8").slice(0, 700));
  else info.binLink = tryDo(() => fs.readlinkSync(path.join(binDir, "council")));
  info.unlinkSync = tryDo(() => (fs.unlinkSync(link), "ok"));
  if (fs.existsSync(link)) info.rmdirSync = tryDo(() => (fs.rmdirSync(link), "ok"));
  info.after = { linkExists: fs.existsSync(link), sentinelExists: fs.existsSync(path.join(clone, "sentinel.txt")), cloneFiles: fs.readdirSync(clone) };
  return info;
});

await check("S16", "Official Node with a system-trusted custom CA: --use-system-ca / NODE_EXTRA_CA_CERTS", async () => {
  const dir = path.join(tmp, "S16");
  fs.mkdirSync(dir, { recursive: true });
  let openssl = "openssl";
  if (win) {
    const cands = ["C:\\Program Files\\Git\\usr\\bin\\openssl.exe", "C:\\Program Files\\OpenSSL\\bin\\openssl.exe"];
    openssl = cands.find((c) => fs.existsSync(c)) || "openssl";
  }
  const o = (args) => {
    const r = run(openssl, args, { cwd: dir });
    if (r.code !== 0) throw new Error(`openssl ${args[0]} failed: ${r.err || r.error}`);
  };
  fs.writeFileSync(path.join(dir, "ext.cnf"), "subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n");
  o(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-subj", "/CN=Council Spike CA", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign"]);
  o(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=127.0.0.1"]);
  o(["x509", "-req", "-in", "srv.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "srv.crt", "-days", "2", "-extfile", "ext.cnf"]);
  const server = spawn(process.execPath, ["-e", `const https=require('https'),fs=require('fs');https.createServer({key:fs.readFileSync('srv.key'),cert:fs.readFileSync('srv.crt')},(q,s)=>s.end('ok')).listen(0,'127.0.0.1',function(){console.log(this.address().port)})`], { cwd: dir, stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((res, rej) => {
    server.stdout.once("data", (d) => res(String(d).trim()));
    setTimeout(() => rej(new Error("server did not start")), 15000);
  });
  const caPath = path.join(dir, "ca.crt");
  const trust = {};
  let cleanup = () => {};
  if (win) {
    const r = ps(powershell, `$c = Import-Certificate -FilePath '${caPath}' -CertStoreLocation Cert:\\LocalMachine\\Root; $c.Thumbprint`);
    trust.import = r;
    const thumb = r.out.split(/\r?\n/).pop();
    cleanup = () => ps(powershell, `Remove-Item -LiteralPath 'Cert:\\LocalMachine\\Root\\${thumb}'`);
  } else if (mac) {
    trust.import = run("sudo", ["security", "add-trusted-cert", "-d", "-r", "trustRoot", "-k", "/Library/Keychains/System.keychain", caPath]);
    cleanup = () => run("sudo", ["security", "delete-certificate", "-c", "Council Spike CA", "/Library/Keychains/System.keychain"]);
  } else {
    trust.copy = run("sudo", ["cp", caPath, "/usr/local/share/ca-certificates/council-spike.crt"]);
    trust.update = run("sudo", ["update-ca-certificates"]);
    cleanup = () => {
      run("sudo", ["rm", "-f", "/usr/local/share/ca-certificates/council-spike.crt"]);
      run("sudo", ["update-ca-certificates", "--fresh"]);
    };
  }
  const probe = `require('https').get('https://127.0.0.1:${port}/',r=>{console.log('OK '+r.statusCode)}).on('error',e=>{console.log('ERR '+e.code)})`;
  const results = {};
  try {
    results.plain = run(process.execPath, ["-e", probe]).out;
    results.flag = run(process.execPath, ["--use-system-ca", "-e", probe]);
    results.nodeOptions = run(process.execPath, ["-e", probe], { env: { ...process.env, NODE_OPTIONS: "--use-system-ca" } });
    if (linux) {
      for (const b of ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt"]) {
        if (fs.existsSync(b)) results[`extraCerts ${b}`] = run(process.execPath, ["-e", probe], { env: { ...process.env, NODE_EXTRA_CA_CERTS: b } }).out;
      }
    }
    results.helpMentionsFlag = run(process.execPath, ["--help"]).out.includes("--use-system-ca");
  } finally {
    cleanup();
    server.kill();
  }
  return { node: process.version, trust, results };
});

// ---------------------------------------------------------------- macOS

if (mac) {
  await check("S7", "macOS shell and tool facts", async () => {
    const sh = (c) => run("/bin/sh", ["-c", c]);
    return {
      swVers: sh("/usr/bin/sw_vers -productVersion").out,
      binSh: sh("ls -l /private/var/select/sh 2>&1; /bin/sh --version 2>&1 | head -1").out,
      dash: sh("ls -l /bin/dash 2>&1").out,
      bash: sh("/bin/bash --version | head -1").out,
      arm64: sh("/usr/sbin/sysctl -in hw.optional.arm64; echo exit=$?").out,
      translated: sh("/usr/sbin/sysctl -in sysctl.proc_translated; echo exit=$?").out,
      rosetta: sh("arch -x86_64 /usr/bin/true 2>&1; echo exit=$?").out,
      unameM: sh("uname -m").out,
      tools: sh("for t in tar curl shasum sha256sum openssl xz wc stat; do printf '%s ' $t; command -v $t || echo MISSING; done").out,
      coreutils: sh("brew list --versions coreutils 2>&1 | head -1; ls /opt/homebrew/opt/coreutils/libexec/gnubin 2>/dev/null | head -3").out,
      curlVersion: sh("/usr/bin/curl --version | head -1").out,
    };
  });

  await check("S19", "macOS /usr/bin/tar extracts the darwin .tar.xz with --no-same-owner and --exclude", async () => {
    const arch = run("/usr/sbin/sysctl", ["-in", "hw.optional.arm64"]).out === "1" ? "arm64" : "x64";
    const a = await cachedAsset(24, `darwin-${arch}.tar.xz`);
    const dir = path.join(tmp, "S19");
    fs.mkdirSync(dir, { recursive: true });
    const r = run("/usr/bin/tar", ["-xJf", a.path, "--no-same-owner", "--exclude", "*/bin/npm", "--exclude", "*/bin/npx", "--exclude", "*/bin/corepack"], { cwd: dir });
    const top = path.join(dir, a.file.replace(/\.tar\.xz$/, ""));
    const node = path.join(top, "bin", "node");
    return {
      file: a.file,
      tar: r,
      binEntries: tryDo(() => fs.readdirSync(path.join(top, "bin"))),
      smoke: run(node, ["-e", "require('node:sqlite');process.stdout.write(process.version)"]),
      npm: run(node, [path.join(top, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "--version"]),
      xattrs: run("/usr/bin/xattr", [node]).out,
    };
  });
}

// ---------------------------------------------------------------- Linux

if (linux) {
  await check("S8host", "Linux runner shell and tool facts", async () => {
    const sh = (c) => run("/bin/sh", ["-c", c]);
    return {
      osRelease: sh(". /etc/os-release; echo $ID $VERSION_ID").out,
      binSh: sh("readlink -f /bin/sh").out,
      dash: sh("command -v dash || echo MISSING").out,
      glibc: sh("getconf GNU_LIBC_VERSION 2>&1").out,
      longBit: sh("getconf LONG_BIT").out,
      ldd: sh("ldd --version 2>&1 | head -1").out,
      tools: sh("for t in curl wget tar xz gzip sha256sum shasum openssl timeout docker; do printf '%s ' $t; command -v $t || echo MISSING; done").out,
      tarVersion: sh("tar --version | head -1").out,
      sudo: sh("sudo -n true && echo yes || echo no").out,
    };
  });

  await check("S19", "GNU tar extracts the linux .tar.xz with --no-same-owner and --exclude", async () => {
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const a = await cachedAsset(24, `linux-${arch}.tar.xz`);
    const dir = path.join(tmp, "S19");
    fs.mkdirSync(dir, { recursive: true });
    const r = run("tar", ["-xJf", a.path, "--no-same-owner", "--exclude", "*/bin/npm", "--exclude", "*/bin/npx", "--exclude", "*/bin/corepack"], { cwd: dir });
    const top = path.join(dir, a.file.replace(/\.tar\.xz$/, ""));
    const node = path.join(top, "bin", "node");
    return {
      file: a.file,
      tar: r,
      binEntries: tryDo(() => fs.readdirSync(path.join(top, "bin"))),
      smoke: run(node, ["-e", "require('node:sqlite');process.stdout.write(process.version)"]),
      npm: run(node, [path.join(top, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "--version"]),
    };
  });
}

// ---------------------------------------------------------------- Windows

if (win) {
  const zipSuffix = `win-${process.arch === "arm64" ? "arm64" : "x64"}.zip`;

  await check("Wfacts", "Windows code pages, tools and shells", async () => {
    const r = ps(powershell, [
      "$cp = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage'",
      "'ACP=' + $cp.ACP + ' OEMCP=' + $cp.OEMCP",
      "'PSVersion=' + $PSVersionTable.PSVersion",
      "'regArch=' + (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment').PROCESSOR_ARCHITECTURE",
      "'envArch=' + $env:PROCESSOR_ARCHITECTURE + ' w6432=' + $env:PROCESSOR_ARCHITEW6432",
      "'osArch=' + [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture",
      "'procArch=' + [System.Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture",
    ].join("\n"));
    return {
      ps51: r,
      pwsh: run("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"]).out,
      tarVersion: run(tarExe, ["--version"]).out,
      curlVersion: run(path.join(sysroot, "System32", "curl.exe"), ["--version"]).out.split(/\r?\n/)[0],
      gitBash: fs.existsSync(gitBash),
      msys2: fs.existsSync("C:\\msys64\\usr\\bin\\bash.exe"),
      whereBash: run("where.exe", ["bash"]).out,
    };
  });

  await check("S1", "tar.exe extracts the Node zip under a ~150-char base (relative and absolute)", async () => {
    const a = await cachedAsset(24, zipSuffix);
    const list = run(tarExe, ["-tf", a.path]).out.split(/\r?\n/).filter(Boolean);
    const deepest = list.reduce((x, y) => (y.length > x.length ? y : x), "");
    const top = list[0].split("/")[0];
    const out = { file: a.file, entries: list.length, deepest, deepestLen: deepest.length };
    for (const mode of ["relative", "absolute"]) {
      let base = path.join(tmp, `S1${mode[0]}`);
      base = path.join(base, "d".repeat(Math.max(1, 150 - base.length - 1)));
      fs.mkdirSync(base, { recursive: true });
      fs.copyFileSync(a.path, path.join(base, "n.zip"));
      const r = mode === "relative"
        ? run(tarExe, ["-xf", "n.zip"], { cwd: base })
        : run(tarExe, ["-xf", path.join(base, "n.zip"), "-C", base]);
      const target = path.join(base, ...deepest.split("/"));
      out[mode] = {
        baseLen: base.length,
        fullLen: target.length,
        code: r.code,
        err: r.err.slice(0, 400),
        deepestExists: fs.existsSync(target),
        nodeExe: fs.existsSync(path.join(base, top, "node.exe")),
      };
      out[mode].cleanup = tryDo(() => (fs.rmSync(path.dirname(base), { recursive: true, force: true }), "ok"));
    }
    return out;
  });

  await check("S12", "tar.exe with a non-ANSI (Cyrillic) directory: absolute vs CWD-relative", async () => {
    const a = await cachedAsset(24, zipSuffix);
    const top = a.file.replace(/\.zip$/, "");
    const out = {};
    for (const mode of ["relative", "absolute"]) {
      const base = path.join(tmp, "S12", `Жу ö ${mode}`);
      fs.mkdirSync(base, { recursive: true });
      fs.copyFileSync(a.path, path.join(base, "n.zip"));
      const r = mode === "relative"
        ? run(tarExe, ["-xf", "n.zip"], { cwd: base })
        : run(tarExe, ["-xf", path.join(base, "n.zip"), "-C", base]);
      out[mode] = { code: r.code, err: r.err.slice(0, 400), nodeExe: fs.existsSync(path.join(base, top, "node.exe")), listing: tryDo(() => fs.readdirSync(base)) };
    }
    out.curlRelative = (() => {
      const base = path.join(tmp, "S12", "Жу curl");
      fs.mkdirSync(base, { recursive: true });
      const r = run(path.join(sysroot, "System32", "curl.exe"), ["-fsSL", "-o", "n.txt", "https://nodejs.org/dist/index.tab"], { cwd: base });
      return { code: r.code, size: tryDo(() => fs.statSync(path.join(base, "n.txt")).size) };
    })();
    return out;
  });

  await check("S3", "PowerShell native stderr under ErrorActionPreference=Stop (pipes)", async () => {
    const header = [
      "$ErrorActionPreference = 'Stop'",
      "$PSNativeCommandUseErrorActionPreference = $false",
      "function Invoke-Native([scriptblock]$b) { $p = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; try { & $b } finally { $ErrorActionPreference = $p }; $LASTEXITCODE }",
      "",
    ].join("\n");
    const node = `& '${process.execPath}' -e "console.error('warn-line');process.exit(0)"`;
    const cases = {
      plain: `${node}`,
      redirectNull: `${node} 2>$null`,
      mergeCapture: `$x = ${node} 2>&1`,
      helperPlain: `$c = Invoke-Native { ${node} }`,
      helperRedirect: `$c = Invoke-Native { ${node} 2>$null }`,
      nonzeroExit: `& '${process.execPath}' -e "process.exit(3)"; 'code=' + $LASTEXITCODE`,
    };
    const out = {};
    for (const [shellName, shell] of [["ps51", powershell], ["pwsh", "pwsh"]]) {
      for (const [name, body] of Object.entries(cases)) {
        const r = ps(shell, `${header}${body}\n'REACHED'\n`);
        out[`${shellName}.${name}`] = { reached: r.out.includes("REACHED"), code: r.code, out: r.out.slice(0, 200), err: r.err.slice(0, 200) };
      }
    }
    return out;
  });

  await check("S4", "Resolution of `council` when the dir holds an sh launcher and council.cmd", async () => {
    const dir = path.join(tmp, "S4bin");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "council"), "#!/bin/sh\necho SH_LAUNCHER\n");
    fs.writeFileSync(path.join(dir, "council.cmd"), "@echo CMD_LAUNCHER\r\n");
    const env = winEnvWithPath(dir);
    const psCode = "Get-Command council -All | ForEach-Object { $_.CommandType.ToString() + ' ' + $_.Source }; council";
    return {
      ps51: ps(powershell, psCode, { env }).out,
      pwsh: ps("pwsh", psCode, { env }).out,
      cmd: run("cmd.exe", ["/d", "/c", "council"], { env }).out,
      where: run("where.exe", ["council"], { env }).out,
      gitBash: fs.existsSync(gitBash) ? run(gitBash, ["-c", "command -v council; council"], { env }).out : "no git bash",
      nodeShell: (() => {
        const r = spawnSync("council", { shell: true, env, encoding: "utf8" });
        return (r.stdout || "").trim() + (r.error ? ` ERR ${r.error.message}` : "");
      })(),
    };
  });

  await check("S5", "Git Bash / MSYS2: uname values and passing script paths to native node.exe", async () => {
    const out = {};
    if (fs.existsSync(gitBash)) {
      out.gitBashUname = run(gitBash, ["-c", "uname -s; uname -o; command -v cygpath"]).out;
      const sdir = path.join(tmp, "S5", "x y");
      fs.mkdirSync(sdir, { recursive: true });
      fs.writeFileSync(path.join(sdir, "arg.js"), "console.log(JSON.stringify(process.argv.slice(1)))\n");
      const script = [
        `n="$(cygpath -u '${process.execPath}')"`,
        `s="$(cygpath -u '${path.join(sdir, "arg.js")}')"`,
        `echo "posix-form: $s"`,
        `"$n" "$s" a 2>&1; echo "exit=$?"`,
        `"$n" "$(cygpath -w "$s")" b 2>&1; echo "exit=$?"`,
      ].join("\n");
      out.gitBashNode = run(gitBash, ["-c", script]).out;
    }
    const msys = "C:\\msys64\\usr\\bin\\bash.exe";
    if (fs.existsSync(msys)) {
      for (const sys of ["UCRT64", "MINGW64", "CLANG64", "MSYS"]) {
        out[`msys2 ${sys}`] = run(msys, ["-lc", "uname -s; uname -o"], { env: { ...process.env, MSYSTEM: sys, CHERE_INVOKING: "1" } }).out;
      }
    }
    out.bareBash = { where: run("where.exe", ["bash"]).out, ps: ps(powershell, "Get-Command bash -All | ForEach-Object { $_.Source }").out };
    return out;
  });

  await check("S6", "process.execPath for node.exe started through a junction", async () => {
    const link = path.join(tmp, "S6link");
    fs.symlinkSync(path.dirname(process.execPath), link, "junction");
    const via = path.join(link, "node.exe");
    return {
      launchedVia: via,
      execPath: run(via, ["-p", "process.execPath"]).out,
      realpathNative: fs.realpathSync.native(via),
    };
  });

  await check("S9", "Environment broadcast duration (single call vs set+unset)", async () => {
    return ps(powershell, [
      "$t = Measure-Command { [Environment]::SetEnvironmentVariable('COUNCIL_OF_BOTS_REFRESH', $null, 'User') }",
      "'single_ms=' + [int]$t.TotalMilliseconds",
      "$t2 = Measure-Command { [Environment]::SetEnvironmentVariable('COUNCIL_OF_BOTS_REFRESH', '1', 'User'); [Environment]::SetEnvironmentVariable('COUNCIL_OF_BOTS_REFRESH', $null, 'User') }",
      "'pair_ms=' + [int]$t2.TotalMilliseconds",
      "'leftover=' + [Environment]::GetEnvironmentVariable('COUNCIL_OF_BOTS_REFRESH', 'User')",
    ].join("\n"), { timeout: 90000 });
  });

  await check("S10", "Runner elevation facts and running a step as a standard local user", async () => {
    const facts = ps(powershell, [
      "'user=' + $env:USERDOMAIN + '\\' + $env:USERNAME",
      "'isAdminRole=' + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
      "'highIL=' + @((whoami /groups) -match 'S-1-16-12288').Count",
      "'interactiveUser=' + (Get-CimInstance Win32_ComputerSystem).UserName",
      "$ex = @(Get-CimInstance Win32_Process -Filter \"Name='explorer.exe'\")",
      "'explorerCount=' + $ex.Count",
      "foreach ($e in $ex) { $o = Invoke-CimMethod -InputObject $e -MethodName GetOwner; 'explorerOwner=' + $o.Domain + '\\' + $o.User }",
      "'sessionId=' + (Get-Process -Id $PID).SessionId",
    ].join("\n"));
    const std = ps(powershell, [
      "$name = 'cobspike'",
      "$pw = 'Aa1!' + [guid]::NewGuid().ToString('N').Substring(0, 14)",
      "net user $name $pw /add | Out-Null",
      "$sec = ConvertTo-SecureString $pw -AsPlainText -Force",
      "$cred = New-Object System.Management.Automation.PSCredential(\"$env:COMPUTERNAME\\$name\", $sec)",
      "$outFile = 'C:\\Users\\Public\\cobspike.txt'",
      "Remove-Item -LiteralPath $outFile -ErrorAction SilentlyContinue",
      "$inner = \"whoami > $outFile; (whoami /groups | Select-String 'Mandatory Label') >> $outFile; Set-ItemProperty -Path HKCU:\\Environment -Name CobSpike -Value 1; 'hkcu=' + (Get-ItemProperty HKCU:\\Environment).CobSpike >> $outFile\"",
      "try {",
      "  $p = Start-Process -FilePath \"$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -Credential $cred -LoadUserProfile -Wait -PassThru -ArgumentList '-NoProfile', '-Command', $inner",
      "  'startProcessExit=' + $p.ExitCode",
      "} catch { 'startProcessError=' + $_.Exception.Message }",
      "if (Test-Path -LiteralPath $outFile) { 'output:'; Get-Content -LiteralPath $outFile }",
      "net user $name /delete | Out-Null",
    ].join("\n"), { timeout: 120000 });
    return { facts, standardUser: std };
  });

  await check("S11", "Forced Constrained Language Mode: in-session and __PSLockdownPolicy=4", async () => {
    const probes = [
      "'mode=' + $ExecutionContext.SessionState.LanguageMode",
      "try { 'tty=' + [Console]::IsInputRedirected } catch { 'ttyErr=' + $_.Exception.Message }",
      "try { 'regRawLen=' + ((Get-Item -LiteralPath 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')).Length } catch { 'regErr=' + $_.Exception.Message }",
      "try { [Environment]::SetEnvironmentVariable('COB_CLM_TEST', $null, 'User'); 'setEnv=ok' } catch { 'setEnvErr=' + $_.Exception.Message }",
      "try { 'highIL=' + @((whoami /groups) -match 'S-1-16-12288').Count } catch { 'whoamiErr=' + $_.Exception.Message }",
      "try { $null = Get-ItemProperty -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment' -Name PROCESSOR_ARCHITECTURE; 'regArch=ok' } catch { 'regArchErr=' + $_.Exception.Message }",
      "try { $r = reg.exe export HKCU\\Environment \"$env:TEMP\\cobspike.reg\" /y; 'regExport=' + (Get-Content -LiteralPath \"$env:TEMP\\cobspike.reg\" -Encoding Unicode | Select-String -SimpleMatch 'Path').Count } catch { 'regExportErr=' + $_.Exception.Message }",
      "try { Set-ItemProperty -LiteralPath 'HKCU:\\Software' -Name CobClm -Value 'x' -Type ExpandString; Remove-ItemProperty -LiteralPath 'HKCU:\\Software' -Name CobClm; 'setItemProperty=ok' } catch { 'setItemPropertyErr=' + $_.Exception.Message }",
    ].join("\n");
    const out = {};
    for (const [shellName, shell] of [["ps51", powershell], ["pwsh", "pwsh"]]) {
      out[`${shellName}.inSession`] = ps(shell, "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'\n" + probes).out;
      out[`${shellName}.lockdownEnv`] = ps(shell, probes, { env: { ...process.env, __PSLockdownPolicy: "4" } }).out;
    }
    return out;
  });

  await check("S14", "Printed command forms executed in PowerShell 5.1, pwsh, cmd and Git Bash (special path)", async () => {
    const special = path.join(tmp, "S14", "Cö Жу [1] (1) & co's %x% ^b");
    const bin = path.join(special, ".council", "bin");
    fs.mkdirSync(bin, { recursive: true });
    const nodeCopy = path.join(special, "node.exe");
    fs.copyFileSync(process.execPath, nodeCopy);
    const xjs = path.join(special, "x.js");
    fs.writeFileSync(xjs, "console.log('X_OK ' + process.argv.slice(2).join(' '))\n");
    fs.writeFileSync(path.join(bin, "council.cmd"), "@echo LAUNCHER_OK %*\r\n");
    fs.writeFileSync(path.join(bin, "council"), "#!/bin/sh\necho SH_OK \"$@\"\n");
    const fwd = (p) => p.replaceAll("\\", "/");
    const psSingle = (s) => `'${s.replaceAll("'", "''")}'`;
    const bashSingle = (s) => `'${s.replaceAll("'", "'\\''")}'`;
    const cmdLauncher = path.join(bin, "council.cmd");
    const shLauncherPosix = fs.existsSync(gitBash) ? run(gitBash, ["-c", `cygpath -u ${bashSingle(path.join(bin, "council"))}`]).out : "";
    const forms = {
      psNodeDouble: { kind: "ps", s: `& "${fwd(nodeCopy)}" "${fwd(xjs)}" notifications`, expect: "X_OK" },
      psNodeSingle: { kind: "ps", s: `& ${psSingle(fwd(nodeCopy))} ${psSingle(fwd(xjs))} notifications`, expect: "X_OK" },
      psLauncherSingle: { kind: "ps", s: `& ${psSingle(cmdLauncher)} --version`, expect: "LAUNCHER_OK" },
      cmdNode: { kind: "cmd", s: `"${fwd(nodeCopy)}" "${fwd(xjs)}" notifications`, expect: "X_OK" },
      cmdNodeBackslash: { kind: "cmd", s: `"${nodeCopy}" "${xjs}" notifications`, expect: "X_OK" },
      cmdLauncher: { kind: "cmd", s: `"${cmdLauncher}" --version`, expect: "LAUNCHER_OK" },
      bashNodeDouble: { kind: "bash", s: `"${fwd(nodeCopy)}" "${fwd(xjs)}" notifications`, expect: "X_OK" },
      bashLauncherPosix: { kind: "bash", s: `${bashSingle(shLauncherPosix)} --version`, expect: "SH_OK" },
    };
    const out = {};
    const enc = (s) => Buffer.from(s, "utf16le").toString("base64");
    for (const [name, f] of Object.entries(forms)) {
      if (f.kind === "ps") {
        for (const [shellName, shell] of [["ps51", powershell], ["pwsh", "pwsh"]]) {
          const r = run(shell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", enc(f.s)]);
          out[`${name}.${shellName}`] = { ok: r.out.includes(f.expect), out: r.out.slice(0, 160), err: r.err.slice(0, 200) };
        }
      } else if (f.kind === "cmd") {
        const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `"${f.s}"`], { windowsVerbatimArguments: true, encoding: "utf8" });
        out[name] = { ok: (r.stdout || "").includes(f.expect), out: (r.stdout || "").trim().slice(0, 160), err: (r.stderr || "").trim().slice(0, 200) };
      } else if (fs.existsSync(gitBash)) {
        const r = run(gitBash, ["-c", f.s]);
        out[name] = { ok: r.out.includes(f.expect), out: r.out.slice(0, 160), err: r.err.slice(0, 200) };
      }
      out[name + ".string"] = f.s;
    }
    return out;
  });

  await check("S15", "install.cmd '[' detection and 5.1/7 -File with '[' in the path", async () => {
    const out = {};
    for (const name of ["plain", "a[1]", "p (1) & x", "Жу [2]"]) {
      const dir = path.join(tmp, "S15", name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "t.cmd"), [
        "@echo off",
        "setlocal EnableExtensions DisableDelayedExpansion",
        'set "D=%~dp0"',
        'if not "%D%"=="%D:[=%" goto br',
        "echo NO_BRACKET",
        "exit /b 0",
        ":br",
        "echo HAS_BRACKET",
        "exit /b 0",
        "",
      ].join("\r\n"));
      fs.writeFileSync(path.join(dir, "x.ps1"), "Write-Output PS_OK\r\n");
      const t = spawnSync("cmd.exe", ["/d", "/s", "/c", `""${path.join(dir, "t.cmd")}""`], { windowsVerbatimArguments: true, encoding: "utf8" });
      out[name] = {
        cmd: ((t.stdout || "") + (t.stderr || "")).trim().slice(0, 200),
        ps51File: run(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(dir, "x.ps1")]),
        pwshFile: run("pwsh", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(dir, "x.ps1")]),
      };
    }
    return out;
  });
}

// ---------------------------------------------------------------- report

const label = runnerName.replace(/[^A-Za-z0-9._-]/g, "_");
const jsonPath = path.join(process.env.RUNNER_TEMP || tmp, `assumptions-${label}.json`);
fs.writeFileSync(jsonPath, JSON.stringify({ runner: runnerName, node: process.version, results }, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((r) => `| ${r.id} | ${r.title.replaceAll("|", "/")} | ${r.status} | ${r.ms} |`).join("\n");
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Assumption probes: ${runnerName}\n\n| id | check | status | ms |\n|---|---|---|---|\n${rows}\n\nFull detail: artifact \`assumptions-${label}.json\`\n`);
}
console.log(`\nWrote ${jsonPath}`);
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {}
