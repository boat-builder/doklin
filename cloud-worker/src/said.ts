// Reading another service's JSON (fireflies.ts, granola.ts): what it says at
// a place, or nothing of the kind that belongs there. Its shapes are its own
// to change, and none of them is taken on trust.

export const objectOf = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

/** What a text holds as JSON; {} for one that is none. */
export function jsonOf(text: string): Record<string, unknown> {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return {};
  }
}

/** Whether `key` can be an API key, as far as its look goes: one word that
 *  fits a header. */
export const isKey = (key: string): boolean => /^[\x21-\x7e]{8,512}$/.test(key);
