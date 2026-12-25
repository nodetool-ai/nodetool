import { app, BrowserWindow, Notification } from "electron";
import { autoUpdater, ProgressInfo, UpdateInfo } from "electron-updater";
import log from "electron-log";
import { execFile } from "child_process";
import path from "path";
import fs from "fs";
import { isCloudWindowId } from "./cloudWindow";
import { logMessage } from "./logger";
import { getMainWindow } from "./state";
import {
  type AppUpdateErrorCode,
  type AppUpdateIpcResult,
  type AppUpdateState,
  IpcChannels,
  type UpdateChannel,
} from "./types.d";
import {
  getDefaultUpdateChannel,
  getUpdateChannel,
  readSettings,
  readSettingsAsync,
} from "./settings";
import { isBoolean, isNumber, isObjectLike, isString } from "./typePredicates";
import { errorMessage } from "./utils";
import { isTrustedAppOrigin } from "./windowSecurity";

/** How often a running app checks for a newer release after the launch check. */
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const RELEASES_URL = "https://github.com/nodetool-ai/nodetool/releases";
const WINDOWS_STOP_RESOURCES_TIMEOUT_MS = 5000;
const WINDOWS_KILL_GRACE_MS = 500;
const WINDOWS_DAEMON_GRACEFUL_STOP_TIMEOUT_MS = 15_000;
const WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS = 5000;
const WINDOWS_DAEMON_STATUS_POLL_INTERVAL_MS = 150;

interface CancellableToken {
  cancel(): void;
  readonly cancelled?: boolean;
}

type AppUpdateStateDraft = Omit<AppUpdateState, "revision">;

let eventsRegistered = false;
let checkTimer: NodeJS.Timeout | null = null;
let updateDownloaded = false;
let downloadedChannel: UpdateChannel | null = null;
let quitHandlerArmedOnDownload = false;
let invalidatedPreviousDownload = false;
let desiredAutoInstallOnAppQuit = false;
let pendingOptInInstallOnQuit = false;
let quittingForUpdate = false;
let installInProgress = false;
let installAttemptId = 0;
let installingOptInOnQuit = false;
let optInQuitInstallErrored = false;
let lastInstallError: string | null = null;
let quitWithoutInstallLocked = false;
let checkInFlight: Promise<void> | null = null;
let rawCheckPromise: Promise<unknown> | null = null;
let rawDownloadPromise: Promise<unknown> | null = null;
let downloadInFlight = false;
let activeCheckGeneration = 0;
let activeCheckChannel: UpdateChannel | null = null;
let activeCheckManual = false;
let activeCheckRequestId: number | undefined;
let activeCancellationToken: CancellableToken | null = null;
let eventsSuppressedForInvalidatedCheck = false;
let activeNotification: Notification | null = null;
let beforeUpdateQuitHandler: (() => Promise<boolean | void>) | null = null;
let updateInstallFailedHandler: (() => void | Promise<void>) | null = null;
let stateRevision = 1;
let manualRequestCounter = 0;

function safeAppVersion(): string {
  return app?.getVersion?.() ?? "";
}

function createInitialUpdateState(): AppUpdateState {
  const currentVersion = safeAppVersion();
  return {
    status: app?.isPackaged ? "idle" : "unsupported",
    revision: stateRevision,
    currentVersion,
    channel: getDefaultUpdateChannel(currentVersion),
  };
}

let currentState: AppUpdateState = createInitialUpdateState();

/**
 * Auto-updater module using electron-updater against GitHub Releases.
 *
 * Maintains a replayable AppUpdateState snapshot so renderer windows can pull
 * current status on mount and subscribe to transitions without missing events
 * emitted during boot navigation or while closed to the tray.
 */

function isEligibleUpdateWindow(w: BrowserWindow): boolean {
  if (w.isDestroyed?.()) {
    return false;
  }
  const id = w.webContents?.id;
  if (isNumber(id) && isCloudWindowId(id)) {
    return false;
  }
  const url = w.webContents?.getURL?.() ?? "";
  if (url && !isTrustedAppOrigin(url)) {
    return false;
  }
  return true;
}

function broadcastUpdateState(): void {
  if (!BrowserWindow?.getAllWindows) {
    return;
  }
  for (const w of BrowserWindow.getAllWindows()) {
    if (!isEligibleUpdateWindow(w)) {
      continue;
    }
    w.webContents.send(IpcChannels.UPDATE_STATE_CHANGED, currentState);
  }
}

function setUpdateState(next: AppUpdateStateDraft): AppUpdateState {
  stateRevision += 1;
  const state: AppUpdateState = {
    status: next.status,
    revision: stateRevision,
    currentVersion: next.currentVersion,
    channel: next.channel,
  };
  if (next.requestId !== undefined) state.requestId = next.requestId;
  if (next.version !== undefined) state.version = next.version;
  if (next.releaseUrl !== undefined) state.releaseUrl = next.releaseUrl;
  if (next.downloading !== undefined) state.downloading = next.downloading;
  if (next.percent !== undefined) state.percent = next.percent;
  if (next.transferred !== undefined) state.transferred = next.transferred;
  if (next.total !== undefined) state.total = next.total;
  if (next.bytesPerSecond !== undefined) state.bytesPerSecond = next.bytesPerSecond;
  if (next.errorCode !== undefined) state.errorCode = next.errorCode;
  if (next.error !== undefined) state.error = next.error;
  if (next.manualCheck !== undefined) state.manualCheck = next.manualCheck;
  if (next.downloadFailed !== undefined) state.downloadFailed = next.downloadFailed;

  currentState = state;
  broadcastUpdateState();
  return currentState;
}

