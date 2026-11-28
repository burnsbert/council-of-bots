import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TeamPlanner, validateTeamPlan } from "../src/team-planner.js";
import { startServer } from "../src/server.js";
import { AgentSession } from "../src/adapters.js";

const engines = [
  {
    id: "codex",
    label: "Codex",
    installed: true,
    auth: "ready",
    executable: { command: process.execPath, args: [] },
    models: [
      {
        id: "reasoner",
        label: "Reasoner",
        efforts: ["low", "high"],
        defaultEffort: "low",
      },
    ],
  },
];
const catalog = {
  list: async () => engines,
  public: (list) => list.map(({ executable, ...e }) => e),
  resolve: async (engine, model, effort) => {
    if (
      engine !== "codex" ||
      model !== "reasoner" ||
      (effort && !["low", "high"].includes(effort))
    )
      throw new Error("Unsupported runtime selection");
    return { engine: engines[0], model: engines[0].models[0] };
  },
};
const proposal = () => ({
  summary: "Three complementary investment perspectives.",
  teamSizeReason: "Three distinct styles cover the focused question.",
  agents: ["Alex", "Bea", "Chris"].map((name, i) => ({
    name,
    subtitle: ["Value Investing", "Growth Investing", "Risk Analysis"][i],
    focus: "A distinct investment lens",
    instructions:
      "Compare assumptions, costs, and evidence. State limitations.",
    temperament: "analytical",
    engine: "codex",
    model: "reasoner",
    effort: i === 2 ? "high" : "low",
    reason: "Independent methods for this question.",
  })),
});
const input = {
  title: "Investment styles",
  purpose: "Compare approaches",
  moderator: { engine: "codex", model: "reasoner", effort: "high" },
};
function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "council-planner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
async function until(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "Timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("proposal validation enforces team size, unique names, temperament and available runtime IDs", async () => {
  const good = await validateTeamPlan(
    JSON.stringify(proposal()),
    catalog,
    engines,
  );
  assert.equal(good.agents.length, 3);
  const unstyled = proposal();
  unstyled.agents[0].temperament = "none";
  assert.equal((await validateTeamPlan(JSON.stringify(unstyled), catalog, engines)).agents[0].temperament, "none");
  assert.equal(good.agents[2].effort, "high");
  assert.match(good.agents[0].persona.content, /Value Investing/);
  for (const change of [
    (p) => p.agents.pop(),
    (p) => p.agents.push(...p.agents),
    (p) => (p.agents[1].name = "alex"),
    (p) => (p.agents[0].model = "imaginary"),
    (p) => (p.agents[0].effort = "unlimited"),
    (p) => (p.agents[0].temperament = "hostile"),
  ]) {
    const p = proposal();
    change(p);
    await assert.rejects(validateTeamPlan(JSON.stringify(p), catalog, engines));
  }
  await assert.rejects(validateTeamPlan("not json", catalog, engines));
});

test("single setup session repairs malformed output, uses catalog and bounded attachment excerpts, and cleans up", async (t) => {
  const root = temp(t),
    configs = [],
    prompts = [];
  let stopped = 0;
  const planner = new TeamPlanner({
    root,
    catalog,
    personasDir: join(root, "personas"),
    sessionFactory: (config) => {
      configs.push(config);
      return {
        start: async () => {},
        stop: async () => {
          stopped++;
        },
        turn: async (p) => {
          prompts.push(p);
          return prompts.length === 1 ? "oops" : JSON.stringify(proposal());
        },
      };
    },
  });
  const job = planner.create(input, [
    {
      name: "brief.txt",
      mime: "text/plain",
      bytes: Buffer.from("a".repeat(20000)),
    },
    { name: "scan.pdf", mime: "application/pdf", bytes: Buffer.from("unread") },
  ]);
  assert.throws(() => planner.create(input), /already running/);
  await planner.jobs.get(job.id).done;
  assert.equal(planner.get(job.id).status, "ready");
  assert.equal(configs.length, 1);
  assert.equal(configs[0].setupOnly, true);
  assert.equal(configs[0].bindingPath, undefined);
  assert.equal(stopped, 1);
  assert.equal(existsSync(configs[0].workspace), false);
  const prompt = JSON.parse(prompts[0]);
  assert.equal(prompt.brief.attachments[0].excerpt.length, 16000);
  assert.equal(prompt.brief.attachments[0].truncated, true);
  assert.match(prompt.brief.attachments[1].excerpt, /Binary attachment/);
  assert.deepEqual(prompt.catalog[0].models[0].efforts, ["low", "high"]);
  assert.match(prompts[1], /failed validation/);
  await planner.close();
});

