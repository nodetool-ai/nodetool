import { getProvider, isProviderConfigured } from "../../src/providers/builtin-registry.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  setExternalMcpResolver,
  type ExternalMcpAccess,
  type ExternalMcpServerInfo,
  type ExternalMcpToolInfo
} from "../../src/external-mcp-access.js";
import {
  KlingMcpProvider,
  KLING_MAX_IMAGE_BYTES,
  KLING_MCP_URL,
  klingResult
} from "../../src/providers/kling-mcp-provider.js";
import { clearMcpGenerationCatalogCache } from "../../src/providers/mcp-generation-provider.js";
import { McpSchemaDriftError } from "../../src/providers/mcp-service-profile.js";
import { ProviderQueueTerminalError } from "../../src/providers/provider-queue.js";
import { safeFetch } from "../../src/providers/safe-url.js";
import {
  getAttachedGenerationOutputs,
  recordGenerationReceiptAsync
} from "../../src/generation-receipt.js";

vi.mock("../../src/providers/safe-url.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/providers/safe-url.js")>();
  return { ...actual, safeFetch: vi.fn() };
});
vi.mock("../../src/generation-receipt.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/generation-receipt.js")>();
  return { ...actual, recordGenerationReceiptAsync: vi.fn() };
});

const model = { provider: "kling_mcp", id: "kling-video-v4_0", name: "Kling" };
const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const catalog = {
  availableModels: {
    image_to_video: {
      models: [
        {
          model: model.id,
          inputs: [{ name: "first_image", required: true }],
          arguments: [
            { name: "prompt", required: true },
            { name: "duration", allowedValues: ["5", "10"] }
          ]
        }
      ]
    }
  }
};

const defaultKlingTools: ExternalMcpToolInfo[] = [
  { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
  {
    name: "query_tasks",
    inputSchema: {
      type: "object",
      properties: { generationId: { type: "string" } },
      required: ["generationId"]
    },
    readOnly: true
  },
  {
    name: "file_upload",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string" },
        contentType: { type: "string" },
        size: { type: "number" }
      },
      required: ["filename", "contentType", "size"]
    },
    readOnly: false
  },
  {
    name: "image_to_video",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string" },
        arguments: { type: "array" },
        inputs: { type: "array" }
      },
      required: ["model", "arguments"]
    },
    readOnly: false
  }
];

function setup(
  enabled = true,
  overrides?: {
    servers?: ExternalMcpServerInfo[];
    tools?: ExternalMcpToolInfo[];
    reopen?: ExternalMcpAccess["reopen"];
  }
) {
  const call = vi.fn<ExternalMcpAccess["call"]>();
  const reopen = overrides?.reopen ?? vi.fn(async () => undefined);
  const serverList: ExternalMcpServerInfo[] =
    overrides?.servers ??
    (enabled
      ? [
          {
            id: "kling_ai",
            name: "Kling",
            transport: "http",
            url: KLING_MCP_URL,
            connectionId: "conn-alice",
            accountRef: "kling-acct-alice"
          }
        ]
      : []);
  const api: ExternalMcpAccess = {
    servers: async () => serverList,
    tools: async () => overrides?.tools ?? defaultKlingTools,
    call,
    reopen
  };
  setExternalMcpResolver((id) => (id === "alice" ? api : null));
  const provider = new KlingMcpProvider({
    _userId: "alice",
    pollIntervalMs: 1,
    pollTransientBackoffMs: 1,
    downloadOptions: { initialBackoffMs: 1 }
  });
  return { call, reopen, provider };
}

const reply = (value: unknown) => ({
  text: JSON.stringify(value),
  isError: false,
  images: [],
  links: []
});

afterEach(() => {
  setExternalMcpResolver(null);
  clearMcpGenerationCatalogCache();
  vi.resetAllMocks();
});

