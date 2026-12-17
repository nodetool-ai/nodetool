/**
 * handleMediaGenerationMessage: the image / video / audio / image_edit /
 * image_to_video / reference_to_video routes a `chat_message` with a
 * `media_generation` payload takes, their refusal branches, cancellation, and
 * the provider-failure catch.
 *
 * Assets are written through the real file storage adapter into a temp
 * directory (ASSET_FOLDER), so no module is mocked.
 */
import { createRequire } from "node:module";
import { createCatalog } from "@nodetool-ai/presets";
import { describe, it, expect, beforeEach, beforeAll, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initTestDb, Message, Prediction } from "@nodetool-ai/models";
import { noMediaModelSelectedMessage } from "@nodetool-ai/protocol";
import {
  makeChatTurnHarness,
  fakeProvider,
  type ChatTurnHarness
} from "./chat-turn-test-harness.js";

beforeAll(() => {
  // The lazily-created asset adapter must land in a scratch dir, not the
  // user's data dir. Set before anything touches storage in this worker.
  process.env.ASSET_FOLDER = mkdtempSync(join(tmpdir(), "chat-turn-media-"));
});

const dollyIn = createCatalog(
  createRequire(import.meta.url)("@nodetool-ai/presets/preset-catalog.json")
).getPreset("camera.dolly-in");
/** The shipped dolly-in fragment for a family, so retuning the catalogue does not break these tests. */
function dollyInFragment(family: "default" | "kling" | "seedance"): string {
  const fragment = dollyIn?.prompt[family];
  if (typeof fragment !== "string") {
    throw new Error(`camera.dolly-in has no string ${family} fragment`);
  }
  return fragment;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function mediaTurn(
  threadId: string,
  mediaGeneration: Record<string, unknown>,
  content = "a red fox in snow"
): Record<string, unknown> {
  return {
    thread_id: threadId,
    content,
    media_generation: mediaGeneration
  };
}

function assistantFrames(
  harness: ChatTurnHarness
): Array<Record<string, unknown>> {
  return harness.session
    .messagesOfType("message")
    .filter((m) => m.role === "assistant");
}

function expectReplyBeforeDone(harness: ChatTurnHarness): void {
  const frames = harness.session.messages;
  const reply = frames.findLastIndex(
    (frame) => frame.type === "message" && frame.role === "assistant"
  );
  const done = frames.findIndex(
    (frame) => frame.type === "chunk" && frame.done === true
  );
  expect(reply).toBeGreaterThanOrEqual(0);
  expect(done).toBeGreaterThan(reply);
}

describe("media generation refusals", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("refuses a media turn with no model selected", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-nomodel", { mode: "image" })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(err.message).toBe(noMediaModelSelectedMessage("image"));
    expect(assistantFrames(harness)).toHaveLength(0);
  });

  it("refuses an empty prompt", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn(
        "t-media-noprompt",
        { mode: "image", provider: "mock", model: "img-1" },
        ""
      )
    );
    const [err] = harness.session.messagesOfType("error");
    expect(err.message).toBe("Please enter a prompt");
  });

  it("names an unsupported mode instead of running it", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-unknown", {
        mode: "hologram",
        provider: "mock",
        model: "img-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(String(err.message)).toContain('"hologram" is not yet supported');
  });

  it("reports a provider failure as a generation error", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToImages: async () => {
              throw new Error("model melted");
            }
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-fail", {
        mode: "image",
        provider: "mock",
        model: "img-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(err.message).toBe("Generation failed: model melted");
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    expect(assistant.content).toBe("Generation failed: model melted");
    expect(assistant.provider).toBe("mock");
    expect(assistant.model).toBe("img-1");
    expect((assistant.media_generation as Record<string, unknown>).mode).toBe(
      "image"
    );
    expect(
      harness.session.messagesOfType("chunk").filter((chunk) => chunk.done)
    ).toHaveLength(1);
  });

  it("persists setup failures with media correlation", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () => {
          throw new Error("provider setup failed");
        }
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-setup-fail", {
        mode: "image",
        provider: "mock",
        model: "img-setup"
      })
    );
    expect(harness.session.messagesOfType("error")[0].message).toBe(
      "Generation failed: provider setup failed"
    );
    const [rows] = await Message.paginate("t-media-setup-fail", {
      limit: 10
    });
    const assistant = rows.find((row) => row.role === "assistant");
    expect(assistant?.provider).toBe("mock");
    expect(assistant?.model).toBe("img-setup");
    expect(assistant?.media_generation?.mode).toBe("image");
    expect(
      harness.session.messagesOfType("chunk").filter((chunk) => chunk.done)
    ).toHaveLength(1);
  });
});

