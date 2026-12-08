import QtQuick
import QtQuick.Controls.Basic as Basic
import NodeTool.UiPrimitives as Ui
import "NumberFieldMath.js" as NumberMath

Basic.TextField {
    id: root
    // Node and NodeEditing draw the node editor field frame: a quiet fill with no idle border. Node marks only a rejected owner value, NodeEditing also an unparsable draft. NodeEditing is the editor overlaid on a painted card field, which always shows its focus border.
    enum Variant { Field, Node, NodeEditing }
    property int variant: Ui.NumberField.Field
    property real value: 0
    property bool integer: false
    property int minDecimals: 0
    property bool showSlider: true
    property bool showSteppers: integer
    property bool scrubbable: true
    property string displayValue: formatValue(value)
    property string accessibleName: ""
    property string unit: ""
    property real from: -Infinity
    property real to: Infinity
    property real stepSize: 1
    property bool valid: true
    property string errorText: ""
    property int density: Ui.EditorButton.Standard
    property bool previewWhileTyping: true
    property bool editing: false
    property real editBaseline: 0
    property bool editBaselineEmpty: false
    // A quiet field shows its value as coloured text with no box until it has focus, as in an editor's property list.
    property bool quiet: false
    property color quietColor: Theme.accentPrimary
    readonly property bool boxed: !quiet || activeFocus
    readonly property bool dragging: dragArea.dragExceeded
    readonly property real speedFactor: dragArea.speedFactor
    readonly property bool pointerHovered: root.hovered || dragArea.containsMouse || decArea.containsMouse || incArea.containsMouse
    readonly property real parsedDraftValue: NumberMath.parseNumericText(text).value
    readonly property bool draftValid: {
        if (Number.isNaN(parsedDraftValue)) return false
        if (integer && !Number.isInteger(parsedDraftValue)) return false
        const b = NumberMath.normalizedBounds(from, to)
        if (b.hasMin && parsedDraftValue < b.min) return false
        if (b.hasMax && parsedDraftValue > b.max) return false
        return true
    }
    readonly property bool hasRange: NumberMath.hasFiniteRange(from, to)
    readonly property bool hasDisplayNumber: editing ? draftValid : (displayValue.trim() !== "" && Number.isFinite(value))
    readonly property real effectiveNumericValue: editing ? (draftValid ? parsedDraftValue : value) : value
    readonly property real progressRatio: hasRange && hasDisplayNumber ? NumberMath.progressRatio(effectiveNumericValue, from, to) : 0
    readonly property bool sliderVisible: showSlider && hasRange && boxed && hasDisplayNumber
    readonly property bool steppersAvailable: showSteppers && enabled && !readOnly && boxed && !activeFocus && !dragging && variant !== Ui.NumberField.NodeEditing
    readonly property bool speedBadgeVisible: dragging && speedFactor < 0.999
    readonly property bool canDecrement: {
        if (!enabled || readOnly) return false
        const b = NumberMath.normalizedBounds(from, to)
        if (!b.hasMin) return true
        return !hasDisplayNumber || effectiveNumericValue > b.min
    }
    readonly property bool canIncrement: {
        if (!enabled || readOnly) return false
        const b = NumberMath.normalizedBounds(from, to)
        if (!b.hasMax) return true
        return !hasDisplayNumber || effectiveNumericValue < b.max
    }
    readonly property real leadingInset: root.boxed ? Metrics.md : 0
    readonly property real trailingChromeWidth: speedBadgeVisible
        ? speedBadge.width + Metrics.xs
        : steppersAvailable ? stepperRow.implicitWidth + Metrics.xs : 0
    readonly property real trailingInset: {
        let inset = Metrics.md
        if (unitLabel.visible && root.boxed) inset += unitLabel.width + Metrics.md
        inset += trailingChromeWidth
        return inset
    }
    signal editStarted()
    signal valuePreviewed(real value)
    signal valueCommitted(real value)
    signal editCanceled()
    Accessible.name: accessibleName
    Accessible.description: valid && draftValid ? unit : errorText
    implicitHeight: Math.max(density === Ui.EditorButton.Compact ? Metrics.compact : density === Ui.EditorButton.Comfortable ? Metrics.comfortable : Metrics.standard, contentHeight + Metrics.md)
    leftPadding: root.LayoutMirroring.enabled ? trailingInset : leadingInset
    rightPadding: root.LayoutMirroring.enabled ? leadingInset : trailingInset
    topPadding: Metrics.xs; bottomPadding: Metrics.xs
    font.family: Typography.family(Typography.MonoLabel)
    font.pixelSize: Typography.pixelSize(Typography.MonoLabel)
    font.weight: Typography.weight(Typography.MonoLabel)
    color: !enabled ? Theme.textDisabled : boxed ? Theme.textPrimary : quietColor
    placeholderTextColor: Theme.textSecondary
    font.underline: !boxed && pointerHovered
    selectionColor: Theme.accentPrimary; selectedTextColor: Theme.textOnAccent
    cursorVisible: activeFocus && !dragging
    Component.onCompleted: text = displayValue

    function formatValue(v) {
        return NumberMath.formatDisplay(v, integer, minDecimals)
    }

    function formatDragValue(v, decimals) {
        if (integer) return NumberMath.formatDisplay(v, true, 0)
        const minDec = Math.max(minDecimals, decimals > 0 ? Math.min(decimals, 2) : 0)
        return NumberMath.formatFloat(v, minDec)
    }

    function initialNumericValue() {
        if (draftValid) return parsedDraftValue
        if (displayValue.trim() !== "" && Number.isFinite(value)) return value
        return NumberMath.clamp(Number.isFinite(value) ? value : 0, from, to)
    }

    function isValidDraft() {
        const parsed = NumberMath.parseNumericText(text)
        if (!parsed.valid) return false
        if (integer && !Number.isInteger(parsed.value)) return false
        const b = NumberMath.normalizedBounds(from, to)
        if (b.hasMin && parsed.value < b.min) return false
        if (b.hasMax && parsed.value > b.max) return false
        return true
    }

    function begin() {
        if (!editing) {
            editBaseline = value
            editBaselineEmpty = displayValue.trim() === ""
            editing = true
            editStarted()
        }
    }

    function stopStepperRepeat() {
        stepperDelayTimer.stop()
        stepperRepeatTimer.stop()
        stepperState.active = false
    }

    function cancelDrag(restore) {
        if (!dragArea.dragExceeded && !dragArea.pressed) return
        dragArea.aborted = true
        dragArea.dragExceeded = false
        dragArea.speedFactor = 1
        if (restore) cancelEdit()
    }

    function cancelEdit() {
        stopStepperRepeat()
        if (editing) {
            editing = false
            text = displayValue
            editCanceled()
        }
    }

    function commitValue(next) {
        editing = false
        if (editBaselineEmpty || next !== editBaseline) valueCommitted(next)
        else {
            text = displayValue
            editCanceled()
        }
    }

    function finishEdit() {
        if (!editing || !valid || !draftValid) return
        const next = parsedDraftValue
        commitValue(next)
    }

    function applyStep(direction, modifiers) {
        if (readOnly || !enabled) return
        begin()
        const factor = (modifiers & Qt.ShiftModifier) ? 10 : (modifiers & Qt.AltModifier) ? 0.1 : 1
        const base = draftValid ? parsedDraftValue : initialNumericValue()
        const next = NumberMath.stepValue(base, direction, stepSize, factor, from, to, integer)
        text = formatValue(next)
        valuePreviewed(next)
    }

    function applyPageStep(direction, modifiers) {
        if (readOnly || !enabled) return
        begin()
        const factor = (modifiers & Qt.ShiftModifier) ? 100 : (modifiers & Qt.AltModifier) ? 1 : 10
        const base = draftValid ? parsedDraftValue : initialNumericValue()
        const next = NumberMath.stepValue(base, direction, stepSize, factor, from, to, integer)
        text = formatValue(next)
        valuePreviewed(next)
    }

    QtObject {
        id: stepperState
        property bool active: false
        property int direction: 0
        property int modifiers: Qt.NoModifier
    }

    Timer {
        id: stepperDelayTimer
        interval: 400
        repeat: false
        onTriggered: if (stepperState.active) stepperRepeatTimer.start()
    }

    Timer {
        id: stepperRepeatTimer
        interval: 75
        repeat: true
        onTriggered: {
            if (!stepperState.active || !root.enabled || root.readOnly) {
                root.stopStepperRepeat()
                return
            }
            root.applyStep(stepperState.direction, stepperState.modifiers)
        }
    }

    Ui.Text {
        id: unitLabel
        LayoutMirroring.enabled: false
        anchors.left: root.LayoutMirroring.enabled ? parent.left : undefined
        anchors.right: root.LayoutMirroring.enabled || !root.boxed ? undefined : parent.right
        x: root.boxed ? 0 : root.leftPadding + root.contentWidth + Metrics.xs
        anchors.leftMargin: Metrics.md + (root.LayoutMirroring.enabled ? root.trailingChromeWidth : 0)
        anchors.rightMargin: Metrics.md + (!root.LayoutMirroring.enabled ? root.trailingChromeWidth : 0)
        anchors.verticalCenter: parent.verticalCenter
        text: root.unit
        visible: text !== ""
        role: Typography.SansCaption
        tone: Ui.Text.Secondary
    }

    Rectangle {
        id: speedBadge
        objectName: "numberFieldSpeedBadge"
        LayoutMirroring.enabled: false
        z: 3
        visible: root.speedBadgeVisible
        anchors.right: root.LayoutMirroring.enabled ? undefined : parent.right
        anchors.left: root.LayoutMirroring.enabled ? parent.left : undefined
        anchors.rightMargin: Metrics.xs
        anchors.leftMargin: Metrics.xs
        anchors.verticalCenter: parent.verticalCenter
        width: speedLabel.implicitWidth + Metrics.sm
        height: Math.min(parent.height - Metrics.xs * 2, Metrics.iconMd)
        radius: Metrics.xs
        color: Theme.surfaceOverlay
        border.width: Metrics.border
        border.color: Theme.borderControl
        Ui.Text {
            id: speedLabel
            anchors.centerIn: parent
            role: Typography.MonoCaption
            tone: Ui.Text.Secondary
            tight: true
            text: root.speedFactor < 0.01
                ? (root.speedFactor * 100).toFixed(1) + "%"
                : Math.max(1, Math.round(root.speedFactor * 100)) + "%"
        }
    }

    Row {
        id: stepperRow
        objectName: "numberFieldSteppers"
        LayoutMirroring.enabled: false
        z: 2
        spacing: Metrics.micro
        visible: root.steppersAvailable
        opacity: root.pointerHovered ? 1 : 0
        anchors.right: root.LayoutMirroring.enabled ? undefined : parent.right
        anchors.left: root.LayoutMirroring.enabled ? parent.left : undefined
        anchors.rightMargin: Metrics.xs
        anchors.leftMargin: Metrics.xs
        anchors.verticalCenter: parent.verticalCenter
        Behavior on opacity {
            enabled: !Theme.reducedMotion
            NumberAnimation { duration: Metrics.motionQuick }
        }

        Rectangle {
            id: decrementButton
            objectName: "numberFieldDecrement"
            width: Metrics.iconSm
            height: Metrics.iconSm
            radius: Metrics.xs
            color: decArea.pressed ? Theme.actionPressed : decArea.containsMouse ? Theme.actionHover : "transparent"
            border.width: Metrics.border
            border.color: !root.canDecrement ? Theme.borderSubtle : decArea.containsMouse ? Theme.accentPrimary : Theme.borderControl
            Accessible.role: Accessible.Button
            Accessible.name: qsTr("Decrease %1").arg(root.accessibleName !== "" ? root.accessibleName : qsTr("value"))
            Ui.Icon {
                anchors.centerIn: parent
                name: "remove"
                size: Metrics.iconXs
                tone: !root.canDecrement ? Ui.Text.Disabled : decArea.containsMouse ? Ui.Text.Primary : Ui.Text.Secondary
            }
            MouseArea {
                id: decArea
                anchors.fill: parent
                enabled: root.steppersAvailable && root.canDecrement
                hoverEnabled: true
                preventStealing: true
                cursorShape: Qt.PointingHandCursor
                onPressed: mouse => {
                    mouse.accepted = true
                    stepperState.active = true
                    stepperState.direction = -1
                    stepperState.modifiers = mouse.modifiers
                    root.applyStep(-1, mouse.modifiers)
                    stepperDelayTimer.restart()
                }
                onReleased: {
                    if (!stepperState.active) return
                    root.stopStepperRepeat()
                    root.finishEdit()
                }
                onCanceled: {
                    if (!stepperState.active) return
                    root.stopStepperRepeat()
                    root.cancelEdit()
                }
            }
        }

        Rectangle {
            id: incrementButton
            objectName: "numberFieldIncrement"
            width: Metrics.iconSm
            height: Metrics.iconSm
            radius: Metrics.xs
            color: incArea.pressed ? Theme.actionPressed : incArea.containsMouse ? Theme.actionHover : "transparent"
            border.width: Metrics.border
            border.color: !root.canIncrement ? Theme.borderSubtle : incArea.containsMouse ? Theme.accentPrimary : Theme.borderControl
            Accessible.role: Accessible.Button
            Accessible.name: qsTr("Increase %1").arg(root.accessibleName !== "" ? root.accessibleName : qsTr("value"))
            Ui.Icon {
                anchors.centerIn: parent
                name: "add"
                size: Metrics.iconXs
                tone: !root.canIncrement ? Ui.Text.Disabled : incArea.containsMouse ? Ui.Text.Primary : Ui.Text.Secondary
            }
            MouseArea {
                id: incArea
                anchors.fill: parent
                enabled: root.steppersAvailable && root.canIncrement
                hoverEnabled: true
                preventStealing: true
                cursorShape: Qt.PointingHandCursor
                onPressed: mouse => {
                    mouse.accepted = true
                    stepperState.active = true
                    stepperState.direction = 1
                    stepperState.modifiers = mouse.modifiers
                    root.applyStep(1, mouse.modifiers)
                    stepperDelayTimer.restart()
                }
                onReleased: {
                    if (!stepperState.active) return
                    root.stopStepperRepeat()
                    root.finishEdit()
                }
                onCanceled: {
                    if (!stepperState.active) return
                    root.stopStepperRepeat()
                    root.cancelEdit()
                }
            }
        }
    }

    MouseArea {
        id: dragArea
        objectName: "numberFieldDragArea"
        anchors.fill: parent
        z: 1
        enabled: root.scrubbable && root.enabled && !root.readOnly && (!root.activeFocus || dragExceeded) && root.variant !== Ui.NumberField.NodeEditing
        acceptedButtons: Qt.LeftButton
        hoverEnabled: true
        preventStealing: true
        cursorShape: enabled ? Qt.SizeHorCursor : Qt.IBeamCursor
        property real startX: 0
        property real lastX: 0
        property real currentDragValue: 0
        property real speedFactor: 1
        property bool dragExceeded: false
        property bool aborted: false

        onPressed: mouse => {
            startX = lastX = mouse.x
            currentDragValue = root.initialNumericValue()
            speedFactor = 1
            dragExceeded = false
            aborted = false
            mouse.accepted = true
        }

        onPositionChanged: mouse => {
            if (!pressed || aborted) return
            const threshold = NumberMath.DRAG_THRESHOLD * Theme.uiScale
            if (!dragExceeded) {
                if (Math.abs(mouse.x - startX) <= threshold) {
                    lastX = mouse.x
                    return
                }
                dragExceeded = true
                root.begin()
                root.forceActiveFocus(Qt.MouseFocusReason)
            }
            const step = NumberMath.computeDragStep(
                mouse.x - lastX,
                mouse.y,
                0,
                root.height,
                Math.max(1, root.width),
                currentDragValue,
                root.from,
                root.to,
                root.integer,
                Boolean(mouse.modifiers & Qt.ShiftModifier),
                root.stepSize
            )
            speedFactor = step.speedFactor
            if (step.changed) {
                currentDragValue = step.value
                lastX = mouse.x
                root.text = root.formatDragValue(step.value, step.decimalPlaces)
                root.valuePreviewed(step.value)
            }
        }

        onReleased: {
            if (aborted) {
                aborted = false
                return
            }
            if (dragExceeded) {
                const finalValue = currentDragValue
                dragExceeded = false
                speedFactor = 1
                root.commitValue(finalValue)
                root.focus = false
            } else {
                root.forceActiveFocus(Qt.MouseFocusReason)
                root.selectAll()
            }
        }

        onCanceled: {
            if (dragExceeded) {
                dragExceeded = false
                speedFactor = 1
                root.cancelEdit()
                root.focus = false
            }
            aborted = false
        }
    }

    WheelHandler {
        id: wheelHandler
        enabled: root.activeFocus && root.enabled && !root.readOnly && !root.dragging
        onWheel: event => {
            if (event.angleDelta.y === 0) {
                event.accepted = false
                return
            }
            const dir = event.angleDelta.y > 0 ? 1 : -1
            root.applyStep(dir, event.modifiers)
            root.finishEdit()
            event.accepted = true
        }
    }

    background: Rectangle {
        color: !root.boxed ? "transparent"
            : root.variant === Ui.NumberField.Node ? (!root.enabled ? Theme.fieldSurfaceDisabled : (root.activeFocus || root.dragging) ? Theme.fieldSurfaceFocus : Theme.fieldSurface)
            : root.variant === Ui.NumberField.NodeEditing ? Theme.surfaceInput
            : root.enabled ? Theme.surfaceInput : Theme.actionDisabled
        radius: Metrics.radiusControl
        readonly property color hoverBorder: Qt.tint(Theme.borderControl, Theme.actionPressed)
        border.width: !root.boxed ? 0 : (root.variant === Ui.NumberField.NodeEditing || root.activeFocus || root.dragging) ? Metrics.focus : Metrics.border
        border.color: !root.valid || (root.variant !== Ui.NumberField.Node && !root.draftValid) ? Theme.borderError
            : (root.variant === Ui.NumberField.NodeEditing || root.activeFocus || root.dragging) ? Theme.borderFocus
            : root.variant === Ui.NumberField.Field ? (root.pointerHovered && root.enabled && !root.readOnly ? hoverBorder : Theme.borderControl)
            : (root.pointerHovered && root.enabled) ? Theme.borderSubtle : "transparent"

        Rectangle {
            id: progressFill
            objectName: "numberFieldFill"
            visible: root.sliderVisible && (!root.activeFocus || root.dragging) && root.progressRatio > 0
            readonly property real innerWidth: Math.max(0, parent.width - parent.border.width * 2)
            x: root.LayoutMirroring.enabled ? parent.width - parent.border.width - width : parent.border.width
            y: parent.border.width
            width: innerWidth * root.progressRatio
            height: Math.max(0, parent.height - parent.border.width * 2)
            radius: Math.max(0, parent.radius - parent.border.width)
            color: Theme.accentPrimary
            opacity: root.dragging ? 0.24 : root.pointerHovered ? 0.16 : 0.10
        }

        Item {
            id: rangeTrack
            objectName: "numberFieldRangeTrack"
            visible: root.sliderVisible && (root.pointerHovered || root.dragging)
            x: parent.border.width + Metrics.micro
            width: Math.max(0, parent.width - parent.border.width * 2 - Metrics.micro * 2)
            height: Metrics.micro
            anchors.bottom: parent.bottom
            anchors.bottomMargin: parent.border.width
            Rectangle {
                anchors.fill: parent
                radius: height / 2
                color: Theme.borderControl
            }
            Rectangle {
                objectName: "numberFieldRangeIndicator"
                x: root.LayoutMirroring.enabled ? parent.width - width : 0
                width: parent.width * root.progressRatio
                height: parent.height
                radius: height / 2
                color: root.dragging ? Theme.accentPrimary : Theme.borderStrong
            }
        }
    }

    onTextEdited: {
        if (text.includes(",")) {
            const pos = cursorPosition
            text = text.replace(/,/g, ".")
            cursorPosition = Math.min(pos, text.length)
        }
        begin()
        if (previewWhileTyping && isValidDraft()) valuePreviewed(NumberMath.parseNumericText(text).value)
    }
    onDisplayValueChanged: if (!editing) text = displayValue
    onActiveFocusChanged: {
        if (activeFocus) {
            if (!dragging && (focusReason === Qt.TabFocusReason || focusReason === Qt.BacktabFocusReason)) {
                selectAll()
            }
            return
        }
        if (dragging) {
            cancelDrag(true)
            return
        }
        if (valid && isValidDraft()) finishEdit()
        else cancelEdit()
    }
    onEnabledChanged: if (!enabled) { cancelDrag(false); cancelEdit() }
    onReadOnlyChanged: if (readOnly) { cancelDrag(false); cancelEdit() }
    Keys.priority: Keys.BeforeItem
    Keys.onPressed: event => {
        if (inputMethodComposing) return
        if (event.key === Qt.Key_Escape && dragging) {
            cancelDrag(true)
            root.focus = false
            event.accepted = true
            return
        }
        if (event.key === Qt.Key_Escape && editing) { cancelEdit(); event.accepted = true; return }
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            if (valid && draftValid) { finishEdit(); accepted() }
            event.accepted = true
            return
        }
        if (!readOnly && enabled && (event.key === Qt.Key_Up || event.key === Qt.Key_Down)) {
            applyStep(event.key === Qt.Key_Up ? 1 : -1, event.modifiers)
            event.accepted = true
            return
        }
        if (!readOnly && enabled && (event.key === Qt.Key_PageUp || event.key === Qt.Key_PageDown)) {
            applyPageStep(event.key === Qt.Key_PageUp ? 1 : -1, event.modifiers)
            event.accepted = true
        }
    }
    Keys.onReleased: event => {
        if (editing && !event.isAutoRepeat && (event.key === Qt.Key_Up || event.key === Qt.Key_Down || event.key === Qt.Key_PageUp || event.key === Qt.Key_PageDown)) {
            finishEdit()
            event.accepted = true
        }
    }
}
