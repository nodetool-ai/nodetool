pragma ComponentBehavior: Bound
// nt-panel: slot=overlay id=storyboardDrop order=22 title="Storyboard shot drop"
// Accepts storyboard shots dragged from ShotCard or TimelineStoryboardDock and
// places them onto the target track and timecode via ProductionReview::placeShot.
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Item {
    id: overlay
    objectName: "storyboardDropOverlay"
    property Item editor: null
    property Item region: null
    property Item explorer: null
    property TimelineModel timelineModel: null
    property string warning: ""

    readonly property alias placer: shotPlacer

    Component.onCompleted: Qt.callLater(() => {
        overlay.editor = Context.editorFor(overlay)
        overlay.region = Context.itemNamed(overlay.editor, "tracksRegion")
        overlay.explorer = Context.itemNamed(overlay.editor, "assetExplorer")
        if (!overlay.timelineModel && overlay.editor && overlay.editor.timeline) {
            overlay.timelineModel = overlay.editor.timeline
        }
    })

    ProductionReview {
        id: shotPlacer
        objectName: "storyboardDropPlacer"
        timeline: overlay.timelineModel
        onChanged: {
            if (error !== "") {
                overlay.showWarning(error)
            }
        }
    }

    function showWarning(text) {
        overlay.warning = text
        if (text !== "") dismiss.restart()
    }

    function startMsAt(x) {
        if (!region || !region.viewState) return 0
        const view = region.viewState
        return Math.max(0, Math.round((x + view.scrollLeftPx) * view.msPerPx))
    }

    function trackAt(y) {
        if (!region || y >= region.lanesHeight - TimelineMetrics.toolbarHeight) return ""
        const browser = explorer && explorer.browser ? explorer.browser : null
        if (browser && region.rows && region.viewState) {
            return browser.trackAt(region.rows, y + region.viewState.scrollTopPx)
        }
        return ""
    }

    function boardFromSource(source) {
        if (!source) return null
        if (typeof source.boardResource === "function") return source.boardResource()
        if (source.board) return source.board
        return null
    }

    function dropShotAt(source, x, y) {
        if (!source || !overlay.timelineModel) return false
        const shotId = String(source.shotId || "")
        const board = boardFromSource(source)
        if (shotId === "" || !board) {
            showWarning("This shot cannot be placed on the timeline.")
            return false
        }
        if (source.hasMedia === false || !shotPlacer.canPlaceShot(board, shotId)) {
            showWarning("Render a still or clip for this shot before placing it on the timeline.")
            return false
        }
        const trackId = trackAt(y)
        const startMs = startMsAt(x)
        const dropMode = region && region.gestures && region.gestures.dropMode ? String(region.gestures.dropMode) : "overlap"
        overlay.warning = ""
        return shotPlacer.placeShot(board, shotId, startMs, trackId, dropMode)
    }

    DropArea {
        id: shotDrop
        objectName: "storyboardShotLaneDropArea"
        parent: overlay.region || overlay
        x: overlay.region ? overlay.region.headerWidth : 0
        y: TimelineMetrics.toolbarHeight + TimelineMetrics.rulerHeight
        width: overlay.region ? overlay.region.width - overlay.region.headerWidth : overlay.width
        height: overlay.region ? overlay.region.lanesHeight : overlay.height
        keys: ["application/x-nodetool-storyboard-shot"]

        readonly property string targetTrackId: containsDrag ? overlay.trackAt(drag.y) : ""
        readonly property string shotTitle: containsDrag && drag.source && drag.source.shotTitle ? String(drag.source.shotTitle) : "shot"
        readonly property bool canPlace: containsDrag && !!drag.source && drag.source.hasMedia !== false

        onEntered: drag => {
            if (drag.source && drag.source.hasMedia !== false) drag.accept(Qt.CopyAction)
        }
        onDropped: drop => {
            if (overlay.dropShotAt(drop.source, drop.x, drop.y)) {
                drop.acceptProposedAction()
            }
        }

        Rectangle {
            anchors.fill: parent
            visible: shotDrop.containsDrag
            color: Ui.Theme.actionSelected
            border.color: shotDrop.canPlace ? Ui.Theme.accentPrimary : Ui.Theme.statusWarning
            border.width: Ui.Metrics.border

            Rectangle {
                visible: shotDrop.targetTrackId !== ""
                anchors.horizontalCenter: parent.horizontalCenter
                y: Math.max(Ui.Metrics.sm, Math.min(parent.height - height - Ui.Metrics.sm, shotDrop.drag.y + Ui.Metrics.sm))
                width: hintText.implicitWidth + 2 * Ui.Metrics.md
                height: hintText.implicitHeight + 2 * Ui.Metrics.sm
                radius: Ui.Metrics.radiusControl
                color: Ui.Theme.surfacePanel
                Ui.Text {
                    id: hintText
                    objectName: "storyboardDropHint"
                    anchors.centerIn: parent
                    text: shotDrop.canPlace ? "Place " + shotDrop.shotTitle + " on this track" : "Render this shot before placing it"
                    role: Ui.Typography.SansLabel
                    tone: shotDrop.canPlace ? Ui.Text.Primary : Ui.Text.Warning
                }
            }

            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                height: TimelineMetrics.toolbarHeight
                color: shotDrop.targetTrackId === "" ? Ui.Theme.actionSelected : Ui.Theme.surfacePanel
                border.color: Ui.Theme.accentPrimary
                border.width: Ui.Metrics.border
                Ui.Text {
                    anchors.centerIn: parent
                    text: "Drop here to place " + shotDrop.shotTitle + " on a new video track"
                    role: Ui.Typography.SansLabel
                }
            }
        }
    }

    Timer { id: dismiss; interval: 3000; onTriggered: overlay.warning = "" }
    Ui.Text {
        objectName: "storyboardDropWarning"
        anchors.horizontalCenter: parent.horizontalCenter
        y: overlay.region ? overlay.region.mapToItem(overlay, 0, shotDrop.y).y : 0
        text: overlay.warning
        visible: text !== ""
        role: Ui.Typography.SansLabel
        tone: Ui.Text.Warning
    }
}
