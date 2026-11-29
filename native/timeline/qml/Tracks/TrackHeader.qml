pragma ComponentBehavior: Bound
// Mirrors web/src/components/timeline/Tracks/TrackHeader.tsx: the left strip
// of a track row. Top row: reorder grip, type glyph, name, index chip (V1,
// A1). Bottom row: the visibility, lock, sync-lock, mute, solo, effects,
// and delete buttons. An audio track with a music role shows the
// role as a chip before its name (docs/MUSIC-MODE.md MD4, UI-3). A color strip
// on the left edge shows the track color. An audio or midi track also shows an
// instrument icon and a volume slider with a level meter on a second row. The
// slider records through the mixer automation service and hides when
// the header is too narrow.
import QtQuick
import QtQuick.Controls as Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../mixer/faderTaper.js" as Taper
import "../mixer" as Mixer

Rectangle {
    id: header
    required property string trackId
    required property string name
    required property string trackType
    required property bool trackVisible
    required property bool locked
    required property bool muted
    required property bool solo
    required property string trackColor
    required property string musicRole
    required property int typedIndex
    required property double rowHeight
    // Registered row contributions receive the complete track document.
    required property var track
    property TimelineModel timeline: null
    property ClipGestureController gestures: null
    property TimelineViewState viewState: null
    signal deleteRequested()
    signal resizeStepRequested(real heightPx)
    readonly property alias resizeHandle: resizeHandle
    readonly property bool targeted: !TrackTargeting.untargetedTrackIds.includes(trackId)
    readonly property bool syncLocked: !TrackTargeting.syncLockOffTrackIds.includes(trackId)

    readonly property string patchKind: trackType === "video" || trackType === "overlay" ? "video" : trackType === "audio" ? "audio" : ""
    readonly property bool patched: patchKind === "video" ? SourceViewerState.patchedVideoTrackId === trackId
                                  : patchKind === "audio" && SourceViewerState.patchedAudioTrackId === trackId
    readonly property bool isSoundTrack: trackType === "audio" || trackType === "midi"
    readonly property bool automationShown: AutomationUIState.showAutomation && AutomationUIState.shownAutomationTrackIds.includes(trackId)
    readonly property color accent: TimelineVisuals.trackAccent(trackType)
    // The track's own color when the document has one, else the type accent.
    readonly property color stripColor: trackColor !== "" ? trackColor : accent
    readonly property real stripWidth: TimelineMetrics.trackStripWidth
    // The volume row: below the top row, while the header has the width and
    // the height for it.
    readonly property real volumeMinWidth: Ui.Metrics.xxxl * 3
    readonly property real volumeRowY: topRow.y + topRow.height
    readonly property real volumeRowHeight: Ui.Metrics.small
    readonly property bool volumeShown: isSoundTrack && volumeSlider.width >= volumeMinWidth
                                        && height >= volumeRowY + volumeRowHeight + Ui.Metrics.sm

    objectName: "trackHeader-" + trackId
    height: rowHeight
    color: Ui.Theme.surfaceCanvas
    border.width: activeFocus ? Ui.Metrics.focus : 0
    border.color: Ui.Theme.borderFocus
    clip: true

    // The track color strip along the left edge.
    Rectangle {
        objectName: "trackColorStrip-" + header.trackId
        width: header.stripWidth
        height: parent.height
        color: header.stripColor
    }

    HoverHandler { id: headerHover }
    AutomationController { id: automation; timeline: header.timeline; trackId: header.trackId }
    readonly property AutomationRecorder volumeRecorder: timeline ? timeline.automationRecorder : null
    AutomationReadout { id: volumeReading; timeline: header.timeline; trackId: header.trackId
        target: ({kind:"mixer",param:"volumeDb"}); clock: header.visible && header.volumeRecorder ? header.volumeRecorder.clock : null }

    // One compact row, as a conventional NLE track header: grip, source
    // patch, lock, track target, sync lock, visibility, mute, solo, the name,
    // then effects and delete. The row stays at the top of a
    // tall track.
    Row {
        id: topRow
        x: header.stripWidth + Ui.Metrics.xs
        y: Math.max(0, Math.min(Ui.Metrics.xs, (header.height - height) / 2))
        height: Ui.Metrics.compact
        spacing: Ui.Metrics.micro

        // The reorder grip.
        Ui.Icon {
            id: grip
            objectName: "trackGrip-" + header.trackId
            anchors.verticalCenter: parent.verticalCenter
            name: "dragIndicator"
            size: Ui.Metrics.iconSm
            tone: gripHover.hovered ? Ui.Text.Secondary : Ui.Text.Disabled
            HoverHandler { id: gripHover; cursorShape: Qt.OpenHandCursor }
            MouseArea {
                anchors.fill: parent
                onPressed: mouse => {
                    const p = mapToItem(null, mouse.x, mouse.y)
                    if (header.gestures) { header.gestures.pressTrack(header.trackId, "reorder", p.x, p.y) }
                }
            }
        }
        // The instrument or track-type icon in the track color.
        Ui.Icon {
            id: instrumentIcon
            objectName: "trackInstrumentIcon-" + header.trackId
            anchors.verticalCenter: parent.verticalCenter
            name: header.trackType === "midi" ? "piano" : header.trackType === "audio" ? "graphicEq" : TimelineVisuals.trackIconName(header.trackType)
            size: Ui.Metrics.iconSm
            domainColor: header.stripColor
        }
        Item { width: Ui.Metrics.xs; height: 1 }
        Ui.Text {
            id: nameText
            objectName: "trackName-" + header.trackId
            anchors.verticalCenter: parent.verticalCenter
            width: Math.min(implicitWidth, Math.max(0, muteSolo.x - topRow.x - Ui.Metrics.sm - x
                                                    - (roleChip.visible ? Math.min(roleChip.implicitWidth, Ui.Metrics.xxxl * 2) + topRow.spacing : 0)
                                                    - (instrumentName.visible ? Math.min(instrumentName.implicitWidth, Ui.Metrics.xxxl * 2) + topRow.spacing : 0)))
            text: header.name
            role: Ui.Typography.SansLabel
            tone: Ui.Text.Primary
            elide: Text.ElideRight
            HoverHandler { id: nameHover }
            Ui.Tooltip {
                objectName: "trackNameTooltip"
                trigger: nameText
                visible: nameText.truncated && (nameHover.hovered || header.activeFocus)
                text: header.name
            }
        }
        // The music role after the name, in the caption ink.
        Ui.Text {
            id: roleChip
            objectName: "trackRole-" + header.trackId
            readonly property string musicRole: header.musicRole
            readonly property string label: musicRole !== "" ? MusicProjectRules.roleLabel(musicRole) : ""
            visible: label !== "" && header.trackType === "audio"
            anchors.verticalCenter: parent.verticalCenter
            width: Math.max(0, Math.min(implicitWidth, muteSolo.x - topRow.x - Ui.Metrics.sm - x))
            text: label
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            elide: Text.ElideRight
            Accessible.role: Accessible.StaticText
            Accessible.name: "Role: " + label
        }
        // The instrument a MIDI track plays, in the caption ink.
        Ui.Text {
            id: instrumentName
            objectName: "trackInstrument-" + header.trackId
            visible: text !== ""
            anchors.verticalCenter: parent.verticalCenter
            width: Math.max(0, Math.min(implicitWidth, muteSolo.x - topRow.x - Ui.Metrics.sm - x))
            text: TimelineVisuals.instrumentLabel(header.track)
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            elide: Text.ElideRight
        }
    }

    // Mute and solo at the end of the top row: amber and green fills when on.
    component MuteSoloToggle: Item {
        id: toggle
        property string label: ""
        property string accessibleName: ""
        property bool on: false
        property color onColor: Ui.Theme.statusWarning
        readonly property string tone: on ? "success" : "idle"
        signal clicked()
        anchors.verticalCenter: parent ? parent.verticalCenter : undefined
        width: TimelineMetrics.muteSoloWidth
        height: TimelineMetrics.muteSoloHeight
        Rectangle {
            anchors.fill: parent
            radius: TimelineMetrics.muteSoloRadius
            color: toggle.on ? toggle.onColor : "transparent"
            border.width: toggle.on ? 0 : Ui.Metrics.border
            border.color: Ui.Theme.borderControl
            Behavior on color { ColorAnimation { duration: Ui.Metrics.motionQuick } }
        }
        Ui.EditorButton {
            anchors.fill: parent
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            checkable: true
            Binding on checked { value: toggle.on }
            accessibleName: toggle.accessibleName
            onClicked: toggle.clicked()
        }
        // Dark ink on the amber or green fill.
        Ui.Text {
            anchors.centerIn: parent
            text: toggle.label
            role: Ui.Typography.MonoCaption
            weight: Font.Medium
            tight: true
            tone: Ui.Text.Secondary
            domainColor: toggle.on ? Ui.Theme.surfaceCanvas : undefined
        }
    }
    Row {
        id: muteSolo
        anchors.right: parent.right
        anchors.rightMargin: Ui.Metrics.sm
        y: topRow.y
        height: topRow.height
        spacing: Ui.Metrics.xs
        // The slots keep their width on other tracks, so the columns line up.
        opacity: header.isSoundTrack ? 1 : 0
        enabled: header.isSoundTrack
        MuteSoloToggle {
            objectName: "track-muted-" + header.trackId
            Accessible.ignored: !header.isSoundTrack
            label: "M"
            on: header.muted
            onColor: Ui.Theme.statusWarning
            accessibleName: header.muted ? "Unmute track" : "Mute track"
            onClicked: if (header.timeline) { header.timeline.applyEdit("setTrackMuted", {trackId: header.trackId, muted: !header.muted}) }
        }
        MuteSoloToggle {
            objectName: "track-solo-" + header.trackId
            Accessible.ignored: !header.isSoundTrack
            label: "S"
            on: header.solo
            onColor: Ui.Theme.statusSuccess
            accessibleName: header.solo ? "Unsolo track" : "Solo track"
            onClicked: if (header.timeline) { header.timeline.applyEdit("setTrackSolo", {trackId: header.trackId, solo: !header.solo}) }
        }
    }

    Component.onDestruction: {
        if (volumeSlider.consumed && header.volumeRecorder) { header.volumeRecorder.gestureCancel(header.trackId, "volumeDb") }
        else if (slider.editing) { automation.previewMixer("volumeDb", NaN) }
    }

    // The instrument icon, the volume slider and its level meter. The slider
    // uses the mixer's automation value and dB taper. A drag commits once on
    // release. A double-click resets to 0 dB.
    // The second row: lock, track target, sync lock and visibility, then
    // the volume slider and its dB readout.
    Row {
        id: controlsRow
        x: topRow.x + grip.width + topRow.spacing
        y: header.volumeRowY
        height: header.volumeRowHeight
        spacing: Ui.Metrics.micro
        visible: header.height >= y + height
        // Source patching: Insert and Overwrite place that stream of the Source
        // monitor's clip on this track. View state, not saved in the document.
        // The slot keeps its width on other tracks, so the columns line up.
        Item {
            visible: header.patchKind !== ""
            width: Ui.Metrics.compact
            height: parent.height
            Rectangle {
                anchors.fill: patchChip
                visible: patchChip.visible
                radius: Ui.Metrics.radiusControl
                color: header.patched ? TimelineVisuals.targetFill : "transparent"
                border.width: Ui.Metrics.border
                border.color: header.patched ? TimelineVisuals.editBlue : Ui.Theme.borderSubtle
            }
            Ui.EditorButton {
                id: patchChip
                objectName: "sourcePatch-" + header.trackId
                visible: header.patchKind !== ""
                anchors.fill: parent
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                checkable: true
                active: header.patched
                Binding { target: patchChip; property: "checked"; value: header.patched }
                text: header.patchKind === "video" ? "V" : "A"
                textRole: Ui.Typography.MonoCaption
                textTone: header.patched ? Ui.Text.Primary : Ui.Text.Disabled
                accessibleName: (header.patched ? "Unpatch source " : "Patch source ") + (header.patchKind === "video" ? "video" : "audio") + " to " + header.name
                description: "Insert and Overwrite place Source " + (header.patchKind === "video" ? "video" : "audio") + " on this track"
                onClicked: SourceViewerState.togglePatch(header.patchKind, header.trackId)
            }
        }
        TrackIconButton {
            objectName: "track-locked-" + header.trackId
            anchors.verticalCenter: parent.verticalCenter
            iconKey: header.locked ? "lock" : "lockOpen"
            accessibleName: header.locked ? "Unlock track" : "Lock track"
            tone: header.locked ? "warning" : "idle"
            onClicked: if (header.timeline) { header.timeline.applyEdit("setTrackLocked", {trackId: header.trackId, locked: !header.locked}) }
        }
        // The index box doubles as the track-target toggle; a track is
        // targeted unless the person turned it off.
        Item {
            width: chip.width
            height: parent.height
            // The track ID chip: the track color on a dark tint of it.
            Rectangle {
                anchors.fill: chip
                anchors.topMargin: Ui.Metrics.xs
                anchors.bottomMargin: Ui.Metrics.xs
                radius: TimelineMetrics.trackIdChipRadius
                color: header.targeted ? TimelineVisuals.trackIdChipFill(header.stripColor) : "transparent"
                border.width: header.targeted ? 0 : Ui.Metrics.border
                border.color: Ui.Theme.borderSubtle
            }
            Ui.EditorButton {
                id: chip
                objectName: "trackTarget-" + header.trackId
                height: parent.height
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                checkable: true
                Binding { target: chip; property: "checked"; value: header.targeted }
                readonly property string label: TimelineVisuals.trackPrefix(header.trackType) + header.typedIndex
                textRole: Ui.Typography.MonoCaption
                width: idText.implicitWidth + 2 * Ui.Metrics.sm
                accessibleName: (header.targeted ? "Untarget " : "Target ") + header.name + " track"
                description: "Choose whether this track receives insert and paste commands"
                onClicked: TrackTargeting.setTrackTargeted(header.trackId, !header.targeted)
            }
            Ui.Text {
                id: idText
                anchors.centerIn: chip
                text: chip.label
                role: Ui.Typography.MonoCaption
                tight: true
                tone: Ui.Text.Disabled
                domainColor: header.targeted ? header.stripColor : undefined
            }
        }
        TrackIconButton {
            objectName: "trackSync-" + header.trackId
            anchors.verticalCenter: parent.verticalCenter
            // The slot keeps its width, so the columns line up across tracks.
            opacity: header.trackType !== "chord" ? 1 : 0
            enabled: header.trackType !== "chord"
            Accessible.ignored: !(header.trackType !== "chord")
            iconKey: header.syncLocked ? "sync" : "syncDisabled"
            accessibleName: header.syncLocked ? "Unlock track sync" : "Lock track sync"
            tone: header.syncLocked ? "idle" : "warning"
            onClicked: TrackTargeting.setTrackSyncLocked(header.trackId, !header.syncLocked)
        }
        TrackIconButton {
            objectName: "track-visible-" + header.trackId
            anchors.verticalCenter: parent.verticalCenter
            // The slot keeps its width, so the columns line up across tracks.
            visible: header.trackType !== "midi"
            Accessible.ignored: !(header.trackType !== "midi")
            iconKey: header.trackVisible ? "visibility" : "visibilityOff"
            accessibleName: header.trackVisible ? "Hide track" : "Show track"
            tone: header.trackVisible ? "idle" : "warning"
            onClicked: if (header.timeline) { header.timeline.applyEdit("setTrackVisible", {trackId: header.trackId, visible: !header.trackVisible}) }
        }
    }
    Item {
        id: volumeSlider
        objectName: "trackVolume-" + header.trackId
        readonly property real channelDb: volumeReading.value
        property bool consumed: false
        property real draftDb: channelDb
        readonly property real displayDb: slider.editing ? draftDb : channelDb
        x: controlsRow.x + controlsRow.width + Ui.Metrics.sm
        y: header.volumeRowY
        width: Math.max(0, header.width - x - Ui.Metrics.sm)
        height: header.volumeRowHeight
        visible: header.volumeShown
        Ui.Slider {
            id: slider
            objectName: "trackVolumeSlider-" + header.trackId
            width: parent.width - TimelineMetrics.trackDbReadoutWidth - Ui.Metrics.xs
            height: Ui.Metrics.iconMd
            from: 0
            to: 1
            origin: 0
            resetValue: Taper.dbToFaderPosition(0)
            resetOnDoubleTap: true
            value: Taper.dbToFaderPosition(volumeSlider.channelDb)
            accessibleName: header.name + " volume"
            enabled: header.timeline !== null
            cancelOnFocusLoss: true
            onEditStarted: volumeSlider.consumed=header.volumeRecorder ? header.volumeRecorder.gestureStart(header.trackId,"volumeDb") : false
            onValuePreviewed: position => {
                volumeSlider.draftDb=Taper.faderPositionToDb(position)
                if (header.volumeRecorder && (volumeSlider.consumed || header.volumeRecorder.consumes(header.trackId))) {
                    if (!volumeSlider.consumed) automation.previewMixer("volumeDb", NaN)
                    volumeSlider.consumed=true
                    header.volumeRecorder.record(header.trackId,"volumeDb",volumeSlider.draftDb)
                } else { automation.previewMixer("volumeDb", volumeSlider.draftDb) }
            }
            onValueCommitted: position => {
                const db = Taper.faderPositionToDb(position)
                if (volumeSlider.consumed || (header.volumeRecorder && header.volumeRecorder.consumes(header.trackId))) {
                    if (!volumeSlider.consumed) automation.previewMixer("volumeDb", NaN)
                    if (header.volumeRecorder) {
                        header.volumeRecorder.record(header.trackId,"volumeDb",db)
                        header.volumeRecorder.gestureEnd(header.trackId,"volumeDb")
                    }
                } else { automation.commitMixer("volumeDb", db) }
                volumeSlider.consumed=false
            }
            onEditCanceled: {
                automation.previewMixer("volumeDb", NaN)
                if (header.volumeRecorder) { header.volumeRecorder.gestureCancel(header.trackId,"volumeDb") }
                volumeSlider.consumed=false
                volumeSlider.draftDb=volumeSlider.channelDb
            }
        }
        Ui.Text {
            id: volumeReadout
            objectName: "trackVolumeReadout-" + header.trackId
            anchors.right: parent.right
            width: TimelineMetrics.trackDbReadoutWidth
            height: slider.height
            horizontalAlignment: Text.AlignRight
            verticalAlignment: Text.AlignVCenter
            text: Taper.formatDb(volumeSlider.displayDb)
            role: Ui.Typography.MonoCaption
            tone: Ui.Text.Secondary
        }
        // The level meter under the slider track: left and right peaks, the
        // mixer's meter source and taper.
        Mixer.MixerMeter {
            objectName: "trackMeter-" + header.trackId
            clock: header.volumeRecorder ? header.volumeRecorder.clock : null
            channelId: header.trackId
            active: header.volumeShown
            horizontal: true
            y: slider.height+Ui.Metrics.micro
            width: slider.width
            height: 2*Ui.Metrics.micro+Ui.Metrics.border
        }

    }

    // Effects and delete show while the pointer is on the
    // header, or while a lane is open, so the name keeps the space. They
    // sit over the end of the name on the header colour.
    Rectangle {
        anchors.fill: trailing
        anchors.leftMargin: -Ui.Metrics.sm
        opacity: trailing.opacity
        color: header.color
    }
    Row {
        id: trailing
        readonly property bool shown: headerHover.hovered || header.activeFocus || header.automationShown
        anchors.right: muteSolo.left
        anchors.rightMargin: Ui.Metrics.xs
        y: topRow.y
        height: topRow.height
        opacity: shown ? 1 : 0
        spacing: Ui.Metrics.micro
        TrackEffectsButton {
            effectCount: automation.channelRow.effects.length
            hasEnabledEffects: automation.channelRow.effects.some(effect => effect.enabled)
            visible: header.isSoundTrack || header.trackType === "video"
            trackId: header.trackId
            timeline: header.timeline
        }
        TrackIconButton {
            objectName: "track-delete-" + header.trackId
            iconKey: "deleteOutline"
            accessibleName: "Delete track"
            tone: "idle"
            onClicked: header.deleteRequested()
        }
    }

    // borderBottom: 1px divider.
    Rectangle {
        anchors.bottom: parent.bottom
        width: parent.width
        height: 1
        color: Ui.Theme.borderSubtle
    }
    MouseArea {
        id: resizeHandle
        objectName: "trackResize-" + header.trackId
        anchors.bottom: parent.bottom
        width: parent.width
        height: 6
        cursorShape: Qt.SizeVerCursor
        onPressed: mouse => {
            forceActiveFocus()
            const p = mapToItem(null, mouse.x, mouse.y)
            if (header.gestures) { header.gestures.pressTrack(header.trackId, "resize", p.x, p.y) }
        }
        Keys.onPressed: event => {
            if (event.key !== Qt.Key_Up && event.key !== Qt.Key_Down) { return }
            const step = event.modifiers & Qt.ShiftModifier ? 32 : 8
            const authored = header.rowHeight / (header.viewState ? header.viewState.verticalZoom : 1)
            const next = Math.max(24, Math.min(300, authored + (event.key === Qt.Key_Down ? step : -step)))
            event.accepted = true
            header.resizeStepRequested(next)
        }
    }
}
