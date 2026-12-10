import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { asyncHfDownloadMock, listFilesMock, repoCache } = vi.hoisted(() => ({
  asyncHfDownloadMock: vi.fn(),
  listFilesMock: vi.fn(),
  repoCache: { dir: "" }
}));

vi.mock("@huggingface/hub", () => ({ listFiles: listFilesMock }));

vi.mock("../src/hf-downloader.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/hf-downloader.js")>();
  return {
    ...original,
    asyncHfDownload: asyncHfDownloadMock,
    hfRepoCacheDir: () => repoCache.dir
  };
});

import { DownloadManager, type DownloadUpdate } from "../src/hf-download-manager.js";

afterEach(() => {
  rmSync(repoCache.dir, { recursive: true, force: true });
});

describe("DownloadManager file counts", () => {
  it("counts files the cache already holds in total_files as well as downloaded_files", async () => {
    repoCache.dir = mkdtempSync(join(tmpdir(), "hf-cached-"));
    const snapshot = join(repoCache.dir, "snapshots", "abc123");
    mkdirSync(snapshot, { recursive: true });
    writeFileSync(join(snapshot, "config.json"), "{}");
    writeFileSync(join(snapshot, "tokenizer.json"), "{}");
    listFilesMock.mockImplementation(async function* () {
      yield { type: "file", path: "config.json", size: 2 };
      yield { type: "file", path: "tokenizer.json", size: 2 };
      yield { type: "file", path: "model.safetensors", size: 10 };
    });
    asyncHfDownloadMock.mockResolvedValue(join(snapshot, "model.safetensors"));
    const updates: DownloadUpdate[] = [];

    await new DownloadManager().startDownload("org/model", {
      onProgress: (update) => updates.push(update)
    });

    expect(asyncHfDownloadMock.mock.calls.map((call) => call[1])).toEqual(["model.safetensors"]);
    for (const update of updates) {
      expect(update.downloaded_files).toBeLessThanOrEqual(update.total_files);
    }
    expect(updates.at(-1)).toMatchObject({ status: "completed", downloaded_files: 3, total_files: 3 });
  });
});
