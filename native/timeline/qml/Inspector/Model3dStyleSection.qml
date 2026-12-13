// Native Inspector section for model3d clips (Phases 3 of native/timeline/docs/model3d-plan.md).
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import "../../src/edit/inspectorsections" as Sections
import "primitives/InspectorPrimitivesHelpers.js" as Helpers
import NodeTool.UiPrimitives as Ui

InspectorSection {
    id: root
    objectName: "inspectorModel3d"

    property TimelineModel timelineModel: null
    property QtObject gestures: null
    property ClipInspectorController controller: null
    // Optional C++ metadata & action bridge supplied in Stage 2:
    //   animationNames: list<string>
    //   cameraNames: list<string>
    //   bounds: model3dBounds ({ valid, center, radius, min, max })
    //   status: "ready" | "loading" | "unavailable"
    //   statusMessage: string
    //   cameraDragEnabled: bool (read/write)
    //   applyCameraMove(clipId, moveId, amount, startMs, durationMs, easing)
    //   setReferencePass(clipId, pass)
    property QtObject metadataBridge: null

    signal cameraMoveRequested(string clipId, string moveId, real amount, real startMs, real durationMs, string easing)
    signal referencePassChanged(string clipId, string pass)
    signal cameraDragToggled(bool enabled)

    function currentClip() { return controller ? controller.clip : ({}) }
    function currentStyle() { return currentClip().model3dStyle || ({}) }
    function currentCamera() { return currentStyle().camera || ({}) }
    function currentAnimation() { return currentStyle().animation || ({}) }
    function currentBackground() { return currentStyle().background || ({}) }
    function currentReference() { return currentStyle().reference || null }

    readonly property bool locked: !controller || controller.locked
    readonly property QtObject activeBridge: metadataBridge || defaultBridge

    Model3dBridge {
        id: defaultBridge
        objectName: "model3dDefaultBridge"
        timeline: root.timelineModel
        clipId: root.controller ? root.controller.clipId : ""
        metadataEnabled: root.visible && root.metadataBridge === null
    }

    readonly property string cameraMode: currentCamera().mode || "orbit"
    readonly property real azimuthDeg: currentCamera().azimuthDeg !== undefined ? Number(currentCamera().azimuthDeg) : 45
    readonly property real elevationDeg: currentCamera().elevationDeg !== undefined ? Number(currentCamera().elevationDeg) : 25
    readonly property real fovDeg: currentCamera().fovDeg !== undefined ? Number(currentCamera().fovDeg) : 35
    readonly property real zoom: currentCamera().zoom !== undefined ? Number(currentCamera().zoom) : 1
    readonly property list<real> targetOffset: {
        const cam = currentCamera()
        return Array.isArray(cam.targetOffset) && cam.targetOffset.length === 3
            ? [Number(cam.targetOffset[0]), Number(cam.targetOffset[1]), Number(cam.targetOffset[2])]
            : [0, 0, 0]
    }
    readonly property string sceneCameraName: currentCamera().sceneCameraName || ""
    readonly property list<real> freePosition: {
        const cam = currentCamera()
        return Array.isArray(cam.position) && cam.position.length === 3
            ? [Number(cam.position[0]), Number(cam.position[1]), Number(cam.position[2])]
            : [0, 1.6, 5]
    }
    readonly property list<real> freeTarget: {
        const cam = currentCamera()
        return Array.isArray(cam.target) && cam.target.length === 3
            ? [Number(cam.target[0]), Number(cam.target[1]), Number(cam.target[2])]
            : [0, 1, 0]
    }
    readonly property real freeRollDeg: currentCamera().rollDeg !== undefined ? Number(currentCamera().rollDeg) : 0

    readonly property string animationClipName: currentAnimation().clipName || ""
    readonly property bool animationLoop: currentAnimation().loop !== undefined ? !!currentAnimation().loop : true
    readonly property real animationSpeed: currentAnimation().speed !== undefined ? Number(currentAnimation().speed) : 1

    readonly property string lightingPreset: currentStyle().lighting || "studio"
    readonly property real lightIntensity: currentStyle().lightIntensity !== undefined ? Number(currentStyle().lightIntensity) : 1
    readonly property bool backgroundTransparent: currentBackground().transparent !== undefined ? !!currentBackground().transparent : true
    // Scene content default matching render3d-core.ts (#ffffff), sourced from a constant token.
    readonly property string defaultBackgroundColor: String(Ui.Theme.textOnAccent)
    readonly property string backgroundColor: currentBackground().color || defaultBackgroundColor

    readonly property list<string> loadedCameraNames: activeBridge && activeBridge.cameraNames ? activeBridge.cameraNames : []
    readonly property list<string> loadedAnimationNames: activeBridge && activeBridge.animationNames ? activeBridge.animationNames : []
    readonly property string metadataStatus: activeBridge && activeBridge.status ? String(activeBridge.status) : "ready"
    readonly property string metadataMessage: activeBridge && activeBridge.statusMessage ? String(activeBridge.statusMessage) : ""

    property string selectedMoveId: "pushIn"
    property real moveAmount: 0.3
    property real moveDurationSec: 0
    property string selectedReferencePass: "beauty"
    property bool localCameraDrag: false
    property string observedClipId: ""

    readonly property string activeReferencePass: {
        const ref = currentReference()
        return ref && ref.pass ? String(ref.pass) : "beauty"
    }
    readonly property bool cameraDragEnabled: activeBridge && activeBridge.cameraDragEnabled !== undefined
        ? !!activeBridge.cameraDragEnabled
        : (gestures && gestures.model3dCameraDrag !== undefined ? !!gestures.model3dCameraDrag : localCameraDrag)

    readonly property list<model3dCameraMoveSpec> cameraMoves: {
        if (activeBridge && typeof activeBridge.cameraMoveSpecs === "function") {
            const specs = activeBridge.cameraMoveSpecs()
            if (specs && specs.length > 0)
                return specs
        }
        return defaultBridge.cameraMoveSpecs()
    }

    readonly property model3dCameraMoveSpec activeMoveSpec: {
        for (let i = 0; i < cameraMoves.length; ++i) {
            if (cameraMoves[i].id === selectedMoveId)
                return cameraMoves[i]
        }
        return defaultBridge.cameraMoveSpec(selectedMoveId)
    }
    readonly property real moveAmountScale: activeMoveSpec.unit === "distance" ? 100 : 1
    readonly property string moveAmountUnit: activeMoveSpec.unit === "degrees" ? "°" : activeMoveSpec.unit === "distance" ? "%" : "×"
    readonly property int moveAmountDecimals: activeMoveSpec.unit === "factor" ? 2 : 0
    readonly property real moveAmountStep: activeMoveSpec.unit === "factor" ? 0.05 : 1

    readonly property real clipDurationMs: controller ? Math.max(0, controller.durationMs) : 0
    readonly property real effectiveMoveDurationMs: {
        const span = moveSpan()
        if (moveDurationSec > 0)
            return Math.min(Math.max(moveDurationSec * 1000, 40), span.maxDurationMs)
        return span.defaultDurationMs
    }

    title: "3D Model"
    icon: "viewInAr"
    defaultOpen: true
    visible: currentClip().mediaType === "model3d" && currentClip().sourceType !== "generated"

    InspectorEdits {
        id: edits
        model: root.timelineModel
    }

    Connections {
        target: root.controller
        function onChanged() {
            const next = root.controller ? root.controller.clipId : ""
            if (next !== root.observedClipId) {
                root.observedClipId = next
                root.moveDurationSec = 0
                edits.cancelGesture()
            }
        }
    }

    Component.onDestruction: edits.cancelGesture()

    function fovToFocalLengthMm(fov) {
        const clamped = Math.min(Math.max(fov, 1e-6), 179.999)
        return 12 / Math.tan((clamped * Math.PI / 180) / 2)
    }

    function normalizedStyle() {
        const styleObj = currentStyle()
        const camObj = currentCamera()
        const animObj = currentAnimation()
        const cam = Object.assign({
            mode: "orbit",
            azimuthDeg: 45,
            elevationDeg: 25,
            fovDeg: 35,
            zoom: 1
        }, camObj)
        if (Array.isArray(camObj.targetOffset) && camObj.targetOffset.length === 3)
            cam.targetOffset = [Number(camObj.targetOffset[0]), Number(camObj.targetOffset[1]), Number(camObj.targetOffset[2])]
        if (Array.isArray(camObj.position) && camObj.position.length === 3)
            cam.position = [Number(camObj.position[0]), Number(camObj.position[1]), Number(camObj.position[2])]
        if (Array.isArray(camObj.target) && camObj.target.length === 3)
            cam.target = [Number(camObj.target[0]), Number(camObj.target[1]), Number(camObj.target[2])]
        const anim = Object.assign({
            loop: true,
            speed: 1
        }, animObj)
        const bg = backgroundTransparent
            ? { transparent: true }
            : { transparent: false, color: backgroundColor }
        const style = Object.assign({}, styleObj, {
            camera: cam,
            animation: anim,
            lighting: lightingPreset,
            lightIntensity: lightIntensity,
            background: bg
        })
        return style
    }

    function beginStyleGesture() {
        const clip = currentClip()
        if (!locked && clip.id)
            edits.beginGesture("patchClip", { clipId: clip.id })
    }

    function writeStyle(nextStyle, previewOnly) {
        const clip = currentClip()
        if (locked || !clip.id) {
            edits.cancelGesture()
            return
        }
        const payload = { clipId: clip.id, patch: { model3dStyle: nextStyle } }
        if (previewOnly)
            edits.preview(payload)
        else
            edits.commit("patchClip", payload)
    }

    function setCameraField(field, value, previewOnly) {
        const style = normalizedStyle()
        if (value === undefined)
            delete style.camera[field]
        else
            style.camera[field] = value
        writeStyle(style, !!previewOnly)
    }

    function setCameraVec3(field, defaults, axis, value, previewOnly) {
        const style = normalizedStyle()
        const existing = Array.isArray(style.camera[field]) && style.camera[field].length === 3
            ? style.camera[field] : defaults
        const next = [Number(existing[0]), Number(existing[1]), Number(existing[2])]
        next[axis] = value
        style.camera[field] = next
        writeStyle(style, !!previewOnly)
    }

    function setAnimationField(field, value, previewOnly) {
        const style = normalizedStyle()
        if (value === undefined)
            delete style.animation[field]
        else
            style.animation[field] = value
        writeStyle(style, !!previewOnly)
    }

    function setStyleField(field, value, previewOnly) {
        const style = normalizedStyle()
        style[field] = value
        writeStyle(style, !!previewOnly)
    }

    // Matches orbitCameraToFree in packages/timeline/src/model3d.ts so switching
    // from orbit to free keeps the exact framing on screen.
    function switchCameraMode(nextMode) {
        if (nextMode === cameraMode)
            return
        const style = normalizedStyle()
        if (nextMode === "free" && cameraMode === "orbit") {
            const aspect = timelineModel && timelineModel.canvasHeight > 0
                ? timelineModel.canvasWidth / timelineModel.canvasHeight : (16 / 9)
            if (activeBridge && typeof activeBridge.orbitToFree === "function") {
                const converted = activeBridge.orbitToFree(style.camera, aspect)
                style.camera.mode = "free"
                style.camera.position = [Number(converted.position[0]), Number(converted.position[1]), Number(converted.position[2])]
                style.camera.target = [Number(converted.target[0]), Number(converted.target[1]), Number(converted.target[2])]
                style.camera.rollDeg = Number(converted.rollDeg)
                style.camera.fovDeg = Number(converted.fovDeg)
            } else {
                const bounds = activeBridge && activeBridge.bounds ? activeBridge.bounds : null
                const hasCenter = bounds && bounds.center && bounds.center.length === 3
                const center = hasCenter ? bounds.center : [0, 0, 0]
                const radius = Math.max(bounds && Number.isFinite(Number(bounds.radius)) && Number(bounds.radius) > 0 ? Number(bounds.radius) : 1, 1e-6)
                const deg = Math.PI / 180
                const vFov = Math.max(fovDeg, 1) * deg
                const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(aspect, 1e-6))
                const fitV = radius / Math.sin(vFov / 2)
                const fitH = radius / Math.sin(hFov / 2)
                const distance = Math.max(fitV, fitH) / Math.max(zoom, 1e-3)
                const az = azimuthDeg * deg
                const el = Math.min(Math.max(elevationDeg, -89.9), 89.9) * deg
                const ox = distance * Math.cos(el) * Math.sin(az)
                const oy = distance * Math.sin(el)
                const oz = distance * Math.cos(el) * Math.cos(az)
                const tx = Number(center[0]) + Number(targetOffset[0])
                const ty = Number(center[1]) + Number(targetOffset[1])
                const tz = Number(center[2]) + Number(targetOffset[2])
                style.camera.mode = "free"
                style.camera.position = [tx + ox, ty + oy, tz + oz]
                style.camera.target = [tx, ty, tz]
                style.camera.rollDeg = 0
            }
        } else {
            style.camera.mode = nextMode
        }
        writeStyle(style, false)
    }

    function resetOrbitCamera() {
        const style = normalizedStyle()
        style.camera.azimuthDeg = 45
        style.camera.elevationDeg = 25
        style.camera.fovDeg = 35
        style.camera.zoom = 1
        delete style.camera.targetOffset
        writeStyle(style, false)
    }

    function commitNumber(raw, minVal, maxVal, applyFn, previewOnly) {
        const parsed = Helpers.parseFiniteNumber(raw)
        if (parsed === null) {
            if (!previewOnly)
                edits.cancelGesture()
            return
        }
        let clamped = parsed
        if (minVal !== undefined)
            clamped = Math.max(minVal, clamped)
        if (maxVal !== undefined)
            clamped = Math.min(maxVal, clamped)
        applyFn(clamped, !!previewOnly)
    }

    function moveSpan() {
        const playhead = controller && controller.playheadOnClip ? controller.playheadMs : -1
        const startMs = playhead >= 0 && playhead < clipDurationMs ? playhead : 0
        const maxDurationMs = Math.max(0, clipDurationMs - startMs)
        return { startMs: startMs, defaultDurationMs: maxDurationMs, maxDurationMs: maxDurationMs }
    }

    function applySelectedMove() {
        const clip = currentClip()
        if (locked || !clip.id)
            return
        const span = moveSpan()
        const durationMs = effectiveMoveDurationMs
        if (durationMs < 40)
            return
        if (activeBridge && typeof activeBridge.applyCameraMove === "function")
            activeBridge.applyCameraMove(clip.id, selectedMoveId, moveAmount, span.startMs, durationMs, "linear")
        cameraMoveRequested(clip.id, selectedMoveId, moveAmount, span.startMs, durationMs, "linear")
    }

    function cameraMoveOptions() {
        const options = []
        for (let i = 0; i < cameraMoves.length; ++i)
            options.push({ value: cameraMoves[i].id, label: cameraMoves[i].label })
        return options
    }

    function buildNameOptions(names, autoLabel, currentVal) {
        const options = [{ value: "", label: autoLabel }]
        let foundCurrent = currentVal === ""
        for (let i = 0; i < names.length; ++i) {
            const name = String(names[i])
            if (name === currentVal)
                foundCurrent = true
            options.push({ value: name, label: name })
        }
        if (!foundCurrent && currentVal !== "")
            options.push({ value: currentVal, label: currentVal + " (missing)" })
        return options
    }

    // ── Camera Mode ──────────────────────────────────────────────────────────

    InspectorRow {
        width: parent.width
        label: "Camera"
        InspectorSelect {
            objectName: "model3dCameraMode"
            label: "Camera mode"
            value: root.cameraMode
            options: [
                { value: "orbit", label: "Orbit" },
                { value: "scene", label: "Scene" },
                { value: "free", label: "Free" }
            ]
            disabled: root.locked
            onChange: next => root.switchCameraMode(next)
        }
    }

    // ── Orbit Camera Controls ────────────────────────────────────────────────

    InspectorRow {
        width: parent.width
        label: "Azimuth"
        visible: root.cameraMode === "orbit"
        InspectorPillInput {
            objectName: "model3dOrbitAzimuth"
            value: root.azimuthDeg.toFixed(1)
            unit: "°"
            ariaLabel: "Camera azimuth"
            disabled: root.locked
            scrub: ({ step: 1 })
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraField("azimuthDeg", v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraField("azimuthDeg", v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: "Elevation"
        visible: root.cameraMode === "orbit"
        InspectorPillInput {
            objectName: "model3dOrbitElevation"
            value: root.elevationDeg.toFixed(1)
            unit: "°"
            ariaLabel: "Camera elevation"
            disabled: root.locked
            scrub: ({ step: 1, min: -89, max: 89 })
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, -89, 89, (v, p) => root.setCameraField("elevationDeg", v, p), true)
            onCommit: raw => root.commitNumber(raw, -89, 89, (v, p) => root.setCameraField("elevationDeg", v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: "Zoom"
        visible: root.cameraMode === "orbit"
        InspectorPillInput {
            objectName: "model3dOrbitZoom"
            value: root.zoom.toFixed(2)
            unit: "×"
            ariaLabel: "Camera zoom"
            disabled: root.locked
            scrub: ({ step: 0.01, min: 0.05, max: 100 })
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, 0.05, 100, (v, p) => root.setCameraField("zoom", v, p), true)
            onCommit: raw => root.commitNumber(raw, 0.05, 100, (v, p) => root.setCameraField("zoom", v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: "FOV"
        visible: root.cameraMode === "orbit"
        InspectorPillInput {
            objectName: "model3dOrbitFov"
            value: root.fovDeg.toFixed(1)
            unit: "°"
            ariaLabel: "Camera field of view"
            disabled: root.locked
            scrub: ({ step: 1, min: 1, max: 170 })
            minWidth: InspectorTokens.controlXl + Ui.Metrics.lg
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, 1, 170, (v, p) => root.setCameraField("fovDeg", v, p), true)
            onCommit: raw => root.commitNumber(raw, 1, 170, (v, p) => root.setCameraField("fovDeg", v, p), false)
            onCanceled: edits.cancelGesture()
        }
        Ui.Text {
            objectName: "model3dOrbitFocalLength"
            anchors.verticalCenter: parent.verticalCenter
            text: Math.round(root.fovToFocalLengthMm(root.fovDeg)) + " mm"
            role: Ui.Typography.MonoCaption
            tone: Ui.Text.Secondary
        }
    }

    InspectorRow {
        width: parent.width
        label: "Target offset"
        visible: root.cameraMode === "orbit"
        InspectorPillInput {
            objectName: "model3dTargetOffsetX"
            value: Number(root.targetOffset[0]).toFixed(2)
            ariaLabel: "Target offset X"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("targetOffset", [0, 0, 0], 0, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("targetOffset", [0, 0, 0], 0, v, p), false)
            onCanceled: edits.cancelGesture()
        }
        InspectorPillInput {
            objectName: "model3dTargetOffsetY"
            value: Number(root.targetOffset[1]).toFixed(2)
            ariaLabel: "Target offset Y"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("targetOffset", [0, 0, 0], 1, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("targetOffset", [0, 0, 0], 1, v, p), false)
            onCanceled: edits.cancelGesture()
        }
        InspectorPillInput {
            objectName: "model3dTargetOffsetZ"
            value: Number(root.targetOffset[2]).toFixed(2)
            ariaLabel: "Target offset Z"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("targetOffset", [0, 0, 0], 2, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("targetOffset", [0, 0, 0], 2, v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: ""
        visible: root.cameraMode === "orbit"
        Sections.InspectorActionButton {
            objectName: "model3dResetCamera"
            text: "Reset camera"
            iconName: "restartAlt"
            enabled: !root.locked
            onClicked: root.resetOrbitCamera()
        }
    }

    // ── Scene Camera Controls ────────────────────────────────────────────────

    InspectorRow {
        width: parent.width
        label: "Scene camera"
        visible: root.cameraMode === "scene"
        InspectorStaticValue {
            objectName: "model3dSceneCameraStatus"
            visible: root.metadataStatus !== "ready"
            value: root.metadataStatus === "loading" ? "Loading model..." : (root.metadataMessage || "Unavailable")
        }
        InspectorSelect {
            objectName: "model3dSceneCamera"
            label: "Scene camera"
            visible: root.metadataStatus === "ready" && root.loadedCameraNames.length > 0
            value: root.sceneCameraName
            options: root.buildNameOptions(root.loadedCameraNames, "First camera", root.sceneCameraName)
            disabled: root.locked
            onChange: next => root.setCameraField("sceneCameraName", next || undefined, false)
        }
        InspectorPillInput {
            objectName: "model3dSceneCameraName"
            visible: root.metadataStatus === "ready" && root.loadedCameraNames.length === 0
            value: root.sceneCameraName
            placeholder: "First camera"
            ariaLabel: "Scene camera name"
            allowEmpty: true
            disabled: root.locked
            onCommit: raw => root.setCameraField("sceneCameraName", raw.trim() || undefined, false)
        }
    }

    // ── Free Camera Controls ─────────────────────────────────────────────────

    InspectorRow {
        width: parent.width
        label: "Position"
        visible: root.cameraMode === "free"
        InspectorPillInput {
            objectName: "model3dFreePosX"
            value: Number(root.freePosition[0]).toFixed(2)
            ariaLabel: "Camera position X"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("position", [0, 1.6, 5], 0, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("position", [0, 1.6, 5], 0, v, p), false)
            onCanceled: edits.cancelGesture()
        }
        InspectorPillInput {
            objectName: "model3dFreePosY"
            value: Number(root.freePosition[1]).toFixed(2)
            ariaLabel: "Camera position Y"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("position", [0, 1.6, 5], 1, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("position", [0, 1.6, 5], 1, v, p), false)
            onCanceled: edits.cancelGesture()
        }
        InspectorPillInput {
            objectName: "model3dFreePosZ"
            value: Number(root.freePosition[2]).toFixed(2)
            ariaLabel: "Camera position Z"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("position", [0, 1.6, 5], 2, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("position", [0, 1.6, 5], 2, v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: "Target"
        visible: root.cameraMode === "free"
        InspectorPillInput {
            objectName: "model3dFreeTargetX"
            value: Number(root.freeTarget[0]).toFixed(2)
            ariaLabel: "Camera target X"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("target", [0, 1, 0], 0, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("target", [0, 1, 0], 0, v, p), false)
            onCanceled: edits.cancelGesture()
        }
        InspectorPillInput {
            objectName: "model3dFreeTargetY"
            value: Number(root.freeTarget[1]).toFixed(2)
            ariaLabel: "Camera target Y"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("target", [0, 1, 0], 1, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("target", [0, 1, 0], 1, v, p), false)
            onCanceled: edits.cancelGesture()
        }
        InspectorPillInput {
            objectName: "model3dFreeTargetZ"
            value: Number(root.freeTarget[2]).toFixed(2)
            ariaLabel: "Camera target Z"
            disabled: root.locked
            scrub: ({ step: 0.05 })
            minWidth: InspectorTokens.controlXl
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("target", [0, 1, 0], 2, v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraVec3("target", [0, 1, 0], 2, v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: "Roll"
        visible: root.cameraMode === "free"
        InspectorPillInput {
            objectName: "model3dFreeRoll"
            value: root.freeRollDeg.toFixed(1)
            unit: "°"
            ariaLabel: "Camera roll"
            disabled: root.locked
            scrub: ({ step: 0.5 })
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraField("rollDeg", v, p), true)
            onCommit: raw => root.commitNumber(raw, undefined, undefined, (v, p) => root.setCameraField("rollDeg", v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    InspectorRow {
        width: parent.width
        label: "FOV"
        visible: root.cameraMode === "free"
        InspectorPillInput {
            objectName: "model3dFreeFov"
            value: root.fovDeg.toFixed(1)
            unit: "°"
            ariaLabel: "Camera field of view"
            disabled: root.locked
            scrub: ({ step: 1, min: 1, max: 170 })
            minWidth: InspectorTokens.controlXl + Ui.Metrics.lg
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, 1, 170, (v, p) => root.setCameraField("fovDeg", v, p), true)
            onCommit: raw => root.commitNumber(raw, 1, 170, (v, p) => root.setCameraField("fovDeg", v, p), false)
            onCanceled: edits.cancelGesture()
        }
        Ui.Text {
            objectName: "model3dFreeFocalLength"
            anchors.verticalCenter: parent.verticalCenter
            text: Math.round(root.fovToFocalLengthMm(root.fovDeg)) + " mm"
            role: Ui.Typography.MonoCaption
            tone: Ui.Text.Secondary
        }
    }

    InspectorToggleRow {
        objectName: "model3dCameraDragToggle"
        width: parent.width
        visible: root.cameraMode === "free" || root.cameraMode === "orbit"
        label: "Camera drag"
        checked: root.cameraDragEnabled
        disabled: root.locked
        onChange: next => {
            root.localCameraDrag = next
            if (root.activeBridge && root.activeBridge.cameraDragEnabled !== undefined)
                root.activeBridge.cameraDragEnabled = next
            else if (root.gestures && root.gestures.model3dCameraDrag !== undefined)
                root.gestures.model3dCameraDrag = next
            root.cameraDragToggled(next)
        }
    }

    InspectorRow {
        width: parent.width
        label: "Camera move"
        visible: root.cameraMode === "free"
        InspectorSelect {
            objectName: "model3dCameraMoveSelect"
            label: "Camera move preset"
            value: root.selectedMoveId
            options: root.cameraMoveOptions()
            disabled: root.locked
            onChange: next => {
                root.selectedMoveId = next
                root.moveAmount = root.activeMoveSpec.defaultAmount
            }
        }
    }

    InspectorRow {
        width: parent.width
        label: "Move amount"
        visible: root.cameraMode === "free"
        InspectorPillInput {
            objectName: "model3dCameraMoveAmount"
            value: (root.moveAmount * root.moveAmountScale).toFixed(root.moveAmountDecimals)
            unit: root.moveAmountUnit
            ariaLabel: "Camera move amount"
            disabled: root.locked
            scrub: ({ step: root.moveAmountStep })
            onCommit: raw => {
                const parsed = Helpers.parseFiniteNumber(raw)
                if (parsed !== null)
                    root.moveAmount = parsed / root.moveAmountScale
            }
        }
    }

    InspectorRow {
        width: parent.width
        label: "Move duration"
        visible: root.cameraMode === "free"
        InspectorPillInput {
            objectName: "model3dCameraMoveDuration"
            value: (root.effectiveMoveDurationMs / 1000).toFixed(2)
            unit: "s"
            ariaLabel: "Camera move duration"
            disabled: root.locked
            scrub: ({ step: 0.1, min: 0.04, max: Math.max(0.04, root.clipDurationMs / 1000) })
            onCommit: raw => {
                const parsed = Helpers.parseFiniteNumber(raw)
                if (parsed !== null && parsed > 0)
                    root.moveDurationSec = parsed
            }
        }
    }

    InspectorRow {
        width: parent.width
        label: ""
        visible: root.cameraMode === "free"
        Sections.InspectorActionButton {
            objectName: "model3dApplyCameraMove"
            text: "Apply move"
            iconName: "videocam"
            enabled: !root.locked && root.effectiveMoveDurationMs >= 40
            onClicked: root.applySelectedMove()
        }
    }

    // ── Set (web ClipModel3DSection "Add model") ─────────────────────────────

    BlockoutSets {
        id: setEditor
        timeline: root.timelineModel
        onModelAdded: addModelDialog.close()
        onReferenceRendered: if (root.saver && root.saver.refreshExternal) root.saver.refreshExternal()
    }

    // Where a new model stands: under the camera's target at the playhead, for a free camera.
    function addModelTarget() {
        if (root.cameraMode !== "free" || !root.controller) return []
        const live = root.controller.row("cameraTarget").live.values
        return live.length === 3 ? [live[0], live[1], live[2]] : [root.freeTarget[0], root.freeTarget[1], root.freeTarget[2]]
    }

    InspectorRow {
        width: parent.width
        label: "Set"
        Sections.InspectorActionButton {
            objectName: "model3dAddModel"
            text: "Add model…"
            iconName: "viewInAr"
            enabled: !root.locked && setEditor.available && !setEditor.busy
            onClicked: {
                setEditor.clearError()
                addModelDialog.open()
            }
        }
    }

    Ui.Dialog {
        id: addModelDialog
        objectName: "model3dAddModelDialog"
        width: Math.min(480, (parent ? parent.width : 0) - 2 * Ui.Metrics.xl)
        height: Math.min(500, (parent ? parent.height : 0) - 2 * Ui.Metrics.xl)
        modal: true
        title: "Add a model to the set"
        ColumnLayout {
            anchors.fill: parent
            Ui.Text {
                Layout.fillWidth: true
                role: Ui.Typography.SansLabel
                wrapMode: Text.Wrap
                text: "The model stands on the ground where the camera looks. Every clip that films this set shows it."
            }
            Ui.Text {
                Layout.fillWidth: true
                role: Ui.Typography.SansLabel
                tone: Ui.Text.Error
                wrapMode: Text.Wrap
                visible: text !== ""
                text: setEditor.error || (modelLoader.item ? modelLoader.item.error : "")
            }
            Loader {
                id: modelLoader
                Layout.fillWidth: true
                Layout.fillHeight: true
                active: addModelDialog.visible
                sourceComponent: ListView {
                    id: modelList
                    readonly property string error: models.error
                    clip: true
                    AssetBrowser { id: models; timeline: root.timelineModel; typeFilter: "model3d" }
                    Component.onCompleted: models.refresh()
                    model: models.assetModel
                    delegate: Ui.EditorButton {
                        required property string assetId
                        required property string name
                        objectName: "model3dAddModel-" + assetId
                        width: ListView.view.width
                        variant: Ui.EditorButton.Flat
                        contentAlignment: Qt.AlignLeft
                        text: name
                        enabled: !setEditor.busy && assetId !== (root.controller ? root.controller.currentAssetId : "")
                        onClicked: setEditor.addModel(root.controller.clipId, assetId, name, root.addModelTarget())
                    }
                    Ui.Text {
                        anchors.centerIn: parent
                        visible: modelList.count === 0 && !models.busy
                        role: Ui.Typography.SansLabel
                        text: "No 3D models in this project's library."
                    }
                }
            }
            Ui.EditorButton { text: "Cancel"; onClicked: addModelDialog.close() }
        }
    }

    // ── Animation Controls ───────────────────────────────────────────────────

    InspectorDivider { width: parent.width }

    InspectorRow {
        width: parent.width
        label: "Animation"
        InspectorStaticValue {
            objectName: "model3dAnimationStatus"
            visible: root.metadataStatus !== "ready"
            value: root.metadataStatus === "loading" ? "Loading model..." : (root.metadataMessage || "Unavailable")
        }
        InspectorSelect {
            objectName: "model3dAnimationClip"
            label: "Animation clip"
            visible: root.metadataStatus === "ready"
            value: root.animationClipName
            options: root.buildNameOptions(root.loadedAnimationNames, "All animations", root.animationClipName)
            disabled: root.locked
            onChange: next => root.setAnimationField("clipName", next || undefined, false)
        }
    }

    InspectorToggleRow {
        objectName: "model3dAnimationLoop"
        width: parent.width
        label: "Loop"
        checked: root.animationLoop
        disabled: root.locked
        onChange: next => root.setAnimationField("loop", next, false)
    }

    InspectorRow {
        width: parent.width
        label: "Speed"
        InspectorPillInput {
            objectName: "model3dAnimationSpeed"
            value: root.animationSpeed.toFixed(2)
            unit: "×"
            ariaLabel: "Animation speed"
            disabled: root.locked
            scrub: ({ step: 0.01, min: 0.05, max: 8 })
            onGestureStarted: root.beginStyleGesture()
            onPreview: raw => root.commitNumber(raw, 0.05, 8, (v, p) => root.setAnimationField("speed", v, p), true)
            onCommit: raw => root.commitNumber(raw, 0.05, 8, (v, p) => root.setAnimationField("speed", v, p), false)
            onCanceled: edits.cancelGesture()
        }
    }

    // ── Lighting & Background Controls ───────────────────────────────────────

    InspectorDivider { width: parent.width }

    InspectorRow {
        width: parent.width
        label: "Lighting"
        InspectorSelect {
            objectName: "model3dLightingPreset"
            label: "Lighting preset"
            value: root.lightingPreset
            options: [
                { value: "studio", label: "Studio" },
                { value: "soft", label: "Soft" },
                { value: "flat", label: "Flat" }
            ]
            disabled: root.locked
            onChange: next => root.setStyleField("lighting", next, false)
        }
    }

    InspectorSliderRow {
        objectName: "model3dLightIntensity"
        width: parent.width
        label: "Intensity"
        min: 0
        max: 4
        step: 0.05
        value: root.lightIntensity
        display: value.toFixed(2)
        disabled: root.locked
        resetValue: 1
        onGestureStarted: root.beginStyleGesture()
        onPreview: next => root.setStyleField("lightIntensity", next, true)
        onChange: next => root.setStyleField("lightIntensity", next, false)
        onCanceled: edits.cancelGesture()
    }

    InspectorToggleRow {
        objectName: "model3dBackgroundTransparent"
        width: parent.width
        label: "Transparent"
        checked: root.backgroundTransparent
        disabled: root.locked
        onChange: next => root.setStyleField(
            "background",
            next ? { transparent: true } : { transparent: false, color: root.backgroundColor },
            false)
    }

    InspectorColour {
        objectName: "model3dBackgroundColor"
        width: parent.width
        label: "Background"
        visible: !root.backgroundTransparent
        value: root.backgroundColor
        disabled: root.locked
        onCommit: next => root.setStyleField("background", { transparent: false, color: next }, false)
    }

    // ── Reference Pass ───────────────────────────────────────────────────────

    InspectorDivider { width: parent.width }

    InspectorRow {
        width: parent.width
        label: "Reference pass"
        InspectorSelect {
            objectName: "model3dReferencePass"
            label: "Reference pass"
            value: root.activeReferencePass
            options: [
                { value: "beauty", label: "Beauty" },
                { value: "clay", label: "Clay" },
                { value: "depth", label: "Depth" },
                { value: "normal", label: "Normal" }
            ]
            disabled: root.locked
            onChange: next => {
                root.selectedReferencePass = next
                const clip = root.currentClip()
                const ref = root.currentReference()
                if (root.activeBridge && typeof root.activeBridge.setReferencePass === "function") {
                    root.activeBridge.setReferencePass(clip.id, next)
                } else if (ref) {
                    const style = root.normalizedStyle()
                    if (next === "beauty")
                        delete style.reference
                    else
                        style.reference = Object.assign({}, ref, { pass: next })
                    root.writeStyle(style, false)
                }
                root.referencePassChanged(clip.id || "", next)
            }
        }
    }

    // The editor's saver: flushed before a reference render, which renders the stored timeline.
    readonly property QtObject saver: {
        let at = root.parent
        while (at && at.saver === undefined) at = at.parent
        return at ? at.saver : null
    }
    readonly property string referenceStatus: {
        const ref = root.currentReference()
        if (setEditor.busy) return "Rendering…"
        return ref && ref.assetId ? "Rendered in " + ref.pass : "Not rendered"
    }

    InspectorRow {
        width: parent.width
        label: "Reference"
        InspectorStaticValue {
            objectName: "model3dReferenceStatus"
            value: root.referenceStatus
        }
        Sections.InspectorActionButton {
            objectName: "model3dRenderReference"
            text: root.currentReference() ? "Update" : "Render"
            iconName: "videocam"
            enabled: !root.locked && setEditor.available && !setEditor.busy
            onClicked: {
                if (root.saver && root.saver.dirty && root.saver.saveDocument) root.saver.saveDocument()
                const pass = root.activeReferencePass === "beauty" ? "clay" : root.activeReferencePass
                setEditor.renderReference(root.controller.clipId, pass)
            }
        }
    }

    Sections.InspectorCaption {
        visible: setEditor.error !== ""
        text: setEditor.error
    }

    Sections.InspectorCaption {
        text: root.cameraMode === "free"
            ? "Alt-drag in the preview to orbit, Shift-drag to truck, wheel to dolly."
            : "Alt-drag in the preview to orbit, Shift-drag to shift target, wheel to zoom."
    }
}
