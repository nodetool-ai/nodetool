#pragma once
#include <QJsonObject> // json-boundary: tRPC request/response transport
#include <QDateTime>
#include <QList>
#include <QObject>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <QtQml/qqmlregistration.h>
#include <QJsonValue> // json-boundary: tRPC transport reply
#include <functional>
#include <optional>

namespace nodetool::runtrace {
// Stored run inspection over the server's runs.* tRPC queries: packages/websocket/src/trpc/routers/runs.ts.
// Response shapes follow packages/protocol/src/run-readers.ts and run-trace.ts.
// The web counterpart is the TracePanel component.
//
// The host injects the query function (setQuery), so this package has no
// network client and holds no credentials. UI thread only. The host owns the
// controller and passes a non-owning pointer to RunTracePanel.qml. Replies of
// a replaced query, a cleared scope or a destroyed controller are dropped.
class RunTraceController final : public QObject {
  Q_OBJECT
  QML_ELEMENT
  QML_UNCREATABLE("A RunTraceController comes from its owner.")
  Q_PROPERTY(QVariantList runs READ runs NOTIFY changed)
  Q_PROPERTY(bool hasMoreRuns READ hasMoreRuns NOTIFY changed)
  Q_PROPERTY(QString selectedRunId READ selectedRunId NOTIFY changed)
  Q_PROPERTY(QVariantMap summary READ summary NOTIFY changed)
  Q_PROPERTY(QString view READ view WRITE setView NOTIFY changed)
  Q_PROPERTY(QVariantList browserSpans READ browserSpans NOTIFY changed)
  Q_PROPERTY(QVariantList serverSpans READ serverSpans NOTIFY changed)
  Q_PROPERTY(QVariantList spanChoices READ spanChoices NOTIFY changed)
  Q_PROPERTY(QStringList notices READ notices NOTIFY changed)
  Q_PROPERTY(bool filtered READ filtered NOTIFY changed)
  Q_PROPERTY(bool errorsOnly READ errorsOnly WRITE setErrorsOnly NOTIFY changed)
  Q_PROPERTY(QString nameFilter READ nameFilter WRITE setNameFilter NOTIFY changed)
  Q_PROPERTY(int depth READ depth WRITE setDepth NOTIFY changed)
  Q_PROPERTY(QString focusedSpanId READ focusedSpanId NOTIFY changed)
  Q_PROPERTY(QVariantMap focus READ focus NOTIFY changed)
  Q_PROPERTY(QStringList focusNotices READ focusNotices NOTIFY changed)
  Q_PROPERTY(QVariantList logs READ logs NOTIFY changed)
  Q_PROPERTY(QStringList logNotices READ logNotices NOTIFY changed)
  Q_PROPERTY(QString logLevel READ logLevel WRITE setLogLevel NOTIFY changed)
  Q_PROPERTY(QString logSource READ logSource WRITE setLogSource NOTIFY changed)
  Q_PROPERTY(QStringList logSources READ logSources NOTIFY changed)
  Q_PROPERTY(bool hasMoreLogs READ hasMoreLogs NOTIFY changed)
  Q_PROPERTY(QString selectedLogId READ selectedLogId NOTIFY changed)
  Q_PROPERTY(QVariantMap selectedLog READ selectedLog NOTIFY changed)
  Q_PROPERTY(bool runsLoading READ runsLoading NOTIFY changed)
  Q_PROPERTY(bool traceLoading READ traceLoading NOTIFY changed)
  Q_PROPERTY(bool focusLoading READ focusLoading NOTIFY changed)
  Q_PROPERTY(bool logsLoading READ logsLoading NOTIFY changed)
  Q_PROPERTY(bool moreLogsLoading READ moreLogsLoading NOTIFY changed)
  Q_PROPERTY(QString error READ error NOTIFY changed)
  Q_PROPERTY(QString focusError READ focusError NOTIFY changed)
  Q_PROPERTY(bool configured READ configured NOTIFY changed)
  Q_PROPERTY(QString copied READ copied NOTIFY changed)
public:
  struct RunParent { QString kind; QString id; };
  struct RunRecord {
    QString id;
    QString kind;
    QString status;
    QString startedAt;
    QString endedAt;
    QString error;
    bool hasError = false;
    QString appOperationId;
    QList<RunParent> parents;
    bool isEmpty() const { return id.isEmpty(); }
  };
  struct TraceEvent {
    QString name;
    double timeMs = 0;
    QVariantList attributes;
  };
  struct TraceSpanNode {
    int depth = 0;
    QString spanId;
    QString name;
    QString statusCode;
    QString error;
    QString traceSource;
    QString nodeId;
    QString rawJson;
    double startTimeMs = 0;
    double endTimeMs = 0;
    double durationMs = 0;
    std::optional<double> costUsd;
    QVariantList attributes;
    QList<TraceEvent> events;
  };
  struct TraceLogEntry {
    QString id;
    QString level;
    bool hasLevel = false;
    QString name;
    QString source;
    QString spanId;
    QString spanName;
    QString message;
    double timeMs = 0;
    QVariantList attributes;
  };

  // The data of a tRPC query reply, or a non-empty error. Runs on the UI thread, once.
  using Reply = std::function<void(const QJsonValue &data, const QString &error)>; // json-boundary: tRPC transport reply
  // Runs the tRPC query `procedure` (runs.list, runs.get, runs.trace, runs.logs).
  using Query = std::function<void(const QString &procedure, const QJsonObject &input, Reply reply)>; // json-boundary: tRPC transport