test("cancellation during discovery cannot start a late moderator", async (t) => {
  const root = temp(t);
  let release,
    starts = 0;
  const pending = new Promise((r) => {
    release = r;
  });
  const planner = new TeamPlanner({
    root,
    catalog: { ...catalog, list: () => pending },
    personasDir: join(root, "personas"),
    sessionFactory: () => {
      starts++;
    },
  });
  const job = planner.create(input);
  await planner.cancel(job.id);
  release(engines);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(starts, 0);
  assert.equal(planner.get(job.id).status, "cancelled");
  assert.equal(existsSync(join(root, "team-plans", job.id)), false);
  await planner.close();
});

test("timeout stops the moderator and later output cannot revive a failed plan", async (t) => {
  const root = temp(t);
  let reply,
    stopped = false;
  const planner = new TeamPlanner({
    root,
    catalog,
    personasDir: join(root, "personas"),
    timeoutMs: 25,
    sessionFactory: () => ({
      start: async () => {},
      turn: () =>
        new Promise((r) => {
          reply = r;
        }),
      stop: async () => {
        stopped = true;
      },
    }),
  });
  const job = planner.create(input);
  await planner.jobs.get(job.id).done;
  assert.equal(planner.get(job.id).status, "error");
  assert.equal(stopped, true);
  reply(JSON.stringify(proposal()));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(planner.get(job.id).plan, undefined);
  await planner.close();
});

