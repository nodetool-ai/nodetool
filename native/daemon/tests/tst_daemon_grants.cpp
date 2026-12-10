// tst_daemon_grants (daemon.md section 12, row S4): the grants of section 5.
// The rule table and the manifest parser are checked in process. The project
// scope, the events and the changes of 5.5 run against the real daemon with
// `mini` sessions.
#include "daemon_test.h"

#include "grants.h"

#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <regex>
#include <set>

using namespace dt;
using server::GrantSet;
using server::MethodClass;
using server::MethodRule;
using server::Scope;
using wire::ErrorCode;

namespace {

// ---- in process ------------------------------------------------------------

GrantSet grantsOf(const Json& data) {
    return okValue(GrantSet::fromManifest(Json{{"id", "tst-app"}, {"capabilities", {{"data", data}}}}.dump()), "manifest");
}

// Every grant of 5.1 with one value, in project P1 only or in every project.
Json everyRow(const Json& projects) {
    return {{"projects", projects},
            {"documents", {{"read", {"timeline"}}, {"write", {"workflow"}}}},
            {"rows", {{"read", {"asset"}}, {"write", {"thread"}}}},
            {"assets", {{"write", {"metadata"}}}},
            {"settings", {{"read", {"theme", "app.x.*"}}, {"write", {"app.x.*"}}}},
            {"secrets", {{"read", {"FAL_API_KEY"}}, {"write", {"MY_KEY"}}}}};
}

// True when the dispatcher's check accepts the request.
bool allowed(const GrantSet& grants, const std::string& method, const Json& params = Json::object(), const std::string& payload = {},
             const std::string& sessionProject = {}) {
    const MethodRule* rule = server::findMethodRule(method);
    require(rule != nullptr, method + " has a rule");
    const auto refusal = server::authorize(grants, grants.scope("1", sessionProject), *rule, params, payload);
    require(!refusal || refusal->code == ErrorCode::GrantDenied, method + " is refused with grant_denied only");
    return !refusal.has_value();
}

// The method names of the plan's catalogue: the first cell of each table row of section 7.
std::vector<std::string> planMethods() {
    const std::string plan = readFile(NODETOOL_DAEMON_PLAN);
    const auto begin = plan.find("## 7. Method catalogue");
    const auto end = plan.find("\n## 8.", begin);
    require(begin != std::string::npos && end != std::string::npos, "the plan has section 7");
    std::vector<std::string> out;
    std::istringstream lines(plan.substr(begin, end - begin));
    const std::regex name("`([a-z]+\\.[A-Za-z]+)`");
    for (std::string line; std::getline(lines, line);) {
        if (!line.starts_with("| `")) continue;
        const std::string cell = line.substr(1, line.find('|', 1) - 1);
        for (std::sregex_iterator it(cell.begin(), cell.end(), name), last; it != last; ++it) out.push_back((*it)[1]);
    }
    return out;
}

// The method names the server sources hold as string literals. A lane
// procedure that is no method is in `laneOnly`.
std::vector<std::string> sourceMethods() {
    static const std::set<std::string> namespaces{"documents", "rows", "settings", "secrets", "assets", "projects", "threads",
                                                  "messages", "workflows", "entities", "changes", "session", "daemon"};
    static const std::set<std::string> laneOnly{"assets.get", "projects.get", "threads.delete", "entities.delete", "workflows.delete"};
    std::set<std::string> found;
    const std::regex literal("\"([a-z]+)\\.([A-Za-z]+)\"");
    for (const auto& entry : fs::directory_iterator(NODETOOL_DAEMON_SERVER_SOURCES)) {
        const std::string file = entry.path().filename().string();
        if ((entry.path().extension() != ".cpp" && entry.path().extension() != ".h") || file.starts_with("grants.")) continue;
        std::istringstream lines(readFile(entry.path()));
        for (std::string line; std::getline(lines, line);) {
            if (line.starts_with("#include")) continue;
            for (std::sregex_iterator it(line.begin(), line.end(), literal), last; it != last; ++it) {
                const std::string method = (*it)[1].str() + "." + (*it)[2].str();
                if (namespaces.contains((*it)[1]) && !laneOnly.contains(method)) found.insert(method);
            }
        }
    }
    return {found.begin(), found.end()};
}

// Every method of the catalogue has a grant rule and a class, every
// project-scoped method has a scope rule, and the audit inspected methods.
void audit() {
    const auto plan = planMethods();
    const auto source = sourceMethods();
    require(plan.size() >= 30, "the audit read the plan's catalogue, found " + std::to_string(plan.size()));
    require(source.size() >= 10, "the audit read the server sources, found " + std::to_string(source.size()));
    std::vector<std::string> catalogue = plan;
    catalogue.insert(catalogue.end(), source.begin(), source.end());
    const auto rules = server::methodRules();
    require(!rules.empty(), "the rule table has rules");
    const auto problems = server::auditMethods(catalogue, rules);
    std::string all;
    for (const auto& problem : problems) all += problem + "; ";
    require(problems.empty(), "audit: " + all);
    std::cout << "audit: " << plan.size() << " plan methods, " << source.size() << " source methods, " << rules.size() << " rules" << std::endl;

    // The user-scoped class is exactly the list of 5.4, with daemon.stop.
    std::size_t projectScoped = 0;
    for (const MethodRule& rule : rules) {
        const std::string_view m = rule.method;
        const bool user = m.starts_with("settings.") || m.starts_with("secrets.") || m.starts_with("session.") || m == "daemon.status" ||
                          m == "daemon.stop" || m == "changes.unsubscribe" || m.starts_with("triggers.") || m.starts_with("jobs.") ||
                          m.starts_with("runs.") || m.starts_with("workflows.example");
        require((rule.cls == MethodClass::UserScoped) == user, std::string(m) + " is in the class of 5.4");
        if (rule.cls == MethodClass::ProjectScoped) ++projectScoped;
    }
    require(projectScoped > 0, "the audit inspected project-scoped methods");

    // The audit fails on a method without a rule, and on a project-scoped rule without a scope rule.
    catalogue.emplace_back("rows.exportEverything");
    const auto missing = server::auditMethods(catalogue, rules);
    require(missing.size() == 1 && missing.front().find("rows.exportEverything") != std::string::npos, "a method with no rule fails the audit");
    std::vector<MethodRule> broken(rules.begin(), rules.end());
    broken.push_back({"rows.unscoped", MethodClass::ProjectScoped, server::GrantRule::KindRead, {}, server::ScopeRule::None});
    broken.push_back({"rows.open", MethodClass::ProjectScoped, server::GrantRule::None, {}, server::ScopeRule::OperationInput});
    require(server::auditMethods(plan, broken).size() == 2, "a project-scoped rule with no scope rule or no grant rule fails the audit");
    require(server::findMethodRule("rows.exportEverything") == nullptr, "a method with no rule has no rule to dispatch");
}

// One case for each row of 5.1, allowed and denied.
void grantRows() {
    const GrantSet limited = grantsOf(everyRow({"P1"}));
    const GrantSet star = grantsOf(everyRow("*"));
    // projects
    require(limited.scope("1", {}).covers("P1") && !limited.scope("1", {}).covers("P2"), "projects: a list covers its ids only");
    require(star.scope("1", {}).covers("P2"), "projects: * covers every project");
    require(allowed(limited, "session.setProject", {{"projectId", "P1"}}) && !allowed(limited, "session.setProject", {{"projectId", "P2"}}),
            "projects: session.setProject stays inside the list");
    const GrantSet session = grantsOf(everyRow("session"));
    require(session.scope("1", "P7").covers("P7") && !session.scope("1", "P7").covers("P1") && !session.scope("1", {}).covers("P1"),
            "projects: session is the session project");
    // documents.read
    for (const char* method : {"documents.load", "rows.loadDocument", "documents.versions", "rows.get", "rows.getMany", "rows.list"}) {
        require(allowed(limited, method, {{"kind", "timeline"}}), std::string("documents.read allows ") + method);
        require(!allowed(limited, method, {{"kind", "workflow"}}), std::string("documents.read denies ") + method + " of another kind");
    }
    require(allowed(limited, "changes.subscribe", {{"kinds", {"timeline", "asset"}}}) &&
            !allowed(limited, "changes.subscribe", {{"kinds", {"timeline", "script"}}}) &&
            !allowed(limited, "changes.subscribe", {{"kinds", {"timeline"}}, {"projectId", "P2"}}),
            "events need a read grant on every kind and a project in scope");
    // documents.write
    require(allowed(limited, "documents.save", {{"kind", "workflow"}}) && !allowed(limited, "documents.save", {{"kind", "timeline"}}),
            "documents.write: save");
    for (const char* method : {"documents.create", "documents.remove", "documents.rename"}) {
        require(allowed(star, method, {{"kind", "workflow"}}) && !allowed(star, method, {{"kind", "timeline"}}),
                std::string("documents.write: ") + method);
        require(allowed(limited, method, {{"kind", "workflow"}}), std::string(method) + " takes the scope as an input (S5), so the dispatcher lets a project list through");
    }
    require(allowed(star, "projects.assignDocument", {{"type", "workflow"}}) && !allowed(star, "projects.assignDocument", {{"type", "timeline"}}) &&
            !allowed(star, "projects.assignDocument", {{"type", "entity"}}), "documents.write: projects.assignDocument");
    // rows.read
    require(allowed(limited, "rows.get", {{"kind", "asset"}}) && allowed(limited, "rows.list", {{"kind", "asset"}}) &&
            !allowed(limited, "rows.get", {{"kind", "job"}}) && !allowed(limited, "rows.getMany", {{"kind", "thread"}}), "rows.read");
    // A row read of a document kind needs documents.read, whatever rows.read says.
    require(GrantSet::fromManifest(R"({"capabilities":{"data":{"rows":{"read":["timeline"]}}}})").has_value() == false,
            "rows.read never names a document kind");
    // rows.write
    for (const char* method : {"threads.create", "threads.update", "threads.remove"}) {
        require(allowed(star, method), std::string("rows.write allows ") + method);
    }
    for (const char* method : {"messages.create", "workflows.create", "workflows.remove", "entities.upsert", "entities.update",
                               "entities.remove", "projects.create", "projects.update", "projects.remove"}) {
        require(!allowed(star, method), std::string("rows.write denies ") + method);
    }
    // assets.write
    require(allowed(star, "assets.updateMetadata") && !allowed(star, "assets.import") && !allowed(star, "assets.replaceBytes") &&
            !allowed(star, "assets.stage"), "assets.write: metadata only");
    const GrantSet allAssets = grantsOf({{"projects", "*"}, {"assets", {{"write", {"import", "metadata", "bytes"}}}}});
    require(allowed(grantsOf({{"projects", "*"}, {"assets", {{"write", {"bytes"}}}}}), "assets.stage"), "assets.stage with bytes");
    require(allowed(allAssets, "assets.import", {{"handle", "h"}}) &&
            !allowed(allAssets, "assets.import", {{"handle", "h"}, {"source", "/etc/hosts"}}),
            "assets.import refuses host source for untrusted sessions");
    require(allowed(allAssets, "assets.replaceBytes", {{"id", "a"}, {"handle", "h"}}) &&
            !allowed(allAssets, "assets.replaceBytes", {{"id", "a"}, {"handle", "h"}, {"source", "/etc/hosts"}}),
            "assets.replaceBytes refuses host source for untrusted sessions");
    require(!allowed(allAssets, "assets.relinkExternal", {{"id", "a"}, {"path", "/etc/hosts"}}) &&
            allowed(GrantSet::trusted(), "assets.relinkExternal", {{"id", "a"}, {"path", "/etc/hosts"}}),
            "assets.relinkExternal is trusted-only");
    // settings.read
    require(allowed(limited, "settings.list") && !allowed(limited, "settings.toolRules") &&
            allowed(grantsOf({{"settings", {{"read", {"tool_rules"}}}}}), "settings.toolRules") &&
            !allowed(grantsOf(Json::object()), "settings.list"), "settings.read");
    const MethodRule* listRule = server::findMethodRule("settings.list");
    Json none;
    std::string settings = R"({"settings":[{"env_var":"theme"},{"env_var":"app.x.color"},{"env_var":"app.y.color"},{"env_var":"FONT_PATH"}]})";
    server::filterReply(limited, *need(std::optional(listRule), "rule"), none, settings);
    require(settings == R"({"settings":[{"env_var":"theme"},{"env_var":"app.x.color"}]})", "settings.list is filtered: " + settings);
    // settings.write
    require(allowed(limited, "settings.update", {}, R"({"settings":{"app.x.color":"red"}})") &&
            !allowed(limited, "settings.update", {}, R"({"settings":{"app.x.color":"red","theme":"dark"}})") &&
            !allowed(limited, "settings.update", {}, "{}") && !allowed(limited, "settings.setToolRule"), "settings.write on every key");
    // settings.get and settings.delete check every key of payload.keys.
    require(allowed(limited, "settings.get", {}, R"({"keys":["theme","app.x.color"]})") &&
            !allowed(limited, "settings.get", {}, R"({"keys":["theme","FONT_PATH"]})") &&
            !allowed(limited, "settings.get", {}, R"({"keys":[]})") && !allowed(limited, "settings.get", {}, R"({"keys":[1]})") &&
            !allowed(limited, "settings.get", {}, "{}"), "settings.get needs settings.read on every key");
    require(allowed(limited, "settings.delete", {}, R"({"keys":["app.x.color"]})") &&
            !allowed(limited, "settings.delete", {}, R"({"keys":["app.x.color","theme"]})") &&
            !allowed(limited, "settings.delete", {}, R"({"keys":[]})") && !allowed(limited, "settings.delete", {}, "{}"),
            "settings.delete needs settings.write on every key");
    // secrets.read
    require(allowed(limited, "secrets.get", {{"name", "FAL_API_KEY"}}) && !allowed(limited, "secrets.get", {{"name", "OPENAI_API_KEY"}}) &&
            allowed(limited, "secrets.list") && !allowed(grantsOf(Json::object()), "secrets.list"), "secrets.read");
    Json secrets = {{"secrets", {{{"name", "FAL_API_KEY"}, {"configured", true}}, {{"name", "OPENAI_API_KEY"}, {"configured", true}}}}};
    std::string empty;
    server::filterReply(limited, *server::findMethodRule("secrets.list"), secrets, empty);
    require(secrets.at("secrets").size() == 1 && secrets.at("secrets")[0].at("name") == "FAL_API_KEY", "secrets.list is filtered");
    // secrets.write
    require(allowed(limited, "secrets.set", {{"name", "MY_KEY"}}) && allowed(limited, "secrets.remove", {{"name", "MY_KEY"}}) &&
            !allowed(limited, "secrets.set", {{"name", "FAL_API_KEY"}}) && !allowed(limited, "secrets.remove", {{"name", "FAL_API_KEY"}}),
            "secrets.write");
    // The session methods.
    require(allowed(limited, "daemon.status") && allowed(limited, "changes.unsubscribe") && allowed(limited, "session.updateManifest") &&
            !allowed(limited, "daemon.stop") && !allowed(GrantSet::trusted(), "session.updateManifest") && allowed(GrantSet::trusted(), "daemon.stop"),
            "session methods");
    // Everything is off unless the manifest turns it on.
    const GrantSet nothing = okValue(GrantSet::fromManifest(R"({"id":"x"})"), "a manifest without capabilities.data");
    for (const MethodRule& rule : server::methodRules()) {
        const bool open = rule.grant == server::GrantRule::None || rule.grant == server::GrantRule::MiniOnly ||
                          rule.grant == server::GrantRule::SessionProject;
        require(allowed(nothing, std::string(rule.method), {{"kind", "timeline"}, {"kinds", {"timeline"}}, {"name", "X"}, {"type", "timeline"}},
                        R"({"settings":{"a":"b"}})") == open, std::string(rule.method) + " is off without a grant");
    }
}

void manifestErrors() {
    for (const char* text : {"not json", "[]", R"({"capabilities":[]})", R"({"capabilities":{"data":{"projects":7}}})",
                             R"({"capabilities":{"data":{"documents":{"read":["asset"]}}}})",
                             R"({"capabilities":{"data":{"rows":{"write":["job"]}}}})",
                             R"({"capabilities":{"data":{"assets":{"write":["delete"]}}}})",
                             R"({"capabilities":{"data":{"secrets":{"read":["FAL_*"]}}}})",
                             R"({"capabilities":{"data":{"settings":{"read":"theme"}}}})"}) {
        const auto parsed = GrantSet::fromManifest(text);
        require(!parsed && parsed.error().code == Errc::Invalid, std::string("refused: ") + text);
    }
    require(grantsOf(everyRow("session")).toJson("P9").at("projects") == Json::array({"P9"}), "welcome.grants names the session project");
    require(GrantSet::trusted().toJson({}) == Json({{"trusted", true}}), "a trusted session reports {trusted: true}");
}

// ---- against the daemon ----------------------------------------------------

struct Grounds {
    fs::path dir;
    fs::path work;
    fs::path database;
    Json a;
    Json b;
    std::string project(const Json& side) const { return side.at("projectId").get<std::string>(); }
    std::string timeline(const Json& side) const { return side.at("timeline").at("id").get<std::string>(); }
};

Grounds makeGrounds(const std::string& tag) {
    Grounds g;
    g.dir = freshDir(tag);
    g.work = freshDir(tag + "-work");
    g.database = g.dir / "nodetool.sqlite3";
    const fs::path out = g.dir / "fixture.json";
    require(runProcess({NODETOOL_DAEMON_NODE, NODETOOL_DAEMON_GRANTS_FIXTURE_SCRIPT, g.database.string(), g.work.string()}, out) == 0,
            "the grants fixture script failed");
    const Json fixture = Json::parse(readFile(out));
    g.a = fixture.at("a");
    g.b = fixture.at("b");
    return g;
}

void finishGrounds(const Grounds& g) {
    stopDaemon(g.database);
    std::error_code ec;
    fs::remove_all(g.dir, ec);
    fs::remove_all(g.work, ec);
}

fs::path writeManifest(const Grounds& g, const std::string& name, const Json& data) {
    const fs::path path = g.work / (name + ".manifest.json");
    std::ofstream(path, std::ios::binary) << Json{{"id", name}, {"capabilities", {{"data", data}}}}.dump(2);
    return path;
}

wire::Hello miniHello(const Grounds& g, const fs::path& manifest, const std::string& project) {
    wire::Hello hello;
    hello.client = {"tst-mini", "0", static_cast<std::int64_t>(transport::selfPid()), ""};
    hello.database = g.database.string();
    hello.instance = hex32();
    hello.userId = "1";
    hello.app.kind = wire::AppIdentity::Kind::Mini;
    hello.app.id = "tst-app";
    hello.app.manifestPath = manifest.string();
    hello.app.manifestHash = wire::sha256Hex(readFile(manifest));
    if (!project.empty()) hello.projectId = project;
    return hello;
}

Raw mini(const Grounds& g, const fs::path& manifest, const std::string& project = {}) {
    auto [raw, first] = Raw::openWith(g.database, miniHello(g, manifest, project));
    require(first.type == wire::FrameType::Welcome, "a mini session is welcomed: " + first.header.dump());
    return std::move(raw);
}

wire::Response ask(Raw& raw, const std::string& method, Json params = Json::object(), std::string_view payload = {},
                   std::string* body = nullptr) {
    return raw.response(raw.request(method, std::move(params), payload), nullptr, body);
}

bool denied(const wire::Response& reply) { return refusedWith(reply, ErrorCode::GrantDenied); }

std::string why(const wire::Response& reply) { return reply.error ? reply.error->message : std::string("ok"); }

// The data grants of the app the cases share: project of the session, the
// documents, and the rows of a chat.
Json appData() {
    return {{"projects", "session"},
            {"documents", {{"read", {"timeline", "workflow"}}, {"write", {"timeline", "workflow"}}}},
            {"rows", {{"read", {"asset", "thread", "message", "project"}}}},
            {"settings", {{"read", {"FONT_PATH"}}, {"write", {"FONT_PATH"}}}},
            {"secrets", {{"read", {"FAL_API_KEY"}}}}};
}

// Q25: a mini session saves and renames a JS script and an application with documents.write on the kind.
void scriptAndApplicationKinds() {
    const Grounds g = makeGrounds("grants-new-kinds");
    auto keeper = connect(g.database);
    Json data = appData();
    data["documents"] = {{"read", Json::array()}, {"write", {"jsscript", "application"}}};
    Raw granted = mini(g, writeManifest(g, "kinds", data), g.project(g.a));
    Raw other = mini(g, writeManifest(g, "app", appData()), g.project(g.a));
    for (const char* kind : {"jsscript", "application"}) {
        const std::string name(kind);
        const auto params = [&](const Json& side) {
            Json out = saveParams(side.at(name).at("id").get<std::string>(), side.at(name).at("updatedAt").get<std::string>(), hex32());
            out["kind"] = name;
            return out;
        };
        const std::string body = Json{{"name", "Saved " + name}}.dump();
        const auto refused = ask(other, "documents.save", params(g.a), body);
        require(denied(refused), name + ": a save without documents.write on the kind is denied: " + why(refused));
        const auto outside = ask(granted, "documents.save", params(g.b), body);
        require(denied(outside), name + ": a save in another project is denied: " + why(outside));
        const auto saved = ask(granted, "documents.save", params(g.a), body);
        require(saved.ok() && saved.result.at("projectId") == g.project(g.a), name + ": a save with the grant: " + why(saved));
        const auto renamed = ask(granted, "documents.rename", {{"kind", name}, {"id", g.a.at(name).at("id")}, {"name", "Renamed " + name}});
        require(renamed.ok(), name + ": a rename with the grant: " + why(renamed));
        const std::string table = name == "jsscript" ? "js_scripts" : "applications";
        require(sqlText(g.database, "SELECT name FROM " + table + " WHERE id = '" + g.a.at(name).at("id").get<std::string>() + "'") == "Renamed " + name &&
                sqlText(g.database, "SELECT name FROM " + table + " WHERE id = '" + g.b.at(name).at("id").get<std::string>() + "'") != "Saved " + name,
                name + ": only the row in scope changed");
    }
    close(keeper);
    stopDaemon(g.database);
}

Json eventOf(const std::string& kind, const std::string& id, const std::string& project) {
    wire::ChangeEvent event;
    event.kind = kind;
    event.id = id;
    if (!project.empty()) event.projectId = project;
    event.change = wire::Change::Updated;
    event.revision = wire::Revision{"2026-01-01T00:00:00.000Z", 1};
    event.writerInstance = hex32();
    event.ownerId = "1";
    return {{"event", wire::toJson(event)}};
}

// The event frames that arrive until the connection is quiet.
std::vector<wire::EventFrame> eventsOf(Raw& raw, std::vector<wire::Frame> seen = {}, milliseconds quiet = milliseconds(400)) {
    while (auto frame = raw.read(quiet)) seen.push_back(std::move(*frame));
    std::vector<wire::EventFrame> out;
    for (const auto& frame : seen) {
        if (frame.type == wire::FrameType::Event) out.push_back(okValue(wire::parseEventFrame(frame.header), "event frame"));
    }
    return out;
}

// 5.3: a hash mismatch, a manifest that does not parse, and the welcome of a mini session.
void identity() {
    const Grounds g = makeGrounds("grants-identity");
    auto keeper = connect(g.database);
    const fs::path manifest = writeManifest(g, "app", appData());
    wire::Hello wrong = miniHello(g, manifest, g.project(g.a));
    wrong.app.manifestHash = std::string(64, '0');
    auto [refused, first] = Raw::openWith(g.database, wrong);
    require(first.type == wire::FrameType::Goodbye, "a hash mismatch ends the handshake");
    const auto bye = okValue(wire::parseGoodbye(first.header), "goodbye");
    require(bye.error && bye.error->code == ErrorCode::ManifestMismatch, "a hash mismatch answers manifest_mismatch");
    const Json byeData = bye.error.has_value() ? bye.error->data : Json();
    require(byeData.is_object() && byeData.value("daemonHash", std::string()) == wire::sha256Hex(readFile(manifest)),
            "manifest_mismatch carries data.daemonHash (4.5): " + byeData.dump());

    const fs::path bad = g.work / "bad.manifest.json";
    std::ofstream(bad) << R"({"capabilities":{"data":{"documents":{"read":["everything"]}}}})";
    auto [refused2, second] = Raw::openWith(g.database, miniHello(g, bad, {}));
    const auto bye2 = okValue(wire::parseGoodbye(second.header), "goodbye");
    require(second.type == wire::FrameType::Goodbye && bye2.error && bye2.error->code == ErrorCode::Validation,
            "a manifest that does not parse answers validation");
    auto [refused3, third] = Raw::openWith(g.database, miniHello(g, g.work / "missing.json", {}));
    require(third.type == wire::FrameType::Goodbye, "a manifest that is missing ends the handshake");

    Raw app = mini(g, manifest, g.project(g.a));
    require(app.welcome.grants.at("trusted") == false && app.welcome.grants.at("projects") == Json::array({g.project(g.a)}) &&
            app.welcome.grants.at("documents").at("read") == Json::array({"timeline", "workflow"}), "welcome.grants is the effective set");
    require(denied(ask(app, "daemon.stop")), "a mini session cannot stop the daemon");
    Raw trusted = Raw::open(g.database);
    require(trusted.welcome.grants == Json({{"trusted", true}}) && denied(ask(trusted, "session.updateManifest", {{"manifestHash", "x"}})),
            "session.updateManifest is for mini sessions only");
    require(refusedWith(ask(trusted, "rows.exportEverything"), ErrorCode::Unsupported), "a method with no rule is refused");
    close(keeper);
    finishGrounds(g);
}

// Kind and verb grants on the methods the daemon serves, and the user-scoped
// class: a "projects": "session" app reads a setting, a secret and daemon.status.
void kindsAndUserScope() {
    const Grounds g = makeGrounds("grants-kinds");
    auto keeper = connect(g.database);
    Raw app = mini(g, writeManifest(g, "app", {{"projects", "session"},
                                               {"documents", {{"read", {"workflow"}}}},
                                               {"rows", {{"read", {"asset"}}}},
                                               {"settings", {{"read", {"FONT_PATH"}}, {"write", {"FONT_PATH"}}}},
                                               {"secrets", {{"read", {"FAL_API_KEY"}}}}}), g.project(g.a));
    const std::string timeline = g.timeline(g.a);
    require(denied(ask(app, "rows.get", {{"kind", "timeline"}, {"id", timeline}})), "rows.get of a timeline is denied without documents.read");
    require(denied(ask(app, "documents.load", {{"kind", "timeline"}, {"id", timeline}})), "documents.load of a kind with no grant");
    require(denied(ask(app, "rows.loadDocument", {{"kind", "timeline"}, {"id", timeline}})), "rows.loadDocument of a kind with no grant");
    require(denied(ask(app, "documents.save", saveParams(timeline, g.a.at("timeline").at("updatedAt").get<std::string>(), hex32()), timelineBody("x"))),
            "documents.save without documents.write");
    require(denied(ask(app, "rows.get", {{"kind", "thread"}, {"id", g.a.at("threadId")}})), "rows.get of a kind with no rows.read");
    require(denied(ask(app, "changes.subscribe", {{"kinds", {"timeline"}}})), "changes.subscribe of a kind with no read grant");
    const std::string workflow = g.a.at("workflow").at("id").get<std::string>();
    require(ask(app, "documents.load", {{"kind", "workflow"}, {"id", workflow}}).ok(), "documents.load with documents.read");
    require(ask(app, "rows.get", {{"kind", "workflow"}, {"id", workflow}}).ok(), "rows.get of a document kind with documents.read");
    require(ask(app, "rows.get", {{"kind", "asset"}, {"id", g.a.at("assetIds")[0]}}).ok(), "rows.get with rows.read");

    // User-scoped methods carry no project rule.
    Raw trusted = Raw::open(g.database);
    // The folder of a project is a workspace row: a trusted host reads it, an app never.
    std::string projectRow;
    require(ask(trusted, "rows.get", {{"kind", "project"}, {"id", g.project(g.a)}}, {}, &projectRow).ok(), "a trusted session reads the project");
    const std::string workspaceId = Json::parse(projectRow).value("workspace_id", std::string());
    std::string workspaceRow;
    const auto folder = ask(trusted, "rows.get", {{"kind", "workspace"}, {"id", workspaceId}}, {}, &workspaceRow);
    require(folder.ok() && !workspaceId.empty() && Json::parse(workspaceRow).value("id", std::string()) == workspaceId,
            "a trusted session reads the folder row: " + why(folder) + " " + workspaceRow);
    require(denied(ask(app, "rows.get", {{"kind", "workspace"}, {"id", workspaceId}})), "an app reads no folder row");
    // The Files group of a local host lists the owner's folders to find nested ones (native/host-files).
    std::string folderRows;
    const auto folders = ask(trusted, "rows.list", {{"kind", "workspace"}, {"query", Json::object()}}, {}, &folderRows);
    const Json folderList = Json::parse(folderRows, nullptr, false);
    const bool listsTheFolder = folderList.is_array() && std::any_of(folderList.begin(), folderList.end(), [&](const Json& row) {
        return row.value("id", std::string()) == workspaceId;
    });
    require(folders.ok() && listsTheFolder, "a trusted session lists the folder rows: " + why(folders) + " " + folderRows);
    require(denied(ask(app, "rows.list", {{"kind", "workspace"}, {"query", Json::object()}})), "an app lists no folder rows");
    require(ask(trusted, "settings.update", Json::object(), R"({"settings":{"FONT_PATH":"/grants/fonts","MODEL_FOLDERS":"/grants/models"}})").ok(),
            "a trusted session writes two settings");
    std::string listed;
    const auto list = ask(app, "settings.list", Json::object(), "{}", &listed);
    require(list.ok() && listed.find("/grants/fonts") != std::string::npos, "the app reads its setting: " + why(list) + " " + listed);
    require(listed.find("MODEL_FOLDERS") == std::string::npos, "settings.list shows only the granted keys");
    require(ask(app, "settings.update", Json::object(), R"({"settings":{"FONT_PATH":"/grants/app"}})").ok(), "the app writes its setting");
    require(denied(ask(app, "settings.update", Json::object(), R"({"settings":{"MODEL_FOLDERS":"/x"}})")), "a setting key with no write grant");
    require(denied(ask(app, "settings.toolRules", Json::object(), "{}")), "settings.toolRules needs settings.read on tool_rules");
    std::string got;
    const auto get = ask(app, "settings.get", Json::object(), R"({"keys":["FONT_PATH"]})", &got);
    require(get.ok() && got == R"({"settings":{"FONT_PATH":"/grants/app"}})", "the app reads its key: " + why(get) + " " + got);
    require(denied(ask(app, "settings.get", Json::object(), R"({"keys":["FONT_PATH","MODEL_FOLDERS"]})")), "settings.get of a key with no read grant");
    require(denied(ask(app, "settings.delete", Json::object(), R"({"keys":["MODEL_FOLDERS"]})")), "settings.delete of a key with no write grant");
    require(ask(app, "daemon.status").ok(), "the app reads daemon.status");
    // secrets.v1 ships in S3. The grant check precedes the backend, so the answer is never grant_denied for a granted name.
    const auto secret = ask(app, "secrets.get", {{"name", "FAL_API_KEY"}});
    require(!denied(secret), "the app may read its secret: " + why(secret));
    require(denied(ask(app, "secrets.get", {{"name", "OPENAI_API_KEY"}})), "a secret name with no grant");
    require(denied(ask(app, "secrets.set", {{"name", "FAL_API_KEY"}, {"value", "v"}})), "secrets.set without secrets.write");
    // documents.create checks the project of the new document against the scope (S5): a loose document is outside it.
    require(denied(ask(app, "documents.create", {{"kind", "workflow"}})), "documents.create outside the scope");
    close(keeper);
    finishGrounds(g);
}

// 5.4: the project of one row, a list page, a move in both directions.
void projectScope() {
    const Grounds g = makeGrounds("grants-scope");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const std::string projectB = g.project(g.b);
    Raw app = mini(g, writeManifest(g, "app", appData()), projectA);
    Raw trusted = Raw::open(g.database);

    // Get.
    std::string body;
    require(ask(app, "documents.load", {{"kind", "timeline"}, {"id", g.timeline(g.a)}}, {}, &body).ok(), "a document of the session project");
    for (const char* method : {"documents.load", "rows.loadDocument", "rows.get", "documents.versions"}) {
        const auto reply = ask(app, method, {{"kind", "timeline"}, {"id", g.timeline(g.b)}});
        require(denied(reply), std::string(method) + " of a document in another project is denied: " + why(reply));
    }
    require(denied(ask(app, "rows.get", {{"kind", "asset"}, {"id", g.b.at("assetIds")[0]}})), "rows.get of an asset in another project");
    require(denied(ask(app, "rows.get", {{"kind", "project"}, {"id", projectB}})), "rows.get of another project");
    require(ask(app, "rows.get", {{"kind", "project"}, {"id", projectA}}).ok(), "rows.get of the session project");
    require(ask(trusted, "documents.load", {{"kind", "timeline"}, {"id", g.timeline(g.b)}}).ok(), "a trusted session is not limited");

    // List: without the scope the first page is rows of project B only.
    const Json query = {{"page_size", 5}};
    std::string page;
    require(ask(trusted, "rows.list", {{"kind", "asset"}, {"query", query}}, {}, &page).ok(), "trusted list");
    const Json unscoped = Json::parse(page).at("assets");
    require(unscoped.size() == 5, "the unscoped page is full");
    for (const auto& asset : unscoped) require(asset.at("project_id") == projectB, "the unscoped page holds rows of project B");
    require(ask(app, "rows.list", {{"kind", "asset"}, {"query", query}}, {}, &page).ok(), "scoped list");
    const Json scoped = Json::parse(page).at("assets");
    require(scoped.size() == 3, "the scoped page holds the three assets of project A, got " + std::to_string(scoped.size()));
    for (const auto& asset : scoped) require(asset.at("project_id") == projectA, "the scoped page holds rows of project A only");
    require(denied(ask(app, "rows.list", {{"kind", "asset"}, {"query", {{"project_id", projectB}}}})), "a list of another project is denied");
    require(ask(app, "rows.list", {{"kind", "project"}}, {}, &page).ok(), "list projects");
    require(page.find(projectA) != std::string::npos && page.find(projectB) == std::string::npos, "rows.list of projects holds the session project only");
    // getMany answers the rows in scope.
    require(ask(app, "rows.getMany", {{"kind", "asset"}, {"ids", {g.a.at("assetIds")[0], g.b.at("assetIds")[0]}}}, {}, &page).ok(), "getMany");
    require(Json::parse(page).size() == 1 && Json::parse(page)[0].at("project_id") == projectA, "rows.getMany answers the rows in scope");

    // Save, and a move in both directions.
    const auto saved = ask(app, "documents.save", saveParams(g.timeline(g.a), g.a.at("timeline").at("updatedAt").get<std::string>(), hex32()), timelineBody("in scope"));
    require(saved.ok(), "a save in the session project: " + why(saved));
    const auto outside = ask(app, "documents.save", saveParams(g.timeline(g.b), g.b.at("timeline").at("updatedAt").get<std::string>(), hex32()), timelineBody("outside"));
    require(denied(outside), "a save in another project is denied: " + why(outside));
    require(sqlText(g.database, "SELECT count(*) FROM timeline_sequences WHERE document LIKE '%outside%'") == "0", "the denied save wrote nothing");
    const auto move = [&](Raw& raw, const Json& side, const std::string& target) {
        Json params = saveParams(side.at("workflow").at("id").get<std::string>(), side.at("workflow").at("updatedAt").get<std::string>(), hex32());
        params["kind"] = "workflow";
        const Json graph = {{"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}, {"project_id", target}};
        return ask(raw, "documents.save", params, graph.dump());
    };
    const auto out = move(app, g.a, projectB);
    require(denied(out), "a move out of the scope is denied: " + why(out));
    const auto in = move(app, g.b, projectA);
    require(denied(in), "a move into the scope from another project is denied: " + why(in));
    require(sqlText(g.database, "SELECT project_id FROM nodetool_workflows WHERE id = '" + g.a.at("workflow").at("id").get<std::string>() + "'") == projectA &&
            sqlText(g.database, "SELECT project_id FROM nodetool_workflows WHERE id = '" + g.b.at("workflow").at("id").get<std::string>() + "'") == projectB,
            "no denied move changed a project");
    const auto same = move(app, g.a, projectA);
    require(same.ok(), "a workflow save inside the scope: " + why(same));
    const auto trustedMove = move(trusted, g.b, projectA);
    require(trustedMove.ok(), "a trusted session moves a workflow: " + why(trustedMove));
    close(keeper);
    finishGrounds(g);
}

// 5.4 on documents.create and documents.remove: the project of the stored
// document, and the project a create writes to.
void lifecycleScope() {
    const Grounds g = makeGrounds("grants-lifecycle");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const std::string projectB = g.project(g.b);
    Raw app = mini(g, writeManifest(g, "app", appData()), projectA);
    const std::string workflowA = g.a.at("workflow").at("id").get<std::string>();
    const std::string workflowB = g.b.at("workflow").at("id").get<std::string>();
    const auto workflows = [&](const std::string& where) { return sqlText(g.database, "SELECT count(*) FROM nodetool_workflows WHERE " + where); };

    // Remove: a workflow of another project stays, and one of the session project goes.
    const auto across = ask(app, "documents.remove", {{"kind", "workflow"}, {"id", workflowB}});
    require(denied(across), "documents.remove of a workflow in another project is denied: " + why(across));
    require(workflows("id = '" + workflowB + "'") == "1", "the denied remove deleted nothing");
    const auto timelineAcross = ask(app, "documents.remove", {{"kind", "timeline"}, {"id", g.timeline(g.b)}});
    require(denied(timelineAcross), "documents.remove of a timeline in another project is denied: " + why(timelineAcross));

    // Create with the id of a stored document of another project: no answer carries that document.
    std::string body;
    const Json existing = {{"id", g.timeline(g.b)}, {"name", "Taken"}};
    const auto taken = ask(app, "documents.create", {{"kind", "timeline"}, {"projectId", projectA}}, existing.dump(), &body);
    require(denied(taken), "documents.create with the id of a document in another project is denied: " + why(taken));
    require(body.find(g.timeline(g.b)) == std::string::npos, "the denied create answers no document");

    // Create of a workflow: the scope covers the project the insert reads, in either spelling.
    const Json graph = {{"nodes", Json::array()}, {"edges", Json::array()}};
    const Json split = {{"name", "Split"}, {"graph", graph}, {"projectId", projectA}, {"project_id", projectB}};
    const auto smuggled = ask(app, "documents.create", {{"kind", "workflow"}}, split.dump());
    require(denied(smuggled), "a workflow create that names a second project is denied: " + why(smuggled));
    require(workflows("name = 'Split'") == "0", "the denied create wrote nothing");
    const Json inScope = {{"name", "Made"}, {"graph", graph}};
    const auto made = ask(app, "documents.create", {{"kind", "workflow"}, {"projectId", projectA}}, inScope.dump(), &body);
    require(made.ok(), "a workflow create in the session project: " + why(made));
    const std::string madeId = made.result.at("id").get<std::string>();
    require(!madeId.empty() && !made.result.at("revision").at("updatedAt").get<std::string>().empty(),
            "documents.create of a workflow answers its id and revision: " + made.result.dump());
    require(Json::parse(body).at("id") == madeId, "the payload is the workflow row");
    require(workflows("id = '" + madeId + "' AND project_id = '" + projectA + "'") == "1", "the workflow is in the session project");

    const auto own = ask(app, "documents.remove", {{"kind", "workflow"}, {"id", workflowA}});
    require(own.ok(), "documents.remove of a workflow in the session project: " + why(own));
    require(workflows("id = '" + workflowA + "'") == "0" && workflows("id = '" + workflowB + "'") == "1", "only the workflow in scope is gone");
    close(keeper);
    finishGrounds(g);
}

// A message has no project column: its project is the project of its thread.
void messages() {
    const Grounds g = makeGrounds("grants-messages");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const std::string projectB = g.project(g.b);
    Raw app = mini(g, writeManifest(g, "app", appData()), projectA);
    require(ask(app, "rows.get", {{"kind", "message"}, {"id", g.a.at("messageId")}}).ok(), "a message of a thread in the session project");
    const auto get = ask(app, "rows.get", {{"kind", "message"}, {"id", g.b.at("messageId")}});
    require(denied(get), "a message of a thread in another project is denied on get: " + why(get));
    std::string page;
    require(ask(app, "rows.list", {{"kind", "message"}, {"query", {{"thread_id", g.a.at("threadId")}}}}, {}, &page).ok() &&
            page.find("hello a") != std::string::npos, "the messages of a thread in the session project");
    const auto list = ask(app, "rows.list", {{"kind", "message"}, {"query", {{"thread_id", g.b.at("threadId")}}}});
    require(denied(list), "the messages of a thread in another project are denied on list: " + why(list));
    require(ask(app, "rows.getMany", {{"kind", "message"}, {"ids", {g.a.at("messageId"), g.b.at("messageId")}}}, {}, &page).ok() &&
            page.find("hello a") != std::string::npos && page.find("hello b") == std::string::npos, "rows.getMany joins through the thread");
    require(denied(ask(app, "rows.get", {{"kind", "thread"}, {"id", g.b.at("threadId")}})), "a thread in another project");

    // As an event: the operation that makes a message event sets the project of the thread.
    Raw publisher = Raw::open(g.database);
    const Json sub = app.call("changes.subscribe", {{"kinds", {"message", "timeline"}}});
    (void)publisher.call("test.publish", eventOf("message", g.b.at("messageId"), projectB));
    (void)publisher.call("test.publish", eventOf("message", "no-project", {}));
    (void)publisher.call("test.publish", eventOf("timeline", g.timeline(g.b), projectB));
    (void)publisher.call("test.publish", eventOf("message", g.a.at("messageId"), projectA));
    (void)publisher.call("test.publish", eventOf("timeline", g.timeline(g.a), projectA));
    const auto events = eventsOf(app);
    require(events.size() == 2, "two events are in scope, got " + std::to_string(events.size()));
    require(need(events[0].event, "an event").id == g.a.at("messageId").get<std::string>() &&
            need(events[1].event, "an event").id == g.timeline(g.a), "the events of the session project arrive");
    // An event the grants refuse is no event for the connection: the chain has no gap.
    require(events[0].prev == sub.at("head").get<std::uint64_t>() && events[1].prev == events[0].seq, "the prev chain of the subscription holds");
    close(keeper);
    finishGrounds(g);
}

// rows.write.v1 under a project scope (7.6, 5.4): the operation checks the
// project of the row it loads, and a message event names the project of its thread.
void rowWrites() {
    const Grounds g = makeGrounds("grants-row-writes");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const std::string projectB = g.project(g.b);
    Json data = appData();
    data["rows"]["write"] = {"thread", "message", "project"};
    Raw app = mini(g, writeManifest(g, "app", data), projectA);
    const std::string threadA = g.a.at("threadId");
    const std::string threadB = g.b.at("threadId");
    const Json sub = app.call("changes.subscribe", {{"kinds", {"message", "thread"}}});

    const auto outside = ask(app, "messages.create", {{"thread_id", threadB}, {"role", "user"}, {"content", "denied b"}});
    require(denied(outside), "a message for a thread in another project is denied: " + why(outside));
    require(denied(ask(app, "threads.update", {{"id", threadB}, {"title", "denied"}})), "a rename of a thread in another project");
    require(denied(ask(app, "threads.remove", {{"id", threadB}})), "a remove of a thread in another project");
    require(denied(ask(app, "threads.create", {{"project_id", projectB}, {"title", "denied"}})), "a thread made in another project");
    // The scope is the session's: a scope in the request does not widen it.
    require(denied(ask(app, "threads.update", {{"id", threadB}, {"title", "denied"}, {"scope", {{"projects", "*"}}}})),
            "a scope in the request is replaced");
    require(sqlText(g.database, "SELECT count(*) FROM nodetool_messages WHERE content LIKE '%denied b%'") == "0" &&
            sqlText(g.database, "SELECT count(*) FROM nodetool_threads WHERE title = 'denied'") == "0", "the denied writes wrote nothing");
    // A project write checks the project it loads against the scope of the session.
    require(denied(ask(app, "projects.update", {{"id", projectB}, {"patch", {{"name", "denied"}}}})), "a rename of another project");
    require(denied(ask(app, "projects.remove", {{"id", projectB}})), "a remove of another project");
    require(sqlText(g.database, "SELECT count(*) FROM projects WHERE id = '" + projectB + "' AND deleted_at IS NULL AND name <> 'denied'") == "1",
            "the denied project writes wrote nothing");
    // No grant on the kind: grant_denied before the operation.
    require(denied(ask(app, "workflows.remove", {{"id", g.a.at("workflow").at("id")}})), "rows.write names no workflow");

    std::string body;
    const auto inside = ask(app, "messages.create", {{"thread_id", threadA}, {"role", "user"}, {"content", "allowed a"}}, {}, &body);
    require(inside.ok(), "a message for a thread in the session project: " + why(inside));
    const std::string messageId = Json::parse(body).at("id");
    // The message event can arrive before the response of the rename.
    std::vector<wire::Frame> seen;
    require(app.response(app.request("threads.update", {{"id", threadA}, {"title", "renamed a"}}), &seen).ok(),
            "a rename of a thread in the session project");
    const auto events = eventsOf(app, std::move(seen));
    require(events.size() == 2, "the message and the thread event arrive, got " + std::to_string(events.size()));
    const auto renamed = ask(app, "projects.update", {{"id", projectA}, {"patch", {{"name", "renamed a"}}}});
    require(renamed.ok() && sqlText(g.database, "SELECT name FROM projects WHERE id = '" + projectA + "'") == "renamed a",
            "a rename of the session project: " + why(renamed));
    const auto& message = need(events[0].event, "an event");
    require(message.kind == "message" && message.id == messageId && message.projectId == projectA,
            "the message event names the project of its thread");
    require(need(events[1].event, "an event").kind == "thread" && events[0].prev == sub.at("head").get<std::uint64_t>(),
            "the thread event follows on the chain of the subscription");
    close(keeper);
    finishGrounds(g);
}

// 5.5: a project change removes queued events, revokes a subscription and denies a queued request.
void projectChange() {
    const Grounds g = makeGrounds("grants-project-change");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const std::string projectB = g.project(g.b);
    Raw app = mini(g, writeManifest(g, "app", appData()), projectA);
    const std::uint64_t wide = app.call("changes.subscribe", {{"kinds", {"timeline"}}}).at("sub");
    const std::uint64_t narrow = app.call("changes.subscribe", {{"kinds", {"timeline"}}, {"projectId", projectA}}).at("sub");
    // One batch: an event of project A is queued for both subscriptions, a save
    // of project A waits in the scheduler, then the project changes.
    const auto ids = app.burst({{"test.publish", eventOf("timeline", g.timeline(g.a), projectA), ""},
                                {"documents.save", saveParams(g.timeline(g.a), g.a.at("timeline").at("updatedAt").get<std::string>(), hex32()), timelineBody("queued")},
                                {"documents.load", Json{{"kind", "timeline"}, {"id", g.timeline(g.a)}}, ""},
                                {"session.setProject", Json{{"projectId", projectB}}, ""}});
    std::vector<wire::Frame> frames;
    const auto changed = app.response(ids[3], &frames);
    require(changed.ok() && changed.result.at("grants").at("projects") == Json::array({projectB}), "session.setProject answers the new grants");
    std::map<std::uint64_t, wire::Response> replies;
    for (const auto& frame : frames) {
        if (frame.type != wire::FrameType::Response) continue;
        auto reply = okValue(wire::parseResponse(frame.header), "response");
        replies.emplace(reply.id, std::move(reply));
    }
    require(replies.contains(ids[1]) && denied(replies.at(ids[1])), "the queued save is denied");
    require(replies.contains(ids[2]) && denied(replies.at(ids[2])), "the queued read is denied");
    require(sqlText(g.database, "SELECT count(*) FROM timeline_sequences WHERE document LIKE '%queued%'") == "0", "the denied save wrote nothing");
    const auto events = eventsOf(app, frames);
    bool revoked = false;
    bool baseline = false;
    for (const auto& frame : events) {
        const wire::ChangeEvent event = need(frame.event, "no mark is expected");
        require(event.id != g.timeline(g.a), "the queued event of the old project was removed");
        if (frame.sub == narrow && event.change == wire::Change::Revoked) revoked = true;
        if (frame.sub == wide && event.change == wire::Change::Resync && event.id.empty()) baseline = true;
    }
    require(revoked, "the subscription of the old project is closed with one revoked frame");
    require(baseline, "the subscription that stays gets a baseline in place of its removed events");
    require(status(*keeper).at("subscriptions").get<int>() == 1, "one subscription is left");
    // The session reads the new project and not the old one.
    require(ask(app, "documents.load", {{"kind", "timeline"}, {"id", g.timeline(g.b)}}).ok(), "the new project is readable");
    require(denied(ask(app, "documents.load", {{"kind", "timeline"}, {"id", g.timeline(g.a)}})), "the old project is not");
    Raw publisher = Raw::open(g.database);
    (void)publisher.call("test.publish", eventOf("timeline", g.timeline(g.a), projectA));
    (void)publisher.call("test.publish", eventOf("timeline", g.timeline(g.b), projectB));
    const auto later = eventsOf(app);
    require(later.size() == 1 && later[0].sub == wide && need(later[0].event, "an event").id == g.timeline(g.b),
            "after the change the events of the new project arrive");
    close(keeper);
    finishGrounds(g);
}

// 5.5: a manifest swap removes queued events, revokes a subscription and denies a queued request.
void manifestSwap() {
    const Grounds g = makeGrounds("grants-manifest-swap");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const fs::path manifest = writeManifest(g, "app", appData());
    Raw app = mini(g, manifest, projectA);
    const std::uint64_t timelines = app.call("changes.subscribe", {{"kinds", {"timeline"}}}).at("sub");
    const std::uint64_t assets = app.call("changes.subscribe", {{"kinds", {"asset"}}}).at("sub");
    require(denied(ask(app, "rows.get", {{"kind", "job"}, {"id", "none"}})), "jobs are not granted before the swap");
    // The reloaded app reads no timeline any more, and reads jobs.
    Json next = appData();
    next["documents"] = {{"read", {"workflow"}}, {"write", {"workflow"}}};
    next["rows"]["read"] = {"asset", "job"};
    (void)writeManifest(g, "app", next);
    const std::string hash = wire::sha256Hex(readFile(manifest));
    const auto mismatch = ask(app, "session.updateManifest", {{"manifestHash", std::string(64, 'f')}});
    const Json mismatchData = mismatch.error.has_value() ? mismatch.error->data : Json();
    require(refusedWith(mismatch, ErrorCode::ManifestMismatch) && mismatchData.is_object() &&
                mismatchData.value("daemonHash", std::string()) == hash,
            "session.updateManifest with another hash answers manifest_mismatch with data.daemonHash");
    require(ask(app, "documents.load", {{"kind", "timeline"}, {"id", g.timeline(g.a)}}).ok(), "a refused swap keeps the grants");
    const auto ids = app.burst({{"test.publish", eventOf("timeline", g.timeline(g.a), projectA), ""},
                                {"test.publish", eventOf("asset", g.a.at("assetIds")[0], projectA), ""},
                                {"documents.save", saveParams(g.timeline(g.a), g.a.at("timeline").at("updatedAt").get<std::string>(), hex32()), timelineBody("queued")},
                                {"documents.load", Json{{"kind", "timeline"}, {"id", g.timeline(g.a)}}, ""},
                                {"session.updateManifest", Json{{"manifestHash", hash}}, ""}});
    std::vector<wire::Frame> frames;
    const auto swapped = app.response(ids[4], &frames);
    require(swapped.ok() && swapped.result.at("grants").at("documents").at("read") == Json::array({"workflow"}),
            "session.updateManifest answers the new grants: " + why(swapped));
    std::map<std::uint64_t, wire::Response> replies;
    for (const auto& frame : frames) {
        if (frame.type != wire::FrameType::Response) continue;
        auto reply = okValue(wire::parseResponse(frame.header), "response");
        replies.emplace(reply.id, std::move(reply));
    }
    require(replies.contains(ids[2]) && denied(replies.at(ids[2])), "the queued save is denied");
    require(replies.contains(ids[3]) && denied(replies.at(ids[3])), "the queued read is denied");
    const auto events = eventsOf(app, frames);
    std::size_t revoked = 0;
    std::size_t assetEvents = 0;
    for (const auto& frame : events) {
        const wire::ChangeEvent event = need(frame.event, "no mark is expected");
        require(event.id != g.timeline(g.a), "the queued event the new set does not cover was removed");
        if (frame.sub == timelines && event.change == wire::Change::Revoked) ++revoked;
        if (frame.sub == assets && event.id == g.a.at("assetIds")[0].get<std::string>()) ++assetEvents;
    }
    require(revoked == 1, "the subscription the new set does not cover is closed with one revoked frame");
    require(assetEvents == 1, "the queued event the new set covers stays");
    require(denied(ask(app, "documents.load", {{"kind", "timeline"}, {"id", g.timeline(g.a)}})), "the new set is in force");
    require(!denied(ask(app, "rows.get", {{"kind", "job"}, {"id", "none"}})), "a grant the new manifest adds is in force");
    require(denied(ask(app, "changes.subscribe", {{"kinds", {"timeline"}}})), "a new subscription follows the new set");
    close(keeper);
    finishGrounds(g);
}

// 5.5 step 4: a secret request that waits for the master key is checked
// against the new grants. A name the new manifest does not grant is denied,
// and its read never runs.
void manifestSwapWhileKeyLoads() {
    const Grounds g = makeGrounds("grants-key-swap");
    // The answer "no entry" of the key store takes 1.5 s, so the key load is held.
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE", (g.work / "key-store").string());
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE_MODE", "block-read:1500");
    auto keeper = connect(g.database);
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
    unsetEnv("NODETOOL_DAEMON_TEST_KEY_STORE_MODE");
    const fs::path manifest = writeManifest(g, "app", appData());
    Raw app = mini(g, manifest, g.project(g.a));
    const auto get = app.request("secrets.get", {{"name", "FAL_API_KEY"}});
    Json next = appData();
    next["secrets"] = {{"read", Json::array()}};
    (void)writeManifest(g, "app", next);
    const auto swap = app.request("session.updateManifest", {{"manifestHash", wire::sha256Hex(readFile(manifest))}});
    std::vector<wire::Frame> frames;
    const auto swapped = app.response(swap, &frames);
    require(swapped.ok(), "session.updateManifest answers: " + why(swapped));
    bool answered = false;
    for (const auto& frame : frames) {
        if (frame.type != wire::FrameType::Response) continue;
        const auto reply = okValue(wire::parseResponse(frame.header), "response");
        if (reply.id != get) continue;
        answered = true;
        require(denied(reply), "the get of a revoked name is denied: " + why(reply));
    }
    require(answered, "the get that waited for the key is answered at the swap, before the key is loaded");
    close(keeper);
    finishGrounds(g);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"audit", audit}, {"grant-rows", grantRows}, {"manifest-errors", manifestErrors}, {"identity", identity},
                                 {"kinds-and-user-scope", kindsAndUserScope}, {"script-and-application-kinds", scriptAndApplicationKinds}, {"project-scope", projectScope}, {"lifecycle-scope", lifecycleScope}, {"messages", messages}, {"row-writes", rowWrites},
                                 {"project-change", projectChange}, {"manifest-swap", manifestSwap},
                                 {"manifest-swap-while-key-loads", manifestSwapWhileKeyLoads}});
} catch (...) {
    return EXIT_FAILURE;
}
