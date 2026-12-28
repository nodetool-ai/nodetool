// WHATWG Web Streams for the QuickJS guest and `node:stream/web`.
import "./abort-controller-bootstrap.mjs";
import {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableByteStreamController,
  ReadableStream,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  ReadableStreamDefaultController,
  ReadableStreamDefaultReader,
  TransformStream,
  TransformStreamDefaultController,
  WritableStream,
  WritableStreamDefaultController,
  WritableStreamDefaultWriter
} from "web-streams-polyfill";

function toUint8View(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  throw new TypeError("TextDecoderStream chunk must be an ArrayBuffer or ArrayBufferView");
}

export class TextDecoderStream {
  #decoder;
  #transform;

  constructor(label = "utf-8", options = {}) {
    this.#decoder = new TextDecoder(label, options);
    const decoder = this.#decoder;
    this.#transform = new TransformStream({
      transform(chunk, controller) {
        const text = decoder.decode(toUint8View(chunk), { stream: true });
        if (text.length > 0) controller.enqueue(text);
      },
      flush(controller) {
        const text = decoder.decode();
        if (text.length > 0) controller.enqueue(text);
      }
    });
  }

  get encoding() {
    return this.#decoder.encoding;
  }

  get fatal() {
    return this.#decoder.fatal;
  }

  get ignoreBOM() {
    return this.#decoder.ignoreBOM;
  }

  get readable() {
    return this.#transform.readable;
  }

  get writable() {
    return this.#transform.writable;
  }

  get [Symbol.toStringTag]() {
    return "TextDecoderStream";
  }
}

export class TextEncoderStream {
  #encoder;
  #transform;

  constructor() {
    this.#encoder = new TextEncoder();
    const encoder = this.#encoder;
    let pendingHighSurrogate = null;

    this.#transform = new TransformStream({
      transform(chunk, controller) {
        let str = String(chunk);
        if (str.length === 0) return;

        if (pendingHighSurrogate !== null) {
          const first = str.charCodeAt(0);
          if (first >= 0xdc00 && first <= 0xdfff) {
            str = pendingHighSurrogate + str;
          } else {
            str = "\uFFFD" + str;
          }
          pendingHighSurrogate = null;
        }

        const last = str.charCodeAt(str.length - 1);
        if (last >= 0xd800 && last <= 0xdbff) {
          pendingHighSurrogate = str[str.length - 1];
          str = str.slice(0, -1);
        }

        if (str.length > 0) {
          const encoded = encoder.encode(str);
          if (encoded.byteLength > 0) controller.enqueue(encoded);
        }
      },
      flush(controller) {
        if (pendingHighSurrogate !== null) {
          pendingHighSurrogate = null;
          controller.enqueue(encoder.encode("\uFFFD"));
        }
      }
    });
  }

  get encoding() {
    return "utf-8";
  }

  get readable() {
    return this.#transform.readable;
  }

  get writable() {
    return this.#transform.writable;
  }

  get [Symbol.toStringTag]() {
    return "TextEncoderStream";
  }
}

export {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableByteStreamController,
  ReadableStream,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  ReadableStreamDefaultController,
  ReadableStreamDefaultReader,
  TransformStream,
  TransformStreamDefaultController,
  WritableStream,
  WritableStreamDefaultController,
  WritableStreamDefaultWriter
};

export function installStreams(target = globalThis) {
  const globals = {
    ReadableStream,
    WritableStream,
    TransformStream,
    TextDecoderStream,
    TextEncoderStream,
    ByteLengthQueuingStrategy,
    CountQueuingStrategy,
    ReadableStreamDefaultReader,
    ReadableStreamBYOBReader,
    ReadableStreamDefaultController,
    ReadableByteStreamController,
    ReadableStreamBYOBRequest,
    WritableStreamDefaultWriter,
    WritableStreamDefaultController,
    TransformStreamDefaultController
  };
  for (const [name, value] of Object.entries(globals)) {
    if (target[name] === undefined) {
      Object.defineProperty(target, name, {
        value,
        writable: true,
        configurable: true,
        enumerable: false
      });
    }
  }
}

export default {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableByteStreamController,
  ReadableStream,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
  ReadableStreamDefaultController,
  ReadableStreamDefaultReader,
  TextDecoderStream,
  TextEncoderStream,
  TransformStream,
  TransformStreamDefaultController,
  WritableStream,
  WritableStreamDefaultController,
  WritableStreamDefaultWriter
};
