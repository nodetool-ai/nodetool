import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import BrowserExtensionSettingsMenu from "../BrowserExtensionSettingsMenu";
import {
  fetchExtensionPairInfo,
  useExtensionPairInfo,
  useExtensionStatus,
  useInstallExtensionHost,
  useInvalidateExtensionStatus,
  type ExtensionPairInfo
} from "../../../serverState/useExtensionStatus";

jest.mock("../../../serverState/useExtensionStatus", () => ({
  ...jest.requireActual("../../../serverState/useExtensionStatus"),
  useExtensionStatus: jest.fn(),
  useExtensionPairInfo: jest.fn(),
  useInstallExtensionHost: jest.fn(),
  useInvalidateExtensionStatus: jest.fn(),
  fetchExtensionPairInfo: jest.fn()
}));

const mockAddNotification = jest.fn();

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: mockAddNotification })
}));

const mockUseExtensionStatus = useExtensionStatus as jest.Mock;
const mockUseExtensionPairInfo = useExtensionPairInfo as jest.Mock;
const mockUseInstallExtensionHost = useInstallExtensionHost as jest.Mock;
const mockUseInvalidateExtensionStatus =
  useInvalidateExtensionStatus as jest.Mock;
const mockFetchExtensionPairInfo = fetchExtensionPairInfo as jest.Mock;

const SAMPLE_PAIR_INFO: ExtensionPairInfo = {
  wsUrl: "ws://127.0.0.1:7777/ws/extension",
  token: "deadbeef0123456789abcdef",
  extensionId: "nodetool-ext-id",
  pairUrl:
    "http://127.0.0.1:7777/api/extension/pair#ws=ws%3A%2F%2F127.0.0.1%3A7777%2Fws%2Fextension&token=deadbeef0123456789abcdef&ext=nodetool-ext-id"
};

const renderMenu = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <BrowserExtensionSettingsMenu />
    </ThemeProvider>
  );

