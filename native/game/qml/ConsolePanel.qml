pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "consolePanel"
    clip: true

    required property EditorController editor

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            Ui.TextField {
                objectName: "consoleSearchField"
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                leadingIcon: "search"
                clearable: true
                placeholderText: qsTr("Filter messages...")
                accessibleName: qsTr("Filter console messages")
                value: root.editor.consoleLogModel.searchText
                onValuePreviewed: v => root.editor.consoleLogModel.searchText = v
                onValueCommitted: v => root.editor.consoleLogModel.searchText = v
            }

            Ui.EditorButton {
                objectName: "consoleFilterErrors"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                highlighted: root.editor.consoleLogModel.showErrors
                iconName: "error"
                text: qsTr("Errors (%1)").arg(root.editor.consoleLogModel.errorCount)
                accessibleName: qsTr("Toggle error messages")
                onClicked: root.editor.consoleLogModel.showErrors = !root.editor.consoleLogModel.showErrors
            }

            Ui.EditorButton {
                objectName: "consoleFilterWarnings"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                highlighted: root.editor.consoleLogModel.showWarnings
                iconName: "warning"
                text: qsTr("Warnings (%1)").arg(root.editor.consoleLogModel.warningCount)
                accessibleName: qsTr("Toggle warning messages")
                onClicked: root.editor.consoleLogModel.showWarnings = !root.editor.consoleLogModel.showWarnings
            }

            Ui.EditorButton {
                objectName: "consoleFilterLogs"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                highlighted: root.editor.consoleLogModel.showLogs
                iconName: "info"
                text: qsTr("Logs (%1)").arg(root.editor.consoleLogModel.logCount)
                accessibleName: qsTr("Toggle log messages")
                onClicked: root.editor.consoleLogModel.showLogs = !root.editor.consoleLogModel.showLogs
            }

            Ui.EditorButton {
                objectName: "consoleClearButton"
                variant: Ui.EditorButton.Flat
                density: Ui.EditorButton.Compact
                iconName: "deleteOutline"
                text: qsTr("Clear")
                accessibleName: qsTr("Clear runtime console logs")
                onClicked: root.editor.consoleLogModel.clearStored()
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            ListView {
                id: logListView
                objectName: "consoleLogList"
                anchors.fill: parent
                clip: true
                reuseItems: true
                visible: root.editor.consoleLogModel.count > 0
                model: root.editor.consoleLogModel
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Rectangle {
                    id: logRow
                    required property int entryId
                    required property string level
                    required property string source
                    required property string message
                    required property string sceneId
                    required property string entityId
                    required property string entityName
                    required property real firstTick
                    required property real lastTick
                    required property int repeatCount

                    objectName: "consoleEntry-" + entryId
                    width: logListView.width
                    implicitHeight: rowContent.implicitHeight + Ui.Metrics.sm
                    height: implicitHeight
                    color: level === "error"
                        ? Ui.Theme.statusErrorSurface
                        : level === "warning"
                            ? Ui.Theme.statusWarningSurface
                            : "transparent"

                    RowLayout {
                        id: rowContent
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: Ui.Metrics.md
                        anchors.rightMargin: Ui.Metrics.md
                        spacing: Ui.Metrics.sm

                        Ui.Icon {
                            name: logRow.level === "error"
                                ? "error"
                                : logRow.level === "warning"
                                    ? "warning"
                                    : "info"
                            size: Ui.Metrics.iconXs
                            tone: logRow.level === "error"
                                ? Ui.Text.Error
                                : logRow.level === "warning"
                                    ? Ui.Text.Warning
                                    : Ui.Text.Info
                        }

                        Ui.Chip {
                            variant: Ui.Chip.Tone
                            text: logRow.source
                        }

                        Ui.Text {
                            Layout.fillWidth: true
                            text: logRow.message
                            role: Ui.Typography.MonoCaption
                            wrapMode: Text.WordWrap
                        }

                        Ui.Chip {
                            visible: logRow.repeatCount > 1
                            variant: Ui.Chip.Tone
                            tone: logRow.level === "error"
                                ? Ui.Text.Error
                                : logRow.level === "warning"
                                    ? Ui.Text.Warning
                                    : Ui.Text.Secondary
                            text: qsTr("×%1").arg(logRow.repeatCount)
                        }

                        Ui.Text {
                            visible: logRow.firstTick >= 0
                            text: logRow.firstTick === logRow.lastTick
                                ? qsTr("T%1").arg(Math.round(logRow.firstTick))
                                : qsTr("T%1–%2").arg(Math.round(logRow.firstTick)).arg(Math.round(logRow.lastTick))
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            tight: true
                        }

                        Ui.EditorButton {
                            visible: logRow.entityId.length > 0
                            variant: Ui.EditorButton.Flat
                            density: Ui.EditorButton.Compact
                            text: logRow.entityName.length > 0 ? logRow.entityName : logRow.entityId
                            accessibleName: qsTr("Select entity %1").arg(text)
                            onClicked: root.editor.jumpToEntity(logRow.sceneId, logRow.entityId)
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
                visible: root.editor.consoleLogModel.count === 0
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
                title: qsTr("Console is clean")
                message: root.editor.consoleLogModel.totalCount > 0
                    ? qsTr("No messages match the current filters.")
                    : qsTr("Validation diagnostics and runtime script logs appear here.")
            }
        }
    }
}
