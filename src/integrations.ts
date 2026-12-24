// The integrations: the services whose content Doklin brings in as notes
// (docs/cloud-people-agents.md, *Integrations*). A person connects their own
// account in the Cloud window; the domain's worker does the rest
// (cloud-worker/src/integrations.ts).
//
// What a service brings in is signed `author`, an id of its own kind (`x-`):
// neither a person's nor an agent's, and nobody's to sign in with. It is the
// service's, not the connection's, so a note still says where it came from
// once its connection is gone. The apps read the names from `/api/meta`; the
// worker and the browser version read them here.

export type IntegrationId = "fireflies" | "granola";

export type Integration = {
  id: IntegrationId;
  /** What its notes are made by. */
  author: string;
  name: string;
};

export const FIREFLIES: Integration = { id: "fireflies", author: "x-fireflies", name: "Fireflies" };

export const GRANOLA: Integration = { id: "granola", author: "x-granola", name: "Granola" };

export const INTEGRATIONS: readonly Integration[] = [FIREFLIES, GRANOLA];

/** How often a service that does not call is asked for what is new, in
 *  minutes, for its person to choose from; and until they do. */
export const CHECK_EVERY: readonly number[] = [15, 30, 60, 180, 360, 1440];
export const CHECK_EVERY_DEFAULT = 180;

/** How many of its folders there a connection can be limited to. */
export const ONLY_MOST = 10;

/** The integration whose notes are signed `id`, or null: a person's id, an
 *  agent's. */
export const integrationBy = (id: string | null | undefined): Integration | null => INTEGRATIONS.find((one) => one.author === id) ?? null;
