import { describe, it, expect, vi, afterEach } from "vitest";
import { KieProvider } from "../../src/providers/kie-provider.js";
import type {
  ExtendVideoParams,
  ImageToImageParams,
  ImageToVideoParams
} from "../../src/providers/types.js";

/**
 * Routes the KIE HTTP flow (upload → createTask → recordInfo → download) to
 * canned responses keyed by URL. Captures the createTask request bodies so
 * tests can assert the `image_urls` mapping.
 */
function mockKieFlow(uploadUrls: string[]) {
  const createdInputs: Array<Record<string, unknown>> = [];
  let uploadIdx = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("file-stream-upload")) {
      const downloadUrl = uploadUrls[uploadIdx++];
      return jsonResponse({ success: true, data: { downloadUrl } });
    }
    if (u.includes("/jobs/createTask")) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      createdInputs.push(body.input as Record<string, unknown>);
      return jsonResponse({ data: { taskId: "task-1" } });
    }
    if (u.includes("/jobs/recordInfo")) {
      return jsonResponse({
        data: {
          state: "success",
          resultJson: JSON.stringify({
            resultUrls: ["https://kie.result/out.png"]
          })
        }
      });
    }
    // Final asset download.
    return {
      ok: true,
      headers: new Headers(),
      arrayBuffer: async () => new Uint8Array([7, 7, 7]).buffer
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, createdInputs };
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("KieProvider — imageToImage", () => {
  it("uploads every image and submits them as image_urls", async () => {
    const { createdInputs } = mockKieFlow([
      "https://kie.cdn/a.png",
      "https://kie.cdn/b.png"
    ]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    const params: ImageToImageParams = {
      model: { id: "bytedance/seedream-v4-edit", name: "Seedream", provider: "kie" },
      prompt: "merge the two"
    };
    const result = await provider.imageToImage(
      [new Uint8Array([1, 2]), new Uint8Array([3, 4])],
      params
    );

    expect(result).toEqual(new Uint8Array([7, 7, 7]));
    expect(createdInputs[0].image_urls).toEqual([
      "https://kie.cdn/a.png",
      "https://kie.cdn/b.png"
    ]);
    expect(createdInputs[0].prompt).toBe("merge the two");
  });

  it("routes a single-image model to image_url (schema-based)", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/only.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    // qwen/image-to-image declares a single `image` upload (paramName image_url).
    await provider.imageToImage([new Uint8Array([1])], {
      model: { id: "qwen/image-to-image", name: "Qwen", provider: "kie" },
      prompt: "tweak"
    });

    expect(createdInputs[0].image_url).toBe("https://kie.cdn/only.png");
    expect(createdInputs[0].image_urls).toBeUndefined();
  });

  it("skips the auxiliary mask input when picking the primary image", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/src.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    // ideogram/v3-edit declares `image` (image_url) plus a `mask` (mask_url).
    await provider.imageToImage([new Uint8Array([1])], {
      model: { id: "ideogram/v3-edit", name: "Ideogram Edit", provider: "kie" },
      prompt: "edit"
    });

    expect(createdInputs[0].image_url).toBe("https://kie.cdn/src.png");
    expect(createdInputs[0].mask_url).toBeUndefined();
  });

  it("throws when no image bytes are supplied", async () => {
    mockKieFlow([]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await expect(
      provider.imageToImage([new Uint8Array()], {
        model: { id: "m", name: "m", provider: "kie" },
        prompt: "x"
      })
    ).rejects.toThrow("input image is empty");
  });
});

