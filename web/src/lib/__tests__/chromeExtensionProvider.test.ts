import {
  isChromeExtensionError,
  isChromeExtensionProvider,
  openBrowserExtensionSettings
} from "../chromeExtensionProvider";

const mockOpenSettingsTab = jest.fn<void, [string, string]>();

jest.mock("../../components/workspace/openPageTab", () => ({
  openSettingsTab: (section: string, anchor: string) =>
    mockOpenSettingsTab(section, anchor)
}));

describe("chromeExtensionProvider", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("isChromeExtensionProvider", () => {
    it("identifies extension-backed providers case-insensitively", () => {
      expect(isChromeExtensionProvider("chatgpt")).toBe(true);
      expect(isChromeExtensionProvider("GEMINI_WEB")).toBe(true);
      expect(isChromeExtensionProvider("google_flow")).toBe(true);
      expect(isChromeExtensionProvider("suno")).toBe(false);
    });

    it("rejects standard API/local/CLI providers and empty values", () => {
      expect(isChromeExtensionProvider("dreamina")).toBe(false);
      expect(isChromeExtensionProvider("openai")).toBe(false);
      expect(isChromeExtensionProvider("gemini")).toBe(false);
      expect(isChromeExtensionProvider("fal")).toBe(false);
      expect(isChromeExtensionProvider(null)).toBe(false);
      expect(isChromeExtensionProvider(undefined)).toBe(false);
      expect(isChromeExtensionProvider("")).toBe(false);
    });
  });

  describe("isChromeExtensionError", () => {
    it.each([
      "The NodeTool browser extension is not connected. Set it up in Settings → Integrations → Browser extension:",
      "Timed out after 10000ms attaching to extension",
      "Extension CDP connection closed",
      "Extension CDP heartbeat timed out",
      "Extension detached: target_closed",
      "Extension tab pool was reset",
      "tab 42 does not respond to the debugger. Reload the tab and try again",
      "CDP Page.navigate timed out after 30000ms. The tab may be frozen.",
      "Connected Chrome extension does not support multi-tab sessions yet",
      "Browser extension did not acknowledge tab release. Update the NodeTool extension and reconnect it.",
      "Update the NodeTool extension",
      "Update the extension to use multi-tab sessions",
      "Extension is outdated",
      "Extension needs an update",
      "Reload it in chrome://extensions and attach again.",
      "Browser bridge registration failed",
      "No supported browser profile directory found (Chrome, Chromium, Brave, Edge or Arc)"
    ])("detects Chrome extension error: %s", (message) => {
      expect(isChromeExtensionError(message)).toBe(true);
    });

    it.each([
      null,
      undefined,
      "",
      "   ",
      "401 Incorrect API key provided",
      "429 Rate limit exceeded",
      "Unsupported file extension .xyz",
      "Update the file extension to .png",
      "Video extension failed: invalid duration",
      "Request timed out",
      "ChatGPT is not signed in. Open https://chatgpt.com in Chrome, sign in, and try again"
    ])("does not false-positive on: %s", (message) => {
      expect(isChromeExtensionError(message)).toBe(false);
    });
  });

  describe("openBrowserExtensionSettings", () => {
    it("deep-links directly to Settings -> Integrations -> browser-extension", () => {
      openBrowserExtensionSettings();
      expect(mockOpenSettingsTab).toHaveBeenCalledWith(
        "integrations",
        "browser-extension"
      );
    });
  });
});
