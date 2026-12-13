import {
  ipcMain,
  BrowserWindow,
  clipboard,
  shell,
  dialog,
  app,
} from "electron";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  getServerState,
  openLogFile,
  showItemInFolder,
  initializeBackendServer,
  restartServer,
} from "./server";
import { assertSafeOpenablePath, assertSafeReadablePath } from "./utils";
import { logMessage } from "./logger";
import {
  IpcChannels,
  IpcResponse,
  RuntimePackageId,
  WindowCloseAction,
} from "./types.d";
import {
  readSettingsAsync,
  updateSetting,
  getUpdateChannel,
  normalizeUpdateChannel,
  setUpdateChannel,
} from "./settings";
import { openSettingsInMainWindow } from "./window";
import { isTrustedAppOrigin } from "./windowSecurity";
import {
  createVault,
  renameVault,
  deleteVault,
  getVaultList,
} from "./vaults";
import { applyVaultSwitch } from "./vaultSwitch";
import { setMenuCloudTransfer, setMenuSnapToGrid } from "./menu";
import { installMcpBundle } from "./mcpBundle";
import { getVstHost, setVstEventWindowFilter } from "./vstHost";
import { getCloudAccount, getCloudSockets } from "./cloudAccount";
import { isCloudWindowId } from "./cloudWindow";
import { cloudWindowLocalCall, getCloudWindow } from "./cloudWindowHost";
import { showSystemNotification } from "./systemNotifications";
import { IpcRequest } from "./types.d";
import { getMainWindow } from "./state";
import {
  registerWorkflowShortcut,
  setupWorkflowShortcuts,
  unregisterWorkflowShortcut,
} from "./shortcuts";
import { emitServerStateChanged } from "./tray";
import {
  fetchAvailablePackages,
  listInstalledPackages,
  installPackage,
  uninstallPackage,
  updatePackage,
  validateRepoId,
  searchNodes,
  checkExpectedPackageVersions,
  getStalePacks,
  getRuntimePackageStatuses,
  installRuntimePackage,
  RUNTIME_PACKAGE_IDS,
} from "./packageManager";
import { getCondaEnvPath } from "./config";
import {
  installNodePack,
  trustNodePack,
  uninstallNodePack,
  listInstalledNodePacks,
  getNodePackInstallRoot,
} from "./nodePackManager";
import { listBuiltinPacks, setBuiltinPackEnabled } from "./builtinPacks";
import {
  openModelDirectory,
  openPathInExplorer,
  openSystemDirectory,
} from "./fileExplorer";
import { isBoolean, isNonEmptyString } from "./typePredicates";

const nodePackInstallRequestSchema = z.object({ spec: z.string() }).strict();
// A cloud request names no credential and no host: the path is checked
// against the list of routes in cloudRequests.ts, and the helper adds the
// account's token.
const cloudRequestSchema = z
  .object({
    method: z.enum(["GET", "HEAD", "POST"]),
    path: z.string().max(8192),
    headers: z.record(z.string(), z.string()),
    body: z.union([z.string(), z.instanceof(Uint8Array)]).optional(),
  })
  .strict();
