import { describe, expect, it } from "vitest";
import {
  AudioToChunksNode,
  ChunkToAudioNode,
  encodeWav,
  float32ToF32le,
  float32ToPcm16,
  makeSignalChunk,
  parseWavBytes,
  toBytes
} from "@nodetool-ai/audio-nodes";

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

describe("ChunkToAudioNode", () => {
  it("encodes in-process Float32Array signal chunks to playable WAV", async () => {
    const samples = new Float32Array([0.25, -0.5, 0.75, -0.25]);
    const signalChunk = makeSignalChunk(samples, 16000, 2, false, "pcm16le");
    const node = new ChunkToAudioNode({ chunk: signalChunk });
    const result = await node.process();

    const wav = parseWavBytes(toBytes(result.audio.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(16000);
    expect(wav!.numChannels).toBe(2);
    expect(wav!.samples.length).toBe(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      expect(wav!.samples[i]).toBeCloseTo(samples[i], 3);
    }
  });

  it("wraps base64 PCM16 chunks in a WAV header using chunk metadata", async () => {
    const samples = new Float32Array([0.5, -0.5, 0.25, -0.25]);
    const pcmBase64 = bytesToBase64(float32ToPcm16(samples));
    const node = new ChunkToAudioNode({
      chunk: {
        type: "chunk",
        content_type: "audio",
        content: pcmBase64,
        content_metadata: {
          encoding: "pcm16le",
          format: "pcm",
          sample_rate: 24000,
          channels: 1
        }
      }
    });
    const result = await node.process();

    const wav = parseWavBytes(toBytes(result.audio.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(24000);
    expect(wav!.numChannels).toBe(1);
    expect(wav!.samples.length).toBe(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      expect(wav!.samples[i]).toBeCloseTo(samples[i], 3);
    }
  });

  it("wraps base64 f32le signal chunks in a WAV header", async () => {
    const samples = new Float32Array([0.125, -0.375, 0.625, -0.875]);
    const f32Base64 = bytesToBase64(float32ToF32le(samples));
    const node = new ChunkToAudioNode({
      chunk: {
        type: "chunk",
        content_type: "audio",
        content: f32Base64,
        content_metadata: {
          encoding: "f32le",
          format: "pcm",
          sample_rate: 44100,
          channels: 2
        }
      }
    });
    const result = await node.process();

    const wav = parseWavBytes(toBytes(result.audio.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(44100);
    expect(wav!.numChannels).toBe(2);
    for (let i = 0; i < samples.length; i += 1) {
      expect(wav!.samples[i]).toBeCloseTo(samples[i], 3);
    }
  });

  it("preserves already-encoded MP3 chunks without wrapping as PCM", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x01, 0x02]);
    const node = new ChunkToAudioNode({
      chunk: {
        type: "chunk",
        content_type: "audio",
        content: bytesToBase64(fakeMp3),
        content_metadata: {
          encoding: "mp3",
          format: "mp3_44100_128",
          sample_rate: 44100,
          channels: 1
        }
      }
    });
    const result = await node.process();
    expect(toBytes(result.audio.data)).toEqual(fakeMp3);
  });

  it("does not let empty Uint8Array data shadow content or uri", async () => {
    const samples = new Float32Array([0.4, -0.4]);
    const withContent = new ChunkToAudioNode({
      chunk: {
        type: "chunk",
        data: new Uint8Array(0),
        content_type: "audio",
        content: samples,
        content_metadata: { sample_rate: 8000, channels: 1 }
      }
    });
    const contentResult = await withContent.process();
    const wav = parseWavBytes(toBytes(contentResult.audio.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(8000);
    expect(wav!.samples.length).toBe(2);

    const withUri = new ChunkToAudioNode({
      chunk: {
        type: "chunk",
        data: new Uint8Array(0),
        uri: "file:///tmp/clip.wav"
      }
    });
    const uriResult = await withUri.process();
    expect(uriResult.audio.uri).toBe("file:///tmp/clip.wav");
  });

  it("AudioToChunks rejects zero-channel WAV instead of looping forever", async () => {
    const badWav = encodeWav(new Float32Array([0.1, 0.2]), 16000, 1).slice();
    new DataView(badWav.buffer).setUint16(22, 0, true);
    const node = new AudioToChunksNode({
      audio: { type: "audio", uri: "", data: badWav },
      chunk_duration: 0.1
    });
    const consume = async (): Promise<void> => {
      for await (const _chunk of node.genProcess()) {
        // should throw before emitting
      }
    };
    await expect(consume()).rejects.toThrow(/WAV/);
  });
});
