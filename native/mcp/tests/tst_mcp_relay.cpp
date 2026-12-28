// The local endpoint and the stdio relay: an MCP client speaks to the relay
// over pipes, and the relay reaches the app's sessions over the endpoint.
// The test thread is the app's owner thread. The relay runs on a thread of
// its own, and one more thread collects its answers.
#include "nodetool/mcp/code.h"
#include "nodetool/mcp/local.h"
#include "nodetool/mcp/relay.h"
#if defined(NODETOOL_MCP_HAS_SIDECAR)
#include "nodetool/mcp/sidecar.h"
#endif

#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <future>
#include <iostream>
#include <limits>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace {

// The value of an answer that must have arrived.
template <class T>
T& got(std::optional<T>& value) {
    if (!value.has_value()) throw std::runtime_error("no answer arrived");
    return *value;
}

using nodetool::mcp::Json;
namespace mcp = nodetool::mcp;
namespace transport = nodetool::daemon::transport;
using namespace std::chrono_literals;

void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

// Explicit environment skip (distinct from PASS and FAIL). Value.
struct SkipCase : std::runtime_error {
    using std::runtime_error::runtime_error;
};

// Local provider serving a large configurable resource payload. Relay thread only.
class LargeResourceTools : public mcp::ToolProvider {
public:
    explicit LargeResourceTools(std::size_t bytes) : m_payload(bytes, 'R') {}
    void listTools(ToolsDone done) override { done(Json::array()); }
    void callTool(const std::string&, Json, CallDone done) override {
        // Deliberately leave pending when called (to verify provider grace expiry
        // independently of already-queued stdout draining).
        m_held.push_back(std::move(done));
    }
    Json resources() const override {
        return Json::array({Json{{"uri", "test://large"}, {"name", "large"}, {"mimeType", "text/plain"}}});
    }
    Json readResource(const std::string& uri) const override {
        if (uri != "test://large") return nullptr;
        return Json::array({Json{{"uri", uri}, {"mimeType", "text/plain"}, {"text", m_payload}}});
    }

private:
    std::string m_payload;
    std::vector<CallDone> m_held;
};

// The owner thread's task queue. post is thread-safe and guarded by `mutex`.
// runUntil runs on the test thread.
class OwnerLoop {
public:
    void post(std::function<void()> task) {
        {
            const std::lock_guard lock(mutex);
            tasks.push_back(std::move(task));
        }
        wake.notify_all();
    }
    bool runUntil(const std::function<bool()>& done, std::chrono::milliseconds timeout = 10s) {
        const auto end = std::chrono::steady_clock::now() + timeout;
        while (!done()) {
            std::function<void()> task;
            {
                std::unique_lock lock(mutex);
                if (!wake.wait_until(lock, end, [this] { return !tasks.empty(); })) return done();
                task = std::move(tasks.front());
                tasks.pop_front();
            }
            task();
        }
        return true;
    }

private:
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<std::function<void()>> tasks;
};

void makePipe(int (&fds)[2]) {
#if defined(_WIN32)
    require(::_pipe(fds, 1 << 16, _O_BINARY) == 0, "pipe");
#else
    require(::pipe(fds) == 0, "pipe");
#endif
}

void closeFd(int fd) {
#if defined(_WIN32)
    ::_close(fd);
#else
    ::close(fd);
#endif
}

void closeOnce(int& fd) {
    const int current = std::exchange(fd, -1);
    if (current >= 0) closeFd(current);
}

std::ptrdiff_t readFd(int fd, char* buffer, std::size_t size) {
#if defined(_WIN32)
    return ::_read(fd, buffer, static_cast<unsigned>(size));
#else
    return ::read(fd, buffer, size);
#endif
}

// An MCP client of one relay. The relay thread and the answer thread are
// joined by the destructor, after the input pipe closes. `mutex` guards `answers`.
class Client {
public:
    template <class Place>
    Client(OwnerLoop& loop, const Place& place, mcp::ToolProvider& local) : m_loop(loop) {
        makePipe(m_toRelay);
        makePipe(m_fromRelay);
        m_options.dir = place.dir;
        m_options.app = place.app;
        m_options.appTitle = "Test Timeline";
        m_options.info = {"test-timeline", "1.0", {}};
        m_options.local = &local;
        m_options.input = m_toRelay[0];
        m_options.output = m_fromRelay[1];
        m_relay = std::thread([this] {
            m_status = mcp::runRelay(m_options);
            closeFd(m_fromRelay[1]);
        });
        m_reader = std::thread([this] {
            mcp::LineReader reader;
            char buffer[4096];
            while (true) {
                const std::ptrdiff_t n = readFd(m_fromRelay[0], buffer, sizeof(buffer));
                if (n <= 0) break;
                for (auto& line : reader.feed(std::string_view(buffer, static_cast<std::size_t>(n)))) {
                    {
                        const std::lock_guard lock(m_mutex);
                        m_answers.push_back(Json::parse(line));
                    }
                    m_loop.post([] {});
                }
            }
        });
    }
    ~Client() {
        closeInput();
        m_relay.join();
        m_reader.join();
        closeFd(m_fromRelay[0]);
        closeFd(m_toRelay[0]);
    }
    Client(const Client&) = delete;
    Client& operator=(const Client&) = delete;

    void closeInput() {
        if (m_toRelay[1] >= 0) closeFd(std::exchange(m_toRelay[1], -1));
    }
    // Sends a request and runs the owner loop until its answer arrives.
    Json call(int id, const std::string& method, const Json& params = Json::object()) {
        send(id, method, params);
        return await(id);
    }
    void send(int id, const std::string& method, const Json& params = Json::object()) {
        const std::string line = Json{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}}.dump() + "\n";
        require(static_cast<bool>(transport::writeAllFile(m_toRelay[1], line)), "write to the relay");
    }
    Json await(int id) {
        std::optional<Json> found;
        const bool arrived = m_loop.runUntil([&] {
            const std::lock_guard lock(m_mutex);
            for (auto it = m_answers.begin(); it != m_answers.end(); ++it) {
                if (it->contains("id") && it->at("id") == id) {
                    found = *it;
                    m_answers.erase(it);
                    return true;
                }
            }
            return false;
        });
        require(arrived, "no answer to request " + std::to_string(id));
        return got(found);
    }
    // Runs the owner loop until a notification with `method` arrives. False after 10 s.
    bool awaitNotification(const std::string& method) {
        return m_loop.runUntil([&] {
            const std::lock_guard lock(m_mutex);
            for (auto it = m_answers.begin(); it != m_answers.end(); ++it) {
                if (!it->contains("id") && it->value("method", std::string()) == method) {
                    m_answers.erase(it);
                    return true;
                }
            }
            return false;
        });
    }
    int status() const { return m_status; }

private:
    OwnerLoop& m_loop;
    int m_toRelay[2]{-1, -1};
    int m_fromRelay[2]{-1, -1};
    mcp::RelayOptions m_options;
    int m_status = -1;
    std::mutex m_mutex;
    std::vector<Json> m_answers;
    std::thread m_relay;
    std::thread m_reader;
};

mcp::CommandCatalog catalog() {
    const auto classify = [](std::string_view tool) -> std::optional<mcp::CommandHints> {
        if (tool == "ui_timeline_get_state") return mcp::CommandHints{true, false, false};
        return mcp::CommandHints{false, false, false};
    };
    mcp::CommandCatalog out;
    out.add("timeline",
            Json::array({Json{{"name", "ui_timeline_get_state"}, {"description", "Read the timeline."}},
                         Json{{"name", "ui_timeline_add_marker"},
                              {"description", "Add a marker."},
                              {"parameters", {{"type", "object"}, {"properties", {{"timeMs", {{"type", "number"}}}}}}}},
                         Json{{"name", "ui_timeline_slow"}, {"description", "Never replies."}}}),
            "ui_timeline_", classify, "timeline_id");
    return out;
}

mcp::CodeSurface testSurface() { return {"timeline", "Test Timeline", "test-timeline"}; }
Json directList() { return Json::array({Json{{"name", "view_image"}, {"description", "Look."}, {"inputSchema", {{"type", "object"}}}}}); }
constexpr const char* kOffline = "No Test Timeline is open. Open it, then retry.";

// A fresh app name in the user's private folder, so runs never meet.
struct Place {
    Place() {
        auto folder = mcp::privateFolder(true);
        require(static_cast<bool>(folder), "the private folder resolves");
        dir = folder.value();
        app = "tst-mcp-" + transport::randomHex32().substr(0, 8);
    }
    ~Place() {
        try {
            std::error_code error;
            std::filesystem::remove(dir / (app + ".tools.json"), error);
        } catch (...) {  // NOLINT(bugprone-empty-catch): a test leaves a cache file at worst
        }
    }
    Place(const Place&) = delete;
    Place& operator=(const Place&) = delete;
    Place(Place&&) = delete;
    Place& operator=(Place&&) = delete;
    std::filesystem::path dir;
    std::string app;
};

// One app process: its markers, its runner, its sessions and its record.
// Test thread only. Members are destroyed in reverse order: the record, the
// sessions, the tools, then the runner.
struct App {
    App(OwnerLoop& loop, const Place& place, const std::string& name, const Json& info)
        : endpoint(mcp::endpointIn(place.dir, place.app + "-" + name)),
          runner(
              catalog(), testSurface(),
              [this](const mcp::Command& command, Json, const Json&, const mcp::CodeRunner::Reply& reply) {
                  if (command.name == "get_state") {
                      reply(Json{{"ok", true}, {"markers", markers}});
                  } else if (command.name == "add_marker") {
                      markers += 1;
                      reply(Json{{"ok", true}});
                  } else {
                      held.push_back(reply);
                  }
              },
              [&loop](std::function<void()> task) { loop.post(std::move(task)); }),
          tools(runner.catalog(), testSurface(), {}, &runner, directList(),
                [this](const std::string&, Json, const mcp::ToolProvider::CallDone& done) {
                    done(mcp::jsonResult(Json{{"looked", endpoint.socket.filename().string()}}));
                }),
          sessions({"test-timeline", "1.0", {}, true}, tools, [&loop](std::function<void()> task) { loop.post(std::move(task)); }),
          presence(place.dir, place.app + "-" + name, endpoint) {
        require(static_cast<bool>(sessions.listen(endpoint)), "the app listens");
        require(static_cast<bool>(presence.update(info)), "the app writes its record");
    }

    mcp::Endpoint endpoint;
    int markers = 0;
    std::vector<mcp::CodeRunner::Reply> held;
    mcp::CodeRunner runner;
    mcp::CodeTools tools;
    mcp::LocalSessions sessions;
    mcp::AppPresence presence;
};

std::string text(const Json& answer) { return answer["result"]["content"][0]["text"].get<std::string>(); }

Json callCode(Client& client, int id, const std::string& code, const Json& extra = Json::object()) {
    Json arguments{{"code", code}};
    arguments.update(extra);
    return client.call(id, "tools/call", {{"name", "execute_code"}, {"arguments", arguments}});
}

void chooseAppRules() {
    const auto record = [](const std::string& instance, const std::string& project, bool focused, std::int64_t at) {
        mcp::AppRecord out;
        out.instance = instance;
        out.info = Json{{"project_id", project + "-id"}, {"project_name", project}, {"focused", focused}, {"focused_at_ms", at}};
        return out;
    };
    const std::vector<mcp::AppRecord> none;
    require(std::get<std::string>(mcp::chooseApp(none, "", "Test Timeline")) == kOffline, "no app says what to open");
    const std::vector<mcp::AppRecord> one{record("a", "Alpha", false, 0)};
    require(std::get<mcp::AppRecord>(mcp::chooseApp(one, "", "Test Timeline")).instance == "a", "the only app is chosen");
    const std::vector<mcp::AppRecord> two{record("a", "Alpha", true, 5), record("b", "Beta", true, 9)};
    require(std::get<mcp::AppRecord>(mcp::chooseApp(two, "", "Test Timeline")).instance == "b", "the latest focus wins");
    require(std::get<mcp::AppRecord>(mcp::chooseApp(two, "Alpha", "Test Timeline")).instance == "a", "a project name picks its app");
    require(std::get<mcp::AppRecord>(mcp::chooseApp(two, "Beta-id", "Test Timeline")).instance == "b", "a project id picks its app");
    const std::string missing = std::get<std::string>(mcp::chooseApp(two, "Gamma", "Test Timeline"));
    require(missing.find("Alpha (Alpha-id), Beta (Beta-id)") != std::string::npos, "an unknown project lists the open ones: " + missing);
    const std::vector<mcp::AppRecord> unfocused{record("a", "Alpha", false, 0), record("b", "Beta", false, 0)};
    const std::string unclear = std::get<std::string>(mcp::chooseApp(unfocused, "", "Test Timeline"));
    require(unclear.find("none has the focus") != std::string::npos && unclear.find("Pass `project`") != std::string::npos,
            "two unfocused apps ask for a project: " + unclear);
}

