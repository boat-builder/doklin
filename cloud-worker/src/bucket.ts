// The reader for the bucket's binding record, tolerant of a corrupt object
// (the worker answers with what it can tell, never a 500 from someone
// else's bytes).

import type { Env } from "./env";
import { MAX_NAME_LEN, WORKSPACE_KEY } from "./layout";
import type { WorkspaceRecord } from "./wire";

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** The object parsed as a JSON object; `undefined` when it does not exist, `null` when it is not one. */
async function readObject(env: Env, key: string): Promise<Record<string, unknown> | null | undefined> {
  const obj = await env.DATA.get(key);
  if (!obj) return undefined;
  try {
    const v: unknown = await obj.json();
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, fallback: string, max = MAX_NAME_LEN): string =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : fallback;

/**
 * The binding, or null when the domain is free. A corrupt record still means
 * "bound" — a domain is bound iff workspace.json exists, and the only thing
 * that frees it is a wipe — so it reads as a workspace with unknown details.
 */
export async function readWorkspace(env: Env): Promise<WorkspaceRecord | null> {
  const v = await readObject(env, WORKSPACE_KEY);
  if (v === undefined) return null;
  const by = isObject(v?.createdBy) ? v.createdBy : {};
  return {
    id: str(v?.id, "unknown"),
    name: str(v?.name, "Workspace"),
    createdAt: str(v?.createdAt, "", 40),
    createdBy: {
      deviceId: typeof by.deviceId === "string" ? by.deviceId : null,
      deviceName: str(by.deviceName, "unknown"),
    },
  };
}
