// Typed QuickJS flag values. The upstream macros use signed bitwise operations.
#pragma once

#include <quickjs.h>

#if JS_PROP_CONFIGURABLE != 1 || JS_PROP_ENUMERABLE != 4 ||                    \
    JS_PROP_GETSET != 16 || JS_PROP_C_W_E != 7 ||                              \
    (JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE) != 3 ||                          \
    (JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) != 17 ||                           \
    JS_EVAL_TYPE_MODULE != 1 ||                                                \
    (JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY) != 33 ||                 \
    JS_EVAL_TYPE_GLOBAL != 0 ||                                                \
    (JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_COMPILE_ONLY) != 32 ||                 \
    JS_READ_OBJ_BYTECODE != 1 || JS_WRITE_OBJ_BYTECODE != 1
#error QuickJS flags changed. Update the typed values below.
#endif

namespace gr::js {
inline constexpr int kQuickJsEnumerableWritableConfigurable = 7;
inline constexpr int kQuickJsWritableConfigurable = 3;
inline constexpr int kQuickJsEnumerableStrings = 17;
inline constexpr unsigned kQuickJsGetSet = 16u;
inline constexpr unsigned kQuickJsConfigurable = 1u;
inline constexpr unsigned kQuickJsEnumerable = 4u;
inline constexpr int kQuickJsModule = 1;
inline constexpr int kQuickJsCompileModule = 33;
inline constexpr int kQuickJsGlobal = 0;
inline constexpr int kQuickJsCompileGlobal = 32;
inline constexpr int kQuickJsReadBytecode = 1;
inline constexpr int kQuickJsWriteBytecode = 1;
} // namespace gr::js
