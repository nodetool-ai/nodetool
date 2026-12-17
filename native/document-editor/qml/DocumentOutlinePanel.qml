pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "documentOutlinePanel"

    required property DocumentController controller
    property string outlineSource: "document"

    signal snapshotBlockSelected(string blockId)

    readonly property DocumentOutlineModel activeModel:
        root.controller.snapshotsMode && root.outlineSource === "snapshot"
            ? root.controller.snapshotOutline
            : root.controller.outline

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.sm

        Ui.SegmentedControl {
            id: sourceSwitch
            objectName: "outlineSourceSwitch"
            visible: root.controller.snapshotsMode
            Layout.fillWidth: true
            variant: Ui.SegmentedControl.Tray
            density: Ui.EditorButton.Compact
            accessibleName: qsTr("Outline source")
            value: root.outlineSource
            options: [
                { label: qsTr("Document"), value: "document", objectName: "outlineSourceDocument" },
                { label: qsTr("Snapshot"), value: "snapshot", objectName: "outlineSourceSnapshot" }
            ]
            onValueCommitted: v => { root.outlineSource = String(v) }
        }

        Ui.EmptyState {
            objectName: "documentOutlineEmpty"
            visible: root.activeModel.count === 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            title: qsTr("No headings")
            message: qsTr("Add headings to navigate the document structure.")
            maxTextWidth: Math.max(Ui.Metrics.panelWidth - Ui.Metrics.xxl, Ui.Metrics.touch)
        }

        ListView {
            id: outlineList
            objectName: "documentOutlineList"
            visible: root.activeModel.count > 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            spacing: Ui.Metrics.micro
            boundsBehavior: Flickable.StopAtBounds
            model: root.activeModel

            Ui.ScrollBar.vertical: Ui.ScrollBar {}

            delegate: Item {
                id: outlineItem
                required property int index
                required property string blockId
                required property int blockRow
                required property int level
                required property int displayDepth
                required property string text
                required property bool active
                readonly property bool isTopHeading: level === 1

                width: outlineList.width
                height: outlineRow.implicitHeight

                Ui.ListRow {
                    id: outlineRow
                    objectName: "outlineRow_" + outlineItem.index
                    anchors.left: parent.left
                    anchors.right: parent.right
                    active: outlineItem.active
                    accessibleName: qsTr("Heading %1: %2").arg(outlineItem.level).arg(outlineItem.text)

                    onClicked: {
                        if (root.controller.snapshotsMode && root.outlineSource === "snapshot") {
                            root.snapshotBlockSelected(outlineItem.blockId)
                        } else {
                            if (root.controller.viewMode !== "formatted") {
                                root.controller.setViewMode("formatted")
                            }
                            root.controller.scrollToBlock(outlineItem.blockId)
                        }
                    }

                    RowLayout {
                        width: parent.width
                        spacing: Ui.Metrics.xs

                        Item {
                            Layout.preferredWidth: Math.max(0, (outlineItem.displayDepth - 1)) * Ui.Metrics.md
                            Layout.preferredHeight: Ui.Metrics.micro
                        }

                        Ui.Text {
                            Layout.fillWidth: true
                            text: outlineItem.text
                            role: outlineItem.level <= 2 ? Ui.Typography.SansLabel : Ui.Typography.SansCaption
                            weight: outlineItem.active ? Font.DemiBold : (outlineItem.isTopHeading ? Font.Medium : Font.Normal)
                            tone: outlineItem.active ? Ui.Text.Primary : Ui.Text.Secondary
                            elide: Text.ElideRight
                            tight: true
                        }
                    }
                }
            }
        }
    }
}
