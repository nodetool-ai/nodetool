/**
 * The `media` capability module: registry hygiene, classification parity with
 * the map the gate reads today, identity parity with the deprecated tool
 * classes, and one behavioral round trip through the adapter.
 *
 * Generation and judging both go through
 * `ProcessingContext.runProviderPrediction`, which is stubbed here — no
 * provider, network, or database.
 */

import { withGenerationSeam } from "./_helpers/generation-seam.js";
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Message, MessageContent } from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { createLocalWorkspace } from "@nodetool-ai/runtime";
import { parseWavBytes, readWavHeader } from "@nodetool-ai/audio-nodes";
import { toolFromCapability } from "../src/capabilities/adapters.js";
import {
  BATCH_GENERATION_TOOLS,
  DEFAULT_UNDERSTAND_VIDEO_TOKENS,
  animateImageSpec,
  videoFromReferencesSpec
} from "../src/capabilities/media.specs.js";
import { UNGATED, createCapabilityRun } from "../src/capabilities/invoke.js";
import {
  capabilityCategoryFor,
  capabilityModuleDrift,
  loadCapabilityModule
} from "../src/capabilities/registry.js";
import {
  MEDIA_CAPABILITIES,
  animateImage,
  compareImages,
  critiqueImage,
  editImage,
  embedText,
  generateText,
  generateImage,
  generateMusic,
  generateSpeech,
  generateVideo,
  nearestAspectRatio,
  scoreImageAdherence,
  transcribeAudio,
  understandVideo,
  videoFromReferences,
  classifyReferenceMedia,
  mediaEdit,
  mediaProbe,
  ytDlp
} from "../src/capabilities/media.js";
import type { CapabilityExport } from "../src/capabilities/types.js";
import { toolForCapabilityName } from "../src/capabilities/lazy-tool.js";
import { Tool } from "../src/tools/base-tool.js";

function makeContext(
  runProviderPrediction?: ReturnType<typeof vi.fn>
): ProcessingContext {
  return withGenerationSeam({
    userId: "user-1",
    runProviderPrediction,
    // What the real providers answer: Gemini reads a clip, an
    // OpenAI-compatible endpoint has nowhere to put one.
    providerSupportsVideoInput: async (id: string) => id === "gemini"
  }) as unknown as ProcessingContext;
}

/** A context with a real workspace directory on disk. */
function workspaceContext(dir: string): ProcessingContext {
  return {
    userId: "user-1",
    workspace: createLocalWorkspace(dir),
    resolveWorkspacePath: (relative: string) => resolve(dir, relative)
  } as unknown as ProcessingContext;
}

function reply(json: unknown): Message {
  return { role: "assistant", content: JSON.stringify(json) };
}

function asTool(entry: CapabilityExport): Tool {
  return toolFromCapability(entry.spec, entry.impl, (context) =>
    createCapabilityRun({ context, gate: UNGATED })
  );
}

describe("the media capability module", () => {
  it("register without drift", async () => {
    expect(await capabilityModuleDrift()).toEqual([]);
    const media = await loadCapabilityModule("media");
    expect(media.exports.map((e) => e.spec.name)).toEqual([
      "generate_text",
      "generate_image",
      "edit_image",
      "segment_image",
      "generate_video",
      "animate_image",
      "generate_video_from_references",
      "generate_speech",
      "generate_music",
      "generate_batch",
      "transcribe_audio",
      "embed_text",
      "read_media_bytes",
      "critique_image",
      "compare_images",
      "score_image_adherence",
      "understand_video",
      "media_edit",
      "media_probe",
      "yt_dlp"
    ]);
  });

  it("class every export the way the permission map does", () => {
    for (const entry of MEDIA_CAPABILITIES) {
      expect(entry.spec.category).toBe(capabilityCategoryFor(entry.spec.name));
    }
  });
});

describe("wire identity: a Tool built from the spec", () => {
  const pairs: [CapabilityExport, Tool][] = [
    [generateText, toolForCapabilityName("generate_text")],
    [generateImage, toolForCapabilityName("generate_image")],
    [editImage, toolForCapabilityName("edit_image")],
    [generateVideo, toolForCapabilityName("generate_video")],
    [animateImage, toolForCapabilityName("animate_image")],
    [
      videoFromReferences,
      toolForCapabilityName("generate_video_from_references")
    ],
    [generateSpeech, toolForCapabilityName("generate_speech")],
    [transcribeAudio, toolForCapabilityName("transcribe_audio")],
    [embedText, toolForCapabilityName("embed_text")],
    [critiqueImage, toolForCapabilityName("critique_image")],
    [compareImages, toolForCapabilityName("compare_images")],
    [scoreImageAdherence, toolForCapabilityName("score_image_adherence")],
    [understandVideo, toolForCapabilityName("understand_video")],
    [mediaEdit, toolForCapabilityName("media_edit")],
    [mediaProbe, toolForCapabilityName("media_probe")],
    [ytDlp, toolForCapabilityName("yt_dlp")]
  ];

  it.each(
    pairs.map(([entry, tool]): [string, CapabilityExport, Tool] => [
      entry.spec.name,
      entry,
      tool
    ])
  )("%s keeps its name, description and schema", (name, entry, tool) => {
    expect(tool.name).toBe(name);
    expect(tool.description).toBe(entry.spec.description);
    expect(tool.inputSchema).toEqual(entry.spec.inputSchema);
  });
});

describe("generate_text", () => {
  it("sends system, prompt, and image references through generate_message", async () => {
    const predict = vi.fn(async () => ({
      role: "assistant",
      content: [{ type: "text", text: '{"headline":"Go farther"}' }]
    }));
    const result = await asTool(generateText).process(makeContext(predict), {
      provider: "codex",
      model: "gpt-6-astra",
      system: "Return JSON only.",
      prompt: "Write the campaign.",
      images: ["asset://product.png", "asset://reference.png"],
      max_tokens: 3000,
      temperature: 0.2
    });

    expect(result).toEqual({
      type: "text",
      provider: "codex",
      model: "gpt-6-astra",
      text: '{"headline":"Go farther"}'
    });
    expect(predict).toHaveBeenCalledWith({
      provider: "codex",
      capability: "generate_message",
      model: "gpt-6-astra",
      params: {
        messages: [
          { role: "system", content: "Return JSON only." },
          {
            role: "user",
            content: [
              {
                type: "image_url",
                image: { type: "image", uri: "asset://product.png" }
              },
              {
                type: "image_url",
                image: { type: "image", uri: "asset://reference.png" }
              },
              { type: "text", text: "Write the campaign." }
            ]
          }
        ],
        max_tokens: 3000,
        temperature: 0.2
      }
    });
  });

  it("answers an error, not empty text, when the model returns no text within max_tokens", async () => {
    // A reasoning model can spend the whole budget on reasoning and write nothing.
    const predict = vi.fn(async () => ({ role: "assistant", content: [] }));
    const result = await asTool(generateText).process(makeContext(predict), {
      provider: "openrouter",
      model: "deepseek/deepseek-r1",
      prompt: "Name a color.",
      max_tokens: 300
    });

    expect(result).toEqual({
      error:
        "The model openrouter:deepseek/deepseek-r1 returned no text. A reasoning model can spend " +
        "the whole max_tokens of 300 on reasoning before it writes the answer. Raise max_tokens, then retry."
    });
  });

  it("names the default budget when the call gave no max_tokens", async () => {
    const predict = vi.fn(async () => ({ role: "assistant", content: "  \n" }));
    const result = await asTool(generateText).process(makeContext(predict), {
      provider: "openai",
      model: "o4-mini",
      prompt: "Name a color."
    });

    expect(result).toEqual({
      error:
        "The model openai:o4-mini returned no text. A reasoning model can spend the whole default " +
        "max_tokens of 2048 on reasoning before it writes the answer. Pass a larger max_tokens, up to 16384, then retry."
    });
  });
});

