#pragma once

// The sandbox code that built the open timeline, for the Code panel (web
// CodePanel.tsx and useTimelineCode.ts): the source, when it was baked, and
// each scene it made with whether the timeline has edited it since. A server
// host reads and rebakes through timeline.code.{get,set,rebake,detach}. A
// Local host has no bake runtime, so the panel shows the stored source from
// the open document and edits nothing.
//
// UI thread only. Results come back on the UI thread through a qt::Receiver
// owned by this object. One call runs at a time; a call while busy is refused.

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>

#include <QJsonArray>
#include <QObject>
#include <QStringList>
#include <QList>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>

#include "model/TimelineModel.h"
#include "server/NamedRowsModel.h"

namespace nt::server {

// One scene the code made: its group clip and whether the timeline edited it.
struct TimelineCodeScene {
    QString name;
    QString groupId;
    bool edited = false;
};

// A scene the last bake kept because the timeline edited it.
struct TimelineCodeConflict {
    QString scene;
    QString reason;
};

// Rows from a server scene report. Rows without a name are skipped.
QList<TimelineCodeScene> timelineCodeScenes(const QJsonArray& scenes);

// The stored source of a document, as `get_timeline_code` reads it, without
// the edited check (that needs the server's scene hash). code is empty when
// the timeline was not built from code.
struct LocalTimelineCode {
    QString code;
    QString bakedAt;
    QList<TimelineCodeScene> scenes;
};
LocalTimelineCode localTimelineCode(const nt::schema::Document& document);

class TimelineCode : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    // False when the open timeline has no stored copy (a loose file).
    Q_PROPERTY(bool available READ available NOTIFY changed)
    // True when the host can rebake: a NodeTool server. A Local host only reads.
    Q_PROPERTY(bool canBake READ canBake NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool loaded READ loaded NOTIFY changed)
    Q_PROPERTY(QString code READ code NOTIFY changed)
    Q_PROPERTY(QString bakedAt READ bakedAt NOTIFY changed)
    // Rows with the roles name, groupId and edited.
    Q_PROPERTY(nt::server::NamedRowsModel* scenes READ sceneModel CONSTANT)
    // From the last bake: rows with the roles scene and reason, and the bake's errors and warnings.
    Q_PROPERTY(nt::server::NamedRowsModel* conflicts READ conflictModel CONSTANT)
    Q_PROPERTY(QStringList bakeErrors READ bakeErrors NOTIFY changed)
    Q_PROPERTY(QStringList bakeWarnings READ bakeWarnings NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit TimelineCode(QObject* parent = nullptr);
    ~TimelineCode() override;

    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    bool available() const;
    bool canBake() const;
    bool busy() const { return m_busy; }
    bool loaded() const { return m_loaded; }
    QString code() const { return m_code; }
    QString bakedAt() const { return m_bakedAt; }
    QList<TimelineCodeScene> scenes() const { return m_scenes; }
    QList<TimelineCodeConflict> conflicts() const { return m_conflicts; }
    NamedRowsModel* sceneModel() const { return m_sceneModel; }
    NamedRowsModel* conflictModel() const { return m_conflictModel; }
    QStringList bakeErrors() const { return m_bakeErrors; }
    QStringList bakeWarnings() const { return m_bakeWarnings; }
    QString error() const { return m_error; }

    Q_INVOKABLE void refresh();
    // Replaces the source and rebakes it. Edited scenes stay and come back as conflicts.
    Q_INVOKABLE void bake(const QString& code);
    // Rebakes one conflicting scene from the code, over its timeline edits.
    Q_INVOKABLE void overwriteScene(const QString& scene);
    // Takes one scene out of the code's control, so a rebake never touches it.
    Q_INVOKABLE void detachScene(const QString& scene);

signals:
    void timelineChanged();
    void changed();
    // The server wrote the timeline: the open document follows through its external sync.
    void written();

private:
    enum class Call { Get, Set, Rebake, Detach };
    QString timelineId() const;
    void readLocal();
    // Copies m_scenes and m_conflicts into their models.
    void publish();
    void run(Call call, const QString& argument);
    void finishGet(nodetool::Result<QJsonObject> got);
    void finishWrite(Call call, const QString& argument, nodetool::Result<QJsonObject> response);

    TimelineModel* m_timeline = nullptr;  // borrowed from QML, which owns it
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    nodetool::Task m_task;
    QString m_code;
    QString m_bakedAt;
    QList<TimelineCodeScene> m_scenes;
    QList<TimelineCodeConflict> m_conflicts;
    NamedRowsModel* m_sceneModel = nullptr;  // owned as a child
    NamedRowsModel* m_conflictModel = nullptr;  // owned as a child
    QStringList m_bakeErrors;
    QStringList m_bakeWarnings;
    QString m_error;
    QString m_loadedFor;
    bool m_busy = false;
    bool m_loaded = false;
};

}  // namespace nt::server
