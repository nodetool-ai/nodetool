pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
// A strip's mute or solo toggle: off is a transparent outline in secondary ink,
// on is a status fill with dark ink, as the track header toggles. UI thread only.
Item {
    id: toggle
    property string label: ""
    property string accessibleName: ""
    property bool on: false
    property color onColor: Ui.Theme.statusWarning
    property alias buttonName: button.objectName
    readonly property alias checked: button.checked
    signal clicked()
    height: TimelineMetrics.mixerToggleHeight
    Rectangle {
        anchors.fill: parent
        radius: TimelineMetrics.muteSoloRadius
        color: toggle.on ? toggle.onColor : "transparent"
        border.width: toggle.on ? 0 : Ui.Metrics.border
        border.color: Ui.Theme.borderControl
        Behavior on color { ColorAnimation { duration: Ui.Metrics.motionQuick } }
    }
    Ui.EditorButton {
        id: button
        anchors.fill: parent
        density: Ui.EditorButton.Compact
        variant: Ui.EditorButton.Flat
        checkable: true
        Binding on checked { value: toggle.on }
        accessibleName: toggle.accessibleName
        onClicked: toggle.clicked()
    }
    Ui.Text {
        anchors.centerIn: parent
        text: toggle.label
        role: Ui.Typography.MonoCaption
        weight: Font.Medium
        tight: true
        tone: Ui.Text.Secondary
        domainColor: toggle.on ? Ui.Theme.surfaceCanvas : undefined
    }
}
