import { createRequire } from "node:module";
import { mock, after } from "node:test";

// @lydell/node-pty 1.1.0 leaves a Windows conout worker holding the
// test process open even after onExit. Release that fixture's worker
// only after its real exit, never by killing a possibly reused PID.
export function cleanUpFixtureTerminals() {
  if (process.platform !== "win32") return;
  const pty = createRequire(import.meta.url)("@lydell/node-pty");
  const spawn = pty.spawn;
  const tracked = mock.method(pty, "spawn", (...args) => {
    const child = spawn(...args);
    child.onExit(() => child._agent?._conoutSocketWorker?.dispose());
    return child;
  });
  after(() => tracked.mock.restore());
}
