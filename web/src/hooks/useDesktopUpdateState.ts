import { useCallback, useEffect, useRef, useState } from "react";
import { isElectron } from "../lib/env";
import { isCloudWindow } from "../lib/cloud/cloudWindow";
import { isFunction, isObjectLike } from "../utils/typePredicates";
import type { BugReportContext } from "../utils/bugReportBundle";
import type {
  AppUpdateErrorCode,
  AppUpdateIpcResult,
  AppUpdateState
} from "../window";

export const DESKTOP_RELEASES_URL =
  "https://github.com/nodetool-ai/nodetool/releases";

export interface UseDesktopUpdateStateResult {
  supported: boolean;
  state: AppUpdateState | null;
  checkForUpdates: () => Promise<AppUpdateState | null>;
  restartAndInstall: () => Promise<boolean>;
}

const UPDATE_ERROR_MESSAGE_KEYS: Record<AppUpdateErrorCode, string> = {
  "missing-config": "screens4_6.settings.updates.errors.missingConfig",
  network: "screens4_6.settings.updates.errors.network",
  signature: "screens4_6.settings.updates.errors.signature",
  download: "screens4_6.settings.updates.errors.download",
  install: "screens4_6.settings.updates.errors.install",
  ipc: "screens4_6.settings.updates.errors.ipc",
  unknown: "screens4_6.settings.updates.errors.unknown"
};

/**
 * Maps an update error category to its localized, user-facing i18n key.
 * Raw updater diagnostics (`state.error`) stay in logs and bug reports.
 */
export function getUpdateErrorMessageKey(
  errorCode?: AppUpdateErrorCode
): string {
  return errorCode && errorCode in UPDATE_ERROR_MESSAGE_KEYS
    ? UPDATE_ERROR_MESSAGE_KEYS[errorCode]
    : UPDATE_ERROR_MESSAGE_KEYS.unknown;
}

/**
 * Builds the bug-report context for an updater failure so diagnostics reach
 * the redacted report bundle without rendering raw updater text in the UI.
 */
export function buildUpdateBugReportContext(
  state: AppUpdateState
): BugReportContext {
  const errorCode = state.errorCode ?? "unknown";
  const details = [
    `Update error category: ${errorCode}`,
    state.currentVersion ? `Current version: ${state.currentVersion}` : null,
    state.version ? `Target version: ${state.version}` : null,
    `Channel: ${state.channel}`,
    state.error ? `Diagnostic detail: ${state.error}` : null
  ].filter(Boolean);

  return {
    source: "operation-failure",
    summary: `Desktop update failed (${errorCode})`,
    errorText: details.join("\n")
  };
}

function isAppUpdateIpcResult<T>(
  value: unknown
): value is AppUpdateIpcResult<T> {
  return isObjectLike(value) && typeof value.ok === "boolean";
}

function extractIpcFailure(result: unknown): {
  error: string;
  code: AppUpdateErrorCode;
} {
  if (isAppUpdateIpcResult(result) && !result.ok) {
    return {
      error: result.error,
      code: result.code ?? "ipc"
    };
  }
  return {
    error: "Invalid desktop updater IPC response",
    code: "ipc"
  };
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return "Unknown desktop updater IPC error";
}

function getDesktopUpdatesApi() {
  if (!isElectron || isCloudWindow()) {
    return null;
  }
  const updates = window.api?.updates;
  if (
    !updates ||
    !isFunction(updates.getState) ||
    !isFunction(updates.checkForUpdates) ||
    !isFunction(updates.onStateChange) ||
    !isFunction(updates.restartAndInstall)
  ) {
    return null;
  }
  return {
    getState: updates.getState,
    checkForUpdates: updates.checkForUpdates,
    onStateChange: updates.onStateChange,
    restartAndInstall: updates.restartAndInstall
  };
}

/**
 * Opens an https:// release or download URL via Electron's shell bridge when
 * present, falling back to a safe new browser tab.
 */
export function openExternalReleaseUrl(url: string): void {
  let safeUrl = DESKTOP_RELEASES_URL;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      safeUrl = parsed.toString();
    }
  } catch {
    safeUrl = DESKTOP_RELEASES_URL;
  }

  const openExternal = window.api?.shell?.openExternal;
  if (isFunction(openExternal)) {
    void openExternal(safeUrl);
    return;
  }
  window.open(safeUrl, "_blank", "noopener,noreferrer");
}

/**
 * Subscribes to the desktop updater's stateful snapshot (pull on mount + push
 * on transitions) so update status survives navigation and window reopen.
 * Enforces monotonic revision ordering so delayed pulls cannot overwrite newer
 * push events, and unwraps `AppUpdateIpcResult` into actionable error states.
 */
