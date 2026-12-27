/**
 * @fileoverview Main entry point for the Electron application.
 *
 * This module initializes and manages the core application lifecycle, including:
 * - Application window management
 * - Python/Conda environment setup and validation
 * - System permissions handling
 * - IPC (Inter-Process Communication) setup
 * - Error handling and logging
 * - Auto-updates
 * - System tray integration
 * - Global shortcuts
 * - Backend server management
 *
 * The application follows a multi-process architecture typical of Electron apps,
 * with this main process coordinating window creation, system integration, and
 * background services.
 *
 * Key Features:
 * - Handles application lifecycle events (ready, quit, activate)
 * - Manages Python/Conda environment installation and updates
 * - Implements permission checks for system resources (e.g., microphone)
 * - Provides error handling and logging infrastructure
 */

import {
  app,
  dialog,
  systemPreferences,
  BrowserWindow,
  globalShortcut,
} from "electron";
import { createWindow, forceQuit, handleActivation } from "./window";
import { getMainWindow } from "./state";
import { hardenWebContents } from "./windowSecurity";
import {
  disableInstallOnQuitForShutdown,
  installPendingOptInUpdateOnQuit,
  isQuittingForUpdate,
  resetQuitInstallLockForRecovery,
  setBeforeUpdateQuitHandler,
  setUpdateInstallFailedHandler,
  setupAutoUpdater,
  stopBundledInstallProcessesForUpdate,
  type StopBundledProcessesResult,
  willInstallOnQuit,
} from "./updater";
import { logMessage, closeLogStream } from "./logger";
import {
  initializeBackendServer,
  stopServer,
  serverState,
  backendFailedDueToKeychain,
  resetServerShutdownForRecovery,
} from "./server";
import { verifyApplicationPaths, isCondaEnvironmentInstalled } from "./python";
import { emitBootMessage } from "./events";
import {
  KEYCHAIN_EXPLANATION_ACKNOWLEDGED_KEY,
  showKeychainExplanationIfNeeded,
} from "./keychainPrompt";
import { createTray, cleanupTrayEvents } from "./tray";
import { initializeIpcHandlers } from "./ipc";
import { buildMenu } from "./menu";
import assert from "assert";
import { errorMessage } from "./utils";
import {
  checkForPackageUpdates,
  installExpectedPackages,
  checkExpectedPackageVersions,
} from "./packageManager";
import { IpcChannels } from "./types.d";
import { updateSetting, readSettingsAsync } from "./settings";
import { isElectronDevMode, getWebDevServerUrl } from "./devMode";
import { configureCertificateTrust } from "./certificateTrust";
import {
  disposeVstHost,
  disposeVstHostAsync,
  resetVstHostShutdown,
} from "./vstHost";
import { isCloudWindowId } from "./cloudWindow";
import {
  disposeCloudWindow,
  flushCloudWindowForQuit,
  hasOpenCloudWindow,
} from "./cloudWindowHost";
import {
  disposeCloudAccount,
  disposeCloudAccountAsync,
  getCloudAccount,
  handleCloudMediaScheme,
  registerCloudMediaScheme,
  resetCloudAccountShutdown,
} from "./cloudAccount";

configureCertificateTrust();

async function initializeBackendServerWithKeychainRetry(): Promise<void> {
  try {
    await initializeBackendServer();
    return;
  } catch (error) {
    if (!backendFailedDueToKeychain()) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    logMessage(
      `Backend startup failed due to keychain access. Re-prompting before one retry: ${message}`,
      "warn"
    );
    // The first attempt may have left the watchdog/server subprocess partially
    // alive. Tear it down before retrying so the second start is clean.
    try {
      await stopServer();
    } catch (stopError) {
      logMessage(
        `Failed to stop backend before retry: ${errorMessage(stopError)}`,
        "warn"
      );
    }
    try {
      updateSetting(KEYCHAIN_EXPLANATION_ACKNOWLEDGED_KEY, false);
    } catch (settingsError) {
      logMessage(
        `Failed to reset keychain acknowledgement: ${errorMessage(settingsError)}`,
        "warn"
      );
    }
    await showKeychainExplanationIfNeeded({ force: true });
    await initializeBackendServer();
  }
}

