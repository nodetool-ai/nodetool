import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ProcessingContext,
  ScriptedProvider,
  type ScriptedEndpointReply
} from "@nodetool-ai/runtime";
import {
  cleanParams,
  hfChatCompletion,
  hfPipelineBinary,
  hfPipelineJson,
  imageRefFromBase64,
  imageRefFromBytes,
  isRefSet,
  normalizeMediaMimeType,
  refToBase64,
  refToBytes,
  validateHfModelId,
  videoRefFromBytes
} from "../src/huggingface-base.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("media ref helpers", () => {
  it("isRefSet detects data/uri/asset_id presence and rejects empty Uint8Array", () => {
    expect(isRefSet(undefined)).toBe(false);
    expect(isRefSet(null)).toBe(false);
    expect(isRefSet({ type: "image" })).toBe(false);
    expect(isRefSet({ type: "image", data: new Uint8Array(0) })).toBe(false);
    expect(isRefSet({ type: "image", uri: "   ", asset_id: "   " })).toBe(false);
    expect(isRefSet({ type: "image", uri: "http://x" })).toBe(true);
    expect(isRefSet({ type: "image", data: "abc" })).toBe(true);
    expect(isRefSet({ type: "image", data: new Uint8Array([1]) })).toBe(true);
    expect(isRefSet({ type: "image", uri: "", asset_id: "asset-1", data: null })).toBe(true);
  });

  it("refToBytes decodes a data URI", async () => {
    const bytes = await refToBytes({
      data: "data:image/png;base64," + Buffer.from("hello").toString("base64")
    });
    expect(Buffer.from(bytes).toString()).toBe("hello");
  });

  it("refToBytes decodes raw base64 in data", async () => {
    const bytes = await refToBytes({
      data: Buffer.from("world").toString("base64")
    });
    expect(Buffer.from(bytes).toString()).toBe("world");
  });

  it("refToBytes passes Uint8Array through", async () => {
    const src = new Uint8Array([1, 2, 3]);
    expect(await refToBytes({ data: src })).toBe(src);
  });

  it("refToBase64 round-trips bytes", async () => {
    const b64 = await refToBase64({ data: new Uint8Array([1, 2, 3]) });
    expect(Buffer.from(b64, "base64")).toEqual(Buffer.from([1, 2, 3]));
  });

  it("refToBytes falls through to uri when data is a zero-length buffer", async () => {
    const resolved = new Uint8Array([7, 8]);
    const resolveAssetBytes = vi.fn(async () => ({ bytes: resolved }));
    const bytes = await refToBytes(
      { data: new Uint8Array(0), uri: "asset://abc" },
      { resolveAssetBytes }
    );
    expect(bytes).toBe(resolved);
    expect(resolveAssetBytes).toHaveBeenCalledWith("asset://abc", {
      requireOwnedAsset: true
    });
  });

  it("refToBytes throws on empty ref", async () => {
    await expect(refToBytes({})).rejects.toThrow(/empty/);
  });

  it("refToBytes resolves an asset:// uri via context with requireOwnedAsset, not fetch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const ctx = {
      resolveAssetBytes: vi
        .fn()
        .mockResolvedValue({ bytes: Uint8Array.from([137, 80, 78, 71]) })
    };
    const bytes = await refToBytes({ type: "image", uri: "asset://asset-123" }, ctx);
    expect(Array.from(bytes)).toEqual([137, 80, 78, 71]);
    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith("asset://asset-123", {
      requireOwnedAsset: true
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refToBytes resolves package:// uris with requireOwnedAsset", async () => {
    const ctx = {
      resolveAssetBytes: vi
        .fn()
        .mockResolvedValue({ bytes: Uint8Array.from([1, 2, 3]) })
    };
    const bytes = await refToBytes(
      { type: "audio", uri: "package://nodetool-base/audio/sample.wav" },
      ctx
    );
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith(
      "package://nodetool-base/audio/sample.wav",
      { requireOwnedAsset: true }
    );
  });

  it("refToBytes resolves an asset_id-only ref via context with requireOwnedAsset", async () => {
    const ctx = {
      resolveAssetBytes: vi
        .fn()
        .mockResolvedValue({ bytes: Uint8Array.from([9, 8, 7]) })
    };
    const bytes = await refToBytes(
      { type: "image", uri: "", data: new Uint8Array(0), asset_id: "asset-456" },
      ctx
    );
    expect(Array.from(bytes)).toEqual([9, 8, 7]);
    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith("asset://asset-456", {
      requireOwnedAsset: true
    });
  });

  it("refToBytes rejects raw storage URIs without calling resolveAssetBytes or fetch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const resolveAssetBytes = vi
      .fn()
      .mockResolvedValue({ bytes: Uint8Array.from([1, 2, 3]) });

    for (const uri of [
      "s3://other-tenant/secret.png",
      "file:///etc/passwd",
      "supabase://bucket/private.png",
      "memory://other-user/secret.wav",
      "/etc/passwd",
      "asset://",
      "package://",
      "package://only-pkg/"
    ]) {
      await expect(refToBytes({ uri }, { resolveAssetBytes })).rejects.toThrow(
        /Unsupported media URI/
      );
    }
    await expect(
      refToBytes({ asset_id: "s3://bucket/secret" }, { resolveAssetBytes })
    ).rejects.toThrow(/Unsupported media asset_id/);

    expect(resolveAssetBytes).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refToBytes blocks cross-tenant asset reads against a real ProcessingContext", async () => {
    const secretBytes = Uint8Array.from([42, 43, 44]);
    const fakeAdapter = {
      uriForKey: (key: string) => `memory://${key}`,
      store: vi.fn(async (key: string) => `memory://${key}`),
      delete: vi.fn(async () => {}),
      retrieve: vi.fn(async (uri: string) =>
        uri === "memory://other-tenant/secret-id.png" ||
        uri === "memory://secret-id.png" ||
        uri === "memory://secret-id"
          ? secretBytes
          : null
      ),
      list: vi.fn(async () => ({
        entries: [{ key: "secret-id.png", uri: "memory://secret-id.png" }]
      }))
    };
    const context = new ProcessingContext({
      jobId: "job-idor",
      userId: "attacker",
      storage: fakeAdapter as unknown as ProcessingContext["storage"],
      modelInterfaces: {
        getAssetInfo: vi.fn(async () => null)
      } as unknown as NonNullable<
        ConstructorParameters<typeof ProcessingContext>[0]
      >["modelInterfaces"]
    });

    await expect(
      refToBytes({ type: "image", uri: "asset://secret-id" }, context)
    ).rejects.toThrow(/Failed to resolve media/);
    await expect(
      refToBytes({ type: "image", asset_id: "secret-id" }, context)
    ).rejects.toThrow(/Failed to resolve media/);
    await expect(
      refToBytes(
        { type: "image", uri: "memory://other-tenant/secret-id.png" },
        context
      )
    ).rejects.toThrow(/Unsupported media URI/);
  });

  it("refToBytes cancels the response body on HTTP errors", async () => {
    const cancel = vi.fn(async () => {});
    const fakeResponse = {
      ok: false,
      status: 500,
      headers: new Headers(),
      body: { cancel }
    } as unknown as Response;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(fakeResponse);

    await expect(
      refToBytes({ uri: "https://example.com/broken.png" })
    ).rejects.toThrow(/500/);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("refToBytes rejects oversized Content-Length and cancels the response body", async () => {
    const cancel = vi.fn(async () => {});
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": String(100 * 1024 * 1024 + 1) }),
      body: { cancel }
    } as unknown as Response;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(fakeResponse);

    await expect(
      refToBytes({ uri: "https://example.com/huge.png" })
    ).rejects.toThrow(/exceeds .* limit/);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("refToBytes rejects oversized streamed responses and cancels the stream", async () => {
    const oneMb = new Uint8Array(1024 * 1024);
    let emitted = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted >= 105) {
          controller.close();
          return;
        }
        emitted += 1;
        controller.enqueue(oneMb);
      },
      cancel() {
        cancelled = true;
      }
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(stream, { status: 200 })
    );

    await expect(
      refToBytes({ uri: "https://example.com/stream.bin" })
    ).rejects.toThrow(/exceeds .* limit/);
    expect(cancelled).toBe(true);
    expect(emitted).toBeLessThan(105);
  });

  it("refToBase64 resolves an asset:// uri via context", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const ctx = {
      resolveAssetBytes: vi
        .fn()
        .mockResolvedValue({ bytes: Uint8Array.from([137, 80, 78, 71]) })
    };
    const b64 = await refToBase64({ type: "image", uri: "asset://asset-123" }, ctx);
    expect(Buffer.from(b64, "base64")).toEqual(Buffer.from([137, 80, 78, 71]));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("output ref builders", () => {
  it("imageRefFromBytes emits raw base64 with content_type (no data: prefix)", () => {
    const ref = imageRefFromBytes(new Uint8Array([1, 2, 3]), "image/jpeg");
    expect(ref.type).toBe("image");
    expect(ref.content_type).toBe("image/jpeg");
    expect(String(ref.data)).not.toMatch(/^data:/);
    expect(ref.data).toBe(Buffer.from([1, 2, 3]).toString("base64"));
  });

  it("videoRefFromBytes emits raw base64 with content_type and format", () => {
    const ref = videoRefFromBytes(new Uint8Array([1]), "video/webm");
    expect(ref.type).toBe("video");
    expect(ref.content_type).toBe("video/webm");
    expect(ref.format).toBe("webm");
    expect(String(ref.data)).not.toMatch(/^data:/);
    expect(ref.data).toBe(Buffer.from([1]).toString("base64"));
  });

  it("imageRefFromBase64 strips an existing data prefix and stores raw base64", () => {
    const ref = imageRefFromBase64("data:image/png;base64,QUJD");
    expect(ref.data).toBe("QUJD");
    expect(ref.content_type).toBe("image/png");
  });

  it("normalizes uppercase and parameterized Content-Type headers", () => {
    expect(
      normalizeMediaMimeType("  IMAGE/JPEG ; charset=utf-8 ", "image/png", "image/")
    ).toBe("image/jpeg");
    expect(
      normalizeMediaMimeType("video/", "video/mp4", "video/")
    ).toBe("video/mp4");

    const img = imageRefFromBytes(new Uint8Array([1, 2]), "IMAGE/WEBP; charset=binary");
    expect(img.content_type).toBe("image/webp");

    const vid = videoRefFromBytes(
      new Uint8Array([1, 2]),
      'VIDEO/WEBM; codecs="vp9"'
    );
    expect(vid.content_type).toBe("video/webm");
    expect(vid.format).toBe("webm");

    const mask = imageRefFromBase64("QUJD", "Image/PNG; charset=utf-8");
    expect(mask.content_type).toBe("image/png");
  });
});

describe("cleanParams", () => {
  it("drops null/undefined/empty values", () => {
    expect(
      cleanParams({ a: 1, b: null, c: undefined, d: "", e: 0, f: false })
    ).toEqual({ a: 1, e: 0, f: false });
  });
});

function scripted(reply: ScriptedEndpointReply): { provider: ScriptedProvider; context: ProcessingContext } {
  const provider = new ScriptedProvider([], {
    providerId: "huggingface",
    endpoints: { "*": reply }
  });
  const context = new ProcessingContext({ jobId: "job-1" });
  context.setProviderResolver(async () => provider);
  return { provider, context };
}

describe("provider call helpers", () => {
  it("hfPipelineJson calls the task route and returns the JSON output", async () => {
    const { provider, context } = scripted({
      output: [{ label: "POSITIVE", score: 0.9 }]
    });

    const out = await hfPipelineJson({
      context,
      nodeId: "node-1",
      task: "text-classification",
      model: "some/model",
      body: { inputs: "hi" }
    });

    expect(out).toEqual([{ label: "POSITIVE", score: 0.9 }]);
    expect(provider.endpointCalls[0]).toMatchObject({
      model: "some/model",
      route: "text-classification",
      input: { inputs: "hi" }
    });
    const prediction = context
      .getMessages()
      .filter((message) => message.type === "prediction")
      .at(-1);
    expect(prediction).toMatchObject({
      status: "completed",
      provider: "huggingface",
      capability: "generate_message",
      model: "some/model",
      node_id: "node-1"
    });
  });

  it("hfPipelineJson surfaces provider errors", async () => {
    const { context } = scripted(
      new Error('Hugging Face inference failed for "bad/model" (404): model not found')
    );
    await expect(
      hfPipelineJson({
        context,
        task: "text-classification",
        model: "bad/model",
        body: { inputs: "hi" }
      })
    ).rejects.toThrow(/bad\/model.*404/);
  });

  it("the helpers need a processing context", async () => {
    await expect(
      hfPipelineJson({
        context: undefined,
        task: "fill-mask",
        model: "m",
        body: { inputs: "hi" }
      })
    ).rejects.toThrow(/processing context/);
  });

  it("hfPipelineBinary returns the provider's bytes and mime type", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const { context } = scripted({ output: { data: bytes, mimeType: "image/png" } });
    const result = await hfPipelineBinary({
      context,
      task: "text-to-image",
      model: "img/model",
      body: { inputs: "a cat" }
    });
    expect(result.mimeType).toBe("image/png");
    expect(Array.from(result.bytes)).toEqual([137, 80, 78, 71]);
  });

  it("hfPipelineBinary rejects an output without bytes", async () => {
    const { context } = scripted({ output: { image: "base64" } });
    await expect(
      hfPipelineBinary({
        context,
        task: "text-to-image",
        model: "img/model",
        body: { inputs: "a cat" }
      })
    ).rejects.toThrow(/no media for "img\/model"/);
  });

  it("hfChatCompletion calls the chat-completion route with the body's model", async () => {
    const { provider, context } = scripted({
      output: {
        choices: [{ message: { content: "Hello there" } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 }
      }
    });
    const result = await hfChatCompletion({
      context,
      body: { model: "m", messages: [{ role: "user", content: "hi" }] }
    });
    expect(result.content).toBe("Hello there");
    expect(result.usage?.prompt_tokens).toBe(3);
    expect(provider.endpointCalls[0]).toMatchObject({
      model: "m",
      route: "chat-completion",
      input: { model: "m", messages: [{ role: "user", content: "hi" }] }
    });
  });

  it("rejects path traversal, query/fragment injection, and invalid model ids", async () => {
    const { provider, context } = scripted({ output: [] });
    const badModels = [
      "",
      "   ",
      "../v1/chat/completions",
      "org/../other",
      "org/..",
      "..",
      ".",
      "org/repo/extra",
      "/org/repo",
      "org/repo/",
      "org/repo?token=leak",
      "org/repo#frag",
      "org/repo%2f..%2f..",
      "org\\..\\repo",
      "org/repo\r\nX-Injected: 1",
      "org/repo:fastest"
    ];

    for (const model of badModels) {
      await expect(
        hfPipelineJson({
          context,
          task: "text-classification",
          model,
          body: { inputs: "hi" }
        })
      ).rejects.toThrow(/model id/i);
    }
    expect(provider.endpointCalls).toHaveLength(0);
  });

  it("allows :provider suffix on chat-completion but rejects malformed suffixes", async () => {
    const { provider, context } = scripted({
      output: { choices: [{ message: { content: "ok" } }] }
    });

    expect(validateHfModelId("meta-llama/Llama-3.1-8B-Instruct:fastest", true)).toBe(
      "meta-llama/Llama-3.1-8B-Instruct:fastest"
    );
    const result = await hfChatCompletion({
      context,
      body: {
        model: "meta-llama/Llama-3.1-8B-Instruct:fastest",
        messages: [{ role: "user", content: "hi" }]
      }
    });
    expect(result.content).toBe("ok");
    expect(provider.endpointCalls).toHaveLength(1);

    for (const bad of [
      "meta-llama/Llama-3.1-8B-Instruct:",
      "meta-llama/Llama-3.1-8B-Instruct:a/b",
      "meta-llama/Llama-3.1-8B-Instruct:a?b=1"
    ]) {
      await expect(
        hfChatCompletion({
          context,
          body: { model: bad, messages: [{ role: "user", content: "hi" }] }
        })
      ).rejects.toThrow(/model id/i);
    }
  });

  it("hfPipelineBinary normalizes parameterized and uppercase mime types", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const { context } = scripted({
      output: { data: bytes, mimeType: "IMAGE/JPEG; charset=utf-8" }
    });
    const result = await hfPipelineBinary({
      context,
      task: "text-to-image",
      model: "img/model",
      body: { inputs: "a cat" }
    });
    expect(result.mimeType).toBe("image/jpeg");
  });
});
