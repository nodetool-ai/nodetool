#include "asset_references.h"
#include "asset_manage.h"
#include "asset_reference_store.h"
#include "generic_write.h"
#include "read_store.h"
#include "save_sql.h"

#include "nodetool/daemon/transport.h"

#include <filesystem>
#include <fstream>
#include <future>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
using nodetool::daemon::server::assetmanage::AssetReferenceCheck;
const std::string image(32, 'a');
const std::string entity(32, 'b');
const std::string unrelated(32, 'c');

void check(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

std::string entityMetadata(const std::string& reference) {
    return R"({"nodetool_entity":{"kind":"location","reference_asset_id":")" + reference + R"("}})";
}

void verify() {
    AssetReferenceCheck one({image});
    check(one.documentReferences(R"({"source":"asset://)" + image + R"(.png"})"), "direct URI");
    check(one.documentReferences(R"({"asset_id":")" + image + R"("})"), "typed asset ID");
    check(one.documentReferences("![frame](asset://" + image + ".png)"), "text document versions");
    check(!one.documentReferences(R"({"notes":")" + image + R"("})"), "plain notes are not references");
    check(!one.documentReferences(R"({"asset_id":")" + unrelated + R"("})"), "unrelated references");
    check(!one.entityReferences(), "no entity metadata");

    one.addEntity(entity, entityMetadata(" " + image + " "));
    check(one.entityReferences(), "entity's reference image is in use");
    check(one.documentReferences(R"({"entityIds":[")" + entity + R"("]})", true), "storyboard cast reference image");
    check(one.documentReferences(R"({"shots":[{"location_id":")" + entity + R"("}]})", true),
          "shot location reference image");
    check(one.documentReferences(R"({"screenplay":{"shots":[{"location_id":")" + entity + R"("}]}})", true),
          "legacy screenplay location reference image");

    AssetReferenceCheck entireFolder({image, entity, unrelated});
    entireFolder.addEntity(entity, entityMetadata(image));
    check(!entireFolder.entityReferences(), "references internal to a deletion set do not block");
    check(entireFolder.documentReferences(R"({"shots":[{"location_id":")" + entity + R"("}]})", true),
          "persisted storyboard blocks removal of the entire folder");

    AssetReferenceCheck self({image});
    self.addEntity(image, entityMetadata(image));
    check(!self.entityReferences(), "self reference does not block");
    self.addEntity(entity, R"({"asset_id":")" + image + R"("})");
    check(!self.entityReferences(), "metadata without entity marker is ignored");
    self.addEntity(entity, R"({"nodetool_entity":{"kind":"unknown","reference_asset_id":")" + image + R"("}})");
    check(!self.entityReferences(), "invalid entity kind is ignored");
}

namespace fs = std::filesystem;
using namespace nodetool::daemon;
using namespace nodetool::daemon::server;
using nlohmann::json;

struct Scratch {
    fs::path path = fs::temp_directory_path() / ("daemon-asset-reference-" + transport::randomHex32());
    Scratch() { fs::create_directory(path); }
    ~Scratch() { std::error_code ec; fs::remove_all(path, ec); }
};

void sql(sqlite3* db, const char* text) {
    if (!savesql::exec(db, text)) throw std::runtime_error(sqlite3_errmsg(db));
}

void insertAsset(sqlite3* db, const std::string& id, const std::string& name, const std::string& type,
                 const std::string& project, const std::string& path, const std::string& parent = {},
                 const std::string& metadata = {}) {
    savesql::Statement insert(db, "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, workspace_path, external_path) VALUES (?, 'owner', ?, ?, ?, ?, ?, ?, NULL)");
    check(insert.text(id).text(project).text(parent).text(name).text(type).text(metadata).text(path).done(), "add fixture asset");
}

bool hasAsset(sqlite3* db, const std::string& id) {
    savesql::Statement query(db, "SELECT 1 FROM nodetool_assets WHERE id = ?");
    return query.text(id).row();
}

void verifyDelete(bool stdio) {
    Scratch scratch;
    const auto project = scratch.path / "project";
    const auto assets = scratch.path / "assets";
    fs::create_directories(project / "Takes");
    fs::create_directories(assets / "owner");

    const auto database = scratch.path / "data.sqlite";
    sqlite3* raw = nullptr;
    check(sqlite3_open_v2(wire::pathUtf8(database).c_str(), &raw, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr) == SQLITE_OK, "open database");
    savesql::Db db(raw);
    const auto registry = DescriptorRegistry::loadFromFile(NODETOOL_DAEMON_ASSET_REFERENCE_DESCRIPTORS);
    check(registry.has_value(), "read production row descriptors");
    const auto* assetTable = registry.value().findByKind("asset");
    check(assetTable != nullptr, "asset descriptor exists");
    std::string assetSchema = "CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY";
    for (const auto& column : assetTable->columns) {
        if (column.name != "id") assetSchema += ", " + column.name;
    }
    assetSchema += ")";
    sql(raw, assetSchema.c_str());
    sql(raw, R"(
        CREATE TABLE projects (id TEXT, user_id TEXT, workspace_id TEXT, deleted_at TEXT, kind TEXT, created_at TEXT);
        CREATE TABLE nodetool_workspaces (id TEXT, user_id TEXT, path TEXT);
        CREATE TABLE storyboards (id TEXT, user_id TEXT, document TEXT);
        CREATE TABLE text_document_versions (asset_id TEXT, user_id TEXT, content TEXT);
        CREATE TABLE timeline_sequence_versions (user_id TEXT, document TEXT);
        CREATE TABLE games (id TEXT, user_id TEXT, project_id TEXT, workspace_id TEXT, name TEXT, source_root TEXT, current_revision TEXT, draft_version_id TEXT);
        CREATE TABLE game_draft_changes (id TEXT, game_id TEXT, user_id TEXT, before_digest TEXT, after_digest TEXT);
        CREATE TABLE document_undo_entries (document_id TEXT, kind TEXT);
        CREATE TABLE document_revision_deltas (document_id TEXT, kind TEXT);
        INSERT INTO projects VALUES ('project', 'owner', 'workspace', NULL, 'project', '');
    )");
    savesql::Statement workspace(raw, "INSERT INTO nodetool_workspaces VALUES ('workspace', 'owner', ?)");
    check(workspace.text(wire::pathUtf8(project)).done(), "add fixture workspace");
    insertAsset(raw, image, "Image.png", "image/png", "project", "Takes/Image.png");
    insertAsset(raw, unrelated, "Other.png", "image/png", "project", "Takes/Other.png");
    insertAsset(raw, entity, "Location.png", "image/png", "default", "", "", entityMetadata(image));
    const auto thumbnail = assets / "owner" / (unrelated + "_thumb.jpg");
    const auto entityPicture = assets / "owner" / (entity + ".png");
    for (const auto& file : {project / "Takes" / "Image.png", project / "Takes" / "Other.png", thumbnail, entityPicture}) {
        std::ofstream output(file);
        output << "fixture bytes";
        check(bool(output), "write fixture bytes");
    }
    const auto gap = GapStore::open({database, "test-instance"});
    check(gap.has_value(), "open gap store");
    const auto rpc = [&](GapRequest request) {
        auto reply = std::make_shared<std::promise<GapOutcome>>();
        auto future = reply->get_future();
        gap.value()->submit(std::move(request), [reply](GapOutcome outcome) { reply->set_value(std::move(outcome)); });
        return future.get();
    };
    // The integration test drives the normal SQLite stores from the Node host
    // using pipes. No listener, database path or caller-supplied identity.
    if (stdio) {
        for (std::string line; std::getline(std::cin, line);) {
            const auto request = json::parse(line);
            const auto method = request.at("method").get<std::string>();
            const auto params = request.at("params");
            const auto read = [&](const std::string& procedure, const std::string& input) -> json {
                const auto result = reads::run(raw, {"owner", procedure, input}, &registry.value());
                if (result.error) { return {{"error", result.error->message}}; }
                return {{"payload", result.body}};
            };
            json response;
            if (method == "rows.list" || method == "rows.get") {
                check(params.at("kind") == "asset", "only asset reads");
                response = read(method == "rows.list" ? "assets.list" : "assets.get", params.dump());
            } else {
                const auto result = rpc({1, method, "owner", params, true, {}, request.value("payload", "")});
                if (result.error) { response = {{"error", result.error->message}}; }
                else if (!result.payloadProcedure.empty()) { response = read(result.payloadProcedure, result.payloadInput); }
                else { response = {{"result", result.result}}; }
            }
            std::cout << response.dump() << std::endl;
        }
        return;
    }
    const auto remove = [&](std::string id) {
        return rpc({0, "assets.delete", "owner", {{"id", std::move(id)}}, true});
    };
    const auto registerDraft = [&](std::uint64_t connection, const std::string& document) {
        return rpc({connection, "documents.draft.register", "owner", {{"draftId", "board"}, {"kind", "storyboard"}}, true, {}, document});
    };
    const auto releaseDraft = [&](std::uint64_t connection) {
        return rpc({connection, "documents.draft.release", "owner", {{"draftId", "board"}}, true});
    };
    const auto empty = rpc({0, "assets.createFolder", "owner",
                            {{"projectId", "project"}, {"name", "Empty"}, {"parentId", "owner"}}, true});
    check(!empty.error && empty.events.size() == 1 && empty.events.front().id == "dir:project:Empty" &&
          empty.events.front().change == wire::Change::Created, "empty folder creation notifies watchers");
    const auto renamed = rpc({0, "assets.updateMetadata", "owner",
                              {{"id", "dir:project:Empty"}, {"name", "Renamed"}}, true});
    check(!renamed.error && renamed.events.size() == 2 &&
          renamed.events.front().id == "dir:project:Empty" && renamed.events.front().change == wire::Change::Deleted &&
          renamed.events.back().id == "dir:project:Renamed" && renamed.events.back().change == wire::Change::Created,
          "empty folder rename replaces its synthetic asset id");
    const auto emptyRemoved = remove("dir:project:Renamed");
    check(!emptyRemoved.error && emptyRemoved.events.size() == 1 && emptyRemoved.events.front().id == "dir:project:Renamed" &&
          emptyRemoved.events.front().change == wire::Change::Deleted, "empty folder deletion notifies watchers");

    const auto blocked = [](const GapOutcome& reply, std::string_view expected) {
        if (!reply.error || reply.error->code != wire::ErrorCode::InUse ||
            reply.error->message.find(expected) == std::string::npos || !reply.events.empty()) {
            throw std::runtime_error("expected reference to " + std::string(expected) + ": " +
                                     (reply.error ? reply.error->message : reply.result.dump()));
        }
    };

    sql(raw, "UPDATE nodetool_assets SET name = 'IMAGE_%25.png' WHERE name = 'Image.png'");
    const auto search = reads::run(raw, {"owner", "assets.list", R"({"query":{"search":"image_%","project_id":"project"}})"}, &registry.value());
    check(!search.error, "asset search answered");
    const auto matches = json::parse(search.body).at("assets");
    check(matches.size() == 1 && matches.front().at("id") == image, "search is literal and crosses project directories");
    const auto otherOwner = reads::run(raw, {"another-user", "assets.list", R"({"query":{"search":"image_%"}})"}, &registry.value());
    check(!otherOwner.error && json::parse(otherOwner.body).at("assets").empty(), "search stays within the owner");

    // Replacing a reference image must keep its id and its existing users.
    const auto staged = rpc({0, "assets.stage", "owner",
                             {{"name", "replacement.png"}, {"contentType", "image/png"}, {"replaceAssetId", image}}, true});
    check(!staged.error, "stage reference image replacement");
    const auto replacementPath = wire::pathFromUtf8(staged.result.at("path").get<std::string>());
    std::ofstream(replacementPath) << "updated reference pixels";
    const auto outdated = rpc({0, "assets.replaceBytes", "owner",
                               {{"id", image}, {"handle", staged.result.at("handle")}, {"expectedUpdatedAt", "old"}}, true});
    check(outdated.error && outdated.error->code == wire::ErrorCode::Conflict && outdated.events.empty(),
          "stale replacement does not publish");
    const auto replaced = rpc({0, "assets.replaceBytes", "owner",
                               {{"id", image}, {"handle", staged.result.at("handle")}}, true});
    check(!replaced.error && replaced.events.size() == 1 && replaced.events.front().id == image,
          "replace publishes an update on the original asset id");
    std::ifstream changed(project / "Takes" / "Image.png");
    std::string pixels;
    std::getline(changed, pixels);
    changed.close();
    check(pixels == "updated reference pixels", "replacement updates the original file");

    blocked(remove(image.substr(0, 12)), "entity");
    savesql::Statement board(raw, "INSERT INTO storyboards VALUES ('board', 'owner', ?)");
    check(board.text(R"({"shots":[{"location_id":")" + entity + R"("}]})").done(), "persist storyboard");
    blocked(remove("dir:project:Takes"), "document");
    check(hasAsset(raw, image) && hasAsset(raw, unrelated), "directory keeps both rows");
    check(fs::exists(project / "Takes" / "Image.png") && fs::exists(project / "Takes" / "Other.png") &&
          fs::exists(thumbnail), "directory keeps all files and derivatives");
    const json initial = json::parse(entityMetadata(image));
    const auto cleared = rpc({0, "assets.updateMetadata", "owner",
                             {{"id", entity}, {"expectedMetadata", initial}, {"metadata", {{"keep", 7}}}}, true});
    check(!cleared.error && cleared.events.size() == 1 && cleared.events.front().id == entity,
          "remove marker through metadata CAS");
    check(hasAsset(raw, entity) && fs::exists(entityPicture), "removing the marker retains the asset and file");
    savesql::Statement selected(raw, "SELECT metadata FROM nodetool_assets WHERE id = ?");
    check(selected.text(entity).row() && json::parse(std::get<std::string>(selected.column(0))) == json{{"keep", 7}},
          "marker removal preserves unrelated asset metadata");
    check(!selected.row(), "release read transaction before writes");
    const auto stale = rpc({0, "assets.updateMetadata", "owner",
                           {{"id", entity}, {"expectedMetadata", initial}, {"metadata", initial}}, true});
    check(stale.error && stale.error->code == wire::ErrorCode::Conflict, "stale entity metadata cannot overwrite the change");
    sql(raw, "DELETE FROM storyboards;");

    const auto draftBoard = R"({"shots":[{"image_asset_id":")" + image + R"("}]})";
    const auto refs = assetmanage::documentAssetReferences(draftBoard, true);
    check(refs.size() == 1 && refs.front() == image, "scan unsaved storyboard shot");
    const auto untrusted = rpc({1, "documents.draft.register", "owner", {{"draftId", "board"}, {"kind", "storyboard"}},
                                false, {}, draftBoard});
    check(untrusted.error && untrusted.error->code == wire::ErrorCode::GrantDenied, "require trusted draft publisher");
    check(!registerDraft(1, R"({"look_preset_ids":["warm"],"shots":[{"location_id":"location-slug","image_asset_id":")" +
                               image + R"("}]})").error, "register unsaved storyboard with preset and location names");
    fs::remove(project / "Takes" / "Image.png");
    const auto rescan = rpc({0, "assets.rescan", "owner", {{"projectId", "project"}, {"pruneMissing", true}}, true});
    check(!rescan.error && rescan.result.at("missing") == 1 && rescan.result.at("pruned") == 0 && hasAsset(raw, image),
          "rescan retains an open draft's asset row when its file goes missing");
    std::ofstream(project / "Takes" / "Image.png") << "restored fixture bytes";
    blocked(remove("dir:project:Takes"), "open draft");
    const auto draftDelete = json{{"ops", json::array({{{"delete", "asset"}, {"id", image}}})}}.dump();
    const auto genericDraftDelete = genericwrite::run(raw, scratch.path / "data.sqlite", registry.value(), nodetool::FolderRoots{},
                                                      {"owner", "test", draftDelete, wire::Limits{}.maxPayloadBytes, gap.value()->drafts()});
    check(genericDraftDelete.error && genericDraftDelete.error->code == wire::ErrorCode::InUse &&
          genericDraftDelete.events.empty(), "generic deletion observes draft registration");

    const std::string missing(32, 'f');
    insertAsset(raw, missing, "Absent.png", "image/png", "project", "Takes/Absent.png");
    const auto failedReplacement = registerDraft(1, R"({"asset_id":")" + missing + R"("})");
    check(failedReplacement.error && failedReplacement.error->code == wire::ErrorCode::NotFound, "missing file refusal");
    blocked(remove(image), "open draft");
    check(!releaseDraft(2).error, "releasing another connection's name is harmless");
    blocked(remove(image), "open draft");
    check(!registerDraft(2, draftBoard).error, "register a second draft with the same name");
    check(!releaseDraft(1).error, "release the first draft");
    blocked(remove(image), "open draft");

    savesql::Statement saved(raw, "INSERT INTO storyboards VALUES ('saved-draft', 'owner', ?)");
    check(saved.text(draftBoard).done(), "save storyboard while draft holds references");
    gap.value()->connectionClosed(2);
    blocked(remove(image), "saved document");
    sql(raw, "DELETE FROM storyboards");
    check(!registerDraft(3, draftBoard).error, "register a draft before connection loss");
    blocked(remove(image), "open draft");
    gap.value()->connectionClosed(3);
    check(!remove(image).error, "lost connection releases unpersisted draft");
    const auto lateRegistration = registerDraft(4, draftBoard);
    check(lateRegistration.error && lateRegistration.error->code == wire::ErrorCode::NotFound, "missing row refusal");
    insertAsset(raw, image, "Image.png", "image/png", "project", "Takes/Image.png");
    std::ofstream(project / "Takes" / "Image.png") << "restored fixture bytes";
    sql(raw, "DELETE FROM nodetool_assets WHERE name = 'Absent.png'");

    const std::string markdown(32, 'd');
    insertAsset(raw, markdown, "Notes.md", "text/markdown", "project", "Notes.md");
    {
        std::ofstream notes(project / "Notes.md");
        notes << "![Frame](asset://" << image << ".png)";
    }
    blocked(remove(image), "document");
    fs::remove(project / "Notes.md");

    savesql::Statement version(raw, "INSERT INTO text_document_versions VALUES (?, 'owner', ?)");
    check(version.text(markdown).text("![Frame](asset://" + image + ".png)").done(), "persist document version");
    blocked(remove(image), "document");
    sql(raw, "DELETE FROM text_document_versions");
    savesql::Statement timelineVersion(raw, "INSERT INTO timeline_sequence_versions VALUES ('owner', ?)");
    check(timelineVersion.text(R"({"clips":[{"asset_id":")" + image + R"("}]})").done(), "persist timeline version");
    blocked(remove(image), "document");
    sql(raw, "DELETE FROM timeline_sequence_versions");

    // Games table asset reference protection: web game revision, web game draft, and native game snapshot.
    fs::create_directories(project / "games" / "g1" / "revisions" / "rev1");
    fs::create_directories(project / "games" / "g1" / "drafts");
    fs::create_directories(project / "games" / "g2" / "native");
    {
        std::ofstream gRev(project / "games" / "g1" / "revisions" / "rev1" / "game.json");
        gRev << R"({"id":"g1","assets":[{"asset_id":")" << image << R"("}]})";
        check(bool(gRev), "write web game revision");
    }
    sql(raw, "INSERT INTO games VALUES ('g1', 'owner', 'project', 'workspace', 'WebGame', 'games/g1', 'rev1', 'd1')");
    blocked(remove(image), "saved document");
    fs::remove(project / "games" / "g1" / "revisions" / "rev1" / "game.json");
    {
        std::ofstream gDraft(project / "games" / "g1" / "drafts" / "d1.json");
        gDraft << R"({"id":"g1","sprite":"asset://)" << image << R"(.png"})";
        check(bool(gDraft), "write web game draft");
    }
    blocked(remove(image), "saved document");
    fs::remove(project / "games" / "g1" / "drafts" / "d1.json");
    // CPP-22: retained undo draft version referenced via game_draft_changes.before_digest blocks deletion.
    {
        std::ofstream gUndo(project / "games" / "g1" / "drafts" / "undo1.json");
        gUndo << R"({"id":"g1","undoSprite":"asset://)" << image << R"(.png"})";
        check(bool(gUndo), "write web game undo draft");
    }
    sql(raw, "INSERT INTO game_draft_changes VALUES ('chg1', 'g1', 'owner', 'undo1', 'd1')");
    blocked(remove(image), "saved document");
    fs::remove(project / "games" / "g1" / "drafts" / "undo1.json");
    sql(raw, "DELETE FROM game_draft_changes");
    sql(raw, "DELETE FROM games WHERE id = 'g1'");

    {
        std::ofstream gNative(project / "games" / "g2" / "native" / "initial.json");
        gNative << R"({"id":"g2","mesh":{"asset_id":")" << image << R"("}})";
        check(bool(gNative), "write native game document");
    }
    sql(raw, "INSERT INTO games VALUES ('g2', 'owner', 'project', 'workspace', 'NativeGame', 'games/g2', '1', '')");
    blocked(remove(image), "saved document");
    fs::remove(project / "games" / "g2" / "native" / "initial.json");
    sql(raw, "DELETE FROM games WHERE id = 'g2'");

    const auto removed = remove("dir:project:Takes");
    check(!removed.error && removed.events.size() == 3, "unreferenced folder can be deleted");
    check(!hasAsset(raw, image) && !hasAsset(raw, unrelated) && !fs::exists(thumbnail), "unreferenced directory is removed");

    const std::string folder(32, 'e');
    insertAsset(raw, folder, "Loose", "folder", "default", "");
    insertAsset(raw, image, "Image.png", "image/png", "default", "", folder);
    insertAsset(raw, unrelated, "Other.png", "image/png", "default", "", folder);
    savesql::Statement direct(raw, "INSERT INTO storyboards VALUES ('direct', 'owner', ?)");
    check(direct.text(R"({"shots":[{"asset_id":")" + image + R"("}]})").done(), "persist direct storyboard reference");
    blocked(remove(folder), "document");
    check(hasAsset(raw, folder) && hasAsset(raw, image) && hasAsset(raw, unrelated), "loose folder keeps all rows");

    const auto ops = json::array({{{"delete", "asset"}, {"id", unrelated}}, {{"delete", "asset"}, {"id", image}}});
    const auto genericArgs = json{{"ops", ops}}.dump();
    const auto generic = genericwrite::run(raw, scratch.path / "data.sqlite", registry.value(), nodetool::FolderRoots{},
                                           {"owner", "test", genericArgs});
    if (!generic.error || generic.error->code != wire::ErrorCode::InUse || !generic.events.empty()) {
        throw std::runtime_error("expected generic delete reference refusal: " +
                                 (generic.error ? generic.error->message : generic.result));
    }
    check(hasAsset(raw, image) && hasAsset(raw, unrelated), "generic row batch rolls back both rows");
}
} // namespace

int main(int argc, char** argv) {
    try {
        verify();
        verifyDelete(argc == 2 && std::string_view(argv[1]) == "--stdio");
        std::cout << "Asset reference checks passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
