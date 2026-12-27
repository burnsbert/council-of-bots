// Shared by the scheduler, the kickoff form and the project controls.
export const policies = {
  light:    { label: "Light",    compactions: 4, gapMinutes: 30 },
  balanced: { label: "Balanced", compactions: 2, gapMinutes: 15 },
  frequent: { label: "Frequent", compactions: 1, gapMinutes: 5 },
  manual:   { label: "Manual" },
};
