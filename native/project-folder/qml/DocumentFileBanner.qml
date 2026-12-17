import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

// What is wrong with the open document's file in its project folder, as the
// web app's DocumentFileNotice shows it. An invalid file shows
// its error, and a missing one offers Restore. It takes no height while all is
// fine. The host binds plain values and handles the restore request.
ColumnLayout {
    id: root
    objectName: "document-file-notice"
    // Empty when there is no file or it is unknown, else "ok", "invalid" or "missing".
    property string fileState: ""
    property string filePath: ""
    property string fileError: ""
    property string restoreError: ""
    // A restore is in flight.
    property bool busy: false
    signal restoreRequested()
    readonly property bool shown: fileState === "invalid" || fileState === "missing" || restoreError !== ""
    readonly property string shownPath: filePath !== "" ? filePath : qsTr("The file")
    spacing: Ui.Metrics.xs
    visible: shown
    function escaped(text) {
        return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    }
    function notice(title, body) {
        return "<b>" + escaped(title) + "</b><br>" + escaped(body)
    }
    Ui.Banner {
        objectName: "document-file-invalid"
        Layout.fillWidth: true
        visible: root.fileState === "invalid"
        status: Ui.Status.Warning
        textFormat: Text.StyledText
        message: root.notice(qsTr("This file has an error"),
                             qsTr("%1 was not loaded: %2. The last valid version stays open and still runs.").arg(root.shownPath, root.fileError))
    }
    Ui.Banner {
        objectName: "document-file-missing"
        Layout.fillWidth: true
        visible: root.fileState === "missing"
        status: Ui.Status.Warning
        textFormat: Text.StyledText
        message: root.notice(qsTr("File missing"),
                             qsTr("%1 is no longer in the project folder. Restore writes it again from this document.").arg(root.shownPath))
        actionText: root.busy ? "" : qsTr("Restore")
        onActionTriggered: root.restoreRequested()
    }
    Ui.Banner {
        objectName: "document-file-restore-error"
        Layout.fillWidth: true
        visible: root.restoreError !== ""
        status: Ui.Status.Error
        message: root.restoreError
    }
}
