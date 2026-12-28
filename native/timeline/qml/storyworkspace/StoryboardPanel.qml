// nt-panel: slot=left id=storyboard order=36 title="Storyboards"
import QtQuick
import NodeTool.Timeline
import NodeTool.Storyboard
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineStoryboardPanel"
    property var timeline: null
    property ProjectFolderState projectFolder: null
    function openResource(id) { editor.openResource(id, "storyboards") }
    onVisibleChanged: if (visible) Qt.callLater(() => {
        if (panel.visible && panel.timeline && editor.unlinked) editor.loadLinked()
    })
    AssistController { id: documents; timeline: panel.timeline; documentOnly: true; linkedResourcesActive: panel.visible }
    AssistController { id: picker; timeline: panel.timeline; documentOnly: true; linkedResourcesActive: panel.visible }
    StoryWorkspace { id: drafts; objectName: "storyboardDrafts"; controller: documents }
    AssetBrowser { id: media; timeline: panel.timeline }
    EntityLibrary {
        id: entityLibrary
        onSaved: {
            const host = Context.editorFor(panel)
            if (host && host.refreshLibrary) host.refreshLibrary()
        }
    }
    Connections {
        target: panel.timeline
        function onDocumentReplaced() { entityLibrary.resetForDocument(panel.visible) }
    }
    TimelineFileDrop { id: fileDrop; folder: panel.projectFolder }
    StoryWorkspaceEditor {
        id: editor
        anchors.fill: parent
        controller: documents
        workspace: drafts
        mediaBrowser: media
        entitySource: entityLibrary
        fileDrop: fileDrop
        picker: picker
        fixedKind: "storyboards"
        onLinkedResourceRequested: (kind, id) => {
            const host = Context.editorFor(panel)
            if (host) host.openStoryResource(kind, id)
        }
    }
    Component.onCompleted: Qt.callLater(() => {
        const host = Context.editorFor(panel)
        if (host) {
            panel.timeline = host.timeline
            panel.projectFolder = Qt.binding(() => host.projectFolder || null)
        }
        if (panel.timeline) editor.loadLinked()
    })
}
