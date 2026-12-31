import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isElectron } from "../lib/env";
import { restFetch } from "../lib/rest-fetch";
import { providerCreditsQueryKey } from "../serverState/useProviderCredits";
import { useNotificationStore } from "../stores/NotificationStore";
import { trpcClient } from "../trpc/client";
import {
  PROVIDER_MODEL_QUERY_PREFIXES,
  type OAuthManualPrompt
} from "./useOAuthConnection";

export type McpConnectionState = "connected" | "reconnect_required" | "revoked";

export interface McpConnectionSafe {
  id: string;
  user_id: string;
  server_id: string;
  resource: string;
  issuer: string;
  client_id: string;
  granted_scopes: string[];
  token_type: string;
  expires_at: string | null;
  account_ref: string | null;
  account_label: string | null;
  state: McpConnectionState;
  generation_enabled: boolean;
  background_enabled: boolean;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface McpConnectionTestResult {
  server_id: string;
  ok: boolean;
  state: McpConnectionState | "disconnected";
  tools: Array<{ name: string; description?: string }>;
  error: string | null;
}

export interface McpScopeSelectionPrompt {
  serverId: string;
  mcpUrl?: string;
  name?: string;
  resource: string;
  issuer: string;
  scopesSupported: string[];
}

interface McpOAuthStartResponse {
  auth_url?: string;
  state?: string;
  redirect_uri?: string | null;
  manual?: boolean;
  server_id?: string;
  registration_mode?: "cimd" | "dcr";
  scopes?: string[];
  status?: string;
  scopes_supported?: string[];
  resource?: string;
  issuer?: string;
  detail?: string;
}

interface McpOAuthCompleteResponse {
  success?: boolean;
  server_id?: string;
  connection?: McpConnectionSafe;
  detail?: string;
}

interface McpOAuthStatusResponse {
  status: "pending" | "completed" | "failed" | "unknown";
  error?: string;
  server_id?: string;
  account_label?: string | null;
}

const extractStateFromAuthUrl = (authUrl: string): string | null => {
  try {
    return new URL(authUrl).searchParams.get("state");
  } catch {
    return null;
  }
};

interface ExternalMcpConnectionClient {
  listConnections?: {
    query: () => Promise<{ connections: McpConnectionSafe[] }>;
  };
  updateConnectionConsent?: {
    mutate: (input: {
      server_id: string;
      generation_enabled?: boolean;
      background_enabled?: boolean;
    }) => Promise<{ connection: McpConnectionSafe }>;
  };
  testConnection?: {
    mutate: (input: { server_id: string }) => Promise<McpConnectionTestResult>;
  };
  disconnectConnection?: {
    mutate: (input: { server_id: string }) => Promise<{
      success: boolean;
      removed: boolean;
      remote_revoked: boolean;
    }>;
  };
}

export const EXTERNAL_MCP_CONNECTIONS_QUERY_KEY = [
  "external-mcp-connections"
] as const;

export const EXTERNAL_MCP_SERVERS_QUERY_KEY = [
  "external-mcp-servers"
] as const;

const getExternalMcpClient = (): ExternalMcpConnectionClient | undefined =>
  (
    trpcClient as unknown as {
      externalMcp?: ExternalMcpConnectionClient;
    }
  ).externalMcp;

const openPlaceholderWindow = (message: string): Window | null => {
  const authWindow = window.open("", "_blank", "width=600,height=700");
  if (!authWindow) {
    return null;
  }
  try {
    authWindow.opener = null;
    const doc = authWindow.document;
    doc.title = message;
    if (doc.body) {
      doc.body.style.font = "16px sans-serif";
      doc.body.style.padding = "2rem";
      doc.body.textContent = message;
    }
  } catch {
    // Navigating a blank popup still works even if document writes are blocked.
  }
  return authWindow;
};

export interface StartMcpConnectionParams {
  serverId: string;
  mcpUrl?: string;
  name?: string;
  scopes?: readonly string[];
  providerId?: string;
}

/**
 * Shared React Query hook managing OAuth connections for external MCP servers
 * (both reviewed presets and custom OAuth HTTP servers).
 */
export function useExternalMcpConnections(options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const addNotification = useNotificationStore((s) => s.addNotification);

  const [connectingServerId, setConnectingServerId] = useState<string | null>(
    null
  );
  const [connectingServerLabel, setConnectingServerLabel] = useState<
    string | null
  >(null);
  const [connectingProviderId, setConnectingProviderId] = useState<
    string | undefined
  >(undefined);
  const [connectingState, setConnectingState] = useState<string | null>(null);
  const [manualPrompt, setManualPrompt] = useState<OAuthManualPrompt | null>(
    null
  );
  const [isSubmittingManual, setIsSubmittingManual] = useState(false);
  const [scopePrompt, setScopePrompt] =
    useState<McpScopeSelectionPrompt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testingServerId, setTestingServerId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, McpConnectionTestResult>
  >({});
  const loginAttempt = useRef(0);
  const loginWindow = useRef<Window | null>(null);

  const invalidateAfterConnectionChange = useCallback(
    async (providerId?: string) => {
      const invalidations: Promise<void>[] = [
        queryClient.invalidateQueries({
          queryKey: EXTERNAL_MCP_CONNECTIONS_QUERY_KEY
        }),
        queryClient.invalidateQueries({
          queryKey: EXTERNAL_MCP_SERVERS_QUERY_KEY
        }),
        queryClient.invalidateQueries({ queryKey: ["providers"] }),
        queryClient.invalidateQueries({ queryKey: providerCreditsQueryKey })
      ];
      if (providerId) {
        for (const prefix of PROVIDER_MODEL_QUERY_PREFIXES) {
          invalidations.push(
            queryClient.invalidateQueries({ queryKey: [prefix, providerId] })
          );
        }
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: ["3d-models"] }),
          queryClient.invalidateQueries({
            queryKey: ["tts-models"],
            exact: true
          })
        );
      }
      await Promise.all(invalidations);
    },
    [queryClient]
  );

  const { data, isLoading } = useQuery({
    queryKey: EXTERNAL_MCP_CONNECTIONS_QUERY_KEY,
    queryFn: async (): Promise<{ connections: McpConnectionSafe[] }> => {
      const client = getExternalMcpClient();
      if (!client?.listConnections) {
        return { connections: [] };
      }
      return client.listConnections.query();
    },
    enabled,
    refetchOnWindowFocus: false
  });

  const connections = useMemo(() => data?.connections ?? [], [data]);
  const connectionByServerId = useMemo(() => {
    const map = new Map<string, McpConnectionSafe>();
    for (const conn of connections) {
      map.set(conn.server_id, conn);
    }
    return map;
  }, [connections]);

  const cancelManual = useCallback(() => {
    loginAttempt.current += 1;
    loginWindow.current?.close();
    loginWindow.current = null;
    setManualPrompt(null);
    setConnectingServerId(null);
    setConnectingServerLabel(null);
    setConnectingProviderId(undefined);
    setConnectingState(null);
  }, []);

  // Explicit completion deadline so abandoned browser tabs never poll forever.
  useEffect(() => {
    if (!connectingServerId) return;
    const timeoutMs = manualPrompt ? 10 * 60 * 1000 : 5 * 60 * 1000;
    const timeout = window.setTimeout(() => {
      const message = t("oauth.timedOut");
      cancelManual();
      setError(message);
      addNotification({ type: "error", alert: true, content: message });
    }, timeoutMs);
    return () => window.clearTimeout(timeout);
  }, [connectingServerId, manualPrompt, cancelManual, addNotification, t]);

  const statusPollingEnabled = Boolean(
    connectingServerId && connectingState && !manualPrompt
  );

  // State-correlated completion polling: only the specific OAuth attempt
  // started by `startConnect` can finish or fail this sign-in, so routine
  // token refreshes or delayed connection queries can never report false
  // success (F76).
  const { data: oauthStatus, isError: isOAuthStatusError } = useQuery({
    queryKey: ["external-mcp-oauth-status", connectingServerId, connectingState],
    queryFn: async (): Promise<McpOAuthStatusResponse> => {
      const response = await restFetch(
        `/api/oauth/mcp/status?state=${encodeURIComponent(connectingState ?? "")}`
      );
      if (!response.ok) {
        throw new Error("Could not check sign-in status");
      }
      return (await response.json()) as McpOAuthStatusResponse;
    },
    enabled: statusPollingEnabled,
    refetchInterval: 2000,
    retry: false
  });

  useEffect(() => {
    if (!statusPollingEnabled || !connectingServerId) return;
    if (isOAuthStatusError) {
      const message = t("oauth.checkFailed", {
        provider: connectingServerLabel ?? connectingServerId
      });
      cancelManual();
      setError(message);
      addNotification({ type: "error", alert: true, content: message });
      return;
    }
    if (!oauthStatus) return;

    if (oauthStatus.status === "completed") {
      const label =
        oauthStatus.account_label ??
        connectingServerLabel ??
        oauthStatus.server_id ??
        connectingServerId;
      const providerId = connectingProviderId;
      loginAttempt.current += 1;
      loginWindow.current = null;
      setConnectingServerId(null);
      setConnectingServerLabel(null);
      setConnectingProviderId(undefined);
      setConnectingState(null);
      setManualPrompt(null);
      setError(null);
      void invalidateAfterConnectionChange(providerId);
      addNotification({
        type: "success",
        alert: true,
        content: t("externalMcpOAuth.connected", {
          name: label,
          defaultValue: "Connected to {{name}}"
        })
      });
      return;
    }

    if (oauthStatus.status === "failed" || oauthStatus.status === "unknown") {
      const message =
        oauthStatus.error ||
        (oauthStatus.status === "unknown"
          ? t("oauth.expired")
          : t("oauth.failed"));
      cancelManual();
      setError(message);
      addNotification({ type: "error", alert: true, content: message });
    }
  }, [
    statusPollingEnabled,
    connectingServerId,
    connectingServerLabel,
    connectingProviderId,
    oauthStatus,
    isOAuthStatusError,
    cancelManual,
    invalidateAfterConnectionChange,
    addNotification,
    t
  ]);

  const startConnect = useCallback(
    async ({
      serverId,
      mcpUrl,
      name,
      scopes,
      providerId
    }: StartMcpConnectionParams) => {
      const attempt = ++loginAttempt.current;
      setConnectingServerId(serverId);
      setConnectingServerLabel(name ?? serverId);
      setConnectingProviderId(providerId);
      setConnectingState(null);
      setManualPrompt(null);
      setScopePrompt(null);
      setError(null);

      const useNativeBrowser = isElectron && !!window.api?.shell?.openExternal;
      const authWindow = useNativeBrowser
        ? null
        : openPlaceholderWindow(
            t("oauth.connecting", { provider: name ?? serverId })
          );
      loginWindow.current = authWindow;

      try {
        const startPayload: {
          server_id: string;
          mcp_url?: string;
          name?: string;
          scopes?: string[];
        } = {
          server_id: serverId
        };
        if (mcpUrl) {
          startPayload.mcp_url = mcpUrl;
        }
        if (name) {
          startPayload.name = name;
        }
        if (scopes && scopes.length > 0) {
          startPayload.scopes = [...scopes];
        }
        const response = await restFetch("/api/oauth/mcp/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(startPayload)
        });
        const body = (await response
          .json()
          .catch(() => null)) as McpOAuthStartResponse | null;

        if (attempt !== loginAttempt.current) {
          authWindow?.close();
          return;
        }

        if (
          body?.status === "scope_selection_required" &&
          Array.isArray(body.scopes_supported)
        ) {
          authWindow?.close();
          setConnectingServerId(null);
          setConnectingServerLabel(null);
          setConnectingProviderId(undefined);
          setScopePrompt({
            serverId,
            mcpUrl,
            name,
            resource: body.resource ?? mcpUrl ?? "",
            issuer: body.issuer ?? "",
            scopesSupported: body.scopes_supported
          });
          return;
        }

        if (!response.ok || !body?.auth_url) {
          throw new Error(
            body?.detail ||
              t("oauth.startFailed", { provider: name ?? serverId })
          );
        }

        const state =
          body.state?.trim() || extractStateFromAuthUrl(body.auth_url);
        if (!body.manual && !state) {
          throw new Error(
            t("oauth.startFailed", { provider: name ?? serverId })
          );
        }

        if (body.manual) {
          setManualPrompt({
            authUrl: body.auth_url,
            redirectUri: body.redirect_uri ?? null,
            input: "address"
          });
          setConnectingState(null);
        } else {
          setConnectingState(state);
        }

        if (useNativeBrowser) {
          await window.api?.shell?.openExternal(body.auth_url);
        } else if (authWindow) {
          authWindow.location.replace(body.auth_url);
        } else {
          window.open(body.auth_url, "_self");
        }
      } catch (err) {
        authWindow?.close();
        if (attempt !== loginAttempt.current) {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : t("oauth.startFailed", { provider: name ?? serverId });
        setConnectingServerId(null);
        setConnectingServerLabel(null);
        setConnectingProviderId(undefined);
        setConnectingState(null);
        setError(message);
        addNotification({
          type: "error",
          alert: true,
          content: message
        });
      }
    },
    [addNotification, t]
  );

  const submitManualCode = useCallback(
    async (redirectUrl: string) => {
      setIsSubmittingManual(true);
      try {
        const response = await restFetch("/api/oauth/mcp/complete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ redirect_url: redirectUrl })
        });
        const body = (await response
          .json()
          .catch(() => null)) as McpOAuthCompleteResponse | null;
        if (!response.ok || !body?.success) {
          throw new Error(
            body?.detail ||
              t("oauth.completeFailed", {
                provider: connectingServerLabel ?? connectingServerId ?? "MCP"
              })
          );
        }
        const providerId = connectingProviderId;
        loginAttempt.current += 1;
        loginWindow.current = null;
        setManualPrompt(null);
        setConnectingServerId(null);
        setConnectingServerLabel(null);
        setConnectingState(null);
        setConnectingProviderId(undefined);
        setError(null);
        await invalidateAfterConnectionChange(providerId);
        addNotification({
          type: "success",
          alert: true,
          content: t("externalMcpOAuth.connected", {
            name:
              body.connection?.account_label ??
              connectingServerLabel ??
              body.server_id ??
              "account",
            defaultValue: "Connected to {{name}}"
          })
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : t("oauth.completeFailed", {
                provider: connectingServerLabel ?? connectingServerId ?? "MCP"
              });
        setError(message);
        addNotification({
          type: "error",
          alert: true,
          content: message
        });
      } finally {
        setIsSubmittingManual(false);
      }
    },
    [
      connectingServerId,
      connectingServerLabel,
      connectingProviderId,
      invalidateAfterConnectionChange,
      addNotification,
      t
    ]
  );

  const consentMutation = useMutation({
    mutationFn: async (input: {
      serverId: string;
      generationEnabled?: boolean;
      backgroundEnabled?: boolean;
      providerId?: string;
    }) => {
      const client = getExternalMcpClient();
      if (!client?.updateConnectionConsent) {
        throw new Error("Connection consent update is unavailable.");
      }
      const consentPayload: {
        server_id: string;
        generation_enabled?: boolean;
        background_enabled?: boolean;
      } = {
        server_id: input.serverId
      };
      if (input.generationEnabled !== undefined) {
        consentPayload.generation_enabled = input.generationEnabled;
      }
      if (input.backgroundEnabled !== undefined) {
        consentPayload.background_enabled = input.backgroundEnabled;
      }
      return client.updateConnectionConsent.mutate(consentPayload);
    },
    onSuccess: async (_res, vars) => {
      await invalidateAfterConnectionChange(vars.providerId);
    },
    onError: (err) => {
      addNotification({
        type: "error",
        alert: true,
        content:
          err instanceof Error
            ? err.message
            : t("externalMcpOAuth.consentError", {
                defaultValue: "Could not update connection settings."
              })
      });
    }
  });

  const testConnection = useCallback(
    async (serverId: string) => {
      const client = getExternalMcpClient();
      if (!client?.testConnection) return;
      setTestingServerId(serverId);
      try {
        const result = await client.testConnection.mutate({
          server_id: serverId
        });
        setTestResults((prev) => ({ ...prev, [serverId]: result }));
        await queryClient.invalidateQueries({
          queryKey: EXTERNAL_MCP_CONNECTIONS_QUERY_KEY
        });
      } catch (err) {
        setTestResults((prev) => ({
          ...prev,
          [serverId]: {
            server_id: serverId,
            ok: false,
            state: "disconnected",
            tools: [],
            error: err instanceof Error ? err.message : String(err)
          }
        }));
      } finally {
        setTestingServerId(null);
      }
    },
    [queryClient]
  );

  const disconnectConnection = useCallback(
    async (serverId: string, label: string, providerId?: string) => {
      try {
        const client = getExternalMcpClient();
        let result: {
          success: boolean;
          removed: boolean;
          remote_revoked: boolean;
        };
        if (client?.disconnectConnection) {
          result = await client.disconnectConnection.mutate({
            server_id: serverId
          });
        } else {
          const response = await restFetch("/api/oauth/mcp/disconnect", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ server_id: serverId })
          });
          if (!response.ok) {
            throw new Error("Failed to disconnect");
          }
          result = (await response.json()) as {
            success: boolean;
            removed: boolean;
            remote_revoked: boolean;
          };
        }
        setTestResults((prev) => {
          const next = { ...prev };
          delete next[serverId];
          return next;
        });
        await invalidateAfterConnectionChange(providerId);
        addNotification({
          type: result.remote_revoked ? "success" : "warning",
          alert: true,
          content: result.remote_revoked
            ? t("externalMcpOAuth.disconnectedRevoked", {
                name: label,
                defaultValue:
                  "Disconnected {{name}} and revoked remote access."
              })
            : t("externalMcpOAuth.disconnectedLocalOnly", {
                name: label,
                defaultValue:
                  "Removed local {{name}} tokens. Remote revocation could not be confirmed."
              })
        });
      } catch (err) {
        addNotification({
          type: "error",
          alert: true,
          content:
            err instanceof Error
              ? err.message
              : t("oauth.disconnectFailed", { provider: label })
        });
      }
    },
    [invalidateAfterConnectionChange, addNotification, t]
  );

  return {
    connections,
    connectionByServerId,
    isLoading,
    connectingServerId,
    manualPrompt,
    isSubmittingManual,
    scopePrompt,
    dismissScopePrompt: () => setScopePrompt(null),
    error,
    testingServerId,
    testResults,
    startConnect,
    submitManualCode,
    cancelManual,
    testConnection,
    disconnectConnection,
    updateConsent: consentMutation.mutate,
    isUpdatingConsent: consentMutation.isPending
  };
}
