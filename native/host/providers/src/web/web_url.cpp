#include "web_url.h"
#include "qjs_util.h"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::host::web {
namespace {

JSClassID g_urlClassId = 0;
JSClassID g_uspClassId = 0;

struct UrlState;

struct UspState {
  std::vector<std::pair<std::string, std::string>> entries;
  // Non-owning callback notifying a parent URL when searchParams mutates.
  // Cleared in UrlState destructor before UrlState is freed.
  UrlState* parentUrl = nullptr;
};

struct UrlState {
  std::string protocol;
  std::string username;
  std::string password;
  std::string hostname;
  std::string port;
  std::string pathname = "/";
  std::string search;
  std::string hash;
  JSValue searchParamsObj = JS_UNDEFINED;
  UspState* searchParamsPtr = nullptr;  // Non-owning pointer into searchParamsObj.
};

std::string toLowerAscii(std::string_view sv) {
  std::string out(sv.size(), '\0');
  for (size_t i = 0; i < sv.size(); ++i) {
    out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(sv[i])));
  }
  return out;
}

std::string trimAscii(std::string_view sv) {
  size_t s = 0;
  while (s < sv.size() && std::isspace(static_cast<unsigned char>(sv[s]))) ++s;
  size_t e = sv.size();
  while (e > s && std::isspace(static_cast<unsigned char>(sv[e - 1]))) --e;
  return std::string(sv.substr(s, e - s));
}

bool isUnreserved(unsigned char c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
         c == '*' || c == '-' || c == '.' || c == '_';
}

std::string formEncode(std::string_view sv) {
  std::string out;
  out.reserve(sv.size());
  for (unsigned char c : sv) {
    if (c == ' ') {
      out.push_back('+');
    } else if (isUnreserved(c)) {
      out.push_back(static_cast<char>(c));
    } else {
      char buf[4];
      std::snprintf(buf, sizeof(buf), "%%%02X", c);
      out.append(buf);
    }
  }
  return out;
}

int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::string formDecode(std::string_view sv) {
  std::string out;
  out.reserve(sv.size());
  for (size_t i = 0; i < sv.size(); ++i) {
    if (sv[i] == '+') {
      out.push_back(' ');
    } else if (sv[i] == '%' && i + 2 < sv.size()) {
      int hi = hexVal(sv[i + 1]);
      int lo = hexVal(sv[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out.push_back(static_cast<char>((hi << 4) | lo));
        i += 2;
      } else {
        out.push_back(sv[i]);
      }
    } else {
      out.push_back(sv[i]);
    }
  }
  return out;
}

std::string serializeParams(const std::vector<std::pair<std::string, std::string>>& entries) {
  std::string out;
  for (size_t i = 0; i < entries.size(); ++i) {
    if (i > 0) out.push_back('&');
    out.append(formEncode(entries[i].first));
    out.push_back('=');
    out.append(formEncode(entries[i].second));
  }
  return out;
}

void parseQueryString(std::string_view qs, std::vector<std::pair<std::string, std::string>>& out) {
  if (!qs.empty() && qs.front() == '?') qs.remove_prefix(1);
  size_t pos = 0;
  while (pos < qs.size()) {
    size_t amp = qs.find('&', pos);
    if (amp == std::string_view::npos) amp = qs.size();
    std::string_view part = qs.substr(pos, amp - pos);
    if (!part.empty()) {
      size_t eq = part.find('=');
      if (eq == std::string_view::npos) {
        out.emplace_back(formDecode(part), "");
      } else {
        out.emplace_back(formDecode(part.substr(0, eq)), formDecode(part.substr(eq + 1)));
      }
    }
    pos = amp + 1;
  }
}

void syncParentUrl(UspState* usp) {
  if (!usp->parentUrl) return;
  std::string qs = serializeParams(usp->entries);
  usp->parentUrl->search = qs.empty() ? "" : ("?" + qs);
}

// --- URLSearchParams ---

void uspFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<UspState*>(JS_GetOpaque(val, g_uspClassId));
  std::unique_ptr<UspState> owned(raw);
  if (owned && owned->parentUrl) {
    owned->parentUrl->searchParamsPtr = nullptr;
  }
}