void deadRecordsAndBlockedFolders() {
    const Place place;
    const std::filesystem::path record = place.dir / (place.app + "-dead.json");
    const std::filesystem::path socket = place.dir / (place.app + "-dead.sock");
    {
        std::ofstream(record) << Json{{"pid", 999999}, {"instance", place.app + "-dead"}, {"socket", socket.string()}}.dump();
        std::ofstream(socket) << "left over";
    }
    require(mcp::listApps(place.dir, place.app).empty(), "a record of a process that ended is not listed");
    require(!std::filesystem::exists(record) && !std::filesystem::exists(socket), "its record and its socket file are removed");
    mcp::CachedTools blocked({}, place.app, testSurface(), "The relay cannot read the folder.");
    std::optional<std::variant<Json, mcp::RpcError>> answer;
    blocked.callTool("execute_code", Json{{"code", "return 1;"}}, [&answer](std::variant<Json, mcp::RpcError> value) { answer = std::move(value); });
    require(std::get<Json>(got(answer))["content"][0]["text"] == "The relay cannot read the folder.", "a blocked folder answers its own text");
}

void offlineRelayAnswersItself() {
    OwnerLoop loop;
    const Place place;
    mcp::CachedTools local(place.dir, place.app, testSurface());
    {
        Client client(loop, place, local);
        const Json init = client.call(1, "initialize", {{"protocolVersion", "2025-06-18"}});
        require(init["result"]["serverInfo"]["name"] == "test-timeline", "the relay answers initialize");
        const Json list = client.call(2, "tools/list");
        require(list["result"]["tools"].size() == 1 && list["result"]["tools"][0]["name"] == "execute_code",
                "without a cache the relay lists execute_code alone");
        const Json call = callCode(client, 3, "return 1;");
        require(call["result"]["isError"] == true && text(call) == kOffline, "a call without an app answers the offline text");
    }
    // An app wrote its cache at its start: the relay serves it while no app runs.
    const mcp::CommandCatalog commands = catalog();
    mcp::CodeTools tools(commands, testSurface(), {}, nullptr, directList(), {});
    require(static_cast<bool>(mcp::writeToolsCache(place.dir, place.app, tools.cache())), "the cache is written");
    Client client(loop, place, local);
    client.call(1, "initialize", {{"protocolVersion", "2025-06-18"}});
    const Json list = client.call(2, "tools/list");
    require(list["result"]["tools"].size() == 2 && list["result"]["tools"][1]["name"] == "view_image", "the cached tools are listed");
    const Json resource = client.call(3, "resources/read", {{"uri", "test-timeline://commands"}});
    require(resource["result"]["contents"][0]["text"].get<std::string>().find("add_marker") != std::string::npos,
            "the relay reads the cached commands resource");
    const Json direct = client.call(4, "tools/call", {{"name", "view_image"}, {"arguments", Json::object()}});
    require(text(direct) == kOffline, "a direct tool without an app answers the offline text");
}

void relayPicksTheApp() {
    OwnerLoop loop;
    const Place place;
    App alpha(loop, place, "a", {{"project_id", "pa"}, {"project_name", "Alpha"}, {"focused", true}, {"focused_at_ms", 10}});
#if !defined(_WIN32)
    struct stat folder {};
    require(::stat(place.dir.c_str(), &folder) == 0 && (folder.st_mode & 0777U) == 0700U, "the private folder has mode 0700");
    struct stat record {};
    require(::stat((place.dir / (place.app + "-a.json")).c_str(), &record) == 0 && (record.st_mode & 0777U) == 0600U, "a record has mode 0600");
#endif
    mcp::CachedTools local(place.dir, place.app, testSurface());
    Client client(loop, place, local);
    client.call(1, "initialize", {{"protocolVersion", "2025-06-18"}});
    Json call = callCode(client, 2, "await timeline.add_marker({ timeMs: 5 }); return (await timeline.get_state()).markers;");
    require(call["result"]["isError"] == false && text(call) == "1" && alpha.markers == 1, "the call ran in the only app: " + call.dump());

    App beta(loop, place, "b", {{"project_id", "pb"}, {"project_name", "Beta"}, {"focused", false}, {"focused_at_ms", 0}});
    call = callCode(client, 3, "await timeline.add_marker({ timeMs: 6 }); return 'focused';");
    require(alpha.markers == 2 && beta.markers == 0, "without a project the focused app gets the call");
    call = callCode(client, 4, "await timeline.add_marker({ timeMs: 7 }); return 'beta';", {{"project", "Beta"}});
    require(alpha.markers == 2 && beta.markers == 1, "a project argument picks its app");
    const Json direct = client.call(5, "tools/call", {{"name", "view_image"}, {"arguments", {{"project", "pb"}}}});
    require(text(direct).find(place.app + "-b.sock") != std::string::npos, "a direct tool reaches the chosen app: " + text(direct));
    require(static_cast<bool>(alpha.presence.update({{"project_id", "pa"}, {"project_name", "Alpha"}, {"focused", false}})), "alpha loses focus");
    call = callCode(client, 6, "return 1;");
    require(call["result"]["isError"] == true && text(call).find("Alpha (pa), Beta (pb)") != std::string::npos,
            "two unfocused apps get an error that lists them: " + text(call));
}

// The relay asks the running app for tools/list, so a client sees the tools
// the app lists now, and passes the app's notifications/tools/list_changed
// on. While no app can be chosen, the cache answers the list.
void relayListsTheAppsToolsAndPassesListChanged() {
    OwnerLoop loop;
    const Place place;
    App alpha(loop, place, "a", {{"project_id", "pa"}, {"project_name", "Alpha"}, {"focused", true}, {"focused_at_ms", 10}});
    mcp::CachedTools local(place.dir, place.app, testSurface());
    Client client(loop, place, local);
    const Json init = client.call(1, "initialize", {{"protocolVersion", "2025-06-18"}});
    require(init["result"]["capabilities"]["tools"]["listChanged"] == true, "the relay offers tools/list_changed: " + init.dump());
    Json list = client.call(2, "tools/list");
    require(list["result"]["tools"].size() == 2 && list["result"]["tools"][1]["name"] == "view_image",
            "the running app lists its tools, with no cache written: " + list.dump());
    alpha.sessions.notifyToolsChanged();
    require(client.awaitNotification("notifications/tools/list_changed"), "the app's list_changed reaches the client");

    App beta(loop, place, "b", {{"project_id", "pb"}, {"project_name", "Beta"}, {"focused", false}, {"focused_at_ms", 0}});
    require(static_cast<bool>(alpha.presence.update({{"project_id", "pa"}, {"project_name", "Alpha"}, {"focused", false}})), "alpha loses focus");
    list = client.call(3, "tools/list");
    require(list["result"]["tools"].size() == 1 && list["result"]["tools"][0]["name"] == "execute_code",
            "with no app to choose, the relay lists the cache: " + list.dump());
}

void appThatClosesEndsTheCall() {
    OwnerLoop loop;
    const Place place;
    auto app = std::make_unique<App>(loop, place, "a", Json{{"project_name", "Alpha"}, {"focused", true}});
    const mcp::Endpoint endpoint = app->endpoint;
    mcp::CachedTools local(place.dir, place.app, testSurface());
    Client client(loop, place, local);
    client.send(1, "tools/call", {{"name", "execute_code"}, {"arguments", {{"code", "await timeline.slow();"}}}});
    require(loop.runUntil([&app] { return !app->held.empty(); }), "the slow command reached the app");
    app.reset();
    const Json ended = client.await(1);
    require(ended["result"]["isError"] == true && text(ended).find("closed") != std::string::npos, "a closed app ends the call");
    const Json later = callCode(client, 2, "return 1;");
    require(text(later) == kOffline, "after the app closed the relay answers the offline text");
#if !defined(_WIN32)
    require(!std::filesystem::exists(endpoint.socket), "the app removed its socket file");
    require(!std::filesystem::exists(place.dir / (place.app + "-a.json")), "the app removed its record");
#endif
}

#if defined(NODETOOL_MCP_HAS_SIDECAR) && !defined(_WIN32)
std::filesystem::path findNodeExecutable() {
    if (const char* env = std::getenv("NODETOOL_NODE"); env != nullptr && env[0] != '\0') {
        const std::filesystem::path candidate(env);
        if (::access(candidate.c_str(), X_OK) == 0) return candidate;
    }
    const char* pathEnv = std::getenv("PATH");
    if (pathEnv == nullptr) return {};
    const std::string_view all(pathEnv);
    std::size_t start = 0;
    while (start <= all.size()) {
        const std::size_t end = all.find(':', start);
        const std::string_view dir = end == std::string_view::npos ? all.substr(start) : all.substr(start, end - start);
        if (!dir.empty()) {
            const std::filesystem::path candidate = std::filesystem::path(dir) / "node";
            if (::access(candidate.c_str(), X_OK) == 0) return candidate;
        }
        if (end == std::string_view::npos) break;
        start = end + 1;
    }
    return {};
}

// F33: with no app open, SidecarTools spawns the provider sidecar, merges the
// five provider tools into tools/list, forwards provider tool calls (stripping
// routing arguments), recovers once if the sidecar exits, and stops the child
// when the relay closes.
void sidecarServesProviderToolsWithoutApp() {
    const std::filesystem::path node = findNodeExecutable();
    if (node.empty()) throw SkipCase("node executable not found on PATH or NODETOOL_NODE");

    OwnerLoop loop;
    const Place place;
    const std::filesystem::path sandbox = place.dir / (place.app + "-sidecar");
    // Test thread only; removes temp sandbox directory on scope exit.
    struct Cleanup {
        explicit Cleanup(std::filesystem::path d) : dir(std::move(d)) {}
        ~Cleanup() {
            std::error_code ec;
            std::filesystem::remove_all(dir, ec);
        }
        Cleanup(const Cleanup&) = delete;
        Cleanup& operator=(const Cleanup&) = delete;
        std::filesystem::path dir;
    } cleanup(sandbox);
    const std::filesystem::path dataDir = sandbox / "data";
    std::filesystem::create_directories(dataDir);
    const std::filesystem::path script = sandbox / "stub-sidecar.mjs";
    {
        std::ofstream out(script);
        out << R"JS(
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const token = process.env.NODETOOL_SIDECAR_TOKEN || "";
const port = Number(process.env.PORT || "0");
const idx = process.argv.indexOf("--data-dir");
const dataDir = idx >= 0 ? process.argv[idx + 1] : "";
if (!token || token.length < 32 || !port || !dataDir || !process.argv.includes("--exit-on-stdin-close")) {
  process.exit(2);
}
writeFileSync(join(dataDir, "sidecar.pid"), String(process.pid));

const tools = [
  { name: "find_model", description: "live find_model", inputSchema: { type: "object", properties: {} } },
  { name: "list_providers", description: "live list_providers", inputSchema: { type: "object", properties: {} } },
  { name: "list_models", description: "live list_models", inputSchema: { type: "object", properties: {} } },
  { name: "generate_text", description: "live generate_text", inputSchema: { type: "object", properties: {} } },
  { name: "transcribe_audio", description: "live transcribe_audio", inputSchema: { type: "object", properties: {} } },
  { name: "not_a_provider_tool", description: "filtered", inputSchema: { type: "object", properties: {} } },
];

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  if (req.method === "POST" && req.url === "/mcp") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    let result;
    if (msg.method === "tools/list") {
      result = { tools };
    } else if (msg.method === "tools/call") {
      result = {
        content: [{ type: "text", text: JSON.stringify({ name: msg.params.name, arguments: msg.params.arguments, pid: process.pid }) }],
      };
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "unknown" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, "127.0.0.1");
const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.stdin.once("end", stop);
process.stdin.once("close", stop);
process.stdin.resume();
)JS";
    }
    const std::filesystem::path fakeDaemon = sandbox / "nodetool-daemon";
    {
        std::ofstream out(fakeDaemon);
        out << "#!/bin/sh\nexit 0\n";
    }
    require(::chmod(fakeDaemon.c_str(), 0700) == 0, "chmod fake daemon");

    // Seed a cached tool list with a stale find_model so merge replacement is verified too.
    require(static_cast<bool>(mcp::writeToolsCache(
                place.dir, place.app,
                Json{{"tools", Json::array({Json{{"name", "execute_code"}, {"description", "cached code"}},
                                            Json{{"name", "find_model"}, {"description", "stale find_model"}}})},
                     {"resources", Json::array()},
                     {"contents", Json::object()}})),
            "write tools cache");

    pid_t lastPid = -1;
    {
        mcp::SidecarConfig config;
        config.dataDir = dataDir;
        config.sidecarScript = script;
        config.nodeBinary = node;
        config.daemonBinary = fakeDaemon;
        mcp::SidecarTools local(mcp::CachedTools(place.dir, place.app, testSurface()), std::move(config));
        Client client(loop, place, local);

        const Json listed = client.call(1, "tools/list");
        const Json& tools = listed["result"]["tools"];
        require(tools.is_array() && tools.size() == 6, "expected execute_code + 5 provider tools: " + listed.dump());
        bool sawLiveFindModel = false;
        for (const auto& tool : tools) {
            const std::string name = tool.value("name", std::string());
            require(name != "not_a_provider_tool", "non-provider tool leaked from sidecar: " + listed.dump());
            if (name == "find_model") {
                require(tool.value("description", std::string()) == "live find_model",
                        "stale cached find_model was not replaced by live schema: " + tool.dump());
                sawLiveFindModel = true;
            }
        }
        require(sawLiveFindModel, "find_model missing from tools/list");

        const Json found = client.call(
            2, "tools/call",
            {{"name", "find_model"}, {"arguments", {{"capability", "text_to_image"}, {"project", "Alpha"}, {"timeline_id", "tl1"}}}});
        require(found["result"].value("isError", false) == false, "find_model failed: " + found.dump());
        const Json echoed = Json::parse(text(found));
        require(echoed.at("name") == "find_model", "wrong tool name: " + echoed.dump());
        require(echoed.at("arguments") == Json{{"capability", "text_to_image"}}, "routing args were not stripped: " + echoed.dump());
        const pid_t firstPid = echoed.at("pid").get<pid_t>();
        require(firstPid > 0, "missing sidecar pid");

        const Json appCall = callCode(client, 3, "return 1;");
        require(appCall["result"].value("isError", false) == true && text(appCall) == kOffline,
                "app tool without open app must return offline message: " + appCall.dump());

        // Simulate a sidecar crash: the next provider call restarts it once and succeeds.
        require(::kill(firstPid, SIGKILL) == 0, "kill stub sidecar");
        const auto waitDead = std::chrono::steady_clock::now() + 5s;
        while (::kill(firstPid, 0) == 0 && std::chrono::steady_clock::now() < waitDead) {
            std::this_thread::sleep_for(20ms);
        }
        const Json recovered = client.call(4, "tools/call", {{"name", "generate_text"}, {"arguments", {{"prompt", "hi"}}}});
        require(recovered["result"].value("isError", false) == false, "generate_text after crash failed: " + recovered.dump());
        const Json recoveredBody = Json::parse(text(recovered));
        lastPid = recoveredBody.at("pid").get<pid_t>();
        require(lastPid > 0 && lastPid != firstPid, "sidecar was not restarted with a new pid");
    }

    // Destroying SidecarTools must stop the spawned sidecar child process.
    const auto waitExit = std::chrono::steady_clock::now() + 5s;
    while (lastPid > 0 && ::kill(lastPid, 0) == 0 && std::chrono::steady_clock::now() < waitExit) {
        std::this_thread::sleep_for(20ms);
    }
    require(lastPid > 0 && ::kill(lastPid, 0) != 0, "sidecar child process survived relay exit");
}

