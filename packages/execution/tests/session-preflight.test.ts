/**
 * `ExecutionSession` refuses a graph this runtime cannot honour before it
 * spends anything on it.
 *
 * `runWorkflow` has refused bad models, providers, and credentials since the
 * credential preflight shipped, but `ExecutionSession.create` did not — so
 * every host that goes through the facade instead of the run service (the CLI
 * `workflows run`, `nodetool run`, the debug harness, the websocket runner)
 * still failed at the node that needed the key, after the upstream half of the
 * graph had already run and billed.
 *
 * Both directions are pinned: the refusal fires and names the secret, and it
 * stays silent once the resolver answers. So is the "before" half — the Python
 * bridge is never connected and `persistence.onAccepted` is never called, the
 * two side effects that make a late refusal expensive.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { BaseNode, NodeRegistry, prop } from "@nodetool-ai/node-sdk";
import {
  FakeProvider,
  ProcessingContext,
  setExternalMcpResolver
} from "@nodetool-ai/runtime";
import {
  collectPreflightIssues,
  ExecutionSession,
  ExecutionPreflightError,
  isExecutionPreflightError,
  providerConfigurationChecker,
  unsetModelErrors,
  type RunModelCatalogs
} from "../src/index.js";

/**
 * The store behind the *default* secret resolver — the one the facade builds
 * when a caller brings no context. Mocked at the module boundary because that
 * resolver reads the models database, which a unit test has no business
 * initializing.
 */
const store = vi.hoisted(() => ({ secrets: {} as Record<string, string> }));

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    Workflow: { find: vi.fn(async () => null) },
    Workspace: {
      find: vi.fn(async () => null),
      ensureDefault: vi.fn(async () => ({ isAccessible: () => false }))
    },
    Job: { create: vi.fn() },
    Prediction: { create: vi.fn() },
    getSecret: vi.fn(async (key: string) => store.secrets[key] ?? null)
  };
});

// Synthetic jobs exercise execution behavior without a persisted trace source.
vi.mock("../src/service/run-trace-lifecycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/service/run-trace-lifecycle.js")>();
  return {
    ...actual,
    registerWorkflowRunTrace: vi.fn(async () => undefined),
    settleRegisteredRunTrace: vi.fn(async () => undefined),
    withRegisteredRunTrace: vi.fn(async <T>(_context: ProcessingContext, _kind: string, execute: () => Promise<T>): Promise<T> => execute())
  };
});

/** A node carrying a model selection — the only shape the preflight reads. */
class Generate extends BaseNode {
  static readonly nodeType = "test.execution.Generate";
  static readonly title = "Generate";
  static readonly description = "Selects a model";

  @prop({ type: "object", default: {} })
  declare model: Record<string, unknown>;

  async process(): Promise<Record<string, unknown>> {
    return { output: String(this.model["id"] ?? "") };
  }
}

/** A node whose model property is typed, so leaving it empty is an unset model. */
class Imagine extends BaseNode {
  static readonly nodeType = "test.execution.Imagine";
  static readonly title = "Imagine";
  static readonly description = "Needs an image model";

  @prop({ type: "image_model", default: {} })
  declare model: Record<string, unknown>;

  async process(): Promise<Record<string, unknown>> {
    return { output: String(this.model["id"] ?? "") };
  }
}

function registry(): NodeRegistry {
  const reg = new NodeRegistry();
  reg.register(Generate);
  reg.register(Imagine);
  return reg;
}

const unpicked = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "test.execution.Imagine",
  properties: { model: {} },
  ...extra
});

const graphSelecting = (provider: string, id = "gpt-image-2") => ({
  nodes: [
    {
      id: "n1",
      type: "test.execution.Generate",
      properties: { model: { type: "image_model", provider, id } }
    }
  ],
  edges: []
});

/** A context whose secret store holds exactly `values`. */
function contextWith(values: Record<string, string>): ProcessingContext {
  return new ProcessingContext({
    jobId: "preflight-test",
    workflowId: null,
    userId: "1",
    storage: null,
    workspace: null,
    secretResolver: (key: string) => values[key] ?? null
  });
}

async function refusalOf(
  options: Parameters<typeof ExecutionSession.create>[0]
): Promise<ExecutionPreflightError> {
  try {
    await ExecutionSession.create(options);
  } catch (err) {
    if (isExecutionPreflightError(err)) return err;
    throw err;
  }
  throw new Error("expected ExecutionSession.create to refuse");
}