UspState* getUsp(JSContext* ctx, JSValueConst self) {
  return static_cast<UspState*>(JS_GetOpaque2(ctx, self, g_uspClassId));
}

JSValue uspCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  auto st = std::make_unique<UspState>();
  if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
    if (auto* other = static_cast<UspState*>(JS_GetOpaque(argv[0], g_uspClassId))) {
      st->entries = other->entries;
    } else if (JS_IsArray(argv[0])) {
      ScopedValue lenVal(ctx, JS_GetPropertyStr(ctx, argv[0], "length"));
      uint32_t len = 0;
      JS_ToUint32(ctx, &len, lenVal.get());
      for (uint32_t i = 0; i < len; ++i) {
        ScopedValue pair(ctx, JS_GetPropertyUint32(ctx, argv[0], i));
        ScopedValue k(ctx, JS_GetPropertyUint32(ctx, pair.get(), 0));
        ScopedValue v(ctx, JS_GetPropertyUint32(ctx, pair.get(), 1));
        st->entries.emplace_back(jsToString(ctx, k.get()), jsToString(ctx, v.get()));
      }
    } else if (JS_IsObject(argv[0])) {
      JSPropertyEnum* props = nullptr;
      uint32_t propCount = 0;
      if (JS_GetOwnPropertyNames(ctx, &props, &propCount, argv[0],
                                 JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
        for (uint32_t i = 0; i < propCount; ++i) {
          ScopedValue keyVal(ctx, JS_AtomToString(ctx, props[i].atom));
          ScopedValue propVal(ctx, JS_GetProperty(ctx, argv[0], props[i].atom));
          st->entries.emplace_back(jsToString(ctx, keyVal.get()), jsToString(ctx, propVal.get()));
          JS_FreeAtom(ctx, props[i].atom);
        }
        js_free(ctx, props);
      }
    } else {
      parseQueryString(jsToString(ctx, argv[0]), st->entries);
    }
  }

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_uspClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

JSValue uspAppend(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st || argc < 2) return JS_ThrowTypeError(ctx, "URLSearchParams.append requires 2 args");
  st->entries.emplace_back(jsToString(ctx, argv[0]), jsToString(ctx, argv[1]));
  syncParentUrl(st);
  return JS_UNDEFINED;
}

JSValue uspDelete(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st || argc < 1) return JS_UNDEFINED;
  std::string key = jsToString(ctx, argv[0]);
  std::erase_if(st->entries, [&](const auto& p) { return p.first == key; });
  syncParentUrl(st);
  return JS_UNDEFINED;
}

JSValue uspGet(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st || argc < 1) return JS_NULL;
  std::string key = jsToString(ctx, argv[0]);
  for (const auto& [k, v] : st->entries) {
    if (k == key) return JS_NewStringLen(ctx, v.data(), v.size());
  }
  return JS_NULL;
}

JSValue uspGetAll(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st) return JS_EXCEPTION;
  std::string key = argc >= 1 ? jsToString(ctx, argv[0]) : "";
  ScopedValue arr(ctx, JS_NewArray(ctx));
  uint32_t idx = 0;
  for (const auto& [k, v] : st->entries) {
    if (k == key) {
      JS_SetPropertyUint32(ctx, arr.get(), idx++, JS_NewStringLen(ctx, v.data(), v.size()));
    }
  }
  return arr.release();
}

JSValue uspHas(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st || argc < 1) return JS_FALSE;
  std::string key = jsToString(ctx, argv[0]);
  for (const auto& [k, _] : st->entries) {
    if (k == key) return JS_TRUE;
  }
  return JS_FALSE;
}

