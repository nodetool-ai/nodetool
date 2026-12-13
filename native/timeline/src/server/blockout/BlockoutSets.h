#pragma once

// Blockout sets for the native timeline (web model3dSet.ts, useAddBlockoutSet.ts
// and useAddModelToSet.ts). A set is an ordinary glTF asset with a ground plane,
// filmed by an ordinary `model3d` clip with a free camera. The server makes the
// set and merges library models into it through timeline.blockout.createSet and
// timeline.blockout.addModel, which run the same create_model3d and
// edit_model3d operations an agent runs, so a Local host has neither.
//
// UI thread only. Results come back on the UI thread through a qt::Receiver
// owned by this object. One call runs at a time; a call while busy is refused.

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>

#include <QJsonObject>
#include <QList>
#include <QObject>
#include <QPointer>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>

#include <functional>
#include <memory>

#include "model/TimelineModel.h"
#include "server/blockout/BlockoutSetClip.h"

class ClipGestureController;

namespace nt::server {

class BlockoutSets : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    // True when the host can make sets: a NodeTool server and a stored timeline.
    Q_PROPERTY(bool available READ available NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit BlockoutSets(QObject* parent = nullptr);
    ~BlockoutSets() override;
    Q_DISABLE_COPY_MOVE(BlockoutSets)

    // The instance serving a timeline, for key actions that hold only the model.
    // The timeline names it in a dynamic property, cleared when this goes.
    static BlockoutSets* forTimeline(const TimelineModel* timeline);

    TimelineModel* timeline() const { return m_timeline.data(); }
    void setTimeline(TimelineModel* timeline);
    bool available() const;
    bool busy() const { return m_busy; }
    QString error() const { return m_error; }

    // Makes a new set and places its clip on the track at `startMs`, then selects
    // it through `gestures` when one is given. False when nothing started.
    Q_INVOKABLE bool addSet(const QString& trackId, double startMs, ClipGestureController* gestures = nullptr);
    // Merges a library model into the set the clip films, standing under
    // `cameraTarget` (empty: at the origin). Every clip filming the set reloads it.
    Q_INVOKABLE bool addModel(const QString& clipId, const QString& modelId, const QString& modelName,
                              const QList<double>& cameraTarget);
    // Renders the clip's span as a grey reference video in `pass` (clay, depth or
    // normal) on the server, which stores it on the clip as model3dStyle.reference.
    // A stored reference that still shows the clip and its set is kept. Flush the
    // editor's autosave first: the server renders the stored timeline.
    Q_INVOKABLE bool renderReference(const QString& clipId, const QString& pass);
    Q_INVOKABLE void clearError();

signals:
    void timelineChanged();
    void changed();
    void setAdded(const QString& clipId);
    void modelAdded(const QString& objectName);
    // The server wrote the reference to the stored timeline: the open document
    // follows through its external sync.
    void referenceRendered(bool rendered);

private:
    QString timelineId() const;
    void start(const char* procedure, const QJsonObject& input,
               std::function<void(nodetool::Result<QJsonObject>)> done);
    void fail(const QString& message);
    void reloadSet(const QString& setId);

    QPointer<TimelineModel> m_timeline;  // borrowed from QML, which owns it
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    nodetool::Task m_task;
    QString m_error;
    bool m_busy = false;
};

}  // namespace nt::server
