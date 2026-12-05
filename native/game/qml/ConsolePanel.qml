import QtQuick
import NodeTool.Game 1.0
import NodeTool.LogPanel

// Game console: the shared log panel over the editor's console model.
// A row's targetId encodes the scene and entity (see ConsoleTarget.h).
LogPanel {
    id: root
    objectName: "consolePanel"

    required property EditorController editor

    model: editor.consoleLogModel
    sequenceFormat: qsTr("T%1")
    sequenceRangeFormat: qsTr("T%1–%2")
    targetAccessibleFormat: qsTr("Select entity %1")
    searchAccessibleName: qsTr("Filter console messages")
    clearAccessibleName: qsTr("Clear runtime console logs")
    emptyTitle: qsTr("Console is clean")
    emptyMessage: qsTr("Validation diagnostics and runtime script logs appear here.")

    onEntryActivated: targetId => editor.jumpToConsoleTarget(targetId)
}
