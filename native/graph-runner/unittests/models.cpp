#include "host/capabilities.h"
#include "host/sqlite.h"
#include "js/engine.h"
#include "kernel/guest.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <mutex>
#include <thread>
#include <unistd.h>

namespace {

// ASTRA-R4-GR-12: verify openModelRepository (guest/host/models.mjs) keeps the
// registered interruptible busyWait handler across WAL transition instead of
// replacing it with PRAGMA busy_timeout.
void verifyOpenModelRepositoryWalCancel(const std::filesystem::path& parentRoot,
                                        const std::string& bundleSource,
                                        const char* bundleName) {
  const std::filesystem::path root = parentRoot / "wal_cancel_sub";
  std::filesystem::create_directories(root / "assets");
  const std::string dbPath = (root / "wal_cancel_models.sqlite").string();
  gr::HostOptions baseOpts;
  baseOpts.workspaceDir = root.string();
  baseOpts.sqliteDirectory = root.string();
  baseOpts.assetDir = (root / "assets").string();
  {
    auto seedEngine = gr::js::createQuickJsEngine();
    gr::Guest seedGuest(*seedEngine, baseOpts);
    seedEngine->evaluateScript(
        "const db = __host.sqlite.open('wal_cancel_models.sqlite', false, false, 0);"
        "__host.sqlite.exec(db, 'PRAGMA journal_mode = DELETE; CREATE TABLE p (x INT); INSERT INTO p VALUES (1);');"
        "__host.sqlite.close(db);",
        "seed.js");
  }

  // Stack-owned synchronization shared between test thread and reader thread;
  // reader is joined before leaving scope.
  std::mutex readerMu;
  std::condition_variable readerCv;
  bool readerReady = false;
  bool releaseReader = false;
  std::string readerError;
  std::thread reader([&] {
    auto rEngine = gr::js::createQuickJsEngine();
    gr::Guest rGuest(*rEngine, baseOpts);
    std::string err;
    try {
      rEngine->evaluateScript(
          "const db = __host.sqlite.open('wal_cancel_models.sqlite', false, true, 0);"
          "__host.sqlite.exec(db, 'BEGIN DEFERRED');"
          "const q = __host.sqlite.prepare(db, 'SELECT x FROM p', false);"
          "__host.sqlite.query(q.id, [], '', false, 0);"
          "__host.sqlite.finalize(q.id);"
          "globalThis.__db = db;",
          "reader.js");
    } catch (const std::exception& ex) {
      err = ex.what();
    }
    {
      std::lock_guard lock(readerMu);
      readerError = err;
      readerReady = true;
    }
    readerCv.notify_all();
    {
      std::unique_lock lock(readerMu);
      readerCv.wait(lock, [&] { return releaseReader; });
    }
    if (err.empty()) {
      try {
        rEngine->evaluateScript(
            "__host.sqlite.exec(globalThis.__db, 'ROLLBACK'); __host.sqlite.close(globalThis.__db);",
            "reader-close.js");
      } catch (const std::exception& ex) {
        std::fprintf(stderr, "openModelRepository reader cleanup failed: %s\n", ex.what());
      } catch (...) {
        std::fprintf(stderr, "openModelRepository reader cleanup failed with unknown exception\n");
      }
    }
  });

  {
    std::unique_lock lock(readerMu);
    readerCv.wait(lock, [&] { return readerReady; });
  }
  if (!readerError.empty()) {
    {
      std::lock_guard lock(readerMu);
      releaseReader = true;
    }
    readerCv.notify_all();
    reader.join();
    throw std::runtime_error("openModelRepository reader setup failed: " + readerError);
  }

  auto connections = std::make_shared<gr::SqliteConnections>();
  gr::HostOptions waitOpts = baseOpts;
  waitOpts.sqliteConnections = connections;

  // Synchronization shared between busyWait hook and canceller thread;
  // canceller is joined before leaving scope.
  std::mutex cancelMu;
  std::condition_variable cancelCv;
  bool enteredBusyWait = false;
  bool interruptDone = false;
  bool cancelAborted = false;
  std::atomic<int> busyHits{0};

  std::thread canceller([&] {
    std::unique_lock lock(cancelMu);
    cancelCv.wait(lock, [&] { return enteredBusyWait || cancelAborted; });
    if (!enteredBusyWait) return;
    lock.unlock();
    connections->interruptAll();
    lock.lock();
    interruptDone = true;
    cancelCv.notify_all();
  });

  std::string waitResult;
  std::chrono::milliseconds::rep elapsedMs = 0;
  try {
    auto engine = gr::js::createQuickJsEngine();
    engine->set(engine->global(), "__modelRoot", engine->string(root.string()));
    gr::host::setSqliteBusyWaitHook(*engine, [&](int count) {
      busyHits.fetch_add(1, std::memory_order_relaxed);
      if (count == 0) {
        std::unique_lock lock(cancelMu);
        enteredBusyWait = true;
        cancelCv.notify_all();
        cancelCv.wait(lock, [&] { return interruptDone || cancelAborted; });
      }
    });
    gr::Guest guest(*engine, waitOpts);
    guest.load(std::vector<uint8_t>(bundleSource.begin(), bundleSource.end()), bundleName);
    engine->set(engine->global(), "__walCancelDbPath", engine->string(dbPath));
    // Measure only the interrupted openModelRepository call, excluding QuickJS
    // startup and bundle compilation time on busy CI runners.
    const auto t0 = std::chrono::steady_clock::now();
    waitResult = engine->toString(engine->evaluateScript(
        "(() => { try { globalThis.__openModelRepository(globalThis.__walCancelDbPath, 'alice'); return 'unexpected'; } "
        "catch (e) { return (e.code || '') + ':' + (e.errstr || '') + ':' + (e.message || ''); } })()",
        "open-model-cancel.js"));
    elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                    std::chrono::steady_clock::now() - t0)
                    .count();
  } catch (...) {
    {
      std::lock_guard lock(cancelMu);
      cancelAborted = true;
    }
    cancelCv.notify_all();
    canceller.join();
    {
      std::lock_guard lock(readerMu);
      releaseReader = true;
    }
    readerCv.notify_all();
    reader.join();
    throw;
  }
  {
    std::lock_guard lock(cancelMu);
    cancelAborted = true;
  }
  cancelCv.notify_all();
  canceller.join();
  {
    std::lock_guard lock(readerMu);
    releaseReader = true;
  }
  readerCv.notify_all();
  reader.join();

