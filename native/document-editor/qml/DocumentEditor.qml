pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.CodeEditor
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

Rectangle {
    id: root
    objectName: "documentEditor"

    DocumentController {
        id: defaultController
    }

    property DocumentController controller: defaultController
    property Component chatPanel: null
    property Component mediaPlayer: null
    property Component timelineEmbed: null
    property Component shotEmbed: null
    property Component scriptEmbed: null
    property Component model3dEmbed: null
    property Component embedPicker: null

    signal selectionAssistAsked(string instruction, string prompt)

    implicitWidth: Ui.Metrics.dialogWidth + Ui.Metrics.panelWidth
    implicitHeight: Ui.Metrics.dialogWidth
    color: Ui.Theme.surfaceCanvas

    function openSaveAsDialog(): void {
        saveAsDialog.openWithDefaults()
    }

    function commitActiveEdits(): void {
        const focused = Window.activeFocusItem
        if (focused && typeof focused.finishEdit === "function") {
            focused.finishEdit()
        } else if (focused) {
            focused.focus = false
        }
        if (root.controller.viewMode === "markdown" && markdownSourceEditor.draftText !== root.controller.sourceMarkdown) {
            markdownSourceEditor.commit()
        }
    }

    function openEmbedDialog(): void {
        embedDialog.openPicker()
    }

    function openGoogleDocImportDialog(): void {
        googleDocDialog.openImport()
    }

    function applyBlockHeadingShortcut(level: int): void {
        if (root.controller.restoring || root.controller.viewMode !== "formatted") {
            return
        }
        const row = root.controller.activeBlockRow >= 0
            ? root.controller.activeBlockRow
            : (root.controller.blocks.count > 0 ? 0 : -1)
        if (row < 0) {
            return
        }
        if (level === 0) {
            root.controller.blocks.setBlockKind(row, "paragraph", 0)
        } else {
            root.controller.blocks.setBlockKind(row, "heading", level)
        }
    }

    function applyBlockListShortcut(listType: string): void {
        if (root.controller.restoring || root.controller.viewMode !== "formatted") {
            return
        }
        const row = root.controller.activeBlockRow >= 0
            ? root.controller.activeBlockRow
            : (root.controller.blocks.count > 0 ? 0 : -1)
        if (row >= 0) {
            root.controller.blocks.toggleListType(row, listType)
        }
    }

    Connections {
        target: root.controller
        function onScrollToBlockRequested(row: int, blockId: string): void {
            blockCanvas.scrollToRow(row)
        }
    }

    // Scoped global shortcuts (do not leak to sibling panes in a host window).
    Shortcut {
        sequences: [StandardKey.Save]
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.controller.requestManualSnapshot()
    }
    Shortcut {
        sequences: [StandardKey.Undo]
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && root.controller.canUndo) root.controller.undo()
    }
    Shortcut {
        sequences: [StandardKey.Redo]
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && root.controller.canRedo) root.controller.redo()
    }
    Shortcut {
        sequence: "Ctrl+B"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && blockCanvas.activeHelper) blockCanvas.activeHelper.toggleBold()
    }
    Shortcut {
        sequence: "Ctrl+I"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && blockCanvas.activeHelper) blockCanvas.activeHelper.toggleItalic()
    }
    Shortcut {
        sequence: "Ctrl+Shift+X"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && blockCanvas.activeHelper) blockCanvas.activeHelper.toggleStrikethrough()
    }
    Shortcut {
        sequence: "Ctrl+E"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && blockCanvas.activeHelper) blockCanvas.activeHelper.toggleInlineCode()
    }
    Shortcut {
        sequence: "Ctrl+K"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: if (!root.controller.restoring && blockCanvas.activeHelper) linkPopover.openForHelper(blockCanvas.activeHelper, toolbar)
    }
    Shortcut {
        sequence: "Ctrl+Alt+0"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockHeadingShortcut(0)
    }
    Shortcut {
        sequence: "Ctrl+Alt+1"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockHeadingShortcut(1)
    }
    Shortcut {
        sequence: "Ctrl+Alt+2"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockHeadingShortcut(2)
    }
    Shortcut {
        sequence: "Ctrl+Alt+3"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockHeadingShortcut(3)
    }
    Shortcut {
        sequence: "Ctrl+Shift+7"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockListShortcut("numbered")
    }
    Shortcut {
        sequence: "Ctrl+Shift+8"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockListShortcut("bullet")
    }
    Shortcut {
        sequence: "Ctrl+Shift+9"
        context: Qt.WidgetWithChildrenShortcut
        onActivated: root.applyBlockListShortcut("check")
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        // Top bar
        Ui.Surface {
            id: topBar
            objectName: "documentTopBar"
            Layout.fillWidth: true
            variant: Ui.Surface.Panel
            implicitHeight: topBarRow.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

            RowLayout {
                id: topBarRow
                anchors.fill: parent
                anchors.leftMargin: Ui.Metrics.md
                anchors.rightMargin: Ui.Metrics.md
                anchors.topMargin: Ui.Metrics.sm
                anchors.bottomMargin: Ui.Metrics.sm
                spacing: Ui.Metrics.sm

                DocumentTitleHeader {
                    id: titleHeader
                    Layout.fillWidth: true
                    Layout.minimumWidth: Ui.Metrics.touch * 3
                    controller: root.controller
                    readOnly: root.controller.restoring
                }

                Ui.Chip {
                    objectName: "documentStatusChip"
                    visible: root.controller.restoring || root.controller.saving || root.controller.dirty
                    variant: Ui.Chip.Tone
                    tone: (root.controller.restoring || root.controller.saving) ? Ui.Text.Info : Ui.Text.Secondary
                    text: root.controller.restoring ? qsTr("Restoring") : (root.controller.saving ? qsTr("Saving") : qsTr("Edited"))
                }

                Ui.SegmentedControl {
                    id: viewModeControl
                    objectName: "documentViewModeControl"
                    variant: Ui.SegmentedControl.Tray
                    density: Ui.EditorButton.Compact
                    accessibleName: qsTr("Document view mode")
                    value: root.controller.viewMode
                    options: [
                        { label: qsTr("Formatted"), value: "formatted", objectName: "viewModeFormatted" },
                        { label: qsTr("Markdown"), value: "markdown", objectName: "viewModeMarkdown" }
                    ]
                    onValueCommitted: v => root.controller.setViewMode(String(v))
                }

                DocumentDisplayControls {
                    controller: root.controller
                }

                Ui.Separator {
                    orientation: Qt.Vertical
                    Layout.preferredHeight: Ui.Metrics.iconMd
                }

                Ui.ToolbarIconButton {
                    objectName: "documentManualSnapshotButton"
                    iconName: "saveOutlined"
                    accessibleName: qsTr("Save snapshot")
                    description: qsTr("Save a manual snapshot of this document")
                    shortcutText: "Mod+S"
                    onClicked: root.controller.requestManualSnapshot()
                }

                Ui.ToolbarIconButton {
                    objectName: "documentSnapshotsModeButton"
                    iconName: "history"
                    active: root.controller.snapshotsMode
                    accessibleName: qsTr("Toggle snapshots history")
                    description: qsTr("Browse and compare document snapshots")
                    onClicked: root.controller.setSnapshotsMode(!root.controller.snapshotsMode)
                }

                Ui.ToolbarIconButton {
                    objectName: "documentSaveAsButton"
                    iconName: "fileDownload"
                    accessibleName: qsTr("Save as")
                    description: qsTr("Export document to another format or location")
                    onClicked: saveAsDialog.openWithDefaults()
                }

                Ui.ToolbarIconButton {
                    objectName: "documentGoogleDocImportButton"
                    iconName: "fileUpload"
                    accessibleName: qsTr("Import Google Doc")
                    description: qsTr("Import a Google Doc into Markdown")
                    onClicked: googleDocDialog.openImport()
                }

                Ui.ToolbarIconButton {
                    objectName: "documentSidePanelToggleButton"
                    iconName: "panelRight"
                    active: root.controller.sidePanelOpen
                    accessibleName: qsTr("Toggle side panel")
                    description: qsTr("Show or hide chat and structure panel")
                    onClicked: root.controller.setSidePanelOpen(!root.controller.sidePanelOpen)
                }
            }
        }

        // Formatting toolbar (Formatted mode only)
        DocumentToolbar {
            id: toolbar
            visible: root.controller.viewMode === "formatted"
            enabled: !root.controller.restoring
            Layout.fillWidth: true
            controller: root.controller
            activeHelper: blockCanvas.activeHelper
            onLinkRequested: anchorItem => linkPopover.openForHelper(blockCanvas.activeHelper, anchorItem)
            onEmbedRequested: embedDialog.openPicker()
        }

        // Status banners stack
        ColumnLayout {
            id: bannersColumn
            Layout.fillWidth: true
            Layout.leftMargin: Ui.Metrics.md
            Layout.rightMargin: Ui.Metrics.md
            Layout.topMargin: visible ? Ui.Metrics.sm : 0
            spacing: Ui.Metrics.xs
            visible: root.controller.saveError !== ""
                || root.controller.hasConflicts
                || root.controller.hasChanges
                || root.controller.hasProposal
                || root.controller.hasQueuedProposal

            Ui.Banner {
                objectName: "documentSaveErrorBanner"
                visible: root.controller.saveError !== ""
                Layout.fillWidth: true
                status: Ui.Status.Error
                message: root.controller.saveError
                retryable: true
                onRetryRequested: root.controller.flush()
            }

            ColumnLayout {
                id: conflictContainer
                objectName: "documentConflictBannerGroup"
                visible: root.controller.hasConflicts
                Layout.fillWidth: true
                spacing: Ui.Metrics.xs

                Ui.Banner {
                    objectName: "documentConflictBanner"
                    Layout.fillWidth: true
                    status: Ui.Status.Warning
                    message: root.controller.conflicts.count === 1
                        ? qsTr("1 merge conflict requires resolution.")
                        : qsTr("%1 merge conflicts require resolution.").arg(root.controller.conflicts.count)
                }

                ListView {
                    id: conflictList
                    objectName: "documentConflictList"
                    Layout.fillWidth: true
                    Layout.preferredHeight: Math.min(Ui.Metrics.touch * 3, contentHeight)
                    clip: true
                    spacing: Ui.Metrics.xs
                    boundsBehavior: Flickable.StopAtBounds
                    model: root.controller.conflicts

                    Ui.ScrollBar.vertical: Ui.ScrollBar {}

                    delegate: Ui.Surface {
                        id: conflictRow
                        required property int index
                        required property string blockId
                        required property string reason
                        required property string draftText
                        required property string incomingText

                        objectName: "conflictRow_" + index
                        width: conflictList.width
                        variant: Ui.Surface.Panel
                        implicitHeight: conflictRowLayout.implicitHeight + Ui.Metrics.sm + Ui.Metrics.sm

                        RowLayout {
                            id: conflictRowLayout
                            anchors.fill: parent
                            anchors.margins: Ui.Metrics.sm
                            spacing: Ui.Metrics.sm

                            Ui.Chip {
                                variant: Ui.Chip.Tone
                                tone: Ui.Text.Warning
                                text: conflictRow.reason !== "" ? conflictRow.reason : qsTr("conflict")
                            }

                            Ui.Text {
                                Layout.fillWidth: true
                                text: conflictRow.incomingText !== "" ? conflictRow.incomingText : conflictRow.draftText
                                role: Ui.Typography.SansCaption
                                elide: Text.ElideRight
                                tight: true
                            }

                            Ui.EditorButton {
                                objectName: "conflictAcceptIncoming_" + conflictRow.index
                                density: Ui.EditorButton.Compact
                                variant: Ui.EditorButton.Primary
                                enabled: !root.controller.restoring
                                text: qsTr("Accept Incoming")
                                onClicked: root.controller.acceptConflictIncoming(conflictRow.blockId)
                            }

                            Ui.EditorButton {
                                objectName: "conflictKeepDraft_" + conflictRow.index
                                density: Ui.EditorButton.Compact
                                variant: Ui.EditorButton.Default
                                enabled: !root.controller.restoring
                                text: qsTr("Keep Draft")
                                onClicked: root.controller.keepConflictDraft(conflictRow.blockId)
                            }
                        }
                    }
                }
            }

            DocumentChangesBar {
                Layout.fillWidth: true
                controller: root.controller
            }

            DocumentProposalPanel {
                Layout.fillWidth: true
                controller: root.controller
            }
        }

        // Main body: primary editor + optional snapshot viewer + optional right column
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            // Left / Primary pane
            Item {
                id: primaryPane
                objectName: "documentPrimaryPane"
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: Ui.Metrics.panelWidth
                Layout.preferredWidth: Ui.Metrics.dialogWidth
                clip: true

                // Kept mounted while switching view modes so scroll and helper state survive.
                DocumentBlockCanvas {
                    id: blockCanvas
                    anchors.fill: parent
                    visible: root.controller.viewMode === "formatted"
                    controller: root.controller
                    blocksModel: root.controller.blocks
                    readOnly: root.controller.restoring
                    zoom: root.controller.zoom
                    paperTheme: root.controller.paperTheme
                    mediaPlayer: root.mediaPlayer
                    timelineEmbed: root.timelineEmbed
                    shotEmbed: root.shotEmbed
                    scriptEmbed: root.scriptEmbed
                    model3dEmbed: root.model3dEmbed
                    onSelectionAssistRequested: anchorItem => assistPopover.openAtAnchor(anchorItem)
                }

                CodeEditor {
                    id: markdownSourceEditor
                    objectName: "documentMarkdownSourceEditor"
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.md
                    visible: root.controller.viewMode === "markdown"
                    readOnly: root.controller.restoring
                    language: "markdown"
                    value: root.controller.sourceMarkdown
                    accessibleName: qsTr("Markdown source editor")
                    onValuePreviewed: v => root.controller.setSourceMarkdown(v)
                    onValueCommitted: v => root.controller.setSourceMarkdown(v)
                    externalHistory: true
                    onUndoRequested: if (!root.controller.restoring && root.controller.canUndo) root.controller.undo()
                    onRedoRequested: if (!root.controller.restoring && root.controller.canRedo) root.controller.redo()
                }
            }

            Ui.Separator {
                visible: root.controller.snapshotsMode
                orientation: Qt.Vertical
                Layout.fillHeight: true
            }

            // Center pane: read-only snapshot viewer (3-panel snapshots mode)
            DocumentSnapshotViewer {
                id: snapshotViewer
                visible: root.controller.snapshotsMode
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: Ui.Metrics.panelWidth
                Layout.preferredWidth: Ui.Metrics.dialogWidth
                clip: true
                controller: root.controller
                mediaPlayer: root.mediaPlayer
                timelineEmbed: root.timelineEmbed
                shotEmbed: root.shotEmbed
                scriptEmbed: root.scriptEmbed
                model3dEmbed: root.model3dEmbed
            }

            Ui.Separator {
                visible: root.controller.sidePanelOpen || root.controller.snapshotsMode
                orientation: Qt.Vertical
                Layout.fillHeight: true
            }

            // Right column: snapshots list (when in snapshots mode) stacked above side panel
            ColumnLayout {
                id: rightColumn
                objectName: "documentRightColumn"
                visible: root.controller.sidePanelOpen || root.controller.snapshotsMode
                Layout.fillWidth: false
                Layout.minimumWidth: Ui.Metrics.panelWidth
                Layout.preferredWidth: Ui.Metrics.panelWidth
                Layout.maximumWidth: Ui.Metrics.panelWidth
                Layout.fillHeight: true
                spacing: 0

                DocumentSnapshotsList {
                    visible: root.controller.snapshotsMode
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    controller: root.controller
                }

                Ui.Separator {
                    visible: root.controller.snapshotsMode && root.controller.sidePanelOpen
                    Layout.fillWidth: true
                }

                DocumentSidePanel {
                    visible: root.controller.sidePanelOpen
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    controller: root.controller
                    chatPanel: root.chatPanel
                    onSnapshotBlockSelected: blockId => snapshotViewer.scrollToBlock(blockId)
                }
            }
        }
    }

    DocumentInsertLinkPopover {
        id: linkPopover
    }

    DocumentSelectionAssistPopover {
        id: assistPopover
        controller: root.controller
        onAskRequested: (instruction, prompt) => root.selectionAssistAsked(instruction, prompt)
    }

    DocumentSaveAsDialog {
        id: saveAsDialog
        controller: root.controller
    }

    DocumentEmbedDialog {
        id: embedDialog
        controller: root.controller
        embedPicker: root.embedPicker
    }

    GoogleDocImportDialog {
        id: googleDocDialog
        controller: root.controller
    }
}
