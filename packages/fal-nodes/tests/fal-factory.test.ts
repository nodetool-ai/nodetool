import { beforeEach, describe, expect, it, vi } from "vitest";

const assetToFalUrl = vi.fn(
  async (ref: Record<string, unknown>, _context?: unknown) =>
    `uploaded:${String(ref.uri)}`
);
const endpointCall = vi.fn(async () => ({ output: "ok" }));
const imageToDataUrl = vi.fn(async () => null);

vi.mock("../src/fal-base.js", () => ({
  assetToFalUrl,
  falImageToRef: (image: Record<string, unknown>) => ({
    type: "image",
    uri: image.url
  }),
  callFalEndpoint: async (
    _context: unknown,
    request: { endpoint: string; args: Record<string, unknown> }
  ) => ({
    data: await endpointCall(request.endpoint, request.args),
    requestId: "req-test"
  }),
  falCapabilityForOutputType: () => "text_to_image",
  imageToDataUrl,
  isRefSet: (ref: unknown) => {
    if (!ref || typeof ref !== "object") return false;
    const r = ref as Record<string, unknown>;
    return Boolean(r.data || r.uri);
  },
  removeNulls: (obj: Record<string, unknown>) => {
    for (const key of Object.keys(obj)) {
      if (obj[key] == null || obj[key] === "") {
        delete obj[key];
      } else if (typeof obj[key] === "object" && !Array.isArray(obj[key])) {
        for (const nestedKey of Object.keys(
          obj[key] as Record<string, unknown>
        )) {
          const nested = obj[key] as Record<string, unknown>;
          if (nested[nestedKey] == null || nested[nestedKey] === "") {
            delete nested[nestedKey];
          }
        }
      }
    }
  }
}));

const { createFalNodeClass } = await import("../src/fal-factory.js");

