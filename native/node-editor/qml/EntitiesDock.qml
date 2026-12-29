pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Entities as Entities

// The Entities dock: hosts the shared NodeTool.Entities EntityPanel in the
// node editor's left dock area so users can browse, search, filter, create,
// edit, and remove project entities alongside workflows and storyboards.
Ui.Surface {
    id: root
    variant: Ui.Surface.Panel
    objectName: "entitiesDock"
    required property PanelLayout panels
    required property Entities.EntitySource library

    signal entitiesEdited()

    function editEntity(assetId: string): void {
        entitiesPanel.editEntity(assetId)
    }
    function useAsEntity(assetId: string): void {
        entitiesPanel.useAsEntity(assetId)
    }
    function resetForDocument(): void {
        entitiesPanel.resetForDocument()
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.none

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.sm
            Layout.topMargin: Ui.Metrics.xs
            Layout.bottomMargin: Ui.Metrics.xs
            spacing: Ui.Metrics.xs
            Ui.Text {
                Layout.fillWidth: true
                text: "Cast & References"
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            Ui.ToolbarIconButton {
                objectName: "entities-close"
                iconName: "close"
                text: "Close entities panel"
                onClicked: root.panels.toggleEntities()
            }
        }
        Ui.Separator { Layout.fillWidth: true }
        Entities.EntityPanel {
            id: entitiesPanel
            objectName: "nodeEditorEntitiesPanel"
            Layout.fillWidth: true
            Layout.fillHeight: true
            library: root.library
            onEntitiesEdited: root.entitiesEdited()
        }
    }
}
