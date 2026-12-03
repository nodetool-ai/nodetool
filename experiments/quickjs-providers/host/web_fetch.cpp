#include "web_fetch.h"
#include "qjs_util.h"
#include "web_abort.h"
#include "web_streams.h"
#include "web_url.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <deque>
#include <memory>
#include <optional>
#include <random>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace exp_qjs {
namespace {

JSClassID g_headersClassId = 0;
JSClassID g_requestClassId = 0;
JSClassID g_responseClassId = 0;
JSClassID g_blobClassId = 0;
JSClassID g_fileClassId = 0;
JSClassID g_formDataClassId = 0;

std::string toLowerAscii(std::string_view sv) {
  std::string out(sv.size(), '\0');
  for (size_t i = 0; i < sv.size(); ++i) {
    out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(sv[i])));
  }
  return out;
}

bool jsToStringChecked(JSContext* ctx, JSValueConst val, std::string& out) {
  size_t len = 0;
  const char* raw = JS_ToCStringLen(ctx, &len, val);
  if (!raw) return false;
  out.assign(raw, len);
  JS_FreeCString(ctx, raw);
  return true;
}

// Per WHATWG File API: lowercase ASCII, empty if any byte is outside 0x20..0x7E.
std::string normalizeBlobType(std::string_view raw) {
  std::string out;
  out.reserve(raw.size());
  for (unsigned char ch : raw) {
    if (ch < 0x20 || ch > 0x7E) return {};
    out.push_back(static_cast<char>(std::tolower(ch)));
  }
  return out;
}

int64_t currentEpochMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

// --- Blob & File ---

struct BlobState {
  std::vector<uint8_t> bytes;
  std::string type;
};

struct FileState : BlobState {
  std::string name;
  int64_t lastModified = 0;
};

BlobState* tryGetBlob(JSValueConst val) {
  if (g_blobClassId != 0) {
    if (auto* b = static_cast<BlobState*>(JS_GetOpaque(val, g_blobClassId))) return b;
  }
  if (g_fileClassId != 0) {
    if (auto* f = static_cast<FileState*>(JS_GetOpaque(val, g_fileClassId))) return f;
  }
  return nullptr;
}

FileState* tryGetFile(JSValueConst val) {
  if (g_fileClassId == 0) return nullptr;
  return static_cast<FileState*>(JS_GetOpaque(val, g_fileClassId));
}

BlobState* getBlob(JSContext* ctx, JSValueConst self) {
  if (auto* b = tryGetBlob(self)) return b;
  JS_ThrowTypeError(ctx, "Illegal invocation: not a Blob");
  return nullptr;
}

FileState* getFile(JSContext* ctx, JSValueConst self) {
  if (auto* f = tryGetFile(self)) return f;
  JS_ThrowTypeError(ctx, "Illegal invocation: not a File");
  return nullptr;
}

void blobFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<BlobState*>(JS_GetOpaque(val, g_blobClassId));
  std::unique_ptr<BlobState> owned(raw);
}

void fileFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<FileState*>(JS_GetOpaque(val, g_fileClassId));
  std::unique_ptr<FileState> owned(raw);
}

