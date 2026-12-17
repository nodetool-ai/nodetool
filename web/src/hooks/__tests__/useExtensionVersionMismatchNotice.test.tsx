import { render } from "@testing-library/react";

import {
  resetExtensionMismatchNoticeForTests,
  useExtensionVersionMismatchNotice
} from "../useExtensionVersionMismatchNotice";
import type {
  ExtensionStatus,
  UseExtensionStatusOptions
} from "../../serverState/useExtensionStatus";
import { useNotificationStore } from "../../stores/NotificationStore";
import { isCloudProfile } from "../../lib/runtimeConfig";

const mockUseExtensionStatus = jest.fn<
  { status: ExtensionStatus | undefined; isLoading: boolean },
  [boolean | UseExtensionStatusOptions | undefined]
>();

jest.mock("../../serverState/useExtensionStatus", () => ({
  ...jest.requireActual("../../serverState/useExtensionStatus"),
  useExtensionStatus: (arg?: boolean | UseExtensionStatusOptions) =>
    mockUseExtensionStatus(arg)
}));

const mockIsCloudProfile = jest.fn<boolean, []>(() => false);
jest.mock("../../lib/runtimeConfig", () => ({
  isCloudProfile: () => mockIsCloudProfile()
}));

const mockOpenBrowserExtensionSettings = jest.fn();
jest.mock("../../lib/chromeExtensionProvider", () => ({
  ...jest.requireActual("../../lib/chromeExtensionProvider"),
  openBrowserExtensionSettings: () => mockOpenBrowserExtensionSettings()
}));

const Harness = () => {
  useExtensionVersionMismatchNotice();
  return null;
};

describe("useExtensionVersionMismatchNotice", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetExtensionMismatchNoticeForTests();
    useNotificationStore.getState().clearNotifications();
    mockIsCloudProfile.mockReturnValue(false);
    mockUseExtensionStatus.mockReturnValue({
      status: undefined,
      isLoading: false
    });
  });

  it("queries without polling on local installs and skips querying on cloud profile", () => {
    const { unmount } = render(<Harness />);
    expect(mockUseExtensionStatus).toHaveBeenCalledWith({
      enabled: true,
      poll: false
    });
    expect(isCloudProfile()).toBe(false);
    unmount();

    mockUseExtensionStatus.mockClear();
    mockIsCloudProfile.mockReturnValue(true);
    render(<Harness />);
    expect(mockUseExtensionStatus).toHaveBeenCalledWith({
      enabled: false,
      poll: false
    });
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });

  it("does not notify when disconnected or when versions match", () => {
    mockUseExtensionStatus.mockReturnValue({
      status: {
        connected: false,
        hostInstalled: false,
        distPath: "",
        distExists: true,
        connectedVersion: null,
        bundledVersion: "2.2.0",
        updateAvailable: false,
        versionMismatch: null
      },
      isLoading: false
    });
    const { rerender } = render(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(0);

    mockUseExtensionStatus.mockReturnValue({
      status: {
        connected: true,
        hostInstalled: true,
        distPath: "",
        distExists: true,
        connectedVersion: "2.2.0",
        bundledVersion: "2.2.0",
        updateAvailable: false,
        versionMismatch: null
      },
      isLoading: false
    });
    rerender(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });

  it("fires once per session per mismatch tuple and opens Browser extension settings on click", () => {
    mockUseExtensionStatus.mockReturnValue({
      status: {
        connected: true,
        hostInstalled: true,
        distPath: "",
        distExists: true,
        connectedVersion: "2.1.0",
        bundledVersion: "2.2.0",
        updateAvailable: true,
        versionMismatch: "outdated"
      },
      isLoading: false
    });

    const { rerender, unmount } = render(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    const first = useNotificationStore.getState().notifications[0];
    expect(first.type).toBe("warning");
    expect(first.alert).toBe(true);
    expect(first.content).toContain("v2.1.0 → v2.2.0");
    expect(first.action?.label).toBe("Update extension");

    void first.action?.onClick();
    expect(mockOpenBrowserExtensionSettings).toHaveBeenCalledTimes(1);

    // Re-rendering or remounting with the same mismatch does not spam another toast.
    rerender(<Harness />);
    unmount();
    render(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it.each([
    [
      "legacy" as const,
      null,
      "2.2.0",
      "older build (v2.2.0 is available)",
      "Update extension"
    ],
    [
      "ahead" as const,
      "2.3.0",
      "2.2.0",
      "v2.3.0 is newer than this NodeTool build (v2.2.0)",
      "Browser extension"
    ],
    [
      "host_outdated" as const,
      null,
      "2.2.0",
      "running an older host process",
      "Reconnect extension"
    ]
  ])(
    "announces %s mismatch with matching copy and action",
    (mismatch, connectedVersion, bundledVersion, expectedText, expectedAction) => {
      mockUseExtensionStatus.mockReturnValue({
        status: {
          connected: true,
          hostInstalled: true,
          distPath: "",
          distExists: true,
          connectedVersion,
          bundledVersion,
          updateAvailable: mismatch !== "ahead",
          versionMismatch: mismatch
        },
        isLoading: false
      });

      render(<Harness />);

      const notifications = useNotificationStore.getState().notifications;
      expect(notifications).toHaveLength(1);
      expect(notifications[0].content).toContain(expectedText);
      expect(notifications[0].action?.label).toBe(expectedAction);
    }
  );

  it("replaces an older mismatch notice when mismatch changes and clears it once versions match", () => {
    mockUseExtensionStatus.mockReturnValue({
      status: {
        connected: true,
        hostInstalled: true,
        distPath: "",
        distExists: true,
        connectedVersion: null,
        bundledVersion: "2.2.0",
        updateAvailable: true,
        versionMismatch: "host_outdated"
      },
      isLoading: false
    });
    const { rerender } = render(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(useNotificationStore.getState().notifications[0].content).toContain(
      "older host process"
    );

    mockUseExtensionStatus.mockReturnValue({
      status: {
        connected: true,
        hostInstalled: true,
        distPath: "",
        distExists: true,
        connectedVersion: "2.1.0",
        bundledVersion: "2.2.0",
        updateAvailable: true,
        versionMismatch: "outdated"
      },
      isLoading: false
    });
    rerender(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(useNotificationStore.getState().notifications[0].content).toContain(
      "v2.1.0 → v2.2.0"
    );

    mockUseExtensionStatus.mockReturnValue({
      status: {
        connected: true,
        hostInstalled: true,
        distPath: "",
        distExists: true,
        connectedVersion: "2.2.0",
        bundledVersion: "2.2.0",
        updateAvailable: false,
        versionMismatch: null
      },
      isLoading: false
    });
    rerender(<Harness />);
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });
});
