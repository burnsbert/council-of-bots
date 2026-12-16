import { readSettings } from "./settings.js";

// The reviewer sees this part again when taking a review or verification task.
export const defaultReviewGuidance = `Try the original request end to end with representative, safe inputs. Use the rendered interface from the user's starting point with default settings. Judge the result and any friction. If automation skips steps or answers for the user, that experience is still unverified. Report what you saw and anything you bypassed.`;

export const defaultProjectGuidance = `Follow patterns in the existing project or prior work unless asked otherwise. For a new page, open a similar one first. Reuse layout, controls, wording and behavior. For new pages, unfamiliar widgets or major redesigns, plan the flow and layout before coding. Sketch only if useful. Skip design work for small or obvious changes.

When extending or replacing a workflow, trace the original through defaults, processing and saved state. Compare actual outputs and explain intentional differences.

${defaultReviewGuidance}

Try substantial changes early. Fix obvious problems and recheck. Preserve necessary safeguards. Reproduce reported defects, check related assumptions and add regression coverage where useful.`;

export function projectGuidance(root) {
  return readSettings(root).projectGuidance?.trim() || defaultProjectGuidance;
}
