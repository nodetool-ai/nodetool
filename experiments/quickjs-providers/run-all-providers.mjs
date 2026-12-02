// Runs the QuickJS-ng provider bridge experiment across ALL 74 NodeTool
// providers (every PROVIDER_IDS entry + CustomOpenAIProvider + PythonProvider)
// against the local fake server and compares QuickJS-ng directly against plain
// Node.
//
// Usage:
//   node run-all-providers.mjs                         # all 74 providers
//   node run-all-providers.mjs openai ollama elevenlabs
//   node run-all-providers.mjs --category media-http
//   node run-all-providers.mjs --concurrency 6

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync, unlinkSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";

import { PROVIDER_IDS } from "../../packages/protocol/dist/index.js";
import { ALL_PROVIDERS, PROVIDERS_BY_ID, FAKE_CDN_ORIGIN } from "./providers-catalog.mjs";
import { createFakeProviderServer } from "./fake-server.mjs";
import { runProviderCase } from "./guest/run-provider-case.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const hostBin = process.env.QJS_HOST_BIN || join(here, "host/build/qjs-provider-host");
const distDir = join(here, "dist");
const providersDistDir = join(distDir, "providers");

if (!existsSync(hostBin)) {
  throw new Error(`Missing native host binary at ${hostBin}. Build host/ first.`);
}
if (!existsSync(join(distDir, "bundle-sizes.json"))) {
  throw new Error("Missing dist/bundle-sizes.json. Run `node bundle.mjs` first.");
}

// Verify 100% PROVIDER_IDS coverage before running.
{
  const missing = Object.values(PROVIDER_IDS).filter((id) => !PROVIDERS_BY_ID[id]);
  if (missing.length > 0) {
    throw new Error(`providers-catalog.mjs is missing PROVIDER_IDS: ${missing.join(", ")}`);
  }
}

const bundleSizes = JSON.parse(readFileSync(join(distDir, "bundle-sizes.json"), "utf8"));

