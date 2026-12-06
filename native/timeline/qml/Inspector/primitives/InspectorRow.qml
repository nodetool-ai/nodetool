import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
// A label column and a control column. Every row of a panel computes the same
// label width, so the controls of a section form one aligned column.
// A control with `grow: true` (the inspector fields and selects) fills the
// control column, up to rowControlMaxWidth. Other controls, such as a toggle
// or an icon button, keep their width. Without a growing control they align to the right edge.
Item {
    id: root
    property string label: ""
    default property alias content: controls.data
    // The room the controls ask for, even when a narrow panel cannot give it.
    property real controlMinWidth: InspectorTokens.rowControlMinWidth
    readonly property real controlsNeed: Math.max(controlMinWidth, controls.naturalWidth)
    // Controls that would leave the label no room move to a line of their own.
    readonly property bool stacked: width > 0 && width - InspectorTokens.rowGap - controlsNeed < InspectorTokens.rowLabelMinWidth
    // Rows with a growing control share the label column. A row of fixed controls,
    // such as a switch, gives its label all the room the controls leave.
    readonly property real labelWidth: stacked ? width : Math.max(0, Math.min(controls.growing ? InspectorTokens.labelWidth(width) : width, width - InspectorTokens.rowGap - controlsNeed))
    readonly property bool mirrored: LayoutMirroring.enabled
    implicitHeight: stacked ? Ui.Metrics.compact + controls.implicitHeight : Math.max(Ui.Metrics.compact, controls.implicitHeight)
    Ui.Text {
        id: labelText
        x: root.mirrored ? root.width - width : 0
        width: root.labelWidth
        height: root.stacked ? Ui.Metrics.compact : root.height
        verticalAlignment: Text.AlignVCenter
        text: root.label
        elide: Text.ElideRight
        role: Ui.Typography.SansLabel
        tone: Ui.Text.Secondary
    }
    Item {
        id: controls
        readonly property real spacing: Ui.Metrics.xs
        x: root.stacked || root.mirrored ? 0 : root.width - width
        y: root.stacked ? Ui.Metrics.compact : (root.height - height) / 2
        width: root.stacked ? root.width : Math.max(0, root.width - root.labelWidth - InspectorTokens.rowGap)
        height: implicitHeight
        // A growing control's width is an output of the plan, so it is never read here.
        function shown(child) {
            return child.visible && (child.grow === true || child.implicitWidth > 0 || child.width > 0)
        }
        // The width the controls need: a growing control its implicit width,
        // any other control the width it keeps.
        readonly property real naturalWidth: {
            let total = 0
            let count = 0
            for (let i = 0; i < children.length; ++i) {
                const child = children[i]
                if (!shown(child)) continue
                total += child.grow === true ? child.implicitWidth : child.width
                ++count
            }
            return total + Math.max(0, count - 1) * spacing
        }
        implicitWidth: naturalWidth
        readonly property bool growing: {
            for (let i = 0; i < children.length; ++i) {
                if (children[i].grow === true && children[i].visible) return true
            }
            return false
        }
        implicitHeight: {
            let tallest = 0
            for (let i = 0; i < children.length; ++i) {
                const child = children[i]
                if (shown(child)) tallest = Math.max(tallest, child.implicitHeight)
            }
            return tallest
        }
        // One slot for each child, in child order: the x and the width the row gives it.
        // A child that is not shown has a slot with a negative width.
        readonly property list<rect> plan: {
            const shownAt = []
            let fixed = 0
            let growing = 0
            let count = 0
            for (let i = 0; i < children.length; ++i) {
                const child = children[i]
                const isShown = shown(child)
                shownAt.push(isShown)
                if (!isShown) continue
                ++count
                if (child.grow === true) ++growing
                else fixed += child.width
            }
            const gaps = Math.max(0, count - 1) * spacing
            // A wide panel keeps the column at its maximum, against the right edge.
            const column = Math.min(width, Math.max(InspectorTokens.rowControlMaxWidth, fixed + gaps))
            const share = growing > 0 ? Math.max(0, (column - fixed - gaps) / growing) : 0
            let cursor = growing > 0 ? width - column : Math.max(0, width - fixed - gaps)
            const slots = []
            for (let i = 0; i < children.length; ++i) {
                if (!shownAt[i]) {
                    slots.push(Qt.rect(0, 0, -1, 0))
                    continue
                }
                const slotWidth = children[i].grow === true ? share : children[i].width
                slots.push(Qt.rect(root.mirrored ? width - cursor - slotWidth : cursor, 0, slotWidth, 0))
                cursor += slotWidth + spacing
            }
            return slots
        }
        function apply() {
            const slots = plan
            for (let i = 0; i < slots.length && i < children.length; ++i) {
                const slot = slots[i]
                if (slot.width < 0) continue
                const child = children[i]
                if (child.grow === true) child.width = slot.width
                child.x = slot.x
                child.y = Math.round((height - child.height) / 2)
            }
        }
        onPlanChanged: apply()
        onHeightChanged: apply()
        Component.onCompleted: apply()
    }
}
