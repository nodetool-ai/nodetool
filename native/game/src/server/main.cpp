#include "network/WebSocketTransport.h"
#include "server/MatchServer.h"
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

// Async-signal-safe shutdown flag (no heap allocations or non-trivial destructor).
std::atomic<bool> gStopRequested{false};

void handleSignal(int) noexcept { gStopRequested.store(true, std::memory_order_relaxed); }

void printUsage(std::ostream &out) {
  out << "Usage: game-server --document <path> [options]\n"
      << "Options:\n"
      << "  --document <path>             Path to validated NativeGame JSON document (required)\n"
      << "  --manifest <path>             Optional asset manifest file for digest check\n"
      << "  --host <ipv4>                 Bind IPv4 address (default: 0.0.0.0)\n"
      << "  --port <u16>                  Bind TCP port, 0 for ephemeral (default: 7777)\n"
      << "  --max-players <1..16>         Maximum concurrent players (default: document or 4)\n"
      << "  --tick-rate <1..240>          Simulation ticks per second (default: 60)\n"
      << "  --snapshot-rate <1..tickRate> Snapshots per second (default: document or 20)\n"
      << "  --seed <u32>                  Deterministic RNG seed (default: 1)\n"
      << "  --telemetry-interval-ms <ms>  Structured telemetry log period, 0 disables (default: 5000)\n"
      << "  --max-ticks <n>               Exit cleanly after N ticks (0 = run until signal)\n"
      << "  --help                        Show this help message\n";
}

std::uint64_t monotonicNowMs() noexcept {
  const auto now = std::chrono::steady_clock::now().time_since_epoch();
  return static_cast<std::uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(now).count());
}

} // namespace

