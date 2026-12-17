import { useCallback, useContext } from "react";
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
  useQueryClient
} from "@tanstack/react-query";

import { trpcClient } from "../trpc/client";

export const extensionQueryKeys = {
  all: ["extension"] as const,
  status: () => [...extensionQueryKeys.all, "status"] as const,
  pairInfo: () => [...extensionQueryKeys.all, "pairInfo"] as const
};

/** How the connected Chrome extension or native host differs from the bundled extension. */
export type ExtensionVersionMismatch =
  | "outdated"
  | "ahead"
  | "legacy"
  | "host_outdated";

/** Transport carrying the active Chrome extension bridge. */
export type ExtensionTransport = "websocket" | "native";

export interface ExtensionStatus {
  /** The extension is running and reached its bridge. */
  connected: boolean;
  /** A browser on the server's machine has the legacy native host registered. */
  hostInstalled: boolean;
  /** Where the server finds the built extension. Empty on the cloud profile. */
  distPath: string;
  distExists: boolean;
  /** Semver reported by the connected extension, or null for pre-handshake builds or when disconnected. */
  connectedVersion?: string | null;
  /** Semver of the extension bundle shipped by this server, when available. */
  bundledVersion?: string | null;
  /** True when a connected extension is outdated relative to the bundled version. */
  updateAvailable?: boolean;
  /** Specific mismatch kind between the connected extension/host and bundled extension. */
  versionMismatch?: ExtensionVersionMismatch | null;
  /** Active bridge transport ("websocket" for v3+, "native" for legacy native host, or null when disconnected). */
  transport?: ExtensionTransport | null;
}

export interface ExtensionPairInfo {
  wsUrl: string;
  token: string;
  extensionId: string;
  pairUrl: string;
}

/**
 * Normalize the mismatch kind from an `ExtensionStatus` payload, including older
 * servers or tests that only provide `updateAvailable`.
 */
export const resolveExtensionVersionMismatch = (
  status: ExtensionStatus | undefined
): ExtensionVersionMismatch | null => {
  if (!status?.connected) {
    return null;
  }
  if (status.versionMismatch !== undefined) {
    return status.versionMismatch;
  }
  if (status.updateAvailable) {
    return status.connectedVersion ? "outdated" : "legacy";
  }
  return null;
};

export interface UseExtensionStatusOptions {
  /** Whether to query extension status (default true). */
  enabled?: boolean;
  /** Poll every 3s while mounted (default true). Pass false for lightweight global checks. */
  poll?: boolean;
}

interface UseExtensionStatusResult {
  status: ExtensionStatus | undefined;
  isLoading: boolean;
}

/** Inert client used only when mounted without a QueryClientProvider (e.g. isolated shell tests). */
const FALLBACK_QUERY_CLIENT = new QueryClient();

/**
 * Whether the NodeTool Chrome extension is connected. Polls while mounted by
 * default, because the user installs or reloads the extension in another window
 * and the surface that asked should notice without a reload. Pass `false` or
 * `{ enabled: false }` to skip querying, or `{ poll: false }` for a lightweight
 * session check without 3s polling.
 */
export const useExtensionStatus = (
  enabledOrOptions: boolean | UseExtensionStatusOptions = true
): UseExtensionStatusResult => {
  const enabled =
    typeof enabledOrOptions === "boolean"
      ? enabledOrOptions
      : (enabledOrOptions.enabled ?? true);
  const poll =
    typeof enabledOrOptions === "boolean"
      ? true
      : (enabledOrOptions.poll ?? true);
  const contextQueryClient = useContext(QueryClientContext);
  const effectiveEnabled = enabled && Boolean(contextQueryClient);

  const { data, isLoading } = useQuery(
    {
      queryKey: extensionQueryKeys.status(),
      queryFn: async (): Promise<ExtensionStatus> => {
        const raw: Partial<ExtensionStatus> & {
          connected: boolean;
          hostInstalled: boolean;
          distPath: string;
          distExists: boolean;
        } = await trpcClient.extension.status.query();
        const connectedVersion = raw.connectedVersion ?? null;
        const bundledVersion = raw.bundledVersion ?? null;
        const versionMismatch = resolveExtensionVersionMismatch({
          connected: raw.connected,
          hostInstalled: raw.hostInstalled,
          distPath: raw.distPath,
          distExists: raw.distExists,
          connectedVersion,
          bundledVersion,
          updateAvailable: raw.updateAvailable,
          versionMismatch: raw.versionMismatch
        });
        const updateAvailable =
          raw.updateAvailable ??
          (versionMismatch === "outdated" ||
            versionMismatch === "legacy" ||
            versionMismatch === "host_outdated");
        return {
          connected: raw.connected,
          hostInstalled: raw.hostInstalled,
          distPath: raw.distPath,
          distExists: raw.distExists,
          connectedVersion,
          bundledVersion,
          updateAvailable,
          versionMismatch,
          transport: raw.transport ?? null
        };
      },
      enabled: effectiveEnabled,
      refetchInterval: effectiveEnabled && poll ? 3000 : false,
      refetchOnWindowFocus: effectiveEnabled,
      staleTime: poll ? 0 : 60_000
    },
    contextQueryClient ?? FALLBACK_QUERY_CLIENT
  );
  return { status: data, isLoading };
};

