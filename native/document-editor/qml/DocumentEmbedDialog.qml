pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Ui.Dialog {
    id: root
    objectName: "documentEmbedDialog"

    required property DocumentController controller
    property Component embedPicker: null
    property string selectedTab: "media"

    readonly property string placeholderForTab: {
        if (root.selectedTab === "shot") return qsTr("storyboard://<id>#shot=<shotId>")
        if (root.selectedTab === "timeline") return qsTr("timeline://<id>")
        if (root.selectedTab === "script") return qsTr("script://<id>")
        return qsTr("assets/hero.png or https://...")
    }

    title: qsTr("Insert embed")
    width: Ui.Metrics.dialogCompactWidth

    function openPicker(): void {
        root.selectedTab = "media"
        srcField.value = ""
        srcField.text = ""
        captionField.value = ""
        captionField.text = ""
        root.open()
        if (root.embedPicker === null) {
            srcField.forceActiveFocus(Qt.PopupFocusReason)
        }
    }

    function insertEmbed(): void {
        const src = srcField.text.trim()
        if (src === "") {
            return
        }
        const caption = captionField.text.trim()
        const insertRow = root.controller.activeBlockRow >= 0
            ? root.controller.activeBlockRow + 1
            : root.controller.blocks.count
        const id = root.controller.blocks.insertEmbedAt(insertRow, src, caption)
        root.controller.setActiveBlockById(id)
        root.close()
    }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.md

        Ui.SegmentedControl {
            id: tabSwitch
            objectName: "embedDialogTabs"
            Layout.fillWidth: true
            variant: Ui.SegmentedControl.Tray
            density: Ui.EditorButton.Compact
            accessibleName: qsTr("Embed type")
            value: root.selectedTab
            options: [
                { label: qsTr("Media"), value: "media", objectName: "embedTabMedia" },
                { label: qsTr("Shot"), value: "shot", objectName: "embedTabShot" },
                { label: qsTr("Timeline"), value: "timeline", objectName: "embedTabTimeline" },
                { label: qsTr("Script"), value: "script", objectName: "embedTabScript" }
            ]
            onValueCommitted: v => { root.selectedTab = String(v) }
        }

        Loader {
            id: hostPickerLoader
            objectName: "embedHostPickerLoader"
            visible: root.embedPicker !== null
            active: root.embedPicker !== null && root.visible
            Layout.fillWidth: true
            Layout.preferredHeight: Ui.Metrics.touch * 4
            sourceComponent: root.embedPicker
        }

        ColumnLayout {
            visible: root.embedPicker === null
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    text: qsTr("Source URL, path, or resource URI")
                    role: Ui.Typography.SansLabel
                    tight: true
                }

                Ui.TextField {
                    id: srcField
                    objectName: "embedSourceField"
                    Layout.fillWidth: true
                    placeholderText: root.placeholderForTab
                    accessibleName: qsTr("Embed source")
                    handleReturn: true
                    onAccepted: root.insertEmbed()
                }
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Text {
                    text: qsTr("Caption / alt text")
                    role: Ui.Typography.SansLabel
                    tight: true
                }

                Ui.TextField {
                    id: captionField
                    objectName: "embedCaptionField"
                    Layout.fillWidth: true
                    placeholderText: qsTr("Optional description")
                    accessibleName: qsTr("Embed caption")
                    handleReturn: true
                    onAccepted: root.insertEmbed()
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm

            Item { Layout.fillWidth: true }

            Ui.EditorButton {
                objectName: "embedCancelButton"
                text: qsTr("Cancel")
                onClicked: root.close()
            }

            Ui.EditorButton {
                objectName: "embedInsertButton"
                visible: root.embedPicker === null
                variant: Ui.EditorButton.Primary
                text: qsTr("Insert")
                enabled: srcField.text.trim() !== ""
                onClicked: root.insertEmbed()
            }
        }
    }
}
