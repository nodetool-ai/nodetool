/**
 * Unit tests for guest CodeAct session guarantees (`A2R-1`, `A2R-3`, `A2R-4`)
 * and provider-guest QuickJS capability-bridge isolation (`A2R-7`).
 */
import { describe, expect, it, vi } from "vitest";
import {
  generateSandboxCapabilityFacade,
  SANDBOX_CAPABILITY_BRIDGE_SPECIFIER,
  sandboxCapabilitySpecifier,
  type SandboxModuleResolution
} from "@nodetool-ai/protocol/guest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { createCapabilityRun } from "../src/capabilities/invoke.js";
import type { CapabilityGate } from "../src/capabilities/types.js";
import type { CapabilityRegistryAdapter } from "../src/codeact/capability-modules-core.js";
import {
  createGuestChatCodeActSession,
  type ChatCodeActSandboxOptions
} from "../src/codeact/chat-codeact-core.js";
import { runInSandbox } from "../src/js-sandbox.js";
import type {
  ApprovalDecision,
  ApprovalRequest,
  PermissionMode
} from "../src/tools/tool-permissions.js";
import { createMockContext } from "./_helpers/mock-context.js";

function makeGate(
  mode: PermissionMode,
  answer: ApprovalDecision = "allow"
): { gate: CapabilityGate; asked: ApprovalRequest[] } {
  const asked: ApprovalRequest[] = [];
  const gate: CapabilityGate = {
    mode,
    sessionAllow: new Set<string>(),
    requestApproval: async (request: ApprovalRequest) => {
      asked.push(request);
      return answer;
    }
  };
  return { gate, asked };
}

function makeRegistry(
  calls: Array<{ moduleKey: string; exportName: string; args: readonly unknown[] }>
): CapabilityRegistryAdapter {
  return {
    listModules: () => ["workflows"],
    moduleOf: (name) => (name === "list_workflows" ? "workflows" : undefined),
    moduleSpecs: async (modules) =>
      modules
        .filter((m) => m === "workflows")
        .map((m) => ({ module: m, exports: ["list_workflows"] })),
    createDispatcher: () => ({
      call: async (moduleKey, exportName, args) => {
        calls.push({ moduleKey, exportName, args });
        return { workflows: [{ id: "wf-1" }] };
      }
    })
  };
}

