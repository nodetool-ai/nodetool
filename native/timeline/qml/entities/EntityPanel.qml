// nt-panel: slot=left id=entities order=37 title="Entities"
import QtQuick
import NodeTool.Timeline
import NodeTool.Entities as Entities
import "../assets/AssetContext.js" as Context

// The shared NodeTool.Entities panel over the timeline's server entities, with
// the timeline's AI picture dialog and writing assistant.
Entities.EntityPanel {
    id: panel
    objectName: "timelineEntitiesPanel"
    property Item hostEditor: null
    library: store
    assist: assistService
    referenceComponent: Component { EntityReferenceDialog {} }
    assistComponent: Component { EntityAssistPopover {} }
    EntityLibrary { id: store }
    EntityAssist { id: assistService; objectName: "entityAssist" }
    // Asks the Library to reload, so its menu names the right action after an entity is saved or removed.
    onEntitiesEdited: {
        const host = Context.editorFor(panel)
        if (host && host.refreshLibrary) host.refreshLibrary()
    }
    onParentChanged: panel.hostEditor = Context.editorFor(panel)
    Component.onCompleted: Qt.callLater(() => { panel.hostEditor = Context.editorFor(panel) })
    Connections {
        target: panel.hostEditor ? panel.hostEditor.timeline : null
        function onDocumentReplaced() { panel.resetForDocument() }
    }
}
