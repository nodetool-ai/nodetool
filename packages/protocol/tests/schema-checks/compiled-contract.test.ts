/**
 * The compiled schema checks against zod: for every compiled schema, the
 * verdict, the output and the issues must equal zod's on the shipped
 * examples, samples of the schema, and seeded mutations of both.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { COMPILED_SCHEMAS, UnsupportedSchemaError, generateSchema } from "../../scripts/generate-schema-checks.js";
import * as assets from "../../src/schema-checks/assets.js";
import * as jobs from "../../src/schema-checks/jobs.js";
import * as messages from "../../src/schema-checks/messages.js";
import * as projects from "../../src/schema-checks/projects.js";
import * as scripts from "../../src/schema-checks/scripts.js";
import * as sketch from "../../src/schema-checks/sketch.js";
import * as storyboards from "../../src/schema-checks/storyboards.js";
import * as threads from "../../src/schema-checks/threads.js";
import * as timeline from "../../src/schema-checks/timeline.js";
import * as workflows from "../../src/schema-checks/workflows.js";
import { casesFor } from "./cases.js";
import { TARGETS, schemaOf, type Kind } from "./targets.js";

const COMPILED: Record<string, Record<string, { safeParse(value: unknown): any }>> = {
  assets, jobs, messages, projects, scripts, sketch, storyboards, threads, timeline, workflows
};
const here = dirname(fileURLToPath(import.meta.url));

/** JSON with sorted object keys, so key order inside an issue does not count. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
    }
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    return v;
  });
}

function text(result: { success: boolean; data?: unknown; error?: { issues: unknown[] } }): string {
  return result.success ? `ok ${stable(result.data)}` : `fail ${stable(result.error!.issues)}`;
}

describe("compiled schema checks", () => {
  it("compiles exactly the listed targets", () => {
    const listed = Object.entries(COMPILED_SCHEMAS).flatMap(([m, { names }]) => names.map((n) => `${m}.${n}`)).sort();
    expect(TARGETS.map((t) => `${t.module}.${t.name}`).sort()).toEqual(listed);
    for (const name of listed) {
      const [m, n] = name.split(".") as [string, string];
      expect(typeof COMPILED[m]?.[n]?.safeParse, name).toBe("function");
    }
  });

  const perKind = new Map<Kind, number>();
  for (const target of TARGETS) {
    it(`${target.module}.${target.name} equals zod`, () => {
      const schema = schemaOf(target);
      const compiled = COMPILED[target.module]![target.name]!;
      let compared = 0;
      let refused = 0;
      const mismatches: string[] = [];
      for (const value of casesFor(target)) {
        compared++;
        const zodResult = schema.safeParse(value);
        const ourResult = compiled.safeParse(value);
        // The error message is the issue list as JSON, so it also pins the key order.
        const expected = text(zodResult) + (zodResult.success ? "" : zodResult.error.message);
        const actual = text(ourResult) + (ourResult.success ? "" : ourResult.error.message);
        if (expected.startsWith("fail")) refused++;
        if (expected !== actual && mismatches.length < 3) {
          mismatches.push(`input ${stable(value).slice(0, 300)}\nzod      ${expected.slice(0, 600)}\ncompiled ${actual.slice(0, 600)}`);
        }
      }
      perKind.set(target.kind, (perKind.get(target.kind) ?? 0) + compared);
      expect(mismatches, mismatches.join("\n\n")).toEqual([]);
      expect(refused).toBeGreaterThan(0);
      expect(compared - refused).toBeGreaterThan(0);
    }, 120_000);
  }

  it("compares thousands of values per document kind", () => {
    for (const kind of ["timeline", "workflow", "script", "storyboard", "imageDocument"] as const) {
      expect(perKind.get(kind) ?? 0, kind).toBeGreaterThan(2000);
    }
  });

  it("throws the same error class surface as zod's parse", () => {
    const bad = { tracks: 1 };
    expect(() => timeline.timelineDocument.parse(bad)).toThrow();
    const zodError = (() => {
      try {
        schemaOf(TARGETS[0]!).parse(bad);
      } catch (error) {
        return error as z.ZodError;
      }
    })();
    const ours = timeline.timelineDocument.safeParse(bad);
    expect(ours.success).toBe(false);
    expect(stable(ours.error!.issues)).toBe(stable(zodError!.issues));
    const standard = timeline.timelineDocument["~standard"].validate(bad);
    expect("issues" in standard && standard.issues?.length).toBeTruthy();
  });

  it("refuses an unknown construct with its path and name", () => {
    expect(() => generateSchema(z.object({ when: z.date() }))).toThrow(UnsupportedSchemaError);
    expect(() => generateSchema(z.object({ when: z.date() }))).toThrow('Unsupported construct "date" at test.schema.when');
    expect(() => generateSchema(z.string().refine((s) => s.length > 1))).toThrow("refinement not made by rule()");
  });

  it("emits modules without a zod import at run time, eval or Function", () => {
    for (const name of Object.keys(COMPILED_SCHEMAS)) {
      const source = readFileSync(resolve(here, "../../src/schema-checks", `${name}.ts`), "utf8");
      const imports = source.split("\n").filter((line) => line.startsWith("import "));
      expect(imports.length).toBeGreaterThan(0);
      for (const line of imports) {
        if (line.includes('"zod"') || line.includes("/api-schemas/")) expect(line.startsWith("import type "), line).toBe(true);
      }
      expect(source).not.toMatch(/\bnew Function\b|\beval\(|\bFunction\(/);
    }
    const runtime = readFileSync(join(here, "../../src/schema-checks/runtime.ts"), "utf8");
    expect(runtime).not.toMatch(/from "zod"/);
  });
});
