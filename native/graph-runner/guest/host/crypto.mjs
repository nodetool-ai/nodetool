// Node-compatible crypto primitives for the QuickJS guest (`node:crypto`).
// Entropy comes from the native host context (`__host.context.randomBytes` /
// `randomUUID`) when installed, with Web Crypto fallback when tested on Node.
import { sha256 } from "@noble/hashes/sha256";
import { sha512, sha384 } from "@noble/hashes/sha512";
import { sha1 } from "@noble/hashes/sha1";
import { hmac } from "@noble/hashes/hmac";
import { pbkdf2 } from "@noble/hashes/pbkdf2";

const algorithms = { sha256, sha512, sha384, sha1 };

function normalizeAlg(algorithm) {
  return String(algorithm).toLowerCase().replaceAll("-", "");
}

function getHash(algorithm) {
  const hash = algorithms[normalizeAlg(algorithm)];
  if (!hash) throw new Error(`Hash '${algorithm}' is not implemented`);
  return hash;
}

function toBytes(value, encoding) {
  if (typeof value === "string") {
    const enc = (encoding ?? "utf8").toLowerCase();
    if (enc === "utf8" || enc === "utf-8") return new TextEncoder().encode(value);
    if (enc === "hex") {
      if (value.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(value)) {
        throw new TypeError("Invalid hex string");
      }
      const out = new Uint8Array(value.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
      return out;
    }
    if (enc === "base64" || enc === "base64url") {
      let b64 = enc === "base64url" ? value.replace(/-/g, "+").replace(/_/g, "/") : value;
      while (b64.length % 4 !== 0) b64 += "=";
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (enc === "latin1" || enc === "binary") {
      const out = new Uint8Array(value.length);
      for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0xff;
      return out;
    }
    throw new Error(`Unsupported input encoding '${encoding}'`);
  }
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError("Expected a string, ArrayBuffer, or ArrayBufferView");
}

function copyBytes(bytes, start = 0, end = bytes.length) {
  const view = bytes.subarray(start, end);
  const out = new Uint8Array(view.length);
  out.set(view);
  return out;
}

function encodeBase64Raw(bytes, urlSafe, pad) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  const b64 = btoa(bin);
  if (urlSafe) {
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
  return pad ? b64 : b64.replace(/=+$/g, "");
}

function formatOutput(bytes, encoding) {
  if (encoding === undefined || encoding === null || encoding === "buffer") {
    return globalThis.Buffer ? globalThis.Buffer.from(bytes) : bytes;
  }
  const enc = String(encoding).toLowerCase();
  if (enc === "hex") {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  if (enc === "utf8" || enc === "utf-8") {
    return new TextDecoder().decode(bytes);
  }
  if (enc === "base64" || enc === "base64url") {
    return encodeBase64Raw(bytes, enc === "base64url", enc === "base64");
  }
  if (enc === "latin1" || enc === "binary") {
    let out = "";
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }
  throw new Error(`Encoding '${encoding}' is not implemented`);
}

function createOutputEncoder() {
  let b64Pending = new Uint8Array(0);
  let utf8Decoder = null;
  let activeEncoding = null;

  return {
    push(bytes, encoding, isFinal = false) {
      if (encoding === undefined || encoding === null || encoding === "buffer") {
        if (isFinal && b64Pending.length > 0) {
          const combined = concatBytes(b64Pending, bytes);
          b64Pending = new Uint8Array(0);
          return globalThis.Buffer ? globalThis.Buffer.from(combined) : combined;
        }
        return globalThis.Buffer ? globalThis.Buffer.from(bytes) : bytes;
      }
      const enc = String(encoding).toLowerCase();
      if (enc === "base64" || enc === "base64url") {
        const combined = b64Pending.length > 0 ? concatBytes(b64Pending, bytes) : bytes;
        const urlSafe = enc === "base64url";
        if (isFinal) {
          b64Pending = new Uint8Array(0);
          return combined.length === 0 ? "" : encodeBase64Raw(combined, urlSafe, !urlSafe);
        }
        const fullLen = combined.length - (combined.length % 3);
        b64Pending = copyBytes(combined, fullLen);
        return fullLen === 0 ? "" : encodeBase64Raw(combined.subarray(0, fullLen), urlSafe, false);
      }
      if (enc === "utf8" || enc === "utf-8") {
        if (!utf8Decoder || activeEncoding !== "utf8") {
          utf8Decoder = new TextDecoder("utf-8");
          activeEncoding = "utf8";
        }
        return utf8Decoder.decode(bytes, { stream: !isFinal });
      }
      return formatOutput(bytes, enc);
    }
  };
}

function encoder(state) {
  return {
    update(value, inputEncoding) {
      state.update(toBytes(value, inputEncoding));
      return this;
    },
    digest(encoding) {
      const digest = state.digest();
      if (encoding === "hex") {
        return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
      }
      if (encoding === "base64" || encoding === "base64url") {
        return formatOutput(digest, encoding);
      }
      if (encoding !== undefined) {
        throw new Error(`Hash encoding '${encoding}' is not implemented`);
      }
      return globalThis.Buffer ? globalThis.Buffer.from(digest) : digest;
    }
  };
}

export function randomUUID() {
  const uuid = globalThis.__host?.context?.randomUUID;
  if (uuid) return uuid();
  if (typeof globalThis.crypto?.randomUUID === "function" && globalThis.crypto.randomUUID !== randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  throw new Error("Native entropy is not installed");
}

const MAX_ENTROPY_CHUNK = 65536;

export function randomBytes(length) {
  if (!Number.isInteger(length) || length < 0) {
    throw new RangeError(`The value of "size" is out of range. Received ${length}`);
  }
  const native = globalThis.__host?.context?.randomBytes;
  if (native) {
    if (length === 0) {
      const empty = new Uint8Array(0);
      return globalThis.Buffer ? globalThis.Buffer.from(empty) : empty;
    }
    if (length <= MAX_ENTROPY_CHUNK) {
      const out = copyBytes(toBytes(native(length)));
      return globalThis.Buffer ? globalThis.Buffer.from(out) : out;
    }
    const out = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += MAX_ENTROPY_CHUNK) {
      const chunkLen = Math.min(MAX_ENTROPY_CHUNK, length - offset);
      out.set(toBytes(native(chunkLen)), offset);
    }
    return globalThis.Buffer ? globalThis.Buffer.from(out) : out;
  }
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const out = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += MAX_ENTROPY_CHUNK) {
      globalThis.crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + MAX_ENTROPY_CHUNK)));
    }
    return globalThis.Buffer ? globalThis.Buffer.from(out) : out;
  }
  throw new Error("Native entropy is not installed");
}

