// Unit tests for GraphRunner::call / callAsync / cancelCall (Step S5 foundation)
// using a minimal self-contained test guest script.
#include "nodetool/graph_runner.h"
#include "../src/graph_runner_internal.h"
#include "sanitizer_build.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <fstream>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;

struct TestContext {
  int checks = 0;
  int failures = 0;
  uint64_t nextDir = 1;

  void check(bool cond, const char* file, int line, const char* expr) {
    ++checks;
    if (!cond) {
      ++failures;
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", file, line, expr);
    }
  }
};

#define CHECK(ctx, cond) (ctx).check(static_cast<bool>(cond), __FILE__, __LINE__, #cond)

struct TempDir {
  fs::path path;

  explicit TempDir(TestContext& ctx) {
    const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
    path = fs::temp_directory_path() /
           ("gr-runner-call-" + std::to_string(stamp) + "-" + std::to_string(ctx.nextDir++));
    std::error_code ec;
    fs::remove_all(path, ec);
    fs::create_directories(path);
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
  TempDir(const TempDir&) = delete;
  TempDir& operator=(const TempDir&) = delete;

  fs::path writeFile(const std::string& name, const std::string& content) const {
    const fs::path file = path / name;
    std::ofstream out(file, std::ios::binary | std::ios::trunc);
    out << content;
    return file;
  }
};

struct SqliteCloser {
  void operator()(sqlite3* db) const noexcept {
    if (db != nullptr) sqlite3_close_v2(db);
  }
};
using SqliteDbPtr = std::unique_ptr<sqlite3, SqliteCloser>;

bool execSql(const fs::path& dbPath, const std::string& sql) {
  sqlite3* raw = nullptr;
  constexpr int kOpenFlags = static_cast<int>(static_cast<unsigned>(SQLITE_OPEN_READWRITE) |
                                              static_cast<unsigned>(SQLITE_OPEN_CREATE));
  if (sqlite3_open_v2(dbPath.c_str(), &raw, kOpenFlags, nullptr) != SQLITE_OK) {
    SqliteDbPtr db(raw);
    return false;
  }
  SqliteDbPtr db(raw);
  char* err = nullptr;
  const int rc = sqlite3_exec(db.get(), sql.c_str(), nullptr, nullptr, &err);
  if (err != nullptr) sqlite3_free(err);
  return rc == SQLITE_OK;
}

// Minimal self-contained guest module exercising __nodetool.callService.
const char* kServiceGuestScript = R"JS(
let abortListeners = [];
globalThis.__hostAbort = {
  cancel() {
    const copy = abortListeners.slice();
    abortListeners = [];
    for (const fn of copy) fn();
  }
};

function makeCodedError(message, code) {
  const err = new Error(message);
  if (code) err.code = code;
  return err;
}

globalThis.__nodetool = {
  types() { return Promise.resolve("{}"); },
  callService(service, requestJson) {
    const req = JSON.parse(requestJson);
    if (service === "echo.sync") {
      return JSON.stringify({ echoed: req, kind: "sync" });
    }
    if (service === "echo.object") {
      return { echoed: req, kind: "object" };
    }
    if (service === "echo.undefined") {
      return undefined;
    }
    if (service === "echo.async") {
      return new Promise((resolve) => {
        __host.timers.set(() => {
          resolve(JSON.stringify({ echoed: req, kind: "async" }));
        }, req?.delayMs ?? 10, false);
      });
    }
    if (service === "io.asyncOp") {
      return __host.context.callAsync("host.lookup", JSON.stringify(req)).then((raw) => {
        return JSON.stringify({ fromLane: JSON.parse(raw) });
      });
    }
    if (service === "throw.sync") {
      throw makeCodedError("sync boom", req?.code ?? "not_granted");
    }
    if (service === "throw.async") {
      return Promise.reject(makeCodedError("async boom", req?.code ?? "not_found"));
    }
    if (service === "wait.cancellable") {
      return new Promise((resolve, reject) => {
        const timerId = __host.timers.set(() => resolve(JSON.stringify({ done: true })), 30000, false);
        abortListeners.push(() => {
          __host.timers.clear(timerId);
          reject(makeCodedError("aborted cleanly", "call_cancelled"));
        });
      });
    }
    if (service === "garbage.make") {
      // About 10 MB that is garbage once the call returns. The cycle keeps
      // reference counting from freeing it, so only a collection does.
      const garbage = [];
      garbage.push(garbage);
      for (let i = 0; i < 160; i++) garbage.push(new Array(8192).fill(i + 0.5));
      (globalThis.__garbageRefs ??= []).push(new WeakRef(garbage));
      return JSON.stringify({ length: garbage.length });
    }
    if (service === "garbage.live") {
      return JSON.stringify({ live: (globalThis.__garbageRefs ?? []).filter((r) => r.deref() !== undefined).length });
    }
    if (service === "spin.forever") {
      while (true) {}
    }
    if (service === "stall.forever") {
      return new Promise(() => {});
    }
    if (service === "db.openCheck") {
      const db = __host.sqlite.open(req.file, false, true, 5000);
      try {
        const stmt = __host.sqlite.prepare(db, "SELECT version FROM _nodetool_migrations ORDER BY version DESC LIMIT 1", false);
        const cells = __host.sqlite.query(stmt.id, [], "", false, 1);
        __host.sqlite.finalize(stmt.id);
        return JSON.stringify({ version: cells[0] ?? null });
      } finally {
        __host.sqlite.close(db);
      }
    }
    throw makeCodedError("unknown service: " + service, "service_not_found");
  }
};
)JS";

