import { stub } from "../../../test-utils/doubles";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import { ProviderCard } from "../APIKeysTab";
import { getProviderMeta, type ProviderMeta } from "../providerCatalog";
import type { SecretResponse } from "../../../stores/ApiTypes";
import {
  useOAuthConnection,
  type OAuthConnection
} from "../../../hooks/useOAuthConnection";

import { useProviders } from "../../../hooks/useProviders";

let mockCloudProfile = false;
jest.mock("../../../lib/runtimeConfig", () => ({
  ...jest.requireActual("../../../lib/runtimeConfig"),
  isCloudProfile: () => mockCloudProfile
}));
jest.mock("../../../hooks/useOAuthConnection");
jest.mock("../../../hooks/useProviders");
// The credit line has its own suite (ProviderCardCredit.test.tsx).
const mockUseProviderCredit = jest.fn<
  {
    credit: {
      state: "available" | "low" | "exhausted";
      source: "balance_endpoint" | "call_failure";
      remaining?: number;
      limit?: number;
      unit?: string;
      currency?: string;
      summary: string;
      checkedAt: number;
    } | null;
    refresh: jest.Mock;
  },
  [string | undefined]
>(() => ({ credit: null, refresh: jest.fn() }));
jest.mock("../../../serverState/useProviderCredits", () => ({
  useProviderCredit: (providerId: string | undefined) =>
    mockUseProviderCredit(providerId)
}));

const mockUseOAuthConnection = useOAuthConnection as jest.MockedFunction<
  typeof useOAuthConnection
>;

const mockUseProviders = useProviders as jest.MockedFunction<typeof useProviders>;

const registryWith = (...ids: string[]) => ({
  providers: ids.map((provider) => ({
    provider,
    capabilities: ["generate_message"]
  })),
  isLoading: false,
  isFetching: false,
  error: null
});

const oauthState = (overrides: Partial<OAuthConnection>): OAuthConnection => ({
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
  error: null,
  ...overrides
});

const secret = (isConfigured: boolean): SecretResponse =>
  stub<SecretResponse>({
    key: "OPENAI_API_KEY",
    is_configured: isConfigured,
    description: "",
    user_id: null,
    created_at: null,
    updated_at: null
  });

const oauthMeta = {
  key: "OPENAI_API_KEY",
  providerId: "openai" as const,
  name: "OpenAI",
  description: "GPT models.",
  section: "popular" as const,
  docsUrl: "https://platform.openai.com/docs",
  oauth: "openai" as const
};

const plainMeta = {
  key: "GROQ_API_KEY",
  name: "Groq",
  description: "Fast inference.",
  section: "language" as const,
  docsUrl: "https://console.groq.com/docs"
};

const renderCard = (meta: ProviderMeta, isConfigured = false) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ProviderCard
        secret={secret(isConfigured)}
        meta={meta}
        onConnect={jest.fn()}
        onManage={jest.fn()}
        onDelete={jest.fn()}
      />
    </ThemeProvider>
  );

describe("ProviderCard OAuth variant", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = false;
    mockUseProviderCredit.mockReturnValue({ credit: null, refresh: jest.fn() });
    mockUseOAuthConnection.mockReturnValue(oauthState({}));
    mockUseProviders.mockReturnValue(registryWith("openai", "groq"));
  });

  it("shows a sign-in action for an OAuth provider that is not connected", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", canDisconnect: true })
    );

    renderCard(oauthMeta);

    expect(
      screen.getByRole("button", { name: /sign in with openai/i })
    ).toBeInTheDocument();
    expect(screen.queryByText(/connected via oauth/i)).not.toBeInTheDocument();
  });

  it("shows the OAuth pill and a disconnect action when connected", async () => {
    const disconnect = jest.fn();
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "OpenAI",
        isConnected: true,
        canDisconnect: true,
        disconnect
      })
    );

    renderCard(oauthMeta);

    expect(screen.getByText(/connected with sign-in/i)).toBeInTheDocument();
    const disconnectButton = screen.getByRole("button", {
      name: /disconnect/i
    });
    await userEvent.click(disconnectButton);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("hides disconnect for a connected provider that does not support it", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "HuggingFace", isConnected: true, canDisconnect: false })
    );

    renderCard(oauthMeta);

    expect(screen.getByText(/connected with sign-in/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /disconnect/i })
    ).not.toBeInTheDocument();
  });

  it("renders no OAuth affordances for a non-OAuth provider", () => {
    renderCard(plainMeta);

    expect(
      screen.queryByRole("button", { name: /sign in with/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/connected via oauth/i)).not.toBeInTheDocument();
  });

  it("offers cancellation while an OAuth flow is in progress", async () => {
    const cancelManual = jest.fn();
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", isConnecting: true, cancelManual, callbackUrl: "http://localhost:1455/auth/callback" })
    );

    renderCard(oauthMeta);

    const button = screen.getByRole("button", { name: /connecting/i });
    expect(button).toBeDisabled();
    expect(screen.getByText("http://localhost:1455/auth/callback")).toBeInTheDocument();
    expect(screen.getByText(/Don’t share the URL/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Copy callback URL" }));
    expect(await navigator.clipboard.readText()).toBe("http://localhost:1455/auth/callback");
    await user.click(screen.getByRole("button", { name: /cancel/i }));
    expect(cancelManual).toHaveBeenCalledTimes(1);
    // The normal sign-in affordance is replaced while connecting.
    expect(
      screen.queryByRole("button", { name: /sign in with openai/i })
    ).not.toBeInTheDocument();
  });
});

