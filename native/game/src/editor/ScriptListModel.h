#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class ScriptListModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Roles {
    ScriptIdRole = Qt::UserRole + 1,
    SourceRole,
    LanguageRole,
    StateVersionRole,
    LineCountRole,
    ByteSizeRole,
    UsedByCountRole,
    UsedBySummaryRole,
  };
  Q_ENUM(Roles)

  explicit ScriptListModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  Q_INVOKABLE int count() const noexcept { return static_cast<int>(rows_.size()); }
  Q_INVOKABLE int rowForScript(const QString &scriptId) const;
  Q_INVOKABLE QString sourceForScript(const QString &scriptId) const;
  Q_INVOKABLE QString languageForScript(const QString &scriptId) const;

  void sync(const schema::NativeGameDocument &doc);
  void sync(const schema::NativeGameDocument *doc);
  void clear();

signals:
  void countChanged();

private:
  struct Row {
    QString scriptId;
    QString source;
    QString language = QStringLiteral("js");
    int stateVersion = 1;
    int lineCount = 0;
    int byteSize = 0;
    int usedByCount = 0;
    QString usedBySummary;
  };

  void applyDiff(std::vector<Row> next);

  std::vector<Row> rows_;
};

} // namespace nodetool::game
