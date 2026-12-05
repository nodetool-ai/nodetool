/**
 * AppShortcuts tests
 *
 * The workspace rail mounts the app-wide shortcuts and Electron menu events
 * without the retired logo menu: Cmd/Ctrl+, opens Settings, Cmd/Ctrl+/ opens
 * Help on Keyboard Shortcuts, and the menu bar opens Help and Downloads.
 */

import { render } from "@testing-library/react";

import AppShortcuts from "../AppShortcuts";
import type { MenuEventData } from "../../../window";

const combos = new Map<string, () => void>();
jest.mock("../../../stores/KeyPressedStore", () => ({
  useCombo: (keys: string[], callback: () => void) => {
    combos.set(keys.join("+"), callback);
  }
}));

let menuHandler: ((data: MenuEventData) => void) | null = null;
jest.mock("../../../hooks/useIpcRenderer", () => ({
  useMenuHandler: (handler: (data: MenuEventData) => void) => {
    menuHandler = handler;
  }
}));

const mockOpenHelp = jest.fn();
const mockSetHelpIndex = jest.fn();
jest.mock("../../../stores/AppHeaderStore", () => ({
  useAppHeaderStore: <T,>(
    selector: (state: {
      handleOpenHelp: () => void;
      setHelpIndex: (index: number) => void;
    }) => T
  ) =>
    selector({ handleOpenHelp: mockOpenHelp, setHelpIndex: mockSetHelpIndex })
}));

const mockOpenDownloads = jest.fn();
jest.mock("../../../stores/ModelDownloadStore", () => ({
  useModelDownloadStore: <T,>(selector: (state: { openDialog: () => void }) => T) =>
    selector({ openDialog: mockOpenDownloads })
}));

const mockOpenPageTab = jest.fn();
const mockOpenSettingsTab = jest.fn();
jest.mock("../../workspace/openPageTab", () => ({
  openPageTab: (key: string) => mockOpenPageTab(key),
  openSettingsTab: () => mockOpenSettingsTab()
}));

beforeEach(() => {
  combos.clear();
  menuHandler = null;
  jest.clearAllMocks();
});

it("renders nothing", () => {
  const { container } = render(<AppShortcuts />);
  expect(container).toBeEmptyDOMElement();
});

it.each(["Meta+,", "Control+,"])("opens Settings on %s", (combo) => {
  render(<AppShortcuts />);
  combos.get(combo)?.();
  expect(mockOpenSettingsTab).toHaveBeenCalledTimes(1);
});

it.each(["Meta+/", "Control+/"])(
  "opens Help on Keyboard Shortcuts on %s",
  (combo) => {
    render(<AppShortcuts />);
    combos.get(combo)?.();
    expect(mockSetHelpIndex).toHaveBeenCalledWith(1);
    expect(mockOpenHelp).toHaveBeenCalledTimes(1);
  }
);

it("handles the menu bar's Help, Downloads and manager pages", () => {
  render(<AppShortcuts />);
  menuHandler?.({ type: "openHelp" } as MenuEventData);
  menuHandler?.({ type: "openDownloads" } as MenuEventData);
  menuHandler?.({ type: "openModelManager" } as MenuEventData);
  expect(mockOpenHelp).toHaveBeenCalledTimes(1);
  expect(mockOpenDownloads).toHaveBeenCalledTimes(1);
  expect(mockOpenPageTab).toHaveBeenCalledWith("models");
});
