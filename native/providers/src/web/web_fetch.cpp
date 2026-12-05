#include "web_fetch.h"
#include "qjs_util.h"
#include "web_abort.h"
#include "web_streams.h"
#include "web_url.h"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nodetool::web {
namespace {

using HeaderPair = std::pair<std::string, std::string>;

JSClassID g_headersClassId = 0;
JSClassID g_requestClassId = 0;
JSClassID g_responseClassId = 0;
JSClassID g_formDataClassId = 0;

std::string toLowerAscii(std::string_view sv) {
  std::string out(sv.size(), '\0');
  for (size_t i = 0; i < sv.size(); ++i) {
    out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(sv[i])));
  }
  return out;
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
  st->headersObj = createHeadersObject(ctx, std::move(hdrs));

  if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
    if (isReadableStream(ctx, argv[0])) {
      st->bodyObj = JS_DupValue(ctx, argv[0]);
    } else if (JS_IsString(argv[0])) {
      std::string s = jsToString(ctx, argv[0]);
      st->bodyObj = createBytesReadableStream(
          ctx, reinterpret_cast<const uint8_t*>(s.data()), s.size());
    } else {
      std::vector<uint8_t> bytes;
      if (extractBytes(ctx, argv[0], bytes)) {
        st->bodyObj = createBytesReadableStream(ctx, bytes.data(), bytes.size());
      } else {
        JS_FreeValue(ctx, st->headersObj);
        return JS_ThrowTypeError(ctx, "Unsupported Response body type");
      }
    }
  }

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_responseClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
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

FormDataState* getFormData(JSContext* ctx, JSValueConst self) {
  return static_cast<FormDataState*>(JS_GetOpaque2(ctx, self, g_formDataClassId));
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
  st->entries.push_back(FormDataEntry{jsToString(ctx, argv[0]), JS_DupValue(ctx, argv[1])});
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
        next.push_back(FormDataEntry{key, JS_DupValue(ctx, argv[1])});
        replaced = true;
      }
    } else {
      next.push_back(std::move(e));
    }
  }
  if (!replaced) next.push_back(FormDataEntry{std::move(key), JS_DupValue(ctx, argv[1])});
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

// Shared ownership justification (native-rules #1): shared between the
// net::Client worker thread (onData) and the QuickJS guest thread
// (ReadableStream dequeue / cancel) to coordinate pause/resume back-pressure.
// mutex guards all fields.
struct TransferFlow {
  static constexpr std::size_t kHighWaterBytes = std::size_t{256} * 1024U;
  static constexpr std::size_t kLowWaterBytes = std::size_t{128} * 1024U;

  std::mutex mutex;
  std::size_t outstandingBytes = 0;  // guarded by mutex
  bool paused = false;               // guarded by mutex
  net::StreamControl control;        // guarded by mutex

  void consume(std::size_t bytes) {
    if (bytes == 0) return;
    net::StreamControl toResume;
    {
      std::lock_guard lock(mutex);
      outstandingBytes = (bytes >= outstandingBytes) ? 0 : (outstandingBytes - bytes);
      if (paused && outstandingBytes <= kLowWaterBytes) {
        paused = false;
        toResume = control;
        control = {};
      }
    }
    if (toResume) {
      toResume.resume();
    }
  }
};

struct ActiveTransfer {
  uint64_t streamId = 0;
  std::string url;
  std::stop_source stop;
  std::optional<PromiseCap> openCap;
  NativeStreamController streamCtrl;
  std::shared_ptr<TransferFlow> flow = std::make_shared<TransferFlow>();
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

struct FetchBridge::Impl : std::enable_shared_from_this<FetchBridge::Impl> {
  net::Client& client;
  EventCallback onEvent;
  uint64_t nextStreamId = 1;
  // Shared ownership justification (native-rules #1): AbortSignal and
  // ReadableStream cancel callbacks hold std::weak_ptr<ActiveTransfer> to
  // avoid dangling pointers if the transfer completes and is erased first.
  std::unordered_map<uint64_t, std::shared_ptr<ActiveTransfer>> transfers;

