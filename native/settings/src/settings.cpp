#include "nodetool/settings/settings.h"

#include "nodetool/core/lane.h"

#include <nlohmann/json.hpp>

#include <cstring>
#include <mutex>
#include <set>

namespace nodetool {

namespace settings {

// Thread-safe: `mutex` guards the rows.
class MemoryStore {
public:
    std::mutex mutex;
    std::map<std::string, std::string> values;  // guarded by mutex
    std::set<std::string> alwaysAllow;          // guarded by mutex
};

} // namespace settings

namespace {

using Json = nlohmann::json;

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

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

const char* ruleName(ToolRule rule) { return rule == ToolRule::AlwaysAllow ? "always_allow" : "ask"; }

Result<Json> parsed(const std::string& text) {
    Json json = Json::parse(text, nullptr, false);
    if (json.is_discarded()) return Error{Errc::Corrupt, "the settings reply is not JSON", {}};
    return json;
}

Result<std::vector<std::string>> namesOf(const Json& json) {
    if (!json.is_object() || !json.contains("alwaysAllow") || !json["alwaysAllow"].is_array())
        return Error{Errc::Corrupt, "the settings reply has no alwaysAllow", {}};
    std::vector<std::string> out;
    for (const auto& name : json["alwaysAllow"]) if (name.is_string()) out.push_back(name.get<std::string>());
    return out;
}

// Maps the reply of `op` with `f(Json)` on the completing thread.
template<class T, class R, class F> Op<T> mapJson(Op<R> op, F f) {
    Completion<T> out;
    auto result = out.operation();
    link(std::move(op), out, [f = std::move(f)](Result<R> reply, Completion<T> done) {
        if (!reply) { done.complete(reply.error()); return; }
        std::string text;
        if constexpr (std::is_same_v<R, Bytes>) text = textOf(reply.value());
        else text = std::move(reply).value();
        auto json = parsed(text);
        if (!json) { done.complete(json.error()); return; }
        done.complete(f(std::move(json).value(), text));
    });
    return result;
}

// Thread-safe: m_call is immutable and thread-safe.
class ModuleSettings final : public Settings {
public:
    explicit ModuleSettings(ModuleCall call) : m_call(std::move(call)) {}
    Op<Bytes> list() override {
        return mapJson<Bytes>(m_call("settings.list", "{}", Priority::Interactive),
                              [](Json, const std::string& text) -> Result<Bytes> { return bytesOf(text); });
    }
    Op<void> update(std::map<std::string, std::string> values) override {
        const Json input = {{"settings", values}};
        return mapJson<void>(m_call("settings.update", input.dump(), Priority::Interactive),
                             [](Json, const std::string&) { return Result<void>(); });
    }
    Op<std::vector<std::string>> alwaysAllowed() override {
        return mapJson<std::vector<std::string>>(m_call("settings.toolRules", "{}", Priority::Interactive),
                                                 [](Json json, const std::string&) { return namesOf(json); });
    }
    Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) override {
        if (name.empty()) return failed<std::vector<std::string>>(Error{Errc::Invalid, "a tool rule needs a name", "name"});
        const Json input = {{"name", name}, {"rule", ruleName(rule)}};
        return mapJson<std::vector<std::string>>(m_call("settings.setToolRule", input.dump(), Priority::Interactive),
                                                 [](Json json, const std::string&) { return namesOf(json); });
    }
private:
    const ModuleCall m_call;
};

// The always-allow names of a settings.toolPermissions reply.
Result<std::vector<std::string>> namesOfGroups(const Json& json) {
    if (!json.is_object() || !json.contains("groups")) return Error{Errc::Corrupt, "the reply has no groups", {}};
    std::set<std::string> names;
    for (const auto& group : json["groups"])
        for (const auto& tool : group.value("tools", Json::array()))
            if (tool.value("rule", std::string()) == "always_allow") names.insert(tool.value("name", std::string()));
    return std::vector<std::string>(names.begin(), names.end());
}

// Thread-safe: m_call is immutable and thread-safe.
class ServerSettings final : public Settings {
public:
    explicit ServerSettings(SettingsCall call) : m_call(std::move(call)) {}
    Op<Bytes> list() override {
        return mapJson<Bytes>(m_call("settings.list", "{}", false),
                              [](Json, const std::string& text) -> Result<Bytes> { return bytesOf(text); });
    }
    Op<void> update(std::map<std::string, std::string> values) override {
        const Json input = {{"settings", values}};
        return mapJson<void>(m_call("settings.update", input.dump(), true), [](Json, const std::string&) { return Result<void>(); });
    }
    Op<std::vector<std::string>> alwaysAllowed() override {
        return mapJson<std::vector<std::string>>(m_call("settings.toolPermissions.list", "{}", false),
                                                 [](Json json, const std::string&) { return namesOfGroups(json); });
    }
    Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) override {
        if (name.empty()) return failed<std::vector<std::string>>(Error{Errc::Invalid, "a tool rule needs a name", "name"});
        const Json input = {{"name", name}, {"rule", ruleName(rule)}};
        return mapJson<std::vector<std::string>>(m_call("settings.toolPermissions.set", input.dump(), true),
                                                 [](Json json, const std::string&) { return namesOfGroups(json); });
    }
private:
    const SettingsCall m_call;
};

