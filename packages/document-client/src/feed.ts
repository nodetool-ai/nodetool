import type { DocumentChangeEvent, LiveDocumentKind } from "@nodetool-ai/protocol";
import type { DocumentListener, DocumentsPort } from "./ports.js";

export interface DocumentFeed {
  subscribe: DocumentsPort["subscribe"];
  publish(kind: LiveDocumentKind, id: string, event: DocumentChangeEvent | null): boolean;
  has(kind: LiveDocumentKind, id: string): boolean;
  reconnect(): void;
  clear(): void;
}

/** One host owns the feed. A view can unsubscribe without disturbing its siblings. */
export function createDocumentFeed(): DocumentFeed {
  const subscriptions = new Map<string, Set<DocumentListener>>();
  return {
    subscribe(kind, id, callback) {
      const key = `${kind}:${id}`;
      const listeners = subscriptions.get(key) ?? new Set<DocumentListener>();
      subscriptions.set(key, listeners);
      const listener: DocumentListener = (event) => callback(event);
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener) && !listeners.size && subscriptions.get(key) === listeners) {
          subscriptions.delete(key);
        }
      };
    },
    publish(kind, id, event) {
      const listeners = subscriptions.get(`${kind}:${id}`);
      if (!listeners || (event && (event.kind !== kind || event.id !== id))) {
        return false;
      }
      for (const listener of [...listeners]) {
        if (listeners.has(listener)) {
          listener(event);
        }
      }
      return true;
    },
    has(kind, id) {
      return subscriptions.has(`${kind}:${id}`);
    },
    reconnect() {
      for (const listeners of [...subscriptions.values()]) {
        for (const listener of [...listeners]) {
          if (listeners.has(listener)) {
            listener(null);
          }
        }
      }
    },
    clear() {
      for (const listeners of subscriptions.values()) {
        listeners.clear();
      }
      subscriptions.clear();
    }
  };
}
