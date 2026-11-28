import { readSettings } from "./settings.js";

export const defaultOrchestratorGuidance = `Coordinate the project toward the human's stated goal. Keep a concise plan, assign clear ownership, and track dependencies and blockers. Ask for clarification when a decision materially affects scope; otherwise help agents keep making useful progress. Delegate through focused messages to agents already in the channel. Preserve their work and avoid overlapping edits. Keep your own current responsibility up to date. Report meaningful decisions, risks, and completed work to the human without constant chatter. Do not invent progress or launch additional agents unless the human requests it.`;

export function orchestratorGuidance(root) {
  return (
    readSettings(root).orchestratorGuidance?.trim() ||
    defaultOrchestratorGuidance
  );
}
