#include "web_crypto.h"
#include "qjs_util.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__)
#include <stdlib.h>
#elif defined(__linux__)
#include <sys/random.h>
#endif

namespace nodetool::host::web {
namespace {

bool fillRandomBytes(uint8_t* dst, size_t len) {
  if (len == 0) return true;
#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__)
  arc4random_buf(dst, len);
  return true;
#elif defined(__linux__)
  size_t done = 0;
  while (done < len) {
    ssize_t n = getrandom(dst + done, len - done, 0);
    if (n <= 0) return false;
    done += static_cast<size_t>(n);
  }
  return true;
#else
  return false;
#endif
}

JSValue cryptoGetRandomValues(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "crypto.getRandomValues requires a TypedArray");
  }
  size_t byteOffset = 0;
  size_t byteLen = 0;
  size_t elemSize = 0;
  ScopedValue ab(ctx, JS_GetTypedArrayBuffer(ctx, argv[0], &byteOffset, &byteLen, &elemSize));
  if (JS_IsException(ab.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return JS_ThrowTypeError(ctx, "crypto.getRandomValues argument must be a TypedArray");
  }
  if (byteLen > 65536) {
    return JS_Throw(ctx, makeDOMException(ctx, "QuotaExceededError: max 65536 bytes", "QuotaExceededError"));
  }
  size_t abSz = 0;
  uint8_t* buf = JS_GetArrayBuffer(ctx, &abSz, ab.get());
  if (!buf || byteOffset + byteLen > abSz) {
    return JS_ThrowTypeError(ctx, "Invalid TypedArray buffer");
  }
  if (!fillRandomBytes(buf + byteOffset, byteLen)) {
    return JS_ThrowInternalError(ctx, "OS entropy source failed");
  }
  return JS_DupValue(ctx, argv[0]);
}

JSValue cryptoRandomUuid(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  uint8_t b[16] = {0};
  if (!fillRandomBytes(b, sizeof(b))) {
    return JS_ThrowInternalError(ctx, "OS entropy source failed");
  }
  b[6] = static_cast<uint8_t>((b[6] & 0x0Fu) | 0x40u);
  b[8] = static_cast<uint8_t>((b[8] & 0x3Fu) | 0x80u);
  char out[37];
  std::snprintf(
      out, sizeof(out),
      "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
      b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
      b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
  return JS_NewStringLen(ctx, out, 36);
}

JSValue cryptoTimingSafeEqual(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "crypto.timingSafeEqual requires 2 byte buffers");
  }
  std::vector<uint8_t> a;
  std::vector<uint8_t> b;
  if (!extractBytes(ctx, argv[0], a) || !extractBytes(ctx, argv[1], b)) {
    return JS_ThrowTypeError(ctx, "crypto.timingSafeEqual arguments must be ArrayBufferViews");
  }
  if (a.size() != b.size()) {
    return JS_ThrowRangeError(ctx, "Input buffers must have the same byte length");
  }
  volatile uint8_t diff = 0;
  for (size_t i = 0; i < a.size(); ++i) {
    diff |= static_cast<uint8_t>(a[i] ^ b[i]);
  }
  return JS_NewBool(ctx, diff == 0);
}

}  // namespace

void installCrypto(JSContext* ctx) {
  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  ScopedValue cryptoObj(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, cryptoObj.get(), "getRandomValues",
                    JS_NewCFunction(ctx, cryptoGetRandomValues, "getRandomValues", 1));
  JS_SetPropertyStr(ctx, cryptoObj.get(), "randomUUID",
                    JS_NewCFunction(ctx, cryptoRandomUuid, "randomUUID", 0));
  JS_SetPropertyStr(ctx, cryptoObj.get(), "timingSafeEqual",
                    JS_NewCFunction(ctx, cryptoTimingSafeEqual, "timingSafeEqual", 2));
  JS_SetPropertyStr(ctx, global.get(), "crypto", cryptoObj.release());
}

}  // namespace nodetool::host::web
