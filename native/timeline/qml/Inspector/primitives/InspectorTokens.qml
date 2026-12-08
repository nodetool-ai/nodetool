pragma Singleton
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
QtObject {
    readonly property int controlSm: Ui.Metrics.small + Ui.Metrics.xs
    readonly property int controlMd: Ui.Metrics.small + Ui.Metrics.md
    readonly property int controlXl: Ui.Metrics.small + Ui.Metrics.xl + Ui.Metrics.xs
    readonly property int rowControlMinWidth: 112
    // A growing control column stops here on a wide panel.
    readonly property int rowControlMaxWidth: 240
    readonly property int staticValueMaxWidth: 160
    // Section rows sit flush with the section heading and the identity card.
    readonly property int sectionIndent: 0
    // The rhythm between rows of one section.
    readonly property real rowSpacing: Ui.Metrics.xs
    readonly property real rowGap: Ui.Metrics.md
    // The label column: a share of the row, held between these bounds, so the
    // controls of every row in a panel start and end on the same lines.
    readonly property real rowLabelShare: 0.36
    readonly property int rowLabelMinWidth: 56
    readonly property int rowLabelMaxWidth: 120
    // The slider rows' value column.
    readonly property int sliderValueWidth: 44
    readonly property int sliderStackWidth: 220
    // Kept for callers that size a label by hand. Rows use labelWidth().
    readonly property int sliderLabelWidth: 88
    function labelWidth(rowWidth) {
        return Math.round(Math.max(rowLabelMinWidth, Math.min(rowLabelMaxWidth, rowWidth * rowLabelShare)))
    }
}
