// The frame layout of daemon.md 4.2 (D3), the TypeScript twin of
// native/daemon/wire/src/frame.cpp:
//   u32 LE frameLen | u8 type | u8 flags | u16 reserved | u32 LE headerLen | header JSON | payload
// frameLen counts the bytes after itself.

export const FrameType = {
  hello: 1,
  welcome: 2,
  request: 3,
  response: 4,
  event: 5,
  cancel: 6,
  goodbye: 7,
  retire: 8
} as const;

export type FrameType = (typeof FrameType)[keyof typeof FrameType];

export const LENGTH_PREFIX_BYTES = 4;
/** Bytes after frameLen that every frame carries: type, flags, reserved, headerLen. */
export const FRAME_FIXED_BYTES = 8;
export const MAX_FRAME_LEN_BEFORE_WELCOME = 64 * 1024;
export const MAX_HEADER_BYTES = 1024 * 1024;
export const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
/** The largest maxPayloadBytes whose frame bound still fits a u32 frameLen. */
export const MAX_PAYLOAD_BYTES_LIMIT = 0xffffffff - FRAME_FIXED_BYTES - MAX_HEADER_BYTES;

const PREFIX_BYTES = LENGTH_PREFIX_BYTES + FRAME_FIXED_BYTES;

/** The hard frameLen bound of one direction of a connection. */
export interface FrameBounds {
  readonly maxFrameLen: number;
}

export function boundsBeforeWelcome(): FrameBounds {
  return { maxFrameLen: MAX_FRAME_LEN_BEFORE_WELCOME };
}

/** 8 + 1 MiB + maxPayloadBytes. A value above the u32 range clamps to it. */
export function boundsAfterWelcome(maxPayloadBytes: number = DEFAULT_MAX_PAYLOAD_BYTES): FrameBounds {
  const payload = Math.min(maxPayloadBytes, MAX_PAYLOAD_BYTES_LIMIT);
  return { maxFrameLen: FRAME_FIXED_BYTES + MAX_HEADER_BYTES + payload };
}

export interface Frame {
  type: FrameType;
  header: Record<string, unknown>;
  payload: Uint8Array;
}

/** The codes of FrameErrc in frame.h, with the spelling of its toString. */
export type FrameErrorCode =
  | "frame_too_short"
  | "frame_too_long"
  | "header_too_long"
  | "unknown_type"
  | "bad_flags"
  | "bad_reserved"
  | "header_not_json"
  | "header_not_object"
  | "truncated";

/** Every decode failure is a transport violation (4.2): the connection closes. */
export class FrameError extends Error {
  readonly code: FrameErrorCode;

  constructor(code: FrameErrorCode, message: string) {
    super(message);
    this.name = "FrameError";
    this.code = code;
  }
}

function isKnownType(type: number): type is FrameType {
  return type >= FrameType.hello && type <= FrameType.retire;
}

// With the u flag a surrogate pair is one code point, so this matches only a lone surrogate.
const LONE_SURROGATE = /\p{Cs}/u;

