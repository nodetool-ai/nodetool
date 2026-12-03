// Extended test case runner for all 74 NodeTool providers, executed identically
// inside QuickJS-ng and plain Node.

import { runCase } from "./run-case.mjs";

// Valid 1x1 transparent PNG (67 bytes), pure Uint8Array (no Buffer dependency).
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);

// Valid 48-byte 16-bit PCM WAV (RIFF....WAVE, 1 ch, 16000 Hz, 2 samples).
const TINY_WAV = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x28, 0x00, 0x00, 0x00,
  0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
  0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x80, 0x3e, 0x00, 0x00, 0x00, 0x7d, 0x00, 0x00,
  0x02, 0x00, 0x10, 0x00, 0x64, 0x61, 0x74, 0x61,
  0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
]);

function summarizeBytes(val) {
  let u8 = null;
  if (val instanceof Uint8Array) {
    u8 = val;
  } else if (val instanceof ArrayBuffer) {
    u8 = new Uint8Array(val);
  } else if (ArrayBuffer.isView(val)) {
    u8 = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  }
  if (!u8) return null;
  const n = Math.min(u8.length, 16);
  let hex = "";
  for (let i = 0; i < n; i++) {
    hex += u8[i].toString(16).padStart(2, "0");
  }
  return { byteLength: u8.length, headHex: hex };
}

function serializeError(err) {
  if (!err || typeof err !== "object") {
    return {
      name: typeof err,
      constructorName: typeof err,
      message: String(err),
      status: null
    };
  }
  return {
    name: String(err.name ?? "Error"),
    constructorName: String(err.constructor?.name ?? "Error"),
    message: String(err.message ?? ""),
    status: typeof err.status === "number" ? err.status : null
  };
}

async function runMediaOp(provider, mediaOp, model, prompt) {
  if (mediaOp === "embedding") {
    const vectors = await provider.generateEmbedding({
      model,
      text: prompt
    });
    return { kind: "embedding", count: vectors.length, first: vectors[0] };
  }
  if (mediaOp === "textToImage") {
    const bytes = await provider.textToImage({
      model: { id: model, provider: provider.provider },
      prompt
    });
    return { kind: "bytes", ...summarizeBytes(bytes) };
  }
  if (mediaOp === "upscaleImage") {
    const bytes = await provider.upscaleImage(TINY_PNG, {
      model: { id: model, provider: provider.provider },
      scale: 2,
      prompt
    });
    return { kind: "bytes", ...summarizeBytes(bytes) };
  }
  if (mediaOp === "textToVideo") {
    const bytes = await provider.textToVideo({
      model: { id: model, provider: provider.provider },
      prompt
    });
    return { kind: "bytes", ...summarizeBytes(bytes) };
  }
  if (mediaOp === "textToSpeechEncoded") {
    const res = await provider.textToSpeechEncoded({
      model: { id: model, provider: provider.provider },
      text: prompt
    });
    return { kind: "audio", mimeType: res.mimeType, ...summarizeBytes(res.data) };
  }
  if (mediaOp === "textToMusic") {
    const bytes = await provider.textToMusic({
      model: { id: model, provider: provider.provider },
      prompt
    });
    return { kind: "bytes", ...summarizeBytes(bytes) };
  }
  if (mediaOp === "textTo3D") {
    const bytes = await provider.textTo3D({
      model: { id: model, provider: provider.provider },
      prompt,
      outputFormat: "glb"
    });
    return { kind: "bytes", ...summarizeBytes(bytes) };
  }
  if (mediaOp === "asr") {
    const res = await provider.automaticSpeechRecognition({
      model,
      audio: TINY_WAV,
      ...(prompt ? { prompt } : {})
    });
    return {
      kind: "asr",
      text: res.text,
      segmentCount: Array.isArray(res.segments) ? res.segments.length : 0
    };
  }
  if (mediaOp === "hfCallEndpointImage") {
    const res = await provider.callEndpoint({
      route: "text-to-image",
      model,
      input: { inputs: prompt }
    });
    const out = res?.output;
    return {
      kind: "hf-image",
      mimeType: out?.mimeType ?? null,
      ...summarizeBytes(out?.data ?? out)
    };
  }
  throw new Error(`Unknown mediaOp: ${mediaOp}`);
}

