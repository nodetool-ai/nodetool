pragma ComponentBehavior: Bound
// nt-panel: slot=right id=code order=97 title="Code"
// The sandbox code that built the timeline (web CodePanel.tsx): edit it and
// rebake, see each scene it made and whether the timeline edited it since,
// and settle a conflict by overwriting the scene from code or detaching it.
// Rebaking needs a NodeTool server; on this computer the code is read only.
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui
import NodeTool.CodeEditor
import "../assets/AssetContext.js" as Context

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineCodePanel"
    readonly property Item editor: {
        var at = parent
        while (at && at.timeline === undefined) at = at.parent
        return at
    }
    readonly property TimelineModel timeline: editor ? editor.timeline : null
    // The editor's saver, flushed before a bake so the server bakes against the last edits.
    readonly property QtObject saver: editor && editor.saver !== undefined ? editor.saver : null
    readonly property alias code: store
    readonly property bool hasCode: store.code.length > 0
    clip: true

    TimelineCode {
        id: store
        timeline: panel.timeline
        onWritten: if (panel.saver && panel.saver.refreshExternal) panel.saver.refreshExternal()
    }
    function ensureLoaded() { if (visible && store.available && !store.loaded && !store.busy) store.refresh() }
    onVisibleChanged: ensureLoaded()
    Connections { target: store; function onChanged() { panel.ensureLoaded() } }
    Component.onCompleted: ensureLoaded()

    function flush() { if (saver && saver.dirty && saver.saveDocument) saver.saveDocument() }
    function selectScene(groupId) {
        const gestures = editor ? Context.itemNamed(editor, "clipGestures") : null
        if (gestures && groupId) gestures.selectClip(groupId)
    }
    function bakedLabel() {
        const at = new Date(store.bakedAt)
        return isNaN(at.getTime()) ? "" : "Baked " + at.toLocaleString(Qt.locale(), Locale.ShortFormat)
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm
        Ui.PanelHeader {
            Layout.fillWidth: true
            text: "Code"
            Ui.ToolbarIconButton {
                objectName: "codeRefresh"
                iconName: "refresh"
                accessibleName: "Reload code"
                description: accessibleName
                enabled: store.available && !store.busy
                onClicked: store.refresh()
            }
        }
        Ui.Banner {
            Layout.fillWidth: true
            visible: store.error !== ""
            status: Ui.Status.Error
            message: store.error
        }
        Ui.EmptyState {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: !store.available || (store.loaded && !panel.hasCode)
            title: store.available ? "No code for this timeline" : "No code"
            message: store.available ? "Timelines an agent builds with code show that code here, so you can edit it and rebake."
                                     : "A timeline opened from a file has no stored code."
        }
        Ui.Banner {
            objectName: "codeReadOnly"
            Layout.fillWidth: true
            visible: panel.hasCode && !store.canBake
            status: Ui.Status.Info
            message: "Rebaking runs on a NodeTool server. Here the code is read only."
        }
        Ui.Text {
            Layout.fillWidth: true
            visible: panel.hasCode && store.bakedAt !== ""
            text: panel.bakedLabel()
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
        }
        CodeEditor {
            id: source
            objectName: "codeEditor"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: panel.hasCode
            language: "javascript"
            value: store.code
            readOnly: !store.canBake || store.busy
            explicitCommit: true
            accessibleName: "Timeline code"
            onSaveRequested: rebake.clicked()
        }
        Ui.EditorButton {
            id: rebake
            objectName: "codeRebake"
            Layout.fillWidth: true
            visible: panel.hasCode && store.canBake
            text: store.busy ? "Rebaking…" : "Rebake"
            variant: Ui.EditorButton.Primary
            loading: store.busy
            enabled: !store.busy && source.draftText.trim().length > 0
            onClicked: { panel.flush(); store.bake(source.draftText) }
        }
        Repeater {
            model: store.bakeErrors
            delegate: Ui.Banner {
                required property string modelData
                Layout.fillWidth: true
                status: Ui.Status.Error
                message: modelData
            }
        }
        Repeater {
            model: store.bakeWarnings
            delegate: Ui.Banner {
                required property string modelData
                Layout.fillWidth: true
                status: Ui.Status.Warning
                message: modelData
            }
        }
        // A scene edited on the timeline that the bake kept: overwrite it from code, or detach it.
        Repeater {
            model: store.conflicts
            delegate: ColumnLayout {
                id: conflict
                required property string scene
                required property string reason
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs
                Ui.Banner {
                    Layout.fillWidth: true
                    status: Ui.Status.Warning
                    message: "Scene " + conflict.scene + " kept its timeline edits: " + conflict.reason
                }
                RowLayout {
                    spacing: Ui.Metrics.sm
                    Ui.EditorButton {
                        objectName: "codeOverwrite" + conflict.scene
                        text: "Overwrite with code"
                        density: Ui.EditorButton.Compact
                        enabled: !store.busy
                        onClicked: { panel.flush(); store.overwriteScene(conflict.scene) }
                    }
                    Ui.EditorButton {
                        objectName: "codeDetach" + conflict.scene
                        text: "Detach"
                        density: Ui.EditorButton.Compact
                        enabled: !store.busy
                        onClicked: store.detachScene(conflict.scene)
                    }
                }
            }
        }
        Ui.Text {
            Layout.fillWidth: true
            visible: panel.hasCode && store.scenes.count > 0
            text: "Scenes"
            role: Ui.Typography.SansLabel
        }
        ListView {
            id: sceneList
            objectName: "codeScenes"
            Layout.fillWidth: true
            Layout.preferredHeight: Math.min(contentHeight, Ui.Metrics.touch * 6)
            visible: panel.hasCode && store.scenes.count > 0
            clip: true
            spacing: Ui.Metrics.micro
            model: store.scenes
            delegate: Ui.ListRow {
                id: row
                required property string name
                required property string groupId
                required property bool edited
                width: ListView.view.width
                accessibleName: "Select scene " + modelData.name
                enabled: row.groupId !== ""
                onClicked: panel.selectScene(row.groupId)
                RowLayout {
                    width: row.availableWidth
                    spacing: Ui.Metrics.sm
                    Ui.Text { Layout.fillWidth: true; text: row.name; role: Ui.Typography.SansLabel; elide: Text.ElideRight }
                    Ui.Chip { visible: row.edited; variant: Ui.Chip.Tone; tone: Ui.Text.Secondary; text: "Edited" }
                }
            }
        }
    }
}