  explicit RunTraceController(QObject *parent = nullptr);
  // A new query clears every run, span and log. A null query leaves the
  // panel unconfigured. Replies of the previous query are dropped.
  void setQuery(Query query);
  // The workflow whose runs the panel lists. An empty ID lists every run.
  void setWorkflow(const QString &id, const QString &name);
  // Polls a running run while the panel is shown.
  void setActive(bool active);
  QVariantList runs() const;
  bool hasMoreRuns() const { return !m_nextRuns.isEmpty(); }
  QString selectedRunId() const;
  QVariantMap summary() const { return m_summary; }
  QString view() const { return m_view; }
  void setView(const QString &view);
  QVariantList browserSpans() const { return m_browserSpans; }
  QVariantList serverSpans() const { return m_serverSpans; }
  QVariantList spanChoices() const { return m_choices; }
  QStringList notices() const { return m_traceNotices; }
  bool filtered() const { return m_errorsOnly || !m_name.isEmpty() || m_depth != 64; }
  bool errorsOnly() const { return m_errorsOnly; }
  void setErrorsOnly(bool value);
  QString nameFilter() const { return m_name; }
  void setNameFilter(const QString &value);
  int depth() const { return m_depth; }
  void setDepth(int value);
  QString focusedSpanId() const { return m_focusedSpan; }
  QVariantMap focus() const { return m_focus; }
  QStringList focusNotices() const { return m_focusNotices; }
  QVariantList logs() const { return m_logRows; }
  QStringList logNotices() const { return m_logNotices; }
  QString logLevel() const { return m_logLevel; }
  void setLogLevel(const QString &value);
  QString logSource() const { return m_logSource; }
  void setLogSource(const QString &value);
  QStringList logSources() const { return m_logSources; }
  bool hasMoreLogs() const { return !m_nextLogs.isEmpty(); }
  QString selectedLogId() const { return m_selectedLog; }
  QVariantMap selectedLog() const;
  bool runsLoading() const { return m_loading[ListKind] || m_loading[SummaryKind]; }
  bool traceLoading() const { return m_loading[TraceKind]; }
  bool focusLoading() const { return m_loading[FocusKind]; }
  bool logsLoading() const { return m_loading[LogsKind]; }
  bool moreLogsLoading() const { return m_moreLogs; }
  QString error() const;
  QString focusError() const { return m_errors[FocusKind]; }
  bool configured() const { return bool(m_query); }
  QString copied() const { return m_copied; }
  Q_INVOKABLE void refresh();
  Q_INVOKABLE void loadMoreRuns();
  Q_INVOKABLE void selectRun(const QString &id);
  Q_INVOKABLE void focusSpan(const QString &spanId);
  Q_INVOKABLE void clearFocus();
  Q_INVOKABLE void showFailingSpan();
  // Focuses the span of one node, as the web's "View logs" does. The span is chosen once the trace has it.
  Q_INVOKABLE void focusNode(const QString &nodeId);
  Q_INVOKABLE void clearFilters();
  Q_INVOKABLE void loadMoreLogs();
  Q_INVOKABLE void selectLog(const QString &id);
  Q_INVOKABLE void closeLog();
  Q_INVOKABLE void copyText(const QString &text);
  Q_INVOKABLE void copyFocusedSpan();
signals:
  void changed();
private:
  enum Kind { ListKind, SummaryKind, TraceKind, FocusKind, LogsKind, KindCount };
  using Result = std::function<void(QJsonObject)>; // json-boundary: tRPC reply decode
  static QString relativeTime(const QDateTime &past, const QDateTime &now);
  void cancel();
  void request(Kind kind, const QString &procedure, const QJsonObject &input, Result done); // json-boundary: tRPC request/reply
  void fail(Kind kind, const QString &message);
  void loadRuns(bool append);
  void loadSummary();
  void loadTrace();
  void loadFocus();
  void loadLogs(bool append);
  void loadRunData();
  void applyTrace(const QJsonObject &result); // json-boundary: tRPC runs.trace decode
  void applyFocus(const QJsonObject &result); // json-boundary: tRPC runs.trace focus decode
  void rebuildSpans();
  void applyLogs(const QJsonObject &result, bool append); // json-boundary: tRPC runs.logs decode
  void rebuildLogs();
  void resolvePendingNode();
  void tick();
  Query m_query;
  QString m_workflowId, m_workflowName;
  QString m_selectedRun, m_view = QStringLiteral("trace");
  QString m_nextRuns, m_nextLogs, m_name, m_focusedSpan, m_logLevel, m_logSource, m_selectedLog, m_pendingNode;
  QString m_copied;
  QString m_focusJson;
  QList<RunRecord> m_runs;
  RunRecord m_run;
  QVariantMap m_summary, m_focus;
  QVariantList m_browserSpans, m_serverSpans, m_choices, m_logRows;
  QStringList m_traceNotices, m_focusNotices, m_logNotices, m_logSources;
  QList<TraceSpanNode> m_traceNodes, m_focusNodes;
  QList<TraceLogEntry> m_logEntries;
  QString m_errors[KindCount];
  bool m_loading[KindCount] = {};
  bool m_moreLogs = false;
  bool m_errorsOnly = false;
  bool m_active = false;
  bool m_keepContext = false;
  bool m_logsExpired = false;
  int m_depth = 64;
  quint64 m_scope = 0;
  quint64 m_sequence[KindCount] = {};
  double m_runStart = 0;
  QTimer m_poll;
  QTimer m_copyTimer;
};
}
