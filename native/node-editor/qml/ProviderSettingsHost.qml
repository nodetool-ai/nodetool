import QtQuick
import NodeTool.ProviderSettings
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    color: Ui.Theme.surfaceOverlay
    property ProviderSettingsSource source: null
    signal finished()

    ProviderSettingsDialog {
        id: dialog
        parent: root
        x: 0
        y: 0
        width: root.width
        height: root.height
        modal: false
        source: root.source
        onClosed: root.finished()
    }

    Component.onCompleted: Qt.callLater(() => { if (!dialog.opened) dialog.open() })
}
