#pragma once

#include <quickjs.h>

namespace nodetool::host::web {

// Installs native C++ globalThis.crypto (getRandomValues, randomUUID,
// timingSafeEqual) on `ctx`.
void installCrypto(JSContext* ctx);

}  // namespace nodetool::host::web
