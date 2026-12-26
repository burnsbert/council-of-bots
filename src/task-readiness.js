import { fail, string } from "./store.js";
import { holdsReservation, resourceKey } from "./work-control.js";

const inputs = (task) => [...new Set([...(task.dependsOn || []), ...(task.covers || [])])];
// Draft reviews may start early. Verification must always wait for its subjects,
// including older tasks which explicitly recorded an empty dependency list.
const prerequisites = task => task.kind === "verify" ? inputs(task) : task.dependsOn || [];

// Logical, channel-local reservations. Use a common spelling across operating
// systems, without inspecting (or requiring the existence of) a working tree.
export function writeScopes(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 50)
    fail(400, "writeScopes must be a list of up to 50 relative paths or @resource names");
  const seen = new Map();
  for (const item of value) {
    const raw = string(item, "Write scope", 400).normalize("NFC").replaceAll("\\", "/");
    const parts = raw.split("/").filter((p) => p && p !== ".");
    if (raw.startsWith("/") || /[\x00-\x1f:*?"<>|]/.test(raw) || parts.some((p) => /[. ]$/.test(p)))
      fail(400, "Use a project-relative file or directory without .. or wildcards, or . for all files");
    const scope = parts.join("/") || ".";
    if (scope.startsWith("@") && !/^@[a-z0-9][a-z0-9_.-]{0,79}$/i.test(scope))
      fail(400, "Use a single resource name such as @ios-simulator");
    const key = scope.toLowerCase();
    if (!seen.has(key)) seen.set(key, scope);
  }
  return [...seen.values()];
}

// Prefixes are whole path segments. A resource never collides with a path,
// even when one task owns every file in the project.
function prefixes(scope) {
  const key = scope.toLowerCase();
  if (key.startsWith("@")) return ["@" + resourceKey(key)];
  if (key === ".") return [key];
  const keys = ["."];
  for (let i = key.indexOf("/"); i !== -1; i = key.indexOf("/", i + 1)) keys.push(key.slice(0, i));
  keys.push(key);
  return keys;
}

function index(map, key, id, scope) {
  if (!map.has(key)) map.set(key, new Map());
  map.get(key).set(id, scope);
}

// Compare by local completion sequence even across a restart, a clock change,
// or two results in the same millisecond. Older channels have timestamps only.
export function compareResults(a, b) {
  return (a.resultOrder || 0) - (b.resultOrder || 0) || a.completedAt - b.completedAt;
}

// One index per snapshot. No derived value is written to a task or event.
// The two path maps let a large queue look up only actual contenders.
export class TaskPlan {
  constructor(tasks, runs = [], questions = [], external = []) {
    this.external = external.length ? new TaskPlan([{ id: "other", status: "in_progress", writeScopes: external }]) : null;
    this.approvals = new Map();
    for (const q of questions) {
      if (!q.requiresHuman || q.status === "withdrawn" || (q.status === "human_answered" && q.answer?.allowWork === true)) continue;
      for (const id of q.blocksTaskIds) {
        if (!this.approvals.has(id)) this.approvals.set(id, []);
        this.approvals.get(id).push(q.id);
      }
    }
    this.tasks = new Map();
    this.order = 0;
    this.exact = new Map();
    this.below = new Map();
    this.running = new Map(runs.map((run) => [resourceKey(run.resource), run]));
    this.stale = new Map();
    for (const task of tasks) {
      this.tasks.set(task.id, task);
      // Keep a result's order on reopen so this counter never goes backwards.
      this.order = Math.max(this.order, task.resultOrder || 0);
      if (holdsReservation(task)) for (const scope of task.writeScopes || []) {
        const keys = prefixes(scope);
        index(this.exact, keys.pop(), task.id, scope);
        for (const key of keys) index(this.below, key, task.id, scope);
      }
    }
    this.findStale(tasks);
  }

  // An old pass stays in history. It no longer verifies revised work, nor can
  // another task rely on the old pass. Walk backwards once, without recursion.
  findStale(tasks) {
    const consumers = new Map(), queue = [];
    const invalidate = (id, input) => {
      if (!this.stale.has(id)) {
        this.stale.set(id, new Set());
        queue.push(id);
      }
      this.stale.get(id).add(input);
    };
    for (const task of tasks) {
      if (task.status === "completed" && this.approvals.has(task.id))
        for (const id of this.approvals.get(task.id)) invalidate(task.id, id);
      if (task.status !== "completed" || (!task.dependsOn?.length && !task.covers?.length)) continue;
      for (const id of inputs(task)) {
        const previous = this.tasks.get(id);
        if (previous?.status !== "completed" || previous.outcome === "fail" || compareResults(previous, task) > 0)
          invalidate(task.id, id);
        if (!consumers.has(id)) consumers.set(id, []);
        consumers.get(id).push(task.id);
      }
    }
    for (const id of queue) for (const next of consumers.get(id) || []) invalidate(next, id);
  }

  assertAcyclic(task, was) {
    const queue = inputs(task), seen = new Set();
    for (const id of queue) {
      if (id === was || id === task.id) fail(409, `Dependency cycle through ${was}. Remove the circular dependency first.`);
      if (seen.has(id)) continue;
      seen.add(id);
      const input = this.tasks.get(id);
      if (!input) fail(409, `${id} changed. Refresh the task list.`);
      queue.push(...inputs(input));
    }
  }

  conflicts(task, was) {
    if (!task.writeScopes?.length || (!this.exact.size && !this.running.size && !this.external)) return [];
    const rivals = new Map();
    const activeChecks = [];
    const add = (map) => {
      if (map) for (const [taskId, scope] of map) if (taskId !== was) rivals.set(taskId, scope);
    };
    for (const scope of task.writeScopes) {
      if (this.external?.conflicts({ id: "local", writeScopes: [scope] }, "local").length)
        activeChecks.push({ external: true, scope });
      const keys = prefixes(scope);
      for (const key of keys) add(this.exact.get(key));
      add(this.below.get(keys.at(-1)));
      if (scope.startsWith("@")) {
        const run = this.running.get(resourceKey(scope));
        if (run && run.by !== (task.handoff?.to || task.assigneeId)) activeChecks.push({ runId: run.id, scope });
      }
    }
    return [...rivals].map(([taskId, scope]) => ({ taskId, scope })).concat(activeChecks);
  }

  readiness(task, was = task.id) {
    const current = holdsReservation(task);
    const r = {
      state: task.status, reasons: [], waitingOn: [], conflicts: [],
      holdsScopes: current && !!task.writeScopes?.length,
    };
    if (task.status === "cancelled") return r;
    const approvals = this.approvals.get(was);
    if (approvals) {
      r.approvals = approvals;
      r.reasons.push(`Waiting for explicit human approval on ${approvals.join(", ")}. Keep unrelated work moving.`);
    }
    if (task.status === "completed") {
      if (this.stale.has(task.id)) {
        r.state = "stale";
        r.waitingOn = [...this.stale.get(task.id)];
        if (!approvals) r.reasons.push(`Recheck ${r.waitingOn.join(", ")}. The recorded evidence no longer covers the current work.`);
      } else if (task.outcome === "fail") {
        r.state = "failed";
        r.reasons.push("The check failed. Fix the reported problem and run a focused recheck.");
      }
      return r;
    }
    for (const id of prerequisites(task)) {
      const input = this.tasks.get(id);
      let reason = "";
      if (!input) reason = "is missing";
      else if (input.status === "cancelled") reason = "was cancelled. Revise this dependency";
      else if (input.status !== "completed") reason = "is unfinished";
      else if (this.stale.has(id)) reason = "needs fresh evidence";
      else if (input.outcome === "fail") reason = "failed. Fix and recheck it";
      else if (current && input.resultOrder > task.startedAfter) reason = "changed after work started. Recheck the input and resume";
      if (reason) {
        r.waitingOn.push(id);
        r.reasons.push(`${id} ${reason}.`);
      }
    }
    r.conflicts = this.conflicts(task, was);
    for (const { taskId, runId, scope, external } of r.conflicts)
      r.reasons.push(`${external ? "Another work channel in this project" : taskId || "Check #" + runId} holds ${scope}.`);
    if (r.reasons.length) r.state = "waiting";
    else if (task.status === "handoff_pending") r.state = "handoff";
    else if (task.status === "blocked") r.reasons.push(task.blocker?.slice(0, 200) || "Blocked by the owner.");
    else r.state = current ? "active" : "ready";
    return r;
  }

  view(task) {
    return { dependsOn: [], writeScopes: [], ...task, readiness: this.readiness(task) };
  }

  // Called under the same write transaction as the task transition. In
  // particular another task taking a scope need not change this task's version.
  guard(task, action, was) {
    const previous = this.tasks.get(was);
    const editing = action === "edit" && holdsReservation(task);
    const changedInputs = editing && [...prerequisites(previous)].sort().join() !== [...prerequisites(task)].sort().join();
    const starting = ["accept", "accept_handoff", "resume"].includes(action) || changedInputs;
    if (task.scopesReleased && action === "complete")
      fail(409, "Resume this task to reclaim its scopes before completing it.");
    if (starting || action === "assign" || action === "cancel") delete task.scopesReleased;
    if (action === "edit" || action === "created" || action === "recheck") this.assertAcyclic(task, was);
    if (starting && prerequisites(task).length) task.startedAfter = this.order;
    if (starting || action === "complete" || editing) {
      // Completion also needs a current claim, including work that was blocked.
      const check = this.readiness({ ...task, status: "in_progress" }, was);
      if (check.conflicts.length || ((!editing || changedInputs) && (check.waitingOn.length || check.approvals)))
        fail(409, check.reasons.join(" "), { readiness: check });
    }
    if (!holdsReservation(task) || !prerequisites(task).length) delete task.startedAfter;
    if (action === "complete") task.resultOrder = this.order + 1;
  }

  // Do not wake a whole room when just one worker can now act. The task's
  // own recipients are already handled by normal task event delivery.
  affected(previous, changedId, actorId) {
    const recipients = new Set();
    for (const task of this.tasks.values()) {
      if (task.id === changedId || !task.assigneeId || task.status === "cancelled") continue;
      if (!task.dependsOn?.length && !task.writeScopes?.length && !task.covers?.length) continue;
      const old = previous.tasks.get(task.id);
      if (!old) continue;
      const before = previous.readiness(old), after = this.readiness(task);
      if (before.state === after.state && (!holdsReservation(task) || before.reasons.join() === after.reasons.join())) continue;
      for (const id of [task.assigneeId, task.handoff?.to]) {
        if (id && id !== actorId && id !== "human") recipients.add(id);
      }
    }
    return recipients;
  }
}