let isAppQuitting = false;
let isClosingWindowsForShutdown = false;
let mainWindow: BrowserWindow | null = null;
let isShowingUnexpectedError = false;
const isSmokeMode = process.env.NODETOOL_ELECTRON_SMOKE === "1";

if (isSmokeMode) {
  const handleSmokeSignal = () => {
    app.quit();
  };
  process.on("SIGTERM", handleSmokeSignal);
  process.on("SIGINT", handleSmokeSignal);
}

/**
 * Enforce single-instance semantics — a second launch surfaces the existing
 * window instead of spawning a duplicate backend server. Skipped under
 * `NODE_ENV=test` so automated tests can run in isolation without needing
 * to coordinate a lock, in smoke mode, and in dev mode where multiple developers
 * may run concurrent Electron instances on the same machine.
 */
if (process.env.NODE_ENV !== "test" && !isElectronDevMode() && !isSmokeMode) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    // Exit at once. `app.quit()` runs the before-quit handler below, which
    // defers the quit to a backend shutdown, so this process could still
    // reach "ready" and open a window.
    app.exit(0);
  } else {
    app.on("second-instance", () => {
      // Closing the main window destroys it, so read the current one from
      // state and recreate it when the app is running in the background.
      const window = getMainWindow();
      if (!window || window.isDestroyed()) {
        createWindow();
        return;
      }
      if (window.isMinimized()) {
        window.restore();
      }
      window.show();
      window.focus();
    });
  }
}

/**
 * Apply baseline hardening to every WebContents created by the app,
 * including those spawned dynamically (e.g., devtools, OAuth popups we
 * did not anticipate). This is the last line of defense behind the
 * per-window hardening in `window.ts`.
 */
app.on("web-contents-created", (_event, contents) => {
  hardenWebContents(contents);
});

function shouldForceQuit(error: unknown): boolean {
  // Treat only clearly fatal cases as requiring a full shutdown.
  if (!app.isReady()) {
    return true;
  }
  if (error instanceof assert.AssertionError) {
    return true;
  }
  return false;
}

function showUnexpectedErrorDialog(title: string, message: string): void {
  if (isSmokeMode || isShowingUnexpectedError) {
    return;
  }
  isShowingUnexpectedError = true;

  dialog
    .showMessageBox({
      type: "error",
      title,
      message,
      detail:
        "An unexpected error occurred in the main process. Some features may not work correctly.",
    })
    .finally(() => {
      // Avoid spamming dialogs if multiple errors occur in quick succession.
      setTimeout(() => {
        isShowingUnexpectedError = false;
      }, 2000);
    });
}

function logUnexpectedError(prefix: string, error: unknown): string {
  const message =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  logMessage(`${prefix}: ${message}`, "error");
  if (error instanceof Error && error.stack) {
    logMessage(`Stack Trace: ${error.stack}`, "error");
  }
  return message;
}

async function notifyPackageUpdates(): Promise<void> {
  try {
    const updates = await checkForPackageUpdates();
    const window = getMainWindow();
    if (!updates.length || !window || window.isDestroyed()) {
      return;
    }
    window.webContents.send(IpcChannels.PACKAGE_UPDATES_AVAILABLE, updates);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logMessage(
      `Failed to notify package updates: ${message}`,
      "warn",
    );
  }
}

async function checkAndInstallExpectedPackages(): Promise<boolean> {
  try {
    logMessage("=== Starting Expected Package Version Check ===");

    const packagesNeedingUpdate = await checkExpectedPackageVersions();

    if (packagesNeedingUpdate.length === 0) {
      logMessage("All expected packages are at correct versions");
      return false;
    }

    logMessage(
      `Found ${packagesNeedingUpdate.length} package(s) needing update: ${packagesNeedingUpdate.map((p) => p.packageName).join(", ")}`,
    );

    emitBootMessage(`Updating ${packagesNeedingUpdate.length} package(s)...`);

    const result = await installExpectedPackages();

    if (result.success) {
      logMessage(
        `Successfully updated ${result.packagesUpdated} of ${result.packagesChecked} expected packages`,
      );
    } else {
      logMessage(
        `Failed to update ${result.failures.length} of ${result.packagesChecked} expected packages`,
        "warn",
      );
      for (const failure of result.failures) {
        logMessage(`  - ${failure.packageName}: ${failure.error}`, "warn");
      }
    }

    logMessage("=== Expected Package Version Check Complete ===");
    return result.success && result.packagesUpdated > 0;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logMessage(
      `Failed to check/install expected packages: ${message}`,
      "warn",
    );
    return false;
  }
}

