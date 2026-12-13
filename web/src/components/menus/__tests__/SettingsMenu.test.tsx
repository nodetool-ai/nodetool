import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { useBugReportStore } from "../../../stores/BugReportStore";
import { tabHasMatches } from "../settingsSearch";
import type { AppUpdateIpcResult, AppUpdateState } from "../../../window";

let mockIsElectron = false;

jest.mock("../../../lib/env", () => ({
  isLocalhost: true,
  get isElectron() {
    return mockIsElectron;
  }
}));

jest.mock("../../../lib/cloud/cloudWindow", () => ({
  isCloudWindow: () => {
    const cloudWindow = window.api?.cloud?.window;
    return Boolean(cloudWindow && cloudWindow.server && cloudWindow.account);
  }
}));

jest.mock("../RemoteSettingsMenu", () => ({
  __esModule: true,
  default: () => <div>remote settings</div>,
  getDisplayedSettingGroups: () => []
}));
jest.mock("../FoldersSettingsMenu", () => ({
  __esModule: true,
  default: () => <div>folders settings</div>
}));
jest.mock("../AboutMenu", () => ({
  __esModule: true,
  default: () => <div>about menu</div>
}));
jest.mock("../APIKeysTab", () => ({
  APIKeysTabContent: ({ searchTerm }: { searchTerm?: string }) => (
    <div>providers {searchTerm}</div>
  ),
  SecurityNotice: () => null
}));
jest.mock("../DefaultModelsMenu", () => ({
  __esModule: true,
  default: () => <div>default models</div>
}));
jest.mock("../MCPSettingsMenu", () => ({
  __esModule: true,
  default: () => <div>mcp settings</div>
}));
jest.mock("../BrowserExtensionSettingsMenu", () => ({
  __esModule: true,
  default: () => <div>browser extension</div>
}));
jest.mock("../VaultsSettings", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../settings/ConnectedAccountsSettings", () => ({
  __esModule: true,
  default: () => <div>connected accounts</div>
}));
jest.mock("../../settings/StorageHistorySettings", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../ServerNumberSetting", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../../stores/useAuth", () => ({
  __esModule: true,
  default: (selector: (state: { session: null }) => unknown) =>
    selector({ session: null })
}));
jest.mock("../../../stores/RemoteSettingStore", () => ({
  __esModule: true,
  default: (selector: (state: { settings: unknown[] }) => unknown) =>
    selector({ settings: [] })
}));
jest.mock("../../../stores/SecretsStore", () => ({
  __esModule: true,
  default: Object.assign(
    (selector: (state: { secrets: unknown[] }) => unknown) =>
      selector({ secrets: [] }),
    { subscribe: () => () => undefined }
  )
}));
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: (selector: (state: { addNotification: jest.Mock }) => unknown) =>
    selector({ addNotification: jest.fn() })
}));

const mockSetMode = jest.fn();
jest.mock("@mui/material/styles", () => ({
  ...jest.requireActual("@mui/material/styles"),
  useColorScheme: () => ({
    mode: "dark",
    systemMode: "dark",
    setMode: mockSetMode
  })
}));

import SettingsPage from "../SettingsMenu";

const renderSettings = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ThemeProvider theme={mockTheme}>
        <SettingsPage />
      </ThemeProvider>
    </QueryClientProvider>
  );

