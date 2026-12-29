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

// The method names the server sources hold as string literals. A lane
// procedure that is no method is in `laneOnly`.
std::vector<std::string> sourceMethods() {
    static const std::set<std::string> namespaces{"documents", "rows", "settings", "secrets", "assets", "projects", "threads",
                                                  "messages", "workflows", "entities", "changes", "session", "daemon", "sql", "mutations"};
    static const std::set<std::string> laneOnly{"assets.get", "projects.get", "threads.delete", "entities.delete", "workflows.delete"};
    std::set<std::string> found;
    const std::regex literal("\"([a-z]+)\\.([A-Za-z]+(?:\\.[A-Za-z]+)?)\"");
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

// Every method the v2 daemon serves has a grant rule and a class, every
// project-scoped method has a scope rule, and retired v1 methods have no rule.
void audit() {
    const auto source = sourceMethods();
    require(source.size() >= 10, "the audit read the server sources, found " + std::to_string(source.size()));
    const auto rules = server::methodRules();
    require(!rules.empty(), "the rule table has rules");
    const auto problems = server::auditMethods(source, rules);
    std::string all;
    for (const auto& problem : problems) all += problem + "; ";
    require(problems.empty(), "audit: " + all);
    std::cout << "audit: " << source.size() << " source methods, " << rules.size() << " rules" << std::endl;

    // Retired legacy v1 methods must no longer have rules in v2.
    for (const char* retired : {"documents.save", "documents.create", "documents.remove", "documents.rename",
                                "documents.versions", "documents.version", "documents.createVersion",
                                "documents.draft.register", "documents.draft.release",
                                "settings.list", "settings.update", "threads.create", "messages.create",
                                "projects.remove", "projects.update", "projects.assignDocument",
                                "workflows.examples", "runs.list", "assets.writeText"}) {
        require(server::findMethodRule(retired) == nullptr, std::string("retired v1 method still in kRules: ") + retired);
    }

    // The user-scoped class is exactly the list of 5.4, with daemon.stop, triggers, sql, mutations.
    std::size_t projectScoped = 0;
    for (const MethodRule& rule : rules) {
        const std::string_view m = rule.method;
        const bool user = m.starts_with("secrets.") || m.starts_with("session.") || m == "daemon.status" ||
                          m == "daemon.stop" || m == "changes.unsubscribe" || m.starts_with("triggers.") || m.starts_with("jobs.") ||
                          m.starts_with("sql.") || m.starts_with("mutations.");
        require((rule.cls == MethodClass::UserScoped) == user, std::string(m) + " is in the class of 5.4");
        if (rule.cls == MethodClass::ProjectScoped) ++projectScoped;
    }
    require(projectScoped > 0, "the audit inspected project-scoped methods");

    // The audit fails on a method without a rule, and on a project-scoped rule without a scope rule.
    std::vector<std::string> withExtra = source;
    withExtra.emplace_back("rows.exportEverything");
    const auto missing = server::auditMethods(withExtra, rules);
    require(missing.size() == 1 && missing.front().find("rows.exportEverything") != std::string::npos, "a method with no rule fails the audit");
    std::vector<MethodRule> broken(rules.begin(), rules.end());
    broken.push_back({"rows.unscoped", MethodClass::ProjectScoped, server::GrantRule::KindRead, {}, server::ScopeRule::None});
    broken.push_back({"rows.open", MethodClass::ProjectScoped, server::GrantRule::None, {}, server::ScopeRule::OperationInput});
    require(server::auditMethods(source, broken).size() == 2, "a project-scoped rule with no scope rule or no grant rule fails the audit");
    require(server::findMethodRule("rows.exportEverything") == nullptr, "a method with no rule has no rule to dispatch");
}

// One case for each kept v2 row of 5.1, allowed and denied.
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
    for (const char* method : {"documents.load", "rows.loadDocument", "rows.get", "rows.getMany", "rows.list"}) {
        require(allowed(limited, method, {{"kind", "timeline"}}), std::string("documents.read allows ") + method);
        require(!allowed(limited, method, {{"kind", "workflow"}}), std::string("documents.read denies ") + method + " of another kind");
    }
    require(allowed(limited, "changes.subscribe", {{"kinds", {"timeline", "asset"}}}) &&
            !allowed(limited, "changes.subscribe", {{"kinds", {"timeline", "script"}}}) &&
            !allowed(limited, "changes.subscribe", {{"kinds", {"timeline"}}, {"projectId", "P2"}}),
            "events need a read grant on every kind and a project in scope");
    // rows.read
    require(allowed(limited, "rows.get", {{"kind", "asset"}}) && allowed(limited, "rows.list", {{"kind", "asset"}}) &&
            !allowed(limited, "rows.get", {{"kind", "job"}}) && !allowed(limited, "rows.getMany", {{"kind", "thread"}}), "rows.read");
    // A row read of a document kind needs documents.read, whatever rows.read says.
    require(GrantSet::fromManifest(R"({"capabilities":{"data":{"rows":{"read":["timeline"]}}}})").has_value() == false,
            "rows.read never names a document kind");
    // rows.write / sql.* / mutations.* are trusted-only
    for (const char* method : {"rows.write", "rows.put", "rows.patch", "rows.batch", "sql.query", "sql.exec", "mutations.find"}) {
        require(!allowed(star, method) && allowed(GrantSet::trusted(), method), std::string("trusted-only: ") + method);
    }
    // projects.create
    require(!allowed(star, "projects.create") && allowed(grantsOf({{"projects", "*"}, {"rows", {{"write", {"project"}}}}}), "projects.create"),
            "projects.create grant");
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
    // Unified asset operations (assets.unified.v1)
    require(!allowed(allAssets, "assets.createExternal", {{"path", "/etc/hosts"}}) &&
            allowed(GrantSet::trusted(), "assets.createExternal", {{"path", "/etc/hosts"}}),
            "assets.createExternal is trusted-only");
    require(!allowed(allAssets, "assets.collectLinked", {{"projectId", "P1"}}) &&
            allowed(GrantSet::trusted(), "assets.collectLinked", {{"projectId", "P1"}}),
            "assets.collectLinked is trusted-only");
    const GrantSet importOnly = grantsOf({{"projects", "*"}, {"assets", {{"write", {"import"}}}}});
    const GrantSet bytesOnly = grantsOf({{"projects", "*"}, {"assets", {{"write", {"bytes"}}}}});
    require(allowed(importOnly, "assets.copyToProject", {{"assetId", "a"}, {"projectId", "P1"}}) &&
            !allowed(bytesOnly, "assets.copyToProject", {{"assetId", "a"}, {"projectId", "P1"}}) &&
            !allowed(star, "assets.copyToProject", {{"assetId", "a"}, {"projectId", "P1"}}),
            "assets.copyToProject requires assets.write import");
    require(allowed(bytesOnly, "assets.moveToProject", {{"assetId", "a"}, {"projectId", "P1"}}) &&
            !allowed(importOnly, "assets.moveToProject", {{"assetId", "a"}, {"projectId", "P1"}}) &&
            !allowed(star, "assets.moveToProject", {{"assetId", "a"}, {"projectId", "P1"}}),
            "assets.moveToProject requires assets.write bytes");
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
                        "{}") == open, std::string(rule.method) + " is off without a grant");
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
            {"assets", {{"write", {"metadata"}}}},
            {"secrets", {{"read", {"FAL_API_KEY"}}}}};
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
    require(denied(ask(app, "rows.write", Json::object(), R"({"ops":[]})")), "rows.write is denied for mini sessions");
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
    require(ask(app, "daemon.status").ok(), "the app reads daemon.status");
    // secrets.v1 ships in S3. The grant check precedes the backend, so the answer is never grant_denied for a granted name.
    const auto secret = ask(app, "secrets.get", {{"name", "FAL_API_KEY"}});
    require(!denied(secret), "the app may read its secret: " + why(secret));
    require(denied(ask(app, "secrets.get", {{"name", "OPENAI_API_KEY"}})), "a secret name with no grant");
    require(denied(ask(app, "secrets.set", {{"name", "FAL_API_KEY"}, {"value", "v"}})), "secrets.set without secrets.write");
    close(keeper);
    finishGrounds(g);
}

