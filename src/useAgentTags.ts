// What became of the reader's tags of their own agents in the comments on
// the open document (src/docAgents.ts): asked for when a comment shows one,
// told by the backend as it changes, and asked again while a call that
// nothing answered is being tried.

import { useCallback, useEffect, useMemo, useState } from "react";
import { backend } from "./backend";
import type { CloudAgentTag } from "./cloud";

/** The domain tries an agent that does not answer every five minutes, and the
 *  reader may have put it right meanwhile. */
const AGAIN_MS = 60_000;
const NONE: CloudAgentTag[] = [];

export type AgentTagsHeld = {
  tags: CloudAgentTag[];
  /** Ask for them. */
  ask: () => void;
  /** Say that the comment written at `at` in `thread` tags `agent`, or try
   *  that tag again. */
  tag: (agent: string, thread: string, at: number) => void;
};

/** `path`: the open document, absolute; null for none. */
export function useAgentTags(path: string | null): AgentTagsHeld {
  const { webhooks } = backend;
  const [held, setHeld] = useState<{ path: string; tags: CloudAgentTag[] } | null>(null);
  const tags = held !== null && held.path === path ? held.tags : NONE;

  // A tag that could not be asked about is asked about again when a comment
  // next shows one; what it says until then is what was last known.
  const take = useCallback((at: string, answer: Promise<CloudAgentTag[]>) => {
    answer.then((now) => setHeld({ path: at, tags: now })).catch((e) => console.error("asking what became of a tag failed", e));
  }, []);
  const ask = useCallback(() => {
    if (webhooks && path !== null) take(path, webhooks.tags(path));
  }, [webhooks, path, take]);
  const tag = useCallback(
    (agent: string, thread: string, at: number) => {
      if (webhooks && path !== null) take(path, webhooks.tag(path, agent, thread, at));
    },
    [webhooks, path, take],
  );

  useEffect(
    () =>
      webhooks?.onTags((e) => {
        const at = `${e.root}/${e.path}`;
        if (at === path) setHeld({ path: at, tags: e.tags });
      }),
    [webhooks, path],
  );
  const trying = tags.some((t) => t.state === "trying");
  useEffect(() => {
    if (!trying) return;
    const timer = window.setInterval(() => document.visibilityState === "visible" && ask(), AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [trying, ask]);

  return useMemo(() => ({ tags, ask, tag }), [tags, ask, tag]);
}