  Impl(net::Client& c, EventCallback cb) : client(c), onEvent(std::move(cb)) {}

  void abortTransfer(JSContext* ctx, uint64_t id, JSValueConst reason) {
    auto it = transfers.find(id);
    if (it == transfers.end()) return;
    auto tr = it->second;
    if (tr->closed) return;
    tr->closed = true;
    tr->detachAbort(ctx);
    tr->stop.request_stop();

    JSValue errVal = !JS_IsUndefined(reason)
                         ? JS_DupValue(ctx, reason)
                         : makeDOMException(ctx, "The operation was aborted.", "AbortError");
    if (auto& openCap = tr->openCap; !tr->headersDelivered && openCap) {
      auto cap = std::move(*openCap);
      openCap.reset();
      settlePromise(ctx, cap.reject, errVal);
    } else if (!tr->streamCtrl.isClosedOrErrored()) {
      tr->streamCtrl.error(ctx, errVal);
    } else {
      JS_FreeValue(ctx, errVal);
    }
    transfers.erase(it);
  }

  JSValue startFetch(JSContext* ctx, int argc, JSValueConst* argv, bool publicOnly) {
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
    net::Request req;
    req.url = reqState->url;
    req.method = reqState->method;
    req.publicOnly = publicOnly;
    if (hdrs) {
      req.headers.reserve(hdrs->entries.size());
      for (const auto& [k, v] : hdrs->entries) {
        req.headers.push_back({k, v});
      }
    }

    // Serialize body bytes.
    std::vector<uint8_t> bodyBytes;
    JSValueConst bodyVal = reqBodyGuard.get();
    if (!JS_IsNull(bodyVal) && !JS_IsUndefined(bodyVal)) {
      std::string uspEncoded;
      if (JS_IsString(bodyVal)) {
        std::string s = jsToString(ctx, bodyVal);
        bodyBytes.assign(reinterpret_cast<const uint8_t*>(s.data()),
                         reinterpret_cast<const uint8_t*>(s.data()) + s.size());
      } else if (extractBytes(ctx, bodyVal, bodyBytes)) {
        // Extracted directly into bodyBytes.
      } else if (isUrlSearchParams(ctx, bodyVal, uspEncoded)) {
        if (hdrs && !hdrs->has("content-type")) {
          req.headers.push_back({"content-type", "application/x-www-form-urlencoded;charset=UTF-8"});
        }
        bodyBytes.assign(reinterpret_cast<const uint8_t*>(uspEncoded.data()),
                         reinterpret_cast<const uint8_t*>(uspEncoded.data()) + uspEncoded.size());
      } else {
        std::string s = jsToString(ctx, bodyVal);
        bodyBytes.assign(reinterpret_cast<const uint8_t*>(s.data()),
                         reinterpret_cast<const uint8_t*>(s.data()) + s.size());
      }
    }
    if (!bodyBytes.empty()) {
      std::vector<std::byte> raw(bodyBytes.size());
      std::memcpy(raw.data(), bodyBytes.data(), bodyBytes.size());
      req.body = Bytes(std::move(raw));
    }

    const uint64_t streamId = nextStreamId++;
    auto tr = std::make_shared<ActiveTransfer>();
    tr->streamId = streamId;
    tr->url = reqState->url;
    PromiseCap& openCap = tr->openCap.emplace(PromiseCap::create(ctx));
    JSValue retPromise = openCap.promise.dup();

    if (hasSignal) {
      tr->signalObj = JS_DupValue(ctx, reqSignalGuard.get());
      std::weak_ptr<ActiveTransfer> weakTr = tr;
      std::weak_ptr<Impl> weakImpl = weak_from_this();
      tr->abortListenerId = addNativeAbortListener(
          ctx, tr->signalObj, [weakImpl, weakTr](JSContext* c, JSValueConst reason) {
            if (auto self = weakImpl.lock()) {
              if (auto locked = weakTr.lock()) {
                self->abortTransfer(c, locked->streamId, reason);
              }
            }
          });
    }

    const auto stopToken = tr->stop.get_token();
    auto flow = tr->flow;
    transfers.emplace(streamId, std::move(tr));

    net::StreamHandlers handlers;
    handlers.onHeaders = [cb = onEvent, streamId](const net::ResponseHead& head) -> bool {
      FetchEvent ev;
      ev.streamId = streamId;
      ev.kind = FetchEventKind::Headers;
      ev.status = head.status;
      ev.statusText = head.statusText;
      ev.headers = head.headers;
      cb(std::move(ev));
      return true;
    };
    handlers.onData = [cb = onEvent, streamId, flow](std::span<const std::byte> data,
                                                     net::StreamControl control) -> net::SinkAction {
      if (data.empty()) {
        return net::SinkAction::Continue;
      }
      {
        std::lock_guard lock(flow->mutex);
        if (flow->outstandingBytes > 0 &&
            flow->outstandingBytes + data.size() > TransferFlow::kHighWaterBytes) {
          flow->paused = true;
          flow->control = control;
          return net::SinkAction::Pause;
        }
        flow->outstandingBytes += data.size();
      }
      FetchEvent ev;
      ev.streamId = streamId;
      ev.kind = FetchEventKind::Chunk;
      ev.chunk.assign(reinterpret_cast<const uint8_t*>(data.data()),
                      reinterpret_cast<const uint8_t*>(data.data()) + data.size());
      cb(std::move(ev));
      return net::SinkAction::Continue;
    };

    auto op = client.stream(std::move(req), std::move(handlers), stopToken);
    (void)std::move(op).forward([cb = onEvent, streamId](Result<net::ResponseHead> result) {
      FetchEvent ev;
      ev.streamId = streamId;
      ev.kind = FetchEventKind::End;
      if (result.has_value()) {
        ev.ok = true;
      } else {
        ev.ok = false;
        ev.aborted = (result.error().code == Errc::Cancelled);
        ev.errorMessage = result.error().message;
      }
      cb(std::move(ev));
    });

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
      std::weak_ptr<Impl> weakImpl = weak_from_this();
      NativeStreamSource src;
      src.cancel = [weakImpl, weakTr](JSContext* c, JSValueConst) {
        if (auto self = weakImpl.lock()) {
          if (auto locked = weakTr.lock(); locked && !locked->closed) {
            locked->closed = true;
            locked->detachAbort(c);
            locked->stop.request_stop();
            self->transfers.erase(locked->streamId);
          }
        }
      };
      src.onDequeue = [flow = tr->flow](size_t bytes) {
        flow->consume(bytes);
      };
      src.onAbandon = [weakTr]() {
        if (auto locked = weakTr.lock(); locked && !locked->closed) {
          locked->stop.request_stop();
        }
      };

      ScopedValue bodyStream(ctx, createNativeReadableStream(ctx, std::move(src), &tr->streamCtrl));
      auto hdrs = std::make_unique<HeadersState>();
      for (const auto& h : ev.headers) hdrs->append(h.name, h.value);

      auto resp = std::make_unique<ResponseState>();
      resp->status = ev.status;
      resp->statusText = std::move(ev.statusText);
      resp->url = tr->url;
      resp->headersObj = createHeadersObject(ctx, std::move(hdrs));
      resp->bodyObj = bodyStream.release();

      JSValue respObj = createResponseObject(ctx, std::move(resp));
      if (auto& openCap = tr->openCap) {
        auto cap = std::move(*openCap);
        openCap.reset();
        settlePromise(ctx, cap.resolve, respObj);
      } else {
        JS_FreeValue(ctx, respObj);
      }
      return;
    }

