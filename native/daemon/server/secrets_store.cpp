#include "secrets_store.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nodetool/secrets/crypto.h>

#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <condition_variable>
#include <cstdlib>
#include <ctime>
#include <deque>
#include <map>
#include <mutex>
#include <string_view>
#include <thread>
#include <utility>

namespace nodetool::daemon::server {
namespace {

using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

// Owns one SQLite connection and closes it.
struct DbClose {
    void operator()(sqlite3* db) const noexcept { (void)sqlite3_close(db); }
};
using Db = std::unique_ptr<sqlite3, DbClose>;

// Owns one prepared statement and finalizes it.
struct StatementFinalize {
    void operator()(sqlite3_stmt* statement) const noexcept { (void)sqlite3_finalize(statement); }
};
using Statement = std::unique_ptr<sqlite3_stmt, StatementFinalize>;

Result<Db> openDb(const std::filesystem::path& database, bool readOnly) {
    sqlite3* raw = nullptr;
    const unsigned mode = readOnly ? unsigned{SQLITE_OPEN_READONLY} : unsigned{SQLITE_OPEN_READWRITE};
    const int flags = static_cast<int>(mode | unsigned{SQLITE_OPEN_NOMUTEX});
    const int rc = sqlite3_open_v2(wire::pathUtf8(database).c_str(), &raw, flags, nullptr);
    Db db(raw);
    if (rc != SQLITE_OK) return Error{Errc::Internal, "cannot open the secrets connection", {}};
    (void)sqlite3_busy_timeout(db.get(), 5000);
    if (readOnly) {
        (void)sqlite3_exec(db.get(), "PRAGMA query_only = ON", nullptr, nullptr, nullptr);
    } else {
        (void)sqlite3_exec(db.get(), "PRAGMA journal_mode = WAL", nullptr, nullptr, nullptr);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        // NOLINTNEXTLINE(concurrency-mt-unsafe): test-only env hook set before daemon startup
        const char* syncMode = std::getenv("NODETOOL_DAEMON_TEST_SYNC_MODE");
        if (syncMode != nullptr && std::string_view(syncMode) == "off") {
            (void)sqlite3_exec(db.get(), "PRAGMA synchronous = OFF", nullptr, nullptr, nullptr);
            return db;
        }
#endif
        (void)sqlite3_exec(db.get(), "PRAGMA synchronous = FULL", nullptr, nullptr, nullptr);
#if defined(__APPLE__)
        (void)sqlite3_exec(db.get(), "PRAGMA fullfsync = ON", nullptr, nullptr, nullptr);
#endif
    }
    return db;
}

SecretReply refusal(ErrorCode code, std::string message, Json data = nullptr) {
    return {nullptr, WireError::make(code, std::move(message), std::move(data))};
}

SecretReply sqlRefusal(sqlite3* db, int rc) {
    if (rc == SQLITE_BUSY || rc == SQLITE_LOCKED) return refusal(ErrorCode::Busy, "the database stayed busy");
    if (rc == SQLITE_INTERRUPT) return refusal(ErrorCode::ShuttingDown, "the daemon is shutting down");
    // The message names the statement and the table, never a bound value.
    return refusal(ErrorCode::Internal, std::string("the secrets table failed: ") + sqlite3_errmsg(db));
}

Result<Statement> prepare(sqlite3* db, const char* sql, std::initializer_list<std::string_view> values) {
    sqlite3_stmt* raw = nullptr;
    const int rc = sqlite3_prepare_v2(db, sql, -1, &raw, nullptr);
    Statement statement(raw);
    if (rc != SQLITE_OK) return Error{Errc::Internal, {}, std::to_string(rc)};
    int index = 1;
    for (const std::string_view value : values) {
        // SQLITE_TRANSIENT: the statement keeps its own copy.
        (void)sqlite3_bind_text(statement.get(), index++, value.data(), static_cast<int>(value.size()), SQLITE_TRANSIENT);
    }
    return statement;
}

std::string columnText(sqlite3_stmt* statement, int column) {
    const unsigned char* text = sqlite3_column_text(statement, column);
    const int size = sqlite3_column_bytes(statement, column);
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
    return text != nullptr ? std::string(reinterpret_cast<const char*>(text), static_cast<std::size_t>(size)) : std::string();
}

// The form of Date.toISOString(), which Node writes to created_at and updated_at.
std::string isoNow() {
    const auto now = std::chrono::system_clock::now();
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count();
    const std::time_t seconds = static_cast<std::time_t>(ms / 1000);
    std::tm utc{};
#if defined(_WIN32)
    (void)gmtime_s(&utc, &seconds);
#else
    (void)gmtime_r(&seconds, &utc);
#endif
    std::array<char, 32> buffer{};
    const std::size_t n = std::strftime(buffer.data(), buffer.size(), "%Y-%m-%dT%H:%M:%S", &utc);
    std::string out(buffer.data(), n);
    const std::string millis = std::to_string(ms % 1000);
    return out + "." + std::string(3 - millis.size(), '0') + millis + "Z";
}

struct Job {
    bool deriveOnly = false;
    SecretOp op;
    SecretDone done;
    std::function<void(std::optional<WireError>)> deriveDone;
};

} // namespace

struct SecretStore::State {
    explicit State(SecretStoreOptions o) : options(std::move(o)) {}

