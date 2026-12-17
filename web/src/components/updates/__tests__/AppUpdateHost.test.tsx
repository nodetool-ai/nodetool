import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useBugReportStore } from "../../../stores/BugReportStore";
import type {
  AppUpdateErrorCode,
  AppUpdateIpcResult,
  AppUpdateState
} from "../../../window";

let mockIsElectron = true;
let mockIsCloudWindow = false;

jest.mock("../../../lib/env", () => ({
  get isElectron() {
    return mockIsElectron;
  }
}));

jest.mock("../../../lib/cloud/cloudWindow", () => ({
  isCloudWindow: () => mockIsCloudWindow
}));

import AppUpdateHost from "../AppUpdateHost";

const renderHost = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <AppUpdateHost />
    </ThemeProvider>
  );

function okResult<T>(data: T): AppUpdateIpcResult<T> {
  return { ok: true, data };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("AppUpdateHost", () => {
  let stateListener: ((state: AppUpdateState) => void) | null = null;
  let getStateMock: jest.Mock<Promise<AppUpdateIpcResult<AppUpdateState>>, []>;
  let checkForUpdatesMock: jest.Mock<
    Promise<AppUpdateIpcResult<AppUpdateState>>,
    []
  >;
  let restartAndInstallMock: jest.Mock<Promise<AppUpdateIpcResult<void>>, []>;
  let openExternalMock: jest.Mock<Promise<void>, [string]>;
  let unsubscribeMock: jest.Mock<void, []>;
  let consoleErrorSpy: jest.SpyInstance;
  const originalApi = window.api;

  beforeEach(() => {
    mockIsElectron = true;
    mockIsCloudWindow = false;
    stateListener = null;
    useNotificationStore.getState().clearNotifications();
    useBugReportStore.getState().close();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    getStateMock = jest.fn().mockResolvedValue(
      okResult<AppUpdateState>({
        status: "idle",
        revision: 1,
        currentVersion: "0.8.21",
        channel: "latest"
      })
    );
    checkForUpdatesMock = jest.fn().mockResolvedValue(
      okResult<AppUpdateState>({
        status: "up-to-date",
        revision: 2,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true
      })
    );
    restartAndInstallMock = jest
      .fn()
      .mockResolvedValue(okResult<void>(undefined));
    openExternalMock = jest.fn().mockResolvedValue(undefined);
    unsubscribeMock = jest.fn();

    window.api = {
      ...originalApi,
      updates: {
        getState: getStateMock,
        checkForUpdates: checkForUpdatesMock,
        onStateChange: jest.fn((cb: (state: AppUpdateState) => void) => {
          stateListener = cb;
          return unsubscribeMock;
        }),
        onAvailable: jest.fn(() => () => {}),
        restartAndInstall: restartAndInstallMock
      },
      shell: {
        showItemInFolder: jest.fn(),
        openPath: jest.fn(),
        openExternal: openExternalMock,
        beep: jest.fn()
      }
    } as Window["api"];
  });

  afterEach(() => {
    window.api = originalApi;
    useNotificationStore.getState().clearNotifications();
    useBugReportStore.getState().close();
    consoleErrorSpy.mockRestore();
  });

  it("pulls an already-downloaded update on mount and restarts on click", async () => {
    const user = userEvent.setup();
    getStateMock.mockResolvedValueOnce(
      okResult<AppUpdateState>({
        status: "downloaded",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        releaseUrl:
          "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24",
        percent: 100
      })
    );

    renderHost();

    expect(
      await screen.findByText("Update ready to install")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "NodeTool 0.8.24 is ready. Restart to finish installing."
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Release notes" }));
    expect(openExternalMock).toHaveBeenCalledWith(
      "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24"
    );

    await user.click(
      screen.getByRole("button", { name: "Restart to update" })
    );
    expect(restartAndInstallMock).toHaveBeenCalledTimes(1);
  });

  it("shows download progress and re-appears when downloaded even if dismissed while downloading", async () => {
    const user = userEvent.setup();
    renderHost();

    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    act(() => {
      stateListener?.({
        status: "downloading",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        releaseUrl:
          "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24",
        percent: 64
      });
    });

    expect(screen.getByText("Downloading NodeTool 0.8.24")).toBeInTheDocument();
    expect(screen.getByText("64%")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(
      screen.queryByText("Downloading NodeTool 0.8.24")
    ).not.toBeInTheDocument();

    // Once finished downloading, the ready-to-install banner appears again.
    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 3,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        releaseUrl:
          "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24",
        percent: 100
      });
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();
  });

  it("ignores delayed getState() responses with an older revision than a newer push (R12)", async () => {
    const deferredGetState = createDeferred<AppUpdateIpcResult<AppUpdateState>>();
    getStateMock.mockReturnValueOnce(deferredGetState.promise);

    renderHost();

    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 3,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();

    await act(async () => {
      deferredGetState.resolve(
        okResult<AppUpdateState>({
          status: "checking",
          revision: 1,
          currentVersion: "0.8.21",
          channel: "latest"
        })
      );
      await deferredGetState.promise;
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();
  });

  it("ignores delayed checkForUpdates() responses with an older revision than a newer push (R12)", async () => {
    const user = userEvent.setup();
    const deferredCheck = createDeferred<AppUpdateIpcResult<AppUpdateState>>();
    checkForUpdatesMock.mockReturnValueOnce(deferredCheck.promise);

    getStateMock.mockResolvedValueOnce(
      okResult<AppUpdateState>({
        status: "error",
        revision: 2,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        errorCode: "network",
        error: "net::ERR_INTERNET_DISCONNECTED",
        manualCheck: true
      })
    );

    renderHost();

    const retryBtn = await screen.findByRole("button", { name: "Check again" });
    await user.click(retryBtn);

    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 5,
        requestId: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();

    await act(async () => {
      deferredCheck.resolve(
        okResult<AppUpdateState>({
          status: "checking",
          revision: 3,
          requestId: 2,
          currentVersion: "0.8.21",
          channel: "latest",
          manualCheck: true
        })
      );
      await deferredCheck.promise;
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();
  });

  it("does not overwrite a newer downloaded push when a delayed checkForUpdates() fails or rejects (R12)", async () => {
    const user = userEvent.setup();
    const deferredCheck = createDeferred<AppUpdateIpcResult<AppUpdateState>>();
    checkForUpdatesMock.mockReturnValueOnce(deferredCheck.promise);

    getStateMock.mockResolvedValueOnce(
      okResult<AppUpdateState>({
        status: "error",
        revision: 4,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        errorCode: "network",
        error: "net::ERR_INTERNET_DISCONNECTED",
        manualCheck: true
      })
    );

    renderHost();

    await user.click(await screen.findByRole("button", { name: "Check again" }));

    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 6,
        requestId: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();

    await act(async () => {
      deferredCheck.resolve({
        ok: false,
        error: "IPC timed out",
        code: "ipc"
      });
      await deferredCheck.promise;
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();
    expect(
      screen.queryByText("Update could not be completed")
    ).not.toBeInTheDocument();

    // Also ensure a delayed rejection on restartAndInstall does not clobber a newer push.
    const deferredRestart = createDeferred<AppUpdateIpcResult<void>>();
    restartAndInstallMock.mockReturnValueOnce(deferredRestart.promise);
    await user.click(
      screen.getByRole("button", { name: "Restart to update" })
    );

    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 7,
        requestId: 3,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });

    await act(async () => {
      deferredRestart.reject(new Error("Stale IPC rejection"));
      await deferredRestart.promise.catch(() => {});
    });

    expect(screen.getByText("Update ready to install")).toBeInTheDocument();
    expect(
      screen.queryByText("Update could not be completed")
    ).not.toBeInTheDocument();
  });

  it("does not allow a same-revision stale pull to overwrite a freshly applied synthetic error (R12)", async () => {
    const user = userEvent.setup();
    const deferredGetState = createDeferred<AppUpdateIpcResult<AppUpdateState>>();
    getStateMock.mockReturnValueOnce(deferredGetState.promise);
    restartAndInstallMock.mockResolvedValueOnce({
      ok: false,
      error: "NSIS failed to start",
      code: "install"
    });

    renderHost();

    // Push downloaded at revision 4 while initial getState() is still pending.
    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 4,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });

    // Clicking Restart fails with synthetic error at revision 4.
    await user.click(
      screen.getByRole("button", { name: "Restart to update" })
    );
    expect(
      await screen.findByText(
        "Could not start the update installer. Close any other NodeTool windows and try again, or download the latest release from GitHub."
      )
    ).toBeInTheDocument();

    // Delayed getState() resolving at the same revision 4 must NOT overwrite the synthetic error.
    await act(async () => {
      deferredGetState.resolve(
        okResult<AppUpdateState>({
          status: "downloaded",
          revision: 4,
          currentVersion: "0.8.21",
          channel: "latest",
          version: "0.8.24",
          percent: 100
        })
      );
      await deferredGetState.promise;
    });

    expect(
      screen.getByText("Update could not be completed")
    ).toBeInTheDocument();

    // A strictly newer push (revision 5) clears the synthetic error.
    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 5,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });
    expect(screen.getByText("Update ready to install")).toBeInTheDocument();
  });

  it("resurfaces a dismissed ready banner or error banner when requestId increases (R13)", async () => {
    const user = userEvent.setup();
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      });
    });
    expect(screen.getByText("Update ready to install")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Later" }));
    expect(
      screen.queryByText("Update ready to install")
    ).not.toBeInTheDocument();

    // Manual Check for Updates rebroadcasts the downloaded state with a new requestId.
    act(() => {
      stateListener?.({
        status: "downloaded",
        revision: 3,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100,
        manualCheck: true
      });
    });
    expect(screen.getByText("Update ready to install")).toBeInTheDocument();

    // Repeated missing-config errors also resurface on a new requestId without entering checking.
    act(() => {
      stateListener?.({
        status: "error",
        revision: 4,
        requestId: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        errorCode: "missing-config",
        error: "app-update.yml not found",
        manualCheck: true
      });
    });
    expect(
      screen.getByText("Update could not be completed")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(
      screen.queryByText("Update could not be completed")
    ).not.toBeInTheDocument();

    act(() => {
      stateListener?.({
        status: "error",
        revision: 5,
        requestId: 3,
        currentVersion: "0.8.21",
        channel: "latest",
        errorCode: "missing-config",
        error: "app-update.yml not found",
        manualCheck: true
      });
    });
    expect(
      screen.getByText("Update could not be completed")
    ).toBeInTheDocument();
  });

  it("renders installing state cleanly with disabled installing button and no close control (R13)", async () => {
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    act(() => {
      stateListener?.({
        status: "installing",
        revision: 3,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24"
      });
    });

    expect(screen.getByText("Installing update")).toBeInTheDocument();
    expect(
      screen.getByText("NodeTool is closing to install version 0.8.24.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Installing…" })
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Close" })
    ).not.toBeInTheDocument();
  });

  it("does not show indeterminate download progress when available has downloading=false (R10)", async () => {
    const user = userEvent.setup();
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    act(() => {
      stateListener?.({
        status: "available",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        releaseUrl:
          "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24",
        downloading: false
      });
    });

    expect(screen.getByText("NodeTool 0.8.24 available")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Automatic downloads are off. You can download this release from GitHub."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Download from GitHub" })
    );
    expect(openExternalMock).toHaveBeenCalledWith(
      "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24"
    );

    // When downloading is true, indeterminate progress is shown.
    act(() => {
      stateListener?.({
        status: "available",
        revision: 3,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        downloading: true
      });
    });

    expect(screen.getByText("Downloading in the background.")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("maps error codes to localized copy without leaking raw state.error and wires Retry, Download, and Report (R20)", async () => {
    const user = userEvent.setup();
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    // Background non-download errors remain silent.
    act(() => {
      stateListener?.({
        status: "error",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        errorCode: "network",
        error: "net::ERR_INTERNET_DISCONNECTED",
        manualCheck: false,
        downloadFailed: false
      });
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    const longRawSignatureDiagnostic =
      "ERR_UPDATER_INVALID_SIGNATURE: Authenticode subject mismatch " +
      "Subject=CN=Untrusted, Cert=".repeat(40);

    act(() => {
      stateListener?.({
        status: "error",
        revision: 3,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        releaseUrl:
          "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24",
        errorCode: "signature",
        error: longRawSignatureDiagnostic,
        manualCheck: false,
        downloadFailed: true
      });
    });

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByText("Update could not be completed")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The update package could not be verified. Check again later, or download the latest release directly from GitHub."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/ERR_UPDATER_INVALID_SIGNATURE/)
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Download from GitHub" })
    );
    expect(openExternalMock).toHaveBeenCalledWith(
      "https://github.com/nodetool-ai/nodetool/releases/tag/v0.8.24"
    );

    await user.click(screen.getByRole("button", { name: "Report" }));
    const reportContext = useBugReportStore.getState().context;
    expect(reportContext).not.toBeNull();
    expect(reportContext?.source).toBe("operation-failure");
    expect(reportContext?.summary).toBe("Desktop update failed (signature)");
    expect(reportContext?.errorText).toContain(
      "ERR_UPDATER_INVALID_SIGNATURE"
    );

    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(checkForUpdatesMock).toHaveBeenCalledTimes(1);
  });

  it("maps every AppUpdateErrorCode category to user-facing copy without raw diagnostics (R20)", async () => {
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    const expectedByCode: Array<[AppUpdateErrorCode, string]> = [
      [
        "missing-config",
        "This build is not configured for automatic updates. Download the latest release from GitHub instead."
      ],
      [
        "network",
        "Could not reach GitHub to check for updates. Check your internet connection and try again, or download the release from GitHub."
      ],
      [
        "signature",
        "The update package could not be verified. Check again later, or download the latest release directly from GitHub."
      ],
      [
        "download",
        "The update download could not finish. Check your connection and try again, or download it from GitHub."
      ],
      [
        "install",
        "Could not start the update installer. Close any other NodeTool windows and try again, or download the latest release from GitHub."
      ],
      [
        "ipc",
        "Could not communicate with the desktop updater. Restart NodeTool and try again, or download the latest release from GitHub."
      ],
      [
        "unknown",
        "Could not complete the update. Try checking again, or download the latest release from GitHub."
      ]
    ];

    let revision = 2;
    let requestId = 1;
    for (const [errorCode, expectedCopy] of expectedByCode) {
      const sentinel = `RAW_SENTINEL_${errorCode}`;
      act(() => {
        stateListener?.({
          status: "error",
          revision: revision++,
          requestId: requestId++,
          currentVersion: "0.8.21",
          channel: "latest",
          errorCode,
          error: sentinel,
          manualCheck: true
        });
      });
      expect(screen.getByText(expectedCopy)).toBeInTheDocument();
      expect(screen.queryByText(sentinel)).not.toBeInTheDocument();
    }
  });

  it("transitions to an actionable error state when restartAndInstall returns { ok: false } (R17)", async () => {
    const user = userEvent.setup();
    getStateMock.mockResolvedValueOnce(
      okResult<AppUpdateState>({
        status: "downloaded",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      })
    );
    restartAndInstallMock.mockResolvedValueOnce({
      ok: false,
      error: "NSIS spawn EBUSY",
      code: "install"
    });

    renderHost();

    await user.click(
      await screen.findByRole("button", { name: "Restart to update" })
    );

    expect(
      await screen.findByText(
        "Could not start the update installer. Close any other NodeTool windows and try again, or download the latest release from GitHub."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/NSIS spawn EBUSY/)).not.toBeInTheDocument();
  });

  it("routes manual up-to-date notices to NotificationStore instead of rendering a private card (R21)", async () => {
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    // Background up-to-date stays silent.
    act(() => {
      stateListener?.({
        status: "up-to-date",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: false
      });
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(useNotificationStore.getState().notifications).toHaveLength(0);

    // Manual up-to-date posts to NotificationStore with stable dedupeKey.
    act(() => {
      stateListener?.({
        status: "up-to-date",
        revision: 3,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true
      });
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      type: "info",
      alert: true,
      content: "NodeTool 0.8.21 is up to date.",
      dedupeKey: "desktop-update-up-to-date",
      replaceExisting: true
    });

    // Repeated manual check replaces existing notification rather than stacking.
    act(() => {
      stateListener?.({
        status: "up-to-date",
        revision: 4,
        requestId: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true
      });
    });
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it("keeps ErrorBanner controls accessible and bounded on small viewports with long verification failures (R20)", async () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    const longCertDump =
      "ERR_UPDATER_INVALID_SIGNATURE: " +
      "CN=Untrusted, OU=CertChain, SHA256=DEADBEEF ".repeat(100);
    expect(longCertDump.length).toBeGreaterThan(4000);

    try {
      for (const [width, height] of [
        [960, 640],
        [360, 640]
      ]) {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          value: width
        });
        Object.defineProperty(window, "innerHeight", {
          configurable: true,
          value: height
        });
        window.dispatchEvent(new Event("resize"));

        getStateMock.mockResolvedValueOnce(
          okResult<AppUpdateState>({
            status: "error",
            revision: 2,
            requestId: 1,
            currentVersion: "0.8.21",
            channel: "latest",
            version: "0.8.24",
            errorCode: "signature",
            error: longCertDump,
            manualCheck: true,
            downloadFailed: true
          })
        );

        const { unmount } = renderHost();

        const banner = await screen.findByRole("status", {
          name: "Application update"
        });
        const alert = screen.getByRole("alert");
        expect(alert).toBeInTheDocument();
        expect(
          screen.getByText(
            "The update package could not be verified. Check again later, or download the latest release directly from GitHub."
          )
        ).toBeInTheDocument();
        expect(
          screen.queryByText(/ERR_UPDATER_INVALID_SIGNATURE/)
        ).not.toBeInTheDocument();
        expect(screen.queryByText(/DEADBEEF/)).not.toBeInTheDocument();

        expect(
          screen.getByRole("button", { name: "Check again" })
        ).toBeVisible();
        expect(
          screen.getByRole("button", { name: "Download from GitHub" })
        ).toBeVisible();
        expect(screen.getByRole("button", { name: "Report" })).toBeVisible();

        const bannerClasses = Array.from(banner.classList).filter((cls) =>
          cls.startsWith("css-")
        );
        const bannerCss = Array.from(document.styleSheets)
          .flatMap((sheet) => Array.from(sheet.cssRules))
          .map((rule) => rule.cssText)
          .filter((cssText) =>
            bannerClasses.some((cls) => cssText.includes(cls))
          )
          .join("\n");
        expect(bannerCss).toMatch(/max-height:\s*calc\(100vh\s*-\s*32px\)/);
        expect(bannerCss).toMatch(/max-width:/);
        expect(bannerCss).toMatch(/overflow:\s*hidden/);

        unmount();
      }
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: originalHeight
      });
    }
  });

  it("routes manual unsupported notices to NotificationStore without rendering a private card (N7)", async () => {
    renderHost();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    // Background unsupported stays silent.
    act(() => {
      stateListener?.({
        status: "unsupported",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: false
      });
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(useNotificationStore.getState().notifications).toHaveLength(0);

    // Manual Check for Updates on an unsupported build posts a deduplicated toast.
    act(() => {
      stateListener?.({
        status: "unsupported",
        revision: 3,
        requestId: 1,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true
      });
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      type: "info",
      alert: true,
      content:
        "In-app updates are unavailable for this build. Update through your package manager or GitHub Releases.",
      dedupeKey: "desktop-update-unsupported",
      replaceExisting: true
    });

    // Repeated manual check replaces existing notification instead of stacking.
    act(() => {
      stateListener?.({
        status: "unsupported",
        revision: 4,
        requestId: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        manualCheck: true
      });
    });
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it("positions the banner using pixel spacing offsets from getSpacingPx and bounds height (R27, R20)", async () => {
    getStateMock.mockResolvedValueOnce(
      okResult<AppUpdateState>({
        status: "downloaded",
        revision: 2,
        currentVersion: "0.8.21",
        channel: "latest",
        version: "0.8.24",
        percent: 100
      })
    );

    renderHost();

    const banner = await screen.findByRole("status", {
      name: "Application update"
    });
    const bannerClasses = Array.from(banner.classList).filter((cls) =>
      cls.startsWith("css-")
    );
    expect(bannerClasses.length).toBeGreaterThan(0);

    const bannerCss = Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .map((rule) => rule.cssText)
      .filter((cssText) => bannerClasses.some((cls) => cssText.includes(cls)))
      .join("\n");

    expect(bannerCss).toMatch(/left:\s*12px/);
    expect(bannerCss).toMatch(/right:\s*12px/);
    expect(bannerCss).toMatch(/bottom:\s*12px/);
    expect(bannerCss).toMatch(/right:\s*16px/);
    expect(bannerCss).toMatch(/bottom:\s*16px/);
    expect(bannerCss).not.toMatch(/(?:left|right|bottom):\s*[34]px/);
    expect(bannerCss).toMatch(/max-height:\s*calc\(100vh\s*-\s*32px\)/);
    expect(bannerCss).toMatch(/overflow:\s*hidden/);
  });

  it("does not subscribe or render inside the cloud window or when updates bridge is absent (R16)", () => {
    mockIsCloudWindow = true;
    const { unmount } = renderHost();
    expect(getStateMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    unmount();

    mockIsCloudWindow = false;
    window.api = {
      ...originalApi,
      updates: undefined
    } as Window["api"];
    renderHost();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
