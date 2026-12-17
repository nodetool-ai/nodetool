import "@testing-library/jest-dom";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import FoldersSettingsMenu from "../FoldersSettingsMenu";
import useRemoteSettingsStore from "../../../stores/RemoteSettingStore";
import {
  useNotificationStore,
  type NotificationStore
} from "../../../stores/NotificationStore";
import { stub } from "../../../test-utils/doubles";

const mockIsFunction = <T,>(
  value: T
): value is Extract<T, (...args: never[]) => unknown> =>
  typeof value === "function";

jest.mock("../../../stores/RemoteSettingStore");
jest.mock("../../../stores/NotificationStore");
jest.mock("../../../utils/fileExplorer", () => ({
  isFileExplorerAvailable: () => false,
  isSystemDirectoryAvailable: () => false,
  openHuggingfacePath: jest.fn(),
  openOllamaPath: jest.fn(),
  openInstallationPath: jest.fn(),
  openLogsPath: jest.fn(),
  openAssetsPath: jest.fn(),
  openInExplorer: jest.fn()
}));
jest.mock("../../../utils/browser", () => ({
  isElectron: () => false
}));
jest.mock("../../../lib/env", () => ({
  isLocalhost: () => true
}));

const mockUseRemoteSettingsStore = useRemoteSettingsStore as jest.MockedFunction<
  typeof useRemoteSettingsStore
>;
const mockUseNotificationStore = useNotificationStore as jest.MockedFunction<
  typeof useNotificationStore
>;

const mockStore = {
  fetchSettings: jest.fn(),
  updateSettings: jest.fn()
};
const mockNotificationStore = stub<NotificationStore>({
  addNotification: jest.fn()
});

function renderMenu() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false }
    }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <FoldersSettingsMenu />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe("FoldersSettingsMenu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseRemoteSettingsStore.mockImplementation((selector?) => {
      if (mockIsFunction(selector)) {
        return selector({
          ...mockStore,
          settings: [],
          settingsByGroup: new Map(),
          isLoading: false,
          error: null,
          getSettingValue: jest.fn(),
          setSettingValue: jest.fn()
        } as never);
      }
      return mockStore as never;
    });
    mockUseNotificationStore.mockImplementation((selector?) => {
      if (mockIsFunction(selector)) {
        return selector(mockNotificationStore);
      }
      return mockNotificationStore as never;
    });
  });

  it("renders friendly labels without duplicating the folders anchor and gates save on dirty edits", async () => {
    mockStore.fetchSettings.mockResolvedValue([
      {
        package_name: "nodetool",
        env_var: "FONT_PATH",
        group: "Folders",
        description: "Directory containing custom fonts",
        is_secret: false,
        value: "/Users/test/Fonts",
        enum: null
      },
      {
        package_name: "nodetool",
        env_var: "PROJECTS_DIR",
        group: "Folders",
        description: "Root directory for saved projects",
        is_secret: false,
        value: "/Users/test/Projects",
        enum: null
      }
    ]);
    mockStore.updateSettings.mockResolvedValue(undefined);
    const user = userEvent.setup();

    const { container } = renderMenu();

    expect(await screen.findByText("Fonts folder")).toBeInTheDocument();
    expect(screen.getByText("Projects folder")).toBeInTheDocument();
    // Anchor id="folders" is owned by SettingsMenu, never duplicated inside the panel.
    expect(container.querySelector("#folders")).toBeNull();
    // Save button stays hidden until an edit is made.
    expect(
      screen.queryByRole("button", { name: /save folder settings/i })
    ).not.toBeInTheDocument();

    const fontsInput = screen.getByDisplayValue("/Users/test/Fonts");
    await user.clear(fontsInput);
    await user.type(fontsInput, "/Users/test/CustomFonts");

    const discardButton = await screen.findByRole("button", { name: /discard/i });
    await user.click(discardButton);
    expect(screen.getByDisplayValue("/Users/test/Fonts")).toBeInTheDocument();

    await user.clear(fontsInput);
    await user.type(fontsInput, "/Users/test/CustomFonts");
    await user.click(
      await screen.findByRole("button", { name: /save folder settings/i })
    );

    await waitFor(() => {
      expect(mockStore.updateSettings).toHaveBeenCalledWith(
        {
          FONT_PATH: "/Users/test/CustomFonts",
          PROJECTS_DIR: "/Users/test/Projects"
        },
        {}
      );
    });
  });
});
