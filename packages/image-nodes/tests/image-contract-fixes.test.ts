// CanvasResize pads/crops on the GPU shader pool — load the SwiftShader ICD so
// a CPU WebGPU device is available in CI.
import "../../gpu/tests/setup/swiftshaderIcd.js";
import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  SaveImageNode,
  CanvasResizeNode,
  LoadImageAssetsNode
} from "../src/nodes/image.js";

async function makeTestImage(
  w = 4,
  h = 4,
  r = 128,
  g = 64,
  b = 32
): Promise<Record<string, unknown>> {
  const buf = await sharp({
    create: { width: w, height: h, channels: 3, background: { r, g, b } }
  })
    .png()
    .toBuffer();
  return {
    type: "image",
    data: buf.toString("base64"),
    uri: "",
    width: w,
    height: h
  };
}

describe("SaveImageNode output contract", () => {
  it("returns an image-typed output plus the path string", async () => {
    const dir = await mkdtemp(join(tmpdir(), "save-image-test-"));
    try {
      const node = new SaveImageNode();
      node.assign({
        image: await makeTestImage(6, 6, 10, 20, 30),
        folder: dir,
        filename: "out.png",
        overwrite: true
      });
      const result = await node.process();

      // path is a plain string pointing at the written file.
      const path = result.path as string;
      expect(typeof path).toBe("string");
      expect(path).toBe(join(dir, "out.png"));
      const onDisk = await readFile(path);
      expect(onDisk.length).toBeGreaterThan(0);

      // output is a proper image ref (not the bare path string): carries bytes,
      // a file:// uri, mime, and dimensions — mirroring LoadImageFile.
      const output = result.output as Record<string, unknown>;
      expect(output.type).toBe("image");
      expect(typeof output.data).toBe("string");
      expect(output.uri).toBe(`file://${path}`);
      expect(output.mimeType).toBe("image/png");
      expect(output.width).toBe(6);
      expect(output.height).toBe(6);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("CanvasResizeNode fixed mode smaller than source", () => {
  it("crops centrally so the output is exactly the requested dimensions", async () => {
    const node = new CanvasResizeNode();
    node.assign({
      image: await makeTestImage(20, 20, 255, 0, 0),
      mode: "fixed",
      width: 8,
      height: 8
    });
    const result = await node.process();
    const output = result.output as Record<string, unknown>;
    expect(output.width).toBe(8);
    expect(output.height).toBe(8);
  });

  it("crops one axis and pads the other when the canvas is mixed", async () => {
    const node = new CanvasResizeNode();
    node.assign({
      image: await makeTestImage(20, 4, 0, 255, 0),
      mode: "fixed",
      width: 8, // smaller than source width (crop)
      height: 12 // larger than source height (pad)
    });
    const result = await node.process();
    const output = result.output as Record<string, unknown>;
    expect(output.width).toBe(8);
    expect(output.height).toBe(12);
  });
});

describe("LoadImageAssetsNode output contract", () => {
  it("emits declared name (basename) instead of undeclared path on process() and genProcess()", async () => {
    const dir = await mkdtemp(join(tmpdir(), "load-image-assets-test-"));
    try {
      const pngA = await sharp({
        create: { width: 4, height: 4, channels: 3, background: { r: 255, g: 0, b: 0 } }
      })
        .png()
        .toBuffer();
      const pngB = await sharp({
        create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 255 } }
      })
        .png()
        .toBuffer();
      await writeFile(join(dir, "alpha.png"), pngA);
      await writeFile(join(dir, "beta.png"), pngB);

      const node = new LoadImageAssetsNode();
      node.assign({
        folder: {
          type: "folder",
          uri: `file://${dir}`,
          asset_id: null,
          data: null,
          metadata: null
        }
      });

      const buffered = await node.process();
      expect(["alpha.png", "beta.png"]).toContain(buffered.name);
      expect("path" in buffered).toBe(false);
      expect(Array.isArray(buffered.images)).toBe(true);
      expect(buffered.images as unknown[]).toHaveLength(2);

      const streamed: Array<Record<string, unknown>> = [];
      for await (const chunk of node.genProcess()) {
        streamed.push(chunk);
      }
      expect(streamed).toHaveLength(3);
      const itemChunks = streamed.slice(0, 2);
      const streamedNames = itemChunks.map((c) => c.name).sort();
      expect(streamedNames).toEqual(["alpha.png", "beta.png"]);
      for (const chunk of itemChunks) {
        expect("path" in chunk).toBe(false);
        expect(chunk.image).toBeDefined();
      }
      expect(streamed[2]).toEqual({ images: expect.any(Array) });
      expect(streamed[2].images as unknown[]).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns empty name when the folder contains no images", async () => {
    const dir = await mkdtemp(join(tmpdir(), "load-image-assets-empty-"));
    try {
      const node = new LoadImageAssetsNode();
      node.assign({
        folder: {
          type: "folder",
          uri: `file://${dir}`,
          asset_id: null,
          data: null,
          metadata: null
        }
      });
      const result = await node.process();
      expect(result.name).toBe("");
      expect("path" in result).toBe(false);
      expect(result.images).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