// F6/SOL-5: NODETOOL_NODE must be an absolute path (rejecting relative CWD
// decoys), and ambient PATH fallback requires NODETOOL_ALLOW_PATH_NODE=1 while
// bundled Node discovery remains intact.
void sidecarNodeDiscoveryRules() {
    const std::filesystem::path realNode = findNodeExecutable();
    if (realNode.empty()) return;

    struct ScopedEnv {
        std::string name;
        std::optional<std::string> prev;
        explicit ScopedEnv(std::string key) : name(std::move(key)) {
            if (const char* cur = std::getenv(name.c_str()); cur != nullptr) prev = cur;
        }
        ~ScopedEnv() {
            if (prev.has_value()) {
                (void)::setenv(name.c_str(), prev->c_str(), 1);
            } else {
                (void)::unsetenv(name.c_str());
            }
        }
        ScopedEnv(const ScopedEnv&) = delete;
        ScopedEnv& operator=(const ScopedEnv&) = delete;
        void set(const std::string& val) const { (void)::setenv(name.c_str(), val.c_str(), 1); }
        void clear() const { (void)::unsetenv(name.c_str()); }
    };

    struct ScopedCwd {
        std::filesystem::path prev;
        explicit ScopedCwd(const std::filesystem::path& next) : prev(std::filesystem::current_path()) {
            std::filesystem::current_path(next);
        }
        ~ScopedCwd() {
            std::error_code ec;
            std::filesystem::current_path(prev, ec);
        }
        ScopedCwd(const ScopedCwd&) = delete;
        ScopedCwd& operator=(const ScopedCwd&) = delete;
    };

    OwnerLoop loop;
    const Place place;
    const std::filesystem::path sandbox = place.dir / (place.app + "-node-rules");
    struct Cleanup {
        explicit Cleanup(std::filesystem::path d) : dir(std::move(d)) {}
        ~Cleanup() {
            std::error_code ec;
            std::filesystem::remove_all(dir, ec);
        }
        Cleanup(const Cleanup&) = delete;
        Cleanup& operator=(const Cleanup&) = delete;
        std::filesystem::path dir;
    } cleanup(sandbox);

    const std::filesystem::path dataDir = sandbox / "data";
    std::filesystem::create_directories(dataDir);
    const std::filesystem::path decoyMarker = sandbox / "decoy-ran.txt";
    const std::filesystem::path decoyNode = sandbox / "node";
    {
        std::ofstream out(decoyNode);
        out << "#!/bin/sh\necho RAN > " << decoyMarker.string() << "\nexit 0\n";
    }
    require(::chmod(decoyNode.c_str(), 0700) == 0, "chmod decoy node");

    const std::filesystem::path script = sandbox / "stub-sidecar.mjs";
    {
        std::ofstream out(script);
        out << R"JS(
import { createServer } from "node:http";
const token = process.env.NODETOOL_SIDECAR_TOKEN || "";
const port = Number(process.env.PORT || "0");
const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401);
    res.end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const result = msg.method === "tools/list"
    ? { tools: [{ name: "find_model", description: "ok", inputSchema: { type: "object" } }] }
    : { content: [{ type: "text", text: "ok" }] };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
});
server.listen(port, "127.0.0.1");
const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.stdin.once("end", stop);
process.stdin.once("close", stop);
process.stdin.resume();
)JS";
    }
    const std::filesystem::path fakeDaemon = sandbox / "nodetool-daemon";
    {
        std::ofstream out(fakeDaemon);
        out << "#!/bin/sh\nexit 0\n";
    }
    require(::chmod(fakeDaemon.c_str(), 0700) == 0, "chmod fake daemon");

    const ScopedEnv nodeEnv("NODETOOL_NODE");
    const ScopedEnv allowPathEnv("NODETOOL_ALLOW_PATH_NODE");
    const ScopedEnv backendEnv("NT_BUNDLED_BACKEND_DIR");
    const ScopedEnv pathEnv("PATH");
    const ScopedCwd cwdGuard(sandbox);

    const auto callFindModel = [&]() {
        mcp::SidecarConfig config;
        config.dataDir = dataDir;
        config.sidecarScript = script;
        config.daemonBinary = fakeDaemon;
        mcp::SidecarTools local(mcp::CachedTools(place.dir, place.app, testSurface()), std::move(config));
        Client client(loop, place, local);
        return client.call(1, "tools/call", {{"name", "find_model"}, {"arguments", Json::object()}});
    };

    // 1. Relative NODETOOL_NODE="./node" with executable CWD decoy fails closed and never runs decoy.
    backendEnv.clear();
    allowPathEnv.clear();
    nodeEnv.set("./node");
    const Json relRes = callFindModel();
    require(relRes["result"].value("isError", false) == true, "relative NODETOOL_NODE must fail: " + relRes.dump());
    require(text(relRes).find("absolute") != std::string::npos, "expected absolute-path error: " + text(relRes));
    require(!std::filesystem::exists(decoyMarker), "relative CWD decoy node must never execute");

    // 1b. OPUS-11: Missing persisted NODETOOL_NODE suggests re-running `nodetool mcp install`.
    nodeEnv.set((sandbox / "missing-node").string());
    const Json missingNodeRes = callFindModel();
    require(missingNodeRes["result"].value("isError", false) == true, "missing NODETOOL_NODE must fail: " + missingNodeRes.dump());
    require(text(missingNodeRes).find("Run `nodetool mcp install` again.") != std::string::npos,
            "expected actionable install remedy: " + text(missingNodeRes));

    // 2. Unset NODETOOL_NODE without NODETOOL_ALLOW_PATH_NODE=1 refuses ambient PATH fallback.
    nodeEnv.clear();
    allowPathEnv.clear();
    pathEnv.set(realNode.parent_path().string());
    const Json noPathRes = callFindModel();
    require(noPathRes["result"].value("isError", false) == true, "ambient PATH fallback must fail without opt-in: " + noPathRes.dump());
    require(text(noPathRes).find("NODETOOL_ALLOW_PATH_NODE=1") != std::string::npos,
            "expected opt-in hint in error: " + text(noPathRes));

    // 3. Explicit NODETOOL_ALLOW_PATH_NODE=1 permits ambient PATH fallback in dev runs.
    allowPathEnv.set("1");
    const Json allowPathRes = callFindModel();
    require(allowPathRes["result"].value("isError", false) == false && text(allowPathRes) == "ok",
            "NODETOOL_ALLOW_PATH_NODE=1 should allow PATH node: " + allowPathRes.dump());

    // 4. Bundled backend runtime/node works without NODETOOL_NODE or NODETOOL_ALLOW_PATH_NODE.
    allowPathEnv.clear();
    const std::filesystem::path bundledBackend = sandbox / "bundled-backend";
    std::filesystem::create_directories(bundledBackend / "runtime");
    std::filesystem::create_symlink(realNode, bundledBackend / "runtime" / "node");
    backendEnv.set(bundledBackend.string());
    const Json bundledRes = callFindModel();
    require(bundledRes["result"].value("isError", false) == false && text(bundledRes) == "ok",
            "bundled backend runtime/node should resolve without PATH fallback: " + bundledRes.dump());
}
#endif

// SVC-PERF-6: an oversized frame (> kMaxMessageBytes) through runRelay yields
// a JSON-RPC -32600 error before the follow-up ping reply.
void oversizedFrameReturnsInvalidRequest() {
    OwnerLoop loop;
    const Place place;
    mcp::CachedTools local(place.dir, place.app, testSurface());
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];
    int status = -1;
    std::thread relay([&] {
        status = mcp::runRelay(options);
        closeFd(fromRelay[1]);
    });
    std::vector<Json> replies;
    std::thread reader([&] {
        mcp::LineReader lr;
        std::array<char, 4096> buf{};
        while (true) {
            const std::ptrdiff_t n = readFd(fromRelay[0], buf.data(), buf.size());
            if (n <= 0) break;
            for (const auto& line : lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)))) {
                replies.push_back(Json::parse(line));
            }
        }
    });
    const std::string over =
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\",\"params\":{\"pad\":\"" +
        std::string(mcp::kMaxMessageBytes + 1024, 'B') + "\"}}\n";
    const std::string ping = "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}\n";
    require(static_cast<bool>(transport::writeAllFile(toRelay[1], over)), "write oversized frame");
    require(static_cast<bool>(transport::writeAllFile(toRelay[1], ping)), "write follow-up ping");
    closeFd(toRelay[1]);
    relay.join();
    reader.join();
    closeFd(fromRelay[0]);
    closeFd(toRelay[0]);
    require(status == 0, "relay exited cleanly after oversized frame");
    require(replies.size() == 2, "expected -32600 error plus follow-up ping reply, got " + std::to_string(replies.size()));
    require(replies[0]["id"].is_null() && replies[0]["error"]["code"] == mcp::rpc::kInvalidRequest,
            "first reply must be -32600 invalid request: " + replies[0].dump());
    require(replies[1]["id"] == 2 && replies[1]["result"] == Json::object(),
            "second reply must be follow-up ping: " + replies[1].dump());
}

// SVC-LOCK-3: clean stdin EOF drains in-flight async replies within the grace window,
// while idle stdin EOF exits immediately.
void stdinEofDrainsInFlightAsyncReplies() {
    class DelayedTools : public mcp::ToolProvider {
    public:
        DelayedTools() = default;
        ~DelayedTools() override {
            for (auto& t : workers) {
                if (t.joinable()) t.join();
            }
        }
        DelayedTools(const DelayedTools&) = delete;
        DelayedTools& operator=(const DelayedTools&) = delete;
        void listTools(ToolsDone done) override { done(Json::array()); }
        void callTool(const std::string&, Json arguments, CallDone done) override {
            workers.emplace_back([args = std::move(arguments), done = std::move(done)]() mutable {
                std::this_thread::sleep_for(80ms);
                done(mcp::jsonResult(std::move(args)));
            });
        }
        std::vector<std::thread> workers;
    };

    const Place place;
    DelayedTools local;
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];

    int status = -1;
    std::thread relay([&] {
        status = mcp::runRelay(options);
        closeFd(fromRelay[1]);
    });
    std::vector<Json> replies;
    std::thread reader([&] {
        mcp::LineReader lr;
        std::array<char, 4096> buf{};
        while (true) {
            const std::ptrdiff_t n = readFd(fromRelay[0], buf.data(), buf.size());
            if (n <= 0) break;
            for (const auto& line : lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)))) {
                replies.push_back(Json::parse(line));
            }
        }
    });

    for (int i = 1; i <= 5; ++i) {
        const std::string req =
            Json{{"jsonrpc", "2.0"}, {"id", i}, {"method", "tools/call"}, {"params", {{"name", "slow"}, {"arguments", {{"n", i}}}}}}.dump() +
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], req)), "write async call");
    }
    closeFd(toRelay[1]);
    relay.join();
    reader.join();
    closeFd(fromRelay[0]);
    closeFd(toRelay[0]);
    require(status == 0, "relay exited with status 0 after draining in-flight replies");
    require(replies.size() == 5, "expected all 5 in-flight async replies flushed, got " + std::to_string(replies.size()));
}

