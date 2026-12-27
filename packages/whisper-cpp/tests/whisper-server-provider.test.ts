import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  decode: vi.fn(async () => new Float32Array(1600))
}));
vi.mock("@nodetool-ai/transformers-js-nodes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/transformers-js-nodes")>()),
  decodeAudioBytesToSamples: mocks.decode
}));
import { encodeWav } from "@nodetool-ai/transformers-js-nodes";
import { WhisperServerProvider } from "../src/whisper-server-provider.js";

it("posts original audio and maps verbose JSON seconds", async () => {
  const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const body = init?.body;
    expect(body).toBeInstanceOf(FormData);
    if (!(body instanceof FormData)) {
      throw new Error("Expected multipart form");
    }
    expect(body.get("response_format")).toBe("verbose_json");
    expect(body.get("language")).toBe("en");
    expect(body.get("temperature")).toBe("0");
    expect(body.get("prompt")).toBe("Names");
    const file = body.get("file");
    if (!(file instanceof Blob)) {
      throw new Error("Expected audio file");
    }
    expect(file.type).toBe("audio/wav");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(
      new Uint8Array(audio)
    );
    return Response.json({
      text: " Hello ",
      segments: [{ start: 0.1, end: 1.2, text: " Hello" }]
    });
  });
  const audio = encodeWav(new Float32Array(16000), 16000);
  const provider = new WhisperServerProvider(
    { WHISPER_CPP_SERVER_URL: "http://localhost:8080///" },
    { fetchFn }
  );
  const [model] = await provider.getAvailableASRModels();
  expect(
    await provider.automaticSpeechRecognition({
      audio,
      model: model.id,
      language: "en",
      temperature: 0,
      prompt: "Names"
    })
  ).toEqual({
    text: "Hello",
    chunks: [{ timestamp: [0.1, 1.2], text: " Hello" }]
  });
  expect(fetchFn.mock.calls[0][0]).toBe("http://localhost:8080/inference");
});
it("reports status and server error body", async () => {
  const provider = new WhisperServerProvider(
    { WHISPER_CPP_SERVER_URL: "http://localhost" },
    { fetchFn: async () => new Response("model unavailable", { status: 503 }) }
  );
  await expect(
    provider.automaticSpeechRecognition({
      audio: new Uint8Array([1]),
      model: "default"
    })
  ).rejects.toThrow("(503): model unavailable");
});
it("requires a URL", () => {
  vi.stubEnv("WHISPER_CPP_SERVER_URL", "");
  expect(() => new WhisperServerProvider()).toThrow(
    "WHISPER_CPP_SERVER_URL is required"
  );
  vi.unstubAllEnvs();
});
it("converts formats whisper-server cannot decode to 16 kHz WAV", async () => {
  let uploaded: Blob | undefined;
  const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
    const file = (init?.body as FormData).get("file");
    uploaded = file instanceof Blob ? file : undefined;
    return Response.json({ text: "ok" });
  });
  const provider = new WhisperServerProvider(
    { WHISPER_CPP_SERVER_URL: "http://localhost" },
    { fetchFn }
  );
  // EBML header of a WebM/Opus browser recording.
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);
  await provider.automaticSpeechRecognition({ audio: webm, model: "default" });
  expect(mocks.decode).toHaveBeenCalledWith(webm, 16000);
  expect(uploaded?.type).toBe("audio/wav");
  const bytes = new Uint8Array(await uploaded!.arrayBuffer());
  expect(Buffer.from(bytes.subarray(0, 4)).toString()).toBe("RIFF");
  expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(16000);
});
it("converts ADTS AAC frames to WAV instead of misclassifying them as MP3", async () => {
  mocks.decode.mockClear();
  let uploaded: Blob | undefined;
  const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
    const file = (init?.body as FormData).get("file");
    uploaded = file instanceof Blob ? file : undefined;
    return Response.json({ text: "ok" });
  });
  const provider = new WhisperServerProvider(
    { WHISPER_CPP_SERVER_URL: "http://localhost" },
    { fetchFn }
  );
  // MPEG-4 ADTS AAC (0xFF 0xF1) and MPEG-2 ADTS AAC (0xFF 0xF9) headers.
  for (const aac of [
    new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]),
    new Uint8Array([0xff, 0xf9, 0x50, 0x80, 0x02, 0x1f, 0xfc])
  ]) {
    await provider.automaticSpeechRecognition({ audio: aac, model: "default" });
    expect(mocks.decode).toHaveBeenCalledWith(aac, 16000);
    expect(uploaded?.type).toBe("audio/wav");
  }
});
it("passes valid raw MP3 and ID3-tagged MP3 through unchanged", async () => {
  mocks.decode.mockClear();
  const uploaded: Blob[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
    const file = (init?.body as FormData).get("file");
    if (file instanceof Blob) {
      uploaded.push(file);
    }
    return Response.json({ text: "ok" });
  });
  const provider = new WhisperServerProvider(
    { WHISPER_CPP_SERVER_URL: "http://localhost" },
    { fetchFn }
  );
  const rawMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00]);
  const id3Mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
  await provider.automaticSpeechRecognition({ audio: rawMp3, model: "default" });
  await provider.automaticSpeechRecognition({ audio: id3Mp3, model: "default" });
  expect(mocks.decode).not.toHaveBeenCalled();
  expect(uploaded.map((file) => file.type)).toEqual(["audio/mpeg", "audio/mpeg"]);
});
