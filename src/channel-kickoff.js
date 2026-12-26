import { createHash, randomUUID } from "node:crypto";
import { realpathSync, rmdirSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { MAX_CHANNEL_AGENTS } from "./channel-names.js";
import { cleanRoles } from "./channel-roles.js";
import { rotationMode } from "./rotation-policy.js";
import { engineNames } from "./engines.js";
import { channelFolder, pathInside } from "./session-access.js";
import { orchestratorName } from "./settings.js";
import { fail, string } from "./store.js";

// These are saved on each seat, so they survive a stop and a new session.
// The current roster, not the original assignment, determines authority.
const instructions = [
  "Check the current roster, project brief, period focus and existing tasks before acting.",
  "If you are the orchestrator, take the lead now. Set the next measurable outcome. As members join, check /work-brief for their model, thinking level, workload and optional roles. Give each needed member a distinct assignment. Reconcile unfinished assignments before restarting work.",
  "Otherwise, wait for an assignment from the orchestrator or Human before taking work. If the orchestrator seat is still joining, stay idle even if you temporarily appear as team lead. Accept the task before editing or running checks.",
].join("\n");

const optional = (value, label, max) => value == null || value === "" ? "" : string(value, label, max);
const sameRequest = (prior, fingerprint) => {
  if (prior.fingerprint !== fingerprint)
    fail(409, "That kickoff request ID was already used for another project or team.", { code: "different_request" });
};

function profile(raw, label) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(400, `Choose a platform for ${label}`);
  const engine = string(raw.engine, "Platform", 100);
  if (!Object.hasOwn(engineNames, engine)) fail(400, `Unknown platform for ${label}`);
  const model = optional(raw.model, "Model", 200), effort = optional(raw.effort, "Thinking level", 100);
  const roles = cleanRoles(Object.hasOwn(raw, "roles") ? raw.roles : raw.role == null ? [] : [raw.role]);
  return { engine, model, effort, roles };
}

