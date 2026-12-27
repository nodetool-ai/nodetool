import { beforeEach, describe, expect, it, vi } from "vitest";

const endpointCall = vi.fn();

vi.mock("../src/fal-base.js", () => ({
  assetToFalUrl: vi.fn(async (ref: Record<string, unknown>, _context?: unknown) =>
    ref?.data ? `falcdn:${ref.data as string}` : "https://fal.media/uploaded"
  ),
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
  imageToDataUrl: vi.fn(async (ref: Record<string, unknown> | undefined) =>
    ref?.data ? `data:image/png;base64,${ref.data as string}` : null
  ),
  isRefSet: (ref: unknown) =>
    !!ref &&
    typeof ref === "object" &&
    Boolean(
      (ref as Record<string, unknown>).data ||
      (ref as Record<string, unknown>).uri
    ),
  removeNulls: (obj: Record<string, unknown>) => {
    for (const k of Object.keys(obj)) {
      if (obj[k] == null || obj[k] === "") delete obj[k];
    }
  }
}));

const { createFalNodeClass } = await import("../src/fal-factory.js");

function makeI2INode() {
  return createFalNodeClass({
    endpointId: "fal-ai/flux/dev/image-to-image",
    className: "FluxDevI2I",
    moduleName: "image",
    docstring: "test",
    tags: [],
    useCases: [],
    outputType: "image",
    outputFields: [{ name: "images", propType: "list[image]" }],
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
        name: "image_url",
        propType: "image",
        tsType: "object",
        default: {
          type: "image",
          uri: "",
          asset_id: null,
          data: null,
          metadata: null
        },
        description: "",
        fieldType: "input",
        required: false
      }
    ]
  });
}

const assetBytes = new Uint8Array([10, 20, 30, 40]);
const b64 = Buffer.from(assetBytes).toString("base64");
const ctx = { resolveAssetBytes: async () => ({ bytes: assetBytes }) };

describe("FAL prompt asset mapping", () => {
  beforeEach(() => {
    endpointCall.mockReset();
    endpointCall.mockResolvedValue({ images: [{ url: "out" }] });
  });

  it("routes an asset:// mention into the empty image input and strips it", async () => {
    const NodeClass = makeI2INode();
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({ prompt: "make it pop asset://a.png please" });

    await node.process(ctx as never);

    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    expect(args.image_url).toBe(`data:image/png;base64,${b64}`);
    expect(args.prompt).toBe("make it pop image_url please");
  });

  it("leaves a wired image input untouched but strips the mention", async () => {
    const NodeClass = makeI2INode();
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({
      prompt: "enhance asset://a.png now",
      image_url: {
        type: "image",
        uri: "",
        asset_id: null,
        data: "WIRED",
        metadata: null
      }
    });

    await node.process(ctx as never);

    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    expect(args.image_url).toBe("data:image/png;base64,WIRED");
    expect(args.prompt).toBe("enhance now");
  });
});

function imageField(name: string) {
  return {
    name,
    propType: "image",
    tsType: "object",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    description: "",
    fieldType: "input",
    required: false
  };
}

/** A video node with two single frame inputs + a list[image] reference input. */
function makeMultiFrameVideoNode() {
  return createFalNodeClass({
    endpointId: "fal-ai/kling/multi-frame",
    className: "KlingMultiFrame",
    moduleName: "video",
    docstring: "test",
    tags: [],
    useCases: [],
    outputType: "video",
    outputFields: [{ name: "video", propType: "video" }],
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
      imageField("image_url"),
      imageField("tail_image_url"),
      {
        ...imageField("reference_image_urls"),
        propType: "list[image]",
        default: []
      }
    ]
  });
}

describe("FAL multi-image video mapping", () => {
  beforeEach(() => {
    endpointCall.mockReset();
    endpointCall.mockResolvedValue({ video: { url: "out.mp4" } });
  });

  it("maps as many prompt mentions as there are image inputs", async () => {
    const NodeClass = makeMultiFrameVideoNode();
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({
      prompt: "from asset://a.png to asset://b.jpg via asset://c.webp end"
    });

    await node.process(ctx as never);

    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    // First two single frame inputs take the first two mentions...
    expect(args.image_url).toBe(`data:image/png;base64,${b64}`);
    expect(args.tail_image_url).toBe(`data:image/png;base64,${b64}`);
    // ...and the list input absorbs the remainder (uploaded via the CDN path).
    expect(args.reference_image_urls).toEqual([`falcdn:${b64}`]);
    // Each mention is relabeled to the input slot it was routed into.
    expect(args.prompt).toBe(
      "from image_url to tail_image_url via reference_image_urls[0] end"
    );
  });

  it("fills only what it can when there are fewer mentions than inputs", async () => {
    const NodeClass = makeMultiFrameVideoNode();
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({ prompt: "start from asset://a.png only" });

    await node.process(ctx as never);

    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    expect(args.image_url).toBe(`data:image/png;base64,${b64}`);
    // No second mention → tail frame and reference list stay empty (dropped by removeNulls).
    expect(args.tail_image_url).toBeUndefined();
    expect(args.reference_image_urls).toBeUndefined();
    expect(args.prompt).toBe("start from image_url only");
  });
});