JSValue uspSet(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st || argc < 2) return JS_ThrowTypeError(ctx, "URLSearchParams.set requires 2 args");
  std::string key = jsToString(ctx, argv[0]);
  std::string val = jsToString(ctx, argv[1]);
  bool replaced = false;
  std::vector<std::pair<std::string, std::string>> next;
  next.reserve(st->entries.size() + 1);
  for (auto& p : st->entries) {
    if (p.first == key) {
      if (!replaced) {
        next.emplace_back(key, val);
        replaced = true;
      }
    } else {
      next.push_back(std::move(p));
    }
  }
  if (!replaced) next.emplace_back(std::move(key), std::move(val));
  st->entries = std::move(next);
  syncParentUrl(st);
  return JS_UNDEFINED;
}

JSValue uspSort(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getUsp(ctx, self);
  if (!st) return JS_EXCEPTION;
  std::stable_sort(st->entries.begin(), st->entries.end(),
                   [](const auto& a, const auto& b) { return a.first < b.first; });
  syncParentUrl(st);
  return JS_UNDEFINED;
}

JSValue uspForEach(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* st = getUsp(ctx, self);
  if (!st || argc < 1 || !JS_IsFunction(ctx, argv[0])) {
    return JS_ThrowTypeError(ctx, "callback must be a function");
  }
  JSValueConst thisArg = argc >= 2 ? argv[1] : JS_UNDEFINED;
  auto snapshot = st->entries;
  for (const auto& [k, v] : snapshot) {
    ScopedValue vVal(ctx, JS_NewStringLen(ctx, v.data(), v.size()));
    ScopedValue kVal(ctx, JS_NewStringLen(ctx, k.data(), k.size()));
    JSValue callArgs[3] = {vVal.get(), kVal.get(), self};
    ScopedValue r(ctx, JS_Call(ctx, argv[0], thisArg, 3, callArgs));
    if (JS_IsException(r.get())) return JS_EXCEPTION;
  }
  return JS_UNDEFINED;
}

