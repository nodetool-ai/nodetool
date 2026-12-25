#include "nodetool/mcp/local.h"

#include "nodetool/daemon/wire/paths.h"
#include "nodetool/mcp/server.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <cstring>
#include <deque>
#include <fstream>
#include <iterator>
#include <map>
#include <mutex>
#include <optional>
#include <span>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>
#endif

namespace nodetool::mcp {
namespace fs = std::filesystem;
namespace transport = daemon::transport;

namespace {

constexpr std::size_t kOutCompactThreshold = 65536;

void resetOutBuffer(std::string& out, std::size_t& sent) {
    sent = 0;
    if (out.capacity() > kOutCompactThreshold) {
        std::string().swap(out);
    } else {
        out.clear();
    }
}

void compactOutBuffer(std::string& out, std::size_t& sent) {
    if (sent == out.size()) {
        resetOutBuffer(out, sent);
    } else if (sent >= kOutCompactThreshold) {
        out.erase(0, sent);
        sent = 0;
    }
}

transport::Endpoint daemonEndpoint(const Endpoint& endpoint) {
    transport::Endpoint out;
    out.socketDir = endpoint.dir;
    out.socket = endpoint.socket;
    return out;
}

#if defined(_WIN32)
std::string pipeName(std::string_view app, std::string_view key) {
    return std::string(R"(\\.\pipe\nodetool-mcp-)") + std::string(app) + "-" + std::string(key);
}
#endif

#if !defined(_WIN32)
// The peer of an accepted socket runs as this user. The 0700 folder already
// keeps other users out: this check is the second wall.
bool samePeerUser(int fd) {
    uid_t uid = 0;
#if defined(__APPLE__)
    gid_t gid = 0;
    if (::getpeereid(fd, &uid, &gid) != 0) return false;
#else
    ucred credentials{};
    socklen_t length = sizeof(credentials);
    if (::getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &credentials, &length) != 0) return false;
    uid = credentials.uid;
#endif
    return uid == ::getuid();
}

struct FileId {
    dev_t device = 0;
    ino_t inode = 0;
};

std::optional<FileId> fileId(const fs::path& path) {
    struct stat st {};
    if (::lstat(path.c_str(), &st) != 0) return std::nullopt;
    return FileId{st.st_dev, st.st_ino};
}
#endif

}  // namespace

Result<fs::path> privateFolder(bool create) {
#if defined(_WIN32)
    auto user = daemon::wire::userRuntimeDir();
    if (!user) return user.error();
    const fs::path dir = user.value().parent_path() / std::string(kEndpointFolderName);
    std::error_code error;
    if (create) fs::create_directories(dir, error);
    if (!fs::is_directory(dir, error)) return Error{Errc::NotFound, "no folder " + daemon::wire::pathUtf8(dir), {}};
    return dir;
#else
    auto runtime = daemon::wire::runtimeDir();
    if (!runtime) return runtime.error();
    const fs::path dir = runtime.value() / std::string(kEndpointFolderName);
    if (auto checked = transport::checkEndpointDir(dir, create); !checked) return checked.error();
    return dir;
#endif
}

std::string processInstance(std::string_view app) { return std::string(app) + "-" + std::to_string(transport::selfPid()); }

Endpoint endpointIn(const fs::path& dir, std::string_view name) {
#if defined(_WIN32)
    // The folder is the user's own, so its hash keeps the pipe names of two users apart.
    return Endpoint{{}, fs::path(pipeName(name, daemon::wire::sha256Hex(daemon::wire::pathUtf8(dir)).substr(0, 16)))};
#else
    return Endpoint{dir, dir / (std::string(name) + ".sock")};
#endif
}

Result<transport::Fd> connectEndpoint(const Endpoint& endpoint) {
    auto connected = transport::connectEndpoint(daemonEndpoint(endpoint));
    if (!connected && connected.error().code == Errc::NotFound) {
        return Error{Errc::NotFound, "no app listens at " + daemon::wire::pathUtf8(endpoint.socket), {}};
    }
    return connected;
}