/** A Seedance-style reference-to-video node taking image + audio + video. */
function makeOmniReferenceNode() {
  return createFalNodeClass({
    endpointId: "bytedance/seedance-2.0/reference-to-video",
    className: "Seedance2Reference",
    moduleName: "video",
    docstring: "test",
    tags: [],
    useCases: [],
    outputType: "video",
    outputFields: [{ name: "video", propType: "video" }],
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
      imageField("image_url"),
      {
        name: "audio_url",
        propType: "audio",
        tsType: "object",
        default: {
          type: "audio",
          uri: "",
          asset_id: null,
          data: null,
          metadata: null
        },
        description: "",
        fieldType: "input",
        required: false
      },
      {
        name: "video_url",
        propType: "video",
        tsType: "object",
        default: {
          type: "video",
          uri: "",
          asset_id: null,
          data: null,
          metadata: null,
          duration: null,
          format: null
        },
        description: "",
        fieldType: "input",
        required: false
      }
    ]
  });
}

describe("FAL omni reference-to-video mapping", () => {
  beforeEach(() => {
    endpointCall.mockReset();
    endpointCall.mockResolvedValue({ video: { url: "out.mp4" } });
  });

  it("routes image, audio and video mentions to their typed inputs", async () => {
    const NodeClass = makeOmniReferenceNode();
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({
      prompt:
        "drive asset://clip.mp4 with asset://track.wav and asset://ref.png"
    });

    await node.process(ctx as never);

    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    // Image takes the data-URL path; audio and video upload via the CDN path.
    expect(args.image_url).toBe(`data:image/png;base64,${b64}`);
    expect(args.audio_url).toBe(`falcdn:${b64}`);
    expect(args.video_url).toBe(`falcdn:${b64}`);
    expect(args.prompt).toBe("drive video_url with audio_url and image_url");
  });
});

describe("FAL required asset inputs with inline prompt mentions", () => {
  beforeEach(() => {
    endpointCall.mockReset();
    endpointCall.mockResolvedValue({ images: [{ url: "out" }] });
  });

  function makeRequiredImageNode(list = false) {
    return createFalNodeClass({
      endpointId: "fal-ai/flux/dev/image-to-image",
      className: list ? "RequiredListImageNode" : "RequiredImageNode",
      moduleName: "image_to_image",
      docstring: "test",
      tags: [],
      useCases: [],
      outputType: "image",
      outputFields: [{ name: "images", propType: "list[image]" }],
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
          name: list ? "image_urls" : "image",
          apiParamName: list ? "image_urls" : "image_url",
          propType: list ? "list[image]" : "image",
          tsType: list ? "image[]" : "image",
          default: list ? [] : null,
          description: "",
          fieldType: "input",
          required: true
        }
      ]
    });
  }

  it("accepts an inline asset:// mention for a required single image input", async () => {
    const NodeClass = makeRequiredImageNode(false);
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({ prompt: "restyle asset://hero.png as watercolor" });

    await node.process(ctx as never);

    expect(endpointCall).toHaveBeenCalledTimes(1);
    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    expect(args.image_url).toBe(`data:image/png;base64,${b64}`);
    expect(args.prompt).toBe("restyle image_url as watercolor");
  });

  it("accepts an inline asset:// mention for a required list[image] input", async () => {
    const NodeClass = makeRequiredImageNode(true);
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({ prompt: "combine asset://a.png and asset://b.png" });

    await node.process(ctx as never);

    expect(endpointCall).toHaveBeenCalledTimes(1);
    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    expect(args.image_urls).toEqual([`falcdn:${b64}`, `falcdn:${b64}`]);
  });

  it("accepts an inline entity:// mention for a required image input", async () => {
    const NodeClass = makeRequiredImageNode(false);
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({ prompt: "portrait of entity://hero-entity in rain" });

    const entityCtx = {
      resolveAssetBytes: async () => ({ bytes: assetBytes }),
      getAssetInfo: async (id: string) => {
        if (id === "hero-entity") {
          return {
            content_type: "application/json",
            metadata: {
              nodetool_entity: {
                name: "Aria",
                descriptor: "silver jacket",
                reference_asset_id: "hero-ref"
              }
            }
          };
        }
        if (id === "hero-ref") {
          return { content_type: "image/png", metadata: null };
        }
        return null;
      }
    };

    await node.process(entityCtx as never);

    expect(endpointCall).toHaveBeenCalledTimes(1);
    const args = endpointCall.mock.calls[0][1] as Record<string, unknown>;
    expect(args.image_url).toBe(`data:image/png;base64,${b64}`);
    expect(String(args.prompt)).toContain("Aria");
  });

  it("still throws when a required image input has neither property nor mention", async () => {
    const NodeClass = makeRequiredImageNode(false);
    const node = new (NodeClass as new () => InstanceType<typeof NodeClass>)();
    node.assign({ prompt: "no media mention here" });

    await expect(node.process(ctx as never)).rejects.toThrow(
      "Required Image Node: image is not set"
    );
    expect(endpointCall).not.toHaveBeenCalled();
  });
});
