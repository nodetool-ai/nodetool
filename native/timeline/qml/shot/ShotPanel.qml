pragma ComponentBehavior: Bound
// nt-panel: slot=right id=shot order=7 title="Shot"
// The storyboard shot of the one selected clip (web TimelineShotPanel.tsx):
// its takes, renders and fields in the storyboard's own shot editor, plus
// what only a timeline clip can do: unlink it from the shot, and derive a new
// shot referenced on frames of its footage.
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.Storyboard
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineShotPanel"
    clip: true
    readonly property Item editor: {
        var at = parent
        while (at && at.timeline === undefined) at = at.parent
        return at
    }
    readonly property TimelineModel timeline: editor ? editor.timeline : null
    property ClipGestureController gestures: null
    function attach() { gestures = editor ? Context.itemNamed(editor, "clipGestures") : null }
    Component.onCompleted: Qt.callLater(attach)
    onEditorChanged: Qt.callLater(attach)
    readonly property list<string> selection: gestures ? gestures.selection : []

    ClipInspectorController {
        id: selected
        objectName: "shotPanelClip"
        timeline: panel.timeline
        clipId: panel.selection.length === 1 ? panel.selection[0] : ""
    }
    readonly property string clipBoardId: selected.clip.storyboardBoardId || ""
    readonly property string clipShotId: selected.clip.storyboardShotId || ""
    // A clip plays a shot's take when it carries the board and shot and is not a script line (web isShotClip).
    readonly property bool isShotClip: clipBoardId !== "" && clipShotId !== "" && !selected.scriptLineId
        && (selected.mediaType === "video" || selected.mediaType === "audio")
    readonly property string boardId: isShotClip ? clipBoardId : ""
    readonly property string shotId: isShotClip ? clipShotId : ""
    // documents.result is the open board: the panel loads only the selected clip's board.
    readonly property bool hasBoard: !!documents.result && documents.result.id === boardId
    readonly property bool shotOnBoard: hasBoard && ((documents.result.document || {}).shots || []).some(row => row.id === panel.shotId)

    // A hidden panel follows no edits (perf budgets count its listeners). load() reopens the board when shown.
    AssistController { id: documents; objectName: "shotPanelDocuments"; timeline: panel.visible ? panel.timeline : null; documentOnly: true }
    StoryWorkspace { id: drafts; controller: documents }
    EntityLibrary { id: entityLibrary }
    ShotWorkflow {
        id: renders
        objectName: "shotPanelRenders"
        timeline: panel.timeline
        onSaved: board => documents.openStoryboard(board.id)
    }
    function load() {
        if (visible && boardId !== "" && !hasBoard && !documents.busy) documents.openStoryboard(boardId)
    }
    onBoardIdChanged: Qt.callLater(load)
    onVisibleChanged: Qt.callLater(load)

    function openOnBoard() { if (editor && editor.openStoryResource) editor.openStoryResource("storyboards", boardId) }
    // A step to another shot selects the clip that plays it, or opens the board when no clip does.
    function showShot(id) {
        const match = renders.clipForShot(boardId, id)
        if (match !== "" && gestures) gestures.selectClip(match)
        else openOnBoard()
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.none
        Ui.EmptyState {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: !panel.isShotClip
            title: panel.selection.length > 1 ? "Several clips selected" : "No shot clip selected"
            message: "Select one clip that plays a storyboard shot to see its takes, render another and edit the shot."
        }
        Ui.Banner {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.md
            visible: panel.isShotClip && (documents.error !== "" || renders.error !== "")
            status: Ui.Status.Error
            message: renders.error !== "" ? renders.error : documents.error
        }
        Ui.EmptyState {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: panel.isShotClip && panel.hasBoard && !panel.shotOnBoard
            title: "Shot not on its board"
            message: "The storyboard no longer has this shot. Unlink the clip to keep its footage as a plain clip."
        }
        RowLayout {
            objectName: "shotPanelActions"
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.md
            visible: panel.isShotClip
            spacing: Ui.Metrics.sm
            Ui.EditorButton {
                objectName: "shotPanelOpenBoard"
                text: "Open on board"
                iconName: "openInNew"
                density: Ui.EditorButton.Compact
                onClicked: panel.openOnBoard()
            }
            Ui.EditorButton {
                objectName: "shotPanelDerive"
                text: "Derive shot"
                density: Ui.EditorButton.Compact
                visible: selected.mediaType === "video"
                enabled: panel.hasBoard && !renders.busy
                onClicked: deriveDialog.open()
            }
            Item { Layout.fillWidth: true }
            Ui.EditorButton {
                objectName: "shotPanelUnlink"
                text: "Unlink"
                density: Ui.EditorButton.Compact
                enabled: !renders.busy
                onClicked: renders.unlink(selected.clipId)
            }
        }
        Ui.Text {
            Layout.alignment: Qt.AlignHCenter
            visible: panel.isShotClip && !panel.hasBoard && documents.busy
            text: "Loading the shot…"
            tone: Ui.Text.Secondary
        }
        Loader {
            objectName: "shotPanelEditorLoader"
            Layout.fillWidth: true
            Layout.fillHeight: true
            active: panel.shotOnBoard
            sourceComponent: ShotEditor {
                workspace: drafts
                controller: documents
                entitySource: entityLibrary
                renders: renders
                shotId: panel.shotId
                onCloseRequested: panel.openOnBoard()
                onShotChangeRequested: id => panel.showShot(id)
                onCreateEntityRequested: {
                    if (panel.editor && panel.editor.dockCanvas) panel.editor.dockCanvas.revealPanel("entities")
                }
                onScriptRequested: (scriptId, lineId) => { if (scriptId !== "" && panel.editor) panel.editor.openStoryResource("scripts", scriptId) }
            }
        }
    }

    Ui.Dialog {
        id: deriveDialog
        objectName: "shotPanelDeriveDialog"
        title: "Derive a shot"
        width: Math.min(Ui.Metrics.dialogCompactWidth, panel.width)
        returnFocusTo: panel
        property int frameCount: 3
        onOpened: { deriveAction.text = ""; frameCount = 3 }
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md
            Ui.Text {
                Layout.fillWidth: true
                wrapMode: Text.WordWrap
                text: "A new shot after this one, referenced on frames of this clip. Its take lands on a new track above the clip."
            }
            Ui.Select {
                objectName: "shotPanelDeriveFrames"
                Layout.fillWidth: true
                accessibleName: "Reference frames"
                options: [1, 2, 3, 4, 5, 6, 7, 8].map(count => ({label: count === 1 ? "1 frame" : count + " frames", value: count}))
                value: deriveDialog.frameCount
                onValueCommitted: count => deriveDialog.frameCount = count
            }
            Ui.TextField {
                id: deriveAction
                objectName: "shotPanelDeriveAction"
                Layout.fillWidth: true
                accessibleName: "Action"
                placeholderText: "What happens in the new shot (optional)"
                onAccepted: deriveConfirm.clicked()
            }
            RowLayout {
                Layout.alignment: Qt.AlignRight
                Ui.EditorButton { text: "Cancel"; onClicked: deriveDialog.close() }
                Ui.EditorButton {
                    id: deriveConfirm
                    objectName: "shotPanelDeriveConfirm"
                    text: "Derive"
                    variant: Ui.EditorButton.Primary
                    onClicked: {
                        renders.derive(documents.result, selected.clipId, deriveDialog.frameCount, deriveAction.text)
                        deriveDialog.close()
                    }
                }
            }
        }
    }
}