Result<ConnectAttempt> startConnectEndpoint(const Endpoint& endpoint) {
#if defined(_WIN32)
    auto connected = connectEndpoint(endpoint);
    if (!connected) return connected.error();
    return ConnectAttempt{std::move(connected).value(), false};
#else
    if (auto dir = transport::checkEndpointDir(endpoint.dir, false); !dir) return dir.error();
    sockaddr_un address{};
    address.sun_family = AF_UNIX;
    const std::string& text = endpoint.socket.native();
    if (text.size() >= sizeof(address.sun_path)) {
        return Error{Errc::Invalid, "socket path does not fit sun_path: " + text, {}};
    }
    std::memcpy(address.sun_path, text.data(), text.size());
    transport::Fd fd(::socket(AF_UNIX, SOCK_STREAM, 0));
    if (!fd.valid()) {
        return Error{Errc::Internal, "socket: " + std::generic_category().message(errno), {}};
    }
    (void)::fcntl(fd.get(), F_SETFD, FD_CLOEXEC);
#if defined(SO_NOSIGPIPE)
    const int on = 1;
    (void)::setsockopt(fd.get(), SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
    if (auto nb = transport::setNonBlocking(fd.get()); !nb) return nb.error();
    while (true) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): POSIX sockaddr connect
        const int rc = ::connect(fd.get(), reinterpret_cast<const sockaddr*>(&address), sizeof(sockaddr_un));
        if (rc == 0) break;
        const int err = errno;
        if (err == EINTR) continue;
        if (err == EISCONN) break;
        if (err == ENOENT || err == ECONNREFUSED) {
            return Error{Errc::NotFound, "no app listens at " + daemon::wire::pathUtf8(endpoint.socket), {}};
        }
        if (err == EINPROGRESS) {
            return ConnectAttempt{std::move(fd), true};
        }
        if (err == EAGAIN || err == EWOULDBLOCK) {
            return Error{Errc::Offline, "app socket is busy at " + daemon::wire::pathUtf8(endpoint.socket), {}, true};
        }
        return Error{Errc::Offline,
                     "connect " + daemon::wire::pathUtf8(endpoint.socket) + ": " + std::generic_category().message(err),
                     {},
                     true};
    }
    if (!samePeerUser(fd.get())) {
        return Error{Errc::Unauthorized, "the app socket belongs to another user", "peer_uid"};
    }
    return ConnectAttempt{std::move(fd), false};
#endif
}

Result<void> finishConnectEndpoint(transport::Handle fd) {
#if defined(_WIN32)
    (void)fd;
    return {};
#else
    if (fd < 0) return Error{Errc::Offline, "the app socket is closed", {}};
    int soErr = 0;
    socklen_t soLen = sizeof(soErr);
    if (::getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &soLen) != 0) {
        return Error{Errc::Offline, "getsockopt SO_ERROR: " + std::generic_category().message(errno), {}, true};
    }
    if (soErr != 0) {
        const Errc code = (soErr == ENOENT || soErr == ECONNREFUSED) ? Errc::NotFound : Errc::Offline;
        return Error{code, "connect failed: " + std::generic_category().message(soErr), {}, code == Errc::Offline};
    }
    if (!samePeerUser(fd)) {
        return Error{Errc::Unauthorized, "the app socket belongs to another user", "peer_uid"};
    }
    return {};
#endif
}

// IO thread state, except the fields under `mutex`.
struct LocalServer::Impl {
    struct Connection {
        transport::Fd fd;
        LineReader reader;
        std::string out;
        std::size_t sent = 0;
    };

    Endpoint endpoint;
    Callbacks callbacks;
    transport::Fd listener;
    transport::WakePipe wake;
#if !defined(_WIN32)
    std::optional<FileId> socketFile;
#endif
    // IO thread only.
    std::map<std::uint64_t, Connection> connections;
    std::uint64_t nextId = 1;

    // Guards outbox, closing and stop: the handoff from any thread to the IO thread.
    std::mutex mutex;
    std::deque<std::pair<std::uint64_t, std::string>> outbox;
    std::vector<std::uint64_t> closing;
    bool stop = false;

