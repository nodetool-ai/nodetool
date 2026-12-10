// Settings: the module backend over a fake module call, the server backend
// over a fake tRPC call, and the memory fake.
#include "nodetool/settings/settings.h"
#include "nodetool/session/session.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <cstring>
#include <iostream>
#include <set>
#include <stdexcept>
#include <thread>
#include <vector>

using namespace nodetool;
using Json = nlohmann::json;
namespace {
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }

template<class T> Op<T> ready(Result<T> value) {
    Completion<T> c;
    auto op = c.operation();
    c.complete(std::move(value));
    return op;
}
Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

// A stand-in for the module: the rules of settings-module.ts in a set.
void module() {
    std::set<std::string> rules;
    std::vector<std::string> procedures;
    auto settings = settings::module([&](std::string procedure, std::string input, Priority) {
        procedures.push_back(procedure);
        const Json in = Json::parse(input);
        if (procedure == "settings.setToolRule") {
            if (in["rule"] == "always_allow") rules.insert(in["name"].get<std::string>());
            else rules.erase(in["name"].get<std::string>());
        }
        if (procedure == "settings.update") {
            require(in["settings"]["FONT_PATH"] == "/f", "update sends the rows");
            return ready<Bytes>(bytesOf(R"({"message":"Settings updated successfully"})"));
        }
        if (procedure == "settings.list") return ready<Bytes>(bytesOf(R"({"settings":[]})"));
        if (procedure == "settings.toolRules" || procedure == "settings.setToolRule")
            return ready<Bytes>(bytesOf(Json{{"alwaysAllow", std::vector<std::string>(rules.begin(), rules.end())}}.dump()));
        return ready<Bytes>(Error{Errc::NotFound, "no procedure", procedure});
    });
    auto after = settings->setToolRule("web_fetch", ToolRule::AlwaysAllow).wait();
    require(after && after.value() == std::vector<std::string>{"web_fetch"}, "set answers the names");
    auto listed = settings->alwaysAllowed().wait();
    require(listed && listed.value() == std::vector<std::string>{"web_fetch"}, "toolRules");
    require(settings->setToolRule("web_fetch", ToolRule::Ask).wait().value().empty(), "ask removes");
    require(!settings->setToolRule("", ToolRule::Ask).wait(), "an empty name is refused");
    require(settings->update({{"FONT_PATH", "/f"}}).wait().has_value(), "update");
    require(settings->list().wait().has_value(), "list");
    require(procedures.front() == "settings.setToolRule", "the module procedure names");
}

void corrupt() {
    auto settings = settings::module([](std::string, std::string, Priority) { return ready<Bytes>(bytesOf("{}")); });
    auto listed = settings->alwaysAllowed().wait();
    require(!listed && listed.error().code == Errc::Corrupt, "a reply without alwaysAllow is Corrupt");
    auto refused = settings::module([](std::string, std::string, Priority) {
        return ready<Bytes>(Error{Errc::Unauthorized, "host setting", {}});
    })->update({{"X", "1"}}).wait();
    require(!refused && refused.error().code == Errc::Unauthorized, "a module error passes through");

    // Non-array groups must return Corrupt instead of throwing nlohmann::json::type_error.
    auto badGroups = settings::server([](std::string, std::string, bool) {
        return ready<std::string>(std::string(R"({"groups":null})"));
    })->alwaysAllowed().wait();
    require(!badGroups && badGroups.error().code == Errc::Corrupt, "null groups is Corrupt");

    // Wrong-typed or null tools/rule/name entries are ignored safely without throwing.
    auto mixedGroups = settings::server([](std::string, std::string, bool) {
        return ready<std::string>(std::string(R"({"groups":[
            null,
            {"tools":null},
            {"tools":[null, 42, {"rule":null,"name":"x"}, {"rule":123,"name":"y"},
                      {"rule":"always_allow","name":null}, {"rule":"always_allow","name":99},
                      {"rule":"always_allow","name":"web_fetch"}]}]})"));
    })->alwaysAllowed().wait();
    require(mixedGroups && mixedGroups.value() == std::vector<std::string>{"web_fetch"},
            "malformed group/tool fields are skipped safely");

    // Invalid UTF-8 bytes in update/setToolRule serialize with replacement instead of throwing.
    std::string sentInput;
    auto utf8Safe = settings::server([&](std::string, std::string input, bool) {
        sentInput = std::move(input);
        return ready<std::string>(std::string(R"({"groups":[]})"));
    });
    const std::string badUtf8 = "bad\xFFvalue";
    require(utf8Safe->update({{"KEY", badUtf8}}).wait().has_value(), "invalid UTF-8 update does not throw");
    require(!sentInput.empty(), "invalid UTF-8 update serialized");
    require(utf8Safe->setToolRule(badUtf8, ToolRule::AlwaysAllow).wait().has_value(),
            "invalid UTF-8 setToolRule does not throw");
}