    const SecretStoreOptions options;  // keyStore is called by the loader thread only

    std::mutex mutex;
    std::condition_variable wake;     // a job arrived or the store stops
    std::condition_variable exited;   // a thread ended
    // All guarded by mutex.
    std::deque<Job> reads;
    std::deque<Job> writes;
    bool stopping = false;
    unsigned running = 0;  // threads that have not ended, the loader included
    enum class Key : std::uint8_t { NotStarted, Loading, Ready, Failed } keyState = Key::NotStarted;
    std::string masterKey;                                   // immutable once keyState is Ready
    Error keyError;                                          // immutable once keyState is Failed
    std::vector<std::function<void(Result<void>)>> keyWaiters;
    std::map<std::string, secrets::DerivedKey> derived;      // by user id
    std::vector<sqlite3*> connections;                       // for sqlite3_interrupt, each owned by its thread

    std::jthread loader;                // started by the first loadKey, under mutex

    // The key of `userId`, or the refusal for a job that needs it.
    std::optional<SecretReply> keyFor(const std::string& userId, secrets::DerivedKey& out) {
        std::string master;
        {
            const std::lock_guard lock(mutex);
            if (keyState == Key::Failed) return refusal(ErrorCode::Unavailable, keyError.message);
            if (keyState != Key::Ready) return refusal(ErrorCode::Unavailable, "the master key is not loaded");
            if (const auto it = derived.find(userId); it != derived.end()) {
                out = it->second;
                return std::nullopt;
            }
            master = masterKey;
        }
        // 100000 rounds: outside the mutex.
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (options.onBeforeDerive) options.onBeforeDerive(userId);
#endif
        const auto key = secrets::deriveKey(master, userId);
        if (!key) return refusal(ErrorCode::Internal, "the key derivation failed");
        out = *key;
        const std::lock_guard lock(mutex);
        derived.emplace(userId, *key);
        return std::nullopt;
    }

    SecretReply list(sqlite3* db, const SecretOp& op) {
        auto statement = prepare(db, "SELECT key FROM nodetool_secrets WHERE user_id = ?1 ORDER BY key", {op.userId});
        if (!statement) return sqlRefusal(db, sqlite3_errcode(db));
        Json names = Json::array();
        int rc = SQLITE_ROW;
        while ((rc = sqlite3_step(statement.value().get())) == SQLITE_ROW) {
            names.push_back({{"name", columnText(statement.value().get(), 0)}, {"configured", true}});
        }
        if (rc != SQLITE_DONE) return sqlRefusal(db, rc);
        return {Json{{"secrets", std::move(names)}}, std::nullopt};
    }