JSValue createBlobObject(JSContext* ctx, std::unique_ptr<BlobState> st) {
  if (g_blobClassId == 0) return JS_ThrowInternalError(ctx, "Blob class is not registered");
  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_blobClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_blobClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

bool appendBlobPart(JSContext* ctx, JSValueConst part, std::vector<uint8_t>& out,
                    bool nativeEndings) {
  if (auto* b = tryGetBlob(part)) {
    out.insert(out.end(), b->bytes.begin(), b->bytes.end());
    return true;
  }
  std::vector<uint8_t> tmp;
  if (extractBytes(ctx, part, tmp)) {
    out.insert(out.end(), tmp.begin(), tmp.end());
    return true;
  }
  std::string s;
  if (!jsToStringChecked(ctx, part, s)) return false;
  if (!nativeEndings) {
    out.insert(out.end(), reinterpret_cast<const uint8_t*>(s.data()),
               reinterpret_cast<const uint8_t*>(s.data()) + s.size());
  } else {
    out.reserve(out.size() + s.size());
    for (size_t i = 0; i < s.size(); ++i) {
      if (s[i] == '\r') {
        if (i + 1 < s.size() && s[i + 1] == '\n') ++i;
#if defined(_WIN32)
        out.push_back(static_cast<uint8_t>('\r'));
#endif
        out.push_back(static_cast<uint8_t>('\n'));
      } else if (s[i] == '\n') {
#if defined(_WIN32)
        out.push_back(static_cast<uint8_t>('\r'));
#endif
        out.push_back(static_cast<uint8_t>('\n'));
      } else {
        out.push_back(static_cast<uint8_t>(s[i]));
      }
    }
  }
  return true;
}

bool collectBlobParts(JSContext* ctx, JSValueConst partsVal, std::vector<uint8_t>& out,
                      bool nativeEndings) {
  if (!JS_IsObject(partsVal)) {
    JS_ThrowTypeError(ctx, "Blob parts must be an iterable");
    return false;
  }
  JSAtom iterAtom = symbolAtom(ctx, "iterator");
  ScopedValue iterMethod(ctx, JS_GetProperty(ctx, partsVal, iterAtom));
  JS_FreeAtom(ctx, iterAtom);
  if (JS_IsException(iterMethod.get())) return false;
  if (!JS_IsFunction(ctx, iterMethod.get())) {
    JS_ThrowTypeError(ctx, "Blob parts must be an iterable");
    return false;
  }
  ScopedValue iter(ctx, JS_Call(ctx, iterMethod.get(), partsVal, 0, nullptr));
  if (JS_IsException(iter.get())) return false;
  if (!JS_IsObject(iter.get())) {
    JS_ThrowTypeError(ctx, "Iterator result is not an object");
    return false;
  }
  ScopedValue nextMethod(ctx, JS_GetPropertyStr(ctx, iter.get(), "next"));
  if (JS_IsException(nextMethod.get())) return false;
  if (!JS_IsFunction(ctx, nextMethod.get())) {
    JS_ThrowTypeError(ctx, "Iterator next is not a function");
    return false;
  }

  for (;;) {
    ScopedValue step(ctx, JS_Call(ctx, nextMethod.get(), iter.get(), 0, nullptr));
    if (JS_IsException(step.get())) return false;
    if (!JS_IsObject(step.get())) {
      JS_ThrowTypeError(ctx, "Iterator result is not an object");
      return false;
    }
    ScopedValue doneVal(ctx, JS_GetPropertyStr(ctx, step.get(), "done"));
    if (JS_IsException(doneVal.get())) return false;
    const int done = JS_ToBool(ctx, doneVal.get());
    if (done < 0) return false;
    if (done > 0) break;

    ScopedValue item(ctx, JS_GetPropertyStr(ctx, step.get(), "value"));
    if (JS_IsException(item.get())) return false;
    if (!appendBlobPart(ctx, item.get(), out, nativeEndings)) return false;
  }
  return true;
}

bool parseBlobOptions(JSContext* ctx, JSValueConst optsVal, std::string& typeOut,
                      bool& nativeEndingsOut) {
  if (JS_IsUndefined(optsVal) || JS_IsNull(optsVal)) return true;
  if (!JS_IsObject(optsVal)) {
    JS_ThrowTypeError(ctx, "Blob options must be an object");
    return false;
  }
  ScopedValue typeVal(ctx, JS_GetPropertyStr(ctx, optsVal, "type"));
  if (JS_IsException(typeVal.get())) return false;
  if (!JS_IsUndefined(typeVal.get())) {
    std::string raw;
    if (!jsToStringChecked(ctx, typeVal.get(), raw)) return false;
    typeOut = normalizeBlobType(raw);
  }
  ScopedValue endingsVal(ctx, JS_GetPropertyStr(ctx, optsVal, "endings"));
  if (JS_IsException(endingsVal.get())) return false;
  if (!JS_IsUndefined(endingsVal.get())) {
    std::string endings;
    if (!jsToStringChecked(ctx, endingsVal.get(), endings)) return false;
    if (endings == "native") {
      nativeEndingsOut = true;
    } else if (endings == "transparent") {
      nativeEndingsOut = false;
    } else {
      JS_ThrowTypeError(ctx, "Invalid Blob endings value: %s", endings.c_str());
      return false;
    }
  }
  return true;
}

JSValue blobCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  auto st = std::make_unique<BlobState>();
  bool nativeEndings = false;
  if (argc >= 2) {
    if (!parseBlobOptions(ctx, argv[1], st->type, nativeEndings)) return JS_EXCEPTION;
  }
  if (argc >= 1 && !JS_IsUndefined(argv[0])) {
    if (!collectBlobParts(ctx, argv[0], st->bytes, nativeEndings)) return JS_EXCEPTION;
  }
  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  if (!JS_IsObject(proto.get())) {
    proto = ScopedValue(ctx, JS_GetClassProto(ctx, g_blobClassId));
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_blobClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

JSValue blobGetSize(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getBlob(ctx, self);
  return st ? JS_NewInt64(ctx, static_cast<int64_t>(st->bytes.size())) : JS_EXCEPTION;
}

JSValue blobGetType(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getBlob(ctx, self);
  return st ? JS_NewStringLen(ctx, st->type.data(), st->type.size()) : JS_EXCEPTION;
}

JSValue blobArrayBuffer(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getBlob(ctx, self);
  if (!st) return JS_EXCEPTION;
  JSValue ab = JS_NewArrayBufferCopy(
      ctx, st->bytes.empty() ? nullptr : st->bytes.data(), st->bytes.size());
  if (JS_IsException(ab)) return JS_EXCEPTION;
  return resolvedPromise(ctx, ab);
}

JSValue blobBytes(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getBlob(ctx, self);
  if (!st) return JS_EXCEPTION;
  JSValue u8 = JS_NewUint8ArrayCopy(
      ctx, st->bytes.empty() ? nullptr : st->bytes.data(), st->bytes.size());
  if (JS_IsException(u8)) return JS_EXCEPTION;
  return resolvedPromise(ctx, u8);
}

JSValue blobText(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getBlob(ctx, self);
  if (!st) return JS_EXCEPTION;
  const uint8_t* ptr = st->bytes.data();
  size_t len = st->bytes.size();
  // Strip UTF-8 BOM per WHATWG UTF-8 decode.
  if (len >= 3 && ptr[0] == 0xEF && ptr[1] == 0xBB && ptr[2] == 0xBF) {
    ptr += 3;
    len -= 3;
  }
  JSValue str = len == 0 ? JS_NewStringLen(ctx, "", 0)
                         : JS_NewStringLen(ctx, reinterpret_cast<const char*>(ptr), len);
  if (JS_IsException(str)) return JS_EXCEPTION;
  return resolvedPromise(ctx, str);
}

JSValue blobStream(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getBlob(ctx, self);
  if (!st) return JS_EXCEPTION;
  return createBytesReadableStream(
      ctx, st->bytes.empty() ? nullptr : st->bytes.data(), st->bytes.size());
}

size_t clampSliceIndex(double d, size_t size) {
  if (std::isnan(d)) return 0;
  const double trunc = std::trunc(d);
  const double sz = static_cast<double>(size);
  if (trunc < 0.0) {
    const double adjusted = sz + trunc;
    return adjusted <= 0.0 ? 0 : static_cast<size_t>(adjusted);
  }
  return trunc >= sz ? size : static_cast<size_t>(trunc);
}

JSValue blobSlice(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getBlob(ctx, self);
  if (!st) return JS_EXCEPTION;
  const size_t size = st->bytes.size();

  size_t relativeStart = 0;
  if (argc >= 1 && !JS_IsUndefined(argv[0])) {
    double startVal = 0.0;
    if (JS_ToFloat64(ctx, &startVal, argv[0]) < 0) return JS_EXCEPTION;
    relativeStart = clampSliceIndex(startVal, size);
  }

  size_t relativeEnd = size;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    double endVal = 0.0;
    if (JS_ToFloat64(ctx, &endVal, argv[1]) < 0) return JS_EXCEPTION;
    relativeEnd = clampSliceIndex(endVal, size);
  }

  std::string contentType;
  if (argc >= 3 && !JS_IsUndefined(argv[2])) {
    std::string raw;
    if (!jsToStringChecked(ctx, argv[2], raw)) return JS_EXCEPTION;
    contentType = normalizeBlobType(raw);
  }

  auto sliced = std::make_unique<BlobState>();
  sliced->type = std::move(contentType);
  if (relativeEnd > relativeStart) {
    sliced->bytes.assign(st->bytes.begin() + static_cast<std::ptrdiff_t>(relativeStart),
                         st->bytes.begin() + static_cast<std::ptrdiff_t>(relativeEnd));
  }
  return createBlobObject(ctx, std::move(sliced));
}

JSValue fileCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "File constructor requires at least 2 arguments");
  }
  auto st = std::make_unique<FileState>();
  bool nativeEndings = false;
  bool hasLastModified = false;

  if (argc >= 3) {
    if (!parseBlobOptions(ctx, argv[2], st->type, nativeEndings)) return JS_EXCEPTION;
    if (JS_IsObject(argv[2])) {
      ScopedValue lmVal(ctx, JS_GetPropertyStr(ctx, argv[2], "lastModified"));
      if (JS_IsException(lmVal.get())) return JS_EXCEPTION;
      if (!JS_IsUndefined(lmVal.get())) {
        double lm = 0.0;
        if (JS_ToFloat64(ctx, &lm, lmVal.get()) < 0) return JS_EXCEPTION;
        st->lastModified = std::isfinite(lm) ? static_cast<int64_t>(std::trunc(lm)) : 0;
        hasLastModified = true;
      }
    }
  }
  if (!hasLastModified) {
    st->lastModified = currentEpochMs();
  }

  if (!jsToStringChecked(ctx, argv[1], st->name)) return JS_EXCEPTION;
  if (!collectBlobParts(ctx, argv[0], st->bytes, nativeEndings)) return JS_EXCEPTION;

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  if (!JS_IsObject(proto.get())) {
    proto = ScopedValue(ctx, JS_GetClassProto(ctx, g_fileClassId));
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_fileClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

JSValue fileGetName(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getFile(ctx, self);
  return st ? JS_NewStringLen(ctx, st->name.data(), st->name.size()) : JS_EXCEPTION;
}

JSValue fileGetLastModified(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getFile(ctx, self);
  return st ? JS_NewInt64(ctx, st->lastModified) : JS_EXCEPTION;
}

// --- Headers ---

struct HeadersState {
  std::vector<HeaderPair> entries;

  void append(std::string_view name, std::string_view value) {
    std::string key = toLowerAscii(name);
    for (auto& [k, v] : entries) {
      if (k == key) {
        v += ", ";
        v.append(value);
        return;
      }
    }
    entries.emplace_back(std::move(key), std::string(value));
  }

  void set(std::string_view name, std::string_view value) {
    std::string key = toLowerAscii(name);
    for (auto& [k, v] : entries) {
      if (k == key) {
        v.assign(value);
        return;
      }
    }
    entries.emplace_back(std::move(key), std::string(value));
  }

  void remove(std::string_view name) {
    std::string key = toLowerAscii(name);
    std::erase_if(entries, [&](const HeaderPair& p) { return p.first == key; });
  }

  std::optional<std::string_view> get(std::string_view name) const {
    std::string key = toLowerAscii(name);
    for (const auto& [k, v] : entries) {
      if (k == key) return v;
    }
    return std::nullopt;
  }

  bool has(std::string_view name) const { return get(name).has_value(); }
};

void populateHeadersFromJs(JSContext* ctx, HeadersState& st, JSValueConst init) {
  if (JS_IsUndefined(init) || JS_IsNull(init)) return;
  if (auto* other = static_cast<HeadersState*>(JS_GetOpaque(init, g_headersClassId))) {
    for (const auto& [k, v] : other->entries) st.append(k, v);
    return;
  }
  if (JS_IsArray(init)) {
    ScopedValue lenVal(ctx, JS_GetPropertyStr(ctx, init, "length"));
    uint32_t len = 0;
    JS_ToUint32(ctx, &len, lenVal.get());
    for (uint32_t i = 0; i < len; ++i) {
      ScopedValue pair(ctx, JS_GetPropertyUint32(ctx, init, i));
      ScopedValue k(ctx, JS_GetPropertyUint32(ctx, pair.get(), 0));
      ScopedValue v(ctx, JS_GetPropertyUint32(ctx, pair.get(), 1));
      st.append(jsToString(ctx, k.get()), jsToString(ctx, v.get()));
    }
    return;
  }
  if (JS_IsObject(init)) {
    JSPropertyEnum* props = nullptr;
    uint32_t count = 0;
    if (JS_GetOwnPropertyNames(ctx, &props, &count, init,
                               JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
      for (uint32_t i = 0; i < count; ++i) {
        ScopedValue keyVal(ctx, JS_AtomToString(ctx, props[i].atom));
        ScopedValue propVal(ctx, JS_GetProperty(ctx, init, props[i].atom));
        if (!JS_IsUndefined(propVal.get())) {
          st.append(jsToString(ctx, keyVal.get()), jsToString(ctx, propVal.get()));
        }
        JS_FreeAtom(ctx, props[i].atom);
      }
      js_free(ctx, props);
    }
  }
}

JSValue createHeadersObject(JSContext* ctx, std::unique_ptr<HeadersState> st) {
  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_headersClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_headersClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

void headersFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<HeadersState*>(JS_GetOpaque(val, g_headersClassId));
  std::unique_ptr<HeadersState> owned(raw);
}

HeadersState* getHeaders(JSContext* ctx, JSValueConst self) {
  return static_cast<HeadersState*>(JS_GetOpaque2(ctx, self, g_headersClassId));
}

JSValue headersCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  auto st = std::make_unique<HeadersState>();
  if (argc >= 1) populateHeadersFromJs(ctx, *st, argv[0]);
  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_headersClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

JSValue headersAppend(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getHeaders(ctx, self);
  if (!st || argc < 2) return JS_ThrowTypeError(ctx, "Headers.append requires 2 args");
  st->append(jsToString(ctx, argv[0]), jsToString(ctx, argv[1]));
  return JS_UNDEFINED;
}

JSValue headersDelete(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getHeaders(ctx, self);
  if (!st || argc < 1) return JS_UNDEFINED;
  st->remove(jsToString(ctx, argv[0]));
  return JS_UNDEFINED;
}

JSValue headersGet(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getHeaders(ctx, self);
  if (!st || argc < 1) return JS_NULL;
  auto v = st->get(jsToString(ctx, argv[0]));
  return v ? JS_NewStringLen(ctx, v->data(), v->size()) : JS_NULL;
}

JSValue headersHas(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getHeaders(ctx, self);
  if (!st || argc < 1) return JS_FALSE;
  return JS_NewBool(ctx, st->has(jsToString(ctx, argv[0])));
}

JSValue headersSet(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getHeaders(ctx, self);
  if (!st || argc < 2) return JS_ThrowTypeError(ctx, "Headers.set requires 2 args");
  st->set(jsToString(ctx, argv[0]), jsToString(ctx, argv[1]));
  return JS_UNDEFINED;
}

JSValue headersForEach(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getHeaders(ctx, self);
  if (!st || argc < 1 || !JS_IsFunction(ctx, argv[0])) {
    return JS_ThrowTypeError(ctx, "callback must be a function");
  }
  JSValueConst thisArg = argc >= 2 ? argv[1] : JS_UNDEFINED;
  auto snapshot = st->entries;
  for (const auto& [k, v] : snapshot) {
    ScopedValue vVal(ctx, JS_NewStringLen(ctx, v.data(), v.size()));
    ScopedValue kVal(ctx, JS_NewStringLen(ctx, k.data(), k.size()));
    JSValue args[3] = {vVal.get(), kVal.get(), self};
    ScopedValue r(ctx, JS_Call(ctx, argv[0], thisArg, 3, args));
    if (JS_IsException(r.get())) return JS_EXCEPTION;
  }
  return JS_UNDEFINED;
}

JSValue headersEntries(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getHeaders(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    ScopedValue pair(ctx, JS_NewArray(ctx));
    JS_SetPropertyUint32(ctx, pair.get(), 0,
                         JS_NewStringLen(ctx, st->entries[i].first.data(), st->entries[i].first.size()));
    JS_SetPropertyUint32(ctx, pair.get(), 1,
                         JS_NewStringLen(ctx, st->entries[i].second.data(), st->entries[i].second.size()));
    JS_SetPropertyUint32(ctx, arr.get(), i, pair.release());
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue headersKeys(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getHeaders(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    JS_SetPropertyUint32(ctx, arr.get(), i,
                         JS_NewStringLen(ctx, st->entries[i].first.data(), st->entries[i].first.size()));
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue headersValues(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getHeaders(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    JS_SetPropertyUint32(ctx, arr.get(), i,
                         JS_NewStringLen(ctx, st->entries[i].second.data(), st->entries[i].second.size()));
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue headersGetSetCookie(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getHeaders(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  if (auto v = st->get("set-cookie")) {
    JS_SetPropertyUint32(ctx, arr.get(), 0, JS_NewStringLen(ctx, v->data(), v->size()));
  }
  return arr.release();
}

// --- Request ---

struct RequestState {
  std::string url;
  std::string method = "GET";
  JSValue headersObj = JS_UNDEFINED;
  JSValue body = JS_NULL;
  JSValue signal = JS_NULL;
};

void requestFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<RequestState*>(JS_GetOpaque(val, g_requestClassId));
  std::unique_ptr<RequestState> owned(raw);
  if (owned) {
    JS_FreeValueRT(rt, owned->headersObj);
    JS_FreeValueRT(rt, owned->body);
    JS_FreeValueRT(rt, owned->signal);
  }
}

void requestGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* st = static_cast<RequestState*>(JS_GetOpaque(val, g_requestClassId))) {
    JS_MarkValue(rt, st->headersObj, markFunc);
    JS_MarkValue(rt, st->body, markFunc);
    JS_MarkValue(rt, st->signal, markFunc);
  }
}

std::string toUpperAscii(std::string_view sv) {
  std::string out(sv.size(), '\0');
  for (size_t i = 0; i < sv.size(); ++i) {
    out[i] = static_cast<char>(std::toupper(static_cast<unsigned char>(sv[i])));
  }
  return out;
}

std::unique_ptr<RequestState> buildRequestState(JSContext* ctx, JSValueConst input, JSValueConst init) {
  auto st = std::make_unique<RequestState>();
  auto hdrs = std::make_unique<HeadersState>();

  if (auto* prev = static_cast<RequestState*>(JS_GetOpaque(input, g_requestClassId))) {
    st->url = prev->url;
    st->method = prev->method;
    populateHeadersFromJs(ctx, *hdrs, prev->headersObj);
    st->body = JS_DupValue(ctx, prev->body);
    st->signal = JS_DupValue(ctx, prev->signal);
  } else {
    st->url = jsToString(ctx, input);
  }

  if (JS_IsObject(init)) {
    ScopedValue m(ctx, JS_GetPropertyStr(ctx, init, "method"));
    if (!JS_IsUndefined(m.get()) && !JS_IsNull(m.get())) {
      st->method = toUpperAscii(jsToString(ctx, m.get()));
    }
    ScopedValue h(ctx, JS_GetPropertyStr(ctx, init, "headers"));
    if (!JS_IsUndefined(h.get()) && !JS_IsNull(h.get())) {
      hdrs->entries.clear();
      populateHeadersFromJs(ctx, *hdrs, h.get());
    }
    ScopedValue b(ctx, JS_GetPropertyStr(ctx, init, "body"));
    if (!JS_IsUndefined(b.get())) {
      JS_FreeValue(ctx, st->body);
      st->body = b.release();
    }
    ScopedValue s(ctx, JS_GetPropertyStr(ctx, init, "signal"));
    if (!JS_IsUndefined(s.get()) && !JS_IsNull(s.get())) {
      JS_FreeValue(ctx, st->signal);
      st->signal = s.release();
    }
  }

  st->headersObj = createHeadersObject(ctx, std::move(hdrs));
  return st;
}

JSValue requestCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  if (argc < 1) return JS_ThrowTypeError(ctx, "Request requires at least 1 argument");
  auto st = buildRequestState(ctx, argv[0], argc >= 2 ? argv[1] : JS_UNDEFINED);
  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_requestClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

RequestState* getRequest(JSContext* ctx, JSValueConst self) {
  return static_cast<RequestState*>(JS_GetOpaque2(ctx, self, g_requestClassId));
}

JSValue requestGetUrl(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getRequest(ctx, self);
  return st ? JS_NewStringLen(ctx, st->url.data(), st->url.size()) : JS_EXCEPTION;
}
JSValue requestGetMethod(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getRequest(ctx, self);
  return st ? JS_NewStringLen(ctx, st->method.data(), st->method.size()) : JS_EXCEPTION;
}
JSValue requestGetHeaders(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getRequest(ctx, self);
  return st ? JS_DupValue(ctx, st->headersObj) : JS_EXCEPTION;
}
JSValue requestGetBody(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getRequest(ctx, self);
  return st ? JS_DupValue(ctx, st->body) : JS_EXCEPTION;
}
JSValue requestGetSignal(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getRequest(ctx, self);
  return st ? JS_DupValue(ctx, st->signal) : JS_EXCEPTION;
}
JSValue requestClone(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto st = buildRequestState(ctx, self, JS_UNDEFINED);
  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_requestClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_requestClassId);
  JS_SetOpaque(obj, st.release());
  return obj;
}

// --- Response ---

struct ResponseState {
  int status = 200;
  std::string statusText;
  std::string url;
  bool redirected = false;
  bool bodyUsed = false;
  JSValue headersObj = JS_UNDEFINED;
  JSValue bodyObj = JS_NULL;
};

void responseFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ResponseState*>(JS_GetOpaque(val, g_responseClassId));
  std::unique_ptr<ResponseState> owned(raw);
  if (owned) {
    JS_FreeValueRT(rt, owned->headersObj);
    JS_FreeValueRT(rt, owned->bodyObj);
  }
}

void responseGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* st = static_cast<ResponseState*>(JS_GetOpaque(val, g_responseClassId))) {
    JS_MarkValue(rt, st->headersObj, markFunc);
    JS_MarkValue(rt, st->bodyObj, markFunc);
  }
}

JSValue createResponseObject(JSContext* ctx, std::unique_ptr<ResponseState> st) {
  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_responseClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_responseClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

ResponseState* getResponse(JSContext* ctx, JSValueConst self) {
  return static_cast<ResponseState*>(JS_GetOpaque2(ctx, self, g_responseClassId));
}

JSValue responseCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  auto st = std::make_unique<ResponseState>();
  auto hdrs = std::make_unique<HeadersState>();

  if (argc >= 2 && JS_IsObject(argv[1])) {
    ScopedValue s(ctx, JS_GetPropertyStr(ctx, argv[1], "status"));
    if (!JS_IsUndefined(s.get())) {
      int32_t code = 200;
      JS_ToInt32(ctx, &code, s.get());
      st->status = code;
    }
    ScopedValue stxt(ctx, JS_GetPropertyStr(ctx, argv[1], "statusText"));
    if (!JS_IsUndefined(stxt.get()) && !JS_IsNull(stxt.get())) {
      st->statusText = jsToString(ctx, stxt.get());
    }
    ScopedValue u(ctx, JS_GetPropertyStr(ctx, argv[1], "url"));
    if (!JS_IsUndefined(u.get()) && !JS_IsNull(u.get())) {
      st->url = jsToString(ctx, u.get());
    }
    ScopedValue redir(ctx, JS_GetPropertyStr(ctx, argv[1], "redirected"));
    st->redirected = JS_ToBool(ctx, redir.get()) > 0;
    ScopedValue h(ctx, JS_GetPropertyStr(ctx, argv[1], "headers"));
    populateHeadersFromJs(ctx, *hdrs, h.get());
  }
  if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
    if (isReadableStream(ctx, argv[0])) {
      st->bodyObj = JS_DupValue(ctx, argv[0]);
    } else if (JS_IsString(argv[0])) {
      std::string s = jsToString(ctx, argv[0]);
      st->bodyObj = createBytesReadableStream(
          ctx, s.empty() ? nullptr : reinterpret_cast<const uint8_t*>(s.data()), s.size());
    } else if (auto* blob = tryGetBlob(argv[0])) {
      st->bodyObj = createBytesReadableStream(
          ctx, blob->bytes.empty() ? nullptr : blob->bytes.data(), blob->bytes.size());
      if (!blob->type.empty() && !hdrs->has("content-type")) {
        hdrs->set("content-type", blob->type);
      }
    } else {
      std::vector<uint8_t> bytes;
      if (extractBytes(ctx, argv[0], bytes)) {
        st->bodyObj = createBytesReadableStream(
            ctx, bytes.empty() ? nullptr : bytes.data(), bytes.size());
      } else {
        return JS_ThrowTypeError(ctx, "Unsupported Response body type");
      }
    }
  }

  st->headersObj = createHeadersObject(ctx, std::move(hdrs));

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) {
    JS_FreeValue(ctx, st->headersObj);
    JS_FreeValue(ctx, st->bodyObj);
    return JS_EXCEPTION;
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_responseClassId);
  if (JS_IsException(obj)) {
    JS_FreeValue(ctx, st->headersObj);
    JS_FreeValue(ctx, st->bodyObj);
    return JS_EXCEPTION;
  }
  JS_SetOpaque(obj, st.release());
  return obj;
}

