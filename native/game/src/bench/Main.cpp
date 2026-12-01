#include "NativeGameJsonCodec.h"
#include "core/Session.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <numeric>
#include <type_traits>
#ifdef _WIN32
#include <psapi.h>
#include <windows.h>
#else
#include <sys/resource.h>
#include <sys/utsname.h>
#endif
using namespace nodetool::game;
namespace {
using Clock = std::chrono::steady_clock;
double elapsed(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}
std::int64_t documentRevision(const schema::NativeGameDocument &document) {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document)) {
    return doc3d->revision;
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document)) {
    return doc2d->revision;
  }
  throw Error("validation_error", "Unsupported document dimension");
}
void clearFrameGeneration(schema::NativeFrame &frame) noexcept {
  if (auto *frame3d = std::get_if<schema::NativeFrame3D>(&frame)) {
    frame3d->generation = 0;
  } else if (auto *frame2d = std::get_if<schema::NativeFrame2D>(&frame)) {
    frame2d->generation = 0;
  }
}
std::size_t frameEntityCount(const schema::NativeFrame &frame) noexcept {
  return std::visit(
      [](const auto &value) -> std::size_t {
        using T = std::decay_t<decltype(value)>;
        if constexpr (std::is_same_v<T, schema::NativeFrame3D> ||
                      std::is_same_v<T, schema::NativeFrame2D>) {
          return value.entities.size();
        }
        return 0;
      },
      frame);
}
Json stats(std::vector<double> values) {
  std::sort(values.begin(), values.end());
  return {{"samples", values.size()},
          {"p50Ms", values.at((values.size() - 1) / 2)},
          {"p95Ms", values.at(static_cast<std::size_t>(std::ceil(values.size() * .95)) - 1)},
          {"maxMs", values.back()},
          {"meanMs", std::accumulate(values.begin(), values.end(), 0.) / values.size()}};
}
} // namespace
int main(int argc, char **argv) {
  try {
    if (argc < 2) {
      throw Error("argument", "game-bench <document> [--ticks N] [--warmup N] [--max-p95-ms N]");
    }
    std::size_t ticks = 120, warmup = 30;
    double budget = 0;
    for (int i = 2; i < argc; i += 2) {
      if (i + 1 >= argc) {
        throw Error("argument", "Missing option value");
      }
      const std::string key = argv[i];
      if (key == "--ticks") {
        ticks = std::stoull(argv[i + 1]);
      } else if (key == "--warmup") {
        warmup = std::stoull(argv[i + 1]);
      } else if (key == "--max-p95-ms") {
        budget = std::stod(argv[i + 1]);
      } else {
        throw Error("argument", "Unknown benchmark option");
      }
    }
    if (ticks < 1 || ticks > 100000 || warmup > 10000 || !std::isfinite(budget) || budget < 0) {
      throw Error("argument", "Benchmark limits exceeded");
    }
    std::ifstream input(argv[1]);
    Json rawDocument;
    input >> rawDocument;
    const auto typedDocument = validateDocumentTyped(rawDocument);
    const bool is2D = std::holds_alternative<schema::NativeGame2dDocument>(typedDocument);
    Document authored(typedDocument);
    std::vector<double> transactions;
    transactions.reserve(12);
    for (std::size_t i = 0; i < 12; ++i) {
      const auto revision = documentRevision(authored.typed());
      schema::NativeGameOperationSetTitle op;
      op.kind = "setTitle";
      op.title = "Benchmark " + std::to_string(i);
      TypedTransaction tx = [&]() -> TypedTransaction {
        if (is2D) {
          schema::NativeGame2dTransaction t;
          t.requestId = "bench-" + std::to_string(i);
          t.expectedRevision = revision;
          t.operations.push_back(std::move(op));
          return t;
        }
        schema::NativeGameTransaction t;
        t.requestId = "bench-" + std::to_string(i);
        t.expectedRevision = revision;
        t.operations.push_back(std::move(op));
        return t;
      }();
      const auto start = Clock::now();
      authored.transactTyped(tx);
      transactions.push_back(elapsed(start));
    }
    const auto openStart = Clock::now();
    Session session(typedDocument);
    const double openMs = elapsed(openStart);
    session.recordTimings(true);
    const TickInput emptyInput{};
    for (std::size_t i = 0; i < warmup; ++i) {
      session.stepTyped(emptyInput);
    }
    std::vector<double> inputSamples, checkpointSamples, scriptsSamples, commandsSamples,
        physicsSamples, spatialSyncSamples, lateUpdateSamples, gameplaySamples, presentationSamples,
        totalSamples;
    inputSamples.reserve(ticks);
    checkpointSamples.reserve(ticks);
    scriptsSamples.reserve(ticks);
    commandsSamples.reserve(ticks);
    physicsSamples.reserve(ticks);
    spatialSyncSamples.reserve(ticks);
    lateUpdateSamples.reserve(ticks);
    gameplaySamples.reserve(ticks);
    presentationSamples.reserve(ticks);
    totalSamples.reserve(ticks);
    std::vector<double> serialization;
    serialization.reserve(ticks);
    for (std::size_t i = 0; i < ticks; ++i) {
      const auto frame = session.stepTyped(emptyInput);
      const auto &t = session.timingsTyped();
      if (t.recorded) {
        inputSamples.push_back(t.inputMs);
        checkpointSamples.push_back(t.checkpointMs);
        scriptsSamples.push_back(t.scriptsMs);
        commandsSamples.push_back(t.commandsMs);
        physicsSamples.push_back(t.physicsMs);
        spatialSyncSamples.push_back(t.spatialSyncMs);
        lateUpdateSamples.push_back(t.lateUpdateMs);
        gameplaySamples.push_back(t.gameplayMs);
        presentationSamples.push_back(t.presentationMs);
        totalSamples.push_back(t.totalMs);
      }
      const auto start = Clock::now();
      const auto bytes = Json::to_msgpack(schema::toJson(frame));
      serialization.push_back(elapsed(start));
      if (bytes.size() > 16 * 1024 * 1024) {
        throw Error("resource_limit", "Presentation exceeds transport budget");
      }
    }
    const auto checkpoint = session.snapshotTyped();
    auto original = session.stepTyped(emptyInput);
    const auto restoreStart = Clock::now();
    session.restoreTyped(checkpoint);
    const double restoreMs = elapsed(restoreStart);
    auto resumed = session.stepTyped(emptyInput);
    clearFrameGeneration(resumed);
    clearFrameGeneration(original);
    if (resumed != original) {
      throw Error("replay_error", "Benchmark snapshot continuation differs");
    }
    const auto lifecycleStart = Clock::now();
    for (int cycle = 0; cycle < 20; ++cycle) {
      session.reloadTyped(typedDocument);
      const auto saved = session.snapshotTyped();
      session.stepTyped(emptyInput);
      session.restoreTyped(saved);
      session.stepTyped(emptyInput);
    }
    const double lifecycleMs = elapsed(lifecycleStart);
    Json measured = Json::object();
    if (!totalSamples.empty()) {
      measured["inputMs"] = stats(std::move(inputSamples));
      measured["checkpointMs"] = stats(std::move(checkpointSamples));
      measured["scriptsMs"] = stats(std::move(scriptsSamples));
      measured["commandsMs"] = stats(std::move(commandsSamples));
      measured["physicsMs"] = stats(std::move(physicsSamples));
      measured["spatialSyncMs"] = stats(std::move(spatialSyncSamples));
      measured["lateUpdateMs"] = stats(std::move(lateUpdateSamples));
      measured["gameplayMs"] = stats(std::move(gameplaySamples));
      measured["presentationMs"] = stats(std::move(presentationSamples));
      measured["totalMs"] = stats(std::move(totalSamples));
    }
    measured["msgpackEncodeMs"] = stats(serialization);
    measured["documentTransactionMs"] = stats(transactions);
    Json report = {{"engine", "native-cpp-1"},
                   {"configuration", GAME_BUILD_CONFIGURATION},
                   {"ticks", ticks},
                   {"warmup", warmup},
                   {"tickRate", 60},
                   {"clock", "steady_clock wall milliseconds"},
                   {"sampling", "serial fixed input ticks, p95 nearest rank"},
                   {"build", std::string(Session::buildIdentity())},
                   {"entities", frameEntityCount(session.frameTyped())},
                   {"openMs", openMs},
                   {"restoreMs", restoreMs},
                   {"reloadRestoreCycles", 20},
                   {"reloadRestoreMs", lifecycleMs},
                   {"timings", measured},
                   {"replayVerified", true},
                   {"luauExecutionMode", std::string(session.luauExecutionMode())},
                   {"luauCodeGenCompiledFunctions", session.luauCodeGenCompiledFunctions()},
                   {"luauCodeGenCodeBytes", session.luauCodeGenCodeBytes()},
                   {"luauCodeGenExecutedCalls", session.luauCodeGenExecutedCalls()},
                   {"gpu", nullptr},
                   {"resolution", nullptr},
                   {"gpuClaim", "headless simulation only"}};
#ifdef _WIN32
    PROCESS_MEMORY_COUNTERS memory{};
    GetProcessMemoryInfo(GetCurrentProcess(), &memory, sizeof(memory));
    report["peakRssBytes"] = memory.PeakWorkingSetSize;
    report["platform"] = "windows";
#else
    rusage usage{};
    getrusage(RUSAGE_SELF, &usage);
#ifdef __APPLE__
    report["peakRssBytes"] = usage.ru_maxrss;
#else
    report["peakRssBytes"] = static_cast<std::uint64_t>(usage.ru_maxrss) * 1024;
#endif
    utsname system{};
    uname(&system);
    report["platform"] = {
        {"os", system.sysname}, {"architecture", system.machine}, {"release", system.release}};
#endif
    const bool passed = budget == 0 || measured.at("totalMs").at("p95Ms").get<double>() <= budget;
    report["budget"] = {{"maxP95Ms", budget}, {"enforced", budget > 0}, {"passed", passed}};
    std::cout << report.dump() << '\n';
    return passed ? 0 : 2;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
