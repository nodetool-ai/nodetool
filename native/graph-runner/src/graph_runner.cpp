#include "nodetool/graph_runner.h"
#include "graph_runner_internal.h"

#include "host/capabilities.h"
#include "host/model_call_grants.h"
#include "host/provider_job_grants.h"
#include "js/engine.h"
#include "kernel/actor.h"
#include "kernel/async_jobs.h"
#include "kernel/cancel_state.h"
#include "kernel/guest.h"
#include "kernel/host_lanes.h"
#include "kernel/normalize.h"
#include "kernel/public_supervisor.h"
#include "kernel/run_control.h"
#include "kernel/runner.h"
#include "kernel/task.h"
#include "live_session_internal.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <map>
#include <mutex>
#include <set>
#include <thread>

#if !defined(_WIN32)
#include <cerrno>
#include <fcntl.h>
#include <pthread.h>
#include <sys/stat.h>
#include <unistd.h>
#else
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

using nodetool::jobs::AdmissionLedger;

namespace gr {
namespace {

using Clock = std::chrono::steady_clock;

#if defined(_WIN32)
std::filesystem::path utf8Path(const std::string& utf8) {
  if (utf8.empty()) return {};
  const int needed = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  if (needed <= 0) return std::filesystem::path(utf8);
  std::wstring wide(static_cast<std::size_t>(needed), L'\0');
  (void)MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), wide.data(), needed);
  return std::filesystem::path(std::move(wide));
}

std::string pathToUtf8(const std::filesystem::path& path) {
  const std::wstring wide = path.wstring();
  if (wide.empty()) return {};
  const int needed =
      WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
  if (needed <= 0) return {};
  std::string out(static_cast<std::size_t>(needed), '\0');
  (void)WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), needed, nullptr, nullptr);
  return out;
}

std::filesystem::path bundleAssetsPathFor(const std::string& bundlePath) {
  const std::filesystem::path p = utf8Path(bundlePath);
  return p.parent_path() / (p.stem().wstring() + L".assets");
}
#else
std::filesystem::path utf8Path(const std::string& utf8) { return std::filesystem::path(utf8); }
std::string pathToUtf8(const std::filesystem::path& path) { return path.string(); }
std::filesystem::path bundleAssetsPathFor(const std::string& bundlePath) {
  const std::filesystem::path p(bundlePath);
  return p.parent_path() / (p.stem().string() + ".assets");
}
#endif

const char* kLog = "graph-runner";

// Runs `body` on a new thread with a stack of `bytes` and waits for it. The
// calling thread only waits. Without pthreads the body runs on the caller.
void runWithStack(size_t bytes, const std::function<void()>& body) {
#if defined(_WIN32)
  (void)bytes;
  body();
#else
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, bytes);
  pthread_t thread;
  auto entry = [](void* arg) -> void* {
    (*static_cast<const std::function<void()>*>(arg))();
    return nullptr;
  };
  const bool started = pthread_create(&thread, &attr, entry, const_cast<std::function<void()>*>(&body)) == 0;
  pthread_attr_destroy(&attr);
  if (started) pthread_join(thread, nullptr);
  else body();
#endif
}

// The runner's account on the embedder's ledger, or on a private ledger with
// the default limits, which the account keeps alive.
std::shared_ptr<nodetool::jobs::RunnerAccount> openRunnerAccount(const HostOptions& options) {
  const HostJobLimits& limits = options.hostJobLimits;
  nodetool::jobs::RunnerLimits runner;
  runner.runBytes = limits.runBytes;
  runner.runOperations = limits.runOperations;
  runner.javaScriptBytes = limits.runnerJavaScriptBytes;
  runner.runDeferredBytes = 0;
  runner.runDeferredEntries = 0;
  const auto ledger = options.admissionLedger ? options.admissionLedger : std::make_shared<AdmissionLedger>();
  return ledger->openRunner(runner);
}
// A cancelled run gets this long to unwind before running JavaScript is
// interrupted. Cancellation normally lands at the next kernel step.
constexpr auto kCancelGrace = std::chrono::milliseconds(500);
// A spare context loads only after the queue stays empty this long. A job
// sent right after a load or a run then starts at once instead of waiting
// for the whole spare load.
constexpr auto kSpareIdleDelay = std::chrono::milliseconds(1000);
// Service calls that leave the heap 1.25 times its collected size start a
// collection only after the queue stays empty this long.
constexpr auto kCollectIdleDelay = std::chrono::milliseconds(100);
// Types the guest has but the kernel rejects (README: what A1 does not
// support). Controlled node classes are excluded at load time.
const std::set<std::string> kRejectedTypes = {};

// One live property change on its way from updateNodeProperties() to the
// worker. A plain value: the caller thread builds it and the worker takes
// it out of Impl::liveUpdates (or Job::pendingUpdates while queued).
struct LiveUpdate {
  std::string nodeId;
  Json properties;
};

// native-rules #9: shared by caller and worker thread, no affinity comment
struct Job {
  std::string id;
  std::string workflowId;
  std::string graph;
  std::string params;
  std::string triggerEvent;
  GraphRunner::MessageHandler handler;
  SlotWriteHandler slotWriteHandler;
  std::atomic<bool> cancelRequested{false};
  // Set before the terminal job_update reaches the handler.
  std::atomic<bool> finished{false};
  // The CancelState generation of the run. Guarded by Impl::mutex.
  uint64_t generation = 0;
  // Property updates queued for this job before it becomes `Impl::active`
  // (ASTRA-F-CPP-4). Guarded by Impl::mutex.
  std::deque<LiveUpdate> pendingUpdates;
};

// One service call outside a workflow job, handed from a caller thread to the
// worker thread.
//
// Ownership: uniquely owned by Impl::serviceQueue while queued, then moved to a
// local std::unique_ptr in Impl::work() while running. Impl::activeCall holds a
// non-owning pointer guarded by Impl::mutex, cleared before destruction.
//
// Thread affinity: `id`, `service`, `requestJson`, and `handler` are written on
// the caller thread before handoff and read on the worker thread.
// `cancelRequested` and `finished` are atomic. `generation` is guarded by
// Impl::mutex.
struct ServiceCall {
  uint64_t id = 0;
  std::string service;
  std::string requestJson;
  GraphRunner::ServiceCallHandler handler;
  std::atomic<bool> cancelRequested{false};
  std::atomic<bool> finished{false};
  uint64_t generation = 0;
};

// Converts a guest service return value to a JSON string. Strings are returned
// verbatim (expected to already be JSON); undefined becomes "null"; other
// values are serialized with JSON.stringify().
std::string stringifyServiceValue(js::Engine& engine, const js::Value& value) {
  if (engine.isUndefined(value)) return "null";
  if (engine.isString(value)) return engine.toString(value);
  const js::Value jsonObj = engine.get(engine.global(), "JSON");
  const js::Value stringifyFn = engine.get(jsonObj, "stringify");
  const js::Value text = engine.call(stringifyFn, jsonObj, {value});
  return engine.isUndefined(text) ? std::string("null") : engine.toString(text);
}

// Extracts `{errorCode, errorMessage}` from a thrown or rejected JS error value.
std::pair<std::string, std::string> extractServiceError(js::Engine& engine, const js::Value& value) {
  std::string code = "service_error";
  std::string message;
  if (engine.isObject(value)) {
    try {
      const js::Value codeVal = engine.get(value, "code");
      if (engine.isString(codeVal)) {
        const std::string c = engine.toString(codeVal);
        if (!c.empty()) code = c;
      }
    } catch (const std::exception& e) {
      logLine("WARN", kLog, std::string("failed to read service error code: ") + e.what());
    }
    try {
      const js::Value msgVal = engine.get(value, "message");
      if (!engine.isUndefined(msgVal) && !engine.isNull(msgVal)) {
        message = engine.toString(msgVal);
      }
    } catch (const std::exception& e) {
      logLine("WARN", kLog, std::string("failed to read service error message: ") + e.what());
    }
  }
  if (message.empty()) {
    try {
      message = engine.toString(value);
    } catch (const std::exception&) {
      message = "Guest service call failed";
    }
  }
  return {std::move(code), std::move(message)};
}

void deliverServiceCall(ServiceCall& call, ServiceCallResult result) {
  call.finished = true;
  if (!call.handler) return;
  try {
    call.handler(std::move(result));
  } catch (const std::exception& e) {
    // A caller callback failure must not terminate the worker.
    logLine("WARN", kLog, std::string("service call handler threw: ") + e.what());
  } catch (...) {
    logLine("WARN", kLog, "service call handler threw an unknown exception");
  }
}

// One loaded engine with its guest. Members are destroyed in reverse order,
// so the service invoker, catalog and guest release their engine values first.
struct Context {
  // Pending timers hold engine values, so they go before the engine does.
  ~Context() { Loop::current().clearTimers(); }