void server() {
    std::vector<std::pair<std::string, bool>> calls;
    auto settings = settings::server([&](std::string procedure, std::string, bool mutation) {
        calls.emplace_back(procedure, mutation);
        return ready<std::string>(std::string(R"({"groups":[{"id":"web","title":"Web","tools":[
            {"name":"web_fetch","description":"","category":"external","rule":"always_allow"},
            {"name":"browser","description":"","category":"external","rule":"ask"}]}]})"));
    });
    auto listed = settings->alwaysAllowed().wait();
    require(listed && listed.value() == std::vector<std::string>{"web_fetch"}, "server list reads the groups");
    require(settings->setToolRule("web_fetch", ToolRule::AlwaysAllow).wait().has_value(), "server set");
    require(calls.back() == std::pair<std::string, bool>{"settings.toolPermissions.set", true}, "set is a mutation");
}

void sessionTest() {
    class ScriptedTransport final : public session::Transport {
    public:
        void send(session::Request req, session::Sink, session::Reply reply, std::stop_token) override {
            if (req.url.find("settings.toolPermissions.list") != std::string::npos ||
                req.url.find("settings.toolPermissions.set") != std::string::npos) {
                reply(session::Response{
                    200,
                    {{"content-type", "application/json"}},
                    R"({"result":{"data":{"groups":[{"id":"web","title":"Web","tools":[)"
                    R"({"name":"web_fetch","description":"","category":"external","rule":"always_allow"}]}]}}})",
                    true});
                return;
            }
            reply(session::Response{200, {{"content-type", "application/json"}}, R"({"result":{"data":{"settings":[]}}})", true});
        }
        ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }
        void watchSession(std::function<bool()>, std::function<void()>) override {}
    };
    session::SessionOptions opts;
    opts.baseUrl = "http://127.0.0.1:18080";
    opts.transport = std::make_unique<ScriptedTransport>();
    auto created = session::ServerSession::create(std::move(opts));
    require(created.has_value(), "session create");
    auto s = settings::server(created.value());
    auto listed = s->alwaysAllowed().wait();
    require(listed && listed.value() == std::vector<std::string>{"web_fetch"}, "session settings list");
    require(created.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
            ShutdownStatus::Complete, "session shutdown");
}

void memory() {
    auto store = settings::memoryStore();
    {
        auto first = settings::memory(store);
        require(first->setToolRule("web_fetch", ToolRule::AlwaysAllow).wait().has_value(), "set");
    }
    auto second = settings::memory(store);
    require(second->alwaysAllowed().wait().value() == std::vector<std::string>{"web_fetch"}, "a later instance reads the rule");
}

// Many threads set and read rules at once (TSan).
void concurrent() {
    auto store = settings::memoryStore();
    auto a = settings::memory(store);
    auto b = settings::memory(store);
    std::vector<std::thread> threads;
    std::atomic<int> failures{0};
    for (int t = 0; t < 8; ++t) {
        threads.emplace_back([&, t] {
            auto& s = t % 2 ? *a : *b;
            for (int i = 0; i < 50; ++i) {
                if (!s.setToolRule("tool" + std::to_string(t), ToolRule::AlwaysAllow).wait()) ++failures;
                if (!s.alwaysAllowed().wait()) ++failures;
                if (!s.update({{"K" + std::to_string(t), std::to_string(i)}}).wait()) ++failures;
            }
        });
    }
    for (auto& thread : threads) thread.join();
    require(failures == 0 && a->alwaysAllowed().wait().value().size() == 8, "all rules stored");
}
} // namespace

int main(int argc, char** argv) {
    try {
        const std::string which = argc > 1 ? argv[1] : "";
        if (which == "module") module();
        else if (which == "corrupt") corrupt();
        else if (which == "server") server();
        else if (which == "session") sessionTest();
        else if (which == "memory") memory();
        else if (which == "concurrent") concurrent();
        else { std::cerr << "unknown case " << which << "\n"; return 2; }
        std::cout << "ok " << which << "\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << "\n";
        return 1;
    } catch (...) {
        std::cerr << "FAIL: unknown exception\n";
        return 1;
    }
}
