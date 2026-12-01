#pragma once
#include <QAbstractListModel>
#include <QString>
#include <unordered_map>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class GameCommandRegistry final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(QString filterText READ filterText WRITE setFilterText NOTIFY filterTextChanged)
  Q_PROPERTY(bool is2D READ is2D WRITE setIs2D NOTIFY is2DChanged)
  Q_PROPERTY(bool playing READ playing WRITE setPlaying NOTIFY playingChanged)
  Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
  enum Roles {
    CommandIdRole = Qt::UserRole + 1,
    LabelRole,
    CategoryRole,
    ScopeRole,
    ShortcutRole,
    ShortcutDisplayRole,
    DefaultShortcutRole,
    IsCustomizedRole,
    WhilePlayingRole,
    Supports2DRole,
    Supports3DRole,
    NoRepeatRole,
    EnabledRole,
  };
  Q_ENUM(Roles)

  explicit GameCommandRegistry(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  QString filterText() const { return filterText_; }
  void setFilterText(const QString &text);

  bool is2D() const noexcept { return is2D_; }
  void setIs2D(bool is2D);

  bool playing() const noexcept { return playing_; }
  void setPlaying(bool playing);

  Q_INVOKABLE int count() const noexcept { return static_cast<int>(rows_.size()); }
  Q_INVOKABLE QString shortcutForCommand(const QString &commandId) const;
  Q_INVOKABLE QString shortcutConflict(const QString &commandId, const QString &sequence) const;
  Q_INVOKABLE bool setShortcut(const QString &commandId, const QString &sequence);
  Q_INVOKABLE void resetShortcut(const QString &commandId);
  Q_INVOKABLE void resetAllShortcuts();
  Q_INVOKABLE QString matchShortcut(const QString &sequence, bool is2D, bool playing) const;
  Q_INVOKABLE QString formatSequence(const QString &sequence) const;

signals:
  void filterTextChanged();
  void is2DChanged();
  void playingChanged();
  void countChanged();
  void shortcutsChanged();

private:
  struct CommandDef {
    QString commandId;
    QString label;
    QString category;
    QString scope;
    QString defaultShortcut;
    bool supports2D = true;
    bool supports3D = true;
    bool whilePlaying = false;
    bool noRepeat = false;
  };

  struct Row {
    QString commandId;
    QString label;
    QString category;
    QString scope;
    QString shortcut;
    QString shortcutDisplay;
    QString defaultShortcut;
    bool isCustomized = false;
    bool whilePlaying = false;
    bool supports2D = true;
    bool supports3D = true;
    bool noRepeat = false;
    bool enabled = true;
  };

  void registerDefaultCommands();
  void loadOverrides();
  void saveOverride(const QString &commandId, const QString &sequence);
  void removeSavedOverride(const QString &commandId);
  QString effectiveShortcut(const CommandDef &cmd) const;
  bool isCommandCustomized(const CommandDef &cmd) const;
  const CommandDef *findCommand(const QString &commandId) const;
  void rebuildVisibleRows();
  void applyDiff(std::vector<Row> next);

  QString filterText_;
  bool is2D_ = false;
  bool playing_ = false;

  std::vector<CommandDef> commands_;
  std::unordered_map<QString, std::size_t> commandIndex_;
  std::unordered_map<QString, QString> overrides_;
  std::vector<Row> rows_;
};

} // namespace nodetool::game