function isDeepEqual(a, b) {
  try {
    deepStrictEqual(a, b);
    return { equal: true };
  } catch (err) {
    return { equal: false, diff: err.message };
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function classifyFailure(message) {
  const msg = String(message ?? "");
  if (msg.includes("'process' is not defined") || msg.includes("process is not defined")) {
    return "node-global:process";
  }
  if (msg.includes("'Buffer' is not defined") || msg.includes("Buffer is not defined")) {
    return "node-global:Buffer";
  }
  const blocked = /Blocked host\/Node module accessed in QuickJS sandbox: ([^\s\n]+)/.exec(msg);
  if (blocked) {
    return `blocked-module:${blocked[1]}`;
  }
  if (msg.includes("Package asset ") && msg.includes("requested on a non-Node runtime")) {
    return "node-fs:package-asset";
  }
  if (msg.includes("ContextCache") && msg.includes("not a function")) {
    return "node-timer:unref";
  }
  if (msg.includes("Cannot read") || msg.includes("is not a function") || msg.includes("is not defined")) {
    return `js-runtime:${msg.split("\n")[0].slice(0, 80)}`;
  }
  return `other:${msg.split("\n")[0].slice(0, 80)}`;
}

let cfgSeq = 0;

async function runGuest(providerId, configObj, argsObj) {
  const cfgPath = join(distDir, `.cfg-all-${providerId}-${argsObj.testCase}-${++cfgSeq}.json`);
  writeFileSync(cfgPath, JSON.stringify(configObj));
  try {
    const { stdout, stderr } = await execFileAsync(
      hostBin,
      [
        "--bundle",
        join(providersDistDir, `${providerId}.mjs`),
        "--config",
        cfgPath,
        "--args",
        JSON.stringify(argsObj)
      ],
      { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }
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

async function runRawBundle(bundleName) {
  const { stdout } = await execFileAsync(
    hostBin,
    ["--bundle", join(distDir, bundleName)],
    { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }
  );
  return JSON.parse(stdout.trim());
}

// Node parity runner uses a serial queue around globalThis.fetch patching so
// concurrent workers never stomp on each other's originMap.
let nodeFetchLock = Promise.resolve();
const loadedProviderClasses = new Map();

async function loadNodeProviderClass(entry) {
  if (!loadedProviderClasses.has(entry.id)) {
    const mod = await import(join(here, entry.importPath));
    loadedProviderClasses.set(entry.id, mod[entry.exportName]);
  }
  return loadedProviderClasses.get(entry.id);
}

async function runNodeWithOriginMap(entry, originMap, originHeaders, argsObj) {
  const run = async () => {
    const ProviderClass = await loadNodeProviderClass(entry);
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const u = new URL(rawUrl);
      const origin = u.origin.toLowerCase();
      const mappedPrefix = originMap[origin];
      const targetUrl = mappedPrefix
        ? `${mappedPrefix}${rawUrl.slice(u.origin.length)}`
        : rawUrl;

      const headers = new Headers(
        init.headers ?? (input instanceof Request ? input.headers : undefined)
      );
      const overrides = originHeaders[origin];
      if (overrides) {
        for (const [k, v] of Object.entries(overrides)) {
          headers.set(k, v);
        }
      }
      const nextInit = { ...init, headers };
      if (input instanceof Request) {
        return realFetch(new Request(targetUrl, input), nextInit);
      }
      return realFetch(targetUrl, nextInit);
    };
    try {
      const rawResult = await runProviderCase(ProviderClass, argsObj, () => performance.now());
      return { ok: true, result: JSON.parse(JSON.stringify(rawResult)) };
    } catch (err) {
      return { ok: false, error: err?.stack ?? String(err) };
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const next = nodeFetchLock.then(run, run);
  nodeFetchLock = next.catch(() => {});
  return next;
}

function buildOriginMap(entry, baseUrl) {
  const map = {
    [FAKE_CDN_ORIGIN]: `${baseUrl}/cdn`
  };
  if (entry.origin && entry.routePrefix) {
    map[entry.origin.toLowerCase()] = `${baseUrl}${entry.routePrefix}`;
  }
  return map;
}

async function testSingleProvider(entry, fakeServer, baseUrl) {
  const originMap = buildOriginMap(entry, baseUrl);
  const providerKey = entry.defaultApiKey ?? `sk-test-provider-${entry.id}`;
  const hostInjectedKey = entry.defaultApiKey ?? `sk-test-host-${entry.id}`;
  const placeholderKey = entry.defaultApiKey ?? "nt-placeholder-key";

  const makeArgs = (testCase, apiKey, extra = {}) => ({
    testCase,
    model: entry.model,
    mediaOp: entry.suite === "embedding" ? "embedding" : entry.mediaOp,
    kwargs: entry.buildKwargs(apiKey),
    ...(entry.ctorOptions ? { ctorOptions: entry.ctorOptions } : {}),
    ...extra
  });

  const reset = async () => {
    await fetch(`${baseUrl}/__control/reset`, { method: "POST" });
  };
  const state = async () => {
    const r = await fetch(`${baseUrl}/__control/state`);
    return r.json();
  };

  const out = {
    id: entry.id,
    className: entry.exportName,
    category: entry.category,
    suite: entry.suite,
    protocol: entry.protocol,
    bundleBytes: bundleSizes.allProviders?.[entry.id]?.totalBytes ?? null,
    blockedModules: bundleSizes.allProviders?.[entry.id]?.blockedModules ?? [],
    cases: {},
    metrics: {},
    status: "pass",
    blocker: null
  };

  // --- C1: Bundle loads & instantiates in QuickJS-ng ---
  {
    const g = await runGuest(entry.id, { originMap }, makeArgs("C1", providerKey));
    const ok = g.ok && g.result?.ok === true;
    out.cases.C1 = ok
      ? { status: "pass", bundleLoadMs: g.result._hostMetrics.bundleLoadMs }
      : {
          status: "fail",
          stage: g.result?.stage ?? "bundle-load",
          error: g.result?.error?.message ?? g.error,
          cause: classifyFailure(g.result?.error?.message ?? g.error)
        };
    if (g.ok && g.result?._hostMetrics) {
      out.metrics.loadMs = g.result._hostMetrics.bundleLoadMs;
      out.metrics.peakMallocBytes = g.result._hostMetrics.peakMallocBytes;
      out.metrics.qjsMemoryUsedSize = g.result._hostMetrics.qjsMemoryUsedSize;
    }
    if (!ok) {
      out.status = "blocked";
      out.blocker = out.cases.C1.cause;
      return out;
    }
  }

  // --- Non-HTTP probe suites (subprocess, chrome-extension, in-process-native) ---
  if (
    entry.suite === "subprocess-probe" ||
    entry.suite === "extension-probe" ||
    entry.suite === "native-probe"
  ) {
    const g = await runGuest(entry.id, { originMap }, makeArgs("PROBE_BLOCKER", providerKey));
    const errMsg = g.result?.error?.message ?? g.error ?? "";
    out.cases.PROBE = {
      status: g.ok && g.result?.ok ? "expected-blocker" : "unexpected",
      error: errMsg.split("\n")[0].slice(0, 160),
      cause: classifyFailure(errMsg),
      note: entry.expectedBlocker
    };
    out.status = "non-http";
    out.blocker = entry.expectedBlocker;
    return out;
  }

  // --- In-process FakeProvider ---
  if (entry.suite === "fake") {
    const args = makeArgs("FAKE_ALL", providerKey);
    const n = await runNodeWithOriginMap(entry, originMap, {}, args);
    const g = await runGuest(entry.id, { originMap }, args);
    const gOut = g.result ? { ...g.result, elapsedMs: 0, _hostMetrics: undefined } : null;
    const nOut = n.result ? { ...n.result, elapsedMs: 0 } : null;
    if (gOut) delete gOut._hostMetrics;
    const eq = isDeepEqual(gOut, nOut);
    const ok = g.ok && n.ok && g.result?.ok && n.result?.ok && eq.equal;
    out.cases.FAKE_ALL = ok
      ? { status: "pass" }
      : {
          status: "fail",
          error: g.result?.error?.message ?? g.error ?? n.result?.error?.message ?? eq.diff,
          cause: classifyFailure(g.result?.error?.message ?? g.error ?? eq.diff)
        };
    if (!ok) {
      out.status = "blocked";
      out.blocker = out.cases.FAKE_ALL.cause;
    }
    return out;
  }

  // --- Chat HTTP providers (C2..C7) ---
  if (entry.suite === "chat") {
    // C2: Non-streaming generateMessage parity
    {
      await reset();
      const args = makeArgs("C2", providerKey);
      const n = await runNodeWithOriginMap(entry, originMap, {}, args);
      await reset();
      const g = await runGuest(entry.id, { originMap }, args);
      const ok =
        g.ok &&
        n.ok &&
        g.result?.ok &&
        n.result?.ok &&
        isDeepEqual(g.result.message, n.result.message).equal &&
        isDeepEqual(g.result.usage, n.result.usage).equal;
      out.cases.C2 = ok
        ? { status: "pass" }
        : {
            status: "fail",
            nodeOk: n.ok && n.result?.ok,
            qjsOk: g.ok && g.result?.ok,
            error: g.result?.error?.message ?? g.error ?? n.result?.error?.message ?? n.error ?? "parity mismatch",
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? "parity mismatch")
          };
    }

    // C3: Streaming generateMessages exact chunk parity
    {
      await reset();
      const args = makeArgs("C3", providerKey);
      const n = await runNodeWithOriginMap(entry, originMap, {}, args);
      await reset();
      const g = await runGuest(entry.id, { originMap }, args);
      const eq = isDeepEqual(g.result?.items, n.result?.items);
      const ok = g.ok && n.ok && g.result?.ok && n.result?.ok && eq.equal;
      out.cases.C3 = ok
        ? { status: "pass", items: g.result.items.length, ttfcMs: g.result.ttfcMs }
        : {
            status: "fail",
            error: g.result?.error?.message ?? g.error ?? n.result?.error?.message ?? eq.diff,
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? eq.diff)
          };
      if (ok) {
        out.metrics.qjsTtfcMs = g.result.ttfcMs;
        out.metrics.nodeTtfcMs = n.result.ttfcMs;
      }
    }

    // C4: Streaming tool call parity
    {
      await reset();
      const args = makeArgs("C4", providerKey);
      const n = await runNodeWithOriginMap(entry, originMap, {}, args);
      await reset();
      const g = await runGuest(entry.id, { originMap }, args);
      const normalizeToolItems = (items) =>
        Array.isArray(items)
          ? items.map((item) =>
              item &&
              typeof item.id === "string" &&
              /^tool_[a-z0-9]+_\d+$/.test(item.id)
                ? { ...item, id: item.id.replace(/^tool_[a-z0-9]+_/, "tool_<ts>_") }
                : item
            )
          : items;
      const eq = isDeepEqual(normalizeToolItems(g.result?.items), normalizeToolItems(n.result?.items));
      const toolCalls = (g.result?.items ?? []).filter(
        (i) => i && typeof i.name === "string" && "args" in i
      );
      const ok = g.ok && n.ok && g.result?.ok && n.result?.ok && eq.equal && toolCalls.length > 0;
      out.cases.C4 = ok
        ? { status: "pass", toolCalls: toolCalls.length }
        : {
            status: "fail",
            error: g.result?.error?.message ?? g.error ?? n.result?.error?.message ?? eq.diff ?? "no tool_call",
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? eq.diff)
          };
    }

    // C5: Cancel held-open stream + server socket closed
    {
      await reset();
      const args = makeArgs("C5", providerKey);
      const n = await runNodeWithOriginMap(entry, originMap, {}, args);
      const nState = await state();
      await reset();
      const g = await runGuest(entry.id, { originMap }, args);
      const gState = await state();
      const ok =
        g.ok &&
        n.ok &&
        g.result?.ok &&
        n.result?.ok &&
        g.result.signalAborted === true &&
        g.result.rejected === n.result.rejected &&
        gState.activeHeldCount === 0 &&
        gState.heldClosedCount >= 1 &&
        nState.activeHeldCount === 0;
      out.cases.C5 = ok
        ? { status: "pass", rejected: g.result.rejected }
        : {
            status: "fail",
            error:
              g.result?.error?.message ??
              g.error ??
              `activeHeld=${gState.activeHeldCount} closed=${gState.heldClosedCount} qjsRej=${g.result?.rejected} nodeRej=${n.result?.rejected}`,
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? "cancel mismatch")
          };
    }

    // C6: 429 error parity
    {
      await reset();
      const args = makeArgs("C6", providerKey);
      const n = await runNodeWithOriginMap(entry, originMap, {}, args);
      await reset();
      const g = await runGuest(entry.id, { originMap }, args);
      const ok =
        g.ok &&
        n.ok &&
        g.result?.ok &&
        n.result?.ok &&
        g.result.error?.name === n.result.error?.name &&
        g.result.error?.status === n.result.error?.status;
      out.cases.C6 = ok
        ? { status: "pass", errorName: g.result.error.name, statusCode: g.result.error.status }
        : {
            status: "fail",
            error: `qjs=${JSON.stringify(g.result?.error ?? g.error)} node=${JSON.stringify(n.result?.error ?? n.error)}`,
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? "429 mismatch")
          };
    }

    // C7: Auth header (provider key + host-injected secret)
    if (entry.hasAuth) {
      await reset();
      const g1 = await runGuest(entry.id, { originMap }, makeArgs("C7_provider", providerKey));
      const s1 = await state();
      const last1 = s1.requests.at(-1);
      const mode1Ok =
        g1.ok &&
        g1.result?.ok &&
        last1?.headers?.[entry.authHeader] === entry.formatAuth(providerKey);

      await reset();
      const originHeaders = {
        [entry.origin.toLowerCase()]: {
          [entry.authHeader]: entry.formatAuth(hostInjectedKey)
        }
      };
      const g2 = await runGuest(
        entry.id,
        { originMap, originHeaders },
        makeArgs("C7_host", placeholderKey)
      );
      const s2 = await state();
      const last2 = s2.requests.at(-1);
      const mode2Ok =
        g2.ok &&
        g2.result?.ok &&
        last2?.headers?.[entry.authHeader] === entry.formatAuth(hostInjectedKey);

      out.cases.C7 =
        mode1Ok && mode2Ok
          ? { status: "pass" }
          : {
              status: "fail",
              mode1Ok,
              mode2Ok,
              error: g1.result?.error?.message ?? g2.result?.error?.message ?? "auth header mismatch",
              cause: classifyFailure(g1.result?.error?.message ?? g2.result?.error?.message ?? "auth mismatch")
            };
    }
  }

  // --- Embedding & Media HTTP providers (M1..M3) ---
  if (entry.suite === "embedding" || entry.suite === "media") {
    // M1: Primary capability parity vs Node
    {
      await reset();
      const args = makeArgs("M1", providerKey);
      const n = await runNodeWithOriginMap(entry, originMap, {}, args);
      await reset();
      const g = await runGuest(entry.id, { originMap }, args);
      const eq = isDeepEqual(g.result?.output, n.result?.output);
      const ok = g.ok && n.ok && g.result?.ok && n.result?.ok && eq.equal;
      out.cases.M1 = ok
        ? { status: "pass", output: g.result.output }
        : {
            status: "fail",
            nodeOk: n.ok && n.result?.ok,
            qjsOk: g.ok && g.result?.ok,
            nodeError: n.result?.error?.message ?? n.error ?? null,
            error: g.result?.error?.message ?? g.error ?? eq.diff,
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? eq.diff)
          };
    }

    // M2: HTTP error parity vs Node (429 default, or entry.m2Scenario e.g. 400)
    {
      await reset();
      const args = makeArgs("M2", providerKey);
      const errScenario = entry.m2Scenario ?? "429";
      const m2Headers = entry.origin
        ? { [entry.origin.toLowerCase()]: { "x-fake-scenario": errScenario } }
        : {};
      const n = await runNodeWithOriginMap(entry, originMap, m2Headers, args);
      await reset();
      const g = await runGuest(entry.id, { originMap, originHeaders: m2Headers }, args);
      const ok =
        g.ok &&
        n.ok &&
        g.result?.ok &&
        n.result?.ok &&
        g.result.error?.name === n.result.error?.name;
      out.cases.M2 = ok
        ? { status: "pass", errorName: g.result.error.name }
        : {
            status: "fail",
            error: `qjs=${JSON.stringify(g.result?.error ?? g.error)} node=${JSON.stringify(n.result?.error ?? n.error)}`,
            cause: classifyFailure(g.result?.error?.message ?? g.error ?? "429 mismatch")
          };
    }

    // M3: Auth header (provider key + host-injected secret)
    if (entry.hasAuth) {
      await reset();
      const g1 = await runGuest(entry.id, { originMap }, makeArgs("M3_provider", providerKey));
      const s1 = await state();
      const req1 = s1.requests.find((r) => r.vendor !== "cdn");
      const mode1Ok =
        g1.ok &&
        g1.result?.ok &&
        req1?.headers?.[entry.authHeader] === entry.formatAuth(providerKey);

      await reset();
      const originHeaders = {
        [entry.origin.toLowerCase()]: {
          [entry.authHeader]: entry.formatAuth(hostInjectedKey)
        }
      };
      const g2 = await runGuest(
        entry.id,
        { originMap, originHeaders },
        makeArgs("M3_host", placeholderKey)
      );
      const s2 = await state();
      const req2 = s2.requests.find((r) => r.vendor !== "cdn");
      const mode2Ok =
        g2.ok &&
        g2.result?.ok &&
        req2?.headers?.[entry.authHeader] === entry.formatAuth(hostInjectedKey);

      out.cases.M3 =
        mode1Ok && mode2Ok
          ? { status: "pass" }
          : {
              status: "fail",
              mode1Ok,
              mode2Ok,
              error: g1.result?.error?.message ?? g2.result?.error?.message ?? "auth header mismatch",
              cause: classifyFailure(g1.result?.error?.message ?? g2.result?.error?.message ?? "auth mismatch")
            };
    }
  }

  const failedCases = Object.entries(out.cases).filter(([, c]) => c.status === "fail");
  if (failedCases.length > 0) {
    out.status = "blocked";
    out.blocker = failedCases[0][1].cause ?? failedCases[0][1].error;
  }
  return out;
}

