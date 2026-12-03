// Small stand-ins for modules the provider guest does not need in full.
// guest/build.mjs puts this file in place of
// packages/agents/src/capabilities/metadata.ts, of
// packages/agents/src/js-sandbox-worker/interpreter.ts when CodeAct imports it,
// and of packages/runtime/src/providers/cost-calculator.ts.
import { parse } from "acorn";

// The guest offers no capability module (capability-loaders.mjs), so the
// spec tables are empty.
export const CAPABILITY_SPECS = {};
export function capabilityModuleOf() {
  return undefined;
}
export function capabilitySpec() {
  return undefined;
}
export function listCapabilitySpecs() {
  return [];
}
export function capabilityModuleSpecTable() {
  return [];
}

// Same rule as interpreter.ts: imports add one wrapper line.
export function entryBodyLineOffset(code) {
  try {
    const program = parse(code, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true
    });
    return program.body.some((node) => node.type === "ImportDeclaration") ? 3 : 2;
  } catch {
    return 2;
  }
}

// The price tables (@pydantic/genai-prices) cost more guest heap than every
// provider class together. BaseProvider.trackUsage records a throw as an
// unpriced call, so the guest reports token counts and no cost.
export class CostCalculator {
  static calculate() {
    throw new Error("the provider guest has no price tables");
  }
  // A budget with a cost cap fails closed on null.
  static estimateTokenCostUsd() {
    return null;
  }
}
