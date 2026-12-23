// nt-panel: slot=left id=script order=35 title="Scripts"
import QtQuick
import NodeTool.Timeline
import NodeTool.Storyboard
import NodeTool.Script
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineScriptPanel"
    property var timeline: null
    function openResource(id) { editor.openResource(id, "scripts") }
    AssistController { id: documents; timeline: panel.timeline; documentOnly: true; linkedResourcesActive: panel.visible }
    AssistController { id: picker; timeline: panel.timeline; documentOnly: true; linkedResourcesActive: panel.visible }
    StoryWorkspace { id: drafts; objectName: "scriptDrafts"; controller: documents }
    AssetBrowser { id: media; timeline: panel.timeline }
    StoryWorkspaceEditor {
        id: editor
        anchors.fill: parent
        visible: !drafts.serviceMode
        controller: documents
        workspace: drafts
        mediaBrowser: media
        picker: picker
        fixedKind: "scripts"
        onLinkedResourceRequested: (kind, id) => {
            const host = Context.editorFor(panel)
            if (host) host.openStoryResource(kind, id)
        }
    }
    Loader {
        anchors.fill: parent
        active: drafts.serviceMode
        sourceComponent: ScriptDocumentEditor { controller: documents; suppliedWorkspace: drafts }
    }
    Component.onCompleted: Qt.callLater(() => {
        const host = Context.editorFor(panel)
        if (host) panel.timeline = host.timeline
        if (panel.timeline) editor.loadLinked()
    })
}