export function createHash(algorithm) {
  return encoder(getHash(algorithm).create());
}

export function createHmac(algorithm, key, options) {
  return encoder(hmac.create(getHash(algorithm), toBytes(key, options?.encoding)));
}

export function timingSafeEqual(a, b) {
  if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) {
    throw new TypeError("The arguments to timingSafeEqual must be ArrayBufferView instances");
  }
  if (a.byteLength !== b.byteLength) {
    throw new RangeError("Input buffers must have the same byte length");
  }
  const viewA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const viewB = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

const MAX_RANDOM_RANGE = 2 ** 48 - 1;

export function randomInt(min, max, callback) {
  if (typeof max === "function") {
    callback = max;
    max = min;
    min = 0;
  } else if (max === undefined) {
    max = min;
    min = 0;
  }
  const compute = () => {
    if (!Number.isSafeInteger(min)) {
      throw new RangeError(`The value of "min" is out of range. Received ${min}`);
    }
    if (!Number.isSafeInteger(max)) {
      throw new RangeError(`The value of "max" is out of range. Received ${max}`);
    }
    if (max <= min) {
      throw new RangeError(`The value of "max" must be greater than "min". Received ${max} <= ${min}`);
    }
    const range = max - min;
    if (range > MAX_RANDOM_RANGE) {
      throw new RangeError(`The value of "max - min" must be <= ${MAX_RANDOM_RANGE}`);
    }
    const limit = Math.floor(2 ** 48 / range) * range;
    for (;;) {
      const b = randomBytes(6);
      const value =
        b[0] * 0x10000000000 +
        b[1] * 0x100000000 +
        ((b[2] << 24) >>> 0) +
        (b[3] << 16) +
        (b[4] << 8) +
        b[5];
      if (value < limit) {
        return min + (value % range);
      }
    }
  };
  if (typeof callback === "function") {
    queueMicrotask(() => {
      let value;
      try {
        value = compute();
      } catch (err) {
        callback(err);
        return;
      }
      callback(null, value);
    });
    return undefined;
  }
  return compute();
}

