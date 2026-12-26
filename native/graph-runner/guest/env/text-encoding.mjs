// Native QuickJsEngine installs C++ WHATWG TextEncoder and TextDecoder
// (utf-8, utf-16le, utf-16be, windows-1252 / latin1 / iso-8859-1 / ascii).
// Keep the JS polyfill only as a fallback when native bindings are absent or
// when a caller requests a legacy encoding outside the native fast path.
import encoding from "text-encoding";

const WRAPPED = Symbol.for("nodetool.textDecoderWrapped");
const SUPPORTS_LABEL = Symbol.for("nodetool.textDecoderSupportsLabel");
const NativeTextEncoder = globalThis.TextEncoder;
const NativeTextDecoder = globalThis.TextDecoder;

const NATIVE_LABELS = new Set([
  "utf-8", "utf8", "unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "x-unicode20utf8",
  "utf-16", "utf-16le", "ucs-2", "unicode", "unicodefeff", "csunicode", "iso-10646-ucs-2",
  "utf-16be", "unicodefffe",
  "windows-1252", "cp1252", "x-cp1252", "iso-8859-1", "iso8859-1", "iso88591",
  "iso_8859-1", "iso_8859-1:1987", "latin1", "l1", "ascii", "us-ascii",
  "ansi_x3.4-1968", "ansi_x3.4-1986", "cp819", "ibm819", "csisolatin1"
]);

function supportsNativeLabel(label) {
  if (label === undefined) return true;
  if (typeof NativeTextDecoder?.[SUPPORTS_LABEL] === "function") {
    return Boolean(NativeTextDecoder[SUPPORTS_LABEL](label));
  }
  return NATIVE_LABELS.has(label.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, "").toLowerCase());
}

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
  // Delegate legacy-encoding instances (including ES subclasses of TextDecoder)
  // to an internal FallbackTextDecoder without invoking Reflect.construct on
  // text-encoding's constructor, which rejects non-FallbackTextDecoder prototypes
  // via `this instanceof TextDecoder` (ASTRA-R3-GR-14).
  const fallbackDecoders = new WeakMap();
  const nativeDecode = NativeTextDecoder.prototype.decode;
  const nativeEncodingGet = Object.getOwnPropertyDescriptor(NativeTextDecoder.prototype, "encoding")?.get;
  const nativeFatalGet = Object.getOwnPropertyDescriptor(NativeTextDecoder.prototype, "fatal")?.get;
  const nativeIgnoreBomGet = Object.getOwnPropertyDescriptor(NativeTextDecoder.prototype, "ignoreBOM")?.get;

  function TextDecoder(label, options) {
    if (!new.target) {
      throw new TypeError("TextDecoder constructor requires 'new'");
    }
    const resolvedLabel = label === undefined ? undefined : String(label);
    if (supportsNativeLabel(resolvedLabel)) {
      return Reflect.construct(NativeTextDecoder, [resolvedLabel, options], new.target);
    }
    const fallback = new FallbackTextDecoder(resolvedLabel, options);
    const instance = Object.create(new.target.prototype);
    fallbackDecoders.set(instance, fallback);
    return instance;
  }

  TextDecoder.prototype = Object.create(NativeTextDecoder.prototype, {
    constructor: { value: TextDecoder, writable: true, enumerable: false, configurable: true },
    decode: {
      value: function decode(...args) {
        const fb = fallbackDecoders.get(this);
        if (fb !== undefined) return fb.decode(...args);
        return nativeDecode.apply(this, args);
      },
      writable: true,
      enumerable: false,
      configurable: true
    },
    encoding: {
      get() {
        const fb = fallbackDecoders.get(this);
        if (fb !== undefined) return fb.encoding;
        return nativeEncodingGet.call(this);
      },
      enumerable: true,
      configurable: true
    },
    fatal: {
      get() {
        const fb = fallbackDecoders.get(this);
        if (fb !== undefined) return fb.fatal;
        return nativeFatalGet.call(this);
      },
      enumerable: true,
      configurable: true
    },
    ignoreBOM: {
      get() {
        const fb = fallbackDecoders.get(this);
        if (fb !== undefined) return fb.ignoreBOM;
        return nativeIgnoreBomGet.call(this);
      },
      enumerable: true,
      configurable: true
    }
  });

  Object.defineProperty(TextDecoder, Symbol.hasInstance, {
    value(instance) {
      if (instance === null || (typeof instance !== "object" && typeof instance !== "function")) {
        return false;
      }
      // Restrict compatibility handling to the base TextDecoder constructor so
      // ES subclasses keep ordinary receiver-specific instanceof semantics
      // (ASTRA-R4-GR-10).
      if (this === TextDecoder) {
        return (
          Object.prototype.isPrototypeOf.call(TextDecoder.prototype, instance) ||
          instance instanceof NativeTextDecoder ||
          instance instanceof FallbackTextDecoder
        );
      }
      return Function.prototype[Symbol.hasInstance].call(this, instance);
    },
    configurable: true
  });
  Object.defineProperty(TextDecoder, WRAPPED, { value: true });
  globalThis.TextDecoder = TextDecoder;
}