describe("edit_image through the adapter", () => {
  it("passes the primary image plus every reference_files entry as `images`", async () => {
    // The bug this pins: a chat attachment could only be the single
    // `input_file`, so "match the one you made earlier" had no way to reach
    // the provider. `coerceImageList` already reads an `images` array.
    const primary = new Uint8Array([1, 1, 1]);
    const refA = new Uint8Array([2, 2, 2]);
    const refB = new Uint8Array([3, 3, 3]);
    const files: Record<string, Uint8Array> = {
      "in.png": primary,
      "ref-a.png": refA,
      "ref-b.png": refB
    };
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([9, 9, 9])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async (p: string) => files[p] ?? null,
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;

    const result = (await asTool(editImage).process(context, {
      provider: "openai",
      model: "gpt-image-1",
      input_file: "in.png",
      reference_files: ["ref-a.png", "ref-b.png"],
      prompt: "same style as these"
    })) as Record<string, unknown>;

    expect(result["type"]).toBe("image");
    const call = (
      context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0][0] as Record<string, unknown>;
    expect(call["capability"]).toBe("image_to_image");
    const sent = (call["params"] as Record<string, unknown>)["images"];
    expect(sent).toEqual([primary, refA, refB]);
  });

  it("reports a reference file it cannot read", async () => {
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async (p: string) =>
          p === "in.png" ? new Uint8Array([1]) : null,
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;

    const result = (await asTool(editImage).process(context, {
      provider: "openai",
      model: "gpt-image-1",
      input_file: "in.png",
      reference_files: ["missing.png"],
      prompt: "same style"
    })) as Record<string, unknown>;

    expect(result["error"]).toMatch(/missing\.png/);
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("forwards aspect_ratio and resolution to the provider", async () => {
    // Both fields were dropped without a warning, so a 3:2 edit came back square.
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([9, 9, 9])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async () => new Uint8Array([1, 1, 1]),
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;

    await asTool(editImage).process(context, {
      provider: "dreamina",
      model: "seedream",
      input_file: "in.png",
      prompt: "wider",
      aspect_ratio: "3:2",
      resolution: "2k"
    });

    const call = (
      context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0][0] as Record<string, unknown>;
    const params = call["params"] as Record<string, unknown>;
    expect(params["aspect_ratio"]).toBe("3:2");
    expect(params["resolution"]).toBe("2k");
  });
});

describe("generate_image through the adapter", () => {
  it("dispatches text_to_image and writes the workspace copy", async () => {
    const write = vi.fn(async () => {});
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write,
        read: async () => null,
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;

    const result = (await asTool(generateImage).process(context, {
      provider: "openai",
      model: "gpt-image-1",
      prompt: "a red fox",
      output_file: "fox.png"
    })) as Record<string, unknown>;

    expect(result["type"]).toBe("image");
    expect(result["provider"]).toBe("openai");
    const call = (
      context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0][0] as Record<string, unknown>;
    expect(call["capability"]).toBe("text_to_image");
    expect(call["model"]).toBe("gpt-image-1");
  });

  it("forwards aspect_ratio and resolution to the provider", async () => {
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async () => null,
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;

    await asTool(generateImage).process(context, {
      provider: "dreamina",
      model: "seedream",
      prompt: "a red fox",
      aspect_ratio: "16:9",
      resolution: "2k"
    });

    const call = (
      context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0][0] as Record<string, unknown>;
    const params = call["params"] as Record<string, unknown>;
    expect(params["aspect_ratio"]).toBe("16:9");
    expect(params["resolution"]).toBe("2k");
  });

  it("errors when the bytes reach no asset and no workspace", async () => {
    // The failure this pins: createAsset throws and there is no workspace to
    // fall back to, so the result used to be success-shaped with asset_uri
    // undefined — the agent printed "OK undefined" and carried on.
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      hasModelInterface: () => true,
      createAsset: vi.fn(async () => {
        throw new Error("asset store unavailable");
      })
    }) as unknown as ProcessingContext;

    const result = (await asTool(generateImage).process(context, {
      provider: "atlascloud",
      model: "black-forest-labs/flux-schnell",
      prompt: "a red fox"
    })) as Record<string, unknown>;

    expect(result["asset_uri"]).toBeUndefined();
    expect(result["error"]).toMatch(
      /text_to_image for atlascloud:black-forest-labs\/flux-schnell.*could not be stored/
    );
  });

  it("errors when the provider returns no image data", async () => {
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array()),
      hasModelInterface: () => false
    }) as unknown as ProcessingContext;

    const result = (await asTool(generateImage).process(context, {
      provider: "atlascloud",
      model: "black-forest-labs/flux-schnell",
      prompt: "a red fox"
    })) as Record<string, unknown>;

    expect(result["error"]).toMatch(
      /text_to_image for atlascloud:black-forest-labs\/flux-schnell.*no image data/
    );
  });

  it("rejects a missing model before calling the provider", async () => {
    const predict = vi.fn();
    const result = await asTool(generateImage).process(makeContext(predict), {
      provider: "openai",
      prompt: "a red fox"
    });
    expect(result).toEqual({
      error: "model must be a non-empty string (use find_model)"
    });
    expect(predict).not.toHaveBeenCalled();
  });
});

describe("critique_image through the adapter", () => {
  it("returns the judge's parsed verdict", async () => {
    const predict = vi.fn(async () =>
      reply({
        verdict: "revise",
        defects: [
          { defect: "six fingers", location: "left hand", fix: "regenerate" }
        ],
        strengths: ["good light"]
      })
    );
    const result = (await asTool(critiqueImage).process(makeContext(predict), {
      provider: "openai",
      model: "gpt-5",
      image: "asset-1",
      brief: "a portrait"
    })) as Record<string, unknown>;

    expect(result["type"]).toBe("critique");
    expect(result["verdict"]).toBe("revise");
    expect(predict).toHaveBeenCalledTimes(1);
  });

  it("reports unparseable judge output as an error", async () => {
    const predict = vi.fn(async () => ({
      role: "assistant",
      content: "looks fine to me"
    }));
    const result = (await asTool(critiqueImage).process(makeContext(predict), {
      provider: "openai",
      model: "gpt-5",
      image: "asset-1",
      brief: "a portrait"
    })) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/did not return parseable JSON/);
  });
});

