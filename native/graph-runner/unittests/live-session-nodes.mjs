// Test batch nodes for gr_live_session_tests (WP19 exit evidence).
import { BaseNode } from "@nodetool-ai/node-sdk";
import catalogJson from "nodetool:gpu-catalog";
export * from "@nodetool-ai/core-nodes/nodes/constant";
export * from "@nodetool-ai/audio-nodes/nodes/live-instruments";

function bytesToBase64(bytes) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += chars[(n >> 18) & 63];
    out += chars[(n >> 12) & 63];
    out += i + 1 < bytes.length ? chars[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? chars[n & 63] : "=";
  }
  return out;
}

function buildMonoWav16(sampleRate, frames, amplitude) {
  const dataSize = frames * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; ++i) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < frames; ++i) {
    const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
    const s16 = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    view.setInt16(44 + i * 2, s16, true);
  }
  return new Uint8Array(buf);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class TestSlowBatchImage extends BaseNode {
  static nodeType = "test.SlowBatchImage";
  static metadataOutputTypes = { output: "image" };
  static outputTypes = { output: "image" };
  constructor(properties = {}) {
    super(properties);
    this.delayMs = Number(properties.delayMs ?? 150);
    this.r = Number(properties.r ?? 200);
    this.g = Number(properties.g ?? 40);
    this.b = Number(properties.b ?? 30);
    this.width = Number(properties.width ?? 16);
    this.height = Number(properties.height ?? 16);
  }
  async process() {
    if (this.delayMs > 0) await delay(this.delayMs);
    const rgba = new Uint8Array(this.width * this.height * 4);
    for (let i = 0; i < this.width * this.height; ++i) {
      rgba[i * 4] = this.r & 255;
      rgba[i * 4 + 1] = this.g & 255;
      rgba[i * 4 + 2] = this.b & 255;
      rgba[i * 4 + 3] = 255;
    }
    const png = __host.image.encodePng(rgba, this.width, this.height);
    return {
      output: {
        type: "image",
        mimeType: "image/png",
        data: bytesToBase64(png),
        width: this.width,
        height: this.height
      }
    };
  }
}

export class TestBatchGpuTexture extends BaseNode {
  static nodeType = "test.BatchGpuTexture";
  static metadataOutputTypes = { output: "image" };
  static outputTypes = { output: "image" };
  constructor(properties = {}) {
    super(properties);
    this.delayMs = Number(properties.delayMs ?? 0);
    this.r = Number(properties.r ?? 20);
    this.g = Number(properties.g ?? 200);
    this.b = Number(properties.b ?? 180);
    this.width = Number(properties.width ?? 16);
    this.height = Number(properties.height ?? 16);
  }
  async process(context) {
    if (this.delayMs > 0) await delay(this.delayMs);
    const init = JSON.parse(__host.gpu.init(catalogJson));
    if (!init.ok) throw new Error("gpu.init failed: " + init.error);
    const rgba = new Uint8Array(this.width * this.height * 4);
    for (let i = 0; i < this.width * this.height; ++i) {
      rgba[i * 4] = this.r & 255;
      rgba[i * 4 + 1] = this.g & 255;
      rgba[i * 4 + 2] = this.b & 255;
      rgba[i * 4 + 3] = 255;
    }
    const uploaded = JSON.parse(__host.gpu.uploadRgba(rgba, this.width, this.height, context.jobId));
    return {
      output: {
        type: "image",
        mimeType: "image/x-gpu-texture",
        texture: { gpu: uploaded.texture },
        width: this.width,
        height: this.height
      }
    };
  }
}

export class TestBatchAudioWav extends BaseNode {
  static nodeType = "test.BatchAudioWav";
  static metadataOutputTypes = { output: "audio" };
  static outputTypes = { output: "audio" };
  constructor(properties = {}) {
    super(properties);
    this.delayMs = Number(properties.delayMs ?? 40);
    this.amplitude = Number(properties.amplitude ?? 0.6);
  }
  async process() {
    if (this.delayMs > 0) await delay(this.delayMs);
    // 22050 Hz mono WAV (0.5s) forces decode + resample to session rate & stereo.
    const wav = buildMonoWav16(22050, 11025, this.amplitude);
    return {
      output: {
        type: "audio",
        mimeType: "audio/wav",
        data: bytesToBase64(wav)
      }
    };
  }
}

export class TestStreamAudioChunks extends BaseNode {
  static nodeType = "test.StreamAudioChunks";
  static metadataOutputTypes = { output: "audio" };
  static outputTypes = { output: "audio" };
  constructor(properties = {}) {
    super(properties);
    this.chunks = Number(properties.chunks ?? 16);
    this.framesPerChunk = Number(properties.framesPerChunk ?? 512);
    this.amplitude = Number(properties.amplitude ?? 0.5);
    this.chunkDelayMs = Number(properties.chunkDelayMs ?? 5);
  }
  async *genProcess() {
    const framesPerChunk = this.framesPerChunk;
    for (let c = 0; c < this.chunks; ++c) {
      const samples = new Array(framesPerChunk);
      for (let i = 0; i < framesPerChunk; ++i) {
        samples[i] = this.amplitude;
      }
      yield { output: { samples, channels: 1 } };
      if (this.chunkDelayMs > 0) await delay(this.chunkDelayMs);
    }
  }
}

export class TestAudioBytes extends BaseNode {
  static nodeType = "test.AudioBytes";
  static metadataOutputTypes = { output: "audio" };
  static outputTypes = { output: "audio" };
  constructor(properties = {}) {
    super(properties);
    this.data = String(properties.data ?? "");
  }
  async process() {
    return {
      output: {
        type: "audio",
        mimeType: "audio/wav",
        data: this.data
      }
    };
  }
}

export class TestLocalFileUriImage extends BaseNode {
  static nodeType = "test.LocalFileUriImage";
  static metadataOutputTypes = { output: "image" };
  static outputTypes = { output: "image" };
  constructor(properties = {}) {
    super(properties);
    this.uri = String(properties.uri ?? "");
  }
  async process() {
    return {
      output: {
        type: "image",
        mimeType: "image/png",
        uri: this.uri
      }
    };
  }
}
