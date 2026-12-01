pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: root
    objectName: "commandPaletteDialog"

    required property EditorController editor

    signal commandTriggered(string commandId)

    title: qsTr("Command Palette")
    width: parent ? Math.min(Ui.Metrics.dialogWidth, parent.width - Ui.Metrics.xl) : Ui.Metrics.dialogWidth

    function activateCurrent(): void {
        const model = root.editor.commandRegistry
        if (model.count <= 0) {
            return
        }
        const row = Math.max(0, Math.min(model.count - 1, commandList.currentIndex))
        const cmdId = String(model.data(model.index(row, 0), GameCommandRegistry.CommandIdRole))
        if (cmdId.length > 0) {
            root.activateCommand(cmdId)
        }
    }

    function activateCommand(commandId: string): void {
        root.close()
        root.commandTriggered(commandId)
    }

    onOpened: {
        root.editor.commandRegistry.filterText = ""
        commandList.currentIndex = 0
        searchField.forceActiveFocus()
    }

    onClosed: {
        root.editor.commandRegistry.filterText = ""
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.sm

        Ui.TextField {
            id: searchField
            objectName: "commandPaletteSearchField"
            Layout.fillWidth: true
            leadingIcon: "search"
            clearable: true
            handleReturn: false
            placeholderText: qsTr("Type a command or shortcut...")
            accessibleName: qsTr("Search commands")
            value: root.editor.commandRegistry.filterText
            onValuePreviewed: v => {
                root.editor.commandRegistry.filterText = v
                commandList.currentIndex = 0
            }
            onValueCommitted: v => {
                root.editor.commandRegistry.filterText = v
            }
            Keys.onDownPressed: event => {
                if (root.editor.commandRegistry.count > 0) {
                    commandList.currentIndex = Math.min(
                        root.editor.commandRegistry.count - 1,
                        commandList.currentIndex + 1)
                    commandList.positionViewAtIndex(commandList.currentIndex, ListView.Contain)
                }
                event.accepted = true
            }
            Keys.onUpPressed: event => {
                if (root.editor.commandRegistry.count > 0) {
                    commandList.currentIndex = Math.max(0, commandList.currentIndex - 1)
                    commandList.positionViewAtIndex(commandList.currentIndex, ListView.Contain)
                }
                event.accepted = true
            }
            Keys.onReturnPressed: event => {
                root.activateCurrent()
                event.accepted = true
            }
            Keys.onEnterPressed: event => {
                root.activateCurrent()
                event.accepted = true
            }
        }

        Item {
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.xxxl * 9

            ListView {
                id: commandList
                objectName: "commandPaletteList"
                anchors.fill: parent
                clip: true
                reuseItems: true
                visible: root.editor.commandRegistry.count > 0
                model: root.editor.commandRegistry
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Ui.ListRow {
                    id: cmdRow
                    required property int index
                    required property string commandId
                    required property string label
                    required property string category
                    required property string shortcutDisplay

                    objectName: "commandRow-" + commandId
                    width: commandList.width
                    height: Math.max(Ui.Metrics.comfortable, cmdRowContent.implicitHeight + Ui.Metrics.sm)
                    flat: true
                    active: index === commandList.currentIndex
                    accessibleName: label
                    onClicked: root.activateCommand(commandId)

                    RowLayout {
                        id: cmdRowContent
                        anchors.fill: parent
                        anchors.leftMargin: Ui.Metrics.md
                        anchors.rightMargin: Ui.Metrics.md
                        spacing: Ui.Metrics.sm

                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Ui.Metrics.micro

                            Ui.Text {
                                Layout.fillWidth: true
                                text: cmdRow.label
                                role: Ui.Typography.SansLabel
                                weight: cmdRow.active ? Font.DemiBold : Font.Normal
                                tight: true
                                elide: Text.ElideRight
                            }

                            Ui.Text {
                                Layout.fillWidth: true
                                text: cmdRow.category
                                role: Ui.Typography.SansCaption
                                tone: Ui.Text.Secondary
                                tight: true
                            }
                        }

                        Ui.ShortcutHint {
                            visible: cmdRow.shortcutDisplay.length > 0
                            text: cmdRow.shortcutDisplay
                        }
                    }
                }
            }

            Ui.EmptyState {
                anchors.centerIn: parent
                visible: root.editor.commandRegistry.count === 0
                title: qsTr("No matching commands")
                message: qsTr("Try a different search term.")
            }
        }
    }
}
