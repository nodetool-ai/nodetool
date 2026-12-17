pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.UiPrimitives as Ui
import QtQuick.Controls as Controls
import NodeTool.Timeline
Ui.Surface {
    id: root
    variant: Ui.Surface.Canvas
    property TimelineModel timeline: null
    // Strips are a fixed width and stay left-aligned; the canvas right of them stays empty (D67).
    readonly property bool compact: true
    readonly property real stripWidth: TimelineMetrics.mixerStripWidth
    readonly property real masterWidth: TimelineMetrics.mixerStripWidth
    readonly property real channelsWidth: !channels.count ? width-masterWidth-4*Ui.Metrics.xs
        : Math.min(width-masterWidth-4*Ui.Metrics.xs, channels.count*(stripWidth+TimelineMetrics.mixerStripGap))
    implicitHeight: 300
    // The strip the user clicked last; its border reads one step lighter.
    property string selectedChannelId: ""
    AutomationController { id: controller; timeline: root.timeline }
    ListView {
        id: channels
        objectName: "mixerChannels"
        x: Ui.Metrics.xs; y: Ui.Metrics.xs; width: root.channelsWidth; height: parent.height-2*Ui.Metrics.xs
        orientation: ListView.Horizontal
        reuseItems: true
        cacheBuffer: root.stripWidth
        spacing: TimelineMetrics.mixerStripGap
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        model: controller.channels
        delegate: ChannelStrip {
            required property string channelTrackId
            property bool pooled: false
            width: root.stripWidth; height: channels.height
            visible: !pooled
            metering: !pooled && x+width>channels.contentX && x<channels.contentX+channels.width
            ListView.onPooled: { pooled=true; cancelGesture() }
            ListView.onReused: pooled=false
            trackId: channelTrackId; timeline: root.timeline; compact: root.compact
            selected: root.selectedChannelId === channelTrackId
            onSelectRequested: root.selectedChannelId = channelTrackId
            onOpenEffect: (trackId,effectId,anchor) => effectPopover.show(trackId,effectId,anchor)
            onOpenInstrument: (trackId,anchor) => instrumentPopover.show(trackId,anchor)
        }
        Controls.ScrollBar.horizontal: Ui.ScrollBar {}
    }
    // Centered in the space the strips would fill, left of the pinned master.
    Ui.EmptyState {
        objectName: "mixerEmptyState"
        visible: channels.count===0
        x: channels.x + (channels.width - width) / 2
        anchors.verticalCenter: parent.verticalCenter
        maxTextWidth: Math.max(0, Math.min(Ui.Metrics.dialogCompactWidth, channels.width - 2*Ui.Metrics.lg))
        title: "No audio or MIDI tracks"
        message: "Add an audio or MIDI track to mix it here."
    }
    // The master sits pinned right of the strips on a canvas-tinted gutter.
    Rectangle {
        x: channels.x + channels.width + Ui.Metrics.xs; width: root.masterWidth + 2 * Ui.Metrics.xs; height: parent.height
        color: TimelineVisuals.mixerMasterGutter
        Ui.Separator { height: parent.height; orientation: Qt.Vertical }
    }
    ChannelStrip {
        selected: root.selectedChannelId === "master"
        onSelectRequested: root.selectedChannelId = "master"
        x: channels.x+channels.width+2*Ui.Metrics.xs; y: Ui.Metrics.xs
        width: root.masterWidth; height: parent.height-2*Ui.Metrics.xs; master: true; timeline: root.timeline; compact: root.compact
        onOpenEffect: (trackId,effectId,anchor) => effectPopover.show(trackId,effectId,anchor)
    }
    EffectDevicePopover { id: effectPopover; timeline: root.timeline }
    InstrumentDevicePopover { id: instrumentPopover; timeline: root.timeline }
}
