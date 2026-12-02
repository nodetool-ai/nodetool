#pragma once

#include <quickjs.h>

namespace exp_qjs {

// Installs native C++ TextEncoder and TextDecoder globals on `ctx`.
void installTextEncoding(JSContext* ctx);

}  // namespace exp_qjs
