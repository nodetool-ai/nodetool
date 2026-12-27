/**
 * Pure TypeScript OpenRaster `.sketch.ora` codec for folder-backed sketch sync
 * over `rows.write` (zero `node:*` imports and zero external dependencies so
 * `@nodetool-ai/daemon-store` remains guest-safe).
 *
 * Interoperates with `native/documents/src/sketch_file.cpp` and
 * `packages/project-services/src/sketch-file.ts`:
 * - Externalizes inline raster data URLs (`data:image/png|jpeg|webp;base64,...`)
 *   and `ntlayer:` envelopes from `document.sketch.layers` (`data/<stem>.<ext>`)
 *   and `document.sketch.history[*].layerSnapshots` (`nodetool/history/<i>/<stem>.<ext>`).
 * - Emits OpenRaster `mimetype` (first, stored), `stack.xml` (`version="0.0.5"`
 *   with groups as nested `<stack>` and layers top-of-stack first), externalized
 *   raster entries, and `nodetool/sketch.json`.
 * - On decode, validates ZIP structure, entry count, declared lengths, CRC-32,
 *   and cumulative 64 MiB decode budget across BOTH stored and deflated entries,
 *   then internalizes all raster & history ZIP entries back into `nodetool/sketch.json`.
 */
import {
  SKETCH_LAYER_BLOB_REF_PATTERN,
  SKETCH_LAYER_BLOB_REF_PREFIX,
  isRecord
} from "@nodetool-ai/protocol";

import type { SketchFileCodec } from "./document-writer.js";

/** Async reader resolving a content-addressed `ntlayer:<sha256>` raster blob. */
export type SketchLayerBlobReader = (
  sha256: string
) => Promise<Uint8Array | null>;

export interface EncodeSketchOraOptions {
  /** Optional content-addressed blob reader for `ntlayer:<sha256>` layer refs. */
  readonly readLayerBlob?: SketchLayerBlobReader;
}

const SKETCH_DOCUMENT_ENTRY = "nodetool/sketch.json";
const SKETCH_MIMETYPE = "image/openraster";
const SKETCH_MERGED_ENTRY = "mergedimage.png";
const SKETCH_THUMBNAIL_ENTRY = "Thumbnails/thumbnail.png";
const SKETCH_THUMBNAIL_SIZE = 256;
const MAX_SYNTHETIC_PNG_DIMENSION = 4096;
const ENVELOPE_PREFIX = "ntlayer:";
const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_STACK_DEPTH = 256;
export const MAX_SKETCH_ORA_DECODE_BYTES = 64 * 1024 * 1024;
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

const COMPOSITE_OPS: Readonly<Record<string, string>> = {
  normal: "svg:src-over",
  multiply: "svg:multiply",
  screen: "svg:screen",
  overlay: "svg:overlay",
  darken: "svg:darken",
  lighten: "svg:lighten",
  "color-dodge": "svg:color-dodge",
  "color-burn": "svg:color-burn",
  "hard-light": "svg:hard-light",
  "soft-light": "svg:soft-light",
  difference: "svg:difference",
  exclusion: "svg:exclusion",
  add: "svg:plus"
};

const DATA_URL_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["data:image/png;base64,", "png"],
  ["data:image/jpeg;base64,", "jpg"],
  ["data:image/webp;base64,", "webp"]
];

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
let base64Lookup: Int16Array | null = null;

function getBase64Lookup(): Int16Array {
  if (base64Lookup) return base64Lookup;
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  base64Lookup = table;
  return table;
}

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < len ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < len ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_ALPHABET[(triple >>> 18) & 0x3f]! +
        BASE64_ALPHABET[(triple >>> 12) & 0x3f]! +
        (i + 1 < len ? BASE64_ALPHABET[(triple >>> 6) & 0x3f]! : "=") +
        (i + 2 < len ? BASE64_ALPHABET[triple & 0x3f]! : "=")
    );
  }
  return parts.join("");
}

function decodeBase64(text: string): Uint8Array | null {
  const table = getBase64Lookup();
  const clean: number[] = [];
  let pad = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code === 0x3d) {
      pad += 1;
      continue;
    }
    if (pad > 0 || code >= 128) return null;
    const val = table[code]!;
    if (val < 0) return null;
    clean.push(val);
  }
  const totalQuartets = clean.length + pad;
  if (totalQuartets % 4 !== 0 || pad > 2) return null;
  const outLen = (totalQuartets / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean[i] ?? 0;
    const c1 = clean[i + 1] ?? 0;
    const c2 = i + 2 < clean.length ? clean[i + 2]! : 0;
    const c3 = i + 3 < clean.length ? clean[i + 3]! : 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outPos < outLen) out[outPos++] = (triple >>> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (triple >>> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = triple & 0xff;
  }
  return out;
}

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let bit = 0; bit < 8; bit += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crcTable = table;
  return table;
}