describe("ProviderCard registry availability", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = false;
    mockUseProviderCredit.mockReturnValue({ credit: null, refresh: jest.fn() });
    mockUseOAuthConnection.mockReturnValue(oauthState({}));
    mockUseProviders.mockReturnValue(registryWith("openai", "groq"));
  });

  it("says Unavailable when the server does not offer the connected provider", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", isConnected: true })
    );
    mockUseProviders.mockReturnValue(registryWith("groq"));

    renderCard({ ...oauthMeta, oauthOnly: true });

    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText(/this provider is not currently available on this server/i)).toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
  });

  it("says Connected when the server offers the provider", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", isConnected: true })
    );

    renderCard({ ...oauthMeta, oauthOnly: true });

    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
  });

  it("holds the connected state while the provider query is still loading", () => {
    mockUseProviders.mockReturnValue({
      providers: [],
      isLoading: true,
      isFetching: true,
      error: null
    });

    renderCard(plainMeta, true);

    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  // Saving a key refetches the provider list. The stale list lacks the new
  // provider, and the card said "this server does not offer" it until the
  // refetch landed.
  it("holds the connected state while a saved key refetches the providers", () => {
    mockUseProviders.mockReturnValue({
      ...registryWith("groq"),
      isFetching: true
    });

    renderCard(
      { ...plainMeta, key: "OPENAI_API_KEY", name: "OpenAI", providerId: "openai" },
      true
    );

    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
  });

  it("counts an OAuth sign-in as connected on a card that also takes a key", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", isConnected: true, canDisconnect: true })
    );
    mockUseProviders.mockReturnValue(registryWith("codex", "groq"));

    // Signing in to OpenAI credentials `codex`, not `openai` — the card used
    // to read the key alone and call this "Not connected".
    renderCard({ ...oauthMeta, oauthProviderId: "codex" });

    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText("Not connected")).not.toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    // No key is stored, so the key actions stay out of the way.
    expect(
      screen.getByRole("button", { name: /^connect$/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /manage/i })
    ).not.toBeInTheDocument();
  });

  it("says Unavailable when the server lacks the provider the sign-in credentials", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", isConnected: true })
    );
    mockUseProviders.mockReturnValue(registryWith("openai", "groq"));

    renderCard({ ...oauthMeta, oauthProviderId: "codex" });

    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText(/signed in to OpenAI, but this provider/i)).toBeInTheDocument();
  });

  it("stays available when either credential reaches an offered provider", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", isConnected: true })
    );
    mockUseProviders.mockReturnValue(registryWith("openai"));

    renderCard({ ...oauthMeta, oauthProviderId: "codex" }, true);

    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
  });

  it("stays quiet for a card with no registry provider behind it", () => {
    mockUseProviders.mockReturnValue(registryWith("openai"));

    renderCard({ ...plainMeta, providerId: undefined }, true);

    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  it("renders a single Manage action per connected row instead of separate Test and Delete buttons", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", canDisconnect: true })
    );

    renderCard(oauthMeta, true);

    const manageButton = screen.getByRole("button", { name: /^manage$/i });
    expect(manageButton).toHaveClass("MuiButton-outlined");
    expect(
      screen.queryByRole("button", { name: /^test$/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /delete openai api key/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sign in with openai/i })
    ).toBeInTheDocument();
  });

  it("distinguishes API key connection from Codex OAuth sign-in and omits inline updated dates", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "OpenAI", canDisconnect: true })
    );

    render(
      <ThemeProvider theme={mockTheme}>
        <ProviderCard
          secret={stub<SecretResponse>({
            key: "OPENAI_API_KEY",
            is_configured: true,
            description: "",
            user_id: null,
            created_at: null,
            updated_at: "2026-12-14T12:00:00Z"
          })}
          meta={{ ...oauthMeta, oauthProviderId: "codex" }}
          onConnect={jest.fn()}
          onManage={jest.fn()}
          onDelete={jest.fn()}
        />
      </ThemeProvider>
    );

    expect(screen.getByText("API key connected")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sign in with chatgpt/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^manage$/i })).toBeInTheDocument();
    expect(screen.queryByText(/^Updated /i)).not.toBeInTheDocument();
  });
});

