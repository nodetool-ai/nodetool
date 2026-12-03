pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

ColumnLayout {
    id: root
    objectName: "collisionMatrixEditor"

    required property EditorController editor

    property bool showAllLayers: false
    property int matrixVersion: 0

    readonly property int visibleLayerCount: {
        const total = root.editor.collisionLayerNames.length
        return root.showAllLayers ? total : Math.min(8, total)
    }

    function layerLabel(idx: int): string {
        const names = root.editor.collisionLayerNames
        if (idx < 0 || idx >= names.length) {
            return String(idx)
        }
        return names[idx]
    }

    function bitEnabled(rowIndex: int, colIndex: int): bool {
        root.editor.revision
        root.matrixVersion
        return root.editor.collisionMaskBit(rowIndex, colIndex)
    }

    spacing: Ui.Metrics.sm

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs

        Ui.Text {
            Layout.fillWidth: true
            text: qsTr("Collision Matrix")
            role: Ui.Typography.SansLabel
            weight: Font.DemiBold
            tight: true
        }

        Ui.EditorButton {
            objectName: "collisionMatrixExpandButton"
            visible: root.editor.collisionLayerNames.length > 8
            variant: Ui.EditorButton.Flat
            density: Ui.EditorButton.Compact
            text: root.showAllLayers ? qsTr("Top 8") : qsTr("All 16")
            onClicked: root.showAllLayers = !root.showAllLayers
        }
    }

    Ui.ScrollArea {
        Layout.fillWidth: true
        Layout.preferredHeight: Math.min(Ui.Metrics.xxxl * 10, matrixColumn.implicitHeight + Ui.Metrics.sm)
        contentWidth: matrixColumn.implicitWidth

        Column {
            id: matrixColumn
            spacing: Ui.Metrics.micro

            Row {
                spacing: Ui.Metrics.micro

                Item {
                    width: Ui.Metrics.xxxl * 3
                    height: Ui.Metrics.small
                }

                Repeater {
                    model: root.visibleLayerCount

                    delegate: Ui.Text {
                        required property int index
                        width: Ui.Metrics.small
                        height: Ui.Metrics.small
                        horizontalAlignment: Text.AlignHCenter
                        verticalAlignment: Text.AlignVCenter
                        text: String(index)
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Secondary
                        tight: true
                    }
                }
            }

            Repeater {
                model: root.visibleLayerCount

                delegate: Row {
                    id: matrixRow
                    required property int index
                    readonly property int rowIndex: index
                    spacing: Ui.Metrics.micro

                    Ui.Text {
                        width: Ui.Metrics.xxxl * 3
                        height: Ui.Metrics.small
                        verticalAlignment: Text.AlignVCenter
                        text: qsTr("%1 · %2").arg(matrixRow.rowIndex).arg(root.layerLabel(matrixRow.rowIndex))
                        role: Ui.Typography.SansCaption
                        tone: Ui.Text.Secondary
                        elide: Text.ElideRight
                        tight: true
                    }

                    Repeater {
                        model: root.visibleLayerCount

                        delegate: Item {
                            id: cellItem
                            required property int index
                            readonly property int colIndex: index
                            readonly property bool activeCell: colIndex >= matrixRow.rowIndex
                            readonly property bool checked: activeCell && root.bitEnabled(matrixRow.rowIndex, colIndex)

                            width: Ui.Metrics.small
                            height: Ui.Metrics.small

                            Ui.EditorButton {
                                objectName: "collisionBit-" + matrixRow.rowIndex + "-" + cellItem.colIndex
                                visible: cellItem.activeCell
                                anchors.fill: parent
                                density: Ui.EditorButton.Compact
                                variant: cellItem.checked ? Ui.EditorButton.Primary : Ui.EditorButton.Default
                                iconName: cellItem.checked ? "check" : ""
                                iconSize: Ui.Metrics.iconXs
                                accessibleName: qsTr("%1 with %2")
                                    .arg(root.layerLabel(matrixRow.rowIndex))
                                    .arg(root.layerLabel(cellItem.colIndex))
                                onClicked: {
                                    if (root.editor.setCollisionMaskBit(matrixRow.rowIndex, cellItem.colIndex, !cellItem.checked)) {
                                        root.matrixVersion += 1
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
