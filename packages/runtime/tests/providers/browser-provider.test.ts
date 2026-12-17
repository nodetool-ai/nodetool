import { existsSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  BROWSER_PROVIDER_ID,
  BrowserProvider,
  closeBrowserProviderRenderer,
  type BrowserScreenshotPage,
  type BrowserWithPageFn,
  type LaunchedRenderChrome,
  type RenderCdpClient
} from "../../src/providers/browser-provider.js";

function findChrome(): string | null {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    "/opt/pw-browsers/chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium"
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function createTriangleGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const bin = new Uint8Array(positions.buffer);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0]
      }
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength }],
    buffers: [{ byteLength: bin.byteLength }]
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total =
    12 + 8 + jsonBytes.byteLength + jsonPad + 8 + bin.byteLength + binPad;
  const glb = new Uint8Array(total);
  const view = new DataView(glb.buffer);
  let offset = 0;
  view.setUint32(offset, 0x46546c67, true);
  view.setUint32(offset + 4, 2, true);
  view.setUint32(offset + 8, total, true);
  offset += 12;
  view.setUint32(offset, jsonBytes.byteLength + jsonPad, true);
  view.setUint32(offset + 4, 0x4e4f534a, true);
  offset += 8;
  glb.set(jsonBytes, offset);
  glb.fill(0x20, offset + jsonBytes.byteLength, offset + jsonBytes.byteLength + jsonPad);
  offset += jsonBytes.byteLength + jsonPad;
  view.setUint32(offset, bin.byteLength + binPad, true);
  view.setUint32(offset + 4, 0x004e4942, true);
  offset += 8;
  glb.set(bin, offset);
  return glb;
}

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const FAKE_GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);

function createFakePage(overrides: Partial<BrowserScreenshotPage> = {}): BrowserScreenshotPage {
  return {
    goto: vi.fn(async () => ({ status: 200 })),
    waitForSelector: vi.fn(async () => ({ exists: true })),
    screenshot: vi.fn(async () => Buffer.from(FAKE_PNG)),
    screenshotOfElement: vi.fn(async () => Buffer.from(FAKE_PNG)),
    ...overrides
  };
}

function createFakeRenderHarness(options: {
  evaluateRender?: (expression: string) => Promise<{
    result?: { type?: string; value?: unknown };
    exceptionDetails?: {
      text?: string;
      exception?: { description?: string; value?: unknown };
    };
  }>;
  chromePath?: string;
} = {}) {
  let launches = 0;
  const killed: number[] = [];
  const closed: number[] = [];
  const expressions: string[] = [];

  const launchChrome = vi.fn(async () => {
    launches += 1;
    const id = launches;
    const chrome: LaunchedRenderChrome = {
      pid: 1000 + id,
      port: 9200 + id,
      process: { ref: vi.fn(), unref: vi.fn() },
      kill: vi.fn(() => {
        killed.push(id);
      })
    };
    return chrome;
  });

  const connectCdp = vi.fn(async (port: number) => {
    const id = port - 9200;
    const client: RenderCdpClient = {
      Runtime: {
        enable: vi.fn(async () => ({})),
        evaluate: vi.fn(async ({ expression }) => {
          expressions.push(expression);
          if (expression.startsWith("/*bundle*/")) {
            return { result: { type: "undefined" } };
          }
          if (options.evaluateRender) {
            return await options.evaluateRender(expression);
          }
          return {
            result: {
              type: "object",
              value: [Buffer.from(FAKE_PNG).toString("base64")]
            }
          };
        })
      },
      close: vi.fn(async () => {
        closed.push(id);
      })
    };
    return client;
  });

  const provider = new BrowserProvider(
    {},
    {
      loadRenderBundle: vi.fn(async () => "/*bundle*/ globalThis.__nodetoolRenderGlbFrames = () => [];"),
      launchChrome,
      connectCdp,
      resolveChromePath: vi.fn(async () => options.chromePath ?? "/usr/bin/chromium"),
      idleCloseMs: 60_000,
      renderTimeoutMs: 5_000,
      launchRetryDelayMs: 5
    }
  );

  return { provider, launchChrome, connectCdp, killed, closed, expressions };
}

describe("BrowserProvider metadata and chat contract", () => {
  it("uses provider id 'browser' and requires no secrets", () => {
    const provider = new BrowserProvider();
    expect(provider.provider).toBe(BROWSER_PROVIDER_ID);
    expect(BrowserProvider.requiredSecrets()).toEqual([]);
  });

  it("rejects chat generation cleanly for MEDIA_ONLY_EXEMPTIONS", async () => {
    const provider = new BrowserProvider();
    await expect(
      provider.generateMessage({ messages: [{ role: "user", content: "hi" }], model: "test" })
    ).rejects.toThrow(/does not support chat/i);

    const stream = provider.generateMessages({
      messages: [{ role: "user", content: "hi" }],
      model: "test"
    });
    await expect(stream.next()).rejects.toThrow(/does not support chat/i);
  });
});

