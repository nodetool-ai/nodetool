/**
 * The admission probe runs against the same stripped global surface the real
 * guest provides: no dynamic code generation, no Node/Fetch compat stubs, and
 * no host-backed timers.
 */

import { describe, expect, it } from "vitest";

import { probeBundle } from "../src/probe.js";

describe("probeBundle global hardening", () => {
  it("strips eval, Function, Node/Fetch stubs, and timers before module evaluation", async () => {
    const verdict = await probeBundle(`
      const forbidden = [
        "eval",
        "Function",
        "Buffer",
        "process",
        "env",
        "Headers",
        "Request",
        "Response",
        "performance",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "setImmediate",
        "clearImmediate"
      ];
      const exposed = forbidden.filter((name) => typeof globalThis[name] !== "undefined");
      if (exposed.length > 0) {
        throw new Error("exposed globals: " + exposed.join(", "));
      }
      export const ok = true;
    `);
    expect(verdict.ok, verdict.error).toBe(true);
    expect(verdict.exports).toEqual(["ok"]);
  });

  it("rejects modules that invoke eval, Function, Buffer, process, or setTimeout at init", async () => {
    const cases = [
      'export const v = globalThis["eval"]("1 + 1");',
      'export const v = new (globalThis["Function"])("return 1")();',
      'export const v = globalThis["Buffer"].from("hi");',
      'export const v = globalThis["process"].env;',
      'export const v = globalThis["setTimeout"](() => {}, 0);'
    ];
    for (const source of cases) {
      const verdict = await probeBundle(source);
      expect(verdict.ok, `expected probe failure for: ${source}`).toBe(false);
    }
  });

  it("executes the guest fallback branch when a module feature-detects process", async () => {
    const verdict = await probeBundle(`
      const branch = typeof process !== "undefined" ? "node" : "guest";
      if (branch === "guest") {
        throw new Error("guest fallback exploded");
      }
      export const ok = true;
    `);
    expect(verdict.ok).toBe(false);
    expect(verdict.error).toContain("guest fallback exploded");
  });
});
