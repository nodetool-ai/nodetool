// Mirrors ui_primitives/SaveStatus.tsx and StatusBar.tsx SaveState: a dot
// for the save state of a server timeline. Saving shows a spinner. Hovering
// shows the status text in a tooltip without shifting the document bar.
// `autosave` is the AutosaveController (null for a local file: nothing is shown).
//   dirty   warning dot  "Unsaved changes"
//   saving  spinner      "Saving…"
//   saved   success dot  "Saved"
//   error   error dot    "Not saved" (a conflict, or a failed save)
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Item {
    id: status
    objectName: "saveStatus"
    property QtObject autosave: null
    property bool manualSaved: false
    // Kept for caller compatibility; only the dot/spinner indicator is shown.
    property bool compact: false

    readonly property string state: autosave === null ? (manualSaved ? "saved" : "idle")
        : autosave.saving ? "saving"
        : (autosave.conflict || autosave.lastError !== "") ? "error"
        : autosave.dirty ? "dirty" : "saved"
    readonly property string label: ({ dirty: "Unsaved changes", saving: "Saving…", saved: "Saved",
                                       error: "Not saved", idle: "" })[state]

    visible: state !== "idle"
    // Constant box size across dot and spinner states so the title bar never jumps.
    implicitWidth: Ui.Metrics.iconXs
    implicitHeight: Ui.Metrics.iconXs
    width: implicitWidth
    height: implicitHeight
    Accessible.role: Accessible.StaticText
    Accessible.name: label

    HoverHandler { id: statusHover }
    Ui.Tooltip {
        objectName: "saveTooltip"
        trigger: status
        visible: statusHover.hovered && status.label !== ""
        text: status.label
    }

    Rectangle {
        objectName: "saveDot"
        visible: status.state !== "saving"
        anchors.centerIn: parent
        width: Ui.Metrics.md
        height: Ui.Metrics.md
        radius: Ui.Metrics.radiusPill
        color: status.state === "dirty" ? Ui.Theme.statusWarning : status.state === "error" ? Ui.Theme.statusError : Ui.Theme.statusSuccess
    }
    Ui.BusyIndicator {
        objectName: "saveSpinner"
        visible: status.state === "saving"
        anchors.fill: parent
        running: visible
        accessibleName: "Saving timeline"
    }
}
