import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deepStrictEqual } from "node:assert";
import { performance } from "node:perf_hooks";

import { createFakeProviderServer } from "./fake-server.mjs";
import { runCase } from "./guest/run-case.mjs";

import { OpenAIProvider } from "../../packages/runtime/dist/providers/openai-provider.js";
import { GroqProvider } from "../../packages/runtime/dist/providers/groq-provider.js";
import { AnthropicProvider } from "../../packages/runtime/dist/providers/anthropic-provider.js";
import { GeminiProvider } from "../../packages/runtime/dist/providers/gemini-provider.js";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const hostBin = process.env.QJS_HOST_BIN || join(here, "host/build/qjs-provider-host");
const distDir = join(here, "dist");

if (!existsSync(hostBin)) {
  throw new Error(`Missing native host binary at ${hostBin}. Build host/ first.`);
}

const VENDORS = {
  openai: {
    origin: "https://api.openai.com",
    routePrefix: "/openai",
    fakeModel: "gpt-4o-mini",
    liveModel: "gpt-4o-mini",
    envKey: "OPENAI_API_KEY",
    authHeader: "authorization",
    formatAuth: (k) => `Bearer ${k}`,
    createNode: (apiKey) => new OpenAIProvider({ OPENAI_API_KEY: apiKey })
  },
  groq: {
    origin: "https://api.groq.com",
    routePrefix: "/groq",
    fakeModel: "llama-3.3-70b-versatile",
    liveModel: "llama-3.1-8b-instant",
    envKey: "GROQ_API_KEY",
    authHeader: "authorization",
    formatAuth: (k) => `Bearer ${k}`,
    createNode: (apiKey) => new GroqProvider({ GROQ_API_KEY: apiKey })
  },
  anthropic: {
    origin: "https://api.anthropic.com",
    routePrefix: "/anthropic",
    fakeModel: "claude-haiku-4-5",
    liveModel: "claude-3-5-haiku-latest",
    envKey: "ANTHROPIC_API_KEY",
    authHeader: "x-api-key",
    formatAuth: (k) => k,
    createNode: (apiKey) => new AnthropicProvider({ ANTHROPIC_API_KEY: apiKey })
  },
  gemini: {
    origin: "https://generativelanguage.googleapis.com",
    routePrefix: "/gemini",
    fakeModel: "gemini-2.5-flash",
    liveModel: "gemini-2.5-flash-lite",
    envKey: "GEMINI_API_KEY",
    authHeader: "x-goog-api-key",
    formatAuth: (k) => k,
    createNode: (apiKey) => new GeminiProvider({ GEMINI_API_KEY: apiKey })
  }
};

function isDeepEqual(a, b) {
  try {
    deepStrictEqual(a, b);
    return { equal: true };
  } catch (err) {
    return { equal: false, diff: err.message };
  }
}

