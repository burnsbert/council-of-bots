import { readFileSync, readdirSync } from "node:fs";

// The seat and editable first name stay stable. A fresh context gets a separate
// membership, so earlier messages keep their original author.
export function memberName({ name, baseName, sessionNumber }) {
  return sessionNumber > 1 ? `${baseName ?? name}-${sessionNumber}` : name;
}

// Slot A-L is independent of platform. These names identify work sessions,
// not personas, and are distinct across platforms and the default library.
// The orchestrator doesn't hold a slot, so it doesn't count toward the limit.
// A platform with a secondary list has twenty-four names to choose from, but a
// channel still has twelve slots, A-L, and holds twelve agents at a time.
export const MAX_CHANNEL_AGENTS = 12;
export const channelNames = {
  codex: ["Alex", "Bianca", "Callum", "Daisy", "Ethan", "Fiona", "Gabriel", "Hannah", "Isaac", "Julia", "Kieran", "Lydia"],
  claude: ["Alice", "Benjamin", "Chloe", "Daniel", "Eliza", "Felix", "Grace", "Henry", "Isabel", "Julian", "Katherine", "Louis"],
  antigravity: ["Arlo", "Bethany", "Caleb", "Delia", "Elias", "Flora", "Gavin", "Heidi", "Ivan", "June", "Kai", "Lena"],
  opencode: ["Amelia", "Basil", "Clara", "Dexter", "Elena", "Frederick", "Gemma", "Hector", "Inez", "Jonah", "Kendra", "Lionel"],
  opencode2: ["Adrian", "Bridget", "Cyrus", "Daphne", "Evan", "Freya", "Graham", "Holly", "Idris", "Josie", "Kurt", "Lorna"],
  cursor_cli: ["Audrey", "Bruno", "Cora", "Declan", "Esme", "Finnegan", "Greta", "Harold", "Ingrid", "Jasper", "Keira", "Lorenzo"],
  cursor_ide: ["Asher", "Beatrice", "Cedric", "Dahlia", "Edwin", "Faye", "Grant", "Helena", "Ian", "Josephine", "Kenneth", "Lucia"],
  grok: ["Abigail", "Blake", "Caroline", "Damon", "Eleanor", "Francis", "Georgia", "Howard", "Imogen", "Jeremy", "Kelsey", "Lawrence"],
  copilot: ["Ambrose", "Brianna", "Colin", "Diana", "Emmett", "Felicity", "Gareth", "Harriet", "Irving", "Joanna", "Kirsten", "Lloyd"],
  vibe: ["Anastasia", "Bennett", "Camille", "Dominic", "Eloise", "Ferdinand", "Giselle", "Hubert", "Ilana", "Justin", "Klaus", "Lisette"],
  claude_desktop: ["Alistair", "Bonnie", "Conrad", "Dorothy", "Ernest", "Florence", "Gideon", "Heather", "Ignatius", "Jacqueline", "Kingsley", "Lavinia"],
  general: ["Annabel", "Bernard", "Celia", "Douglas", "Evelyn", "Fabian", "Gloria", "Hugh", "Isla", "Jerome", "Kristin", "Lewis"],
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

// The platform's name for a slot: the name at that position in its list.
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

// Shown to every agent: how to address whoever it is answering. The human's
// form of address belongs to the human alone, and an orchestrator with a custom
// name is still marked as the orchestrator wherever its name appears.
export const replyAddressing =
  'If you address a sender by name, use the name shown before "->", not the human\'s form of address; "(orchestrator)" after a name marks the channel\'s orchestrator.';