const cloudTransferSchema = z
  .object({
    procedure: z.string().max(200),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();
const cloudSocketSendSchema = z
  .object({
    id: z.number().int().positive(),
    data: z.union([z.string(), z.instanceof(Uint8Array)]),
  })
  .strict();
const cloudSocketCloseSchema = z.object({ id: z.number().int().positive() }).strict();
// A cloud document id is one path segment of a tRPC input, never a URL.
export const cloudDocumentRefSchema = z
  .object({
    type: z.enum(["workflow", "timeline", "jsscript", "script", "storyboard", "sketch", "application"]),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  })
  .strict();
const cloudWindowFlushedSchema = z
  .object({ requestId: z.number().int().positive(), success: z.boolean() })
  .strict();
// The cloud window's local store: main names the server key and account.
const cloudLocalCallSchema = z
  .object({
    procedure: z.string().max(64),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();
// The windows whose sockets close when they are destroyed.
const watchedSocketOwners = new Set<number>();
const nodePackUninstallRequestSchema = z.object({ name: z.string() }).strict();
const nodePackTrustRequestSchema = z.object({ name: z.string() }).strict();

function isRuntimePackageId(id: string): id is RuntimePackageId {
  return RUNTIME_PACKAGE_IDS.includes(id as RuntimePackageId);
}

const MIME_TYPE_MAP: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  avi: "video/x-msvideo",
  mov: "video/quicktime",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
  webm: "video/webm",
  mkv: "video/x-matroska",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  html: "text/html",
};

/**
 * This module handles Inter-Process Communication (IPC) between the Electron main process
 * and renderer processes. It provides type-safe wrappers for IPC handlers and initializes
 * all IPC channels used by the application.
 *
 * Key features:
 * - Type-safe IPC handler creation using TypeScript generics
 * - Centralized initialization of all IPC channels
 * - Handlers for:
 *   - Clipboard operations (read/write)
 *   - Server state management
 *   - Application control (run, update)
 *   - Window controls (close, minimize, maximize)
 *   - File operations (save)
 *
 * The IPC system ensures secure and typed communication between the isolated renderer
 * process and the privileged main process, following Electron's security best practices.
 */

type IpcMainHandler<T extends keyof IpcRequest & keyof IpcResponse> = (
  event: Electron.IpcMainInvokeEvent,
  data: IpcRequest[T],
) => Promise<IpcResponse[T]>;

/** The runtime install folder the user last picked in the folder dialog. */
let selectedRuntimeInstallLocation: string | null = null;

// Channels that should have their payloads redacted for security
const SENSITIVE_CHANNELS = ["clipboard:write-text", "clipboard:read-text"];
// High-frequency channels that only log on error to reduce noise
const QUIET_CHANNELS = [
  "settings-get-close-behavior",
  "frontend-log",
  // Renders and plug-in editor/preset/parameter IPC carry plug-in state blobs.
  "vst-render",
  "vst-open-editor",
  "vst-list-presets",
  "vst-select-preset",
  "vst-get-parameters",
  "vst-set-parameters",
  // Cloud documents send one per query and save. Their bodies are document
  // content, so they are never logged.
  "cloud-request",
  "cloud-transfer",
  // One per frame of a cloud document's run.
  "cloud-socket-send",
];
/**
 * Defense-in-depth check for URLs passed to `shell.openExternal` / browser.
 * The preload already filters schemes, but a compromised renderer could
 * invoke the IPC channel directly. Only `http:`, `https:`, and `mailto:`
 * are considered safe to hand to the OS.
 */
const SAFE_EXTERNAL_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
]);

/**
 * Converts a clipboard `file://` URL to a local path. `URL.pathname` keeps a
 * leading slash before a Windows drive letter (`/C:/x`) and drops UNC hosts;
 * `fileURLToPath` applies the platform's rules.
 */
export function fileUrlToLocalPath(uri: string): string | null {
  try {
    return fileURLToPath(uri.trim());
  } catch {
    return null;
  }
}

/** Applies changed auto-update settings to the running updater. */
async function applyUpdateSettings(): Promise<void> {
  const { setupAutoUpdater } = await import("./updater");
  await setupAutoUpdater();
}

function isSafeExternalUrl(urlValue: unknown): boolean {
  if (!isNonEmptyString(urlValue)) {
    return false;
  }
  try {
    const parsed = new URL(urlValue);
    return SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Type-safe wrapper for IPC main handlers with logging
 */
export function createIpcMainHandler<T extends keyof IpcRequest>(
  channel: T,
  handler: IpcMainHandler<T>,
): void {
  try {
    // Ensure idempotent registration to avoid "Attempted to register a second handler" errors
    ipcMain.removeHandler(channel);
  } catch (error) {
    // Best-effort cleanup; continue with handler registration
    logMessage(
      `Warning removing existing IPC handler for ${String(channel)}: ${String(
        error,
      )}`,
      "warn",
    );
  }

  const wrappedHandler: IpcMainHandler<T> = async (event, data) => {
    const startTime = Date.now();
    const channelStr = String(channel);
    const isSensitive = SENSITIVE_CHANNELS.includes(channelStr);
    const isQuiet = QUIET_CHANNELS.includes(channelStr);

    // Log incoming request (skip quiet channels)
    if (!isQuiet) {
      if (isSensitive) {
        logMessage(`IPC → ${channelStr} (payload redacted)`);
      } else {
        const payloadStr =
          data !== undefined ? JSON.stringify(data) : "undefined";
        const truncatedPayload =
          payloadStr.length > 200
            ? payloadStr.substring(0, 200) + "..."
            : payloadStr;
        logMessage(`IPC → ${channelStr}: ${truncatedPayload}`);
      }
    }

    try {
      const result = await handler(event, data);
      if (!isQuiet) {
        const duration = Date.now() - startTime;
        logMessage(`IPC ← ${channelStr} OK (${duration}ms)`);
      }
      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      logMessage(
        `IPC ← ${channelStr} ERROR (${duration}ms): ${String(error)}`,
        "error",
      );
      throw error;
    }
  };

  ipcMain.handle(channel, wrappedHandler);
}

/**
 * Initialize all IPC handlers for the main process
 */
export function initializeIpcHandlers(): void {
  logMessage("Initializing IPC handlers", "info");

  // Clipboard handlers
  createIpcMainHandler(
    IpcChannels.CLIPBOARD_WRITE_TEXT,
    async (_event, data) => {
      clipboard.writeText(data.text, data.type);
    },
  );

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_READ_TEXT,
    async (_event, type) => {
      return clipboard.readText(type);
    },
  );

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_WRITE_IMAGE,
    async (_event, data) => {
      const { nativeImage } = await import("electron");
      const image = nativeImage.createFromDataURL(data.dataUrl);
      clipboard.writeImage(image, data.type);
    },
  );

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_READ_IMAGE,
    async (_event, type) => {
      const image = clipboard.readImage(type);
      return image.toDataURL();
    },
  );

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_READ_HTML,
    async (_event, type) => {
      return clipboard.readHTML(type);
    },
  );

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_WRITE_HTML,
    async (_event, data) => {
      clipboard.writeHTML(data.markup, data.type);
    },
  );

  createIpcMainHandler(IpcChannels.CLIPBOARD_READ_RTF, async (_event, type) => {
    return clipboard.readRTF(type);
  });

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_WRITE_RTF,
    async (_event, data) => {
      clipboard.writeRTF(data.text, data.type);
    },
  );

  createIpcMainHandler(IpcChannels.CLIPBOARD_READ_BOOKMARK, async () => {
    return clipboard.readBookmark();
  });

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_WRITE_BOOKMARK,
    async (_event, data) => {
      clipboard.writeBookmark(data.title, data.url, data.type);
    },
  );

  createIpcMainHandler(IpcChannels.CLIPBOARD_READ_FIND_TEXT, async () => {
    return clipboard.readFindText();
  });

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_WRITE_FIND_TEXT,
    async (_event, text) => {
      clipboard.writeFindText(text);
    },
  );

  createIpcMainHandler(IpcChannels.CLIPBOARD_CLEAR, async (_event, type) => {
    clipboard.clear(type);
  });

  createIpcMainHandler(
    IpcChannels.CLIPBOARD_AVAILABLE_FORMATS,
    async (_event, type) => {
      return clipboard.availableFormats(type);
    },
  );

  createIpcMainHandler(IpcChannels.CLIPBOARD_READ_FILE_PATHS, async () => {
    const formats = clipboard.availableFormats();
    logMessage(`Clipboard formats available: ${formats.join(", ")}`);

    // Linux and some Windows apps use text/uri-list
    if (formats.includes("text/uri-list")) {
      try {
        const uris = clipboard.readText("selection");
        // Also try clipboard type if selection doesn't have uri-list
        const urisClipboard = clipboard.read("text/uri-list");
        const uriText = urisClipboard || uris;
        if (uriText) {
          const paths = uriText
            .split("\n")
            .filter((line: string) => line.trim().startsWith("file://"))
            .map((uri: string) => fileUrlToLocalPath(uri))
            .filter((p: string | null): p is string => p !== null);
          if (paths.length > 0) {
            logMessage(`Read ${paths.length} file paths from text/uri-list`);
            return paths;
          }
        }
      } catch (error) {
        logMessage(`Error reading text/uri-list: ${error}`, "warn");
      }
    }

    // Windows Explorer uses FileNameW format
    if (formats.includes("FileNameW")) {
      try {
        const buf = clipboard.readBuffer("FileNameW");
        // FileNameW is UTF-16LE (UCS-2) encoded, null-terminated strings
        const decoded = buf.toString("ucs2");
        const paths = decoded.split("\u0000").filter(Boolean);
        if (paths.length > 0) {
          logMessage(`Read ${paths.length} file paths from FileNameW`);
          return paths;
        }
      } catch (error) {
        logMessage(`Error reading FileNameW: ${error}`, "warn");
      }
    }

    // macOS Finder uses public.file-url
    if (formats.includes("public.file-url")) {
      try {
        const fileUrl = clipboard.read("public.file-url");
        if (fileUrl) {
          const paths = fileUrl
            .split("\n")
            .filter(Boolean)
            .map((uri: string) => {
              try {
                // Handle both file:// URLs and plain paths
                if (uri.startsWith("file://")) {
                  return fileUrlToLocalPath(uri);
                }
                return uri.trim();
              } catch {
                return null;
              }
            })
            .filter((p: string | null): p is string => p !== null);
          if (paths.length > 0) {
            logMessage(`Read ${paths.length} file paths from public.file-url`);
            return paths;
          }
        }
      } catch (error) {
        logMessage(`Error reading public.file-url: ${error}`, "warn");
      }
    }

    // Fallback: check if plain text looks like file paths
    try {
      const text = clipboard.readText();
      if (text) {
        // Check if it looks like file path(s)
        const lines = text.split("\n").map((l: string) => l.trim()).filter(Boolean);
        const possiblePaths = lines.filter((line: string) => {
          // Check for common path patterns
          return (
            line.startsWith("/") || // Unix absolute path
            line.startsWith("~") || // Unix home path
            /^[A-Za-z]:\\/.test(line) || // Windows path
            line.startsWith("file://") // File URL
          );
        });
        if (possiblePaths.length > 0 && possiblePaths.length === lines.length) {
          // All lines look like paths
          const paths = possiblePaths.map((p: string) => {
            if (p.startsWith("file://")) {
              return fileUrlToLocalPath(p) ?? p;
            }
            return p;
          });
          logMessage(`Read ${paths.length} file paths from plain text`);
          return paths;
        }
      }
    } catch (error) {
      logMessage(`Error reading plain text for file paths: ${error}`, "warn");
    }

    return [];
  });

  // Read raw buffer data from clipboard for a specific format
  createIpcMainHandler(
    IpcChannels.CLIPBOARD_READ_BUFFER,
    async (_event, format) => {
      try {
        const buffer = clipboard.readBuffer(format);
        if (buffer && buffer.length > 0) {
          // Return as base64 string for safe IPC transfer
          return buffer.toString("base64");
        }
        return null;
      } catch (error) {
        logMessage(`Failed to read clipboard buffer for format ${format}: ${error}`, "warn");
        return null;
      }
    },
  );

  // Get comprehensive clipboard content info for smart paste decisions
  createIpcMainHandler(IpcChannels.CLIPBOARD_GET_CONTENT_INFO, async () => {
    const formats = clipboard.availableFormats();
    
    // Determine content type based on available formats
    const hasImage = formats.some((f: string) => 
      f.includes("image/") || 
      f === "image/png" || 
      f === "image/tiff" || 
      f === "public.tiff" ||
      f === "org.chromium.image-html"
    );
    
    const hasFiles = formats.some((f: string) => 
      f === "text/uri-list" || 
      f === "FileNameW" || 
      f === "public.file-url" ||
      f === "CF_HDROP"
    );
    
    const hasHtml = formats.some((f: string) => 
      f === "text/html" || 
      f.includes("html")
    );
    
    const hasRtf = formats.some((f: string) => 
      f === "text/rtf" || 
      f.includes("rtf")
    );
    
    const hasText = formats.some((f: string) => 
      f === "text/plain" || 
      f === "text" ||
      f === "STRING" ||
      f === "UTF8_STRING"
    );

    return {
      formats,
      hasImage,
      hasFiles,
      hasHtml,
      hasRtf,
      hasText,
      platform: process.platform as "darwin" | "win32" | "linux"
    };
  });

  createIpcMainHandler(
    IpcChannels.FILE_READ_AS_DATA_URL,
    async (_event, filePath) => {
      let safePath: string;
      try {
        safePath = assertSafeReadablePath(filePath);
      } catch (error) {
        logMessage(
          `Refusing FILE_READ_AS_DATA_URL for ${String(filePath)}: ${String(error)}`,
          "warn",
        );
        return null;
      }
      try {
        const buffer = await fs.readFile(safePath);
        const ext = path.extname(safePath).toLowerCase().replace(".", "");
        
        const mimeType = MIME_TYPE_MAP[ext] || "application/octet-stream";

        return `data:${mimeType};base64,${buffer.toString("base64")}`;
      } catch (error) {
        logMessage(`Failed to read file as data URL: ${error}`, "warn");
        return null;
      }
    },
  );

  createIpcMainHandler(
    IpcChannels.FILE_READ_BUFFER,
    async (_event, filePath) => {
      let safePath: string;
      try {
        safePath = assertSafeReadablePath(filePath);
      } catch (error) {
        logMessage(
          `Refusing FILE_READ_BUFFER for ${String(filePath)}: ${String(error)}`,
          "warn",
        );
        return null;
      }
      try {
        const buffer = await fs.readFile(safePath);
        const ext = path.extname(safePath).toLowerCase().replace(".", "");

        const mimeType = MIME_TYPE_MAP[ext] || "application/octet-stream";

        return { buffer, mimeType };
      } catch (error) {
        logMessage(`Failed to read file buffer: ${error}`, "warn");
        return null;
      }
    },
  );

  // Server state handlers
  createIpcMainHandler(IpcChannels.GET_SERVER_STATE, async () => {
    return getServerState();
  });

  createIpcMainHandler(IpcChannels.OPEN_LOG_FILE, async () => {
    openLogFile();
  });

  createIpcMainHandler(
    IpcChannels.SHOW_ITEM_IN_FOLDER,
    async (_event, fullPath) => {
      showItemInFolder(fullPath);
    },
  );

  createIpcMainHandler(
    IpcChannels.FILE_EXPLORER_OPEN_PATH,
    async (_event, request) => {
      return openPathInExplorer(request.path);
    },
  );

  createIpcMainHandler(
    IpcChannels.FILE_EXPLORER_OPEN_DIRECTORY,
    async (_event, target) => {
      return openModelDirectory(target);
    },
  );

  createIpcMainHandler(
    IpcChannels.FILE_EXPLORER_OPEN_SYSTEM_DIRECTORY,
    async (_event, target) => {
      return openSystemDirectory(target);
    },
  );

  // Continue to app handler
  createIpcMainHandler(IpcChannels.START_SERVER, async () => {
    logMessage("User continued to app from package manager");
    await initializeBackendServer();
    logMessage("Setting up workflow shortcuts after server start...");
    await setupWorkflowShortcuts();
  });

  // Restart server handler
  createIpcMainHandler(IpcChannels.RESTART_SERVER, async () => {
    logMessage("Restarting backend server by user request");
    await restartServer();
    await setupWorkflowShortcuts();
  });

  const validateTrustedLocalUpdateSender = (
    event: Electron.IpcMainInvokeEvent,
  ): string | null => {
    const sender = event?.sender;
    if (!sender || !Number.isInteger(sender.id)) {
      return "Application updates are only available to trusted local windows";
    }
    if (isCloudWindowId(sender.id) || getCloudWindow().isCloudWindow(sender.id)) {
      return "Application updates are not available in the cloud window";
    }
    const frameUrl = event.senderFrame?.url;
    const url = isNonEmptyString(frameUrl) ? frameUrl : (sender.getURL?.() ?? "");
    if (url && !isTrustedAppOrigin(url)) {
      return "Application updates are only available to trusted local windows";
    }
    return null;
  };

  createIpcMainHandler(IpcChannels.UPDATE_GET_STATE, async (event) => {
    try {
      const denied = validateTrustedLocalUpdateSender(event);
      if (denied) {
        return { ok: false, error: denied, code: "ipc" };
      }
      const { getUpdateState } = await import("./updater");
      return { ok: true, data: getUpdateState() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to get update state via IPC: ${message}`, "error");
      return { ok: false, error: message, code: "ipc" };
    }
  });

  createIpcMainHandler(IpcChannels.UPDATE_CHECK, async (event) => {
    try {
      const denied = validateTrustedLocalUpdateSender(event);
      if (denied) {
        return { ok: false, error: denied, code: "ipc" };
      }
      const { checkForUpdatesManually } = await import("./updater");
      return { ok: true, data: await checkForUpdatesManually() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to check for updates via IPC: ${message}`, "error");
      return { ok: false, error: message, code: "ipc" };
    }
  });

  createIpcMainHandler(IpcChannels.INSTALL_UPDATE, async (event) => {
    let senderChecked = false;
    try {
      const denied = validateTrustedLocalUpdateSender(event);
      if (denied) {
        return { ok: false, error: denied, code: "ipc" };
      }
      senderChecked = true;
      const { quitAndInstallUpdate } = await import("./updater");
      logMessage("User requested to install update and restart");
      return await quitAndInstallUpdate();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logMessage(`Failed to install update via IPC: ${message}`, "error");
      return { ok: false, error: message, code: senderChecked ? "install" : "ipc" };
    }
  });

  // Window control handlers. Act on the window that sent the request: the
  // frameless workflow window can send these without holding focus.
  ipcMain.on(IpcChannels.WINDOW_CLOSE, (event) => {
    try {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window) {
        window.close();
      }
    } catch (error) {
      logMessage(`Error in window close: ${error}`, "error");
    }
  });

  ipcMain.on(IpcChannels.WINDOW_MINIMIZE, (event) => {
    try {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window) {
        window.minimize();
      }
    } catch (error) {
      logMessage(`Error in window minimize: ${error}`, "error");
    }
  });

  ipcMain.on(IpcChannels.WINDOW_MAXIMIZE, (event) => {
    try {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window) {
        if (window.isMaximized()) {
          window.unmaximize();
        } else {
          window.maximize();
        }
      }
    } catch (error) {
      logMessage(`Error in window maximize: ${error}`, "error");
    }
  });

  ipcMain.on(IpcChannels.MENU_SET_CLOUD_TRANSFER, (event, enabled: unknown) => {
    // Only the main window names the project the menu entries act on.
    const mainWindow = getMainWindow();
    if (!isBoolean(enabled) || !mainWindow || event.sender !== mainWindow.webContents) {
      return;
    }
    setMenuCloudTransfer(enabled);
  });

  ipcMain.on(IpcChannels.MENU_SET_SNAP_TO_GRID, (_event, enabled: unknown) => {
    if (!isBoolean(enabled)) {
      return;
    }
    try {
      setMenuSnapToGrid(enabled);
    } catch (error) {
      logMessage(`Error syncing snap-to-grid menu state: ${error}`, "error");
    }
  });

  createIpcMainHandler(
    IpcChannels.ON_CREATE_WORKFLOW,
    async (_event, workflow) => {
      logMessage(`Creating workflow: ${workflow.name}`);
      registerWorkflowShortcut(workflow);
    },
  );

  createIpcMainHandler(
    IpcChannels.ON_UPDATE_WORKFLOW,
    async (_event, workflow) => {
      logMessage(`Updating workflow: ${workflow.name}`);
      registerWorkflowShortcut(workflow);
    },
  );

  createIpcMainHandler(
    IpcChannels.ON_DELETE_WORKFLOW,
    async (_event, workflow) => {
      logMessage(`Deleting workflow: ${workflow.name}`);
      unregisterWorkflowShortcut(workflow.id);
    },
  );

  // Package manager handlers
  createIpcMainHandler(IpcChannels.PACKAGE_LIST_AVAILABLE, async () => {
    logMessage("Fetching available packages");
    return await fetchAvailablePackages();
  });

  createIpcMainHandler(IpcChannels.PACKAGE_LIST_INSTALLED, async () => {
    logMessage("Listing installed packages");
    return await listInstalledPackages();
  });

  createIpcMainHandler(IpcChannels.PACKAGE_INSTALL, async (_event, request) => {
    logMessage(`Installing package: ${request.repo_id}`);
    const validation = validateRepoId(request.repo_id);
    if (!validation.valid) {
      return {
        success: false,
        message: validation.error || "Invalid repository ID",
      };
    }
    return await installPackage(request.repo_id);
  });

  createIpcMainHandler(
    IpcChannels.PACKAGE_UNINSTALL,
    async (_event, request) => {
      logMessage(`Uninstalling package: ${request.repo_id}`);
      const validation = validateRepoId(request.repo_id);
      if (!validation.valid) {
        return {
          success: false,
          message: validation.error || "Invalid repository ID",
        };
      }
      return await uninstallPackage(request.repo_id);
    },
  );

  createIpcMainHandler(IpcChannels.PACKAGE_UPDATE, async (_event, repoId) => {
    logMessage(`Updating package: ${repoId}`);
    const validation = validateRepoId(repoId);
    if (!validation.valid) {
      return {
        success: false,
        message: validation.error || "Invalid repository ID",
      };
    }
    return await updatePackage(repoId);
  });

  createIpcMainHandler(
    IpcChannels.PACKAGE_SEARCH_NODES,
    async (_event, query) => {
      try {
        const results = await searchNodes(query || "");
        return results;
      } catch (e) {
        logMessage(`Error in PACKAGE_SEARCH_NODES: ${String(e)}`, "warn");
        return [];
      }
    },
  );

  createIpcMainHandler(
    IpcChannels.PACKAGE_OPEN_EXTERNAL,
    async (_event, url) => {
      if (!isSafeExternalUrl(url)) {
        logMessage(
          `Refusing PACKAGE_OPEN_EXTERNAL for unsafe URL: ${String(url)}`,
          "warn",
        );
        return;
      }
      logMessage(`Opening external URL: ${url}`);
      void shell.openExternal(url);
    },
  );

  // Package version check handler
  createIpcMainHandler(IpcChannels.PACKAGE_VERSION_CHECK, async () => {
    logMessage("Checking expected package versions");
    return await checkExpectedPackageVersions();
  });

  createIpcMainHandler(IpcChannels.PACKAGE_STALE_LIST, async () => {
    return await getStalePacks();
  });

  // Node pack handlers (third-party TS node packs)
  createIpcMainHandler(IpcChannels.NODE_PACK_LIST_INSTALLED, async () => {
    return await listInstalledNodePacks();
  });
  createIpcMainHandler(IpcChannels.NODE_PACK_INSTALL, async (_event, req) => {
    const parsed = nodePackInstallRequestSchema.safeParse(req);
    if (!parsed.success) {
      return { success: false, message: "Invalid node-pack install request." };
    }
    logMessage(`Installing node pack: ${parsed.data.spec}`);
    return await installNodePack(parsed.data.spec);
  });
  createIpcMainHandler(IpcChannels.NODE_PACK_UNINSTALL, async (_event, req) => {
    const parsed = nodePackUninstallRequestSchema.safeParse(req);
    if (!parsed.success) {
      return { success: false, message: "Invalid node-pack uninstall request." };
    }
    logMessage(`Uninstalling node pack: ${parsed.data.name}`);
    return await uninstallNodePack(parsed.data.name);
  });
  createIpcMainHandler(IpcChannels.NODE_PACK_TRUST, async (_event, req) => {
    const parsed = nodePackTrustRequestSchema.safeParse(req);
    if (!parsed.success) {
      return { success: false, message: "Invalid node-pack trust request." };
    }
    logMessage(`Approving node pack trust: ${parsed.data.name}`);
    return await trustNodePack(parsed.data.name);
  });
  createIpcMainHandler(IpcChannels.NODE_PACK_GET_INSTALL_DIR, async () => {
    return getNodePackInstallRoot();
  });

  // Built-in node pack handlers (first-party packs shipped with NodeTool)
  createIpcMainHandler(IpcChannels.BUILTIN_PACK_LIST, async () => {
    return listBuiltinPacks();
  });
  createIpcMainHandler(
    IpcChannels.BUILTIN_PACK_SET_ENABLED,
    async (_event, req) => {
      logMessage(
        `${req.enabled ? "Enabling" : "Disabling"} built-in node pack: ${req.id}`,
      );
      return setBuiltinPackEnabled(req.id, req.enabled);
    },
  );

  // Runtime package handlers
  createIpcMainHandler(IpcChannels.RUNTIME_PACKAGE_STATUSES, async () => {
    logMessage("Fetching runtime package statuses");
    return await getRuntimePackageStatuses();
  });

  createIpcMainHandler(
    IpcChannels.RUNTIME_PACKAGE_INSTALL,
    async (_event, data: { packageId: string; installLocation?: string }) => {
      if (!isRuntimePackageId(data.packageId)) {
        return { success: false, message: `Unknown package ID: ${data.packageId}` };
      }
      // The location becomes CONDA_ENV, from which the app later runs `uv`.
      // Take only a folder the user picked in this process's own dialog.
      if (
        data.installLocation !== undefined &&
        data.installLocation !== selectedRuntimeInstallLocation
      ) {
        return {
          success: false,
          message: "Choose the install location with the folder picker",
        };
      }
      logMessage(`Installing runtime package: ${data.packageId}`);
      return await installRuntimePackage(
        data.packageId,
        data.installLocation,
      );
    },
  );

  createIpcMainHandler(
    IpcChannels.RUNTIME_PACKAGE_UNINSTALL,
    async (_event, data: { packageId: string }) => {
      if (!isRuntimePackageId(data.packageId)) {
        return { success: false, message: `Unknown package ID: ${data.packageId}` };
      }
      logMessage(`Uninstalling runtime package: ${data.packageId}`);
      const { uninstallRuntimePackage } = await import("./packageManager");
      return await uninstallRuntimePackage(data.packageId);
    },
  );

  createIpcMainHandler(
    IpcChannels.RUNTIME_PACKAGE_UPDATE,
    async (_event, data: { packageId: string }) => {
      if (!isRuntimePackageId(data.packageId)) {
        return { success: false, message: `Unknown package ID: ${data.packageId}` };
      }
      logMessage(`Updating runtime package: ${data.packageId}`);
      const { updateRuntimePackage } = await import("./packageManager");
      return await updateRuntimePackage(data.packageId);
    },
  );

  createIpcMainHandler(IpcChannels.RUNTIME_GET_INSTALL_LOCATION, async () => {
    return getCondaEnvPath();
  });

  createIpcMainHandler(
    IpcChannels.RUNTIME_SELECT_INSTALL_LOCATION,
    async () => {
      const { filePaths, canceled } = await dialog.showOpenDialog({
        properties: ["openDirectory", "createDirectory"],
        title: "Select folder for the conda environment",
        buttonLabel: "Select Folder",
      });
      if (canceled || !filePaths?.[0]) {
        return null;
      }
      selectedRuntimeInstallLocation = path.join(filePaths[0], "nodetool-env");
      return selectedRuntimeInstallLocation;
    },
  );

  // Log viewer handlers
  createIpcMainHandler(IpcChannels.GET_LOGS, async () => {
    logMessage("Getting server logs");
    return getServerState().logs;
  });

  createIpcMainHandler(IpcChannels.CLEAR_LOGS, async () => {
    logMessage("Clearing server logs");
    getServerState().logs = [];
  });

  createIpcMainHandler(IpcChannels.FRONTEND_LOG, async (_event, data) => {
    const source = data.source?.trim() ? `[${data.source.trim()}] ` : "";
    // Cap forwarded messages so a runaway log doesn't spam the file, but
    // leave room for full error messages and short stack-trace headers.
    const MAX_FORWARDED_MESSAGE_LENGTH = 4000;
    const message =
      data.message.length > MAX_FORWARDED_MESSAGE_LENGTH
        ? data.message.slice(0, MAX_FORWARDED_MESSAGE_LENGTH) + "…"
        : data.message;
    logMessage(`${source}${message}`, data.level);
  });

  // Shell module handlers
  createIpcMainHandler(
    IpcChannels.SHELL_SHOW_ITEM_IN_FOLDER,
    async (_event, fullPath) => {
      logMessage(`Showing item in folder: ${fullPath}`);
      shell.showItemInFolder(fullPath);
    },
  );

  createIpcMainHandler(IpcChannels.SHELL_OPEN_PATH, async (_event, path) => {
    let safePath: string;
    try {
      safePath = assertSafeOpenablePath(path);
    } catch (error) {
      logMessage(
        `Refusing SHELL_OPEN_PATH for ${String(path)}: ${String(error)}`,
        "warn",
      );
      return `Refused: ${String(error)}`;
    }
    logMessage(`Opening path: ${safePath}`);
    const errorMessage = await shell.openPath(safePath);
    return errorMessage;
  });

  createIpcMainHandler(
    IpcChannels.SHELL_OPEN_EXTERNAL,
    async (_event, request) => {
      if (!isSafeExternalUrl(request.url)) {
        logMessage(
          `Refusing SHELL_OPEN_EXTERNAL for unsafe URL: ${String(request.url)}`,
          "warn",
        );
        return;
      }
      logMessage(`Opening external URL: ${request.url}`);
      await shell.openExternal(request.url, request.options);
    },
  );

  // Hand the bundled NodeTool .mcpb to the OS so Claude Desktop can install it.
  createIpcMainHandler(IpcChannels.MCP_INSTALL_BUNDLE, async () => {
    logMessage("Installing NodeTool MCP bundle (.mcpb)");
    return installMcpBundle();
  });

  // VST3/AU instruments and effects: the helper process hosts the plug-ins (vstHost.ts).
  setVstEventWindowFilter((webContentsId) => getCloudWindow().isCloudWindow(webContentsId));
  const assertTrustedLocalVstSender = (event: Electron.IpcMainInvokeEvent): void => {
    const sender = event?.sender;
    if (!sender || !Number.isInteger(sender.id)) {
      throw new Error("VST host is only available to trusted local windows");
    }
    if (getCloudWindow().isCloudWindow(sender.id)) {
      throw new Error("VST host is not available in the cloud window");
    }
    const frameUrl = event.senderFrame?.url;
    const url = isNonEmptyString(frameUrl) ? frameUrl : (sender.getURL?.() ?? "");
    if (url && !isTrustedAppOrigin(url)) {
      throw new Error("VST host is only available to trusted local windows");
    }
  };
  createIpcMainHandler(IpcChannels.VST_STATUS, async (event) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().status();
  });
  createIpcMainHandler(IpcChannels.VST_SCAN, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().scan(request?.rescan === true, request?.includeEffects === true);
  });
  createIpcMainHandler(IpcChannels.VST_RENDER, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().render(request);
  });
  createIpcMainHandler(IpcChannels.VST_OPEN_EDITOR, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().openEditor(request);
  });
  createIpcMainHandler(IpcChannels.VST_CLOSE_EDITOR, async (event, instance) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().closeEditor(instance);
  });
  createIpcMainHandler(IpcChannels.VST_LIST_PRESETS, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().listPresets(request);
  });
  createIpcMainHandler(IpcChannels.VST_SELECT_PRESET, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().selectPreset(request);
  });
  createIpcMainHandler(IpcChannels.VST_GET_PARAMETERS, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().getParameters(request);
  });
  createIpcMainHandler(IpcChannels.VST_SET_PARAMETERS, async (event, request) => {
    assertTrustedLocalVstSender(event);
    return getVstHost().setParameters(request);
  });

  // The shared cloud account (cloudAccount.ts). The requests carry no data,
  // and the state holds no token.
  createIpcMainHandler(IpcChannels.CLOUD_ACCOUNT_STATE, async () => getCloudAccount().state());
  createIpcMainHandler(IpcChannels.CLOUD_ACCOUNT_SIGN_IN, async () => {
    getCloudAccount().signIn();
  });
  createIpcMainHandler(IpcChannels.CLOUD_ACCOUNT_CANCEL_SIGN_IN, async () => {
    getCloudAccount().cancelSignIn();
  });
  createIpcMainHandler(IpcChannels.CLOUD_ACCOUNT_SIGN_OUT, async () => {
    getCloudAccount().signOut();
  });
  // Cloud requests and transfer calls of cloud documents (WP1.14). Neither
  // the input nor the answer holds a token.
  createIpcMainHandler(IpcChannels.CLOUD_REQUEST, async (event, request) => {
    const parsed = cloudRequestSchema.safeParse(request);
    if (!parsed.success) {
      return { ok: false, error: "REFUSED" } as const;
    }
    if (!getCloudWindow().mayCallCloud(event.sender.id)) {
      return { ok: false, error: "SIGNED_OUT" } as const;
    }
    return getCloudAccount().request(parsed.data);
  });
  createIpcMainHandler(IpcChannels.CLOUD_TRANSFER, async (event, request) => {
    const parsed = cloudTransferSchema.safeParse(request);
    if (!parsed.success) {
      return { status: "refused", reason: "INVALID", data: null } as const;
    }
    if (!getCloudWindow().mayCallCloud(event.sender.id)) {
      return { status: "signedOut", reason: "SIGNED_OUT", data: null } as const;
    }
    return getCloudAccount().transfer(parsed.data.procedure, parsed.data.input);
  });
  // The workflow socket of a cloud document (D25). The window that opens a
  // socket is the only one that can send on it or close it.
  createIpcMainHandler(IpcChannels.CLOUD_SOCKET_OPEN, async (event) => {
    const sender = event.sender;
    if (!getCloudWindow().mayCallCloud(sender.id)) {
      return { ok: false, error: "SIGNED_OUT" } as const;
    }
    const sockets = getCloudSockets();
    const result = await sockets.open(sender.id);
    if (result.ok && !watchedSocketOwners.has(sender.id)) {
      watchedSocketOwners.add(sender.id);
      sender.once("destroyed", () => {
        watchedSocketOwners.delete(sender.id);
        sockets.closeOwner(sender.id);
      });
    }
    return result;
  });
  createIpcMainHandler(IpcChannels.CLOUD_SOCKET_SEND, async (event, request) => {
    const parsed = cloudSocketSendSchema.safeParse(request);
    return parsed.success ? getCloudSockets().send(event.sender.id, parsed.data.id, parsed.data.data) : false;
  });
  createIpcMainHandler(IpcChannels.CLOUD_SOCKET_CLOSE, async (event, request) => {
    const parsed = cloudSocketCloseSchema.safeParse(request);
    if (parsed.success) {
      getCloudSockets().close(event.sender.id, parsed.data.id);
    }
  });

  // The cloud window (D27). Any window can open a cloud document there. Only
  // the cloud window learns its server and account, and only from here.
  createIpcMainHandler(IpcChannels.CLOUD_WINDOW_OPEN, async (_event, request) => {
    const parsed = cloudDocumentRefSchema.safeParse(request);
    return parsed.success ? getCloudWindow().open(parsed.data) : ({ ok: false, error: "SIGNED_OUT" } as const);
  });
  createIpcMainHandler(IpcChannels.CLOUD_WINDOW_READY, async (event) =>
    getCloudWindow().takePending(event.sender.id),
  );
  createIpcMainHandler(IpcChannels.CLOUD_WINDOW_FLUSHED, async (event, request) => {
    const parsed = cloudWindowFlushedSchema.safeParse(request);
    if (parsed.success) {
      getCloudWindow().flushed(event.sender.id, parsed.data.requestId, parsed.data.success);
    }
  });
  createIpcMainHandler(IpcChannels.CLOUD_LOCAL_CALL, async (event, request) => {
    const parsed = cloudLocalCallSchema.safeParse(request);
    return parsed.success
      ? cloudWindowLocalCall(event.sender.id, parsed.data.procedure, parsed.data.input)
      : ({ ok: false, error: "REFUSED" } as const);
  });
  ipcMain.removeAllListeners(IpcChannels.CLOUD_WINDOW_ORIGIN);
  ipcMain.on(IpcChannels.CLOUD_WINDOW_ORIGIN, (event) => {
    event.returnValue = getCloudWindow().originFor(event.sender.id);
  });

  createIpcMainHandler(IpcChannels.SHELL_BEEP, async () => {
    shell.beep();
  });

  createIpcMainHandler(
    IpcChannels.SYSTEM_NOTIFICATION_SHOW,
    async (event, request) =>
      showSystemNotification(
        request,
        BrowserWindow.fromWebContents(event.sender),
      ),
  );

  // Settings handlers
  createIpcMainHandler(IpcChannels.SETTINGS_GET_CLOSE_BEHAVIOR, async () => {
    const settings = await readSettingsAsync();
    const action = settings.windowCloseAction as WindowCloseAction | undefined;
    return action || "ask";
  });

  createIpcMainHandler(
    IpcChannels.SETTINGS_SET_CLOSE_BEHAVIOR,
    async (_event, action) => {
      logMessage(`Setting window close behavior to: ${action}`);
      updateSetting("windowCloseAction", action);
      emitServerStateChanged();
    },
  );

  const assertTrustedLocalUpdateSettingsSender = (
    event: Electron.IpcMainInvokeEvent,
  ): void => {
    const denied = validateTrustedLocalUpdateSender(event);
    if (denied) {
      throw new Error(denied);
    }
  };

  // Auto-updates settings handlers (opt-in; local windows only)
  createIpcMainHandler(IpcChannels.SETTINGS_GET_AUTO_UPDATES, async (event) => {
    assertTrustedLocalUpdateSettingsSender(event);
    const settings = await readSettingsAsync();
    // Auto-updates are opt-in, default to false
    return settings.autoUpdatesEnabled === true;
  });

  createIpcMainHandler(
    IpcChannels.SETTINGS_SET_AUTO_UPDATES,
    async (event, enabled) => {
      assertTrustedLocalUpdateSettingsSender(event);
      if (!isBoolean(enabled)) {
        throw new Error(`Invalid auto-updates value: ${String(enabled)}`);
      }
      logMessage(`Setting auto-updates to: ${enabled}`);
      updateSetting("autoUpdatesEnabled", enabled);
      await applyUpdateSettings();
    },
  );

  createIpcMainHandler(IpcChannels.SETTINGS_GET_UPDATE_CHANNEL, async (event) => {
    assertTrustedLocalUpdateSettingsSender(event);
    const settings = await readSettingsAsync();
    return getUpdateChannel(settings, app.getVersion());
  });

  createIpcMainHandler(
    IpcChannels.SETTINGS_SET_UPDATE_CHANNEL,
    async (event, channel) => {
      assertTrustedLocalUpdateSettingsSender(event);
      const nextChannel = normalizeUpdateChannel(channel);
      if (!nextChannel) {
        throw new Error(`Invalid update channel: ${String(channel)}`);
      }
      logMessage(`Setting update channel to: ${nextChannel}`);
      const savedChannel = setUpdateChannel(nextChannel);
      await applyUpdateSettings();
      return savedChannel;
    },
  );

  // Open the in-app settings page (in the main window)
  createIpcMainHandler(IpcChannels.SHOW_SETTINGS, async () => {
    logMessage("Opening Settings in main window");
    openSettingsInMainWindow();
  });

  // Vault handlers (switchable, isolated data stores).
  // Rebuild the native menu after mutations so the active-vault checkmark and
  // labels stay in sync. The menu module is imported dynamically to avoid
  // pulling its electron-Menu chain into this module at load time.
  const refreshAppMenu = async (): Promise<void> => {
    try {
      const { buildMenu } = await import("./menu");
      buildMenu();
    } catch (error) {
      logMessage(`Failed to rebuild menu after vault change: ${String(error)}`, "warn");
    }
  };

  createIpcMainHandler(IpcChannels.VAULT_LIST, async () => {
    return getVaultList();
  });

  createIpcMainHandler(IpcChannels.VAULT_CREATE, async (_event, name) => {
    logMessage(`Creating vault: ${name}`);
    createVault(name);
    await refreshAppMenu();
    return getVaultList();
  });

  createIpcMainHandler(IpcChannels.VAULT_RENAME, async (_event, request) => {
    logMessage(`Renaming vault ${request.id} to ${request.name}`);
    renameVault(request.id, request.name);
    await refreshAppMenu();
    return getVaultList();
  });

  createIpcMainHandler(IpcChannels.VAULT_DELETE, async (_event, id) => {
    logMessage(`Deleting vault ${id}`);
    deleteVault(id);
    await refreshAppMenu();
    return getVaultList();
  });

  createIpcMainHandler(IpcChannels.VAULT_SWITCH, async (_event, id) => {
    logMessage(`Switching to vault ${id}`);
    await applyVaultSwitch(id);
    await refreshAppMenu();
    return getVaultList();
  });

  createIpcMainHandler(IpcChannels.GET_SYSTEM_INFO, async () => {
    const { getSystemInfo } = await import("./systemInfo");
    return await getSystemInfo();
  });

  // Dialog handlers for native file/folder selection
  createIpcMainHandler(
    IpcChannels.DIALOG_OPEN_FILE,
    async (_event, request) => {
      logMessage("Opening native file dialog");
      const properties: ("openFile" | "multiSelections")[] = ["openFile"];
      if (request.multiSelections) {
        properties.push("multiSelections");
      }

      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: request.title || "Select File",
        defaultPath: request.defaultPath,
        filters: request.filters,
        properties,
      });

      return { canceled, filePaths };
    },
  );

  createIpcMainHandler(
    IpcChannels.DIALOG_OPEN_FOLDER,
    async (_event, request) => {
      logMessage("Opening native folder dialog");
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: request.title || "Select Folder",
        defaultPath: request.defaultPath,
        buttonLabel: request.buttonLabel || "Select Folder",
        properties: ["openDirectory", "createDirectory"],
      });

      return { canceled, filePaths };
    },
  );

}
