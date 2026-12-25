// What the Cloud window's People, Devices and Agents pages say and work out,
// apart from how they are drawn (CloudPeople.tsx, CloudDevices.tsx,
// CloudAgents.tsx). Pure, so it is tested without a page
// (verify-harness/access.test.mjs). The iPhone's screens say the same by the
// same rules (`AccessWords`,
// ios/DoklinKit/Sources/DoklinKit/Models/Access.swift): change both;
// verify-harness/access-fixture.json holds them to it.

import {
  agoOrDay,
  may,
  mayInviteAgain,
  timeUntil,
  type AgentScope,
  type CloudAgent,
  type CloudDevice,
  type CloudInvite,
  type CloudMember,
  type CloudPeople,
  type CloudRole,
} from "./cloud";

/* ---------- What each page is ---------- */

export const peopleLede = (name: string): string => `Everyone in ${name}. Owners invite people and remove them.`;
export const devicesLede = (name: string): string => `The Macs, iPhones and browsers signed in to ${name}.`;
export const agentsLede = (name: string): string => `Bots that work in ${name} through the doklin command line.`;

/** Whose devices or agents a page lists. An owner has the choice; everybody
 *  else has their own, and no choice to make. */
export type Whose = "mine" | "workspace" | "others";
export const WHOSE: Record<Whose, string> = { mine: "Yours", workspace: "Workspace", others: "Other people’s" };

/* ---------- People ---------- */

export const nameOf = (person: Pick<CloudMember, "name" | "email">): string => person.name || person.email;

export const ROLES: Record<CloudRole, string> = { superadmin: "Superadmin", owner: "Owner", member: "Member" };

/** Whether anybody has ever signed in as them: until then they are invited,
 *  and that is all. */
export const hasJoined = (person: CloudMember): boolean => person.role === "superadmin" || person.lastSeenAt !== null || person.devices > 0;

/** The people here, you first, and those who are invited and have not come. */
export function rosterOf(people: CloudPeople): { here: CloudMember[]; invited: CloudMember[] } {
  const here = people.members.filter(hasJoined);
  return {
    here: [...here.filter((m) => m.id === people.me), ...here.filter((m) => m.id !== people.me)],
    invited: people.members.filter((m) => !hasJoined(m)),
  };
}

/** The code waiting for a person, for whoever may see one. */
export const codeOf = (people: CloudPeople, member: CloudMember): CloudInvite | null => people.invites.find((i) => i.memberId === member.id) ?? null;

/** Under a person's name: their address, unless it is the name, and when they
 *  were last here or how long their code has left. */
export function personLine(people: CloudPeople, member: CloudMember, now = Date.now()): string {
  const said = member.name ? [member.email] : [];
  const code = codeOf(people, member);
  if (hasJoined(member) && member.id !== people.me && member.lastSeenAt !== null) said.push(`seen ${agoOrDay(member.lastSeenAt, now)}`);
  if (code) said.push(`the code runs out in ${timeUntil(code.expiresAt, now)}`);
  else if (!hasJoined(member)) said.push(may(people, "people.invite") ? "no code is waiting" : "has not joined yet");
  return said.join(" · ");
}

/** What a person can have done to them from here, by whoever reads this: the
 *  domain refuses the rest, so nothing else is offered. Nobody changes their
 *  own row, and nobody the superadmin's. */
export function personActions(people: CloudPeople, member: CloudMember): { role: boolean; code: boolean; withdraw: boolean; remove: boolean } {
  const changeable = member.id !== people.me && member.role !== "superadmin";
  return {
    role: changeable && may(people, "people.roles"),
    code: member.id !== people.me && mayInviteAgain(people, member.id),
    withdraw: codeOf(people, member) !== null && may(people, "people.invite"),
    remove: changeable && may(people, "people.remove"),
  };
}

export const roleText = (to: "owner" | "member"): string =>
  to === "owner"
    ? "They will be able to invite and remove people, and make other owners."
    : "They keep working here, and stop being able to invite or remove people. Codes nobody has used yet are withdrawn.";

export const removePersonText = (name: string, role: CloudRole): string =>
  `Every device of theirs is signed out, and deletes what it keeps of ${name}, the next time it is used. Nothing in the cloud is deleted, and their name stays on what they wrote.` +
  (role === "owner" ? " Codes nobody has used yet are withdrawn with them." : "");

