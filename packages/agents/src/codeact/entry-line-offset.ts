/**
 * Line offset added by the QuickJS entry module wrapper.
 *
 * Mirrors `@nodetool-ai/sandbox-runtime/js-sandbox-worker/interpreter` without
 * pulling in the Node worker or `memfs` into guest bundles: a program with
 * top-level `import` declarations adds one extra wrapper line.
 */

import { parse } from "acorn";

export function entryBodyLineOffset(code: string): number {
  try {
    const program = parse(code, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true
    });
    return program.body.some((node) => node.type === "ImportDeclaration")
      ? 3
      : 2;
  } catch {
    return 2;
  }
}
