#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>

namespace nodetool::documents::local::internal {

// Immutable metadata parsed from `<dataDir>/server.instance.json`.
struct ServerInstanceInfo {
    std::filesystem::path dataDir;
    std::string secret;         // 64 lowercase hex characters (HMAC-SHA256 key)
    std::string schemaVersion;
    std::string baseUrl;        // optional loopback base URL if present in JSON
    std::uint16_t port = 0;     // optional loopback port if present in JSON
    std::string instanceId;     // optional instance identifier if present in JSON
};

// Classification of a loopback GET /ready probe.
enum class ReadyStatus : std::uint8_t {
    NoServer,         // unreachable, timed out, cancelled, refused by egress, or non-2xx
    MatchedInstance,  // 200 OK and HMAC-SHA256 proof matched server.instance.json
    ChangeLogServer,  // 200 OK with x-nodetool-change-log: 1, no matching instance proof
    OlderServer,      // 200 OK without x-nodetool-change-log: 1 and no matching instance proof
};

// Immutable result of probing a local server's /ready endpoint.
struct ReadyProbeResult {
    ReadyStatus status = ReadyStatus::NoServer;
    std::string baseUrl;
    std::string instanceSecret;
    std::string schemaVersion;
    bool hasChangeLog = false;
};

// Reads and validates `<dataDir>/server.instance.json` (regular owner-only file on POSIX,
// 64-hex secret). Returns std::nullopt if absent, unreadable, or invalid.
// Pure and thread-safe.
std::optional<ServerInstanceInfo> readServerInstance(const std::filesystem::path& dataDir);

// Probes `GET <baseUrl>/ready` via nodetool::net::Client restricted by
// EgressPolicy::loopbackOnly({"/ready"}). When `expected` is provided, sends an
// x-nodetool-instance-nonce challenge and verifies x-nodetool-instance-proof in
// constant time. Cancellable via `stop`. Safe to call from any worker/lane thread.
ReadyProbeResult probeReady(std::string_view baseUrl, const std::optional<ServerInstanceInfo>& expected,
                            std::chrono::milliseconds timeout, std::stop_token stop = {});

// Reads `<dataDir>/server.instance.json`, resolves the candidate loopback base URL
// from configuredBaseUrl / configuredPort / instance JSON, and probes GET /ready.
ReadyProbeResult probeLocalDataDir(const std::filesystem::path& dataDir, std::uint16_t configuredPort,
                                   std::string_view configuredBaseUrl, std::chrono::milliseconds timeout,
                                   std::stop_token stop = {});

} // namespace nodetool::documents::local::internal
