#include "assets/AssetImport.h"

#include <nodetool/session/session.h>

#include <QJsonDocument>

namespace nt::assets {

ImportResult importFile(nodetool::app::Assets& assets, nodetool::app::AssetImport request, std::stop_token stop) {
    const auto imported = assets.importFile(std::move(request)).wait(stop);
    if (!imported) {
        return {{}, QString::fromStdString(imported.error().message), {}, false};
    }
    const auto parsed = QJsonDocument::fromJson(QByteArray::fromStdString(imported.value().asset));
    if (!parsed.isObject()) {
        return {{}, QStringLiteral("Upload response is not a JSON object"), {}, false};
    }
    ImportResult result;
    result.asset = parsed.object();
    if (result.asset.value(u"id").toString().isEmpty()) {
        result.error = QStringLiteral("Upload response has no asset id");
        return result;
    }
    if (!imported.value().warning.empty()) {
        result.proxyError = QString::fromStdString(imported.value().warning);
    } else if (result.asset.value(u"content_type").toString().startsWith(u"video/")) {
        result.proxyAvailable = true;
    }
    return result;
}

ImportResult importFile(nodetool::app::Assets& assets, const QString& file, const QJsonObject& fields,
                        std::stop_token stop) {
    nodetool::app::AssetImport request;
    request.file = file.toStdString();
    request.name = fields.value(u"name").toString().toStdString();
    request.contentType = fields.value(u"content_type").toString().toStdString();
    request.projectId = fields.value(u"project_id").toString().toStdString();
    request.parentId = fields.value(u"parent_id").toString().toStdString();
    request.workflowId = fields.value(u"workflow_id").toString().toStdString();
    if (fields.value(u"metadata").isObject()) {
        request.metadata =
            QJsonDocument(fields.value(u"metadata").toObject()).toJson(QJsonDocument::Compact).toStdString();
    }
    return importFile(assets, std::move(request), std::move(stop));
}

std::shared_ptr<nodetool::app::Assets> serverAssets(const QUrl& server, const QString& token,
                                                    const QString& expectedInstance) {
    if (!server.isValid() || server.isEmpty()) { return nullptr; }
    nodetool::session::SessionOptions options;
    options.baseUrl = server.toEncoded().toStdString();
    options.token = token.toStdString();
    options.expectedInstance = expectedInstance.toStdString();
    options.connections = 2;
    auto opened = nodetool::session::ServerSession::create(std::move(options));
    if (!opened) { return nullptr; }
    return nodetool::app::assets::server(std::move(opened).value());
}

}  // namespace nt::assets
