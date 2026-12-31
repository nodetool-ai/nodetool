import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { asMock, stub } from "../../test-utils/doubles";
import {
  EXTERNAL_MCP_CONNECTIONS_QUERY_KEY,
  useExternalMcpConnections,
  type McpConnectionSafe
} from "../useExternalMcpConnections";
import { restFetch } from "../../lib/rest-fetch";
import { useNotificationStore } from "../../stores/NotificationStore";

const mockListConnections = jest.fn();

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    externalMcp: {
      listConnections: {
        query: (...args: unknown[]) => mockListConnections(...args)
      }
    }
  }
}));
jest.mock("../../lib/rest-fetch");
jest.mock("../../lib/env", () => ({ isElectron: false }));
jest.mock("../../stores/NotificationStore");

const mockRestFetch = restFetch as jest.MockedFunction<typeof restFetch>;
const mockAddNotification = jest.fn();

const jsonResponse = (body: unknown, ok = true): Response =>
  stub<Response>({ ok, json: async () => body });

const fakeAuthWindow = () =>
  stub<Window>({
    opener: {},
    document: { title: "" },
    location: { replace: jest.fn() },
    close: jest.fn()
  });

const makeConnection = (rowVersion: number): McpConnectionSafe => ({
  id: "conn-1",
  user_id: "user-1",
  server_id: "kling_ai",
  resource: "https://kling.ai/mcp",
  issuer: "https://kling.ai/auth",
  client_id: "client-1",
  granted_scopes: ["generation.create"],
  token_type: "Bearer",
  expires_at: "2027-01-01T00:00:00Z",
  account_ref: "acct-1",
  account_label: "studio@example.com",
  state: "connected",
  generation_enabled: true,
  background_enabled: false,
  row_version: rowVersion,
  created_at: "2026-12-30T00:00:00Z",
  updated_at: "2026-12-30T00:00:00Z"
});

const createWrapper = (queryClient?: QueryClient) => {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } }
    });
  return {
    queryClient: client,
    Wrapper: function Wrapper({ children }: { children: React.ReactNode }) {
      return (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
    }
  };
};

describe("useExternalMcpConnections state-correlated sign-in (F76)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(window, "open").mockReturnValue(fakeAuthWindow());
    asMock(useNotificationStore).mockImplementation(
      <T,>(
        selector: (state: { addNotification: typeof mockAddNotification }) => T
      ) => selector({ addNotification: mockAddNotification })
    );
    mockListConnections.mockResolvedValue({ connections: [] });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("ignores routine row_version bumps and completes only when GET /api/oauth/mcp/status?state= returns completed", async () => {
    jest.useFakeTimers();
    let statusBody: Record<string, unknown> = { status: "pending" };
    mockListConnections.mockResolvedValue({
      connections: [makeConnection(1)]
    });
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/oauth/mcp/start") {
        return jsonResponse({
          auth_url: "https://kling.ai/oauth/authorize?state=mcp-state-1",
          state: "mcp-state-1",
          manual: false
        });
      }
      if (url === "/api/oauth/mcp/status?state=mcp-state-1") {
        return jsonResponse(statusBody);
      }
      return jsonResponse({});
    });

    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useExternalMcpConnections(), {
      wrapper: Wrapper
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });

    await act(async () => {
      await result.current.startConnect({
        serverId: "kling_ai",
        name: "Kling AI",
        providerId: "kling_mcp"
      });
      await jest.advanceTimersByTimeAsync(100);
    });

    expect(result.current.connectingServerId).toBe("kling_ai");

    // Simulate a routine background token refresh bumping row_version to 2.
    act(() => {
      queryClient.setQueryData(EXTERNAL_MCP_CONNECTIONS_QUERY_KEY, {
        connections: [makeConnection(2)]
      });
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000);
    });

    // Must NOT report completion while the attempt state is still pending.
    expect(result.current.connectingServerId).toBe("kling_ai");
    expect(mockAddNotification).not.toHaveBeenCalled();

    // Once the server reports completed for this exact state, finish cleanly.
    statusBody = {
      status: "completed",
      server_id: "kling_ai",
      account_label: "new@example.com"
    };
    for (let i = 0; i < 4 && result.current.connectingServerId !== null; i += 1) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2000);
      });
    }

    expect(result.current.connectingServerId).toBeNull();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        content: "Connected to new@example.com"
      })
    );
  });

  it("stops polling and reports an error when status returns failed", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/oauth/mcp/start") {
        return jsonResponse({
          auth_url: "https://kling.ai/oauth/authorize?state=mcp-fail",
          state: "mcp-fail",
          manual: false
        });
      }
      if (url === "/api/oauth/mcp/status?state=mcp-fail") {
        return jsonResponse({
          status: "failed",
          error: "Access denied by user."
        });
      }
      return jsonResponse({});
    });

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useExternalMcpConnections(), {
      wrapper: Wrapper
    });

    await act(async () => {
      await result.current.startConnect({
        serverId: "kling_ai",
        name: "Kling AI",
        providerId: "kling_mcp"
      });
    });

    await waitFor(() => expect(result.current.connectingServerId).toBeNull());
    expect(result.current.error).toBe("Access denied by user.");
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        content: "Access denied by user."
      })
    );
  });

  it("stops polling with an expired error when status returns unknown", async () => {
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/oauth/mcp/start") {
        return jsonResponse({
          auth_url: "https://kling.ai/oauth/authorize?state=mcp-unknown",
          state: "mcp-unknown",
          manual: false
        });
      }
      if (url === "/api/oauth/mcp/status?state=mcp-unknown") {
        return jsonResponse({ status: "unknown" });
      }
      return jsonResponse({});
    });

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useExternalMcpConnections(), {
      wrapper: Wrapper
    });

    await act(async () => {
      await result.current.startConnect({
        serverId: "kling_ai",
        name: "Kling AI"
      });
    });

    await waitFor(() => expect(result.current.connectingServerId).toBeNull());
    expect(result.current.error).toBe(
      "Sign-in expired. Please start again."
    );
  });

  it("times out after 5 minutes when no completion arrives and supports manual cancellation", async () => {
    jest.useFakeTimers();
    const authWindow = fakeAuthWindow();
    (window.open as jest.MockedFunction<typeof window.open>).mockReturnValue(
      authWindow
    );
    mockRestFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/oauth/mcp/start") {
        return jsonResponse({
          auth_url: "https://kling.ai/oauth/authorize?state=mcp-slow",
          state: "mcp-slow",
          manual: false
        });
      }
      if (url === "/api/oauth/mcp/status?state=mcp-slow") {
        return jsonResponse({ status: "pending" });
      }
      return jsonResponse({});
    });

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useExternalMcpConnections(), {
      wrapper: Wrapper
    });

    await act(async () => {
      await result.current.startConnect({
        serverId: "kling_ai",
        name: "Kling AI"
      });
    });
    expect(result.current.connectingServerId).toBe("kling_ai");

    await act(async () => {
      jest.advanceTimersByTime(5 * 60 * 1000);
    });

    expect(result.current.connectingServerId).toBeNull();
    expect(authWindow.close).toHaveBeenCalled();
    expect(result.current.error).toBe("Sign-in timed out. Please try again.");
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        content: "Sign-in timed out. Please try again."
      })
    );
  });
});
