import type {
  NodePackActionResult,
  NodePackInstallStatus
} from "@nodetool-ai/protocol/sandbox-package";

export type {
  NodePackActionResult,
  NodePackArtifactIdentity,
  NodePackInstallMode,
  NodePackInstallStatus
} from "@nodetool-ai/protocol/sandbox-package";

type ClipboardType = "clipboard" | "selection";
export type FrontendLogLevel = "info" | "warn" | "error";

export interface FrontendLogRequest {
  level: FrontendLogLevel;
  message: string;
  source?: string;
}

declare global {
  export interface Window {
    api: {
      platform: string;

      openLogFile: () => Promise<void>;
      showItemInFolder: (fullPath: string) => Promise<void>;
      openModelDirectory: (
        target: ModelDirectory,
      ) => Promise<FileExplorerResult>;
      openModelPath: (path: string) => Promise<FileExplorerResult>;
      openExternal: (url: string) => Promise<void>;

      onCreateWorkflow: (workflow: Workflow) => Promise<void>;
      onUpdateWorkflow: (workflow: Workflow) => Promise<void>;
      onDeleteWorkflow: (workflow: Workflow) => Promise<void>;

      restartServer: () => Promise<void>;
      onServerLog: (callback: (message: string) => void) => () => void;

      getLogs: () => Promise<string[]>;
      clearLogs: () => Promise<void>;

      onMenuEvent: (callback: (data: MenuEventData) => void) => void;
      unregisterMenuEvent: (callback: (data: MenuEventData) => void) => void;

      windowControls: {
        close: () => void;
        minimize: () => void;
        maximize: () => void;
      };

      // Server lifecycle, logs, and status
      server: {
        getState: () => Promise<ServerState>;
        start: () => Promise<void>;
        restart: () => Promise<void>;
        onStarted: (callback: () => void) => () => void;
        onLog: (callback: (message: string) => void) => () => void;
        onError: (callback: (data: { message: string }) => void) => () => void;
        onBootMessage: (callback: (message: string) => void) => () => void;
      };

      // Workflow CRUD operations
      workflows: {
        create: (workflow: Workflow) => Promise<void>;
        update: (workflow: Workflow) => Promise<void>;
        delete: (workflow: Workflow) => Promise<void>;
      };

      // Package management
      packages: {
        listAvailable: () => Promise<PackageListResponse>;
        listInstalled: () => Promise<InstalledPackageListResponse>;
        install: (repoId: string) => Promise<PackageResponse>;
        uninstall: (repoId: string) => Promise<PackageResponse>;
        update: (repoId: string) => Promise<PackageResponse>;
        searchNodes: (query: string) => Promise<PackageNode[]>;
        onUpdatesAvailable: (
          callback: (packages: PackageUpdateInfo[]) => void,
        ) => () => void;
        checkVersion: () => Promise<PackageVersionCheckResult[]>;
        /** Installed packs that pin an older nodetool-core and cannot load */
        listStale: () => Promise<PackageModel[]>;
        getRuntimeStatuses: () => Promise<RuntimePackageStatus[]>;
        installRuntime: (
          packageId: RuntimePackageId,
          installLocation?: string,
        ) => Promise<{ success: boolean; message: string }>;
        uninstallRuntime: (
          packageId: RuntimePackageId,
        ) => Promise<{ success: boolean; message: string }>;
        updateRuntime: (
          packageId: RuntimePackageId,
        ) => Promise<{ success: boolean; message: string }>;
        getInstallLocation: () => Promise<string>;
        selectInstallLocation: () => Promise<string | null>;
      };

      // Third-party TypeScript node packs + built-in pack toggles
      nodePacks: {
        listInstalled: () => Promise<NodePackInfo[]>;
        install: (spec: string) => Promise<NodePackActionResult>;
        uninstall: (name: string) => Promise<NodePackActionResult>;
        trust: (name: string) => Promise<NodePackActionResult>;
        getInstallDir: () => Promise<string>;
        listBuiltin: () => Promise<BuiltinPackStatus[]>;
        setBuiltinEnabled: (
          id: string,
          enabled: boolean,
        ) => Promise<BuiltinPackStatus[]>;
      };

      // Window controls
      window: {
        close: () => void;
        minimize: () => void;
        maximize: () => void;
      };

      // System integration
      system: {
        openLogFile: () => Promise<void>;
        showItemInFolder: (fullPath: string) => Promise<void>;
        openModelDirectory: (
          target: ModelDirectory,
        ) => Promise<FileExplorerResult>;
        openModelPath: (path: string) => Promise<FileExplorerResult>;
        openExternal: (url: string) => Promise<void>;
        getSystemInfo: () => Promise<SystemInfo>;
      };

      // Clipboard operations
      clipboard: {
        readText: (type?: ClipboardType) => Promise<string>;
        writeText: (text: string, type?: ClipboardType) => Promise<void>;
        readHTML: (type?: ClipboardType) => Promise<string>;
        writeHTML: (markup: string, type?: ClipboardType) => Promise<void>;
        readImage: (type?: ClipboardType) => Promise<string>;
        writeImage: (dataUrl: string, type?: ClipboardType) => Promise<void>;
        readRTF: (type?: ClipboardType) => Promise<string>;
        writeRTF: (text: string, type?: ClipboardType) => Promise<void>;
        readBookmark: () => Promise<{ title: string; url: string }>;
        writeBookmark: (
          title: string,
          url: string,
          type?: ClipboardType,
        ) => Promise<void>;
        readFindText: () => Promise<string>;
        writeFindText: (text: string) => Promise<void>;
        clear: (type?: ClipboardType) => Promise<void>;
        availableFormats: (type?: ClipboardType) => Promise<string[]>;
        readFilePaths: () => Promise<string[]>;
        readBuffer: (format: string) => Promise<string | null>;
        getContentInfo: () => Promise<ClipboardContentInfo>;
        readFileAsDataURL: (filePath: string) => Promise<string | null>;
      };

      // Log viewer
      logs: {
        getAll: () => Promise<string[]>;
        clear: () => Promise<void>;
      };

      // Renderer -> main logging bridge
      logging: {
        log: (
          level: FrontendLogLevel,
          message: string,
          source?: string,
        ) => Promise<void>;
      };

      // Installation
      installer: {
        selectLocation: () => Promise<string | null>;
        install: (
          location: string,
          packages: PythonPackages,
          installLlamaCpp?: boolean,
        ) => Promise<void>;
        onLocationPrompt: (
          callback: (data: InstallLocationData) => void,
        ) => () => void;
        onProgress: (
          callback: (data: UpdateProgressData) => void,
        ) => () => void;
      };

      // Updates (available in local desktop windows, omitted in cloud window)
      updates?: {
        getState: () => Promise<AppUpdateIpcResult<AppUpdateState>>;
        checkForUpdates: () => Promise<AppUpdateIpcResult<AppUpdateState>>;
        onStateChange: (callback: (state: AppUpdateState) => void) => () => void;
        onAvailable: (callback: (info: UpdateInfo) => void) => () => void;
        restartAndInstall: () => Promise<AppUpdateIpcResult<void>>;
      };

      // Menu events
      menu: {
        onEvent: (callback: (data: MenuEventData) => void) => () => void;
      };

      // Shell module - Desktop integration
      shell: {
        showItemInFolder: (fullPath: string) => Promise<void>;
        openPath: (path: string) => Promise<string>;
        openExternal: (
          url: string,
          options?: {
            activate?: boolean;
            workingDirectory?: string;
            logUsage?: boolean;
          },
        ) => Promise<void>;
        beep: () => void;
      };

      // Settings
      settings: {
        getCloseBehavior: () => Promise<WindowCloseAction>;
        setCloseBehavior: (action: WindowCloseAction) => Promise<void>;
        getSystemInfo: () => Promise<SystemInfo>;
        getAutoUpdates?: () => Promise<boolean>;
        setAutoUpdates?: (enabled: boolean) => Promise<void>;
        getUpdateChannel?: () => Promise<UpdateChannel>;
        setUpdateChannel?: (channel: UpdateChannel) => Promise<UpdateChannel>;
        openSettings: () => Promise<void>;
      };

      // Native dialog operations
      dialog: {
        openFile: (
          options?: DialogOpenFileRequest,
        ) => Promise<DialogOpenResult>;
        openFolder: (
          options?: DialogOpenFolderRequest,
        ) => Promise<DialogOpenResult>;
      };

      // Vaults: switchable, isolated data stores (each its own SQLite database)
      vaults: {
        list: () => Promise<VaultListResult>;
        create: (name: string) => Promise<VaultListResult>;
        rename: (id: string, name: string) => Promise<VaultListResult>;
        delete: (id: string) => Promise<VaultListResult>;
        switch: (id: string) => Promise<VaultListResult>;
      };

      // VST3/AU plug-in hosting (available in local desktop windows, omitted in cloud window)
      vst?: {
        status: () => Promise<VstHostStatus>;
        scan: (rescan?: boolean, includeEffects?: boolean) => Promise<VstPluginInfo[]>;
        render: (request: VstRenderRequest) => Promise<VstRenderResult>;
        openEditor: (request: VstOpenEditorRequest) => Promise<void>;
        closeEditor: (instance: string) => Promise<void>;
        listPresets: (request: VstListPresetsRequest) => Promise<VstListPresetsResult>;
        selectPreset: (request: VstSelectPresetRequest) => Promise<VstSelectPresetResult>;
        getParameters: (request: VstGetParametersRequest) => Promise<VstGetParametersResult>;
        setParameters: (request: VstSetParametersRequest) => Promise<VstSetParametersResult>;
        onEvent: (callback: (event: VstHostEvent) => void) => () => void;
      };
    };

    // Alias exposed by preload for legacy pages.
    electronAPI: Window["api"];
  }
}

