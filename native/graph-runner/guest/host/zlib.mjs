// Pure-JS RFC 1950/1951/1952 zlib & CRC32 for the QuickJS guest (`node:zlib`),
// backed by bundled `fflate/browser` with full container header, trailer,
// CRC32, ISIZE, Adler-32, and multi-member gzip validation.
import {
  Deflate as FflateDeflate,
  Gzip as FflateGzip,
  Inflate as FflateInflate,
  Zlib as FflateZlib,
  deflateSync as fflateDeflateRawSync,
  gzipSync as fflateGzipSync,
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

function copyBytes(bytes) {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

function concatU8(a, b) {
  if (a.length === 0) return copyBytes(b);
  if (b.length === 0) return copyBytes(a);
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function toOutput(bytes) {
  return globalThis.Buffer ? globalThis.Buffer.from(bytes) : bytes;
}

function zlibError(message, code, errno) {
  const err = new Error(message);
  err.code = code;
  err.errno = errno;
  return err;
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

const ADLER_MOD = 65521;

function updateAdler32(state, bytes) {
  let s1 = state.s1;
  let s2 = state.s2;
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const end = Math.min(len, i + 5552);
    for (; i < end; i++) {
      s1 += bytes[i];
      s2 += s1;
    }
    s1 %= ADLER_MOD;
    s2 %= ADLER_MOD;
  }
  state.s1 = s1;
  state.s2 = s2;
}

function finishAdler32(state) {
  return (((state.s2 & 0xffff) << 16) | (state.s1 & 0xffff)) >>> 0;
}

// Try to parse an RFC 1952 gzip header from `buf`.
// Returns header byte length, or -1 if more bytes are needed.
// Throws Z_DATA_ERROR on invalid magic, method, flags, or header CRC16.
function parseGzipHeader(buf) {
  if (buf.length < 2) return -1;
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) {
    throw zlibError("incorrect header check", "Z_DATA_ERROR", -3);
  }
  if (buf.length < 10) return -1;
  if (buf[2] !== 8) {
    throw zlibError("unknown compression method", "Z_DATA_ERROR", -3);
  }
  const flg = buf[3];
  if ((flg & 0xe0) !== 0) {
    throw zlibError("unknown header flags set", "Z_DATA_ERROR", -3);
  }
  let pos = 10;
  if (flg & 0x04) {
    // FEXTRA
    if (buf.length < pos + 2) return -1;
    const xlen = buf[pos] | (buf[pos + 1] << 8);
    pos += 2;
    if (buf.length < pos + xlen) return -1;
    pos += xlen;
  }
  if (flg & 0x08) {
    // FNAME (NUL-terminated)
    while (pos < buf.length && buf[pos] !== 0) pos++;
    if (pos >= buf.length) return -1;
    pos += 1;
  }
  if (flg & 0x10) {
    // FCOMMENT (NUL-terminated)
    while (pos < buf.length && buf[pos] !== 0) pos++;
    if (pos >= buf.length) return -1;
    pos += 1;
  }
  if (flg & 0x02) {
    // FHCRC
    if (buf.length < pos + 2) return -1;
    const expectedHcrc = buf[pos] | (buf[pos + 1] << 8);
    const actualHcrc = crc32(buf.subarray(0, pos)) & 0xffff;
    if (actualHcrc !== expectedHcrc) {
      throw zlibError("header crc mismatch", "Z_DATA_ERROR", -3);
    }
    pos += 2;
  }
  return pos;
}

// Incremental RFC 1952 gzip decoder supporting concatenated members and full
// CRC32 + ISIZE validation.
class GzipDecoder {
  constructor(onData) {
    this.onData = onData;
    this.state = "header"; // "header" | "body" | "trailer" | "between"
    this.buf = new Uint8Array(0);
    this.inflater = null;
    this.memberCrc = 0;
    this.memberSize = 0;
    this.membersDecoded = 0;
  }

  push(chunk, final = false) {
    const input = chunk.length > 0 ? copyBytes(chunk) : chunk;
    if (this.state === "body") {
      this._pushBody(input);
    } else if (input.length > 0) {
      this.buf = concatU8(this.buf, input);
    }
    this._drain();
    if (final) {
      if (this.state === "between" && this.buf.length === 0 && this.membersDecoded > 0) {
        return;
      }
      if (this.state === "body" && this.inflater) {
        this.inflater.push(new Uint8Array(0), true);
      }
      throw zlibError("unexpected end of file", "Z_BUF_ERROR", -5);
    }
  }

  _startMember() {
    this.memberCrc = 0;
    this.memberSize = 0;
    this.inflater = new FflateInflate((decoded) => {
      if (decoded.length > 0) {
        const owned = copyBytes(decoded);
        this.memberCrc = crc32(owned, this.memberCrc);
        this.memberSize = (this.memberSize + owned.length) >>> 0;
        this.onData(owned);
      }
    });
    this.state = "body";
  }

  _pushBody(bytes) {
    if (bytes.length === 0) return;
    this.inflater.push(bytes, false);
    if (this.inflater.s && this.inflater.s.f && !this.inflater.s.l) {
      const skip = (this.inflater.s.p + 7) >> 3;
      const tail = this.inflater.p ? copyBytes(this.inflater.p.subarray(skip)) : new Uint8Array(0);
      this.inflater = null;
      this.buf = tail;
      this.state = "trailer";
    }
  }

  _drain() {
    for (;;) {
      if (this.state === "between") {
        if (this.buf.length === 0) return;
        this.state = "header";
      }
      if (this.state === "header") {
        const hdrLen = parseGzipHeader(this.buf);
        if (hdrLen < 0) return;
        const remainder = copyBytes(this.buf.subarray(hdrLen));
        this.buf = new Uint8Array(0);
        this._startMember();
        if (remainder.length > 0) {
          this._pushBody(remainder);
          if (this.state === "body") return;
          continue;
        }
        return;
      }
      if (this.state === "trailer") {
        if (this.buf.length < 8) return;
        const t = this.buf;
        const expectedCrc = (t[0] | (t[1] << 8) | (t[2] << 16) | (t[3] << 24)) >>> 0;
        const expectedSize = (t[4] | (t[5] << 8) | (t[6] << 16) | (t[7] << 24)) >>> 0;
        if (this.memberCrc !== expectedCrc) {
          throw zlibError("incorrect data check", "Z_DATA_ERROR", -3);
        }
        if (this.memberSize !== expectedSize) {
          throw zlibError("incorrect length check", "Z_DATA_ERROR", -3);
        }
        this.membersDecoded += 1;
        this.buf = copyBytes(this.buf.subarray(8));
        this.state = "between";
        continue;
      }
      return;
    }
  }
}

// Incremental RFC 1950 zlib decoder with header FCHECK and Adler-32 validation.
class ZlibDecoder {
  constructor(onData, opts) {
    this.onData = onData;
    this.opts = opts;
    this.state = "header"; // "header" | "body" | "trailer" | "done"
    this.buf = new Uint8Array(0);
    this.inflater = null;
    this.adler = { s1: 1, s2: 0 };
  }

  push(chunk, final = false) {
    if (this.state === "done") return;
    const input = chunk.length > 0 ? copyBytes(chunk) : chunk;
    if (this.state === "body") {
      this._pushBody(input);
    } else if (input.length > 0) {
      this.buf = concatU8(this.buf, input);
    }
    this._drain();
    if (final) {
      if (this.state === "done") return;
      if (this.state === "body" && this.inflater) {
        this.inflater.push(new Uint8Array(0), true);
      }
      throw zlibError("unexpected end of file", "Z_BUF_ERROR", -5);
    }
  }

  _pushBody(bytes) {
    if (bytes.length === 0) return;
    this.inflater.push(bytes, false);
    if (this.inflater.s && this.inflater.s.f && !this.inflater.s.l) {
      const skip = (this.inflater.s.p + 7) >> 3;
      const tail = this.inflater.p ? copyBytes(this.inflater.p.subarray(skip)) : new Uint8Array(0);
      this.inflater = null;
      this.buf = tail;
      this.state = "trailer";
    }
  }

  _drain() {
    for (;;) {
      if (this.state === "header") {
        if (this.buf.length < 2) return;
        const cmf = this.buf[0];
        const flg = this.buf[1];
        if ((cmf & 0x0f) !== 8 || (cmf >>> 4) > 7 || (((cmf << 8) | flg) % 31) !== 0) {
          throw zlibError("incorrect header check", "Z_DATA_ERROR", -3);
        }
        const hasDict = (flg & 0x20) !== 0;
        const hdrLen = hasDict ? 6 : 2;
        if (this.buf.length < hdrLen) return;
        if (hasDict && !this.opts?.dictionary) {
          throw zlibError("need dictionary", "Z_NEED_DICT", 2);
        }
        const remainder = copyBytes(this.buf.subarray(hdrLen));
        this.buf = new Uint8Array(0);
        this.adler = { s1: 1, s2: 0 };
        this.inflater = new FflateInflate(this.opts, (decoded) => {
          if (decoded.length > 0) {
            const owned = copyBytes(decoded);
            updateAdler32(this.adler, owned);
            this.onData(owned);
          }
        });
        this.state = "body";
        if (remainder.length > 0) {
          this._pushBody(remainder);
          if (this.state === "body") return;
          continue;
        }
        return;
      }
      if (this.state === "trailer") {
        if (this.buf.length < 4) return;
        const t = this.buf;
        const expected = ((t[0] << 24) | (t[1] << 16) | (t[2] << 8) | t[3]) >>> 0;
        const actual = finishAdler32(this.adler);
        if (actual !== expected) {
          throw zlibError("incorrect data check", "Z_DATA_ERROR", -3);
        }
        this.buf = new Uint8Array(0);
        this.state = "done";
        return;
      }
      return;
    }
  }
}

class RawInflateDecoder {
  constructor(onData, opts) {
    this.inflater = new FflateInflate(opts, (decoded) => {
      if (decoded.length > 0) onData(copyBytes(decoded));
    });
  }

  push(chunk, final = false) {
    const input = chunk.length > 0 ? copyBytes(chunk) : chunk;
    if (input.length > 0 || final) {
      this.inflater.push(input, final);
    }
  }
}

class UnzipDecoder {
  constructor(onData, opts) {
    this.onData = onData;
    this.opts = opts;
    this.buf = new Uint8Array(0);
    this.inner = null;
  }

  push(chunk, final = false) {
    const input = chunk.length > 0 ? copyBytes(chunk) : chunk;
    if (this.inner) {
      this.inner.push(input, final);
      return;
    }
    if (input.length > 0) {
      this.buf = concatU8(this.buf, input);
    }
    if (this.buf.length < 2) {
      if (final) {
        throw zlibError("unexpected end of file", "Z_BUF_ERROR", -5);
      }
      return;
    }
    const isGzip = this.buf[0] === 0x1f && this.buf[1] === 0x8b;
    this.inner = isGzip
      ? new GzipDecoder(this.onData)
      : new ZlibDecoder(this.onData, this.opts);
    const pending = this.buf;
    this.buf = new Uint8Array(0);
    this.inner.push(pending, final);
  }
}

function runDecoderSync(decoderCtor, input, options) {
  const chunks = [];
  let total = 0;
  const decoder = new decoderCtor((out) => {
    chunks.push(out);
    total += out.length;
  }, fflateOpts(options));
  decoder.push(toBytes(input), true);
  if (chunks.length === 0) return toOutput(new Uint8Array(0));
  if (chunks.length === 1) return toOutput(chunks[0]);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    joined.set(c, offset);
    offset += c.length;
  }
  return toOutput(joined);
}

export function gzipSync(buf, options) {
  return toOutput(fflateGzipSync(toBytes(buf), fflateOpts(options)));
}

export function gunzipSync(buf, options) {
  return runDecoderSync(GzipDecoder, buf, options);
}

export function deflateSync(buf, options) {
  return toOutput(fflateZlibSync(toBytes(buf), fflateOpts(options)));
}

export function inflateSync(buf, options) {
  return runDecoderSync(ZlibDecoder, buf, options);
}

export function deflateRawSync(buf, options) {
  return toOutput(fflateDeflateRawSync(toBytes(buf), fflateOpts(options)));
}

export function inflateRawSync(buf, options) {
  return runDecoderSync(RawInflateDecoder, buf, options);
}

export function unzipSync(buf, options) {
  return runDecoderSync(UnzipDecoder, buf, options);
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
    const snapshot = copyBytes(toBytes(buf));
    queueMicrotask(() => {
      let result;
      try {
        result = syncFn(snapshot, options);
      } catch (err) {
        callback(err);
        return;
      }
      callback(null, result);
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

function createCompressTransform(CodecCtor, options) {
  let stream;
  const codec = new CodecCtor(fflateOpts(options), (chunk) => {
    if (chunk.length > 0) {
      stream.push(toOutput(copyBytes(chunk)));
    }
  });
  stream = new Transform({
    transform(chunk, _encoding, cb) {
      try {
        // Copy chunk so immediate buffer reuse in the write callback cannot
        // corrupt any bytes still buffered inside the incremental compressor.
        codec.push(copyBytes(toBytes(chunk)), false);
      } catch (err) {
        cb(err);
        return;
      }
      cb();
    },
    flush(cb) {
      try {
        codec.push(new Uint8Array(0), true);
      } catch (err) {
        cb(err);
        return;
      }
      cb();
    }
  });
  return stream;
}

function createDecompressTransform(DecoderCtor, options) {
  let stream;
  const decoder = new DecoderCtor((chunk) => {
    if (chunk.length > 0) {
      stream.push(toOutput(chunk));
    }
  }, fflateOpts(options));
  stream = new Transform({
    transform(chunk, _encoding, cb) {
      try {
        decoder.push(toBytes(chunk), false);
      } catch (err) {
        cb(err);
        return;
      }
      cb();
    },
    flush(cb) {
      try {
        decoder.push(new Uint8Array(0), true);
      } catch (err) {
        cb(err);
        return;
      }
      cb();
    }
  });
  return stream;
}

export const createGzip = (options) => createCompressTransform(FflateGzip, options);
export const createGunzip = (options) => createDecompressTransform(GzipDecoder, options);
export const createDeflate = (options) => createCompressTransform(FflateZlib, options);
export const createInflate = (options) => createDecompressTransform(ZlibDecoder, options);
export const createDeflateRaw = (options) => createCompressTransform(FflateDeflate, options);
export const createInflateRaw = (options) => createDecompressTransform(RawInflateDecoder, options);
export const createUnzip = (options) => createDecompressTransform(UnzipDecoder, options);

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
