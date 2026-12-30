import { useEffect, useState } from "react";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type {
  DocumentLoadState, DraftConnection, DraftSyncOptions
} from "@nodetool-ai/editor-kit/documentSync";

type Flush = () => Promise<{ ok: true; updatedAt: string | null } | { ok: false; error: string }>;

interface EditorInstance {
  readonly store: object;
  flush: Flush;
  connect(flush: Flush): () => void;
}

type Acquire<T extends EditorInstance> = (
  instance: T, host: CoreHost, id: string, options?: DraftSyncOptions
) => DraftConnection;

/** A timeline panel and the editor tab can both show the same workspace
 * draft. Retain the writer until the last view of that draft closes. */
export function createWorkspaceConnections<T extends EditorInstance>(
  port: "scripts" | "storyboards",
  connect: Acquire<T>,
  register?: (id: string, flush: Flush) => () => void
): Acquire<T> {
  const editors = new WeakMap<object, Map<string, {
    connection: DraftConnection;
    host: CoreHost;
    owner: T;
    count: number;
    unregister?: () => void;
  }>>();
  return (instance, host, id, options) => {
    let byId = editors.get(instance.store);
    if (!byId) {
      byId = new Map();
      editors.set(instance.store, byId);
    }
    const key = host.readOnly ? "view:" + id : "editor:" + id;
    const shared = byId.get(key);
    // Both modes access the same draft. A foreign writer would replace
    // that draft, and a foreign reader must not inherit the current writer.
    const active = shared ?? byId.get(host.readOnly ? "editor:" + id : "view:" + id);
    if (active && (
      active.host.documents !== host.documents ||
      active.host[port] !== host[port] ||
      active.host.userId !== host.userId ||
      active.host.projectId !== host.projectId
    )) {
      host.notify.notify({
        severity: "error",
        message: "This document is open in another workspace. Close the other view and try again."
      });
      return {
        ready: Promise.resolve<DocumentLoadState>("error"),
        handover: () => {},
        dispose: () => Promise.resolve()
      };
    }
    const entry = shared ?? {
      connection: connect(instance, host, id, options),
      host,
      owner: instance,
      count: 0,
      unregister: host.readOnly ? undefined : register?.(id, instance.flush)
    };
    byId.set(key, entry);
    entry.count += 1;
    const release = entry.owner === instance ? undefined : instance.connect(entry.owner.flush);
    let disposed = false;
    return {
      ready: entry.connection.ready,
      handover: entry.connection.handover,
      async dispose() {
        if (disposed) {
          return;
        }
        disposed = true;
        release?.();
        entry.count -= 1;
        if (entry.count === 0) {
          byId.delete(key);
          entry.unregister?.();
          await entry.connection.dispose();
        } else if (!host.readOnly) {
          const result = await entry.owner.flush();
          if (!result.ok && entry.count > 0) {
            entry.connection.handover();
          }
        }
      }
    };
  };
}

export type WorkspaceBinding<T extends EditorInstance> = { documentId: string; instance: T; host: CoreHost; acquire: Acquire<T>; sync: DraftSyncOptions };

export function useWorkspaceConnection<T extends EditorInstance>(
  binding: WorkspaceBinding<T>,
  retryToken = 0
): DocumentLoadState {
  const { documentId: id, instance, host, acquire, sync } = binding;
  const [state, setState] = useState<DocumentLoadState>("loading");
  useEffect(() => {
    let current = true;
    setState("loading");
    const connection = acquire(instance, host, id, sync);
    void connection.ready.then((value) => {
      if (current) {
        setState(value);
      }
    });
    return () => {
      current = false;
      void connection.dispose();
    };
  }, [acquire, host, id, instance, sync, retryToken]);
  return state;
}
