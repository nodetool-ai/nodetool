import { act, render, screen, waitFor, within } from "@testing-library/react";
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
let mockCloudProfile = false;
let mockRestFetchImpl: (input: string) => Promise<Response> = async () =>
  ({
    ok: true,
    json: async () => ({ tokens: [] })
  }) as Response;
let lastApiKeysTabProps: {
  searchTerm?: string;
  activeAnchor?: string | null;
  connectedExcludedProviderKeys?: readonly string[];
} = {};
let mockRemoteSettings: Array<{
  package_name: string;
  env_var: string;
  group: string;
  description: string;
  is_secret: boolean;
}> = [];
let mockRemoteSettingGroups: Array<{ id: string; label: string }> = [];

jest.mock("../../../lib/env", () => ({
  isLocalhost: true,
  get isElectron() {
    return mockIsElectron;
  }
}));

jest.mock("../../../lib/runtimeConfig", () => ({
  ...jest.requireActual("../../../lib/runtimeConfig"),
  isCloudProfile: () => mockCloudProfile
}));

jest.mock("../../../lib/rest-fetch", () => ({
  restFetch: (input: string) => mockRestFetchImpl(input)
}));

jest.mock("../../../lib/cloud/cloudWindow", () => ({
  isCloudWindow: () => {
    const cloudWindow = window.api?.cloud?.window;
    return Boolean(cloudWindow && cloudWindow.server && cloudWindow.account);
  }
}));