    std::thread thread;

    void run();
    void accept();
    // Reads what the peer sent. False when the connection ended.
    bool read(std::uint64_t id, Connection& connection);
    // Sends what waits. False when the connection broke.
    static bool flush(Connection& connection);
    void close(std::uint64_t id);
};

void LocalServer::Impl::run() {
    std::vector<transport::PollItem> items;
    std::vector<std::uint64_t> order;
    while (true) {
        std::deque<std::pair<std::uint64_t, std::string>> messages;
        std::vector<std::uint64_t> ending;
        {
            const std::lock_guard lock(mutex);
            if (stop) return;
            messages.swap(outbox);
            ending.swap(closing);
        }
        for (auto& [id, message] : messages) {
            const auto it = connections.find(id);
            if (it == connections.end()) continue;
            Connection& connection = it->second;
            if (connection.out.size() - connection.sent + message.size() > kMaxQueuedBytes) {
                ending.push_back(id);
                continue;
            }
            connection.out += message;
        }
        for (const std::uint64_t id : ending) close(id);
        // Send before the wait: most answers fit the socket buffer at once.
        std::vector<std::uint64_t> broken;
        for (auto& [id, connection] : connections) {
            if (connection.sent < connection.out.size() && !flush(connection)) broken.push_back(id);
        }
        for (const std::uint64_t id : broken) close(id);

        items.clear();
        order.clear();
        items.push_back({wake.read.get(), transport::kPollIn, 0});
        items.push_back({listener.get(), transport::kPollIn, 0});
        for (const auto& [id, connection] : connections) {
            short events = transport::kPollIn;
            if (connection.sent < connection.out.size()) events = transport::pollWith(events, transport::kPollOut);
            items.push_back({connection.fd.get(), events, 0});
            order.push_back(id);
        }
        if (transport::pollStreams(items, -1) < 0) {
            // A failed wait would spin: leave the loop, and the owner's destructor ends it.
            return;
        }
        if (transport::pollHas(items[0].revents, transport::kPollIn)) transport::drainWake(wake.read.get());
        if (transport::pollHas(items[1].revents, transport::kPollIn)) accept();
        for (std::size_t i = 0; i < order.size(); ++i) {
            const std::uint64_t id = order[i];
            const short revents = items[i + 2].revents;
            const auto it = connections.find(id);
            if (it == connections.end()) continue;
            bool alive = true;
            if (transport::pollHas(revents, transport::pollWith(transport::pollWith(transport::kPollIn, transport::kPollHup), transport::kPollErr))) {
                alive = read(id, it->second);
            }
            if (alive && transport::pollHas(revents, transport::kPollOut)) alive = flush(it->second);
            if (alive && transport::pollHas(revents, transport::kPollInvalid)) alive = false;
            if (!alive) close(id);
        }
    }
}

void LocalServer::Impl::accept() {
    while (true) {
        transport::Fd fd = transport::acceptStream(listener.get());
        if (!fd.valid()) return;
#if !defined(_WIN32)
        if (!samePeerUser(fd.get())) continue;
#endif
        if (connections.size() >= kMaxConnections) continue;
        const std::uint64_t id = nextId++;
        connections.emplace(id, Connection{std::move(fd), LineReader(), {}, 0});
        if (callbacks.opened) callbacks.opened(id);
    }
}

bool LocalServer::Impl::read(std::uint64_t id, Connection& connection) {
    std::array<std::byte, 65536> buffer{};
    while (true) {
        const std::ptrdiff_t n = transport::recvSome(connection.fd.get(), buffer);
        if (n == transport::kIoWouldBlock) return true;
        if (n <= 0) return false;
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): bytes as text
        const std::string_view bytes(reinterpret_cast<const char*>(buffer.data()), static_cast<std::size_t>(n));
        for (auto& event : connection.reader.feedEvents(bytes)) {
            if (event.oversized) {
                if (callbacks.oversized) callbacks.oversized(id);
            } else if (callbacks.message) {
                callbacks.message(id, std::move(event.line));
            }
        }
    }
}

