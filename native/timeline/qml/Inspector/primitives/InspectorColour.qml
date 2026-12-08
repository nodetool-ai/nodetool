import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
// One field: the swatch sits inside the hex input, so the row reads as a single control.
InspectorRow {
    id: root
    property string value: "#000000"
    property bool disabled: false
    signal commit(string value)
    InspectorPillInput {
        objectName: "inspectorColourInput"
        value: root.value
        disabled: root.disabled
        ariaLabel: root.label
        monospace: true
        swatch: true
        swatchColor: root.value
        onCommit: value => root.commit(value)
    }
}