// Thread-safe: the store is mutex-guarded, and jobs run on m_lane.
class MemorySettings final : public Settings {
public:
    explicit MemorySettings(std::shared_ptr<settings::MemoryStore> store) : m_store(std::move(store)) {}
    ~MemorySettings() override { (void)m_lane.shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }
    Op<Bytes> list() override {
        return m_lane.submit<Bytes>(Priority::Interactive, [store = m_store](std::stop_token) {
            Json rows = Json::array();
            std::lock_guard lock(store->mutex);
            for (const auto& [key, value] : store->values)
                rows.push_back({{"env_var", key}, {"value", value}, {"is_secret", false}});
            return Result<Bytes>(bytesOf(Json{{"settings", rows}}.dump()));
        });
    }
    Op<void> update(std::map<std::string, std::string> values) override {
        return m_lane.submit<void>(Priority::Interactive, [store = m_store, values = std::move(values)](std::stop_token) {
            std::lock_guard lock(store->mutex);
            for (const auto& [key, value] : values) store->values[key] = value;
            return Result<void>();
        });
    }
    Op<std::vector<std::string>> alwaysAllowed() override {
        return m_lane.submit<std::vector<std::string>>(Priority::Interactive, [store = m_store](std::stop_token) {
            std::lock_guard lock(store->mutex);
            return Result<std::vector<std::string>>(std::vector<std::string>(store->alwaysAllow.begin(), store->alwaysAllow.end()));
        });
    }
    Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) override {
        if (name.empty()) return failed<std::vector<std::string>>(Error{Errc::Invalid, "a tool rule needs a name", "name"});
        return m_lane.submit<std::vector<std::string>>(Priority::Interactive, [store = m_store, name = std::move(name), rule](std::stop_token) {
            std::lock_guard lock(store->mutex);
            if (rule == ToolRule::AlwaysAllow) store->alwaysAllow.insert(name);
            else store->alwaysAllow.erase(name);
            return Result<std::vector<std::string>>(std::vector<std::string>(store->alwaysAllow.begin(), store->alwaysAllow.end()));
        });
    }
private:
    // Shared with other instances that stand for later runs of the app.
    std::shared_ptr<settings::MemoryStore> m_store;
    Lane m_lane{1};
};

bool isServerLossError(const Error& err) noexcept {
    return err.code == Errc::Offline || err.code == Errc::Timeout || err.code == Errc::WrongServer ||
           err.code == Errc::Cancelled || (err.code == Errc::Internal && err.retryable);
}

// Thread-safe cancellation handoff between a caller stop_token and the active inner op.
struct StopBridge {
    std::mutex mutex;
    std::weak_ptr<detail::TaskState> inner;  // guarded by mutex
    bool stopRequested = false;              // guarded by mutex

    void bind(std::weak_ptr<detail::TaskState> task) {
        std::shared_ptr<detail::TaskState> cancelNow;
        {
            std::lock_guard lock(mutex);
            inner = std::move(task);
            if (stopRequested) cancelNow = inner.lock();
        }
        if (cancelNow) cancelNow->cancel(false);
    }

    void requestStop() {
        std::shared_ptr<detail::TaskState> cancelNow;
        {
            std::lock_guard lock(mutex);
            stopRequested = true;
            cancelNow = inner.lock();
        }
        if (cancelNow) cancelNow->cancel(false);
    }
};

struct StopBridgeCallback {
    std::shared_ptr<StopBridge> bridge;
    void operator()() const { bridge->requestStop(); }
};

// Thread-safe immutable holder shared between SwitchingSettings and in-flight retries.
struct SwitchingState {
    std::unique_ptr<Settings> local;
    std::unique_ptr<Settings> server;
    std::function<bool()> isServerMode;
};

