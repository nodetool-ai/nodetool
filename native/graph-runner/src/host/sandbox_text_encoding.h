// Native C++ WHATWG TextEncoder and TextDecoder bindings for QuickJS contexts.
// Replaces the bundled pure-JS text-encoding polyfill (~686 KB per copy) with
// zero-parse C++ classes installed directly on globalThis.
#pragma once

#include "js/quickjs_flags.h"
#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <memory>
#include <quickjs.h>
#include <string>
#include <string_view>
#include <vector>

namespace gr::host {
using js::kQuickJsCompileModule;
using js::kQuickJsConfigurable;
using js::kQuickJsEnumerable;
using js::kQuickJsEnumerableStrings;
using js::kQuickJsEnumerableWritableConfigurable;
using js::kQuickJsGetSet;
using js::kQuickJsModule;
using js::kQuickJsWritableConfigurable;
// Thread affinity: owning QuickJS context thread only.
class QuickJsValueOwner {
public:
  QuickJsValueOwner(JSContext* ctx, JSValue value) noexcept : ctx_(ctx), value_(value) {}
  ~QuickJsValueOwner() { JS_FreeValue(ctx_, value_); }
  QuickJsValueOwner(const QuickJsValueOwner&) = delete;
  QuickJsValueOwner& operator=(const QuickJsValueOwner&) = delete;
  QuickJsValueOwner(QuickJsValueOwner&& other) noexcept : ctx_(other.ctx_), value_(other.release()) {}
  JSValue get() const noexcept { return value_; }
  JSValue release() noexcept {
    JSValue result = value_;
    value_ = JS_UNDEFINED;
    return result;
  }

private:
  JSContext* ctx_;
  JSValue value_;
};
} // namespace gr::host

namespace gr::host::text_encoding {

enum class EncodingKind {
  Utf8,
  Utf16Le,
  Utf16Be,
  Windows1252,
};

struct DecoderState {
  EncodingKind kind = EncodingKind::Utf8;
  bool fatal = false;
  bool ignoreBom = false;
  bool bomSeen = false;

  // WHATWG UTF-8 streaming decoder state.
  uint32_t codePoint = 0;
  uint8_t bytesSeen = 0;
  uint8_t bytesNeeded = 0;
  uint8_t lowerBoundary = 0x80;
  uint8_t upperBoundary = 0xBF;

  // UTF-16 streaming state.
  bool hasLeadByte = false;
  uint8_t leadByte = 0;
  uint16_t leadSurrogate = 0;

  void reset() {
    bomSeen = false;
    codePoint = 0;
    bytesSeen = 0;
    bytesNeeded = 0;
    lowerBoundary = 0x80;
    upperBoundary = 0xBF;
    hasLeadByte = false;
    leadByte = 0;
    leadSurrogate = 0;
  }

  const char* canonicalName() const {
    switch (kind) {
      case EncodingKind::Utf8: return "utf-8";
      case EncodingKind::Utf16Le: return "utf-16le";
      case EncodingKind::Utf16Be: return "utf-16be";
      case EncodingKind::Windows1252: return "windows-1252";
    }
    return "utf-8";
  }
};

// WHATWG Encoding Standard Windows-1252 mapping for 0x80..0x9F.
constexpr std::array<uint16_t, 32> kWin1252Table = {
    0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
    0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x017D, 0x008F,
    0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
    0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
};

inline void appendUtf8(std::string& out, uint32_t cp) {
  if (cp <= 0x7F) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FF) {
    out.push_back(static_cast<char>(0xC0u | (cp >> 6u)));
    out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
  } else if (cp <= 0xFFFF) {
    out.push_back(static_cast<char>(0xE0u | (cp >> 12u)));
    out.push_back(static_cast<char>(0x80u | ((cp >> 6u) & 0x3Fu)));
    out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
  } else {
    out.push_back(static_cast<char>(0xF0u | (cp >> 18u)));
    out.push_back(static_cast<char>(0x80u | ((cp >> 12u) & 0x3Fu)));
    out.push_back(static_cast<char>(0x80u | ((cp >> 6u) & 0x3Fu)));
    out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
  }
}

inline void appendReplacement(std::string& out) {
  out.append("\xEF\xBF\xBD", 3);
}

