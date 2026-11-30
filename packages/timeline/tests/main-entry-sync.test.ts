/**
 * The package's main and `./ops` entries must load synchronously. Yoga
 * (`yoga-layout`) loads its WebAssembly with a top-level await, so a static
 * import that reaches it makes every importer asynchronous. In the bundled
 * server that turned an existing import cycle in `@nodetool-ai/execution`
 * into a deadlock at startup.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const STATIC_IMPORT =
  /^\s*(import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm;

/** Every module the entry reaches through value imports, with the chain to it. */
function staticGraph(entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const source = readFileSync(join(SRC, file), "utf8");
    for (const match of source.matchAll(STATIC_IMPORT)) {
      const specifier = match[2];
      const chain = [...(seen.get(file) as string[]), specifier];
      if (!specifier.startsWith(".")) {
        if (!seen.has(specifier)) seen.set(specifier, chain);
        continue;
      }
      const target = join(dirname(file), specifier).replace(/\.js$/, ".ts");
      if (!seen.has(target)) {
        seen.set(target, chain);
        queue.push(target);
      }
    }
  }
  return seen;
}

describe.each(["index.ts", "ops/index.ts"])("%s", (entry) => {
  it("does not reach yoga-layout through a value import", () => {
    const graph = staticGraph(entry);
    expect(graph.size).toBeGreaterThan(20);
    expect(graph.get("yoga-layout")).toBeUndefined();
  });
});