// ASTRA-R2-SVC-2 & ASTRA-R2-SVC-9: a large response on a stalled stdout pipe
// exits promptly with status 1 on stdin EOF (cross-platform, including Windows).
void stalledLargeResponseExitsOnStdinEof() {
    const Place place;
    LargeResourceTools local(std::size_t{512} * 1024);
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];

    std::promise<int> statusPromise;
    auto statusFuture = statusPromise.get_future();
    std::thread relay([&] {
        const int rc = mcp::runRelay(options);
        closeFd(fromRelay[1]);
        statusPromise.set_value(rc);
    });

    try {
        const std::string readReq =
            R"({"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"test://large"}})"
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write large resource request");
        // Close stdin immediately without reading stdout: relay must stall-timeout and exit with rc=1.
        closeFd(std::exchange(toRelay[1], -1));
        const auto waitStatus = statusFuture.wait_for(3s);
        require(waitStatus == std::future_status::ready, "relay hung on stalled large stdout response after stdin EOF");
        const int rc = statusFuture.get();
        relay.join();
        closeFd(std::exchange(fromRelay[0], -1));
        closeFd(std::exchange(toRelay[0], -1));
        require(rc == 1, "discarded stalled response after stdin EOF must return status 1, got " + std::to_string(rc));
    } catch (...) {
        if (toRelay[1] >= 0) closeFd(std::exchange(toRelay[1], -1));
        if (fromRelay[0] >= 0) closeFd(std::exchange(fromRelay[0], -1));
        if (relay.joinable()) relay.join();
        if (toRelay[0] >= 0) closeFd(std::exchange(toRelay[0], -1));
        throw;
    }
}

// ASTRA-R2-SVC-2: after stdin EOF, a large already-queued response continues
// draining past the 1,500 ms provider grace deadline as long as stdout makes
// forward progress (bounded by the EOF stall timeout, not an absolute wall cap),
// while an unrelated hung provider call expires cleanly at the grace deadline.
void eofDrainsSlowProgressingLargeStdoutBeyondGrace() {
    constexpr std::size_t kPayloadBytes = std::size_t{4} * 1024 * 1024;
    const Place place;
    LargeResourceTools local(kPayloadBytes);
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];

    int status = -1;
    std::thread relay([&] {
        status = mcp::runRelay(options);
        closeFd(fromRelay[1]);
    });

    const auto started = std::chrono::steady_clock::now();
    mcp::LineReader lr;
    std::vector<std::string> lines;
    std::vector<char> chunk(std::size_t{64} * 1024);
    try {
        // Queue a hung async provider call (id=1) first, then a 4 MiB synchronous
        // resource read (id=2), then close stdin. The hung call must time out at
        // kEofDrainGrace (1.5 s) while id=2's 4 MiB response drains to completion
        // over >2 s at 64 KiB / 35 ms.
        const std::string hungCall =
            R"({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"hung","arguments":{}}})"
            "\n";
        const std::string readReq =
            R"({"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"test://large"}})"
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], hungCall)), "write hung call");
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write 4 MiB resource read");
        closeFd(std::exchange(toRelay[1], -1));

        while (true) {
            std::size_t readThisTick = 0;
            bool eof = false;
            while (readThisTick < chunk.size()) {
                const std::ptrdiff_t n = readFd(fromRelay[0], chunk.data() + readThisTick, chunk.size() - readThisTick);
                if (n <= 0) {
                    eof = true;
                    break;
                }
                readThisTick += static_cast<std::size_t>(n);
            }
            if (readThisTick > 0) {
                for (auto& line : lr.feed(std::string_view(chunk.data(), readThisTick))) {
                    lines.push_back(std::move(line));
                }
            }
            if (eof) break;
            std::this_thread::sleep_for(35ms);
        }
    } catch (...) {
        if (toRelay[1] >= 0) closeFd(std::exchange(toRelay[1], -1));
        if (fromRelay[0] >= 0) closeFd(std::exchange(fromRelay[0], -1));
        if (relay.joinable()) relay.join();
        if (toRelay[0] >= 0) closeFd(std::exchange(toRelay[0], -1));
        throw;
    }
    const auto elapsedMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - started).count();
    relay.join();
    closeFd(fromRelay[0]);
    closeFd(toRelay[0]);

    require(elapsedMs >= 1600, "slow consumer must span beyond 1,500 ms grace deadline, elapsed " + std::to_string(elapsedMs) + "ms");
    require(status == 0, "slow progressing EOF drain must succeed with status 0, got " + std::to_string(status));
    require(lines.size() == 1, "expected 1 complete JSON response line, got " + std::to_string(lines.size()));
    const Json reply = Json::parse(lines[0]);
    require(reply["id"] == 2, "expected resource reply id=2");
    const std::string body = reply["result"]["contents"][0]["text"].get<std::string>();
    require(body.size() == kPayloadBytes && body.front() == 'R' && body.back() == 'R',
            "4 MiB JSON response truncated or corrupted: size=" + std::to_string(body.size()));
}

// ASTRA-R3-CORE-18: a large response on a stalled stdout pipe while stdin stays
// OPEN must still observe stdoutStallTimeout and exit cleanly with status 1
// without blocking the relay thread on synchronous PeekNamedPipe.
void stalledStdoutWithOpenStdinTimesOutWithoutBlocking() {
    const Place place;
    LargeResourceTools local(std::size_t{512} * 1024);
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];
    options.stdoutStallTimeout = 300ms;

    std::promise<int> statusPromise;
    auto statusFuture = statusPromise.get_future();
    std::thread relay([&] {
        const int rc = mcp::runRelay(options);
        closeOnce(fromRelay[1]);
        statusPromise.set_value(rc);
    });

    try {
        const std::string readReq =
            R"({"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"test://large"}})"
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write large resource request");
        // Intentionally keep toRelay[1] (stdin) OPEN and stop reading stdout.
        // Relay must still hit stdoutStallTimeout (300 ms) and exit with status 1.
        const auto waitStatus = statusFuture.wait_for(3s);
        require(waitStatus == std::future_status::ready,
                "relay blocked with open stdin and stalled stdout (ASTRA-R3-CORE-18)");
        const int rc = statusFuture.get();
        relay.join();
        closeOnce(toRelay[1]);
        closeOnce(fromRelay[0]);
        closeOnce(toRelay[0]);
        require(rc == 1, "stalled stdout with open stdin must return status 1, got " + std::to_string(rc));
    } catch (...) {
        closeOnce(toRelay[1]);
        closeOnce(fromRelay[0]);
        if (relay.joinable()) relay.join();
        closeOnce(toRelay[0]);
        throw;
    }
}

// ASTRA-R3-CORE-19: small, frequent reads (1 KiB / 35 ms) throughout the entire
// EOF drain must advance output progress continuously and never trigger a false
// EOF stall (on Windows a 16 KiB synchronous WriteFile would block > 500 ms > 250 ms).
void eofDrainsSmallFrequentReadsWithoutFalseStall() {
    constexpr std::size_t kPayloadBytes = std::size_t{96} * 1024;
    const Place place;
    LargeResourceTools local(kPayloadBytes);
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
#if defined(_WIN32)
    // Match Win32 CreatePipe default 4 KiB buffer so backpressure starts immediately.
    require(::_pipe(fromRelay, 4096, _O_BINARY) == 0, "small win pipe");
#else
    makePipe(fromRelay);
#endif
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];

    int status = -1;
    std::thread relay([&] {
        status = mcp::runRelay(options);
        closeOnce(fromRelay[1]);
    });

    mcp::LineReader lr;
    std::vector<std::string> lines;
    std::array<char, 1024> smallBuf{};
    try {
        const std::string readReq =
            R"({"jsonrpc":"2.0","id":9,"method":"resources/read","params":{"uri":"test://large"}})"
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write 96 KiB resource read");
        closeOnce(toRelay[1]);
        // Allow pipe buffer to fill and EOF to be observed before starting small reads.
        std::this_thread::sleep_for(25ms);

        while (true) {
            const std::ptrdiff_t n = readFd(fromRelay[0], smallBuf.data(), smallBuf.size());
            if (n <= 0) break;
            for (auto& line : lr.feed(std::string_view(smallBuf.data(), static_cast<std::size_t>(n)))) {
                lines.push_back(std::move(line));
            }
            std::this_thread::sleep_for(35ms);
        }
        relay.join();
        closeOnce(fromRelay[0]);
        closeOnce(toRelay[0]);
    } catch (...) {
        closeOnce(toRelay[1]);
        closeOnce(fromRelay[0]);
        if (relay.joinable()) relay.join();
        closeOnce(toRelay[0]);
        throw;
    }

    require(status == 0, "small frequent EOF reads falsely failed with status " + std::to_string(status));
    require(lines.size() == 1, "expected 1 complete JSON response line, got " + std::to_string(lines.size()));
    const Json reply = Json::parse(lines[0]);
    require(reply["id"] == 9, "expected resource reply id=9");
    const std::string body = reply["result"]["contents"][0]["text"].get<std::string>();
    require(body.size() == kPayloadBytes && body.front() == 'R' && body.back() == 'R',
            "96 KiB JSON response truncated or corrupted: size=" + std::to_string(body.size()));
}

// ASTRA-R4-CORE-13: verifies both sides of the documented minimum EOF drain rate
// boundary (Windows: 16 B / 40 ms clears 64 B initial pipe chunk in 160 ms < 250 ms
// before adapting down to 16 B; POSIX: 4 KiB / 100 ms exceeds PIPE_BUF within 250 ms)
// and that stalling longer than eofStdoutStallTimeout fails with status 1.
void eofDrainBoundaryRespectsMinimumRateAndStallTimeout() {
    // Part 1: consumer draining near the documented minimum rate succeeds cleanly.
    {
#if defined(_WIN32)
        constexpr std::size_t kPayloadBytes = std::size_t{2048};
        constexpr std::size_t kReadChunk = 16;
        constexpr auto kReadInterval = 40ms;
#else
        constexpr std::size_t kPayloadBytes = std::size_t{192} * 1024;
        constexpr std::size_t kReadChunk = 4096;
        constexpr auto kReadInterval = 80ms;
#endif
        const Place place;
        LargeResourceTools local(kPayloadBytes);
        int toRelay[2]{-1, -1};
        int fromRelay[2]{-1, -1};
        makePipe(toRelay);
#if defined(_WIN32)
        require(::_pipe(fromRelay, 4096, _O_BINARY) == 0, "small win pipe");
#else
        makePipe(fromRelay);
#endif
        mcp::RelayOptions options;
        options.dir = place.dir;
        options.app = place.app;
        options.appTitle = "Test Timeline";
        options.info = {"test-timeline", "1.0", {}};
        options.local = &local;
        options.input = toRelay[0];
        options.output = fromRelay[1];
        options.eofStdoutStallTimeout = 250ms;

        int status = -1;
        std::thread relay([&] {
            status = mcp::runRelay(options);
            closeOnce(fromRelay[1]);
        });

        mcp::LineReader lr;
        std::vector<std::string> lines;
        std::array<char, kReadChunk> buf{};
        try {
            const std::string readReq =
                R"({"jsonrpc":"2.0","id":13,"method":"resources/read","params":{"uri":"test://large"}})"
                "\n";
            require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write boundary payload request");
            closeOnce(toRelay[1]);
            std::this_thread::sleep_for(25ms);
            while (true) {
                const std::ptrdiff_t n = readFd(fromRelay[0], buf.data(), buf.size());
                if (n <= 0) break;
                for (auto& line : lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)))) {
                    lines.push_back(std::move(line));
                }
                std::this_thread::sleep_for(kReadInterval);
            }
            relay.join();
            closeOnce(fromRelay[0]);
            closeOnce(toRelay[0]);
        } catch (...) {
            closeOnce(toRelay[1]);
            closeOnce(fromRelay[0]);
            if (relay.joinable()) relay.join();
            closeOnce(toRelay[0]);
            throw;
        }
        require(status == 0, "minimum-rate EOF consumer must succeed with status 0, got " + std::to_string(status));
        require(lines.size() == 1, "expected 1 response line on boundary drain");
        const Json reply = Json::parse(lines[0]);
        require(reply["id"] == 13 &&
                    reply["result"]["contents"][0]["text"].get<std::string>().size() == kPayloadBytes,
                "boundary drain payload corrupted");
    }

    // Part 2: consumer that stops reading past eofStdoutStallTimeout must fail with status 1.
    {
        const Place place;
        LargeResourceTools local(std::size_t{256} * 1024);
        int toRelay[2]{-1, -1};
        int fromRelay[2]{-1, -1};
        makePipe(toRelay);
        makePipe(fromRelay);
        mcp::RelayOptions options;
        options.dir = place.dir;
        options.app = place.app;
        options.appTitle = "Test Timeline";
        options.info = {"test-timeline", "1.0", {}};
        options.local = &local;
        options.input = toRelay[0];
        options.output = fromRelay[1];
        options.eofStdoutStallTimeout = 150ms;

        std::promise<int> rcPromise;
        auto rcFuture = rcPromise.get_future();
        std::thread relay([&] {
            const int rc = mcp::runRelay(options);
            closeOnce(fromRelay[1]);
            rcPromise.set_value(rc);
        });
        try {
            const std::string readReq =
                R"({"jsonrpc":"2.0","id":14,"method":"resources/read","params":{"uri":"test://large"}})"
                "\n";
            require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write stall request");
            closeOnce(toRelay[1]);
            require(rcFuture.wait_for(3s) == std::future_status::ready, "stalled EOF drain must time out promptly");
            const int rc = rcFuture.get();
            relay.join();
            closeOnce(fromRelay[0]);
            closeOnce(toRelay[0]);
            require(rc == 1, "stalled EOF drain beyond timeout must fail with status 1, got " + std::to_string(rc));
        } catch (...) {
            closeOnce(toRelay[1]);
            closeOnce(fromRelay[0]);
            if (relay.joinable()) relay.join();
            closeOnce(toRelay[0]);
            throw;
        }
    }
}