inline bool parseEncodingLabel(std::string_view raw, EncodingKind& outKind) {
  size_t start = 0;
  size_t end = raw.size();
  while (start < end && (raw[start] == ' ' || raw[start] == '\t' || raw[start] == '\n' ||
                         raw[start] == '\r' || raw[start] == '\f')) {
    ++start;
  }
  while (end > start && (raw[end - 1] == ' ' || raw[end - 1] == '\t' || raw[end - 1] == '\n' ||
                         raw[end - 1] == '\r' || raw[end - 1] == '\f')) {
    --end;
  }
  const size_t trimmedLen = end - start;
  std::array<char, 32> buf{};
  if (trimmedLen == 0 || trimmedLen > buf.size()) return false;
  for (size_t i = 0; i < trimmedLen; ++i) {
    const unsigned char ch = static_cast<unsigned char>(raw[start + i]);
    buf[i] = static_cast<char>(std::tolower(ch));
  }
  const std::string_view label(buf.data(), trimmedLen);
  if (label == "utf-8" || label == "utf8" || label == "unicode-1-1-utf-8" ||
      label == "unicode11utf8" || label == "unicode20utf8" || label == "x-unicode20utf8") {
    outKind = EncodingKind::Utf8;
    return true;
  }
  if (label == "utf-16" || label == "utf-16le" || label == "ucs-2" || label == "unicode" ||
      label == "unicodefeff" || label == "csunicode" || label == "iso-10646-ucs-2") {
    outKind = EncodingKind::Utf16Le;
    return true;
  }
  if (label == "utf-16be" || label == "unicodefffe") {
    outKind = EncodingKind::Utf16Be;
    return true;
  }
  if (label == "windows-1252" || label == "cp1252" || label == "x-cp1252" ||
      label == "iso-8859-1" || label == "iso8859-1" || label == "iso88591" ||
      label == "iso_8859-1" || label == "iso_8859-1:1987" || label == "latin1" ||
      label == "l1" || label == "ascii" || label == "us-ascii" ||
      label == "ansi_x3.4-1968" || label == "ansi_x3.4-1986" || label == "cp819" ||
      label == "ibm819" || label == "csisolatin1") {
    outKind = EncodingKind::Windows1252;
    return true;
  }
  return false;
}

// WHATWG Encoding Standard §8.1.1 UTF-8 decoder.
inline bool decodeUtf8(DecoderState& st, const uint8_t* data, size_t len, bool stream,
                       std::string& out) {
  out.reserve(out.size() + len);
  size_t i = 0;
  while (i < len) {
    const uint8_t b = data[i];
    if (st.bytesNeeded == 0) {
      if (b <= 0x7F) {
        const size_t start = i;
        ++i;
        while (i < len && data[i] <= 0x7F) ++i;
        st.bomSeen = true;
        out.append(reinterpret_cast<const char*>(data + start), i - start);
      } else if (b >= 0xC2 && b <= 0xDF) {
        st.bytesNeeded = 1;
        st.codePoint = b & 0x1Fu;
        ++i;
      } else if (b >= 0xE0 && b <= 0xEF) {
        if (b == 0xE0) st.lowerBoundary = 0xA0;
        if (b == 0xED) st.upperBoundary = 0x9F;
        st.bytesNeeded = 2;
        st.codePoint = b & 0x0Fu;
        ++i;
      } else if (b >= 0xF0 && b <= 0xF4) {
        if (b == 0xF0) st.lowerBoundary = 0x90;
        if (b == 0xF4) st.upperBoundary = 0x8F;
        st.bytesNeeded = 3;
        st.codePoint = b & 0x07u;
        ++i;
      } else {
        if (st.fatal) {
          if (!stream) {
            st.reset();
          }
          return false;
        }
        st.bomSeen = true;
        appendReplacement(out);
        ++i;
      }
      continue;
    }

    if (b < st.lowerBoundary || b > st.upperBoundary) {
      st.codePoint = 0;
      st.bytesNeeded = 0;
      st.bytesSeen = 0;
      st.lowerBoundary = 0x80;
      st.upperBoundary = 0xBF;
      if (st.fatal) {
        if (!stream) {
          st.reset();
        }
        return false;
      }
      st.bomSeen = true;
      appendReplacement(out);
      // Re-process byte `b` in the ground state (maximal subpart rule).
      continue;
    }

    st.lowerBoundary = 0x80;
    st.upperBoundary = 0xBF;
    st.codePoint = (st.codePoint << 6u) | (b & 0x3Fu);
    ++st.bytesSeen;
    ++i;

    if (st.bytesSeen != st.bytesNeeded) continue;

    const uint32_t cp = st.codePoint;
    st.codePoint = 0;
    st.bytesNeeded = 0;
    st.bytesSeen = 0;

    if (!st.bomSeen) {
      st.bomSeen = true;
      if (cp == 0xFEFF && !st.ignoreBom) continue;
    }
    appendUtf8(out, cp);
  }

  if (!stream) {
    const bool incomplete = st.bytesNeeded != 0;
    st.reset();
    if (incomplete) {
      if (st.fatal) return false;
      appendReplacement(out);
    }
  }
  return true;
}

