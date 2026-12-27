/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import mockTheme from "../../../__mocks__/themeMock";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";

jest.mock("../../../lib/env", () => ({
  isLocalhost: true,
  isElectron: false
}));
jest.mock("../../../lib/runtimeConfig", () => ({
  isCloudProfile: () => false
}));
jest.mock("../../../lib/appNavigation", () => ({
  navigateTo: jest.fn()
}));

const mockExtensionStatus = jest.fn();
jest.mock("../../../serverState/useExtensionStatus", () => ({
  useExtensionStatus: (enabled?: boolean) => mockExtensionStatus(enabled)
}));

jest.mock("../../../hooks/useOAuthConnection", () => ({
  useOAuthConnection: () => ({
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
  })
}));
jest.mock("../../../hooks/useProviders", () => ({
  useProviders: () => ({
    providers: [],
    isLoading: false,
    isFetching: false,
    error: null
  })
}));
jest.mock("../GoogleWorkspaceCard", () => () => null);
jest.mock("../DefaultModelsMenu", () => () => null);
jest.mock("../RemoteSettingsMenu", () => () => null);
jest.mock("../AntigravityCard", () => () => null);
jest.mock("../CopilotCard", () => () => null);
jest.mock("../DreaminaCard", () => () => null);
jest.mock("../../comfy/LocalComfyConnect", () => () => null);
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
jest.mock("../../../stores/SecretsStore", () => ({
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
      secrets: [],
      updateSecret: jest.fn(),
      validateSecret: jest.fn(),
      deleteSecret: jest.fn()
    })
}));
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

import { APIKeysTabContent } from "../APIKeysTab";

const renderTab = (searchTerm = "") =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider theme={mockTheme}>
        <APIKeysTabContent searchTerm={searchTerm} />
      </ThemeProvider>
    </QueryClientProvider>
  );

describe("Browser extension provider row in Models & providers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsPageStore.setState({
      section: "providers",
      anchor: null,
      anchorRequestId: 0
    });
    mockExtensionStatus.mockReturnValue({
      status: { connected: false, hostInstalled: false, distPath: "", distExists: false },
      isLoading: false
    });
  });

  it("shows disconnected Chrome extension status and links straight to Integrations -> browser-extension", async () => {
    const user = userEvent.setup();
    renderTab("google flow");

    expect(screen.getByText("Browser extension")).toBeInTheDocument();
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    expect(screen.getByText("ChatGPT · Gemini · Google Flow")).toBeInTheDocument();
    expect(screen.queryByText("No providers found")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Set up" }));
    expect(useSettingsPageStore.getState()).toMatchObject({
      section: "integrations",
      anchor: "browser-extension"
    });
  });

  it("shows connected status and Manage button once Chrome extension is connected", () => {
    mockExtensionStatus.mockReturnValue({
      status: { connected: true, hostInstalled: true, distPath: "", distExists: true },
      isLoading: false
    });
    renderTab("chrome extension");

    expect(screen.getByText("Extension connected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manage" })).toBeInTheDocument();
  });

  it("exposes #on-this-computer as a settings-heading with plain-language help", () => {
    renderTab("");
    const heading = document.getElementById("on-this-computer");
    expect(heading).toBeInTheDocument();
    expect(heading).toHaveClass("settings-heading");
    expect(
      screen.getByText(/run models on your own hardware/i)
    ).toBeInTheDocument();
  });
});
