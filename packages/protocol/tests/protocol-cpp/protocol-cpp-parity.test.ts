/**
 * Parity contract test between C++ `native/protocol` (`protocol_parity_cli`) and
 * TypeScript Zod / `refsOf`. Skips gracefully if `protocol_parity_cli` has not
 * been built yet unless `NODETOOL_REQUIRE_PROTOCOL_CPP=1` is set.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeSketchLayerData } from "../../src/api-schemas/sketch.js";
import { unknownFieldPaths } from "../../src/api-schemas/strict-schema.js";
import { refsOf } from "../../src/closure.js";
import { casesFor } from "../schema-checks/cases.js";
import { CPP_ONLY_TARGETS, TARGETS, schemaOf } from "../schema-checks/targets.js";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../../../..");

const CANDIDATE_BINARIES = [
  process.env.NODETOOL_PROTOCOL_PARITY_CLI,
  resolve(REPO_ROOT, "native/protocol/build-release/protocol_parity_cli"),
  resolve(REPO_ROOT, "native/protocol/build-asan/protocol_parity_cli"),
  resolve(REPO_ROOT, "native/protocol/build/protocol_parity_cli")
].filter((p): p is string => Boolean(p));

const CLI_BIN = CANDIDATE_BINARIES.find((p) => existsSync(p));
const CPP_MODULES = new Set([
  "assets",
  "jobs",
  "threads",
  "messages",
  "projects",
  "timeline",
  "workflows",
  "scripts",
  "storyboards",
  "sketch",
  "jsscript",
  "application"
]);

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, val]) => val !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
      );
    }
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    return v;
  });
}

function toWireJsonValue(value: unknown): { ok: true; hasInput: boolean; value: unknown } | { ok: false } {
  if (value === undefined) return { ok: true, hasInput: false, value: undefined };
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return { ok: false };
    const parsed: unknown = JSON.parse(serialized);
    return { ok: true, hasInput: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

class ParityClient {
  private readonly proc;
  private readonly pending: Array<(line: string) => void> = [];

  constructor(bin: string) {
    this.proc = spawn(bin, [], { stdio: ["pipe", "pipe", "inherit"] });
    const rl = createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => {
      const next = this.pending.shift();
      if (next) next(line);
    });
  }

  async call(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.push((line) => {
        try {
          resolvePromise(JSON.parse(line) as Record<string, unknown>);
        } catch (err) {
          rejectPromise(err);
        }
      });
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  close(): void {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

const describeIfBuilt = CLI_BIN || process.env.NODETOOL_REQUIRE_PROTOCOL_CPP === "1" ? describe : describe.skip;

describeIfBuilt("native/protocol C++ parity against Zod and refsOf", () => {
  let client: ParityClient;

  beforeAll(() => {
    if (!CLI_BIN) {
      throw new Error("protocol_parity_cli binary not found; build native/protocol first.");
    }
    client = new ParityClient(CLI_BIN);
  });

  afterAll(() => {
    client?.close();
  });

  it("matches TypeScript refsOf across locators, storage URLs, asset/entity keys, maps, sketches, and raw text", async () => {
    const a = "0123456789abcdef0123456789abcdef";
    const b = "fedcba9876543210fedcba9876543210";
    const c = "11111111222222223333333344444444";
    const d = "aaaaaaaabbbbbbbbccccccccdddddddd";
    const e = "99999999888888887777777766666666";
    const f = "1234567890abcdef1234567890abcdef";

    const fixtures: string[] = [
      JSON.stringify({
        clips: [
          { assetId: a, uri: `asset://${b}.mp4?v=2#frag` },
          { sourceVideoAssetId: c, preview: `https://host/api/storage/user42/${d}_proxy.mp4` },
          { entity_ids: [e, "short", [f]], durationsByAssetId: { [a]: 500, [c]: 1200, nonHex: 9 } },
          { ignoredKey: "abcdef0123456789abcdef0123456789" }
        ]
      }),
      JSON.stringify({
        layers: [
          {
            data: encodeSketchLayerData({
              version: 1,
              image: `asset://${a}.png`,
              bounds: { x: 0, y: 0, width: 100, height: 100 }
            })
          },
          {
            data: encodeSketchLayerData({
              version: 1,
              image: `/api/storage/${b}_thumb.jpg`,
              bounds: { x: 0, y: 0, width: 50, height: 50 }
            })
          },
          { data: "ntlayer:!!!invalid-base64!!!" }
        ]
      }),
      `not-json text with asset://${a} and https://x/api/storage/${b}.png and /api/storage/u/${c}_thumb.webp`,
      `asset://${d}`,
      JSON.stringify({ empty: [], nested: { asset_ids: [{ nestedObjNotArrayString: e }] } })
    ];

    for (const text of fixtures) {
      const expected = refsOf("timeline", text);
      const reply = await client.call({ op: "refsOf", text });
      expect(reply.refs, `fixture: ${text.slice(0, 120)}`).toEqual(expected);
    }
  });

  for (const target of [...TARGETS, ...CPP_ONLY_TARGETS].filter((t) => CPP_MODULES.has(t.module))) {
    it(`${target.module}.${target.name} matches Zod on wire JSON corpus`, async () => {
      const schema = schemaOf(target);
      let compared = 0;
      let passed = 0;
      let failed = 0;
      let largeCases = 0;
      const mismatches: string[] = [];

      for (const rawCase of casesFor(target)) {
        const wire = toWireJsonValue(rawCase);
        if (!wire.ok) continue;
        if (wire.hasInput) {
          const byteLen = JSON.stringify(wire.value).length;
          if (byteLen > 256_000) {
            largeCases += 1;
            if (largeCases > 4) continue;
          }
        }
        compared += 1;

        const zodRes = schema.safeParse(wire.value);
        const cppRes = await client.call({
          op: "validate",
          module: target.module,
          name: target.name,
          hasInput: wire.hasInput,
          ...(wire.hasInput ? { input: wire.value } : {})
        });

        if (zodRes.success) passed += 1;
        else failed += 1;

        if (cppRes.error) {
          mismatches.push(`CLI error: ${String(cppRes.error)}`);
          break;
        }

        if (Boolean(cppRes.success) !== zodRes.success) {
          if (mismatches.length < 5) {
            mismatches.push(
              `verdict mismatch on ${stable(wire.value).slice(0, 240)}\n` +
                `  zod: ${zodRes.success ? "ok" : JSON.stringify(zodRes.error.issues).slice(0, 300)}\n` +
                `  cpp: ${JSON.stringify(cppRes).slice(0, 300)}`
            );
          }
          continue;
        }

        if (zodRes.success) {
          const expectedData = stable(zodRes.data);
          const actualData = cppRes.hasData ? stable(cppRes.data) : undefined;
          if (expectedData !== actualData && mismatches.length < 5) {
            mismatches.push(
              `output mismatch on ${stable(wire.value).slice(0, 200)}\n` +
                `  zod: ${String(expectedData).slice(0, 300)}\n` +
                `  cpp: ${String(actualData).slice(0, 300)}`
            );
          }
        } else {
          // nlohmann::json stores object keys sorted alphabetically (`std::map`), so sibling
          // map/record issues (e.g. expression curves, record entries) may appear in key-sorted
          // order rather than JS insertion order. Compare the exact multiset of (path, code, message).
          const sortIssues = (list: Array<{ code: string; path: unknown[]; message?: string }>) =>
            list
              .map((i) => ({ code: i.code, path: i.path, message: i.message ?? "" }))
              .sort((a, b) => stable(a).localeCompare(stable(b)));
          const expectedIssues = sortIssues(zodRes.error.issues);
          const actualIssues = sortIssues(
            (cppRes.issues as Array<{ code: string; path: unknown[]; message?: string }>) ?? []
          );
          if (stable(expectedIssues) !== stable(actualIssues) && mismatches.length < 5) {
            mismatches.push(
              `issues mismatch on ${stable(wire.value).slice(0, 200)}\n` +
                `  zod (${expectedIssues.length}): ${stable(expectedIssues).slice(0, 400)}\n` +
                `  cpp (${actualIssues.length}): ${stable(actualIssues).slice(0, 400)}`
            );
          }
          const expectedUnknown = unknownFieldPaths(zodRes.error.issues);
          const actualUnknown = (cppRes.unknownFields as string[] | undefined) ?? null;
          if (stable(expectedUnknown) !== stable(actualUnknown) && mismatches.length < 5) {
            mismatches.push(
              `unknownFields mismatch on ${stable(wire.value).slice(0, 200)}\n` +
                `  zod: ${stable(expectedUnknown)}\n` +
                `  cpp: ${stable(actualUnknown)}`
            );
          }
        }
      }

      expect(mismatches, mismatches.join("\n\n")).toEqual([]);
      expect(compared).toBeGreaterThan(0);
      expect(passed).toBeGreaterThan(0);
      expect(failed).toBeGreaterThan(0);
    }, 120_000);
  }
});
