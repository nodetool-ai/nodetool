#pragma once
#include "model/TimelineModel.h"
#include <QJsonObject>
#include <QPointer>
#include <QTimer>
#include <future>

namespace nt::app {
// UI-thread controller. Workers own immutable snapshots and file handles.
// A project folder's timeline file (`Timelines/<name>.timeline.json`) keeps
// its envelope: the sequence settings and `document`, with no name.
class LocalDocumentSaver : public QObject {
    Q_OBJECT
public:
    LocalDocumentSaver(TimelineModel& model, QString path, int debounceMs = 5000, QObject* parent = nullptr,
                       int maxDeferMs = 30000);
    ~LocalDocumentSaver() override;
    bool flush();
    QString lastError() const { return m_lastError; }
signals:
    void saveFailed(const QString& error);
    void serialized(bool onGuiThread);
private:
    QPointer<TimelineModel> m_model;
    QString m_path;
    QString m_lastError;
    struct SaveResult {
        QString error;
        bool onGuiThread = false;
        std::unique_ptr<SnapshotJsonCache> cache;
    };
    void startSave();
    bool finishSave();
    // The committed typed root (D8). Shared with the worker, the model and the
    // undo history, because the worker reads it after the model moves on.
    nt::schema::Root m_committedSnapshot;
    std::future<SaveResult> m_pending;
    std::unique_ptr<SnapshotJsonCache> m_jsonCache = std::make_unique<SnapshotJsonCache>();
    QTimer m_completion;
    // The envelope of a project folder timeline file, without its `document`;
    // empty for a plain document.
    QJsonObject m_timelineFile;
    QTimer m_timer;
    QTimer m_deadline;
    bool m_dirty = false;
    bool m_active = true;
};
int exitCodeAfterLocalSave(LocalDocumentSaver* saver, int rc);
}