  std::unique_ptr<js::Engine> engine;
  std::unique_ptr<Guest> guest;
  std::unique_ptr<GuestCatalog> catalog;
  js::Value serviceInvoker;
};

Json jobUpdate(const Job& job, const char* status, const std::string& error) {
  Json msg = Json::object();
  msg["type"] = "job_update";
  msg["status"] = status;
  msg["job_id"] = job.id;
  msg["workflow_id"] = job.workflowId;
  if (!error.empty()) msg["error"] = error;
  return msg;
}

// The job summary the server sends after the kernel's terminal job_update
// (JobExecution._streamJobMessagesInner in packages/websocket): the run's
// status and error with RunResult.outputs.
Json jobSummary(const Job& job, const Json& terminal, const Json& outputs) {
  Json msg = Json::object();
  msg["type"] = "job_update";
  msg["status"] = terminal.value("status", std::string());
  msg["job_id"] = job.id;
  msg["workflow_id"] = job.workflowId;
  if (terminal.contains("error") && terminal["error"].is_string()) msg["error"] = terminal["error"];
  msg["result"] = Json{{"outputs", outputs}};
  return msg;
}

bool isTerminal(const Json& msg) {
  if (msg.value("type", std::string()) != "job_update") return false;
  const std::string status = msg.value("status", std::string());
  return status == "completed" || status == "failed" || status == "cancelled";
}

double msSince(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

// The identity of the run in progress, which the provider job grants stamp
// on every job and upload. Empty between runs.
//
// Thread affinity: thread-safe, `mutex_` guards `run_`. The worker sets it
// and the grants read it, both on the worker.
class CurrentRun {
public:
  void set(host::RunIdentity run) {
    std::lock_guard lock(mutex_);
    run_ = std::move(run);
  }
  host::RunIdentity get() const {
    std::lock_guard lock(mutex_);
    return run_;
  }

private:
  mutable std::mutex mutex_;
  host::RunIdentity run_;
};

}  // namespace

// Thread affinity: thread-safe. `mutex` guards queues, active pointers,
// lifecycle flags, and load state; `retiredThreadsMutex` guards
// `retiredThreads`; atomics guard fast-path pending flags and counters.
// `bundle`, `context`, `spare`, `interrupted`, `processingMessage`,
// `executionState`, `callsSinceCollect`, `collectedEngine`, and
// `collectedHeapBytes` are owned and accessed on the worker thread only.
struct GraphRunner::Impl final : detail::LiveRunnerHost {
  Impl(std::string path, HostOptions hostOptions)
      : bundlePath(std::move(path)),
        options(std::move(hostOptions)),
        lanes(options.inlineHostJobs
                  ? HostLanes::inlined()
                  : processHostLanes({options.cpuThreads, options.ioThreads, options.networkThreads})),
        account(openRunnerAccount(options)) {
    // native-rules #12: lambda captures raw this and runs on the worker thread
    // The worker runs on a thread with an explicit stack, so the JS stack
    // limit (js::kWorkerStackBytes minus C++ headroom) is reached first.
    worker = std::thread([this] { runWithStack(js::kWorkerStackBytes, [this] { work(); }); });
  }

  void work();
  // Loads a context. A spare one (PT8) is kept in `spare` without touching
  // the published state, and a later load() adopts it at once.
  void load(bool asSpare = false);
  void runJob(Job& job);
  void runServiceCall(ServiceCall& call);
  // Worker thread only: whether service calls grew the heap past the bound
  // since the last collection, and the collection itself.
  bool wantsIdleCollect();
  void collectWhenIdle();
  bool isStopping() const;
  bool interruptRequested();
  bool cancelJobById(const std::string& jobId);
  void dispatchOnePriorityTask();

  // detail::LiveRunnerHost
  const HostOptions& hostOptions() const override { return options; }
  bool scheduleWorkerTask(std::function<void(js::Engine*, Guest*)> fn) override {
    if (!fn) return false;
    {
      std::lock_guard lock(mutex);
      if (stopping) return false;
      priorityWork.push_back(std::move(fn));
      priorityWorkPending.store(true, std::memory_order_release);
      if (workerLoop) workerLoop->wake();
    }
    changed.notify_all();
    return true;
  }
  void submitBatchJob(std::string jobId, std::string workflowId, std::string graphJson,
                      SlotWriteHandler slotWriteHandler, GraphRunner::MessageHandler onMessage) override {
    auto job = std::make_shared<Job>();
    job->id = std::move(jobId);
    job->workflowId = std::move(workflowId);
    job->graph = std::move(graphJson);
    job->slotWriteHandler = std::move(slotWriteHandler);
    job->handler = std::move(onMessage);
    std::shared_ptr<Job> rejected;
    {
      std::lock_guard lock(mutex);
      if (stopping) {
        rejected = std::move(job);
      } else {
        queue.push_back(std::move(job));
      }
    }
    if (rejected) {
      rejected->cancelRequested = true;
      rejected->finished = true;
      if (rejected->handler) {
        try {
          rejected->handler(dumpWire(jobUpdate(*rejected, "cancelled", ""), Json::error_handler_t::replace), true);
        } catch (const std::exception& e) {
          logLine("WARN", kLog, std::string("stopped batch submit handler threw: ") + e.what());
        } catch (...) {
          logLine("WARN", kLog, "stopped batch submit handler threw an unknown exception");
        }
      }
      return;
    }
    changed.notify_all();
  }
  bool cancelBatchJob(const std::string& jobId) override { return cancelJobById(jobId); }
  uint64_t nextLiveSessionSeq() override { return nextLiveSessionId.fetch_add(1, std::memory_order_relaxed); }
  void registerLiveSession() override {
    reapRetiredThreads();
    activeLiveSessions.fetch_add(1, std::memory_order_acq_rel);
  }
  void unregisterLiveSession() override { activeLiveSessions.fetch_sub(1, std::memory_order_acq_rel); }
  void retireFinishedThread(std::jthread thread,
                            std::shared_ptr<std::atomic<bool>> finished) override {
    reapRetiredThreads();
    if (!thread.joinable()) return;
    std::lock_guard lock(retiredThreadsMutex);
    retiredThreads.push_back({std::move(thread), std::move(finished)});
  }
  // AC4_1/SC4_1: reap already-finished retired delivery threads non-blockingly
  // on subsequent opens/retirements so long-lived runners do not accumulate them.
  void reapRetiredThreads() {
    std::vector<std::jthread> ready;
    {
      std::lock_guard lock(retiredThreadsMutex);
      const auto selfId = std::this_thread::get_id();
      for (auto it = retiredThreads.begin(); it != retiredThreads.end();) {
        if (it->finished && it->finished->load(std::memory_order_acquire) &&
            it->thread.get_id() != selfId) {
          ready.push_back(std::move(it->thread));
          it = retiredThreads.erase(it);
        } else {
          ++it;
        }
      }
    }
    for (auto& t : ready) {
      if (t.joinable()) t.join();
    }
  }

  const std::string bundlePath;
  const HostOptions options;

  mutable std::mutex mutex;
  mutable std::condition_variable changed;
  // native-rules #1: Job shared by caller and worker, no comment explains why unique fails
  std::deque<std::shared_ptr<Job>> queue;
  std::shared_ptr<Job> active;
  // Queued service calls outside workflow jobs. Guarded by `mutex`.
  std::deque<std::unique_ptr<ServiceCall>> serviceQueue;
  // Non-owning pointer to the currently executing ServiceCall owned by work().
  // Guarded by `mutex`, cleared before the local unique_ptr is destroyed.
  ServiceCall* activeCall = nullptr;
  // Monotonic id source for callAsync(). Guarded by `mutex`.
  uint64_t nextCallId = 1;
  // Live property changes for `active`, in arrival order: queued by
  // updateNodeProperties() on any thread, taken by the worker, and dropped
  // when the run ends. Guarded by `mutex`.
  std::deque<LiveUpdate> liveUpdates;
  // Mirrors !liveUpdates.empty(), so the worker's loop reads it without the
  // lock on every idle turn. Written under `mutex`.
  std::atomic<bool> liveUpdatesPending{false};
  // High-priority worker tasks (e.g. LiveSession WP16 compiler calls, RT-F45)
  // dispatched between actor steps on Loop::run and ahead of queued batch jobs.
  // Guarded by `mutex`.
  std::deque<std::function<void(js::Engine*, Guest*)>> priorityWork;
  std::atomic<bool> priorityWorkPending{false};
  // Test-only synchronization hook invoked on the worker thread at entry to
  // dispatchOnePriorityTask(), strictly after Loop::run()'s final cancellation
  // check and before dequeuing priorityWork. Guarded by `mutex`.
  std::function<void()> beforePriorityDispatchHook;
  std::atomic<size_t> activeLiveSessions{0};
  std::atomic<uint64_t> nextLiveSessionId{1};
  struct RetiredThread {
    std::jthread thread;
    // Shared with MessageDispatcher::runLoop() so reapRetiredThreads() only
    // joins threads that have already completed without blocking.
    std::shared_ptr<std::atomic<bool>> finished;
  };
  std::mutex retiredThreadsMutex;
  std::vector<RetiredThread> retiredThreads;
  bool stopping = false;
  // Set ONLY by gr::detail::stopAndProcessExit() (which is [[noreturn]] and
  // calls std::_Exit() immediately after joining the worker): skips walking
  // the QuickJS heap while still draining all queued callbacks and running
  // host resource cleanup hooks on the worker.
  bool fastExitRequested = false;
  bool loadFinished = false;
  bool isReady = false;
  std::string error;
  std::set<std::string> runnable;
  // Node types the guest has but whose code reaches an export the native
  // runner lacks (the guest's `requires` flag), with the reason.
  std::map<std::string, std::string> unavailable;
  int loads = 0;
  // Collections after service calls. Guarded by `mutex`.
  int idleCollections = 0;
  // Worker thread only. A service call ran since the last idle collection.
  bool callsSinceCollect = false;
  // Worker thread only. The heap after the last collection of
  // `collectedEngine`, which is compared by address only.
  const js::Engine* collectedEngine = nullptr;
  size_t collectedHeapBytes = 0;
  // The worker thread's loop while the worker runs. cancel() and teardown
  // wake it when it sleeps until a timer is due.
  Loop* workerLoop = nullptr;
  // The thread actually executing work() (may differ from worker.get_id() when
  // runWithStack spawns a pthread with an explicit stack). Guarded by `mutex`.
  std::thread::id workThreadId;

