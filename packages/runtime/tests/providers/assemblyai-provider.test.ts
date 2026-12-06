import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("../../src/providers/http-transport.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/providers/http-transport.js")
  >()),
  sleep: vi.fn().mockResolvedValue(undefined)
}));

import {
  AssemblyAIProvider,
  assemblyAiTtsLanguage
} from "../../src/providers/assemblyai-provider.js";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.clearAllMocks();
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

function mockFetchSequence(...responses: Response[]): ReturnType<typeof vi.fn> {
  const fn = vi.fn();
  for (const r of responses) fn.mockResolvedValueOnce(r);
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

function callAt(
  fn: ReturnType<typeof vi.fn>,
  i: number
): { url: string; init: RequestInit } {
  const [url, init] = fn.mock.calls[i] as [string, RequestInit | undefined];
  return { url, init: init ?? {} };
}

const AUDIO = new Uint8Array([1, 2, 3, 4]);
const COMPLETED = {
  id: "t-1",
  status: "completed",
  text: "Hello world.",
  words: [
    { text: "Hello", start: 250, end: 650 },
    { text: "world.", start: 700, end: 1200 }
  ]
};

describe("AssemblyAIProvider metadata", () => {
  it("reports id, secret and capabilities", () => {
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    expect(p.provider).toBe("assemblyai");
    expect(AssemblyAIProvider.requiredSecrets()).toEqual([
      "ASSEMBLYAI_API_KEY"
    ]);
    expect(p.getCapabilities()).toEqual(
      expect.arrayContaining(["text_to_speech", "automatic_speech_recognition"])
    );
    expect(p.supportsStreamingTextToSpeech()).toBe(false);
  });

  it("rejects chat", async () => {
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    await expect(
      p.generateMessage({ messages: [], model: "x" } as never)
    ).rejects.toThrow("does not support chat generation");
  });

  it("lists models only with a key", async () => {
    expect(await new AssemblyAIProvider({}).getAvailableASRModels()).toEqual(
      []
    );
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    expect((await p.getAvailableASRModels()).map((m) => m.id)).toEqual([
      "assemblyai-stt-3-7",
      "universal-2"
    ]);
    const [tts] = await p.getAvailableTTSModels();
    expect(tts!.id).toBe("assemblyai-tts-1");
    expect(tts!.voices).toContain("aai-kyla");
  });
});

describe("assemblyAiTtsLanguage", () => {
  it("maps codes and names to the API's language names", () => {
    expect(assemblyAiTtsLanguage("pt-BR")).toBe("portuguese");
    expect(assemblyAiTtsLanguage("French")).toBe("french");
    expect(assemblyAiTtsLanguage("ja")).toBeNull();
    expect(assemblyAiTtsLanguage(undefined)).toBeNull();
  });
});

describe("AssemblyAIProvider automaticSpeechRecognition", () => {
  it("uploads, queues and polls until the transcript completes", async () => {
    const fn = mockFetchSequence(
      json({ upload_url: "https://cdn.assemblyai.com/upload/abc" }),
      json({ id: "t-1", status: "queued" }),
      json({ id: "t-1", status: "processing" }),
      json(COMPLETED)
    );
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "secret" });
    const result = await p.automaticSpeechRecognition({
      audio: AUDIO,
      model: "assemblyai-stt-3-7"
    });

    const upload = callAt(fn, 0);
    expect(upload.url).toBe("https://api.assemblyai.com/v2/upload");
    expect(upload.init.method).toBe("POST");
    expect((upload.init.headers as Record<string, string>).authorization).toBe(
      "secret"
    );
    expect(Array.from(upload.init.body as Uint8Array)).toEqual([1, 2, 3, 4]);

    const submit = callAt(fn, 1);
    expect(submit.url).toBe("https://api.assemblyai.com/v2/transcript");
    expect(JSON.parse(submit.init.body as string)).toEqual({
      audio_url: "https://cdn.assemblyai.com/upload/abc",
      speech_models: ["assemblyai-stt-3-7"],
      language_detection: true
    });

    expect(callAt(fn, 2).url).toBe(
      "https://api.assemblyai.com/v2/transcript/t-1"
    );
    expect(fn).toHaveBeenCalledTimes(4);
    expect(result).toEqual({ text: "Hello world." });
  });

  it("sends the language and returns word chunks in seconds", async () => {
    const fn = mockFetchSequence(
      json({ upload_url: "https://cdn.assemblyai.com/upload/abc" }),
      json({ id: "t-1", status: "queued" }),
      json(COMPLETED)
    );
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    const result = await p.automaticSpeechRecognition({
      audio: AUDIO,
      model: "universal-2",
      language: "de",
      word_timestamps: true
    });
    expect(JSON.parse(callAt(fn, 1).init.body as string)).toEqual({
      audio_url: "https://cdn.assemblyai.com/upload/abc",
      speech_models: ["universal-2"],
      language_code: "de"
    });
    expect(result.chunks).toEqual([
      { text: "Hello", timestamp: [0.25, 0.65] },
      { text: "world.", timestamp: [0.7, 1.2] }
    ]);
  });

  it("throws the transcript's error", async () => {
    mockFetchSequence(
      json({ upload_url: "https://cdn.assemblyai.com/upload/abc" }),
      json({ id: "t-1", status: "queued" }),
      json({ id: "t-1", status: "error", error: "Audio file is empty" })
    );
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    await expect(
      p.automaticSpeechRecognition({ audio: AUDIO, model: "universal-2" })
    ).rejects.toThrow("AssemblyAI transcript t-1 failed: Audio file is empty");
  });

  it("surfaces an upload rejection", async () => {
    mockFetchSequence(json({ error: "Invalid API key" }, 401));
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "bad" });
    await expect(
      p.automaticSpeechRecognition({ audio: AUDIO, model: "universal-2" })
    ).rejects.toThrow("AssemblyAI upload failed: 401 Invalid API key");
  });

  it("refuses empty audio and a missing key before calling out", async () => {
    const fn = mockFetchSequence();
    await expect(
      new AssemblyAIProvider({
        ASSEMBLYAI_API_KEY: "k"
      }).automaticSpeechRecognition({
        audio: new Uint8Array(),
        model: "universal-2"
      })
    ).rejects.toThrow("audio must not be empty");
    await expect(
      new AssemblyAIProvider({}).automaticSpeechRecognition({
        audio: AUDIO,
        model: "universal-2"
      })
    ).rejects.toThrow("ASSEMBLYAI_API_KEY is not configured");
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("AssemblyAIProvider textToSpeechEncoded", () => {
  it("posts a buffered MP3 request to the TTS host", async () => {
    const audio = new Uint8Array([0xff, 0xfb, 9]);
    const fn = mockFetchSequence(new Response(audio, { status: 200 }));
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "secret" });
    const result = await p.textToSpeechEncoded({
      text: "Hola",
      model: "assemblyai-tts-1",
      voice: "aai-oriol",
      language: "es-MX"
    });
    const { url, init } = callAt(fn, 0);
    expect(url).toBe("https://tts.us.assemblyai.com/v1/speech");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "secret"
    );
    expect(JSON.parse(init.body as string)).toEqual({
      text: "Hola",
      model_id: "assemblyai-tts-1",
      stream: false,
      encoding: "mp3",
      voice_id: "aai-oriol",
      language: "spanish"
    });
    expect(result.mimeType).toBe("audio/mpeg");
    expect(Array.from(result.data)).toEqual([0xff, 0xfb, 9]);
  });

  it("asks for PCM in a WAV container when wav is requested", async () => {
    const fn = mockFetchSequence(
      new Response(new Uint8Array([1]), { status: 200 })
    );
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    const result = await p.textToSpeechEncoded({
      text: "Hi",
      model: "assemblyai-tts-1",
      audioFormat: "wav"
    });
    const body = JSON.parse(callAt(fn, 0).init.body as string);
    expect(body.encoding).toBe("pcm_s16le");
    expect(body.container).toBe("wav");
    expect(body).not.toHaveProperty("voice_id");
    expect(result.mimeType).toBe("audio/wav");
  });

  it("rejects unsupported languages and over-long text", async () => {
    const fn = mockFetchSequence();
    const p = new AssemblyAIProvider({ ASSEMBLYAI_API_KEY: "k" });
    await expect(
      p.textToSpeechEncoded({
        text: "Hi",
        model: "assemblyai-tts-1",
        language: "ja"
      })
    ).rejects.toThrow(/does not support language "ja"/);
    await expect(
      p.textToSpeechEncoded({
        text: "a".repeat(5001),
        model: "assemblyai-tts-1"
      })
    ).rejects.toThrow("at most 5000 characters");
    expect(fn).not.toHaveBeenCalled();
  });
});
