import QtQuick
import QtTest
import NodeTool.Commands

Item {
    id: root
    width: 800
    height: 600

    CommandRegistry {
        id: registry
        Component.onCompleted: {
            addCommand({ commandId: "file.save", label: "Save file", category: "File", defaultShortcut: "Ctrl+S" })
            addCommand({ commandId: "tool.move", label: "Move tool", category: "Tools", defaultShortcut: "W" })
            addCommand({ commandId: "tool.rotate", label: "Rotate tool", category: "Tools", defaultShortcut: "E" })
            addCommand({ commandId: "view.front", label: "Front view", category: "View", when: ["3d"] })
        }
    }

    CommandPaletteDialog {
        id: palette
        registry: registry
    }

    ShortcutsDialog {
        id: shortcuts
        registry: registry
    }

    SignalSpy {
        id: triggered
        target: palette
        signalName: "commandTriggered"
    }

    TestCase {
        name: "CommandDialogs"
        when: windowShown

        function init() {
            registry.resetAllShortcuts()
            registry.activeContexts = []
            triggered.clear()
        }

        function test_paletteListsActiveCommands() {
            palette.open()
            tryCompare(palette, "opened", true)
            const list = findChild(palette.contentItem, "commandPaletteList")
            verify(list)
            compare(list.count, 3)
            registry.activeContexts = ["3d"]
            compare(list.count, 4)
            palette.close()
            tryCompare(palette, "visible", false)
        }

        function test_paletteRanksAndTriggers() {
            palette.open()
            tryCompare(palette, "opened", true)
            registry.filterText = "rot"
            compare(registry.commandIdAt(0), "tool.rotate")
            palette.activateCurrent()
            compare(triggered.count, 1)
            compare(triggered.signalArguments[0][0], "tool.rotate")
            tryCompare(palette, "visible", false)
            compare(registry.filterText, "")
        }

        function test_shortcutsRebindAndConflict() {
            shortcuts.open()
            tryCompare(shortcuts, "opened", true)
            shortcuts.applyShortcut("tool.rotate", "W")
            verify(shortcuts.conflictWarning.indexOf("tool.move") >= 0)
            compare(registry.shortcutForCommand("tool.rotate"), "E")
            shortcuts.applyShortcut("tool.rotate", "F4")
            compare(shortcuts.conflictWarning, "")
            compare(registry.shortcutForCommand("tool.rotate"), "F4")
            compare(registry.matchShortcut("F4"), "tool.rotate")
            shortcuts.close()
            tryCompare(shortcuts, "visible", false)
        }
    }
}