describe("ProviderCard Higgsfield preview-only OAuth state", () => {
  const higgsfieldMeta = getProviderMeta("HIGGSFIELD_API_KEY_ID")!;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = false;
    mockUseOAuthConnection.mockReturnValue(oauthState({}));
    mockUseProviders.mockReturnValue(registryWith("higgsfield"));
  });

  it("shows MCP-only status and keeps the API-key requirement visible when connected via OAuth only", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Higgsfield",
        isConnected: true,
        canDisconnect: true
      })
    );

    renderCard(higgsfieldMeta, false);

    expect(screen.getByText("MCP sign-in connected")).toBeInTheDocument();
    expect(screen.queryByText(/^Connected$/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    expect(
      screen.getByText(/Direct Higgsfield API models still require pasting an API key/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /disconnect/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^connect$/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^manage$/i })
    ).not.toBeInTheDocument();
  });

  it("shows full Connected status and hides the API-key warning once both OAuth and API key are present", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Higgsfield",
        isConnected: true,
        canDisconnect: true
      })
    );

    renderCard(higgsfieldMeta, true);

    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("MCP sign-in connected")).toBeInTheDocument();
    expect(
      screen.queryByText(/Direct Higgsfield API models still require pasting an API key/i)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /disconnect/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^manage$/i })
    ).toBeInTheDocument();
  });
});

describe("ProviderCard cloud-profile exclusion", () => {
  const runwayMeta = getProviderMeta("RUNWAY_ACCESS_TOKEN")!;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = true;
    mockUseProviders.mockReturnValue(registryWith("openai"));
  });

  it("hides the sign-in button for a cloud-excluded OAuth provider when disconnected", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "Runway", isConnected: false, canDisconnect: true })
    );

    renderCard(runwayMeta, false);

    expect(
      screen.queryByRole("button", { name: /sign in with runway/i })
    ).not.toBeInTheDocument();
  });

  it("still lets the user disconnect a cloud-excluded OAuth provider with an existing token", async () => {
    const disconnect = jest.fn();
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Runway",
        isConnected: true,
        canDisconnect: true,
        disconnect
      })
    );

    renderCard(runwayMeta, false);

    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    const disconnectButton = screen.getByRole("button", { name: /disconnect/i });
    await userEvent.click(disconnectButton);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: /sign in with runway/i })
    ).not.toBeInTheDocument();
  });
});

