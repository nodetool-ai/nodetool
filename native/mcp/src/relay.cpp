#include "nodetool/mcp/relay.h"

#include "nodetool/mcp/commands.h"

#include "nodetool/daemon/wire/paths.h"

#include <array>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <span>
#include <string_view>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#else
#include <unistd.h>
#endif

namespace nodetool::mcp {
namespace transport = daemon::transport;

namespace {

constexpr std::string_view kInitId = "relay-initialize";
constexpr std::string_view kListChanged = "notifications/tools/list_changed";
constexpr std::string_view kClosed = "The app closed before the call finished. Open it again, then retry.";

std::ptrdiff_t readInput(int fd, std::span<char> buffer) {
#if defined(_WIN32)
    return ::_read(fd, buffer.data(), static_cast<unsigned>(buffer.size()));
#else
    return ::read(fd, buffer.data(), buffer.size());
#endif
}

// The lines the input thread read and async callbacks from local providers
// (such as SidecarTools workers). Thread-safe: `mutex` guards `lines`, `tasks`
// and `ended`. Shared by the relay loop, the input thread and async local
// completions, because the input thread can still wait in read(2) when the
// loop leaves on a failure and async workers can finish after exit.
struct Inbox {
    std::mutex mutex;
    std::deque<std::string> lines;
    std::deque<std::function<void()>> tasks;
    bool ended = false;
    // Set once on the relay thread before any worker starts.
    std::thread::id relayThread;
    // Written by the input thread or async workers, read by the loop. Never replaced.
    transport::WakePipe wake;

    void post(std::function<void()> task) {
        {
            const std::lock_guard lock(mutex);
            tasks.push_back(std::move(task));
        }
        transport::wake(wake.write.get());
    }
};

void readLoop(const std::shared_ptr<Inbox>& inbox, int fd) {
    LineReader reader;
    std::array<char, 65536> buffer{};
    while (true) {
        const std::ptrdiff_t n = readInput(fd, buffer);
        std::vector<std::string> lines;
        if (n > 0) lines = reader.feed(std::string_view(buffer.data(), static_cast<std::size_t>(n)));
        {
            const std::lock_guard lock(inbox->mutex);
            for (auto& line : lines) inbox->lines.push_back(std::move(line));
            if (n <= 0) inbox->ended = true;
        }
        transport::wake(inbox->wake.write.get());
        if (n <= 0) return;
    }
}

// The answers to the client, written to the output at once. Relay thread only.
class OutputTransport : public Transport {
public:
    explicit OutputTransport(int fd) : m_fd(fd) {}
    void send(std::string message) override {
        message.push_back('\n');
        if (!m_failed && !transport::writeAllFile(m_fd, message)) m_failed = true;
    }
    bool failed() const { return m_failed; }

private:
    int m_fd;
    bool m_failed = false;
};

std::string describeRecord(const AppRecord& app) {
    const std::string name = app.info.value("project_name", std::string());
    return name.empty() ? app.instance : name;
}

// The connections to the app processes, as the tools of the client's
// session. Relay thread only. Each tools/list and tools/call goes to the
// process that chooseApp names, over a connection that stays open for later
// requests, and the process's notifications/tools/list_changed go to the
// client. Borrows the client's transport, which outlives it.
class AppLinks : public ToolProvider {
public:
    AppLinks(const RelayOptions& options, Transport& client, std::shared_ptr<Inbox> inbox)
        : m_options(options), m_local(*options.local), m_client(client), m_inbox(std::move(inbox)) {}

    // The tools the focused app lists now, the provider tools it forwards
    // among them. The local provider (the cache an app wrote, merged with
    // live sidecar provider tools) answers while no app can be asked, and
    // when the app gives no list.
    void listTools(ToolsDone done) override {
        std::string problem;
        Link* link = chosen(std::string(), problem);
        if (link == nullptr) {
            m_local.listTools(wrapDone(std::move(done)));
            return;
        }
        request(*link, "tools/list", Json::object(), Waiter{std::move(done), true});
    }
    Json resources() const override { return m_local.resources(); }
    Json readResource(const std::string& uri) const override { return m_local.readResource(uri); }

