#include "nodetool/secrets/secrets.h"

#include "nodetool/core/lane.h"

#include <nodetool/account/keychain_store.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <exception>
#include <map>
#include <mutex>
#include <set>
#include <thread>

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

// Thread-safe: state is owned via std::shared_ptr so worker jobs that outlive a
// timed-out destructor shutdown never access destroyed members. Item calls run
// on a single HostLane worker thread.
class LocalSecrets final : public Secrets {
public:
    LocalSecrets(std::shared_ptr<SecretItems> items, std::vector<std::string> names, SecretChecker checker)
        : m_state(std::make_shared<LocalState>(std::move(items), std::move(names), std::move(checker))),
          m_source(std::make_shared<ItemsSource>(m_state->items)) {
        m_worker = std::thread([state = m_state] { runWorker(state); });
    }
    LocalSecrets(const LocalSecrets&) = delete;
    LocalSecrets& operator=(const LocalSecrets&) = delete;
    ~LocalSecrets() override {
        try {
            std::deque<Job> cancelled;
            {
                std::lock_guard lock(m_state->mutex);
                m_state->stopping = true;
                cancelled.swap(m_state->queue);
            }
            m_state->changed.notify_all();
            for (auto& job : cancelled) {
                if (job.cancel) job.cancel();
            }
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
            bool exited = false;
            {
                std::unique_lock lock(m_state->mutex);
                exited = m_state->ended.wait_until(lock, deadline, [&] { return m_state->exited; });
            }
            if (m_worker.joinable()) {
                if (exited) {
                    m_worker.join();
                } else {
                    // Blocking SecretItems call exceeded shutdown deadline; worker
                    // owns m_state via std::shared_ptr and will clean up on exit.
                    m_worker.detach();
                }
            }
        } catch (...) {
            if (m_worker.joinable()) {
                m_worker.detach();
            }
            std::fputs("nodetool_secrets: LocalSecrets shutdown failed\n", stderr);
        }
    }

    Op<std::vector<SecretInfo>> list() override {
        return submit<std::vector<SecretInfo>>([state = m_state]() -> Result<std::vector<SecretInfo>> {
            std::set<std::string> names(state->names.begin(), state->names.end());
            {
                std::lock_guard lock(state->mutex);
                names.insert(state->extra.begin(), state->extra.end());
            }
            std::vector<SecretInfo> result;
            for (const auto& name : names) result.push_back({name, state->items->read(name).has_value()});
            return result;
        });
    }
    Op<void> set(std::string name, std::string value) override {
        auto clean = trimmed(value);
        if (name.empty() || clean.empty()) return failed<void>(Error{Errc::Invalid, "a key needs a name and a value", "value"});
        return submit<void>([state = m_state, name = std::move(name), clean = std::move(clean)]() -> Result<void> {
            if (!state->items->write(name, clean)) {
                return Error{Errc::Internal, "the credential store refused the key", name};
            }
            {
                std::lock_guard lock(state->mutex);
                state->extra.insert(name);
            }
            return {};
        });
    }
    Op<void> remove(std::string name) override {
        return submit<void>([state = m_state, name = std::move(name)]() -> Result<void> {
            if (!state->items->remove(name)) return Error{Errc::NotFound, "no key is stored", name};
            return {};
        });
    }
    Op<SecretCheck> check(std::string name) override {
        if (!m_state->checker) return failed<SecretCheck>(Error{Errc::Unsupported, "no vendor check in this backend", name});
        Completion<SecretCheck> out;
        auto op = out.operation();
        enqueue(
            [state = m_state, out, name = std::move(name)] {
                if (out.stopToken().stop_requested()) { out.cancel(); return; }
                try {
                    auto value = state->items->read(name);
                    if (!value) {
                        out.complete(SecretCheck{SecretCheck::Status::Invalid, "No key is stored for " + name + "."});
                        return;
                    }
                    link(state->checker(name, std::move(*value)), out,
                         [](Result<SecretCheck> r, Completion<SecretCheck> inner) { inner.complete(std::move(r)); });
                } catch (const std::exception& e) {
                    out.complete(Error{Errc::Internal, e.what(), name});
                } catch (...) {
                    out.complete(Error{Errc::Internal, "secret check threw", name});
                }
            },
            [out] { out.cancel(); });
        return op;
    }
    std::shared_ptr<SecretSource> source() override { return m_source; }

private:
    struct Job {
        std::function<void()> run;
        std::function<void()> cancel;
    };