describe("SettingsPage", () => {
  beforeEach(() => {
    mockIsElectron = false;
    useSettingsPageStore.setState({ section: "general" });
    useBugReportStore.getState().close();
    class FakeIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    global.IntersectionObserver =
      FakeIntersectionObserver as unknown as typeof IntersectionObserver;
  });

  it("puts one search field in the header", () => {
    renderSettings();
    expect(
      screen.getByRole("textbox", { name: "Search settings" })
    ).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText("Search providers")
    ).not.toBeInTheDocument();
  });

  it("keeps the query when switching tabs", async () => {
    const user = userEvent.setup();
    renderSettings();
    const search = screen.getByRole("textbox", { name: "Search settings" });
    await user.type(search, "openai");
    await user.click(screen.getByRole("tab", { name: "Models & providers" }));
    expect(search).toHaveValue("openai");
    expect(screen.getByText("providers openai")).toBeInTheDocument();
  });

  it("points to Providers when a provider name is typed on General", async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.type(
      screen.getByRole("textbox", { name: "Search settings" }),
      "openai"
    );
    expect(screen.getByText("No matches in General.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Models & providers" })
    ).toBeInTheDocument();
  });

  // UX research study 2: people looking for a way to make the app easier to
  // read opened Appearance and found only the time format.
  it("lets people choose the theme under Appearance", async () => {
    const user = userEvent.setup();
    renderSettings();
    const theme = screen.getByRole("combobox", { name: "Theme" });
    expect(theme).toHaveTextContent("Dark");
    await user.click(theme);
    await user.click(screen.getByRole("option", { name: "Light" }));
    expect(mockSetMode).toHaveBeenCalledWith("light");
  });

  // UX research study 2: people asked for larger text to read the app.
  it("lets people pick a text size under Appearance", async () => {
    const user = userEvent.setup();
    useSettingsStore.getState().setTextSize("default");
    renderSettings();
    const textSize = screen.getByRole("combobox", { name: "Text size" });
    expect(textSize).toHaveTextContent("Default");
    await user.click(textSize);
    await user.click(screen.getByRole("option", { name: "Larger" }));
    expect(useSettingsStore.getState().settings.textSize).toBe("larger");
  });

  // Issue #6757: a calmer middle ground between near-black and white.
  it("lets people pick a soft contrast under Appearance", async () => {
    const user = userEvent.setup();
    useSettingsStore.getState().setThemeContrast("standard");
    renderSettings();
    const contrast = screen.getByRole("combobox", { name: "Contrast" });
    expect(contrast).toHaveTextContent("Standard");
    await user.click(contrast);
    await user.click(screen.getByRole("option", { name: "Soft" }));
    expect(useSettingsStore.getState().settings.themeContrast).toBe("soft");
  });

  it("finds the text size setting by searching for font size", async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.type(screen.getByRole("textbox", { name: /search/i }), "font size");
    expect(screen.getByRole("combobox", { name: "Text size" })).toBeVisible();
  });

  it("lists only sections that match the search in the sidebar", async () => {
    // jsdom has no layout, so model CSS-hidden sections via checkVisibility.
    const original = HTMLElement.prototype.checkVisibility;
    HTMLElement.prototype.checkVisibility = function checkVisibility(
      this: HTMLElement
    ) {
      const section = this.closest(".settings-section");
      return !section || section.querySelector(".settings-item") !== null;
    };
    try {
      const user = userEvent.setup();
      renderSettings();
      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      expect(
        within(sidebar).getByRole("button", { name: "Execution" })
      ).toBeInTheDocument();

      await user.type(
        screen.getByRole("textbox", { name: "Search settings" }),
        "grid snap"
      );

      expect(
        within(sidebar).getByRole("button", { name: "Canvas & navigation" })
      ).toBeInTheDocument();
      expect(
        within(sidebar).queryByRole("button", { name: "Execution" })
      ).not.toBeInTheDocument();

      await user.clear(
        screen.getByRole("textbox", { name: "Search settings" })
      );
      expect(
        within(sidebar).getByRole("button", { name: "Execution" })
      ).toBeInTheDocument();
    } finally {
      HTMLElement.prototype.checkVisibility = original;
    }
  });

  it("checks for desktop updates and installs ready updates from Settings", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    const originalApi = window.api;
    const checkForUpdates = jest.fn<
      Promise<AppUpdateIpcResult<AppUpdateState>>,
      []
    >().mockResolvedValue({
      ok: true,
      data: {
        status: "up-to-date",
        revision: 2,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true
      }
    });
    const restartAndInstall = jest
      .fn<Promise<AppUpdateIpcResult<void>>, []>()
      .mockResolvedValue({ ok: true, data: undefined });
    let listener: ((state: AppUpdateState) => void) | null = null;

    window.api = {
      ...originalApi,
      settings: {
        getCloseBehavior: jest.fn().mockResolvedValue("ask"),
        setCloseBehavior: jest.fn().mockResolvedValue(undefined),
        getSystemInfo: jest.fn(),
        getAutoUpdates: jest.fn().mockResolvedValue(false),
        setAutoUpdates: jest.fn().mockResolvedValue(undefined),
        getUpdateChannel: jest.fn().mockResolvedValue("latest"),
        setUpdateChannel: jest.fn().mockResolvedValue("latest")
      },
      updates: {
        getState: jest.fn().mockResolvedValue({
          ok: true,
          data: {
            status: "idle",
            revision: 1,
            currentVersion: "0.8.21",
            channel: "latest"
          }
        }),
        checkForUpdates,
        onStateChange: jest.fn((cb: (state: AppUpdateState) => void) => {
          listener = cb;
          return () => {};
        }),
        onAvailable: jest.fn(() => () => {}),
        restartAndInstall
      }
    } as unknown as Window["api"];

    try {
      renderSettings();
      const checkBtn = await screen.findByRole("button", {
        name: "Check for updates"
      });
      await user.click(checkBtn);
      expect(checkForUpdates).toHaveBeenCalledTimes(1);
      expect(
        await screen.findByText("NodeTool 0.8.21 is up to date.")
      ).toBeInTheDocument();

      act(() => {
        listener?.({
          status: "downloaded",
          revision: 3,
          currentVersion: "0.8.21",
          channel: "latest",
          version: "0.8.24",
          percent: 100
        });
      });
      const restartBtn = await screen.findByRole("button", {
        name: "Restart to update"
      });
      await user.click(restartBtn);
      expect(restartAndInstall).toHaveBeenCalledTimes(1);

      act(() => {
        listener?.({
          status: "installing",
          revision: 4,
          currentVersion: "0.8.21",
          channel: "latest",
          version: "0.8.24"
        });
      });
      expect(
        screen.getByRole("button", { name: "Installing…" })
      ).toBeDisabled();
    } finally {
      window.api = originalApi;
    }
  });

  it("matches check for updates and software update in Settings search on General and from other tabs (R18)", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    const originalApi = window.api;
    window.api = {
      ...originalApi,
      settings: {
        getCloseBehavior: jest.fn().mockResolvedValue("ask"),
        setCloseBehavior: jest.fn().mockResolvedValue(undefined),
        getSystemInfo: jest.fn(),
        getAutoUpdates: jest.fn().mockResolvedValue(false),
        setAutoUpdates: jest.fn().mockResolvedValue(undefined),
        getUpdateChannel: jest.fn().mockResolvedValue("latest"),
        setUpdateChannel: jest.fn().mockResolvedValue("latest")
      },
      updates: {
        getState: jest.fn().mockResolvedValue({
          ok: true,
          data: {
            status: "idle",
            revision: 1,
            currentVersion: "0.8.21",
            channel: "latest"
          }
        }),
        checkForUpdates: jest.fn(),
        onStateChange: jest.fn(() => () => {}),
        onAvailable: jest.fn(() => () => {}),
        restartAndInstall: jest.fn()
      }
    } as unknown as Window["api"];

    expect(
      tabHasMatches("general", "check for updates", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      tabHasMatches("general", "software update", {
        includeDesktopUpdates: true
      })
    ).toBe(true);

    try {
      renderSettings();
      const search = screen.getByRole("textbox", { name: "Search settings" });

      await user.type(search, "check for updates");
      expect(
        screen.queryByText("No matches in General.")
      ).not.toBeInTheDocument();
      expect(
        await screen.findByRole("button", { name: "Check for updates" })
      ).toBeVisible();

      await user.clear(search);
      await user.type(search, "software update");
      expect(
        screen.queryByText("No matches in General.")
      ).not.toBeInTheDocument();
      expect(screen.getByText("Software update")).toBeVisible();

      // From another tab, General is offered as a matching destination.
      await user.click(screen.getByRole("tab", { name: "About" }));
      expect(
        screen.getByRole("button", { name: "General" })
      ).toBeInTheDocument();

      await user.clear(search);
      await user.type(search, "check for updates");
      expect(
        screen.getByRole("button", { name: "General" })
      ).toBeInTheDocument();
    } finally {
      window.api = originalApi;
    }
  });

  it("shows localized categorized errors with Retry, Download, and Report in Settings without raw state.error (R20)", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    const originalApi = window.api;
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const checkForUpdates = jest.fn().mockResolvedValue({
      ok: false,
      error: "ERR_IPC_CHANNEL_BROKEN: internal raw detail",
      code: "ipc"
    });
    const openExternal = jest.fn().mockResolvedValue(undefined);

    window.api = {
      ...originalApi,
      settings: {
        getCloseBehavior: jest.fn().mockResolvedValue("ask"),
        setCloseBehavior: jest.fn().mockResolvedValue(undefined),
        getSystemInfo: jest.fn(),
        getAutoUpdates: jest.fn().mockResolvedValue(false),
        setAutoUpdates: jest.fn().mockResolvedValue(undefined),
        getUpdateChannel: jest.fn().mockResolvedValue("latest"),
        setUpdateChannel: jest.fn().mockResolvedValue("latest")
      },
      updates: {
        getState: jest.fn().mockResolvedValue({
          ok: true,
          data: {
            status: "idle",
            revision: 1,
            currentVersion: "0.8.21",
            channel: "latest"
          }
        }),
        checkForUpdates,
        onStateChange: jest.fn(() => () => {}),
        onAvailable: jest.fn(() => () => {}),
        restartAndInstall: jest.fn()
      },
      shell: {
        showItemInFolder: jest.fn(),
        openPath: jest.fn(),
        openExternal,
        beep: jest.fn()
      }
    } as unknown as Window["api"];

    try {
      renderSettings();
      await user.click(
        await screen.findByRole("button", { name: "Check for updates" })
      );

      expect(
        await screen.findByText(
          "Could not communicate with the desktop updater. Restart NodeTool and try again, or download the latest release from GitHub."
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/ERR_IPC_CHANNEL_BROKEN/)
      ).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Report" }));
      expect(useBugReportStore.getState().context?.errorText).toContain(
        "ERR_IPC_CHANNEL_BROKEN"
      );

      await user.click(
        screen.getByRole("button", { name: "Download from GitHub" })
      );
      expect(openExternal).toHaveBeenCalledWith(
        "https://github.com/nodetool-ai/nodetool/releases"
      );

      await user.click(screen.getByRole("button", { name: "Check again" }));
      expect(checkForUpdates).toHaveBeenCalledTimes(2);
    } finally {
      window.api = originalApi;
      consoleErrorSpy.mockRestore();
      useBugReportStore.getState().close();
    }
  });

  it("hides desktop update settings and controls in cloud windows even if preload exposes methods (R16, N6)", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    const originalApi = window.api;
    const getAutoUpdates = jest.fn().mockResolvedValue(true);
    const getUpdateChannel = jest.fn().mockResolvedValue("latest");
    const getState = jest.fn();

    window.api = {
      ...originalApi,
      cloud: {
        window: { server: "https://cloud.nodetool.ai", account: "acct-1" }
      },
      settings: {
        getCloseBehavior: jest.fn().mockResolvedValue("ask"),
        setCloseBehavior: jest.fn().mockResolvedValue(undefined),
        getSystemInfo: jest.fn(),
        getAutoUpdates,
        setAutoUpdates: jest.fn().mockResolvedValue(undefined),
        getUpdateChannel,
        setUpdateChannel: jest.fn().mockResolvedValue("latest")
      },
      updates: {
        getState,
        checkForUpdates: jest.fn(),
        onStateChange: jest.fn(() => () => {}),
        onAvailable: jest.fn(() => () => {}),
        restartAndInstall: jest.fn()
      }
    } as unknown as Window["api"];

    try {
      renderSettings();
      expect(screen.queryByText("Automatic updates")).not.toBeInTheDocument();
      expect(screen.queryByText("Update channel")).not.toBeInTheDocument();
      expect(screen.queryByText("Software update")).not.toBeInTheDocument();
      expect(getAutoUpdates).not.toHaveBeenCalled();
      expect(getUpdateChannel).not.toHaveBeenCalled();
      expect(getState).not.toHaveBeenCalled();

      // Search in cloud windows must not advertise General for unavailable update rows.
      const search = screen.getByRole("textbox", { name: "Search settings" });
      await user.type(search, "software update");
      expect(screen.getByText("No matches in General.")).toBeInTheDocument();

      await user.click(screen.getByRole("tab", { name: "About" }));
      expect(
        screen.queryByRole("button", { name: "General" })
      ).not.toBeInTheDocument();
    } finally {
      window.api = originalApi;
    }
  });

  it("does not advertise General for desktop update searches in browser sessions (N6)", async () => {
    const user = userEvent.setup();
    mockIsElectron = false;

    renderSettings();
    const search = screen.getByRole("textbox", { name: "Search settings" });
    await user.type(search, "software update");
    expect(screen.getByText("No matches in General.")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "About" }));
    expect(
      screen.queryByRole("button", { name: "General" })
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "check for updates");
    expect(
      screen.queryByRole("button", { name: "General" })
    ).not.toBeInTheDocument();
  });
});