export function pbkdf2Sync(password, salt, iterations, keylen, digest) {
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError(`The value of "iterations" must be a positive integer. Received ${iterations}`);
  }
  if (!Number.isInteger(keylen) || keylen < 0) {
    throw new RangeError(`The value of "keylen" must be a non-negative integer. Received ${keylen}`);
  }
  const hash = getHash(digest);
  const derived = pbkdf2(hash, toBytes(password), toBytes(salt), { c: iterations, dkLen: keylen });
  return globalThis.Buffer ? globalThis.Buffer.from(derived) : derived;
}

// ------------------------------------------------------------------ AES (FIPS 197) + CBC / GCM

const SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
]);

const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;

const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function xtime(x) {
  return ((x << 1) ^ ((x & 0x80) ? 0x1b : 0)) & 0xff;
}

function gfMul(a, b) {
  let r = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) r ^= a;
    a = xtime(a);
    b >>>= 1;
  }
  return r;
}

function expandAesKey(key) {
  const nk = key.length >>> 2;
  const nr = nk + 6;
  const words = new Uint8Array((nr + 1) * 16);
  words.set(key);
  let i = nk;
  const temp = new Uint8Array(4);
  while (i < (nr + 1) * 4) {
    const prev = (i - 1) * 4;
    temp[0] = words[prev];
    temp[1] = words[prev + 1];
    temp[2] = words[prev + 2];
    temp[3] = words[prev + 3];
    if (i % nk === 0) {
      const t0 = temp[0];
      temp[0] = SBOX[temp[1]] ^ RCON[i / nk];
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[t0];
    } else if (nk > 6 && i % nk === 4) {
      temp[0] = SBOX[temp[0]];
      temp[1] = SBOX[temp[1]];
      temp[2] = SBOX[temp[2]];
      temp[3] = SBOX[temp[3]];
    }
    const base = i * 4;
    const back = (i - nk) * 4;
    words[base] = words[back] ^ temp[0];
    words[base + 1] = words[back + 1] ^ temp[1];
    words[base + 2] = words[back + 2] ^ temp[2];
    words[base + 3] = words[back + 3] ^ temp[3];
    i++;
  }
  return { rk: words, nr };
}

function aesEncryptBlock(input, rk, nr) {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = input[i] ^ rk[i];

  for (let round = 1; round <= nr; round++) {
    // SubBytes + ShiftRows
    const t0 = SBOX[s[0]], t1 = SBOX[s[5]], t2 = SBOX[s[10]], t3 = SBOX[s[15]];
    const t4 = SBOX[s[4]], t5 = SBOX[s[9]], t6 = SBOX[s[14]], t7 = SBOX[s[3]];
    const t8 = SBOX[s[8]], t9 = SBOX[s[13]], t10 = SBOX[s[2]], t11 = SBOX[s[7]];
    const t12 = SBOX[s[12]], t13 = SBOX[s[1]], t14 = SBOX[s[6]], t15 = SBOX[s[11]];

    const off = round * 16;
    if (round < nr) {
      // MixColumns + AddRoundKey
      const cols = [
        [t0, t1, t2, t3],
        [t4, t5, t6, t7],
        [t8, t9, t10, t11],
        [t12, t13, t14, t15]
      ];
      for (let c = 0; c < 4; c++) {
        const [a0, a1, a2, a3] = cols[c];
        const x0 = xtime(a0), x1 = xtime(a1), x2 = xtime(a2), x3 = xtime(a3);
        const k = off + c * 4;
        s[c * 4]     = (x0 ^ x1 ^ a1 ^ a2 ^ a3) ^ rk[k];
        s[c * 4 + 1] = (a0 ^ x1 ^ x2 ^ a2 ^ a3) ^ rk[k + 1];
        s[c * 4 + 2] = (a0 ^ a1 ^ x2 ^ x3 ^ a3) ^ rk[k + 2];
        s[c * 4 + 3] = (x0 ^ a0 ^ a1 ^ a2 ^ x3) ^ rk[k + 3];
      }
    } else {
      const tmp = [t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13, t14, t15];
      for (let i = 0; i < 16; i++) s[i] = tmp[i] ^ rk[off + i];
    }
  }
  return s;
}