export const WITHDRAW_TEXT = "The code stops working. They stay on this list, for a new one.";

/** What an invite to the address typed comes to; `may` false: it is not this
 *  person's to make. */
export function inviteNote(people: CloudPeople, name: string, email: string): { may: boolean; text: string } {
  const typed = email.trim().toLowerCase();
  const member = people.members.find((m) => m.email.toLowerCase() === typed);
  if (!member) return { may: true, text: "They join with one line you send them. Only the code in it runs out: once they are in, they stay until an owner removes them." };
  const who = nameOf(member);
  if (member.id === people.me) return { may: true, text: "That is you. For another device of yours, Add a device under Devices is quicker." };
  if (!mayInviteAgain(people, member.id)) return { may: false, text: `${who} has signed in to ${name} before, so a new code is theirs to make, under Devices, or the superadmin’s.` };
  return hasJoined(member)
    ? { may: true, text: `${who} is in ${name} already. This makes them a fresh code to sign in with, and stops the one they had.` }
    : { may: true, text: `${who} has not joined yet. This makes them a fresh code, and stops the one they had.` };
}

/* ---------- Devices ---------- */

export const deviceName = (device: CloudDevice): string => device.deviceName || "A device";

/** Which picture a device has. The domain keeps a device's name and not its
 *  kind: a browser is called by the app itself ("Chrome on a Mac",
 *  src/web/http.ts), an iPhone and an iPad say what they are, and the rest
 *  are Macs. Nothing but the picture hangs on it. */
export type DeviceKind = "browser" | "phone" | "tablet" | "mac";
export function deviceKind(device: CloudDevice): DeviceKind {
  const name = deviceName(device);
  if (/^(A browser|Chrome|Edge|Firefox|Safari)( on .+)?$/.test(name)) return "browser";
  return /iphone/i.test(name) ? "phone" : /ipad/i.test(name) ? "tablet" : "mac";
}

export const deviceLine = (device: CloudDevice, now = Date.now()): string => `Added ${agoOrDay(device.createdAt, now)}`;

/** What signing a device out does. A list of devices does not say which are
 *  browsers, so this is true of each kind: a Mac or an iPhone deletes its
 *  copy, a browser what it stored. */
export const signOutText = (name: string): string => `It is signed out, and deletes what it keeps of ${name}, the next time it is used.`;

/** The way back in for somebody with no device left. */
export function loseEveryDevice(people: CloudPeople, domain: string): string {
  if (people.role === "superadmin")
    return `On a new Mac: the gear → Cloud… → Recover with your Cloudflare account. An agent puts a fresh key on ${domain}’s worker, and that Mac signs in as you.`;
  const superadmin = people.members.find((m) => m.role === "superadmin");
  return `${superadmin ? `${nameOf(superadmin)}, the superadmin,` : "The workspace’s superadmin"} can make you a new code to join with.`;
}

/** Whether the reader may sign out a device of `member`'s: their own, or
 *  anybody's but the superadmin's, whose devices are theirs alone. */
export const signsOut = (people: CloudPeople, member: CloudMember): boolean =>
  member.id === people.me || (member.role !== "superadmin" && may(people, "people.remove"));

/** Other people's things under the person each belongs to, in the order the
 *  people are listed; nobody who has none. */
export function byPerson<T extends { memberId: string | null }>(people: CloudPeople, things: T[]): { person: CloudMember; things: T[] }[] {
  return people.members
    .filter((person) => person.id !== people.me)
    .map((person) => ({ person, things: things.filter((t) => t.memberId === person.id) }))
    .filter((group) => group.things.length > 0);
}

/* ---------- Agents ---------- */

/** The four permissions, in the order they are shown, with what each lets an
 *  agent do. `read` is not a choice: an agent that cannot read can do
 *  nothing else. */
export const SCOPES: { scope: AgentScope; label: string; what: string }[] = [
  { scope: "read", label: "Read", what: "List, read and search documents, and read their comments" },
  { scope: "comment", label: "Comment", what: "Start, answer and remove comment threads" },
  { scope: "edit", label: "Edit", what: "Write, move and remove documents and files" },
  { scope: "publish", label: "Publish", what: "Make anything it can open public, and stop publishing" },
];

