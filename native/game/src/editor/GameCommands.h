#pragma once
#include "CommandRegistry.h"
#include <QStringList>

namespace nodetool::game {

// QSettings group of the game editor's shortcut overrides. Kept from the old
// GameCommandRegistry so saved bindings survive.
inline constexpr auto kGameShortcutsSettingsGroup = "nodetool.game-shortcuts.v1";

// Context tags: "3d" while the document is 3D, "playing" during a play session.
inline constexpr auto kGameContext3D = "3d";
inline constexpr auto kGameContextPlaying = "playing";

// Registers the game editor command table. Call on the GUI thread.
void registerGameCommands(commands::CommandRegistry &registry);

// Context tags for a document dimension and play state.
QStringList gameCommandContexts(bool is2D, bool playing);

// Sets registry.activeContexts from the document dimension and play state.
void setGameCommandContexts(commands::CommandRegistry &registry, bool is2D, bool playing);

} // namespace nodetool::game
