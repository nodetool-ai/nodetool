import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RelayStatus } from "../../lib/cdp-relay.js";

interface FakeElement {
  value: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  open: boolean;
  dataset: Record<string, string>;
  addEventListener: (
    type: string,
    listener: (event?: { preventDefault?: () => void }) => void,
  ) => void;
  click: () => void;
  submit: () => void;
}

function element(): FakeElement {
  const listeners = new Map<
    string,
    (event?: { preventDefault?: () => void }) => void
  >();
  return {
    value: "",
    textContent: "",
    hidden: false,
    disabled: false,
    open: false,
    dataset: {},
    addEventListener: (type, listener) => listeners.set(type, listener),
    click: () => listeners.get("click")?.(),
    submit: () => listeners.get("submit")?.({ preventDefault: vi.fn() }),
  };
}

function setupPopupDom(
  status: RelayStatus,
  options?: {
    storedWsUrl?: string;
    onSendMessage?: (message: unknown) => Promise<unknown>;
  },
) {
  const ids = [
    "status-dot",
    "status-label",
    "version-label",
    "attach-info",
    "attach-btn",
    "detach-btn",
    "error",
    "update-banner",
    "update-title",
    "open-settings-btn",
    "connection-settings",
    "pairing-form",
    "ws-url-input",
    "pairing-token-input",
    "connect-btn",
  ];
  const elements = new Map(ids.map((id) => [id, element()]));
  const openedUrls: string[] = [];
  const sentMessages: unknown[] = [];

  vi.stubGlobal("document", {
    activeElement: null,
    getElementById: (id: string) => elements.get(id) ?? null,
  });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    close: vi.fn(),
  });
  vi.stubGlobal("setInterval", vi.fn(() => 1));
  vi.stubGlobal("chrome", {
    runtime: {
      getManifest: () => ({ version: status.version ?? "3.0.0" }),
      sendMessage: vi.fn(async (message: unknown) => {
        sentMessages.push(message);
        if (options?.onSendMessage) {
          return options.onSendMessage(message);
        }
        return { ok: true, status };
      }),
    },
    storage: {
      local: {
        get: vi.fn(async () =>
          options?.storedWsUrl
            ? { nodetool_ws_url: options.storedWsUrl }
            : {},
        ),
      },
    },
    tabs: {
      create: vi.fn(async (opts: { url: string }) => {
        openedUrls.push(opts.url);
      }),
    },
  });

  return { elements, openedUrls, sentMessages };
}

