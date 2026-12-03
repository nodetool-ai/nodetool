// Host::secrets() (design D21, D28): provider keys by name. A value goes in
// through set and never comes out to the app: list gives names and whether
// each is configured, and source() gives the keys to the provider host only.
#pragma once

#include "nodetool/host/result.h"
#include "nodetool/host/secret_source.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::host {

// Immutable values, safe to hand to another thread.
struct SecretInfo {
    std::string name;
    bool configured = false;
};
struct SecretCheck {
    enum class Status : std::uint8_t { Valid, Invalid, Unverifiable } status = Status::Unverifiable;
    std::string message;
};

// Thread-safe. Operations run on the backend's lane, never on the calling thread.
class Secrets {
public:
    virtual ~Secrets() = default;
    // The known names and the stored names, never values.
    virtual Op<std::vector<SecretInfo>> list() = 0;
    // Invalid: an empty name or an empty value after trimming.
    virtual Op<void> set(std::string name, std::string value) = 0;
    // NotFound when no value is stored.
    virtual Op<void> remove(std::string name) = 0;
    // Checks the stored key with the vendor.
    virtual Op<SecretCheck> check(std::string name) = 0;
    // The keys for ProviderOptions::secrets. Null for the server backend,
    // where provider calls run on the server (D23).
    virtual std::shared_ptr<SecretSource> source() = 0;
};

// One item store addressed by key name. Thread-safe. Calls can block.
class SecretItems {
public:
    virtual ~SecretItems() = default;
    virtual std::optional<std::string> read(std::string_view name) = 0;
    virtual bool write(std::string_view name, std::string_view value) = 0;
    virtual bool remove(std::string_view name) = 0;  // false: nothing stored
};

// Runs the vendor check of one key. The value stays in the Host.
using SecretChecker = std::function<Op<SecretCheck>(std::string name, std::string value)>;

// One tRPC call of the server backend: `input` and the result are JSON.
using SecretCall = std::function<Op<std::string>(std::string procedure, std::string input, bool mutation)>;

namespace secrets {

// The OS keychain: service `ai.nodetool.provider`, account the key name
// (section 7.9). Returns null when this computer has no credential store.
std::shared_ptr<SecretItems> keychainItems();

// Items in memory, for tests and the fake.
std::shared_ptr<SecretItems> memoryItems();

// The local backend over `items`. `names` are the key names list() always
// shows. Without a checker, check() fails with Unsupported.
std::unique_ptr<Secrets> local(std::shared_ptr<SecretItems> items, std::vector<std::string> names,
                               SecretChecker checker = {});

// The server backend over settings.secrets.list, upsert, delete and validate.
std::unique_ptr<Secrets> server(SecretCall call);

} // namespace secrets

} // namespace nodetool::host
