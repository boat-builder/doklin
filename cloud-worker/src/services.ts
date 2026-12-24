// The services an integration is with, as the worker knows them: everything
// that is a service's own, asked by its id. What holds for any of them is
// connections.ts (a thing becomes a note), checks.ts (a service that does
// not call is asked) and integrations.ts (the routes).
//
// A service is reached in one of two ways, which a connection remembers
// (`how`). By an API key its person pasted (`keyed`): the service then calls
// the domain when something is ready. Or signed in there (`signedIn`): it
// never calls, and is asked every so often. One with both is its person's to
// choose, and to change later.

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

/** What a key opened: whose account it is of, and, where the service lets a
 *  key do that, the webhook made there with it: its id, and the secret it
 *  signs with. Without one its person makes it by hand. */
export type Opened = { account: Account; webhook?: { id: string; secret: string } };

/** What is wanted of what a service calls about: its own person's things, of
 *  the folders `only` there when it names any. */
export type Wanted = { email: string; only: readonly string[] };

export type Keyed = {
  /** Try a key, and have the service call `hook` where the key can. `no`: a
   *  sentence for the person whose key does not do. */
  open(key: string, hook: string): Promise<Opened | { no: string } | "down">;
  /** Delete the webhook `open` made. Whether it is gone. */
  close?(key: string, id: string): Promise<boolean>;
  read(key: string, item: string, wanted: Wanted): Promise<Meeting | Unread>;
  /** What `email` made there since `since` and is ready. Asked once, when a
   *  key takes over: nobody was called about what was ready before it. */
  madeSince?(key: string, email: string, since: number): Promise<Listed[] | "down">;
  folders?(key: string): Promise<{ id: string; name: string }[] | Unread>;
  /** Whether `body` was signed with `secret`. */
  signed(secret: string, body: Uint8Array, headers: Headers): Promise<boolean>;
  /** What a call says, or null for one about anything else. */
  ready(body: Uint8Array): Ready | null;
};

export type Service = Integration & {
  look: Look;
  /** Reached with an API key. */
  keyed?: Keyed;
  /** Reached by signing in: with the access its sign-in gave. */
  signedIn?: { reach(access: string): Promise<Reach | Unread> };
};

const SERVICES: Record<IntegrationId, Service> = { fireflies: FIREFLIES_SERVICE, granola: GRANOLA_SERVICE };

/** The service called `id`, or null. */
export const serviceBy = (id: string | undefined): Service | null => (id !== undefined && Object.hasOwn(SERVICES, id) ? SERVICES[id as IntegrationId] : null);
