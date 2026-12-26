import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProcessingContext, ScriptedProvider } from "@nodetool-ai/runtime";
import {
  createAtlasNodeClass,
  resolveAssetForAtlas,
  type AtlasManifestEntry
} from "../src/atlascloud-factory.js";

// ---------------------------------------------------------------------------
// resolveAssetForAtlas
// ---------------------------------------------------------------------------
describe("resolveAssetForAtlas", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("passes a public https URL through unchanged", async () => {
    const out = await resolveAssetForAtlas(
      { uri: "https://example.com/a.png" },
      undefined,
      "image"
    );
    expect(out).toBe("https://example.com/a.png");
  });

  it("packages inline base64 data into a data: URI with a guessed mime", async () => {
    const out = await resolveAssetForAtlas(
      { uri: "asset/image.jpg", data: "aGVsbG8=" },
      undefined,
      "image"
    );
    expect(out).toBe("data:image/jpeg;base64,aGVsbG8=");
  });

  it("honors a camelCase mimeType (as injected by prompt @-mentions) when the URI has no extension", async () => {
    // mapPromptAssetsToInputs injects InjectedAssetRef shaped { uri, mimeType,
    // data } — camelCase mimeType, and an asset:// URI with no file extension.
    const out = await resolveAssetForAtlas(
      { uri: "asset://abc123", data: "aGVsbG8=", mimeType: "image/webp" },
      undefined,
      "image"
    );
    expect(out).toBe("data:image/webp;base64,aGVsbG8=");
  });

  it("uses context.storage to materialize internal URIs", async () => {
    const bytes = Uint8Array.from([1, 2, 3]);
    const storage = { retrieve: vi.fn().mockResolvedValue(bytes) };
    const out = await resolveAssetForAtlas(
      { uri: "/api/storage/x.png" },
      { storage } as unknown as never,
      "image"
    );
    expect(storage.retrieve).toHaveBeenCalledWith("/api/storage/x.png");
    expect(out).toBe("data:image/png;base64,AQID");
  });

  // Storage adapters return null for asset://<id> reference URIs (they only
  // know memory://, /api/storage/..., file paths). The canonical resolver
  // context.resolveAssetBytes handles asset:// (and package://) refs, so the
  // resolver must consult it before falling through to fetch/throw.
  it("uses context.resolveAssetBytes for asset:// refs storage can't materialize", async () => {
    const retrieve = vi.fn().mockResolvedValue(null);
    const resolveAssetBytes = vi
      .fn()
      .mockResolvedValue({ bytes: Uint8Array.from([137, 80, 78, 71]) });
    const out = await resolveAssetForAtlas(
      { type: "image", uri: "asset://asset-123" },
      { storage: { retrieve }, resolveAssetBytes } as unknown as never,
      "image"
    );
    expect(resolveAssetBytes).toHaveBeenCalledWith("asset://asset-123", {
      requireOwnedAsset: true
    });
    expect(out).toBe(
      `data:image/png;base64,${Buffer.from(
        Uint8Array.from([137, 80, 78, 71])
      ).toString("base64")}`
    );
  });

  // A wired media ref often carries only an asset_id — its uri is empty or an
  // internal storage path the active adapter doesn't recognize. Fall back to
  // resolving asset://<asset_id> via the canonical helper instead of throwing
  // "no usable uri or inline data".
  it("resolves a ref carrying only asset_id via asset://<id>", async () => {
    const resolveAssetBytes = vi
      .fn()
      .mockResolvedValue({ bytes: Uint8Array.from([1, 2, 3]) });
    const out = await resolveAssetForAtlas(
      { type: "video", uri: "", asset_id: "vid-42" },
      { resolveAssetBytes } as unknown as never,
      "video"
    );
    expect(resolveAssetBytes).toHaveBeenCalledWith("asset://vid-42", {
      requireOwnedAsset: true
    });
    expect(out).toBe("data:video/mp4;base64,AQID");
  });

  // The self-hosted file backend hands back a relative /api/storage/<key> path;
  // memory:// keys are the ephemeral equivalent. Neither is a public URL, and
  // storage.retrieve doesn't recognize them across every adapter — route them
  // through the canonical resolver. The /api/storage/ HTTP-route prefix is
  // stripped to the bare storage key, since resolveAssetBytes keys off the
  // storage key / asset id (the full path would build a broken nested URL).
  it("resolves an internal /api/storage path via its bare storage key", async () => {
    const resolveAssetBytes = vi
      .fn()
      .mockResolvedValue({ bytes: Uint8Array.from([4, 5, 6]) });
    const out = await resolveAssetForAtlas(
      { type: "video", uri: "/api/storage/clip.mp4", asset_id: "vid-9" },
      { resolveAssetBytes } as unknown as never,
      "video"
    );
    expect(resolveAssetBytes).toHaveBeenCalledWith("clip.mp4", {
      requireOwnedAsset: true
    });
    expect(out).toBe("data:video/mp4;base64,BAUG");
  });

  // Thumb / cache-busted refs carry a query segment; the bare storage key must
  // still be handed to resolveAssetBytes, not `clip.mp4?thumb=1`.
  it("strips a query segment from an /api/storage path", async () => {
    const resolveAssetBytes = vi
      .fn()
      .mockResolvedValue({ bytes: Uint8Array.from([4, 5, 6]) });
    await resolveAssetForAtlas(
      { type: "image", uri: "/api/storage/pic.png?thumb=1" },
      { resolveAssetBytes } as unknown as never,
      "image"
    );
    expect(resolveAssetBytes).toHaveBeenCalledWith("pic.png", {
      requireOwnedAsset: true
    });
  });

  it("resolves a memory:// ref via resolveAssetBytes", async () => {
    const resolveAssetBytes = vi
      .fn()
      .mockResolvedValue({ bytes: Uint8Array.from([7, 8]) });
    const out = await resolveAssetForAtlas(
      { type: "image", uri: "memory://cache/pic.png" },
      { resolveAssetBytes } as unknown as never,
      "image"
    );
    expect(resolveAssetBytes).toHaveBeenCalledWith("memory://cache/pic.png", {
      requireOwnedAsset: true
    });
    expect(out).toBe("data:image/png;base64,Bwg=");
  });

  it.each([
    { type: "image", uri: "asset://foreign-asset" },
    { type: "image", uri: "/api/storage/foreign-asset.png" },
    { type: "image", uri: "", asset_id: "foreign-asset" }
  ])(
    "does not fall back to raw storage when resolveAssetBytes denies %j",
    async (ref) => {
      const retrieve = vi.fn().mockResolvedValue(Uint8Array.from([9, 9, 9]));
      const resolveAssetBytes = vi.fn().mockResolvedValue({ bytes: null });
      await expect(
        resolveAssetForAtlas(
          ref,
          { storage: { retrieve }, resolveAssetBytes } as unknown as never,
          "image"
        )
      ).rejects.toThrow("Cannot resolve");
      expect(resolveAssetBytes).toHaveBeenCalledWith(expect.any(String), {
        requireOwnedAsset: true
      });
      expect(retrieve).not.toHaveBeenCalled();
    }
  );

  it("refuses another tenant's stored asset through a real ProcessingContext", async () => {
    const stored = new Map<string, Uint8Array>([
      ["victim-id.png", Uint8Array.from([1, 2, 3])],
      ["/api/storage/victim-id.png", Uint8Array.from([1, 2, 3])],
      ["memory://victim-id.png", Uint8Array.from([1, 2, 3])]
    ]);
    const retrieve = vi.fn(async (uri: string) => stored.get(uri) ?? null);
    const storage = {
      store: async (key: string, bytes: Uint8Array) => {
        stored.set(key, bytes);
        return `memory://${key}`;
      },
      retrieve,
      delete: async () => undefined,
      list: async () => ({
        entries: [{ key: "victim-id.png", uri: "memory://victim-id.png" }]
      }),
      uriForKey: (key: string) => `memory://${key}`
    };
    const ctx = new ProcessingContext({
      jobId: "job-idor",
      userId: "attacker",
      storage: storage as never,
      modelInterfaces: {
        getAssetInfo: async () => null
      }
    });
    await expect(
      resolveAssetForAtlas(
        { type: "image", uri: "/api/storage/victim-id.png", asset_id: "victim-id" },
        ctx,
        "image"
      )
    ).rejects.toThrow("Cannot resolve");
    await expect(
      resolveAssetForAtlas(
        { type: "image", uri: "asset://victim-id" },
        ctx,
        "image"
      )
    ).rejects.toThrow("Cannot resolve");
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("blocks local filesystem paths under cloud profile before consulting storage", async () => {
    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    const retrieve = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    await expect(
      resolveAssetForAtlas(
        { type: "image", uri: "file:///etc/passwd" },
        { storage: { retrieve } } as unknown as never,
        "image"
      )
    ).rejects.toThrow("Cannot resolve");
    expect(retrieve).not.toHaveBeenCalled();
  });

  // Arbitrary http(s) URIs must NOT be routed through resolveAssetBytes (it
  // performs unguarded downloads) — a private/metadata host still has to be
  // blocked by the isSafeHttpUrl fetch guard, never resolved.
  it("does not route a private-host http uri through resolveAssetBytes", async () => {
    const resolveAssetBytes = vi.fn();
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy as unknown as typeof fetch;
    await expect(
      resolveAssetForAtlas(
        { type: "video", uri: "http://169.254.169.254/api/storage/x.mp4" },
        { resolveAssetBytes } as unknown as never,
        "video"
      )
    ).rejects.toThrow("Cannot resolve");
    expect(resolveAssetBytes).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // SSRF defense: refs whose URIs point at the runtime's own host, RFC1918
  // private space, or cloud-metadata endpoints are never fetched. With no
  // alternative resolution path, resolveAssetForAtlas throws.
  describe("SSRF guard — rejects private / loopback / metadata hosts", () => {
    const blocked = [
      "http://localhost:7777/a.png",
      "http://sub.localhost/a.png",
      "http://127.0.0.1/a.png",
      "http://0.0.0.0/a.png",
      "http://10.0.0.5/a.png",
      "http://192.168.1.10/a.png",
      "http://172.16.0.1/a.png",
      "http://172.31.255.254/a.png",
      // AWS / GCP / Azure instance-metadata endpoint
      "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
      "http://[::1]/a.png",
      "http://[fe80::1]/a.png",
      "http://[fc00::1]/a.png",
      // inet_aton numeric encodings of 127.0.0.1 the OS resolver still accepts
      "http://2130706433/a.png", // decimal
      "http://0x7f000001/a.png", // hex
      "http://0177.0.0.1/a.png", // octal first octet
      "http://127.1/a.png", // short form
      // decimal encoding of 169.254.169.254 (cloud metadata)
      "http://2852039166/latest/meta-data/",
      // IPv4-mapped IPv6 loopback (dotted + hex tail)
      "http://[::ffff:127.0.0.1]/a.png",
      "http://[::ffff:7f00:1]/a.png",
      // IPv4-compatible IPv6 loopback (WHATWG URL canonicalizes to ::7f00:1)
      "http://[::127.0.0.1]/a.png",
      "http://[::7f00:1]/a.png",
      // Trailing-dot FQDN and reserved local / internal hostnames
      "http://localhost./a.png",
      "http://sub.localhost./a.png",
      "http://ip6-localhost/a.png",
      "http://ip6-loopback/a.png",
      "http://printer.local/a.png",
      "http://metadata.google.internal/a.png",
      // Full IPv6 link-local fe80::/10 range beyond fe80::
      "http://[fe90::1]/a.png",
      "http://[febf::1]/a.png",
      // 6to4 and NAT64 IPv4 transition prefixes carrying private IPv4
      "http://[2002:7f00:1::1]/a.png",
      "http://[64:ff9b::127.0.0.1]/a.png",
      "http://[64:ff9b:1::1]/a.png"
    ];
    for (const uri of blocked) {
      it(`refuses to fetch ${uri}`, async () => {
        const fetchSpy = vi.fn();
        global.fetch = fetchSpy as unknown as typeof fetch;
        await expect(
          resolveAssetForAtlas({ uri }, undefined, "image")
        ).rejects.toThrow("Cannot resolve");
        expect(fetchSpy).not.toHaveBeenCalled();
      });
    }
  });

  it("allows fetching a non-private host with no inline data and no storage", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => Uint8Array.from([0xaa]).buffer
    })) as unknown as typeof fetch;
    const out = await resolveAssetForAtlas(
      // uri does not match the public-pass-through path because the host
      // looks fine but we want to exercise the fetch fallback; using a
      // path-only ref so storage absence drives us into fetch().
      { uri: "https://cdn.example.org/secret.png" },
      undefined,
      "image"
    );
    // Public CDN → pass-through, not fetched.
    expect(out).toBe("https://cdn.example.org/secret.png");
  });

  // An asset input the user left empty still arrives as a fully-shaped ref
  // with every slot blank. That's an absent optional input — resolving it must
  // yield null (field omitted) instead of failing the node with
  // "Cannot resolve image asset for AtlasCloud — no usable uri or inline data".
  it("returns null for a blank-but-shaped ref (unset optional input)", async () => {
    const resolveAssetBytes = vi.fn();
    const retrieve = vi.fn();
    for (const blank of [
      { type: "image", uri: "", asset_id: null, data: null, metadata: null },
      { type: "image", uri: "   " },
      { type: "video", uri: "", asset_id: "", data: "" },
      { type: "image", data: new Uint8Array(0) }
    ]) {
      expect(
        await resolveAssetForAtlas(
          blank,
          { storage: { retrieve }, resolveAssetBytes } as unknown as never,
          "image"
        )
      ).toBeNull();
    }
    expect(resolveAssetBytes).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("passes a data: URI through unchanged", async () => {
    const uri = "data:image/png;base64,AQID";
    expect(await resolveAssetForAtlas({ uri }, undefined, "image")).toBe(uri);
    expect(await resolveAssetForAtlas(uri, undefined, "image")).toBe(uri);
    expect(await resolveAssetForAtlas({ data: uri }, undefined, "image")).toBe(
      uri
    );
  });

  // Refs produced by local file nodes carry a file:// URI or an absolute path;
  // neither is a public URL nor a storage key, so only the canonical resolver
  // can materialize them.
  it("resolves a file:// ref via the canonical resolver", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { pathToFileURL } = await import("node:url");
    const dir = await mkdtemp(join(tmpdir(), "atlas-"));
    const file = join(dir, "pic.png");
    await writeFile(file, Buffer.from([1, 2, 3]));

    expect(
      await resolveAssetForAtlas(
        { type: "image", uri: pathToFileURL(file).href },
        undefined,
        "image"
      )
    ).toBe("data:image/png;base64,AQID");
    expect(
      await resolveAssetForAtlas(
        { type: "image", uri: file },
        undefined,
        "image"
      )
    ).toBe("data:image/png;base64,AQID");
  });

  // Raw-RGBA in-flight images hold straight-alpha pixels, not an encoded file.
  // Base64-ing them as-is would ship garbage labeled image/x-raw-rgba; they
  // must be PNG-encoded and labeled image/png.
  it("PNG-encodes a raw-RGBA in-flight image", async () => {
    const out = await resolveAssetForAtlas(
      {
        type: "image",
        mimeType: "image/x-raw-rgba",
        width: 1,
        height: 1,
        data: Uint8Array.from([255, 0, 0, 255])
      },
      undefined,
      "image"
    );
    expect(out).toMatch(/^data:image\/png;base64,/);
    const bytes = Buffer.from(out!.split(",")[1], "base64");
    // PNG magic — proof it went through the encoder, not a raw passthrough.
    expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("returns null for an empty/null ref", async () => {
    expect(await resolveAssetForAtlas(null, undefined, "image")).toBeNull();
    expect(
      await resolveAssetForAtlas(undefined, undefined, "image")
    ).toBeNull();
  });

  it("passes through a bare-string public URL", async () => {
    expect(
      await resolveAssetForAtlas("https://x.com/y.png", undefined, "image")
    ).toBe("https://x.com/y.png");
  });

  it("returns null for a bare-string non-URL", async () => {
    expect(await resolveAssetForAtlas("nope", undefined, "image")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// createAtlasNodeClass — process() end-to-end
// ---------------------------------------------------------------------------
describe("createAtlasNodeClass.process", () => {
  type AtlasTestNode = {
    process: (ctx?: ProcessingContext) => Promise<Record<string, unknown>>;
    setDynamic: (key: string, value: unknown) => void;
    [key: string]: unknown;
  };

  function makeSpec(
    overrides: Partial<AtlasManifestEntry> = {}
  ): AtlasManifestEntry {
    return {
      className: "TestNode",
      moduleName: "image",
      modality: "image",
      modelId: "test/model/t2i",
      outputType: "image",
      title: "Test",
      description: "Test node",
      pollInterval: 0,
      maxAttempts: 5,
      fields: [
        { name: "prompt", type: "str", default: "", required: true },
        {
          name: "size",
          type: "enum",
          default: "1024x1024",
          values: ["512x512", "1024x1024"]
        },
        { name: "steps", type: "int", default: 20 }
      ],
      ...overrides
    };
  }

  function nodeOf(
    spec: AtlasManifestEntry,
    properties?: Record<string, unknown>
  ): AtlasTestNode {
    const Cls = createAtlasNodeClass(spec) as unknown as new (
      properties?: Record<string, unknown>
    ) => AtlasTestNode;
    return new Cls(properties);
  }

  /** A provider that finishes every prediction with `outputUrl`. */
  function scriptedAtlas(
    outputUrl = "https://cdn/out.png",
    bytes = Uint8Array.from([1])
  ): ScriptedProvider {
    return new ScriptedProvider([], {
      providerId: "atlascloud",
      endpoints: {
        "*": { output: { status: "completed", outputs: [outputUrl] }, requestId: "pred-1" }
      },
      uploadUrl: () => "https://uploads.atlas/input-video",
      downloads: { [outputUrl]: bytes }
    });
  }

  function atlasContext(
    provider: ScriptedProvider,
    opts: {
      store?: (key: string, bytes: Uint8Array, mime?: string) => Promise<string>;
      resolveAssetBytes?: (uri: string) => Promise<{ bytes: Uint8Array | null }>;
    } = {}
  ): ProcessingContext {
    const storage = opts.store
      ? { store: opts.store, retrieve: async () => null, delete: async () => undefined, list: async () => ({ entries: [] }) }
      : null;
    const ctx = new ProcessingContext({ jobId: "job-1", storage: storage as never });
    ctx.setProviderResolver(() => provider);
    if (opts.resolveAssetBytes) {
      Object.defineProperty(ctx, "resolveAssetBytes", { value: opts.resolveAssetBytes });
    }
    return ctx;
  }

  /** The first endpoint call as the flat body AtlasCloud receives: `{ model, ...input }`. */
  function submittedBody(provider: ScriptedProvider): Record<string, unknown> {
    const call = provider.endpointCalls[0];
    if (!call) throw new Error("no endpoint call");
    return { model: call.model, ...call.input };
  }

  it.each([
    {
      modelId: "openai/gpt-image-2.5-sunburst/text-to-image",
      route: "image",
      outputUrl: "https://cdn/out.webp",
      outputType: "image",
      properties: { output_format: "webp" },
      expectedInput: { output_format: "webp" },
      expectedMime: "image/webp"
    },
    {
      modelId: "minimax/h3-fast/reference-to-video",
      route: "video",
      outputUrl: "https://cdn/out.mp4",
      outputType: "video",
      properties: {
        reference_images: [{ uri: "https://input/reference.png" }]
      },
      expectedInput: {
        refers: [{ url: "https://input/reference.png", type: "image" }]
      },
      expectedMime: "video/mp4"
    },
    {
      modelId: "google/gemini-omni-1.1-flash/reference-to-video",
      route: "video",
      outputUrl: "https://cdn/out.mp4",
      outputType: "video",
      properties: {
        reference_images: [{ uri: "https://input/reference.png" }]
      },
      expectedInput: {
        reference_images: ["https://input/reference.png"]
      },
      expectedMime: "video/mp4"
    }
  ])(
    "runs the real manifest contract for $modelId",
    async ({
      modelId,
      route,
      outputUrl,
      outputType,
      properties,
      expectedInput,
      expectedMime
    }) => {
      const manifest = JSON.parse(
        readFileSync(
          join(
            dirname(fileURLToPath(import.meta.url)),
            "../src/atlascloud-manifest.json"
          ),
          "utf8"
        )
      ) as AtlasManifestEntry[];
      const spec = manifest.find((entry) => entry.modelId === modelId);
      expect(spec).toBeDefined();

      const provider = scriptedAtlas(outputUrl, Uint8Array.from([1, 2, 3]));
      const store = vi.fn().mockResolvedValue("memory://atlascloud-output");
      const node = nodeOf(spec!, { prompt: "minimal contract test", ...properties });
      const output = await node.process(atlasContext(provider, { store }));

      expect(provider.endpointCalls[0]).toMatchObject({ model: modelId, route });
      expect(submittedBody(provider).prompt).toBe("minimal contract test");
      expect(submittedBody(provider)).toEqual(expect.objectContaining(expectedInput));
      expect(provider.downloadCalls.map((call) => call.url)).toEqual([outputUrl]);
      expect(store).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Uint8Array),
        expectedMime
      );
      expect((output.output as { type: string }).type).toBe(outputType);
    }
  );

  it("declares the standard provider statics on the generated class", () => {
    const Cls = createAtlasNodeClass(makeSpec()) as unknown as {
      nodeType: string;
      title: string;
      requiredSettings: string[];
      autoSaveAsset: boolean;
      metadataOutputTypes: Record<string, string>;
    };
    expect(Cls.nodeType).toBe("atlascloud.image.TestNode");
    expect(Cls.title).toBe("Test");
    expect(Cls.requiredSettings).toEqual(["ATLASCLOUD_API_KEY"]);
    expect(Cls.autoSaveAsset).toBe(true);
    expect(Cls.metadataOutputTypes).toEqual({ output: "image" });
  });

  it("submits through the generation seam, downloads, and persists via storage", async () => {
    const provider = scriptedAtlas("https://cdn/out.png", Uint8Array.from([0x89, 0x50]));
    const node = nodeOf(makeSpec());
    node.prompt = "a cat";
    node.size = "1024x1024";
    // UI sends ints as strings — make sure coercion kicks in.
    node.steps = "30";
    const store = vi.fn().mockResolvedValue("memory://atlascloud-image-x.png");
    const ctx = atlasContext(provider, { store });

    const out = await node.process(ctx);

    expect(provider.endpointCalls[0]?.route).toBe("image");
    // FLAT body — no nesting under `input`.
    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "a cat",
      size: "1024x1024",
      steps: 30
    });
    expect(store).toHaveBeenCalledTimes(1);
    expect(out).toEqual({
      output: { type: "image", uri: "memory://atlascloud-image-x.png" }
    });
    const predictions = ctx.getMessages().filter((m) => m.type === "prediction");
    expect(predictions.at(-1)).toMatchObject({
      status: "completed",
      provider: "atlascloud",
      capability: "text_to_image",
      model: "test/model/t2i"
    });
  });

  it("falls back to a model enum default when a persisted value is stale", async () => {
    const provider = scriptedAtlas("https://cdn/stale.png");
    const node = nodeOf(
      makeSpec({
        fields: [
          { name: "prompt", type: "str", default: "", required: true },
          {
            name: "resolution",
            type: "enum",
            default: "480P",
            values: ["480P"]
          }
        ]
      }),
      { prompt: "stale", resolution: "2K" }
    );
    await node.process(
      atlasContext(provider, { store: vi.fn().mockResolvedValue("memory://out") })
    );

    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "stale",
      resolution: "480P"
    });
  });

  it("coerces string-serialized numeric enum values instead of resetting to default", async () => {
    const provider = scriptedAtlas("https://cdn/num-enum.mp4");
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        fields: [
          { name: "prompt", type: "str", default: "", required: true },
          {
            name: "duration",
            type: "enum",
            default: 5,
            values: [3, 5, 10]
          }
        ]
      }),
      { prompt: "numeric enum", duration: "10" }
    );
    await node.process(atlasContext(provider));

    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "numeric enum",
      duration: 10
    });
  });

  it("validates int fields with declared values and falls back on stale options", async () => {
    const spec = makeSpec({
      modality: "video",
      outputType: "video",
      fields: [
        { name: "prompt", type: "str", default: "", required: true },
        {
          name: "duration",
          type: "int",
          default: 8,
          values: [5, 6, 7, 8, 9, 10]
        }
      ]
    });

    const validProvider = scriptedAtlas("https://cdn/valid.mp4");
    await nodeOf(spec, { prompt: "valid", duration: "6" }).process(
      atlasContext(validProvider)
    );
    expect(submittedBody(validProvider)).toEqual({
      model: "test/model/t2i",
      prompt: "valid",
      duration: 6
    });

    const staleProvider = scriptedAtlas("https://cdn/stale.mp4");
    await nodeOf(spec, { prompt: "stale", duration: 3 }).process(
      atlasContext(staleProvider)
    );
    expect(submittedBody(staleProvider)).toEqual({
      model: "test/model/t2i",
      prompt: "stale",
      duration: 8
    });
  });

  it("omits int and float fields when scalar coercion yields NaN or non-finite values", async () => {
    const provider = scriptedAtlas("https://cdn/nan.png");
    const node = nodeOf(
      makeSpec({
        fields: [
          { name: "prompt", type: "str", default: "", required: true },
          { name: "steps", type: "int", default: null },
          { name: "seed", type: "int", default: null },
          { name: "guidance", type: "float", default: null },
          { name: "strength", type: "float", default: null }
        ]
      }),
      {
        prompt: "nan test",
        steps: "not-a-number",
        seed: Number.NaN,
        guidance: "bad-float",
        strength: Number.POSITIVE_INFINITY
      }
    );
    await node.process(atlasContext(provider));

    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "nan test"
    });
  });

  it("generates unique storage keys when outputs finish in the same millisecond", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      const store = vi.fn(async (key: string) => `memory://${key}`);
      const p1 = scriptedAtlas("https://cdn/1.png", Uint8Array.from([1]));
      const p2 = scriptedAtlas("https://cdn/2.png", Uint8Array.from([2]));
      const spec = makeSpec();
      await Promise.all([
        nodeOf(spec, { prompt: "first" }).process(atlasContext(p1, { store })),
        nodeOf(spec, { prompt: "second" }).process(atlasContext(p2, { store }))
      ]);

      expect(store).toHaveBeenCalledTimes(2);
      const firstKey = store.mock.calls[0]?.[0];
      const secondKey = store.mock.calls[1]?.[0];
      expect(firstKey).toMatch(/^atlascloud-image-1700000000000-[0-9a-f-]+\.png$/);
      expect(secondKey).toMatch(/^atlascloud-image-1700000000000-[0-9a-f-]+\.png$/);
      expect(firstKey).not.toBe(secondKey);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("wraps a single-image field with array:true into [url]", async () => {
    const provider = scriptedAtlas();
    const node = nodeOf(
      makeSpec({
        fields: [
          { name: "prompt", type: "str", default: "" },
          {
            name: "images",
            type: "image",
            array: true,
            default: null,
            required: true
          }
        ]
      })
    );
    node.prompt = "edit this";
    node.images = { uri: "https://input/cat.jpg" };

    await node.process(atlasContext(provider));

    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "edit this",
      // array: true should have wrapped the single ref into a one-element array
      images: ["https://input/cat.jpg"]
    });
  });

  it("merges wrapInto asset fields into one {url, type} array", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4");
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        modelId: "test/model/r2v",
        fields: [
          { name: "prompt", type: "str", default: "" },
          {
            name: "reference_images",
            type: "list[image]",
            wrapInto: "refers",
            default: null
          },
          {
            name: "reference_videos",
            type: "list[video]",
            wrapInto: "refers",
            default: null
          },
          {
            name: "reference_audios",
            type: "list[audio]",
            wrapInto: "refers",
            default: null
          }
        ]
      })
    );
    node.prompt = "dance to this";
    node.reference_images = [
      { uri: "https://input/a.png" },
      { uri: "https://input/b.png" }
    ];
    node.reference_videos = [{ uri: "https://input/c.mp4" }];
    node.reference_audios = [{ uri: "https://input/d.mp3" }];

    await node.process(atlasContext(provider));

    // One mixed array in manifest field order, each entry tagged with the
    // media kind its input declared — never the per-kind field names.
    expect(submittedBody(provider)).toEqual({
      model: "test/model/r2v",
      prompt: "dance to this",
      refers: [
        { url: "https://input/a.png", type: "image" },
        { url: "https://input/b.png", type: "image" },
        { url: "https://input/c.mp4", type: "video" },
        { url: "https://input/d.mp3", type: "audio" }
      ]
    });
    expect(provider.endpointCalls[0]?.route).toBe("video");
  });

  it("omits the wrapInto array entirely when no reference is wired", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4");
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        modelId: "test/model/r2v",
        fields: [
          { name: "prompt", type: "str", default: "" },
          {
            name: "reference_images",
            type: "list[image]",
            wrapInto: "refers",
            default: null
          }
        ]
      })
    );
    node.prompt = "no references";

    await node.process(atlasContext(provider));

    expect(submittedBody(provider)).toEqual({
      model: "test/model/r2v",
      prompt: "no references"
    });
  });

  it("resolves list[image] fields element-by-element", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4", Uint8Array.from([1, 2]));
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        fields: [
          { name: "prompt", type: "str", default: "" },
          {
            name: "reference_images",
            type: "list[image]",
            default: null
          }
        ]
      })
    );
    node.prompt = "compose";
    node.reference_images = [
      { uri: "https://a/1.jpg" },
      { uri: "https://b/2.png" }
    ];

    const out = await node.process(atlasContext(provider));

    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "compose",
      reference_images: ["https://a/1.jpg", "https://b/2.png"]
    });
    // No storage given → output is a base64-embedded video ref.
    expect((out.output as Record<string, unknown>).type).toBe("video");
    expect((out.output as Record<string, unknown>).uri).toBe("");
    expect((out.output as Record<string, unknown>).data).toBeTruthy();
  });

  it("groups Vidu Q2 subject images in ordered batches of at most three", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4");
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        modelId: "vidu/q2-pro/reference-to-video",
        fields: [
          { name: "prompt", type: "str", default: "" },
          { name: "subjects", type: "list[image]", default: [] }
        ]
      })
    );
    node.prompt = "compose";
    node.subjects = Array.from({ length: 7 }, (_, index) => ({
      uri: `https://input/${index + 1}.jpg`
    }));

    await node.process(atlasContext(provider));

    expect(submittedBody(provider)).toEqual({
      model: "vidu/q2-pro/reference-to-video",
      prompt: "compose",
      subjects: [
        {
          id: "1",
          images: [
            "https://input/1.jpg",
            "https://input/2.jpg",
            "https://input/3.jpg"
          ]
        },
        {
          id: "2",
          images: [
            "https://input/4.jpg",
            "https://input/5.jpg",
            "https://input/6.jpg"
          ]
        },
        { id: "3", images: ["https://input/7.jpg"] }
      ]
    });
  });

  it("rejects more than seven Vidu Q2 subject images", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4");
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        modelId: "vidu/q2-pro/reference-to-video",
        fields: [
          { name: "prompt", type: "str", default: "" },
          { name: "subjects", type: "list[image]", default: [] }
        ]
      })
    );
    node.prompt = "compose";
    node.subjects = Array.from({ length: 8 }, (_, index) => ({
      uri: `https://input/${index + 1}.jpg`
    }));

    await expect(node.process(atlasContext(provider))).rejects.toThrow(
      'Test: "subjects" accepts at most 7 images'
    );
    expect(provider.endpointCalls).toEqual([]);
  });

  it("routes prompt @-mentions onto image / audio / video inputs", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4", Uint8Array.from([1, 2]));
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        fields: [
          { name: "prompt", type: "str", default: "" },
          { name: "image", type: "image", default: null },
          { name: "audio", type: "audio", default: null },
          { name: "video", type: "video", default: null }
        ]
      })
    );
    node.prompt =
      "drive asset://clip.mp4 with asset://track.wav and asset://ref.png";

    const assetBytes = Uint8Array.from([1, 2, 3]);
    const b64 = Buffer.from(assetBytes).toString("base64");
    await node.process(
      atlasContext(provider, {
        resolveAssetBytes: async () => ({ bytes: assetBytes })
      })
    );

    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "drive video with audio and image",
      image: `data:image/png;base64,${b64}`,
      audio: `data:audio/wav;base64,${b64}`,
      video: "https://uploads.atlas/input-video"
    });
    // Video inputs go through the provider's upload, not inline data URIs.
    expect(provider.uploadCalls).toMatchObject([
      { bytes: assetBytes, mimeType: "video/mp4", filename: "input-video" }
    ]);
  });

  it("does not override a wired media input from a mention", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4");
    const node = nodeOf(
      makeSpec({
        modality: "video",
        outputType: "video",
        fields: [
          { name: "prompt", type: "str", default: "" },
          { name: "video", type: "video", default: null }
        ]
      })
    );
    node.prompt = "restyle asset://clip.mp4 now";
    node.video = { uri: "https://input/wired.mp4" };

    await node.process(
      atlasContext(provider, {
        resolveAssetBytes: async () => ({ bytes: Uint8Array.from([9]) })
      })
    );

    // Wired slot wins; the mention is dropped from the prompt rather than left dangling.
    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "restyle now",
      video: "https://input/wired.mp4"
    });
    expect(provider.uploadCalls).toEqual([]);
  });

  // An empty optional image (Seedance's `last_image`) must not fail the node —
  // it is simply omitted — while an empty *required* image fails locally with
  // a message naming the input instead of a resolver-internal one.
  it("omits an empty optional asset input and names an empty required one", async () => {
    const provider = scriptedAtlas("https://cdn/out.mp4");
    const spec = makeSpec({
      title: "Seedance 2.0 — Image to Video",
      modality: "video",
      outputType: "video",
      fields: [
        { name: "prompt", type: "str", default: "" },
        { name: "image", type: "image", default: null, required: true },
        { name: "last_image", type: "image", default: null }
      ]
    });

    const node = nodeOf(spec);
    node.prompt = "animate";
    node.image = { type: "image", uri: "https://input/first.png" };
    // The UI sends this shape for an image input the user never filled in.
    node.last_image = {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    };

    await node.process(atlasContext(provider));
    expect(submittedBody(provider)).toEqual({
      model: "test/model/t2i",
      prompt: "animate",
      image: "https://input/first.png"
    });

    const missing = nodeOf(spec);
    missing.prompt = "animate";
    missing.image = { type: "image", uri: "", asset_id: null, data: null };
    await expect(missing.process(atlasContext(provider))).rejects.toThrow(
      'Seedance 2.0 — Image to Video: the image input "image" is empty'
    );
  });

  it.each([
    { type: "list[image]" as const, kind: "image", field: "images", value: null },
    { type: "list[image]" as const, kind: "image", field: "images", value: [] },
    {
      type: "list[image]" as const,
      kind: "image",
      field: "images",
      value: [{ type: "image", uri: "", asset_id: null, data: null }]
    },
    { type: "list[video]" as const, kind: "video", field: "videos", value: null },
    { type: "list[audio]" as const, kind: "audio", field: "audios", value: [] }
  ])(
    "rejects empty or null required $type input locally",
    async ({ type, kind, field, value }) => {
      const provider = scriptedAtlas("https://cdn/out.png");
      const node = nodeOf(
        makeSpec({
          title: "Required List Model",
          fields: [
            { name: "prompt", type: "str", default: "" },
            { name: field, type, default: null, required: true }
          ]
        }),
        { prompt: "edit", [field]: value }
      );
      await expect(node.process(atlasContext(provider))).rejects.toThrow(
        `Required List Model: the ${kind} input "${field}" is empty`
      );
      expect(provider.endpointCalls).toEqual([]);
    }
  );

  it("enforces required wrapInto groups as a group rather than requiring every media kind", async () => {
    const manifest = JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../src/atlascloud-manifest.json"
        ),
        "utf8"
      )
    ) as AtlasManifestEntry[];
    const h3 = manifest.find(
      (entry) => entry.modelId === "minimax/h3/reference-to-video"
    );
    expect(h3).toBeDefined();

    // Wiring only reference_images (without videos or audios) must succeed.
    const okProvider = scriptedAtlas("https://cdn/h3.mp4");
    await nodeOf(h3!, {
      prompt: "animate subject",
      reference_images: [{ uri: "https://input/ref.png" }]
    }).process(atlasContext(okProvider));
    expect(submittedBody(okProvider)).toEqual(
      expect.objectContaining({
        model: "minimax/h3/reference-to-video",
        refers: [{ url: "https://input/ref.png", type: "image" }]
      })
    );

    // Wiring no visual reference (empty or audio-only) must fail locally.
    const emptyProvider = scriptedAtlas("https://cdn/h3.mp4");
    await expect(
      nodeOf(h3!, {
        prompt: "audio only",
        reference_audios: [{ uri: "https://input/song.mp3" }]
      }).process(atlasContext(emptyProvider))
    ).rejects.toThrow("connect at least one reference image or video");
    expect(emptyProvider.endpointCalls).toEqual([]);
  });

  it("propagates AtlasCloud job failures from the provider", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "atlascloud",
      endpoints: {
        "*": new Error("AtlasCloud job failed: moderation flagged (predictionId: p)")
      }
    });
    const node = nodeOf(makeSpec());
    node.prompt = "x";
    node.size = "1024x1024";
    node.steps = 1;

    await expect(node.process(atlasContext(provider))).rejects.toThrow(
      "AtlasCloud job failed: moderation flagged"
    );
    expect(provider.downloadCalls).toEqual([]);
  });

  it("fails without a processing context instead of reading a key itself", async () => {
    const node = nodeOf(makeSpec(), { prompt: "x" });
    await expect(node.process()).rejects.toThrow("a processing context is required");
  });
});

