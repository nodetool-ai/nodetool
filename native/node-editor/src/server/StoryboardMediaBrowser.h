#pragma once

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <QObject>
#include <QSet>
#include <QString>
#include <QUrl>
#include <QVariant>

#include <memory>
#include <vector>

namespace nodetool::node_editor {

class EditorHost;

// Resolves shot thumbnails, full-resolution stills, and entity names/kinds for
// StoryboardBoard, ShotCard, ShotEditor, ShotTakesGallery, and ShotMediaViewer
// over EditorHost (Rows + localasset image provider or server URLs).
//
// Thread affinity: UI thread only. Rows::getMany runs on worker lanes and
// posts results back via nodetool::qt::Receiver.
// Ownership: parented to its EditorWindow tab. Drops pending tasks on host
// change and destruction.
class StoryboardMediaBrowser final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariant thumbnails READ thumbnails NOTIFY thumbnailsChanged)
    Q_PROPERTY(QVariant originals READ originals NOTIFY originalsChanged)
    Q_PROPERTY(QVariant details READ details NOTIFY detailsChanged)
public:
    explicit StoryboardMediaBrowser(QObject *parent = nullptr);
    ~StoryboardMediaBrowser() override;
    StoryboardMediaBrowser(const StoryboardMediaBrowser &) = delete;
    StoryboardMediaBrowser &operator=(const StoryboardMediaBrowser &) = delete;

    void setHost(const std::shared_ptr<EditorHost> &host);
    // Test seam: inject a Rows facade directly without a full EditorHost.
    void setRowsForTest(std::shared_ptr<nodetool::rows::Rows> rows, QUrl baseUrl, bool local);

    QVariant thumbnails() const { return m_thumbnails; }
    QVariant originals() const { return m_originals; }
    QVariant details() const { return m_details; }

    Q_INVOKABLE void requestThumbnail(const QString &assetId);
    // Clears cached entries so edited entity names or updated thumbnails reload.
    Q_INVOKABLE void invalidate(const QString &assetId = {});

signals:
    void thumbnailsChanged();
    void originalsChanged();
    void detailsChanged();

private:
    void flushBatch();
    void clearCache();

    std::shared_ptr<nodetool::rows::Rows> m_rows;
    QUrl m_baseUrl;
    bool m_isLocal = false;
    QVariantMap m_thumbnails;
    QVariantMap m_originals;
    QVariantMap m_details;
    QSet<QString> m_requested;
    QSet<QString> m_pendingBatch;
    bool m_batchScheduled = false;
    quint64 m_epoch = 0;
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;
};

} // namespace nodetool::node_editor
