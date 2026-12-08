pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.UiPrimitives as Ui

// Shown at the top center of the canvas while an external MCP agent call runs,
// matching TimelineEditor.qml's agentEditingBanner.
Item {
    id: root
    property int maximumWidth: Ui.Metrics.dialogWidth
    signal stopRequested()
    implicitWidth: Math.min(maximumWidth, banner.implicitWidth)
    implicitHeight: banner.implicitHeight

    Ui.Banner {
        id: banner
        objectName: "agentEditingBanner"
        anchors.fill: parent
        status: Ui.Status.Info
        message: qsTr("An agent is editing")
        actionText: qsTr("Stop")
        onActionTriggered: root.stopRequested()
    }
}
