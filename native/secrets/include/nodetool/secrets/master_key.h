// The master key of the `nodetool_secrets` table (daemon.md D9, Q7). Only this
// key is in the OS store. It is the entry Node's keytar reads and writes
// (packages/security/src/master-key.ts), so the daemon and a Node server
// share one key.
//
// | Platform | Entry |
// |---|---|
// | macOS | Login keychain, generic password, service `nodetool`, account `secrets_master_key` |
// | Windows | Credential Manager, CRED_TYPE_GENERIC, target `nodetool/secrets_master_key`, user name `secrets_master_key` |
// | Linux | libsecret, schema `org.freedesktop.Secret.Generic`, attributes `service` and `account`, label `nodetool/secrets_master_key` |
#pragma once

#include "nodetool/core/result.h"

#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <string_view>

namespace nodetool::secrets {

inline constexpr std::string_view kMasterKeyService = "nodetool";
inline constexpr std::string_view kMasterKeyAccount = "secrets_master_key";
inline constexpr std::string_view kMasterKeyEnv = "SECRETS_MASTER_KEY";
// Error::subject of loadMasterKey when the OS store gave no answer or refused.
inline constexpr std::string_view kMasterKeyUnavailable = "master_key_unavailable";

// Immutable value.
struct MasterKeyRead {
    // Absent: the store answered and holds no entry. Unavailable: the store
    // gave no answer, such as a locked keychain, a denied prompt or a headless
    // session. Only Absent allows the creation of a key.
    enum class Status : std::uint8_t { Found, Absent, Unavailable } status = Status::Unavailable;
    std::string key;
    std::string message;
};

// The one OS store entry that holds the master key. Thread-safe. A call can
// block on a prompt of the OS and cannot be cancelled, so callers use a
// thread of their own.
class MasterKeyStore {
public:
    virtual ~MasterKeyStore() = default;
    virtual MasterKeyRead read() = 0;
    // Stores `key` as the entry. An entry that exists already is kept: the
    // caller reads the entry back and uses the stored value.
    virtual Result<void> write(std::string_view key) = 0;
};

// The entry of the table above. It shows the prompt of the OS when the OS
// asks for one.
std::unique_ptr<MasterKeyStore> osMasterKeyStore();
// An entry in memory, for tests.
std::unique_ptr<MasterKeyStore> memoryMasterKeyStore();

// Immutable after construction.
struct MasterKeyOptions {
    // The value of SECRETS_MASTER_KEY. Not empty: it is the key, and the store is not read.
    std::string envKey;
    // Borrowed for the call.
    MasterKeyStore* store = nullptr;
    // Held while the store is read and a first key is stored, so two
    // processes at first use end with one key. Empty: no lock.
    std::filesystem::path lockFile;
};

// The key, by the rules of D9: the environment value, otherwise the stored
// entry, otherwise a new key of 32 random bytes as base64 that is stored and
// read back. Blocks while the store does. An error has the subject
// kMasterKeyUnavailable, and then no key was created.
Result<std::string> loadMasterKey(const MasterKeyOptions& options);

} // namespace nodetool::secrets
