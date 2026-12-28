#include "StoryboardMediaBrowser.h"

#include "../host/EditorHost.h"
#include "../library/LibraryBrowser.h"

#include <nodetool/protocol/generated/assets_codecs.h>

#include <nlohmann/json.hpp>

#include <QJsonDocument> // json-boundary: asset row decode
#include <QJsonObject>   // json-boundary: asset row decode
#include <QPointer>
#include <QTimer>

#include <algorithm>
#include <string>
#include <utility>

namespace nodetool::node_editor {
namespace {

QString resolveUrl(const QUrl &baseUrl, const std::optional<std::string> &raw) {
    if (!raw || raw->empty()) { return {}; }
    const QString path = QString::fromStdString(*raw);
    const QUrl parsed(path);
    if (parsed.isValid() &&
        (parsed.scheme() == QLatin1String("file") || parsed.scheme() == QLatin1String("http") ||
         parsed.scheme() == QLatin1String("https") || parsed.scheme() == QLatin1String("image"))) {
        return parsed.toString();
    }
    return baseUrl.isEmpty() ? QString{} : baseUrl.resolved(parsed).toString();
}

QString localPreviewUrl(const QString &assetId, const std::string &contentType) {
    const QString kind = std::string_view(contentType).starts_with("video/") ? QStringLiteral("video")
                       : std::string_view(contentType).starts_with("audio/") ? QStringLiteral("audio")
                                                                             : QStringLiteral("image");
    return QStringLiteral("image://%1/%2?kind=%3").arg(QString::fromLatin1(kLocalPreviewProvider), assetId, kind);
}

std::vector<nodetool::protocol::assets::AssetResponse> decodeAssets(const nodetool::Bytes &bytes) {
    const auto view = bytes.view();
    if (view.empty()) { return {}; }
    const std::string_view text(reinterpret_cast<const char *>(view.data()), view.size()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    const nlohmann::json parsed = nlohmann::json::parse(text, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) { return {}; }
    std::vector<nodetool::protocol::assets::AssetResponse> out;
    out.reserve(parsed.size());
    for (const auto &entry : parsed) {
        if (entry.is_object()) {
            out.push_back(nodetool::protocol::assets::fromJson_AssetResponse(entry));
        }
    }
    return out;
}

} // namespace

StoryboardMediaBrowser::StoryboardMediaBrowser(QObject *parent)
    : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}

StoryboardMediaBrowser::~StoryboardMediaBrowser() {
    m_tasks.clear();
}

void StoryboardMediaBrowser::setHost(const std::shared_ptr<EditorHost> &host) {
    if (!host) {
        setRowsForTest(nullptr, {}, false);
        return;
    }
    setRowsForTest(host->rows(), host->baseUrl(), host->isLocal());
}

void StoryboardMediaBrowser::setRowsForTest(std::shared_ptr<nodetool::rows::Rows> rows, QUrl baseUrl, bool local) {
    m_rows = std::move(rows);
    m_baseUrl = std::move(baseUrl);
    m_isLocal = local;
    clearCache();
}

void StoryboardMediaBrowser::clearCache() {
    ++m_epoch;
    m_tasks.clear();
    m_requested.clear();
    m_pendingBatch.clear();
    m_batchScheduled = false;
    if (!m_thumbnails.isEmpty()) { m_thumbnails.clear(); emit thumbnailsChanged(); }
    if (!m_originals.isEmpty()) { m_originals.clear(); emit originalsChanged(); }
    if (!m_details.isEmpty()) { m_details.clear(); emit detailsChanged(); }
}

void StoryboardMediaBrowser::invalidate(const QString &assetId) {
    if (assetId.isEmpty()) {
        clearCache();
        return;
    }
    m_requested.remove(assetId);
    m_pendingBatch.remove(assetId);
    if (m_thumbnails.remove(assetId) > 0) { emit thumbnailsChanged(); }
    if (m_originals.remove(assetId) > 0) { emit originalsChanged(); }
    if (m_details.remove(assetId) > 0) { emit detailsChanged(); }
}

void StoryboardMediaBrowser::requestThumbnail(const QString &assetId) {
    const QString id = assetId.trimmed();
    if (id.isEmpty() || !m_rows || m_requested.contains(id)) { return; }
    m_requested.insert(id);
    m_pendingBatch.insert(id);
    if (!m_batchScheduled) {
        m_batchScheduled = true;
        const QPointer<StoryboardMediaBrowser> guard(this);
        QTimer::singleShot(0, this, [guard] {
            if (guard) { guard->flushBatch(); }
        });
    }
}

void StoryboardMediaBrowser::flushBatch() {
    m_batchScheduled = false;
    if (!m_rows || m_pendingBatch.isEmpty()) {
        m_pendingBatch.clear();
        return;
    }
    std::vector<std::string> batch;
    batch.reserve(static_cast<std::size_t>(m_pendingBatch.size()));
    for (const auto &id : m_pendingBatch) { batch.push_back(id.toStdString()); }
    m_pendingBatch.clear();

    const quint64 epoch = m_epoch;
    const QUrl baseUrl = m_baseUrl;
    const bool isLocal = m_isLocal;
    const QPointer<StoryboardMediaBrowser> guard(this);
    std::erase_if(m_tasks, [](const nodetool::Task &task) { return !task.pending(); });
    m_tasks.push_back(
        m_rows->getMany(nodetool::rows::Kind::Asset, batch, nodetool::Priority::Default)
            .then(m_receiver, [guard, epoch, baseUrl, isLocal](nodetool::Result<nodetool::Bytes> reply) {
                if (!guard || guard->m_epoch != epoch || !reply) { return; }
                bool thumbUpdated = false;
                bool origUpdated = false;
                bool detailUpdated = false;
                QStringList extraReferenceIds;
                for (const auto &asset : decodeAssets(reply.value())) {
                    const QString id = QString::fromStdString(asset.id);
                    if (id.isEmpty()) { continue; }
                    QString thumb = resolveUrl(baseUrl, asset.thumb_url);
                    QString orig = resolveUrl(baseUrl, asset.get_url);
                    if (thumb.isEmpty()) { thumb = orig; }
                    if (thumb.isEmpty() && isLocal) {
                        thumb = localPreviewUrl(id, asset.content_type);
                        if (orig.isEmpty()) { orig = thumb; }
                    }
                    if (!thumb.isEmpty() && guard->m_thumbnails.value(id).toString() != thumb) {
                        guard->m_thumbnails.insert(id, thumb);
                        thumbUpdated = true;
                    }
                    if (!orig.isEmpty() && guard->m_originals.value(id).toString() != orig) {
                        guard->m_originals.insert(id, orig);
                        origUpdated = true;
                    }
                    // Extract entity metadata when present so StoryboardBoard and ShotEditor
                    // show entity names, kinds, and reference thumbnails.
                    QVariantMap detail;
                    const QString assetName = QString::fromStdString(asset.name);
                    if (!assetName.isEmpty()) { detail.insert(QStringLiteral("name"), assetName); }
                    const std::string dumped = nodetool::protocol::assets::toJson_AssetResponse(asset).dump();
                    const auto obj = QJsonDocument::fromJson(QByteArray::fromStdString(dumped)).object(); // json-boundary: asset row decode
                    const auto marker = obj.value(QLatin1String("metadata")).toObject()
                                           .value(QLatin1String("nodetool_entity")).toObject();
                    if (!marker.isEmpty()) {
                        const QString entityName = marker.value(QLatin1String("name")).toString();
                        const QString kind = marker.value(QLatin1String("kind")).toString();
                        const QString refId = marker.value(QLatin1String("reference_asset_id")).toString();
                        if (!entityName.isEmpty()) { detail.insert(QStringLiteral("name"), entityName); }
                        if (!kind.isEmpty()) { detail.insert(QStringLiteral("kind"), kind); }
                        if (!refId.isEmpty() && refId != id) {
                            detail.insert(QStringLiteral("referenceAssetId"), refId);
                            extraReferenceIds.append(refId);
                        }
                    }
                    if (!detail.isEmpty() && guard->m_details.value(id).toMap() != detail) {
                        guard->m_details.insert(id, detail);
                        detailUpdated = true;
                    }
                }
                if (thumbUpdated) { emit guard->thumbnailsChanged(); }
                if (origUpdated) { emit guard->originalsChanged(); }
                if (detailUpdated) { emit guard->detailsChanged(); }
                for (const auto &refId : extraReferenceIds) { guard->requestThumbnail(refId); }
            }));
}

} // namespace nodetool::node_editor
