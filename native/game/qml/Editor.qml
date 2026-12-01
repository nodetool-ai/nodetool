pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Dialogs
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.Dock as Dock
import NodeTool.UiPrimitives as Ui

ApplicationWindow {
    id: root
    objectName: "gameEditorWindow"

    required property EditorController editor
    property bool closingConfirmed: false
    property string conflictMessage: ""

    readonly property bool textInputFocused: {
        const item = root.activeFocusItem
        return item !== null && item.cursorPosition !== undefined && item.readOnly !== true
    }

    readonly property bool hierarchyShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("hierarchy")
    readonly property bool inspectorShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("inspector")

    width: 1280
    height: 800
    minimumWidth: 800
    minimumHeight: 560
    visible: true
    color: Ui.Theme.surfaceCanvas
    title: (editor.documentTitle.length > 0 ? editor.documentTitle : qsTr("NodeTool Game"))
        + " — " + editor.saveState

    function saveWithFeedback(): void {
        if (root.editor.save()) {
            toast.show(qsTr("Saved"))
        }
    }

    function togglePanel(panelId: string): void {
        if (dockStore.isPanelShown(panelId)) {
            dockStore.hidePanel(panelId)
        } else {
            dockCanvas.revealPanel(panelId)
        }
    }

    function toggleMaximizeFocusedGroup(): void {
        if (dockCanvas.maximizedGroup.length > 0) {
            dockCanvas.maximizedGroup = ""
            return
        }
        const focused = root.activeFocusItem === root.contentItem ? null : root.activeFocusItem
        const groupId = dockCanvas.groupIdAt(focused)
        dockCanvas.maximizedGroup = groupId.length > 0 ? groupId : dockStore.groupIdOfPanel("viewport")
    }

    function cancelActiveViewportDrag(): void {
        if (viewportHost.item) {
            viewportHost.item.cancelActiveDrag()
        } else {
            root.editor.cancelDrag()
        }
    }

    function fileUrlToLocalPath(fileUrl: url): string {
        const text = String(fileUrl)
        if (text.startsWith("file://")) {
            return decodeURIComponent(text.slice(7))
        }
        return text
    }

    onClosing: closeEvent => {
        if (root.editor.dirty && !root.closingConfirmed) {
            closeEvent.accepted = false
            closeDialog.open()
        }
    }

    Dock.DockLayoutStore {
        id: dockStore
        Component.onCompleted: {
            dockStore.registerPanel("viewport", qsTr("Viewport"), "viewInAr", "viewport")
            dockStore.registerPanel("hierarchy", qsTr("Hierarchy"), "accountTree", "left")
            dockStore.registerPanel("inspector", qsTr("Inspector"), "tune", "right")
            dockStore.setAvailableIds(["hierarchy", "viewport", "inspector"])
        }
    }

    Shortcut {
        sequences: [StandardKey.Save]
        onActivated: root.saveWithFeedback()
    }

    Shortcut {
        sequences: [StandardKey.Undo]
        enabled: !root.textInputFocused
        onActivated: root.editor.undo()
    }

    Shortcut {
        sequences: [StandardKey.Redo]
        enabled: !root.textInputFocused
        onActivated: root.editor.redo()
    }

    Shortcut {
        sequences: [StandardKey.Copy]
        enabled: !root.textInputFocused && root.editor.hasSelection
        onActivated: {
            if (root.editor.copySelection()) {
                toast.show(qsTr("Copied selection"))
            }
        }
    }

    Shortcut {
        sequences: [StandardKey.Paste]
        enabled: !root.textInputFocused
        onActivated: root.editor.pasteSelection()
    }

    Shortcut {
        sequence: "Ctrl+D"
        enabled: !root.textInputFocused && root.editor.hasSelection
        onActivated: root.editor.duplicateSelection()
    }

    Shortcut {
        sequences: [StandardKey.SelectAll]
        enabled: !root.textInputFocused
        onActivated: root.editor.selectAll()
    }

    Shortcut {
        sequences: ["Delete", "Backspace"]
        enabled: !root.textInputFocused && root.editor.hasSelection
        onActivated: root.editor.deleteSelection()
    }

    Shortcut {
        sequence: "W"
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.transformTool = "translate"
    }

    Shortcut {
        sequence: "E"
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.transformTool = "rotate"
    }

    Shortcut {
        sequence: "R"
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.transformTool = "scale"
    }

    Shortcut {
        sequence: "X"
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.coordinateSpace = root.editor.coordinateSpace === "world" ? "local" : "world"
    }

    Shortcut {
        sequence: "G"
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.snapEnabled = !root.editor.snapEnabled
    }

    Shortcut {
        sequence: "F"
        enabled: !root.textInputFocused && root.editor.hasSelection
        onActivated: root.editor.frameSelection()
    }

    Shortcut {
        sequence: "End"
        enabled: !root.textInputFocused && root.editor.hasSelection
        onActivated: root.editor.alignSelectionToGround()
    }

    Shortcut {
        sequence: "Escape"
        onActivated: root.cancelActiveViewportDrag()
    }

    Shortcut {
        sequence: "Shift+Space"
        enabled: !root.textInputFocused
        onActivated: root.toggleMaximizeFocusedGroup()
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        GameToolbar {
            Layout.fillWidth: true
            editor: root.editor
            dockStore: dockStore
            hierarchyVisible: root.hierarchyShown
            inspectorVisible: root.inspectorShown
            onOpenRequested: openFileDialog.open()
            onSaveRequested: root.saveWithFeedback()
            onSavePlayStateRequested: {
                if (root.editor.savePlayState()) {
                    toast.show(qsTr("Play state saved"))
                }
            }
            onLoadPlayStateRequested: {
                if (root.editor.loadPlayState()) {
                    toast.show(qsTr("Play state loaded"))
                }
            }
            onToggleHierarchyRequested: root.togglePanel("hierarchy")
            onToggleInspectorRequested: root.togglePanel("inspector")
        }

        GameNoticesBar {
            Layout.fillWidth: true
            editor: root.editor
            conflictMessage: root.conflictMessage
            onRestartPlayRequested: root.editor.restartPlay()
            onDismissConflictRequested: root.conflictMessage = ""
        }

        Item {
            id: dockArea
            Layout.fillWidth: true
            Layout.fillHeight: true

            Dock.DockCanvas {
                id: dockCanvas
                anchors.fill: parent
                store: dockStore
            }

            Dock.StablePanelHost {
                id: hierarchyHost
                objectName: "host_hierarchy"
                dock: dockCanvas
                panelId: "hierarchy"
                sourceComponent: HierarchyPanel {
                    editor: root.editor
                }
            }

            Dock.StablePanelHost {
                id: viewportHost
                objectName: "host_viewport"
                dock: dockCanvas
                panelId: "viewport"
                sourceComponent: ViewportPanel {
                    editor: root.editor
                }
            }

            Dock.StablePanelHost {
                id: inspectorHost
                objectName: "host_inspector"
                dock: dockCanvas
                panelId: "inspector"
                sourceComponent: InspectorPanel {
                    editor: root.editor
                }
            }
        }

        GameStatusBar {
            Layout.fillWidth: true
            editor: root.editor
        }
    }

    Ui.Toast {
        id: toast
        objectName: "editorToast"
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: Ui.Metrics.xl
        z: Ui.Metrics.layerOverlay
    }

    Ui.Dialog {
        id: closeDialog
        objectName: "closeDraftDialog"
        title: qsTr("Keep your draft")
        width: Math.min(Ui.Metrics.dialogCompactWidth, root.width - Ui.Metrics.xl)

        contentItem: ColumnLayout {
            spacing: Ui.Metrics.lg

            Ui.Text {
                Layout.fillWidth: true
                wrapMode: Text.WordWrap
                text: qsTr("Unsaved edits are recovered next time you open this game.")
            }

            RowLayout {
                Layout.alignment: Qt.AlignRight
                spacing: Ui.Metrics.sm

                Ui.EditorButton {
                    objectName: "closeDialogCancel"
                    text: qsTr("Cancel")
                    variant: Ui.EditorButton.Flat
                    onClicked: closeDialog.close()
                }

                Ui.EditorButton {
                    objectName: "closeDialogDiscard"
                    text: qsTr("Discard")
                    variant: Ui.EditorButton.Destructive
                    onClicked: {
                        root.editor.discardDraft()
                        root.closingConfirmed = true
                        closeDialog.close()
                        root.close()
                    }
                }

                Ui.EditorButton {
                    objectName: "closeDialogSave"
                    text: qsTr("Save")
                    variant: Ui.EditorButton.Primary
                    onClicked: {
                        if (root.editor.save()) {
                            root.closingConfirmed = true
                            closeDialog.close()
                            root.close()
                        }
                    }
                }
            }
        }
    }

    FileDialog {
        id: openFileDialog
        title: qsTr("Open Native Game Document")
        nameFilters: [qsTr("Game documents (*.json)")]
        onAccepted: {
            const localPath = root.fileUrlToLocalPath(selectedFile)
            if (localPath.length > 0) {
                root.editor.open(localPath)
            }
        }
    }
}