bool LocalServer::Impl::flush(Connection& connection) {
    while (connection.sent < connection.out.size()) {
        const std::string_view rest = std::string_view(connection.out).substr(connection.sent);
        const std::ptrdiff_t n = transport::sendSome(connection.fd.get(), std::as_bytes(std::span(rest.data(), rest.size())));
        if (n == transport::kIoWouldBlock) {
            compactOutBuffer(connection.out, connection.sent);
            return true;
        }
        if (n < 0) return false;
        connection.sent += static_cast<std::size_t>(n);
        compactOutBuffer(connection.out, connection.sent);
    }
    resetOutBuffer(connection.out, connection.sent);
    return true;
}

void LocalServer::Impl::close(std::uint64_t id) {
    if (connections.erase(id) == 0) return;
    if (callbacks.closed) callbacks.closed(id);
}

LocalServer::LocalServer(std::unique_ptr<Impl> impl) : m_impl(std::move(impl)) {}

Result<std::unique_ptr<LocalServer>> LocalServer::start(const Endpoint& endpoint, Callbacks callbacks) {
    // A server that answers keeps the endpoint. A socket file nobody answers is a leftover.
    if (auto existing = connectEndpoint(endpoint); existing) {
        return Error{Errc::Busy, "another app serves " + daemon::wire::pathUtf8(endpoint.socket), {}};
    } else if (existing.error().code != Errc::NotFound) {
        return existing.error();
    }
    auto impl = std::make_unique<Impl>();
    impl->endpoint = endpoint;
    impl->callbacks = std::move(callbacks);
    auto listener = transport::listenEndpoint(daemonEndpoint(endpoint));
    if (!listener) {
        // On Windows a second first instance of the pipe fails: another app serves it.
        return listener.error();
    }
    impl->listener = std::move(listener).value();
#if !defined(_WIN32)
    impl->socketFile = fileId(endpoint.socket);
#endif
    auto wake = transport::makeWakePipe();
    if (!wake) return wake.error();
    impl->wake = std::move(wake).value();
    transport::ignoreBrokenPipeSignal();
    // The IO thread reads the Impl, which the server owns and outlives it: the destructor joins first.
    Impl* state = impl.get();
    impl->thread = std::thread([state] { state->run(); });
    return std::unique_ptr<LocalServer>(new LocalServer(std::move(impl)));  // NOLINT(cppcoreguidelines-owning-memory): private constructor, owned at once
}

LocalServer::~LocalServer() {
    // A destructor does not throw: a failed join or a failed removal leaves
    // a socket file, which the next start of the endpoint unlinks.
    try {
        {
            const std::lock_guard lock(m_impl->mutex);
            m_impl->stop = true;
        }
        transport::wake(m_impl->wake.write.get());
        if (m_impl->thread.joinable()) m_impl->thread.join();
        m_impl->connections.clear();
        m_impl->listener.reset();
#if !defined(_WIN32)
        // Another app that took the endpoint over keeps its own socket file.
        if (const auto now = fileId(m_impl->endpoint.socket);
            now && m_impl->socketFile && now->device == m_impl->socketFile->device && now->inode == m_impl->socketFile->inode) {
            transport::removeEndpoint(daemonEndpoint(m_impl->endpoint));
        }
#endif
    } catch (...) {  // NOLINT(bugprone-empty-catch): see the comment above
    }
}

void LocalServer::send(std::uint64_t connection, std::string message) {
    message.push_back('\n');
    {
        const std::lock_guard lock(m_impl->mutex);
        m_impl->outbox.emplace_back(connection, std::move(message));
    }
    transport::wake(m_impl->wake.write.get());
}

void LocalServer::disconnect(std::uint64_t connection) {
    {
        const std::lock_guard lock(m_impl->mutex);
        m_impl->closing.push_back(connection);
    }
    transport::wake(m_impl->wake.write.get());
}

const Endpoint& LocalServer::endpoint() const { return m_impl->endpoint; }

