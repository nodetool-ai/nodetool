#pragma once

#include <quickjs.h>
#include <string>

namespace nodetool::host::web {

// Installs native C++ URL and URLSearchParams globals on `ctx`.
void installUrl(JSContext* ctx);

// Returns true and writes URL-encoded query string if `val` is a URLSearchParams.
bool isUrlSearchParams(JSContext* ctx, JSValueConst val, std::string& encodedOut);

}  // namespace nodetool::host::web
