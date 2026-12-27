import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ProjectArchiveError, readProjectArchiveManifest } from "../src/project-archive.js";
import {
  decodeSketchFile,
  SKETCH_THUMBNAIL_ENTRY,
  sketchFileThumbnail
} from "../src/sketch-file.js";
import { unzipBounded } from "../src/unzip-bounded.js";

describe("bounded zip inflation", () => {
  it("rejects an oversized manifest.json in readProjectArchiveManifest without inflating it", () => {
    // 65 MiB of zeros compresses to ~65 KiB.
    const huge = new Uint8Array(65 * 1024 * 1024);
    const zip = zipSync({ "manifest.json": [huge, { level: 9 }] });

    expect(() => readProjectArchiveManifest(zip)).toThrow(ProjectArchiveError);
    expect(() => readProjectArchiveManifest(zip)).toThrow(/decompressed size exceeds/i);
  });

  it("refuses an oversized thumbnail in sketchFileThumbnail", () => {
    // 20 MiB of zeros compresses to ~20 KiB.
    const huge = new Uint8Array(20 * 1024 * 1024);
    const zip = zipSync({ [SKETCH_THUMBNAIL_ENTRY]: [huge, { level: 9 }] });

    expect(sketchFileThumbnail(zip)).toBeNull();
  });

  it("rejects an oversized sketch zip in decodeSketchFile", async () => {
    // 260 MiB of zeros compresses to ~260 KiB.
    const huge = new Uint8Array(260 * 1024 * 1024);
    const zip = zipSync({ "data/layer-1.png": [huge, { level: 9 }] });

    await expect(decodeSketchFile(zip)).rejects.toThrow(/decompressed size exceeds/i);
  });

  it("rejects a STORE zip bomb with forged originalSize=0 in unzipBounded", () => {
    const payloadBytes = 1024 * 1024;
    const entryCount = 513;
    const nameBytes = strToU8("a");
    const localHeaderSize = 30 + nameBytes.byteLength;
    const cdEntrySize = 46 + nameBytes.byteLength;
    const cdOffset = localHeaderSize + payloadBytes;
    const cdSize = cdEntrySize * entryCount;
    const eocdOffset = cdOffset + cdSize;
    const out = new Uint8Array(eocdOffset + 22);
    const view = new DataView(out.buffer);

    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 0, true);
    view.setUint32(18, payloadBytes, true);
    view.setUint32(22, 0, true);
    view.setUint16(26, nameBytes.byteLength, true);
    out.set(nameBytes, 30);

    let offset = cdOffset;
    for (let i = 0; i < entryCount; i += 1) {
      view.setUint32(offset, 0x02014b50, true);
      view.setUint16(offset + 4, 20, true);
      view.setUint16(offset + 6, 20, true);
      view.setUint16(offset + 10, 0, true);
      view.setUint32(offset + 20, payloadBytes, true);
      view.setUint32(offset + 24, 0, true);
      view.setUint16(offset + 28, nameBytes.byteLength, true);
      view.setUint32(offset + 42, 0, true);
      out.set(nameBytes, offset + 46);
      offset += cdEntrySize;
    }

    view.setUint32(eocdOffset, 0x06054b50, true);
    view.setUint16(eocdOffset + 8, entryCount, true);
    view.setUint16(eocdOffset + 10, entryCount, true);
    view.setUint32(eocdOffset + 12, cdSize, true);
    view.setUint32(eocdOffset + 16, cdOffset, true);

    expect(() => unzipBounded(out)).toThrow(/decompressed size exceeds/i);
  });
});
