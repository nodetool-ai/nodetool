#pragma once

#include <quickjs.h>
#include <cstdint>
#include <functional>

namespace nodetool::host::web {

// Installs native C++ AbortController and AbortSignal globals on `ctx`.
void installAbort(JSContext* ctx);

// Helpers for C++ fetch() to inspect and subscribe to an AbortSignal directly.
bool isAbortSignal(JSContext* ctx, JSValueConst val);
bool isAbortSignalAborted(JSContext* ctx, JSValueConst signalVal);
JSValue getAbortSignalReason(JSContext* ctx, JSValueConst signalVal);

// Registers a C++ callback fired synchronously when `signalVal` aborts.
// Returns a listener id (> 0) for removal, or 0 if not a valid AbortSignal.
uint64_t addNativeAbortListener(JSContext* ctx, JSValueConst signalVal,
                                std::function<void(JSContext*, JSValueConst reason)> cb);
void removeNativeAbortListener(JSContext* ctx, JSValueConst signalVal, uint64_t listenerId);

}  // namespace nodetool::host::web