// 5.4: the project of one row, a list page, and asset write scope.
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
    for (const char* method : {"documents.load", "rows.loadDocument", "rows.get"}) {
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

    // Asset write inside vs outside scope.
    require(ask(app, "assets.updateMetadata",
                {{"id", g.a.at("assetIds")[0]}, {"expectedMetadata", nullptr}, {"metadata", {{"note", "in-scope"}}}}).ok(),
            "assets.updateMetadata in scope succeeds");
    require(denied(ask(app, "assets.updateMetadata",
                       {{"id", g.b.at("assetIds")[0]}, {"expectedMetadata", nullptr}, {"metadata", {{"note", "out-of-scope"}}}})),
            "assets.updateMetadata outside scope is denied");

    // CPP-1 & TS-19: exact-path overwrite requires assets.write "bytes" grant, and combined
    // metadata on assets.replaceBytes requires assets.write "metadata" grant.
    {
        Raw importOnlyApp = mini(g, writeManifest(g, "app-import-only",
                                                  {{"projects", "session"},
                                                   {"rows", {{"read", {"asset"}}}},
                                                   {"assets", {{"write", {"import"}}}}}),
                                 projectA);
        const auto s1 = ask(importOnlyApp, "assets.stage",
                            {{"projectId", projectA}, {"name", "cpp1.txt"}, {"contentType", "text/plain"}, {"path", "Custom/cpp1.txt"}});
        require(s1.ok(), "import-only mini app can stage exact-path new file: " + why(s1));
        {
            std::ofstream out(wire::pathFromUtf8(s1.result.at("path").get<std::string>()), std::ios::binary);
            out << "v1";
        }
        require(ask(importOnlyApp, "assets.import", {{"handle", s1.result.at("handle")}}).ok(),
                "import-only mini app can create new exact-path file");
        // Overwriting the existing exact path without "bytes" grant MUST be refused with grant_denied!
        const auto s2 = ask(importOnlyApp, "assets.stage",
                            {{"projectId", projectA}, {"name", "cpp1.txt"}, {"contentType", "text/plain"}, {"path", "Custom/cpp1.txt"}});
        require(denied(s2), "CPP-1: exact-path overwrite refused at stage without bytes grant: " + why(s2));

        // Bytes-only mini app can replaceBytes without metadata, but CANNOT mutate metadata via replaceBytes (TS-19).
        Raw bytesOnlyApp = mini(g, writeManifest(g, "app-bytes-only",
                                                 {{"projects", "session"},
                                                  {"rows", {{"read", {"asset"}}}},
                                                  {"assets", {{"write", {"bytes"}}}}}),
                                projectA);
        const auto s3 = ask(bytesOnlyApp, "assets.stage",
                            {{"projectId", projectA}, {"name", "cpp1.txt"}, {"contentType", "text/plain"}, {"path", "Custom/cpp1.txt"}});
        require(s3.ok(), "bytes-only mini app can stage exact-path overwrite: " + why(s3));
        const auto sRep = ask(bytesOnlyApp, "assets.stage",
                              {{"name", "cpp1.txt"}, {"contentType", "text/plain"}, {"replaceAssetId", g.a.at("assetIds")[0]}});
        require(sRep.ok(), "bytes-only mini app can stage replaceBytes: " + why(sRep));
        {
            std::ofstream out(wire::pathFromUtf8(sRep.result.at("path").get<std::string>()), std::ios::binary);
            out << "replaced-bytes";
        }
        const auto deniedMeta = ask(bytesOnlyApp, "assets.replaceBytes",
                                    {{"id", g.a.at("assetIds")[0]}, {"handle", sRep.result.at("handle")}, {"favorite", true}});
        require(denied(deniedMeta), "TS-19: replaceBytes with metadata fields requires metadata grant: " + why(deniedMeta));
        // CPP-5: bytes-only mini app scoped to project A CANNOT consume a staging handle staged in project B.
        const auto sForeign = ask(trusted, "assets.stage",
                                  {{"projectId", projectB}, {"name", "foreign.txt"}, {"contentType", "text/plain"}});
        require(sForeign.ok(), "CPP-5: trusted stages handle in project B: " + why(sForeign));
        {
            std::ofstream out(wire::pathFromUtf8(sForeign.result.at("path").get<std::string>()), std::ios::binary);
            out << "foreign-project-bytes";
        }
        const auto deniedCrossProj = ask(bytesOnlyApp, "assets.replaceBytes",
                                         {{"id", g.a.at("assetIds")[0]}, {"handle", sForeign.result.at("handle")}});
        require(denied(deniedCrossProj), "CPP-5: replaceBytes refuses staging handle outside session project scope: " + why(deniedCrossProj));
        (void)ask(trusted, "assets.discard", {{"handle", sForeign.result.at("handle")}});
        // Clean up staged handles from s3 & sRep.
        (void)ask(bytesOnlyApp, "assets.discard", {{"handle", s3.result.at("handle")}});
        (void)ask(bytesOnlyApp, "assets.discard", {{"handle", sRep.result.at("handle")}});
    }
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

    // N1: projected rows.get and generic rows.list on messages enforce thread project scope.
    require(ask(app, "rows.get", {{"kind", "message"}, {"id", g.a.at("messageId")}, {"columns", {"id", "content"}}}, {}, &page).ok() &&
            page.find("hello a") != std::string::npos, "N1: projected get of message in session project succeeds");
    const auto projGetB = ask(app, "rows.get", {{"kind", "message"}, {"id", g.b.at("messageId")}, {"columns", {"id", "content"}}});
    require(denied(projGetB), "N1: projected get of message in another project is denied: " + why(projGetB));
    require(ask(app, "rows.list", {{"kind", "message"}, {"columns", {"id", "content"}}}, {}, &page).ok() &&
            page.find("hello a") != std::string::npos && page.find("hello b") == std::string::npos,
            "N1: generic list of messages filters by thread project scope: " + page);
    require(denied(ask(app, "rows.get", {{"kind", "project"}, {"id", projectB}, {"columns", {"id", "name"}}})),
            "N1: projected get of project outside scope is denied");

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

// 5.5: a project change removes queued events, revokes a subscription and denies a queued request.
void projectChange() {
    const Grounds g = makeGrounds("grants-project-change");
    auto keeper = connect(g.database);
    const std::string projectA = g.project(g.a);
    const std::string projectB = g.project(g.b);
    Raw app = mini(g, writeManifest(g, "app", appData()), projectA);
    const std::uint64_t wide = app.call("changes.subscribe", {{"kinds", {"timeline"}}}).at("sub");
    const std::uint64_t narrow = app.call("changes.subscribe", {{"kinds", {"timeline"}}, {"projectId", projectA}}).at("sub");
    // One batch: an event of project A is queued for both subscriptions, an asset write
    // and read of project A wait in the scheduler, then the project changes.
    const auto ids = app.burst({{"test.publish", eventOf("timeline", g.timeline(g.a), projectA), ""},
                                {"assets.updateMetadata", Json{{"id", g.a.at("assetIds")[0]}, {"expectedMetadata", nullptr}, {"metadata", {{"note", "queued"}}}}, ""},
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
    require(replies.contains(ids[1]) && denied(replies.at(ids[1])), "the queued write is denied");
    require(replies.contains(ids[2]) && denied(replies.at(ids[2])), "the queued read is denied");
    require(sqlText(g.database, "SELECT count(*) FROM nodetool_assets WHERE metadata LIKE '%queued%'") == "0", "the denied write wrote nothing");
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
    // The reloaded app reads no timeline any more, drops assets.write, and reads jobs.
    Json next = appData();
    next["documents"] = {{"read", {"workflow"}}, {"write", {"workflow"}}};
    next["rows"]["read"] = {"asset", "job"};
    next["assets"] = {{"write", Json::array()}};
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
                                {"assets.updateMetadata", Json{{"id", g.a.at("assetIds")[0]}, {"expectedMetadata", nullptr}, {"metadata", {{"note", "queued"}}}}, ""},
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
    // Clear SECRETS_MASTER_KEY for the spawned daemon so it exercises the test key store.
    const char* prevMaster = std::getenv("SECRETS_MASTER_KEY");  // NOLINT(concurrency-mt-unsafe): test thread
    const std::optional<std::string> savedMaster = prevMaster != nullptr ? std::optional<std::string>(prevMaster) : std::nullopt;
    unsetEnv("SECRETS_MASTER_KEY");
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE", (g.work / "key-store").string());
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE_MODE", "block-read:1500");
    auto keeper = connect(g.database);
    setEnv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
    unsetEnv("NODETOOL_DAEMON_TEST_KEY_STORE_MODE");
    if (savedMaster) setEnv("SECRETS_MASTER_KEY", *savedMaster);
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

// ASTRA-R2-NAT-13: Restricted project scopes must obey limit, cursor, and deterministic
// (updated_at DESC, id DESC) pagination instead of returning the entire granted set unpaged.
void restrictedProjectPagination() {
    const Grounds g = makeGrounds("grants-project-pagination");
    // Insert 4 extra projects: 3 granted (2 sharing an updated_at tie) + 1 ungranted + 1 granted archived.
    const std::string p1 = "11111111111111111111111111111111";
    const std::string p2 = "22222222222222222222222222222222";
    const std::string p3 = "33333333333333333333333333333333";
    const std::string pArchived = "44444444444444444444444444444444";
    const std::string pDenied = "55555555555555555555555555555555";
    sql(g.database,
        "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at, archived_at) VALUES "
        "('" + p1 + "', '1', 'Granted-1', 'standard', NULL, '2026-12-20T10:00:01.000Z', '2026-12-20T10:00:01.000Z', NULL),"
        "('" + p2 + "', '1', 'Granted-2', 'standard', NULL, '2026-12-20T10:00:02.000Z', '2026-12-20T10:00:02.000Z', NULL),"
        "('" + p3 + "', '1', 'Granted-3', 'standard', NULL, '2026-12-20T10:00:02.000Z', '2026-12-20T10:00:02.000Z', NULL),"
        "('" + pArchived + "', '1', 'Granted-Archived', 'standard', NULL, '2026-12-20T10:00:03.000Z', '2026-12-20T10:00:03.000Z', '2026-12-20T10:00:04.000Z'),"
        "('" + pDenied + "', '1', 'Denied', 'standard', NULL, '2026-12-20T10:00:05.000Z', '2026-12-20T10:00:05.000Z', NULL)");

    auto keeper = connect(g.database);
    const fs::path manifest = writeManifest(
        g, "app",
        {{"projects", Json::array({p1, p2, p3, pArchived})},
         {"rows", {{"read", Json::array({"project"})}}}});
    Raw app = mini(g, manifest);

    // Traverse active granted projects 1 per page: expected order is p3, p2 (same updated_at, id DESC), then p1.
    std::vector<std::string> seen;
    std::string cursor;
    for (int page = 0; page < 5; ++page) {
        Json query = {{"limit", 1}};
        if (!cursor.empty()) query["cursor"] = cursor;
        std::string body;
        const auto reply = ask(app, "rows.list", {{"kind", "project"}, {"query", std::move(query)}}, {}, &body);
        require(reply.ok(), "ASTRA-R2-NAT-13: restricted rows.list project failed: " + why(reply));
        const Json items = Json::parse(body);
        require(items.is_array() && items.size() == 1,
                "ASTRA-R2-NAT-13: page " + std::to_string(page) + " must contain exactly 1 item, got " + body);
        seen.push_back(items[0].at("id").get<std::string>());
        const bool hasMore = reply.result.value("hasMore", false);
        const std::string nextCursor = reply.result.value("nextCursor", std::string());
        if (page < 2) {
            require(hasMore && nextCursor == seen.back(),
                    "ASTRA-R2-NAT-13: intermediate page must report hasMore and nextCursor");
            cursor = nextCursor;
        } else {
            require(!hasMore && nextCursor.empty(),
                    "ASTRA-R2-NAT-13: final page must report hasMore=false and empty nextCursor");
            break;
        }
    }
    require(seen == std::vector<std::string>({p3, p2, p1}),
            "ASTRA-R2-NAT-13: restricted pagination must order by (updated_at DESC, id DESC) without duplicates");

    // Passing an ungranted project as cursor must not leak or apply its timestamp.
    std::string bodyWithDeniedCursor;
    const auto withDeniedCursor =
        ask(app, "rows.list", {{"kind", "project"}, {"query", {{"limit", 2}, {"cursor", pDenied}}}}, {},
            &bodyWithDeniedCursor);
    require(withDeniedCursor.ok(), "ASTRA-R2-NAT-13: ungranted cursor request ok");
    const Json deniedCursorItems = Json::parse(bodyWithDeniedCursor);
    require(deniedCursorItems.size() == 2 && deniedCursorItems[0].at("id") == p3 && deniedCursorItems[1].at("id") == p2 &&
                withDeniedCursor.result.value("hasMore", false) &&
                withDeniedCursor.result.value("nextCursor", std::string()) == p2,
            "ASTRA-R2-NAT-13: ungranted cursor ignored and limit=2 paginates cleanly");

    // Archived filter under restricted grants still respects pagination and returns only pArchived.
    std::string archivedBody;
    const auto archivedReply =
        ask(app, "rows.list", {{"kind", "project"}, {"query", {{"archived", true}, {"limit", 1}}}}, {}, &archivedBody);
    require(archivedReply.ok(), "ASTRA-R2-NAT-13: archived restricted list ok");
    const Json archivedItems = Json::parse(archivedBody);
    require(archivedItems.size() == 1 && archivedItems[0].at("id") == pArchived &&
                !archivedReply.result.value("hasMore", true),
            "ASTRA-R2-NAT-13: archived restricted listing returns only granted archived project");

    close(keeper);
    finishGrounds(g);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"audit", audit}, {"grant-rows", grantRows}, {"manifest-errors", manifestErrors}, {"identity", identity},
                                 {"kinds-and-user-scope", kindsAndUserScope}, {"project-scope", projectScope}, {"messages", messages},
                                 {"project-change", projectChange}, {"manifest-swap", manifestSwap},
                                 {"manifest-swap-while-key-loads", manifestSwapWhileKeyLoads},
                                 {"restricted-project-pagination", restrictedProjectPagination}});
} catch (...) {
    return EXIT_FAILURE;
}
