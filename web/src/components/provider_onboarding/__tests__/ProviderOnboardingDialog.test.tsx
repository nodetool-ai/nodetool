jest.mock("../../../serverState/useOllamaStatus", () => ({
  useOllamaStatus: () => ({ data: "unreachable", isPending: false, isError: false, isFetching: false, refetch: jest.fn() })
}));
import { asMock, stub } from "../../../test-utils/doubles";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { I18nextProvider } from "react-i18next";
import { createAppI18n } from "../../../i18n/i18n";

import ProviderOnboardingDialog from "../ProviderOnboardingDialog";
import useProviderOnboardingStore from "../../../stores/ProviderOnboardingStore";
import { useSecrets } from "../../../hooks/useSecrets";
import { navigateTo } from "../../../lib/appNavigation";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";
import { useOAuthConnection } from "../../../hooks/useOAuthConnection";
import useSecretsStore from "../../../stores/SecretsStore";
import { useNotificationStore } from "../../../stores/NotificationStore";

jest.mock("../../../stores/ProviderOnboardingStore");
jest.mock("../../../serverState/useExtensionStatus", () => ({
  useExtensionStatus: () => ({ status: undefined, isLoading: false })
}));
jest.mock("../../../hooks/useProviders", () => ({
  useProviders: () => ({ providers: [], isLoading: false, isFetching: false, error: null })
}));
jest.mock("../../comfy/LocalComfyConnect", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../hooks/useSecrets");
jest.mock("../../../lib/appNavigation");
jest.mock("../../../hooks/useOAuthConnection");
jest.mock("../../../stores/SecretsStore");
jest.mock("../../../stores/NotificationStore");

const mockUseProviderOnboardingStore =
  asMock(useProviderOnboardingStore);
const mockUseSecrets = useSecrets as jest.MockedFunction<typeof useSecrets>;
const mockNavigateTo = navigateTo as jest.MockedFunction<typeof navigateTo>;
const mockUseOAuthConnection = useOAuthConnection as jest.MockedFunction<
  typeof useOAuthConnection
>;
const mockUseSecretsStore = asMock(useSecretsStore);
const mockUseNotificationStore = asMock(useNotificationStore);

const dismiss = jest.fn();

const storeState = {
  open: true,
  capability: null,
  reason: null,
  highlightSecretKey: null,
  step: "providers",
  setStep: jest.fn(),
  dismiss
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUseProviderOnboardingStore.mockImplementation(
    <T,>(selector: (s: typeof storeState) => T) => selector(storeState)
  );
  mockUseSecrets.mockReturnValue(stub<ReturnType<typeof useSecrets>>({
    secrets: [],
    isLoading: false,
    isSuccess: true,
    isApiKeySet: () => false
  }));
  mockUseOAuthConnection.mockReturnValue({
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
  mockUseSecretsStore.mockImplementation(
    <T,>(selector: (s: { updateSecret: jest.Mock }) => T) =>
      selector({ updateSecret: jest.fn() })
  );
  mockUseNotificationStore.mockImplementation(
    <T,>(selector: (s: { addNotification: jest.Mock }) => T) =>
      selector({ addNotification: jest.fn() })
  );
});

const renderDialog = () =>
  render(
    // Intentionally NOT wrapped in a Router — this dialog is mounted as a
    // sibling of <RouterProvider>, so it must not depend on router context.
    <ThemeProvider theme={mockTheme}>
      <ProviderOnboardingDialog />
    </ThemeProvider>
  );

describe("ProviderOnboardingDialog in Chinese", () => {
  it("lists providers that work in mainland China before the blocked ones", () => {
    render(
      <I18nextProvider i18n={createAppI18n("zh-CN")}>
        <ThemeProvider theme={mockTheme}>
          <ProviderOnboardingDialog />
        </ThemeProvider>
      </I18nextProvider>
    );
    const cards = screen
      .getAllByRole("article")
      .map((card) => card.getAttribute("aria-label"));
    const deepseek = cards.indexOf("DeepSeek");
    expect(deepseek).toBeGreaterThanOrEqual(0);
    expect(cards.indexOf("Alibaba Cloud")).toBeGreaterThanOrEqual(0);
    expect(deepseek).toBeLessThan(cards.indexOf("OpenAI"));
    expect(deepseek).toBeLessThan(cards.indexOf("Anthropic"));
  });
});

describe("ProviderOnboardingDialog", () => {
  it("renders outside a Router without crashing", () => {
    renderDialog();
    expect(screen.getByText("Connect an AI provider")).toBeInTheDocument();
  });

  // Review F4: a separate sign-in group pushed the key rows below the fold.
  it("offers the ChatGPT and Claude sign-ins on the OpenAI and Anthropic rows", () => {
    renderDialog();
    expect(screen.queryByText(/sign in with your account/i)).toBeNull();
    expect(screen.queryByRole("article", { name: "ChatGPT (Codex)" })).toBeNull();
    const openai = screen.getByRole("article", { name: "OpenAI" });
    expect(within(openai).getByRole("button", { name: "Sign in with ChatGPT" })).toBeInTheDocument();
    expect(within(openai).getByRole("button", { name: /use api key/i })).toBeInTheDocument();
    const anthropic = screen.getByRole("article", { name: "Anthropic" });
    expect(within(anthropic).getByRole("button", { name: "Sign in with Claude" })).toBeInTheDocument();
  });

  it("offers the OpenAI key only when the blocked step makes speech", () => {
    mockUseProviderOnboardingStore.mockImplementation(
      <T,>(selector: (s: typeof storeState) => T) =>
        selector({ ...storeState, capability: "text_to_speech" as never })
    );
    renderDialog();
    const openai = screen.getByRole("article", { name: "OpenAI" });
    expect(within(openai).queryByRole("button", { name: /sign in/i })).toBeNull();
    expect(within(openai).getByRole("button", { name: /add api key/i })).toBeInTheDocument();
  });

  // Review F5: with nothing connected the prompt said "None of your connected
  // providers can do this step".
  it("does not mention connected providers when none are connected", () => {
    const stepState = { ...storeState, capability: "text_to_image", stepCapabilities: ["remove_background"] };
    mockUseProviderOnboardingStore.mockImplementation(
      <T,>(selector: (s: typeof stepState) => T) => selector(stepState)
    );
    renderDialog();
    expect(screen.queryByText(/none of your connected providers/i)).toBeNull();
    expect(screen.getByText("Connect one of these providers to run this step.")).toBeInTheDocument();
  });

  it("connects any provider from More providers, not only the curated list", async () => {
    renderDialog();
    expect(screen.queryByRole("article", { name: "OpenRouter" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^More providers \(\d+\)$/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search providers" }), "openrouter");
    expect(screen.getByRole("article", { name: "OpenRouter" })).toBeInTheDocument();
  });

  it("keeps a specialized step to the providers that run it", () => {
    const stepState = {
      ...storeState,
      capability: "text_to_image",
      stepCapabilities: ["remove_background"]
    };
    mockUseProviderOnboardingStore.mockImplementation(
      <T,>(selector: (s: typeof stepState) => T) => selector(stepState)
    );
    renderDialog();
    expect(screen.queryByRole("button", { name: /^More providers/ })).toBeNull();
  });

  it("names the provider that refused the credentials by its display name", () => {
    mockUseProviderOnboardingStore.mockImplementation(
      <T,>(selector: (s: typeof storeState) => T) =>
        selector({ ...storeState, authFailure: { provider: "openai" } } as never)
    );
    renderDialog();
    expect(
      screen.getByText(
        "The run stopped because OpenAI rejected the credentials. Reconnect it to continue."
      )
    ).toBeInTheDocument();
  });

  it("explains a refused credential when the error names no provider", () => {
    mockUseProviderOnboardingStore.mockImplementation(
      <T,>(selector: (s: typeof storeState) => T) =>
        selector({ ...storeState, authFailure: {} } as never)
    );
    renderDialog();
    expect(
      screen.getByText(
        "The run stopped because the provider rejected the credentials. Reconnect it to continue."
      )
    ).toBeInTheDocument();
  });

  it("opens the settings tab via the router singleton, not useNavigate", async () => {
    useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
    renderDialog();
    await userEvent.click(
      screen.getByRole("button", { name: /see all providers in settings/i })
    );
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(mockNavigateTo).toHaveBeenCalledWith("/workspace");
    expect(useWorkspaceTabsStore.getState().tabs).toEqual([
      expect.objectContaining({ type: "page", ref: "settings" })
    ]);
    expect(useSettingsPageStore.getState().section).toBe("providers");
  });
});