  // Cancellation of the running job, read by the loop and by the engine's
  // interrupt handler on the worker thread.
  CancelState cancelState;
  // Every native job of this runner, across runs. Jobs share it.
  std::shared_ptr<nodetool::jobs::RunnerTracker> tracker = std::make_shared<nodetool::jobs::RunnerTracker>();
  // Shared with the provider job grants, which the engine's context and
  // every asynchronous call still retained hold, possibly past the runner.
  const std::shared_ptr<CurrentRun> currentRun = std::make_shared<CurrentRun>();
  // The process lanes, or the worker itself with inlineHostJobs. They
  // outlive the runner.
  const std::shared_ptr<HostLanes> lanes;
  // The runner's admission account on the process ledger. Each run opens
  // its own run account under it. Shared with the runs' reservations and
  // JavaScript buffers, which can outlive the runner.
  const std::shared_ptr<nodetool::jobs::RunnerAccount> account;

  // Worker thread only.
  std::vector<uint8_t> bundle;
  std::unique_ptr<Context> context;
  // A loaded context that waits for the current one to be discarded. Built
  // while the queue is empty, so a run after a discard starts without a load.
  std::unique_ptr<Context> spare;
  bool interrupted = false;
  std::function<void(const Json&)> processingMessage;
  std::shared_ptr<ExecutionState> executionState;
  std::thread worker;
};

bool GraphRunner::Impl::isStopping() const {
  std::lock_guard lock(mutex);
  return stopping;
}

bool GraphRunner::Impl::interruptRequested() {
  const bool now = cancelState.interruptDue();
  if (now) interrupted = true;
  return now;
}

void GraphRunner::Impl::load(bool asSpare) {
  const auto start = Clock::now();
  if (!asSpare && spare) {
    context = std::move(spare);
    logLine("INFO", kLog, "replaced the discarded context with the spare in " + std::to_string(msSince(start)) + " ms");
    {
      std::lock_guard lock(mutex);
      loadFinished = true;
      isReady = true;
      error.clear();
      ++loads;
    }
    changed.notify_all();
    return;
  }
  auto next = std::make_unique<Context>();
  std::set<std::string> types;
  std::map<std::string, std::string> missing;
  std::string failure;
  double guestMs = 0;
  double readMs = 0;
  double catalogMs = 0;
  double firstNodeMs = 0;
  try {
    if (bundle.empty()) {
#ifndef _WIN32
      // Open non-blocking and verify S_ISREG on the same descriptor so a FIFO
      // swapped in after startup checks cannot block the worker thread forever
      // and defeat POSIX SIGTERM handling (ASTRA-R2-GR-18).
      const int fd = ::open(bundlePath.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC);
      if (fd < 0) throw std::runtime_error("cannot read guest bundle " + bundlePath);
      // RAII owner for the bundle file descriptor. Thread affinity: worker only.
      struct BundleFdGuard {
        int fd = -1;
        explicit BundleFdGuard(int descriptor) noexcept : fd(descriptor) {}
        BundleFdGuard(const BundleFdGuard&) = delete;
        BundleFdGuard& operator=(const BundleFdGuard&) = delete;
        BundleFdGuard(BundleFdGuard&&) = delete;
        BundleFdGuard& operator=(BundleFdGuard&&) = delete;
        ~BundleFdGuard() noexcept {
          if (fd >= 0) (void)::close(fd);
        }
      } fdGuard(fd);
      struct stat st {};
      if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        throw std::runtime_error("guest bundle must be a regular file: " + bundlePath);
      }
      if (st.st_size < 0) {
        throw std::runtime_error("cannot read guest bundle " + bundlePath);
      }
      const auto size = static_cast<size_t>(st.st_size);
      bundle.resize(size);
      size_t off = 0;
      while (off < size) {
        const ssize_t n = ::read(fd, bundle.data() + off, size - off);
        if (n < 0) {
          if (errno == EINTR) continue;
          throw std::runtime_error("cannot read guest bundle " + bundlePath);
        }
        if (n == 0) {
          bundle.resize(off);
          break;
        }
        off += static_cast<size_t>(n);
      }
#else
      std::error_code ec;
      const auto fsPath = utf8Path(bundlePath);
      if (!std::filesystem::is_regular_file(fsPath, ec) || ec) {
        throw std::runtime_error("guest bundle must be a regular file: " + bundlePath);
      }
      std::ifstream in(fsPath, std::ios::binary | std::ios::ate);
      if (!in) throw std::runtime_error("cannot read guest bundle " + bundlePath);
      bundle.resize(static_cast<size_t>(in.tellg()));
      in.seekg(0);
      in.read(reinterpret_cast<char*>(bundle.data()), static_cast<std::streamsize>(bundle.size()));
      if (!in) throw std::runtime_error("cannot read guest bundle " + bundlePath);
#endif
    }
    readMs = msSince(start);
    if (!executionState && (options.durableInboxes || !options.cacheNodeTypes.empty())) {
      executionState = std::make_shared<ExecutionState>(options.executionStateDirectory);
    }
    next->engine = js::createQuickJsEngine();
    if (options.javaScriptHeapBytes) next->engine->setMemoryLimit(options.javaScriptHeapBytes);
    // native-rules #12: lambda captures raw this and is stored in the engine, runs later
    next->engine->setInterruptHandler([this] { return interruptRequested(); });
    // The runner serves "message" itself, synchronously.
    if (options.context.asyncOperations.contains("message")) {
      throw std::runtime_error("The context operation 'message' cannot be asynchronous");
    }
    auto guestOptions = options;
    const auto messageObserver = options.context.operations.find("message");
    const host::ContextOptions::Callback observer = messageObserver == options.context.operations.end()
      ? host::ContextOptions::Callback{} : messageObserver->second;
    // native-rules #12: lambda captures raw this and is stored in guest options, runs later
    guestOptions.context.operations["message"] = [this, observer](const std::string& text) {
      if (observer) { try { observer(text); } catch (...) {} }
      if (processingMessage) processingMessage(Json::parse(text));
      return std::string("null");
    };
    host::grantProviderJobs(options, guestOptions.context, [run = currentRun] { return run->get(); });
    host::grantModelCall(options, guestOptions.context);
    const auto grantedCancellation = options.context.cancelled;
    // native-rules #12: lambda captures raw this and is stored in guest options, runs later
    guestOptions.context.cancelled = [this, grantedCancellation] {
      return cancelState.cancelled() || (grantedCancellation && grantedCancellation());
    };
    next->guest = std::make_unique<Guest>(*next->engine, std::move(guestOptions));
    // native-rules #12: lambda captures raw this and is stored in the guest, runs later
    const auto guestStart = Clock::now();
    next->guest->load(bundle, bundlePath, [this] { return cancelState.snapshot().immediate; });
    guestMs = msSince(guestStart);
    const auto catalogStart = Clock::now();
    next->catalog = std::make_unique<GuestCatalog>(*next->guest);
    const bool providersGranted = [](const HostOptions& opts) {
      if (opts.fakeProviders || opts.providerJobs) return true;
      auto hasProvider = [](const auto& map) {
        for (const auto& [name, _] : map) {
          if (name.starts_with("provider:") || name.starts_with("prediction:")) return true;
        }
        return false;
      };
      return hasProvider(opts.context.operations) || hasProvider(opts.context.asyncOperations) ||
             hasProvider(opts.context.binaryAsyncOperations);
    }(options);
    const bool sqliteGranted = !options.sqliteDirectory.empty();
    for (const auto& type : next->catalog->types()) {
      if (kRejectedTypes.count(type)) continue;
      const auto describeStart = Clock::now();
      auto flags = next->catalog->describe(Json{{"type", type}});
      if (firstNodeMs == 0) firstNodeMs = msSince(describeStart);
      if (!flags) continue;
      if (flags->contains("requires") && (*flags)["requires"].is_array() && !(*flags)["requires"].empty()) {
        std::string reason;
        for (const auto& r : (*flags)["requires"]) {
          reason += (reason.empty() ? "" : "; ") + r.value("spec", std::string()) + "." + r.value("name", std::string()) +
                    " (" + r.value("reason", std::string()) + ")";
        }
        missing[type] = std::move(reason);
        continue;
      }
      if (flags->value("requires_provider", false) && !providersGranted) {
        missing[type] = "a provider bridge (daemon sidecar or server)";
        continue;
      }
      if (flags->value("requires_sqlite", false) && !sqliteGranted) {
        missing[type] = "a SQLite directory (HostOptions::sqliteDirectory)";
        continue;
      }
      types.insert(type);
    }
    catalogMs = msSince(catalogStart);
    if (!asSpare && options.writeTypeSnapshot && !options.bundleAssetsDir.empty()) {
      const std::string snapshot = next->guest->typeSnapshot();
      if (snapshot != "null") {
        const std::filesystem::path target = utf8Path(options.bundleAssetsDir) / "types.json";
        std::filesystem::path staged = target;
        staged += ".tmp";
        {
          std::ofstream out(staged, std::ios::binary | std::ios::trunc);
          out << snapshot;
          if (!out) throw std::runtime_error("cannot write " + pathToUtf8(staged));
        }
        std::filesystem::rename(staged, target);
      }
    }
  } catch (const std::exception& e) {
    failure = e.what();
  }
  interrupted = false;
  // QuickJS keeps no reference to the bundle bytes after load. A reload reads
  // the file again.
  const bool bytecodeBundle = Guest::isBytecode(bundle);
  const size_t bundleBytes = bundle.size();
  std::vector<uint8_t>().swap(bundle);
  if (asSpare) {
    if (failure.empty()) {
      spare = std::move(next);
      logLine("INFO", kLog, "spare context loaded in " + std::to_string(msSince(start)) + " ms");
    } else {
      logLine("WARN", kLog, "spare context load failed: " + failure);
    }
    return;
  }
  if (failure.empty()) {
    context = std::move(next);
    logLine("INFO", kLog,
            "load phases " + Json{{"read_ms", readMs}, {"guest_ms", guestMs}, {"catalog_ms", catalogMs},
                                  {"first_node_ms", firstNodeMs}, {"bundle_bytes", bundleBytes}}.dump());
    logLine("INFO", kLog,
            std::string("bundle loaded (") +
                (bytecodeBundle ? "bytecode" : "source") + ") in " +
                std::to_string(msSince(start)) + " ms");
  } else {
    logLine("ERROR", kLog, "bundle load failed: " + failure);
  }
  {
    std::lock_guard lock(mutex);
    loadFinished = true;
    isReady = failure.empty();
    error = failure;
    if (isReady) {
      runnable = std::move(types);
      unavailable = std::move(missing);
      ++loads;
    }
  }
  changed.notify_all();
}

