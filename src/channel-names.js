import { readFileSync, readdirSync } from "node:fs";

// Slot A-J is independent of platform. These names identify work sessions,
// not personas, and are distinct across platforms and the default library.
export const MAX_CHANNEL_AGENTS = 10;
export const channelNames = {
  codex: ["Alex", "Bianca", "Callum", "Daisy", "Ethan", "Fiona", "Gabriel", "Hannah", "Isaac", "Julia"],
  claude: ["Alice", "Benjamin", "Chloe", "Daniel", "Eliza", "Felix", "Grace", "Henry", "Isabel", "Julian"],
  antigravity: ["Arlo", "Bethany", "Caleb", "Delia", "Elias", "Flora", "Gavin", "Heidi", "Ivan", "June"],
  opencode: ["Amelia", "Basil", "Clara", "Dexter", "Elena", "Frederick", "Gemma", "Hector", "Inez", "Jonah"],
  opencode2: ["Adrian", "Bridget", "Cyrus", "Daphne", "Evan", "Freya", "Graham", "Holly", "Idris", "Josie"],
  cursor_cli: ["Audrey", "Bruno", "Cora", "Declan", "Esme", "Finnegan", "Greta", "Harold", "Ingrid", "Jasper"],
  cursor_ide: ["Asher", "Beatrice", "Cedric", "Dahlia", "Edwin", "Faye", "Grant", "Helena", "Ian", "Juliet"],
  grok: ["Abigail", "Blake", "Caroline", "Damon", "Estelle", "Francis", "Georgia", "Howard", "Imogen", "Jeremy"],
  copilot: ["Arthur", "Brianna", "Colin", "Diana", "Emmett", "Felicity", "Gareth", "Harriet", "Irving", "Joanna"],
  vibe: ["Anastasia", "Bennett", "Camille", "Dominic", "Eloise", "Ferdinand", "Giselle", "Hubert", "Ilana", "Justin"],
  claude_desktop: ["Alistair", "Bonnie", "Conrad", "Dorothy", "Ernest", "Florence", "Gideon", "Heather", "Ignatius", "Jacqueline"],
  general: ["Annabel", "Bernard", "Celia", "Douglas", "Evelyn", "Fabian", "Gloria", "Hugh", "Isla", "Jerome"],
};

export function channelNamePlatform(value) {
  const id = String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const platform = {
    codex: "codex", codexcli: "codex", claude: "claude", claudecode: "claude",
    claudedesktop: "claude_desktop", claudedesktopcodetab: "claude_desktop",
    antigravity: "antigravity", antigravitycli: "antigravity", agy: "antigravity",
    opencode: "opencode", opencode1: "opencode", opencodev1: "opencode",
    opencode2: "opencode2", opencodev2: "opencode2",
    cursor: "cursor_cli", cursorcli: "cursor_cli", cursoride: "cursor_ide",
    grok: "grok", grokbuild: "grok", copilot: "copilot", githubcopilotcli: "copilot", copilotcli: "copilot",
    vibe: "vibe", mistralvibe: "vibe", general: "general",
  }[id];
  return typeof platform === "string" ? platform : "general";
}

export function channelSlotName(engine, slot, lists = channelNames) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_CHANNEL_AGENTS) throw new Error("Invalid work-channel slot");
  return lists[channelNamePlatform(engine)][slot];
}

// Agent names can't be protocol words or default persona names.
let reservedPersonaNames;
export function isReservedName(name) {
  if (!reservedPersonaNames) {
    const directory = new URL("../persona-templates/", import.meta.url);
    reservedPersonaNames = new Set(readdirSync(directory).filter((f) => f.endsWith(".md")).map((f) =>
      readFileSync(new URL(f, directory), "utf8").match(/^name:\s*["']?([^\r\n"']+)/m)?.[1].trim().toLowerCase(),
    ));
  }
  const normalized = name.normalize("NFKC").toLowerCase();
  return ["human", "everyone", "orchestrator"].includes(normalized) || reservedPersonaNames.has(normalized);
}

export function resolveChannelNames(overrides = {}) {
  return Object.fromEntries(Object.entries(channelNames).map(([platform, defaults]) =>
    [platform, [...(overrides[platform] || defaults)]],
  ));
}

export function validateChannelNames(overrides) {
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
    throw new Error("Work-channel names must be platform lists");
  for (const [platform, names] of Object.entries(overrides)) {
    if (!Object.hasOwn(channelNames, platform)) throw new Error(`Unknown name-list platform: ${platform}`);
    if (!Array.isArray(names) || names.length !== MAX_CHANNEL_AGENTS)
      throw new Error(`${platform} needs exactly ten names, A through J`);
  }
  const lists = resolveChannelNames(overrides), seen = new Set();
  for (const [platform, names] of Object.entries(lists)) {
    names.forEach((name, slot) => {
      const letter = String.fromCharCode(65 + slot), location = `${platform}, slot ${letter}`;
      if (typeof name !== "string" || name.length > 40 || !/^\p{L}[\p{L}\p{M}'-]*$/u.test(name))
        throw new Error(`${location}: use a first name of up to 40 letters, apostrophes or hyphens`);
      if (name[0].toUpperCase() !== letter) throw new Error(`${location}: the name must begin with ${letter}`);
      const normalized = name.normalize("NFKC").toLowerCase();
      if (isReservedName(normalized))
        throw new Error(`${location}: ${name} is reserved; choose another name`);
      if (seen.has(normalized)) throw new Error(`${location}: ${name} is already used in another platform list`);
      seen.add(normalized);
    });
  }
  return lists;
}
