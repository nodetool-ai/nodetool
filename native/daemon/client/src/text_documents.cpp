#include "nodetool/daemon/text_documents.h"

#include "facade_util.h"

#include <utility>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;

Op<Bytes> payloadOf(Op<Reply> op) {
    return detail::mapReply<Bytes>(std::move(op), [](Reply reply) -> Result<Bytes> { return std::move(reply.payload); });
}

} // namespace

Op<Reply> writeTextDocument(Client& client, TextWrite write) {
    Json params = {{"id", std::move(write.id)}};
    if (write.cause) {
        params["cause"] = {{"saveType", write.cause->saveType}};
        if (!write.cause->causeId.empty()) params["cause"]["causeId"] = write.cause->causeId;
    }
    if (!write.expectedUpdatedAt.empty()) params["expectedUpdatedAt"] = std::move(write.expectedUpdatedAt);
    return client.call("assets.writeText", std::move(params), detail::bytesOf(write.markdown));
}

Op<Bytes> textDocumentVersions(Client& client, std::string id) {
    return payloadOf(client.call("assets.textVersions", {{"id", std::move(id)}}));
}

Op<Bytes> textDocumentVersion(Client& client, std::string id, int version) {
    return payloadOf(client.call("assets.textVersion", {{"id", std::move(id)}, {"version", version}}));
}

Op<Reply> createTextDocumentVersion(Client& client, std::string id, std::string saveType, std::optional<std::string> name) {
    Json params = {{"id", std::move(id)}, {"saveType", std::move(saveType)}};
    if (name) params["name"] = std::move(*name);
    return client.call("assets.createTextVersion", std::move(params));
}

Op<Reply> renameTextDocumentVersion(Client& client, std::string id, int version, std::optional<std::string> name) {
    return client.call("assets.renameTextVersion",
                       {{"id", std::move(id)}, {"version", version}, {"name", name ? Json(std::move(*name)) : Json(nullptr)}});
}

Op<Reply> deleteTextDocumentVersion(Client& client, std::string id, int version) {
    return client.call("assets.deleteTextVersion", {{"id", std::move(id)}, {"version", version}});
}

Op<Reply> restoreTextDocumentVersion(Client& client, std::string id, int version) {
    return client.call("assets.restoreTextVersion", {{"id", std::move(id)}, {"version", version}});
}

} // namespace nodetool::daemon
