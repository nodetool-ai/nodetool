#!/usr/bin/env tsx
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { KieSchemaFetcher, legacySunoDocUrl } from "./schema-fetcher.js";
import { parseKieSchema } from "./schema-parser.js";
import { readKieConfigs, writeKieConfigs } from "./config-writer.js";
import type { NodeConfig } from "./types.js";

interface GenerateKieConfigsOptions {
  useCache?: boolean;
  limit?: number;
  /**
   * Configs from the last generation. A node whose docs page fails to fetch
   * keeps its previous config instead of disappearing from the manifest.
   */
  previous?: NodeConfig[];
}

function nodeSignature(node: NodeConfig): string {
  return `${node.modelId}|${node.fields.map((f) => f.name).join(",")}`;
}

function allocateUniqueClassName(
  baseName: string,
  seenClassNames: Map<string, number>
): string {
  if (!seenClassNames.has(baseName)) {
    seenClassNames.set(baseName, 1);
    return baseName;
  }

  let suffix = (seenClassNames.get(baseName) ?? 1) + 1;
  while (seenClassNames.has(`${baseName}${suffix}`)) {
    suffix++;
  }
  const uniqueName = `${baseName}${suffix}`;
  seenClassNames.set(baseName, suffix);
  seenClassNames.set(uniqueName, 1);
  return uniqueName;
}

export async function generateKieConfigs(
  options: GenerateKieConfigsOptions = {}
): Promise<NodeConfig[]> {
  const useCache = options.useCache ?? true;
  const previous = options.previous ?? (await readKieConfigs());
  const fetcher = new KieSchemaFetcher();

  // Always refetch the index. A cached llms.txt hides every model KIE has
  // added since it was written, and nothing else would ever surface them.
  const llms = await fetcher.fetchLlms(false);
  const entries = fetcher.parseLlmsEntries(llms);
  const selectedEntries = Number.isFinite(options.limit)
    ? entries.slice(0, options.limit)
    : entries;
  const nodes: NodeConfig[] = [];
  const seenClassNames = new Map<string, number>();
  const seenSignatures = new Set<string>();
  const failures: string[] = [];
  const kept: string[] = [];

  for (const entry of selectedEntries) {
    try {
      console.log(`Fetching ${entry.title}...`);
      let markdown = await fetcher.fetchDocsPage(entry.url, useCache);
      const legacyUrl = legacySunoDocUrl(markdown);
      if (legacyUrl) {
        markdown = await fetcher.fetchDocsPage(legacyUrl, useCache);
      }
      const node = parseKieSchema(markdown, entry);
      if (!node) {
        continue;
      }

      // Some models are documented twice (an English page and a page with a
      // Chinese title under the same /en/ URL space). Same model, same inputs —
      // keep the first and skip the copy.
      const signature = nodeSignature(node);
      if (seenSignatures.has(signature)) {
        continue;
      }
      seenSignatures.add(signature);

      node.className = allocateUniqueClassName(node.className, seenClassNames);

      nodes.push(node);
    } catch (error) {
      failures.push(
        `${entry.url}: ${error instanceof Error ? error.message : String(error)}`
      );
      for (const node of previous) {
        const signature = nodeSignature(node);
        if (
          node.title === entry.title &&
          !seenSignatures.has(signature) &&
          !seenClassNames.has(node.className)
        ) {
          seenSignatures.add(signature);
          seenClassNames.set(node.className, 1);
          nodes.push(node);
          kept.push(node.className);
        }
      }
    }
  }

  await writeKieConfigs(nodes);

  const byType = nodes.reduce<Record<string, number>>((acc, node) => {
    acc[node.outputType] = (acc[node.outputType] ?? 0) + 1;
    return acc;
  }, {});

  console.log(
    `\nWrote ${nodes.length} KIE config nodes: image=${byType.image ?? 0}, audio=${byType.audio ?? 0}, video=${byType.video ?? 0}`
  );
  if (failures.length) {
    console.log(`Skipped ${failures.length} docs pages with errors:`);
    for (const failure of failures) {
      console.log(`  ${failure}`);
    }
  }
  if (kept.length) {
    console.log(`Kept previous configs for: ${kept.join(", ")}`);
  }
  return nodes;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      "no-cache": { type: "boolean", default: false },
      limit: { type: "string" }
    }
  });
  await generateKieConfigs({
    useCache: !values["no-cache"],
    limit: values.limit ? Number(values.limit) : undefined
  });
}
