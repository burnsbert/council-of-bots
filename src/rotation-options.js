// Shared by the scheduler, the kickoff form and the project controls.
export const policies = {
  light:    { label: "Light",    compactions: 4, actions: 80, gapMinutes: 30 },
  balanced: { label: "Balanced", compactions: 2, actions: 40, gapMinutes: 15 },
  frequent: { label: "Frequent", compactions: 1, actions: 20, gapMinutes: 5 },
  manual:   { label: "Manual" },
};
