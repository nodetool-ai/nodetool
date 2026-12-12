#pragma once

#include <QKeySequence>
#include <QObject>
#include <QPointer>
#include <QString>
#include <QStringList>
#include <QVector>
#include <vector>

class QPlatformMenu;
class QPlatformMenuItem;
class QQuickItem;
class QQuickWindow;

namespace nodetool::game {

class EditorController;

// One menu item (command, submenu, or separator) in the game editor application menu bar.
struct GameMenuItemSpec {
  QString id;
  QString label;
  QString shortcut;
  QString icon;
  bool separator = false;
  bool enabled = true;
  bool checkable = false;
  bool checked = false;
  bool nativeShortcut = false;
  // Standard OS menu role: 0 = none, 1 = quit, 2 = about, 3 = preferences.
  int role = 0;
  std::vector<GameMenuItemSpec> submenu;
};

struct GameMenuSpec {
  QString id;
  QString title;
  std::vector<GameMenuItemSpec> items;
};

// Thread affinity: UI thread only.
// Single source of truth for the game editor's application menu bar.
// Installs a native OS menu bar (macOS global menu bar) via QPlatformMenuBar when
// the platform theme provides a global bar, and exposes the same structured menu
// descriptors for the in-window GameMenuBar.qml on platforms without a global bar
// (Linux/Windows) and for headless tests.
//
// Ownership: EditorController owns one GameAppMenu. Platform menu bars are parented
// to this object and detached on destruction.
class GameAppMenu final : public QObject {
  Q_OBJECT

  Q_PROPERTY(QStringList menuTitles READ menuTitles CONSTANT)
  Q_PROPERTY(QStringList menuIds READ menuIds CONSTANT)
  Q_PROPERTY(bool nativeMenuBarActive READ nativeMenuBarActive NOTIFY nativeMenuBarActiveChanged)
  Q_PROPERTY(int revision READ revision NOTIFY menuChanged)

public:
  explicit GameAppMenu(EditorController *controller, QObject *parent = nullptr);
  ~GameAppMenu() override;

  GameAppMenu(const GameAppMenu &) = delete;
  GameAppMenu &operator=(const GameAppMenu &) = delete;

  // Builds the full menu tree from live controller, dock, and theme state.
  std::vector<GameMenuSpec> buildMenus() const;

  QStringList menuTitles() const;
  QStringList menuIds() const;
  bool nativeMenuBarActive() const noexcept { return nativeMenuBarActive_; }
  int revision() const noexcept { return revision_; }

  // Attaches the native OS menu bar (when available) to the window of `anchorItem`.
  Q_INVOKABLE void attachToItem(QQuickItem *anchorItem);
  // Serializes one top-level menu's entries as JSON for Ui.ContextMenu.entries.
  Q_INVOKABLE QString menuEntriesJson(const QString &menuId) const;
  // Executes an application menu action by id. Returns true when handled.
  Q_INVOKABLE bool trigger(const QString &actionId);

public slots:
  // Notifies the menu bar that shell/dock/theme state changed.
  void notifyStateChanged();

signals:
  void nativeMenuBarActiveChanged();
  void menuChanged();
  // Emitted for shell-owned UI actions (open dialog, save-as dialog, open folder,
  // command palette, shortcuts dialog, about dialog, window close/minimize/fullscreen).
  void shellActionRequested(const QString &actionId);

private:
  void rebuildPlatformMenuBar();
  void refreshPlatformMenuItems();
  void populatePlatformMenu(QPlatformMenu *menu, const std::vector<GameMenuItemSpec> &items);
  void applyItemState(QPlatformMenuItem *item, const GameMenuItemSpec &spec);
  bool isPanelShown(const QString &panelId) const;
  QString currentThemeMode() const;
  QStringList workspaceNames() const;
  QString activeWorkspaceName() const;

  struct PlatformEntry {
    QPointer<QObject> item;
    QPlatformMenu *menu = nullptr;
    QString id;
  };

  EditorController *controller_ = nullptr; // non-owning; owns this GameAppMenu
  QPointer<QQuickItem> anchorItem_;
  QPointer<QQuickWindow> attachedWindow_;
  QPointer<QObject> platformBar_;
  std::vector<PlatformEntry> platformEntries_;
  bool nativeMenuBarActive_ = false;
  int revision_ = 0;
};

} // namespace nodetool::game
