pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.Game 1.0
import NodeTool.Files
import NodeTool.ProjectFolder as Folder
import NodeTool.UiPrimitives as Ui

// Project folder tree for the game editor: wraps the shared NodeTool.Files
// FilesPanel with the project folder notice and optional Qt Multimedia preview.
Item {
    id: root
    objectName: "gameFilesPanel"

    required property EditorController editor

    FilesPanel {
        id: filesView
        objectName: "gameFilesView"
        anchors.fill: parent
        files: root.editor.workspace.projectFiles
        closable: false
        onRetryRequested: root.editor.workspace.refreshProjects()

        noticeDelegate: Component {
            Folder.ProjectFolderNotice {
                id: notice
                folderState: root.editor.workspace.folderState
                folderPath: root.editor.workspace.activeProjectFolderPath
                projectName: root.editor.workspace.activeProjectName
                revealable: root.editor.workspace.revealable
                revealLabel: root.editor.workspace.revealLabel
                showRevealButton: false
                showNoFolder: false
                onRevealRequested: root.editor.workspace.revealProjectFolder()
                onLocateRequested: folder => root.editor.workspace.openLocalFolder(folder)
            }
        }

        previewDelegate: Component {
            Item {
                id: previewHost
                objectName: "gameFilesPreviewHost"
                property url source
                property string kind

                Loader {
                    anchors.fill: parent
                    active: root.editor.hasMediaPlayer && previewHost.source.toString().length > 0 && previewHost.kind === "audio"
                    source: active ? "AudioPreviewEmbed.qml" : ""
                    onLoaded: {
                        if (item) {
                            item.source = Qt.binding(() => previewHost.source)
                            item.label = Qt.binding(() => root.editor.workspace.projectFiles.previewName)
                            item.compact = true
                        }
                    }
                }

                Ui.Icon {
                    anchors.centerIn: parent
                    visible: !root.editor.hasMediaPlayer || previewHost.kind !== "audio"
                    name: previewHost.kind === "audio" ? "audiotrack" : "movie"
                    size: Ui.Metrics.xxxl
                    tone: Ui.Text.Secondary
                }
            }
        }
    }
}