// Parse CLI filters
const args = process.argv.slice(2);
let filterCategory = null;
let concurrency = 6;
const selectedIds = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--category" && args[i + 1]) {
    filterCategory = args[++i];
  } else if (args[i] === "--concurrency" && args[i + 1]) {
    concurrency = Math.max(1, Number(args[++i]) || 6);
  } else if (PROVIDERS_BY_ID[args[i]]) {
    selectedIds.push(args[i]);
  }
}

const targetProviders =
  selectedIds.length > 0
    ? selectedIds.map((id) => PROVIDERS_BY_ID[id])
    : filterCategory
      ? ALL_PROVIDERS.filter((p) => p.category === filterCategory)
      : ALL_PROVIDERS;

console.log(
  `Running QuickJS-ng provider experiment across ${targetProviders.length}/${ALL_PROVIDERS.length} providers (concurrency=${concurrency})...`
);

// Measure combined layer benchmarks once
const layerBenchmarks = {};
if (selectedIds.length === 0 && !filterCategory) {
  for (const [label, file] of [
    ["protocolAndConfig", "protocol-config-base.mjs"],
    ["sharedBase", "shared-base.mjs"],
    ["allVendors4", "all-vendors.mjs"],
    ["allHttpProviders", "all-http-providers.mjs"]
  ]) {
    if (!existsSync(join(distDir, file))) continue;
    const loads = [];
    let peak = 0;
    let used = 0;
    let errMsg = null;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await runRawBundle(file);
        loads.push(res._hostMetrics.bundleLoadMs);
        peak = Math.max(peak, res._hostMetrics.peakMallocBytes);
        used = res._hostMetrics.qjsMemoryUsedSize;
      } catch (err) {
        errMsg = err.stderr?.trim() || err.message;
        break;
      }
    }
    layerBenchmarks[label] = errMsg
      ? { error: errMsg }
      : {
          medianLoadMs: median(loads),
          peakMallocBytes: peak,
          qjsMemoryUsedSize: used
        };
  }
}

