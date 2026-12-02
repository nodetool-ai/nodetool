#!/usr/bin/env node
/**
 * Runs native game GPU render test binaries under graphics validation layers
 * (Vulkan Khronos validation + QRhi debug layer on Linux, Metal validation +
 * QRhi debug layer on macOS) and fails on any validation error.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = resolve(root, process.argv[2] ?? "native/game/build-player");

const VALIDATION_ERROR_PATTERNS = [
  /Validation Error:/i,
  /\bVUID-[A-Za-z0-9_-]+/,
  /UNASSIGNED-CoreValidation/i,
  /MTLDebug.*failed assertion/i,
  /MTL.*failed assertion/i,
  /Metal API Validation.*failed/i,
  /-[A-Za-z0-9_]+ validateWithDevice:.*failed/i,
  /QRhiVulkan:.*validation error/i,
  /QRhiMetal:.*validation error/i
];

const SKIP_PATTERN = /\bSKIP\s+:/;
const RHI_BACKEND_PATTERN = /\[rhi\]\s+backend=([A-Za-z0-9_+-]+)/i;

const SUITES = [
  { bin: "game-render-tests", offscreen: true, requireRhiBackendLine: false },
  { bin: "game-postfx-tests", offscreen: false, requireRhiBackendLine: true },
  { bin: "game-sky3d-tests", offscreen: true, requireRhiBackendLine: true },
  { bin: "game-effects3d-tests", offscreen: false, requireRhiBackendLine: false },
  { bin: "game-decals3d-tests", offscreen: false, requireRhiBackendLine: false },
  { bin: "game-hud3d-tests", offscreen: true, requireRhiBackendLine: false },
  { bin: "game-material-render-tests", offscreen: false, requireRhiBackendLine: false }
];

const isMac = process.platform === "darwin";
let ranCount = 0;
const failures = [];

for (const suite of SUITES) {
  const exe = join(buildDir, suite.bin);
  if (!existsSync(exe)) {
    failures.push(`${suite.bin}: missing executable at ${exe}`);
    continue;
  }
  ranCount += 1;
  const env = {
    ...process.env,
    QT_RHI_DEBUG_LAYER: "1",
    QSG_RHI_DEBUG_LAYER: "1"
  };
  if (isMac) {
    env.MTL_DEBUG_LAYER = "1";
    env.MTL_DEBUG_LAYER_WARNING_MODE = "nslog";
    if (suite.offscreen && !env.QT_QPA_PLATFORM) {
      env.QT_QPA_PLATFORM = "offscreen";
    }
  } else {
    env.VK_INSTANCE_LAYERS = env.VK_INSTANCE_LAYERS || "VK_LAYER_KHRONOS_validation";
    env.QSG_RHI_BACKEND = env.QSG_RHI_BACKEND || "vulkan";
  }

  const res = spawnSync(exe, [], {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  const lines = combined.split(/\r?\n/);
  const matched = [];
  const skipped = [];
  const reportedBackends = [];
  for (const line of lines) {
    if (VALIDATION_ERROR_PATTERNS.some((re) => re.test(line))) {
      matched.push(line.trim());
    }
    if (SKIP_PATTERN.test(line)) {
      skipped.push(line.trim());
    }
    const backendMatch = line.match(RHI_BACKEND_PATTERN);
    if (backendMatch) {
      reportedBackends.push(backendMatch[1].trim().toLowerCase());
    }
  }

  const requestedBackend = (env.QSG_RHI_BACKEND || "").trim().toLowerCase();
  const expectedBackend = isMac
    ? (requestedBackend || "metal")
    : (requestedBackend === "vulkan" ? "vulkan" : "");

  const suiteFailures = [];
  if (res.error || res.signal || res.status !== 0) {
    const detail = res.error
      ? res.error.message
      : res.signal
        ? `terminated by signal ${res.signal}`
        : `exited with code ${res.status}`;
    suiteFailures.push(`${suite.bin}: ${detail}\n${combined.slice(-2000)}`);
  }
  if (matched.length > 0) {
    suiteFailures.push(
      `${suite.bin}: detected ${matched.length} graphics validation error(s):\n` +
        matched.slice(0, 10).map((m) => `  - ${m}`).join("\n")
    );
  }
  if (skipped.length > 0) {
    suiteFailures.push(
      `${suite.bin}: detected ${skipped.length} skipped test(s) (QSKIP cannot pass GPU validation):\n` +
        skipped.slice(0, 10).map((s) => `  - ${s}`).join("\n")
    );
  }
  if (expectedBackend) {
    if (suite.requireRhiBackendLine && reportedBackends.length === 0) {
      suiteFailures.push(
        `${suite.bin}: expected [rhi] backend=${expectedBackend} in test output, but no [rhi] backend line was emitted`
      );
    } else if (reportedBackends.length > 0) {
      const unexpected = reportedBackends.filter((b) => b !== expectedBackend);
      if (unexpected.length > 0 || !reportedBackends.includes(expectedBackend)) {
        suiteFailures.push(
          `${suite.bin}: expected RHI backend=${expectedBackend}, observed [${[...new Set(reportedBackends)].join(", ")}]`
        );
      }
    }
  }

  if (suiteFailures.length > 0) {
    failures.push(...suiteFailures);
  } else {
    const backendSuffix =
      reportedBackends.length > 0 ? ` (${[...new Set(reportedBackends)].join(", ")})` : "";
    process.stdout.write(`GPU validation OK: ${suite.bin}${backendSuffix}\n`);
  }
}

if (ranCount === 0 || failures.length > 0) {
  process.stderr.write(
    `GPU validation gate failed (${failures.length} failure(s)):\n${failures.join("\n\n")}\n`
  );
  process.exit(1);
}

process.stdout.write(
  `GPU validation gate OK: ${ranCount}/${SUITES.length} suites passed with 0 validation errors.\n`
);
