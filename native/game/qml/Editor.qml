pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

ApplicationWindow {
    id: root
    objectName: "gameEditorWindow"

    required property EditorController editor
    property alias closingConfirmed: content.closingConfirmed

    width: 1280
    height: 800
    minimumWidth: 800
    minimumHeight: 560
    visible: true
    color: Ui.Theme.surfaceCanvas
    title: (editor.documentTitle.length > 0 ? editor.documentTitle : qsTr("NodeTool Game"))
        + " — " + editor.saveState

    onClosing: closeEvent => {
        // A running save must land before the process exits, also a clean Save As.
        if (root.editor.saving) {
            closeEvent.accepted = false
            root.editor.requestCloseWhenIdle()
            return
        }
        if (root.editor.dirty && !root.closingConfirmed) {
            closeEvent.accepted = false
            content.openCloseDialog()
        }
    }

    EditorContent {
        id: content
        anchors.fill: parent
        editor: root.editor
    }
}