inline bool decodeUtf16(DecoderState& st, const uint8_t* data, size_t len, bool stream,
                        std::string& out) {
  const bool bigEndian = st.kind == EncodingKind::Utf16Be;
  out.reserve(out.size() + len);

  auto emitCodeUnit = [&](uint16_t unit) -> bool {
    if (st.leadSurrogate != 0) {
      const uint16_t lead = st.leadSurrogate;
      st.leadSurrogate = 0;
      if (unit >= 0xDC00 && unit <= 0xDFFF) {
        const uint32_t cp =
            0x10000u + ((static_cast<uint32_t>(lead - 0xD800) << 10u) |
                        (static_cast<uint32_t>(unit) - 0xDC00u));
        st.bomSeen = true;
        appendUtf8(out, cp);
        return true;
      }
      if (st.fatal) return false;
      st.bomSeen = true;
      appendReplacement(out);
      // Fall through to process `unit` fresh.
    }

    if (unit >= 0xD800 && unit <= 0xDBFF) {
      st.leadSurrogate = unit;
      return true;
    }
    if (unit >= 0xDC00 && unit <= 0xDFFF) {
      if (st.fatal) return false;
      st.bomSeen = true;
      appendReplacement(out);
      return true;
    }
    if (!st.bomSeen) {
      st.bomSeen = true;
      if (unit == 0xFEFF && !st.ignoreBom) return true;
    }
    appendUtf8(out, unit);
    return true;
  };

  for (size_t i = 0; i < len; ++i) {
    if (!st.hasLeadByte) {
      st.leadByte = data[i];
      st.hasLeadByte = true;
      continue;
    }
    const uint8_t b0 = st.leadByte;
    const uint8_t b1 = data[i];
    st.hasLeadByte = false;
    const uint16_t unit =
        bigEndian
            ? static_cast<uint16_t>((static_cast<uint32_t>(b0) << 8u) | b1)
            : static_cast<uint16_t>(b0 | (static_cast<uint32_t>(b1) << 8u));
    if (!emitCodeUnit(unit)) {
      if (!stream) st.reset();
      return false;
    }
  }

  if (!stream) {
    const bool dangling = st.hasLeadByte || st.leadSurrogate != 0;
    st.reset();
    if (dangling) {
      if (st.fatal) return false;
      appendReplacement(out);
    }
  }
  return true;
}

inline void decodeWin1252(const uint8_t* data, size_t len, std::string& out) {
  out.reserve(out.size() + len);
  for (size_t i = 0; i < len; ++i) {
    const uint8_t b = data[i];
    if (b < 0x80) {
      out.push_back(static_cast<char>(b));
    } else if (b < 0xA0) {
      appendUtf8(out, kWin1252Table[b - 0x80]);
    } else {
      appendUtf8(out, b);
    }
  }
}

inline bool isWtf8Surrogate(const uint8_t* p, size_t remaining) {
  return remaining >= 3 && p[0] == 0xED && (p[1] >= 0xA0 && p[1] <= 0xBF) &&
         (p[2] >= 0x80 && p[2] <= 0xBF);
}