jest.mock("../RemoteSettingsMenu", () => ({
  __esModule: true,
  default: ({
    only,
    exclude
  }: {
    only?: ReadonlyArray<string>;
    exclude?: ReadonlyArray<string>;
  }) => {
    const groups = mockRemoteSettingGroups.filter((group) => {
      if (only) {
        return only.includes(group.id);
      }
      if (exclude) {
        return !exclude.includes(group.id);
      }
      return true;
    });
    return (
      <div>
        {groups.map((group) => (
          <div key={group.id} className="settings-section">
            <h2 id={group.id} className="settings-heading">
              {group.label}
            </h2>
          </div>
        ))}
        remote settings
      </div>
    );
  },
  getDisplayedSettingGroups: (
    _settings: unknown[],
    exclude: ReadonlyArray<string> = []
  ) => mockRemoteSettingGroups.filter((group) => !exclude.includes(group.id))
}));
jest.mock("../../workers/WorkersPanel", () => ({
  __esModule: true,
  default: () => <div>workers panel</div>
}));
jest.mock("../FoldersSettingsMenu", () => ({
  __esModule: true,
  default: () => <div>folders settings</div>
}));
jest.mock("../AboutMenu", () => ({
  __esModule: true,
  default: () => (
    <div>
      <h3 id="application" className="settings-heading">
        Application
      </h3>
      <h3 id="operating-system" className="settings-heading">
        Operating system
      </h3>
      <h3 id="links" className="settings-heading">
        Links
      </h3>
    </div>
  )
}));
jest.mock("../APIKeysTab", () => ({
  APIKeysTabContent: ({
    searchTerm,
    activeAnchor,
    connectedExcludedProviderKeys
  }: {
    searchTerm?: string;
    activeAnchor?: string | null;
    connectedExcludedProviderKeys?: readonly string[];
  }) => {
    lastApiKeysTabProps = {
      searchTerm,
      activeAnchor,
      connectedExcludedProviderKeys
    };
    return (
      <div>
        <h2 id="connected-providers" className="settings-heading">
          Connected providers
        </h2>
        <h2 id="default-models" className="settings-heading">
          Default models
        </h2>
        providers {searchTerm} {activeAnchor ?? ""}
      </div>
    );
  },
  SecurityNotice: () => null
}));
jest.mock("../CustomProvidersSection", () => ({
  CustomProvidersSection: () => (
    <div className="settings-section">
      <h2 id="custom-providers" className="settings-heading">
        Custom endpoints
      </h2>
    </div>
  )
}));
jest.mock("../DefaultModelsMenu", () => ({
  __esModule: true,
  default: () => <div>default models</div>
}));
jest.mock("../MCPSettingsMenu", () => ({
  __esModule: true,
  default: () => (
    <div>
      <h3 id="agent-access" className="settings-heading">
        Agent access
      </h3>
      <h3 id="external-mcp-servers" className="settings-heading">
        External MCP servers
      </h3>
      mcp settings
    </div>
  )
}));
jest.mock("../../settings/ToolPermissionsSettings", () => ({
  __esModule: true,
  default: () => (
    <div className="settings-section">
      <h2 id="tool-permissions" className="settings-heading">
        Tool permissions
      </h2>
      tool permissions
    </div>
  )
}));
jest.mock("../BrowserExtensionSettingsMenu", () => ({
  __esModule: true,
  default: () => <div>browser extension</div>
}));
jest.mock("../../settings/ConnectedAccountsSettings", () => ({
  __esModule: true,
  default: () => <div>connected accounts</div>
}));
jest.mock("../../settings/StorageHistorySettings", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../ServerNumberSetting", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../stores/useAuth", () => ({
  __esModule: true,
  default: (selector: (state: { session: null }) => unknown) =>
    selector({ session: null })
}));
jest.mock("../../../stores/RemoteSettingStore", () => ({
  __esModule: true,
  default: (selector: (state: { settings: unknown[] }) => unknown) =>
    selector({ settings: mockRemoteSettings })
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
  useNotificationStore: (
    selector: (state: { addNotification: jest.Mock }) => unknown
  ) => selector({ addNotification: jest.fn() })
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
    mockCloudProfile = false;
    lastApiKeysTabProps = {};
    mockRestFetchImpl = async () =>
      ({
        ok: true,
        json: async () => ({ tokens: [] })
      }) as Response;
    mockRemoteSettings = [];
    mockRemoteSettingGroups = [];
    useSettingsPageStore.setState({
      section: "general",
      anchor: null,
      anchorRequestId: 0
    });
    useBugReportStore.getState().close();
  });

  it("renders unified left navigation rail in priority order, separates Developer destinations, and hides Account & access when inapplicable", () => {
    useSettingsPageStore.setState({ section: "providers" });
    renderSettings();
    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    const destinationButtons = Array.from(
      sidebar.querySelectorAll<HTMLButtonElement>(".settings-nav-destination")
    );
    expect(destinationButtons.map((btn) => btn.textContent)).toEqual([
      "Models & providers",
      "General",
      "Connections & services",
      "Privacy",
      "About & updates",
      "Agents & tools"
    ]);
    const developerGroup = within(sidebar).getByRole("group", {
      name: "Developer"
    });
    expect(
      within(developerGroup).getByRole("button", { name: "Agents & tools" })
    ).toBeInTheDocument();
    // Models & providers has nested anchors in the rail.
    expect(
      within(sidebar).getByRole("button", { name: "Connected providers" })
    ).toBeInTheDocument();
    expect(
      within(sidebar).getByRole("button", { name: "Default models" })
    ).toBeInTheDocument();
  });

  it("places search inside the Settings rail without a separate top header bar and groups Advanced", async () => {
    const user = userEvent.setup();
    useSettingsPageStore.setState({ section: "providers" });
    const { container } = renderSettings();
    expect(container.querySelector(".settings-page-header")).toBeNull();
    const rail = container.querySelector(".settings-rail") as HTMLElement;
    expect(rail).not.toBeNull();
    expect(
      within(rail).getByRole("textbox", { name: "Search settings" })
    ).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText("Search providers")
    ).not.toBeInTheDocument();

    // Custom endpoints stays grouped under Advanced in the rail until opened.
    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    expect(
      within(sidebar).queryByRole("button", { name: "Custom endpoints" })
    ).not.toBeInTheDocument();
    const advancedBtn = within(sidebar).getByRole("button", {
      name: "Advanced"
    });
    await user.click(advancedBtn);
    expect(
      within(sidebar).getByRole("button", { name: "Custom endpoints" })
    ).toBeInTheDocument();
  });

  it("keeps the query when switching destinations and resets scrollTop to 0", async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();
    const scrollHost = container.querySelector(
      ".settings-content"
    ) as HTMLDivElement;
    const scrollTo = jest.fn();
    scrollHost.scrollTo = scrollTo;

    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    const search = screen.getByRole("textbox", { name: "Search settings" });
    await user.type(search, "openai");
    await user.click(
      within(sidebar).getByRole("button", { name: "Models & providers" })
    );

    expect(search).toHaveValue("openai");
    expect(screen.getByText(/providers openai/)).toBeInTheDocument();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });

  it("points to Models & providers when a provider name is typed on General", async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.type(
      screen.getByRole("textbox", { name: "Search settings" }),
      "openai"
    );
    expect(screen.getByText("No matches in General.")).toBeInTheDocument();
    expect(
      within(screen.getByRole("status")).getByRole("button", {
        name: "Models & providers"
      })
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

  it("promotes Autosave controls out of Advanced on General", () => {
    renderSettings();
    expect(screen.getByText("Enable autosave")).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: "Autosave interval (minutes)" })
    ).toBeVisible();
  });

  it("finds the text size setting by searching for font size", async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.type(
      screen.getByRole("textbox", { name: /search/i }),
      "font size"
    );
    expect(screen.getByRole("combobox", { name: "Text size" })).toBeVisible();
  });

  it("lists only sections that match the search in the sidebar and auto-expands General Advanced on match", async () => {
    // jsdom has no layout, so model CSS-hidden sections via checkVisibility.
    const original = HTMLElement.prototype.checkVisibility;
    HTMLElement.prototype.checkVisibility = function checkVisibility(
      this: HTMLElement
    ) {
      const section = this.closest(".settings-section");
      return (
        !section ||
        section.classList.contains("settings-section--custom") ||
        section.querySelector(".settings-item") !== null
      );
    };
    try {
      const user = userEvent.setup();
      renderSettings();
      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      expect(
        within(sidebar).getByRole("button", { name: "Storage & history" })
      ).toBeInTheDocument();
      expect(
        within(sidebar).getByRole("button", { name: "Advanced" })
      ).toBeInTheDocument();
      expect(
        within(sidebar).queryByRole("button", { name: "Execution" })
      ).not.toBeInTheDocument();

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
        within(sidebar).getByRole("button", { name: "Advanced" })
      ).toBeInTheDocument();
      expect(
        within(sidebar).queryByRole("button", { name: "Execution" })
      ).not.toBeInTheDocument();
    } finally {
      HTMLElement.prototype.checkVisibility = original;
    }
  });

  it("collapses General Advanced by default and auto-expands it on search match", async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();

    const generalPanel = container.querySelector(
      "#settings-tabpanel-general"
    ) as HTMLElement;
    expect(generalPanel.querySelector("#storage-history")).not.toBeNull();
    expect(
      generalPanel.querySelector(".settings-advanced #storage-history")
    ).toBeNull();
    expect(
      generalPanel.querySelector(".settings-advanced #editor")
    ).not.toBeNull();
    expect(
      generalPanel.querySelector(".settings-advanced #canvas-navigation")
    ).not.toBeNull();
    expect(
      generalPanel.querySelector(".settings-advanced #execution")
    ).not.toBeNull();

    const advancedToggle = within(generalPanel).getByRole("button", {
      name: "Advanced"
    });
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");

    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    expect(
      within(sidebar).getByRole("button", { name: "Storage & history" })
    ).toBeInTheDocument();
    expect(
      within(sidebar).queryByRole("button", { name: "Editor" })
    ).not.toBeInTheDocument();

    // Searching a primary setting keeps Advanced collapsed; searching an Advanced setting auto-expands it.
    const search = screen.getByRole("textbox", { name: "Search settings" });
    await user.type(search, "theme");
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");

    await user.clear(search);
    await user.type(search, "webcodecs");
    expect(advancedToggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText("Decode timeline preview with WebCodecs")
    ).toBeVisible();

    await user.clear(search);
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");
  });

  it("collapses Integrations Advanced (including Rented GPUs) by default and auto-expands on search match", async () => {
    const user = userEvent.setup();
    mockRemoteSettingGroups = [
      { id: "search-provider", label: "Search provider" },
      { id: "observability", label: "Observability" },
      { id: "data-and-storage", label: "Data & storage" },
      { id: "other", label: "Other" }
    ];
    mockRemoteSettings = [
      {
        package_name: "nodetool",
        env_var: "CUSTOM_METRICS_TOKEN",
        group: "Observability",
        description: "Custom telemetry sink",
        is_secret: false
      }
    ];
    useSettingsPageStore.setState({ section: "integrations" });
    const { container } = renderSettings();

    const panel = container.querySelector(
      "#settings-tabpanel-integrations"
    ) as HTMLElement;
    // User-facing connections stay up front; infrastructure groups live inside Advanced.
    expect(panel.querySelector("#connected-accounts")).not.toBeNull();
    expect(panel.querySelector("#browser-extension")).not.toBeNull();
    expect(panel.querySelector("#folders")).not.toBeNull();
    expect(panel.querySelector(".settings-advanced #folders")).toBeNull();
    expect(
      panel.querySelector(".settings-advanced #rented-gpus")
    ).not.toBeNull();
    expect(
      panel.querySelector(".settings-advanced #observability")
    ).not.toBeNull();
    expect(
      panel.querySelector(".settings-advanced #data-and-storage")
    ).not.toBeNull();
    expect(panel.querySelector(".settings-advanced #other")).not.toBeNull();

    const advancedToggle = within(panel).getByRole("button", {
      name: "Advanced"
    });
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");

    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    expect(
      within(sidebar).getByRole("button", { name: "Folders" })
    ).toBeInTheDocument();
    expect(
      within(sidebar).queryByRole("button", { name: "Rented GPUs" })
    ).not.toBeInTheDocument();

    // Searching a primary integration keeps Advanced collapsed.
    const search = screen.getByRole("textbox", { name: "Search settings" });
    await user.type(search, "folders");
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");

    // Searching Rented GPUs auto-expands Advanced.
    await user.clear(search);
    await user.type(search, "runpod");
    expect(advancedToggle).toHaveAttribute("aria-expanded", "true");

    // Searching a dynamic remote setting inside Observability auto-expands Advanced.
    await user.clear(search);
    await user.type(search, "custom_metrics_token");
    expect(advancedToggle).toHaveAttribute("aria-expanded", "true");

    await user.clear(search);
    expect(advancedToggle).toHaveAttribute("aria-expanded", "false");
  });

  it("auto-expands General and Integrations Advanced on deep-link anchors", () => {
    mockRemoteSettingGroups = [
      { id: "observability", label: "Observability" }
    ];
    useSettingsPageStore.getState().navigateTo("general", "execution");
    const { container } = renderSettings();

    const generalPanel = container.querySelector(
      "#settings-tabpanel-general"
    ) as HTMLElement;
    expect(
      within(generalPanel).getByRole("button", { name: "Advanced" })
    ).toHaveAttribute("aria-expanded", "true");
    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    expect(
      within(sidebar).getByRole("button", { name: "Execution" })
    ).toBeInTheDocument();

    // Deep-link into Integrations > Advanced (Rented GPUs).
    act(() => {
      useSettingsPageStore.getState().navigateTo("integrations", "rented-gpus");
    });
    const integrationsPanel = container.querySelector(
      "#settings-tabpanel-integrations"
    ) as HTMLElement;
    expect(
      within(integrationsPanel).getByRole("button", { name: "Advanced" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      within(sidebar).getByRole("button", { name: "Rented GPUs" })
    ).toBeInTheDocument();
  });

  it("shows zero dead About links in browser mode", () => {
    useSettingsPageStore.setState({ section: "about" });
    renderSettings();
    const sidebar = screen.getByRole("navigation", {
      name: "Settings sections"
    });
    expect(
      within(sidebar).getByRole("button", { name: "Application" })
    ).toBeInTheDocument();
    expect(
      within(sidebar).getByRole("button", { name: "Operating system" })
    ).toBeInTheDocument();
    expect(
      within(sidebar).getByRole("button", { name: "Links" })
    ).toBeInTheDocument();
    expect(
      within(sidebar).queryByRole("button", { name: "Features & versions" })
    ).not.toBeInTheDocument();
    expect(
      within(sidebar).queryByRole("button", { name: "Installation paths" })
    ).not.toBeInTheDocument();
    // Browser mode About intro does not promise desktop app updates.
    expect(screen.queryByText(/update the desktop app/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/copy system details for support/i)
    ).toBeInTheDocument();
  });

  it("checks for desktop updates and installs ready updates from About & updates", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    useSettingsPageStore.setState({ section: "about" });
    const originalApi = window.api;
    const checkForUpdates = jest
      .fn<Promise<AppUpdateIpcResult<AppUpdateState>>, []>()
      .mockResolvedValue({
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

  it("matches check for updates and software update in Settings search on About & updates and from other destinations (R18)", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    useSettingsPageStore.setState({ section: "about" });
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
      tabHasMatches("about", "check for updates", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      tabHasMatches("about", "software update", {
        includeDesktopUpdates: true
      })
    ).toBe(true);

    try {
      renderSettings();
      const search = screen.getByRole("textbox", { name: "Search settings" });

      await user.type(search, "check for updates");
      expect(
        screen.queryByText("No matches in About & updates.")
      ).not.toBeInTheDocument();
      expect(
        await screen.findByRole("button", { name: "Check for updates" })
      ).toBeVisible();

      await user.clear(search);
      await user.type(search, "software update");
      expect(
        screen.queryByText("No matches in About & updates.")
      ).not.toBeInTheDocument();
      expect(screen.getByText("Software update")).toBeVisible();

      // From another destination, About & updates is offered as a matching destination.
      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      await user.click(within(sidebar).getByRole("button", { name: "General" }));
      expect(
        within(screen.getByRole("status")).getByRole("button", {
          name: "About & updates"
        })
      ).toBeInTheDocument();

      await user.clear(search);
      await user.type(search, "check for updates");
      expect(
        within(screen.getByRole("status")).getByRole("button", {
          name: "About & updates"
        })
      ).toBeInTheDocument();
    } finally {
      window.api = originalApi;
    }
  });

  it("shows localized categorized errors with Retry, Download, and Report in Settings without raw state.error (R20)", async () => {
    const user = userEvent.setup();
    mockIsElectron = true;
    useSettingsPageStore.setState({ section: "about" });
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
    useSettingsPageStore.setState({ section: "about" });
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

      // Search in cloud windows must not advertise About & updates for unavailable update rows.
      const search = screen.getByRole("textbox", { name: "Search settings" });
      await user.type(search, "software update");
      expect(
        screen.getByText("No matches in About & updates.")
      ).toBeInTheDocument();

      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      await user.click(within(sidebar).getByRole("button", { name: "General" }));
      expect(
        within(screen.getByRole("status")).queryByRole("button", {
          name: "About & updates"
        })
      ).not.toBeInTheDocument();
    } finally {
      window.api = originalApi;
    }
  });

  it("does not advertise About & updates for desktop update searches in browser sessions (N6)", async () => {
    const user = userEvent.setup();
    mockIsElectron = false;

    renderSettings();
    const search = screen.getByRole("textbox", { name: "Search settings" });
    await user.type(search, "software update");
    expect(screen.getByText("No matches in General.")).toBeInTheDocument();
    expect(
      within(screen.getByRole("status")).queryByRole("button", {
        name: "About & updates"
      })
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "check for updates");
    expect(
      within(screen.getByRole("status")).queryByRole("button", {
        name: "About & updates"
      })
    ).not.toBeInTheDocument();
  });

  it("hides Account & access when desktop bridges are absent on localhost", () => {
    mockIsElectron = true;
    const originalApi = window.api;
    window.api = {} as unknown as Window["api"];
    try {
      renderSettings();
      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      expect(
        within(sidebar).queryByRole("button", { name: "Account & access" })
      ).not.toBeInTheDocument();
    } finally {
      window.api = originalApi;
    }
  });

  it("renders Vaults and Cloud account under Account & access when desktop bridges exist", async () => {
    mockIsElectron = true;
    useSettingsPageStore.setState({ section: "account" });
    const originalApi = window.api;
    window.api = {
      ...originalApi,
      vaults: {
        list: jest.fn().mockResolvedValue({
          vaults: [{ id: "default", name: "Default" }],
          activeVaultId: "default"
        }),
        create: jest.fn(),
        switch: jest.fn(),
        rename: jest.fn(),
        delete: jest.fn()
      },
      cloudAccount: {
        state: jest.fn().mockResolvedValue({
          available: true,
          state: "signedOut",
          displayName: "",
          accountId: "",
          serverOrigin: "https://api.nodetool.ai",
          serverEndPending: false,
          cloudAvailable: true,
          keychainAvailable: true,
          message: ""
        }),
        signIn: jest.fn(),
        cancelSignIn: jest.fn(),
        signOut: jest.fn(),
        onChange: jest.fn(() => () => {})
      }
    } as unknown as Window["api"];
    try {
      const { container } = renderSettings();
      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      expect(
        within(sidebar).getByRole("button", { name: "Account & access" })
      ).toHaveAttribute("aria-current", "page");
      expect(
        within(sidebar).getByRole("button", { name: "Vaults" })
      ).toBeInTheDocument();
      expect(
        within(sidebar).getByRole("button", { name: "Cloud account" })
      ).toBeInTheDocument();

      const vaultsHeading = container.querySelector("#vaults");
      const cloudHeading = container.querySelector("#cloud-account");
      expect(vaultsHeading).toBeInTheDocument();
      expect(cloudHeading).toBeInTheDocument();
      await screen.findByText("Default");
      await screen.findByRole("button", { name: "Sign in" });
    } finally {
      window.api = originalApi;
    }
  });

  it("scrolls directly to MCP integration on Agents & tools via rail click and legacy deep-link anchor", async () => {
    const user = userEvent.setup();
    const rafSpy = jest
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
    const scrollTo = jest.fn();
    const rectSpy = jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("settings-content")) {
          return {
            top: 100,
            bottom: 700,
            left: 0,
            right: 800,
            width: 800,
            height: 600,
            x: 0,
            y: 100,
            toJSON: () => ({})
          };
        }
        if (this.id === "mcp-integration") {
          return {
            top: 1820,
            bottom: 1850,
            left: 0,
            right: 800,
            width: 800,
            height: 30,
            x: 0,
            y: 1820,
            toJSON: () => ({})
          };
        }
        return {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({})
        };
      });

    try {
      useSettingsPageStore.getState().navigateTo("agents");
      const { container } = renderSettings();
      const scrollHost = container.querySelector(
        ".settings-content"
      ) as HTMLDivElement;
      const mcpHeading = container.querySelector(
        "#mcp-integration"
      ) as HTMLElement;
      expect(scrollHost).not.toBeNull();
      expect(mcpHeading).not.toBeNull();

      scrollHost.scrollTo = scrollTo;

      const sidebar = screen.getByRole("navigation", {
        name: "Settings sections"
      });
      const mcpButton = within(sidebar).getByRole("button", {
        name: "MCP integration"
      });
      await user.click(mcpButton);

      expect(scrollTo).toHaveBeenCalledWith({ top: 1700, behavior: "auto" });
      expect(mcpButton).toHaveClass("active");

      // Legacy deep-link ("integrations", "mcp-integration") routes to agents,
      // clears stale search, and scrolls straight to #mcp-integration.
      scrollTo.mockClear();
      await user.click(within(sidebar).getByRole("button", { name: "General" }));
      await user.type(
        screen.getByRole("textbox", { name: "Search settings" }),
        "openai"
      );
      scrollTo.mockClear();
      act(() => {
        useSettingsPageStore
          .getState()
          .navigateTo("integrations", "mcp-integration");
      });

      expect(useSettingsPageStore.getState().section).toBe("agents");
      expect(
        screen.getByRole("textbox", { name: "Search settings" })
      ).toHaveValue("");
      expect(scrollTo).toHaveBeenCalledWith({ top: 1700, behavior: "auto" });
      expect(useSettingsPageStore.getState().anchor).toBeNull();
    } finally {
      rectSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it("matches cloud-excluded connected Runway from General search after delayed token query completion, and passes keys to Providers", async () => {
    const user = userEvent.setup();
    mockCloudProfile = true;

    let resolveRunwayTokens!: (value: Response) => void;
    const runwayTokensPromise = new Promise<Response>((resolve) => {
      resolveRunwayTokens = resolve;
    });
    mockRestFetchImpl = (input: string) => {
      if (input === "/api/oauth/runway/tokens") {
        return runwayTokensPromise;
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ tokens: [] })
      } as Response);
    };

    useSettingsPageStore.setState({ section: "general" });
    const { container, unmount } = renderSettings();

    await user.type(
      screen.getByRole("textbox", { name: "Search settings" }),
      "Runway"
    );

    const alts = container.querySelector(".settings-search-alts") as HTMLElement;
    expect(alts).not.toBeNull();
    // Before the delayed OAuth token query completes, Runway does not match Providers.
    expect(
      within(alts).queryByRole("button", { name: /models & providers/i })
    ).not.toBeInTheDocument();

    // Complete the delayed Runway token lookup with an existing token.
    await act(async () => {
      resolveRunwayTokens({
        ok: true,
        json: async () => ({ tokens: [{ id: "cred-1", needs_reauth: false }] })
      } as Response);
    });

    const providersButton = await waitFor(() =>
      within(alts).getByRole("button", { name: /models & providers/i })
    );
    await user.click(providersButton);

    expect(useSettingsPageStore.getState().section).toBe("providers");
    expect(lastApiKeysTabProps.connectedExcludedProviderKeys).toEqual([
      "RUNWAY_ACCESS_TOKEN"
    ]);

    // When disconnected, searching "Runway" from General never suggests Providers.
    unmount();
    mockRestFetchImpl = async () =>
      ({
        ok: true,
        json: async () => ({ tokens: [] })
      }) as Response;
    useSettingsPageStore.setState({ section: "general" });
    const disconnected = renderSettings();
    await user.type(
      screen.getByRole("textbox", { name: "Search settings" }),
      "Runway"
    );
    await act(async () => {
      await Promise.resolve();
    });
    const disconnectedAlts = disconnected.container.querySelector(
      ".settings-search-alts"
    ) as HTMLElement;
    expect(
      within(disconnectedAlts).queryByRole("button", {
        name: /models & providers/i
      })
    ).not.toBeInTheDocument();
  });
});
