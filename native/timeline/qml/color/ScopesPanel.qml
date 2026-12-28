// nt-panel: slot=bottom id=scopes order=90 title="Scopes"
// Waveform, RGB parade, vectorscope and histogram of the graded frame at the playhead. The panel
// only asks for frames while it is shown.
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "scopesPanel"
    implicitWidth: 480
    implicitHeight: 280
    color: Ui.Theme.surfaceCanvas
    function editorAbove() {
        let item = parent;
        while (item) {
            if (item.timeline !== undefined && item.clock !== undefined)
                return item;
            item = item.parent;
        }
        return null;
    }
    property var editor: null
    Component.onCompleted: Qt.callLater(() => editor = editorAbove())
    onParentChanged: Qt.callLater(() => editor = editorAbove())
    readonly property var kinds: [
        {
            id: "waveform",
            label: "Waveform"
        },
        {
            id: "parade",
            label: "Parade"
        },
        {
            id: "vectorscope",
            label: "Vectorscope"
        },
        {
            id: "histogram",
            label: "Histogram"
        }
    ]
    property var shown: {
        const saved = ClipEffectsUi.folds["scopes.shown"];
        return saved && typeof saved !== "string" && typeof saved.length === "number" && saved.length > 0
            ? Array.from(saved) : kinds.map(kind => kind.id);
    }
    function toggle(id) {
        const next = kinds.map(kind => kind.id).filter(item => item === id ? !shown.includes(item) : shown.includes(item));
        if (next.length === 0)
            return;
        shown = next;
        ClipEffectsUi.setFold("scopes.shown", next);
    }
    ScopesController {
        id: scopes
        objectName: "scopesController"
        capture: root.editor ? root.editor.frameCapture : null
        clock: root.editor ? root.editor.clock : null
        active: root.visible && root.width > 0 && root.height > 0
        scopes: root.shown
    }
    // One toggle for each scope. The toggles wrap to a second line in a narrow dock, so no label is cut.
    Flow {
        id: toolbar
        x: Ui.Metrics.md
        y: Ui.Metrics.xs
        width: Math.max(0, parent.width - 2 * Ui.Metrics.md)
        spacing: Ui.Metrics.xs
        Repeater {
            model: root.kinds
            delegate: Ui.EditorButton {
                required property var modelData
                readonly property bool lastShown: checked && root.shown.length === 1
                objectName: "scopesShow_" + modelData.id
                text: modelData.label
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Flat
                checkable: true
                checked: root.shown.includes(modelData.id)
                active: checked
                textTone: checked ? Ui.Text.Primary : Ui.Text.Secondary
                accessibleName: (checked ? "Hide the " : "Show the ") + modelData.label.toLowerCase()
                // The panel always shows one scope, so the last one shown stays on.
                description: lastShown ? "One scope stays shown." : ""
                onClicked: root.toggle(modelData.id)
            }
        }
    }
    Ui.Banner {
        id: errorBanner
        objectName: "scopesError"
        x: Ui.Metrics.md
        anchors.top: toolbar.bottom
        anchors.topMargin: Ui.Metrics.xs
        width: toolbar.width
        visible: scopes.error !== ""
        status: Ui.Status.Error
        message: scopes.error
    }
    ScopeGrid {
        objectName: "scopesGrid"
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: errorBanner.visible ? errorBanner.bottom : toolbar.bottom
        anchors.bottom: parent.bottom
        anchors.margins: Ui.Metrics.xs
        anchors.leftMargin: Ui.Metrics.md
        anchors.rightMargin: Ui.Metrics.md
        anchors.bottomMargin: Ui.Metrics.md
        shown: root.shown
        controller: scopes
    }
}