const char* kNoServiceGuestScript = R"JS(
globalThis.__nodetool = {
  types() { return Promise.resolve("{}"); }
};
)JS";

void invokesSyncAndAsyncServices(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);

  gr::HostOptions options;
  options.spareContext = false;
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));

  // Synchronous JSON string return.
  const auto r1 = runner.call("echo.sync", R"({"hello":"world"})");
  CHECK(ctx, r1.ok());
  CHECK(ctx, r1.status == gr::ServiceCallResult::Status::Ok);
  const Json j1 = Json::parse(r1.json);
  CHECK(ctx, j1["kind"] == "sync");
  CHECK(ctx, j1["echoed"]["hello"] == "world");

  // Synchronous plain object return (auto-stringified).
  const auto r2 = runner.call("echo.object", R"({"n":42})");
  CHECK(ctx, r2.ok());
  const Json j2 = Json::parse(r2.json);
  CHECK(ctx, j2["kind"] == "object");
  CHECK(ctx, j2["echoed"]["n"] == 42);

  // Undefined return & empty requestJson ("null").
  const auto r3 = runner.call("echo.undefined");
  CHECK(ctx, r3.ok());
  CHECK(ctx, r3.json == "null");

  // Async Promise return driven by loop timer.
  const auto r4 = runner.call("echo.async", R"({"delayMs":15,"tag":"t"})");
  CHECK(ctx, r4.ok());
  const Json j4 = Json::parse(r4.json);
  CHECK(ctx, j4["kind"] == "async");
  CHECK(ctx, j4["echoed"]["tag"] == "t");
  CHECK(ctx, runner.contextLoads() == 1);
}

bool waitUntil(const std::function<bool()>& done, int timeoutMs) {
  const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
  while (!done()) {
    if (std::chrono::steady_clock::now() > end) return false;
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  return true;
}

// The garbage of a call is collected once the runner is idle, so it does
// not pile up across calls.
void collectsGarbageAfterEachCall(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);
  gr::HostOptions options;
  options.spareContext = false;
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));
  constexpr int kCalls = 8;
  for (int i = 0; i < kCalls; ++i) {
    CHECK(ctx, runner.call("garbage.make", "{}").ok());
    CHECK(ctx, waitUntil([&runner, i] { return runner.idleCollections() == i + 1; }, 5000));
  }
  const auto live = runner.call("garbage.live", "{}");
  CHECK(ctx, live.ok());
  CHECK(ctx, Json::parse(live.json)["live"] == 0);
}

