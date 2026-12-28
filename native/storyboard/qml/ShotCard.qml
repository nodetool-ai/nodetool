import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Media
import "shotDraft.js" as Draft

// One cell of the storyboard grid: the clip or current still, the status, the hover actions, and
// the caption with the shot's action. A port of web ShotCard, ShotActions and ShotHoverToolbar.
Rectangle {
    id: card
    required property var shot
    required property var boardDocument
    property string caption: ""
    property var mediaBrowser: null
    property Component clipPlayer: null
    property bool selected: false
    property bool stillsOnly: false
    property bool readOnly: false
    property bool reorderable: !readOnly
    property bool draggable: false
    property bool dropTarget: false
    property bool rendering: false
    property bool placeable: false
    property bool placeOnEnter: false
    property string boardId: ""
    property string boardUpdatedAt: ""
    property real ratio: 16 / 9
    property bool playing: false
    property int cardIndex: Math.max(0, Number(shot.index) || 0)
    // False when the card shows a shot that was on the board before, so a rebuild does not fade it again.
    property bool animateIn: true
    signal selectRequested()
    signal editRequested()
    signal renderRequested(string kind)
    signal cancelRenderRequested()
    signal placeAtPlayheadRequested()
    signal duplicateRequested()
    signal nudgeRequested(int direction)
    signal deleteRequested()
    signal fullscreenRequested(string kind, var take)
    signal dragStarted()
    signal dragMoved(point scenePoint)
    signal dragEnded()
    signal mediaDropped(string kind, string assetId, string uri, string dragText, var urls)

    objectName: "shotCard_" + shot.id
    readonly property bool generating: Draft.isGenerating(shot) || rendering
    readonly property bool stillRendering: shot.status === "keyframe_generating"
    readonly property var previewClip: stillsOnly ? null : shot.clip || null
    readonly property bool hasKeyframe: !!shot.keyframe && !!(shot.keyframe.uri || shot.keyframe.asset_id)
    readonly property bool hasRenderedMedia: !!shot.clip || hasKeyframe
    readonly property bool canPlaceOnTimeline: placeable && hasRenderedMedia && !generating
    readonly property var previewMedia: previewClip || shot.keyframe || null
    readonly property bool failed: shot.status === "failed"
    readonly property string failureMessage: String(shot.failure_reason || "").trim() || "The render failed. Try again."
    readonly property bool clipNeedsStill: (shot.render_mode || "keyframe") === "keyframe" && !shot.keyframe
    readonly property var placeInScene: {
        const groups = Draft.sceneOrder(boardDocument.shots || [])
        for (const group of groups) {
            const at = group.shots.findIndex(row => row.id === shot.id)
            if (at >= 0) return {first: at === 0, last: at === group.shots.length - 1}
        }
        return {first: true, last: true}
    }
    readonly property string pill: {
        if (generating) return shot.status === "clip_generating" ? "rendering clip" : "rendering still"
        if (failed) return "failed"
        if (shot.clip) return ""
        if (shot.covered_by) return "covered"
        if (shot.keyframe) return "still"
        return "planned"
    }

    function assetId(ref) { return ref ? ref.asset_id || ((ref.uri || "").startsWith("asset://") ? ref.uri.slice(8) : "") : "" }
    function thumbnail(ref) {
        const id = assetId(ref)
        if (!id || !mediaBrowser) return ""
        mediaBrowser.requestThumbnail(id)
        return mediaBrowser.thumbnails[id] || ""
    }
    function formatDuration(seconds) {
        const total = Math.max(0, seconds)
        const minutes = Math.floor(total / 60)
        const rest = total - minutes * 60
        return minutes + ":" + (rest < 10 ? "0" : "") + rest.toFixed(rest % 1 === 0 ? 0 : 1)
    }

    implicitHeight: body.implicitHeight
    radius: Ui.Metrics.radiusCard
    color: Ui.Theme.surfacePanel
    readonly property bool mediaDropActive: mediaDrop.containsDrag && !readOnly && !generating
    border.width: dropTarget || mediaDropActive ? Ui.Metrics.focus : Ui.Metrics.border
    border.color: dropTarget || (mediaDropActive && mediaDrop.acceptedKind !== "") ? Ui.Theme.accentPrimary
        : mediaDropActive ? Ui.Theme.statusWarning
        : selected ? Ui.Theme.accentPrimary : generating ? Ui.Theme.statusInfo : Ui.Theme.borderSubtle
    Behavior on border.color {
        enabled: !Ui.Theme.reducedMotion
        ColorAnimation { duration: Ui.Metrics.motionQuick }
    }
    opacity: Ui.Theme.reducedMotion || !animateIn ? 1 : 0
    Component.onCompleted: if (!Ui.Theme.reducedMotion && animateIn) appear.start()
    Connections {
        target: Ui.Theme
        function onReducedMotionChanged() {
            if (Ui.Theme.reducedMotion) {
                appear.stop()
                card.opacity = 1
            }
        }
    }
    SequentialAnimation {
        id: appear
        PauseAnimation { duration: Ui.Theme.reducedMotion ? 0 : Math.min(card.cardIndex, 8) * (Ui.Metrics.motionQuick / 5) }
        NumberAnimation { target: card; property: "opacity"; from: 0; to: 1; duration: Ui.Theme.reducedMotion ? 0 : Ui.Metrics.motionNormal; easing.type: Easing.OutCubic }
    }
    clip: true
    activeFocusOnTab: true
    Accessible.role: Accessible.Button
    Accessible.name: (shot.index + 1) + ". " + (shot.slug || "Untitled shot")
    Accessible.checked: selected
    Keys.onSpacePressed: selectRequested()
    Keys.onReturnPressed: {
        if (placeOnEnter && canPlaceOnTimeline) placeAtPlayheadRequested()
        else if (!readOnly) editRequested()
    }
    Keys.onEnterPressed: {
        if (placeOnEnter && canPlaceOnTimeline) placeAtPlayheadRequested()
        else if (!readOnly) editRequested()
    }

    QtObject {
        id: timelineDragSource
        property string boardId: card.boardId
        property string shotId: String(card.shot.id || "")
        property string shotTitle: String(card.shot.slug || ("Shot " + ((Number(card.shot.index) || 0) + 1)))
        property bool hasMedia: card.hasRenderedMedia
        function boardResource() {
            return {id: card.boardId, updatedAt: card.boardUpdatedAt, document: card.boardDocument}
        }
    }
    Item {
        id: timelineDragPoint
        width: 1
        height: 1
        Drag.keys: ["application/x-nodetool-storyboard-shot"]
        Drag.source: timelineDragSource
        Drag.supportedActions: Qt.CopyAction
        Drag.proposedAction: Qt.CopyAction
    }

    HoverHandler { id: hover }
    DropArea {
        id: mediaDrop
        objectName: "shotCardDrop_" + card.shot.id
        anchors.fill: parent
        enabled: !card.readOnly && !card.generating
        keys: ["application/x-nodetool-asset", "application/x-nodetool-drag", "text/uri-list"]
        property string acceptedKind: ""
        property string pendingAssetId: ""
        property string pendingUri: ""
        function kindFromExtension(name) {
            const base = String(name || "").split("/").pop()
            const dot = base.lastIndexOf(".")
            if (dot <= 0) return ""
            const ext = base.slice(dot + 1).toLowerCase()
            switch (ext) {
            case "png": case "jpg": case "jpeg": case "webp": case "gif":
            case "bmp": case "tif": case "tiff": case "heic": case "avif":
                return "image"
            case "mp4": case "mov": case "mkv": case "webm":
            case "m4v": case "avi": case "mts": case "mxf":
                return "video"
            }
            return ""
        }
        function inspectDrag(drag) {
            acceptedKind = ""
            pendingAssetId = ""
            pendingUri = ""
            if (drag.keys.includes("application/x-nodetool-asset") && drag.source && drag.source.asset && !Array.isArray(drag.source.asset)) {
                const asset = drag.source.asset
                const ct = String(asset.content_type || "").toLowerCase()
                const kind = ct.startsWith("image/") ? "image" : ct.startsWith("video/") ? "video" : kindFromExtension(asset.name || "")
                const id = String(asset.id || "")
                if (kind !== "" && id !== "") {
                    acceptedKind = kind
                    pendingAssetId = id
                    pendingUri = String(asset.get_url || asset.uri || ("asset://" + id))
                }
                return
            }
            const dragText = drag.getDataAsString("application/x-nodetool-drag")
            if (dragText) {
                try {
                    const parsed = JSON.parse(dragText)
                    if (parsed && parsed.type === "project-file" && parsed.payload && parsed.payload.path) {
                        acceptedKind = kindFromExtension(parsed.payload.path)
                        return
                    }
                } catch (e) {}
            }
            if (drag.urls && drag.urls.length === 1) {
                const rawUrl = String(drag.urls[0] || "")
                if (rawUrl.startsWith("file:")) acceptedKind = kindFromExtension(rawUrl)
            }
        }
        onEntered: drag => {
            inspectDrag(drag)
            if (acceptedKind !== "") drag.accept(Qt.CopyAction)
        }
        onExited: {
            acceptedKind = ""
            pendingAssetId = ""
            pendingUri = ""
        }
        onDropped: drop => {
            inspectDrag(drop)
            const kind = acceptedKind
            const assetId = pendingAssetId
            const uri = pendingUri
            acceptedKind = ""
            pendingAssetId = ""
            pendingUri = ""
            if (kind === "") return
            drop.accept(Qt.CopyAction)
            card.mediaDropped(kind, assetId, uri, drop.getDataAsString("application/x-nodetool-drag"), drop.urls)
        }
    }
    TapHandler {
        onTapped: card.selectRequested()
        onDoubleTapped: if (card.previewMedia) card.fullscreenRequested(card.previewClip ? "video" : "image", card.previewMedia)
    }

    ColumnLayout {
        id: body
        width: parent.width
        spacing: Ui.Metrics.none

        Item {
            id: media
            Layout.fillWidth: true
            Layout.preferredHeight: width / card.ratio
            clip: true
            Rectangle { anchors.fill: parent; color: Ui.Theme.actionHover }
            StableImage {
                id: still
                objectName: "shotCardImage_" + card.shot.id
                anchors.fill: parent
                source: card.previewClip ? card.thumbnail(card.previewClip) || card.thumbnail(card.shot.keyframe) : card.hasKeyframe ? card.thumbnail(card.shot.keyframe) : ""
                opacity: !card.playing && loaded ? 1 : 0
                visible: opacity > 0
                Behavior on opacity {
                    enabled: !Ui.Theme.reducedMotion
                    NumberAnimation { duration: Ui.Metrics.motionNormal; easing.type: Easing.OutCubic }
                }
                scale: hover.hovered && !Ui.Theme.reducedMotion ? 1.03 : 1
                Behavior on scale {
                    enabled: !Ui.Theme.reducedMotion
                    NumberAnimation { duration: Ui.Metrics.motionNormal; easing.type: Easing.OutCubic }
                }
                fillMode: Image.PreserveAspectCrop
            }
            Ui.Text {
                anchors.centerIn: parent
                width: parent.width - 2 * Ui.Metrics.md
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                visible: !card.previewClip && (!card.hasKeyframe || still.status === Image.Error)
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Disabled
                text: card.stillRendering ? "Rendering still…" : "No still yet"
            }
            Loader {
                anchors.fill: parent
                active: card.playing && !!card.previewClip && !!card.clipPlayer
                sourceComponent: card.clipPlayer
                onLoaded: {
                    item.durationMs = Qt.binding(() => { const seconds = Number(card.previewClip ? card.previewClip.duration : 0); return isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0 })
                    item.assetId = Qt.binding(() => card.assetId(card.previewClip))
                    item.togglePlay()
                }
            }
            Ui.ToolbarIconButton {
                objectName: "shotCardPlay_" + card.shot.id
                anchors.centerIn: parent
                visible: !!card.previewClip && !card.playing && !card.generating
                iconName: "playArrow"
                text: card.shot.slug ? card.shot.slug + " clip" : "Play clip"
                onClicked: card.playing = true
            }
            Rectangle {
                anchors.fill: parent
                visible: card.generating
                color: Ui.Theme.scrimMedia
                ColumnLayout {
                    anchors.centerIn: parent
                    spacing: Ui.Metrics.sm
                    Ui.BusyIndicator { Layout.alignment: Qt.AlignHCenter; running: card.generating }
                    Ui.EditorButton {
                        objectName: "shotCardCancel_" + card.shot.id
                        Layout.alignment: Qt.AlignHCenter
                        visible: !card.readOnly
                        density: Ui.EditorButton.Compact
                        iconName: "stop"
                        text: "Cancel"
                        onClicked: card.cancelRenderRequested()
                    }
                }
            }
            Rectangle {
                objectName: "shotCardMediaDropOverlay_" + card.shot.id
                anchors.fill: parent
                visible: card.mediaDropActive
                color: Ui.Theme.scrimMedia
                Rectangle {
                    anchors.centerIn: parent
                    width: Math.min(parent.width - 2 * Ui.Metrics.md, dropBadgeRow.implicitWidth + 2 * Ui.Metrics.md)
                    height: dropBadgeRow.implicitHeight + 2 * Ui.Metrics.sm
                    radius: Ui.Metrics.radiusControl
                    color: Ui.Theme.surfaceOverlay
                    border.width: Ui.Metrics.border
                    border.color: mediaDrop.acceptedKind !== "" ? Ui.Theme.accentPrimary : Ui.Theme.statusWarning
                    Row {
                        id: dropBadgeRow
                        anchors.centerIn: parent
                        spacing: Ui.Metrics.xs
                        Ui.Icon {
                            anchors.verticalCenter: parent.verticalCenter
                            size: Ui.Metrics.iconSm
                            name: mediaDrop.acceptedKind === "video" ? "movie"
                                : mediaDrop.acceptedKind === "image" ? "image" : "block"
                            tone: mediaDrop.acceptedKind !== "" ? Ui.Text.Primary : Ui.Text.Warning
                        }
                        Ui.Text {
                            anchors.verticalCenter: parent.verticalCenter
                            text: mediaDrop.acceptedKind === "video" ? "Drop to set clip"
                                : mediaDrop.acceptedKind === "image" ? "Drop to set still"
                                : "Drop an image or video"
                            role: Ui.Typography.SansLabel
                            tone: mediaDrop.acceptedKind !== "" ? Ui.Text.Primary : Ui.Text.Warning
                        }
                    }
                }
            }

            // The shot's actions on the media's top left, shown on hover or focus.
            Rectangle {
                objectName: "shotCardActions_" + card.shot.id
                x: Ui.Metrics.sm
                y: Ui.Metrics.sm
                width: actions.implicitWidth + 2 * Ui.Metrics.micro
                height: actions.implicitHeight + 2 * Ui.Metrics.micro
                radius: Ui.Metrics.radiusControl
                color: Ui.Theme.surfaceOverlay
                readonly property bool shown: hover.hovered || card.activeFocus || card.menu.opened
                opacity: shown ? 1 : 0
                visible: opacity > 0
                Behavior on opacity {
                    enabled: !Ui.Theme.reducedMotion
                    NumberAnimation { duration: Ui.Metrics.motionQuick; easing.type: Easing.OutCubic }
                }
                Row {
                    id: actions
                    anchors.centerIn: parent
                    spacing: Ui.Metrics.micro
                    Ui.Icon {
                        visible: card.draggable
                        anchors.verticalCenter: parent.verticalCenter
                        name: "dragIndicator"
                        size: Ui.Metrics.iconSm
                        tone: Ui.Text.Secondary
                        Accessible.name: "Drag to reorder"
                        DragHandler {
                            id: drag
                            target: null
                            onActiveChanged: active ? card.dragStarted() : card.dragEnded()
                        onCentroidChanged: if (active) card.dragMoved(parent.mapToItem(null, centroid.position.x, centroid.position.y))
                            cursorShape: Qt.ClosedHandCursor
                        }
                    }
                    Item {
                        id: timelineDragHandle
                        objectName: "shotCardTimelineDrag_" + card.shot.id
                        visible: card.canPlaceOnTimeline
                        anchors.verticalCenter: parent.verticalCenter
                        width: Ui.Metrics.compact
                        height: Ui.Metrics.compact
                        HoverHandler { id: timelineDragHover }
                        Ui.Icon {
                            anchors.centerIn: parent
                            name: "timeline"
                            size: Ui.Metrics.iconSm
                            tone: Ui.Text.Secondary
                        }
                        MouseArea {
                            anchors.fill: parent
                            preventStealing: true
                            cursorShape: timelineDragPoint.Drag.active ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                            property real pressX: 0
                            property real pressY: 0
                            onPressed: mouse => {
                                pressX = mouse.x
                                pressY = mouse.y
                                const pt = mapToItem(card, mouse.x, mouse.y)
                                timelineDragPoint.x = pt.x
                                timelineDragPoint.y = pt.y
                            }
                            onPositionChanged: mouse => {
                                if (!pressed) return
                                const pt = mapToItem(card, mouse.x, mouse.y)
                                timelineDragPoint.x = pt.x
                                timelineDragPoint.y = pt.y
                                if (!timelineDragPoint.Drag.active && Math.max(Math.abs(mouse.x - pressX), Math.abs(mouse.y - pressY)) >= Qt.styleHints.startDragDistance) {
                                    timelineDragPoint.Drag.active = true
                                }
                            }
                            onReleased: mouse => {
                                if (!timelineDragPoint.Drag.active) return
                                const pt = mapToItem(card, mouse.x, mouse.y)
                                timelineDragPoint.x = pt.x
                                timelineDragPoint.y = pt.y
                                timelineDragPoint.Drag.drop()
                                timelineDragPoint.Drag.active = false
                            }
                            onCanceled: {
                                if (timelineDragPoint.Drag.active) {
                                    timelineDragPoint.Drag.cancel()
                                    timelineDragPoint.Drag.active = false
                                }
                            }
                        }
                        Ui.Tooltip { trigger: timelineDragHandle; visible: timelineDragHandle.visible && timelineDragHover.hovered; text: "Drag shot onto timeline" }
                    }
                    Ui.ToolbarIconButton {
                        objectName: "shotCardPlace_" + card.shot.id
                        visible: card.canPlaceOnTimeline
                        iconName: "playlistAdd"
                        text: "Place at playhead"
                        description: "Place this shot at the playhead"
                        onClicked: card.placeAtPlayheadRequested()
                    }
                    Ui.ToolbarIconButton {
                        objectName: "shotCardCancelAction_" + card.shot.id
                        visible: card.generating && !card.readOnly
                        iconName: "stop"
                        text: "Cancel render"
                        description: "Stop rendering this shot"
                        onClicked: card.cancelRenderRequested()
                    }
                    Ui.ToolbarIconButton {
                        objectName: "shotCardEdit_" + card.shot.id
                        visible: !card.readOnly
                        iconName: "rename"
                        text: "Edit shot"
                        onClicked: card.editRequested()
                    }
                    Ui.ToolbarIconButton {
                        visible: !card.readOnly
                        iconName: "refresh"
                        text: "Regenerate still"
                        description: "Render a new still and pick its model"
                        enabled: !card.generating
                        onClicked: card.renderRequested("image")
                    }
                    Ui.ToolbarIconButton {
                        visible: !card.readOnly
                        iconName: "movieOutlined"
                        text: "Render clip"
                        description: card.clipNeedsStill ? "Render a still first" : "Render a clip and pick its model"
                        enabled: !card.generating && !card.clipNeedsStill
                        onClicked: card.renderRequested("video")
                    }
                    Ui.ToolbarIconButton {
                        visible: !!card.previewMedia && !card.generating
                        iconName: "fullscreen"
                        text: card.previewClip ? "View clip fullscreen" : "View still fullscreen"
                        description: "View fullscreen (double-click)"
                        onClicked: card.fullscreenRequested(card.previewClip ? "video" : "image", card.previewMedia)
                    }
                    Ui.ToolbarIconButton {
                        id: menuButton
                        objectName: "shotCardMenu_" + card.shot.id
                        iconName: "moreVert"
                        text: "Shot actions"
                        onClicked: card.menu.openAt(menuButton)
                    }
                }
            }

            Rectangle {
                objectName: "shotStatusPill_" + card.shot.id
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                anchors.margins: Ui.Metrics.md
                visible: card.pill !== "" && !card.playing
                width: pillText.implicitWidth + 2 * Ui.Metrics.sm
                height: pillText.implicitHeight + Ui.Metrics.xs
                radius: Ui.Metrics.radiusPill
                color: card.pill === "failed" ? Ui.Theme.statusErrorSurface : Ui.Theme.surfaceOverlay
                Ui.Text {
                    id: pillText
                    anchors.centerIn: parent
                    text: card.pill
                    role: Ui.Typography.SansCaption
                    tone: card.pill === "failed" ? Ui.Text.Error : card.generating ? Ui.Text.Info : Ui.Text.Secondary
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.lg
            spacing: Ui.Metrics.xs
            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm
                Ui.Text { text: card.caption || "Shot " + (card.shot.index + 1); role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary }
                Ui.Text {
                    objectName: "shotCardDuration_" + card.shot.id
                    visible: (card.shot.duration_seconds || 0) > 0
                    text: card.formatDuration(card.shot.duration_seconds || 0)
                    role: Ui.Typography.SansCaption
                    tone: Ui.Text.Secondary
                    Accessible.name: (card.shot.duration_seconds || 0) + ((card.shot.duration_seconds || 0) === 1 ? " second" : " seconds")
                }
                Item { Layout.fillWidth: true }
            }
            Ui.Text {
                Layout.fillWidth: true
                Layout.minimumHeight: Ui.Typography.pixelSize(Ui.Typography.SansLabel) * 2.7
                text: (card.shot.action || "").trim() || "No action described"
                role: Ui.Typography.SansLabel
                wrapMode: Text.Wrap
                maximumLineCount: 2
                elide: Text.ElideRight
            }
        }

        Rectangle {
            objectName: "shotRenderError_" + card.shot.id
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.lg
            Layout.topMargin: Ui.Metrics.none
            visible: card.failed
            implicitHeight: errorRow.implicitHeight + 2 * Ui.Metrics.sm
            radius: Ui.Metrics.radiusControl
            color: Ui.Theme.statusErrorSurface
            RowLayout {
                id: errorRow
                anchors.fill: parent
                anchors.margins: Ui.Metrics.sm
                Ui.Text { Layout.fillWidth: true; wrapMode: Text.Wrap; text: card.failureMessage; role: Ui.Typography.SansCaption; tone: Ui.Text.Error }
                Ui.EditorButton {
                    visible: !card.readOnly
                    density: Ui.EditorButton.Compact
                    text: "Retry"
                    onClicked: card.renderRequested(card.shot.keyframe ? "video" : "image")
                }
            }
        }
    }

    // Kept out of the layout: a popup child adds space to a layout.
    property Ui.ContextMenu menu: Ui.ContextMenu {
        objectName: "shotCardActionsMenu"
        Ui.MenuItem { objectName: "shotCardPlaceMenuItem"; text: "Place at playhead"; visible: card.placeable; enabled: card.canPlaceOnTimeline; onTriggered: card.placeAtPlayheadRequested() }
        Ui.MenuItem { objectName: "shotCardCancelMenuItem"; text: "Cancel render"; visible: card.generating && !card.readOnly; onTriggered: card.cancelRenderRequested() }
        Ui.MenuItem { text: "Render still…"; visible: !card.readOnly; enabled: !card.generating; onTriggered: card.renderRequested("image") }
        Ui.MenuItem { text: "Render clip…"; visible: !card.readOnly; enabled: !card.generating && !card.clipNeedsStill; onTriggered: card.renderRequested("video") }
        Ui.MenuItem { objectName: "shotCardDuplicate"; text: "Duplicate shot"; visible: !card.readOnly; onTriggered: card.duplicateRequested() }
        Ui.MenuItem { text: "Move earlier"; visible: card.reorderable && !(card.placeInScene.first && card.placeInScene.last); enabled: !card.placeInScene.first; onTriggered: card.nudgeRequested(-1) }
        Ui.MenuItem { text: "Move later"; visible: card.reorderable && !(card.placeInScene.first && card.placeInScene.last); enabled: !card.placeInScene.last; onTriggered: card.nudgeRequested(1) }
        Ui.MenuItem { objectName: "shotCardDelete"; text: "Delete shot"; visible: !card.readOnly; textTone: Ui.Text.Error; onTriggered: card.deleteRequested() }
    }
}