export type ServerStatus = "idle" | "starting" | "started" | "error";

export interface ServerState {
  isStarted: boolean;
  status: ServerStatus;
  bootMsg: string;
  error?: string;
  logs: string[];
  initialURL: string;
  serverPort?: number;
}

// System information for about dialog
export interface SystemInfo {
  // App information
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  // OS information
  os: string;
  osVersion: string;
  arch: string;
  // Paths
  installPath: string;
  condaEnvPath: string;
  dataPath: string;
  logsPath: string;
  optionalNodePath: string;
  // Python and package versions
  pythonVersion: string | null;
  // Feature availability
  cudaAvailable: boolean;
  cudaVersion: string | null;
}

export interface JSONSchema {
  type: string;
  title?: string;
  label?: string;
  description?: string;
  format?: string;
  default?: unknown;
  required?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: string[];
  anyOf?: JSONSchema[];
  allOf?: JSONSchema[];
  oneOf?: JSONSchema[];
  not?: JSONSchema;
  properties?: Record<string, JSONSchema>;
  items?: JSONSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  definitions?: Record<string, JSONSchema>;
  $ref?: string;
}

export interface Node {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

export interface NodeProperty {
  name: string;
  label?: string;
  type?: string;
  default?: unknown;
  required?: boolean;
  description?: string;
  [key: string]: unknown;
}

export interface NodeOutputSlot {
  type: string;
  name: string;
  stream?: boolean;
}

export interface PackageNode {
  title: string;
  description: string;
  namespace: string;
  node_type: string;
  layout?: string;
  properties?: NodeProperty[];
  outputs?: NodeOutputSlot[];

  recommended_models?: unknown[];
  basic_fields?: string[];
  is_dynamic?: boolean;
  supports_dynamic_outputs?: boolean;
  // Augmented fields when fetched from registry
  package?: string; // repo_id like "owner/project"
  installed?: boolean;
}

export interface Edge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
}

// Mirrors `workflowResponse` in `@nodetool-ai/protocol/api-schemas/workflows`:
// claiming more than the wire guarantees is what left `tags` typed `string`
// while the server sends an array.
export interface Workflow {
  id: string;
  name: string;
  description?: string | null;
  created_at: string;
  updated_at: string;
  tags?: string[] | null;
  thumbnail?: string | null;
  thumbnail_url?: string | null;
  graph: {
    nodes: Node[];
    edges: Edge[];
  };
  input_schema?: JSONSchema | null;
  output_schema?: JSONSchema | null;
  /** `z.record(z.unknown())` server-side — no key here is schema-enforced. */
  settings?: Record<string, unknown> | null;
}

export interface MenuEventData {
  type:
    | "cut"
    | "copy"
    | "paste"
    | "selectAll"
    | "undo"
    | "redo"
    | "close"
    | "fitView"
    | "toggleSnapToGrid"
    | "openSettings";
}

/**
 * A vault: a self-contained, switchable data store (its own SQLite database,
 * assets folder, and vector-store database). `null` paths mean "use the backend
 * default" — that is how the built-in default vault maps onto the original
 * single-database install.
 */
export interface Vault {
  id: string;
  name: string;
  dbPath: string | null;
  assetPath: string | null;
  vectorPath: string | null;
}

/** The vault list plus which one is currently active. */
export interface VaultListResult {
  vaults: Vault[];
  activeVaultId: string;
}

export type ModelDirectory = "huggingface" | "ollama";

export type SystemDirectory = "installation" | "logs" | "assets";

export interface FileExplorerResult {
  status: "success" | "error";
  path?: string;
  message?: string;
}

