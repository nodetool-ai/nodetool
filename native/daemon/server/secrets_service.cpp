#include "secrets_service.h"

#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <thread>
#include <utility>

namespace nodetool::daemon::server {
namespace {

using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

std::string stringOf(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

// The trim of native/secrets (secrets.h, set): ASCII blanks at both ends.
std::string trimmed(std::string_view text) {
    constexpr std::string_view blanks = " \t\r\n";
    const auto first = text.find_first_not_of(blanks);
    if (first == std::string_view::npos) return {};
    return std::string(text.substr(first, text.find_last_not_of(blanks) - first + 1));
}

std::string envOf(const char* name) {
    // Read at start, before the daemon has a second thread.
    return wire::envUtf8(name);
}

WireError wireErrorOfKey(const Error& error) {
    // A store that gave no answer or refused is `unavailable` (Q7). No second key was created.
    if (error.subject == secrets::kMasterKeyUnavailable) return WireError::make(ErrorCode::Unavailable, error.message);
    if (error.code == Errc::Offline) return WireError::make(ErrorCode::ShuttingDown, error.message);
    return WireError::make(ErrorCode::Internal, error.message);
}

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
// A file that stands in for the OS store entry. Thread-safe: no state, and
// each call opens the file.
class FileKeyStore final : public secrets::MasterKeyStore {
public:
    FileKeyStore(std::filesystem::path file, std::string mode) : m_file(std::move(file)), m_mode(std::move(mode)) {}
    secrets::MasterKeyRead read() override {
        using Status = secrets::MasterKeyRead::Status;
        if (m_file == "none") return {Status::Unavailable, {}, "no key store in this test"};
        std::ifstream in(m_file, std::ios::binary);
        if (!in) {
            // Only the answer "no entry" is slow, so two first users without
            // the lock of D9 both get it, and each then reads back its own key.
            if (m_mode.starts_with("block-read:")) {
                std::this_thread::sleep_for(std::chrono::milliseconds(std::strtol(m_mode.c_str() + 11, nullptr, 10)));
            }
            return {Status::Absent, {}, {}};
        }
        std::stringstream text;
        text << in.rdbuf();
        return {Status::Found, text.str(), {}};
    }
    Result<void> write(std::string_view key) override {
        if (m_mode == "refuse-write" || m_file == "none") {
            return Error{Errc::Offline, "the test store refuses the entry", std::string(secrets::kMasterKeyUnavailable)};
        }
        // The file is replaced, so two writers without the lock of D9 end with two keys.
        std::ofstream out(m_file, std::ios::binary | std::ios::trunc);
        out << key;
        return out.good() ? Result<void>() : Result<void>(Error{Errc::Offline, "cannot write the test key file", std::string(secrets::kMasterKeyUnavailable)});
    }

private:
    const std::filesystem::path m_file;
    const std::string m_mode;
};
#endif

} // namespace

std::unique_ptr<secrets::MasterKeyStore> daemonMasterKeyStore() {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (const std::string file = envOf("NODETOOL_DAEMON_TEST_KEY_STORE"); !file.empty()) {
        return std::make_unique<FileKeyStore>(wire::pathFromUtf8(file), envOf("NODETOOL_DAEMON_TEST_KEY_STORE_MODE"));
    }
#endif
    return secrets::osMasterKeyStore();
}

std::vector<std::string> hostConfiguredSecretKeys() {
    std::vector<std::string> keys;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::stringstream list(envOf("NODETOOL_DAEMON_TEST_HOST_KEYS"));
    for (std::string key; std::getline(list, key, ',');) {
        if (!key.empty()) keys.push_back(std::move(key));
    }
#endif
    return keys;
}

SecretStoreOptions secretStoreOptionsFor(const std::filesystem::path& database, const std::filesystem::path& userDir) {
    SecretStoreOptions options;
    options.database = database;
    options.envKey = envOf(std::string(secrets::kMasterKeyEnv).c_str());
    options.keyStore = daemonMasterKeyStore();
    options.keyLockFile = userDir / "master-key.lock";
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (const std::string delay = envOf("NODETOOL_DAEMON_TEST_SECRET_READ_DELAY_MS"); !delay.empty()) {
        options.readDelay = std::chrono::milliseconds(std::strtol(delay.c_str(), nullptr, 10));
    }
#endif
    return options;
}

SecretsService::SecretsService(std::unique_ptr<SecretStore> store, Host host, std::vector<std::string> hostConfiguredKeys)
    : m_store(std::move(store)), m_host(std::move(host)), m_hostConfiguredKeys(std::move(hostConfiguredKeys)) {}

void SecretsService::accept(std::uint64_t connection, const std::string& userId, const std::string& instance,
                            const wire::Request& request) {
    const auto invalid = [&](std::string message) {
        m_host.refuse(connection, request.id, WireError::make(ErrorCode::Validation, std::move(message)));
    };
    Waiting waiting;
    waiting.connection = connection;
    waiting.requestId = request.id;
    waiting.priority = request.priority;
    waiting.instance = instance;
    waiting.op.userId = userId;
    waiting.op.name = stringOf(request.params, "name");
    if (request.method == "secrets.list") {
        waiting.op.kind = SecretOp::Kind::List;
        startRead(connection, request.id, std::move(waiting.op));
        return;
    }
    if (request.method != "secrets.get" && request.method != "secrets.set" && request.method != "secrets.remove") {
        m_host.refuse(connection, request.id, WireError::make(ErrorCode::Unsupported, "unknown method " + request.method, {{"capability", nullptr}}));
        return;
    }
    if (waiting.op.name.empty()) return invalid(request.method + " needs a name");
    if (request.method == "secrets.get") {
        waiting.op.kind = SecretOp::Kind::Get;
        withKeyRead(std::move(waiting));
    } else if (request.method == "secrets.remove") {
        waiting.op.kind = SecretOp::Kind::Remove;
        (void)enqueueWrite(std::move(waiting), true);
    } else {
        waiting.op.kind = SecretOp::Kind::Set;
        if (request.params.is_object()) {
            if (const auto it = request.params.find("ifAbsent"); it != request.params.end() && !it->is_null()) {
                if (!it->is_boolean()) return invalid("secrets.set ifAbsent must be a boolean");
                waiting.op.ifAbsent = it->get<bool>();
            }
        }
        // The rules of settings.secrets.upsert: the value is stored trimmed, and
        // a key the host configures is not a user's to write.
        waiting.op.value = trimmed(stringOf(request.params, "value"));
        if (waiting.op.value.empty()) return invalid("secrets.set needs a value that is not empty after the trim");
        if (std::find(m_hostConfiguredKeys.begin(), m_hostConfiguredKeys.end(), waiting.op.name) != m_hostConfiguredKeys.end()) {
            m_host.refuse(connection, request.id,
                          WireError::make(ErrorCode::Unauthorized, waiting.op.name + " configures the host and cannot be changed here",
                                          {{"key", waiting.op.name}}));
            return;
        }
        acceptSetWrite(std::move(waiting));
    }
}

void SecretsService::ensureMasterKeyLoading() {
    if (m_key != Key::NotStarted) return;
    m_key = Key::Loading;
    m_store->loadKey([post = m_host.post](Result<void> loaded) {
        post([loaded = std::move(loaded)](SecretsService& self) mutable { self.onKeyLoaded(std::move(loaded)); });
    });
}

void SecretsService::ensureUserKeyDeriving(const std::string& userId) {
    if (!m_derivingUsers.insert(userId).second) return;
    m_store->ensureUserKey(userId, [post = m_host.post, uid = userId](std::optional<WireError> error) mutable {
        post([uid = std::move(uid), error = std::move(error)](SecretsService& self) mutable {
            self.onUserKeyReady(uid, std::move(error));
        });
    });
}

// The key loads at the first operation that needs it, once (D9). Until then
// reads wait here without blocking other traffic.
void SecretsService::withKeyRead(Waiting waiting) {
    if (m_key == Key::Ready) {
        startRead(waiting.connection, waiting.requestId, std::move(waiting.op));
        return;
    }
    if (m_key == Key::Failed) {
        m_host.refuse(waiting.connection, waiting.requestId, m_keyError);
        return;
    }
    m_waitingReads.push_back(std::move(waiting));
    ensureMasterKeyLoading();
}

// Reserves this write's per-key position in WriteScheduler before master-key load
// or PBKDF2 user-key derivation begins so later same-key writes (such as
// secrets.remove) cannot jump ahead of it (ASTRA-R2-SVC-1), while ready=false
// ensures unrelated keys do not wait behind derivation (D-LOCK-5).
void SecretsService::acceptSetWrite(Waiting waiting) {
    if (m_key == Key::Failed) {
        m_host.refuse(waiting.connection, waiting.requestId, m_keyError);
        return;
    }
    const std::uint64_t connection = waiting.connection;
    const std::uint64_t requestId = waiting.requestId;
    const std::string userId = waiting.op.userId;
    const bool keyReady = (m_key == Key::Ready);
    const bool userDerived = keyReady && m_store->hasDerivedKey(userId);
    const std::uint64_t seq = enqueueWrite(std::move(waiting), userDerived);
    if (seq == 0 || userDerived) return;
    if (!keyReady) {
        m_waitingKeyWrites.push_back(PendingWrite{seq, connection, requestId, userId});
        ensureMasterKeyLoading();
        return;
    }
    m_waitingDerivationWrites.push_back(PendingWrite{seq, connection, requestId, userId});
    ensureUserKeyDeriving(userId);
}

void SecretsService::onKeyLoaded(Result<void> loaded) {
    if (loaded) {
        m_key = Key::Ready;
        m_host.log("info", "the master key is loaded");
    } else {
        m_key = Key::Failed;
        m_keyError = wireErrorOfKey(loaded.error());
        m_host.log("warn", "the master key did not load: " + loaded.error().message);
    }
    for (auto& waiting : std::exchange(m_waitingReads, {})) {
        if (m_key == Key::Ready) startRead(waiting.connection, waiting.requestId, std::move(waiting.op));
        else m_host.refuse(waiting.connection, waiting.requestId, m_keyError);
    }
    for (auto& pending : std::exchange(m_waitingKeyWrites, {})) {
        if (m_key != Key::Ready) {
            if (m_host.cancelWrite && m_host.cancelWrite(pending.writeSeq)) {
                m_host.refuse(pending.connection, pending.requestId, m_keyError);
            }
            continue;
        }
        if (m_store->hasDerivedKey(pending.userId)) {
            if (m_host.markWriteReady) (void)m_host.markWriteReady(pending.writeSeq);
        } else {
            const std::string userId = pending.userId;
            m_waitingDerivationWrites.push_back(std::move(pending));
            ensureUserKeyDeriving(userId);
        }
    }
}

void SecretsService::onUserKeyReady(const std::string& userId, std::optional<WireError> error) {
    m_derivingUsers.erase(userId);
    std::vector<PendingWrite> ready;
    std::vector<PendingWrite> remaining;
    for (auto& pending : m_waitingDerivationWrites) {
        if (pending.userId == userId) ready.push_back(std::move(pending));
        else remaining.push_back(std::move(pending));
    }
    m_waitingDerivationWrites = std::move(remaining);
    for (const auto& pending : ready) {
        if (error) {
            if (m_host.cancelWrite && m_host.cancelWrite(pending.writeSeq)) {
                m_host.refuse(pending.connection, pending.requestId, *error);
            }
        } else if (m_host.markWriteReady) {
            (void)m_host.markWriteReady(pending.writeSeq);
        }
    }
}

void SecretsService::startRead(std::uint64_t connection, std::uint64_t requestId, SecretOp op) {
    ++m_reads;
    m_store->read(std::move(op), [post = m_host.post, connection, requestId](SecretReply reply) {
        post([connection, requestId, reply = std::move(reply)](SecretsService& self) mutable {
            --self.m_reads;
            self.finish(connection, requestId, std::move(reply));
        });
    });
}

std::uint64_t SecretsService::enqueueWrite(Waiting waiting, bool ready) {
    WriteJob job;
    job.connection = waiting.connection;
    job.requestId = waiting.requestId;
    job.key = "secret:" + waiting.op.name;
    job.priority = waiting.priority;
    job.ready = ready;
    job.method = waiting.op.kind == SecretOp::Kind::Set ? "secrets.set" : "secrets.remove";
    job.userId = std::move(waiting.op.userId);
    // The value stays in the job until the store has it. No log line prints a job's input.
    job.input = Json{{"name", std::move(waiting.op.name)}, {"value", std::move(waiting.op.value)}, {"ifAbsent", waiting.op.ifAbsent}}.dump();
    job.writerInstance = std::move(waiting.instance);
    const std::uint64_t connection = job.connection;
    const std::uint64_t requestId = job.requestId;
    const std::uint64_t seq = m_host.enqueue(std::move(job));
    if (seq == 0) {
        m_host.refuse(connection, requestId, WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down"));
    }
    return seq;
}

void SecretsService::startWrite(const WriteJob& job) {
    const Json input = Json::parse(job.input, nullptr, false);
    SecretOp op;
    op.kind = job.method == "secrets.set" ? SecretOp::Kind::Set : SecretOp::Kind::Remove;
    op.userId = job.userId;
    op.name = stringOf(input, "name");
    op.value = stringOf(input, "value");
    op.ifAbsent = input.is_object() && input.value("ifAbsent", false);
    m_store->write(std::move(op), [post = m_host.post, connection = job.connection, requestId = job.requestId](SecretReply reply) {
        post([connection, requestId, reply = std::move(reply)](SecretsService& self) mutable {
            // D12 step 5: the response is queued, then the token goes back.
            self.finish(connection, requestId, std::move(reply));
            self.m_host.writeSettled();
        });
    });
}

void SecretsService::finish(std::uint64_t connection, std::uint64_t requestId, SecretReply reply) {
    if (reply.error) m_host.refuse(connection, requestId, std::move(*reply.error));
    else m_host.respond(connection, requestId, std::move(reply.result));
}

bool SecretsService::cancelWaiting(std::uint64_t connection, std::uint64_t requestId) {
    const auto matchRead = [&](const Waiting& waiting) {
        return waiting.connection == connection && waiting.requestId == requestId;
    };
    const auto matchWrite = [&](const PendingWrite& pending) {
        return pending.connection == connection && pending.requestId == requestId;
    };
    const std::size_t removedReads = std::erase_if(m_waitingReads, matchRead);
    // Pending writes live in WriteScheduler and are cancelled there by the caller;
    // drop their tracking records here so late key/derivation callbacks stay no-ops.
    (void)std::erase_if(m_waitingKeyWrites, matchWrite);
    (void)std::erase_if(m_waitingDerivationWrites, matchWrite);
    return removedReads > 0;
}

void SecretsService::dropConnection(std::uint64_t connection) {
    const auto matchRead = [connection](const Waiting& waiting) { return waiting.connection == connection; };
    const auto matchWrite = [connection](const PendingWrite& pending) { return pending.connection == connection; };
    std::erase_if(m_waitingReads, matchRead);
    std::erase_if(m_waitingKeyWrites, matchWrite);
    std::erase_if(m_waitingDerivationWrites, matchWrite);
}

void SecretsService::beginDrain(const WireError& shutting) {
    for (const auto& waiting : std::exchange(m_waitingReads, {})) {
        m_host.refuse(waiting.connection, waiting.requestId, shutting);
    }
    for (const auto& pending : std::exchange(m_waitingKeyWrites, {})) {
        if (m_host.cancelWrite && m_host.cancelWrite(pending.writeSeq)) {
            m_host.refuse(pending.connection, pending.requestId, shutting);
        }
    }
    for (const auto& pending : std::exchange(m_waitingDerivationWrites, {})) {
        if (m_host.cancelWrite && m_host.cancelWrite(pending.writeSeq)) {
            m_host.refuse(pending.connection, pending.requestId, shutting);
        }
    }
}

} // namespace nodetool::daemon::server
