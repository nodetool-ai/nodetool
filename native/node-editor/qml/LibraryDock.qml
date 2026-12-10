import QtQuick
import NodeTool.Media as Media
import NodeTool.ProjectFolder as Folder

// The Library dock: the shared asset library panel with the editor's
// bindings. The rail closes it, the status model connects and reports, the
// tab's AssetPickerController uploads imported files, and the tab's project
// folder shows under the toolbar. A tile drag goes to the window through
// LibraryBrowser::dragRequested.
Media.LibraryPanel {
    id: root
    required property PanelLayout panels
    required property StatusModel status
    // The tab's AssetPickerController, which uploads imported files.
    required property QtObject assets
    // The folder of the tab's project, or null in a host that shows none.
    property ProjectFolder folder: null
    notice: root.folder !== null ? folderNotice : null
    onCloseRequested: root.panels.toggleLibrary()
    onConnectRequested: root.status.connectServer()
    onReportRequested: (title, message) => root.status.reportError(title, message)
    onImportRequested: files => files.forEach((file, index) => root.assets.upload("library-import:" + index, "asset", file))
    Component {
        id: folderNotice
        Folder.ProjectFolderNotice {
            folderState: root.folder.folderState
            folderPath: root.folder.folderPath
            projectName: root.folder.projectName
            revealable: root.folder.revealable
            revealLabel: root.folder.revealLabel
            locateError: root.folder.locateError
            busy: root.folder.busy
            onRevealRequested: root.folder.reveal()
            onLocateRequested: folder => root.folder.locate(folder)
        }
    }
    Connections {
        target: root.assets
        function onUploaded(key) { if (key.startsWith("library-import:")) root.library.refresh() }
        function onFailed(key, message) { if (key.startsWith("library-import:")) root.importError = message }
    }
}
