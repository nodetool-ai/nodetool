import "@testing-library/jest-dom";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { restFetch } from "../../../lib/rest-fetch";

const mockListServers = jest.fn();
const mockSaveServer = jest.fn();
const mockDeleteServer = jest.fn();
const mockProbeServer = jest.fn();
const mockListConnections = jest.fn();
const mockUpdateConsent = jest.fn();
const mockTestConnection = jest.fn();
const mockDisconnectConnection = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    externalMcp: {
      list: { query: (...args: unknown[]) => mockListServers(...args) },
      save: { mutate: (...args: unknown[]) => mockSaveServer(...args) },
      delete: { mutate: (...args: unknown[]) => mockDeleteServer(...args) },
      probe: { mutate: (...args: unknown[]) => mockProbeServer(...args) },
      listConnections: {
        query: (...args: unknown[]) => mockListConnections(...args)
      },
      updateConnectionConsent: {
        mutate: (...args: unknown[]) => mockUpdateConsent(...args)
      },
      testConnection: {
        mutate: (...args: unknown[]) => mockTestConnection(...args)
      },
      disconnectConnection: {
        mutate: (...args: unknown[]) => mockDisconnectConnection(...args)
      }
    }
  }
}));

jest.mock("../../../lib/rest-fetch");
jest.mock("../../../lib/env", () => ({
  isLocalhost: true,
  isElectron: false
}));
jest.mock("../../../lib/runtimeConfig", () => ({
  isCloudProfile: () => false
}));
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

import {
  ExternalMcpServersSection,
  McpOAuthPresetCards
} from "../ExternalMcpServersSection";