inline bool extractBufferView(JSContext* ctx, JSValueConst input, const uint8_t*& outPtr,
                              size_t& outLen, JSValue& ownerToFree) {
  ownerToFree = JS_UNDEFINED;
  if (JS_IsUndefined(input)) {
    outPtr = nullptr;
    outLen = 0;
    return true;
  }
  const int typedArray = JS_GetTypedArrayType(input);
  if (typedArray < 0) {
    size_t size = 0;
    auto* data = JS_GetArrayBuffer(ctx, &size, input);
    if (!JS_HasException(ctx)) {
      outPtr = data;
      outLen = size;
      return true;
    }
    if (JS_IsArrayBuffer(input)) {
      // Preserve a detached ArrayBuffer error. Shared buffers cannot detach.
      return false;
    }
    // The native probe accepts both buffer brands without guest getters.
    // A non-buffer falls through to the view paths below.
    JS_FreeValue(ctx, JS_GetException(ctx));
  }
  if (typedArray >= 0) {
    size_t offset = 0, length = 0;
    QuickJsValueOwner backing(ctx, JS_GetTypedArrayBuffer(ctx, input, &offset, &length, nullptr));
    if (JS_IsException(backing.get())) {
      return false;
    }
    size_t size = 0;
    auto* data = JS_GetArrayBuffer(ctx, &size, backing.get());
    if (JS_HasException(ctx)) {
      return false;
    }
    if (offset > size || length > size - offset) {
      JS_ThrowTypeError(ctx, "TextDecoder.decode: invalid buffer view");
      return false;
    }
    ownerToFree = backing.release();
    outPtr = data ? data + offset : nullptr;
    outLen = length;
    return true;
  }
  // DataView and the existing {buffer, byteOffset, byteLength} bridge form.
  if (JS_IsObject(input)) {
    QuickJsValueOwner backing(ctx, JS_GetPropertyStr(ctx, input, "buffer"));
    if (JS_IsException(backing.get())) {
      return false;
    }
    if (!JS_IsUndefined(backing.get())) {
      QuickJsValueOwner offset(ctx, JS_GetPropertyStr(ctx, input, "byteOffset"));
      if (JS_IsException(offset.get())) {
        return false;
      }
      QuickJsValueOwner length(ctx, JS_GetPropertyStr(ctx, input, "byteLength"));
      if (JS_IsException(length.get())) {
        return false;
      }
      int64_t off = 0, len = 0;
      if (JS_ToInt64(ctx, &off, offset.get()) < 0 || JS_ToInt64(ctx, &len, length.get()) < 0) {
        return false;
      }
      // Get the pointer after all guest getters/conversions, which may detach it.
      size_t size = 0;
      auto* data = JS_GetArrayBuffer(ctx, &size, backing.get());
      if (JS_HasException(ctx)) {
        return false;
      }
      if (off >= 0 && len >= 0 && static_cast<uint64_t>(off) <= size &&
          static_cast<uint64_t>(len) <= size - static_cast<size_t>(off)) {
        ownerToFree = backing.release();
        outPtr = data ? data + static_cast<size_t>(off) : nullptr;
        outLen = static_cast<size_t>(len);
        return true;
      }
    }
  }
  JS_ThrowTypeError(ctx, "TextDecoder.decode: input must be an ArrayBuffer or ArrayBufferView");
  return false;
}

inline JSValue encoderCtor(JSContext* ctx, JSValueConst newTarget, int, JSValueConst*) {
  if (JS_IsUndefined(newTarget)) {
    return JS_ThrowTypeError(ctx, "TextEncoder constructor requires 'new'");
  }
  JSValue proto = JS_GetPropertyStr(ctx, newTarget, "prototype");
  if (JS_IsException(proto)) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProto(ctx, proto);
  JS_FreeValue(ctx, proto);
  return obj;
}

// RAII owner for a UTF-8 C string returned by JS_ToCStringLen.
// Thread affinity: QuickJS context thread only.
class ScopedJsCString {
public:
  ScopedJsCString(JSContext* ctx, const char* str) noexcept : ctx_(ctx), str_(str) {}
  ScopedJsCString(const ScopedJsCString&) = delete;
  ScopedJsCString& operator=(const ScopedJsCString&) = delete;
  ~ScopedJsCString() noexcept {
    if (ctx_ && str_) JS_FreeCString(ctx_, str_);
  }
  const char* get() const noexcept { return str_; }

private:
  JSContext* ctx_ = nullptr;
  const char* str_ = nullptr;
};

inline JSValue encoderEncoding(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  return JS_NewString(ctx, "utf-8");
}

