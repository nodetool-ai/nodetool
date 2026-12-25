// Native QuickJsEngine installs C++ WHATWG TextEncoder and TextDecoder
// (utf-8, utf-16le, utf-16be, windows-1252 / latin1 / iso-8859-1 / ascii).
// Keep the JS polyfill only as a fallback when native bindings are absent or
// when a caller requests a legacy encoding outside the native fast path.
import encoding from "text-encoding";

const WRAPPED = Symbol.for("nodetool.textDecoderWrapped");
const NativeTextEncoder = globalThis.TextEncoder;
const NativeTextDecoder = globalThis.TextDecoder;

if (typeof NativeTextEncoder !== "function") {
  globalThis.TextEncoder = encoding.TextEncoder;
}

if (typeof NativeTextDecoder !== "function") {
  globalThis.TextDecoder = encoding.TextDecoder;
} else if (
  !NativeTextDecoder[WRAPPED] &&
  encoding?.TextDecoder &&
  encoding.TextDecoder !== NativeTextDecoder
) {
  const FallbackTextDecoder = encoding.TextDecoder;
  function TextDecoder(label, options) {
    if (!new.target) {
      throw new TypeError("TextDecoder constructor requires 'new'");
    }
    const resolvedLabel = label === undefined ? undefined : String(label);
    try {
      return Reflect.construct(NativeTextDecoder, [resolvedLabel, options], new.target);
    } catch (error) {
      if (error instanceof RangeError) {
        return new FallbackTextDecoder(resolvedLabel, options);
      }
      throw error;
    }
  }
  TextDecoder.prototype = NativeTextDecoder.prototype;
  Object.defineProperty(TextDecoder, Symbol.hasInstance, {
    value(instance) {
      return instance instanceof NativeTextDecoder || instance instanceof FallbackTextDecoder;
    },
    configurable: true
  });
  Object.defineProperty(TextDecoder, WRAPPED, { value: true });
  globalThis.TextDecoder = TextDecoder;
}
