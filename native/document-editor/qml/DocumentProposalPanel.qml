pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: root
    objectName: "documentProposalPanel"

    required property DocumentController controller
    property string mode: "diff"

    visible: root.controller.hasProposal || root.controller.hasQueuedProposal
    variant: Ui.Surface.Panel
    implicitHeight: panelColumn.implicitHeight + Ui.Metrics.md + Ui.Metrics.md

    ColumnLayout {
        id: panelColumn
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm

        RowLayout {
            visible: root.controller.hasProposal
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.Text {
                text: qsTr("Proposed edit")
                role: Ui.Typography.SansLabel
                weight: Font.DemiBold
                tight: true
            }

            Ui.Chip {
                objectName: "proposalStatusChip"
                variant: Ui.Chip.Tone
                tone: root.controller.proposalReconcileStatus === "conflict"
                    ? Ui.Text.Warning
                    : (root.controller.proposalReconcileStatus === "merged" ? Ui.Text.Info : Ui.Text.Success)
                text: root.controller.proposalReconcileStatus !== ""
                    ? root.controller.proposalReconcileStatus
                    : qsTr("clean")
            }

            Ui.Text {
                text: qsTr("+%1 / -%2")
                    .arg(root.controller.proposalDiff.addedCount)
                    .arg(root.controller.proposalDiff.removedCount)
                role: Ui.Typography.MonoCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Item { Layout.fillWidth: true }

            Ui.SegmentedControl {
                objectName: "proposalModeSwitch"
                variant: Ui.SegmentedControl.Tray
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Proposal view mode")
                value: root.mode
                options: [
                    { label: qsTr("Diff"), value: "diff", objectName: "proposalModeDiff" },
                    { label: qsTr("Edit"), value: "edit", objectName: "proposalModeEdit" }
                ]
                onValueCommitted: v => { root.mode = String(v) }
            }

            Ui.EditorButton {
                objectName: "proposalRejectButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Default
                enabled: !root.controller.restoring
                text: qsTr("Reject")
                accessibleName: qsTr("Reject proposed edit")
                onClicked: root.controller.rejectProposal()
            }

            Ui.EditorButton {
                objectName: "proposalAcceptButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Primary
                enabled: !root.controller.restoring
                text: qsTr("Accept")
                accessibleName: qsTr("Accept proposed edit")
                onClicked: {
                    if (root.controller.proposalReconcileStatus === "conflict") {
                        overwriteConfirmDialog.open()
                    } else {
                        root.controller.acceptProposal(false)
                    }
                }
            }
        }

        Ui.Banner {
            objectName: "proposalQueuedBanner"
            visible: root.controller.hasQueuedProposal
            Layout.fillWidth: true
            status: Ui.Status.Info
            message: root.controller.hasProposal
                ? qsTr("Another proposal is queued while you review this one.")
                : qsTr("A queued proposal is ready to review.")
        }

        RowLayout {
            visible: root.controller.hasQueuedProposal
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "proposalDismissQueuedButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                enabled: !root.controller.restoring
                text: qsTr("Dismiss queued")
                accessibleName: qsTr("Dismiss queued proposal")
                onClicked: root.controller.dismissQueuedProposal()
            }

            Ui.EditorButton {
                objectName: "proposalPromoteQueuedButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Default
                enabled: !root.controller.restoring
                text: qsTr("Promote queued")
                accessibleName: qsTr("Promote queued proposal")
                onClicked: root.controller.promoteQueuedProposal()
            }
        }

        ListView {
            id: diffList
            objectName: "proposalDiffList"
            visible: root.controller.hasProposal && root.mode === "diff"
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(Ui.Metrics.touch * 4, Math.max(Ui.Metrics.touch, contentHeight))
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            model: root.controller.proposalDiff

            Ui.ScrollBar.vertical: Ui.ScrollBar {}

            delegate: Rectangle {
                id: diffRow
                required property int index
                required property string kind
                required property string text

                objectName: "proposalDiffRow_" + index
                width: diffList.width
                implicitHeight: diffText.implicitHeight + Ui.Metrics.micro + Ui.Metrics.micro
                color: diffRow.kind === "remove" ? Ui.Theme.statusErrorSurface : "transparent"

                Rectangle {
                    anchors.fill: parent
                    visible: diffRow.kind === "add"
                    color: Ui.Theme.statusSuccess
                    opacity: 0.14
                }

                Ui.Text {
                    id: diffText
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: Ui.Metrics.sm
                    anchors.rightMargin: Ui.Metrics.sm
                    text: (diffRow.kind === "add" ? "+ " : (diffRow.kind === "remove" ? "- " : "  ")) + diffRow.text
                    role: Ui.Typography.MonoCode
                    tone: diffRow.kind === "add"
                        ? Ui.Text.Success
                        : (diffRow.kind === "remove" ? Ui.Text.Error : Ui.Text.Secondary)
                    wrapMode: Text.WrapAnywhere
                }
            }
        }

        Ui.TextArea {
            id: draftEditor
            objectName: "proposalDraftEditor"
            visible: root.controller.hasProposal && root.mode === "edit"
            readOnly: root.controller.restoring
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.touch * 4
            role: Ui.Typography.MonoCode
            value: root.controller.proposalDraft
            accessibleName: qsTr("Edit proposed Markdown")
            onValuePreviewed: v => root.controller.setProposalDraft(v)
            onValueCommitted: v => root.controller.setProposalDraft(v)
        }
    }

    Ui.Dialog {
        id: overwriteConfirmDialog
        objectName: "proposalOverwriteDialog"
        title: qsTr("Overwrite conflicting edits?")
        width: Ui.Metrics.dialogCompactWidth

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.lg

            Ui.Text {
                Layout.fillWidth: true
                text: qsTr("Your draft changed in blocks touched by this proposal. Accepting will overwrite those conflicting edits.")
                role: Ui.Typography.SansBody
                wrapMode: Text.Wrap
            }

            RowLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.sm

                Item { Layout.fillWidth: true }

                Ui.EditorButton {
                    objectName: "proposalOverwriteCancel"
                    text: qsTr("Cancel")
                    onClicked: overwriteConfirmDialog.close()
                }

                Ui.EditorButton {
                    objectName: "proposalOverwriteConfirm"
                    variant: Ui.EditorButton.Destructive
                    enabled: !root.controller.restoring
                    text: qsTr("Overwrite")
                    onClicked: {
                        root.controller.acceptProposal(true)
                        overwriteConfirmDialog.close()
                    }
                }
            }
        }
    }
}
