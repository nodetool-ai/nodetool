pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls
import QtQuick.Dialogs
import QtQuick.Layouts
import QtQuick.Window
import NodeTool.Game 1.0
import NodeTool.Commands as Commands
import NodeTool.Dock as Dock
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "gameEditorContent"

    required property EditorController editor
    property bool closingConfirmed: false
    // "save" or "discard" while the window waits for that operation to close.
    property string closeAfter: ""
    property bool saveFeedback: false
    property string conflictMessage: ""
    property string lastExportedProfileJson: ""

    readonly property bool textInputFocused: {
        const win = root.Window.window
        const item = win ? win.activeFocusItem : null
        return item !== null && item.cursorPosition !== undefined && item.readOnly !== true
    }

    readonly property bool hierarchyShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("hierarchy")
    readonly property bool inspectorShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("inspector")
    readonly property bool scriptsShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("scripts")
    readonly property bool assetsShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("assets")
    readonly property bool consoleShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("console")
    readonly property bool profilerShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("profiler")
    readonly property bool animationGraphShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("animation-graph")
    readonly property bool assistantShown: dockStore.layoutRevision >= 0 && dockStore.isPanelShown("assistant")

    function openCloseDialog(): void {
        closeDialog.open()
    }

    function saveWithFeedback(): void {
        root.saveFeedback = root.editor.save()
    }

    function closeWindowNow(): void {
        root.closingConfirmed = true
        if (root.Window.window) {
            root.Window.window.close()
        }
    }

    Connections {
        target: root.editor
        function onSaveFinished(ok: bool): void {
            if (root.saveFeedback && ok) {
                toast.show(qsTr("Saved"))
            }
            root.saveFeedback = false
            if (root.closeAfter === "save") {
                root.closeAfter = ""
                if (ok) {
                    root.closeWindowNow()
                }
            }
        }
        function onOpenFinished(ok: bool): void {
            if (root.closeAfter === "discard") {
                root.closeAfter = ""
                root.closeWindowNow()
            }
        }
    }

    function launchExternalPlayerWithFeedback(): void {
        if (root.editor.launchExternalPlayer()) {
            toast.show(qsTr("Launched external player"))
        }
    }

    function togglePanel(panelId: string): void {
        if (dockStore.isPanelShown(panelId)) {
            dockStore.hidePanel(panelId)
        } else {
            dockCanvas.revealPanel(panelId)
        }
    }

    function revealPanelInDock(panelId: string): void {
        dockCanvas.revealPanel(panelId)
    }

    function maximizedGroupId(): string {
        return dockCanvas.maximizedGroup
    }

    function themeMode(): string {
        if (Ui.Theme.preference === Ui.Theme.Dark) {
            return "dark"
        }
        if (Ui.Theme.preference === Ui.Theme.Light) {
            return "light"
        }
        return "system"
    }

    function setThemeMode(mode: string): bool {
        if (mode === "dark") {
            Ui.Theme.preference = Ui.Theme.Dark
            return true
        }
        if (mode === "light") {
            Ui.Theme.preference = Ui.Theme.Light
            return true
        }
        if (mode === "system") {
            Ui.Theme.preference = Ui.Theme.System
            return true
        }
        return false
    }

    function openScriptInPanel(scriptId: string): void {
        dockCanvas.revealPanel("scripts")
        if (scriptsHost.item) {
            scriptsHost.item.selectScript(scriptId)
        }
    }

    function toggleMaximizeFocusedGroup(): void {
        if (dockCanvas.maximizedGroup.length > 0) {
            dockCanvas.maximizedGroup = ""
            return
        }
        const win = root.Window.window
        const focused = (win && win.activeFocusItem !== win.contentItem) ? win.activeFocusItem : null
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

    function executeCommand(commandId: string): void {
        if (commandId === "editor.save") {
            root.saveWithFeedback()
        } else if (commandId === "editor.undo") {
            root.editor.undo()
        } else if (commandId === "editor.redo") {
            root.editor.redo()
        } else if (commandId === "editor.commandPalette") {
            commandPaletteDialog.open()
        } else if (commandId === "editor.shortcuts") {
            shortcutsDialog.open()
        } else if (commandId === "play.toggle") {
            root.editor.togglePlayPause()
        } else if (commandId === "play.step") {
            root.editor.step()
        } else if (commandId === "play.stop") {
            root.editor.stop()
        } else if (commandId === "play.restart") {
            root.editor.restartPlay()
        } else if (commandId === "play.external") {
            root.launchExternalPlayerWithFeedback()
        } else if (commandId === "play.saveState") {
            if (root.editor.savePlayState()) {
                toast.show(qsTr("Play state saved"))
            }
        } else if (commandId === "play.loadState") {
            if (root.editor.loadPlayState()) {
                toast.show(qsTr("Play state loaded"))
            }
        } else if (commandId === "edit.copy") {
            if (root.editor.copySelection()) {
                toast.show(qsTr("Copied selection"))
            }
        } else if (commandId === "edit.paste") {
            root.editor.pasteSelection()
        } else if (commandId === "edit.duplicate") {
            root.editor.duplicateSelection()
        } else if (commandId === "edit.delete") {
            root.editor.deleteSelection()
        } else if (commandId === "edit.selectAll") {
            root.editor.selectAll()
        } else if (commandId === "tool.move") {
            root.editor.transformTool = "translate"
        } else if (commandId === "tool.rotate") {
            root.editor.transformTool = "rotate"
        } else if (commandId === "tool.scale") {
            root.editor.transformTool = "scale"
        } else if (commandId === "tool.toggleSpace") {
            root.editor.coordinateSpace = root.editor.coordinateSpace === "world" ? "local" : "world"
        } else if (commandId === "tool.toggleSnap") {
            root.editor.snapEnabled = !root.editor.snapEnabled
        } else if (commandId === "tool.alignGround") {
            root.editor.alignSelectionToGround()
        } else if (commandId === "view.frameSelection") {
            root.editor.frameSelection()
        } else if (commandId === "view.front") {
            root.editor.setCameraPreset("front")
        } else if (commandId === "view.back") {
            root.editor.setCameraPreset("back")
        } else if (commandId === "view.right") {
            root.editor.setCameraPreset("right")
        } else if (commandId === "view.left") {
            root.editor.setCameraPreset("left")
        } else if (commandId === "view.top") {
            root.editor.setCameraPreset("top")
        } else if (commandId === "view.bottom") {
            root.editor.setCameraPreset("bottom")
        } else if (commandId === "view.toggleOrtho") {
            root.editor.orthographic = !root.editor.orthographic
        } else if (commandId === "panel.hierarchy") {
            root.togglePanel("hierarchy")
        } else if (commandId === "panel.inspector") {
            root.togglePanel("inspector")
        } else if (commandId === "panel.assets") {
            root.togglePanel("assets")
        } else if (commandId === "panel.scripts") {
            root.togglePanel("scripts")
        } else if (commandId === "panel.console") {
            root.togglePanel("console")
        } else if (commandId === "panel.profiler") {
            root.togglePanel("profiler")
        } else if (commandId === "panel.animationGraph") {
            root.togglePanel("animation-graph")
        } else if (commandId === "panel.assistant") {
            root.togglePanel("assistant")
        } else if (commandId === "dock.maximize") {
            root.toggleMaximizeFocusedGroup()
        }
    }

    function fileUrlToLocalPath(fileUrl: url): string {
        const text = String(fileUrl)
        if (text.startsWith("file://")) {
            return decodeURIComponent(text.slice(7))
        }
        return text
    }

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfaceCanvas
    }

    Dock.DockLayoutStore {
        id: dockStore
        Component.onCompleted: {
            dockStore.registerPanel("viewport", qsTr("Viewport"), "viewInAr", "viewport")
            dockStore.registerPanel("hierarchy", qsTr("Hierarchy"), "accountTree", "left")
            dockStore.registerPanel("inspector", qsTr("Inspector"), "tune", "right")
            dockStore.registerPanel("scripts", qsTr("Scripts"), "code", "bottom")
            dockStore.registerPanel("assets", qsTr("Assets"), "collectionsOutlined", "bottom")
            dockStore.registerPanel("console", qsTr("Console"), "article", "bottom")
            dockStore.registerPanel("profiler", qsTr("Profiler"), "showChart", "bottom")
            dockStore.registerPanel("animation-graph", qsTr("Animation"), "hub", "bottom")
            dockStore.registerPanel("assistant", qsTr("Assistant"), "autoAwesome", "right")
            dockStore.setAvailableIds([
                "hierarchy",
                "viewport",
                "inspector",
                "scripts",
                "assets",
                "console",
                "profiler",
                "animation-graph",
                "assistant"
            ])
            root.editor.registerShellBridge(root, dockStore)
        }
    }

    Shortcut {
        sequence: "Ctrl+Shift+K"
        onActivated: commandPaletteDialog.open()
    }

    Shortcut {
        sequences: [StandardKey.Save]
        onActivated: root.saveWithFeedback()
    }

    Shortcut {
        sequence: "Ctrl+Shift+P"
        enabled: root.editor.externalPlayerAvailable
        onActivated: root.launchExternalPlayerWithFeedback()
    }

    Shortcut {
        sequences: [StandardKey.Undo]
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.undo()
    }

    Shortcut {
        sequences: [StandardKey.Redo]
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.redo()
    }

    Shortcut {
        sequences: [StandardKey.Copy]
        enabled: !root.textInputFocused && root.editor.hasSelection && (!root.editor.playing || root.editor.paused)
        onActivated: {
            if (root.editor.copySelection()) {
                toast.show(qsTr("Copied selection"))
            }
        }
    }

    Shortcut {
        sequences: [StandardKey.Paste]
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.pasteSelection()
    }

    Shortcut {
        sequence: "Ctrl+D"
        enabled: !root.textInputFocused && root.editor.hasSelection && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.duplicateSelection()
    }

    Shortcut {
        sequences: [StandardKey.SelectAll]
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.selectAll()
    }

    Shortcut {
        sequences: ["Delete", "Backspace"]
        enabled: !root.textInputFocused && root.editor.hasSelection && (!root.editor.playing || root.editor.paused)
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
        enabled: !root.textInputFocused && root.editor.hasSelection && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.frameSelection()
    }

    Shortcut {
        sequence: "End"
        enabled: !root.textInputFocused && root.editor.hasSelection && (!root.editor.playing || root.editor.paused)
        onActivated: root.editor.alignSelectionToGround()
    }

    Shortcut {
        sequence: "Escape"
        enabled: !root.editor.playing || root.editor.paused
        onActivated: root.cancelActiveViewportDrag()
    }

    Shortcut {
        sequence: "Shift+Space"
        enabled: !root.textInputFocused && (!root.editor.playing || root.editor.paused)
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
            scriptsVisible: root.scriptsShown
            assetsVisible: root.assetsShown
            consoleVisible: root.consoleShown
            profilerVisible: root.profilerShown
            animationGraphVisible: root.animationGraphShown
            assistantVisible: root.assistantShown
            onOpenRequested: openFileDialog.open()
            onSaveRequested: root.saveWithFeedback()
            onLaunchExternalPlayerRequested: root.launchExternalPlayerWithFeedback()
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
            onToggleScriptsRequested: root.togglePanel("scripts")
            onToggleAssetsRequested: root.togglePanel("assets")
            onToggleConsoleRequested: root.togglePanel("console")
            onToggleProfilerRequested: root.togglePanel("profiler")
            onToggleAnimationGraphRequested: root.togglePanel("animation-graph")
            onToggleAssistantRequested: root.togglePanel("assistant")
            onCommandPaletteRequested: commandPaletteDialog.open()
            onShortcutsRequested: shortcutsDialog.open()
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
                    onEditScriptRequested: scriptId => root.openScriptInPanel(scriptId)
                }
            }

            Dock.StablePanelHost {
                id: scriptsHost
                objectName: "host_scripts"
                dock: dockCanvas
                panelId: "scripts"
                sourceComponent: ScriptsPanel {
                    editor: root.editor
                }
            }

            Dock.StablePanelHost {
                id: assetsHost
                objectName: "host_assets"
                dock: dockCanvas
                panelId: "assets"
                sourceComponent: AssetsPanel {
                    editor: root.editor
                }
            }

            Dock.StablePanelHost {
                id: consoleHost
                objectName: "host_console"
                dock: dockCanvas
                panelId: "console"
                sourceComponent: ConsolePanel {
                    editor: root.editor
                }
            }

            Dock.StablePanelHost {
                id: profilerHost
                objectName: "host_profiler"
                dock: dockCanvas
                panelId: "profiler"
                sourceComponent: ProfilerPanel {
                    editor: root.editor
                    onJsonExported: jsonText => {
                        root.lastExportedProfileJson = jsonText
                        toast.show(qsTr("Exported profile JSON (%1 bytes)").arg(jsonText.length))
                    }
                }
            }

            Dock.StablePanelHost {
                id: animationGraphHost
                objectName: "host_animation_graph"
                dock: dockCanvas
                panelId: "animation-graph"
                sourceComponent: AnimationGraphPanel {
                    editor: root.editor
                }
            }

            Dock.StablePanelHost {
                id: assistantHost
                objectName: "host_assistant"
                dock: dockCanvas
                panelId: "assistant"
                sourceComponent: GameAssistantPanel {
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

    Commands.CommandPaletteDialog {
        id: commandPaletteDialog
        registry: root.editor.commandRegistry
        onCommandTriggered: commandId => root.executeCommand(commandId)
    }

    Commands.ShortcutsDialog {
        id: shortcutsDialog
        registry: root.editor.commandRegistry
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
                        closeDialog.close()
                        // The window closes once the draft is gone and the saved file is shown.
                        if (root.editor.discardDraft()) {
                            root.closeAfter = "discard"
                        } else {
                            root.closeWindowNow()
                        }
                    }
                }

                Ui.EditorButton {
                    objectName: "closeDialogSave"
                    text: qsTr("Save")
                    variant: Ui.EditorButton.Primary
                    onClicked: {
                        if (root.editor.save()) {
                            root.closeAfter = "save"
                            closeDialog.close()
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