/**
 * Checks if the Python Conda environment is available (non-blocking).
 * Returns true if the environment exists, false otherwise.
 * Does NOT trigger installation — that is handled by the package manager.
 */
async function checkPythonEnvironmentExists(): Promise<boolean> {
  logMessage("=== Checking Python Environment (non-blocking) ===");
  try {
    const hasCondaEnv = await isCondaEnvironmentInstalled();
    logMessage(`Python environment available: ${hasCondaEnv}`);
    return hasCondaEnv;
  } catch (error) {
    logMessage(`Error checking Python environment: ${errorMessage(error)}`, "warn");
    return false;
  }
}

// Conda is optional in dev mode: only Python nodes need it, and the backend
// spawn already degrades ("Backend will start without Python support" in
// server.ts) when no environment is active.
function logCondaEnvironmentForDevMode(): void {
  const prefix = process.env.CONDA_PREFIX?.trim();
  if (prefix) {
    logMessage(`Using active conda environment: ${prefix}`);
    return;
  }
  logMessage(
    "No conda environment active — Python nodes will be unavailable. " +
      "Run `conda activate <env>` before `npm run electron:dev` to enable them.",
    "warn",
  );
}

async function waitForWebDevServerReady(
  baseUrl: string,
  timeoutMs: number = 60000,
): Promise<boolean> {
  const startTime = Date.now();
  const probeUrl = `${baseUrl}/`;
  let lastStatus: number | null = null;
  let attempts = 0;

  while (Date.now() - startTime < timeoutMs) {
    attempts += 1;
    try {
      const response = await fetch(probeUrl, { method: "GET" });
      lastStatus = response.status;
      if (response.ok) {
        logMessage(
          `Web dev server is ready at ${probeUrl} after ${attempts} attempt(s)`,
        );
        return true;
      }
      logMessage(
        `Web dev server not ready yet (${response.status}), retrying...`,
        "warn",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logMessage(`Web dev server probe failed (${message}), retrying...`, "warn");
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  logMessage(
    `Timed out waiting for web dev server at ${probeUrl}. Last status: ${lastStatus ?? "none"}`,
    "warn",
  );
  return false;
}

/**
 * Loads a URL into the current main window. The backend can take minutes to
 * start, and the user may close the window meanwhile (it is destroyed, not
 * hidden). A window opened later loads the app itself once it sees the
 * server has started.
 */
function loadIntoMainWindow(url: string): void {
  const window = getMainWindow();
  if (!window || window.isDestroyed()) {
    logMessage("Main window closed during startup; not loading the app");
    return;
  }
  window.loadURL(url).catch((error: unknown) => {
    logMessage(`Failed to load ${url}: ${String(error)}`, "warn");
  });
}

/**
 * Initializes the application, verifies paths, and starts required servers
 * @throws {Error} When critical permissions are missing
 */
async function initialize(): Promise<void> {
  try {
    logMessage("=== Starting Application Initialization ===");

    // Skip heavy initialization in test mode
    if (process.env.NODE_ENV === "test") {
      logMessage("Running in test mode, skipping Python/server initialization");
      assert(mainWindow, "MainWindow is not initialized");
      // Load a simple page for testing
      mainWindow.loadURL("data:text/html,<html><body>Test Mode</body></html>");
      logMessage("=== Application Initialization Complete (Test Mode) ===");
      return;
    }

    // Verify paths and permissions
    logMessage("Verifying application paths...");
    const validationResult = await verifyApplicationPaths();
    logMessage(`Path validation result: ${JSON.stringify(validationResult)}`);

    if (validationResult.errors.length > 0) {
      logMessage("Critical permission errors detected", "error");
      const permissionMessage =
        "Critical permission errors detected:\n\n" +
        validationResult.errors.join("\n") +
        "\n\nPlease ensure the application has proper permissions to these locations.";

      if (!isSmokeMode) {
        dialog.showErrorBox("Permission Error", permissionMessage);
      }
      app.quit();
      return;
    }

    const isDevMode = isElectronDevMode();
    if (!isDevMode && !isSmokeMode) {
      logMessage("Setting up auto updater...");
      setupAutoUpdater();
    } else if (isSmokeMode) {
      logMessage("Smoke mode: skipping auto updater");
    } else {
      logMessage("Running in Electron dev mode");
      logCondaEnvironmentForDevMode();
    }

    if (isDevMode) {
      logMessage("Skipping environment installation and package update checks");
      // Explain the upcoming keychain prompt before the backend touches keytar.
      if (!isSmokeMode) {
        await showKeychainExplanationIfNeeded();
      }
      logMessage("Starting backend server");
      await initializeBackendServerWithKeychainRetry();
      logMessage("initializeBackendServer() completed");
      await waitForWebDevServerReady(getWebDevServerUrl());
      const timestamp = new Date().getTime();
      loadIntoMainWindow(`${getWebDevServerUrl()}/?nocache=${timestamp}`);
    } else {
      // Check Python environment status (non-blocking — no wizard)
      const hasPython = await checkPythonEnvironmentExists();

      if (hasPython) {
        // Run package version checks in background before starting server
        await checkAndInstallExpectedPackages();
      } else {
        logMessage(
          "Python environment not installed. App will start without Python support. " +
          "Users can install it via the package manager.",
        );
      }

      // Explain the upcoming keychain prompt before the backend touches keytar.
      if (!isSmokeMode) {
        await showKeychainExplanationIfNeeded();
      }

      // Start the backend server regardless of Python availability
      logMessage("Starting backend server");
      await initializeBackendServerWithKeychainRetry();
      logMessage("initializeBackendServer() completed");

      // Always load the web app — runtimes panel in the dashboard handles setup
      logMessage("Loading web app...");
      const timestamp = new Date().getTime();
      loadIntoMainWindow(`${serverState.initialURL}/?nocache=${timestamp}`);
    }

    void notifyPackageUpdates();

    // Request notification permissions
    if (process.platform === "darwin") {
      logMessage("Setting activation policy for macOS (regular)");
      // Use 'regular' so the app has a normal menu bar and responds to menu clicks
      app.setActivationPolicy("regular");
    }

    logMessage("=== Application Initialization Complete ===");
  } catch (error) {
    logMessage(`Initialization error: ${error}`, "error");
    const message = error instanceof Error ? error.message : String(error);

    if (serverState.status === "error") {
      logMessage(
        "Backend failed to start; staying on splash screen for recovery actions",
        "warn",
      );
      return;
    }

    if (!process.env.CI && !isSmokeMode) {
      dialog.showErrorBox(
        "Initialization Error",
        `Failed to initialize: ${message}`,
      );
      app.quit();
    } else {
      logMessage("CI/smoke environment: skipping error dialog, app stays open for testing", "warn");
    }
  }
}

/**
 * Asks macOS for microphone access the first time the app runs. A user who
 * already answered is not asked again, and System Settings is never opened
 * on launch: the OS shows its own prompt, and a later denial is the user's
 * choice. Windows grants desktop apps access unless the user disabled it.
 */
async function checkMediaPermissions(): Promise<void> {
  if (process.platform !== "darwin") {
    return;
  }
  try {
    const microphoneStatus =
      systemPreferences.getMediaAccessStatus("microphone");
    logMessage(`Current microphone status: ${microphoneStatus}`);
    if (microphoneStatus !== "not-determined") {
      return;
    }
    const granted = await systemPreferences.askForMediaAccess("microphone");
    logMessage(`Microphone permission request result: ${granted}`);
  } catch (error) {
    logMessage(
      `Error handling microphone permissions: ${errorMessage(error)}`,
      "error",
    );
  }
}

let isInitialized = false;

// Before ready, as Electron requires for a privileged scheme.
registerCloudMediaScheme();

app.on("ready", async () => {
  // Cloud documents load their media from nodetool-cloud: URLs.
  handleCloudMediaScheme();
  // Run settings warmup, IPC setup, and media permission check in parallel
  const settingsPromise = readSettingsAsync().catch((error) => {
    logMessage(`Failed to warm up settings cache: ${errorMessage(error)}`, "warn");
  });

  const ipcPromise = initializeIpcHandlers();

  const mediaPromise = process.env.NODE_ENV !== "test" && !isSmokeMode
    ? checkMediaPermissions()
    : Promise.resolve();

  await Promise.all([settingsPromise, ipcPromise, mediaPromise]);

  if (isAppQuitting) {
    return;
  }

  mainWindow = createWindow();
  mainWindow.on("ready-to-show", async () => {
    if (isAppQuitting) {
      return;
    }
    mainWindow?.show();
    mainWindow?.focus();
    if (!isInitialized) {
      isInitialized = true;

      // Skip menu/tray creation in test mode
      if (process.env.NODE_ENV !== "test") {
        // Build menu and tray in parallel
        await Promise.all([buildMenu(), createTray()]);
      }

      if (isAppQuitting) {
        return;
      }
      await initialize();
      // Start the account helper, so a sign-in or sign-out in the node
      // editor or the timeline shows here, and a pending end of a session
      // on the server is retried.
      if (process.env.NODE_ENV !== "test" && !isAppQuitting) {
        getCloudAccount();
      }
    }
  });
});

/** Upper bound on stopping the backend server and helper processes during quit. */
const QUIT_SERVER_STOP_TIMEOUT_MS = 10_000;
/** Upper bound on waiting for a renderer's beforeunload/close response before aborting. */
const WINDOW_CLOSE_TIMEOUT_MS = 5_000;

let shutdownCompleted = false;
let windowApprovalPromise: Promise<boolean> | null = null;
let updateInstallWaitingForApproval = false;
let servicesShutdownPromise: Promise<void> | null = null;
let windowsSweepPromise: Promise<StopBundledProcessesResult> | null = null;
let windowsSweepCompleted = false;
let lastWindowsSweepResult: StopBundledProcessesResult | null = null;
let finalShutdownPromise: Promise<boolean> | null = null;
let explicitUpdateInstallRequested = false;
let quitTriggered = false;

function getOpenWindows(): BrowserWindow[] {
  return (BrowserWindow?.getAllWindows?.() ?? []).filter((w) => !w.isDestroyed());
}

function hasAnyOpenWindows(): boolean {
  return getOpenWindows().length > 0 || hasOpenCloudWindow();
}

function closeWindowRespectingBeforeUnload(
  win: BrowserWindow,
  mode: "update" | "quit",
): Promise<boolean> {
  if (win.isDestroyed()) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const contents = win.webContents;

    const armTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish(win.isDestroyed());
      }, WINDOW_CLOSE_TIMEOUT_MS);
      timer.unref?.();
    };

    const finish = (closed: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      win.removeListener?.("closed", onClosed);
      contents?.removeListener?.("will-prevent-unload", onWillPreventUnload);
      resolve(closed);
    };

    const onClosed = () => {
      finish(true);
    };

    const onWillPreventUnload = (unloadEvent: Electron.Event) => {
      if (isSmokeMode) {
        unloadEvent.preventDefault();
        armTimer();
        return;
      }
      // Pause timeout while modal confirmation dialog blocks the event loop so
      // taking >5s to confirm cannot expire the timer before "closed" arrives.
      clearTimeout(timer);
      try {
        if (win.isMinimized?.()) {
          win.restore?.();
        }
        win.show?.();
        win.focus?.();
      } catch {
        // Window may already be closing.
      }
      const choice = dialog.showMessageBoxSync?.(win, {
        type: "question",
        title: "Unsaved Changes",
        message: "You have unsaved changes or saves in progress.",
        detail:
          mode === "update"
            ? "Save your work before restarting to install the update, or discard unsaved changes to restart now."
            : "Save your work before quitting, or discard unsaved changes to quit now.",
        buttons: [
          mode === "update" ? "Discard and Restart" : "Discard and Quit",
          "Cancel",
        ],
        defaultId: 1,
        cancelId: 1,
      }) ?? 1;
      if (choice === 0) {
        unloadEvent.preventDefault();
        armTimer();
        return;
      }
      finish(false);
    };

    win.once?.("closed", onClosed);
    contents?.once?.("will-prevent-unload", onWillPreventUnload);
    armTimer();

    try {
      win.close();
    } catch (error) {
      logMessage(
        `Error requesting window close before ${mode}: ${errorMessage(error)}`,
        "warn",
      );
      finish(win.isDestroyed());
      return;
    }

    if (win.isDestroyed()) {
      finish(true);
    }
  });
}

