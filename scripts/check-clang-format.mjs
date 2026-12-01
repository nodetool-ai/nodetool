#!/usr/bin/env node
/**
 * C++ clang-format Configuration & Ratchet Guard (CTest: native-game-clang-format).
 *
 * Validates native/game/.clang-format and verifies formatting with
 * `clang-format --style=file --dry-run --Werror`.
 *
 * Modes:
 *   Default:         Validate .clang-format and check the ratchet list of formatted
 *                    native/game C++ files (starting with GoldenImageTest.cpp).
 *   --files <p...>   Check only the specified C++ files.
 *   --strict         Check every C++ source/header under native/game/src and
 *                    native/game/tests (excluding generated/ and build* directories).
 *   --fix            Apply `clang-format --style=file -i` to the selected files.
 *   --require-tool   Fail with exit code 1 if clang-format is unavailable on this host
 *                    (otherwise print a clear notice and exit 77 for CTest skip).
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const gameDir = join(repoRoot, "native", "game");
const configPath = join(gameDir, ".clang-format");

// Ratchet list of native/game C++ files enforced by default in CTest.
// Add newly formatted Wave C-F files here as they are brought into conformance
// with native/game/.clang-format (e.g. native/game/src/scene/SceneRegistry.{h,cpp}
// once formatted under ColumnLimit: 100).
const RATCHET_FILES = [
  "native/game/tests/GoldenImageTest.cpp",
];

const CPP_EXT_RE = /\.(h|hpp|hh|cpp|cc|cxx)$/i;

function printUsage() {
  process.stdout.write(
    [
      "Usage: node scripts/check-clang-format.mjs [options]",
      "",
      "Options:",
      "  --files <path...>   Check specific C++ file(s) instead of the default ratchet list",
      "  --strict            Check all C++ files under native/game/{src,tests}",
      "  --fix               Format selected files in-place with clang-format -i",
      "  --require-tool      Exit non-zero if clang-format is not installed",
      "  -h, --help          Show this help message",
      "",
    ].join("\n")
  );
}

function parseArgs(argv) {
  const opts = {
    strict: false,
    fix: false,
    requireTool: false,
    help: false,
    files: [],
  };

  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--strict") {
      opts.strict = true;
    } else if (arg === "--fix") {
      opts.fix = true;
    } else if (arg === "--require-tool") {
      opts.requireTool = true;
    } else if (arg === "--files") {
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        opts.files.push(argv[++i]);
      }
      if (opts.files.length === 0) {
        throw new Error("--files requires at least one file path");
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }

  return opts;
}

function findClangFormat() {
  const candidates = [];
  if (process.env.CLANG_FORMAT) {
    candidates.push(process.env.CLANG_FORMAT);
  }
  candidates.push(
    "clang-format",
    "/opt/homebrew/opt/llvm/bin/clang-format",
    "/usr/local/opt/llvm/bin/clang-format",
    "/usr/bin/clang-format",
    "clang-format-20",
    "clang-format-19",
    "clang-format-18"
  );

  for (const candidate of candidates) {
    if (isAbsolute(candidate) && !existsSync(candidate)) {
      continue;
    }
    const probe = spawnSync(candidate, ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (!probe.error && probe.status === 0) {
      const versionLine = (probe.stdout || "").trim().split(/\r?\n/)[0] || "clang-format";
      return { executable: candidate, version: versionLine };
    }
  }
  return null;
}

function walkCppFiles(dir, out = []) {
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "generated" || entry.startsWith("build")) {
        continue;
      }
      walkCppFiles(full, out);
    } else if (CPP_EXT_RE.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function validateConfigFile() {
  if (!existsSync(configPath)) {
    throw new Error(`Missing clang-format config: ${relative(repoRoot, configPath)}`);
  }
  const raw = readFileSync(configPath, "utf8");
  for (const requiredKey of ["BasedOnStyle:", "Standard:", "IndentWidth:", "ColumnLimit:"]) {
    if (!raw.includes(requiredKey)) {
      throw new Error(`native/game/.clang-format is missing required key '${requiredKey}'`);
    }
  }
}

function resolveTargetFiles(opts) {
  if (opts.files.length > 0) {
    const resolved = [];
    for (const rawPath of opts.files) {
      const abs = isAbsolute(rawPath) ? rawPath : resolve(repoRoot, rawPath);
      if (!existsSync(abs)) {
        throw new Error(`Specified file does not exist: ${rawPath}`);
      }
      resolved.push(abs);
    }
    return resolved;
  }

  if (opts.strict) {
    return [
      ...walkCppFiles(join(gameDir, "src")),
      ...walkCppFiles(join(gameDir, "tests")),
    ].sort();
  }

  const ratchetResolved = [];
  for (const relPath of RATCHET_FILES) {
    const abs = resolve(repoRoot, relPath);
    if (!existsSync(abs)) {
      throw new Error(`Ratchet file does not exist: ${relPath}`);
    }
    ratchetResolved.push(abs);
  }
  return ratchetResolved;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`clang-format check error: ${err.message}\n`);
    process.exit(2);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  try {
    validateConfigFile();
  } catch (err) {
    process.stderr.write(`clang-format config check failed: ${err.message}\n`);
    process.exit(1);
  }

  const tool = findClangFormat();
  if (!tool) {
    const message =
      "clang-format binary not found in PATH or /opt/homebrew/opt/llvm/bin/clang-format; " +
      "verified native/game/.clang-format presence only.";
    if (opts.requireTool) {
      process.stderr.write(`clang-format check failed (--require-tool): ${message}\n`);
      process.exit(1);
    }
    process.stdout.write(`clang-format check skipped: ${message}\n`);
    process.exit(77);
  }

  // Verify clang-format parses native/game/.clang-format without errors.
  const configProbe = spawnSync(
    tool.executable,
    [
      "--style=file",
      "--dump-config",
      `--assume-filename=${join(gameDir, "tests", "GoldenImageTest.cpp")}`,
    ],
    {
      cwd: gameDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (configProbe.status !== 0) {
    process.stderr.write(
      `clang-format failed to parse native/game/.clang-format:\n${configProbe.stderr || configProbe.stdout}\n`
    );
    process.exit(1);
  }

  let files;
  try {
    files = resolveTargetFiles(opts);
  } catch (err) {
    process.stderr.write(`clang-format check failed: ${err.message}\n`);
    process.exit(1);
  }

  if (files.length === 0) {
    process.stdout.write(
      `clang-format config OK (${tool.version}); no C++ files matched selection.\n`
    );
    process.exit(0);
  }

  if (opts.fix) {
    const fixResult = spawnSync(tool.executable, ["--style=file", "-i", ...files], {
      cwd: gameDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (fixResult.status !== 0) {
      process.stderr.write(
        `clang-format --fix failed:\n${fixResult.stderr || fixResult.stdout}\n`
      );
      process.exit(1);
    }
    process.stdout.write(
      `clang-format formatted ${files.length} file(s) using native/game/.clang-format (${tool.version}).\n`
    );
    process.exit(0);
  }

  const violations = [];
  for (const file of files) {
    const res = spawnSync(
      tool.executable,
      ["--style=file", "--dry-run", "--Werror", file],
      {
        cwd: gameDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    if (res.status !== 0) {
      const rel = relative(repoRoot, file).replace(/\\/g, "/");
      const detail = (res.stderr || res.stdout || "").trim();
      violations.push({ rel, detail });
    }
  }

  if (violations.length > 0) {
    process.stderr.write(
      `clang-format check failed on ${violations.length} of ${files.length} file(s) (${tool.version}):\n`
    );
    for (const v of violations) {
      process.stderr.write(`\n--- ${v.rel} ---\n${v.detail}\n`);
    }
    process.stderr.write(
      `\nRun '${tool.executable} --style=file -i <file>' or 'node scripts/check-clang-format.mjs --fix --files <file>' to format.\n`
    );
    process.exit(1);
  }

  const mode = opts.files.length > 0 ? "files" : opts.strict ? "strict" : "ratchet";
  process.stdout.write(
    `clang-format check OK (${mode}): ${files.length} file(s) clean with native/game/.clang-format (${tool.version}).\n`
  );
}

main();