describe("image generation", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("stores each variation as an asset and answers with asset references", async () => {
    let requestedVariations = 0;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToImages: async (_params, variations) => {
              requestedVariations = Number(variations);
              return [PNG, PNG];
            }
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-img", {
        mode: "image",
        provider: "mock",
        model: "img-1",
        variations: 99,
        width: 512,
        height: 512
      })
    );

    // The variation count is clamped to 8.
    expect(requestedVariations).toBe(8);
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const content = assistant.content as Array<Record<string, unknown>>;
    expect(content).toHaveLength(2);
    for (const block of content) {
      expect(block.type).toBe("image_url");
      const image = block.image as Record<string, unknown>;
      expect(typeof image.asset_id).toBe("string");
      // Raw bytes never ride the frame.
      expect(image.data).toBeUndefined();
    }
    // Progress chunk before, done chunk after.
    const chunks = harness.session.messagesOfType("chunk");
    expect(chunks[0].done).toBe(false);
    expect(
      (chunks[0].content_metadata as Record<string, unknown>).media_generation
    ).toBeDefined();
    expect(chunks[chunks.length - 1].done).toBe(true);
    // Persisted for the next turn.
    const [rows] = await Message.paginate("t-media-img", { limit: 10 });
    expect(rows.some((m) => m.role === "assistant")).toBe(true);
  });

  it("routes through imageToImages when an entity carries reference images", async () => {
    let calledWith: Uint8Array[] | null = null;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToImages: async (images) => {
              calledWith = images as Uint8Array[];
              return [PNG];
            }
          })
      },
      deps: {
        resolveEntityReferenceImages: async () => [PNG]
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-entity", {
        mode: "image",
        provider: "mock",
        model: "img-1"
      })
    );
    expect(calledWith).toHaveLength(1);
    expect(assistantFrames(harness)).toHaveLength(1);
  });

  it("stops persisting when the turn is cancelled mid-generation", async () => {
    const controller = new AbortController();
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToImages: async () => {
              // Stop lands while the provider is still working.
              controller.abort();
              return [PNG];
            }
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-cancel", {
        mode: "image",
        provider: "mock",
        model: "img-1"
      }),
      undefined,
      controller.signal
    );
    // No done chunk, no assistant message, nothing persisted beyond the user row.
    expect(
      harness.session.messagesOfType("chunk").filter((c) => c.done === true)
    ).toHaveLength(0);
    expect(assistantFrames(harness)).toHaveLength(0);
    const [rows] = await Message.paginate("t-media-cancel", { limit: 10 });
    expect(rows.filter((m) => m.role === "assistant")).toHaveLength(0);
  });
});

describe("video generation", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("uses text-to-video when no source image is attached", async () => {
    let textToVideoCalled = false;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToVideo: async () => {
              textToVideoCalled = true;
              return PNG;
            }
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-vid", {
        mode: "video",
        provider: "mock",
        model: "vid-1",
        aspect_ratio: "16:9",
        resolution: "720p",
        duration: 5
      })
    );
    expect(textToVideoCalled).toBe(true);
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect(block.type).toBe("video");
    const video = block.video as Record<string, unknown>;
    expect(video.format).toBe("mp4");
    expect(video.duration).toBe(5);
    expect(typeof video.asset_id).toBe("string");
  });

  it("routes to image-to-video when the message carries a source image", async () => {
    let i2vCalled = false;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToVideo: async () => {
              i2vCalled = true;
              return PNG;
            },
            textToVideo: async () => {
              throw new Error("must not fall back to text-to-video");
            }
          })
      },
      deps: {
        resolveSourceImageBytes: async () => PNG
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-i2v", {
        mode: "video",
        provider: "mock",
        model: "vid-1"
      })
    );
    expect(i2vCalled).toBe(true);
    expect(assistantFrames(harness)).toHaveLength(1);
  });
});

