#!/usr/bin/env node
/**
 * Native Game Skills & Docs Command/Path Verifier (CTest: native-game-skills).
 *
 * Scans packages/system-skills/native-game*\/SKILL.md and native/game/docs/*.md
 * and verifies:
 *   1. Every relative Markdown file link and heading anchor resolves cleanly.
 *   2. Every backticked checked-in repo path (native/game/..., packages/..., scripts/...)
 *      exists (or is explicitly allowlisted as a planned Wave target).
 *   3. Every `nodetool game <subcommand>` (and `nodetool game native <subcommand>`)
 *      referenced in native-game skills/docs is actually registered in packages/cli-game/src/.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Explicitly planned/target paths documented in architecture specs (tracked in #8098 Wave 2).
const PLANNED_TARGET_PATHS = new Set([
  "native/game/src/scene/SceneRegistry.h",
  "native/game/src/scene/SceneRegistry.cpp",
]);

function walkFiles(dir, predicate, out = []) {
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function collectSkillFiles() {
  const skillsRoot = join(repoRoot, "packages/system-skills");
  const files = [];
  for (const entry of readdirSync(skillsRoot).sort()) {
    if (!entry.startsWith("native-game")) {
      continue;
    }
    const candidate = join(skillsRoot, entry, "SKILL.md");
    if (existsSync(candidate)) {
      files.push(candidate);
    }
  }
  return files;
}

function collectDocFiles() {
  const docsRoot = join(repoRoot, "native/game/docs");
  return readdirSync(docsRoot)
    .filter((entry) => entry.endsWith(".md"))
    .sort()
    .map((entry) => join(docsRoot, entry));
}

/**
 * Strip fenced code blocks (``` or ~~~) while preserving line numbers so error
 * reporting points to exact lines.
 */
function stripFencedCodeBlocks(text) {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceMarker = "";
  return lines
    .map((line) => {
      const trimmed = line.trimStart();
      const match = /^(`{3,}|~{3,})/.exec(trimmed);
      if (match) {
        const marker = match[1][0];
        if (!inFence) {
          inFence = true;
          fenceMarker = marker;
          return "";
        }
        if (marker === fenceMarker && trimmed.replace(/[`~]/g, "").trim() === "") {
          inFence = false;
          fenceMarker = "";
          return "";
        }
      }
      return inFence ? "" : line;
    })
    .join("\n");
}

