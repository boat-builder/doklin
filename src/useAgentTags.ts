// What became of the reader's tags of their own agents in the comments on
// the open document (src/docAgents.ts): asked for when a comment shows one,
// told by the backend as it changes, asked again while a call is on its way,
// and again when the document is looked at after something else was.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { backend } from "./backend";
import type { CloudAgentTag } from "./cloud";
import { askAgainIn, unsettled } from "./docAgents";

const NONE: CloudAgentTag[] = [];

export type AgentTagsHeld = {
  tags: CloudAgentTag[];
  /** Ask for them. */
  ask: () => void;
  /** Say that the comment written at `at` in `thread` tags `agent`, or try
   *  that tag again. */
  tag: (agent: string, thread: string, at: number) => void;
};

/** `path`: the open document, absolute; null for none. `covered`: the Cloud
 *  window is over it, where an agent's key is put right. */
export function useAgentTags(path: string | null, covered: boolean): AgentTagsHeld {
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
  const again = askAgainIn(tags);
  useEffect(() => {
    if (again === null) return;
    const timer = window.setInterval(() => document.visibilityState === "visible" && ask(), again * 1000);
    return () => window.clearInterval(timer);
  }, [again, ask]);

  // Looked at again: its tab, from under the Cloud window, or this window.
  const open = useRef(false);
  useEffect(() => {
    open.current = unsettled(tags);
  }, [tags]);
  const look = useCallback(() => {
    if (open.current) ask();
  }, [ask]);
  useEffect(() => {
    if (!covered) look();
  }, [covered, look]);
  useEffect(() => {
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [look]);

  return useMemo(() => ({ tags, ask, tag }), [tags, ask, tag]);
}