function project(body) {
  const requestId = string(body?.requestId, "Request ID", 100);
  const purpose = string(body.purpose, "Project brief", 12000);
  const headline = purpose.split(/\r?\n/, 1)[0].replace(/^#+\s*/, "").trim() || purpose;
  const inferred = [...headline].length > 72 ? [...headline].slice(0, 71).join("").trimEnd() + "…" : headline;
  const title = optional(body.title, "Title", 160) || inferred;
  const projectPath = optional(body.projectPath, "Project folder", 2000);
  if (typeof body.start !== "boolean") fail(400, "Choose whether to start the team now");
  if (body.orchestrationOnly !== undefined && typeof body.orchestrationOnly !== "boolean") fail(400, "orchestrationOnly must be boolean");
  const lead = body.lead == null ? null : profile(body.lead, "the orchestrator");
  const workers = body.workers ?? [];
  if (!Array.isArray(workers) || workers.length > MAX_CHANNEL_AGENTS)
    fail(400, `Choose up to ${MAX_CHANNEL_AGENTS} workers`);
  if (!lead && (workers.length || body.start)) fail(400, "Choose an orchestrator to start or stage a team");
  if (lead && !projectPath) fail(400, "Choose a project folder for this team");
  const team = lead ? [lead, ...workers.map((w, i) => profile(w, `worker ${i + 1}`))] : [];
  return { requestId, purpose, title, projectPath, start: body.start, orchestrationOnly: !!body.orchestrationOnly, team,
    ...(body.rotationMode == null ? {} : { rotationMode: rotationMode(body.rotationMode) }) };
}

// A project is a Files root as well as the team's initial working directory.
// Keep credentials and other channels' files out of it, including through a
// symlink or junction. This does not sandbox the user's CLI.
export function kickoffFolder(root, path) {
  let directory;
  try {
    if (isAbsolute(path) && statSync(path).isDirectory()) directory = realpathSync(path);
  } catch { /* report a missing or inaccessible directory below */ }
  if (!directory) fail(400, "Choose an existing project folder with an absolute path", { code: "invalid_folder" });
  const data = realpathSync(root);
  if (pathInside(directory, [data]) || pathInside(data, [directory]))
    fail(400, "Choose a project folder separate from the Council data folder. Neither may contain the other.", { code: "council_folder" });
  return directory;
}

// An unavailable worker is a correctable form error, not a reason to start
// half the team. Staging, on the other hand, needs no CLI or model access.
async function checkTools(c, team) {
  const engines = [...new Set(team.map((person) => person.engine))];
  const tools = new Map(await Promise.all(engines.map(async (engine) =>
    [engine, await c.launch.tools(engine, team.find((p) => p.engine === engine))],
  )));
  for (const person of team) validateProfile(tools.get(person.engine), person);
}

export function validateProfile(tool, { engine, model, effort }) {
    const label = engineNames[engine];
    if (!tool?.executable) fail(409, `${label} is not installed. Choose another platform or save this team for later.`, { code: "not_installed" });
    if (tool.auth === "required") fail(409, `Sign in to ${label} and refresh the platform list before starting.`, { code: "sign_in" });
    if (tool.error) fail(409, `${label} is unavailable. ${tool.error}`, { code: "unavailable" });
    const models = tool.models || [];
    const selected = model ? models.find((m) => m.id === model || m.model === model) : models.find((m) => m.isDefault || m.id === "default");
    if (model && !selected) fail(409, `Choose an available model for ${label}.`, { code: "unknown_model" });
    if (effort && !(selected ? [selected] : models).some((m) => m.efforts?.includes(effort)))
      fail(409, `Choose a supported thinking level for ${label}.`, { code: "unknown_effort" });
}

function create(c, spec, fingerprint) {
  const { requestId, title, purpose, projectPath, team, orchestrationOnly } = spec;
  const id = randomUUID(), seatIds = [];
  try {
    c.atomic(() => {
      c.create({ title, purpose, projectPath: projectPath || undefined, teamSetup: !!team.length, rotationMode: spec.rotationMode }, { id });
      if (orchestrationOnly) c.setOrchestrationOnly(id, true);
      const names = new Set();
      for (const [index, person] of team.entries()) {
        const lead = index === 0;
        const choice = lead ? null : c.availableSlot(id, person.engine);
        const name = lead ? orchestratorName(c.root) : choice.name;
        const key = name?.normalize("NFKC").toLowerCase();
        if (!key || names.has(key)) fail(409, `No unused names remain for ${engineNames[person.engine]}. Add a secondary name list.`);
        names.add(key);
        const seat = c.seats.create(id, { ...person, name, instructions, requestedCwd: projectPath, orchestratorLead: lead });
        if (lead) c.lead.set(id, seat.id, { leadKind: "orchestrator", version: seat.version });
        else c.run("INSERT INTO channel_name_reservations(seatId,slot,name) VALUES(?,?,?)", seat.id, choice.slot, name);
        seatIds.push(seat.id);
      }
      c.run("INSERT INTO channel_kickoffs(requestId,fingerprint,channelId) VALUES(?,?,?)", requestId, fingerprint, id);
    });
  } catch (error) {
    // The SQL rollback cannot remove the empty notes directory. Never
    // remove user data or a directory belonging to a committed channel.
    if (!c.get("SELECT 1 FROM channels WHERE id=?", id)) {
      try { rmdirSync(channelFolder(c.root, id)); } catch { /* missing or no longer empty */ }
    }
    throw error;
  }
  return { id, seatIds };
}

async function execute(c, spec, fingerprint) {
  const { requestId, projectPath, start, team } = spec;
  const prior = c.get("SELECT * FROM channel_kickoffs WHERE requestId=?", requestId);
  if (prior) {
    sameRequest(prior, fingerprint);
    const snapshot = c.snapshot(prior.channelId);
    const saved = c.get("SELECT results FROM channel_start_requests WHERE channelId=? AND requestId=?", prior.channelId, requestId);
    // A server interruption could have happened after a process started.
    // Return the existing project. Never repeat an uncertain launch.
    const results = saved ? JSON.parse(saved.results) : start ? snapshot.seats.map(({ id: seatId }) => ({
      seatId, code: "interrupted", error: "Startup was interrupted. Check this member before starting it again.",
    })) : [];
    return { requestId, snapshot, results };
  }
  const folder = projectPath && kickoffFolder(c.root, projectPath);
  if (start) await checkTools(c, team);
  const { id, seatIds } = create(c, { ...spec, projectPath: folder }, fingerprint);
  const results = start ? (await c.launch.start(id, { requestId, seatIds }, { leadFirst: true })).results : [];
  return { requestId, snapshot: c.snapshot(id), results };
}

// A double click or a lost HTTP response must not create another project or
// another set of terminals. Share the in-flight operation, then replay from SQL.
export async function kickoff(channels, body) {
  const spec = project(body), { requestId } = spec;
  const fingerprint = createHash("sha256").update(JSON.stringify(spec)).digest("hex");
  const pending = channels.launch.kickoffs;
  const running = pending.get(requestId);
  if (running) {
    sameRequest(running, fingerprint);
    return running.promise;
  }
  const promise = execute(channels, spec, fingerprint);
  pending.set(requestId, { fingerprint, promise });
  try { return await promise; } finally { pending.delete(requestId); }
}