// The sessions of the open connections. Owner thread only.
struct LocalSessions::State {
    // One connection's session and its sending half.
    struct Peer : Transport {
        Peer(State& owner, std::uint64_t id) : state(owner), connection(id), session(owner.info, owner.provider, *this) {}
        void send(std::string message) override {
            if (state.server != nullptr) state.server->send(connection, std::move(message));
        }
        State& state;
        std::uint64_t connection;
        Session session;
    };

    State(ServerInfo i, ToolProvider& p) : info(std::move(i)), provider(p) {}

    ServerInfo info;
    ToolProvider& provider;
    // The hub's server while it listens. Not owned.
    LocalServer* server = nullptr;
    std::map<std::uint64_t, std::unique_ptr<Peer>> peers;
};

LocalSessions::LocalSessions(ServerInfo info, ToolProvider& provider, Post post)
    : m_state(std::make_shared<State>(std::move(info), provider)), m_post(std::move(post)) {}

LocalSessions::~LocalSessions() {
    for (auto& [id, peer] : m_state->peers) peer->session.close();
    m_state->server = nullptr;
    m_server.reset();
    m_state->peers.clear();
}

Result<void> LocalSessions::listen(const Endpoint& endpoint) {
    if (m_server) return {};
    const std::weak_ptr<State> weak = m_state;
    const Post post = m_post;
    LocalServer::Callbacks callbacks;
    callbacks.opened = [weak, post](std::uint64_t id) {
        post([weak, id] {
            const auto state = weak.lock();
            if (!state || state->peers.contains(id)) return;
            state->peers.emplace(id, std::make_unique<State::Peer>(*state, id));
        });
    };
    callbacks.message = [weak, post](std::uint64_t id, std::string message) {
        post([weak, id, message = std::move(message)] {
            const auto state = weak.lock();
            if (!state) return;
            const auto it = state->peers.find(id);
            if (it != state->peers.end()) it->second->session.receive(message);
        });
    };
    callbacks.closed = [weak, post](std::uint64_t id) {
        post([weak, id] {
            const auto state = weak.lock();
            if (state) state->peers.erase(id);
        });
    };
    callbacks.oversized = [weak, post](std::uint64_t id) {
        post([weak, id] {
            const auto state = weak.lock();
            if (!state) return;
            const auto it = state->peers.find(id);
            if (it != state->peers.end()) it->second->session.rejectOversized();
        });
    };
    auto server = LocalServer::start(endpoint, std::move(callbacks));
    if (!server) return server.error();
    m_server = std::move(server).value();
    m_state->server = m_server.get();
    return {};
}

std::size_t LocalSessions::connections() const { return m_state->peers.size(); }

void LocalSessions::notifyToolsChanged() {
    for (auto& [id, peer] : m_state->peers) peer->session.notifyToolsChanged();
}

namespace {

// Writes `text` to `path` through a temporary file in the same folder and a rename.
Result<void> writeAtomically(const fs::path& path, const std::string& text) {
    const fs::path temporary = path.parent_path() / (path.filename().string() + ".tmp-" + transport::randomHex32().substr(0, 8));
    {
        std::ofstream out(temporary, std::ios::binary | std::ios::trunc);
        if (!out) return Error{Errc::Internal, "cannot write " + daemon::wire::pathUtf8(temporary), {}};
        out << text;
        if (!out.flush()) return Error{Errc::Internal, "cannot write " + daemon::wire::pathUtf8(temporary), {}};
    }
    std::error_code error;
    fs::permissions(temporary, fs::perms::owner_read | fs::perms::owner_write, fs::perm_options::replace, error);
    fs::rename(temporary, path, error);
    if (error) {
        fs::remove(temporary, error);
        return Error{Errc::Internal, "cannot replace " + daemon::wire::pathUtf8(path), {}};
    }
    return {};
}

Json readJson(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return nullptr;
    const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    return Json::parse(text, nullptr, false);
}

std::string describeApp(const AppRecord& app) {
    const std::string name = app.info.value("project_name", std::string());
    const std::string id = app.info.value("project_id", std::string());
    std::string out = name.empty() ? (id.empty() ? app.instance : id) : name;
    if (!id.empty() && !name.empty()) out += " (" + id + ")";
    return out;
}

}  // namespace