void GraphRunner::Impl::dispatchOnePriorityTask() {
  std::function<void()> hook;
  {
    std::lock_guard lock(mutex);
    hook = beforePriorityDispatchHook;
  }
  if (hook) hook();
  std::function<void(js::Engine*, Guest*)> task;
  bool stoppedBeforeStart = false;
  {
    std::lock_guard lock(mutex);
    if (priorityWork.empty()) {
      priorityWorkPending.store(false, std::memory_order_release);
      return;
    }
    task = std::move(priorityWork.front());
    priorityWork.pop_front();
    priorityWorkPending.store(!priorityWork.empty(), std::memory_order_release);
    stoppedBeforeStart = stopping;
  }
  if (!task) return;
  js::Engine* engine =
      (!stoppedBeforeStart && context && context->engine && context->guest) ? context->engine.get() : nullptr;
  Guest* guest = engine ? context->guest.get() : nullptr;
  try {
    task(engine, guest);
  } catch (const std::exception& e) {
    logLine("WARN", kLog, std::string("priority worker task threw: ") + e.what());
  } catch (...) {
    logLine("WARN", kLog, "priority worker task threw an unknown exception");
  }
}

void GraphRunner::Impl::work() {
  {
    std::lock_guard lock(mutex);
    workerLoop = &Loop::current();
    workThreadId = std::this_thread::get_id();
  }
  load();
  for (;;) {
    std::function<void(js::Engine*, Guest*)> priorityTask;
    std::unique_ptr<ServiceCall> serviceCall;
    std::shared_ptr<Job> job;
    bool stoppedBeforeStart = false;
    bool cancelledBeforeStart = false;
    std::string unavailable;
    {
      std::unique_lock lock(mutex);
      const auto hasWork = [this] { return !priorityWork.empty() || !serviceQueue.empty() || !queue.empty(); };
      const auto wantsSpare = [this, &hasWork] {
        return !hasWork() && !stopping && context && !spare && options.spareContext;
      };
      if (wantsSpare() && !changed.wait_for(lock, kSpareIdleDelay, [this, &hasWork] { return stopping || hasWork(); })) {
        lock.unlock();
        load(true);
        lock.lock();
      }
      // A call's garbage would wait for the next threshold collection, which a
      // large heap sets far above its live size. Collect it while no call
      // waits: a collection cannot be interrupted once it starts.
      if (!hasWork() && !stopping && wantsIdleCollect() &&
          !changed.wait_for(lock, kCollectIdleDelay, [this, &hasWork] { return stopping || hasWork(); })) {
        lock.unlock();
        collectWhenIdle();
        lock.lock();
      }
      changed.wait(lock, [this, &hasWork] { return stopping || hasWork(); });
      if (!priorityWork.empty()) {
        priorityTask = std::move(priorityWork.front());
        priorityWork.pop_front();
        priorityWorkPending.store(!priorityWork.empty(), std::memory_order_release);
        stoppedBeforeStart = stopping;
      } else if (!serviceQueue.empty()) {
        serviceCall = std::move(serviceQueue.front());
        serviceQueue.pop_front();
        stoppedBeforeStart = stopping;
        cancelledBeforeStart = serviceCall->cancelRequested;
        if (!stoppedBeforeStart && !cancelledBeforeStart && !context) unavailable = error;
        if (!stoppedBeforeStart && !cancelledBeforeStart && context) {
          activeCall = serviceCall.get();
          serviceCall->generation = cancelState.beginRun();
        }
      } else if (!queue.empty()) {
        job = std::move(queue.front());
        queue.pop_front();
        cancelledBeforeStart = job->cancelRequested || stopping;
        if (!cancelledBeforeStart && !context) unavailable = error;
        if (!cancelledBeforeStart && context) {
          active = job;
          job->generation = cancelState.beginRun();
          if (!job->pendingUpdates.empty()) {
            liveUpdates.insert(liveUpdates.end(),
                               std::make_move_iterator(job->pendingUpdates.begin()),
                               std::make_move_iterator(job->pendingUpdates.end()));
            job->pendingUpdates.clear();
            liveUpdatesPending = !liveUpdates.empty();
          }
        }
      } else {
        break;
      }
    }
    if (priorityTask) {
      js::Engine* engine =
          (!stoppedBeforeStart && context && context->engine && context->guest) ? context->engine.get() : nullptr;
      Guest* guest = engine ? context->guest.get() : nullptr;
      try {
        priorityTask(engine, guest);
      } catch (const std::exception& e) {
        logLine("WARN", kLog, std::string("priority worker task threw: ") + e.what());
      } catch (...) {
        logLine("WARN", kLog, "priority worker task threw an unknown exception");
      }
      continue;
    }
    if (serviceCall) {
      auto deliverCall = [&serviceCall](ServiceCallResult result) {
        deliverServiceCall(*serviceCall, std::move(result));
      };
      if (stoppedBeforeStart) {
        deliverCall({ServiceCallResult::Status::Stopped, {}, "runner_stopped", "The graph runner was stopped"});
        continue;
      }
      if (cancelledBeforeStart) {
        deliverCall({ServiceCallResult::Status::Cancelled, {}, "call_cancelled", "The service call was cancelled"});
        continue;
      }
      if (!context) {
        deliverCall({ServiceCallResult::Status::Error, {}, "runner_unavailable",
                     "The local graph runner is unavailable: " + unavailable});
        continue;
      }
      runServiceCall(*serviceCall);
      bool reload = false;
      {
        std::lock_guard lock(mutex);
        activeCall = nullptr;
        cancelState.endRun();
        reload = !context && !stopping;
      }
      if (reload) load();
      continue;
    }
    auto deliver = [&job](const Json& msg) {
      try {
        job->handler(dumpWire(msg, Json::error_handler_t::replace), true);
      } catch (...) {
        // A handler failure must not reach the kernel.
      }
    };
    if (cancelledBeforeStart) {
      deliver(jobUpdate(*job, "cancelled", ""));
      continue;
    }
    if (!context) {
      deliver(jobUpdate(*job, "failed", "The local graph runner is unavailable: " + unavailable));
      continue;
    }
    runJob(*job);
    bool reload = false;
    {
      std::lock_guard lock(mutex);
      active.reset();
      liveUpdates.clear();
      liveUpdatesPending = false;
      cancelState.endRun();
      reload = !context && !stopping;
    }
    if (reload) load();
  }
  Loop::current().setPump(nullptr);
  Loop::current().clearTimers();
  bool skipHeapTeardown = false;
  {
    std::lock_guard lock(mutex);
    skipHeapTeardown = fastExitRequested;
  }
  if (skipHeapTeardown) {
    if (context && context->engine) {
      context->engine->releaseRunResources();
      context->engine->releaseContextResources();
    }
    if (spare && spare->engine) {
      spare->engine->releaseRunResources();
      spare->engine->releaseContextResources();
    }
  } else {
    spare.reset();
    context.reset();
  }
  std::lock_guard lock(mutex);
  workerLoop = nullptr;
  workThreadId = {};
}

