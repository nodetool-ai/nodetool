#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/mcp/server.h"

#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

// The local endpoints of an app's MCP server, one for each app process, the
// records that tell the relay which processes run, and the server that
// listens. An endpoint follows the rules of the daemon endpoint (daemon.md
// 4.1): a Unix socket in <rt>/nodetool-mcp, a real folder of this user with
// mode 0700 below a runtime folder that only this user can write, and a peer
// uid check. On Windows it is a named pipe that admits the current user's SID
// only and refuses remote clients. Messages are newline-delimited JSON-RPC,
// as on the stdio transport of MCP. Qt-free.
namespace nodetool::mcp {

// Where an app's MCP server listens. Immutable value.
struct Endpoint {
    // <rt>/nodetool-mcp on POSIX. Empty on Windows.
    std::filesystem::path dir;
    // <dir>/<app>.sock, or \\.\pipe\nodetool-mcp-<app>-<key> on Windows.
    std::filesystem::path socket;
};

inline constexpr std::string_view kEndpointFolderName = "nodetool-mcp";

// The private folder of the endpoints, the app records and the tools cache:
// <rt>/nodetool-mcp on POSIX, checked like the daemon's endpoint folder, and
// %LOCALAPPDATA%\nodetool-mcp on Windows. `create` makes a missing folder.
Result<std::filesystem::path> privateFolder(bool create);
// The endpoint of one app process: <dir>/<name>.sock, or
// \\.\pipe\nodetool-mcp-<name>-<key> on Windows. `name` is file-name-safe,
// such as "timeline-4711".
Endpoint endpointIn(const std::filesystem::path& dir, std::string_view name);
// <app>-<pid> of this process.
std::string processInstance(std::string_view app);

// Connects and checks that the peer runs as this user.
// NotFound: nothing listens. Unauthorized: the folder or the peer breaks a rule.
Result<daemon::transport::Fd> connectEndpoint(const Endpoint& endpoint);

// Result of a non-blocking connect attempt on an app endpoint. Value; moves
// ownership of `fd` to the caller.
struct ConnectAttempt {
    daemon::transport::Fd fd;
    // True on POSIX when connect(2) returned EINPROGRESS and waits for kPollOut
    // before finishConnectEndpoint() completes the peer check.
    bool connecting = false;
};
// Starts a non-blocking connect to an app endpoint (POSIX). Falls back to
// connectEndpoint() on Windows named pipes.
Result<ConnectAttempt> startConnectEndpoint(const Endpoint& endpoint);
// Completes an EINPROGRESS connect after kPollOut fires, checking SO_ERROR and
// same-user peer ownership.
Result<void> finishConnectEndpoint(daemon::transport::Handle fd);

// Accepts same-user connections on one endpoint and moves newline-delimited
// messages between them and its owner.
//
// Thread-safe: send and disconnect take m_impl's mutex and wake the IO thread.
// The callbacks run on the IO thread, without the mutex held, and never after
// the destructor returns. The destructor stops and joins the IO thread, closes
// every connection and removes the socket file while it is still this
// server's.
class LocalServer {
public:
    struct Callbacks {
        std::function<void(std::uint64_t connection)> opened;
        std::function<void(std::uint64_t connection, std::string message)> message;
        std::function<void(std::uint64_t connection)> closed;
        std::function<void(std::uint64_t connection)> oversized;
    };

    // The most connections at one time. A later one is closed at once.
    static constexpr std::size_t kMaxConnections = 16;
    // The most bytes that wait for one slow reader. Past it the connection closes.
    static constexpr std::size_t kMaxQueuedBytes = std::size_t{64} * 1024 * 1024;

    // Busy: another process answers on the endpoint. The folder rules fail as in connectEndpoint.
    static Result<std::unique_ptr<LocalServer>> start(const Endpoint& endpoint, Callbacks callbacks);
    ~LocalServer();
    LocalServer(const LocalServer&) = delete;
    LocalServer& operator=(const LocalServer&) = delete;
    LocalServer(LocalServer&&) = delete;
    LocalServer& operator=(LocalServer&&) = delete;

