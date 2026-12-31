import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";

import { restFetch } from "../lib/rest-fetch";
import { isElectron } from "../lib/env";
import { providerCreditsQueryKey } from "../serverState/useProviderCredits";
import { useNotificationStore } from "../stores/NotificationStore";

export type OAuthProvider =
  | "openai"
  | "hf"
  | "claude"
  | "higgsfield"
  | "runway"
  | "pika"
  | "krea"
  | "suno";

interface OAuthProviderConfig {
  label: string;
  /** Whether the backend exposes a disconnect endpoint for this provider. */
  canDisconnect: boolean;
  /**
   * Whether `/start` may answer `manual: true`, meaning the provider redirects
   * somewhere this server cannot receive and the user finishes the login by
   * pasting something back to `/complete`.
   */
  canCompleteManually: boolean;
  /**
   * What the user pastes back: the whole redirect address the browser lands
   * on (Codex), or the `code#state` the provider's own page displays (Claude).
   */
  manualInput: OAuthManualInput;
  /** Model catalog provider ID whose cached models change on connect/disconnect. */
  modelProvider?: string;
  /**
   * Whether `/api/oauth/<provider>/status?state=<state>` tracks per-attempt
   * completion and failure status directly.
   */
  hasStateStatusEndpoint?: boolean;
}

/** What a manual completion asks the user to paste. */
export type OAuthManualInput = "address" | "code";

const PROVIDER_CONFIG = {
  // The OpenAI flow signs in to a ChatGPT plan. The API key is a separate
  // credential, so the toasts name the account the person signed in with.
  openai: {
    label: "ChatGPT",
    canDisconnect: true,
    canCompleteManually: true,
    manualInput: "address",
    modelProvider: PROVIDER_IDS.CODEX
  },
  hf: {
    label: "Hugging Face",
    canDisconnect: false,
    canCompleteManually: false,
    manualInput: "address"
  },
  claude: {
    label: "Claude",
    canDisconnect: true,
    canCompleteManually: true,
    manualInput: "code"
  },
  higgsfield: {
    label: "Higgsfield",
    canDisconnect: true,
    canCompleteManually: false,
    manualInput: "address",
    hasStateStatusEndpoint: true
  },
  runway: {
    label: "Runway",
    canDisconnect: true,
    canCompleteManually: false,
    manualInput: "address",
    modelProvider: PROVIDER_IDS.RUNWAY,
    hasStateStatusEndpoint: true
  },
  pika: {
    label: "Pika",
    canDisconnect: true,
    canCompleteManually: false,
    manualInput: "address",
    modelProvider: PROVIDER_IDS.PIKA,
    hasStateStatusEndpoint: true
  },
  krea: {
    label: "Krea",
    canDisconnect: true,
    canCompleteManually: false,
    manualInput: "address",
    modelProvider: PROVIDER_IDS.KREA_ACCOUNT,
    hasStateStatusEndpoint: true
  },
  suno: {
    label: "Suno",
    canDisconnect: true,
    canCompleteManually: false,
    manualInput: "address",
    modelProvider: PROVIDER_IDS.SUNO,
    hasStateStatusEndpoint: true
  }
} satisfies Record<OAuthProvider, OAuthProviderConfig>;

interface OAuthTokenEntry {
  id?: unknown;
  account_id?: unknown;
  created_at?: unknown;
  received_at?: unknown;
  expires_at?: unknown;
  updated_at?: unknown;
  needs_reauth?: boolean;
  [key: string]: unknown;
}

interface TokensResponse {
  tokens: unknown[];
}

const tokenNeedsReauth = (token: unknown): boolean =>
  typeof token === "object" &&
  token !== null &&
  (token as OAuthTokenEntry).needs_reauth === true;

/**
 * Normalize a token entry to its immutable sign-in identity so routine token
 * refreshes (which only update `received_at`, `expires_at`, or `updated_at`)
 * do not look like a new sign-in. Legacy fixtures carrying only `{ id, received_at }`
 * keep full comparison so sign-in over an expired Codex token remains detectable.
 */
