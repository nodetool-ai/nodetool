#include "discovery.h"

#include "launch.h"
#include "nodetool/daemon/wire/errors.h"

#include <array>
#include <cerrno>
#include <chrono>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <thread>

namespace nodetool::daemon::detail {
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

namespace {

constexpr auto kHandshakeTimeout = std::chrono::seconds(5);
constexpr auto kLostRaceWindow = std::chrono::seconds(2);
// The write wait of 6.3 is 60 s. A contender waits for the drain a little longer.
constexpr auto kDrainWait = std::chrono::seconds(75);

Error cancelled() { return Error{Errc::Cancelled, "the client is shutting down", {}}; }

bool sleepFor(std::chrono::milliseconds time, const std::atomic<bool>& stop) {
    const auto until = Clock::now() + time;
    while (Clock::now() < until) {
        if (stop.load()) return false;
        std::this_thread::sleep_for(std::min<Clock::duration>(std::chrono::milliseconds(10), until - Clock::now()));
    }
    return !stop.load();
}

fs::path daemonBinary(const ConnectOptions& options) {
    if (!options.daemonPath.empty()) return options.daemonPath;
    if (const std::string env = wire::envUtf8("NODETOOL_DAEMON_PATH"); !env.empty()) return wire::pathFromUtf8(env);
    const fs::path self = transport::selfExecutable();
    if (self.empty()) return {};
    std::error_code ec;
    const fs::path beside = self.parent_path() / transport::kDaemonExecutableName;
    if (fs::exists(beside, ec)) return beside;
    // <App>.app/Contents/MacOS/<exe> -> <App>.app/Contents/Helpers/nodetool-daemon
    const fs::path helper = self.parent_path().parent_path() / "Helpers" / transport::kDaemonExecutableName;
    if (fs::exists(helper, ec)) return helper;
    return {};
}

struct Holder {
    long long pid = 0;
    std::string instanceId;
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

} // namespace

Result<Connected> handshake(const DiscoveryInput& input) {
    auto connected = transport::connectEndpoint(input.endpoint);
    if (!connected) return connected.error();
    transport::Fd fd = std::move(connected).value();
    transport::setIoTimeout(fd.get(), kHandshakeTimeout);

    auto frame = wire::encodeFrame({wire::FrameType::Hello, wire::toJson(input.hello), {}}, wire::FrameBounds::beforeWelcome());
    if (!frame) return Error{Errc::Invalid, "hello does not fit a frame: " + frame.error().message, {}};
    if (auto sent = transport::writeAll(fd.get(), frame.value()); !sent) {
        return Error{Errc::Offline, "the daemon closed the connection before welcome", {}, true};
    }

    Connected out;
    std::array<std::byte, 4096> buffer{};
    while (true) {
        if (input.stop.load()) return cancelled();
        const std::ptrdiff_t n = transport::recvWait(fd.get(), buffer);
        if (n <= 0) return Error{Errc::Offline, "the daemon closed the connection before welcome", {}, true};
        auto frames = out.decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
        if (!frames) return Error{Errc::Internal, "bad frame before welcome: " + frames.error().message, {}};
        if (frames.value().empty()) continue;
        const wire::Frame& first = frames.value().front();
        if (first.type == wire::FrameType::Goodbye) {
            auto goodbye = wire::parseGoodbye(first.header);
            if (!goodbye) return Error{Errc::Internal, "bad goodbye: " + goodbye.error().message, {}};
            return goodbyeError(goodbye.value());
        }
        if (first.type != wire::FrameType::Welcome || frames.value().size() != 1) {
            return Error{Errc::Internal, "the daemon did not answer hello with welcome", {}};
        }
        auto welcome = wire::parseWelcome(first.header);
        if (!welcome) return Error{Errc::Internal, "bad welcome: " + welcome.error().message, {}};
        out.welcome = std::move(welcome).value();
        break;
    }
    // The daemon chooses the highest version in both ranges (4.3). Any other version is its fault.
    if (const wire::ProtocolRange offered = input.hello.protocol; out.welcome.protocol < offered.min || out.welcome.protocol > offered.max) {
        return Error{Errc::Invalid,
                     "the daemon chose wire version " + std::to_string(out.welcome.protocol) + ", outside " + std::to_string(offered.min) +
                         " to " + std::to_string(offered.max),
                     "welcome_protocol"};
    }
    // The client closes on a welcome that names other paths or breaks the limit rule (4.3, 4.7).
    if (!transport::namesDatabase(input.endpoint, wire::pathFromUtf8(out.welcome.database)) ||
        !transport::namesDatabase(input.endpoint, wire::pathFromUtf8(out.welcome.dataDir) / wire::pathFromUtf8(input.endpoint.fileName))) {
        return Error{Errc::Invalid, "the daemon serves " + out.welcome.database + ", not " + wire::pathUtf8(input.endpoint.database),
                     "welcome_paths"};
    }
    if (auto limits = wire::validate(out.welcome.limits); !limits) {
        return Error{Errc::Invalid, "the daemon sent bad limits: " + limits.error().message, "welcome_limits"};
    }
    transport::setIoTimeout(fd.get(), std::chrono::milliseconds(0));
    if (auto ok = transport::setNonBlocking(fd.get()); !ok) return ok.error();
    out.decoder.setBounds(wire::FrameBounds::afterWelcome(out.welcome.limits.maxPayloadBytes));
    out.fd = std::move(fd);
    return out;
}

Result<Connected> discover(const DiscoveryInput& input) {
    auto deadline = Clock::now() + input.options.startTimeout;
    int launches = 0;
    std::string lastWinner;
    Error last{Errc::Offline, "no NodeTool daemon serves " + wire::pathUtf8(input.endpoint.database), "no_daemon", true};
    while (true) {
        if (input.stop.load()) return cancelled();
        auto session = handshake(input);
        if (session) return session;
        const Error& failure = session.error();
        // Nothing listens, or EOF before welcome: start a daemon. Anything else is the answer.
        if (failure.code != Errc::NotFound && !(failure.code == Errc::Offline && failure.retryable)) return failure;
        if (!input.options.startOnDemand) return last;
        if (launches >= input.options.maxLaunches || Clock::now() >= deadline) {
            return Error{Errc::Offline, "the NodeTool daemon did not start: " + last.message, "start_failed", true};
        }

        const fs::path binary = daemonBinary(input.options);
        if (binary.empty()) return Error{Errc::NotFound, "the nodetool-daemon executable was not found", "daemon_path"};
        auto status = spawnDetached(binary, input.endpoint.database, input.options.daemonArgs);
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
        if (kind == "serving") continue;
        if (kind == "lost_race") {
            const bool draining = result.value("draining", false);
            if (!draining) {
                // A winner that still starts, such as one that migrates, loses
                // no launch of this client twice: the start deadline bounds
                // the wait for one instance (Q23).
                const std::string winner = text(result, "instanceId");
                if (!winner.empty() && winner == lastWinner) --launches;
                lastWinner = winner;
                // Another daemon won. Connect to it for 2 s, then launch again.
                auto step = std::chrono::milliseconds(25);
                const auto until = Clock::now() + kLostRaceWindow;
                while (Clock::now() < until) {
                    auto raced = handshake(input);
                    if (raced) return raced;
                    if (raced.error().code != Errc::NotFound && !(raced.error().code == Errc::Offline && raced.error().retryable)) {
                        return raced.error();
                    }
                    if (!sleepFor(step, input.stop)) return cancelled();
                    step = std::min(step * 2, std::chrono::milliseconds(200));
                }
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
                             text(result, "daemon") + ".",
                         "schema_too_new"};
        }
        if (kind == "migration_failed") {
            return Error{Errc::Internal, "the database migration failed: " + text(result, "message"), "migration_failed"};
        }
        return Error{Errc::Internal, "the daemon did not start: " + text(result, "message"), kind.empty() ? "failed" : kind};
    }
}

} // namespace nodetool::daemon::detail
