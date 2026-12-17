/**
 * Tests for `nodetool.model3d.RenderToImage` (issue #3532).
 *
 * The camera math and platform tagging are always tested. The headless
 * Chromium integration renders a real GLB to PNG and is skipped when no
 * Chrome/Chromium binary can be found (CHROME_PATH or well-known locations),
 * so CI environments without a browser still pass.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";

import {
  computeFraming,
  mixerTimeFor,
  orbitOffset,
  selectAnimationClips,
  selectSceneCamera,
  type Model3DRenderFrame,
  type Model3DSessionOptions
} from "../src/nodes/model3d/render3d-core.js";
import {
  closeHeadlessRenderer,
  renderGlbFramesHeadless
} from "../src/nodes/model3d/render3d-headless.js";
import { RenderToImageNode } from "../src/nodes/model3d/render.js";

// Counts Chrome launches; every launch still starts a real browser.
const chromeLaunches = vi.hoisted(() => ({ pids: [] as number[] }));
vi.mock("chrome-launcher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("chrome-launcher")>();
  return {
    ...actual,
    launch: async (...args: Parameters<typeof actual.launch>) => {
      const chrome = await actual.launch(...args);
      chromeLaunches.pids.push(chrome.pid);
      return chrome;
    }
  };
});

afterAll(() => closeHeadlessRenderer());

function pad4(length: number): number {
  return (4 - (length % 4)) % 4;
}

/** Wrap a glTF JSON chunk and its embedded binary buffer as a GLB. */
function packGlb(json: unknown, bin: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad4(jsonBytes.byteLength);
  const binPad = pad4(bin.byteLength);
  const total =
    12 + 8 + jsonBytes.byteLength + jsonPad + 8 + bin.byteLength + binPad;

  const glb = new Uint8Array(total);
  const view = new DataView(glb.buffer);
  let offset = 0;
  view.setUint32(offset, 0x46546c67, true); // "glTF"
  view.setUint32(offset + 4, 2, true);
  view.setUint32(offset + 8, total, true);
  offset += 12;
  view.setUint32(offset, jsonBytes.byteLength + jsonPad, true);
  view.setUint32(offset + 4, 0x4e4f534a, true); // "JSON"
  offset += 8;
  glb.set(jsonBytes, offset);
  glb.fill(0x20, offset + jsonBytes.byteLength, offset + jsonBytes.byteLength + jsonPad);
  offset += jsonBytes.byteLength + jsonPad;
  view.setUint32(offset, bin.byteLength + binPad, true);
  view.setUint32(offset + 4, 0x004e4942, true); // "BIN"
  offset += 8;
  glb.set(bin, offset);
  return glb;
}

/** Minimal single-triangle GLB (embedded buffer, no indices). */
function createTriangleGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const bin = new Uint8Array(positions.buffer);
  return packGlb(
    {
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
    },
    bin
  );
}

/**
 * A GLB with the same triangle and two named animations that translate it in
 * different directions over 2 s, so the same time renders differently under
 * each name. Built by hand because the repo ships no animated GLB fixture.
 */
function createAnimatedGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const times = new Float32Array([0, 2]);
  const slide = new Float32Array([0, 0, 0, 0.4, 0, 0]);
  const rise = new Float32Array([0, 0, 0, 0, 0.4, 0]);

  const bin = new Uint8Array(
    positions.byteLength + times.byteLength + slide.byteLength + rise.byteLength
  );
  let at = 0;
  const offsets: number[] = [];
  for (const part of [positions, times, slide, rise]) {
    offsets.push(at);
    bin.set(new Uint8Array(part.buffer), at);
    at += part.byteLength;
  }

  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "tri" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0]
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: 2,
        type: "SCALAR",
        min: [0],
        max: [2]
      },
      { bufferView: 2, componentType: 5126, count: 2, type: "VEC3" },
      { bufferView: 3, componentType: 5126, count: 2, type: "VEC3" }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: positions.byteLength },
      { buffer: 0, byteOffset: offsets[1], byteLength: times.byteLength },
      { buffer: 0, byteOffset: offsets[2], byteLength: slide.byteLength },
      { buffer: 0, byteOffset: offsets[3], byteLength: rise.byteLength }
    ],
    buffers: [{ byteLength: bin.byteLength }],
    animations: [
      {
        name: "slide",
        samplers: [{ input: 1, output: 2, interpolation: "LINEAR" }],
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }]
      },
      {
        name: "rise",
        samplers: [{ input: 1, output: 3, interpolation: "LINEAR" }],
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }]
      }
    ]
  };

  return packGlb(json, bin);
}

