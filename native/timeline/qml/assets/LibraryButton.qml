import QtQuick
import QtQuick.Controls.Basic as Basic
import NodeTool.UiPrimitives as Ui

// The Library's compact button. An icon-only button is a flat toolbar icon
// that names itself in a tooltip. Its idle icon is quiet and lifts on hover,
// focus, check, and active state.
Ui.EditorButton {
    property bool destructive: false
    readonly property bool iconOnly: text === "" && iconName !== ""
    density: Ui.EditorButton.Compact
    variant: destructive ? Ui.EditorButton.Destructive : iconOnly ? Ui.EditorButton.Flat : Ui.EditorButton.Default
    display: iconOnly ? Basic.AbstractButton.IconOnly : Basic.AbstractButton.TextBesideIcon
    iconTone: !enabled ? Ui.Text.Disabled : filled ? Ui.Text.OnAccent
        : iconOnly && !checked && !active && !hovered && !visualFocus ? Ui.Text.Secondary : Ui.Text.Primary
    accessibleName: text
}