describe("FAL factory argument building", () => {
  beforeEach(() => {
    assetToFalUrl.mockClear();
    endpointCall.mockClear();
    imageToDataUrl.mockClear();
    imageToDataUrl.mockResolvedValue(null);
  });

  it("builds nested asset objects from nestedAssetKey fields", async () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "NestedAssetModel",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "controlnet",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: false,
          nestedAssetKey: "control_image_url"
        },
        {
          name: "strength",
          propType: "float",
          tsType: "number",
          default: 0.5,
          description: "",
          fieldType: "input",
          required: false,
          parentField: "controlnet"
        }
      ]
    });

    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).controlnet = {
      type: "image",
      uri: "https://example.com/control.png"
    };
    (instance as unknown as Record<string, unknown>).strength = 0.75;

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      controlnet: {
        control_image_url: "uploaded:https://example.com/control.png",
        strength: 0.75
      }
    });
  });

  it("wraps a list[image] field with nestedAssetKey into [{ image_url }]", async () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "WrapperListModel",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "inputs",
          propType: "list[image]",
          tsType: "image[]",
          default: [],
          description: "",
          fieldType: "input",
          required: false,
          nestedAssetKey: "image_url"
        }
      ]
    });

    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).inputs = [
      { type: "image", uri: "https://example.com/a.png" },
      { type: "image", uri: "https://example.com/b.png" }
    ];

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      inputs: [
        { image_url: "uploaded:https://example.com/a.png" },
        { image_url: "uploaded:https://example.com/b.png" }
      ]
    });
  });

  it("leaves a plain list[image] field (no nestedAssetKey) as bare URLs", async () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "PlainListModel",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "image_urls",
          propType: "list[image]",
          tsType: "image[]",
          default: [],
          description: "",
          fieldType: "input",
          required: false
        }
      ]
    });

    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).image_urls = [
      { type: "image", uri: "https://example.com/a.png" }
    ];

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      image_urls: ["uploaded:https://example.com/a.png"]
    });
  });

  it('defaults an asset field to an AssetRef object even when the manifest default is ""', () => {
    // Some manifest entries ship `default: ""` for asset fields (notably inpaint
    // masks). The `""` must not shadow the proper AssetRef default object.
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/inpaint",
      className: "Inpaint",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "image",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "mask",
          propType: "image",
          tsType: "image",
          default: "",
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "mask_url"
        }
      ]
    });

    const instance = new NodeClass({}) as unknown as Record<string, unknown>;
    expect(instance.mask).toEqual({
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    });
  });

  it("sends mask assets under mask_url api param", async () => {
    imageToDataUrl.mockResolvedValueOnce(null);
    imageToDataUrl.mockResolvedValueOnce("data:image/png;base64,abc");
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/flux-pro/v1/fill",
      className: "FluxProFill",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "image",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "prompt",
          propType: "str",
          tsType: "string",
          default: "",
          description: "",
          fieldType: "input",
          required: true
        },
        {
          name: "image",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "image_url"
        },
        {
          name: "mask",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "mask_url"
        }
      ]
    });

    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).prompt = "fill sky";
    (instance as unknown as Record<string, unknown>).image = {
      type: "image",
      uri: "https://example.com/base.png"
    };
    (instance as unknown as Record<string, unknown>).mask = {
      type: "image",
      data: "abc"
    };

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith(
      "fal-ai/flux-pro/v1/fill",
      expect.objectContaining({
        image_url: "uploaded:https://example.com/base.png",
        mask_url: "data:image/png;base64,abc"
      })
    );
  });

  it("reads legacy apiParamName property when mask field is renamed", async () => {
    imageToDataUrl.mockResolvedValueOnce("data:image/png;base64,legacy");
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/flux-pro/v1/fill",
      className: "FluxProFill",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "mask",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "static_mask_url"
        }
      ]
    });

    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).static_mask_url = {
      type: "image",
      data: "legacy"
    };

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith(
      "fal-ai/flux-pro/v1/fill",
      {
        static_mask_url: "data:image/png;base64,legacy"
      }
    );
  });

  it("throws a clear error when a required mask asset is missing", async () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/flux-pro/v1/fill",
      className: "FluxProFill",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "mask",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "mask_url"
        }
      ]
    });

    await expect(new NodeClass({}).process()).rejects.toThrow(
      "Flux Pro Fill: Mask is not set — connect an input or set the property to an image with a uri, asset_id, or inline data (it must match the image dimensions)"
    );
    expect(endpointCall).not.toHaveBeenCalled();
  });

  it("refuses to submit when a required asset cannot be uploaded", async () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/birefnet/v2/video",
      className: "BiRefNetV2Video",
      moduleName: "video_to_video",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "video",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "video",
          propType: "video",
          tsType: "video",
          default: null,
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "video_url"
        }
      ]
    });
    assetToFalUrl.mockResolvedValueOnce(null);

    await expect(
      new NodeClass({ video: { type: "video", uri: "asset://a1" } }).process()
    ).rejects.toThrow(
      "video could not be read or uploaded to FAL (asset://a1), so fal-ai/birefnet/v2/video was not called."
    );
    expect(endpointCall).not.toHaveBeenCalled();
  });

  it("declares required asset inputs as required so validation catches them", () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/bria/background/remove",
      className: "BriaBackgroundRemove",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "image",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "image",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: true,
          apiParamName: "image_url"
        },
        {
          name: "sync_mode",
          propType: "bool",
          tsType: "boolean",
          default: false,
          description: "",
          fieldType: "input",
          required: false
        }
      ]
    });

    const declared = new Map(
      (
        NodeClass as unknown as {
          getDeclaredProperties(): Array<{
            name: string;
            options: { required?: boolean };
          }>;
        }
      )
        .getDeclaredProperties()
        .map((entry) => [entry.name, entry.options.required])
    );
    expect(declared.get("image")).toBe(true);
    // Non-asset fields keep their manifest default, so they stay optional.
    expect(declared.get("sync_mode")).toBeUndefined();

    const issues = (
      NodeClass as unknown as {
        validateProperties(
          properties: Record<string, unknown>
        ): Array<{ property: string; code: string; message: string }>;
      }
    ).validateProperties({ image: { type: "image" } });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.property).toBe("image");
    expect(issues[0]?.code).toBe("required");

    // A ref carrying a uri validates.
    expect(
      (
        NodeClass as unknown as {
          validateProperties(properties: Record<string, unknown>): unknown[];
        }
      ).validateProperties({
        image: { type: "image", uri: "https://example.com/a.png" }
      })
    ).toEqual([]);
  });

  const makeNode = (
    overrides: Partial<Parameters<typeof createFalNodeClass>[0]>
  ) =>
    createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "OutModel",
      moduleName: "x",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [],
      ...overrides
    });

  it("maps a singular `image` object output onto the `output` slot", async () => {
    endpointCall.mockResolvedValueOnce({
      image: { url: "https://fal.media/out.png", width: 64, height: 32 }
    });
    const NodeClass = makeNode({
      outputType: "image",
      outputFields: [
        {
          name: "image",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "output",
          required: true
        }
      ]
    });
    const result = await new NodeClass({}).process();
    expect(result).toEqual({
      output: { type: "image", uri: "https://fal.media/out.png" }
    });
  });

  it("maps a `video_url` string output onto the `output` slot", async () => {
    endpointCall.mockResolvedValueOnce({
      video_url: "https://fal.media/clip.mp4"
    });
    const NodeClass = makeNode({
      outputType: "video",
      outputFields: [
        {
          name: "video_url",
          propType: "video",
          tsType: "video",
          default: null,
          description: "",
          fieldType: "output",
          required: true
        }
      ]
    });
    const result = await new NodeClass({}).process();
    expect(result).toEqual({
      output: { type: "video", uri: "https://fal.media/clip.mp4" }
    });
  });

  it("keeps a declared secondary output beside the primary video slot", async () => {
    endpointCall.mockResolvedValueOnce({
      video: { url: "https://fal.media/cut.mp4" },
      mask_video: "https://fal.media/mask.mp4"
    });
    const NodeClass = makeNode({
      outputType: "video",
      outputFields: [
        {
          name: "video",
          propType: "video",
          tsType: "video",
          default: null,
          description: "",
          fieldType: "output",
          required: true
        },
        {
          name: "mask_video",
          propType: "str",
          tsType: "string",
          default: "",
          description: "",
          fieldType: "output",
          required: false
        }
      ]
    });
    const result = await new NodeClass({}).process();
    expect(result).toEqual({
      output: { type: "video", uri: "https://fal.media/cut.mp4" },
      mask_video: "https://fal.media/mask.mp4"
    });
  });

  it("omits a secondary output the response left empty", async () => {
    endpointCall.mockResolvedValueOnce({
      video: { url: "https://fal.media/cut.mp4" },
      mask_video: ""
    });
    const NodeClass = makeNode({
      outputType: "video",
      outputFields: [
        {
          name: "video",
          propType: "video",
          tsType: "video",
          default: null,
          description: "",
          fieldType: "output",
          required: true
        },
        {
          name: "mask_video",
          propType: "str",
          tsType: "string",
          default: "",
          description: "",
          fieldType: "output",
          required: false
        }
      ]
    });
    const result = await new NodeClass({}).process();
    expect(result).toEqual({
      output: { type: "video", uri: "https://fal.media/cut.mp4" }
    });
  });

  it("maps an `audio_file` object output onto the `output` slot", async () => {
    endpointCall.mockResolvedValueOnce({
      audio_file: { url: "https://fal.media/sound.wav" }
    });
    const NodeClass = makeNode({
      outputType: "audio",
      outputFields: [
        {
          name: "audio_file",
          propType: "str",
          tsType: "string",
          default: null,
          description: "",
          fieldType: "output",
          required: true
        }
      ]
    });
    const result = await new NodeClass({}).process();
    expect(result).toEqual({
      output: { type: "audio", uri: "https://fal.media/sound.wav" }
    });
  });

  it("reads a `str` output from its declared field name (not `output`)", async () => {
    endpointCall.mockResolvedValueOnce({ voice_id: "abc-123" });
    const NodeClass = makeNode({
      outputType: "str",
      outputFields: [
        {
          name: "voice_id",
          propType: "str",
          tsType: "string",
          default: "",
          description: "",
          fieldType: "output",
          required: true
        }
      ]
    });
    const result = await new NodeClass({}).process();
    expect(result).toEqual({ output: "abc-123" });
  });

  it("forwards ProcessingContext to asset upload resolution", async () => {
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "ContextAssetModel",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          name: "image",
          propType: "image",
          tsType: "image",
          default: null,
          description: "",
          fieldType: "input",
          required: true
        }
      ]
    });

    const context = {
      storage: {
        retrieve: vi.fn()
      }
    };
    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).image = {
      type: "image",
      uri: "/api/storage/local.png"
    };

    await instance.process(context as never);

    expect(assetToFalUrl).toHaveBeenCalledWith(
      { type: "image", uri: "/api/storage/local.png" },
      context
    );
  });
});