JSValue responseGetStatus(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_NewInt32(ctx, st->status) : JS_EXCEPTION;
}
JSValue responseGetStatusText(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_NewStringLen(ctx, st->statusText.data(), st->statusText.size()) : JS_EXCEPTION;
}
JSValue responseGetOk(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_NewBool(ctx, st->status >= 200 && st->status < 300) : JS_EXCEPTION;
}
JSValue responseGetHeaders(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_DupValue(ctx, st->headersObj) : JS_EXCEPTION;
}
JSValue responseGetUrl(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_NewStringLen(ctx, st->url.data(), st->url.size()) : JS_EXCEPTION;
}
JSValue responseGetRedirected(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_NewBool(ctx, st->redirected) : JS_EXCEPTION;
}
JSValue responseGetType(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  if (!getResponse(ctx, self)) return JS_EXCEPTION;
  return JS_NewString(ctx, "basic");
}
JSValue responseGetBody(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_DupValue(ctx, st->bodyObj) : JS_EXCEPTION;
}
JSValue responseGetBodyUsed(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  return st ? JS_NewBool(ctx, st->bodyUsed) : JS_EXCEPTION;
}

JSValue responseBytes(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  if (!st) return JS_EXCEPTION;
  if (st->bodyUsed) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Body has already been consumed"));
  }
  st->bodyUsed = true;
  if (JS_IsNull(st->bodyObj) || JS_IsUndefined(st->bodyObj)) {
    return resolvedPromise(ctx, JS_NewUint8ArrayCopy(ctx, nullptr, 0));
  }
  return readAllReadableStreamBytes(ctx, st->bodyObj);
}

