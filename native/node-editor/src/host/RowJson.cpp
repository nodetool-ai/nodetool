#include "RowJson.h"

#include <nodetool/protocol/generated/assets_codecs.h>
#include <nodetool/protocol/generated/jobs_codecs.h>
#include <nodetool/protocol/generated/projects_codecs.h>
#include <nodetool/protocol/generated/workflows_codecs.h>
#include <nodetool/rows/typed.h>

#include <QJsonDocument> // json-boundary: protocol JSON to Qt JSON

#include <nlohmann/json.hpp>

#include <string>
#include <vector>

namespace nodetool::node_editor::rowjson {
namespace {

QJsonObject toQt(const nlohmann::json &value) {
    const auto text = value.dump();
    return QJsonDocument::fromJson(QByteArray(text.data(), static_cast<qsizetype>(text.size()))).object();
}

template<class Page, class Items, class Encode>
nodetool::Result<QJsonArray> encodePage(nodetool::Result<Page> decoded, Items items, Encode encode) {
    if (!decoded) {
        return decoded.error();
    }
    QJsonArray out;
    for (const auto &row : decoded.value().*items) {
        out.append(toQt(encode(row)));
    }
    return out;
}

} // namespace

nodetool::Result<QJsonArray> assets(const nodetool::rows::RowPage &page) {
    return encodePage(nodetool::rows::decodeAssetPage(page), &nodetool::rows::AssetPage::assets,
                      nodetool::protocol::assets::toJson_AssetResponse);
}

nodetool::Result<QJsonObject> asset(const nodetool::Bytes &row) {
    auto decoded = nodetool::rows::decodeAsset(row);
    if (!decoded) {
        return decoded.error();
    }
    return toQt(nodetool::protocol::assets::toJson_AssetResponse(decoded.value()));
}

nodetool::Result<QJsonArray> workflows(const nodetool::rows::RowPage &page) {
    return encodePage(nodetool::rows::decodeWorkflowPage(page), &nodetool::rows::WorkflowPage::workflows,
                      nodetool::protocol::workflows::toJson_WorkflowResponse);
}

nodetool::Result<QJsonArray> jobs(const nodetool::rows::RowPage &page) {
    return encodePage(nodetool::rows::decodeJobPage(page), &nodetool::rows::JobPage::jobs,
                      nodetool::protocol::jobs::toJson_JobResponse);
}

nodetool::Result<QJsonArray> projects(const nodetool::rows::RowPage &page) {
    return encodePage(nodetool::rows::decodeProjectPage(page), &nodetool::rows::ProjectPage::projects,
                      nodetool::protocol::projects::toJson_ProjectResponse);
}

nodetool::Result<QJsonArray> items(const nodetool::Bytes &body, const char *key) {
    const auto view = body.view();
    QJsonParseError error{};
    const auto document = QJsonDocument::fromJson(
        QByteArray(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size())), &error);
    if (error.error != QJsonParseError::NoError) {
        return nodetool::Error{nodetool::Errc::Corrupt, "list reply is not JSON", {}};
    }
    if (document.isArray()) {
        return document.array();
    }
    const auto object = document.object();
    if (object.value(QLatin1String(key)).isArray()) {
        return object.value(QLatin1String(key)).toArray();
    }
    if (object.value(QStringLiteral("items")).isArray()) {
        return object.value(QStringLiteral("items")).toArray();
    }
    return nodetool::Error{nodetool::Errc::Corrupt, "list reply has no item array", {}};
}

nodetool::Bytes bytesOf(const QByteArray &json) {
    const auto *begin = reinterpret_cast<const std::byte *>(json.constData());
    return nodetool::Bytes(std::vector<std::byte>(begin, begin + json.size()));
}

} // namespace nodetool::node_editor::rowjson
