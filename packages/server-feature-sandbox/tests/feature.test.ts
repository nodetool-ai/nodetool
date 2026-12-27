import { describe, expect, it } from "vitest";
import { createCoreExecutionHost } from "@nodetool-ai/nodes-core";
import { configureFeatures } from "@nodetool-ai/server-features";
import feature from "../src/index.js";

function graph(code: string) {
  return {
    nodes: [
      {
        id: "code",
        type: "nodetool.code.Code",
        data: { code },
        properties: { code }
      }
    ],
    edges: []
  };
}

describe("installed sandbox feature", () => {
  it("registers a real QuickJS executor and isolates host globals", async () => {
    const execution = createCoreExecutionHost();
    expect(
      execution.validate(graph('await output("value", 42);')).length
    ).toBeGreaterThan(0);
    const installed = await configureFeatures(
      [{ id: "code", load: async () => feature }],
      {
        execution,
        readSecret: async () => undefined,
        readAsset: async () => {
          throw new Error("No assets");
        }
      },
      [{ id: "code", apiVersion: 1, requires: ["llm"], nodeTypes: ["nodetool.code.Code"] }]
    );
    installed.requireNode("nodetool.code.Code");
    const events: unknown[] = [];
    await execution.run({
      graph: graph(
        'await output("value", typeof process + ":" + typeof require);'
      ),
      userId: "alice",
      jobId: "sandbox-test",
      signal: new AbortController().signal,
      emit: (event) => events.push(event)
    });
    expect(JSON.stringify(events)).toContain("undefined:undefined");
  });
});

