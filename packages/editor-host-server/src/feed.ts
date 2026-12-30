import { createDocumentFeed } from "@nodetool-ai/document-client/feed";
import type { DocumentsPort, NotifyPort } from "@nodetool-ai/document-client/ports";

interface Source {
  release?: () => void;
}

function allowProcessExit(timer: number | { unref?: () => void }): void {
  if (typeof timer !== "number") {
    timer.unref?.();
  }
}

/** Reuse the embedding app's connection, or ask sessions for periodic catch-up. */
export function createFeed(
  subscribe: DocumentsPort["subscribe"] | undefined,
  lifetime: AbortSignal,
  notifications: NotifyPort
): DocumentsPort["subscribe"] {
  const feed = createDocumentFeed();
  const sources = new Map<string, Source>();
  let interval: ReturnType<typeof setInterval> | undefined;

  function stopPolling(): void {
    if (interval !== undefined) {
      clearInterval(interval);
      interval = undefined;
    }
  }

  lifetime.addEventListener(
    "abort",
    () => {
      stopPolling();
      feed.clear();
      const current = [...sources.values()];
      sources.clear();
      const errors: Error[] = [];
      for (const source of current) {
        try {
          source.release?.();
        } catch (error) {
          errors.push(
            error instanceof Error ? error : new Error(String(error))
          );
        }
      }
      for (const error of errors) {
        notifications.reportError(error, "Release document subscription");
      }
    },
    { once: true }
  );

  return (kind, id, callback) => {
    lifetime.throwIfAborted();
    const key = `${kind}:${id}`;
    const unsubscribe = feed.subscribe(kind, id, callback);
    if (!sources.has(key)) {
      // The first event can attach a second view or dispose the host before
      // the embedding application returns its cleanup function.
      const source: Source = {};
      sources.set(key, source);
      try {
        source.release = subscribe?.(kind, id, (event) => {
          if (sources.get(key) === source) {
            feed.publish(kind, id, event);
          }
        });
      } catch (error) {
        sources.delete(key);
        unsubscribe();
        throw error;
      }
      if (lifetime.aborted) {
        source.release?.();
      }
    }
    if (!subscribe && interval === undefined) {
      interval = setInterval(feed.reconnect, 5000);
      allowProcessExit(interval);
    }
    return () => {
      unsubscribe();
      if (feed.has(kind, id)) {
        return;
      }
      const source = sources.get(key);
      sources.delete(key);
      if (!sources.size) {
        stopPolling();
      }
      source?.release?.();
    };
  };
}