function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = (table[(crc ^ (bytes[i] ?? 0)) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface StoredEntry {
  name: Uint8Array;
  data: Uint8Array;
  crc: number;
  offset: number;
}

function buildStoredZip(files: ReadonlyArray<{ name: string; data: Uint8Array }>): Uint8Array {
  const entries: StoredEntry[] = [];
  let offset = 0;
  let centralDirSize = 0;
  for (const file of files) {
    const nameBytes = utf8Encoder.encode(file.name);
    entries.push({
      name: nameBytes,
      data: file.data,
      crc: crc32(file.data),
      offset
    });
    offset += 30 + nameBytes.byteLength + file.data.byteLength;
    centralDirSize += 46 + nameBytes.byteLength;
  }
  const centralDirOffset = offset;
  const totalSize = centralDirOffset + centralDirSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  let pos = 0;
  for (const entry of entries) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true);
    view.setUint16(pos + 8, 0, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, 0x0021, true);
    view.setUint32(pos + 14, entry.crc, true);
    view.setUint32(pos + 18, entry.data.byteLength, true);
    view.setUint32(pos + 22, entry.data.byteLength, true);
    view.setUint16(pos + 26, entry.name.byteLength, true);
    view.setUint16(pos + 28, 0, true);
    out.set(entry.name, pos + 30);
    pos += 30 + entry.name.byteLength;
    out.set(entry.data, pos);
    pos += entry.data.byteLength;
  }

  for (const entry of entries) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0x0021, true);
    view.setUint32(pos + 16, entry.crc, true);
    view.setUint32(pos + 20, entry.data.byteLength, true);
    view.setUint32(pos + 24, entry.data.byteLength, true);
    view.setUint16(pos + 28, entry.name.byteLength, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, entry.offset, true);
    out.set(entry.name, pos + 46);
    pos += 46 + entry.name.byteLength;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, entries.length, true);
  view.setUint16(pos + 10, entries.length, true);
  view.setUint32(pos + 12, centralDirSize, true);
  view.setUint32(pos + 16, centralDirOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

async function inflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "function") {
    throw new Error("DecompressionStream is not available to read deflated .sketch.ora entries");
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writeDone = writer.write(copy).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Deflated .sketch.ora entry exceeds decode budget");
      }
      chunks.push(value);
    }
    await writeDone;
  } catch (error) {
    await writeDone.catch(() => {});
    throw error;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function findEndOfCentralDirectory(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65_557);
  for (let pos = bytes.byteLength - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLength = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLength === bytes.byteLength) {
        return pos;
      }
    }
  }
  return -1;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function formatNumber(value: number): string {
  return String(value === 0 ? 0 : value);
}

function stemsOf(ids: readonly unknown[]): string[] {
  const used = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const raw = ids[i];
    let stem =
      typeof raw === "string" && raw.length > 0 && raw.length <= 100 && /^[A-Za-z0-9_-]+$/.test(raw)
        ? raw
        : `layer-${i + 1}`;
    while (used.has(stem.toLowerCase())) {
      stem = `${stem}-${i + 1}`;
    }
    used.add(stem.toLowerCase());
    out.push(stem);
  }
  return out;
}

function parseBackgroundColor(value: unknown): [number, number, number, number] {
  if (typeof value !== "string") return [255, 255, 255, 255];
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "transparent") return [0, 0, 0, 0];
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return [
        parseInt(hex[0]! + hex[0]!, 16),
        parseInt(hex[1]! + hex[1]!, 16),
        parseInt(hex[2]! + hex[2]!, 16),
        255
      ];
    }
    if (/^[0-9a-f]{4}$/.test(hex)) {
      return [
        parseInt(hex[0]! + hex[0]!, 16),
        parseInt(hex[1]! + hex[1]!, 16),
        parseInt(hex[2]! + hex[2]!, 16),
        parseInt(hex[3]! + hex[3]!, 16)
      ];
    }
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        255
      ];
    }
    if (/^[0-9a-f]{8}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        parseInt(hex.slice(6, 8), 16)
      ];
    }
  }
  return [255, 255, 255, 255];
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    s1 = (s1 + (bytes[i] ?? 0)) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function zlibStored(raw: Uint8Array): Uint8Array {
  const maxBlock = 65_535;
  const blockCount = Math.max(1, Math.ceil(raw.byteLength / maxBlock));
  const out = new Uint8Array(2 + raw.byteLength + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let outPos = 2;
  let inPos = 0;
  for (let block = 0; block < blockCount; block += 1) {
    const remaining = raw.byteLength - inPos;
    const len = Math.min(maxBlock, remaining);
    const isFinal = block === blockCount - 1 ? 1 : 0;
    const nlen = (~len) & 0xffff;
    out[outPos++] = isFinal;
    out[outPos++] = len & 0xff;
    out[outPos++] = (len >>> 8) & 0xff;
    out[outPos++] = nlen & 0xff;
    out[outPos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(inPos, inPos + len), outPos);
      outPos += len;
      inPos += len;
    }
  }
  const checksum = adler32(raw);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(outPos, checksum, false);
  return out;
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== "function") {
    return zlibStored(raw);
  }
  try {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const cs = new CompressionStream("deflate");
    const writer = cs.writable.getWriter();
    const writeDone = writer.write(copy).then(() => writer.close());
    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(value);
    }
    await writeDone;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch {
    return zlibStored(raw);
  }
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i) & 0xff;
  }
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)), false);
  return out;
}

