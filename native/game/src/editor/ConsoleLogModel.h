#pragma once
#include <QAbstractListModel>
#include <QString>
#include <deque>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class ConsoleLogModel final : public QAbstractListModel {
  Q_OBJECT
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

  struct ValidationDiagnostic {
    QString message;
    QString sceneId;
    QString entityId;
    QString entityName;
    QString level = QStringLiteral("error");
  };

  enum Roles {
    EntryIdRole = Qt::UserRole + 1,
    LevelRole,
    SourceRole,
    MessageRole,
    SceneIdRole,
    EntityIdRole,
    EntityNameRole,
    FirstTickRole,
    LastTickRole,
    RepeatCountRole,
    IsValidationRole,
  };
  Q_ENUM(Roles)

  explicit ConsoleLogModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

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

  void setValidationDiagnostics(const std::vector<ValidationDiagnostic> &diagnostics);
  void clearValidationDiagnostics();

  Q_INVOKABLE void appendEntry(const QString &level, const QString &source, const QString &message,
                               const QString &sceneId = {}, const QString &entityId = {},
                               const QString &entityName = {}, qint64 tick = -1);
  Q_INVOKABLE void clearStored();
  Q_INVOKABLE void clearAll();

signals:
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
    QString sceneId;
    QString entityId;
    QString entityName;
    qint64 firstTick = -1;
    qint64 lastTick = -1;
    int repeatCount = 1;
    bool isValidation = false;
  };

  bool matchesFilter(const Row &row) const;
  void recomputeCounts();
  void rebuildVisibleRows();
  void applyDiff(std::vector<Row> next);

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

} // namespace nodetool::game