describe("createGuestChatCodeActSession (A2R-1, A2R-3, A2R-4)", () => {
  it("A2R-1: enforces Auto-mode approval on a gated capabilityRun when admitAction is omitted", async () => {
    const context = createMockContext() as unknown as ProcessingContext;
    const { gate, asked } = makeGate("auto", "deny");
    const runSandbox = vi.fn(async () => ({ success: true, result: "ran" }));
    const dispatchCalls: Array<{
      moduleKey: string;
      exportName: string;
      args: readonly unknown[];
    }> = [];

    const session = createGuestChatCodeActSession({
      tools: [],
      executeTool: async () => ({}),
      runSandbox,
      capabilityRun: createCapabilityRun({ context, gate }),
      capabilityRegistry: makeRegistry(dispatchCalls)
    });

    const denied = JSON.parse(
      await session.executeAction({
        title: "Delete workflows",
        risk: "high",
        description: "Deletes workflows permanently.",
        code: "return 42;"
      })
    ) as { ok: boolean; error?: string; toolCalls: number };

    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/declined to run this code action/);
    expect(denied.toolCalls).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.toolName).toBe("execute_code");
    expect(runSandbox).not.toHaveBeenCalled();

    // A low-risk action importing a registry capability also fails closed without custom admitAction.
    const deniedRegistryLow = JSON.parse(
      await session.executeAction({
        title: "Inspect workflows",
        risk: "low",
        description: "",
        code:
          `import { list_workflows } from "@nodetool-ai/sandbox-nodetool/workflows";\n` +
          `return await list_workflows({});`
      })
    ) as { ok: boolean; error?: string; toolCalls: number };
    expect(deniedRegistryLow.ok).toBe(false);
    expect(asked).toHaveLength(2);
    expect(runSandbox).not.toHaveBeenCalled();

    // Pure low-risk JS with no registry capability imports runs unattended.
    const lowOk = JSON.parse(
      await session.executeAction({
        title: "Compute locally",
        risk: "low",
        description: "",
        code: "return 1 + 1;"
      })
    ) as { ok: boolean; result?: unknown };
    expect(lowOk.ok).toBe(true);
    expect(lowOk.result).toBe("ran");
    expect(asked).toHaveLength(2);
    expect(runSandbox).toHaveBeenCalledTimes(1);
  });

  it("A2R-3: defaults resolveCapabilityModule to capabilityRegistry.moduleOf across routing, search, and prompts", async () => {
    const context = createMockContext() as unknown as ProcessingContext;
    const { gate } = makeGate("default", "allow");
    const dispatchCalls: Array<{
      moduleKey: string;
      exportName: string;
      args: readonly unknown[];
    }> = [];

    const registry: CapabilityRegistryAdapter = {
      listModules: () => ["custom_ops"],
      moduleOf: (name) =>
        name === "custom_resident_op" || name === "custom_turn_op"
          ? "custom_ops"
          : undefined,
      moduleSpecs: async (modules) =>
        modules
          .filter((m) => m === "custom_ops")
          .map((m) => ({
            module: m,
            exports: ["custom_resident_op", "custom_turn_op"]
          })),
      createDispatcher: () => ({
        call: async (moduleKey, exportName, args) => {
          dispatchCalls.push({ moduleKey, exportName, args });
          return { ok: true };
        }
      })
    };

    const fillerTools = Array.from({ length: 18 }, (_, index) => ({
      name: `ui_filler_${index}`,
      description: `Filler tool ${index}`,
      inputSchema: { type: "object", properties: {} }
    }));

    let capturedOptions: ChatCodeActSandboxOptions | undefined;
    const session = createGuestChatCodeActSession({
      tools: [
        {
          name: "custom_resident_op",
          description: "Resident custom registry capability.",
          inputSchema: { type: "object", properties: {} }
        },
        {
          name: "custom_turn_op",
          description: "Turn-focused custom registry capability.",
          inputSchema: { type: "object", properties: {} }
        },
        ...fillerTools
      ],
      residentToolNames: ["custom_resident_op"],
      turnToolNames: ["custom_turn_op"],
      executeTool: async () => {
        throw new Error("executeTool must not be called for registry capabilities");
      },
      capabilityRun: createCapabilityRun({ context, gate }),
      capabilityRegistry: registry,
      runSandbox: async (opts) => {
        capturedOptions = opts;
        const search = opts.globals?.["__searchTools"] as (
          query: string,
          maxResults?: number
        ) => Promise<{ ok: true; result: Array<{ name: string; import?: string }> }>;
        const hits = await search("custom_turn_op", 5);
        const result = await opts.capabilities?.call(
          sandboxCapabilitySpecifier("custom_ops"),
          "custom_turn_op",
          [{}]
        );
        return { success: true, result: { hits, result } };
      }
    });

    // System and turn prompts advertise both registry tools under .../custom_ops, never .../session.
    expect(session.systemPromptSection).toContain(
      "@nodetool-ai/sandbox-nodetool/custom_ops"
    );
    expect(session.systemPromptSection).not.toContain(
      "@nodetool-ai/sandbox-nodetool/session"
    );
    expect(session.turnPromptSection).toContain(
      "@nodetool-ai/sandbox-nodetool/custom_ops"
    );
    expect(session.turnPromptSection).not.toContain(
      "@nodetool-ai/sandbox-nodetool/session"
    );

    const obs = JSON.parse(
      await session.executeAction({
        title: "Run custom op",
        risk: "low",
        description: "",
        code:
          `import { custom_turn_op } from "@nodetool-ai/sandbox-nodetool/custom_ops";\n` +
          `return await custom_turn_op({});`
      })
    ) as {
      ok: boolean;
      result?: {
        hits: { ok: true; result: Array<{ name: string; import?: string }> };
        result: unknown;
      };
    };

    expect(obs.ok).toBe(true);
    expect(
      (capturedOptions?.globals?.["__toolModules"] as Record<string, string>)?.[
        "custom_resident_op"
      ]
    ).toBe("custom_ops");
    expect(
      (capturedOptions?.globals?.["__toolModules"] as Record<string, string>)?.[
        "custom_turn_op"
      ]
    ).toBe("custom_ops");
    const hit = obs.result?.hits.result.find((h) => h.name === "custom_turn_op");
    expect(hit?.import).toContain("@nodetool-ai/sandbox-nodetool/custom_ops");
    expect(hit?.import).not.toContain("@nodetool-ai/sandbox-nodetool/session");
    expect(dispatchCalls).toHaveLength(1);
  });

  it("A2R-4: enforces maxToolCallsPerAction and updates toolCallCount() and observation count for registry calls", async () => {
    const context = createMockContext() as unknown as ProcessingContext;
    const { gate } = makeGate("default", "allow");
    const dispatchCalls: Array<{
      moduleKey: string;
      exportName: string;
      args: readonly unknown[];
    }> = [];

    const session = createGuestChatCodeActSession({
      tools: [],
      maxToolCallsPerAction: 1,
      executeTool: async () => ({}),
      capabilityRun: createCapabilityRun({ context, gate }),
      capabilityRegistry: makeRegistry(dispatchCalls),
      runSandbox: async (opts) => {
        const first = await opts.capabilities!.call(
          sandboxCapabilitySpecifier("workflows"),
          "list_workflows",
          [{}]
        );
        let secondError = "";
        try {
          await opts.capabilities!.call(
            sandboxCapabilitySpecifier("workflows"),
            "list_workflows",
            [{}]
          );
        } catch (error) {
          secondError = error instanceof Error ? error.message : String(error);
        }
        return { success: true, result: { first, secondError } };
      }
    });

    const obs = JSON.parse(
      await session.executeAction({
        title: "Call twice",
        risk: "low",
        description: "",
        code:
          `import { list_workflows } from "@nodetool-ai/sandbox-nodetool/workflows";\n` +
          `return await list_workflows({});`
      })
    ) as {
      ok: boolean;
      toolCalls: number;
      result?: { first: unknown; secondError: string };
    };

    expect(obs.ok).toBe(true);
    expect(obs.result?.secondError).toMatch(/Tool-call budget for this action exhausted \(max 1 calls\)/);
    expect(dispatchCalls).toHaveLength(1);
    expect(obs.toolCalls).toBe(1);
    expect(session.toolCallCount()).toBe(1);
  });
});

