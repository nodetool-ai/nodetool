#include "web_text_encoding.h"
#include "qjs_util.h"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::host::web {
namespace {

JSClassID g_encoderClassId = 0;
JSClassID g_decoderClassId = 0;

struct TextDecoderState {
  bool fatal = false;
  bool ignoreBom = false;
  bool bomSeen = false;
  std::vector<uint8_t> pending;
};

std::string toLowerTrim(std::string_view sv) {
  size_t s = 0;
  while (s < sv.size() && std::isspace(static_cast<unsigned char>(sv[s]))) ++s;
  size_t e = sv.size();
  while (e > s && std::isspace(static_cast<unsigned char>(sv[e - 1]))) --e;
  std::string out(e - s, '\0');
  for (size_t i = 0; i < out.size(); ++i) {
    out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(sv[s + i])));
  }
  return out;
}

void appendUtf8CodePoint(std::string& out, uint32_t cp) {
  if (cp <= 0x7F) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FF) {
    out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0xFFFF) {
    out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else {
    out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
}

// --- TextEncoder ---

JSValue encoderCtor(JSContext* ctx, JSValueConst newTarget, int, JSValueConst*) {
  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_encoderClassId);
  return obj;
}

JSValue encoderEncoding(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  return JS_NewString(ctx, "utf-8");
}

JSValue encoderEncode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1 || JS_IsUndefined(argv[0])) {
    return JS_NewUint8ArrayCopy(ctx, nullptr, 0);
  }
  size_t len = 0;
  const char* utf8 = JS_ToCStringLen(ctx, &len, argv[0]);
  if (!utf8) return JS_EXCEPTION;
  JSValue arr = JS_NewUint8ArrayCopy(ctx, reinterpret_cast<const uint8_t*>(utf8), len);
  JS_FreeCString(ctx, utf8);
  return arr;
}

JSValue encoderEncodeInto(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) return JS_ThrowTypeError(ctx, "TextEncoder.encodeInto requires 2 arguments");
  size_t srcLen = 0;
  const char* utf8 = JS_ToCStringLen(ctx, &srcLen, argv[0]);
  if (!utf8) return JS_EXCEPTION;

  size_t dstLen = 0;
  uint8_t* dst = JS_GetUint8Array(ctx, &dstLen, argv[1]);
  if (!dst) {
    JS_FreeCString(ctx, utf8);
    return JS_ThrowTypeError(ctx, "destination must be a Uint8Array");
  }

  size_t written = std::min(srcLen, dstLen);
  // Avoid splitting a multi-byte UTF-8 sequence at the end of destination.
  while (written > 0 && written < srcLen && (static_cast<uint8_t>(utf8[written]) & 0xC0) == 0x80) {
    --written;
  }
  if (written > 0) std::memcpy(dst, utf8, written);
  JS_FreeCString(ctx, utf8);

  ScopedValue res(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, res.get(), "read", JS_NewUint32(ctx, static_cast<uint32_t>(written)));
  JS_SetPropertyStr(ctx, res.get(), "written", JS_NewUint32(ctx, static_cast<uint32_t>(written)));
  return res.release();
}

// --- TextDecoder ---

void decoderFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<TextDecoderState*>(JS_GetOpaque(val, g_decoderClassId));
  std::unique_ptr<TextDecoderState> owned(raw);
}

JSValue decoderCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  std::string label = "utf-8";
  if (argc >= 1 && !JS_IsUndefined(argv[0])) {
    label = toLowerTrim(jsToString(ctx, argv[0]));
  }
  if (label != "utf-8" && label != "utf8" && label != "unicode-1-1-utf-8") {
    return JS_ThrowRangeError(ctx, "Unsupported TextDecoder encoding: %s", label.c_str());
  }

  auto state = std::make_unique<TextDecoderState>();
  if (argc >= 2 && JS_IsObject(argv[1])) {
    ScopedValue f(ctx, JS_GetPropertyStr(ctx, argv[1], "fatal"));
    state->fatal = JS_ToBool(ctx, f.get()) > 0;
    ScopedValue ib(ctx, JS_GetPropertyStr(ctx, argv[1], "ignoreBOM"));
    state->ignoreBom = JS_ToBool(ctx, ib.get()) > 0;
  }

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_decoderClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, state.release());
  return obj;
}