describe("image_edit and image_to_video", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("refuses image_edit without a source image", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-edit-nosrc", {
        mode: "image_edit",
        provider: "mock",
        model: "img-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(String(err.message)).toContain("A source image is required");
  });

  it("refuses a zero-length source image the same way", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) },
      deps: { resolveSourceImageBytes: async () => new Uint8Array(0) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-edit-empty", {
        mode: "image_edit",
        provider: "mock",
        model: "img-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(String(err.message)).toContain("A source image is required");
  });

  it("edits against the source image plus entity references", async () => {
    let sources: Uint8Array[] | null = null;
    const entityBytes = new Uint8Array([1, 2, 3]);
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToImages: async (images) => {
              sources = images as Uint8Array[];
              return [PNG];
            }
          })
      },
      deps: {
        resolveSourceImageBytes: async () => PNG,
        resolveEntityReferenceImages: async () => [entityBytes]
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-edit", {
        mode: "image_edit",
        provider: "mock",
        model: "img-1",
        strength: 0.6,
        num_inference_steps: 12
      })
    );
    expect(sources).toEqual([PNG, entityBytes]);
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const content = assistant.content as Array<Record<string, unknown>>;
    expect(content[0].type).toBe("image_url");
  });

  it("animates a source image with image_to_video", async () => {
    let i2vCalled = false;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToVideo: async () => {
              i2vCalled = true;
              return PNG;
            }
          })
      },
      deps: { resolveSourceImageBytes: async () => PNG }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-i2v2", {
        mode: "image_to_video",
        provider: "mock",
        model: "vid-1",
        duration: 3
      })
    );
    expect(i2vCalled).toBe(true);
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect(block.type).toBe("video");
    expect((block.video as Record<string, unknown>).duration).toBe(3);
  });

  it("forwards all attached images plus entity references in image_edit mode", async () => {
    let sources: Uint8Array[] | null = null;
    const secondImage = new Uint8Array([4, 5, 6]);
    const entityBytes = new Uint8Array([7, 8, 9]);
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToImages: async (images) => {
              sources = images as Uint8Array[];
              return [PNG];
            }
          })
      },
      deps: {
        resolveReferenceMediaBytes: async () => ({
          images: [PNG, secondImage],
          videos: []
        }),
        resolveEntityReferenceImages: async () => [entityBytes]
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-edit-multi", {
        mode: "image_edit",
        provider: "mock",
        model: "nano-banana-3"
      })
    );
    expect(sources).toEqual([PNG, secondImage, entityBytes]);
  });

  it("forwards attached reference images in image mode through imageToImages", async () => {
    let sources: Uint8Array[] | null = null;
    const refA = new Uint8Array([2, 3, 4]);
    const refB = new Uint8Array([5, 6, 7]);
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToImages: async (images) => {
              sources = images as Uint8Array[];
              return [PNG];
            }
          })
      },
      deps: {
        resolveReferenceMediaBytes: async () => ({
          images: [refA, refB],
          videos: []
        })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-image-refs", {
        mode: "image",
        provider: "mock",
        model: "nano-banana-3"
      })
    );
    expect(sources).toEqual([refA, refB]);
  });

  it("forwards entity reference images in video and image_to_video modes", async () => {
    const entityBytes = new Uint8Array([11, 22, 33]);
    const seenVideoRefs: Array<unknown> = [];
    const entityResolver = () => ({
      getAssetInfo: async (id: string) =>
        id === "fox"
          ? {
              id: "fox",
              name: "fox.png",
              content_type: "image/png",
              metadata: {
                nodetool_entity: {
                  kind: "character",
                  name: "Fox",
                  descriptor: "red fox"
                }
              }
            }
          : null
    });

    const t2vHarness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToVideo: async (params: { references?: unknown }) => {
              seenVideoRefs.push(params.references);
              return PNG;
            }
          })
      },
      deps: {
        entityRefResolver: entityResolver,
        resolveEntityReferenceImages: async () => [entityBytes]
      }
    });
    await t2vHarness.handler.handleChatMessage(
      mediaTurn(
        "t-media-vid-entity",
        { mode: "video", provider: "mock", model: "veo-3.1-fast" },
        "entity://fox runs"
      )
    );

    const i2vHarness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            imageToVideo: async (
              _img: Uint8Array,
              params: { references?: unknown }
            ) => {
              seenVideoRefs.push(params.references);
              return PNG;
            }
          })
      },
      deps: {
        entityRefResolver: entityResolver,
        resolveSourceImageBytes: async () => PNG,
        resolveEntityReferenceImages: async () => [entityBytes]
      }
    });
    await i2vHarness.handler.handleChatMessage(
      mediaTurn(
        "t-media-i2v-entity",
        { mode: "image_to_video", provider: "mock", model: "veo-3.1-fast" },
        "entity://fox leaps"
      )
    );

    expect(seenVideoRefs).toEqual([
      [{ name: "Fox", image: entityBytes }],
      [{ name: "Fox", image: entityBytes }]
    ]);
  });
});

