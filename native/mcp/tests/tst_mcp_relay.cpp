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

#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#else
#include <signal.h>
#include <sys/stat.h>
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
    if (node.empty()) return;

    OwnerLoop loop;
    const Place place;
    const std::filesystem::path sandbox = place.dir / (place.app + "-sidecar");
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

}  // namespace

int main() try {
    const std::vector<std::pair<const char*, std::function<void()>>> cases{
        {"chooseAppRules", chooseAppRules},
        {"deadRecordsAndBlockedFolders", deadRecordsAndBlockedFolders},
        {"offlineRelayAnswersItself", offlineRelayAnswersItself},
        {"relayPicksTheApp", relayPicksTheApp},
        {"relayListsTheAppsToolsAndPassesListChanged", relayListsTheAppsToolsAndPassesListChanged},
        {"appThatClosesEndsTheCall", appThatClosesEndsTheCall},
#if defined(NODETOOL_MCP_HAS_SIDECAR) && !defined(_WIN32)
        {"sidecarServesProviderToolsWithoutApp", sidecarServesProviderToolsWithoutApp},
        {"sidecarNodeDiscoveryRules", sidecarNodeDiscoveryRules},
#endif
    };
    int failed = 0;
    for (const auto& [name, run] : cases) {
        try {
            run();
            std::cout << "PASS " << name << "\n";
        } catch (const std::exception& error) {
            ++failed;
            std::cout << "FAIL " << name << ": " << error.what() << "\n";
        }
    }
    std::cout << (cases.size() - static_cast<std::size_t>(failed)) << " passed, " << failed << " failed\n";
    return failed == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
} catch (const std::exception& error) {
    std::cout << "FAIL setup: " << error.what() << "\n";
    return EXIT_FAILURE;
}
