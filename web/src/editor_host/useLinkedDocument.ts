import { useEffect } from "react";
import type { DocumentsPort } from "@nodetool-ai/editor-kit/ports";
import { useWebEditorHost } from "./webEditorHost";

interface Watch {
  readers: Set<() => void>;
  unsubscribe(): void;
}

const subscriptions = new WeakMap<DocumentsPort, Map<string, Watch>>();

/** All lines in a script read the same cached board. Refresh that query once
 * per remote change, even if a large script has many visible links. */
export function useLinkedDocument(
  kind: "script" | "storyboard",
  id: string | null | undefined,
  refetch: () => Promise<unknown>
): void {
  const { documents } = useWebEditorHost();
  useEffect(() => {
    if (!id) {
      return;
    }
    const key = `${kind}:${id}`;
    const watches = subscriptions.get(documents) ?? new Map<string, Watch>();
    subscriptions.set(documents, watches);
    let watch = watches.get(key);
    if (!watch) {
      const readers = new Set<() => void>();
      const unsubscribe = documents.subscribe(kind, id, () => {
        readers.values().next().value?.();
      });
      watch = { readers, unsubscribe };
      watches.set(key, watch);
    }
    const refresh = () => { void refetch(); };
    watch.readers.add(refresh);
    return () => {
      watch.readers.delete(refresh);
      if (!watch.readers.size) {
        watches.delete(key);
        watch.unsubscribe();
      }
    };
  }, [documents, kind, id, refetch]);
}
