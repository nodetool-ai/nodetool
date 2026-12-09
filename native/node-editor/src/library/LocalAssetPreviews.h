#pragma once

#include "LibraryBrowser.h"
#include <nodetool/media/media.h>

#include <QQuickAsyncImageProvider>
#include <QString>
#include <QThreadPool>

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>

class QQmlEngine;

namespace nodetool::node_editor {

class EditorHost;

// Serves Library thumbnails (`image://localasset/<id>?kind=<image|video|audio>&v=<rev>`)
// when the editor runs against a local daemon with no HTTP thumbnail server.
// Decodes off the UI thread on a bounded pool and caches scaled posters on disk.
class LocalAssetPreviewProvider final : public QQuickAsyncImageProvider {
public:
    using MediaSource = std::function<std::shared_ptr<nodetool::MediaStore>()>;
    using LocalPathSource = std::function<QString(const std::string &assetId, std::stop_token stop)>;

    LocalAssetPreviewProvider(MediaSource media, LocalPathSource localPath, QString cacheDirectory);
    ~LocalAssetPreviewProvider() override;
    LocalAssetPreviewProvider(const LocalAssetPreviewProvider &) = delete;
    LocalAssetPreviewProvider &operator=(const LocalAssetPreviewProvider &) = delete;

    void setSources(MediaSource media, LocalPathSource localPath);
    QQuickImageResponse *requestImageResponse(const QString &id, const QSize &requestedSize) override;

private:
    std::mutex m_sourcesMutex;
    MediaSource m_media;
    LocalPathSource m_localPath;
    QString m_cacheDirectory;
    QThreadPool m_pool;
    std::stop_source m_shutdown;
};

void installLocalAssetPreviews(QQmlEngine &engine, std::weak_ptr<EditorHost> host, QString cacheDirectory = {});

} // namespace nodetool::node_editor
