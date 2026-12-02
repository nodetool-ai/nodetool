// Minimal UTF-8 TextEncoder and TextDecoder with streaming multi-byte carry.
// Note: native/graph-runner already provides WHATWG TextEncoder/TextDecoder.

export class TextEncoder {
  get encoding() {
    return "utf-8";
  }

  encode(input = "") {
    const str = String(input);
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let cp = str.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
        const lo = str.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          i++;
        } else {
          cp = 0xfffd;
        }
      } else if (cp >= 0xd800 && cp <= 0xdfff) {
        cp = 0xfffd;
      }

      if (cp <= 0x7f) {
        out.push(cp);
      } else if (cp <= 0x7ff) {
        out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp <= 0xffff) {
        out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      }
    }
    return new Uint8Array(out);
  }

  encodeInto(source, destination) {
    const encoded = this.encode(source);
    const written = Math.min(encoded.length, destination.length);
    destination.set(encoded.subarray(0, written));
    return { read: source.length, written };
  }
}

export class TextDecoder {
  #fatal;
  #ignoreBOM;
  #bomSeen = false;
  #pending = [];

  constructor(label = "utf-8", options = {}) {
    const norm = String(label).trim().toLowerCase();
    if (norm !== "utf-8" && norm !== "utf8" && norm !== "unicode-1-1-utf-8") {
      throw new RangeError(`Unsupported TextDecoder encoding: ${label}`);
    }
    this.#fatal = Boolean(options.fatal);
    this.#ignoreBOM = Boolean(options.ignoreBOM);
  }

  get encoding() {
    return "utf-8";
  }
  get fatal() {
    return this.#fatal;
  }
  get ignoreBOM() {
    return this.#ignoreBOM;
  }

  decode(input, options = {}) {
    const stream = Boolean(options.stream);
    let bytes;
    if (input === undefined || input === null) {
      bytes = new Uint8Array(0);
    } else if (input instanceof Uint8Array) {
      bytes = input;
    } else if (ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else if (input instanceof ArrayBuffer) {
      bytes = new Uint8Array(input);
    } else {
      throw new TypeError("TextDecoder.decode expects an ArrayBuffer or view");
    }

    let combined;
    if (this.#pending.length > 0) {
      combined = new Uint8Array(this.#pending.length + bytes.length);
      combined.set(this.#pending, 0);
      combined.set(bytes, this.#pending.length);
      this.#pending = [];
    } else {
      combined = bytes;
    }

    const out = [];
    let i = 0;
    const len = combined.length;

    const failOrReplace = () => {
      if (this.#fatal) throw new TypeError("Invalid UTF-8 sequence");
      out.push(0xfffd);
    };

    while (i < len) {
      const b0 = combined[i];
      if (b0 <= 0x7f) {
        out.push(b0);
        i++;
      } else if (b0 >= 0xc2 && b0 <= 0xdf) {
        if (i + 1 >= len) {
          if (stream) {
            this.#pending = Array.from(combined.subarray(i));
            break;
          }
          failOrReplace();
          i++;
          continue;
        }
        const b1 = combined[i + 1];
        if ((b1 & 0xc0) !== 0x80) {
          failOrReplace();
          i++;
          continue;
        }
        out.push(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        i += 2;
      } else if (b0 >= 0xe0 && b0 <= 0xef) {
        if (i + 2 >= len) {
          if (stream) {
            this.#pending = Array.from(combined.subarray(i));
            break;
          }
          failOrReplace();
          i++;
          continue;
        }
        const b1 = combined[i + 1];
        const b2 = combined[i + 2];
        const minB1 = b0 === 0xe0 ? 0xa0 : 0x80;
        const maxB1 = b0 === 0xed ? 0x9f : 0xbf;
        if (b1 < minB1 || b1 > maxB1 || (b2 & 0xc0) !== 0x80) {
          failOrReplace();
          i++;
          continue;
        }
        out.push(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
        i += 3;
      } else if (b0 >= 0xf0 && b0 <= 0xf4) {
        if (i + 3 >= len) {
          if (stream) {
            this.#pending = Array.from(combined.subarray(i));
            break;
          }
          failOrReplace();
          i++;
          continue;
        }
        const b1 = combined[i + 1];
        const b2 = combined[i + 2];
        const b3 = combined[i + 3];
        const minB1 = b0 === 0xf0 ? 0x90 : 0x80;
        const maxB1 = b0 === 0xf4 ? 0x8f : 0xbf;
        if (
          b1 < minB1 ||
          b1 > maxB1 ||
          (b2 & 0xc0) !== 0x80 ||
          (b3 & 0xc0) !== 0x80
        ) {
          failOrReplace();
          i++;
          continue;
        }
        const cp =
          ((b0 & 0x07) << 18) |
          ((b1 & 0x3f) << 12) |
          ((b2 & 0x3f) << 6) |
          (b3 & 0x3f);
        const adj = cp - 0x10000;
        out.push(0xd800 | (adj >> 10), 0xdc00 | (adj & 0x3ff));
        i += 4;
      } else {
        failOrReplace();
        i++;
      }
    }

    if (!stream && this.#pending.length > 0) {
      this.#pending = [];
      failOrReplace();
    }

    let result = "";
    const CHUNK = 8192;
    for (let pos = 0; pos < out.length; pos += CHUNK) {
      result += String.fromCharCode(...out.slice(pos, pos + CHUNK));
    }

    if (!this.#ignoreBOM && !this.#bomSeen && result.length > 0) {
      this.#bomSeen = true;
      if (result.charCodeAt(0) === 0xfeff) {
        result = result.slice(1);
      }
    }
    if (!stream) {
      this.#bomSeen = false;
    }
    return result;
  }
}

export function installTextEncoding(target = globalThis) {
  if (typeof target.TextEncoder !== "function") target.TextEncoder = TextEncoder;
  if (typeof target.TextDecoder !== "function") target.TextDecoder = TextDecoder;
}