/** What a new agent starts with. Publishing is off until its person says so:
 *  a remote agent cannot be asked to confirm, so the box is the whole gate. */
export const DEFAULT_SCOPES: AgentScope[] = ["read", "comment", "edit"];

/** What the boxes come to, whichever are ticked. */
export const SCOPES_TEXT = "A change reaches it on its next command. Whatever is ticked, it can’t see or change who is here, the history or the settings.";

/** Whose a new agent is, for an owner to choose. */
export const WHOSE_AGENT = {
  mine: { label: "Yours", what: "It sees what you see: Library, your My files, and what is shared with you." },
  workspace: { label: "The workspace’s", what: "Nobody’s own, for a bot many people use. It sees Library and the private libraries it is added to, and no one’s My files." },
} as const;

/** Over the workspace agents, and over other people's. */
export const WORKSPACE_TEXT = "Bots many people use. Each sees Library and the private libraries their people add it to, and no one’s My files. Owners look after them.";
export const OTHERS_TEXT = "Each sees what its person sees. You can log one out or remove it. The rest is its person’s to change.";
export const NO_AGENTS_TEXT = "Add one for any bot that can run a command. It signs what it does with a name of its own, and you can take its access back.";

/** "Read, comment, edit". */
export function scopeWords(agent: Pick<CloudAgent, "scopes">): string {
  const said = SCOPES.filter((s) => agent.scopes.includes(s.scope)).map((s) => s.label.toLowerCase()).join(", ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** The login code nobody has used yet, while it is good. */
const codeLeft = (agent: CloudAgent, now: number): string | null => (agent.code && agent.code.expiresAt > now ? timeUntil(agent.code.expiresAt, now) : null);

/** How an agent stands, at the end of its row and under its name. */
export function agentStanding(agent: CloudAgent, now = Date.now()): string {
  if (agent.machines.length === 0) return codeLeft(agent, now) === null ? "Not logged in" : "Login code waiting";
  return agent.lastUsedAt === null ? "Not used yet" : `Used ${agoOrDay(agent.lastUsedAt, now)}`;
}

/** Under an agent's name on its own page: whose it is, and how it stands. */
export function agentLede(agent: CloudAgent, people: CloudPeople | null, now = Date.now()): string {
  const person = people?.members.find((m) => m.id === agent.memberId);
  const whose = agent.memberId === null ? "Workspace agent" : agent.mine ? "Your agent" : person ? `${nameOf(person)}’s agent` : "Somebody’s agent";
  const standing = agentStanding(agent, now);
  return `${whose} · ${standing.charAt(0).toLowerCase()}${standing.slice(1)}`;
}

/** Where an agent is logged in, while that is nowhere. */
export function nowhereText(agent: CloudAgent, now = Date.now()): string {
  const left = codeLeft(agent, now);
  return left === null ? "Nowhere yet. A login code logs it in on one machine." : `Nowhere yet. A login code is waiting, for ${left} more.`;
}

/** What is said of a waiting code where it is logged in already. */
export function waitingText(agent: CloudAgent, now = Date.now()): string | null {
  const left = codeLeft(agent, now);
  return left === null || agent.machines.length === 0 ? null : `A login code is waiting, for ${left} more.`;
}

export const LOG_OUT_TEXT = "Its next command from there is refused.";

/** What removing an agent does, by where it is logged in and whose it is. */
export function removeAgentText(agent: CloudAgent): string {
  const n = agent.machines.length;
  const bot = agent.memberId === null;
  if (n === 0) return `Its login codes stop working${bot ? ", and it comes off every library it is on" : ""}. What it wrote stays.`;
  const where = n === 1 ? "the machine" : n === 2 ? "both machines" : `all ${n.toLocaleString()} machines`;
  return `It is refused from its next command on ${where} it is logged in on${bot ? ", and comes off every library it is on" : ""}. What it wrote stays.`;
}

/** What its page says when it is somebody else's. */
export function othersAgentText(agent: CloudAgent, people: CloudPeople | null): string {
  const person = people?.members.find((m) => m.id === agent.memberId);
  return `As an owner you can log it out or remove it. The rest is ${person ? `${nameOf(person)}’s` : "its person’s"} to change.`;
}