describe("ProviderCard OAuth billing credit status", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = false;
    mockUseProviderCredit.mockReturnValue({ credit: null, refresh: jest.fn() });
    mockUseProviders.mockReturnValue(
      registryWith("pika", "runway", "krea", "krea_account", "higgsfield")
    );
  });

  it.each([
    ["PIKA_ACCESS_TOKEN", "pika", "Pika"],
    ["RUNWAY_ACCESS_TOKEN", "runway", "Runway"],
    ["KREA_API_KEY", "krea_account", "Krea"]
  ] as const)(
    "enables and displays provider credit status for OAuth-only %s connections",
    (metaKey, expectedProviderId, label) => {
      mockUseOAuthConnection.mockReturnValue(
        oauthState({ label, isConnected: true, canDisconnect: true })
      );
      mockUseProviderCredit.mockReturnValue({
        credit: {
          state: "exhausted",
          source: "call_failure",
          summary: "",
          checkedAt: 0
        },
        refresh: jest.fn()
      });

      renderCard(getProviderMeta(metaKey)!, false);

      expect(mockUseProviderCredit).toHaveBeenCalledWith(expectedProviderId);
      expect(
        screen.getByText(new RegExp(`${label} refused a call for lack of credit`, "i"))
      ).toBeInTheDocument();
    }
  );

  it("keeps provider credits disabled for inspection-only Higgsfield OAuth without an API key", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({ label: "Higgsfield", isConnected: true, canDisconnect: true })
    );
    mockUseProviderCredit.mockImplementation((providerId) => ({
      credit: providerId
        ? {
            state: "exhausted",
            source: "call_failure",
            summary: "",
            checkedAt: 0
          }
        : null,
      refresh: jest.fn()
    }));

    const { rerender } = renderCard(getProviderMeta("HIGGSFIELD_API_KEY_ID")!, false);

    expect(mockUseProviderCredit).toHaveBeenCalledWith(undefined);
    expect(
      screen.queryByText(/refused a call for lack of credit/i)
    ).not.toBeInTheDocument();

    mockUseProviderCredit.mockClear();
    rerender(
      <ThemeProvider theme={mockTheme}>
        <ProviderCard
          secret={secret(true)}
          meta={getProviderMeta("HIGGSFIELD_API_KEY_ID")!}
          onConnect={jest.fn()}
          onManage={jest.fn()}
          onDelete={jest.fn()}
        />
      </ThemeProvider>
    );

    expect(mockUseProviderCredit).toHaveBeenCalledWith("higgsfield");
    expect(
      screen.getByText(/Higgsfield refused a call for lack of credit/i)
    ).toBeInTheDocument();
  });
});

describe("ProviderCard OAuth reauthentication required state", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile = false;
    mockUseProviderCredit.mockReturnValue({ credit: null, refresh: jest.fn() });
    mockUseProviders.mockReturnValue(registryWith("pika", "krea", "runway"));
  });

  it("shows Reconnect required with both Sign in again and Disconnect actions when an OAuth-only token needs reauth", async () => {
    const connect = jest.fn();
    const disconnect = jest.fn();
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Pika",
        isConnected: false,
        needsReauth: true,
        canDisconnect: true,
        connect,
        disconnect
      })
    );

    renderCard(getProviderMeta("PIKA_ACCESS_TOKEN")!, false);

    expect(screen.getByText("Reconnect required")).toBeInTheDocument();
    expect(screen.queryByText(/^Connected$/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/Your Pika session expired\. Sign in again or disconnect this account\./i)
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /sign in again/i })
    );
    expect(connect).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("does not present Krea as healthy Connected when OAuth requires reauth even if an API key is stored", () => {
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Krea",
        isConnected: false,
        needsReauth: true,
        canDisconnect: true
      })
    );

    renderCard(getProviderMeta("KREA_API_KEY")!, true);

    expect(screen.getByText("Reconnect required")).toBeInTheDocument();
    expect(screen.queryByText(/^Connected$/i)).not.toBeInTheDocument();
    expect(screen.queryByText("API key connected")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sign in again/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /disconnect/i })
    ).toBeInTheDocument();
    // Separate Krea API-key billing remains distinct from the expired Krea account OAuth sign-in.
    expect(mockUseProviderCredit).toHaveBeenCalledWith("krea");
  });

  it("shows Unavailable and Disconnect only for a cloud-excluded OAuth token that needs reauth", () => {
    mockCloudProfile = true;
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Runway",
        isConnected: false,
        needsReauth: true,
        canDisconnect: true
      })
    );

    renderCard(getProviderMeta("RUNWAY_ACCESS_TOKEN")!, false);

    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /sign in/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /disconnect/i })
    ).toBeInTheDocument();
  });

  it("prioritizes Reconnect required over Unavailable when Krea has a stored API key and expired OAuth omits Krea from server providers", () => {
    mockCloudProfile = false;
    mockUseProviders.mockReturnValue(registryWith("pika", "runway"));
    mockUseOAuthConnection.mockReturnValue(
      oauthState({
        label: "Krea",
        isConnected: false,
        needsReauth: true,
        canDisconnect: true
      })
    );

    renderCard(getProviderMeta("KREA_API_KEY")!, true);

    expect(screen.getByText("Reconnect required")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Your Krea session expired\. Sign in again or disconnect this account\./i
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/not currently available on this server/i)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sign in again/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /disconnect/i })
    ).toBeInTheDocument();
  });
});