const tokenSignInIdentity = (token: unknown): unknown => {
  if (typeof token !== "object" || token === null) {
    return token;
  }
  const entry = token as OAuthTokenEntry;
  if (entry.created_at !== undefined) {
    return {
      id: entry.id ?? null,
      account_id: entry.account_id ?? null,
      created_at: entry.created_at,
      needs_reauth: entry.needs_reauth === true
    };
  }
  if (entry.account_id !== undefined) {
    return {
      id: entry.id ?? null,
      account_id: entry.account_id,
      needs_reauth: entry.needs_reauth === true
    };
  }
  if (entry.updated_at !== undefined || entry.expires_at !== undefined) {
    return {
      id: entry.id ?? null,
      needs_reauth: entry.needs_reauth === true
    };
  }
  return entry;
};

interface StartResponse {
  auth_url?: string;
  /** Attempt-specific OAuth state parameter for status polling. */
  state?: string;
  /** The redirect can't reach this server — finish with a pasted address. */
  manual?: boolean;
  /** The address the provider redirects to, shown so the user recognizes it. */
  redirect_uri?: string;
  detail?: string;
}

interface LoginStatusResponse {
  status: string;
  error?: string;
}

const extractStateFromAuthUrl = (authUrl: string): string | null => {
  try {
    return new URL(authUrl).searchParams.get("state");
  } catch {
    return null;
  }
};

/** A login waiting for the user to paste back where the browser was sent. */
export interface OAuthManualPrompt {
  /** Authorization URL, in case the pop-up was blocked or closed. */
  authUrl: string;
  /** The redirect address to look for in the browser's address bar. */
  redirectUri: string | null;
  /** Whether to paste that address, or a code the provider's page shows. */
  input: OAuthManualInput;
}

/**
 * Claim a window synchronously so the browser credits it to the user's click,
 * and show something while /start is in flight. Returns null when the pop-up
 * was blocked. `noopener` is deliberately absent — it would null the handle we
 * need to navigate — so the opener link is severed by hand instead.
 */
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
    // A browser that refuses to let us touch the blank document can still be
    // navigated, which is all the flow actually needs.
  }
  return authWindow;
};

export interface OAuthConnection {
  /** The account the flow signs in to, for UI (e.g. "ChatGPT"). */
  label: string;
  /** True once the backend reports at least one usable stored token. */
  isConnected: boolean;
  /** True when a stored token has expired and requires signing in again. */
  needsReauth?: boolean;
  /** True while an OAuth flow is in progress and we're polling for the token. */
  isConnecting: boolean;
  /** Whether disconnect is supported for this provider. */
  canDisconnect: boolean;
  /** Open the provider's OAuth flow and poll for completion. */
  connect: () => Promise<void>;
  /** Revoke stored tokens (no-op when unsupported). */
  disconnect: () => Promise<void>;
  /** Set when the login can only be finished by pasting the redirect address. */
  manualPrompt: OAuthManualPrompt | null;
  /** Expected callback address, without sign-in parameters. */
  callbackUrl: string | null;
  /** True while a pasted address is being exchanged. */
  isSubmittingManual: boolean;
  /** Finish the pending login from the pasted address. */
  submitManualCode: (input: string) => Promise<void>;
  /** Abandon the pending login. */
  cancelManual: () => void;
  /**
   * Why the last sign-in attempt ended without a token, in the interface
   * language. Cleared when the next attempt starts or one succeeds.
   */
  error: string | null;
}

interface OAuthConnectionOptions {
  /** Called once a login started by `connect` stores a fresh token. */
  onConnected?: () => void;
}

/** Serialized sign-in identity metadata, so a replacement sign-in is visible while routine refreshes are ignored. */
const tokensFingerprint = (data: TokensResponse | undefined): string | null =>
  data?.tokens && data.tokens.length > 0
    ? JSON.stringify(data.tokens.map(tokenSignInIdentity))
    : null;

const hasUsableToken = (data: TokensResponse | undefined): boolean =>
  Boolean(
    data?.tokens &&
      data.tokens.length > 0 &&
      data.tokens.some((token) => !tokenNeedsReauth(token))
  );

