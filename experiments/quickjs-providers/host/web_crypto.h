#pragma once

#include <quickjs.h>

namespace exp_qjs {

// Installs native C++ globalThis.crypto (getRandomValues, randomUUID,
// timingSafeEqual) on `ctx`.
void installCrypto(JSContext* ctx);

}  // namespace exp_qjs
