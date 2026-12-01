#include "quickjs.c" // NOLINT(bugprone-suspicious-include)

void JS_ResetInterruptCounter(JSContext *ctx) {
  if (ctx != NULL) {
    ctx->interrupt_counter = JS_INTERRUPT_COUNTER_INIT;
  }
}
