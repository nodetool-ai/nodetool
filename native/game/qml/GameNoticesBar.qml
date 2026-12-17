pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "gameNoticesBar"

    required property EditorController editor
    property string conflictMessage: ""
    property bool diagnosticDismissed: false
    property bool readOnlyDismissed: false

    signal restartPlayRequested()
    signal dismissConflictRequested()

    readonly property bool hasDiagnostic: !diagnosticDismissed && editor.diagnostic.length > 0
    readonly property bool hasConflict: conflictMessage.length > 0
    readonly property bool hasRestartNotice: editor.needsPlayRestart
    readonly property bool hasReadOnlyNotice: !readOnlyDismissed && editor.readOnlyNotice.length > 0
    readonly property bool hasAnyNotice: hasDiagnostic || hasConflict || hasRestartNotice || hasReadOnlyNotice

    visible: hasAnyNotice
    implicitHeight: hasAnyNotice ? column.implicitHeight + Ui.Metrics.md : 0

    Connections {
        target: root.editor
        function onDiagnosticChanged() {
            root.diagnosticDismissed = false
        }
        function onStorageChanged() {
            root.readOnlyDismissed = false
        }
    }

    ColumnLayout {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: Ui.Metrics.md
        anchors.rightMargin: Ui.Metrics.md
        spacing: Ui.Metrics.xs

        Ui.Banner {
            objectName: "readOnlyBanner"
            Layout.fillWidth: true
            visible: root.hasReadOnlyNotice
            status: Ui.Status.Warning
            message: root.editor.readOnlyNotice
            actionText: qsTr("Dismiss")
            onActionTriggered: root.readOnlyDismissed = true
        }

        Ui.Banner {
            objectName: "diagnosticBanner"
            Layout.fillWidth: true
            visible: root.hasDiagnostic
            status: Ui.Status.Error
            message: root.editor.diagnostic
            actionText: qsTr("Dismiss")
            onActionTriggered: root.diagnosticDismissed = true
        }

        Ui.Banner {
            objectName: "conflictBanner"
            Layout.fillWidth: true
            visible: root.hasConflict
            status: Ui.Status.Warning
            message: root.conflictMessage
            actionText: qsTr("Dismiss")
            onActionTriggered: root.dismissConflictRequested()
        }

        Ui.Banner {
            objectName: "playRestartBanner"
            Layout.fillWidth: true
            visible: root.hasRestartNotice
            status: Ui.Status.Info
            message: qsTr("Edits made during play require a restart to take effect in simulation.")
            actionText: qsTr("Restart")
            onActionTriggered: root.restartPlayRequested()
        }
    }
}
