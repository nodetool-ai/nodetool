import QtQuick
import QtTest
import NodeTool.UiPrimitives as Ui

TestCase {
    id: test
    name: "ColorField"
    visible: true
    when: windowShown
    width: 360
    height: 360

    Ui.ColorField {
        id: field
        x: 16
        y: 16
        width: 180
        value: "#336699"
        accessibleName: "Tint"
    }

    SignalSpy { id: started; target: field; signalName: "editStarted" }
    SignalSpy { id: previewed; target: field; signalName: "valuePreviewed" }
    SignalSpy { id: committed; target: field; signalName: "valueCommitted" }
    SignalSpy { id: canceled; target: field; signalName: "editCanceled" }

    function init() {
        field.cancelEdit()
        field.enabled = true
        field.readOnly = false
        field.allowAlpha = false
        field.density = Ui.EditorButton.Standard
        field.value = "#336699"
        started.clear()
        previewed.clear()
        committed.clear()
        canceled.clear()
    }

    function hexInput() {
        const input = findChild(field, "colorHexField")
        verify(input !== null)
        return input
    }

    function swatchTrigger() {
        const trigger = findChild(field, "colorSwatchTrigger")
        verify(trigger !== null)
        return trigger
    }

    function colorPopover() {
        const popup = findChild(field, "colorPopover")
        verify(popup !== null)
        return popup
    }

    function typeText(text) {
        for (let i = 0; i < text.length; ++i) {
            keyClick(text.charAt(i))
        }
    }

    function test_hexNormalizationShorthandAndUppercase() {
        const input = hexInput()
        input.forceActiveFocus()
        input.selectAll()
        typeText("#f0a")
        verify(input.valid)
        verify(field.editing)
        compare(started.count, 1)
        verify(previewed.count > 0)
        compare(previewed.signalArguments[previewed.count - 1][0], "#ff00aa")
        keyClick(Qt.Key_Return)
        compare(committed.count, 1)
        compare(committed.signalArguments[0][0], "#ff00aa")
        compare(input.text, "#ff00aa")
        verify(!field.editing)

        committed.clear()
        started.clear()
        field.value = "#112233"
        input.forceActiveFocus()
        input.selectAll()
        typeText("#AABBCC")
        keyClick(Qt.Key_Return)
        compare(committed.count, 1)
        compare(committed.signalArguments[0][0], "#aabbcc")
        compare(input.text, "#aabbcc")
    }

    function test_invalidHexRejectedAndRestoredOnEscape() {
        const input = hexInput()
        input.forceActiveFocus()
        input.selectAll()
        typeText("not-hex")
        verify(field.editing)
        verify(!input.valid)
        compare(previewed.count, 0)
        keyClick(Qt.Key_Return)
        compare(committed.count, 0)
        verify(field.editing)
        keyClick(Qt.Key_Escape)
        compare(canceled.count, 1)
        compare(committed.count, 0)
        verify(!field.editing)
        verify(input.valid)
        compare(input.text, "#336699")
    }

    function test_alphaHexRequiresAllowAlpha() {
        const input = hexInput()
        input.forceActiveFocus()
        input.selectAll()
        typeText("#11223380")
        verify(!input.valid)
        keyClick(Qt.Key_Escape)
        compare(canceled.count, 1)

        canceled.clear()
        committed.clear()
        field.allowAlpha = true
        input.forceActiveFocus()
        input.selectAll()
        typeText("#11223380")
        verify(input.valid)
        keyClick(Qt.Key_Return)
        compare(committed.count, 1)
        compare(committed.signalArguments[0][0], "#11223380")
        field.value = "#11223380"
        verify(field.previewColor.a < 0.6)
    }

    function test_popoverSwatchPreviewAndCommit() {
        const popup = colorPopover()
        mouseClick(swatchTrigger())
        tryVerify(() => popup.opened)
        verify(waitForRendering(popup.contentItem))

        const swatch = findChild(popup.contentItem, "colorSwatch-4")
        verify(swatch !== null)
        mouseClick(swatch)
        verify(field.editing)
        compare(started.count, 1)
        compare(previewed.count, 1)
        compare(previewed.signalArguments[0][0], "#ef4444")
        compare(committed.count, 0)

        const applyButton = findChild(popup.contentItem, "colorApplyButton")
        verify(applyButton !== null)
        mouseClick(applyButton)
        tryVerify(() => !popup.visible)
        compare(committed.count, 1)
        compare(committed.signalArguments[0][0], "#ef4444")
        compare(canceled.count, 0)
        verify(!field.editing)
    }

    function test_popoverCommitsOnPressOutside() {
        const popup = colorPopover()
        mouseClick(swatchTrigger())
        tryVerify(() => popup.opened)
        verify(waitForRendering(popup.contentItem))

        const swatch = findChild(popup.contentItem, "colorSwatch-7")
        verify(swatch !== null)
        mouseClick(swatch)
        compare(previewed.count, 1)
        compare(previewed.signalArguments[0][0], "#22c55e")

        mouseClick(test, test.width - 10, test.height - 10)
        tryVerify(() => !popup.visible)
        compare(committed.count, 1)
        compare(committed.signalArguments[0][0], "#22c55e")
        compare(canceled.count, 0)
        verify(!field.editing)
    }

    function test_popoverSliderDragPreviewAndCommit() {
        field.allowAlpha = true
        field.value = "#000000"
        started.clear()
        previewed.clear()
        committed.clear()

        const popup = colorPopover()
        mouseClick(swatchTrigger())
        tryVerify(() => popup.opened)
        verify(waitForRendering(popup.contentItem))

        const sliderR = findChild(popup.contentItem, "colorSliderR")
        const sliderA = findChild(popup.contentItem, "colorSliderA")
        verify(sliderR !== null)
        verify(sliderA !== null && sliderA.visible)

        mousePress(sliderR, 2, sliderR.height / 2)
        mouseMove(sliderR, sliderR.width - 2, sliderR.height / 2)
        mouseRelease(sliderR, sliderR.width - 2, sliderR.height / 2)
        verify(started.count === 1)
        verify(previewed.count > 0)
        const latestAfterR = previewed.signalArguments[previewed.count - 1][0]
        verify(latestAfterR.startsWith("#ff"))

        mousePress(sliderA, sliderA.width - 2, sliderA.height / 2)
        mouseMove(sliderA, sliderA.width / 2, sliderA.height / 2)
        mouseRelease(sliderA, sliderA.width / 2, sliderA.height / 2)
        const latestAfterA = previewed.signalArguments[previewed.count - 1][0]
        compare(latestAfterA.length, 9)

        const applyButton = findChild(popup.contentItem, "colorApplyButton")
        mouseClick(applyButton)
        tryVerify(() => !popup.visible)
        compare(committed.count, 1)
        compare(committed.signalArguments[0][0], latestAfterA)
    }

    function test_popoverEscapeCancelsAndRestoresBaseline() {
        const popup = colorPopover()
        const input = hexInput()
        mouseClick(swatchTrigger())
        tryVerify(() => popup.opened)
        verify(waitForRendering(popup.contentItem))

        const swatch = findChild(popup.contentItem, "colorSwatch-4")
        verify(swatch !== null)
        mouseClick(swatch)
        compare(previewed.count, 1)
        compare(input.text, "#ef4444")

        keyClick(Qt.Key_Escape)
        tryVerify(() => !popup.visible)
        compare(canceled.count, 1)
        compare(committed.count, 0)
        verify(!field.editing)
        compare(input.text, "#336699")
        verify(Qt.colorEqual(field.previewColor, Qt.rgba(0x33 / 255, 0x66 / 255, 0x99 / 255, 1)))
    }

    function test_externalValueChangeResetsActiveEdit() {
        const popup = colorPopover()
        const input = hexInput()
        mouseClick(swatchTrigger())
        tryVerify(() => popup.opened)
        verify(waitForRendering(popup.contentItem))

        const swatch = findChild(popup.contentItem, "colorSwatch-4")
        mouseClick(swatch)
        verify(field.editing)

        field.value = "#123456"
        tryVerify(() => !popup.visible)
        verify(!field.editing)
        compare(canceled.count, 1)
        compare(committed.count, 0)
        compare(input.text, "#123456")

        canceled.clear()
        input.forceActiveFocus()
        input.selectAll()
        typeText("#abcdef")
        verify(field.editing)
        field.value = "#654321"
        verify(!field.editing)
        compare(canceled.count, 1)
        compare(input.text, "#654321")
    }

    function test_readOnlyPreventsEdits() {
        const popup = colorPopover()
        const input = hexInput()
        field.readOnly = true

        mouseClick(swatchTrigger())
        verify(!popup.visible)
        compare(started.count, 0)

        input.forceActiveFocus()
        input.selectAll()
        typeText("#ff0000")
        keyClick(Qt.Key_Return)
        compare(started.count, 0)
        compare(previewed.count, 0)
        compare(committed.count, 0)
        compare(input.text, "#336699")
    }
}
