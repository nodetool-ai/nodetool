pragma ComponentBehavior: Bound
// nt-panel: slot=left id=markers order=38 title="Markers"
// The review list of the timeline's markers: search, a colour filter, click to
// seek, double-click to edit, and multi-select delete.
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineMarkersPanel"
    readonly property var editor: {
        var at = parent
        while (at && at.timeline === undefined) at = at.parent
        return at
    }
    readonly property var timeline: editor ? editor.timeline : null
    readonly property var clock: editor ? editor.clock : null
    readonly property real fps: timeline ? timeline.fps : 30
    // A palette id, "none", or "" for every colour.
    property string colorFilter: ""
    property string anchorId: ""
    readonly property alias search: searchField
    readonly property alias list: rowsView
    readonly property alias rows: markerRowsModel
    MarkerWindowModel {
        id: markerRowsModel
        timeline: panel.timeline
        query: searchField.text
        colorFilter: panel.colorFilter
    }
    readonly property var selected: (markerRowsModel.sourceCount, markerRowsModel.selectedIn(MarkerSession.selectedIds))
    readonly property bool filtering: searchField.text.trim() !== "" || colorFilter !== ""
    clip: true

    function gesturesItem() { return editor ? Context.itemNamed(editor, "clipGestures") : null }
    function colorOf(row) { return row.color ? row.color : Ui.Theme.accentPrimary }
    function seekTo(row) { if (clock) clock.seek(row.timeMs) }
    function pick(index, mouse) {
        const row = rows.at(index)
        if (mouse.modifiers & Qt.ShiftModifier && anchorId !== "") {
            const ids = rows.ids(0, rows.count - 1)
            const from = ids.indexOf(anchorId)
            if (from >= 0) {
                MarkerSession.selectMany(ids.slice(Math.min(from, index), Math.max(from, index) + 1))
                return
            }
        }
        anchorId = row.id
        if (mouse.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) {
            MarkerSession.select(row.id, true)
        } else {
            MarkerSession.select(row.id)
            seekTo(row)
        }
    }
    function deleteOne(id) {
        if (!timeline) return
        timeline.applyEdit("markers.remove", {ids: [id]})
        if (MarkerSession.isSelected(id)) MarkerSession.select(id, true)
    }
    function deleteSelected() {
        if (selected.length > 0 && timeline) {
            timeline.applyEdit("markers.remove", {ids: selected})
            MarkerSession.clearSelection()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.md
        Ui.TextField {
            id: searchField
            objectName: "markerSearch"
            Layout.fillWidth: true
            accessibleName: "Search markers"
            placeholderText: "Search name, notes or author"
            leadingIcon: "search"
            clearable: true
            selectByMouse: true
        }
        Flow {
            id: filters
            objectName: "markerFilters"
            Layout.fillWidth: true
            spacing: Ui.Metrics.micro
            Repeater {
                model: [{id: "none", name: "No colour", css: ""}].concat(MarkerSession.colors())
                // A 24-pixel target around a 14-pixel dot. The chosen dot gets a ring, and the others dim.
                delegate: Item {
                    id: chip
                    required property var modelData
                    readonly property bool on: panel.colorFilter === modelData.id
                    objectName: "markerFilter_" + modelData.id
                    width: Ui.Metrics.small
                    height: Ui.Metrics.small
                    activeFocusOnTab: true
                    Accessible.role: Accessible.CheckBox
                    Accessible.name: "Show " + modelData.name.toLowerCase() + " markers only"
                    Accessible.checked: on
                    Accessible.onPressAction: chip.toggle()
                    Keys.onSpacePressed: chip.toggle()
                    Keys.onReturnPressed: chip.toggle()
                    function toggle() { panel.colorFilter = on ? "" : modelData.id }
                    Rectangle {
                        anchors.fill: parent
                        radius: Ui.Metrics.radiusPill
                        color: chipHover.hovered ? Ui.Theme.actionHover : "transparent"
                        border.width: chip.activeFocus || chip.on ? Ui.Metrics.focus : 0
                        border.color: chip.activeFocus ? Ui.Theme.borderFocus : Ui.Theme.textPrimary
                    }
                    Rectangle {
                        anchors.centerIn: parent
                        width: Ui.Metrics.iconXs
                        height: Ui.Metrics.iconXs
                        radius: Ui.Metrics.radiusPill
                        color: chip.modelData.css === "" ? Ui.Theme.accentPrimary : chip.modelData.css
                        border.width: Ui.Metrics.border
                        border.color: Ui.Theme.borderControl
                        opacity: panel.colorFilter === "" || chip.on ? 1 : 0.4
                    }
                    MouseArea {
                        anchors.fill: parent
                        cursorShape: Qt.PointingHandCursor
                        onClicked: { chip.toggle(); chip.forceActiveFocus() }
                    }
                    HoverHandler { id: chipHover }
                    Ui.Tooltip { trigger: chip; visible: chipHover.hovered; text: chip.modelData.name }
                }
            }
        }
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            ListView {
                id: rowsView
                objectName: "markerRows"
                anchors.fill: parent
                visible: panel.rows.count > 0
                clip: true
                model: panel.rows
                reuseItems: true
                cacheBuffer: height
                boundsBehavior: Flickable.StopAtBounds
                spacing: Ui.Metrics.micro
                ScrollBar.vertical: Ui.ScrollBar {}
                // One row per marker: a colour dot, the name with its timecode on the right, then author
                // and note. Edit and Delete take the timecode's place under the pointer. Plain anchors
                // keep the delegate cheap (PERFORMANCE.md rule 6).
                delegate: Rectangle {
                    id: row
                    required property markerRow marker
                    required property int index
                    readonly property bool chosen: MarkerSession.selectedIds.indexOf(marker.id) >= 0
                    readonly property bool showActions: rowHover.hovered && !pooled
                    readonly property string note: marker.note ? marker.note.replace(/\s+/g, " ") : ""
                    readonly property string meta: marker.author && note !== "" ? marker.author + " · " + note : (marker.author || "") + note
                    property bool pooled: false
                    ListView.onPooled: pooled = true
                    ListView.onReused: pooled = false
                    objectName: pooled ? "" : "markerRow_" + marker.id
                    width: ListView.view.width - Ui.Metrics.lg
                    height: Math.max(Ui.Metrics.touch, detail.implicitHeight + Ui.Metrics.lg)
                    radius: Ui.Metrics.radiusControl
                    color: chosen ? Ui.Theme.actionSelected : rowHover.hovered ? Ui.Theme.actionHover : "transparent"
                    Accessible.role: Accessible.ListItem
                    Accessible.name: (marker.label || "Marker") + ", " + MarkerSession.timecode(marker.timeMs, panel.fps)
                    Accessible.selected: chosen
                    HoverHandler { id: rowHover }
                    MouseArea {
                        anchors.fill: parent
                        acceptedButtons: Qt.LeftButton | Qt.RightButton
                        onClicked: mouse => {
                            if (mouse.button === Qt.RightButton) {
                                if (!row.chosen) MarkerSession.select(row.marker.id)
                                menu.gestures = panel.gesturesItem()
                                menu.context = {markerId: row.marker.id, timeMs: row.marker.timeMs, color: row.marker.color ?? "", editable: true}
                                menu.popup(mouse.x, mouse.y)
                            } else {
                                panel.pick(row.index, mouse)
                            }
                        }
                        onDoubleClicked: mouse => {
                            if (mouse.button === Qt.LeftButton) MarkerSession.requestEdit(row.marker.id)
                        }
                    }
                    Column {
                        id: detail
                        x: Ui.Metrics.md + Ui.Metrics.md + Ui.Metrics.sm
                        anchors.verticalCenter: parent.verticalCenter
                        width: parent.width - x - Ui.Metrics.sm
                        spacing: Ui.Metrics.micro
                        Item {
                            id: titleLine
                            width: parent.width
                            height: Math.max(name.implicitHeight, Ui.Metrics.small)
                            Ui.Text {
                                id: name
                                anchors.left: parent.left
                                anchors.right: row.showActions ? parent.right : time.left
                                anchors.rightMargin: row.showActions && actionsLoader.item ? actionsLoader.item.width + Ui.Metrics.xs : Ui.Metrics.md
                                anchors.verticalCenter: parent.verticalCenter
                                text: row.marker.label ? row.marker.label : "Marker"
                                role: Ui.Typography.SansLabel
                                elide: Text.ElideRight
                            }
                            Ui.Text {
                                id: time
                                objectName: "markerRowTime"
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                visible: !row.showActions
                                text: MarkerSession.timecode(row.marker.timeMs, panel.fps)
                                      + (row.marker.durationMs > 0 ? "  (" + MarkerSession.timecode(row.marker.durationMs, panel.fps) + ")" : "")
                                role: Ui.Typography.MonoCaption
                                tone: Ui.Text.Secondary
                            }
                        }
                        Ui.Text {
                            objectName: "markerRowNote"
                            width: parent.width
                            visible: row.meta !== ""
                            text: row.meta
                            role: Ui.Typography.SansCaption
                            tone: Ui.Text.Secondary
                            elide: Text.ElideRight
                        }
                    }
                    // The dot sits on the name line, so it lines up with the name and not with the note.
                    Rectangle {
                        id: swatch
                        x: Ui.Metrics.md
                        y: detail.y + titleLine.y + (titleLine.height - height) / 2
                        width: Ui.Metrics.md
                        height: Ui.Metrics.md
                        radius: Ui.Metrics.radiusPill
                        color: panel.colorOf(row.marker)
                    }
                    Loader {
                        id: actionsLoader
                        anchors.right: detail.right
                        y: detail.y + titleLine.y + (titleLine.height - height) / 2
                        active: row.showActions
                        visible: active
                        sourceComponent: Row {
                            spacing: Ui.Metrics.micro
                            Ui.ToolbarIconButton {
                                objectName: row.pooled ? "" : "markerRowEdit_" + row.marker.id
                                iconName: "editOutlined"
                                accessibleName: "Edit " + (row.marker.label || "marker")
                                onClicked: MarkerSession.requestEdit(row.marker.id)
                            }
                            Ui.ToolbarIconButton {
                                objectName: row.pooled ? "" : "markerRowDelete_" + row.marker.id
                                iconName: "deleteOutline"
                                accessibleName: "Delete " + (row.marker.label || "marker")
                                onClicked: panel.deleteOne(row.marker.id)
                            }
                        }
                    }
                }
            }
            Ui.EmptyState {
                anchors.centerIn: parent
                visible: panel.rows.count === 0
                maxTextWidth: parent.width - 2 * Ui.Metrics.md
                title: panel.filtering ? "No matching markers" : "No markers yet"
                message: panel.filtering ? "Change the search or the colour filter." : "Press M to mark the playhead. Double-click a flag on the ruler to add a note."
                actionText: panel.filtering ? "Clear filters" : ""
                onActionTriggered: { searchField.text = ""; panel.colorFilter = "" }
            }
        }
        Ui.Separator { Layout.fillWidth: true }
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.xs
            Ui.Text {
                objectName: "markerCount"
                Layout.fillWidth: true
                text: panel.selected.length > 0 ? panel.selected.length + " of " + markerRowsModel.sourceCount + " selected"
                      : panel.filtering ? panel.rows.count + " of " + markerRowsModel.sourceCount + " shown"
                      : markerRowsModel.sourceCount === 1 ? "1 marker" : markerRowsModel.sourceCount + " markers"
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                elide: Text.ElideRight
            }
            Ui.EditorButton {
                objectName: "markerExport"
                density: Ui.EditorButton.Compact
                text: "Export CSV…"
                enabled: markerRowsModel.sourceCount > 0
                disabledReason: "There are no markers to export."
                onClicked: MarkerSession.requestExport()
            }
            Ui.EditorButton {
                objectName: "markerDeleteSelected"
                density: Ui.EditorButton.Compact
                text: "Delete"
                enabled: panel.selected.length > 0
                disabledReason: "Select markers to delete."
                onClicked: panel.deleteSelected()
            }
        }
    }
    RegistryContextMenu {
        id: menu
        kind: "marker"
        gestures: null
    }
    // A removed marker leaves the selection.
    Connections {
        target: markerRowsModel
        function onSourceChanged() { MarkerSession.selectMany(markerRowsModel.selectedIn(MarkerSession.selectedIds)) }
    }
}