    SecretReply get(sqlite3* db, const SecretOp& op) {
        auto statement = prepare(db, "SELECT encrypted_value FROM nodetool_secrets WHERE user_id = ?1 AND key = ?2", {op.userId, op.name});
        if (!statement) return sqlRefusal(db, sqlite3_errcode(db));
        const int rc = sqlite3_step(statement.value().get());
        if (rc == SQLITE_DONE) return {Json{{"value", nullptr}}, std::nullopt};
        if (rc != SQLITE_ROW) return sqlRefusal(db, rc);
        const std::string stored = columnText(statement.value().get(), 0);
        secrets::DerivedKey key{};
        if (auto refused = keyFor(op.userId, key)) return std::move(*refused);
        auto value = secrets::decryptStored(key, stored);
        if (!value) return refusal(ErrorCode::Corrupt, "the stored value of " + op.name + " does not decrypt with the master key");
        return {Json{{"value", std::move(*value)}}, std::nullopt};
    }

    SecretReply set(sqlite3* db, const SecretOp& op) {
        secrets::DerivedKey key{};
        if (auto refused = keyFor(op.userId, key)) return std::move(*refused);
        const auto token = secrets::encryptFernet(key, op.value);
        if (!token) return refusal(ErrorCode::Internal, "the encryption failed");
        const std::string now = isoNow();
        if (op.ifAbsent) {
            auto statement = prepare(db,
                "INSERT INTO nodetool_secrets (id, user_id, key, encrypted_value, description, created_at, updated_at) "
                "VALUES (?1, ?2, ?3, ?4, '', ?5, ?5) "
                "ON CONFLICT(user_id, key) DO NOTHING",
                {transport::randomHex32(), op.userId, op.name, *token, now});
            if (!statement) return sqlRefusal(db, sqlite3_errcode(db));
            const int rc = sqlite3_step(statement.value().get());
            if (rc != SQLITE_DONE) return sqlRefusal(db, rc);
            return {Json{{"created", sqlite3_changes(db) > 0}}, std::nullopt};
        }
        // Secret.upsert: a new row gets an id and both times, an old row keeps its id and created_at.
        auto statement = prepare(db,
            "INSERT INTO nodetool_secrets (id, user_id, key, encrypted_value, description, created_at, updated_at) "
            "VALUES (?1, ?2, ?3, ?4, '', ?5, ?5) "
            "ON CONFLICT(user_id, key) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = excluded.updated_at",
            {transport::randomHex32(), op.userId, op.name, *token, now});
        if (!statement) return sqlRefusal(db, sqlite3_errcode(db));
        const int rc = sqlite3_step(statement.value().get());
        if (rc != SQLITE_DONE) return sqlRefusal(db, rc);
        return {Json::object(), std::nullopt};
    }

    SecretReply remove(sqlite3* db, const SecretOp& op) {
        auto statement = prepare(db, "DELETE FROM nodetool_secrets WHERE user_id = ?1 AND key = ?2", {op.userId, op.name});
        if (!statement) return sqlRefusal(db, sqlite3_errcode(db));
        const int rc = sqlite3_step(statement.value().get());
        if (rc != SQLITE_DONE) return sqlRefusal(db, rc);
        if (sqlite3_changes(db) == 0) return refusal(ErrorCode::NotFound, "no secret is stored for " + op.name);
        return {Json::object(), std::nullopt};
    }

    SecretReply run(sqlite3* db, const SecretOp& op) {
        switch (op.kind) {
        case SecretOp::Kind::List: return list(db, op);
        case SecretOp::Kind::Get: return get(db, op);
        case SecretOp::Kind::Set: return set(db, op);
        case SecretOp::Kind::Remove: return remove(db, op);
        }
        return refusal(ErrorCode::Internal, "unknown secret operation");
    }

    // The loop of one worker over one queue. `db` belongs to this thread.
    void work(Db db, std::deque<Job> State::* queue, std::chrono::milliseconds delay) {
        while (true) {
            Job job;
            {
                std::unique_lock lock(mutex);
                wake.wait(lock, [&] { return stopping || !(this->*queue).empty(); });
                if (stopping) break;
                job = std::move((this->*queue).front());
                (this->*queue).pop_front();
            }
            if (job.deriveOnly) {
                secrets::DerivedKey key{};
                auto refused = keyFor(job.op.userId, key);
                job.deriveDone(refused ? std::move(refused->error) : std::nullopt);
                continue;
            }
            if (delay.count() > 0) std::this_thread::sleep_for(delay);
            SecretReply reply = run(db.get(), job.op);
            job.done(std::move(reply));
        }
        {
            const std::lock_guard lock(mutex);
            std::erase(connections, db.get());
        }
        db.reset();
        const std::lock_guard lock(mutex);
        --running;
        exited.notify_all();
    }