export function useDesktopUpdateState(): UseDesktopUpdateStateResult {
  const api = getDesktopUpdatesApi();
  const supported = api !== null;
  const [state, setState] = useState<AppUpdateState | null>(null);
  const latestRevisionRef = useRef<number>(-1);
  const latestStateRef = useRef<AppUpdateState | null>(null);
  const hasSyntheticErrorRef = useRef<boolean>(false);

  const applyState = useCallback((next: AppUpdateState): boolean => {
    if (next.revision < latestRevisionRef.current) {
      return false;
    }
    if (
      hasSyntheticErrorRef.current &&
      next.revision <= latestRevisionRef.current
    ) {
      return false;
    }
    hasSyntheticErrorRef.current = false;
    latestRevisionRef.current = next.revision;
    latestStateRef.current = next;
    setState(next);
    return true;
  }, []);

  const applySyntheticError = useCallback(
    (
      errorMessage: string,
      errorCode: AppUpdateErrorCode,
      manualCheck: boolean
    ): AppUpdateState => {
      const prev = latestStateRef.current;
      const next: AppUpdateState = {
        status: "error",
        revision: Math.max(latestRevisionRef.current, 0),
        requestId: prev?.requestId,
        currentVersion: prev?.currentVersion ?? "",
        channel: prev?.channel ?? "latest",
        version: prev?.version,
        releaseUrl: prev?.releaseUrl,
        errorCode,
        error: errorMessage,
        manualCheck,
        downloadFailed: false
      };
      hasSyntheticErrorRef.current = true;
      latestStateRef.current = next;
      setState(next);
      return next;
    },
    []
  );

  useEffect(() => {
    const updatesApi = getDesktopUpdatesApi();
    if (!updatesApi) {
      return;
    }

    let cancelled = false;
    const revisionAtStart = latestRevisionRef.current;
    const unsubscribe = updatesApi.onStateChange((next) => {
      if (!cancelled) {
        applyState(next);
      }
    });

    void updatesApi
      .getState()
      .then((result) => {
        if (cancelled) {
          return;
        }
        if (isAppUpdateIpcResult<AppUpdateState>(result) && result.ok) {
          applyState(result.data);
          return;
        }
        const failure = extractIpcFailure(result);
        console.error("Failed to fetch desktop update state:", failure.error);
        if (latestRevisionRef.current <= revisionAtStart) {
          applySyntheticError(failure.error, failure.code, false);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const message = formatUnknownError(error);
        console.error("Failed to fetch desktop update state:", message);
        if (latestRevisionRef.current <= revisionAtStart) {
          applySyntheticError(message, "ipc", false);
        }
      });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [applyState, applySyntheticError, supported]);

  const checkForUpdates = useCallback(async (): Promise<AppUpdateState | null> => {
    const updatesApi = getDesktopUpdatesApi();
    if (!updatesApi) {
      return null;
    }
    const revisionAtStart = latestRevisionRef.current;
    try {
      const result = await updatesApi.checkForUpdates();
      if (isAppUpdateIpcResult<AppUpdateState>(result) && result.ok) {
        applyState(result.data);
        return latestStateRef.current;
      }
      const failure = extractIpcFailure(result);
      console.error("Failed to check for desktop updates:", failure.error);
      if (latestRevisionRef.current > revisionAtStart) {
        return latestStateRef.current;
      }
      return applySyntheticError(failure.error, failure.code, true);
    } catch (error: unknown) {
      const message = formatUnknownError(error);
      console.error("Failed to check for desktop updates:", message);
      if (latestRevisionRef.current > revisionAtStart) {
        return latestStateRef.current;
      }
      return applySyntheticError(message, "ipc", true);
    }
  }, [applyState, applySyntheticError]);

  const restartAndInstall = useCallback(async (): Promise<boolean> => {
    const updatesApi = getDesktopUpdatesApi();
    if (!updatesApi) {
      return false;
    }
    const revisionAtStart = latestRevisionRef.current;
    try {
      const result = await updatesApi.restartAndInstall();
      if (isAppUpdateIpcResult<void>(result) && result.ok) {
        return true;
      }
      const failure = extractIpcFailure(result);
      console.error("Failed to install desktop update:", failure.error);
      if (latestRevisionRef.current > revisionAtStart) {
        return false;
      }
      applySyntheticError(failure.error, failure.code, true);
      return false;
    } catch (error: unknown) {
      const message = formatUnknownError(error);
      console.error("Failed to install desktop update:", message);
      if (latestRevisionRef.current > revisionAtStart) {
        return false;
      }
      applySyntheticError(message, "ipc", true);
      return false;
    }
  }, [applySyntheticError]);

  return {
    supported,
    state,
    checkForUpdates,
    restartAndInstall
  };
}
