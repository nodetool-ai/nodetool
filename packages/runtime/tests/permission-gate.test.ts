/**
 * The gate contract a host below `@nodetool-ai/agents` sets on its context:
 * the decision matrix and the headless gate that denies every escalation.
 */

import { describe, expect, it, vi } from "vitest";
import {
  PERMISSION_GATE_CONTEXT_KEY,
  decidePermission,
  headlessDenialReason,
  grantsStandingApproval,
  headlessGate,
  isApprovingDecision,
  isPreapproved,
  recordStandingApproval,
  type PermissionCategory,
  type PermissionMode
} from "../src/permission-gate.js";
import { ProcessingContext } from "../src/context.js";

const CATEGORIES: readonly PermissionCategory[] = [
  "read",
  "write",
  "execute",
  "external"
];

describe("decidePermission", () => {
  it("always allows read", () => {
    for (const mode of ["plan", "default", "auto"] as PermissionMode[]) {
      expect(decidePermission(mode, "read")).toBe("allow");
    }
  });

  it("allows everything in auto, blocks in plan, asks in default", () => {
    for (const category of CATEGORIES.filter((c) => c !== "read")) {
      expect(decidePermission("auto", category)).toBe("allow");
      expect(decidePermission("plan", category)).toBe("block");
      expect(decidePermission("default", category)).toBe("ask");
    }
  });
});

describe("headlessGate", () => {
  it("is auto with an empty allow-set and denies, naming the host", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const gate = headlessGate("kernel workflow run");

      expect(gate.mode).toBe("auto");
      expect(gate.sessionAllow.size).toBe(0);
      await expect(
        gate.requestApproval({
          toolName: "delete_workflow",
          category: "write",
          args: {},
          message: "Delete the workflow"
        })
      ).resolves.toBe("deny");
      const reported = String(warn.mock.calls[0]?.[0]);
      expect(reported).toContain("delete_workflow");
      expect(reported).toContain(headlessDenialReason("kernel workflow run"));
    } finally {
      warn.mockRestore();
    }
  });

  it("travels on the context bag and is shared by a copy, not cloned", () => {
    const context = new ProcessingContext({ jobId: "job-1", userId: "1" });
    const gate = headlessGate("kernel workflow run");
    context.set(PERMISSION_GATE_CONTEXT_KEY, gate);

    expect(context.copy().get(PERMISSION_GATE_CONTEXT_KEY)).toBe(gate);
  });
});

describe("isPreapproved", () => {
  it("lets a saved rule for a tool cover every target of a narrowed key", () => {
    const gate = { sessionAllow: new Set<string>(), alwaysAllow: new Set(["invoke_node"]) };
    expect(isPreapproved(gate, "invoke_node")).toBe(true);
    expect(isPreapproved(gate, "invoke_node:nodetool.text.Concat")).toBe(true);
    expect(isPreapproved(gate, "open_node_stream:nodetool.text.Concat")).toBe(false);
  });

  it("keeps a narrowed rule to its own target", () => {
    const gate = {
      sessionAllow: new Set<string>(),
      alwaysAllow: new Set(["run_apify_actor:apify/web-scraper"])
    };
    expect(isPreapproved(gate, "run_apify_actor:apify/web-scraper")).toBe(true);
    expect(isPreapproved(gate, "run_apify_actor:other/actor")).toBe(false);
    expect(isPreapproved(gate, "run_apify_actor")).toBe(false);
  });

  it("matches a chat grant exactly", () => {
    const gate = { sessionAllow: new Set(["invoke_node"]) };
    expect(isPreapproved(gate, "invoke_node:nodetool.text.Concat")).toBe(false);
  });
});

describe("recordStandingApproval", () => {
  it("keeps Always allow out of the chat set on a host with saved rules", () => {
    const gate = { sessionAllow: new Set<string>(), alwaysAllow: new Set<string>() };
    recordStandingApproval(gate, "write_file", "allow_always");
    expect(gate.sessionAllow.has("write_file")).toBe(false);
    recordStandingApproval(gate, "write_file", "allow_for_chat");
    expect(gate.sessionAllow.has("write_file")).toBe(true);
  });

  it("keeps Always allow for the chat on a host without saved rules", () => {
    const gate = { sessionAllow: new Set<string>() };
    recordStandingApproval(gate, "write_file", "allow_always");
    expect(gate.sessionAllow.has("write_file")).toBe(true);
  });

  it("records nothing for Allow once or Deny", () => {
    const gate = { sessionAllow: new Set<string>() };
    recordStandingApproval(gate, "write_file", "allow");
    recordStandingApproval(gate, "write_file", "deny");
    expect(gate.sessionAllow.size).toBe(0);
  });
});

describe("isApprovingDecision", () => {
  it("approves the three allow answers and denies deny", () => {
    expect(isApprovingDecision("allow")).toBe(true);
    expect(isApprovingDecision("allow_for_chat")).toBe(true);
    expect(isApprovingDecision("allow_always")).toBe(true);
    expect(isApprovingDecision("deny")).toBe(false);
  });

  it.each([undefined, null, "", "ALLOW", "garbage", "deny ", 0, false, {}])(
    "denies a value outside the ApprovalDecision union: %j",
    (answer) => {
      expect(isApprovingDecision(answer as never)).toBe(false);
    }
  );
});

describe("grantsStandingApproval", () => {
  it("grants only for the chat and always answers", () => {
    expect(grantsStandingApproval("allow")).toBe(false);
    expect(grantsStandingApproval("allow_for_chat")).toBe(true);
    expect(grantsStandingApproval("allow_always")).toBe(true);
    expect(grantsStandingApproval("deny")).toBe(false);
  });
});