async function encodeSolidPng(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number]
): Promise<Uint8Array> {
  const w = Math.max(1, Math.min(MAX_SYNTHETIC_PNG_DIMENSION, Math.round(width)));
  const h = Math.max(1, Math.min(MAX_SYNTHETIC_PNG_DIMENSION, Math.round(height)));

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdrData[8] = 1; // 1-bit indexed palette
  ihdrData[9] = 3; // indexed color
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const rowBytes = 1 + Math.ceil(w / 8);
  const rawScanlines = new Uint8Array(h * rowBytes); // filter byte 0 + palette index 0
  const idatPayload = await zlibDeflate(rawScanlines);

  const parts: Uint8Array[] = [
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdrData),
    pngChunk("PLTE", new Uint8Array([rgba[0], rgba[1], rgba[2]]))
  ];
  if (rgba[3] < 255) {
    parts.push(pngChunk("tRNS", new Uint8Array([rgba[3]])));
  }
  parts.push(pngChunk("IDAT", idatPayload), pngChunk("IEND", new Uint8Array(0)));

  let totalLength = 0;
  for (const part of parts) totalLength += part.byteLength;
  const out = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function parseRasterDataUrl(value: unknown): { bytes: Uint8Array; ext: string } | null {
  if (typeof value !== "string") return null;
  for (const [prefix, ext] of DATA_URL_PREFIXES) {
    if (!value.startsWith(prefix)) continue;
    const decoded = decodeBase64(value.slice(prefix.length));
    if (decoded === null) return null;
    return { bytes: decoded, ext };
  }
  return null;
}

