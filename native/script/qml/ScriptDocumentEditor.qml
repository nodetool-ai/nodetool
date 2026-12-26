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
    readonly property var resource: editor.workspace.resource || ({})
    readonly property var rows: resource.document && resource.document.sections ? ScriptLines.rows(resource) : []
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
                text: editor.resource.name || "Untitled script"
                role: Ui.Typography.SansTitle
                elide: Text.ElideRight
                Accessible.role: Accessible.Heading
            }
            Ui.Text {
                text: editor.workspace.dirty ? "Edited" : editor.workspace.serviceMode ? "Shared session" : "Saved"
                role: Ui.Typography.SansCaption
                tone: editor.workspace.dirty ? Ui.Text.Warning : Ui.Text.Secondary
            }
            Ui.EditorButton {
                objectName: "scriptSave"
                text: editor.workspace.serviceMode ? "Save to project" : "Save"
                variant: Ui.EditorButton.Primary
                visible: !editor.workspace.serviceMode || editor.workspace.projectSaveEnabled
                enabled: editor.workspace.dirty && !editor.controller.busy && (!editor.workspace.serviceMode ||
                    (editor.workspace.serviceCanEdit && !editor.workspace.hasScriptTextDrafts))
                onClicked: editor.workspace.save()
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
            text: editor.workspace.error || editor.controller.error || ""
            tone: Ui.Text.Error
            wrapMode: Text.Wrap
        }
        Ui.Text {
            visible: editor.controller.busy && !editor.resource.id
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
                    }
                    onValueCommitted: next => {
                        if (editor.workspace.serviceMode) editor.workspace.submitScriptText(row.modelData.id)
                        else editor.workspace.replaceResource(ScriptLines.setLineText(editor.workspace.resource, row.modelData.id, next))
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
            enabled: !!editor.resource.id && (editor.workspace.serviceMode ? editor.workspace.serviceCanEdit : !editor.controller.busy)
            onClicked: {
                if (editor.workspace.serviceMode) editor.workspace.editScript("addScriptLine", {})
                else editor.workspace.replaceResource(ScriptLines.addLine(editor.workspace.resource))
            }
        }
    }
}
