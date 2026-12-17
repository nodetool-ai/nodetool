pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentSidePanel"

    required property DocumentController controller
    property Component chatPanel: null

    signal snapshotBlockSelected(string blockId)

    variant: Ui.Surface.Panel
    implicitWidth: Ui.Metrics.panelWidth

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.md

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.SegmentedControl {
                id: tabControl
                objectName: "sidePanelTabControl"
                variant: Ui.SegmentedControl.Tray
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Side panel tab")
                value: root.controller.sidePanelTab
                options: [
                    { label: qsTr("Chat"), value: "chat", objectName: "sidePanelTabChat" },
                    { label: qsTr("Structure"), value: "structure", objectName: "sidePanelTabStructure" }
                ]
                onValueCommitted: v => root.controller.setSidePanelTab(String(v))
            }

            Item { Layout.fillWidth: true }

            Ui.Toggle {
                id: directApplyToggle
                objectName: "documentDirectApplyToggle"
                text: qsTr("Direct apply")
                checked: root.controller.directApply
                accessibleName: qsTr("Direct apply edits")
                onCheckedChangedByUser: nextChecked => root.controller.setDirectApply(nextChecked)
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            // Keep chat panel mounted across tab switches so conversation state persists.
            Item {
                id: chatTabContainer
                objectName: "sidePanelChatContainer"
                anchors.fill: parent
                visible: root.controller.sidePanelTab === "chat"

                Loader {
                    id: chatLoader
                    objectName: "sidePanelChatLoader"
                    anchors.fill: parent
                    active: root.chatPanel !== null
                    sourceComponent: root.chatPanel
                }

                Ui.EmptyState {
                    objectName: "sidePanelChatEmpty"
                    anchors.centerIn: parent
                    visible: root.chatPanel === null
                    title: qsTr("Assistant chat")
                    message: qsTr("Connect a host chat panel to collaborate on this document.")
                    maxTextWidth: Math.max(Ui.Metrics.panelWidth - Ui.Metrics.xxl, Ui.Metrics.touch)
                }
            }

            DocumentOutlinePanel {
                id: outlinePanel
                anchors.fill: parent
                visible: root.controller.sidePanelTab === "structure"
                controller: root.controller
                onSnapshotBlockSelected: blockId => root.snapshotBlockSelected(blockId)
            }
        }
    }
}