function releaseUrlForVersion(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`;
}

/**
 * Checks if the app-update.yml file exists in the expected location.
 * This file is required by electron-updater and is generated by electron-builder.
 */
function isAppUpdateConfigPresent(): boolean {
  try {
    const resourcesPath = process.resourcesPath;
    const appUpdateYmlPath = path.join(resourcesPath, "app-update.yml");
    const normalizedPath = path.normalize(appUpdateYmlPath);

    const exists = fs.existsSync(normalizedPath);
    if (!exists) {
      logMessage(
        `app-update.yml not found at expected path: ${normalizedPath}`,
        "warn",
      );
    }
    return exists;
  } catch (err) {
    logMessage(
      `Error checking for app-update.yml: ${errorMessage(err)}`,
      "warn",
    );
    return false;
  }
}

function isMissingAppUpdateConfigError(err: Error): boolean {
  return err.message.includes("ENOENT") && err.message.includes("app-update.yml");
}

function isCancellationError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return (
    err.name === "CancellationError" ||
    /^cancelled$/i.test(err.message.trim())
  );
}

function extractErrorCode(err: unknown): string | undefined {
  if (isObjectLike(err) && "code" in err) {
    const code = err.code;
    return isString(code) ? code : undefined;
  }
  return undefined;
}

function extractStatusCode(err: unknown): number | undefined {
  if (isObjectLike(err) && "statusCode" in err) {
    const status = err.statusCode;
    return isNumber(status) ? status : undefined;
  }
  return undefined;
}

const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "EPIPE",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_CONNECTION_REFUSED",
  "ERR_CONNECTION_RESET",
  "ERR_NETWORK_CHANGED",
  "ERR_PROXY_CONNECTION_FAILED",
  "ERR_SSL_PROTOCOL_ERROR",
  "ERR_CERT_AUTHORITY_INVALID",
  "ERR_TIMED_OUT",
]);

function classifyUpdateError(
  err: unknown,
  options: { phase?: "check" | "download" | "install" } = {},
): AppUpdateErrorCode {
  if (options.phase === "install") {
    return "install";
  }
  const errorObj = err instanceof Error ? err : new Error(String(err));
  const message = errorObj.message;
  const code = extractErrorCode(err);
  const statusCode = extractStatusCode(err);

  if (isMissingAppUpdateConfigError(errorObj)) {
    return "missing-config";
  }

  if (
    code === "ERR_UPDATER_INVALID_SIGNATURE" ||
    /authenticode|not signed by|code signature|signature verification|invalid signature|signer certificate|publisherNames/i.test(
      message,
    )
  ) {
    return "signature";
  }

  if (
    (code && NETWORK_ERROR_CODES.has(code)) ||
    (statusCode !== undefined &&
      (statusCode === 404 || statusCode === 429 || statusCode >= 500)) ||
    /\b(ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_|ERR_NETWORK_|ERR_TIMED_OUT|net::ERR_)\b/i.test(
      message,
    ) ||
    /\bHttpError:\s*(404|429|5\d\d)\b/i.test(message) ||
    /\b(network|socket hang up|timed out|timeout|offline|dns|getaddrinfo|fetch failed)\b/i.test(
      message,
    )
  ) {
    return "network";
  }

  if (
    /quit and install|cannot run installer|no update filepath/i.test(message)
  ) {
    return "install";
  }

  if (
    options.phase === "download" ||
    code === "ERR_UPDATER_SHA512_MISMATCH" ||
    code === "ERR_UPDATER_INVALID_HASH" ||
    /sha512|sha2|checksum|cannot download|failed to download|corrupt/i.test(
      message,
    )
  ) {
    return "download";
  }

  return "unknown";
}

function cancelActiveCheckAndDownload(reason: string): void {
  activeCheckGeneration += 1;
  eventsSuppressedForInvalidatedCheck = true;
  if (activeCancellationToken) {
    try {
      activeCancellationToken.cancel();
    } catch (err) {
      logMessage(
        `Failed to cancel active update download (${reason}): ${errorMessage(err)}`,
        "warn",
      );
    }
    activeCancellationToken = null;
  }
  downloadInFlight = false;
  checkInFlight = null;
  activeCheckChannel = null;
}

function syncAutoInstallOnAppQuit(): void {
  if (
    quitWithoutInstallLocked ||
    !desiredAutoInstallOnAppQuit ||
    invalidatedPreviousDownload ||
    (updateDownloaded && !quitHandlerArmedOnDownload)
  ) {
    autoUpdater.autoInstallOnAppQuit = false;
    return;
  }
  autoUpdater.autoInstallOnAppQuit = true;
}

function invalidateActiveCheckAndDownload(reason: string): void {
  cancelActiveCheckAndDownload(reason);
  if (updateDownloaded || quitHandlerArmedOnDownload) {
    // BaseUpdater retains its quit listener holding the old downloaded file
    // until a fresh download completes; keep autoInstallOnAppQuit false until
    // the new channel actually finishes downloading.
    invalidatedPreviousDownload = true;
  }
  updateDownloaded = false;
  downloadedChannel = null;
  quitHandlerArmedOnDownload = false;
  pendingOptInInstallOnQuit = false;
  autoUpdater.autoInstallOnAppQuit = false;
  activeNotification?.close?.();
  activeNotification = null;
}

async function waitForPriorUpdaterWorkToSettle(): Promise<void> {
  const pending: Promise<unknown>[] = [];
  if (rawCheckPromise) {
    pending.push(rawCheckPromise);
  }
  if (rawDownloadPromise) {
    pending.push(rawDownloadPromise);
  }
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

function configureUpdaterFeed(
  settings: Record<string, unknown>,
  currentVersion: string,
): UpdateChannel {
  const updateChannel = getUpdateChannel(settings, currentVersion);
  const allowPrerelease = updateChannel === "nightly";

  autoUpdater.channel = updateChannel;
  autoUpdater.allowPrerelease = allowPrerelease;
  // The channel setter turns downgrades on. Keep them only after a channel
  // switch, where the other channel's newest build can be older, so a
  // re-published older release cannot roll back users on their own channel.
  autoUpdater.allowDowngrade =
    updateChannel !== getDefaultUpdateChannel(currentVersion);
  // Signed Windows installers remove the stale pre-signing .blockmap, so skip
  // the differential attempt that would otherwise always 404 before full download.
  autoUpdater.disableDifferentialDownload = process.platform === "win32";

  const feedUrl = {
    provider: "github",
    owner: "nodetool-ai",
    repo: "nodetool",
    updaterCacheDirName: "nodetool-updater",
  } as const;
  autoUpdater.setFeedURL(
    updateChannel === "nightly" ? { ...feedUrl, channel: "nightly" } : feedUrl,
  );
  autoUpdater.logger = log;

  logMessage(
    `Auto-updater using ${updateChannel} channel (allowPrerelease=${allowPrerelease})`,
  );
  return updateChannel;
}

function runUpdateCheck(options: {
  manual: boolean;
  force?: boolean;
  channel?: UpdateChannel;
  requestId?: number;
}): Promise<void> {
  const checkChannel = options.channel ?? currentState.channel;

  if (updateDownloaded || downloadInFlight) {
    return Promise.resolve();
  }
  if (checkInFlight && !options.force) {
    if (options.manual) {
      activeCheckManual = true;
      if (options.requestId !== undefined) {
        activeCheckRequestId = options.requestId;
      }
      setUpdateState({
        ...currentState,
        channel: checkChannel,
        manualCheck: true,
        requestId: options.requestId ?? currentState.requestId,
      });
    }
    return checkInFlight;
  }

  activeCheckGeneration += 1;
  const generation = activeCheckGeneration;
  eventsSuppressedForInvalidatedCheck = false;
  activeCheckChannel = checkChannel;
  activeCheckManual = options.manual;
  activeCheckRequestId = options.requestId;

  setUpdateState({
    status: "checking",
    currentVersion: safeAppVersion(),
    channel: checkChannel,
    manualCheck: options.manual,
    requestId: options.requestId,
  });

  let checkPromise: ReturnType<typeof autoUpdater.checkForUpdates>;
  try {
    checkPromise = autoUpdater.checkForUpdates();
  } catch (err) {
    checkPromise = Promise.reject(err);
  }

  const clearInFlight = (p: Promise<void>) => {
    if (checkInFlight === p) {
      checkInFlight = null;
    }
  };
  const clearRawCheck = (p: Promise<void>) => {
    if (rawCheckPromise === p) {
      rawCheckPromise = null;
    }
  };

  const promise: Promise<void> = Promise.resolve(checkPromise)
    .then((result) => {
      clearInFlight(promise);
      if (generation !== activeCheckGeneration) {
        try {
          result?.cancellationToken?.cancel?.();
        } catch {
          // Ignore cancellation errors on superseded check.
        }
        if (result?.downloadPromise) {
          return Promise.allSettled([result.downloadPromise]).then(() => {
            clearRawCheck(promise);
          });
        }
        clearRawCheck(promise);
        return;
      }
      clearRawCheck(promise);

      // Inactive updater (e.g. Linux Flatpak / non-AppImage) resolves null
      // without emitting any event; settle cleanly instead of hanging.
      if (result === null) {
        if (currentState.status === "checking") {
          setUpdateState({
            status: "unsupported",
            currentVersion: safeAppVersion(),
            channel: checkChannel,
            manualCheck: activeCheckManual,
            requestId: activeCheckRequestId,
          });
        }
        return;
      }

      if (result?.cancellationToken) {
        activeCancellationToken = result.cancellationToken;
      }

      // Attach a rejection handler to downloadPromise: electron-updater rethrows
      // download and signature-verification failures on that promise after
      // emitting "error", which would otherwise surface as an unhandledRejection.
      if (result?.downloadPromise) {
        downloadInFlight = true;
        const trackedDownload = result.downloadPromise.then(
          () => {
            if (rawDownloadPromise === trackedDownload) {
              rawDownloadPromise = null;
            }
            if (generation === activeCheckGeneration) {
              downloadInFlight = false;
              activeCancellationToken = null;
            }
          },
          (err: unknown) => {
            if (rawDownloadPromise === trackedDownload) {
              rawDownloadPromise = null;
            }
            if (generation === activeCheckGeneration) {
              downloadInFlight = false;
              activeCancellationToken = null;
            }
            if (generation !== activeCheckGeneration || isCancellationError(err)) {
              return;
            }
            const errorObj = err instanceof Error ? err : new Error(String(err));
            logMessage(`Failed to download update: ${errorObj.message}`, "warn");
            if (currentState.status !== "error" && !updateDownloaded) {
              setUpdateState({
                ...currentState,
                status: "error",
                errorCode: classifyUpdateError(errorObj, { phase: "download" }),
                error: errorObj.message,
                downloading: false,
                releaseUrl: currentState.releaseUrl ?? RELEASES_URL,
                downloadFailed: true,
              });
            }
          },
        );
        rawDownloadPromise = trackedDownload;
      }
    })
    .catch((err: unknown) => {
      clearInFlight(promise);
      clearRawCheck(promise);
      if (generation !== activeCheckGeneration || isCancellationError(err)) {
        return;
      }
      const errorObj = err instanceof Error ? err : new Error(String(err));
      if (isMissingAppUpdateConfigError(errorObj)) {
        logMessage(
          "Auto-update check skipped: app-update.yml not found. " +
            "Please reinstall from GitHub releases to enable auto-updates.",
          "warn",
        );
        if (options.manual || activeCheckManual) {
          setUpdateState({
            ...currentState,
            status: "error",
            channel: checkChannel,
            manualCheck: true,
            requestId: activeCheckRequestId ?? currentState.requestId,
            downloadFailed: false,
            releaseUrl: RELEASES_URL,
            errorCode: "missing-config",
            error:
              "Update configuration (app-update.yml) is missing. Reinstall NodeTool from GitHub Releases to enable updates.",
          });
        } else {
          setUpdateState({
            status: "idle",
            currentVersion: safeAppVersion(),
            channel: checkChannel,
          });
        }
        return;
      }

      logMessage(`Failed to check for updates: ${errorObj.message}`, "warn");
      if (currentState.status !== "error" && !updateDownloaded) {
        setUpdateState({
          ...currentState,
          status: "error",
          channel: checkChannel,
          errorCode: classifyUpdateError(errorObj, { phase: "check" }),
          error: errorObj.message,
          releaseUrl: currentState.releaseUrl ?? RELEASES_URL,
          manualCheck: currentState.manualCheck || options.manual || activeCheckManual,
          requestId: activeCheckRequestId ?? currentState.requestId,
          downloadFailed: false,
        });
      }
    });

  checkInFlight = promise;
  rawCheckPromise = promise;
  return promise;
}

/**
 * Re-checks while the app runs, since it can stay open in the tray for days.
 * Stops once an update has been downloaded: it installs on the next quit.
 */
function startPeriodicChecks(): void {
  if (checkTimer || updateDownloaded) {
    return;
  }
  checkTimer = setInterval(() => {
    void runUpdateCheck({ manual: false });
  }, UPDATE_CHECK_INTERVAL_MS);
  checkTimer.unref();
}

function stopPeriodicChecks(): void {
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
  }
}

/**
 * Sets up the auto-updater, or applies changed update settings to a running
 * one. Safe to call again after the user toggles auto-updates or switches the
 * update channel.
 */
async function setupAutoUpdater(): Promise<void> {
  if (!app.isPackaged) {
    logMessage("Skipping auto-updater in development mode");
    setUpdateState({
      status: "unsupported",
      currentVersion: safeAppVersion(),
      channel: currentState.channel,
    });
    return;
  }

  let settings: Record<string, unknown>;
  try {
    settings = await readSettingsAsync();
  } catch (err) {
    logMessage(
      `Error reading auto-updates setting: ${errorMessage(err)}`,
      "warn",
    );
    return;
  }

  const currentVersion = safeAppVersion();
  const channel = getUpdateChannel(settings, currentVersion);
  const channelChanged =
    channel !== currentState.channel ||
    (downloadedChannel !== null && downloadedChannel !== channel) ||
    (activeCheckChannel !== null && activeCheckChannel !== channel);

  if (settings.autoUpdatesEnabled !== true) {
    logMessage("Auto-updates disabled by user preference (opt-in required)");
    stopPeriodicChecks();
    autoUpdater.autoDownload = false;
    desiredAutoInstallOnAppQuit = false;
    autoUpdater.autoInstallOnAppQuit = false;
    pendingOptInInstallOnQuit = false;
    if (channelChanged) {
      invalidateActiveCheckAndDownload("channel changed while auto-updates disabled");
      setUpdateState({
        status: "idle",
        currentVersion,
        channel,
      });
    } else if (!updateDownloaded) {
      cancelActiveCheckAndDownload("auto-updates disabled");
      const shouldResetToIdle =
        currentState.status === "checking" ||
        currentState.status === "available" ||
        currentState.status === "downloading";
      setUpdateState(
        shouldResetToIdle
          ? {
              status: "idle",
              currentVersion,
              channel,
            }
          : {
              ...currentState,
              currentVersion,
              channel,
            },
      );
    }
    return;
  }

  if (!isAppUpdateConfigPresent()) {
    logMessage(
      "Auto-update disabled: app-update.yml configuration file is missing. " +
        "This may occur on older installations. Please reinstall the application " +
        "from GitHub releases to enable auto-updates: " +
        RELEASES_URL,
      "warn",
    );
    if (channelChanged) {
      invalidateActiveCheckAndDownload("channel changed with missing update config");
      setUpdateState({
        status: "idle",
        currentVersion,
        channel,
      });
    }
    return;
  }

  try {
    if (channelChanged) {
      invalidateActiveCheckAndDownload("channel switched");
      setUpdateState({
        status: "idle",
        currentVersion,
        channel,
      });
    }
    if (!checkInFlight && !downloadInFlight && (rawCheckPromise || rawDownloadPromise)) {
      const waitGeneration = activeCheckGeneration;
      await waitForPriorUpdaterWorkToSettle();
      if (activeCheckGeneration !== waitGeneration) {
        return;
      }
    }

    const configuredChannel = configureUpdaterFeed(settings, currentVersion);
    autoUpdater.autoDownload = true;
    desiredAutoInstallOnAppQuit = !quitWithoutInstallLocked;
    syncAutoInstallOnAppQuit();

    setupAutoUpdaterEvents();
    if (updateDownloaded || downloadInFlight) {
      // BaseUpdater only registers its quit listener if autoInstallOnAppQuit
      // was true when update-downloaded fired. If auto-updates were enabled
      // afterward on non-darwin, mark pendingOptInInstallOnQuit so main.ts
      // invokes quitAndInstall(true, false) after cleanup on normal quit.
      if (
        updateDownloaded &&
        downloadedChannel === configuredChannel &&
        !quitHandlerArmedOnDownload &&
        !quitWithoutInstallLocked &&
        process.platform !== "darwin"
      ) {
        pendingOptInInstallOnQuit = true;
      }
      setUpdateState({
        ...currentState,
        currentVersion,
        channel: configuredChannel,
      });
    } else {
      void runUpdateCheck({
        manual: false,
        force: true,
        channel: configuredChannel,
      });
    }
    startPeriodicChecks();
  } catch (err) {
    logMessage(
      `Failed to initialize auto-updater: ${errorMessage(err)}`,
      "warn",
    );
  }
}

/**
 * Runs a user-initiated check for updates, regardless of whether background
 * auto-updates are opted in. Always emits a new `requestId` so dismissed
 * banners resurface.
 */
async function checkForUpdatesManually(): Promise<AppUpdateState> {
  manualRequestCounter += 1;
  const requestId = manualRequestCounter;
  const currentVersion = safeAppVersion();

  if (installInProgress) {
    return setUpdateState({
      ...currentState,
      currentVersion,
      manualCheck: true,
      requestId,
    });
  }

  if (!app.isPackaged) {
    return setUpdateState({
      status: "unsupported",
      currentVersion,
      channel: currentState.channel,
      manualCheck: true,
      requestId,
    });
  }

  if (!isAppUpdateConfigPresent()) {
    return setUpdateState({
      status: "error",
      currentVersion,
      channel: currentState.channel,
      manualCheck: true,
      requestId,
      downloadFailed: false,
      releaseUrl: RELEASES_URL,
      errorCode: "missing-config",
      error:
        "Update configuration (app-update.yml) is missing. Reinstall NodeTool from GitHub Releases to enable updates.",
    });
  }

  try {
    const settings = await readSettingsAsync();
    const configuredChannel = getUpdateChannel(settings, currentVersion);
    const channelMismatch =
      (downloadedChannel !== null && downloadedChannel !== configuredChannel) ||
      (activeCheckChannel !== null && activeCheckChannel !== configuredChannel) ||
      currentState.channel !== configuredChannel;

    if (channelMismatch) {
      invalidateActiveCheckAndDownload("channel mismatch on manual check");
      setUpdateState({
        status: "idle",
        currentVersion,
        channel: configuredChannel,
        manualCheck: true,
        requestId,
      });
    } else if (updateDownloaded || downloadInFlight) {
      return setUpdateState({
        ...currentState,
        currentVersion,
        channel: configuredChannel,
        manualCheck: true,
        requestId,
      });
    }

    if (!checkInFlight && !downloadInFlight && (rawCheckPromise || rawDownloadPromise)) {
      const waitGeneration = activeCheckGeneration;
      await waitForPriorUpdaterWorkToSettle();
      if (activeCheckGeneration !== waitGeneration) {
        return getUpdateState();
      }
    }

    configureUpdaterFeed(settings, currentVersion);
    autoUpdater.autoDownload = true;
    desiredAutoInstallOnAppQuit =
      !quitWithoutInstallLocked && settings.autoUpdatesEnabled === true;
    syncAutoInstallOnAppQuit();

    setupAutoUpdaterEvents();
    await runUpdateCheck({
      manual: true,
      channel: configuredChannel,
      requestId,
    });
  } catch (err) {
    const message = errorMessage(err);
    logMessage(`Manual update check failed: ${message}`, "warn");
    setUpdateState({
      ...currentState,
      status: "error",
      currentVersion,
      manualCheck: true,
      requestId,
      downloadFailed: false,
      releaseUrl: RELEASES_URL,
      errorCode: classifyUpdateError(err, { phase: "check" }),
      error: message,
    });
  }

  return getUpdateState();
}

function showUpdateNotification(
  title: string,
  body: string,
  onClick: () => void,
): void {
  if (!Notification?.isSupported?.()) {
    return;
  }
  activeNotification?.close?.();
  const notification = new Notification({ title, body });
  activeNotification = notification;
  notification.on("click", () => {
    if (activeNotification === notification) {
      activeNotification = null;
    }
    onClick();
  });
  notification.on("close", () => {
    if (activeNotification === notification) {
      activeNotification = null;
    }
  });
  notification.show();
}

function handleInstallFailure(message: string): void {
  installAttemptId += 1;
  lastInstallError = message;
  if (updateDownloaded || quitHandlerArmedOnDownload) {
    invalidatedPreviousDownload = true;
  }
  quittingForUpdate = false;
  installInProgress = false;
  updateDownloaded = false;
  downloadedChannel = null;
  quitHandlerArmedOnDownload = false;
  pendingOptInInstallOnQuit = false;
  autoUpdater.autoInstallOnAppQuit = false;
  setUpdateState({
    ...currentState,
    status: "error",
    errorCode: "install",
    error: message,
    downloading: false,
    releaseUrl: currentState.releaseUrl ?? RELEASES_URL,
    manualCheck: true,
    downloadFailed: false,
  });
  const onFailed = updateInstallFailedHandler;
  if (onFailed) {
    try {
      void Promise.resolve(onFailed()).catch((err: unknown) => {
        logMessage(
          `Recovery after update install failure encountered an error: ${errorMessage(err)}`,
          "warn",
        );
      });
    } catch (err) {
      logMessage(
        `Recovery after update install failure threw synchronously: ${errorMessage(err)}`,
        "warn",
      );
    }
  }
}

function setupAutoUpdaterEvents(): void {
  if (eventsRegistered) {
    return;
  }
  eventsRegistered = true;

  autoUpdater.on("checking-for-update", () => {
    if (eventsSuppressedForInvalidatedCheck || installInProgress) {
      return;
    }
    logMessage("Checking for updates...");
    if (currentState.status !== "checking" && !updateDownloaded) {
      setUpdateState({
        status: "checking",
        currentVersion: safeAppVersion(),
        channel: activeCheckChannel ?? currentState.channel,
        manualCheck: currentState.manualCheck,
        requestId: currentState.requestId,
      });
    }
  });

  autoUpdater.on("update-available", (info: UpdateInfo) => {
    try {
      if (eventsSuppressedForInvalidatedCheck || installInProgress) {
        logMessage(
          `Ignoring stale update-available event (${info.version}) after updater settings changed`,
        );
        return;
      }
      logMessage(`Update available: ${info.version}`);
      const releaseUrl = releaseUrlForVersion(info.version);
      const willAutoDownload = autoUpdater.autoDownload === true;

      setUpdateState({
        status: "available",
        currentVersion: safeAppVersion(),
        channel: activeCheckChannel ?? currentState.channel,
        version: info.version,
        releaseUrl,
        downloading: willAutoDownload,
        manualCheck: currentState.manualCheck,
        requestId: currentState.requestId,
      });

      const mainWindow = getMainWindow();
      if (mainWindow && isEligibleUpdateWindow(mainWindow)) {
        mainWindow.webContents.send(IpcChannels.UPDATE_AVAILABLE, {
          version: info.version,
          releaseUrl,
          downloaded: false,
        });
      }

      showUpdateNotification(
        "NodeTool Update Available",
        willAutoDownload
          ? `Version ${info.version} is available. Downloading in the background...`
          : `Version ${info.version} is available.`,
        () => {
          const win = getMainWindow();
          if (win && !win.isDestroyed?.()) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
          }
        },
      );
    } catch (err) {
      logMessage(
        `Error handling update-available event: ${errorMessage(err)}`,
        "error",
      );
    }
  });

  autoUpdater.on("update-not-available", () => {
    if (eventsSuppressedForInvalidatedCheck || installInProgress) {
      return;
    }
    logMessage("No updates available");
    setUpdateState({
      status: "up-to-date",
      currentVersion: safeAppVersion(),
      channel: activeCheckChannel ?? currentState.channel,
      manualCheck: currentState.manualCheck,
      requestId: currentState.requestId,
    });
  });

  autoUpdater.on("download-progress", (progress: ProgressInfo) => {
    try {
      if (eventsSuppressedForInvalidatedCheck || installInProgress) {
        return;
      }
      const percent = Number.isFinite(progress.percent)
        ? Math.max(0, Math.min(100, Math.round(progress.percent)))
        : currentState.percent;
      setUpdateState({
        ...currentState,
        status: "downloading",
        downloading: true,
        percent,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      });
    } catch (err) {
      logMessage(
        `Error handling download progress: ${errorMessage(err)}`,
        "error",
      );
    }
  });

  autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
    try {
      if (eventsSuppressedForInvalidatedCheck) {
        logMessage(
          `Ignoring downloaded update (${info.version}) from invalidated channel or disabled check`,
        );
        autoUpdater.autoInstallOnAppQuit = false;
        return;
      }
      logMessage(`Update downloaded: ${info.version}`);
      // Runs synchronously inside dispatchUpdateDownloaded() before
      // BaseUpdater.addQuitHandler() or MacUpdater checks autoInstallOnAppQuit.
      invalidatedPreviousDownload = false;
      autoUpdater.autoInstallOnAppQuit =
        desiredAutoInstallOnAppQuit && !quitWithoutInstallLocked;
      updateDownloaded = true;
      downloadedChannel = activeCheckChannel ?? currentState.channel;
      quitHandlerArmedOnDownload =
        !quitWithoutInstallLocked && autoUpdater.autoInstallOnAppQuit === true;
      pendingOptInInstallOnQuit = false;
      downloadInFlight = false;
      activeCancellationToken = null;
      stopPeriodicChecks();

      const releaseUrl = releaseUrlForVersion(info.version);
      setUpdateState({
        status: "downloaded",
        currentVersion: safeAppVersion(),
        channel: downloadedChannel,
        version: info.version,
        releaseUrl,
        downloading: false,
        percent: 100,
        manualCheck: currentState.manualCheck,
        requestId: currentState.requestId,
      });

      const mainWindow = getMainWindow();
      if (mainWindow && isEligibleUpdateWindow(mainWindow)) {
        mainWindow.webContents.send(IpcChannels.UPDATE_AVAILABLE, {
          version: info.version,
          releaseUrl,
          downloaded: true,
        });
      }

      showUpdateNotification(
        "NodeTool Update Ready",
        `Version ${info.version} has been downloaded. Click to restart and install.`,
        () => {
          logMessage("User clicked update notification — restarting to install");
          void quitAndInstallUpdate();
        },
      );
    } catch (err) {
      logMessage(
        `Error handling update-downloaded event: ${errorMessage(err)}`,
        "error",
      );
    }
  });

  autoUpdater.on("update-cancelled", () => {
    logMessage("Update download cancelled");
    downloadInFlight = false;
    activeCancellationToken = null;
  });

  autoUpdater.on("error", (err: Error) => {
    if (isCancellationError(err)) {
      return;
    }

    if (installingOptInOnQuit) {
      optInQuitInstallErrored = true;
      logMessage(`Opt-in quit update install error: ${err.message}`, "warn");
      return;
    }

    if (installInProgress) {
      logMessage(`Update install error: ${err.message}`, "error");
      handleInstallFailure(err.message);
      return;
    }

    if (eventsSuppressedForInvalidatedCheck) {
      logMessage(
        `Ignoring update error from invalidated check: ${err.message}`,
        "warn",
      );
      return;
    }

    if (isMissingAppUpdateConfigError(err)) {
      logMessage(
        "Auto-update error: app-update.yml not found. " +
          "This is expected on older installations. " +
          "Please reinstall from GitHub releases to enable auto-updates.",
        "warn",
      );
      if (currentState.manualCheck) {
        setUpdateState({
          ...currentState,
          status: "error",
          errorCode: "missing-config",
          downloading: false,
          downloadFailed: false,
          releaseUrl: RELEASES_URL,
          error:
            "Update configuration (app-update.yml) is missing. Reinstall NodeTool from GitHub Releases to enable updates.",
        });
      }
      return;
    }

    logMessage(`Update error: ${err.message}`, "error");
    const hadDownloadedUpdate = updateDownloaded;
    if (hadDownloadedUpdate) {
      // Clear stale download state (e.g. native staging error after
      // update-downloaded) so manual retry initiates a fresh check.
      if (quitHandlerArmedOnDownload) {
        invalidatedPreviousDownload = true;
      }
      updateDownloaded = false;
      downloadedChannel = null;
      quitHandlerArmedOnDownload = false;
      pendingOptInInstallOnQuit = false;
      autoUpdater.autoInstallOnAppQuit = false;
    }
    const wasDownloading =
      currentState.status === "available" || currentState.status === "downloading";
    setUpdateState({
      ...currentState,
      status: "error",
      errorCode: classifyUpdateError(err, {
        phase: hadDownloadedUpdate
          ? "install"
          : wasDownloading
            ? "download"
            : "check",
      }),
      error: err.message,
      downloading: false,
      releaseUrl: currentState.releaseUrl ?? RELEASES_URL,
      downloadFailed: wasDownloading,
    });
  });
}

export interface StopBundledProcessesResult {
  readonly ok: boolean;
  readonly remainingPids: number[];
  readonly error?: string;
}

export type InspectedProcessState = "running" | "exited" | "lookup_error";

export interface InspectedProcessInfo {
  readonly state?: InspectedProcessState;
  readonly exists: boolean;
  readonly pid: number;
  readonly executablePath?: string;
  readonly creationDate?: string;
  /** True when OS/CIM inspection itself failed (fails closed on ownership check; never treated as confirmed exit). */
  readonly lookupFailed?: boolean;
  readonly error?: string;
}

export interface GracefulDaemonStopContext {
  readonly daemonBinary: string;
  readonly databasePaths: readonly string[];
  readonly resourcesDir: string;
  readonly timeoutMs: number;
}

export interface StopBundledProcessesOptions {
  readonly platform?: NodeJS.Platform;
  readonly isPackaged?: boolean;
  readonly resourcesPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly currentPid?: number;
  readonly timeoutMs?: number;
  readonly killGraceMs?: number;
  readonly daemonStopTimeoutMs?: number;
  readonly daemonPollIntervalMs?: number;
  readonly daemonDatabasePaths?: readonly string[];
  readonly existsSync?: (filePath: string) => boolean;
  readonly readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
  readonly canonicalizePath?: (filePath: string) => string;
  readonly inspectProcess?: (
    pid: number,
    timeoutMs: number,
  ) => Promise<InspectedProcessInfo>;
  readonly requestGracefulDaemonStop?: (
    context: GracefulDaemonStopContext,
  ) => Promise<void>;
  readonly execFile?: typeof execFile;
}

function resolveBundledDaemonDatabasePaths(
  env: NodeJS.ProcessEnv,
  explicitPaths?: readonly string[],
): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  const add = (candidate: string | undefined | null): void => {
    const trimmed = candidate?.trim();
    if (!trimmed) {
      return;
    }
    const resolved = path.win32.resolve(trimmed);
    const key = resolved.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(resolved);
    }
  };

  if (explicitPaths) {
    for (const candidate of explicitPaths) {
      add(candidate);
    }
    return results;
  }

  add(env.DB_PATH);
  try {
    const settings = readSettings?.();
    if (isObjectLike(settings) && Array.isArray(settings.vaults)) {
      for (const entry of settings.vaults) {
        if (isObjectLike(entry) && isString(entry.dbPath)) {
          add(entry.dbPath);
        }
      }
    }
  } catch {
    // Ignore settings read errors during shutdown.
  }

  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData) {
    add(path.win32.join(localAppData, "nodetool", "nodetool.sqlite3"));
  } else {
    const userProfile = env.USERPROFILE?.trim();
    if (userProfile) {
      add(
        path.win32.join(
          userProfile,
          "AppData",
          "Local",
          "nodetool",
          "nodetool.sqlite3",
        ),
      );
    }
  }

  return results;
}

function defaultCanonicalizeWindowsPath(
  filePath: string,
  platform: NodeJS.Platform,
): string {
  const resolved = path.win32.resolve(filePath);
  if (platform === "win32" && process.platform === "win32") {
    try {
      return path.win32.resolve(fs.realpathSync.native(resolved));
    } catch {
      return resolved;
    }
  }
  return resolved;
}

function isExecutableInsideResourcesDir(
  executablePath: string | undefined,
  canonicalResourcesDir: string,
  canonicalize: (filePath: string) => string,
): boolean {
  const trimmed = executablePath?.trim();
  if (!trimmed) {
    return false;
  }
  const canonicalExe = canonicalize(trimmed);
  const normalizedPrefix = `${canonicalResourcesDir.replace(/[\\/]+$/, "")}\\`.toLowerCase();
  return canonicalExe.toLowerCase().startsWith(normalizedPrefix);
}

interface BoundedDaemonCliResult {
  readonly ok: boolean;
  readonly notRunning: boolean;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly error?: string;
}

function runBoundedDaemonCli(
  execFileImpl: typeof execFile,
  daemonBinary: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<BoundedDaemonCliResult> {
  return new Promise<BoundedDaemonCliResult>((resolve) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: BoundedDaemonCliResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      if (settled) {
        return;
      }
      try {
        if (!child?.kill?.("SIGKILL")) {
          child?.kill?.();
        }
      } catch {
        // Process already exited.
      }
      finish({
        ok: false,
        notRunning: false,
        timedOut: true,
        stdout: "",
        error: `Timed out after ${timeoutMs}ms`,
      });
    }, Math.max(1, timeoutMs));
    timer.unref?.();

    try {
      child = execFileImpl(
        daemonBinary,
        [...args],
        {
          env,
          windowsHide: true,
          timeout: Math.max(1, timeoutMs),
          encoding: "utf8",
        },
        (err, stdout, stderr) => {
          if (settled) {
            return;
          }
          const stdoutStr = isString(stdout) ? stdout : String(stdout ?? "");
          const stderrStr = isString(stderr) ? stderr : String(stderr ?? "");
          if (err) {
            const msg = errorMessage(err);
            const notRunning =
              stderrStr.includes("(no_daemon)") || msg.includes("(no_daemon)");
            finish({
              ok: false,
              notRunning,
              timedOut: false,
              stdout: stdoutStr,
              error: stderrStr.trim() || msg,
            });
            return;
          }
          finish({ ok: true, notRunning: false, timedOut: false, stdout: stdoutStr });
        },
      );
    } catch (spawnErr) {
      finish({
        ok: false,
        notRunning: false,
        timedOut: false,
        stdout: "",
        error: errorMessage(spawnErr),
      });
    }
  });
}

interface DaemonStatusSnapshot {
  readonly pid: number;
  readonly instanceId?: string;
  readonly draining?: boolean;
}

function parseDaemonStatusOutput(stdout: string): DaemonStatusSnapshot | null {
  const cleaned = stdout.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (!isObjectLike(parsed) || Array.isArray(parsed)) {
      return null;
    }
    if (
      !isNumber(parsed.pid) ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid <= 0
    ) {
      return null;
    }
    const instanceId =
      isString(parsed.instanceId) && parsed.instanceId.trim().length > 0
        ? parsed.instanceId.trim()
        : undefined;
    return {
      pid: parsed.pid,
      instanceId,
      draining: isBoolean(parsed.draining) ? parsed.draining : undefined,
    };
  } catch {
    return null;
  }
}

interface LockHolderSnapshot {
  readonly pid: number;
  readonly instanceId?: string;
  readonly draining: boolean;
}

function readLockHolderSnapshot(
  dbPath: string,
  readFileSyncImpl: (filePath: string, encoding: BufferEncoding) => string,
): LockHolderSnapshot | null {
  try {
    const lockPath = path.win32.join(path.win32.dirname(dbPath), "writer.lock");
    const raw = readFileSyncImpl(lockPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isObjectLike(parsed) || Array.isArray(parsed)) {
      return null;
    }
    if (
      isNumber(parsed.pid) &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      const instanceId =
        isString(parsed.instanceId) && parsed.instanceId.trim().length > 0
          ? parsed.instanceId.trim()
          : undefined;
      return {
        pid: parsed.pid,
        instanceId,
        draining: parsed.draining === true,
      };
    }
  } catch {
    // Missing or unreadable lock file means no lock holder was observed.
  }
  return null;
}

/**
 * Builds the PowerShell command that inspects one live Windows process by PID
 * via `Win32_Process` with `-ErrorAction Stop` (never `-ErrorAction SilentlyContinue`)
 * and emits compact UTF-8 JSON with an explicit `state` distinguishing
 * `"running"`, `"exited"`, and `"lookup_error"` (`ASTRA2-2`).
 */
function buildInspectWindowsProcessScript(): string {
  return [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$targetPid = [int]$env:NODETOOL_INSPECT_PID",
    "try { $proc = Get-CimInstance Win32_Process -Filter \"ProcessId = $targetPid\" -ErrorAction Stop | Select-Object -First 1; if (-not $proc) { [PSCustomObject]@{ state = 'exited'; exists = $false; pid = $targetPid } | ConvertTo-Json -Compress } else { $created = if ($proc.CreationDate) { $proc.CreationDate.ToUniversalTime().ToString('o') } else { '' }; [PSCustomObject]@{ state = 'running'; exists = $true; pid = [int]$proc.ProcessId; executablePath = [string]$proc.ExecutablePath; creationDate = $created } | ConvertTo-Json -Compress } } catch { [PSCustomObject]@{ state = 'lookup_error'; exists = $false; pid = $targetPid; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress }",
  ].join("; ");
}

function isProcessLookupError(info: InspectedProcessInfo): boolean {
  return info.state === "lookup_error" || info.lookupFailed === true;
}

function isProcessConfirmedExited(info: InspectedProcessInfo): boolean {
  return !isProcessLookupError(info) && (info.state === "exited" || !info.exists);
}

function parseInspectWindowsProcessOutput(
  stdout: string,
  expectedPid: number,
): InspectedProcessInfo | null {
  const cleaned = stdout.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return null;
  }
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const candidates = lines.length > 1 ? [cleaned, lines[lines.length - 1]] : [cleaned];
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (!isObjectLike(parsed) || Array.isArray(parsed)) {
        continue;
      }
      const pid =
        isNumber(parsed.pid) && Number.isInteger(parsed.pid) && parsed.pid > 0
          ? parsed.pid
          : expectedPid;
      const rawState = isString(parsed.state) ? parsed.state : undefined;
      if (rawState === "lookup_error") {
        return {
          state: "lookup_error",
          exists: false,
          pid,
          lookupFailed: true,
          error: isString(parsed.error) && parsed.error.trim().length > 0 ? parsed.error.trim() : undefined,
        };
      }
      if (rawState === "exited") {
        return { state: "exited", exists: false, pid };
      }
      if (rawState === "running") {
        return {
          state: "running",
          exists: true,
          pid,
          executablePath: isString(parsed.executablePath)
            ? parsed.executablePath
            : undefined,
          creationDate:
            isString(parsed.creationDate) && parsed.creationDate.trim().length > 0
              ? parsed.creationDate.trim()
              : undefined,
        };
      }
      if (rawState !== undefined) {
        continue;
      }
      if (!isBoolean(parsed.exists)) {
        continue;
      }
      if (!parsed.exists) {
        return { state: "exited", exists: false, pid };
      }
      return {
        state: "running",
        exists: true,
        pid,
        executablePath: isString(parsed.executablePath)
          ? parsed.executablePath
          : undefined,
        creationDate:
          isString(parsed.creationDate) && parsed.creationDate.trim().length > 0
            ? parsed.creationDate.trim()
            : undefined,
      };
    } catch {
      // Try next line.
    }
  }
  return null;
}

function inspectWindowsProcessViaPowerShell(
  execFileImpl: typeof execFile,
  powershellPath: string,
  pid: number,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<InspectedProcessInfo> {
  const script = buildInspectWindowsProcessScript();
  const childEnv: NodeJS.ProcessEnv = { ...env };
  for (const key of Object.keys(childEnv)) {
    if (key.toLowerCase() === "psmodulepath") {
      delete childEnv[key];
    }
  }
  childEnv.PSModulePath = "";
  childEnv.NODETOOL_INSPECT_PID = String(pid);

  return new Promise<InspectedProcessInfo>((resolve) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (info: InspectedProcessInfo): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(info);
    };

    timer = setTimeout(() => {
      if (settled) {
        return;
      }
      try {
        if (!child?.kill?.("SIGKILL")) {
          child?.kill?.();
        }
      } catch {
        // Process already exited.
      }
      finish({
        state: "lookup_error",
        exists: false,
        pid,
        lookupFailed: true,
        error: `Timed out inspecting PID ${pid} after ${timeoutMs}ms`,
      });
    }, Math.max(1, timeoutMs));
    timer.unref?.();

    try {
      child = execFileImpl(
        powershellPath,
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          env: childEnv,
          windowsHide: true,
          timeout: Math.max(1, timeoutMs),
          encoding: "utf8",
        },
        (err, stdout) => {
          if (settled) {
            return;
          }
          if (err) {
            finish({
              state: "lookup_error",
              exists: false,
              pid,
              lookupFailed: true,
              error: errorMessage(err),
            });
            return;
          }
          const stdoutStr = isString(stdout) ? stdout : String(stdout ?? "");
          const parsed = parseInspectWindowsProcessOutput(stdoutStr, pid);
          finish(
            parsed ?? {
              state: "lookup_error",
              exists: false,
              pid,
              lookupFailed: true,
              error: "Process inspection returned no structured status",
            },
          );
        },
      );
    } catch (spawnErr) {
      finish({
        state: "lookup_error",
        exists: false,
        pid,
        lookupFailed: true,
        error: errorMessage(spawnErr),
      });
    }
  });
}

function sleepBounded(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(1, ms));
    timer.unref?.();
  });
}

interface VerifiedOwnedDaemonProcess {
  readonly pid: number;
  readonly instanceId?: string;
  readonly executablePath: string;
  readonly creationDate?: string;
}

type OwnedProcessVerdict = "still_owned" | "exited" | "lookup_error";

function evaluateOwnedProcess(
  live: InspectedProcessInfo,
  owner: VerifiedOwnedDaemonProcess,
  canonicalResourcesDir: string,
  canonicalize: (filePath: string) => string,
): OwnedProcessVerdict {
  if (isProcessLookupError(live)) {
    return "lookup_error";
  }
  if (isProcessConfirmedExited(live)) {
    return "exited";
  }
  if (
    owner.creationDate &&
    live.creationDate &&
    live.creationDate !== owner.creationDate
  ) {
    // PID was reused by a newer process, so the original daemon has exited.
    return "exited";
  }
  if (
    !isExecutableInsideResourcesDir(
      live.executablePath,
      canonicalResourcesDir,
      canonicalize,
    )
  ) {
    // PID now points to an executable outside resources/, so the owned daemon exited.
    return "exited";
  }
  return "still_owned";
}

type InstanceDrainState =
  | "no_daemon"
  | "foreign"
  | "exited"
  | "drain_timed_out"
  | "unsafe_abort";

interface InstanceDrainEntry {
  readonly dbPath: string;
  readonly state: InstanceDrainState;
  readonly pid?: number;
  readonly instanceId?: string;
  readonly reason?: string;
}

interface GracefulDaemonStopOutcome {
  readonly entries: readonly InstanceDrainEntry[];
  readonly abortForceTermination: boolean;
  readonly abortReason?: string;
  readonly protectedPids: readonly number[];
}

async function waitForVerifiedOwnedDaemonDrain(options: {
  readonly dbPath: string;
  readonly verifiedOwner: VerifiedOwnedDaemonProcess;
  readonly deadline: number;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly canonicalResourcesDir: string;
  readonly canonicalizePath: (filePath: string) => string;
  readonly inspectProcess: (
    pid: number,
    timeoutMs: number,
  ) => Promise<InspectedProcessInfo>;
}): Promise<InstanceDrainEntry> {
  const {
    dbPath,
    verifiedOwner,
    deadline,
    timeoutMs,
    pollIntervalMs,
    canonicalResourcesDir,
    canonicalizePath,
    inspectProcess,
  } = options;

  for (;;) {
    const remainingForPoll = deadline - Date.now();
    if (remainingForPoll <= 0) {
      // Revalidate PID + executable path + creation date at deadline expiry;
      // if CIM lookup itself fails, abort forced termination rather than killing blindly (ASTRA2-2).
      // Use at least WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS (5000 ms) so a PowerShell/CIM
      // cold start does not time out into lookup_error -> unsafe_abort (OPUS-2).
      const revalidated = await inspectProcess(
        verifiedOwner.pid,
        WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS,
      );
      const verdict = evaluateOwnedProcess(
        revalidated,
        verifiedOwner,
        canonicalResourcesDir,
        canonicalizePath,
      );
      if (verdict === "exited") {
        return {
          dbPath,
          state: "exited",
          pid: verifiedOwner.pid,
          instanceId: verifiedOwner.instanceId,
        };
      }
      if (verdict === "lookup_error") {
        const reason = `Could not verify drain completion for PID ${verifiedOwner.pid} (${revalidated.error ?? "CIM lookup_error"}); aborting forced process termination`;
        logMessage(reason, "warn");
        return {
          dbPath,
          state: "unsafe_abort",
          pid: verifiedOwner.pid,
          instanceId: verifiedOwner.instanceId,
          reason,
        };
      }
      logMessage(
        `Graceful daemon drain timed out after ${timeoutMs}ms for ${dbPath} (PID ${verifiedOwner.pid} still alive); falling back to forced process termination`,
        "warn",
      );
      return {
        dbPath,
        state: "drain_timed_out",
        pid: verifiedOwner.pid,
        instanceId: verifiedOwner.instanceId,
      };
    }

    const live = await inspectProcess(verifiedOwner.pid, remainingForPoll);
    const verdict = evaluateOwnedProcess(
      live,
      verifiedOwner,
      canonicalResourcesDir,
      canonicalizePath,
    );
    if (verdict === "exited") {
      return {
        dbPath,
        state: "exited",
        pid: verifiedOwner.pid,
        instanceId: verifiedOwner.instanceId,
      };
    }

    // Both "still_owned" and "lookup_error" keep waiting until confirmed exit or deadline.
    const remainingBeforeSleep = deadline - Date.now();
    if (remainingBeforeSleep <= 0) {
      continue;
    }
    await sleepBounded(Math.min(pollIntervalMs, remainingBeforeSleep));
  }
}

async function requestBundledDaemonGracefulStop(options: {
  readonly daemonBinary: string;
  readonly databasePaths: readonly string[];
  readonly canonicalResourcesDir: string;
  readonly currentPid: number;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly env: NodeJS.ProcessEnv;
  readonly execFile: typeof execFile;
  readonly readFileSync: (filePath: string, encoding: BufferEncoding) => string;
  readonly canonicalizePath: (filePath: string) => string;
  readonly inspectProcess: (
    pid: number,
    timeoutMs: number,
  ) => Promise<InspectedProcessInfo>;
}): Promise<GracefulDaemonStopOutcome> {
  const {
    daemonBinary,
    databasePaths,
    canonicalResourcesDir,
    currentPid,
    timeoutMs,
    pollIntervalMs,
    env,
    execFile: execFileImpl,
    readFileSync: readFileSyncImpl,
    canonicalizePath,
    inspectProcess,
  } = options;
  const entries: InstanceDrainEntry[] = [];
  const protectedPids = new Set<number>();

  const buildOutcome = (): GracefulDaemonStopOutcome => {
    const abortEntry = entries.find((entry) => entry.state === "unsafe_abort");
    return {
      entries,
      abortForceTermination: abortEntry !== undefined,
      abortReason: abortEntry?.reason,
      protectedPids: Array.from(protectedPids),
    };
  };

  for (const dbPath of databasePaths) {
    // Compute the stop/drain deadline per database path so one slow vault
    // cannot starve or abort subsequent vaults (OPUS-2).
    const perPathTimeoutMs = Math.max(1, timeoutMs);
    const deadline = Date.now() + perPathTimeoutMs;
    const remainingForInspect = Math.max(1, deadline - Date.now());

    // 1. Read-only live endpoint inspection (NEVER pass --start).
    const statusRes = await runBoundedDaemonCli(
      execFileImpl,
      daemonBinary,
      ["status", "--database", dbPath],
      remainingForInspect,
      env,
    );

    let targetPid: number | null = null;
    let targetInstanceId: string | undefined;
    let alreadyDraining = false;

    if (statusRes.ok) {
      const snapshot = parseDaemonStatusOutput(statusRes.stdout);
      if (!snapshot) {
        const reason = `Live daemon status inspection for ${dbPath} omitted a valid serving PID; aborting forced process termination`;
        logMessage(reason, "warn");
        entries.push({ dbPath, state: "unsafe_abort", reason });
        return buildOutcome();
      }
      targetPid = snapshot.pid;
      targetInstanceId = snapshot.instanceId;
      alreadyDraining = snapshot.draining === true;
    } else if (statusRes.notRunning) {
      // Listener may already be closed while an owned daemon finishes draining SQL;
      // check writer.lock so we still wait on its PID before any forced kill (F1 / SOL-1).
      const lockHolder = readLockHolderSnapshot(dbPath, readFileSyncImpl);
      if (!lockHolder || !lockHolder.draining) {
        entries.push({ dbPath, state: "no_daemon" });
        continue;
      }
      targetPid = lockHolder.pid;
      targetInstanceId = lockHolder.instanceId;
      alreadyDraining = true;
    } else {
      // OPUS-1: status inspection can fail for unreachable vaults (disconnected drive,
      // dead share, denied folder) or a foreign daemon with an incompatible wire version.
      // Inspect writer.lock and abort forced termination ONLY when the lock holder is
      // owned by this installation and still alive, or when inspecting the holder fails
      // (lookup_error). Otherwise treat as no_daemon so updates proceed.
      const detail = statusRes.timedOut
        ? `timed out after ${timeoutMs}ms`
        : statusRes.error ?? "unknown error";
      const lockHolder = readLockHolderSnapshot(dbPath, readFileSyncImpl);
      if (!lockHolder || lockHolder.pid === currentPid) {
        logMessage(
          `Live daemon status inspection failed for ${dbPath} (${detail}) with no active writer.lock holder; skipping`,
          "warn",
        );
        entries.push({ dbPath, state: "no_daemon" });
        continue;
      }

      const inspectTimeoutMs = Math.max(
        deadline - Date.now(),
        WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS,
      );
      const lockInspected = await inspectProcess(lockHolder.pid, inspectTimeoutMs);
      if (isProcessLookupError(lockInspected)) {
        const reason = `Live daemon status inspection failed for ${dbPath} (${detail}) and writer.lock holder PID ${lockHolder.pid} could not be inspected (${lockInspected.error ?? "CIM lookup_error"}); aborting forced process termination`;
        logMessage(reason, "warn");
        protectedPids.add(lockHolder.pid);
        entries.push({
          dbPath,
          state: "unsafe_abort",
          pid: lockHolder.pid,
          instanceId: lockHolder.instanceId,
          reason,
        });
        return buildOutcome();
      }
      if (isProcessConfirmedExited(lockInspected)) {
        logMessage(
          `Live daemon status inspection failed for ${dbPath} (${detail}) and writer.lock holder PID ${lockHolder.pid} already exited; skipping`,
          "info",
        );
        entries.push({ dbPath, state: "no_daemon" });
        continue;
      }
      if (
        !lockInspected.executablePath ||
        !isExecutableInsideResourcesDir(
          lockInspected.executablePath,
          canonicalResourcesDir,
          canonicalizePath,
        )
      ) {
        logMessage(
          `Skipping daemon stop for ${dbPath} after status failure (${detail}): writer.lock holder PID ${lockHolder.pid} (${lockInspected.executablePath ?? "unknown"}) is outside ${canonicalResourcesDir}`,
          "info",
        );
        entries.push({ dbPath, state: "no_daemon" });
        continue;
      }

      // Lock holder is owned by this installation and still alive. If it is already
      // draining, wait bounded for exit; if it exits cleanly we can proceed.
      if (lockHolder.draining) {
        const drainEntry = await waitForVerifiedOwnedDaemonDrain({
          dbPath,
          verifiedOwner: {
            pid: lockHolder.pid,
            instanceId: lockHolder.instanceId,
            executablePath: lockInspected.executablePath,
            creationDate: lockInspected.creationDate,
          },
          deadline,
          timeoutMs,
          pollIntervalMs,
          canonicalResourcesDir,
          canonicalizePath,
          inspectProcess,
        });
        if (drainEntry.state === "exited") {
          entries.push({ dbPath, state: "no_daemon" });
          continue;
        }
      }

      protectedPids.add(lockHolder.pid);
      const reason = `Live daemon status inspection failed for ${dbPath} (${detail}) while owned writer.lock holder PID ${lockHolder.pid} is still alive; aborting forced process termination`;
      logMessage(reason, "warn");
      entries.push({
        dbPath,
        state: "unsafe_abort",
        pid: lockHolder.pid,
        instanceId: lockHolder.instanceId,
        reason,
      });
      return buildOutcome();
    }

    if (targetPid === currentPid) {
      entries.push({ dbPath, state: "no_daemon" });
      continue;
    }

    // 2. Ownership check (F2 / ASTRA-4 / SOL-12 / ASTRA2-2): verify the serving PID's
    //    canonical executable path is strictly inside the updating installation's resources/.
    const remainingForOwnerCheck = deadline - Date.now();
    if (remainingForOwnerCheck <= 0) {
      const reason = `Graceful daemon ownership verification timed out after ${timeoutMs}ms for ${dbPath} (PID ${targetPid}); aborting forced process termination`;
      logMessage(reason, "warn");
      protectedPids.add(targetPid);
      entries.push({
        dbPath,
        state: "unsafe_abort",
        pid: targetPid,
        instanceId: targetInstanceId,
        reason,
      });
      return buildOutcome();
    }
    const inspected = await inspectProcess(
      targetPid,
      Math.max(remainingForOwnerCheck, WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS),
    );
    if (isProcessLookupError(inspected)) {
      const reason = `Could not verify process ownership for PID ${targetPid} on ${dbPath} (${inspected.error ?? "CIM lookup_error"}); aborting forced process termination`;
      logMessage(reason, "warn");
      protectedPids.add(targetPid);
      entries.push({
        dbPath,
        state: "unsafe_abort",
        pid: targetPid,
        instanceId: targetInstanceId,
        reason,
      });
      return buildOutcome();
    }
    if (isProcessConfirmedExited(inspected)) {
      entries.push({
        dbPath,
        state: "exited",
        pid: targetPid,
        instanceId: targetInstanceId,
      });
      continue;
    }
    const verifiedExecutable = inspected.executablePath;
    if (
      !verifiedExecutable ||
      !isExecutableInsideResourcesDir(
        verifiedExecutable,
        canonicalResourcesDir,
        canonicalizePath,
      )
    ) {
      logMessage(
        `Skipping graceful daemon stop for ${dbPath}: serving PID ${targetPid} (${inspected.executablePath ?? "unknown"}) is outside ${canonicalResourcesDir}`,
        "info",
      );
      entries.push({
        dbPath,
        state: "foreign",
        pid: targetPid,
        instanceId: targetInstanceId,
      });
      continue;
    }

    const verifiedOwner: VerifiedOwnedDaemonProcess = {
      pid: targetPid,
      instanceId: targetInstanceId,
      executablePath: verifiedExecutable,
      creationDate: inspected.creationDate,
    };

    // 3. Send instance-bound daemon.stop ONLY to the exact verified owned instance
    //    (ASTRA2-1: carry --expected-instance-id and --expected-pid; NEVER pass --start).
    if (!alreadyDraining) {
      if (!verifiedOwner.instanceId) {
        const reason = `Live daemon status for ${dbPath} (PID ${verifiedOwner.pid}) omitted instanceId; refusing unbound stop and aborting forced process termination`;
        logMessage(reason, "warn");
        protectedPids.add(verifiedOwner.pid);
        entries.push({
          dbPath,
          state: "unsafe_abort",
          pid: verifiedOwner.pid,
          reason,
        });
        return buildOutcome();
      }
      const remainingForStop = deadline - Date.now();
      if (remainingForStop <= 0) {
        const reason = `Graceful daemon stop deadline expired before issuing stop for ${dbPath} (PID ${verifiedOwner.pid}); aborting forced process termination`;
        logMessage(reason, "warn");
        protectedPids.add(verifiedOwner.pid);
        entries.push({
          dbPath,
          state: "unsafe_abort",
          pid: verifiedOwner.pid,
          instanceId: verifiedOwner.instanceId,
          reason,
        });
        return buildOutcome();
      }
      const stopRes = await runBoundedDaemonCli(
        execFileImpl,
        daemonBinary,
        [
          "stop",
          "--database",
          dbPath,
          "--expected-instance-id",
          verifiedOwner.instanceId,
          "--expected-pid",
          String(verifiedOwner.pid),
        ],
        remainingForStop,
        env,
      );
      if (stopRes.timedOut) {
        const revalidated = await inspectProcess(
          verifiedOwner.pid,
          WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS,
        );
        const verdict = evaluateOwnedProcess(
          revalidated,
          verifiedOwner,
          canonicalResourcesDir,
          canonicalizePath,
        );
        if (verdict === "lookup_error") {
          const reason = `Graceful daemon stop timed out and process lookup failed for PID ${verifiedOwner.pid} (${revalidated.error ?? "CIM lookup_error"}); aborting forced process termination`;
          logMessage(reason, "warn");
          protectedPids.add(verifiedOwner.pid);
          entries.push({
            dbPath,
            state: "unsafe_abort",
            pid: verifiedOwner.pid,
            instanceId: verifiedOwner.instanceId,
            reason,
          });
          return buildOutcome();
        }
        if (verdict === "still_owned") {
          logMessage(
            `Graceful daemon stop timed out after ${timeoutMs}ms for ${dbPath} (PID ${verifiedOwner.pid} still alive); falling back to forced process termination`,
            "warn",
          );
          entries.push({
            dbPath,
            state: "drain_timed_out",
            pid: verifiedOwner.pid,
            instanceId: verifiedOwner.instanceId,
          });
          continue;
        }
        entries.push({
          dbPath,
          state: "exited",
          pid: verifiedOwner.pid,
          instanceId: verifiedOwner.instanceId,
        });
        continue;
      }
      if (!stopRes.ok && !stopRes.notRunning) {
        // ASTRA2-2: NEVER skip past the PID drain loop on non-no_daemon stop failures.
        // The daemon may already be draining or may have exited and been replaced; wait
        // on the exact verified PID until confirmed exit or deadline expiry.
        logMessage(
          `Graceful daemon stop reported an error for ${dbPath} (PID ${verifiedOwner.pid}: ${stopRes.error ?? "unknown error"}); waiting on verified PID drain before forced termination`,
          "warn",
        );
      }
    }

    // 4. PID-exit drain wait (F1 / SOL-1 / ASTRA2-2): wait for the exact verified serving
    //    PID to confirm exit (distinguishing CIM lookup_error from exited) before any force kill.
    const drainEntry = await waitForVerifiedOwnedDaemonDrain({
      dbPath,
      verifiedOwner,
      deadline,
      timeoutMs,
      pollIntervalMs,
      canonicalResourcesDir,
      canonicalizePath,
      inspectProcess,
    });
    entries.push(drainEntry);
    if (drainEntry.state === "unsafe_abort") {
      protectedPids.add(verifiedOwner.pid);
      return buildOutcome();
    }
  }

  return buildOutcome();
}

async function runGracefulDaemonStopHookWithTimeout(
  hook: (context: GracefulDaemonStopContext) => Promise<void>,
  context: GracefulDaemonStopContext,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve("timeout");
    }, Math.max(1, context.timeoutMs));
    timer.unref?.();
  });
  const hookPromise = Promise.resolve()
    .then(() => hook(context))
    .then(
      () => ({ kind: "done" as const }),
      (err: unknown) => ({ kind: "error" as const, err }),
    );
  try {
    const raceResult = await Promise.race([hookPromise, timeoutPromise]);
    if (raceResult === "timeout" || timedOut) {
      logMessage(
        `Graceful daemon stop timed out after ${context.timeoutMs}ms; falling back to forced process termination`,
        "warn",
      );
    } else if (raceResult.kind === "error") {
      logMessage(
        `Graceful daemon stop failed (${errorMessage(raceResult.err)}); falling back to forced process termination`,
        "warn",
      );
    }
  } finally {
    clearTimeout(timer);
  }
}

function parseWindowsCleanupOutput(stdout: string): {
  remainingPids: number[];
  errors: string[];
} | null {
  const cleaned = stdout.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return null;
  }
  const candidates = [cleaned];
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 1) {
    candidates.push(lines[lines.length - 1]);
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (!isObjectLike(parsed) || Array.isArray(parsed)) {
        continue;
      }
      const record = parsed as Record<string, unknown>;
      if (!("remainingPids" in record) || !("errors" in record)) {
        continue;
      }
      const validPidsField =
        Array.isArray(record.remainingPids) ||
        (isNumber(record.remainingPids) &&
          Number.isInteger(record.remainingPids));
      const validErrorsField =
        Array.isArray(record.errors) || isString(record.errors);
      if (!validPidsField || !validErrorsField) {
        continue;
      }
      const rawPids = Array.isArray(record.remainingPids)
        ? record.remainingPids
        : [record.remainingPids];
      const rawErrors = Array.isArray(record.errors)
        ? record.errors
        : [record.errors];
      const remainingPids = Array.from(
        new Set(
          rawPids.filter(
            (pid): pid is number =>
              isNumber(pid) && Number.isInteger(pid) && pid > 0,
          ),
        ),
      );
      const errors = rawErrors.filter(
        (msg): msg is string => isString(msg) && msg.trim().length > 0,
      );
      return { remainingPids, errors };
    } catch {
      // Try next candidate line.
    }
  }
  return null;
}

/**
 * Builds the PowerShell command that stops helper processes executing from
 * `$env:NODETOOL_INSTALL_RESOURCES_DIR`, revalidating PID + canonical
 * `ExecutablePath` + `CreationDate` before each `Stop-Process -Force`, waits
 * up to 2.5s, rechecks surviving processes, and prints compact UTF-8 JSON
 * `{ remainingPids, errors }`.
 */
function buildStopBundledInstallProcessesScript(): string {
  return [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$errors = @()",
    "$prefix = [System.IO.Path]::GetFullPath($env:NODETOOL_INSTALL_RESOURCES_DIR).TrimEnd('\\') + '\\'",
    "$excludePid = [int]$env:NODETOOL_EXCLUDE_PID",
    "$targets = @()",
    "$targetPids = @()",
    "try { $procs = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne $excludePid -and $_.ExecutablePath -and [System.IO.Path]::GetFullPath($_.ExecutablePath).StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) }); $targets = @($procs | ForEach-Object { [PSCustomObject]@{ Pid = [int]$_.ProcessId; Created = $_.CreationDate } }); $targetPids = @($targets | ForEach-Object { [int]$_.Pid }) } catch { $errors += \"enumerate: $($_.Exception.Message)\" }",
    "foreach ($target in $targets) { $targetPid = [int]$target.Pid; try { $live = Get-CimInstance Win32_Process -Filter \"ProcessId = $targetPid\" -ErrorAction Stop; if (-not $live -or -not $live.ExecutablePath -or -not [System.IO.Path]::GetFullPath($live.ExecutablePath).StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) -or ($target.Created -and $live.CreationDate -and $live.CreationDate -ne $target.Created)) { continue }; Stop-Process -Id $targetPid -Force -ErrorAction Stop } catch { if (Get-Process -Id $targetPid -ErrorAction SilentlyContinue) { $errors += \"stop $($targetPid): $($_.Exception.Message)\" } } }",
    "$deadline = (Get-Date).AddMilliseconds(2500)",
    "while ($targetPids.Count -gt 0 -and (Get-Date) -lt $deadline) { $alive = @($targetPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }); if ($alive.Count -eq 0) { break }; Start-Sleep -Milliseconds 100 }",
    "$remainingPids = @()",
    "try { $recheck = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne $excludePid -and $_.ExecutablePath -and [System.IO.Path]::GetFullPath($_.ExecutablePath).StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) }); $remainingPids = @($recheck | ForEach-Object { [int]$_.ProcessId }) } catch { $errors += \"recheck: $($_.Exception.Message)\"; $remainingPids = @($targetPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }) }",
    "[PSCustomObject]@{ remainingPids = @($remainingPids); errors = @($errors) } | ConvertTo-Json -Compress",
  ].join("; ");
}

/**
 * Stops helper executables running out of `$INSTDIR\resources\` on Windows
 * (such as detached `nodetool-daemon.exe`, stray backend `node.exe`, or native
 * helpers) before NSIS tries to replace the installation directory.
 *
 * Uses the absolute System32 PowerShell path with `-Command` so it works under
 * default Windows `Restricted` execution policy and cannot be shadowed by PATH.
 * Returns a structured outcome with surviving PIDs and any errors.
 */
async function stopBundledInstallProcessesForUpdate(
  options: StopBundledProcessesOptions = {},
): Promise<StopBundledProcessesResult> {
  const platform = options.platform ?? process.platform;
  const isPackaged = options.isPackaged ?? app.isPackaged;
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  if (platform !== "win32" || !isPackaged || !resourcesPath) {
    return { ok: true, remainingPids: [] };
  }

  const env = options.env ?? process.env;
  const currentPid = options.currentPid ?? process.pid;
  const timeoutMs = options.timeoutMs ?? WINDOWS_STOP_RESOURCES_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? WINDOWS_KILL_GRACE_MS;
  const daemonStopTimeoutMs =
    options.daemonStopTimeoutMs ?? WINDOWS_DAEMON_GRACEFUL_STOP_TIMEOUT_MS;
  const daemonPollIntervalMs =
    options.daemonPollIntervalMs ?? WINDOWS_DAEMON_STATUS_POLL_INTERVAL_MS;
  const existsSyncImpl = options.existsSync ?? fs.existsSync;
  const readFileSyncImpl =
    options.readFileSync ??
    ((filePath: string, encoding: BufferEncoding) =>
      fs.readFileSync(filePath, encoding));
  const canonicalizePathImpl =
    options.canonicalizePath ??
    ((filePath: string) => defaultCanonicalizeWindowsPath(filePath, platform));
  const execFileImpl = options.execFile ?? execFile;

  const systemRoot =
    env.SystemRoot?.trim() ||
    env.SYSTEMROOT?.trim() ||
    env.WINDIR?.trim() ||
    "C:\\Windows";
  const powershellPath = path.win32.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const normalizedResourcesDir = canonicalizePathImpl(resourcesPath);
  const bundledDaemonBinary = path.win32.join(
    normalizedResourcesDir,
    "daemon",
    "nodetool-daemon.exe",
  );
  const databasePaths = resolveBundledDaemonDatabasePaths(
    env,
    options.daemonDatabasePaths,
  );
  const inspectProcessImpl =
    options.inspectProcess ??
    ((pid: number, inspectTimeoutMs: number) =>
      inspectWindowsProcessViaPowerShell(
        execFileImpl,
        powershellPath,
        pid,
        inspectTimeoutMs,
        env,
      ));

  // D4 / F1 / F2 / ASTRA2-1 / ASTRA2-2: Inspect live daemon endpoints without
  // starting a daemon, verify serving PID ownership inside `resources/`, bind
  // `daemon.stop` to expected instanceId + pid, and wait for confirmed PID exit
  // (aborting forced termination if ownership/lookup cannot be verified safely).
  if (options.requestGracefulDaemonStop) {
    await runGracefulDaemonStopHookWithTimeout(
      options.requestGracefulDaemonStop,
      {
        daemonBinary: bundledDaemonBinary,
        databasePaths,
        resourcesDir: normalizedResourcesDir,
        timeoutMs: daemonStopTimeoutMs,
      },
    );
  } else if (
    env.NODETOOL_DAEMON !== "0" &&
    !env.DATABASE_URL?.trim() &&
    databasePaths.length > 0 &&
    existsSyncImpl(bundledDaemonBinary)
  ) {
    const gracefulOutcome = await requestBundledDaemonGracefulStop({
      daemonBinary: bundledDaemonBinary,
      databasePaths,
      canonicalResourcesDir: normalizedResourcesDir,
      currentPid,
      timeoutMs: daemonStopTimeoutMs,
      pollIntervalMs: daemonPollIntervalMs,
      env,
      execFile: execFileImpl,
      readFileSync: readFileSyncImpl,
      canonicalizePath: canonicalizePathImpl,
      inspectProcess: inspectProcessImpl,
    });
    if (gracefulOutcome.abortForceTermination) {
      const error =
        gracefulOutcome.abortReason ??
        "Aborted forced process termination because daemon ownership or drain status could not be verified safely";
      logMessage(
        `Bundled Windows process cleanup aborted` +
          (gracefulOutcome.protectedPids.length > 0
            ? ` (protected PIDs: ${gracefulOutcome.protectedPids.join(", ")})`
            : "") +
          `: ${error}`,
        "warn",
      );
      return {
        ok: false,
        remainingPids: [...gracefulOutcome.protectedPids],
        error,
      };
    }
  }

  const script = buildStopBundledInstallProcessesScript();

  return await new Promise<StopBundledProcessesResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let child: ReturnType<typeof execFile> | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: StopBundledProcessesResult) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (!result.ok) {
        logMessage(
          `Bundled Windows process cleanup incomplete` +
            (result.remainingPids.length > 0
              ? ` (remaining PIDs: ${result.remainingPids.join(", ")})`
              : "") +
            (result.error ? `: ${result.error}` : ""),
          "warn",
        );
      }
      resolve(result);
    };

    const timeoutResult = (detail: string): StopBundledProcessesResult => ({
      ok: false,
      remainingPids: [],
      error: `Timed out stopping bundled Windows processes after ${timeoutMs}ms${detail ? ` (${detail})` : ""}`,
    });

    timer = setTimeout(() => {
      if (settled) {
        return;
      }
      timedOut = true;
      const target = child;
      if (
        !target ||
        (target.exitCode !== null && target.exitCode !== undefined) ||
        (target.signalCode !== null && target.signalCode !== undefined)
      ) {
        finish(timeoutResult(""));
        return;
      }

      let killed = false;
      try {
        killed = Boolean(target.kill?.("SIGKILL"));
      } catch {
        killed = false;
      }
      if (!killed) {
        try {
          killed = Boolean(target.kill?.());
        } catch {
          killed = false;
        }
      }

      const pid = isNumber(target.pid) && target.pid > 0 ? target.pid : null;
      if (!killed && pid !== null && platform === "win32") {
        const taskkillPath = path.win32.join(systemRoot, "System32", "taskkill.exe");
        try {
          execFileImpl(
            taskkillPath,
            ["/PID", String(pid), "/T", "/F"],
            { windowsHide: true, timeout: killGraceMs },
            () => {
              // Best-effort tree termination; exit/close or grace timer settles below.
            },
          );
        } catch {
          // Ignore taskkill launch failure; grace timer still bounds completion.
        }
      }

      if (!target.once) {
        finish(
          timeoutResult(
            killed
              ? "cleanup process terminated"
              : "cleanup process termination unconfirmed",
          ),
        );
        return;
      }

      let graceSettled = false;
      let graceTimer: NodeJS.Timeout | undefined;
      const finishAfterKill = (confirmed: boolean) => {
        if (graceSettled) {
          return;
        }
        graceSettled = true;
        clearTimeout(graceTimer);
        target.removeListener?.("exit", onExit);
        target.removeListener?.("close", onClose);
        finish(
          timeoutResult(
            confirmed
              ? "cleanup process exited after termination"
              : "cleanup process did not exit within termination grace window",
          ),
        );
      };
      const onExit = () => finishAfterKill(true);
      const onClose = () => finishAfterKill(true);
      target.once("exit", onExit);
      target.once("close", onClose);

      graceTimer = setTimeout(() => {
        finishAfterKill(
          (target.exitCode !== null && target.exitCode !== undefined) ||
            (target.signalCode !== null && target.signalCode !== undefined),
        );
      }, killGraceMs);
      graceTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();

    const childEnv: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
      if (key.toLowerCase() === "psmodulepath") {
        continue;
      }
      childEnv[key] = value;
    }
    childEnv.PSModulePath = "";
    childEnv.NODETOOL_INSTALL_RESOURCES_DIR = normalizedResourcesDir;
    childEnv.NODETOOL_EXCLUDE_PID = String(currentPid);

    try {
      child = execFileImpl(
        powershellPath,
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          env: childEnv,
          windowsHide: true,
          timeout: timeoutMs,
          encoding: "utf8",
        },
        (err, stdout, stderr) => {
          if (timedOut) {
            return;
          }
          const stdoutStr = isString(stdout) ? stdout : String(stdout ?? "");
          const stderrStr = isString(stderr) ? stderr.trim() : String(stderr ?? "").trim();
          const parsed = parseWindowsCleanupOutput(stdoutStr);

          if (err) {
            const details = [
              errorMessage(err),
              stderrStr ? `stderr: ${stderrStr}` : "",
              ...(parsed?.errors ?? []),
            ].filter(Boolean);
            finish({
              ok: false,
              remainingPids: parsed?.remainingPids ?? [],
              error: details.join("; "),
            });
            return;
          }

          if (!parsed) {
            finish({
              ok: false,
              remainingPids: [],
              error: stderrStr
                ? `Unexpected PowerShell output (${stderrStr})`
                : "Windows process cleanup returned no structured status",
            });
            return;
          }

          if (parsed.remainingPids.length > 0 || parsed.errors.length > 0) {
            const parts: string[] = [];
            if (parsed.remainingPids.length > 0) {
              parts.push(
                `Processes still running under resources directory: ${parsed.remainingPids.join(", ")}`,
              );
            }
            if (parsed.errors.length > 0) {
              parts.push(parsed.errors.join("; "));
            }
            finish({
              ok: false,
              remainingPids: parsed.remainingPids,
              error: parts.join("; "),
            });
            return;
          }

          finish({ ok: true, remainingPids: [] });
        },
      );
    } catch (spawnErr) {
      finish({
        ok: false,
        remainingPids: [],
        error: errorMessage(spawnErr),
      });
    }
  });
}

function setBeforeUpdateQuitHandler(
  handler: (() => Promise<boolean | void>) | null,
): void {
  beforeUpdateQuitHandler = handler;
}

function setUpdateInstallFailedHandler(
  handler: (() => void | Promise<void>) | null,
): void {
  updateInstallFailedHandler = handler;
}

function runQuitAndInstall(): void {
  if (process.platform === "win32") {
    // Silent NSIS update + force relaunch so the assisted wizard is not opened
    // behind/over a still-exiting app and the updated build relaunches cleanly.
    autoUpdater.quitAndInstall(true, true);
  } else {
    autoUpdater.quitAndInstall();
  }
}

/**
 * Restarts into the downloaded update. Does nothing until one is downloaded,
 * so a stray request cannot quit the app. Runs registered pre-install window
 * close & shutdown cleanup before handing control to the installer so unsaved
 * work is respected and no files remain locked.
 */
async function quitAndInstallUpdate(): Promise<AppUpdateIpcResult<void>> {
  if (!updateDownloaded) {
    const message = "Install requested but no update has been downloaded";
    logMessage(message, "warn");
    return { ok: false, error: message, code: "install" };
  }
  if (quittingForUpdate || installInProgress) {
    return { ok: true, data: undefined };
  }

  const previousState: AppUpdateState = { ...currentState };
  installAttemptId += 1;
  const attemptId = installAttemptId;
  quittingForUpdate = true;
  installInProgress = true;
  lastInstallError = null;

  setUpdateState({
    ...currentState,
    status: "installing",
    downloading: false,
    error: undefined,
    errorCode: undefined,
  });

  const beforeQuit = beforeUpdateQuitHandler;
  if (beforeQuit) {
    try {
      const shouldProceed = await beforeQuit();
      if (attemptId !== installAttemptId || !installInProgress) {
        return {
          ok: false,
          error: lastInstallError ?? "Update install was aborted",
          code: "install",
        };
      }
      if (shouldProceed === false) {
        quittingForUpdate = false;
        installInProgress = false;
        setUpdateState({
          ...previousState,
          status: "downloaded",
          downloading: false,
          percent: 100,
        });
        return { ok: true, data: undefined };
      }
    } catch (err: unknown) {
      const message = errorMessage(err);
      if (attemptId !== installAttemptId || !installInProgress) {
        return {
          ok: false,
          error: lastInstallError ?? message,
          code: "install",
        };
      }
      logMessage(
        `Cleanup before update install failed; aborting install: ${message}`,
        "error",
      );
      handleInstallFailure(message);
      return { ok: false, error: message, code: "install" };
    }
  }

  if (attemptId !== installAttemptId || !installInProgress) {
    return {
      ok: false,
      error: lastInstallError ?? "Update install was aborted",
      code: "install",
    };
  }

  try {
    runQuitAndInstall();
  } catch (err: unknown) {
    const message = errorMessage(err);
    logMessage(`Failed to launch update installer: ${message}`, "error");
    handleInstallFailure(message);
    return { ok: false, error: message, code: "install" };
  }

  if (lastInstallError !== null) {
    return { ok: false, error: lastInstallError, code: "install" };
  }

  return { ok: true, data: undefined };
}

/**
 * True once a restart into a downloaded update has started. On macOS the
 * updater closes every window first, which must not open the close dialog.
 */
function isQuittingForUpdate(): boolean {
  return quittingForUpdate;
}

function hasDownloadedUpdate(): boolean {
  return updateDownloaded;
}

/**
 * True only when a downloaded update on the active channel will actually be
 * installed automatically when the app quits normally.
 *
 * Accounts for `BaseUpdater.addQuitHandler()` registering its listener only
 * when `autoInstallOnAppQuit` was true at download completion, plus non-darwin
 * opt-in after a manual download (`pendingOptInInstallOnQuit`).
 */
function willInstallOnQuit(): boolean {
  if (
    !updateDownloaded ||
    downloadedChannel === null ||
    downloadedChannel !== currentState.channel ||
    quitWithoutInstallLocked
  ) {
    return false;
  }
  if (process.platform !== "darwin" && pendingOptInInstallOnQuit) {
    return desiredAutoInstallOnAppQuit;
  }
  return quitHandlerArmedOnDownload && autoUpdater.autoInstallOnAppQuit === true;
}

/**
 * Installs a downloaded update on normal quit when automatic updates were
 * enabled *after* a manual download completed (so `BaseUpdater.addQuitHandler`
 * never registered its own quit listener). Returns true if the installer was
 * handed control and will quit the app.
 */
function installPendingOptInUpdateOnQuit(): boolean {
  if (
    process.platform === "darwin" ||
    !pendingOptInInstallOnQuit ||
    !desiredAutoInstallOnAppQuit ||
    !updateDownloaded ||
    downloadedChannel !== currentState.channel ||
    quitWithoutInstallLocked
  ) {
    return false;
  }
  pendingOptInInstallOnQuit = false;
  quittingForUpdate = true;
  installingOptInOnQuit = true;
  optInQuitInstallErrored = false;
  try {
    // Silent install without force-relaunch, matching BaseUpdater.onQuit.
    autoUpdater.quitAndInstall(true, false);
  } catch (err) {
    installingOptInOnQuit = false;
    quittingForUpdate = false;
    logMessage(
      `Failed to install opt-in update on quit: ${errorMessage(err)}`,
      "warn",
    );
    return false;
  }
  installingOptInOnQuit = false;
  if (optInQuitInstallErrored) {
    quittingForUpdate = false;
    return false;
  }
  return true;
}

/**
 * Locks out install-on-quit once Windows normal shutdown has decided not to
 * run (or failed) the Windows pre-update process sweep, so a download cannot
 * trigger an unswept installation.
 */
function disableInstallOnQuitForShutdown(): void {
  quitWithoutInstallLocked = true;
  pendingOptInInstallOnQuit = false;
  autoUpdater.autoInstallOnAppQuit = false;
  if (activeCancellationToken) {
    try {
      activeCancellationToken.cancel();
    } catch {
      // Ignore cancellation errors during shutdown.
    }
    activeCancellationToken = null;
  }
}

function resetQuitInstallLockForRecovery(): void {
  quitWithoutInstallLocked = false;
}

function getUpdateState(): AppUpdateState {
  return { ...currentState };
}

export {
  WINDOWS_STOP_RESOURCES_TIMEOUT_MS,
  WINDOWS_KILL_GRACE_MS,
  WINDOWS_DAEMON_GRACEFUL_STOP_TIMEOUT_MS,
  WINDOWS_DAEMON_PROCESS_REVALIDATE_TIMEOUT_MS,
  setupAutoUpdater,
  checkForUpdatesManually,
  quitAndInstallUpdate,
  isQuittingForUpdate,
  hasDownloadedUpdate,
  willInstallOnQuit,
  installPendingOptInUpdateOnQuit,
  disableInstallOnQuitForShutdown,
  resetQuitInstallLockForRecovery,
  getUpdateState,
  classifyUpdateError,
  setBeforeUpdateQuitHandler,
  setUpdateInstallFailedHandler,
  buildStopBundledInstallProcessesScript,
  buildInspectWindowsProcessScript,
  stopBundledInstallProcessesForUpdate,
};
