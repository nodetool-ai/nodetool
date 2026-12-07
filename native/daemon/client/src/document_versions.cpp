#include "nodetool/daemon/document_versions.h"

#include "facade_util.h"

#include <utility>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;

Json target(documents::DocumentKind kind, std::string id) {
    return {{"kind", documents::documentKindName(kind)}, {"id", std::move(id)}};
}

Json target(documents::DocumentKind kind, std::string id, int version) {
    Json params = target(kind, std::move(id));
    params["version"] = version;
    return params;
}

} // namespace

Op<Bytes> documentVersion(Client& client, documents::DocumentKind kind, std::string id, int version) {
    return detail::mapReply<Bytes>(client.call("documents.version", target(kind, std::move(id), version)),
                                   [](Reply reply) -> Result<Bytes> { return std::move(reply.payload); });
}

Op<Reply> createDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, std::optional<std::string> name) {
    Json params = target(kind, std::move(id));
    if (name) params["name"] = std::move(*name);
    return client.call("documents.createVersion", std::move(params));
}

Op<Reply> renameDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, int version, std::optional<std::string> name) {
    Json params = target(kind, std::move(id), version);
    params["name"] = name ? Json(std::move(*name)) : Json(nullptr);
    return client.call("documents.renameVersion", std::move(params));
}

Op<Reply> deleteDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, int version) {
    return client.call("documents.deleteVersion", target(kind, std::move(id), version));
}

Op<Reply> restoreDocumentVersion(Client& client, documents::DocumentKind kind, std::string id, int version, std::string editingInstance) {
    Json params = target(kind, std::move(id), version);
    if (!editingInstance.empty()) params["editingInstance"] = std::move(editingInstance);
    return client.call("documents.restoreVersion", std::move(params));
}

} // namespace nodetool::daemon