async function closeCloudWindowForShutdown(): Promise<boolean> {
  if (await flushCloudWindowForQuit({ abortOnFailure: true })) {
    return true;
  }
  dialog.showErrorBox(
    "Cloud drafts could not be saved",
    "NodeTool is still running. Save your changes in the cloud window, then try quitting or restarting again.",
  );
  return false;
}

async function closeOpenWindowsForShutdown(
  mode: "update" | "quit",
): Promise<boolean> {
  isClosingWindowsForShutdown = true;
  try {
    const openWindows = getOpenWindows();
    const localWindows = openWindows.filter(
      (w) => !isCloudWindowId(w.webContents?.id),
    );
    const mainWin = getMainWindow();
    // Ask the main editor window first so cancelling on unsaved work leaves
    // auxiliary windows and the cloud window untouched.
    localWindows.sort((a, b) => (a === mainWin ? -1 : b === mainWin ? 1 : 0));

    for (const win of localWindows) {
      const closed = await closeWindowRespectingBeforeUnload(win, mode);
      if (!closed) {
        return false;
      }
    }

    if (hasOpenCloudWindow() && !(await closeCloudWindowForShutdown())) {
      return false;
    }

    const remaining = getOpenWindows();
    if (remaining.length > 0) {
      logMessage(
        `Shutdown aborted: ${remaining.length} window(s) remained open after close attempt`,
        "warn",
      );
      return false;
    }

    return true;
  } finally {
    isClosingWindowsForShutdown = false;
  }
}