inline JSValue encoderEncode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1 || JS_IsUndefined(argv[0])) {
    return JS_NewUint8ArrayCopy(ctx, nullptr, 0);
  }
  size_t len = 0;
  const char* str = JS_ToCStringLen(ctx, &len, argv[0]);
  if (!str) return JS_EXCEPTION;
  const ScopedJsCString ownedStr(ctx, str);
  const auto* bytes = reinterpret_cast<const uint8_t*>(str);

  bool hasLoneSurrogate = false;
  if (len >= 3) {
    if (const void* hit = std::memchr(bytes, 0xED, len)) {
      const size_t start = static_cast<size_t>(static_cast<const uint8_t*>(hit) - bytes);
      for (size_t i = start; i + 2 < len; ++i) {
        if (isWtf8Surrogate(bytes + i, len - i)) {
          hasLoneSurrogate = true;
          break;
        }
      }
    }
  }

  if (!hasLoneSurrogate) {
    return JS_NewUint8ArrayCopy(ctx, bytes, len);
  }
  try {
    std::vector<uint8_t> sanitized;
    sanitized.reserve(len);
    for (size_t i = 0; i < len;) {
      if (isWtf8Surrogate(bytes + i, len - i)) {
        sanitized.push_back(0xEF);
        sanitized.push_back(0xBF);
        sanitized.push_back(0xBD);
        i += 3;
      } else {
        sanitized.push_back(bytes[i]);
        ++i;
      }
    }
    return JS_NewUint8ArrayCopy(ctx, sanitized.data(), sanitized.size());
  } catch (const std::bad_alloc&) {
    return JS_ThrowOutOfMemory(ctx);
  }
}

inline JSValue encoderEncodeInto(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "TextEncoder.encodeInto: destination must be a Uint8Array");
  }

  size_t read = 0;
  size_t written = 0;
  {
    // Coerce the source string FIRST: JS_ToCStringLen can execute guest toString()
    // hooks that transfer, detach, or resize the destination ArrayBuffer.
    size_t srcLen = 0;
    const char* rawSrc = nullptr;
    if (!JS_IsUndefined(argv[0])) {
      rawSrc = JS_ToCStringLen(ctx, &srcLen, argv[0]);
      if (!rawSrc) return JS_EXCEPTION;
    }
    const ScopedJsCString ownedSrc(ctx, rawSrc);
    const auto* src = reinterpret_cast<const uint8_t*>(rawSrc ? rawSrc : "");

    // Acquire and validate destination view ONLY after source coercion, with zero
    // intervening guest calls before the memcpy loop completes.
    if (JS_GetTypedArrayType(argv[1]) != JS_TYPED_ARRAY_UINT8) {
      return JS_ThrowTypeError(ctx, "TextEncoder.encodeInto: destination must be a Uint8Array");
    }
    size_t byteOffset = 0;
    size_t byteLen = 0;
    const QuickJsValueOwner backing(
        ctx, JS_GetTypedArrayBuffer(ctx, argv[1], &byteOffset, &byteLen, nullptr));
    if (JS_IsException(backing.get())) return JS_EXCEPTION;
    size_t bufSize = 0;
    uint8_t* dst = JS_GetArrayBuffer(ctx, &bufSize, backing.get());
    if (JS_HasException(ctx)) return JS_EXCEPTION;
    if (byteOffset > bufSize) {
      return JS_ThrowTypeError(ctx, "TextEncoder.encodeInto: invalid Uint8Array");
    }
    if (byteLen > bufSize - byteOffset) {
      // Length-tracking ResizableArrayBuffer views pass JS_GetTypedArrayBuffer's OOB
      // check when shrunk, while ta->length still holds the initial length.
      byteLen = bufSize - byteOffset;
    }
    if (byteLen > 0 && !dst) {
      return JS_ThrowTypeError(ctx, "TextEncoder.encodeInto: detached Uint8Array");
    }
    if (dst && byteOffset > 0) {
      dst += byteOffset;
    }

    size_t i = 0;
    while (i < srcLen) {
      size_t seqLen = 1;
      size_t utf16Units = 1;
      uint8_t tmp[4];
      if (isWtf8Surrogate(src + i, srcLen - i)) {
        seqLen = 3;
        tmp[0] = 0xEF;
        tmp[1] = 0xBF;
        tmp[2] = 0xBD;
      } else if ((src[i] & 0xE0u) == 0xC0 && i + 1 < srcLen) {
        seqLen = 2;
        tmp[0] = src[i];
        tmp[1] = src[i + 1];
      } else if ((src[i] & 0xF0u) == 0xE0 && i + 2 < srcLen) {
        seqLen = 3;
        tmp[0] = src[i];
        tmp[1] = src[i + 1];
        tmp[2] = src[i + 2];
      } else if ((src[i] & 0xF8u) == 0xF0 && i + 3 < srcLen) {
        seqLen = 4;
        utf16Units = 2;
        tmp[0] = src[i];
        tmp[1] = src[i + 1];
        tmp[2] = src[i + 2];
        tmp[3] = src[i + 3];
      } else {
        tmp[0] = src[i];
      }
      if (written + seqLen > byteLen) break;
      std::memcpy(dst + written, tmp, seqLen);
      written += seqLen;
      read += utf16Units;
      i += seqLen;
    }
  }

  QuickJsValueOwner out(ctx, JS_NewObject(ctx));
  if (JS_IsException(out.get())) return JS_EXCEPTION;
  if (JS_DefinePropertyValueStr(ctx, out.get(), "read",
                                JS_NewInt64(ctx, static_cast<int64_t>(read)),
                                kQuickJsEnumerableWritableConfigurable) < 0) {
    return JS_EXCEPTION;
  }
  if (JS_DefinePropertyValueStr(ctx, out.get(), "written",
                                JS_NewInt64(ctx, static_cast<int64_t>(written)),
                                kQuickJsEnumerableWritableConfigurable) < 0) {
    return JS_EXCEPTION;
  }
  return out.release();
}

