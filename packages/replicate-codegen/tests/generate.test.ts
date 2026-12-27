import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateManifestFromConfigs,
  mergeModuleManifest,
  resolveManifestPath,
  type ManifestEntry
} from "../src/generate.js";
import type { ReplicateSchema } from "../src/schema-fetcher.js";
import type { ModuleConfig } from "../src/types.js";
import { imageGenerateConfig } from "../src/configs/image-generate.js";
import { videoGenerateConfig } from "../src/configs/video-generate.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

function makeManifestEntry(
  overrides: Partial<ManifestEntry> & {
    endpointId: string;
    className: string;
    moduleName: string;
  }
): ManifestEntry {
  return {
    docstring: "",
    tags: [],
    useCases: [],
    outputType: "str",
    inputFields: [],
    outputFields: [],
    enums: [],
    ...overrides
  };
}

function makeFakeSchema(modelId: string): ReplicateSchema {
  const [owner, name] = modelId.split("/");
  return {
    modelId,
    owner,
    name,
    version: "v1",
    description: `Schema for ${modelId}`,
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Prompt" }
      },
      required: ["prompt"]
    },
    outputSchema: {}
  };
}

describe("resolveManifestPath()", () => {
  it("resolves replicate-manifest.json relative to the module, independent of cwd", () => {
    const expected = resolve(
      __dirname,
      "..",
      "..",
      "replicate-nodes",
      "src",
      "replicate-manifest.json"
    );
    const originalCwd = process.cwd();
    try {
      process.chdir(tmpdir());
      expect(resolveManifestPath()).toBe(expected);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe("mergeModuleManifest() and generateManifestFromConfigs()", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "replicate-codegen-gen-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("replaces only the targeted module entries in place while preserving other modules", () => {
    const existing: ManifestEntry[] = [
      makeManifestEntry({
        endpointId: "owner/img-a",
        className: "ImgA",
        moduleName: "image-generate"
      }),
      makeManifestEntry({
        endpointId: "owner/vid-old",
        className: "VidOld",
        moduleName: "video-generate"
      }),
      makeManifestEntry({
        endpointId: "owner/txt-a",
        className: "TxtA",
        moduleName: "text-generate"
      })
    ];

    const updated: ManifestEntry[] = [
      makeManifestEntry({
        endpointId: "owner/vid-new",
        className: "VidNew",
        moduleName: "video-generate",
        outputType: "video"
      })
    ];

    const merged = mergeModuleManifest(
      existing,
      updated,
      new Set(["video-generate"])
    );

    expect(merged.map((e) => `${e.moduleName}:${e.className}`)).toEqual([
      "image-generate:ImgA",
      "video-generate:VidNew",
      "text-generate:TxtA"
    ]);
  });

  it("preserves other modules on disk when mergeExisting is enabled (--module)", async () => {
    const manifestPath = join(tempDir, "replicate-manifest.json");
    const existing: ManifestEntry[] = [
      makeManifestEntry({
        endpointId: "owner/img-1",
        className: "Img1",
        moduleName: "image-generate",
        outputType: "image"
      }),
      makeManifestEntry({
        endpointId: "owner/vid-old",
        className: "VidOld",
        moduleName: "video-generate",
        outputType: "video"
      }),
      makeManifestEntry({
        endpointId: "owner/aud-1",
        className: "Aud1",
        moduleName: "audio-speech",
        outputType: "audio"
      })
    ];
    await writeFile(manifestPath, JSON.stringify(existing, null, 2), "utf-8");

    const videoConfig: ModuleConfig = {
      configs: {
        "owner/vid-updated": {
          className: "VidUpdated",
          returnType: "video"
        }
      }
    };

    await generateManifestFromConfigs(
      [["video.generate", videoConfig]],
      manifestPath,
      true,
      true,
      {
        mergeExisting: true,
        fetcher: {
          fetchSchema: async (modelId) => makeFakeSchema(modelId)
        }
      }
    );

    const written = JSON.parse(
      await readFile(manifestPath, "utf-8")
    ) as ManifestEntry[];

    expect(written.map((e) => `${e.moduleName}:${e.className}`)).toEqual([
      "image-generate:Img1",
      "video-generate:VidUpdated",
      "audio-speech:Aud1"
    ]);
  });

  it("creates a new manifest file when mergeExisting is enabled and the file does not exist yet", async () => {
    const manifestPath = join(tempDir, "new-manifest.json");
    const videoConfig: ModuleConfig = {
      configs: {
        "owner/vid-1": { className: "Vid1", returnType: "video" }
      }
    };

    await generateManifestFromConfigs(
      [["video.generate", videoConfig]],
      manifestPath,
      true,
      true,
      {
        mergeExisting: true,
        fetcher: {
          fetchSchema: async (modelId) => makeFakeSchema(modelId)
        }
      }
    );

    const written = JSON.parse(
      await readFile(manifestPath, "utf-8")
    ) as ManifestEntry[];
    expect(written).toHaveLength(1);
    expect(written[0].className).toBe("Vid1");
  });

  it("replaces the entire manifest when mergeExisting is false (--all)", async () => {
    const manifestPath = join(tempDir, "replicate-manifest.json");
    const existing: ManifestEntry[] = [
      makeManifestEntry({
        endpointId: "owner/stale",
        className: "StaleNode",
        moduleName: "image-generate"
      })
    ];
    await writeFile(manifestPath, JSON.stringify(existing, null, 2), "utf-8");

    const videoConfig: ModuleConfig = {
      configs: {
        "owner/vid-1": { className: "Vid1", returnType: "video" }
      }
    };

    await generateManifestFromConfigs(
      [["video.generate", videoConfig]],
      manifestPath,
      true,
      true,
      {
        mergeExisting: false,
        fetcher: {
          fetchSchema: async (modelId) => makeFakeSchema(modelId)
        }
      }
    );

    const written = JSON.parse(
      await readFile(manifestPath, "utf-8")
    ) as ManifestEntry[];
    expect(written.map((e) => e.className)).toEqual(["Vid1"]);
  });
});

describe("config overrides and return types", () => {
  it("configures bria/video-erase-object mask_url as video", () => {
    const cfg = videoGenerateConfig.configs["bria/video-erase-object"];
    expect(cfg?.fieldOverrides?.mask_url?.propType).toBe("video");
    expect(cfg?.fieldOverrides?.video_url?.propType).toBe("video");
  });

  it("does not override text prompt fields as media on character-ai/ovi-i2v", () => {
    const cfg = videoGenerateConfig.configs["character-ai/ovi-i2v"];
    expect(cfg?.fieldOverrides?.image?.propType).toBe("image");
    expect(cfg?.fieldOverrides?.audio_negative_prompt).toBeUndefined();
    expect(cfg?.fieldOverrides?.video_negative_prompt).toBeUndefined();
  });

  it("configures fofr/kontext-ps1 with image returnType", () => {
    expect(videoGenerateConfig.configs["fofr/kontext-ps1"]?.returnType).toBe(
      "image"
    );
  });

  it("configures text and embedding models in image-generate with str returnType", () => {
    expect(
      imageGenerateConfig.configs["ibm-granite/granite-4.0-h-small"]?.returnType
    ).toBe("str");
    expect(
      imageGenerateConfig.configs["meta/llama-guard-4-12b"]?.returnType
    ).toBe("str");
    expect(
      imageGenerateConfig.configs["moonshotai/kimi-k2-thinking"]?.returnType
    ).toBe("str");
    expect(imageGenerateConfig.configs["openai/clip"]?.returnType).toBe("str");
  });
});
