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
  function TextDecoder(label, options) {
    if (!new.target) {
      throw new TypeError("TextDecoder constructor requires 'new'");
    }
    const resolvedLabel = label === undefined ? undefined : String(label);
    if (supportsNativeLabel(resolvedLabel)) {
      return Reflect.construct(NativeTextDecoder, [resolvedLabel, options], new.target);
    }
    return new.target === TextDecoder
      ? new FallbackTextDecoder(resolvedLabel, options)
      : Reflect.construct(FallbackTextDecoder, [resolvedLabel, options], new.target);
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
