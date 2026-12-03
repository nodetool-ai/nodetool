// Internal QuickJS-ng interop for host modules that already bridge two
// QuickJS runtimes directly (such as nested sandbox sessions).
// Keeps js/engine.h completely engine-neutral.
#pragma once

#include "js/engine.h"
#include <quickjs.h>

namespace gr::js {

// Returns the underlying JSContext if `engine` is backed by QuickJS-ng, or nullptr.
JSContext* quickJsContext(Engine& engine);

// Extracts the raw JSValueConst from `value` belonging to `engine`.
// Caller must have verified quickJsContext(engine) != nullptr.
JSValueConst quickJsRawValue(Engine& engine, const Value& value);

// Wraps a newly owned JSValue (taking ownership) into a js::Value for `engine`.
// Caller must have verified quickJsContext(engine) != nullptr.
Value quickJsWrapValue(Engine& engine, JSValue value);

// Zero-copy transfer: if `value` is a mutable full-span Uint8Array or ArrayBuffer
// backed by Engine::adoptBytes, detaches it in `engine` and returns its AdoptedBytes
// ownership. Returns nullptr without modifying `value` otherwise.
std::unique_ptr<AdoptedBytes> quickJsTakeAdoptedBytes(Engine& engine, JSValueConst value);

}  // namespace gr::js
