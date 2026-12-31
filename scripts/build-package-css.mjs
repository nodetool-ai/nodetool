#!/usr/bin/env node
/**
 * Shared CSS asset build helper for workspace packages.
 * Copies src/<path>.css -> dist/<path>.css, emits companion dist/<path>.css.d.ts
 * declarations, and prunes stale .css / .css.d.ts files from dist/.
 */

import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

async function listMatching(root, predicate, dir = root, results = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return results;
    }
    throw error;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await listMatching(root, predicate, full, results);
    } else if (entry.isFile() && predicate(entry.name)) {
      results.push(relative(root, full));
    }
  }
  return results;
}

export async function buildPackageCss({
  cwd = process.cwd(),
  srcDir = "src",
  distDir = "dist"
} = {}) {
  const srcRoot = resolve(cwd, srcDir);
  const distRoot = resolve(cwd, distDir);

  const srcFiles = new Set(await listMatching(srcRoot, (name) => extname(name) === ".css"));
  const expectedDts = new Set();

  for (const rel of srcFiles) {
    const target = join(distRoot, rel);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(srcRoot, rel), target);
    const dtsRel = `${rel}.d.ts`;
    expectedDts.add(dtsRel);
    await writeFile(join(distRoot, dtsRel), "export {};\n", "utf8");
  }

  const distCss = await listMatching(distRoot, (name) => extname(name) === ".css");
  const pruned = [];
  for (const rel of distCss) {
    if (!srcFiles.has(rel)) {
      await rm(join(distRoot, rel), { force: true });
      pruned.push(rel);
    }
  }

  const distCssDts = await listMatching(distRoot, (name) => name.endsWith(".css.d.ts"));
  for (const rel of distCssDts) {
    if (!expectedDts.has(rel)) {
      await rm(join(distRoot, rel), { force: true });
      pruned.push(rel);
    }
  }

  return {
    copied: [...srcFiles].sort(),
    pruned: pruned.sort()
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      src: { type: "string" },
      dist: { type: "string" },
      cwd: { type: "string" }
    }
  });
  await buildPackageCss({
    cwd: values.cwd ?? process.cwd(),
    srcDir: values.src ?? "src",
    distDir: values.dist ?? "dist"
  });
}