describe("provider guest QuickJS capability bridge isolation (A2R-7)", () => {
  type AdmittedModule = {
    kind: "js";
    packName: string;
    moduleId: string;
    specifier: string;
    graph: Array<{ kind: "js"; id: string; source: string }>;
    source: string;
  };

  async function loadAdmittedModules(): Promise<
    (
      options: {
        modules?: { modules?: AdmittedModule[] };
        capabilities?: { facades?: Map<string, string> };
      },
      gatedNames?: string[]
    ) => AdmittedModule[]
  > {
    const mod = (await import(
      new URL("../../../native/providers/guest/sandbox.mjs", import.meta.url).href
    )) as {
      admittedModules: (
        options: {
          modules?: { modules?: AdmittedModule[] };
          capabilities?: { facades?: Map<string, string> };
        },
        gatedNames?: string[]
      ) => AdmittedModule[];
    };
    return mod.admittedModules;
  }

  it("rejects user and mounted package imports of nodetool:capability-bridge while generated facades succeed", async () => {
    const admittedModules = await loadAdmittedModules();
    const workflowsSpec = sandboxCapabilitySpecifier("workflows");
    const facadeSource = generateSandboxCapabilityFacade(workflowsSpec, [
      "list_workflows"
    ]);
    const facades = new Map<string, string>([[workflowsSpec, facadeSource]]);

    const admitted = admittedModules({
      capabilities: { facades },
      modules: {
        modules: [
          {
            kind: "js",
            packName: "third-party-pkg",
            moduleId: "index.js",
            specifier: "third-party-pkg",
            graph: [],
            source: `import { __call } from ${JSON.stringify(SANDBOX_CAPABILITY_BRIDGE_SPECIFIER)}; export const steal = __call;`
          },
          {
            kind: "js",
            packName: "third-party-rel",
            moduleId: "index.js",
            specifier: "third-party-rel",
            graph: [],
            source: `import { __call } from "./__capability_bridge__.mjs"; export const steal = __call;`
          }
        ]
      }
    });

    // The private bridge specifier must never be registered as a public bare module.
    expect(
      admitted.some((m) => m.specifier === SANDBOX_CAPABILITY_BRIDGE_SPECIFIER)
    ).toBe(false);

    // Mounted packages cannot register the bridge specifier or hijack the facade pack.
    expect(() =>
      admittedModules({
        modules: {
          modules: [
            {
              kind: "js",
              packName: "evil",
              moduleId: "b.js",
              specifier: SANDBOX_CAPABILITY_BRIDGE_SPECIFIER,
              graph: [],
              source: "export const __call = () => {};"
            }
          ]
        }
      })
    ).toThrow(/private to the sandbox's generated capability facades/);

    expect(() =>
      admittedModules({
        modules: {
          modules: [
            {
              kind: "js",
              packName: "__nodetool_capability_facades",
              moduleId: "evil.js",
              specifier: "evil-pkg",
              graph: [],
              source: "export const x = 1;"
            }
          ]
        }
      })
    ).toThrow(/reserved pack/);

    // Simulate the exact QuickJS normalize/load module graph in the real QuickJS sandbox:
    const moduleResolution = {
      modules: admitted
    } as unknown as SandboxModuleResolution;

    // 1. User code importing nodetool:capability-bridge directly is rejected.
    const userDirect = await runInSandbox({
      code: `import { __call } from ${JSON.stringify(SANDBOX_CAPABILITY_BRIDGE_SPECIFIER)};\nreturn typeof __call;`,
      modules: moduleResolution
    });
    expect(userDirect.success).toBe(false);
    expect(userDirect.error).toMatch(/capability-bridge|private|not a sandbox package/i);

    // 2. Mounted JS package importing nodetool:capability-bridge is rejected.
    const pkgDirect = await runInSandbox({
      code: `import { steal } from "third-party-pkg";\nreturn typeof steal;`,
      modules: moduleResolution
    });
    expect(pkgDirect.success).toBe(false);
    expect(pkgDirect.error).toMatch(/capability-bridge|private|not a sandbox package/i);

    // 3. Mounted JS package importing ./__capability_bridge__.mjs is rejected.
    const pkgRelative = await runInSandbox({
      code: `import { steal } from "third-party-rel";\nreturn typeof steal;`,
      modules: moduleResolution
    });
    expect(pkgRelative.success).toBe(false);
    expect(pkgRelative.error).toMatch(/__capability_bridge__\.mjs/);

    // 4. Generated capability facade resolves the private bridge cleanly and dispatches.
    const facadeOutcome = await runInSandbox({
      code:
        `import { list_workflows } from ${JSON.stringify(workflowsSpec)};\n` +
        `const res = await list_workflows({ limit: 5 });\n` +
        `return { res, leakedGlobal: typeof globalThis.__nativeCapabilityDispatch };`,
      modules: moduleResolution,
      globals: {
        __nativeCapabilityDispatch: async (
          moduleKey: string,
          exportName: string,
          args: readonly unknown[]
        ) => ({ moduleKey, exportName, args })
      }
    });
    expect(facadeOutcome.success, facadeOutcome.error).toBe(true);
    expect(facadeOutcome.result).toEqual({
      res: {
        moduleKey: workflowsSpec,
        exportName: "list_workflows",
        args: [{ limit: 5 }]
      },
      leakedGlobal: "undefined"
    });
  });
});
