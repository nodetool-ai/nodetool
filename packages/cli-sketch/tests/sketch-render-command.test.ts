/**
 * `nodetool sketch render` (src/commands/sketch-render.ts): registration, flag
 * parsing, and a render of a real document file written to disk.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { encodeSketchLayerData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import { registerSketchCommands } from "../src/commands/sketch.js";
import {
  createLocalAssetPathLookup,
  defaultOutputPath,
  parseDimension,
  registerSketchRenderCommand,
  runSketchRender
} from "../src/commands/sketch-render.js";

// The CLI suite stubs @nodetool-ai/runtime; the renderer needs only its canvas loader.
vi.mock("@nodetool-ai/runtime", () => ({
  loadCanvas: () => import("@napi-rs/canvas")
}));

function redLayerDocument() {
  const canvas = createCanvas(8, 8);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ff0000";
  ctx.fillRect(0, 0, 8, 8);
  const bounds = { x: 4, y: 4, width: 8, height: 8 };
  return {
    name: "Red Square",
    document: {
      sketch: {
        version: 1,
        canvas: { width: 16, height: 16, backgroundColor: "#ffffff" },
        layers: [
          {
            id: "red",
            name: "Red",
            type: "raster",
            visible: true,
            opacity: 1,
            blendMode: "normal",
            data: encodeSketchLayerData(
              `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`,
              bounds
            ),
            transform: { kind: "affine", x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
            contentBounds: bounds
          }
        ],
        activeLayerId: "red",
        maskLayerId: null
      },
      layerBindings: []
    }
  };
}

const noRows = async () => null;

describe("sketch render registration", () => {
  it("registers render with its output options", () => {
    const program = new Command();
    registerSketchCommands(program);
    const sketch = program.commands.find((c) => c.name() === "sketch");
    const render = sketch?.commands.find((c) => c.name() === "render");
    expect(render?.options.map((o) => o.long)).toEqual(
      expect.arrayContaining([
        "--out",
        "--format",
        "--width",
        "--height",
        "--background",
        "--layer",
        "--mask",
        "--json"
      ])
    );
  });
});

describe("parseDimension and defaultOutputPath", () => {
  it("normalizes long labels with hyphen edges", () => {
    const edge = "-".repeat(100_000);
    expect(defaultOutputPath("x.json", "png", `${edge}Poster${edge}`)).toBe("poster.png");
  });
  it("takes a positive whole number and refuses anything else", () => {
    expect(parseDimension("width", undefined)).toBeUndefined();
    expect(parseDimension("width", "512")).toBe(512);
    expect(() => parseDimension("width", "0")).toThrow(/--width/);
    expect(() => parseDimension("height", "1.5")).toThrow(/--height/);
  });

  it("names the output after the sketch", () => {
    expect(defaultOutputPath("x.json", "png", "Spring Poster!")).toBe("spring-poster.png");
    expect(defaultOutputPath("dir/my_sketch.json", "psd", undefined)).toBe("my-sketch.psd");
  });
});

describe("runSketchRender", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sketch-render-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("renders a document file to the PNG the editor exports", async () => {
    const file = path.join(dir, "sketch.json");
    writeFileSync(file, JSON.stringify(redLayerDocument()));
    const out = path.join(dir, "out.png");
    const report = await runSketchRender(file, { out, width: "32" }, { loadDocument: noRows });
    expect(report).toMatchObject({
      target: { kind: "file", name: "Red Square" },
      out,
      format: "png",
      width: 32,
      height: 32,
      canvas_width: 16,
      layers: [{ id: "red", drawn: true }]
    });
    const image = await loadImage(readFileSync(out));
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    // The square sits at (4, 4)–(12, 12) on the 16 px canvas: (8, 8)–(24, 24) at 2×.
    expect(Array.from(ctx.getImageData(16, 16, 1, 1).data)).toEqual([255, 0, 0, 255]);
    expect(ctx.getImageData(2, 2, 1, 1).data[3]).toBe(0);
  });

  it("writes a PSD and reads a row through the loader", async () => {
    const out = path.join(dir, "out.psd");
    const doc = redLayerDocument();
    const report = await runSketchRender(
      "row-1",
      { out, format: "psd" },
      {
        loadDocument: async (id) =>
          id === "row-1" ? { id, name: doc.name, document: JSON.stringify(doc.document) } : null
      }
    );
    expect(report).toMatchObject({ target: { kind: "id", ref: "row-1" }, format: "psd" });
    expect(readFileSync(out).subarray(0, 4).toString("latin1")).toBe("8BPS");
  });

  it("writes a PSD when --out names a .psd file and --format is not given", async () => {
    const file = path.join(dir, "sketch.json");
    writeFileSync(file, JSON.stringify(redLayerDocument()));
    const out = path.join(dir, "layers.PSD");
    const report = await runSketchRender(file, { out }, { loadDocument: noRows });
    expect(report.format).toBe("psd");
    expect(readFileSync(out).subarray(0, 4).toString("latin1")).toBe("8BPS");
  });

  it("refuses an --out extension that disagrees with --format", async () => {
    await expect(
      runSketchRender("x", { out: "a.png", format: "psd" }, { loadDocument: noRows })
    ).rejects.toThrow("--out a.png names a .png file, but --format is psd.");
  });

  it("refuses an unknown format", async () => {
    await expect(
      runSketchRender("x", { format: "gif" }, { loadDocument: noRows })
    ).rejects.toThrow(/png or psd/);
  });

  it("creates missing parent directories for nested --out paths", async () => {
    const file = path.join(dir, "sketch.json");
    writeFileSync(file, JSON.stringify(redLayerDocument()));
    const out = path.join(dir, "nested", "exports", "poster.png");
    const report = await runSketchRender(file, { out }, { loadDocument: noRows });
    expect(report.out).toBe(out);
    expect(readFileSync(out).length).toBeGreaterThan(0);
  });

  it("refuses an empty or whitespace-only --out path before rendering", async () => {
    const loadDocument = vi.fn(noRows);
    await expect(
      runSketchRender("missing-id", { out: "" }, { loadDocument })
    ).rejects.toThrow("--out must be a non-empty file path.");
    await expect(
      runSketchRender("missing-id", { out: "   " }, { loadDocument })
    ).rejects.toThrow("--out must be a non-empty file path.");
    expect(loadDocument).not.toHaveBeenCalled();
  });
});

describe("createLocalAssetPathLookup", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sketch-asset-lookup-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const fullId = "abcdef1234567890abcdef1234567890";
  const shortId = fullId.slice(0, 12);

  it("resolves a project-folder asset by full and 12-char short id", async () => {
    const projectFile = path.join(dir, "hero.png");
    writeFileSync(projectFile, "png");
    const lookup = createLocalAssetPathLookup({
      findAsset: async (owner, id) =>
        owner === "1" && (id === fullId || id === shortId)
          ? {
              id: fullId,
              user_id: "1",
              project_id: "personal:1",
              content_type: "image/png",
              workspace_path: "Generated/hero.png",
              external_path: null,
              metadata: null
            }
          : null,
      resolveProjectFile: async () => projectFile
    });

    expect(await lookup(`1/${fullId}.png`)).toBe(projectFile);
    expect(await lookup(`1/${shortId}.png`)).toBe(projectFile);
    expect(await lookup(`1/${shortId}`)).toBe(projectFile);
    expect(await lookup(`1/${fullId}.jpg`)).toBeNull();
    expect(await lookup(`temp/${fullId}.png`)).toBeNull();
    expect(await lookup(`assets/${fullId}.png`)).toBeNull();
  });

  it("skips project-folder assets marked offline", async () => {
    const resolveProjectFile = vi.fn(async () => path.join(dir, "hero.png"));
    const lookup = createLocalAssetPathLookup({
      findAsset: async () => ({
        id: fullId,
        user_id: "1",
        project_id: "personal:1",
        content_type: "image/png",
        workspace_path: "Generated/hero.png",
        external_path: null,
        metadata: { workspace_offline: true }
      }),
      resolveProjectFile
    });

    expect(await lookup(`1/${fullId}.png`)).toBeNull();
    expect(resolveProjectFile).not.toHaveBeenCalled();
  });

  it("resolves a verified external file for full ids and rejects stale or short-id lookups", async () => {
    const extFile = path.join(dir, "linked.png");
    writeFileSync(extFile, "hello-png");
    const info = statSync(extFile);

    const lookup = createLocalAssetPathLookup({
      findAsset: async (owner, id) =>
        owner === "1" && (id === fullId || id === shortId)
          ? {
              id: fullId,
              user_id: "1",
              project_id: "personal:1",
              content_type: "image/png",
              workspace_path: null,
              external_path: extFile,
              metadata: {
                external_size: info.size,
                external_mtime: Math.trunc(info.mtimeMs)
              }
            }
          : null,
      resolveProjectFile: async () => null
    });

    expect(await lookup(`1/${fullId}.png`)).toBe(extFile);
    expect(await lookup(`1/${shortId}.png`)).toBeNull();

    const staleLookup = createLocalAssetPathLookup({
      findAsset: async () => ({
        id: fullId,
        user_id: "1",
        project_id: "personal:1",
        content_type: "image/png",
        workspace_path: null,
        external_path: extFile,
        metadata: { external_size: info.size + 1 }
      }),
      resolveProjectFile: async () => null
    });
    expect(await staleLookup(`1/${fullId}.png`)).toBeNull();
  });
});

describe("registerSketchRenderCommand DB lifecycle", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sketch-render-action-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("closes doc and image DB handles before process.exit on success and failure", async () => {
    const events: string[] = [];
    const file = path.join(dir, "sketch.json");
    writeFileSync(file, JSON.stringify(redLayerDocument()));
    const out = path.join(dir, "out.png");

    const runAction = async (args: string[]) => {
      events.length = 0;
      const program = new Command();
      const sketch = program.command("sketch");
      registerSketchRenderCommand(
        sketch,
        () => ({
          loadDocument: async () => null,
          closeDb: async () => {
            events.push("closeDocDb");
          }
        }),
        () => ({
          loadImageBytes: async () => new Uint8Array(),
          closeDb: async () => {
            events.push("closeImageDb");
          }
        })
      );
      const origExit = process.exit;
      const origLog = console.log;
      const origErr = console.error;
      console.log = () => {};
      console.error = () => {};
      process.exit = ((code?: number) => {
        events.push(`exit:${code ?? 0}`);
        throw new Error(`__EXIT__${code ?? 0}`);
      }) as typeof process.exit;
      try {
        await program.parseAsync(["node", "cli", "sketch", "render", ...args]);
      } catch (e) {
        if (!(e instanceof Error) || !e.message.startsWith("__EXIT__")) throw e;
      } finally {
        process.exit = origExit;
        console.log = origLog;
        console.error = origErr;
      }
    };

    await runAction([file, "--out", out]);
    expect(events).toEqual(["closeDocDb", "closeImageDb", "exit:0"]);

    await runAction(["missing-sketch-id", "--out", out]);
    expect(events).toEqual(["closeDocDb", "closeImageDb", "exit:1"]);
  });

  it("configures localImageLoader with package assets dir, externalPathLookup, and closeDb", async () => {
    const events: string[] = [];
    let capturedContextOpts: Record<string, unknown> | undefined;
    let capturedStorageOpts: Record<string, unknown> | undefined;

    vi.doMock("@nodetool-ai/cli-local/local-db", () => ({
      setupLocalDb: async () => {
        events.push("setupLocalDb");
      },
      closeLocalDb: async () => {
        events.push("closeLocalDb");
      }
    }));
    vi.doMock("@nodetool-ai/cli-common/package-assets", () => ({
      checkoutPackageAssetsDir: () => "/fake/package-assets"
    }));
    vi.doMock("@nodetool-ai/storage", () => ({
      FileStorageAdapter: class {
        constructor(_root: string, opts?: Record<string, unknown>) {
          capturedStorageOpts = opts;
        }
      }
    }));
    vi.doMock("@nodetool-ai/runtime", () => ({
      loadCanvas: () => import("@napi-rs/canvas"),
      ProcessingContext: class {
        constructor(opts: Record<string, unknown>) {
          capturedContextOpts = opts;
        }
      },
      loadMediaRefBytes: async () => new Uint8Array([1, 2, 3])
    }));

    const prevEnv = process.env["NODETOOL_PACKAGE_ASSETS_DIR"];
    delete process.env["NODETOOL_PACKAGE_ASSETS_DIR"];
    try {
      const { localImageLoader } = await import("../src/commands/sketch-render.js");
      const loader = localImageLoader();
      // Closing before any non-data URI is loaded should not touch the DB.
      await loader.closeDb();
      expect(events).toEqual([]);

      const bytes = await loader.loadImageBytes("package://core/sample.png");
      expect(Array.from(bytes)).toEqual([1, 2, 3]);
      expect(capturedContextOpts?.["environment"]).toEqual({
        NODETOOL_PACKAGE_ASSETS_DIR: "/fake/package-assets"
      });
      expect(typeof capturedStorageOpts?.["externalPathLookup"]).toBe("function");

      await loader.closeDb();
      expect(events).toEqual(["setupLocalDb", "closeLocalDb"]);
    } finally {
      if (prevEnv !== undefined) {
        process.env["NODETOOL_PACKAGE_ASSETS_DIR"] = prevEnv;
      }
      vi.doUnmock("@nodetool-ai/cli-local/local-db");
      vi.doUnmock("@nodetool-ai/cli-common/package-assets");
      vi.doUnmock("@nodetool-ai/storage");
      vi.doUnmock("@nodetool-ai/runtime");
    }
  });
});
