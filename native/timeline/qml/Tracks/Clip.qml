// Mirrors web/src/components/timeline/Tracks/Clip.tsx: the clip's place in
// the lane and its gestures. ClipBody draws it.
//
// A press on the body starts a move and a press on a trim handle a trim; the
// ClipGestureController runs both (useClipDrag.ts, useClipTrim.ts), takes
// the pointer, and applies the edit to the model as the pointer moves, so
// this item only follows its clip's startMs. A move shows its steps through
// the controller's live list and writes the model only when needed. The clip under a gesture is
// pinned in its LaneClipModel (D28) through the controller's activeClipId.
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Item {
    id: clipItem
    required property string clipId
    required property string name
    required property double startMs
    required property double durationMs
    required property string mediaType
    required property bool hidden
    required property bool locked
    required property double fadeInMs
    required property double fadeOutMs
    required property string fadeInShape
    required property string fadeOutShape
    required property string transitionType
    required property double transitionMs
    required property string mediaSource
    required property double inPointMs
    required property double sourceOutMs

    required property string labelColor
    required property double loopLengthMs
    required property double speedMultiplier
    required property bool speedBaked
    required property bool hasEffects
    required property bool hasAnimations
    required property bool hasTimeRemap
    required property string audioRole
    required property string status

    required property string takeBadge
    required property string activeTakeLabel
    required property bool hasActiveTake
    required property bool activeTakeDrifting
    property bool layerChrome: false
    readonly property bool chromeDetail: clipBody.interactiveDetails || underGesture || activeFocus || transitionMs > 0
    property int stackOrder: 0
    property int stackCount: 0
    property bool laneActive: true
    property bool laneInViewport: true
    property double laneHeight: TimelineMetrics.trackHeight
    property bool trackLocked: false
    property bool mutedTrack: false
    property string trackColor
    property string nameSuffix: ""
    property TimelineViewState viewState
    property ClipGestureController gestures

    readonly property double msPerPx: visible && viewState ? viewState.msPerPx : 10
    readonly property bool interactionLocked: locked || trackLocked
    ClipInteractionState { id: interaction; gestures: clipItem.gestures; clipId: clipItem.clipId }
    readonly property bool selected: interaction.selected
    readonly property bool keepDelegate: activeFocus || clipBody.detailGestureActive || clipBody.detailFocusActive || clipBody.detailMenuActive
    readonly property bool underGesture: clipId !== "" && gestures !== null && gestures.activeClipId === clipId
    property int toolPreviewHandlerRuns: 0
    // JSON data from the document, controller, or shared JavaScript API.
    readonly property gestureFeedback toolPreview: interaction.previewFeedback
    onToolPreviewChanged: ++toolPreviewHandlerRuns
    // MIN_TRIM_HANDLE_CLIP_WIDTH_PX: the two 8 px grips leave 12 px of body.
    readonly property bool trimHandles: width >= 28

    visible: laneActive && clipId !== ""
    enabled: visible
    activeFocusOnTab: activeFocus || (visible && clipBody.inViewport)
    Accessible.role: Accessible.ListItem
    Accessible.name: name
    Accessible.ignored: !clipBody.inViewport
    onActiveFocusChanged: {
        if (activeFocus && gestures && clipId !== "" && !selected) { gestures.selectClip(clipId) }
    }
    objectName: visible ? "clip-" + clipId : "pooledClip"
    property string previousClipId: ""
    signal identityReleased(string previousId)
    onClipIdChanged: {
        finishPointer()
        if (activeFocus && gestures) { gestures.forceActiveFocus() }
        if (gestures && previousClipId !== "") { gestures.clearToolHover(previousClipId) }
        if (previousClipId !== "") { identityReleased(previousClipId) }
        previousClipId = clipId
        toolPreviewHandlerRuns = 0
        hoverIdentityValid = false
    }
    onVisibleChanged: {
        if (!visible && gestures && previousClipId !== "") { gestures.clearToolHover(previousClipId) }
    }
    function releaseIdentity(): void {
        finishPointer()
        if (activeFocus && gestures) { gestures.forceActiveFocus() }
        if (gestures && previousClipId !== "") { gestures.clearToolHover(previousClipId) }
        if (previousClipId !== "") { identityReleased(previousClipId) }
    }
    // A move or trim shows its steps through the controller's live list until
    // the document has them.
    readonly property bool liveActive: visible && gestures && gestures.liveRevision >= 0 && gestures.liveStartMs(clipId) >= 0
    readonly property double liveStartMs: liveActive && gestures.liveRevision >= 0 ? gestures.liveStartMs(clipId) : -1
    readonly property double liveDurationMs: liveActive && gestures.liveRevision >= 0 ? gestures.liveDurationMs(clipId) : -1
    readonly property double liveInPointMs: liveActive && gestures.liveRevision >= 0 ? gestures.liveInPointMs(clipId) : -1
    readonly property double liveSourceOutMs: liveActive && gestures.liveRevision >= 0 ? gestures.liveSourceOutMs(clipId) : -1
    readonly property double effectiveStartMs: liveStartMs >= 0 ? liveStartMs : startMs
    readonly property double effectiveDurationMs: liveDurationMs >= 0 ? liveDurationMs : durationMs
    x: effectiveStartMs / msPerPx
    y: TimelineMetrics.regionInset
    width: Math.max(4, effectiveDurationMs / msPerPx)       // MIN_CLIP_WIDTH_PX
    height: Math.max(0, laneHeight - 2 * TimelineMetrics.regionInset)
    z: underGesture ? TimelineMetrics.clipBodyLayer + stackCount : Ui.Metrics.layerContent + stackOrder
    opacity: mutedTrack ? TimelineMetrics.regionDimmedOpacity : 1

    ClipBody {
        id: clipBody
        layerChrome: clipItem.layerChrome
        laneInViewport: clipItem.laneInViewport
        z: TimelineMetrics.clipBodyLayer
        takeBadge: clipItem.takeBadge
        activeTakeLabel: clipItem.activeTakeLabel
        hasActiveTake: clipItem.hasActiveTake
        activeTakeDrifting: clipItem.activeTakeDrifting
        clipId: clipItem.clipId
        startMs: clipItem.effectiveStartMs
        labelColor: clipItem.labelColor
        trackColor: clipItem.trackColor
        nameSuffix: clipItem.nameSuffix
        loopLengthMs: clipItem.loopLengthMs
        speedMultiplier: clipItem.speedMultiplier
        speedBaked: clipItem.speedBaked
        hasEffects: clipItem.hasEffects
        hasAnimations: clipItem.hasAnimations
        hasTimeRemap: clipItem.hasTimeRemap
        audioRole: clipItem.audioRole
        status: clipItem.status
        timeline: clipItem.gestures ? clipItem.gestures.timeline : null
        gestures: clipItem.gestures
        anchors.fill: parent
        name: clipItem.name
        mediaType: clipItem.mediaType
        durationMs: clipItem.effectiveDurationMs
        msPerPx: clipItem.msPerPx
        hovered: hover.hovered && clipItem.hoverIdentityValid
            && (!clipItem.gestures || clipItem.gestures.activeClipId === "" || clipItem.underGesture)
        selected: clipItem.selected
        disabled: clipItem.hidden
        locked: clipItem.interactionLocked
        fadeInMs: clipItem.fadeInMs
        fadeOutMs: clipItem.fadeOutMs
        fadeInShape: clipItem.fadeInShape
        fadeOutShape: clipItem.fadeOutShape
        transitionType: clipItem.transitionType
        transitionMs: clipItem.transitionMs
        mediaSource: clipItem.mediaSource
        inPointMs: clipItem.liveInPointMs >= 0 ? clipItem.liveInPointMs : clipItem.inPointMs
        sourceOutMs: clipItem.liveSourceOutMs >= 0 ? clipItem.liveSourceOutMs : clipItem.sourceOutMs
        contentX: clipItem.x
        viewState: clipItem.viewState
        // Only a clip with a transition reads the scroll.
        visibleFromPx: clipItem.transitionMs > 0 && clipItem.viewState ? clipItem.viewState.scrollLeftPx - clipItem.x : 0
        visibleToPx: clipItem.transitionMs > 0 && clipItem.viewState
                     ? clipItem.viewState.scrollLeftPx + clipItem.viewState.viewportWidthPx - clipItem.x : width
    }

    signal clipMenuRequested(var context, Item area, real areaX, real areaY)
    signal editPointMenuRequested(string clipId, string edge, Item area, real areaX, real areaY)
    property bool hoverIdentityValid: true
    HoverHandler {
        id: hover
        onPointChanged: clipItem.hoverIdentityValid = true
        onHoveredChanged: if (hovered) { clipItem.hoverIdentityValid = true }
    }

    Loader {
        active: clipItem.clipId !== "" && !!clipItem.gestures && clipItem.gestures.trimSourceClipId === clipItem.clipId
        z: TimelineMetrics.trimHandleLayer
        sourceComponent: Item {
            id: sourceGuide
            objectName: "trimSourceGuide-" + clipItem.clipId
            // JSON data from the document, controller, or shared JavaScript API.
            readonly property gestureFeedback range: clipItem.gestures.sourceFeedback
            visible: range.clipId === clipItem.clipId
            readonly property real sourceX: ((range.startMs || 0) - clipItem.effectiveStartMs) / clipItem.msPerPx
            readonly property real sourceEndX: ((range.endMs || 0) - clipItem.effectiveStartMs) / clipItem.msPerPx
            Rectangle {
                visible: sourceGuide.range.hasSource === true && sourceGuide.range.bounded === true
                objectName: "trimSourceExtent-" + clipItem.clipId
                x: sourceGuide.sourceX
                width: Math.max(0, sourceGuide.sourceEndX - x)
                height: Ui.Metrics.border
                color: Ui.Theme.statusWarning
            }
            Rectangle {
                visible: sourceGuide.range.hasSource === true
                x: sourceGuide.sourceX
                width: Ui.Metrics.border
                height: Ui.Metrics.md
                color: Ui.Theme.statusWarning
            }
            Rectangle {
                visible: sourceGuide.range.bounded === true
                x: sourceGuide.sourceEndX
                width: Ui.Metrics.border
                height: Ui.Metrics.md
                color: Ui.Theme.statusWarning
            }
            Ui.Surface {
                objectName: "trimLimitFeedback-" + clipItem.clipId
                visible: sourceGuide.range.limitReason !== undefined && sourceGuide.range.limitReason !== ""
                variant: Ui.Surface.Overlay
                readonly property real leftBound: clipItem.viewState ? clipItem.viewState.scrollLeftPx - clipItem.x : 0
                readonly property real viewportWidth: clipItem.viewState ? clipItem.viewState.viewportWidthPx : clipItem.width
                width: Math.min(viewportWidth, reasonText.implicitWidth + 2 * Ui.Metrics.md)
                height: reasonText.implicitHeight + 2 * Ui.Metrics.sm
                x: Math.max(leftBound, Math.min(leftBound + viewportWidth - width,
                            (sourceGuide.range.edge === "start" ? 0 : clipItem.width) + Ui.Metrics.sm))
                y: Ui.Metrics.md
                Ui.Text {
                    id: reasonText
                    x: Ui.Metrics.md
                    y: Ui.Metrics.sm
                    width: parent.width - 2 * Ui.Metrics.md
                    text: sourceGuide.range.limitReason || ""
                    role: Ui.Typography.SansCaption
                    wrapMode: Text.Wrap
                }
            }
        }
    }

    function slotHit(area: Item, x: real, y: real, button: int): MouseArea {
        return ClipDelegateTools.slotHit(clipBody, area, x, y, button) as MouseArea
    }
    function cursorFor(part: string, pressed: bool, area: MouseArea): int {
        if (part !== "body" && area.containsMouse) {
            const owner = slotHit(area, area.mouseX, area.mouseY, Qt.LeftButton)
            if (owner) return owner.cursorShape
        }
        if (interactionLocked || (toolPreview.clipId === clipId && toolPreview.available === false)) return Qt.ForbiddenCursor
        const tool = gestures ? gestures.activeTool : "select"
        if (tool === "cut" || tool === "zoom") return Qt.CrossCursor
        if (tool === "range") return Qt.IBeamCursor
        if (tool === "slip") return Qt.SplitHCursor
        if (tool === "slide") return Qt.SizeHorCursor
        if (tool === "trackSelect" || tool === "trackSelectBackward") return Qt.SizeAllCursor
        if (tool === "hand") return pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor
        if (part !== "body") return tool === "roll" ? Qt.SplitHCursor : Qt.SizeHorCursor
        return pressed || (underGesture && gestures.gestureKind === "move") ? Qt.ClosedHandCursor : Qt.OpenHandCursor
    }
    function updateToolPreview(part: string, area: MouseArea, modifiers: int): void {
        if (!gestures) return
        if (part !== "body" && slotHit(area, area.mouseX, area.mouseY, Qt.LeftButton)) {
            gestures.clearToolHover(clipId)
            return
        }
        const sceneX = ClipDelegateTools.sceneX(area, area.mouseX, area.mouseY)
        const sceneY = ClipDelegateTools.sceneY(area, area.mouseX, area.mouseY)
        gestures.updateToolHover(clipId, part, sceneX, sceneY, modifiers)
    }
    Connections {
        target: clipItem.gestures
        function onOptionsChanged() {
            if (startArea.containsMouse) clipItem.updateToolPreview("start", startArea, 0)
            else if (endArea.containsMouse) clipItem.updateToolPreview("end", endArea, 0)
            else if (bodyArea.containsMouse) clipItem.updateToolPreview("body", bodyArea, 0)
        }
    }
    Rectangle {
        objectName: "razorPreview-" + clipItem.clipId
        visible: clipItem.toolPreview.hasTime && !!clipItem.gestures && clipItem.gestures.previewsCut(clipItem.clipId)
        x: ((clipItem.toolPreview.timeMs || 0) - clipItem.startMs) / clipItem.msPerPx
        width: Ui.Metrics.focus
        height: parent.height
        z: TimelineMetrics.trimHandleLayer
        color: Ui.Theme.statusWarning
    }

    property MouseArea forwardedFade: null
    function captureLazyFade(area: MouseArea, mouse: MouseEvent): bool {
        if (mouse.button !== Qt.LeftButton || interactionLocked || !clipBody.showFades || width < 32) { return false }
        const point = ClipDelegateTools.localPoint(area, clipBody, mouse.x, mouse.y)
        const margin = clipBody.fadeGripMargin
        const radius = clipBody.fadeGripSize / 2 + margin
        if (point.y < -margin || point.y > clipBody.fadeGripSize + margin
            || (Math.abs(point.x - clipBody.fadeGripCenter("in")) > radius
                && Math.abs(point.x - clipBody.fadeGripCenter("out")) > radius)) { return false }
        if (slotHit(area, mouse.x, mouse.y, mouse.button)) { return false }
        clipBody.detailGestureActive = true
        const owner = slotHit(area, mouse.x, mouse.y, mouse.button)
        if (!owner) { clipBody.detailGestureActive = false; return false }
        forwardedFade = owner
        ClipDelegateTools.beginFade(owner, ClipDelegateTools.sceneX(area, mouse.x, mouse.y))
        return true
    }
    function movePointer(part: string, area: MouseArea, mouse: MouseEvent): void {
        if (forwardedFade) { ClipDelegateTools.moveFade(forwardedFade, ClipDelegateTools.sceneX(area, mouse.x, mouse.y)) }
        else { updateToolPreview(part, area, mouse.modifiers) }
    }
    function finishPointer(): void {
        const owner = forwardedFade
        forwardedFade = null
        if (owner) { ClipDelegateTools.finishFade(owner) }
    }

    function press(part: string, mouse: MouseEvent, area: MouseArea): void {
        hoverIdentityValid = true
        if (!clipItem.gestures) return
        if (part !== "body" && part !== "loop" && slotHit(area, mouse.x, mouse.y, mouse.button)) {
            mouse.accepted = false
            return
        }
        const sceneX = ClipDelegateTools.sceneX(area, mouse.x, mouse.y)
        const sceneY = ClipDelegateTools.sceneY(area, mouse.x, mouse.y)
        clipItem.gestures.pressClip(clipItem.clipId, part, sceneX, sceneY, mouse.modifiers)
    }

    MouseArea {
        id: bodyArea
        objectName: "clipBodyArea"
        anchors.fill: parent
        acceptedButtons: Qt.LeftButton | Qt.RightButton
        hoverEnabled: true
        cursorShape: clipItem.cursorFor("body", pressed, this)
        onEntered: clipItem.updateToolPreview("body", this, 0)
        onPositionChanged: function(mouse: MouseEvent): void { clipItem.movePointer("body", this, mouse) }
        onReleased: clipItem.finishPointer()
        onCanceled: clipItem.finishPointer()
        onExited: if (clipItem.gestures) clipItem.gestures.clearToolHover(clipItem.clipId)
        onPressed: function(mouse: MouseEvent): void {
            if (clipItem.captureLazyFade(this, mouse)) { return }
            if (mouse.button === Qt.RightButton) {
                if (clipItem.gestures && clipItem.gestures.parent) clipItem.gestures.parent.forceActiveFocus(Qt.MouseFocusReason)
                if (clipItem.gestures && !clipItem.selected) clipItem.gestures.selectClip(clipItem.clipId)
                const clock = clipItem.gestures ? clipItem.gestures.clock : null
                const context = { clipId: clipItem.clipId, clip: { id: clipItem.clipId, startMs: clipItem.startMs, durationMs: clipItem.durationMs,
                                     mediaType: clipItem.gestures ? clipItem.gestures.clipMediaType(clipItem.clipId) : clipItem.mediaType, trackId: clipItem.gestures ? clipItem.gestures.clipTrack(clipItem.clipId) : "",
                                     name: clipItem.name, linkId: clipItem.gestures ? clipItem.gestures.clipLinkIdFor(clipItem.clipId) : "", locked: clipItem.locked, hidden: clipItem.hidden, muted: clipItem.gestures ? clipItem.gestures.clipMuted(clipItem.clipId) : false,
                                     fadeInMs: clipItem.fadeInMs, fadeOutMs: clipItem.fadeOutMs,
                                     transitionIn: {durationMs: clipItem.transitionMs}, loopLengthMs: clipItem.loopLengthMs,
                                     timeRemap: clipItem.hasTimeRemap },
                                     clipIds: clipItem.gestures ? clipItem.gestures.selection : [clipItem.clipId], mediaType: clipItem.mediaType,
                                     selectedIds: clipItem.gestures ? clipItem.gestures.selection : [],
                                     playheadMs: clock ? clock.time : 0,
                                     editable: !clipItem.interactionLocked }
                clipItem.clipMenuRequested(context, bodyArea, mouse.x, mouse.y)
            } else clipItem.press("body", mouse, bodyArea)
        }
    }
    // The edit point E and the keyboard trims act on.
    Rectangle {
        objectName: "clipSelectedEdit"
        readonly property string edge: clipItem.gestures && clipItem.gestures.selectedEditClipId === clipItem.clipId
            ? clipItem.gestures.selectedEditEdge : ""
        z: TimelineMetrics.trimHandleLayer
        visible: edge !== ""
        x: edge === "end" ? parent.width - width : 0
        width: Ui.Metrics.xs
        height: parent.height
        color: Ui.Theme.accentPrimary
    }
    // The trim grips (TRIM_HANDLE_WIDTH_PX), over the body.
    MouseArea {
        id: startArea
        objectName: "clipTrimStart"
        z: TimelineMetrics.trimHandleLayer
        visible: clipItem.trimHandles
        width: 8
        height: parent.height
        acceptedButtons: clipItem.interactionLocked ? Qt.LeftButton : Qt.LeftButton | Qt.RightButton
        hoverEnabled: true
        cursorShape: clipItem.cursorFor("start", pressed, this)
        onEntered: clipItem.updateToolPreview("start", this, 0)
        onPositionChanged: function(mouse: MouseEvent): void { clipItem.movePointer("start", this, mouse) }
        onReleased: clipItem.finishPointer()
        onCanceled: clipItem.finishPointer()
        onExited: if (clipItem.gestures) clipItem.gestures.clearToolHover(clipItem.clipId)
        onPressed: function(mouse: MouseEvent): void {
            if (clipItem.captureLazyFade(startArea, mouse)) { return }
            if (mouse.button === Qt.RightButton) clipItem.editPointMenuRequested(clipItem.clipId, "start", startArea, mouse.x, mouse.y)
            else clipItem.press("start", mouse, startArea)
        }
    }
    MouseArea {
        id: endArea
        objectName: "clipTrimEnd"
        z: TimelineMetrics.trimHandleLayer
        visible: clipItem.trimHandles
        x: parent.width - width
        width: 8
        height: parent.height
        acceptedButtons: clipItem.interactionLocked ? Qt.LeftButton : Qt.LeftButton | Qt.RightButton
        hoverEnabled: true
        cursorShape: clipItem.cursorFor("end", pressed, this)
        onEntered: clipItem.updateToolPreview("end", this, 0)
        onPositionChanged: function(mouse: MouseEvent): void { clipItem.movePointer("end", this, mouse) }
        onReleased: clipItem.finishPointer()
        onCanceled: clipItem.finishPointer()
        onExited: if (clipItem.gestures) clipItem.gestures.clearToolHover(clipItem.clipId)
        onPressed: function(mouse: MouseEvent): void {
            if (clipItem.captureLazyFade(endArea, mouse)) { return }
            if (mouse.button === Qt.RightButton) clipItem.editPointMenuRequested(clipItem.clipId, "end", endArea, mouse.x, mouse.y)
            else clipItem.press("end", mouse, endArea)
        }
    }
    MouseArea {
        id: loopGrip
        objectName: "musicClipLoopHandle-" + clipItem.clipId
        // The upper right corner, as in a DAW: the loop tool above, the trim grip below it.
        anchors.right: parent.right
        anchors.top: parent.top
        width: Ui.Metrics.iconSm
        height: Math.min(TimelineMetrics.clipNameBandHeight, parent.height / 2)
        z: TimelineMetrics.trimHandleLayer
        hoverEnabled: true
        visible: clipItem.trimHandles && !!clipItem.gestures && clipItem.gestures.keymapContext === "music"
            && clipItem.gestures.activeTool === "select" && !clipItem.interactionLocked
            && ["audio", "midi"].includes(clipItem.mediaType) && !clipItem.hasTimeRemap
        cursorShape: Qt.SizeHorCursor
        acceptedButtons: Qt.LeftButton
        // The grip shows on a hovered or selected clip and stays a hit target otherwise.
        Rectangle {
            anchors.fill: parent
            radius: Ui.Metrics.micro
            color: TimelineVisuals.alphaColor(TimelineVisuals.clipText, loopGrip.pressed ? 0.45 : loopGrip.containsMouse ? 0.32 : 0.18)
            opacity: hover.hovered || clipItem.selected || loopGrip.pressed ? 1 : 0
            Ui.Icon { anchors.centerIn: parent; name: "repeat"; size: Ui.Metrics.iconXs - Ui.Metrics.xs; domainColor: TimelineVisuals.clipText }
        }
        onPressed: function(mouse: MouseEvent): void { clipItem.press("loop", mouse, this) }
    }

}