describe("audio generation", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("prefers the provider's encoded audio and keeps its mime type", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToSpeechEncoded: async () => ({
              data: new Uint8Array([1, 2, 3]),
              mimeType: "audio/mpeg"
            })
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-audio-enc", {
        mode: "audio",
        provider: "mock",
        model: "tts-1",
        voice: "alloy",
        // Requesting wav while the provider returns mp3 exercises the
        // native-format fallback warning path.
        audio_format: "wav"
      })
    );
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect(block.type).toBe("audio");
    expect((block.audio as Record<string, unknown>).mimeType).toBe(
      "audio/mpeg"
    );
  });

  it("wraps streamed PCM into a WAV container when nothing encoded exists", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToSpeechEncoded: async () => null,
            textToSpeech: async function* () {
              yield {
                samples: new Int16Array([0, 1000, -1000]),
                sampleRate: 16000
              };
              yield { samples: new Int16Array([500, -500]) };
            }
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-audio-pcm", {
        mode: "audio",
        provider: "mock",
        model: "tts-1"
      })
    );
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect((block.audio as Record<string, unknown>).mimeType).toBe("audio/wav");
  });

  it("returns raw PCM when the client asked for pcm", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToSpeechEncoded: async () => null,
            textToSpeech: async function* () {
              yield { samples: new Int16Array([1, 2, 3]), sampleRate: 24000 };
            }
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-audio-raw", {
        mode: "audio",
        provider: "mock",
        model: "tts-1",
        audio_format: "pcm"
      })
    );
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect((block.audio as Record<string, unknown>).mimeType).toBe("audio/pcm");
  });
});

describe("music generation", () => {
  beforeEach(() => {
    initTestDb();
  });
  it("sends a music prompt to the provider and returns native audio", async () => {
    const textToMusic = vi.fn(async () => ({
      data: new Uint8Array([1, 2, 3, 4]),
      mimeType: "audio/mpeg"
    }));
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({ textToMusic }) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn(
        "t-music",
        { mode: "music", provider: "mock", model: "music-1", duration: 60 },
        "Warm ambient piano"
      )
    );
    expect(harness.session.messagesOfType("error")).toHaveLength(0);
    expect(textToMusic).toHaveBeenCalledWith({
      model: { id: "music-1", name: "music-1", provider: "mock" },
      prompt: "Warm ambient piano",
      durationSeconds: 60
    });
    expect(assistantFrames(harness)).toHaveLength(1);
    expect(assistantFrames(harness)[0].content).toEqual([
      expect.objectContaining({
        type: "audio",
        audio: expect.objectContaining({
          type: "audio",
          mimeType: "audio/mpeg",
          asset_id: expect.any(String)
        })
      })
    ]);
  });
  it("reports empty music output without sending an audio reply", async () => {
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            textToMusic: async () => ({
              data: new Uint8Array(),
              mimeType: "audio/mpeg"
            })
          })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-music-empty", {
        mode: "music",
        provider: "mock",
        model: "music-1"
      })
    );
    expect(harness.session.messagesOfType("error")[0].message).toBe(
      "Generation failed: Provider returned no audio data"
    );
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    expect(assistant.provider).toBe("mock");
    expect(assistant.model).toBe("music-1");
    expect((assistant.media_generation as Record<string, unknown>).mode).toBe(
      "music"
    );
  });
});