JSValue uspEntries(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getUsp(ctx, self);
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

JSValue uspKeys(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getUsp(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    JS_SetPropertyUint32(ctx, arr.get(), i,
                         JS_NewStringLen(ctx, st->entries[i].first.data(), st->entries[i].first.size()));
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue uspValues(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getUsp(ctx, self);
  if (!st) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  for (uint32_t i = 0; i < st->entries.size(); ++i) {
    JS_SetPropertyUint32(ctx, arr.get(), i,
                         JS_NewStringLen(ctx, st->entries[i].second.data(), st->entries[i].second.size()));
  }
  return arrayToIterator(ctx, arr.release());
}

JSValue uspSize(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getUsp(ctx, self);
  if (!st) return JS_EXCEPTION;
  return JS_NewUint32(ctx, static_cast<uint32_t>(st->entries.size()));
}

JSValue uspToString(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = getUsp(ctx, self);
  if (!st) return JS_EXCEPTION;
  std::string out = serializeParams(st->entries);
  return JS_NewStringLen(ctx, out.data(), out.size());
}

// --- URL ---

std::string normalizePath(std::string_view path) {
  std::vector<std::string_view> segs;
  size_t pos = 0;
  while (pos <= path.size()) {
    size_t slash = path.find('/', pos);
    if (slash == std::string_view::npos) slash = path.size();
    std::string_view part = path.substr(pos, slash - pos);
    if (part == "..") {
      if (!segs.empty()) segs.pop_back();
    } else if (!part.empty() && part != ".") {
      segs.push_back(part);
    }
    if (slash == path.size()) break;
    pos = slash + 1;
  }
  std::string out = "/";
  for (size_t i = 0; i < segs.size(); ++i) {
    if (i > 0) out.push_back('/');
    out.append(segs[i]);
  }
  bool trailing = !path.empty() && (path.ends_with("/") || path.ends_with("/.") || path.ends_with("/.."));
  if (trailing && !segs.empty()) out.push_back('/');
  return out;
}

std::string defaultPortFor(std::string_view protocol) {
  if (protocol == "http:" || protocol == "ws:") return "80";
  if (protocol == "https:" || protocol == "wss:") return "443";
  return {};
}

std::string urlHost(const UrlState& u) {
  return u.port.empty() ? u.hostname : (u.hostname + ":" + u.port);
}

std::string urlOrigin(const UrlState& u) {
  return u.protocol + "//" + urlHost(u);
}

std::string urlHref(const UrlState& u) {
  std::string out = u.protocol + "//";
  if (!u.username.empty()) {
    out += u.username;
    if (!u.password.empty()) out += ":" + u.password;
    out += "@";
  }
  out += urlHost(u) + u.pathname + u.search + u.hash;
  return out;
}

bool hasSchemePrefix(std::string_view sv) {
  if (sv.empty() || !std::isalpha(static_cast<unsigned char>(sv[0]))) return false;
  for (size_t i = 1; i < sv.size(); ++i) {
    unsigned char c = static_cast<unsigned char>(sv[i]);
    if (c == ':') return true;
    if (!std::isalnum(c) && c != '+' && c != '-' && c != '.') return false;
  }
  return false;
}

bool parseAbsoluteUrl(std::string_view full, UrlState& out) {
  auto sep = full.find("://");
  if (sep == std::string_view::npos || sep == 0) return false;
  std::string_view scheme = full.substr(0, sep);
  if (!std::isalpha(static_cast<unsigned char>(scheme[0]))) return false;
  out.protocol = toLowerAscii(scheme) + ":";

  std::string_view rest = full.substr(sep + 3);
  size_t hashPos = rest.find('#');
  if (hashPos != std::string_view::npos) {
    std::string_view h = rest.substr(hashPos);
    out.hash = (h.size() > 1) ? std::string(h) : "";
    rest = rest.substr(0, hashPos);
  }
  size_t queryPos = rest.find('?');
  if (queryPos != std::string_view::npos) {
    std::string_view q = rest.substr(queryPos);
    out.search = (q.size() > 1) ? std::string(q) : "";
    rest = rest.substr(0, queryPos);
  }
  size_t pathPos = rest.find('/');
  std::string_view authority = (pathPos == std::string_view::npos) ? rest : rest.substr(0, pathPos);
  std::string_view rawPath = (pathPos == std::string_view::npos) ? "/" : rest.substr(pathPos);

  size_t atPos = authority.rfind('@');
  if (atPos != std::string_view::npos) {
    std::string_view creds = authority.substr(0, atPos);
    authority = authority.substr(atPos + 1);
    size_t colon = creds.find(':');
    if (colon != std::string_view::npos) {
      out.username = std::string(creds.substr(0, colon));
      out.password = std::string(creds.substr(colon + 1));
    } else {
      out.username = std::string(creds);
    }
  }

  if (authority.empty()) return false;
  if (authority.front() == '[') {
    size_t close = authority.find(']');
    if (close == std::string_view::npos) return false;
    out.hostname = toLowerAscii(authority.substr(0, close + 1));
    if (close + 1 < authority.size() && authority[close + 1] == ':') {
      out.port = std::string(authority.substr(close + 2));
    }
  } else {
    size_t colon = authority.rfind(':');
    if (colon != std::string_view::npos) {
      out.hostname = toLowerAscii(authority.substr(0, colon));
      out.port = std::string(authority.substr(colon + 1));
    } else {
      out.hostname = toLowerAscii(authority);
    }
  }

  if (out.port == defaultPortFor(out.protocol)) out.port.clear();
  out.pathname = normalizePath(rawPath);
  return true;
}

bool parseUrlWithBase(std::string_view inputRaw, const UrlState* base, UrlState& out) {
  std::string raw = trimAscii(inputRaw);
  std::string full;
  if (hasSchemePrefix(raw)) {
    full = raw;
  } else {
    if (!base) return false;
    if (raw.starts_with("//")) {
      full = base->protocol + raw;
    } else if (raw.starts_with("/")) {
      full = urlOrigin(*base) + raw;
    } else if (raw.starts_with("?")) {
      full = urlOrigin(*base) + base->pathname + raw;
    } else if (raw.starts_with("#")) {
      full = urlOrigin(*base) + base->pathname + base->search + raw;
    } else {
      size_t slash = base->pathname.rfind('/');
      std::string dir = (slash == std::string::npos) ? "/" : base->pathname.substr(0, slash + 1);
      full = urlOrigin(*base) + dir + raw;
    }
  }
  return parseAbsoluteUrl(full, out);
}

void urlFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<UrlState*>(JS_GetOpaque(val, g_urlClassId));
  std::unique_ptr<UrlState> owned(raw);
  if (owned) {
    if (owned->searchParamsPtr) owned->searchParamsPtr->parentUrl = nullptr;
    JS_FreeValueRT(rt, owned->searchParamsObj);
  }
}

void urlGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* st = static_cast<UrlState*>(JS_GetOpaque(val, g_urlClassId))) {
    JS_MarkValue(rt, st->searchParamsObj, markFunc);
  }
}

