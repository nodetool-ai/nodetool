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
  /Metal API Validation.*failed/i,
  /-[A-Za-z0-9_]+ validateWithDevice:.*failed/i,
  /QRhiVulkan:.*validation error/i,
  /QRhiMetal:.*validation error/i
];

const SUITES = [
  { bin: "game-render-tests", offscreen: true },
  { bin: "game-postfx-tests", offscreen: false },
  { bin: "game-sky3d-tests", offscreen: true },
  { bin: "game-effects3d-tests", offscreen: false },
  { bin: "game-decals3d-tests", offscreen: false },
  { bin: "game-hud3d-tests", offscreen: true },
  { bin: "game-material-render-tests", offscreen: false }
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
  const matched = [];
  for (const line of combined.split(/\r?\n/)) {
    if (VALIDATION_ERROR_PATTERNS.some((re) => re.test(line))) {
      matched.push(line.trim());
    }
  }
  if (res.status !== 0) {
    failures.push(
      `${suite.bin}: exited with code ${res.status}\n${combined.slice(-2000)}`
    );
  } else if (matched.length > 0) {
    failures.push(
      `${suite.bin}: detected ${matched.length} graphics validation error(s):\n` +
        matched.slice(0, 10).map((m) => `  - ${m}`).join("\n")
    );
  } else {
    process.stdout.write(`GPU validation OK: ${suite.bin}\n`);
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
