#include "model/DocumentController.h"

#include <QFile>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest/QtTest>
#include <memory>

using namespace nt::document_editor;

// Thread affinity: UI thread only.
class TestDocumentController : public QObject {
    Q_OBJECT

private slots:
    void byteStableRoundTripAndRawPreservation() {
        DocumentController ctrl;
        const QString source = QStringLiteral(
            "---\ntitle: Spec\n---\n\n"
            "# Heading One\n\n"
            "First paragraph.\n\n\n"
            "<div class=\"note\">raw html</div>\n\n"
            "    indented code\n\n"
            "[ref]: https://example.com\n");

        ctrl.loadDocument(QStringLiteral("doc-1"), QStringLiteral("spec.md"), source, QStringLiteral("t1"));
        QCOMPARE(ctrl.blocks()->serialize(), source);
        QCOMPARE(ctrl.sourceMarkdown(), source);
        QCOMPARE(ctrl.title(), QStringLiteral("spec"));
        QCOMPARE(ctrl.extension(), QStringLiteral(".md"));
        QCOMPARE(ctrl.dirty(), false);

        // Verify rawPreserved flags on front matter, html, indented code, definition.
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(0), MarkdownBlockModel::KindRole).toString(),
                 QStringLiteral("front_matter"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(0), MarkdownBlockModel::RawPreservedRole).toBool(),
                 true);

        // Edit only the paragraph block; untouched blocks and gaps remain byte-identical.
        ctrl.blocks()->updateBlockSource(2, QStringLiteral("Edited paragraph."));
        const QString expected = QStringLiteral(
            "---\ntitle: Spec\n---\n\n"
            "# Heading One\n\n"
            "Edited paragraph.\n\n\n"
            "<div class=\"note\">raw html</div>\n\n"
            "    indented code\n\n"
            "[ref]: https://example.com\n");
        QCOMPARE(ctrl.blocks()->serialize(), expected);
        QCOMPARE(ctrl.dirty(), true);

        // Leading whitespace before first block is also preserved byte-for-byte.
        const QString leadingSource = QStringLiteral("\n\n# Leading\n\nBody.\n");
        ctrl.loadDocument(QStringLiteral("doc-1b"), QStringLiteral("lead.md"), leadingSource, QStringLiteral("t1"));
        QCOMPARE(ctrl.blocks()->serialize(), leadingSource);
    }

    void formattedMarkdownTogglePreservesBlockIdsAndChangeMarks() {
        DocumentController ctrl;
        int seq = 0;
        ctrl.setBlockIdGenerator([&seq]() { return QStringLiteral("blk-%1").arg(++seq); });

        ctrl.loadDocument(
            QStringLiteral("doc-2"),
            QStringLiteral("notes.md"),
            QStringLiteral("# Title\n\nPara one.\n\nPara two.\n"),
            QStringLiteral("t1"));

        const QString id0 = ctrl.blocks()->blockIdAt(0);
        const QString id1 = ctrl.blocks()->blockIdAt(1);
        const QString id2 = ctrl.blocks()->blockIdAt(2);

        // External write modifies block 1 -> gets a change mark.
        ctrl.handleExternalUpdate(
            QStringLiteral("t2"),
            QStringLiteral("# Title\n\nPara one revised.\n\nPara two.\n"));
        QCOMPARE(ctrl.changes()->count(), 1);
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(1), MarkdownBlockModel::ChangeKindRole).toString(),
                 QStringLiteral("modified"));

        // Watch for zero modelReset during Formatted <-> Markdown toggle.
        QSignalSpy resetSpy(ctrl.blocks(), &QAbstractItemModel::modelReset);

        ctrl.setViewMode(QStringLiteral("markdown"));
        QCOMPARE(ctrl.viewMode(), QStringLiteral("markdown"));

        ctrl.setSourceMarkdown(QStringLiteral("# Title\n\nPara one revised.\n\nPara two edited.\n"));
        ctrl.setViewMode(QStringLiteral("formatted"));
        QCOMPARE(ctrl.viewMode(), QStringLiteral("formatted"));

        QCOMPARE(resetSpy.count(), 0);
        QCOMPARE(ctrl.blocks()->blockIdAt(0), id0);
        QCOMPARE(ctrl.blocks()->blockIdAt(1), id1);
        QCOMPARE(ctrl.blocks()->blockIdAt(2), id2);
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(1), MarkdownBlockModel::ChangeKindRole).toString(),
                 QStringLiteral("modified"));
    }

    void blockMutationsTablesListsEmbedsAndCode() {
        DocumentController ctrl;
        int seq = 0;
        ctrl.setBlockIdGenerator([&seq]() { return QStringLiteral("b-%1").arg(++seq); });

        ctrl.loadDocument(
            QStringLiteral("doc-3"),
            QStringLiteral("work.md"),
            QStringLiteral("Alpha Beta"),
            QStringLiteral("t1"));

        // Split & merge.
        const QString secondId = ctrl.blocks()->splitBlock(0, QStringLiteral("Alpha"), QStringLiteral("Beta"));
        QCOMPARE(ctrl.blocks()->count(), 2);
        QCOMPARE(ctrl.blocks()->blockIdAt(1), secondId);
        QVERIFY(ctrl.blocks()->mergeWithPrevious(1));
        QCOMPARE(ctrl.blocks()->count(), 1);
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("AlphaBeta"));

        // List toggles, indent, task toggle.
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("Task one\nTask two"));
        ctrl.blocks()->toggleListType(0, QStringLiteral("check"));
        QCOMPARE(ctrl.blocks()->blockKindAt(0), QStringLiteral("list"));
        QCOMPARE(ctrl.blocks()->listTypeAt(0), QStringLiteral("check"));
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("- [ ] Task one\n- [ ] Task two"));

        ctrl.blocks()->toggleTaskItem(0, 1);
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("- [ ] Task one\n- [x] Task two"));

        ctrl.blocks()->indentListBlock(0, 1);
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("  - [ ] Task one\n  - [x] Task two"));
        ctrl.blocks()->indentListBlock(0, -1);
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("- [ ] Task one\n- [x] Task two"));

        // Toggling same list type converts back to paragraph.
        ctrl.blocks()->toggleListType(0, QStringLiteral("check"));
        QCOMPARE(ctrl.blocks()->blockKindAt(0), QStringLiteral("paragraph"));

        // Insert embed (resource URI).
        const QString embedId = ctrl.blocks()->insertEmbedAt(
            1,
            QStringLiteral("storyboard://sb42#shot=s3"),
            QStringLiteral("Shot 3"),
            QStringLiteral("Hero shot"));
        const int embedRow = ctrl.blocks()->rowOfBlockId(embedId);
        QCOMPARE(ctrl.blocks()->blockKindAt(embedRow), QStringLiteral("embed"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(embedRow), MarkdownBlockModel::EmbedKindRole).toString(),
                 QStringLiteral("resource"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(embedRow), MarkdownBlockModel::ResourceKindRole).toString(),
                 QStringLiteral("storyboard"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(embedRow), MarkdownBlockModel::ResourceIdRole).toString(),
                 QStringLiteral("sb42"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(embedRow), MarkdownBlockModel::ResourceSubTargetRole).toString(),
                 QStringLiteral("shot=s3"));

        // Insert & edit table (including pipe escaping).
        const QString tableId = ctrl.blocks()->insertTableAt(2, 2, 2);
        const int tableRow = ctrl.blocks()->rowOfBlockId(tableId);
        QCOMPARE(ctrl.blocks()->tableRowCount(tableRow), 2);
        QCOMPARE(ctrl.blocks()->tableColumnCount(tableRow), 2);
        ctrl.blocks()->setTableCell(tableRow, 1, 0, QStringLiteral("a | b"));
        QCOMPARE(ctrl.blocks()->tableCell(tableRow, 1, 0), QStringLiteral("a | b"));
        QVERIFY(ctrl.blocks()->blockSourceAt(tableRow).contains(QStringLiteral("a \\| b")));
        ctrl.blocks()->addTableRow(tableRow);
        QCOMPARE(ctrl.blocks()->tableRowCount(tableRow), 3);
        ctrl.blocks()->removeTableRow(tableRow, 2);
        QCOMPARE(ctrl.blocks()->tableRowCount(tableRow), 2);
        ctrl.blocks()->addTableColumn(tableRow);
        QCOMPARE(ctrl.blocks()->tableColumnCount(tableRow), 3);
        ctrl.blocks()->removeTableColumn(tableRow, 2);
        QCOMPARE(ctrl.blocks()->tableColumnCount(tableRow), 2);

        // Insert rule & code block.
        const QString ruleId = ctrl.blocks()->insertRuleAt(3);
        QCOMPARE(ctrl.blocks()->blockKindAt(ctrl.blocks()->rowOfBlockId(ruleId)), QStringLiteral("rule"));

        const QString codeId = ctrl.blocks()->insertBlockAt(4, QStringLiteral("```js\nconst x = 1;\n```"));
        const int codeRow = ctrl.blocks()->rowOfBlockId(codeId);
        ctrl.blocks()->setCodeBlock(codeRow, QStringLiteral("ts"), QStringLiteral("const y: number = 2;"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(codeRow), MarkdownBlockModel::CodeLanguageRole).toString(),
                 QStringLiteral("ts"));
        QCOMPARE(ctrl.blocks()->data(ctrl.blocks()->index(codeRow), MarkdownBlockModel::CodeBodyRole).toString(),
                 QStringLiteral("const y: number = 2;"));
    }

    void multiBlockSelectionCopyDeleteAndUndoRedoCoalescing() {
        DocumentController ctrl;
        qint64 fakeClock = 1000;
        ctrl.setClockProvider([&fakeClock]() { return fakeClock; });

        ctrl.loadDocument(
            QStringLiteral("doc-4"),
            QStringLiteral("draft.md"),
            QStringLiteral("One\n\nTwo\n\nThree\n"),
            QStringLiteral("t1"));

        // Typing within 500ms coalesces into a single undo checkpoint.
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("One a"));
        fakeClock += 200;
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("One ab"));
        fakeClock += 200;
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("One abc"));
        QCOMPARE(ctrl.canUndo(), true);

        // Typing after 500ms creates a second checkpoint.
        fakeClock += 600;
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("One abcd"));

        ctrl.undo();
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("One abc"));
        ctrl.undo();
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("One"));
        QCOMPARE(ctrl.canUndo(), false);
        QCOMPARE(ctrl.canRedo(), true);

        ctrl.redo();
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("One abc"));

        // Multi-block selection copy & delete, then undo restores deleted blocks!
        ctrl.setMultiBlockSelection(1, 2);
        QCOMPARE(ctrl.hasMultiBlockSelection(), true);
        QCOMPARE(ctrl.selectionStartRow(), 1);
        QCOMPARE(ctrl.selectionEndRow(), 2);
        const QString copied = ctrl.copyMultiBlockSelection();
        QCOMPARE(copied, QStringLiteral("Two\n\nThree"));

        ctrl.deleteMultiBlockSelection();
        QCOMPARE(ctrl.hasMultiBlockSelection(), false);
        QCOMPARE(ctrl.blocks()->count(), 1);

        ctrl.undo();
        QCOMPARE(ctrl.blocks()->count(), 3);
        QCOMPARE(ctrl.blocks()->blockSourceAt(2), QStringLiteral("Three"));

        // Removing all blocks clears multi-block selection so copy/delete never read OOB.
        ctrl.setMultiBlockSelection(0, 2);
        QCOMPARE(ctrl.hasMultiBlockSelection(), true);
        ctrl.blocks()->removeBlockRange(0, 2);
        QCOMPARE(ctrl.blocks()->count(), 0);
        QCOMPARE(ctrl.hasMultiBlockSelection(), false);
        QCOMPARE(ctrl.copyMultiBlockSelection(), QString());
        ctrl.deleteMultiBlockSelection();

        // Shrinking the model clamps multi-block selection end row.
        ctrl.undo();
        QCOMPARE(ctrl.blocks()->count(), 3);
        ctrl.setMultiBlockSelection(0, 2);
        ctrl.blocks()->removeBlockRange(2, 2);
        QCOMPARE(ctrl.blocks()->count(), 2);
        QCOMPARE(ctrl.hasMultiBlockSelection(), true);
        QCOMPARE(ctrl.selectionStartRow(), 0);
        QCOMPARE(ctrl.selectionEndRow(), 1);
        QCOMPARE(ctrl.copyMultiBlockSelection(), QStringLiteral("One abc\n\nTwo"));
    }

    void outlineProjectionAndActiveTracking() {
        DocumentController ctrl;
        ctrl.loadDocument(
            QStringLiteral("doc-5"),
            QStringLiteral("outline.md"),
            QStringLiteral("# Top\n\nIntro\n\n## Sub\n\nBody\n\n##### Deep\n"),
            QStringLiteral("t1"));

        QCOMPARE(ctrl.outline()->count(), 3);
        QCOMPARE(ctrl.outline()->data(ctrl.outline()->index(0), DocumentOutlineModel::TextRole).toString(),
                 QStringLiteral("Top"));
        QCOMPARE(ctrl.outline()->data(ctrl.outline()->index(2), DocumentOutlineModel::LevelRole).toInt(), 5);
        QCOMPARE(ctrl.outline()->data(ctrl.outline()->index(2), DocumentOutlineModel::DisplayDepthRole).toInt(), 4);

        // Moving active block to "Body" (row 3) activates heading "Sub" (row 2).
        ctrl.setActiveBlock(3);
        QCOMPARE(ctrl.outline()->activeBlockId(), ctrl.blocks()->blockIdAt(2));
        QCOMPARE(ctrl.outline()->data(ctrl.outline()->index(1), DocumentOutlineModel::ActiveRole).toBool(), true);
        QCOMPARE(ctrl.outline()->data(ctrl.outline()->index(0), DocumentOutlineModel::ActiveRole).toBool(), false);
    }

    void proposalsQueueReconcileConflictAndChangeRevert() {
        DocumentController ctrl;
        const QString base = QStringLiteral("# Doc\n\nFirst para.\n\nSecond para.\n");
        ctrl.loadDocument(QStringLiteral("doc-6"), QStringLiteral("doc.md"), base, QStringLiteral("t1"));

        const QString proposed1 = QStringLiteral("# Doc\n\nFirst para improved.\n\nSecond para.\n");
        ctrl.receiveProposal(
            QStringLiteral("p1"),
            QStringLiteral("doc-6"),
            QStringLiteral("th1"),
            QStringLiteral("turn1"),
            base,
            proposed1);
        QCOMPARE(ctrl.hasProposal(), true);
        QCOMPARE(ctrl.proposalId(), QStringLiteral("p1"));
        QCOMPARE(ctrl.proposalReconcileStatus(), QStringLiteral("clean"));
        QVERIFY(ctrl.proposalDiff()->addedCount() >= 1);
        QVERIFY(ctrl.proposalDiff()->removedCount() >= 1);

        // Second proposal while one is active goes to the queue.
        const QString proposed2 = QStringLiteral("# Doc\n\nFirst para.\n\nSecond para v2.\n");
        ctrl.receiveProposal(
            QStringLiteral("p2"),
            QStringLiteral("doc-6"),
            QStringLiteral("th1"),
            QStringLiteral("turn2"),
            base,
            proposed2);
        QCOMPARE(ctrl.hasQueuedProposal(), true);
        QCOMPARE(ctrl.proposalId(), QStringLiteral("p1"));

        // Edit a disjoint block (block 2) -> p1 reconciles as "merged".
        ctrl.blocks()->updateBlockSource(2, QStringLiteral("Second para user edit."));
        QCOMPARE(ctrl.proposalReconcileStatus(), QStringLiteral("merged"));
        QVERIFY(ctrl.acceptProposal(false));
        QCOMPARE(ctrl.hasProposal(), false);
        QCOMPARE(ctrl.blocks()->blockSourceAt(1), QStringLiteral("First para improved."));
        QCOMPARE(ctrl.blocks()->blockSourceAt(2), QStringLiteral("Second para user edit."));
        QCOMPARE(ctrl.hasChanges(), true);

        // Revert the marked change on block 1.
        const QString changedBlockId = ctrl.blocks()->blockIdAt(1);
        ctrl.revertChange(changedBlockId);
        QCOMPARE(ctrl.blocks()->blockSourceAt(1), QStringLiteral("First para."));
        QCOMPARE(ctrl.hasChanges(), false);

        // Promote queued proposal p2 -> conflicts with user edit on block 2!
        ctrl.promoteQueuedProposal();
        QCOMPARE(ctrl.hasProposal(), true);
        QCOMPARE(ctrl.hasQueuedProposal(), false);
        QCOMPARE(ctrl.proposalId(), QStringLiteral("p2"));
        QCOMPARE(ctrl.proposalReconcileStatus(), QStringLiteral("conflict"));
        QCOMPARE(ctrl.acceptProposal(false), false);
        QCOMPARE(ctrl.hasProposal(), true);
        QCOMPARE(ctrl.acceptProposal(true), true);
        QCOMPARE(ctrl.blocks()->blockSourceAt(2), QStringLiteral("Second para v2."));
    }

    void syncDebounceRetryCasAndExternalMerge() {
        DocumentController ctrl;
        ctrl.syncController()->setDebounceMs(25);
        ctrl.syncController()->setRetryDelayMs(25);
        ctrl.syncController()->setMaxRetries(2);

        ctrl.loadDocument(
            QStringLiteral("doc-7"),
            QStringLiteral("sync.md"),
            QStringLiteral("Para A\n\nPara B\n"),
            QStringLiteral("rev-1"));

        // 1. Debounced save + transient retry.
        int saveCalls = 0;
        ctrl.setSaveCallback([&saveCalls](const DocumentSaveRequest &req, SaveCompletion done) {
            ++saveCalls;
            if (saveCalls == 1) {
                done(DocumentSaveResult{false, false, true, {}, {}, QStringLiteral("network blip")});
            } else {
                done(DocumentSaveResult{true, false, false, QStringLiteral("rev-2"), {}, {}});
            }
            Q_UNUSED(req);
        });

        ctrl.blocks()->updateBlockSource(0, QStringLiteral("Para A1"));
        QCOMPARE(ctrl.dirty(), true);
        QTRY_COMPARE_WITH_TIMEOUT(saveCalls, 2, 1000);
        QCOMPARE(ctrl.dirty(), false);
        QCOMPARE(ctrl.saveError(), QString());

        // 2. Echo suppression with own writerInstance or matching revision.
        QSignalSpy reloadSpy(&ctrl, &DocumentController::externalReloaded);
        ctrl.handleExternalUpdate(
            QStringLiteral("rev-2"),
            QStringLiteral("Para A1\n\nPara B\n"),
            ctrl.syncController()->writerInstance());
        QCOMPARE(reloadSpy.count(), 0);

        // 3. Clean external reload clears undo history and marks changed block.
        QCOMPARE(ctrl.canUndo(), true);
        ctrl.handleExternalUpdate(
            QStringLiteral("rev-3"),
            QStringLiteral("Para A1\n\nPara B remote\n"));
        QCOMPARE(reloadSpy.count(), 1);
        QCOMPARE(ctrl.canUndo(), false);
        QCOMPARE(ctrl.changes()->count(), 1);
        ctrl.dismissAllChanges();
        QCOMPARE(ctrl.changes()->count(), 0);

        // 4. expectOwnWrite suppresses marks on next reload.
        ctrl.expectOwnWrite();
        ctrl.handleExternalUpdate(
            QStringLiteral("rev-4"),
            QStringLiteral("Para A one two three\n\nPara B one two three\n"));
        QCOMPARE(ctrl.changes()->count(), 0);

        // 5. Dirty external merge keeps draft on conflict, lands disjoint block, and populates conflicts.
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("Para A one two three local"));
        QSignalSpy mergeSpy(&ctrl, &DocumentController::externalMerged);
        ctrl.handleExternalUpdate(
            QStringLiteral("rev-5"),
            QStringLiteral("Para A one two three remote\n\nPara B one two three landed\n"));
        QCOMPARE(mergeSpy.count(), 1);
        QCOMPARE(mergeSpy.at(0).at(0).toInt(), 1);
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("Para A one two three local"));
        QCOMPARE(ctrl.blocks()->blockSourceAt(1), QStringLiteral("Para B one two three landed"));
        QCOMPARE(ctrl.hasConflicts(), true);
        QCOMPARE(ctrl.changes()->count(), 1);  // Only landed block B marked!

        // Accept incoming on conflict replaces block 0.
        const QString conflictId = ctrl.blocks()->blockIdAt(0);
        ctrl.conflicts()->acceptIncoming(conflictId);
        QCOMPARE(ctrl.hasConflicts(), false);
        QCOMPARE(ctrl.blocks()->blockSourceAt(0), QStringLiteral("Para A one two three remote"));

        // 6. CAS conflict recovery during flushAsync.
        int casAttempts = 0;
        ctrl.setSaveCallback([&casAttempts](const DocumentSaveRequest &req, SaveCompletion done) {
            ++casAttempts;
            if (casAttempts == 1) {
                done(DocumentSaveResult{
                    false,
                    true,
                    false,
                    QStringLiteral("rev-6"),
                    QStringLiteral("Para A one two three remote\n\nPara B one two three server\n"),
                    QStringLiteral("modified since last read"),
                });
            } else {
                QCOMPARE(req.expectedUpdatedAt, QStringLiteral("rev-6"));
                done(DocumentSaveResult{true, false, false, QStringLiteral("rev-7"), {}, {}});
            }
        });

        bool flushDone = false;
        bool flushOk = false;
        ctrl.flushAsync([&](bool ok, const QString &) {
            flushDone = true;
            flushOk = ok;
        });
        QVERIFY(flushDone);
        QVERIFY(flushOk);
        QCOMPARE(casAttempts, 2);
        QCOMPARE(ctrl.dirty(), false);
    }

    void snapshotsAssistTitleZoomAndLocalFile() {
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());

        // Display prefs persistence + clamping.
        const QString prefsPath = tempDir.filePath(QStringLiteral("prefs.ini"));
        {
            DocumentController ctrl;
            ctrl.setDisplayPrefsFilePath(prefsPath);
            ctrl.zoomIn();
            QCOMPARE(ctrl.zoom(), 1.1);
            ctrl.setZoom(5.0);
            QCOMPARE(ctrl.zoom(), 2.0);
            ctrl.setZoom(0.1);
            QCOMPARE(ctrl.zoom(), 0.75);
            ctrl.resetZoom();
            QCOMPARE(ctrl.zoom(), 1.0);
            ctrl.zoomOut();
            QCOMPARE(ctrl.zoom(), 0.9);
            ctrl.setPaperTheme(QStringLiteral("white"));
            QCOMPARE(ctrl.paperTheme(), QStringLiteral("white"));
        }
        {
            DocumentController reloaded;
            reloaded.setDisplayPrefsFilePath(prefsPath);
            QCOMPARE(reloaded.zoom(), 0.9);
            QCOMPARE(reloaded.paperTheme(), QStringLiteral("white"));
        }

        // Local file save & load.
        DocumentController ctrl;
        const QString mdPath = tempDir.filePath(QStringLiteral("hello.md"));
        ctrl.loadDocument(
            QStringLiteral("local"),
            QStringLiteral("hello.md"),
            QStringLiteral("# Hello\n\nWorld paragraph.\n"),
            QStringLiteral("t1"));
        QVERIFY(ctrl.saveLocalFile(mdPath));
        QCOMPARE(ctrl.dirty(), false);

        DocumentController loaded;
        QVERIFY(loaded.loadLocalFile(mdPath));
        QCOMPARE(loaded.fileName(), QStringLiteral("hello.md"));
        QCOMPARE(loaded.sourceMarkdown(), QStringLiteral("# Hello\n\nWorld paragraph.\n"));

        // Title rename validation.
        QSignalSpy renameSpy(&loaded, &DocumentController::renameRequested);
        QCOMPARE(loaded.renameTitle(QStringLiteral("bad/name")), false);
        QCOMPARE(renameSpy.count(), 0);
        QCOMPARE(loaded.renameTitle(QStringLiteral("Renamed Doc")), true);
        QCOMPARE(loaded.fileName(), QStringLiteral("Renamed Doc.md"));
        QCOMPARE(renameSpy.count(), 1);
        QCOMPARE(renameSpy.at(0).at(0).toString(), QStringLiteral("Renamed Doc.md"));

        // Snapshots viewer & outline.
        loaded.setSnapshotsMode(true);
        loaded.addOrUpdateSnapshot(1, QStringLiteral("v1"), QStringLiteral("manual"), QStringLiteral("2026-01-01"));
        loaded.selectSnapshot(1, QStringLiteral("# Old Heading\n\nOld body.\n"));
        QCOMPARE(loaded.selectedSnapshotVersion(), 1);
        QCOMPARE(loaded.snapshotBlocks()->count(), 2);
        QCOMPARE(loaded.snapshotOutline()->count(), 1);
        QCOMPARE(
            loaded.snapshotOutline()->data(loaded.snapshotOutline()->index(0), DocumentOutlineModel::TextRole).toString(),
            QStringLiteral("Old Heading"));

        // Inline selection assist flow.
        loaded.setBlockSelection(1, 0, 5, QStringLiteral("World"));
        loaded.openSelectionAssist();
        QCOMPARE(loaded.assistOpen(), true);
        QCOMPARE(loaded.persistentSelectionActive(), true);
        const QString prompt = loaded.buildAssistPromptForInstruction(QStringLiteral("Make it warmer"));
        QVERIFY(prompt.contains(QStringLiteral("World")));
        QVERIFY(prompt.contains(QStringLiteral("Make it warmer")));

        loaded.applyAssistReply(QStringLiteral(
            "<mode>replace</mode>\n<text>Friendly world</text>\n<why>Warmer tone</why>"));
        QCOMPARE(loaded.assistMode(), QStringLiteral("replace"));
        QCOMPARE(loaded.assistProposedText(), QStringLiteral("Friendly world"));
        QCOMPARE(loaded.assistExplanation(), QStringLiteral("Warmer tone"));

        QVERIFY(loaded.applyAssistReplacement(loaded.assistProposedText()));
        QCOMPARE(loaded.assistOpen(), false);
        QCOMPARE(loaded.persistentSelectionActive(), false);
        QCOMPARE(loaded.blocks()->blockSourceAt(1), QStringLiteral("Friendly world paragraph."));
    }

    void atomicSaveExportCloseFlushRestoringAndResetCancellation() {
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());

        // ASTRA-NAT-APP-5: failed saveLocalFile must not truncate existing file and must keep dirty state.
        const QString targetPath = tempDir.filePath(QStringLiteral("keep.md"));
        {
            QFile seed(targetPath);
            QVERIFY(seed.open(QIODevice::WriteOnly));
            seed.write("# Last valid version\n");
        }
        DocumentController ctrl;
        QVERIFY(ctrl.loadLocalFile(targetPath));
        ctrl.setSourceMarkdown(QStringLiteral("# Unsaved edit\n"));
        QVERIFY(ctrl.dirty());

        // Attempting to save into a nonexistent directory fails without touching keep.md or clearing dirty.
        const QString badPath = tempDir.filePath(QStringLiteral("missing-dir/keep.md"));
        QVERIFY(!ctrl.saveLocalFile(badPath));
        QVERIFY(!ctrl.lastLocalSaveError().isEmpty());
        QVERIFY(ctrl.dirty());
        {
            QFile check(targetPath);
            QVERIFY(check.open(QIODevice::ReadOnly));
            QCOMPARE(check.readAll(), QByteArray("# Last valid version\n"));
        }

        // ASTRA-NAT-APP-12: exportLocalFile writes copy without changing document identity or dirty state.
        const QString exportPath = tempDir.filePath(QStringLiteral("exported.md"));
        QVERIFY(ctrl.exportLocalFile(exportPath));
        QCOMPARE(ctrl.fileName(), QStringLiteral("keep.md"));
        QVERIFY(ctrl.dirty());
        {
            QFile check(exportPath);
            QVERIFY(check.open(QIODevice::ReadOnly));
            QCOMPARE(check.readAll(), QByteArray("# Unsaved edit\n"));
        }

        // ASTRA-NAT-APP-7: restoring state blocks source edits and undo/redo until cleared.
        ctrl.setRestoring(true);
        QVERIFY(ctrl.restoring());
        ctrl.setSourceMarkdown(QStringLiteral("# Should be ignored during restore\n"));
        QCOMPARE(ctrl.sourceMarkdown(), QStringLiteral("# Unsaved edit\n"));
        ctrl.setRestoring(false);
        QVERIFY(!ctrl.restoring());

        // ASTRA-NAT-APP-4: requestCloseFlush flushes pending edits and emits closeFlushFinished.
        int saveCalls = 0;
        ctrl.setSaveCallback([&](const DocumentSaveRequest &, SaveCompletion done) {
            ++saveCalls;
            DocumentSaveResult res;
            res.ok = true;
            res.updatedAt = QStringLiteral("t-close");
            done(res);
        });
        QSignalSpy closeFlushSpy(&ctrl, &DocumentController::closeFlushFinished);
        ctrl.requestCloseFlush();
        QCOMPARE(saveCalls, 1);
        QCOMPARE(closeFlushSpy.count(), 1);
        QCOMPARE(closeFlushSpy.at(0).at(0).toBool(), true);
        QVERIFY(!ctrl.dirty());

        // ASTRA-NAT-APP-9: resetting DocumentSyncController invokes pending flush callbacks with cancellation.
        SaveCompletion heldSave;
        ctrl.setSaveCallback([&](const DocumentSaveRequest &, SaveCompletion done) {
            heldSave = std::move(done);
        });
        ctrl.setSourceMarkdown(QStringLiteral("# Pending before switch\n"));
        bool flushCalled = false;
        bool flushOk = true;
        QString flushError;
        ctrl.flushAsync([&](bool ok, const QString &error) {
            flushCalled = true;
            flushOk = ok;
            flushError = error;
        });
        QVERIFY(heldSave != nullptr);
        QVERIFY(!flushCalled);

        // Loading a new document resets sync and must complete the cancelled flush callback.
        ctrl.loadDocument(QStringLiteral("doc-next"), QStringLiteral("next.md"), QStringLiteral("# Next\n"), QStringLiteral("t1"));
        QVERIFY(flushCalled);
        QVERIFY(!flushOk);
        QVERIFY(!flushError.isEmpty());
    }

    // ASTRA-R2-NAT-3: DocumentSyncController preserves expectedContentHash across saves and
    // recovers from disk-only conflicts (same updatedAt, different contentHash) by refreshing
    // the hash on fetchLatest and retrying with the reconciled baseline.
    void syncControllerTracksContentHashAndRecoversDiskOnlyConflict() {
        DocumentController ctrl;
        ctrl.loadDocument(
            QStringLiteral("md-asset-1"),
            QStringLiteral("notes.md"),
            QStringLiteral("# Title\n\nLocal line."),
            QStringLiteral("2026-12-28T00:00:00.000Z"));
        ctrl.setExpectedContentHash(QStringLiteral("hash-v1"));
        QCOMPARE(ctrl.syncController()->contentHash(), std::optional<QString>(QStringLiteral("hash-v1")));

        QVector<std::optional<QString>> sentHashes;
        int saveAttempt = 0;
        ctrl.setSaveCallback([&](const DocumentSaveRequest &req, SaveCompletion done) {
            ++saveAttempt;
            sentHashes.append(req.expectedContentHash);
            DocumentSaveResult res;
            if (saveAttempt == 1) {
                // External disk edit occurred while DB updated_at stayed identical.
                res.ok = false;
                res.conflict = true;
                res.error = QStringLiteral("Changed on disk");
            } else {
                res.ok = true;
                res.updatedAt = QStringLiteral("2026-12-28T00:00:01.000Z");
                res.contentHash = QStringLiteral("hash-v3");
            }
            done(res);
        });
        ctrl.setFetchLatestCallback([](FetchLatestCompletion done) {
            DocumentFetchResult fetched;
            fetched.ok = true;
            // Same updatedAt as before, but new raw file hash from disk!
            fetched.updatedAt = QStringLiteral("2026-12-28T00:00:00.000Z");
            fetched.markdown = QStringLiteral("# Title\n\nLocal line.\n\nExternal paragraph.");
            fetched.contentHash = QStringLiteral("hash-external");
            done(fetched);
        });

        ctrl.blocks()->updateBlockSource(0, QStringLiteral("# Updated Title"));
        bool flushed = false;
        bool ok = false;
        ctrl.flushAsync([&](bool success, const QString &) {
            flushed = true;
            ok = success;
        });
        QVERIFY(flushed && ok);
        QCOMPARE(saveAttempt, 2);
        QCOMPARE(sentHashes.size(), 2);
        QCOMPARE(sentHashes.at(0), std::optional<QString>(QStringLiteral("hash-v1")));
        QCOMPARE(sentHashes.at(1), std::optional<QString>(QStringLiteral("hash-external")));
        QCOMPARE(ctrl.syncController()->contentHash(), std::optional<QString>(QStringLiteral("hash-v3")));
        QVERIFY(ctrl.sourceMarkdown().contains(QStringLiteral("Updated Title")));
        QVERIFY(ctrl.sourceMarkdown().contains(QStringLiteral("External paragraph.")));
    }

    // ASTRA-R2-NAT-4: Snapshot restoration blocks all alternate mutation paths (proposals,
    // conflicts, block model edits, multi-block delete, assist replacement) and defers
    // incoming direct-apply proposals until restoration loads and clears m_restoring.
    void restoringBlocksAllMutationPathsAndDefersDirectApplyProposals() {
        DocumentController ctrl;
        ctrl.loadDocument(
            QStringLiteral("doc-r4"),
            QStringLiteral("spec.md"),
            QStringLiteral("# Heading\n\nBody paragraph."),
            QStringLiteral("t1"));

        // Stage a proposal and a conflict before entering restoring state.
        ctrl.receiveProposal(
            QStringLiteral("p-existing"),
            QStringLiteral("doc-r4"),
            QStringLiteral("th-1"),
            QStringLiteral("turn-1"),
            QStringLiteral("# Heading\n\nBody paragraph."),
            QStringLiteral("# Heading\n\nProposal edit."));
        QVERIFY(ctrl.hasProposal());

        ctrl.blocks()->updateBlockSource(1, QStringLiteral("Local draft edit."));
        ctrl.handleExternalUpdate(QStringLiteral("t2"), QStringLiteral("# Heading\n\nExternal conflict edit."));
        QVERIFY(ctrl.hasConflicts());
        const QString conflictBlockId = ctrl.blocks()->blockIdAt(1);
        const QString beforeRestoreMarkdown = ctrl.blocks()->serialize();

        ctrl.setDirectApply(true);
        ctrl.setRestoring(true);

        // Alternate mutation paths must all be blocked while restoring.
        QVERIFY(!ctrl.acceptProposal(true));
        QVERIFY(ctrl.hasProposal());
        ctrl.acceptConflictIncoming(conflictBlockId);
        QVERIFY(ctrl.hasConflicts());
        ctrl.keepConflictDraft(conflictBlockId);
        QVERIFY(ctrl.hasConflicts());
        ctrl.blocks()->updateBlockSource(0, QStringLiteral("# Mutated during restore"));
        ctrl.setMultiBlockSelection(0, 1);
        ctrl.deleteMultiBlockSelection();
        QVERIFY(!ctrl.applyAssistReplacement(QStringLiteral("Assist during restore")));
        QCOMPARE(ctrl.blocks()->serialize(), beforeRestoreMarkdown);

        // An incoming direct-apply proposal during restoration must NOT mutate yet,
        // and must survive loadDocument() to apply once setRestoring(false) runs.
        ctrl.receiveProposal(
            QStringLiteral("p-deferred"),
            QStringLiteral("doc-r4"),
            QStringLiteral("th-1"),
            QStringLiteral("turn-2"),
            QStringLiteral("# Restored Heading\n\nRestored body."),
            QStringLiteral("# Restored Heading\n\nDeferred proposal applied."));
        QCOMPARE(ctrl.blocks()->serialize(), beforeRestoreMarkdown);

        // Simulate restore reload followed by clearing restoring state.
        ctrl.loadDocument(
            QStringLiteral("doc-r4"),
            QStringLiteral("spec.md"),
            QStringLiteral("# Restored Heading\n\nRestored body."),
            QStringLiteral("t3"));
        QCOMPARE(ctrl.blocks()->serialize(), QStringLiteral("# Restored Heading\n\nRestored body."));

        ctrl.setRestoring(false);
        QCOMPARE(ctrl.blocks()->serialize(), QStringLiteral("# Restored Heading\n\nDeferred proposal applied."));
        QVERIFY(ctrl.dirty());
    }

    void qmlModuleInstantiatesCleanly() {
        QQmlEngine engine;
        QQmlComponent component(&engine);
        component.setData(
            "import QtQuick\n"
            "import NodeTool.DocumentEditor\n"
            "DocumentEditor { }\n",
            QUrl(QStringLiteral("qrc:/test.qml")));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> obj(component.create());
        QVERIFY(obj != nullptr);
    }
};

QTEST_MAIN(TestDocumentController)
#include "tst_document_controller.moc"
