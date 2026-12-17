pragma ComponentBehavior: Bound
// nt-panel: slot=right id=history order=96 title="History"
// The saved versions of the open timeline (web TimelineVersionHistoryPanel.tsx):
// save a named version, restore one, delete one. Autosaves are listed too.
import QtQuick
import QtQuick.Layouts
import NodeTool.Timeline
import NodeTool.UiPrimitives as Ui

Ui.Surface {
    id: panel
    variant: Ui.Surface.Canvas
    objectName: "timelineHistoryPanel"
    readonly property Item editor: {
        var at = parent
        while (at && at.timeline === undefined) at = at.parent
        return at
    }
    readonly property TimelineModel timeline: editor ? editor.timeline : null
    // The editor's saver, flushed before a version is taken so it holds the last edits.
    readonly property QtObject saver: editor && editor.saver !== undefined ? editor.saver : null
    readonly property alias versions: store
    property int pendingVersion: 0
    clip: true

    TimelineVersions {
        id: store
        timeline: panel.timeline
        onRestored: if (panel.saver && panel.saver.refreshExternal) panel.saver.refreshExternal()
    }
    // Lists on first show and whenever the open timeline changes.
    function ensureLoaded() { if (visible && store.available && !store.loaded && !store.busy) store.refresh() }
    onVisibleChanged: ensureLoaded()
    Connections { target: store; function onChanged() { panel.ensureLoaded() } }
    Component.onCompleted: ensureLoaded()

    function flush() { if (saver && saver.dirty && saver.saveDocument) saver.saveDocument() }
    function label(row) {
        if (row.name) return row.name
        if (row.saveType === "manual") return "Version " + row.version
        if (row.saveType === "restore") return "Before restore"
        return "Autosave " + row.version
    }
    function when(row) {
        const at = new Date(row.createdAt)
        return isNaN(at.getTime()) ? "" : at.toLocaleString(Qt.locale(), Locale.ShortFormat)
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Ui.Metrics.md
        spacing: Ui.Metrics.sm
        Ui.PanelHeader {
            Layout.fillWidth: true
            text: "History"
            Ui.ToolbarIconButton {
                objectName: "historyRefresh"
                iconName: "refresh"
                accessibleName: "Refresh versions"
                description: accessibleName
                enabled: store.available && !store.busy
                onClicked: store.refresh()
            }
        }
        Ui.EditorButton {
            objectName: "historySave"
            Layout.fillWidth: true
            text: "Save version"
            variant: Ui.EditorButton.Primary
            loading: store.busy
            enabled: store.available && !store.busy
            onClicked: saveDialog.open()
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
            visible: !store.available || (store.loaded && store.versions.count === 0)
            title: store.available ? "No versions yet" : "No version history"
            message: store.available ? "Save a version to come back to this point later. Autosaves appear here too."
                                     : "Versions are kept for timelines in your library. A timeline opened from a file has none."
        }
        ListView {
            id: list
            objectName: "historyList"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: store.available && store.versions.count > 0
            clip: true
            spacing: Ui.Metrics.micro
            model: store.versions
            delegate: Ui.ListRow {
                id: row
                required property int version
                required property string name
                required property string saveType
                required property string createdAt
                width: ListView.view.width
                accessibleName: panel.label(row)
                RowLayout {
                    width: row.availableWidth
                    spacing: Ui.Metrics.sm
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 0
                        Ui.Text { Layout.fillWidth: true; text: panel.label(row); role: Ui.Typography.SansLabel; elide: Text.ElideRight }
                        Ui.Text { Layout.fillWidth: true; text: panel.when(row); role: Ui.Typography.SansCaption; tone: Ui.Text.Secondary; elide: Text.ElideRight }
                    }
                    Ui.EditorButton {
                        objectName: "historyRestore" + row.version
                        text: "Restore"
                        density: Ui.EditorButton.Compact
                        enabled: !store.busy
                        accessibleName: "Restore " + panel.label(row)
                        onClicked: { panel.pendingVersion = row.version; restoreDialog.open() }
                    }
                    Ui.ToolbarIconButton {
                        objectName: "historyDelete" + row.version
                        iconName: "deleteOutline"
                        enabled: !store.busy
                        accessibleName: "Delete " + panel.label(row)
                        description: accessibleName
                        onClicked: { panel.pendingVersion = row.version; deleteDialog.open() }
                    }
                }
            }
        }
    }

    Ui.Dialog {
        id: saveDialog
        title: "Save version"
        width: Math.min(Ui.Metrics.dialogCompactWidth, panel.width)
        returnFocusTo: panel
        onOpened: { versionName.text = ""; versionName.forceActiveFocus() }
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md
            Ui.TextField {
                id: versionName
                objectName: "historyVersionName"
                Layout.fillWidth: true
                accessibleName: "Version name"
                placeholderText: "Name (optional)"
                onAccepted: saveButton.clicked()
            }
            RowLayout {
                Layout.alignment: Qt.AlignRight
                Ui.EditorButton { text: "Cancel"; onClicked: saveDialog.close() }
                Ui.EditorButton {
                    id: saveButton
                    objectName: "historyConfirmSave"
                    text: "Save"
                    variant: Ui.EditorButton.Primary
                    onClicked: { panel.flush(); store.save(versionName.text); saveDialog.close() }
                }
            }
        }
    }
    Ui.Dialog {
        id: restoreDialog
        title: "Restore this version?"
        width: Math.min(Ui.Metrics.dialogCompactWidth, panel.width)
        returnFocusTo: panel
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md
            Ui.Text {
                Layout.fillWidth: true
                wrapMode: Text.WordWrap
                text: "The timeline goes back to this version. What it holds now is kept as a version first, so you can come back to it."
            }
            RowLayout {
                Layout.alignment: Qt.AlignRight
                Ui.EditorButton { text: "Cancel"; onClicked: restoreDialog.close() }
                Ui.EditorButton {
                    objectName: "historyConfirmRestore"
                    text: "Restore"
                    variant: Ui.EditorButton.Primary
                    onClicked: { panel.flush(); store.restore(panel.pendingVersion); restoreDialog.close() }
                }
            }
        }
    }
    Ui.Dialog {
        id: deleteDialog
        title: "Delete this version?"
        width: Math.min(Ui.Metrics.dialogCompactWidth, panel.width)
        returnFocusTo: panel
        contentItem: ColumnLayout {
            spacing: Ui.Metrics.md
            Ui.Text { Layout.fillWidth: true; wrapMode: Text.WordWrap; text: "The version is removed for good. The timeline itself does not change." }
            RowLayout {
                Layout.alignment: Qt.AlignRight
                Ui.EditorButton { text: "Cancel"; onClicked: deleteDialog.close() }
                Ui.EditorButton {
                    objectName: "historyConfirmDelete"
                    text: "Delete version"
                    variant: Ui.EditorButton.Destructive
                    onClicked: { store.remove(panel.pendingVersion); deleteDialog.close() }
                }
            }
        }
    }
}