// IPC Channel names as const enum for type safety
export enum IpcChannels {
  GET_SERVER_STATE = "get-server-state",
  OPEN_LOG_FILE = "open-log-file",
  SHOW_ITEM_IN_FOLDER = "show-item-in-folder",
  FILE_EXPLORER_OPEN_PATH = "file-explorer-open-path",
  FILE_EXPLORER_OPEN_DIRECTORY = "file-explorer-open-directory",
  INSTALL_TO_LOCATION = "install-to-location",
  SELECT_CUSTOM_LOCATION = "select-custom-location",
  START_SERVER = "start-server",
  RESTART_SERVER = "restart-server",
  BOOT_MESSAGE = "boot-message",
  SERVER_STARTED = "server-started",
  SERVER_LOG = "server-log",
  SERVER_ERROR = "server-error",
  UPDATE_PROGRESS = "update-progress",
  UPDATE_AVAILABLE = "update-available",
  UPDATE_GET_STATE = "update-get-state",
  UPDATE_CHECK = "update-check",
  UPDATE_STATE_CHANGED = "update-state-changed",
  INSTALL_LOCATION_PROMPT = "install-location-prompt",
  INSTALL_UPDATE = "install-update",
  WINDOW_CLOSE = "window-close",
  WINDOW_MINIMIZE = "window-minimize",
  WINDOW_MAXIMIZE = "window-maximize",
  CLIPBOARD_WRITE_TEXT = "clipboard-write-text",
  CLIPBOARD_READ_TEXT = "clipboard-read-text",
  CLIPBOARD_WRITE_IMAGE = "clipboard-write-image",
  CLIPBOARD_READ_IMAGE = "clipboard-read-image",
  CLIPBOARD_READ_HTML = "clipboard-read-html",
  CLIPBOARD_WRITE_HTML = "clipboard-write-html",
  CLIPBOARD_READ_RTF = "clipboard-read-rtf",
  CLIPBOARD_WRITE_RTF = "clipboard-write-rtf",
  CLIPBOARD_READ_BOOKMARK = "clipboard-read-bookmark",
  CLIPBOARD_WRITE_BOOKMARK = "clipboard-write-bookmark",
  CLIPBOARD_READ_FIND_TEXT = "clipboard-read-find-text",
  CLIPBOARD_WRITE_FIND_TEXT = "clipboard-write-find-text",
  CLIPBOARD_CLEAR = "clipboard-clear",
  CLIPBOARD_AVAILABLE_FORMATS = "clipboard-available-formats",
  MENU_EVENT = "menu-event",
  MENU_SET_SNAP_TO_GRID = "menu-set-snap-to-grid",
  MENU_SET_CLOUD_TRANSFER = "menu-set-cloud-transfer",
  ON_CREATE_WORKFLOW = "on-create-workflow",
  ON_UPDATE_WORKFLOW = "on-update-workflow",
  ON_DELETE_WORKFLOW = "on-delete-workflow",
  // Package manager channels
  PACKAGE_LIST_AVAILABLE = "package-list-available",
  PACKAGE_LIST_INSTALLED = "package-list-installed",
  PACKAGE_INSTALL = "package-install",
  PACKAGE_UNINSTALL = "package-uninstall",
  PACKAGE_UPDATE = "package-update",
  PACKAGE_OPEN_EXTERNAL = "package-open-external",
  PACKAGE_SEARCH_NODES = "package-search-nodes",
  PACKAGE_UPDATES_AVAILABLE = "package-updates-available",
  PACKAGE_VERSION_CHECK = "package-version-check",
  PACKAGE_STALE_LIST = "package-stale-list",
  // Node pack channels (third-party TypeScript node packs)
  NODE_PACK_LIST_INSTALLED = "node-pack-list-installed",
  NODE_PACK_INSTALL = "node-pack-install",
  NODE_PACK_UNINSTALL = "node-pack-uninstall",
  NODE_PACK_TRUST = "node-pack-trust",
  NODE_PACK_GET_INSTALL_DIR = "node-pack-get-install-dir",
  // Built-in node pack channels (first-party packs shipped with NodeTool)
  BUILTIN_PACK_LIST = "builtin-pack-list",
  BUILTIN_PACK_SET_ENABLED = "builtin-pack-set-enabled",
  // Runtime package channels
  RUNTIME_PACKAGE_STATUSES = "runtime-package-statuses",
  RUNTIME_PACKAGE_INSTALL = "runtime-package-install",
  RUNTIME_PACKAGE_UNINSTALL = "runtime-package-uninstall",
  RUNTIME_PACKAGE_UPDATE = "runtime-package-update",
  RUNTIME_GET_INSTALL_LOCATION = "runtime-get-install-location",
  RUNTIME_SELECT_INSTALL_LOCATION = "runtime-select-install-location",
  // Log viewer channels
  GET_LOGS = "get-logs",
  CLEAR_LOGS = "clear-logs",
  // Shell module channels
  SHELL_SHOW_ITEM_IN_FOLDER = "shell-show-item-in-folder",
  SHELL_OPEN_PATH = "shell-open-path",
  SHELL_OPEN_EXTERNAL = "shell-open-external",
  SHELL_BEEP = "shell-beep",
  // Settings channels
  SETTINGS_GET_CLOSE_BEHAVIOR = "settings-get-close-behavior",
  SETTINGS_SET_CLOSE_BEHAVIOR = "settings-set-close-behavior",
  SETTINGS_GET_AUTO_UPDATES = "settings-get-auto-updates",
  SETTINGS_SET_AUTO_UPDATES = "settings-set-auto-updates",
  SETTINGS_GET_UPDATE_CHANNEL = "settings-get-update-channel",
  SETTINGS_SET_UPDATE_CHANNEL = "settings-set-update-channel",
  SHOW_SETTINGS = "show-settings",
  // Vault channels (switchable, isolated data stores)
  VAULT_LIST = "vault-list",
  VAULT_CREATE = "vault-create",
  VAULT_RENAME = "vault-rename",
  VAULT_DELETE = "vault-delete",
  VAULT_SWITCH = "vault-switch",
  // System directory channels
  FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY = "file-explorer-open-system-directory",
  // System info channel
  GET_SYSTEM_INFO = "get-system-info",
  // Dialog channels
  DIALOG_OPEN_FILE = "dialog-open-file",
  DIALOG_OPEN_FOLDER = "dialog-open-folder",
  CLIPBOARD_READ_FILE_PATHS = "clipboard-read-file-paths",
  CLIPBOARD_READ_BUFFER = "clipboard-read-buffer",
  CLIPBOARD_GET_CONTENT_INFO = "clipboard-get-content-info",
  FILE_READ_AS_DATA_URL = "file-read-as-data-url",
  FILE_READ_BUFFER = "file-read-buffer",
  FRONTEND_LOG = "frontend-log",
  // MCP bundle (.mcpb) install for Claude Desktop
  MCP_INSTALL_BUNDLE = "mcp-install-bundle",
  // VST3/AU instruments and effects, hosted by the NodeToolVstHost helper process
  VST_STATUS = "vst-status",
  VST_SCAN = "vst-scan",
  VST_RENDER = "vst-render",
  VST_OPEN_EDITOR = "vst-open-editor",
  VST_CLOSE_EDITOR = "vst-close-editor",
  VST_LIST_PRESETS = "vst-list-presets",
  VST_SELECT_PRESET = "vst-select-preset",
  VST_GET_PARAMETERS = "vst-get-parameters",
  VST_SET_PARAMETERS = "vst-set-parameters",
  VST_EVENT = "vst-event",
  // The cloud account the native apps share, through nodetool-account-helper
  CLOUD_ACCOUNT_STATE = "cloud-account-state",
  CLOUD_ACCOUNT_SIGN_IN = "cloud-account-sign-in",
  CLOUD_ACCOUNT_CANCEL_SIGN_IN = "cloud-account-cancel-sign-in",
  CLOUD_ACCOUNT_SIGN_OUT = "cloud-account-sign-out",
  CLOUD_ACCOUNT_EVENT = "cloud-account-event",
  // Cloud requests and transfer calls, sent with the account by the helper
  CLOUD_REQUEST = "cloud-request",
  CLOUD_TRANSFER = "cloud-transfer",
  CLOUD_SOCKET_OPEN = "cloud-socket-open",
  CLOUD_SOCKET_SEND = "cloud-socket-send",
  CLOUD_SOCKET_CLOSE = "cloud-socket-close",
  CLOUD_SOCKET_EVENT = "cloud-socket-event",
  CLOUD_WINDOW_OPEN = "cloud-window-open",
  CLOUD_WINDOW_ORIGIN = "cloud-window-origin",
  CLOUD_WINDOW_READY = "cloud-window-ready",
  CLOUD_WINDOW_DOCUMENT = "cloud-window-document",
  CLOUD_WINDOW_CLOSING = "cloud-window-closing",
  CLOUD_WINDOW_FLUSHED = "cloud-window-flushed",
  CLOUD_LOCAL_CALL = "cloud-local-call",
  // Native OS notifications, shown while no app window is focused
  SYSTEM_NOTIFICATION_SHOW = "system-notification-show",
}

