// tst_daemon_loopback (daemon.md section 12): every S1 method through the real
// daemon, and the settings calls through settings::module and moduleCall().
#include "daemon_test.h"

#include <nodetool/settings/settings.h>

using namespace dt;

namespace {

void methods() {
    const Fixture f = makeFixture("loopback-methods");
    auto client = connect(f.database);
    const auto welcome = client->welcome();
    for (const auto* capability : {"store.generic.v1", "rows.read.v1", "rows.generic.v1", "sql.v1", "changes.v1"}) {
        require(client->supports(capability), std::string("capability missing: ") + capability);
    }
    require(welcome.protocol == 2U, "welcome protocol is 2");
    require(welcome.database == f.database.string() && welcome.dataDir == f.dir.string(), "welcome names the database");
    require(welcome.grants.value("trusted", false), "trusted grants");

    // documents.load, rows.write
    const std::string id = f.timeline();
    const Reply loaded = load(*client, id);
    require(updatedAtOf(loaded) == f.updatedAt(), "load revision");
    require(loaded.result.at("cursor").at("epoch") == welcome.daemon.instanceId, "load cursor epoch");
    require(Json::parse(text(loaded.payload)).at("id") == id, "load payload");
    const Reply saved = okValue(save(*client, id, f.updatedAt(), "one"), "save");
    require(!saved.result.at("replayed").get<bool>(), "save reply");
    require(Json::parse(text(load(*client, id).payload)).at("markers").at(0).at("label") == "one", "saved marker");

    // rows.get, rows.getMany, rows.list, rows.loadDocument
    const Reply row = okValue(client->call("rows.get", {{"kind", "timeline"}, {"id", id}}).wait(), "rows.get");
    require(text(row.payload).find(id) != std::string::npos, "rows.get payload");
    const Reply many = okValue(client->call("rows.getMany", {{"kind", "timeline"}, {"ids", {id, f.timeline("1", 1)}}}).wait(), "rows.getMany");
    require(text(many.payload).find(f.timeline("1", 1)) != std::string::npos, "rows.getMany payload");
    const Reply list = okValue(client->call("rows.list", {{"kind", "timeline"}, {"query", Json::object()}}).wait(), "rows.list");
    require(text(list.payload).find(id) != std::string::npos && list.result.contains("hasMore"), "rows.list payload");
    require(text(list.payload).find(f.timeline("2")) == std::string::npos, "rows.list is owner scoped");
    const Reply document = okValue(client->call("rows.loadDocument", {{"kind", "timeline"}, {"id", id}}).wait(), "rows.loadDocument");
    require(Json::parse(text(document.payload)).at("id") == id, "rows.loadDocument payload");
    const Reply projects = okValue(client->call("rows.list", {{"kind", "project"}}).wait(), "rows.list project");
    require(text(projects.payload).find(f.users["1"]["projectId"].get<std::string>()) != std::string::npos, "project row");
    // JS scripts, applications and entities have rows procedures too. An entity is an asset with the entity marker.
    for (const std::string kind : {"jsscript", "application"}) {
        const Reply rows = okValue(client->call("rows.list", {{"kind", kind}, {"query", Json::object()}}).wait(), "rows.list " + kind);
        require(Json::parse(text(rows.payload)).is_array() && !rows.result.at("hasMore").get<bool>(), "rows.list " + kind + " payload");
    }
    const std::string asset = f.users["1"]["assetId"].get<std::string>();
    sql(f.database, R"(UPDATE nodetool_assets SET content_type = 'image/png', metadata = '{"nodetool_entity":{"kind":"prop","name":"Cup"}}' WHERE id = ')" +
                        asset + "'");
    const Reply entity = okValue(client->call("rows.get", {{"kind", "entity"}, {"id", asset}}).wait(), "rows.get entity");
    require(Json::parse(text(entity.payload)).value("name", "") == "Cup", "rows.get entity payload: " + text(entity.payload));
    const Reply entities = okValue(client->call("rows.list", {{"kind", "entity"}, {"query", {{"kind", "prop"}}}}).wait(), "rows.list entity");
    require(text(entities.payload).find(asset) != std::string::npos, "rows.list entity payload: " + text(entities.payload));

    // changes.subscribe, changes.unsubscribe, session.setProject, daemon.status
    const Reply sub = okValue(client->call("changes.subscribe", {{"kinds", {"timeline"}}}).wait(), "subscribe");
    require(sub.result.at("epoch") == welcome.daemon.instanceId && sub.result.at("head").get<int>() >= 1, "subscribe result");
    (void)okValue(client->call("changes.unsubscribe", {{"sub", sub.result.at("sub")}}).wait(), "unsubscribe");
    (void)okValue(client->call("session.setProject", {{"projectId", f.users["1"]["projectId"]}}).wait(), "setProject");
    const Json state = status(*client);
    require(state.at("connections").size() == 1 && state.at("head").get<int>() >= 1, "status");

    // An unknown method and a method of a later step.
    auto unknown = client->call("nope.method").wait();
    require(!unknown && unknown.error().code == Errc::Unsupported, "unknown method is unsupported");
    auto secrets = client->call("secrets.list").wait();
    require(secrets.has_value() && secrets.value().result.at("secrets").empty(), "secrets.list answers the stored names (S3)");
    close(client);
    finish(f);
}

void facades() {
    const Fixture f = makeFixture("loopback-facades");
    auto client = connect(f.database);
    documents::DocumentGrants grants;
    grants.readDocuments = {documents::DocumentKind::Timeline};
    grants.writeDocuments = {documents::DocumentKind::Timeline};
    auto docs = openDocuments(client, grants);
    require(docs->backend() == "daemon" && docs->instanceId() == client->instanceId(), "documents backend");
    auto envelope = okValue(docs->load(documents::DocumentKind::Timeline, f.timeline(), Priority::Default).wait(), "Documents::load");
    require(envelope.revision.updatedAt == f.updatedAt() && envelope.revision.schemaVersion == 1, "envelope revision");
    documents::SaveRequest request;
    request.kind = documents::DocumentKind::Timeline;
    request.id = f.timeline();
    request.base = envelope.revision;
    request.mutationId = hex32();
    request.body = bytes(timelineBody("facade"));
    const auto saved = okValue(docs->save(std::move(request)).wait(), "Documents::save");
    require(!saved.replayed && saved.revision.updatedAt != f.updatedAt(), "save result");
    // The last revision of the timeline, which Rows::get reads below.
    std::string lastUpdatedAt = saved.revision.updatedAt;
    {
        // G2: the ops of a timeline save reach a watcher of the facade as their JSON text.
        auto receiver = std::make_shared<QueueReceiver>();
        auto events = std::make_shared<std::vector<documents::DocumentEvent>>();
        auto subscription = docs->watch(documents::DocumentKind::Timeline, f.timeline(), receiver,
                                        [events](const documents::DocumentEvent& event) { events->push_back(event); });
        Json withOps = Json::parse(timelineBody("facade ops"));
        withOps["ops"] = Json::array({{{"tool", "add_marker"}, {"input", {{"timeMs", 0}}}}});
        documents::SaveRequest opsSave;
        opsSave.kind = documents::DocumentKind::Timeline;
        opsSave.id = f.timeline();
        opsSave.base = saved.revision;
        opsSave.mutationId = hex32();
        opsSave.body = bytes(withOps.dump());
        const auto opsSaved = okValue(docs->save(std::move(opsSave)).wait(), "Documents::save with ops");
        const auto ofSave = [&]() -> const documents::DocumentEvent* {
            for (const auto& event : *events) {
                if (event.revision.updatedAt == opsSaved.revision.updatedAt) return &event;
            }
            return nullptr;
        };
        require(waitFor([&] { receiver->drain(); return ofSave() != nullptr; }), "the event of the save with ops arrives");
        require(!ofSave()->ops.empty() && Json::parse(text(ofSave()->ops)) == withOps.at("ops"), "the event carries the ops");
        lastUpdatedAt = opsSaved.revision.updatedAt;
    }
    auto denied = docs->load(documents::DocumentKind::Workflow, "x", Priority::Default).wait();
    require(!denied && denied.error().code == Errc::NotGranted, "kind without a grant");
    // documents.lifecycle.v1 (S5): create and remove through the facade.
    const Json createBody = {{"name", "Made by the facade"}, {"projectId", f.users.at("1").at("projectId")}};
    auto created = docs->create(documents::DocumentKind::Timeline, bytes(createBody.dump())).wait();
    require(created.has_value(), "Documents::create: " + (created ? std::string() : describe(created.error())));
    require(Json::parse(text(created.value().body)).at("name") == "Made by the facade", "the created document");
    const std::string createdId = Json::parse(text(created.value().body)).at("id");
    require(docs->remove(documents::DocumentKind::Timeline, createdId).wait().has_value(), "Documents::remove");

    // A JS script and a mini app make the same round trip: create, load, save, versions, remove.
    for (const auto kind : {documents::DocumentKind::JsScript, documents::DocumentKind::Application}) {
        const std::string name(documents::documentKindName(kind));
        documents::DocumentGrants appGrants;
        appGrants.readDocuments = appGrants.writeDocuments = {kind};
        auto appDocs = openDocuments(client, appGrants);
        Json appBody = {{"name", "Made by the facade"}, {"projectId", f.users.at("1").at("projectId")}};
        // The daemon makes the empty JS script itself, and takes the first document of a mini app from the caller.
        if (kind == documents::DocumentKind::Application) {
            appBody["document"] = {{"schemaVersion", 5}, {"ui", {{"root", {{"props", Json::object()}}}, {"content", Json::array()}}},
                                   {"operations", Json::array()}, {"resources", Json::array()}, {"variables", Json::array()}};
        }
        auto made = appDocs->create(kind, bytes(appBody.dump())).wait();
        require(made.has_value(), name + " create: " + (made ? std::string() : describe(made.error())));
        const std::string madeId = Json::parse(text(made.value().body)).at("id");
        require(made.value().kind == kind && made.value().id == madeId, name + " create envelope");
        const auto read = okValue(appDocs->load(kind, madeId, Priority::Default).wait(), name + " load");
        const Json readBody = Json::parse(text(read.body));
        require(readBody.at("name") == "Made by the facade" && readBody.at("document").is_object(), name + " loaded document");
        require(!read.revision.updatedAt.empty(), name + " load revision");
        documents::SaveRequest rename;
        rename.kind = kind;
        rename.id = madeId;
        rename.base = read.revision;
        rename.mutationId = hex32();
        rename.body = bytes(Json{{"name", "Renamed by the facade"}, {"document", readBody.at("document")}}.dump());
        const auto renamed = okValue(appDocs->save(rename).wait(), name + " save");
        require(!renamed.replayed && !renamed.revision.updatedAt.empty(), name + " save result");
        const auto replay = okValue(appDocs->save(rename).wait(), name + " save again");
        require(replay.replayed && replay.revision.updatedAt == renamed.revision.updatedAt, name + " save replays");
        const auto reread = okValue(appDocs->load(kind, madeId, Priority::Default).wait(), name + " load after save");
        require(Json::parse(text(reread.body)).at("name") == "Renamed by the facade", name + " saved name");
        require(reread.revision.updatedAt == renamed.revision.updatedAt, name + " revision after save");
        // Rows::loadDocument reads the same document through the row facade.
        const auto rowKind = kind == documents::DocumentKind::JsScript ? rows::DocumentKind::JsScript : rows::DocumentKind::Application;
        rows::RowGrants appRowGrants;
        appRowGrants.readDocuments = {rowKind};
        auto appRows = openRows(client, appRowGrants);
        const auto rowDocument = okValue(appRows->loadDocument(rowKind, madeId, Priority::Default).wait(), name + " Rows::loadDocument");
        require(Json::parse(text(rowDocument)).at("name") == "Renamed by the facade", name + " Rows::loadDocument body");
        auto rowOther = appRows->loadDocument(rows::DocumentKind::Timeline, f.timeline(), Priority::Default).wait();
        require(!rowOther && rowOther.error().code == Errc::NotGranted, name + " row facade has no timeline grant");
        const auto history = okValue(documentVersions(*client, kind, madeId).wait(), name + " versions");
        require(Json::parse(text(history)).is_array() || Json::parse(text(history)).is_object(), name + " versions JSON");
        auto otherKind = appDocs->load(documents::DocumentKind::Timeline, f.timeline(), Priority::Default).wait();
        require(!otherKind && otherKind.error().code == Errc::NotGranted, name + " facade has no timeline grant");
        require(appDocs->remove(kind, madeId).wait().has_value(), name + " remove");
        auto gone = appDocs->load(kind, madeId, Priority::Default).wait();
        require(!gone && gone.error().code == Errc::NotFound, name + " is gone after remove");
    }

    rows::RowGrants rowGrants;
    rowGrants.readRows = {rows::Kind::Timeline};
    rowGrants.readDocuments = {rows::DocumentKind::Timeline};
    auto table = openRows(client, rowGrants);
    const auto row = okValue(table->get(rows::Kind::Timeline, f.timeline(), Priority::Default).wait(), "Rows::get");
    require(text(row).find(lastUpdatedAt) != std::string::npos, "Rows::get sees the save");
    const auto page = okValue(table->listPage(rows::Kind::Timeline, {}, Priority::Default).wait(), "Rows::listPage");
    require(text(page.body).find(f.timeline()) != std::string::npos, "Rows::listPage body");
    const auto document = okValue(table->loadDocument(rows::DocumentKind::Timeline, f.timeline(), Priority::Default).wait(), "Rows::loadDocument");
    require(text(document).find("facade") != std::string::npos, "Rows::loadDocument body");
    auto rowDenied = table->get(rows::Kind::Asset, "x", Priority::Default).wait();
    require(!rowDenied && rowDenied.error().code == Errc::NotGranted, "row kind without a grant");

    auto secrets = openSecrets(client, {"OPENAI_API_KEY"});
    auto listed = secrets->list().wait();
    require(listed.has_value() && listed.value().size() == 1 && !listed.value().front().configured, "Secrets::list shows the known name, not configured");
    // The suite's key store gives no answer, so a read has no value (Q7).
    require(!secrets->source()->read("OPENAI_API_KEY").has_value(), "SecretSource::read has no value");
    const auto versions = okValue(documentVersions(*client, documents::DocumentKind::Timeline, f.timeline()).wait(), "documentVersions");
    require(!text(versions).empty(), "versions JSON");
    close(client);
    finish(f);
}

void settingsModule() {
    const Fixture f = makeFixture("loopback-settings");
    auto client = connect(f.database);
    auto settings = settings::module(client->moduleCall());
    const std::string before = text(okValue(settings->list().wait(), "settings.list"));
    require(Json::parse(before).is_object(), "settings.list JSON");
    // Raw legacy settings.list RPC is removed in v2 (served via generic rows.* inside settings::module).
    auto legacySettings = client->call("settings.list").wait();
    require(!legacySettings && legacySettings.error().code == Errc::Unsupported, "legacy settings.list is Unsupported on v2");
    {
        auto updated = settings->update({{"FONT_PATH", "/tmp/loopback-comfy"}}).wait();
        require(updated.has_value(), "settings.update: " + (updated ? std::string() : describe(updated.error())));
    }
    require(text(okValue(settings->list().wait(), "settings.list")).find("/tmp/loopback-comfy") != std::string::npos, "list shows the update");
    require(okValue(settings->alwaysAllowed().wait(), "toolRules").empty(), "no tool rule yet");
    const auto rules = okValue(settings->setToolRule("run_workflow", ToolRule::AlwaysAllow).wait(), "setToolRule");
    require(rules == std::vector<std::string>{"run_workflow"}, "setToolRule result");
    require(okValue(settings->alwaysAllowed().wait(), "toolRules") == rules, "toolRules shows the rule");
    // A second user has its own settings.
    auto other = connect(f.database, "2");
    auto otherSettings = settings::module(other->moduleCall());
    require(okValue(otherSettings->alwaysAllowed().wait(), "toolRules of user 2").empty(), "settings are owner scoped");
    close(other);
    close(client);
    finish(f);
}

// F10: listEntities filters by entity marker, kind, and tags before limiting, so
// older entities remain visible behind more than 1,000 newer ordinary images.
void entitiesListBeyondImageLimit() {
    const Fixture f = makeFixture("loopback-entities-limit");
    const std::string userId = "1";
    const std::string projectId = f.users.at("1").at("projectId").get<std::string>();
    const std::string olderPropId = "00000000000000000000000000000001";
    const std::string olderCharId = "00000000000000000000000000000002";
    std::string batch = "BEGIN IMMEDIATE;";
    batch += "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, created_at) VALUES "
             "('" + olderPropId + "','" + userId + "','" + projectId + "','" + userId + "','old-prop.png','image/png',"
             "'{\"nodetool_entity\":{\"kind\":\"prop\",\"name\":\"Old Lamp\",\"descriptor\":\"brass\",\"tags\":[\"vintage\"]}}','2020-01-01T00:00:00.000Z');";
    batch += "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, created_at) VALUES "
             "('" + olderCharId + "','" + userId + "','" + projectId + "','" + userId + "','old-hero.png','image/png',"
             "'{\"nodetool_entity\":{\"kind\":\"character\",\"name\":\"Old Hero\",\"descriptor\":\"coat\",\"tags\":[\"lead\"]}}','2020-01-02T00:00:00.000Z');";
    for (int i = 0; i < 1005; ++i) {
        char idBuf[33];
        std::snprintf(idBuf, sizeof(idBuf), "1000000000000000000000000000%04d", i);
        char tsBuf[32];
        std::snprintf(tsBuf, sizeof(tsBuf), "2026-06-01T00:%02d:%02d.000Z", i / 60, i % 60);
        batch += "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, created_at) VALUES "
                 "('" + std::string(idBuf) + "','" + userId + "','" + projectId + "','" + userId + "','img.png','image/png','{}','" + tsBuf + "');";
    }
    batch += "COMMIT;";
    sql(f.database, batch);

    auto client = connect(f.database);
    const Reply all = okValue(
        client->call("rows.list", {{"kind", "entity"}, {"query", {{"projectId", projectId}}}}).wait(),
        "rows.list entity all");
    const Json allArr = Json::parse(text(all.payload));
    require(allArr.is_array() && allArr.size() == 2, "both older entities returned behind 1005 images: " + allArr.dump());
    require(allArr.at(0).at("id") == olderCharId && allArr.at(1).at("id") == olderPropId, "newest entity first");

    const Reply filtered = okValue(
        client->call("rows.list", {{"kind", "entity"}, {"query", {{"projectId", projectId}, {"kind", "prop"}, {"tags", {"vintage"}}, {"limit", 1}}}}).wait(),
        "rows.list entity filtered");
    const Json filteredArr = Json::parse(text(filtered.payload));
    require(filteredArr.is_array() && filteredArr.size() == 1 && filteredArr.at(0).at("id") == olderPropId,
            "filtered entity returned with limit 1: " + filteredArr.dump());

    const Reply zero = okValue(
        client->call("rows.list", {{"kind", "entity"}, {"query", {{"projectId", projectId}, {"limit", 0}}}}).wait(),
        "rows.list entity limit 0");
    const Json zeroArr = Json::parse(text(zero.payload));
    require(zeroArr.is_array() && zeroArr.empty(), "limit 0 returns empty array");

    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"methods", methods}, {"facades", facades}, {"settings-module", settingsModule},
                                 {"entities-list-beyond-image-limit", entitiesListBeyondImageLimit}});
} catch (...) {
    return EXIT_FAILURE;
}
