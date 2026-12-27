#!/usr/bin/env node
/**
 * CLI for generating the Replicate node manifest from OpenAPI schemas or
 * pre-extracted package metadata.
 *
 * Usage:
 *   npx tsx src/generate.ts --all [--strict] [--no-cache]
 *   npx tsx src/generate.ts --module image-generate [--strict]
 *   npx tsx src/generate.ts --from-metadata /path/to/nodetool-replicate.json
 */

import { parseArgs } from "node:util";
import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SchemaFetcher } from "./schema-fetcher.js";
import { SchemaParser } from "./schema-parser.js";
import { applyConfig } from "./node-generator.js";
import { MetadataParser } from "./metadata-parser.js";
import type { PackageMetadata } from "./metadata-parser.js";
import { allConfigs } from "./configs/index.js";
import type { ModuleConfig, NodeSpec } from "./types.js";

/** Resolve the path to replicate-manifest.json relative to this module. */
export function resolveManifestPath(): string {
  return fileURLToPath(
    new URL("../../replicate-nodes/src/replicate-manifest.json", import.meta.url)
  );
}

interface GenerationFailure {
  modelId: string;
  error: unknown;
}

interface GeneratedSpecs {
  specs: NodeSpec[];
  failures: GenerationFailure[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchSpecsFromConfig(
  config: ModuleConfig,
  useCache: boolean,
  fetcher: Pick<SchemaFetcher, "fetchSchema"> = new SchemaFetcher()
): Promise<GeneratedSpecs> {
  const parser = new SchemaParser();
  const specs: NodeSpec[] = [];
  const failures: GenerationFailure[] = [];

  for (const modelId of Object.keys(config.configs)) {
    try {
      console.log(`  Fetching ${modelId}...`);
      const schema = await fetcher.fetchSchema(modelId, useCache);
      const spec = parser.parse(schema);
      spec.endpointId = modelId;
      const nodeConfig = config.configs[modelId];
      specs.push(nodeConfig ? applyConfig(spec, nodeConfig) : spec);
    } catch (error) {
      failures.push({ modelId, error });
      console.error(`  ERROR: ${modelId}: ${errorMessage(error)}`);
    }
  }

  return { specs, failures };
}

function throwIfStrictFailures(
  strict: boolean,
  failures: GenerationFailure[]
): void {
  if (!strict || failures.length === 0) return;
  const details = failures
    .map(({ modelId, error }) => `  - ${modelId}: ${errorMessage(error)}`)
    .join("\n");
  throw new Error(
    `Replicate generation failed for ${failures.length} configured model(s):\n${details}`
  );
}

function requireReplicateToken(strict: boolean): void {
  if (!strict || process.env.REPLICATE_API_TOKEN) return;
  throw new Error(
    "REPLICATE_API_TOKEN is required for strict Replicate generation. Set it before running npm run generate:replicate."
  );
}

export interface ManifestEntry {
  endpointId: string;
  className: string;
  moduleName: string;
  docstring: string;
  tags: string[];
  useCases: string[];
  outputType: string;
  inputFields: NodeSpec["inputFields"];
  outputFields: NodeSpec["outputFields"];
  enums: NodeSpec["enums"];
}

export interface GenerateManifestOptions {
  mergeExisting?: boolean;
  fetcher?: Pick<SchemaFetcher, "fetchSchema">;
}

async function readExistingManifest(
  outputPath: string
): Promise<ManifestEntry[]> {
  try {
    const raw = await readFile(outputPath, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error(`Existing manifest at ${outputPath} is not a JSON array`);
    }
    return parsed as ManifestEntry[];
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
}

export function mergeModuleManifest(
  existing: ManifestEntry[],
  updated: ManifestEntry[],
  targetModules: Set<string>
): ManifestEntry[] {
  const firstIndex = existing.findIndex((entry) =>
    targetModules.has(entry.moduleName)
  );
  const kept = existing.filter((entry) => !targetModules.has(entry.moduleName));
  const keptClassNames = new Set(kept.map((entry) => entry.className));
  const dedupedUpdated = updated.filter(
    (entry) => !keptClassNames.has(entry.className)
  );

  if (firstIndex === -1) {
    return [...kept, ...dedupedUpdated];
  }

  return [
    ...kept.slice(0, firstIndex),
    ...dedupedUpdated,
    ...kept.slice(firstIndex)
  ];
}

/**
 * Build a reverse lookup: className → { modelId, moduleDotName } from allConfigs.
 * Used by the --from-metadata path to match Python-extracted nodes back to TS configs.
 */
function buildConfigIndex(): Map<
  string,
  { modelId: string; moduleDotName: string }
> {
  const index = new Map<string, { modelId: string; moduleDotName: string }>();
  for (const [moduleDotName, modCfg] of Object.entries(allConfigs)) {
    for (const [modelId, nodeCfg] of Object.entries(modCfg.configs)) {
      if (nodeCfg.className) {
        index.set(nodeCfg.className, { modelId, moduleDotName });
      }
    }
  }
  return index;
}

async function generateManifestFromMetadata(
  metadataPath: string,
  outputPath: string
): Promise<void> {
  const raw = await readFile(metadataPath, "utf-8");
  const metadata: PackageMetadata = JSON.parse(raw);

  const metaParser = new MetadataParser();
  const configIndex = buildConfigIndex();
  const moduleMap = metaParser.parseAll(metadata);

  const manifest: ManifestEntry[] = [];

  for (const [dashName, specs] of moduleMap) {
    const dotName = dashName.replace(/-/g, ".");
    const moduleConfig = allConfigs[dotName];
    if (!moduleConfig) continue;

    for (const spec of specs) {
      const indexEntry = configIndex.get(spec.className);
      let modelId = spec.endpointId;

      if (moduleConfig.configs[modelId]) {
        // Direct match by modelId
      } else if (indexEntry && moduleConfig.configs[indexEntry.modelId]) {
        modelId = indexEntry.modelId;
      } else {
        continue;
      }

      spec.endpointId = modelId;
      const nodeConfig = moduleConfig.configs[modelId];
      const applied = nodeConfig ? applyConfig(spec, nodeConfig) : spec;

      if (manifest.some((m) => m.className === applied.className)) continue;

      manifest.push({
        endpointId: applied.endpointId,
        className: applied.className,
        moduleName: dashName,
        docstring: applied.docstring,
        tags: applied.tags,
        useCases: applied.useCases,
        outputType: nodeConfig?.returnType ?? applied.outputType,
        inputFields: applied.inputFields,
        outputFields: applied.outputFields,
        enums: applied.enums
      });
    }
  }

  await writeFile(outputPath, JSON.stringify(manifest, null, 2));
  console.log(`Wrote ${manifest.length} nodes to ${outputPath}`);
}

export async function generateManifestFromConfigs(
  moduleEntries: Array<[string, ModuleConfig]>,
  outputPath: string,
  useCache: boolean,
  strict: boolean,
  options: GenerateManifestOptions = {}
): Promise<void> {
  const manifest: ManifestEntry[] = [];
  const failures: GenerationFailure[] = [];
  const fetcher = options.fetcher ?? new SchemaFetcher();

  for (const [moduleDotName, config] of moduleEntries) {
    const moduleName = moduleDotName.replace(/\./g, "-");
    console.log(`\n=== ${moduleName} ===`);
    const generated = await fetchSpecsFromConfig(config, useCache, fetcher);
    failures.push(...generated.failures);

    for (const spec of generated.specs) {
      if (manifest.some((entry) => entry.className === spec.className)) {
        continue;
      }
      manifest.push({
        endpointId: spec.endpointId,
        className: spec.className,
        moduleName,
        docstring: spec.docstring,
        tags: spec.tags,
        useCases: spec.useCases,
        outputType: spec.outputType,
        inputFields: spec.inputFields,
        outputFields: spec.outputFields,
        enums: spec.enums
      });
    }
  }

  throwIfStrictFailures(strict, failures);

  let finalManifest = manifest;
  if (options.mergeExisting) {
    const existing = await readExistingManifest(outputPath);
    const targetModules = new Set(
      moduleEntries.map(([moduleDotName]) => moduleDotName.replace(/\./g, "-"))
    );
    finalManifest = mergeModuleManifest(existing, manifest, targetModules);
  }

  await writeFile(outputPath, JSON.stringify(finalManifest, null, 2));
  console.log(`Wrote ${finalManifest.length} nodes to ${outputPath}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      module: { type: "string" },
      all: { type: "boolean", default: false },
      "no-cache": { type: "boolean", default: false },
      "from-metadata": { type: "string" },
      strict: { type: "boolean", default: false }
    }
  });

  const useCache = !values["no-cache"];
  const strict = values.strict!;
  requireReplicateToken(strict);
  const manifestPath = resolveManifestPath();

  if (values["from-metadata"]) {
    await generateManifestFromMetadata(values["from-metadata"], manifestPath);
    return;
  }

  if (values.all) {
    await generateManifestFromConfigs(
      Object.entries(allConfigs),
      manifestPath,
      useCache,
      strict
    );
    return;
  }

  if (values.module) {
    const dotName = values.module.replace(/-/g, ".");
    const resolvedModuleKey = allConfigs[dotName]
      ? dotName
      : allConfigs[values.module]
        ? values.module
        : undefined;
    if (!resolvedModuleKey) {
      console.error(`Unknown module: ${values.module}`);
      console.error(`Available: ${Object.keys(allConfigs).join(", ")}`);
      process.exit(1);
    }
    await generateManifestFromConfigs(
      [[resolvedModuleKey, allConfigs[resolvedModuleKey]]],
      manifestPath,
      useCache,
      strict,
      { mergeExisting: true }
    );
    return;
  }

  console.error(
    "Usage: --all | --module <name> | --from-metadata <path> [--strict] [--no-cache]"
  );
  process.exit(1);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const resolvedEntry = realpathSync(resolve(entry));
    const resolvedSelf = realpathSync(fileURLToPath(import.meta.url));
    return resolvedEntry === resolvedSelf;
  } catch {
    return pathToFileURL(resolve(entry)).href === import.meta.url;
  }
}

if (isDirectExecution()) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