    void submit(std::deque<Job> State::* queue, SecretOp op, SecretDone done) {
        {
            const std::lock_guard lock(mutex);
            if (!stopping) {
                Job job;
                job.op = std::move(op);
                job.done = std::move(done);
                (this->*queue).push_back(std::move(job));
                done = nullptr;
            }
        }
        if (done) {
            done(refusal(ErrorCode::ShuttingDown, "the daemon is shutting down"));
            return;
        }
        wake.notify_all();
    }
};

SecretStore::SecretStore(std::shared_ptr<State> state) : m_state(std::move(state)) {}

Result<std::unique_ptr<SecretStore>> SecretStore::open(SecretStoreOptions options) {
    const unsigned defaultReaders = std::clamp(std::thread::hardware_concurrency() / 2U, 4U, 8U);
    const unsigned readers = options.readThreads == 0 ? defaultReaders : std::clamp(options.readThreads, 1U, 8U);
    std::vector<Db> connections;
    auto writer = openDb(options.database, false);
    if (!writer) return writer.error();
    connections.push_back(std::move(writer).value());
    for (unsigned i = 0; i < readers; ++i) {
        auto reader = openDb(options.database, true);
        if (!reader) return reader.error();
        connections.push_back(std::move(reader).value());
    }
    // Shared with the threads below.
    auto state = std::make_shared<State>(std::move(options));
    std::vector<std::jthread> workers;
    workers.reserve(connections.size());
    // Declared after `workers` so if spawning a worker or allocating SecretStore throws,
    // unwinding signals `stopping` and wakes already-started workers BEFORE local `workers`
    // joins them on the opening thread (ASTRA-R3-CORE-17).
    // Thread affinity: opening thread only; signals worker threads via State::mutex and wake.
    struct StartGuard {
        // Shared with spawned worker threads so unwind can signal stopping before joining them (Rule 1).
        std::shared_ptr<State> st;
        bool armed = true;
        StartGuard(std::shared_ptr<State> s, bool a) : st(std::move(s)), armed(a) {}
        StartGuard(const StartGuard&) = delete;
        StartGuard& operator=(const StartGuard&) = delete;
        ~StartGuard() {
            if (!armed || !st) return;
            {
                const std::lock_guard guard(st->mutex);
                st->stopping = true;
            }
            st->wake.notify_all();
        }
    } startGuard{state, true};

    for (std::size_t i = 0; i < connections.size(); ++i) {
        sqlite3* rawConn = connections[i].get();
        {
            const std::lock_guard lock(state->mutex);
            state->connections.push_back(rawConn);
            ++state->running;
        }
        const bool write = i == 0;
        try {
            workers.emplace_back([state, db = std::move(connections[i]), write]() mutable {
                state->work(std::move(db), write ? &State::writes : &State::reads,
                            write ? std::chrono::milliseconds(0) : state->options.readDelay);
            });
        } catch (...) {
            const std::lock_guard lock(state->mutex);
            std::erase(state->connections, rawConn);
            --state->running;
            throw;
        }
    }
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (state->options.onBeforeCommitOpenForTest) {
        state->options.onBeforeCommitOpenForTest();
    }
#endif
    // Allocate the owner BEFORE moving `workers` out of the local vector so any allocation
    // failure unwinds through `startGuard` and joins every worker strictly on this thread
    // (ASTRA-R3-CORE-17). Worker threads never own `m_workers`.
    auto store = std::make_unique<SecretStore>(std::move(state));
    store->m_workers = std::move(workers);
    startGuard.armed = false;
    return store;
}

SecretStore::~SecretStore() {
    try {
        (void)shutdown(std::chrono::steady_clock::time_point::max());
    } catch (...) {  // NOLINT(bugprone-empty-catch): a destructor reports nothing, and the threads below it are joined or ended
    }
}

void SecretStore::loadKey(std::function<void(Result<void>)> done) {
    Result<void> known;
    {
        const std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            known = Error{Errc::Offline, "the daemon is shutting down", {}, true};
        } else if (m_state->keyState == State::Key::Failed) {
            known = m_state->keyError;
        } else if (m_state->keyState != State::Key::Ready) {
            m_state->keyWaiters.push_back(std::move(done));
            if (m_state->keyState == State::Key::Loading) return;
            m_state->keyState = State::Key::Loading;
            ++m_state->running;
            // The loader holds the state, not the store: an OS store call cannot be cancelled.
            m_state->loader = std::jthread([state = m_state] {
                secrets::MasterKeyOptions options;
                options.envKey = state->options.envKey;
                options.store = state->options.keyStore.get();
                options.lockFile = state->options.keyLockFile;
                Result<std::string> key = secrets::loadMasterKey(options);
                std::vector<std::function<void(Result<void>)>> waiters;
                Result<void> outcome;
                {
                    const std::lock_guard guard(state->mutex);
                    if (key) {
                        state->masterKey = std::move(key).value();
                        state->keyState = State::Key::Ready;
                    } else {
                        state->keyError = key.error();
                        state->keyState = State::Key::Failed;
                        outcome = state->keyError;
                    }
                    waiters.swap(state->keyWaiters);
                }
                for (auto& waiter : waiters) waiter(outcome);
                const std::lock_guard guard(state->mutex);
                --state->running;
                state->exited.notify_all();
            });
            return;
        }
    }
    done(std::move(known));
}

