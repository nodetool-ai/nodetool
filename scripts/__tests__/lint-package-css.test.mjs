import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareCssBaselines,
  lintCssContent,
  lintPackageCss,
  validateCssBaseline
} from "../lint-package-css.mjs";

let root;

function write(file, content) {
  const abs = join(root, file);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pkg-css-lint-"));
  write("package.json", {
    workspaces: ["packages/canvas-stage", "packages/ui", "packages/timeline-editor", "packages/sketch-editor"]
  });
  write("packages/canvas-stage/package.json", {
    name: "@nodetool-ai/canvas-stage",
    nodetool: { layer: "FS" }
  });
  write("packages/ui/package.json", {
    name: "@nodetool-ai/ui",
    nodetool: { layer: "F1" }
  });
  write("packages/timeline-editor/package.json", {
    name: "@nodetool-ai/timeline-editor",
    nodetool: { layer: "F3" }
  });
  write("packages/sketch-editor/package.json", {
    name: "@nodetool-ai/sketch-editor",
    nodetool: { layer: "F3" }
  });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("lintPackageCss", () => {
  it("exempts FS stage.css from @layer membership while allowing .nt-stage-* and var fallbacks (B2)", () => {
    write("packages/canvas-stage/src/stage.css", `
      .nt-stage-root {
        isolation: isolate;
        background: var(--nt-canvas-bg, #111111);
      }
      .nt-stage-tile {
        transition: opacity 120ms ease;
      }
      @media (prefers-reduced-motion: reduce) {
        .nt-stage-tile {
          transition: none;
        }
      }
    `);
    const report = lintPackageCss(root);
    expect(report.inspectedFiles).toBe(1);
    expect(report.baseline.files).toEqual({});
  });

  it("enforces layer ownership, selector prefix, token/spacing/type/radius/color rules, FS reservation, and paired reduced-motion (W0-23)", () => {
    write("packages/timeline-editor/src/clean.css", `
      @layer nt.editors {
        .nt-timeline-row {
          color: var(--nt-color-text-primary);
          padding: var(--nt-space-md);
          font-size: var(--nt-font-size-body);
          border-radius: var(--nt-radius-sm);
          transition: opacity var(--nt-motion-fast);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        @layer nt.editors {
          .nt-timeline-row { transition: none; }
        }
      }
    `);
    write("packages/timeline-editor/src/fonts.css", `
      @font-face {
        font-family: "Inter";
        src: url("/api/assets/packages/timeline/fonts/Inter-Variable.ttf") format("truetype");
      }
    `);
    write("packages/timeline-editor/src/bad.css", `
      body { margin: 0; }
      .legacy-panel { color: #ff00aa; transition: transform 150ms ease; }
      .nt-stage-hijack { opacity: 0.5; }
    `);
    write("packages/sketch-editor/src/violations.css", `
      @layer app { :root button { margin: 0; } }
      @layer nt.stage { .nt-other-test { background: var(--nt-canvas-foo); } }
      @layer nt.editors {
        .nt-sketch-a { transition: opacity 1s; padding: 13px; font-size: 13px; border-radius: 3px; color: rgb(5 6 7); border-color: var(--other); }
      }
    `);

    const report = lintPackageCss(root);
    expect(report.inspectedFiles).toBe(4);
    expect(report.baseline.files["packages/timeline-editor/src/clean.css"]).toBeUndefined();
    expect(report.baseline.files["packages/timeline-editor/src/fonts.css"]).toBeUndefined();
    expect(report.baseline.files["packages/timeline-editor/src/bad.css"]).toEqual({
      "layer-membership": 3,
      "global-element-reset": 1,
      "selector-prefix": 2,
      "raw-color": 1,
      "fs-selector-reservation": 1,
      "reduced-motion": 1
    });
    expect(report.baseline.files["packages/sketch-editor/src/violations.css"]).toEqual({
      "layer-membership": 4,
      "global-element-reset": 1,
      "selector-prefix": 1,
      "fs-selector-reservation": 1,
      "raw-spacing": 1,
      "raw-font-size": 1,
      "raw-border-radius": 1,
      "raw-color": 1,
      "token-reference": 1,
      "reduced-motion": 1
    });
  });

  it("counts individual motion violations and only suppresses selectors matched by applicable reduced-motion overrides (W0-23)", () => {
    const counts = lintCssContent("packages/sketch-editor/src/motion.css", `
      @layer nt.editors {
        .nt-sketch-a { transition: opacity var(--nt-motion-fast); }
        .nt-sketch-b { animation: spin var(--nt-motion-spin) linear infinite; }
        .nt-sketch-c { transition: transform var(--nt-motion-normal); }
      }
      @media (prefers-reduced-motion: reduce) {
        @layer nt.editors {
          .nt-sketch-unrelated { transition: none; animation: none; }
          .nt-sketch-a { transition: none; }
          .nt-sketch-b { transition: none; }
        }
      }
    `, { layer: "F3", packageDir: "packages/sketch-editor" });
    // `.nt-sketch-a` is covered; `.nt-sketch-b` only disabled transition (not animation); `.nt-sketch-c` has no override.
    expect(counts).toEqual({ "reduced-motion": 2 });
  });

  it("rejects ineffective reduced-motion overrides (constrained media, earlier order, lower specificity) (W0-23)", () => {
    // 1. Constrained media query does NOT cover unconstrained motion.
    expect(lintCssContent("packages/sketch-editor/src/constrained.css", `
      @layer nt.editors {
        .nt-sketch-btn { transition: opacity var(--nt-motion-fast) ease; }
        @media (max-width: 400px) and (prefers-reduced-motion: reduce) {
          .nt-sketch-btn { transition: none; }
        }
      }
    `, { layer: "F3", packageDir: "packages/sketch-editor" })).toEqual({ "reduced-motion": 1 });

    // 2. Reduced-motion rule before equal-specificity active rule loses by source order.
    expect(lintCssContent("packages/sketch-editor/src/order.css", `
      @layer nt.editors {
        @media (prefers-reduced-motion: reduce) {
          .nt-sketch-btn { transition: none; }
        }
        .nt-sketch-btn { transition: opacity var(--nt-motion-fast) ease; }
      }
    `, { layer: "F3", packageDir: "packages/sketch-editor" })).toEqual({ "reduced-motion": 1 });

    // 3. Lower-specificity base selector loses to active :hover selector.
    expect(lintCssContent("packages/sketch-editor/src/spec.css", `
      @layer nt.editors {
        .nt-sketch-btn:hover { transition: opacity var(--nt-motion-fast) ease; }
        @media (prefers-reduced-motion: reduce) {
          .nt-sketch-btn { transition: none; }
        }
      }
    `, { layer: "F3", packageDir: "packages/sketch-editor" })).toEqual({ "reduced-motion": 1 });

    // 4. Matching :hover specificity after active rule (or !important) DOES satisfy.
    expect(lintCssContent("packages/sketch-editor/src/valid.css", `
      @layer nt.editors {
        .nt-sketch-btn:hover { transition: opacity var(--nt-motion-fast) ease; }
        .nt-sketch-spin { animation: spin var(--nt-motion-spin) linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .nt-sketch-btn:hover { transition: none; }
          .nt-sketch-spin { animation: none !important; }
        }
      }
    `, { layer: "F3", packageDir: "packages/sketch-editor" })).toEqual({});
  });

  it("reports cross-editor duplicate CSS declaration blocks (W0-23)", () => {
    const sharedBody = `
      display: flex;
      align-items: center;
      gap: var(--nt-space-sm);
    `;
    write("packages/timeline-editor/src/row.css", `@layer nt.editors { .nt-timeline-row { ${sharedBody} } }`);
    write("packages/sketch-editor/src/row.css", `@layer nt.editors { .nt-sketch-row { ${sharedBody} } }`);
    const report = lintPackageCss(root);
    expect(report.summary.duplicateBlockCount).toBe(1);
    expect(report.duplicateBlocks[0].packages).toEqual([
      "@nodetool-ai/sketch-editor",
      "@nodetool-ai/timeline-editor"
    ]);
  });

  it("allows raw values inside token files like tokens.css", () => {
    const counts = lintCssContent("packages/ui/src/tokens.css", `
      @layer nt.tokens {
        :root { --nt-color-bg: #0f1115; }
      }
    `, { layer: "F1", packageDir: "packages/ui" });
    expect(counts).toEqual({});
  });

  it("rejects CSS baseline regressions, stale entries, and malformed schemas", () => {
    const baseline = {
      version: 1,
      files: {
        "packages/timeline-editor/src/legacy.css": { "layer-membership": 2 }
      }
    };
    const regressed = {
      version: 1,
      files: {
        "packages/timeline-editor/src/legacy.css": { "layer-membership": 3 },
        "packages/timeline-editor/src/new.css": { "raw-color": 1 }
      }
    };
    expect(compareCssBaselines(regressed, baseline, { checkStale: true })).toEqual([
      "packages/timeline-editor/src/legacy.css: layer-membership (3 > 2)",
      "packages/timeline-editor/src/new.css: raw-color (1 > 0)"
    ]);

    const improved = { version: 1, files: {} };
    expect(compareCssBaselines(improved, baseline, { checkStale: true })).toEqual([
      "stale CSS baseline entry: packages/timeline-editor/src/legacy.css"
    ]);

    expect(() => validateCssBaseline({ version: 1, files: { "a.css": { unknown: 1 } } })).toThrow(/unknown rule/);
    expect(() => validateCssBaseline({ version: 1, files: { "a.css": { "raw-color": 0 } } })).toThrow(/positive integer/);
  });

  it("fails closed when baseline is missing, runs validation before --json, and blocks --bootstrap-baseline overwrite (W0-2/W0-3/W0-4)", () => {
    const missing = join(root, "does-not-exist.json");
    const defaultMissing = spawnSync(
      process.execPath,
      [resolve("scripts/lint-package-css.mjs"), "--root", root, "--baseline", missing],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(defaultMissing.status).toBe(1);
    expect(defaultMissing.stderr).toContain("Missing CSS baseline file");

    const existing = join(root, "existing-css-baseline.json");
    writeFileSync(existing, JSON.stringify({ version: 1, files: {} }));
    const jsonBadBase = spawnSync(
      process.execPath,
      [
        resolve("scripts/lint-package-css.mjs"),
        "--root", root,
        "--baseline", existing,
        "--json", "--check-baseline", "--base", "no-such-ref-xyz"
      ],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(jsonBadBase.status).toBe(1);
    const parsed = JSON.parse(jsonBadBase.stdout);
    expect(parsed.errors.some((e) => e.includes("Failed to resolve merge-base"))).toBe(true);

    const bootstrapOverwrite = spawnSync(
      process.execPath,
      [
        resolve("scripts/lint-package-css.mjs"),
        "--root", root,
        "--bootstrap-baseline", "--baseline", existing
      ],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(bootstrapOverwrite.status).toBe(1);
    expect(bootstrapOverwrite.stderr).toContain("Refusing to overwrite existing CSS baseline");
  }, 15000);

  it("flags legacy .Mui* class selectors in package CSS", () => {
    const counts = lintCssContent(
      "packages/timeline-editor/src/styles/sample.css",
      "@layer nt.editors { .nt-timeline-row .MuiInputBase-root { color: var(--nt-color-text); } }",
      { layer: "F3", packageDir: "packages/timeline-editor" }
    );
    expect(counts["legacy-mui-selector"]).toBe(1);
  });
});