// Run workers, each with its own isolated fake server instance.
const queue = [...targetProviders];
const results = new Map();

async function worker() {
  const srv = createFakeProviderServer();
  const { baseUrl } = await srv.start();
  try {
    while (queue.length > 0) {
      const entry = queue.shift();
      const res = await testSingleProvider(entry, srv, baseUrl);
      results.set(entry.id, res);
      const caseSummary = Object.entries(res.cases)
        .map(([k, v]) => `${k}:${v.status === "pass" ? "ok" : v.status === "expected-blocker" ? "non-http" : "FAIL"}`)
        .join(" ");
      const tag =
        res.status === "pass"
          ? "PASS    "
          : res.status === "non-http"
            ? "NON-HTTP"
            : "BLOCKED ";
      console.log(
        `  [${tag}] ${res.id.padEnd(21)} (${res.category.padEnd(17)}) ${caseSummary}${res.blocker && res.status === "blocked" ? `  <- ${res.blocker}` : ""}`
      );
    }
  } finally {
    await srv.stop();
  }
}

const workerCount = Math.min(concurrency, targetProviders.length);
await Promise.all(Array.from({ length: workerCount }, () => worker()));

const orderedResults = targetProviders.map((p) => results.get(p.id));
const passed = orderedResults.filter((r) => r.status === "pass");
const blocked = orderedResults.filter((r) => r.status === "blocked");
const nonHttp = orderedResults.filter((r) => r.status === "non-http");