    // Thread-safe: items, names, and checker are immutable after construction;
    // mutex guards extra, queue, stopping, and exited.
    struct LocalState {
        LocalState(std::shared_ptr<SecretItems> itemsIn, std::vector<std::string> namesIn, SecretChecker checkerIn)
            : items(std::move(itemsIn)), names(std::move(namesIn)), checker(std::move(checkerIn)) {}
        std::shared_ptr<SecretItems> items;
        const std::vector<std::string> names;
        const SecretChecker checker;
        std::mutex mutex;
        std::condition_variable changed;
        std::condition_variable ended;
        std::set<std::string> extra;  // names set in this session, guarded by mutex
        std::deque<Job> queue;        // guarded by mutex
        bool stopping = false;        // guarded by mutex
        bool exited = false;          // guarded by mutex
    };

    template<class T, class F>
    Op<T> submit(F work) {
        Completion<T> out;
        auto op = out.operation();
        enqueue(
            [out, work = std::move(work)]() mutable {
                if (out.stopToken().stop_requested()) { out.cancel(); return; }
                try {
                    out.complete(work());
                } catch (const std::exception& e) {
                    out.complete(Error{Errc::Internal, e.what(), {}});
                } catch (...) {
                    out.complete(Error{Errc::Internal, "secret operation threw", {}});
                }
            },
            [out] { out.cancel(); });
        return op;
    }

    static void runWorker(std::shared_ptr<LocalState> state) {
        setThreadRole(ThreadRole::HostLane);
        for (;;) {
            Job job;
            {
                std::unique_lock lock(state->mutex);
                state->changed.wait(lock, [&] { return state->stopping || !state->queue.empty(); });
                if (state->stopping) break;
                job = std::move(state->queue.front());
                state->queue.pop_front();
            }
            if (job.run) job.run();
        }
        {
            std::lock_guard lock(state->mutex);
            state->exited = true;
        }
        state->ended.notify_all();
    }

    void enqueue(std::function<void()> run, std::function<void()> cancel) {
        bool accepted = false;
        {
            std::lock_guard lock(m_state->mutex);
            if (!m_state->stopping) {
                m_state->queue.push_back({std::move(run), cancel});
                accepted = true;
            }
        }
        if (accepted) {
            m_state->changed.notify_one();
        } else if (cancel) {
            cancel();
        }
    }

    // Shared with the worker thread (native-rules #1, #12): a blocking
    // SecretItems call can outlive LocalSecrets if ~LocalSecrets times out.
    std::shared_ptr<LocalState> m_state;
    std::shared_ptr<SecretSource> m_source;  // shared with the provider host
    std::thread m_worker;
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
            if (!json.is_object()) return Error{Errc::Corrupt, "the server reply is not a JSON object", {}};
            std::vector<SecretInfo> out;
            const auto secrets = json.find("secrets");
            if (secrets != json.end() && secrets->is_array()) {
                for (const auto& row : *secrets) {
                    if (!row.is_object()) continue;
                    const auto key = row.find("key");
                    if (key == row.end() || !key->is_string()) continue;
                    const auto configured = row.find("is_configured");
                    const bool isConfigured = configured != row.end() && configured->is_boolean() && configured->get<bool>();
                    out.push_back({key->get<std::string>(), isConfigured});
                }
            }
            return out;
        });
    }
    Op<void> set(std::string name, std::string value) override {
        auto clean = trimmed(value);
        if (name.empty() || clean.empty()) return failed<void>(Error{Errc::Invalid, "a key needs a name and a value", "value"});
        const Json input = {{"key", name}, {"value", clean}};
        return map<void>(m_call("settings.secrets.upsert", input.dump(-1, ' ', false, Json::error_handler_t::replace), true),
                         [](Json) { return Result<void>(); });
    }
    Op<void> remove(std::string name) override {
        const Json input = {{"key", name}};
        return map<void>(m_call("settings.secrets.delete", input.dump(-1, ' ', false, Json::error_handler_t::replace), true),
                         [](Json) { return Result<void>(); });
    }
    Op<SecretCheck> check(std::string name) override {
        const Json input = {{"key", name}};
        return map<SecretCheck>(m_call("settings.secrets.validate", input.dump(-1, ' ', false, Json::error_handler_t::replace), true),
                                [](Json json) -> Result<SecretCheck> {
            if (!json.is_object()) return Error{Errc::Corrupt, "the server reply is not a JSON object", {}};
            const auto statusIt = json.find("status");
            const std::string status = statusIt != json.end() && statusIt->is_string() ? statusIt->get<std::string>() : std::string();
            const auto messageIt = json.find("message");
            SecretCheck out;
            out.status = status == "valid" ? SecretCheck::Status::Valid
                       : status == "invalid" ? SecretCheck::Status::Invalid : SecretCheck::Status::Unverifiable;
            out.message = messageIt != json.end() && messageIt->is_string() ? messageIt->get<std::string>() : std::string();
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
            try {
                done.complete(f(std::move(json).value()));
            } catch (const std::exception& e) {
                done.complete(Error{Errc::Corrupt, e.what(), {}});
            } catch (...) {
                done.complete(Error{Errc::Corrupt, "failed to decode server secret reply", {}});
            }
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