// ASTRA-R4-CORE-14: extreme stall timeout options (milliseconds::max(), 0 ms, negative)
// must never overflow steady_clock::duration arithmetic or time_point addition.
void maxStallTimeoutDoesNotOverflow() {
    // Part 1: milliseconds::max() acts as effectively unlimited without signed overflow.
    {
        constexpr std::size_t kPayloadBytes = std::size_t{512} * 1024;
        const Place place;
        LargeResourceTools local(kPayloadBytes);
        int toRelay[2]{-1, -1};
        int fromRelay[2]{-1, -1};
        makePipe(toRelay);
        makePipe(fromRelay);
        mcp::RelayOptions options;
        options.dir = place.dir;
        options.app = place.app;
        options.appTitle = "Test Timeline";
        options.info = {"test-timeline", "1.0", {}};
        options.local = &local;
        options.input = toRelay[0];
        options.output = fromRelay[1];
        options.stdoutStallTimeout = std::chrono::milliseconds::max();
        options.eofStdoutStallTimeout = std::chrono::milliseconds::max();

        int status = -1;
        std::thread relay([&] {
            status = mcp::runRelay(options);
            closeOnce(fromRelay[1]);
        });

        mcp::LineReader lr;
        std::vector<std::string> lines;
        std::array<char, 16384> buf{};
        try {
            const std::string readReq =
                R"({"jsonrpc":"2.0","id":41,"method":"resources/read","params":{"uri":"test://large"}})"
                "\n";
            require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write max-timeout request");
            // Hold stdout backpressured both while stdin is open and after EOF so both
            // checkStall() and remainingStallMs() execute with milliseconds::max().
            std::this_thread::sleep_for(60ms);
            closeOnce(toRelay[1]);
            std::this_thread::sleep_for(60ms);
            while (true) {
                const std::ptrdiff_t n = readFd(fromRelay[0], buf.data(), buf.size());
                if (n <= 0) break;
                for (auto& line : lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)))) {
                    lines.push_back(std::move(line));
                }
            }
            relay.join();
            closeOnce(fromRelay[0]);
            closeOnce(toRelay[0]);
        } catch (...) {
            closeOnce(toRelay[1]);
            closeOnce(fromRelay[0]);
            if (relay.joinable()) relay.join();
            closeOnce(toRelay[0]);
            throw;
        }
        require(status == 0, "milliseconds::max() stall timeout must succeed cleanly, got " + std::to_string(status));
        require(lines.size() == 1, "expected 1 response line for max timeout");
        const Json reply = Json::parse(lines[0]);
        require(reply["id"] == 41 &&
                    reply["result"]["contents"][0]["text"].get<std::string>().size() == kPayloadBytes,
                "max-timeout response truncated or corrupted");
    }

    // Part 2: non-positive timeout clamps to 1 ms and fails promptly on stalled stdout.
    {
        const Place place;
        LargeResourceTools local(std::size_t{512} * 1024);
        int toRelay[2]{-1, -1};
        int fromRelay[2]{-1, -1};
        makePipe(toRelay);
        makePipe(fromRelay);
        mcp::RelayOptions options;
        options.dir = place.dir;
        options.app = place.app;
        options.appTitle = "Test Timeline";
        options.info = {"test-timeline", "1.0", {}};
        options.local = &local;
        options.input = toRelay[0];
        options.output = fromRelay[1];
        options.stdoutStallTimeout = std::chrono::milliseconds(-50);
        options.eofStdoutStallTimeout = std::chrono::milliseconds(0);

        std::promise<int> rcPromise;
        auto rcFuture = rcPromise.get_future();
        std::thread relay([&] {
            const int rc = mcp::runRelay(options);
            closeOnce(fromRelay[1]);
            rcPromise.set_value(rc);
        });
        try {
            const std::string readReq =
                R"({"jsonrpc":"2.0","id":42,"method":"resources/read","params":{"uri":"test://large"}})"
                "\n";
            require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write clamped-timeout request");
            require(rcFuture.wait_for(3s) == std::future_status::ready, "clamped non-positive timeout must fail promptly");
            const int rc = rcFuture.get();
            relay.join();
            closeOnce(toRelay[1]);
            closeOnce(fromRelay[0]);
            closeOnce(toRelay[0]);
            require(rc == 1, "clamped 1 ms stall timeout must fail with status 1, got " + std::to_string(rc));
        } catch (...) {
            closeOnce(toRelay[1]);
            closeOnce(fromRelay[0]);
            if (relay.joinable()) relay.join();
            closeOnce(toRelay[0]);
            throw;
        }
    }
}

#if !defined(_WIN32)
// ASTRA-R2-SVC-2: shutdown via stopFd while unsent stdout response bytes are
// still queued must return failure (status 1) instead of silently succeeding.
void shutdownDiscardingUnsentStdoutReturnsFailure() {
    const Place place;
    LargeResourceTools local(std::size_t{4} * 1024 * 1024);
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    int stopPipe[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    makePipe(stopPipe);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];
    options.stopFd = stopPipe[0];

    std::promise<int> statusPromise;
    auto statusFuture = statusPromise.get_future();
    std::thread relay([&] {
        const int rc = mcp::runRelay(options);
        closeFd(fromRelay[1]);
        statusPromise.set_value(rc);
    });

    try {
        const std::string readReq =
            R"({"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"test://large"}})"
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], readReq)), "write 4 MiB resource request");
        // Wait until the relay has partially written into fromRelay (leaving ~3.9 MiB queued unsent).
        pollfd pfd{fromRelay[0], POLLIN, 0};
        require(::poll(&pfd, 1, 3000) > 0, "relay wrote initial bytes of 4 MiB response");

        const char sig = 1;
        require(::write(stopPipe[1], &sig, 1) == 1, "signal stopFd");
        const auto waitStatus = statusFuture.wait_for(3s);
        require(waitStatus == std::future_status::ready, "runRelay did not exit after stopFd with stalled stdout");
        const int rc = statusFuture.get();
        relay.join();
        closeFd(toRelay[1]);
        closeFd(toRelay[0]);
        closeFd(fromRelay[0]);
        closeFd(stopPipe[0]);
        closeFd(stopPipe[1]);
        require(rc == 1, "discarding unsent response bytes on stopFd shutdown must return 1, got " + std::to_string(rc));
    } catch (...) {
        const char sig = 1;
        (void)::write(stopPipe[1], &sig, 1);
        closeFd(toRelay[1]);
        closeFd(fromRelay[0]);
        if (relay.joinable()) relay.join();
        closeFd(toRelay[0]);
        closeFd(stopPipe[0]);
        closeFd(stopPipe[1]);
        throw;
    }
}

// ASTRA-R2-SVC-7 / ASTRA-R3-CORE-24 / ASTRA-R4-CORE-19: sustained valid JSON-RPC
// stdin notification traffic must not starve a ready app socket response. Uses a
// test-only relay Inbox observation/admission gate to establish genuine multi-MiB
// Inbox saturation (not merely kernel pipe EAGAIN) with valid JSON notifications
// before releasing the app reply, asserts zero parse-error replies, uses a
// cancellable nonblocking flooder, and retires every fd once.
void stdinFloodDoesNotStarveReadyAppResponse() {
    OwnerLoop loop;
    const Place place;
    App alpha(loop, place, "a", {{"project_id", "pa"}, {"project_name", "Alpha"}, {"focused", true}, {"focused_at_ms", 10}});
    mcp::CachedTools local(place.dir, place.app, testSurface());

    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    int floodCancel[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    makePipe(floodCancel);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];

    // Thread-safe: `m` guards `holdPop`, `peakBytes`, and `peakLines` across
    // the stdin reader thread, relay thread, and test thread (Rule 1).
    struct InboxGate {
        std::mutex m;
        std::condition_variable cv;
        bool holdPop = false;
        std::size_t peakBytes = 0;
        std::size_t peakLines = 0;
    };
    // Shared between the test thread and RelayTestHooks callbacks (Rule 1).
    auto inboxGate = std::make_shared<InboxGate>();

    mcp::RelayTestHooks hooks;
    hooks.onInboxUpdated = [inboxGate](std::size_t queuedBytes, std::size_t queuedLines) {
        {
            const std::lock_guard lock(inboxGate->m);
            if (queuedBytes > inboxGate->peakBytes) inboxGate->peakBytes = queuedBytes;
            if (queuedLines > inboxGate->peakLines) inboxGate->peakLines = queuedLines;
        }
        inboxGate->cv.notify_all();
    };
    hooks.beforePopInbox = [inboxGate]() {
        std::unique_lock lock(inboxGate->m);
        (void)inboxGate->cv.wait_for(lock, 5s, [&] { return !inboxGate->holdPop; });
    };

    int status = -1;
    std::thread relay([&] {
        status = mcp::runRelayForTest(options, &hooks);
        closeOnce(fromRelay[1]);
    });

    std::mutex answersMutex;
    std::vector<Json> answers;
    std::thread reader([&] {
        mcp::LineReader lr;
        std::array<char, 4096> buf{};
        while (true) {
            const std::ptrdiff_t n = readFd(fromRelay[0], buf.data(), buf.size());
            if (n <= 0) break;
            for (const auto& line : lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)))) {
                {
                    const std::lock_guard lock(answersMutex);
                    answers.push_back(Json::parse(line));
                }
                loop.post([] {});
            }
        }
    });

    std::atomic<bool> stopFlood{false};
    std::atomic<bool> flooderExited{false};
    std::thread flooder;

    auto releaseGateAndStopFlooder = [&] {
        {
            const std::lock_guard lock(inboxGate->m);
            inboxGate->holdPop = false;
        }
        inboxGate->cv.notify_all();
        stopFlood.store(true, std::memory_order_release);
        if (floodCancel[1] >= 0) {
            const char wake = 1;
            (void)::write(floodCancel[1], &wake, 1);
        }
        if (flooder.joinable()) flooder.join();
    };

    try {
        const std::string callReq =
            Json{{"jsonrpc", "2.0"}, {"id", 7}, {"method", "tools/call"}, {"params", {{"name", "execute_code"}, {"arguments", {{"code", "await timeline.slow(); return 'fair';"}}}}}}.dump() +
            "\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], callReq)), "write slow app call");
        require(loop.runUntil([&] { return !alpha.held.empty(); }, 5s), "slow command reached app");

        // Switch toRelay[1] to O_NONBLOCK so the flooder can never deadlock on a stalled pipe.
        const int origFlags = ::fcntl(toRelay[1], F_GETFL, 0);
        require(origFlags >= 0 &&
                    ::fcntl(toRelay[1], F_SETFL,
                            static_cast<int>(static_cast<unsigned>(origFlags) | static_cast<unsigned>(O_NONBLOCK))) == 0,
                "set toRelay[1] nonblocking");

        // ASTRA-R4-CORE-19: serialize a genuinely valid JSON-RPC 2.0 notification so every
        // flooded line parses cleanly with zero parse-error replies.
        const std::string notif =
            Json{{"jsonrpc", "2.0"},
                 {"method", "notifications/progress"},
                 {"params",
                  {{"p", Json::array({1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16})},
                   {"pad", std::string(384, 'p')}}}}
                .dump() +
            "\n";
        std::string notifBatch;
        notifBatch.reserve(notif.size() * 128);
        for (int i = 0; i < 128; ++i) notifBatch += notif;

        // Hold relay popping while readLoop fills the relay's independent 8 MiB Inbox.
        {
            const std::lock_guard lock(inboxGate->m);
            inboxGate->holdPop = true;
        }

        const int floodWriteFd = toRelay[1];
        const int cancelReadFd = floodCancel[0];
        flooder = std::thread([&, floodWriteFd, cancelReadFd, notifBatch] {
            std::size_t offset = 0;
            while (!stopFlood.load(std::memory_order_acquire)) {
                const ssize_t n = ::write(floodWriteFd, notifBatch.data() + offset, notifBatch.size() - offset);
                if (n > 0) {
                    offset += static_cast<std::size_t>(n);
                    if (offset >= notifBatch.size()) offset = 0;
                    continue;
                }
                if (n < 0 && errno == EINTR) continue;
                if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                    std::array<pollfd, 2> pfds{{
                        {cancelReadFd, POLLIN, 0},
                        {floodWriteFd, POLLOUT, 0},
                    }};
                    const int ready = ::poll(pfds.data(), pfds.size(), 50);
                    const int errMask = transport::pollWith(
                        transport::pollWith(transport::kPollErr, transport::kPollHup), transport::kPollInvalid);
                    if (ready > 0 && (pfds[0].revents != 0 || transport::pollHas(pfds[1].revents, errMask))) {
                        break;
                    }
                    continue;
                }
                break;
            }
            flooderExited.store(true, std::memory_order_release);
        });

        // Wait until the relay's independent Inbox holds >= 2 MiB and >= 2,000 valid queued
        // notifications (multiple 256-line / 256 KiB pop batches) BEFORE releasing the app reply.
        constexpr std::size_t kTargetInboxBytes = std::size_t{2} * 1024 * 1024;
        constexpr std::size_t kTargetInboxLines = 2000;
        std::size_t observedBytes = 0;
        std::size_t observedLines = 0;
        {
            std::unique_lock lock(inboxGate->m);
            const bool saturated = inboxGate->cv.wait_for(lock, 5s, [&] {
                return inboxGate->peakBytes >= kTargetInboxBytes && inboxGate->peakLines >= kTargetInboxLines;
            });
            observedBytes = inboxGate->peakBytes;
            observedLines = inboxGate->peakLines;
            require(saturated, "ASTRA-R4-CORE-19: relay Inbox did not reach multi-MiB backlog (bytes=" +
                                   std::to_string(observedBytes) + ", lines=" + std::to_string(observedLines) + ")");
        }

        // Release the app reply first so it is ready on the app socket, then release Inbox popping
        // while the flooder continues feeding notifications.
        auto replyCb = std::move(alpha.held.front());
        alpha.held.clear();
        replyCb(Json{{"ok", true}});
        {
            const std::lock_guard lock(inboxGate->m);
            inboxGate->holdPop = false;
        }
        inboxGate->cv.notify_all();

        std::optional<Json> appAnswer;
        const bool arrivedDuringFlood = loop.runUntil(
            [&] {
                const std::lock_guard lock(answersMutex);
                for (const auto& item : answers) {
                    if (item.contains("id") && item["id"] == 7) {
                        appAnswer = item;
                        return true;
                    }
                }
                return false;
            },
            3s);
        const bool floodStillActiveAtDelivery = !flooderExited.load(std::memory_order_acquire);

        releaseGateAndStopFlooder();
        closeOnce(toRelay[1]);
        relay.join();
        reader.join();
        closeOnce(fromRelay[0]);
        closeOnce(toRelay[0]);
        closeOnce(floodCancel[0]);
        closeOnce(floodCancel[1]);

        std::size_t totalAnswers = 0;
        {
            const std::lock_guard lock(answersMutex);
            totalAnswers = answers.size();
        }
        require(arrivedDuringFlood, "ready app response was starved during sustained saturated Inbox backlog");
        require(floodStillActiveAtDelivery, "flooder exited unexpectedly before app response arrived");
        require(totalAnswers == 1,
                "ASTRA-R4-CORE-19: valid flooded notifications must produce 0 parse-error responses, got " +
                    std::to_string(totalAnswers) + " total answers");
        require(appAnswer.has_value() && (*appAnswer)["result"].value("isError", true) == false && text(*appAnswer) == "\"fair\"",
                "unexpected app answer during flood: " + (appAnswer.has_value() ? appAnswer->dump() : std::string("<none>")));
        require(status == 0, "relay must exit cleanly after flood test, got " + std::to_string(status));
    } catch (...) {
        releaseGateAndStopFlooder();
        closeOnce(toRelay[1]);
        if (relay.joinable()) relay.join();
        if (reader.joinable()) reader.join();
        closeOnce(fromRelay[0]);
        closeOnce(toRelay[0]);
        closeOnce(floodCancel[0]);
        closeOnce(floodCancel[1]);
        throw;
    }
}

