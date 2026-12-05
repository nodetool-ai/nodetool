import { describe, expect, it, vi } from "vitest";
import {
  fitMaiImageSize,
  maiHosts,
  maiVoiceSsml
} from "../../src/providers/azure-mai.js";
import { AzureOpenAIProvider } from "../../src/providers/azure-openai-provider.js";
import type { ImageModel } from "../../src/providers/types.js";

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");

function provider(
  fetchFn: typeof fetch,
  overrides: Record<string, string> = {}
): AzureOpenAIProvider {
  return new AzureOpenAIProvider(
    {
      AZURE_OPENAI_API_KEY: "foundry-key",
      AZURE_OPENAI_ENDPOINT: "https://res.openai.azure.com/openai/v1",
      AZURE_OPENAI_DEPLOYMENTS:
        "MAI-Image-2.7, painter=MAI-Image-2.5, MAI-Transcribe-2.5, MAI-Voice-2.1-Flash, gpt-image-2",
      AZURE_SPEECH_REGION: "eastus",
      ...overrides
    },
    { fetchFn }
  );
}

function captured(mock: ReturnType<typeof vi.fn>, call = 0): { url: string; init: RequestInit; headers: Headers } {
  const [input, init] = mock.mock.calls[call] as [RequestInfo | URL, RequestInit];
  return {
    url: input instanceof Request ? input.url : String(input),
    init,
    headers: new Headers(init.headers)
  };
}

const imageModel = (id: string): ImageModel => ({ id, name: id, provider: "azure_openai" });

describe("maiHosts", () => {
  it.each([
    "https://res.openai.azure.com",
    "https://res.services.ai.azure.com",
    "https://RES.cognitiveservices.azure.com"
  ])("derives the resource hosts from %s", (root) => {
    expect(maiHosts(root)).toEqual({
      images: "https://res.services.ai.azure.com",
      speech: "https://res.cognitiveservices.azure.com"
    });
  });

  it("uses an unknown host as given", () => {
    expect(maiHosts("https://gateway.example.com/azure")).toEqual({
      images: "https://gateway.example.com/azure",
      speech: "https://gateway.example.com/azure"
    });
  });
});

describe("fitMaiImageSize", () => {
  it("returns null when no size is requested", () => {
    expect(fitMaiImageSize("MAI-Image-2.7", undefined, 1024)).toBeNull();
  });

  it("raises a small size to the 768 minimum side", () => {
    expect(fitMaiImageSize("MAI-Image-2.7", 512, 512)).toEqual({ width: 768, height: 768 });
  });

  it("shrinks a size over the pixel budget and keeps the aspect ratio", () => {
    const fitted = fitMaiImageSize("MAI-Image-2.7", 2048, 2048)!;
    expect(fitted.width * fitted.height).toBeLessThanOrEqual(2_359_296);
    expect(fitted.width).toBe(fitted.height);
    const small = fitMaiImageSize("MAI-Image-2.5", 1536, 1024)!;
    expect(small.width * small.height).toBeLessThanOrEqual(1_048_576);
    expect(small.width).toBeGreaterThan(small.height);
  });
});

describe("maiVoiceSsml", () => {
  it("names the voice with the model suffix, escapes text and maps speed", () => {
    const ssml = maiVoiceSsml({ text: "Tom & <Jerry>", model: "MAI-Voice-2.1", voice: "de-DE-Mia", speed: 1.5 });
    expect(ssml).toContain('xml:lang="de-DE"');
    expect(ssml).toContain('<voice name="de-DE-Mia:MAI-Voice-2.1">');
    expect(ssml).toContain('<prosody rate="+50%">Tom &amp; &lt;Jerry&gt;</prosody>');
  });

  it("defaults to en-US-Harper without a prosody tag at normal speed", () => {
    const ssml = maiVoiceSsml({ text: "Hi", model: "MAI-Voice-2.1-Flash" });
    expect(ssml).toContain('<voice name="en-US-Harper:MAI-Voice-2.1-Flash">Hi</voice>');
    expect(ssml).not.toContain("prosody");
  });
});

