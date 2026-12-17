/**
 * `@nodetool-ai/browser` — driving one real Chrome page.
 *
 * The page is either a headless Chrome this process launched or, through the
 * NodeTool Chrome extension's native-messaging relay, the tab the user is
 * already signed in to. Nothing above {@link ensureSession} knows which: the
 * action loop is transport-agnostic, so the only two entry points that mention
 * transports are {@link browserStatus}, which reports the one in force, and
 * {@link browserRestart}, which changes it.
 *
 * The package deliberately knows nothing about NodeTool's agents, nodes,
 * assets or workflows. It takes plain inputs, returns plain data — a
 * screenshot comes back as base64, not as a persisted asset — so the layer
 * that has a `ProcessingContext` decides what to do with the bytes. That is
 * what lets the agent capabilities and the `lib.browser.Screenshot` node share
 * one implementation without either depending on the other.
 *
 * Chrome itself is reached through dynamic imports, so importing this package
 * loads no browser and launches no process until an action runs.
 */

export {
  CdpPage,
  launchBrowser,
  withPage,
  type WaitUntil,
  type LaunchOptions
} from "./cdp-page.js";

export {
  browserView,
  browserNavigate,
  browserRestart,
  browserClick,
  browserInput,
  browserMoveMouse,
  browserPressKey,
  browserSelectOption,
  browserScroll,
  browserConsoleExec,
  browserConsoleView,
  browserCaptureMedia,
  browserUploadAsset,
  browserStatus,
  closeBrowserSession
} from "./actions.js";

export * from "./schemas.js";

export { captureMediaInPage } from "./capture.js";
export { uploadAssetToInput } from "./upload.js";

export {
  parseExtensionFrame,
  isCdpResultFrame,
  isCdpEventFrame,
  type ExtensionFrame,
  type ExtensionHostToExtFrame,
  type ExtensionExtToHostFrame,
  type CdpCommandFrame,
  type CdpResultFrame,
  type CdpEventFrame,
  type AttachFrame,
  type AttachedFrame,
  type DetachFrame,
  type PingFrame,
  type PongFrame,
  type HelloFrame,
  type UpdateAvailableFrame,
  type BridgeStatusRequestFrame,
  type BridgeStatusFrame,
  type ErrorFrame,
  type AssetChunkFrame,
  type MediaChunkFrame,
  type MediaEndFrame
} from "./extension/protocol.js";

export {
  ExtensionCdpClient,
  type ExtensionChannel,
  type ExtensionCdpClientApi,
  type ExtensionCdpClientOptions
} from "./extension/client.js";

export {
  clearUnresponsiveTabs,
  createExtensionPage,
  type CreateExtensionPageOptions,
  type ExtensionPageHandle
} from "./extension/page.js";

export {
  compareSemver,
  createSocketChannel,
  detectExtensionVersionMismatch,
  getBridgeStatus,
  isBridgeAvailable,
  listBridgeSockets,
  notifyBridgeUpdate,
  BRIDGE_UNAVAILABLE_MESSAGE,
  type BridgeStatus,
  type ExtensionBridgeTransport,
  type ExtensionVersionMismatch
} from "./extension/socket-channel.js";

export {
  ExtensionWsHub,
  getRegisteredExtensionHub,
  registerExtensionHub,
  type ExtensionWsSocket
} from "./extension/ws-hub.js";

export { NativeHost, runNativeHost } from "./extension/native-host.js";
export {
  NATIVE_HOST_NAME,
  bridgeSocketDir,
  bridgeSocketPath
} from "./extension/bridge-paths.js";
export {
  EXTENSION_ID,
  installNativeHost,
  isNativeHostInstalled,
  nativeHostManifestDirs,
  type InstallNativeHostOptions,
  type InstallNativeHostResult
} from "./extension/install-native-host.js";
