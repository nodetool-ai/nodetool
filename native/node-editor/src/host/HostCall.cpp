#include "HostCall.h"

#include "EditorHost.h"
#include "RowJson.h"

namespace nodetool::node_editor {

TrpcCall trpcCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QString &procedure, const QJsonValue &input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return mutation ? live->rpc().mutate(procedure, input) : live->rpc().query(procedure, input);
    };
}

RestCall restCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QByteArray &method, const QString &path, const QByteArray &body) -> nodetool::Op<QByteArray> {
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return live->rpc().rest(method, path, body);
    };
}

} // namespace nodetool::node_editor
