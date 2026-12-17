/**
 * Preload Script for NodeTool Electron Application
 *
 * This script serves as a secure bridge between the renderer process and the main process.
 * It exposes a single, namespaced API via contextBridge that follows SDK design principles:
 *
 * - Single global entry point: window.api
 * - Namespaced by capability (server, packages, workflows, etc.)
 * - Events return unsubscribe functions
 * - IPC semantics are completely hidden from renderer
 * - Input validation at the trust boundary
 */

import { contextBridge, ipcRenderer, webUtils } from "electron";

import {
  AppUpdateIpcResult,
  AppUpdateState,
  IpcChannels,
  IpcEvents,
  MenuEventData,
  PythonPackages,
  Workflow,
  ModelDirectory,
  SystemDirectory,
  DialogOpenFileRequest,
  DialogOpenFolderRequest,
  RuntimePackageId,
  VstGetParametersRequest,
  VstListPresetsRequest,
  VstOpenEditorRequest,
  VstPluginParameterChange,
  VstPluginTarget,
  VstRenderRequest,
  VstSelectPresetRequest,
  VstSetParametersRequest,
  SystemNotificationRequest,
  CloudRequestInput,
  CloudResponse,
  CloudDocumentRef,
  CloudSocketOpenResult,
  CloudTransferInput,
  CloudWindowOpenResult,
  CloudLocalResult,
  CloudWindowOrigin,
  TransferResult,
} from "./types.d";
import { isString } from "./typePredicates";

// ============================================================================
// Type Definitions
// ============================================================================

type ClipboardType = "clipboard" | "selection";

/**
 * Whether this window is the cloud window, and for which server and account
 * (D27). The main process answers once, before page code runs, so the page
 * cannot make itself a cloud window.
 */
function readCloudWindowOrigin(): CloudWindowOrigin | null {
  let answer: { server?: unknown; account?: unknown } | null = null;
  try {
    answer = ipcRenderer.sendSync(IpcChannels.CLOUD_WINDOW_ORIGIN);
  } catch {
    return null;
  }
  if (answer && isString(answer.server) && isString(answer.account) && answer.server && answer.account) {
    return Object.freeze({ server: answer.server, account: answer.account });
  }
  return null;
}

const cloudWindowOrigin = readCloudWindowOrigin();

/** Update settings, hidden in the isolated cloud window. */
const updateSettingsApi = cloudWindowOrigin
  ? undefined
  : {
      /** Get auto-updates setting (opt-in, default is false) */
      getAutoUpdates: () =>
        ipcRenderer.invoke(IpcChannels.SETTINGS_GET_AUTO_UPDATES),

      /** Set auto-updates setting (opt-in) */
      setAutoUpdates: (enabled: boolean) =>
        ipcRenderer.invoke(IpcChannels.SETTINGS_SET_AUTO_UPDATES, enabled),

      /** Get the selected desktop update channel */
      getUpdateChannel: () =>
        ipcRenderer.invoke(IpcChannels.SETTINGS_GET_UPDATE_CHANNEL),

      /** Set the selected desktop update channel */
      setUpdateChannel: (channel: "latest" | "nightly") =>
        ipcRenderer.invoke(IpcChannels.SETTINGS_SET_UPDATE_CHANNEL, channel),
    };

// ============================================================================
// Event Handler Factory
// ============================================================================

/**
 * Creates an event subscription that returns an unsubscribe function.
 * This pattern ensures all event listeners can be properly cleaned up.
 */
function createEventSubscription<T extends keyof IpcEvents>(
  channel: T,
): (callback: (data: IpcEvents[T]) => void) => () => void {
  return (callback: (data: IpcEvents[T]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: IpcEvents[T]) =>
      callback(data);
    ipcRenderer.on(channel, listener);

    // Return unsubscribe function
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
}

// ============================================================================
// Backwards-compat event unsubscription support
// ============================================================================

const menuEventUnsubscribers = new Map<
  (data: MenuEventData) => void,
  () => void
>();

// ============================================================================
// Input Validation Helpers
// ============================================================================

/**
 * Validates that a path string is safe (no null bytes, reasonable length)
 */
function validatePath(path: string): string {
  if (!isString(path)) {
    throw new Error("Path must be a string");
  }
  if (path.includes("\0")) {
    throw new Error("Path contains invalid characters");
  }
  if (path.length > 4096) {
    throw new Error("Path exceeds maximum length");
  }
  return path;
}

/**
 * Validates that a URL string is safe
 */
function validateUrl(url: string): string {
  if (!isString(url)) {
    throw new Error("URL must be a string");
  }
  if (url.length > 8192) {
    throw new Error("URL exceeds maximum length");
  }
  // Only allow http, https, and file protocols
  try {
    const parsed = new URL(url);
    if (!["http:", "https:", "file:"].includes(parsed.protocol)) {
      throw new Error("Invalid URL protocol");
    }
  } catch {
    throw new Error("Invalid URL format");
  }
  return url;
}

/**
 * Validates repository ID format (owner/repo)
 */
function validateRepoId(repoId: string): string {
  if (!isString(repoId)) {
    throw new Error("Repository ID must be a string");
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repoId)) {
    throw new Error("Invalid repository ID format");
  }
  return repoId;
}

/** Validate an npm package spec — name with optional scope and version. */
function validateNpmSpec(spec: string): string {
  if (!isString(spec)) {
    throw new Error("Pack spec must be a string");
  }
  if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.\-^~><=*]+)?$/i.test(spec)) {
    throw new Error("Invalid npm pack spec");
  }
  return spec;
}

