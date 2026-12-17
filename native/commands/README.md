# NodeTool Commands (`native/commands`)

Shared command palette and key-binding editor for the native apps. The CMake
target is `nodetool_commands` and the QML module is `NodeTool.Commands`. It
links only `nodetool_ui_primitives` and Qt.

## Parts

| File | Contents |
|---|---|
| [src/CommandRegistry.h](src/CommandRegistry.h) | `CommandRegistry` (`QML_ELEMENT`), a list model of `CommandSpec` entries. It holds the active context tags, the palette filter, and the user shortcut overrides with conflict detection. |
| [src/CommandScore.h](src/CommandScore.h) | `commandScore()`, the fuzzy ranking of the web palette (cmdk). The registry ranks filtered rows with it. The node editor menus use it too. |
| [qml/CommandPaletteDialog.qml](qml/CommandPaletteDialog.qml) | Palette dialog. It emits `commandTriggered(commandId)`. The app executes the command. |
| [qml/ShortcutsDialog.qml](qml/ShortcutsDialog.qml) | Key-binding editor. It rebinds, resets and reports conflicts. |

Both dialogs take `required property CommandRegistry registry`.

## Contexts

A command has `when` and `whenNot` tag lists. It is available while every
`when` tag is in `activeContexts` and no `whenNot` tag is. Two commands
conflict on a shortcut unless one requires a tag that the other excludes.
The game editor uses `3d` and `playing`; see
[GameCommands.h](../game/src/editor/GameCommands.h).

## Persistence

The constructor argument `settingsGroup` names the QSettings group for
overrides. An empty group keeps overrides in memory only, which tests use as
the fake. Overrides load before the app registers commands.

## Use

Call `nodetool_use_commands(<target>)` to link the library and import its
QML plugin. Tests: `tst_command_registry` (C++) and `tst_command_dialogs_qml`
(QuickTest, offscreen).

Thread affinity: every type is GUI thread only. `commandScore()` is pure and
safe on any thread.
