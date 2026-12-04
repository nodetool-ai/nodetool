#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>

namespace nodetool::documents::local::internal {

// Reusable loopback HTTP probe client backed by one nodetool::net::Client
// restricted to EgressPolicy::loopbackOnly({"/ready"}).
// Thread affinity: one owning thread at a time (the WriterOwner coordinator thread).
class ProbeClient {
public:
    explicit ProbeClient(std::chrono::milliseconds defaultTimeout = std::chrono::milliseconds(500));
    ~ProbeClient();
    ProbeClient(const ProbeClient&) = delete;
    ProbeClient& operator=(const ProbeClient&) = delete;
    ProbeClient(ProbeClient&&) noexcept;
    ProbeClient& operator=(ProbeClient&&) noexcept;

    struct Impl;
    Impl* impl() noexcept { return m_impl.get(); }

private:
    std::unique_ptr<Impl> m_impl;
};

// Resolves the canonical path of a SQLite database file (following symlinks in existing components).
// Pure and thread-safe.
std::filesystem::path canonicalDatabasePath(const std::filesystem::path& database);

// Cheap existence check for `<dataDir>/server.instance.json` without parsing or network I/O.
bool hasServerInstanceFile(const std::filesystem::path& dataDir);

// Immutable metadata parsed from `<dataDir>/server.instance.json`.
struct ServerInstanceInfo {
    std::filesystem::path dataDir;
    std::string secret;         // 64 lowercase hex characters (HMAC-SHA256 key)
    std::string schemaVersion;
    std::string baseUrl;        // optional loopback base URL if present in JSON
    std::uint16_t port = 0;     // optional loopback port if present in JSON
    std::string dbPath;         // optional canonical SQLite DB path if present in JSON
    std::string instanceId;     // optional instance identifier if present in JSON
};

// Classification of a loopback GET /ready probe.
enum class ReadyStatus : std::uint8_t {
    NoServer,         // unreachable, timed out, cancelled, refused by egress, or non-2xx
    MatchedInstance,  // 200 OK and HMAC-SHA256 proof matched server.instance.json
    OtherServer,      // 200 OK without a matching instance proof
};

// Immutable result of probing a local server's /ready endpoint.
struct ReadyProbeResult {
    ReadyStatus status = ReadyStatus::NoServer;
    std::string baseUrl;
    std::string instanceSecret;
    std::string schemaVersion;
};

// Reads and validates `<dataDir>/server.instance.json` (regular owner-only file on POSIX,
// 64-hex secret). Returns std::nullopt if absent, unreadable, or invalid.
// Pure and thread-safe.
std::optional<ServerInstanceInfo> readServerInstance(const std::filesystem::path& dataDir);

// Probes `GET <baseUrl>/ready` via nodetool::net::Client restricted by
// EgressPolicy::loopbackOnly({"/ready"}). When `expected` is provided, sends an
// x-nodetool-instance-nonce challenge and verifies x-nodetool-instance-proof in
// constant time. When `reusableClient` is non-null, reuses its network worker thread.
// Cancellable via `stop`. Safe to call from any worker/lane thread.
ReadyProbeResult probeReady(std::string_view baseUrl, const std::optional<ServerInstanceInfo>& expected,
                            std::chrono::milliseconds timeout, std::stop_token stop = {},
                            ProbeClient* reusableClient = nullptr,
                            const std::filesystem::path& expectedDatabase = {});

// Reads `<dirname(canonicalDbPath)>/server.instance.json` (falling back to `dataDir`),
// verifies `dbPath` and `/ready` `db_path` when present, resolves candidate loopback base URLs
// from configuredBaseUrl / configuredPort / instance JSON, and probes GET /ready.
ReadyProbeResult probeLocalDataDir(const std::filesystem::path& dataDir, std::uint16_t configuredPort,
                                   std::string_view configuredBaseUrl, std::chrono::milliseconds timeout,
                                   std::stop_token stop = {}, ProbeClient* reusableClient = nullptr,
                                   const std::filesystem::path& database = {});

} // namespace nodetool::documents::local::internal
