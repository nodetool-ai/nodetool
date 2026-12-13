#pragma once

// The saved versions of the open timeline, for the History panel (web
// TimelineVersionHistoryPanel.tsx): list, save a named version, restore and
// delete. A Local host asks the daemon (documents.createVersion and its
// siblings), a server host the timeline.versions.* tRPC procedures. A restore
// is written as another editor's save, so the open document takes it through
// its external sync like any outside change.
//
// UI thread only. Results come back on the UI thread through a qt::Receiver
// owned by this object. One call runs at a time; starting one cancels none,
// a call while busy is refused.

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>

#include <QJsonArray>
#include <QObject>
#include <QList>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>

#include "model/TimelineModel.h"
#include "server/NamedRowsModel.h"

namespace nt::server {

// One version row for the panel, from either a daemon row (snake_case) or a
// server list item (camelCase): {version, name, saveType, createdAt,
// durationMs}, newest first. Rows without a version number are skipped.
struct TimelineVersionRow {
    int version = 0;
    QString name;
    QString saveType;
    QString createdAt;
    double durationMs = 0.0;
    friend bool operator==(const TimelineVersionRow&, const TimelineVersionRow&) = default;
};

QList<TimelineVersionRow> timelineVersionRows(const QJsonArray& items);

class TimelineVersions : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    // False when the open timeline has no stored copy (a loose file) or the host keeps no versions.
    Q_PROPERTY(bool available READ available NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool loaded READ loaded NOTIFY changed)
    // Rows with the roles version, name, saveType, createdAt and durationMs.
    Q_PROPERTY(nt::server::NamedRowsModel* versions READ versionModel CONSTANT)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit TimelineVersions(QObject* parent = nullptr);
    ~TimelineVersions() override;

    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    bool available() const;
    bool busy() const { return m_busy; }
    bool loaded() const { return m_loaded; }
    QList<TimelineVersionRow> versions() const { return m_versions; }
    NamedRowsModel* versionModel() const { return m_versionModel; }
    QString error() const { return m_error; }

    Q_INVOKABLE void refresh();
    // Saves the stored document as a manual version. A blank name saves it unnamed.
    Q_INVOKABLE void save(const QString& name);
    Q_INVOKABLE void restore(int version);
    Q_INVOKABLE void remove(int version);

signals:
    void timelineChanged();
    void changed();
    // A restore was written: the open document follows through its external sync.
    void restored(int version);

private:
    enum class Call { List, Create, Restore, Delete };
    QString timelineId() const;
    void run(Call call, int version, const QString& name);
    void setVersions(QList<TimelineVersionRow> rows);
    void finish(nodetool::Result<QJsonArray> listed);
    void finishWrite(Call call, int version, nodetool::Result<bool> written);

    TimelineModel* m_timeline = nullptr;  // borrowed from QML, which owns it
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    nodetool::Task m_task;
    QList<TimelineVersionRow> m_versions;
    NamedRowsModel* m_versionModel = nullptr;  // owned as a child
    QString m_error;
    QString m_listedFor;
    bool m_busy = false;
    bool m_loaded = false;
};

}  // namespace nt::server
