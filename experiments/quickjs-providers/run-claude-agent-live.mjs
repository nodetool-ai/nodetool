import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync, unlinkSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createBlockedHostPlugin } from "./bundle.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const hostBin = process.env.QJS_HOST_BIN || join(here, "host/build/qjs-provider-host");
const distDir = join(here, "dist");
const bundlePath = join(distDir, "claude-agent.mjs");

if (!existsSync(hostBin)) throw new Error(`Missing host binary: ${hostBin}`);

const cliPath =
  process.env.CLAUDE_CLI_PATH ||
  execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
if (!cliPath || !existsSync(cliPath)) {
  throw new Error("Could not locate `claude` CLI binary on PATH");
}

const blocked = new Set();
await build({
  entryPoints: [join(here, "guest/entry-claude-agent.mjs")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile: bundlePath,
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: "none",
  plugins: [createBlockedHostPlugin(blocked)]
});
const bundleKiB = (statSync(bundlePath).size / 1024).toFixed(1);
console.log(
  `Bundled ClaudeAgentProvider: ${bundleKiB} KiB (blocked Node modules: ${[...blocked].sort().join(", ")})`
);
console.log(`Allowlisted CLI binary: ${cliPath}`);

async function runLiveCase(testCase) {
  const cfgPath = join(distDir, `.cfg-claude-${testCase}-${Date.now()}.json`);
  writeFileSync(cfgPath, JSON.stringify({ allowedExecutables: [cliPath] }));
  try {
    const { stdout, stderr } = await execFileAsync(
      hostBin,
      [
        "--bundle",
        bundlePath,
        "--config",
        cfgPath,
        "--args",
        JSON.stringify({ testCase, cliPath, model: "sonnet" })
      ],
      { maxBuffer: 16 * 1024 * 1024, timeout: 120_000 }
    );
    return { ok: true, result: JSON.parse(stdout.trim()), stderr: stderr.trim() };
  } catch (err) {
    return {
      ok: false,
      error: err.stderr?.trim() || err.message,
      stdout: err.stdout?.trim() || ""
    };
  } finally {
    try {
      unlinkSync(cfgPath);
    } catch {}
  }
}

let failures = 0;

// 1. Non-streaming generateMessage with real Claude Sonnet
{
  console.log("\n=== [1/3] ClaudeAgentProvider.generateMessage (sonnet) ===");
  const r = await runLiveCase("non_streaming");
  if (!r.ok) {
    failures++;
    console.log("  FAIL:", r.error);
  } else {
    const m = r.result._hostMetrics;
    const text = String(r.result.message?.content ?? "");
    const ok = text.includes("SONNET_OK_42");
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}: text=${JSON.stringify(text)}`);
    console.log(
      `  usage=${JSON.stringify(r.result.usage)} elapsed=${r.result.elapsedMs.toFixed(0)}ms load=${m.bundleLoadMs.toFixed(1)}ms peak=${(m.peakMallocBytes / 1048576).toFixed(2)}MiB`
    );
  }
}

// 2. Streaming generateMessages with real Claude Sonnet
{
  console.log("\n=== [2/3] ClaudeAgentProvider.generateMessages (sonnet) ===");
  const r = await runLiveCase("streaming");
  if (!r.ok) {
    failures++;
    console.log("  FAIL:", r.error);
  } else {
    const m = r.result._hostMetrics;
    const ok = r.result.chunkCount >= 2 && r.result.hasDoneChunk && r.result.text.trim().length > 0;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}: chunks=${r.result.chunkCount} done=${r.result.hasDoneChunk} text=${JSON.stringify(r.result.text.trim())}`);
    console.log(
      `  usage=${JSON.stringify(r.result.usage)} ttfc=${r.result.ttfcMs?.toFixed(0)}ms elapsed=${r.result.elapsedMs.toFixed(0)}ms peak=${(m.peakMallocBytes / 1048576).toFixed(2)}MiB`
    );
  }
}

// 3. Tool-calling generateLoop with real Claude Sonnet + in-guest MCP executeTool
{
  console.log("\n=== [3/3] ClaudeAgentProvider.generateLoop with tool call (sonnet) ===");
  const r = await runLiveCase("tool_loop");
  if (!r.ok) {
    failures++;
    console.log("  FAIL:", r.error);
  } else {
    const m = r.result._hostMetrics;
    const calledWeather = r.result.toolExecutions.some(
      (t) => t.name === "get_weather" && String(t.args?.city ?? "").toLowerCase().includes("berlin")
    );
    const mentionsTemp = r.result.text.includes("19");
    const ok = calledWeather && mentionsTemp;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}: toolExecutions=${JSON.stringify(r.result.toolExecutions)}`);
    console.log(`  text=${JSON.stringify(r.result.text.trim())}`);
    console.log(
      `  usage=${JSON.stringify(r.result.usage)} ttfc=${r.result.ttfcMs?.toFixed(0)}ms elapsed=${r.result.elapsedMs.toFixed(0)}ms peak=${(m.peakMallocBytes / 1048576).toFixed(2)}MiB`
    );
  }
}

console.log(`\nClaude Agent live summary: ${failures === 0 ? "ALL 3 PASSED" : `${failures} FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