/**
 * The cloud account as the renderer sees it. It holds no token: the session
 * stays in the account helper.
 */
export interface CloudAccountState {
  /** False when this build has no account helper, or it stopped. */
  available: boolean;
  state: "signedOut" | "signingIn" | "signedIn";
  displayName: string;
  /** The signed-in account's id, empty otherwise. Not a credential. */
  accountId: string;
  serverOrigin: string;
  /** Signed out on this computer, and the server has not confirmed the end of the session yet. */
  serverEndPending: boolean;
  /** False when a managed policy turns the cloud features off. */
  cloudAvailable: boolean;
  /** False when the computer has no credential store. A sign-in then lasts until the app quits. */
  keychainAvailable: boolean;
  /** Why the last sign-in did not complete, or the policy's reason. */
  message: string;
}

/** Methods a cloud request may use. */
export type CloudMethod = "GET" | "HEAD" | "POST";

/**
 * A request of the renderer to the signed-in cloud server. It names no
 * credential: the account helper adds it.
 */
export interface CloudRequestInput {
  method: CloudMethod;
  /** A path on the signed-in server, with its query, such as `/trpc/workflows.get?input=…`. */
  path: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
}

export type CloudRequestError = "SIGNED_OUT" | "OFFLINE" | "REFUSED" | "CANCELLED" | "BUSY";

/** The server's answer, with any status, or why no request was sent or answered. */
export type CloudResponse =
  | { ok: true; status: number; headers: [string, string][]; body: Uint8Array }
  | { ok: false; error: CloudRequestError };

/** The workflow socket of a cloud document, opened by the main process (D25). */
/** A document of the signed-in cloud server that opens in the cloud window (D26, D27). */
export interface CloudDocumentRef {
  type: "workflow" | "timeline" | "jsscript" | "script" | "storyboard" | "sketch" | "application";
  id: string;
}

/** The server and account the cloud window was opened for. */
export interface CloudWindowOrigin {
  server: string;
  account: string;
}

export type CloudWindowOpenResult = { ok: true } | { ok: false; error: "SIGNED_OUT" | "STARTING" };

/** A `cloudLocal.*` call of the cloud window, answered by the local server. */
export interface CloudLocalCall {
  procedure: string;
  input: Record<string, unknown>;
}

export type CloudLocalResult =
  | { ok: true; data: unknown }
  | { ok: false; error: "REFUSED" | "UNAVAILABLE" | "FAILED"; message?: string };

export type CloudSocketOpenResult = { ok: true; id: number } | { ok: false; error: "SIGNED_OUT" | "OFFLINE" | "BUSY" };

export interface CloudSocketSendInput {
  id: number;
  data: Uint8Array | string;
}

export interface CloudSocketCloseInput {
  id: number;
}

/** A frame or a change of a cloud socket. `close` ends it. */
export type CloudSocketEvent =
  | { id: number; kind: "open" }
  | { id: number; kind: "message"; data: Uint8Array | string }
  | { id: number; kind: "close"; code: number; reason: string };

/** A call of the local server's `cloudTransfer` router, without account or token. */
export interface CloudTransferInput {
  procedure: string;
  input: Record<string, unknown>;
}

export type TransferStatus = "ok" | "signedOut" | "offline" | "refused" | "localUnavailable" | "cancelled";

export interface TransferResult {
  status: TransferStatus;
  /** The API code when the call did not succeed. */
  reason: string;
  /** The procedure's result when `status` is `ok`. */
  data: unknown;
}

/** Whether VST3 instruments can play, and why not when they cannot. */
export interface VstHostStatus {
  available: boolean;
  /** The helper executable, when one was found. */
  path?: string;
  /** Why the host is unavailable, for the device view. */
  reason?: string;
}

/** One plug-in type the host's scan found. */
export interface VstPluginInfo {
  uid: string;
  name: string;
  vendor: string;
  version: string;
  path: string;
  format?: "vst3" | "au";
  isInstrument: boolean;
}

/** The plug-in a request loads: a path from the scan and the type inside it. */
export interface VstPluginTarget {
  path: string;
  uid: string;
}

export interface VstNoteEvent {
  pitch: number;
  velocity: number;
  startFrame: number;
  gateOffFrame: number;
}

export interface VstRenderRequest {
  plugin: VstPluginTarget;
  /** Base64 plug-in state, or null for the plug-in's default. */
  state: string | null;
  sampleRate: number;
  frames: number;
  events: VstNoteEvent[];
}

export interface VstRenderResult {
  frames: number;
  /** Planar stereo: `frames` left samples, then `frames` right samples. */
  pcm: Float32Array;
}

export interface VstOpenEditorRequest {
  /** The editor's own instance, one per timeline track. */
  instance: string;
  plugin: VstPluginTarget;
  state: string | null;
  title: string;
}

