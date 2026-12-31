#!/usr/bin/env node
/**
 * Generate or drift-check @nodetool-ai/ui CSS files from src/tokenSource.ts (UI-OPUS-14).
 *
 * Usage:
 *   node scripts/generate-tokens.mjs          # write src/{layers,tokens,styles}.css
 *   node scripts/generate-tokens.mjs --check  # exit 1 if any checked-in file drifted
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const checkOnly = process.argv.includes("--check");

const tokenSourceUrl = pathToFileURL(join(pkgRoot, "src/tokenSource.ts")).href;
const { generateLayersCss, generateTokensCss, generateStylesCss } = await import(tokenSourceUrl);

const targets = [
  { rel: "src/layers.css", expected: generateLayersCss() },
  { rel: "src/tokens.css", expected: generateTokensCss() },
  { rel: "src/styles.css", expected: generateStylesCss() }
];

const drifted = [];
for (const { rel, expected } of targets) {
  const fullPath = join(pkgRoot, rel);
  let current = "";
  try {
    current = readFileSync(fullPath, "utf8");
  } catch {
    current = "";
  }
  if (current !== expected) {
    if (checkOnly) {
      drifted.push(rel);
    } else {
      writeFileSync(fullPath, expected, "utf8");
    }
  }
}

if (checkOnly && drifted.length > 0) {
  console.error(
    `Token CSS drift detected in packages/ui: ${drifted.join(", ")}. Run "npm run tokens:generate --workspace=packages/ui".`
  );
  process.exit(1);
}
