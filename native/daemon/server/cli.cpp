#include "daemon.h"

#include "nodetool/daemon/client.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <charconv>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>
#include <thread>

// The client subcommands of nodetool-daemon: call, watch, status, stop.
namespace nodetool::daemon::server {
namespace {

using Json = nlohmann::json;

// The flags every client subcommand takes. Immutable after parse.
struct CliArgs {
    ConnectOptions connect;
    std::string method;
    Json params = Json::object();
    std::string payloadFile;
    std::vector<std::string> kinds;
    std::string id;
    std::string expectedInstanceId;
    std::int64_t expectedPid = 0;
    int count = 0;  // watch: events to print before the exit, 0 for no limit
    int seconds = 0;  // watch: time to run, 0 for no limit
};

Result<CliArgs> parseCli(std::span<const std::string> args, bool takesMethod, bool allowStopExpectations = false) {
    CliArgs out;
    out.connect.appName = "nodetool-daemon-cli";
    out.connect.startOnDemand = false;
    std::size_t i = 0;
    if (takesMethod) {
        if (args.empty()) return Error{Errc::Invalid, "call needs a method", {}};
        out.method = args[i++];
    }
    for (; i < args.size(); ++i) {
        const std::string& flag = args[i];
        if (flag == "--start") {
            out.connect.startOnDemand = true;
            continue;
        }
        if (i + 1 >= args.size()) return Error{Errc::Invalid, flag + " needs a value", {}};
        const std::string& value = args[++i];
        if (flag == "--database") out.connect.database = wire::pathFromUtf8(value);
        else if (flag == "--user") out.connect.userId = value;
        else if (flag == "--daemon") out.connect.daemonPath = wire::pathFromUtf8(value);
        else if (flag == "--payload-file") out.payloadFile = value;
        else if (flag == "--kind") out.kinds.push_back(value);
        else if (flag == "--id") out.id = value;
        else if (allowStopExpectations && flag == "--expected-instance-id") {
            if (value.empty()) return Error{Errc::Invalid, "--expected-instance-id must not be empty", {}};
            out.expectedInstanceId = value;
        } else if (allowStopExpectations && flag == "--expected-pid") {
            std::int64_t pid = 0;
            const auto [end, ec] = std::from_chars(value.data(), value.data() + value.size(), pid);
            if (ec != std::errc() || end != value.data() + value.size() || pid <= 0) {
                return Error{Errc::Invalid, "--expected-pid needs a positive integer, not " + value, {}};
            }
            out.expectedPid = pid;
        }
        else if (flag == "--count" || flag == "--seconds") {
            int number = 0;
            const auto [end, ec] = std::from_chars(value.data(), value.data() + value.size(), number);
            if (ec != std::errc() || end != value.data() + value.size() || number < 0) {
                return Error{Errc::Invalid, flag + " needs a number, not " + value, {}};
            }
            (flag == "--count" ? out.count : out.seconds) = number;
        }
        else if (flag == "--params") {
            out.params = Json::parse(value, nullptr, false);
            if (!out.params.is_object()) return Error{Errc::Invalid, "--params needs a JSON object", {}};
        } else return Error{Errc::Invalid, "unknown flag " + flag, {}};
    }
    if (out.connect.database.empty()) return Error{Errc::Invalid, "--database <path> is required", {}};
    return out;
}

int fail(const Error& error) {
    std::cerr << "nodetool-daemon: " << error.message;
    if (!error.subject.empty()) std::cerr << " (" << error.subject << ")";
    std::cerr << '\n';
    return 1;
}

int callAndPrint(const CliArgs& args, const std::string& method, bool printPayload) {
    auto client = Client::connect(args.connect);
    if (!client) return fail(client.error());
    Bytes payload;
    if (!args.payloadFile.empty()) {
        std::ifstream in(wire::pathFromUtf8(args.payloadFile), std::ios::binary);
        if (!in) return fail(Error{Errc::NotFound, "cannot read " + args.payloadFile, {}});
        std::stringstream text;
        text << in.rdbuf();
        const std::string body = text.str();
        std::vector<std::byte> bytes(body.size());
        std::transform(body.begin(), body.end(), bytes.begin(), [](char c) { return static_cast<std::byte>(c); });
        payload = Bytes(std::move(bytes));
    }
    auto reply = client.value()->call(method, args.params, std::move(payload)).wait();
    int status = 0;
    if (!reply) {
        status = fail(reply.error());
    } else {
        std::cout << reply.value().result.dump(2) << '\n';
        const auto body = reply.value().payload.view();
        if (printPayload && !body.empty()) {
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): payload bytes to stdout
            std::cout.write(reinterpret_cast<const char*>(body.data()), static_cast<std::streamsize>(body.size()));
            std::cout << '\n';
        }
    }
    (void)client.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    return status;
}

// Runs watcher callbacks inline on the client's IO thread: the callback only
// prints under a mutex. Thread-safe and stateless.
class InlineReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override { fn(); }
};

} // namespace

int runCall(std::span<const std::string> args) {
    auto parsed = parseCli(args, true);
    if (!parsed) return fail(parsed.error());
    return callAndPrint(parsed.value(), parsed.value().method, true);
}

int runStatus(std::span<const std::string> args) {
    auto parsed = parseCli(args, false);
    if (!parsed) return fail(parsed.error());
    return callAndPrint(parsed.value(), "daemon.status", false);
}

int runStop(std::span<const std::string> args) {
    auto parsed = parseCli(args, false, true);
    if (!parsed) return fail(parsed.error());
    CliArgs cli = std::move(parsed).value();
    if (!cli.expectedInstanceId.empty()) cli.params["expectedInstanceId"] = cli.expectedInstanceId;
    if (cli.expectedPid > 0) cli.params["expectedPid"] = cli.expectedPid;
    return callAndPrint(cli, "daemon.stop", false);
}

int runWatch(std::span<const std::string> args) {
    auto parsed = parseCli(args, false);
    if (!parsed) return fail(parsed.error());
    const CliArgs& cli = parsed.value();
    if (cli.kinds.empty()) return fail(Error{Errc::Invalid, "watch needs --kind <kind>", {}});
    auto client = Client::connect(cli.connect);
    if (!client) return fail(client.error());
    // Shared with the watcher callbacks, which run on the client's IO thread.
    struct Seen {
        std::mutex mutex;
        int count = 0;  // guarded by mutex
    };
    auto seen = std::make_shared<Seen>();
    auto receiver = std::make_shared<InlineReceiver>();
    std::vector<Subscription> subscriptions;
    for (const auto& kind : cli.kinds) {
        subscriptions.push_back(client.value()->watch(kind, cli.id, receiver, [seen](const wire::ChangeEvent& event) {
            std::lock_guard lock(seen->mutex);
            std::cout << wire::toJson(event).dump() << std::endl;
            ++seen->count;
        }));
    }
    const auto started = std::chrono::steady_clock::now();
    while (true) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        {
            std::lock_guard lock(seen->mutex);
            if (cli.count > 0 && seen->count >= cli.count) break;
        }
        if (cli.seconds > 0 && std::chrono::steady_clock::now() - started >= std::chrono::seconds(cli.seconds)) break;
    }
    subscriptions.clear();
    (void)client.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    return 0;
}

} // namespace nodetool::daemon::server
