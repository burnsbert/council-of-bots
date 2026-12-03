import { fail } from "./store.js";

// Roles are optional. An agent can have up to two. The orchestrator's are
// orchestrator and team lead; an agent leading because there is no orchestrator
// has team lead as one of its two. Every other role is a short free-form label
// for a lasting part someone plays on the team, such as "Front End" or "UX
// Design", never a task or what they are doing today. Whether a team uses them
// at all is the team lead's call. Roles are guidance, not constraints: they only
// make it more likely that related work lands with the agent that has the context.
export const MAX_ROLES = 2;
const MAX_ROLE_LENGTH = 40;
// The channel assigns these itself, so nobody can claim them as a free role.
export const structuralRoles = ["orchestrator", "team lead"];

// Tidies a list of roles from a person or an agent: trimmed, spaces collapsed,
// blanks and repeats dropped, at most two.
export function cleanRoles(input) {
  // A missing list is a mistake, not a request to clear: clearing sends [].
  if (!Array.isArray(input)) fail(400, "Send roles as a list of short labels; an empty list clears them");
  const roles = [], seen = new Set();
  for (const raw of input) {
    if (typeof raw !== "string") fail(400, "Each role must be text");
    if (/[\x00-\x1f\x7f]/.test(raw)) fail(400, "A role must be single-line text");
    const role = raw.trim().replace(/ {2,}/g, " ");
    if (!role) continue;
    if (role.length > MAX_ROLE_LENGTH) fail(400, `A role is a short label, at most ${MAX_ROLE_LENGTH} characters`);
    if (structuralRoles.includes(role.toLowerCase())) fail(400, `"${role}" is a role the channel assigns by itself`);
    if (seen.has(role.toLowerCase())) continue;
    seen.add(role.toLowerCase());
    roles.push(role);
  }
  if (roles.length > MAX_ROLES) fail(400, `An agent can have up to ${MAX_ROLES} roles`);
  return roles;
}

export const sameRoles = (a, b) => a.length === b.length && a.every((role, i) => role.toLowerCase() === b[i].toLowerCase());

export const parseStoredRoles = (json) => {
  try {
    const roles = JSON.parse(json || "[]");
    return Array.isArray(roles) ? roles.filter((r) => typeof r === "string") : [];
  } catch {
    return [];
  }
};

// What every member reads when joining.
export function roleInstructions(api) {
  return `## Roles
Roles are optional. A role is a lasting part someone plays on the team, such as "Front End", "API Work" or "UX Design". It is not a task, a ticket or what someone is working on today; the task list holds that. An agent can have up to two roles, shown in the roster and the channel snapshot. The orchestrator's are orchestrator and team lead; an agent leading because there is no orchestrator has team lead as one of its two. Most teams need no others. Whether this team uses roles is up to the orchestrator (the team lead when there is no orchestrator) and the human, so do not give yourself a role unless one of them asks you to. Where roles exist they mainly guide task assignment, so related work tends to land with the agent that already has the context, but they are guidance, not strict rules. Favor work in your roles when you choose what to pick up, and take other work when it is needed or assigned to you.
If you are asked to set roles: POST ${api}/roles with {"roles":["Front End"]}. Send an empty list to clear them. The team lead and the human can set anyone's roles by adding "agentId".

`;
}
