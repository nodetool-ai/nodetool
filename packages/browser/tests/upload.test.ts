import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CdpPage } from "../src/cdp-page.js";
import { uploadAssetToInput } from "../src/upload.js";

describe("uploadAssetToInput", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    "../escape.txt",
    "dir/file.txt",
    "dir\\file.txt",
    ".",
    "..",
    "",
    "bad\0name.txt"
  ])(
    "rejects invalid file_name %j without falling back to DataTransfer",
    async (badName) => {
      const setFileInputFiles = vi.fn(async () => undefined);
      const evaluate = vi.fn(async () => true);
      const page = {
        setFileInputFiles,
        evaluate
      } as unknown as CdpPage;

      await expect(
        uploadAssetToInput(page, {
          index: 0,
          file_b64: Buffer.from("hello").toString("base64"),
          file_name: badName,
          mime_type: "text/plain"
        })
      ).rejects.toThrow(/Invalid upload file_name/);

      expect(setFileInputFiles).not.toHaveBeenCalled();
      expect(evaluate).not.toHaveBeenCalled();
    }
  );

  it("removes the temporary upload directory when native setFileInputFiles fails and falls back to DataTransfer", async () => {
    let nativeFilePath = "";
    const setFileInputFiles = vi.fn(async (_sel: string, files: string[]) => {
      nativeFilePath = files[0] ?? "";
      expect(existsSync(nativeFilePath)).toBe(true);
      throw new Error("Path not reachable by remote Chrome");
    });
    const evaluate = vi.fn(async () => true);
    const page = {
      setFileInputFiles,
      evaluate
    } as unknown as CdpPage;

    const result = await uploadAssetToInput(page, {
      index: 0,
      file_b64: Buffer.from("payload").toString("base64"),
      file_name: "photo.png",
      mime_type: "image/png"
    });

    expect(result).toEqual({
      uploaded: true,
      file_name: "photo.png",
      bytes: 7,
      via: "data_transfer"
    });
    expect(nativeFilePath).not.toBe("");
    expect(existsSync(path.dirname(nativeFilePath))).toBe(false);
  });

  it("removes the temporary upload directory when fs.writeFile fails", async () => {
    const realMkdtemp = fs.mkdtemp.bind(fs);
    let createdDir = "";
    vi.spyOn(fs, "mkdtemp").mockImplementation(async (prefix, opts) => {
      createdDir = await realMkdtemp(prefix, opts);
      return createdDir;
    });
    vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("ENOSPC"));

    const evaluate = vi.fn(async () => true);
    const page = {
      setFileInputFiles: vi.fn(async () => undefined),
      evaluate
    } as unknown as CdpPage;

    const result = await uploadAssetToInput(page, {
      index: 0,
      file_b64: Buffer.from("payload").toString("base64"),
      file_name: "clip.mp4",
      mime_type: "video/mp4"
    });

    expect(result.via).toBe("data_transfer");
    expect(createdDir).not.toBe("");
    expect(existsSync(createdDir)).toBe(false);
  });
});
