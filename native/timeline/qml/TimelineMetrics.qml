pragma Singleton
import QtQuick
import NodeTool.UiPrimitives as Ui

// Editor-specific geometry and stacking. Track height belongs to the document.
QtObject {
    readonly property real toolbarHeight: 40 * Ui.Theme.uiScale
    readonly property real rulerHeight: 40 * Ui.Theme.uiScale
    readonly property real scrollbarHeight: 14 * Ui.Theme.uiScale
    readonly property real trackHeaderWidth: Ui.Metrics.panelWidth
    readonly property real trackHeaderMinWidth: 264 * Ui.Theme.uiScale
    readonly property real trackHeaderMaxWidth: 640 * Ui.Theme.uiScale
    readonly property real sourceViewerPreferredWidth: 360 * Ui.Theme.uiScale
    readonly property real trackHeight: 64
    // A clip's name band (ClipBody.qml), unscaled like the clip.
    readonly property real clipNameBandHeight: 16
    readonly property real transportHeight: 36 * Ui.Theme.uiScale
    // The Program monitor's controls under the picture, as in Premiere: the controls row,
    // the mini timeline, its zoom bar and the transport row. Below the compact width the
    // view settings take a second row.
    readonly property real monitorControlsRowHeight: 28 * Ui.Theme.uiScale
    readonly property real monitorStackedRowHeight: 26 * Ui.Theme.uiScale
    readonly property real monitorScrubHeight: 24 * Ui.Theme.uiScale
    readonly property real monitorZoomBarHeight: 15 * Ui.Theme.uiScale
    readonly property real monitorTransportRowHeight: 36 * Ui.Theme.uiScale
    readonly property real monitorTransportButton: 28 * Ui.Theme.uiScale
    readonly property real monitorControlsInset: 14 * Ui.Theme.uiScale
    readonly property real monitorTimecodeWidth: 110 * Ui.Theme.uiScale
    readonly property real monitorZoomOffset: 116 * Ui.Theme.uiScale
    readonly property real monitorStackedZoomOffset: 83 * Ui.Theme.uiScale
    readonly property real monitorTransportReserve: 46 * Ui.Theme.uiScale
    readonly property real monitorButtonEditorWidth: 30 * Ui.Theme.uiScale
    readonly property real monitorCompactWidth: 540 * Ui.Theme.uiScale
    readonly property real monitorRulerThickness: 16 * Ui.Theme.uiScale
    readonly property real trimMarkStroke: 3 * Ui.Theme.uiScale
    readonly property real trimMarkArm: 6 * Ui.Theme.uiScale
    readonly property real trimMonitorGap: 16 * Ui.Theme.uiScale
    // The pointer travel that trims one frame in the Trim Monitor.
    readonly property real trimMonitorPxPerFrame: 6 * Ui.Theme.uiScale
    readonly property real documentBarHeight: 48 * Ui.Theme.uiScale
    readonly property real automationAddHeight: 40 * Ui.Theme.uiScale
    readonly property real compactDocumentBarWidth: 640 * Ui.Theme.uiScale
    readonly property real dockMenuWidth: 240 * Ui.Theme.uiScale
    readonly property real shortcutsDialogWidth: 900 * Ui.Theme.uiScale
    readonly property int clipOverlayLayer: 3
    readonly property int playheadLayer: 10
    readonly property int trimHandleLayer: 2
    readonly property int clipBodyLayer: 1
    readonly property int toolbarLayer: 5
    readonly property int dockMaximizedLayer: 1 // Regions without the maximized group go this far below the panel hosts.
    readonly property int dockDropLayer: 2
    // Bottom panel: mixer (spec D67, 7.1). Unscaled like the strip anatomy.
    readonly property real mixerStripWidth: 72
    readonly property real mixerStripGap: 4
    readonly property real mixerAccentBarHeight: 3
    readonly property real mixerMeterWidth: 10
    readonly property real mixerPanRowHeight: 54
    readonly property real mixerSlotHeight: 24
    readonly property real mixerAddSlotHeight: 22
    readonly property real mixerToggleHeight: 22
    readonly property real mixerPanKnobSize: 24
    readonly property real mixerSlotRadius: 5
    readonly property real mixerFaderCapWidth: 22
    readonly property real mixerFaderCapHeight: 14
    readonly property real mixerFaderCapRadius: 3
    readonly property real mixerDashLength: 3

    // Timeline panel polish (top bar, timeline toolbar, ruler, track rows, hint bar).
    readonly property real musicRulerHeight: 28 * Ui.Theme.uiScale
    readonly property real musicMarkerRowHeight: 24 * Ui.Theme.uiScale
    readonly property real trackStripWidth: 3 * Ui.Theme.uiScale
    readonly property real muteSoloWidth: 22 * Ui.Theme.uiScale
    readonly property real muteSoloHeight: 20 * Ui.Theme.uiScale
    readonly property real muteSoloRadius: 4 * Ui.Theme.uiScale
    readonly property real trackDbReadoutWidth: 46 * Ui.Theme.uiScale
    readonly property real trackIdChipRadius: 3 * Ui.Theme.uiScale
    readonly property real regionInset: 5
    readonly property real regionSelectedOutline: 1.5
    readonly property real regionSelectedOffset: 1
    readonly property real regionDimmedOpacity: 0.4
    readonly property real hintBarMinHeight: 30 * Ui.Theme.uiScale
    readonly property real hintKeyRadius: 4 * Ui.Theme.uiScale
    readonly property real hintKeyBottomBorder: 2 * Ui.Theme.uiScale
    readonly property real transportTrayPadding: 3 * Ui.Theme.uiScale
    readonly property real transportPlayWidth: 34 * Ui.Theme.uiScale
    readonly property real musicDisplayHeight: 36 * Ui.Theme.uiScale
    readonly property real musicDisplayDividerInset: 7 * Ui.Theme.uiScale
    // The display labels' letter spacing: 0.08 em of the caption size.
    readonly property real musicDisplayLabelTracking: 0.9 * Ui.Theme.uiScale
    // Compact audio CPU meter inside the music transport display.
    readonly property real cpuMeterWidth: 56 * Ui.Theme.uiScale
    readonly property real cpuMeterBarHeight: 3 * Ui.Theme.uiScale
    // Bottom panel: piano roll and step editor (design handoff, music-mode polish).
    readonly property real pianoRollInspectorWidth: 200 * Ui.Theme.uiScale
    readonly property real pianoRollKeyboardWidth: 44 * Ui.Theme.uiScale
    readonly property real pianoRollRulerHeight: 22 * Ui.Theme.uiScale
    readonly property real pianoRollRegionBandHeight: 18 * Ui.Theme.uiScale
    readonly property real pianoRollVelocityHeight: 92 * Ui.Theme.uiScale
    readonly property real stepEditorInspectorWidth: 220 * Ui.Theme.uiScale
    readonly property real stepEditorLaneNameWidth: 96 * Ui.Theme.uiScale
    readonly property real stepEditorRowHeight: 26 * Ui.Theme.uiScale
    readonly property real pianoRollInspectorFieldWidth: 64 * Ui.Theme.uiScale
    readonly property real inspectorGridColumnGap: 10 * Ui.Theme.uiScale
    readonly property real stepEditorInspectorFieldWidth: 104 * Ui.Theme.uiScale
    readonly property real stepEditorTrackTile: 30 * Ui.Theme.uiScale
    readonly property real stepEditorStepInsetY: 2 * Ui.Theme.uiScale
    readonly property real stepEditorStepInsetX: 3 * Ui.Theme.uiScale
    readonly property real stepEditorStepRadius: 3 * Ui.Theme.uiScale
}
