jest.mock("../../../serverState/useOllamaStatus", () => ({
  useOllamaStatus: () => ({ data: "unreachable", isPending: false, isError: false, isFetching: false, refetch: jest.fn() })
}));
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { asMock, stub } from "../../../test-utils/doubles";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import SubscriptionOnboardingDialog, {
  apiKeyProviders,
  subscriptionProviders
} from "../SubscriptionOnboardingDialog";
import useSubscriptionOnboardingStore from "../../../stores/SubscriptionOnboardingStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";
import { useSecrets } from "../../../hooks/useSecrets";
import {
  useExtensionStatus,
  useInstallExtensionHost
} from "../../../serverState/useExtensionStatus";
import { useOAuthConnection } from "../../../hooks/useOAuthConnection";
import useSecretsStore from "../../../stores/SecretsStore";
import { useNotificationStore } from "../../../stores/NotificationStore";

jest.mock("../../../hooks/useSecrets");
jest.mock("../../../lib/appNavigation");
jest.mock("../../../serverState/useExtensionStatus");
jest.mock("../../../hooks/useOAuthConnection");
jest.mock("../../../stores/SecretsStore");
jest.mock("../../../stores/NotificationStore");
jest.mock("../../../lib/env", () => ({ isElectron: false, isLocalhost: true }));

const mockUseExtensionStatus = jest.mocked(useExtensionStatus);
const mockUseInstallExtensionHost = jest.mocked(useInstallExtensionHost);
const install = jest.fn();

const secretsState = (configured: string[] = []) =>
  stub<ReturnType<typeof useSecrets>>({
    secrets: configured.map((key) => ({ key, is_configured: true })),
    isLoading: false,
    isSuccess: true,
    isApiKeySet: () => false
  });

const extensionStatus = (
  connected: boolean,
  overrides: Partial<{ hostInstalled: boolean; distPath: string; distExists: boolean }> = {}
) => ({
  status: { connected, hostInstalled: connected, distPath: "", distExists: false, ...overrides },
  isLoading: false
});

const installState = (
  overrides: Partial<ReturnType<typeof useInstallExtensionHost>> = {}
): ReturnType<typeof useInstallExtensionHost> => ({
  install,
  isInstalling: false,
  error: null,
  ...overrides
});

