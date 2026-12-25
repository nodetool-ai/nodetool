#pragma once

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"

#include <nodetool/secrets/master_key.h>

#include <nlohmann/json.hpp>

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

// The C++ store of daemon.md 9.2 and 11.1. Its first table is
// `nodetool_secrets` (D9, 7.4).
namespace nodetool::daemon::server {

// Immutable after open.
struct SecretStoreOptions {
    std::filesystem::path database;
    // The value of SECRETS_MASTER_KEY. Not empty: the OS store is not read.
    std::string envKey;
    // The OS store entry of the master key. Null: no store on this computer.
    std::unique_ptr<secrets::MasterKeyStore> keyStore;
    // <rt>/nodetool-daemon/master-key.lock (D9, first use by two daemons).
    std::filesystem::path keyLockFile;
    // 0 selects clamp(hardware_concurrency() / 2, 4, 8).
    unsigned readThreads = 0;
    // Fault hook: each read waits this long before it runs.
    std::chrono::milliseconds readDelay{0};
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    // Test hook invoked on the deriving worker thread (outside the store mutex)
    // immediately before running PBKDF2 key derivation for a cold user.
    std::function<void(std::string_view userId)> onBeforeDerive;
    // Test hook invoked on the opening thread right after all workers are spawned and
    // before transferring worker handles into SecretStore (ASTRA-R3-CORE-17).
    std::function<void()> onBeforeCommitOpenForTest;
#endif
};

// One operation on the table. A value: the store owns it while it waits and runs.
struct SecretOp {
    enum class Kind : std::uint8_t { List, Get, Set, Remove } kind = Kind::List;
    std::string userId;
    std::string name;
    std::string value;  // Set only, trimmed. Never logged.
    bool ifAbsent = false;  // Set only: atomic insert without overwriting an existing row.
};

// Immutable value. `error` set: a refusal, and `result` is null.
struct SecretReply {
    nlohmann::json result = nullptr;
    std::optional<wire::WireError> error;
};

// Runs on a thread of the store. It must hand the reply to its own thread.
using SecretDone = std::function<void(SecretReply)>;

// The write thread, the read threads and the key loader of 11.1.
//
// Thread-safe: one mutex guards the two job queues, the key state and the
// derived keys. Each SQLite connection belongs to one thread. The write
// thread owns the read-write connection, and each read thread owns one
// read-only connection. The key loader makes the one blocking OS store call
// and hands the key over under the mutex.
//
// The caller serialises writes against the write lane (D12): write() runs
// only while the caller holds the scheduler's token.
class SecretStore {
public:
    static Result<std::unique_ptr<SecretStore>> open(SecretStoreOptions options);
    // Joins every thread. A key loader that blocks in the OS store blocks this
    // too, so the daemon calls shutdown first and ends the process on TimedOut.
    ~SecretStore();
    SecretStore(const SecretStore&) = delete;
    SecretStore& operator=(const SecretStore&) = delete;

    // Loads the master key once for the run. `done` runs on the loader thread,
    // or on the calling thread when the load has ended already. The result is
    // kept: a failed load is not tried again in this run.
    void loadKey(std::function<void(Result<void>)> done);
    // True when the PBKDF2-derived key for `userId` is already cached in memory.
    [[nodiscard]] bool hasDerivedKey(const std::string& userId) const;
    // Derives and caches the per-user key on a read worker thread (outside the
    // global write token) before a secret write is enqueued. `done` runs on the
    // worker thread, or on the calling thread if already cached or unavailable.
    void ensureUserKey(std::string userId, std::function<void(std::optional<wire::WireError>)> done);
    // List and Get, on a read thread. Get answers `unavailable` before loadKey succeeded.
    void read(SecretOp op, SecretDone done);
    // Set and Remove, on the write thread. Set answers `unavailable` before loadKey succeeded.
    void write(SecretOp op, SecretDone done);
    // Refuses the jobs that wait with `shutting_down`, interrupts the
    // statements that run and waits for every thread until `deadline`.
    // Complete: every thread is joined.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    struct State;

public:
    // For open() only: no other code can name State.
    explicit SecretStore(std::shared_ptr<State> state);

private:
    // Shared with the threads of the store, which can run past a shutdown that timed out.
    std::shared_ptr<State> m_state;
    // Worker handles belong exclusively to SecretStore (never State) so a worker thread can
    // never destroy or self-join its own jthread on startup unwind (ASTRA-R3-CORE-17).
    std::vector<std::jthread> m_workers;
};

} // namespace nodetool::daemon::server