JSValue bytesToArrayBufferCb(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) return JS_NewArrayBufferCopy(ctx, nullptr, 0);
  std::vector<uint8_t> bytes;
  extractBytes(ctx, argv[0], bytes);
  return JS_NewArrayBufferCopy(ctx, bytes.data(), bytes.size());
}

JSValue bytesToTextCb(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) return JS_NewString(ctx, "");
  std::vector<uint8_t> bytes;
  extractBytes(ctx, argv[0], bytes);
  return JS_NewStringLen(ctx, reinterpret_cast<const char*>(bytes.data()), bytes.size());
}

JSValue bytesToJsonCb(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) return JS_ThrowSyntaxError(ctx, "Empty JSON body");
  std::vector<uint8_t> bytes;
  extractBytes(ctx, argv[0], bytes);
  // JS_ParseJSON requires a NUL-terminated buffer at buf[buf_len].
  std::string text(reinterpret_cast<const char*>(bytes.data()), bytes.size());
  return JS_ParseJSON(ctx, text.c_str(), text.size(), "<response.json>");
}

JSValue chainBytesPromise(JSContext* ctx, JSValue bytesPromise, JSCFunction* transformFn) {
  ScopedValue p(ctx, bytesPromise);
  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, p.get(), "then"));
  ScopedValue cb(ctx, JS_NewCFunction(ctx, transformFn, "transform", 1));
  JSValue arg = cb.get();
  return JS_Call(ctx, thenFn.get(), p.get(), 1, &arg);
}

JSValue responseArrayBuffer(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  return chainBytesPromise(ctx, responseBytes(ctx, self, 0, nullptr), bytesToArrayBufferCb);
}

JSValue responseText(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  return chainBytesPromise(ctx, responseBytes(ctx, self, 0, nullptr), bytesToTextCb);
}

JSValue responseJson(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  return chainBytesPromise(ctx, responseBytes(ctx, self, 0, nullptr), bytesToJsonCb);
}

JSValue bytesToBlobCb(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                      int, JSValueConst* data) {
  auto st = std::make_unique<BlobState>();
  if (argc >= 1) {
    extractBytes(ctx, argv[0], st->bytes);
  }
  if (data && !JS_IsUndefined(data[0])) {
    st->type = normalizeBlobType(jsToString(ctx, data[0]));
  }
  return createBlobObject(ctx, std::move(st));
}

JSValue responseBlob(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  if (!st) return JS_EXCEPTION;
  std::string contentType;
  if (auto* hdrs = static_cast<HeadersState*>(JS_GetOpaque(st->headersObj, g_headersClassId))) {
    if (auto ct = hdrs->get("content-type")) {
      contentType = normalizeBlobType(*ct);
    }
  }
  ScopedValue p(ctx, responseBytes(ctx, self, 0, nullptr));
  if (JS_IsException(p.get())) return JS_EXCEPTION;

  ScopedValue ctVal(ctx, JS_NewStringLen(ctx, contentType.data(), contentType.size()));
  JSValue dataVal = ctVal.get();
  ScopedValue cb(ctx, JS_NewCFunctionData(ctx, bytesToBlobCb, 1, 0, 1, &dataVal));
  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, p.get(), "then"));
  JSValue arg = cb.get();
  return JS_Call(ctx, thenFn.get(), p.get(), 1, &arg);
}