describe("AzureOpenAIProvider MAI models", () => {
  it("classifies MAI deployments and offers MAI voices", async () => {
    const p = provider(vi.fn() as unknown as typeof fetch);
    expect((await p.getAvailableImageModels()).map((m) => m.id)).toEqual(["MAI-Image-2.7", "painter", "gpt-image-2"]);
    expect((await p.getAvailableASRModels()).map((m) => m.id)).toEqual(["MAI-Transcribe-2.5"]);
    const [voiceModel] = await p.getAvailableTTSModels();
    expect(voiceModel.id).toBe("MAI-Voice-2.1-Flash");
    expect(voiceModel.voices).toContain("en-US-Harper");
    expect(voiceModel.voices).not.toContain("alloy");
  });

  it("generates an image through the MAI route with a fitted size", async () => {
    const fetchFn = vi.fn(async () => Response.json({ data: [{ b64_json: PNG_B64 }] }));
    const p = provider(fetchFn as unknown as typeof fetch);
    const bytes = await p.textToImage({
      model: imageModel("MAI-Image-2.7"),
      prompt: "a robot",
      negativePrompt: "text",
      width: 512,
      height: 512
    });
    expect(Array.from(bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const { url, init, headers } = captured(fetchFn);
    expect(url).toBe("https://res.services.ai.azure.com/mai/v1/images/generations");
    expect(headers.get("api-key")).toBe("foundry-key");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "MAI-Image-2.7",
      prompt: "a robot\n\nDo not include: text",
      width: 768,
      height: 768
    });
  });

  it("routes a mapped deployment by its underlying MAI model", async () => {
    const fetchFn = vi.fn(async () => Response.json({ data: [{ b64_json: PNG_B64 }] }));
    const p = provider(fetchFn as unknown as typeof fetch);
    await p.textToImage({ model: imageModel("painter"), prompt: "a cat", width: 2048, height: 2048 });
    const body = JSON.parse(String(captured(fetchFn).init.body)) as { model: string; width: number; height: number };
    expect(body.model).toBe("painter");
    expect(body.width * body.height).toBeLessThanOrEqual(1_048_576);
  });

  it("edits images as repeated multipart image fields", async () => {
    const fetchFn = vi.fn(async () => Response.json({ data: [{ b64_json: PNG_B64 }] }));
    const p = provider(fetchFn as unknown as typeof fetch);
    await p.imageToImage([new Uint8Array([1]), new Uint8Array([2])], {
      model: imageModel("MAI-Image-2.7"),
      prompt: "combine them"
    });
    const { url, init } = captured(fetchFn);
    expect(url).toBe("https://res.services.ai.azure.com/mai/v1/images/edits");
    const form = init.body as FormData;
    expect(form.get("model")).toBe("MAI-Image-2.7");
    expect(form.get("prompt")).toBe("combine them");
    expect(form.getAll("image")).toHaveLength(2);
  });

  it("refuses more than five edit sources and any mask", async () => {
    const fetchFn = vi.fn();
    const p = provider(fetchFn as unknown as typeof fetch);
    const six = Array.from({ length: 6 }, () => new Uint8Array([1]));
    await expect(
      p.imageToImage(six, { model: imageModel("MAI-Image-2.7"), prompt: "x" })
    ).rejects.toThrow("at most 5");
    await expect(
      p.inpaint([new Uint8Array([1])], { model: imageModel("MAI-Image-2.7"), prompt: "x", mask: new Uint8Array([1]) })
    ).rejects.toThrow("do not take a mask");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("surfaces the service error message", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ error: { message: "Invalid dimensions" } }, { status: 400 })
    );
    const p = provider(fetchFn as unknown as typeof fetch);
    await expect(p.textToImage({ model: imageModel("MAI-Image-2.7"), prompt: "x" })).rejects.toThrow(
      "MAI image generation failed (400): Invalid dimensions"
    );
  });

  it("keeps OpenAI image deployments on the OpenAI route", async () => {
    const fetchFn = vi.fn(async () => Response.json({ created: 0, data: [{ b64_json: PNG_B64 }] }));
    const p = provider(fetchFn as unknown as typeof fetch);
    await p.textToImage({ model: imageModel("gpt-image-2"), prompt: "x" });
    expect(captured(fetchFn).url).toBe("https://res.openai.azure.com/openai/v1/images/generations");
  });

  it("transcribes through the Speech API with the MAI model, locale, phrases and word timestamps", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({
        durationMilliseconds: 2000,
        combinedPhrases: [{ text: "Hello Contoso" }],
        phrases: [
          {
            text: "Hello Contoso",
            offsetMilliseconds: 40,
            durationMilliseconds: 900,
            words: [
              { text: "Hello", offsetMilliseconds: 40, durationMilliseconds: 400 },
              { text: "Contoso", offsetMilliseconds: 500, durationMilliseconds: 440 }
            ]
          }
        ]
      })
    );
    const p = provider(fetchFn as unknown as typeof fetch);
    const result = await p.automaticSpeechRecognition({
      model: "MAI-Transcribe-2.5",
      audio: new Uint8Array(Buffer.from("RIFF\0\0\0\0WAVEfmt ")),
      language: "en",
      prompt: "Contoso, NodeTool",
      word_timestamps: true
    });
    expect(result.text).toBe("Hello Contoso");
    expect(result.chunks).toEqual([
      { timestamp: [0.04, 0.44], text: "Hello" },
      { timestamp: [0.5, 0.94], text: "Contoso" }
    ]);
    const { url, init, headers } = captured(fetchFn);
    expect(url).toBe(
      "https://res.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15"
    );
    expect(headers.get("Ocp-Apim-Subscription-Key")).toBe("foundry-key");
    const form = init.body as FormData;
    expect(form.get("audio")).toBeInstanceOf(Blob);
    expect(JSON.parse(String(form.get("definition")))).toEqual({
      enhancedMode: { enabled: true, model: "MAI-Transcribe-2.5", modelOptions: { timestamps: "word" } },
      locales: ["en"],
      phraseList: { phrases: ["Contoso", "NodeTool"] }
    });
  });

  it("returns plain text without chunks when no timestamps are asked for", async () => {
    const fetchFn = vi.fn(async () => Response.json({ combinedPhrases: [{ text: "Hi" }] }));
    const p = provider(fetchFn as unknown as typeof fetch);
    const result = await p.automaticSpeechRecognition({
      model: "MAI-Transcribe-2.5",
      audio: new Uint8Array([1, 2, 3]),
      language: "auto"
    });
    expect(result).toEqual({ text: "Hi" });
    const definition = JSON.parse(String((captured(fetchFn).init.body as FormData).get("definition")));
    expect(definition).toEqual({ enhancedMode: { enabled: true, model: "MAI-Transcribe-2.5" } });
  });

  it("synthesizes MAI voices as encoded audio in the speech region", async () => {
    const fetchFn = vi.fn(async () => new Response(new Uint8Array([9, 9, 9])));
    const p = provider(fetchFn as unknown as typeof fetch);
    const result = await p.textToSpeechEncoded({
      model: "MAI-Voice-2.1-Flash",
      text: "Hello",
      voice: "en-US-Iris",
      audioFormat: "mp3"
    });
    expect(result).toEqual({ data: new Uint8Array([9, 9, 9]), mimeType: "audio/mpeg" });
    const { url, init, headers } = captured(fetchFn);
    expect(url).toBe("https://eastus.tts.speech.microsoft.com/cognitiveservices/v1");
    expect(headers.get("Content-Type")).toBe("application/ssml+xml");
    expect(headers.get("X-Microsoft-OutputFormat")).toBe("audio-24khz-160kbitrate-mono-mp3");
    expect(headers.get("Ocp-Apim-Subscription-Key")).toBe("foundry-key");
    expect(String(init.body)).toContain('<voice name="en-US-Iris:MAI-Voice-2.1-Flash">Hello</voice>');
  });

  it("streams MAI voices as 24 kHz PCM samples", async () => {
    const pcm = new Uint8Array([0x01, 0x00, 0xff, 0xff, 0x7f]);
    const fetchFn = vi.fn(async () => new Response(pcm));
    const p = provider(fetchFn as unknown as typeof fetch);
    const chunks = [];
    for await (const chunk of p.textToSpeech({ model: "MAI-Voice-2.1-Flash", text: "Hi" })) {
      chunks.push(chunk);
    }
    expect(chunks).toHaveLength(1);
    expect(Array.from(chunks[0].samples)).toEqual([1, -1]);
    expect(chunks[0].sampleRate).toBe(24000);
    expect(captured(fetchFn).headers.get("X-Microsoft-OutputFormat")).toBe("raw-24khz-16bit-mono-pcm");
  });

  it("asks for the speech region before calling a MAI voice", async () => {
    const fetchFn = vi.fn();
    const p = provider(fetchFn as unknown as typeof fetch, { AZURE_SPEECH_REGION: "" });
    await expect(
      p.textToSpeechEncoded({ model: "MAI-Voice-2.1-Flash", text: "Hi", audioFormat: "mp3" })
    ).rejects.toThrow("AZURE_SPEECH_REGION");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
