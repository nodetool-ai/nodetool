// Pure-JS RFC 1950/1951/1952 zlib & CRC32 for the QuickJS guest (`node:zlib`),
// backed by bundled `fflate/browser`.
import {
  deflateSync as fflateDeflateRawSync,
  gunzipSync as fflateGunzipSync,
  gzipSync as fflateGzipSync,
  inflateSync as fflateInflateRawSync,
  unzlibSync as fflateUnzlibSync,
  zlibSync as fflateZlibSync
} from "fflate/browser";
import { Transform } from "./stream.mjs";

function toBytes(input) {
  if (typeof input === "string") return new TextEncoder().encode(input);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError("zlib input must be a string, ArrayBuffer, or ArrayBufferView");
}

function toOutput(bytes) {
  return globalThis.Buffer ? globalThis.Buffer.from(bytes) : bytes;
}

function fflateOpts(options) {
  if (!options || typeof options !== "object") return undefined;
  const out = {};
  if (typeof options.level === "number" && options.level >= 0 && options.level <= 9) {
    out.level = options.level;
  }
  if (typeof options.memLevel === "number" && options.memLevel >= 0 && options.memLevel <= 12) {
    out.mem = options.memLevel;
  }
  return out;
}

// IEEE 802.3 CRC-32 table (polynomial 0xEDB88320).
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

/** Matches Node's `zlib.crc32(data[, value])`. */
export function crc32(data, value = 0) {
  const bytes = toBytes(data);
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`The value of "value" must be an unsigned 32-bit integer. Received ${value}`);
  }
  let crc = (value ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function gzipSync(buf, options) {
  return toOutput(fflateGzipSync(toBytes(buf), fflateOpts(options)));
}

export function gunzipSync(buf, options) {
  return toOutput(fflateGunzipSync(toBytes(buf), fflateOpts(options)));
}

export function deflateSync(buf, options) {
  return toOutput(fflateZlibSync(toBytes(buf), fflateOpts(options)));
}

export function inflateSync(buf, options) {
  return toOutput(fflateUnzlibSync(toBytes(buf), fflateOpts(options)));
}

export function deflateRawSync(buf, options) {
  return toOutput(fflateDeflateRawSync(toBytes(buf), fflateOpts(options)));
}

export function inflateRawSync(buf, options) {
  return toOutput(fflateInflateRawSync(toBytes(buf), fflateOpts(options)));
}

export function unzipSync(buf, options) {
  const data = toBytes(buf);
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) {
    return gunzipSync(data, options);
  }
  return inflateSync(data, options);
}

function wrapAsync(syncFn) {
  return function (buf, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = undefined;
    }
    if (typeof callback !== "function") {
      throw new TypeError("The \"callback\" argument must be of type Function");
    }
    queueMicrotask(() => {
      try {
        callback(null, syncFn(buf, options));
      } catch (err) {
        callback(err);
      }
    });
  };
}

export const gzip = wrapAsync(gzipSync);
export const gunzip = wrapAsync(gunzipSync);
export const deflate = wrapAsync(deflateSync);
export const inflate = wrapAsync(inflateSync);
export const deflateRaw = wrapAsync(deflateRawSync);
export const inflateRaw = wrapAsync(inflateRawSync);
export const unzip = wrapAsync(unzipSync);

function createZlibTransform(syncFn, options) {
  const chunks = [];
  let total = 0;
  return new Transform({
    transform(chunk, _encoding, cb) {
      const b = toBytes(chunk);
      chunks.push(b);
      total += b.byteLength;
      cb();
    },
    flush(cb) {
      try {
        const joined = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          joined.set(c, offset);
          offset += c.byteLength;
        }
        this.push(syncFn(joined, options));
        cb();
      } catch (err) {
        cb(err);
      }
    }
  });
}

export const createGzip = (options) => createZlibTransform(gzipSync, options);
export const createGunzip = (options) => createZlibTransform(gunzipSync, options);
export const createDeflate = (options) => createZlibTransform(deflateSync, options);
export const createInflate = (options) => createZlibTransform(inflateSync, options);
export const createDeflateRaw = (options) => createZlibTransform(deflateRawSync, options);
export const createInflateRaw = (options) => createZlibTransform(inflateRawSync, options);
export const createUnzip = (options) => createZlibTransform(unzipSync, options);

export const constants = Object.freeze({
  Z_NO_FLUSH: 0,
  Z_PARTIAL_FLUSH: 1,
  Z_SYNC_FLUSH: 2,
  Z_FULL_FLUSH: 3,
  Z_FINISH: 4,
  Z_BLOCK: 5,
  Z_OK: 0,
  Z_STREAM_END: 1,
  Z_NEED_DICT: 2,
  Z_ERRNO: -1,
  Z_STREAM_ERROR: -2,
  Z_DATA_ERROR: -3,
  Z_MEM_ERROR: -4,
  Z_BUF_ERROR: -5,
  Z_VERSION_ERROR: -6,
  Z_NO_COMPRESSION: 0,
  Z_BEST_SPEED: 1,
  Z_BEST_COMPRESSION: 9,
  Z_DEFAULT_COMPRESSION: -1,
  Z_FILTERED: 1,
  Z_HUFFMAN_ONLY: 2,
  Z_RLE: 3,
  Z_FIXED: 4,
  Z_DEFAULT_STRATEGY: 0,
  Z_DEFAULT_WINDOWBITS: 15,
  Z_DEFAULT_MEMLEVEL: 8,
  Z_DEFAULT_CHUNK: 16384
});

export default {
  constants,
  crc32,
  createDeflate,
  createDeflateRaw,
  createGunzip,
  createGzip,
  createInflate,
  createInflateRaw,
  createUnzip,
  deflate,
  deflateRaw,
  deflateRawSync,
  deflateSync,
  gunzip,
  gunzipSync,
  gzip,
  gzipSync,
  inflate,
  inflateRaw,
  inflateRawSync,
  inflateSync,
  unzip,
  unzipSync
};
