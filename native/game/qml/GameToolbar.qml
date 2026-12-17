pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.Dock as Dock
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "gameToolbar"

    required property EditorController editor
    required property Dock.DockLayoutStore dockStore
    property bool hierarchyVisible: true
    property bool inspectorVisible: true
    property bool filesVisible: false
    property bool libraryVisible: false
    property bool scriptsVisible: true
    property bool assetsVisible: false
    property bool consoleVisible: false
    property bool profilerVisible: false
    property bool animationGraphVisible: false
    property bool assistantVisible: false

    signal openRequested()
    signal openProjectFolderRequested()
    signal saveRequested()
    signal launchExternalPlayerRequested()
    signal savePlayStateRequested()
    signal loadPlayStateRequested()
    signal toggleHierarchyRequested()
    signal toggleInspectorRequested()
    signal toggleFilesRequested()
    signal toggleLibraryRequested()
    signal toggleScriptsRequested()
    signal toggleAssetsRequested()
    signal toggleConsoleRequested()
    signal toggleProfilerRequested()
    signal toggleAnimationGraphRequested()
    signal toggleAssistantRequested()
    signal commandPaletteRequested()
    signal shortcutsRequested()

    color: Ui.Theme.surfacePanel
    implicitHeight: Math.max(Ui.Metrics.comfortable + Ui.Metrics.xs, barRow.implicitHeight + Ui.Metrics.sm)

    Accessible.role: Accessible.ToolBar
    Accessible.name: qsTr("Game editor toolbar")

    RowLayout {
        id: barRow
        anchors.fill: parent
        anchors.leftMargin: Ui.Metrics.sm
        anchors.rightMargin: Ui.Metrics.sm
        spacing: Ui.Metrics.xs

        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Ui.Metrics.micro

            ProjectSelector {
                workspace: root.editor.workspace
                onOpenFolderRequested: root.openProjectFolderRequested()
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.Icon {
                name: "viewInAr"
                size: Ui.Metrics.iconSm
                tone: Ui.Text.Secondary
            }

            Ui.Text {
                objectName: "documentTitleText"
                text: root.editor.documentTitle.length > 0 ? root.editor.documentTitle : qsTr("Untitled Game")
                role: Ui.Typography.SansLabel
                weight: Font.Medium
                tight: true
                elide: Text.ElideRight
                Layout.maximumWidth: Ui.Metrics.xxxl * 5
            }

            Ui.Chip {
                objectName: "saveStateChip"
                variant: Ui.Chip.Tone
                text: root.editor.saveState
                tone: root.editor.dirty ? Ui.Text.Warning : Ui.Text.Success
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.ToolbarIconButton {
                objectName: "openButton"
                iconName: "folderOutlined"
                accessibleName: qsTr("Open game document")
                onClicked: root.openRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "saveButton"
                iconName: "saveOutlined"
                accessibleName: qsTr("Save game document")
                shortcutText: "Mod+S"
                onClicked: root.saveRequested()
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.ToolbarIconButton {
                objectName: "undoButton"
                iconName: "undo"
                accessibleName: qsTr("Undo")
                shortcutText: "Mod+Z"
                enabled: root.editor.canUndo
                onClicked: root.editor.undo()
            }

            Ui.ToolbarIconButton {
                objectName: "redoButton"
                iconName: "redo"
                accessibleName: qsTr("Redo")
                shortcutText: "Mod+Shift+Z"
                enabled: root.editor.canRedo
                onClicked: root.editor.redo()
            }

            Item {
                Layout.fillWidth: true
            }
        }

        RowLayout {
            spacing: Ui.Metrics.micro
            Accessible.role: Accessible.Grouping
            Accessible.name: qsTr("Play controls")

            Ui.ToolbarIconButton {
                objectName: "playButton"
                iconName: root.editor.playing && !root.editor.paused ? "pause" : "playArrow"
                accessibleName: root.editor.playing && !root.editor.paused ? qsTr("Pause") : qsTr("Play")
                active: root.editor.playing
                variant: root.editor.playing ? Ui.EditorButton.Primary : Ui.EditorButton.Flat
                onClicked: root.editor.togglePlayPause()
            }

            Ui.ToolbarIconButton {
                objectName: "stepButton"
                iconName: "skipNext"
                accessibleName: qsTr("Step one tick")
                enabled: root.editor.playing && root.editor.paused
                onClicked: root.editor.step()
            }

            Ui.ToolbarIconButton {
                objectName: "stopButton"
                iconName: "stop"
                accessibleName: qsTr("Stop")
                enabled: root.editor.playing
                onClicked: root.editor.stop()
            }

            Ui.ToolbarIconButton {
                objectName: "restartButton"
                iconName: "restartAlt"
                accessibleName: qsTr("Restart from tick 0")
                enabled: root.editor.playing
                onClicked: root.editor.restartPlay()
            }

            Ui.ToolbarIconButton {
                objectName: "playExternalButton"
                iconName: "openInNew"
                accessibleName: qsTr("Play in external window")
                shortcutText: "Mod+Shift+P"
                enabled: root.editor.externalPlayerAvailable
                onClicked: root.launchExternalPlayerRequested()
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.EditorButton {
                objectName: "multiplayer2pButton"
                density: Ui.EditorButton.Compact
                variant: root.editor.multiplayerRunning && root.editor.multiplayerPlayerCount === 2
                    ? Ui.EditorButton.Destructive
                    : Ui.EditorButton.Outlined
                text: root.editor.multiplayerRunning && root.editor.multiplayerPlayerCount === 2
                    ? qsTr("Stop 2P")
                    : qsTr("2P")
                accessibleName: qsTr("Launch or stop local 2-player multiplayer session")
                enabled: root.editor.hasDocument
                onClicked: {
                    if (root.editor.multiplayerRunning && root.editor.multiplayerPlayerCount === 2) {
                        root.editor.stopLocalMultiplayer()
                    } else {
                        root.editor.launchLocalMultiplayer(2)
                    }
                }
            }

            Ui.EditorButton {
                objectName: "multiplayer4pButton"
                density: Ui.EditorButton.Compact
                variant: root.editor.multiplayerRunning && root.editor.multiplayerPlayerCount === 4
                    ? Ui.EditorButton.Destructive
                    : Ui.EditorButton.Outlined
                text: root.editor.multiplayerRunning && root.editor.multiplayerPlayerCount === 4
                    ? qsTr("Stop 4P")
                    : qsTr("4P")
                accessibleName: qsTr("Launch or stop local 4-player multiplayer session")
                enabled: root.editor.hasDocument
                onClicked: {
                    if (root.editor.multiplayerRunning && root.editor.multiplayerPlayerCount === 4) {
                        root.editor.stopLocalMultiplayer()
                    } else {
                        root.editor.launchLocalMultiplayer(4)
                    }
                }
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.ToolbarIconButton {
                objectName: "savePlayStateButton"
                iconName: "fileDownload"
                accessibleName: qsTr("Save play state")
                enabled: root.editor.playing
                onClicked: root.savePlayStateRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "loadPlayStateButton"
                iconName: "fileUpload"
                accessibleName: qsTr("Load play state")
                enabled: root.editor.playing
                onClicked: root.loadPlayStateRequested()
            }

            Ui.EditorButton {
                objectName: "applyPlayTransformButton"
                visible: root.editor.playing && root.editor.hasSelection
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Outlined
                text: qsTr("Apply")
                accessibleName: qsTr("Apply selected play transform")
                onClicked: root.editor.applySimulation()
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Ui.Metrics.micro

            Item {
                Layout.fillWidth: true
            }

            Ui.ToolbarIconButton {
                objectName: "toggleHierarchyButton"
                iconName: "accountTree"
                accessibleName: qsTr("Toggle hierarchy panel")
                active: root.hierarchyVisible
                onClicked: root.toggleHierarchyRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleInspectorButton"
                iconName: "tune"
                accessibleName: qsTr("Toggle inspector panel")
                active: root.inspectorVisible
                onClicked: root.toggleInspectorRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleFilesButton"
                iconName: "folderOutlined"
                accessibleName: qsTr("Toggle files panel")
                active: root.filesVisible
                onClicked: root.toggleFilesRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleLibraryButton"
                iconName: "collectionsOutlined"
                accessibleName: qsTr("Toggle library panel")
                active: root.libraryVisible
                onClicked: root.toggleLibraryRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleScriptsButton"
                iconName: "code"
                accessibleName: qsTr("Toggle scripts panel")
                active: root.scriptsVisible
                onClicked: root.toggleScriptsRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleAssetsButton"
                iconName: "collectionsOutlined"
                accessibleName: qsTr("Toggle assets panel")
                active: root.assetsVisible
                onClicked: root.toggleAssetsRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleConsoleButton"
                iconName: "article"
                accessibleName: qsTr("Toggle console panel")
                active: root.consoleVisible
                onClicked: root.toggleConsoleRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleProfilerButton"
                iconName: "showChart"
                accessibleName: qsTr("Toggle profiler panel")
                active: root.profilerVisible
                onClicked: root.toggleProfilerRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleAnimationGraphButton"
                visible: !root.editor.is2D
                iconName: "hub"
                accessibleName: qsTr("Toggle animation graph panel")
                active: root.animationGraphVisible
                onClicked: root.toggleAnimationGraphRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "toggleAssistantButton"
                visible: true
                iconName: "autoAwesome"
                accessibleName: qsTr("Toggle AI assistant panel")
                active: root.assistantVisible
                onClicked: root.toggleAssistantRequested()
            }

            Dock.DockLayoutMenu {
                store: root.dockStore
            }

            Ui.Separator {
                orientation: Qt.Vertical
                Layout.preferredHeight: Ui.Metrics.iconMd
            }

            Ui.ToolbarIconButton {
                objectName: "commandPaletteButton"
                iconName: "search"
                accessibleName: qsTr("Open command palette")
                shortcutText: "Mod+Shift+K"
                onClicked: root.commandPaletteRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "shortcutsButton"
                iconName: "keyboard"
                accessibleName: qsTr("Keyboard shortcuts")
                onClicked: root.shortcutsRequested()
            }

            Ui.ToolbarIconButton {
                objectName: "themeToggleButton"
                iconName: Ui.Theme.dark ? "sunny" : "darkMode"
                accessibleName: Ui.Theme.dark ? qsTr("Switch to light theme") : qsTr("Switch to dark theme")
                onClicked: Ui.Theme.preference = Ui.Theme.dark ? Ui.Theme.Light : Ui.Theme.Dark
            }
        }
    }

    Ui.Separator {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
    }
}
