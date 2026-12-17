import QtQuick
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// The folder of the open project at the top of a panel that lists its
// documents or assets: where the folder is, a file manager for it, and Locate
// when the server cannot reach it. The wording is the web app's projectFolder
// strings. The host binds plain values and
// handles the two requests, so any folder model can back it.
ColumnLayout {
    id: root
    objectName: "project-folder-notice"
    // Empty while unknown, "none" for a project without a folder, "missing"
    // for a folder the server cannot reach, "ok" otherwise.
    property string folderState: ""
    // The absolute path on this machine. Empty for a cloud folder.
    property string folderPath: ""
    property string projectName: ""
    // Whether the folder exists on this machine, so a file manager can show it.
    property bool revealable: false
    property string revealLabel: ""
    property string locateError: ""
    // A locate is in flight.
    property bool busy: false
    property bool showRevealButton: true
    // Shows "No project folder" for a project without one.
    property bool showNoFolder: true
    signal revealRequested()
    signal locateRequested(url folder)
    readonly property bool pathShown: folderState === "ok" && folderPath !== ""
    readonly property bool shown: pathShown || folderState === "missing" || locateError !== ""
                                  || (showNoFolder && folderState === "none")
    spacing: Ui.Metrics.xs
    visible: shown
    // Banner messages are styled text, and names and server errors are not markup.
    function escaped(text) {
        return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    }
    function notice(title, body) {
        return "<b>" + escaped(title) + "</b><br>" + escaped(body)
    }
    RowLayout {
        objectName: "project-folder-path-row"
        Layout.fillWidth: true
        visible: root.pathShown
        spacing: Ui.Metrics.sm
        Ui.Icon { name: "folderOutlined"; size: Ui.Metrics.iconSm; tone: Ui.Text.Secondary }
        Ui.Text {
            objectName: "project-folder-path"
            Layout.fillWidth: true
            text: root.folderPath
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            elide: Text.ElideMiddle
            Accessible.name: qsTr("Project folder %1").arg(root.folderPath)
        }
        Ui.EditorButton {
            objectName: "project-folder-reveal"
            visible: root.showRevealButton && root.revealable
            text: root.revealLabel
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            onClicked: root.revealRequested()
        }
    }
    Ui.Banner {
        objectName: "project-folder-missing"
        Layout.fillWidth: true
        visible: root.folderState === "missing"
        status: Ui.Status.Warning
        textFormat: Text.StyledText
        message: root.notice(qsTr("Folder not found"),
                             qsTr("The folder of %1 was moved, renamed, or is on a drive that is not connected. Runs cannot start until you locate it.").arg(root.projectName))
        actionText: root.busy ? "" : qsTr("Locate")
        onActionTriggered: locateDialog.open()
    }
    Ui.Banner {
        objectName: "project-folder-none"
        Layout.fillWidth: true
        visible: root.showNoFolder && root.folderState === "none"
        status: Ui.Status.Info
        textFormat: Text.StyledText
        message: root.notice(qsTr("No project folder"), qsTr("This project has no folder yet."))
    }
    Ui.Banner {
        objectName: "project-folder-locate-error"
        Layout.fillWidth: true
        visible: root.locateError !== ""
        status: Ui.Status.Error
        message: root.locateError
    }
    FolderDialog {
        id: locateDialog
        objectName: "project-folder-locate-dialog"
        title: qsTr("Locate")
        onAccepted: root.locateRequested(selectedFolder)
    }
}
