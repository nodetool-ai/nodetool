pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Popover {
    id: root
    objectName: "documentInsertLinkPopover"

    property BlockRichTextHelper activeHelper: null

    width: Ui.Metrics.panelWidth

    function openForHelper(helper: BlockRichTextHelper, anchorItem: Item): void {
        root.activeHelper = helper
        const existing = helper ? helper.linkUrl : ""
        urlField.value = existing
        urlField.text = existing
        if (anchorItem) {
            root.openAt(anchorItem)
        } else {
            root.open()
        }
        urlField.forceActiveFocus(Qt.PopupFocusReason)
        urlField.selectAll()
    }

    function applyLink(): void {
        if (!root.activeHelper) {
            root.close()
            return
        }
        const trimmed = urlField.text.trim()
        if (trimmed !== "") {
            root.activeHelper.setLink(trimmed)
        } else {
            root.activeHelper.removeLink()
        }
        root.close()
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.sm

        Ui.Text {
            text: qsTr("Insert link")
            role: Ui.Typography.SansLabel
            weight: Font.DemiBold
            tight: true
        }

        Ui.TextField {
            id: urlField
            objectName: "insertLinkUrlField"
            Layout.fillWidth: true
            placeholderText: qsTr("https://example.com")
            accessibleName: qsTr("Link URL")
            handleReturn: true
            onAccepted: root.applyLink()
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Ui.EditorButton {
                objectName: "insertLinkRemoveButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                iconName: "linkOff"
                text: qsTr("Remove Link")
                enabled: root.activeHelper !== null && root.activeHelper.linkUrl !== ""
                onClicked: {
                    if (root.activeHelper) {
                        root.activeHelper.removeLink()
                    }
                    root.close()
                }
            }

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "insertLinkApplyButton"
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Primary
                text: qsTr("Apply")
                enabled: root.activeHelper !== null
                onClicked: root.applyLink()
            }
        }
    }
}