describe("ExecutionSession preflight", () => {
  const savedKey = process.env["OPENAI_API_KEY"];

  beforeEach(() => {
    delete process.env["OPENAI_API_KEY"];
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = savedKey;
  });

  it("refuses a provider no registry knows", async () => {
    const error = await refusalOf({
      graph: graphSelecting("totally-not-a-provider"),
      registry: registry(),
      bridgeFactory: async () => null,
      context: contextWith({})
    });
    expect(error.issues.map((i) => i.kind)).toEqual(["model"]);
    expect(error.message).toContain('"totally-not-a-provider"');
  });

  it("refuses a model the provider does not offer", async () => {
    const catalogs: RunModelCatalogs = {
      listProviderIds: () => ["openai"],
      listModelIds: () => ["gpt-image-1"]
    };
    const error = await refusalOf({
      graph: graphSelecting("openai", "totally-not-a-real-model-xyz"),
      registry: registry(),
      bridgeFactory: async () => null,
      catalogs,
      context: contextWith({})
    });
    expect(error.issues.map((i) => i.kind)).toEqual(["model"]);
    expect(error.message).toContain("totally-not-a-real-model-xyz");
  });

  it("refuses a registered provider whose credential nothing resolves", async () => {
    const error = await refusalOf({
      graph: graphSelecting("openai"),
      registry: registry(),
      bridgeFactory: async () => null,
      context: contextWith({})
    });
    expect(error.issues.map((i) => i.kind)).toEqual(["credential"]);
    expect(error.message).toContain("OPENAI_API_KEY");
    expect(error.message).toContain("Settings");
  });

  it("resolves the credential through the injected context's store", async () => {
    const session = await ExecutionSession.create({
      graph: graphSelecting("openai"),
      registry: registry(),
      bridgeFactory: async () => null,
      context: contextWith({ OPENAI_API_KEY: "sk-injected" })
    });
    expect((await session.result).status).toBe("completed");
  });

  it("skips the credential check when the context serves its own providers", async () => {
    // A fake, a cassette, or the e2e server's scripted provider is resolved by
    // the context, so `getProvider` never reaches the registry and never reads
    // a key. Refusing the run for a secret it would not have used is what made
    // `directed-campaign-kit.test.ts` depend on an ambient OPENAI_API_KEY.
    const context = contextWith({});
    context.setProviderResolver(() => new FakeProvider());
    expect(context.hasProviderResolver).toBe(true);

    const session = await ExecutionSession.create({
      graph: graphSelecting("openai"),
      registry: registry(),
      bridgeFactory: async () => null,
      context
    });

    expect((await session.result).status).toBe("completed");
  });

  it("still refuses a model no provider offers when the context serves providers", async () => {
    // The resolver answers for credentials, not for whether the selection is
    // real: a graph naming a model nothing offers is still refused.
    const context = contextWith({});
    context.setProviderResolver(() => new FakeProvider());

    const error = await refusalOf({
      graph: graphSelecting("openai", "totally-not-a-real-model-xyz"),
      registry: registry(),
      bridgeFactory: async () => null,
      catalogs: {
        listProviderIds: () => ["openai"],
        listModelIds: () => ["gpt-image-1"]
      },
      context
    });
    expect(error.issues.map((i) => i.kind)).toEqual(["model"]);
  });

  it("reports model issues alone — an unregistered provider has no credential to check", async () => {
    const error = await refusalOf({
      graph: graphSelecting("totally-not-a-provider"),
      registry: registry(),
      bridgeFactory: async () => null,
      context: contextWith({})
    });
    expect(error.issues.every((i) => i.kind === "model")).toBe(true);
  });

  it("connects no Python bridge and accepts no job when it refuses", async () => {
    const bridgeFactory = vi.fn(async () => null);
    const onAccepted = vi.fn();
    await refusalOf({
      graph: graphSelecting("openai"),
      registry: registry(),
      bridgeFactory,
      persistence: { onAccepted },
      context: contextWith({})
    });
    expect(bridgeFactory).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("leaves a graph with no model selection untouched", async () => {
    const bridgeFactory = vi.fn(async () => null);
    const session = await ExecutionSession.create({
      graph: {
        nodes: [
          {
            id: "n1",
            type: "test.execution.Generate",
            properties: { model: {} }
          }
        ],
        edges: []
      },
      registry: registry(),
      bridgeFactory,
      context: contextWith({})
    });
    expect((await session.result).status).toBe("completed");
    expect(bridgeFactory).toHaveBeenCalledTimes(1);
  });

  it("refuses an unpicked model before connecting a bridge or accepting a job", async () => {
    const bridgeFactory = vi.fn(async () => null);
    const onAccepted = vi.fn();
    const error = await refusalOf({
      graph: { nodes: [unpicked("n1")], edges: [] },
      registry: registry(),
      bridgeFactory,
      persistence: { onAccepted },
      context: contextWith({})
    });
    expect(error.issues.map((i) => i.kind)).toEqual(["unset_model"]);
    expect(error.message).toContain('Node "n1" (test.execution.Imagine)');
    expect(error.message).toContain("Pick a model");
    expect(bridgeFactory).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("lets a custom-provider host declare its own registry", async () => {
    const catalogs: RunModelCatalogs = {
      listProviderIds: () => ["cassette"],
      listModelIds: () => ["replay-1"]
    };
    const session = await ExecutionSession.create({
      graph: graphSelecting("cassette", "replay-1"),
      registry: registry(),
      bridgeFactory: async () => null,
      catalogs,
      // The cassette needs no credential; the process-wide registry has never
      // heard of it, so the default checker would say nothing either way.
      providerConfiguration: providerConfigurationChecker([]),
      context: contextWith({})
    });
    expect((await session.result).status).toBe("completed");
  });
});

describe("ExecutionSession preflight — default secret resolver", () => {
  const savedKey = process.env["OPENAI_API_KEY"];

  beforeEach(() => {
    delete process.env["OPENAI_API_KEY"];
    store.secrets = {};
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = savedKey;
    store.secrets = {};
  });

  const options = () => ({
    graph: graphSelecting("openai"),
    registry: registry(),
    bridgeFactory: async () => null
  });

  it("refuses when the store the facade's own context reads holds nothing", async () => {
    const error = await refusalOf(options());
    expect(error.issues.map((i) => i.kind)).toEqual(["credential"]);
    expect(error.message).toContain("OPENAI_API_KEY");
  });

  it("runs once that same store answers", async () => {
    store.secrets["OPENAI_API_KEY"] = "sk-stored";
    const session = await ExecutionSession.create(options());
    expect((await session.result).status).toBe("completed");
  });

  it("accepts the env value the provider itself would read", async () => {
    process.env["OPENAI_API_KEY"] = "sk-env";
    const session = await ExecutionSession.create(options());
    expect((await session.result).status).toBe("completed");
  });
});

describe("unsetModelErrors", () => {
  it("skips a model fed by a data edge and a bypassed node", () => {
    const errors = unsetModelErrors(
      {
        nodes: [
          { id: "src", type: "test.execution.Generate", properties: {} },
          unpicked("fed"),
          unpicked("skipped", { ui_properties: { bypassed: true } }),
          unpicked("open")
        ],
        edges: [
          {
            id: "e1",
            source: "src",
            sourceHandle: "output",
            target: "fed",
            targetHandle: "model"
          }
        ]
      },
      registry()
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Node "open"');
  });
});

describe("collectPreflightIssues with run params", () => {
  const savedKey = process.env["ANTHROPIC_API_KEY"];
  beforeEach(() => {
    delete process.env["ANTHROPIC_API_KEY"];
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env["ANTHROPIC_API_KEY"];
    else process.env["ANTHROPIC_API_KEY"] = savedKey;
  });

  // A graph whose model input defaults to a provider with no stored key. A
  // mini app passes its own model for that input on every run.
  const graph = {
    nodes: [
      {
        id: "in-model",
        type: "nodetool.input.LanguageModelInput",
        properties: {
          name: "model",
          value: {
            type: "language_model",
            provider: "anthropic",
            id: "claude-sonnet-5"
          }
        }
      },
      { id: "ag", type: "test.execution.Generate", properties: { model: {} } }
    ],
    edges: [
      {
        source: "in-model",
        sourceHandle: "output",
        target: "ag",
        targetHandle: "model"
      }
    ]
  };
  const catalogs: RunModelCatalogs = {
    listProviderIds: () => ["anthropic", "openai"],
    listModelIds: () => undefined
  };
  const resolveSecret = (key: string) =>
    key === "OPENAI_API_KEY" ? "sk-configured" : null;

  it("checks the model the run passes, not the input's default", async () => {
    const issues = await collectPreflightIssues(graph, {
      catalogs,
      resolveSecret,
      params: {
        model: { type: "language_model", provider: "openai", id: "gpt-5" }
      }
    });
    expect(issues).toEqual([]);
  });

  it("still checks the input's default when the run passes no value", async () => {
    const issues = await collectPreflightIssues(graph, {
      catalogs,
      resolveSecret
    });
    expect(issues.map((issue) => issue.kind)).toEqual(["credential"]);
    expect(issues[0]?.message).toContain("ANTHROPIC_API_KEY");
  });

  it("tailors missing-credential preflight errors for OAuth-only Pika/Runway/Krea-account and API-key Krea (F40/F53)", async () => {
    vi.stubEnv("PIKA_ACCESS_TOKEN", "");
    vi.stubEnv("RUNWAY_ACCESS_TOKEN", "");
    vi.stubEnv("KREA_ACCESS_TOKEN", "");
    vi.stubEnv("KREA_API_KEY", "");
    try {
      const noSecrets = () => null;

      for (const provider of ["pika", "runway", "krea_account"] as const) {
        const issues = await collectPreflightIssues(
          graphSelecting(provider, "demo-model"),
          {
            catalogs: {
              listProviderIds: () => [provider],
              listModelIds: () => undefined
            },
            resolveSecret: noSecrets
          }
        );
        expect(issues.map((issue) => issue.kind)).toEqual(["credential"]);
        expect(issues[0]?.message).toMatch(/signing in/i);
        expect(issues[0]?.message).toContain("Settings → Models & Providers");
        expect(issues[0]?.message).not.toContain("_ACCESS_TOKEN");
        expect(issues[0]?.message).not.toMatch(/Store the secret/i);
      }

      const kreaIssues = await collectPreflightIssues(
        graphSelecting("krea", "krea/krea-3"),
        {
          catalogs: {
            listProviderIds: () => ["krea"],
            listModelIds: () => undefined
          },
          resolveSecret: noSecrets
        }
      );
      expect(kreaIssues.map((issue) => issue.kind)).toEqual(["credential"]);
      expect(kreaIssues[0]?.message).toContain('"KREA_API_KEY"');
      expect(kreaIssues[0]?.message).not.toContain("KREA_ACCESS_TOKEN");

      // F53: When Krea account OAuth is expired/unrefreshable, preflight reports the expired sign-in.
      const kreaExpiredIssues = await collectPreflightIssues(
        graphSelecting("krea_account", "krea/krea-3"),
        {
          catalogs: {
            listProviderIds: () => ["krea_account"],
            listModelIds: () => undefined
          },
          resolveSecret: (key) => {
            if (key === "KREA_ACCESS_TOKEN__REAUTH_REQUIRED") return "1";
            return null;
          }
        }
      );
      expect(kreaExpiredIssues.map((issue) => issue.kind)).toEqual(["credential"]);
      expect(kreaExpiredIssues[0]?.message).toMatch(/expired Krea/i);
      expect(kreaExpiredIssues[0]?.message).toContain("Settings → Models & Providers");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("passes owner userId through preflight to isProviderConfigured for MCP account providers (F74)", async () => {
    setExternalMcpResolver((userId) => ({
      servers: async () =>
        userId === "alice"
          ? [
              {
                id: "kling_ai",
                name: "Kling AI",
                transport: "http",
                url: "https://kling.ai/mcp",
                authType: "oauth",
                connected: true,
                generationEnabled: true
              }
            ]
          : [],
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    }));
    try {
      const catalogs: RunModelCatalogs = {
        listProviderIds: () => ["kling_mcp"],
        listModelIds: () => undefined
      };
      const aliceIssues = await collectPreflightIssues(
        graphSelecting("kling_mcp", "kling-video-v4_0"),
        { catalogs, resolveSecret: () => null, userId: "alice" }
      );
      expect(aliceIssues).toEqual([]);

      const bobIssues = await collectPreflightIssues(
        graphSelecting("kling_mcp", "kling-video-v4_0"),
        { catalogs, resolveSecret: () => null, userId: "bob" }
      );
      expect(bobIssues.map((i) => i.kind)).toEqual(["credential"]);
    } finally {
      setExternalMcpResolver(null);
    }
  });
});
