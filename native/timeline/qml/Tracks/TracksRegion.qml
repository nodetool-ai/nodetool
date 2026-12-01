// Mirrors web/src/components/timeline/Tracks/TracksRegion.tsx:
//
//   toolbar                                   (36 px: ToolToggle, help, zoom)
//   TRACKS header | TimeRuler                 (28 px)
//   TrackHeader   | TrackLane  ...            (the rows, virtualized)
//   TimelineScrollbar                         (14 px)
//   footer slot                               (a layout's hint line, 0 px when none)
//   Playhead over the ruler and the lanes
//
// Four slots let a layout add chrome without forking this file: an item in
// `toolbarVariant` that reports a width replaces ToolToggle, `rulerOverlay`
// draws over the ruler without taking input, `tracksFooter` takes its
// height from the lanes, and `markerRow` is a full-width row between the ruler
// and the first track row (the Music layout's Marker lane). The row takes the
// height it reports from the rows below it, and gives it back at 0. It gets
// `headerWidth` to split its header part from its lane part.
//
// Rows: a TrackWindowModel keeps only the rows in view plus 3 of overscan
// (D27); the headers and the lanes are two Repeaters over it, scrolled by the
// one vertical offset. Lanes: one content item moved by the one horizontal
// offset (D28), each lane holding only the clips in the clip window. Zoom and
// pan state lives in TimelineViewState; TimelineGestureArea feeds it the wheel
// and pinch events and applies them once per frame (D29). The playhead is the
// only item bound to the clock (D30).
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.TimelinePlayer
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: region
    required property TimelineModel timeline
    required property PlaybackClock clock

    readonly property alias viewState: view
    property int extraHeightRevision: 0
    Connections {
        target: rowModel
        function onExtraRowHeightsChanged(): void { ++region.extraHeightRevision }
    }
    readonly property alias rows: rowModel
    readonly property alias gestures: clipGestures
    property string renamingTrackId: ""
    property TrackHeader focusedTrackHeader: null
    Connections {
        target: region.Window.window
        function onActiveFocusItemChanged(): void {
            const focused = region.Window.window.activeFocusItem
            region.focusedTrackHeader = region.ownerOf(focused, "trackId") as TrackHeader
            rowModel.retainTrack(region, region.focusedTrackHeader ? region.focusedTrackHeader.trackId : "",
                region.focusedTrackHeader !== null)
        }
    }
    // Follow playhead (the toolbar's Follow toggle, on by default).
    property bool followPlayhead: true
    // The `?` key and the help button ask the editor for the shortcut sheet.
    signal shortcutsRequested()
    property real headerWidthDraft: -1
    readonly property real headerWidth: Math.min(
        Math.max(0, Math.min(TimelineMetrics.trackHeaderMaxWidth, width - Ui.Metrics.touch * 3)),
        Math.max(TimelineMetrics.trackHeaderMinWidth, headerWidthDraft >= 0 ? headerWidthDraft
            : columnPreferences.trackHeaderWidth > 0 ? columnPreferences.trackHeaderWidth * Ui.Theme.uiScale
            : TimelineMetrics.trackHeaderWidth))
    readonly property double footerHeight: tracksFooter.implicitHeight
    // The row between the ruler and the first track row (the markerRow slot), 0 px when no panel shows one.
    readonly property double markerRowHeight: markerRow.implicitHeight
    // The Music layout's bars ruler is short: its markers have their own row below it.
    readonly property double rulerHeight: view.rulerMode === "bars" && markerRowHeight > 0
        ? TimelineMetrics.musicRulerHeight : TimelineMetrics.rulerHeight
    readonly property double rowsTop: TimelineMetrics.toolbarHeight + region.rulerHeight + markerRowHeight
    readonly property double lanesHeight: Math.max(0, height - rowsTop - TimelineMetrics.scrollbarHeight - footerHeight)
    // A layout's tool row (the toolbarVariant slot) is showing in place of ToolToggle.
    readonly property bool toolbarReplaced: toolbarVariant.implicitWidth > 0

    objectName: "tracksRegion"
    color: Ui.Theme.surfaceCanvas
    clip: true
    Preferences { id: columnPreferences }
    Binding { target: region.timeline.automationRecorder; property: "clock"; value: region.clock; restoreMode: Binding.RestoreNone }

    function saveHeaderWidth(value: real): void {
        headerWidthDraft = value
        columnPreferences.trackHeaderWidth = headerWidth / Ui.Theme.uiScale
        headerWidthDraft = -1
    }
    function resetHeaderWidth(): void {
        headerWidthDraft = -1
        columnPreferences.trackHeaderWidth = -1
    }
    MouseArea {
        id: headerSplitter
        objectName: "trackHeaderSplitter"
        x: region.headerWidth - width / 2
        y: TimelineMetrics.toolbarHeight
        width: Ui.Metrics.md
        height: Math.max(0, region.height - y - TimelineMetrics.scrollbarHeight - region.footerHeight)
        z: Ui.Metrics.layerOverlay
        hoverEnabled: true
        cursorShape: Qt.SizeHorCursor
        preventStealing: true
        activeFocusOnTab: true
        Accessible.role: Accessible.Slider
        Accessible.name: "Track-name column width"
        Accessible.description: "Drag or use the arrow keys to resize. Home or a double-click resets the width."
        property real startSceneX: 0
        property real startWidth: 0
        property bool aborted: false
        onPressed: mouse => {
            forceActiveFocus()
            startSceneX = mapToItem(null, mouse.x, mouse.y).x
            startWidth = region.headerWidth
            aborted = false
        }
        onPositionChanged: mouse => {
            if (pressed && !aborted)
                region.headerWidthDraft = startWidth + mapToItem(null, mouse.x, mouse.y).x - startSceneX
        }
        onReleased: {
            if (!aborted) region.saveHeaderWidth(region.headerWidth)
            region.headerWidthDraft = -1
        }
        onCanceled: { aborted = true; region.headerWidthDraft = -1 }
        onDoubleClicked: { aborted = true; region.resetHeaderWidth() }
        Keys.onLeftPressed: region.saveHeaderWidth(region.headerWidth - Ui.Metrics.md)
        Keys.onRightPressed: region.saveHeaderWidth(region.headerWidth + Ui.Metrics.md)
        Keys.onPressed: event => {
            if (event.key === Qt.Key_Home) { region.resetHeaderWidth(); event.accepted = true }
            else event.accepted = false
        }
        Keys.onEscapePressed: { aborted = true; region.headerWidthDraft = -1 }
        Rectangle {
            anchors.centerIn: parent
            width: headerSplitter.containsMouse || headerSplitter.pressed || headerSplitter.activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
            height: parent.height
            color: headerSplitter.containsMouse || headerSplitter.pressed || headerSplitter.activeFocus ? Ui.Theme.borderFocus : Ui.Theme.borderSubtle
        }
    }

    function focusNextClipDetail(current: Item, forward: bool): bool {
        return ClipDelegateTools.focusNext(lanesContent, region, current, forward)
    }

    function focusTrackResize(id: string): void { ClipDelegateTools.focusTrackResize(headerColumn, id) }

    TimelineViewState {
        id: view
        objectName: "timelineViewState"
        contentEndMs: region.timeline.contentEndMs
        clipCount: region.timeline.clipCount
        viewportWidthPx: lanesArea.width
        viewportHeightPx: lanesArea.height
    }

    TrackWindowModel {
        id: rowModel
        reuseRows: true
        objectName: "trackWindowModel"
        tracks: region.timeline.tracks
        viewState: view
    }

    // Clip moves, trims and the editing keys (M4). Zero-sized: it takes the
    // pointer only when a clip hands it a press.
    ClipGestureController {
        id: clipGestures
        objectName: "clipGestures"
        timeline: region.timeline
        viewState: view
        rows: rowModel
        clock: region.clock
        lanesViewport: lanesArea
    }

    property Item clipMenuOwner: null
    property Item laneMenuOwner: null
    function ownerOf(area: Item, identity: string): Item {
        return ClipDelegateTools.ownerOf(area, identity)
    }
    Connections {
        target: region.clipMenuOwner
        ignoreUnknownSignals: true
        function onClipIdChanged(): void { region.closeSharedMenus() }
    }
    Connections {
        target: region.laneMenuOwner
        ignoreUnknownSignals: true
        function onTrackIdChanged(): void { region.closeSharedMenus() }
    }
    property ClipContextMenu clipMenu: null
    Component { id: clipMenuComponent; ClipContextMenu { gestures: clipGestures } }
    function openClipMenu(context: var, area: Item, px: real, py: real): void {
        if (!clipMenu) { clipMenu = (clipMenuComponent.createObject(region) as ClipContextMenu) }
        if (!clipMenu) { return }
        clipMenuOwner = ownerOf(area, "clipId")
        clipMenu.retarget(area, anchor => {
            region.clipMenu.context = context
            region.clipMenu.popupAt(anchor, px, py)
        })
    }
    property TrackLaneContextMenu laneMenu: null
    property RegistryContextMenu editPointMenu: null
    Component { id: laneMenuComponent; TrackLaneContextMenu { gestures: clipGestures } }
    Component { id: editPointMenuComponent; RegistryContextMenu { kind: "editPoint"; gestures: clipGestures } }
    function closeSharedMenus(): void {
        clipMenuOwner = null
        laneMenuOwner = null
        if (clipMenu) {
            clipMenu.cancelRetarget()
            clipMenu.close()
            clipMenu.context = ({})
        }
        if (laneMenu) {
            laneMenu.cancelRetarget()
            laneMenu.close()
        }
        if (editPointMenu) {
            editPointMenu.cancelRetarget()
            editPointMenu.close()
        }
    }
    Connections {
        target: view
        function onScrollLeftPxChanged() { region.closeSharedMenus() }
        function onScrollTopPxChanged() { region.closeSharedMenus() }
        function onMsPerPxChanged() { region.closeSharedMenus() }
        function onVerticalZoomChanged() { region.closeSharedMenus() }
    }
    function editPointExists(context: var): bool {
        const ids = [context.clipId, context.leftId, context.rightId]
        return !ids.some(id => id && !clipGestures.hasClip(id))
    }
    Connections {
        target: region.timeline
        function onDocumentReplaced() { region.closeSharedMenus() }
        function onChanged(changes) {
            if (!changes.fullReplacement && !changes.clipsStructural) return
            if (region.clipMenu && region.clipMenu.visible && region.clipMenu.context.clipId && !clipGestures.hasClip(region.clipMenu.context.clipId)) {
                region.clipMenu.close()
                region.clipMenu.context = ({})
            }
            if (!region.editPointMenu || !region.editPointMenu.visible) return
            if (!region.editPointExists(region.editPointMenu.context)) region.editPointMenu.close()
        }
    }
    function openLaneMenu(context: var, area: var, px: var, py: var): void {
        if (!laneMenu) laneMenu = (laneMenuComponent.createObject(region) as TrackLaneContextMenu)
        if (!laneMenu) return
        laneMenuOwner = ownerOf(area as Item, "trackId")
        laneMenu.retarget(area, anchor => {
            laneMenu.context = context
            laneMenu.openAt(anchor, px, py)
        })
    }
    function openEditPointMenu(context: var, area: var, px: var, py: var): void {
        if (!editPointMenu) editPointMenu = (editPointMenuComponent.createObject(region) as RegistryContextMenu)
        if (!editPointMenu) return
        editPointMenu.retarget(area, anchor => {
            if (!region.editPointExists(context)) return
            editPointMenu.context = context
            editPointMenu.popupAt(anchor, px, py)
        })
    }

    // ── Toolbar (above the ruler) ──
    Rectangle {
        id: toolbar
        objectName: "timelineToolbar"
        width: parent.width
        height: TimelineMetrics.toolbarHeight
        color: Ui.Theme.surfacePanel
        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: Ui.Metrics.border
            color: Ui.Theme.borderSubtle
        }
        // nextToolbarFit: the labelled row switches to icons once it overflows,
        // and back once the bar is as wide as the labelled row needed.
        property bool narrow: false
        property double neededWidth: 0
        readonly property double available: width - Ui.Metrics.md - Ui.Metrics.lg
        readonly property double toolsWidth: region.toolbarReplaced ? toolbarVariant.implicitWidth : toolRow.width
        readonly property double rowWidth: toolsWidth + toolbar.rightWidth + Ui.Metrics.xl
        readonly property double rightWidth: rightGroup.width
        function refit() {
            if (available <= 0) return
            if (!narrow) {
                if (rowWidth > available) { neededWidth = rowWidth; narrow = true }
            } else if (available >= neededWidth) {
                narrow = false
            }
        }
        onAvailableChanged: refit()
        onRowWidthChanged: refit()
        z: TimelineMetrics.toolbarLayer                 // tooltips over the ruler
        Flickable {
            id: toolViewport
            objectName: "timelineToolViewport"
            x: Ui.Metrics.md
            width: Math.max(0, rightGroup.x - x - Ui.Metrics.xs)
            height: parent.height
            contentWidth: toolbar.toolsWidth
            contentHeight: height
            flickableDirection: Flickable.HorizontalFlick
            boundsBehavior: Flickable.StopAtBounds
            interactive: contentWidth > width
            clip: true
            ToolToggle {
                id: toolRow
                anchors.verticalCenter: parent.verticalCenter
                visible: !region.toolbarReplaced
                gestures: clipGestures
                timeline: region.timeline
                viewState: view
                compact: toolbar.narrow
                followPlayhead: region.followPlayhead
                onFollowPlayheadChanged: region.followPlayhead = followPlayhead
            }
            SlotItems {
                id: toolbarVariant
                anchors.verticalCenter: parent.verticalCenter
                slot: "toolbarVariant"
                slotProperties: ({ timeline: region.timeline, gestures: clipGestures, viewState: view,
                                   clock: region.clock, compact: toolbar.narrow })
            }
        }
        Row {
            id: rightGroup
            anchors.right: parent.right
            anchors.rightMargin: Ui.Metrics.lg
            anchors.verticalCenter: parent.verticalCenter
            spacing: Ui.Metrics.micro
            Ui.ToolbarIconButton {
                objectName: "show-automation"
                anchors.verticalCenter: parent.verticalCenter
                iconName: "automationCurve"
                accessibleName: "Show Automation"
                active: AutomationUIState.showAutomation
                onClicked: AutomationUIState.showAutomation = !AutomationUIState.showAutomation
            }
            ToolButton {
                objectName: "addTextButton"
                anchors.verticalCenter: parent.verticalCenter
                label: "Add text"
                iconOnly: toolbar.narrow
                description: "Put words over the picture at the playhead"
                iconName: "title"
                onClicked: clipGestures.runAction("addTextAtPlayhead")
            }
            ToolButton {
                objectName: "helpButton"
                anchors.verticalCenter: parent.verticalCenter
                label: "Keyboard shortcuts"
                iconOnly: true
                iconName: "helpOutline"
                onClicked: region.shortcutsRequested()
            }
            TimelineZoomControls {
                anchors.verticalCenter: parent.verticalCenter
                visible: !region.toolbarReplaced   // the Music toolbar has its own zoom
                compact: toolbar.narrow
                viewState: view
                clock: region.clock
                gestures: clipGestures
            }
        }
    }

    // ── Sub-header: TRACKS label + ruler ──
    Rectangle {
        id: tracksHeader
        objectName: "tracksSectionHeader"
        y: TimelineMetrics.toolbarHeight
        width: region.headerWidth
        height: region.rulerHeight
        color: Ui.Theme.surfacePanel
        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: Ui.Metrics.border
            color: Ui.Theme.borderSubtle
        }
        Row {
            id: headerContent
            x: Ui.Metrics.lg
            height: parent.height - 1
            spacing: Ui.Metrics.sm
            // The sequence timecode in the corner, blue as the playhead.
            Ui.Text {
                id: eyebrow
                objectName: "tracksTimecode"
                anchors.verticalCenter: parent.verticalCenter
                text: TimelineFormat.playheadTimecode(region.clock.time, region.timeline.fps)
                role: Ui.Typography.MonoStrong
                domainColor: TimelineVisuals.editBlue
                Accessible.name: "Playhead timecode"
            }
            Row {
                id: headerActions
                objectName: "trackHeaderActions"
                anchors.verticalCenter: parent.verticalCenter
                spacing: Ui.Metrics.sm
                Repeater {
                    model: TrackHeaderActions.items()
                    delegate: Loader {
                        // JSON record supplied by the delegate model.
                        required property var modelData
                        source: modelData.source
                    }
                }
            }
        }
        // marginLeft: auto pushes the slider, the count and the add button right.
        Row {
            anchors.right: parent.right
            anchors.rightMargin: Ui.Metrics.lg
            height: parent.height - 1
            spacing: Ui.Metrics.sm
            TrackHeightSlider {
                anchors.verticalCenter: parent.verticalCenter
                visible: !region.toolbarReplaced   // the Music toolbar has its own height slider
                width: Math.max(0, Math.min(Ui.Metrics.standard * 3, tracksHeader.width - headerContent.width - 3 * Ui.Metrics.lg - countChip.width - addTrack.width - 3 * Ui.Metrics.sm))
                viewState: view
            }
            Rectangle {
                id: countChip
                anchors.verticalCenter: parent.verticalCenter
                width: Math.max(Ui.Metrics.iconMd, countText.implicitWidth + 2 * Ui.Metrics.sm)
                height: Ui.Metrics.iconSm
                radius: Ui.Metrics.xs
                color: Ui.Theme.actionHover
                Ui.Text {
                    id: countText
                    anchors.centerIn: parent
                    text: rowModel.trackCount
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                }
            }
            AddTrackButton {
                id: addTrack
                anchors.verticalCenter: parent.verticalCenter
                timeline: region.timeline
            }
        }
    }

    TimeRuler {
        id: ruler
        x: region.headerWidth
        y: TimelineMetrics.toolbarHeight
        width: region.width - region.headerWidth
        height: region.rulerHeight
        viewState: view
        gestures: clipGestures
        timeline: region.timeline
        fps: region.timeline.fps
        onSeekRequested: ms => region.clock.seek(ms)
        onScrubRequested: ms => region.clock.scrub(ms)
        onDeleteMarkerRequested: id => region.timeline.deleteMarker(id)
    }
    SlotItems {
        x: ruler.x
        y: ruler.y
        width: ruler.width
        height: ruler.height
        clip: true
        overlay: true
        slot: "rulerOverlay"
        slotProperties: ({ timeline: region.timeline, gestures: clipGestures, viewState: view })
    }

    // ── Track rows ──
    // Header column: clips vertically, scrolled with the lanes.
    Item {
        id: headerColumn
        objectName: "headerColumn"
        y: region.rowsTop
        width: region.headerWidth
        height: region.lanesHeight
        clip: true

        Item {
            y: -view.scrollTopPx
            width: parent.width
            height: rowModel.contentHeight
            Repeater {
                id: headerRepeater
                model: rowModel
                delegate: TrackHeader {
                    id: header
                    required property int sourceRow
                    required property double rowTop
                    required property double baseRowHeight
                    visible: trackId !== "" && ((sourceRow >= rowModel.windowStart && sourceRow < rowModel.windowEnd)
                        || region.focusedTrackHeader === header)
                    objectName: visible ? "trackHeader-" + trackId : "pooledTrackHeader"
                    rowHeight: baseRowHeight
                    timeline: region.timeline
                    gestures: clipGestures
                    viewState: view
                    onResizeStepRequested: heightPx => {
                        const id = header.trackId
                        Qt.callLater(region.focusTrackResize, id)
                        region.timeline.applyEdit("setTrackHeight", {trackId: id, heightPx: heightPx})
                    }
                    onDeleteRequested: {
                        headerMenu.trackId = header.trackId
                        headerMenu.trackName = header.name
                        headerMenu.trackType = header.trackType
                        for (let i = 0; i < headerMenu.count; ++i) {
                            const entry = headerMenu.itemAt(i)
                            if (entry && entry.objectName === "trackMenu-remove") { entry.triggered() }
                        }
                    }
                    function openKeyboardMenu() {
                        if (region.renamingTrackId === header.trackId) return
                        headerMenu.trackId = header.trackId
                        headerMenu.trackName = header.name
                        headerMenu.trackType = header.trackType
                        headerMenu.openAt(header)
                    }
                    activeFocusOnTab: true
                    Accessible.role: Accessible.Grouping
                    Accessible.name: "Track " + header.name + " actions"
                    Accessible.expandable: true
                    Accessible.expanded: headerMenu.visible && headerMenu.trackId === header.trackId
                    Keys.onMenuPressed: event => { header.openKeyboardMenu(); event.accepted = true }
                    Keys.onPressed: event => {
                        if (event.key === Qt.Key_F10 && (event.modifiers & Qt.ShiftModifier)) {
                            header.openKeyboardMenu()
                            event.accepted = true
                        }
                    }
                    y: rowTop
                    width: region.headerWidth - 1
                    SlotItems {
                        // Keep the rows outside the base header's clipping rectangle.
                        parent: header.parent
                        y: header.rowTop + header.baseRowHeight
                        width: header.width
                        objectName: "trackHeaderLanes-" + header.trackId
                        height: region.extraHeightRevision >= 0 ? rowModel.extraHeight(header.trackId) : 0
                        slot: "trackHeaderLane"
                        vertical: true
                        slotProperties: ({ trackId: header.trackId, trackType: header.trackType, locked: header.locked, timeline: region.timeline })
                    }
                    MouseArea {
                        anchors.fill: parent
                        acceptedButtons: Qt.RightButton
                        enabled: region.renamingTrackId !== header.trackId
                        onClicked: mouse => {
                            header.forceActiveFocus(Qt.MouseFocusReason)
                            headerMenu.returnFocusTo = header
                            const point = header.mapToItem(region, mouse.x, mouse.y)
                            headerMenu.openFor(header.trackId, header.name, header.trackType, point.x, point.y)
                        }
                    }
                    Loader {
                        active: region.renamingTrackId === header.trackId
                        x: Ui.Metrics.md + Ui.Metrics.iconSm + Ui.Metrics.small + Ui.Metrics.md + Ui.Metrics.micro
                        y: Ui.Metrics.xs
                        width: Math.min(Ui.Metrics.small * 6 + Ui.Metrics.sm, header.width - x - Ui.Metrics.small - Ui.Metrics.md)
                        height: Ui.Metrics.compact
                        sourceComponent: Ui.TextField {
                            id: nameInput
                            objectName: "trackRename-" + header.trackId
                            value: header.name
                            density: Ui.EditorButton.Compact
                            selectByMouse: true
                            clip: true
                            accessibleName: "Track name: " + header.name
                            property bool finished: false
                            function finish(cancel: bool, proposed: string): void {
                                if (finished) return
                                finished = true
                                const id = header.trackId
                                const original = header.name
                                const next = proposed.trim()
                                region.renamingTrackId = ""
                                if (!cancel && next !== "" && next !== original)
                                    region.timeline.applyEdit("setTrackName", { trackId: id, name: next })
                            }
                            Component.onCompleted: focusRename.restart()
                            Timer { id: focusRename; interval: 0; onTriggered: { nameInput.forceActiveFocus(); nameInput.selectAll() } }
                            onValueCommitted: value => finish(false, value)
                            onAccepted: finish(false, text)
                            onActiveFocusChanged: if (!activeFocus) finish(false, text)
                            onEditCanceled: finish(true, text)
                            Keys.onEscapePressed: finish(true, text)
                        }
                    }
                }
            }
        }
        Rectangle {
            objectName: "trackDropLine"
            visible: clipGestures.trackDropY >= 0
            y: clipGestures.trackDropY - view.scrollTopPx
            width: parent.width
            height: Ui.Metrics.focus
            color: Ui.Theme.accentPrimary
            z: TimelineMetrics.clipOverlayLayer
        }
        // borderRight: 1px divider.
        Rectangle {
            anchors.right: parent.right
            width: Ui.Metrics.border
            height: parent.height
            color: Ui.Theme.borderSubtle
        }
    }

    TrackHeaderMenu {
        id: headerMenu
        timeline: region.timeline
        gestures: clipGestures
        clock: region.clock
        onRenameRequested: id => region.renamingTrackId = id
        RegistryMenuItems {
            menu: headerMenu
            kind: "track"
            gestures: clipGestures
            context: ({ trackId: headerMenu.trackId, name: headerMenu.trackName,
                        type: headerMenu.trackType, editable: true })
        }
    }

    // Lanes viewport.
    Item {
        id: lanesArea
        objectName: "lanesViewport"
        x: region.headerWidth
        y: region.rowsTop
        width: region.width - region.headerWidth
        height: region.lanesHeight
        clip: true

        // The lane grid under the lanes in the Music layout: a faint line per bar, a stronger one every 8 bars.
        RulerCanvas {
            objectName: "laneGrid"
            visible: view.rulerMode === "bars"
            width: parent.width
            height: Math.min(parent.height, rowModel.contentHeight - view.scrollTopPx)
            laneGrid: true
            timeline: region.timeline
            rulerMode: view.rulerMode
            gridDivision: view.gridDivision
            msPerPx: view.msPerPx
            scrollLeftPx: view.scrollLeftPx
            fps: region.timeline.fps
            background: TimelineVisuals.laneGridBackground
            tickColor: TimelineVisuals.laneGridBar
            strongTickColor: Ui.Theme.borderSubtle
        }

        Item {
            id: lanesContent
            objectName: "lanesContent"
            x: -view.scrollLeftPx
            y: -view.scrollTopPx
            width: Math.max(view.totalWidthPx, lanesArea.width)
            height: rowModel.contentHeight
            property list<TrackLane> lanePool
            function acquireLane(row: ClipLaneRow): TrackLane {
                for (let index = 0; index < lanePool.length; ++index) {
                    const lane = lanePool[index]
                    if (!lane.row && lane.retainedTrackId === row.trackId) {
                        lane.row = row
                        return lane
                    }
                }
                for (let index = 0; index < lanePool.length; ++index) {
                    const lane = lanePool[index]
                    if (!lane.row && !lane.retainedInteraction) {
                        lane.row = row
                        return lane
                    }
                }
                const lane = laneComponent.createObject(lanesContent, { row: row }) as TrackLane
                if (lane) { lanePool.push(lane) }
                return lane
            }
            Timer {
                id: poolCleanup
                interval: 0
                onTriggered: {
                    const idleLimit = Math.max(2, rowModel.windowEnd - rowModel.windowStart)
                    let idleCount = 0
                    for (let index = lanesContent.lanePool.length - 1; index >= 0; --index) {
                        const lane = lanesContent.lanePool[index]
                        if (lane.row || lane.retainedInteraction || idleCount++ < idleLimit) { continue }
                        lanesContent.lanePool.splice(index, 1)
                        lane.destroy()
                    }
                }
            }
            Connections {
                target: rowModel
                function onTrackLayoutChanged(): void { poolCleanup.restart() }
            }
            Component {
                id: laneComponent
                TrackLane {
                    onRetainedInteractionChanged: rowModel.retainTrack(this, trackId, retainedInteraction)
                    visible: (row !== null && trackId !== "" && row.sourceRow >= rowModel.windowStart && row.sourceRow < rowModel.windowEnd) || retainedInteraction
                    y: row ? row.rowTop : retainedTop
                    width: lanesContent.width
                    rowHeight: row ? row.baseRowHeight : retainedHeight
                    trackId: row ? row.trackId : retainedTrackId
                    trackType: row ? row.trackType : retainedType
                    trackVisible: row ? row.trackVisible : retainedVisible
                    locked: row ? row.locked : retainedLocked
                    muted: row ? row.muted : retainedMuted
                    trackColor: row ? row.trackColor : retainedTrackColor
                    nameSuffix: row && row.instrumentLabel !== "" ? " \u00b7 " + row.instrumentLabel : ""
                    lengthOnHover: view.rulerMode === "bars"
                    soloedElsewhere: region.timeline.tracks.anySolo && !!row && !row.solo
                    timeline: region.timeline
                    clock: region.clock
                    viewState: view
                    gestures: clipGestures
                    onClipMenuRequested: (context, area, px, py) => region.openClipMenu(context, area, px, py)
                    onLaneMenuRequested: (context, area, px, py) => region.openLaneMenu(context, area, px, py)
                    onEditPointMenuRequested: (context, area, px, py) => region.openEditPointMenu(context, area, px, py)
                }
            }
            Repeater {
                model: rowModel
                delegate: ClipLaneRow {
                    id: trackRow
                    z: Ui.Metrics.layerContent + 1
                    width: lanesContent.width
                    // The row is a cheap model adapter. The lane and its clip
                    // slots live in the viewport pool across row removal.
                    property TrackLane pooledLane: null
                    Component.onCompleted: pooledLane = lanesContent.acquireLane(trackRow)
                    Component.onDestruction: {
                        if (pooledLane) {
                            pooledLane.retainedTrackId = pooledLane.trackId
                            pooledLane.retainedTop = pooledLane.y
                            pooledLane.retainedHeight = pooledLane.rowHeight
                            pooledLane.retainedType = pooledLane.trackType
                            pooledLane.retainedLocked = pooledLane.locked
                            pooledLane.retainedMuted = pooledLane.muted
                            pooledLane.retainedTrackColor = pooledLane.trackColor
                            pooledLane.retainedVisible = pooledLane.trackVisible
                            pooledLane.row = null
                            poolCleanup.restart()
                        }
                    }
                    // Contributions drawn over the base lane, such as the music range band.
                    SlotItems {
                        width: parent.width
                        height: trackRow.baseRowHeight
                        overlay: true
                        slot: "laneOverlay"
                        slotProperties: ({ trackId: trackRow.trackId, trackType: trackRow.trackType, locked: trackRow.locked,
                                           timeline: region.timeline, gestures: clipGestures, viewState: view })
                    }
                    SlotItems {
                        id: laneRows
                        y: trackRow.baseRowHeight
                        width: parent.width
                        slot: "trackLane"
                        vertical: true
                        slotProperties: ({ trackId: trackRow.trackId, trackType: trackRow.trackType, locked: trackRow.locked,
                                           timeline: region.timeline })
                        function reportHeight(): void { rowModel.reportExtraHeight(trackRow.trackId, implicitHeight) }
                        Timer { id: reportLater; interval: 0; onTriggered: laneRows.reportHeight() }
                        onImplicitHeightChanged: reportLater.restart()
                        Component.onCompleted: reportLater.restart()
                    }
                }
            }
            RubberBandOverlay {
                objectName: "rubberBand"
                bandRect: clipGestures.rubberBand.left !== undefined ? clipGestures.rubberBand : null
            }
        }

        // Hand and Zoom (TracksRegion.tsx): they take the press before any
        // lane or clip. Hand drags the lanes like a sheet; Zoom zooms in at
        // the click (x0.5) and out with Alt (x2).
        MouseArea {
            objectName: "handZoomArea"
            anchors.fill: parent
            z: TimelineMetrics.clipOverlayLayer
            enabled: clipGestures.activeTool === "hand" || clipGestures.activeTool === "zoom"
            acceptedButtons: Qt.LeftButton
            cursorShape: clipGestures.activeTool === "hand" ? (pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor)
                                                            : Qt.CrossCursor
            property double startX: 0
            property double startY: 0
            property double startLeft: 0
            property double startTop: 0
            onPressed: mouse => {
                if (clipGestures.activeTool === "zoom") {
                    view.zoomBy((mouse.modifiers & Qt.AltModifier) ? 2 : 0.5, view.timeAtViewportX(mouse.x))
                    return
                }
                startX = mouse.x
                startY = mouse.y
                startLeft = view.scrollLeftPx
                startTop = view.scrollTopPx
            }
            onPositionChanged: mouse => {
                if (clipGestures.activeTool !== "hand") return
                view.scrollLeftPx = startLeft - (mouse.x - startX)
                view.scrollTopPx = startTop - (mouse.y - startY)
            }
        }

        // SnapGuideOverlay: the candidate a moving edge locked onto.
        Rectangle {
            objectName: "snapGuide"
            id: snapGuide
            visible: clipGestures.snapGuideMs >= 0
            x: clipGestures.snapGuideMs / view.msPerPx - view.scrollLeftPx
            width: Ui.Metrics.border
            height: parent.height
            color: Ui.Theme.statusWarning
        }
        Ui.Surface {
            objectName: "snapGuideLabel"
            visible: snapGuide.visible
            variant: Ui.Surface.Overlay
            x: Math.max(0, Math.min(parent.width - width, snapGuide.x + Ui.Metrics.sm))
            y: Ui.Metrics.xs
            width: Math.min(parent.width, snapLabel.implicitWidth + 2 * Ui.Metrics.md)
            height: snapLabel.implicitHeight + 2 * Ui.Metrics.sm
            Ui.Text {
                id: snapLabel
                x: Ui.Metrics.md
                y: Ui.Metrics.sm
                width: parent.width - 2 * Ui.Metrics.md
                text: clipGestures.snapGuideLabel
                role: Ui.Typography.SansCaption
                elide: Text.ElideRight
            }
        }

        Ui.Surface {
            id: toolHint
            objectName: "toolHoverFeedback"
            // JSON data from the document, controller, or shared JavaScript API.
            readonly property gestureFeedback preview: clipGestures.previewFeedback
            visible: !!preview.label && clipGestures.gestureKind === ""
            variant: Ui.Surface.Overlay
            width: Math.min(parent.width, toolHintText.implicitWidth + 2 * Ui.Metrics.md)
            height: toolHintText.implicitHeight + 2 * Ui.Metrics.sm
            x: Math.max(0, Math.min(parent.width - width, (preview.x || 0) + Ui.Metrics.lg))
            y: Math.max(0, Math.min(parent.height - height, (preview.y || 0) + Ui.Metrics.lg))
            z: Ui.Metrics.layerOverlay
            Ui.Text {
                id: toolHintText
                x: Ui.Metrics.md
                y: Ui.Metrics.sm
                width: parent.width - 2 * Ui.Metrics.md
                text: toolHint.preview.label || ""
                role: Ui.Typography.SansCaption
                wrapMode: Text.Wrap
            }
        }

        Ui.Text {
            objectName: "tracksEmptyHint"
            visible: region.timeline.clipCount === 0
            anchors.centerIn: parent
            width: parent.width - 2 * Ui.Metrics.xl
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.WordWrap
            text: "Drag media here from the Library, or add a track to start."
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
        }
    }

    // ── Horizontal scrollbar ──
    TimelineScrollbar {
        y: region.height - region.footerHeight - height
        width: region.width
        leftInsetPx: region.headerWidth
        viewState: view
    }

    // Wheel and pinch over the ruler and the rows.
    TimelineGestureArea {
        id: gestures
        objectName: "timelineGestureArea"
        y: TimelineMetrics.toolbarHeight
        width: region.width
        height: region.height - TimelineMetrics.toolbarHeight - region.footerHeight
        viewState: view
        rulerTop: 0
        rowsTop: region.rulerHeight + region.markerRowHeight
        lanesLeft: region.headerWidth
    }

    // The row under the ruler: a layout's own lane over the headers and the lanes.
    SlotItems {
        id: markerRow
        y: TimelineMetrics.toolbarHeight + region.rulerHeight
        width: region.width
        height: implicitHeight
        vertical: true
        slot: "markerRow"
        slotProperties: ({ timeline: region.timeline, gestures: clipGestures, viewState: view,
                           clock: region.clock, headerWidth: region.headerWidth })
    }

    SlotItems {
        id: tracksFooter
        y: region.height - height
        width: region.width
        height: implicitHeight
        vertical: true
        slot: "tracksFooter"
        slotProperties: ({ timeline: region.timeline, gestures: clipGestures, viewState: view })
    }

    // Playhead overlay: spans the ruler and the lanes, clipped to the lanes'
    // columns.
    Item {
        x: region.headerWidth
        y: TimelineMetrics.toolbarHeight
        width: region.width - region.headerWidth
        height: region.rulerHeight + region.markerRowHeight + region.lanesHeight
        clip: true
        Playhead {
            height: parent.height
            clock: region.clock
            viewState: view
            fps: region.timeline.fps
            endMs: region.timeline.contentEndMs
            viewportWidthPx: parent.width
            grabTopPx: region.rulerHeight
            passthroughRoot: lanesArea
            follow: region.followPlayhead
        }
    }

    // Every editing and zoom key resolves through the web keymap.
    Connections {
        target: clipGestures
        function onShortcutsToggled() { region.shortcutsRequested() }
        function onPasteAttributesRequested(source, targets) {
            attributes.source = source
            attributes.targets = targets
            attributes.open()
        }
    }
    PasteAttributesDialog {
        id: attributes
        parent: region
        onGroupsChosen: groups => clipGestures.pasteAttributes(attributes.source, attributes.targets.map(clip => clip.id), groups)
    }
    Keys.onPressed: event => {
        if (clipGestures.handleKey(event.key, event.text, event.modifiers, event.isAutoRepeat))
            event.accepted = true
    }
}
