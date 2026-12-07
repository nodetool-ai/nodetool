#pragma once

#include <nodetool/app_host/assets.h>

#include <QJsonObject>
#include <QString>
#include <QUrl>

#include <memory>
#include <stop_token>

namespace nt::assets {

struct ImportResult {
    QJsonObject asset;
    QString error;
    QString proxyError;
    bool proxyAvailable = false;
    bool ok() const { return error.isEmpty() && !asset.isEmpty(); }
};

// Blocking import through `assets` (local daemon or remote server). Worker thread only.
ImportResult importFile(nodetool::app::Assets& assets, nodetool::app::AssetImport request, std::stop_token stop = {});

// `fields` may carry name, content_type, workflow_id, parent_id, project_id and a metadata object.
// Worker thread only.
ImportResult importFile(nodetool::app::Assets& assets, const QString& file, const QJsonObject& fields = {},
                        std::stop_token stop = {});

// Builds a Remote Assets group for a standalone server target (CLI or tests without a TimelineHost).
// Prefer host->assets() wherever a TimelineHost exists.
std::shared_ptr<nodetool::app::Assets> serverAssets(const QUrl& server, const QString& token = {},
                                                    const QString& expectedInstance = {});

}  // namespace nt::assets