describe("reference_to_video", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("refuses a turn with no reference attached", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-r2v-empty", {
        mode: "reference_to_video",
        provider: "mock",
        model: "vid-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(String(err.message)).toContain("at least one reference");
    expect(assistantFrames(harness)).toHaveLength(0);
  });

  it("passes every attached image and video, plus entity references", async () => {
    const imageA = new Uint8Array([1, 1, 1]);
    const imageB = new Uint8Array([2, 2, 2]);
    const clip = new Uint8Array([3, 3, 3]);
    const entityImage = new Uint8Array([4, 4, 4]);
    let inputs: { images: Uint8Array[]; videos: Uint8Array[] } | null = null;
    let params: Record<string, unknown> | null = null;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            referenceToVideo: async (i, p) => {
              inputs = i as { images: Uint8Array[]; videos: Uint8Array[] };
              params = p as Record<string, unknown>;
              return PNG;
            },
            textToVideo: async () => {
              throw new Error("must not fall back to text-to-video");
            }
          })
      },
      deps: {
        resolveReferenceMediaBytes: async () => ({
          images: [imageA, imageB],
          videos: [clip]
        }),
        resolveEntityReferenceImages: async () => [entityImage]
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-r2v", {
        mode: "reference_to_video",
        provider: "mock",
        model: "vid-1",
        duration: 6,
        aspect_ratio: "9:16",
        use_reference_video_audio: true
      })
    );
    expect(inputs).toEqual({
      images: [imageA, imageB, entityImage],
      videos: [clip]
    });
    expect(params?.durationSeconds).toBe(6);
    expect(params?.aspectRatio).toBe("9:16");
    expect(params?.useReferenceVideoAudio).toBe(true);
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect(block.type).toBe("video");
    expect((block.video as Record<string, unknown>).duration).toBe(6);
  });

  it("states nothing about reference audio when the composer left it off", async () => {
    let params: Record<string, unknown> | null = null;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            referenceToVideo: async (_i, p) => {
              params = p as Record<string, unknown>;
              return PNG;
            }
          })
      },
      deps: {
        resolveReferenceMediaBytes: async () => ({
          images: [],
          videos: [new Uint8Array([7, 7])]
        })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-r2v-audio-off", {
        mode: "reference_to_video",
        provider: "mock",
        model: "vid-1",
        use_reference_video_audio: null
      })
    );
    expect(params?.useReferenceVideoAudio).toBeUndefined();
    expect(assistantFrames(harness)).toHaveLength(1);
  });
});

