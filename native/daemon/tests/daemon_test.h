#pragma once

// Shared helpers of the tst_daemon_* suites (daemon.md section 12). Every
// suite runs the real nodetool-daemon executable in a fresh data folder.
#include "nodetool/daemon/client.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/frame.h"

#include <nodetool/datastore/writer_lock.h>

#include <sqlite3.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <tuple>
#include <utility>
#include <vector>

#if defined(_WIN32)
#include "nodetool/daemon/transport_win.h"
#else
#include <fcntl.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace dt {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using namespace nodetool;
using namespace nodetool::daemon;
using Clock = std::chrono::steady_clock;
using std::chrono::milliseconds;

inline void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

// One variable of this process's environment, which a daemon that a case
// starts inherits. Test thread only, while no other thread reads the environment.
inline void setEnv(const char* name, const std::string& value, bool overwrite = true) {
#if defined(_WIN32)
    if (!overwrite && std::getenv(name) != nullptr) return;  // NOLINT(concurrency-mt-unsafe): one thread
    require(::_putenv_s(name, value.c_str()) == 0, std::string("cannot set ") + name);
#else
    require(::setenv(name, value.c_str(), overwrite ? 1 : 0) == 0, std::string("cannot set ") + name);  // NOLINT(concurrency-mt-unsafe): one thread
#endif
}
inline void unsetEnv(const char* name) {
#if defined(_WIN32)
    // An empty value removes the variable.
    require(::_putenv_s(name, "") == 0, std::string("cannot unset ") + name);
#else
    require(::unsetenv(name) == 0, std::string("cannot unset ") + name);  // NOLINT(concurrency-mt-unsafe): one thread
#endif
}

inline std::string describe(const Error& error) {
    return "errc " + std::to_string(static_cast<int>(error.code)) + ": " + error.message + " [" + error.subject + "]";
}

// The value of an optional that the case needs, or a failure of the case.
template<class T> T need(std::optional<T> value, const std::string& what) {
    if (!value.has_value()) throw std::runtime_error(what);
    return std::move(*value);
}

template<class T> T okValue(Result<T> result, const std::string& what) {
    if (!result) throw std::runtime_error(what + " failed: " + describe(result.error()));
    return std::move(result).value();
}

inline Bytes bytes(std::string_view text) {
    std::vector<std::byte> out(text.size());
    for (std::size_t i = 0; i < text.size(); ++i) out[i] = static_cast<std::byte>(text[i]);
    return Bytes(std::move(out));
}

inline std::string text(std::span<const std::byte> view) {
    std::string out(view.size(), '\0');
    for (std::size_t i = 0; i < view.size(); ++i) out[i] = static_cast<char>(view[i]);
    return out;
}
inline std::string text(const Bytes& value) { return text(value.view()); }

inline std::string readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    std::stringstream out;
    out << in.rdbuf();
    return out.str();
}

inline std::string hex32() { return transport::randomHex32(); }