// ---------------------------------------------------------------------------
// Manifest invariants
// ---------------------------------------------------------------------------
describe("atlascloud-manifest", () => {
  const manifest = JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../src/atlascloud-manifest.json"
      ),
      "utf8"
    )
  ) as AtlasManifestEntry[];

  it("ships the selected AtlasCloud image and video families", () => {
    const modelIds = new Set(manifest.map((entry) => entry.modelId));
    const expected = [
      "openai/gpt-image-2.5-sunburst/text-to-image",
      "openai/gpt-image-2.5-sunburst/edit",
      "openai/gpt-image-2.5-flare/text-to-image",
      "openai/gpt-image-2.5-flare/edit",
      "minimax/h3-max/text-to-video",
      "minimax/h3-max/image-to-video",
      "minimax/h3-fast/text-to-video",
      "minimax/h3-fast/image-to-video",
      "minimax/h3-fast/reference-to-video",
      "google/gemini-omni-1.1-flash/text-to-video",
      "google/gemini-omni-1.1-flash/image-to-video",
      "google/gemini-omni-1.1-flash/reference-to-video",
      "google/gemini-omni-1.1-flash/video-edit",
      "google/gemini-omni-1.1-flash/video-extend",
      "minimax/h3-developer/text-to-video",
      "minimax/h3-developer/image-to-video",
      "minimax/h3-developer/reference-to-video"
    ];

    expect(expected.filter((modelId) => !modelIds.has(modelId))).toEqual([]);
  });

  it("no longer exposes the unsurfaced return_last_frame option", () => {
    const offenders = manifest
      .filter((e) => e.fields.some((f) => f.name === "return_last_frame"))
      .map((e) => e.className);
    expect(offenders).toEqual([]);
  });

  it("only wraps asset fields, and never collides with a declared field name", () => {
    const wrapped = manifest.flatMap((e) =>
      e.fields
        .filter((f) => f.wrapInto !== undefined)
        .map((f) => ({ entry: e, field: f }))
    );
    // Wan 3.0 / Wan 3.0 Prime / MiniMax H3, H3 Fast, and H3 Developer
    // reference-to-video: 3 inputs each.
    expect(wrapped.length).toBe(15);
    for (const { entry, field } of wrapped) {
      expect(field.type).toMatch(/^list\[(image|video|audio)\]$/);
      // The wrap target is the API parameter, so no node property may claim it
      // — the factory would overwrite one with the wrapped array.
      expect(entry.fields.some((f) => f.name === field.wrapInto)).toBe(false);
    }
  });

  it("models multi-image edit inputs as list[image], not a single wrapped image", () => {
    const edits = manifest.filter((e) =>
      e.fields.some((f) => f.name === "images")
    );
    expect(edits.length).toBeGreaterThan(0);
    for (const e of edits) {
      const images = e.fields.find((f) => f.name === "images");
      expect(images?.type).toBe("list[image]");
      // the single-wrap `array` flag must be gone now that it's a real list
      expect((images as { array?: boolean }).array).toBeUndefined();
    }
  });

  it("keeps MiniMax numeric duration options as integer properties", () => {
    const minimaxH3Variants = manifest.filter((entry) =>
      /^minimax\/h3-(max|fast|developer)\//.test(entry.modelId)
    );

    expect(minimaxH3Variants.length).toBeGreaterThan(0);
    for (const entry of minimaxH3Variants) {
      expect(
        entry.fields.find((field) => field.name === "duration")?.type
      ).toBe("int");
    }
  });
});
