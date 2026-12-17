#include "ProjectFolder.h"
#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
void setProjectFolderHost(ProjectFolder &folder, const std::shared_ptr<EditorHost> &host) {
  if (!host) { folder.setRows(nullptr, {}, {}); return; }
  std::weak_ptr<EditorHost> weak = host;
  folder.setRows(host->rows(), [weak](const QByteArray &method, const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
    auto live = weak.lock();
    if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
    if (live->isLocal() && hasDaemon(live)) {
      if (method == "GET" && procedure == QLatin1String("workspaces.get")) {
        return daemonCallJson(live, QStringLiteral("rows.get"),
                              QJsonObject{{"kind", QStringLiteral("workspace")}, {"id", input.value(QLatin1String("id"))}});
      }
    }
    return method == "GET" ? live->rpc().query(procedure, input) : live->rpc().mutate(procedure, input);
  }, host->userId());
}
}
