#pragma once
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QtQml/qqmlregistration.h>
#include <unordered_map>
#include <vector>

namespace nodetool::commands {

// One command an app registers. The app executes it; the registry only lists,
// ranks and binds it.
struct CommandSpec {
  QString commandId;
  QString label;
  QString category;
  QString scope;
  QString defaultShortcut;
  // The command is available only while every `when` tag is active and no
  // `whenNot` tag is active.
  QStringList when;
  QStringList whenNot;
  QStringList keywords;
  bool noRepeat = false;
};

// Command list model for palettes and key-binding editors. Holds the command
// table, user shortcut overrides (persisted in QSettings under settingsGroup,
// or not at all when the group is empty), the active context tags and the
// palette filter. Rows show the commands available under the active contexts,
// ranked by CommandScore while a filter is set.
// Thread affinity: Qt GUI thread only.
class CommandRegistry : public QAbstractListModel {
  Q_OBJECT
  QML_ELEMENT
  Q_PROPERTY(QString filterText READ filterText WRITE setFilterText NOTIFY filterTextChanged)
  Q_PROPERTY(QStringList activeContexts READ activeContexts WRITE setActiveContexts NOTIFY
                 activeContextsChanged)
  Q_PROPERTY(QString settingsGroup READ settingsGroup WRITE setSettingsGroup NOTIFY
                 settingsGroupChanged)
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
    WhenRole,
    WhenNotRole,
    NoRepeatRole,
    EnabledRole,
  };
  Q_ENUM(Roles)

  explicit CommandRegistry(QObject *parent = nullptr);
  explicit CommandRegistry(QString settingsGroup, QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  // Adds or replaces a command. Returns false for an empty id.
  bool registerCommand(CommandSpec spec);
  void registerCommands(std::vector<CommandSpec> specs);
  // QML form of registerCommand: keys match CommandSpec field names.
  Q_INVOKABLE bool addCommand(const QVariantMap &spec);

  QString filterText() const { return filterText_; }
  void setFilterText(const QString &text);

  QStringList activeContexts() const { return activeContexts_; }
  void setActiveContexts(const QStringList &contexts);

  QString settingsGroup() const { return settingsGroup_; }
  void setSettingsGroup(const QString &group);

  int count() const noexcept { return static_cast<int>(rows_.size()); }
  Q_INVOKABLE QString commandIdAt(int row) const;
  Q_INVOKABLE bool hasCommand(const QString &commandId) const;
  Q_INVOKABLE QString labelForCommand(const QString &commandId) const;
  Q_INVOKABLE QString shortcutForCommand(const QString &commandId) const;
  Q_INVOKABLE QString shortcutConflict(const QString &commandId, const QString &sequence) const;
  Q_INVOKABLE bool setShortcut(const QString &commandId, const QString &sequence);
  Q_INVOKABLE void resetShortcut(const QString &commandId);
  Q_INVOKABLE void resetAllShortcuts();
  // Command bound to `sequence` under the active contexts, or empty.
  Q_INVOKABLE QString matchShortcut(const QString &sequence) const;
  // Command bound to `sequence` under the given contexts, or empty.
  Q_INVOKABLE QString matchShortcutIn(const QString &sequence, const QStringList &contexts) const;
  Q_INVOKABLE QString formatSequence(const QString &sequence) const;

signals:
  void filterTextChanged();
  void activeContextsChanged();
  void settingsGroupChanged();
  void countChanged();
  void shortcutsChanged();

private:
  struct Row {
    QString commandId;
    QString label;
    QString category;
    QString scope;
    QString shortcut;
    QString shortcutDisplay;
    QString defaultShortcut;
    QStringList when;
    QStringList whenNot;
    bool isCustomized = false;
    bool noRepeat = false;
    bool enabled = true;
  };

  void loadOverrides();
  void saveOverride(const QString &commandId, const QString &sequence);
  void removeSavedOverride(const QString &commandId);
  QString effectiveShortcut(const CommandSpec &cmd) const;
  bool isCommandCustomized(const CommandSpec &cmd) const;
  const CommandSpec *findCommand(const QString &commandId) const;
  static bool availableIn(const CommandSpec &cmd, const QStringList &contexts);
  static bool canBeActiveTogether(const CommandSpec &a, const CommandSpec &b);
  void rebuildVisibleRows();
  void applyDiff(std::vector<Row> next);

  QString settingsGroup_;
  QString filterText_;
  QStringList activeContexts_;

  std::vector<CommandSpec> commands_;
  std::unordered_map<QString, std::size_t> commandIndex_;
  std::unordered_map<QString, QString> overrides_;
  std::vector<Row> rows_;
};

} // namespace nodetool::commands
