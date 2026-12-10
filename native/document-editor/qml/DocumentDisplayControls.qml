pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

RowLayout {
    id: root
    objectName: "documentDisplayControls"

    required property DocumentController controller

    spacing: Ui.Metrics.xs

    Ui.ToolbarIconButton {
        id: zoomOutButton
        objectName: "documentZoomOutButton"
        iconName: "zoomOut"
        enabled: root.controller.zoom > 0.751
        accessibleName: qsTr("Zoom out")
        description: qsTr("Decrease document zoom")
        onClicked: root.controller.zoomOut()
    }

    Ui.EditorButton {
        id: zoomResetButton
        objectName: "documentZoomResetButton"
        density: Ui.EditorButton.Compact
        variant: Ui.EditorButton.Flat
        text: Math.round(root.controller.zoom * 100) + "%"
        accessibleName: qsTr("Reset zoom to 100%")
        description: qsTr("Click to reset zoom to 100%")
        onClicked: root.controller.resetZoom()
    }

    Ui.ToolbarIconButton {
        id: zoomInButton
        objectName: "documentZoomInButton"
        iconName: "zoomIn"
        enabled: root.controller.zoom < 1.999
        accessibleName: qsTr("Zoom in")
        description: qsTr("Increase document zoom")
        onClicked: root.controller.zoomIn()
    }

    Ui.Separator {
        orientation: Qt.Vertical
        Layout.preferredHeight: Ui.Metrics.iconMd
    }

    Ui.Select {
        id: paperThemeSelect
        objectName: "documentPaperThemeSelect"
        density: Ui.EditorButton.Compact
        Layout.preferredWidth: Ui.Metrics.touch + Ui.Metrics.touch + Ui.Metrics.sm
        accessibleName: qsTr("Paper theme")
        value: root.controller.paperTheme
        options: [
            { label: qsTr("Theme"), value: "theme" },
            { label: qsTr("White"), value: "white" },
            { label: qsTr("Gray"), value: "gray" }
        ]
        onValueCommitted: v => root.controller.setPaperTheme(String(v))
    }
}