describe("FAL factory scalar coercion", () => {
  beforeEach(() => {
    endpointCall.mockClear();
  });

  const scalarNode = (
    field: Record<string, unknown>
  ): ReturnType<typeof createFalNodeClass> =>
    createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "ScalarModel",
      moduleName: "text_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [
        {
          tsType: "string",
          default: null,
          description: "",
          fieldType: "input",
          required: false,
          ...field
        } as never
      ]
    });

  it("sends an integer-typed enum as a number", async () => {
    // The manifest keeps the JSON type FAL's schema declared, so
    // `texture_size: [1024, 2048, 4096]` is an integer enum. Sent as "2048" the
    // model rejects it against its integer schema.
    const NodeClass = scalarNode({
      name: "texture_size",
      propType: "enum",
      enumValues: [1024, 2048, 4096]
    });
    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).texture_size = 2048;

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      texture_size: 2048
    });
  });

  it("leaves a string-typed enum a string even when every option looks numeric", async () => {
    // FAL declares `safety_tolerance` as a string enum. Coercing it to a number
    // because the options parse as numbers would break 200+ shipped nodes.
    const NodeClass = scalarNode({
      name: "safety_tolerance",
      propType: "enum",
      enumValues: ["1", "2", "3", "4", "5", "6"]
    });
    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).safety_tolerance = "3";

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      safety_tolerance: "3"
    });
  });

  it("drops a non-numeric value in an int field instead of sending NaN", async () => {
    const NodeClass = scalarNode({ name: "seed", propType: "int" });
    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).seed = "abc";

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {});
  });

  it("sends a numeric str field with a range as a number and its empty or zero state as unset", async () => {
    // ElevenLabs SFX `duration_seconds` is typed str with min 0.5, max 22.
    const NodeClass = scalarNode({
      name: "duration_seconds",
      propType: "str",
      min: 0.5,
      max: 22
    });
    for (const [value, expected] of [
      ["4", { duration_seconds: 4 }],
      ["0", {}],
      ["", {}]
    ] as const) {
      endpointCall.mockClear();
      const instance = new NodeClass({});
      (instance as unknown as Record<string, unknown>).duration_seconds = value;
      await instance.process();
      expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", expected);
    }
  });

  it("keeps genuine str fields with OpenAPI length bounds as strings and preserves '0'", async () => {
    for (const field of [
      { name: "prompt", propType: "str", min: 1, max: 1000 },
      {
        name: "text_style_prompt",
        propType: "str",
        max: 600,
        description: "Describe your desired texture style. Maximum 600 characters."
      },
      { name: "song_id", propType: "str", min: 1 },
      { name: "caption", propType: "str", min: 1, max: 600 }
    ]) {
      const NodeClass = scalarNode(field);
      for (const value of ["0", "42", "007"]) {
        endpointCall.mockClear();
        const instance = new NodeClass({});
        (instance as unknown as Record<string, unknown>)[field.name] = value;
        await instance.process();
        expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
          [field.name]: value
        });
      }
    }
  });

  it("truncates a fractional value in an int field", async () => {
    const NodeClass = scalarNode({ name: "steps", propType: "int" });
    const instance = new NodeClass({});
    (instance as unknown as Record<string, unknown>).steps = 28.7;

    await instance.process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      steps: 28
    });
  });
});

describe("FAL factory numeric zero arguments", () => {
  beforeEach(() => {
    endpointCall.mockClear();
  });

  it("omits a zero its field's minimum forbids and keeps a zero it allows", async () => {
    const intField = (name: string, min: number) => ({
      name,
      propType: "int",
      tsType: "number",
      default: 0,
      description: "",
      fieldType: "input" as const,
      required: false,
      min
    });
    const NodeClass = createFalNodeClass({
      endpointId: "fal-ai/test",
      className: "ZeroModel",
      moduleName: "x",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "str",
      outputFields: [],
      enums: [],
      inputFields: [intField("duration", 1), intField("seed", 0)]
    });

    await new NodeClass({}).process();

    expect(endpointCall).toHaveBeenCalledWith("fal-ai/test", {
      seed: 0
    });
  });
});
