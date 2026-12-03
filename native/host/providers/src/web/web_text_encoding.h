#pragma once

#include <quickjs.h>

namespace nodetool::host::web {

// Installs native C++ TextEncoder and TextDecoder globals on `ctx`.
void installTextEncoding(JSContext* ctx);

}  // namespace nodetool::host::web
