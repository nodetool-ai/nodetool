// Viewport 3D camera drag overlay for model3d clips (Phase 4 of native/timeline/docs/model3d-plan.md).
// Sits in PreviewArea.qml alongside TransformGizmoOverlay.qml and captures Alt-drag/Alt-wheel
// (or direct drag/wheel when cameraToolActive is enabled) without blocking 2D gizmo input otherwise.
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.TimelinePlayer
import NodeTool.UiPrimitives as Ui

Item {
    id: overlay
    objectName: "model3dCameraOverlay"

    // Injected by SlotItems in PreviewArea.qml, or set directly by host/tests.
    property TimelineModel timeline: null
    property PlaybackClock clock: null
    property QtObject gestures: null
    property MonitorViewState monitor: null
    // Optional explicit clip ID override (otherwise follows single selection in gestures).
    property string clipIdOverride: ""
    // True when the 3D Camera tool or inspector "Camera drag" toggle is active.
    property bool cameraToolActive: false
    // Optional Stage 2 C++ bridge for direct preview camera updates without touching document state:
    //   setPreviewCamera(clipId, cameraObject)
    //   clearPreviewCamera(clipId)
    property QtObject cameraBridge: null

    signal previewCameraChanged(string clipId, var camera)
    signal cameraCommitted(string clipId, var camera)

    readonly property TimelineModel activeTimeline: timeline || discoveredTimeline
    readonly property PlaybackClock activeClock: clock || discoveredClock
    readonly property QtObject activeGestures: gestures || discoveredGestures
    readonly property list<string> selection: activeGestures && activeGestures.selection ? activeGestures.selection : []
    readonly property string selectedClipId: clipIdOverride !== ""
        ? clipIdOverride
        : (selection && selection.length === 1 ? String(selection[0]) : "")

    property TimelineModel discoveredTimeline: null
    property PlaybackClock discoveredClock: null
    property QtObject discoveredGestures: null

    readonly property bool toolModeOn: cameraToolActive
        || (activeCameraBridge !== null && activeCameraBridge !== undefined && activeCameraBridge.cameraDragEnabled === true)
        || (activeGestures !== null && activeGestures !== undefined && (activeGestures.activeTool === "camera3d" || activeGestures.model3dCameraDrag === true))
    readonly property QtObject activeCameraBridge: cameraBridge || defaultCameraBridge

    function currentClip() { return inspector.clip || ({}) }
    function currentStyle() { return currentClip().model3dStyle || ({}) }
    function currentCamera() { return currentStyle().camera || ({}) }
    function parseJsonObject(text) { return text !== "" ? JSON.parse(text) : null }

    readonly property bool locked: inspector.locked
    readonly property string cameraMode: currentCamera().mode || "orbit"
    readonly property bool clipEligible: currentClip().mediaType === "model3d"
        && !locked
        && (cameraMode === "orbit" || cameraMode === "free")

    property bool dragging: false
    property bool wheelActive: false
    readonly property bool gesturing: dragging || wheelActive
    property string readoutText: ""

    property string dragKind: ""
    property real dragStartX: 0
    property real dragStartY: 0
    property bool dragMoved: false
    property string gestureStartStyleJson: ""
    property string gestureStartCameraJson: ""
    property string gestureLiveCameraJson: ""
    property string gestureClipId: ""
    property bool gestureOpen: false

    function discoverHost() {
        let foundMonitor = null
        let foundTimeline = null
        let foundClock = null
        let foundGestures = null
        for (let item = parent; item; item = item.parent) {
            if (!foundMonitor && item.monitor !== undefined)
                foundMonitor = item.monitor
            if (!foundTimeline && item.timeline !== undefined)
                foundTimeline = item.timeline
            if (!foundClock && item.clock !== undefined)
                foundClock = item.clock
            if (!foundGestures && item.gestures !== undefined)
                foundGestures = item.gestures
        }
        if (monitor === null && foundMonitor)
            monitor = foundMonitor
        discoveredTimeline = foundTimeline
        discoveredClock = foundClock
        discoveredGestures = foundGestures
    }

    Component.onCompleted: discoverHost()
    onParentChanged: discoverHost()
    Component.onDestruction: {
        flushWheel()
        cancelActiveGesture()
    }

    Model3dBridge {
        id: defaultCameraBridge
        objectName: "model3dCameraDefaultBridge"
        metadataEnabled: false
        timeline: overlay.activeTimeline
        clipId: overlay.selectedClipId
    }

    ClipInspectorController {
        id: inspector
        objectName: "model3dCameraInspector"
        active: overlay.visible
        timeline: overlay.activeTimeline
        clock: overlay.activeClock
        clipId: overlay.selectedClipId
    }

    InspectorEdits {
        id: edits
        model: overlay.activeTimeline
    }

    Timer {
        id: wheelCommitTimer
        interval: 250
        repeat: false
        onTriggered: overlay.flushWheel()
    }

    // ── Pure camera math matching model3dOrbitGesture.ts / model3dFreeCameraGesture.ts ──

    function clamp(v, lo, hi) {
        return Math.min(hi, Math.max(lo, v))
    }

    function wrapDegrees(deg) {
        return ((deg % 360) + 360) % 360
    }

    function fovToFocalLengthMm(fovDeg) {
        const clamped = clamp(fovDeg, 1e-6, 179.999)
        return 12 / Math.tan((clamped * Math.PI / 180) / 2)
    }

    function focalLengthMmToFovDeg(mm) {
        return (2 * Math.atan(12 / Math.max(mm, 1e-6))) * 180 / Math.PI
    }

    function orbitOffset(azimuthDeg, elevationDeg, distance) {
        const deg = Math.PI / 180
        const az = azimuthDeg * deg
        const el = clamp(elevationDeg, -89.9, 89.9) * deg
        return [
            distance * Math.cos(el) * Math.sin(az),
            distance * Math.sin(el),
            distance * Math.cos(el) * Math.cos(az)
        ]
    }

    function freeCameraBasis(position, target, rollDeg) {
        const dx = target[0] - position[0]
        const dy = target[1] - position[1]
        const dz = target[2] - position[2]
        const dist = Math.hypot(dx, dy, dz)
        const forward = dist > 1e-9 ? [dx / dist, dy / dist, dz / dist] : [0, 0, -1]
        const fx = forward[0], fy = forward[1], fz = forward[2]
        // cross(forward, [0, 1, 0]) = [-fz, 0, fx]
        const flatX = -fz, flatY = 0, flatZ = fx
        const flatLen = Math.hypot(flatX, flatY, flatZ)
        const r0 = flatLen > 1e-6 ? [flatX / flatLen, flatY / flatLen, flatZ / flatLen] : [1, 0, 0]
        // cross(r0, forward)
        const u0 = [
            r0[1] * fz - r0[2] * fy,
            r0[2] * fx - r0[0] * fz,
            r0[0] * fy - r0[1] * fx
        ]
        const rad = (rollDeg || 0) * Math.PI / 180
        const c = Math.cos(rad)
        const s = Math.sin(rad)
        return {
            forward: forward,
            right: [
                c * r0[0] + s * u0[0],
                c * r0[1] + s * u0[1],
                c * r0[2] + s * u0[2]
            ],
            up: [
                c * u0[0] - s * r0[0],
                c * u0[1] - s * r0[1],
                c * u0[2] - s * r0[2]
            ]
        }
    }

    function normalizedCamera(sourceCam) {
        const cam = Object.assign({
            mode: "orbit",
            azimuthDeg: 45,
            elevationDeg: 25,
            fovDeg: 35,
            zoom: 1
        }, sourceCam || ({}))
        cam.azimuthDeg = Number(cam.azimuthDeg)
        cam.elevationDeg = Number(cam.elevationDeg)
        cam.fovDeg = Number(cam.fovDeg)
        cam.zoom = Number(cam.zoom)
        const isVec3 = v => !!v && typeof v === "object" && typeof v.length === "number" && v.length === 3
        if (isVec3(cam.targetOffset))
            cam.targetOffset = [Number(cam.targetOffset[0]), Number(cam.targetOffset[1]), Number(cam.targetOffset[2])]
        if (isVec3(cam.position))
            cam.position = [Number(cam.position[0]), Number(cam.position[1]), Number(cam.position[2])]
        else if (cam.mode === "free")
            cam.position = [0, 1.6, 5]
        if (isVec3(cam.target))
            cam.target = [Number(cam.target[0]), Number(cam.target[1]), Number(cam.target[2])]
        else if (cam.mode === "free")
            cam.target = [0, 1, 0]
        if (cam.mode === "free")
            cam.rollDeg = cam.rollDeg !== undefined ? Number(cam.rollDeg) : 0
        return cam
    }

    function normalizedStyleWithCamera(baseStyle, nextCamera) {
        const style = Object.assign({
            lighting: "studio",
            lightIntensity: 1
        }, baseStyle || ({}))
        style.animation = Object.assign({ loop: true, speed: 1 }, style.animation || ({}))
        if (!style.background)
            style.background = { transparent: true }
        style.camera = nextCamera
        return style
    }

    function orbitFromDrag(startCam, dx, dy, frameHeight) {
        const degPerPx = 360 / Math.max(frameHeight, 1)
        const next = normalizedCamera(startCam)
        next.azimuthDeg = wrapDegrees(startCam.azimuthDeg - dx * degPerPx)
        next.elevationDeg = clamp(startCam.elevationDeg + dy * degPerPx, -89, 89)
        return next
    }

    function orbitPanFromDrag(startCam, dx, dy, frameHeight) {
        const next = normalizedCamera(startCam)
        const offset = startCam.targetOffset && typeof startCam.targetOffset === "object" && startCam.targetOffset.length === 3
            ? startCam.targetOffset : [0, 0, 0]
        const eyeOffset = orbitOffset(startCam.azimuthDeg, startCam.elevationDeg, 1)
        const basis = freeCameraBasis(eyeOffset, [0, 0, 0], 0)
        const scale = 2 / (Math.max(startCam.zoom, 0.05) * Math.max(frameHeight, 1))
        next.targetOffset = [
            offset[0] + (-dx * basis.right[0] + dy * basis.up[0]) * scale,
            offset[1] + (-dx * basis.right[1] + dy * basis.up[1]) * scale,
            offset[2] + (-dx * basis.right[2] + dy * basis.up[2]) * scale
        ]
        return next
    }

    function orbitZoomFromWheel(baseCam, browserDeltaY) {
        const next = normalizedCamera(baseCam)
        const factor = Math.pow(0.95, browserDeltaY * 0.01)
        next.zoom = clamp(baseCam.zoom * factor, 0.05, 100)
        return next
    }

    function freeOrbitFromDrag(startCam, dx, dy, frameHeight) {
        const next = normalizedCamera(startCam)
        const pos = next.position
        const tgt = next.target
        const ox = pos[0] - tgt[0], oy = pos[1] - tgt[1], oz = pos[2] - tgt[2]
        const distance = Math.max(Math.hypot(ox, oy, oz), 0.01)
        const rad = Math.PI / 180
        const azDeg = Math.atan2(ox, oz) / rad
        const elDeg = Math.asin(clamp(oy / distance, -1, 1)) / rad
        const degPerPx = 360 / Math.max(frameHeight, 1)
        const rotated = orbitOffset(azDeg - dx * degPerPx, clamp(elDeg + dy * degPerPx, -89, 89), distance)
        next.position = [tgt[0] + rotated[0], tgt[1] + rotated[1], tgt[2] + rotated[2]]
        return next
    }

    function freeLookFromDrag(startCam, dx, dy, frameHeight) {
        const next = normalizedCamera(startCam)
        const pos = next.position
        const tgt = next.target
        const fx = tgt[0] - pos[0], fy = tgt[1] - pos[1], fz = tgt[2] - pos[2]
        const distance = Math.max(Math.hypot(fx, fy, fz), 0.01)
        const rad = Math.PI / 180
        const azDeg = Math.atan2(fx, fz) / rad
        const elDeg = Math.asin(clamp(fy / distance, -1, 1)) / rad
        const degPerPx = 180 / Math.max(frameHeight, 1)
        const rotated = orbitOffset(azDeg - dx * degPerPx, clamp(elDeg - dy * degPerPx, -89, 89), distance)
        next.target = [pos[0] + rotated[0], pos[1] + rotated[1], pos[2] + rotated[2]]
        return next
    }

    function freeTruckFromDrag(startCam, dx, dy, frameHeight) {
        const next = normalizedCamera(startCam)
        const pos = next.position
        const tgt = next.target
        const basis = freeCameraBasis(pos, tgt, next.rollDeg)
        const distance = Math.max(Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]), 0.01)
        const unitsPerPx = (2 * distance * Math.tan((clamp(next.fovDeg, 1, 179) * Math.PI / 180) / 2)) / Math.max(frameHeight, 1)
        const sx = (-dx * basis.right[0] + dy * basis.up[0]) * unitsPerPx
        const sy = (-dx * basis.right[1] + dy * basis.up[1]) * unitsPerPx
        const sz = (-dx * basis.right[2] + dy * basis.up[2]) * unitsPerPx
        next.position = [pos[0] + sx, pos[1] + sy, pos[2] + sz]
        next.target = [tgt[0] + sx, tgt[1] + sy, tgt[2] + sz]
        return next
    }

    function freeDollyFromWheel(baseCam, browserDeltaY) {
        const next = normalizedCamera(baseCam)
        const pos = next.position
        const tgt = next.target
        const basis = freeCameraBasis(pos, tgt, next.rollDeg)
        const curDist = Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2])
        const factor = Math.pow(0.95, browserDeltaY * 0.01)
        const distance = clamp(curDist / factor, 0.01, 100000)
        next.position = [
            tgt[0] - basis.forward[0] * distance,
            tgt[1] - basis.forward[1] * distance,
            tgt[2] - basis.forward[2] * distance
        ]
        return next
    }

    function freeLensFromWheel(baseCam, browserDeltaY) {
        const next = normalizedCamera(baseCam)
        const factor = Math.pow(0.95, browserDeltaY * 0.01)
        const lensMm = clamp(fovToFocalLengthMm(next.fovDeg) * factor, 4, 600)
        next.fovDeg = focalLengthMmToFovDeg(lensMm)
        return next
    }

    function formatReadout(cam) {
        if (!cam)
            return ""
        if (cam.mode === "free") {
            const p = cam.position || [0, 1.6, 5]
            const lens = Math.round(fovToFocalLengthMm(cam.fovDeg))
            return "Eye " + p[0].toFixed(2) + ", " + p[1].toFixed(2) + ", " + p[2].toFixed(2) + " · Lens " + lens + " mm"
        }
        return "Azimuth " + Math.round(cam.azimuthDeg) + "° · Elevation " + Math.round(cam.elevationDeg) + "° · Zoom " + cam.zoom.toFixed(2) + "×"
    }

    // ── Gesture lifecycle: preview in-flight, one coalesced undo entry on commit ──

    function beginGesture() {
        const clip = currentClip()
        if (gestureOpen || !clipEligible || !clip.id)
            return
        gestureOpen = true
        gestureClipId = String(clip.id)
        gestureStartStyleJson = JSON.stringify(currentStyle())
        const startCam = normalizedCamera(currentCamera())
        gestureStartCameraJson = JSON.stringify(startCam)
        gestureLiveCameraJson = gestureStartCameraJson
        if (activeTimeline)
            edits.beginGesture("patchClip", { clipId: gestureClipId })
    }

    function publishPreview(nextCam) {
        gestureLiveCameraJson = nextCam ? JSON.stringify(nextCam) : ""
        readoutText = formatReadout(nextCam)
        if (cameraBridge && typeof cameraBridge.setPreviewCamera === "function")
            cameraBridge.setPreviewCamera(gestureClipId, nextCam)
        previewCameraChanged(gestureClipId, nextCam)
        if (activeTimeline && gestureOpen) {
            const style = normalizedStyleWithCamera(parseJsonObject(gestureStartStyleJson), nextCam)
            edits.preview({ clipId: gestureClipId, patch: { model3dStyle: style } })
        }
    }

    function clearPreview() {
        const cid = gestureClipId
        readoutText = ""
        dragging = false
        wheelActive = false
        dragMoved = false
        dragKind = ""
        gestureOpen = false
        gestureStartStyleJson = ""
        gestureStartCameraJson = ""
        gestureLiveCameraJson = ""
        gestureClipId = ""
        if (cameraBridge && typeof cameraBridge.clearPreviewCamera === "function" && cid !== "")
            cameraBridge.clearPreviewCamera(cid)
        previewCameraChanged(cid, null)
    }

    function commitActiveGesture(changed) {
        if (!gestureOpen)
            return
        const cid = gestureClipId
        const finalCam = parseJsonObject(gestureLiveCameraJson)
        const baseStyle = parseJsonObject(gestureStartStyleJson)
        if (!changed || !finalCam || !cid) {
            edits.cancelGesture()
            clearPreview()
            return
        }
        if (activeTimeline) {
            const style = normalizedStyleWithCamera(baseStyle, finalCam)
            edits.commit("patchClip", { clipId: cid, patch: { model3dStyle: style } })
        }
        clearPreview()
        cameraCommitted(cid, finalCam)
    }

    function cancelActiveGesture() {
        wheelCommitTimer.stop()
        if (!gestureOpen)
            return
        edits.cancelGesture()
        clearPreview()
    }

    function flushWheel() {
        if (!wheelActive)
            return
        wheelCommitTimer.stop()
        wheelActive = false
        commitActiveGesture(true)
    }

    function shouldCapturePointer(mouse) {
        if (!clipEligible)
            return false
        if (mouse.button !== Qt.LeftButton && mouse.button !== Qt.MiddleButton)
            return false
        if (toolModeOn)
            return true
        return (mouse.modifiers & Qt.AltModifier) !== 0
    }

    function shouldCaptureWheel(event) {
        if (!clipEligible || dragging)
            return false
        if (toolModeOn)
            return true
        return (event.modifiers & Qt.AltModifier) !== 0
    }

    Item {
        id: interactionArea
        objectName: "model3dCameraInteractionArea"
        x: overlay.monitor ? overlay.monitor.visibleItemRect.x : 0
        y: overlay.monitor ? overlay.monitor.visibleItemRect.y : 0
        width: overlay.monitor ? overlay.monitor.visibleItemRect.width : overlay.width
        height: overlay.monitor ? overlay.monitor.visibleItemRect.height : overlay.height
        visible: overlay.clipEligible
        focus: overlay.dragging

        Keys.onEscapePressed: event => {
            if (overlay.dragging) {
                overlay.cancelActiveGesture()
                event.accepted = true
            } else {
                event.accepted = false
            }
        }

        WheelHandler {
            id: wheelHandler
            objectName: "model3dCameraWheel"
            target: null
            acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
            enabled: overlay.clipEligible
            onWheel: event => {
                if (!overlay.shouldCaptureWheel(event)) {
                    event.accepted = false
                    return
                }
                event.accepted = true
                if (!overlay.gestureOpen)
                    overlay.beginGesture()
                overlay.wheelActive = true
                const rawDelta = event.angleDelta.y !== 0 ? event.angleDelta.y : event.pixelDelta.y
                // Qt positive angleDelta.y is scroll up; invert to match web deltaY sign.
                const browserDeltaY = -rawDelta
                const base = overlay.parseJsonObject(overlay.gestureLiveCameraJson) || overlay.normalizedCamera(overlay.currentCamera())
                let nextCam
                if (base.mode === "free") {
                    const lensMod = (event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
                    nextCam = lensMod
                        ? overlay.freeLensFromWheel(base, browserDeltaY)
                        : overlay.freeDollyFromWheel(base, browserDeltaY)
                } else {
                    nextCam = overlay.orbitZoomFromWheel(base, browserDeltaY)
                }
                overlay.publishPreview(nextCam)
                wheelCommitTimer.restart()
            }
        }

        MouseArea {
            id: dragArea
            objectName: "model3dCameraDragArea"
            anchors.fill: parent
            enabled: overlay.clipEligible
            acceptedButtons: Qt.LeftButton | Qt.MiddleButton
            hoverEnabled: overlay.toolModeOn
            preventStealing: overlay.dragging
            cursorShape: overlay.dragging
                ? Qt.ClosedHandCursor
                : (overlay.toolModeOn ? Qt.OpenHandCursor : Qt.ArrowCursor)

            onPressed: mouse => {
                if (!overlay.shouldCapturePointer(mouse)) {
                    mouse.accepted = false
                    return
                }
                mouse.accepted = true
                overlay.flushWheel()
                overlay.beginGesture()
                overlay.dragging = true
                overlay.dragMoved = false
                overlay.dragStartX = mouse.x
                overlay.dragStartY = mouse.y
                const isPan = mouse.button === Qt.MiddleButton || (mouse.modifiers & Qt.ShiftModifier) !== 0
                const isLook = (mouse.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) !== 0
                if (overlay.cameraMode === "free") {
                    overlay.dragKind = isPan ? "freeTruck" : (isLook ? "freeLook" : "freeOrbit")
                } else {
                    overlay.dragKind = isPan ? "orbitPan" : "orbitRotate"
                }
                interactionArea.forceActiveFocus()
                overlay.publishPreview(overlay.parseJsonObject(overlay.gestureStartCameraJson))
            }

            onPositionChanged: mouse => {
                const startCam = overlay.parseJsonObject(overlay.gestureStartCameraJson)
                if (!overlay.dragging || !startCam)
                    return
                const dx = mouse.x - overlay.dragStartX
                const dy = mouse.y - overlay.dragStartY
                if (!overlay.dragMoved && Math.hypot(dx, dy) < Ui.Metrics.micro)
                    return
                overlay.dragMoved = true
                const h = interactionArea.height
                let nextCam
                if (overlay.dragKind === "orbitRotate")
                    nextCam = overlay.orbitFromDrag(startCam, dx, dy, h)
                else if (overlay.dragKind === "orbitPan")
                    nextCam = overlay.orbitPanFromDrag(startCam, dx, dy, h)
                else if (overlay.dragKind === "freeTruck")
                    nextCam = overlay.freeTruckFromDrag(startCam, dx, dy, h)
                else if (overlay.dragKind === "freeLook")
                    nextCam = overlay.freeLookFromDrag(startCam, dx, dy, h)
                else
                    nextCam = overlay.freeOrbitFromDrag(startCam, dx, dy, h)
                overlay.publishPreview(nextCam)
            }

            onReleased: {
                if (!overlay.dragging)
                    return
                const moved = overlay.dragMoved
                overlay.dragging = false
                overlay.commitActiveGesture(moved)
            }

            onCanceled: {
                if (overlay.dragging)
                    overlay.cancelActiveGesture()
            }
        }
    }

    Ui.Surface {
        objectName: "model3dCameraReadout"
        variant: Ui.Surface.Overlay
        visible: overlay.readoutText !== ""
        x: interactionArea.x + Ui.Metrics.md
        y: interactionArea.y + interactionArea.height - height - Ui.Metrics.md
        width: Math.min(Math.max(0, interactionArea.width - 2 * Ui.Metrics.md), readoutLabel.implicitWidth + 2 * Ui.Metrics.md)
        height: readoutLabel.implicitHeight + 2 * Ui.Metrics.sm
        Ui.Text {
            id: readoutLabel
            x: Ui.Metrics.md
            y: Ui.Metrics.sm
            width: Math.max(0, parent.width - 2 * Ui.Metrics.md)
            text: overlay.readoutText
            role: Ui.Typography.MonoCaption
            elide: Text.ElideRight
        }
    }
}
