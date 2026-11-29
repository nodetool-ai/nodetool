// One virtualized lane. The parent owns selection, settings and gesture previews.
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "PianoRollTools.js" as Tools
import "PianoRollNotes.js" as Notes

Item {
    id: row
    required property var panel
    required property var lane
    required property int index
    property bool pooled: false
    ListView.onPooled: row.pooled = true
    ListView.onReused: { row.pooled = false; beams.requestPaint(); }
    onIndexChanged: beams.requestPaint()
    readonly property bool selected: panel.keyOf(lane) === panel.selectedLaneKey
    // The header column is a raised strip, so lane names read apart from the steps.
    Rectangle {
        width: row.panel.nameWidth
        height: parent.height
        color: row.selected ? Ui.Theme.actionSelected : Ui.Theme.surfacePanel
    }
    // The lane header: a flat button with a left-aligned name. The selected lane carries the
    // accent bar at its left edge and the selected shade across header and steps.
    Ui.EditorButton {
        x: Ui.Metrics.micro
        // The name stops short of the note label, so a long drum name elides instead of overlapping it.
        width: row.panel.nameWidth - x - (pitchLabel.visible ? pitchLabel.width + Ui.Metrics.md : 0)
        height: parent.height
        text: row.panel.laneName(row.lane)
        accessibleName: qsTr("Select lane %1").arg(text)
        variant: Ui.EditorButton.Flat
        contentAlignment: Qt.AlignLeft
        textRole: Ui.Typography.MonoLabel
        textTone: row.selected ? Ui.Text.Primary : Ui.Text.Secondary
        checked: row.selected
        onClicked: {
            row.panel.forceActiveFocus();
            row.panel.selectLane(row.lane);
        }
    }
    // A named drum lane also shows its note, right-aligned, as a DAW step editor does.
    Ui.Text {
        id: pitchLabel
        x: row.panel.nameWidth - width - Ui.Metrics.md
        anchors.verticalCenter: parent.verticalCenter
        visible: !!row.lane && row.lane.type === "note" && text !== row.panel.laneName(row.lane)
        text: row.lane && row.lane.type === "note" ? Notes.pitchName(row.lane.pitch) : ""
        role: Ui.Typography.MonoCaption
        tone: Ui.Text.Secondary
    }
    Rectangle {
        width: Ui.Metrics.micro
        height: parent.height
        color: Ui.Theme.accentPrimary
        visible: row.selected
    }
    Rectangle {
        x: row.panel.nameWidth - Ui.Metrics.border
        width: Ui.Metrics.border
        height: parent.height
        color: Ui.Theme.borderSubtle
    }
    Rectangle {
        width: row.panel.nameWidth
        height: Ui.Metrics.border
        anchors.bottom: parent.bottom
        color: Ui.Theme.borderSubtle
    }
    Canvas {
        id: beams
        x: row.panel.nameWidth
        width: parent.width - x
        height: parent.height
        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()
        Connections {
            target: row.panel
            enabled: !row.pooled
            function onRepaintRequested() {
                beams.requestPaint();
            }
        }
        onPaint: {
            const ctx = getContext("2d");
            ctx.reset();
            // Alternate rows carry a faint band, so a beam is easy to follow to its lane.
            ctx.fillStyle = Ui.Theme.surfaceCanvas;
            ctx.fillRect(0, 0, width, height);
            // The selected lane: a 5% accent wash across its grid row.
            if (row.selected) {
                ctx.globalAlpha = 0.05;
                ctx.fillStyle = Ui.Theme.accentPrimary;
                ctx.fillRect(0, 0, width, height);
                ctx.globalAlpha = 1;
            }
            if (!row.selected && row.index % 2 === 1) {
                ctx.globalAlpha = 0.35;
                ctx.fillStyle = Ui.Theme.surfacePanel;
                ctx.fillRect(0, 0, width, height);
                ctx.globalAlpha = 1;
            }
            const lane = row.lane, panel = row.panel;
            if (!lane || row.pooled) { return; }
            const settings = panel.laneSettings(lane), range = panel.laneRange(lane);
            const step = Tools.divisionTicks(panel.laneSettings(panel.selectedLane).grid);
            const end = panel.scrollTick + width / panel.pxPerTick;
            ctx.fillStyle = Ui.Theme.borderSubtle;
            for (const tick of step * panel.pxPerTick >= Ui.Metrics.xs ? Tools.stepLineTicks(panel.scrollTick, end, step, panel.phase) : []) {
                ctx.fillRect(Math.round((tick - panel.scrollTick) * panel.pxPerTick), 0, Ui.Metrics.border, height);
            }
            if (panel.midi.valid) {
                // Beat lines sit between the step and the bar lines.
                const beat = panel.midi.gridStepTicks("beat");
                if (beat > step && beat * panel.pxPerTick >= Ui.Metrics.xs) {
                    ctx.fillStyle = Ui.Theme.borderStrong;
                    ctx.globalAlpha = 0.35;
                    for (const tick of Tools.stepLineTicks(panel.scrollTick, end, beat, panel.phase)) {
                        ctx.fillRect(Math.round((tick - panel.scrollTick) * panel.pxPerTick), 0, Ui.Metrics.border, height);
                    }
                    ctx.globalAlpha = 1;
                }
                // Bar lines match the piano roll: the strong border at partial opacity.
                ctx.fillStyle = Ui.Theme.borderStrong;
                ctx.globalAlpha = 0.75;
                for (const tick of Tools.stepLineTicks(panel.scrollTick, end, panel.midi.gridStepTicks("bar"), panel.phase)) {
                    ctx.fillRect(Math.round((tick - panel.scrollTick) * panel.pxPerTick), 0, Ui.Metrics.border, height);
                }
                ctx.globalAlpha = 1;
            }
            ctx.fillStyle = Ui.Theme.borderSubtle;
            ctx.fillRect(0, height - Ui.Metrics.border, width, Ui.Metrics.border);
            const data = panel.laneData(lane);
            const zero = data && data.kind === "pitchBend" ? height * range.max / (range.max - range.min) : height;
            const selected = new Set(panel.selectedIds);
            for (const event of panel.eventsOf(lane)) {
                if (panel.tickOf(lane, event) < panel.midi.windowFromTick || panel.tickOf(lane, event) >= panel.midi.windowToTick) {
                    continue;
                }
                const x = (panel.tickOf(lane, event) - panel.scrollTick) * panel.pxPerTick;
                if (x + settings.penWidth < 0 || x > width) {
                    continue;
                }
                const value = panel.valueOf(lane, event);
                const y = lane.type === "note" ? height * (1 - value / 127) : height * (range.max - value) / (range.max - range.min);
                const beamHeight = Math.max(Ui.Metrics.border, Math.abs(zero - y));
                const top = data && data.kind === "pitchBend" ? Math.min(zero, y) : height - beamHeight;
                if (lane.type === "note") {
                    // A step: a dark track tint with a value bar filling from the bottom in the track color.
                    const cellWidth = Math.max(settings.penWidth, step * panel.pxPerTick - 2 * TimelineMetrics.stepEditorStepInsetX);
                    const cellX = Math.round(x) + (cellWidth > settings.penWidth ? TimelineMetrics.stepEditorStepInsetX : 0);
                    const cellY = TimelineMetrics.stepEditorStepInsetY, cellHeight = height - 2 * cellY;
                    const radius = TimelineMetrics.stepEditorStepRadius;
                    ctx.globalAlpha = event.muted ? 0.4 : 1;
                    ctx.fillStyle = TimelineVisuals.alphaColor(panel.trackColor, 0.22);
                    ctx.beginPath(); ctx.roundedRect(cellX, cellY, cellWidth, cellHeight, radius, radius); ctx.fill();
                    const barHeight = Math.max(Ui.Metrics.border, cellHeight * value / 127);
                    ctx.fillStyle = selected.has(event.id) ? TimelineVisuals.lighterColor(panel.trackColor, 1.3) : panel.trackColor;
                    ctx.beginPath(); ctx.roundedRect(cellX, cellY + cellHeight - barHeight, cellWidth, barHeight, radius, radius); ctx.fill();
                    if (selected.has(event.id) || settings.frames) {
                        ctx.strokeStyle = selected.has(event.id) ? Ui.Theme.textPrimary : Ui.Theme.borderControl;
                        ctx.lineWidth = Ui.Metrics.border;
                        ctx.beginPath(); ctx.roundedRect(cellX + 0.5, cellY + 0.5, cellWidth - 1, cellHeight - 1, radius, radius); ctx.stroke();
                    }
                    ctx.globalAlpha = 1;
                    continue;
                }
                const rgb = lane.type === "note" ? Notes.velocityColor(value) : [Ui.Theme.accentPrimary.r * 255, Ui.Theme.accentPrimary.g * 255, Ui.Theme.accentPrimary.b * 255];
                const color = Notes.mixColor(rgb, [255, 255, 255], selected.has(event.id) ? 0.5 : 0);
                ctx.fillStyle = color;
                ctx.strokeStyle = selected.has(event.id) ? Ui.Theme.textPrimary : Notes.mixColor(rgb, [0, 0, 0], 0.35);
                ctx.lineWidth = Ui.Metrics.border;
                if (!event.muted) {
                    ctx.fillRect(Math.round(x), Math.round(top), settings.penWidth, Math.round(beamHeight));
                }
                if (settings.frames || event.muted) {
                    const inset = Ui.Metrics.border / 2;
                    ctx.strokeRect(Math.round(x) + inset, Math.round(top) + inset, Math.max(0, settings.penWidth - Ui.Metrics.border), Math.max(0, beamHeight - Ui.Metrics.border));
                }
            }
        }
    }
}
