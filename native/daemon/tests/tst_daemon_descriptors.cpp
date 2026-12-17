// tst_daemon_descriptors (daemon-generic-store.md T1 & section 7.2):
// JSON descriptor loading, schema check parity, malformed/reserved descriptor
// refusal, public table operations, unlisted table refusal, and refusal of
// every generic read and write operation on nodetool_secrets even for trusted
// sessions.
#include "daemon_test.h"

#include "descriptor_registry.h"
#include "schema_check.h"

#include <fstream>
#include <string>
#include <vector>

using namespace dt;
using server::DescriptorRegistry;
using server::RowOperation;
using server::SchemaState;
using wire::ErrorCode;

namespace {

constexpr const char* kCreated = "2026-12-10T10:00:00.000Z";

wire::Response askRaw(Raw& raw, const std::string& method, Json params = Json::object(), std::string* payload = nullptr) {
    return raw.response(raw.request(method, std::move(params)), nullptr, payload);
}

void writeTextFile(const fs::path& path, const std::string& content) {
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    require(out.good(), "cannot write " + path.string());
    out << content;
}

void parseAndSchemaParity() {
    const fs::path srcJson = NODETOOL_DAEMON_DESCRIPTORS_JSON;
    const auto loaded = DescriptorRegistry::loadFromFile(srcJson);
    require(loaded.has_value(), "descriptors.json loads: " + (loaded ? std::string() : describe(loaded.error())));
    const DescriptorRegistry& reg = loaded.value();

    // Migration list parity against the TypeScript migration source (N30: no compiled header dependency).
    const Fixture f = makeFixture("desc-parity", 0);
    const fs::path migrationsOut = f.work / "migrations.json";
    const int nodeRc = runProcess(
        {NODETOOL_DAEMON_NODE, "--input-type=module", "-e",
         std::string("import { pathToFileURL } from 'node:url'; const { migrations } = await import(pathToFileURL(") +
             Json(NODETOOL_DAEMON_MIGRATIONS_MODULE).dump() +
             ").href); process.stdout.write(JSON.stringify(migrations.map(m => m.version)));"},
        migrationsOut);
    require(nodeRc == 0, "migration source query exited with " + std::to_string(nodeRc));
    const Json sourceMigrations = Json::parse(readFile(migrationsOut));
    require(sourceMigrations.is_array() && reg.migrations().size() == sourceMigrations.size(),
            "migration count matches source: " + std::to_string(reg.migrations().size()) + " vs " +
                std::to_string(sourceMigrations.size()));
    for (std::size_t i = 0; i < sourceMigrations.size(); ++i) {
        require(reg.migrations()[i] == sourceMigrations[i].get<std::string>(),
                "migration mismatch at index " + std::to_string(i));
    }

    // Core public tables present; reserved tables absent.
    for (const char* kind : {"prediction", "generation_attempt", "generation_output", "generation_attachment",
                             "script", "timeline", "storyboard", "image_document", "jsscript", "application",
                             "workflow", "project", "asset", "thread", "message", "setting", "workspace",
                             "document_ref", "document_ref_set"}) {
        require(reg.findByKind(kind) != nullptr, std::string("descriptors.json contains kind ") + kind);
    }
    require(reg.findByTable("nodetool_secrets") == nullptr, "nodetool_secrets is not in descriptors.json");
    require(reg.findByTable("_nodetool_migrations") == nullptr, "_nodetool_migrations is not in descriptors.json");
    require(reg.findByTable("_nodetool_migration_lock") == nullptr, "_nodetool_migration_lock is not in descriptors.json");
    require(reg.findByTable("document_mutations") == nullptr, "document_mutations is not in descriptors.json");

    // Staged modules/descriptors.json exists beside nodetool-daemon in build dir.
    const fs::path staged = fs::path(NODETOOL_DAEMON_BIN).parent_path() / "modules" / "descriptors.json";
    require(fs::is_regular_file(staged), "staged modules/descriptors.json exists at " + staged.string());
    require(readFile(staged) == readFile(srcJson), "staged descriptors.json matches source");

    // Schema check parity against a migrated fixture DB, plus runtime-only synthetic migration detection.
    const auto r2 = server::checkSchema(f.database, reg.migrations());
    require(r2.state == SchemaState::Equal && r2.newestKnown == reg.migrations().back(),
            "checkSchema with DescriptorRegistry migrations matches fixture DB");
    std::vector<std::string> extended = reg.migrations();
    extended.emplace_back("20991231_235959_synthetic");
    const auto r3 = server::checkSchema(f.database, extended);
    require(r3.state == SchemaState::Behind && r3.missing == std::vector<std::string>{"20991231_235959_synthetic"},
            "runtime migration list detects new migration without relink");
    finish(f);
}

void malformedAndReservedRefusal() {
    // Malformed payloads.
    for (const char* bad : {
             "not json",
             "[]",
             R"({"version":2,"migrations":["20250428_212009_001"],"tables":[]})",
             R"({"version":1,"migrations":[],"tables":[]})",
             R"({"version":1,"migrations":["m1","m1"],"tables":[]})",
             R"({"version":1,"migrations":["m1"],"tables":"nope"})",
             R"({"version":1,"migrations":["m1"],"tables":[{"kind":"x","table":"x","operations":["bogus"],"columns":[{"name":"id","type":"Text"}]}]})",
             R"({"version":1,"migrations":["m1"],"tables":[{"kind":"x","table":"x","operations":["get"],"columns":[{"name":"id","type":"Blob"}]}]})",
             R"({"version":1,"migrations":["m1"],"tables":[{"kind":"x","table":"x","operations":["get"],"columns":[{"name":"id","type":"Integer","shortText":true}]}]})",
             R"({"version":1,"migrations":["m1"],"tables":[{"kind":"x","table":"x","operations":["get"],"revision":"missing_col","columns":[{"name":"id","type":"Text"}]}]})",
             R"({"version":1,"migrations":["m1"],"tables":[{"kind":"x","table":"x","operations":["get"],"link":{"column":"id","kind":"no_such_kind"},"columns":[{"name":"id","type":"Text"}]}]})",
         }) {
        require(!DescriptorRegistry::parse(bad).has_value(), std::string("malformed descriptor must fail: ") + bad);
    }

    // Reserved tables directly (case-insensitive).
    for (const char* reserved : {"nodetool_secrets", "NODETOOL_SECRETS", "_nodetool_migrations", "_nodetool_migration_lock",
                                 "document_mutations", "recovery_copies", "sqlite_master"}) {
        const Json doc = {
            {"version", 1},
            {"migrations", {"20250428_212009_001"}},
            {"tables", {{{"kind", "bad_kind"}, {"table", reserved}, {"operations", {"get"}},
                         {"columns", {{{"name", "id"}, {"type", "Text"}}}}}}}};
        require(!DescriptorRegistry::parse(doc.dump()).has_value(), std::string("reserved table must be rejected: ") + reserved);
    }

    // Reserved table targeted via children cascade.
    for (const char* reserved : {"nodetool_secrets", "_nodetool_migrations", "_nodetool_migration_lock", "document_mutations"}) {
        const Json doc = {
            {"version", 1},
            {"migrations", {"20250428_212009_001"}},
            {"tables", {{{"kind", "pub"}, {"table", "scripts"}, {"operations", {"get", "delete"}},
                         {"columns", {{{"name", "id"}, {"type", "Text"}}}},
                         {"children", {{{"table", reserved}, {"column", "user_id"}}}}}}}};
        require(!DescriptorRegistry::parse(doc.dump()).has_value(), std::string("forbidden child cascade must be rejected: ") + reserved);
    }

    // Reserved table targeted via versions policy.
    for (const char* reserved : {"nodetool_secrets", "_nodetool_migrations", "document_mutations"}) {
        const Json doc = {
            {"version", 1},
            {"migrations", {"20250428_212009_001"}},
            {"tables", {{{"kind", "pub"}, {"table", "scripts"}, {"operations", {"get", "patch"}},
                         {"columns", {{{"name", "id"}, {"type", "Text"}}, {{"name", "name"}, {"type", "Text"}}}},
                         {"versions", {{"table", reserved}, {"foreignKey", "script_id"}, {"copyColumns", {"name"}}}}}}}};
        require(!DescriptorRegistry::parse(doc.dump()).has_value(), std::string("forbidden version target must be rejected: ") + reserved);
    }
}

void daemonStartupAndAllowlist() {
    // 1. Daemon refuses malformed --descriptors and releases writer.lock.
    {
        const Fixture f = makeFixture("desc-bad-start", 0);
        const fs::path badPath = f.work / "bad-descriptors.json";
        writeTextFile(badPath, R"({"version":1,"migrations":["m1"],"tables":[{"kind":"s","table":"nodetool_secrets","operations":["get"],"columns":[{"name":"id","type":"Text"}]}]})");
        auto o = options(f.database, "1", {"--descriptors", badPath.string()});
        auto failed = Client::connect(o);
        require(!failed.has_value(), "daemon must refuse startup with reserved table in descriptors.json");
        require(!lockHeld(f.dir), "writer.lock released after descriptors refusal");
        finish(f);
    }

    // 2. Normal startup with staged modules/descriptors.json: public table succeeds, unlisted & secrets refused.
    {
        const Fixture f = makeFixture("desc-allowlist", 1);
        const std::string project = f.users.at("1").at("projectId").get<std::string>();
        auto keeper = connect(f.database);
        Raw trusted = Raw::open(f.database);

        // Allowed operations on a public descriptor table (`prediction`): put, get, patch, list.
        const std::string predId = hex32();
        const Json row = {{"id", predId}, {"project_id", project}, {"provider", "fal_ai"}, {"model", "fal-ai/test"},
                          {"lifecycle_owner", "durable"}, {"status", "running"}, {"created_at", kCreated}};
        std::string payload;
        const auto putReply = askRaw(trusted, "rows.put", {{"kind", "prediction"}, {"row", row}}, &payload);
        require(putReply.ok(), "rows.put on public table prediction succeeds: " + (putReply.error ? putReply.error->message : ""));
        require(Json::parse(payload).at("id") == predId, "rows.put returns inserted row");

        payload.clear();
        const auto getReply = askRaw(trusted, "rows.get", {{"kind", "prediction"}, {"id", predId}}, &payload);
        require(getReply.ok(), "rows.get on public table prediction succeeds: " + (getReply.error ? getReply.error->message : ""));
        require(Json::parse(payload).at("id") == predId, "rows.get returns stored row");

        payload.clear();
        const auto patchReply = askRaw(trusted, "rows.patch",
                                       {{"kind", "prediction"}, {"id", predId}, {"expect", {{"status", "running"}}}, {"set", {{"status", "succeeded"}}}},
                                       &payload);
        require(patchReply.ok() && Json::parse(payload).at("status") == "succeeded", "rows.patch on public table prediction succeeds");

        payload.clear();
        const auto listReply = askRaw(trusted, "rows.list", {{"kind", "prediction"}}, &payload);
        require(listReply.ok() && Json::parse(payload).at("rows").size() == 1, "rows.list on public table prediction succeeds");

        // Unlisted table and nodetool_secrets refused for EVERY generic read & write op, even for trusted clients.
        for (const char* forbiddenKind : {"unlisted_table_xyz", "nodetool_secrets", "secrets"}) {
            const std::string k(forbiddenKind);
            require(!askRaw(trusted, "rows.get", {{"kind", k}, {"id", hex32()}}).ok(), "rows.get refused on " + k);
            require(!askRaw(trusted, "rows.getMany", {{"kind", k}, {"ids", {hex32()}}}).ok(), "rows.getMany refused on " + k);
            require(!askRaw(trusted, "rows.list", {{"kind", k}}).ok(), "rows.list refused on " + k);
            require(!askRaw(trusted, "rows.put", {{"kind", k}, {"row", {{"id", hex32()}}}}).ok(), "rows.put refused on " + k);
            require(!askRaw(trusted, "rows.patch", {{"kind", k}, {"id", hex32()}, {"set", {{"name", "x"}}}}).ok(), "rows.patch refused on " + k);
            require(!askRaw(trusted, "rows.batch", {{"ops", {{{"op", "put"}, {"kind", k}, {"row", {{"id", hex32()}}}}}}}).ok(),
                    "rows.batch refused on " + k);
        }

        close(keeper);
        finish(f);
    }

    // 3. Operation allowlist enforcement: remove "put" from prediction in a custom --descriptors file.
    {
        const Fixture f = makeFixture("desc-op-gate", 1);
        const std::string project = f.users.at("1").at("projectId").get<std::string>();
        Json custom = Json::parse(readFile(NODETOOL_DAEMON_DESCRIPTORS_JSON));
        for (auto& entry : custom.at("tables")) {
            if (entry.at("kind") == "prediction") entry["operations"] = Json::array({"get", "list"});
        }
        const fs::path customPath = f.work / "readonly-prediction.json";
        writeTextFile(customPath, custom.dump(2));

        auto keeper = connect(f.database, "1", {"--descriptors", customPath.string()});
        Raw trusted = Raw::open(f.database);
        require(askRaw(trusted, "rows.list", {{"kind", "prediction"}}).ok(), "rows.list still allowed when operations=[get,list]");
        const Json row = {{"id", hex32()}, {"project_id", project}, {"provider", "fal_ai"}, {"model", "m"},
                          {"lifecycle_owner", "durable"}, {"status", "running"}, {"created_at", kCreated}};
        const auto deniedPut = askRaw(trusted, "rows.put", {{"kind", "prediction"}, {"row", row}});
        require(refusedWith(deniedPut, ErrorCode::GrantDenied), "rows.put refused when not in table operations allowlist");
        close(keeper);
        finish(f);
    }

    // 4. N19 & N20: descriptor operation allowlist gates legacy reads too, and runtime descriptors enable generic rows.list on core tables.
    {
        const Fixture f = makeFixture("desc-core-list-gate", 1);
        const std::string project = f.users.at("1").at("projectId").get<std::string>();
        const std::string scriptA = hex32();
        const std::string scriptB = hex32();
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) VALUES "
                        "('" + scriptA + "', '1', '" + project + "', 'Alpha Script', '{\"body\":\"big-a\"}', '2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z'),"
                        "('" + scriptB + "', '1', '" + project + "', 'Beta Script', '{\"body\":\"big-b\"}', '2026-12-10T10:00:01.000Z', '2026-12-10T10:00:01.000Z')");