void GraphRunner::Impl::runJob(Job& job) {
  bool terminal = false;
  auto send = [this, &job](const Json& msg, bool last) {
    if (!job.handler) return;
    // Host-only values (GPU texture handles) become portable ones here.
    std::optional<Json> portable;
    try {
      portable = host::atBoundary(*context->engine, msg);
    } catch (const std::exception& e) {
      logLine("ERROR", kLog, std::string("message boundary: ") + e.what());
    }
    try {
      // A host reads bytes as tagged base64, whatever form the kernel holds.
      job.handler(dumpWire(portable ? *portable : msg, Json::error_handler_t::replace), last);
    } catch (...) {
      // A handler failure must not reach the kernel.
    }
  };
  processingMessage = [&](const Json& message) { if (!terminal) send(message, false); };
  struct ClearProcessingMessage {
    std::function<void(const Json&)>& callback;
    ~ClearProcessingMessage() { callback = {}; }
  } clearProcessingMessage{processingMessage};
  // Set once the runner exists. The kernel emits its terminal job_update
  // last, after every actor finished, so the outputs are complete then.
  const Runner* active = nullptr;
  auto deliver = [&](const Json& msg) {
    if (terminal) return;
    terminal = isTerminal(msg);
    if (!terminal) {
      send(msg, false);
      return;
    }
    job.finished = true;
    // The server follows the kernel's terminal update with the summary when
    // the run collected outputs.
    const Json* outputs = active ? &active->outputs() : nullptr;
    const bool summary = outputs && !outputs->empty();
    send(msg, !summary);
    if (summary) send(jobSummary(job, msg, *outputs), true);
  };

  Json graph;
  Json params = Json::object();
  Json triggerEvent;
  try {
    graph = Json::parse(job.graph);
    if (!job.params.empty()) params = Json::parse(job.params);
    if (!job.triggerEvent.empty()) {
      triggerEvent = Json::parse(job.triggerEvent);
      if (!triggerEvent.is_object() || !triggerEvent.contains("node_id") ||
          !triggerEvent["node_id"].is_string() || triggerEvent["node_id"].get<std::string>().empty()) {
        throw std::runtime_error("trigger event requires a nonempty node_id");
      }
    }
  } catch (const std::exception& e) {
    job.finished = true;
    send(jobUpdate(job, "failed", std::string("Invalid graph or params JSON: ") + e.what()), true);
    return;
  }

  interrupted = false;
  Loop& loop = Loop::current();
  Guest& guest = *context->guest;
  js::Engine& engine = *context->engine;
  bool unknownState = false;
  std::string failure;
  {
    RunOptions runOptions;
    runOptions.jobId = job.id;
    runOptions.workflowId = job.workflowId;
    runOptions.triggerEvent = std::move(triggerEvent);
    if (executionState || options.supervisor.decide) {
      runOptions.executionPolicy = std::make_shared<ExecutionPolicy>();
      runOptions.executionPolicy->state = executionState;
      runOptions.executionPolicy->userId = options.context.userId;
      runOptions.executionPolicy->cacheNodeTypes.insert(options.cacheNodeTypes.begin(), options.cacheNodeTypes.end());
      if (options.durableInboxes) runOptions.durableState = executionState;
    }
    if (options.supervisor.decide) {
      configurePublicSupervisor(*runOptions.executionPolicy, options.supervisor, job.id);
    }
    Runner runner(*context->catalog, deliver, std::move(runOptions));
    context->catalog->setSlotWriteHandler(job.slotWriteHandler);
    struct ClearSlotWriteHandler {
      GuestCatalog& catalog;
      explicit ClearSlotWriteHandler(GuestCatalog& c) : catalog(c) {}
      ClearSlotWriteHandler(const ClearSlotWriteHandler&) = delete;
      ClearSlotWriteHandler& operator=(const ClearSlotWriteHandler&) = delete;
      ClearSlotWriteHandler(ClearSlotWriteHandler&&) = delete;
      ClearSlotWriteHandler& operator=(ClearSlotWriteHandler&&) = delete;
      ~ClearSlotWriteHandler() { catalog.setSlotWriteHandler({}); }
    } clearSlotWriteHandler{*context->catalog};
    active = &runner;
    // Tells this run apart from every other, also from runs with the same
    // job id in this or another runner.
    const host::RunIdentity identity = host::newRunIdentity(job.id, account->openRun());
    AsyncRun async(engine, loop, tracker, job.generation, lanes->cpu(), identity);
    // Host functions submit to this run while it lasts. Asynchronous context
    // callbacks and file jobs run on the I/O lane, HTTP fetches on the
    // network lane. Unbound before `async` is destroyed.
    RunBinding::Scope bound(engine, async, lanes->io(), &lanes->network());
    // Provider jobs started from here on belong to this run.
    currentRun->set(identity);
    bool cancelForwarded = false;
    auto onCancel = [&](const CancelSnapshot& cancel) {
      if (!cancelForwarded) {
        cancelForwarded = true;
        runner.cancel();
        // Abort listeners in the guest run now, not at a later poll.
        try {
          const js::Value hook = engine.get(engine.global(), "__hostAbort");
          if (engine.isObject(hook)) engine.call(engine.get(hook, "cancel"), hook, {});
        } catch (const std::exception&) {
          // A listener that throws must not stop the cancel.
        }
      }
      // Timers due within the cancel grace period still fire, so work
      // waiting on a short timer can unwind. Later ones are dropped.
      loop.limitTimers(cancel.deadline.value_or(Clock::now()));
    };
    // Live property changes and LiveSession compiler calls (RT-F45) run as
    // macrotasks between actor steps on Loop::run.
    LiveWork live;
    live.pending = [this] {
      return priorityWorkPending.load(std::memory_order_acquire) || liveUpdatesPending.load(std::memory_order_acquire);
    };
    live.dispatchOne = [this, &runner] {
      if (priorityWorkPending.load(std::memory_order_acquire)) {
        dispatchOnePriorityTask();
        return;
      }
      LiveUpdate update;
      {
        std::lock_guard lock(mutex);
        if (liveUpdates.empty()) return;
        update = std::move(liveUpdates.front());
        liveUpdates.pop_front();
        liveUpdatesPending = !liveUpdates.empty();
      }
      try {
        runner.updateNodeProperties(update.nodeId, update.properties);
      } catch (const std::exception& e) {
        // A node that refuses the values keeps the ones it has.
        logLine("WARN", kLog, "live property change of node " + update.nodeId + " failed: " + e.what());
      }
    };
    try {
      // Apply any startup updates already queued before runner.run() begins so
      // single-shot nodes and external input nodes observe them on first pass (ASTRA-F-CPP-4).
      std::deque<LiveUpdate> startupUpdates;
      {
        std::lock_guard lock(mutex);
        startupUpdates.swap(liveUpdates);
        liveUpdatesPending = false;
      }
      if (!startupUpdates.empty() && graph.is_object() && graph.contains("nodes") && graph["nodes"].is_array()) {
        for (const auto& update : startupUpdates) {
          if (!update.properties.is_object()) continue;
          for (auto& node : graph["nodes"]) {
            if (!node.is_object() || node.value("id", std::string()) != update.nodeId) continue;
            Json& target = (node.contains("properties") && node["properties"].is_object())
                               ? node["properties"]
                               : (node.contains("data") && node["data"].is_object())
                                     ? node["data"]
                                     : (node["properties"] = Json::object());
            for (const auto& [k, v] : update.properties.items()) {
              target[k] = v;
            }
          }
        }
      }
      guest.begin(job.id, job.workflowId);
      auto task = runner.run(std::move(graph), std::move(params));
      // Pending timers and jobs keep the run going until its task finishes,
      // as they keep the server's run going. Timers still pending then are
      // dropped, and later job results are discarded.
      EngineRunControl control(engine, async, cancelState, job.generation, [&task] { return task.done(); },
                               onCancel, std::move(live));
      const RunExit exit = loop.run(control);
      if (!task.done()) {
        failure = exit == RunExit::Deadline ? "The run did not unwind within the cancel grace period"
                                            : "The run stalled with nodes still waiting";
      }
    } catch (const std::exception& e) {
      failure = e.what();
    }
    // Teardown order: stop and detach the run's jobs, then drop timers and
    // frames, then release run resources.
    async.teardown();
    loop.clearTimers();
    // Frames left after the loop went idle can never finish. They hold
    // engine values and point into this runner, so they go first.
    if (!failure.empty() || loop.liveFrames() > 0) {
      if (failure.empty()) failure = "The run left suspended work behind";
      unknownState = true;
      loop.abandon();
    }
    // A run that never reached the kernel's terminal update gets one from
    // here. Like the server's own terminal update for a run that threw, it
    // carries an empty result.
    if (!terminal) {
      const bool cancelled = job.cancelRequested;
      Json msg = jobUpdate(job, cancelled ? "cancelled" : "failed", cancelled ? "" : failure);
      msg["result"] = Json{{"outputs", Json::object()}};
      terminal = true;
      job.finished = true;
      send(msg, true);
    }
    // The run's provider jobs end with it (design section 4.10): after its
    // terminal update, before the engine serves another run. Closing them
    // stops their workers and releases their tombstones, and a next still
    // waiting completes into the closed mailbox.
    currentRun->set({});
    if (options.providerJobs) options.providerJobs->retireRun(identity);
  }
  // JavaScript cut off mid-call may have left the guest's own state half
  // updated. Read after the Runner destructor, whose release calls can also
  // be interrupted.
  if (interrupted) {
    unknownState = true;
    if (failure.empty()) failure = "JavaScript was interrupted";
  }
  context->engine->releaseRunResources();
  host::endRun(*context->engine, job.id);
  if (unknownState) {
    logLine("WARN", kLog, "discarding the JavaScript context: " + failure);
    {
      std::lock_guard lock(mutex);
      isReady = false;
    }
    context.reset();
  }
}

