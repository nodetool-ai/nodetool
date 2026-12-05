pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentSnapshotViewer"

    required property DocumentController controller
    property Component mediaPlayer: null
    property Component timelineEmbed: null
    property Component shotEmbed: null
    property Component scriptEmbed: null
    property Component model3dEmbed: null

    variant: Ui.Surface.Canvas

    TextEdit {
        id: clipboardBuffer
        visible: false
    }

    function scrollToBlock(blockId: string): void {
        const row = root.controller.snapshotBlocks.rowOfBlockId(blockId)
        if (row >= 0) {
            snapshotCanvas.scrollToRow(row)
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Ui.Surface {
            Layout.fillWidth: true
            variant: Ui.Surface.Panel
            implicitHeight: headerRow.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

            RowLayout {
                id: headerRow
                anchors.fill: parent
                anchors.margins: Ui.Metrics.sm
                spacing: Ui.Metrics.sm

                Ui.Icon {
                    name: "history"
                    size: Ui.Metrics.iconSm
                    tone: Ui.Text.Secondary
                }

                Ui.Text {
                    objectName: "snapshotViewerTitle"
                    Layout.fillWidth: true
                    text: root.controller.selectedSnapshotVersion >= 0
                        ? qsTr("Snapshot v%1 (read-only)").arg(root.controller.selectedSnapshotVersion)
                        : qsTr("Select a snapshot")
                    role: Ui.Typography.SansLabel
                    weight: Font.Medium
                    elide: Text.ElideRight
                    tight: true
                }

                Ui.EditorButton {
                    objectName: "snapshotCopyMarkdownButton"
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Flat
                    iconName: "copy"
                    text: qsTr("Copy Markdown")
                    enabled: root.controller.selectedSnapshotVersion >= 0
                    accessibleName: qsTr("Copy snapshot Markdown")
                    onClicked: {
                        clipboardBuffer.text = root.controller.snapshots.selectedContent
                        clipboardBuffer.selectAll()
                        clipboardBuffer.copy()
                    }
                }
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        DocumentBlockCanvas {
            id: snapshotCanvas
            objectName: "snapshotBlockCanvas"
            Layout.fillWidth: true
            Layout.fillHeight: true
            controller: root.controller
            blocksModel: root.controller.snapshotBlocks
            readOnly: true
            zoom: root.controller.zoom
            paperTheme: root.controller.paperTheme
            mediaPlayer: root.mediaPlayer
            timelineEmbed: root.timelineEmbed
            shotEmbed: root.shotEmbed
            scriptEmbed: root.scriptEmbed
            model3dEmbed: root.model3dEmbed
        }
    }
}
