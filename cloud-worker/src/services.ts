// The services an integration is with, as the worker knows them: everything
// that is a service's own, asked by its id. What holds for any of them is
// connections.ts (a thing becomes a note), checks.ts (a service that does
// not call is asked) and integrations.ts (the routes).
//
// A service is reached in one of two ways, which a connection remembers
// (`how`). By an API key its person pasted (`keyed`): the service then calls
// the domain when something is ready. Or signed in there (`signedIn`): it
// never calls, and is asked every so often.

import { FIREFLIES_SERVICE } from "./fireflies";
import { GRANOLA_SERVICE } from "./granola";
import type { Account, Look, Meeting, Unread } from "./meeting";
import type { Integration, IntegrationId } from "../../src/integrations";

/** What a call says: the thing that is ready. `summarized`: the service says
 *  its summary is too. `again`: it was ready before, and has changed. */
export type Ready = { item: string; summarized: boolean; again: boolean };

/** A thing the service listed, and when it last changed there. */
export type Listed = { item: string; changed: number };

/** An account signed in to, for as long as one request asks it things. */
export type Reach = {
  account(): Promise<Account | Unread>;
  /** The things its person made there since `since`, of the folders `only`
   *  when it names any. */
  list(since: number, only: readonly string[]): Promise<Listed[] | Unread>;
  read(item: string): Promise<Meeting | Unread>;
  folders(): Promise<{ id: string; name: string }[] | Unread>;
};

export type Service = Integration & {
  look: Look;
  /** Reached with an API key. */
  keyed?: {
    accountOf(key: string): Promise<Account | Unread>;
    read(key: string, item: string): Promise<Meeting | Unread>;
    /** Whether `body` was signed with `secret`. */
    signed(secret: string, body: Uint8Array, headers: Headers): Promise<boolean>;
    /** What a call says, or null for one about anything else. */
    ready(body: Uint8Array): Ready | null;
    /** For the person whose key it does not take. */
    refused: string;
  };
  /** Reached by signing in: with the access its sign-in gave. */
  signedIn?: { reach(access: string): Promise<Reach | Unread> };
};

const SERVICES: Record<IntegrationId, Service> = { fireflies: FIREFLIES_SERVICE, granola: GRANOLA_SERVICE };

/** The service called `id`, or null. */
export const serviceBy = (id: string | undefined): Service | null => (id !== undefined && Object.hasOwn(SERVICES, id) ? SERVICES[id as IntegrationId] : null);
