// The two asset write groups of assets.h over injected calls: the server's
// procedures (Call, Post) and the daemon's methods (DaemonCall). The session
// transport of the Remote group is in assets_session.cpp.

#include <nodetool/app_host/assets.h>
#include <nodetool/documents/documents.h>

#include <nlohmann/json.hpp>

#include <QFileInfo>
#include <QMimeDatabase>
#include <QString>

#include <cmath>
#include <optional>
#include <utility>

namespace nodetool::app {
namespace {

using Json = nlohmann::json;
using nodetool::documents::detail::link;

template<class T> Op<T> failed(Error error) {
    Completion<T> out;
    auto op = out.operation();
    out.complete(std::move(error));
    return op;
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

// A JSON object of the caller, or nullopt for text that is not one.
std::optional<Json> objectOf(const std::string& text) {
    Json parsed = Json::parse(text, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
    return parsed;
}

std::string fileName(const std::string& file) {
    return QFileInfo(QString::fromStdString(file)).fileName().toStdString();
}

struct PreparedImport {
    AssetImport file;
    std::optional<Json> metadata;
};

// The checks both groups make before a request: a readable file, its name
// and its type. Reads the file's type on the calling thread.
Result<PreparedImport> prepared(AssetImport file) {
    const QFileInfo info(QString::fromStdString(file.file));
    if (!info.isFile() || !info.isReadable()) {
        return Error{Errc::NotFound, "Cannot read " + file.file, file.file};
    }
    std::optional<Json> metadata;
    if (!file.metadata.empty()) {
        metadata = objectOf(file.metadata);
        if (!metadata) {
            return Error{Errc::Invalid, "The metadata of an import must be a JSON object.", "metadata"};
        }
    }
    if (file.name.empty()) file.name = fileName(file.file);
    if (file.contentType.empty()) file.contentType = assets::contentTypeOf(file.file);
    return PreparedImport{std::move(file), std::move(metadata)};
}

Error unsupported(std::string message, std::string method) {
    return Error{Errc::Unsupported, std::move(message), std::move(method)};
}

// ---- Remote --------------------------------------------------------------

// Thread-safe: m_call and m_post are immutable and thread-safe. The
// continuations run on the thread that completes each step.
class ServerAssets final : public Assets {
public:
    ServerAssets(assets::Call call, assets::Post post, std::weak_ptr<rows::Rows> rows, assets::Post replace)
        : Assets(std::move(rows)), m_call(std::move(call)), m_post(std::move(post)), m_replace(std::move(replace)) {}

    bool supports(AssetWrite write) const override { return write != AssetWrite::Replace || bool(m_replace); }

    Op<std::string> replaceFile(std::string id, AssetImport request) override {
        if (!m_replace) return Assets::replaceFile(std::move(id), std::move(request));
        auto checked = prepared(std::move(request));
        if (!checked) return failed<std::string>(checked.error());
        const auto& file = checked.value().file;
        return m_replace(Json{{"replace_id", std::move(id)}, {"name", file.name}, {"content_type", file.contentType}}.dump(),
                      file.file, file.contentType);
    }

    Op<ImportedAsset> importFile(AssetImport request) override {
        auto checked = prepared(std::move(request));
        if (!checked) return failed<ImportedAsset>(checked.error());
        const PreparedImport ready = std::move(checked).value();
        const AssetImport& file = ready.file;
        Json fields = {{"name", file.name}, {"content_type", file.contentType}};
        if (!file.workflowId.empty()) fields["workflow_id"] = file.workflowId;
        if (!file.parentId.empty()) fields["parent_id"] = file.parentId;
        if (!file.projectId.empty()) fields["project_id"] = file.projectId;
        if (file.duration && std::isfinite(*file.duration) && *file.duration >= 0.0) fields["duration"] = *file.duration;
        if (ready.metadata) fields["metadata"] = *ready.metadata;
        Completion<ImportedAsset> out;
        auto result = out.operation();
        link(m_post(fields.dump(), file.file, file.contentType), out,
             [call = m_call](Result<std::string> uploaded, const Completion<ImportedAsset>& to) {
                 if (!uploaded) { to.complete(uploaded.error()); return; }
                 const auto asset = objectOf(uploaded.value());
                 const std::string id = asset ? asset->value("id", std::string()) : std::string();
                 if (id.empty()) { to.complete(Error{Errc::Corrupt, "Upload response has no asset id", {}}); return; }
                 if (!asset->value("content_type", std::string()).starts_with("video/")) {
                     to.complete(ImportedAsset{uploaded.value(), {}});
                     return;
                 }
                 // A video asks for its proxy, then reads the row again for the proxy state.
                 const std::string input = Json{{"id", id}}.dump();
                 link(call("assets.ensureProxy", input, true), to,
                      [call, input, row = uploaded.value()](Result<std::string> proxy, const Completion<ImportedAsset>& next) {
                          std::string warning = proxy ? std::string() : proxy.error().message;
                          link(call("assets.get", input, false), next,
                               [row, warning](Result<std::string> fresh, const Completion<ImportedAsset>& last) {
                                   if (!fresh) { last.complete(ImportedAsset{row, fresh.error().message}); return; }
                                   last.complete(ImportedAsset{fresh.value(), warning});
                               });
                      });
             });
        return result;
    }

    Op<std::string> rename(std::string id, std::string name) override {
        return update({{"id", std::move(id)}, {"name", std::move(name)}});
    }
    Op<std::string> move(std::string id, std::string parentId) override {
        return update({{"id", std::move(id)}, {"parent_id", std::move(parentId)}});
    }
    Op<std::string> setFavorite(std::string id, bool favorite) override {
        return update({{"id", std::move(id)}, {"favorite", favorite}});
    }
    Op<std::string> updateMetadata(std::string id, std::string expected, std::string metadata) override {
        const auto next = objectOf(metadata);
        const Json before = Json::parse(expected, nullptr, false);
        if (!next || before.is_discarded()) return failed<std::string>(Error{Errc::Invalid, "The metadata must be JSON objects.", "metadata"});
        return update({{"id", std::move(id)}, {"metadata", *next}, {"expected_metadata", before}});
    }
    Op<std::string> createFolder(std::string name, std::string projectId, std::string parentId) override {
        Json fields = {{"name", std::move(name)}, {"content_type", "folder"}, {"parent_id", std::move(parentId)}};
        if (!projectId.empty()) fields["project_id"] = std::move(projectId);
        return m_post(fields.dump(), {}, {});
    }
    Op<void> remove(std::string id) override {
        Completion<void> out;
        auto result = out.operation();
        link(m_call("assets.delete", Json{{"id", std::move(id)}}.dump(), true), out,
             [](Result<std::string> deleted, const Completion<void>& to) {
                 if (!deleted) to.complete(deleted.error());
                 else to.complete(Result<void>());
             });
        return result;
    }
    Op<std::string> relink(std::string id, std::string path) override {
        return m_call("assets.relinkExternal", Json{{"id", std::move(id)}, {"path", std::move(path)}}.dump(), true);
    }

private:
    Op<std::string> update(const Json& input) { return m_call("assets.update", input.dump(), true); }

    const assets::Call m_call;
    const assets::Post m_post;
    const assets::Post m_replace;
};

// ---- Local ---------------------------------------------------------------

// The daemon's answer to a stage that found no project folder is NotFound.
Error stageError(const Error& error) {
    if (error.code != Errc::NotFound) return error;
    return Error{Errc::NotFound, "This project has no folder on this computer, so files cannot be imported into it.",
                 error.subject};
}

// Thread-safe: m_call and m_serves are immutable and thread-safe. The
// continuations run on the daemon client's IO thread and never block.
class LocalAssets final : public Assets {
public:
    LocalAssets(assets::DaemonCall call, assets::Serves serves, std::weak_ptr<rows::Rows> rows)
        : Assets(std::move(rows)), m_call(std::move(call)), m_serves(std::move(serves)) {}

    bool supports(AssetWrite write) const override {
        switch (write) {
        case AssetWrite::Replace: return m_serves("assets.stage") && m_serves("assets.replaceBytes");
        case AssetWrite::Import: return m_serves("assets.stage") && m_serves("assets.import");
        case AssetWrite::Metadata: return m_serves("assets.updateMetadata");
        case AssetWrite::Rename:
        case AssetWrite::Move:
        case AssetWrite::Favorite: return m_serves("assets.updateMetadata") && manages();
        case AssetWrite::CreateFolder:
        case AssetWrite::Delete:
        case AssetWrite::Relink: return manages();
        }
        return false;
    }

    // assets.stage names the file in the project's Imported folder and gives a
    // handle, assets.import copies the source there and writes the row, and a
    // failed import discards the handle before the error is answered.
    Op<ImportedAsset> importFile(AssetImport request) override {
        auto checked = prepared(std::move(request));
        if (!checked) return failed<ImportedAsset>(checked.error());
        PreparedImport ready = std::move(checked).value();
        const Json stage = {{"projectId", ready.file.projectId}, {"name", ready.file.name}, {"contentType", ready.file.contentType}};
        Completion<ImportedAsset> out;
        auto result = out.operation();
        link(m_call("assets.stage", stage.dump()), out,
             [call = m_call, ready = std::move(ready)](Result<Bytes> staged, const Completion<ImportedAsset>& to) {
                 if (!staged) { to.complete(stageError(staged.error())); return; }
                 const auto answer = objectOf(textOf(staged.value()));
                 const std::string handle = answer ? answer->value("handle", std::string()) : std::string();
                 if (handle.empty()) { to.complete(Error{Errc::Corrupt, "The daemon answered no staging handle.", {}}); return; }
                 const AssetImport& file = ready.file;
                 Json params = {{"handle", handle}, {"source", file.file}};
                 if (!file.parentId.empty()) params["parentId"] = file.parentId;
                 if (!file.workflowId.empty()) params["workflowId"] = file.workflowId;
                 if (file.duration && std::isfinite(*file.duration) && *file.duration >= 0.0) params["duration"] = *file.duration;
                 if (ready.metadata) params["metadata"] = *ready.metadata;
                 link(call("assets.import", params.dump()), to,
                      [call, handle, name = file.name](Result<Bytes> imported, const Completion<ImportedAsset>& next) {
                          if (imported) {
                              const auto row = objectOf(textOf(imported.value()));
                              // A repeat after the commit can answer without the row: the handle is the asset's id.
                              next.complete(ImportedAsset{row && row->contains("id") ? row->dump() : Json{{"id", handle}, {"name", name}}.dump(), {}});
                              return;
                          }
                          Error error = imported.error();
                          error.message = "Could not import " + name + ": " + error.message;
                          link(call("assets.discard", Json{{"handle", handle}}.dump()), next,
                               [error = std::move(error)](Result<Bytes>, const Completion<ImportedAsset>& last) { last.complete(error); });
                      });
             });
        return result;
    }

    Op<std::string> replaceFile(std::string id, AssetImport request) override {
        if (!supports(AssetWrite::Replace)) return Assets::replaceFile(std::move(id), std::move(request));
        auto checked = prepared(std::move(request));
        if (!checked) return failed<std::string>(checked.error());
        AssetImport file = std::move(checked).value().file;
        const Json stage = {{"replaceAssetId", id}, {"name", file.name}, {"contentType", file.contentType}};
        Completion<std::string> out;
        auto result = out.operation();
        link(m_call("assets.stage", stage.dump()), out,
             [call = m_call, id = std::move(id), source = std::move(file.file)]
             (Result<Bytes> staged, const Completion<std::string>& to) {
                 if (!staged) { to.complete(stageError(staged.error())); return; }
                 const auto answer = objectOf(textOf(staged.value()));
                 const std::string handle = answer ? answer->value("handle", std::string()) : std::string();
                 if (handle.empty()) { to.complete(Error{Errc::Corrupt, "The daemon answered no staging handle.", {}}); return; }
                 const Json params = {{"id", id}, {"handle", handle}, {"source", source}};
                 link(call("assets.replaceBytes", params.dump()), to,
                      [call, handle](Result<Bytes> replaced, const Completion<std::string>& next) {
                          if (replaced) { next.complete(textOf(replaced.value())); return; }
                          link(call("assets.discard", Json{{"handle", handle}}.dump()), next,
                               [error = replaced.error()](Result<Bytes>, const Completion<std::string>& done) { done.complete(error); });
                      });
             });
        return result;
    }

    Op<std::string> updateMetadata(std::string id, std::string expected, std::string metadata) override {
        const auto next = objectOf(metadata);
        const Json before = Json::parse(expected, nullptr, false);
        if (!next || before.is_discarded()) return failed<std::string>(Error{Errc::Invalid, "The metadata must be JSON objects.", "metadata"});
        Completion<std::string> out;
        auto result = out.operation();
        link(m_call("assets.updateMetadata", Json{{"id", std::move(id)}, {"expectedMetadata", before}, {"metadata", *next}}.dump()), out,
             [](Result<Bytes> updated, const Completion<std::string>& to) {
                 if (!updated) to.complete(updated.error());
                 else to.complete(textOf(updated.value()));
             });
        return result;
    }

    // A daemon that started before assets.manage.v1 keeps running for the app
    // that started it, so each write checks the capability. Error::subject
    // names the method or the field such a daemon refuses.
    Op<std::string> rename(std::string id, std::string name) override {
        if (!supports(AssetWrite::Rename)) {
            return failed<std::string>(unsupported("A local project cannot rename library items yet.", "assets.updateMetadata:name"));
        }
        return answer(m_call("assets.updateMetadata", Json{{"id", std::move(id)}, {"name", std::move(name)}}.dump()));
    }
    Op<std::string> move(std::string id, std::string parentId) override {
        if (!supports(AssetWrite::Move)) {
            return failed<std::string>(
                unsupported("A local project cannot move library items between folders yet.", "assets.updateMetadata:parentId"));
        }
        return answer(m_call("assets.updateMetadata", Json{{"id", std::move(id)}, {"parentId", std::move(parentId)}}.dump()));
    }
    Op<std::string> setFavorite(std::string id, bool favorite) override {
        if (!supports(AssetWrite::Favorite)) {
            return failed<std::string>(unsupported("A local project cannot mark favorites yet.", "assets.updateMetadata:favorite"));
        }
        return answer(m_call("assets.updateMetadata", Json{{"id", std::move(id)}, {"favorite", favorite}}.dump()));
    }
    // In a project the answer is the directory, as the server's directory
    // entry. Outside one it is the row of the folder.
    Op<std::string> createFolder(std::string name, std::string projectId, std::string parentId) override {
        if (!supports(AssetWrite::CreateFolder)) {
            return failed<std::string>(unsupported("A local project cannot create library folders yet.", "assets.createFolder"));
        }
        const Json params = {{"name", std::move(name)}, {"projectId", std::move(projectId)}, {"parentId", std::move(parentId)}};
        return answer(m_call("assets.createFolder", params.dump()));
    }
    Op<void> remove(std::string id) override {
        if (!supports(AssetWrite::Delete)) {
            return failed<void>(unsupported("A local project cannot delete library items yet.", "assets.delete"));
        }
        Completion<void> out;
        auto result = out.operation();
        link(m_call("assets.delete", Json{{"id", std::move(id)}}.dump()), out, [](Result<Bytes> deleted, const Completion<void>& to) {
            if (!deleted) to.complete(deleted.error());
            else to.complete(Result<void>());
        });
        return result;
    }
    Op<std::string> relink(std::string id, std::string path) override {
        if (!supports(AssetWrite::Relink)) {
            return failed<std::string>(unsupported("A local project cannot relink an offline file yet.", "assets.relinkExternal"));
        }
        return answer(m_call("assets.relinkExternal", Json{{"id", std::move(id)}, {"path", std::move(path)}}.dump()));
    }

private:
    // Whether the daemon serves assets.manage.v1: assets.createFolder,
    // assets.delete, assets.relinkExternal, and the name, parentId and
    // favorite of assets.updateMetadata.
    bool manages() const { return m_serves("assets.createFolder") && m_serves("assets.delete") && m_serves("assets.relinkExternal"); }

    // The daemon's answer as JSON text: the row, or the result object.
    static Op<std::string> answer(Op<Bytes> call) {
        Completion<std::string> out;
        auto result = out.operation();
        link(std::move(call), out, [](Result<Bytes> answered, const Completion<std::string>& to) {
            if (!answered) to.complete(answered.error());
            else to.complete(textOf(answered.value()));
        });
        return result;
    }

    const assets::DaemonCall m_call;
    const assets::Serves m_serves;
};

}  // namespace

Op<rows::RowPage> Assets::list(rows::ListOptions options, Priority priority) {
    if (!options.limit) options.limit = 50;
    if (const auto rows = m_rows.lock()) return rows->listPage(rows::Kind::Asset, std::move(options), priority);
    return failed<rows::RowPage>(unsupported("Asset reads are unavailable.", "assets.list"));
}

Op<rows::RowPage> Assets::search(std::string text, rows::ListOptions options, Priority priority) {
    if (text.empty()) return list(std::move(options), priority);
    if (!options.limit) options.limit = 50;
    auto query = objectOf(rows::serializeListOptions(rows::Kind::Asset, options));
    if (!query) return failed<rows::RowPage>(Error{Errc::Invalid, "The asset list query must be a JSON object.", "query"});
    (*query)["search"] = std::move(text);
    options.rawQueryJson = query->dump();
    return list(std::move(options), priority);
}

Subscription Assets::watch(std::shared_ptr<Receiver> on, std::function<void(const rows::RowEvent&)> fn) {
    if (const auto rows = m_rows.lock()) return rows->watch(rows::Kind::Asset, std::move(on), std::move(fn));
    return {};
}

Op<std::string> Assets::removeEntityMarker(std::string id, std::string expectedMetadata) {
    auto metadata = objectOf(expectedMetadata);
    if (!metadata || !metadata->contains("nodetool_entity")) {
        return failed<std::string>(Error{Errc::Invalid, "The asset has no entity marker.", "metadata"});
    }
    metadata->erase("nodetool_entity");
    return updateMetadata(std::move(id), std::move(expectedMetadata), metadata->dump());
}

Op<std::string> Assets::replaceFile(std::string, AssetImport) {
    return failed<std::string>(unsupported("Replacing asset bytes is unavailable.", "assets.replaceBytes"));
}

namespace assets {

std::shared_ptr<Assets> server(Call call, Post post, std::weak_ptr<rows::Rows> rows, Post replace) {
    return std::make_shared<ServerAssets>(std::move(call), std::move(post), std::move(rows), std::move(replace));
}

std::shared_ptr<Assets> local(DaemonCall call, Serves serves, std::weak_ptr<rows::Rows> rows) {
    return std::make_shared<LocalAssets>(std::move(call), std::move(serves), std::move(rows));
}

std::string contentTypeOf(const std::string& file) {
    const QString path = QString::fromStdString(file);
    const QString suffix = QFileInfo(path).suffix().toLower();
    if (suffix == u"glb") return "model/gltf-binary";
    if (suffix == u"gltf") return "model/gltf+json";
    return QMimeDatabase().mimeTypeForFile(path).name().toStdString();
}

}  // namespace assets

}  // namespace nodetool::app
