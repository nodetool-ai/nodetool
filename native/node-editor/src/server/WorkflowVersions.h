#pragma once
#include "WorkflowSession.h"
#include "../document/WorkflowDocument.h"
#include <QAbstractListModel>
#include <QDateTime>
#include <QTimer>
#include "../host/HostCall.h"
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>
#include <functional>
#include <optional>
#include <vector>
namespace nodetool::node_editor {

struct WorkflowTriggerRow {
 QString id;
 QString nodeId;
 QString kindLabel;
 QString scheduleLabel;
 bool enabled = false;
 QString disabledReason;
 QString nextFireAt;
 QString lastFiredAt;
 QString lastError;
 int runCount = 0;
};

class WorkflowTriggersModel final : public QAbstractListModel {
 Q_OBJECT
public:
 enum Role {
  TriggerIdRole = Qt::UserRole + 1,
  NodeIdRole,
  KindLabelRole,
  ScheduleLabelRole,
  EnabledRole,
  DisabledReasonRole,
  NextFireAtRole,
  LastFiredAtRole,
  LastErrorRole,
  RunCountRole,
 };
 explicit WorkflowTriggersModel(QObject *parent = nullptr);
 int rowCount(const QModelIndex &parent = QModelIndex()) const override;
 QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
 QHash<int, QByteArray> roleNames() const override;
 void setRows(std::vector<WorkflowTriggerRow> rows);
 void clear();
 int count() const { return static_cast<int>(m_rows.size()); }
private:
 std::vector<WorkflowTriggerRow> m_rows;
};

class WorkflowVersions final : public QObject {
 Q_OBJECT
 Q_PROPERTY(QVariantList rows READ rows NOTIFY changed)
 Q_PROPERTY(QAbstractListModel *triggers READ triggers CONSTANT)
 Q_PROPERTY(int triggerCount READ triggerCount NOTIFY changed)
 Q_PROPERTY(bool triggersBusy READ triggersBusy NOTIFY changed)
 Q_PROPERTY(QString preview READ preview NOTIFY changed)
 Q_PROPERTY(QString error READ error NOTIFY changed)
 Q_PROPERTY(bool busy READ busy NOTIFY changed)
 Q_PROPERTY(bool available READ available NOTIFY changed)
 // Why the project lock forbids writing the workflow, or empty. The editor
 // window sets it from the tab's project lock (WP2.13).
 Q_PROPERTY(QString lockReason READ lockReason NOTIFY changed)
 Q_PROPERTY(QVariantMap metadata READ metadata NOTIFY changed)
 Q_PROPERTY(QVariantMap selectedGraph READ selectedGraph NOTIFY changed)
 Q_PROPERTY(QVariantMap comparison READ comparison NOTIFY changed)
 Q_PROPERTY(int selectedIndex MEMBER m_selectedIndex NOTIFY changed)
 Q_PROPERTY(int compareIndex MEMBER m_compareIndex NOTIFY changed)
 // Milliseconds since the epoch at the last clock tick. Bindings that format
 // relative times read it so they refresh as rows age.
 Q_PROPERTY(qint64 clock READ clock NOTIFY clockChanged)
 // The text most recently copied to the clipboard, until the confirmation expires.
 Q_PROPERTY(QString copied READ copied NOTIFY copiedChanged)
 // The narrowest width at which the history panel keeps every label on one line. The panel
 // reports it, and the dock that hosts the panel follows it when the UI scale changes.
 Q_PROPERTY(qreal panelMinimumWidth READ panelMinimumWidth WRITE setPanelMinimumWidth NOTIFY panelMinimumWidthChanged)
public:
    // Matches relativeTime in web/src/utils/formatDateAndTime.ts.
    static QString relativeTime(const QDateTime &past, const QDateTime &now);
    // Matches formatDateTime in web/src/utils/formatUtils.ts.
    static QString absoluteTime(const QDateTime &time);
    // Matches getSaveType in web/src/components/version/VersionHistoryPanel.tsx.
    static QString saveType(const QVariantMap &row);
    qreal panelMinimumWidth() const { return m_panelMinimumWidth; }
    void setPanelMinimumWidth(qreal width)
    {
        if (!qFuzzyCompare(m_panelMinimumWidth + 1, width + 1)) {
            m_panelMinimumWidth = width;
            emit panelMinimumWidthChanged(width);
        }
    }
    qint64 clock() const { return m_clock; }
    QString copied() const { return m_copied; }
    Q_INVOKABLE QString relativeLabel(const QString &iso, qint64 clock) const;
    Q_INVOKABLE QString absoluteLabel(const QString &iso) const;
    Q_INVOKABLE void copyText(const QString &text);
    // Saves local edits, then asks the server to snapshot its row as a named version.
    Q_INVOKABLE void createVersion(const QString &name);
    // Tests supply the current time and a fixed tick interval. Zero restores adaptive ticks.
    void setClockSource(std::function<QDateTime()> source);
    void setClockInterval(int milliseconds);
 // Sections and their items follow the order of computeGraphDiff in web/src/utils/graphDiff.ts:
 // items in graph order, and the keys of a changed item sorted by name, because QJsonObject
 // does not keep member order.
 static QVariantMap graphDiffTyped(const schema::Graph &oldGraph, const schema::Graph &newGraph);
 static QVariantMap graphDiff(const QJsonObject &oldGraph, const QJsonObject &newGraph); // json-boundary: legacy JSON overload
 QVariantMap selectedGraph() const { return m_selected.valid ? m_selected.graph : QVariantMap{}; }
 QVariantMap comparison() const;
 Q_INVOKABLE void compareWith(int index) { m_compareIndex = index; emit changed(); }
 // Clears the inspected version and its comparison target, as the web's Clear button does.
 Q_INVOKABLE void deselect();
 Q_INVOKABLE void deleteSelected();
 WorkflowVersions(WorkflowSession *session, WorkflowDocument *document, QObject *parent = nullptr);
 QVariantList rows() const { return m_rows; }
 QAbstractListModel *triggers() { return &m_triggers; }
 int triggerCount() const { return m_triggers.count(); }
 bool triggersBusy() const { return m_triggersBusy; }
 QString preview() const { return m_preview; }
 QString error() const { return m_error; }
 bool busy() const { return m_busy; }
 bool available() const { return m_session->serverBound(); }
 QString lockReason() const { return m_lockReason; }
 void setLockReason(const QString &reason);
 QVariantMap metadata() const { return m_document->snapshot().toVariantMap(); }
 Q_INVOKABLE void load(const QString &kind);
 Q_INVOKABLE void inspect(int index);
 Q_INVOKABLE void restore(bool confirmDirty);
 Q_INVOKABLE void saveMetadata(const QVariantMap &patch);
 Q_INVOKABLE void loadTriggers();
 Q_INVOKABLE void startTrigger(const QString &id);
 Q_INVOKABLE void stopTrigger(const QString &id);
 Q_INVOKABLE void fireTrigger(const QString &id);
signals:
 void changed();
 void clockChanged();
 void copiedChanged();
 void panelMinimumWidthChanged(qreal width);
private:
    void tickClock();
    void scheduleClock();
    // Loads a panel's data again after a mutation, unless another panel was opened since.
    void reloadIfShowing(const QString &kind);
    void selectVersionId(const QString &id);
 void request(nodetool::documents::VersionCall call, QJsonObject input, std::function<void(QJsonObject)> done); // json-boundary: workflows.versions.* wire values
 void triggerCall(const QString &method, const QJsonObject &params, bool mutation, std::function<void(QJsonValue)> done); // json-boundary: triggers.* / jobs.trigger* wire values
 void reset();
 void finishRestore();
 WorkflowSession *m_session;
 WorkflowDocument *m_document;
 // The version history through the host's Documents: the server's
 // workflows.versions.* or the local documents module. Null without a host.
 std::shared_ptr<nodetool::documents::Documents> m_documents;
 QString m_id, m_error, m_preview;
 QString m_lockReason;
 mutable bool m_diffValid = false;
 mutable QVariantMap m_diff;
 int m_selectedIndex = -1, m_compareIndex = -1;
 struct SelectedVersion {
     QString id;
     int version = 0;
     schema::Graph typedGraph;
     QVariantMap graph;
     bool valid = false;
 };
 QVariantList m_rows;
 WorkflowTriggersModel m_triggers;
 SelectedVersion m_selected;
 quint64 m_epoch = 0;
 bool m_busy = false;
 std::optional<bool> m_restoreAutosave;
 bool m_triggersBusy = false;
 QString m_pendingLoad;
    std::function<QDateTime()> m_now = [] { return QDateTime::currentDateTimeUtc(); };
    QTimer m_clockTimer;
    int m_clockInterval = 0;
    qint64 m_clock = 0;
    QString m_copied;
    QTimer m_copiedTimer;
    QString m_selectAfterLoad;
    // The panel the most recent load() served. A queued or late reload for another panel is dropped.
    QString m_panel;
    qreal m_panelMinimumWidth = 0;
 std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
 // Declared after m_receiver, so destroyed first.
 HostTasks m_tasks;
};
}
