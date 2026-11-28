// Deterministic UI test server. No external AI calls or production data.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
const root = mkdtempSync(join(tmpdir(), "council-team-ui-"));
const engines = ["codex", "claude"].map((id) => ({
  id,
  label: id === "codex" ? "Codex" : "Claude",
  installed: true,
  auth: "ready",
  source: "test fixture",
  models: [
    {
      id: "reasoner",
      resolvedModel: "reasoner",
      label: "Reasoner",
      efforts: ["low", "high"],
      defaultEffort: "low",
    },
    {
      id: "fast",
      resolvedModel: "fast",
      label: "Fast",
      efforts: [],
      defaultEffort: "",
    },
  ],
}));
const catalog = {
  list: async () => engines,
  public: (e) => e,
  resolve: async (id, modelId, effort) => {
    const engine = engines.find((e) => e.id === id),
      model = engine?.models.find((m) => m.id === modelId);
    if (!model || (effort && !model.efforts.includes(effort)))
      throw new Error("Invalid test runtime");
    return { engine, model };
  },
};
const sessions = [];
const save = () =>
  writeFileSync(join(root, "sessions.json"), JSON.stringify(sessions, null, 2));
const app = await startServer({
  root,
  port: 0,
  personasDir: join(root, "personas"),
  open: async () => {},
  participantOptions: {
    catalog,
    sessionFactory: (config) => {
      const item = {
        setupOnly: !!config.setupOnly,
        engine: config.engine,
        model: config.model,
        effort: config.effort,
        instructions: config.instructions,
        stopped: false,
      };
      sessions.push(item);
      save();
      let unblock;
      return {
        start: async () => {},
        stop: async () => {
          item.stopped = true;
          save();
          unblock?.("cancelled");
        },
        turn: async (text) => {
          if (!config.setupOnly)
            return text.startsWith("BID REQUEST")
              ? "5"
              : text.startsWith("ROUND ZERO")
                ? "Prepared"
                : "[quiet]";
          if (text.includes("Slow setup"))
            return new Promise((r) => {
              unblock = r;
            });
          if (
            text.includes("Invalid setup") ||
            text.startsWith("The proposal failed")
          )
            return "invalid";
          return JSON.stringify({
            summary: "A team covering three investment styles.",
            teamSizeReason:
              "Three complementary perspectives suit this focused comparison.",
            agents: ["Alex", "Bea", "Chris"].map((name, i) => ({
              name,
              subtitle: [
                "Value Investing",
                "Growth Investing",
                "Risk Analysis",
              ][i],
              focus: [
                "Business value and margin of safety",
                "Growth durability",
                "Diversification and downside",
              ][i],
              instructions: `Evaluate ${["valuation assumptions", "growth expectations", "portfolio risk"][i]}. State uncertainty and identify evidence that could change the conclusion.`,
              temperament: ["analytical", "exploratory", "challenging"][i],
              engine: i === 1 ? "claude" : "codex",
              model: "reasoner",
              effort: i === 2 ? "high" : "low",
              reason:
                "This perspective adds an independent method; the reasoning model supports comparing assumptions.",
            })),
          });
        },
      };
    },
  },
});
console.log(JSON.stringify({ url: app.url, root }));
await app.closed;
rmSync(root, { recursive: true, force: true });
