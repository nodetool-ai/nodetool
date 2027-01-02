// tst_daemon_lifecycle (daemon.md section 12, section 6 and 8): discovery,
// on-demand start, the schema check, the idle exit and the drain.
#include "daemon_test.h"

#include "descriptor_registry.h"
#include "scheduler_supervisor.h"
#include "schema_check.h"

#include <array>
#include <atomic>

#if !defined(_WIN32)
#include <poll.h>
#endif

using namespace dt;

namespace {

server::SchemaReport checkSchemaRuntime(const fs::path& database) {
    const auto loaded = server::DescriptorRegistry::loadFromFile(NODETOOL_DAEMON_DESCRIPTORS_JSON);
    require(loaded.has_value(), "descriptors.json loads for schema check");
    return server::checkSchema(database, loaded.value().migrations());
}

// The result of one concurrent start. Filled under a mutex, then read by the test thread.
struct Started {
    std::vector<std::shared_ptr<Client>> clients;
    std::vector<Error> errors;
};

// `count` clients connect at the same moment from `count` threads.
Started startAtOnce(const fs::path& database, int count, std::vector<std::string> args = {}) {
    Started out;
    std::mutex mutex;
    std::atomic<bool> go{false};
    std::vector<std::thread> threads;
    for (int i = 0; i < count; ++i) {
        threads.emplace_back([&, i] {
            while (!go.load()) std::this_thread::yield();
            auto client = Client::connect(options(database, "1", args));
            std::lock_guard lock(mutex);
            if (client) out.clients.push_back(std::move(client).value());
            else out.errors.push_back(client.error());
            (void)i;
        });
    }
    go.store(true);
    for (auto& thread : threads) thread.join();
    return out;
}

void endAll(Started& started, const fs::path& database) {
    for (auto& client : started.clients) close(client);
    stopDaemon(database);
}

// 8 clients start at once on a database that does not exist: one daemon runs,
// and it migrated the database under the lock.
void eightClientsFreshDatabase() {
    const fs::path dir = freshDir("life-fresh");
    const fs::path database = dir / "nodetool.sqlite3";
    Started started = startAtOnce(database, 8);
    require(started.errors.empty(), "every client connects: " + (started.errors.empty() ? std::string() : describe(started.errors.front())));
    const auto welcome = started.clients.front()->welcome();
    std::uint64_t launches = 0;
    for (const auto& client : started.clients) {
        require(client->welcome().daemon.instanceId == welcome.daemon.instanceId && client->welcome().daemon.pid == welcome.daemon.pid,
                "all clients reach one daemon");
        launches += client->stats().launches;
    }
    require(launches >= 1, "a client launched the daemon");
    require(waitFor([&] { return status(*started.clients.front()).at("connections").size() == 8; }),
            "one daemon holds the eight sessions");
    const auto holder = okValue(datastore::WriterLock::readHolder(dir), "readHolder");
    require(holder.pid == welcome.daemon.pid && holder.appName == "nodetool-daemon" && holder.database == "nodetool.sqlite3" && !holder.draining,
            "the holder record names the daemon and its database");
    require(checkSchemaRuntime(database).state == server::SchemaState::Equal, "the daemon migrated the fresh database");
    require(welcome.schemaVersion == checkSchemaRuntime(database).newestKnown, "welcome carries the schema version");
    const Json record = Json::parse(readFile(dir / "daemon.json"));
    require(record.at("pid") == welcome.daemon.pid && record.at("instanceId") == welcome.daemon.instanceId, "daemon.json names the daemon");
    // The Node lock reader accepts the record with its new fields.
    const fs::path out = dir / "holder.json";
    require(runProcess({NODETOOL_DAEMON_NODE, NODETOOL_DAEMON_LOCK_READER_SCRIPT, (dir / "writer.lock").string()}, out) == 0, "the Node lock reader ran");
    const Json seen = Json::parse(readFile(out));
    require(seen.is_object() && seen.at("pid") == welcome.daemon.pid, "the Node lock reader reads the daemon's record: " + seen.dump());
    endAll(started, database);
    fs::remove_all(dir);
}

void concurrentStartsBehindDatabase() {
    const Fixture f = makeFixture("life-behind", 0);
    sql(f.database, "DELETE FROM _nodetool_migrations WHERE version = (SELECT max(version) FROM _nodetool_migrations)");
    require(checkSchemaRuntime(f.database).state == server::SchemaState::Behind, "the check sees a database that is behind");
    Started started = startAtOnce(f.database, 4);
    require(started.errors.empty(), "every client connects: " + (started.errors.empty() ? std::string() : describe(started.errors.front())));
    for (const auto& client : started.clients) {
        require(client->welcome().daemon.instanceId == started.clients.front()->welcome().daemon.instanceId, "one daemon");
    }
    require(checkSchemaRuntime(f.database).state == server::SchemaState::Equal, "the daemon migrated the database before it served");
    endAll(started, f.database);
    finish(f);
}

void concurrentStartsIncompatibleDatabase() {
    const Fixture f = makeFixture("life-too-new", 0);
    sql(f.database, "CREATE TEMP TABLE m AS SELECT * FROM _nodetool_migrations LIMIT 1;"
                    "UPDATE m SET version = '99991231_000001';"
                    "INSERT INTO _nodetool_migrations SELECT * FROM m;");
    const auto report = checkSchemaRuntime(f.database);
    require(report.state == server::SchemaState::TooNew && report.unknown == std::vector<std::string>{"99991231_000001"}, "the check sees the unknown version");
    Started started = startAtOnce(f.database, 4);
    require(started.clients.empty() && started.errors.size() == 4, "no client connects to a newer database");
    for (const auto& error : started.errors) {
        require(error.code == Errc::SchemaMismatch, "each start answers SchemaMismatch: " + describe(error));
        require(error.message.find(std::string("(daemon: ") + NODETOOL_DAEMON_BIN + ")") != std::string::npos,
                "SchemaMismatch names resolved daemon binary: " + error.message);
    }
    require(!lockHeld(f.dir), "no daemon stays on the newer database");
    require(!fs::exists(f.dir / "daemon.json"), "no daemon.json for a daemon that did not serve");
    finish(f);
}

// A version the daemon does not know and that is older than its newest one is
// retired history (a renumbered or removed migration). The TypeScript runner
// ignores it, so the daemon serves the database.
void startsWithRetiredVersion() {
    const Fixture f = makeFixture("life-retired", 0);
    sql(f.database, "CREATE TEMP TABLE m AS SELECT * FROM _nodetool_migrations LIMIT 1;"
                    "UPDATE m SET version = '20000101_000000';"
                    "INSERT INTO _nodetool_migrations SELECT * FROM m;");
    const auto report = checkSchemaRuntime(f.database);
    require(report.state == server::SchemaState::Equal && report.unknown.empty() &&
                report.retired == std::vector<std::string>{"20000101_000000"},
            "the check counts the old unknown version as retired");
    auto client = connect(f.database, "1");
    require(checkSchemaRuntime(f.database).retired == std::vector<std::string>{"20000101_000000"},
            "the daemon kept the retired version");
    close(client);
    finish(f);
}

void idleExit() {
    const Fixture f = makeFixture("life-idle", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "400"});
    require(client->welcome().idleTimeoutMs == 400, "welcome carries the idle timeout");
    const fs::path socket = okValue(transport::endpointFor(f.database), "endpoint").socket;
    std::this_thread::sleep_for(milliseconds(900));
    require(lockHeld(f.dir) && fs::exists(socket), "the daemon stays while a client is connected");
    close(client);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(20000)), "the daemon exits when idle");
    require(!fs::exists(f.dir / "daemon.json") && !fs::exists(socket), "the exit removed daemon.json and the socket");
    const std::string log = readFile(f.dir / "logs" / "daemon.log");
    require(log.find("draining: idle") != std::string::npos && log.find(" info exit") != std::string::npos, "the log records the idle exit");
    // The next connect starts a new daemon.
    auto next = connect(f.database);
    require(next->stats().launches == 1, "a later client starts a new daemon");
    close(next);
    finish(f);
}

