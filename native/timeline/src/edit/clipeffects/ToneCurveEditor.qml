pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../../../qml/color/ColorWheelMath.js" as WheelMath

Column {
    id: root
    property bool cyclic: false
    // Named curves of one effect, each neutral at 0.5: [{value, label, periodic, strip, caption}].
    // Set with curves, the editor edits curves[channel] instead of the fixed hue or RGB fields.
    property var customChannels: []
    property var curves: ({})
    readonly property var customSpec: customChannels.find(item => item.value === channel) ?? null
    readonly property bool periodic: customSpec ? !!customSpec.periodic : cyclic
    readonly property bool flat: customSpec ? true : cyclic
    property var hueCurve: undefined
    property var saturationCurve: undefined
    property var master: []
    property var r: undefined
    property var g: undefined
    property var b: undefined
    property bool disabled: false
    property string channel: customChannels.length ? customChannels[0].value : cyclic ? "hueCurve" : "master"
    readonly property var channels: customChannels.length ? customChannels : cyclic ? [{value: "hueCurve", label: "Hue → hue"}, {value: "saturationCurve", label: "Hue → saturation"}] : [
        {
            value: "master",
            label: "Master"
        },
        {
            value: "r",
            label: "Red"
        },
        {
            value: "g",
            label: "Green"
        },
        {
            value: "b",
            label: "Blue"
        }
    ]
    readonly property string channelLabel: channels.find(item => item.value === channel)?.label ?? channel
    readonly property color curveColor: channel === "r" ? Ui.Theme.statusError : channel === "g" ? Ui.Theme.statusSuccess : channel === "b" ? Ui.Theme.statusInfo : Ui.Theme.textPrimary
    // The points of the document. A preview step reaches only the picture, through the transient
    // model path, so these hold their value until the gesture commits.
    readonly property list<point> documentPoints: typedPoints(editablePoints(customChannels.length ? curves[channel] : root[channel]))
    // The handles on the graph: the gesture's own points while a drag runs, else the document's.
    readonly property list<point> handles: dragIndex >= 0 ? typedPoints(draft) : documentPoints
    // The curve as the editor shows and writes it. A point dragged off the graph leaves it.
    readonly property var points: removing ? withoutPoint(draft, dragIndex) : dragIndex >= 0 ? draft : plainPoints(documentPoints)
    readonly property real stripHeight: Ui.Metrics.sm
    // Zero keeps the graph square.
    property real graphHeight: 0
    property int dragIndex: -1
    property bool dragChanged: false
    // The dragged point is outside the graph and goes on release.
    property bool removing: false
    property int hoverIndex: -1
    property var draft: []
    // The point the readout shows: the dragged point, else the hovered one.
    readonly property int readoutIndex: dragIndex >= 0 ? dragIndex : hoverIndex
    readonly property bool hasReadout: readoutIndex >= 0 && readoutIndex < handles.length
    readonly property point readoutPoint: hasReadout ? handles[readoutIndex] : Qt.point(0, 0)
    signal patch(var change, string phase)
    signal gestureStarted
    signal gestureCancelled
    spacing: Ui.Metrics.md
    readonly property string paintKey: {
        if (!root.visible) return ""
        const specKey = customSpec ? (customSpec.value + ":" + (customSpec.strip || "")) : ""
        const dragged = dragIndex >= 0 && dragIndex < handles.length && !removing ? handles[dragIndex] : null
        const active = dragged ? dragged.x + "," + dragged.y : ""
        return specKey + "|" + curveColor + "|" + (flat ? 1 : 0) + "|" + (periodic ? 1 : 0) + "|" + active + "|" + JSON.stringify(points)
    }
    property string lastPaintKey: ""
    function maybePaint() {
        if (!graph || !root.visible || !graph.visible) return
        if (paintKey === lastPaintKey) return
        lastPaintKey = paintKey
        graph.requestPaint()
    }
    onPaintKeyChanged: maybePaint()
    onVisibleChanged: if (visible) maybePaint()
    onDisabledChanged: if (disabled)
        cancelDrag()
    Component.onDestruction: if (dragIndex >= 0)
        gestureCancelled()
    function identity() {
        if (flat) return [{x: 0, y: 0.5}, {x: 1, y: 0.5}];
        return [
            {
                x: 0,
                y: 0
            },
            {
                x: 1,
                y: 1
            }
        ];
    }
    // The typed copy of plain {x, y} points, and the plain copy that a patch carries.
    function typedPoints(source) { return source.map(point => Qt.point(point.x, point.y)) }
    function plainPoints(source) { return Array.from(source, point => ({x: point.x, y: point.y})) }
    function withoutPoint(source, index) { return source.slice(0, index).concat(source.slice(index + 1)) }
    function clamp(value) {
        return Math.min(1, Math.max(0, value));
    }
    function editablePoints(source) {
        if (!source || source.length < (periodic ? 1 : 2))
            return identity();
        const valid = source.filter(point => Number.isFinite(point.x) && Number.isFinite(point.y)).map(point => ({
                    x: clamp(point.x),
                    y: clamp(point.y)
                }));
        if (!periodic) return valid.length < 2 ? identity() : valid.sort((a, b) => a.x - b.x);
        if (!valid.length) return identity();
        const knots = new Map();
        for (const point of valid) {
            if (point.x === 1 && knots.has(0)) continue;
            knots.set(point.x === 1 ? 0 : point.x, point.y);
        }
        const normalized = Array.from(knots, ([x, y]) => ({x, y})).sort((a, b) => a.x - b.x);
        const middle = normalized.filter(point => point.x > 0);
        const first = normalized[0], last = normalized[normalized.length - 1];
        const red = first.x === 0 ? first.y
            : last.y + (first.y - last.y) * (1 - last.x) / (first.x + 1 - last.x);
        return [{x: 0, y: red}].concat(middle, [{x: 1, y: red}]);
    }
    function write(next, phase = "apply") {
        if (disabled)
            return;
        const change = {};
        change[channel] = next;
        patch(change, phase);
    }
    function movePoint(source, index, next) {
        if (periodic && (index === 0 || index === source.length - 1)) {
            return source.map((point, i) => i === 0 || i === source.length - 1 ? {x: point.x, y: clamp(next.y)} : point);
        }
        const left = index === 0 ? 0 : source[index - 1].x;
        const right = index === source.length - 1 ? 1 : source[index + 1].x;
        const gap = Math.min(0.005, Math.max(0, (right - left) / 3));
        const lower = index === 0 ? 0 : left + gap;
        const upper = index === source.length - 1 ? 1 : right - gap;
        return source.map((point, i) => i === index ? {
                x: Math.min(upper, Math.max(lower, next.x)),
                y: clamp(next.y)
            } : point);
    }
    // The points after a click at `next`, and the index of the point the click placed.
    function placePoint(source, next) {
        const existing = source.findIndex(point => Math.abs(point.x - next.x) < 0.005);
        if (periodic && (existing === 0 || existing === source.length - 1))
            return {points: movePoint(source, existing, next), index: existing};
        if (existing >= 0)
            return {points: source.map((point, i) => i === existing ? {x: point.x, y: next.y} : point), index: existing};
        // No point shares the x of `next`, so it lands after the points to its left.
        let index = 0;
        while (index < source.length && source[index].x <= next.x) ++index;
        return {points: source.slice(0, index).concat([next], source.slice(index)), index};
    }
    function addPoint(next) {
        if (disabled)
            return;
        write(placePoint(plainPoints(documentPoints), {x: clamp(next.x), y: clamp(next.y)}).points);
    }
    function canRemove(source, index) {
        if (periodic && (index === 0 || index === source.length - 1)) return false;
        return source.length > 2;
    }
    function removePoint(index) {
        if (canRemove(documentPoints, index))
            write(withoutPoint(plainPoints(documentPoints), index));
    }
    function beginDrag(index) {
        if (disabled)
            return;
        // The draft comes first: the handles switch to it with dragIndex, so the handle under the
        // pointer keeps its delegate.
        draft = plainPoints(documentPoints);
        dragChanged = false;
        removing = false;
        dragIndex = index;
        gestureStarted();
    }
    // A press on the graph places a point and drags it in one gesture: the picture shows the new
    // point at once, and the release writes one undo entry.
    function beginPlace(next) {
        if (disabled)
            return;
        const placed = placePoint(plainPoints(documentPoints), next);
        draft = placed.points;
        removing = false;
        dragChanged = true;
        dragIndex = placed.index;
        gestureStarted();
        write(draft, "preview");
    }
    // `next` is clamped to the graph. `outside` says the pointer is far enough off it to remove an
    // interior point, which comes back when the pointer returns.
    function dragPoint(next, outside) {
        if (dragIndex < 0)
            return;
        const interior = dragIndex > 0 && dragIndex < draft.length - 1;
        const leaving = !!outside && interior && canRemove(draft, dragIndex);
        draft = movePoint(draft, dragIndex, next);
        removing = leaving;
        dragChanged = true;
        write(points, "preview");
    }
    function finishDrag() {
        if (dragIndex < 0)
            return;
        const final = points;
        const unchanged = !dragChanged || JSON.stringify(final) === JSON.stringify(plainPoints(documentPoints));
        if (unchanged)
            gestureCancelled();
        else
            write(final, "commit");
        dragIndex = -1;
        removing = false;
    }
    function cancelDrag() {
        if (dragIndex < 0)
            return;
        dragIndex = -1;
        removing = false;
        gestureCancelled();
    }
    Row {
        width: parent.width
        spacing: Ui.Metrics.md
        Row {
            width: parent.width - reset.width - Ui.Metrics.md
            Accessible.name: "Curve channel"
            Repeater {
                model: root.channels
                delegate: Ui.EditorButton {
                    required property var modelData
                    width: parent.width / root.channels.length
                    objectName: "toneCurveChannel_" + modelData.value
                    text: modelData.label
                    density: Ui.EditorButton.Compact
                    variant: Ui.EditorButton.Flat
                    enabled: !root.disabled
                    active: root.channel === modelData.value
                    onClicked: {
                        root.cancelDrag();
                        root.channel = modelData.value;
                    }
                }
            }
        }
        Ui.EditorButton {
            id: reset
            objectName: "toneCurveReset"
            text: "Reset"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Flat
            enabled: !root.disabled
            onClicked: {
                root.cancelDrag();
                root.write(root.flat || root.channel === "master" ? root.identity() : undefined);
            }
        }
    }
    Connections { target: Ui.Theme; function onEffectiveSchemeChanged() { graph.requestPaint() } }
    Canvas {
        id: graph
        objectName: "toneCurveGraph"
        width: parent.width
        height: root.graphHeight > 0 ? root.graphHeight : width
        antialiasing: true
        Accessible.role: Accessible.Grouping
        Accessible.name: root.channelLabel + " tone curve"
        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()
        Keys.onEscapePressed: event => {
            if (root.dragIndex >= 0)
                root.cancelDrag();
            else
                event.accepted = false;
        }
        // A one-pixel line centered on a pixel row draws sharp.
        function crisp(value) {
            return Math.round(value) + 0.5;
        }
        onPaint: {
            const ctx = getContext("2d");
            ctx.reset();
            ctx.fillStyle = Ui.Theme.surfacePanel;
            ctx.fillRect(0, 0, width, height);
            if (root.customSpec && root.customSpec.strip) {
                // The input's color behind the curve, and a solid band along the bottom.
                // Data colors of the input axis, drawn as narrow solid columns.
                const columns = 64;
                for (let i = 0; i < columns; ++i) {
                    const left = Math.floor(width * i / columns), right = Math.ceil(width * (i + 1) / columns);
                    ctx.fillStyle = WheelMath.stripColor(root.customSpec.strip, (i + 0.5) / columns);
                    ctx.globalAlpha = 0.22;
                    ctx.fillRect(left, 0, right - left, height - root.stripHeight);
                    ctx.globalAlpha = 1;
                    ctx.fillRect(left, height - root.stripHeight, right - left, root.stripHeight);
                }
            }
            ctx.strokeStyle = Ui.Theme.borderSubtle;
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (const fraction of [0.25, 0.5, 0.75]) {
                ctx.moveTo(crisp(width * fraction), 0);
                ctx.lineTo(crisp(width * fraction), height);
                ctx.moveTo(0, crisp(height * fraction));
                ctx.lineTo(width, crisp(height * fraction));
            }
            ctx.stroke();
            ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
            ctx.strokeStyle = Ui.Theme.textDisabled;
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 3]);
            ctx.beginPath();
            ctx.moveTo(0, root.flat ? crisp(height / 2) : height);
            ctx.lineTo(width, root.flat ? crisp(height / 2) : 0);
            ctx.stroke();
            const curve = root.points;
            const toX = x => x * width, toY = y => (1 - y) * height;
            const active = root.dragIndex >= 0 && root.dragIndex < root.handles.length && !root.removing ? root.handles[root.dragIndex] : null;
            if (active) {
                // Guides from the dragged point to both axes, for the readout.
                ctx.strokeStyle = root.curveColor;
                ctx.globalAlpha = 0.45;
                ctx.beginPath();
                ctx.moveTo(crisp(toX(active.x)), height);
                ctx.lineTo(crisp(toX(active.x)), toY(active.y));
                ctx.moveTo(0, crisp(toY(active.y)));
                ctx.lineTo(toX(active.x), crisp(toY(active.y)));
                ctx.stroke();
                ctx.globalAlpha = 1;
            }
            ctx.setLineDash([]);
            // The renderer interpolates straight between points and holds the end values flat to
            // the graph's edges, so the editor draws the same shape.
            ctx.strokeStyle = root.curveColor;
            ctx.lineWidth = 2;
            ctx.lineJoin = "round";
            ctx.lineCap = "round";
            ctx.beginPath();
            if (curve.length) {
                ctx.moveTo(0, toY(curve[0].y));
                for (const point of curve)
                    ctx.lineTo(toX(point.x), toY(point.y));
                ctx.lineTo(width, toY(curve[curve.length - 1].y));
            }
            ctx.stroke();
        }
        // The pointer as fractions of the graph, not clamped.
        function rawPoint(item, x, y) {
            const position = item.mapToItem(graph, x, y);
            return {
                x: position.x / width,
                y: 1 - position.y / height,
                outside: position.x < -Ui.Metrics.xxl || position.x > width + Ui.Metrics.xxl
                    || position.y < -Ui.Metrics.xxl || position.y > height + Ui.Metrics.xxl
            };
        }
        function eventPoint(item, x, y) {
            const raw = rawPoint(item, x, y);
            return {
                x: root.clamp(raw.x),
                y: root.clamp(raw.y)
            };
        }
        MouseArea {
            anchors.fill: parent
            enabled: !root.disabled
            preventStealing: true
            cursorShape: pressed ? Qt.ClosedHandCursor : Qt.CrossCursor
            onPressed: mouse => {
                graph.forceActiveFocus();
                root.beginPlace(graph.eventPoint(this, mouse.x, mouse.y));
            }
            onPositionChanged: mouse => {
                if (pressed)
                    root.dragPoint(graph.eventPoint(this, mouse.x, mouse.y), graph.rawPoint(this, mouse.x, mouse.y).outside);
            }
            onReleased: root.finishDrag()
            onCanceled: root.cancelDrag()
        }
        Repeater {
            model: root.handles.length
            delegate: Rectangle {
                id: point
                required property int index
                // A stale delegate can bind once more after the list shrinks.
                readonly property point spot: index < root.handles.length ? root.handles[index] : Qt.point(0, 0)
                readonly property bool dragged: root.dragIndex === index
                property bool pointerOver: false
                readonly property bool hovered: pointerOver || dragged
                objectName: "toneCurvePoint_" + index
                width: hovered ? Ui.Metrics.lg : Ui.Metrics.md + Ui.Metrics.micro
                height: width
                radius: width / 2
                x: spot.x * graph.width - width / 2
                y: (1 - spot.y) * graph.height - height / 2
                // The dragged point fills with the channel color. A point dragged off the graph fades.
                color: dragged ? root.curveColor : Ui.Theme.surfacePanel
                border.color: root.curveColor
                border.width: hovered || activeFocus ? Ui.Metrics.focus : Ui.Metrics.border
                opacity: dragged && root.removing ? 0.35 : 1
                activeFocusOnTab: true
                Behavior on width {
                    NumberAnimation { duration: Ui.Metrics.motionQuick; easing.type: Easing.OutCubic }
                }
                Component.onDestruction: if (root.hoverIndex === index)
                    root.hoverIndex = -1
                Accessible.role: Accessible.Button
                Accessible.name: root.channelLabel + " point " + (index + 1) + ", input " + spot.x.toFixed(2) + ", output " + spot.y.toFixed(2)
                Keys.onPressed: event => {
                    if (root.disabled)
                        return;
                    if (event.key === Qt.Key_Escape && root.dragIndex >= 0) {
                        root.cancelDrag();
                        event.accepted = true;
                        return;
                    }
                    if (root.dragIndex >= 0)
                        return;
                    if (event.key === Qt.Key_Delete || event.key === Qt.Key_Backspace) {
                        root.removePoint(index);
                        event.accepted = true;
                        return;
                    }
                    const step = event.modifiers & Qt.ShiftModifier ? 0.05 : 0.01;
                    const current = root.documentPoints[index];
                    const dx = event.key === Qt.Key_Left ? -step : event.key === Qt.Key_Right ? step : 0;
                    const dy = event.key === Qt.Key_Up ? step : event.key === Qt.Key_Down ? -step : 0;
                    if (!dx && !dy)
                        return;
                    root.write(root.movePoint(root.plainPoints(root.documentPoints), index, {
                        x: root.clamp(current.x + dx),
                        y: root.clamp(current.y + dy)
                    }));
                    event.accepted = true;
                }
                MouseArea {
                    // The hit target is larger than the dot.
                    anchors.fill: parent
                    anchors.margins: -Ui.Metrics.sm
                    enabled: !root.disabled
                    hoverEnabled: true
                    preventStealing: true
                    acceptedButtons: Qt.LeftButton | Qt.RightButton
                    cursorShape: pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                    onContainsMouseChanged: {
                        point.pointerOver = containsMouse;
                        if (containsMouse)
                            root.hoverIndex = point.index;
                        else if (root.hoverIndex === point.index)
                            root.hoverIndex = -1;
                    }
                    onPressed: mouse => {
                        point.forceActiveFocus();
                        if (mouse.button === Qt.LeftButton)
                            root.beginDrag(point.index);
                    }
                    onPositionChanged: mouse => {
                        if (pressed && root.dragIndex >= 0)
                            root.dragPoint(graph.eventPoint(this, mouse.x, mouse.y), graph.rawPoint(this, mouse.x, mouse.y).outside);
                    }
                    // A right-click removes the point on release.
                    onReleased: mouse => {
                        if (mouse.button === Qt.RightButton) {
                            if (root.dragIndex < 0)
                                root.removePoint(point.index);
                            return;
                        }
                        root.finishDrag();
                    }
                    onCanceled: root.cancelDrag()
                    onDoubleClicked: mouse => {
                        if (mouse.button !== Qt.LeftButton)
                            return;
                        root.cancelDrag();
                        root.removePoint(point.index);
                    }
                }
            }
        }
        Rectangle {
            // Live readout of the dragged or hovered point. It sits in the corner away from the point.
            objectName: "toneCurveReadout"
            readonly property bool leftSide: !root.hasReadout || root.readoutPoint.x > 0.5 || root.readoutPoint.y < 0.5
            visible: root.hasReadout
            x: leftSide ? Ui.Metrics.xs : graph.width - width - Ui.Metrics.xs
            y: Ui.Metrics.xs
            width: readout.implicitWidth + 2 * Ui.Metrics.sm
            height: readout.implicitHeight + 2 * Ui.Metrics.micro
            radius: Ui.Metrics.radiusControl
            color: Ui.Theme.surfaceOverlay
            border.color: Ui.Theme.borderSubtle
            border.width: Ui.Metrics.border
            Ui.Text {
                id: readout
                objectName: "toneCurveReadoutText"
                anchors.centerIn: parent
                role: Ui.Typography.MonoCaption
                tone: root.removing ? Ui.Text.Secondary : Ui.Text.Primary
                text: !root.hasReadout ? "" : root.removing && root.dragIndex >= 0 ? "Release to remove"
                    : "In " + root.readoutPoint.x.toFixed(2) + "  Out " + root.readoutPoint.y.toFixed(2)
            }
        }
    }
    Ui.Text {
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
        wrapMode: Text.WordWrap
        width: parent.width
        readonly property string editing: "Click or drag on the graph to add a point. Drag points to shape the curve. Drag an interior point off the graph, right-click it, double-click it, or press Delete to remove it. Press Escape during a drag to undo the drag."
        text: root.customSpec ? (root.customSpec.caption || "") + " " + editing : (root.cyclic ? "Input: red, yellow, green, cyan, blue, magenta, red. Red endpoints move together. " + (root.channel === "hueCurve" ? "Output: -180° at bottom, 0° at center, +180° at top. " : "Output: 0× at bottom, 1× at center, 2× at top. ") : "") + editing
    }
}