// ASTRA-R2-SVC-10: an oversized (> kMaxMessageBytes) reply from an app must
// close the app link and settle all pending requests with an explicit error,
// allowing subsequent requests to reconnect cleanly.
void oversizedAppReplySettlesPendingRequestWithError() {
    const Place place;
    const std::string inst = place.app + "-oversized-reply";
    const mcp::Endpoint ep = mcp::endpointIn(place.dir, inst);
    (void)::unlink(ep.socket.c_str());

    transport::Fd listener(::socket(AF_UNIX, SOCK_STREAM, 0));
    require(listener.valid(), "create raw listener");
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    require(ep.socket.native().size() < sizeof(addr.sun_path), "socket path fits");
    std::memcpy(addr.sun_path, ep.socket.native().data(), ep.socket.native().size());
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): POSIX sockaddr bind
    require(::bind(listener.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0, "bind raw listener");
    require(::listen(listener.get(), 4) == 0, "listen raw listener");

    mcp::AppPresence presence(place.dir, inst, ep);
    require(static_cast<bool>(presence.update({{"project_name", "OversizedApp"}, {"focused", true}})), "write presence");

    // Test thread only; cleans up Unix socket file on scope exit.
    struct CleanupSock {
        explicit CleanupSock(std::filesystem::path path) : p(std::move(path)) {}
        ~CleanupSock() {
            try {
                std::error_code ec;
                std::filesystem::remove(p, ec);
            } catch (...) {  // NOLINT(bugprone-empty-catch): test cleanup must not throw
            }
        }
        CleanupSock(const CleanupSock&) = delete;
        CleanupSock& operator=(const CleanupSock&) = delete;
        std::filesystem::path p;
    } cleanupSock(ep.socket);

    std::atomic<bool> stopApp{false};
    std::atomic<int> acceptedCount{0};
    std::thread fakeApp([&] {
        auto writeAllFd = [](int fd, std::string_view data) {
            std::size_t off = 0;
            while (off < data.size()) {
                const ssize_t n = ::write(fd, data.data() + off, data.size() - off);
                if (n < 0 && errno == EINTR) continue;
                if (n <= 0) return false;
                off += static_cast<std::size_t>(n);
            }
            return true;
        };
        while (!stopApp.load(std::memory_order_acquire)) {
            pollfd pfd{listener.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 50) <= 0) continue;
            transport::Fd conn(::accept(listener.get(), nullptr, nullptr));
            if (!conn.valid()) continue;
            const int connNum = acceptedCount.fetch_add(1, std::memory_order_acq_rel) + 1;
            mcp::LineReader lr;
            std::array<char, 8192> buf{};
            while (!stopApp.load(std::memory_order_acquire)) {
                pollfd cpfd{conn.get(), POLLIN, 0};
                const int ready = ::poll(&cpfd, 1, 50);
                if (ready == 0) continue;
                if (ready < 0) break;
                const ssize_t n = ::read(conn.get(), buf.data(), buf.size());
                if (n <= 0) break;
                for (const auto& line : lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)))) {
                    const Json msg = Json::parse(line, nullptr, false);
                    if (!msg.is_object() || !msg.contains("id")) continue;
                    const std::string method = msg.value("method", std::string());
                    if (method == "initialize") {
                        const std::string resp =
                            Json{{"jsonrpc", "2.0"},
                                 {"id", msg["id"]},
                                 {"result", {{"protocolVersion", "2025-06-18"}, {"capabilities", Json::object()}, {"serverInfo", {{"name", "fake"}, {"version", "1"}}}}}}
                                .dump() +
                            "\n";
                        if (!writeAllFd(conn.get(), resp)) break;
                    } else if (method == "tools/call") {
                        if (connNum == 1) {
                            // Deliberately exceed kMaxMessageBytes (32 MiB) on connection 1.
                            const std::string prefix =
                                "{\"jsonrpc\":\"2.0\",\"id\":" + msg["id"].dump() +
                                ",\"result\":{\"content\":[{\"type\":\"text\",\"text\":\"";
                            const std::string suffix = "\"}],\"isError\":false}}\n";
                            const std::string pad(mcp::kMaxMessageBytes + 1024, 'Z');
                            if (!writeAllFd(conn.get(), prefix) || !writeAllFd(conn.get(), pad) || !writeAllFd(conn.get(), suffix)) {
                                break;
                            }
                        } else {
                            const std::string resp =
                                Json{{"jsonrpc", "2.0"},
                                     {"id", msg["id"]},
                                     {"result", mcp::jsonResult(Json{{"recovered", true}})}}
                                    .dump() +
                                "\n";
                            if (!writeAllFd(conn.get(), resp)) break;
                        }
                    }
                }
            }
        }
    });

    try {
        OwnerLoop loop;
        mcp::CachedTools local(place.dir, place.app, testSurface());
        Client client(loop, place, local);
        const Json oversized = client.call(1, "tools/call", {{"name", "execute_code"}, {"arguments", {{"code", "return 1;"}}}});
        require(oversized.contains("error") && oversized["error"]["code"] == mcp::rpc::kInternalError &&
                    oversized["error"]["message"].get<std::string>().find("maximum allowed size") != std::string::npos,
                "oversized app reply must settle pending request with explicit error: " + oversized.dump());

        const Json recovered = client.call(2, "tools/call", {{"name", "execute_code"}, {"arguments", {{"code", "return 2;"}}}});
        require(recovered.contains("result") && recovered["result"].value("isError", true) == false &&
                    text(recovered).find("recovered") != std::string::npos,
                "relay must reconnect cleanly after dropping oversized app link: " + recovered.dump());
        require(acceptedCount.load(std::memory_order_acquire) >= 2, "expected fresh reconnect after oversized link drop");
    } catch (...) {
        stopApp.store(true, std::memory_order_release);
        fakeApp.join();
        throw;
    }
    stopApp.store(true, std::memory_order_release);
    fakeApp.join();
}

// SVC-LOCK-1: stalled stdout applies backpressure to stdin via bounded Inbox
// and exits cleanly on stdin EOF instead of hanging forever.
void stalledStdoutBackpressuresAndExitsOnStdinEof() {
    const Place place;
    mcp::CachedTools local(place.dir, place.app, testSurface());
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];

    std::promise<int> statusPromise;
    auto statusFuture = statusPromise.get_future();
    std::thread relay([&] {
        const int rc = mcp::runRelay(options);
        closeFd(fromRelay[1]);
        statusPromise.set_value(rc);
    });

    const int flags = ::fcntl(toRelay[1], F_GETFL, 0);
    require(flags >= 0 && ::fcntl(toRelay[1], F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK))) == 0,
            "set stdin pipe non-blocking");

    const std::string bigPing =
        Json{{"jsonrpc", "2.0"}, {"id", 1}, {"method", "ping"}, {"params", {{"pad", std::string(8000, 'x')}}}}.dump() + "\n";
    bool writeBlocked = false;
    for (int i = 0; i < 6000; ++i) {
        pollfd pfd{toRelay[1], POLLOUT, 0};
        const int ready = ::poll(&pfd, 1, 500);
        if (ready == 0) {
            writeBlocked = true;
            break;
        }
        require(ready > 0, "poll on stdin pipe failed");
        const ssize_t n = ::write(toRelay[1], bigPing.data(), bigPing.size());
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            writeBlocked = true;
            break;
        }
        require(n > 0, "write to stdin pipe unexpectedly failed");
    }
    require(writeBlocked, "stalled stdout must propagate backpressure to stdin");

    // Close stdin while stdout is still full and never read: relay must exit cleanly without hanging.
    closeFd(toRelay[1]);
    const auto waitStatus = statusFuture.wait_for(3s);
    if (waitStatus != std::future_status::ready) {
        closeFd(fromRelay[0]);
        relay.join();
        closeFd(toRelay[0]);
        throw std::runtime_error("relay hung after stdin EOF while stdout was stalled");
    }
    const int rc = statusFuture.get();
    relay.join();
    closeFd(fromRelay[0]);
    closeFd(toRelay[0]);
    require(rc == 1, "stalled stdout must exit with error status 1, got " + std::to_string(rc));
}

// SVC-LOCK-3 & ASTRA-R2-SVC-8: signaling stopFd exits runRelay cleanly even
// while stdin remains open, and ALWAYS interrupts and joins the stdin reader
// thread before returning so a subsequent consumer on the same pipe never loses
// bytes to a detached reader.
void stopFdExitsRelayCleanly() {
    const Place place;
    mcp::CachedTools local(place.dir, place.app, testSurface());
    int toRelay[2]{-1, -1};
    int fromRelay[2]{-1, -1};
    int stopPipe[2]{-1, -1};
    makePipe(toRelay);
    makePipe(fromRelay);
    makePipe(stopPipe);
    mcp::RelayOptions options;
    options.dir = place.dir;
    options.app = place.app;
    options.appTitle = "Test Timeline";
    options.info = {"test-timeline", "1.0", {}};
    options.local = &local;
    options.input = toRelay[0];
    options.output = fromRelay[1];
    options.stopFd = stopPipe[0];

    std::promise<int> statusPromise;
    auto statusFuture = statusPromise.get_future();
    std::thread relay([&] {
        const int rc = mcp::runRelay(options);
        closeFd(fromRelay[1]);
        statusPromise.set_value(rc);
    });

    try {
        const std::string ping = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], ping)), "write ping");
        std::array<char, 256> buf{};
        const std::ptrdiff_t gotBytes = readFd(fromRelay[0], buf.data(), buf.size());
        require(gotBytes > 0, "ping reply received");

        // Trigger stopFd while stdin pipe writer stays open.
        const char sig = 1;
        require(::write(stopPipe[1], &sig, 1) == 1, "signal stopFd");
        const auto waitStatus = statusFuture.wait_for(2s);
        require(waitStatus == std::future_status::ready, "runRelay did not exit after stopFd fired");
        const int rc = statusFuture.get();
        relay.join();

        // Reuse the still-open stdin pipe immediately after runRelay returned:
        // if the reader thread had been detached, it would consume and discard this.
        const std::string sentinel = "after-stop-next-consumer\n";
        require(static_cast<bool>(transport::writeAllFile(toRelay[1], sentinel)), "write sentinel after stopFd");
        std::this_thread::sleep_for(40ms);
        pollfd pfd{toRelay[0], POLLIN, 0};
        require(::poll(&pfd, 1, 200) > 0, "sentinel bytes must remain unread on the borrowed stdin pipe");
        std::array<char, 64> afterBuf{};
        const std::ptrdiff_t afterRead = readFd(toRelay[0], afterBuf.data(), afterBuf.size());
        closeFd(std::exchange(toRelay[1], -1));
        closeFd(std::exchange(toRelay[0], -1));
        closeFd(std::exchange(fromRelay[0], -1));
        closeFd(std::exchange(stopPipe[0], -1));
        closeFd(std::exchange(stopPipe[1], -1));
        require(rc == 0, "stopFd exit must return status 0");
        require(afterRead == static_cast<std::ptrdiff_t>(sentinel.size()) &&
                    std::string_view(afterBuf.data(), static_cast<std::size_t>(afterRead)) == sentinel,
                "borrowed stdin pipe lost bytes to a still-running reader thread after runRelay returned");
    } catch (...) {
        const char sig = 1;
        if (stopPipe[1] >= 0) (void)::write(stopPipe[1], &sig, 1);
        if (toRelay[1] >= 0) closeFd(std::exchange(toRelay[1], -1));
        if (fromRelay[0] >= 0) closeFd(std::exchange(fromRelay[0], -1));
        if (relay.joinable()) relay.join();
        if (toRelay[0] >= 0) closeFd(std::exchange(toRelay[0], -1));
        if (stopPipe[0] >= 0) closeFd(std::exchange(stopPipe[0], -1));
        if (stopPipe[1] >= 0) closeFd(std::exchange(stopPipe[1], -1));
        throw;
    }
}

