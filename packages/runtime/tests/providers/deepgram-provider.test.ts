import { describe, it, expect, vi, afterEach } from "vitest";
import {
  DeepgramProvider,
  DEEPGRAM_AURA_1_VOICES,
  DEEPGRAM_AURA_2_VOICES,
  resolveDeepgramVoice
} from "../../src/providers/deepgram-provider.js";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockFetch(response: Response): ReturnType<typeof vi.fn> {
  const fn = vi.fn().mockResolvedValue(response);
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

function call(fn: ReturnType<typeof vi.fn>): { url: URL; init: RequestInit } {
  const [url, init] = fn.mock.calls[0] as [string, RequestInit];
  return { url: new URL(url), init };
}

const WAV_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45
]);

const LISTEN_RESPONSE = {
  metadata: { request_id: "req-123" },
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript: "Hello world.",
            words: [
              { word: "hello", punctuated_word: "Hello", start: 0.1, end: 0.4 },
              { word: "world", punctuated_word: "world.", start: 0.5, end: 0.9 }
            ]
          }
        ]
      }
    ]
  }
};

describe("DeepgramProvider metadata", () => {
  it("reports id, secret and capabilities", () => {
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    expect(p.provider).toBe("deepgram");
    expect(DeepgramProvider.requiredSecrets()).toEqual(["DEEPGRAM_API_KEY"]);
    expect(p.getCapabilities()).toEqual(
      expect.arrayContaining(["text_to_speech", "automatic_speech_recognition"])
    );
    expect(p.supportsStreamingTextToSpeech()).toBe(false);
  });

  it("rejects chat", async () => {
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    await expect(
      p.generateMessage({ messages: [], model: "x" } as never)
    ).rejects.toThrow("does not support chat generation");
  });

  it("lists no models without a key", async () => {
    const p = new DeepgramProvider({});
    expect(await p.getAvailableTTSModels()).toEqual([]);
    expect(await p.getAvailableASRModels()).toEqual([]);
  });

  it("lists Aura generations with their voices and Nova models", async () => {
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    const tts = await p.getAvailableTTSModels();
    expect(tts.map((m) => m.id)).toEqual(["aura-2", "aura"]);
    expect(tts[0]!.voices).toContain("aura-2-thalia-en");
    expect(tts[0]!.voices).toContain("aura-2-izanami-ja");
    expect(tts[1]!.voices).toContain("aura-asteria-en");
    expect(DEEPGRAM_AURA_2_VOICES).toHaveLength(90);
    expect(DEEPGRAM_AURA_1_VOICES).toHaveLength(12);
    const asr = await p.getAvailableASRModels();
    expect(asr.map((m) => m.id)).toEqual([
      "nova-3",
      "nova-3-medical",
      "nova-2"
    ]);
  });
});

describe("resolveDeepgramVoice", () => {
  it("passes a full voice id through", () => {
    expect(resolveDeepgramVoice("aura-2", "aura-2-zeus-en", undefined)).toBe(
      "aura-2-zeus-en"
    );
  });

  it("finds a bare voice name in the chosen generation", () => {
    expect(resolveDeepgramVoice("aura-2", "Hector", undefined)).toBe(
      "aura-2-hector-fr"
    );
    expect(resolveDeepgramVoice("aura", "zeus", undefined)).toBe(
      "aura-zeus-en"
    );
  });

  it("picks the language's first voice when none is named", () => {
    expect(resolveDeepgramVoice("aura-2", undefined, undefined)).toBe(
      "aura-2-thalia-en"
    );
    expect(resolveDeepgramVoice("aura-2", undefined, "de-DE")).toBe(
      "aura-2-julius-de"
    );
    expect(resolveDeepgramVoice("aura", undefined, undefined)).toBe(
      "aura-asteria-en"
    );
  });

  it("accepts a voice id given as the model", () => {
    expect(resolveDeepgramVoice("aura-2-luna-en", undefined, undefined)).toBe(
      "aura-2-luna-en"
    );
  });

  it("rejects unknown voices and languages", () => {
    expect(() => resolveDeepgramVoice("aura-2", "nobody", undefined)).toThrow(
      /Unknown Deepgram voice/
    );
    expect(() => resolveDeepgramVoice("aura-2", undefined, "ko")).toThrow(
      /no voice for language/
    );
  });
});