void GraphRunner::Impl::runServiceCall(ServiceCall& call) {
  auto deliver = [&call](ServiceCallResult result) {
    deliverServiceCall(call, std::move(result));
  };

  interrupted = false;
  Loop& loop = Loop::current();
  bool unknownState = false;
  ServiceCallResult outcome;
  const std::string runLabel = "service:" + std::to_string(call.id);
  if (context->engine.get() != collectedEngine) {
    // The first call on a context: the loaded heap is the bound's base.
    collectedEngine = context->engine.get();
    collectedHeapBytes = context->engine->heapBytes();
  }
  {
    Guest& guest = *context->guest;
    js::Engine& engine = *context->engine;

    js::Value fn;
    try {
      fn = guest.api("callService");
    } catch (const std::exception& ex) {
      deliver({ServiceCallResult::Status::Error, {}, "service_error", ex.what()});
      return;
    }
    if (!engine.isFunction(fn)) {
      deliver({ServiceCallResult::Status::Error, {}, "service_not_supported",
               "The guest bundle does not define __nodetool.callService"});
      return;
    }

    const host::RunIdentity identity = host::newRunIdentity(runLabel, account->openRun());
    AsyncRun async(engine, loop, tracker, call.generation, lanes->cpu(), identity);
    // Host operations inside the service handler (file I/O, async context
    // callbacks, fetches) submit to the runner's I/O and network lanes.
    RunBinding::Scope bound(engine, async, lanes->io(), &lanes->network());

    bool cancelForwarded = false;
    auto onCancel = [&engine, &loop, &cancelForwarded](const CancelSnapshot& cancel) {
      if (!cancelForwarded) {
        cancelForwarded = true;
        try {
          const js::Value hook = engine.get(engine.global(), "__hostAbort");
          if (engine.isObject(hook)) engine.call(engine.get(hook, "cancel"), hook, {});
        } catch (const std::exception& e) {
          // A listener that throws must not block cancellation.
          logLine("WARN", kLog, std::string("service cancel listener threw: ") + e.what());
        }
      }
      loop.limitTimers(cancel.deadline.value_or(Clock::now()));
    };

    // Thread affinity: worker thread only. Shared between runServiceCall and
    // the JS promise settlement callbacks, which may remain attached to a
    // promise if the call is abandoned on cancel or stall.
    struct SettledState {
      bool done = false;
      bool ok = false;
      std::string json;
      std::string errorCode;
      std::string errorMessage;
    };
    auto settled = std::make_shared<SettledState>();
    const std::string payload = call.requestJson.empty() ? std::string("null") : call.requestJson;

    try {
      if (context->serviceInvoker.empty()) {
        context->serviceInvoker = engine.evaluateScript(
            "(function(fn, service, payload) {"
            "  return new Promise(function(resolve) { resolve(fn(service, payload)); });"
            "})",
            "service-invoker.js");
      }
      const js::Value promise = engine.call(
          context->serviceInvoker, engine.undefined(),
          {fn, engine.string(call.service), engine.string(payload)});
      js::then(
          engine, promise,
          [settled](js::Engine& e, const js::Value& v) {
            try {
              settled->json = stringifyServiceValue(e, v);
              settled->ok = true;
            } catch (const std::exception& ex) {
              settled->ok = false;
              settled->errorCode = "service_error";
              settled->errorMessage = ex.what();
            }
            settled->done = true;
          },
          [settled](js::Engine& e, const js::Value& v) {
            auto [code, message] = extractServiceError(e, v);
            settled->ok = false;
            settled->errorCode = std::move(code);
            settled->errorMessage = std::move(message);
            settled->done = true;
          });
      LiveWork serviceLive;
      serviceLive.pending = [this] { return priorityWorkPending.load(std::memory_order_acquire); };
      serviceLive.dispatchOne = [this] { dispatchOnePriorityTask(); };
      EngineRunControl control(engine, async, cancelState, call.generation,
                               [settled] { return settled->done; }, onCancel, std::move(serviceLive));
      const RunExit exit = loop.run(control);
      if (!settled->done) {
        if (exit == RunExit::Deadline) {
          const bool wasStopping = isStopping();
          outcome.status = wasStopping ? ServiceCallResult::Status::Stopped
                                       : ServiceCallResult::Status::Cancelled;
          outcome.errorCode = wasStopping ? "runner_stopped" : "call_cancelled";
          outcome.errorMessage = "The service call did not unwind within the cancel grace period";
        } else {
          outcome.status = ServiceCallResult::Status::Error;
          outcome.errorCode = "call_stalled";
          outcome.errorMessage = "The service call stalled without settling";
        }
        unknownState = true;
      } else if (settled->ok) {
        outcome.status = ServiceCallResult::Status::Ok;
        outcome.json = std::move(settled->json);
      } else if (call.cancelRequested.load()) {
        const bool wasStopping = isStopping();
        outcome.status = wasStopping ? ServiceCallResult::Status::Stopped
                                     : ServiceCallResult::Status::Cancelled;
        outcome.errorCode = wasStopping ? "runner_stopped" : "call_cancelled";
        outcome.errorMessage = settled->errorMessage.empty()
                                   ? "The service call was cancelled"
                                   : std::move(settled->errorMessage);
      } else {
        outcome.status = ServiceCallResult::Status::Error;
        outcome.errorCode = settled->errorCode.empty() ? "service_error" : std::move(settled->errorCode);
        outcome.errorMessage = std::move(settled->errorMessage);
      }
    } catch (const std::exception& ex) {
      if (interrupted || call.cancelRequested.load()) {
        const bool wasStopping = isStopping();
        outcome.status = wasStopping ? ServiceCallResult::Status::Stopped
                                     : ServiceCallResult::Status::Cancelled;
        outcome.errorCode = wasStopping ? "runner_stopped" : "call_cancelled";
        outcome.errorMessage = ex.what();
      } else {
        outcome.status = ServiceCallResult::Status::Error;
        outcome.errorCode = "service_error";
        outcome.errorMessage = ex.what();
      }
    }

    async.teardown();
    loop.clearTimers();
    if (loop.liveFrames() > 0) {
      if (outcome.ok()) {
        outcome.status = ServiceCallResult::Status::Error;
        outcome.errorCode = "call_stalled";
        outcome.errorMessage = "The service call left suspended work behind";
      }
      unknownState = true;
      loop.abandon();
    }
  }

  if (interrupted) {
    unknownState = true;
    if (outcome.ok()) {
      const bool wasStopping = isStopping();
      outcome.status = wasStopping ? ServiceCallResult::Status::Stopped
                                   : ServiceCallResult::Status::Cancelled;
      outcome.errorCode = wasStopping ? "runner_stopped" : "call_cancelled";
      outcome.errorMessage = "JavaScript was interrupted";
    }
  }

  context->engine->releaseRunResources();
  host::endRun(*context->engine, runLabel);
  if (unknownState) {
    logLine("WARN", kLog, "discarding the JavaScript context after service call " + call.service + ": " +
                              outcome.errorMessage);
    {
      std::lock_guard lock(mutex);
      isReady = false;
    }
    context.reset();
  }
  deliver(std::move(outcome));
  if (context) callsSinceCollect = true;
}