export interface VstPluginPresetInfo {
  index: number;
  name: string;
}

export interface VstListPresetsRequest {
  instance: string;
  plugin: VstPluginTarget;
  state: string | null;
}

export interface VstListPresetsResult {
  currentPresetIndex: number;
  presets: VstPluginPresetInfo[];
}

export interface VstSelectPresetRequest {
  instance: string;
  plugin: VstPluginTarget;
  state: string | null;
  presetIndex?: number;
  presetName?: string;
}

export interface VstSelectPresetResult {
  preset: VstPluginPresetInfo;
  state: string | null;
}

export interface VstPluginParameterInfo {
  id: string;
  index: number;
  name: string;
  label?: string;
  value: number;
  displayValue: string;
  defaultValue?: number;
  minValue?: number;
  maxValue?: number;
  numSteps?: number;
  isDiscrete?: boolean;
  isBoolean?: boolean;
  isAutomatable?: boolean;
}

export interface VstPluginParameterChange {
  id?: string;
  index?: number;
  value?: number;
  displayValue?: string;
}

export interface VstGetParametersRequest {
  instance: string;
  plugin: VstPluginTarget;
  state: string | null;
}

export interface VstGetParametersResult {
  parameters: VstPluginParameterInfo[];
}

export interface VstSetParametersRequest {
  instance: string;
  plugin: VstPluginTarget;
  state: string | null;
  changes: VstPluginParameterChange[];
}

export interface VstSetParametersResult {
  parameters: VstPluginParameterInfo[];
  state: string | null;
}

/** The plug-in window changed the sound, or the user closed it. */
export interface VstHostEvent {
  event: "state" | "editorClosed" | "exited";
  instance?: string;
  state?: string;
}

/** A native notification the renderer asks the main process to show. */
export interface SystemNotificationRequest {
  /** Defaults to "NodeTool". */
  title?: string;
  body: string;
  /** A later notification with the same tag replaces this one. */
  tag?: string;
  /** Show it without the platform's notification sound. */
  silent?: boolean;
}

/** Result of handing the bundled `.mcpb` to the OS for Claude Desktop. */
export interface McpBundleInstallResult {
  /** The bundle existed and was either opened or revealed. */
  ok: boolean;
  /** Opened with the default handler (Claude Desktop install dialog). */
  opened: boolean;
  /** Revealed in the file manager as a drag-and-drop fallback. */
  revealed: boolean;
  /** Absolute path to the bundle. */
  path: string;
  /** Present when the bundle was missing or had no default handler. */
  error?: string;
}

export interface InstallToLocationData {
  location: string;
  packages: PythonPackages;
  installLlamaCpp?: boolean;
}

export interface FileExplorerPathRequest {
  path: string;
}

// Dialog types for native file/folder selection
export interface DialogFileFilter {
  name: string;
  extensions: string[];
}

export interface DialogOpenFileRequest {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
  multiSelections?: boolean;
}

export interface DialogOpenFolderRequest {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
}

export interface DialogOpenResult {
  canceled: boolean;
  filePaths: string[];
}

// Clipboard content info for smart paste decisions
export interface ClipboardContentInfo {
  formats: string[];
  hasImage: boolean;
  hasFiles: boolean;
  hasHtml: boolean;
  hasRtf: boolean;
  hasText: boolean;
  platform: "darwin" | "win32" | "linux";
}