function requestWindowApprovalOnce(mode: "update" | "quit"): Promise<boolean> {
  if (windowApprovalPromise) {
    return windowApprovalPromise;
  }
  if (!hasAnyOpenWindows()) {
    return Promise.resolve(true);
  }
  const promise = closeOpenWindowsForShutdown(mode).finally(() => {
    if (windowApprovalPromise === promise) {
      windowApprovalPromise = null;
    }
  });
  windowApprovalPromise = promise;
  return promise;
}

function stopServicesOnce(): Promise<void> {
  if (servicesShutdownPromise) {
    return servicesShutdownPromise;
  }
  servicesShutdownPromise = (async () => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), QUIT_SERVER_STOP_TIMEOUT_MS);
      timer.unref?.();
    });
    const stopWork = Promise.allSettled([
      stopServer({ shutdown: true }),
      disposeVstHostAsync({ shutdown: true }),
      disposeCloudAccountAsync({ shutdown: true }),
    ]).then(() => "done" as const);
    try {
      const outcome = await Promise.race([stopWork, timeout]);
      if (outcome === "timeout") {
        logMessage(
          `Timed out waiting ${QUIT_SERVER_STOP_TIMEOUT_MS}ms for backend and helper processes to stop`,
          "warn",
        );
      }
    } finally {
      clearTimeout(timer);
    }
  })();
  return servicesShutdownPromise;
}

