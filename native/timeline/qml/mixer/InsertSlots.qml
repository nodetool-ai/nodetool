pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Shapes
import NodeTool.UiPrimitives as Ui
import QtQuick.Controls as Controls
import NodeTool.Timeline
import "../instruments"
import "../instruments/DeviceCatalog.js" as Catalog
Item {
    id: root
    property string channelId: ""
    property string channel: ""
    // JSON data from the document, controller, or shared JavaScript API.
    property var effects: []
    // Four slots show before the list scrolls.
    property real maxListHeight: 4 * TimelineMetrics.mixerSlotHeight
    signal add(var effect)
    signal toggle(string effectId, bool enabled)
    signal open(string effectId, var anchor)
    implicitHeight: list.height + (effects.length ? Ui.Metrics.micro : 0) + TimelineMetrics.mixerAddSlotHeight
    Flickable {
        id: list; width: parent.width; height: Math.min(contentHeight,root.maxListHeight)
        contentHeight: rows.height; clip: true
        Column {
            id: rows; width: parent.width; spacing: Ui.Metrics.micro
            Repeater {
                model: root.effects
                delegate: Rectangle {
                    id: insertEntry
                    // JSON record supplied by the delegate model.
                    required property var modelData
                    width: rows.width; height: TimelineMetrics.mixerSlotHeight
                    radius: TimelineMetrics.mixerSlotRadius
                    color: TimelineVisuals.mixerEffectSlotFill
                    Ui.ToolbarIconButton {
                        objectName: "bypass-" + insertEntry.modelData.id
                        width: TimelineMetrics.mixerSlotHeight; height: parent.height
                        iconName: "power"
                        iconColor: insertEntry.modelData.enabled ? Ui.Theme.accentPrimary : Ui.Theme.textDisabled
                        accessibleName: (insertEntry.modelData.enabled ? "Bypass " : "Enable ") + effectLabel.text
                        checkable: true
                        checked: !!insertEntry.modelData.enabled
                        onClicked: root.toggle(insertEntry.modelData.id, !insertEntry.modelData.enabled)
                    }
                    Ui.EditorButton {
                        id: effectName; objectName: "open-effect-" + insertEntry.modelData.id
                        x: TimelineMetrics.mixerSlotHeight; width: parent.width - x; height: parent.height
                        density: Ui.EditorButton.Compact
                        variant: Ui.EditorButton.Flat
                        contentAlignment: Qt.AlignLeft
                        // The label is drawn below, so a long name truncates inside the strip.
                        text: effectLabel.text
                        display: Controls.AbstractButton.IconOnly
                        Controls.ToolTip.text: effectLabel.text
                        Controls.ToolTip.visible: hovered
                        Controls.ToolTip.delay: Ui.Metrics.tooltipDelay
                        Ui.Text {
                            id: effectLabel
                            anchors.fill: parent; anchors.rightMargin: Ui.Metrics.xs
                            verticalAlignment: Text.AlignVCenter; elide: Text.ElideRight
                            role: Ui.Typography.SansCaption
                            tone: insertEntry.modelData.enabled ? Ui.Text.Primary : Ui.Text.Disabled
                            text: insertEntry.modelData.type === "vst"
                            ? ((insertEntry.modelData.plugin && insertEntry.modelData.plugin.name) || "VST3 Plugin")
                            : insertEntry.modelData.type === "fable" ? (TrackEffectsReference.data.strings.labels[insertEntry.modelData.kind] || insertEntry.modelData.kind)
                            : (({gain:"Gain",eq3:"3-Band EQ",filter:"Filter",compressor:"Compressor"})[insertEntry.modelData.type] || insertEntry.modelData.type)
                        }
                        accessibleName: effectLabel.text
                        onClicked: root.open(insertEntry.modelData.id, effectName)
                    }
                }
            }
        }
        Controls.ScrollBar.vertical: Ui.ScrollBar {}
    }
    Ui.EditorButton {
        id: addButton; objectName: "add-effect-" + root.channelId
        y: list.height + (root.effects.length ? Ui.Metrics.micro : 0)
        width: parent.width; height: TimelineMetrics.mixerAddSlotHeight
        density: Ui.EditorButton.Compact; variant: Ui.EditorButton.Flat; iconName: "add"
        accessibleName: "Add effect to " + root.channel
        menuButton: true
        menuExpanded: addMenu.visible
        onClicked: addMenu.openAt(addButton)
        // The empty slot: a dashed outline.
        Shape {
            anchors.fill: parent
            preferredRendererType: Shape.CurveRenderer
            ShapePath {
                strokeColor: Ui.Theme.borderControl; strokeWidth: Ui.Metrics.border; fillColor: "transparent"
                strokeStyle: ShapePath.DashLine; dashPattern: [TimelineMetrics.mixerDashLength, TimelineMetrics.mixerDashLength]
                PathRectangle { x: Ui.Metrics.border / 2; y: Ui.Metrics.border / 2; width: addButton.width - Ui.Metrics.border; height: addButton.height - Ui.Metrics.border; radius: TimelineMetrics.mixerSlotRadius }
            }
        }
        DeviceMenu {
            id: addMenu
            rowPrefix: "add-"
            rowSuffix: "-" + root.channelId
            searchLabel: qsTr("Search effects")
            entries: Catalog.effectEntries(["gain", "eq3", "filter", "compressor"],
                                           ({ gain: "Gain", eq3: "3-Band EQ", filter: "Filter", compressor: "Compressor" }), [], VstHost.effects)
            onChosen: entry => root.add(entry.kind === "vst"
                ? VstHost.makeVstEffect(entry.plugin ? { uid: entry.plugin.uid, name: entry.plugin.name, vendor: entry.plugin.vendor, path: entry.plugin.path } : ({}))
                : entry.type)
        }
    }
}
