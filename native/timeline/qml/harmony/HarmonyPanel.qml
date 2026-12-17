pragma ComponentBehavior: Bound
// nt-panel: slot=bottom id=harmony order=109 title="Harmony"
// Chord comping, the arpeggiator and scale snapping for the selected midi clip,
// and the editor for the selected chord (web daw/harmony/HarmonyPanel.tsx with
// ChordEditor, CompBrowser, ProgressionBrowser and ScaleStrip). Every change is
// one chord or harmony edit through HarmonyEditor, so it is one undo step.
// UI thread only.
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineHarmonyPanel"
    clip: true
    readonly property Item editor: {
        var at = parent
        while (at && at.timeline === undefined) at = at.parent
        return at
    }
    readonly property TimelineModel timeline: editor ? editor.timeline : null
    property ClipGestureController gestures: null
    function attach() { gestures = editor ? Context.itemNamed(editor, "clipGestures") : null }
    Component.onCompleted: Qt.callLater(attach)
    onEditorChanged: Qt.callLater(attach)
    readonly property alias harmony: harmonyModel

    HarmonyEditor {
        id: harmonyModel
        objectName: "harmonyEditor"
        // A hidden panel follows no edits (perf budgets count its listeners).
        timeline: panel.visible ? panel.timeline : null
        gestures: panel.visible ? panel.gestures : null
    }
    readonly property bool hasClip: harmonyModel.clipId !== ""
    readonly property bool chordMode: harmonyModel.input === "chords"
    readonly property bool comp: harmonyModel.style === "comp"

    // A titled block of the panel.
    component Section: ColumnLayout {
        property alias title: heading.text
        Layout.fillWidth: true
        spacing: Ui.Metrics.sm
        Ui.Text { id: heading; role: Ui.Typography.SansLabel }
    }

    Ui.ScrollArea {
        anchors.fill: parent
        ColumnLayout {
            width: parent.width
            spacing: Ui.Metrics.lg

            Ui.PanelHeader {
                Layout.fillWidth: true
                Layout.leftMargin: Ui.Metrics.md
                Layout.rightMargin: Ui.Metrics.md
                text: !panel.hasClip ? "Harmony" : panel.comp ? "Chord comping" : harmonyModel.style === "arp" ? "Arpeggiator" : "Harmony"
            }

            // The selected chord of a chord lane.
            Section {
                objectName: "harmonyChordEditor"
                visible: harmonyModel.hasChord
                Layout.leftMargin: Ui.Metrics.md
                Layout.rightMargin: Ui.Metrics.md
                title: "Chord " + harmonyModel.chordLabel
                Flow {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Repeater {
                        model: harmonyModel.pitches
                        delegate: Ui.EditorButton {
                            required property int value
                            required property string name
                            objectName: "harmonyRoot-" + value
                            density: Ui.EditorButton.Compact
                            text: name
                            highlighted: harmonyModel.chordRoot === value
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.setChordRoot(value)
                        }
                    }
                }
                Flow {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.xs
                    Repeater {
                        model: harmonyModel.qualities
                        delegate: Ui.EditorButton {
                            required property string id
                            required property string name
                            objectName: "harmonyQuality-" + id
                            density: Ui.EditorButton.Compact
                            text: name
                            highlighted: harmonyModel.chordQuality === id
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.setChordQuality(id)
                        }
                    }
                }
                RowLayout {
                    spacing: Ui.Metrics.xs
                    Ui.Text { text: "Inversion"; role: Ui.Typography.SansCaption }
                    Repeater {
                        model: harmonyModel.chordToneCount
                        delegate: Ui.EditorButton {
                            required property int index
                            objectName: "harmonyInversion-" + index
                            density: Ui.EditorButton.Compact
                            text: index === 0 ? "Root" : String(index)
                            highlighted: harmonyModel.chordInversion === index
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.setChordInversion(index)
                        }
                    }
                    Item { Layout.fillWidth: true }
                    Ui.EditorButton {
                        objectName: "harmonyTransposeDown"
                        density: Ui.EditorButton.Compact
                        text: "−1"
                        accessibleName: "Transpose chords down a semitone"
                        enabled: harmonyModel.editable
                        onClicked: harmonyModel.transposeChords(-1)
                    }
                    Ui.EditorButton {
                        objectName: "harmonyTransposeUp"
                        density: Ui.EditorButton.Compact
                        text: "+1"
                        accessibleName: "Transpose chords up a semitone"
                        enabled: harmonyModel.editable
                        onClicked: harmonyModel.transposeChords(1)
                    }
                    Ui.EditorButton {
                        objectName: "harmonyDeleteChord"
                        density: Ui.EditorButton.Compact
                        variant: Ui.EditorButton.Destructive
                        text: "Delete"
                        enabled: harmonyModel.editable
                        onClicked: harmonyModel.deleteChord()
                    }
                }
            }

            Ui.EmptyState {
                objectName: "harmonyEmpty"
                visible: !panel.hasClip
                Layout.fillWidth: true
                title: "No MIDI clip selected"
                message: harmonyModel.firstMidiClipId !== "" ? "Select a MIDI clip to arpeggiate it or comp it over the chord track."
                                                      : "Add a MIDI clip to arpeggiate it or comp it over the chord track."
                actionText: harmonyModel.firstMidiClipId !== "" ? "Edit the first MIDI clip" : ""
                onActionTriggered: if (panel.gestures) panel.gestures.selection = [harmonyModel.firstMidiClipId]
            }

            ColumnLayout {
                objectName: "harmonyClipEditor"
                visible: panel.hasClip
                Layout.fillWidth: true
                Layout.leftMargin: Ui.Metrics.md
                Layout.rightMargin: Ui.Metrics.md
                spacing: Ui.Metrics.lg

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    Ui.SegmentedControl {
                        objectName: "harmonyStyle"
                        variant: Ui.SegmentedControl.Tray
                        accessibleName: "Harmony style"
                        optionNamePrefix: "harmonyStyle-"
                        options: [{label: "Off", value: "off"}, {label: "Arp", value: "arp"}, {label: "Comp", value: "comp"}]
                        value: harmonyModel.style
                        enabled: harmonyModel.editable
                        onValueCommitted: value => harmonyModel.setText("style", value)
                    }
                    Ui.StatusDot { objectName: "harmonyActive"; active: harmonyModel.active }
                    Ui.Text {
                        objectName: "harmonyStatus"
                        Layout.fillWidth: true
                        elide: Text.ElideRight
                        tone: Ui.Text.Secondary
                        text: harmonyModel.clipName + " · " + harmonyModel.status
                    }
                }

                Section {
                    title: "1  Notes"
                    RowLayout {
                        spacing: Ui.Metrics.sm
                        Ui.SegmentedControl {
                            objectName: "harmonyInput"
                            accessibleName: "Notes to play"
                            optionNamePrefix: "harmonyInput-"
                            options: [{label: "Chord track", value: "chords"}, {label: "Clip notes", value: "notes"}]
                            value: harmonyModel.input
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setText("input", value)
                        }
                        Repeater {
                            model: panel.chordMode && harmonyModel.chordTracks.count > 1 ? harmonyModel.chordTracks : null
                            delegate: Ui.EditorButton {
                                required property string trackId
                                required property string name
                                objectName: "harmonyChordTrack-" + trackId
                                density: Ui.EditorButton.Compact
                                text: name
                                highlighted: harmonyModel.chordTrackId === trackId
                                enabled: harmonyModel.editable
                                onClicked: harmonyModel.setText("chordTrackId", trackId)
                            }
                        }
                        Ui.EditorButton {
                            objectName: "harmonyOctaveDown"
                            visible: panel.chordMode
                            density: Ui.EditorButton.Compact
                            text: "−"
                            accessibleName: "Lower octave"
                            enabled: harmonyModel.editable && harmonyModel.octave > 0
                            onClicked: harmonyModel.setNumber("octave", harmonyModel.octave - 1)
                        }
                        Ui.Text { visible: panel.chordMode; text: "Oct " + harmonyModel.octave }
                        Ui.EditorButton {
                            objectName: "harmonyOctaveUp"
                            visible: panel.chordMode
                            density: Ui.EditorButton.Compact
                            text: "+"
                            accessibleName: "Raise octave"
                            enabled: harmonyModel.editable && harmonyModel.octave < 7
                            onClicked: harmonyModel.setNumber("octave", harmonyModel.octave + 1)
                        }
                        Ui.EditorButton {
                            objectName: "harmonyProgressions"
                            visible: panel.chordMode && harmonyModel.hasChordTrack
                            density: Ui.EditorButton.Compact
                            text: "Progressions…"
                            enabled: harmonyModel.editable
                            onClicked: progressionDialog.open()
                        }
                        Ui.EditorButton {
                            objectName: "harmonyAddChordTrack"
                            visible: panel.chordMode && !harmonyModel.hasChordTrack
                            density: Ui.EditorButton.Compact
                            text: "Add chord track"
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.addChordTrack()
                        }
                    }
                    Ui.Text {
                        objectName: "harmonyPool"
                        Layout.fillWidth: true
                        wrapMode: Text.Wrap
                        tone: harmonyModel.pool === "" ? Ui.Text.Secondary : Ui.Text.Primary
                        text: harmonyModel.pool !== "" ? harmonyModel.pool
                              : panel.chordMode ? "No chords under the clip. Click the chord lane to add one, or load a progression."
                                                : "The clip has no notes."
                    }
                    RowLayout {
                        spacing: Ui.Metrics.sm
                        Ui.EditorButton {
                            objectName: "harmonyDetect"
                            density: Ui.EditorButton.Compact
                            text: "Detect chords from the notes"
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.detectChords("bar")
                        }
                        Ui.EditorButton {
                            objectName: "harmonyFitNotes"
                            density: Ui.EditorButton.Compact
                            text: "Fit notes to chords"
                            enabled: harmonyModel.editable && harmonyModel.hasChordTrack
                            onClicked: harmonyModel.fitNotes("scale")
                        }
                    }
                }

                Section {
                    objectName: "harmonyPattern"
                    visible: harmonyModel.style !== "off"
                    title: "2  Pattern"
                    RowLayout {
                        visible: panel.comp
                        spacing: Ui.Metrics.sm
                        Ui.EditorButton {
                            objectName: "harmonyCompPrevious"
                            density: Ui.EditorButton.Compact
                            text: "‹"
                            accessibleName: "Previous comp pattern"
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.stepComp(-1)
                        }
                        Ui.EditorButton {
                            objectName: "harmonyCompBrowse"
                            density: Ui.EditorButton.Compact
                            text: harmonyModel.compName
                            accessibleName: "Browse comp patterns"
                            enabled: harmonyModel.editable
                            onClicked: compDialog.open()
                        }
                        Ui.EditorButton {
                            objectName: "harmonyCompNext"
                            density: Ui.EditorButton.Compact
                            text: "›"
                            accessibleName: "Next comp pattern"
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.stepComp(1)
                        }
                    }
                    RowLayout {
                        visible: !panel.comp
                        spacing: Ui.Metrics.sm
                        Ui.Select {
                            objectName: "harmonyOrder"
                            accessibleName: "Arpeggiator order"
                            density: Ui.EditorButton.Compact
                            options: [{label: "↑ Up", value: "up"}, {label: "↓ Down", value: "down"}, {label: "↕ Up and down", value: "updown"},
                                      {label: "As played", value: "played"}, {label: "Random", value: "random"}]
                            value: harmonyModel.order
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setText("order", value)
                        }
                        Ui.Select {
                            objectName: "harmonyOctaves"
                            accessibleName: "Arpeggiator octaves"
                            density: Ui.EditorButton.Compact
                            options: [{label: "1 octave", value: 1}, {label: "2 octaves", value: 2}, {label: "3 octaves", value: 3}]
                            value: harmonyModel.octaves
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setNumber("octaves", value)
                        }
                        Ui.EditorButton {
                            visible: harmonyModel.order === "random"
                            density: Ui.EditorButton.Compact
                            text: "New seed (" + harmonyModel.seed + ")"
                            enabled: harmonyModel.editable
                            onClicked: harmonyModel.setNumber("seed", harmonyModel.seed + 1)
                        }
                        Ui.Text {
                            tone: Ui.Text.Secondary
                            text: panel.chordMode ? "Restarts on each chord" : "Follows the held notes"
                        }
                    }
                    // The 16 steps: chord, numbers, voice rows (comp) or play (arp), hold and accent.
                    ColumnLayout {
                        objectName: "harmonySteps"
                        Layout.fillWidth: true
                        spacing: Ui.Metrics.micro
                        StepRow {
                            visible: panel.chordMode
                            label: "Chord"
                            Repeater {
                                model: harmonyModel.steps
                                delegate: Ui.Text {
                                    required property string chord
                                    Layout.fillWidth: true
                                    Layout.preferredWidth: Ui.Metrics.compact
                                    role: Ui.Typography.MonoCaption
                                    elide: Text.ElideRight
                                    text: chord
                                }
                            }
                        }
                        StepRow {
                            label: ""
                            Repeater {
                                model: harmonyModel.steps
                                delegate: Ui.Text {
                                    required property int step
                                    Layout.fillWidth: true
                                    Layout.preferredWidth: Ui.Metrics.compact
                                    horizontalAlignment: Text.AlignHCenter
                                    role: Ui.Typography.MonoCaption
                                    tone: Ui.Text.Secondary
                                    text: step % 4 === 0 ? String(step / 4 + 1) : "\u00b7"
                                }
                            }
                        }
                        Repeater {
                            // Top, mid, low and bass voices of a comp step.
                            model: panel.comp ? [8, 4, 2, 1] : []
                            delegate: StepRow {
                                id: voice
                                required property int modelData
                                label: modelData === 8 ? "Top" : modelData === 4 ? "Mid" : modelData === 2 ? "Low" : "Bass"
                                Repeater {
                                    model: harmonyModel.steps
                                    delegate: Ui.EditorButton {
                                        required property int step
                                        required property int comp
                                        required property int held
                                        required property bool tied
                                        readonly property bool strike: !tied && (comp & voice.modelData) !== 0
                                        readonly property bool hold: tied && (held & voice.modelData) !== 0
                                        objectName: "harmonyVoice-" + voice.modelData + "-" + step
                                        Layout.fillWidth: true
                                        Layout.preferredWidth: Ui.Metrics.compact
                                        density: Ui.EditorButton.Compact
                                        text: strike ? "\u25cf" : hold ? "\u2014" : ""
                                        highlighted: strike
                                        accessibleName: voice.label + " step " + (step + 1)
                                        enabled: harmonyModel.editable
                                        onClicked: harmonyModel.toggleVoice(step, voice.modelData)
                                    }
                                }
                            }
                        }
                        StepRow {
                            label: panel.comp ? "Hold" : "Play"
                            Repeater {
                                model: harmonyModel.steps
                                delegate: StepToggle {
                                    required property bool hit
                                    required property bool tied
                                    lane: panel.comp ? "ties" : "hits"
                                    on: panel.comp ? tied : hit
                                }
                            }
                        }
                        StepRow {
                            label: "Accent"
                            Repeater {
                                model: harmonyModel.steps
                                delegate: StepToggle {
                                    required property bool accent
                                    lane: "accents"
                                    on: accent
                                }
                            }
                        }
                    }
                }

                Section {
                    objectName: "harmonyFeel"
                    visible: harmonyModel.style !== "off"
                    title: "3  Feel"
                    GridLayout {
                        columns: 2
                        columnSpacing: Ui.Metrics.md
                        rowSpacing: Ui.Metrics.sm
                        Ui.Text { text: "Rate" }
                        Ui.Select {
                            objectName: "harmonyRate"
                            accessibleName: "Step rate"
                            density: Ui.EditorButton.Compact
                            options: [{label: "1/4", value: 1}, {label: "1/8 dotted", value: 0.75}, {label: "1/8", value: 0.5},
                                      {label: "1/8 triplet", value: 1 / 3}, {label: "1/16 dotted", value: 0.375}, {label: "1/16", value: 0.25},
                                      {label: "1/16 triplet", value: 1 / 6}, {label: "1/32", value: 0.125}]
                            value: harmonyModel.rate
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setNumber("rate", value)
                        }
                        Ui.Text { text: "Gate " + Math.round(harmonyModel.gate * 100) + "%" }
                        Ui.Slider {
                            objectName: "harmonyGate"
                            Layout.fillWidth: true
                            accessibleName: "Gate"
                            from: 0.05
                            to: 0.95
                            value: harmonyModel.gate
                            resetValue: 0.65
                            resetOnDoubleTap: true
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setNumber("gate", value)
                        }
                        Ui.Text { visible: panel.comp; text: harmonyModel.strumMs > 0 ? "Strum " + Math.round(harmonyModel.strumMs) + " ms" : "Strum off" }
                        Ui.Slider {
                            objectName: "harmonyStrum"
                            visible: panel.comp
                            Layout.fillWidth: true
                            accessibleName: "Strum"
                            from: 0
                            to: 60
                            stepSize: 1
                            value: harmonyModel.strumMs
                            resetValue: 0
                            resetOnDoubleTap: true
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setNumber("strumMs", value)
                        }
                        Ui.Text { visible: panel.comp; text: "Stroke" }
                        Ui.SegmentedControl {
                            objectName: "harmonyStroke"
                            visible: panel.comp
                            accessibleName: "Strum direction"
                            optionNamePrefix: "harmonyStroke-"
                            options: [{label: "↑", value: "up"}, {label: "↓", value: "down"}, {label: "↕", value: "alt"}]
                            value: harmonyModel.strumDirection
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setText("strumDirection", value)
                        }
                        Ui.Text { visible: panel.comp; text: "Voicing" }
                        Ui.SegmentedControl {
                            objectName: "harmonyVoicing"
                            visible: panel.comp
                            accessibleName: "Comp voicing"
                            optionNamePrefix: "harmonyVoicing-"
                            options: [{label: "Close", value: "close"}, {label: "Drop 2", value: "drop2"},
                                      {label: "Drop 2+4", value: "drop24"}, {label: "Open", value: "open"}]
                            value: harmonyModel.voicing
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setText("voicing", value)
                        }
                    }
                }

                Section {
                    objectName: "harmonyScale"
                    title: "Scale"
                    RowLayout {
                        spacing: Ui.Metrics.sm
                        Ui.SegmentedControl {
                            objectName: "harmonyScaleMode"
                            accessibleName: "Scale snap"
                            optionNamePrefix: "harmonyScaleMode-"
                            options: [{label: "Off", value: "off"}, {label: "Key", value: "key"}, {label: "Chords", value: "chords"}]
                            value: harmonyModel.scale
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setText("scale", value)
                        }
                        Ui.Select {
                            objectName: "harmonyScaleKey"
                            visible: harmonyModel.scale !== "off"
                            accessibleName: "Scale key"
                            density: Ui.EditorButton.Compact
                            options: ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"].map((label, i) => ({label: label, value: i}))
                            value: harmonyModel.scaleKey
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setNumber("scaleKey", value)
                        }
                        Ui.Select {
                            objectName: "harmonyScaleType"
                            visible: harmonyModel.scale !== "off"
                            accessibleName: harmonyModel.scale === "chords" ? "Home scale" : "Scale"
                            density: Ui.EditorButton.Compact
                            options: [["auto", "Auto"], ["major", "Major"], ["minor", "Minor"], ["dorian", "Dorian"], ["mixolydian", "Mixolydian"],
                                      ["phrygian", "Phrygian"], ["lydian", "Lydian"], ["locrian", "Locrian"], ["harmMinor", "Harmonic minor"],
                                      ["melMinor", "Melodic minor"], ["phrygDom", "Phrygian dominant"], ["lydDom", "Lydian dominant"],
                                      ["locrian2", "Locrian ♮2"], ["altered", "Altered"], ["wholeTone", "Whole tone"],
                                      ["dimHW", "Diminished half-whole"], ["dimWH", "Diminished whole-half"], ["majPent", "Major pentatonic"],
                                      ["minPent", "Minor pentatonic"], ["blues", "Blues"]].map(row => ({label: row[1], value: row[0]}))
                            value: harmonyModel.scaleType
                            enabled: harmonyModel.editable
                            onValueCommitted: value => harmonyModel.setText("scaleType", value)
                        }
                    }
                }
            }
        }
    }

    // One step button of a lane: hits, ties or accents.
    component StepToggle: Ui.EditorButton {
        required property int step
        property string lane: ""
        property bool on: false
        objectName: "harmonyStep-" + lane + "-" + step
        Layout.fillWidth: true
        Layout.preferredWidth: Ui.Metrics.compact
        density: Ui.EditorButton.Compact
        text: on ? "●" : ""
        highlighted: on
        accessibleName: lane + " step " + (step + 1)
        enabled: harmonyModel.editable
        onClicked: harmonyModel.toggleLane(lane, step)
    }

    // A labelled row of the step grid. Its children are the 16 cells.
    component StepRow: RowLayout {
        property alias label: rowLabel.text
        default property alias cells: cellRow.data
        Layout.fillWidth: true
        spacing: Ui.Metrics.micro
        Ui.Text {
            id: rowLabel
            Layout.preferredWidth: Ui.Metrics.xxxl + Ui.Metrics.md
            role: Ui.Typography.SansCaption
        }
        RowLayout {
            id: cellRow
            Layout.fillWidth: true
            spacing: Ui.Metrics.micro
        }
    }

    Ui.Dialog {
        id: progressionDialog
        objectName: "harmonyProgressionDialog"
        title: "Progressions"
        width: Math.min(Ui.Metrics.dialogWidth, panel.width)
        returnFocusTo: panel
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.sm
            RowLayout {
                spacing: Ui.Metrics.sm
                Ui.Text { text: "Key" }
                Ui.Select {
                    objectName: "harmonyProgressionKey"
                    accessibleName: "Progression key"
                    density: Ui.EditorButton.Compact
                    options: ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"].map((label, i) => ({label: label, value: i}))
                    value: harmonyModel.progressionKey
                    onValueCommitted: value => harmonyModel.progressionKey = value
                }
                Ui.Text { tone: Ui.Text.Secondary; text: "Fills the chords under the clip, in whole bars." }
            }
            ListView {
                objectName: "harmonyProgressionList"
                Layout.fillWidth: true
                Layout.preferredHeight: Ui.Metrics.dialogWidth / 2
                clip: true
                model: harmonyModel.progressions
                delegate: Ui.ListRow {
                    required property int index
                    required property string name
                    required property string numerals
                    objectName: "harmonyProgression-" + index
                    width: ListView.view.width
                    text: name + "  " + numerals
                    active: harmonyModel.progressionIndex === index
                    onClicked: { harmonyModel.loadProgression(index); progressionDialog.close() }
                }
            }
        }
    }

    Ui.Dialog {
        id: compDialog
        objectName: "harmonyCompDialog"
        title: "Comp patterns"
        width: Math.min(Ui.Metrics.dialogWidth, panel.width)
        returnFocusTo: panel
        contentItem: ListView {
            objectName: "harmonyCompList"
            implicitHeight: Ui.Metrics.dialogWidth / 2
            clip: true
            model: harmonyModel.compLibrary
            section.property: "family"
            section.delegate: Ui.Text {
                required property string section
                width: ListView.view.width
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                text: section
            }
            delegate: Ui.ListRow {
                required property int index
                required property string name
                objectName: "harmonyComp-" + index
                width: ListView.view.width
                text: name
                active: harmonyModel.compIndex === index
                onClicked: { harmonyModel.loadComp(index); compDialog.close() }
            }
        }
    }
}