    void callTool(const std::string& name, Json arguments, CallDone done) override {
        const auto project = arguments.is_object() ? arguments.value("project", std::string()) : std::string();
        std::string problem;
        Link* link = chosen(project, problem);
        if (link == nullptr) {
            if (problem.empty()) {
                m_local.callTool(name, std::move(arguments), wrapDone(std::move(done)));
            } else {
                done(errorResult(problem));
            }
            return;
        }
        request(*link, "tools/call", Json{{"name", name}, {"arguments", std::move(arguments)}}, Waiter{std::move(done), false});
    }

    // The poll items of the open connections, after the wake item.
    void pollItems(std::vector<transport::PollItem>& items) const {
        for (const auto& link : m_links) {
            short events = transport::kPollIn;
            if (link->sent < link->out.size()) events = transport::pollWith(events, transport::kPollOut);
            items.push_back({link->fd.get(), events, 0});
        }
    }

    // Handles the poll results of pollItems, in the same order.
    void handle(const std::vector<transport::PollItem>& items, std::size_t first) {
        for (std::size_t i = 0; i < m_links.size() && first + i < items.size(); ++i) {
            Link& link = *m_links[i];
            const short revents = items[first + i].revents;
            if (transport::pollHas(revents, transport::pollWith(transport::pollWith(transport::kPollIn, transport::kPollHup), transport::kPollErr))) read(link);
            if (link.fd.valid() && transport::pollHas(revents, transport::kPollOut)) flush(link);
            if (link.fd.valid() && transport::pollHas(revents, transport::kPollInvalid)) drop(link);
        }
        prune();
    }

private:
    // A request that waits for its app. Value.
    struct Waiter {
        CallDone done;
        // A tools/list: without the app's list, the local provider answers it.
        bool list = false;
    };

    // One app process's connection. Relay thread only.
    struct Link {
        std::string key;  // the endpoint's socket path
        transport::Fd fd;
        LineReader reader;
        std::string out;
        std::size_t sent = 0;
        std::map<std::uint64_t, Waiter> waiting;
    };

    // The connection to the app that `project`, else the focus, picks. Null
    // when no app runs, with `problem` empty, and when none can be asked,
    // with `problem` saying why.
    Link* chosen(const std::string& project, std::string& problem) {
        const std::vector<AppRecord> apps = m_options.dir.empty() ? std::vector<AppRecord>{} : listApps(m_options.dir, m_options.app);
        if (apps.empty()) return nullptr;
        auto choice = chooseApp(apps, project, m_options.appTitle);
        if (const auto* refusal = std::get_if<std::string>(&choice)) {
            problem = *refusal;
            return nullptr;
        }
        return connect(std::get<AppRecord>(choice), problem);
    }