/** Fetch local WebSocket pairing credentials and URL for one-click or manual pairing. */
export const fetchExtensionPairInfo = async (): Promise<ExtensionPairInfo> =>
  trpcClient.extension.pairInfo.query();

interface UseExtensionPairInfoResult {
  pairInfo: ExtensionPairInfo | undefined;
  isLoading: boolean;
  error: string | null;
}

/**
 * Load local WebSocket pairing credentials on demand (e.g. when the user
 * expands Manual pairing).
 */
export const useExtensionPairInfo = (
  enabled = false
): UseExtensionPairInfoResult => {
  const contextQueryClient = useContext(QueryClientContext);
  const effectiveEnabled = enabled && Boolean(contextQueryClient);
  const { data, isLoading, error } = useQuery(
    {
      queryKey: extensionQueryKeys.pairInfo(),
      queryFn: fetchExtensionPairInfo,
      enabled: effectiveEnabled,
      staleTime: 60_000
    },
    contextQueryClient ?? FALLBACK_QUERY_CLIENT
  );
  return {
    pairInfo: data,
    isLoading,
    error: error instanceof Error ? error.message : error ? String(error) : null
  };
};

/** Invalidate the cached extension status query when a QueryClientProvider is mounted. */
export const useInvalidateExtensionStatus = (): (() => Promise<void>) => {
  const contextQueryClient = useContext(QueryClientContext);
  return useCallback(async () => {
    if (contextQueryClient) {
      await contextQueryClient.invalidateQueries({
        queryKey: extensionQueryKeys.status()
      });
    }
  }, [contextQueryClient]);
};

interface ChromeRuntimePairResponse {
  ok?: boolean;
  version?: string;
  error?: string;
}

interface ChromeExternalRuntime {
  sendMessage?: (
    extensionId: string,
    message: { type: "pair"; wsUrl: string; token: string },
    callback?: (response?: ChromeRuntimePairResponse) => void
  ) => void;
  lastError?: { message?: string };
}

interface WindowWithChrome {
  chrome?: {
    runtime?: ChromeExternalRuntime;
  };
}

export interface DirectPairResult {
  paired: boolean;
  version?: string;
  error?: string;
}

const DIRECT_PAIR_TIMEOUT_MS = 2500;

/**
 * Attempt one-click pairing directly with the installed Chrome extension via
 * `chrome.runtime.sendMessage` when running inside Chrome. Returns
 * `{ paired: false }` outside Chrome or when the extension cannot be reached so
 * callers can fall back to opening `pairUrl`.
 */
export const tryPairChromeExtension = (
  pairInfo: ExtensionPairInfo
): Promise<DirectPairResult> => {
  if (typeof window === "undefined") {
    return Promise.resolve({ paired: false });
  }
  const runtime = (window as unknown as WindowWithChrome).chrome?.runtime;
  if (typeof runtime?.sendMessage !== "function") {
    return Promise.resolve({ paired: false });
  }

  return new Promise<DirectPairResult>((resolve) => {
    let settled = false;
    const finish = (result: DirectPairResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      resolve(result);
    };
    const timer = window.setTimeout(
      () => finish({ paired: false }),
      DIRECT_PAIR_TIMEOUT_MS
    );

    try {
      runtime.sendMessage?.(
        pairInfo.extensionId,
        { type: "pair", wsUrl: pairInfo.wsUrl, token: pairInfo.token },
        (response?: ChromeRuntimePairResponse) => {
          const lastError = runtime.lastError?.message;
          if (lastError) {
            finish({ paired: false, error: lastError });
            return;
          }
          if (response?.ok === true) {
            finish({ paired: true, version: response.version });
            return;
          }
          finish({ paired: false, error: response?.error });
        }
      );
    } catch (error) {
      finish({
        paired: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });
};

interface UseInstallExtensionHostResult {
  install: () => void;
  isInstalling: boolean;
  /** Why the last registration failed, as the server reported it. */
  error: string | null;
}

/**
 * Register the extension's legacy native host with the browsers on this
 * machine. Only needed for pre-3.0 extensions still using native messaging.
 */
export const useInstallExtensionHost = (): UseInstallExtensionHostResult => {
  const queryClient = useQueryClient();
  const { mutate, isPending, error } = useMutation({
    mutationFn: () => trpcClient.extension.installHost.mutate(),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: extensionQueryKeys.status() })
  });
  return {
    install: mutate,
    isInstalling: isPending,
    error: error ? error.message : null
  };
};

export default useExtensionStatus;
