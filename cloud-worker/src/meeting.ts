// A meeting another service took down, and the note it is here: what holds
// whichever service it was (services.ts). Every word of it is an outsider's
// and is made to do nothing (outsideText.ts).

import { sha256Hex } from "./crypto";
import { oneLineOf, plainLine, plainLines, plainWords } from "./outsideText";

/** Why something could not be read. `key`: the service does not take what
 *  opened its person's account. `gone`: it knows no such meeting, or none
 *  that is this connection's to bring in. `unready`: it has none to read, and
 *  may just not have one yet. `down`: it could not answer now. `refused`: it
 *  said no for a reason of its own. */
export type Unread = "key" | "gone" | "unready" | "down" | "refused";

/** The account a connection is with, as the service names it. */
export type Account = { name: string; email: string };

/** A meeting, as far as a note needs it. */
export type Meeting = {
  title: string;
  /** When it began, in ms. */
  at: number;
  minutes: number | null;
  /** Only some of the people its owner works with can open it there. */
  private: boolean;
  /** Where it is at the service. */
  url: string;
  people: string[];
  /** The service's words on it, in Markdown; "" for none. */
  summary: string;
  actions: string;
  /** What its owner typed during it. */
  typed: string;
  turns: Turn[];
  /** More was said there than `turns` holds. */
  cut: boolean;
  /** Whether a summary may still come. */
  summaryComing: boolean;
};
/** `seconds` into the meeting, or null where nobody knows. */
export type Turn = { who: string; seconds: number | null; words: string[] };

/** How a service's meetings are written down. */
export type Look = {
  /** What the link to the meeting there says. */
  link: string;
  /** Its summaries are divided by headings of its own making. */
  headings: boolean;
};

/* ---------- Reading ---------- */

/** The names of who was there, each once: nobody by an address, and no
 *  voice the service could not put a name to. */
export function peopleOf(names: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of names) {
    const name = oneLineOf(raw);
    if (name === "" || name.includes("@") || UNNAMED.test(name)) continue;
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}
const UNNAMED = /^(?:speaker|unknown(?: speaker)?)\s*(?:\d*|[a-z])$/i;

/** How long one turn runs, in characters, before the next sentence starts a
 *  paragraph and a time of its own: a talk is then still something to find
 *  a place in. */
const TURN_CHARS = 700;

/** What was said, in turns: one speaker's sentences until another speaks. */
export function turnsOf(sentences: Iterable<{ who: string; seconds: number | null; text: string }>): Turn[] {
  const turns: Turn[] = [];
  let last: Turn | null = null;
  let length = 0;
  for (const { who: said, seconds, text } of sentences) {
    const words = text.trim();
    if (words === "") continue;
    const who = said.trim();
    if (!last || last.who !== who || length > TURN_CHARS) {
      last = { who, seconds: seconds === null ? null : Number.isFinite(seconds) && seconds > 0 ? seconds : 0, words: [] };
      length = 0;
      turns.push(last);
    }
    last.words.push(words);
    length += words.length;
  }
  return turns;
}

/* ---------- The note ---------- */

/** How many of the people are named in the note's first line. */
const MOST_NAMED = 12;

const clock = (seconds: number): string => {
  const s = Math.floor(seconds);
  const two = (n: number): string => String(n).padStart(2, "0");
  const minutes = Math.floor(s / 60);
  return minutes < 60 ? `${two(minutes)}:${two(s % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(s % 60)}`;
};

const lasted = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const said = [
    ...(hours > 0 ? [`${hours} ${hours === 1 ? "hour" : "hours"}`] : []),
    ...(rest > 0 ? [`${rest} ${rest === 1 ? "minute" : "minutes"}`] : []),
  ];
  return said.join(" ");
};

/** Whether there is anything of a meeting to write down yet. */
export const saysSomething = (m: Meeting): boolean => m.turns.length > 0 || m.summary !== "" || m.actions !== "" || m.typed !== "";

/** A meeting as a note's text. Its title is the note's name. */
export function noteOf(m: Meeting, look: Look): string {
  const named = m.people.slice(0, MOST_NAMED);
  const more = m.people.length - named.length;
  const people = named.map(plainWords).join(", ") + (more > 0 ? ` and ${more} ${more === 1 ? "other" : "others"}` : "");
  // An address with a bracket in it would end the link early.
  const url = m.url.replace(/[()<>\s\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  const blocks = [[`[${look.link}](${url})`, ...(m.minutes === null ? [] : [lasted(m.minutes)]), ...(people === "" ? [] : [people])].join(" · ")];
  const part = (heading: string, text: string): void => {
    if (text !== "") blocks.push(`## ${heading}`, text);
  };
  part("Summary", plainLines(m.summary, { headings: look.headings }));
  part("Action items", plainLines(m.actions, { list: true }));
  part("Typed notes", plainLines(m.typed, { headings: look.headings }));
  if (m.turns.length > 0) {
    blocks.push("## Transcript");
    for (const turn of m.turns) {
      const who = plainWords(turn.who) || "Speaker";
      const when = turn.seconds === null ? "" : ` ${clock(turn.seconds)}`;
      blocks.push(`**${who}**${when}\\\n${plainLine(turn.words.join(" "))}`);
    }
    if (m.cut) blocks.push("The transcript goes on at the link above.");
  }
  return `${blocks.join("\n\n")}\n`;
}

/** The id the note of a meeting has in the section `space`: the meeting's
 *  own, so that it is one note there however often it is brought in, by
 *  whosever connection, and stays deleted once somebody deleted it. */
export const noteIdOf = async (service: string, meeting: string, space: string): Promise<string> =>
  `f-${(await sha256Hex(`${service}\n${meeting}\n${space}`)).slice(0, 12)}`;