bool GraphRunner::Impl::wantsIdleCollect() {
  if (!callsSinceCollect || !context || context->engine.get() != collectedEngine) return false;
  return context->engine->heapBytes() > collectedHeapBytes + collectedHeapBytes / 4;
}

void GraphRunner::Impl::collectWhenIdle() {
  context->engine->collectGarbage();
  collectedHeapBytes = context->engine->heapBytes();
  callsSinceCollect = false;
  std::lock_guard lock(mutex);
  ++idleCollections;
}

std::shared_ptr<AdmissionLedger> newAdmissionLedger(AdmissionLimits limits) {
  nodetool::jobs::ProcessLimits process;
  process.bytes = limits.bytes;
  process.operations = limits.operations;
  process.javaScriptBytes = limits.javaScriptBytes;
  return std::make_shared<AdmissionLedger>(process);
}

GraphRunner::GraphRunner(std::string bundlePath, HostOptions options) {
  if (options.bundleAssetsDir.empty()) {
    const std::filesystem::path dir = bundleAssetsPathFor(bundlePath);
    std::error_code ec;
    if (std::filesystem::is_directory(dir, ec)) options.bundleAssetsDir = pathToUtf8(dir);
  }
  impl_ = std::make_unique<Impl>(std::move(bundlePath), std::move(options));
}

GraphRunner::~GraphRunner() {
  if (impl_->activeLiveSessions.load(std::memory_order_acquire) > 0) {
    // Design section 7 / RT-F50: GraphRunner must outlive every LiveSession it opens.
    logLine("ERROR", kLog, "GraphRunner destroyed while a LiveSession is still alive");
  }
  {
    std::lock_guard lock(impl_->mutex);
    impl_->stopping = true;
    // Leave already-accepted priorityWork in the queue so the worker drains
    // each task with (nullptr, nullptr) before exiting (ASTRA-R2-GR-20).
    for (auto& job : impl_->queue) job->cancelRequested = true;
    if (impl_->active) impl_->active->cancelRequested = true;
    for (auto& call : impl_->serviceQueue) call->cancelRequested = true;
    if (impl_->activeCall) impl_->activeCall->cancelRequested = true;
  }
  // Stops a load or a long JavaScript call at once.
  impl_->cancelState.interruptNow();
  {
    std::lock_guard lock(impl_->mutex);
    if (impl_->workerLoop) impl_->workerLoop->wake();
  }
  impl_->changed.notify_all();
  if (impl_->worker.joinable()) impl_->worker.join();
  std::vector<Impl::RetiredThread> retired;
  {
    std::lock_guard lock(impl_->retiredThreadsMutex);
    retired.swap(impl_->retiredThreads);
  }
  const auto selfId = std::this_thread::get_id();
  for (auto& entry : retired) {
    if (!entry.thread.joinable()) continue;
    if (entry.thread.get_id() == selfId) {
      // AC4_1/SC4_1: caller violated the precondition by destroying GraphRunner
      // from inside a retired LiveSession delivery thread; avoid self-join abort.
      logLine("ERROR", kLog, "GraphRunner destroyed on a retired LiveSession delivery thread");
      entry.thread.detach();
      continue;
    }
    entry.thread.join();
  }
}

bool GraphRunner::ready() const {
  std::lock_guard lock(impl_->mutex);
  return impl_->isReady;
}

std::string GraphRunner::loadError() const {
  std::lock_guard lock(impl_->mutex);
  return impl_->error;
}

bool GraphRunner::waitUntilLoaded(int timeoutMs) const {
  std::unique_lock lock(impl_->mutex);
  impl_->changed.wait_for(lock, std::chrono::milliseconds(timeoutMs),
                          [this] { return impl_->loadFinished; });
  return impl_->isReady;
}

std::vector<std::string> GraphRunner::supportedNodeTypes() const {
  std::lock_guard lock(impl_->mutex);
  return {impl_->runnable.begin(), impl_->runnable.end()};
}

std::string GraphRunner::unsupportedReason(const std::string& graphJson) const {
  Json graph;
  try {
    graph = Json::parse(graphJson);
  } catch (const std::exception& e) {
    return std::string("Invalid graph JSON: ") + e.what();
  }
  if (!graph.is_object() || !graph.contains("nodes") || !graph["nodes"].is_array() ||
      !graph.contains("edges") || !graph["edges"].is_array()) {
    return "The graph needs nodes and edges arrays";
  }
  std::lock_guard lock(impl_->mutex);
  if (!impl_->isReady) {
    return impl_->error.empty() ? "The local graph runner is loading"
                                : "The local graph runner failed to load: " + impl_->error;
  }
  const bool pythonGranted =
      impl_->options.context.binaryAsyncOperations.contains("python:connect") ||
      impl_->options.context.asyncOperations.contains("python:connect") ||
      impl_->options.context.operations.contains("python:connect");
  // normalizeGraph prunes editor-only nodes and the edges that touch them.
  std::set<std::string> pruned;
  for (const auto& node : graph["nodes"]) {
    if (!node.is_object() || !node.contains("type") || !node["type"].is_string()) continue;
    const std::string type = node["type"].get<std::string>();
    if (isEditorOnlyType(type)) {
      if (node.contains("id") && node["id"].is_string()) pruned.insert(node["id"].get<std::string>());
      continue;
    }
    if (!impl_->runnable.count(type)) {
      const auto missing = impl_->unavailable.find(type);
      if (missing == impl_->unavailable.end() && pythonGranted && isPythonNodeType(type)) {
        continue;
      }
      return "Node type " + type + " does not run locally" +
             (missing == impl_->unavailable.end() ? "" : ": it needs " + missing->second);
    }
    const Json ui = node.value("ui_properties", Json::object());

  }
  auto touchesPruned = [&pruned](const Json& edge, const char* end) {
    return edge.contains(end) && edge[end].is_string() && pruned.count(edge[end].get<std::string>());
  };
  for (const auto& edge : graph["edges"]) {
    if (!edge.is_object() || touchesPruned(edge, "source") || touchesPruned(edge, "target")) continue;
    Json type = edge.contains("edge_type") && !edge["edge_type"].is_null() ? edge["edge_type"]
                                                                            : edge.value("type", Json());

  }
  return {};
}

void GraphRunner::submit(std::string jobId, std::string workflowId, std::string graphJson,
                         std::string paramsJson, MessageHandler onMessage, std::string triggerEventJson) {
  auto job = std::make_shared<Job>();
  job->id = std::move(jobId);
  job->workflowId = std::move(workflowId);
  job->graph = std::move(graphJson);
  job->params = std::move(paramsJson);
  job->triggerEvent = std::move(triggerEventJson);
  job->handler = std::move(onMessage);
  std::shared_ptr<Job> rejected;
  {
    std::lock_guard lock(impl_->mutex);
    if (impl_->stopping) {
      rejected = std::move(job);
    } else {
      impl_->queue.push_back(std::move(job));
    }
  }
  if (rejected) {
    rejected->cancelRequested = true;
    rejected->finished = true;
    if (rejected->handler) {
      try {
        rejected->handler(dumpWire(jobUpdate(*rejected, "cancelled", ""), Json::error_handler_t::replace), true);
      } catch (const std::exception& e) {
        logLine("WARN", kLog, std::string("stopped submit handler threw: ") + e.what());
      } catch (...) {
        logLine("WARN", kLog, "stopped submit handler threw an unknown exception");
      }
    }
    return;
  }
  impl_->changed.notify_all();
}

bool GraphRunner::Impl::cancelJobById(const std::string& jobId) {
  std::shared_ptr<Job> queued;
  {
    std::lock_guard lock(mutex);
    if (active && active->id == jobId && !active->finished) {
      if (!active->cancelRequested.exchange(true)) {
        // The request and its deadline are published together. The loop is
        // woken after the cancel state is unlocked.
        cancelState.request(active->generation, Clock::now() + kCancelGrace);
        if (workerLoop) workerLoop->wake();
      }
      return true;
    }
    for (auto it = queue.begin(); it != queue.end(); ++it) {
      if ((*it)->id == jobId) {
        queued = std::move(*it);
        queue.erase(it);
        queued->cancelRequested = true;
        queued->finished = true;
        break;
      }
    }
  }
  if (queued) {
    try {
      queued->handler(dumpWire(jobUpdate(*queued, "cancelled", ""), Json::error_handler_t::replace), true);
    } catch (const std::exception& e) {
      logLine("WARN", kLog, std::string("queued cancel handler threw: ") + e.what());
    } catch (...) {
      logLine("WARN", kLog, "queued cancel handler threw an unknown exception");
    }
    return true;
  }
  return false;
}