/** Validate a vault display name — non-empty after trimming, bounded length. */
function validateVaultName(name: string): string {
  if (!isString(name)) {
    throw new Error("Vault name must be a string");
  }
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Vault name cannot be empty");
  }
  if (trimmed.length > 100) {
    throw new Error("Vault name exceeds maximum length");
  }
  return trimmed;
}

/** Validate a bare npm package name (no version). */
function validateNpmName(name: string): string {
  if (!isString(name)) {
    throw new Error("Pack name must be a string");
  }
  if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) {
    throw new Error("Invalid npm pack name");
  }
  return name;
}

// ============================================================================
// API Definition
// ============================================================================

/**
 * Expose the unified API to renderer process through contextBridge.
 * This creates the window.api object with namespaced capabilities.
 */
const VST_INSTANCE_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const VST_MAX_INT32 = 2_147_483_647;
const VST_MAX_STATE_LENGTH = 8_000_000;
const VST_MAX_RENDER_FRAMES = 192_000 * 600;
const VST_MAX_EVENTS = 100_000;
const VST_MAX_PARAM_CHANGES = 128;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return Number.isInteger(value);
}

function validateVstInstance(instance: unknown): string {
  if (!isString(instance) || !VST_INSTANCE_PATTERN.test(instance)) {
    throw new Error("Invalid VST instance id");
  }
  return instance;
}

function validateVstPluginTarget(plugin: unknown): VstPluginTarget {
  if (!isPlainRecord(plugin)) {
    throw new Error("Invalid VST plugin target");
  }
  const pathVal = validatePath(plugin.path as string);
  if (pathVal.length === 0) {
    throw new Error("Invalid VST plugin path");
  }
  if (!isString(plugin.uid) || plugin.uid.length === 0 || plugin.uid.length > 512) {
    throw new Error("Invalid VST plugin uid");
  }
  return { path: pathVal, uid: plugin.uid };
}

function validateVstState(state: unknown): string | null {
  if (state === null) return null;
  if (!isString(state) || state.length > VST_MAX_STATE_LENGTH) {
    throw new Error("Invalid VST plugin state");
  }
  return state;
}

function validateVstRenderRequest(request: unknown): VstRenderRequest {
  if (!isPlainRecord(request)) {
    throw new Error("Invalid VST render request");
  }
  const plugin = validateVstPluginTarget(request.plugin);
  const state = validateVstState(request.state);
  const sampleRate = request.sampleRate;
  if (!isFiniteNumber(sampleRate) || sampleRate < 8000 || sampleRate > 384_000) {
    throw new Error("Invalid VST sampleRate");
  }
  const frames = request.frames;
  if (!isInteger(frames) || frames < 0 || frames > VST_MAX_RENDER_FRAMES) {
    throw new Error("Invalid VST frames");
  }
  if (!Array.isArray(request.events) || request.events.length > VST_MAX_EVENTS) {
    throw new Error("Invalid VST events");
  }
  const events = request.events.map((ev) => {
    if (!isPlainRecord(ev)) {
      throw new Error("Invalid VST note event");
    }
    const { pitch, velocity, startFrame, gateOffFrame } = ev;
    if (
      !isInteger(pitch) || pitch < 0 || pitch > 127 ||
      !isInteger(velocity) || velocity < 1 || velocity > 127 ||
      !isInteger(startFrame) || startFrame < 0 ||
      !isInteger(gateOffFrame) || gateOffFrame < 0
    ) {
      throw new Error("Invalid VST note event");
    }
    return { pitch, velocity, startFrame, gateOffFrame };
  });
  return { plugin, state, sampleRate, frames, events };
}

function validateVstOpenEditorRequest(request: unknown): VstOpenEditorRequest {
  if (!isPlainRecord(request)) {
    throw new Error("Invalid VST editor request");
  }
  if (!isString(request.title) || request.title.length > 200) {
    throw new Error("Invalid VST editor title");
  }
  return {
    instance: validateVstInstance(request.instance),
    plugin: validateVstPluginTarget(request.plugin),
    state: validateVstState(request.state),
    title: request.title,
  };
}

function validateVstListPresetsRequest(request: unknown): VstListPresetsRequest {
  if (!isPlainRecord(request)) {
    throw new Error("Invalid VST listPresets request");
  }
  return {
    instance: validateVstInstance(request.instance),
    plugin: validateVstPluginTarget(request.plugin),
    state: validateVstState(request.state),
  };
}

function validateVstSelectPresetRequest(request: unknown): VstSelectPresetRequest {
  if (!isPlainRecord(request)) {
    throw new Error("Invalid VST selectPreset request");
  }
  const instance = validateVstInstance(request.instance);
  const plugin = validateVstPluginTarget(request.plugin);
  const state = validateVstState(request.state);
  let presetIndex: number | undefined;
  let presetName: string | undefined;
  if (request.presetIndex !== undefined) {
    if (
      !isInteger(request.presetIndex) ||
      request.presetIndex < 0 ||
      request.presetIndex > VST_MAX_INT32
    ) {
      throw new Error("Invalid VST presetIndex");
    }
    presetIndex = request.presetIndex;
  }
  if (request.presetName !== undefined) {
    if (!isString(request.presetName) || request.presetName.length === 0 || request.presetName.length > 256) {
      throw new Error("Invalid VST presetName");
    }
    presetName = request.presetName;
  }
  if (presetIndex === undefined && presetName === undefined) {
    throw new Error("Invalid VST selectPreset request: presetIndex or presetName is required");
  }
  const result: VstSelectPresetRequest = {
    instance,
    plugin,
    state,
  };
  if (presetIndex !== undefined) {
    result.presetIndex = presetIndex;
  }
  if (presetName !== undefined) {
    result.presetName = presetName;
  }
  return result;
}

