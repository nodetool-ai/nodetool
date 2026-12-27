import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNative3DGame } from "@nodetool-ai/game-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { musicWav } from "./fixtures/music-wav.js";

const validateExportAudio = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../src/export-media.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/export-media.js")>(),
  validateExportAudio
}));

import { buildStandaloneGame3D } from "../src/build3d.js";

const directories: string[] = [];

beforeEach(() => {
  validateExportAudio.mockClear();
});

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("buildStandaloneGame3D audio MIME normalization", () => {
  it.each([
    ["audio/wav", "wav"],
    ["audio/x-wav", "wav"],
    ["audio/wave", "wav"],
    ["AUDIO/WAV", "wav"],
    ["audio/x-wav; charset=binary", "wav"],
    [" Audio/Ogg ; codecs=opus ", "ogg"],
    ["AUDIO/MPEG; charset=binary", "mp3"],
    ["audio/mp3", "mp3"]
  ] as const)("maps %s to %s and validates export audio", async (mimeType, expectedFormat) => {
    const root = await mkdtemp(join(tmpdir(), "game3d-audio-mime-"));
    directories.push(root);
    const outputDir = join(root, "build");
    const bytes = musicWav();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const document = createNative3DGame("audio-mime-normalization");
    document.assets.sfx = { assetId: "sfx-asset", digest, mediaKind: "audio", required: true };

    const built = await buildStandaloneGame3D({
      document,
      outputDir,
      resolveAsset: async () => ({ bytes, mimeType })
    });

    expect(validateExportAudio).toHaveBeenCalledTimes(1);
    expect(validateExportAudio).toHaveBeenCalledWith(bytes, expectedFormat, undefined);
    expect(built.assetPaths.sfx).toBe(`./assets/${digest}.${expectedFormat}`);
    expect(await readFile(join(outputDir, "assets", `${digest}.${expectedFormat}`))).toEqual(bytes);
  });

  it("rejects unsupported audio MIME types before decoding", async () => {
    const root = await mkdtemp(join(tmpdir(), "game3d-audio-mime-"));
    directories.push(root);
    const bytes = musicWav();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const document = createNative3DGame("audio-mime-unsupported");
    document.assets.sfx = { assetId: "sfx-asset", digest, mediaKind: "audio", required: true };

    await expect(buildStandaloneGame3D({
      document,
      outputDir: join(root, "build"),
      resolveAsset: async () => ({ bytes, mimeType: "audio/flac" })
    })).rejects.toThrow("Unsupported export audio sfx");
    expect(validateExportAudio).not.toHaveBeenCalled();
  });
});
