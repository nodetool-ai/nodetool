import React from "react";
import { asMock, stub } from "../../test-utils/doubles";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
  PROVIDER_MODEL_QUERY_PREFIXES,
  useOAuthConnection,
  type OAuthProvider
} from "../useOAuthConnection";
import { restFetch } from "../../lib/rest-fetch";
import { providerCreditsQueryKey } from "../../serverState/useProviderCredits";
import { useNotificationStore } from "../../stores/NotificationStore";

jest.mock("../../lib/rest-fetch");
jest.mock("../../lib/env", () => ({ isElectron: false }));
jest.mock("../../stores/NotificationStore");

const mockRestFetch = restFetch as jest.MockedFunction<typeof restFetch>;
const mockAddNotification = jest.fn();

const jsonResponse = (body: unknown, ok = true): Response =>
  stub<Response>({ ok, json: async () => body });

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } }
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
};

/** Stand-in for the window connect() claims in the click's own tick. */
const fakeAuthWindow = () =>
  stub<Window>({
    opener: {},
    document: { title: "" },
    location: { replace: jest.fn() },
    close: jest.fn()
  });

describe("useOAuthConnection", () => {
  it("stops waiting as soon as the backend reports a callback failure", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/start")) {
        return jsonResponse({ auth_url: "https://example.com/auth?state=failed-login" });
      }
      if (url.endsWith("/status")) {
        return jsonResponse({ status: "failed" });
      }
      return jsonResponse({ tokens: [] });
    });
    const { result } = renderHook(() => useOAuthConnection("openai"), { wrapper: createWrapper() });
    await act(async () => { await result.current.connect(); });
    await waitFor(() => expect(result.current.isConnecting).toBe(false));
    expect(mockAddNotification).toHaveBeenCalledWith(expect.objectContaining({
      content: "Sign-in failed. Please try again.", type: "error"
    }));
  });

  it("stops waiting and closes the Codex callback when cancelled", async () => {
    mockRestFetch.mockImplementation(async (input) => jsonResponse(
      String(input).endsWith("/start")
        ? { auth_url: "https://example.com/auth?state=pending-login", redirect_uri: "http://localhost:1455/auth/callback?code=private&state=private#private" }
        : { tokens: [] }
    ));
    const { result } = renderHook(() => useOAuthConnection("openai"), {
      wrapper: createWrapper()
    });
    await act(async () => { await result.current.connect(); });
    expect(result.current.isConnecting).toBe(true);
    expect(result.current.callbackUrl).toBe("http://localhost:1455/auth/callback");
    await act(async () => { result.current.cancelManual(); });
    expect(result.current.callbackUrl).toBeNull();
    expect(result.current.isConnecting).toBe(false);
    expect(mockRestFetch).toHaveBeenCalledWith("/api/oauth/openai/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "pending-login" })
    });
  });

  it("stops waiting when the local callback expires", async () => {
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() => useOAuthConnection("openai"), {
        wrapper: createWrapper()
      });
      await act(async () => { await result.current.connect(); });
      await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000); });
      expect(result.current.isConnecting).toBe(false);
      expect(mockAddNotification).toHaveBeenCalledWith(expect.objectContaining({
        content: "Sign-in timed out. Please try again."
      }));
      expect(result.current.error).toBe("Sign-in timed out. Please try again.");
      await act(async () => { await result.current.connect(); });
      expect(result.current.error).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(window, "open").mockReturnValue(fakeAuthWindow());
    asMock(useNotificationStore).mockImplementation(
      <T,>(selector: (state: { addNotification: typeof mockAddNotification }) => T) =>
        selector({ addNotification: mockAddNotification })
    );
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/start"))
        return jsonResponse({ auth_url: "https://example.com/auth" });
      if (url.endsWith("/disconnect")) return jsonResponse({});
      return jsonResponse({});
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("stays inert and issues no request when provider is null", async () => {
    const { result } = renderHook(() => useOAuthConnection(null), {
      wrapper: createWrapper()
    });

    expect(result.current.isConnected).toBe(false);
    expect(result.current.canDisconnect).toBe(false);
    expect(result.current.label).toBe("");
    // Give any (unexpected) query a tick to fire.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockRestFetch).not.toHaveBeenCalled();
  });

  it("reports connected once the backend returns a token", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens"))
        return jsonResponse({ tokens: ["token-1"] });
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("openai"), {
      wrapper: createWrapper()
    });

    await waitFor(() => expect(result.current.isConnected).toBe(true));
    expect(result.current.needsReauth).toBe(false);
    expect(result.current.label).toBe("ChatGPT");
    expect(result.current.canDisconnect).toBe(true);
  });

  it("reports needsReauth=true and isConnected=false when stored tokens require reconnection", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens")) {
        return jsonResponse({
          tokens: [{ id: "cred-1", needs_reauth: true }]
        });
      }
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("krea"), {
      wrapper: createWrapper()
    });

    await waitFor(() => expect(result.current.needsReauth).toBe(true));
    expect(result.current.isConnected).toBe(false);
    expect(result.current.canDisconnect).toBe(true);
  });

  it("claims a window before /start, then navigates it to the auth URL", async () => {
    const authWindow = fakeAuthWindow();
    (window.open as jest.MockedFunction<typeof window.open>).mockReturnValue(
      authWindow
    );

    const { result } = renderHook(() => useOAuthConnection("hf"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });

    // Opened blank so the click's own tick pays for it — a window opened after
    // the /start round-trip is blocked on mobile.
    expect(window.open).toHaveBeenCalledWith(
      "",
      "_blank",
      "width=600,height=700"
    );
    expect(mockRestFetch).toHaveBeenCalledWith("/api/oauth/hf/start");
    expect(authWindow.location.replace).toHaveBeenCalledWith(
      "https://example.com/auth"
    );
    expect(authWindow.opener).toBeNull();
  });

  it("falls back to a same-tab navigation when the pop-up is blocked", async () => {
    const open = (
      window.open as jest.MockedFunction<typeof window.open>
    ).mockReturnValue(null);

    const { result } = renderHook(() => useOAuthConnection("hf"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });

    expect(open).toHaveBeenCalledWith("https://example.com/auth", "_self");
  });

  it("asks for the redirect address when /start answers manual", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/start"))
        return jsonResponse({
          auth_url: "https://example.com/auth",
          manual: true,
          redirect_uri: "http://localhost:1455/auth/callback"
        });
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("openai"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.manualPrompt).toEqual({
      authUrl: "https://example.com/auth",
      redirectUri: "http://localhost:1455/auth/callback",
      input: "address"
    });
  });

  it("asks Claude users for the displayed code when /start answers manual", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/start"))
        return jsonResponse({
          auth_url: "https://claude.com/cai/oauth/authorize",
          manual: true,
          redirect_uri: null
        });
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("claude"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.manualPrompt).toEqual({
      authUrl: "https://claude.com/cai/oauth/authorize",
      redirectUri: null,
      input: "code"
    });
  });

  it("posts a pasted address to /complete and clears the prompt", async () => {
    let connected = false;
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens"))
        return jsonResponse({ tokens: connected ? ["token-1"] : [] });
      if (url.endsWith("/start"))
        return jsonResponse({
          auth_url: "https://example.com/auth",
          manual: true,
          redirect_uri: "http://localhost:1455/auth/callback"
        });
      if (url.endsWith("/complete")) {
        connected = true;
        return jsonResponse({ success: true });
      }
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("openai"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });
    await act(async () => {
      await result.current.submitManualCode(
        "http://localhost:1455/auth/callback?code=ac_abc&state=st"
      );
    });

    expect(mockRestFetch).toHaveBeenCalledWith("/api/oauth/openai/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: "http://localhost:1455/auth/callback?code=ac_abc&state=st"
      })
    });
    expect(result.current.manualPrompt).toBeNull();
    await waitFor(() => expect(result.current.isConnected).toBe(true));
  });

  it("keeps the prompt open when /complete refuses the address", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/start"))
        return jsonResponse({
          auth_url: "https://example.com/auth",
          manual: true,
          redirect_uri: "http://localhost:1455/auth/callback"
        });
      if (url.endsWith("/complete"))
        return jsonResponse({ detail: "That sign-in expired" }, false);
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("openai"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });
    await act(async () => {
      await result.current.submitManualCode("garbage");
    });

    expect(result.current.manualPrompt).not.toBeNull();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ content: "That sign-in expired", type: "error" })
    );
  });

  it("never prompts for a paste on a provider without a /complete route", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/start"))
        return jsonResponse({ auth_url: "https://example.com/auth", manual: true });
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("hf"), {
      wrapper: createWrapper()
    });

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.manualPrompt).toBeNull();
  });

  it("calls the disconnect endpoint for a provider that supports it", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/tokens"))
        return jsonResponse({ tokens: ["token-1"] });
      if (url.endsWith("/disconnect")) return jsonResponse({});
      return jsonResponse({});
    });

    const { result } = renderHook(() => useOAuthConnection("openai"), {
      wrapper: createWrapper()
    });

    await waitFor(() => expect(result.current.isConnected).toBe(true));

    await act(async () => {
      await result.current.disconnect();
    });

    expect(mockRestFetch).toHaveBeenCalledWith("/api/oauth/openai/disconnect", {
      method: "POST"
    });
  });

  it("does not support disconnect for HuggingFace", async () => {
    const { result } = renderHook(() => useOAuthConnection("hf"), {
      wrapper: createWrapper()
    });

    expect(result.current.canDisconnect).toBe(false);

    await act(async () => {
      await result.current.disconnect();
    });

    // Only the token poll may have fired; no disconnect request.
    expect(
      mockRestFetch.mock.calls.some(([input]) =>
        String(input).endsWith("/disconnect")
      )
    ).toBe(false);
  });

  describe("connect polling", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it("polls until connected, then fires a success notification", async () => {
      jest.useFakeTimers();
      let tokenCalls = 0;
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) {
          tokenCalls += 1;
          // Initial fetch + early polls report no token; a later poll lands
          // the token once the (simulated) OAuth round-trip completes.
          return jsonResponse({ tokens: tokenCalls > 2 ? ["token-1"] : [] });
        }
        if (url.endsWith("/start"))
          return jsonResponse({ auth_url: "https://example.com/auth" });
        return jsonResponse({});
      });

      const { result } = renderHook(() => useOAuthConnection("openai"), {
        wrapper: createWrapper()
      });

      // Let the initial token fetch settle before starting the flow.
      await act(async () => {
        jest.advanceTimersByTime(100);
      });
      expect(result.current.isConnecting).toBe(false);
      expect(result.current.isConnected).toBe(false);

      await act(async () => {
        await result.current.connect();
      });
      expect(result.current.isConnecting).toBe(true);

      // Drive the 2s refetchInterval until the backend reports a token. Each
      // advance lets react-query fire one poll and flush its async result.
      for (let i = 0; i < 10 && !result.current.isConnected; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(2000);
        });
      }

      expect(result.current.isConnected).toBe(true);
      expect(result.current.isConnecting).toBe(false);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          content: "Successfully connected to ChatGPT",
          type: "success",
          alert: true
        })
      );
    });

    it("waits for a fresh token when signing in over an expired one", async () => {
      jest.useFakeTimers();
      const expired = { id: "cred-1", received_at: "2026-01-01T00:00:00Z" };
      const fresh = { id: "cred-1", received_at: "2026-10-07T00:00:00Z" };
      let signedIn = false;
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens"))
          return jsonResponse({ tokens: [signedIn ? fresh : expired] });
        if (url.endsWith("/start"))
          return jsonResponse({ auth_url: "https://example.com/auth" });
        return jsonResponse({});
      });
      const onConnected = jest.fn();

      const { result } = renderHook(
        () => useOAuthConnection("openai", { onConnected }),
        { wrapper: createWrapper() }
      );
      await waitFor(() => expect(result.current.isConnected).toBe(true));

      await act(async () => {
        await result.current.connect();
      });
      await act(async () => {
        jest.advanceTimersByTime(2000);
      });
      // The expired token is still stored: the login has not finished.
      expect(result.current.isConnecting).toBe(true);
      expect(onConnected).not.toHaveBeenCalled();

      signedIn = true;
      for (let i = 0; i < 5 && result.current.isConnecting; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(2000);
        });
      }

      expect(result.current.isConnecting).toBe(false);
      expect(onConnected).toHaveBeenCalledTimes(1);
    });

    it("establishes an authoritative pre-connect baseline before /start when initial /tokens is still in flight and keeps polling over needs_reauth", async () => {
      jest.useFakeTimers();
      let resolveInitialTokens!: (response: Response) => void;
      const initialTokensPromise = new Promise<Response>((resolve) => {
        resolveInitialTokens = resolve;
      });
      let tokenCalls = 0;
      let startCalls = 0;
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) {
          tokenCalls += 1;
          if (tokenCalls === 1) {
            return initialTokensPromise;
          }
          return jsonResponse({
            tokens: [
              {
                id: "cred-2",
                created_at: "2026-12-30T12:00:00Z",
                received_at: "2026-12-30T12:00:00Z",
                needs_reauth: false
              }
            ]
          });
        }
        if (url.endsWith("/start")) {
          startCalls += 1;
          return jsonResponse({ auth_url: "https://example.com/auth" });
        }
        return jsonResponse({});
      });
      const onConnected = jest.fn();

      const { result } = renderHook(
        () => useOAuthConnection("krea", { onConnected }),
        { wrapper: createWrapper() }
      );

      // Start connect() while the initial /tokens fetch is still in flight:
      // `/start` must wait for the authoritative baseline before firing.
      let connectPromise!: Promise<void>;
      act(() => {
        connectPromise = result.current.connect();
      });
      expect(result.current.isConnecting).toBe(true);
      expect(startCalls).toBe(0);

      // Initial delayed response reports an expired token requiring reauth.
      await act(async () => {
        resolveInitialTokens(
          jsonResponse({
            tokens: [
              {
                id: "cred-1",
                created_at: "2026-01-01T00:00:00Z",
                received_at: "2026-01-01T00:00:00Z",
                needs_reauth: true
              }
            ]
          })
        );
        await connectPromise;
        await jest.advanceTimersByTimeAsync(100);
      });

      expect(startCalls).toBe(1);
      expect(result.current.isConnecting).toBe(true);
      expect(result.current.isConnected).toBe(false);
      expect(result.current.needsReauth).toBe(true);

      // Polling must continue and pick up the usable replacement credential.
      for (let i = 0; i < 5 && result.current.isConnecting; i += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(2000);
        });
      }

      expect(tokenCalls).toBeGreaterThanOrEqual(2);
      expect(result.current.isConnecting).toBe(false);
      expect(result.current.isConnected).toBe(true);
      expect(result.current.needsReauth).toBe(false);
      expect(onConnected).toHaveBeenCalledTimes(1);
    });

    it("does not misclassify an existing credential created earlier in the same second as newly created (F50)", async () => {
      jest.useFakeTimers();
      // Exact Astra F50 reproduction: existing credential created at 10:00:20.100,
      // connect clicked at 10:00:20.900 while the initial /tokens fetch is pending.
      jest.setSystemTime(new Date("2026-12-30T10:00:20.900Z"));
      let resolveInitialTokens!: (response: Response) => void;
      const initialTokensPromise = new Promise<Response>((resolve) => {
        resolveInitialTokens = resolve;
      });
      let tokenCalls = 0;
      let replaced = false;
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) {
          tokenCalls += 1;
          if (tokenCalls === 1) {
            return initialTokensPromise;
          }
          return jsonResponse({
            tokens: [
              replaced
                ? {
                    id: "cred-2",
                    account_id: "acct-2",
                    // Server clock behind client clock: must STILL complete once issued.
                    created_at: "2026-12-30T10:00:15.000Z",
                    received_at: "2026-12-30T10:00:15.000Z",
                    needs_reauth: false
                  }
                : {
                    id: "cred-1",
                    account_id: "acct-1",
                    created_at: "2026-12-30T10:00:20.100Z",
                    received_at: "2026-12-30T10:00:20.100Z",
                    needs_reauth: false
                  }
            ]
          });
        }
        if (url.endsWith("/start")) {
          return jsonResponse({ auth_url: "https://example.com/auth" });
        }
        return jsonResponse({});
      });
      const onConnected = jest.fn();

      const { result } = renderHook(
        () => useOAuthConnection("hf", { onConnected }),
        { wrapper: createWrapper() }
      );

      let connectPromise!: Promise<void>;
      act(() => {
        connectPromise = result.current.connect();
      });

      // Resolve pre-connect baseline with the same-second existing credential.
      await act(async () => {
        resolveInitialTokens(
          jsonResponse({
            tokens: [
              {
                id: "cred-1",
                account_id: "acct-1",
                created_at: "2026-12-30T10:00:20.100Z",
                received_at: "2026-12-30T10:00:20.100Z",
                needs_reauth: false
              }
            ]
          })
        );
        await connectPromise;
        await jest.advanceTimersByTimeAsync(100);
      });

      // Pre-existing same-second credential must NOT finish connect.
      expect(result.current.isConnecting).toBe(true);
      expect(onConnected).not.toHaveBeenCalled();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isConnecting).toBe(true);
      expect(onConnected).not.toHaveBeenCalled();

      // Once a real replacement lands (even with an earlier server timestamp),
      // connect resolves cleanly because it differs from the pre-start baseline.
      replaced = true;
      for (let i = 0; i < 5 && result.current.isConnecting; i += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(2000);
        });
      }

      expect(result.current.isConnecting).toBe(false);
      expect(result.current.isConnected).toBe(true);
      expect(onConnected).toHaveBeenCalledTimes(1);
    });

    it("does not complete prematurely when a cached empty query has an in-flight refetch returning an existing credential", async () => {
      jest.useFakeTimers();
      let resolveRefetch!: (response: Response) => void;
      const refetchPromise = new Promise<Response>((resolve) => {
        resolveRefetch = resolve;
      });
      let tokenCalls = 0;
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) {
          tokenCalls += 1;
          if (tokenCalls === 1) {
            return refetchPromise;
          }
          return jsonResponse({
            tokens: [
              {
                id: "cred-1",
                account_id: "acct-1",
                created_at: "2026-01-01T00:00:00Z",
                received_at: "2026-01-01T00:00:00Z",
                needs_reauth: false
              }
            ]
          });
        }
        if (url.endsWith("/start")) {
          return jsonResponse({ auth_url: "https://example.com/auth" });
        }
        return jsonResponse({});
      });

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } }
      });
      queryClient.setQueryData(["oauth-token", "krea"], { tokens: [] }, {
        updatedAt: Date.now() - 10_000
      });
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      );
      const onConnected = jest.fn();

      const { result } = renderHook(
        () => useOAuthConnection("krea", { onConnected }),
        { wrapper }
      );

      let connectPromise!: Promise<void>;
      act(() => {
        connectPromise = result.current.connect();
      });

      // The pre-connect refetch resolves with a pre-existing usable credential.
      await act(async () => {
        resolveRefetch(
          jsonResponse({
            tokens: [
              {
                id: "cred-1",
                account_id: "acct-1",
                created_at: "2026-01-01T00:00:00Z",
                received_at: "2026-01-01T00:00:00Z",
                needs_reauth: false
              }
            ]
          })
        );
        await connectPromise;
        await jest.advanceTimersByTimeAsync(100);
      });

      expect(result.current.isConnecting).toBe(true);
      expect(onConnected).not.toHaveBeenCalled();
    });

    it("ignores routine token refreshes that change received_at/expires_at without replacing the sign-in", async () => {
      jest.useFakeTimers();
      let refreshed = false;
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) {
          return jsonResponse({
            tokens: [
              {
                id: "cred-1",
                account_id: "acct-1",
                created_at: "2026-01-01T00:00:00Z",
                received_at: refreshed
                  ? "2026-12-30T12:05:00Z"
                  : "2026-01-01T00:00:00Z",
                expires_at: refreshed
                  ? "2026-12-30T13:05:00Z"
                  : "2026-12-30T12:00:00Z",
                updated_at: refreshed
                  ? "2026-12-30T12:05:00Z"
                  : "2026-01-01T00:00:00Z",
                needs_reauth: false
              }
            ]
          });
        }
        if (url.endsWith("/start")) {
          return jsonResponse({ auth_url: "https://example.com/auth" });
        }
        return jsonResponse({});
      });
      const onConnected = jest.fn();

      const { result } = renderHook(
        () => useOAuthConnection("krea", { onConnected }),
        { wrapper: createWrapper() }
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      expect(result.current.isConnected).toBe(true);

      await act(async () => {
        await result.current.connect();
      });

      // Simulate a routine background refresh on the same sign-in (same created_at & account_id).
      refreshed = true;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2000);
      });

      expect(result.current.isConnecting).toBe(true);
      expect(onConnected).not.toHaveBeenCalled();
    });

    it("correlates MCP OAuth provider completion strictly with GET /api/oauth/<provider>/status?state= (F50)", async () => {
      jest.useFakeTimers();
      let statusPhase: "pending" | "completed" = "pending";
      let tokenList: unknown[] = [];
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) {
          return jsonResponse({ tokens: tokenList });
        }
        if (url.endsWith("/start")) {
          return jsonResponse({
            auth_url: "https://api.krea.ai/oauth/authorize?state=krea-state-1",
            state: "krea-state-1"
          });
        }
        if (url === "/api/oauth/krea/status?state=krea-state-1") {
          return jsonResponse({ status: statusPhase });
        }
        return jsonResponse({});
      });
      const onConnected = jest.fn();

      const { result } = renderHook(
        () => useOAuthConnection("krea", { onConnected }),
        { wrapper: createWrapper() }
      );

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      await act(async () => {
        await result.current.connect();
        await jest.advanceTimersByTimeAsync(100);
      });

      // Even if an unrelated token appears in /tokens, pending state does NOT finish connect.
      tokenList = [{ id: "other-cred", created_at: "2026-12-30T10:00:00Z" }];
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isConnecting).toBe(true);
      expect(onConnected).not.toHaveBeenCalled();

      // Once the attempt's own state reports completed, connect finishes and refetches tokens.
      statusPhase = "completed";
      for (let i = 0; i < 5 && result.current.isConnecting; i += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(2000);
        });
      }

      expect(result.current.isConnecting).toBe(false);
      expect(result.current.isConnected).toBe(true);
      expect(onConnected).toHaveBeenCalledTimes(1);
    });

    it("surfaces attempt failure and unknown/expired state from GET /api/oauth/<provider>/status?state= (F50)", async () => {
      mockRestFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/tokens")) return jsonResponse({ tokens: [] });
        if (url.endsWith("/start")) {
          return jsonResponse({
            auth_url: "https://mcp.runwayml.com/oauth?state=rw-fail",
            state: "rw-fail"
          });
        }
        if (url === "/api/oauth/runway/status?state=rw-fail") {
          return jsonResponse({
            status: "failed",
            error: "Runway authorization was denied."
          });
        }
        return jsonResponse({});
      });

      const { result } = renderHook(() => useOAuthConnection("runway"), {
        wrapper: createWrapper()
      });

      await act(async () => {
        await result.current.connect();
      });

      await waitFor(() => expect(result.current.isConnecting).toBe(false));
      expect(result.current.error).toBe("Runway authorization was denied.");
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          content: "Runway authorization was denied.",
          type: "error"
        })
      );
    });

    it.each([
      ["openai", "codex"],
      ["krea", "krea_account"],
      ["runway", "runway"],
      ["pika", "pika"]
    ] as const satisfies readonly (readonly [OAuthProvider, string])[])(
      "invalidates all model catalog queries for %s (%s) on connect and disconnect",
      async (oauthProvider, modelProvider) => {
        jest.useFakeTimers();
        let signedIn = false;
        mockRestFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.endsWith("/tokens")) {
            return jsonResponse({ tokens: signedIn ? [{ id: "cred-1" }] : [] });
          }
          if (url.endsWith("/start")) {
            return jsonResponse({ auth_url: "https://example.com/auth" });
          }
          if (url.endsWith("/disconnect")) {
            signedIn = false;
            return jsonResponse({});
          }
          return jsonResponse({});
        });

        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } }
        });
        const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
        const wrapper = ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        );

        const expectAllModelCatalogsInvalidated = () => {
          expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: ["providers"]
          });
          expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: providerCreditsQueryKey
          });
          for (const prefix of PROVIDER_MODEL_QUERY_PREFIXES) {
            expect(invalidateSpy).toHaveBeenCalledWith({
              queryKey: [prefix, modelProvider]
            });
          }
          expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: ["3d-models"]
          });
          expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: ["tts-models"],
            exact: true
          });
          expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: ["media-options", "image", modelProvider]
          });
          expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: ["media-options", "video", modelProvider]
          });
        };

        const { result } = renderHook(() => useOAuthConnection(oauthProvider), {
          wrapper
        });
        await act(async () => {
          await result.current.connect();
        });
        signedIn = true;
        for (let i = 0; i < 5 && result.current.isConnecting; i += 1) {
          await act(async () => {
            jest.advanceTimersByTime(2000);
          });
        }

        expect(result.current.isConnected).toBe(true);
        expectAllModelCatalogsInvalidated();

        invalidateSpy.mockClear();
        await act(async () => {
          await result.current.disconnect();
        });

        expect(invalidateSpy).toHaveBeenCalledWith({
          queryKey: ["oauth-token", oauthProvider]
        });
        expectAllModelCatalogsInvalidated();
      }
    );
  });
});