function findChrome(): string | null {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    "/opt/pw-browsers/chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    // macOS: without these the headless render silently skips on every dev
    // machine, so a break here only ever surfaces on CI.
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium"
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

describe("RenderToImage camera math", () => {
  it("fits the bounding sphere for the limiting axis", () => {
    // Square aspect: vertical fov limits.
    const square = computeFraming(1, 60, 1, 1);
    expect(square.distance).toBeCloseTo(1 / Math.sin(Math.PI / 6), 5);
    // Tall aspect (< 1): horizontal fov is narrower and limits instead.
    const tall = computeFraming(1, 60, 0.5, 1);
    expect(tall.distance).toBeGreaterThan(square.distance);
    // Zoom moves closer.
    const zoomed = computeFraming(1, 60, 1, 2);
    expect(zoomed.distance).toBeCloseTo(square.distance / 2, 5);
    expect(square.near).toBeGreaterThan(0);
    expect(square.far).toBeGreaterThan(square.distance);
  });

  it("orbits on a sphere of the requested radius", () => {
    const front = orbitOffset(0, 0, 10);
    expect(front.x).toBeCloseTo(0, 5);
    expect(front.y).toBeCloseTo(0, 5);
    expect(front.z).toBeCloseTo(10, 5);

    const side = orbitOffset(90, 0, 10);
    expect(side.x).toBeCloseTo(10, 5);
    expect(side.z).toBeCloseTo(0, 5);

    const raised = orbitOffset(45, 30, 10);
    const length = Math.hypot(raised.x, raised.y, raised.z);
    expect(length).toBeCloseTo(10, 5);
    expect(raised.y).toBeCloseTo(5, 5);
  });

  it("clamps extreme elevation instead of flipping", () => {
    const top = orbitOffset(0, 90, 10);
    expect(top.y).toBeLessThan(10);
    expect(top.y).toBeGreaterThan(9.9);
  });
});

describe("RenderToImage node metadata", () => {
  it("runs on node and browser platforms", () => {
    expect(RenderToImageNode.platforms).toContain("node");
    expect(RenderToImageNode.platforms).toContain("browser");
  });

  it("rejects non-glTF formats with a pointer to the converter", async () => {
    const node = new RenderToImageNode();
    node.model = { type: "model_3d", format: "stl", data: "AAAA" };
    await expect(node.process()).rejects.toThrow(/glb\/gltf/i);
  });

  it("rejects an empty model input", async () => {
    const node = new RenderToImageNode();
    node.model = { type: "model_3d", uri: "", data: null };
    await expect(node.process()).rejects.toThrow(/empty/i);
  });

  it("has zero static imports of render3d-headless or chrome-launcher", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../src/nodes/model3d/render.ts", import.meta.url)),
      "utf8"
    );
    expect(source).not.toMatch(/\bimport\s*\([^)]*render3d-headless/);
    expect(source).not.toMatch(/^\s*import\b.*render3d-headless/m);
    expect(source).not.toMatch(/^\s*import\b.*chrome-launcher/m);
    expect(source).not.toMatch(/\bimport\s*\([^)]*chrome-launcher/);
  });

  it("delegates rendering to context.getProvider('browser').renderModel3D when available", async () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    const renderModel3D = vi.fn(async () => fakePng);
    const getProvider = vi.fn(async (id: string) => {
      expect(id).toBe("browser");
      return { renderModel3D };
    });
    const controller = new AbortController();
    const context = {
      getProvider,
      signal: controller.signal
    } as unknown as ProcessingContext;

    const glb = createTriangleGlb();
    const node = new RenderToImageNode();
    node.model = {
      type: "model_3d",
      format: "glb",
      data: Buffer.from(glb).toString("base64")
    };
    node.width = 512;
    node.height = 384;
    node.azimuth = 60;
    node.elevation = 20;
    node.fov = 45;
    node.zoom = 1.25;
    node.lighting = "soft";
    node.light_intensity = 1.5;
    node.background_color = "#223344";
    node.transparent = true;

    const result = await node.process(context);

    expect(getProvider).toHaveBeenCalledWith("browser");
    expect(renderModel3D).toHaveBeenCalledOnce();
    const [callArgs] = renderModel3D.mock.calls[0] as unknown as [
      {
        glbBytes: Uint8Array;
        width: number;
        height: number;
        azimuthDeg: number;
        elevationDeg: number;
        fovDeg: number;
        zoom: number;
        lighting: string;
        lightIntensity: number;
        backgroundColor: string;
        transparent: boolean;
        signal?: AbortSignal;
      }
    ];
    expect([...callArgs.glbBytes]).toEqual([...glb]);
    expect(callArgs.width).toBe(512);
    expect(callArgs.height).toBe(384);
    expect(callArgs.azimuthDeg).toBe(60);
    expect(callArgs.elevationDeg).toBe(20);
    expect(callArgs.fovDeg).toBe(45);
    expect(callArgs.zoom).toBe(1.25);
    expect(callArgs.lighting).toBe("soft");
    expect(callArgs.lightIntensity).toBe(1.5);
    expect(callArgs.backgroundColor).toBe("#223344");
    expect(callArgs.transparent).toBe(true);
    expect(callArgs.signal).toBe(controller.signal);

    expect(result).toEqual({
      output: {
        type: "image",
        uri: "",
        asset_id: null,
        data: Buffer.from(fakePng).toString("base64")
      }
    });
  });

  it("propagates browser provider renderModel3D errors without falling back", async () => {
    const renderModel3D = vi.fn(async () => {
      throw new Error("RenderToImage (render): invalid mesh");
    });
    const context = {
      getProvider: vi.fn(async () => ({ renderModel3D }))
    } as unknown as ProcessingContext;

    const node = new RenderToImageNode();
    node.model = {
      type: "model_3d",
      format: "glb",
      data: Buffer.from(createTriangleGlb()).toString("base64")
    };

    await expect(node.process(context)).rejects.toThrow(
      "RenderToImage (render): invalid mesh"
    );
    expect(renderModel3D).toHaveBeenCalledOnce();
  });
});