function validateVstGetParametersRequest(request: unknown): VstGetParametersRequest {
  if (!isPlainRecord(request)) {
    throw new Error("Invalid VST getParameters request");
  }
  return {
    instance: validateVstInstance(request.instance),
    plugin: validateVstPluginTarget(request.plugin),
    state: validateVstState(request.state),
  };
}

function validateVstSetParametersRequest(request: unknown): VstSetParametersRequest {
  if (!isPlainRecord(request)) {
    throw new Error("Invalid VST setParameters request");
  }
  const instance = validateVstInstance(request.instance);
  const plugin = validateVstPluginTarget(request.plugin);
  const state = validateVstState(request.state);
  if (
    !Array.isArray(request.changes) ||
    request.changes.length === 0 ||
    request.changes.length > VST_MAX_PARAM_CHANGES
  ) {
    throw new Error("Invalid VST parameter changes");
  }
  const changes: VstPluginParameterChange[] = request.changes.map((entry) => {
    if (!isPlainRecord(entry)) {
      throw new Error("Invalid VST parameter change");
    }
    let id: string | undefined;
    let index: number | undefined;
    let value: number | undefined;
    let displayValue: string | undefined;
    if (entry.id !== undefined) {
      if (!isString(entry.id) || entry.id.length === 0 || entry.id.length > 256) {
        throw new Error("Invalid VST parameter id");
      }
      id = entry.id;
    }
    if (entry.index !== undefined) {
      if (
        !isInteger(entry.index) ||
        entry.index < 0 ||
        entry.index > VST_MAX_INT32
      ) {
        throw new Error("Invalid VST parameter index");
      }
      index = entry.index;
    }
    if (id === undefined && index === undefined) {
      throw new Error("Invalid VST parameter change: id or index is required");
    }
    if (entry.value !== undefined) {
      if (!isFiniteNumber(entry.value) || entry.value < 0 || entry.value > 1) {
        throw new Error("Invalid VST parameter value");
      }
      value = entry.value;
    }
    if (entry.displayValue !== undefined) {
      if (!isString(entry.displayValue) || entry.displayValue.length === 0 || entry.displayValue.length > 256) {
        throw new Error("Invalid VST parameter displayValue");
      }
      displayValue = entry.displayValue;
    }
    if ((value !== undefined) === (displayValue !== undefined)) {
      throw new Error("Invalid VST parameter change: provide value or displayValue");
    }
    const change: VstPluginParameterChange = {};
    if (id !== undefined) {
      change.id = id;
    }
    if (index !== undefined) {
      change.index = index;
    }
    if (value !== undefined) {
      change.value = value;
    }
    if (displayValue !== undefined) {
      change.displayValue = displayValue;
    }
    return change;
  });
  return { instance, plugin, state, changes };
}

// ============================================================================
// vst: VST3/AU instruments and effects, hosted by the NodeToolVstHost helper process
// ============================================================================
const vstApi = {
  /** Whether the helper is installed. */
  status: () => ipcRenderer.invoke(IpcChannels.VST_STATUS),
  /** The VST3/AU plug-ins on this computer. */
  scan: (rescan?: boolean, includeEffects?: boolean) =>
    ipcRenderer.invoke(
      IpcChannels.VST_SCAN,
      includeEffects === true
        ? { rescan: rescan === true, includeEffects: true }
        : { rescan: rescan === true },
    ),
  /** Render note events through a plug-in, as planar stereo. */
  render: (request: VstRenderRequest) =>
    ipcRenderer.invoke(IpcChannels.VST_RENDER, validateVstRenderRequest(request)),
  /** Open the plug-in's own window for one track. */
  openEditor: (request: VstOpenEditorRequest) =>
    ipcRenderer.invoke(IpcChannels.VST_OPEN_EDITOR, validateVstOpenEditorRequest(request)),
  closeEditor: (instance: string) =>
    ipcRenderer.invoke(IpcChannels.VST_CLOSE_EDITOR, validateVstInstance(instance)),
  /** List presets (programs) exposed by a plug-in instance. */
  listPresets: (request: VstListPresetsRequest) =>
    ipcRenderer.invoke(IpcChannels.VST_LIST_PRESETS, validateVstListPresetsRequest(request)),
  /** Select a preset on a plug-in instance and return its updated state. */
  selectPreset: (request: VstSelectPresetRequest) =>
    ipcRenderer.invoke(IpcChannels.VST_SELECT_PRESET, validateVstSelectPresetRequest(request)),
  /** Read parameters of a plug-in instance (normalized and display values). */
  getParameters: (request: VstGetParametersRequest) =>
    ipcRenderer.invoke(IpcChannels.VST_GET_PARAMETERS, validateVstGetParametersRequest(request)),
  /** Update parameters of a plug-in instance and return its updated state. */
  setParameters: (request: VstSetParametersRequest) =>
    ipcRenderer.invoke(IpcChannels.VST_SET_PARAMETERS, validateVstSetParametersRequest(request)),
  /** State changes from an open plug-in window, and the helper exiting. */
  onEvent: createEventSubscription(IpcChannels.VST_EVENT),
};