int main(int argc, char **argv) {
  using namespace nodetool::game;
  using namespace nodetool::game::net;
  using namespace nodetool::game::server;

  try {
    std::string documentPath;
    std::string manifestPath;
    std::string host = "0.0.0.0";
    std::uint16_t port = 7777;
    bool maxPlayersOverridden = false;
    bool tickRateOverridden = false;
    bool snapshotRateOverridden = false;
    MatchServerConfig config;
    std::uint64_t telemetryIntervalMs = 5000;
    std::uint64_t maxTicks = 0;
    for (int i = 1; i < argc; ++i) {
      const std::string_view arg = argv[i];
      if (arg == "--help" || arg == "-h") {
        printUsage(std::cout);
        return 0;
      }
      auto nextValue = [&](std::string_view flag) -> std::string_view {
        if (i + 1 >= argc) {
          throw std::runtime_error("Missing value for " + std::string(flag));
        }
        return argv[++i];
      };
      if (arg == "--document") {
        documentPath = std::string(nextValue(arg));
      } else if (arg == "--manifest") {
        manifestPath = std::string(nextValue(arg));
      } else if (arg == "--host") {
        host = std::string(nextValue(arg));
      } else if (arg == "--port") {
        const unsigned long val = std::stoul(std::string(nextValue(arg)));
        if (val > 65535ul) {
          throw std::runtime_error("Port out of range (0..65535)");
        }
        port = static_cast<std::uint16_t>(val);
      } else if (arg == "--max-players") {
        config.maxPlayers = static_cast<std::uint16_t>(std::stoul(std::string(nextValue(arg))));
        maxPlayersOverridden = true;
      } else if (arg == "--tick-rate") {
        config.tickRate = static_cast<std::uint16_t>(std::stoul(std::string(nextValue(arg))));
        tickRateOverridden = true;
      } else if (arg == "--snapshot-rate") {
        config.snapshotRate = static_cast<std::uint16_t>(std::stoul(std::string(nextValue(arg))));
        snapshotRateOverridden = true;
      } else if (arg == "--seed") {
        config.seed = static_cast<std::uint32_t>(std::stoul(std::string(nextValue(arg))));
      } else if (arg == "--telemetry-interval-ms") {
        telemetryIntervalMs = std::stoull(std::string(nextValue(arg)));
      } else if (arg == "--max-ticks") {
        maxTicks = std::stoull(std::string(nextValue(arg)));
      } else {
        throw std::runtime_error("Unknown option: " + std::string(arg));
      }
    }

    if (documentPath.empty()) {
      printUsage(std::cerr);
      return 2;
    }

    auto doc = MatchServer::loadDocumentFromFile(documentPath);

    // Apply authored multiplayer defaults unless explicitly overridden by CLI flags.
    const auto applyDocDefaults = [&](const std::optional<schema::NativeGameMultiplayerConfig> &mp) {
      if (!mp.has_value()) {
        return;
      }
      if (!maxPlayersOverridden && mp->maxPlayers >= 1 &&
          mp->maxPlayers <= static_cast<std::int64_t>(kMaxPlayers)) {
        config.maxPlayers = static_cast<std::uint16_t>(mp->maxPlayers);
      }
      if (!tickRateOverridden && mp->tickRate.has_value() && *mp->tickRate >= 1 &&
          *mp->tickRate <= 240) {
        config.tickRate = static_cast<std::uint16_t>(*mp->tickRate);
      }
      if (!snapshotRateOverridden && mp->snapshotRate >= 1 && mp->snapshotRate <= 240) {
        config.snapshotRate = static_cast<std::uint16_t>(mp->snapshotRate);
      }
      if (mp->reconnectGraceSeconds >= 0.0 && mp->reconnectGraceSeconds <= 600.0) {
        config.reconnectGraceMs = static_cast<std::uint32_t>(mp->reconnectGraceSeconds * 1000.0);
      }
    };
    if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&doc)) {
      applyDocDefaults(d3->multiplayer);
    } else if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(&doc)) {
      applyDocDefaults(d2->multiplayer);
    }

    std::string manifestDigest;
    if (!manifestPath.empty()) {
      manifestDigest = MatchServer::computeFileDigest(manifestPath);
    }

    auto sim =
        std::make_unique<SessionMatchSimulation>(std::move(doc), config.seed, manifestDigest);
    const std::string buildId = sim->buildIdentity();
    const std::string docDigest = sim->documentDigest();
    const std::string assetDigestVal = sim->assetManifestDigest();

    WebSocketServerTransport transport;
    if (!transport.listen(host, port)) {
      std::cerr << "game-server listen failed: " << transport.lastError() << '\n';
      return 1;
    }

    MatchServer server(config, std::move(sim), transport);

    std::signal(SIGINT, handleSignal);
    std::signal(SIGTERM, handleSignal);

    std::cout << "game-server ready host=" << host << " port=" << transport.boundPort()
              << " build=" << buildId << " documentDigest=" << docDigest
              << " assetManifestDigest=" << assetDigestVal
              << " maxPlayers=" << server.config().maxPlayers
              << " tickRate=" << server.config().tickRate
              << " snapshotRate=" << server.config().snapshotRate << std::endl;

    using Clock = std::chrono::steady_clock;
    const auto tickDuration =
        std::chrono::microseconds(1000000ULL / static_cast<std::uint64_t>(server.config().tickRate));
    auto nextTickAt = Clock::now();
    std::uint64_t lastTelemetryMs = monotonicNowMs();
    std::uint64_t executedTicks = 0;

    while (!gStopRequested.load(std::memory_order_relaxed)) {
      const auto nowTp = Clock::now();
      const std::uint64_t nowMs = monotonicNowMs();

      if (nowTp >= nextTickAt) {
        const auto step = server.stepOnce(nowMs);
        if (!step.succeeded) {
          std::cerr << "game-server tick=" << step.tick << " failed: " << step.errorMessage
                    << '\n';
        }
        executedTicks += 1;
        nextTickAt += tickDuration;
        // Clamp runaway drift if host paused > 250 ms.
        if (nowTp - nextTickAt > std::chrono::milliseconds(250)) {
          nextTickAt = nowTp + tickDuration;
        }
        if (telemetryIntervalMs > 0 && nowMs >= lastTelemetryMs + telemetryIntervalMs) {
          lastTelemetryMs = nowMs;
          std::cout << server.formatTelemetryLine() << std::endl;
        }
        if (maxTicks > 0 && executedTicks >= maxTicks) {
          break;
        }
      } else {
        const auto remainingMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                                     nextTickAt - nowTp)
                                     .count();
        const int waitMs = static_cast<int>(std::clamp<std::int64_t>(remainingMs, 1, 16));
        (void)transport.waitForActivity(waitMs);
        server.pollNetwork(monotonicNowMs());
      }
    }

    server.shutdown(monotonicNowMs());
    std::cout << server.formatTelemetryLine() << std::endl;
    transport.close();
    return 0;
  } catch (const std::exception &ex) {
    std::fputs("game-server error: ", stderr);
    std::fputs(ex.what(), stderr);
    std::fputc('\n', stderr);
    return 1;
  } catch (...) {
    std::fputs("game-server error: unknown exception\n", stderr);
    return 1;
  }
}
