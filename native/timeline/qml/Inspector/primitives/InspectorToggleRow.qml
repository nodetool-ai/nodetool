import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
InspectorRow {
    id: root
    property bool checked: false
    property bool disabled: false
    signal change(bool next)
    // A switch needs only its own width, so a narrow panel keeps it beside the label.
    controlMinWidth: control.implicitWidth
    Ui.Toggle {
        checked: root.checked
        enabled: !root.disabled
        id: control
        // The switch is shorter than a field. A compact row keeps the section's rhythm.
        implicitHeight: Ui.Metrics.compact
        accessibleName: root.label
        onCheckedChangedByUser: next => root.change(next)
    }
}