async function runGuest(vendor, configObj, argsObj) {
  const cfgPath = join(distDir, `.cfg-${vendor}-${argsObj.testCase}-${Date.now()}.json`);
  writeFileSync(cfgPath, JSON.stringify(configObj));
  try {
    const { stdout, stderr } = await execFileAsync(
      hostBin,
      [
        "--bundle",
        join(distDir, `${vendor}.mjs`),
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

async function runNodeWithOriginMap(vendor, originMap, originHeaders, argsObj) {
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
    const provider = VENDORS[vendor].createNode(argsObj.apiKey);
    const rawResult = await runCase(provider, argsObj, () => performance.now());
    // Round-trip through JSON identically to the QuickJS host stdout boundary
    // so optional `undefined` properties compare symmetrically.
    const result = JSON.parse(JSON.stringify(rawResult));
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err?.stack ?? String(err) };
  } finally {
    globalThis.fetch = realFetch;
  }
}

async function controlReset(baseUrl) {
  await fetch(`${baseUrl}/__control/reset`, { method: "POST" });
}

async function controlState(baseUrl) {
  const res = await fetch(`${baseUrl}/__control/state`);
  return res.json();
}

const fakeServer = createFakeProviderServer();
const { baseUrl } = await fakeServer.start();

const originMap = {};
for (const [vendor, info] of Object.entries(VENDORS)) {
  originMap[info.origin] = `${baseUrl}${info.routePrefix}`;
}

const report = {
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  sandboxIsolation: null,
  layerBenchmarks: {},
  results: {},
  measurements: {},
  liveApi: {}
};

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function runRawBundle(bundleName) {
  const { stdout } = await execFileAsync(
    hostBin,
    ["--bundle", join(distDir, bundleName)],
    { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }
  );
  return JSON.parse(stdout.trim());
}

const enableLiveApi = process.argv.includes("--live");
const skipLayerBench = process.argv.includes("--skip-layer-bench");
const cliVendors = process.argv.slice(2).filter((a) => VENDORS[a]);
const vendorList = cliVendors.length > 0 ? cliVendors : Object.keys(VENDORS);

try {
  // Verify blocked host/Node modules fail loudly inside the QuickJS-ng guest.
  {
    const probe = await runRawBundle("blocked-probe.mjs");
    const passed =
      typeof probe.blockedError === "string" &&
      probe.blockedError.includes("Blocked host/Node module accessed in QuickJS sandbox: node:fs");
    report.sandboxIsolation = { status: passed ? "pass" : "fail", blockedError: probe.blockedError };
    console.log(`=== Sandbox isolation check: ${passed ? "PASS" : "FAIL"} (${probe.blockedError}) ===`);
    if (!passed) process.exitCode = 1;
  }

  // Measure shared baseline layers (median of 3 runs each).
  if (!skipLayerBench) for (const [label, file] of [
    ["protocolAndConfig", "protocol-config-base.mjs"],
    ["sharedBase", "shared-base.mjs"],
    ["allVendorsCombined", "all-vendors.mjs"]
  ]) {
    if (!existsSync(join(distDir, file))) continue;
    const loads = [];
    let peak = 0;
    let used = 0;
    for (let i = 0; i < 3; i++) {
      const res = await runRawBundle(file);
      loads.push(res._hostMetrics.bundleLoadMs);
      peak = Math.max(peak, res._hostMetrics.peakMallocBytes);
      used = res._hostMetrics.qjsMemoryUsedSize;
    }
    report.layerBenchmarks[label] = {
      medianLoadMs: median(loads),
      peakMallocBytes: peak,
      qjsMemoryUsedSize: used
    };
  }

  for (const vendor of vendorList) {
    const info = VENDORS[vendor];
    console.log(`\n=== Testing ${vendor} ===`);
    report.results[vendor] = {};
    report.measurements[vendor] = {};

    const providerKey = `sk-test-provider-${vendor}`;
    const hostInjectedKey = `sk-test-host-${vendor}`;
    const placeholderKey = "nt-placeholder-key";

    // C1: Bundle loads in guest (3 samples for median load time)
    {
      const loadSamples = [];
      let g = null;
      for (let i = 0; i < 3; i++) {
        g = await runGuest(
          vendor,
          { originMap },
          { testCase: "C1", model: info.fakeModel, apiKey: providerKey }
        );
        if (g.ok && g.result._hostMetrics) {
          loadSamples.push(g.result._hostMetrics.bundleLoadMs);
        }
      }
      const passed =
        g.ok &&
        g.result.ok &&
        g.result.hasGenerateMessage &&
        g.result.hasGenerateMessages;
      const medianLoadMs = loadSamples.length > 0 ? median(loadSamples) : null;
      report.results[vendor].C1 = {
        status: passed ? "pass" : "fail",
        medianLoadMs,
        guest: g
      };
      if (g.ok && g.result._hostMetrics) {
        report.measurements[vendor].bundleLoadMs = medianLoadMs;
        report.measurements[vendor].c1PeakMallocBytes = g.result._hostMetrics.peakMallocBytes;
      }
      console.log(`  C1 (load): ${passed ? "PASS" : "FAIL"}${passed ? ` (median ${medianLoadMs.toFixed(1)} ms)` : ` -> ${g.error}`}`);
    }

    // C2: Non-streaming message text + usage vs plain Node
    {
      await controlReset(baseUrl);
      const args = { testCase: "C2", model: info.fakeModel, apiKey: providerKey };
      const n = await runNodeWithOriginMap(vendor, originMap, {}, args);
      const g = await runGuest(vendor, { originMap }, args);
      let passed = false;
      let diff = null;
      if (n.ok && g.ok) {
        const msgEq = isDeepEqual(g.result.message, n.result.message);
        const usageEq = isDeepEqual(g.result.usage, n.result.usage);
        passed = msgEq.equal && usageEq.equal;
        if (!passed) diff = { msg: msgEq.diff, usage: usageEq.diff };
      }
      report.results[vendor].C2 = {
        status: passed ? "pass" : "fail",
        node: n,
        guest: g,
        diff
      };
      console.log(`  C2 (non-streaming): ${passed ? "PASS" : "FAIL"}${!passed ? ` -> ${JSON.stringify(diff ?? g.error ?? n.error)}` : ""}`);
    }

    // C3: Streaming chunks exact match vs plain Node + 5-sample median TTFC
    {
      await controlReset(baseUrl);
      const args = { testCase: "C3", model: info.fakeModel, apiKey: providerKey };
      const nodeTtfcs = [];
      const guestTtfcs = [];
      let n = null;
      let g = null;
      for (let i = 0; i < 5; i++) {
        n = await runNodeWithOriginMap(vendor, originMap, {}, args);
        if (n.ok && typeof n.result.ttfcMs === "number") nodeTtfcs.push(n.result.ttfcMs);
        g = await runGuest(vendor, { originMap }, args);
        if (g.ok && typeof g.result.ttfcMs === "number") guestTtfcs.push(g.result.ttfcMs);
      }
      let passed = false;
      let diff = null;
      if (n.ok && g.ok) {
        const itemsEq = isDeepEqual(g.result.items, n.result.items);
        const usageEq = isDeepEqual(g.result.usage, n.result.usage);
        passed = itemsEq.equal && usageEq.equal && g.result.items.length > 0;
        if (!passed) diff = { items: itemsEq.diff, usage: usageEq.diff };
      }
      const nodeMedianTtfc = nodeTtfcs.length ? median(nodeTtfcs) : null;
      const guestMedianTtfc = guestTtfcs.length ? median(guestTtfcs) : null;
      report.results[vendor].C3 = {
        status: passed ? "pass" : "fail",
        node: n,
        guest: g,
        diff
      };
      if (n.ok && g.ok) {
        report.measurements[vendor].nodeTtfcMs = nodeMedianTtfc;
        report.measurements[vendor].guestTtfcMs = guestMedianTtfc;
        report.measurements[vendor].c3PeakMallocBytes =
          g.result._hostMetrics?.peakMallocBytes ?? null;
        report.measurements[vendor].c3QjsMemoryUsedBytes =
          g.result._hostMetrics?.qjsMemoryUsedSize ?? null;
      }
      console.log(
        `  C3 (streaming parity): ${passed ? "PASS" : "FAIL"}${
          passed
            ? ` (chunks=${g.result.items.length}, nodeTTFC=${nodeMedianTtfc.toFixed(2)}ms, qjsTTFC=${guestMedianTtfc.toFixed(2)}ms)`
            : ` -> ${JSON.stringify(diff ?? g.error ?? n.error)}`
        }`
      );
    }

    // C4: Streaming tool call with complete, valid JSON args vs plain Node
    {
      await controlReset(baseUrl);
      const args = { testCase: "C4", model: info.fakeModel, apiKey: providerKey };
      const n = await runNodeWithOriginMap(vendor, originMap, {}, args);
      const g = await runGuest(vendor, { originMap }, args);
      let passed = false;
      let diff = null;
      if (n.ok && g.ok) {
        const itemsEq = isDeepEqual(g.result.items, n.result.items);
        const toolCall = g.result.items.find((it) => it && typeof it === "object" && "name" in it && "args" in it);
        const argsEq = toolCall
          ? isDeepEqual(toolCall.args, { city: "Berlin", unit: "celsius" })
          : { equal: false, diff: "No tool call item yielded" };
        passed = itemsEq.equal && argsEq.equal && toolCall?.name === "get_weather";
        if (!passed) diff = { items: itemsEq.diff, args: argsEq.diff };
      }
      report.results[vendor].C4 = {
        status: passed ? "pass" : "fail",
        node: n,
        guest: g,
        diff
      };
      console.log(`  C4 (streaming tool call): ${passed ? "PASS" : "FAIL"}${!passed ? ` -> ${JSON.stringify(diff ?? g.error ?? n.error)}` : ""}`);
    }

    // C5: Cancel during held-open stream
    {
      await controlReset(baseUrl);
      const args = { testCase: "C5", model: info.fakeModel, apiKey: providerKey };
      const n = await runNodeWithOriginMap(vendor, originMap, {}, args);
      const nodeSrv = await controlState(baseUrl);

      await controlReset(baseUrl);
      const g = await runGuest(vendor, { originMap }, args);
      const guestSrv = await controlState(baseUrl);

      const nodeClosed = (nodeSrv.heldClosedByVendor[vendor] ?? 0) === 1 && nodeSrv.activeHeldCount === 0;
      const guestClosed = (guestSrv.heldClosedByVendor[vendor] ?? 0) === 1 && guestSrv.activeHeldCount === 0;
      const rejectParity = g.result?.rejected === n.result?.rejected;
      const passed =
        n.ok &&
        g.ok &&
        g.result.signalAborted &&
        g.result.itemsBeforeAbort.length >= 1 &&
        rejectParity &&
        nodeClosed &&
        guestClosed;

      report.results[vendor].C5 = {
        status: passed ? "pass" : "fail",
        node: n,
        guest: g,
        nodeServerClosed: nodeClosed,
        guestServerClosed: guestClosed
      };
      console.log(
        `  C5 (cancel held stream): ${passed ? "PASS" : "FAIL"} (guestRejected=${g.result?.rejected}, guestServerClosed=${guestClosed}, nodeRejected=${n.result?.rejected}, nodeServerClosed=${nodeClosed})`
      );
    }

    // C6: 429 with retry-after surfaces same error type & message as plain Node
    {
      await controlReset(baseUrl);
      const args = { testCase: "C6", model: info.fakeModel, apiKey: providerKey };
      const n = await runNodeWithOriginMap(vendor, originMap, {}, args);
      const nodeSrv = await controlState(baseUrl);

      await controlReset(baseUrl);
      const g = await runGuest(vendor, { originMap }, args);
      const guestSrv = await controlState(baseUrl);

      let passed = false;
      let diff = null;
      if (n.ok && g.ok && n.result.ok && g.result.ok) {
        const errEq = isDeepEqual(g.result.error, n.result.error);
        const attemptsEq =
          nodeSrv.requestCountByVendor[vendor] === guestSrv.requestCountByVendor[vendor];
        passed = errEq.equal && attemptsEq;
        if (!passed) {
          diff = {
            error: errEq.diff,
            nodeAttempts: nodeSrv.requestCountByVendor[vendor],
            guestAttempts: guestSrv.requestCountByVendor[vendor]
          };
        }
      }
      report.results[vendor].C6 = {
        status: passed ? "pass" : "fail",
        node: n,
        guest: g,
        nodeAttempts: nodeSrv.requestCountByVendor[vendor],
        guestAttempts: guestSrv.requestCountByVendor[vendor],
        diff
      };
      console.log(
        `  C6 (429 + retry-after): ${passed ? "PASS" : "FAIL"}${
          passed
            ? ` (type=${g.result.error.constructorName}, attempts=${guestSrv.requestCountByVendor[vendor]})`
            : ` -> ${JSON.stringify(diff ?? g.error ?? n.error)}`
        }`
      );
    }

    // C7: API key modes — Mode 1 (provider key) vs Mode 2 (placeholder + host header)
    {
      await controlReset(baseUrl);
      const g1 = await runGuest(
        vendor,
        { originMap },
        { testCase: "C7_provider", model: info.fakeModel, apiKey: providerKey }
      );
      const srv1 = await controlState(baseUrl);
      const hdr1 = srv1.requests.at(-1)?.headers?.[info.authHeader];
      const mode1Ok = g1.ok && hdr1 === info.formatAuth(providerKey);

      await controlReset(baseUrl);
      const originHeaders = {
        [info.origin]: {
          [info.authHeader]: info.formatAuth(hostInjectedKey)
        }
      };
      const g2 = await runGuest(
        vendor,
        { originMap, originHeaders },
        { testCase: "C7_host", model: info.fakeModel, apiKey: placeholderKey }
      );
      const srv2 = await controlState(baseUrl);
      const req2Headers = srv2.requests.at(-1)?.headers ?? {};
      const hdr2 = req2Headers[info.authHeader];
      const placeholderLeaked = Object.values(req2Headers).some((v) =>
        String(v).includes(placeholderKey)
      );
      const mode2Ok =
        g2.ok && hdr2 === info.formatAuth(hostInjectedKey) && !placeholderLeaked;

      const passed = mode1Ok && mode2Ok;
      report.results[vendor].C7 = {
        status: passed ? "pass" : "fail",
        mode1ProviderKey: { ok: mode1Ok, observedHeaderMatch: hdr1 === info.formatAuth(providerKey) },
        mode2HostInjected: {
          ok: mode2Ok,
          observedHeaderMatch: hdr2 === info.formatAuth(hostInjectedKey),
          placeholderLeaked
        }
      };
      console.log(
        `  C7 (auth header modes): ${passed ? "PASS" : "FAIL"} (providerKey=${mode1Ok}, hostInjected=${mode2Ok}, leaked=${placeholderLeaked})`
      );
    }

    // Optional live API test (C2 + C3) only when explicitly requested with --live.
    const liveKey = enableLiveApi ? process.env[info.envKey] : undefined;
    if (liveKey && liveKey.trim().length > 0) {
      console.log(`  Live API (${info.liveModel}): running C2 and C3...`);
      const livePrompt = "Reply with the single word: pong";
      const liveOriginHeaders = {
        [info.origin]: {
          [info.authHeader]: info.formatAuth(liveKey.trim())
        }
      };

      const nC2 = await runNodeWithOriginMap(
        vendor,
        {},
        {},
        {
          testCase: "C2",
          model: info.liveModel,
          apiKey: liveKey.trim(),
          prompt: livePrompt,
          maxTokens: 16
        }
      );
      const gC2 = await runGuest(
        vendor,
        { originHeaders: liveOriginHeaders },
        {
          testCase: "C2",
          model: info.liveModel,
          apiKey: "nt-live-placeholder",
          prompt: livePrompt,
          maxTokens: 16
        }
      );

      const nC3 = await runNodeWithOriginMap(
        vendor,
        {},
        {},
        {
          testCase: "C3",
          model: info.liveModel,
          apiKey: liveKey.trim(),
          prompt: livePrompt,
          maxTokens: 16
        }
      );
      const gC3 = await runGuest(
        vendor,
        { originHeaders: liveOriginHeaders },
        {
          testCase: "C3",
          model: info.liveModel,
          apiKey: "nt-live-placeholder",
          prompt: livePrompt,
          maxTokens: 16
        }
      );

      const c2Ok =
        nC2.ok &&
        gC2.ok &&
        Boolean(gC2.result?.message?.content) &&
        (gC2.result?.usage?.outputTokens ?? 0) > 0;
      const c3Ok =
        nC3.ok &&
        gC3.ok &&
        Array.isArray(gC3.result?.items) &&
        gC3.result.items.some((x) => x?.type === "chunk" && x.content) &&
        gC3.result.items.some((x) => x?.type === "chunk" && x.done === true);

      report.liveApi[vendor] = {
        model: info.liveModel,
        C2: {
          status: c2Ok ? "pass" : "fail",
          nodeUsage: nC2.result?.usage ?? null,
          guestUsage: gC2.result?.usage ?? null,
          guestText: gC2.result?.message?.content ?? null,
          error: gC2.error ?? nC2.error ?? null
        },
        C3: {
          status: c3Ok ? "pass" : "fail",
          nodeChunks: nC3.result?.items?.length ?? 0,
          guestChunks: gC3.result?.items?.length ?? 0,
          nodeTtfcMs: nC3.result?.ttfcMs ?? null,
          guestTtfcMs: gC3.result?.ttfcMs ?? null,
          guestUsage: gC3.result?.usage ?? null,
          error: gC3.error ?? nC3.error ?? null
        }
      };
      console.log(
        `  Live API C2=${c2Ok ? "PASS" : "FAIL"} C3=${c3Ok ? "PASS" : "FAIL"}`
      );
    }
  }
} finally {
  await fakeServer.stop();
}

writeFileSync(join(distDir, "results.json"), JSON.stringify(report, null, 2));

let failures = report.sandboxIsolation?.status === "pass" ? 0 : 1;
for (const [vendor, cases] of Object.entries(report.results)) {
  for (const [c, r] of Object.entries(cases)) {
    if (r.status !== "pass") failures++;
  }
}
console.log(`\nSummary: ${failures === 0 ? "ALL PASSED" : `${failures} FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
