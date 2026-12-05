import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "AssetContext.js" as Context

Item {
    id: overlay
    objectName: "assetDropOverlay"
    property var editor: null
    property var region: null
    property var explorer: null
    readonly property var browser: explorer ? explorer.browser : null
    property string warning: ""
    // The drag type of a Files panel row (ProjectFiles::DragMime).
    readonly property string projectFileMime: "application/x-nodetool-drag"
    Component.onCompleted: Qt.callLater(() => {
        overlay.editor = Context.editorFor(overlay)
        overlay.region = Context.itemNamed(overlay.editor, "tracksRegion")
        overlay.explorer = Context.itemNamed(overlay.editor, "assetExplorer")
    })
    function showWarning(text) {
        overlay.warning = text
        if (text !== "") dismiss.restart()
    }
    function startMsAt(x) {
        const view = region.viewState
        return Math.max(0, Math.round((x + view.scrollLeftPx) * view.msPerPx))
    }
    // A file from the Files panel or the OS file manager. The drop finds its
    // asset off the UI thread, then inserts the clip as a Library drop does.
    function placeFile(text, urls, x, y) {
        if (!region || !browser) return false
        return fileDrop.place(browser, text, urls, trackAt(y), startMsAt(x), region.gestures.dropMode,
            24 * region.viewState.msPerPx)
    }
    TimelineFileDrop {
        id: fileDrop
        objectName: "timelineFileDrop"
        folder: overlay.editor ? overlay.editor.projectFolder : null
        onStateChanged: if (error !== "") {
            overlay.showWarning(error)
            clearError()
        }
    }
    // Coordinates are local to the lanes viewport, matching TrackLane's
    // content-space pointer after applying the view's horizontal scroll.
    function trackAt(y) {
        if (!region || !browser || y >= region.lanesHeight - TimelineMetrics.toolbarHeight) return ""
        return browser.trackAt(region.rows, y + region.viewState.scrollTopPx)
    }
    // A lift from the Source monitor carries the streams and the range it captured.
    function placeSource(source, x, y) {
        if (!region) return false
        const view = region.viewState
        const startMs = Math.max(0, Math.round((x + view.scrollLeftPx) * view.msPerPx))
        const placed = SourceViewerState.place(region.gestures.dropMode, trackAt(y), startMs, 24 * view.msPerPx,
            source.sourceStreams.video, source.sourceStreams.audio, source.sourceRange, region.gestures)
        if (!placed) {
            overlay.warning = SourceViewerState.lastError
            dismiss.restart()
        }
        return placed
    }
    function dropAt(asset, x, y) {
        if (!region || !browser) return false
        return browser.drop(asset, trackAt(y), startMsAt(x), region.gestures.dropMode, 24 * region.viewState.msPerPx)
    }
    DropArea {
        id: assetDrop
        objectName: "assetLaneDropArea"
        parent: overlay.region || overlay
        x: overlay.region ? overlay.region.headerWidth : 0
        y: TimelineMetrics.toolbarHeight + TimelineMetrics.rulerHeight
        width: overlay.region ? overlay.region.width - overlay.region.headerWidth : 0
        height: overlay.region ? overlay.region.lanesHeight : 0
        // A Library asset or Source monitor lift (internal drags), a Files panel
        // row, or files from the OS file manager.
        keys: ["application/x-nodetool-asset", overlay.projectFileMime, "text/uri-list"]
        readonly property string targetTrackId: overlay.trackAt(drag.y)
        readonly property bool fromSource: !!drag.source && drag.source.sourceStreams !== undefined
        // The stand-in asset of a file drag (TimelineFileDrop.describe), or null
        // for an internal drag. Set when the drag enters.
        property var file: null
        readonly property string fileKind: file ? file.kind : ""
        readonly property bool dropAllowed: !!overlay.browser && (file
            ? fileKind !== "" && file.count === 1 && overlay.browser.canDrop(file, targetTrackId)
            : !!drag.source && (fromSource
                ? !!overlay.region && SourceViewerState.canPlace(targetTrackId, drag.source.sourceStreams.video, drag.source.sourceStreams.audio, overlay.region.gestures)
                : overlay.browser.canDrop(drag.source.asset || {}, targetTrackId)))
        readonly property string hintText: {
            if (!file) return dropAllowed ? "Drop onto this track" : "This track cannot take this media"
            if (file.count !== 1) return "Drop one file at a time"
            if (fileKind === "") return "A track takes video, image and audio files"
            if (dropAllowed) return "Add " + file.name + " to this track"
            return fileKind === "audio" ? "Drop audio on an audio track" : "Drop " + fileKind + " files on a video or overlay track"
        }
        onEntered: drag => {
            const internal = drag.keys.indexOf("application/x-nodetool-asset") >= 0
            file = internal ? null : fileDrop.describe(drag.getDataAsString(overlay.projectFileMime), drag.urls)
            if (file) drag.accept(Qt.CopyAction)
        }
        onExited: file = null
        onDropped: drop => {
            if (file) {
                file = null
                if (overlay.placeFile(drop.getDataAsString(overlay.projectFileMime), drop.urls, drop.x, drop.y)) {
                    overlay.warning = ""
                    drop.accept(Qt.CopyAction)
                }
                return
            }
            if (drop.source && drop.source.sourceStreams !== undefined) {
                overlay.warning = ""
                if (overlay.placeSource(drop.source, drop.x, drop.y)) drop.acceptProposedAction()
                return
            }
            if (!drop.source || !drop.source.asset || Array.isArray(drop.source.asset)) {
                overlay.warning = "Drop one asset at a time onto a track."
                dismiss.restart()
                return
            }
            overlay.warning = ""
            if (overlay.dropAt(drop.source.asset, drop.x, drop.y)) drop.acceptProposedAction()
        }
        Rectangle {
            anchors.fill: parent
            visible: assetDrop.containsDrag
            color: Ui.Theme.actionSelected
            border.color: Ui.Theme.accentPrimary
            border.width: Ui.Metrics.border
            Rectangle {
                visible: assetDrop.targetTrackId !== ""
                anchors.horizontalCenter: parent.horizontalCenter
                y: Math.max(Ui.Metrics.sm, Math.min(parent.height - height - Ui.Metrics.sm, assetDrop.drag.y + Ui.Metrics.sm))
                width: hintRow.implicitWidth + 2 * Ui.Metrics.md
                height: hintRow.implicitHeight + 2 * Ui.Metrics.sm
                radius: Ui.Metrics.radiusControl
                color: Ui.Theme.surfacePanel
                Row {
                    id: hintRow
                    anchors.centerIn: parent
                    spacing: Ui.Metrics.xs
                    Ui.Icon {
                        objectName: "assetDropKindIcon"
                        anchors.verticalCenter: parent.verticalCenter
                        visible: !!assetDrop.file
                        name: assetDrop.fileKind === "video" ? "movie" : assetDrop.fileKind === "image" ? "image"
                            : assetDrop.fileKind === "audio" ? "audiotrack" : "block"
                        tone: assetDrop.dropAllowed ? Ui.Text.Primary : Ui.Text.Warning
                    }
                    Ui.Text {
                        id: hint
                        objectName: "assetDropHint"
                        anchors.verticalCenter: parent.verticalCenter
                        text: assetDrop.hintText
                        role: Ui.Typography.SansLabel
                    }
                }
            }
            Rectangle {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                height: TimelineMetrics.toolbarHeight
                color: assetDrop.targetTrackId === "" ? Ui.Theme.actionSelected : Ui.Theme.surfacePanel
                border.color: Ui.Theme.accentPrimary
                border.width: Ui.Metrics.border
                Ui.Text {
                    anchors.centerIn: parent
                    text: assetDrop.file && assetDrop.fileKind !== ""
                        ? "Drop here to add " + assetDrop.file.name + " on a new " + (assetDrop.fileKind === "audio" ? "audio" : "video") + " track"
                        : "Drop here to create a track"
                    role: Ui.Typography.SansLabel
                }
            }
        }
    }
    Timer { id: dismiss; interval: 3000; onTriggered: overlay.warning = "" }
    Ui.Text {
        objectName: "assetDropWarning"
        anchors.horizontalCenter: parent.horizontalCenter
        y: overlay.region ? overlay.region.mapToItem(overlay, 0, assetDrop.y).y : 0
        text: overlay.warning
        visible: text !== ""
        role: Ui.Typography.SansLabel
        tone: Ui.Text.Warning
    }
    Row {
        objectName: "assetFileDropBusy"
        anchors.horizontalCenter: parent.horizontalCenter
        y: overlay.region ? overlay.region.mapToItem(overlay, 0, assetDrop.y).y : 0
        visible: fileDrop.busy && overlay.warning === ""
        spacing: Ui.Metrics.xs
        Ui.BusyIndicator {
            anchors.verticalCenter: parent.verticalCenter
            running: parent.visible
        }
        Ui.Text {
            anchors.verticalCenter: parent.verticalCenter
            text: "Adding the file to the timeline…"
            role: Ui.Typography.SansLabel
            tone: Ui.Text.Secondary
        }
    }
}