/**
 * True when `data` contains at least one usable (non-`needs_reauth`) token
 * that differs from the `baseline` captured when `connect` started. Used by
 * both `refetchInterval` and the completion effect so polling never stalls on
 * an expired `needs_reauth: true` response before a replacement token lands.
 */
const hasFreshConnectedToken = (
  data: TokensResponse | undefined,
  baseline: string | null
): boolean => hasUsableToken(data) && tokensFingerprint(data) !== baseline;

/**
 * Per-provider model catalog query key prefixes used by `useModelsByProvider`,
 * `useEmbeddingModels`, and `useRerankModels`. Each cache entry is keyed as
 * `[prefix, provider]` or `[prefix, provider, taskKey]`.
 */
export const PROVIDER_MODEL_QUERY_PREFIXES = [
  "language-models",
  "image-models",
  "video-models",
  "tts-models",
  "asr-models",
  "music-models",
  "audio-to-audio-models",
  "embedding-models",
  "rerank-models"
] as const;

const MEDIA_OPTION_TASKS = ["image", "video"] as const;

/**
 * Invalidate provider availability and every cached model catalog that can
 * change when an OAuth credential is connected or disconnected.
 */
const invalidateProviderModelQueries = async (
  queryClient: QueryClient,
  modelProvider?: string
): Promise<void> => {
  const invalidations: Promise<void>[] = [
    queryClient.invalidateQueries({ queryKey: ["providers"] }),
    queryClient.invalidateQueries({ queryKey: providerCreditsQueryKey })
  ];
  if (modelProvider) {
    for (const prefix of PROVIDER_MODEL_QUERY_PREFIXES) {
      invalidations.push(
        queryClient.invalidateQueries({ queryKey: [prefix, modelProvider] })
      );
    }
    // Unscoped catalogs that aggregate all configured providers (3D models and
    // the flat TTS voice list read by script setup).
    invalidations.push(
      queryClient.invalidateQueries({ queryKey: ["3d-models"] }),
      queryClient.invalidateQueries({ queryKey: ["tts-models"], exact: true })
    );
    for (const task of MEDIA_OPTION_TASKS) {
      invalidations.push(
        queryClient.invalidateQueries({
          queryKey: ["media-options", task, modelProvider]
        })
      );
    }
  }
  await Promise.all(invalidations);
};

/**
 * OAuth connection state for a provider, extracted from the settings menus so
 * it can drive the provider cards. Pass `null` to keep the hook inert (no
 * request, never connected) — lets a card call it unconditionally.
 */