AppPresence::AppPresence(fs::path dir, std::string instance, Endpoint endpoint)
    : m_dir(std::move(dir)), m_instance(std::move(instance)), m_endpoint(std::move(endpoint)) {}

AppPresence::~AppPresence() {
    // A destructor does not throw: a record left behind is removed by the
    // next reader once this process is gone.
    try {
        std::error_code error;
        fs::remove(m_dir / (m_instance + ".json"), error);
    } catch (...) {  // NOLINT(bugprone-empty-catch): see the comment above
    }
}

Result<void> AppPresence::update(const Json& info) {
    const Json record{{"pid", transport::selfPid()},
                      {"instance", m_instance},
                      {"socket", daemon::wire::pathUtf8(m_endpoint.socket)},
                      {"info", info}};
    return writeAtomically(m_dir / (m_instance + ".json"), dumpJson(record));
}

std::vector<AppRecord> listApps(const fs::path& dir, std::string_view app) {
    std::vector<AppRecord> out;
    std::error_code error;
    const std::string prefix = std::string(app) + "-";
    for (fs::directory_iterator it(dir, error), end; !error && it != end; it.increment(error)) {
        const std::string file = it->path().filename().string();
        if (!file.starts_with(prefix) || !file.ends_with(".json")) continue;
        const Json record = readJson(it->path());
        if (!record.is_object() || !record.contains("pid") || !record["pid"].is_number_integer()) continue;
        const std::int64_t pid = record["pid"].get<std::int64_t>();
        if (transport::processGone(pid)) {
            // A process that ended without its destructors leaves its record
            // and its socket file. Both carry the record's file name.
            std::error_code removed;
            fs::remove(it->path(), removed);
#if !defined(_WIN32)
            fs::remove(dir / (file.substr(0, file.size() - 5) + ".sock"), removed);
#endif
            continue;
        }
        AppRecord entry;
        entry.pid = pid;
        entry.instance = record.value("instance", file.substr(0, file.size() - 5));
        entry.endpoint = Endpoint{dir, daemon::wire::pathFromUtf8(record.value("socket", std::string()))};
        entry.info = record.value("info", Json::object());
        out.push_back(std::move(entry));
    }
    std::ranges::sort(out, {}, &AppRecord::instance);
    return out;
}

std::variant<AppRecord, std::string> chooseApp(const std::vector<AppRecord>& apps, std::string_view project, std::string_view appTitle) {
    if (apps.empty()) return "No " + std::string(appTitle) + " is open. Open it, then retry.";
    std::string list;
    for (const auto& app : apps) list += (list.empty() ? "" : ", ") + describeApp(app);
    if (!project.empty()) {
        for (const auto& app : apps) {
            if (app.info.value("project_id", std::string()) == project || app.info.value("project_name", std::string()) == project) return app;
        }
        return "No open " + std::string(appTitle) + " window has the project \"" + std::string(project) + "\". Open windows: " + list + ".";
    }
    if (apps.size() == 1) return apps.front();
    const AppRecord* focused = nullptr;
    for (const auto& app : apps) {
        if (!app.info.value("focused", false)) continue;
        if (focused == nullptr || app.info.value("focused_at_ms", std::int64_t{0}) > focused->info.value("focused_at_ms", std::int64_t{0})) {
            focused = &app;
        }
    }
    if (focused != nullptr) return *focused;
    return std::to_string(apps.size()) + " " + std::string(appTitle) + " windows are open and none has the focus: " + list +
           ". Pass `project` with one of these names.";
}

Result<void> writeToolsCache(const fs::path& dir, std::string_view app, const Json& cache) {
    return writeAtomically(dir / (std::string(app) + ".tools.json"), dumpJson(cache));
}

Json readToolsCache(const fs::path& dir, std::string_view app) {
    Json cache = readJson(dir / (std::string(app) + ".tools.json"));
    return cache.is_object() ? cache : Json();
}

}  // namespace nodetool::mcp