    void request(Link& link, const char* method, Json params, Waiter waiter) {
        const std::uint64_t id = m_nextId++;
        link.waiting.emplace(id, std::move(waiter));
        write(link, Json{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", std::move(params)}});
        prune();
    }

    // Ends one waiting request with the app's response, or with null when the app closed.
    void settle(Waiter waiter, const Json* response) {
        if (waiter.list) {
            const Json* tools = nullptr;
            if (response != nullptr) {
                if (const auto result = response->find("result"); result != response->end() && result->is_object()) {
                    if (const auto found = result->find("tools"); found != result->end() && found->is_array()) tools = &*found;
                }
            }
            if (tools != nullptr) {
                waiter.done(*tools);
            } else {
                m_local.listTools(wrapDone(std::move(waiter.done)));
            }
            return;
        }
        if (response == nullptr) {
            waiter.done(errorResult(kClosed));
            return;
        }
        if (const auto error = response->find("error"); error != response->end() && error->is_object()) {
            waiter.done(RpcError{error->value("code", rpc::kInternalError), error->value("message", std::string("The app failed."))});
            return;
        }
        const auto result = response->find("result");
        if (result == response->end()) {
            waiter.done(RpcError{rpc::kInternalError, "The app sent no result."});
        } else {
            waiter.done(*result);
        }
    }

    // The open connection to `app`, or a new one. Null with `problem` set
    // when the app does not answer.
    Link* connect(const AppRecord& app, std::string& problem) {
        const std::string key = daemon::wire::pathUtf8(app.endpoint.socket);
        for (auto& link : m_links) {
            if (link->key == key && link->fd.valid()) return link.get();
        }
        problem = "The " + m_options.appTitle + " window " + describeRecord(app) + " did not answer. Retry in a moment.";
        auto connected = connectEndpoint(app.endpoint);
        if (!connected) {
            // A refused connection to a live process is a sandbox or a
            // permission, not a missing app: say so, so the user can act.
            if (connected.error().code != Errc::NotFound) {
                problem = "The relay cannot connect to " + m_options.appTitle + ": " + connected.error().message +
                          ". A sandbox can block local sockets: run this MCP server outside the client's sandbox.";
            }
            return nullptr;
        }
        if (auto ok = transport::setNonBlocking(connected.value().get()); !ok) return nullptr;
        auto link = std::make_unique<Link>();
        link->key = key;
        link->fd = std::move(connected).value();
        write(*link, Json{{"jsonrpc", "2.0"},
                          {"id", std::string(kInitId)},
                          {"method", "initialize"},
                          {"params",
                           {{"protocolVersion", kProtocolVersions.front()},
                            {"capabilities", Json::object()},
                            {"clientInfo", {{"name", m_options.info.name + "-relay"}, {"version", m_options.info.version}}}}}});
        write(*link, Json{{"jsonrpc", "2.0"}, {"method", "notifications/initialized"}});
        if (!link->fd.valid()) return nullptr;
        m_links.push_back(std::move(link));
        return m_links.back().get();
    }

    void write(Link& link, const Json& message) {
        link.out += dumpJson(message);
        link.out.push_back('\n');
        flush(link);
    }

    void flush(Link& link) {
        while (link.fd.valid() && link.sent < link.out.size()) {
            const std::string_view rest = std::string_view(link.out).substr(link.sent);
            const std::ptrdiff_t n = transport::sendSome(link.fd.get(), std::as_bytes(std::span(rest.data(), rest.size())));
            if (n == transport::kIoWouldBlock) return;
            if (n < 0) {
                drop(link);
                return;
            }
            link.sent += static_cast<std::size_t>(n);
        }
        link.out.clear();
        link.sent = 0;
    }

    void read(Link& link) {
        std::array<std::byte, 65536> buffer{};
        while (link.fd.valid()) {
            const std::ptrdiff_t n = transport::recvSome(link.fd.get(), buffer);
            if (n == transport::kIoWouldBlock) return;
            if (n <= 0) {
                drop(link);
                return;
            }
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): bytes as text
            const std::string_view bytes(reinterpret_cast<const char*>(buffer.data()), static_cast<std::size_t>(n));
            for (const auto& line : link.reader.feed(bytes)) answer(link, line);
        }
    }

    // Closes a connection and ends each call that waits on it. prune() removes it.
    void drop(Link& link) {
        link.fd.reset();
        link.out.clear();
        link.sent = 0;
        auto waiting = std::exchange(link.waiting, {});
        for (auto& [id, waiter] : waiting) settle(std::move(waiter), nullptr);
    }

    void prune() {
        std::erase_if(m_links, [](const std::unique_ptr<Link>& link) { return !link->fd.valid(); });
    }

    void answer(Link& link, const std::string& line) {
        const Json message = Json::parse(line, nullptr, false);
        if (!message.is_object()) return;
        const auto id = message.find("id");
        if (id == message.end()) {
            // A notification of the app. A changed tool list goes to the
            // client, which lists the tools again.
            const auto method = message.find("method");
            if (method != message.end() && method->is_string() && method->get_ref<const std::string&>() == kListChanged) {
                m_client.send(dumpJson(Json{{"jsonrpc", "2.0"}, {"method", kListChanged}}));
            }
            return;
        }
        if (id->is_string() && id->get_ref<const std::string&>() == kInitId) {
            // An app that refuses the session serves no call.
            if (message.contains("error")) drop(link);
            return;
        }
        if (!id->is_number_unsigned()) return;
        const auto it = link.waiting.find(id->get<std::uint64_t>());
        if (it == link.waiting.end()) return;
        Waiter waiter = std::move(it->second);
        link.waiting.erase(it);
        settle(std::move(waiter), &message);
    }

    // Ensures local provider completions from background threads run on the
    // relay thread, while synchronous completions on the relay thread run inline.
    CallDone wrapDone(CallDone done) const {
        const std::shared_ptr<Inbox> inbox = m_inbox;
        auto shared = std::make_shared<CallDone>(std::move(done));
        return [inbox, shared = std::move(shared)](std::variant<Json, RpcError> outcome) mutable {
            if (std::this_thread::get_id() == inbox->relayThread) {
                (*shared)(std::move(outcome));
                return;
            }
            auto payload = std::make_shared<std::variant<Json, RpcError>>(std::move(outcome));
            inbox->post([shared = std::move(shared), payload = std::move(payload)]() mutable { (*shared)(std::move(*payload)); });
        };
    }

    const RelayOptions& m_options;
    ToolProvider& m_local;
    Transport& m_client;
    // Shared with the relay loop and async local completions so late callbacks post safely.
    std::shared_ptr<Inbox> m_inbox;
    std::uint64_t m_nextId = 1;
    std::vector<std::unique_ptr<Link>> m_links;
};

}  // namespace

CachedTools::CachedTools(std::filesystem::path dir, std::string app, CodeSurface surface, std::string unavailable)
    : m_dir(std::move(dir)), m_app(std::move(app)), m_surface(std::move(surface)), m_unavailable(std::move(unavailable)) {}

void CachedTools::listTools(ToolsDone done) {
    const Json cache = m_dir.empty() ? Json() : readToolsCache(m_dir, m_app);
    if (cache.is_object() && cache.contains("tools") && cache["tools"].is_array()) {
        done(cache["tools"]);
        return;
    }
    done(Json::array({executeCodeTool(m_surface, CommandCatalog{}, CodeLimits{})}));
}

void CachedTools::callTool(const std::string&, Json, CallDone done) {
    done(errorResult(!m_unavailable.empty() ? m_unavailable : "No " + m_surface.appTitle + " is open. Open it, then retry."));
}

Json CachedTools::resources() const {
    const Json cache = m_dir.empty() ? Json() : readToolsCache(m_dir, m_app);
    return cache.is_object() && cache.contains("resources") && cache["resources"].is_array() ? cache["resources"] : Json::array();
}

Json CachedTools::readResource(const std::string& uri) const {
    const Json cache = m_dir.empty() ? Json() : readToolsCache(m_dir, m_app);
    if (!cache.is_object() || !cache.contains("contents") || !cache["contents"].contains(uri)) return nullptr;
    return cache["contents"][uri];
}

int runRelay(const RelayOptions& options) {
#if defined(_WIN32)
    (void)::_setmode(options.input, _O_BINARY);
    (void)::_setmode(options.output, _O_BINARY);
#endif
    transport::ignoreBrokenPipeSignal();
    auto wake = transport::makeWakePipe();
    if (!wake) return 1;
    auto inbox = std::make_shared<Inbox>();
    inbox->relayThread = std::this_thread::get_id();
    inbox->wake = std::move(wake).value();
    std::thread reader([inbox, fd = options.input] { readLoop(inbox, fd); });

    OutputTransport output(options.output);
    AppLinks apps(options, output, inbox);
    ServerInfo info = options.info;
    // AppLinks passes the app's notifications/tools/list_changed on.
    info.toolsListChanged = true;
    Session session(std::move(info), apps, output);
    int status = 0;
    std::vector<transport::PollItem> items;
    while (true) {
        std::deque<std::string> lines;
        std::deque<std::function<void()>> tasks;
        bool ended = false;
        {
            const std::lock_guard lock(inbox->mutex);
            lines.swap(inbox->lines);
            tasks.swap(inbox->tasks);
            ended = inbox->ended;
        }
        for (auto& task : tasks) task();
        if (output.failed()) {
            status = 1;
            break;
        }
        for (const auto& line : lines) session.receive(line);
        if (output.failed()) {
            status = 1;
            break;
        }
        if (ended) break;
        items.clear();
        items.push_back({inbox->wake.read.get(), transport::kPollIn, 0});
        apps.pollItems(items);
        if (transport::pollStreams(items, -1) < 0) {
            status = 1;
            break;
        }
        if (transport::pollHas(items[0].revents, transport::kPollIn)) transport::drainWake(inbox->wake.read.get());
        apps.handle(items, 1);
        if (output.failed()) {
            status = 1;
            break;
        }
    }
    session.close();
    bool ended = false;
    {
        const std::lock_guard lock(inbox->mutex);
        ended = inbox->ended;
    }
    // At the end of the input the thread has returned. After a failure it can
    // still wait for input: it keeps its own share of the inbox and ends with the process.
    if (ended) {
        reader.join();
    } else {
        reader.detach();
    }
    return status;
}

}  // namespace nodetool::mcp