// A queued call never waits for a collection, and a call that leaves the
// heap near its collected size starts none.
void collectsOnlyWhenIdleAndGrown(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);
  gr::HostOptions options;
  options.spareContext = false;
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));
  CHECK(ctx, runner.call("garbage.make", "{}").ok());
  CHECK(ctx, waitUntil([&runner] { return runner.idleCollections() == 1; }, 5000));

  // The first call holds the worker while the others queue behind it.
  auto seenByLast = std::make_shared<std::atomic<int>>(-1);
  runner.callAsync("echo.async", R"({"delayMs":200})", [](gr::ServiceCallResult) {});
  constexpr int kQueued = 4;
  for (int i = 0; i < kQueued; ++i) {
    const bool last = i == kQueued - 1;
    runner.callAsync("garbage.make", "{}", [&runner, seenByLast, last](gr::ServiceCallResult) {
      if (last) seenByLast->store(runner.idleCollections());
    });
  }
  CHECK(ctx, waitUntil([&seenByLast] { return seenByLast->load() != -1; }, 5000));
  CHECK(ctx, seenByLast->load() == 1);
  CHECK(ctx, waitUntil([&runner] { return runner.idleCollections() == 2; }, 5000));
  const auto live = runner.call("garbage.live", "{}");
  CHECK(ctx, live.ok());
  CHECK(ctx, Json::parse(live.json)["live"] == 0);

  CHECK(ctx, runner.call("echo.sync", "{}").ok());
  std::this_thread::sleep_for(std::chrono::milliseconds(600));
  CHECK(ctx, runner.idleCollections() == 2);
}

void runsAsyncHostOperationsOnIoLane(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);

  // Shared atomic flag so the async I/O lane callback can report which thread
  // it ran on without touching any stack-local reference.
  auto ranOnDifferentThread = std::make_shared<std::atomic<bool>>(false);
  const std::thread::id callerThread = std::this_thread::get_id();

  gr::HostOptions options;
  options.spareContext = false;
  options.context.asyncOperations["host.lookup"] =
      [ranOnDifferentThread, callerThread](std::string request, std::stop_token,
                                           gr::host::ContextCompletion done) {
        if (std::this_thread::get_id() != callerThread) {
          ranOnDifferentThread->store(true);
        }
        const Json parsed = Json::parse(request);
        done(gr::host::ContextResult::value(
            Json{{"key", parsed.value("key", "")}, {"value", "resolved-on-io-lane"}}.dump()));
      };

  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));

  const auto res = runner.call("io.asyncOp", R"({"key":"asset-1"})");
  CHECK(ctx, res.ok());
  const Json body = Json::parse(res.json);
  CHECK(ctx, body["fromLane"]["key"] == "asset-1");
  CHECK(ctx, body["fromLane"]["value"] == "resolved-on-io-lane");
  CHECK(ctx, ranOnDifferentThread->load());
  CHECK(ctx, runner.contextLoads() == 1);
}