// Request/Response types for each IPC channel
export interface IpcRequest {
  [IpcChannels.GET_SERVER_STATE]: void;
  [IpcChannels.OPEN_LOG_FILE]: void;
  [IpcChannels.SHOW_ITEM_IN_FOLDER]: string; // full path
  [IpcChannels.FILE_EXPLORER_OPEN_PATH]: FileExplorerPathRequest;
  [IpcChannels.FILE_EXPLORER_OPEN_DIRECTORY]: ModelDirectory;
  [IpcChannels.INSTALL_TO_LOCATION]: InstallToLocationData;
  [IpcChannels.SELECT_CUSTOM_LOCATION]: void;
  [IpcChannels.START_SERVER]: void;
  [IpcChannels.RESTART_SERVER]: void;
  [IpcChannels.UPDATE_GET_STATE]: void;
  [IpcChannels.UPDATE_CHECK]: void;
  [IpcChannels.INSTALL_UPDATE]: void;
  [IpcChannels.WINDOW_CLOSE]: void;
  [IpcChannels.WINDOW_MINIMIZE]: void;
  [IpcChannels.WINDOW_MAXIMIZE]: void;
  [IpcChannels.MENU_SET_SNAP_TO_GRID]: boolean;
  [IpcChannels.MENU_SET_CLOUD_TRANSFER]: boolean;
  [IpcChannels.CLIPBOARD_WRITE_TEXT]: { text: string; type?: ClipboardType };
  [IpcChannels.CLIPBOARD_READ_TEXT]: ClipboardType | undefined;
  [IpcChannels.CLIPBOARD_WRITE_IMAGE]: {
    dataUrl: string;
    type?: ClipboardType;
  };
  [IpcChannels.CLIPBOARD_READ_IMAGE]: ClipboardType | undefined;
  [IpcChannels.CLIPBOARD_READ_HTML]: ClipboardType | undefined;
  [IpcChannels.CLIPBOARD_WRITE_HTML]: { markup: string; type?: ClipboardType };
  [IpcChannels.CLIPBOARD_READ_RTF]: ClipboardType | undefined;
  [IpcChannels.CLIPBOARD_WRITE_RTF]: { text: string; type?: ClipboardType };
  [IpcChannels.CLIPBOARD_READ_BOOKMARK]: void;
  [IpcChannels.CLIPBOARD_WRITE_BOOKMARK]: {
    title: string;
    url: string;
    type?: ClipboardType;
  };
  [IpcChannels.CLIPBOARD_READ_FIND_TEXT]: void;
  [IpcChannels.CLIPBOARD_WRITE_FIND_TEXT]: string;
  [IpcChannels.CLIPBOARD_CLEAR]: ClipboardType | undefined;
  [IpcChannels.CLIPBOARD_AVAILABLE_FORMATS]: ClipboardType | undefined;
  [IpcChannels.ON_CREATE_WORKFLOW]: Workflow;
  [IpcChannels.ON_UPDATE_WORKFLOW]: Workflow;
  [IpcChannels.ON_DELETE_WORKFLOW]: Workflow;
  // Package manager
  [IpcChannels.PACKAGE_LIST_AVAILABLE]: void;
  [IpcChannels.PACKAGE_LIST_INSTALLED]: void;
  [IpcChannels.PACKAGE_INSTALL]: PackageInstallRequest;
  [IpcChannels.PACKAGE_UNINSTALL]: PackageUninstallRequest;
  [IpcChannels.PACKAGE_UPDATE]: string; // repo_id
  [IpcChannels.PACKAGE_OPEN_EXTERNAL]: string; // url
  [IpcChannels.PACKAGE_SEARCH_NODES]: string; // query
  [IpcChannels.PACKAGE_VERSION_CHECK]: void;
  [IpcChannels.PACKAGE_STALE_LIST]: void;
  [IpcChannels.NODE_PACK_LIST_INSTALLED]: void;
  [IpcChannels.NODE_PACK_INSTALL]: { spec: string };
  [IpcChannels.NODE_PACK_UNINSTALL]: { name: string };
  [IpcChannels.NODE_PACK_TRUST]: { name: string };
  [IpcChannels.NODE_PACK_GET_INSTALL_DIR]: void;
  [IpcChannels.BUILTIN_PACK_LIST]: void;
  [IpcChannels.BUILTIN_PACK_SET_ENABLED]: { id: string; enabled: boolean };
  [IpcChannels.RUNTIME_PACKAGE_STATUSES]: void;
  [IpcChannels.RUNTIME_PACKAGE_INSTALL]: { packageId: string; installLocation?: string };
  [IpcChannels.RUNTIME_PACKAGE_UNINSTALL]: { packageId: string };
  [IpcChannels.RUNTIME_PACKAGE_UPDATE]: { packageId: string };
  [IpcChannels.RUNTIME_GET_INSTALL_LOCATION]: void;
  [IpcChannels.RUNTIME_SELECT_INSTALL_LOCATION]: void;
  // Log viewer
  [IpcChannels.GET_LOGS]: void;
  [IpcChannels.CLEAR_LOGS]: void;
  // Shell module
  [IpcChannels.SHELL_SHOW_ITEM_IN_FOLDER]: string; // fullPath
  [IpcChannels.SHELL_OPEN_PATH]: string; // path
  [IpcChannels.SHELL_OPEN_EXTERNAL]: {
    url: string;
    options?: {
      activate?: boolean;
      workingDirectory?: string;
      logUsage?: boolean;
    };
  };
  [IpcChannels.SHELL_BEEP]: void;
  // Settings
  [IpcChannels.SETTINGS_GET_CLOSE_BEHAVIOR]: void;
  [IpcChannels.SETTINGS_SET_CLOSE_BEHAVIOR]: WindowCloseAction;
  [IpcChannels.SETTINGS_GET_AUTO_UPDATES]: void;
  [IpcChannels.SETTINGS_SET_AUTO_UPDATES]: boolean;
  [IpcChannels.SETTINGS_GET_UPDATE_CHANNEL]: void;
  [IpcChannels.SETTINGS_SET_UPDATE_CHANNEL]: UpdateChannel;
  [IpcChannels.SHOW_SETTINGS]: void;
  // Vaults
  [IpcChannels.VAULT_LIST]: void;
  [IpcChannels.VAULT_CREATE]: string; // vault name
  [IpcChannels.VAULT_RENAME]: { id: string; name: string };
  [IpcChannels.VAULT_DELETE]: string; // vault id
  [IpcChannels.VAULT_SWITCH]: string; // vault id
  // System directory
  [IpcChannels.FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY]: SystemDirectory;
  // System info
  [IpcChannels.GET_SYSTEM_INFO]: void;
  // Dialog
  [IpcChannels.DIALOG_OPEN_FILE]: DialogOpenFileRequest;
  [IpcChannels.DIALOG_OPEN_FOLDER]: DialogOpenFolderRequest;
  [IpcChannels.CLIPBOARD_READ_FILE_PATHS]: void;
  [IpcChannels.CLIPBOARD_READ_BUFFER]: string; // format name
  [IpcChannels.CLIPBOARD_GET_CONTENT_INFO]: void;
  [IpcChannels.FILE_READ_AS_DATA_URL]: string; // filePath
  [IpcChannels.FILE_READ_BUFFER]: string; // filePath
  [IpcChannels.FRONTEND_LOG]: FrontendLogRequest;
  [IpcChannels.MCP_INSTALL_BUNDLE]: void;
  [IpcChannels.VST_STATUS]: void;
  [IpcChannels.VST_SCAN]: { rescan?: boolean; includeEffects?: boolean } | undefined;
  [IpcChannels.VST_RENDER]: VstRenderRequest;
  [IpcChannels.VST_OPEN_EDITOR]: VstOpenEditorRequest;
  [IpcChannels.VST_CLOSE_EDITOR]: string;
  [IpcChannels.VST_LIST_PRESETS]: VstListPresetsRequest;
  [IpcChannels.VST_SELECT_PRESET]: VstSelectPresetRequest;
  [IpcChannels.VST_GET_PARAMETERS]: VstGetParametersRequest;
  [IpcChannels.VST_SET_PARAMETERS]: VstSetParametersRequest;
  [IpcChannels.CLOUD_ACCOUNT_STATE]: void;
  [IpcChannels.CLOUD_ACCOUNT_SIGN_IN]: void;
  [IpcChannels.CLOUD_ACCOUNT_CANCEL_SIGN_IN]: void;
  [IpcChannels.CLOUD_ACCOUNT_SIGN_OUT]: void;
  [IpcChannels.CLOUD_REQUEST]: CloudRequestInput;
  [IpcChannels.CLOUD_TRANSFER]: CloudTransferInput;
  [IpcChannels.CLOUD_SOCKET_OPEN]: void;
  [IpcChannels.CLOUD_SOCKET_SEND]: CloudSocketSendInput;
  [IpcChannels.CLOUD_SOCKET_CLOSE]: CloudSocketCloseInput;
  [IpcChannels.CLOUD_WINDOW_OPEN]: CloudDocumentRef;
  [IpcChannels.CLOUD_WINDOW_READY]: void;
  [IpcChannels.CLOUD_WINDOW_FLUSHED]: { requestId: number; success: boolean };
  [IpcChannels.CLOUD_LOCAL_CALL]: CloudLocalCall;
  [IpcChannels.SYSTEM_NOTIFICATION_SHOW]: SystemNotificationRequest;
}

export type WindowCloseAction = "ask" | "quit" | "background";
export type UpdateChannel = "latest" | "nightly";

