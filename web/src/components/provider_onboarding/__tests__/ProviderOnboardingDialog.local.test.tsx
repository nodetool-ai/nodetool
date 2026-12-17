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

import ProviderOnboardingDialog from "../ProviderOnboardingDialog";
import useProviderOnboardingStore, {
  openProviderOnboarding
} from "../../../stores/ProviderOnboardingStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";
import { useSecrets } from "../../../hooks/useSecrets";
import {
  useExtensionStatus,
  useInstallExtensionHost
} from "../../../serverState/useExtensionStatus";
import { useOAuthConnection } from "../../../hooks/useOAuthConnection";
import useSecretsStore from "../../../stores/SecretsStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import type { ProviderInfo } from "../../../stores/ApiTypes";

jest.mock("../../../hooks/useSecrets");
jest.mock("../../../lib/trpc", () => ({
  // Never settles: a test supplies the providers through the query cache.
  trpc: { models: { providers: { query: () => new Promise(() => undefined) } } }
}));
jest.mock("../../../lib/appNavigation");
jest.mock("../../../serverState/useExtensionStatus");
jest.mock("../../../hooks/useOAuthConnection");
jest.mock("../../../stores/SecretsStore");
jest.mock("../../../stores/NotificationStore");
jest.mock("../../../lib/env", () => ({ isElectron: false, isLocalhost: true }));

const mockUseExtensionStatus = jest.mocked(useExtensionStatus);

const secretsState = (configured: string[] = []) =>
  stub<ReturnType<typeof useSecrets>>({
    secrets: configured.map((key) => ({ key, is_configured: true })),
    isLoading: false,
    isSuccess: true,
    isApiKeySet: () => false
  });

const extensionStatus = (connected: boolean) => ({
  status: { connected, hostInstalled: true, distPath: "", distExists: false },
  isLoading: false
});

let queryClient: QueryClient;