// A start during a drain that waits for a write: the client launches no
// daemon that could serve, waits for the lock, then gets a new daemon.
void startDuringDrain() {
    const Fixture f = makeFixture("life-drain");
    auto keeper = connect(f.database);
    const std::string old = keeper->welcome().daemon.instanceId;
    Raw holder = Raw::open(f.database);
    Raw stopper = Raw::open(f.database);
    close(keeper);
    (void)holder.call("test.holdAfterCommit", {{"ms", 2500}});
    const std::string mut = hex32();
    const auto held = holder.request("rows.write", {{"mutationId", mut}}, saveWriteBody(f.timeline(), f.updatedAt(), "phase3", mut));
    std::this_thread::sleep_for(milliseconds(300));
    (void)stopper.call("daemon.stop");
    std::this_thread::sleep_for(milliseconds(200));
    const auto holderRecord = okValue(datastore::WriterLock::readHolder(f.dir), "readHolder");
    require(holderRecord.draining, "the holder record says draining");
    const auto started = Clock::now();
    auto late = connect(f.database);
    const auto waited = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(late->welcome().daemon.instanceId != old, "the late client gets a new daemon");
    require(waited >= 1500, "the late client waited for the drain, " + std::to_string(waited) + " ms");
    require(late->stats().launches == 1, "the waits during the drain are not counted as launches: " + std::to_string(late->stats().launches));
    // The write in flight settled and answered before the old daemon left.
    require(holder.response(held).ok(), "the write in phase 3 answered");
    require(Json::parse(text(load(*late, f.timeline()).payload)).at("markers").at(0).at("label") == "phase3", "the new daemon serves the write");
    close(late);
    finish(f);
}

void drainWithReadInFlight() {
    const Fixture f = makeFixture("life-drain-read");
    auto keeper = connect(f.database);
    (void)okValue(save(*keeper, f.timeline(), f.updatedAt(), "big", {}, Priority::Default, 1U << 20U), "big save");
    close(keeper);
    {
        auto again = connect(f.database);
        Raw reader = Raw::open(f.database);
        close(again);
        for (int i = 0; i < 20; ++i) (void)reader.request("documents.load", {{"kind", "timeline"}, {"id", f.timeline()}});
        Raw stopper = Raw::open(f.database);
        (void)stopper.call("daemon.stop");
        // Each read ends with its payload or with shutting_down, then goodbye.
        int answered = 0;
        bool goodbye = false;
        while (auto frame = reader.read(milliseconds(20000))) {
            if (frame->type == wire::FrameType::Response) ++answered;
            if (frame->type == wire::FrameType::Goodbye) goodbye = true;
        }
        require(answered == 20 && goodbye && reader.closed(), "every read is answered before goodbye, got " + std::to_string(answered));
    }
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "the daemon released the lock");
    const std::string log = readFile(f.dir / "logs" / "daemon.log");
    require(log.rfind(" info exit") != std::string::npos && log.rfind(" info exit") > log.rfind("draining: stop"), "the drain ended with a clean exit");
    finish(f);
}

// daemon.json is a diagnostic record: a copy of folder A's live record in
// folder B does not send B's client to A.
void copiedRecord() {
    const Fixture a = makeFixture("life-copy-a", 0);
    const Fixture b = makeFixture("life-copy-b", 0);
    auto clientA = connect(a.database);
    fs::copy_file(a.dir / "daemon.json", b.dir / "daemon.json");
    auto clientB = connect(b.database);
    require(clientB->welcome().database == b.database.string(), "folder B's client reaches a daemon of B");
    require(clientB->welcome().daemon.instanceId != clientA->welcome().daemon.instanceId, "folder B has its own daemon");
    close(clientA); close(clientB);
    finish(a);
    finish(b);
}