export interface IpcResponse {
  [IpcChannels.GET_SERVER_STATE]: ServerState;
  [IpcChannels.OPEN_LOG_FILE]: void;
  [IpcChannels.SHOW_ITEM_IN_FOLDER]: void;
  [IpcChannels.FILE_EXPLORER_OPEN_PATH]: FileExplorerResult;
  [IpcChannels.FILE_EXPLORER_OPEN_DIRECTORY]: FileExplorerResult;
  [IpcChannels.INSTALL_TO_LOCATION]: void;
  [IpcChannels.SELECT_CUSTOM_LOCATION]: string | null;
  [IpcChannels.START_SERVER]: void;
  [IpcChannels.RESTART_SERVER]: void;
  [IpcChannels.UPDATE_GET_STATE]: AppUpdateIpcResult<AppUpdateState>;
  [IpcChannels.UPDATE_CHECK]: AppUpdateIpcResult<AppUpdateState>;
  [IpcChannels.INSTALL_UPDATE]: AppUpdateIpcResult<void>;
  [IpcChannels.WINDOW_CLOSE]: void;
  [IpcChannels.WINDOW_MINIMIZE]: void;
  [IpcChannels.WINDOW_MAXIMIZE]: void;
  [IpcChannels.MENU_SET_SNAP_TO_GRID]: void;
  [IpcChannels.MENU_SET_CLOUD_TRANSFER]: void;
  [IpcChannels.CLIPBOARD_WRITE_TEXT]: void;
  [IpcChannels.CLIPBOARD_READ_TEXT]: string;
  [IpcChannels.CLIPBOARD_WRITE_IMAGE]: void;
  [IpcChannels.CLIPBOARD_READ_IMAGE]: string; // data URL
  [IpcChannels.CLIPBOARD_READ_HTML]: string;
  [IpcChannels.CLIPBOARD_WRITE_HTML]: void;
  [IpcChannels.CLIPBOARD_READ_RTF]: string;
  [IpcChannels.CLIPBOARD_WRITE_RTF]: void;
  [IpcChannels.CLIPBOARD_READ_BOOKMARK]: { title: string; url: string };
  [IpcChannels.CLIPBOARD_WRITE_BOOKMARK]: void;
  [IpcChannels.CLIPBOARD_READ_FIND_TEXT]: string;
  [IpcChannels.CLIPBOARD_WRITE_FIND_TEXT]: void;
  [IpcChannels.CLIPBOARD_CLEAR]: void;
  [IpcChannels.CLIPBOARD_AVAILABLE_FORMATS]: string[];
  [IpcChannels.ON_CREATE_WORKFLOW]: void;
  [IpcChannels.ON_UPDATE_WORKFLOW]: void;
  [IpcChannels.ON_DELETE_WORKFLOW]: void;
  // Package manager
  [IpcChannels.PACKAGE_LIST_AVAILABLE]: PackageListResponse;
  [IpcChannels.PACKAGE_LIST_INSTALLED]: InstalledPackageListResponse;
  [IpcChannels.PACKAGE_INSTALL]: PackageResponse;
  [IpcChannels.PACKAGE_UNINSTALL]: PackageResponse;
  [IpcChannels.PACKAGE_UPDATE]: PackageResponse;
  [IpcChannels.PACKAGE_OPEN_EXTERNAL]: void;
  [IpcChannels.PACKAGE_SEARCH_NODES]: PackageNode[];
  [IpcChannels.PACKAGE_VERSION_CHECK]: PackageVersionCheckResult[];
  [IpcChannels.PACKAGE_STALE_LIST]: PackageModel[];
  [IpcChannels.NODE_PACK_LIST_INSTALLED]: NodePackInfo[];
  [IpcChannels.NODE_PACK_INSTALL]: NodePackActionResult;
  [IpcChannels.NODE_PACK_UNINSTALL]: NodePackActionResult;
  [IpcChannels.NODE_PACK_TRUST]: NodePackActionResult;
  [IpcChannels.NODE_PACK_GET_INSTALL_DIR]: string;
  [IpcChannels.BUILTIN_PACK_LIST]: BuiltinPackStatus[];
  [IpcChannels.BUILTIN_PACK_SET_ENABLED]: BuiltinPackStatus[];
  [IpcChannels.RUNTIME_PACKAGE_STATUSES]: RuntimePackageStatus[];
  [IpcChannels.RUNTIME_PACKAGE_INSTALL]: { success: boolean; message: string };
  [IpcChannels.RUNTIME_PACKAGE_UNINSTALL]: { success: boolean; message: string };
  [IpcChannels.RUNTIME_PACKAGE_UPDATE]: { success: boolean; message: string };
  [IpcChannels.RUNTIME_GET_INSTALL_LOCATION]: string;
  [IpcChannels.RUNTIME_SELECT_INSTALL_LOCATION]: string | null;
  // Log viewer
  [IpcChannels.GET_LOGS]: string[];
  [IpcChannels.CLEAR_LOGS]: void;
  // Shell module
  [IpcChannels.SHELL_SHOW_ITEM_IN_FOLDER]: void;
  [IpcChannels.SHELL_OPEN_PATH]: string; // error message or empty string
  [IpcChannels.SHELL_OPEN_EXTERNAL]: void;
  [IpcChannels.SHELL_BEEP]: void;
  // Settings
  [IpcChannels.SETTINGS_GET_CLOSE_BEHAVIOR]: WindowCloseAction;
  [IpcChannels.SETTINGS_SET_CLOSE_BEHAVIOR]: void;
  [IpcChannels.SETTINGS_GET_AUTO_UPDATES]: boolean;
  [IpcChannels.SETTINGS_SET_AUTO_UPDATES]: void;
  [IpcChannels.SETTINGS_GET_UPDATE_CHANNEL]: UpdateChannel;
  [IpcChannels.SETTINGS_SET_UPDATE_CHANNEL]: UpdateChannel;
  [IpcChannels.SHOW_SETTINGS]: void;
  // Vaults
  [IpcChannels.VAULT_LIST]: VaultListResult;
  [IpcChannels.VAULT_CREATE]: VaultListResult;
  [IpcChannels.VAULT_RENAME]: VaultListResult;
  [IpcChannels.VAULT_DELETE]: VaultListResult;
  [IpcChannels.VAULT_SWITCH]: VaultListResult;
  // System directory
  [IpcChannels.FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY]: FileExplorerResult;
  // System info
  [IpcChannels.GET_SYSTEM_INFO]: SystemInfo;
  // Dialog
  [IpcChannels.DIALOG_OPEN_FILE]: DialogOpenResult;
  [IpcChannels.DIALOG_OPEN_FOLDER]: DialogOpenResult;
  [IpcChannels.CLIPBOARD_READ_FILE_PATHS]: string[];
  [IpcChannels.CLIPBOARD_READ_BUFFER]: string | null; // base64 encoded buffer
  [IpcChannels.CLIPBOARD_GET_CONTENT_INFO]: ClipboardContentInfo;
  [IpcChannels.FILE_READ_AS_DATA_URL]: string | null;
  [IpcChannels.FILE_READ_BUFFER]: { buffer: Buffer; mimeType: string } | null;
  [IpcChannels.FRONTEND_LOG]: void;
  [IpcChannels.MCP_INSTALL_BUNDLE]: McpBundleInstallResult;
  [IpcChannels.VST_STATUS]: VstHostStatus;
  [IpcChannels.VST_SCAN]: VstPluginInfo[];
  [IpcChannels.VST_RENDER]: VstRenderResult;
  [IpcChannels.VST_OPEN_EDITOR]: void;
  [IpcChannels.VST_CLOSE_EDITOR]: void;
  [IpcChannels.VST_LIST_PRESETS]: VstListPresetsResult;
  [IpcChannels.VST_SELECT_PRESET]: VstSelectPresetResult;
  [IpcChannels.VST_GET_PARAMETERS]: VstGetParametersResult;
  [IpcChannels.VST_SET_PARAMETERS]: VstSetParametersResult;
  [IpcChannels.CLOUD_ACCOUNT_STATE]: CloudAccountState;
  [IpcChannels.CLOUD_ACCOUNT_SIGN_IN]: void;
  [IpcChannels.CLOUD_ACCOUNT_CANCEL_SIGN_IN]: void;
  [IpcChannels.CLOUD_ACCOUNT_SIGN_OUT]: void;
  [IpcChannels.CLOUD_REQUEST]: CloudResponse;
  [IpcChannels.CLOUD_TRANSFER]: TransferResult;
  [IpcChannels.CLOUD_SOCKET_OPEN]: CloudSocketOpenResult;
  [IpcChannels.CLOUD_SOCKET_SEND]: boolean;
  [IpcChannels.CLOUD_SOCKET_CLOSE]: void;
  [IpcChannels.CLOUD_WINDOW_OPEN]: CloudWindowOpenResult;
  [IpcChannels.CLOUD_WINDOW_READY]: CloudDocumentRef[];
  [IpcChannels.CLOUD_WINDOW_FLUSHED]: void;
  [IpcChannels.CLOUD_LOCAL_CALL]: CloudLocalResult;
  [IpcChannels.SYSTEM_NOTIFICATION_SHOW]: boolean;
}