JSValue responseClone(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getResponse(ctx, self);
  if (!st) return JS_EXCEPTION;
  if (st->bodyUsed) return JS_ThrowTypeError(ctx, "Cannot clone a consumed Response");

  auto cloned = std::make_unique<ResponseState>();
  cloned->status = st->status;
  cloned->statusText = st->statusText;
  cloned->url = st->url;
  cloned->redirected = st->redirected;
  auto hdrs = std::make_unique<HeadersState>();
  populateHeadersFromJs(ctx, *hdrs, st->headersObj);
  cloned->headersObj = createHeadersObject(ctx, std::move(hdrs));

  if (!JS_IsNull(st->bodyObj) && !JS_IsUndefined(st->bodyObj)) {
    JSValue b1 = JS_UNDEFINED;
    JSValue b2 = JS_UNDEFINED;
    if (!teeReadableStream(ctx, st->bodyObj, b1, b2)) {
      JS_FreeValue(ctx, cloned->headersObj);
      return JS_EXCEPTION;
    }
    JS_FreeValue(ctx, st->bodyObj);
    st->bodyObj = b1;
    cloned->bodyObj = b2;
  }
  return createResponseObject(ctx, std::move(cloned));
}

// --- FormData ---

struct FormDataEntry {
  std::string name;
  JSValue value = JS_UNDEFINED;
  std::optional<std::string> filename;
};

struct FormDataState {
  std::vector<FormDataEntry> entries;
};

void formDataFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<FormDataState*>(JS_GetOpaque(val, g_formDataClassId));
  std::unique_ptr<FormDataState> owned(raw);
  if (owned) {
    for (auto& e : owned->entries) JS_FreeValueRT(rt, e.value);
  }
}

void formDataGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* st = static_cast<FormDataState*>(JS_GetOpaque(val, g_formDataClassId))) {
    for (const auto& e : st->entries) JS_MarkValue(rt, e.value, markFunc);
  }
}

FormDataState* tryGetFormData(JSValueConst val) {
  if (g_formDataClassId == 0) return nullptr;
  return static_cast<FormDataState*>(JS_GetOpaque(val, g_formDataClassId));
}

FormDataState* getFormData(JSContext* ctx, JSValueConst self) {
  return static_cast<FormDataState*>(JS_GetOpaque2(ctx, self, g_formDataClassId));
}

FormDataEntry makeFormDataEntry(JSContext* ctx, std::string name, int argc, JSValueConst* argv) {
  std::optional<std::string> filename;
  if (argc >= 3 && !JS_IsUndefined(argv[2])) {
    filename = jsToString(ctx, argv[2]);
  } else if (auto* file = tryGetFile(argv[1])) {
    filename = file->name;
  }
  return FormDataEntry{std::move(name), JS_DupValue(ctx, argv[1]), std::move(filename)};
}

JSValue formDataCtor(JSContext* ctx, JSValueConst newTarget, int, JSValueConst*) {
  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_formDataClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, std::make_unique<FormDataState>().release());
  return obj;
}

JSValue formDataAppend(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st || argc < 2) return JS_ThrowTypeError(ctx, "FormData.append requires 2 args");
  st->entries.push_back(makeFormDataEntry(ctx, jsToString(ctx, argv[0]), argc, argv));
  return JS_UNDEFINED;
}

JSValue formDataDelete(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st || argc < 1) return JS_UNDEFINED;
  std::string key = jsToString(ctx, argv[0]);
  std::vector<FormDataEntry> kept;
  for (auto& e : st->entries) {
    if (e.name == key) {
      JS_FreeValue(ctx, e.value);
    } else {
      kept.push_back(std::move(e));
    }
  }
  st->entries = std::move(kept);
  return JS_UNDEFINED;
}

JSValue formDataGet(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st || argc < 1) return JS_NULL;
  std::string key = jsToString(ctx, argv[0]);
  for (const auto& e : st->entries) {
    if (e.name == key) return JS_DupValue(ctx, e.value);
  }
  return JS_NULL;
}

JSValue formDataGetAll(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st) return JS_EXCEPTION;
  std::string key = argc >= 1 ? jsToString(ctx, argv[0]) : "";
  ScopedValue arr(ctx, JS_NewArray(ctx));
  uint32_t idx = 0;
  for (const auto& e : st->entries) {
    if (e.name == key) JS_SetPropertyUint32(ctx, arr.get(), idx++, JS_DupValue(ctx, e.value));
  }
  return arr.release();
}

JSValue formDataHas(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st || argc < 1) return JS_FALSE;
  std::string key = jsToString(ctx, argv[0]);
  for (const auto& e : st->entries) {
    if (e.name == key) return JS_TRUE;
  }
  return JS_FALSE;
}

JSValue formDataSet(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st || argc < 2) return JS_ThrowTypeError(ctx, "FormData.set requires 2 args");
  std::string key = jsToString(ctx, argv[0]);
  bool replaced = false;
  std::vector<FormDataEntry> next;
  for (auto& e : st->entries) {
    if (e.name == key) {
      JS_FreeValue(ctx, e.value);
      if (!replaced) {
        next.push_back(makeFormDataEntry(ctx, key, argc, argv));
        replaced = true;
      }
    } else {
      next.push_back(std::move(e));
    }
  }
  if (!replaced) next.push_back(makeFormDataEntry(ctx, std::move(key), argc, argv));
  st->entries = std::move(next);
  return JS_UNDEFINED;
}

JSValue formDataForEach(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getFormData(ctx, self);
  if (!st || argc < 1 || !JS_IsFunction(ctx, argv[0])) {
    return JS_ThrowTypeError(ctx, "callback must be a function");
  }
  JSValueConst thisArg = argc >= 2 ? argv[1] : JS_UNDEFINED;
  for (size_t i = 0; i < st->entries.size(); ++i) {
    ScopedValue k(ctx, JS_NewStringLen(ctx, st->entries[i].name.data(), st->entries[i].name.size()));
    JSValue args[3] = {st->entries[i].value, k.get(), self};
    ScopedValue r(ctx, JS_Call(ctx, argv[0], thisArg, 3, args));
    if (JS_IsException(r.get())) return JS_EXCEPTION;
  }
  return JS_UNDEFINED;
}

