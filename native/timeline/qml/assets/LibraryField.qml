import QtQuick
import NodeTool.UiPrimitives as Ui

// The Library's text field. It is compact, so it lines up with the toolbar
// buttons beside it. A dialog sets the standard density.
Ui.TextField {
    accessibleName: placeholderText
    selectByMouse: true
    density: Ui.EditorButton.Compact
}
