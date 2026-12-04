#include "server_probe.h"

#include "identity_write.h"

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <fstream>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <string>
#include <string_view>
#include <utility>

#ifndef _WIN32
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::documents::local::internal {
namespace {

constexpr std::size_t kMaxInstanceFileBytes = 4096;
constexpr std::uint64_t kMaxReadyResponseBytes = 65536;

bool isLowerHex(std::string_view text) noexcept {
    return std::ranges::all_of(text, [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

std::string_view trimAscii(std::string_view text) noexcept {
    while (!text.empty() && (text.front() == ' ' || text.front() == '\t' || text.front() == '\r' || text.front() == '\n')) {
        text.remove_prefix(1);
    }
    while (!text.empty() && (text.back() == ' ' || text.back() == '\t' || text.back() == '\r' || text.back() == '\n')) {
        text.remove_suffix(1);
    }
    return text;
}

std::string jsonString(const nlohmann::json& obj, std::string_view key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_string()) return {};
    return it->get<std::string>();
}

std::uint16_t jsonPort(const nlohmann::json& obj, std::string_view key) {
    if (!obj.is_object()) return 0;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number_integer()) return 0;
    const auto value = it->get<std::int64_t>();
    if (value <= 0 || value > 65535) return 0;
    return static_cast<std::uint16_t>(value);
}

std::optional<std::string> readSmallFile(const std::filesystem::path& path, std::size_t limit) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::string out;
    out.resize(limit + 1);
    in.read(out.data(), static_cast<std::streamsize>(out.size()));
    const auto got = static_cast<std::size_t>(in.gcount());
    if (got > limit) return std::nullopt;
    out.resize(got);
    return out;
}

std::string randomNonceHex() {
    std::random_device rd;
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (int i = 0; i < 8; ++i) {
        const std::uint32_t value = rd();
        for (int shift = 28; shift >= 0; shift -= 4) {
            out.push_back(kHex[(value >> static_cast<unsigned>(shift)) & 0xfU]);
        }
    }
    return out;
}

bool constantTimeEquals(std::string_view lhs, std::string_view rhs) noexcept {
    unsigned int diff = static_cast<unsigned int>(lhs.size() ^ rhs.size());
    const std::size_t shared = std::min(lhs.size(), rhs.size());
    for (std::size_t i = 0; i < shared; ++i) {
        diff |= static_cast<unsigned int>(static_cast<unsigned char>(lhs[i])) ^
                static_cast<unsigned int>(static_cast<unsigned char>(rhs[i]));
    }
    return diff == 0;
}

// Synchronously waits for one nodetool::net::Client::send call.
// Uses Op::forward + condition_variable so it works safely from any thread role.
Result<nodetool::net::Response> sendSync(nodetool::net::Client& client, nodetool::net::Request request,
                                         std::stop_token stop) {
    // Thread-safe one-shot handoff between net worker thread and calling thread.
    struct SyncSlot {
        std::mutex mutex;
        std::condition_variable cv;
        std::optional<Result<nodetool::net::Response>> value;  // guarded by mutex
    };
    auto slot = std::make_shared<SyncSlot>();
    (void)client.send(std::move(request), std::move(stop))
        .forward([slot](Result<nodetool::net::Response> result) {
            {
                std::lock_guard lock(slot->mutex);
                slot->value.emplace(std::move(result));
            }
            slot->cv.notify_one();
        });
    std::unique_lock lock(slot->mutex);
    slot->cv.wait(lock, [&] { return slot->value.has_value(); });
    if (!slot->value.has_value()) {
        return Error{Errc::Internal, "missing network response", {}};
    }
    return std::move(*slot->value);
}

nodetool::net::ClientOptions makeProbeClientOptions(std::chrono::milliseconds timeout) {
    const auto effectiveTimeout =
        timeout > std::chrono::milliseconds::zero() ? timeout : std::chrono::milliseconds(500);
    nodetool::net::ClientOptions clientOpts;
    clientOpts.maxConcurrent = 1;
    clientOpts.useSystemProxy = false;
    clientOpts.defaultConnectTimeout = effectiveTimeout;
    clientOpts.defaultTimeout = effectiveTimeout;
    clientOpts.egress = nodetool::net::EgressPolicy::loopbackOnly({"/ready"});
    return clientOpts;
}

} // namespace

// Owns one persistent loopback nodetool::net::Client for repeated /ready probes.
// Thread affinity: owning coordinator thread only.
struct ProbeClient::Impl {
    explicit Impl(std::chrono::milliseconds defaultTimeout)
        : client(makeProbeClientOptions(defaultTimeout)) {}

    nodetool::net::Client client;
};

ProbeClient::ProbeClient(std::chrono::milliseconds defaultTimeout)
    : m_impl(std::make_unique<Impl>(defaultTimeout)) {}

ProbeClient::~ProbeClient() = default;
ProbeClient::ProbeClient(ProbeClient&&) noexcept = default;
ProbeClient& ProbeClient::operator=(ProbeClient&&) noexcept = default;

bool hasServerInstanceFile(const std::filesystem::path& dataDir) {
    if (dataDir.empty()) return false;
    std::error_code ec;
    return std::filesystem::is_regular_file(dataDir / "server.instance.json", ec);
}

std::optional<ServerInstanceInfo> readServerInstance(const std::filesystem::path& dataDir) {
    if (dataDir.empty()) return std::nullopt;
    std::error_code ec;
    const auto canonical = std::filesystem::canonical(dataDir, ec);
    if (ec) return std::nullopt;
    const auto file = canonical / "server.instance.json";
#ifndef _WIN32
    struct stat info{};
    if (::lstat(file.c_str(), &info) != 0 || !S_ISREG(info.st_mode)) return std::nullopt;
    if (info.st_uid != ::geteuid() || (static_cast<unsigned>(info.st_mode) & 0077U) != 0) return std::nullopt;
#endif
    const auto contents = readSmallFile(file, kMaxInstanceFileBytes);
    if (!contents) return std::nullopt;
    const auto parsed = nlohmann::json::parse(*contents, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;

    const std::string secret = jsonString(parsed, "secret");
    if (secret.size() != 64 || !isLowerHex(secret)) return std::nullopt;

    ServerInstanceInfo out;
    out.dataDir = canonical;
    out.secret = secret;
    out.schemaVersion = jsonString(parsed, "schema_version");
    out.baseUrl = jsonString(parsed, "baseUrl");
    if (out.baseUrl.empty()) {
        out.baseUrl = jsonString(parsed, "url");
    }
    out.port = jsonPort(parsed, "port");
    out.instanceId = jsonString(parsed, "instanceId");
    if (out.instanceId.empty()) {
        out.instanceId = jsonString(parsed, "instance_id");
    }
    return out;
}

ReadyProbeResult probeReady(std::string_view baseUrl, const std::optional<ServerInstanceInfo>& expected,
                            std::chrono::milliseconds timeout, std::stop_token stop,
                            ProbeClient* reusableClient) {
    ReadyProbeResult none;
    if (baseUrl.empty() || stop.stop_requested()) return none;

    const std::string readyUrl = nodetool::net::resolveRedirectUrl(baseUrl, "/ready");
    if (readyUrl.empty()) return none;

    const auto effectiveTimeout =
        timeout > std::chrono::milliseconds::zero() ? timeout : std::chrono::milliseconds(500);

    std::unique_ptr<nodetool::net::Client> ephemeralClient;
    nodetool::net::Client* client = nullptr;
    if (reusableClient != nullptr && reusableClient->impl() != nullptr) {
        client = &reusableClient->impl()->client;
    } else {
        ephemeralClient = std::make_unique<nodetool::net::Client>(makeProbeClientOptions(effectiveTimeout));
        client = ephemeralClient.get();
    }

    nodetool::net::Request req;
    req.method = "GET";
    req.url = readyUrl;
    req.priority = Priority::Interactive;
    req.maxRedirects = 0;
    req.maxResponseBytes = kMaxReadyResponseBytes;
    req.connectTimeout = effectiveTimeout;
    req.timeout = effectiveTimeout;
    req.headers.push_back({"Connection", "close"});

    std::string nonce;
    if (expected && !expected->secret.empty()) {
        nonce = randomNonceHex();
        req.headers.push_back({"x-nodetool-instance-nonce", nonce});
    }

    auto response = sendSync(*client, std::move(req), std::move(stop));
    if (!response) return none;

    const auto& head = response.value().head;
    if (head.status < 200 || head.status >= 300) return none;

    const bool hasChangeLog = trimAscii(head.header("x-nodetool-change-log").value_or(std::string_view{})) == "1";
    const std::string resolvedOrigin = nodetool::net::originOf(readyUrl);

    if (expected && !expected->secret.empty() && !nonce.empty()) {
        const std::string expectedProof = server::internal::hmacSha256Hex(expected->secret, nonce);
        const std::string_view actualProof =
            trimAscii(head.header("x-nodetool-instance-proof").value_or(std::string_view{}));
        if (!actualProof.empty() && constantTimeEquals(actualProof, expectedProof)) {
            ReadyProbeResult matched;
            matched.status = ReadyStatus::MatchedInstance;
            matched.baseUrl = resolvedOrigin.empty() ? std::string(baseUrl) : resolvedOrigin;
            matched.instanceSecret = expected->secret;
            matched.schemaVersion = expected->schemaVersion;
            matched.hasChangeLog = hasChangeLog;
            return matched;
        }
    }

    ReadyProbeResult other;
    other.status = hasChangeLog ? ReadyStatus::ChangeLogServer : ReadyStatus::OlderServer;
    other.baseUrl = resolvedOrigin.empty() ? std::string(baseUrl) : resolvedOrigin;
    other.hasChangeLog = hasChangeLog;
    return other;
}

ReadyProbeResult probeLocalDataDir(const std::filesystem::path& dataDir, std::uint16_t configuredPort,
                                   std::string_view configuredBaseUrl, std::chrono::milliseconds timeout,
                                   std::stop_token stop, ProbeClient* reusableClient) {
    const auto instance = readServerInstance(dataDir);
    std::string instanceUrl;
    if (instance && !instance->baseUrl.empty()) {
        instanceUrl = instance->baseUrl;
    } else if (instance && instance->port != 0) {
        instanceUrl = "http://127.0.0.1:" + std::to_string(instance->port);
    }

    std::string candidateUrl;
    if (!configuredBaseUrl.empty()) {
        candidateUrl = std::string(configuredBaseUrl);
    } else if (configuredPort != 0) {
        candidateUrl = "http://127.0.0.1:" + std::to_string(configuredPort);
    } else if (!instanceUrl.empty()) {
        candidateUrl = instanceUrl;
    } else {
        return {};
    }

    auto result = probeReady(candidateUrl, instance, timeout, stop, reusableClient);
    if (result.status == ReadyStatus::NoServer && !stop.stop_requested() && !instanceUrl.empty() &&
        instanceUrl != candidateUrl) {
        return probeReady(instanceUrl, instance, timeout, std::move(stop), reusableClient);
    }
    return result;
}

} // namespace nodetool::documents::local::internal
