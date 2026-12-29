pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentSnapshotsList"

    required property DocumentController controller
    property int pendingVersion: -1
    property string pendingName: ""

    variant: Ui.Surface.Panel
    implicitWidth: Ui.Metrics.panelWidth

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        Ui.PanelHeader {
            Layout.fillWidth: true
            text: qsTr("Snapshots")

            Ui.ToolbarIconButton {
                objectName: "snapshotsCreateButton"
                iconName: "add"
                accessibleName: qsTr("Create snapshot")
                onClicked: root.controller.requestCreateSnapshot()
            }

            Ui.ToolbarIconButton {
                objectName: "snapshotsCloseButton"
                iconName: "close"
                accessibleName: qsTr("Close snapshots mode")
                onClicked: root.controller.setSnapshotsMode(false)
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        Ui.EmptyState {
            objectName: "snapshotsEmptyState"
            visible: root.controller.snapshots.count === 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            title: qsTr("No snapshots")
            message: qsTr("Save a snapshot to compare or restore earlier versions.")
            actionText: qsTr("Create snapshot")
            maxTextWidth: Math.max(Ui.Metrics.panelWidth - Ui.Metrics.xxl, Ui.Metrics.touch)
            onActionTriggered: root.controller.requestCreateSnapshot()
        }

        ListView {
            id: snapshotsView
            objectName: "snapshotsListView"
            visible: root.controller.snapshots.count > 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            spacing: Ui.Metrics.xs
            boundsBehavior: Flickable.StopAtBounds
            model: root.controller.snapshots

            Ui.ScrollBar.vertical: Ui.ScrollBar {}

            delegate: Item {
                id: snapshotCard
                required property int index
                required property int version
                required property string name
                required property string saveType
                required property string createdAt
                required property bool selected
                required property string content

                objectName: "snapshotRow_" + version
                width: snapshotsView.width
                height: cardSurface.implicitHeight

                Ui.Surface {
                    id: cardSurface
                    anchors.left: parent.left
                    anchors.right: parent.right
                    variant: Ui.Surface.Input
                    selected: snapshotCard.selected
                    implicitHeight: cardColumn.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

                    ColumnLayout {
                        id: cardColumn
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.sm
                        spacing: Ui.Metrics.xs

                        Ui.ListRow {
                            objectName: "snapshotSelectButton_" + snapshotCard.version
                            Layout.fillWidth: true
                            active: snapshotCard.selected
                            accessibleName: qsTr("Select snapshot %1").arg(snapshotCard.name !== "" ? snapshotCard.name : ("v" + snapshotCard.version))
                            onClicked: root.controller.selectSnapshot(snapshotCard.version, snapshotCard.content)

                            ColumnLayout {
                                width: parent.width
                                spacing: Ui.Metrics.micro

                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: Ui.Metrics.xs

                                    Ui.Text {
                                        Layout.fillWidth: true
                                        text: snapshotCard.name !== "" ? snapshotCard.name : qsTr("Version %1").arg(snapshotCard.version)
                                        role: Ui.Typography.SansLabel
                                        weight: Font.Medium
                                        elide: Text.ElideRight
                                        tight: true
                                    }

                                    Ui.Chip {
                                        visible: snapshotCard.saveType !== ""
                                        variant: Ui.Chip.Tone
                                        tone: Ui.Text.Secondary
                                        text: snapshotCard.saveType
                                    }
                                }

                                Ui.Text {
                                    visible: snapshotCard.createdAt !== ""
                                    Layout.fillWidth: true
                                    text: snapshotCard.createdAt
                                    role: Ui.Typography.SansCaption
                                    tone: Ui.Text.Secondary
                                    elide: Text.ElideRight
                                    tight: true
                                }
                            }
                        }

                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.xs

                            Item { Layout.fillWidth: true }

                            Ui.ToolbarIconButton {
                                objectName: "snapshotRenameButton_" + snapshotCard.version
                                iconName: "editOutlined"
                                accessibleName: qsTr("Rename snapshot")
                                onClicked: {
                                    root.pendingVersion = snapshotCard.version
                                    root.pendingName = snapshotCard.name
                                    renameField.value = snapshotCard.name
                                    renameField.text = snapshotCard.name
                                    renameDialog.open()
                                    renameField.forceActiveFocus(Qt.PopupFocusReason)
                                }
                            }

                            Ui.ToolbarIconButton {
                                objectName: "snapshotRestoreButton_" + snapshotCard.version
                                iconName: "restartAlt"
                                enabled: !root.controller.restoring
                                accessibleName: qsTr("Restore snapshot")
                                onClicked: {
                                    root.pendingVersion = snapshotCard.version
                                    root.pendingName = snapshotCard.name !== "" ? snapshotCard.name : qsTr("Version %1").arg(snapshotCard.version)
                                    restoreDialog.open()
                                }
                            }

                            Ui.ToolbarIconButton {
                                objectName: "snapshotDeleteButton_" + snapshotCard.version
                                iconName: "deleteOutline"
                                accessibleName: qsTr("Delete snapshot")
                                onClicked: {
                                    root.pendingVersion = snapshotCard.version
                                    root.pendingName = snapshotCard.name !== "" ? snapshotCard.name : qsTr("Version %1").arg(snapshotCard.version)
                                    deleteDialog.open()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ui.Dialog {
        id: renameDialog
        objectName: "snapshotRenameDialog"
        title: qsTr("Rename snapshot")
        width: Ui.Metrics.dialogCompactWidth

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md

            Ui.TextField {
                id: renameField
                objectName: "snapshotRenameField"
                Layout.fillWidth: true
                placeholderText: qsTr("Snapshot name")
                accessibleName: qsTr("Snapshot name")
                handleReturn: true
                onAccepted: renameConfirmBtn.click()
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Item { Layout.fillWidth: true }

                Ui.EditorButton {
                    text: qsTr("Cancel")
                    onClicked: renameDialog.close()
                }

                Ui.EditorButton {
                    id: renameConfirmBtn
                    objectName: "snapshotRenameConfirm"
                    variant: Ui.EditorButton.Primary
                    text: qsTr("Rename")
                    onClicked: {
                        if (root.pendingVersion >= 0) {
                            root.controller.requestRenameSnapshot(root.pendingVersion, renameField.text.trim())
                        }
                        renameDialog.close()
                    }
                }
            }
        }
    }

    Ui.Dialog {
        id: restoreDialog
        objectName: "snapshotRestoreDialog"
        title: qsTr("Restore snapshot?")
        width: Ui.Metrics.dialogCompactWidth

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Replace the current document with %1?").arg(root.pendingName)
                role: Ui.Typography.SansBody
                wrapMode: Text.Wrap
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Item { Layout.fillWidth: true }

                Ui.EditorButton {
                    text: qsTr("Cancel")
                    onClicked: restoreDialog.close()
                }

                Ui.EditorButton {
                    objectName: "snapshotRestoreConfirm"
                    variant: Ui.EditorButton.Primary
                    text: qsTr("Restore")
                    enabled: !root.controller.restoring
                    onClicked: {
                        if (root.pendingVersion >= 0) {
                            root.controller.requestRestoreSnapshot(root.pendingVersion)
                        }
                        restoreDialog.close()
                    }
                }
            }
        }
    }

    Ui.Dialog {
        id: deleteDialog
        objectName: "snapshotDeleteDialog"
        title: qsTr("Delete snapshot?")
        width: Ui.Metrics.dialogCompactWidth

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Permanently delete %1?").arg(root.pendingName)
                role: Ui.Typography.SansBody
                wrapMode: Text.Wrap
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Item { Layout.fillWidth: true }

                Ui.EditorButton {
                    text: qsTr("Cancel")
                    onClicked: deleteDialog.close()
                }

                Ui.EditorButton {
                    objectName: "snapshotDeleteConfirm"
                    variant: Ui.EditorButton.Destructive
                    text: qsTr("Delete")
                    onClicked: {
                        if (root.pendingVersion >= 0) {
                            root.controller.requestDeleteSnapshot(root.pendingVersion)
                        }
                        deleteDialog.close()
                    }
                }
            }
        }
    }
}
