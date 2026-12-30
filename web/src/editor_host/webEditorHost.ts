import { jsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { createElement, useMemo, type ReactElement, type ReactNode } from "react";
import { createServerHost, type DocumentsLiveTrpcClient } from "@nodetool-ai/editor-host-server";
import { EditorHostProvider, useOptionalHost } from "@nodetool-ai/editor-kit/host";
import type { CoreHost, MediaPort, NotifyPort } from "@nodetool-ai/editor-kit/ports";
import { assetIdFromRef } from "@nodetool-ai/protocol";
import { queryClient } from "../queryClient";
import { BASE_URL } from "../stores/BASE_URL";
import { useAuth } from "../stores/useAuth";
import { useNotificationStore } from "../stores/NotificationStore";
import { creationProjectId, useWorkspaceTabsStore } from "../stores/WorkspaceTabsStore";
import { trpcClient } from "../trpc/client";
import { subscribeToWebDocument } from "./documentFeed";

class AccountSessionChangedError extends Error {
  constructor() {
    super("The account session has changed.");
    this.name = "AccountSessionChangedError";
  }
}

interface HostGuard {
  isActive(): boolean;
  run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

const hostGuards = new WeakMap<CoreHost["documents"], HostGuard>();

export function isWebHostActive(host: CoreHost): boolean {
  return hostGuards.get(host.documents)?.isActive() ?? true;
}

export function guardWebHostCall<T>(
  host: CoreHost,
  operation: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const guard = hostGuards.get(host.documents);
  return guard ? guard.run(operation, signal) : operation();
}

const baseNotify: NotifyPort = {
  notify({ severity, message, action, dedupeKey, replaceExisting }) {
    useNotificationStore.getState().addNotification({
      type: severity, content: message, action, dedupeKey, replaceExisting, dismissable: true
    });
  },
  reportError(error, context) {
    baseNotify.notify({ severity: "error", message: `${context}: ${error.message}` });
  }
};

async function openAsset(id: string): Promise<void> {
  const [{ useAssetStore }, { assetTabType }] = await Promise.all([
    import("../stores/AssetStore"), import("../components/workspace/assetTabType")
  ]);
  const asset = await useAssetStore.getState().get(id);
  const type = assetTabType(asset);
  if (!type) {
    throw new Error("This asset has no editor.");
  }
  useWorkspaceTabsStore.getState().openTab({
    type, ref: id, projectId: asset.project_id ?? creationProjectId(), title: asset.name, mode: "edit"
  });
}

function webMedia(media: MediaPort, guard: HostGuard): MediaPort {
  const resolve: MediaPort["resolve"] = (locator, options) =>
    guard.run(async () => {
      options?.signal?.throwIfAborted();
      const { resolveMediaUri } = await import("../utils/resolveMediaUri");
      const uri = typeof locator === "string" ? locator : locator.uri;
      const assetId = (typeof locator !== "string" && locator.asset_id) ||
        (uri?.startsWith("asset://") && assetIdFromRef(uri));
      let source = assetId ? `asset://${assetId}` : uri;
      if (assetId && options?.thumbnail) {
        const { useAssetStore } = await import("../stores/AssetStore");
        const asset = await useAssetStore.getState().get(assetId);
        source = asset.thumb_url || source;
      }
      const url = await resolveMediaUri(source);
      options?.signal?.throwIfAborted();
      return url || null;
    }, options?.signal);
  return {
    ...media,
    get(id, signal) {
      return guard.run(async () => {
        signal?.throwIfAborted();
        const { useAssetStore } = await import("../stores/AssetStore");
        const asset = await useAssetStore.getState().get(id);
        signal?.throwIfAborted();
        return {
          ...asset,
          size: asset.size ?? null,
          duration: asset.duration ?? null,
          metadata: asset.metadata ?? null,
          sketch_document_id: asset.sketch_document_id ?? null,
          node_id: asset.node_id ?? null,
          job_id: asset.job_id ?? null
        };
      }, signal);
    },
    resolve,
    readBytes(locator, signal) {
      return guard.run(async () => {
        const url = await resolve(locator, { signal });
        if (!url) {
          throw new Error("Could not resolve the media URL.");
        }
        const response = await fetch(url, { signal, cache: "no-store" });
        if (!response.ok) {
          throw new Error(`Could not load the media (${response.status}).`);
        }
        return response.arrayBuffer();
      }, signal);
    },
    upload: (file, options) => guard.run(() => media.upload(file, options)),
    replace: (id, file, options) => guard.run(() => media.replace(id, file, options), options?.signal)
  };
}

function guardLiveClient(
  live: DocumentsLiveTrpcClient,
  guard: HostGuard
): DocumentsLiveTrpcClient {
  return {
    getSnapshot: { query: (input) => guard.run(() => live.getSnapshot.query(input)) },
    getDeltasSince: { query: (input) => guard.run(() => live.getDeltasSince.query(input)) },
    applyOp: { mutate: (input) => guard.run(() => live.applyOp.mutate(input)) },
    applyBatch: { mutate: (input) => guard.run(() => live.applyBatch.mutate(input)) },
    commitPatch: { mutate: (input) => guard.run(() => live.commitPatch.mutate(input)) },
    undo: { mutate: (input) => guard.run(() => live.undo.mutate(input)) },
    redo: { mutate: (input) => guard.run(() => live.redo.mutate(input)) },
    checkpoint: { mutate: (input) => guard.run(() => live.checkpoint.mutate(input)) },
    uiHint: { mutate: (input) => guard.run(() => live.uiHint.mutate(input)) }
  };
}

interface AccountHostEntry {
  readonly accountId: string | undefined;
  readonly host: CoreHost;
  dispose(): void;
}

function readCurrentAccountId(): string | undefined {
  return useAuth.getState?.()?.user?.id ?? undefined;
}

function createWebEditorHostEntry(accountId: string | undefined): AccountHostEntry {
  const lifetime = new AbortController();
  const isActive = (): boolean => {
    if (lifetime.signal.aborted) {
      return false;
    }
    if (accountId === undefined) {
      return true;
    }
    return readCurrentAccountId() === accountId;
  };
  const guard: HostGuard = {
    isActive,
    run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) {
        return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      }
      if (!isActive()) {
        return Promise.reject(new AccountSessionChangedError());
      }
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new AccountSessionChangedError());
        const onSignalAbort = () =>
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        lifetime.signal.addEventListener("abort", onAbort, { once: true });
        signal?.addEventListener("abort", onSignalAbort, { once: true });
        const cleanup = () => {
          lifetime.signal.removeEventListener("abort", onAbort);
          signal?.removeEventListener("abort", onSignalAbort);
        };
        let promise: Promise<T>;
        try {
          promise = operation();
        } catch (error) {
          cleanup();
          reject(error);
          return;
        }
        promise.then(
          (value) => {
            cleanup();
            if (!isActive()) {
              reject(new AccountSessionChangedError());
              return;
            }
            resolve(value);
          },
          (error) => {
            cleanup();
            reject(error);
          }
        );
      });
    }
  };
  const scopedNotify: NotifyPort = {
    notify(event) {
      if (!isActive()) {
        return;
      }
      baseNotify.notify(event);
    },
    reportError(error, context) {
      if (!isActive() || error instanceof AccountSessionChangedError) {
        return;
      }
      baseNotify.reportError(error, context);
    }
  };
  const coarsePointer = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)");
  const server = createServerHost({
    userId: accountId,
    baseUrl: BASE_URL,
    fetch: (input, init) => fetch(input, init),
    getToken: async () => {
      if (!isActive()) {
        throw new AccountSessionChangedError();
      }
      const { isAuthRequired } = await import("../lib/runtimeConfig");
      if (!isAuthRequired()) {
        return null;
      }
      const { getAccessSession } = await import("../lib/auth");
      const session = await getAccessSession();
      if (!isActive()) {
        throw new AccountSessionChangedError();
      }
      if (
        session &&
        accountId !== undefined &&
        session.userId &&
        session.userId !== accountId
      ) {
        throw new AccountSessionChangedError();
      }
      return session?.token;
    },
    liveClient: trpcClient.documents?.live
      ? guardLiveClient(trpcClient.documents.live, guard)
      : undefined,
    subscribe: subscribeToWebDocument,
    generationConnection: {
      rpcRequest(command, data, timeout, signal) {
        const combined = signal
          ? AbortSignal.any([lifetime.signal, signal])
          : lifetime.signal;
        return guard.run(async () => {
          const { rpcRequest } = await import("../lib/websocket/rpcRequest");
          return rpcRequest(command, data, timeout, combined);
        }, signal);
      }
    },
    preferences: {
      get: () => ({ autoFocus: !coarsePointer || !coarsePointer.matches }),
      subscribe(callback) {
        if (!coarsePointer) {
          return () => {};
        }
        coarsePointer.addEventListener("change", callback);
        return () => coarsePointer.removeEventListener("change", callback);
      }
    },
    navigation: {
      openDocument({ kind, id, projectId }) {
        if (!isActive()) {
          return;
        }
        const type = kind === "image_document" ? "sketch" : kind === "text-document" ? "text" : kind;
        useWorkspaceTabsStore.getState().openTab({
          type, ref: id, mode: "edit", projectId: projectId ?? creationProjectId()
        });
      },
      openAsset(id) {
        if (!isActive()) {
          return;
        }
        void guard.run(() => openAsset(id)).catch((error: Error) =>
          scopedNotify.reportError(error, "Open asset")
        );
      },
      openSettings(section) {
        if (!isActive()) {
          return;
        }
        void Promise.all([
          import("../components/workspace/openPageTab"), import("../stores/SettingsPageStore")
        ]).then(([{ openSettingsTab }, { SETTINGS_SECTIONS }]) => {
          if (!isActive()) {
            return;
          }
          openSettingsTab(SETTINGS_SECTIONS.find((value) => value === section));
        });
      }
    },
    notify: scopedNotify
  });
  hostGuards.set(server.documents, guard);
  const host: CoreHost = {
    ...server,
    userId: accountId,
    get projectId() {
      return creationProjectId();
    },
    media: webMedia(server.media, guard),
    jsScripts: {
      get: (id) =>
        guard.run(async () => {
          const row = await trpcClient.jsScripts.get.query({ id });
          return { ...row, document: jsScriptDocument.parse(row.document) };
        }),
      create: (input) =>
        guard.run(async () => {
          const row = await trpcClient.jsScripts.create.mutate(input);
          return { ...row, document: jsScriptDocument.parse(row.document) };
        }),
      update: (input) =>
        guard.run(async () => {
          const row = await trpcClient.jsScripts.update.mutate(input);
          return { ...row, document: jsScriptDocument.parse(row.document) };
        })
    },
    scripts: {
      get: (id) => guard.run(() => trpcClient.scripts.get.query({ id })),
      create: (input) => guard.run(() => trpcClient.scripts.create.mutate(input)),
      update: (input) => guard.run(() => trpcClient.scripts.update.mutate(input))
    },
    storyboards: {
      get: (id) => guard.run(() => trpcClient.storyboards.get.query({ id })),
      create: (input) => guard.run(() => trpcClient.storyboards.create.mutate(input)),
      update: (input) => guard.run(() => trpcClient.storyboards.update.mutate(input))
    }
  };
  return {
    accountId,
    host,
    dispose() {
      lifetime.abort(new AccountSessionChangedError());
      server.dispose();
    }
  };
}

