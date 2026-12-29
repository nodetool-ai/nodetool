pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import NodeTool.DocumentEditor
import NodeTool.UiPrimitives as Ui

TestCase {
    id: testCase
    name: "DocumentEditorQml"
    visible: true
    when: windowShown
    width: 1200
    height: 800

    DocumentController {
        id: ctrl
    }

    DocumentEditor {
        id: editor
        anchors.fill: parent
        controller: ctrl
    }

    SignalSpy { id: renameSpy; target: ctrl; signalName: "renameRequested" }
    SignalSpy { id: saveAsSpy; target: ctrl; signalName: "saveAsRequested" }
    SignalSpy { id: googleDocSpy; target: ctrl; signalName: "googleDocImportRequested" }
    SignalSpy { id: scrollSpy; target: ctrl; signalName: "scrollToBlockRequested" }
    SignalSpy { id: manualSnapshotSpy; target: ctrl; signalName: "manualSnapshotRequested" }
    SignalSpy { id: openResourceSpy; target: ctrl; signalName: "openResourceRequested" }

    readonly property string sampleDoc:
        "---\ntitle: Spec\n---\n\n" +
        "# Top Heading\n\n" +
        "Intro paragraph text.\n\n" +
        "## Details Section\n\n" +
        "- [ ] First task\n- [x] Done task\n\n" +
        "```js\nconst a = 1;\n```\n\n" +
        "| Col A | Col B |\n| --- | --- |\n| one | two |\n\n" +
        "---\n\n" +
        "![Hero](storyboard://sb1#shot=s2)\n"

    function init() {
        Ui.Theme.preference = Ui.Theme.Dark
        Ui.Theme.reducedMotion = true
        ctrl.setSnapshotsMode(false)
        ctrl.setSidePanelOpen(true)
        ctrl.setSidePanelTab("chat")
        ctrl.setViewMode("formatted")
        ctrl.resetZoom()
        ctrl.setPaperTheme("theme")
        ctrl.setDirectApply(false)
        ctrl.clearSnapshots()
        ctrl.dismissAllChanges()
        if (ctrl.hasProposal) {
            ctrl.rejectProposal()
        }
        ctrl.dismissQueuedProposal()
        ctrl.loadDocument("doc-qml-1", "Launch Plan.md", sampleDoc, "t1")
        renameSpy.clear()
        saveAsSpy.clear()
        googleDocSpy.clear()
        scrollSpy.clear()
        manualSnapshotSpy.clear()
        openResourceSpy.clear()
        wait(20)
    }

    function test_01_mounts_cleanly() {
        verify(editor !== null)
        compare(ctrl.title, "Launch Plan")
        compare(ctrl.extension, ".md")
        verify(ctrl.blocks.count >= 8)
        verify(findChild(editor, "documentTitleHeader") !== null)
        verify(findChild(editor, "documentToolbar") !== null)
        const canvas = findChild(editor, "documentBlockCanvas")
        const paper = findChild(editor, "documentPaperSheet")
        const rightCol = findChild(editor, "documentRightColumn")
        const sidePanel = findChild(editor, "documentSidePanel")
        verify(canvas !== null)
        verify(paper !== null)
        verify(rightCol !== null)
        verify(sidePanel !== null)
        verify(canvas.width >= 600, "canvas.width=" + canvas.width + " rightCol.width=" + rightCol.width + " sidePanel.width=" + sidePanel.width)
        verify(canvas.height >= 400, "canvas.height=" + canvas.height)
        verify(paper.width >= 500, "paper.width=" + paper.width)
        verify(rightCol.width <= Ui.Metrics.panelWidth + 1, "rightCol.width=" + rightCol.width + " panelWidth=" + Ui.Metrics.panelWidth)
    }

    function test_02_title_click_to_rename_preserves_body() {
        const beforeMarkdown = ctrl.sourceMarkdown
        const titleBtn = findChild(editor, "documentTitleButton")
        const titleField = findChild(editor, "documentTitleField")
        verify(titleBtn !== null)
        verify(titleField !== null)

        titleBtn.clicked()
        tryCompare(titleField, "visible", true)
        titleField.text = "Renamed Plan"
        titleField.accepted()

        tryCompare(renameSpy, "count", 1)
        compare(renameSpy.signalArguments[0][0], "Renamed Plan.md")
        compare(ctrl.title, "Renamed Plan")
        compare(ctrl.sourceMarkdown, beforeMarkdown)
    }

    function test_03_formatted_markdown_view_switch_preserves_block_ids() {
        const id0 = ctrl.blocks.blockIdAt(0)
        const id1 = ctrl.blocks.blockIdAt(1)
        const id2 = ctrl.blocks.blockIdAt(2)

        const markdownTab = findChild(editor, "viewModeMarkdown")
        const formattedTab = findChild(editor, "viewModeFormatted")
        const sourceEditor = findChild(editor, "documentMarkdownSourceEditor")
        const canvas = findChild(editor, "documentBlockCanvas")
        verify(markdownTab !== null)
        verify(formattedTab !== null)
        verify(sourceEditor !== null)
        verify(canvas !== null)

        ctrl.setViewMode("markdown")
        tryCompare(sourceEditor, "visible", true)
        compare(canvas.visible, false)

        const updated = ctrl.sourceMarkdown.replace("Intro paragraph text.", "Intro paragraph revised.")
        ctrl.setSourceMarkdown(updated)
        ctrl.setViewMode("formatted")
        tryCompare(canvas, "visible", true)
        compare(sourceEditor.visible, false)

        compare(ctrl.blocks.blockIdAt(0), id0)
        compare(ctrl.blocks.blockIdAt(1), id1)
        compare(ctrl.blocks.blockIdAt(2), id2)
        compare(ctrl.blocks.blockSourceAt(2), "Intro paragraph revised.")
    }

    function test_04_display_controls_zoom_and_paper_theme() {
        const zoomInBtn = findChild(editor, "documentZoomInButton")
        const zoomOutBtn = findChild(editor, "documentZoomOutButton")
        const zoomResetBtn = findChild(editor, "documentZoomResetButton")
        const paperSelect = findChild(editor, "documentPaperThemeSelect")
        verify(zoomInBtn !== null)
        verify(zoomOutBtn !== null)
        verify(zoomResetBtn !== null)
        verify(paperSelect !== null)

        zoomInBtn.clicked()
        compare(Math.round(ctrl.zoom * 100), 110)
        compare(zoomResetBtn.text, "110%")

        zoomOutBtn.clicked()
        zoomOutBtn.clicked()
        compare(Math.round(ctrl.zoom * 100), 90)
        compare(zoomResetBtn.text, "90%")

        zoomResetBtn.clicked()
        compare(Math.round(ctrl.zoom * 100), 100)

        paperSelect.valueCommitted("white")
        compare(ctrl.paperTheme, "white")
        paperSelect.valueCommitted("gray")
        compare(ctrl.paperTheme, "gray")
    }

    function test_05_toolbar_formatting_and_undo_redo() {
        ctrl.setActiveBlock(2)
        compare(ctrl.focusedBlockKind, "paragraph")

        const h2Btn = findChild(editor, "toolbarH2Button")
        const undoBtn = findChild(editor, "toolbarUndoButton")
        const redoBtn = findChild(editor, "toolbarRedoButton")
        const bulletBtn = findChild(editor, "toolbarBulletListButton")
        const ruleBtn = findChild(editor, "toolbarRuleButton")
        verify(h2Btn !== null)
        verify(undoBtn !== null)
        verify(redoBtn !== null)
        verify(bulletBtn !== null)
        verify(ruleBtn !== null)

        h2Btn.clicked()
        compare(ctrl.blocks.blockKindAt(2), "heading")
        compare(ctrl.blocks.headingLevelAt(2), 2)
        verify(ctrl.canUndo)

        undoBtn.clicked()
        compare(ctrl.blocks.blockKindAt(2), "paragraph")
        verify(ctrl.canRedo)

        redoBtn.clicked()
        compare(ctrl.blocks.blockKindAt(2), "heading")

        bulletBtn.clicked()
        compare(ctrl.blocks.blockKindAt(2), "list")
        compare(ctrl.blocks.listTypeAt(2), "bullet")

        const countBeforeRule = ctrl.blocks.count
        ruleBtn.clicked()
        compare(ctrl.blocks.count, countBeforeRule + 1)
    }

    function test_06_outline_panel_jumps_and_switches_to_formatted() {
        ctrl.setSidePanelTab("structure")
        ctrl.setViewMode("markdown")
        wait(20)

        const outlineList = findChild(editor, "documentOutlineList")
        verify(outlineList !== null)
        compare(ctrl.outline.count, 2)

        tryVerify(function() { return findChild(editor, "outlineRow_1") !== null })
        const secondHeadingRow = findChild(editor, "outlineRow_1")
        verify(secondHeadingRow !== null)
        secondHeadingRow.clicked()

        compare(ctrl.viewMode, "formatted")
        tryCompare(scrollSpy, "count", 1)
        compare(ctrl.activeBlockRow, 3)
    }

    function test_07_staged_proposal_and_changes_bar() {
        const base = ctrl.sourceMarkdown
        const proposed = base.replace("Intro paragraph text.", "Intro paragraph upgraded.")
        ctrl.receiveProposal("prop-1", "doc-qml-1", "th-1", "turn-1", base, proposed)
        wait(20)

        const proposalPanel = findChild(editor, "documentProposalPanel")
        const diffList = findChild(editor, "proposalDiffList")
        const draftEditor = findChild(editor, "proposalDraftEditor")
        const acceptBtn = findChild(editor, "proposalAcceptButton")
        verify(proposalPanel !== null)
        verify(proposalPanel.visible)
        verify(diffList !== null)
        verify(ctrl.proposalDiff.count > 0)

        // Switch to Edit mode and customize proposal draft.
        proposalPanel.mode = "edit"
        tryCompare(draftEditor, "visible", true)
        const edited = base.replace("Intro paragraph text.", "Intro paragraph custom.")
        ctrl.setProposalDraft(edited)
        compare(ctrl.proposalDraft, edited)

        // Accept proposal -> creates change marks bar.
        acceptBtn.clicked()
        compare(ctrl.hasProposal, false)
        compare(ctrl.blocks.blockSourceAt(2), "Intro paragraph custom.")
        compare(ctrl.hasChanges, true)

        const changesBar = findChild(editor, "documentChangesBar")
        const expandBtn = findChild(editor, "changesExpandButton")
        verify(changesBar !== null)
        verify(changesBar.visible)
        expandBtn.clicked()
        wait(20)

        tryVerify(function() { return findChild(editor, "changeRevertButton_0") !== null })
        const revertBtn = findChild(editor, "changeRevertButton_0")
        verify(revertBtn !== null)
        revertBtn.clicked()
        compare(ctrl.blocks.blockSourceAt(2), "Intro paragraph text.")
        compare(ctrl.hasChanges, false)

        // Test reject path as well.
        ctrl.receiveProposal("prop-2", "doc-qml-1", "th-1", "turn-2", ctrl.sourceMarkdown, proposed)
        compare(ctrl.hasProposal, true)
        const rejectBtn = findChild(editor, "proposalRejectButton")
        rejectBtn.clicked()
        compare(ctrl.hasProposal, false)
    }

    function test_08_snapshots_three_panel_mode() {
        ctrl.addOrUpdateSnapshot(1, "Alpha", "manual", "2026-12-01", "# Snapshot Heading\n\nOld text.\n")
        ctrl.addOrUpdateSnapshot(2, "Beta", "auto", "2026-12-02", "# Snapshot Two\n\nNewer text.\n")

        const snapToggle = findChild(editor, "documentSnapshotsModeButton")
        const snapViewer = findChild(editor, "documentSnapshotViewer")
        const snapList = findChild(editor, "documentSnapshotsList")
        verify(snapToggle !== null)
        verify(snapViewer !== null)
        verify(snapList !== null)

        snapToggle.clicked()
        compare(ctrl.snapshotsMode, true)
        tryCompare(snapViewer, "visible", true)
        tryCompare(snapList, "visible", true)

        const canvas = findChild(editor, "documentBlockCanvas")
        const rightCol = findChild(editor, "documentRightColumn")
        tryVerify(function() { return canvas.width >= 350 }, 2000, "3-panel canvas.width=" + canvas.width)
        tryVerify(function() { return snapViewer.width >= 350 }, 2000, "3-panel snapViewer.width=" + snapViewer.width)
        tryVerify(function() { return rightCol.width <= Ui.Metrics.panelWidth + 1 }, 2000, "3-panel rightCol.width=" + rightCol.width)

        const row1Btn = findChild(editor, "snapshotSelectButton_1")
        verify(row1Btn !== null)
        row1Btn.clicked()

        compare(ctrl.selectedSnapshotVersion, 1)
        compare(ctrl.snapshotBlocks.count, 2)
        compare(ctrl.snapshotOutline.count, 1)

        const closeBtn = findChild(editor, "snapshotsCloseButton")
        verify(closeBtn !== null)
        closeBtn.clicked()
        compare(ctrl.snapshotsMode, false)
        compare(snapViewer.visible, false)
    }

    function test_09_dialogs_save_as_embed_and_google_doc() {
        // Save As dialog
        editor.openSaveAsDialog()
        const saveAsDialog = findChild(editor, "documentSaveAsDialog")
        const saveAsFormat = findChild(editor, "saveAsFormatSelect")
        const saveAsName = findChild(editor, "saveAsNameField")
        const saveAsDir = findChild(editor, "saveAsDirectoryField")
        const saveAsConfirm = findChild(editor, "saveAsConfirmButton")
        verify(saveAsDialog !== null && saveAsName !== null && saveAsConfirm !== null)
        tryCompare(saveAsDialog, "visible", true)
        saveAsFormat.valueCommitted("html")
        saveAsName.text = "Exported"
        saveAsDir.text = "/tmp/docs"
        saveAsConfirm.clicked()
        tryCompare(saveAsSpy, "count", 1)
        compare(saveAsSpy.signalArguments[0][0], "html")
        compare(saveAsSpy.signalArguments[0][1], "/tmp/docs")
        compare(saveAsSpy.signalArguments[0][2], "Exported")

        // Embed dialog
        const blocksBefore = ctrl.blocks.count
        editor.openEmbedDialog()
        const embedDialog = findChild(editor, "documentEmbedDialog")
        const embedSrc = findChild(editor, "embedSourceField")
        const embedCaption = findChild(editor, "embedCaptionField")
        const embedInsert = findChild(editor, "embedInsertButton")
        verify(embedDialog !== null && embedSrc !== null && embedInsert !== null)
        tryCompare(embedDialog, "visible", true)
        embedSrc.text = "timeline://tl-99"
        embedCaption.text = "Main Cut"
        embedInsert.clicked()
        compare(ctrl.blocks.count, blocksBefore + 1)

        // Google Doc import dialog
        editor.openGoogleDocImportDialog()
        const gdocDialog = findChild(editor, "googleDocImportDialog")
        const gdocUrl = findChild(editor, "googleDocUrlField")
        const gdocConfirm = findChild(editor, "googleDocImportConfirmButton")
        verify(gdocDialog !== null && gdocUrl !== null && gdocConfirm !== null)
        tryCompare(gdocDialog, "visible", true)
        gdocUrl.text = "https://docs.google.com/document/d/abc123/edit"
        gdocConfirm.clicked()
        tryCompare(googleDocSpy, "count", 1)
        compare(googleDocSpy.signalArguments[0][0], "https://docs.google.com/document/d/abc123/edit")
    }

    function rowOfKind(kind) {
        for (let r = 0; r < ctrl.blocks.count; ++r) {
            if (ctrl.blocks.blockKindAt(r) === kind) return r
        }
        return -1
    }

    // Undo/Redo pressed inside any editable field must act on the document history,
    // not on the field's own TextEdit stack.
    function test_10_undo_shortcut_in_fields_uses_document_history() {
        const paraRow = rowOfKind("paragraph")
        const tableRow = rowOfKind("table")
        const codeRow = rowOfKind("fence")
        verify(paraRow >= 0 && tableRow >= 0 && codeRow >= 0)

        // Text block: a structural change made from the toolbar, undone from inside the block.
        tryVerify(function() { return findChild(editor, "documentTextArea_" + paraRow) !== null })
        const textArea = findChild(editor, "documentTextArea_" + paraRow)
        verify(textArea !== null)
        ctrl.setActiveBlock(paraRow)
        findChild(editor, "toolbarH2Button").clicked()
        compare(ctrl.blocks.blockKindAt(paraRow), "heading")
        const headingArea = findChild(editor, "documentTextArea_" + paraRow)
        headingArea.forceActiveFocus()
        verify(headingArea.activeFocus)
        keySequence(StandardKey.Undo)
        compare(ctrl.blocks.blockKindAt(paraRow), "paragraph")
        const restoredArea = findChild(editor, "documentTextArea_" + paraRow)
        restoredArea.forceActiveFocus()
        keySequence(StandardKey.Redo)
        compare(ctrl.blocks.blockKindAt(paraRow), "heading")

        // Table cell: the typed draft is committed, then Undo reverts it.
        const cell = findChild(editor, "tableCell_" + tableRow + "_1_0")
        verify(cell !== null)
        cell.forceActiveFocus()
        verify(cell.activeFocus)
        cell.selectAll()
        keyClick(Qt.Key_X)
        keySequence(StandardKey.Undo)
        compare(ctrl.blocks.tableCell(tableRow, 1, 0), "one")
        keySequence(StandardKey.Redo)
        compare(ctrl.blocks.tableCell(tableRow, 1, 0), "x")

        // Code block editor: same rule through CodeEditor.externalHistory.
        const codeEditor = findChild(editor, "codeBlockEditor_" + codeRow)
        verify(codeEditor !== null)
        const sourceBefore = ctrl.blocks.blockSourceAt(codeRow)
        codeEditor.focusEditor()
        keyClick(Qt.Key_Q)
        keySequence(StandardKey.Undo)
        compare(ctrl.blocks.blockSourceAt(codeRow), sourceBefore)
    }

    function test_11_restoring_locks_editors_and_managed_save_as_dialog() {
        // ASTRA-NAT-APP-7: restoring state sets both primary editors read-only.
        const canvas = findChild(editor, "documentBlockCanvas")
        const sourceEditor = findChild(editor, "documentMarkdownSourceEditor")
        verify(canvas !== null && sourceEditor !== null)
        compare(canvas.readOnly, false)
        compare(sourceEditor.readOnly, false)

        ctrl.setRestoring(true)
        compare(canvas.readOnly, true)
        compare(sourceEditor.readOnly, true)
        ctrl.setRestoring(false)
        compare(canvas.readOnly, false)
        compare(sourceEditor.readOnly, false)

        // ASTRA-NAT-APP-12: managed Save As filters formats and closes only on success.
        ctrl.setSupportedSaveAsFormats(["md", "txt"])
        ctrl.setSaveAsManaged(true)
        editor.openSaveAsDialog()
        const saveAsDialog = findChild(editor, "documentSaveAsDialog")
        const saveAsFormat = findChild(editor, "saveAsFormatSelect")
        const saveAsConfirm = findChild(editor, "saveAsConfirmButton")
        const statusBanner = findChild(editor, "saveAsStatusBanner")
        verify(saveAsDialog !== null && saveAsFormat !== null && saveAsConfirm !== null && statusBanner !== null)
        tryCompare(saveAsDialog, "visible", true)
        compare(saveAsFormat.options.length, 2)

        saveAsConfirm.clicked()
        tryCompare(saveAsSpy, "count", 1)
        // Dialog remains open until host reports completion.
        compare(saveAsDialog.visible, true)

        ctrl.reportSaveAsFinished(false, "Already exists", true, "/tmp/Launch Plan.md")
        compare(saveAsDialog.visible, true)
        compare(statusBanner.visible, true)

        ctrl.reportSaveAsFinished(true, "", false, "/tmp/Launch Plan.md")
        tryCompare(saveAsDialog, "visible", false)

        ctrl.setSaveAsManaged(false)
        ctrl.setSupportedSaveAsFormats(["md", "txt", "html", "pdf", "google_doc"])
    }
}
