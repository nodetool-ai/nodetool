#include "nodetool/secrets/secrets.h"

#include "nodetool/core/lane.h"

#include <nodetool/account/keychain_store.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <mutex>
#include <set>

namespace nodetool {

namespace {

using Json = nlohmann::json;

constexpr std::string_view kService = "ai.nodetool.provider";

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

template<class A, class B, class F> void link(Op<A> op, Completion<B> out, F map) {
    using Callback = std::stop_callback<std::function<void()>>;
    auto holder = std::make_shared<std::unique_ptr<Callback>>();
    auto inner = std::move(op).forward([out, holder, map = std::move(map)](Result<A> value) mutable {
        map(std::move(value), out);
    });
    *holder = std::make_unique<Callback>(out.stopToken(), std::function<void()>([inner] {
        if (auto state = inner.lock()) state->cancel(false);
    }));
}

std::string trimmed(std::string_view text) {
    const auto first = text.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const auto last = text.find_last_not_of(" \t\r\n");
    return std::string(text.substr(first, last - first + 1));
}

// Thread-safe: KeychainStore is thread-safe.
class KeychainItems final : public SecretItems {
public:
    std::optional<std::string> read(std::string_view name) override { return m_store.read(kService, name); }
    bool write(std::string_view name, std::string_view value) override { return m_store.write(kService, name, value); }
    bool remove(std::string_view name) override {
        if (!m_store.read(kService, name)) return false;
        m_store.remove(kService, name);
        return true;
    }
    bool available() const { return m_store.available(); }
private:
    account::KeychainStore m_store;
};

// Thread-safe: m_mutex guards m_items.
class MemoryItems final : public SecretItems {
public:
    std::optional<std::string> read(std::string_view name) override {
        std::lock_guard lock(m_mutex);
        const auto found = m_items.find(std::string(name));
        if (found == m_items.end()) return std::nullopt;
        return found->second;
    }
    bool write(std::string_view name, std::string_view value) override {
        std::lock_guard lock(m_mutex);
        m_items[std::string(name)] = std::string(value);
        return true;
    }
    bool remove(std::string_view name) override {
        std::lock_guard lock(m_mutex);
        return m_items.erase(std::string(name)) > 0;
    }
private:
    std::mutex m_mutex;
    std::map<std::string, std::string> m_items;  // guarded by m_mutex
};

// Thread-safe: the items are thread-safe.
class ItemsSource final : public SecretSource {
public:
    explicit ItemsSource(std::shared_ptr<SecretItems> items) : m_items(std::move(items)) {}
    std::optional<std::string> read(std::string_view name) override { return m_items->read(name); }
private:
    std::shared_ptr<SecretItems> m_items;  // shared with LocalSecrets, which can end first
};

// Thread-safe: members are immutable after construction except m_extra,
// guarded by m_mutex. Item calls run on m_lane.
class LocalSecrets final : public Secrets {
public:
    LocalSecrets(std::shared_ptr<SecretItems> items, std::vector<std::string> names, SecretChecker checker)
        : m_items(std::move(items)), m_names(std::move(names)), m_checker(std::move(checker)),
          m_source(std::make_shared<ItemsSource>(m_items)) {}
    ~LocalSecrets() override { (void)m_lane.shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

    Op<std::vector<SecretInfo>> list() override {
        return m_lane.submit<std::vector<SecretInfo>>(Priority::Interactive, [this](std::stop_token) {
            std::set<std::string> names(m_names.begin(), m_names.end());
            {
                std::lock_guard lock(m_mutex);
                names.insert(m_extra.begin(), m_extra.end());
            }
            std::vector<SecretInfo> out;
            for (const auto& name : names) out.push_back({name, m_items->read(name).has_value()});
            return Result<std::vector<SecretInfo>>(std::move(out));
        });
    }
    Op<void> set(std::string name, std::string value) override {
        auto clean = trimmed(value);
        if (name.empty() || clean.empty()) return failed<void>(Error{Errc::Invalid, "a key needs a name and a value", "value"});
        return m_lane.submit<void>(Priority::Interactive, [this, name = std::move(name), clean = std::move(clean)](std::stop_token) {
            if (!m_items->write(name, clean)) return Result<void>(Error{Errc::Internal, "the credential store refused the key", name});
            std::lock_guard lock(m_mutex);
            m_extra.insert(name);
            return Result<void>();
        });
    }
    Op<void> remove(std::string name) override {
        return m_lane.submit<void>(Priority::Interactive, [this, name = std::move(name)](std::stop_token) {
            if (!m_items->remove(name)) return Result<void>(Error{Errc::NotFound, "no key is stored", name});
            return Result<void>();
        });
    }
    Op<SecretCheck> check(std::string name) override {
        if (!m_checker) return failed<SecretCheck>(Error{Errc::Unsupported, "no vendor check in this backend", name});
        Completion<SecretCheck> out;
        auto op = out.operation();
        auto queued = m_lane.post(Priority::Interactive, [this, out, name = std::move(name)](std::stop_token stop) {
            if (stop.stop_requested()) { out.cancel(); return; }
            auto value = m_items->read(name);
            if (!value) { out.complete(SecretCheck{SecretCheck::Status::Invalid, "No key is stored for " + name + "."}); return; }
            link(m_checker(name, std::move(*value)), out,
                 [](Result<SecretCheck> r, Completion<SecretCheck> done) { done.complete(std::move(r)); });
        });
        if (!queued) out.complete(queued.error());
        return op;
    }
    std::shared_ptr<SecretSource> source() override { return m_source; }

private:
    // Shared with the source given to the provider host, which can outlive this.
    std::shared_ptr<SecretItems> m_items;
    const std::vector<std::string> m_names;
    const SecretChecker m_checker;
    std::shared_ptr<SecretSource> m_source;  // shared with the provider host
    std::mutex m_mutex;
    std::set<std::string> m_extra;  // names set in this session, guarded by m_mutex
    Lane m_lane{1};  // last: its jobs use the members above, and it stops first
};

Result<Json> parsed(Result<std::string> reply) {
    if (!reply) return reply.error();
    Json json = Json::parse(reply.value(), nullptr, false);
    if (json.is_discarded()) return Error{Errc::Corrupt, "the server reply is not JSON", {}};
    return json;
}

// Thread-safe: m_call is immutable and thread-safe.
class ServerSecrets final : public Secrets {
public:
    explicit ServerSecrets(SecretCall call) : m_call(std::move(call)) {}

