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
    property bool hosted: false

    property bool closeApproved: false
    property bool closeFlushing: false
    property bool closeAfterSaveAs: false
    property string closeError: ""
    readonly property bool requiresSaveAs: !win.hosted && !!win.session && win.session.currentFile === ""

    onClosing: close => {
        if (win.closeApproved) {
            return
        }
        docEditor.commitActiveEdits()
        if (!win.controller.dirty && !win.controller.saving) {
            return
        }
        close.accepted = false
        if (win.closeFlushing) {
            return
        }
        if (win.requiresSaveAs && !win.controller.saving) {
            win.closeError = qsTr("This document has not been saved to a file yet. Choose Save As to save it, or discard your changes.")
            closeFailureDialog.open()
            return
        }
        win.closeError = ""
        win.closeFlushing = true
        win.controller.requestCloseFlush()
    }

    Connections {
        target: win.controller
        function onCloseFlushFinished(ok: bool, error: string): void {
            if (!win.closeFlushing) {
                return
            }
            win.closeFlushing = false
            if (ok) {
                win.closeApproved = true
                Qt.callLater(function() { win.close() })
                return
            }
            win.closeError = error !== "" ? error : qsTr("Could not save pending changes.")
            closeFailureDialog.open()
        }
        function onSaveAsFinished(ok: bool, error: string, overwriteRequired: bool, targetPath: string): void {
            if (!win.closeAfterSaveAs) {
                return
            }
            if (ok && !win.controller.dirty) {
                win.closeAfterSaveAs = false
                win.closeApproved = true
                Qt.callLater(function() { win.close() })
            } else if (!overwriteRequired) {
                win.closeAfterSaveAs = false
            }
        }
    }

    Ui.Dialog {
        id: closeFailureDialog
        objectName: "previewCloseFailureDialog"
        title: win.requiresSaveAs ? qsTr("Save changes before closing?") : qsTr("Unable to save changes")
        width: Ui.Metrics.dialogCompactWidth

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md

            Ui.Text {
                Layout.fillWidth: true
                text: win.closeError
                role: Ui.Typography.SansBody
                wrapMode: Text.Wrap
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Item { Layout.fillWidth: true }

                Ui.EditorButton {
                    objectName: "previewCloseCancelButton"
                    text: qsTr("Cancel")
                    onClicked: closeFailureDialog.close()
                }

                Ui.EditorButton {
                    objectName: "previewCloseDiscardButton"
                    variant: Ui.EditorButton.Destructive
                    text: qsTr("Discard & Close")
                    onClicked: {
                        closeFailureDialog.close()
                        win.closeApproved = true
                        Qt.callLater(function() { win.close() })
                    }
                }

                Ui.EditorButton {
                    objectName: "previewCloseSaveAsButton"
                    visible: win.requiresSaveAs
                    variant: Ui.EditorButton.Primary
                    text: qsTr("Save As…")
                    onClicked: {
                        closeFailureDialog.close()
                        win.closeAfterSaveAs = true
                        docEditor.openSaveAsDialog()
                    }
                }

                Ui.EditorButton {
                    objectName: "previewCloseRetryButton"
                    visible: !win.requiresSaveAs
                    variant: Ui.EditorButton.Primary
                    text: qsTr("Retry Save")
                    onClicked: {
                        closeFailureDialog.close()
                        win.closeError = ""
                        win.closeFlushing = true
                        win.controller.requestCloseFlush()
                    }
                }
            }
        }
    }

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
            id: docEditor
            Layout.fillWidth: true
            Layout.fillHeight: true
            controller: win.controller
        }
    }
}
