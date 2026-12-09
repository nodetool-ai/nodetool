#include "nodetool/settings/settings.h"

#include "nodetool/core/lane.h"
#include "nodetool/session/session.h"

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

std::string dumpJson(const Json& value) { return value.dump(-1, ' ', false, Json::error_handler_t::replace); }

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
        return mapJson<void>(m_call("settings.update", dumpJson(input), Priority::Interactive),
                             [](Json, const std::string&) { return Result<void>(); });
    }
    Op<std::vector<std::string>> alwaysAllowed() override {
        return mapJson<std::vector<std::string>>(m_call("settings.toolRules", "{}", Priority::Interactive),
                                                 [](Json json, const std::string&) { return namesOf(json); });
    }
    Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) override {
        if (name.empty()) return failed<std::vector<std::string>>(Error{Errc::Invalid, "a tool rule needs a name", "name"});
        const Json input = {{"name", name}, {"rule", ruleName(rule)}};
        return mapJson<std::vector<std::string>>(m_call("settings.setToolRule", dumpJson(input), Priority::Interactive),
                                                 [](Json json, const std::string&) { return namesOf(json); });
    }
private:
    const ModuleCall m_call;
};

// The always-allow names of a settings.toolPermissions reply.
Result<std::vector<std::string>> namesOfGroups(const Json& json) {
    if (!json.is_object() || !json.contains("groups") || !json["groups"].is_array())
        return Error{Errc::Corrupt, "the reply has no groups", {}};
    std::set<std::string> names;
    for (const auto& group : json["groups"]) {
        if (!group.is_object()) continue;
        const auto toolsIt = group.find("tools");
        if (toolsIt == group.end() || !toolsIt->is_array()) continue;
        for (const auto& tool : *toolsIt) {
            if (!tool.is_object()) continue;
            const auto ruleIt = tool.find("rule");
            if (ruleIt == tool.end() || !ruleIt->is_string() || ruleIt->get_ref<const std::string&>() != "always_allow")
                continue;
            const auto nameIt = tool.find("name");
            if (nameIt != tool.end() && nameIt->is_string()) {
                names.insert(nameIt->get_ref<const std::string&>());
            }
        }
    }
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
        return mapJson<void>(m_call("settings.update", dumpJson(input), true), [](Json, const std::string&) { return Result<void>(); });
    }
    Op<std::vector<std::string>> alwaysAllowed() override {
        return mapJson<std::vector<std::string>>(m_call("settings.toolPermissions.list", "{}", false),
                                                 [](Json json, const std::string&) { return namesOfGroups(json); });
    }
    Op<std::vector<std::string>> setToolRule(std::string name, ToolRule rule) override {
        if (name.empty()) return failed<std::vector<std::string>>(Error{Errc::Invalid, "a tool rule needs a name", "name"});
        const Json input = {{"name", name}, {"rule", ruleName(rule)}};
        return mapJson<std::vector<std::string>>(m_call("settings.toolPermissions.set", dumpJson(input), true),
                                                 [](Json json, const std::string&) { return namesOfGroups(json); });
    }
private:
    const SettingsCall m_call;
};

// Thread-safe: the store is mutex-guarded, and jobs run on m_lane.
class MemorySettings final : public Settings {
public:
    explicit MemorySettings(std::shared_ptr<settings::MemoryStore> store) : m_store(std::move(store)) {}
    MemorySettings(const MemorySettings&) = delete;
    MemorySettings& operator=(const MemorySettings&) = delete;
    ~MemorySettings() override { (void)m_lane.shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }
    Op<Bytes> list() override {
        return m_lane.submit<Bytes>(Priority::Interactive, [store = m_store](std::stop_token) {
            Json rows = Json::array();
            std::lock_guard lock(store->mutex);
            for (const auto& [key, value] : store->values)
                rows.push_back({{"env_var", key}, {"value", value}, {"is_secret", false}});
            return Result<Bytes>(bytesOf(dumpJson(Json{{"settings", rows}})));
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

} // namespace

namespace settings {

std::unique_ptr<Settings> module(ModuleCall call) { return std::make_unique<ModuleSettings>(std::move(call)); }
std::unique_ptr<Settings> server(SettingsCall call) { return std::make_unique<ServerSettings>(std::move(call)); }
std::unique_ptr<Settings> server(std::shared_ptr<nodetool::session::ServerSession> session) {
    return server([session = std::move(session)](std::string procedure, std::string input, bool mutation) {
        if (!session) {
            return failed<std::string>(Error{Errc::Invalid, "settings session is null", {}});
        }
        return session->callTrpc(std::move(procedure), std::move(input), mutation);
    });
}
std::shared_ptr<MemoryStore> memoryStore() { return std::make_shared<MemoryStore>(); }
std::unique_ptr<Settings> memory(std::shared_ptr<MemoryStore> store) { return std::make_unique<MemorySettings>(std::move(store)); }

} // namespace settings

} // namespace nodetool