/** Whether `text` holds no lone surrogate, so its UTF-8 form is valid. */
export function isWellFormed(text: string): boolean {
  return !LONE_SURROGATE.test(text);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The compact JSON text of a header. Refuses a value that is not an object
 * and text that is not valid Unicode: JSON.stringify writes a lone surrogate
 * as an escape that the daemon's parser refuses, which would close the
 * connection. The C++ encoder refuses invalid UTF-8 for the same reason. A
 * toJSON method can turn an object into a string or an array, so the check
 * also reads the text.
 */
export function headerText(header: unknown): string {
  if (!isPlainObject(header)) {
    throw new FrameError("header_not_object", "frame header is not a JSON object");
  }
  let text: string | undefined;
  try {
    text = JSON.stringify(header, (key: string, value: unknown) => {
      if (LONE_SURROGATE.test(key) || (typeof value === "string" && LONE_SURROGATE.test(value))) {
        throw new FrameError("header_not_json", "frame header holds text that is not valid Unicode");
      }
      return value;
    });
  } catch (error) {
    if (error instanceof FrameError) {
      throw error;
    }
    throw new FrameError("header_not_json", `frame header is not JSON: ${(error as Error).message}`);
  }
  if (text === undefined) {
    throw new FrameError("header_not_json", "frame header is not JSON");
  }
  if (!text.startsWith("{")) {
    throw new FrameError("header_not_object", "frame header is not a JSON object");
  }
  return text;
}

/**
 * One frame as two buffers: the 12 fixed bytes with the header, and the
 * payload unchanged, so a large payload is not copied. `text` must come from
 * {@link headerText}.
 */
export function encodeFrameParts(
  type: FrameType,
  text: string,
  payload: Uint8Array,
  bounds: FrameBounds
): [Buffer, Uint8Array] {
  if (!isKnownType(type)) {
    throw new FrameError("unknown_type", "unknown frame type");
  }
  const headerLen = Buffer.byteLength(text, "utf8");
  if (headerLen > MAX_HEADER_BYTES) {
    throw new FrameError("header_too_long", "frame header is above 1 MiB");
  }
  const frameLen = FRAME_FIXED_BYTES + headerLen + payload.length;
  if (frameLen > bounds.maxFrameLen) {
    throw new FrameError("frame_too_long", "frame is above the frame bound");
  }
  const head = Buffer.allocUnsafe(PREFIX_BYTES + headerLen);
  head.writeUInt32LE(frameLen, 0);
  head.writeUInt8(type, 4);
  head.writeUInt8(0, 5);
  head.writeUInt16LE(0, 6);
  head.writeUInt32LE(headerLen, 8);
  head.write(text, PREFIX_BYTES, "utf8");
  return [head, payload];
}

/** Serializes one frame. Refuses what frame.cpp's encodeFrame refuses, with the same codes. */
export function encodeFrame(frame: Frame, bounds: FrameBounds): Buffer {
  const [head, payload] = encodeFrameParts(frame.type, headerText(frame.header), frame.payload, bounds);
  return Buffer.concat([head, payload]);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const INTEGER_LITERAL = /^-?\d+$/;

interface JsonParseReviverContext {
  source?: string;
}

/**
 * Parse JSON while preserving integer literals outside IEEE-754 safe integer
 * bounds (`±(2^53 - 1)`) losslessly as `bigint`.
 */
export function parseJsonLossless(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: JsonParseReviverContext) => {
    if (
      typeof value === "number" &&
      typeof context?.source === "string" &&
      INTEGER_LITERAL.test(context.source) &&
      !Number.isSafeInteger(value)
    ) {
      return BigInt(context.source);
    }
    return value;
  });
}

function parseHeader(bytes: Uint8Array): Record<string, unknown> {
  let value: unknown;
  try {
    value = parseJsonLossless(utf8.decode(bytes));
  } catch {
    throw new FrameError("header_not_json", "frame header is not one JSON value");
  }
  if (!isPlainObject(value)) {
    throw new FrameError("header_not_object", "frame header is not a JSON object");
  }
  return value;
}

/**
 * Incremental decoder of one byte stream, with the checks of 4.2 in their
 * order. It allocates a frame's buffer only after steps 1 and 2 passed, and
 * then once. The first error is final: later calls throw it again. When one
 * chunk holds valid frames and then a bad frame, only the error comes back.
 */
export class FrameDecoder {
  private bounds: FrameBounds;
  private readonly prefix = Buffer.alloc(PREFIX_BYTES);
  private prefixLen = 0;
  private body: Buffer | null = null;
  private bodyLen = 0;
  private headerLen = 0;
  private type: FrameType = FrameType.request;
  private error: FrameError | null = null;

  constructor(bounds: FrameBounds = boundsBeforeWelcome()) {
    this.bounds = bounds;
  }

  /** Applies to the frame whose length prefix is not complete yet and to later frames. */
  setBounds(bounds: FrameBounds): void {
    this.bounds = bounds;
  }

  /** Bytes of the incomplete frame held now. */
  buffered(): number {
    return this.prefixLen + this.bodyLen;
  }