describe("mixerTimeFor", () => {
  it("starts at zero", () => {
    expect(mixerTimeFor(0, 2, true)).toBe(0);
    expect(mixerTimeFor(0, 2, false)).toBe(0);
  });

  it("wraps past the end when looping", () => {
    expect(mixerTimeFor(5, 2, true)).toBeCloseTo(1, 10);
    expect(mixerTimeFor(2.5, 2, true)).toBeCloseTo(0.5, 10);
    // A negative time (a reversed remap that ran past the start) wraps too.
    expect(mixerTimeFor(-0.5, 2, true)).toBeCloseTo(1.5, 10);
  });

  it("clamps past the end when not looping", () => {
    expect(mixerTimeFor(5, 2, false)).toBe(2);
    expect(mixerTimeFor(-1, 2, false)).toBe(0);
  });

  it("splits at exactly the duration", () => {
    // Looping starts the next cycle; holding stays on the last frame.
    expect(mixerTimeFor(2, 2, true)).toBe(0);
    expect(mixerTimeFor(2, 2, false)).toBe(2);
  });

  it("maps every time to zero for a model with no animation", () => {
    expect(mixerTimeFor(3, 0, true)).toBe(0);
    expect(mixerTimeFor(3, 0, false)).toBe(0);
  });
});

