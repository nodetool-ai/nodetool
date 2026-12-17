// The master key entry on Windows and Linux: account::KeychainStore writes
// the item the way keytar writes it (native/account/include/nodetool/account/keychain_store.h),
// so the service `nodetool` and the account `secrets_master_key` name Node's entry.
#include "nodetool/secrets/master_key.h"

#include "nodetool/account/keychain_store.h"

namespace nodetool::secrets {
namespace {

// Thread-safe: KeychainStore is.
class AccountStore final : public MasterKeyStore {
public:
    MasterKeyRead read() override {
        if (!m_store.available()) return {MasterKeyRead::Status::Unavailable, {}, "this computer has no credential store"};
        account::SecretReadResult result = m_store.readResult(kMasterKeyService, kMasterKeyAccount);
        switch (result.status) {
        case account::SecretReadStatus::Ok: return {MasterKeyRead::Status::Found, std::move(result.value), {}};
        case account::SecretReadStatus::NotFound: return {MasterKeyRead::Status::Absent, {}, {}};
        case account::SecretReadStatus::AccessDenied: return {MasterKeyRead::Status::Unavailable, {}, "the credential store denied access"};
        default: return {MasterKeyRead::Status::Unavailable, {}, "the credential store failed"};
        }
    }
    // KeychainStore::write replaces an entry, so this reads first: an entry
    // that exists stays, as the contract of MasterKeyStore::write says. The
    // caller holds master-key.lock, so no other daemon is between the two
    // calls. Node takes no lock: a Node server that stores its first key
    // between the read and the write here loses it (daemon.md D9).
    Result<void> write(std::string_view key) override {
        const Error refused{Errc::Offline, "the credential store refused the entry", std::string(kMasterKeyUnavailable)};
        if (!m_store.available()) return refused;
        const account::SecretReadResult existing = m_store.readResult(kMasterKeyService, kMasterKeyAccount);
        if (existing.status == account::SecretReadStatus::Ok && !existing.value.empty()) return {};
        // No answer is not "no entry": nothing is written over an entry that could not be read.
        if (existing.status != account::SecretReadStatus::Ok && existing.status != account::SecretReadStatus::NotFound) return refused;
        if (m_store.write(kMasterKeyService, kMasterKeyAccount, key)) return {};
        return refused;
    }

private:
    account::KeychainStore m_store;
};

} // namespace

std::unique_ptr<MasterKeyStore> osMasterKeyStore() { return std::make_unique<AccountStore>(); }

} // namespace nodetool::secrets
