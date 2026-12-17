import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: dialog
    property string explanation: ""
    property string fieldLabel: "Name"
    property string initialValue: ""
    property string actionLabel: "Save"
    property bool needsValue: true
    // The field shows but may stay empty (clearing all tags).
    property bool allowEmpty: false
    property bool destructive: false
    readonly property bool valueMissing: needsValue && !allowEmpty && input.text.trim() === ""
    signal confirmed(string value)
    width: Math.min(384 * Ui.Theme.uiScale, parent ? parent.width - Ui.Metrics.xl * 2 : 0)
    height: Math.min(implicitHeight, parent ? parent.height - Ui.Metrics.xl * 2 : implicitHeight)
    onOpened: { input.value = initialValue; if (needsValue) input.forceActiveFocus() }
    function submit() {
        if (valueMissing) return
        confirmed(input.text.trim())
        close()
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: Ui.Metrics.lg
        ScrollView {
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: body.implicitHeight
            clip: true
            contentWidth: availableWidth
            ScrollBar.vertical: Ui.ScrollBar {}
            ColumnLayout {
                id: body
                width: parent.width
                spacing: Ui.Metrics.lg
                LibraryLabel {
                    Layout.fillWidth: true
                    visible: text !== ""
                    text: dialog.explanation
                    role: Ui.Typography.SansBody
                    tone: Ui.Text.Primary
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    visible: dialog.needsValue
                    spacing: Ui.Metrics.xs
                    LibraryLabel {
                        Layout.fillWidth: true
                        text: dialog.allowEmpty ? dialog.fieldLabel : dialog.fieldLabel + " (required)"
                        tone: Ui.Text.Primary
                    }
                    LibraryField {
                        id: input
                        objectName: "libraryActionInput"
                        Layout.fillWidth: true
                        density: Ui.EditorButton.Standard
                        accessibleName: dialog.fieldLabel
                        onAccepted: dialog.submit()
                    }
                    LibraryLabel {
                        Layout.fillWidth: true
                        visible: dialog.valueMissing
                        text: "Enter " + dialog.fieldLabel.toLowerCase() + " to continue."
                        role: Ui.Typography.SansCaption
                    }
                }
            }
        }
        RowLayout {
            Layout.alignment: Qt.AlignRight
            spacing: Ui.Metrics.sm
            LibraryButton { text: "Cancel"; density: Ui.EditorButton.Standard; onClicked: dialog.close() }
            LibraryButton {
                text: dialog.actionLabel
                density: Ui.EditorButton.Standard
                destructive: dialog.destructive
                variant: dialog.destructive ? Ui.EditorButton.Destructive : Ui.EditorButton.Primary
                enabled: !dialog.valueMissing
                onClicked: dialog.submit()
            }
        }
    }
}