    // Queues one message for a connection and adds the line end. A closed connection drops it.
    void send(std::uint64_t connection, std::string message);
    // Closes a connection. Its closed callback runs on the IO thread.
    void disconnect(std::uint64_t connection);
    const Endpoint& endpoint() const;

private:
    struct Impl;
    explicit LocalServer(std::unique_ptr<Impl> impl);
    std::unique_ptr<Impl> m_impl;
};

// What one running app process tells the relay. Immutable value.
struct AppRecord {
    std::int64_t pid = 0;
    std::string instance;  // such as "timeline-4711"
    Endpoint endpoint;
    // {project_id, project_name, timeline_ids, focused, focused_at_ms}
    Json info;
};

// This process's record, <dir>/<instance>.json with mode 0600, written by an
// atomic rename. Owner thread only. The destructor removes the file.
class AppPresence {
public:
    AppPresence(std::filesystem::path dir, std::string instance, Endpoint endpoint);
    ~AppPresence();
    AppPresence(const AppPresence&) = delete;
    AppPresence& operator=(const AppPresence&) = delete;
    AppPresence(AppPresence&&) = delete;
    AppPresence& operator=(AppPresence&&) = delete;
    // Replaces the record's info.
    Result<void> update(const Json& info);

private:
    std::filesystem::path m_dir;
    std::string m_instance;
    Endpoint m_endpoint;
};

// The records of `app` in `dir` whose process still runs. Removes the record
// of a process that ended.
std::vector<AppRecord> listApps(const std::filesystem::path& dir, std::string_view app);
// The app a call goes to: the one whose project_id or project_name equals
// `project`, else the only one, else the focused one. A text says why none
// fits and lists the open ones.
std::variant<AppRecord, std::string> chooseApp(const std::vector<AppRecord>& apps, std::string_view project, std::string_view appTitle);

// The tools and the resources the relay serves while no app runs:
// <dir>/<app>.tools.json, written by each app at its start. Free functions,
// safe on any thread; the write is an atomic rename.
Result<void> writeToolsCache(const std::filesystem::path& dir, std::string_view app, const Json& cache);
// Null when there is none.
Json readToolsCache(const std::filesystem::path& dir, std::string_view app);

// An app's MCP endpoint: a LocalServer and one Session for each connection,
// all answered by one provider.
//
// Owner thread only, the provider's. The server's callbacks run on its IO
// thread and hand each event to the owner thread through `post`. A posted
// task holds a weak reference to the state and does nothing once the hub is
// gone. The destructor closes every session, then stops the server, which
// joins its IO thread.
class LocalSessions {
public:
    // Runs a task later on the owner thread. Thread-safe.
    using Post = std::function<void(std::function<void()>)>;

    // Borrows the provider, which must outlive the hub.
    LocalSessions(ServerInfo info, ToolProvider& provider, Post post);
    ~LocalSessions();
    LocalSessions(const LocalSessions&) = delete;
    LocalSessions& operator=(const LocalSessions&) = delete;
    LocalSessions(LocalSessions&&) = delete;
    LocalSessions& operator=(LocalSessions&&) = delete;

    // Listens on the endpoint of this process.
    Result<void> listen(const Endpoint& endpoint);
    bool listening() const { return m_server != nullptr; }
    // The open connections.
    std::size_t connections() const;
    // Tells the client of each open session that tools/list changed
    // (Session::notifyToolsChanged). Owner thread.
    void notifyToolsChanged();

private:
    struct State;
    // Shared with nothing that owns it: posted tasks hold weak references, so
    // a task that runs after the hub is gone finds it expired.
    std::shared_ptr<State> m_state;
    Post m_post;
    std::unique_ptr<LocalServer> m_server;
};

}  // namespace nodetool::mcp