bool GraphRunner::cancel(const std::string& jobId) { return impl_->cancelJobById(jobId); }

bool GraphRunner::updateNodeProperties(const std::string& jobId, const std::string& nodeId,
                                       const std::string& propertiesJson) {
  if (nodeId.empty()) return false;
  Json properties = Json::parse(propertiesJson, nullptr, false);
  if (!properties.is_object()) return false;
  std::lock_guard lock(impl_->mutex);
  const auto& job = impl_->active;
  if (job && job->id == jobId && !job->finished && !job->cancelRequested) {
    impl_->liveUpdates.push_back({nodeId, std::move(properties)});
    impl_->liveUpdatesPending = true;
    if (impl_->workerLoop) impl_->workerLoop->wake();
    return true;
  }
  // Buffer updates targeting a submitted job still waiting in the queue so
  // startup updates are never dropped between submit() and worker pickup (ASTRA-F-CPP-4).
  for (auto& queued : impl_->queue) {
    if (queued && queued->id == jobId && !queued->finished && !queued->cancelRequested) {
      queued->pendingUpdates.push_back({nodeId, std::move(properties)});
      return true;
    }
  }
  return false;
}

uint64_t GraphRunner::callAsync(std::string service, std::string requestJson,
                                ServiceCallHandler onResult) {
  auto call = std::make_unique<ServiceCall>();
  call->service = std::move(service);
  call->requestJson = std::move(requestJson);
  call->handler = std::move(onResult);
  uint64_t id = 0;
  std::unique_ptr<ServiceCall> rejected;
  {
    std::lock_guard lock(impl_->mutex);
    if (impl_->stopping) {
      rejected = std::move(call);
    } else {
      id = impl_->nextCallId++;
      call->id = id;
      impl_->serviceQueue.push_back(std::move(call));
    }
  }
  if (rejected) {
    deliverServiceCall(*rejected, {ServiceCallResult::Status::Stopped, {}, "runner_stopped",
                                   "The graph runner was stopped"});
    return 0;
  }
  impl_->changed.notify_all();
  return id;
}

namespace detail {
// Internal accessor for CLI and test lifecycle helpers without exposing
// fast-exit declarations in include/nodetool/graph_runner.h.
// Thread affinity: caller thread only; synchronizes via GraphRunner::Impl::mutex.
struct GraphRunnerAccess {
  static void stopWorker(GraphRunner& runner, bool skipHeapForProcessExit) {
    auto& impl = *runner.impl_;
    {
      std::lock_guard lock(impl.mutex);
      if (impl.workThreadId == std::this_thread::get_id()) return;
      impl.stopping = true;
      if (skipHeapForProcessExit) impl.fastExitRequested = true;
      // Do NOT clear priorityWork: the worker drains every accepted task with
      // (nullptr, nullptr) so LiveSession compilation failure paths run cleanly.
      for (auto& job : impl.queue) job->cancelRequested = true;
      if (impl.active) impl.active->cancelRequested = true;
      for (auto& call : impl.serviceQueue) call->cancelRequested = true;
      if (impl.activeCall) impl.activeCall->cancelRequested = true;
    }
    impl.cancelState.interruptNow();
    {
      std::lock_guard lock(impl.mutex);
      if (impl.workerLoop) impl.workerLoop->wake();
    }
    impl.changed.notify_all();
    if (impl.worker.joinable()) impl.worker.join();
  }

  static bool schedulePriorityTask(GraphRunner& runner,
                                   std::function<void(js::Engine*, Guest*)> fn) {
    return runner.impl_->scheduleWorkerTask(std::move(fn));
  }

  static void setBeforePriorityDispatchHook(GraphRunner& runner,
                                            std::function<void()> hook) {
    std::lock_guard lock(runner.impl_->mutex);
    runner.impl_->beforePriorityDispatchHook = std::move(hook);
  }

  static bool isStopping(const GraphRunner& runner) {
    std::lock_guard lock(runner.impl_->mutex);
    return runner.impl_->stopping;
  }
};

void stopAndDrain(GraphRunner& runner) {
  GraphRunnerAccess::stopWorker(runner, /*skipHeapForProcessExit=*/false);
}

[[noreturn]] void stopAndProcessExit(GraphRunner& runner,
                                     std::function<void()> beforeExit,
                                     int exitCode) {
  GraphRunnerAccess::stopWorker(runner, /*skipHeapForProcessExit=*/true);
  if (beforeExit) {
    try {
      beforeExit();
    } catch (const std::exception& e) {
      logLine("ERROR", kLog, std::string("beforeExit callback threw: ") + e.what());
    } catch (...) {
      logLine("ERROR", kLog, "beforeExit callback threw an unknown exception");
    }
  }
  std::_Exit(exitCode);
}

bool schedulePriorityTaskForTest(GraphRunner& runner,
                                 std::function<void(js::Engine*, Guest*)> fn) {
  return GraphRunnerAccess::schedulePriorityTask(runner, std::move(fn));
}

void setBeforePriorityDispatchHookForTest(GraphRunner& runner,
                                          std::function<void()> hook) {
  GraphRunnerAccess::setBeforePriorityDispatchHook(runner, std::move(hook));
}

bool isStoppingForTest(const GraphRunner& runner) {
  return GraphRunnerAccess::isStopping(runner);
}
}  // namespace detail

ServiceCallResult GraphRunner::call(std::string service, std::string requestJson, int timeoutMs) {
  {
    std::lock_guard lock(impl_->mutex);
    if (impl_->workThreadId == std::this_thread::get_id()) {
      return {ServiceCallResult::Status::Error, {}, "reentrant_call",
              "GraphRunner::call() cannot block on the runner worker thread; use callAsync()"};
    }
  }
  // Thread affinity: thread-safe. `mutex` guards `done` and `result`.
  // Shared between the waiting caller thread and the worker callback, which may
  // run after a timed-out caller has already returned.
  struct WaitState {
    std::mutex mutex;
    std::condition_variable cv;
    bool done = false;
    ServiceCallResult result;
  };
  auto state = std::make_shared<WaitState>();
  const uint64_t id = callAsync(
      std::move(service), std::move(requestJson),
      [state](ServiceCallResult result) {
        {
          std::lock_guard lock(state->mutex);
          state->result = std::move(result);
          state->done = true;
        }
        state->cv.notify_one();
      });
  std::unique_lock lock(state->mutex);
  if (timeoutMs < 0) {
    state->cv.wait(lock, [&state] { return state->done; });
    return std::move(state->result);
  }
  if (state->cv.wait_for(lock, std::chrono::milliseconds(timeoutMs),
                         [&state] { return state->done; })) {
    return std::move(state->result);
  }
  lock.unlock();
  cancelCall(id);
  return {ServiceCallResult::Status::Cancelled, {}, "call_timeout",
          "The service call timed out after " + std::to_string(timeoutMs) + " ms"};
}

bool GraphRunner::cancelCall(uint64_t callId) {
  if (callId == 0) return false;
  std::lock_guard lock(impl_->mutex);
  if (impl_->activeCall && impl_->activeCall->id == callId && !impl_->activeCall->finished) {
    if (!impl_->activeCall->cancelRequested.exchange(true)) {
      impl_->cancelState.request(impl_->activeCall->generation, Clock::now() + kCancelGrace);
      if (impl_->workerLoop) impl_->workerLoop->wake();
    }
    return true;
  }
  for (auto& call : impl_->serviceQueue) {
    if (call->id == callId) {
      call->cancelRequested = true;
      return true;
    }
  }
  return false;
}

std::unique_ptr<LiveSession> GraphRunner::openLive(LiveOptions options, std::string* error) {
  impl_->reapRetiredThreads();
  return detail::openLiveSession(*impl_, std::move(options), error);
}

int GraphRunner::contextLoads() const {
  std::lock_guard lock(impl_->mutex);
  return impl_->loads;
}

int GraphRunner::idleCollections() const {
  std::lock_guard lock(impl_->mutex);
  return impl_->idleCollections;
}

std::vector<uint8_t> compileBundle(const std::string& source, const std::string& filename) {
  auto engine = js::createQuickJsEngine();
  return Guest::compile(*engine, source, filename);
}

bool isBundleBytecode(const std::vector<uint8_t>& bundle) { return Guest::isBytecode(bundle); }

}  // namespace gr
