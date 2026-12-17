pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.TimelinePlayer
import QtQuick.Controls as Controls
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "faderTaper.js" as Taper
Item {
    id: root
    property PlaybackClock meterClock: null
    property bool metering: true
    // JSON data from the document, controller, or shared JavaScript API.
    property var channel: ({})
    property string channelId: ""
    property string channelName: ""
    property bool master: false
    property bool compact: false
    // The track color: the strip's top bar and its instrument icon.
    property color trackColor: Ui.Theme.textPrimary
    property real liveDb: channel.volumeDb || 0
    property real livePan: channel.pan || 0
    property real draftDb: channel.volumeDb || 0
    property real draftPan: channel.pan || 0
    property bool volumeRecording: false
    property bool volumeGesture: false
    property bool panGesture: false
    signal volumeStarted()
    signal volumePreview(real db)
    signal volumeEnded()
    signal volumeCanceled()
    signal panStarted()
    signal panPreview(real value)
    signal panEnded()
    signal panCanceled()
    signal volumeCommit(real db)
    signal panCommit(real pan)
    signal mute()
    signal solo()
    signal addEffect(var effect)
    signal toggleEffect(string effectId, bool enabled)
    signal openEffect(string effectId, var anchor)
    signal openInstrument(var anchor)
    readonly property real displayDb: volumeGesture ? draftDb : liveDb
    readonly property real displayPan: panGesture ? draftPan : livePan
    function cancelGesture() {
        if (volumeGesture) { volumeCanceled() }
        if (panGesture) { panCanceled() }
        volumeGesture=false; panGesture=false; fader.dragging=false; pan.dragging=false
    }
    function endVolume() { if(volumeGesture) { volumeCommit(draftDb); volumeGesture=false; volumeEnded() } }
    function endPan() { if(panGesture) { panCommit(draftPan); panGesture=false; panEnded() } }
    // The strip height the name, device slot, pan row, readout, gaps and a minimum fader travel take.
    readonly property real insertReserve: head.height + TimelineMetrics.mixerSlotHeight + TimelineMetrics.mixerPanRowHeight
        + Ui.Metrics.compact + 5 * Ui.Metrics.xs + Ui.Metrics.touch
    Ui.Text { role: Ui.Typography.SansLabel;
        id: head; x: 0
        width: parent.width-x; height: Math.max(Ui.Metrics.iconSm, implicitHeight)
        text: root.channelName; elide: Text.ElideRight; }
    Ui.Surface {
        id: device; variant: Ui.Surface.Input; anchors.top: head.bottom; anchors.topMargin: Ui.Metrics.xs
        radius: TimelineMetrics.mixerSlotRadius; border.width: 0
        width: parent.width; height: TimelineMetrics.mixerSlotHeight
        // JSON data from the document, controller, or shared JavaScript API.
        // The same label the track header shows.
        readonly property string midiDeviceText: root.channel && root.channel.instrumentLabel !== undefined ? root.channel.instrumentLabel : TimelineVisuals.instrumentLabel(root.channel)
        Ui.Text {
            id: deviceLabel
            visible: root.master || root.channel.type !== "midi"
            role: Ui.Typography.SansCaption
            anchors.fill: parent
            anchors.leftMargin: Ui.Metrics.xs
            verticalAlignment: Text.AlignVCenter
            elide: Text.ElideRight
            text: root.master ? "Stereo out" : "Audio"
            tone: Ui.Text.Secondary
        }
        Ui.EditorButton {
            id: instrumentButton
            objectName: "instrument-device-" + root.channelId
            visible: !root.master && root.channel.type === "midi"
            anchors.fill: parent
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            // The slot draws its own icon and label, so a long name truncates inside 72.
            accessibleName: root.channelName + " instrument: " + device.midiDeviceText
            onClicked: root.openInstrument(instrumentButton)
            text: device.midiDeviceText
            display: Controls.AbstractButton.IconOnly
            Controls.ToolTip.text: device.midiDeviceText
            Controls.ToolTip.visible: hovered
            Controls.ToolTip.delay: Ui.Metrics.tooltipDelay
            Row {
                anchors.fill: parent; anchors.leftMargin: Ui.Metrics.xs; anchors.rightMargin: Ui.Metrics.xs
                spacing: Ui.Metrics.xs
                Ui.Icon { anchors.verticalCenter: parent.verticalCenter; name: "piano"; size: Ui.Metrics.iconXs; domainColor: root.trackColor }
                Ui.Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - Ui.Metrics.iconXs - parent.spacing
                    text: device.midiDeviceText; role: Ui.Typography.SansCaption; elide: Text.ElideRight
                }
            }
        }
    }
    InsertSlots {
        id: inserts; anchors.top: device.bottom; anchors.topMargin: Ui.Metrics.xs
        width: parent.width; channelId: root.channelId; channel: root.channelName; effects: root.channel.effects || []
        // The inserts give way first, so the fader keeps a usable travel in a short panel.
        maxListHeight: Math.max(TimelineMetrics.mixerSlotHeight, Math.min(4 * TimelineMetrics.mixerSlotHeight, root.height - root.insertReserve))
        onAdd: effect => root.addEffect(effect)
        onToggle: (id,enabled) => root.toggleEffect(id,enabled)
        onOpen: (id,anchor) => root.openEffect(id,anchor)
    }
    Item {
        id: body; anchors.top: inserts.bottom; anchors.topMargin: Ui.Metrics.xs; anchors.bottom: readout.top; anchors.bottomMargin: Ui.Metrics.xs
        width: parent.width
        Item {
            id: side
            width: root.compact ? parent.width : Ui.Metrics.comfortable
            height: root.compact ? TimelineMetrics.mixerPanRowHeight : parent.height
            x: root.compact ? 0 : parent.width-width
            Item {
                id: pan; objectName: "pan-" + root.channelId
                width: TimelineMetrics.mixerPanKnobSize; height: TimelineMetrics.mixerPanKnobSize; x: root.compact ? 0 : Ui.Metrics.xs
                property bool dragging: false
                property real startX: 0
                property real startY: 0
                property real startValue: 0
                activeFocusOnTab: true
                Accessible.role: Accessible.Slider
                Accessible.name: root.channelName + " pan"
                Accessible.description: Taper.panValueText(root.displayPan)
                function finish() { dragging=false; root.endPan() }
                function cancel() { dragging=false; root.panGesture=false; root.draftPan=root.channel.pan || 0; root.panCanceled() }
                function nudge(next) {
                    if (!root.panGesture) { root.panStarted() }
                    root.panGesture=true
                    root.draftPan=Math.max(-1,Math.min(1,next))
                    root.panPreview(root.draftPan)
                }
                onEnabledChanged: if (!enabled && root.panGesture) cancel()
                onVisibleChanged: if (!visible && root.panGesture) cancel()
                onActiveFocusChanged: if(!activeFocus && root.panGesture) cancel()
                Keys.onPressed: event => {
                    if (event.key === Qt.Key_Escape && root.panGesture) { cancel(); event.accepted=true; return }
                    var current=root.displayPan, next=current
                    var step=event.modifiers & Qt.ShiftModifier ? .001 : .01
                    switch(event.key) {
                    case Qt.Key_Right: case Qt.Key_Up: next=current+step; break
                    case Qt.Key_Left: case Qt.Key_Down: next=current-step; break
                    case Qt.Key_PageUp: next=current+.1; break
                    case Qt.Key_PageDown: next=current-.1; break
                    case Qt.Key_Home: next=-1; break
                    case Qt.Key_End: next=1; break
                    case Qt.Key_Delete: case Qt.Key_Backspace: next=0; break
                    default: return
                    }
                    nudge(next); event.accepted=true
                }
                Keys.onReleased: event => { if(root.panGesture) { finish(); event.accepted=true } }
                Canvas {
                    id: panDial; anchors.fill: parent
                    onPaint: {
                        var ctx=getContext("2d"), c=width/2, r=c-3
                        var angle=root.displayPan*135
                        ctx.reset(); ctx.beginPath(); ctx.arc(c,c,r-2,0,2*Math.PI)
                        ctx.fillStyle=Ui.Theme.actionHover; ctx.fill()
                        ctx.lineWidth=3; ctx.lineCap="round"; ctx.strokeStyle=Ui.Theme.borderSubtle
                        ctx.beginPath(); ctx.arc(c,c,r,-225*Math.PI/180,45*Math.PI/180); ctx.stroke()
                        ctx.strokeStyle=Ui.Theme.accentPrimary; ctx.beginPath()
                        ctx.arc(c,c,r,-Math.PI/2,(angle-90)*Math.PI/180,angle<0); ctx.stroke()
                        ctx.beginPath(); ctx.moveTo(c,c)
                        ctx.lineTo(c+Math.cos((angle-90)*Math.PI/180)*(r-4),c+Math.sin((angle-90)*Math.PI/180)*(r-4))
                        ctx.strokeStyle=Ui.Theme.textPrimary; ctx.lineWidth=2; ctx.stroke()
                        if(pan.activeFocus) { ctx.strokeStyle=Ui.Theme.accentPrimary; ctx.lineWidth=1; ctx.strokeRect(0,0,width,height) }
                    }
                    Connections { target: root; function onDisplayPanChanged() { panDial.requestPaint() } }
                    Connections { target: pan; function onActiveFocusChanged() { panDial.requestPaint() } }
                    Connections { target: Ui.Theme; function onEffectiveSchemeChanged() { panDial.requestPaint() } }
                }
                MouseArea {
                    anchors.fill: parent; cursorShape: Qt.SizeAllCursor
                    onPressed: event => {
                        pan.forceActiveFocus(); pan.startValue=root.displayPan
                        pan.startX=event.x; pan.startY=event.y; pan.dragging=true
                        root.panStarted(); root.draftPan=root.displayPan; root.panGesture=true
                    }
                    onPositionChanged: event => {
                        if(!pan.dragging) return
                        var delta=pan.startY-event.y+event.x-pan.startX
                        pan.nudge(pan.startValue+delta*2/(160*(event.modifiers & Qt.ShiftModifier ? 10 : 1)))
                    }
                    onReleased: pan.finish()
                    onCanceled: pan.cancel()
                    onDoubleClicked: { pan.dragging=false; root.panStarted(); root.panGesture=false; root.panCommit(0); root.panEnded() }
                }
            }
            Ui.Text { role: Ui.Typography.MonoCaption; x: root.compact ? TimelineMetrics.mixerPanKnobSize + Ui.Metrics.xs : 0; anchors.verticalCenter: root.compact ? pan.verticalCenter : undefined; y: root.compact ? 0 : TimelineMetrics.mixerPanKnobSize + Ui.Metrics.sm; width: root.compact ? parent.width - x : side.width; elide: Text.ElideRight; text: Taper.formatPan(root.displayPan); tone: Ui.Text.Secondary; horizontalAlignment: Text.AlignHCenter }
            Item {
                // The master has no mute or solo.
                visible: !root.master
                x: 0; y: root.compact ? TimelineMetrics.mixerPanKnobSize + Ui.Metrics.sm : 2 * (TimelineMetrics.mixerPanKnobSize + Ui.Metrics.sm); height: root.compact ? TimelineMetrics.mixerToggleHeight : Ui.Metrics.compact * 2 + Ui.Metrics.xs
                width: parent.width
                // The roomy strip stacks the two toggles beside the fader.
                MixerToggle {
                    buttonName: "mute-" + root.channelId
                    width: root.compact ? (side.width - Ui.Metrics.xs) / 2 : side.width
                    label: "M"
                    on: !!root.channel.muted
                    onColor: Ui.Theme.statusWarning
                    accessibleName: (root.channel.muted ? "Unmute " : "Mute ") + root.channelName
                    onClicked: root.mute()
                }
                MixerToggle {
                    buttonName: "solo-" + root.channelId
                    x: root.compact ? (side.width + Ui.Metrics.xs) / 2 : 0
                    y: root.compact ? 0 : Ui.Metrics.compact + Ui.Metrics.xs
                    width: root.compact ? (side.width - Ui.Metrics.xs) / 2 : side.width
                    label: "S"
                    on: !!root.channel.solo
                    onColor: Ui.Theme.statusSuccess
                    accessibleName: (root.channel.solo ? "Unsolo " : "Solo ") + root.channelName
                    onClicked: root.solo()
                }
            }
        }
        Item {
            id: level
            y: root.compact ? TimelineMetrics.mixerPanRowHeight + Ui.Metrics.xs : 0; height: parent.height-y
            width: root.compact ? parent.width : parent.width - side.width - Ui.Metrics.xs
            MixerFader {
                id: fader; objectName: "fader-" + root.channelId
                // The fader and the meter fill the strip's column, edge to edge with the slots and the readout.
                height: parent.height; width: Math.max(Ui.Metrics.small, parent.width - TimelineMetrics.mixerMeterWidth - Ui.Metrics.xs)
                value: root.displayDb
                minimumDb: root.volumeRecording ? -60 : -120
                maximumDb: root.volumeRecording ? 6 : 24
                label: root.channelName+" volume"
                onStarted: root.volumeStarted()
                onPreview: db => { root.volumeGesture=true; root.draftDb=db; root.volumePreview(db) }
                onCommit: db => { root.volumeCommit(db); root.volumeGesture=false; root.volumeEnded() }
                onCanceled: { root.volumeGesture=false; root.draftDb=root.channel.volumeDb || 0; root.volumeCanceled() }
            }
            MixerMeter {
                objectName: "mixer-meter-"+root.channelId
                clock: root.meterClock
                active: root.metering
                x: parent.width - width; width: TimelineMetrics.mixerMeterWidth; height: parent.height
                channelId: root.channelId
            }
        }
    }
    Ui.TextField {
        id: readout
        objectName: "db-readout-" + root.channelId
        anchors.bottom: parent.bottom
        width: parent.width
        density: Ui.EditorButton.Compact
        role: Ui.Typography.MonoCaption
        // The 72-wide strip drops the unit, so "-12.0" fits; the accessible name keeps it.
        value: activeFocus ? (root.channel.volumeDb || 0).toFixed(1) : Taper.formatDb(root.displayDb).replace(" dB", "")
        horizontalAlignment: TextInput.AlignHCenter
        valid: Taper.parseDb(text) !== null
        errorText: qsTr("Enter a level in dB")
        accessibleName: root.channelName + " level (dB)"
        onValueCommitted: text => {
            const next = Taper.parseDb(text)
            if (next !== null) { root.volumeStarted(); root.volumeCommit(next); root.volumeEnded() }
        }
    }
}