function parseLayerEnvelope(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || !value.startsWith(ENVELOPE_PREFIX)) return null;
  const decoded = decodeBase64(value.slice(ENVELOPE_PREFIX.length));
  if (!decoded) return null;
  try {
    const parsed: unknown = JSON.parse(utf8Decoder.decode(decoded));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function detectImageExtension(bytes: Uint8Array): string {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "jpg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return "png";
}

function parseContentAddressedLayerRef(value: unknown): string | null {
  if (typeof value !== "string" || !SKETCH_LAYER_BLOB_REF_PATTERN.test(value)) {
    return null;
  }
  return value.slice(SKETCH_LAYER_BLOB_REF_PREFIX.length);
}

async function reconcileBlobRefForBytes(
  holder: Record<string, unknown>,
  key: string,
  bytes: Uint8Array
): Promise<void> {
  if (key !== "data" || !("blobRef" in holder)) return;
  if (globalThis.crypto?.subtle) {
    const sha = await sha256HexBytesPortable(bytes);
    holder["blobRef"] = `${SKETCH_LAYER_BLOB_REF_PREFIX}${sha}`;
  } else {
    delete holder["blobRef"];
  }
}

async function externalizeLayerData(
  holder: Record<string, unknown>,
  key: string,
  basePath: string,
  images: Map<string, Uint8Array>,
  readLayerBlob?: SketchLayerBlobReader
): Promise<{ path: string; envelope: Record<string, unknown> | null } | null> {
  const value = holder[key];
  const directHash = parseContentAddressedLayerRef(value);
  if (directHash !== null) {
    if (!readLayerBlob) {
      throw new Error(
        `Sketch layer references content-addressed blob "${SKETCH_LAYER_BLOB_REF_PREFIX}${directHash}" but no readLayerBlob callback was provided`
      );
    }
    const blobBytes = await readLayerBlob(directHash);
    if (!blobBytes) {
      throw new Error(
        `Missing content-addressed sketch layer blob "${SKETCH_LAYER_BLOB_REF_PREFIX}${directHash}"`
      );
    }
    const ext = detectImageExtension(blobBytes);
    const path = `${basePath}.${ext}`;
    images.set(path, blobBytes);
    holder[key] = path;
    if (key === "data" && "blobRef" in holder) {
      holder["blobRef"] = `${SKETCH_LAYER_BLOB_REF_PREFIX}${directHash}`;
    }
    return { path, envelope: null };
  }
  const bare = parseRasterDataUrl(value);
  if (bare) {
    const path = `${basePath}.${bare.ext}`;
    images.set(path, bare.bytes);
    holder[key] = path;
    await reconcileBlobRefForBytes(holder, key, bare.bytes);
    return { path, envelope: null };
  }
  const envelope = parseLayerEnvelope(value);
  if (envelope) {
    const innerHash = parseContentAddressedLayerRef(envelope.image);
    if (innerHash !== null) {
      if (!readLayerBlob) {
        throw new Error(
          `Sketch layer envelope references blob "${SKETCH_LAYER_BLOB_REF_PREFIX}${innerHash}" without readLayerBlob`
        );
      }
      const blobBytes = await readLayerBlob(innerHash);
      if (!blobBytes) {
        throw new Error(
          `Missing content-addressed sketch layer blob "${SKETCH_LAYER_BLOB_REF_PREFIX}${innerHash}"`
        );
      }
      const ext = detectImageExtension(blobBytes);
      const path = `${basePath}.${ext}`;
      images.set(path, blobBytes);
      envelope.image = path;
      holder[key] = { ntlayer: envelope };
      if (key === "data" && "blobRef" in holder) {
        holder["blobRef"] = `${SKETCH_LAYER_BLOB_REF_PREFIX}${innerHash}`;
      }
      return { path, envelope };
    }
    const inner = parseRasterDataUrl(envelope.image);
    if (!inner) return null;
    const path = `${basePath}.${inner.ext}`;
    images.set(path, inner.bytes);
    envelope.image = path;
    holder[key] = { ntlayer: envelope };
    await reconcileBlobRefForBytes(holder, key, inner.bytes);
    return { path, envelope };
  }
  const sidecarHash =
    key === "data" && (value === undefined || value === null || value === "")
      ? parseContentAddressedLayerRef(holder["blobRef"])
      : null;
  if (sidecarHash !== null) {
    if (!readLayerBlob) {
      throw new Error(
        `Sketch layer references content-addressed blob "${SKETCH_LAYER_BLOB_REF_PREFIX}${sidecarHash}" but no readLayerBlob callback was provided`
      );
    }
    const blobBytes = await readLayerBlob(sidecarHash);
    if (!blobBytes) {
      throw new Error(
        `Missing content-addressed sketch layer blob "${SKETCH_LAYER_BLOB_REF_PREFIX}${sidecarHash}"`
      );
    }
    const ext = detectImageExtension(blobBytes);
    const path = `${basePath}.${ext}`;
    images.set(path, blobBytes);
    holder[key] = path;
    return { path, envelope: null };
  }
  return null;
}

function isImageArchivePath(path: string): boolean {
  let rest: string;
  if (path.startsWith("data/")) rest = path.slice(5);
  else if (path.startsWith("nodetool/history/")) rest = path.slice(17);
  else return false;
  const slash = rest.indexOf("/");
  let name = rest;
  if (slash !== -1) {
    if (slash === 0) return false;
    name = rest.slice(slash + 1);
    if (name.includes("/")) return false;
  }
  return (
    (name.length > 4 && name.endsWith(".png")) ||
    (name.length > 4 && name.endsWith(".jpg")) ||
    (name.length > 5 && name.endsWith(".webp"))
  );
}

function dataUrlForPath(path: string, bytes: Uint8Array): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const mime = ext === "jpg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
  return `data:${mime};base64,${encodeBase64(bytes)}`;
}

interface StackEntry {
  layer: Record<string, unknown>;
  path: string;
  x: number;
  y: number;
}

function layerAttributes(layer: Record<string, unknown>): string {
  const rawName = layer.name !== undefined && layer.name !== null ? layer.name : layer.id;
  const name = rawName !== undefined && rawName !== null ? String(rawName) : "";
  const blend = typeof layer.blendMode === "string" ? layer.blendMode : "normal";
  const compositeOp = COMPOSITE_OPS[blend] ?? "svg:src-over";
  const hidden = layer.visible === false;
  const opacity = finiteNumber(layer.opacity, 1);
  return `name="${escapeXml(name)}" opacity="${formatNumber(opacity)}" visibility="${hidden ? "hidden" : "visible"}" composite-op="${compositeOp}"`;
}