it("preserves buffered state and configured limits and forwards tenant-scoped bridges", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createLocalWorkspace } = await import("@nodetool-ai/runtime-core");
  const { createSandboxFeature } = await import("../src/index.js");
  const directory = await mkdtemp(join(tmpdir(), "code-feature-"));
  const execution = createCoreExecutionHost();
  let definition:
    | import("@nodetool-ai/nodes-core").CoreNodeDefinition
    | undefined;
  const register = execution.register;
  execution.register = (node) => {
    definition = node;
    register(node);
  };
  const events: unknown[] = [];
  const secrets: string[] = [];
  try {
    await createSandboxFeature({
      limits: { memoryLimitBytes: 1024 * 1024, maxOutputSize: 1024, secretScope: ["allowed"] }
    }).activate({
      execution,
      readSecret: async (owner, name) => {
        secrets.push(`${owner}:${name}`);
        return "scoped-value";
      },
      readAsset: async () => new TextEncoder().encode("asset-text")
    });
    if (!definition) {
      throw new Error("Code was not registered");
    }
    const executor = definition.create(
      { id: "code", type: "nodetool.code.Code" },
      {
        graph: {},
        userId: "alice",
        jobId: "state",
        signal: new AbortController().signal,
        emit: (event) => events.push(event),
        workspace: createLocalWorkspace(directory)
      }
    );
    const inputs = {
      code: 'state.count=(state.count||0)+1; console.log("count", state.count); progress(50,"working"); await workspace.write("data", await getSecret("allowed")); await output("count", state.count); await output("data", await workspace.read("data")); await output("asset", await media.text({type:"document",uri:"asset://fixture",asset_id:null}));',
      timeout: 2,
      secrets: ["allowed"]
    };
    expect(await executor.process(inputs)).toMatchObject({
      count: 1,
      data: "scoped-value",
      asset: "asset-text"
    });
    expect(await executor.process(inputs)).toMatchObject({ count: 2 });
    expect(secrets).toEqual(["alice:allowed", "alice:allowed"]);
    expect(JSON.stringify(events)).toContain("log_update");
    expect(JSON.stringify(events)).toContain("node_progress");
    await expect(
      executor.process({
        code: 'return await getSecret("denied");',
        secrets: ["allowed"]
      })
    ).rejects.toThrow("scope");
    await expect(
      executor.process({ code: "while(true){}", timeout: 0.02 })
    ).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("sandbox feature regression tests", () => {
  async function createRegisteredExecutor(
    options: Parameters<
      typeof import("../src/index.js")["createSandboxFeature"]
    >[0] = {},
    readSecret: (owner: string, name: string) => Promise<string | undefined> =
      async (_owner, name) => `secret:${name}`
  ) {
    const { createSandboxFeature } = await import("../src/index.js");
    const execution = createCoreExecutionHost();
    let definition:
      | import("@nodetool-ai/nodes-core").CoreNodeDefinition
      | undefined;
    const register = execution.register;
    execution.register = (node) => {
      definition = node;
      register(node);
    };
    await createSandboxFeature(options).activate({
      execution,
      readSecret,
      readAsset: async () => new Uint8Array()
    });
    if (!definition) {
      throw new Error("Code node was not registered");
    }
    const executor = definition.create(
      { id: "code", type: "nodetool.code.Code" },
      {
        graph: {},
        userId: "alice",
        jobId: "regression",
        signal: new AbortController().signal,
        emit: () => {}
      }
    );
    return { definition, executor, execution };
  }

  it("clones guest inputs and strips _control_context and reserved properties without mutating host inputs", async () => {
    const { executor } = await createRegisteredExecutor();
    const nested = { count: 1 };
    const controlContext = { downstream: { node_type: "secret.Node" } };
    const hostInputs: Record<string, unknown> = {
      code: [
        'const keys = Object.keys(inputs).sort();',
        'const before = { value: inputs.value, count: inputs.nested.count, hasControl: "_control_context" in inputs, hasInternal: "_internal" in inputs, hasCode: "code" in inputs, hasSecrets: "secrets" in inputs, fn: inputs.fn, refData: inputs.mediaRef.data };',
        'inputs.value = "mutated";',
        'inputs.nested.count = 999;',
        'inputs.injected = "extra";',
        'delete inputs.mediaRef;',
        'await output("keys", keys);',
        'await output("before", before);'
      ].join("\n"),
      secrets: [],
      timeout: 5,
      max_response_mb: 2,
      _control_context: controlContext,
      _internal: "hidden",
      value: "original",
      nested,
      fn: () => "host-fn",
      mediaRef: { type: "document", data: new Uint8Array([65, 66, 67]) }
    };

    const result = await executor.process(hostInputs);
    expect(result).toEqual({
      keys: ["fn", "mediaRef", "nested", "value"],
      before: {
        value: "original",
        count: 1,
        hasControl: false,
        hasInternal: false,
        hasCode: false,
        hasSecrets: false,
        fn: null,
        refData: "QUJD"
      }
    });
    expect(hostInputs.value).toBe("original");
    expect(hostInputs.nested).toBe(nested);
    expect(nested.count).toBe(1);
    expect("injected" in hostInputs).toBe(false);
    expect(hostInputs._control_context).toBe(controlContext);
    expect(hostInputs.mediaRef).toBeDefined();
    expect(typeof hostInputs.code).toBe("string");
  });

  it("overrides saved streaming flags so connected inputs are delivered instead of dropped", async () => {
    const { definition, execution } = await createRegisteredExecutor();
    expect(definition.type.descriptorDefaults).toMatchObject({
      input_mode: "buffered",
      is_streaming_input: false,
      is_streaming_output: false
    });

    const events: unknown[] = [];
    const outputs = await execution.run({
      graph: {
        nodes: [
          {
            id: "src",
            type: "nodetool.constant.String",
            data: { value: "hello-from-edge" },
            properties: { value: "hello-from-edge" }
          },
          {
            id: "code",
            type: "nodetool.code.Code",
            is_streaming_input: true,
            is_streaming_output: true,
            data: {
              code: 'await output("result", `got:${inputs.text}`);'
            },
            properties: {
              code: 'await output("result", `got:${inputs.text}`);'
            }
          },
          {
            id: "out",
            type: "nodetool.output.Output",
            data: { name: "result" },
            properties: { name: "result" }
          }
        ],
        edges: [
          {
            id: "e1",
            source: "src",
            sourceHandle: "output",
            target: "code",
            targetHandle: "text"
          },
          {
            id: "e2",
            source: "code",
            sourceHandle: "result",
            target: "out",
            targetHandle: "value"
          }
        ]
      },
      userId: "alice",
      jobId: "streaming-flag-override",
      signal: new AbortController().signal,
      emit: (event) => events.push(event)
    });

    expect(outputs).toEqual({ result: ["got:hello-from-edge"] });
    expect(JSON.stringify(events)).not.toContain("silently dropped");
  });

  it("treats default empty node secrets as unscoped, trims secret names, and preserves empty host secretScope", async () => {
    const { executor: unscopedHost } = await createRegisteredExecutor();
    expect(
      await unscopedHost.process({
        code: 'return { value: await getSecret("API_KEY") };',
        secrets: []
      })
    ).toEqual({ value: "secret:API_KEY" });
    expect(
      await unscopedHost.process({
        code: 'return { value: await getSecret("API_KEY") };',
        secrets: ["   "]
      })
    ).toEqual({ value: "secret:API_KEY" });
    expect(
      await unscopedHost.process({
        code: 'return { value: await getSecret("API_KEY") };',
        secrets: [" API_KEY "]
      })
    ).toEqual({ value: "secret:API_KEY" });
    await expect(
      unscopedHost.process({
        code: 'return { value: await getSecret("OTHER_KEY") };',
        secrets: [" API_KEY "]
      })
    ).rejects.toThrow("scope");

    const { executor: hostScoped } = await createRegisteredExecutor({
      limits: { secretScope: [" allowed "] }
    });
    expect(
      await hostScoped.process({
        code: 'return { value: await getSecret("allowed") };',
        secrets: []
      })
    ).toEqual({ value: "secret:allowed" });
    expect(
      await hostScoped.process({
        code: 'return { value: await getSecret("allowed") };',
        secrets: [" allowed ", "   "]
      })
    ).toEqual({ value: "secret:allowed" });
    await expect(
      hostScoped.process({
        code: 'return { value: await getSecret("denied") };',
        secrets: []
      })
    ).rejects.toThrow("scope");
    await expect(
      hostScoped.process({
        code: 'return { value: await getSecret("allowed") };',
        secrets: ["other"]
      })
    ).rejects.toThrow("scope");

    const { executor: denyAllHost } = await createRegisteredExecutor({
      limits: { secretScope: [] }
    });
    await expect(
      denyAllHost.process({
        code: 'return { value: await getSecret("allowed") };',
        secrets: []
      })
    ).rejects.toThrow("scope");
    await expect(
      denyAllHost.process({
        code: 'return { value: await getSecret("allowed") };',
        secrets: ["allowed"]
      })
    ).rejects.toThrow("scope");
  });
});