export async function runProviderCase(ProviderClass, args, nowMs) {
  const { testCase, kwargs = {}, ctorOptions, model, mediaOp } = args;

  // Instantiate inside the case so constructor-time Node-isms (like unguarded
  // process.env or Buffer reads) are caught and reported cleanly rather than
  // crashing the runner without structured JSON.
  let provider;
  try {
    provider =
      ctorOptions !== undefined
        ? new ProviderClass(kwargs, ctorOptions)
        : new ProviderClass(kwargs);
  } catch (err) {
    return {
      case: testCase,
      ok: false,
      stage: "construct",
      error: serializeError(err)
    };
  }

  if (testCase === "C1") {
    return {
      case: "C1",
      ok: true,
      providerId: provider.provider ?? null,
      className: ProviderClass.name,
      hasGenerateMessage: typeof provider.generateMessage === "function",
      hasGenerateMessages: typeof provider.generateMessages === "function"
    };
  }

  if (
    testCase === "C2" ||
    testCase === "C3" ||
    testCase === "C4" ||
    testCase === "C5" ||
    testCase === "C6" ||
    testCase === "C7_provider" ||
    testCase === "C7_host"
  ) {
    try {
      return await runCase(provider, args, nowMs);
    } catch (err) {
      return {
        case: testCase,
        ok: false,
        stage: "execute",
        error: serializeError(err)
      };
    }
  }

  if (testCase === "M1" || testCase === "M3_provider" || testCase === "M3_host") {
    const prompt = args.prompt ?? "SCENARIO:ok";
    const t0 = nowMs();
    try {
      const output = await runMediaOp(provider, mediaOp, model, prompt);
      return {
        case: testCase,
        ok: true,
        output,
        elapsedMs: nowMs() - t0
      };
    } catch (err) {
      return {
        case: testCase,
        ok: false,
        stage: "execute",
        error: serializeError(err),
        elapsedMs: nowMs() - t0
      };
    }
  }

  if (testCase === "M2") {
    const t0 = nowMs();
    try {
      const output = await runMediaOp(provider, mediaOp, model, "SCENARIO:429");
      return {
        case: "M2",
        ok: false,
        unexpectedSuccess: output,
        elapsedMs: nowMs() - t0
      };
    } catch (err) {
      return {
        case: "M2",
        ok: true,
        error: serializeError(err),
        elapsedMs: nowMs() - t0
      };
    }
  }

  if (testCase === "FAKE_ALL") {
    const t0 = nowMs();
    try {
      const chat = await runCase(provider, { testCase: "C2", model }, nowMs);
      const stream = await runCase(provider, { testCase: "C3", model }, nowMs);
      const tool = await runCase(provider, { testCase: "C4", model }, nowMs);
      const img = summarizeBytes(
        await provider.textToImage({
          model: { id: "fake-image", provider: "fake" },
          prompt: "test"
        })
      );
      const vid = summarizeBytes(
        await provider.textToVideo({
          model: { id: "fake-video", provider: "fake" },
          prompt: "test"
        })
      );
      const tts = await provider.textToSpeechEncoded({
        model: { id: "fake-tts", provider: "fake" },
        text: "hello"
      });
      const mesh = summarizeBytes(
        await provider.textTo3D({
          model: { id: "fake-3d", provider: "fake" },
          prompt: "cube"
        })
      );
      return {
        case: "FAKE_ALL",
        ok: true,
        chatText: chat.message?.content,
        streamCount: stream.items?.length ?? 0,
        toolCalls: (tool.items ?? []).filter((i) => i && typeof i.name === "string" && "args" in i).length,
        img,
        vid,
        tts: { mimeType: tts.mimeType, ...summarizeBytes(tts.data) },
        mesh,
        elapsedMs: nowMs() - t0
      };
    } catch (err) {
      return {
        case: "FAKE_ALL",
        ok: false,
        stage: "execute",
        error: serializeError(err),
        elapsedMs: nowMs() - t0
      };
    }
  }

  if (testCase === "PROBE_BLOCKER") {
    const t0 = nowMs();
    try {
      await provider.generateMessage({
        model,
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 16
      });
      return {
        case: "PROBE_BLOCKER",
        ok: false,
        unexpectedSuccess: true,
        elapsedMs: nowMs() - t0
      };
    } catch (err) {
      return {
        case: "PROBE_BLOCKER",
        ok: true,
        error: serializeError(err),
        elapsedMs: nowMs() - t0
      };
    }
  }

  throw new Error(`Unknown testCase: ${testCase}`);
}