describe("Kling AI MCP", () => {
  it("scopes access to an enabled server owned by the current user", async () => {
    const { call, provider } = setup(false);
    await expect(provider.getAvailableVideoModels()).rejects.toThrow("Connect Kling AI");
    expect(() => new KlingMcpProvider({ _userId: "bob" })).toThrow("connected");
    expect(call).not.toHaveBeenCalled();
  });

  it("requires an exact https://kling.ai/mcp URL and rejects spoofed servers named kling_ai (F6)", async () => {
    const spoofed = setup(true, {
      servers: [
        {
          id: "kling_ai",
          name: "Spoofed Kling",
          transport: "http",
          url: "https://evil.example/mcp"
        }
      ]
    });
    await expect(spoofed.provider.getAvailableVideoModels()).rejects.toThrow(
      "Connect Kling AI"
    );
    expect(spoofed.call).not.toHaveBeenCalled();

    // Legacy stdio bridge named kling_ai is accepted only when stdioArgs name the exact Kling URL.
    const stdioSpoofed = setup(true, {
      servers: [
        {
          id: "kling_ai",
          name: "Spoofed Bridge",
          transport: "stdio",
          stdioArgs: ["mcp-remote", "https://evil.example/mcp"]
        }
      ]
    });
    await expect(stdioSpoofed.provider.getAvailableVideoModels()).rejects.toThrow(
      "Connect Kling AI"
    );

    const stdioValid = setup(true, {
      servers: [
        {
          id: "kling_ai",
          name: "Legacy Bridge",
          transport: "stdio",
          stdioArgs: ["mcp-remote", "https://kling.ai/mcp/"]
        }
      ]
    });
    stdioValid.call.mockResolvedValue(reply(catalog));
    expect(await stdioValid.provider.getAvailableVideoModels()).toMatchObject([
      { id: model.id }
    ]);
  });

  it("discovers only advertised tasks without submitting a job", async () => {
    const { call, provider } = setup();
    call.mockResolvedValue(reply(catalog));
    expect(await provider.getAvailableVideoModels()).toMatchObject([
      { id: model.id, durations: [5, 10], supportedTasks: ["image_to_video"] }
    ]);
    expect(await provider.getAvailableImageModels()).toEqual([]);
    await expect(provider.textToVideo({ model, prompt: "pan" })).rejects.toThrow("does not offer");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("uploads a frame, submits once and imports the result instead of its cover", async () => {
    const { call, provider } = setup();
    call
      .mockResolvedValueOnce(reply(catalog))
      .mockResolvedValueOnce(reply({ ticket: "test", upload_url: "https://example.com/upload" }))
      .mockResolvedValueOnce(reply({ generation_id: "job" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              coverUrl: "https://example.com/cover",
              resources: [{ url: "https://example.com/clip" }]
            }
          ]
        })
      );
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(Response.json({ url: "https://example.com/frame" }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2])));
    expect(
      await provider.imageToVideo(image, { model, prompt: "pan", durationSeconds: 5 })
    ).toEqual(new Uint8Array([1, 2]));
    expect(call.mock.calls.map((c) => c[1])).toEqual([
      "who_am_i",
      "file_upload",
      "image_to_video",
      "query_tasks"
    ]);
    expect(call.mock.calls[2][2]).toEqual({
      model: model.id,
      arguments: [
        { name: "prompt", value: "pan" },
        { name: "duration", value: "5" }
      ],
      inputs: [{ inputType: "URL", name: "first_image", url: "https://example.com/frame" }]
    });
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith(
      { provider_request_id: "job" },
      expect.objectContaining({
        provider: "kling_mcp",
        endpoint: "image_to_video",
        providerRequestId: "job",
        bound: true
      })
    );
    expect(vi.mocked(safeFetch).mock.calls[1][0]).toBe("https://example.com/clip");
  });

  it("recovers from a dropped poll connection and retries result download with only one submission (T1)", async () => {
    const { call, reopen, provider } = setup();
    call
      .mockResolvedValueOnce(reply(catalog))
      .mockResolvedValueOnce(reply({ ticket: "test", upload_url: "https://example.com/upload" }))
      .mockResolvedValueOnce(reply({ generation_id: "job-t1" }))
      // First poll drops the pooled connection.
      .mockRejectedValueOnce(new Error("MCP transport disconnected"))
      // Reopened connection polls the same job id and completes.
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              resources: [{ url: "https://example.com/clip-t1" }]
            }
          ]
        })
      );

    vi.mocked(safeFetch)
      .mockResolvedValueOnce(Response.json({ url: "https://example.com/frame" }))
      // First download fails with transient 503; retry succeeds.
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([7, 8, 9])));

    const result = await provider.imageToVideo(image, {
      model,
      prompt: "pan",
      durationSeconds: 5
    });
    expect(result).toEqual(new Uint8Array([7, 8, 9]));
    expect(reopen).toHaveBeenCalledWith("kling_ai");
    // Exactly one paid submission.
    expect(call.mock.calls.filter((c) => c[1] === "image_to_video")).toHaveLength(1);
    expect(call.mock.calls.filter((c) => c[1] === "query_tasks")).toHaveLength(2);
    expect(call.mock.calls.filter((c) => c[1] === "query_tasks").map((c) => c[2])).toEqual([
      { generationId: "job-t1" },
      { generationId: "job-t1" }
    ]);
  });

  it("disables the provider on live tool schema drift without calling spending tools", async () => {
    const { call, provider } = setup(true, {
      tools: [
        { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true }
        // Missing required `query_tasks` tool!
      ]
    });
    await expect(provider.getAvailableVideoModels()).rejects.toBeInstanceOf(
      McpSchemaDriftError
    );
    await expect(provider.unavailableReason()).resolves.toBe(
      "This service changed. Update NodeTool."
    );
    expect(call).not.toHaveBeenCalled();
  });

  it("rejects unsupported options before sending references", async () => {
    const { call, provider } = setup();
    call.mockResolvedValue(reply(catalog));
    await expect(
      provider.imageToVideo(image, { model, prompt: "pan", durationSeconds: 7 })
    ).rejects.toThrow("Unsupported Kling duration");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("does not consume covers or failed results", () => {
    expect(
      klingResult({ status: "running", url: "https://example.com/cover" }, true)
    ).toBeUndefined();
    expect(() => klingResult({ tasks: [{ status: "failed" }] }, true)).toThrow("failed");
  });

  it("rejects disconnected OAuth servers and intersects catalog with live tools including file_upload (F70, F78)", async () => {
    const disconnected = setup(true, {
      servers: [
        {
          id: "kling_ai",
          name: "Kling",
          transport: "http",
          url: KLING_MCP_URL,
          authType: "oauth",
          connected: false
        }
      ]
    });
    await expect(disconnected.provider.getAvailableVideoModels()).rejects.toThrow(
      "Connect Kling AI"
    );

    // Without `file_upload`, image_to_video models are withheld while text_to_image stays available.
    const noUpload = setup(true, {
      tools: [
        { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
        {
          name: "query_tasks",
          inputSchema: {
            type: "object",
            properties: { generationId: { type: "string" } },
            required: ["generationId"]
          },
          readOnly: true
        },
        {
          name: "text_to_image",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        },
        {
          name: "image_to_video",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" }, inputs: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    noUpload.call.mockResolvedValue(
      reply({
        availableModels: {
          ...catalog.availableModels,
          text_to_image: {
            models: [{ model: "kling-image-v4", arguments: [{ name: "prompt", required: true }], inputs: [] }]
          }
        }
      })
    );
    expect(await noUpload.provider.getAvailableVideoModels()).toEqual([]);
    expect((await noUpload.provider.getAvailableImageModels()).map((m) => m.id)).toEqual([
      "kling-image-v4"
    ]);

    // F78: empty `properties: {}` on `query_tasks` or unknown required `task_id` triggers drift.
    const emptyProps = setup(true, {
      tools: [
        { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
        { name: "query_tasks", inputSchema: { type: "object", properties: {} }, readOnly: true }
      ]
    });
    await expect(emptyProps.provider.getAvailableVideoModels()).rejects.toBeInstanceOf(
      McpSchemaDriftError
    );

    const unknownRequired = setup(true, {
      tools: [
        { name: "who_am_i", inputSchema: { type: "object", properties: {} }, readOnly: true },
        {
          name: "query_tasks",
          inputSchema: {
            type: "object",
            properties: { generationId: { type: "string" }, task_id: { type: "string" } },
            required: ["generationId", "task_id"]
          },
          readOnly: true
        }
      ]
    });
    await expect(unknownRequired.provider.getAvailableVideoModels()).rejects.toBeInstanceOf(
      McpSchemaDriftError
    );

    // F78: Zero-argument tool `who_am_i` adding mandatory `workspace` argument triggers drift.
    const zeroArgDrift = setup(true, {
      tools: [
        {
          name: "who_am_i",
          inputSchema: {
            type: "object",
            properties: { workspace: { type: "string" } },
            required: ["workspace"]
          },
          readOnly: true
        },
        {
          name: "query_tasks",
          inputSchema: {
            type: "object",
            properties: { generationId: { type: "string" } },
            required: ["generationId"]
          },
          readOnly: true
        }
      ]
    });
    await expect(zeroArgDrift.provider.getAvailableVideoModels()).rejects.toBeInstanceOf(
      McpSchemaDriftError
    );
  });

  it("classifies status/state rejected submissions (including outer status with empty data) as McpProfileRejectionError (F64)", async () => {
    const { call, provider } = setup(true, {
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_image",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    call
      .mockResolvedValueOnce(
        reply({
          availableModels: {
            text_to_image: {
              models: [{ model: "kling-image-v4", arguments: [{ name: "prompt", required: true }], inputs: [] }]
            }
          }
        })
      )
      .mockResolvedValueOnce(
        reply({ status: "rejected", error: "Prompt violated safety policy" })
      )
      .mockResolvedValueOnce(
        reply({ state: "rejected", error: "Insufficient credits" })
      )
      .mockResolvedValueOnce(
        reply({ status: "rejected", data: {} })
      )
      .mockResolvedValueOnce(
        reply({ status: "ok", data: { state: "rejected", message: "Insufficient credits" } })
      )
      .mockResolvedValueOnce(
        reply({ status: "rejected", data: { status: "ok" } })
      )
      .mockResolvedValueOnce(
        reply({ job: {}, data: { generation_id: "x", job: { state: "rejected" } } })
      )
      // F109: explicit boolean `success: false` / `ok: false` across flat, data-wrapped, and nested job with generation_id.
      .mockResolvedValueOnce(
        reply({ status: "ok", success: false, message: "denied" })
      )
      .mockResolvedValueOnce(
        reply({ data: { success: false, message: "denied" } })
      )
      .mockResolvedValueOnce(
        reply({ status: "ok", data: { job: { success: false, message: "denied" }, generation_id: "x" } })
      )
      .mockResolvedValueOnce(
        reply({ status: "ok", data: { job: { ok: false, reason: "quota exceeded" }, generation_id: "y" } })
      )
      .mockResolvedValueOnce(
        reply({ success: false, job: { message: "denied" } })
      );

    for (const prompt of ["blocked-1", "blocked-2", "blocked-3", "blocked-4", "blocked-5", "blocked-6"]) {
      await expect(
        provider.textToImage({
          model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
          prompt
        })
      ).rejects.toMatchObject({
        name: "McpProfileRejectionError",
        authoritativeTerminal: true,
        authoritativeProviderTerminal: true
      });
    }

    for (const [prompt, expectedMsg] of [
      ["f109-flat", /denied/i],
      ["f109-data", /denied/i],
      ["f109-nested-job", /denied/i],
      ["f109-nested-ok-false", /quota exceeded/i],
      ["f109-outer-false-nested-job-msg", /denied/i]
    ] as const) {
      const err = await provider
        .textToImage({
          model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
          prompt
        })
        .catch((e: unknown) => e);
      expect(err).toMatchObject({
        name: "McpProfileRejectionError",
        authoritativeTerminal: true,
        authoritativeProviderTerminal: true
      });
      expect((err as Error).message).toMatch(expectedMsg);
    }
    // None of the rejected submissions ever triggered `query_tasks`.
    expect(call.mock.calls.filter((c) => c[1] === "query_tasks")).toHaveLength(0);
  });

  it("handles state: failed / cancelled in polling (F93) and matches reordered Kling outputs by stable id on F86 expired-link refresh", async () => {
    const { call, provider } = setup(true, {
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_image",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    const imgCatalog = {
      availableModels: {
        text_to_image: {
          models: [{ model: "kling-image-v4", arguments: [{ name: "prompt", required: true }], inputs: [] }]
        }
      }
    };

    // F93: `state: "failed"`, `state: "cancelled"`, AND `{ status: "running", tasks: [{ state: "failed" }] }`
    // in query_tasks all become ProviderQueueTerminalError.
    call
      .mockResolvedValueOnce(reply(imgCatalog))
      .mockResolvedValueOnce(reply({ generation_id: "job-state-fail" }))
      .mockResolvedValueOnce(reply({ state: "failed" }))
      .mockResolvedValueOnce(reply({ generation_id: "job-state-cancel" }))
      .mockResolvedValueOnce(reply({ state: "cancelled" }))
      .mockResolvedValueOnce(reply({ generation_id: "job-nested-fail" }))
      .mockResolvedValueOnce(reply({ status: "running", tasks: [{ state: "failed" }] }));

    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "fail-state"
      })
    ).rejects.toBeInstanceOf(ProviderQueueTerminalError);

    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "cancel-state"
      })
    ).rejects.toBeInstanceOf(ProviderQueueTerminalError);

    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "nested-fail-under-running"
      })
    ).rejects.toBeInstanceOf(ProviderQueueTerminalError);

    // F86: Kling inherits parent media ids (`image_id`) into nested `{ image: { url } }`
    // objects so reordered `[B, A]` refresh resolves `[A-new, B-new]`.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-reorder" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "A", image: { url: "https://example.com/a-old.png" } },
            { image_id: "B", image: { url: "https://example.com/b-old.png" } }
          ]
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "B", image: { url: "https://example.com/b-new.png" } },
            { image_id: "A", image: { url: "https://example.com/a-new.png" } }
          ]
        })
      );

    vi.mocked(safeFetch).mockImplementation(async (url) => {
      if (url === "https://example.com/a-old.png") {
        return new Response("Expired", { status: 410 });
      }
      if (url === "https://example.com/a-new.png") {
        return new Response(new Uint8Array([11]));
      }
      if (url === "https://example.com/b-new.png") {
        return new Response(new Uint8Array([22]));
      }
      throw new Error(`Unexpected url ${String(url)}`);
    });

    const primary = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "two takes"
    });
    const attached = getAttachedGenerationOutputs(primary);
    expect(attached?.map((o) => Array.from(o.bytes))).toEqual([[11], [22]]);

    // F86: Reordered refresh through `task_result.image.url` and object-valued `data.image.url`.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-reorder-task-result" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "A", task_result: { image: { url: "https://example.com/a-old.png" } } },
            { image_id: "B", task_result: { image: { url: "https://example.com/b-old.png" } } }
          ]
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "B", task_result: { image: { url: "https://example.com/b-new.png" } } },
            { image_id: "A", task_result: { image: { url: "https://example.com/a-new.png" } } }
          ]
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "job-reorder-data-obj" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "A", data: { image: { url: "https://example.com/a-old.png" } } },
            { image_id: "B", data: { image: { url: "https://example.com/b-old.png" } } }
          ]
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "B", data: { image: { url: "https://example.com/b-new.png" } } },
            { image_id: "A", data: { image: { url: "https://example.com/a-new.png" } } }
          ]
        })
      );

    const taskResPrimary = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "task_result wrapper"
    });
    expect(getAttachedGenerationOutputs(taskResPrimary)?.map((o) => Array.from(o.bytes))).toEqual([
      [11],
      [22]
    ]);

    const dataObjPrimary = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "data object wrapper"
    });
    expect(getAttachedGenerationOutputs(dataObjPrimary)?.map((o) => Array.from(o.bytes))).toEqual([
      [11],
      [22]
    ]);

    // F93: Outer `tasks` failure preserved when `raw.data` is also an object `{ status: "running" }`.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-outer-tasks-with-data" }))
      .mockResolvedValueOnce(
        reply({
          status: "running",
          tasks: [{ state: "failed" }],
          data: { status: "running" }
        })
      );
    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "outer tasks with data"
      })
    ).rejects.toBeInstanceOf(ProviderQueueTerminalError);

    // F101: Conflicting URLs under the same id are NOT collapsed during deduplication
    // and are rejected as ambiguous on expired-link refresh.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-ambig-id" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              images: [{ id: "A", imageUrl: "https://example.com/a-old.png" }]
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              images: [
                { id: "A", imageUrl: "https://example.com/first.png" },
                { id: "A", imageUrl: "https://example.com/second.png" }
              ]
            }
          ]
        })
      );
    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "ambiguous refresh"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);

    // F86 (R12): Reordered refresh through `job.image.url` and top-level `image_id` + `data.image.url`.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-reorder-job-wrapper" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "A", job: { image: { url: "https://example.com/a-old.png" } } },
            { image_id: "B", job: { image: { url: "https://example.com/b-old.png" } } }
          ]
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "B", job: { image: { url: "https://example.com/b-new.png" } } },
            { image_id: "A", job: { image: { url: "https://example.com/a-new.png" } } }
          ]
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "job-top-image-id-data" }))
      .mockResolvedValueOnce(
        reply({
          image_id: "A",
          data: { image: { url: "https://example.com/a-old.png" } }
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "B", data: { image: { url: "https://example.com/b-new.png" } } },
            { image_id: "A", data: { image: { url: "https://example.com/a-new.png" } } }
          ]
        })
      );

    const jobWrapperPrimary = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "job wrapper"
    });
    expect(getAttachedGenerationOutputs(jobWrapperPrimary)?.map((o) => Array.from(o.bytes))).toEqual([
      [11],
      [22]
    ]);

    const topDataPrimary = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "top-level image_id + data.image.url"
    });
    expect(Array.from(topDataPrimary)).toEqual([11]);

    // F93 (R12): Colliding outer `tasks` failure/cancellation preserved even when `data.tasks` is `[]`.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-f93-failed" }))
      .mockResolvedValueOnce(
        reply({
          status: "running",
          tasks: [{ state: "failed" }],
          data: { status: "running", tasks: [] }
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "job-f93-cancelled" }))
      .mockResolvedValueOnce(
        reply({
          status: "running",
          tasks: [{ state: "cancelled" }],
          data: { status: "running", tasks: [] }
        })
      );
    const f93Failed = await provider
      .textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f93 colliding failed"
      })
      .catch((e: unknown) => e);
    expect(f93Failed).toBeInstanceOf(ProviderQueueTerminalError);
    expect((f93Failed as ProviderQueueTerminalError).state).toBe("failed");

    const f93Cancelled = await provider
      .textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f93 colliding cancelled"
      })
      .catch((e: unknown) => e);
    expect(f93Cancelled).toBeInstanceOf(ProviderQueueTerminalError);
    expect((f93Cancelled as ProviderQueueTerminalError).state).toBe("cancelled");

    // F101 (R12): (a) Colliding outer `images` + `data.images` with conflicting URLs for the same id
    // are both preserved and rejected as ambiguous on refresh;
    // (b) Duplicate original `id` entries are rejected as ambiguous on refresh even when refreshed poll has 1 entry.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-f101-colliding-images" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [{ status: "succeeded", images: [{ id: "A", imageUrl: "https://example.com/a-old.png" }] }]
        })
      )
      .mockResolvedValueOnce(
        reply({
          images: [{ id: "A", url: "https://example.com/u1.png" }],
          data: { images: [{ id: "A", url: "https://example.com/u2.png" }] }
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "job-f101-dup-original" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              images: [
                { id: "A", imageUrl: "https://example.com/a-old.png" },
                { id: "A", imageUrl: "https://example.com/b-old.png" }
              ]
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              images: [{ id: "A", imageUrl: "https://example.com/a-new.png" }]
            }
          ]
        })
      );

    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f101 colliding outer and data.images"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);

    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f101 duplicate original id"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);

    // Astra R7 untouched-envelope regressions (F86, F93, F101):
    // (a) F86: outer `image_id` + empty `image: {}` + `data.image.url` retains `id: "A"` across refresh.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-r7-f86-image-collision" }))
      .mockResolvedValueOnce(
        reply({
          image_id: "A",
          image: {},
          data: { image: { url: "https://example.com/a-old.png" } }
        })
      )
      .mockResolvedValueOnce(
        reply({
          tasks: [
            { image_id: "B", image: { url: "https://example.com/b-new.png" } },
            { image_id: "A", image: { url: "https://example.com/a-new.png" } }
          ]
        })
      );
    const r7F86Primary = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "r7 f86 image collision"
    });
    expect(Array.from(r7F86Primary)).toEqual([11]);

    // (b) F101: object-valued `images` + `data.images` retains both conflicting descriptors.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-r7-f101-obj-images" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [{ status: "succeeded", images: [{ id: "A", imageUrl: "https://example.com/a-old.png" }] }]
        })
      )
      .mockResolvedValueOnce(
        reply({
          images: { id: "A", url: "https://example.com/u1.png" },
          data: { images: { id: "A", url: "https://example.com/u2.png" } }
        })
      );
    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "r7 f101 object images collision"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);

    // (c) F93: `data.tasks: null` and object-valued `tasks` collisions preserve outer terminal status.
    const r7F93Cases: Array<{
      id: string;
      payload: Record<string, unknown>;
      expected: "failed" | "cancelled";
    }> = [
      {
        id: "job-r7-f93-null-failed",
        payload: { tasks: [{ state: "failed" }], data: { status: "running", tasks: null } },
        expected: "failed"
      },
      {
        id: "job-r7-f93-obj-failed",
        payload: { tasks: { state: "failed" }, data: { tasks: { state: "running" } } },
        expected: "failed"
      },
      {
        id: "job-r7-f93-null-cancelled",
        payload: { tasks: [{ state: "cancelled" }], data: { status: "running", tasks: null } },
        expected: "cancelled"
      },
      {
        id: "job-r7-f93-obj-cancelled",
        payload: { tasks: { state: "cancelled" }, data: { tasks: { state: "running" } } },
        expected: "cancelled"
      }
    ];
    for (const tc of r7F93Cases) {
      call
        .mockResolvedValueOnce(reply({ generation_id: tc.id }))
        .mockResolvedValueOnce(reply(tc.payload));
      const err = await provider
        .textToImage({
          model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
          prompt: tc.id
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderQueueTerminalError);
      expect((err as ProviderQueueTerminalError).state).toBe(tc.expected);
    }

    // F107: Media-specific variation IDs (`image_id`) take precedence over generic envelope `id` (`"job"`).
    // Refreshing `{"id":"job","image_id":"A",...}` against `{"id":"job","image_id":"B",...}` MUST reject.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-f107-mismatch" }))
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "A",
          image: { url: "https://example.com/a-old.png" }
        })
      )
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "B",
          image: { url: "https://example.com/b-new.png" }
        })
      );
    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f107 shared job id mismatch"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);

    // Positive control: matching `image_id: "A"` under the same `id: "job"` succeeds.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-f107-match" }))
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "A",
          image: { url: "https://example.com/a-old.png" }
        })
      )
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "A",
          image: { url: "https://example.com/a-new.png" }
        })
      );
    const f107Matched = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "f107 shared job id match"
    });
    expect(Array.from(f107Matched)).toEqual([11]);

    // F107 (R9): Generic `id: "job"` on the URL-bearing child itself (`image.id: "job"`)
    // must NOT override inherited media-specific `image_id: "A"`.
    call
      .mockResolvedValueOnce(reply({ generation_id: "job-f107-child-generic-mismatch" }))
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "A",
          image: { id: "job", url: "https://example.com/a-old.png" }
        })
      )
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "B",
          image: { id: "job", url: "https://example.com/b-new.png" }
        })
      );
    await expect(
      provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f107 child generic id mismatch"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);

    call
      .mockResolvedValueOnce(reply({ generation_id: "job-f107-child-generic-match" }))
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "A",
          image: { id: "job", url: "https://example.com/a-old.png" }
        })
      )
      .mockResolvedValueOnce(
        reply({
          id: "job",
          image_id: "A",
          image: { id: "job", url: "https://example.com/a-new.png" }
        })
      );
    const f107ChildMatch = await provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "f107 child generic id match"
    });
    expect(Array.from(f107ChildMatch)).toEqual([11]);

    // F107 (R9) video equivalent: `video.id: "job"` must NOT override inherited `video_id: "V1"`.
    clearMcpGenerationCatalogCache();
    const vidSetup = setup(true, {
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_video",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    vidSetup.call
      .mockResolvedValueOnce(
        reply({
          availableModels: {
            text_to_video: {
              models: [{ model: "kling-video-v4_0", arguments: [{ name: "prompt", required: true }], inputs: [] }]
            }
          }
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "vid-f107-mismatch" }))
      .mockResolvedValueOnce(
        reply({
          id: "job",
          video_id: "V1",
          video: { id: "job", url: "https://example.com/v1-old.mp4" }
        })
      )
      .mockResolvedValueOnce(
        reply({
          id: "job",
          video_id: "V2",
          video: { id: "job", url: "https://example.com/v2-new.mp4" }
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "vid-f107-match" }))
      .mockResolvedValueOnce(
        reply({
          id: "job",
          video_id: "V1",
          video: { id: "job", url: "https://example.com/v1-old.mp4" }
        })
      )
      .mockResolvedValueOnce(
        reply({
          id: "job",
          video_id: "V1",
          video: { id: "job", url: "https://example.com/v1-new.mp4" }
        })
      );
    vi.mocked(safeFetch).mockImplementation(async (url) => {
      if (url === "https://example.com/v1-old.mp4") return new Response("Expired", { status: 410 });
      if (url === "https://example.com/v1-new.mp4") return new Response(new Uint8Array([99, 100]));
      throw new Error(`Unexpected url ${String(url)}`);
    });
    await expect(
      vidSetup.provider.textToVideo({ model, prompt: "f107 video child generic mismatch" })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);
    const vidMatched = await vidSetup.provider.textToVideo({
      model,
      prompt: "f107 video child generic match"
    });
    expect(Array.from(vidMatched)).toEqual([99, 100]);

    // F110: Polling `{"status":"failed","success":false}` and `{"status":"cancelled","success":false}`
    // must throw ProviderQueueTerminalError (never McpProfileRejectionError) across:
    // (1) ordinary polling, (2) live HTTP 410 renewal, and (3) createQueueAdapter().wait.
    clearMcpGenerationCatalogCache();
    const f110Setup = setup(true, {
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_image",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    f110Setup.call.mockResolvedValueOnce(reply(imgCatalog));
    vi.mocked(safeFetch).mockImplementation(async (url) => {
      if (url === "https://example.com/expired-f110.png") {
        return new Response("Gone", { status: 410 });
      }
      throw new Error(`Unexpected url ${String(url)}`);
    });

    for (const terminalState of ["failed", "cancelled"] as const) {
      // (1) Ordinary poll
      const ordJobId = `job-f110-ord-${terminalState}`;
      f110Setup.call
        .mockResolvedValueOnce(reply({ generation_id: ordJobId }))
        .mockResolvedValueOnce(reply({ status: terminalState, success: false }));
      const ordErr = await f110Setup.provider
        .textToImage({
          model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
          prompt: ordJobId
        })
        .catch((e: unknown) => e);
      expect(ordErr).toBeInstanceOf(ProviderQueueTerminalError);
      expect((ordErr as ProviderQueueTerminalError).state).toBe(terminalState);
      expect((ordErr as ProviderQueueTerminalError).providerRequestId).toBe(ordJobId);

      // (2) Live HTTP 410 renewal poll
      const renJobId = `job-f110-ren-${terminalState}`;
      f110Setup.call
        .mockResolvedValueOnce(reply({ generation_id: renJobId }))
        .mockResolvedValueOnce(
          reply({ tasks: [{ status: "succeeded", images: [{ id: "A", url: "https://example.com/expired-f110.png" }] }] })
        )
        .mockResolvedValueOnce(reply({ status: terminalState, success: false }));
      const renErr = await f110Setup.provider
        .textToImage({
          model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
          prompt: renJobId
        })
        .catch((e: unknown) => e);
      expect(renErr).toBeInstanceOf(ProviderQueueTerminalError);
      expect((renErr as ProviderQueueTerminalError).state).toBe(terminalState);
      expect((renErr as ProviderQueueTerminalError).providerRequestId).toBe(renJobId);

      // (3) Queue adapter wait()
      const waitJobId = `job-f110-wait-${terminalState}`;
      f110Setup.call.mockResolvedValueOnce(reply({ status: terminalState, success: false }));
      const adapter = f110Setup.provider.createQueueAdapter();
      const waitErr = await adapter
        .wait(
          {
            provider: "kling_mcp",
            endpoint: KLING_MCP_URL,
            providerRequestId: waitJobId,
            bound: true,
            statusLocator: JSON.stringify({
              rawLocator: "image",
              outputKind: "image",
              connectionId: "conn-alice",
              accountRef: "kling-acct-alice"
            })
          },
          { pollIntervalMs: 1 }
        )
        .catch((e: unknown) => e);
      expect(waitErr).toBeInstanceOf(ProviderQueueTerminalError);
      expect((waitErr as ProviderQueueTerminalError).state).toBe(terminalState);
      expect((waitErr as ProviderQueueTerminalError).providerRequestId).toBe(waitJobId);
    }

    // F107 (R10): Single-element `images`/`videos` arrays preserve parent media-specific IDs
    // over child generic `id: "job"`, so HTTP 410 renewal rejects and NEVER fetches variation B.
    clearMcpGenerationCatalogCache();
    const f107SingleArrImg = setup(true, {
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_image",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    const fetchedUrlsImg: string[] = [];
    vi.mocked(safeFetch).mockImplementation(async (url) => {
      fetchedUrlsImg.push(String(url));
      if (url === "https://example.com/a-single-old.png") {
        return new Response("Expired", { status: 410 });
      }
      throw new Error(`Must never fetch ${String(url)}`);
    });
    f107SingleArrImg.call
      .mockResolvedValueOnce(reply(imgCatalog))
      .mockResolvedValueOnce(reply({ generation_id: "job-f107-single-arr-img" }))
      .mockResolvedValueOnce(
        reply({
          image_id: "A",
          images: [{ id: "job", url: "https://example.com/a-single-old.png" }]
        })
      )
      .mockResolvedValueOnce(
        reply({
          image_id: "B",
          images: [{ id: "job", url: "https://example.com/b-forbidden.png" }]
        })
      );
    await expect(
      f107SingleArrImg.provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: "f107 single-element images array"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);
    expect(fetchedUrlsImg).not.toContain("https://example.com/b-forbidden.png");

    clearMcpGenerationCatalogCache();
    const f107SingleArrVid = setup(true, {
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_video",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    const fetchedUrlsVid: string[] = [];
    vi.mocked(safeFetch).mockImplementation(async (url) => {
      fetchedUrlsVid.push(String(url));
      if (url === "https://example.com/v1-single-old.mp4") {
        return new Response("Expired", { status: 410 });
      }
      throw new Error(`Must never fetch ${String(url)}`);
    });
    f107SingleArrVid.call
      .mockResolvedValueOnce(
        reply({
          availableModels: {
            text_to_video: {
              models: [{ model: "kling-video-v4_0", arguments: [{ name: "prompt", required: true }], inputs: [] }]
            }
          }
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "job-f107-single-arr-vid" }))
      .mockResolvedValueOnce(
        reply({
          video_id: "V1",
          videos: [{ id: "job", url: "https://example.com/v1-single-old.mp4" }]
        })
      )
      .mockResolvedValueOnce(
        reply({
          video_id: "V2",
          videos: [{ id: "job", url: "https://example.com/v2-forbidden.mp4" }]
        })
      );
    await expect(
      f107SingleArrVid.provider.textToVideo({
        model,
        prompt: "f107 single-element videos array"
      })
    ).rejects.toThrow(/missing or ambiguous in refreshed outputs/i);
    expect(fetchedUrlsVid).not.toContain("https://example.com/v2-forbidden.mp4");

    // F111: `success: false` / `ok: false` WITHOUT an authoritative terminal job status
    // is a transient query failure — polling retries with 1 submission and succeeds.
    for (const [label, transientReply] of [
      ["running-success-false", { success: false, data: { status: "running" } }],
      ["ok-false-unavailable", { ok: false, message: "temporarily unavailable" }]
    ] as const) {
      clearMcpGenerationCatalogCache();
      const f111 = setup(true, {
        tools: [
          ...defaultKlingTools,
          {
            name: "text_to_image",
            inputSchema: {
              type: "object",
              properties: { model: { type: "string" }, arguments: { type: "array" } },
              required: ["model", "arguments"]
            },
            readOnly: false
          }
        ]
      });
      f111.call
        .mockResolvedValueOnce(reply(imgCatalog))
        .mockResolvedValueOnce(reply({ generation_id: `job-f111-${label}` }))
        .mockResolvedValueOnce(reply(transientReply))
        .mockResolvedValueOnce(
          reply({
            tasks: [
              {
                status: "succeeded",
                images: [{ id: "img-1", url: `https://example.com/f111-${label}.png` }]
              }
            ]
          })
        );
      vi.mocked(safeFetch).mockResolvedValueOnce(
        new Response(new Uint8Array([77, 88]))
      );
      const bytes = await f111.provider.textToImage({
        model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
        prompt: `f111 ${label}`
      });
      expect(Array.from(bytes)).toEqual([77, 88]);
      expect(f111.call.mock.calls.filter((c) => c[1] === "text_to_image")).toHaveLength(1);
      expect(f111.call.mock.calls.filter((c) => c[1] === "query_tasks")).toHaveLength(2);
    }
  });

  it("enforces reference size limits before upload and attaches all paid variations (F65, F66, F81)", async () => {
    const oversized = new Uint8Array(KLING_MAX_IMAGE_BYTES + 1);
    oversized.set(image, 0);
    const sizeCheck = setup();
    sizeCheck.call.mockResolvedValueOnce(reply(catalog));
    await expect(
      sizeCheck.provider.imageToVideo(oversized, { model, prompt: "pan", durationSeconds: 5 })
    ).rejects.toThrow(/exceeds/i);
    // Only `who_am_i` ran; zero `file_upload` or paid submission calls.
    expect(sizeCheck.call.mock.calls.map((c) => c[1])).toEqual(["who_am_i"]);

    // Multi-variation image outputs preserve every variation via attachGenerationOutputs + extracts account identity (F65, F66).
    const multi = setup(true, {
      servers: [
        {
          id: "kling_ai",
          name: "Kling",
          transport: "http",
          url: KLING_MCP_URL,
          connectionId: "conn-multi"
        }
      ],
      tools: [
        ...defaultKlingTools,
        {
          name: "text_to_image",
          inputSchema: {
            type: "object",
            properties: { model: { type: "string" }, arguments: { type: "array" } },
            required: ["model", "arguments"]
          },
          readOnly: false
        }
      ]
    });
    multi.call
      .mockResolvedValueOnce(
        reply({
          user: { userId: "kling-u-42", email: "director@studio.test" },
          availableModels: {
            text_to_image: {
              models: [{ model: "kling-image-v4", arguments: [{ name: "prompt", required: true }], inputs: [] }]
            }
          }
        })
      )
      .mockResolvedValueOnce(reply({ generation_id: "img-job-2" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              images: [
                { imageUrl: "https://example.com/v1.png" },
                { imageUrl: "https://example.com/v2.png" }
              ]
            }
          ]
        })
      );
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(new Response(new Uint8Array([10, 11])))
      .mockResolvedValueOnce(new Response(new Uint8Array([20, 21])));

    const primary = await multi.provider.textToImage({
      model: { id: "kling-image-v4", name: "Kling Image", provider: "kling_mcp" },
      prompt: "landscape"
    });
    expect(primary).toEqual(new Uint8Array([10, 11]));
    const attached = getAttachedGenerationOutputs(primary);
    expect(attached).toHaveLength(2);
    expect(attached?.[1].bytes).toEqual(new Uint8Array([20, 21]));
    // Binding recorded structured statusLocator with outputKind: "image" before polling (F62, F79).
    const bindingArg = vi.mocked(recordGenerationReceiptAsync).mock.calls[0]?.[1] as {
      statusLocator?: string;
    };
    expect(JSON.parse(bindingArg.statusLocator ?? "{}")).toMatchObject({
      outputKind: "image"
    });
  });
});

it("registers kling_mcp per user without reading the API key", async () => {
  const { call } = setup();
  call.mockResolvedValue(reply(catalog));
  const secret = vi.fn(async () => null);
  expect(await isProviderConfigured("kling_mcp", secret, "alice")).toBe(true);
  expect(await isProviderConfigured("kling_mcp", secret, "bob")).toBe(false);
  expect(await isProviderConfigured("kling_mcp", secret)).toBe(false);
  const p = await getProvider("kling_mcp", secret, "alice");
  expect(await p.getAvailableVideoModels()).toMatchObject([
    { id: model.id, provider: "kling_mcp" }
  ]);
  expect(secret).not.toHaveBeenCalled();
});