describe("retake and extend", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("refuses retake without an attached video", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) },
      deps: {
        resolveReferenceMediaBytes: async () => ({ images: [PNG], videos: [] })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-retake-empty", {
        mode: "retake",
        provider: "mock",
        model: "v2v-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(String(err.message)).toContain("Retake needs a video");
    expect(assistantFrames(harness)).toHaveLength(0);
  });

  it("retakes the attached clip, steered by the attached images", async () => {
    const clip = new Uint8Array([3, 3, 3]);
    const image = new Uint8Array([1, 1, 1]);
    let source: Uint8Array | null = null;
    let params: Record<string, unknown> | null = null;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            videoToVideo: async (v, p) => {
              source = v as Uint8Array;
              params = p as Record<string, unknown>;
              return PNG;
            }
          })
      },
      deps: {
        resolveReferenceMediaBytes: async () => ({
          images: [image],
          videos: [clip]
        })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn(
        "t-media-retake",
        { mode: "retake", provider: "mock", model: "v2v-1" },
        "make it night"
      )
    );
    expect(source).toEqual(clip);
    expect(params?.prompt).toBe("make it night");
    expect(params?.referenceImages).toEqual([image]);
    expect((params?.model as Record<string, unknown>).id).toBe("v2v-1");
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    const [block] = assistant.content as Array<Record<string, unknown>>;
    expect(block.type).toBe("video");
  });

  it("refuses extend without an attached video", async () => {
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({}) },
      deps: {
        resolveReferenceMediaBytes: async () => ({ images: [], videos: [] })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-media-extend-empty", {
        mode: "extend",
        provider: "mock",
        model: "ext-1"
      })
    );
    const [err] = harness.session.messagesOfType("error");
    expect(String(err.message)).toContain("Extend needs a video");
  });

  it("extends the attached clip at the chosen end by the chosen seconds", async () => {
    const clip = new Uint8Array([3, 3, 3]);
    let source: Uint8Array | null = null;
    let params: Record<string, unknown> | null = null;
    const harness = makeChatTurnHarness({
      session: {
        resolveProvider: async () =>
          fakeProvider({
            extendVideo: async (v, p) => {
              source = v as Uint8Array;
              params = p as Record<string, unknown>;
              return PNG;
            }
          })
      },
      deps: {
        resolveReferenceMediaBytes: async () => ({ images: [], videos: [clip] })
      }
    });
    await harness.handler.handleChatMessage(
      mediaTurn(
        "t-media-extend",
        {
          mode: "extend",
          provider: "mock",
          model: "ext-1",
          extend_direction: "start",
          duration: 5
        },
        "the fox walks in from the left"
      )
    );
    expect(source).toEqual(clip);
    expect(params?.mode).toBe("start");
    expect(params?.durationSeconds).toBe(5);
    expect(params?.prompt).toBe("the fox walks in from the left");
    const [assistant] = assistantFrames(harness);
    expectReplyBeforeDone(harness);
    expect(
      (assistant.content as Array<Record<string, unknown>>)[0].type
    ).toBe("video");
  });
});


describe("chat media presets", () => {
  beforeEach(() => {
    initTestDb();
  });
  it.each([
    "fal-ai/kling-video/v3/pro/text-to-video",
    "dreamina_seedance_45_pro"
  ])("compiles for %s and persists provenance", async (model) => {
    const textToVideo = vi.fn(async () => PNG);
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({ textToVideo }) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-presets", {
        mode: "video",
        provider: "mock",
        model,
        preset_ids: ["camera.dolly-in"]
      })
    );
    expect(textToVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: `a red fox in snow ${dollyInFragment(
          model.includes("kling") ? "kling" : "seedance"
        )}`
      })
    );
    const [rows] = await Prediction.paginate(
      harness.session.requireUserId(),
      {}
    );
    expect(rows[0].preset_ids).toEqual(["camera.dolly-in"]);
    expect(rows[0].preset_warnings).toEqual([]);
  });
  it.each([
    [["camera.missing"], "Unknown preset: camera.missing"],
    [
      ["camera.dolly-in", "camera.orbit"],
      "Presets camera.dolly-in and camera.orbit cannot combine"
    ],
    [
      ["camera.dolly-in", "camera.orbit", "camera.crane-up", "camera.dolly-in"],
      "Too big"
    ]
  ])("rejects invalid chat stack %j", async (preset_ids, message) => {
    const textToVideo = vi.fn(async () => PNG);
    const harness = makeChatTurnHarness({
      session: { resolveProvider: async () => fakeProvider({ textToVideo }) }
    });
    await harness.handler.handleChatMessage(
      mediaTurn("t-bad-presets", {
        mode: "video",
        provider: "mock",
        model: "video",
        preset_ids
      })
    );
    expect(harness.session.messagesOfType("error")[0].message).toContain(
      message
    );
    expect(textToVideo).not.toHaveBeenCalled();
  });
});