JSValue formDataEntries(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getFormData(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    ScopedValue pair(ctx, JS_NewArray(ctx));
    JS_SetPropertyUint32(ctx, pair.get(), 0,
                         JS_NewStringLen(ctx, st->entries[i].name.data(), st->entries[i].name.size()));
    JS_SetPropertyUint32(ctx, pair.get(), 1, JS_DupValue(ctx, st->entries[i].value));
    JS_SetPropertyUint32(ctx, arr.get(), i, pair.release());
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue formDataKeys(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getFormData(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    JS_SetPropertyUint32(ctx, arr.get(), i,
                         JS_NewStringLen(ctx, st->entries[i].name.data(), st->entries[i].name.size()));
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue formDataValues(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getFormData(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    JS_SetPropertyUint32(ctx, arr.get(), i, JS_DupValue(ctx, st->entries[i].value));
  }
  return arrayToIterator(ctx, arr.release());
}

void appendStrBytes(std::vector<uint8_t>& dst, std::string_view sv) {
  dst.insert(dst.end(), reinterpret_cast<const uint8_t*>(sv.data()),
             reinterpret_cast<const uint8_t*>(sv.data()) + sv.size());
}

std::string escapeMultipartParam(std::string_view sv) {
  std::string out;
  out.reserve(sv.size());
  for (char ch : sv) {
    if (ch == '\r') {
      out += "%0D";
    } else if (ch == '\n') {
      out += "%0A";
    } else if (ch == '"') {
      out += "%22";
    } else {
      out.push_back(ch);
    }
  }
  return out;
}

std::string nextMultipartBoundary() {
  static std::atomic<uint64_t> counter{1};
  const uint64_t seq = counter.fetch_add(1, std::memory_order_relaxed);
  std::random_device rd;
  const uint64_t rnd = (static_cast<uint64_t>(rd()) << 32) ^ static_cast<uint64_t>(rd());
  constexpr char kHex[] = "0123456789abcdef";
  std::string out = "----NodeToolQjsBoundary";
  out.reserve(out.size() + 32);
  for (int shift = 60; shift >= 0; shift -= 4) {
    out.push_back(kHex[(seq >> shift) & 0xF]);
  }
  for (int shift = 60; shift >= 0; shift -= 4) {
    out.push_back(kHex[(rnd >> shift) & 0xF]);
  }
  return out;
}

void serializeMultipartFormData(JSContext* ctx, const FormDataState& fd,
                                std::string_view boundary, std::vector<uint8_t>& out) {
  out.clear();
  for (const auto& entry : fd.entries) {
    appendStrBytes(out, "--");
    appendStrBytes(out, boundary);
    appendStrBytes(out, "\r\n");

    if (auto* blob = tryGetBlob(entry.value)) {
      const std::string filename = entry.filename.value_or("blob");
      const std::string_view contentType =
          blob->type.empty() ? std::string_view("application/octet-stream")
                             : std::string_view(blob->type);
      appendStrBytes(out, "Content-Disposition: form-data; name=\"");
      appendStrBytes(out, escapeMultipartParam(entry.name));
      appendStrBytes(out, "\"; filename=\"");
      appendStrBytes(out, escapeMultipartParam(filename));
      appendStrBytes(out, "\"\r\nContent-Type: ");
      appendStrBytes(out, contentType);
      appendStrBytes(out, "\r\n\r\n");
      out.insert(out.end(), blob->bytes.begin(), blob->bytes.end());
      appendStrBytes(out, "\r\n");
    } else {
      std::string valueStr = jsToString(ctx, entry.value);
      appendStrBytes(out, "Content-Disposition: form-data; name=\"");
      appendStrBytes(out, escapeMultipartParam(entry.name));
      appendStrBytes(out, "\"\r\n\r\n");
      appendStrBytes(out, valueStr);
      appendStrBytes(out, "\r\n");
    }
  }
  appendStrBytes(out, "--");
  appendStrBytes(out, boundary);
  appendStrBytes(out, "--\r\n");
}

void setHeaderValue(std::vector<HeaderPair>& headers, std::string_view name, std::string value) {
  std::string lower = toLowerAscii(name);
  for (auto& [k, v] : headers) {
    if (toLowerAscii(k) == lower) {
      k = std::move(lower);
      v = std::move(value);
      return;
    }
  }
  headers.emplace_back(std::move(lower), std::move(value));
}

// --- console ---

JSValue consoleEmit(JSContext* ctx, const char* level, int argc, JSValueConst* argv) {
  std::string line = std::string("[") + level + "] ";
  for (int i = 0; i < argc; ++i) {
    if (i > 0) line.push_back(' ');
    if (JS_IsString(argv[i])) {
      line += jsToString(ctx, argv[i]);
    } else {
      ScopedValue json(ctx, JS_JSONStringify(ctx, argv[i], JS_UNDEFINED, JS_UNDEFINED));
      if (!JS_IsException(json.get()) && !JS_IsUndefined(json.get())) {
        line += jsToString(ctx, json.get());
      } else {
        JSValue ex = JS_GetException(ctx);
        JS_FreeValue(ctx, ex);
        line += jsToString(ctx, argv[i]);
      }
    }
  }
  hostServices(ctx).logLine(line);
  return JS_UNDEFINED;
}

JSValue consoleLog(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return consoleEmit(ctx, "log", argc, argv);
}
JSValue consoleInfo(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return consoleEmit(ctx, "info", argc, argv);
}
JSValue consoleWarn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return consoleEmit(ctx, "warn", argc, argv);
}
JSValue consoleError(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  return consoleEmit(ctx, "error", argc, argv);
}
JSValue consoleDebug(JSContext*, JSValueConst, int, JSValueConst*) {
  return JS_UNDEFINED;
}

// --- FetchBridge ---

struct ActiveTransfer {
  uint64_t streamId = 0;
  std::string url;
  std::optional<PromiseCap> openCap;
  NativeStreamController streamCtrl;
  JSValue signalObj = JS_UNDEFINED;
  uint64_t abortListenerId = 0;
  bool headersDelivered = false;
  bool closed = false;

  void detachAbort(JSContext* ctx) {
    if (abortListenerId != 0 && !JS_IsUndefined(signalObj)) {
      removeNativeAbortListener(ctx, signalObj, abortListenerId);
      abortListenerId = 0;
    }
    if (!JS_IsUndefined(signalObj)) {
      JS_FreeValue(ctx, signalObj);
      signalObj = JS_UNDEFINED;
    }
  }
};

JSClassID g_fetchBridgeBoxClassId = 0;

}  // namespace

struct FetchBridge::Impl {
  FetchClient& client;
  // Shared ownership justification (native-rules #1): AbortSignal and
  // ReadableStream cancel callbacks hold std::weak_ptr<ActiveTransfer> to
  // avoid dangling pointers if the transfer completes and is erased first.
  std::unordered_map<uint64_t, std::shared_ptr<ActiveTransfer>> transfers;

  explicit Impl(FetchClient& c) : client(c) {}

  void abortTransfer(JSContext* ctx, uint64_t id, JSValueConst reason) {
    auto it = transfers.find(id);
    if (it == transfers.end()) return;
    auto tr = it->second;
    if (tr->closed) return;
    tr->closed = true;
    tr->detachAbort(ctx);
    client.cancel(id);

    JSValue errVal = !JS_IsUndefined(reason)
                         ? JS_DupValue(ctx, reason)
                         : makeDOMException(ctx, "The operation was aborted.", "AbortError");
    if (!tr->headersDelivered && tr->openCap) {
      auto cap = std::move(*tr->openCap);
      tr->openCap.reset();
      settlePromise(ctx, cap.reject, errVal);
    } else if (!tr->streamCtrl.isClosedOrErrored()) {
      tr->streamCtrl.error(ctx, errVal);
    } else {
      JS_FreeValue(ctx, errVal);
    }
    transfers.erase(it);
  }

  JSValue startFetch(JSContext* ctx, int argc, JSValueConst* argv) {
    if (argc < 1) {
      return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "fetch requires a URL or Request"));
    }
    auto reqState = buildRequestState(ctx, argv[0], argc >= 2 ? argv[1] : JS_UNDEFINED);

    // Ensure reqState JSValues are released on all exit paths.
    ScopedValue reqHeadersGuard(ctx, reqState->headersObj);
    ScopedValue reqBodyGuard(ctx, reqState->body);
    ScopedValue reqSignalGuard(ctx, reqState->signal);

    bool hasSignal = isAbortSignal(ctx, reqSignalGuard.get());
    if (hasSignal && isAbortSignalAborted(ctx, reqSignalGuard.get())) {
      return rejectedPromise(ctx, getAbortSignalReason(ctx, reqSignalGuard.get()));
    }

    auto* hdrs = static_cast<HeadersState*>(JS_GetOpaque(reqHeadersGuard.get(), g_headersClassId));
    FetchRequest req;
    req.url = reqState->url;
    req.method = reqState->method;
    if (hdrs) req.headers = hdrs->entries;

    // Serialize body bytes.
    JSValueConst bodyVal = reqBodyGuard.get();
    if (!JS_IsNull(bodyVal) && !JS_IsUndefined(bodyVal)) {
      std::string uspEncoded;
      if (JS_IsString(bodyVal)) {
        std::string s = jsToString(ctx, bodyVal);
        req.body.assign(reinterpret_cast<const uint8_t*>(s.data()),
                        reinterpret_cast<const uint8_t*>(s.data()) + s.size());
      } else if (auto* blob = tryGetBlob(bodyVal)) {
        req.body = blob->bytes;
        if (!blob->type.empty() && (!hdrs || !hdrs->has("content-type"))) {
          req.headers.emplace_back("content-type", blob->type);
        }
      } else if (auto* formData = tryGetFormData(bodyVal)) {
        std::string boundary = nextMultipartBoundary();
        serializeMultipartFormData(ctx, *formData, boundary, req.body);
        setHeaderValue(req.headers, "content-type", "multipart/form-data; boundary=" + boundary);
      } else if (extractBytes(ctx, bodyVal, req.body)) {
        // Extracted directly into req.body.
      } else if (isUrlSearchParams(ctx, bodyVal, uspEncoded)) {
        if (hdrs && !hdrs->has("content-type")) {
          req.headers.emplace_back("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
        }
        req.body.assign(reinterpret_cast<const uint8_t*>(uspEncoded.data()),
                        reinterpret_cast<const uint8_t*>(uspEncoded.data()) + uspEncoded.size());
      } else {
        std::string s = jsToString(ctx, bodyVal);
        req.body.assign(reinterpret_cast<const uint8_t*>(s.data()),
                        reinterpret_cast<const uint8_t*>(s.data()) + s.size());
      }
    }

    uint64_t streamId = client.open(std::move(req));
    auto tr = std::make_shared<ActiveTransfer>();
    tr->streamId = streamId;
    tr->url = reqState->url;
    tr->openCap = PromiseCap::create(ctx);
    JSValue retPromise = tr->openCap->promise.dup();

    if (hasSignal) {
      tr->signalObj = JS_DupValue(ctx, reqSignalGuard.get());
      std::weak_ptr<ActiveTransfer> weakTr = tr;
      tr->abortListenerId = addNativeAbortListener(
          ctx, tr->signalObj, [this, weakTr](JSContext* c, JSValueConst reason) {
            if (auto locked = weakTr.lock()) {
              abortTransfer(c, locked->streamId, reason);
            }
          });
    }

    transfers.emplace(streamId, std::move(tr));
    return retPromise;
  }

  void handleEvent(JSContext* ctx, FetchEvent ev) {
    auto it = transfers.find(ev.streamId);
    if (it == transfers.end()) return;
    auto tr = it->second;
    if (tr->closed) return;

    if (ev.kind == FetchEventKind::Headers) {
      if (tr->headersDelivered) return;
      tr->headersDelivered = true;

      std::weak_ptr<ActiveTransfer> weakTr = tr;
      NativeStreamSource src;
      src.cancel = [this, weakTr](JSContext* c, JSValueConst) {
        if (auto locked = weakTr.lock(); locked && !locked->closed) {
          locked->closed = true;
          locked->detachAbort(c);
          client.cancel(locked->streamId);
          transfers.erase(locked->streamId);
        }
      };

      ScopedValue bodyStream(ctx, createNativeReadableStream(ctx, std::move(src), &tr->streamCtrl));
      auto hdrs = std::make_unique<HeadersState>();
      for (const auto& [k, v] : ev.headers) hdrs->append(k, v);

      auto resp = std::make_unique<ResponseState>();
      resp->status = ev.status;
      resp->statusText = std::move(ev.statusText);
      resp->url = tr->url;
      resp->headersObj = createHeadersObject(ctx, std::move(hdrs));
      resp->bodyObj = bodyStream.release();

      JSValue respObj = createResponseObject(ctx, std::move(resp));
      if (tr->openCap) {
        auto cap = std::move(*tr->openCap);
        tr->openCap.reset();
        settlePromise(ctx, cap.resolve, respObj);
      } else {
        JS_FreeValue(ctx, respObj);
      }
      return;
    }

    if (ev.kind == FetchEventKind::Chunk) {
      if (!ev.chunk.empty()) {
        tr->streamCtrl.enqueueBytes(ctx, ev.chunk.data(), ev.chunk.size());
      }
      return;
    }

    if (ev.kind == FetchEventKind::End) {
      tr->closed = true;
      tr->detachAbort(ctx);

      if (!tr->headersDelivered && tr->openCap) {
        auto cap = std::move(*tr->openCap);
        tr->openCap.reset();
        JSValue err = ev.aborted
                          ? makeDOMException(ctx, "The operation was aborted.", "AbortError")
                          : makeNamedError(ctx, "TypeError",
                                           ev.errorMessage.empty() ? "Network error" : ev.errorMessage);
        settlePromise(ctx, cap.reject, err);
      } else if (ev.ok) {
        tr->streamCtrl.close(ctx);
      } else {
        JSValue err = ev.aborted
                          ? makeDOMException(ctx, "The operation was aborted.", "AbortError")
                          : makeNamedError(ctx, "TypeError",
                                           ev.errorMessage.empty() ? "Stream error" : ev.errorMessage);
        tr->streamCtrl.error(ctx, err);
      }
      transfers.erase(it);
    }
  }
  struct Box {
    Impl* impl = nullptr;  // Non-owning; HostApp outlives JSContext.
  };

  static void boxFinalizer(JSRuntime*, JSValue val) {
    auto* raw = static_cast<Box*>(JS_GetOpaque(val, g_fetchBridgeBoxClassId));
    std::unique_ptr<Box> owned(raw);
  }

  static JSValue jsFetchEntry(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                              int, JSValueConst* data) {
    auto* box = static_cast<Box*>(JS_GetOpaque(data[0], g_fetchBridgeBoxClassId));
    if (!box || !box->impl) {
      return rejectedPromise(ctx, makeNamedError(ctx, "Error", "FetchBridge is unavailable"));
    }
    return box->impl->startFetch(ctx, argc, argv);
  }
};

FetchBridge::FetchBridge(FetchClient& client) : impl_(std::make_unique<Impl>(client)) {}
FetchBridge::~FetchBridge() = default;

void FetchBridge::install(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_headersClassId == 0) JS_NewClassID(rt, &g_headersClassId);
  if (g_requestClassId == 0) JS_NewClassID(rt, &g_requestClassId);
  if (g_responseClassId == 0) JS_NewClassID(rt, &g_responseClassId);
  if (g_fetchBridgeBoxClassId == 0) JS_NewClassID(rt, &g_fetchBridgeBoxClassId);

  JSClassDef hDef{};
  hDef.class_name = "Headers";
  hDef.finalizer = headersFinalizer;
  JS_NewClass(rt, g_headersClassId, &hDef);

  JSClassDef reqDef{};
  reqDef.class_name = "Request";
  reqDef.finalizer = requestFinalizer;
  reqDef.gc_mark = requestGcMark;
  JS_NewClass(rt, g_requestClassId, &reqDef);

  JSClassDef resDef{};
  resDef.class_name = "Response";
  resDef.finalizer = responseFinalizer;
  resDef.gc_mark = responseGcMark;
  JS_NewClass(rt, g_responseClassId, &resDef);

  JSClassDef fbDef{};
  fbDef.class_name = "FetchBridgeBox";
  fbDef.finalizer = &FetchBridge::Impl::boxFinalizer;
  JS_NewClass(rt, g_fetchBridgeBoxClassId, &fbDef);

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JSAtom iterAtom = symbolAtom(ctx, "iterator");

  // Headers
  ScopedValue hProto(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, hProto.get(), "append", JS_NewCFunction(ctx, headersAppend, "append", 2));
  JS_SetPropertyStr(ctx, hProto.get(), "delete", JS_NewCFunction(ctx, headersDelete, "delete", 1));
  JS_SetPropertyStr(ctx, hProto.get(), "get", JS_NewCFunction(ctx, headersGet, "get", 1));
  JS_SetPropertyStr(ctx, hProto.get(), "has", JS_NewCFunction(ctx, headersHas, "has", 1));
  JS_SetPropertyStr(ctx, hProto.get(), "set", JS_NewCFunction(ctx, headersSet, "set", 2));
  JS_SetPropertyStr(ctx, hProto.get(), "forEach", JS_NewCFunction(ctx, headersForEach, "forEach", 1));
  JS_SetPropertyStr(ctx, hProto.get(), "entries", JS_NewCFunction(ctx, headersEntries, "entries", 0));
  JS_SetPropertyStr(ctx, hProto.get(), "keys", JS_NewCFunction(ctx, headersKeys, "keys", 0));
  JS_SetPropertyStr(ctx, hProto.get(), "values", JS_NewCFunction(ctx, headersValues, "values", 0));
  JS_SetPropertyStr(ctx, hProto.get(), "getSetCookie",
                    JS_NewCFunction(ctx, headersGetSetCookie, "getSetCookie", 0));
  JS_SetProperty(ctx, hProto.get(), iterAtom,
                 JS_NewCFunction(ctx, headersEntries, "[Symbol.iterator]", 0));
  JS_SetClassProto(ctx, g_headersClassId, hProto.dup());

  ScopedValue hCtor(ctx, JS_NewCFunction2(ctx, headersCtor, "Headers", 1,
                                          JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, hCtor.get(), hProto.get());
  JS_SetPropertyStr(ctx, global.get(), "Headers", hCtor.release());

  // Request
  ScopedValue reqProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, reqProto.get(), "url", requestGetUrl);
  defineGetter(ctx, reqProto.get(), "method", requestGetMethod);
  defineGetter(ctx, reqProto.get(), "headers", requestGetHeaders);
  defineGetter(ctx, reqProto.get(), "body", requestGetBody);
  defineGetter(ctx, reqProto.get(), "signal", requestGetSignal);
  JS_SetPropertyStr(ctx, reqProto.get(), "clone", JS_NewCFunction(ctx, requestClone, "clone", 0));
  JS_SetClassProto(ctx, g_requestClassId, reqProto.dup());

  ScopedValue reqCtor(ctx, JS_NewCFunction2(ctx, requestCtor, "Request", 2,
                                            JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, reqCtor.get(), reqProto.get());
  JS_SetPropertyStr(ctx, global.get(), "Request", reqCtor.release());

  // Response
  ScopedValue resProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, resProto.get(), "status", responseGetStatus);
  defineGetter(ctx, resProto.get(), "statusText", responseGetStatusText);
  defineGetter(ctx, resProto.get(), "ok", responseGetOk);
  defineGetter(ctx, resProto.get(), "headers", responseGetHeaders);
  defineGetter(ctx, resProto.get(), "url", responseGetUrl);
  defineGetter(ctx, resProto.get(), "redirected", responseGetRedirected);
  defineGetter(ctx, resProto.get(), "type", responseGetType);
  defineGetter(ctx, resProto.get(), "body", responseGetBody);
  defineGetter(ctx, resProto.get(), "bodyUsed", responseGetBodyUsed);
  JS_SetPropertyStr(ctx, resProto.get(), "bytes", JS_NewCFunction(ctx, responseBytes, "bytes", 0));
  JS_SetPropertyStr(ctx, resProto.get(), "arrayBuffer",
                    JS_NewCFunction(ctx, responseArrayBuffer, "arrayBuffer", 0));
  JS_SetPropertyStr(ctx, resProto.get(), "text", JS_NewCFunction(ctx, responseText, "text", 0));
  JS_SetPropertyStr(ctx, resProto.get(), "json", JS_NewCFunction(ctx, responseJson, "json", 0));
  JS_SetPropertyStr(ctx, resProto.get(), "blob", JS_NewCFunction(ctx, responseBlob, "blob", 0));
  JS_SetPropertyStr(ctx, resProto.get(), "clone", JS_NewCFunction(ctx, responseClone, "clone", 0));
  JS_SetClassProto(ctx, g_responseClassId, resProto.dup());

  ScopedValue resCtor(ctx, JS_NewCFunction2(ctx, responseCtor, "Response", 2,
                                            JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, resCtor.get(), resProto.get());
  JS_SetPropertyStr(ctx, global.get(), "Response", resCtor.release());

  // fetch()
  ScopedValue boxObj(ctx, JS_NewObjectClass(ctx, g_fetchBridgeBoxClassId));
  auto box = std::make_unique<FetchBridge::Impl::Box>();
  box->impl = impl_.get();
  JS_SetOpaque(boxObj.get(), box.release());
  JSValue boxVal = boxObj.get();
  JS_SetPropertyStr(ctx, global.get(), "fetch",
                    JS_NewCFunctionData(ctx, &FetchBridge::Impl::jsFetchEntry, 2, 0, 1, &boxVal));

  JS_FreeAtom(ctx, iterAtom);
}

void FetchBridge::handleFetchEvent(JSContext* ctx, FetchEvent ev) {
  impl_->handleEvent(ctx, std::move(ev));
}

bool FetchBridge::hasActiveTransfers() const {
  return !impl_->transfers.empty();
}

void FetchBridge::clearAll(JSRuntime* rt) {
  for (auto& [_, tr] : impl_->transfers) {
    tr->openCap.reset();
    if (!JS_IsUndefined(tr->signalObj)) {
      JS_FreeValueRT(rt, tr->signalObj);
      tr->signalObj = JS_UNDEFINED;
    }
  }
  impl_->transfers.clear();
}

void installFormDataAndConsole(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_blobClassId == 0) JS_NewClassID(rt, &g_blobClassId);
  if (g_fileClassId == 0) JS_NewClassID(rt, &g_fileClassId);
  if (g_formDataClassId == 0) JS_NewClassID(rt, &g_formDataClassId);

  JSClassDef blobDef{};
  blobDef.class_name = "Blob";
  blobDef.finalizer = blobFinalizer;
  JS_NewClass(rt, g_blobClassId, &blobDef);

  JSClassDef fileDef{};
  fileDef.class_name = "File";
  fileDef.finalizer = fileFinalizer;
  JS_NewClass(rt, g_fileClassId, &fileDef);

  JSClassDef fdDef{};
  fdDef.class_name = "FormData";
  fdDef.finalizer = formDataFinalizer;
  fdDef.gc_mark = formDataGcMark;
  JS_NewClass(rt, g_formDataClassId, &fdDef);

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JSAtom iterAtom = symbolAtom(ctx, "iterator");
  JSAtom toStringTagAtom = symbolAtom(ctx, "toStringTag");

  // Blob
  ScopedValue blobProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, blobProto.get(), "size", blobGetSize);
  defineGetter(ctx, blobProto.get(), "type", blobGetType);
  JS_SetPropertyStr(ctx, blobProto.get(), "arrayBuffer",
                    JS_NewCFunction(ctx, blobArrayBuffer, "arrayBuffer", 0));
  JS_SetPropertyStr(ctx, blobProto.get(), "bytes",
                    JS_NewCFunction(ctx, blobBytes, "bytes", 0));
  JS_SetPropertyStr(ctx, blobProto.get(), "text",
                    JS_NewCFunction(ctx, blobText, "text", 0));
  JS_SetPropertyStr(ctx, blobProto.get(), "stream",
                    JS_NewCFunction(ctx, blobStream, "stream", 0));
  JS_SetPropertyStr(ctx, blobProto.get(), "slice",
                    JS_NewCFunction(ctx, blobSlice, "slice", 3));
  JS_DefinePropertyValue(ctx, blobProto.get(), toStringTagAtom, JS_NewString(ctx, "Blob"),
                         JS_PROP_CONFIGURABLE);
  JS_SetClassProto(ctx, g_blobClassId, blobProto.dup());

  ScopedValue blobCtorFn(ctx, JS_NewCFunction2(ctx, blobCtor, "Blob", 0,
                                               JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, blobCtorFn.get(), blobProto.get());
  JS_SetPropertyStr(ctx, global.get(), "Blob", blobCtorFn.dup());

  // File (inherits from Blob.prototype)
  ScopedValue fileProto(ctx, JS_NewObjectProto(ctx, blobProto.get()));
  defineGetter(ctx, fileProto.get(), "name", fileGetName);
  defineGetter(ctx, fileProto.get(), "lastModified", fileGetLastModified);
  JS_DefinePropertyValue(ctx, fileProto.get(), toStringTagAtom, JS_NewString(ctx, "File"),
                         JS_PROP_CONFIGURABLE);
  JS_SetClassProto(ctx, g_fileClassId, fileProto.dup());

  ScopedValue fileCtorFn(ctx, JS_NewCFunction2(ctx, fileCtor, "File", 2,
                                               JS_CFUNC_constructor, 0));
  JS_SetPrototype(ctx, fileCtorFn.get(), blobCtorFn.get());
  JS_SetConstructor(ctx, fileCtorFn.get(), fileProto.get());
  JS_SetPropertyStr(ctx, global.get(), "File", fileCtorFn.release());

  // FormData
  ScopedValue fdProto(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, fdProto.get(), "append", JS_NewCFunction(ctx, formDataAppend, "append", 3));
  JS_SetPropertyStr(ctx, fdProto.get(), "delete", JS_NewCFunction(ctx, formDataDelete, "delete", 1));
  JS_SetPropertyStr(ctx, fdProto.get(), "get", JS_NewCFunction(ctx, formDataGet, "get", 1));
  JS_SetPropertyStr(ctx, fdProto.get(), "getAll", JS_NewCFunction(ctx, formDataGetAll, "getAll", 1));
  JS_SetPropertyStr(ctx, fdProto.get(), "has", JS_NewCFunction(ctx, formDataHas, "has", 1));
  JS_SetPropertyStr(ctx, fdProto.get(), "set", JS_NewCFunction(ctx, formDataSet, "set", 3));
  JS_SetPropertyStr(ctx, fdProto.get(), "forEach", JS_NewCFunction(ctx, formDataForEach, "forEach", 1));
  JS_SetPropertyStr(ctx, fdProto.get(), "entries", JS_NewCFunction(ctx, formDataEntries, "entries", 0));
  JS_SetPropertyStr(ctx, fdProto.get(), "keys", JS_NewCFunction(ctx, formDataKeys, "keys", 0));
  JS_SetPropertyStr(ctx, fdProto.get(), "values", JS_NewCFunction(ctx, formDataValues, "values", 0));
  JS_SetProperty(ctx, fdProto.get(), iterAtom,
                 JS_NewCFunction(ctx, formDataEntries, "[Symbol.iterator]", 0));
  JS_DefinePropertyValue(ctx, fdProto.get(), toStringTagAtom, JS_NewString(ctx, "FormData"),
                         JS_PROP_CONFIGURABLE);
  JS_FreeAtom(ctx, iterAtom);
  JS_FreeAtom(ctx, toStringTagAtom);
  JS_SetClassProto(ctx, g_formDataClassId, fdProto.dup());

  ScopedValue fdCtor(ctx, JS_NewCFunction2(ctx, formDataCtor, "FormData", 0,
                                           JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, fdCtor.get(), fdProto.get());
  JS_SetPropertyStr(ctx, global.get(), "FormData", fdCtor.release());

  // console
  ScopedValue consoleObj(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, consoleObj.get(), "log", JS_NewCFunction(ctx, consoleLog, "log", 0));
  JS_SetPropertyStr(ctx, consoleObj.get(), "info", JS_NewCFunction(ctx, consoleInfo, "info", 0));
  JS_SetPropertyStr(ctx, consoleObj.get(), "warn", JS_NewCFunction(ctx, consoleWarn, "warn", 0));
  JS_SetPropertyStr(ctx, consoleObj.get(), "error", JS_NewCFunction(ctx, consoleError, "error", 0));
  JS_SetPropertyStr(ctx, consoleObj.get(), "debug", JS_NewCFunction(ctx, consoleDebug, "debug", 0));
  JS_SetPropertyStr(ctx, global.get(), "console", consoleObj.release());
}

}  // namespace exp_qjs