/** What the providers endpoint lists, one capability set per provider. */
const setProviders = (capabilities: string[][]) =>
  act(async () => {
    queryClient.setQueryData(
      ["providers"],
      capabilities.map((caps, index) =>
        stub<ProviderInfo>({ provider: `p${index}`, capabilities: caps })
      )
    );
    // The query client notifies its observers on a timer.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const oauthState = (connected: (provider: string | null) => boolean) =>
  jest.mocked(useOAuthConnection).mockImplementation((provider) => ({
    label: "",
    isConnected: connected(provider),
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

beforeEach(() => {
  jest.clearAllMocks();
  act(() => openProviderOnboarding());
  mockUseExtensionStatus.mockReturnValue(extensionStatus(false));
  jest.mocked(useInstallExtensionHost).mockReturnValue({
    install: jest.fn(),
    isInstalling: false,
    error: null
  });
  queryClient = new QueryClient();
  queryClient.setQueryData(["providers"], []);
  jest.mocked(useSecrets).mockReturnValue(secretsState());
  oauthState(() => false);
  asMock(useSecretsStore).mockImplementation(
    <T,>(selector: (s: { updateSecret: jest.Mock; validateSecret: jest.Mock }) => T) =>
      selector({ updateSecret: jest.fn(), validateSecret: jest.fn() })
  );
  asMock(useNotificationStore).mockImplementation(
    <T,>(selector: (s: { addNotification: jest.Mock }) => T) =>
      selector({ addNotification: jest.fn() })
  );
});

const renderDialog = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <ProviderOnboardingDialog />
      </ThemeProvider>
    </QueryClientProvider>
  );
const isOpen = () => useProviderOnboardingStore.getState().open;

describe("ProviderOnboardingDialog on a local install", () => {
  it("renders nothing while closed", () => {
    act(() => useProviderOnboardingStore.getState().dismiss());
    renderDialog();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers plan sign-ins, Gemini through the extension, local models and ComfyUI in one dialog", () => {
    renderDialog();
    expect(screen.getByText("Connect an AI provider")).toBeInTheDocument();
    const openai = screen.getByRole("article", { name: "OpenAI" });
    expect(within(openai).getByRole("button", { name: "Sign in with ChatGPT" })).toBeInTheDocument();
    const gemini = screen.getByRole("article", { name: "Gemini" });
    expect(within(gemini).getByRole("button", { name: "Set up" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download Ollama" })).toBeInTheDocument();
    // ComfyUI users looked here for their own ComfyUI (study-18-I1).
    const comfy = screen.getByRole("article", { name: "ComfyUI on this computer" });
    expect(within(comfy).getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  // Audit F5: ten curated rows hid the key field below the fold.
  it("features the recommended providers and keeps the rest a click away", async () => {
    renderDialog();
    for (const name of ["OpenAI", "Hugging Face", "Anthropic", "Google Gemini"]) {
      expect(screen.getByRole("article", { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole("article", { name: "Groq" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^More providers \(\d+\)$/ }));
    expect(screen.getByRole("article", { name: "Groq" })).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Search providers" }), "deep");
    const deepseek = screen.getByRole("article", { name: "DeepSeek" });
    expect(screen.queryByRole("article", { name: "Groq" })).toBeNull();
    await userEvent.click(within(deepseek).getByRole("button", { name: "Add API key" }));
    expect(within(deepseek).getByLabelText("DeepSeek API key")).toBeInTheDocument();
  });

  it("keeps a provider the person already uses in the short list", () => {
    jest.mocked(useSecrets).mockReturnValue(secretsState(["GROQ_API_KEY"]));
    renderDialog();
    expect(screen.getByRole("article", { name: "Groq" })).toBeInTheDocument();
  });

  it("keeps the provider it was opened for in the short list", () => {
    act(() => openProviderOnboarding({ highlightSecretKey: "FAL_API_KEY" }));
    renderDialog();
    const fal = screen.getByRole("article", { name: "FAL" });
    expect(within(fal).getByLabelText("FAL API key")).toBeInTheDocument();
  });

  it("leaves Gemini and ComfyUI out when they cannot serve the blocked capability", () => {
    act(() => openProviderOnboarding({ capability: "text_to_speech" }));
    renderDialog();
    expect(screen.queryByRole("article", { name: "Gemini" })).toBeNull();
    expect(screen.queryByRole("article", { name: "ComfyUI on this computer" })).toBeNull();
    expect(screen.getByRole("article", { name: "ElevenLabs" })).toBeInTheDocument();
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
    expect(isOpen()).toBe(false);
    expect(useSettingsPageStore.getState().section).toBe("providers");
  });

  it("leads with Done until a ChatGPT sign-in needs the extension", async () => {
    renderDialog();
    expect(screen.queryByRole("button", { name: "Next: Chrome extension" })).toBeNull();
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveClass("MuiButton-contained");
    await userEvent.click(done);
    expect(isOpen()).toBe(false);
  });

  it("keeps Done as the primary button even after a ChatGPT sign-in without the extension", async () => {
    oauthState((provider) => provider === "openai");
    renderDialog();
    expect(screen.queryByRole("button", { name: "Next: Chrome extension" })).toBeNull();
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveClass("MuiButton-contained");
    await userEvent.click(done);
    expect(isOpen()).toBe(false);
  });

  it("uses one concise billing and security footer notice", () => {
    renderDialog();
    expect(
      screen.getByText(/API usage is billed directly by your provider\. Keys are encrypted/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Your API usage is billed directly to your provider account.")
    ).toBeNull();
  });

  it("moves to the extension page from the Gemini row and back", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Set up" }));
    expect(useProviderOnboardingStore.getState().step).toBe("extension");
    expect(screen.getByText("Add the Chrome extension")).toBeInTheDocument();
    expect(screen.getByText("Why add it")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Connect an AI provider")).toBeInTheDocument();
  });

  it("shows Gemini as ready once the extension is connected and offers Manage", async () => {
    mockUseExtensionStatus.mockReturnValue(extensionStatus(true));
    renderDialog();
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(screen.getByText("Extension connected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Manage" }));
    expect(screen.getByText("Add the Chrome extension")).toBeInTheDocument();
  });

  it("links from the extension page to Settings -> Integrations -> browser-extension and lists flow.google.com", async () => {
    useSettingsPageStore.setState({
      section: "general",
      anchor: null,
      anchorRequestId: 0
    });
    act(() => useProviderOnboardingStore.getState().setStep("extension"));
    renderDialog();
    expect(screen.getByRole("link", { name: "flow.google.com" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Set up in Settings" }));
    expect(isOpen()).toBe(false);
    expect(useSettingsPageStore.getState()).toMatchObject({
      section: "integrations",
      anchor: "browser-extension"
    });
  });

  it("closes from Done on the extension page", async () => {
    act(() => useProviderOnboardingStore.getState().setStep("extension"));
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(isOpen()).toBe(false);
  });

  it("opens on the provider list again after it closed on the extension page", () => {
    act(() => useProviderOnboardingStore.getState().setStep("extension"));
    act(() => useProviderOnboardingStore.getState().dismiss());
    act(() => openProviderOnboarding());
    renderDialog();
    expect(screen.getByText("Connect an AI provider")).toBeInTheDocument();
  });
});

// Audit F3: after a key was saved the dialog stayed open over the surface
// the person was trying to use.
describe("ProviderOnboardingDialog once a provider is connected", () => {
  it("closes when the needed capability arrives", async () => {
    act(() => openProviderOnboarding({ capability: "text_to_image" }));
    renderDialog();
    await setProviders([["generate_message"]]);
    expect(isOpen()).toBe(true);
    await setProviders([["generate_message"], ["text_to_image"]]);
    expect(isOpen()).toBe(false);
  });

  it("matches a specialized step on the step's own capability", async () => {
    act(() =>
      openProviderOnboarding({
        capability: "text_to_image",
        stepCapabilities: ["remove_background"]
      })
    );
    renderDialog();
    await setProviders([["text_to_image"]]);
    expect(isOpen()).toBe(true);
    await setProviders([["text_to_image", "remove_background"]]);
    expect(isOpen()).toBe(false);
  });

  it("waits for the providers to load before it decides the person was blocked", async () => {
    queryClient = new QueryClient();
    act(() => openProviderOnboarding({ capability: "generate_message" }));
    renderDialog();
    await setProviders([["generate_message"]]);
    expect(isOpen()).toBe(true);
  });

  it("stays open when the person opened it with the capability already served", async () => {
    await setProviders([["generate_message"]]);
    act(() => openProviderOnboarding({ capability: "generate_message" }));
    renderDialog();
    await setProviders([["generate_message"], ["generate_message"]]);
    expect(isOpen()).toBe(true);
  });

  it("stays open with no blocked action, so a second provider can be added", async () => {
    renderDialog();
    await setProviders([["generate_message"]]);
    expect(isOpen()).toBe(true);
  });

  it("closes once the needed capability arrives even after a ChatGPT sign-in without the extension", async () => {
    oauthState((provider) => provider === "openai");
    act(() => openProviderOnboarding({ capability: "text_to_image" }));
    renderDialog();
    await setProviders([["text_to_image"]]);
    expect(isOpen()).toBe(false);
  });
});