function aesDecryptBlock(input, rk, nr) {
  const s = new Uint8Array(16);
  const lastOff = nr * 16;
  for (let i = 0; i < 16; i++) s[i] = input[i] ^ rk[lastOff + i];

  for (let round = nr - 1; round >= 0; round--) {
    // InvShiftRows + InvSubBytes
    const t0 = INV_SBOX[s[0]], t1 = INV_SBOX[s[13]], t2 = INV_SBOX[s[10]], t3 = INV_SBOX[s[7]];
    const t4 = INV_SBOX[s[4]], t5 = INV_SBOX[s[1]], t6 = INV_SBOX[s[14]], t7 = INV_SBOX[s[11]];
    const t8 = INV_SBOX[s[8]], t9 = INV_SBOX[s[5]], t10 = INV_SBOX[s[2]], t11 = INV_SBOX[s[15]];
    const t12 = INV_SBOX[s[12]], t13 = INV_SBOX[s[9]], t14 = INV_SBOX[s[6]], t15 = INV_SBOX[s[3]];

    const off = round * 16;
    const tmp = [t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13, t14, t15];
    for (let i = 0; i < 16; i++) tmp[i] ^= rk[off + i];

    if (round > 0) {
      for (let c = 0; c < 4; c++) {
        const a0 = tmp[c * 4], a1 = tmp[c * 4 + 1], a2 = tmp[c * 4 + 2], a3 = tmp[c * 4 + 3];
        s[c * 4]     = gfMul(a0, 0x0e) ^ gfMul(a1, 0x0b) ^ gfMul(a2, 0x0d) ^ gfMul(a3, 0x09);
        s[c * 4 + 1] = gfMul(a0, 0x09) ^ gfMul(a1, 0x0e) ^ gfMul(a2, 0x0b) ^ gfMul(a3, 0x0d);
        s[c * 4 + 2] = gfMul(a0, 0x0d) ^ gfMul(a1, 0x09) ^ gfMul(a2, 0x0e) ^ gfMul(a3, 0x0b);
        s[c * 4 + 3] = gfMul(a0, 0x0b) ^ gfMul(a1, 0x0d) ^ gfMul(a2, 0x09) ^ gfMul(a3, 0x0e);
      }
    } else {
      for (let i = 0; i < 16; i++) s[i] = tmp[i];
    }
  }
  return s;
}

// GF(2^128) multiplication for GCM GHASH (polynomial x^128 + x^7 + x^2 + x + 1).
function ghashMul(x, h) {
  const z = new Uint8Array(16);
  const v = h.slice();
  for (let i = 0; i < 128; i++) {
    if ((x[i >>> 3] >>> (7 - (i & 7))) & 1) {
      for (let j = 0; j < 16; j++) z[j] ^= v[j];
    }
    const lsb = v[15] & 1;
    for (let j = 15; j > 0; j--) {
      v[j] = (v[j] >>> 1) | ((v[j - 1] & 1) << 7);
    }
    v[0] = v[0] >>> 1;
    if (lsb) v[0] ^= 0xe1;
  }
  return z;
}

function ghashUpdate(state, h, block) {
  for (let i = 0; i < 16; i++) state[i] ^= block[i];
  const next = ghashMul(state, h);
  state.set(next);
}

function ghashPadded(state, h, data) {
  let off = 0;
  while (off + 16 <= data.length) {
    ghashUpdate(state, h, data.subarray(off, off + 16));
    off += 16;
  }
  if (off < data.length) {
    const tail = new Uint8Array(16);
    tail.set(data.subarray(off));
    ghashUpdate(state, h, tail);
  }
}

function inc32(counter) {
  const out = counter.slice();
  const view = new DataView(out.buffer, out.byteOffset, 16);
  view.setUint32(12, (view.getUint32(12, false) + 1) >>> 0, false);
  return out;
}

function writeLengthBlock(aadBytes, cipherBytes) {
  const block = new Uint8Array(16);
  const view = new DataView(block.buffer);
  const aadBits = BigInt(aadBytes) * 8n;
  const cipherBits = BigInt(cipherBytes) * 8n;
  view.setBigUint64(0, aadBits, false);
  view.setBigUint64(8, cipherBits, false);
  return block;
}

