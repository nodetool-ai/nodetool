// Settings: the module backend over a fake module call, the server backend
// over a fake tRPC call, and the memory fake.
#include "nodetool/settings/settings.h"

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

// Ownership-aware switching routes between local and server backends and retries
// cleanly across Local -> Server (ServerOwnsFolder) and Server -> Local (Offline) races.
void switching() {
    std::atomic<bool> serverMode{false};
    std::atomic<bool> localRacedToServer{false};
    std::atomic<bool> serverDown{false};
    std::set<std::string> localRules;
    std::set<std::string> serverRules;
    int localCalls = 0;
    int serverCalls = 0;

    auto local = settings::module([&](std::string procedure, std::string input, Priority) -> Op<Bytes> {
        ++localCalls;
        if (localRacedToServer.load()) {
            return ready<Bytes>(Error{Errc::ServerOwnsFolder, "server owns folder", {}});
        }
        const Json in = Json::parse(input);
        if (procedure == "settings.setToolRule") {
            if (in["rule"] == "always_allow") localRules.insert(in["name"].get<std::string>());
            else localRules.erase(in["name"].get<std::string>());
        }
        if (procedure == "settings.update") {
            return ready<Bytes>(bytesOf(R"({"message":"ok"})"));
        }
        if (procedure == "settings.list") {
            return ready<Bytes>(bytesOf(R"({"settings":[]})"));
        }
        return ready<Bytes>(bytesOf(Json{{"alwaysAllow", std::vector<std::string>(localRules.begin(), localRules.end())}}.dump()));
    });

    auto server = settings::server([&](std::string procedure, std::string input, bool) -> Op<std::string> {
        ++serverCalls;
        if (serverDown.load()) {
            return ready<std::string>(Error{Errc::Offline, "server stopped", {}, true});
        }
        const Json in = Json::parse(input);
        if (procedure == "settings.toolPermissions.set") {
            if (in["rule"] == "always_allow") serverRules.insert(in["name"].get<std::string>());
            else serverRules.erase(in["name"].get<std::string>());
        }
        if (procedure == "settings.update") {
            return ready<std::string>(std::string(R"({"message":"ok"})"));
        }
        if (procedure == "settings.list") {
            return ready<std::string>(std::string(R"({"settings":[]})"));
        }
        Json tools = Json::array();
        for (const auto& name : serverRules) {
            tools.push_back({{"name", name}, {"description", ""}, {"category", "external"}, {"rule", "always_allow"}});
        }
        return ready<std::string>(Json{{"groups", {{{"id", "web"}, {"title", "Web"}, {"tools", tools}}}}}.dump());
    });

    auto s = settings::switching(std::move(local), std::move(server), [&] { return serverMode.load(); });

    // Local mode.
    auto r1 = s->setToolRule("web_fetch", ToolRule::AlwaysAllow).wait();
    require(r1 && r1.value() == std::vector<std::string>{"web_fetch"}, "local set");
    require(localCalls == 1 && serverCalls == 0, "only local called in local mode");

    // Local -> Server race: mode reader still false, local returns ServerOwnsFolder -> retries on server.
    localRacedToServer.store(true);
    auto r2 = s->setToolRule("browser", ToolRule::AlwaysAllow).wait();
    require(r2 && r2.value() == std::vector<std::string>{"browser"}, "retried onto server on ServerOwnsFolder");
    require(localCalls == 2 && serverCalls == 1, "fell through from local to server");

    // Server mode directly.
    serverMode.store(true);
    auto r3 = s->update({{"FONT_PATH", "/f"}}).wait();
    require(r3.has_value(), "server update");
    require(localCalls == 2 && serverCalls == 2, "only server called in server mode");

    // Server -> Local race: mode reader still true, server returns Offline -> retries on local.
    localRacedToServer.store(false);
    serverDown.store(true);
    auto r4 = s->alwaysAllowed().wait();
    require(r4 && r4.value() == std::vector<std::string>{"web_fetch"}, "retried onto local on server Offline");
    require(localCalls == 3 && serverCalls == 3, "fell through from server to local");
}
} // namespace

int main(int argc, char** argv) {
    const std::string which = argc > 1 ? argv[1] : "";
    try {
        if (which == "module") module();
        else if (which == "corrupt") corrupt();
        else if (which == "server") server();
        else if (which == "memory") memory();
        else if (which == "concurrent") concurrent();
        else if (which == "switching") switching();
        else { std::cerr << "unknown case " << which << "\n"; return 2; }
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << which << ": " << e.what() << "\n";
        return 1;
    }
    std::cout << "ok " << which << "\n";
    return 0;
}