function runWindowsSweepOnce(): Promise<StopBundledProcessesResult> {
  if (windowsSweepCompleted && lastWindowsSweepResult?.ok) {
    return Promise.resolve(lastWindowsSweepResult);
  }
  if (windowsSweepPromise) {
    return windowsSweepPromise;
  }
  const promise = stopBundledInstallProcessesForUpdate()
    .then((rawResult) => {
      const result: StopBundledProcessesResult = rawResult ?? {
        ok: true,
        remainingPids: [],
      };
      lastWindowsSweepResult = result;
      if (result.ok) {
        windowsSweepCompleted = true;
      } else {
        logMessage(
          `Windows pre-update process cleanup reported issues` +
            (result.remainingPids.length > 0
              ? ` (remaining PIDs: ${result.remainingPids.join(", ")})`
              : "") +
            (result.error ? `: ${result.error}` : ""),
          "warn",
        );
      }
      return result;
    })
    .finally(() => {
      if (windowsSweepPromise === promise) {
        windowsSweepPromise = null;
      }
    });
  windowsSweepPromise = promise;
  return promise;
}

function beginShutdown(options: { explicitUpdateInstall: boolean }): Promise<boolean> {
  isAppQuitting = true;
  if (options.explicitUpdateInstall) {
    explicitUpdateInstallRequested = true;
  }

  if (!finalShutdownPromise) {
    finalShutdownPromise = (async () => {
      // A cloud window may have opened since window approval.
      if (hasOpenCloudWindow() && !(await closeCloudWindowForShutdown())) {
        isAppQuitting = false;
        explicitUpdateInstallRequested = false;
        finalShutdownPromise = null;
        return false;
      }
      // Dispose the cloud window manager before disposing CloudAccount so
      // recovery after a failed update install binds a fresh manager to the
      // replacement account instead of retaining the disposed one.
      disposeCloudWindow();

      // Phase 1: stop backend and helpers under their own bounded timeout.
      await stopServicesOnce();

      // Phase 2 (Windows only): decide Windows sweep AFTER services finish
      // stopping, and give the sweep its own separate bounded interval.
      if (process.platform === "win32") {
        const shouldSweepWindows =
          explicitUpdateInstallRequested || willInstallOnQuit();
        if (shouldSweepWindows) {
          const sweep = await runWindowsSweepOnce();
          if (!sweep.ok && !explicitUpdateInstallRequested) {
            disableInstallOnQuitForShutdown();
          }
        } else {
          disableInstallOnQuitForShutdown();
        }
      }

      shutdownCompleted = true;
      return true;
    })();
  }

  return finalShutdownPromise.then(async (completed) => {
    if (!completed) {
      return false;
    }
    // If an explicit update install joined after normal shutdown skipped the
    // Windows sweep (never attempted yet during this shutdown), run it now
    // before NSIS starts. Never auto-retry a failed or timed-out sweep within
    // the same shutdown.
    if (
      options.explicitUpdateInstall &&
      process.platform === "win32" &&
      lastWindowsSweepResult === null
    ) {
      shutdownCompleted = false;
      const sweep = await runWindowsSweepOnce();
      if (sweep.ok) {
        shutdownCompleted = true;
      }
    }
    return true;
  });
}