let activeAccountHost: AccountHostEntry | undefined;

function resetAccountHost(nextAccountId: string | undefined): void {
  const previous = activeAccountHost;
  if (!previous || previous.accountId === nextAccountId) {
    return;
  }
  activeAccountHost = undefined;
  previous.dispose();
  if (previous.accountId !== undefined) {
    queryClient.clear();
  }
}

useAuth.subscribe?.((state, previous) => {
  const nextId = state?.user?.id ?? undefined;
  const prevId = previous?.user?.id ?? undefined;
  if (nextId !== prevId) {
    resetAccountHost(nextId);
  }
});

/** Non-React stores share the same socket, adapters and change feed as mounted roots. */
export function getWebEditorHost(
  accountId: string | undefined = readCurrentAccountId()
): CoreHost {
  if (activeAccountHost && activeAccountHost.accountId !== accountId) {
    resetAccountHost(accountId);
  }
  activeAccountHost ??= createWebEditorHostEntry(accountId);
  return activeAccountHost.host;
}

export function useWebEditorHost(): CoreHost {
  const userId = useAuth((state) => state?.user?.id ?? undefined);
  const contextHost = useOptionalHost();
  return contextHost ?? getWebEditorHost(userId);
}

export function WebEditorHostProvider({ projectId, children }: {
  readonly projectId?: string;
  readonly children: ReactNode;
}): ReactElement {
  const parent = useWebEditorHost();
  const host = useMemo(() => projectId ? { ...parent, projectId } : parent, [projectId, parent]);
  return createElement(EditorHostProvider, { host }, children);
}
