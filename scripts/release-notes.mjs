#!/usr/bin/env node
// Print one version's CHANGELOG.md section: the body of its GitHub release.
//
// Usage:
//   node scripts/release-notes.mjs <version> [changelog] [--require]
//
// --require exits 1 when the changelog has no notes for the version.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The lines under `## [<version>]` up to the next `## [` heading, trimmed.
 * Returns an empty string when the changelog has no section for the version.
 */
export function releaseNotes(changelog, version) {
  const heading = `## [${version}]`;
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith(heading));
  if (start < 0) { return ""; }
  const section = lines.slice(start + 1);
  const end = section.findIndex(line => line.startsWith("## ["));
  return section.slice(0, end < 0 ? section.length : end).join("\n").trim();
}

function main(argv) {
  const positional = argv.filter(arg => !arg.startsWith("--"));
  const [version, file = "CHANGELOG.md"] = positional;
  if (!version) {
    console.error("Usage: node scripts/release-notes.mjs <version> [changelog] [--require]");
    return 2;
  }
  const notes = releaseNotes(readFileSync(file, "utf8"), version);
  if (!notes && argv.includes("--require")) {
    console.error(`${file} has no notes under "## [${version}]". Add the section before you tag v${version}.`);
    return 1;
  }
  process.stdout.write(notes ? `${notes}\n` : "");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
