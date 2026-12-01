// The panel of a `juce` track instrument. A generic parameter list edits the
// synth's values. "Open editor" shows the synth's own JUCE editor in a separate
// window, one per track. Each slider drag or editor gesture becomes one
// undoable `setTrackInstrument` edit.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Column {
    id: root
    objectName: "juceInstrumentPanel"
    property TimelineModel timeline: null
    property string trackId: ""
    property bool readOnly: false
    // JSON data from the document, controller, or shared JavaScript API.
    property var instrument: ({})
    spacing: Ui.Metrics.sm

    JuceInstrumentEditor {
        id: editor
        objectName: "juceInstrumentEditor"
        timeline: root.timeline
        trackId: root.trackId
        device: root.instrument.device ? String(root.instrument.device) : ""
        instrumentState: root.instrument.state ? String(root.instrument.state) : ""
        readOnly: root.readOnly
        visible: false
        onStateCommitted: state => {
            if (!root.timeline || root.trackId === "" || root.readOnly) return
            const next = Object.assign({}, root.instrument)
            next.state = state
            root.timeline.applyEdit("setTrackInstrument", { trackId: root.trackId, instrument: next })
        }
    }

    Ui.EditorButton {
        objectName: "juceEditorWindowButton"
        visible: editor.ready && editor.hasEditor
        density: Ui.EditorButton.Compact
        iconName: editor.windowOpen ? "close" : "openInNew"
        text: editor.windowOpen ? qsTr("Close editor") : qsTr("Open editor")
        description: qsTr("Show the instrument's own controls in a separate window")
        onClicked: {
            if (editor.windowOpen) {
                editor.closeEditor()
            } else {
                const name = root.instrument.device ? String(root.instrument.device) : ""
                editor.openEditor(name)
            }
        }
    }

    Ui.Text {
        objectName: "juceInstrumentError"
        visible: editor.error !== ""
        width: parent.width
        text: qsTr("This instrument could not load: %1").arg(editor.error)
        role: Ui.Typography.SansCaption
        tone: Ui.Text.Secondary
        wrapMode: Text.WordWrap
    }

    ListView {
        id: list
        objectName: "juceParameterList"
        visible: editor.ready
        width: parent.width
        height: Math.min(contentHeight, Ui.Metrics.xxxl * 8)
        clip: true
        model: editor.parameters
        reuseItems: true
        boundsBehavior: Flickable.StopAtBounds
        delegate: RowLayout {
            id: row
            required property string name
            required property real value
            required property string text
            required property int steps
            required property int parameterIndex
            property real startValue: 0
            width: ListView.view.width
            spacing: Ui.Metrics.sm
            Ui.Text {
                Layout.preferredWidth: Ui.Metrics.xxxl * 3
                text: row.name
                role: Ui.Typography.SansCaption
                elide: Text.ElideRight
            }
            Ui.Slider {
                objectName: "juceParameter-" + row.parameterIndex
                Layout.fillWidth: true
                density: Ui.EditorButton.Compact
                enabled: !root.readOnly
                from: 0
                to: 1
                stepSize: row.steps > 1 ? 1 / (row.steps - 1) : 0
                value: row.value
                accessibleName: row.name
                onEditStarted: { row.startValue = row.value; editor.beginEdit(row.parameterIndex) }
                onValuePreviewed: v => editor.setParameter(row.parameterIndex, v)
                onValueCommitted: v => { editor.setParameter(row.parameterIndex, v); editor.endEdit(row.parameterIndex) }
                onEditCanceled: { editor.setParameter(row.parameterIndex, row.startValue); editor.endEdit(row.parameterIndex) }
            }
            Ui.Text {
                Layout.preferredWidth: Ui.Metrics.xxxl * 2
                text: row.text
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                horizontalAlignment: Text.AlignRight
                elide: Text.ElideLeft
            }
        }
    }
}
