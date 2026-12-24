// Granola, one of the services whose meetings become notes (services.ts), and
// reached in both ways, as its person chooses:
//
//   · signed in to (granolaMcp.ts), on any plan, the free one too: it is
//     asked for what is new every so often, and gives no transcript;
//   · by an API key (granolaApi.ts), which its Business and Enterprise plans
//     have: it calls when a meeting is written up, and gives the transcript.
//
// A meeting has one id in both, so whoever goes from one to the other gets
// no second note of it.

import { KEYED } from "./granolaApi";
import { reach } from "./granolaMcp";
import type { Service } from "./services";
import { GRANOLA } from "../../src/integrations";

export const GRANOLA_SERVICE: Service = {
  ...GRANOLA,
  look: { link: "Notes in Granola", headings: true },
  keyed: KEYED,
  signedIn: { reach },
};
