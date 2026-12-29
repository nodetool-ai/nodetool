pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.Storyboard
import NodeTool.Media
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

// Compact timeline-side storyboard shot grid (mirroring TimelineStoryboardPanel.tsx):
// virtualized GridView of shots from the active storyboard. Drag any rendered shot
// onto a video track (via StoryboardDropOverlay) or press Enter / click Place to
// insert it at the playhead through ProductionReview::placeShot.
Ui.Surface {
    id: dock
    variant: Ui.Surface.Canvas
    objectName: "timelineStoryboardDock"

    property TimelineModel timeline: null
    property PlaybackClock clock: null
    property QtObject gestures: null
    property QtObject mediaBrowser: null
    property StoryWorkspace workspace: null
    property string boardId: ""
    property string boardUpdatedAt: ""
    property string boardName: ""
    property string statusError: ""
    property int boardListRevision: 0

    readonly property StoryWorkspace activeWorkspace: dock.workspace ? dock.workspace : localWorkspace
    readonly property StoryboardShotModel shotModel: activeWorkspace.shotModel
    readonly property StoryboardSceneModel sceneModel: activeWorkspace.sceneModel
    readonly property alias placer: shotPlacer
    readonly property int shotCount: shotModel ? shotModel.count : 0

    signal shotPlaced(string shotId, string clipId)

    // Internal JS holder for the full board JSON document passed to ProductionReview::placeShot.
    QtObject {
        id: state
        property string boardJson: ""
        function setBoard(board) {
            boardJson = board ? JSON.stringify(board) : ""
        }
        function boardObject() {
            if (boardJson === "") return null
            try { return JSON.parse(boardJson) } catch (e) { return null }
        }
    }

    ListModel { id: boardListModel }

    StoryWorkspace {
        id: localWorkspace
        objectName: "timelineStoryboardDockWorkspace"
        controller: docs
    }

    Connections {
        target: dock.activeWorkspace
        function onResourceChanged() { dock.syncFromWorkspace() }
    }

    ProductionReview {
        id: shotPlacer
        objectName: "timelineStoryboardPlacer"
        timeline: dock.timeline
        onPlaced: clipId => {
            dock.statusError = ""
            dock.shotPlaced(dock.lastPlacedShotId, clipId)
        }
        onChanged: {
            if (error !== "") dock.statusError = error
        }
    }

    property string lastPlacedShotId: ""
    property string menuShotId: ""
    property bool menuShotHasMedia: false

    Ui.ContextMenu {
        id: shotContextMenu
        objectName: "timelineStoryboardShotMenu"
        Ui.MenuItem {
            objectName: "timelineStoryboardPlaceMenuItem"
            text: "Place at playhead"
            enabled: dock.menuShotHasMedia && !shotPlacer.busy
            onTriggered: if (dock.menuShotId !== "") dock.placeShotAtPlayhead(dock.menuShotId)
        }
    }

    AssistController {
        id: docs
        objectName: "timelineStoryboardDockDocs"
        timeline: dock.visible ? dock.timeline : null
        documentOnly: true
        linkedResourcesActive: dock.visible
        onChanged: {
            if (busy) return
            if (result && typeof result === "object" && typeof result.length === "number") {
                dock.loadBoards(result)
            }
        }
    }

    function formatShotTitleValues(shotIndex, slug, action) {
        const idx = Number(shotIndex) || 0
        const num = idx + 1 < 10 ? "0" + (idx + 1) : String(idx + 1)
        const cleanSlug = String(slug || "").trim()
        const cleanAction = String(action || "").trim()
        const name = cleanSlug !== "" ? cleanSlug : (cleanAction !== "" ? cleanAction.slice(0, 48) : "Untitled shot")
        return "SH " + num + " · " + name
    }

    function formatDurationValues(clipDurationMs, durationSeconds) {
        const clipSec = Number(clipDurationMs) > 0 ? Number(clipDurationMs) / 1000 : 0
        const shotSec = Number(durationSeconds) > 0 ? Number(durationSeconds) : 0
        const seconds = clipSec > 0 ? clipSec : shotSec
        return seconds > 0 ? seconds.toFixed(1) + "s" : ""
    }

    function requestShotThumbnails() {
        if (!dock.mediaBrowser || !dock.shotModel) return
        const total = dock.shotModel.count
        for (let i = 0; i < total; ++i) {
            const sv = dock.shotModel.shotAt(i)
            const thumbAsset = sv.keyframeAssetId !== "" ? sv.keyframeAssetId : sv.clipAssetId
            if (thumbAsset !== "") {
                dock.mediaBrowser.requestThumbnail(thumbAsset)
            }
        }
    }

    function syncFromWorkspace() {
        const res = activeWorkspace ? activeWorkspace.activeResourceJson() : null
        if (!res || !res.document || !res.id) {
            state.setBoard(null)
            if (dock.workspace) {
                boardId = ""
                boardUpdatedAt = ""
                boardName = ""
            }
            return
        }
        state.setBoard(res)
        boardId = activeWorkspace.resourceId
        boardUpdatedAt = activeWorkspace.updatedAt
        boardName = activeWorkspace.resourceName || "Untitled storyboard"
        requestShotThumbnails()
    }

    function loadBoards(rows) {
        boardListModel.clear()
        for (let i = 0; i < rows.length; ++i) {
            const row = rows[i]
            if (!row || !row.id) continue
            boardListModel.append({
                boardId: String(row.id),
                name: String(row.name || "Untitled storyboard")
            })
        }
        boardListRevision = boardListRevision + 1
        if (dock.boardId === "" && boardListModel.count > 0) {
            selectBoard(boardListModel.get(0).boardId)
        }
    }

    function boardOptions() {
        void boardListRevision
        const options = []
        if (boardId === "") {
            options.push({value: "", label: docs.busy ? "Loading storyboards…" : "Choose a storyboard"})
        }
        for (let i = 0; i < boardListModel.count; ++i) {
            const row = boardListModel.get(i)
            options.push({value: row.boardId, label: row.name})
        }
        return options
    }

    function selectBoard(nextId) {
        boardId = nextId
        statusError = ""
        if (nextId !== "" && dock.timeline) {
            docs.openStoryboard(nextId)
        }
    }

    function setBoardData(board) {
        state.setBoard(board)
        if (!board || !board.document) {
            boardId = ""
            boardUpdatedAt = ""
            boardName = ""
            return
        }
        boardId = String(board.id || "")
        boardUpdatedAt = String(board.updatedAt || "")
        boardName = String(board.name || "Untitled storyboard")
        if (!dock.workspace) {
            docs.updateResource(board)
        }
        requestShotThumbnails()
    }

    onMediaBrowserChanged: requestShotThumbnails()
    onWorkspaceChanged: syncFromWorkspace()

    function placeShotAtPlayhead(shotId) {
        const board = state.boardObject() || (activeWorkspace ? activeWorkspace.activeResourceJson() : null)
        if (!board || !dock.timeline || shotId === "") return false
        statusError = ""
        lastPlacedShotId = shotId
        const playheadMs = dock.clock ? Math.max(0, Math.round(dock.clock.positionMs)) : 0
        const dropMode = dock.gestures && dock.gestures.dropMode ? String(dock.gestures.dropMode) : "overlap"
        return shotPlacer.placeShot(board, shotId, playheadMs, "", dropMode)
    }

    Component.onCompleted: Qt.callLater(() => {
        const host = Context.editorFor(dock)
        if (host) {
            if (!dock.timeline && host.timeline) dock.timeline = host.timeline
            if (!dock.clock && host.clock) dock.clock = host.clock
            const region = Context.itemNamed(host, "tracksRegion")
            if (!dock.gestures && region && region.gestures) dock.gestures = region.gestures
        }
        dock.syncFromWorkspace()
        if (dock.visible && dock.timeline && !dock.workspace && boardListModel.count === 0 && dock.shotCount === 0) {
            docs.listStoryboards()
        }
    })

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        Ui.Select {
            objectName: "timelineStoryboardPicker"
            Layout.fillWidth: true
            visible: boardListModel.count > 0
            accessibleName: "Storyboard"
            value: dock.boardId
            options: dock.boardOptions()
            enabled: !docs.busy
            onValueCommitted: next => dock.selectBoard(String(next))
        }

        Ui.Text {
            Layout.fillWidth: true
            visible: dock.shotCount > 0
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            wrapMode: Text.WordWrap
            text: "Drag a rendered shot onto a track, or press Enter to place it at the playhead."
        }

        Ui.Banner {
            objectName: "timelineStoryboardError"
            Layout.fillWidth: true
            visible: dock.statusError !== "" || docs.error !== ""
            status: Ui.Status.Error
            message: dock.statusError !== "" ? dock.statusError : docs.error
        }

        Ui.EmptyState {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: dock.shotCount === 0 && !docs.busy
            title: dock.boardId === "" ? "No storyboards" : "No shots yet"
            message: dock.boardId === "" ? "Create or open a storyboard to place shots onto the timeline." : "Render shots on the storyboard to drag or place them here."
        }

        GridView {
            id: shotGrid
            objectName: "timelineStoryboardShotGrid"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: dock.shotCount > 0
            clip: true
            reuseItems: true
            readonly property int columns: Math.max(1, Math.floor(width / (Ui.Metrics.xl * 10)))
            cellWidth: Math.floor(width / columns)
            cellHeight: Math.round((cellWidth - Ui.Metrics.sm) * 9 / 16) + Ui.Metrics.touch + Ui.Metrics.md
            cacheBuffer: cellHeight * 2
            model: dock.shotModel
            ScrollBar.vertical: Ui.ScrollBar {}

            delegate: Item {
                id: tileRoot
                required property int index
                required property string shotId
                required property int shotIndex
                required property string slug
                required property string action
                required property real durationSeconds
                required property real clipDurationMs
                required property string clipAssetId
                required property string keyframeAssetId

                readonly property string thumbAssetId: keyframeAssetId !== "" ? keyframeAssetId : clipAssetId
                readonly property bool hasMedia: clipAssetId !== "" || keyframeAssetId !== ""
                readonly property string title: dock.formatShotTitleValues(shotIndex, slug, action)
                readonly property string durationLabel: hasMedia ? dock.formatDurationValues(clipDurationMs, durationSeconds) : "Unrendered"

                objectName: "timelineStoryboardTile_" + shotId
                width: shotGrid.cellWidth
                height: shotGrid.cellHeight
                activeFocusOnTab: true
                Accessible.role: Accessible.Button
                Accessible.name: hasMedia ? title + ", press Enter to place at playhead" : title + ", unrendered"
                Keys.onReturnPressed: if (hasMedia) dock.placeShotAtPlayhead(shotId)
                Keys.onEnterPressed: if (hasMedia) dock.placeShotAtPlayhead(shotId)
                GridView.onPooled: {
                    if (tileDragPoint.Drag.active) {
                        tileDragPoint.Drag.cancel()
                        tileDragPoint.Drag.active = false
                    }
                    if (dock.menuShotId === shotId && shotContextMenu.opened) {
                        shotContextMenu.close()
                    }
                }

                QtObject {
                    id: tileDragSource
                    property string boardId: dock.boardId
                    property string shotId: tileRoot.shotId
                    property string shotTitle: tileRoot.title
                    property bool hasMedia: tileRoot.hasMedia
                    function boardResource() { return state.boardObject() || (dock.activeWorkspace ? dock.activeWorkspace.activeResourceJson() : null) }
                }

                Item {
                    id: tileDragPoint
                    width: 1
                    height: 1
                    Drag.keys: ["application/x-nodetool-storyboard-shot"]
                    Drag.source: tileDragSource
                    Drag.supportedActions: Qt.CopyAction
                    Drag.proposedAction: Qt.CopyAction
                }

                Rectangle {
                    id: cardBox
                    x: Ui.Metrics.xs
                    y: Ui.Metrics.xs
                    width: parent.width - 2 * Ui.Metrics.xs
                    height: parent.height - 2 * Ui.Metrics.xs
                    radius: Ui.Metrics.radiusCard
                    color: Ui.Theme.surfacePanel
                    border.width: tileRoot.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
                    border.color: tileRoot.activeFocus ? Ui.Theme.borderFocus : Ui.Theme.borderSubtle
                    opacity: tileRoot.hasMedia ? 1 : 0.5

                    Item {
                        id: previewBox
                        x: Ui.Metrics.border
                        y: Ui.Metrics.border
                        width: parent.width - 2 * Ui.Metrics.border
                        height: Math.round(width * 9 / 16)

                        Rectangle {
                            anchors.fill: parent
                            color: Ui.Theme.actionHover
                            radius: Ui.Metrics.radiusControl
                        }

                        StableImage {
                            anchors.fill: parent
                            visible: tileRoot.thumbAssetId !== ""
                            source: tileRoot.thumbAssetId !== "" && dock.mediaBrowser ? (dock.mediaBrowser.thumbnails[tileRoot.thumbAssetId] || "") : ""
                            fillMode: Image.PreserveAspectCrop
                        }

                        MouseArea {
                            id: dragArea
                            objectName: "timelineShotDrag_" + tileRoot.shotId
                            anchors.fill: parent
                            enabled: tileRoot.hasMedia
                            preventStealing: true
                            cursorShape: tileDragPoint.Drag.active ? Qt.ClosedHandCursor : (tileRoot.hasMedia ? Qt.OpenHandCursor : Qt.ArrowCursor)
                            property real pressX: 0
                            property real pressY: 0
                            onPressed: mouse => {
                                tileRoot.forceActiveFocus()
                                pressX = mouse.x
                                pressY = mouse.y
                                const pt = mapToItem(tileRoot, mouse.x, mouse.y)
                                tileDragPoint.x = pt.x
                                tileDragPoint.y = pt.y
                            }
                            onPositionChanged: mouse => {
                                if (!pressed) return
                                const pt = mapToItem(tileRoot, mouse.x, mouse.y)
                                tileDragPoint.x = pt.x
                                tileDragPoint.y = pt.y
                                if (!tileDragPoint.Drag.active && Math.max(Math.abs(mouse.x - pressX), Math.abs(mouse.y - pressY)) >= Qt.styleHints.startDragDistance) {
                                    tileDragPoint.Drag.active = true
                                }
                            }
                            onReleased: mouse => {
                                if (!tileDragPoint.Drag.active) return
                                const pt = mapToItem(tileRoot, mouse.x, mouse.y)
                                tileDragPoint.x = pt.x
                                tileDragPoint.y = pt.y
                                tileDragPoint.Drag.drop()
                                tileDragPoint.Drag.active = false
                            }
                            onCanceled: {
                                if (tileDragPoint.Drag.active) {
                                    tileDragPoint.Drag.cancel()
                                    tileDragPoint.Drag.active = false
                                }
                            }
                        }
                    }

                    Item {
                        x: Ui.Metrics.sm
                        y: previewBox.y + previewBox.height + Ui.Metrics.xs
                        width: parent.width - 2 * Ui.Metrics.sm
                        height: parent.height - y - Ui.Metrics.xs

                        Ui.Text {
                            anchors.left: parent.left
                            anchors.right: metaRow.left
                            anchors.rightMargin: Ui.Metrics.xs
                            anchors.verticalCenter: parent.verticalCenter
                            text: tileRoot.title
                            role: Ui.Typography.SansCaption
                            elide: Text.ElideRight
                            maximumLineCount: 1
                        }

                        Row {
                            id: metaRow
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            spacing: Ui.Metrics.xs
                            Ui.Text {
                                anchors.verticalCenter: parent.verticalCenter
                                text: tileRoot.durationLabel
                                role: Ui.Typography.SansCaption
                                tone: Ui.Text.Secondary
                            }
                            Ui.ToolbarIconButton {
                                objectName: "timelineShotPlace_" + tileRoot.shotId
                                visible: tileRoot.hasMedia
                                enabled: !shotPlacer.busy
                                iconName: "playlistAdd"
                                text: "Place at playhead"
                                description: "Place this shot at the playhead"
                                onClicked: dock.placeShotAtPlayhead(tileRoot.shotId)
                            }
                            Ui.ToolbarIconButton {
                                id: tileMenuButton
                                objectName: "timelineShotMenu_" + tileRoot.shotId
                                iconName: "moreVert"
                                text: "Shot actions"
                                onClicked: {
                                    dock.menuShotId = tileRoot.shotId
                                    dock.menuShotHasMedia = tileRoot.hasMedia
                                    shotContextMenu.openAt(tileMenuButton)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
