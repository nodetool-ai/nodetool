pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Popover {
    id: root
    objectName: "documentSelectionAssistPopover"

    required property DocumentController controller

    signal askRequested(string instruction, string prompt)

    width: Ui.Metrics.dialogCompactWidth

    function openAtAnchor(anchorItem: Item): void {
        root.controller.openSelectionAssist()
        instructionField.value = ""
        instructionField.text = ""
        if (anchorItem) {
            root.openAt(anchorItem)
        } else {
            root.open()
        }
        instructionField.forceActiveFocus(Qt.PopupFocusReason)
    }

    onClosed: {
        if (root.controller.assistOpen) {
            root.controller.closeSelectionAssist()
        }
    }

    Connections {
        target: root.controller
        function onAssistChanged(): void {
            if (root.controller.assistMode === "replace") {
                replacementEditor.value = root.controller.assistProposedText
                replacementEditor.text = root.controller.assistProposedText
            }
            if (!root.controller.assistOpen && root.visible) {
                root.close()
            }
        }
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.sm

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Icon {
                name: "autoAwesome"
                size: Ui.Metrics.iconSm
                tone: Ui.Text.Info
            }

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Selection assist")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }

            Ui.BusyIndicator {
                objectName: "assistBusyIndicator"
                visible: root.controller.assistBusy
                running: root.controller.assistBusy
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.TextField {
                id: instructionField
                objectName: "assistInstructionField"
                Layout.fillWidth: true
                enabled: !root.controller.assistBusy
                placeholderText: qsTr("Ask to rewrite, tighten, or explain...")
                accessibleName: qsTr("Assist instruction")
                handleReturn: true
                onAccepted: askButton.click()
            }

            Ui.EditorButton {
                id: askButton
                objectName: "assistAskButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Primary
                text: qsTr("Ask")
                enabled: !root.controller.assistBusy && instructionField.text.trim() !== ""
                onClicked: {
                    const inst = instructionField.text.trim()
                    if (inst === "") {
                        return
                    }
                    const prompt = root.controller.buildAssistPromptForInstruction(inst)
                    root.controller.setAssistBusy(true)
                    root.askRequested(inst, prompt)
                }
            }
        }

        Ui.Banner {
            objectName: "assistErrorBanner"
            visible: root.controller.assistError !== ""
            Layout.fillWidth: true
            status: Ui.Status.Error
            message: root.controller.assistError
        }

        ColumnLayout {
            visible: root.controller.assistMode === "replace"
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs

            Ui.Text {
                visible: root.controller.assistExplanation !== ""
                Layout.fillWidth: true
                text: root.controller.assistExplanation
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.Wrap
            }

            Ui.TextArea {
                id: replacementEditor
                objectName: "assistReplacementEditor"
                Layout.fillWidth: true
                Layout.preferredHeight: Ui.Metrics.touch * 2 + Ui.Metrics.lg
                value: root.controller.assistProposedText
                accessibleName: qsTr("Proposed replacement text")
            }
        }

        Ui.Surface {
            objectName: "assistNoteCard"
            visible: root.controller.assistMode === "note"
            Layout.fillWidth: true
            variant: Ui.Surface.Input
            implicitHeight: noteText.implicitHeight + Ui.Metrics.md + Ui.Metrics.md

            Ui.Text {
                id: noteText
                anchors.fill: parent
                anchors.margins: Ui.Metrics.md
                text: root.controller.assistProposedText !== ""
                    ? root.controller.assistProposedText
                    : root.controller.assistExplanation
                role: Ui.Typography.SansBody
                wrapMode: Text.Wrap
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "assistDiscardButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                text: qsTr("Discard")
                onClicked: {
                    root.controller.closeSelectionAssist()
                    root.close()
                }
            }

            Ui.EditorButton {
                objectName: "assistReplaceButton"
                visible: root.controller.assistMode === "replace"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Primary
                text: qsTr("Replace")
                onClicked: {
                    if (root.controller.applyAssistReplacement(replacementEditor.text)) {
                        root.close()
                    }
                }
            }
        }
    }
}