async function recoverAfterUpdateInstallFailure(): Promise<void> {
  logMessage("Recovering services after update install failure", "warn");
  const hadStartedShutdown =
    isAppQuitting || finalShutdownPromise !== null || shutdownCompleted;

  isAppQuitting = false;
  isClosingWindowsForShutdown = false;
  shutdownCompleted = false;
  windowApprovalPromise = null;
  updateInstallWaitingForApproval = false;
  servicesShutdownPromise = null;
  windowsSweepPromise = null;
  windowsSweepCompleted = false;
  lastWindowsSweepResult = null;
  finalShutdownPromise = null;
  explicitUpdateInstallRequested = false;
  quitTriggered = false;

  resetServerShutdownForRecovery();
  resetVstHostShutdown();
  resetCloudAccountShutdown();
  resetQuitInstallLockForRecovery();

  if (!hadStartedShutdown) {
    return;
  }

  disposeCloudWindow();

  try {
    await initializeBackendServer();
  } catch (error) {
    logMessage(
      `Failed to restart backend server after update install failure: ${errorMessage(error)}`,
      "error",
    );
  }

  if (process.env.NODE_ENV !== "test") {
    const existing = getMainWindow();
    if (!existing || existing.isDestroyed()) {
      const restored = createWindow();
      if (serverState.initialURL) {
        loadIntoMainWindow(`${serverState.initialURL}/?nocache=${Date.now()}`);
      }
      restored.show();
      restored.focus();
    }
  }
}

setBeforeUpdateQuitHandler(async () => {
  if (windowApprovalPromise) {
    updateInstallWaitingForApproval = true;
    try {
      const approved = await windowApprovalPromise;
      if (!approved) {
        logMessage("Update install aborted because an open window prevented closing");
        return false;
      }
    } finally {
      updateInstallWaitingForApproval = false;
    }
  } else if (!finalShutdownPromise && !shutdownCompleted) {
    const windowsClosed = await requestWindowApprovalOnce("update");
    if (!windowsClosed) {
      logMessage("Update install aborted because an open window prevented closing");
      return false;
    }
  }

  if (!isQuittingForUpdate()) {
    logMessage("Update install already aborted or failed during window close");
    return false;
  }

  explicitUpdateInstallRequested = true;
  if (!(await beginShutdown({ explicitUpdateInstall: true }))) {
    return false;
  }

  if (!isQuittingForUpdate()) {
    logMessage("Update install failed while shutting down services");
    return false;
  }

  if (process.platform === "win32" && !windowsSweepCompleted) {
    shutdownCompleted = false;
    const details = [
      lastWindowsSweepResult?.remainingPids.length
        ? `remaining PIDs: ${lastWindowsSweepResult.remainingPids.join(", ")}`
        : "",
      lastWindowsSweepResult?.error ?? "",
    ]
      .filter(Boolean)
      .join("; ");
    throw new Error(
      `Windows pre-update process cleanup failed${details ? ` (${details})` : ""}`,
    );
  }

  return true;
});

