import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.NodeEditor.Media 1.0

ColumnLayout {
    id: root
    required property var modelData
    property bool showData: false
    readonly property var chartConfig: modelData.plotlyConfig || ({})
    spacing: Ui.Metrics.xs

    RowLayout {
        Layout.fillWidth: true
        spacing: Ui.Metrics.xs
        Ui.Text {
            Layout.fillWidth: true
            text: chart.chartTitle || "Chart"
            role: Ui.Typography.SansLabel
            elide: Text.ElideRight
        }
        Ui.EditorButton {
            objectName: "chart-toggle-data"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: !root.showData
            text: root.showData ? "Chart" : "Data"
            accessibleName: root.showData ? "Show chart view" : "Show raw chart data"
            visible: chart.hasChart
            onClicked: root.showData = !root.showData
        }
        Ui.EditorButton {
            id: expand
            objectName: "chart-expand"
            density: Ui.EditorButton.Compact
            variant: Ui.EditorButton.Outlined
            flat: true
            text: "Full view"
            accessibleName: "Open chart in full view"
            visible: chart.hasChart
            onClicked: full.open()
        }
    }

    Rectangle {
        Layout.fillWidth: true
        Layout.preferredHeight: Ui.Metrics.comfortable * 5
        visible: chart.hasChart && !root.showData
        color: Ui.Theme.surfaceCanvas
        radius: Ui.Metrics.radiusControl
        border.width: Ui.Metrics.border
        border.color: Ui.Theme.borderSubtle
        clip: true
        ChartView {
            id: chart
            objectName: "output-chart"
            anchors.fill: parent
            anchors.margins: Ui.Metrics.border
            config: root.chartConfig
            backgroundColor: Ui.Theme.surfaceCanvas
            gridColor: Ui.Theme.borderSubtle
            axisColor: Ui.Theme.borderControl
            textColor: Ui.Theme.textSecondary
            paletteColors: [
                Ui.Theme.accentPrimary,
                Ui.Theme.statusSuccess,
                Ui.Theme.statusWarning,
                Ui.Theme.statusError,
                Ui.Theme.accentSecondary,
                Ui.Theme.statusInfo
            ]
        }
    }

    Ui.TextArea {
        objectName: "chart-raw-data"
        Layout.fillWidth: true
        visible: !chart.hasChart || root.showData
        variant: Ui.TextArea.Plain
        role: Ui.Typography.MonoCode
        readOnly: true
        value: root.modelData.text || ""
        wrapMode: TextEdit.WrapAnywhere
    }

    Ui.Dialog {
        id: full
        title: chart.chartTitle || "Chart"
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
                ChartView {
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.border
                    config: full.opened ? root.chartConfig : ({})
                    backgroundColor: Ui.Theme.surfaceCanvas
                    gridColor: Ui.Theme.borderSubtle
                    axisColor: Ui.Theme.borderControl
                    textColor: Ui.Theme.textSecondary
                    paletteColors: [
                        Ui.Theme.accentPrimary,
                        Ui.Theme.statusSuccess,
                        Ui.Theme.statusWarning,
                        Ui.Theme.statusError,
                        Ui.Theme.accentSecondary,
                        Ui.Theme.statusInfo
                    ]
                }
            }
            Ui.EditorButton {
                variant: Ui.EditorButton.Outlined
                objectName: "chart-close"
                text: "Close"
                onClicked: full.close()
            }
        }
    }
}
