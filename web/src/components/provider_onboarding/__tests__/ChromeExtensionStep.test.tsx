import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import ChromeExtensionStep from "../ChromeExtensionStep";
import {
  useExtensionStatus,
  useInstallExtensionHost
} from "../../../serverState/useExtensionStatus";

jest.mock("../../../serverState/useExtensionStatus");

const mockUseExtensionStatus = jest.mocked(useExtensionStatus);
const mockUseInstallExtensionHost = jest.mocked(useInstallExtensionHost);
const install = jest.fn();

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

const step = (
  <ThemeProvider theme={mockTheme}>
    <ChromeExtensionStep />
  </ThemeProvider>
);

beforeEach(() => {
  jest.clearAllMocks();
  mockUseExtensionStatus.mockReturnValue(extensionStatus(false));
  mockUseInstallExtensionHost.mockReturnValue(installState());
});

describe("ChromeExtensionStep", () => {
  it("explains the extension and how to set it up", () => {
    render(step);
    expect(screen.getByText("Why add it")).toBeInTheDocument();
    expect(screen.getByText("How it works")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download extension" })).toBeInTheDocument();
    expect(screen.getByText("Extension not connected")).toBeInTheDocument();
  });

  it("registers the bridge on Windows instead of showing an unsupported notice", () => {
    const userAgent = jest.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
    try {
      render(step);
      expect(install).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/not supported on Windows/)).not.toBeInTheDocument();
    } finally {
      userAgent.mockRestore();
    }
  });

  it("registers the browser bridge once when it is missing", () => {
    const { rerender } = render(step);
    expect(install).toHaveBeenCalledTimes(1);
    rerender(step);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("leaves a registered bridge alone and says so", () => {
    mockUseExtensionStatus.mockReturnValue(extensionStatus(false, { hostInstalled: true }));
    render(step);
    expect(install).not.toHaveBeenCalled();
    expect(screen.getByText(/registered its bridge/)).toBeInTheDocument();
  });

  it("shows why registration failed and offers a retry", async () => {
    mockUseInstallExtensionHost.mockReturnValue(
      installState({ error: "No supported browser profile directory found" })
    );
    render(step);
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
      render(step);
      expect(screen.queryByRole("button", { name: "Download extension" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Show extension folder" }));
      expect(showItemInFolder).toHaveBeenCalledWith("/app/chrome-extension");
    } finally {
      delete (window as { api?: unknown }).api;
    }
  });
});
