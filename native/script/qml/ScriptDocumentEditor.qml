pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.Storyboard
import NodeTool.Script

// One script in a document tab of a host app. The host supplies the
// controller (see StoryWorkspace.h), and this view keeps the editor.workspace.
// Voicing needs the timeline app, so this view edits the text only.
Ui.Surface {
    id: editor
    variant: Ui.Surface.Canvas
    objectName: "scriptDocumentEditor"
    required property var controller
    property StoryWorkspace suppliedWorkspace: null
    readonly property StoryWorkspace workspace: suppliedWorkspace || drafts
    function openDocumentService(port: int, token: string): bool {
        return editor.workspace.openDocumentService(port, token)
    }
    readonly property var rows: {
        void editor.workspace.resourceRevision
        return ScriptLines.rows(editor.workspace)
    }
    readonly property string resourceId: editor.workspace.resourceId
    // Uncommitted focused-line drafts in ordinary (non-service) mode, stored in parallel lists by line ID.
    // Kept outside `rows` so typing does not rebuild the ListView model on every keystroke.
    property list<string> pendingDraftIds: []
    property list<string> pendingDraftTexts: []
    readonly property bool hasPendingEdits: pendingDraftIds.length > 0
    readonly property bool hasUnsavedEdits: editor.workspace.dirty || editor.hasPendingEdits
    property bool commitFailed: false
    onHasPendingEditsChanged: if (!hasPendingEdits) commitFailed = false
    onResourceIdChanged: {
        if (pendingDraftIds.length > 0) {
            pendingDraftIds = []
            pendingDraftTexts = []
        }
    }
    function pendingDraftIndex(lineId: string): int {
        for (let i = 0; i < pendingDraftIds.length; ++i) {
            if (pendingDraftIds[i] === lineId) return i
        }
        return -1
    }
    function setPendingLineDraft(lineId: string, baseline: string, next: string): void {
        if (!lineId) return
        const idx = pendingDraftIndex(lineId)
        if (next === baseline) {
            if (idx < 0) return
            const nextIds = []
            const nextTexts = []
            for (let i = 0; i < pendingDraftIds.length; ++i) {
                if (i !== idx) {
                    nextIds.push(pendingDraftIds[i])
                    nextTexts.push(pendingDraftTexts[i])
                }
            }
            pendingDraftIds = nextIds
            pendingDraftTexts = nextTexts
            return
        }
        if (idx >= 0) {
            if (pendingDraftTexts[idx] === next) return
            const nextTexts = []
            for (let i = 0; i < pendingDraftTexts.length; ++i) {
                nextTexts.push(i === idx ? next : pendingDraftTexts[i])
            }
            pendingDraftTexts = nextTexts
            return
        }
        const nextIds = []
        const nextTexts = []
        for (let i = 0; i < pendingDraftIds.length; ++i) {
            nextIds.push(pendingDraftIds[i])
            nextTexts.push(pendingDraftTexts[i])
        }
        nextIds.push(lineId)
        nextTexts.push(next)
        pendingDraftIds = nextIds
        pendingDraftTexts = nextTexts
    }
    function clearPendingLineDraft(lineId: string): void {
        if (!lineId) return
        const idx = pendingDraftIndex(lineId)
        if (idx < 0) return
        const nextIds = []
        const nextTexts = []
        for (let i = 0; i < pendingDraftIds.length; ++i) {
            if (i !== idx) {
                nextIds.push(pendingDraftIds[i])
                nextTexts.push(pendingDraftTexts[i])
            }
        }
        pendingDraftIds = nextIds
        pendingDraftTexts = nextTexts
    }
    function commitPendingEdits(): bool {
        if (editor.workspace.serviceMode) return false
        if (pendingDraftIds.length === 0) return false
        commitFailed = !ScriptLines.setLineTexts(editor.workspace, pendingDraftIds, pendingDraftTexts)
        if (commitFailed) return false
        pendingDraftIds = []
        pendingDraftTexts = []
        return true
    }
    function savePendingEdits(): void {
        if (editor.hasPendingEdits && !editor.commitPendingEdits()) return
        editor.workspace.save()
    }
    StoryWorkspace { id: drafts; objectName: "scriptDrafts"; controller: editor.suppliedWorkspace ? null : editor.controller }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.lg
        spacing: Ui.Metrics.md
        RowLayout {
            Layout.fillWidth: true
            spacing: Ui.Metrics.sm
            Ui.Text {
                Layout.fillWidth: true
                text: editor.workspace.resourceName || "Untitled script"
                role: Ui.Typography.SansTitle
                elide: Text.ElideRight
                Accessible.role: Accessible.Heading
            }
            Ui.Text {
                text: editor.hasUnsavedEdits ? "Edited" : editor.workspace.serviceMode ? "Shared session" : "Saved"
                role: Ui.Typography.SansCaption
                tone: editor.hasUnsavedEdits ? Ui.Text.Warning : Ui.Text.Secondary
            }
            Ui.EditorButton {
                objectName: "scriptSave"
                text: editor.workspace.serviceMode ? "Save to project" : "Save"
                variant: Ui.EditorButton.Primary
                visible: !editor.workspace.serviceMode || editor.workspace.projectSaveEnabled
                enabled: editor.hasUnsavedEdits && !editor.controller.busy && (!editor.workspace.serviceMode ||
                    (editor.workspace.serviceCanEdit && !editor.workspace.hasScriptTextDrafts))
                onClicked: editor.savePendingEdits()
            }
            Ui.EditorButton {
                text: "Undo"
                visible: editor.workspace.serviceMode
                enabled: editor.workspace.canUndo
                onClicked: editor.workspace.undo()
            }
            Ui.EditorButton {
                text: "Redo"
                visible: editor.workspace.serviceMode
                enabled: editor.workspace.canRedo
                onClicked: editor.workspace.redo()
            }
            Ui.EditorButton {
                text: "Discard unconfirmed edit"
                visible: editor.workspace.serviceEditsRetained
                onClicked: editor.workspace.discardRetainedServiceEdits()
            }
            Ui.EditorButton {
                text: "Reconnect"
                visible: editor.workspace.serviceMode && !editor.workspace.serviceAvailable
                onClicked: editor.workspace.reconnectDocumentService()
            }
        }
        Ui.Text {
            Layout.fillWidth: true
            visible: text !== ""
            text: editor.workspace.error || editor.controller.error ||
                (editor.commitFailed ? "The script changed. Your pending text could not be applied." : "")
            tone: Ui.Text.Error
            wrapMode: Text.Wrap
        }
        Ui.Text {
            visible: editor.controller.busy && !editor.workspace.resourceId
            text: "Loading script…"
            tone: Ui.Text.Secondary
        }
        ListView {
            id: lines
            objectName: "scriptLines"
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            spacing: Ui.Metrics.sm
            model: editor.rows
            ScrollBar.vertical: Ui.ScrollBar {}
            delegate: Column {
                id: row
                required property var modelData
                width: lines.width
                spacing: Ui.Metrics.xs
                readonly property bool hasSharedDraft: editor.workspace.serviceMode
                    && row.modelData.kind === "line"
                    && editor.workspace.scriptTextDraftRevision >= 0
                    && editor.workspace.hasScriptTextDraft(row.modelData.id || "")
                Ui.Text {
                    visible: row.modelData.kind === "section" || !!row.modelData.showSpeaker
                    text: row.modelData.kind === "section" ? row.modelData.title : row.modelData.speakerName
                    role: row.modelData.kind === "section" ? Ui.Typography.SansLabel : Ui.Typography.SansCaption
                    tone: row.modelData.kind === "section" ? Ui.Text.Primary : Ui.Text.Secondary
                }
                Ui.TextArea {
                    visible: row.modelData.kind === "line"
                    width: row.width
                    value: row.hasSharedDraft
                        ? (editor.workspace.scriptTextDraftRevision >= 0 ? editor.workspace.scriptTextDraft(row.modelData.id || "") : "")
                        : (row.modelData.text || "")
                    accessibleName: "Line text"
                    enabled: editor.workspace.serviceMode ? editor.workspace.serviceCanEdit || editing : !editor.controller.busy
                    onValuePreviewed: next => {
                        if (editor.workspace.serviceMode) editor.workspace.stageScriptText(row.modelData.id, next)
                        else editor.setPendingLineDraft(row.modelData.id || "", row.modelData.text || "", next)
                    }
                    onEditCanceled: {
                        if (!editor.workspace.serviceMode) editor.clearPendingLineDraft(row.modelData.id || "")
                    }
                    onValueCommitted: next => {
                        if (editor.workspace.serviceMode) editor.workspace.submitScriptText(row.modelData.id)
                        else {
                            const lineId = row.modelData.id || ""
                            if (ScriptLines.setLineTexts(editor.workspace, [lineId], [next]))
                                editor.clearPendingLineDraft(lineId)
                        }
                    }
                }
                Row {
                    visible: row.hasSharedDraft
                    spacing: Ui.Metrics.sm
                    Ui.EditorButton {
                        text: "Submit line"
                        enabled: editor.workspace.serviceCanEdit
                        onClicked: editor.workspace.submitScriptText(row.modelData.id)
                    }
                    Ui.EditorButton {
                        text: "Discard line draft"
                        onClicked: editor.workspace.discardScriptText(row.modelData.id)
                    }
                }
            }
        }
        Repeater {
            model: editor.workspace.orphanScriptDraftIds
            delegate: RowLayout {
                id: orphan
                required property string modelData
                Layout.fillWidth: true
                Ui.TextArea {
                    Layout.fillWidth: true
                    readOnly: true
                    accessibleName: "Draft text from a removed line"
                    value: editor.workspace.scriptTextDraftRevision >= 0
                        ? editor.workspace.scriptTextDraft(orphan.modelData) : ""
                }
                Ui.EditorButton {
                    text: "Discard line draft"
                    onClicked: editor.workspace.discardScriptText(orphan.modelData)
                }
            }
        }
        Ui.EditorButton {
            objectName: "scriptAddLine"
            text: "Add line"
            density: Ui.EditorButton.Compact
            enabled: !!editor.workspace.resourceId && (editor.workspace.serviceMode ? editor.workspace.serviceCanEdit : !editor.controller.busy)
            onClicked: {
                if (editor.workspace.serviceMode) editor.workspace.editScript("addScriptLine", {})
                else {
                    if (editor.hasPendingEdits && !editor.commitPendingEdits()) return
                    ScriptLines.addLine(editor.workspace)
                }
            }
        }
    }
}