describe("understand_video through the adapter", () => {
  function partsOf(predict: ReturnType<typeof vi.fn>): MessageContent[] {
    const call = predict.mock.calls[0]?.[0] as {
      params: { messages: Message[]; max_tokens: number };
      provider: string;
      model: string;
      capability: string;
    };
    const content = call.params.messages[0].content;
    if (!Array.isArray(content)) throw new Error("expected content parts");
    return content;
  }

  it("sends the prompt and a video part, and returns the answer text", async () => {
    const predict = vi.fn(async () => ({
      role: "assistant",
      content: "A fox crosses a snowfield."
    }));
    const result = (await asTool(understandVideo).process(
      makeContext(predict),
      {
        provider: "gemini",
        model: "gemini-3-pro",
        video: "asset://clip-1.mp4",
        prompt: "What happens?"
      }
    )) as Record<string, unknown>;

    expect(result).toEqual({
      text: "A fox crosses a snowfield.",
      provider: "gemini",
      model: "gemini-3-pro",
      read_as: "video",
      // An answer that ends on a full stop is a whole answer.
      truncated: false,
      max_tokens: DEFAULT_UNDERSTAND_VIDEO_TOKENS
    });
    expect(partsOf(predict)).toEqual([
      { type: "text", text: "What happens?" },
      { type: "video", video: { type: "video", uri: "asset://clip-1.mp4" } }
    ]);
  });

  it("normalizes a bare asset id and defaults the prompt", async () => {
    const predict = vi.fn(async () => ({
      role: "assistant",
      content: "ok"
    }));
    await asTool(understandVideo).process(makeContext(predict), {
      provider: "gemini",
      model: "gemini-3-pro",
      video: " clip-1 "
    });
    expect(partsOf(predict)).toEqual([
      { type: "text", text: "Describe this video in detail." },
      { type: "video", video: { type: "video", uri: "asset://clip-1" } }
    ]);
  });

  it("caps max_tokens and defaults it when absent", async () => {
    const maxTokensOf = async (params: Record<string, unknown>) => {
      const predict = vi.fn(async () => ({ role: "assistant", content: "ok" }));
      await asTool(understandVideo).process(makeContext(predict), {
        provider: "gemini",
        model: "gemini-3-pro",
        video: "clip-1",
        ...params
      });
      const call = predict.mock.calls[0][0] as {
        params: { max_tokens: number };
      };
      return call.params.max_tokens;
    };
    expect(await maxTokensOf({})).toBe(1500);
    expect(await maxTokensOf({ max_tokens: 400 })).toBe(400);
    expect(await maxTokensOf({ max_tokens: 100000 })).toBe(8192);
  });

  it("requires provider, model and video, pointing at find_model", async () => {
    const predict = vi.fn();
    const noModel = (await asTool(understandVideo).process(
      makeContext(predict),
      { provider: "gemini", video: "clip-1" }
    )) as Record<string, unknown>;
    expect(String(noModel["error"])).toMatch(/find_model/);

    const noProvider = (await asTool(understandVideo).process(
      makeContext(predict),
      { model: "gemini-3-pro", video: "clip-1" }
    )) as Record<string, unknown>;
    expect(String(noProvider["error"])).toMatch(/find_model/);

    const noVideo = (await asTool(understandVideo).process(
      makeContext(predict),
      { provider: "gemini", model: "gemini-3-pro" }
    )) as Record<string, unknown>;
    expect(noVideo).toEqual({ error: "video is required" });
    expect(predict).not.toHaveBeenCalled();
  });

  it("reports a provider failure as an error", async () => {
    const predict = vi.fn(async () => {
      throw new Error("no video support");
    });
    const result = (await asTool(understandVideo).process(
      makeContext(predict),
      { provider: "gemini", model: "gemini-3-pro", video: "clip-1" }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toBe(
      "understand_video failed: no video support"
    );
  });

  // The case this capability used to refuse outright: a model search offers
  // `google/gemini-2.5-flash` served by AtlasCloud, whose chat API is
  // OpenAI-compatible and has no video content part. The runtime now samples
  // the clip into frames for it, so the call goes through — and the answer
  // says which of the two reads produced it, because a frame read has no audio
  // and nothing between the samples.
  it("calls a provider that cannot take video, and reports the frame read", async () => {
    const predict = vi.fn(async () => ({
      role: "assistant",
      content: "A fox crosses a snowfield."
    }));
    const result = (await asTool(understandVideo).process(
      makeContext(predict),
      {
        provider: "atlascloud",
        model: "google/gemini-2.5-flash",
        video: "asset://clip-1.mp4"
      }
    )) as Record<string, unknown>;

    expect(result).toEqual({
      text: "A fox crosses a snowfield.",
      provider: "atlascloud",
      model: "google/gemini-2.5-flash",
      read_as: "sampled_frames",
      truncated: false,
      max_tokens: DEFAULT_UNDERSTAND_VIDEO_TOKENS
    });
    expect(predict).toHaveBeenCalledOnce();
  });
});

/**
 * A context whose workspace is the given real directory — what the media and
 * host-binary capabilities need, since they read and write real files in it.
 */
function localWorkspaceContext(dir: string): ProcessingContext {
  return {
    workspace: createLocalWorkspace(dir)
  } as unknown as ProcessingContext;
}

describe("media_edit, media_probe and yt_dlp capabilities", () => {
  it("media_edit refuses an operation it does not offer", async () => {
    const result = (await asTool(mediaEdit).process(
      localWorkspaceContext("/tmp"),
      { operation: "filter_complex", input: "in.mp4", output_file: "out.mp4" }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/operation must be one of/);
  });

  it("media_edit requires a workspace", async () => {
    const result = (await asTool(mediaEdit).process(makeContext(), {
      operation: "convert",
      input: "in.mp4",
      output_file: "out.webm"
    })) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/workspace is required/);
  });

  it("yt_dlp rejects a missing url", async () => {
    const result = (await asTool(ytDlp).process(
      localWorkspaceContext("/tmp"),
      {}
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/url is required/);
  });

  it("yt_dlp rejects a non-http url", async () => {
    const result = (await asTool(ytDlp).process(localWorkspaceContext("/tmp"), {
      url: "file:///etc/passwd"
    })) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/unsupported scheme/);
  });

  // The guard is unit-tested in host-binary-guard.test.ts; these pin that the
  // capability actually calls it, and refuses before anything is opened.
  it.each([
    ["input", { input: "/etc/passwd" }],
    ["concat source", { operation: "concat", sources: ["a.mp4", "../../etc/passwd"] }],
    ["soundtrack", { operation: "add_audio", input: "a.mp4", audio: "../../etc/passwd" }],
    ["overlay", { operation: "overlay", input: "a.mp4", overlay: "/etc/passwd" }]
  ])("media_edit refuses a %s outside the workspace", async (_label, extra) => {
    const result = (await asTool(mediaEdit).process(
      localWorkspaceContext("/tmp"),
      { operation: "convert", output_file: "out.wav", ...extra }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/outside the workspace/);
  });

  it("media_probe refuses a path outside the workspace", async () => {
    const result = (await asTool(mediaProbe).process(
      localWorkspaceContext("/tmp"),
      { path: "../../etc/passwd" }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/outside the workspace/);
  });

  it("media_edit refuses a network input", async () => {
    const result = (await asTool(mediaEdit).process(
      localWorkspaceContext("/tmp"),
      {
        operation: "convert",
        input: "http://169.254.169.254/latest/meta-data/",
        output_file: "out.txt"
      }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(
      /Only workspace files are readable/
    );
  });

  it("media_edit stages an inputs ref into the workspace before reading", async () => {
    const dir = await mkdtemp(join(tmpdir(), "media-inputs-"));
    try {
      // The bytes are no media file, so the edit fails; staging happens
      // before the read, so the file on disk is what this pins.
      await asTool(mediaEdit).process(workspaceContext(dir), {
        operation: "convert",
        input: "a.txt",
        output_file: "out.mp4",
        inputs: { "a.txt": "data:text/plain;base64,aGk=" }
      });
      expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("hi");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([{ wire: "media_edit", tool: mediaEdit }, { wire: "media_probe", tool: mediaProbe }])("$wire stages a local stored asset larger than the inline input limit", async ({ tool }) => {
    const dir = await mkdtemp(join(tmpdir(), "media-large-input-"));
    try {
      const context = workspaceContext(dir);
      const bytes = new Uint8Array(101 * 1024 * 1024);
      context.resolveAssetBytes = vi.fn().mockResolvedValue({ bytes });
      const write = vi.spyOn(context.workspace, "write").mockResolvedValue(undefined);
      vi.spyOn(context.workspace, "materialize").mockResolvedValue(join(dir, "source.mov"));
      await asTool(tool).process(context, {
        operation: "convert",
        input: "source.mov",
        output_file: "out.mp4",
        path: "source.mov",
        inputs: { "source.mov": "asset://55c3ade10616.mov" }
      });
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][0]).toBe("source.mov");
      expect(write.mock.calls[0][1] === bytes).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([{ wire: "media_edit", tool: mediaEdit }, { wire: "media_probe", tool: mediaProbe }])("$wire enforces the configured limit on local asset staging", async ({ tool }) => {
    const dir = await mkdtemp(join(tmpdir(), "media-input-limit-"));
    vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "1024");
    try {
      const context = workspaceContext(dir);
      context.resolveAssetBytes = vi.fn().mockResolvedValue({ bytes: new Uint8Array(1025) });
      const write = vi.spyOn(context.workspace, "write");
      const result = await asTool(tool).process(context, {
        operation: "convert",
        input: "source.mov",
        output_file: "out.mp4",
        path: "source.mov",
        inputs: { "source.mov": "asset://55c3ade10616.mov" }
      });
      expect(result).toMatchObject({ error: expect.stringContaining("1024-byte limit") });
      expect(write).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(["absolute path", "file URI"])(
    "media_edit does not stage a host file named by %s in inputs",
    async (kind) => {
      // On a remote MCP session or a cloud chat the host disk is not the
      // caller's. A staged copy would land in the workspace, readable back.
      const dir = await mkdtemp(join(tmpdir(), "media-inputs-host-"));
      const outside = await mkdtemp(join(tmpdir(), "media-host-secret-"));
      try {
        const secret = join(outside, "secret.txt");
        await writeFile(secret, "do-not-leak");
        const ref = kind === "file URI" ? pathToFileURL(secret).href : secret;
        const result = (await asTool(mediaEdit).process(workspaceContext(dir), {
          operation: "convert",
          input: "a.txt",
          output_file: "out.mp4",
          inputs: { "a.txt": ref }
        })) as Record<string, unknown>;
        expect(String(result["error"])).toMatch(/could not read/);
        await expect(readFile(join(dir, "a.txt"), "utf8")).rejects.toThrow();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
      }
    }
  );

  it("media_edit refuses an inputs name that escapes the workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "media-inputs-"));
    try {
      const result = (await asTool(mediaEdit).process(workspaceContext(dir), {
        operation: "convert",
        input: "a.txt",
        output_file: "out.mp4",
        inputs: { "../escaped.txt": "data:text/plain;base64,aGk=" }
      })) as Record<string, unknown>;
      expect(String(result["error"])).toMatch(/outside the workspace/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("media_edit names the ref it could not read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "media-inputs-"));
    try {
      const result = (await asTool(mediaEdit).process(workspaceContext(dir), {
        operation: "convert",
        input: "asset://does-not-exist.mp4",
        output_file: "out.mp4"
      })) as Record<string, unknown>;
      expect(String(result["error"])).toMatch(/could not read/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("media_edit names why an asset ref failed to resolve", async () => {
    // The same shape `view_image` hit: the ref is a perfectly good form, and
    // the read fails underneath. Reporting only the accepted forms sends the
    // model back round with the ref it already had — it cannot tell a typo
    // from an unreachable bucket, so it guesses at the one thing it can change.
    const dir = await mkdtemp(join(tmpdir(), "media-inputs-err-"));
    try {
      const context = {
        userId: "user-1",
        workspace: createLocalWorkspace(dir),
        resolveWorkspacePath: (relative: string) => resolve(dir, relative),
        resolveAssetBytes: async () => {
          throw new Error("storage backend unreachable");
        }
      } as unknown as ProcessingContext;

      const result = (await asTool(mediaEdit).process(context, {
        operation: "convert",
        input: "asset://abc.mp4",
        output_file: "out.mp4"
      })) as Record<string, unknown>;

      expect(String(result["error"])).toContain("storage backend unreachable");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("media_edit points a refused URL at naming the asset instead", async () => {
    const result = (await asTool(mediaEdit).process(
      localWorkspaceContext("/tmp"),
      { operation: "convert", input: "https://example.com/a.mp4", output_file: "out.mp4" }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/asset:\/\/ URI itself/);
  });

  it("media_edit refuses an output_file that escapes the workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "media-out-"));
    try {
      await writeFile(join(dir, "in.mp4"), "x");
      const result = (await asTool(mediaEdit).process(localWorkspaceContext(dir), {
        operation: "convert",
        input: "in.mp4",
        output_file: "../../etc/cron.d/x.mp4"
      })) as Record<string, unknown>;
      expect(String(result["error"])).toMatch(/outside the workspace/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("media_edit refuses a flag-shaped output_file that escapes the workspace", async () => {
    const result = (await asTool(mediaEdit).process(
      localWorkspaceContext("/tmp"),
      { operation: "convert", input: "in.mp4", output_file: "-x/../../../etc/cron.d/x.mp4" }
    )) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/outside the workspace/);
  });

  it.each([
    ["http://169.254.169.254/latest/meta-data/", /internal\/private address/],
    ["http://localhost:7777/api/workflows", /localhost/],
    ["http://10.0.0.5/internal.mp4", /internal\/private address/],
    ["http://[::ffff:127.0.0.1]/x.mp4", /internal\/private address/]
  ])("yt_dlp refuses %s", async (url, expected) => {
    const result = (await asTool(ytDlp).process(localWorkspaceContext("/tmp"), {
      url
    })) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(expected);
  });

  it("yt_dlp refuses a format that would be read as an option", async () => {
    const result = (await asTool(ytDlp).process(localWorkspaceContext("/tmp"), {
      url: "https://example.com/v",
      format: "--exec"
    })) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/cannot start with/);
  });

  it("yt_dlp refuses an output template that escapes the workspace", async () => {
    const result = (await asTool(ytDlp).process(localWorkspaceContext("/tmp"), {
      url: "https://example.com/v",
      output_file: "../../root/.ssh/authorized_keys"
    })) as Record<string, unknown>;
    expect(String(result["error"])).toMatch(/outside the workspace/);
  });
});

describe("generate_speech when both TTS paths fail", () => {
  it("reports why the encoded path gave up, not the streaming stub's message", async () => {
    // FAL and KIE only do encoded TTS, so they leave the streaming method as
    // the base class's — which throws "<provider> does not support
    // textToSpeech". Discarding the encoded error reported the one thing that
    // was not wrong, and a live session went hunting for another TTS model
    // with the real reason sitting in the error it never saw.
    const context = withGenerationSeam({
      userId: "user-1",
      textToSpeechEncoded: async () => {
        throw new Error("model fal-ai/gemini-3.1-flash-tts is not enabled");
      },
      streamProviderPrediction: async function* () {
        throw new Error("fal_ai does not support textToSpeech");
      }
    }) as unknown as ProcessingContext;

    const result = (await asTool(generateSpeech).process(context, {
      provider: "fal_ai",
      model: "fal-ai/gemini-3.1-flash-tts",
      text: "hello"
    })) as Record<string, unknown>;

    expect(String(result["error"])).toContain("is not enabled");
    expect(String(result["error"])).toContain("streaming fallback then failed");
  });
});

describe("generate_speech delivery direction", () => {
  it("passes instructions to the provider, and leaves them out when blank", async () => {
    const textToSpeechEncoded = vi.fn(async (_req: { params: Record<string, unknown> }) => ({
      data: new Uint8Array([1, 2, 3]),
      mimeType: "audio/mpeg"
    }));
    const context = withGenerationSeam({
      userId: "user-1",
      textToSpeechEncoded,
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset: async () => ({ id: "speech-asset" })
    }) as unknown as ProcessingContext;

    await asTool(generateSpeech).process(context, {
      provider: "openai", model: "gpt-4o-mini-tts", text: "hello", instructions: "whispering"
    });
    await asTool(generateSpeech).process(context, {
      provider: "openai", model: "gpt-4o-mini-tts", text: "hello", instructions: "  "
    });

    expect(textToSpeechEncoded.mock.calls[0][0].params["instructions"]).toBe("whispering");
    expect(textToSpeechEncoded.mock.calls[1][0].params).not.toHaveProperty("instructions");
  });
});

describe("generate_speech voice id", () => {
  it("sends voice_id as the voice when voice is not set, and voice wins when both are", async () => {
    const textToSpeechEncoded = vi.fn(async (_req: { params: Record<string, unknown> }) => ({
      data: new Uint8Array([1, 2, 3]),
      mimeType: "audio/mpeg"
    }));
    const context = withGenerationSeam({
      userId: "user-1",
      textToSpeechEncoded,
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset: async () => ({ id: "speech-asset" })
    }) as unknown as ProcessingContext;

    await asTool(generateSpeech).process(context, {
      provider: "kie",
      model: "elevenlabs/text-to-speech-turbo-2-5",
      text: "hello",
      voice_id: "myClonedVoiceId01"
    });
    await asTool(generateSpeech).process(context, {
      provider: "kie",
      model: "elevenlabs/text-to-speech-turbo-2-5",
      text: "hello",
      voice: "Elara",
      voice_id: "myClonedVoiceId01"
    });

    expect(textToSpeechEncoded.mock.calls[0][0].params["voice"]).toBe("myClonedVoiceId01");
    expect(textToSpeechEncoded.mock.calls[1][0].params["voice"]).toBe("Elara");
  });
});

describe("generate_speech streaming PCM content", () => {
  function streamingContext(pieces: readonly { samples?: Int16Array; sampleRate?: number }[]) {
    const createAsset = vi.fn(async (_args: { content: Uint8Array; contentType: string }) => ({ id: "speech-asset" }));
    const context = withGenerationSeam({
      userId: "user-1",
      textToSpeechEncoded: async () => null,
      streamProviderPrediction: async function* () { yield* pieces; },
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset
    });
    return { context: context as unknown as ProcessingContext, createAsset };
  }

  it.each([
    { name: "empty stream", pieces: [] },
    { name: "metadata-only stream", pieces: [{ sampleRate: 24000 }] },
    { name: "zero-length PCM chunk", pieces: [{ samples: new Int16Array(), sampleRate: 24000 }] }
  ])("rejects $name before WAV wrapping or asset creation", async ({ pieces }) => {
    const { context, createAsset } = streamingContext(pieces);
    const result = await asTool(generateSpeech).process(context, {
      provider: "openai", model: "tts-1", text: "hello"
    });
    expect(result).toMatchObject({ error: expect.stringMatching(/no audio (data|samples)/i) });
    expect(createAsset).not.toHaveBeenCalled();
  });

  it.each([0, -1, NaN, Infinity, 24000.5])("rejects invalid supplied PCM sample rate %s", async (sampleRate) => {
    const { context, createAsset } = streamingContext([{ samples: new Int16Array([0]), sampleRate }]);
    const result = await asTool(generateSpeech).process(context, {
      provider: "openai", model: "tts-1", text: "hello"
    });
    expect(result).toMatchObject({ error: expect.stringMatching(/invalid.*sample rate/i) });
    expect(createAsset).not.toHaveBeenCalled();
  });

  it("preserves nonempty silent PCM and its sample rate", async () => {
    const { context, createAsset } = streamingContext([{ samples: new Int16Array(240), sampleRate: 32000 }]);
    const result = await asTool(generateSpeech).process(context, {
      provider: "openai", model: "tts-1", text: "hello"
    });
    expect(result).toMatchObject({ type: "audio", asset_id: "speech-asset" });
    expect(createAsset).toHaveBeenCalledOnce();
    const saved = createAsset.mock.calls[0][0];
    expect(saved.contentType).toBe("audio/wav");
    expect(readWavHeader(saved.content)).toMatchObject({ sampleRate: 32000, dataSize: 480 });
    expect(parseWavBytes(saved.content)?.samples).toEqual(new Float32Array(240));
  });
});

describe("generate_speech output_file container", () => {
  function encodedContext(mimeType: string) {
    const writes: Array<{ path: string; mime: string | undefined }> = [];
    const context = withGenerationSeam({
      userId: "user-1",
      textToSpeechEncoded: async () => ({
        data: new Uint8Array([1, 2, 3, 4]),
        mimeType
      }),
      workspace: {
        write: async (p: string, _bytes: Uint8Array, mime?: string) => {
          writes.push({ path: p, mime });
        }
      }
    }) as unknown as ProcessingContext;
    return { context, writes };
  }

  it("writes WAV bytes under .wav when the caller named .mp3", async () => {
    // fal-ai/kokoro answers WAV whatever format is asked for. Writing those
    // bytes to `speech.mp3` gave a file whose extension lies about its codec.
    const { context, writes } = encodedContext("audio/wav");
    const result = (await asTool(generateSpeech).process(context, {
      provider: "fal_ai",
      model: "fal-ai/kokoro/american-english",
      text: "hello",
      output_file: "direct/speech.mp3"
    })) as Record<string, unknown>;

    expect(writes).toEqual([{ path: "direct/speech.wav", mime: "audio/wav" }]);
    expect(result).toMatchObject({ path: "direct/speech.wav", mime_type: "audio/wav" });
  });

  it("keeps the requested name when the bytes match its extension", async () => {
    const { context, writes } = encodedContext("audio/mpeg");
    await asTool(generateSpeech).process(context, {
      provider: "openai",
      model: "tts-1",
      text: "hello",
      output_file: "speech.mp3"
    });
    expect(writes.map((w) => w.path)).toEqual(["speech.mp3"]);
  });
});

describe("generate_music through the adapter", () => {
  it("dispatches text_to_music and saves the result", async () => {
    // Before this capability existed, scoring a cut meant running
    // `nodetool.audio.TextToMusic` through run_node: a one-node graph, the
    // graph validator, and a typed `music_model` ref to satisfy before a
    // second of audio existed. A live session spent five rounds there and
    // shipped silent.
    const textToMusic = vi.fn(async () => ({
      data: new Uint8Array([1, 2, 3]),
      mimeType: "audio/mpeg"
    }));
    const context = withGenerationSeam({
      userId: "user-1",
      textToMusic,
      workspace: {
        localDir: null,
        write: async () => {},
        read: async () => null,
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;

    const result = (await asTool(generateMusic).process(context, {
      provider: "fal_ai",
      model: "beatoven/music-generation",
      prompt: "hopeful cinematic ambient",
      duration_seconds: 30
    })) as Record<string, unknown>;

    expect(result["type"]).toBe("audio");
    const call = textToMusic.mock.calls[0][0] as Record<string, unknown>;
    expect(call["capability"]).toBe("text_to_music");
    expect(call["model"]).toBe("beatoven/music-generation");
    expect(
      (call["params"] as Record<string, unknown>)["duration_seconds"]
    ).toBe(30);
  });

  it("names the model when the provider refuses", async () => {
    const context = withGenerationSeam({
      userId: "user-1",
      textToMusic: async () => {
        throw new Error("model is not enabled for this key");
      }
    }) as unknown as ProcessingContext;

    const result = (await asTool(generateMusic).process(context, {
      provider: "fal_ai",
      model: "beatoven/music-generation",
      prompt: "hopeful cinematic ambient"
    })) as Record<string, unknown>;

    expect(String(result["error"])).toContain("beatoven/music-generation");
    expect(String(result["error"])).toContain("text_to_music");
  });
});

describe("clip length on the video capabilities", () => {
  function videoContext(): ProcessingContext {
    return withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async () => new Uint8Array([9, 9]),
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;
  }

  function paramsOf(context: ProcessingContext): Record<string, unknown> {
    const call = (
      context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0][0] as Record<string, unknown>;
    return call["params"] as Record<string, unknown>;
  }

  it("both schemas declare duration_seconds", () => {
    for (const entry of [generateVideo, animateImage]) {
      const props = entry.spec.inputSchema.properties as Record<
        string,
        { type: string }
      >;
      expect(props["duration_seconds"]?.type).toBe("number");
    }
  });

  it("generate_video compiles presets for the selected model before provider work", async () => {
    const context = videoContext();
    await asTool(generateVideo).process(context, {
      provider: "fal_ai",
      model: "fal-ai/kling-video/v3/pro/text-to-video",
      prompt: "a red fox in snow",
      preset_ids: ["camera.bullet-time"]
    });
    expect(paramsOf(context)["prompt"]).toBe("a red fox in snow Camera arcs around the subject while the action hangs nearly frozen in time.");
  });

  it("generate_video forwards duration_seconds to text_to_video", async () => {
    const context = videoContext();
    await asTool(generateVideo).process(context, {
      provider: "fal_ai",
      model: "minimax/h3-max-turbo/text-to-video",
      prompt: "a red fox in snow",
      duration_seconds: 6
    });
    const params = paramsOf(context);
    expect(params["duration_seconds"]).toBe(6);
  });

  it("animate_image forwards duration_seconds to image_to_video", async () => {
    const context = videoContext();
    await asTool(animateImage).process(context, {
      provider: "fal_ai",
      model: "minimax/h3-max-turbo/image-to-video",
      input_file: "still.png",
      duration_seconds: 6
    });
    const params = paramsOf(context);
    expect(params["duration_seconds"]).toBe(6);
  });

  /**
   * `{duration: 15}` bought a 5-second clip: the schemas are snake_case, the
   * guest API takes an options bag, and the `TextToVideo` node's own property
   * is `duration`, so the spelling a caller reaches for is the one that was
   * dropped without a word.
   */
  it("reads the length under the spellings a caller reaches for", async () => {
    for (const [key, value] of [
      ["duration", 15],
      ["durationSeconds", 12]
    ] as const) {
      const context = videoContext();
      await asTool(generateVideo).process(context, {
        provider: "fal_ai",
        model: "bytedance/seedance-2.0/text-to-video",
        prompt: "a glowing node graph",
        [key]: value
      });
      expect(paramsOf(context)["duration_seconds"]).toBe(value);
    }
  });

  it("reads aspect_ratio and negative_prompt under their camel spellings", async () => {
    const context = videoContext();
    await asTool(generateVideo).process(context, {
      provider: "fal_ai",
      model: "bytedance/seedance-2.0/text-to-video",
      prompt: "a glowing node graph",
      aspectRatio: "9:16",
      negativePrompt: "no text"
    });
    const params = paramsOf(context);
    expect(params["aspect_ratio"]).toBe("9:16");
    expect(params["negative_prompt"]).toBe("no text");
  });
});

/**
 * A vertical still animated at the provider's default came back 1280x720, and
 * the mismatch surfaced only when the beds were already under the type.
 */
describe("animate_image takes its shape from the still", () => {
  /** A PNG header is enough: nothing decodes these bytes. */
  function pngOf(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    new DataView(bytes.buffer).setUint32(16, width, false);
    new DataView(bytes.buffer).setUint32(20, height, false);
    return bytes;
  }

  function contextFor(image: Uint8Array): ProcessingContext {
    return withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async () => image,
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;
  }

  const sentParams = (context: ProcessingContext): Record<string, unknown> =>
    (
      (context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>)
        .mock.calls[0][0] as Record<string, unknown>
    )["params"] as Record<string, unknown>;

  it("picks the closest named ratio, not an invented one", () => {
    expect(nearestAspectRatio(1080, 1920)).toBe("9:16");
    expect(nearestAspectRatio(1280, 720)).toBe("16:9");
    expect(nearestAspectRatio(1024, 1024)).toBe("1:1");
    expect(nearestAspectRatio(1536, 1152)).toBe("4:3");
    expect(nearestAspectRatio(0, 100)).toBeNull();
  });

  it("derives 9:16 from a vertical still", async () => {
    const context = contextFor(pngOf(720, 1280));
    await asTool(animateImage).process(context, {
      provider: "fal_ai",
      model: "minimax/h3-max-turbo/image-to-video",
      input_file: "still.png"
    });
    expect(sentParams(context)["aspect_ratio"]).toBe("9:16");
  });

  it("leaves an aspect the caller named alone", async () => {
    const context = contextFor(pngOf(720, 1280));
    await asTool(animateImage).process(context, {
      provider: "fal_ai",
      model: "minimax/h3-max-turbo/image-to-video",
      input_file: "still.png",
      aspect_ratio: "1:1"
    });
    expect(sentParams(context)["aspect_ratio"]).toBe("1:1");
  });

  it("reads end_frame_file and sends it as the end image", async () => {
    const start = pngOf(720, 1280);
    const end = pngOf(720, 1281);
    const reads: string[] = [];
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async (path: string) => {
          reads.push(path);
          return path === "end.png" ? end : start;
        },
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;
    await asTool(animateImage).process(context, {
      provider: "comfy_cloud",
      model: "kling/kling-v3",
      input_file: "start.png",
      end_frame_file: "end.png",
      prompt: "Smooth cinematic transition"
    });
    expect(reads).toEqual(["start.png", "end.png"]);
    const sent = sentParams(context);
    expect(sent["image"]).toBe(start);
    expect(sent["end_image"]).toBe(end);
  });

  it("names a missing end frame instead of animating without it", async () => {
    const context = withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async (path: string) => (path === "start.png" ? pngOf(16, 16) : null),
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;
    const result = (await asTool(animateImage).process(context, {
      provider: "comfy_cloud",
      model: "kling/kling-v3",
      input_file: "start.png",
      end_frame_file: "missing.png"
    })) as { error?: string };
    expect(result.error).toContain("missing.png");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("says nothing when the bytes are not an image it can read", async () => {
    const context = contextFor(new Uint8Array([9, 9, 9]));
    await asTool(animateImage).process(context, {
      provider: "fal_ai",
      model: "minimax/h3-max-turbo/image-to-video",
      input_file: "still.bin"
    });
    expect(sentParams(context)["aspect_ratio"]).toBeUndefined();
  });
});

/**
 * reference_to_video takes two lists — images and videos — and a provider
 * rejects a video handed over as an image with an opaque error, so the split
 * is the contract worth pinning.
 */
describe("shot clips come from reference images, not stills", () => {
  it("steers film, trailer and ad shots away from animate_image", () => {
    expect(animateImageSpec.description).toContain("Do not use it for the shots of a film, trailer or ad");
    expect(animateImageSpec.description).toContain("generate_video_from_references");
  });

  it("tells generate_video_from_references never to take a shot still", () => {
    expect(videoFromReferencesSpec.description).toContain("never a still rendered for the shot");
  });

  it("lets generate_batch fan out generate_video_from_references", () => {
    expect(BATCH_GENERATION_TOOLS).toContain("generate_video_from_references");
  });
});

describe("generate_video_from_references", () => {
  /** A PNG header, and an MP4 `ftyp` box. Nothing decodes either. */
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const MP4 = new Uint8Array([
    0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d
  ]);

  function contextFor(files: Record<string, Uint8Array>): ProcessingContext {
    return withGenerationSeam({
      userId: "user-1",
      runProviderPrediction: vi.fn(async () => new Uint8Array([1, 2, 3])),
      workspace: {
        localDir: null,
        write: async () => {},
        read: async (path: string) => {
          const bytes = files[path];
          if (!bytes) throw new Error(`no such file: ${path}`);
          return bytes;
        },
        key: (p: string) => p
      }
    }) as unknown as ProcessingContext;
  }

  const sentParams = (context: ProcessingContext): Record<string, unknown> =>
    (
      (context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>)
        .mock.calls[0][0] as Record<string, unknown>
    )["params"] as Record<string, unknown>;

  const sentCapability = (context: ProcessingContext): unknown =>
    (
      (context.runProviderPrediction as unknown as ReturnType<typeof vi.fn>)
        .mock.calls[0][0] as Record<string, unknown>
    )["capability"];

  it("routes each reference into the list its own kind belongs in", async () => {
    const context = contextFor({ "hero.png": PNG, "motion.mp4": MP4 });
    await asTool(videoFromReferences).process(context, {
      provider: "fal_ai",
      model: "minimax/h3/reference-to-video",
      reference_files: ["hero.png", "motion.mp4"],
      prompt: "she walks into frame",
      duration_seconds: 6
    });
    expect(sentCapability(context)).toBe("reference_to_video");
    const params = sentParams(context);
    expect(params["reference_images"]).toEqual([PNG]);
    expect(params["reference_videos"]).toEqual([MP4]);
    expect(params["duration_seconds"]).toBe(6);
  });

  it("routes an audio reference into reference_audios", async () => {
    const WAV = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45
    ]);
    const context = contextFor({ "hero.png": PNG, "take.wav": WAV });
    await asTool(videoFromReferences).process(context, {
      provider: "atlascloud",
      model: "bytedance/seedance-2.0/reference-to-video",
      reference_files: ["hero.png", "take.wav"],
      prompt: "he says the line"
    });
    const params = sentParams(context);
    expect(params["reference_images"]).toEqual([PNG]);
    expect(params["reference_videos"]).toEqual([]);
    expect(params["reference_audios"]).toEqual([WAV]);
  });

  it("refuses audio references without an image or video", async () => {
    const context = contextFor({
      "take.mp3": new Uint8Array([0x49, 0x44, 0x33, 4])
    });
    const result = (await asTool(videoFromReferences).process(context, {
      provider: "atlascloud",
      model: "bytedance/seedance-2.0/reference-to-video",
      reference_files: ["take.mp3"]
    })) as Record<string, unknown>;
    expect(String(result["error"])).toContain("at least one image or video");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("classifies by content when the path carries no extension", () => {
    expect(classifyReferenceMedia("hero.png", PNG)).toBe("image");
    expect(classifyReferenceMedia("clip.mov", MP4)).toBe("video");
    expect(classifyReferenceMedia("take.mp3", new Uint8Array([0x49, 0x44, 0x33, 4]))).toBe("audio");
    expect(
      classifyReferenceMedia(
        "asset-without-extension",
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])
      )
    ).toBe("audio");
    // No extension: the bytes decide.
    const ftyp = (brand: string) =>
      new Uint8Array([0, 0, 0, 24, ...Buffer.from(`ftyp${brand}`)]);
    expect(classifyReferenceMedia("asset-m4a", ftyp("M4A "))).toBe("audio");
    expect(classifyReferenceMedia("asset-mp4", ftyp("isom"))).toBe("video");
    const oggPage = (packet: number[]) =>
      new Uint8Array([...Buffer.from("OggS"), ...new Array(22).fill(0), 1, packet.length, ...packet]);
    expect(classifyReferenceMedia("asset-ogg", oggPage([0x01, ...Buffer.from("vorbis")]))).toBe("audio");
    expect(classifyReferenceMedia("asset-ogv", oggPage([0x80, ...Buffer.from("theora")]))).toBe("video");
    expect(classifyReferenceMedia("hero", PNG)).toBe("image");
    expect(classifyReferenceMedia("clip", MP4)).toBe("video");
    // Neither, so the call has to refuse rather than guess.
    expect(
      classifyReferenceMedia("notes.txt", new Uint8Array([1, 2, 3]))
    ).toBeNull();
  });

  it("refuses a reference that is neither an image nor a video", async () => {
    const context = contextFor({ "notes.bin": new Uint8Array([1, 2, 3]) });
    const result = (await asTool(videoFromReferences).process(context, {
      provider: "fal_ai",
      model: "minimax/h3/reference-to-video",
      reference_files: ["notes.bin"]
    })) as Record<string, unknown>;
    expect(String(result["error"])).toContain("notes.bin");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("refuses an empty reference list", async () => {
    const context = contextFor({});
    const result = (await asTool(videoFromReferences).process(context, {
      provider: "fal_ai",
      model: "minimax/h3/reference-to-video",
      reference_files: []
    })) as Record<string, unknown>;
    expect(String(result["error"])).toContain("at least one reference");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("refuses reference audio when no reference video was given", async () => {
    const context = contextFor({ "hero.png": PNG });
    const result = (await asTool(videoFromReferences).process(context, {
      provider: "fal_ai",
      model: "minimax/h3/reference-to-video",
      reference_files: ["hero.png"],
      use_reference_video_audio: true
    })) as Record<string, unknown>;
    expect(String(result["error"])).toContain("reference video");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("takes its aspect from the first image reference when none is named", async () => {
    const vertical = new Uint8Array(33);
    vertical.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    vertical.set([0x49, 0x48, 0x44, 0x52], 12);
    new DataView(vertical.buffer).setUint32(16, 720, false);
    new DataView(vertical.buffer).setUint32(20, 1280, false);
    const context = contextFor({ "hero.png": vertical });
    await asTool(videoFromReferences).process(context, {
      provider: "fal_ai",
      model: "minimax/h3/reference-to-video",
      reference_files: ["hero.png"]
    });
    expect(sentParams(context)["aspect_ratio"]).toBe("9:16");
  });
});

describe("media project_id and directory routing", () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13
  ]);
  const PROJECT_ID = "abcd1234567890abcdef1234567890ab";

  function makeStore() {
    return {
      getProject: async ({ id }: { userId: string; id: string }) =>
        id === PROJECT_ID || id === PROJECT_ID.slice(0, 12)
          ? {
              id: PROJECT_ID,
              name: "Episode 01",
              kind: "video",
              isPersonal: false,
              threadId: null,
              archivedAt: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z"
            }
          : null
    };
  }

  it("resolves 12-char project_id and forwards projectId + directory to generation persist on generate_image and edit_image", async () => {
    const capturedRequests: Array<{ persist?: Record<string, unknown> }> = [];
    const predict = vi.fn(async () => PNG);
    const context = {
      userId: "user-1",
      runProviderPrediction: predict,
      hasModelInterface: (name: string) => name === "createAsset",
      resolveAssetBytes: vi.fn(async () => ({ bytes: PNG, attempts: [] })),
      runGeneration: vi.fn(async (req: { persist?: Record<string, unknown> }) => {
        capturedRequests.push(req);
        return {
          id: "gen-1",
          output: PNG,
          assets: [
            {
              asset_id: "11112222333344445555666677778888",
              uri: "asset://11112222333344445555666677778888.png"
            }
          ]
        };
      })
    } as unknown as ProcessingContext;

    const run = createCapabilityRun({
      context,
      gate: UNGATED,
      store: makeStore()
    });

    const generated = (await run.invoke("generate_image", {
      provider: "fal_ai",
      model: "flux",
      prompt: "stormy coastline",
      project_id: PROJECT_ID.slice(0, 12),
      directory: "renders/ep01"
    })) as Record<string, unknown>;
    expect(generated.asset_id).toBe("11112222333344445555666677778888");
    expect(capturedRequests[0]?.persist).toMatchObject({
      projectId: PROJECT_ID,
      directory: "renders/ep01"
    });

    const edited = (await run.invoke("edit_image", {
      provider: "fal_ai",
      model: "flux-edit",
      input_file: "asset://11112222333344445555666677778888.png",
      prompt: "add rain",
      project_id: PROJECT_ID,
      directory: "."
    })) as Record<string, unknown>;
    expect(edited.asset_id).toBe("11112222333344445555666677778888");
    expect(capturedRequests[1]?.persist).toMatchObject({
      projectId: PROJECT_ID,
      directory: ""
    });
  });

  it("refuses an unknown or unowned project_id before calling the provider", async () => {
    const runGeneration = vi.fn();
    const context = {
      userId: "user-1",
      runGeneration
    } as unknown as ProcessingContext;

    const run = createCapabilityRun({
      context,
      gate: UNGATED,
      store: makeStore()
    });

    const result = (await run.invoke("generate_image", {
      provider: "fal_ai",
      model: "flux",
      prompt: "never billed",
      project_id: "999999999999"
    })) as Record<string, unknown>;
    expect(String(result.error)).toContain("was not found");
    expect(runGeneration).not.toHaveBeenCalled();
  });

  it("refuses custom directory placement on a daemon-backed store before calling the provider", async () => {
    const runGeneration = vi.fn();
    const context = {
      userId: "user-1",
      hasModelInterface: (name: string) => name === "createAssetFromStream",
      runGeneration
    } as unknown as ProcessingContext;

    const run = createCapabilityRun({
      context,
      gate: UNGATED,
      store: makeStore()
    });

    const result = (await run.invoke("generate_image", {
      provider: "fal_ai",
      model: "flux",
      prompt: "should fail before billing",
      project_id: PROJECT_ID,
      directory: "renders/ep01"
    })) as Record<string, unknown>;
    expect(String(result.error)).toContain("daemon-backed store");
    expect(runGeneration).not.toHaveBeenCalled();
  });
});

describe("media generation signal forwarding", () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00
  ]);
  const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);

  function makeSpyContext() {
    const generationRequests: Array<Record<string, unknown>> = [];
    const audioRequests: Array<Record<string, unknown>> = [];
    const runGeneration = vi.fn(async (req: Record<string, unknown>) => {
      generationRequests.push(req);
      const signal = req.signal as AbortSignal | undefined;
      signal?.throwIfAborted();
      if (req.capability === "segment_image") {
        return {
          id: "gen-seg",
          output: [{ mask: PNG, mimeType: "image/png", label: "subject" }],
          assets: []
        };
      }
      return {
        id: String(req.id ?? "gen-1"),
        output: PNG,
        assets: [
          {
            asset_id: "11112222333344445555666677778888",
            uri: "asset://11112222333344445555666677778888.png"
          }
        ]
      };
    });
    const runGenerationWith = vi.fn(
      async (
        req: Record<string, unknown>,
        call: (provider: unknown, signal: AbortSignal) => Promise<unknown>,
        opts?: {
          finalizeOutput?: (
            output: unknown,
            assets: ReadonlyArray<{ asset_id?: string | null; uri: string }>
          ) => Promise<unknown>;
        }
      ) => {
        audioRequests.push(req);
        const signal = (req.signal as AbortSignal | undefined) ?? new AbortController().signal;
        signal.throwIfAborted();
        const output = await call(null, signal);
        const assets = [
          {
            asset_id: "22223333444455556666777788889999",
            uri: "asset://22223333444455556666777788889999.mp3"
          }
        ];
        await opts?.finalizeOutput?.(output, assets);
        return {
          id: String(req.id ?? "gen-audio"),
          output,
          assets
        };
      }
    );
    const context = {
      userId: "user-1",
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset: vi.fn(async () => ({
        id: "33334444555566667777888899990000"
      })),
      resolveAssetBytes: vi.fn(async () => ({ bytes: PNG, attempts: [] })),
      textToSpeechEncoded: vi.fn(async () => ({
        data: MP3,
        mimeType: "audio/mpeg"
      })),
      textToMusic: vi.fn(async () => ({
        data: MP3,
        mimeType: "audio/mpeg"
      })),
      runGeneration,
      runGenerationWith
    } as unknown as ProcessingContext;
    return { context, generationRequests, audioRequests, runGeneration, runGenerationWith };
  }

  it("forwards run.signal to GenerationRequest.signal on foreground media capabilities", async () => {
    const { context, generationRequests, audioRequests } = makeSpyContext();
    const controller = new AbortController();
    const run = createCapabilityRun({
      context,
      gate: UNGATED,
      signal: controller.signal
    });

    await run.invoke("generate_image", {
      provider: "fal_ai",
      model: "flux",
      prompt: "a red fox"
    });
    await run.invoke("edit_image", {
      provider: "fal_ai",
      model: "flux-edit",
      input_file: "asset://11112222333344445555666677778888.png",
      prompt: "add snow"
    });
    await run.invoke("segment_image", {
      provider: "fal_ai",
      model: "sam",
      input_file: "asset://11112222333344445555666677778888.png",
      prompt: "fox"
    });
    await run.invoke("generate_video", {
      provider: "fal_ai",
      model: "kling",
      prompt: "a fox running"
    });
    await run.invoke("animate_image", {
      provider: "fal_ai",
      model: "kling-i2v",
      input_file: "asset://11112222333344445555666677778888.png",
      prompt: "pan right"
    });
    await run.invoke("generate_video_from_references", {
      provider: "fal_ai",
      model: "kling-ref",
      reference_files: ["asset://11112222333344445555666677778888.png"],
      prompt: "walking"
    });
    await run.invoke("generate_speech", {
      provider: "openai",
      model: "tts-1",
      text: "hello world"
    });
    await run.invoke("generate_music", {
      provider: "fal_ai",
      model: "beatoven/music-generation",
      prompt: "ambient piano"
    });

    expect(generationRequests).toHaveLength(6);
    for (const req of generationRequests) {
      expect(req.signal, String(req.capability)).toBe(controller.signal);
    }
    expect(audioRequests).toHaveLength(2);
    for (const req of audioRequests) {
      expect(req.signal, String(req.capability)).toBe(controller.signal);
    }
  });

  it("does not attach per-call run.signal on background: true media generations", async () => {
    const { context, generationRequests, audioRequests } = makeSpyContext();
    const controller = new AbortController();
    const run = createCapabilityRun({
      context,
      gate: UNGATED,
      signal: controller.signal
    });

    await run.invoke("generate_image", {
      provider: "fal_ai",
      model: "flux",
      prompt: "a red fox",
      background: true
    });
    await run.invoke("edit_image", {
      provider: "fal_ai",
      model: "flux-edit",
      input_file: "asset://11112222333344445555666677778888.png",
      prompt: "add snow",
      background: true
    });
    await run.invoke("generate_video", {
      provider: "fal_ai",
      model: "kling",
      prompt: "a fox running",
      background: true
    });
    await run.invoke("animate_image", {
      provider: "fal_ai",
      model: "kling-i2v",
      input_file: "asset://11112222333344445555666677778888.png",
      prompt: "pan right",
      background: true
    });
    await run.invoke("generate_video_from_references", {
      provider: "fal_ai",
      model: "kling-ref",
      reference_files: ["asset://11112222333344445555666677778888.png"],
      prompt: "walking",
      background: true
    });
    await run.invoke("generate_speech", {
      provider: "openai",
      model: "tts-1",
      text: "hello world",
      background: true
    });
    await run.invoke("generate_music", {
      provider: "fal_ai",
      model: "beatoven/music-generation",
      prompt: "ambient piano",
      background: true
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(generationRequests).toHaveLength(5);
    for (const req of generationRequests) {
      expect(req.signal, String(req.capability)).toBeUndefined();
    }
    expect(audioRequests).toHaveLength(2);
    for (const req of audioRequests) {
      expect(req.signal, String(req.capability)).toBeUndefined();
    }
  });
});