test("setup API requires auth and never creates rooms or participants before explicit Start", async (t) => {
  const root = temp(t);
  let sessions = 0;
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    open: async () => {},
    participantOptions: {
      catalog,
      sessionFactory: () => {
        sessions++;
        return {
          start: async () => {},
          turn: async () => JSON.stringify(proposal()),
          stop: async () => {},
        };
      },
    },
  });
  t.after(() => app.close());
  const call = (path, method = "GET", body, auth = true) =>
    fetch(app.url + "/api" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: `Bearer ${app.browserToken}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  assert.equal((await call("/team-plans", "POST", input, false)).status, 401);
  const response = await call("/team-plans", "POST", input);
  assert.equal(response.status, 202);
  const job = await response.json();
  let result;
  for (let n = 0; n < 40; n++) {
    result = await (await call(`/team-plans/${job.id}`)).json();
    if (result.status !== "planning") break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(result.status, "ready");
  assert.equal(sessions, 1);
  assert.equal(app.store.list().length, 0);
  assert.equal(app.store.all("SELECT id FROM members").length, 0);
  assert.equal(
    (await call(`/team-plans/${job.id}`, "GET", undefined, false)).status,
    401,
  );
  assert.equal((await call(`/team-plans/${job.id}`, "DELETE")).status, 200);
  await app.close();
});

test("setup ACP moderator receives no room bridge and denies even scoped room-tool approvals", async (t) => {
  const root = temp(t),
    entry = join(root, "cli.cjs"),
    log = join(root, "calls.jsonl");
  const fixture = fileURLToPath(
    new URL("../fixtures/acp-harness.cjs", import.meta.url),
  );
  writeFileSync(
    entry,
    `globalThis.harnessFixture = ${JSON.stringify({ engine: "vibe", log })}; require(${JSON.stringify(fixture)});`,
  );
  const session = new AgentSession({
    engine: "vibe",
    executable: { command: process.execPath, args: [entry] },
    model: "reasoner",
    effort: "high",
    instructions: "Design a team.",
    workspace: root,
    setupOnly: true,
  });
  t.after(() => session.stop());
  await session.start();
  const reply = JSON.parse(await session.turn("Design the lineup"));
  assert.deepEqual(reply.bridge, []);
  assert.deepEqual(reply.decisions, Array(7).fill("deny"));
  await session.stop();
});

test("setup planner reads code attachments, guards NUL binaries, accepts null effort/blank purpose, and codex setupOnly omits MCP override", async (t) => {
  const root = temp(t);
  const pNullEffort = proposal();
  delete pNullEffort.agents[0].effort;
  pNullEffort.agents[1].effort = null;
  const fenced = "```json " + JSON.stringify(pNullEffort) + " ```";
  const validated = await validateTeamPlan(fenced, catalog, engines);
  assert.equal(validated.agents[0].effort, "low");
  assert.equal(validated.agents[1].effort, "low");

  const prompts = [];
  const planner = new TeamPlanner({
    root,
    catalog,
    personasDir: join(root, "personas"),
    sessionFactory: () => ({
      start: async () => {},
      stop: async () => {},
      turn: async (prompt) => {
        prompts.push(prompt);
        return JSON.stringify(proposal());
      },
    }),
  });
  const job = planner.create({ ...input, purpose: "   \n  " }, [
    {
      name: "server.js",
      mime: "application/octet-stream",
      bytes: Buffer.from("export const ok = true;\n"),
    },
    {
      name: "misnamed.txt",
      mime: "text/plain",
      bytes: Buffer.from([0x61, 0x00, 0x62]),
    },
  ]);
  await planner.jobs.get(job.id).done;
  assert.equal(planner.get(job.id).status, "ready");
  const sent = JSON.parse(prompts[0]);
  assert.equal(sent.brief.purpose, "");
  assert.match(sent.brief.attachments[0].excerpt, /export const ok = true/);
  assert.match(sent.brief.attachments[1].excerpt, /Binary attachment/);
  await planner.close();

  // Verify codex setupOnly does not send a broken mcp_servers.council_session override.
  const codexLog = join(root, "codex.jsonl");
  const codexCli = join(root, "codex.cjs");
  writeFileSync(
    codexCli,
    `const { appendFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  appendFileSync(${JSON.stringify(codexLog)}, line + "\\n");
  if (m.method === "initialize") process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + "\\n");
  if (m.method === "thread/start") process.stdout.write(JSON.stringify({ id: m.id, result: { thread: { id: "t-1" } } }) + "\\n");
});`,
  );
  const codexSession = new AgentSession({
    engine: "codex",
    executable: { command: process.execPath, args: [codexCli] },
    model: "reasoner",
    effort: "high",
    instructions: "Design a team.",
    workspace: root,
    setupOnly: true,
  });
  t.after(() => codexSession.stop());
  await codexSession.start();
  await codexSession.stop();
  const { readFileSync } = await import("node:fs");
  const calls = readFileSync(codexLog, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const startCall = calls.find((c) => c.method === "thread/start");
  assert.equal(startCall.params.config, undefined);
});

test("setup moderator defaults to high thinking level when omitted and supported, while honoring explicit overrides", async (t) => {
  const root = temp(t);
  const customEngines = [
    {
      id: "codex",
      label: "Codex",
      installed: true,
      auth: "ready",
      executable: { command: process.execPath, args: [] },
      models: [
        {
          id: "reasoner",
          label: "Reasoner",
          efforts: ["low", "high"],
          defaultEffort: "low",
        },
        {
          id: "basic",
          label: "Basic",
          efforts: ["low", "medium"],
          defaultEffort: "medium",
        },
      ],
    },
  ];
  const customCatalog = {
    list: async () => customEngines,
    public: (list) => list.map(({ executable, ...e }) => e),
    resolve: async (engine, model, effort) => {
      const e = customEngines.find((x) => x.id === engine);
      const m = e?.models.find((x) => x.id === model);
      if (!m || (effort && !m.efforts.includes(effort)))
        throw new Error("Unsupported runtime selection");
      return { engine: e, model: m };
    },
  };
  const observedEfforts = [];
  const planner = new TeamPlanner({
    root,
    catalog: customCatalog,
    personasDir: join(root, "personas"),
    sessionFactory: (config) => {
      observedEfforts.push(config.effort);
      return {
        start: async () => {},
        stop: async () => {},
        turn: async () => JSON.stringify(proposal()),
      };
    },
  });
  for (const moderator of [
    { engine: "codex", model: "reasoner" },
    { engine: "codex", model: "reasoner", effort: "" },
    { engine: "codex", model: "reasoner", effort: "low" },
    { engine: "codex", model: "basic" },
  ]) {
    const job = planner.create({ title: "Defaults", moderator });
    await planner.jobs.get(job.id).done;
    assert.equal(planner.get(job.id).status, "ready");
  }
  assert.deepEqual(observedEfforts, ["high", "low", "low", "medium"]);
  await planner.close();
});

test("moderator receives the local persona library and can mix existing library personas and custom personas with chosen temperaments", async (t) => {
  const root = temp(t),
    personasDir = join(root, "personas"),
    prompts = [];
  const planner = new TeamPlanner({
    root,
    catalog,
    personasDir,
    sessionFactory: () => ({
      start: async () => {},
      stop: async () => {},
      turn: async (p) => {
        prompts.push(p);
        return JSON.stringify({
          summary:
            "Mixes Archie and Truett from the library with a custom domain specialist.",
          teamSizeReason: "Three complementary lenses cover this task.",
          agents: [
            {
              personaId: "archie.md",
              temperament: "decisive",
              engine: "codex",
              model: "reasoner",
              effort: "high",
              reason: "Existing architecture persona with decisive framing.",
            },
            {
              personaId: "truett.md",
              temperament: "challenging",
              engine: "codex",
              model: "reasoner",
              effort: "high",
              reason: "Existing security persona fits directly.",
            },
            {
              personaId: "",
              name: "Elena",
              subtitle: "Billing Systems",
              focus: "Ledger consistency and idempotent payment retries",
              instructions:
                "Audit ledger invariants, reconciliation gaps, and payment retry safety.",
              temperament: "perfectionist",
              engine: "codex",
              model: "reasoner",
              effort: "low",
              reason: "Custom billing specialist fills a domain gap.",
            },
          ],
        });
      },
    }),
  });
  const job = planner.create(input);
  await planner.jobs.get(job.id).done;
  const result = planner.get(job.id);
  assert.equal(result.status, "ready");
  const sent = JSON.parse(prompts[0]);
  assert.ok(
    sent.personas.some(
      (p) => p.id === "archie.md" && p.defaultTemperament === "analytical",
    ),
  );
  assert.equal(result.plan.agents[0].source, "library");
  assert.equal(result.plan.agents[0].personaId, "archie.md");
  assert.equal(result.plan.agents[0].persona.name, "Archie");
  assert.equal(result.plan.agents[0].persona.filename, "archie.md");
  assert.equal(result.plan.agents[0].temperament, "decisive");
  assert.match(result.plan.agents[0].persona.content, /# Archie/);
  assert.equal(result.plan.agents[1].source, "library");
  assert.equal(result.plan.agents[1].temperament, "challenging");
  assert.equal(result.plan.agents[2].source, "dynamic");
  assert.equal(result.plan.agents[2].personaId, undefined);
  assert.equal(result.plan.agents[2].persona.name, "Elena");
  assert.equal(result.plan.agents[2].temperament, "perfectionist");

  // Validation rejects unknown personaId, duplicate names across library + custom, and missing temperament.
  const library = [
    {
      id: "archie.md",
      name: "Archie",
      content:
        "---\nname: Archie\ntemperament: analytical\n---\n\n# Archie\n\nArchitecture.",
    },
  ];
  for (const badAgents of [
    [
      {
        personaId: "missing.md",
        temperament: "analytical",
        engine: "codex",
        model: "reasoner",
        effort: "low",
        reason: "Bad id",
      },
      ...proposal().agents.slice(1),
    ],
    [
      {
        personaId: "archie.md",
        temperament: "analytical",
        engine: "codex",
        model: "reasoner",
        effort: "low",
        reason: "Library",
      },
      { ...proposal().agents[1], name: "Archie" },
      proposal().agents[2],
    ],
    [
      {
        personaId: "archie.md",
        engine: "codex",
        model: "reasoner",
        effort: "low",
        reason: "Missing temperament",
      },
      ...proposal().agents.slice(1),
    ],
  ]) {
    await assert.rejects(
      validateTeamPlan(
        JSON.stringify({
          summary: "Test",
          teamSizeReason: "Three agents",
          agents: badAgents,
        }),
        catalog,
        engines,
        library,
      ),
    );
  }
  await planner.close();
});
