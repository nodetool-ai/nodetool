import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { stub } from "../../../test-utils/doubles";

import ProviderOnboardingDialog from "../ProviderOnboardingDialog";
import { openProviderOnboarding } from "../../../stores/ProviderOnboardingStore";
import { useSecrets } from "../../../hooks/useSecrets";
import { useExtensionStatus } from "../../../serverState/useExtensionStatus";

jest.mock("../../../hooks/useSecrets");
jest.mock("../../../lib/appNavigation");
jest.mock("../../../serverState/useExtensionStatus");
jest.mock("../../../hooks/useProviders", () => ({
  useProviders: () => ({ providers: [], isLoading: false, isFetching: false, error: null })
}));
jest.mock("../../../hooks/useOAuthConnection", () => ({
  useOAuthConnection: () => ({
    label: "",
    isConnected: true,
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
jest.mock("../../../lib/env", () => ({ isElectron: false, isLocalhost: false }));

describe("ProviderOnboardingDialog on a hosted deployment", () => {
  it("offers nothing that needs this computer and never asks for the extension", () => {
    jest.mocked(useSecrets).mockReturnValue(
      stub<ReturnType<typeof useSecrets>>({
        secrets: [],
        isLoading: false,
        isSuccess: true,
        isApiKeySet: () => false
      })
    );
    openProviderOnboarding();
    render(
      <ThemeProvider theme={mockTheme}>
        <ProviderOnboardingDialog />
      </ThemeProvider>
    );
    expect(screen.getByRole("article", { name: "OpenAI" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Gemini" })).toBeNull();
    expect(screen.queryByRole("article", { name: "ComfyUI on this computer" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Download Ollama" })).toBeNull();
    // ChatGPT is signed in here, and the footer still does not lead to the extension.
    expect(screen.queryByRole("button", { name: "Next: Chrome extension" })).toBeNull();
    expect(useExtensionStatus).not.toHaveBeenCalled();
  });
});
