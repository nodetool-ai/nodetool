#pragma once

#include <quickjs.h>
#include <string>

namespace exp_qjs {

// Installs native C++ URL and URLSearchParams globals on `ctx`.
void installUrl(JSContext* ctx);

// Returns true and writes URL-encoded query string if `val` is a URLSearchParams.
bool isUrlSearchParams(JSContext* ctx, JSValueConst val, std::string& encodedOut);

}  // namespace exp_qjs
