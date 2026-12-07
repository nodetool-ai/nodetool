// The two asset write groups of assets.h over injected calls: the server's
// procedures (Call, Post) and the daemon's methods (DaemonCall). The session
// transport of the Remote group is in assets_session.cpp.

#include <nodetool/app_host/assets.h>
#include <nodetool/documents/documents.h>

#include <nlohmann/json.hpp>

#include <QFileInfo>
#include <QMimeDatabase>
#include <QString>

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

// The checks both groups make before a request: a readable file, its name
// and its type. Reads the file's type on the calling thread.
Result<AssetImport> prepared(AssetImport file) {
    const QFileInfo info(QString::fromStdString(file.file));
    if (!info.isFile() || !info.isReadable()) {
        return Error{Errc::NotFound, "Cannot read " + file.file, file.file};
    }
    if (!file.metadata.empty() && !objectOf(file.metadata)) {
        return Error{Errc::Invalid, "The metadata of an import must be a JSON object.", "metadata"};
    }
    if (file.name.empty()) file.name = fileName(file.file);
    if (file.contentType.empty()) file.contentType = assets::contentTypeOf(file.file);
    return file;
}

Error unsupported(std::string message, std::string method) {
    return Error{Errc::Unsupported, std::move(message), std::move(method)};
}

// ---- Remote --------------------------------------------------------------

// Thread-safe: m_call and m_post are immutable and thread-safe. The
// continuations run on the thread that completes each step.
class ServerAssets final : public Assets {
public:
    ServerAssets(assets::Call call, assets::Post post) : m_call(std::move(call)), m_post(std::move(post)) {}

    bool supports(AssetWrite) const override { return true; }

    Op<ImportedAsset> importFile(AssetImport request) override {
        auto checked = prepared(std::move(request));
        if (!checked) return failed<ImportedAsset>(checked.error());
        const AssetImport file = std::move(checked).value();
        Json fields = {{"name", file.name}, {"content_type", file.contentType}};
        if (!file.workflowId.empty()) fields["workflow_id"] = file.workflowId;
        if (!file.parentId.empty()) fields["parent_id"] = file.parentId;
        if (!file.projectId.empty()) fields["project_id"] = file.projectId;
        if (!file.metadata.empty()) fields["metadata"] = *objectOf(file.metadata);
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
    LocalAssets(assets::DaemonCall call, assets::Serves serves) : m_call(std::move(call)), m_serves(std::move(serves)) {}

    bool supports(AssetWrite write) const override {
        switch (write) {
        case AssetWrite::Import: return m_serves("assets.stage") && m_serves("assets.import");
        case AssetWrite::Metadata: return m_serves("assets.updateMetadata");
        default: return false;
        }
    }

    // assets.stage names the file in the project's Imported folder and gives a
    // handle, assets.import copies the source there and writes the row, and a
    // failed import discards the handle before the error is answered.
    Op<ImportedAsset> importFile(AssetImport request) override {
        auto checked = prepared(std::move(request));
        if (!checked) return failed<ImportedAsset>(checked.error());
        AssetImport file = std::move(checked).value();
        const Json stage = {{"projectId", file.projectId}, {"name", file.name}, {"contentType", file.contentType}};
        Completion<ImportedAsset> out;
        auto result = out.operation();
        link(m_call("assets.stage", stage.dump()), out,
             [call = m_call, file = std::move(file)](Result<Bytes> staged, const Completion<ImportedAsset>& to) {
                 if (!staged) { to.complete(stageError(staged.error())); return; }
                 const auto answer = objectOf(textOf(staged.value()));
                 const std::string handle = answer ? answer->value("handle", std::string()) : std::string();
                 if (handle.empty()) { to.complete(Error{Errc::Corrupt, "The daemon answered no staging handle.", {}}); return; }
                 Json params = {{"handle", handle}, {"source", file.file}};
                 if (!file.parentId.empty()) params["parentId"] = file.parentId;
                 if (!file.workflowId.empty()) params["workflowId"] = file.workflowId;
                 if (!file.metadata.empty()) params["metadata"] = *objectOf(file.metadata);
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

    // The daemon has no method for these yet (gap C1 of daemon-native-store.md).
    // Error::subject names the method or the field the daemon refuses.
    Op<std::string> rename(std::string, std::string) override {
        return failed<std::string>(unsupported("A local project cannot rename library items yet.", "assets.updateMetadata:name"));
    }
    Op<std::string> move(std::string, std::string) override {
        return failed<std::string>(
            unsupported("A local project cannot move library items between folders yet.", "assets.updateMetadata:parentId"));
    }
    Op<std::string> setFavorite(std::string, bool) override {
        return failed<std::string>(unsupported("A local project cannot mark favorites yet.", "assets.updateMetadata:favorite"));
    }
    Op<std::string> createFolder(std::string, std::string, std::string) override {
        return failed<std::string>(unsupported("A local project cannot create library folders yet.", "assets.createFolder"));
    }
    Op<void> remove(std::string) override {
        return failed<void>(unsupported("A local project cannot delete library items yet.", "assets.delete"));
    }
    Op<std::string> relink(std::string, std::string) override {
        return failed<std::string>(unsupported("A local project cannot relink an offline file yet.", "assets.relinkExternal"));
    }

private:
    const assets::DaemonCall m_call;
    const assets::Serves m_serves;
};

}  // namespace

namespace assets {

std::shared_ptr<Assets> server(Call call, Post post) {
    return std::make_shared<ServerAssets>(std::move(call), std::move(post));
}

std::shared_ptr<Assets> local(DaemonCall call, Serves serves) {
    return std::make_shared<LocalAssets>(std::move(call), std::move(serves));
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
