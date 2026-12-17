#pragma once

#include "server/TimelineHost.h"

#include <QObject>
#include <QPointer>
#include <QString>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>

#include <memory>

class QEventLoop;

namespace nt::server {
// UI thread only. Reads and writes timelines and project rows through TimelineHost
// (supporting both Local Datastore mode and Remote ServerSession mode).
class TimelineListController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantList documents READ documents NOTIFY changed)
    Q_PROPERTY(QVariantList projects READ projects NOTIFY changed)
    Q_PROPERTY(QString projectId READ projectId WRITE setProjectId NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QVariantMap deleteTarget READ deleteTarget NOTIFY changed)
    Q_PROPERTY(bool canCreateTimeline READ canCreateTimeline NOTIFY changed)
    Q_PROPERTY(bool canDeleteTimeline READ canDeleteTimeline NOTIFY changed)
    Q_PROPERTY(bool canCreateProject READ canCreateProject NOTIFY changed)
public:
    explicit TimelineListController(QObject* parent = nullptr);
    explicit TimelineListController(std::shared_ptr<TimelineHost> host, QObject* parent = nullptr);
    TimelineListController(QUrl server, QString token, QString instance, QObject* parent = nullptr);
    ~TimelineListController() override;

    void setHost(std::shared_ptr<TimelineHost> host);
    const std::shared_ptr<TimelineHost>& host() const noexcept { return m_host; }

    QVariantList documents() const { return m_documents; }
    QVariantList projects() const { return m_projects; }
    QUrl serverUrl() const { return m_server; }
    QString projectId() const { return m_projectId; }
    QString error() const { return m_error; }
    bool busy() const { return m_busy; }
    QVariantMap deleteTarget() const { return m_deleteTarget; }
    bool canCreateTimeline() const;
    bool canDeleteTimeline() const;
    bool canCreateProject() const;
    void setProjectId(const QString& id);
    // The project the open timeline sits in, used on initial refresh and after
    // resetProjectSelection(). Empty or "default" resolves to Personal.
    void setPreferredProjectId(const QString& id);
    // Drops any browse-only selection so the next refresh() returns to the
    // preferred project (or Personal).
    void resetProjectSelection();
    Q_INVOKABLE void refresh();
    Q_INVOKABLE QString createProject(const QString& name, const QString& location = {});
    Q_INVOKABLE QVariantMap createTimeline();
    // New music project (docs/MUSIC-MODE.md section 15): a sequence named
    // "Untitled music" with the music object, the tempo and key, and four role
    // tracks. `settings` is {bpm, beatsPerBar, beatUnit, keyTonic, keyMode},
    // plus the project: `projectId` (one of `projects`, default the selected
    // project), or `newProjectName` and an optional `newProjectLocation` for a
    // new project folder through projects.create. The list then selects that
    // project, and the returned row names it as `projectId`.
    // Empty on a refusal or a server error, which `error` then names.
    Q_INVOKABLE QVariantMap createMusicTimeline(const QVariantMap& settings);
    Q_INVOKABLE bool renameTimeline(const QString& id, const QString& name);
    Q_INVOKABLE void requestDelete(const QString& id);
    Q_INVOKABLE void cancelDelete();
    Q_INVOKABLE bool confirmDelete();
    Q_INVOKABLE QString openTimeline(const QString& id);
    static QString dateGroup(const QString& updatedAt);
signals:
    void changed();
    void openRequested(const QString& source);
    void timelineRenamed(const QString& id, const QString& name);
private:
    QVariantMap createProjectRecord(const QString& name, const QString& location);
    bool begin();
    void finish(const QString& error = {});
    bool hostStillValid(quint64 expectedGeneration) const;
    void reloadDocuments();
    QVariantMap find(const QString& id) const;
    QUrl m_server;
    // Shared with callers/engine when injected, or owned by this controller when opened for a URL.
    std::shared_ptr<TimelineHost> m_host;
    bool m_ownsHostShutdown = false;
    QVariantList m_documents;
    QVariantList m_projects;
    QString m_projectId;
    QString m_preferredProjectId;
    QString m_error;
    bool m_busy = false;
    QVariantMap m_deleteTarget;
    QPointer<QEventLoop> m_activeLoop;
    quint64 m_hostGeneration = 0;
};
}
