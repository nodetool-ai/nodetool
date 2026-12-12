#pragma once
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <QtQml/qqmlregistration.h>
#include <deque>
#include <vector>

namespace nodetool::logpanel {

// Grouped log entries with level filters, search, and pinned validation diagnostics.
// An entry may name a target with an opaque targetId (the host decodes it), a
// display targetLabel and a raw targetName. Search matches all three, and a
// consecutive repeat that brings the first targetName upgrades the label. The sequence is a host-defined ordinal, such as a tick.
// Thread affinity: Qt GUI thread only.
class LogModel : public QAbstractListModel {
  Q_OBJECT
  QML_ELEMENT
  Q_PROPERTY(QStringList knownSources READ knownSources WRITE setKnownSources NOTIFY
                 knownSourcesChanged)
  Q_PROPERTY(QString fallbackSource READ fallbackSource WRITE setFallbackSource NOTIFY
                 fallbackSourceChanged)
  Q_PROPERTY(QString pinnedSource READ pinnedSource WRITE setPinnedSource NOTIFY
                 pinnedSourceChanged)
  Q_PROPERTY(QString searchText READ searchText WRITE setSearchText NOTIFY searchTextChanged)
  Q_PROPERTY(bool showErrors READ showErrors WRITE setShowErrors NOTIFY showErrorsChanged)
  Q_PROPERTY(bool showWarnings READ showWarnings WRITE setShowWarnings NOTIFY showWarningsChanged)
  Q_PROPERTY(bool showLogs READ showLogs WRITE setShowLogs NOTIFY showLogsChanged)
  Q_PROPERTY(int errorCount READ errorCount NOTIFY countsChanged)
  Q_PROPERTY(int warningCount READ warningCount NOTIFY countsChanged)
  Q_PROPERTY(int logCount READ logCount NOTIFY countsChanged)
  Q_PROPERTY(int totalCount READ totalCount NOTIFY countsChanged)
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  static constexpr std::size_t kMaxStoredGroups = 500;

  struct PinnedDiagnostic {
    QString message;
    QString targetId;
    QString targetLabel;
    QString level = QStringLiteral("error");
    QString targetName;
  };

  enum Roles {
    EntryIdRole = Qt::UserRole + 1,
    LevelRole,
    SourceRole,
    MessageRole,
    TargetIdRole,
    TargetLabelRole,
    TargetNameRole,
    FirstSequenceRole,
    LastSequenceRole,
    RepeatCountRole,
    IsValidationRole,
  };
  Q_ENUM(Roles)

  explicit LogModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  // Sources kept as given (lowercased). Any other source maps to fallbackSource.
  // An empty list keeps every non-empty source.
  QStringList knownSources() const { return knownSources_; }
  void setKnownSources(const QStringList &sources);

  QString fallbackSource() const { return fallbackSource_; }
  void setFallbackSource(const QString &source);

  // Source shown on pinned diagnostics, such as "validation".
  QString pinnedSource() const { return pinnedSource_; }
  void setPinnedSource(const QString &source);

  QString searchText() const { return searchText_; }
  void setSearchText(const QString &text);

  bool showErrors() const noexcept { return showErrors_; }
  void setShowErrors(bool show);

  bool showWarnings() const noexcept { return showWarnings_; }
  void setShowWarnings(bool show);

  bool showLogs() const noexcept { return showLogs_; }
  void setShowLogs(bool show);

  int errorCount() const noexcept { return errorCount_; }
  int warningCount() const noexcept { return warningCount_; }
  int logCount() const noexcept { return logCount_; }
  int totalCount() const noexcept { return errorCount_ + warningCount_ + logCount_; }
  Q_INVOKABLE int count() const noexcept { return static_cast<int>(rows_.size()); }

  void setPinnedDiagnostics(const std::vector<PinnedDiagnostic> &diagnostics);
  void clearPinnedDiagnostics();

  Q_INVOKABLE void appendEntry(const QString &level, const QString &source, const QString &message,
                               const QString &targetId = {}, const QString &targetLabel = {},
                               qint64 sequence = -1, const QString &targetName = {});
  Q_INVOKABLE void clearStored();
  Q_INVOKABLE void clearAll();

signals:
  void knownSourcesChanged();
  void fallbackSourceChanged();
  void pinnedSourceChanged();
  void searchTextChanged();
  void showErrorsChanged();
  void showWarningsChanged();
  void showLogsChanged();
  void countsChanged();
  void countChanged();

private:
  struct Row {
    QString rowKey;
    int entryId = 0;
    QString level;
    QString source;
    QString message;
    QString targetId;
    QString targetLabel;
    QString targetName;
    qint64 firstSequence = -1;
    qint64 lastSequence = -1;
    int repeatCount = 1;
    bool isValidation = false;
  };

  QString normalizeSource(const QString &source) const;
  bool matchesFilter(const Row &row) const;
  void recomputeCounts();
  void rebuildVisibleRows();
  void applyDiff(std::vector<Row> next);

  QStringList knownSources_;
  QString fallbackSource_ = QStringLiteral("log");
  QString pinnedSource_ = QStringLiteral("pinned");
  QString searchText_;
  bool showErrors_ = true;
  bool showWarnings_ = true;
  bool showLogs_ = true;
  int errorCount_ = 0;
  int warningCount_ = 0;
  int logCount_ = 0;
  int nextEntryId_ = 1;

  std::vector<Row> validationEntries_;
  std::deque<Row> storedEntries_;
  std::vector<Row> rows_;
};

} // namespace nodetool::logpanel