bool SecretStore::hasDerivedKey(const std::string& userId) const {
    const std::lock_guard lock(m_state->mutex);
    return m_state->derived.contains(userId);
}

void SecretStore::ensureUserKey(std::string userId, std::function<void(std::optional<wire::WireError>)> done) {
    std::optional<WireError> immediate;
    bool alreadyCached = false;
    {
        const std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            immediate = WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down");
        } else if (m_state->keyState == State::Key::Failed) {
            immediate = WireError::make(ErrorCode::Unavailable, m_state->keyError.message);
        } else if (m_state->keyState != State::Key::Ready) {
            immediate = WireError::make(ErrorCode::Unavailable, "the master key is not loaded");
        } else if (m_state->derived.contains(userId)) {
            alreadyCached = true;
        } else {
            Job job;
            job.deriveOnly = true;
            job.op.userId = std::move(userId);
            job.deriveDone = std::move(done);
            m_state->reads.push_back(std::move(job));
            done = nullptr;
        }
    }
    if (done) {
        done(alreadyCached ? std::nullopt : std::move(immediate));
        return;
    }
    m_state->wake.notify_all();
}

void SecretStore::read(SecretOp op, SecretDone done) { m_state->submit(&State::reads, std::move(op), std::move(done)); }

void SecretStore::write(SecretOp op, SecretDone done) { m_state->submit(&State::writes, std::move(op), std::move(done)); }

ShutdownStatus SecretStore::shutdown(std::chrono::steady_clock::time_point deadline) {
    std::deque<Job> dropped;
    {
        const std::lock_guard lock(m_state->mutex);
        m_state->stopping = true;
        dropped.swap(m_state->reads);
        for (auto& job : m_state->writes) dropped.push_back(std::move(job));
        m_state->writes.clear();
        for (sqlite3* db : m_state->connections) sqlite3_interrupt(db);
    }
    m_state->wake.notify_all();
    for (auto& job : dropped) {
        if (job.deriveOnly) job.deriveDone(WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down"));
        else job.done(refusal(ErrorCode::ShuttingDown, "the daemon is shutting down"));
    }
    std::unique_lock lock(m_state->mutex);
    const auto ended = [&] { return m_state->running == 0; };
    if (deadline == std::chrono::steady_clock::time_point::max()) m_state->exited.wait(lock, ended);
    else if (!m_state->exited.wait_until(lock, deadline, ended)) return ShutdownStatus::TimedOut;
    std::vector<std::jthread> workers = std::move(m_workers);
    std::jthread loader = std::move(m_state->loader);
    m_workers.clear();
    lock.unlock();
    // Every thread has left its loop: the joins return at once.
    workers.clear();
    if (loader.joinable()) loader.join();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::server
