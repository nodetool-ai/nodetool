pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: root
    objectName: "shortcutsDialog"

    required property EditorController editor

    property string conflictWarning: ""

    title: qsTr("Keyboard Shortcuts")
    width: parent ? Math.min(Ui.Metrics.dialogWidth, parent.width - Ui.Metrics.xl) : Ui.Metrics.dialogWidth

    function applyShortcut(commandId: string, sequence: string): void {
        const trimmed = sequence.trim()
        if (trimmed.length > 0) {
            const conflictId = root.editor.commandRegistry.shortcutConflict(commandId, trimmed)
            if (conflictId.length > 0) {
                root.conflictWarning = qsTr("Shortcut '%1' conflicts with '%2'.").arg(trimmed).arg(conflictId)
                return
            }
        }
        root.conflictWarning = ""
        root.editor.commandRegistry.setShortcut(commandId, trimmed)
    }

    onOpened: {
        root.conflictWarning = ""
        root.editor.commandRegistry.filterText = ""
    }

    onClosed: {
        root.conflictWarning = ""
        root.editor.commandRegistry.filterText = ""
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.sm

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.TextField {
                objectName: "shortcutsSearchField"
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                leadingIcon: "search"
                clearable: true
                placeholderText: qsTr("Filter shortcuts...")
                accessibleName: qsTr("Filter keyboard shortcuts")
                value: root.editor.commandRegistry.filterText
                onValuePreviewed: v => root.editor.commandRegistry.filterText = v
                onValueCommitted: v => root.editor.commandRegistry.filterText = v
            }

            Ui.EditorButton {
                objectName: "resetAllShortcutsButton"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                iconName: "reset"
                text: qsTr("Reset all")
                onClicked: {
                    root.conflictWarning = ""
                    root.editor.commandRegistry.resetAllShortcuts()
                }
            }
        }

        Ui.Banner {
            objectName: "shortcutsConflictBanner"
            Layout.fillWidth: true
            visible: root.conflictWarning.length > 0
            status: Ui.Status.Warning
            message: root.conflictWarning
        }

        Item {
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.xxxl * 9

            ListView {
                id: shortcutList
                objectName: "shortcutsList"
                anchors.fill: parent
                clip: true
                reuseItems: true
                visible: root.editor.commandRegistry.count > 0
                model: root.editor.commandRegistry
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Rectangle {
                    id: rowItem
                    required property string commandId
                    required property string label
                    required property string category
                    required property string shortcut
                    required property string shortcutDisplay
                    required property bool isCustomized

                    objectName: "shortcutRow-" + commandId
                    width: shortcutList.width
                    implicitHeight: rowLayout.implicitHeight + Ui.Metrics.sm
                    height: implicitHeight
                    color: "transparent"

                    RowLayout {
                        id: rowLayout
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: Ui.Metrics.xs
                        anchors.rightMargin: Ui.Metrics.xs
                        spacing: Ui.Metrics.sm

                        Ui.Chip {
                            variant: Ui.Chip.Tone
                            text: rowItem.category
                        }

                        Ui.Text {
                            Layout.fillWidth: true
                            text: rowItem.label
                            role: Ui.Typography.SansLabel
                            tight: true
                            elide: Text.ElideRight
                        }

                        Ui.ShortcutHint {
                            visible: rowItem.shortcutDisplay.length > 0
                            text: rowItem.shortcutDisplay
                        }

                        Ui.TextField {
                            objectName: "shortcutInput-" + rowItem.commandId
                            Layout.preferredWidth: Ui.Metrics.xxxl * 4
                            density: Ui.EditorButton.Compact
                            value: rowItem.shortcut
                            placeholderText: qsTr("Unassigned")
                            accessibleName: qsTr("Shortcut for %1").arg(rowItem.label)
                            onValueCommitted: nextSeq => root.applyShortcut(rowItem.commandId, nextSeq)
                        }

                        Ui.ToolbarIconButton {
                            objectName: "shortcutReset-" + rowItem.commandId
                            iconName: "reset"
                            enabled: rowItem.isCustomized
                            accessibleName: qsTr("Reset shortcut for %1").arg(rowItem.label)
                            onClicked: {
                                root.conflictWarning = ""
                                root.editor.commandRegistry.resetShortcut(rowItem.commandId)
                            }
                        }
                    }

                    Ui.Separator {
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.bottom: parent.bottom
                    }
                }
            }

            Ui.EmptyState {
                anchors.centerIn: parent
                visible: root.editor.commandRegistry.count === 0
                title: qsTr("No matching shortcuts")
                message: qsTr("Clear the filter to see all editor commands.")
            }
        }

        RowLayout {
            Layout.fillWidth: true

            Item {
                Layout.fillWidth: true
            }

            Ui.EditorButton {
                objectName: "shortcutsCloseButton"
                variant: Ui.EditorButton.Primary
                density: Ui.EditorButton.Compact
                text: qsTr("Done")
                onClicked: root.close()
            }
        }
    }
}