const mockRestFetch = restFetch as jest.MockedFunction<typeof restFetch>;

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <ExternalMcpServersSection />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe("ExternalMcpServersSection OAuth presets and consent controls", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListServers.mockResolvedValue({ servers: [], stdio_enabled: true });
    mockSaveServer.mockResolvedValue([]);
    mockDeleteServer.mockResolvedValue({ deleted: true });
    mockListConnections.mockResolvedValue({ connections: [] });
    mockUpdateConsent.mockResolvedValue({ connection: {} });
    mockTestConnection.mockResolvedValue({
      server_id: "kling_ai",
      ok: true,
      state: "connected",
      tools: [{ name: "generate_video" }],
      error: null
    });
    mockDisconnectConnection.mockResolvedValue({
      success: true,
      removed: true,
      remote_revoked: true
    });
    mockRestFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ auth_url: "https://kling.ai/auth/authorize" })
    } as Response);
  });

  it("renders Phase-0 qualified OAuth preset (Kling AI) with account label, actions, and generation/background switches while hiding unverified presets without saved connections (D3)", async () => {
    const user = userEvent.setup();
    mockListConnections.mockResolvedValue({
      connections: [
        {
          id: "conn-1",
          user_id: "user-1",
          server_id: "kling_ai",
          resource: "https://kling.ai/mcp",
          issuer: "https://kling.ai/auth",
          client_id: "client-1",
          granted_scopes: ["generation.create", "generation.read"],
          token_type: "Bearer",
          expires_at: "2027-01-01T00:00:00Z",
          account_ref: "acct-kling-1",
          account_label: "studio@example.com",
          state: "connected",
          generation_enabled: false,
          background_enabled: false,
          row_version: 1,
          created_at: "2026-12-30T00:00:00Z",
          updated_at: "2026-12-30T00:00:00Z"
        }
      ]
    });

    renderSection();

    const klingCard = await screen.findByRole("article", { name: "Kling AI" });
    expect(
      await within(klingCard).findByText("Connected")
    ).toBeInTheDocument();
    expect(
      within(klingCard).getByText("Account: studio@example.com")
    ).toBeInTheDocument();
    expect(
      within(klingCard).getByRole("button", { name: /test/i })
    ).toBeInTheDocument();
    expect(
      within(klingCard).getByRole("button", { name: /reconnect/i })
    ).toBeInTheDocument();
    expect(
      within(klingCard).getByRole("button", { name: /disconnect/i })
    ).toBeInTheDocument();

    // Background switch stays disabled until "Use for generation" is enabled.
    const backgroundSwitch = within(klingCard).getByRole("switch", {
      name: /allow in background runs/i
    });
    expect(backgroundSwitch).toBeDisabled();

    // Enabling "Use for generation" prompts with the privacy/spend notice first.
    await user.click(
      within(klingCard).getByRole("switch", { name: /use for generation/i })
    );
    const confirmDialog = await screen.findByRole("dialog");
    expect(
      within(confirmDialog).getByText(
        /Prompts and selected media will be sent to Kling AI/i
      )
    ).toBeInTheDocument();
    await user.click(
      within(confirmDialog).getByRole("button", { name: /enable generation/i })
    );
    await waitFor(() =>
      expect(mockUpdateConsent).toHaveBeenCalledWith({
        server_id: "kling_ai",
        generation_enabled: true
      })
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );

    // Clicking Test invokes testConnection and displays returned tools.
    await user.click(within(klingCard).getByRole("button", { name: /test/i }));
    await waitFor(() =>
      expect(mockTestConnection).toHaveBeenCalledWith({ server_id: "kling_ai" })
    );
    expect(
      await within(klingCard).findByText(/generate_video/i)
    ).toBeInTheDocument();

    // Clicking Disconnect invokes disconnectConnection.
    await user.click(
      within(klingCard).getByRole("button", { name: /disconnect/i })
    );
    await waitFor(() =>
      expect(mockDisconnectConnection).toHaveBeenCalledWith({
        server_id: "kling_ai"
      })
    );

    // Unverified presets without saved connections are withheld from Settings (D3).
    expect(
      screen.queryByRole("article", { name: "ElevenLabs" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Higgsfield" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Runway" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Pika" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Krea" })
    ).not.toBeInTheDocument();
  });

  it("blocks saving a custom OAuth HTTP server that also defines a static Authorization header", async () => {
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole("button", { name: /add server/i }));
    const dialog = await screen.findByRole("dialog");

    await user.type(within(dialog).getByLabelText("Name"), "Custom OAuth");
    // Switch transport to HTTP URL
    await user.click(within(dialog).getByLabelText(/connection/i));
    await user.click(await screen.findByRole("option", { name: /http/i }));

    await user.type(
      within(dialog).getByPlaceholderText("https://huggingface.co/mcp"),
      "https://mcp.example.com/mcp"
    );

    // Switch Authentication to OAuth 2.1 sign-in
    await user.click(within(dialog).getByLabelText(/authentication/i));
    await user.click(
      await screen.findByRole("option", { name: /oauth 2\.1 sign-in/i })
    );

    // Adding an Authorization header disables save and shows error message
    await user.type(
      within(dialog).getByLabelText(/headers/i),
      "Authorization=Bearer secret"
    );
    expect(
      within(dialog).getByText(
        /OAuth MCP servers cannot also define a static Authorization header/i
      )
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /^add$/i })
    ).toBeDisabled();
  });

  it("withholds generation and background switches for presets without a verified generation profile (F72/D3/D4)", async () => {
    const connectedFor = (serverId: string) => ({
      id: `conn-${serverId}`,
      user_id: "user-1",
      server_id: serverId,
      resource: `https://${serverId}.example/mcp`,
      issuer: `https://${serverId}.example/auth`,
      client_id: "client-1",
      granted_scopes: ["openid"],
      token_type: "Bearer",
      expires_at: "2027-01-01T00:00:00Z",
      account_ref: `acct-${serverId}`,
      account_label: `${serverId}@example.com`,
      state: "connected" as const,
      generation_enabled: false,
      background_enabled: false,
      row_version: 1,
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z"
    });

    mockListConnections.mockResolvedValue({
      connections: [
        connectedFor("kling_ai"),
        connectedFor("elevenlabs"),
        connectedFor("higgsfield"),
        connectedFor("runway"),
        connectedFor("pika"),
        connectedFor("krea")
      ]
    });

    renderSection();

    const klingCard = await screen.findByRole("article", { name: "Kling AI" });
    expect(
      await within(klingCard).findByRole("switch", {
        name: /use for generation/i
      })
    ).toBeInTheDocument();
    expect(
      within(klingCard).getByRole("switch", {
        name: /allow in background runs/i
      })
    ).toBeInTheDocument();

    for (const name of ["ElevenLabs", "Higgsfield", "Runway", "Pika", "Krea"]) {
      const card = screen.getByRole("article", { name });
      expect(await within(card).findByText("Connected")).toBeInTheDocument();
      // Saved connections for unverified presets stay disconnectable without
      // exposing new sign-in or generation/background switches (D3).
      expect(
        within(card).getByRole("button", { name: /disconnect/i })
      ).toBeInTheDocument();
      expect(
        within(card).queryByRole("button", { name: /sign in|reconnect/i })
      ).not.toBeInTheDocument();
      expect(
        within(card).queryByRole("switch", { name: /use for generation/i })
      ).not.toBeInTheDocument();
      expect(
        within(card).queryByRole("switch", {
          name: /allow in background runs/i
        })
      ).not.toBeInTheDocument();
    }
  });

  it("renders only generation-verified presets when McpOAuthPresetCards uses generationOnly (D3)", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <McpOAuthPresetCards plainLanguage generationOnly />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(
      await screen.findByRole("article", { name: "Kling AI" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "ElevenLabs" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Runway" })
    ).not.toBeInTheDocument();
  });
});