void reportsStructuredErrorsAndKeepsContext(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);

  gr::HostOptions options;
  options.spareContext = false;
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));

  // Synchronous throw preserves .code and .message.
  const auto e1 = runner.call("throw.sync", R"({"code":"not_granted"})");
  CHECK(ctx, !e1.ok());
  CHECK(ctx, e1.status == gr::ServiceCallResult::Status::Error);
  CHECK(ctx, e1.errorCode == "not_granted");
  CHECK(ctx, e1.errorMessage == "sync boom");

  // Async rejection preserves .code and .message.
  const auto e2 = runner.call("throw.async", R"({"code":"conflict"})");
  CHECK(ctx, !e2.ok());
  CHECK(ctx, e2.status == gr::ServiceCallResult::Status::Error);
  CHECK(ctx, e2.errorCode == "conflict");
  CHECK(ctx, e2.errorMessage == "async boom");

  // Unknown service preserves service_not_found.
  const auto e3 = runner.call("missing.service");
  CHECK(ctx, !e3.ok());
  CHECK(ctx, e3.errorCode == "service_not_found");

  // Context was NOT discarded after normal JS errors and still works.
  CHECK(ctx, runner.contextLoads() == 1);
  const auto ok = runner.call("echo.sync", R"({"after":"errors"})");
  CHECK(ctx, ok.ok());
  CHECK(ctx, Json::parse(ok.json)["echoed"]["after"] == "errors");
}

void reportsMissingDispatcherAndMissingBundle(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path noService = dir.writeFile("noservice.mjs", kNoServiceGuestScript);

  {
    gr::HostOptions options;
    options.spareContext = false;
    gr::GraphRunner runner(noService.string(), std::move(options));
    CHECK(ctx, runner.waitUntilLoaded(10000));
    const auto res = runner.call("db.assets.list", "{}");
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::ServiceCallResult::Status::Error);
    CHECK(ctx, res.errorCode == "service_not_supported");
    CHECK(ctx, runner.contextLoads() == 1);
  }

  {
    gr::HostOptions options;
    options.spareContext = false;
    gr::GraphRunner runner((dir.path / "does-not-exist.mjs").string(), std::move(options));
    CHECK(ctx, !runner.waitUntilLoaded(10000));
    const auto res = runner.call("db.assets.list", "{}");
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::ServiceCallResult::Status::Error);
    CHECK(ctx, res.errorCode == "runner_unavailable");
  }
}

