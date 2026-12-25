// Internal CLI control entry points for GraphRunner. Not part of the public
// embedder API in include/nodetool/graph_runner.h.
#pragma once

#include "nodetool/graph_runner.h"

namespace gr::detail {

// Stops `runner`'s worker thread, rejects/drains all queued requests cleanly,
// runs engine run/context cleanup hooks, and joins the worker without walking
// the QuickJS heap so one-shot non-sanitizer CLI runs can call std::_Exit().
void stopForFastExit(GraphRunner& runner);

}  // namespace gr::detail