function buildStackXml(width: number, height: number, entries: readonly StackEntry[]): string {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (typeof entry.layer.id === "string") ids.add(entry.layer.id);
  }
  const children = new Map<string, StackEntry[]>();
  const top: StackEntry[] = [];
  for (const entry of entries) {
    const parentId = typeof entry.layer.parentId === "string" ? entry.layer.parentId : "";
    if (parentId && ids.has(parentId)) {
      const list = children.get(parentId) ?? [];
      list.push(entry);
      children.set(parentId, list);
    } else {
      top.push(entry);
    }
  }
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<image version="0.0.5" w="${formatNumber(width)}" h="${formatNumber(height)}">`,
    "  <stack>"
  ];
  const emitLevel = (level: readonly StackEntry[], depth: number): void => {
    if (depth > MAX_STACK_DEPTH) {
      throw new Error("The groups of the sketch nest too deep for stack.xml");
    }
    const indent = "  ".repeat(depth);
    for (let i = level.length - 1; i >= 0; i -= 1) {
      const entry = level[i]!;
      const layer = entry.layer;
      if (layer.type === "group") {
        lines.push(`${indent}<stack ${layerAttributes(layer)}>`);
        const id = typeof layer.id === "string" ? layer.id : "";
        const sub = id ? children.get(id) : undefined;
        if (sub) emitLevel(sub, depth + 1);
        lines.push(`${indent}</stack>`);
      } else if (entry.path) {
        lines.push(
          `${indent}<layer ${layerAttributes(layer)} src="${escapeXml(entry.path)}" x="${formatNumber(entry.x)}" y="${formatNumber(entry.y)}"/>`
        );
      }
    }
  };
  emitLevel(top, 2);
  lines.push("  </stack>", "</image>", "");
  return lines.join("\n");
}

function sketchRecordsOf(file: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const doc = isRecord(file.document) ? file.document : null;
  const sketch = doc && isRecord(doc.sketch) ? doc.sketch : null;
  const list = sketch && Array.isArray(sketch[key]) ? sketch[key] : null;
  if (!list) return [];
  return list.filter(isRecord);
}

export async function encodeSketchOra(
  jsonText: string,
  options: EncodeSketchOraOptions = {}
): Promise<Uint8Array> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("The document text of the sketch is not valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new Error("The document text of the sketch is not a JSON object");
  }
  const file = structuredClone(parsed);
  const width = finiteNumber(file.width, 1024);
  const height = finiteNumber(file.height, 1024);
  const images = new Map<string, Uint8Array>();

  const layers = sketchRecordsOf(file, "layers");
  const stems = stemsOf(layers.map((layer) => layer.id));
  const stack: StackEntry[] = [];
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i]!;
    const hasRaster = "data" in layer || "blobRef" in layer;
    const ext = hasRaster
      ? await externalizeLayerData(
          layer,
          "data",
          `data/${stems[i]!}`,
          images,
          options.readLayerBlob
        )
      : null;
    let path = "";
    let x = 0;
    let y = 0;
    if (ext && ext.path.endsWith(".png")) {
      const transform = isRecord(layer.transform) ? layer.transform : null;
      const bounds =
        ext.envelope && isRecord(ext.envelope.bounds)
          ? ext.envelope.bounds
          : isRecord(layer.contentBounds)
            ? layer.contentBounds
            : null;
      path = ext.path;
      x = Math.floor(finiteNumber(bounds?.x, 0) + finiteNumber(transform?.x, 0) + 0.5);
      y = Math.floor(finiteNumber(bounds?.y, 0) + finiteNumber(transform?.y, 0) + 0.5);
    }
    stack.push({ layer, path, x, y });
  }

  const history = sketchRecordsOf(file, "history");
  for (let entryIndex = 0; entryIndex < history.length; entryIndex += 1) {
    const rawSnapshots = history[entryIndex]?.layerSnapshots;
    const snapshots = isRecord(rawSnapshots) ? rawSnapshots : null;
    if (!snapshots) continue;
    const keys = Object.keys(snapshots);
    const snapshotStems = stemsOf(keys);
    for (let i = 0; i < keys.length; i += 1) {
      await externalizeLayerData(
        snapshots,
        keys[i]!,
        `nodetool/history/${entryIndex}/${snapshotStems[i]!}`,
        images,
        options.readLayerBlob
      );
    }
  }

  const bg = parseBackgroundColor(file.background_color);
  const mergedWidth = Math.max(1, Math.round(width));
  const mergedHeight = Math.max(1, Math.round(height));
  const thumbScale = Math.min(1, SKETCH_THUMBNAIL_SIZE / Math.max(mergedWidth, mergedHeight));
  const thumbWidth = Math.max(1, Math.round(mergedWidth * thumbScale));
  const thumbHeight = Math.max(1, Math.round(mergedHeight * thumbScale));
  const [mergedPng, thumbnailPng] = await Promise.all([
    encodeSolidPng(mergedWidth, mergedHeight, bg),
    encodeSolidPng(thumbWidth, thumbHeight, bg)
  ]);

  const zipFiles: Array<{ name: string; data: Uint8Array }> = [
    { name: "mimetype", data: utf8Encoder.encode(SKETCH_MIMETYPE) },
    { name: "stack.xml", data: utf8Encoder.encode(buildStackXml(width, height, stack)) },
    { name: SKETCH_MERGED_ENTRY, data: mergedPng },
    { name: SKETCH_THUMBNAIL_ENTRY, data: thumbnailPng }
  ];
  for (const [path, bytes] of images.entries()) {
    zipFiles.push({ name: path, data: bytes });
  }
  zipFiles.push({
    name: SKETCH_DOCUMENT_ENTRY,
    data: utf8Encoder.encode(`${JSON.stringify(file, null, 2)}\n`)
  });
  return buildStoredZip(zipFiles);
}

class DecodeBudget {
  private used = 0;
  constructor(private readonly limit: number) {}

  charge(bytes: number): void {
    if (bytes < 0 || bytes > this.limit || this.used > this.limit - bytes) {
      throw new Error("The .sketch.ora archive exceeds the decode memory budget");
    }
    this.used += bytes;
  }
}

function base64Length(rawBytes: number): number {
  return Math.ceil(rawBytes / 3) * 4;
}

async function readZipArchive(
  bytes: Uint8Array,
  maxBytes: number = MAX_SKETCH_ORA_DECODE_BYTES
): Promise<Map<string, Uint8Array>> {
  if (bytes.byteLength < 22) {
    throw new Error("The file is not a valid zip archive");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) {
    throw new Error("The file is not a valid zip archive");
  }
  const eocdOffset = findEndOfCentralDirectory(bytes, view);
  if (eocdOffset < 0) {
    throw new Error("The zip archive has no end-of-central-directory record");
  }
  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (entryCount > MAX_ARCHIVE_ENTRIES) {
    throw new Error(`The zip archive exceeds the maximum entry count (${MAX_ARCHIVE_ENTRIES})`);
  }
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("The zip archive central directory is out of bounds");
  }

  const entries = new Map<string, Uint8Array>();
  const budget = new DecodeBudget(maxBytes);
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > cdOffset + cdSize) {
      throw new Error("The zip archive central directory is truncated");
    }
    if (view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error("The zip archive central directory header is corrupt");
    }
    const method = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error("The zip archive central directory entry is truncated");
    }
    const name = utf8Decoder.decode(bytes.subarray(pos + 46, nameEnd));
    pos = nameEnd + extraLen + commentLen;

    if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`The zip local header for "${name}" is corrupt`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.byteLength) {
      throw new Error(`The zip entry "${name}" extends past end of file`);
    }

    // Charge declared uncompressed size against cumulative budget for BOTH stored and deflated entries.
    budget.charge(uncompSize);

    let extracted: Uint8Array;
    if (method === 0) {
      if (compSize !== uncompSize) {
        throw new Error(`Stored zip entry "${name}" has mismatched compressed and uncompressed sizes`);
      }
      extracted = bytes.subarray(dataStart, dataEnd);
    } else if (method === 8) {
      extracted = await inflateRaw(bytes.subarray(dataStart, dataEnd), uncompSize);
    } else {
      throw new Error(`Unsupported zip compression method ${method} for "${name}"`);
    }

    if (extracted.byteLength !== uncompSize) {
      throw new Error(`Zip entry "${name}" decoded to ${extracted.byteLength} bytes, expected ${uncompSize}`);
    }
    if (crc32(extracted) !== expectedCrc) {
      throw new Error(`Zip entry "${name}" failed CRC-32 verification`);
    }
    entries.set(name, extracted);
  }
  return entries;
}

function internalizeLayerData(
  holder: Record<string, unknown>,
  key: string,
  archive: ReadonlyMap<string, Uint8Array>,
  budget: DecodeBudget
): boolean {
  const value = holder[key];
  if (typeof value === "string") {
    if (!isImageArchivePath(value)) return false;
    const bytes = archive.get(value);
    if (!bytes) return false;
    budget.charge(32 + base64Length(bytes.byteLength));
    holder[key] = dataUrlForPath(value, bytes);
    if (key === "data") {
      delete holder["blobRef"];
    }
    return true;
  }
  if (!isRecord(value) || !isRecord(value.ntlayer)) return false;
  const envelope = { ...value.ntlayer };
  let internalized = false;
  if (typeof envelope.image === "string" && isImageArchivePath(envelope.image)) {
    const bytes = archive.get(envelope.image);
    if (!bytes) return false;
    budget.charge(32 + base64Length(bytes.byteLength));
    envelope.image = dataUrlForPath(envelope.image, bytes);
    internalized = true;
  }
  const serialized = JSON.stringify(envelope);
  const encodedBytes = utf8Encoder.encode(serialized);
  budget.charge(ENVELOPE_PREFIX.length + base64Length(encodedBytes.byteLength));
  holder[key] = `${ENVELOPE_PREFIX}${encodeBase64(encodedBytes)}`;
  if (internalized && key === "data") {
    delete holder["blobRef"];
  }
  return internalized;
}

export async function decodeSketchOra(
  bytes: Uint8Array,
  maxBytes: number = MAX_SKETCH_ORA_DECODE_BYTES
): Promise<string> {
  const archive = await readZipArchive(bytes, maxBytes);
  const mimetypeBytes = archive.get("mimetype");
  if (mimetypeBytes !== undefined) {
    const mimetype = utf8Decoder.decode(mimetypeBytes).trim();
    if (mimetype !== SKETCH_MIMETYPE) {
      throw new Error(`The file's mimetype must be "${SKETCH_MIMETYPE}"`);
    }
  }
  const jsonBytes = archive.get(SKETCH_DOCUMENT_ENTRY);
  if (!jsonBytes) {
    // Plain OpenRaster archive (e.g. Krita/GIMP) with no `nodetool/sketch.json`:
    // return empty string so document-writer never mistakes it for a tracked NodeTool sketch.
    return "";
  }
  const jsonText = utf8Decoder.decode(jsonBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error(`The ${SKETCH_DOCUMENT_ENTRY} of the file is not valid JSON`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`The ${SKETCH_DOCUMENT_ENTRY} of the file is not a JSON object`);
  }

  const docBudget = new DecodeBudget(maxBytes);
  docBudget.charge(jsonBytes.byteLength);
  for (const layer of sketchRecordsOf(parsed, "layers")) {
    if ("data" in layer) {
      internalizeLayerData(layer, "data", archive, docBudget);
    }
  }
  for (const entry of sketchRecordsOf(parsed, "history")) {
    const rawSnapshots = entry.layerSnapshots;
    const snapshots = isRecord(rawSnapshots) ? rawSnapshots : null;
    if (!snapshots) continue;
    for (const key of Object.keys(snapshots)) {
      internalizeLayerData(snapshots, key, archive, docBudget);
    }
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** Default pure-TS `.sketch.ora` codec used when no host-supplied codec is provided on v2 daemons. */
export const defaultSketchOraCodec: SketchFileCodec = {
  encode: (jsonText) => encodeSketchOra(jsonText),
  decode: decodeSketchOra
};

// ── Host-Side OpenRaster Materializer (D2 §4, D5 §2, CARBON-WASM-DOC-R2-1) ──

export interface SketchMaterializeRow {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly backgroundColor: string;
  readonly workflowId?: string | null;
  readonly revision: number;
  readonly document: unknown;
  readonly filePath?: string | null;
}

export interface SketchCheckpointBackend {
  checkpoint(req: {
    userId: string;
    kind: "image_document";
    id: string;
    expectedRevision?: number;
    name?: string;
    saveType?: "autosave" | "manual" | "checkpoint";
    materializedFileBytes?: Uint8Array;
    materializedFileHash?: string;
  }): Promise<{
    kind: string;
    id: string;
    revision: number;
    updatedAt: string;
    fileHash?: string;
    versionId?: string;
  }>;
}

export interface PackedSketchOra {
  readonly bytes: Uint8Array;
  readonly hash: string;
  readonly filePath: string;
}

async function sha256HexBytesPortable(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto subtle.digest is required to hash materialized .sketch.ora bytes");
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.byteLength; i += 1) {
    hex += view[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

function sanitizeSketchFileStem(name: string, fallbackId: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : fallbackId;
}

/** Build the canonical `Sketches/<name>.sketch.ora` project-relative path. */
export function sketchOraPathForRow(row: Pick<SketchMaterializeRow, "id" | "name" | "filePath">): string {
  if (typeof row.filePath === "string" && row.filePath.trim().length > 0) {
    return row.filePath.trim();
  }
  return `Sketches/${sanitizeSketchFileStem(row.name, row.id)}.sketch.ora`;
}

/** Build the `nodetool.sketch` v1 JSON envelope from an `image_documents` row. */
export function buildSketchOraEnvelopeJson(row: SketchMaterializeRow): string {
  let docObj: unknown = row.document;
  if (typeof docObj === "string") {
    try {
      docObj = JSON.parse(docObj);
    } catch {
      docObj = {};
    }
  }
  const normalizedDoc = isRecord(docObj)
    ? isRecord(docObj["sketch"])
      ? docObj
      : { sketch: docObj, layerBindings: [] }
    : { sketch: { layers: [] }, layerBindings: [] };

  return JSON.stringify({
    format: "nodetool.sketch",
    version: 1,
    id: row.id,
    width: row.width,
    height: row.height,
    background_color: row.backgroundColor,
    workflow_id: row.workflowId ?? null,
    document: normalizedDoc
  });
}

/**
 * Pack `Sketches/<name>.sketch.ora` from `image_documents.document` +
 * content-addressed `ntlayer:<sha256>` blobs outside `nodetool-daemon` and
 * `native/document-cores/`.
 */
export async function packSketchOra(
  row: SketchMaterializeRow,
  readLayerBlob?: SketchLayerBlobReader
): Promise<PackedSketchOra> {
  const envelopeJson = buildSketchOraEnvelopeJson(row);
  const bytes = await encodeSketchOra(envelopeJson, { readLayerBlob });
  const hash = await sha256HexBytesPortable(bytes);
  return {
    bytes,
    hash,
    filePath: sketchOraPathForRow(row)
  };
}

export interface MaterializeSketchOraArgs {
  readonly row: SketchMaterializeRow;
  readonly backend: SketchCheckpointBackend;
  readonly readLayerBlob?: SketchLayerBlobReader;
  readonly saveType?: "autosave" | "manual" | "checkpoint";
  readonly name?: string;
}

export interface MaterializeSketchOraResult {
  readonly filePath: string;
  readonly fileHash: string;
  readonly revision: number;
  readonly versionId?: string;
}

/**
 * Pack `Sketches/<name>.sketch.ora` and publish atomically through
 * `DocumentBackend.checkpoint({ kind: "image_document", id, expectedRevision,
 * materializedFileBytes, materializedFileHash })`.
 *
 * Passing `expectedRevision: row.revision` ensures any concurrent live edit
 * refuses stale bytes with `409 revision_conflict` (`CARBON-WASM-DOC-R2-1`)
 * instead of clearing `file_hash = NULL` with stale pixels.
 */
export async function materializeSketchOra(
  args: MaterializeSketchOraArgs
): Promise<MaterializeSketchOraResult> {
  const packed = await packSketchOra(args.row, args.readLayerBlob);
  const outcome = await args.backend.checkpoint({
    userId: args.row.userId,
    kind: "image_document",
    id: args.row.id,
    expectedRevision: args.row.revision,
    ...(args.name !== undefined && { name: args.name }),
    ...(args.saveType !== undefined && { saveType: args.saveType }),
    materializedFileBytes: packed.bytes,
    materializedFileHash: packed.hash
  });
  return {
    filePath: packed.filePath,
    fileHash: outcome.fileHash ?? packed.hash,
    revision: outcome.revision,
    ...(outcome.versionId !== undefined && { versionId: outcome.versionId })
  };
}

export interface ReconcileDirtySketchesArgs {
  /** Return dirty `image_documents` rows where `file_hash IS NULL`. */
  readonly listDirtyRows: () => Promise<readonly SketchMaterializeRow[]>;
  readonly backend: SketchCheckpointBackend;
  readonly readLayerBlobForRow?: (
    row: SketchMaterializeRow
  ) => SketchLayerBlobReader | undefined;
}

export interface ReconcileDirtySketchesResult {
  readonly reconciled: readonly string[];
  readonly conflicts: readonly string[];
  readonly failed: ReadonlyArray<{ readonly id: string; readonly error: string }>;
}

function isRevisionConflictError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  return (
    error["conflictCode"] === "revision_conflict" ||
    (error["status"] === 409 && error["code"] === "revision_conflict")
  );
}

/**
 * Host startup dirty-row reconciliation for `image_documents` rows with
 * `file_hash IS NULL` (D2 §4, D5 §2).
 */
export async function reconcileDirtySketches(
  args: ReconcileDirtySketchesArgs
): Promise<ReconcileDirtySketchesResult> {
  const dirtyRows = await args.listDirtyRows();
  const reconciled: string[] = [];
  const conflicts: string[] = [];
  const failed: Array<{ readonly id: string; readonly error: string }> = [];

  for (const row of dirtyRows) {
    try {
      await materializeSketchOra({
        row,
        backend: args.backend,
        readLayerBlob: args.readLayerBlobForRow?.(row),
        saveType: "autosave"
      });
      reconciled.push(row.id);
    } catch (error) {
      if (isRevisionConflictError(error)) {
        conflicts.push(row.id);
      } else {
        failed.push({
          id: row.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  return { reconciled, conflicts, failed };
}
