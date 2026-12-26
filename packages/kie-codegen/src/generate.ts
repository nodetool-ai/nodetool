#!/usr/bin/env tsx
/**
 * CLI entry point for generating Kie.ai manifest JSON.
 *
 * Usage:
 *   tsx src/generate.ts --all
 *   tsx src/generate.ts --module image
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModuleConfig } from "./types.js";
import { MODULE_NAMES } from "./config-writer.js";
import { configToManifest, type ManifestEntry } from "./manifest.js";
import { generateKieConfigs } from "./generate-configs.js";
import {
  fetchKiePricingCatalog,
  type KieModelPricingSummary,
} from "@nodetool-ai/model-pricing/kie-pricing-api";
import {
  buildKiePricingBundles,
  pricingPaths,
  writeEmptyKiePricingBundles,
  writeKiePricingBundles,
  type KiePricingBundles,
} from "./kie-pricing-write.js";

export interface GenerateManifestOptions {
  all?: boolean;
  moduleName?: string | null;
  refreshConfigs?: boolean;
  noPricing?: boolean;
  outputPath?: string;
  configs?: ModuleConfig[];
  fetchPricingCatalog?: () => Promise<Record<string, KieModelPricingSummary>>;
  writtenAt?: string;
}

async function loadConfigs(): Promise<ModuleConfig[]> {
  const { imageConfig } = await import("./configs/image.js");
  const { audioConfig } = await import("./configs/audio.js");
  const { videoConfig } = await import("./configs/video.js");
  return [imageConfig, audioConfig, videoConfig];
}

export function mergeManifestForModule(
  existing: readonly ManifestEntry[],
  moduleName: string,
  updatedEntries: readonly ManifestEntry[],
): ManifestEntry[] {
  const firstIndex = existing.findIndex(
    (entry) => entry.moduleName === moduleName,
  );
  const remaining = existing.filter((entry) => entry.moduleName !== moduleName);

  if (firstIndex >= 0) {
    return [
      ...remaining.slice(0, firstIndex),
      ...updatedEntries,
      ...remaining.slice(firstIndex),
    ];
  }

  const targetOrder = MODULE_NAMES.findIndex((name) => name === moduleName);
  if (targetOrder >= 0) {
    const insertAt = remaining.findIndex((entry) => {
      const order = MODULE_NAMES.findIndex((name) => name === entry.moduleName);
      return order > targetOrder;
    });
    if (insertAt >= 0) {
      return [
        ...remaining.slice(0, insertAt),
        ...updatedEntries,
        ...remaining.slice(insertAt),
      ];
    }
  }

  return [...remaining, ...updatedEntries];
}

function readExistingManifest(outputPath: string): ManifestEntry[] {
  if (!existsSync(outputPath)) {
    return [];
  }
  const raw = readFileSync(outputPath, "utf8");
  // SAFETY: `kie-manifest.json` is written by this generator as a JSON array of ManifestEntry objects.
  const parsed = JSON.parse(raw) as ManifestEntry[];
  return Array.isArray(parsed) ? parsed : [];
}

function mergeExistingPricingBundle(
  bundles: KiePricingBundles,
  byNodeTypePath: string,
  moduleName: string,
): KiePricingBundles {
  if (!existsSync(byNodeTypePath)) {
    return bundles;
  }
  const raw = readFileSync(byNodeTypePath, "utf8");
  // SAFETY: `kie-node-type-pricing.json` is written by `writeKiePricingBundles` with `byNodeType` entries.
  const existing = JSON.parse(raw) as KiePricingBundles["byNodeType"];
  const prefix = `kie.${moduleName}.`;
  const mergedByNodeType: KiePricingBundles["byNodeType"]["byNodeType"] = {};
  for (const [nodeType, entry] of Object.entries(existing.byNodeType ?? {})) {
    if (!nodeType.startsWith(prefix)) {
      mergedByNodeType[nodeType] = entry;
    }
  }
  for (const [nodeType, entry] of Object.entries(bundles.byNodeType.byNodeType)) {
    mergedByNodeType[nodeType] = entry;
  }
  return {
    ...bundles,
    byNodeType: {
      ...bundles.byNodeType,
      byNodeType: mergedByNodeType,
    },
  };
}

export async function generateManifest(
  options: GenerateManifestOptions,
): Promise<ManifestEntry[]> {
  const isAll = options.all ?? false;
  const moduleName = options.moduleName ?? null;
  const refreshConfigs = options.refreshConfigs ?? false;
  const noPricing = options.noPricing ?? false;

  if (!isAll && !moduleName) {
    throw new Error("Usage: --module <name> | --all");
  }

  if (refreshConfigs) {
    await generateKieConfigs();
  }

  const outputPath =
    options.outputPath ??
    join(process.cwd(), "..", "kie-nodes", "src", "kie-manifest.json");

  const allConfigs = options.configs ?? (await loadConfigs());
  const configs = isAll
    ? allConfigs
    : allConfigs.filter((c) => c.moduleName === moduleName);

  if (configs.length === 0) {
    throw new Error(`No config found for module: ${moduleName}`);
  }

  const updatedEntries: ManifestEntry[] = [];
  for (const config of configs) {
    const entries = configToManifest(config);
    updatedEntries.push(...entries);
    console.log(`${config.moduleName}: ${entries.length} nodes`);
  }

  const manifest = isAll
    ? updatedEntries
    : mergeManifestForModule(
        readExistingManifest(outputPath),
        moduleName!,
        updatedEntries,
      );

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(manifest, null, 2), "utf8");
  console.log(`\nWrote ${manifest.length} nodes to ${outputPath}`);

  const paths = pricingPaths(outputPath);
  const pricingExists =
    existsSync(paths.byNodeTypePath) && existsSync(paths.catalogPath);

  if (noPricing) {
    if (isAll || !pricingExists) {
      await writeEmptyKiePricingBundles(paths);
      console.log("Wrote empty KIE pricing bundles (--no-pricing)");
    } else {
      console.log(
        `Preserved existing KIE pricing bundles for --module ${moduleName} (--no-pricing)`,
      );
    }
  } else {
    const fetchCatalog = options.fetchPricingCatalog ?? fetchKiePricingCatalog;
    try {
      console.log("Fetching kie.ai model pricing catalog…");
      const catalog = await fetchCatalog();
      const rawBundles = buildKiePricingBundles(
        manifest,
        catalog,
        options.writtenAt ?? new Date().toISOString(),
      );
      const bundles = isAll
        ? rawBundles
        : mergeExistingPricingBundle(rawBundles, paths.byNodeTypePath, moduleName!);
      await writeKiePricingBundles(bundles, paths);
      const matched = Object.keys(bundles.byNodeType.byNodeType).length;
      console.log(
        `Wrote KIE pricing bundles (${matched}/${manifest.length} nodes matched, ${Object.keys(catalog).length} models in catalog)`,
      );
    } catch (err) {
      if (isAll || !pricingExists) {
        console.warn("KIE pricing fetch failed — writing empty bundles:", err);
        await writeEmptyKiePricingBundles(paths);
      } else {
        console.warn(
          `KIE pricing fetch failed — preserving existing bundles for --module ${moduleName}:`,
          err,
        );
      }
    }
  }

  return manifest;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const moduleArg = args.indexOf("--module");
  const isAll = args.includes("--all");
  const refreshConfigs = args.includes("--refresh-configs");
  const noPricing = args.includes("--no-pricing");
  const moduleName = moduleArg >= 0 ? args[moduleArg + 1] : null;

  await generateManifest({
    all: isAll,
    moduleName,
    refreshConfigs,
    noPricing,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