// SVC-LOCK-4: LocalServer compacts its outbound prefix during sustained partial writes
// and caps queued bytes; AppLinks caps Link::out at kMaxQueuedBytes and drops stalled apps.
void appLinkQueueCapAndLocalServerCompaction() {
    const Place place;

    // Part A: LocalServer sustained partial writes (multiple 64 KiB compaction cycles).
    {
        const mcp::Endpoint ep = mcp::endpointIn(place.dir, place.app + "-compact");
        std::atomic<std::uint64_t> connId{0};
        std::atomic<bool> closed{false};
        mcp::LocalServer::Callbacks cbs;
        cbs.opened = [&](std::uint64_t id) { connId.store(id, std::memory_order_release); };
        cbs.closed = [&](std::uint64_t) { closed.store(true, std::memory_order_release); };
        auto serverRes = mcp::LocalServer::start(ep, std::move(cbs));
        require(static_cast<bool>(serverRes), "LocalServer started");
        auto server = std::move(serverRes).value();

        auto conn = mcp::startConnectEndpoint(ep);
        require(static_cast<bool>(conn), "startConnectEndpoint succeeded");
        transport::Fd clientFd = std::move(conn.value().fd);
        if (conn.value().connecting) {
            pollfd pfd{clientFd.get(), POLLOUT, 0};
            require(::poll(&pfd, 1, 2000) > 0, "connect poll");
            require(static_cast<bool>(mcp::finishConnectEndpoint(clientFd.get())), "finishConnectEndpoint");
        }
        const auto waitOpen = std::chrono::steady_clock::now() + 2s;
        while (connId.load(std::memory_order_acquire) == 0 && std::chrono::steady_clock::now() < waitOpen) {
            std::this_thread::sleep_for(5ms);
        }
        const std::uint64_t id = connId.load(std::memory_order_acquire);
        require(id != 0, "LocalServer accepted connection");

        // Send 32 messages of 12 KiB (~384 KiB > 5x 64 KiB compaction threshold) while reading in 4 KiB chunks.
        constexpr int kMessages = 32;
        for (int i = 0; i < kMessages; ++i) {
            const std::string tag = "M" + std::to_string(i) + ":";
            server->send(id, tag + std::string(std::size_t{12} * 1024, static_cast<char>('a' + (i % 26))));
        }
        mcp::LineReader reader;
        std::vector<std::string> received;
        std::array<std::byte, 4096> chunk{};
        const auto readDeadline = std::chrono::steady_clock::now() + 5s;
        while (received.size() < kMessages && std::chrono::steady_clock::now() < readDeadline) {
            pollfd pfd{clientFd.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 200) <= 0) continue;
            const std::ptrdiff_t n = transport::recvSome(clientFd.get(), chunk);
            if (n <= 0) continue;
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): bytes as text
            const std::string_view sv(reinterpret_cast<const char*>(chunk.data()), static_cast<std::size_t>(n));
            for (auto& line : reader.feed(sv)) received.push_back(std::move(line));
        }
        require(received.size() == kMessages, "all compacted LocalServer messages arrived intact");
        for (int i = 0; i < kMessages; ++i) {
            const std::string expectedPrefix = "M" + std::to_string(i) + ":";
            require(received[static_cast<std::size_t>(i)].starts_with(expectedPrefix),
                    "message order/content preserved across compaction at index " + std::to_string(i));
        }
    }

    // Part B: AppLinks enforces LocalServer::kMaxQueuedBytes on Link::out when an app stops reading.
    {
        const std::string inst = place.app + "-stalled";
        const mcp::Endpoint ep = mcp::endpointIn(place.dir, inst);
        (void)::unlink(ep.socket.c_str());
        transport::Fd listener(::socket(AF_UNIX, SOCK_STREAM, 0));
        require(listener.valid(), "create raw listener socket");
        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        require(ep.socket.native().size() < sizeof(addr.sun_path), "socket path fits");
        std::memcpy(addr.sun_path, ep.socket.native().data(), ep.socket.native().size());
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): POSIX sockaddr bind
        require(::bind(listener.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0, "bind raw listener");
        require(::listen(listener.get(), 4) == 0, "listen raw listener");

        mcp::AppPresence presence(place.dir, inst, ep);
        require(static_cast<bool>(presence.update({{"project_name", "Stalled"}, {"focused", true}})), "write presence");

        struct CleanupSock {
            explicit CleanupSock(std::filesystem::path path) : p(std::move(path)) {}
            ~CleanupSock() {
                try {
                    std::error_code ec;
                    std::filesystem::remove(p, ec);
                } catch (...) {  // NOLINT(bugprone-empty-catch): test cleanup must not throw
                }
            }
            CleanupSock(const CleanupSock&) = delete;
            CleanupSock& operator=(const CleanupSock&) = delete;
            std::filesystem::path p;
        };
        const CleanupSock cleanupSock(ep.socket);

        transport::Fd accepted;
        std::thread acceptor([&] {
            pollfd pfd{listener.get(), POLLIN, 0};
            if (::poll(&pfd, 1, 5000) > 0) {
                accepted = transport::Fd(::accept(listener.get(), nullptr, nullptr));
            }
            // Deliberately never read from `accepted` so kernel + Link::out buffers fill up.
        });

        OwnerLoop loop;
        mcp::CachedTools local(place.dir, place.app, testSurface());
        {
            Client client(loop, place, local);
            // Send 5 calls of 15 MiB (~75 MiB > 64 MiB kMaxQueuedBytes, staying under kMaxPending = 64).
            const std::string bigArg(std::size_t{15} * 1024 * 1024, 'Q');
            for (int i = 1; i <= 5; ++i) {
                client.send(i, "tools/call", {{"name", "execute_code"}, {"arguments", {{"code", bigArg}}}});
            }
            const Json settled = client.await(1);
            require(settled["result"]["isError"] == true && text(settled).find("closed") != std::string::npos,
                    "stalled app link past kMaxQueuedBytes must be dropped and settle waiters: " + settled.dump());
        }
        acceptor.join();
    }
}
#endif

#if defined(NODETOOL_MCP_HAS_SIDECAR) && !defined(_WIN32)
// SVC-LOCK-2 & SVC-LOCK-3: dropEndpoint() releases Shared::mutex before stopping
// an unresponsive sidecar so concurrent requests do not stall 4s, and SIGTERM on
// nodetool-mcp-relay runs ~SidecarTools leaving 0 orphaned unresponsive sidecars.
void sidecarDropEndpointLockFreeAndSigtermNoOrphans() {
    const std::filesystem::path node = findNodeExecutable();
    if (node.empty()) throw SkipCase("node executable not found on PATH or NODETOOL_NODE");

    OwnerLoop loop;
    const Place place;
    const std::filesystem::path sandbox = place.dir / (place.app + "-svc-lock");
    // Test thread only; removes temp sandbox directory on scope exit.
    struct Cleanup {
        explicit Cleanup(std::filesystem::path d) : dir(std::move(d)) {}
        ~Cleanup() {
            std::error_code ec;
            std::filesystem::remove_all(dir, ec);
        }
        Cleanup(const Cleanup&) = delete;
        Cleanup& operator=(const Cleanup&) = delete;
        std::filesystem::path dir;
    } cleanup(sandbox);
    const std::filesystem::path dataDir = sandbox / "data";
    std::filesystem::create_directories(dataDir);
    const std::filesystem::path pidsFile = dataDir / "spawned.pids";
    const std::filesystem::path script = sandbox / "stub-hang-sidecar.mjs";
    {
        std::ofstream out(script);
        out << R"JS(
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const token = process.env.NODETOOL_SIDECAR_TOKEN || "";
const port = Number(process.env.PORT || "0");
const idx = process.argv.indexOf("--data-dir");
const dataDir = idx >= 0 ? process.argv[idx + 1] : "";
const dropOnSecond = process.env.TEST_DROP_ON_SECOND === "1";

// Deliberately ignore SIGTERM and stdin EOF so only relay's SIGKILL cleanup stops us.
process.on("SIGTERM", () => {});
process.stdin.resume();

appendFileSync(join(dataDir, "spawned.pids"), String(process.pid) + "\n");

let count = 0;
const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401);
    res.end();
    return;
  }
  if (req.method === "POST" && req.url === "/mcp") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    count++;
    if (dropOnSecond && count === 2) {
      req.socket.destroy();
      return;
    }
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, count }) }], isError: false },
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1");
)JS";
    }
    const std::filesystem::path fakeDaemon = sandbox / "nodetool-daemon";
    {
        std::ofstream out(fakeDaemon);
        out << "#!/bin/sh\nexit 0\n";
    }
    require(::chmod(fakeDaemon.c_str(), 0700) == 0, "chmod fake daemon");

    auto readPids = [&]() {
        std::vector<pid_t> pids;
        std::ifstream in(pidsFile);
        pid_t p = 0;
        while (in >> p) {
            if (p > 0) pids.push_back(p);
        }
        return pids;
    };
    auto reapOrKillLeftovers = [&]() {
        for (const pid_t p : readPids()) {
            if (::kill(p, 0) == 0) (void)::kill(p, SIGKILL);
        }
    };

    // Part A (SVC-LOCK-2): dropEndpoint does not hold Shared::mutex across 4s stopProcess().
    ::setenv("TEST_DROP_ON_SECOND", "1", 1);
    try {
        mcp::SidecarConfig config;
        config.dataDir = dataDir;
        config.sidecarScript = script;
        config.nodeBinary = node;
        config.daemonBinary = fakeDaemon;
        mcp::SidecarTools local(mcp::CachedTools(place.dir, place.app, testSurface()), std::move(config));
        Client client(loop, place, local);
        const Json r1 = client.call(1, "tools/call", {{"name", "find_model"}, {"arguments", Json::object()}});
        require(r1["result"].value("isError", true) == false, "initial call succeeded");

        const auto t0 = std::chrono::steady_clock::now();
        client.send(2, "tools/call", {{"name", "find_model"}, {"arguments", Json::object()}});
        std::this_thread::sleep_for(60ms);
        client.send(3, "tools/call", {{"name", "find_model"}, {"arguments", Json::object()}});
        const Json r2 = client.await(2);
        const Json r3 = client.await(3);
        const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        require(r2["result"].value("isError", true) == false && r3["result"].value("isError", true) == false,
                "both concurrent calls recovered after TCP drop");
        require(elapsedMs < 2500, "concurrent recovery must not stall behind 4s stopProcess(), took " + std::to_string(elapsedMs) + "ms");
    } catch (...) {
        ::unsetenv("TEST_DROP_ON_SECOND");
        reapOrKillLeftovers();
        throw;
    }
    ::unsetenv("TEST_DROP_ON_SECOND");

    const auto waitDead = std::chrono::steady_clock::now() + 2s;
    while (std::chrono::steady_clock::now() < waitDead) {
        bool anyAlive = false;
        for (const pid_t p : readPids()) {
            if (::kill(p, 0) == 0) anyAlive = true;
        }
        if (!anyAlive) break;
        std::this_thread::sleep_for(25ms);
    }
    for (const pid_t p : readPids()) {
        if (::kill(p, 0) == 0) {
            reapOrKillLeftovers();
            throw std::runtime_error("retired sidecar pid " + std::to_string(p) + " survived SidecarTools destruction");
        }
    }

    // Part B (SVC-LOCK-3 & ASTRA-R2-SVC-20): real SIGTERM on nodetool-mcp-relay
    // leaves 0 orphaned unresponsive sidecars. The binary path comes from CMake's
    // target dependency so targeted builds cannot silently skip this check.