// Two database file names in one folder: the second is refused from the
// holder record, with no daemon.json.
void twoFilenamesOneFolder() {
    const Fixture f = makeFixture("life-two-names", 0);
    auto first = connect(f.database);
    fs::remove(f.dir / "daemon.json");
    auto second = Client::connect(options(f.dir / "second.sqlite3"));
    require(!second && second.error().code == Errc::Busy && second.error().subject == f.database.string(),
            "the second name is Busy with the served database as subject");
    require(!fs::exists(f.dir / "second.sqlite3"), "no second database was created");
    // With the daemon gone, the record alone decides for a daemon that starts.
    const auto pid = first->welcome().daemon.pid;
    close(first);
    require(first != nullptr && pid > 0, "the daemon ran");
    finish(f);
}

void twoSpellingsOneName() {
    const fs::path dir = freshDir("life-spelling");
    const auto rule = okValue(wire::caseRuleFor(dir), "caseRuleFor");
    if (rule != wire::CaseRule::Fold) {
        std::cout << "SKIP two-spellings: the volume compares names exactly" << std::endl;
        fs::remove_all(dir);
        return;
    }
    auto upper = connect(dir / "NodeTool-\xC3\x84.sqlite3");
    auto lower = connect(dir / "nodetool-\xC3\xA4.sqlite3");
    require(upper->welcome().daemon.instanceId == lower->welcome().daemon.instanceId, "two spellings of one name reach one daemon");
    require(lower->stats().launches == 0, "the second spelling launched nothing");
    close(upper); close(lower);
    stopDaemon(dir / "NodeTool-\xC3\x84.sqlite3");
    fs::remove_all(dir);
}

// A Node server holds the lock: the client reports ServerOwnsFolder, with the
// base URL only from a record that belongs to the holder and names this database.
void nodeHeldLock() {
    const Fixture f = makeFixture("life-node", 0);
    const std::string instance = hex32();
    auto got = okValue(datastore::WriterLock::acquire(f.dir, datastore::LockRecord{instance, "nodetool-server", "nodetool.sqlite3", false}), "acquire");
    auto* lock = std::get_if<datastore::WriterLock>(&got);
    require(lock != nullptr, "the test holds the lock as a Node server");
    const auto attempt = [&] {
        auto o = options(f.database);
        o.maxLaunches = 1;
        return Client::connect(o);
    };
    auto noRecord = attempt();
    require(!noRecord && noRecord.error().code == Errc::ServerOwnsFolder && noRecord.error().subject.empty(),
            "no record: ServerOwnsFolder with no URL: " + (noRecord ? std::string() : describe(noRecord.error())));
    const auto writeRecord = [&](const std::string& recordInstance) {
        std::ofstream(f.dir / "server.instance.json")
            << Json{{"baseUrl", "http://127.0.0.1:7777"}, {"instanceId", recordInstance}, {"dbPath", f.database.string()}, {"secret", "s"}}.dump();
    };
    writeRecord(hex32());  // the record of a crashed server
    auto stale = attempt();
    require(!stale && stale.error().code == Errc::ServerOwnsFolder && stale.error().subject.empty(), "a stale record gives no URL");
    writeRecord(instance);
    auto matching = attempt();
    require(!matching && matching.error().code == Errc::ServerOwnsFolder && matching.error().subject == "http://127.0.0.1:7777",
            "a matching record gives the base URL: " + (matching ? std::string() : describe(matching.error())));
    lock->release();
    finish(f);
}

// --- The migration helper (section 8) ---------------------------------------

// One started program that the case can stop. One owning thread. The
// destructor stops and reaps a child that still runs.
class Child {
public:
    explicit Child(const std::vector<std::string>& argv) {
#if defined(_WIN32)
        std::wstring commandLine;
        for (const auto& arg : argv) {
            if (!commandLine.empty()) commandLine += L" ";
            commandLine += transport::win::quoteArgument(wire::pathFromUtf8(arg).wstring());
        }
        STARTUPINFOW startup{};
        startup.cb = sizeof(startup);
        PROCESS_INFORMATION started{};
        require(CreateProcessW(nullptr, commandLine.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &startup, &started) != 0,
                "the child started");
        (void)CloseHandle(started.hThread);
        m_process = transport::win::Win(started.hProcess);
#else
        std::vector<std::string> owned = argv;
        std::vector<char*> args;
        for (auto& arg : owned) args.push_back(arg.data());
        args.push_back(nullptr);
        m_pid = ::fork();
        require(m_pid >= 0, "fork");
        if (m_pid == 0) {
            ::execv(args[0], args.data());
            ::_exit(127);
        }
#endif
    }
    Child(const Child&) = delete;
    Child& operator=(const Child&) = delete;
    ~Child() { (void)kill(); }

    // Ends the process at once, as a crash does, and reaps it. False: it had ended before.
    bool kill() {
#if defined(_WIN32)
        if (!m_process.valid()) return false;
        const bool ran = WaitForSingleObject(m_process.get(), 0) == WAIT_TIMEOUT;
        if (ran) (void)TerminateProcess(m_process.get(), 137);
        (void)WaitForSingleObject(m_process.get(), INFINITE);
        m_process.reset();
        return ran;
#else
        if (m_pid <= 0) return false;
        int status = 0;
        const bool ran = ::waitpid(m_pid, &status, WNOHANG) == 0;
        if (ran) {
            (void)::kill(m_pid, SIGKILL);
            while (::waitpid(m_pid, &status, 0) < 0 && errno == EINTR) {}
        }
        m_pid = -1;
        return ran;
#endif
    }

private:
#if defined(_WIN32)
    transport::win::Win m_process;
#else
    pid_t m_pid = -1;
#endif
};

// This process as the owner of `dir`, the way the daemon holds it while its helper runs.
datastore::WriterLock holdAsOwner(const fs::path& dir, const std::string& instance) {
    auto got = okValue(datastore::WriterLock::acquire(dir, datastore::LockRecord{instance, "nodetool-daemon", "nodetool.sqlite3", false}),
                       "acquire");
    auto* lock = std::get_if<datastore::WriterLock>(&got);
    require(lock != nullptr, "the test holds writer.lock");
    return std::move(*lock);
}

