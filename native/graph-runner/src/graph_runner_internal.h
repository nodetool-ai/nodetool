// Internal CLI and test control entry points for GraphRunner. Not part of the
// public embedder API in include/nodetool/graph_runner.h.
#pragma once

#include "nodetool/graph_runner.h"

#include <functional>

namespace gr {
namespace js {
class Engine;
}
class Guest;
}  // namespace gr

namespace gr::detail {

// Stops `runner`'s worker thread, drains all already-accepted priority tasks
// (with null engine/guest), service calls (with Stopped), and queued jobs
// (with cancelled), destroys both `spare` and `context` on the worker thread,
// and joins the worker. Safe to return to normal C++ ~GraphRunner() destruction.
void stopAndDrain(GraphRunner& runner);

// Stops `runner`'s worker thread for one-shot non-sanitizer CLI exit: drains
// all accepted queues, runs engine run/context resource cleanup hooks on the
// worker without walking the QuickJS heap, joins the worker, executes
// `beforeExit` (e.g., sidecar/daemon/lane shutdown and stream flush), and
// terminates the process via std::_Exit(exitCode). Never returns to C++
// stack unwinding so QuickJS teardown can never execute on the wrong thread.
[[noreturn]] void stopAndProcessExit(GraphRunner& runner,
                                     std::function<void()> beforeExit,
                                     int exitCode);

// Test seam: schedules a priority task through the runner's LiveRunnerHost
// queue so tests can verify priority-work draining during shutdown.
bool schedulePriorityTaskForTest(GraphRunner& runner,
                                 std::function<void(js::Engine*, Guest*)> fn);

// Test seam: installs a callback invoked on the worker thread at the start of
// GraphRunner::Impl::dispatchOnePriorityTask() — strictly after Loop::run()'s
// final cancellation check and before acquiring Impl::mutex to dequeue from
// priorityWork (ASTRA-R4-GR-13). Pass an empty function to clear.
void setBeforePriorityDispatchHookForTest(GraphRunner& runner,
                                          std::function<void()> hook);

// Test seam: returns whether shutdown has set Impl::stopping under Impl::mutex.
bool isStoppingForTest(const GraphRunner& runner);

}  // namespace gr::detail
