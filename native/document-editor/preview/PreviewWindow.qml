pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Window {
    id: win
    visible: true
    width: 1280
    height: 820
    title: controller.fileName !== "" ? controller.fileName + " — NodeTool Document Editor" : "NodeTool Document Editor"
    color: Ui.Theme.surfaceCanvas

    required property DocumentController controller

    DocumentEditor {
        anchors.fill: parent
        controller: win.controller
    }
}