int runHelper(const fs::path& database, const std::string& instance) {
    return runProcess({NODETOOL_DAEMON_MIGRATE_BIN, "--database", database.string(), "--parent-locked", instance});
}

// Whether the row of _nodetool_migration_lock is set. False while the table does not exist.
bool migrationLockRowSet(const fs::path& database) {
    if (!fs::exists(database)) return false;
    sqlite3* db = nullptr;
    if (sqlite3_open_v2(database.string().c_str(), &db, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) {
        (void)sqlite3_close(db);
        return false;
    }
    sqlite3_stmt* statement = nullptr;
    bool set = false;
    if (sqlite3_prepare_v2(db, "SELECT locked_at FROM _nodetool_migration_lock WHERE id = 1", -1, &statement, nullptr) == SQLITE_OK &&
        sqlite3_step(statement) == SQLITE_ROW) {
        set = sqlite3_column_type(statement, 0) != SQLITE_NULL;
    }
    (void)sqlite3_finalize(statement);
    (void)sqlite3_close(db);
    return set;
}

// The helper runs only for the process that the holder record names as its
// parent, with that record's instance. It then migrates a fresh database.
void helperRefusesWithoutItsParentsLock() {
    const fs::path dir = freshDir("life-helper-refuse");
    const fs::path database = dir / "nodetool.sqlite3";
    const std::string instance = hex32();
    require(runHelper(database, instance) == 3, "no lock file: the helper refuses");
    {
        datastore::WriterLock lock = holdAsOwner(dir, instance);
        require(runHelper(database, hex32()) == 3, "another instance in --parent-locked: the helper refuses");
        require(runProcess({NODETOOL_DAEMON_MIGRATE_BIN, "--database", (dir / "other.sqlite3").string(), "--parent-locked", instance}) == 3,
                "another database than the record names: the helper refuses");
        require(!fs::exists(database) && !fs::exists(dir / "other.sqlite3"), "a refusal creates no database");
        require(runHelper(database, instance) == 0, "the parent holds the lock with this instance: the helper migrates");
        require(checkSchemaRuntime(database).state == server::SchemaState::Equal, "the helper migrated the fresh database");
        require(!migrationLockRowSet(database), "the helper released the migration lock row");
        lock.release();
    }
    // A daemon holds the lock, and this process is not that daemon: the instance alone is not enough.
    auto client = connect(database);
    require(runHelper(database, client->welcome().daemon.instanceId) == 3, "a process that is not the holder's child is refused");
    close(client);
    stopDaemon(database);
    fs::remove_all(dir);
}

// A helper that fails, and one that never ends: migration_failed, no daemon
// stays, and the lock is free. The hung helper is stopped at the time limit.
void helperFailureIsMigrationFailed() {
    for (const bool hang : {false, true}) {
        const fs::path dir = freshDir(hang ? "life-helper-hang" : "life-helper-fail");
        const fs::path database = dir / "nodetool.sqlite3";
        auto o = options(database, "1", {"--migrate-helper", hang ? NODETOOL_DAEMON_FAKE_MIGRATE_HANG : NODETOOL_DAEMON_FAKE_MIGRATE_FAIL,
                                         "--migrate-timeout-ms", "1500"});
        o.maxLaunches = 1;
        const auto started = Clock::now();
        auto client = Client::connect(o);
        const auto waited = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
        require(!client && client.error().subject == "migration_failed",
                std::string(hang ? "a hung" : "a failed") + " helper answers migration_failed: " +
                    (client ? std::string("connected") : describe(client.error())));
        if (hang) {
            require(waited >= 1400 && waited < 20000, "the daemon stopped the hung helper at its limit, after " + std::to_string(waited) + " ms");
            require(client.error().message.find("did not end") != std::string::npos, "the message names the time limit: " + client.error().message);
        } else {
            require(client.error().message.find("failing on purpose") != std::string::npos,
                    "the message carries the helper's output: " + client.error().message);
        }
        require(waitFor([&] { return !lockHeld(dir); }, milliseconds(10000)), "no daemon stays after a failed migration");
        require(!fs::exists(dir / "daemon.json") && !fs::exists(database), "no record and no database");
        // The real helper then serves the same folder: nothing falls back, and nothing is left behind.
        auto next = connect(database);
        require(checkSchemaRuntime(database).state == server::SchemaState::Equal, "a later start migrates through the real helper");
        close(next);
        stopDaemon(database);
        fs::remove_all(dir);
    }
}

// A helper killed in the middle of a migration leaves the row of
// _nodetool_migration_lock set. The MigrationRunner alone would wait 30 s for
// it and fail. The next helper runs under its parent's writer.lock, takes the
// row over at once, and the start succeeds within seconds.
void helperKilledMidMigration() {
    const fs::path dir = freshDir("life-helper-killed");
    const fs::path database = dir / "nodetool.sqlite3";
    bool killedInside = false;
    for (int attempt = 0; attempt < 5 && !killedInside; ++attempt) {
        std::error_code ec;
        for (const char* name : {"nodetool.sqlite3", "nodetool.sqlite3-wal", "nodetool.sqlite3-shm"}) fs::remove(dir / name, ec);
        const std::string instance = hex32();
        datastore::WriterLock lock = holdAsOwner(dir, instance);
        Child helper({NODETOOL_DAEMON_MIGRATE_BIN, "--database", database.string(), "--parent-locked", instance});
        const auto until = Clock::now() + milliseconds(60000);
        while (Clock::now() < until && !migrationLockRowSet(database)) std::this_thread::sleep_for(milliseconds(1));
        // Killed while it ran, and the row it set is still there.
        killedInside = helper.kill() && migrationLockRowSet(database);
        lock.release();
    }
    require(killedInside, "the helper was killed while it held the migration lock row");
    require(checkSchemaRuntime(database).state == server::SchemaState::Behind, "the killed helper left the database behind");
    const auto started = Clock::now();
    auto client = connect(database);
    const auto waited = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(waited < 20000, "the start after a killed helper does not wait for the lock row: " + std::to_string(waited) + " ms");
    require(checkSchemaRuntime(database).state == server::SchemaState::Equal, "the next helper finished the migration");
    require(!migrationLockRowSet(database), "the migration lock row is free again");
    std::cout << "start after a killed helper: " << waited << " ms" << std::endl;
    close(client);
    stopDaemon(database);
    fs::remove_all(dir);
}

#if defined(__linux__)
constexpr bool kLinux = true;
#else
constexpr bool kLinux = false;
#endif

// A daemon that a Node sidecar starts inherits every descriptor that lacks
// FD_CLOEXEC. serve closes each one above 2 except the status pipe, so a pipe
// of the starter ends while the daemon runs. Linux only: the launchers of
// macOS and Windows pass no descriptor but stdio and the status channel.
void inheritedDescriptors() {
#if defined(_WIN32)
    std::cout << "SKIP inherited-descriptors: Linux only" << std::endl;
#else
    if constexpr (!kLinux) {
        std::cout << "SKIP inherited-descriptors: Linux only, this platform's launchers pass only stdio and the status channel" << std::endl;
    } else {
        const Fixture f = makeFixture("life-inherited", 0);
        // No O_CLOEXEC: the daemon inherits all four ends.
        std::array<int, 2> leak{-1, -1};
        std::array<int, 2> channel{-1, -1};
        require(::pipe(leak.data()) == 0 && ::pipe(channel.data()) == 0, "pipe failed");
        const std::vector<std::string> args{NODETOOL_DAEMON_BIN, "serve", "--database", f.database.string(), "--status",
                                            std::to_string(channel[1])};
        std::vector<char*> argv;
        for (const auto& arg : args) argv.push_back(const_cast<char*>(arg.c_str()));  // NOLINT(cppcoreguidelines-pro-type-const-cast): execv signature
        argv.push_back(nullptr);
        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed");
        if (pid == 0) {
            const int devNull = ::open("/dev/null", O_RDWR);
            if (devNull >= 0) {
                (void)::dup2(devNull, 0);
                (void)::dup2(devNull, 1);
                (void)::dup2(devNull, 2);
            }
            ::execv(argv[0], argv.data());
            ::_exit(127);
        }
        ::close(leak[1]);
        ::close(channel[1]);
        // The status line arrives on the descriptor the daemon keeps.
        std::string line;
        const auto until = Clock::now() + std::chrono::seconds(30);
        while (line.find('\n') == std::string::npos && Clock::now() < until) {
            pollfd entry{channel[0], POLLIN, 0};
            if (::poll(&entry, 1, 100) <= 0) continue;
            std::array<char, 256> buffer{};
            const ssize_t n = ::read(channel[0], buffer.data(), buffer.size());
            if (n <= 0) break;
            line.append(buffer.data(), static_cast<std::size_t>(n));
        }
        // The read end of the other pipe ends only when no process holds its write end.
        pollfd entry{leak[0], POLLIN, 0};
        char byte = 0;
        const bool ended = ::poll(&entry, 1, 5000) == 1 && ::read(leak[0], &byte, 1) == 0;
        ::close(leak[0]);
        ::close(channel[0]);
        bool serves = false;
        if (line.find("\"serving\"") != std::string::npos) {
            auto client = connect(f.database);
            serves = status(*client).is_object();
            close(client);
        }
        finish(f);
        int code = 0;
        while (::waitpid(pid, &code, 0) < 0 && errno == EINTR) {}
        require(line.find("\"serving\"") != std::string::npos, "the daemon reports serving on the status descriptor: " + line);
        require(serves, "the daemon serves");
        require(ended, "the daemon closed the descriptor it inherited");
    }
#endif
}

// T13: An incompatible v1 client ({ min: 1, max: 1 }) receives goodbye { code: "incompatible" }
// (-> Errc::Unsupported) during the handshake BEFORE any write or request can run.
void incompatibleV1ClientRefused() {
    const Fixture f = makeFixture("life-v1-incompat", 1);
    auto v2 = connect(f.database);
    require(v2->welcome().protocol == 2U, "v2 daemon welcomes on protocol 2");

    wire::Hello v1Hello;
    v1Hello.protocol = {1, 1};
    v1Hello.client = {"old-v1-client", "0.1.0", static_cast<std::int64_t>(transport::selfPid()), "0.1.0"};
    v1Hello.database = f.database.string();
    v1Hello.instance = hex32();
    v1Hello.userId = "1";
    v1Hello.app.name = "old-v1-client";
    auto [raw, first] = Raw::openWith(f.database, v1Hello);
    require(first.type == wire::FrameType::Goodbye, "v1 client gets goodbye before welcome: " + first.header.dump());
    const auto bye = okValue(wire::parseGoodbye(first.header), "parse goodbye");
    require(bye.error.has_value() && bye.error->code == wire::ErrorCode::Incompatible,
            "v1 goodbye carries incompatible error code: " + first.header.dump());
    require(wire::toCoreError(*bye.error).code == Errc::Unsupported, "incompatible maps to Errc::Unsupported");
    require(bye.error->data.is_object() && bye.error->data.at("daemon").at("min") == 2 &&
                bye.error->data.at("daemon").at("max") == 2,
            "incompatible error advertises daemon v2 range: " + bye.error->data.dump());
    // Connection closes immediately; no write ran.
    while (raw.read(milliseconds(2000))) {}
    require(raw.closed(), "v1 connection closed after goodbye");
    require(Json::parse(text(load(*v2, f.timeline()).payload)).at("updatedAt") == f.updatedAt(), "no write occurred");
    close(v2);
    finish(f);
}

// T13 / section 6.5: retire upgrade handoff.
// 1. Older or equal successorVersion is refused with goodbye { code: "incompatible" } and daemon stays alive.
// 2. Newer successorVersion drains the daemon, sends goodbye { reason: "upgrade" } to other clients,
//    keeps the retiring connection open until writer.lock is released, then closes it (EOF) so a
//    successor daemon can start immediately on the same database.
void retireUpgradeHandoff() {
    const Fixture f = makeFixture("life-retire-upgrade", 1);
    auto keeper = connect(f.database);
    require(keeper->welcome().daemon.version == "0.2.2", "T13-1: v2 daemon reports version 0.2.2: " + keeper->welcome().daemon.version);
    const std::string firstInstance = keeper->welcome().daemon.instanceId;
    Raw watcher = Raw::open(f.database);
    close(keeper);

    const auto sendFrame = [](transport::Fd& fd, const wire::Frame& frame) {
        const auto enc = wire::encodeFrame(frame, wire::FrameBounds::beforeWelcome());
        require(enc.has_value(), "encode retire frame");
        std::size_t off = 0;
        const auto& bytes = enc.value();
        while (off < bytes.size()) {
            const std::ptrdiff_t n = transport::sendSome(fd.get(), std::span(bytes).subspan(off));
            if (n > 0) {
                off += static_cast<std::size_t>(n);
            } else {
                require(n != transport::kIoBroken, "send retire broken");
                std::this_thread::sleep_for(milliseconds(5));
            }
        }
    };

    // 1. Older, equal, incomplete-core, leading-zero, and malformed successorVersions
    //    must be refused with incompatible; daemon stays alive (T13-1 / ASTRA2-17).
    for (const std::string badVer : {"0.0.1", "0.1.0", "0.2.1", "0.2.1+build.9", "0.2.1-rc.10", "0.2.2",
                                     "0.2.2+build.9", "0.2.2-rc.10", "1.2", "1", "01.0.0", "0.3.0-", "0.3.0+",
                                     " 0.3.0", "0.3.0 "}) {
        const auto ep = okValue(transport::endpointFor(f.database), "endpoint");
        auto fd = okValue(transport::connectEndpoint(ep), "connectEndpoint");
        sendFrame(fd, wire::Frame{wire::FrameType::Retire, wire::toJson(wire::Retire{"upgrade", badVer}), {}});
        wire::FrameDecoder dec(wire::FrameBounds::beforeWelcome());
        std::optional<wire::Frame> reply;
        const auto deadline = Clock::now() + milliseconds(5000);
        while (!reply && Clock::now() < deadline) {
            std::array<std::byte, 4096> buf{};
            const std::ptrdiff_t n = transport::recvSome(fd.get(), buf);
            if (n > 0) {
                auto frames = dec.feed(std::span(buf.data(), static_cast<std::size_t>(n)));
                require(frames.has_value(), "decode goodbye frame");
                if (!frames.value().empty()) reply = std::move(frames.value().front());
            } else if (n == 0 || n == transport::kIoBroken) {
                break;
            } else {
                std::this_thread::sleep_for(milliseconds(10));
            }
        }
        require(reply.has_value() && reply->type == wire::FrameType::Goodbye,
                "retire(" + badVer + ") answered goodbye");
        const auto bye = okValue(wire::parseGoodbye(reply->header), "parse goodbye");
        require(bye.error.has_value() && bye.error->code == wire::ErrorCode::Incompatible,
                "retire(" + badVer + ") refused with incompatible: " + reply->header.dump());
    }
    // Daemon is still alive and serving watcher.
    require(watcher.call("daemon.status").at("instanceId") == firstInstance, "daemon still alive after refused retires");

    // 2. Newer successorVersion ("0.3.0") retires the daemon cleanly.
    const auto ep = okValue(transport::endpointFor(f.database), "endpoint");
    auto retiringFd = okValue(transport::connectEndpoint(ep), "connectEndpoint for retire");
    sendFrame(retiringFd, wire::Frame{wire::FrameType::Retire, wire::toJson(wire::Retire{"upgrade", "0.3.0"}), {}});

    // Other client receives goodbye { reason: "upgrade", successorVersion: "0.3.0" }.
    bool sawUpgradeGoodbye = false;
    while (auto frame = watcher.read(milliseconds(15000))) {
        if (frame->type == wire::FrameType::Goodbye) {
            const auto bye = okValue(wire::parseGoodbye(frame->header), "parse watcher goodbye");
            sawUpgradeGoodbye = bye.reason == std::optional<std::string>("upgrade") &&
                                bye.successorVersion == std::optional<std::string>("0.3.0");
        }
    }
    require(sawUpgradeGoodbye && watcher.closed(), "other client received goodbye { reason: upgrade, successorVersion: 0.3.0 }");

    // Retiring connection receives clean EOF only AFTER writer.lock is released.
    bool sawEof = false;
    const auto eofDeadline = Clock::now() + milliseconds(20000);
    while (Clock::now() < eofDeadline) {
        std::array<std::byte, 256> buf{};
        const std::ptrdiff_t n = transport::recvSome(retiringFd.get(), buf);
        if (n == 0 || n == transport::kIoBroken) {
            sawEof = true;
            break;
        }
        std::this_thread::sleep_for(milliseconds(10));
    }
    require(sawEof, "retiring connection received EOF");
    require(!lockHeld(f.dir), "writer.lock is already free when retiring connection sees EOF");
    retiringFd.reset();

    // Successor v2 daemon starts cleanly on the same database and serves requests.
    auto successor = connect(f.database);
    require(successor->welcome().protocol == 2U, "successor serves protocol 2");
    require(successor->welcome().daemon.instanceId != firstInstance, "successor has new instanceId");
    require(Json::parse(text(load(*successor, f.timeline()).payload)).at("id") == f.timeline(), "successor serves reads");
    close(successor);
    finish(f);
}

// ASTRA2-1: daemon.stop RPC and `nodetool-daemon stop` CLI enforce optional
// expectedInstanceId and expectedPid so an updater cannot stop a replacement daemon.
void instanceBoundDaemonStop() {
    const Fixture f = makeFixture("life-bound-stop", 0);
    auto live = connect(f.database);
    const std::string liveInstance = live->welcome().daemon.instanceId;
    const std::int64_t livePid = live->welcome().daemon.pid;
    require(!liveInstance.empty() && livePid > 0, "live daemon has valid instanceId and pid");
    const std::string wrongInstance = hex32();
    const std::int64_t wrongPid = livePid + 1;

    // 1. RPC mismatches must refuse with Errc::Conflict and leave daemon serving.
    for (const Json& badParams : std::vector<Json>{
             Json{{"expectedInstanceId", wrongInstance}},
             Json{{"expectedPid", wrongPid}},
             Json{{"expectedInstanceId", liveInstance}, {"expectedPid", wrongPid}},
             Json{{"expectedInstanceId", wrongInstance}, {"expectedPid", livePid}},
         }) {
        const auto res = live->call("daemon.stop", badParams).wait();
        require(!res && res.error().code == Errc::Conflict,
                "mismatched daemon.stop must return Conflict for " + badParams.dump() + ", got: " +
                    (res ? std::string("ok") : describe(res.error())));
        require(status(*live).at("instanceId") == liveInstance, "daemon stayed alive after mismatched stop");
    }

    // 2. Invalid parameter shapes must refuse with Errc::Invalid and leave daemon serving.
    for (const Json& invalidParams : std::vector<Json>{
             Json{{"expectedInstanceId", ""}},
             Json{{"expectedInstanceId", 123}},
             Json{{"expectedPid", 0}},
             Json{{"expectedPid", -5}},
             Json{{"expectedPid", "123"}},
         }) {
        const auto res = live->call("daemon.stop", invalidParams).wait();
        require(!res && res.error().code == Errc::Invalid,
                "invalid daemon.stop params must return Invalid for " + invalidParams.dump() + ", got: " +
                    (res ? std::string("ok") : describe(res.error())));
        require(status(*live).at("instanceId") == liveInstance, "daemon stayed alive after invalid stop params");
    }

    // 3. CLI `nodetool-daemon stop --expected-instance-id / --expected-pid`: mismatches exit non-zero & keep daemon alive.
    const int cliWrongId = runProcess(
        {NODETOOL_DAEMON_BIN, "stop", "--database", f.database.string(), "--expected-instance-id", wrongInstance,
         "--expected-pid", std::to_string(livePid)});
    require(cliWrongId != 0, "CLI stop with wrong expected-instance-id must fail");
    require(status(*live).at("instanceId") == liveInstance, "daemon stayed alive after CLI wrong expected-instance-id");

    const int cliWrongPid = runProcess(
        {NODETOOL_DAEMON_BIN, "stop", "--database", f.database.string(), "--expected-instance-id", liveInstance,
         "--expected-pid", std::to_string(wrongPid)});
    require(cliWrongPid != 0, "CLI stop with wrong expected-pid must fail");
    require(status(*live).at("instanceId") == liveInstance, "daemon stayed alive after CLI wrong expected-pid");

    // 4. Matching CLI stop shuts down the exact verified daemon cleanly.
    const int cliMatch = runProcess(
        {NODETOOL_DAEMON_BIN, "stop", "--database", f.database.string(), "--expected-instance-id", liveInstance,
         "--expected-pid", std::to_string(livePid)});
    require(cliMatch == 0, "CLI stop with matching expected-instance-id and expected-pid must succeed");
    close(live);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)),
            "daemon drained and released writer.lock after matching bound stop");
    finish(f);
}