setUpdateInstallFailedHandler(recoverAfterUpdateInstallFailure);

function finalizeNormalQuit(): void {
  void beginShutdown({ explicitUpdateInstall: false }).finally(() => {
    if (shutdownCompleted && !explicitUpdateInstallRequested && !quitTriggered) {
      quitTriggered = true;
      if (installPendingOptInUpdateOnQuit()) {
        return;
      }
      app.quit();
    }
  });
}

app.on("before-quit", (event) => {
  if (shutdownCompleted) {
    return;
  }
  // Hold every quit event until window approval, backend, helpers, and any
  // required Windows update cleanup have finished so unsaved work is preserved,
  // the backend can flush writes and remove its pid file, and any Windows
  // installer finds no locked files.
  event.preventDefault();
  if (finalShutdownPromise || windowApprovalPromise) {
    return;
  }
  if (hasAnyOpenWindows()) {
    void requestWindowApprovalOnce("quit").then((approved) => {
      if (
        !approved ||
        updateInstallWaitingForApproval ||
        explicitUpdateInstallRequested ||
        finalShutdownPromise
      ) {
        return;
      }
      finalizeNormalQuit();
    });
    return;
  }
  finalizeNormalQuit();
});

app.on("window-all-closed", async () => {
  logMessage("All windows closed");
  if (isQuittingForUpdate() || isClosingWindowsForShutdown) {
    return;
  }
  if (isSmokeMode) {
    app.quit();
    return;
  }

  const settings = await readSettingsAsync();
  const closeAction = settings.windowCloseAction;

  // If user has already made a choice, use it
  if (closeAction === "quit") {
    logMessage("User preference: quit on close");
    app.quit();
    return;
  } else if (closeAction === "background") {
    logMessage("User preference: keep running in background");
    return; // Keep running in background (tray is still active)
  }

  // Show dialog to ask user
  const result = await dialog.showMessageBox({
    type: "question",
    title: "Close NodeTool",
    message: "What would you like to do?",
    detail:
      "NodeTool can continue running in the background to keep services available.",
    buttons: ["Quit", "Keep Running in Background"],
    defaultId: 1,
    cancelId: 1,
    checkboxLabel: "Remember my choice",
    checkboxChecked: false,
  });

  const shouldQuit = result.response === 0;
  const rememberChoice = result.checkboxChecked;

  if (rememberChoice) {
    const choice = shouldQuit ? "quit" : "background";
    updateSetting("windowCloseAction", choice);
    logMessage(`Saved user preference for window close action: ${choice}`);
  }

  if (shouldQuit) {
    logMessage("User chose to quit");
    app.quit();
  } else {
    logMessage("User chose to keep running in background");
    // Keep running - tray icon will remain active
  }
});

app.on("activate", handleActivation);

process.on("uncaughtException", (error: Error) => {
  const message = logUnexpectedError("Uncaught Exception", error);
  showUnexpectedErrorDialog("Unexpected Error", message);

  if (shouldForceQuit(error)) {
    forceQuit(`Uncaught Exception: ${message}`);
  }
});

process.on(
  "unhandledRejection",
  (reason: unknown) => {
    const message = logUnexpectedError("Unhandled Promise Rejection", reason);
    showUnexpectedErrorDialog("Unexpected Error", message);

    if (shouldForceQuit(reason)) {
      forceQuit(`Unhandled Promise Rejection: ${message}`);
    }
  },
);

app.on("will-quit", () => {
  disposeVstHost({ shutdown: true });
  disposeCloudWindow();
  disposeCloudAccount({ shutdown: true });
  globalShortcut.unregisterAll();
  cleanupTrayEvents();
  closeLogStream();
});

export { isAppQuitting, isClosingWindowsForShutdown };
