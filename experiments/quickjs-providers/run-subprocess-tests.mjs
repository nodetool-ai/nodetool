import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deepStrictEqual } from "node:assert";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const hostBin = process.env.QJS_HOST_BIN || join(here, "host/build/qjs-provider-host");
const distDir = join(here, "dist");
const bundlePath = join(distDir, "subprocess.mjs");
const fakeCliPath = join(here, "fake-cli.mjs");

if (!existsSync(hostBin)) throw new Error(`Missing host binary: ${hostBin}`);
if (!existsSync(bundlePath)) throw new Error(`Missing bundle: ${bundlePath}. Run node bundle.mjs first.`);

async function runSubCase(testCase, allowedExecutables) {
  const cfgPath = join(distDir, `.cfg-sub-${testCase}-${Date.now()}.json`);
  writeFileSync(cfgPath, JSON.stringify({ allowedExecutables }));
  try {
    const { stdout } = await execFileAsync(
      hostBin,
      [
        "--bundle",
        bundlePath,
        "--config",
        cfgPath,
        "--args",
        JSON.stringify({ testCase, nodeBin: process.execPath, fakeCliPath })
      ],
      { maxBuffer: 8 * 1024 * 1024, timeout: 30_000 }
    );
    return JSON.parse(stdout.trim());
  } finally {
    try {
      unlinkSync(cfgPath);
    } catch {}
  }
}

let failures = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  ${label}: PASS`);
  } catch (err) {
    failures++;
    console.log(`  ${label}: FAIL -> ${err.message}`);
  }
}

console.log("=== Testing Option B C++ subprocess/crypto/loopback primitives ===");

// S1: Allowlist enforcement (fail-closed)
const s1 = await runSubCase("S1", []);
check("S1 (allowlist enforcement)", () => {
  if (!String(s1.caught).includes("Executable not allowed by host grant: /bin/sh")) {
    throw new Error(`Expected allowlist error, got: ${JSON.stringify(s1)}`);
  }
});

// S2: Stdio NDJSON streaming + split lines + stderr
const s2 = await runSubCase("S2", [process.execPath]);
check("S2 (stdio NDJSON + C++ readLines)", () => {
  deepStrictEqual(s2.stdoutLines, [
    { type: "system", received: 1 },
    { type: "delta", text: "Hello from fake CLI" },
    { type: "result", prompt: "hello-ndjson", ok: true }
  ]);
  deepStrictEqual(s2.stderrLines, ["fake-cli diagnostic line"]);
  deepStrictEqual(s2.exit, { code: 0, signal: null });
});

// S3: Local HTTP daemon + freeLoopbackPort + C++ fetch + SIGTERM
const s3 = await runSubCase("S3", [process.execPath]);
check("S3 (freeLoopbackPort + local daemon + fetch + kill)", () => {
  if (!s3.ready || !(s3.port > 0)) throw new Error(`Daemon not ready: ${JSON.stringify(s3)}`);
  deepStrictEqual(s3.generated, { ok: true, echoPrompt: "local-daemon-prompt", port: s3.port });
  deepStrictEqual(s3.exit, { code: 0, signal: null });
});

// S4: Loopback JSON bridge + Web Crypto (getRandomValues + randomUUID + timingSafeEqual)
const s4 = await runSubCase("S4", [process.execPath]);
check("S4 (serveLoopbackJson + Web Crypto auth + MCP JSON-RPC)", () => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s4.uuid)) {
    throw new Error(`Invalid UUID: ${s4.uuid}`);
  }
  if (s4.tokenLength !== 64) throw new Error(`Expected 64-char hex token, got ${s4.tokenLength}`);
  deepStrictEqual(s4.clientOutput, {
    unauthStatus: 401,
    toolsStatus: 200,
    tools: [{ name: "get_weather" }],
    callStatus: 200,
    callResult: { jsonrpc: "2.0", id: 7, result: { city: "Berlin", tempC: 18 } }
  });
  deepStrictEqual(s4.exit, { code: 0, signal: null });
});

// S5: Cancellation of held-open subprocess
const s5 = await runSubCase("S5", [process.execPath]);
check("S5 (cancel held subprocess via SIGTERM)", () => {
  deepStrictEqual(s5.lines, [{ type: "ready" }]);
  if (s5.exit.code !== 143 && s5.exit.signal !== "SIGTERM") {
    throw new Error(`Expected SIGTERM or exit 143, got: ${JSON.stringify(s5.exit)}`);
  }
});

console.log(`\nSubprocess summary: ${failures === 0 ? "ALL PASSED" : `${failures} FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