describe("BrowserProvider.screenshot", () => {
  it("navigates with viewport, waitUntil, timeout, and fullPage and returns plain Uint8Array PNG bytes", async () => {
    const page = createFakePage();
    const withPage = vi.fn<BrowserWithPageFn>(async (_opts, fn) => fn(page));
    const provider = new BrowserProvider({}, { withPage });

    const bytes = await provider.screenshot({
      url: "https://example.com",
      viewport: { width: 1440, height: 900 },
      waitUntil: "networkidle",
      timeout: 15_000,
      fullPage: true,
      format: "png"
    });

    expect(withPage).toHaveBeenCalledWith(
      { viewport: { width: 1440, height: 900 } },
      expect.any(Function)
    );
    expect(page.goto).toHaveBeenCalledWith("https://example.com", {
      waitUntil: "networkidle",
      timeout: 15_000
    });
    expect(page.screenshot).toHaveBeenCalledWith({ fullPage: true });
    expect(page.waitForSelector).not.toHaveBeenCalled();
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.constructor).toBe(Uint8Array);
    expect([...bytes]).toEqual([...FAKE_PNG]);
  });

  it("captures a specific element when selector is provided", async () => {
    const page = createFakePage();
    const withPage = vi.fn<BrowserWithPageFn>(async (_opts, fn) => fn(page));
    const provider = new BrowserProvider({}, { withPage });

    const bytes = await provider.screenshot({
      url: "https://example.com",
      selector: "#hero",
      timeout: 5_000
    });

    expect(page.goto).toHaveBeenCalledWith("https://example.com", {
      waitUntil: "domcontentloaded",
      timeout: 5_000
    });
    expect(page.waitForSelector).toHaveBeenCalledWith("#hero", { timeout: 5_000 });
    expect(page.screenshotOfElement).toHaveBeenCalledWith("#hero");
    expect(page.screenshot).not.toHaveBeenCalled();
    expect([...bytes]).toEqual([...FAKE_PNG]);
  });

  it("rejects empty URL, invalid viewport, unsupported format, and aborted signals", async () => {
    const withPage = vi.fn<BrowserWithPageFn>();
    const provider = new BrowserProvider({}, { withPage });

    await expect(provider.screenshot({ url: "" })).rejects.toThrow("URL is required");
    await expect(
      provider.screenshot({ url: "https://example.com", viewport: { width: 0, height: 100 } })
    ).rejects.toThrow(/Viewport/);
    await expect(
      provider.screenshot({
        url: "https://example.com",
        format: "jpeg" as "png"
      })
    ).rejects.toThrow(/Unsupported screenshot format/);

    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(
      provider.screenshot({ url: "https://example.com", signal: controller.signal })
    ).rejects.toThrow("cancelled");
    expect(withPage).not.toHaveBeenCalled();
  });
});