// Runs a program and waits. Stdout goes to `stdoutFile` when it is set.
#if defined(_WIN32)
inline int runProcess(const std::vector<std::string>& argv, const fs::path& stdoutFile = {}) {
    using transport::win::Win;
    std::wstring commandLine;
    for (const auto& arg : argv) {
        if (!commandLine.empty()) commandLine += L" ";
        commandLine += transport::win::quoteArgument(wire::pathFromUtf8(arg).wstring());
    }
    SECURITY_ATTRIBUTES inherit{};
    inherit.nLength = sizeof(inherit);
    inherit.bInheritHandle = TRUE;
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    Win out;
    if (!stdoutFile.empty()) {
        out = Win(CreateFileW(stdoutFile.c_str(), GENERIC_WRITE, FILE_SHARE_READ, &inherit, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
        if (!out.valid()) return -1;
        startup.dwFlags = STARTF_USESTDHANDLES;
        startup.hStdOutput = out.get();
        startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    }
    PROCESS_INFORMATION started{};
    if (CreateProcessW(nullptr, commandLine.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &startup, &started) == 0) return -1;
    (void)CloseHandle(started.hThread);
    const Win process(started.hProcess);
    (void)WaitForSingleObject(process.get(), INFINITE);
    DWORD code = 0;
    if (GetExitCodeProcess(process.get(), &code) == 0) return -1;
    return static_cast<int>(code);
}
#else
inline int runProcess(const std::vector<std::string>& argv, const fs::path& stdoutFile = {}) {
    const pid_t pid = ::fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        if (!stdoutFile.empty()) {
            const int fd = ::open(stdoutFile.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
            if (fd >= 0) (void)::dup2(fd, 1);
        }
        std::vector<char*> args;
        for (const auto& arg : argv) args.push_back(const_cast<char*>(arg.c_str()));  // NOLINT(cppcoreguidelines-pro-type-const-cast): execv signature
        args.push_back(nullptr);
        ::execv(args[0], args.data());
        ::_exit(127);
    }
    int status = 0;
    while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}
#endif

// One data folder with its database. An immutable value after makeFixture.
struct Fixture {
    fs::path dir;   // the data folder, which the daemon owns
    fs::path work;  // the workspace folders, outside the data folder
    fs::path database;
    Json users;
    std::string timeline(const std::string& user = "1", std::size_t index = 0) const {
        return users.at(user).at("timelines").at(index).at("id").get<std::string>();
    }
    std::string updatedAt(const std::string& user = "1", std::size_t index = 0) const {
        return users.at(user).at("timelines").at(index).at("updatedAt").get<std::string>();
    }
    fs::path folder(const std::string& user = "1") const { return users.at(user).at("folder").get<std::string>(); }
};

inline fs::path freshDir(const std::string& tag) {
    const fs::path dir = fs::temp_directory_path() / ("nt-daemon-" + tag + "-" + std::to_string(transport::selfPid()));
    fs::remove_all(dir);
    fs::create_directories(dir);
    return fs::canonical(dir);
}

// A migrated database with two users. count 0: migrated and empty.
inline Fixture makeFixture(const std::string& tag, int count = 2) {
    Fixture f;
    f.dir = freshDir(tag);
    f.database = f.dir / "nodetool.sqlite3";
    const fs::path out = f.dir / "fixture.json";
    f.work = freshDir(tag + "-work");
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_DAEMON_FIXTURE_SCRIPT, f.database.string(), f.work.string(),
                               std::to_string(count)}, out);
    require(rc == 0, "the fixture script failed with " + std::to_string(rc));
    f.users = Json::parse(readFile(out)).at("users");
    return f;
}

inline ConnectOptions options(const fs::path& database, const std::string& user = "1",
                              std::vector<std::string> daemonArgs = {}) {
    ConnectOptions o;
    o.database = database;
    o.userId = user;
    o.appName = "tst-daemon";
    o.daemonPath = NODETOOL_DAEMON_BIN;
    o.daemonArgs = std::move(daemonArgs);
    o.startTimeout = milliseconds(60000);
    return o;
}

inline std::shared_ptr<Client> connect(const fs::path& database, const std::string& user = "1",
                                       std::vector<std::string> daemonArgs = {}) {
    return okValue(Client::connect(options(database, user, std::move(daemonArgs))), "connect");
}

inline void close(const std::shared_ptr<Client>& client) {
    if (client) (void)client->shutdown(Clock::now() + std::chrono::seconds(5));
}

template<class F> bool waitFor(F condition, milliseconds limit = milliseconds(20000)) {
    const auto until = Clock::now() + limit;
    while (Clock::now() < until) {
        if (condition()) return true;
        std::this_thread::sleep_for(milliseconds(10));
    }
    return condition();
}

// True while a process holds writer.lock of `dir`: this process can not take it.
inline bool lockHeld(const fs::path& dir) {
    auto got = datastore::WriterLock::acquire(dir, datastore::LockRecord{"", "tst-probe", "", false});
    if (!got) return true;
    if (auto* lock = std::get_if<datastore::WriterLock>(&got.value())) {
        lock->release();
        return false;
    }
    return true;
}

// Stops the daemon of `database`, when one runs, and waits for the lock.
inline void stopDaemon(const fs::path& database) {
    auto o = options(database);
    o.startOnDemand = false;
    if (auto client = Client::connect(o)) {
        (void)client.value()->call("daemon.stop").wait();
        close(client.value());
    }
    require(waitFor([&] { return !lockHeld(database.parent_path()); }, milliseconds(90000)), "the daemon did not release writer.lock");
}