beforeEach(() => {
  jest.clearAllMocks();
  useSubscriptionOnboardingStore.setState({ open: true, step: "subscriptions" });
  mockUseExtensionStatus.mockReturnValue(extensionStatus(false));
  mockUseInstallExtensionHost.mockReturnValue(installState());
  jest.mocked(useSecrets).mockReturnValue(secretsState());
  jest.mocked(useOAuthConnection).mockReturnValue({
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
  asMock(useSecretsStore).mockImplementation(
    <T,>(selector: (s: { updateSecret: jest.Mock; validateSecret: jest.Mock }) => T) =>
      selector({ updateSecret: jest.fn(), validateSecret: jest.fn() })
  );
  asMock(useNotificationStore).mockImplementation(
    <T,>(selector: (s: { addNotification: jest.Mock }) => T) =>
      selector({ addNotification: jest.fn() })
  );
});

const queryClient = new QueryClient();
const dialog = (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider theme={mockTheme}>
      <SubscriptionOnboardingDialog />
    </ThemeProvider>
  </QueryClientProvider>
);
const renderDialog = () => render(dialog);

describe("subscriptionProviders", () => {
  it("lists ChatGPT and Claude as sign-ins only", () => {
    const providers = subscriptionProviders();
    expect(providers.map((p) => p.name)).toEqual(["ChatGPT", "Claude"]);
    expect(providers.map((p) => p.oauth)).toEqual(["openai", "claude"]);
    expect(providers.every((p) => p.oauthOnly)).toBe(true);
  });
});

describe("apiKeyProviders", () => {
  it("features the recommended key providers and keeps every other one a click away", () => {
    const { featured, more } = apiKeyProviders();
    expect(featured.map((p) => p.id)).toEqual(["openai", "huggingface", "anthropic", "gemini"]);
    expect(featured.every((p) => !p.oauthOnly)).toBe(true);
    const moreKeys = more.map((p) => p.secretKey);
    expect(moreKeys).toEqual(expect.arrayContaining(["GROQ_API_KEY", "FAL_API_KEY", "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY"]));
    expect(moreKeys).not.toContain("CODEX_SUBSCRIPTION");
  });
});

describe("SubscriptionOnboardingDialog", () => {
  it("renders nothing while closed", () => {
    useSubscriptionOnboardingStore.setState({ open: false });
    renderDialog();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers ChatGPT and Claude sign-ins and points Gemini at the extension", () => {
    renderDialog();
    expect(screen.getByText("Connect the AI you already use")).toBeInTheDocument();
    const chatgpt = screen.getByRole("article", { name: "ChatGPT" });
    const claude = screen.getByRole("article", { name: "Claude" });
    for (const plan of [chatgpt, claude]) {
      expect(within(plan).getByRole("button", { name: /sign in/i })).toBeInTheDocument();
      // A plan sign-in has no API-key field.
      expect(within(plan).queryByRole("button", { name: /api key/i })).toBeNull();
    }
    expect(screen.getByRole("article", { name: "Gemini" })).toBeInTheDocument();
  });

  it("offers API keys on the same page", () => {
    renderDialog();
    expect(screen.getByText("Or paste an API key")).toBeInTheDocument();
    for (const name of ["OpenAI", "Anthropic", "Google Gemini", "Hugging Face"]) {
      expect(screen.getByRole("article", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Download Ollama" })).toBeInTheDocument();
    // ComfyUI users looked here for their own ComfyUI (study-18-I1).
    const comfy = screen.getByRole("article", { name: "ComfyUI on this computer" });
    expect(within(comfy).getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  it("finds and connects any other provider in place", async () => {
    renderDialog();
    expect(screen.queryByRole("article", { name: "DeepSeek" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^More providers \(\d+\)$/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search providers" }), "deep");
    const deepseek = screen.getByRole("article", { name: "DeepSeek" });
    expect(screen.queryByRole("article", { name: "Groq" })).toBeNull();
    await userEvent.click(within(deepseek).getByRole("button", { name: "Add API key" }));
    expect(within(deepseek).getByLabelText("DeepSeek API key")).toBeInTheDocument();
  });

  it("says what it searched when no provider matches", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /^More providers/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search providers" }), "zzzz");
    expect(
      screen.getByText(/providers matches “zzzz”/).closest('[role="status"]')
    ).toBeInTheDocument();
  });

  it("sends a multi-field provider to its Settings card", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /^More providers/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search providers" }), "azure");
    const azure = screen.getByRole("article", { name: "Azure OpenAI" });
    await userEvent.click(within(azure).getByRole("button", { name: "Set up in Settings" }));
    expect(useSubscriptionOnboardingStore.getState().open).toBe(false);
    expect(useSettingsPageStore.getState().section).toBe("providers");
  });

  it("says which providers are connected", () => {
    jest.mocked(useSecrets).mockReturnValue(secretsState(["ANTHROPIC_API_KEY"]));
    mockUseExtensionStatus.mockReturnValue(extensionStatus(true));
    renderDialog();
    expect(screen.getByText(/You're connected to Gemini, Anthropic\./)).toBeInTheDocument();
  });

  it("leads with the extension step while nothing is connected", () => {
    renderDialog();
    const footer = screen.getAllByRole("button").map((b) => b.textContent);
    expect(footer).toContain("Set up later");
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(screen.getByRole("button", { name: "Next: Chrome extension" })).toHaveClass(
      "MuiButton-contained"
    );
  });

  it("leads with Done after an API key, which needs no extension", async () => {
    jest.mocked(useSecrets).mockReturnValue(secretsState(["ANTHROPIC_API_KEY"]));
    renderDialog();
    expect(screen.queryByRole("button", { name: "Set up later" })).toBeNull();
    expect(screen.getByRole("button", { name: "Next: Chrome extension" })).toHaveClass(
      "MuiButton-text"
    );
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveClass("MuiButton-contained");
    await userEvent.click(done);
    expect(useSubscriptionOnboardingStore.getState().open).toBe(false);
  });

  it("keeps the extension step leading after a ChatGPT sign-in without the extension", () => {
    jest.mocked(useOAuthConnection).mockImplementation((provider) => ({
      label: "",
      isConnected: provider === "openai",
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
    }));
    renderDialog();
    expect(screen.getByRole("button", { name: "Next: Chrome extension" })).toHaveClass(
      "MuiButton-contained"
    );
    expect(screen.getByRole("button", { name: "Done" })).toHaveClass("MuiButton-text");
  });

  it("moves to the extension step from the Gemini row", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Set up" }));
    expect(useSubscriptionOnboardingStore.getState().step).toBe("extension");
    expect(screen.getByText("Add the Chrome extension")).toBeInTheDocument();
  });

  it("shows Gemini as ready once the extension is connected", () => {
    mockUseExtensionStatus.mockReturnValue(extensionStatus(true));
    renderDialog();
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(screen.getByText("Extension connected")).toBeInTheDocument();
  });

  it("explains the extension and how to set it up", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Next: Chrome extension" }));
    expect(screen.getByText("Why add it")).toBeInTheDocument();
    expect(screen.getByText("How it works")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download extension" })).toBeInTheDocument();
    expect(screen.getByText("Extension not connected")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Connect the AI you already use")).toBeInTheDocument();
  });

  it("registers the bridge on Windows instead of showing an unsupported notice", () => {
    const userAgent = jest.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
    try {
      act(() => useSubscriptionOnboardingStore.setState({ step: "extension" }));
      renderDialog();
      expect(install).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/not supported on Windows/)).not.toBeInTheDocument();
    } finally {
      userAgent.mockRestore();
    }
  });

  it("registers the browser bridge itself when it is missing", () => {
    act(() => useSubscriptionOnboardingStore.setState({ step: "extension" }));
    const { rerender } = renderDialog();
    expect(install).toHaveBeenCalledTimes(1);
    rerender(dialog);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("leaves a registered bridge alone and says so", () => {
    mockUseExtensionStatus.mockReturnValue(extensionStatus(false, { hostInstalled: true }));
    act(() => useSubscriptionOnboardingStore.setState({ step: "extension" }));
    renderDialog();
    expect(install).not.toHaveBeenCalled();
    expect(screen.getByText(/registered its bridge/)).toBeInTheDocument();
  });

  it("shows why registration failed and offers a retry", async () => {
    mockUseInstallExtensionHost.mockReturnValue(
      installState({ error: "No supported browser profile directory found" })
    );
    act(() => useSubscriptionOnboardingStore.setState({ step: "extension" }));
    renderDialog();
    expect(screen.getByText("No supported browser profile directory found")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(install).toHaveBeenCalledTimes(2);
  });

  it("points the desktop app at the extension folder it ships", async () => {
    const showItemInFolder = jest.fn();
    window.api = { ...window.api, showItemInFolder } as typeof window.api;
    try {
      mockUseExtensionStatus.mockReturnValue(
        extensionStatus(false, { hostInstalled: true, distPath: "/app/chrome-extension", distExists: true })
      );
      act(() => useSubscriptionOnboardingStore.setState({ step: "extension" }));
      renderDialog();
      expect(screen.queryByRole("button", { name: "Download extension" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Show extension folder" }));
      expect(showItemInFolder).toHaveBeenCalledWith("/app/chrome-extension");
    } finally {
      delete (window as { api?: unknown }).api;
    }
  });

  it("closes from Set up later", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Set up later" }));
    expect(useSubscriptionOnboardingStore.getState().open).toBe(false);
  });

  it("closes from Done on the last step", async () => {
    act(() => useSubscriptionOnboardingStore.setState({ step: "extension" }));
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(useSubscriptionOnboardingStore.getState().open).toBe(false);
  });
});
