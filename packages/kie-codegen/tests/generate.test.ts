import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateManifest, mergeManifestForModule } from "../src/generate.js";
import { pricingPaths } from "../src/kie-pricing-write.js";
import type { ModuleConfig } from "../src/types.js";
import type { KieModelPricingSummary } from "@nodetool-ai/model-pricing/kie-pricing-api";

function makeModuleConfig(
  moduleName: "image" | "audio" | "video",
  className: string,
  modelId: string
): ModuleConfig {
  return {
    moduleName,
    nodes: [
      {
        className,
        modelId,
        title: className,
        description: `${className} description`,
        outputType: moduleName,
        fields: [{ name: "prompt", type: "str", default: "" }]
      }
    ]
  };
}

function makeCatalog(): Record<string, KieModelPricingSummary> {
  return {
    "img/v1": {
      model_id: "img/v1",
      unit_price: 5,
      billing_unit: "image",
      currency: "credits",
      usd_price: 0.025,
      tier_count: 1
    },
    "img/v2": {
      model_id: "img/v2",
      unit_price: 8,
      billing_unit: "image",
      currency: "credits",
      usd_price: 0.04,
      tier_count: 1
    },
    "aud/v1": {
      model_id: "aud/v1",
      unit_price: 10,
      billing_unit: "track",
      currency: "credits",
      usd_price: 0.05,
      tier_count: 1
    },
    "vid/v1": {
      model_id: "vid/v1",
      unit_price: 20,
      billing_unit: "video",
      currency: "credits",
      usd_price: 0.1,
      tier_count: 1
    }
  };
}

describe("generateManifest", () => {
  let rootDir: string;
  let outputPath: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "kie-generate-manifest-"));
    outputPath = join(rootDir, "kie-nodes", "src", "kie-manifest.json");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(rootDir, { recursive: true, force: true });
  });

  it("preserves other modules in kie-manifest.json and pricing bundles on --module runs", async () => {
    const initialConfigs = [
      makeModuleConfig("image", "ImgV1", "img/v1"),
      makeModuleConfig("audio", "AudV1", "aud/v1"),
      makeModuleConfig("video", "VidV1", "vid/v1")
    ];

    await generateManifest({
      all: true,
      outputPath,
      configs: initialConfigs,
      fetchPricingCatalog: async () => makeCatalog(),
      writtenAt: "2026-01-01T00:00:00.000Z"
    });

    const updatedConfigs = [
      makeModuleConfig("image", "ImgV2", "img/v2"),
      makeModuleConfig("audio", "AudV1", "aud/v1"),
      makeModuleConfig("video", "VidV1", "vid/v1")
    ];

    const merged = await generateManifest({
      moduleName: "image",
      outputPath,
      configs: updatedConfigs,
      fetchPricingCatalog: async () => makeCatalog(),
      writtenAt: "2026-01-02T00:00:00.000Z"
    });

    expect(merged.map((entry) => `${entry.moduleName}:${entry.className}`)).toEqual([
      "image:ImgV2",
      "audio:AudV1",
      "video:VidV1"
    ]);

    const writtenManifest = JSON.parse(await readFile(outputPath, "utf8")) as Array<{
      moduleName: string;
      className: string;
    }>;
    expect(
      writtenManifest.map((entry) => `${entry.moduleName}:${entry.className}`)
    ).toEqual(["image:ImgV2", "audio:AudV1", "video:VidV1"]);

    const paths = pricingPaths(outputPath);
    const pricingBundle = JSON.parse(
      await readFile(paths.byNodeTypePath, "utf8")
    ) as { byNodeType: Record<string, { model_id: string }> };

    expect(Object.keys(pricingBundle.byNodeType).sort()).toEqual([
      "kie.audio.AudV1",
      "kie.image.ImgV2",
      "kie.video.VidV1"
    ]);
  });

  it("preserves existing pricing bundles on --module with --no-pricing or fetch failure", async () => {
    const configs = [
      makeModuleConfig("image", "ImgV1", "img/v1"),
      makeModuleConfig("audio", "AudV1", "aud/v1"),
      makeModuleConfig("video", "VidV1", "vid/v1")
    ];

    await generateManifest({
      all: true,
      outputPath,
      configs,
      fetchPricingCatalog: async () => makeCatalog(),
      writtenAt: "2026-01-01T00:00:00.000Z"
    });

    await generateManifest({
      moduleName: "audio",
      noPricing: true,
      outputPath,
      configs
    });

    const paths = pricingPaths(outputPath);
    const afterNoPricing = JSON.parse(
      await readFile(paths.byNodeTypePath, "utf8")
    ) as { byNodeType: Record<string, unknown> };
    expect(Object.keys(afterNoPricing.byNodeType).sort()).toEqual([
      "kie.audio.AudV1",
      "kie.image.ImgV1",
      "kie.video.VidV1"
    ]);

    await generateManifest({
      moduleName: "video",
      outputPath,
      configs,
      fetchPricingCatalog: async () => {
        throw new Error("network down");
      }
    });

    const afterFetchFailure = JSON.parse(
      await readFile(paths.byNodeTypePath, "utf8")
    ) as { byNodeType: Record<string, unknown> };
    expect(Object.keys(afterFetchFailure.byNodeType).sort()).toEqual([
      "kie.audio.AudV1",
      "kie.image.ImgV1",
      "kie.video.VidV1"
    ]);
  });

  it("inserts a missing module in canonical module order", () => {
    const imgEntry = {
      className: "Img",
      moduleName: "image",
      modelId: "img/1",
      title: "Img",
      description: "",
      outputType: "image",
      pollInterval: 1500,
      maxAttempts: 400,
      fields: []
    };
    const audEntry = {
      ...imgEntry,
      className: "Aud",
      moduleName: "audio",
      modelId: "aud/1",
      outputType: "audio"
    };
    const vidEntry = {
      ...imgEntry,
      className: "Vid",
      moduleName: "video",
      modelId: "vid/1",
      outputType: "video"
    };

    const merged = mergeManifestForModule([imgEntry, vidEntry], "audio", [
      audEntry
    ]);
    expect(merged.map((entry) => entry.moduleName)).toEqual([
      "image",
      "audio",
      "video"
    ]);
  });
});
