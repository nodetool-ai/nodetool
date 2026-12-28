pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Media
import "shotDraft.js" as Draft

// Sequential cut preview player across a storyboard's ordered shots.
// Plays each shot's rendered video (via injected clipPlayer) or keyframe still
// for its durationSeconds, with transport, scrub bar, loop toggle, and captions.
Item {
    id: root
    objectName: "storyboardCutPreview"

    property QtObject workspace: null
    property QtObject mediaBrowser: null
    property Component clipPlayer: null
    property bool readOnly: false
    property bool loop: false
    property bool playing: false
    property bool showCaptions: true
    property int currentShotIndex: 0
    property real currentTimeSeconds: 0

    readonly property int shotCount: shotsModel.count
    readonly property real totalDurationSeconds: _totalDurationSeconds
    readonly property string currentShotId: _currentShotId
    readonly property real aspectRatio: _aspectRatio

    signal shotSelected(string id)
    signal shotEditRequested(string id)

    property real _totalDurationSeconds: 0
    property real _aspectRatio: 16 / 9
    property int _clipCount: 0
    property int _stillCount: 0
    property int _unrenderedCount: 0
    property double _lastTickMs: 0
    property bool _scrubbing: false

    // Active shot metadata mirrored into concrete typed properties.
    property string _currentShotId: ""
    property string _currentTitle: ""
    property string _currentAction: ""
    property string _currentCaptionLabel: ""
    property string _currentClipAssetId: ""
    property string _currentStillAssetId: ""
    property real _currentDurationSeconds: 4.0
    property real _currentClipDurationMs: 0
    property bool _currentHasClip: false
    property bool _currentHasStill: false

    function assetIdOf(ref) {
        if (!ref) {
            return ""
        }
        if (ref.asset_id) {
            return String(ref.asset_id)
        }
        const uri = ref.uri ? String(ref.uri) : ""
        return uri.startsWith("asset://") ? uri.slice(8) : ""
    }

    function parseAspectRatio(raw) {
        const parts = String(raw || "16:9").split(":")
        if (parts.length === 2) {
            const w = Number(parts[0])
            const h = Number(parts[1])
            if (isFinite(w) && isFinite(h) && w > 0 && h > 0) {
                return w / h
            }
        }
        return 16 / 9
    }

    function formatTimecode(seconds) {
        const clamped = Math.max(0, Number(seconds) || 0)
        const totalTenths = Math.round(clamped * 10)
        const mins = Math.floor(totalTenths / 600)
        const secs = Math.floor((totalTenths % 600) / 10)
        const tenths = totalTenths % 10
        const minStr = (mins < 10 ? "0" : "") + mins
        const secStr = (secs < 10 ? "0" : "") + secs
        return minStr + ":" + secStr + "." + tenths
    }

    function syncFromWorkspace() {
        const previousId = _currentShotId
        shotsModel.clear()

        const res = root.workspace ? root.workspace.resource : null
        const doc = res && res.document ? res.document : null
        root._aspectRatio = parseAspectRatio(doc ? doc.aspectRatio : "16:9")

        let cursor = 0
        let clips = 0
        let stills = 0
        let unrendered = 0
        let preservedIndex = -1

        const typedShots = (root.workspace && root.workspace.shotModel) ? root.workspace.shotModel : null
        if (typedShots) {
            const total = typedShots.count
            for (let i = 0; i < total; ++i) {
                const sv = typedShots.shotAt(i)
                const id = sv.id
                const clipAsset = sv.clipAssetId
                const stillAsset = sv.keyframeAssetId
                const hasClip = clipAsset !== ""
                const hasStill = stillAsset !== ""
                if (hasClip) {
                    clips += 1
                } else if (hasStill) {
                    stills += 1
                } else {
                    unrendered += 1
                }
                if (root.mediaBrowser) {
                    if (stillAsset !== "") root.mediaBrowser.requestThumbnail(stillAsset)
                    if (clipAsset !== "") root.mediaBrowser.requestThumbnail(clipAsset)
                }
                if (previousId !== "" && id === previousId) {
                    preservedIndex = i
                }
                shotsModel.append({
                    shotId: id,
                    shotNumber: i + 1,
                    sceneNumber: sv.sceneNumber,
                    shotInScene: sv.shotNumberInScene,
                    title: sv.slug.trim() !== "" ? sv.slug.trim() : ("Shot " + (i + 1)),
                    action: sv.action.trim(),
                    startSeconds: sv.startSeconds,
                    durationSeconds: sv.durationSeconds,
                    clipDurationMs: sv.clipDurationMs,
                    clipAssetId: clipAsset,
                    stillAssetId: stillAsset,
                    hasClip: hasClip,
                    hasStill: hasStill
                })
            }
            cursor = typedShots.totalDurationSeconds
        } else {
            const rawShots = doc ? Draft.listOf(doc.shots) : []
            const groups = Draft.sceneOrder(rawShots)
            let globalNum = 0
            for (let g = 0; g < groups.length; ++g) {
                const group = groups[g]
                const sceneNum = g + 1
                for (let s = 0; s < group.shots.length; ++s) {
                    const shot = group.shots[s]
                    globalNum += 1
                    const id = String(shot.id || "")
                    const duration = Number(shot.duration_seconds) > 0 ? Number(shot.duration_seconds) : 4.0
                    const clipAsset = assetIdOf(shot.clip)
                    const stillAsset = assetIdOf(shot.keyframe)
                    const hasClip = clipAsset !== ""
                    const hasStill = stillAsset !== ""
                    if (hasClip) {
                        clips += 1
                    } else if (hasStill) {
                        stills += 1
                    } else {
                        unrendered += 1
                    }

                    if (root.mediaBrowser) {
                        if (stillAsset !== "") {
                            root.mediaBrowser.requestThumbnail(stillAsset)
                        }
                        if (clipAsset !== "") {
                            root.mediaBrowser.requestThumbnail(clipAsset)
                        }
                    }

                    const clipDurSec = shot.clip && Number(shot.clip.duration) > 0 ? Number(shot.clip.duration) : duration
                    if (previousId !== "" && id === previousId) {
                        preservedIndex = shotsModel.count
                    }
                    shotsModel.append({
                        shotId: id,
                        shotNumber: globalNum,
                        sceneNumber: sceneNum,
                        shotInScene: s + 1,
                        title: String(shot.slug || "").trim() || ("Shot " + globalNum),
                        action: String(shot.action || "").trim(),
                        startSeconds: cursor,
                        durationSeconds: duration,
                        clipDurationMs: clipDurSec * 1000,
                        clipAssetId: clipAsset,
                        stillAssetId: stillAsset,
                        hasClip: hasClip,
                        hasStill: hasStill
                    })
                    cursor += duration
                }
            }
        }

        root._totalDurationSeconds = cursor
        root._clipCount = clips
        root._stillCount = stills
        root._unrenderedCount = unrendered

        if (shotsModel.count === 0) {
            root.playing = false
            root.currentShotIndex = 0
            root.currentTimeSeconds = 0
            applyActiveShot(-1)
            return
        }

        const nextIndex = preservedIndex >= 0
            ? preservedIndex
            : Math.max(0, Math.min(shotsModel.count - 1, root.currentShotIndex))
        root.currentShotIndex = nextIndex
        if (root.currentTimeSeconds > cursor) {
            root.currentTimeSeconds = shotsModel.get(nextIndex).startSeconds
        }
        applyActiveShot(nextIndex)
    }

    function applyActiveShot(index) {
        if (index < 0 || index >= shotsModel.count) {
            _currentShotId = ""
            _currentTitle = ""
            _currentAction = ""
            _currentCaptionLabel = ""
            _currentClipAssetId = ""
            _currentStillAssetId = ""
            _currentDurationSeconds = 0
            _currentClipDurationMs = 0
            _currentHasClip = false
            _currentHasStill = false
            return
        }
        const entry = shotsModel.get(index)
        _currentShotId = entry.shotId
        _currentTitle = entry.title
        _currentAction = entry.action
        _currentCaptionLabel = "Scene " + entry.sceneNumber + " · Shot " + entry.shotInScene + " · " + entry.title
        _currentClipAssetId = entry.clipAssetId
        _currentStillAssetId = entry.stillAssetId
        _currentDurationSeconds = entry.durationSeconds
        _currentClipDurationMs = entry.clipDurationMs
        _currentHasClip = entry.hasClip && entry.clipAssetId !== ""
        _currentHasStill = entry.hasStill && entry.stillAssetId !== ""

        if (root.mediaBrowser) {
            if (entry.stillAssetId !== "") {
                if (typeof root.mediaBrowser.requestOriginal === "function") {
                    root.mediaBrowser.requestOriginal(entry.stillAssetId)
                }
                root.mediaBrowser.requestThumbnail(entry.stillAssetId)
            }
            if (entry.clipAssetId !== "") {
                root.mediaBrowser.requestThumbnail(entry.clipAssetId)
            }
        }
    }

    function shotIndexAtTime(seconds) {
        const count = shotsModel.count
        if (count === 0) {
            return -1
        }
        for (let i = 0; i < count; ++i) {
            const entry = shotsModel.get(i)
            if (seconds < entry.startSeconds + entry.durationSeconds) {
                return i
            }
        }
        return count - 1
    }

    function seekToTime(seconds) {
        if (shotsModel.count === 0) {
            return
        }
        const clamped = Math.max(0, Math.min(root._totalDurationSeconds, Number(seconds) || 0))
        root.currentTimeSeconds = clamped
        const idx = shotIndexAtTime(clamped)
        if (idx >= 0 && idx !== root.currentShotIndex) {
            root.currentShotIndex = idx
            applyActiveShot(idx)
            root.shotSelected(root._currentShotId)
        }
    }

    function seekToShot(index) {
        if (shotsModel.count === 0) {
            return
        }
        const clamped = Math.max(0, Math.min(shotsModel.count - 1, index))
        const entry = shotsModel.get(clamped)
        root.currentShotIndex = clamped
        root.currentTimeSeconds = entry.startSeconds
        applyActiveShot(clamped)
        root.shotSelected(entry.shotId)
        filmstrip.positionViewAtIndex(clamped, ListView.Contain)
    }

    function stepShot(delta) {
        if (shotsModel.count === 0) {
            return
        }
        let target = root.currentShotIndex + delta
        if (root.loop) {
            target = (target + shotsModel.count) % shotsModel.count
        } else {
            target = Math.max(0, Math.min(shotsModel.count - 1, target))
        }
        seekToShot(target)
    }

    function togglePlay() {
        if (shotsModel.count === 0) {
            return
        }
        if (!root.playing && root.currentTimeSeconds >= root._totalDurationSeconds) {
            seekToShot(0)
        }
        root.playing = !root.playing
    }

    onPlayingChanged: {
        if (playing) {
            _lastTickMs = Date.now()
        }
        if (clipLoader.item && typeof clipLoader.item.setPlaying === "function") {
            clipLoader.item.setPlaying(playing)
        }
    }

    onVisibleChanged: {
        if (!visible && playing) {
            playing = false
        }
    }

    onWorkspaceChanged: syncFromWorkspace()
    onMediaBrowserChanged: {
        if (root.mediaBrowser && shotsModel.count > 0) {
            for (let i = 0; i < shotsModel.count; ++i) {
                const entry = shotsModel.get(i)
                if (entry.stillAssetId !== "") root.mediaBrowser.requestThumbnail(entry.stillAssetId)
                if (entry.clipAssetId !== "") root.mediaBrowser.requestThumbnail(entry.clipAssetId)
            }
            if (root._currentStillAssetId !== "" && typeof root.mediaBrowser.requestOriginal === "function") {
                root.mediaBrowser.requestOriginal(root._currentStillAssetId)
            }
        }
    }
    Component.onCompleted: syncFromWorkspace()
    Component.onDestruction: playing = false

    Connections {
        target: root.workspace
        function onResourceChanged() {
            root.syncFromWorkspace()
        }
    }

    ListModel {
        id: shotsModel
    }

    // Single playback clock; stopped whenever paused, scrubbing, or hidden.
    Timer {
        id: playbackClock
        interval: 50
        repeat: true
        running: root.playing && root.visible && !root._scrubbing && shotsModel.count > 0
        onTriggered: {
            const now = Date.now()
            const dt = root._lastTickMs > 0 ? Math.min(0.25, Math.max(0, (now - root._lastTickMs) / 1000)) : 0.05
            root._lastTickMs = now
            const next = root.currentTimeSeconds + dt
            if (next >= root._totalDurationSeconds) {
                if (root.loop && root._totalDurationSeconds > 0) {
                    root.seekToTime(next % root._totalDurationSeconds)
                } else {
                    root.currentTimeSeconds = root._totalDurationSeconds
                    root.playing = false
                }
                return
            }
            root.seekToTime(next)
        }
    }

    activeFocusOnTab: true
    Keys.onSpacePressed: togglePlay()
    Keys.onLeftPressed: stepShot(-1)
    Keys.onRightPressed: stepShot(1)
    Keys.onReturnPressed: if (!root.readOnly && root._currentShotId !== "") root.shotEditRequested(root._currentShotId)
    Keys.onPressed: event => {
        if (event.key === Qt.Key_Home) {
            seekToShot(0)
            event.accepted = true
        } else if (event.key === Qt.Key_End && shotsModel.count > 0) {
            seekToShot(shotsModel.count - 1)
            event.accepted = true
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.md

        // Empty state
        Ui.EmptyState {
            objectName: "cutPreviewEmptyState"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: shotsModel.count === 0
            title: "No shots to preview"
            message: "Add shots to your storyboard to play a sequential cut preview."
        }

        // Main stage viewport
        Ui.Surface {
            id: stageContainer
            objectName: "cutPreviewStage"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: Ui.Metrics.touch * 5
            visible: shotsModel.count > 0
            variant: Ui.Surface.Canvas
            clip: true

            // Aspect-fitted media frame
            Item {
                id: frameBox
                anchors.centerIn: parent
                readonly property real fitW: Math.min(parent.width, parent.height * root.aspectRatio)
                readonly property real fitH: fitW / root.aspectRatio
                readonly property bool clipReady: clipLoader.active && !!clipLoader.item
                    && (clipLoader.item.ready === undefined || clipLoader.item.ready === true)
                width: Math.max(0, fitW)
                height: Math.max(0, fitH)

                // Keyframe / still fallback image
                StableImage {
                    id: stillFrame
                    objectName: "cutPreviewStillImage"
                    anchors.fill: parent
                    fillMode: Image.PreserveAspectFit
                    visible: !frameBox.clipReady && source !== "" && status !== Image.Error
                    source: {
                        if (!root.mediaBrowser) {
                            return ""
                        }
                        const key = root._currentStillAssetId !== "" ? root._currentStillAssetId : root._currentClipAssetId
                        if (key === "") {
                            return ""
                        }
                        return (root.mediaBrowser.originals && root.mediaBrowser.originals[key])
                            || (root.mediaBrowser.thumbnails && root.mediaBrowser.thumbnails[key])
                            || ""
                    }
                }

                // Injected clip player (uses host Qt Multimedia / TimelinePlayer cleanly without leaks)
                Loader {
                    id: clipLoader
                    objectName: "cutPreviewClipLoader"
                    anchors.fill: parent
                    active: root.visible && root._currentHasClip && root._currentClipAssetId !== "" && !!root.clipPlayer
                    sourceComponent: root.clipPlayer
                    onLoaded: {
                        item.durationMs = Qt.binding(() => root._currentClipDurationMs)
                        item.assetId = Qt.binding(() => root._currentClipAssetId)
                        if (item.autoPlay !== undefined) {
                            item.autoPlay = Qt.binding(() => root.playing)
                        }
                        if (item.showControls !== undefined) {
                            item.showControls = false
                        }
                        if (root.playing) {
                            if (typeof item.setPlaying === "function") {
                                item.setPlaying(true)
                            } else if (typeof item.togglePlay === "function") {
                                item.togglePlay()
                            }
                        }
                    }
                }

                // Unrendered placeholder card
                Column {
                    anchors.centerIn: parent
                    width: Math.min(parent.width - Ui.Metrics.xl, Ui.Metrics.dialogCompactWidth)
                    spacing: Ui.Metrics.sm
                    visible: !root._currentHasClip && !root._currentHasStill

                    Ui.Icon {
                        anchors.horizontalCenter: parent.horizontalCenter
                        name: "movieOutlined"
                        size: Ui.Metrics.xxxl
                        tone: Ui.Text.Disabled
                    }
                    Ui.Text {
                        width: parent.width
                        horizontalAlignment: Text.AlignHCenter
                        text: root._currentTitle
                        role: Ui.Typography.SansTitle
                        tone: Ui.Text.Primary
                        wrapMode: Text.Wrap
                        textFormat: Text.PlainText
                    }
                    Ui.Text {
                        width: parent.width
                        horizontalAlignment: Text.AlignHCenter
                        visible: text !== ""
                        text: root._currentAction
                        role: Ui.Typography.SansBody
                        tone: Ui.Text.Secondary
                        wrapMode: Text.Wrap
                        maximumLineCount: 4
                        elide: Text.ElideRight
                        textFormat: Text.PlainText
                    }
                    Ui.Text {
                        width: parent.width
                        horizontalAlignment: Text.AlignHCenter
                        text: "Unrendered shot · " + root._currentDurationSeconds.toFixed(1) + "s placeholder"
                        role: Ui.Typography.MonoCaption
                        tone: Ui.Text.Disabled
                        textFormat: Text.PlainText
                    }
                }
            }

            // Shot caption overlay
            Rectangle {
                objectName: "cutPreviewCaptionOverlay"
                visible: root.showCaptions && root._currentShotId !== ""
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                anchors.margins: Ui.Metrics.md
                height: captionRow.implicitHeight + Ui.Metrics.lg
                radius: Ui.Metrics.radiusCard
                color: Ui.Theme.scrimMedia

                RowLayout {
                    id: captionRow
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.md
                    spacing: Ui.Metrics.md

                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: Ui.Metrics.micro

                        Ui.Text {
                            Layout.fillWidth: true
                            text: root._currentCaptionLabel
                            role: Ui.Typography.MonoCaption
                            tone: Ui.Text.OnAccent
                            elide: Text.ElideRight
                            textFormat: Text.PlainText
                        }
                        Ui.Text {
                            Layout.fillWidth: true
                            visible: root._currentAction !== ""
                            text: root._currentAction
                            role: Ui.Typography.SansLabel
                            tone: Ui.Text.OnAccent
                            elide: Text.ElideRight
                            maximumLineCount: 2
                            wrapMode: Text.Wrap
                            textFormat: Text.PlainText
                        }
                    }

                    Ui.EditorButton {
                        objectName: "cutPreviewOverlayEditButton"
                        visible: !root.readOnly && root._currentShotId !== ""
                        density: Ui.EditorButton.Compact
                        iconName: "editOutlined"
                        text: "Edit shot"
                        onClicked: root.shotEditRequested(root._currentShotId)
                    }
                }
            }
        }

        // Transport & scrub bar
        Ui.Surface {
            Layout.fillWidth: true
            visible: shotsModel.count > 0
            variant: Ui.Surface.Panel
            implicitHeight: transportRow.implicitHeight + Ui.Metrics.lg

            RowLayout {
                id: transportRow
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.md
                anchors.rightMargin: Ui.Metrics.md
                anchors.topMargin: Ui.Metrics.sm
                anchors.bottomMargin: Ui.Metrics.sm
                spacing: Ui.Metrics.sm

                Ui.ToolbarIconButton {
                    objectName: "cutPreviewPrevButton"
                    iconName: "skipPrevious"
                    text: "Previous shot"
                    enabled: root.loop || root.currentShotIndex > 0
                    onClicked: root.stepShot(-1)
                }

                Ui.ToolbarIconButton {
                    objectName: "cutPreviewPlayPauseButton"
                    iconName: root.playing ? "pause" : "playArrow"
                    text: root.playing ? "Pause (Space)" : "Play (Space)"
                    onClicked: root.togglePlay()
                }

                Ui.ToolbarIconButton {
                    objectName: "cutPreviewNextButton"
                    iconName: "skipNext"
                    text: "Next shot"
                    enabled: root.loop || root.currentShotIndex < shotsModel.count - 1
                    onClicked: root.stepShot(1)
                }

                Ui.Text {
                    objectName: "cutPreviewTimecode"
                    text: root.formatTimecode(root.currentTimeSeconds) + " / " + root.formatTimecode(root._totalDurationSeconds)
                    role: Ui.Typography.MonoCaption
                    tone: Ui.Text.Secondary
                    textFormat: Text.PlainText
                }

                Ui.Slider {
                    id: scrubSlider
                    objectName: "cutPreviewScrubSlider"
                    Layout.fillWidth: true
                    from: 0
                    to: Math.max(0.1, root._totalDurationSeconds)
                    value: root.currentTimeSeconds
                    accessibleName: "Cut preview playback position"
                    onEditStarted: root._scrubbing = true
                    onValuePreviewed: next => root.seekToTime(next)
                    onValueCommitted: next => {
                        root._scrubbing = false
                        root._lastTickMs = Date.now()
                        root.seekToTime(next)
                    }
                    onEditCanceled: {
                        root._scrubbing = false
                        root._lastTickMs = Date.now()
                    }
                }

                Ui.ToolbarIconButton {
                    objectName: "cutPreviewLoopToggle"
                    iconName: "repeat"
                    text: root.loop ? "Loop on" : "Loop off"
                    active: root.loop
                    onClicked: root.loop = !root.loop
                }

                Ui.ToolbarIconButton {
                    objectName: "cutPreviewCaptionsToggle"
                    iconName: "descriptionOutlined"
                    text: root.showCaptions ? "Hide shot captions" : "Show shot captions"
                    active: root.showCaptions
                    onClicked: root.showCaptions = !root.showCaptions
                }

                Ui.EditorButton {
                    objectName: "cutPreviewEditShotButton"
                    visible: !root.readOnly && root._currentShotId !== ""
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Flat
                    iconName: "editOutlined"
                    text: "Edit"
                    onClicked: root.shotEditRequested(root._currentShotId)
                }
            }
        }

        // Virtualized shot filmstrip
        ListView {
            id: filmstrip
            objectName: "cutPreviewFilmstrip"
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.touch + Ui.Metrics.xxl
            visible: shotsModel.count > 0
            orientation: ListView.Horizontal
            spacing: Ui.Metrics.sm
            clip: true
            reuseItems: true
            cacheBuffer: Ui.Metrics.touch * 8
            boundsBehavior: Flickable.StopAtBounds
            model: shotsModel
            ScrollBar.horizontal: Ui.ScrollBar {}

            delegate: Ui.ListRow {
                id: stripCell
                required property int index
                required property string shotId
                required property int shotNumber
                required property string title
                required property real durationSeconds
                required property string clipAssetId
                required property string stillAssetId
                required property bool hasClip
                required property bool hasStill

                readonly property bool isCurrent: index === root.currentShotIndex
                readonly property string thumbKey: stillAssetId !== "" ? stillAssetId : clipAssetId

                objectName: "cutPreviewStrip_" + shotId
                width: Ui.Metrics.touch * 2 + Ui.Metrics.lg
                height: filmstrip.height
                flat: true
                active: isCurrent
                accessibleName: "Shot " + shotNumber + ", " + title
                onClicked: root.seekToShot(stripCell.index)
                onDoubleClicked: if (!root.readOnly) root.shotEditRequested(stripCell.shotId)

                Rectangle {
                    id: cellThumb
                    x: Ui.Metrics.xs
                    y: Ui.Metrics.xs
                    width: parent.width - Ui.Metrics.md
                    height: Ui.Metrics.comfortable
                    radius: Ui.Metrics.radiusControl
                    color: Ui.Theme.surfaceInput
                    border.width: stripCell.isCurrent ? Ui.Metrics.focus : Ui.Metrics.border
                    border.color: stripCell.isCurrent ? Ui.Theme.accentPrimary : Ui.Theme.borderSubtle

                    StableImage {
                        id: cellImage
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.border
                        fillMode: Image.PreserveAspectCrop
                        source: root.mediaBrowser && stripCell.thumbKey !== ""
                            ? (root.mediaBrowser.thumbnails[stripCell.thumbKey] || "")
                            : ""
                        visible: source !== "" && status !== Image.Error
                    }
                    Ui.Icon {
                        anchors.centerIn: parent
                        visible: !cellImage.visible
                        name: stripCell.hasClip ? "movieOutlined" : "image"
                        size: Ui.Metrics.iconSm
                        tone: Ui.Text.Disabled
                    }
                }

                Ui.Text {
                    x: Ui.Metrics.xs
                    y: cellThumb.y + cellThumb.height + Ui.Metrics.micro
                    width: parent.width - Ui.Metrics.md
                    text: "#" + stripCell.shotNumber + " · " + stripCell.durationSeconds.toFixed(stripCell.durationSeconds % 1 === 0 ? 0 : 1) + "s"
                    role: Ui.Typography.MonoCaption
                    tone: stripCell.isCurrent ? Ui.Text.Primary : Ui.Text.Secondary
                    elide: Text.ElideRight
                    textFormat: Text.PlainText
                }
            }
        }

        // Status summary line
        Ui.Text {
            objectName: "cutPreviewSummary"
            Layout.fillWidth: true
            visible: shotsModel.count > 0
            text: root.shotCount + (root.shotCount === 1 ? " shot" : " shots") +
                (root._clipCount > 0 ? " · " + root._clipCount + (root._clipCount === 1 ? " clip" : " clips") : "") +
                (root._stillCount > 0 ? " · " + root._stillCount + (root._stillCount === 1 ? " still" : " stills") : "") +
                (root._unrenderedCount > 0 ? " · " + root._unrenderedCount + " unrendered" : "")
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            elide: Text.ElideRight
            textFormat: Text.PlainText
        }
    }
}
