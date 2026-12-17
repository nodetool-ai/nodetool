pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentTableBlock_" + root.blockRow

    required property DocumentController controller
    required property MarkdownBlockModel blocks
    required property int blockRow
    required property string blockId
    required property string sourceText
    required property int tableRowCount
    required property int tableColumnCount
    property bool readOnly: false

    // Undo/Redo always act on the document history. A pending field draft is
    // committed first, so it becomes the step that Undo reverts.
    function routeHistoryKey(event, field): void {
        const redo = event.matches(StandardKey.Redo)
        if (!redo && !event.matches(StandardKey.Undo)) {
            return
        }
        if (field && field.editing) {
            field.finishEdit()
        }
        if (redo) {
            root.redoDocument()
        } else {
            root.undoDocument()
        }
        event.accepted = true
    }

    function undoDocument(): void {
        if (root.controller.canUndo) root.controller.undo()
    }

    function redoDocument(): void {
        if (root.controller.canRedo) root.controller.redo()
    }

    variant: Ui.Surface.Panel
    implicitHeight: tableColumn.implicitHeight + Ui.Metrics.md + Ui.Metrics.md

    ColumnLayout {
        id: tableColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        RowLayout {
            visible: !root.readOnly
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                text: qsTr("Table (%1x%2)").arg(root.tableRowCount).arg(root.tableColumnCount)
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "tableAddRow_" + root.blockRow
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "add"
                text: qsTr("Row")
                accessibleName: qsTr("Add table row")
                onClicked: {
                    root.controller.setActiveBlock(root.blockRow)
                    root.blocks.addTableRow(root.blockRow)
                }
            }

            Ui.EditorButton {
                objectName: "tableRemoveRow_" + root.blockRow
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "remove"
                text: qsTr("Row")
                enabled: root.tableRowCount > 2
                accessibleName: qsTr("Remove last table row")
                onClicked: {
                    root.controller.setActiveBlock(root.blockRow)
                    root.blocks.removeTableRow(root.blockRow, root.tableRowCount - 1)
                }
            }

            Ui.EditorButton {
                objectName: "tableAddCol_" + root.blockRow
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "add"
                text: qsTr("Col")
                accessibleName: qsTr("Add table column")
                onClicked: {
                    root.controller.setActiveBlock(root.blockRow)
                    root.blocks.addTableColumn(root.blockRow)
                }
            }

            Ui.EditorButton {
                objectName: "tableRemoveCol_" + root.blockRow
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "remove"
                text: qsTr("Col")
                enabled: root.tableColumnCount > 1
                accessibleName: qsTr("Remove last table column")
                onClicked: {
                    root.controller.setActiveBlock(root.blockRow)
                    root.blocks.removeTableColumn(root.blockRow, root.tableColumnCount - 1)
                }
            }
        }

        Column {
            id: gridRows
            Layout.fillWidth: true
            spacing: Ui.Metrics.micro

            Repeater {
                model: root.tableRowCount
                delegate: RowLayout {
                    id: gridRow
                    required property int index
                    readonly property int rowIdx: index
                    width: gridRows.width
                    spacing: Ui.Metrics.micro

                    Repeater {
                        model: root.tableColumnCount
                        delegate: Rectangle {
                            id: cellFrame
                            required property int index
                            readonly property int colIdx: index
                            Layout.fillWidth: true
                            implicitHeight: cellField.implicitHeight + Ui.Metrics.xs + Ui.Metrics.xs
                            color: gridRow.rowIdx === 0 ? Ui.Theme.surfaceOverlay : Ui.Theme.surfaceInput
                            border.width: Ui.Metrics.border
                            border.color: Ui.Theme.borderSubtle
                            radius: Ui.Metrics.micro

                            Ui.TextField {
                                id: cellField
                                objectName: "tableCell_" + root.blockRow + "_" + gridRow.rowIdx + "_" + cellFrame.colIdx
                                anchors.fill: parent
                                anchors.margins: Ui.Metrics.micro
                                variant: Ui.TextField.Node
                                density: Ui.EditorButton.Compact
                                readOnly: root.readOnly
                                role: gridRow.rowIdx === 0 ? Ui.Typography.SansLabel : Ui.Typography.SansBody
                                value: root.sourceText.length >= 0
                                    ? root.blocks.tableCell(root.blockRow, gridRow.rowIdx, cellFrame.colIdx)
                                    : ""
                                accessibleName: qsTr("Table row %1 column %2")
                                    .arg(gridRow.rowIdx + 1)
                                    .arg(cellFrame.colIdx + 1)
                                Keys.onPressed: event => root.routeHistoryKey(event, cellField)
                                onActiveFocusChanged: {
                                    if (activeFocus && !root.readOnly) {
                                        root.controller.setActiveBlock(root.blockRow)
                                    }
                                }
                                onValueCommitted: nextVal => {
                                    if (!root.readOnly) {
                                        root.blocks.setTableCell(
                                            root.blockRow,
                                            gridRow.rowIdx,
                                            cellFrame.colIdx,
                                            nextVal)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
