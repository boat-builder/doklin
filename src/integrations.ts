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

export type IntegrationId = "fireflies";

export type Integration = {
  id: IntegrationId;
  /** What its notes are made by. */
  author: string;
  name: string;
};

export const FIREFLIES: Integration = { id: "fireflies", author: "x-fireflies", name: "Fireflies" };

export const INTEGRATIONS: readonly Integration[] = [FIREFLIES];

/** The integration whose notes are signed `id`, or null: a person's id, an
 *  agent's. */
export const integrationBy = (id: string | null | undefined): Integration | null => INTEGRATIONS.find((one) => one.author === id) ?? null;