// ============================================================================
// updates: Application update events (local windows only; hidden in cloud window)
// ============================================================================
const updatesApi = {
  /** Get the current desktop update state */
  getState: (): Promise<AppUpdateIpcResult<AppUpdateState>> =>
    ipcRenderer.invoke(IpcChannels.UPDATE_GET_STATE),

  /** Check GitHub Releases for a newer desktop build */
  checkForUpdates: (): Promise<AppUpdateIpcResult<AppUpdateState>> =>
    ipcRenderer.invoke(IpcChannels.UPDATE_CHECK),

  /** Subscribe to desktop update state transitions */
  onStateChange: createEventSubscription(IpcChannels.UPDATE_STATE_CHANGED),

  /** Subscribe to update available event */
  onAvailable: createEventSubscription(IpcChannels.UPDATE_AVAILABLE),

  /** Restart and install the downloaded update */
  restartAndInstall: (): Promise<AppUpdateIpcResult<void>> =>
    ipcRenderer.invoke(IpcChannels.INSTALL_UPDATE),
};

const api = {
  // Platform information (exposed as static value)
  platform: process.platform,

  // ============================================================================
  // Backwards-compatible (flat) API surface
  // ============================================================================

  /** OS integration (legacy names) */
  openLogFile: () => ipcRenderer.invoke(IpcChannels.OPEN_LOG_FILE),
  showItemInFolder: (fullPath: string) =>
    ipcRenderer.invoke(IpcChannels.SHOW_ITEM_IN_FOLDER, validatePath(fullPath)),
  openModelDirectory: (target: ModelDirectory) =>
    ipcRenderer.invoke(IpcChannels.FILE_EXPLORER_OPEN_DIRECTORY, target),
  openModelPath: (path: string) =>
    ipcRenderer.invoke(IpcChannels.FILE_EXPLORER_OPEN_PATH, {
      path: validatePath(path),
    }),
  openSystemDirectory: (target: SystemDirectory) =>
    ipcRenderer.invoke(IpcChannels.FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY, target),
  openExternal: (url: string) =>
    ipcRenderer.invoke(IpcChannels.PACKAGE_OPEN_EXTERNAL, validateUrl(url)),

  /** Workflow notifications (legacy names) */
  onCreateWorkflow: (workflow: Workflow) =>
    ipcRenderer.invoke(IpcChannels.ON_CREATE_WORKFLOW, workflow),
  onUpdateWorkflow: (workflow: Workflow) =>
    ipcRenderer.invoke(IpcChannels.ON_UPDATE_WORKFLOW, workflow),
  onDeleteWorkflow: (workflow: Workflow) =>
    ipcRenderer.invoke(IpcChannels.ON_DELETE_WORKFLOW, workflow),

  /** Server (legacy names) */
  restartServer: () => ipcRenderer.invoke(IpcChannels.RESTART_SERVER),
  onServerLog: createEventSubscription(IpcChannels.SERVER_LOG),

  /** Log viewer (legacy names) */
  getLogs: () => ipcRenderer.invoke(IpcChannels.GET_LOGS),
  clearLogs: () => ipcRenderer.invoke(IpcChannels.CLEAR_LOGS),

  /** Window controls (legacy name) */
  windowControls: {
    close: () => ipcRenderer.send(IpcChannels.WINDOW_CLOSE),
    minimize: () => ipcRenderer.send(IpcChannels.WINDOW_MINIMIZE),
    maximize: () => ipcRenderer.send(IpcChannels.WINDOW_MAXIMIZE),
  },

  /** Menu events (legacy names) */
  onMenuEvent: (callback: (data: MenuEventData) => void) => {
    const existingUnsubscribe = menuEventUnsubscribers.get(callback);
    if (existingUnsubscribe) existingUnsubscribe();
    const unsubscribe = createEventSubscription(IpcChannels.MENU_EVENT)(
      callback,
    );
    menuEventUnsubscribers.set(callback, unsubscribe);
  },
  unregisterMenuEvent: (callback: (data: MenuEventData) => void) => {
    const unsubscribe = menuEventUnsubscribers.get(callback);
    if (!unsubscribe) return;
    unsubscribe();
    menuEventUnsubscribers.delete(callback);
  },

  /** Mirror the renderer's snap-to-grid setting onto the View menu checkbox. */
  setMenuSnapToGrid: (enabled: boolean) =>
    ipcRenderer.send(IpcChannels.MENU_SET_SNAP_TO_GRID, enabled),

  /** Enable File > Publish to Cloud and Synchronize for the main window's project. */
  setMenuCloudTransfer: (enabled: boolean) =>
    ipcRenderer.send(IpcChannels.MENU_SET_CLOUD_TRANSFER, enabled),

  // ============================================================================
  // server: Server lifecycle, logs, and status
  // ============================================================================
  server: {
    /** Get current server state */
    getState: () => ipcRenderer.invoke(IpcChannels.GET_SERVER_STATE),

    /** Start the backend server */
    start: () => ipcRenderer.invoke(IpcChannels.START_SERVER),

    /** Restart the backend server */
    restart: () => ipcRenderer.invoke(IpcChannels.RESTART_SERVER),

    /** Subscribe to server started event */
    onStarted: createEventSubscription(IpcChannels.SERVER_STARTED),

    /** Subscribe to server log messages */
    onLog: createEventSubscription(IpcChannels.SERVER_LOG),

    /** Subscribe to server error events */
    onError: createEventSubscription(IpcChannels.SERVER_ERROR),

    /** Subscribe to boot messages */
    onBootMessage: createEventSubscription(IpcChannels.BOOT_MESSAGE),
  },

  // ============================================================================
  // workflows: Workflow CRUD operations
  // ============================================================================
  workflows: {
    /** Notify main process of workflow creation */
    create: (workflow: Workflow) =>
      ipcRenderer.invoke(IpcChannels.ON_CREATE_WORKFLOW, workflow),

    /** Notify main process of workflow update */
    update: (workflow: Workflow) =>
      ipcRenderer.invoke(IpcChannels.ON_UPDATE_WORKFLOW, workflow),

    /** Notify main process of workflow deletion */
    delete: (workflow: Workflow) =>
      ipcRenderer.invoke(IpcChannels.ON_DELETE_WORKFLOW, workflow),
  },

  // ============================================================================
  // packages: Package management
  // ============================================================================
  packages: {
    /** List all available packages from registry */
    listAvailable: () => ipcRenderer.invoke(IpcChannels.PACKAGE_LIST_AVAILABLE),

    /** List all installed packages */
    listInstalled: () => ipcRenderer.invoke(IpcChannels.PACKAGE_LIST_INSTALLED),

    /** Install a package by repository ID */
    install: (repoId: string) =>
      ipcRenderer.invoke(IpcChannels.PACKAGE_INSTALL, {
        repo_id: validateRepoId(repoId),
      }),

    /** Uninstall a package by repository ID */
    uninstall: (repoId: string) =>
      ipcRenderer.invoke(IpcChannels.PACKAGE_UNINSTALL, {
        repo_id: validateRepoId(repoId),
      }),

    /** Update a package by repository ID */
    update: (repoId: string) =>
      ipcRenderer.invoke(IpcChannels.PACKAGE_UPDATE, validateRepoId(repoId)),

    /** Search for nodes across packages */
    searchNodes: (query: string) =>
      ipcRenderer.invoke(IpcChannels.PACKAGE_SEARCH_NODES, query),

    /** Subscribe to package updates available event */
    onUpdatesAvailable: createEventSubscription(
      IpcChannels.PACKAGE_UPDATES_AVAILABLE,
    ),

    /** Check package versions against expected versions */
    checkVersion: () =>
      ipcRenderer.invoke(IpcChannels.PACKAGE_VERSION_CHECK),

    /** List installed packs that pin an older nodetool-core and cannot load */
    listStale: () => ipcRenderer.invoke(IpcChannels.PACKAGE_STALE_LIST),

    /** Get runtime package statuses for all registered runtimes */
    getRuntimeStatuses: () =>
      ipcRenderer.invoke(IpcChannels.RUNTIME_PACKAGE_STATUSES),

    /** Install a runtime package */
    installRuntime: (packageId: RuntimePackageId, installLocation?: string) =>
      ipcRenderer.invoke(IpcChannels.RUNTIME_PACKAGE_INSTALL, {
        packageId,
        installLocation,
      }),

    /** Uninstall a runtime package */
    uninstallRuntime: (packageId: RuntimePackageId) =>
      ipcRenderer.invoke(IpcChannels.RUNTIME_PACKAGE_UNINSTALL, { packageId }),

    /** Reinstall a runtime package at the version this build pins */
    updateRuntime: (packageId: RuntimePackageId) =>
      ipcRenderer.invoke(IpcChannels.RUNTIME_PACKAGE_UPDATE, { packageId }),

    /** Get current conda install location */
    getInstallLocation: () =>
      ipcRenderer.invoke(IpcChannels.RUNTIME_GET_INSTALL_LOCATION),

    /** Open folder picker for conda install location */
    selectInstallLocation: () =>
      ipcRenderer.invoke(IpcChannels.RUNTIME_SELECT_INSTALL_LOCATION),
  },

  // ============================================================================
  // nodePacks: third-party TypeScript node packs (separate from `packages`,
  // which manages Python nodes via the registry)
  // ============================================================================
  nodePacks: {
    /** List packs installed in the Electron-managed install root. */
    listInstalled: () =>
      ipcRenderer.invoke(IpcChannels.NODE_PACK_LIST_INSTALLED),

    /** Install a pack by npm spec (e.g. `@acme/cool-nodes` or `cool-nodes@1.2.3`). */
    install: (spec: string) =>
      ipcRenderer.invoke(IpcChannels.NODE_PACK_INSTALL, {
        spec: validateNpmSpec(spec),
      }),

    /** Uninstall a pack by package name. */
    uninstall: (name: string) =>
      ipcRenderer.invoke(IpcChannels.NODE_PACK_UNINSTALL, {
        name: validateNpmName(name),
      }),

    /**
     * Approve a register/hybrid pack: verify the recorded artifact identity,
     * then run its lifecycle scripts against the copy already on disk.
     */
    trust: (name: string) =>
      ipcRenderer.invoke(IpcChannels.NODE_PACK_TRUST, {
        name: validateNpmName(name),
      }),

    /** Path of the install root (so the UI can show it). */
    getInstallDir: () =>
      ipcRenderer.invoke(IpcChannels.NODE_PACK_GET_INSTALL_DIR),

    /** List the built-in packs that ship with NodeTool and their enabled state. */
    listBuiltin: () => ipcRenderer.invoke(IpcChannels.BUILTIN_PACK_LIST),

    /** Enable or disable a built-in pack. Takes effect on the next server restart. */
    setBuiltinEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(IpcChannels.BUILTIN_PACK_SET_ENABLED, {
        id,
        enabled,
      }),
  },

  // ============================================================================
  // window: Window controls
  // ============================================================================
  window: {
    /** Close the current window */
    close: () => ipcRenderer.send(IpcChannels.WINDOW_CLOSE),

    /** Minimize the current window */
    minimize: () => ipcRenderer.send(IpcChannels.WINDOW_MINIMIZE),

    /** Maximize/restore the current window */
    maximize: () => ipcRenderer.send(IpcChannels.WINDOW_MAXIMIZE),
  },

  // ============================================================================
  // system: OS integration, file explorer, external links
  // ============================================================================
  system: {
    /** Open the application log file */
    openLogFile: () => ipcRenderer.invoke(IpcChannels.OPEN_LOG_FILE),

    /** Show an item in the file explorer */
    showItemInFolder: (fullPath: string) =>
      ipcRenderer.invoke(
        IpcChannels.SHOW_ITEM_IN_FOLDER,
        validatePath(fullPath),
      ),

    /** Open a model directory (huggingface or ollama) */
    openModelDirectory: (target: ModelDirectory) =>
      ipcRenderer.invoke(IpcChannels.FILE_EXPLORER_OPEN_DIRECTORY, target),

    /** Open a specific path in the file explorer */
    openModelPath: (path: string) =>
      ipcRenderer.invoke(IpcChannels.FILE_EXPLORER_OPEN_PATH, {
        path: validatePath(path),
      }),

    /** Open a system directory (installation or logs) */
    openSystemDirectory: (target: SystemDirectory) =>
      ipcRenderer.invoke(
        IpcChannels.FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY,
        target,
      ),

    /** Open a URL in the system browser */
    openExternal: (url: string) =>
      ipcRenderer.invoke(IpcChannels.PACKAGE_OPEN_EXTERNAL, validateUrl(url)),

  },

  // ============================================================================
  // clipboard: Clipboard operations
  // ============================================================================
  clipboard: {
    /** Read text from clipboard */
    readText: (type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_TEXT, type),

    /** Write text to clipboard */
    writeText: (text: string, type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_WRITE_TEXT, { text, type }),

    /** Read HTML from clipboard */
    readHTML: (type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_HTML, type),

    /** Write HTML to clipboard */
    writeHTML: (markup: string, type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_WRITE_HTML, { markup, type }),

    /** Read image from clipboard (returns data URL) */
    readImage: (type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_IMAGE, type),

    /** Write image to clipboard from data URL */
    writeImage: (dataUrl: string, type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_WRITE_IMAGE, { dataUrl, type }),

    /** Read RTF from clipboard */
    readRTF: (type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_RTF, type),

    /** Write RTF to clipboard */
    writeRTF: (text: string, type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_WRITE_RTF, { text, type }),

    /** Read bookmark from clipboard (macOS/Windows) */
    readBookmark: () => ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_BOOKMARK),

    /** Write bookmark to clipboard (macOS/Windows) */
    writeBookmark: (title: string, url: string, type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_WRITE_BOOKMARK, {
        title,
        url: validateUrl(url),
        type,
      }),

    /** Read find pasteboard text (macOS only) */
    readFindText: () =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_FIND_TEXT),

    /** Write to find pasteboard (macOS only) */
    writeFindText: (text: string) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_WRITE_FIND_TEXT, text),

    /** Clear clipboard contents */
    clear: (type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_CLEAR, type),

    /** Get available clipboard formats */
    availableFormats: (type?: ClipboardType) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_AVAILABLE_FORMATS, type),

    /** Read file paths from clipboard (cross-platform) */
    readFilePaths: () =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_FILE_PATHS),

    /** Read raw buffer data from clipboard for a specific format (returns base64) */
    readBuffer: (format: string) =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_READ_BUFFER, format),

    /** Get comprehensive clipboard content info for smart paste decisions */
    getContentInfo: () =>
      ipcRenderer.invoke(IpcChannels.CLIPBOARD_GET_CONTENT_INFO),

    /** Read file content as data URL */
    readFileAsDataURL: (filePath: string) =>
      ipcRenderer.invoke(
        IpcChannels.FILE_READ_AS_DATA_URL,
        validatePath(filePath),
      ),

    /** Read file content as buffer */
    readFileBuffer: (filePath: string) =>
      ipcRenderer.invoke(
        IpcChannels.FILE_READ_BUFFER,
        validatePath(filePath),
      ),
  },

  // ============================================================================
  // logs: Log viewer operations
  // ============================================================================
  logs: {
    /** Get all server logs */
    getAll: () => ipcRenderer.invoke(IpcChannels.GET_LOGS),

    /** Clear all server logs */
    clear: () => ipcRenderer.invoke(IpcChannels.CLEAR_LOGS),
  },

  // ============================================================================
  // installer: Installation operations
  // ============================================================================
  installer: {
    /** Select a custom install location */
    selectLocation: () =>
      ipcRenderer.invoke(IpcChannels.SELECT_CUSTOM_LOCATION),

    /** Install to a specific location */
    install: (
      location: string,
      packages: PythonPackages,
      installLlamaCpp?: boolean,
    ) =>
      ipcRenderer.invoke(IpcChannels.INSTALL_TO_LOCATION, {
        location: validatePath(location),
        packages,
        installLlamaCpp,
      }),

    /** Subscribe to install location prompt */
    onLocationPrompt: createEventSubscription(
      IpcChannels.INSTALL_LOCATION_PROMPT,
    ),

    /** Subscribe to update/install progress */
    onProgress: createEventSubscription(IpcChannels.UPDATE_PROGRESS),
  },

  // ============================================================================
  // updates: Application update events (local windows only; hidden in cloud window)
  // ============================================================================
  updates: cloudWindowOrigin ? undefined : updatesApi,

  // ============================================================================
  // menu: Menu event handling
  // ============================================================================
  menu: {
    /** Subscribe to menu events (cut, copy, paste, etc.) */
    onEvent: createEventSubscription(IpcChannels.MENU_EVENT),

    /** Mirror the renderer's snap-to-grid setting onto the View menu checkbox. */
    setSnapToGrid: (enabled: boolean) =>
      ipcRenderer.send(IpcChannels.MENU_SET_SNAP_TO_GRID, enabled),
  },

  // ============================================================================
  // shell: Desktop integration (Electron shell module)
  // ============================================================================
  shell: {
    /** Show a file in the file manager */
    showItemInFolder: (fullPath: string) =>
      ipcRenderer.invoke(
        IpcChannels.SHELL_SHOW_ITEM_IN_FOLDER,
        validatePath(fullPath),
      ),

    /** Open a file in the desktop's default manner */
    openPath: (path: string) =>
      ipcRenderer.invoke(IpcChannels.SHELL_OPEN_PATH, validatePath(path)),

    /** Open an external URL in the default browser */
    openExternal: (
      url: string,
      options?: {
        activate?: boolean;
        workingDirectory?: string;
        logUsage?: boolean;
      },
    ) =>
      ipcRenderer.invoke(IpcChannels.SHELL_OPEN_EXTERNAL, {
        url: validateUrl(url),
        options,
      }),

    /** Play the system beep sound */
    beep: () => ipcRenderer.invoke(IpcChannels.SHELL_BEEP),
  },

  // ============================================================================
  // mcp: Model Context Protocol bundle install (Claude Desktop)
  // ============================================================================
  mcp: {
    /** Install the bundled NodeTool `.mcpb` into Claude Desktop. */
    installBundle: () => ipcRenderer.invoke(IpcChannels.MCP_INSTALL_BUNDLE),
  },

  // ============================================================================
  // vst: VST3/AU instruments and effects (local windows only; hidden in cloud window)
  // ============================================================================
  vst: cloudWindowOrigin ? undefined : vstApi,

  // ============================================================================
  // cloudAccount: the cloud sign-in the native apps share
  // ============================================================================
  cloudAccount: {
    /** The account state. It holds no token. */
    state: () => ipcRenderer.invoke(IpcChannels.CLOUD_ACCOUNT_STATE),
    /** Opens the server's sign-in page in the system browser. */
    signIn: () => ipcRenderer.invoke(IpcChannels.CLOUD_ACCOUNT_SIGN_IN),
    cancelSignIn: () => ipcRenderer.invoke(IpcChannels.CLOUD_ACCOUNT_CANCEL_SIGN_IN),
    /** Signs out of the node editor, the timeline and this app. */
    signOut: () => ipcRenderer.invoke(IpcChannels.CLOUD_ACCOUNT_SIGN_OUT),
    /** Every change of the state, including one made by another app. */
    onChange: createEventSubscription(IpcChannels.CLOUD_ACCOUNT_EVENT),
  },

  // ============================================================================
  // cloud: requests to the signed-in cloud server, without the credential
  // ============================================================================
  cloud: {
    /**
     * A request to a route of the signed-in server. The account helper adds
     * the token. A 3xx comes back as it is.
     */
    request: (request: CloudRequestInput): Promise<CloudResponse> =>
      ipcRenderer.invoke(IpcChannels.CLOUD_REQUEST, request),
    /** A call of the local server's transfer router for Publish to Cloud and Synchronize. */
    transfer: (request: CloudTransferInput): Promise<TransferResult> =>
      ipcRenderer.invoke(IpcChannels.CLOUD_TRANSFER, request),
    /**
     * The workflow socket of a cloud document: always `/ws` on the signed-in
     * server, opened by the main process with the account's token.
     */
    socket: {
      open: (): Promise<CloudSocketOpenResult> => ipcRenderer.invoke(IpcChannels.CLOUD_SOCKET_OPEN),
      send: (id: number, data: Uint8Array | string): Promise<boolean> =>
        ipcRenderer.invoke(IpcChannels.CLOUD_SOCKET_SEND, { id, data }),
      close: (id: number): Promise<void> => ipcRenderer.invoke(IpcChannels.CLOUD_SOCKET_CLOSE, { id }),
      /** Frames, the open and the close of every socket this window opened. */
      onEvent: createEventSubscription(IpcChannels.CLOUD_SOCKET_EVENT),
    },
    /** Opens a document of the signed-in server in the cloud window (D27). */
    openDocument: (document: CloudDocumentRef): Promise<CloudWindowOpenResult> =>
      ipcRenderer.invoke(IpcChannels.CLOUD_WINDOW_OPEN, { type: document?.type, id: document?.id }),
    /** In the cloud window, its server and account. Null in every other window. */
    window: cloudWindowOrigin,
    /** The cloud window's page is ready: the documents asked for so far. */
    windowReady: (): Promise<CloudDocumentRef[]> => ipcRenderer.invoke(IpcChannels.CLOUD_WINDOW_READY),
    /** Documents opened in the cloud window after it was ready. */
    onWindowDocument: createEventSubscription(IpcChannels.CLOUD_WINDOW_DOCUMENT),
    /** The desktop app asks the cloud window to flush its drafts. */
    onWindowClosing: createEventSubscription(IpcChannels.CLOUD_WINDOW_CLOSING),
    /** Reports whether every draft flush succeeded. */
    windowFlushed: (requestId: number, success: boolean): Promise<void> =>
      ipcRenderer.invoke(IpcChannels.CLOUD_WINDOW_FLUSHED, { requestId, success }),
    /** In the cloud window, a `cloudLocal.*` call on this computer's server. */
    local: (procedure: string, input: Record<string, unknown>): Promise<CloudLocalResult> =>
      ipcRenderer.invoke(IpcChannels.CLOUD_LOCAL_CALL, { procedure, input }),
  },

  // ============================================================================
  // notifications: Native OS notifications
  // ============================================================================
  notifications: {
    /**
     * Show a native notification while no app window is focused. Resolves
     * whether one was shown. Clicking it focuses this window.
     */
    show: (request: SystemNotificationRequest) =>
      ipcRenderer.invoke(IpcChannels.SYSTEM_NOTIFICATION_SHOW, {
        title: isString(request?.title) ? request.title : undefined,
        body: isString(request?.body) ? request.body : "",
        tag: isString(request?.tag) ? request.tag : undefined,
        silent: request?.silent === true,
      }),
  },

  // ============================================================================
  // settings: Application settings
  // ============================================================================
  settings: {
    /** Get the window close behavior setting (Windows only) */
    getCloseBehavior: () =>
      ipcRenderer.invoke(IpcChannels.SETTINGS_GET_CLOSE_BEHAVIOR),

    /** Set the window close behavior setting (Windows only) */
    setCloseBehavior: (action: "ask" | "quit" | "background") =>
      ipcRenderer.invoke(IpcChannels.SETTINGS_SET_CLOSE_BEHAVIOR, action),

    /** Get system information for about dialog */
    getSystemInfo: () => ipcRenderer.invoke(IpcChannels.GET_SYSTEM_INFO),

    getAutoUpdates: updateSettingsApi?.getAutoUpdates,
    setAutoUpdates: updateSettingsApi?.setAutoUpdates,
    getUpdateChannel: updateSettingsApi?.getUpdateChannel,
    setUpdateChannel: updateSettingsApi?.setUpdateChannel,

    /** Open the settings window */
    openSettings: () => ipcRenderer.invoke(IpcChannels.SHOW_SETTINGS),
  },

  // ============================================================================
  // dialog: Native file/folder dialogs
  // ============================================================================
  dialog: {
    /** Open a native file selection dialog */
    openFile: (options?: DialogOpenFileRequest) =>
      ipcRenderer.invoke(IpcChannels.DIALOG_OPEN_FILE, options || {}),

    /** Open a native folder selection dialog */
    openFolder: (options?: DialogOpenFolderRequest) =>
      ipcRenderer.invoke(IpcChannels.DIALOG_OPEN_FOLDER, options || {}),
  },

  // ============================================================================
  // vaults: switchable, isolated data stores (each its own SQLite database)
  // ============================================================================
  vaults: {
    /** List all vaults and which one is active. */
    list: () => ipcRenderer.invoke(IpcChannels.VAULT_LIST),

    /** Create a new vault (does not switch to it). */
    create: (name: string) =>
      ipcRenderer.invoke(IpcChannels.VAULT_CREATE, validateVaultName(name)),

    /** Rename an existing vault. */
    rename: (id: string, name: string) =>
      ipcRenderer.invoke(IpcChannels.VAULT_RENAME, {
        id,
        name: validateVaultName(name),
      }),

    /** Remove a vault from the list (files are left on disk). */
    delete: (id: string) => ipcRenderer.invoke(IpcChannels.VAULT_DELETE, id),

    /** Switch the active vault — restarts the backend and reloads the UI. */
    switch: (id: string) => ipcRenderer.invoke(IpcChannels.VAULT_SWITCH, id),
  },

  // ============================================================================
  // files: Local file helpers
  // ============================================================================
  files: {
    /**
     * Resolve the absolute disk path of a dropped or selected `File`. Electron
     * strips `File.path` for security, so the renderer must round-trip the
     * `File` object through `webUtils.getPathForFile` here in the preload.
     * Returns "" when no path is available (e.g. an in-memory `File`).
     */
    getPathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file) || "";
      } catch {
        return "";
      }
    },
  },

  // ============================================================================
  // logging: Renderer -> main logging bridge
  // ============================================================================
  logging: {
    log: (
      level: "info" | "warn" | "error",
      message: string,
      source?: string,
    ) =>
      ipcRenderer.invoke(IpcChannels.FRONTEND_LOG, {
        level,
        message,
        source,
      }),
  },

  // NOTE: We deliberately do NOT expose raw `ipcRenderer.invoke/send/on/off`
  // here. Exposing an unrestricted `ipc` namespace would defeat the purpose
  // of contextBridge — a compromised renderer could call any main-process
  // channel. Every capability must be declared as a named method on this
  // `api` object with input validation above.
};

/** The bridge surface exposed on `window.api`, named so tests can hold it. */
export type PreloadApi = typeof api;

contextBridge.exposeInMainWorld("api", api);
// Some pages (e.g. `electron/pages/*`) still refer to `window.electronAPI`.
contextBridge.exposeInMainWorld("electronAPI", api);
