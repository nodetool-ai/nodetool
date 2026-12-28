pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentChangesBar"

    required property DocumentController controller
    property bool expanded: false

    visible: root.controller.hasChanges
    variant: Ui.Surface.Panel
    implicitHeight: changesColumn.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

    ColumnLayout {
        id: changesColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.sm
        spacing: Ui.Metrics.sm

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Icon {
                name: "info"
                size: Ui.Metrics.iconSm
                tone: Ui.Text.Info
            }

            Ui.Text {
                objectName: "changesBarSummary"
                Layout.fillWidth: true
                text: root.controller.changes.count === 1
                    ? qsTr("1 block updated")
                    : qsTr("%1 blocks updated").arg(root.controller.changes.count)
                role: Ui.Typography.SansLabel
                weight: Font.Medium
                tight: true
            }

            Ui.EditorButton {
                objectName: "changesExpandButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: root.expanded ? "unfoldLess" : "unfoldMore"
                text: root.expanded ? qsTr("Hide") : qsTr("Review")
                accessibleName: root.expanded ? qsTr("Hide block changes") : qsTr("Review block changes")
                onClicked: root.expanded = !root.expanded
            }

            Ui.EditorButton {
                objectName: "changesDismissAllButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                enabled: !root.controller.restoring
                text: qsTr("Dismiss all")
                accessibleName: qsTr("Dismiss all change marks")
                onClicked: root.controller.dismissAllChanges()
            }
        }

        ListView {
            id: changesList
            objectName: "changesListView"
            visible: root.expanded
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(Ui.Metrics.touch * 4, contentHeight)
            clip: true
            spacing: Ui.Metrics.xs
            boundsBehavior: Flickable.StopAtBounds
            model: root.controller.changes

            Ui.ScrollBar.vertical: Ui.ScrollBar {}

            delegate: Ui.Surface {
                id: changeCard
                required property int index
                required property string blockId
                required property string kind
                required property string label
                required property string summary

                readonly property string revertLabel:
                    kind === "inserted"
                        ? qsTr("Remove")
                        : (kind === "deleted" ? qsTr("Restore") : qsTr("Revert"))

                objectName: "changeRow_" + index
                width: changesList.width
                variant: Ui.Surface.Input
                implicitHeight: rowLayout.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

                RowLayout {
                    id: rowLayout
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.sm
                    spacing: Ui.Metrics.sm

                    Ui.Chip {
                        variant: Ui.Chip.Tone
                        tone: changeCard.kind === "deleted"
                            ? Ui.Text.Error
                            : (changeCard.kind === "inserted" ? Ui.Text.Success : Ui.Text.Info)
                        text: changeCard.summary
                    }

                    Ui.Text {
                        Layout.fillWidth: true
                        text: changeCard.label
                        role: Ui.Typography.SansCaption
                        elide: Text.ElideRight
                        tight: true
                    }

                    Ui.EditorButton {
                        objectName: "changeRevertButton_" + changeCard.index
                        density: Ui.EditorButton.Compact
                        variant: Ui.EditorButton.Default
                        enabled: !root.controller.restoring
                        text: changeCard.revertLabel
                        accessibleName: changeCard.revertLabel
                        onClicked: root.controller.revertChange(changeCard.blockId)
                    }

                    Ui.EditorButton {
                        objectName: "changeDismissButton_" + changeCard.index
                        density: Ui.EditorButton.Compact
                        variant: Ui.EditorButton.Flat
                        enabled: !root.controller.restoring
                        text: qsTr("Dismiss")
                        accessibleName: qsTr("Dismiss change mark")
                        onClicked: root.controller.dismissChange(changeCard.blockId)
                    }
                }
            }
        }
    }
}
