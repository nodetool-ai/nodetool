import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";

import {
  useOAuthConnection,
  type OAuthProvider
} from "../../../hooks/useOAuthConnection";
import { getProviderMeta, isProviderAvailable } from "../providerCatalog";
import {
  ONBOARDING_PROVIDERS,
  directoryProviders,
  isOnboardingProviderAvailable
} from "../../provider_onboarding/providerOnboardingCatalog";

// Hosted deployment: neither the browser nor the server is local.
jest.mock("../../../lib/env", () => ({
  isLocalhost: false,
  isElectron: false
}));
let mockCloudProfile = false;
jest.mock("../../../lib/runtimeConfig", () => ({
  ...jest.requireActual("../../../lib/runtimeConfig"),
  isCloudProfile: () => mockCloudProfile
}));
jest.mock("../../../hooks/useOAuthConnection");
jest.mock("../../../hooks/useProviders", () => ({
  useProviders: () => ({
    providers: [],
    isLoading: true,
    isFetching: true,
    error: null
  })
}));
jest.mock("../GoogleWorkspaceCard", () => () => null);
jest.mock("../DefaultModelsMenu", () => () => (
  <div data-testid="default-models-menu-stub">Default models form</div>
));
jest.mock("../RemoteSettingsMenu", () => () => null);
// The custom-provider section lists the user's endpoints over tRPC; this suite
// has no server, and an empty catalog is the state it renders here.
jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    customProviders: {
      list: { query: jest.fn().mockResolvedValue([]) },
      save: { mutate: jest.fn() },
      delete: { mutate: jest.fn() },
      test: { mutate: jest.fn() }
    }
  }
}));
// The server lists every known key; unconfigured ones are placeholders.
const mockSecrets = [
  { key: "DATA_FOR_SEO_LOGIN", is_configured: false },
  { key: "DATA_FOR_SEO_PASSWORD", is_configured: false },
  { key: "HIGGSFIELD_API_KEY_ID", is_configured: false },
  { key: "HIGGSFIELD_API_KEY_SECRET", is_configured: false },
  { key: "OPENROUTER_API_KEY", is_configured: false }
];
const mockUpdateSecret = jest.fn();
const mockValidateSecret = jest.fn();
const mockDeleteSecret = jest.fn();
jest.mock("../../../stores/SecretsStore", () => ({
  ...jest.requireActual("../../../stores/SecretsStore"),
  __esModule: true,
  default: <T,>(
    selector: (state: {
      secrets: unknown[];
      updateSecret: jest.Mock;
      validateSecret: jest.Mock;
      deleteSecret: jest.Mock;
    }) => T
  ) =>
    selector({
      secrets: mockSecrets,
      updateSecret: mockUpdateSecret,
      validateSecret: mockValidateSecret,
      deleteSecret: mockDeleteSecret
    })
}));
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

// Imported after the mocks so the module picks up the hosted-env values.
import { APIKeysTabContent } from "../APIKeysTab";