void cancelsRunningAndQueuedCallsAndTimesOut(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);

  gr::HostOptions options;
  options.spareContext = false;
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));

  // Shared completion tracker for async callbacks on the worker thread.
  struct Capture {
    std::mutex mutex;
    std::condition_variable cv;
    bool done = false;
    gr::ServiceCallResult result;

    void set(gr::ServiceCallResult r) {
      {
        std::lock_guard lock(mutex);
        result = std::move(r);
        done = true;
      }
      cv.notify_all();
    }
    bool wait(int timeoutMs = 10000) {
      std::unique_lock lock(mutex);
      return cv.wait_for(lock, std::chrono::milliseconds(timeoutMs * gr::test::timeBudgetScale()),
                         [this] { return done; });
    }
  };

  // Cooperative cancel of a running call + cancel of a queued call behind it.
  auto runningCap = std::make_shared<Capture>();
  auto queuedCap = std::make_shared<Capture>();
  const uint64_t id1 = runner.callAsync("wait.cancellable", "{}",
                                        [runningCap](gr::ServiceCallResult r) { runningCap->set(std::move(r)); });
  const uint64_t id2 = runner.callAsync("echo.sync", R"({"q":1})",
                                        [queuedCap](gr::ServiceCallResult r) { queuedCap->set(std::move(r)); });
  CHECK(ctx, id1 != 0 && id2 != 0 && id1 != id2);
  CHECK(ctx, runner.cancelCall(id2));
  std::this_thread::sleep_for(std::chrono::milliseconds(20));
  CHECK(ctx, runner.cancelCall(id1));

  CHECK(ctx, runningCap->wait());
  CHECK(ctx, queuedCap->wait());
  CHECK(ctx, runningCap->result.status == gr::ServiceCallResult::Status::Cancelled);
  CHECK(ctx, runningCap->result.errorCode == "call_cancelled");
  CHECK(ctx, queuedCap->result.status == gr::ServiceCallResult::Status::Cancelled);
  CHECK(ctx, queuedCap->result.errorCode == "call_cancelled");
  // Clean cooperative cancel kept the JS context.
  CHECK(ctx, runner.contextLoads() == 1);
  CHECK(ctx, !runner.cancelCall(id1));
  CHECK(ctx, !runner.cancelCall(0));

  // Synchronous timeout returns Cancelled ("call_timeout") and cancels the call.
  const auto timedOut = runner.call("wait.cancellable", "{}", 40);
  CHECK(ctx, timedOut.status == gr::ServiceCallResult::Status::Cancelled);
  CHECK(ctx, timedOut.errorCode == "call_timeout");

  // Stalled promise (no timers, no external work) fails with call_stalled and
  // reloads the context so subsequent calls still succeed.
  const auto stalled = runner.call("stall.forever", "{}");
  CHECK(ctx, stalled.status == gr::ServiceCallResult::Status::Error);
  CHECK(ctx, stalled.errorCode == "call_stalled");

  const auto afterStall = runner.call("echo.sync", R"({"recovered":true})");
  CHECK(ctx, afterStall.ok());
  CHECK(ctx, Json::parse(afterStall.json)["echoed"]["recovered"] == true);
  CHECK(ctx, runner.contextLoads() >= 2);

  // Uncooperative tight loop is forcibly interrupted after the cancel grace
  // period, discards the context, reloads, and serves the next call.
  const int loadsBeforeSpin = runner.contextLoads();
  auto spinCap = std::make_shared<Capture>();
  const uint64_t spinId = runner.callAsync(
      "spin.forever", "{}", [spinCap](gr::ServiceCallResult r) { spinCap->set(std::move(r)); });
  std::this_thread::sleep_for(std::chrono::milliseconds(30));
  CHECK(ctx, runner.cancelCall(spinId));
  CHECK(ctx, spinCap->wait(10000));
  CHECK(ctx, spinCap->result.status == gr::ServiceCallResult::Status::Cancelled);
  CHECK(ctx, spinCap->result.errorCode == "call_cancelled");

  const auto afterSpin = runner.call("echo.sync", R"({"afterSpin":true})");
  CHECK(ctx, afterSpin.ok());
  CHECK(ctx, Json::parse(afterSpin.json)["echoed"]["afterSpin"] == true);
  CHECK(ctx, runner.contextLoads() > loadsBeforeSpin);
}

