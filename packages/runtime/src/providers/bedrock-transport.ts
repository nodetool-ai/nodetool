/**
 * The two pieces of the AWS wire protocol the Bedrock provider needs without
 * the AWS SDK: Signature Version 4 request signing, and the binary
 * `application/vnd.amazon.eventstream` framing that `ConverseStream` answers
 * with.
 *
 * SigV4: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
 * Event stream: https://docs.aws.amazon.com/AmazonS3/latest/API/RESTSelectObjectAppendix.html
 */
const UTF8_ENCODER = new TextEncoder();

// FIPS 180-4 SHA-256 constants (first 32 bits of fractional parts of cube roots of first 64 primes).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const x = w[i - 15]!;
      const y = w[i - 2]!;
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256Bytes(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = key.length > blockSize ? sha256Bytes(key) : key;
  const oKeyPad = new Uint8Array(blockSize + 32);
  const iKeyPad = new Uint8Array(blockSize + data.length);
  for (let i = 0; i < blockSize; i += 1) {
    const kb = i < k.length ? k[i]! : 0;
    oKeyPad[i] = kb ^ 0x5c;
    iKeyPad[i] = kb ^ 0x36;
  }
  iKeyPad.set(data, blockSize);
  oKeyPad.set(sha256Bytes(iKeyPad), blockSize);
  return sha256Bytes(oKeyPad);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

// IEEE 802.3 / ISO 3309 CRC32 (matches node:zlib crc32 and AWS EventStream framing).
const CRC32_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** RFC 3986 percent-encoding, which `encodeURIComponent` falls short of. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? UTF8_ENCODER.encode(data) : data;
  return bytesToHex(sha256Bytes(bytes));
}

function hmac(key: string | Uint8Array, data: string): Uint8Array {
  const keyBytes = typeof key === "string" ? UTF8_ENCODER.encode(key) : key;
  return hmacSha256Bytes(keyBytes, UTF8_ENCODER.encode(data));
}

/** `20261013T160133Z` for a date. */
export function amzDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * Sign a request for an AWS service with SigV4 and return the headers to send.
 * The path is canonicalised the way every non-S3 service expects: each
 * segment of the already-encoded path is encoded again.
 */