TextDecoderState* getDecoder(JSContext* ctx, JSValueConst self) {
  return static_cast<TextDecoderState*>(JS_GetOpaque2(ctx, self, g_decoderClassId));
}

JSValue decoderEncoding(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  if (!getDecoder(ctx, self)) return JS_EXCEPTION;
  return JS_NewString(ctx, "utf-8");
}

JSValue decoderFatal(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getDecoder(ctx, self);
  if (!st) return JS_EXCEPTION;
  return JS_NewBool(ctx, st->fatal);
}

JSValue decoderIgnoreBom(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getDecoder(ctx, self);
  if (!st) return JS_EXCEPTION;
  return JS_NewBool(ctx, st->ignoreBom);
}

JSValue decoderDecode(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getDecoder(ctx, self);
  if (!st) return JS_EXCEPTION;

  bool stream = false;
  if (argc >= 2 && JS_IsObject(argv[1])) {
    ScopedValue sv(ctx, JS_GetPropertyStr(ctx, argv[1], "stream"));
    stream = JS_ToBool(ctx, sv.get()) > 0;
  }

  std::vector<uint8_t> input;
  if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
    if (!extractBytes(ctx, argv[0], input)) {
      return JS_ThrowTypeError(ctx, "TextDecoder.decode expects an ArrayBuffer or view");
    }
  }

  std::vector<uint8_t> combined;
  if (!st->pending.empty()) {
    combined.reserve(st->pending.size() + input.size());
    combined.insert(combined.end(), st->pending.begin(), st->pending.end());
    combined.insert(combined.end(), input.begin(), input.end());
    st->pending.clear();
  } else {
    combined = std::move(input);
  }

  std::string out;
  out.reserve(combined.size());
  size_t i = 0;
  const size_t len = combined.size();

  auto failOrReplace = [&]() -> bool {
    if (st->fatal) return false;
    appendUtf8CodePoint(out, 0xFFFD);
    return true;
  };

  while (i < len) {
    uint8_t b0 = combined[i];
    if (b0 <= 0x7F) {
      out.push_back(static_cast<char>(b0));
      ++i;
    } else if (b0 >= 0xC2 && b0 <= 0xDF) {
      if (i + 1 >= len) {
        if (stream) {
          st->pending.assign(combined.begin() + static_cast<ptrdiff_t>(i), combined.end());
          break;
        }
        if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
        ++i;
        continue;
      }
      uint8_t b1 = combined[i + 1];
      if ((b1 & 0xC0) != 0x80) {
        if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
        ++i;
        continue;
      }
      uint32_t cp = ((b0 & 0x1Fu) << 6) | (b1 & 0x3Fu);
      appendUtf8CodePoint(out, cp);
      i += 2;
    } else if (b0 >= 0xE0 && b0 <= 0xEF) {
      if (i + 2 >= len) {
        if (stream) {
          st->pending.assign(combined.begin() + static_cast<ptrdiff_t>(i), combined.end());
          break;
        }
        if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
        ++i;
        continue;
      }
      uint8_t b1 = combined[i + 1];
      uint8_t b2 = combined[i + 2];
      uint8_t minB1 = (b0 == 0xE0) ? 0xA0 : 0x80;
      uint8_t maxB1 = (b0 == 0xED) ? 0x9F : 0xBF;
      if (b1 < minB1 || b1 > maxB1 || (b2 & 0xC0) != 0x80) {
        if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
        ++i;
        continue;
      }
      uint32_t cp = ((b0 & 0x0Fu) << 12) | ((b1 & 0x3Fu) << 6) | (b2 & 0x3Fu);
      appendUtf8CodePoint(out, cp);
      i += 3;
    } else if (b0 >= 0xF0 && b0 <= 0xF4) {
      if (i + 3 >= len) {
        if (stream) {
          st->pending.assign(combined.begin() + static_cast<ptrdiff_t>(i), combined.end());
          break;
        }
        if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
        ++i;
        continue;
      }
      uint8_t b1 = combined[i + 1];
      uint8_t b2 = combined[i + 2];
      uint8_t b3 = combined[i + 3];
      uint8_t minB1 = (b0 == 0xF0) ? 0x90 : 0x80;
      uint8_t maxB1 = (b0 == 0xF4) ? 0x8F : 0xBF;
      if (b1 < minB1 || b1 > maxB1 || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80) {
        if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
        ++i;
        continue;
      }
      uint32_t cp = ((b0 & 0x07u) << 18) | ((b1 & 0x3Fu) << 12) |
                    ((b2 & 0x3Fu) << 6) | (b3 & 0x3Fu);
      appendUtf8CodePoint(out, cp);
      i += 4;
    } else {
      if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
      ++i;
    }
  }

  if (!stream && !st->pending.empty()) {
    st->pending.clear();
    if (!failOrReplace()) return JS_ThrowTypeError(ctx, "Invalid UTF-8 sequence");
  }

  // Strip leading UTF-8 BOM (EF BB BF) unless ignoreBOM is true.
  std::string_view sv(out);
  if (!st->ignoreBom && !st->bomSeen && !sv.empty()) {
    st->bomSeen = true;
    if (sv.size() >= 3 && static_cast<uint8_t>(sv[0]) == 0xEF &&
        static_cast<uint8_t>(sv[1]) == 0xBB && static_cast<uint8_t>(sv[2]) == 0xBF) {
      sv.remove_prefix(3);
    }
  }
  if (!stream) st->bomSeen = false;

  return JS_NewStringLen(ctx, sv.data(), sv.size());
}

}  // namespace

