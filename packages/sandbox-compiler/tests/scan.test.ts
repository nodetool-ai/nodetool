/**
 * The scan is scope-aware, and these are the cases that prove it: a shadowed
 * name is not a hit, a free one is, and the difference between a hard reference
 * and a feature-detected one decides error against warning.
 */

import { describe, expect, it } from "vitest";

import { scanBundle } from "../src/scan.js";

const names = (findings: readonly { name: string }[]): string[] =>
  [...new Set(findings.map((finding) => finding.name))].sort();

describe("scanBundle", () => {
  it("reports a free reference to a forbidden global", () => {
    const report = scanBundle("export const mode = process.env.NODE_ENV;\n");
    expect(names(report.errors)).toEqual(["process"]);
    expect(report.warnings).toHaveLength(0);
  });

  it("ignores a name a local binding shadows", () => {
    const report = scanBundle(
      "export function run(process) { return process.value; }\n" +
        "export function other() { const Buffer = 1; return Buffer; }\n"
    );
    expect(report.errors).toHaveLength(0);
  });

  it("ignores a name a module-level declaration owns", () => {
    const report = scanBundle(
      "const setTimeout = (fn) => fn();\nexport const run = (fn) => setTimeout(fn);\n"
    );
    expect(report.errors).toHaveLength(0);
  });

  it("resolves a reference above its own declaration", () => {
    const report = scanBundle(
      "export function run() { return helper(); }\nfunction helper() { return 1; }\n"
    );
    expect(report.errors).toHaveLength(0);
  });

  it("treats a bare typeof check as feature detection", () => {
    const report = scanBundle("export const has = typeof process !== \"undefined\";\n");
    expect(report.errors).toHaveLength(0);
    expect(names(report.warnings)).toEqual(["process"]);
  });

  it("treats a use guarded by a typeof check as feature detection", () => {
    const report = scanBundle(
      "export const mode = typeof process !== \"undefined\" ? process.env.NODE_ENV : \"sandbox\";\n" +
        "export const other = typeof Buffer !== \"undefined\" && Buffer.isBuffer;\n"
    );
    expect(report.errors).toHaveLength(0);
    expect(names(report.warnings)).toEqual(["Buffer", "process"]);
  });

  it("still reports a use the guard does not cover", () => {
    const report = scanBundle(
      "export const mode = typeof process !== \"undefined\" ? 1 : 2;\nexport const bad = window.location;\n"
    );
    expect(names(report.errors)).toEqual(["window"]);
    expect(names(report.warnings)).toEqual(["process"]);
  });

  it("does not treat a property name as a reference", () => {
    const report = scanBundle("export const shape = { process: 1, Buffer: 2 };\nexport const read = shape.process;\n");
    expect(report.errors).toHaveLength(0);
  });

  it("rejects a bundle that is not self-contained", () => {
    const report = scanBundle("import x from \"left-pad\";\nexport default x;\n");
    expect(report.rejection).toContain("left-pad");
  });

  it("rejects a dynamic import", () => {
    const report = scanBundle("export const load = () => import(\"./other.js\");\n");
    expect(report.rejection).toContain("dynamic import()");
  });

  it("rejects source that does not parse", () => {
    const report = scanBundle("export const = ;\n");
    expect(report.rejection).toContain("not valid JavaScript");
  });

  it("rejects named re-exports from external specifiers", () => {
    const report = scanBundle('export { foo as bar } from "left-pad";\n');
    expect(report.rejection).toContain("left-pad");
  });

  it("reports forbidden globals in function parameter defaults and computed destructuring keys", () => {
    const report = scanBundle(
      "export function a(x = process.env) { return x; }\n" +
        "export const b = ({ [Buffer.name]: y = eval('1') }) => y;\n" +
        "export function c(x = window) { const window = 1; return x + window; }\n" +
        "export function d() { try { return 1; } catch ({ [setTimeout.name]: e = document }) { return e; } }\n"
    );
    expect(names(report.errors)).toEqual(["Buffer", "document", "eval", "process", "setTimeout", "window"]);
  });

  it("does not flag shadowed parameter bindings or non-computed destructuring keys", () => {
    const report = scanBundle(
      "export function f({ process: x, Buffer = 1 }, y = Buffer) { return [x, Buffer, y]; }\n"
    );
    expect(report.errors).toHaveLength(0);
  });

  it("does not flag ExportSpecifier.exported names that match forbidden globals", () => {
    const report = scanBundle(
      "const localProcess = 1;\nconst localBuffer = 2;\nexport { localProcess as process, localBuffer as Buffer };\n"
    );
    expect(report.errors).toHaveLength(0);
  });

  it("does not flag loop labels matching forbidden globals", () => {
    const report = scanBundle(
      "export function loop() {\n" +
        "  top: for (let i = 0; i < 3; i += 1) {\n" +
        "    if (i === 0) continue top;\n" +
        "    if (i === 1) break top;\n" +
        "  }\n" +
        "}\n"
    );
    expect(report.errors).toHaveLength(0);
  });

  it("scopes SwitchStatement case bindings without shadowing the discriminant", () => {
    const clean = scanBundle(
      "export function pick(x) {\n" +
        "  switch (x) {\n" +
        "    case 1:\n" +
        "      const process = 1;\n" +
        "      return process;\n" +
        "    default:\n" +
        "      return 0;\n" +
        "  }\n" +
        "}\n"
    );
    expect(clean.errors).toHaveLength(0);

    const leakedDiscriminant = scanBundle(
      "export function pick() {\n" +
        "  switch (process) {\n" +
        "    case 1:\n" +
        "      const process = 1;\n" +
        "      return process;\n" +
        "  }\n" +
        "}\n"
    );
    expect(names(leakedDiscriminant.errors)).toEqual(["process"]);
  });

  it("scopes class StaticBlock bindings without leaking var outside the block", () => {
    const clean = scanBundle(
      "export class Box {\n" +
        "  static {\n" +
        "    const process = 1;\n" +
        "    { var Buffer = 2; }\n" +
        "    this.value = process + Buffer;\n" +
        "  }\n" +
        "}\n"
    );
    expect(clean.errors).toHaveLength(0);

    const outerReference = scanBundle(
      "export class Box { static { var process = 1; this.v = process; } }\n" +
        "export const outside = process;\n"
    );
    expect(names(outerReference.errors)).toEqual(["process"]);
  });
});
