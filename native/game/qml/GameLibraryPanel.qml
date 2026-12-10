pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Game 1.0
import NodeTool.Media as Media
import NodeTool.ProjectFolder as Folder

// Asset library dock panel for the game editor: wraps the shared NodeTool.Media
// LibraryPanel over GameWorkspaceModel's AssetLibrary and ProjectFolderNotice.
Item {
    id: root
    objectName: "gameLibraryPanel"

    required property EditorController editor
    signal closeRequested()

    Component.onCompleted: {
        if (root.editor.workspace.assetLibrary.configured) {
            root.editor.workspace.assetLibrary.refresh()
        }
    }

    Connections {
        target: root.editor.workspace
        function onHostChanged(): void {
            if (root.editor.workspace.assetLibrary.configured) {
                root.editor.workspace.assetLibrary.refresh()
            }
        }
    }

    Media.LibraryPanel {
        id: libraryView
        objectName: "gameLibraryView"
        anchors.fill: parent
        library: root.editor.workspace.assetLibrary
        importError: root.editor.workspace.importError
        notice: folderNoticeComponent
        onCloseRequested: root.closeRequested()
        onConnectRequested: root.editor.workspace.connectRequested()
        onImportRequested: files => root.editor.workspace.importLibraryFiles(files)
        onReportRequested: (title, message) => root.editor.workspace.reportError(title, message)
    }

    Component {
        id: folderNoticeComponent
        Folder.ProjectFolderNotice {
            folderState: root.editor.workspace.folderState
            folderPath: root.editor.workspace.activeProjectFolderPath
            projectName: root.editor.workspace.activeProjectName
            revealable: root.editor.workspace.revealable
            revealLabel: root.editor.workspace.revealLabel
            onRevealRequested: root.editor.workspace.revealProjectFolder()
            onLocateRequested: folder => root.editor.workspace.openLocalFolder(folder)
        }
    }
}