describe("session selection", () => {
  const clips = [{ name: "slide" }, { name: "rise" }];
  const cameras = [{ name: "hero" }, { name: "top" }];

  it("plays every animation when no name is given", () => {
    expect(selectAnimationClips(clips)).toEqual(clips);
    expect(selectAnimationClips(clips, "rise")).toEqual([{ name: "rise" }]);
  });

  it("names the available animations for an unknown clip", () => {
    expect(() => selectAnimationClips(clips, "spin")).toThrow(
      /available animations: slide, rise/
    );
    expect(() => selectAnimationClips([], "spin")).toThrow(/no animations/);
  });

  it("takes the first glTF camera when no name is given", () => {
    expect(selectSceneCamera(cameras)).toEqual({ name: "hero" });
    expect(selectSceneCamera(cameras, "top")).toEqual({ name: "top" });
  });

  it("names the available cameras for an unknown scene camera", () => {
    expect(() => selectSceneCamera(cameras, "drone")).toThrow(
      /available cameras: hero, top/
    );
    expect(() => selectSceneCamera([], "drone")).toThrow(/no cameras/);
  });

  it("matches the glTF node name the loader rewrote", () => {
    // GLTFLoader loads "Camera 2" as "Camera_2" and keeps the original in
    // userData.name. A second node of the same name gets a numeric suffix.
    const loaded = [
      { name: "Camera", userData: { name: "Camera" } },
      { name: "Camera_2", userData: { name: "Camera 2" } },
      { name: "wide_shot" }
    ];
    expect(selectSceneCamera(loaded, "Camera 2")).toBe(loaded[1]);
    expect(selectSceneCamera(loaded, "Camera_2")).toBe(loaded[1]);
    // A name kept only on the glTF camera definition has no userData.name.
    expect(selectSceneCamera(loaded, "wide shot")).toBe(loaded[2]);
    expect(() => selectSceneCamera(loaded, "drone")).toThrow(
      /available cameras: Camera, Camera 2, wide_shot/
    );
  });
});

const chromePath = findChrome();

describe.skipIf(!chromePath)("RenderToImage headless render", () => {
  it("renders a GLB to a PNG of the requested size", async () => {
    process.env.CHROME_PATH = chromePath!;
    const node = new RenderToImageNode();
    node.model = {
      type: "model_3d",
      format: "glb",
      data: Buffer.from(createTriangleGlb()).toString("base64")
    };
    node.width = 320;
    node.height = 240;
    node.transparent = false;
    node.background_color = "#102030";

    const result = await node.process();
    const output = result.output as { type: string; data: string };
    expect(output.type).toBe("image");

    const png = new Uint8Array(Buffer.from(output.data, "base64"));
    expect([...png.slice(0, 4)]).toEqual(PNG_SIGNATURE);
    expect(pngSize(png)).toEqual({ width: 320, height: 240 });
    // A real render of a lit triangle on a colored background is never a
    // near-empty PNG.
    expect(png.byteLength).toBeGreaterThan(500);
  }, 120_000);
});

function sessionOptions(
  animation: Model3DSessionOptions["animation"]
): Model3DSessionOptions {
  return {
    lighting: "flat",
    lightIntensity: 1,
    background: { transparent: false, color: "#102030" },
    animation
  };
}

function frameAt(timeSec: number): Model3DRenderFrame {
  return {
    timeSec,
    width: 160,
    height: 120,
    camera: {
      mode: "orbit",
      azimuthDeg: 0,
      elevationDeg: 0,
      fovDeg: 35,
      zoom: 1
    }
  };
}