UrlState* getUrl(JSContext* ctx, JSValueConst self) {
  return static_cast<UrlState*>(JS_GetOpaque2(ctx, self, g_urlClassId));
}

JSValue urlCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  if (argc < 1) return JS_ThrowTypeError(ctx, "URL constructor requires at least 1 argument");
  std::string input = jsToString(ctx, argv[0]);

  UrlState baseParsed;
  const UrlState* basePtr = nullptr;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    if (auto* existing = static_cast<UrlState*>(JS_GetOpaque(argv[1], g_urlClassId))) {
      basePtr = existing;
    } else {
      std::string baseStr = jsToString(ctx, argv[1]);
      if (!parseAbsoluteUrl(trimAscii(baseStr), baseParsed)) {
        return JS_ThrowTypeError(ctx, "Invalid base URL: %s", baseStr.c_str());
      }
      basePtr = &baseParsed;
    }
  }

  auto st = std::make_unique<UrlState>();
  if (!parseUrlWithBase(input, basePtr, *st)) {
    return JS_ThrowTypeError(ctx, "Invalid URL: %s", input.c_str());
  }

  // Create linked URLSearchParams object.
  ScopedValue uspProto(ctx, JS_GetClassProto(ctx, g_uspClassId));
  ScopedValue uspObj(ctx, JS_NewObjectProtoClass(ctx, uspProto.get(), g_uspClassId));
  auto usp = std::make_unique<UspState>();
  parseQueryString(st->search, usp->entries);
  usp->parentUrl = st.get();
  st->searchParamsPtr = usp.get();
  JS_SetOpaque(uspObj.get(), usp.release());
  st->searchParamsObj = uspObj.release();

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_urlClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  JS_SetOpaque(obj, st.release());
  return obj;
}

JSValue urlGetHref(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  if (!u) return JS_EXCEPTION;
  std::string h = urlHref(*u);
  return JS_NewStringLen(ctx, h.data(), h.size());
}

JSValue urlGetOrigin(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  if (!u) return JS_EXCEPTION;
  std::string o = urlOrigin(*u);
  return JS_NewStringLen(ctx, o.data(), o.size());
}

JSValue urlGetProtocol(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->protocol.data(), u->protocol.size()) : JS_EXCEPTION;
}

JSValue urlGetHost(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  if (!u) return JS_EXCEPTION;
  std::string h = urlHost(*u);
  return JS_NewStringLen(ctx, h.data(), h.size());
}

JSValue urlGetHostname(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->hostname.data(), u->hostname.size()) : JS_EXCEPTION;
}

JSValue urlGetPort(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->port.data(), u->port.size()) : JS_EXCEPTION;
}