export function signAwsRequest(args: {
  method: string;
  url: URL;
  body: string;
  region: string;
  service: string;
  credentials: AwsCredentials;
  headers?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const now = args.now ?? new Date();
  const timestamp = amzDate(now);
  const day = timestamp.slice(0, 8);
  const payloadHash = sha256Hex(args.body);

  const headers: Record<string, string> = {
    ...args.headers,
    host: args.url.host,
    "x-amz-date": timestamp
  };
  if (args.credentials.sessionToken) {
    headers["x-amz-security-token"] = args.credentials.sessionToken;
  }

  const canonicalHeaders = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = canonicalHeaders.map(([name]) => name).join(";");

  const canonicalPath =
    args.url.pathname
      .split("/")
      .map((segment) => encodeRfc3986(segment))
      .join("/") || "/";
  const canonicalQuery = [...args.url.searchParams.entries()]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([ak, av], [bk, bv]) =>
      ak === bk ? (av < bv ? -1 : 1) : ak < bk ? -1 : 1
    )
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  const canonicalRequest = [
    args.method.toUpperCase(),
    canonicalPath,
    canonicalQuery,
    canonicalHeaders.map(([name, value]) => `${name}:${value}\n`).join(""),
    signedHeaders,
    payloadHash
  ].join("\n");

  const scope = `${day}/${args.region}/${args.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    timestamp,
    scope,
    sha256Hex(canonicalRequest)
  ].join("\n");

  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${args.credentials.secretAccessKey}`, day), args.region), args.service),
    "aws4_request"
  );
  const signature = bytesToHex(hmac(signingKey, stringToSign));

  const { host: _host, ...sendable } = headers;
  return {
    ...sendable,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${args.credentials.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`
  };
}

/** One decoded event-stream message: its string headers and raw payload. */
export interface EventStreamMessage {
  headers: Record<string, string>;
  payload: Uint8Array;
}

const PRELUDE_BYTES = 12;
const TRAILER_BYTES = 4;

/** Bytes a header value of each type occupies after its type byte, or -1 for length-prefixed types. */
const FIXED_HEADER_SIZES: Record<number, number> = {
  0: 0, // true
  1: 0, // false
  2: 1, // byte
  3: 2, // short
  4: 4, // integer
  5: 8, // long
  8: 8, // timestamp
  9: 16 // uuid
};

function decodeHeaders(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const headers: Record<string, string> = {};
  let offset = 0;
  while (offset < bytes.length) {
    const nameLength = view.getUint8(offset);
    offset += 1;
    const name = decoder.decode(bytes.subarray(offset, offset + nameLength));
    offset += nameLength;
    const type = view.getUint8(offset);
    offset += 1;
    if (type === 6 || type === 7) {
      const valueLength = view.getUint16(offset);
      offset += 2;
      if (type === 7) {
        headers[name] = decoder.decode(bytes.subarray(offset, offset + valueLength));
      }
      offset += valueLength;
      continue;
    }
    const size = FIXED_HEADER_SIZES[type];
    if (size === undefined) {
      throw new Error(`Bedrock event stream header ${name} has unknown type ${type}`);
    }
    offset += size;
  }
  return headers;
}

/**
 * Split a byte stream into event-stream messages. A message may arrive split
 * across network chunks, so bytes are buffered until a whole frame is present.
 * Both CRCs are checked: a corrupted frame fails loudly instead of decoding as
 * garbage.
 */
export async function* decodeEventStream(
  body: AsyncIterable<Uint8Array>
): AsyncGenerator<EventStreamMessage> {
  let buffer = new Uint8Array(0);
  for await (const chunk of body) {
    const merged = new Uint8Array(buffer.length + chunk.length);
    merged.set(buffer);
    merged.set(chunk, buffer.length);
    buffer = merged;

    while (buffer.length >= PRELUDE_BYTES) {
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      const totalLength = view.getUint32(0);
      const headersLength = view.getUint32(4);
      if (totalLength < PRELUDE_BYTES + TRAILER_BYTES + headersLength) {
        throw new Error("Bedrock event stream frame has an invalid length");
      }
      if (crc32(buffer.subarray(0, 8)) !== view.getUint32(8)) {
        throw new Error("Bedrock event stream prelude checksum mismatch");
      }
      if (buffer.length < totalLength) break;
      if (crc32(buffer.subarray(0, totalLength - TRAILER_BYTES)) !== view.getUint32(totalLength - TRAILER_BYTES)) {
        throw new Error("Bedrock event stream message checksum mismatch");
      }
      const headersEnd = PRELUDE_BYTES + headersLength;
      yield {
        headers: decodeHeaders(buffer.subarray(PRELUDE_BYTES, headersEnd)),
        payload: buffer.slice(headersEnd, totalLength - TRAILER_BYTES)
      };
      buffer = buffer.slice(totalLength);
    }
  }
  if (buffer.length > 0) {
    throw new Error("Bedrock event stream ended mid-message");
  }
}

/** Encode one event-stream message with string headers. The inverse of {@link decodeEventStream}, for tests and fixtures. */
export function encodeEventStreamMessage(
  headers: Record<string, string>,
  payload: Uint8Array
): Uint8Array {
  const encoder = new TextEncoder();
  const headerParts: number[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const nameBytes = encoder.encode(name);
    const valueBytes = encoder.encode(value);
    headerParts.push(nameBytes.length, ...nameBytes, 7, valueBytes.length >> 8, valueBytes.length & 0xff, ...valueBytes);
  }
  const headerBytes = Uint8Array.from(headerParts);
  const total = PRELUDE_BYTES + headerBytes.length + payload.length + TRAILER_BYTES;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, total);
  view.setUint32(4, headerBytes.length);
  view.setUint32(8, crc32(out.subarray(0, 8)));
  out.set(headerBytes, PRELUDE_BYTES);
  out.set(payload, PRELUDE_BYTES + headerBytes.length);
  view.setUint32(total - TRAILER_BYTES, crc32(out.subarray(0, total - TRAILER_BYTES)));
  return out;
}