export const useOAuthConnection = (
  provider: OAuthProvider | null,
  options?: OAuthConnectionOptions
): OAuthConnection => {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [isConnecting, setIsConnecting] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null);
  const [manualPrompt, setManualPrompt] = useState<OAuthManualPrompt | null>(
    null
  );
  const [isSubmittingManual, setIsSubmittingManual] = useState(false);
  const loginAttempt = useRef(0);
  const pendingState = useRef<string | null>(null);
  const [loginState, setLoginState] = useState<string | null>(null);
  const [awaitingStart, setAwaitingStart] = useState(false);
  const loginWindow = useRef<Window | null>(null);
  // The stored sign-in identity captured authoritatively BEFORE `/start` is
  // called, so legacy providers without a state-correlated `/status` route
  // never rely on client/server clock comparisons.
  const [baseline, setBaseline] = useState<string | null>(null);
  const [baselineReady, setBaselineReady] = useState(false);
  const onConnected = options?.onConnected;

  const config: OAuthProviderConfig | null = provider
    ? PROVIDER_CONFIG[provider]
    : null;
  const tokenQueryKey = useMemo(() => ["oauth-token", provider], [provider]);

  const fetchTokens = useCallback(async (): Promise<TokensResponse> => {
    const response = await restFetch(`/api/oauth/${provider}/tokens`);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${config?.label} token`);
    }
    // SAFETY: the tokens route answers with this JSON shape.
    return (await response.json()) as TokensResponse;
  }, [provider, config?.label]);

  const isStateCorrelated = Boolean(
    config?.hasStateStatusEndpoint && isConnecting && !awaitingStart && loginState
  );

  const { data, isError } = useQuery({
    queryKey: tokenQueryKey,
    queryFn: fetchTokens,
    enabled: provider !== null,
    refetchInterval: (query) =>
      isConnecting &&
      !awaitingStart &&
      baselineReady &&
      !isStateCorrelated &&
      !hasFreshConnectedToken(query.state.data, baseline)
        ? 2000
        : false,
    retry: true
  });

  const hasStoredToken = !!(data?.tokens && data.tokens.length > 0);
  const isConnected = hasUsableToken(data);
  const needsReauth = hasStoredToken && !isConnected;
  const hasFreshToken =
    !awaitingStart &&
    baselineReady &&
    !isStateCorrelated &&
    hasFreshConnectedToken(data, baseline);

  const finishConnection = useCallback(() => {
    if (!config) return;
    pendingState.current = null;
    loginWindow.current = null;
    setLoginState(null);
    setAwaitingStart(false);
    setIsConnecting(false);
    setBaselineReady(false);
    setManualPrompt(null);
    setError(null);
    void queryClient.invalidateQueries({ queryKey: tokenQueryKey });
    void invalidateProviderModelQueries(queryClient, config.modelProvider);
    addNotification({
      content: t("oauth.connected", { provider: config.label }),
      type: "success",
      alert: true
    });
    onConnected?.();
  }, [config, queryClient, tokenQueryKey, addNotification, t, onConnected]);

  // Resolve the connecting state once a fresh token lands (legacy flows
  // without state-correlated completion status) or the poll errors.
  useEffect(() => {
    if (!isConnecting || awaitingStart || isStateCorrelated || !config) {
      return;
    }
    if (hasFreshToken) {
      finishConnection();
    } else if (isError) {
      const message = t("oauth.checkFailed", { provider: config.label });
      pendingState.current = null;
      setLoginState(null);
      setIsConnecting(false);
      setBaselineReady(false);
      setError(message);
      addNotification({ content: message, type: "error", alert: true });
    }
  }, [
    isConnecting,
    awaitingStart,
    isStateCorrelated,
    hasFreshToken,
    isError,
    finishConnection,
    addNotification,
    config,
    t
  ]);

  const cancelCodexState = useCallback(async (state: string) => {
    try {
      const response = await restFetch("/api/oauth/openai/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state })
      });
      if (!response.ok) {
        throw new Error("Callback listener could not be closed");
      }
    } catch {
      addNotification({
        content: t("oauth.listenerStillOpen"),
        type: "warning",
        alert: true
      });
    }
  }, [addNotification, t]);

  const connect = useCallback(async () => {
    if (!provider || !config) {
      return;
    }
    setLoginState(null);
    pendingState.current = null;
    setCallbackUrl(null);
    setError(null);
    setBaseline(null);
    setBaselineReady(false);
    setAwaitingStart(true);
    setIsConnecting(true);
    const attempt = ++loginAttempt.current;

    // The auth URL only exists after a round-trip to /start, but a window
    // opened after that await counts as gestureless and mobile browsers block
    // it silently — the login page simply never appears. So claim the window
    // now, in the click's own tick, and point it at the URL once it lands.
    const useNativeBrowser = isElectron && !!window.api?.shell?.openExternal;
    const authWindow = useNativeBrowser
      ? null
      : openPlaceholderWindow(t("oauth.connecting", { provider: config.label }));
    loginWindow.current = authWindow;

    try {
      // Establish an authoritative pre-connect baseline BEFORE `/start` runs
      // so pre-existing credentials (even from the same second) can never be
      // mistaken for a brand-new login, and newly issued tokens behind the
      // client clock are never swallowed as a baseline.
      let baselineData: TokensResponse | undefined;
      const tokenQueryState =
        queryClient.getQueryState<TokensResponse>(tokenQueryKey);
      if (
        tokenQueryState?.status === "success" &&
        tokenQueryState.fetchStatus === "idle"
      ) {
        baselineData = tokenQueryState.data;
      } else {
        baselineData = await queryClient.fetchQuery<TokensResponse>({
          queryKey: tokenQueryKey,
          queryFn: fetchTokens,
          staleTime: 0
        });
      }
      if (attempt !== loginAttempt.current) {
        authWindow?.close();
        return;
      }
      setBaseline(tokensFingerprint(baselineData));
      setBaselineReady(true);

      const response = await restFetch(`/api/oauth/${provider}/start`);
      // SAFETY: the start route answers with this JSON shape, or with a body
      // that is not JSON, which the catch turns into null.
      const body = (await response.json().catch(() => null)) as
        | StartResponse
        | null;

      if (!response.ok || !body?.auth_url) {
        throw new Error(
          body?.detail || t("oauth.startFailed", { provider: config.label })
        );
      }

      const authUrl = body.auth_url;
      const state = body.state?.trim() || extractStateFromAuthUrl(authUrl);
      if (attempt !== loginAttempt.current) {
        if (provider === "openai" && state) {
          await cancelCodexState(state);
        }
        authWindow?.close();
        return;
      }
      pendingState.current = state;
      setLoginState(body.manual ? null : state);
      setAwaitingStart(false);
      if (body.redirect_uri) {
        const callback = new URL(body.redirect_uri);
        callback.search = "";
        callback.hash = "";
        setCallbackUrl(callback.toString());
      }
      // The provider will redirect somewhere this server never sees. Ask for
      // the address the browser lands on instead of waiting for a callback
      // that cannot arrive.
      if (body.manual && config.canCompleteManually) {
        setManualPrompt({
          authUrl,
          redirectUri: body.redirect_uri ?? null,
          input: config.manualInput
        });
      }
      if (useNativeBrowser) {
        await window.api?.shell?.openExternal(authUrl);
      } else if (authWindow) {
        authWindow.location.replace(authUrl);
      } else {
        // Pop-up blocked (the strict default on mobile Safari). Hand the whole
        // tab to the provider instead; the poll picks the token up on return.
        window.open(authUrl, "_self");
      }
    } catch (caught) {
      authWindow?.close();
      if (attempt !== loginAttempt.current) {
        return;
      }
      const message =
        caught instanceof Error
          ? caught.message
          : t("oauth.startFailed", { provider: config.label });
      setAwaitingStart(false);
      setIsConnecting(false);
      setBaselineReady(false);
      setManualPrompt(null);
      setError(message);
      addNotification({ content: message, type: "error", alert: true });
    }
  }, [
    provider,
    config,
    addNotification,
    queryClient,
    tokenQueryKey,
    fetchTokens,
    cancelCodexState,
    t
  ]);

  const submitManualCode = useCallback(
    async (input: string) => {
      if (!provider || !config) {
        return;
      }
      setIsSubmittingManual(true);
      try {
        const response = await restFetch(`/api/oauth/${provider}/complete`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: input })
        });
        // SAFETY: the complete route answers with this JSON shape, or with a
        // body that is not JSON, which the catch turns into null.
        const body = (await response.json().catch(() => null)) as
          | { detail?: string }
          | null;
        if (!response.ok) {
          throw new Error(
            body?.detail ||
              t("oauth.completeFailed", { provider: config.label })
          );
        }
        setManualPrompt(null);
        await queryClient.invalidateQueries({ queryKey: tokenQueryKey });
      } catch (caught) {
        addNotification({
          content:
            caught instanceof Error
              ? caught.message
              : t("oauth.completeFailed", { provider: config.label }),
          type: "error",
          alert: true
        });
      } finally {
        setIsSubmittingManual(false);
      }
    },
    [provider, config, addNotification, queryClient, tokenQueryKey, t]
  );

  const cancelManual = useCallback(() => {
    loginAttempt.current += 1;
    loginWindow.current?.close();
    loginWindow.current = null;
    const state = pendingState.current;
    pendingState.current = null;
    setLoginState(null);
    setAwaitingStart(false);
    setManualPrompt(null);
    setBaselineReady(false);
    setIsConnecting(false);
    if (provider === "openai" && state) {
      void cancelCodexState(state);
    }
  }, [provider, cancelCodexState]);

  useEffect(() => {
    if (!isConnecting) {
      return;
    }
    const timeout = window.setTimeout(() => {
      const message = t("oauth.timedOut");
      cancelManual();
      setError(message);
      addNotification({ content: message, type: "error", alert: true });
    }, manualPrompt ? 10 * 60 * 1000 : 5 * 60 * 1000);
    return () => window.clearTimeout(timeout);
  }, [isConnecting, manualPrompt, cancelManual, addNotification, t]);

  const statusPollingEnabled =
    isConnecting &&
    !awaitingStart &&
    !!loginState &&
    (provider === "openai" || Boolean(config?.hasStateStatusEndpoint));

  const { data: loginStatus, isError: isLoginStatusError } = useQuery({
    queryKey: ["oauth-login-status", provider, loginState],
    queryFn: async () => {
      if (provider === "openai") {
        const response = await restFetch("/api/oauth/openai/status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ state: loginState })
        });
        if (!response.ok) {
          throw new Error("Could not check sign-in status");
        }
        // SAFETY: the status route answers with this JSON shape.
        return (await response.json()) as LoginStatusResponse;
      }
      const response = await restFetch(
        `/api/oauth/${provider}/status?state=${encodeURIComponent(loginState ?? "")}`
      );
      if (!response.ok) {
        throw new Error("Could not check sign-in status");
      }
      // SAFETY: the status route answers with this JSON shape.
      return (await response.json()) as LoginStatusResponse;
    },
    enabled: statusPollingEnabled,
    refetchInterval: 2000,
    retry: false
  });

  useEffect(() => {
    if (!isConnecting || !statusPollingEnabled) {
      return;
    }
    if (isStateCorrelated && isLoginStatusError && config) {
      const message = t("oauth.checkFailed", { provider: config.label });
      cancelManual();
      setError(message);
      addNotification({ content: message, type: "error", alert: true });
      return;
    }
    if (!loginStatus) {
      return;
    }
    if (isStateCorrelated && loginStatus.status === "completed") {
      finishConnection();
      return;
    }
    const messages: Record<string, string> = {
      failed: loginStatus.error || t("oauth.failed"),
      cancelled: loginStatus.error || t("oauth.cancelled"),
      expired: loginStatus.error || t("oauth.expired"),
      unknown: loginStatus.error || t("oauth.expired")
    };
    const message = messages[loginStatus.status];
    if (message) {
      cancelManual();
      setError(message);
      addNotification({ content: message, type: "error", alert: true });
    }
  }, [
    loginStatus,
    isLoginStatusError,
    isConnecting,
    statusPollingEnabled,
    isStateCorrelated,
    config,
    finishConnection,
    cancelManual,
    addNotification,
    t
  ]);

  const disconnect = useCallback(async () => {
    if (!provider || !config?.canDisconnect) {
      return;
    }
    try {
      const response = await restFetch(`/api/oauth/${provider}/disconnect`, {
        method: "POST"
      });
      if (!response.ok) {
        throw new Error("Failed to disconnect");
      }
      await queryClient.invalidateQueries({ queryKey: tokenQueryKey });
      await invalidateProviderModelQueries(queryClient, config.modelProvider);
      addNotification({
        content: t("oauth.disconnected", { provider: config.label }),
        type: "success",
        alert: true
      });
    } catch {
      addNotification({
        content: t("oauth.disconnectFailed", { provider: config.label }),
        type: "error",
        alert: true
      });
    }
  }, [provider, config, addNotification, queryClient, tokenQueryKey, t]);

  return {
    label: config?.label ?? "",
    isConnected,
    needsReauth,
    isConnecting,
    canDisconnect: config?.canDisconnect ?? false,
    connect,
    disconnect,
    manualPrompt,
    callbackUrl: isConnecting ? callbackUrl : null,
    isSubmittingManual,
    submitManualCode,
    cancelManual,
    error
  };
};