describe("BrowserExtensionSettingsMenu", () => {
  const originalWindowApi = window.api;
  const originalChrome = (window as unknown as { chrome?: unknown }).chrome;
  const mockInvalidateStatus = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    jest.clearAllMocks();
    (window as unknown as { api?: unknown }).api = undefined;
    (window as unknown as { chrome?: unknown }).chrome = undefined;
    mockUseInvalidateExtensionStatus.mockReturnValue(mockInvalidateStatus);
    mockUseInstallExtensionHost.mockReturnValue({
      install: jest.fn(),
      isInstalling: false,
      error: null
    });
    mockUseExtensionPairInfo.mockImplementation((enabled?: boolean) => ({
      pairInfo: enabled ? SAMPLE_PAIR_INFO : undefined,
      isLoading: false,
      error: null
    }));
    mockFetchExtensionPairInfo.mockResolvedValue(SAMPLE_PAIR_INFO);
  });

  afterEach(() => {
    (window as unknown as { api?: unknown }).api = originalWindowApi;
    (window as unknown as { chrome?: unknown }).chrome = originalChrome;
    jest.restoreAllMocks();
  });

  it("collapses setup steps, manual pairing, and developer details when connected on v3.0.0", async () => {
    const user = userEvent.setup();
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: true,
        hostInstalled: false,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: "3.0.0",
        bundledVersion: "3.0.0",
        updateAvailable: false,
        versionMismatch: null,
        transport: "websocket"
      }
    });

    const { container } = renderMenu();

    expect(screen.getByText("Extension connected")).toBeInTheDocument();
    expect(
      screen.getByText(/Connected to Chrome \(v3\.0\.0\)/i)
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain("Nodetool");
    expect(screen.queryByText(/Load unpacked/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText("/Users/mg/workspace/nodetool/chrome-extension/dist")
    ).not.toBeInTheDocument();

    // Expanding Setup & reinstall steps shows the simplified pairing flow without legacy OS native-host steps.
    await user.click(
      screen.getByRole("button", { name: /Setup & reinstall steps/i })
    );
    expect(screen.getByText(/load it unpacked/i)).toBeInTheDocument();
    expect(screen.queryByText(/Connect to Chrome/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect extension/i })
    ).toHaveClass("MuiButton-outlined");
    expect(
      screen.getByRole("button", { name: /Download extension/i })
    ).toHaveClass("MuiButton-outlined");

    // Expanding Developer details reveals the build path and omits legacy native-bridge repair on websocket transport.
    await user.click(screen.getByRole("button", { name: /Developer details/i }));
    expect(
      screen.getByText("/Users/mg/workspace/nodetool/chrome-extension/dist")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Repair native bridge/i })
    ).not.toBeInTheDocument();
  });

  it("pairs directly in one click via chrome.runtime.sendMessage when running inside Chrome", async () => {
    const user = userEvent.setup();
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    const sendMessage = jest.fn(
      (
        _extId: string,
        _msg: { type: string; wsUrl: string; token: string },
        cb?: (response?: { ok?: boolean; version?: string }) => void
      ) => {
        cb?.({ ok: true, version: "3.0.0" });
      }
    );
    (window as unknown as { chrome?: unknown }).chrome = {
      runtime: { sendMessage }
    };

    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: false,
        hostInstalled: false,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: null,
        bundledVersion: "3.0.0",
        updateAvailable: false,
        versionMismatch: null,
        transport: null
      }
    });

    renderMenu();

    expect(screen.getByText("Not connected")).toBeInTheDocument();
    const connectButton = screen.getByRole("button", {
      name: /Connect extension/i
    });
    expect(connectButton).toHaveClass("MuiButton-contained");

    await user.click(connectButton);

    await waitFor(() => {
      expect(mockFetchExtensionPairInfo).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        SAMPLE_PAIR_INFO.extensionId,
        {
          type: "pair",
          wsUrl: SAMPLE_PAIR_INFO.wsUrl,
          token: SAMPLE_PAIR_INFO.token
        },
        expect.any(Function)
      );
      expect(mockInvalidateStatus).toHaveBeenCalledTimes(1);
    });
    expect(openSpy).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        content: "Chrome extension connected."
      })
    );
  });

  it("opens the pairing URL externally in Electron or non-Chrome browsers when direct pairing is unavailable", async () => {
    const user = userEvent.setup();
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: false,
        hostInstalled: false,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: null,
        bundledVersion: "3.0.0",
        updateAvailable: false,
        versionMismatch: null,
        transport: null
      }
    });

    const { unmount } = renderMenu();
    await user.click(
      screen.getByRole("button", { name: /Connect extension/i })
    );
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        SAMPLE_PAIR_INFO.pairUrl,
        "_blank",
        "noopener"
      );
    });
    unmount();

    // In Electron, prefer window.api.shell.openExternal so Chrome opens the pairing page.
    const openExternal = jest.fn().mockResolvedValue(undefined);
    (window as unknown as { api?: unknown }).api = {
      shell: { openExternal }
    };
    renderMenu();
    await user.click(
      screen.getByRole("button", { name: /Connect extension/i })
    );
    await waitFor(() => {
      expect(openExternal).toHaveBeenCalledWith(SAMPLE_PAIR_INFO.pairUrl);
    });
  });

  it("exposes copyable Server URL and Pairing token inside the collapsible Manual pairing section", async () => {
    const user = userEvent.setup();
    const writeText = jest.fn().mockResolvedValue(undefined);
    (window as unknown as { api?: unknown }).api = {
      clipboard: { writeText }
    };
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: false,
        hostInstalled: false,
        distExists: false,
        distPath: "",
        connectedVersion: null,
        bundledVersion: "3.0.0",
        updateAvailable: false,
        versionMismatch: null,
        transport: null
      }
    });

    renderMenu();

    expect(screen.queryByText(SAMPLE_PAIR_INFO.token)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Manual pairing/i }));

    expect(screen.getByText(SAMPLE_PAIR_INFO.wsUrl)).toBeInTheDocument();
    expect(screen.getByText(SAMPLE_PAIR_INFO.token)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Copy server URL/i }));
    expect(writeText).toHaveBeenCalledWith(SAMPLE_PAIR_INFO.wsUrl);

    await user.click(
      screen.getByRole("button", { name: /Copy pairing token/i })
    );
    expect(writeText).toHaveBeenCalledWith(SAMPLE_PAIR_INFO.token);
  });

  it("shows amber Update available pill, version details, and auto-expanded reload steps when outdated", async () => {
    const user = userEvent.setup();
    const install = jest.fn();
    mockUseInstallExtensionHost.mockReturnValue({
      install,
      isInstalling: false,
      error: null
    });
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: true,
        hostInstalled: true,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: "2.2.0",
        bundledVersion: "3.0.0",
        updateAvailable: true,
        versionMismatch: "outdated",
        transport: "native"
      }
    });

    renderMenu();

    const pill = screen.getByText("Update available");
    expect(pill).toBeInTheDocument();
    expect(pill.closest(".nt-chip")).toHaveAttribute("data-nt-tone", "warning");
    expect(screen.queryByText("Extension connected")).not.toBeInTheDocument();
    expect(
      screen.getByText("Extension v2.2.0 connected · v3.0.0 is available")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Setup & reinstall steps/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Open chrome:\/\/extensions in Chrome\./i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Click the reload icon on the NodeTool extension/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download extension/i })
    ).toHaveClass("MuiButton-contained");

    // Legacy native-bridge repair stays tucked inside Developer details for native transport users.
    expect(
      screen.queryByRole("button", { name: /Repair native bridge/i })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Developer details/i }));
    await user.click(
      screen.getByRole("button", { name: /Repair native bridge/i })
    );
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("names legacy pre-handshake builds clearly when connectedVersion is null", () => {
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: true,
        hostInstalled: true,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: null,
        bundledVersion: "3.0.0",
        updateAvailable: true,
        versionMismatch: "legacy",
        transport: "native"
      }
    });

    renderMenu();

    expect(screen.getByText("Update available")).toBeInTheDocument();
    expect(
      screen.getByText("Older extension connected · v3.0.0 is available")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download extension/i })
    ).toHaveClass("MuiButton-contained");
  });

  it("shows amber Version mismatch pill and guidance when the connected extension is ahead of NodeTool", () => {
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: true,
        hostInstalled: false,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: "3.1.0",
        bundledVersion: "3.0.0",
        updateAvailable: false,
        versionMismatch: "ahead",
        transport: "websocket"
      }
    });

    renderMenu();

    const pill = screen.getByText("Version mismatch");
    expect(pill).toBeInTheDocument();
    expect(pill.closest(".nt-chip")).toHaveAttribute("data-nt-tone", "warning");
    expect(screen.queryByText("Extension connected")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Extension v3.1.0 is newer than this NodeTool build (v3.0.0)"
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Update NodeTool to match your Chrome extension/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download extension/i })
    ).toHaveClass("MuiButton-contained");
  });

  it("shows amber Reconnect required pill with primary Connect extension CTA and tucked Repair native bridge when host is outdated", async () => {
    const user = userEvent.setup();
    const install = jest.fn();
    mockUseInstallExtensionHost.mockReturnValue({
      install,
      isInstalling: false,
      error: null
    });
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: true,
        hostInstalled: true,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist",
        connectedVersion: null,
        bundledVersion: "3.0.0",
        updateAvailable: true,
        versionMismatch: "host_outdated",
        transport: "native"
      }
    });

    renderMenu();

    const pill = screen.getByText("Reconnect required");
    expect(pill).toBeInTheDocument();
    expect(pill.closest(".nt-chip")).toHaveAttribute("data-nt-tone", "warning");
    expect(screen.queryByText("Extension connected")).not.toBeInTheDocument();
    expect(
      screen.getByText("Browser bridge is running an older host process")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect extension/i })
    ).toHaveClass("MuiButton-contained");

    await user.click(screen.getByRole("button", { name: /Developer details/i }));
    await user.click(
      screen.getByRole("button", { name: /Repair native bridge/i })
    );
    expect(install).toHaveBeenCalledTimes(1);
  });
});
