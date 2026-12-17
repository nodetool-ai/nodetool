// The chord regions of a chord track (web daw/harmony/ChordLaneBody.tsx).
// Click an empty spot to add a one-bar chord there, drag across empty space to
// draw one, drag a chord to move it, drag its edges to resize it, and press
// Delete to remove the selected chord. A click selects a chord for the Harmony
// panel's chord editor. Every change snaps to beats and is one undo step.
// UI thread only.
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Item {
    id: body
    required property TimelineModel timeline
    required property string trackId
    required property double msPerPx
    property bool locked: false
    readonly property alias chordModel: lane
    objectName: "chordLane-" + trackId

    ChordLaneModel {
        id: lane
        timeline: body.timeline
        trackId: body.trackId
    }

    // Empty space: a click adds a chord, a drag draws one. Right clicks fall through to the lane menu.
    MouseArea {
        id: drawArea
        objectName: "chordLaneDraw-" + body.trackId
        anchors.fill: parent
        enabled: !body.locked
        acceptedButtons: Qt.LeftButton
        property real fromX: 0
        property bool dragged: false
        onPressed: mouse => { fromX = mouse.x; dragged = false; body.forceActiveFocus() }
        onPositionChanged: mouse => { if (Math.abs(mouse.x - fromX) > Ui.Metrics.xs) dragged = true }
        onReleased: mouse => {
            if (dragged) lane.draw(fromX * body.msPerPx, mouse.x * body.msPerPx)
            else lane.addAt(mouse.x * body.msPerPx)
        }
    }

    Rectangle {
        objectName: "chordLaneDrawPreview"
        visible: drawArea.pressed && drawArea.dragged
        x: Math.min(drawArea.fromX, drawArea.mouseX)
        width: Math.abs(drawArea.mouseX - drawArea.fromX)
        y: Ui.Metrics.xs
        height: body.height - 2 * Ui.Metrics.xs
        radius: Ui.Metrics.radiusControl
        color: TimelineVisuals.alphaColor(TimelineVisuals.chord, 0.35)
    }

    Repeater {
        model: lane
        delegate: Rectangle {
            id: region
            required property string chordId
            required property double startMs
            required property double durationMs
            required property string label
            required property int root
            required property bool selected
            // A drag moves or resizes the region in place, and the release commits it.
            property real dragDx: 0
            property real dragDw: 0
            objectName: "chordRegion-" + chordId
            x: startMs / body.msPerPx + dragDx
            width: Math.max(Ui.Metrics.sm, durationMs / body.msPerPx + dragDw - dragDx)
            y: Ui.Metrics.xs
            height: body.height - 2 * Ui.Metrics.xs
            radius: Ui.Metrics.radiusControl
            color: TimelineVisuals.alphaColor(TimelineVisuals.chord, selected ? 0.95 : 0.7)
            border.width: selected ? Ui.Metrics.focus : Ui.Metrics.border
            border.color: selected ? Ui.Theme.accentPrimary : Ui.Theme.borderSubtle
            activeFocusOnTab: true
            Accessible.role: Accessible.Button
            Accessible.name: "Chord " + label

            Ui.Text {
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.sm
                anchors.rightMargin: Ui.Metrics.sm
                verticalAlignment: Text.AlignVCenter
                elide: Text.ElideRight
                role: Ui.Typography.MonoCaption
                text: region.label
            }

            function commit(): void {
                const dx = dragDx
                const dw = dragDw
                dragDx = 0
                dragDw = 0
                if (dx !== 0 || dw !== 0) lane.place(chordId, startMs + dx * body.msPerPx, durationMs + (dw - dx) * body.msPerPx)
            }

            MouseArea {
                objectName: "chordMove-" + region.chordId
                anchors.fill: parent
                enabled: !body.locked
                acceptedButtons: Qt.LeftButton
                cursorShape: Qt.SizeAllCursor
                property real pressX: 0
                onPressed: mouse => {
                    pressX = mapToItem(body, mouse.x, 0).x
                    lane.select(region.chordId)
                    region.forceActiveFocus()
                }
                onPositionChanged: mouse => {
                    const dx = mapToItem(body, mouse.x, 0).x - pressX
                    region.dragDx = dx
                    region.dragDw = dx
                }
                onReleased: region.commit()
            }
            Repeater {
                model: [-1, 1]
                delegate: MouseArea {
                    id: edge
                    required property int modelData
                    objectName: "chordEdge-" + region.chordId + (modelData < 0 ? "-left" : "-right")
                    enabled: !body.locked
                    width: Ui.Metrics.sm
                    height: region.height
                    x: modelData < 0 ? 0 : region.width - width
                    cursorShape: Qt.SizeHorCursor
                    property real pressX: 0
                    onPressed: mouse => { pressX = mapToItem(body, mouse.x, 0).x; lane.select(region.chordId) }
                    onPositionChanged: mouse => {
                        const dx = mapToItem(body, mouse.x, 0).x - pressX
                        if (modelData < 0) region.dragDx = dx
                        else region.dragDw = dx
                    }
                    onReleased: region.commit()
                }
            }
            Keys.onPressed: event => {
                if (body.locked || (event.key !== Qt.Key_Delete && event.key !== Qt.Key_Backspace)) return
                lane.remove(chordId)
                event.accepted = true
            }
        }
    }
}
