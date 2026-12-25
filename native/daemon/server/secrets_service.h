#pragma once

#include "scheduler.h"
#include "secrets_store.h"

#include "nodetool/daemon/wire/messages.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

// `secrets.v1` of daemon.md 7.4 on the IO thread: the checks of each method,
// the wait for the master key and the handoff to the C++ store.
namespace nodetool::daemon::server {

// The master key store of this process: the OS entry of D9. A build with the
// fault hooks reads NODETOOL_DAEMON_TEST_KEY_STORE first, so a suite never
// reaches the keychain of the user: `none` is a store that gives no answer,
// and any other value is a file that stands in for the entry.
// NODETOOL_DAEMON_TEST_KEY_STORE_MODE is then `refuse-write` or `block-read:<ms>`, which delays the answer "no entry".
std::unique_ptr<secrets::MasterKeyStore> daemonMasterKeyStore();

// The options of the store for `database`, from the environment of this process.
// The keys a user cannot store because they configure the host. Node's
// refusedHostSettingKeys is empty on a single-user install, which the daemon
// is, so the list is empty. A build with the fault hooks reads the
// comma-separated NODETOOL_DAEMON_TEST_HOST_KEYS, so the refusal has a test.
std::vector<std::string> hostConfiguredSecretKeys();

// `userDir` is wire::userRuntimeDir(): the folder of master-key.lock, which
// belongs to the user and to no data folder (D9).
SecretStoreOptions secretStoreOptionsFor(const std::filesystem::path& database, const std::filesystem::path& userDir);

// IO thread only: every member is touched by the daemon's loop. The store's
// threads reach it only through Host::post.
class SecretsService {
public:
    // The daemon's side. Every function but `post` runs on the IO thread.
    struct Host {
        std::function<void(std::uint64_t connection, std::uint64_t requestId, nlohmann::json result)> respond;
        std::function<void(std::uint64_t connection, std::uint64_t requestId, wire::WireError error)> refuse;
        // Hands a write to the scheduler (D12). Returns writeSeq, or 0 if stopped.
        std::function<std::uint64_t(WriteJob job)> enqueue;
        // Marks a reserved (ready=false) write ready once key load / derivation finishes.
        std::function<bool(std::uint64_t writeSeq)> markWriteReady;
        // Removes a reserved write from the scheduler on key/derivation failure.
        std::function<bool(std::uint64_t writeSeq)> cancelWrite;
        // The write that startWrite began has its response queued: the token goes back.
        std::function<void()> writeSettled;
        // Thread-safe. Runs `fn` on the IO thread while the daemon's loop runs.
        std::function<void(std::function<void(SecretsService&)> fn)> post;
        std::function<void(std::string_view level, std::string_view text)> log;
    };

    SecretsService(std::unique_ptr<SecretStore> store, Host host, std::vector<std::string> hostConfiguredKeys = {});

    // One `secrets.*` request of a welcomed session.
    void accept(std::uint64_t connection, const std::string& userId, const std::string& instance, const wire::Request& request);
    // The scheduler released `job`, a `secrets.set` or `secrets.remove`. The
    // job holds the token until Host::writeSettled runs, after its response is queued.
    void startWrite(const WriteJob& job);
    // A `cancel` frame (4.7) or a grant change that denies the request (5.5
    // step 4): the request leaves the wait for the key and never starts. True:
    // it waited here, and the caller answers it. False: it is not here.
    bool cancelWaiting(std::uint64_t connection, std::uint64_t requestId);
    // The connection closed (6.4): its requests that wait for the key leave with no answer.
    void dropConnection(std::uint64_t connection);
    // Step 3 of the exit (6.3): the requests that wait for the key are refused.
    void beginDrain(const wire::WireError& shutting);
    // A read runs, so the drain waits for its answer (Q21).
    bool busy() const noexcept { return m_reads > 0; }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) { return m_store->shutdown(deadline); }

private:
    // A read that needs the master key. A value: this service owns it while the key loads.
    struct Waiting {
        std::uint64_t connection = 0;
        std::uint64_t requestId = 0;
        Priority priority = Priority::Default;
        std::string instance;
        SecretOp op;
    };
    // Tracks a write already reserved (ready=false) in WriteScheduler while waiting on
    // master-key loading or per-user PBKDF2 key derivation so same-key acceptance order
    // is preserved against subsequent writes (ASTRA-R2-SVC-1) without occupying the write token.
    struct PendingWrite {
        std::uint64_t writeSeq = 0;
        std::uint64_t connection = 0;
        std::uint64_t requestId = 0;
        std::string userId;
    };
    enum class Key : std::uint8_t { NotStarted, Loading, Ready, Failed };

    void withKeyRead(Waiting waiting);
    void acceptSetWrite(Waiting waiting);
    void ensureMasterKeyLoading();
    void ensureUserKeyDeriving(const std::string& userId);
    void onKeyLoaded(Result<void> loaded);
    void onUserKeyReady(const std::string& userId, std::optional<wire::WireError> error);
    void startRead(std::uint64_t connection, std::uint64_t requestId, SecretOp op);
    std::uint64_t enqueueWrite(Waiting waiting, bool ready);
    void finish(std::uint64_t connection, std::uint64_t requestId, SecretReply reply);

    const std::unique_ptr<SecretStore> m_store;
    const Host m_host;
    const std::vector<std::string> m_hostConfiguredKeys;
    Key m_key = Key::NotStarted;
    wire::WireError m_keyError;
    std::vector<Waiting> m_waitingReads;
    std::vector<PendingWrite> m_waitingKeyWrites;
    std::vector<PendingWrite> m_waitingDerivationWrites;
    std::set<std::string> m_derivingUsers;
    std::size_t m_reads = 0;
};

} // namespace nodetool::daemon::server