inline void decoderFinalizer(JSRuntime*, JSValue val) {
  std::unique_ptr<DecoderState> owner(
      static_cast<DecoderState *>(JS_GetOpaque(val, JS_GetClassID(val))));
}

inline JSValue decoderSupportsLabel(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1 || JS_IsUndefined(argv[0])) return JS_NewBool(ctx, 1);
  size_t len = 0;
  const char* raw = JS_ToCStringLen(ctx, &len, argv[0]);
  if (!raw) return JS_EXCEPTION;
  const ScopedJsCString ownedRaw(ctx, raw);
  EncodingKind kind = EncodingKind::Utf8;
  return JS_NewBool(ctx, parseEncodingLabel(std::string_view(raw, len), kind) ? 1 : 0);
}

inline JSValue decoderCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv,
                           int magic) {
  if (JS_IsUndefined(newTarget)) {
    return JS_ThrowTypeError(ctx, "TextDecoder constructor requires 'new'");
  }
  const auto classId = static_cast<JSClassID>(magic);

  EncodingKind kind = EncodingKind::Utf8;
  if (argc >= 1 && !JS_IsUndefined(argv[0])) {
    size_t len = 0;
    const char* raw = JS_ToCStringLen(ctx, &len, argv[0]);
    if (!raw) return JS_EXCEPTION;
    const ScopedJsCString ownedRaw(ctx, raw);
    if (!parseEncodingLabel(std::string_view(raw, len), kind)) {
      return JS_ThrowRangeError(ctx, "The encoding label provided ('%s') is invalid.", raw);
    }
  }

  bool fatal = false;
  bool ignoreBom = false;
  if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
    if (!JS_IsObject(argv[1])) {
      return JS_ThrowTypeError(ctx, "TextDecoder options must be an object");
    }
    const QuickJsValueOwner fatalVal(ctx, JS_GetPropertyStr(ctx, argv[1], "fatal"));
    if (JS_IsException(fatalVal.get())) return JS_EXCEPTION;
    const int fatalBool = JS_ToBool(ctx, fatalVal.get());
    if (fatalBool < 0) return JS_EXCEPTION;
    fatal = fatalBool > 0;

    const QuickJsValueOwner bomVal(ctx, JS_GetPropertyStr(ctx, argv[1], "ignoreBOM"));
    if (JS_IsException(bomVal.get())) return JS_EXCEPTION;
    const int bomBool = JS_ToBool(ctx, bomVal.get());
    if (bomBool < 0) return JS_EXCEPTION;
    ignoreBom = bomBool > 0;
  }

  const QuickJsValueOwner proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  QuickJsValueOwner obj(ctx, JS_NewObjectProtoClass(ctx, proto.get(), classId));
  if (JS_IsException(obj.get())) return JS_EXCEPTION;

  try {
    auto state = std::make_unique<DecoderState>();
    state->kind = kind;
    state->fatal = fatal;
    state->ignoreBom = ignoreBom;
    JS_SetOpaque(obj.get(), state.release());
  } catch (const std::bad_alloc&) {
    return JS_ThrowOutOfMemory(ctx);
  }
  return obj.release();
}

inline DecoderState* requireDecoder(JSContext* ctx, JSValueConst thisVal, int magic) {
  return static_cast<DecoderState*>(
      JS_GetOpaque2(ctx, thisVal, static_cast<JSClassID>(magic)));
}