void stopsPendingCallsOnDestructionAndRejectsReentrantCall(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);

  // Thread-safe capture shared with callbacks that fire during ~GraphRunner().
  struct Capture {
    std::mutex mutex;
    int count = 0;
    gr::ServiceCallResult result;
  };
  auto runningCap = std::make_shared<Capture>();
  auto queuedCap = std::make_shared<Capture>();
  auto reentrantCap = std::make_shared<Capture>();

  {
    gr::HostOptions options;
    options.spareContext = false;
    // Shared with the re-entrant callback below via std::weak_ptr so no raw
    // pointer is captured across threads.
    auto runner = std::make_shared<gr::GraphRunner>(bundle.string(), std::move(options));
    CHECK(ctx, runner->waitUntilLoaded(10000));

    // Re-entrant synchronous call() from inside a worker callback must fail
    // immediately instead of deadlocking.
    struct DoneFlag {
      std::mutex mutex;
      std::condition_variable cv;
      bool done = false;
    };
    auto flag = std::make_shared<DoneFlag>();
    std::weak_ptr<gr::GraphRunner> weakRunner = runner;
    runner->callAsync("echo.sync", "{}", [weakRunner, reentrantCap, flag](gr::ServiceCallResult) {
      if (auto held = weakRunner.lock()) {
        auto nested = held->call("echo.sync", "{}");
        std::lock_guard lock(reentrantCap->mutex);
        reentrantCap->result = std::move(nested);
        ++reentrantCap->count;
      }
      {
        std::lock_guard lock(flag->mutex);
        flag->done = true;
      }
      flag->cv.notify_one();
    });
    {
      std::unique_lock lock(flag->mutex);
      CHECK(ctx, flag->cv.wait_for(lock, std::chrono::seconds(10), [&flag] { return flag->done; }));
    }
    CHECK(ctx, reentrantCap->count == 1);
    CHECK(ctx, reentrantCap->result.status == gr::ServiceCallResult::Status::Error);
    CHECK(ctx, reentrantCap->result.errorCode == "reentrant_call");

    // Start one long-running call and one queued call, then destroy runner.
    runner->callAsync("wait.cancellable", "{}", [runningCap](gr::ServiceCallResult r) {
      std::lock_guard lock(runningCap->mutex);
      runningCap->result = std::move(r);
      ++runningCap->count;
    });
    runner->callAsync("echo.sync", "{}", [queuedCap](gr::ServiceCallResult r) {
      std::lock_guard lock(queuedCap->mutex);
      queuedCap->result = std::move(r);
      ++queuedCap->count;
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
  }

  // After ~GraphRunner() returns, both callbacks have run exactly once with Stopped.
  CHECK(ctx, runningCap->count == 1);
  CHECK(ctx, runningCap->result.status == gr::ServiceCallResult::Status::Stopped);
  CHECK(ctx, runningCap->result.errorCode == "runner_stopped");
  CHECK(ctx, queuedCap->count == 1);
  CHECK(ctx, queuedCap->result.status == gr::ServiceCallResult::Status::Stopped);
  CHECK(ctx, queuedCap->result.errorCode == "runner_stopped");
}

void integratesWithSqliteSchemaGuard(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", kServiceGuestScript);
  const fs::path goodDb = dir.path / "good.sqlite3";
  const fs::path badDb = dir.path / "bad.sqlite3";

  const std::string ddl =
      "CREATE TABLE _nodetool_migrations ("
      "version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, "
      "applied_at TEXT NOT NULL, execution_time_ms INTEGER NOT NULL, baselined INTEGER DEFAULT 0);";
  CHECK(ctx, execSql(goodDb,
                     ddl + "INSERT INTO _nodetool_migrations VALUES "
                           "('20261206_000002', 'latest', 'abc', '2026-12-02T00:00:00Z', 1, 0);"));
  CHECK(ctx, execSql(badDb,
                     ddl + "INSERT INTO _nodetool_migrations VALUES "
                           "('20261201_000001', 'stale', 'abc', '2026-12-01T00:00:00Z', 1, 0);"));

  gr::HostOptions options;
  options.spareContext = false;
  options.sqliteDirectory = dir.path.string();
  options.sqliteSchemaGuard.expectedVersion = "20261206_000002";
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));

  const auto ok = runner.call("db.openCheck", R"({"file":"good.sqlite3"})");
  CHECK(ctx, ok.ok());
  CHECK(ctx, Json::parse(ok.json)["version"] == "20261206_000002");

  const auto refused = runner.call("db.openCheck", R"({"file":"bad.sqlite3"})");
  CHECK(ctx, !refused.ok());
  CHECK(ctx, refused.status == gr::ServiceCallResult::Status::Error);
  CHECK(ctx, refused.errorMessage.find("SQLITE_SCHEMA") != std::string::npos);
  CHECK(ctx, refused.errorMessage.find("schema_version_mismatch") != std::string::npos);
  CHECK(ctx, runner.contextLoads() == 1);
}

