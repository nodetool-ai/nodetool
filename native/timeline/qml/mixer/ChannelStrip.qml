pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.UiPrimitives as Ui
import NodeTool.Timeline
Ui.Surface {
    id: root
    variant: Ui.Surface.Panel
    property TimelineModel timeline: null
    property string trackId: ""
    property bool metering: true
    function cancelGesture() { view.cancelGesture() }
    property bool master: false
    property bool compact: false
    readonly property mixerChannelRow channel: controller.channelRow
    readonly property string channelId: master ? "master" : trackId
    readonly property string channelName: master ? "Master" : (channel.name || trackId)
    readonly property color accent: master ? Ui.Theme.textPrimary : TimelineVisuals.mixerTrackColor(channel.color, channel.type)
    property bool selected: false
    signal selectRequested()
    border.color: TimelineVisuals.mixerStripBorder(selected)
    property bool volumeConsumed: false
    property bool panConsumed: false
    // The params whose live value this strip holds in the mixer override during a drag.
    // JSON parameter flags keyed by mixer parameter name.
    property var previewing: ({})
    property TimelineModel previewTimeline: null
    property string previewTrackId: ""
    property bool previewMaster: false
    // JSON mixer gesture tokens keyed by parameter name.
    property var gestures: ({})
    function preview(param, value) {
        previewMaster = master
        previewTimeline = timeline
        previewTrackId = trackId
        previewing[param] = true
        previewController.previewMixer(param, value)
    }
    function release(param) {
        if (previewing[param]) { delete previewing[param]; previewController.previewMixer(param, NaN) }
    }
    function finish(param, canceled) {
        release(param)
        const gesture = gestures[param]
        delete gestures[param]
        if (gesture && gesture.recorder) {
            if (canceled) { gesture.recorder.gestureCancel(gesture.trackId, param) }
            else { gesture.recorder.gestureEnd(gesture.trackId, param) }
        }
        if (param === "volumeDb") { volumeConsumed = false } else { panConsumed = false }
    }
    onTrackIdChanged: if (view) view.cancelGesture()
    onTimelineChanged: if (view) view.cancelGesture()
    onMasterChanged: if (view) view.cancelGesture()
    readonly property AutomationRecorder recorder: master || !timeline ? null
        : AutomationUIState.recorder && AutomationUIState.recorder.timeline === timeline ? AutomationUIState.recorder : timeline.automationRecorder
    function start(param) {
        gestures[param] = {recorder: recorder, trackId: trackId}
        const used = recorder ? recorder.gestureStart(trackId,param) : false
        // The recorder now owns the handoff, including latch and touch return.
        if (used) { delete previewing[param] }
        if (param === "volumeDb") { volumeConsumed = used }
        else { panConsumed = used }
    }
    function commit(param, value) {
        const used = param === "volumeDb" ? volumeConsumed : panConsumed
        if (used || (recorder && recorder.consumes(trackId))) {
            if (recorder) recorder.record(trackId,param,value)
            return
        }
        if (previewing[param]) {
            delete previewing[param]
            previewController.commitMixer(param, value)
            return
        }
        controller.edit(param === "pan" ? (master ? "setMasterPan" : "setTrackPan") : master ? "setMasterVolume" : "setTrackVolume",
            param === "pan" ? {pan:value} : {db:value})
    }
    Component.onDestruction: {
        finish("volumeDb", false); finish("pan", false)
    }
    signal openEffect(string trackId, string effectId, var anchor)
    signal openInstrument(string trackId, var anchor)
    objectName: "mixer-strip-" + channelId
    implicitWidth: TimelineMetrics.mixerStripWidth; implicitHeight: 300
    AutomationController { id: previewController; timeline: root.previewTimeline; trackId: root.previewTrackId; master: root.previewMaster }
    AutomationController { id: controller; timeline: root.timeline; trackId: root.trackId; master: root.master }
    // The track colour bar sits inside the one-pixel strip border.
    Rectangle { x: Ui.Metrics.border; y: Ui.Metrics.border; width: parent.width-2*Ui.Metrics.border; height: TimelineMetrics.mixerAccentBarHeight; color: root.accent; radius: Ui.Metrics.micro }
    TapHandler { onTapped: root.selectRequested() }
    Connections { target: root.timeline; function onDocumentReplaced() { view.cancelGesture() } }
    AutomationReadout { id: volumeReading; timeline: root.timeline; trackId: root.trackId; target: ({kind:"mixer",param:"volumeDb"}); clock: root.visible && root.metering && root.recorder ? root.recorder.clock : null }
    AutomationReadout { id: panReading; timeline: root.timeline; trackId: root.trackId; target: ({kind:"mixer",param:"pan"}); clock: root.visible && root.metering && root.recorder ? root.recorder.clock : null }
    ChannelStripView {
        id: view
        anchors.fill: parent; anchors.margins: Ui.Metrics.xs; anchors.topMargin: Ui.Metrics.md
        meterClock: root.recorder ? root.recorder.clock : null
        metering: root.metering
        liveDb: root.master ? (root.channel.volumeDb || 0) : volumeReading.value
        livePan: root.master ? (root.channel.pan || 0) : panReading.value
        volumeRecording: root.volumeConsumed
        trackColor: root.accent
        channel: root.channel; channelId: root.channelId; channelName: root.channelName; master: root.master; compact: root.compact
        onVolumeStarted: root.start("volumeDb")
        onVolumePreview: db => { if (root.recorder && (root.volumeConsumed || root.recorder.consumes(root.trackId))) { if (!root.volumeConsumed) { root.start("volumeDb") }; view.draftDb=Math.max(-60,Math.min(6,db)); root.recorder.record(root.trackId,"volumeDb",view.draftDb) } else { root.preview("volumeDb",db) } }
        onVolumeCommit: db => root.commit("volumeDb",db)
        onVolumeEnded: root.finish("volumeDb", false)
        onVolumeCanceled: root.finish("volumeDb", true)
        onPanStarted: root.start("pan")
        onPanPreview: value => { if (root.recorder && (root.panConsumed || root.recorder.consumes(root.trackId))) { if (!root.panConsumed) { root.start("pan") }; root.recorder.record(root.trackId,"pan",value) } else { root.preview("pan",value) } }
        onPanCommit: pan => root.commit("pan",pan)
        onPanEnded: root.finish("pan", false)
        onPanCanceled: root.finish("pan", true)
        onMute: controller.edit("setTrackMuted", {muted:!root.channel.muted})
        onSolo: controller.edit("setTrackSolo", {solo:!root.channel.solo})
        onAddEffect: effect => controller.edit(root.master?"addMasterEffect":"addTrackEffect", {effect:effect})
        onToggleEffect: (effectId, enabled) => controller.edit(root.master?"updateMasterEffect":"updateTrackEffect", {effectId:effectId,patch:{enabled:enabled}})
        onOpenEffect: (effectId, anchor) => root.openEffect(root.master?"":root.trackId,effectId,anchor)
        onOpenInstrument: anchor => root.openInstrument(root.trackId, anchor)
    }
}