describe("APIKeysTabContent on a hosted deployment", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = false;
    mockUpdateSecret.mockResolvedValue(undefined);
    mockValidateSecret.mockResolvedValue({
      status: "valid",
      valid: true,
      message: "OpenRouter accepted the key."
    });
    (useOAuthConnection as jest.MockedFunction<typeof useOAuthConnection>)
      .mockReturnValue({
        label: "",
        isConnected: false,
        isConnecting: false,
        canDisconnect: false,
        connect: jest.fn(),
        disconnect: jest.fn(),
        manualPrompt: null,
        callbackUrl: null,
        isSubmittingManual: false,
        submitManualCode: jest.fn(),
        cancelManual: jest.fn(),
        error: null
      });
  });

  it("lists one OpenAI card with the ChatGPT sign-in and hides local-only Claude Code", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(
      screen.queryByRole("button", { name: /sign in with claude/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Codex")).not.toBeInTheDocument();
    expect(screen.queryByText("Antigravity")).not.toBeInTheDocument();
    expect(screen.queryByText("GitHub Copilot")).not.toBeInTheDocument();
    expect(screen.queryByText("Dreamina")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /install antigravity/i })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
    expect(screen.getAllByText("OpenAI")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: /sign in with chatgpt/i })
    ).toBeInTheDocument();
    expect(screen.queryByText("Claude Code")).not.toBeInTheDocument();
  });

  it("does not mark placeholder secrets as connected", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
  });

  // A placeholder row and the catalog entry for the same provider both landed
  // in its section, so every unconnected provider with a placeholder showed
  // twice (and React warned about duplicate keys).
  it("lists an unconnected provider once", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(screen.getAllByText("OpenRouter")).toHaveLength(1);
  });

  it("validates a pasted single-field API key before saving and blocks rejected keys unless confirmed", async () => {
    const user = userEvent.setup();
    mockValidateSecret.mockResolvedValue({
      status: "invalid",
      valid: false,
      message: "OpenRouter rejected the key (401)."
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    const openRouterCard = screen.getByRole("article", { name: "OpenRouter" });
    await user.click(
      within(openRouterCard).getByRole("button", { name: "Connect" })
    );

    const dialog = screen.getByRole("dialog");
    const input = within(dialog).getByLabelText("API key");
    await user.click(input);
    await user.paste("  k-or-v1-missing-leading-s  ");
    await user.click(
      within(dialog).getByRole("button", { name: "Connect" })
    );

    await waitFor(() =>
      expect(mockValidateSecret).toHaveBeenCalledWith(
        "OPENROUTER_API_KEY",
        "k-or-v1-missing-leading-s"
      )
    );
    expect(mockUpdateSecret).not.toHaveBeenCalled();
    expect(
      within(dialog).getByText(/rejected the key/i)
    ).toBeInTheDocument();

    // Clicking "Save anyway" persists the trimmed key if the user insists.
    await user.click(
      within(dialog).getByRole("button", { name: /save anyway/i })
    );
    await waitFor(() =>
      expect(mockUpdateSecret).toHaveBeenCalledWith(
        "OPENROUTER_API_KEY",
        "k-or-v1-missing-leading-s"
      )
    );
  });

  it("renders settings-heading anchors in priority order and auto-expands default-models on anchor request", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const { container, rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    const headingIds = Array.from(
      container.querySelectorAll<HTMLElement>(".settings-heading[id]")
    ).map((el) => el.id);
    expect(headingIds).toEqual([
      "default-models",
      "on-this-computer",
      "provider-catalog",
      "custom-providers"
    ]);

    const defaultModelsButton = screen.getByRole("button", {
      name: /choose default models/i
    });
    expect(defaultModelsButton).toHaveAttribute("aria-expanded", "false");

    rerender(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent activeAnchor="default-models" />
        </ThemeProvider>
      </QueryClientProvider>
    );
    expect(defaultModelsButton).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("default-models-menu-stub")).toBeInTheDocument();
  });

  it("does not show No providers found when searching default models or custom endpoints", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent searchTerm="default models" />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(screen.queryByText("No providers found")).not.toBeInTheDocument();
    expect(document.getElementById("default-models")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent searchTerm="custom" />
        </ThemeProvider>
      </QueryClientProvider>
    );
    expect(screen.queryByText("No providers found")).not.toBeInTheDocument();
    expect(document.getElementById("custom-providers")).toBeInTheDocument();
  });

  it("exposes Test connection and Remove key inside the Manage dialog for configured providers", async () => {
    const user = userEvent.setup();
    const openRouterSecret = mockSecrets.find(
      (s) => s.key === "OPENROUTER_API_KEY"
    );
    if (openRouterSecret) {
      openRouterSecret.is_configured = true;
    }
    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } }
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ThemeProvider theme={mockTheme}>
            <APIKeysTabContent />
          </ThemeProvider>
        </QueryClientProvider>
      );

      const openRouterCard = screen.getByRole("article", {
        name: "OpenRouter"
      });
      expect(
        within(openRouterCard).queryByRole("button", { name: /^test$/i })
      ).not.toBeInTheDocument();
      await user.click(
        within(openRouterCard).getByRole("button", { name: /^manage$/i })
      );

      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: /test connection/i })
      );
      await waitFor(() =>
        expect(mockValidateSecret).toHaveBeenCalledWith("OPENROUTER_API_KEY")
      );
      expect(
        within(dialog).getByText("OpenRouter accepted the key.")
      ).toBeInTheDocument();

      await user.click(
        within(dialog).getByRole("button", { name: /remove key/i })
      );
      const confirmDialog = await screen.findByRole("dialog");
      await user.click(
        within(confirmDialog).getByRole("button", { name: /^delete$/i })
      );
      await waitFor(() =>
        expect(mockDeleteSecret).toHaveBeenCalledWith("OPENROUTER_API_KEY")
      );
    } finally {
      if (openRouterSecret) {
        openRouterSecret.is_configured = false;
      }
    }
  });

  it("hides cloud-excluded OAuth providers (Runway, Pika) from Settings and onboarding under the cloud profile", () => {
    mockCloudProfile = true;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(
      screen.queryByRole("article", { name: "Runway" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "Pika" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /sign in with runway/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /sign in with pika/i })
    ).not.toBeInTheDocument();
    // Cloud-eligible OAuth providers stay available.
    expect(screen.getByRole("article", { name: "Krea" })).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "Higgsfield" })
    ).toBeInTheDocument();

    expect(isProviderAvailable(getProviderMeta("RUNWAY_ACCESS_TOKEN")!)).toBe(
      false
    );
    expect(isProviderAvailable(getProviderMeta("PIKA_ACCESS_TOKEN")!)).toBe(
      false
    );
    expect(isProviderAvailable(getProviderMeta("KREA_API_KEY")!)).toBe(true);

    const directoryIds = directoryProviders().map((provider) => provider.id);
    expect(directoryIds).not.toContain("runway");
    expect(directoryIds).not.toContain("pika");
    expect(directoryIds).toContain("krea");

    const claude = ONBOARDING_PROVIDERS.find((p) => p.id === "claude")!;
    expect(isOnboardingProviderAvailable(claude)).toBe(false);
  });

  it("still renders a disconnect card on the cloud profile when a cloud-excluded OAuth provider has an existing token", async () => {
    mockCloudProfile = true;
    const disconnectRunway = jest.fn();
    (useOAuthConnection as jest.MockedFunction<typeof useOAuthConnection>)
      .mockImplementation((provider: OAuthProvider | null) => ({
        label: provider ?? "",
        isConnected: provider === "runway",
        isConnecting: false,
        canDisconnect: provider === "runway",
        connect: jest.fn(),
        disconnect: provider === "runway" ? disconnectRunway : jest.fn(),
        manualPrompt: null,
        callbackUrl: null,
        isSubmittingManual: false,
        submitManualCode: jest.fn(),
        cancelManual: jest.fn(),
        error: null
      }));

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent />
        </ThemeProvider>
      </QueryClientProvider>
    );

    const runwayCard = screen.getByRole("article", { name: "Runway" });
    expect(within(runwayCard).getByText("Unavailable")).toBeInTheDocument();
    expect(
      within(runwayCard).queryByRole("button", { name: /sign in with runway/i })
    ).not.toBeInTheDocument();
    await userEvent.click(
      within(runwayCard).getByRole("button", { name: /disconnect/i })
    );
    expect(disconnectRunway).toHaveBeenCalledTimes(1);

    // Pika has no stored token and remains hidden.
    expect(
      screen.queryByRole("article", { name: "Pika" })
    ).not.toBeInTheDocument();
  });

  it("matches exact search 'Runway' on the cloud profile without 'No providers found' when connected, and shows 'No providers found' when disconnected", () => {
    mockCloudProfile = true;
    let runwayConnected = true;
    (useOAuthConnection as jest.MockedFunction<typeof useOAuthConnection>)
      .mockImplementation((provider: OAuthProvider | null) => ({
        label: provider ?? "",
        isConnected: provider === "runway" && runwayConnected,
        isConnecting: false,
        canDisconnect: provider === "runway",
        connect: jest.fn(),
        disconnect: jest.fn(),
        manualPrompt: null,
        callbackUrl: null,
        isSubmittingManual: false,
        submitManualCode: jest.fn(),
        cancelManual: jest.fn(),
        error: null
      }));

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent searchTerm="Runway" />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(screen.getByRole("article", { name: "Runway" })).toBeInTheDocument();
    expect(screen.queryByText("No providers found")).not.toBeInTheDocument();

    unmount();
    runwayConnected = false;
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme={mockTheme}>
          <APIKeysTabContent searchTerm="Runway" />
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(
      screen.queryByRole("article", { name: "Runway" })
    ).not.toBeInTheDocument();
    expect(screen.getByText("No providers found")).toBeInTheDocument();
  });
});
