import QtQuick
import QtQuick.Layouts
import NodeTool.ProjectFolder as Folder
import NodeTool.UiPrimitives as Ui

// Above the canvas: the project lock banner, which names another app that has
// the project open and makes the tab read-only (WP2.13), and the shared
// banner for the open workflow's file in its project folder. It takes no
// height while all is fine.
Rectangle {
    id: root
    required property ProjectFolder folder
    EditorRoles { id: roles }
    readonly property bool shown: fileBanner.shown || lockBanner.visible
    color: roles.panel
    implicitHeight: shown ? content.implicitHeight + Ui.Metrics.sm * 2 : 0
    visible: shown
    ColumnLayout {
        id: content
        anchors.fill: parent
        anchors.margins: Ui.Metrics.sm
        spacing: Ui.Metrics.xs
        ProjectLockBanner {
            id: lockBanner
            Layout.fillWidth: true
            lock: root.folder.lock
        }
        Folder.DocumentFileBanner {
            id: fileBanner
            Layout.fillWidth: true
            fileState: root.folder.fileState
            filePath: root.folder.filePath
            fileError: root.folder.fileError
            restoreError: root.folder.restoreError
            busy: root.folder.busy
            onRestoreRequested: root.folder.restoreFile()
        }
    }
}