function samePng(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

describe.skipIf(!chromePath)("Model3D render session, headless", () => {
  const glb = createAnimatedGlb();

  it("draws a different picture for each named animation at the same time", async () => {
    process.env.CHROME_PATH = chromePath!;
    const [slide] = await renderGlbFramesHeadless(
      glb,
      sessionOptions({ clipName: "slide", loop: true, speed: 1 }),
      [frameAt(1)]
    );
    const [rise] = await renderGlbFramesHeadless(
      glb,
      sessionOptions({ clipName: "rise", loop: true, speed: 1 }),
      [frameAt(1)]
    );
    expect([...slide.slice(0, 4)]).toEqual(PNG_SIGNATURE);
    expect(samePng(slide, rise)).toBe(false);
  }, 180_000);

  it("holds the last frame past the end when loop is off", async () => {
    process.env.CHROME_PATH = chromePath!;
    // The clip is 2 s long: 3 s is 1.5x its duration.
    const [past, last, middle] = await renderGlbFramesHeadless(
      glb,
      sessionOptions({ clipName: "slide", loop: false, speed: 1 }),
      [frameAt(3), frameAt(2), frameAt(1)]
    );
    expect(samePng(past, last)).toBe(true);
    expect(samePng(past, middle)).toBe(false);
  }, 180_000);

  it("renders a time the same whatever was rendered before it", async () => {
    process.env.CHROME_PATH = chromePath!;
    // t = 5 wraps to 1 s; the two t = 0.2 frames bracket it, so an equal pair
    // can only come from an absolute `setTime`.
    const [first, wrapped, again] = await renderGlbFramesHeadless(
      glb,
      sessionOptions({ clipName: "slide", loop: true, speed: 1 }),
      [frameAt(0.2), frameAt(5), frameAt(0.2)]
    );
    expect(samePng(first, again)).toBe(true);
    expect(samePng(first, wrapped)).toBe(false);
  }, 180_000);
});

// Launching Chrome and drawing its first SwiftShader frame took seconds, and a
// browser per call paid that on every render.
describe.skipIf(!chromePath)("headless render browser reuse", () => {
  const glb = createTriangleGlb();
  const render = () =>
    renderGlbFramesHeadless(glb, sessionOptions({ loop: false, speed: 1 }), [
      frameAt(0)
    ]);

  it("renders again on the browser the last render launched", async () => {
    process.env.CHROME_PATH = chromePath!;
    await closeHeadlessRenderer();
    chromeLaunches.pids.length = 0;

    const [first] = await render();
    const [second] = await render();

    expect(chromeLaunches.pids).toHaveLength(1);
    expect(samePng(first, second)).toBe(true);
  }, 180_000);

  it("launches a new browser after the shared one closes", async () => {
    process.env.CHROME_PATH = chromePath!;
    await render();
    await closeHeadlessRenderer();
    chromeLaunches.pids.length = 0;

    await render();

    expect(chromeLaunches.pids).toHaveLength(1);
  }, 180_000);

  // The browser closes after a minute idle. Until then it must not hold the
  // event loop, or every CLI run would wait that minute before it exits.
  it("lets the process exit while the shared browser is idle", async () => {
    const headless = fileURLToPath(
      new URL("../src/nodes/model3d/render3d-headless.ts", import.meta.url)
    );
    const script = `
      const { renderGlbFramesHeadless } = await import(${JSON.stringify(headless)});
      const glb = new Uint8Array(${JSON.stringify([...glb])});
      await renderGlbFramesHeadless(glb, ${JSON.stringify(
        sessionOptions({ loop: false, speed: 1 })
      )}, [${JSON.stringify(frameAt(0))}]);
    `;
    const started = Date.now();
    await new Promise<void>((resolve, reject) =>
      execFile(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", script],
        { env: { ...process.env, CHROME_PATH: chromePath! }, timeout: 50_000 },
        (error) => (error ? reject(error) : resolve())
      )
    );
    expect(Date.now() - started).toBeLessThan(50_000);
  }, 60_000);

  it("recovers when the shared browser died while idle", async () => {
    process.env.CHROME_PATH = chromePath!;
    await closeHeadlessRenderer();
    chromeLaunches.pids.length = 0;
    await render();
    const [pid] = chromeLaunches.pids;
    process.kill(pid, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 500));

    const [png] = await render();

    expect([...png.slice(0, 4)]).toEqual(PNG_SIGNATURE);
    expect(chromeLaunches.pids.at(-1)).not.toBe(pid);
  }, 180_000);
});
