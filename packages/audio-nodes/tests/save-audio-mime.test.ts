import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLocalWorkspace, type ProcessingContext } from "@nodetool-ai/runtime";
import { SaveAudioNode, encodeWav } from "@nodetool-ai/audio-nodes";

interface SavedAssetCall {
  name: string;
  contentType: string;
  path: string;
}

let dir: string;
let savedAssets: SavedAssetCall[];
let context: ProcessingContext;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nodetool-save-audio-mime-"));
  savedAssets = [];
  const workspace = createLocalWorkspace(dir);
  context = {
    userId: "test-user",
    projectId: null,
    workspace,
    workspaceDir: dir,
    hasModelInterface: (name: string) => name === "createAsset",
    createAsset: async (args: {
      name: string;
      contentType?: string;
      path?: string;
    }) => {
      savedAssets.push({
        name: args.name,
        contentType: args.contentType ?? "",
        path: args.path ?? ""
      });
      return { id: "0123456789abcdef0123456789abcdef" };
    }
  } as unknown as ProcessingContext;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("SaveAudioNode MIME sniffing and filename fallback", () => {
  it("saves workspace WAV assets with audio/wav contentType instead of application/octet-stream", async () => {
    const wav = encodeWav(new Float32Array([0.1, -0.1]), 16000, 1);
    const node = new SaveAudioNode({
      audio: { type: "audio", uri: "", data: wav },
      save_to_workspace: true,
      filename: "tone.wav"
    });
    const result = await node.process(context);

    expect(path.basename(result.path)).toBe("tone.wav");
    expect(savedAssets).toHaveLength(1);
    expect(savedAssets[0].contentType).toBe("audio/wav");
  });

  it("handles whitespace-only filenames without crashing and picks extension from audio bytes", async () => {
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
    const node = new SaveAudioNode({
      audio: { type: "audio", uri: "", data: mp3Bytes },
      save_to_workspace: true,
      filename: "   \t  "
    });
    const result = await node.process(context);

    expect(path.extname(result.path)).toBe(".mp3");
    expect(savedAssets).toHaveLength(1);
    expect(savedAssets[0].contentType).toBe("audio/mpeg");
  });

  it.each([
    { label: "FLAC", bytes: new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0]), ext: ".flac", mime: "audio/flac" },
    { label: "OGG", bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0]), ext: ".ogg", mime: "audio/ogg" },
    {
      label: "M4A",
      bytes: new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
      ext: ".m4a",
      mime: "audio/mp4"
    }
  ])("infers $ext and $mime for extensionless $label saves", async ({ bytes, ext, mime }) => {
    const node = new SaveAudioNode({
      audio: { type: "audio", uri: "", data: bytes },
      save_to_workspace: true,
      filename: "track"
    });
    const result = await node.process(context);

    expect(path.basename(result.path)).toBe(`track${ext}`);
    expect(savedAssets[savedAssets.length - 1].contentType).toBe(mime);
  });
});
