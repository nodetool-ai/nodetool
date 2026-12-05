# Native job core

C++20 runtime primitives for off-worker native host jobs, admission accounting,
serial host resources, and session interrupt bridges. The protocol specification
is [`docs/plans/graph-runner-async-host.md`](../../docs/plans/graph-runner-async-host.md).

This package depends on the C++20 standard library and `Threads::Threads` only:
no JavaScript engine, QuickJS, SQLite, ICU, curl, or GPU code. Everything lives
in namespace `nodetool::jobs`.

[`native/graph-runner`](../graph-runner/README.md) keeps the parts that need an
engine or process state: result converters and settlers, `AsyncRun`,
`RunBinding`, job input snapshots, process lanes
([`src/kernel/host_lanes.h`](../graph-runner/src/kernel/host_lanes.h)), the
destination queue, and every host implementation. Its `gr::Loop` implements
`WakeTarget`.

## CMake targets

`CMakeLists.txt` requires CMake 3.28+, enforces C++20, and sets
`CMAKE_AUTOMOC OFF` so parent Qt builds (such as
[`native/node-editor`](../node-editor/README.md)) do not run moc on these
sources.

| Target | Type | Purpose |
|---|---|---|
| `nodetool_jobs` | `STATIC` | Core library (`src/admission.cpp`, `src/job_core.cpp`, `src/resource_control.cpp`, `src/session_stop.cpp`). Exports `include` and `Threads::Threads`. |
| `nodetool_jobs_test_support` | `INTERFACE` | Exports `tests/resource_test_support.h` (shared by this package and graph-runner's resource, asset-destination, file, and media job tests) and `tests/test_executor.h` (`jobs_test::TestExecutor`, a test-only `JobExecutor` with worker threads and a reaper). |
| `jobs_core_tests` | Executable (`PROJECT_IS_TOP_LEVEL`) | `RunnerTracker`, `RunMailbox`, `SubmittedJob`, `JobDelivery`, `JobExecutor`, and `TestExecutor` contract tests. |
| `jobs_admission_tests` | Executable (`PROJECT_IS_TOP_LEVEL`) | `AdmissionLedger`, limits clamping, reservations, deferral, fairness turns, stall detection, and JS external-byte transfers. |
| `jobs_session_stop_tests` | Executable (`PROJECT_IS_TOP_LEVEL`) | `SessionStopBridge` flags, wakes, `Binding` teardown sync, and idempotent retirement. |
| `jobs_resource_tests` | Executable (`PROJECT_IS_TOP_LEVEL`) | `ResourceControl` state transitions, FIFO ordering, leases, `destroyOn`, and lane shutdown cancellation. |
| `jobs_resource_lane_tests` | Executable (`PROJECT_IS_TOP_LEVEL`, 600 s timeout) | Concurrent `close()` / `abort()` / terminal races, off-worker body destruction, dependency lease ordering, and stop-bridge rebinding. |

`native/graph-runner` and [`native/gpu-preview`](../gpu-preview/README.md) add
this directory with `add_subdirectory` guarded by `if(NOT TARGET nodetool_jobs)`.
`native/node-editor` pulls it in through `graph-runner`.

## Public headers

| Header | Exported types and functions | Design section |
|---|---|---|
| `nodetool/jobs/job_core.h` | `JobPayload`, `RunnerTracker`, `RunnerTracker::Ticket`, `JobOutcome`, `JobResult`, `RunMailbox`, `JobAborted`, `JobDelivery`, `NativeJob`, `makeJob`, `SubmittedJob`, `StopRelay`, `JobExecutor`, `InlineExecutor` | §§4.2, 4.3, 4.10 |
| `nodetool/jobs/wake_target.h` | `WakeTarget` | §4.3 |
| `nodetool/jobs/admission.h` | `kKiB`, `kMiB`, `kGiB`, `AdmissionError`, `checkedAdd`, `checkedMul`, `JobCost`, `ProcessLimits`, `RunnerLimits`, `LedgerUsage`, `AdmissionWaiter`, `AdmissionLedger`, `RunnerAccount`, `RunAccount`, `ExternalCharge`, `Reservation` | §4.7 |
| `nodetool/jobs/resource_control.h` | `ResourceBody`, `ResourceLease`, `ResourceOperationContext`, `ResourceOperation`, `ResourceTestHooks`, `ResourceOptions`, `ResourceControl` | §§4.4, 4.8, 4.9 |
| `nodetool/jobs/session_stop.h` | `SessionStopBridge`, `SessionStopBridge::Binding` | §4.9 |

## Job lifecycle and delivery

- **Native isolation:** `NativeJob` owns native inputs only and must not touch
  JavaScript values, coroutine frames, or the engine. Because `RunMailbox` holds
  only `JobResult` values (`JobOutcome::Kind::Value`, `Error`, or `Stopped`), a
  job can safely outlive its run.
- **Synchronous vs. deferred completion:** `SubmittedJob::execute()` calls
  `NativeJob::start(stop, delivery)`, whose default delegates to `run(stop)`.
  `execute()` destroys the `NativeJob` (releasing input snapshots) before
  delivering the outcome. Jobs that complete asynchronously move `delivery` out
  of `start()`, return `std::nullopt`, and call `JobDelivery::deliver()` later
  from any thread. Destroying an undelivered `JobDelivery` delivers an `Error`
  so live run promises always settle.
- **Refusal and cancellation:** `SubmittedJob::cancel()` destroys the job and
  delivers an outcome (`Stopped` by default). `SubmittedJob::refuse()` delivers
  the outcome without destroying the job so the caller can hand inputs to
  `JobExecutor::disposeUnrun()`. Detached jobs (constructed with a null mailbox,
  such as provider endpoint calls) have no mailbox and receive refusals via
  `NativeJob::refused()`.
- **Destruction order:** `JobResult` declares `ticket` first and `reservation`
  second, so `outcome.payload` is destroyed before the admission charge and
  `RunnerTracker::Ticket` are released. `SubmittedJob::~SubmittedJob()` resets
  `job_` and `mailbox_` before releasing `reservation_` and `ticket_`.
  `RunnerTracker::waitIdle(deadline)` stays blocked until every payload and
  charge for that runner is gone.
- **Executors:** `JobExecutor` defines `submit()`, `discardStopped()`,
  `dispose()`, `disposeUnrun()`, `stopRelay()`, and noexcept `attach()` /
  `detach()` hooks. `InlineExecutor` runs each job synchronously on the calling
  thread while still routing results through `RunMailbox`.

## Admission ledger

`AdmissionLedger` tracks memory and concurrency across three nested accounts in
one transaction: `RunAccount` (one run), `RunnerAccount` (one runner across its
runs), and `AdmissionLedger` (process-wide).

| Scope | Field | Default |
|---|---|---|
| `ProcessLimits` | `bytes` | 4 GiB |
| `ProcessLimits` | `operations` | 256 |
| `ProcessLimits` | `deferredBytes` | 256 MiB |
| `ProcessLimits` | `deferredEntries` | 4096 |
| `ProcessLimits` | `javaScriptBytes` | 4 GiB |
| `RunnerLimits` | `runBytes` | 1 GiB |
| `RunnerLimits` | `runOperations` | 64 |
| `RunnerLimits` | `runDeferredBytes` | 64 MiB |
| `RunnerLimits` | `runDeferredEntries` | 1024 |
| `RunnerLimits` | `javaScriptBytes` | 1 GiB |

`clamped()` replaces `0` or any value above the default with the default;
configuration can only lower limits.

- **Checked sizing:** `checkedAdd`, `checkedMul`, and `JobCost::total()` throw
  `AdmissionError` on `uint64_t` overflow.
- **Reservation stages:** A host function opens a `Reservation` on a
  `RunAccount`, calls `reserveSnapshot()` before copying inputs (or `retain()`
  for guest-released inputs such as provider uploads, later folded into a start
  with `absorb()`), and then calls `admit(cost, Order::Queue | Order::Immediate)`.
- **Deferral, fairness, and stall detection:** Blocked queued starts call
  `defer(cost)`, which verifies deferred caps and head-of-line room so the
  largest waiting operation can still fit once active work drains. Runs waiting
  on process capacity hold monotonic turns (`turns_`) so queued admissions drain
  in turn order. `admit()` throws `AdmissionError` immediately if a queued start
  is blocked when nothing else in the run or ledger can drain.
- **JavaScript handoff:** `Reservation::transferToJavaScript(bytes)` atomically
  charges the runner and process `javaScriptBytes` caps and deducts up to
  `bytes` from the native charge, returning an `ExternalCharge` held until the
  corresponding `ArrayBuffer` is finalized.

## Resource control and session stops

`ResourceControl` serializes operations on a long-lived `ResourceBody` (media
readers, encoders, file handles, staging directories) through two `JobExecutor`
ports: `operations()` for ordinary work and `terminal()` for a final operation
such as encoder finish.

```text
Open --close() / terminal()--> Retiring (accepted ops drain FIFO, terminal last)
Open / Retiring --abort()----> Retiring (queued ops rejected with Stopped, active op signaled)
Retiring --------------------> Retired  (0 queued, not active, 0 leases, 0 holds)
```

- **Exclusive access:** At most one `ResourceOperation` runs at a time on the
  control's backing `lane`. Inside `apply(body, context)`,
  `ResourceOperationContext` exposes `stop()`, 1-based `id()`,
  `precedingFailed()`, and `retireSession(reason)` (which retires the stop
  bridge on return and fails queued operations after the current result is
  delivered).
- **Leases and off-worker destruction:** `lease()` returns a `ResourceLease`
  only while `Open`. When the control reaches `Retired` (or is destroyed early),
  it wraps `body_` and `ResourceOptions::dependencies` in an internal
  `JobPayload` and passes it to `destroyOn` (or `lane` if `destroyOn` is null)
  via `dispose()`. The body is destroyed before its dependency leases are
  released, keeping parent resources such as staging directories alive until
  their readers are gone.
- **Session stop bridge:** A `ResourceBody` wrapping a C/library session with an
  interrupt callback owns a `SessionStopBridge` and returns it from
  `stopBridge()`. `ResourceOperation::run()` creates a
  `SessionStopBridge::Binding` around `apply()`, binding the operation's
  `std::stop_token` to `operationStopped`. `retire()` permanently sets
  `sessionStopped`. `SessionStopBridge::interrupt(void*)` matches FFmpeg's
  `AVIOInterruptCB` signature and returns `1` when `stopped()` holds, else `0`.

## Ownership, threading, and lock order

- **`RunMailbox` and `WakeTarget`:** A `RunMailbox` holds a borrowed
  `WakeTarget` until `close()`. `deliver()` and `wake()` call
  `WakeTarget::wake()` while holding the mailbox mutex so `close()` cannot drop
  the target during the call. Lock order is mailbox mutex, then the target's own
  mutex. A `WakeTarget` must not call into the mailbox from `wake()`, and must
  not take a lock that is held while a mailbox method is called. Once closed,
  `deliver()` destroys late results on the calling thread after unlocking;
  `close()` returns waiting results so the worker can hand them to
  `JobExecutor::dispose()` off-thread.
- **`AdmissionLedger` leaf lock:** One `mutex_` per ledger guards every counter
  on the ledger and all accounts, reservations, and external charges opened on
  it. It is a leaf lock: no other lock is acquired under it, and
  `AdmissionWaiter::admissionChanged()` runs on the releasing thread only after
  the mutex is unlocked.
- **`ResourceControl` lock isolation:** One mutex per control, never nested
  across controls. Lane submissions, refusals, disposals, `StopRelay::relay()`,
  `SessionStopBridge::retire()`, body destruction, and dependency lease releases
  all happen after unlocking. `abort()` never runs an operation's stop callbacks
  on the aborting thread: a running operation is signaled via
  `lane_.stopRelay()`, and an active operation that has not entered `apply()`
  yet requests its own stop on its lane thread before registering callbacks.
- **`JobExecutor` attachment lifetime:** `ResourceControl` calls `attach()` on
  `lane` and `destroyOn` at creation and `detach()` in its destructor; runs
  attaching to `operations()` or `terminal()` keep the control alive until they
  detach. Every `JobExecutor` must outlive all attachments (pool lanes and
  `TestExecutor` abort if destroyed while attached).
- **`SessionStopBridge` lifetime:** Destroy the library context holding the
  interrupt pointer before destroying the `SessionStopBridge`. Never destroy the
  bridge while a `Binding` exists (asserted in debug builds). `Binding::~Binding()`
  destroys the `std::stop_callback` first, waiting for any concurrent callback,
  before clearing `operationStopped` and `activeOperation`. The optional `Wake`
  callback runs on the stopping or retiring thread and must only issue a
  non-blocking wake.

## Minimal usage

```cpp
#include "nodetool/jobs/job_core.h"

#include <memory>
#include <stop_token>
#include <string>

struct Greeting : nodetool::jobs::JobPayload {
  std::string text;
};

struct NoopWake final : nodetool::jobs::WakeTarget {
  void wake() override {}
};

void example() {
  using namespace nodetool::jobs;
  NoopWake wake;
  auto mailbox = std::make_shared<RunMailbox>(wake);
  auto tracker = std::make_shared<RunnerTracker>();
  std::stop_source stop;
  InlineExecutor executor;

  auto job = makeJob([](std::stop_token) {
    auto out = std::make_unique<Greeting>();
    out->text = "ready";
    return JobOutcome::value(std::move(out));
  });

  executor.submit(SubmittedJob(/*id=*/1, std::move(job), mailbox,
                               stop.get_token(), tracker->acquire(/*run=*/1)));

  if (auto result = mailbox->take()) {
    // Convert result->outcome.payload on the owning thread.
  }
  executor.dispose(mailbox->close());
}
```

## Build and test

```bash
cmake -S native/jobs -B native/jobs/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/jobs/build -j
ctest --test-dir native/jobs/build --output-on-failure
```

The test executables build only when `native/jobs` is the top-level CMake
project. Every test binary honors `JOBS_TEST_ONLY=<testName>` to run a single
case:

```bash
JOBS_TEST_ONLY=mailboxDeliverCloseRaces ./native/jobs/build/jobs_core_tests
```

`npm run test:affected:native` treats changes under `native/jobs` as changes to
`graph-runner` and `node-editor` (and downstream projects that depend on them
transitively), since their builds compile this library.

## Related

- [`docs/plans/graph-runner-async-host.md`](../../docs/plans/graph-runner-async-host.md) — async host protocol, admission accounting, and resource retirement design
- [`native/graph-runner/README.md`](../graph-runner/README.md) — JS engine integration, process lanes (`src/kernel/host_lanes.h`), and host implementations
- [`native/gpu-preview/README.md`](../gpu-preview/README.md) — GPU preview consumer that links `nodetool_jobs`
- [`native/node-editor/README.md`](../node-editor/README.md) — desktop editor that builds `nodetool_jobs` via `graph-runner`
- [`native/AGENTS.md`](../AGENTS.md) — C++ ownership and threading rules for `native/`