describe("DeepgramProvider textToSpeechEncoded", () => {
  it("posts text to /v1/speak with the voice as model", async () => {
    const audio = new Uint8Array([0xff, 0xfb, 1, 2]);
    const fn = mockFetch(
      new Response(audio, { status: 200, headers: { "dg-request-id": "r1" } })
    );
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "secret" });
    const result = await p.textToSpeechEncoded({
      text: "Hi there",
      model: "aura-2",
      voice: "aura-2-apollo-en",
      speed: 1.2
    });
    const { url, init } = call(fn);
    expect(url.origin + url.pathname).toBe("https://api.deepgram.com/v1/speak");
    expect(url.searchParams.get("model")).toBe("aura-2-apollo-en");
    expect(url.searchParams.get("encoding")).toBe("mp3");
    expect(url.searchParams.get("speed")).toBe("1.2");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Token secret"
    );
    expect(JSON.parse(init.body as string)).toEqual({ text: "Hi there" });
    expect(result.mimeType).toBe("audio/mpeg");
    expect(Array.from(result.data)).toEqual(Array.from(audio));
  });

  it("asks for linear16 in a WAV container when wav is requested", async () => {
    const fn = mockFetch(new Response(WAV_HEADER, { status: 200 }));
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    const result = await p.textToSpeechEncoded({
      text: "Hi",
      model: "aura-2",
      audioFormat: "wav"
    });
    const { url } = call(fn);
    expect(url.searchParams.get("encoding")).toBe("linear16");
    expect(url.searchParams.get("container")).toBe("wav");
    expect(url.searchParams.has("speed")).toBe(false);
    expect(result.mimeType).toBe("audio/wav");
  });

  it("surfaces the API error message", async () => {
    mockFetch(
      new Response(JSON.stringify({ err_msg: "Invalid credentials." }), {
        status: 401
      })
    );
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "bad" });
    await expect(
      p.textToSpeechEncoded({ text: "Hi", model: "aura-2" })
    ).rejects.toThrow(
      "Deepgram text-to-speech failed: 401 Invalid credentials."
    );
  });

  it("refuses empty text and a missing key before calling out", async () => {
    const fn = mockFetch(new Response(null, { status: 200 }));
    await expect(
      new DeepgramProvider({ DEEPGRAM_API_KEY: "k" }).textToSpeechEncoded({
        text: " ",
        model: "aura-2"
      })
    ).rejects.toThrow("text must not be empty");
    await expect(
      new DeepgramProvider({}).textToSpeechEncoded({
        text: "x",
        model: "aura-2"
      })
    ).rejects.toThrow("DEEPGRAM_API_KEY is not configured");
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("DeepgramProvider automaticSpeechRecognition", () => {
  it("posts raw audio to /v1/listen and returns the transcript", async () => {
    const fn = mockFetch(
      new Response(JSON.stringify(LISTEN_RESPONSE), { status: 200 })
    );
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    const result = await p.automaticSpeechRecognition({
      audio: WAV_HEADER,
      model: "nova-3"
    });
    const { url, init } = call(fn);
    expect(url.origin + url.pathname).toBe(
      "https://api.deepgram.com/v1/listen"
    );
    expect(url.searchParams.get("model")).toBe("nova-3");
    expect(url.searchParams.get("smart_format")).toBe("true");
    expect(url.searchParams.get("detect_language")).toBe("true");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "audio/wav"
    );
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(result).toEqual({ text: "Hello world." });
  });

  it("sends the language and returns word chunks on request", async () => {
    const fn = mockFetch(
      new Response(JSON.stringify(LISTEN_RESPONSE), { status: 200 })
    );
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    const result = await p.automaticSpeechRecognition({
      audio: new Uint8Array([1, 2, 3]),
      model: "nova-2",
      language: "es",
      word_timestamps: true
    });
    const { url, init } = call(fn);
    expect(url.searchParams.get("language")).toBe("es");
    expect(url.searchParams.has("detect_language")).toBe(false);
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/octet-stream"
    );
    expect(result.chunks).toEqual([
      { text: "Hello", timestamp: [0.1, 0.4] },
      { text: "world.", timestamp: [0.5, 0.9] }
    ]);
  });

  it("throws when the response has no transcript", async () => {
    mockFetch(new Response(JSON.stringify({ results: {} }), { status: 200 }));
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    await expect(
      p.automaticSpeechRecognition({ audio: WAV_HEADER, model: "nova-3" })
    ).rejects.toThrow("returned no transcript");
  });

  it("refuses empty audio", async () => {
    const p = new DeepgramProvider({ DEEPGRAM_API_KEY: "k" });
    await expect(
      p.automaticSpeechRecognition({ audio: new Uint8Array(), model: "nova-3" })
    ).rejects.toThrow("audio must not be empty");
  });
});