JSValue urlGetPathname(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->pathname.data(), u->pathname.size()) : JS_EXCEPTION;
}

JSValue urlSetPathname(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* u = getUrl(ctx, self);
  if (!u || argc < 1) return JS_UNDEFINED;
  u->pathname = normalizePath(jsToString(ctx, argv[0]));
  return JS_UNDEFINED;
}

JSValue urlGetSearch(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->search.data(), u->search.size()) : JS_EXCEPTION;
}

JSValue urlSetSearch(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* u = getUrl(ctx, self);
  if (!u || argc < 1) return JS_UNDEFINED;
  std::string s = jsToString(ctx, argv[0]);
  if (s.empty() || s == "?") {
    u->search.clear();
  } else {
    u->search = s.starts_with("?") ? s : ("?" + s);
  }
  if (u->searchParamsPtr) {
    u->searchParamsPtr->entries.clear();
    parseQueryString(u->search, u->searchParamsPtr->entries);
  }
  return JS_UNDEFINED;
}

JSValue urlGetHash(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->hash.data(), u->hash.size()) : JS_EXCEPTION;
}

JSValue urlSetHash(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* u = getUrl(ctx, self);
  if (!u || argc < 1) return JS_UNDEFINED;
  std::string s = jsToString(ctx, argv[0]);
  if (s.empty() || s == "#") {
    u->hash.clear();
  } else {
    u->hash = s.starts_with("#") ? s : ("#" + s);
  }
  return JS_UNDEFINED;
}

JSValue urlGetUsername(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->username.data(), u->username.size()) : JS_EXCEPTION;
}

JSValue urlGetPassword(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_NewStringLen(ctx, u->password.data(), u->password.size()) : JS_EXCEPTION;
}

JSValue urlGetSearchParams(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* u = getUrl(ctx, self);
  return u ? JS_DupValue(ctx, u->searchParamsObj) : JS_EXCEPTION;
}

JSValue urlCanParse(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) return JS_FALSE;
  UrlState baseParsed;
  const UrlState* basePtr = nullptr;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    if (!parseAbsoluteUrl(trimAscii(jsToString(ctx, argv[1])), baseParsed)) return JS_FALSE;
    basePtr = &baseParsed;
  }
  UrlState parsed;
  return JS_NewBool(ctx, parseUrlWithBase(jsToString(ctx, argv[0]), basePtr, parsed));
}

}  // namespace

bool isUrlSearchParams(JSContext*, JSValueConst val, std::string& encodedOut) {
  if (auto* st = static_cast<UspState*>(JS_GetOpaque(val, g_uspClassId))) {
    encodedOut = serializeParams(st->entries);
    return true;
  }
  return false;
}

