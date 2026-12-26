// Defaults are advice. A project can change direction without changing teams.
export const methods = {
  general: ["General project", "Test the largest uncertainty on one representative example. Split only independent work.",
    "Check the smallest useful example against the brief.", "Review the assembled result from the user's perspective."],
  software: ["Software", "Prove one user journey first. Give tightly coupled files one owner and name an integrator.",
    "Run the focused regression, type check or unit test for the changed behavior.",
    "Batch connected changes into one end-to-end check. Include failure recovery and a user-visible result."],
  ios: ["iOS app", "Separate logic from device behavior. Share one simulator reservation across related changes.",
    "Use a focused unit test, type check, build or preview. Reuse the booted simulator when appropriate.",
    "Run one integrated simulator pass after related changes land. Test earlier only for device-specific risk. Record runtime, device, build and scenario."],
  research: ["Research", "Split independent questions. Record source, date, uncertainty and disconfirming evidence before synthesizing.",
    "Check the strongest claim against its primary source.",
    "Have a second reader challenge the conclusion and audit the highest-impact citations."],
  design: ["Design", "Agree on the audience and success criteria. Compare small alternatives before polishing the selected direction.",
    "Review the relevant state at its intended size, including the empty or error state.",
    "Walk through the whole journey at representative sizes, checking interaction, accessibility and recovery."],
  incident: ["Incident", "Establish impact and containment. Reproduce the fault, keep one change owner and preserve rollback.",
    "Make a minimal reproducer fail before changing the system.",
    "Prove recovery on the affected path and check for recurrence and collateral impact."],
};

function infer(goal) {
  if (/\b(ios|ipados|iphone|swiftui|xcode|xctest)\b/i.test(goal)) return "ios";
  if (/\b(outage|incident response|service down)\b/i.test(goal)) return "incident";
  if (/\b(research|literature|sources|citations|market analysis)\b/i.test(goal)) return "research";
  if (/\b(prototype|mockups?|usability|storyboard|illustration|visual design)\b/i.test(goal)) return "design";
  if (/\b(code|api|app|software|bug|build|cli|refactor|website|tests?)\b/i.test(goal)) return "software";
  return "general";
}

export function methodDefaults(mode, goal) {
  const kind = mode === "auto" ? infer(goal) : mode;
  const [label, approach, quick, integrated] = methods[kind];
  return { kind, label, approach, quick, integrated, budgetMinutes: kind === "ios" ? 20 : 0 };
}