  failed(): boolean {
    return this.error !== null;
  }

  /** Every frame that `chunk` completes. Throws a FrameError on a violation. */
  feed(chunk: Uint8Array): Frame[] {
    return this.consume(chunk, false).frames;
  }

  /**
   * Stops at the end of the first frame that `chunk` completes and returns
   * the bytes after it, so the caller can set other bounds before it feeds
   * them: welcome changes the bound (4.2).
   */
  feedFirst(chunk: Uint8Array): { frames: Frame[]; rest: Uint8Array } {
    const { frames, at } = this.consume(chunk, true);
    return { frames, rest: chunk.subarray(at) };
  }

  private consume(chunk: Uint8Array, firstOnly: boolean): { frames: Frame[]; at: number } {
    if (this.error) {
      throw this.error;
    }
    const frames: Frame[] = [];
    let at = 0;
    try {
      while (at < chunk.length && !(firstOnly && frames.length > 0)) {
        if (this.body === null) {
          const take = Math.min(PREFIX_BYTES - this.prefixLen, chunk.length - at);
          this.prefix.set(chunk.subarray(at, at + take), this.prefixLen);
          this.prefixLen += take;
          at += take;
          if (this.prefixLen >= LENGTH_PREFIX_BYTES) {
            this.checkLength();
          }
          if (this.prefixLen < PREFIX_BYTES) {
            continue;
          }
          this.checkRest();
          this.body = Buffer.allocUnsafe(this.prefix.readUInt32LE(0) - FRAME_FIXED_BYTES);
          this.bodyLen = 0;
        }
        const take = Math.min(this.body.length - this.bodyLen, chunk.length - at);
        this.body.set(chunk.subarray(at, at + take), this.bodyLen);
        this.bodyLen += take;
        at += take;
        if (this.bodyLen < this.body.length) {
          continue;
        }
        const header = parseHeader(this.body.subarray(0, this.headerLen));
        frames.push({ type: this.type, header, payload: this.body.subarray(this.headerLen) });
        this.body = null;
        this.bodyLen = 0;
        this.prefixLen = 0;
      }
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.fail(error);
    }
    return { frames, at };
  }

  /** The peer closed the stream. Throws `truncated` when a partial frame is buffered. */
  finish(): void {
    if (this.error) {
      throw this.error;
    }
    if (this.buffered() !== 0) {
      this.fail(new FrameError("truncated", "EOF inside a frame"));
    }
  }

  private fail(error: FrameError): never {
    this.error = error;
    this.body = null;
    this.bodyLen = 0;
    this.prefixLen = 0;
    throw error;
  }

  // Step 1 of 4.2: frameLen, decided from the 4-byte prefix alone.
  private checkLength(): void {
    const frameLen = this.prefix.readUInt32LE(0);
    if (frameLen < FRAME_FIXED_BYTES) {
      throw new FrameError("frame_too_short", "frameLen is below 8");
    }
    if (frameLen > this.bounds.maxFrameLen) {
      throw new FrameError("frame_too_long", "frameLen is above the frame bound");
    }
  }

  // Steps 2 and 3 of 4.2 that the fixed fields decide.
  private checkRest(): void {
    const frameLen = this.prefix.readUInt32LE(0);
    const headerLen = this.prefix.readUInt32LE(8);
    if (headerLen + FRAME_FIXED_BYTES > frameLen) {
      throw new FrameError("header_too_long", "headerLen is above frameLen - 8");
    }
    if (headerLen > MAX_HEADER_BYTES) {
      throw new FrameError("header_too_long", "headerLen is above 1 MiB");
    }
    const type = this.prefix.readUInt8(4);
    if (!isKnownType(type)) {
      throw new FrameError("unknown_type", "unknown frame type");
    }
    if (this.prefix.readUInt8(5) !== 0) {
      throw new FrameError("bad_flags", "flags are not 0");
    }
    if (this.prefix.readUInt16LE(6) !== 0) {
      throw new FrameError("bad_reserved", "reserved bytes are not 0");
    }
    this.type = type;
    this.headerLen = headerLen;
  }
}
