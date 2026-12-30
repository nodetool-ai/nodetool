#include "discovery.h"

#include "launch.h"
#include "nodetool/daemon/wire/errors.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <chrono>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string_view>
#include <thread>
#include <vector>

#if !defined(_WIN32)
#include <unistd.h>
#endif

namespace nodetool::daemon::detail {
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

namespace {

constexpr auto kHandshakeTimeout = std::chrono::seconds(5);
constexpr auto kLostRaceWindow = std::chrono::seconds(2);
// The write wait of 6.3 is 60 s. A contender waits for the drain a little longer.
constexpr auto kDrainWait = std::chrono::seconds(75);
// Section 6.5 caps upgrade retirement attempts at 2.
constexpr int kMaxRetireAttempts = 2;

Error cancelled() { return Error{Errc::Cancelled, "the client is shutting down", {}}; }

// Strict SemVer 2.0.0 comparison matching Daemon::isVersionNewer and TS isVersionNewer
// (daemon.md 6.5, ASTRA2-17): requires valid 3-part MAJOR.MINOR.PATCH cores without
// leading zeroes, ignores valid +build metadata, and compares numeric prerelease
// identifiers numerically. Returns true iff both are valid and `candidate` > `current`.
bool isVersionNewer(std::string_view candidate, std::string_view current) {
    struct PrereleaseId {
        std::string_view text;
        bool numeric = false;
    };
    struct ParsedVersion {
        std::array<std::uint64_t, 3> core{0, 0, 0};
        std::vector<PrereleaseId> prerelease;
        bool valid = false;
    };
    const auto isAsciiDigit = [](char c) noexcept { return c >= '0' && c <= '9'; };
    const auto isIdentChar = [](char c) noexcept {
        return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '-';
    };
    const auto isAsciiSpace = [](char c) noexcept {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
    };
    const auto parse = [&](std::string_view value) -> ParsedVersion {
        ParsedVersion out;
        if (value.empty() || isAsciiSpace(value.front()) || isAsciiSpace(value.back())) return out;
        if (const std::size_t plus = value.find('+'); plus != std::string_view::npos) {
            const std::string_view build = value.substr(plus + 1);
            if (build.empty()) return out;
            std::size_t pos = 0;
            while (true) {
                const std::size_t dot = std::min(build.find('.', pos), build.size());
                const std::string_view seg = build.substr(pos, dot - pos);
                if (seg.empty()) return out;
                for (char c : seg) {
                    if (!isIdentChar(c)) return out;
                }
                if (dot == build.size()) break;
                pos = dot + 1;
            }
            value = value.substr(0, plus);
        }
        std::string_view corePart = value;
        if (const std::size_t dash = value.find('-'); dash != std::string_view::npos) {
            corePart = value.substr(0, dash);
            const std::string_view prePart = value.substr(dash + 1);
            if (prePart.empty()) return out;
            std::size_t pos = 0;
            while (true) {
                const std::size_t dot = std::min(prePart.find('.', pos), prePart.size());
                const std::string_view seg = prePart.substr(pos, dot - pos);
                if (seg.empty()) return out;
                bool allDigits = true;
                for (char c : seg) {
                    if (!isIdentChar(c)) return out;
                    if (!isAsciiDigit(c)) allDigits = false;
                }
                if (allDigits && seg.size() > 1 && seg.front() == '0') return out;
                out.prerelease.push_back(PrereleaseId{seg, allDigits});
                if (dot == prePart.size()) break;
                pos = dot + 1;
            }
        }
        if (corePart.empty()) return out;
        std::size_t segIndex = 0;
        std::size_t pos = 0;
        while (true) {
            if (segIndex >= 3) return out;
            const std::size_t dot = std::min(corePart.find('.', pos), corePart.size());
            const std::string_view seg = corePart.substr(pos, dot - pos);
            if (seg.empty() || (seg.size() > 1 && seg.front() == '0')) return out;
            for (char c : seg) {
                if (!isAsciiDigit(c)) return out;
            }
            std::uint64_t num = 0;
            const auto [end, ec] = std::from_chars(seg.data(), seg.data() + seg.size(), num);
            if (ec != std::errc() || end != seg.data() + seg.size()) return out;
            out.core[segIndex++] = num;
            if (dot == corePart.size()) break;
            pos = dot + 1;
        }
        out.valid = (segIndex == 3);
        return out;
    };
    const ParsedVersion a = parse(candidate);
    const ParsedVersion b = parse(current);
    if (!a.valid || !b.valid) return false;
    for (std::size_t i = 0; i < 3; ++i) {
        if (a.core[i] != b.core[i]) return a.core[i] > b.core[i];
    }
    if (a.prerelease.empty() && b.prerelease.empty()) return false;
    if (a.prerelease.empty()) return true;
    if (b.prerelease.empty()) return false;
    const std::size_t shared = std::min(a.prerelease.size(), b.prerelease.size());
    for (std::size_t i = 0; i < shared; ++i) {
        const auto& ai = a.prerelease[i];
        const auto& bi = b.prerelease[i];
        if (ai.text == bi.text) continue;
        if (ai.numeric && bi.numeric) {
            if (ai.text.size() != bi.text.size()) return ai.text.size() > bi.text.size();
            return ai.text > bi.text;
        }
        if (ai.numeric != bi.numeric) return !ai.numeric;
        return ai.text > bi.text;
    }
    return a.prerelease.size() > b.prerelease.size();
}

bool sleepFor(std::chrono::milliseconds time, const std::atomic<bool>& stop) {
    const auto until = Clock::now() + time;
    while (Clock::now() < until) {
        if (stop.load()) return false;
        std::this_thread::sleep_for(std::min<Clock::duration>(std::chrono::milliseconds(10), until - Clock::now()));
    }
    return !stop.load();
}

#if defined(_WIN32)
constexpr std::string_view kMigrateExecutableName = "nodetool-migrate.exe";
#else
constexpr std::string_view kMigrateExecutableName = "nodetool-migrate";
#endif

bool hasSurroundingAsciiWhitespace(std::string_view value) noexcept {
    if (value.empty()) return false;
    const auto isSpace = [](char c) noexcept {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
    };
    return isSpace(value.front()) || isSpace(value.back());
}

bool isValidAbsolutePathString(std::string_view raw) noexcept {
    if (raw.empty() || hasSurroundingAsciiWhitespace(raw) || raw.find('\0') != std::string_view::npos) {
        return false;
    }
#if defined(_WIN32)
    const auto isAlpha = [](char c) noexcept { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'); };
    if (raw.size() >= 3 && isAlpha(raw[0]) && raw[1] == ':' && (raw[2] == '\\' || raw[2] == '/')) {
        return true;
    }
    if (raw.size() >= 5 && raw[0] == '\\' && raw[1] == '\\') {
        const std::string_view rest = raw.substr(2);
        const std::size_t sep = rest.find_first_of("\\/");
        if (sep == std::string_view::npos || sep == 0) return false;
        const std::string_view share = rest.substr(sep + 1);
        return !share.empty() && share.front() != '\\' && share.front() != '/';
    }
    return false;
#else
    return raw.front() == '/';
#endif
}

bool isRegularFile(const fs::path& path) {
    if (path.empty()) return false;
    std::error_code ec;
    return fs::is_regular_file(path, ec) && !ec;
}

bool isExecutableRegularFile(const fs::path& path) {
    if (!isRegularFile(path)) return false;
#if !defined(_WIN32)
    return ::access(path.c_str(), X_OK) == 0;
#else
    return true;
#endif
}

// Native equivalent of `@nodetool-ai/native-services/locator` companion validation for
// `nodetool-daemon` (ASTRA2-6): requires an absolute, non-whitespace-padded regular
// executable file accompanied by `descriptors.json`, `migrate.bin`, and executable
// `nodetool-migrate` in sibling/adjacent (or macOS `../Resources/modules/`) layouts.
Result<fs::path> validateDaemonSuccessor(const fs::path& candidate) {
    const std::string raw = wire::pathUtf8(candidate);
    if (!isValidAbsolutePathString(raw) || !candidate.is_absolute()) {
        return Error{Errc::NotFound,
                     "invalid nodetool-daemon path (must be an absolute path without surrounding whitespace): " + raw,
                     "invalid_override"};
    }
    if (!isRegularFile(candidate)) {
        return Error{Errc::NotFound, "nodetool-daemon executable was not found or is not a regular file: " + raw,
                     "invalid_override"};
    }
    if (!isExecutableRegularFile(candidate)) {
        return Error{Errc::NotFound, "nodetool-daemon is not executable: " + raw, "not_executable"};
    }

    const fs::path exeDir = candidate.parent_path();
    const auto hasModuleAsset = [&](std::string_view filename) -> bool {
        if (isRegularFile(exeDir / "modules" / filename)) return true;
#if defined(__APPLE__)
        if (isRegularFile(exeDir.parent_path() / "Resources" / "modules" / filename)) return true;
#endif
        return false;
    };

    if (!hasModuleAsset("descriptors.json")) {
        return Error{Errc::NotFound,
                     "nodetool-daemon installation is missing required companion asset modules/descriptors.json beside " +
                         raw,
                     "missing_asset"};
    }
    if (!hasModuleAsset("migrate.bin")) {
        return Error{Errc::NotFound,
                     "nodetool-daemon installation is missing required companion asset modules/migrate.bin beside " + raw,
                     "missing_asset"};
    }
    const fs::path migrateBin = exeDir / kMigrateExecutableName;
    if (!isRegularFile(migrateBin)) {
        return Error{Errc::NotFound,
                     "nodetool-daemon installation is missing required companion executable " +
                         std::string(kMigrateExecutableName) + " beside " + raw,
                     "missing_asset"};
    }
    if (!isExecutableRegularFile(migrateBin)) {
        return Error{Errc::NotFound,
                     "nodetool-daemon companion executable is not executable: " + wire::pathUtf8(migrateBin),
                     "not_executable"};
    }
    return candidate;
}

Result<fs::path> daemonBinary(const ConnectOptions& options) {
    if (!options.daemonPath.empty()) {
        return validateDaemonSuccessor(options.daemonPath);
    }
    if (const std::string env = wire::envUtf8("NODETOOL_DAEMON_PATH"); !env.empty()) {
        if (!isValidAbsolutePathString(env)) {
            return Error{Errc::NotFound,
                         "invalid NODETOOL_DAEMON_PATH override (must be an absolute path without surrounding whitespace): " +
                             env,
                         "invalid_override"};
        }
        return validateDaemonSuccessor(wire::pathFromUtf8(env));
    }
    const fs::path self = transport::selfExecutable();
    if (self.empty()) {
        return Error{Errc::NotFound, "the nodetool-daemon executable was not found", "daemon_path"};
    }
    const fs::path beside = self.parent_path() / transport::kDaemonExecutableName;
    if (isRegularFile(beside)) {
        return validateDaemonSuccessor(beside);
    }
#if defined(__APPLE__)
    // <App>.app/Contents/MacOS/<exe> -> <App>.app/Contents/Helpers/nodetool-daemon
    const fs::path helper = self.parent_path().parent_path() / "Helpers" / transport::kDaemonExecutableName;
    if (isRegularFile(helper)) {
        return validateDaemonSuccessor(helper);
    }
#endif
    return Error{Errc::NotFound, "the nodetool-daemon executable was not found", "daemon_path"};
}

struct Holder {
    long long pid = 0;
    std::string instanceId;
    bool draining = false;
};

// The holder record of writer.lock, read without the lock (D2).
Holder readHolder(const fs::path& dbDir) {
    std::ifstream in(wire::writerLockPath(dbDir));
    std::stringstream text;
    text << in.rdbuf();
    const Json parsed = Json::parse(text.str(), nullptr, false);
    Holder holder;
    if (!parsed.is_object()) return holder;
    if (const auto it = parsed.find("pid"); it != parsed.end() && it->is_number_integer()) holder.pid = it->get<long long>();
    if (const auto it = parsed.find("instanceId"); it != parsed.end() && it->is_string()) holder.instanceId = it->get<std::string>();
    if (const auto it = parsed.find("draining"); it != parsed.end() && it->is_boolean()) holder.draining = it->get<bool>();
    return holder;
}

std::string text(const Json& json, const char* key) {
    const auto it = json.find(key);
    return it != json.end() && it->is_string() ? it->get<std::string>() : std::string();
}

Error goodbyeError(const wire::Goodbye& goodbye) {
    if (!goodbye.error) return Error{Errc::Offline, "the daemon closed the connection", goodbye.reason.value_or(""), true};
    const wire::WireError& error = *goodbye.error;
    if (error.code == wire::ErrorCode::WrongDatabase) {
        // The folder serves another database: other_database of D2.
        std::string served = error.data.is_object() ? text(error.data, "database") : std::string();
        return Error{Errc::Busy, "The NodeTool daemon of this folder serves another database: " + served, std::move(served)};
    }
    return wire::toCoreError(error);
}

struct HandshakeOutcome {
    std::optional<Connected> connected;
    Error error;
    bool incompatible = false;
    bool missingCapability = false;
    std::string daemonVersion;
};

HandshakeOutcome handshakeDetailed(const DiscoveryInput& input) {
    HandshakeOutcome result;
    auto connected = transport::connectEndpoint(input.endpoint);
    if (!connected) {
        result.error = connected.error();
        return result;
    }
    transport::Fd fd = std::move(connected).value();
    transport::setIoTimeout(fd.get(), kHandshakeTimeout);

    auto frame = wire::encodeFrame({wire::FrameType::Hello, wire::toJson(input.hello), {}}, wire::FrameBounds::beforeWelcome());
    if (!frame) {
        result.error = Error{Errc::Invalid, "hello does not fit a frame: " + frame.error().message, {}};
        return result;
    }
    if (auto sent = transport::writeAll(fd.get(), frame.value()); !sent) {
        result.error = Error{Errc::Offline, "the daemon closed the connection before welcome", {}, true};
        return result;
    }

    Connected out;
    std::array<std::byte, 4096> buffer{};
    while (true) {
        if (input.stop.load()) {
            result.error = cancelled();
            return result;
        }
        const std::ptrdiff_t n = transport::recvWait(fd.get(), buffer);
        if (n <= 0) {
            result.error = Error{Errc::Offline, "the daemon closed the connection before welcome", {}, true};
            return result;
        }
        auto frames = out.decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
        if (!frames) {
            result.error = Error{Errc::Internal, "bad frame before welcome: " + frames.error().message, {}};
            return result;
        }
        if (frames.value().empty()) continue;
        const wire::Frame& first = frames.value().front();
        if (first.type == wire::FrameType::Goodbye) {
            auto goodbye = wire::parseGoodbye(first.header);
            if (!goodbye) {
                result.error = Error{Errc::Internal, "bad goodbye: " + goodbye.error().message, {}};
                return result;
            }
            if (const auto& byeErr = goodbye.value().error; byeErr.has_value()) {
                if (byeErr->code == wire::ErrorCode::Incompatible) {
                    result.incompatible = true;
                    if (byeErr->data.is_object()) {
                        result.daemonVersion = text(byeErr->data, "daemonVersion");
                    }
                } else if (byeErr->code == wire::ErrorCode::Unsupported && byeErr->data.is_object() &&
                           !text(byeErr->data, "capability").empty()) {
                    result.missingCapability = true;
                }
            }
            result.error = goodbyeError(goodbye.value());
            return result;
        }
        if (first.type != wire::FrameType::Welcome || frames.value().size() != 1) {
            result.error = Error{Errc::Internal, "the daemon did not answer hello with welcome", {}};
            return result;
        }
        auto welcome = wire::parseWelcome(first.header);
        if (!welcome) {
            result.error = Error{Errc::Internal, "bad welcome: " + welcome.error().message, {}};
            return result;
        }
        out.welcome = std::move(welcome).value();
        break;
    }
    // The daemon chooses the highest version in both ranges (4.3). Any other version is its fault.
    if (const wire::ProtocolRange offered = input.hello.protocol; out.welcome.protocol < offered.min || out.welcome.protocol > offered.max) {
        result.error = Error{Errc::Invalid,
                             "the daemon chose wire version " + std::to_string(out.welcome.protocol) + ", outside " +
                                 std::to_string(offered.min) + " to " + std::to_string(offered.max),
                             "welcome_protocol"};
        return result;
    }
    // The client closes on a welcome that names other paths or breaks the limit rule (4.3, 4.7).
    if (!transport::namesDatabase(input.endpoint, wire::pathFromUtf8(out.welcome.database)) ||
        !transport::namesDatabase(input.endpoint, wire::pathFromUtf8(out.welcome.dataDir) / wire::pathFromUtf8(input.endpoint.fileName))) {
        result.error = Error{Errc::Invalid,
                             "the daemon serves " + out.welcome.database + ", not " + wire::pathUtf8(input.endpoint.database),
                             "welcome_paths"};
        return result;
    }
    if (auto limits = wire::validate(out.welcome.limits); !limits) {
        result.error = Error{Errc::Invalid, "the daemon sent bad limits: " + limits.error().message, "welcome_limits"};
        return result;
    }
    transport::setIoTimeout(fd.get(), std::chrono::milliseconds(0));
    if (auto ok = transport::setNonBlocking(fd.get()); !ok) {
        result.error = ok.error();
        return result;
    }
    out.decoder.setBounds(wire::FrameBounds::afterWelcome(out.welcome.limits.maxPayloadBytes));
    out.fd = std::move(fd);
    result.connected = std::move(out);
    return result;
}

enum class RetireStatus { Retired, Rejected, Cancelled, TimedOut, NotFound };

struct RetireOutcome {
    RetireStatus status = RetireStatus::TimedOut;
    Error error;
};

// Sends `retire` on an already-connected socket and waits bounded (kDrainWait)
// for the daemon to drain and close the connection last (daemon.md 6.5).
RetireOutcome waitRetire(transport::Fd& fd, wire::FrameDecoder& decoder, const std::string& successorVersion,
                         wire::FrameBounds bounds, const std::atomic<bool>& stop) {
    wire::Retire retire{"upgrade", successorVersion};
    auto encoded = wire::encodeFrame({wire::FrameType::Retire, wire::toJson(retire), {}}, bounds);
    if (!encoded) {
        return {RetireStatus::Rejected, Error{Errc::Invalid, "retire does not fit a frame: " + encoded.error().message, {}}};
    }
    transport::setIoTimeout(fd.get(), std::chrono::milliseconds(0));
    if (auto ok = transport::setNonBlocking(fd.get()); !ok) {
        return {RetireStatus::TimedOut, ok.error()};
    }
    std::size_t sentBytes = 0;
    const auto sendUntil = Clock::now() + kHandshakeTimeout;
    while (sentBytes < encoded.value().size()) {
        if (stop.load()) return {RetireStatus::Cancelled, cancelled()};
        if (Clock::now() >= sendUntil) {
            return {RetireStatus::TimedOut, Error{Errc::Offline, "timed out sending retire frame", "retire_send_timeout", true}};
        }
        const std::ptrdiff_t n = transport::sendSome(fd.get(), std::span(encoded.value()).subspan(sentBytes));
        if (n == transport::kIoWouldBlock) {
            transport::PollItem outItem{fd.get(), transport::kPollOut, 0};
            (void)transport::pollStreams(std::span(&outItem, 1), 100);
            continue;
        }
        if (n < 0) return {RetireStatus::Retired, {}};
        sentBytes += static_cast<std::size_t>(n);
    }

    const auto until = Clock::now() + kDrainWait;
    std::array<std::byte, 4096> buffer{};
    while (Clock::now() < until) {
        if (stop.load()) return {RetireStatus::Cancelled, cancelled()};
        const auto leftMs = std::chrono::duration_cast<std::chrono::milliseconds>(until - Clock::now()).count();
        const int sliceMs = static_cast<int>(std::clamp<long long>(leftMs, 1, 200));
        transport::PollItem item{fd.get(), transport::kPollIn, 0};
        const int ready = transport::pollStreams(std::span(&item, 1), sliceMs);
        if (ready < 0) return {RetireStatus::Retired, {}};
        if (ready == 0) continue;
        const std::ptrdiff_t n = transport::recvSome(fd.get(), buffer);
        if (n == transport::kIoWouldBlock) continue;
        if (n <= 0) return {RetireStatus::Retired, {}};
        auto frames = decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
        if (!frames) continue;
        for (const auto& frame : frames.value()) {
            if (frame.type != wire::FrameType::Goodbye) continue;
            auto bye = wire::parseGoodbye(frame.header);
            if (bye && bye.value().error && bye.value().error->code == wire::ErrorCode::Incompatible) {
                return {RetireStatus::Rejected, goodbyeError(bye.value())};
            }
        }
    }
    return {RetireStatus::TimedOut, Error{Errc::Offline, "timed out waiting for the running daemon to retire", "retire_timeout", true}};
}

RetireOutcome retireOverNewConnection(const DiscoveryInput& input, const std::string& successorVersion) {
    auto connected = transport::connectEndpoint(input.endpoint);
    if (!connected) {
        if (connected.error().code == Errc::NotFound) return {RetireStatus::NotFound, connected.error()};
        return {RetireStatus::TimedOut, connected.error()};
    }
    transport::Fd fd = std::move(connected).value();
    wire::FrameDecoder decoder;
    return waitRetire(fd, decoder, successorVersion, wire::FrameBounds::beforeWelcome(), input.stop);
}

} // namespace

Result<Connected> handshake(const DiscoveryInput& input) {
    HandshakeOutcome out = handshakeDetailed(input);
    if (out.connected) return std::move(*out.connected);
    return out.error;
}

Result<Connected> discover(const DiscoveryInput& input) {
    auto deadline = Clock::now() + input.options.startTimeout;
    int launches = 0;
    bool servedBySelf = false;
    int retireAttempts = 0;
    std::string retiredDaemonVersion;
    bool relaunchedAfterRetire = false;
    std::string lastWinner;
    Error last{Errc::Offline, "no NodeTool daemon serves " + wire::pathUtf8(input.endpoint.database), "no_daemon", true};
    const bool allowStart = input.options.startOnDemand && !input.connectOnly;
    const std::string& shippedVersion = input.hello.client.daemonVersion;
    std::optional<HandshakeOutcome> pendingOutcome;
    while (true) {
        if (input.stop.load()) return cancelled();
        HandshakeOutcome attempt = pendingOutcome ? std::move(*pendingOutcome) : handshakeDetailed(input);
        pendingOutcome.reset();
        if (attempt.connected) {
            Connected session = std::move(*attempt.connected);
            std::optional<std::string> missingWant;
            for (const auto& cap : input.hello.want) {
                if (std::find(session.welcome.capabilities.begin(), session.welcome.capabilities.end(), cap) ==
                    session.welcome.capabilities.end()) {
                    missingWant = cap;
                    break;
                }
            }
            if (missingWant) {
                const bool canRetire = allowStart && !servedBySelf && !shippedVersion.empty() &&
                                       daemonBinary(input.options).has_value() && retireAttempts < kMaxRetireAttempts;
                if (canRetire) {
                    ++retireAttempts;
                    const std::string previousVersion = session.welcome.daemon.version;
                    const auto drainStart = Clock::now();
                    const auto bounds = wire::FrameBounds::afterWelcome(session.welcome.limits.maxPayloadBytes);
                    const RetireOutcome retired = waitRetire(session.fd, session.decoder, shippedVersion, bounds, input.stop);
                    deadline += Clock::now() - drainStart;
                    session.fd.reset();
                    if (retired.status == RetireStatus::Cancelled) return cancelled();
                    if (retired.status == RetireStatus::Retired) {
                        retiredDaemonVersion = previousVersion;
                        relaunchedAfterRetire = false;
                        continue;
                    }
                }
                session.fd.reset();
                return Error{Errc::Unsupported, "this daemon lacks " + *missingWant, *missingWant, false};
            }
            // OPUS-9: After retiring once and launching our own resolved binary, do not
            // retire again if the newly connected daemon's version did not increase.
            const bool versionStalledAfterRelaunch =
                relaunchedAfterRetire && !retiredDaemonVersion.empty() &&
                !isVersionNewer(session.welcome.daemon.version, retiredDaemonVersion);
            const bool newerShipped = !versionStalledAfterRelaunch && allowStart && !shippedVersion.empty() &&
                                      isVersionNewer(shippedVersion, session.welcome.daemon.version) &&
                                      daemonBinary(input.options).has_value();
            if (newerShipped && retireAttempts < kMaxRetireAttempts) {
                ++retireAttempts;
                const std::string previousVersion = session.welcome.daemon.version;
                const auto drainStart = Clock::now();
                const auto bounds = wire::FrameBounds::afterWelcome(session.welcome.limits.maxPayloadBytes);
                const RetireOutcome retired = waitRetire(session.fd, session.decoder, shippedVersion, bounds, input.stop);
                deadline += Clock::now() - drainStart;
                session.fd.reset();
                if (retired.status == RetireStatus::Cancelled) return cancelled();
                if (retired.status == RetireStatus::Rejected) {
                    // Running daemon refused retirement; re-handshake on next loop or use it once attempts cap.
                    retireAttempts = kMaxRetireAttempts;
                } else if (retired.status == RetireStatus::Retired) {
                    retiredDaemonVersion = previousVersion;
                    relaunchedAfterRetire = false;
                }
                continue;
            }
            return session;
        }
        const Error& failure = attempt.error;
        if (attempt.incompatible) {
            const bool versionStalledAfterRelaunch =
                relaunchedAfterRetire && !retiredDaemonVersion.empty() &&
                !isVersionNewer(attempt.daemonVersion, retiredDaemonVersion);
            const bool runningKnownOlder =
                !attempt.daemonVersion.empty() && isVersionNewer(shippedVersion, attempt.daemonVersion);
            const bool canRetire = !versionStalledAfterRelaunch && allowStart && !shippedVersion.empty() &&
                                   runningKnownOlder && daemonBinary(input.options).has_value();
            if (!canRetire || retireAttempts >= kMaxRetireAttempts) {
                return failure;
            }
            ++retireAttempts;
            const auto drainStart = Clock::now();
            const RetireOutcome retired = retireOverNewConnection(input, shippedVersion);
            deadline += Clock::now() - drainStart;
            if (retired.status == RetireStatus::Cancelled) return cancelled();
            if (retired.status == RetireStatus::Rejected) return retired.error;
            if (retired.status == RetireStatus::Retired || retired.status == RetireStatus::NotFound) {
                retiredDaemonVersion = attempt.daemonVersion;
                relaunchedAfterRetire = false;
            }
            continue;
        }
        if (attempt.missingCapability) {
            // TS-21: older running daemon lacks a requested capability; attempt section 6.5
            // retire handoff when a newer daemon binary can be started, otherwise return
            // the original missing-capability error cleanly.
            const bool canRetire = allowStart && !servedBySelf && !shippedVersion.empty() &&
                                   daemonBinary(input.options).has_value() && retireAttempts < kMaxRetireAttempts;
            if (!canRetire) {
                return failure;
            }
            ++retireAttempts;
            const auto drainStart = Clock::now();
            const RetireOutcome retired = retireOverNewConnection(input, shippedVersion);
            deadline += Clock::now() - drainStart;
            if (retired.status == RetireStatus::Cancelled) return cancelled();
            if (retired.status == RetireStatus::Retired || retired.status == RetireStatus::NotFound) {
                relaunchedAfterRetire = false;
                continue;
            }
            return failure;
        }
        // Nothing listens, or EOF before welcome: start a daemon. Anything else is the answer.
        if (failure.code != Errc::NotFound && !(failure.code == Errc::Offline && failure.retryable)) return failure;
        if (!allowStart) return last;
        if (launches >= input.options.maxLaunches || Clock::now() >= deadline) {
            return Error{Errc::Offline, "the NodeTool daemon did not start: " + last.message, "start_failed", true};
        }

        const auto binary = daemonBinary(input.options);
        if (!binary) return binary.error();
        auto status = spawnDetached(binary.value(), input.endpoint.database, input.options.daemonArgs);
        if (!status) return status.error();
        ++launches;
        auto line = status.value()->read(deadline, input.stop);
        if (!line) {
            if (line.error().code == Errc::Cancelled) return line.error();
            last = line.error();
            continue;
        }
        const Json& result = line.value();
        if (result.is_null()) {
            last = Error{Errc::Offline, "the daemon ended before it reported its start", "no_launch_result", true};
            continue;
        }
        const std::string kind = text(result, "result");
        // The statistic counts the launches that could have become the daemon.
        if (!(kind == "lost_race" && result.value("draining", false))) input.launches.fetch_add(1);
        if (kind == "serving") {
            servedBySelf = true;
            if (retireAttempts > 0) relaunchedAfterRetire = true;
            continue;
        }
        if (kind == "lost_race") {
            const bool draining = result.value("draining", false);
            if (!draining) {
                // A winner that still starts, such as one that migrates, loses
                // no launch of this client twice: the start deadline bounds
                // the wait for one instance (Q23).
                const std::string winner = text(result, "instanceId");
                const long long winnerPid = result.value("pid", 0LL);
                if (!winner.empty() && winner == lastWinner) --launches;
                lastWinner = winner;
                // Another daemon won. Poll its endpoint with bounded backoff while the
                // winner PID is alive and still owns the lock instead of respawning
                // redundant daemons every 2 s during slow migrations. Any connected or
                // incompatible winner is routed back through the outer loop's section 6.5
                // version/incompatibility retirement check (preserving `retireAttempts`).
                auto step = std::chrono::milliseconds(15);
                const auto graceUntil = Clock::now() + kLostRaceWindow;
                while (Clock::now() < deadline) {
                    HandshakeOutcome raced = handshakeDetailed(input);
                    if (raced.connected || raced.incompatible || raced.missingCapability) {
                        pendingOutcome = std::move(raced);
                        break;
                    }
                    if (raced.error.code != Errc::NotFound && !(raced.error.code == Errc::Offline && raced.error.retryable)) {
                        return raced.error;
                    }
                    if (winnerPid > 0) {
                        if (transport::processGone(winnerPid)) break;
                        const Holder current = readHolder(input.endpoint.dbDir);
                        if (current.draining) break;
                        if (!winner.empty() && !current.instanceId.empty() && current.instanceId != winner) break;
                        if (current.pid <= 0 && Clock::now() >= graceUntil) break;
                    } else if (Clock::now() >= graceUntil) {
                        break;
                    }
                    const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now());
                    if (remaining.count() <= 0) break;
                    if (!sleepFor(std::min(step, remaining), input.stop)) return cancelled();
                    step = std::min(step * 2, std::chrono::milliseconds(50));
                }
                if (pendingOutcome.has_value()) continue;
                last = Error{Errc::Offline, "another daemon holds the folder and does not answer", "lost_race", true};
                continue;
            }
            // The holder runs its exit and still holds the lock. This launch
            // counts toward neither limit, and no daemon starts until the
            // holder is gone: its record changes or its process has ended.
            // The wait moves the start deadline by its length.
            --launches;
            const std::string holderId = text(result, "instanceId");
            const auto drainStart = Clock::now();
            const auto until = drainStart + kDrainWait;
            while (Clock::now() < until) {
                const Holder holder = readHolder(input.endpoint.dbDir);
                if (holder.pid <= 0 || holder.instanceId != holderId) break;
                if (transport::processGone(holder.pid)) break;
                if (!sleepFor(std::chrono::milliseconds(200), input.stop)) return cancelled();
            }
            deadline += Clock::now() - drainStart;
            continue;
        }
        if (kind == "other_database") {
            std::string served = text(result, "database");
            return Error{Errc::Busy, "The NodeTool daemon of this folder serves another database: " + served, std::move(served)};
        }
        if (kind == "server_owns") {
            std::string baseUrl = text(result, "baseUrl");
            if (baseUrl.empty()) {
                return Error{Errc::ServerOwnsFolder, "A NodeTool server owns this folder and does not publish its address", {}};
            }
            return Error{Errc::ServerOwnsFolder, "A NodeTool server owns this folder: " + baseUrl, std::move(baseUrl)};
        }
        if (kind == "busy") {
            const std::string holder = text(result, "holder");
            return Error{Errc::Busy,
                         "Database is already open in another app (" + (holder.empty() ? std::string("unknown") : holder) +
                             ", PID " + std::to_string(result.value("pid", 0LL)) + "). Close the other app and try again.",
                         "writer_locked"};
        }
        if (kind == "schema_too_new") {
            return Error{Errc::SchemaMismatch,
                         "Update this app. The database is at " + text(result, "database") + " and this app writes " +
                             text(result, "daemon") + " (daemon: " + binary.value().string() + ").",
                         "schema_too_new"};
        }
        if (kind == "migration_failed") {
            return Error{Errc::Internal, "the database migration failed: " + text(result, "message"), "migration_failed"};
        }
        return Error{Errc::Internal, "the daemon did not start: " + text(result, "message"), kind.empty() ? "failed" : kind};
    }
}

} // namespace nodetool::daemon::detail