/** Compute GitHub-flavored Markdown heading anchor slug. */
function slugifyHeading(rawHeading) {
  let text = rawHeading.trim();
  // Strip trailing closing hashes
  text = text.replace(/\s+#+\s*$/, "");
  // Unwrap inline links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  // Strip inline formatting characters (`code`, *em*, **strong**)
  text = text.replace(/[`*_~]/g, "");
  text = text.toLowerCase();
  // Remove punctuation except unicode letters/numbers, spaces, hyphens, underscores
  text = text.replace(/[^\p{L}\p{N} _-]/gu, "");
  // GitHub replaces each space with a hyphen
  text = text.replace(/ /g, "-");
  return text;
}

const headingCache = new Map();

function getHeadingAnchors(absFile) {
  if (headingCache.has(absFile)) {
    return headingCache.get(absFile);
  }
  const stripped = stripFencedCodeBlocks(readFileSync(absFile, "utf8"));
  const anchors = new Set();
  const counts = new Map();
  for (const line of stripped.split("\n")) {
    const match = /^#{1,6}\s+(.+)$/.exec(line);
    if (!match) {
      continue;
    }
    const base = slugifyHeading(match[1]);
    if (!base) {
      continue;
    }
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  }
  headingCache.set(absFile, anchors);
  return anchors;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; ++i) {
    if (text.charCodeAt(i) === 10) {
      ++line;
    }
  }
  return line;
}

/** Expand simple single-level brace expressions like Foo.{h,cpp}. */
function expandBraces(token) {
  const match = /^([^{]*)\{([^{}]+)\}(.*)$/.exec(token);
  if (!match) {
    return [token];
  }
  const [, prefix, inner, suffix] = match;
  return inner.split(",").flatMap((part) => expandBraces(prefix + part + suffix));
}

function checkLinksAndAnchors(absFile, failures) {
  const raw = readFileSync(absFile, "utf8");
  const stripped = stripFencedCodeBlocks(raw);
  const relFile = relative(repoRoot, absFile).replace(/\\/g, "/");
  const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let checked = 0;

  for (const match of stripped.matchAll(linkRe)) {
    const target = match[1];
    if (
      target.startsWith("http://") ||
      target.startsWith("https://") ||
      target.startsWith("mailto:") ||
      target.startsWith("data:")
    ) {
      continue;
    }
    ++checked;
    const line = lineNumberAt(stripped, match.index);
    const hashIdx = target.indexOf("#");
    const rawFilePart = hashIdx === -1 ? target : target.slice(0, hashIdx);
    const anchorPart = hashIdx === -1 ? "" : target.slice(hashIdx + 1);
    const targetFile = rawFilePart
      ? resolve(dirname(absFile), decodeURIComponent(rawFilePart))
      : absFile;

    if (!existsSync(targetFile)) {
      failures.push(
        `${relFile}:${line}: broken relative link '${target}' (resolved to '${relative(repoRoot, targetFile).replace(/\\/g, "/")}')`
      );
      continue;
    }

    if (anchorPart) {
      if (!targetFile.endsWith(".md")) {
        continue;
      }
      const anchors = getHeadingAnchors(targetFile);
      const decodedAnchor = decodeURIComponent(anchorPart);
      if (!anchors.has(decodedAnchor)) {
        failures.push(
          `${relFile}:${line}: broken heading anchor '#${decodedAnchor}' in '${relative(repoRoot, targetFile).replace(/\\/g, "/")}'`
        );
      }
    }
  }
  return checked;
}

function isBuildOrPlaceholderPath(candidate) {
  if (candidate.includes("<") || candidate.includes(">")) {
    return true;
  }
  // Ignore generated/ephemeral build directories
  if (
    candidate === "native/game/build" ||
    candidate.startsWith("native/game/build/") ||
    candidate.startsWith("native/game/build-")
  ) {
    return true;
  }
  return false;
}

function checkBacktickedPaths(absFile, failures) {
  const raw = readFileSync(absFile, "utf8");
  const stripped = stripFencedCodeBlocks(raw);
  const relFile = relative(repoRoot, absFile).replace(/\\/g, "/");
  const isUnderNativeGameDocs = relFile.startsWith("native/game/docs/");
  const inlineCodeRe = /`([^`\n]+)`/g;
  const pathTokenRe =
    /(?:^|[\s"'=(])((?:native\/game|packages|scripts)\/[A-Za-z0-9._\-{},/*<>]+)/g;
  let checked = 0;

  for (const codeMatch of stripped.matchAll(inlineCodeRe)) {
    const code = codeMatch[1];
    const line = lineNumberAt(stripped, codeMatch.index);
    for (const tokenMatch of code.matchAll(pathTokenRe)) {
      let rawToken = tokenMatch[1].replace(/[.,:;)]+$/, "");
      if (isBuildOrPlaceholderPath(rawToken)) {
        continue;
      }
      if (rawToken.includes("*")) {
        // For glob patterns like packages/protocol/src/native-game*.ts,
        // verify the static parent directory prefix exists.
        const starIdx = rawToken.indexOf("*");
        const prefix = rawToken.slice(0, starIdx);
        const dirPrefix = prefix.includes("/")
          ? prefix.slice(0, prefix.lastIndexOf("/"))
          : "";
        if (dirPrefix) {
          ++checked;
          if (!existsSync(join(repoRoot, dirPrefix))) {
            failures.push(
              `${relFile}:${line}: glob path '${rawToken}' parent directory '${dirPrefix}' does not exist`
            );
          }
        }
        continue;
      }

      for (const expanded of expandBraces(rawToken)) {
        if (isBuildOrPlaceholderPath(expanded)) {
          continue;
        }
        ++checked;
        if (PLANNED_TARGET_PATHS.has(expanded)) {
          continue;
        }
        const existsAtRoot = existsSync(join(repoRoot, expanded));
        const existsUnderNativeGame =
          isUnderNativeGameDocs &&
          expanded.startsWith("scripts/") &&
          existsSync(join(repoRoot, "native/game", expanded));
        if (!existsAtRoot && !existsUnderNativeGame) {
          failures.push(
            `${relFile}:${line}: referenced repo path '${expanded}' does not exist`
          );
        }
      }
    }
  }
  return checked;
}

/**
 * Dynamically discover registered `nodetool game <subcommand>` and
 * `nodetool game native <subcommand>` commands from packages/cli-game/src/.
 */
function discoverGameCliCommands() {
  const cliGameSrc = join(repoRoot, "packages/cli-game/src");
  const tsFiles = walkFiles(cliGameSrc, (f) => f.endsWith(".ts")).sort();
  const topLevel = new Set();
  const nativeSub = new Set();

  for (const file of tsFiles) {
    const text = readFileSync(file, "utf8");

    // Match explicit `native.command("name ...")`
    for (const m of text.matchAll(/\bnative\s*\.\s*command\(\s*["']([a-z0-9-]+)(?:\s|["'])/g)) {
      nativeSub.add(m[1]);
    }

    // Match `game.command("name ...")` or chained `game\n  .command("name ...")`
    // Exclude `program.command("game")`
    for (const m of text.matchAll(/\bgame\s*\.\s*command\(\s*["']([a-z0-9-]+)(?:\s|["'])/g)) {
      topLevel.add(m[1]);
    }

    // Also detect any `.command("name ...")` on a `Command` variable named `game`
    // or passed into a registration helper like registerGamePreviewCommand(game)
    // where the chain starts with `game` (possibly with newlines).
    for (const m of text.matchAll(/(?<![A-Za-z0-9_])\.command\(\s*["']([a-z0-9-]+)(?:\s|["'])/g)) {
      const cmd = m[1];
      if (cmd === "game") {
        continue;
      }
      // Check preceding context to distinguish `native.command` vs `program.command` vs `game.command`
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      if (/\bnative\s*$/.test(before)) {
        nativeSub.add(cmd);
      } else if (/\bprogram\s*$/.test(before)) {
        continue;
      } else {
        topLevel.add(cmd);
      }
    }
  }

  return { topLevel, nativeSub };
}

function checkCliCommands(absFile, cliCommands, failures) {
  const raw = readFileSync(absFile, "utf8");
  const relFile = relative(repoRoot, absFile).replace(/\\/g, "/");
  // Match `nodetool game <subcommand>` (including wrapped lines inside prose/backticks)
  const cmdRe = /\bnodetool\s+game\s+([a-z][a-z0-9-]*)(?:[ \t]+([a-z][a-z0-9-]*))?/g;
  let checked = 0;

  for (const match of raw.matchAll(cmdRe)) {
    const sub = match[1];
    const nextToken = match[2] ?? "";
    const line = lineNumberAt(raw, match.index);
    ++checked;

    if (!cliCommands.topLevel.has(sub)) {
      failures.push(
        `${relFile}:${line}: unknown CLI subcommand 'nodetool game ${sub}' (registered: ${[...cliCommands.topLevel].sort().join(", ")})`
      );
      continue;
    }

    if (sub === "native" && nextToken) {
      if (!cliCommands.nativeSub.has(nextToken)) {
        failures.push(
          `${relFile}:${line}: unknown CLI subcommand 'nodetool game native ${nextToken}' (registered: ${[...cliCommands.nativeSub].sort().join(", ")})`
        );
      }
    }
  }
  return checked;
}

function main() {
  const skillFiles = collectSkillFiles();
  const docFiles = collectDocFiles();
  const failures = [];

  if (skillFiles.length === 0) {
    failures.push("No native-game skill files found under packages/system-skills/native-game*/SKILL.md");
  }
  if (docFiles.length === 0) {
    failures.push("No native-game docs found under native/game/docs/*.md");
  }

  const cliCommands = discoverGameCliCommands();
  if (cliCommands.topLevel.size === 0 || cliCommands.nativeSub.size === 0) {
    failures.push(
      `Failed to discover CLI subcommands from packages/cli-game/src/ (topLevel=${cliCommands.topLevel.size}, native=${cliCommands.nativeSub.size})`
    );
  }

  let totalLinks = 0;
  let totalPaths = 0;
  let totalCommands = 0;

  for (const file of [...skillFiles, ...docFiles]) {
    totalLinks += checkLinksAndAnchors(file, failures);
    totalPaths += checkBacktickedPaths(file, failures);
    totalCommands += checkCliCommands(file, cliCommands, failures);
  }

  if (failures.length > 0) {
    process.stderr.write(
      `Native game skills & docs check failed (${failures.length} issue(s)):\n` +
        failures.map((f) => `  - ${f}`).join("\n") +
        "\n"
    );
    process.exit(1);
  }

  process.stdout.write(
    `Native game skills & docs check OK: ${skillFiles.length} skill files, ${docFiles.length} doc files, ` +
      `${totalLinks} links/anchors, ${totalPaths} repo paths, ${totalCommands} CLI command references verified ` +
      `(${cliCommands.topLevel.size} game / ${cliCommands.nativeSub.size} game native subcommands discovered).\n`
  );
}

main();