describe("minimal CDP relay popup", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders Connected to NodeTool, multi-tab attachment info, and attach/detach actions without any chat UI", async () => {
    const { elements, sentMessages } = setupPopupDom({
      connection: "connected",
      paired: true,
      wsUrl: "ws://127.0.0.1:7777/ws/extension",
      attachedTabId: 10,
      attachedTabIds: [10, 22],
      lastError: null,
      version: "3.0.0",
      availableVersion: null,
    });

    await import("../popup.js");
    await vi.waitFor(() => {
      expect(elements.get("status-label")?.textContent).toBe(
        "Connected to NodeTool",
      );
    });

    expect(elements.get("status-dot")?.dataset.state).toBe("connected");
    expect(elements.get("version-label")?.textContent).toBe("v3.0.0");
    expect(elements.get("attach-info")?.textContent).toBe(
      "Attached to 2 tabs (10, 22).",
    );
    expect(elements.get("attach-btn")?.hidden).toBe(true);
    expect(elements.get("detach-btn")?.hidden).toBe(false);
    expect(elements.get("connection-settings")?.open).toBe(false);
    expect(elements.get("update-banner")?.hidden).toBe(true);

    elements.get("detach-btn")?.click();
    await vi.waitFor(() => {
      expect(sentMessages).toContainEqual({ type: "detach" });
    });
  });

  it("renders Not paired, auto-opens Connection settings, and submits manual pairing credentials", async () => {
    const { elements, sentMessages } = setupPopupDom(
      {
        connection: "unpaired",
        paired: false,
        wsUrl: null,
        attachedTabId: null,
        attachedTabIds: [],
        lastError: null,
        version: "3.0.0",
        availableVersion: null,
      },
      {
        onSendMessage: async (msg) => {
          const typed = msg as { type: string; wsUrl?: string };
          if (typed.type === "pair") {
            return {
              ok: true,
              status: {
                connection: "connected",
                paired: true,
                wsUrl: typed.wsUrl ?? "ws://127.0.0.1:7777/ws/extension",
                attachedTabId: null,
                attachedTabIds: [],
                lastError: null,
                version: "3.0.0",
                availableVersion: null,
              },
            };
          }
          return {
            ok: true,
            status: {
              connection: "unpaired",
              paired: false,
              wsUrl: null,
              attachedTabId: null,
              attachedTabIds: [],
              lastError: null,
              version: "3.0.0",
              availableVersion: null,
            },
          };
        },
      },
    );

    await import("../popup.js");
    await vi.waitFor(() => {
      expect(elements.get("status-label")?.textContent).toBe("Not paired");
    });
    expect(elements.get("connection-settings")?.open).toBe(true);

    elements.get("ws-url-input")!.value = "ws://127.0.0.1:7788/ws/extension";
    elements.get("pairing-token-input")!.value = "manual-secret-token";
    elements.get("pairing-form")!.submit();

    await vi.waitFor(() => {
      expect(elements.get("status-label")?.textContent).toBe(
        "Connected to NodeTool",
      );
    });
    expect(sentMessages).toContainEqual({
      type: "pair",
      wsUrl: "ws://127.0.0.1:7788/ws/extension",
      token: "manual-secret-token",
    });
    expect(elements.get("pairing-token-input")?.value).toBe("");
  });

  it("renders Waiting for NodeTool when paired but disconnected", async () => {
    const { elements } = setupPopupDom({
      connection: "disconnected",
      paired: true,
      wsUrl: "ws://127.0.0.1:7777/ws/extension",
      attachedTabId: null,
      attachedTabIds: [],
      lastError: null,
      version: "3.0.0",
      availableVersion: null,
    });

    await import("../popup.js");
    await vi.waitFor(() => {
      expect(elements.get("status-label")?.textContent).toBe(
        "Waiting for NodeTool",
      );
    });
    expect(elements.get("attach-btn")?.hidden).toBe(false);
    expect(elements.get("detach-btn")?.hidden).toBe(true);
  });

  it("renders Token rejected on auth_error and opens Connection settings", async () => {
    const { elements } = setupPopupDom({
      connection: "auth_error",
      paired: true,
      wsUrl: "ws://127.0.0.1:7777/ws/extension",
      attachedTabId: null,
      attachedTabIds: [],
      lastError: "Pairing token rejected by NodeTool.",
      version: "3.0.0",
      availableVersion: null,
    });

    await import("../popup.js");
    await vi.waitFor(() => {
      expect(elements.get("status-label")?.textContent).toBe("Token rejected");
    });
    expect(elements.get("status-dot")?.dataset.state).toBe("auth_error");
    expect(elements.get("connection-settings")?.open).toBe(true);
    expect(elements.get("error")?.hidden).toBe(false);
    expect(elements.get("error")?.textContent).toBe(
      "Pairing token rejected by NodeTool.",
    );
  });

  it("renders the update banner when availableVersion is reported and opens derived NodeTool HTTP URL", async () => {
    const { elements, openedUrls } = setupPopupDom(
      {
        connection: "connected",
        paired: true,
        wsUrl: "ws://127.0.0.1:7788/ws/extension",
        attachedTabId: null,
        attachedTabIds: [],
        lastError: null,
        version: "3.0.0",
        availableVersion: "3.1.0",
      },
      { storedWsUrl: "ws://127.0.0.1:7788/ws/extension" },
    );

    await import("../popup.js");
    await vi.waitFor(() => {
      expect(elements.get("update-banner")?.hidden).toBe(false);
    });
    expect(elements.get("update-title")?.textContent).toBe(
      "Update available (v3.0.0 -> v3.1.0)",
    );

    elements.get("open-settings-btn")?.click();
    await vi.waitFor(() =>
      expect(openedUrls).toEqual(["http://127.0.0.1:7788"]),
    );
  });
});
