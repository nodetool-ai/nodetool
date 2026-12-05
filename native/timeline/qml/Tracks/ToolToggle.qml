pragma ComponentBehavior: Bound
// Pointer tools (`Select`, `Cut`, and a grouped specialist-tools popover),
// the drop-mode picker, `Snap`, and the `toolbar` extension slot.
// Labelled ghost buttons; `compact` collapses labels to icons only.
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Row {
    id: tools
    objectName: "toolToggle"
    required property ClipGestureController gestures
    property TimelineModel timeline: null
    property TimelineViewState viewState: null
    property bool compact: false
    spacing: Ui.Metrics.micro

    // JSON records consumed by the shared registry, menu, or control API.
    readonly property var specialistGroups: [
        { header: "Trim & edit", items: [
            { tool: "ripple", action: "rippleTool", label: "Ripple edit",
              description: "Drag an edge. Later clips follow so no gap opens",
              icon: "toolRipple" },
            { tool: "roll", action: "rollTool", label: "Rolling edit",
              description: "Drag a cut. The clip across it gives up what this one gains",
              icon: "toolRoll" },
            { tool: "rateStretch", action: "rateStretchTool", label: "Rate stretch",
              description: "Drag an edge. The clip's speed changes to fill the new length",
              icon: "toolRateStretch" },
            { tool: "slip", action: "slipTool", label: "Slip",
              description: "Drag a clip to change which part of its source plays",
              icon: "toolSlip" },
            { tool: "slide", action: "slideTool", label: "Slide",
              description: "Drag a clip along its track. The clips on either side trim to follow",
              icon: "toolSlide" }
        ]},
        { header: "Track select", items: [
            { tool: "trackSelect", action: "trackSelectTool", label: "Track select forward",
              description: "Click to select every clip from there on. Shift: that track only",
              icon: "toolTrackSelect" },
            { tool: "trackSelectBackward", action: "trackSelectBackwardTool", label: "Track select backward",
              description: "Click to select every clip up to there. Shift: that track only",
              icon: "toolTrackSelectBackward" }
        ]},
        { header: "Navigate", items: [
            { tool: "hand", action: "handTool", label: "Hand",
              description: "Drag to scroll the timeline",
              icon: "toolHand" },
            { tool: "zoom", action: "zoomTool", label: "Zoom",
              description: "Click to zoom in at that point. Alt-click zooms out",
              icon: "toolZoom" }
        ]}
    ]
    readonly property var dropModes: [
        { mode: "overwrite", label: "Overwrite", description: "A drop replaces what it covers", icon: "flipToFront" },
        { mode: "insert", label: "Insert", description: "A drop pushes later clips right (or Ctrl+drag in any mode)", icon: "keyboardTab" },
        { mode: "overlap", label: "Overlap", description: "A drop stacks and cross-fades", icon: "layers" }
    ]
    function findSpecialistTool(toolId) {
        for (let g = 0; g < specialistGroups.length; ++g) {
            const items = specialistGroups[g].items
            for (let i = 0; i < items.length; ++i) {
                if (items[i].tool === toolId) return items[i]
            }
        }
        return null
    }
    function findDropMode(modeId) {
        for (let i = 0; i < dropModes.length; ++i) {
            if (dropModes[i].mode === modeId) return dropModes[i]
        }
        return dropModes[0]
    }
    // Re-read the shortcuts when the keyboard layout changes.
    function shortcut(action) {
        return tools.gestures.keyboardPreset !== "" ? tools.gestures.shortcutFor(action) : ""
    }
    function buildMoreToolsEntries() {
        const entries = []
        const activeTool = tools.gestures.activeTool
        for (let g = 0; g < specialistGroups.length; ++g) {
            if (g > 0) entries.push({ separator: true })
            entries.push({ header: specialistGroups[g].header })
            const items = specialistGroups[g].items
            for (let i = 0; i < items.length; ++i) {
                const t = items[i]
                entries.push({
                    id: t.tool,
                    label: t.label,
                    icon: t.icon,
                    shortcut: tools.shortcut(t.action),
                    tooltip: t.description,
                    checked: activeTool === t.tool
                })
            }
        }
        return entries
    }
    function buildDropModeEntries() {
        const entries = []
        const current = tools.gestures.dropMode
        for (let i = 0; i < dropModes.length; ++i) {
            const m = dropModes[i]
            entries.push({
                id: m.mode,
                label: m.label,
                icon: m.icon,
                tooltip: m.description,
                checked: current === m.mode
            })
        }
        return entries
    }

    ToolButton {
        objectName: "tool_select"
        anchors.verticalCenter: parent.verticalCenter
        label: "Select"
        shortcut: tools.shortcut("selectTool")
        active: tools.gestures.activeTool === "select"
        compact: tools.compact
        iconName: "toolSelect"
        onClicked: tools.gestures.activeTool = "select"
    }
    ToolButton {
        objectName: "tool_cut"
        anchors.verticalCenter: parent.verticalCenter
        label: "Cut"
        shortcut: tools.shortcut("cutTool")
        active: tools.gestures.activeTool === "cut"
        compact: tools.compact
        iconName: "contentCut"
        onClicked: tools.gestures.activeTool = "cut"
    }
    ToolButton {
        id: moreToolsButton
        objectName: "moreToolsButton"
        anchors.verticalCenter: parent.verticalCenter
        readonly property var activeSpecialist: tools.findSpecialistTool(tools.gestures.activeTool)
        label: activeSpecialist ? activeSpecialist.label : "Tools"
        shortcut: activeSpecialist ? tools.shortcut(activeSpecialist.action) : ""
        description: activeSpecialist ? activeSpecialist.description : "Trim, track select, and navigation tools"
        active: activeSpecialist !== null
        compact: tools.compact
        iconName: activeSpecialist ? activeSpecialist.icon : "moreHoriz"
        trailingIconName: "arrowDropDown"
        menuButton: true
        menuExpanded: moreToolsMenu.visible
        onClicked: moreToolsMenu.visible ? moreToolsMenu.close() : moreToolsMenu.openAt(moreToolsButton)
        Keys.onDownPressed: event => {
            if (enabled) moreToolsMenu.openAt(moreToolsButton)
            event.accepted = true
        }
        Ui.ContextMenu {
            id: moreToolsMenu
            objectName: "moreToolsMenu"
            entries: tools.gestures.keyboardPreset !== undefined && tools.gestures.activeTool !== undefined
                ? tools.buildMoreToolsEntries() : []
            onEntryTriggered: id => { tools.gestures.activeTool = id }
        }
    }
    ToolbarDivider { anchors.verticalCenter: parent.verticalCenter }
    ToolButton {
        id: dropModeButton
        objectName: "dropModeButton"
        anchors.verticalCenter: parent.verticalCenter
        readonly property var currentDropMode: tools.findDropMode(tools.gestures.dropMode)
        label: currentDropMode.label
        accessibleName: "Drop mode: " + currentDropMode.label
        description: currentDropMode.description
        compact: tools.compact
        iconName: currentDropMode.icon
        trailingIconName: "arrowDropDown"
        menuButton: true
        menuExpanded: dropModeMenu.visible
        onClicked: dropModeMenu.visible ? dropModeMenu.close() : dropModeMenu.openAt(dropModeButton)
        Keys.onDownPressed: event => {
            if (enabled) dropModeMenu.openAt(dropModeButton)
            event.accepted = true
        }
        Ui.ContextMenu {
            id: dropModeMenu
            objectName: "dropModeMenu"
            entries: tools.gestures.dropMode !== undefined ? tools.buildDropModeEntries() : []
            onEntryTriggered: id => { tools.gestures.dropMode = id }
        }
    }
    ToolbarDivider { anchors.verticalCenter: parent.verticalCenter }
    ToolButton {
        objectName: "snapToggle"
        anchors.verticalCenter: parent.verticalCenter
        label: "Snap"
        shortcut: tools.shortcut("toggleSnap")
        description: "Hold Alt while dragging to bypass"
        active: tools.gestures.snapEnabled
        compact: tools.compact
        iconName: "gridGoldenratio"
        onClicked: tools.gestures.snapEnabled = !tools.gestures.snapEnabled
    }
    SlotItems {
        anchors.verticalCenter: parent.verticalCenter
        slot: "toolbar"
        slotProperties: ({ timeline: tools.timeline, gestures: tools.gestures,
                           viewState: tools.viewState, compact: tools.compact })
    }
}