// ASTRA2-7: SchedulerSupervisor validates the complete trigger runtime unit
// (absolute executable runner + own-unit guest or explicit validated NODETOOL_GUEST_BUNDLE
// + sibling <stem>.assets/ directory) and rejects relative/whitespace/incomplete installations.
void schedulerTriggerUnitValidation() {
    const fs::path root = freshDir("life-astra2-7-trigger-unit");

    struct EnvGuard {
        std::vector<std::pair<std::string, std::optional<std::string>>> saved;
        ~EnvGuard() {
            for (auto it = saved.rbegin(); it != saved.rend(); ++it) {
                if (it->second.has_value()) setEnv(it->first.c_str(), *it->second);
                else unsetEnv(it->first.c_str());
            }
        }
        void record(const char* name) {
            const char* prev = std::getenv(name);  // NOLINT(concurrency-mt-unsafe): test thread
            saved.emplace_back(name, prev != nullptr ? std::optional<std::string>(prev) : std::nullopt);
        }
        void clear(const char* name) {
            record(name);
            unsetEnv(name);
        }
        void put(const char* name, const std::string& value) {
            record(name);
            setEnv(name, value);
        }
    } guard;

    guard.clear("NODETOOL_SCHEDULER_PATH");
    guard.clear("NODETOOL_GRAPH_RUNNER_PATH");
    guard.clear("NODETOOL_GRAPH_RUNNER");
    guard.clear("NODETOOL_GUEST_BUNDLE");

    const auto makeExec = [](const fs::path& p) {
        fs::create_directories(p.parent_path());
        std::ofstream(p, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
#if !defined(_WIN32)
        fs::permissions(p, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
#endif
    };

    const fs::path fakeSched = root / "sched" / "nodetool-scheduler";
    makeExec(fakeSched);

    // 1. Complete own-unit installation: runner + guest.bin + guest.assets/ succeeds.
    const fs::path completeDir = root / "complete";
    const fs::path completeRunner = completeDir / "nodetool-graph-runner";
    makeExec(completeRunner);
    {
        std::ofstream(completeDir / "guest.bin", std::ios::binary | std::ios::trunc) << "guest";
    }
    // Missing guest.assets/ MUST be rejected!
    require(server::SchedulerSupervisor::discoverGuestBundle(completeRunner).empty(),
            "ASTRA2-7: guest.bin without sibling guest.assets/ must be rejected");
    {
        server::SchedulerSupervisor::Options opts;
        opts.database = root / "nodetool.sqlite3";
        opts.schedulerPath = fakeSched;
        opts.graphRunner = completeRunner;
        const auto created = server::SchedulerSupervisor::create(opts);
        require(!created.has_value(), "ASTRA2-7: SchedulerSupervisor::create must reject missing guest.assets/");
    }

    // Adding guest.assets/ completes the unit and succeeds.
    fs::create_directories(completeDir / "guest.assets");
    require(!server::SchedulerSupervisor::discoverGuestBundle(completeRunner).empty(),
            "ASTRA2-7: guest.bin with sibling guest.assets/ must succeed");
    {
        server::SchedulerSupervisor::Options opts;
        opts.database = root / "nodetool.sqlite3";
        opts.schedulerPath = fakeSched;
        opts.graphRunner = completeRunner;
        auto created = server::SchedulerSupervisor::create(opts);
        require(created.has_value(), "ASTRA2-7: SchedulerSupervisor::create accepts complete unit");
        (void)created.value()->shutdown(Clock::now() + std::chrono::seconds(2));
    }

    // 2. Relative and whitespace-padded runner/guest overrides MUST be rejected even when CWD has a complete unit.
    struct CwdGuard {
        fs::path prev = fs::current_path();
        bool active = true;
        void restore() {
            if (!active) return;
            active = false;
            std::error_code ec;
            fs::current_path(prev, ec);
        }
        ~CwdGuard() { restore(); }
    } cwdGuard;
    fs::current_path(completeDir);

    require(server::SchedulerSupervisor::discoverGraphRunner("./nodetool-graph-runner").empty(),
            "ASTRA2-7: relative explicit graphRunner must be rejected");
    require(server::SchedulerSupervisor::discoverGraphRunner(" " + completeRunner.string()).empty(),
            "ASTRA2-7: whitespace-padded explicit graphRunner must be rejected");
    guard.put("NODETOOL_GRAPH_RUNNER_PATH", "./nodetool-graph-runner");
    require(server::SchedulerSupervisor::discoverGraphRunner().empty(),
            "ASTRA2-7: relative NODETOOL_GRAPH_RUNNER_PATH must be rejected");
    guard.put("NODETOOL_GRAPH_RUNNER_PATH", completeRunner.string() + " ");
    require(server::SchedulerSupervisor::discoverGraphRunner().empty(),
            "ASTRA2-7: whitespace-padded NODETOOL_GRAPH_RUNNER_PATH must be rejected");
    guard.clear("NODETOOL_GRAPH_RUNNER_PATH");

    // 3. Unrelated sibling/parent dev tree guest (../graph-runner/guest.js + guest.assets/) MUST NOT pair with custom runner.
    const fs::path unrelatedRoot = root / "unrelated";
    const fs::path customRunner = unrelatedRoot / "custom" / "nodetool-graph-runner";
    makeExec(customRunner);
    fs::create_directories(unrelatedRoot / "graph-runner" / "guest.assets");
    {
        std::ofstream(unrelatedRoot / "graph-runner" / "guest.js", std::ios::binary | std::ios::trunc) << "// unrelated";
    }
    require(server::SchedulerSupervisor::discoverGuestBundle(customRunner).empty(),
            "ASTRA2-7: custom runner must not pair with unrelated ../graph-runner/guest.js");

    // 4. Independent guest works ONLY via explicit validated absolute NODETOOL_GUEST_BUNDLE with <stem>.assets/.
    const fs::path overrideDir = root / "override-guest";
    fs::create_directories(overrideDir);
    const fs::path overrideBundle = overrideDir / "custom.bin";
    {
        std::ofstream(overrideBundle, std::ios::binary | std::ios::trunc) << "guest";
    }
    guard.put("NODETOOL_GUEST_BUNDLE", "./guest.bin");
    require(server::SchedulerSupervisor::discoverGuestBundle(customRunner).empty(),
            "ASTRA2-7: relative NODETOOL_GUEST_BUNDLE must be rejected");
    guard.put("NODETOOL_GUEST_BUNDLE", " " + overrideBundle.string());
    require(server::SchedulerSupervisor::discoverGuestBundle(customRunner).empty(),
            "ASTRA2-7: whitespace-padded NODETOOL_GUEST_BUNDLE must be rejected");
    guard.put("NODETOOL_GUEST_BUNDLE", overrideBundle.string());
    require(server::SchedulerSupervisor::discoverGuestBundle(customRunner).empty(),
            "ASTRA2-7: NODETOOL_GUEST_BUNDLE without custom.assets/ must be rejected");
    fs::create_directories(overrideDir / "custom.assets");
    require(!server::SchedulerSupervisor::discoverGuestBundle(customRunner).empty(),
            "ASTRA2-7: validated absolute NODETOOL_GUEST_BUNDLE with custom.assets/ succeeds");

    guard.clear("NODETOOL_GUEST_BUNDLE");
    cwdGuard.restore();
    fs::remove_all(root);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"eight-clients-fresh-database", eightClientsFreshDatabase},
                                 {"concurrent-starts-behind-database", concurrentStartsBehindDatabase},
                                 {"concurrent-starts-incompatible-database", concurrentStartsIncompatibleDatabase},
                                 {"starts-with-retired-version", startsWithRetiredVersion},
                                 {"idle-exit", idleExit}, {"start-during-drain", startDuringDrain},
                                 {"drain-with-read-in-flight", drainWithReadInFlight}, {"copied-record", copiedRecord},
                                 {"two-filenames-one-folder", twoFilenamesOneFolder}, {"two-spellings-one-name", twoSpellingsOneName},
                                 {"node-held-lock", nodeHeldLock},
                                 {"helper-refuses-without-its-parents-lock", helperRefusesWithoutItsParentsLock},
                                 {"helper-failure-is-migration-failed", helperFailureIsMigrationFailed},
                                 {"helper-killed-mid-migration", helperKilledMidMigration},
                                 {"inherited-descriptors", inheritedDescriptors},
                                 {"incompatible-v1-client-refused", incompatibleV1ClientRefused},
                                 {"retire-upgrade-handoff", retireUpgradeHandoff},
                                 {"instance-bound-daemon-stop", instanceBoundDaemonStop},
                                 {"scheduler-trigger-unit-validation", schedulerTriggerUnitValidation}});
} catch (...) {
    return EXIT_FAILURE;
}
