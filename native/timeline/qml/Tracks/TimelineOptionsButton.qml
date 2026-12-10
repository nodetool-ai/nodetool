pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

ToolButton {
    id: button
    required property ClipGestureController gestures
    property bool followPlayhead: true
    signal followPlayheadToggled()
    signal shortcutsRequested()

    objectName: "timelineOptionsButton"
    iconName: "tune"
    label: "Options"
    description: "Editing modes, view toggles, and shortcuts"
    active: false
    trailingIconName: "arrowDropDown"
    menuButton: true
    menuExpanded: optionsMenu.visible
    onClicked: optionsMenu.visible ? optionsMenu.close() : optionsMenu.openAt(button)
    Keys.onDownPressed: event => {
        if (enabled) optionsMenu.openAt(button)
        event.accepted = true
    }

    function toggleMixer(): void {
        // In the docked editor the mixer is a tab, so the option brings that tab forward.
        let at = button.parent
        while (at && at.dockStore === undefined) at = at.parent
        if (at && at.dockStore && typeof at.dockStore.dispatch === "function") {
            at.dockStore.dispatch({ type: "reveal", panelId: "mixer" })
        } else {
            AutomationUIState.mixerOpen = !AutomationUIState.mixerOpen
        }
    }

    Ui.ContextMenu {
        id: optionsMenu
        objectName: "timelineOptionsMenu"
        entries: [
            { header: "Editing" },
            { id: "ripple", label: "Ripple edit mode", icon: "swapHoriz",
              tooltip: "Trims and deletes close the gap",
              checked: button.gestures.rippleMode },
            { id: "linked", label: "Linked selection", icon: "link",
              tooltip: "Video and its audio move together",
              checked: button.gestures.linkedSelection },
            { id: "follow", label: "Follow playhead", icon: "myLocation",
              tooltip: "The tracks scroll to keep the playhead in view during playback",
              checked: button.followPlayhead },
            { separator: true },
            { header: "View" },
            { id: "automation", label: "Show automation", icon: "automationCurve",
              checked: AutomationUIState.showAutomation },
            { id: "mixer", label: "Mixer", icon: "graphicEq",
              checked: AutomationUIState.mixerOpen },
            { id: "zoomSelection", label: "Zoom to selection", icon: "centerFocusStrong",
              enabled: button.gestures.selection.length > 0,
              reason: button.gestures.selection.length > 0 ? "" : "Select a clip to frame it in the timeline" },
            { separator: true },
            { id: "shortcuts", label: "Keyboard shortcuts…", icon: "helpOutline", shortcut: "?" }
        ]
        onEntryTriggered: id => {
            if (id === "ripple") button.gestures.rippleMode = !button.gestures.rippleMode
            else if (id === "linked") button.gestures.linkedSelection = !button.gestures.linkedSelection
            else if (id === "follow") button.followPlayheadToggled()
            else if (id === "automation") AutomationUIState.showAutomation = !AutomationUIState.showAutomation
            else if (id === "mixer") button.toggleMixer()
            else if (id === "zoomSelection") button.gestures.runAction("zoomSelection")
            else if (id === "shortcuts") button.shortcutsRequested()
        }
    }
}
