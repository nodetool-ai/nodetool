#pragma once

#include "server/SessionRpc.h"

#include <QJsonObject>
#include <QString>

namespace nt::assets {

struct ImportResult {
    QJsonObject asset;
    QString error;
    QString proxyError;
    bool proxyAvailable = false;
    bool ok() const { return error.isEmpty() && !asset.isEmpty(); }
};

// `fields` may carry workflow_id, parent_id, project_id and a metadata object.
ImportResult importFile(nt::server::SessionRpcClient& client, const QString& file, const QJsonObject& fields = {});

}  // namespace nt::assets