const blockerHistogram = {};
for (const r of blocked) {
  blockerHistogram[r.blocker] = (blockerHistogram[r.blocker] ?? 0) + 1;
}

const report = {
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  totalCatalogProviders: ALL_PROVIDERS.length,
  testedProviders: orderedResults.length,
  summary: {
    pass: passed.length,
    blocked: blocked.length,
    nonHttp: nonHttp.length,
    blockerHistogram
  },
  layerBenchmarks,
  providers: orderedResults
};

writeFileSync(join(distDir, "all-providers-report.json"), JSON.stringify(report, null, 2));

console.log("\n=== ALL-PROVIDERS SUMMARY ===");
console.log(
  `  PASS: ${passed.length}  |  BLOCKED (HTTP/JS): ${blocked.length}  |  NON-HTTP (subprocess/extension/native): ${nonHttp.length}  |  TOTAL: ${orderedResults.length}`
);
if (blocked.length > 0) {
  console.log("\n  Blockers by root cause:");
  for (const [cause, count] of Object.entries(blockerHistogram).sort((a, b) => b[1] - a[1])) {
    const names = blocked.filter((r) => r.blocker === cause).map((r) => r.id).join(", ");
    console.log(`    ${String(count).padStart(2)}x  ${cause}  [${names}]`);
  }
}
console.log(`\nReport written to ${join(distDir, "all-providers-report.json")}`);