void installTextEncoding(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_encoderClassId == 0) JS_NewClassID(rt, &g_encoderClassId);
  if (g_decoderClassId == 0) JS_NewClassID(rt, &g_decoderClassId);

  JSClassDef encDef{};
  encDef.class_name = "TextEncoder";
  JS_NewClass(rt, g_encoderClassId, &encDef);

  JSClassDef decDef{};
  decDef.class_name = "TextDecoder";
  decDef.finalizer = decoderFinalizer;
  JS_NewClass(rt, g_decoderClassId, &decDef);

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));

  // TextEncoder
  ScopedValue encProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, encProto.get(), "encoding", encoderEncoding);
  JS_SetPropertyStr(ctx, encProto.get(), "encode",
                    JS_NewCFunction(ctx, encoderEncode, "encode", 1));
  JS_SetPropertyStr(ctx, encProto.get(), "encodeInto",
                    JS_NewCFunction(ctx, encoderEncodeInto, "encodeInto", 2));
  JS_SetClassProto(ctx, g_encoderClassId, encProto.dup());

  ScopedValue encCtor(ctx, JS_NewCFunction2(ctx, encoderCtor, "TextEncoder", 0,
                                            JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, encCtor.get(), encProto.get());
  JS_SetPropertyStr(ctx, global.get(), "TextEncoder", encCtor.release());

  // TextDecoder
  ScopedValue decProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, decProto.get(), "encoding", decoderEncoding);
  defineGetter(ctx, decProto.get(), "fatal", decoderFatal);
  defineGetter(ctx, decProto.get(), "ignoreBOM", decoderIgnoreBom);
  JS_SetPropertyStr(ctx, decProto.get(), "decode",
                    JS_NewCFunction(ctx, decoderDecode, "decode", 2));
  JS_SetClassProto(ctx, g_decoderClassId, decProto.dup());

  ScopedValue decCtor(ctx, JS_NewCFunction2(ctx, decoderCtor, "TextDecoder", 2,
                                            JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, decCtor.get(), decProto.get());
  JS_SetPropertyStr(ctx, global.get(), "TextDecoder", decCtor.release());
}

}  // namespace nodetool::host::web