#if defined(NODETOOL_MCP_RELAY_BIN)
    const std::filesystem::path relayBin(NODETOOL_MCP_RELAY_BIN);
#else
    const std::filesystem::path relayBin = transport::selfExecutable().parent_path() / "nodetool-mcp-relay";
#endif
    require(std::filesystem::exists(relayBin), "required nodetool-mcp-relay binary missing at " + relayBin.string());
    std::error_code ec;
    std::filesystem::remove(pidsFile, ec);

    int inPipe[2]{-1, -1};
    int outPipe[2]{-1, -1};
    makePipe(inPipe);
    makePipe(outPipe);
    const pid_t relayPid = ::fork();
    require(relayPid >= 0, "fork nodetool-mcp-relay");
    if (relayPid == 0) {
        (void)::dup2(inPipe[0], STDIN_FILENO);
        (void)::dup2(outPipe[1], STDOUT_FILENO);
        closeFd(inPipe[0]);
        closeFd(inPipe[1]);
        closeFd(outPipe[0]);
        closeFd(outPipe[1]);
        ::setenv("NT_SIDECAR_SCRIPT", script.c_str(), 1);
        ::setenv("NODETOOL_NODE", node.c_str(), 1);
        ::setenv("NODETOOL_DAEMON_PATH", fakeDaemon.c_str(), 1);
        ::setenv("NODETOOL_DAEMON", "0", 1);
        const std::string appName = place.app + "-sigterm";
        ::execl(relayBin.c_str(), relayBin.c_str(), "--app", appName.c_str(), "--data-dir", dataDir.c_str(), static_cast<char*>(nullptr));
        ::_exit(127);
    }
    closeFd(inPipe[0]);
    closeFd(outPipe[1]);

    try {
        const std::string callReq =
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"find_model\",\"arguments\":{}}}\n";
        require(static_cast<bool>(transport::writeAllFile(inPipe[1], callReq)), "send call to relay binary");
        mcp::LineReader lr;
        std::string replyLine;
        std::array<char, 4096> buf{};
        const auto replyDeadline = std::chrono::steady_clock::now() + 10s;
        while (replyLine.empty() && std::chrono::steady_clock::now() < replyDeadline) {
            pollfd pfd{outPipe[0], POLLIN, 0};
            if (::poll(&pfd, 1, 200) <= 0) continue;
            const std::ptrdiff_t n = readFd(outPipe[0], buf.data(), buf.size());
            require(n > 0, "relay closed stdout early");
            auto lines = lr.feed(std::string_view(buf.data(), static_cast<std::size_t>(n)));
            if (!lines.empty()) replyLine = std::move(lines.front());
        }
        require(!replyLine.empty(), "relay binary did not answer sidecar call");
        const Json reply = Json::parse(replyLine);
        require(reply["result"].value("isError", true) == false, "relay binary call failed: " + reply.dump());

        const auto spawned = readPids();
        require(!spawned.empty() && ::kill(spawned.back(), 0) == 0, "unresponsive sidecar is alive before SIGTERM");

        require(::kill(relayPid, SIGTERM) == 0, "send SIGTERM to relay binary");
        int wstatus = 0;
        const auto waitRelay = std::chrono::steady_clock::now() + 10s;
        pid_t waited = 0;
        while (std::chrono::steady_clock::now() < waitRelay) {
            waited = ::waitpid(relayPid, &wstatus, WNOHANG);
            if (waited == relayPid) break;
            std::this_thread::sleep_for(25ms);
        }
        if (waited != relayPid) {
            (void)::kill(relayPid, SIGKILL);
            (void)::waitpid(relayPid, &wstatus, 0);
            throw std::runtime_error("nodetool-mcp-relay did not exit on SIGTERM");
        }
        require(WIFEXITED(wstatus) && WEXITSTATUS(wstatus) == 0, "nodetool-mcp-relay must exit cleanly on SIGTERM");
        std::this_thread::sleep_for(150ms);
        for (const pid_t p : readPids()) {
            require(::kill(p, 0) != 0, "orphaned unresponsive sidecar pid " + std::to_string(p) + " survived relay SIGTERM");
        }
    } catch (...) {
        (void)::kill(relayPid, SIGKILL);
        int st = 0;
        (void)::waitpid(relayPid, &st, 0);
        reapOrKillLeftovers();
        closeFd(inPipe[1]);
        closeFd(outPipe[0]);
        throw;
    }
    closeFd(inPipe[1]);
    closeFd(outPipe[0]);
}

// ASTRA-R2-SVC-14: if ProcessReaper fails to create its reaper thread, retire()
// must keep ownership locally and synchronously stop and reap unresponsive
// children outside Shared::mutex, leaving zero orphans on both dropEndpoint()
// and ~SidecarTools().
void sidecarReaperStartFailureStillReapsUnresponsiveChild() {
    const std::filesystem::path node = findNodeExecutable();
    if (node.empty()) throw SkipCase("node executable not found on PATH or NODETOOL_NODE");

    OwnerLoop loop;
    const Place place;
    const std::filesystem::path sandbox = place.dir / (place.app + "-reaper-fail");
    // Test thread only; removes temp sandbox directory on scope exit.
    struct Cleanup {
        explicit Cleanup(std::filesystem::path d) : dir(std::move(d)) {}
        ~Cleanup() {
            std::error_code ec;
            std::filesystem::remove_all(dir, ec);
        }
        Cleanup(const Cleanup&) = delete;
        Cleanup& operator=(const Cleanup&) = delete;
        std::filesystem::path dir;
    } cleanup(sandbox);
    const std::filesystem::path dataDir = sandbox / "data";
    std::filesystem::create_directories(dataDir);
    const std::filesystem::path pidsFile = dataDir / "spawned.pids";
    const std::filesystem::path script = sandbox / "stub-reaper-fail.mjs";
    {
        std::ofstream out(script);
        out << R"JS(
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const token = process.env.NODETOOL_SIDECAR_TOKEN || "";
const port = Number(process.env.PORT || "0");
const idx = process.argv.indexOf("--data-dir");
const dataDir = idx >= 0 ? process.argv[idx + 1] : "";

// Deliberately ignore SIGTERM and stdin EOF so only SIGKILL reaps us.
process.on("SIGTERM", () => {});
process.stdin.resume();

appendFileSync(join(dataDir, "spawned.pids"), String(process.pid) + "\n");

let count = 0;
const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401);
    res.end();
    return;
  }
  if (req.method === "POST" && req.url === "/mcp") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    count++;
    if (count === 2) {
      req.socket.destroy();
      return;
    }
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, count }) }], isError: false },
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1");
)JS";
    }
    const std::filesystem::path fakeDaemon = sandbox / "nodetool-daemon";
    {
        std::ofstream out(fakeDaemon);
        out << "#!/bin/sh\nexit 0\n";
    }
    require(::chmod(fakeDaemon.c_str(), 0700) == 0, "chmod fake daemon");

    auto readPids = [&]() {
        std::vector<pid_t> pids;
        std::ifstream in(pidsFile);
        pid_t p = 0;
        while (in >> p) {
            if (p > 0) pids.push_back(p);
        }
        return pids;
    };
    auto killLeftovers = [&]() {
        for (const pid_t p : readPids()) {
            if (::kill(p, 0) == 0) (void)::kill(p, SIGKILL);
        }
    };

    // Shared with reaperThreadFactory so a late Lane worker invocation cannot
    // access a stack variable during unwind (rules 1 and 12).
    auto factoryCalls = std::make_shared<std::atomic<int>>(0);
    try {
        mcp::SidecarConfig config;
        config.dataDir = dataDir;
        config.sidecarScript = script;
        config.nodeBinary = node;
        config.daemonBinary = fakeDaemon;
        config.reaperThreadFactory = [factoryCalls](std::function<void()>) -> std::thread {
            factoryCalls->fetch_add(1, std::memory_order_relaxed);
            throw std::system_error(std::make_error_code(std::errc::resource_unavailable_try_again), "injected reaper start failure");
        };
        mcp::SidecarTools local(mcp::CachedTools(place.dir, place.app, testSurface()), std::move(config));
        Client client(loop, place, local);

        const Json r1 = client.call(1, "tools/call", {{"name", "find_model"}, {"arguments", Json::object()}});
        require(r1["result"].value("isError", true) == false, "initial sidecar call failed: " + r1.dump());
        const pid_t firstPid = Json::parse(text(r1)).at("pid").get<pid_t>();

        // Call 2 drops socket -> dropEndpoint() -> reaper thread creation throws ->
        // fallback synchronously stops & SIGKILLs firstPid, then restarts cleanly.
        const Json r2 = client.call(2, "tools/call", {{"name", "find_model"}, {"arguments", Json::object()}});
        require(r2["result"].value("isError", true) == false, "recovery after reaper start failure failed: " + r2.dump());
        const pid_t secondPid = Json::parse(text(r2)).at("pid").get<pid_t>();
        require(secondPid > 0 && secondPid != firstPid, "expected fresh sidecar pid after drop");
        require(::kill(firstPid, 0) != 0, "first unresponsive sidecar survived synchronous retire fallback");
    } catch (...) {
        killLeftovers();
        throw;
    }

    // Leaving the scope above destroyed SidecarTools while reaper thread creation
    // still failed: every spawned unresponsive child must already be dead.
    require(factoryCalls->load(std::memory_order_relaxed) >= 2,
            "expected reaperThreadFactory failure on both dropEndpoint and teardown");
    for (const pid_t p : readPids()) {
        if (::kill(p, 0) == 0) {
            killLeftovers();
            throw std::runtime_error("unresponsive sidecar pid " + std::to_string(p) + " survived failed reaper startup");
        }
    }
}
#endif

}  // namespace

int main() try {
    const std::vector<std::pair<const char*, std::function<void()>>> cases{
        {"chooseAppRules", chooseAppRules},
        {"deadRecordsAndBlockedFolders", deadRecordsAndBlockedFolders},
        {"offlineRelayAnswersItself", offlineRelayAnswersItself},
        {"relayPicksTheApp", relayPicksTheApp},
        {"relayListsTheAppsToolsAndPassesListChanged", relayListsTheAppsToolsAndPassesListChanged},
        {"appThatClosesEndsTheCall", appThatClosesEndsTheCall},
        {"oversizedFrameReturnsInvalidRequest", oversizedFrameReturnsInvalidRequest},
        {"stdinEofDrainsInFlightAsyncReplies", stdinEofDrainsInFlightAsyncReplies},
        {"stalledLargeResponseExitsOnStdinEof", stalledLargeResponseExitsOnStdinEof},
        {"eofDrainsSlowProgressingLargeStdoutBeyondGrace", eofDrainsSlowProgressingLargeStdoutBeyondGrace},
        {"stalledStdoutWithOpenStdinTimesOutWithoutBlocking", stalledStdoutWithOpenStdinTimesOutWithoutBlocking},
        {"eofDrainsSmallFrequentReadsWithoutFalseStall", eofDrainsSmallFrequentReadsWithoutFalseStall},
        {"eofDrainBoundaryRespectsMinimumRateAndStallTimeout", eofDrainBoundaryRespectsMinimumRateAndStallTimeout},
        {"maxStallTimeoutDoesNotOverflow", maxStallTimeoutDoesNotOverflow},
#if !defined(_WIN32)
        {"shutdownDiscardingUnsentStdoutReturnsFailure", shutdownDiscardingUnsentStdoutReturnsFailure},
        {"stdinFloodDoesNotStarveReadyAppResponse", stdinFloodDoesNotStarveReadyAppResponse},
        {"oversizedAppReplySettlesPendingRequestWithError", oversizedAppReplySettlesPendingRequestWithError},
        {"stalledStdoutBackpressuresAndExitsOnStdinEof", stalledStdoutBackpressuresAndExitsOnStdinEof},
        {"stopFdExitsRelayCleanly", stopFdExitsRelayCleanly},
        {"appLinkQueueCapAndLocalServerCompaction", appLinkQueueCapAndLocalServerCompaction},
#endif
#if defined(NODETOOL_MCP_HAS_SIDECAR) && !defined(_WIN32)
        {"sidecarServesProviderToolsWithoutApp", sidecarServesProviderToolsWithoutApp},
        {"sidecarNodeDiscoveryRules", sidecarNodeDiscoveryRules},
        {"sidecarDropEndpointLockFreeAndSigtermNoOrphans", sidecarDropEndpointLockFreeAndSigtermNoOrphans},
        {"sidecarReaperStartFailureStillReapsUnresponsiveChild", sidecarReaperStartFailureStillReapsUnresponsiveChild},
#endif
    };
    int failed = 0;
    int skipped = 0;
    for (const auto& [name, run] : cases) {
        try {
            run();
            std::cout << "PASS " << name << "\n";
        } catch (const SkipCase& skip) {
            ++skipped;
            std::cout << "SKIP " << name << ": " << skip.what() << "\n";
        } catch (const std::exception& error) {
            ++failed;
            std::cout << "FAIL " << name << ": " << error.what() << "\n";
        }
    }
    const std::size_t passed = cases.size() - static_cast<std::size_t>(failed) - static_cast<std::size_t>(skipped);
    std::cout << passed << " passed, " << skipped << " skipped, " << failed << " failed\n";
    return failed == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
} catch (const std::exception& error) {
    std::cout << "FAIL setup: " << error.what() << "\n";
    return EXIT_FAILURE;
}
