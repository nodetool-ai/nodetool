import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

function minimalWav(): Uint8Array {
  const sampleRate = 8_000;
  const samples = 800;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  writeAscii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, samples * 2, true);
  return bytes;
}

describe("media capabilities without ffmpeg", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("load, so generation tools work without ffmpeg", async () => {
    vi.stubEnv("NODETOOL_FFMPEG_PATH", "none");
    const media = await import("../src/capabilities/media.js");
    expect(media.generateImage.impl).toBeTypeOf("function");
  });

  it("reports missing ffmpeg when an edit runs without it", async () => {
    vi.stubEnv("NODETOOL_FFMPEG_PATH", "none");
    const { importMediaEdit } = await import("../src/capabilities/media.js");
    const { runMediaEdit } = await importMediaEdit();
    const dir = await mkdtemp(path.join(tmpdir(), "media-codecs-missing-"));
    try {
      await writeFile(path.join(dir, "tone.wav"), minimalWav());
      await expect(
        runMediaEdit(
          { operation: "convert", input: "tone.wav", output: "tone.mp3" },
          (file) => path.join(dir, file)
        )
      ).rejects.toThrow(/ffmpeg|media-codecs/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
