import "@testing-library/jest-dom";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";
import ModelMenuDialogBase from "../shared/ModelMenuDialogBase";
import { useImageModelMenuStore } from "../../../stores/ModelMenuStore";
import useModelPreferencesStore from "../../../stores/ModelPreferencesStore";
import { useProviders } from "../../../hooks/useProviders";
import { useExternalMcpConnections } from "../../../hooks/useExternalMcpConnections";
import { useOAuthConnection } from "../../../hooks/useOAuthConnection";
import type { ImageModel } from "../../../stores/ApiTypes";
import { stubElementSize } from "../../../test-utils/elementSize";

jest.mock("../../../hooks/useProviders");
jest.mock("../../../hooks/useExternalMcpConnections", () => ({
  useExternalMcpConnections: jest.fn()
}));
jest.mock("../../../hooks/useOAuthConnection", () => ({
  useOAuthConnection: jest.fn()
}));
jest.mock("../../../hooks/useModelAvailability", () => {
  const available = () => ({
    available: true,
    providerEnabled: true,
    hasKey: true
  });
  return { useModelAvailability: () => available };
});
jest.mock("../../../lib/runtimeConfig", () => ({
  isCloudProfile: () => false
}));

const mockStartConnect = jest.fn();
const mockKreaConnect = jest.fn();
const mockRunwayConnect = jest.fn();
const mockPikaConnect = jest.fn();

const falModel: ImageModel = {
  type: "image_model",
  id: "fal-ai/flux",
  name: "Flux",
  provider: "fal_ai",
  execution: { state: "ready", kind: "api", label: "API" }
} as unknown as ImageModel;

stubElementSize();

const makeOAuthResult = (
  overrides: Partial<ReturnType<typeof useOAuthConnection>> = {}
): ReturnType<typeof useOAuthConnection> => ({
  label: "Krea",
  isConnected: false,
  needsReauth: false,
  isConnecting: false,
  canDisconnect: true,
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

const renderPicker = (
  overrides: {
    modelType?: string;
    selectedModel?: { id: string; provider?: string };
    providers?: string[];
  } = {}
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThemeProvider theme={mockTheme}>
          <ModelMenuDialogBase<ImageModel>
            open
            onClose={jest.fn()}
            onModelChange={jest.fn()}
            modelData={{
              models: [falModel],
              isLoading: false,
              error: null,
              // Neither kling_mcp nor krea_account is in configured providers.
              providers: overrides.providers ?? ["fal_ai"]
            }}
            storeHook={useImageModelMenuStore}
            modelType={overrides.modelType ?? "image_model"}
            selectedModel={overrides.selectedModel}
          />
        </ThemeProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

describe("ModelMenuDialogBase account reconnect attention providers (D5)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useProviders).mockReturnValue({
      providers: [{ provider: "fal_ai", capabilities: ["text_to_image"] }],
      isLoading: false,
      isFetching: false,
      error: null
    } as unknown as ReturnType<typeof useProviders>);
    useImageModelMenuStore.setState({ search: "", selectedProvider: null });
    useModelPreferencesStore.setState({ favorites: new Set(), recents: [] });

    jest.mocked(useExternalMcpConnections).mockReturnValue({
      connections: [],
      connectionByServerId: new Map([
        [
          "kling_ai",
          {
            id: "conn-kling",
            user_id: "user-1",
            server_id: "kling_ai",
            resource: "https://kling.ai/mcp",
            issuer: "https://kling.ai/auth",
            client_id: "client-1",
            granted_scopes: ["generation.create"],
            token_type: "Bearer",
            expires_at: "2026-01-01T00:00:00Z",
            account_ref: "acct-1",
            account_label: "studio@example.com",
            state: "reconnect_required",
            generation_enabled: true,
            background_enabled: false,
            row_version: 2,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-02T00:00:00Z"
          }
        ]
      ]),
      isLoading: false,
      connectingServerId: null,
      manualPrompt: null,
      isSubmittingManual: false,
      scopePrompt: null,
      dismissScopePrompt: jest.fn(),
      error: null,
      testingServerId: null,
      testResults: {},
      startConnect: mockStartConnect,
      submitManualCode: jest.fn(),
      cancelManual: jest.fn(),
      testConnection: jest.fn(),
      disconnectConnection: jest.fn(),
      updateConsent: jest.fn(),
      isUpdatingConsent: false
    });

    jest.mocked(useOAuthConnection).mockImplementation((provider) => {
      if (provider === "krea") {
        return makeOAuthResult({
          label: "Krea",
          needsReauth: true,
          connect: mockKreaConnect
        });
      }
      if (provider === "runway") {
        return makeOAuthResult({
          label: "Runway",
          needsReauth: true,
          connect: mockRunwayConnect
        });
      }
      if (provider === "pika") {
        return makeOAuthResult({
          label: "Pika",
          needsReauth: true,
          connect: mockPikaConnect
        });
      }
      return makeOAuthResult({ needsReauth: false });
    });
  });

  it("keeps reconnect_required MCP and needsReauth OAuth providers visible with working Reconnect and Pick another model actions", () => {
    renderPicker();

    const sidebar = within(
      screen.getByRole("navigation", { name: "Model sources" })
    );
    expect(sidebar.getByText("Kling AI (your account)")).toBeInTheDocument();
    expect(sidebar.getByText("Krea (your account)")).toBeInTheDocument();

    // Select Kling AI -> shows Reconnect empty state and launches MCP OAuth reconnect.
    fireEvent.click(sidebar.getByText("Kling AI (your account)"));
    expect(
      screen.getByText("Reconnect Kling AI to use this model")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect Kling AI" }));
    expect(mockStartConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "kling_ai",
        providerId: "kling_mcp"
      })
    );

    // Clicking "Pick another model" returns to all available providers (Flux).
    fireEvent.click(screen.getByRole("button", { name: "Pick another model" }));
    expect(screen.getByText("Flux")).toBeInTheDocument();

    // Select Krea (your account) -> launches Krea OAuth connect.
    fireEvent.click(sidebar.getByText("Krea (your account)"));
    expect(
      screen.getByText("Reconnect Krea to use this model")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect Krea" }));
    expect(mockKreaConnect).toHaveBeenCalledTimes(1);
    expect(mockStartConnect).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "Runway (your account)",
      service: "Runway",
      provider: "runway",
      modelType: "video_model",
      expectedMock: () => mockRunwayConnect
    },
    {
      label: "Pika (your account)",
      service: "Pika",
      provider: "pika",
      modelType: "video_model",
      expectedMock: () => mockPikaConnect
    },
    {
      label: "Krea (your account)",
      service: "Krea",
      provider: "krea_account",
      modelType: "image_model",
      expectedMock: () => mockKreaConnect
    }
  ])(
    "routes saved $provider models to dedicated OAuth connect and never generic MCP startConnect (D5)",
    ({ label, service, provider, modelType, expectedMock }) => {
      renderPicker({
        modelType,
        selectedModel: { id: `${provider}-saved-model`, provider }
      });

      const sidebar = within(
        screen.getByRole("navigation", { name: "Model sources" })
      );
      fireEvent.click(sidebar.getByText(label));
      fireEvent.click(
        screen.getByRole("button", { name: `Reconnect ${service}` })
      );

      expect(expectedMock()).toHaveBeenCalledTimes(1);
      expect(mockStartConnect).not.toHaveBeenCalled();
    }
  );
});
