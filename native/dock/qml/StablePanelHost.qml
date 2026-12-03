import QtQuick
import NodeTool.Dock

// Keeps the hosted panel Loader and its visual ancestry stable while its
// geometry tracks the active dock slot body, preserving panel state across moves.
Loader {
    id: root
    property DockCanvas dock: null
    property string panelId: ""
    readonly property Item slotBody: dock !== null && dock.layoutRevision >= 0 && dock.slotRegistry.slotsRevision >= 0
        ? dock.slotRegistry.slotBodyForPanel(dock.store, panelId, dock.maximizedGroup)
        : null
    readonly property bool dockVisible: dock !== null && dock.layoutRevision >= 0 && dock.slotRegistry.slotsRevision >= 0
        && dock.slotRegistry.isPanelActiveInSlot(dock.store, panelId, dock.maximizedGroup)
    readonly property rect dockRect: {
        if (!slotBody || !parent || !dock || dock.geometryEpoch < 0) {
            return Qt.rect(0, 0, 0, 0)
        }
        const point = parent.mapFromItem(slotBody, 0, 0)
        return Qt.rect(point.x, point.y, slotBody.width, slotBody.height)
    }
    clip: dock !== null
    // Hidden panels retain their last geometry so window resizes skip offscreen layout work.
    readonly property bool followsDock: dock !== null && dockVisible

    Binding {
        target: root
        property: "x"
        when: root.followsDock
        value: root.dockRect.x
        restoreMode: Binding.RestoreNone
    }
    Binding {
        target: root
        property: "y"
        when: root.followsDock
        value: root.dockRect.y
        restoreMode: Binding.RestoreNone
    }
    Binding {
        target: root
        property: "width"
        when: root.followsDock
        value: root.dockRect.width
        restoreMode: Binding.RestoreNone
    }
    Binding {
        target: root
        property: "height"
        when: root.followsDock
        value: root.dockRect.height
        restoreMode: Binding.RestoreNone
    }
    Binding {
        target: root
        property: "visible"
        when: root.dock !== null
        value: root.dockVisible
    }
}