describe("KieProvider reference-to-video", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("maps ordered images and videos to manifest upload names", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.test/i", "https://kie.test/v1", "https://kie.test/v2"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await provider.referenceToVideo({ images: [new Uint8Array([1])], videos: [new Uint8Array([2]), new Uint8Array([3])] }, { model: { id: "minimax-h3/reference-to-video", name: "ref", provider: "kie" }, prompt: "keep", aspectRatio: "16:9", durationSeconds: 6, resolution: "2K" });
    expect(createdInputs[0]).toMatchObject({ reference_image_urls: ["https://kie.test/i"], reference_video_urls: ["https://kie.test/v1", "https://kie.test/v2"], aspect_ratio: "16:9", duration: 6 });
  });
  it("accepts one reference video because H3's minimum is clip duration", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.test/video"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await provider.referenceToVideo({ images: [], videos: [new Uint8Array([2])] }, {
      model: { id: "minimax-h3/reference-to-video", name: "ref", provider: "kie" }, prompt: "keep"
    });
    expect(createdInputs[0].reference_video_urls).toEqual(["https://kie.test/video"]);
    expect(createdInputs[0]).not.toHaveProperty("reference_image_urls");
  });

  it("rejects unsupported reference audio before any upload", async () => {
    const { fetchMock } = mockKieFlow([]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await expect(provider.referenceToVideo({ images: [new Uint8Array([1])], videos: [new Uint8Array([2]), new Uint8Array([3])] }, { model: { id: "minimax-h3/reference-to-video", name: "ref", provider: "kie" }, prompt: "x", useReferenceVideoAudio: true })).rejects.toThrow("audio");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a pre-aborted reference request before fetch", async () => {
    const { fetchMock } = mockKieFlow([]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    const controller = new AbortController();
    controller.abort();
    await expect(provider.referenceToVideo({ images: [new Uint8Array([1])], videos: [] }, { model: { id: "minimax-h3/reference-to-video", name: "ref", provider: "kie" }, prompt: "x", signal: controller.signal })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses reference audio before upload instead of dropping it", async () => {
    const { fetchMock } = mockKieFlow([]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await expect(provider.referenceToVideo({ images: [new Uint8Array([1])], videos: [], audios: [new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])] }, { model: { id: "bytedance/seedance-2", name: "seedance", provider: "kie" }, prompt: "x" })).rejects.toThrow("Kie model bytedance/seedance-2 does not support reference audio");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a reference-only model through image-to-video before fetch", async () => {
    const { fetchMock } = mockKieFlow([]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await expect(provider.imageToVideo(new Uint8Array([1]), { model: { id: "minimax-h3/reference-to-video", name: "ref", provider: "kie" }, prompt: "x" })).rejects.toThrow("image_to_video");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("KieProvider — extendVideo", () => {
  it("advertises and runs PixVerse extension from an uploaded video", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/source.mp4"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    const modelId = "pixverse-v6/extend";
    const params: ExtendVideoParams = {
      model: { id: modelId, name: "PixVerse V6 Extend", provider: "kie" },
      prompt: "Continue the camera move",
      mode: "end",
      durationSeconds: 4
    };

    expect(provider.getCapabilities()).toContain("extend_video");
    expect(
      (await provider.getAvailableVideoModels()).find(
        (model) => model.id === modelId
      )?.supportedTasks
    ).toEqual(["extend_video", "extend_video_end"]);

    const result = await provider.extendVideo(new Uint8Array([1, 2]), params);

    expect(result).toEqual(new Uint8Array([7, 7, 7]));
    expect(createdInputs[0]).toEqual({
      video_url: "https://kie.cdn/source.mp4",
      prompt: "Continue the camera move",
      duration: 4,
      quality: "720p"
    });
  });

  it("rejects unsupported direction and task-id-only extension models", async () => {
    const { fetchMock } = mockKieFlow([]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    const params: ExtendVideoParams = {
      model: {
        id: "pixverse-v6/extend",
        name: "PixVerse V6 Extend",
        provider: "kie"
      },
      prompt: "Continue",
      mode: "start",
      durationSeconds: 4
    };

    await expect(
      provider.extendVideo(new Uint8Array([1]), params)
    ).rejects.toThrow(/start extension/);
    await expect(
      provider.extendVideo(new Uint8Array([1]), {
        ...params,
        mode: "end",
        model: {
          id: "grok-imagine/extend",
          name: "Grok Extend",
          provider: "kie"
        }
      })
    ).rejects.toThrow(/extend_video/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("KieProvider — inpaint", () => {
  it("routes the source to the primary field and the mask to the mask field", async () => {
    const { createdInputs } = mockKieFlow([
      "https://kie.cdn/src.png",
      "https://kie.cdn/mask.png"
    ]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    // ideogram/v3-edit declares `image` (image_url) plus a `mask` (mask_url).
    await provider.inpaint([new Uint8Array([1])], {
      model: { id: "ideogram/v3-edit", name: "Ideogram Edit", provider: "kie" },
      prompt: "edit the region",
      mask: new Uint8Array([2])
    });

    expect(createdInputs[0].image_url).toBe("https://kie.cdn/src.png");
    expect(createdInputs[0].mask_url).toBe("https://kie.cdn/mask.png");
  });
});

describe("KieProvider — imageToVideo", () => {
  it("routes a single-frame model to image_url (schema-based)", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/frame.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    const params: ImageToVideoParams = {
      // kling/v2-1-master-image-to-video uses a single `image` (image_url).
      model: {
        id: "kling/v2-1-master-image-to-video",
        name: "Kling",
        provider: "kie"
      },
      prompt: "pan left",
      durationSeconds: 5
    };
    const result = await provider.imageToVideo(new Uint8Array([9]), params);

    expect(result).toEqual(new Uint8Array([7, 7, 7]));
    expect(createdInputs[0].image_url).toBe("https://kie.cdn/frame.png");
    expect(createdInputs[0].prompt).toBe("pan left");
    // kling declares `duration` as an enum of strings — 5s snaps to "5".
    expect(createdInputs[0].duration).toBe("5");
  });

  it("sends the end frame to the field the model declares for it", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/start.png", "https://kie.cdn/end.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await provider.imageToVideo(new Uint8Array([9]), {
      model: { id: "kling/v2-1-pro", name: "Kling", provider: "kie" },
      prompt: "transition",
      endImage: new Uint8Array([8])
    });
    expect(createdInputs[0].image_url).toBe("https://kie.cdn/start.png");
    expect(createdInputs[0].tail_image_url).toBe("https://kie.cdn/end.png");
  });

  it("refuses an end frame on a model that declares none", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/start.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });
    await expect(provider.imageToVideo(new Uint8Array([9]), {
      model: { id: "grok-imagine/image-to-video", name: "Grok", provider: "kie" },
      prompt: "transition",
      endImage: new Uint8Array([8])
    })).rejects.toThrow("Kie model grok-imagine/image-to-video takes no end frame");
    expect(createdInputs).toHaveLength(0);
  });

  it("snaps a durationSeconds request to the nearest declared enum value", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/frame.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    // kling declares duration enum ["5","10"]; 7s is closer to 5.
    await provider.imageToVideo(new Uint8Array([9]), {
      model: {
        id: "kling/v2-1-master-image-to-video",
        name: "Kling",
        provider: "kie"
      },
      prompt: "pan",
      durationSeconds: 7
    });

    expect(createdInputs[0].duration).toBe("5");
  });

  // The failure the trailer graph hit. `nodetool.video.ImageToVideo` treats
  // `prompt` as optional because Veo 3.1 does, so the same node pointed at
  // Kling sent a blank one and Kie answered `500 This field is required` —
  // naming neither the field nor the node. Refuse it here instead, before the
  // generation task is created.
  it("refuses a blank prompt a model declares required, naming both", async () => {
    mockKieFlow(["https://kie.cdn/frame.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    const call = provider.imageToVideo(new Uint8Array([9]), {
      model: {
        id: "kling-2.6/image-to-video",
        name: "Kling 2.6",
        provider: "kie"
      },
      prompt: ""
    });

    await expect(call).rejects.toThrow("prompt");
    await expect(call).rejects.toThrow("kling-2.6/image-to-video");
  });

  it("lets the same model through once the prompt is set", async () => {
    const { createdInputs } = mockKieFlow(["https://kie.cdn/frame.png"]);
    const provider = new KieProvider({ KIE_API_KEY: "k" });

    await provider.imageToVideo(new Uint8Array([9]), {
      model: {
        id: "kling-2.6/image-to-video",
        name: "Kling 2.6",
        provider: "kie"
      },
      prompt: "the bridge buckles as the car clears the gap"
    });

    expect(createdInputs[0].prompt).toBe(
      "the bridge buckles as the car clears the gap"
    );
  });
});

describe("KieProvider — TTS", () => {
  it("discovers TTS models from the manifest", async () => {
    const p = new KieProvider({ KIE_API_KEY: "k" });
    const models = await p.getAvailableTTSModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.provider === "kie")).toBe(true);
  });

  it("does not stream PCM (uses the encoded path)", () => {
    expect(
      new KieProvider({ KIE_API_KEY: "k" }).supportsStreamingTextToSpeech()
    ).toBe(false);
  });

  it("textToSpeechEncoded runs the job flow and returns the audio bytes", async () => {
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    const created: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/jobs/createTask")) {
        created.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>
        );
        return jsonResponse({ data: { taskId: "t1" } });
      }
      if (u.includes("/jobs/recordInfo")) {
        return jsonResponse({
          data: {
            state: "success",
            resultJson: JSON.stringify({
              resultUrls: ["https://kie.result/out.mp3"]
            })
          }
        });
      }
      return {
        ok: true,
        headers: new Headers(),
        arrayBuffer: async () => mp3.buffer
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const p = new KieProvider({ KIE_API_KEY: "k" });
    const result = await p.textToSpeechEncoded({
      text: "hello",
      model: "elevenlabs/text-to-speech-multilingual-v2",
      voice: "James"
    });
    expect(result?.mimeType).toBe("audio/mpeg");
    expect(result?.data).toEqual(mp3);
    expect((created[0].input as Record<string, unknown>).text).toBe("hello");
    expect((created[0].input as Record<string, unknown>).voice).toBe("James");
  });

  it("textToSpeechEncoded shapes the voice for each KIE speech model", async () => {
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    const created: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/jobs/createTask")) {
          created.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return jsonResponse({ data: { taskId: "t1" } });
        }
        if (u.includes("/jobs/recordInfo")) {
          return jsonResponse({
            data: {
              state: "success",
              resultJson: JSON.stringify({ resultUrls: ["https://kie.result/out.mp3"] })
            }
          });
        }
        return {
          ok: true,
          headers: new Headers(),
          arrayBuffer: async () => mp3.buffer
        } as unknown as Response;
      })
    );
    const p = new KieProvider({ KIE_API_KEY: "k" });
    const inputFor = async (model: string, voice: string) => {
      created.length = 0;
      await p.textToSpeechEncoded({ text: "hello", model, voice });
      return created[0].input as Record<string, unknown>;
    };

    // Any ElevenLabs voice id passes, listed or not.
    expect(
      (await inputFor("elevenlabs/text-to-speech-turbo-2-5", "myClonedVoiceId01"))
        .voice
    ).toBe("myClonedVoiceId01");
    // A NodeTool voice name becomes its ElevenLabs id.
    expect(
      (await inputFor("elevenlabs/text-to-speech-turbo-2-5", "Elara")).voice
    ).toBe("WQP7cQUF5aAS6Axh5yaa");
    // The dialogue model takes one turn carrying the voice.
    expect(await inputFor("elevenlabs/text-to-dialogue-v3", "myClonedVoiceId01")).toEqual({
      dialogue: [{ text: "hello", voice: "myClonedVoiceId01" }]
    });
    // Gemini TTS takes a speaker list and dialogue turns.
    expect(await inputFor("google/gemini-3-8-flash-tts", "Kore")).toEqual({
      speakers: [{ speaker_id: "Speaker 1", voice_name: "Kore" }],
      dialogue_turns: [{ speaker_id: "Speaker 1", text: "hello" }]
    });
  });

  it("lists the NodeTool ElevenLabs voices on KIE ElevenLabs models", async () => {
    const p = new KieProvider({ KIE_API_KEY: "k" });
    const models = await p.getAvailableTTSModels();
    const turbo = models.find((m) => m.id === "elevenlabs/text-to-speech-turbo-2-5");
    expect(turbo?.voices?.[0]).toBe("Alicia");
    expect(turbo?.voices).toContain("Elara");
    expect(turbo?.voices).toContain("EkK5I93UQWFDigLMpZcX");
  });
});
