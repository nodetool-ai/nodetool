// nt-panel: slot=right id=assistantReview order=91 title="Assistant Review"
// The Assistant's proposed edits (issue #8146): flagged edits first, then routine groups the person
// can keep in one click. The focused edit plays before and after in a loop; hold B for before.
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.TimelinePlayer
import "../assets/AssetContext.js" as Context
import NodeTool.UiPrimitives as Ui

FocusScope {
    id: panel
    objectName: "assistantReviewPanel"
    property Item editor: null
    readonly property TimelineModel timeline: editor ? editor.timeline : null
    readonly property PlaybackClock editorClock: editor ? editor.clock : null
    readonly property AssistantReview review: timeline ? AssistantReviewRegistry.forTimeline(timeline) : null
    readonly property bool hasFocus: !!review && review.focusedId !== ""
    readonly property bool staged: !!review && review.editMode === "staged"
    property bool showingBefore: false

    Component.onCompleted: Qt.callLater(() => { panel.editor = Context.editorFor(panel) })
    onReviewChanged: if (review) review.setPreview(preview)
    Component.onDestruction: if (review) review.setPreview(null)

    function step(delta) { if (review) review.step(delta) }
    function holdBefore(before) {
        if (!hasFocus || showingBefore === before) return
        showingBefore = before
        review.showBefore(before)
        if (preview.ready && !preview.previewClock.playing) preview.togglePlay()
    }
    function play() {
        if (!hasFocus) return
        if (preview.ready && preview.previewClock.playing) { preview.togglePlay(); return }
        review.showBefore(showingBefore)
        preview.togglePlay()
    }

    CandidatePreview {
        id: preview
        objectName: "assistantReviewPreview"
        timeline: panel.timeline
        audioMode: "system"
    }
    FrameAnimation { running: panel.visible && preview.previewClock.playing; onTriggered: preview.previewClock.tick() }
    Connections {
        target: panel.review
        function onFocusRequested(timeMs) { if (panel.editorClock) panel.editorClock.seek(timeMs) }
        function onFocusedIdChanged() {
            preview.close()
            panel.showingBefore = false
        }
    }

    Keys.onPressed: event => {
        if (event.isAutoRepeat) { event.accepted = event.key === Qt.Key_B; return }
        if (event.key === Qt.Key_Right) { panel.step(1); event.accepted = true }
        else if (event.key === Qt.Key_Left) { panel.step(-1); event.accepted = true }
        else if (event.key === Qt.Key_B) { panel.holdBefore(true); event.accepted = true }
    }
    Keys.onReleased: event => {
        if (event.key === Qt.Key_B && !event.isAutoRepeat) { panel.holdBefore(false); event.accepted = true }
    }

    Rectangle { anchors.fill: parent; color: Ui.Theme.surfaceCanvas }
    MouseArea { anchors.fill: parent; onPressed: mouse => { panel.forceActiveFocus(); mouse.accepted = false } }

    component EditRow: Ui.ListRow {
        id: row
        required property string editId
        required property string summary
        required property string state
        objectName: "assistantReviewEdit_" + editId
        Layout.fillWidth: true
        active: !!panel.review && editId === panel.review.focusedId
        text: summary + (state === "stale" ? qsTr(" (no longer applies)") : state === "revising" ? qsTr(" (being revised)")
            : state === "kept" ? qsTr(" (kept)") : state === "rejected" ? qsTr(" (rejected)") : "")
        onClicked: { panel.review.focus(row.editId); panel.forceActiveFocus() }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.lg
        spacing: Ui.Metrics.md

        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Ui.Text {
                Layout.fillWidth: true
                text: panel.review && panel.review.pendingCount > 0
                    ? qsTr("%n edit(s) to review", "", panel.review.pendingCount) : qsTr("Assistant edits")
                role: Ui.Typography.SansLabel
                elide: Text.ElideRight
            }
            Ui.Toggle {
                objectName: "assistantReviewStaged"
                text: qsTr("Review first")
                checked: panel.staged
                onCheckedChangedByUser: on => { if (panel.review) panel.review.editMode = on ? "staged" : "direct" }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Ui.Text { text: qsTr("Check with me"); tone: Ui.Text.Secondary }
            Ui.SegmentedControl {
                objectName: "assistantReviewCheckLevel"
                accessibleName: qsTr("Check with me")
                variant: Ui.SegmentedControl.Tray
                options: [{label: qsTr("Less"), value: "less"}, {label: qsTr("Balanced"), value: "balanced"}, {label: qsTr("More"), value: "more"}]
                value: panel.review ? panel.review.checkLevel : "balanced"
                onValueCommitted: level => { if (panel.review) panel.review.checkLevel = level }
            }
        }

        Ui.EmptyState {
            objectName: "assistantReviewEmpty"
            visible: !panel.review || panel.review.pendingCount === 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            title: qsTr("Nothing to review")
            message: panel.staged
                ? qsTr("When the Assistant edits the timeline, its edits wait here until you keep them.")
                : qsTr("The Assistant's edits apply at once, and Undo reverses them. Turn on Review first to see them here before they change the timeline.")
        }

        // The focused edit: a looping before and after, and its decision.
        Ui.Surface {
            objectName: "assistantReviewCard"
            visible: panel.hasFocus && panel.review.pendingCount > 0
            variant: Ui.Surface.Panel
            Layout.fillWidth: true
            implicitHeight: card.implicitHeight + 2 * Ui.Metrics.md
            ColumnLayout {
                id: card
                anchors.fill: parent
                anchors.margins: Ui.Metrics.md
                spacing: Ui.Metrics.sm
                RowLayout {
                    Layout.fillWidth: true
                    Ui.Text {
                        objectName: "assistantReviewSummary"
                        Layout.fillWidth: true
                        text: panel.review ? panel.review.focusedSummary : ""
                        wrapMode: Text.Wrap
                        role: Ui.Typography.SansLabel
                    }
                    Ui.Chip {
                        visible: !!panel.review && panel.review.focusedAttempt > 1
                        variant: Ui.Chip.Tone
                        text: panel.review ? qsTr("Attempt %1").arg(panel.review.focusedAttempt) : ""
                    }
                }
                Ui.Text {
                    visible: text !== ""
                    Layout.fillWidth: true
                    text: panel.review ? panel.review.focusedReason : ""
                    wrapMode: Text.Wrap
                    tone: panel.review && panel.review.focusedState === "stale" ? Ui.Text.Error : Ui.Text.Secondary
                }
                Ui.Text {
                    visible: text !== ""
                    Layout.fillWidth: true
                    text: panel.review ? panel.review.focusedHistory : ""
                    wrapMode: Text.Wrap
                    tone: Ui.Text.Secondary
                }
                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: width * 9 / 16
                    radius: Ui.Metrics.radiusControl
                    color: Ui.Theme.surfaceCanvas
                    border.width: Ui.Metrics.border
                    border.color: Ui.Theme.borderSubtle
                    PreviewCompositor {
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.border
                        visible: preview.ready
                        timeline: preview.previewTimeline
                        clock: preview.previewClock
                    }
                    Ui.Chip {
                        anchors.left: parent.left
                        anchors.top: parent.top
                        anchors.margins: Ui.Metrics.sm
                        visible: preview.ready
                        text: panel.showingBefore ? qsTr("Before") : qsTr("After")
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    Ui.EditorButton {
                        objectName: "assistantReviewPlay"
                        text: preview.previewClock.playing ? qsTr("Pause") : qsTr("Play")
                        iconName: preview.previewClock.playing ? "pause" : "playArrow"
                        onClicked: panel.play()
                    }
                    Ui.EditorButton {
                        objectName: "assistantReviewBefore"
                        text: qsTr("Hold for before (B)")
                        onPressedChanged: panel.holdBefore(pressed)
                    }
                    Item { Layout.fillWidth: true }
                    Ui.EditorButton {
                        objectName: "assistantReviewReject"
                        text: qsTr("Reject")
                        onClicked: panel.review.reject(panel.review.focusedId)
                    }
                    Ui.EditorButton {
                        objectName: "assistantReviewKeep"
                        variant: Ui.EditorButton.Primary
                        enabled: !!panel.review && panel.review.focusedState === "proposed"
                        text: qsTr("Keep")
                        onClicked: panel.review.keep(panel.review.focusedId)
                    }
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Ui.Metrics.sm
                    Ui.TextField {
                        id: note
                        objectName: "assistantReviewNote"
                        Layout.fillWidth: true
                        accessibleName: qsTr("Note for the Assistant")
                        placeholderText: qsTr("What should change?")
                        onAccepted: sendBack.clicked()
                    }
                    Ui.EditorButton {
                        id: sendBack
                        objectName: "assistantReviewSendBack"
                        text: qsTr("Send back")
                        enabled: note.text.trim() !== "" && !!panel.review
                            && (panel.review.focusedState === "proposed" || panel.review.focusedState === "stale")
                        onClicked: if (panel.review.sendBack(panel.review.focusedId, note.text)) note.text = ""
                    }
                }
            }
        }

        Ui.ScrollArea {
            visible: !!panel.review && panel.review.pendingCount > 0
            Layout.fillWidth: true
            Layout.fillHeight: true
            ColumnLayout {
                width: parent.width
                spacing: Ui.Metrics.sm
                Ui.Text {
                    visible: !!panel.review && panel.review.flagged.count > 0
                    text: qsTr("Needs review")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Repeater {
                    model: panel.review ? panel.review.flagged : null
                    delegate: EditRow {}
                }
                Ui.Text {
                    visible: !!panel.review && panel.review.routine.count > 0
                    text: qsTr("Safe edits")
                    role: Ui.Typography.SansLabel
                    tone: Ui.Text.Secondary
                }
                Repeater {
                    model: panel.review ? panel.review.routine : null
                    delegate: Loader {
                        id: entry
                        required property bool header
                        required property string editId
                        required property string groupId
                        required property string groupTitle
                        required property string summary
                        required property string state
                        required property int open
                        required property int count
                        required property bool expanded
                        Layout.fillWidth: true
                        sourceComponent: entry.header ? groupHeader : editRow
                        Component {
                            id: editRow
                            EditRow {
                                editId: entry.editId
                                summary: entry.summary
                                state: entry.state
                                Layout.leftMargin: Ui.Metrics.lg
                            }
                        }
                        Component {
                            id: groupHeader
                            RowLayout {
                                spacing: Ui.Metrics.sm
                                Ui.EditorButton {
                                    objectName: "assistantReviewGroup_" + entry.groupId
                                    Layout.fillWidth: true
                                    contentAlignment: Qt.AlignLeft
                                    flat: true
                                    iconName: entry.expanded ? "expandMore" : "chevronRight"
                                    text: entry.groupTitle + (entry.open < entry.count ? qsTr(" (%1 open)").arg(entry.open) : "")
                                    onClicked: panel.review.toggleGroup(entry.groupId)
                                }
                                Ui.EditorButton {
                                    objectName: "assistantReviewRejectAll_" + entry.groupId
                                    text: qsTr("Reject all")
                                    onClicked: panel.review.rejectGroup(entry.groupId)
                                }
                                Ui.EditorButton {
                                    objectName: "assistantReviewKeepAll_" + entry.groupId
                                    variant: Ui.EditorButton.Primary
                                    text: qsTr("Keep all")
                                    onClicked: panel.review.keepGroup(entry.groupId)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
