pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "logPanel"
    clip: true

    // The log model to show. The host owns it.
    required property LogModel model
    // Formats of the sequence column. %1 is the sequence, or the first and %2 the
    // last sequence of a repeated entry. Pass translated text, such as qsTr("T%1")
    // for ticks. A negative sequence hides the column.
    property string sequenceFormat: "%1"
    property string sequenceRangeFormat: "%1–%2"
    // Accessible name of the target button. %1 is the target label.
    property string targetAccessibleFormat: qsTr("Open %1")
    property string searchAccessibleName: qsTr("Filter log messages")
    property string clearAccessibleName: qsTr("Clear stored log entries")
    property string emptyTitle: qsTr("Log is clean")
    property string emptyMessage: qsTr("Log messages appear here.")
    property string filteredMessage: qsTr("No messages match the current filters.")

    // Emitted when the user activates the target of an entry.
    signal entryActivated(string targetId)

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
                objectName: "logSearchField"
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                leadingIcon: "search"
                clearable: true
                placeholderText: qsTr("Filter messages...")
                accessibleName: root.searchAccessibleName
                value: root.model.searchText
                onValuePreviewed: v => root.model.searchText = v
                onValueCommitted: v => root.model.searchText = v
            }

            Ui.EditorButton {
                objectName: "logFilterErrors"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                highlighted: root.model.showErrors
                iconName: "error"
                text: qsTr("Errors (%1)").arg(root.model.errorCount)
                accessibleName: qsTr("Toggle error messages")
                onClicked: root.model.showErrors = !root.model.showErrors
            }

            Ui.EditorButton {
                objectName: "logFilterWarnings"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                highlighted: root.model.showWarnings
                iconName: "warning"
                text: qsTr("Warnings (%1)").arg(root.model.warningCount)
                accessibleName: qsTr("Toggle warning messages")
                onClicked: root.model.showWarnings = !root.model.showWarnings
            }

            Ui.EditorButton {
                objectName: "logFilterLogs"
                variant: Ui.EditorButton.Outlined
                density: Ui.EditorButton.Compact
                highlighted: root.model.showLogs
                iconName: "info"
                text: qsTr("Logs (%1)").arg(root.model.logCount)
                accessibleName: qsTr("Toggle log messages")
                onClicked: root.model.showLogs = !root.model.showLogs
            }

            Ui.EditorButton {
                objectName: "logClearButton"
                variant: Ui.EditorButton.Flat
                density: Ui.EditorButton.Compact
                iconName: "deleteOutline"
                text: qsTr("Clear")
                accessibleName: root.clearAccessibleName
                onClicked: root.model.clearStored()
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
                objectName: "logList"
                anchors.fill: parent
                clip: true
                reuseItems: true
                visible: root.model.count > 0
                model: root.model
                ScrollBar.vertical: Ui.ScrollBar {}

                delegate: Rectangle {
                    id: logRow
                    required property int entryId
                    required property string level
                    required property string source
                    required property string message
                    required property string targetId
                    required property string targetLabel
                    required property real firstSequence
                    required property real lastSequence
                    required property int repeatCount

                    objectName: "logEntry-" + entryId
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
                            visible: logRow.firstSequence >= 0
                            text: logRow.firstSequence === logRow.lastSequence
                                ? root.sequenceFormat.arg(Math.round(logRow.firstSequence))
                                : root.sequenceRangeFormat.arg(Math.round(logRow.firstSequence)).arg(Math.round(logRow.lastSequence))
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.Secondary
                            tight: true
                        }

                        Ui.EditorButton {
                            objectName: "logEntryTarget"
                            visible: logRow.targetLabel.length > 0
                            variant: Ui.EditorButton.Flat
                            density: Ui.EditorButton.Compact
                            text: logRow.targetLabel
                            accessibleName: root.targetAccessibleFormat.arg(text)
                            onClicked: root.entryActivated(logRow.targetId)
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
                visible: root.model.count === 0
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
                title: root.emptyTitle
                message: root.model.totalCount > 0
                    ? root.filteredMessage
                    : root.emptyMessage
            }
        }
    }
}