        // First, normal descriptors: generic list on core table `script` with columns, where, order, limit, cursor (N20).
        {
            auto keeper = connect(f.database);
            Raw trusted = Raw::open(f.database);
            std::string payload;
            const auto listRes = askRaw(trusted, "rows.list",
                                        {{"kind", "script"},
                                         {"columns", {"id", "name"}},
                                         {"where", {{{"column", "project_id"}, {"op", "="}, {"value", project}}}},
                                         {"order", {{{"column", "created_at"}, {"direction", "desc"}}}},
                                         {"limit", 1}},
                                        &payload);
            require(listRes.ok(), "N20: generic rows.list on script succeeds: " + (listRes.error ? listRes.error->message : ""));
            const Json page1 = Json::parse(payload);
            require(page1.at("rows").size() == 1 && page1.at("rows")[0].at("id") == scriptB &&
                        page1.at("rows")[0].at("name") == "Beta Script" && !page1.at("rows")[0].contains("document") &&
                        page1.at("next").is_string(),
                    "N20: page 1 projects only requested columns in desc order with cursor: " + payload);

            payload.clear();
            const auto page2Res = askRaw(trusted, "rows.list",
                                         {{"kind", "script"},
                                          {"columns", {"id", "name"}},
                                          {"where", {{{"column", "project_id"}, {"op", "="}, {"value", project}}}},
                                          {"order", {{{"column", "created_at"}, {"direction", "desc"}}}},
                                          {"limit", 1},
                                          {"cursor", page1.at("next")}},
                                         &payload);
            require(page2Res.ok(), "N20: generic rows.list cursor page 2 succeeds");
            const Json page2 = Json::parse(payload);
            require(page2.at("rows").size() == 1 && page2.at("rows")[0].at("id") == scriptA && page2.at("next").is_null(),
                    "N20: page 2 returns remaining script and null cursor: " + payload);
            close(keeper);
            stopDaemon(f.database);
        }