inline JSValue decoderEncoding(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*,
                               int magic) {
  auto* st = requireDecoder(ctx, thisVal, magic);
  if (!st) return JS_EXCEPTION;
  return JS_NewString(ctx, st->canonicalName());
}

inline JSValue decoderFatal(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* st = requireDecoder(ctx, thisVal, magic);
  if (!st) return JS_EXCEPTION;
  return JS_NewBool(ctx, st->fatal);
}

inline JSValue decoderIgnoreBom(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*,
                                int magic) {
  auto* st = requireDecoder(ctx, thisVal, magic);
  if (!st) return JS_EXCEPTION;
  return JS_NewBool(ctx, st->ignoreBom);
}

inline JSValue decoderDecode(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                             int magic) {
  auto* st = requireDecoder(ctx, thisVal, magic);
  if (!st) return JS_EXCEPTION;

  bool stream = false;
  if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
    if (!JS_IsObject(argv[1])) {
      return JS_ThrowTypeError(ctx, "TextDecoder.decode options must be an object");
    }
    const QuickJsValueOwner streamVal(ctx, JS_GetPropertyStr(ctx, argv[1], "stream"));
    if (JS_IsException(streamVal.get())) return JS_EXCEPTION;
    const int streamBool = JS_ToBool(ctx, streamVal.get());
    if (streamBool < 0) return JS_EXCEPTION;
    stream = streamBool > 0;
  }

  const uint8_t* ptr = nullptr;
  size_t len = 0;
  JSValue rawOwner = JS_UNDEFINED;
  if (argc >= 1 && !extractBufferView(ctx, argv[0], ptr, len, rawOwner)) {
    return JS_EXCEPTION;
  }
  const QuickJsValueOwner owner(ctx, rawOwner);

  if (st->kind == EncodingKind::Utf8 && st->bytesNeeded == 0) {
    const uint8_t* p = ptr;
    size_t n = len;
    bool strippedBom = false;
    if (!st->bomSeen && !st->ignoreBom && n >= 3 && p[0] == 0xEF && p[1] == 0xBB && p[2] == 0xBF) {
      p += 3;
      n -= 3;
      strippedBom = true;
    }
    bool allAscii = true;
    for (size_t i = 0; i < n; ++i) {
      if (p[i] >= 0x80) {
        allAscii = false;
        break;
      }
    }
    if (allAscii) {
      if (strippedBom || n > 0) st->bomSeen = true;
      if (!stream) st->reset();
      return JS_NewStringLen(ctx, p ? reinterpret_cast<const char*>(p) : "", n);
    }
  }

  try {
    std::string out;
    bool ok = true;
    switch (st->kind) {
      case EncodingKind::Utf8:
        ok = decodeUtf8(*st, ptr, len, stream, out);
        break;
      case EncodingKind::Utf16Le:
      case EncodingKind::Utf16Be:
        ok = decodeUtf16(*st, ptr, len, stream, out);
        break;
      case EncodingKind::Windows1252:
        decodeWin1252(ptr, len, out);
        if (!stream) st->reset();
        break;
    }

    if (!ok) {
      return JS_ThrowTypeError(ctx, "The encoded data was not valid for encoding %s",
                               st->canonicalName());
    }
    return JS_NewStringLen(ctx, out.data(), out.size());
  } catch (const std::bad_alloc&) {
    return JS_ThrowOutOfMemory(ctx);
  }
}

inline void defineGetter(JSContext* ctx, JSValueConst proto, const char* name, JSValue getter) {
  JSAtom atom = JS_NewAtom(ctx, name);
  JS_DefinePropertyGetSet(ctx, proto, atom, getter, JS_UNDEFINED,
                          kQuickJsConfigurable | kQuickJsEnumerable);
  JS_FreeAtom(ctx, atom);
}

// Computes the exact WHATWG UTF-8 encoded byte length of a JS string without
// allocating a Uint8Array. QuickJS stores valid surrogate pairs as 4-byte UTF-8
// and lone surrogates as 3-byte WTF-8 (matching the 3-byte U+FFFD replacement).
inline JSValue utf8ByteLength(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1 || JS_IsUndefined(argv[0])) {
    return JS_NewInt64(ctx, 0);
  }
  size_t len = 0;
  const char* str = JS_ToCStringLen(ctx, &len, argv[0]);
  if (!str) return JS_EXCEPTION;
  JS_FreeCString(ctx, str);
  return JS_NewInt64(ctx, static_cast<int64_t>(len));
}

