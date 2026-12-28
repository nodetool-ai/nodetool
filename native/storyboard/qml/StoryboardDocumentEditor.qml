pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.UiPrimitives as Ui
import NodeTool.Storyboard

// One storyboard in a document tab of a host app. The host supplies the
// controller (see StoryWorkspace.h), and may inject a render controller
// (renders), media thumbnail/entity resolver (mediaBrowser), and video
// clipPlayer. Standalone/test hosts that omit renders get a clean fallback
// instead of crashing.
Ui.Surface {
    id: editor
    variant: Ui.Surface.Canvas
    objectName: "storyboardDocumentEditor"
    required property var controller
    property QtObject renders: null
    property QtObject mediaBrowser: null
    property QtObject entitySource: null
    property Component clipPlayer: null
    property string selectedShotId: ""
    readonly property alias workspace: drafts
    readonly property QtObject activeRenders: editor.renders || fallbackRenders
    readonly property bool hasPendingEdits: (shotEditorLoader.item ? Boolean(shotEditorLoader.item.dirty) : false)
        || drafts.hasPendingTextDraft

    signal entityRequested(string entityId)
    signal createEntityRequested()
    signal scriptRequested(string scriptId, string lineId)

    function openDocumentService(port: int, token: string): bool {
        return drafts.openDocumentService(port, token)
    }
    function commitPendingEdits(): bool {
        if (shotEditorLoader.item && shotEditorLoader.item.dirty) {
            return Boolean(shotEditorLoader.item.commit())
        }
        return false
    }
    function savePendingEdits(): bool {
        if (shotEditorLoader.item && shotEditorLoader.item.dirty) {
            if (!shotEditorLoader.item.commit()) {
                return false
            }
        }
        if (drafts.textDraft && drafts.textDraft.dirty) {
            if (drafts.textDraft.canRetrySave) {
                return Boolean(drafts.textDraft.retrySave())
            }
            if (drafts.textDraft.canApply) {
                return Boolean(drafts.textDraft.apply())
            }
            return false
        }
        return Boolean(drafts.save())
    }

    StoryWorkspace {
        id: drafts
        objectName: "storyboardDrafts"
        controller: editor.controller
    }

    QtObject {
        id: fallbackRenders
        property bool busy: false
        property string state: ""
        property string error: ""
        property int activeRenderCount: 0
        property int queuedRenderCount: 0
        function render() {
            error = "Connect to a server or start the local daemon to render shots."
            state = "failed"
        }
        function accept() {
            error = "Connect to a server or start the local daemon to select a shot take."
            state = "failed"
        }
        function isShotRendering() { return false }
        function cancelShotRender() { cancel() }
        function cancel() {
            state = "cancelled"
        }
        function prompt() { return "" }
    }

    StoryboardBoard {
        id: boardView
        anchors.fill: parent
        visible: editor.selectedShotId === ""
        workspace: drafts
        controller: editor.controller
        renders: editor.activeRenders
        mediaBrowser: editor.mediaBrowser
        entitySource: editor.entitySource
        clipPlayer: editor.clipPlayer
        onEditShotRequested: shotId => editor.selectedShotId = shotId
        onEntityRequested: entityId => editor.entityRequested(entityId)
        onCreateEntityRequested: editor.createEntityRequested()
        onScriptRequested: scriptId => editor.scriptRequested(scriptId, "")
    }

    Component {
        id: shotEditorComponent
        ShotEditor {
            workspace: drafts
            controller: editor.controller
            renders: editor.activeRenders
            mediaBrowser: editor.mediaBrowser
            entitySource: editor.entitySource
            clipPlayer: editor.clipPlayer
            shotId: editor.selectedShotId
            onCloseRequested: editor.selectedShotId = ""
            onShotChangeRequested: nextId => editor.selectedShotId = nextId
            onCreateEntityRequested: editor.createEntityRequested()
            onScriptRequested: (scriptId, lineId) => editor.scriptRequested(scriptId, lineId)
        }
    }

    Loader {
        id: shotEditorLoader
        objectName: "storyboardShotEditorLoader"
        anchors.fill: parent
        active: editor.selectedShotId !== ""
        visible: active
        sourceComponent: shotEditorComponent
    }
}