        // Second, remove "get" from script in custom descriptors: legacy rows.get and rows.getMany must also be refused (N19).
        {
            Json custom = Json::parse(readFile(NODETOOL_DAEMON_DESCRIPTORS_JSON));
            for (auto& entry : custom.at("tables")) {
                if (entry.at("kind") == "script") entry["operations"] = Json::array({"list"});
            }
            const fs::path customPath = f.work / "list-only-script.json";
            writeTextFile(customPath, custom.dump(2));

            auto keeper = connect(f.database, "1", {"--descriptors", customPath.string()});
            Raw trusted = Raw::open(f.database);
            require(refusedWith(askRaw(trusted, "rows.get", {{"kind", "script"}, {"id", scriptA}}), ErrorCode::GrantDenied),
                    "N19: legacy rows.get refused when get removed from script descriptor");
            require(refusedWith(askRaw(trusted, "rows.get", {{"kind", "script"}, {"id", scriptA}, {"columns", {"id", "name"}}}), ErrorCode::GrantDenied),
                    "N19: projected rows.get refused when get removed from script descriptor");
            require(refusedWith(askRaw(trusted, "rows.getMany", {{"kind", "script"}, {"ids", {scriptA}}}), ErrorCode::GrantDenied),
                    "N19: legacy rows.getMany refused when get removed from script descriptor");
            require(askRaw(trusted, "rows.list", {{"kind", "script"}, {"columns", {"id", "name"}}}).ok(),
                    "N19/N20: rows.list still allowed when operations=[list]");
            close(keeper);
        }
        finish(f);
    }

    // 5. Wave-3 T6 descriptor completeness: version tables, memory/skill/game, and document/asset cascades.
    {
        auto loaded = DescriptorRegistry::loadFromFile(NODETOOL_DAEMON_DESCRIPTORS_JSON);
        require(loaded.has_value(), "load updated descriptors.json: " + (loaded ? std::string() : describe(loaded.error())));
        const DescriptorRegistry& reg = loaded.value();
        for (const char* kind : {"workflow_version", "timeline_version", "image_document_version", "jsscript_version",
                                 "application_version", "text_document_version", "memory", "skill", "game"}) {
            const server::TableDescriptor* d = reg.findByKind(kind);
            require(d != nullptr, std::string("T6 descriptor present for ") + kind);
            require(d->allows(RowOperation::Get) && d->allows(RowOperation::List) && d->allows(RowOperation::Put) &&
                        d->allows(RowOperation::Patch) && d->allows(RowOperation::Delete),
                    std::string("T6 full CRUD enabled for ") + kind);
        }
        const server::TableDescriptor* assetDesc = reg.findByKind("asset");
        require(assetDesc != nullptr, "asset descriptor present");
        const server::ColumnDescriptor* assetUpdatedAt = assetDesc->findColumn("updated_at");
        require(assetUpdatedAt != nullptr && assetUpdatedAt->shortText, "asset.updated_at is shortText (sortable)");
        require(std::any_of(assetDesc->children.begin(), assetDesc->children.end(),
                            [](const server::ChildCascade& c) { return c.table == "text_document_versions" && c.column == "asset_id"; }),
                "asset cascades text_document_versions");
        const server::TableDescriptor* wfDesc = reg.findByKind("workflow");
        require(wfDesc != nullptr, "workflow descriptor present");
        for (const char* childTable : {"nodetool_workflow_versions", "nodetool_workflow_collaborators", "nodetool_workflow_shares",
                                       "trigger_registrations", "nodetool_share_role_limits", "nodetool_document_refs",
                                       "nodetool_document_ref_sets", "nodetool_document_admitted_files"}) {
            require(std::any_of(wfDesc->children.begin(), wfDesc->children.end(),
                                [childTable](const server::ChildCascade& c) { return c.table == childTable; }),
                    std::string("workflow cascades ") + childTable);
        }
        // W3-1 & W3P2-11: shared document child cascades must include admitted_files + share_role_limits
        // and carry a validated document_type predicate across every document kind.
        for (const auto& [kind, docType] : std::vector<std::pair<const char*, const char*>>{
                 {"script", "script"},
                 {"timeline", "timeline"},
                 {"storyboard", "storyboard"},
                 {"image_document", "sketch"},
                 {"jsscript", "jsscript"},
                 {"application", "application"},
                 {"workflow", "workflow"}}) {
            const server::TableDescriptor* d = reg.findByKind(kind);
            require(d != nullptr, std::string("descriptor present for ") + kind);
            for (const char* requiredShared : {"nodetool_document_refs", "nodetool_document_ref_sets",
                                               "nodetool_document_admitted_files", "nodetool_share_role_limits"}) {
                require(std::any_of(d->children.begin(), d->children.end(),
                                    [requiredShared, docType](const server::ChildCascade& c) {
                                        return c.table == requiredShared && c.column == "document_id" &&
                                               c.filterColumn == std::optional<std::string>("document_type") &&
                                               c.filterValue == std::optional<std::string>(docType);
                                    }),
                        std::string("W3P2-11: ") + kind + " must cascade " + requiredShared + " with document_type=" + docType);
            }
            for (const server::ChildCascade& c : d->children) {
                if (c.table == "nodetool_document_refs" || c.table == "nodetool_document_ref_sets" ||
                    c.table == "nodetool_document_admitted_files" || c.table == "nodetool_share_role_limits" ||
                    c.table == "nodetool_document_collaborators" || c.table == "nodetool_document_shares") {
                    require(c.filterColumn == std::optional<std::string>("document_type") &&
                                c.filterValue == std::optional<std::string>(docType),
                            std::string("W3-1: ") + kind + " cascade on " + c.table + " must filter document_type=" + docType);
                }
            }
        }
        // Malformed cascade filter predicates rejected by DescriptorRegistry::parse.
        Json badHalf = Json::parse(readFile(NODETOOL_DAEMON_DESCRIPTORS_JSON));
        for (auto& entry : badHalf.at("tables")) {
            if (entry.at("kind") == "script") {
                entry["children"] = Json::array({{{"table", "nodetool_document_refs"},
                                                  {"column", "document_id"},
                                                  {"filterColumn", "document_type"}}});
            }
        }
        require(!DescriptorRegistry::parse(badHalf.dump()).has_value(), "W3-1: half-specified cascade filter rejected");
        Json badCol = Json::parse(readFile(NODETOOL_DAEMON_DESCRIPTORS_JSON));
        for (auto& entry : badCol.at("tables")) {
            if (entry.at("kind") == "script") {
                entry["children"] = Json::array({{{"table", "nodetool_document_refs"},
                                                  {"column", "document_id"},
                                                  {"filterColumn", "document_type; DROP TABLE scripts"},
                                                  {"filterValue", "script"}}});
            }
        }
        require(!DescriptorRegistry::parse(badCol.dump()).has_value(), "W3-1: non-identifier cascade filterColumn rejected");
    }
}

} // namespace

int main(int argc, char** argv) {
    return runTests(argc, argv, {
                                    {"parse-and-schema-parity", parseAndSchemaParity},
                                    {"malformed-and-reserved-refusal", malformedAndReservedRefusal},
                                    {"daemon-startup-and-allowlist", daemonStartupAndAllowlist},
                                });
}