inline void install(JSContext* ctx, bool publishEncoder = true, bool publishDecoder = true) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  JSValue global = JS_GetGlobalObject(ctx);

  // TextEncoder
  JSValue encProto = JS_NewObject(ctx);
  defineGetter(ctx, encProto, "encoding", JS_NewCFunction(ctx, encoderEncoding, "get encoding", 0));
  JS_SetPropertyStr(ctx, encProto, "encode", JS_NewCFunction(ctx, encoderEncode, "encode", 1));
  JS_SetPropertyStr(ctx, encProto, "encodeInto",
                    JS_NewCFunction(ctx, encoderEncodeInto, "encodeInto", 2));
  JSValue encCtor =
      JS_NewCFunction2(ctx, encoderCtor, "TextEncoder", 0, JS_CFUNC_constructor, 0);
  JS_SetConstructor(ctx, encCtor, encProto);
  if (publishEncoder) {
    JS_DefinePropertyValueStr(ctx, global, "TextEncoder", encCtor, kQuickJsWritableConfigurable);
  } else {
    JS_FreeValue(ctx, encCtor);
  }
  JS_FreeValue(ctx, encProto);

  // TextDecoder
  JSClassID decoderClassId = 0;
  JS_NewClassID(rt, &decoderClassId);
  static const JSClassDef kDecoderClassDef = {
      "TextDecoder",
      decoderFinalizer,
      nullptr,
      nullptr,
      nullptr,
  };
  JS_NewClass(rt, decoderClassId, &kDecoderClassDef);
  const int magic = static_cast<int>(decoderClassId);

  JSValue decProto = JS_NewObject(ctx);
  defineGetter(ctx, decProto, "encoding",
               JS_NewCFunctionMagic(ctx, decoderEncoding, "get encoding", 0,
                                    JS_CFUNC_generic_magic, magic));
  defineGetter(ctx, decProto, "fatal",
               JS_NewCFunctionMagic(ctx, decoderFatal, "get fatal", 0,
                                    JS_CFUNC_generic_magic, magic));
  defineGetter(ctx, decProto, "ignoreBOM",
               JS_NewCFunctionMagic(ctx, decoderIgnoreBom, "get ignoreBOM", 0,
                                    JS_CFUNC_generic_magic, magic));
  JS_SetPropertyStr(ctx, decProto, "decode",
                    JS_NewCFunctionMagic(ctx, decoderDecode, "decode", 1,
                                         JS_CFUNC_generic_magic, magic));
  JS_SetClassProto(ctx, decoderClassId, JS_DupValue(ctx, decProto));

  JSValue decCtor = JS_NewCFunctionMagic(ctx, decoderCtor, "TextDecoder", 1,
                                         JS_CFUNC_constructor_magic, magic);
  JS_SetConstructor(ctx, decCtor, decProto);
  // Expose native label-support probe via global symbol so guest wrappers can
  // dispatch unsupported legacy encodings without catching unrelated guest
  // RangeErrors raised by constructor option getters.
  {
    const QuickJsValueOwner symCtor(ctx, JS_GetPropertyStr(ctx, global, "Symbol"));
    const QuickJsValueOwner symFor(ctx, JS_GetPropertyStr(ctx, symCtor.get(), "for"));
    if (JS_IsFunction(ctx, symFor.get())) {
      const QuickJsValueOwner key(ctx, JS_NewString(ctx, "nodetool.textDecoderSupportsLabel"));
      JSValue keyArg = key.get();
      const QuickJsValueOwner sym(ctx, JS_Call(ctx, symFor.get(), symCtor.get(), 1, &keyArg));
      if (!JS_IsException(sym.get()) && JS_IsSymbol(sym.get())) {
        JSAtom symAtom = JS_ValueToAtom(ctx, sym.get());
        if (symAtom != JS_ATOM_NULL) {
          JS_DefinePropertyValue(ctx, decCtor, symAtom,
                                 JS_NewCFunction(ctx, decoderSupportsLabel, "supportsLabel", 1),
                                 kQuickJsConfigurable);
          JS_FreeAtom(ctx, symAtom);
        }
      }
    }
  }
  if (publishDecoder) {
    JS_DefinePropertyValueStr(ctx, global, "TextDecoder", decCtor, kQuickJsWritableConfigurable);
  } else {
    JS_FreeValue(ctx, decCtor);
  }

  JS_FreeValue(ctx, decProto);
  JS_FreeValue(ctx, global);
}

}  // namespace gr::host::text_encoding
