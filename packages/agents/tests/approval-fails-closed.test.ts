/**
 * An approver that resolves a value outside the ApprovalDecision union
 * (`undefined`, a stale client's string) must not run the call.
 */
import { describe, expect, it, vi } from "vitest";
import { ProcessingContext } from "@nodetool-ai/runtime";
import { createCapabilityRun } from "../src/capabilities/invoke.js";
import { admitCodeAction } from "../src/codeact/execute-code-contract.js";
import type { ApprovalDecision } from "../src/tools/tool-permissions.js";
import type { CapabilityGate } from "../src/capabilities/types.js";

const unknownAnswers = [undefined, null, "", "ALLOW", "garbage"];

function gateAnswering(answer: unknown): CapabilityGate {
  return {
    mode: "default",
    sessionAllow: new Set<string>(),
    requestApproval: async () => answer as ApprovalDecision
  };
}

describe("an unknown approval answer denies", () => {
  it.each(unknownAnswers)("capability call, answer %j", async (answer) => {
    const impl = vi.fn(async () => ({ ok: true }));
    const spec = {
      name: "native_write",
      description: "Native action",
      inputSchema: { type: "object" },
      category: "write" as const
    };
    const gate = gateAnswering(answer);
    const run = createCapabilityRun({
      context: new ProcessingContext({ userId: "u", jobId: "j" }),
      gate,
      capabilities: [{ spec, impl }]
    });
    const result = await run.invoke(spec.name, {});
    expect(impl).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: "permission_denied" });
    expect(gate.sessionAllow.size).toBe(0);
  });

  it.each(unknownAnswers)("high-risk code action, answer %j", async (answer) => {
    const gate: CapabilityGate = { ...gateAnswering(answer), mode: "auto" };
    const verdict = await admitCodeAction(gate, {
      title: "Risky",
      risk: "high",
      description: "",
      code: "return 1;"
    });
    expect(verdict).toMatchObject({ allowed: false });
    expect(gate.sessionAllow.size).toBe(0);
  });
});