  if (!enteredBusyWait || !interruptDone || busyHits.load() < 1 || elapsedMs >= 3000) {
    throw std::runtime_error(
        "openModelRepository did not interrupt pending busyWait promptly (elapsedMs=" +
        std::to_string(elapsedMs) +
        ", enteredBusyWait=" + std::string(enteredBusyWait ? "true" : "false") +
        ", interruptDone=" + std::string(interruptDone ? "true" : "false") +
        ", busyHits=" + std::to_string(busyHits.load()) +
        ", waitResult=" + waitResult + ")");
  }
  if (waitResult.find("SQLITE_INTERRUPT") == std::string::npos &&
      waitResult.find("SQLITE_BUSY") == std::string::npos) {
    throw std::runtime_error("unexpected openModelRepository cancel result: " + waitResult);
  }
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2 || argc > 3 || (argc == 3 && std::string(argv[2]) != "--no-sqlite")) return 2;
  namespace fs = std::filesystem;
  std::string pattern = (fs::temp_directory_path() / "gr-models-XXXXXX").string();
  const char* temp = mkdtemp(pattern.data());
  if (!temp) return 2;
  const fs::path root(temp);
  try {
    fs::create_directories(root / "assets");
    gr::HostOptions options;
    options.workspaceDir = root.string();
    options.sqliteDirectory = root.string();
    options.assetDir = (root / "assets").string();
    auto engine = gr::js::createQuickJsEngine();
    engine->set(engine->global(), "__modelRoot", engine->string(root.string()));
    gr::Guest guest(*engine, options);
    if (argc == 3 && std::string(argv[2]) == "--no-sqlite") {
      const auto host = engine->get(engine->global(), "__host");
      engine->set(host, "sqlite", engine->undefined());
    }
    std::ifstream file(argv[1]);
    const std::string source{std::istreambuf_iterator<char>(file), {}};
    if (source.empty()) throw std::runtime_error("Empty model test bundle");
    guest.load(std::vector<uint8_t>(source.begin(), source.end()), argv[1]);
    const std::string checks = engine->toString(engine->evaluateScript("String(globalThis.__modelChecks)", "checks.js"));
    if (checks == "undefined" || checks == "0") throw std::runtime_error("Model tests did not finish");
    std::printf("parity: %s\n", engine->toString(engine->evaluateScript("globalThis.__modelParity", "parity.js")).c_str());
    std::printf("documents: %s\n", engine->toString(engine->evaluateScript("globalThis.__documentParity", "documents.js")).c_str());
    std::printf("models: %s checks passed\n", checks.c_str());
    if (argc == 2) {
      verifyOpenModelRepositoryWalCancel(root, source, argv[1]);
    }
    fs::remove_all(root);
    return 0;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "%s\n", error.what());
    fs::remove_all(root);
    return 1;
  }
}