void installUrl(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_uspClassId == 0) JS_NewClassID(rt, &g_uspClassId);
  if (g_urlClassId == 0) JS_NewClassID(rt, &g_urlClassId);

  JSClassDef uspDef{};
  uspDef.class_name = "URLSearchParams";
  uspDef.finalizer = uspFinalizer;
  JS_NewClass(rt, g_uspClassId, &uspDef);

  JSClassDef urlDef{};
  urlDef.class_name = "URL";
  urlDef.finalizer = urlFinalizer;
  urlDef.gc_mark = urlGcMark;
  JS_NewClass(rt, g_urlClassId, &urlDef);

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));

  // URLSearchParams
  ScopedValue uspProto(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, uspProto.get(), "append", JS_NewCFunction(ctx, uspAppend, "append", 2));
  JS_SetPropertyStr(ctx, uspProto.get(), "delete", JS_NewCFunction(ctx, uspDelete, "delete", 1));
  JS_SetPropertyStr(ctx, uspProto.get(), "get", JS_NewCFunction(ctx, uspGet, "get", 1));
  JS_SetPropertyStr(ctx, uspProto.get(), "getAll", JS_NewCFunction(ctx, uspGetAll, "getAll", 1));
  JS_SetPropertyStr(ctx, uspProto.get(), "has", JS_NewCFunction(ctx, uspHas, "has", 1));
  JS_SetPropertyStr(ctx, uspProto.get(), "set", JS_NewCFunction(ctx, uspSet, "set", 2));
  JS_SetPropertyStr(ctx, uspProto.get(), "sort", JS_NewCFunction(ctx, uspSort, "sort", 0));
  JS_SetPropertyStr(ctx, uspProto.get(), "forEach", JS_NewCFunction(ctx, uspForEach, "forEach", 1));
  JS_SetPropertyStr(ctx, uspProto.get(), "entries", JS_NewCFunction(ctx, uspEntries, "entries", 0));
  JS_SetPropertyStr(ctx, uspProto.get(), "keys", JS_NewCFunction(ctx, uspKeys, "keys", 0));
  JS_SetPropertyStr(ctx, uspProto.get(), "values", JS_NewCFunction(ctx, uspValues, "values", 0));
  JS_SetPropertyStr(ctx, uspProto.get(), "toString", JS_NewCFunction(ctx, uspToString, "toString", 0));
  defineGetter(ctx, uspProto.get(), "size", uspSize);
  JSAtom iterAtom = symbolAtom(ctx, "iterator");
  JS_SetProperty(ctx, uspProto.get(), iterAtom, JS_NewCFunction(ctx, uspEntries, "[Symbol.iterator]", 0));
  JS_FreeAtom(ctx, iterAtom);
  JS_SetClassProto(ctx, g_uspClassId, uspProto.dup());

  ScopedValue uspCtorFn(ctx, JS_NewCFunction2(ctx, uspCtor, "URLSearchParams", 1,
                                              JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, uspCtorFn.get(), uspProto.get());
  JS_SetPropertyStr(ctx, global.get(), "URLSearchParams", uspCtorFn.release());

  // URL
  ScopedValue urlProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, urlProto.get(), "href", urlGetHref);
  defineGetter(ctx, urlProto.get(), "origin", urlGetOrigin);
  defineGetter(ctx, urlProto.get(), "protocol", urlGetProtocol);
  defineGetter(ctx, urlProto.get(), "host", urlGetHost);
  defineGetter(ctx, urlProto.get(), "hostname", urlGetHostname);
  defineGetter(ctx, urlProto.get(), "port", urlGetPort);
  defineGetterSetter(ctx, urlProto.get(), "pathname", urlGetPathname, urlSetPathname);
  defineGetterSetter(ctx, urlProto.get(), "search", urlGetSearch, urlSetSearch);
  defineGetterSetter(ctx, urlProto.get(), "hash", urlGetHash, urlSetHash);
  defineGetter(ctx, urlProto.get(), "username", urlGetUsername);
  defineGetter(ctx, urlProto.get(), "password", urlGetPassword);
  defineGetter(ctx, urlProto.get(), "searchParams", urlGetSearchParams);
  JS_SetPropertyStr(ctx, urlProto.get(), "toString", JS_NewCFunction(ctx, urlGetHref, "toString", 0));
  JS_SetPropertyStr(ctx, urlProto.get(), "toJSON", JS_NewCFunction(ctx, urlGetHref, "toJSON", 0));
  JS_SetClassProto(ctx, g_urlClassId, urlProto.dup());

  ScopedValue urlCtorFn(ctx, JS_NewCFunction2(ctx, urlCtor, "URL", 2, JS_CFUNC_constructor, 0));
  JS_SetPropertyStr(ctx, urlCtorFn.get(), "canParse", JS_NewCFunction(ctx, urlCanParse, "canParse", 2));
  JS_SetConstructor(ctx, urlCtorFn.get(), urlProto.get());
  JS_SetPropertyStr(ctx, global.get(), "URL", urlCtorFn.release());
}

}  // namespace nodetool::host::web