    Op<std::vector<SecretInfo>> list() override {
        return map<std::vector<SecretInfo>>(m_call("settings.secrets.list", "{}", false), [](Json json) -> Result<std::vector<SecretInfo>> {
            std::vector<SecretInfo> out;
            for (const auto& row : json.value("secrets", Json::array())) {
                if (!row.is_object() || !row.contains("key")) continue;
                out.push_back({row["key"].get<std::string>(), row.value("is_configured", false)});
            }
            return out;
        });
    }
    Op<void> set(std::string name, std::string value) override {
        auto clean = trimmed(value);
        if (name.empty() || clean.empty()) return failed<void>(Error{Errc::Invalid, "a key needs a name and a value", "value"});
        const Json input = {{"key", name}, {"value", clean}};
        return map<void>(m_call("settings.secrets.upsert", input.dump(), true), [](Json) { return Result<void>(); });
    }
    Op<void> remove(std::string name) override {
        const Json input = {{"key", name}};
        return map<void>(m_call("settings.secrets.delete", input.dump(), true), [](Json) { return Result<void>(); });
    }
    Op<SecretCheck> check(std::string name) override {
        const Json input = {{"key", name}};
        return map<SecretCheck>(m_call("settings.secrets.validate", input.dump(), true), [](Json json) -> Result<SecretCheck> {
            const auto status = json.value("status", std::string());
            SecretCheck out;
            out.status = status == "valid" ? SecretCheck::Status::Valid
                       : status == "invalid" ? SecretCheck::Status::Invalid : SecretCheck::Status::Unverifiable;
            out.message = json.value("message", std::string());
            return out;
        });
    }
    std::shared_ptr<SecretSource> source() override { return nullptr; }

private:
    template<class T, class F> static Op<T> map(Op<std::string> call, F f) {
        Completion<T> out;
        auto op = out.operation();
        link(std::move(call), out, [f = std::move(f)](Result<std::string> reply, Completion<T> done) {
            auto json = parsed(std::move(reply));
            if (!json) { done.complete(json.error()); return; }
            done.complete(f(std::move(json).value()));
        });
        return op;
    }
    const SecretCall m_call;
};

} // namespace

namespace secrets {

std::shared_ptr<SecretItems> keychainItems() {
    auto items = std::make_shared<KeychainItems>();
    if (!items->available()) return nullptr;
    return items;
}

std::shared_ptr<SecretItems> memoryItems() { return std::make_shared<MemoryItems>(); }

std::unique_ptr<Secrets> local(std::shared_ptr<SecretItems> items, std::vector<std::string> names, SecretChecker checker) {
    return std::make_unique<LocalSecrets>(std::move(items), std::move(names), std::move(checker));
}

std::unique_ptr<Secrets> server(SecretCall call) { return std::make_unique<ServerSecrets>(std::move(call)); }

} // namespace secrets

} // namespace nodetool