    if (ev.kind == FetchEventKind::Chunk) {
      if (!ev.chunk.empty()) {
        if (tr->streamCtrl.isClosedOrErrored()) {
          tr->flow->consume(ev.chunk.size());
        } else {
          tr->streamCtrl.enqueueBytes(ctx, ev.chunk.data(), ev.chunk.size());
        }
      }
      return;
    }

    if (ev.kind == FetchEventKind::End) {
      tr->closed = true;
      tr->detachAbort(ctx);

      if (auto& openCap = tr->openCap; !tr->headersDelivered && openCap) {
        auto cap = std::move(*openCap);
        openCap.reset();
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
    std::weak_ptr<Impl> impl;
  };

  static void boxFinalizer(JSRuntime*, JSValue val) {
    auto* raw = static_cast<Box*>(JS_GetOpaque(val, g_fetchBridgeBoxClassId));
    std::unique_ptr<Box> owned(raw);
  }

  static JSValue jsFetchEntry(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                              int magic, JSValueConst* data) {
    auto* box = static_cast<Box*>(JS_GetOpaque(data[0], g_fetchBridgeBoxClassId));
    auto impl = box ? box->impl.lock() : nullptr;
    if (!impl) {
      return rejectedPromise(ctx, makeNamedError(ctx, "Error", "FetchBridge is unavailable"));
    }
    return impl->startFetch(ctx, argc, argv, magic == 1);
  }
};

FetchBridge::FetchBridge(net::Client& client, EventCallback onEvent)
    : impl_(std::make_shared<Impl>(client, std::move(onEvent))) {}
FetchBridge::~FetchBridge() = default;

void FetchBridge::install(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  static std::once_flag classIds;
  assignClassIds(classIds, {&g_headersClassId, &g_requestClassId, &g_responseClassId, &g_fetchBridgeBoxClassId});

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
  JS_SetPropertyStr(ctx, resProto.get(), "clone", JS_NewCFunction(ctx, responseClone, "clone", 0));
  JS_SetClassProto(ctx, g_responseClassId, resProto.dup());

  ScopedValue resCtor(ctx, JS_NewCFunction2(ctx, responseCtor, "Response", 2,
                                            JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, resCtor.get(), resProto.get());
  JS_SetPropertyStr(ctx, global.get(), "Response", resCtor.release());

  // fetch()
  ScopedValue boxObj(ctx, JS_NewObjectClass(ctx, g_fetchBridgeBoxClassId));
  auto box = std::make_unique<FetchBridge::Impl::Box>();
  box->impl = impl_;
  JS_SetOpaque(boxObj.get(), box.release());
  JSValue boxVal = boxObj.get();
  JS_SetPropertyStr(ctx, global.get(), "fetch",
                    JS_NewCFunctionData(ctx, &FetchBridge::Impl::jsFetchEntry, 2, 0, 1, &boxVal));
  // fetch under the public rule only, for web_fetch: no provider route, no key.
  JS_SetPropertyStr(ctx, global.get(), "__publicFetch",
                    JS_NewCFunctionData(ctx, &FetchBridge::Impl::jsFetchEntry, 2, 1, 1, &boxVal));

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
    tr->stop.request_stop();
    tr->openCap.reset();
    tr->streamCtrl.detach(rt);
    if (!JS_IsUndefined(tr->signalObj)) {
      JS_FreeValueRT(rt, tr->signalObj);
      tr->signalObj = JS_UNDEFINED;
    }
  }
  impl_->transfers.clear();
}

void installFormDataAndConsole(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  static std::once_flag classIds;
  assignClassIds(classIds, {&g_formDataClassId});

  JSClassDef fdDef{};
  fdDef.class_name = "FormData";
  fdDef.finalizer = formDataFinalizer;
  fdDef.gc_mark = formDataGcMark;
  JS_NewClass(rt, g_formDataClassId, &fdDef);

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JSAtom iterAtom = symbolAtom(ctx, "iterator");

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
  JS_FreeAtom(ctx, iterAtom);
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

}  // namespace nodetool::web
