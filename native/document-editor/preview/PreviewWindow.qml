pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.Files
import NodeTool.UiPrimitives as Ui

Window {
    id: win
    visible: true
    width: 1440
    height: 860
    title: controller.fileName !== "" ? controller.fileName + " — NodeTool Document Editor" : "NodeTool Document Editor"
    color: Ui.Theme.surfaceCanvas

    required property DocumentController controller
    required property var session

    FolderDialog {
        id: folderDialog
        title: qsTr("Open project folder")
        onAccepted: win.session.openProject(selectedFolder.toString())
    }

    RowLayout {
        anchors.fill: parent
        spacing: 0

        ColumnLayout {
            objectName: "previewProjectColumn"
            Layout.preferredWidth: Ui.Metrics.panelWidth
            Layout.fillHeight: true
            spacing: 0

            Ui.MenuButton {
                id: projectButton
                objectName: "previewProjectSelector"
                Layout.fillWidth: true
                Layout.margins: Ui.Metrics.sm
                iconName: "folderOutlined"
                text: win.session.projectName !== "" ? win.session.projectName : qsTr("Open project")
                accessibleName: qsTr("Project: %1").arg(text)
                menu: projectMenu

                Ui.ContextMenu {
                    id: projectMenu
                    returnFocusTo: projectButton

                    Repeater {
                        model: win.session.recentProjects
                        delegate: Ui.MenuItem {
                            required property string modelData
                            text: modelData.split("/").pop()
                            checkable: true
                            checked: modelData === win.session.projectPath
                            onTriggered: win.session.openProject(modelData)
                        }
                    }
                    Ui.MenuSeparator {
                        visible: win.session.recentProjects.length > 0
                    }
                    Ui.MenuItem {
                        objectName: "previewOpenFolder"
                        text: qsTr("Open folder…")
                        iconName: "folderOutlined"
                        onTriggered: folderDialog.open()
                    }
                }
            }

            Ui.Banner {
                objectName: "previewSessionError"
                Layout.fillWidth: true
                Layout.margins: Ui.Metrics.sm
                visible: win.session.error !== ""
                status: Ui.Status.Error
                message: win.session.error
            }

            FilesPanel {
                objectName: "previewFilesPanel"
                Layout.fillWidth: true
                Layout.fillHeight: true
                files: win.session.files
                closable: false
                previewExpanded: false
                onRetryRequested: folderDialog.open()
            }
        }

        Ui.Separator {
            orientation: Qt.Vertical
            Layout.fillHeight: true
        }

        DocumentEditor {
            Layout.fillWidth: true
            Layout.fillHeight: true
            controller: win.controller
        }
    }
}