// Event types for each IPC channel
export interface IpcEvents {
  [IpcChannels.BOOT_MESSAGE]: string;
  [IpcChannels.SERVER_LOG]: string;
  [IpcChannels.SERVER_STARTED]: void;
  [IpcChannels.SERVER_ERROR]: { message: string };
  [IpcChannels.UPDATE_PROGRESS]: UpdateProgressData;
  [IpcChannels.UPDATE_AVAILABLE]: UpdateInfo;
  [IpcChannels.UPDATE_STATE_CHANGED]: AppUpdateState;
  [IpcChannels.INSTALL_LOCATION_PROMPT]: InstallLocationData;
  [IpcChannels.MENU_EVENT]: MenuEventData;
  [IpcChannels.PACKAGE_UPDATES_AVAILABLE]: PackageUpdateInfo[];
  [IpcChannels.VST_EVENT]: VstHostEvent;
  [IpcChannels.CLOUD_ACCOUNT_EVENT]: CloudAccountState;
  [IpcChannels.CLOUD_SOCKET_EVENT]: CloudSocketEvent;
  [IpcChannels.CLOUD_WINDOW_DOCUMENT]: CloudDocumentRef;
  [IpcChannels.CLOUD_WINDOW_CLOSING]: number;
}

export type PythonPackages = string[];

export interface UpdateProgressData {
  componentName: string;
  progress: number;
  action: string;
  eta?: string;
}

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "up-to-date"
  | "error"
  | "unsupported";

export type AppUpdateErrorCode =
  | "missing-config"
  | "network"
  | "signature"
  | "download"
  | "install"
  | "ipc"
  | "unknown";

export interface AppUpdateState {
  status: AppUpdateStatus;
  /** Monotonically increasing revision (starts at 1, increments on every broadcast). */
  revision: number;
  /** Monotonically increasing manual request counter so dismissed banners resurface. */
  requestId?: number;
  currentVersion: string;
  channel: UpdateChannel;
  version?: string;
  releaseUrl?: string;
  /** True only when a download is actively expected/starting for an available update. */
  downloading?: boolean;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  errorCode?: AppUpdateErrorCode;
  /** Diagnostic message for logs only; renderer maps errorCode to user copy. */
  error?: string;
  manualCheck?: boolean;
  downloadFailed?: boolean;
}

export type AppUpdateIpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: AppUpdateErrorCode };

export interface UpdateInfo {
  version: string;
  releaseUrl: string;
  downloaded?: boolean;
}

export interface InstallLocationData {
  defaultPath: string;
  downloadSize?: string;
  installedSize?: string;
  packages?: string[];
}

// Package-related types
export interface PackageInfo {
  name: string;
  description: string;
  repo_id: string;
  namespaces?: string[];
  version?: string;
}

export interface PackageModel {
  name: string;
  description: string;
  version: string;
  authors: string[];
  repo_id: string;
  nodes?: PackageNode[];
  examples?: unknown[];
  assets?: unknown[];
  source_folder?: string;
  // Upgrade availability info
  latestVersion?: string;
  hasUpdate?: boolean;
}

export interface PackageListResponse {
  packages: PackageInfo[];
  count: number;
}

export interface PackageUpdateInfo {
  name: string;
  repo_id: string;
  installedVersion: string;
  latestVersion: string;
}

export interface PackageVersionCheckResult {
  packageName: string;
  currentVersion?: string;
  expectedVersion: string | null;
}

export interface InstalledPackageListResponse {
  packages: PackageModel[];
  count: number;
}

export interface PackageResponse {
  success: boolean;
  message: string;
}

export interface PackageInstallRequest {
  repo_id: string;
}

export interface PackageUninstallRequest {
  repo_id: string;
}

/** A third-party node pack discovered in the Electron-managed install dir. */
export interface NodePackInfo {
  name: string;
  version?: string;
  /** Install mode and activation state, when the pack is in the install ledger. */
  installation?: NodePackInstallStatus;
}

/** A first-party node pack shipped with NodeTool, plus its enabled state. */
export interface BuiltinPackStatus {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Required packs (core nodes) cannot be disabled. */
  required: boolean;
}

export type RuntimePackageId =
  | "python"
  | "nodejs"
  | "yt-dlp"
  | "rust"
  | "sd-cpp"
  | "acestep"
  | "blender"
  | "chrome"
  | "wan2gp"
  | "transformers-js"
  | "node-llama-cpp"
  | "whisper-cpp"
  | "playwright"
  | "pdf-js"
  | "office-documents"
  | "tesseract-ocr"
  | "fabric"
  | "tokenizer"
  | "imaging"
  | "typescript"
  | "tracing"
  | "rapier"
  | "esbuild"
  | "media-codecs"
  | "webgpu";

export interface RuntimePackageStatus {
  /** Included in the backend bundle, with no install lifecycle. */
  bundled?: boolean;
  id: RuntimePackageId;
  name: string;
  description: string;
  installed: boolean;
  installing: boolean;
  /** Version on disk, for a package installed at a pin (npm packages). */
  installedVersion?: string;
  /** The version this build pins. */
  latestVersion?: string;
  /** The installed version differs from the pin. */
  updateAvailable?: boolean;
}

declare module "*.png" {
  const value: string;
  export default value;
}