function concatBytes(a, b) {
  if (a.length === 0) return copyBytes(b);
  if (b.length === 0) return copyBytes(a);
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

const CIPHER_SPECS = {
  "aes-128-cbc": { keyLen: 16, mode: "cbc" },
  "aes-192-cbc": { keyLen: 24, mode: "cbc" },
  "aes-256-cbc": { keyLen: 32, mode: "cbc" },
  "aes-128-gcm": { keyLen: 16, mode: "gcm" },
  "aes-192-gcm": { keyLen: 24, mode: "gcm" },
  "aes-256-gcm": { keyLen: 32, mode: "gcm" }
};

const VALID_GCM_TAG_LENGTHS = new Set([4, 8, 12, 13, 14, 15, 16]);

function parseCipherArgs(algorithm, key, iv) {
  const name = String(algorithm).toLowerCase();
  const spec = CIPHER_SPECS[name];
  if (!spec) {
    throw new Error(`Unknown cipher '${algorithm}'`);
  }
  const keyBytes = toBytes(key);
  if (keyBytes.length !== spec.keyLen) {
    throw new RangeError(`Invalid key length: expected ${spec.keyLen} bytes for ${name}, got ${keyBytes.length}`);
  }
  const ivBytes = toBytes(iv);
  if (spec.mode === "cbc" && ivBytes.length !== 16) {
    throw new RangeError(`Invalid initialization vector: expected 16 bytes for ${name}, got ${ivBytes.length}`);
  }
  if (spec.mode === "gcm" && ivBytes.length === 0) {
    throw new RangeError(`Invalid initialization vector: IV must be non-empty for ${name}`);
  }
  return { spec, keyBytes, ivBytes };
}

function createAesCbc(encrypt, keyBytes, ivBytes) {
  const { rk, nr } = expandAesKey(keyBytes);
  let prev = copyBytes(ivBytes);
  let pending = new Uint8Array(0);
  let autoPadding = true;
  let finalized = false;
  const outputEncoder = createOutputEncoder();

  return {
    setAutoPadding(enabled = true) {
      autoPadding = Boolean(enabled);
      return this;
    },
    update(data, inputEncoding, outputEncoding) {
      if (finalized) throw new Error("Cipher/Decipher already finalized");
      const input = toBytes(data, inputEncoding);
      const buf = concatBytes(pending, input);

      if (encrypt) {
        const fullLen = buf.length - (buf.length % 16);
        const out = new Uint8Array(fullLen);
        const block = new Uint8Array(16);
        for (let off = 0; off < fullLen; off += 16) {
          for (let i = 0; i < 16; i++) block[i] = buf[off + i] ^ prev[i];
          const enc = aesEncryptBlock(block, rk, nr);
          out.set(enc, off);
          prev = enc;
        }
        pending = copyBytes(buf, fullLen);
        return outputEncoder.push(out, outputEncoding, false);
      }

      // Decrypt: hold back at least one full block when autoPadding is on so final() can strip padding.
      const keep = autoPadding ? 16 : 0;
      const available = buf.length > keep ? buf.length - keep : 0;
      const fullLen = available - (available % 16);
      const out = new Uint8Array(fullLen);
      for (let off = 0; off < fullLen; off += 16) {
        const ct = buf.subarray(off, off + 16);
        const dec = aesDecryptBlock(ct, rk, nr);
        for (let i = 0; i < 16; i++) out[off + i] = dec[i] ^ prev[i];
        prev = copyBytes(ct);
      }
      pending = copyBytes(buf, fullLen);
      return outputEncoder.push(out, outputEncoding, false);
    },
    final(outputEncoding) {
      if (finalized) throw new Error("Cipher/Decipher already finalized");
      finalized = true;

      if (encrypt) {
        if (!autoPadding) {
          if (pending.length !== 0) {
            throw new Error("Wrong final block length");
          }
          return outputEncoder.push(new Uint8Array(0), outputEncoding, true);
        }
        const padLen = 16 - pending.length;
        const block = new Uint8Array(16);
        block.set(pending);
        block.fill(padLen, pending.length);
        for (let i = 0; i < 16; i++) block[i] ^= prev[i];
        const enc = aesEncryptBlock(block, rk, nr);
        prev = enc;
        pending = new Uint8Array(0);
        return outputEncoder.push(enc, outputEncoding, true);
      }

      if (pending.length === 0) {
        if (autoPadding) throw new Error("Bad decrypt: missing final block");
        return outputEncoder.push(new Uint8Array(0), outputEncoding, true);
      }
      if (pending.length % 16 !== 0) {
        throw new Error("Wrong final block length");
      }
      const out = new Uint8Array(pending.length);
      for (let off = 0; off < pending.length; off += 16) {
        const ct = pending.subarray(off, off + 16);
        const dec = aesDecryptBlock(ct, rk, nr);
        for (let i = 0; i < 16; i++) out[off + i] = dec[i] ^ prev[i];
        prev = copyBytes(ct);
      }
      pending = new Uint8Array(0);

      if (!autoPadding) {
        return outputEncoder.push(out, outputEncoding, true);
      }
      const padLen = out[out.length - 1];
      if (padLen < 1 || padLen > 16 || padLen > out.length) {
        throw new Error("Bad decrypt: invalid PKCS#7 padding");
      }
      for (let i = out.length - padLen; i < out.length; i++) {
        if (out[i] !== padLen) {
          throw new Error("Bad decrypt: invalid PKCS#7 padding");
        }
      }
      return outputEncoder.push(out.subarray(0, out.length - padLen), outputEncoding, true);
    }
  };
}

function createAesGcm(encrypt, keyBytes, ivBytes, options = {}) {
  const authTagLength = options?.authTagLength ?? 16;
  if (!VALID_GCM_TAG_LENGTHS.has(authTagLength)) {
    throw new RangeError(`Invalid authTagLength ${authTagLength}`);
  }
  const { rk, nr } = expandAesKey(keyBytes);
  const h = aesEncryptBlock(new Uint8Array(16), rk, nr);
  const ownedIv = copyBytes(ivBytes);

  let j0;
  if (ownedIv.length === 12) {
    j0 = new Uint8Array(16);
    j0.set(ownedIv, 0);
    j0[15] = 1;
  } else {
    j0 = new Uint8Array(16);
    ghashPadded(j0, h, ownedIv);
    ghashUpdate(j0, h, writeLengthBlock(0, ownedIv.length));
  }

  let counter = inc32(j0);
  let keystream = null;
  let keystreamOffset = 16;

  const ghashState = new Uint8Array(16);
  let aadBytes = 0;
  let aadFinalized = false;
  let aadPending = new Uint8Array(0);
  let cipherBytes = 0;
  let cipherPending = new Uint8Array(0);
  let authTag = null;
  let expectedTag = null;
  let finalized = false;
  const outputEncoder = createOutputEncoder();

  const flushAad = () => {
    if (aadFinalized) return;
    aadFinalized = true;
    if (aadPending.length > 0) {
      ghashPadded(ghashState, h, aadPending);
      aadPending = new Uint8Array(0);
    }
  };

  const feedCipherGhash = (bytes) => {
    cipherBytes += bytes.length;
    const buf = concatBytes(cipherPending, bytes);
    const fullLen = buf.length - (buf.length % 16);
    for (let off = 0; off < fullLen; off += 16) {
      ghashUpdate(ghashState, h, buf.subarray(off, off + 16));
    }
    cipherPending = copyBytes(buf, fullLen);
  };

  const api = {
    setAAD(buffer, aadOpts) {
      if (finalized || aadFinalized) {
        throw new Error("Cannot set AAD after update() or final()");
      }
      const bytes = toBytes(buffer, aadOpts?.encoding);
      aadBytes += bytes.length;
      const buf = concatBytes(aadPending, bytes);
      const fullLen = buf.length - (buf.length % 16);
      for (let off = 0; off < fullLen; off += 16) {
        ghashUpdate(ghashState, h, buf.subarray(off, off + 16));
      }
      aadPending = copyBytes(buf, fullLen);
      return this;
    },
    setAutoPadding() {
      return this;
    },
    update(data, inputEncoding, outputEncoding) {
      if (finalized) throw new Error("Cipher/Decipher already finalized");
      flushAad();
      const input = toBytes(data, inputEncoding);
      const out = new Uint8Array(input.length);
      for (let i = 0; i < input.length; i++) {
        if (keystreamOffset >= 16) {
          keystream = aesEncryptBlock(counter, rk, nr);
          counter = inc32(counter);
          keystreamOffset = 0;
        }
        out[i] = input[i] ^ keystream[keystreamOffset++];
      }
      feedCipherGhash(encrypt ? out : input);
      return outputEncoder.push(out, outputEncoding, false);
    },
    final(outputEncoding) {
      if (finalized) throw new Error("Cipher/Decipher already finalized");
      finalized = true;
      flushAad();
      if (cipherPending.length > 0) {
        ghashPadded(ghashState, h, cipherPending);
        cipherPending = new Uint8Array(0);
      }
      ghashUpdate(ghashState, h, writeLengthBlock(aadBytes, cipherBytes));
      const s = aesEncryptBlock(j0, rk, nr);
      const fullTag = new Uint8Array(16);
      for (let i = 0; i < 16; i++) fullTag[i] = ghashState[i] ^ s[i];
      const computedTag = fullTag.subarray(0, authTagLength);

      if (encrypt) {
        authTag = copyBytes(computedTag);
        return outputEncoder.push(new Uint8Array(0), outputEncoding, true);
      }
      if (!expectedTag || expectedTag.length !== authTagLength || !timingSafeEqual(expectedTag, computedTag)) {
        throw new Error("Unsupported state or unable to authenticate data");
      }
      return outputEncoder.push(new Uint8Array(0), outputEncoding, true);
    }
  };

  if (encrypt) {
    api.getAuthTag = function () {
      if (!finalized || !authTag) {
        throw new Error("Attempting to get auth tag in unsupported state");
      }
      return globalThis.Buffer ? globalThis.Buffer.from(authTag) : copyBytes(authTag);
    };
  } else {
    api.setAuthTag = function (tag, encoding) {
      if (finalized) {
        throw new Error("Cannot set auth tag after final()");
      }
      const bytes = toBytes(tag, encoding);
      if (!VALID_GCM_TAG_LENGTHS.has(bytes.length)) {
        throw new TypeError(`Invalid authentication tag length: ${bytes.length}`);
      }
      expectedTag = copyBytes(bytes);
      return this;
    };
  }
  return api;
}

export function createCipheriv(algorithm, key, iv, options) {
  const { spec, keyBytes, ivBytes } = parseCipherArgs(algorithm, key, iv);
  return spec.mode === "gcm"
    ? createAesGcm(true, keyBytes, ivBytes, options)
    : createAesCbc(true, keyBytes, ivBytes);
}

export function createDecipheriv(algorithm, key, iv, options) {
  const { spec, keyBytes, ivBytes } = parseCipherArgs(algorithm, key, iv);
  return spec.mode === "gcm"
    ? createAesGcm(false, keyBytes, ivBytes, options)
    : createAesCbc(false, keyBytes, ivBytes);
}

export function installCryptoGlobals() {
  const data = (value) =>
    new Uint8Array(
      value.buffer ?? value,
      value.byteOffset ?? 0,
      value.byteLength
    );
  const implementation = {
    randomUUID,
    getRandomValues(array) {
      if (!ArrayBuffer.isView(array))
        throw new TypeError("Expected a typed array");
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(
        randomBytes(array.byteLength)
      );
      return array;
    },
    subtle: {
      async digest(algorithm, value) {
        const bytes = createHash(
          typeof algorithm === "string" ? algorithm : algorithm.name
        )
          .update(data(value))
          .digest();
        return bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        );
      },
      async importKey(format, key, algorithm, extractable, usages) {
        if (
          format !== "raw" ||
          algorithm.name !== "HMAC" ||
          !usages.every((usage) => usage === "sign")
        )
          throw new Error("Only raw HMAC signing keys are supported");
        return {
          bytes: data(key).slice(),
          algorithm,
          extractable: false,
          usages: ["sign"]
        };
      },
      async sign(algorithm, key, value) {
        if (
          (typeof algorithm === "string" ? algorithm : algorithm.name) !==
          "HMAC"
        )
          throw new Error("Only HMAC signatures are supported");
        const hash =
          typeof key.algorithm.hash === "string"
            ? key.algorithm.hash
            : key.algorithm.hash.name;
        const bytes = createHmac(hash, key.bytes).update(data(value)).digest();
        return bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        );
      }
    }
  };
  globalThis.crypto ??= {};
  for (const key of Object.keys(implementation))
    globalThis.crypto[key] ??= implementation[key];
}

export default {
  randomUUID,
  randomBytes,
  randomInt,
  timingSafeEqual,
  pbkdf2Sync,
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv
};
