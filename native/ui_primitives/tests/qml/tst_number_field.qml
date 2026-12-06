import QtQuick
import QtTest
import QtQuick.Controls
import NodeTool.UiPrimitives as Ui
import "../../qml/NumberFieldMath.js" as NumberMath

TestCase {
    id: testCase
    name: "NumberField"
    visible: true
    when: windowShown
    width: 480
    height: 360

    Ui.EditorButton { id: focusSink; x: 10; y: 10; text: "Sink"; accessibleName: "Sink" }

    Ui.NumberField {
        id: boundedFloat
        x: 10; y: 60; width: 200
        variant: Ui.NumberField.Node
        value: 50
        from: 0; to: 100
        stepSize: 0.1
        minDecimals: 1
        accessibleName: "Opacity"
    }
    SignalSpy { id: floatStart; target: boundedFloat; signalName: "editStarted" }
    SignalSpy { id: floatPreview; target: boundedFloat; signalName: "valuePreviewed" }
    SignalSpy { id: floatCommit; target: boundedFloat; signalName: "valueCommitted" }
    SignalSpy { id: floatCancel; target: boundedFloat; signalName: "editCanceled" }

    Ui.NumberField {
        id: boundedInt
        x: 10; y: 110; width: 200
        variant: Ui.NumberField.Node
        integer: true
        value: 5
        from: 0; to: 10
        stepSize: 1
        accessibleName: "Count"
    }
    SignalSpy { id: intStart; target: boundedInt; signalName: "editStarted" }
    SignalSpy { id: intPreview; target: boundedInt; signalName: "valuePreviewed" }
    SignalSpy { id: intCommit; target: boundedInt; signalName: "valueCommitted" }
    SignalSpy { id: intCancel; target: boundedInt; signalName: "editCanceled" }

    Ui.NumberField {
        id: unboundedFloat
        x: 10; y: 160; width: 200
        variant: Ui.NumberField.Field
        value: 0.2
        stepSize: 0.1
        accessibleName: "Offset"
    }
    SignalSpy { id: unboundedStart; target: unboundedFloat; signalName: "editStarted" }
    SignalSpy { id: unboundedPreview; target: unboundedFloat; signalName: "valuePreviewed" }
    SignalSpy { id: unboundedCommit; target: unboundedFloat; signalName: "valueCommitted" }
    SignalSpy { id: unboundedCancel; target: unboundedFloat; signalName: "editCanceled" }

    Ui.NumberField {
        id: unsetField
        x: 10; y: 210; width: 200
        variant: Ui.NumberField.Node
        value: 0
        displayValue: ""
        placeholderText: "Not set"
        from: 0; to: 100
        accessibleName: "Optional Limit"
    }
    SignalSpy { id: unsetCommit; target: unsetField; signalName: "valueCommitted" }
    SignalSpy { id: unsetCancel; target: unsetField; signalName: "editCanceled" }

    Flickable {
        id: scrollHost
        x: 240; y: 60; width: 220; height: 140
        clip: true
        contentWidth: width
        contentHeight: 400
        Ui.NumberField {
            id: scrolledField
            x: 10; y: 20; width: 180
            value: 10
            from: 0; to: 100
            stepSize: 1
            accessibleName: "Scrolled"
        }
    }
    SignalSpy { id: scrolledCommit; target: scrolledField; signalName: "valueCommitted" }

    function resetAll() {
        focusSink.forceActiveFocus()
        mouseMove(focusSink, 2, 2)

        boundedFloat.enabled = true
        boundedFloat.readOnly = false
        boundedFloat.showSlider = true
        boundedFloat.scrubbable = true
        boundedFloat.quiet = false
        boundedFloat.LayoutMirroring.enabled = false
        boundedFloat.unit = ""
        boundedFloat.from = 0
        boundedFloat.to = 100
        boundedFloat.stepSize = 0.1
        boundedFloat.minDecimals = 1
        boundedFloat.value = 50
        boundedFloat.cancelEdit()
        boundedFloat.text = boundedFloat.displayValue

        boundedInt.enabled = true
        boundedInt.readOnly = false
        boundedInt.integer = true
        boundedInt.showSlider = true
        boundedInt.showSteppers = Qt.binding(() => boundedInt.integer)
        boundedInt.from = 0
        boundedInt.to = 10
        boundedInt.stepSize = 1
        boundedInt.value = 5
        boundedInt.cancelEdit()
        boundedInt.text = boundedInt.displayValue

        unboundedFloat.enabled = true
        unboundedFloat.readOnly = false
        unboundedFloat.from = -Infinity
        unboundedFloat.to = Infinity
        unboundedFloat.stepSize = 0.1
        unboundedFloat.value = 0.2
        unboundedFloat.cancelEdit()
        unboundedFloat.text = unboundedFloat.displayValue

        unsetField.value = 0
        unsetField.displayValue = ""
        unsetField.cancelEdit()
        unsetField.text = ""

        scrolledField.value = 10
        scrolledField.cancelEdit()
        scrolledField.text = scrolledField.displayValue
        scrollHost.contentY = 0

        floatStart.clear(); floatPreview.clear(); floatCommit.clear(); floatCancel.clear()
        intStart.clear(); intPreview.clear(); intCommit.clear(); intCancel.clear()
        unboundedStart.clear(); unboundedPreview.clear(); unboundedCommit.clear(); unboundedCancel.clear()
        unsetCommit.clear(); unsetCancel.clear()
        scrolledCommit.clear()
    }

    function init() {
        Ui.Theme.uiScale = 1
        Ui.Theme.textScale = 1
        Ui.Theme.reducedMotion = true
        resetAll()
    }

    function test_math_utilities() {
        // Floating-point drift elimination
        compare(NumberMath.stepValue(0.2, 1, 0.1, 1, -Infinity, Infinity, false), 0.3)
        compare(NumberMath.stepValue(0.3, -1, 0.1, 1, -Infinity, Infinity, false), 0.2)
        compare(NumberMath.formatFloat(0.1 + 0.2, 1), "0.3")
        compare(NumberMath.formatFloat(5, 1), "5.0")
        compare(NumberMath.formatFloat(5, 2), "5.00")
        compare(NumberMath.formatFloat(3.14159, 1), "3.14159")
        compare(NumberMath.formatFloat(0, 1), "0.0")
        compare(NumberMath.formatFloat(-0, 1), "0.0")
        compare(NumberMath.cleanFloat(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER)

        // Dynamic range-aware step calculation matching web NumberInput.utils.ts
        compare(NumberMath.calculateStep(0, 1, false), 0.01)
        compare(NumberMath.calculateStep(0, 50, false), 0.1)
        compare(NumberMath.calculateStep(0, 100, false), 0.5)
        compare(NumberMath.calculateStep(0, 1000, false), 10)
        compare(NumberMath.calculateStep(0, 10000, false), 100)
        compare(NumberMath.calculateStep(0, 20, true), 0.1)
        compare(NumberMath.calculateStep(0, 1000, true), 1)
        compare(NumberMath.calculateStep(0, 5000, true), 16)
        compare(NumberMath.calculateStep(0, 10000, true), 32)
        compare(NumberMath.calculateStep(0, 20000, true), 64)
        compare(NumberMath.calculateStep(-Infinity, Infinity, false), 0.1)
        compare(NumberMath.calculateStep(-Infinity, Infinity, true), 1)

        // Speed factor ramp and Shift precision divider
        fuzzyCompare(NumberMath.calculateSpeedFactor(0, false), 1.0, 1e-6)
        fuzzyCompare(NumberMath.calculateSpeedFactor(NumberMath.DRAG_SLOWDOWN_RAMP_PX, false), NumberMath.MIN_SPEED_FACTOR, 1e-6)
        fuzzyCompare(NumberMath.calculateSpeedFactor(NumberMath.DRAG_SLOWDOWN_RAMP_PX, true), NumberMath.SHIFT_MIN_SPEED_FACTOR, 1e-6)
        verify(NumberMath.calculateSpeedFactor(150, true) < NumberMath.calculateSpeedFactor(150, false))

        // Constraints and inverted bounds
        compare(NumberMath.applyValueConstraints(-5, 0, 100, false, 2), 0)
        compare(NumberMath.applyValueConstraints(150, 0, 100, false, 2), 100)
        compare(NumberMath.applyValueConstraints(5.7, 0, 100, true, 0), 6)
        compare(NumberMath.applyValueConstraints(50, 100, 0, false, 2), 50)
        compare(NumberMath.applyValueConstraints(7, 2, 100, true, 0, 5), 7)
        compare(NumberMath.applyValueConstraints(9, 2, 100, true, 0, 5), 7)
    }

    function test_bounded_progress_fill_and_visibility() {
        const fill = findChild(boundedFloat, "numberFieldFill")
        const track = findChild(boundedFloat, "numberFieldRangeTrack")
        verify(fill !== null)
        verify(track !== null)

        // Visible at 50% fill when bounded and idle
        verify(boundedFloat.hasRange)
        verify(boundedFloat.sliderVisible)
        fuzzyCompare(boundedFloat.progressRatio, 0.5, 1e-6)
        verify(fill.visible)
        fuzzyCompare(fill.width, fill.innerWidth * 0.5, 1.0)
        verify(!track.visible)

        // Hover reveals bottom range track
        mouseMove(boundedFloat, 40, boundedFloat.height / 2)
        verify(track.visible)
        mouseMove(focusSink, 2, 2)

        // Typing hides progress fill so text selection stays crisp
        boundedFloat.forceActiveFocus()
        verify(!fill.visible)
        focusSink.forceActiveFocus()
        verify(fill.visible)

        // showSlider: false hides progress fill
        boundedFloat.showSlider = false
        verify(!fill.visible)
        boundedFloat.showSlider = true

        // Unbounded field never shows fill
        const unboundedFill = findChild(unboundedFloat, "numberFieldFill")
        verify(!unboundedFloat.hasRange)
        verify(!unboundedFill.visible)

        // Unset / Not set field never shows fill
        const unsetFill = findChild(unsetField, "numberFieldFill")
        verify(!unsetField.sliderVisible)
        verify(!unsetFill.visible)
    }

    function test_click_focuses_and_selects_without_scrubbing() {
        verify(!boundedFloat.activeFocus)
        mouseClick(boundedFloat, 40, boundedFloat.height / 2)
        verify(boundedFloat.activeFocus)
        compare(boundedFloat.selectedText, "50.0")
        compare(floatStart.count, 0)
        compare(floatPreview.count, 0)
        compare(floatCommit.count, 0)
    }

    function test_horizontal_drag_scrubs_and_commits_once() {
        const y = boundedFloat.height / 2
        mousePress(boundedFloat, 40, y)
        // Small movement below DRAG_THRESHOLD (10px) does not start drag
        mouseMove(boundedFloat, 46, y)
        verify(!boundedFloat.dragging)
        compare(floatStart.count, 0)

        // Moving past threshold starts drag and previews live
        mouseMove(boundedFloat, 80, y)
        verify(boundedFloat.dragging)
        compare(floatStart.count, 1)
        verify(floatPreview.count >= 1)
        const midValue = floatPreview.signalArguments[floatPreview.count - 1][0]
        verify(midValue > 50)

        mouseMove(boundedFloat, 120, y)
        const finalPreview = floatPreview.signalArguments[floatPreview.count - 1][0]
        verify(finalPreview > midValue)

        // Release commits once and exits focus
        mouseRelease(boundedFloat, 120, y)
        verify(!boundedFloat.dragging)
        verify(!boundedFloat.activeFocus)
        compare(floatStart.count, 1)
        compare(floatCommit.count, 1)
        compare(floatCommit.signalArguments[0][0], finalPreview)
        compare(floatCancel.count, 0)
    }

    function test_drag_escape_cancels_and_restores_baseline() {
        const y = boundedFloat.height / 2
        mousePress(boundedFloat, 40, y)
        mouseMove(boundedFloat, 90, y)
        verify(boundedFloat.dragging)
        compare(floatStart.count, 1)

        keyClick(Qt.Key_Escape)
        verify(!boundedFloat.dragging)
        verify(!boundedFloat.editing)
        compare(boundedFloat.text, "50.0")
        compare(floatCancel.count, 1)
        compare(floatCommit.count, 0)

        // Releasing after Escape does not commit
        mouseRelease(boundedFloat, 90, y)
        compare(floatCommit.count, 0)
    }

    function test_drag_vertical_slowdown_shows_speed_badge() {
        const badge = findChild(boundedFloat, "numberFieldSpeedBadge")
        verify(badge !== null)
        verify(!badge.visible)

        const y = boundedFloat.height / 2
        mousePress(boundedFloat, 40, y)
        // Drag right and far below the field (outside dead zone)
        mouseMove(boundedFloat, 70, y + 150)
        verify(boundedFloat.dragging)
        verify(boundedFloat.speedFactor < 0.5)
        verify(badge.visible)

        mouseRelease(boundedFloat, 70, y + 150)
        verify(!badge.visible)
        fuzzyCompare(boundedFloat.speedFactor, 1.0, 1e-6)
    }

    function typeText(str) {
        const keyMap = {
            "0": Qt.Key_0, "1": Qt.Key_1, "2": Qt.Key_2, "3": Qt.Key_3, "4": Qt.Key_4,
            "5": Qt.Key_5, "6": Qt.Key_6, "7": Qt.Key_7, "8": Qt.Key_8, "9": Qt.Key_9,
            "-": Qt.Key_Minus, ".": Qt.Key_Period, ",": Qt.Key_Comma, "e": Qt.Key_E
        }
        for (let i = 0; i < str.length; ++i) {
            keyClick(keyMap[str[i]])
        }
    }

    function test_drag_shift_precision_slows_scrub() {
        // Normal drag of +80px on [0, 100] width 200
        mouseDrag(boundedFloat, 40, boundedFloat.height / 2, 80, 0, Qt.LeftButton, Qt.NoModifier)
        compare(floatCommit.count, 1)
        const normalDelta = floatCommit.signalArguments[0][0] - 50
        verify(normalDelta > 15)

        resetAll()

        // Shifted drag of +80px should move roughly 10x less
        mouseDrag(boundedFloat, 40, boundedFloat.height / 2, 80, 0, Qt.LeftButton, Qt.ShiftModifier)
        compare(floatCommit.count, 1)
        const shiftDelta = floatCommit.signalArguments[0][0] - 50
        verify(shiftDelta > 0)
        verify(shiftDelta < normalDelta / 4)
    }

    function test_drag_disable_mid_scrub_cancels() {
        const y = boundedFloat.height / 2
        mousePress(boundedFloat, 40, y)
        mouseMove(boundedFloat, 90, y)
        verify(boundedFloat.dragging)
        boundedFloat.enabled = false
        verify(!boundedFloat.dragging)
        compare(floatCancel.count, 1)
        compare(floatCommit.count, 0)
        mouseRelease(boundedFloat, 90, y)
        boundedFloat.enabled = true
    }

    function test_right_click_idle_does_not_commit() {
        // Keep the default context menu in this window. After a separate popup
        // window closes, the offscreen platform gives no item focus again, and
        // the later tests cannot focus a field.
        const menu = boundedFloat.ContextMenu.menu
        menu.popupType = Popup.Item
        mouseClick(boundedFloat, 40, boundedFloat.height / 2, Qt.RightButton)
        tryVerify(() => menu.opened)
        verify(!boundedFloat.activeFocus)
        compare(floatStart.count, 0)
        compare(floatCommit.count, 0)
        compare(floatCancel.count, 0)
        keyClick(Qt.Key_Escape)
        tryVerify(() => !menu.visible)
        compare(floatCancel.count, 0)
    }

    function test_stepper_controls_visibility_and_stepping() {
        const intSteppers = findChild(boundedInt, "numberFieldSteppers")
        const floatSteppers = findChild(boundedFloat, "numberFieldSteppers")
        verify(intSteppers !== null)
        verify(floatSteppers !== null)
        verify(intSteppers.visible)
        verify(!floatSteppers.visible)

        const inc = findChild(boundedInt, "numberFieldIncrement")
        const dec = findChild(boundedInt, "numberFieldDecrement")
        verify(inc !== null && dec !== null)

        mouseClick(inc)
        compare(intStart.count, 1)
        compare(intCommit.count, 1)
        compare(intCommit.signalArguments[0][0], 6)

        boundedInt.value = 6
        intStart.clear(); intCommit.clear()
        mouseClick(dec)
        compare(intStart.count, 1)
        compare(intCommit.count, 1)
        compare(intCommit.signalArguments[0][0], 5)

        // At max bound, increment is disabled
        boundedInt.value = 10
        intCommit.clear()
        verify(!boundedInt.canIncrement)
        mouseClick(inc)
        compare(intCommit.count, 0)

        // At min bound, decrement is disabled
        boundedInt.value = 0
        intCommit.clear()
        verify(!boundedInt.canDecrement)
        mouseClick(dec)
        compare(intCommit.count, 0)
    }

    function test_stepper_press_and_hold_repeats_in_single_transaction() {
        const inc = findChild(boundedInt, "numberFieldIncrement")
        mousePress(inc)
        tryVerify(() => intPreview.count >= 3, 1500)
        compare(intStart.count, 1)
        compare(intCommit.count, 0)
        mouseRelease(inc)
        compare(intCommit.count, 1)
        verify(intCommit.signalArguments[0][0] >= 8)
    }

    function test_keyboard_stepping_modifiers_and_drift_free() {
        // Drift-free float stepping: 0.2 + 0.1 === 0.3
        unboundedFloat.forceActiveFocus()
        keyClick(Qt.Key_Up)
        compare(unboundedCommit.count, 1)
        compare(unboundedCommit.signalArguments[0][0], 0.3)
        compare(unboundedFloat.text, "0.3")

        // Shift = x10, Alt = x0.1, PageUp = x10
        unboundedFloat.value = 1
        unboundedFloat.text = "1"
        unboundedCommit.clear()
        keyClick(Qt.Key_Up, Qt.ShiftModifier)
        compare(unboundedCommit.signalArguments[0][0], 2)

        unboundedFloat.value = 1
        unboundedFloat.text = "1"
        unboundedCommit.clear()
        keyClick(Qt.Key_Up, Qt.AltModifier)
        compare(unboundedCommit.signalArguments[0][0], 1.01)

        unboundedFloat.value = 1
        unboundedFloat.text = "1"
        unboundedCommit.clear()
        keyClick(Qt.Key_PageUp)
        compare(unboundedCommit.signalArguments[0][0], 2)

        // Integer field with Alt+Up still steps by at least 1
        boundedInt.forceActiveFocus()
        keyClick(Qt.Key_Up, Qt.AltModifier)
        compare(intCommit.count, 1)
        compare(intCommit.signalArguments[0][0], 6)
    }

    function test_wheel_steps_only_when_focused() {
        // Unfocused wheel must not step the field
        verify(!scrolledField.activeFocus)
        mouseWheel(scrolledField, scrolledField.width / 2, scrolledField.height / 2, 0, 120)
        compare(scrolledCommit.count, 0)
        compare(scrolledField.text, "10")

        // Focused wheel steps and commits cleanly
        scrolledField.forceActiveFocus()
        mouseWheel(scrolledField, scrolledField.width / 2, scrolledField.height / 2, 0, 120)
        compare(scrolledCommit.count, 1)
        compare(scrolledCommit.signalArguments[0][0], 11)
    }

    function test_parsing_edge_cases_and_unset_zero_commit() {
        // Exponent notation
        unboundedFloat.forceActiveFocus()
        unboundedFloat.selectAll()
        typeText("1e-5")
        verify(unboundedFloat.draftValid)
        keyClick(Qt.Key_Return)
        compare(unboundedCommit.count, 1)
        fuzzyCompare(unboundedCommit.signalArguments[0][0], 0.00001, 1e-9)

        // Comma decimal normalization
        unboundedFloat.value = 0
        unboundedFloat.text = "0"
        unboundedCommit.clear()
        unboundedFloat.selectAll()
        typeText("1,5")
        compare(unboundedFloat.text, "1.5")
        keyClick(Qt.Key_Return)
        compare(unboundedCommit.count, 1)
        compare(unboundedCommit.signalArguments[0][0], 1.5)

        // Integer mode rejects fractional draft
        boundedInt.forceActiveFocus()
        boundedInt.selectAll()
        typeText("2.5")
        verify(!boundedInt.draftValid)
        keyClick(Qt.Key_Return)
        compare(intCommit.count, 0)
        keyClick(Qt.Key_Escape)
        compare(boundedInt.text, "5")

        // Intermediate typing ".", "-." stays invalid without crash
        unboundedFloat.forceActiveFocus()
        unboundedFloat.selectAll()
        typeText("-.")
        verify(!unboundedFloat.draftValid)
        keyClick(Qt.Key_Escape)

        // Null / "Not set" field committing 0 must emit valueCommitted(0), not cancel
        unsetField.forceActiveFocus()
        keyClick(Qt.Key_0)
        verify(unsetField.draftValid)
        keyClick(Qt.Key_Return)
        compare(unsetCommit.count, 1)
        compare(unsetCommit.signalArguments[0][0], 0)
        compare(unsetCancel.count, 0)
    }

    function test_rtl_fill_anchors_right() {
        boundedFloat.LayoutMirroring.enabled = true
        const fill = findChild(boundedFloat, "numberFieldFill")
        verify(fill.visible)
        verify(fill.x > boundedFloat.width * 0.4)
        boundedFloat.LayoutMirroring.enabled = false
    }
}
