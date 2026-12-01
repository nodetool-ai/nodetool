import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui

ColumnLayout {
    id: root
    required property var modelData
    readonly property var sketch: modelData.sketch || ({})
    readonly property bool hasPreview: (sketch.previewUri || "").length > 0
    spacing: Ui.Metrics.xs

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Icon { name: "brushOutlined"; domainColor: Ui.Theme.accentPrimary }
        Ui.Text {
            objectName: "output-sketch-title"
            Layout.fillWidth: true
            text: root.sketch.name || "Sketch"
            role: Ui.Typography.SansLabel
            elide: Text.ElideRight
        }
        Ui.Text {
            objectName: "output-sketch-dimensions"
            visible: (root.sketch.width || 0) > 0 && (root.sketch.height || 0) > 0
            text: (root.sketch.width || 0) + " × " + (root.sketch.height || 0)
            role: Ui.Typography.MonoCaption
            tone: Ui.Text.Secondary
        }
        Ui.EditorButton {
            id: expand
            objectName: "sketch-expand"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Full view"
            visible: root.hasPreview
            onClicked: full.open()
        }
    }

    Rectangle {
        Layout.fillWidth: true
        Layout.preferredHeight: root.hasPreview ? Ui.Metrics.comfortable * 5 : fallbackColumn.implicitHeight + Ui.Metrics.lg * 2
        color: Ui.Theme.surfaceCanvas
        radius: Ui.Metrics.radiusControl
        border.width: Ui.Metrics.border
        border.color: Ui.Theme.borderSubtle
        clip: true

        Image {
            id: previewImage
            objectName: "output-sketch-image"
            anchors.fill: parent
            anchors.margins: Ui.Metrics.xs
            visible: root.hasPreview
            source: root.sketch.previewUri || ""
            fillMode: Image.PreserveAspectFit
            smooth: true
            cache: false
        }

        ColumnLayout {
            id: fallbackColumn
            anchors.centerIn: parent
            width: Math.max(0, parent.width - Ui.Metrics.xl * 2)
            visible: !root.hasPreview
            spacing: Ui.Metrics.xs
            Ui.Text {
                objectName: "output-sketch-summary"
                Layout.fillWidth: true
                horizontalAlignment: Text.AlignHCenter
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                wrapMode: Text.Wrap
                text: root.sketch.summary || "Sketch reference"
            }
        }
    }

    Ui.Text {
        Layout.fillWidth: true
        visible: (root.sketch.meta || "").length > 0
        text: root.sketch.meta || ""
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
        wrapMode: Text.Wrap
    }

    Ui.Dialog {
        id: full
        title: (root.sketch.name || "Sketch") + ((root.sketch.width || 0) > 0 ? (" · " + root.sketch.width + " × " + root.sketch.height) : "")
        returnFocusTo: expand
        width: parent ? Math.max(0, parent.width - Ui.Metrics.xl * 2) : Ui.Metrics.dialogWidth
        height: parent ? Math.max(0, parent.height - Ui.Metrics.xl * 2) : Ui.Metrics.dialogWidth
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.sm
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                color: Ui.Theme.surfaceCanvas
                radius: Ui.Metrics.radiusControl
                border.width: Ui.Metrics.border
                border.color: Ui.Theme.borderSubtle
                clip: true
                Image {
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.sm
                    source: full.opened ? (root.sketch.previewUri || "") : ""
                    fillMode: Image.PreserveAspectFit
                    smooth: true
                    cache: false
                }
            }
            Ui.EditorButton {
                variant: Ui.EditorButton.Outlined
                objectName: "sketch-close"
                text: "Close"
                onClicked: full.close()
            }
        }
    }
}
