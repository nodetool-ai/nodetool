#include "asset_reference_store.h"

#include "gap_files.h"
#include "gap_names.h"
#include "store_common.h"

#include "nodetool/daemon/wire/paths.h"

#include <filesystem>
#include <map>
#include <optional>

namespace nodetool::daemon::server::assetmanage {
namespace {

namespace fs = std::filesystem;
using savesql::Statement;
using store::refuse;
using wire::ErrorCode;

bool tableExists(sqlite3* db, const char* table) {
    Statement query(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    const bool found = query.text(table).row();
    store::requireOk(db, query, "the table schema");
    return found;
}

void requireDraftAsset(sqlite3* db, const fs::path& assetsDir, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT project_id, content_type, workspace_path, external_path FROM nodetool_assets WHERE id = ? AND user_id = ?");
    const bool found = query.text(id).text(userId).row();
    store::requireOk(db, query, "the draft asset");
    if (!found) throw refuse(ErrorCode::NotFound, "An asset referenced by the draft does not exist", {{"id", id}});
    const auto row = query.all();
    const auto kind = savesql::textOf(row, "content_type");
    if (kind == "folder") return; // Entity markers can be virtual folder assets.

    bool available = false;
    if (const auto external = savesql::textOf(row, "external_path"); !external.empty()) {
        std::error_code error;
        available = fs::is_regular_file(wire::pathFromUtf8(external), error);
    } else if (const auto relative = savesql::textOf(row, "workspace_path"); !relative.empty()) {
        if (const auto folder = store::folderOf(db, userId, savesql::textOf(row, "project_id"))) {
            if (const auto path = gapnames::pathUnder(folder->folder, relative)) {
                available = gapnames::fileInside(folder->folder, *path).has_value();
            }
        }
    } else {
        for (const auto& path : gapnames::legacyFiles(assetsDir, userId, id, kind)) {
            if (gapnames::fileInside(assetsDir, path)) {
                available = true;
                break;
            }
        }
    }
    if (!available) throw refuse(ErrorCode::NotFound, "A file referenced by the draft is unavailable", {{"id", id}});
}

} // namespace

void DraftAssetReferences::replace(sqlite3* db, const fs::path& assetsDir, std::uint64_t connection,
                                   const std::string& userId, const std::string& draftId, AssetReferenceCheck::Ids ids) {
    if (ids.empty()) {
        release(connection, draftId);
        return;
    }
    std::lock_guard lock(m_mutex);
    const Draft* previous = nullptr;
    if (const auto conn = m_connections.find(connection); conn != m_connections.end()) {
        if (const auto old = conn->second.find(draftId); old != conn->second.end()) previous = &old->second;
    }
    for (const auto& id : ids) {
        if (previous && previous->userId == userId && previous->ids.contains(id)) continue;
        requireDraftAsset(db, assetsDir, userId, id);
    }
    m_connections[connection].insert_or_assign(draftId, Draft{userId, std::move(ids)});
}

void DraftAssetReferences::release(std::uint64_t connection, const std::string& draftId) {
    std::lock_guard lock(m_mutex);
    const auto conn = m_connections.find(connection);
    if (conn == m_connections.end()) return;
    conn->second.erase(draftId);
    if (conn->second.empty()) m_connections.erase(conn);
}

void DraftAssetReferences::disconnect(std::uint64_t connection) {
    std::lock_guard lock(m_mutex);
    m_connections.erase(connection);
}

bool DraftAssetReferences::references(const std::string& userId, const AssetReferenceCheck::Ids& ids) const {
    std::lock_guard lock(m_mutex);
    for (const auto& connection : m_connections) {
        for (const auto& draft : connection.second) {
            if (draft.second.userId != userId) continue;
            for (const auto& id : ids) {
                if (draft.second.ids.contains(id)) return true;
            }
        }
    }
    return false;
}

void requireAssetsUnreferenced(sqlite3* db, const std::string& userId, const AssetReferenceCheck::Ids& ids,
                               const DraftAssetReferences* drafts) {
    if (ids.empty()) return;
    if (drafts && drafts->references(userId, ids)) throw refuse(ErrorCode::InUse, "An asset is referenced by an open draft");
    AssetReferenceCheck references(ids);

    Statement entities(db, "SELECT id, metadata FROM nodetool_assets WHERE user_id = ? AND metadata IS NOT NULL");
    entities.text(userId);
    while (entities.row()) {
        const auto row = entities.all();
        references.addEntity(savesql::textOf(row, "id"), savesql::textOf(row, "metadata"));
    }
    store::requireOk(db, entities, "asset references from entity metadata");

    const auto scan = [&](const char* table, const char* columns, bool hasAssetSource = false, bool storyboard = false) {
        // Older database fixtures may omit a document kind.
        if (!tableExists(db, table)) return;
        Statement rows(db, std::string("SELECT ") + columns + " FROM " + table + " WHERE user_id = ?");
        rows.text(userId);
        while (rows.row()) {
            const auto row = rows.all();
            if (hasAssetSource && ids.contains(savesql::textOf(row, "asset_id"))) continue;
            for (const auto& [column, value] : row) {
                if (hasAssetSource && column == "asset_id") continue;
                if (const auto* payload = std::get_if<std::string>(&value);
                    payload && (column == "thumbnail_asset_id" ? ids.contains(*payload) : references.documentReferences(*payload, storyboard))) {
                    throw refuse(ErrorCode::InUse, "An asset is referenced by a saved document");
                }
            }
        }
        store::requireOk(db, rows, "asset references from saved documents");
    };
    scan("storyboards", "document", false, true);
    scan("scripts", "document");
    scan("timeline_sequences", "document");
    scan("image_documents", "document, thumbnail_asset_id");
    scan("js_scripts", "document");
    scan("applications", "document");
    scan("nodetool_workflows", "graph, settings, thumbnail, thumbnail_url, html_app, app_doc");
    scan("nodetool_workflow_versions", "graph");
    scan("timeline_sequence_versions", "document");
    scan("image_document_versions", "document");
    scan("js_script_versions", "document");
    scan("application_versions", "document, workflow_graphs");
    scan("text_document_versions", "asset_id, content", true);

    // A Markdown save can leave the newest content only in its project file.
    Statement markdown(db, "SELECT id, project_id, workspace_path FROM nodetool_assets WHERE user_id = ? AND "
                             "workspace_path IS NOT NULL AND workspace_path != '' AND "
                             "(content_type IN ('text/markdown', 'text/x-markdown') OR lower(name) LIKE '%.md' OR lower(name) LIKE '%.markdown')");
    markdown.text(userId);
    std::map<std::string, std::optional<fs::path>> roots;
    while (markdown.row()) {
        const auto row = markdown.all();
        if (ids.contains(savesql::textOf(row, "id"))) continue;
        const auto project = savesql::textOf(row, "project_id");
        auto [root, inserted] = roots.try_emplace(project);
        if (inserted) {
            if (const auto folder = store::folderOf(db, userId, project)) root->second = folder->folder;
        }
        if (!root->second) continue;
        const auto path = gapnames::pathUnder(*root->second, savesql::textOf(row, "workspace_path"));
        if (!path) continue;
        const auto facts = gapfiles::factsOfChecked(*path);
        if (facts.status == gapfiles::FileFactsStatus::NotFound ||
            (facts.status == gapfiles::FileFactsStatus::Ok && !facts.facts.regular)) continue;
        const auto parent = gapfiles::PinnedDir::openNoFollow(path->parent_path());
        constexpr std::size_t maxMarkdownBytes = 16U * 1024U * 1024U;
        const auto text = parent ? parent->readRegularFile(wire::pathUtf8(path->filename()), maxMarkdownBytes) : std::nullopt;
        if (!text) throw refuse(ErrorCode::Unavailable, "A saved Markdown document could not be checked for asset references");
        if (references.documentReferences(*text)) throw refuse(ErrorCode::InUse, "An asset is referenced by a saved document");
    }
    store::requireOk(db, markdown, "asset references from Markdown files");
    if (references.entityReferences()) throw refuse(ErrorCode::InUse, "An asset is referenced by an entity");
}

} // namespace nodetool::daemon::server::assetmanage