// ASTRA-GR-7 / SOL-GR-9: the former string sentinel must NOT stop the worker
// via public call()/callAsync(), and internal stopForFastExit() must cleanly
// drain queued calls with Stopped and reject subsequent calls immediately.
void publicSentinelDoesNotStopAndFastExitDrainsCleanly(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path bundle = dir.writeFile("guest.mjs", R"JS(
globalThis.__nodetool = {
  types() { return Promise.resolve("{}"); },
  callService(service, reqJson) {
    if (service === "echo") return reqJson;
    if (service === "slow") {
      return new Promise((resolve) => setTimeout(() => resolve('"late"'), 3000));
    }
    const err = new Error("unknown service: " + service);
    err.code = "unknown_service";
    throw err;
  }
};
)JS");
  gr::HostOptions options;
  options.spareContext = false;
  gr::GraphRunner runner(bundle.string(), std::move(options));
  CHECK(ctx, runner.waitUntilLoaded(10000));

  // Submitting the former sentinel string through public call() must be treated
  // as an ordinary unknown service and leave the runner healthy.
  const auto sentinelRes = runner.call("\x01__gr_cli_fast_exit__", "{}");
  CHECK(ctx, sentinelRes.status == gr::ServiceCallResult::Status::Error);
  CHECK(ctx, sentinelRes.errorCode == "unknown_service");

  const auto aliveRes = runner.call("echo", R"({"ok":1})");
  CHECK(ctx, aliveRes.ok());
  CHECK(ctx, aliveRes.json == R"({"ok":1})");

  // Queue a slow call and a second queued call, then trigger internal
  // stopForFastExit(): every queued request must receive its callback with
  // Cancelled/Stopped, and any subsequent call() must return Stopped at once.
  std::atomic<int> delivered{0};
  gr::ServiceCallResult::Status queuedStatus = gr::ServiceCallResult::Status::Ok;
  runner.callAsync("slow", "{}", [&](gr::ServiceCallResult) { delivered.fetch_add(1); });
  runner.callAsync("echo", "{}", [&](gr::ServiceCallResult r) {
    queuedStatus = r.status;
    delivered.fetch_add(1);
  });

  gr::detail::stopForFastExit(runner);
  CHECK(ctx, delivered.load() == 2);
  CHECK(ctx, queuedStatus == gr::ServiceCallResult::Status::Stopped);

  // Subsequent synchronous call with default infinite timeout (-1) must NOT hang.
  const auto afterStop = runner.call("echo", "{}");
  CHECK(ctx, afterStop.status == gr::ServiceCallResult::Status::Stopped);
  CHECK(ctx, afterStop.errorCode == "runner_stopped");
}

}  // namespace

int main() {
  try {
    TestContext ctx;
    const std::vector<std::pair<const char*, std::function<void(TestContext&)>>> tests = {
        {"invokesSyncAndAsyncServices", invokesSyncAndAsyncServices},
        {"collectsGarbageAfterEachCall", collectsGarbageAfterEachCall},
        {"collectsOnlyWhenIdleAndGrown", collectsOnlyWhenIdleAndGrown},
        {"runsAsyncHostOperationsOnIoLane", runsAsyncHostOperationsOnIoLane},
        {"reportsStructuredErrorsAndKeepsContext", reportsStructuredErrorsAndKeepsContext},
        {"reportsMissingDispatcherAndMissingBundle", reportsMissingDispatcherAndMissingBundle},
        {"cancelsRunningAndQueuedCallsAndTimesOut", cancelsRunningAndQueuedCallsAndTimesOut},
        {"stopsPendingCallsOnDestructionAndRejectsReentrantCall",
         stopsPendingCallsOnDestructionAndRejectsReentrantCall},
        {"integratesWithSqliteSchemaGuard", integratesWithSqliteSchemaGuard},
        {"publicSentinelDoesNotStopAndFastExitDrainsCleanly",
         publicSentinelDoesNotStopAndFastExitDrainsCleanly},
    };
    for (const auto& [name, fn] : tests) {
      const int before = ctx.failures;
      fn(ctx);
      std::fprintf(stderr, "%s %s\n", ctx.failures == before ? "PASS" : "FAIL", name);
    }
    std::fprintf(stderr, "%d checks, %d failed\n", ctx.checks, ctx.failures);
    return ctx.failures == 0 ? 0 : 1;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "Unhandled exception: %s\n", e.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "Unhandled unknown exception\n");
    return 1;
  }
}