// The end of a case: no daemon and no files stay.
inline void finish(const Fixture& f) {
    stopDaemon(f.database);
    std::error_code ec;
    fs::remove_all(f.dir, ec);
    fs::remove_all(f.work, ec);
}

inline fs::path timelineFile(const Fixture& f, const std::string& user = "1", int number = 1) {
    return f.folder(user) / "Timelines" / ("Timeline " + std::to_string(number) + ".timeline.json");
}

// The save input of a timeline with one marker. `filler` pads the label.
inline std::string timelineBody(const std::string& label, std::size_t filler = 0) {
    const Json body = {{"document", {{"tracks", Json::array()}, {"clips", Json::array()},
                        {"markers", Json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", label + std::string(filler, 'x')}}})}}}};
    return body.dump();
}

inline std::string timelineDocJson(const std::string& label, std::size_t filler = 0) {
    const Json doc = {{"tracks", Json::array()}, {"clips", Json::array()},
                      {"markers", Json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", label + std::string(filler, 'x')}}})}};
    return doc.dump();
}

// Monotonically increasing ISO-8601 timestamp strictly greater than `base`.
inline std::string nextTimestamp(const std::string& base) {
    static std::atomic<std::uint64_t> counter{1};
    const std::uint64_t n = counter.fetch_add(1, std::memory_order_relaxed);
    // Format as 2099-01-01T00:00:00.000Z + n milliseconds (always > current fixture timestamps).
    const std::uint64_t sec = n / 1000U;
    const std::uint64_t ms = n % 1000U;
    const std::uint64_t mins = sec / 60U;
    const std::uint64_t remSec = sec % 60U;
    const std::uint64_t hrs = mins / 60U;
    const std::uint64_t remMin = mins % 60U;
    char buf[40];
    std::snprintf(buf, sizeof(buf), "2099-01-01T%02llu:%02llu:%02llu.%03lluZ",
                  static_cast<unsigned long long>(hrs % 24U),
                  static_cast<unsigned long long>(remMin),
                  static_cast<unsigned long long>(remSec),
                  static_cast<unsigned long long>(ms));
    std::string out(buf);
    if (out <= base) out = base + "1";
    return out;
}

// Builds a v2 `rows.write` payload that patches a timeline row with optimistic
// concurrency (`expect.updated_at`), mutation idempotency, and a timeline update event.
inline std::string saveWriteBody(const std::string& id, const std::string& base, const std::string& label,
                                 const std::string& mutationId, std::size_t filler = 0,
                                 const std::string& projectId = {}, const Json& ops = nullptr) {
    const std::string next = nextTimestamp(base);
    Json ev = {{"kind", "timeline"}, {"id", id}, {"change", "updated"},
               {"revision", {{"updatedAt", next}, {"schemaVersion", 1}}}};
    if (!projectId.empty()) ev["projectId"] = projectId;
    if (ops.is_array()) ev["ops"] = ops;
    Json body = {{"mutationId", mutationId},
                 {"ops", Json::array({{{"patch", "timeline"},
                                       {"id", id},
                                       {"expect", {{"updated_at", base}}},
                                       {"set", {{"document", timelineDocJson(label, filler)}, {"updated_at", next}}}}})},
                 {"events", Json::array({std::move(ev)})}};
    return body.dump();
}

inline Json saveParams(const std::string& id, const std::string& base, const std::string& mutationId,
                       const std::string& editingInstance = {}) {
    Json params = {{"kind", "timeline"}, {"id", id}, {"mutationId", mutationId}, {"base", {{"updatedAt", base}, {"schemaVersion", 1}}}};
    if (!editingInstance.empty()) params["editingInstance"] = editingInstance;
    return params;
}

inline Result<Reply> save(Client& client, const std::string& id, const std::string& base, const std::string& label,
                          std::string mutationId = {}, Priority priority = Priority::Default, std::size_t filler = 0) {
    if (mutationId.empty()) mutationId = hex32();
    return client.call("rows.write", {{"mutationId", mutationId}},
                       bytes(saveWriteBody(id, base, label, mutationId, filler)), {priority, {}}).wait();
}

inline std::string updatedAtOf(const Reply& reply) {
    if (reply.result.is_object() && reply.result.contains("revision")) {
        return reply.result.at("revision").at("updatedAt").get<std::string>();
    }
    return Json::parse(text(reply.payload)).at("results").at(0).at("updated_at").get<std::string>();
}

inline Reply load(Client& client, const std::string& id) {
    return okValue(client.call("documents.load", {{"kind", "timeline"}, {"id", id}}).wait(), "documents.load");
}

inline Json status(Client& client) { return okValue(client.call("daemon.status").wait(), "daemon.status").result; }

// One SQL statement on the database, outside the daemon. Test setup only.
inline void sql(const fs::path& database, const std::string& statement) {
    // Retry transient SQLITE_IOERR / SQLITE_BUSY / SQLITE_LOCKED while a crashing
    // daemon finishes unmapping -wal/-shm on Windows (matching sqlText below).
    const auto deadline = Clock::now() + milliseconds(5000);
    int lastRc = SQLITE_OK;
    int lastExt = SQLITE_OK;
    std::string lastErr;
    while (true) {
        sqlite3* db = nullptr;
        const int openRc =
            sqlite3_open_v2(database.string().c_str(), &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr);
        if (openRc != SQLITE_OK) {
            lastRc = openRc;
            lastExt = db != nullptr ? sqlite3_extended_errcode(db) : openRc;
            lastErr = db != nullptr ? sqlite3_errmsg(db) : "sqlite open failed";
            if (db != nullptr) (void)sqlite3_close(db);
            const int primary = lastRc & 0xFF;
            if ((primary == SQLITE_IOERR || primary == SQLITE_BUSY || primary == SQLITE_LOCKED) &&
                Clock::now() < deadline) {
                std::this_thread::sleep_for(milliseconds(25));
                continue;
            }
            require(false, "sqlite open (" + std::to_string(lastExt) + "): " + lastErr);
        }
        (void)sqlite3_busy_timeout(db, 5000);
        char* message = nullptr;
        const int rc = sqlite3_exec(db, statement.c_str(), nullptr, nullptr, &message);
        const std::string why = message != nullptr ? message : "";
        sqlite3_free(message);
        const int ext = rc == SQLITE_OK ? SQLITE_OK : sqlite3_extended_errcode(db);
        (void)sqlite3_close(db);
        if (rc == SQLITE_OK) return;
        lastRc = rc;
        lastExt = ext;
        lastErr = why;
        const int primary = lastRc & 0xFF;
        if ((primary == SQLITE_IOERR || primary == SQLITE_BUSY || primary == SQLITE_LOCKED) &&
            Clock::now() < deadline) {
            std::this_thread::sleep_for(milliseconds(25));
            continue;
        }
        require(false, "sql failed (" + std::to_string(lastExt) + "): " + statement + ": " + lastErr);
    }
}

// The first column of the first row, or "" for NULL and for no row.
inline std::string sqlText(const fs::path& database, const std::string& query) {
    // Open read-write (without CREATE) so SQLite can run WAL recovery after a daemon crash on Windows;
    // retry transient SQLITE_IOERR / SQLITE_BUSY while a crashing process finishes unmapping -wal/-shm.
    const auto deadline = Clock::now() + milliseconds(5000);
    int lastRc = SQLITE_OK;
    int lastExt = SQLITE_OK;
    std::string lastErr;
    while (true) {
        sqlite3* db = nullptr;
        const int openRc = sqlite3_open_v2(database.string().c_str(), &db, SQLITE_OPEN_READWRITE, nullptr);
        if (openRc != SQLITE_OK) {
            lastRc = openRc;
            lastExt = db != nullptr ? sqlite3_extended_errcode(db) : openRc;
            lastErr = db != nullptr ? sqlite3_errmsg(db) : "sqlite open failed";
            if (db != nullptr) (void)sqlite3_close(db);
            const int primary = lastRc & 0xFF;
            if ((primary == SQLITE_IOERR || primary == SQLITE_BUSY || primary == SQLITE_LOCKED) &&
                Clock::now() < deadline) {
                std::this_thread::sleep_for(milliseconds(25));
                continue;
            }
            require(false, "sqlite open (" + std::to_string(lastExt) + "): " + lastErr);
        }
        (void)sqlite3_busy_timeout(db, 5000);
        sqlite3_stmt* statement = nullptr;
        std::string out;
        const int rc = sqlite3_prepare_v2(db, query.c_str(), -1, &statement, nullptr);
        if (rc == SQLITE_OK) {
            const int stepRc = sqlite3_step(statement);
            if (stepRc == SQLITE_ROW) {
                // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
                if (const auto* value = reinterpret_cast<const char*>(sqlite3_column_text(statement, 0))) out = value;
            }
            const bool retryStep =
                stepRc != SQLITE_ROW && stepRc != SQLITE_DONE &&
                ((stepRc & 0xFF) == SQLITE_IOERR || (stepRc & 0xFF) == SQLITE_BUSY || (stepRc & 0xFF) == SQLITE_LOCKED);
            if (retryStep) {
                lastRc = stepRc;
                lastExt = sqlite3_extended_errcode(db);
                lastErr = sqlite3_errmsg(db);
            }
            (void)sqlite3_finalize(statement);
            (void)sqlite3_close(db);
            if (!retryStep) {
                require(stepRc == SQLITE_ROW || stepRc == SQLITE_DONE,
                        "sql step failed (" + std::to_string(stepRc) + "): " + query);
                return out;
            }
            if (Clock::now() < deadline) {
                std::this_thread::sleep_for(milliseconds(25));
                continue;
            }
            require(false, "sql failed (" + std::to_string(lastExt) + "): " + query + ": " + lastErr);
        }
        lastRc = rc;
        lastExt = sqlite3_extended_errcode(db);
        lastErr = sqlite3_errmsg(db);
        (void)sqlite3_finalize(statement);
        (void)sqlite3_close(db);
        const int primary = lastRc & 0xFF;
        if ((primary == SQLITE_IOERR || primary == SQLITE_BUSY || primary == SQLITE_LOCKED) &&
            Clock::now() < deadline) {
            std::this_thread::sleep_for(milliseconds(25));
            continue;
        }
        require(false, "sql failed (" + std::to_string(lastExt) + "): " + query + ": " + lastErr);
    }
}

// Runs posted functions on the thread that calls drain(). Thread-safe:
// m_mutex guards m_queue.
class QueueReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        std::lock_guard lock(m_mutex);
        m_queue.push_back(std::move(fn));
    }
    std::size_t drain() {
        std::deque<std::function<void()>> take;
        {
            std::lock_guard lock(m_mutex);
            take.swap(m_queue);
        }
        for (auto& fn : take) fn();
        return take.size();
    }
private:
    std::mutex m_mutex;
    std::deque<std::function<void()>> m_queue;  // guarded by m_mutex
};

// Collects the events of one watcher. Test thread only, with its receiver.
struct Watch {
    std::shared_ptr<QueueReceiver> receiver = std::make_shared<QueueReceiver>();
    std::shared_ptr<std::vector<wire::ChangeEvent>> events = std::make_shared<std::vector<wire::ChangeEvent>>();
    Subscription subscription;
    void attach(Client& client, const std::string& kind, const std::string& id) {
        subscription = client.watch(kind, id, receiver, [events = events](const wire::ChangeEvent& e) { events->push_back(e); });
    }
    bool waitCount(std::size_t count, milliseconds limit = milliseconds(15000)) {
        return waitFor([&] { receiver->drain(); return events->size() >= count; }, limit);
    }
    // Lets late events arrive, then returns the count.
    std::size_t settle(milliseconds time = milliseconds(400)) {
        const auto until = Clock::now() + time;
        while (Clock::now() < until) { receiver->drain(); std::this_thread::sleep_for(milliseconds(10)); }
        return events->size();
    }
    std::string dump() const {
        Json out = Json::array();
        for (const auto& e : *events) out.push_back(wire::toJson(e));
        return out.dump();
    }
    std::size_t count(wire::Change change) const {
        std::size_t n = 0;
        for (const auto& e : *events) if (e.change == change) ++n;
        return n;
    }
};

// A connection that speaks frames directly, for the cases the client library
// hides: ordering on one connection, credit violations and a reader that stalls.
// Test thread only.
class Raw {
public:
    static Raw open(const fs::path& database, const std::string& user = "1", const std::string& instance = hex32()) {
        Raw raw;
        raw.m_endpoint = okValue(transport::endpointFor(database), "endpoint");
        raw.m_fd = okValue(transport::connectEndpoint(raw.m_endpoint), "connectEndpoint");
        wire::Hello hello;
        hello.client = {"tst-raw", "0", static_cast<std::int64_t>(transport::selfPid()), ""};
        hello.database = database.string();
        hello.instance = instance;
        hello.userId = user;
        hello.app.name = "tst-raw";
        raw.send(wire::FrameType::Hello, wire::toJson(hello), {}, true);
        const wire::Frame welcome = need(raw.read(milliseconds(20000)), "no welcome");
        require(welcome.type == wire::FrameType::Welcome, "the first frame is welcome");
        raw.welcome = okValue(wire::parseWelcome(welcome.header), "welcome");
        raw.m_decoder.setBounds(wire::FrameBounds::afterWelcome(raw.welcome.limits.maxPayloadBytes));
        return raw;
    }

    // Sends `hello` as given, for the identities Raw::open does not build. The
    // connection and the daemon's first frame: welcome, or a goodbye.
    static std::pair<Raw, wire::Frame> openWith(const fs::path& database, wire::Hello hello) {
        Raw raw;
        raw.m_endpoint = okValue(transport::endpointFor(database), "endpoint");
        raw.m_fd = okValue(transport::connectEndpoint(raw.m_endpoint), "connectEndpoint");
        raw.send(wire::FrameType::Hello, wire::toJson(hello), {}, true);
        wire::Frame first = need(raw.read(milliseconds(20000)), "no answer to hello");
        if (first.type == wire::FrameType::Welcome) {
            raw.welcome = okValue(wire::parseWelcome(first.header), "welcome");
            raw.m_decoder.setBounds(wire::FrameBounds::afterWelcome(raw.welcome.limits.maxPayloadBytes));
        }
        return {std::move(raw), std::move(first)};
    }

    // Sends the requests in one write, so the daemon reads them in one batch
    // and nothing is flushed or scheduled between them. Returns their ids.
    std::vector<std::uint64_t> burst(const std::vector<std::tuple<std::string, Json, std::string>>& requests) {
        std::vector<std::byte> bytes;
        std::vector<std::uint64_t> ids;
        for (const auto& [method, params, payload] : requests) {
            wire::Frame frame{wire::FrameType::Request, wire::toJson(wire::Request{m_nextId, method, Priority::Default, params}), {}};
            frame.payload.resize(payload.size());
            for (std::size_t i = 0; i < payload.size(); ++i) frame.payload[i] = static_cast<std::byte>(payload[i]);
            auto encoded = wire::encodeFrame(frame, wire::FrameBounds::afterWelcome(welcome.limits.maxPayloadBytes));
            require(encoded.has_value(), "encode failed");
            bytes.insert(bytes.end(), encoded.value().begin(), encoded.value().end());
            ids.push_back(m_nextId++);
        }
        require(transport::writeAll(m_fd.get(), bytes).has_value(), "raw burst failed");
        return ids;
    }

    void send(wire::FrameType type, Json header, std::string_view payload = {}, bool beforeWelcome = false) {
        wire::Frame frame{type, std::move(header), {}};
        frame.payload.resize(payload.size());
        for (std::size_t i = 0; i < payload.size(); ++i) frame.payload[i] = static_cast<std::byte>(payload[i]);
        auto encoded = wire::encodeFrame(frame, beforeWelcome ? wire::FrameBounds::beforeWelcome()
                                                               : wire::FrameBounds::afterWelcome(welcome.limits.maxPayloadBytes));
        require(encoded.has_value(), "encode failed");
        require(transport::writeAll(m_fd.get(), encoded.value()).has_value(), "raw send failed");
    }

    // Sends one request and returns its id.
    std::uint64_t request(const std::string& method, Json params = Json::object(), std::string_view payload = {},
                          Priority priority = Priority::Default) {
        wire::Request request{m_nextId++, method, priority, std::move(params)};
        send(wire::FrameType::Request, wire::toJson(request), payload);
        return request.id;
    }
    void cancel(std::uint64_t id) { send(wire::FrameType::Cancel, wire::toJson(wire::Cancel{id})); }

    // The next frame, or nullopt at the timeout or at EOF (then closed() is true).
    std::optional<wire::Frame> read(milliseconds limit = milliseconds(20000)) {
        const auto until = Clock::now() + limit;
        while (m_frames.empty() && !m_closed) {
            const auto left = std::chrono::duration_cast<milliseconds>(until - Clock::now()).count();
            if (left <= 0) return std::nullopt;
            transport::PollItem p{m_fd.get(), transport::kPollIn, 0};
            if (transport::pollStreams(std::span(&p, 1), static_cast<int>(left)) <= 0) continue;
            std::vector<std::byte> buffer(262144);
            const std::ptrdiff_t n = transport::recvSome(m_fd.get(), buffer);
            if (n == transport::kIoWouldBlock) continue;
            if (n <= 0) { m_closed = true; break; }
            auto frames = m_decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
            require(frames.has_value(), "the daemon sent a bad frame");
            for (auto& frame : frames.value()) m_frames.push_back(std::move(frame));
        }
        if (m_frames.empty()) return std::nullopt;
        wire::Frame frame = std::move(m_frames.front());
        m_frames.pop_front();
        return frame;
    }

    // Reads until the response of `id`. Other frames go to `others` in order.
    wire::Response response(std::uint64_t id, std::vector<wire::Frame>* others = nullptr, std::string* payload = nullptr,
                            milliseconds limit = milliseconds(30000)) {
        const auto until = Clock::now() + limit;
        while (Clock::now() < until) {
            auto frame = read(std::chrono::duration_cast<milliseconds>(until - Clock::now()));
            if (!frame) { require(!m_closed, "connection closed before response " + std::to_string(id)); continue; }
            if (frame->type == wire::FrameType::Response) {
                auto parsed = okValue(wire::parseResponse(frame->header), "response");
                if (parsed.id == id) {
                    if (payload != nullptr) *payload = text(frame->payload);
                    return parsed;
                }
            }
            if (others != nullptr) others->push_back(std::move(*frame));
        }
        throw std::runtime_error("no response for request " + std::to_string(id));
    }

    Json call(const std::string& method, Json params = Json::object(), std::string_view payload = {}) {
        const auto id = request(method, std::move(params), payload);
        auto reply = response(id);
        require(reply.ok(), method + " refused: " + (reply.error ? reply.error->message : ""));
        return reply.result;
    }

    bool closed() const { return m_closed; }
    transport::Handle fd() const { return m_fd.get(); }
    void closeNow() { m_fd.reset(); m_closed = true; }
    wire::Welcome welcome;

private:
    transport::Endpoint m_endpoint;
    transport::Fd m_fd;
    wire::FrameDecoder m_decoder;
    std::deque<wire::Frame> m_frames;
    std::uint64_t m_nextId = 1;
    bool m_closed = false;
};

// True when the response is a refusal with `code`.
inline bool refusedWith(const wire::Response& reply, wire::ErrorCode code) {
    return reply.error.has_value() && reply.error->code == code;
}

// The revision time of an event, or "" when it carries none.
inline std::string revisionOf(const wire::ChangeEvent& event) {
    return event.revision.has_value() ? event.revision->updatedAt : std::string();
}

using Tests = std::vector<std::pair<std::string, std::function<void()>>>;

inline int runTests(int argc, char** argv, const Tests& tests) noexcept try {
    transport::ignoreBrokenPipeSignal();
    transport::useUtf8Paths();
    // No suite reaches the keychain of the user: a daemon that a case starts
    // gets a master key store with no answer, unless the case names another.
    // Opt into dev/test env forwarding for test suites; env-contract tests
    // explicitly unset NODETOOL_DAEMON_ALLOW_DEV_ENV to exercise production mode.
    setEnv("NODETOOL_DAEMON_ALLOW_DEV_ENV", "1", false);  // before any thread starts
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE", "none", false);  // before any thread starts
    const std::string selected = argc >= 2 ? argv[1] : "all";
    int failed = 0;
    int passed = 0;
    for (const auto& [name, run] : tests) {
        if (selected != "all" && selected != name) continue;
        try {
            run();
            ++passed;
            std::cout << "PASS " << name << std::endl;
        } catch (const std::exception& e) {
            ++failed;
            std::cout << "FAIL " << name << ": " << e.what() << std::endl;
        }
    }
    std::cout << passed << " passed, " << failed << " failed" << std::endl;
    return failed == 0 && passed > 0 ? EXIT_SUCCESS : EXIT_FAILURE;
} catch (...) {
    return EXIT_FAILURE;
}

} // namespace dt