template<class T, class Invoke>
void dispatchSwitch(const std::shared_ptr<SwitchingState>& state, Completion<T> out, Invoke invoke,
                    int attempt = 0, std::optional<bool> forceServer = std::nullopt) {
    if (out.stopToken().stop_requested()) {
        out.complete(detail::cancelled());
        return;
    }
    const bool useServer = forceServer.value_or(state->isServerMode && state->isServerMode());
    Settings* backend = useServer ? state->server.get() : state->local.get();
    if (!backend) {
        out.complete(Error{Errc::Offline, "no settings backend available", {}});
        return;
    }

    // Shared between the stop callback and this frame so bind/cancel synchronize without races.
    auto bridge = std::make_shared<StopBridge>();
    using StopCb = std::stop_callback<StopBridgeCallback>;
    auto stopReg = std::make_shared<StopCb>(out.stopToken(), StopBridgeCallback{bridge});

    auto op = invoke(*backend);
    auto inner = std::move(op).forward(
        [state, out, invoke = std::move(invoke), attempt, useServer, stopReg](Result<T> reply) mutable {
            if (reply || out.stopToken().stop_requested() || attempt >= 3) {
                out.complete(std::move(reply));
                return;
            }
            if (!useServer && reply.error().code == Errc::ServerOwnsFolder && state->server) {
                dispatchSwitch<T>(state, std::move(out), std::move(invoke), attempt + 1, true);
                return;
            }
            if (useServer && isServerLossError(reply.error()) && state->local) {
                dispatchSwitch<T>(state, std::move(out), std::move(invoke), attempt + 1, false);
                return;
            }
            out.complete(std::move(reply));
        });
    bridge->bind(std::move(inner));
}

// Thread-safe: immutable shared state delegating to thread-safe local and server Settings backends.
class SwitchingSettings final : public Settings {
public:
    SwitchingSettings(std::unique_ptr<Settings> local, std::unique_ptr<Settings> server,
                      std::function<bool()> isServerMode)
        : m_state(std::make_shared<SwitchingState>(
              SwitchingState{std::move(local), std::move(server), std::move(isServerMode)})) {}

    Op<Bytes> list() override {
        Completion<Bytes> out;
        auto op = out.operation();
        dispatchSwitch<Bytes>(m_state, std::move(out), [](Settings& s) { return s.list(); });
        return op;
    }
    Op<void> update(std::map<std::string, std::string> values) override {
        Completion<void> out;
        auto op = out.operation();
        dispatchSwitch<void>(m_state, std::move(out),
                             [values = std::move(values)](Settings& s) { return s.update(values); });
        return op;
    }
    Op<std::vector<std::string>> alwaysAllowed() override {
        Completion<std::vector<std::string>> out;
        auto op = out.operation();
        dispatchSwitch<std::vector<std::string>>(m_state, std::move(out),
                                                 [](Settings& s) { return s.alwaysAllowed(); });
        return op;
    }
    Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) override {
        if (name.empty()) {
            return failed<std::vector<std::string>>(Error{Errc::Invalid, "a tool rule needs a name", "name"});
        }
        Completion<std::vector<std::string>> out;
        auto op = out.operation();
        dispatchSwitch<std::vector<std::string>>(
            m_state, std::move(out),
            [name = std::move(name), rule](Settings& s) { return s.setToolRule(name, rule); });
        return op;
    }

private:
    // Shared with in-flight retry continuations that may outlive this facade.
    std::shared_ptr<SwitchingState> m_state;
};

} // namespace

namespace settings {

std::unique_ptr<Settings> module(ModuleCall call) { return std::make_unique<ModuleSettings>(std::move(call)); }
std::unique_ptr<Settings> server(SettingsCall call) { return std::make_unique<ServerSettings>(std::move(call)); }
std::unique_ptr<Settings> switching(std::unique_ptr<Settings> local, std::unique_ptr<Settings> server,
                                    std::function<bool()> isServerMode) {
    return std::make_unique<SwitchingSettings>(std::move(local), std::move(server), std::move(isServerMode));
}
std::shared_ptr<MemoryStore> memoryStore() { return std::make_shared<MemoryStore>(); }
std::unique_ptr<Settings> memory(std::shared_ptr<MemoryStore> store) { return std::make_unique<MemorySettings>(std::move(store)); }

} // namespace settings

} // namespace nodetool