describe("BrowserProvider.renderModel3D", () => {
  it("injects the render bundle, evaluates __nodetoolRenderGlbFrames with exact options, and returns PNG bytes", async () => {
    const { provider, launchChrome, expressions } = createFakeRenderHarness();

    const png = await provider.renderModel3D({
      glbBytes: FAKE_GLB,
      width: 640,
      height: 480,
      azimuthDeg: 30,
      elevationDeg: 15,
      fovDeg: 40,
      zoom: 1.5,
      lighting: "soft",
      lightIntensity: 2,
      backgroundColor: "#102030",
      transparent: false,
      pass: "clay"
    });

    expect(launchChrome).toHaveBeenCalledOnce();
    expect(launchChrome).toHaveBeenCalledWith({
      chromeFlags: expect.arrayContaining([
        "--headless=new",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader"
      ]),
      chromePath: "/usr/bin/chromium"
    });
    expect(png.constructor).toBe(Uint8Array);
    expect([...png]).toEqual([...FAKE_PNG]);

    // Verify exact arguments passed into __nodetoolRenderGlbFrames.
    const renderExpr = expressions[1]!;
    const match = renderExpr.match(
      /^globalThis\.__nodetoolRenderGlbFrames\((.+)\)$/
    );
    expect(match).not.toBeNull();
    const [glbBase64, sessionJson, framesJson] = JSON.parse(`[${match![1]}]`) as [
      string,
      string,
      string
    ];
    expect(glbBase64).toBe(Buffer.from(FAKE_GLB).toString("base64"));
    expect(JSON.parse(sessionJson)).toEqual({
      lighting: "soft",
      lightIntensity: 2,
      background: { transparent: false, color: "#102030" },
      animation: { loop: false, speed: 1 }
    });
    expect(JSON.parse(framesJson)).toEqual([
      {
        timeSec: 0,
        width: 640,
        height: 480,
        camera: {
          mode: "orbit",
          azimuthDeg: 30,
          elevationDeg: 15,
          fovDeg: 40,
          zoom: 1.5
        },
        pass: "clay"
      }
    ]);

    await provider.close();
  });

  it("reuses a warm browser across renders and closes it on provider.close()", async () => {
    const { provider, launchChrome, killed, closed } = createFakeRenderHarness();

    await provider.renderModel3D({ glbBytes: FAKE_GLB });
    await provider.renderModel3D({ glbBytes: FAKE_GLB, transparent: true });

    expect(launchChrome).toHaveBeenCalledTimes(1);
    expect(killed).toEqual([]);

    await provider.close();
    expect(closed).toEqual([1]);
    expect(killed).toEqual([1]);
  });

  it("recovers once when a warm browser crashes between renders", async () => {
    let calls = 0;
    const { provider, launchChrome, killed } = createFakeRenderHarness({
      evaluateRender: async () => {
        calls += 1;
        if (calls === 2) {
          throw new Error("WebSocket closed");
        }
        return {
          result: {
            type: "object",
            value: [Buffer.from(FAKE_PNG).toString("base64")]
          }
        };
      }
    });

    await provider.renderModel3D({ glbBytes: FAKE_GLB });
    const recovered = await provider.renderModel3D({ glbBytes: FAKE_GLB });

    expect([...recovered]).toEqual([...FAKE_PNG]);
    expect(launchChrome).toHaveBeenCalledTimes(2);
    expect(killed).toContain(1);
    await provider.close();
  });

  it("surfaces MissingRuntimePackageError when Chrome is not installed", async () => {
    const notInstalled = Object.assign(new Error("No Chrome installations found"), {
      code: "ERR_LAUNCHER_NOT_INSTALLED"
    });
    const provider = new BrowserProvider(
      {},
      {
        loadRenderBundle: async () => "/*bundle*/",
        launchChrome: async () => {
          throw notInstalled;
        },
        resolveChromePath: async () => undefined,
        launchRetryDelayMs: 1
      }
    );

    await expect(provider.renderModel3D({ glbBytes: FAKE_GLB })).rejects.toThrow(
      /chrome/i
    );
  });

  it("rejects empty glbBytes and propagates page JS exceptions without retrying", async () => {
    const { provider, launchChrome } = createFakeRenderHarness({
      evaluateRender: async () => ({
        exceptionDetails: {
          text: "Uncaught",
          exception: { description: "Error: invalid GLB header" }
        }
      })
    });

    await expect(
      provider.renderModel3D({ glbBytes: new Uint8Array(0) })
    ).rejects.toThrow(/empty/i);
    expect(launchChrome).not.toHaveBeenCalled();

    await expect(provider.renderModel3D({ glbBytes: FAKE_GLB })).rejects.toThrow(
      /RenderToImage \(render\): Error: invalid GLB header/
    );
    expect(launchChrome).toHaveBeenCalledTimes(1);
    await provider.close();
  });
});

const chromePath = findChrome();

describe.skipIf(!chromePath)("BrowserProvider headless Chrome integration", () => {
  afterAll(async () => {
    await closeBrowserProviderRenderer();
  });

  it("captures a real PNG screenshot of a data URL page", async () => {
    process.env.CHROME_PATH = chromePath!;
    const provider = new BrowserProvider();
    const png = await provider.screenshot({
      url: "data:text/html,<body style='background:#123456'><h1 id='t'>Hello</h1></body>",
      viewport: { width: 320, height: 240 },
      timeout: 30_000
    });

    expect(png.constructor).toBe(Uint8Array);
    expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(png.byteLength).toBeGreaterThan(200);
  }, 60_000);

  it("renders a real GLB to a PNG of the requested dimensions", async () => {
    process.env.CHROME_PATH = chromePath!;
    const provider = new BrowserProvider();
    const png = await provider.renderModel3D({
      glbBytes: createTriangleGlb(),
      width: 256,
      height: 192,
      azimuthDeg: 45,
      elevationDeg: 25,
      fovDeg: 35,
      zoom: 1,
      lighting: "studio",
      lightIntensity: 1,
      backgroundColor: "#102030",
      transparent: false
    });

    expect(png.constructor).toBe(Uint8Array);
    expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(view.getUint32(16)).toBe(256);
    expect(view.getUint32(20)).toBe(192);
    expect(png.byteLength).toBeGreaterThan(500);
  }, 120_000);
});
