#include "core/DocumentAssist.h"
#include "core/DocumentChanges.h"
#include "core/DocumentEmbeds.h"
#include "core/MarkdownBlocks.h"

#include <QElapsedTimer>
#include <QtTest/QtTest>
#include <utility>

using namespace nt::document_editor;

namespace {

MarkdownBlockDocument makeDoc(const QVector<std::pair<QString, QString>>& items) {
    MarkdownBlockDocument doc;
    for (qsizetype i = 0; i < items.size(); ++i) {
        doc.blocks.append(MarkdownBlock{
            items.at(i).first,
            items.at(i).second,
            i == items.size() - 1 ? QStringLiteral("\n") : QStringLiteral("\n\n"),
            MarkdownBlockKind::Paragraph,
        });
    }
    return doc;
}

MarkdownBlockDocument docFromSource(const QString& source, const QString& prefix = QStringLiteral("b")) {
    const auto split = splitMarkdownBlocks(source);
    int seq = 0;
    return MarkdownBlockDocument{
        split.leading,
        identifyBlocks(QVector<KnownMarkdownBlock>{}, split.blocks, [&]() {
            return prefix + QString::number(++seq);
        }),
    };
}

}  // namespace

// Thread affinity: UI/test thread only (QTest runner).
class TestMarkdownBlocks : public QObject {
    Q_OBJECT

private slots:
    void splitAndJoinRoundTrip() {
        const QString source = QStringLiteral(
            "# Title\nIntro line\nsecond line\n\n- a\n- b\n\n  more of b\n\n- c\n\n"
            "```js\nx\n\ny\n```\n\n> q\n> r\n\n---\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
        const auto split = splitMarkdownBlocks(source);
        QCOMPARE(split.leading, QString());
        QCOMPARE(split.blocks.size(), 7);
        QCOMPARE(split.blocks.at(0).kind, MarkdownBlockKind::Heading);
        QCOMPARE(split.blocks.at(1).kind, MarkdownBlockKind::Paragraph);
        QCOMPARE(split.blocks.at(2).kind, MarkdownBlockKind::List);
        QCOMPARE(split.blocks.at(3).kind, MarkdownBlockKind::Fence);
        QCOMPARE(split.blocks.at(4).kind, MarkdownBlockKind::Quote);
        QCOMPARE(split.blocks.at(5).kind, MarkdownBlockKind::Rule);
        QCOMPARE(split.blocks.at(6).kind, MarkdownBlockKind::Table);
        QCOMPARE(split.blocks.at(0).gap, QStringLiteral("\n"));
        QCOMPARE(split.blocks.at(1).gap, QStringLiteral("\n\n"));
        QCOMPARE(joinMarkdownBlocks(split.leading, split.blocks), source);
    }

    void splitFrontMatterHtmlDefinitionsAndIndentedCode() {
        const QString source = QStringLiteral(
            "---\ntitle: x\n---\n\n<div>\n\nhi\n</div>\n\n"
            "[a]: https://a.example\n[b]: https://b.example\n\n"
            "    code\n\n    more\n\ntext\n");
        const auto split = splitMarkdownBlocks(source);
        QCOMPARE(split.blocks.size(), 6);
        QCOMPARE(split.blocks.at(0).kind, MarkdownBlockKind::FrontMatter);
        QCOMPARE(split.blocks.at(1).kind, MarkdownBlockKind::Html);
        QCOMPARE(split.blocks.at(2).kind, MarkdownBlockKind::Paragraph);
        QCOMPARE(split.blocks.at(3).kind, MarkdownBlockKind::Definition);
        QCOMPARE(split.blocks.at(4).kind, MarkdownBlockKind::IndentedCode);
        QCOMPARE(split.blocks.at(5).kind, MarkdownBlockKind::Paragraph);
        QCOMPARE(joinMarkdownBlocks(split.leading, split.blocks), source);
    }

    void splitInlineHtmlVsBlockHtml() {
        const QStringList inlineCases = {
            QStringLiteral("<kbd>Ctrl</kbd> + <kbd>S</kbd> saves.\n"),
            QStringLiteral("<b>Note:</b> read this.\n"),
            QStringLiteral("<https://example.com> is the site.\n"),
            QStringLiteral("<span class=\"x\">inline</span> text\n"),
            QStringLiteral("<img src=\"a.png\"> beside text\n"),
        };
        for (const QString& src : inlineCases) {
            const auto split = splitMarkdownBlocks(src);
            QCOMPARE(split.blocks.size(), 1);
            QCOMPARE(split.blocks.at(0).kind, MarkdownBlockKind::Paragraph);
            QCOMPARE(joinMarkdownBlocks(split.leading, split.blocks), src);
        }

        const QStringList blockCases = {
            QStringLiteral("<div>\nhi\n</div>\n"),
            QStringLiteral("<details>\n<summary>More</summary>\n</details>\n"),
            QStringLiteral("<p align=\"center\">centered</p>\n"),
            QStringLiteral("<img src=\"a.png\" width=\"100\">\n"),
            QStringLiteral("</div>\n"),
            QStringLiteral("<!DOCTYPE html>\n"),
            QStringLiteral("<?xml version=\"1.0\"?>\n"),
            QStringLiteral("<!-- note -->\n"),
            QStringLiteral("<script>\nlet a = 1;\n</script>\n"),
        };
        for (const QString& src : blockCases) {
            const auto split = splitMarkdownBlocks(src);
            QCOMPARE(split.blocks.size(), 1);
            QCOMPARE(split.blocks.at(0).kind, MarkdownBlockKind::Html);
        }
    }

    void splitPathologicalHtmlTagLinearTime() {
        const QString line = QStringLiteral("<a") + QString(50'000, QLatin1Char('\t')) + QStringLiteral("x\n");
        QElapsedTimer timer;
        timer.start();
        const auto split = splitMarkdownBlocks(line);
        QVERIFY(timer.elapsed() < 500);
        QCOMPARE(split.blocks.size(), 1);
        QCOMPARE(split.blocks.at(0).kind, MarkdownBlockKind::Paragraph);
    }

    void hashAndSimilarityEdgeCases() {
        QCOMPARE(hashMarkdownBlock(QString()).size(), 14);
        QCOMPARE(hashMarkdownBlock(QStringLiteral("hello")), hashMarkdownBlock(QStringLiteral("hello")));
        QVERIFY(hashMarkdownBlock(QStringLiteral("hello")) != hashMarkdownBlock(QStringLiteral("world")));

        QCOMPARE(markdownBlockSimilarity(QString(), QStringLiteral("   ")), 1.0);
        QCOMPARE(markdownBlockSimilarity(QStringLiteral("---"), QStringLiteral("***")), 0.0);
        QCOMPARE(markdownBlockSimilarity(QStringLiteral("---"), QStringLiteral(" --- ")), 1.0);
        QVERIFY(markdownBlockSimilarity(QStringLiteral("Hello world"), QStringLiteral("hello, world!")) == 1.0);
        QVERIFY(markdownBlockSimilarity(QStringLiteral("first paragraph here"), QStringLiteral("first paragraph here, edited")) >= 0.5);
    }

    void threeWayMergeScenarios() {
        const auto base = docFromSource(QStringLiteral("one\n\ntwo\n\nthree\n"));

        // Disjoint edits merge cleanly.
        {
            auto local = base;
            local.blocks[0].text = QStringLiteral("ONE");
            auto remote = base;
            remote.blocks[2].text = QStringLiteral("THREE");
            const auto merged = mergeBlockDocuments(base, local, remote);
            QVERIFY(merged.conflicts.isEmpty());
            QCOMPARE(serializeMarkdownBlocks(merged.document), QStringLiteral("ONE\n\ntwo\n\nTHREE\n"));
        }

        // Modify-modify conflict keeps draft and retains base in nextBase.
        {
            auto local = base;
            local.blocks[1].text = QStringLiteral("draft two");
            auto remote = base;
            remote.blocks[1].text = QStringLiteral("agent two");
            const auto merged = mergeBlockDocuments(base, local, remote);
            QCOMPARE(merged.conflicts.size(), 1);
            QCOMPARE(merged.conflicts.at(0).reason, MarkdownBlockConflictReason::Modified);
            QCOMPARE(merged.conflicts.at(0).local, std::optional<QString>(QStringLiteral("draft two")));
            QCOMPARE(merged.conflicts.at(0).external, std::optional<QString>(QStringLiteral("agent two")));
            QCOMPARE(serializeMarkdownBlocks(merged.document), QStringLiteral("one\n\ndraft two\n\nthree\n"));
            QCOMPARE(merged.nextBase.blocks.at(1).text, QStringLiteral("two"));
        }

        // Local deleted, remote modified -> conflict, draft deletion wins.
        {
            auto local = base;
            local.blocks.removeAt(1);
            auto remote = base;
            remote.blocks[1].text = QStringLiteral("two edited");
            const auto merged = mergeBlockDocuments(base, local, remote);
            QCOMPARE(merged.document.blocks.size(), 2);
            QCOMPARE(merged.conflicts.size(), 1);
            QCOMPARE(merged.conflicts.at(0).reason, MarkdownBlockConflictReason::Deleted);
            QVERIFY(!merged.conflicts.at(0).local.has_value());
            QCOMPARE(merged.conflicts.at(0).external, std::optional<QString>(QStringLiteral("two edited")));
        }

        // Local modified, remote deleted -> conflict, draft kept, base preserved in nextBase.
        {
            auto local = base;
            local.blocks[1].text = QStringLiteral("draft two");
            auto remote = base;
            remote.blocks.removeAt(1);
            const auto merged = mergeBlockDocuments(base, local, remote);
            QCOMPARE(merged.document.blocks.size(), 3);
            QCOMPARE(merged.conflicts.size(), 1);
            QCOMPARE(merged.conflicts.at(0).reason, MarkdownBlockConflictReason::Deleted);
            QCOMPARE(merged.conflicts.at(0).local, std::optional<QString>(QStringLiteral("draft two")));
            QVERIFY(!merged.conflicts.at(0).external.has_value());
            QCOMPARE(merged.nextBase.blocks.size(), 3);
        }
    }

    void blockChangesAndReverts() {
        const auto before = makeDoc({
            {QStringLiteral("a"), QStringLiteral("alpha")},
            {QStringLiteral("b"), QStringLiteral("beta")},
            {QStringLiteral("c"), QStringLiteral("gamma")},
        });
        const auto after = makeDoc({
            {QStringLiteral("a"), QStringLiteral("alpha!")},
            {QStringLiteral("c"), QStringLiteral("gamma")},
            {QStringLiteral("d"), QStringLiteral("delta")},
        });

        const auto changes = diffBlockChanges(before, after);
        QCOMPARE(changes.size(), 3);
        QCOMPARE(changes.at(0), BlockChange::modified(QStringLiteral("a"), QStringLiteral("alpha")));
        QCOMPARE(changes.at(1), BlockChange::inserted(QStringLiteral("d")));
        QCOMPARE(changes.at(2), BlockChange::deleted(QStringLiteral("b"), before.blocks.at(1), QStringLiteral("a")));

        auto reverted = after;
        for (const auto& change : changes) {
            reverted = revertBlockChange(reverted, change);
        }
        QCOMPARE(reverted.blocks.size(), 3);
        QCOMPARE(reverted.blocks.at(0).id, QStringLiteral("a"));
        QCOMPARE(reverted.blocks.at(0).text, QStringLiteral("alpha"));
        QCOMPARE(reverted.blocks.at(1).id, QStringLiteral("b"));
        QCOMPARE(reverted.blocks.at(1).text, QStringLiteral("beta"));
        QCOMPARE(reverted.blocks.at(2).id, QStringLiteral("c"));
        QCOMPARE(reverted.blocks.at(2).text, QStringLiteral("gamma"));

        // Merge changes: keeps earliest content and drops inserted-then-deleted.
        const auto second = diffBlockChanges(
            after,
            makeDoc({
                {QStringLiteral("a"), QStringLiteral("alpha!!")},
                {QStringLiteral("c"), QStringLiteral("gamma")},
            }));
        const auto merged = mergeBlockChanges(changes, second);
        QVERIFY(merged.contains(BlockChange::modified(QStringLiteral("a"), QStringLiteral("alpha"))));
        for (const auto& ch : merged) {
            QVERIFY(ch.blockId != u"d");
        }

        // Restoring deleted last block takes over the file's trailing gap.
        const auto endDoc = makeDoc({
            {QStringLiteral("a"), QStringLiteral("one")},
            {QStringLiteral("b"), QStringLiteral("two")},
        });
        const auto cutDoc = makeDoc({
            {QStringLiteral("a"), QStringLiteral("one")},
        });
        const auto endChanges = diffBlockChanges(endDoc, cutDoc);
        QCOMPARE(endChanges.size(), 1);
        const auto restored = revertBlockChange(cutDoc, endChanges.at(0));
        QCOMPARE(restored.blocks.size(), 2);
        QCOMPARE(restored.blocks.at(0).gap, QStringLiteral("\n\n"));
        QCOMPARE(restored.blocks.at(1).gap, QStringLiteral("\n"));

        // Modified then deleted preserves earliest text in the deleted mark.
        const auto modDel = mergeBlockChanges(
            {BlockChange::modified(QStringLiteral("a"), QStringLiteral("original"))},
            {BlockChange::deleted(
                QStringLiteral("a"),
                MarkdownBlock{QStringLiteral("a"), QStringLiteral("edited"), QStringLiteral("\n"), MarkdownBlockKind::Paragraph},
                std::nullopt)});
        QCOMPARE(modDel.size(), 1);
        QCOMPARE(modDel.at(0).kind, BlockChangeKind::Deleted);
        const auto& prevBlock = modDel.at(0).previousBlock;
        if (!prevBlock.has_value()) {
            QFAIL("expected previousBlock");
            return;
        }
        QCOMPARE(prevBlock->text, QStringLiteral("original"));

        // Restoring a deleted block whose afterId no longer exists places it first.
        const auto restoredMissingAnchor = revertBlockChange(
            cutDoc,
            BlockChange::deleted(
                QStringLiteral("z"),
                MarkdownBlock{QStringLiteral("z"), QStringLiteral("zero"), QStringLiteral("\n"), MarkdownBlockKind::Paragraph},
                QStringLiteral("gone")));
        QCOMPARE(restoredMissingAnchor.blocks.size(), 2);
        QCOMPARE(restoredMissingAnchor.blocks.at(0).id, QStringLiteral("z"));
    }

    void largeDocumentAndFallbacks() {
        // 50,000-word document (2,500 paragraphs) identifies and diffs quickly.
        QStringList paragraphs;
        paragraphs.reserve(2500);
        const QString lorem = QStringLiteral("lorem ipsum dolor sit amet ").repeated(4);
        for (int i = 0; i < 2500; ++i) {
            paragraphs.append(QStringLiteral("Paragraph %1 %2").arg(i).arg(lorem));
        }
        const QString source = paragraphs.join(QStringLiteral("\n\n")) + QStringLiteral("\n");
        const auto base = docFromSource(source);

        QStringList edited = paragraphs;
        edited[1200] += QStringLiteral(" with a few more words");
        edited.removeAt(10);

        QElapsedTimer timer;
        timer.start();
        int seq = 0;
        const auto res = convertOutsideWrite(
            base,
            edited.join(QStringLiteral("\n\n")) + QStringLiteral("\n"),
            MarkdownBlockAuthor{MarkdownBlockAuthorKind::Outside, std::nullopt},
            [&]() { return QStringLiteral("n") + QString::number(++seq); });
        QVERIFY(timer.elapsed() < 1500);
        QCOMPARE(res.ops.size(), 2);
        bool sawDelete = false;
        bool sawSetContent = false;
        for (const auto& op : res.ops) {
            if (op.op == MarkdownBlockOpKind::Delete) sawDelete = true;
            if (op.op == MarkdownBlockOpKind::SetContent) sawSetContent = true;
        }
        QVERIFY(sawDelete && sawSetContent);

        // Exercise commonSubsequence > 4_000_000 unique-hash fallback (2050 x 2050).
        QVector<KnownMarkdownBlock> bigPrev;
        QVector<MarkdownBlockSource> bigNext;
        bigPrev.reserve(2050);
        bigNext.reserve(2050);
        for (int i = 0; i < 2050; ++i) {
            const QString t = QStringLiteral("unique block %1").arg(i);
            bigPrev.append(KnownMarkdownBlock{QStringLiteral("p%1").arg(i), hashMarkdownBlock(t), t});
            const QString tNext = QStringLiteral("unique block %1").arg((i + 1) % 2050);
            bigNext.append(MarkdownBlockSource{tNext, QStringLiteral("\n\n"), MarkdownBlockKind::Paragraph});
        }
        const auto identified = identifyBlocks(bigPrev, bigNext, [&]() {
            return QStringLiteral("fb%1").arg(++seq);
        });
        QCOMPARE(identified.size(), 2050);
        QCOMPARE(identified.at(0).id, QStringLiteral("p1"));
        QCOMPARE(identified.at(2049).id, QStringLiteral("p0"));

        // Exercise computeLineDiff > 250_000 fallback (510 x 510 completely distinct).
        QStringList linesA;
        QStringList linesB;
        linesA.reserve(510);
        linesB.reserve(510);
        for (int i = 0; i < 510; ++i) {
            linesA.append(QStringLiteral("A%1").arg(i));
            linesB.append(QStringLiteral("B%1").arg(i));
        }
        const auto bigDiff = computeLineDiff(linesA.join(QLatin1Char('\n')), linesB.join(QLatin1Char('\n')));
        QCOMPARE(bigDiff.size(), 1020);
        QCOMPARE(bigDiff.at(0).kind, DiffLineKind::Removed);
        QCOMPARE(bigDiff.at(510).kind, DiffLineKind::Added);
    }

    void lineDiffAndProposalReconciliation() {
        const auto diff = computeLineDiff(QStringLiteral("a\nb\nc"), QStringLiteral("a\nB\nc\nd"));
        QCOMPARE(diff.size(), 5);
        QCOMPARE(diff.at(0), (DiffLine{DiffLineKind::Unchanged, QStringLiteral("a")}));
        QCOMPARE(diff.at(1), (DiffLine{DiffLineKind::Removed, QStringLiteral("b")}));
        QCOMPARE(diff.at(2), (DiffLine{DiffLineKind::Added, QStringLiteral("B")}));
        QCOMPARE(diff.at(3), (DiffLine{DiffLineKind::Unchanged, QStringLiteral("c")}));
        QCOMPARE(diff.at(4), (DiffLine{DiffLineKind::Added, QStringLiteral("d")}));

        QCOMPARE(computeLineDiff(QString(), QStringLiteral("hello")),
                 QVector<DiffLine>({{DiffLineKind::Added, QStringLiteral("hello")}}));
        QCOMPARE(computeLineDiff(QStringLiteral("hello"), QString()),
                 QVector<DiffLine>({{DiffLineKind::Removed, QStringLiteral("hello")}}));

        // CRLF normalization
        QCOMPARE(computeLineDiff(QStringLiteral("a\r\nb"), QStringLiteral("a\nb")),
                 QVector<DiffLine>({
                     {DiffLineKind::Unchanged, QStringLiteral("a")},
                     {DiffLineKind::Unchanged, QStringLiteral("b")},
                 }));

        const QString base = QStringLiteral("# Title\n\nFirst paragraph here.\n\nSecond paragraph here.\n");

        // Clean
        {
            const QString draft = QStringLiteral("# Title\n\nFirst paragraph here.\n\nSecond paragraph updated.\n");
            const auto rec = reconcileProposalWithCurrent(base, base, draft);
            QCOMPARE(rec.kind, ProposalReconciliationKind::Clean);
            QCOMPARE(rec.mergedContent, draft);
            QCOMPARE(rec.conflictCount, 0);
        }

        // Disjoint merge
        {
            const QString current = QStringLiteral("# Title\n\nFirst paragraph edited by user.\n\nSecond paragraph here.\n");
            const QString draft = QStringLiteral("# Title\n\nFirst paragraph here.\n\nSecond paragraph revised by agent.\n");
            const auto rec = reconcileProposalWithCurrent(base, current, draft);
            QCOMPARE(rec.kind, ProposalReconciliationKind::Merged);
            QCOMPARE(rec.conflictCount, 0);
            QCOMPARE(rec.mergedContent,
                     QStringLiteral("# Title\n\nFirst paragraph edited by user.\n\nSecond paragraph revised by agent.\n"));
        }

        // Overlapping conflict
        {
            const QString current = QStringLiteral("# Title\n\nFirst paragraph edited by user.\n\nSecond paragraph here.\n");
            const QString draft = QStringLiteral("# Title\n\nFirst paragraph edited by agent.\n\nSecond paragraph here.\n");
            const auto rec = reconcileProposalWithCurrent(base, current, draft);
            QCOMPARE(rec.kind, ProposalReconciliationKind::Conflict);
            QCOMPARE(rec.conflictCount, 1);
            QCOMPARE(rec.mergedContent, draft);
        }

        // Complete unrelated rewrites of the same paragraph detected via alignInPlaceReplacements
        {
            const QString current = QStringLiteral("# Title\n\nCompletely unrelated manual rewrite.\n\nSecond paragraph here.\n");
            const QString draft = QStringLiteral("# Title\n\nTotally distinct assistant replacement.\n\nSecond paragraph here.\n");
            const auto rec = reconcileProposalWithCurrent(base, current, draft);
            QCOMPARE(rec.kind, ProposalReconciliationKind::Conflict);
            QVERIFY(rec.conflictCount >= 1);
            QCOMPARE(rec.mergedContent, draft);
        }

        // Conflicting insertions at the same anchor and conflicting leading whitespace
        {
            const QString current = QStringLiteral("\n# Title\n\nUser inserted block.\n\nFirst paragraph here.\n\nSecond paragraph here.\n");
            const QString draft = QStringLiteral("\n\n# Title\n\nAgent inserted block.\n\nFirst paragraph here.\n\nSecond paragraph here.\n");
            const auto rec = reconcileProposalWithCurrent(base, current, draft);
            QCOMPARE(rec.kind, ProposalReconciliationKind::Conflict);
            QCOMPARE(rec.conflictCount, 2);
        }

        // Current already matches draft -> merged cleanly
        {
            const QString draft = QStringLiteral("# Title\n\nUpdated.\n");
            const auto rec = reconcileProposalWithCurrent(base, draft, draft);
            QCOMPARE(rec.kind, ProposalReconciliationKind::Merged);
            QCOMPARE(rec.mergedContent, draft);
            QCOMPARE(rec.conflictCount, 0);
        }
    }

    void embedsAndPathHelpers() {
        // Resource URI round-trip & legacy format
        const auto parsedShot = parseResourceUri(QStringLiteral("nodetool://storyboard/b1#shot=s3"));
        if (!parsedShot.has_value()) {
            QFAIL("expected parsedShot");
            return;
        }
        const ResourceUri shotRef = *parsedShot;
        QCOMPARE(shotRef.kind, ResourceKind::Storyboard);
        QCOMPARE(shotRef.id, QStringLiteral("b1"));
        if (!shotRef.subTarget.has_value()) {
            QFAIL("expected shotRef.subTarget");
            return;
        }
        const ResourceUriSubTarget shotSub = *shotRef.subTarget;
        QCOMPARE(shotSub.key, QStringLiteral("shot"));
        QCOMPARE(shotSub.value, QStringLiteral("s3"));
        QCOMPARE(formatResourceUri(shotRef), QStringLiteral("storyboard://b1#shot=s3"));
        QVERIFY(isResourceUri(QStringLiteral("asset://0123456789abcdef")));
        QVERIFY(!isResourceUri(QStringLiteral("https://example.com/a.png")));

        // resolveDocumentPath (including UTF-8, reserved %2F, and invalid escapes)
        QCOMPARE(resolveDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("assets/Hero%20shot.png")),
                 std::optional<QString>(QStringLiteral("notes/assets/Hero shot.png")));
        QCOMPARE(resolveDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("assets/caf%C3%A9%20%F0%9F%98%80.png")),
                 std::optional<QString>(QStringLiteral("notes/assets/café 😀.png")));
        QCOMPARE(resolveDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("assets/a%2Fb.png")),
                 std::optional<QString>(QStringLiteral("notes/assets/a%2Fb.png")));
        QCOMPARE(resolveDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("/root/img.png?v=1#top")),
                 std::optional<QString>(QStringLiteral("root/img.png")));
        QCOMPARE(resolveDocumentPath(QStringLiteral("a/b/plan.md"), QStringLiteral("../media/clip.mp4")),
                 std::optional<QString>(QStringLiteral("a/media/clip.mp4")));
        QVERIFY(!resolveDocumentPath(QStringLiteral("plan.md"), QStringLiteral("../escape.png")).has_value());
        QVERIFY(!resolveDocumentPath(QStringLiteral("plan.md"), QStringLiteral("https://example.com/a.png")).has_value());
        QVERIFY(!resolveDocumentPath(QStringLiteral("plan.md"), QStringLiteral("//cdn.example.com/a.png")).has_value());
        QCOMPARE(resolveDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("bad%ZZname.png")),
                 std::optional<QString>(QStringLiteral("notes/bad%ZZname.png")));
        QCOMPARE(resolveDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("overlong%C0%AF.png")),
                 std::optional<QString>(QStringLiteral("notes/overlong%C0%AF.png")));

        // relativeDocumentPath
        QCOMPARE(relativeDocumentPath(QStringLiteral("notes/plan.md"), QStringLiteral("notes/assets/cover.png")),
                 QStringLiteral("assets/cover.png"));
        QCOMPARE(relativeDocumentPath(QStringLiteral("plan.md"), QStringLiteral("cover.png")),
                 QStringLiteral("cover.png"));
        QCOMPARE(relativeDocumentPath(QStringLiteral("a/b/plan.md"), QStringLiteral("a/media/clip.mp4")),
                 QStringLiteral("../media/clip.mp4"));
        QCOMPARE(relativeDocumentPath(QStringLiteral("a/b/plan.md"), QStringLiteral("clip.mp4")),
                 QStringLiteral("../../clip.mp4"));
        QCOMPARE(relativeDocumentPath(QStringLiteral("media/plan.md"), QStringLiteral("media")),
                 QStringLiteral("../media"));
        QCOMPARE(relativeDocumentPath(QStringLiteral("plan.md"), QStringLiteral("assets/take (2).mp4")),
                 QStringLiteral("assets/take%20%282%29.mp4"));
        QCOMPARE(relativeDocumentPath(std::nullopt, QStringLiteral("assets/cover.png")),
                 QStringLiteral("/assets/cover.png"));

        // captionFromName, isEmbedLocator, isEmbeddableFile
        QCOMPARE(captionFromName(QStringLiteral("dir/voice.over.mp3")), QStringLiteral("voice.over"));
        QCOMPARE(captionFromName(QStringLiteral(".env")), QStringLiteral(".env"));

        QVERIFY(isEmbedLocator(QStringLiteral("asset://0123456789abcdef0123456789abcdef")));
        QVERIFY(isEmbedLocator(QStringLiteral("storyboard://b1#shot=s3")));
        QVERIFY(isEmbedLocator(QStringLiteral("timeline://t1")));
        QVERIFY(isEmbedLocator(QStringLiteral("script://s1")));
        QVERIFY(!isEmbedLocator(QStringLiteral("https://example.com/a.png")));
        QVERIFY(!isEmbedLocator(QStringLiteral("assets/a.png")));
        QVERIFY(!isEmbedLocator(QStringLiteral("javascript:alert(1)")));

        QVERIFY(isEmbeddableFile(QStringLiteral("a.png"), QStringLiteral("image/png")));
        QVERIFY(isEmbeddableFile(QStringLiteral("a.webm"), QStringLiteral("video/webm")));
        QVERIFY(isEmbeddableFile(QStringLiteral("a.wav"), QStringLiteral("audio/wav")));
        QVERIFY(isEmbeddableFile(QStringLiteral("robot.glb"), QString()));
        QVERIFY(isEmbeddableFile(QStringLiteral("scene.GLTF"), QString()));
        QVERIFY(!isEmbeddableFile(QStringLiteral("a.pdf"), QStringLiteral("application/pdf")));
    }

    void assistPromptAndReplyParsing() {
        QVERIFY(documentAssistSystemPrompt().contains(u"<mode>replace</mode>"));
        const QString prompt = buildDocumentAssistPrompt(DocumentAssistRequest{
            QStringLiteral("# Doc\nBody"),
            QStringLiteral("Body"),
            QStringLiteral("  tighten this  "),
        });
        QCOMPARE(prompt, QStringLiteral("## Document\n# Doc\nBody\n\n## Selected text\nBody\n\n## Instruction\ntighten this"));
        QCOMPARE(buildAssistFollowUp(QStringLiteral("  shorter ")),
                 QStringLiteral("Follow-up instruction: shorter\nReply in the same format."));

        // Structured replace reply with <think> block stripped
        {
            const auto reply = parseDocumentAssistReply(QStringLiteral(
                "<think>internal reasoning</think>\n<mode>replace</mode>\n<text>Crisp text.</text>\n<why>Tightened wording.</why>"));
            QCOMPARE(reply.mode, AssistReplyMode::Replace);
            QCOMPARE(reply.text, QStringLiteral("Crisp text."));
            QCOMPARE(reply.why, QStringLiteral("Tightened wording."));
        }

        // Multi-selection forces note mode even if model said replace
        {
            const auto reply = parseAssistReply(
                QStringLiteral("<mode>replace</mode><text>Draft</text><why>Because</why>"),
                AssistSelectionMode::Multi);
            QCOMPARE(reply.mode, AssistReplyMode::Note);
            QCOMPARE(reply.text, QStringLiteral("Draft"));
            QCOMPARE(reply.why, QStringLiteral("Because"));
        }

        // Streaming partial replies
        {
            const auto partialTag = parseDocumentAssistReply(QStringLiteral("<mo"));
            QCOMPARE(partialTag.mode, AssistReplyMode::Note);
            QCOMPARE(partialTag.text, QString());

            const auto partialText = parseDocumentAssistReply(QStringLiteral("<mode>replace</mode><text>Streaming so far"));
            QCOMPARE(partialText.mode, AssistReplyMode::Replace);
            QCOMPARE(partialText.text, QStringLiteral("Streaming so far"));
            QCOMPARE(partialText.why, QString());
        }

        // Unformatted reply falls back to note with raw cleaned text
        {
            const auto plain = parseDocumentAssistReply(QStringLiteral("Just a helpful answer."));
            QCOMPARE(plain.mode, AssistReplyMode::Note);
            QCOMPARE(plain.text, QStringLiteral("Just a helpful answer."));
            QCOMPARE(plain.why, QString());
        }
    }

    void titleFilenameValidation() {
        QCOMPARE(splitDocumentFilename(QStringLiteral("Chapter 1.md")),
                 (DocumentFilenameParts{QStringLiteral("Chapter 1"), QStringLiteral(".md")}));
        QCOMPARE(splitDocumentFilename(QStringLiteral("notes.markdown")),
                 (DocumentFilenameParts{QStringLiteral("notes"), QStringLiteral(".markdown")}));
        QCOMPARE(splitDocumentFilename(QStringLiteral("Untitled")),
                 (DocumentFilenameParts{QStringLiteral("Untitled"), QStringLiteral(".md")}));

        QCOMPARE(commitDocumentFilename(QStringLiteral("Chapter 2"), QStringLiteral(".md")),
                 QStringLiteral("Chapter 2.md"));
        QCOMPARE(commitDocumentFilename(QStringLiteral("Chapter 2"), QStringLiteral(".markdown")),
                 QStringLiteral("Chapter 2.markdown"));
        QCOMPARE(commitDocumentFilename(QStringLiteral("Chapter 2.md"), QStringLiteral(".md")),
                 QStringLiteral("Chapter 2.md"));
        QCOMPARE(commitDocumentFilename(QStringLiteral("   "), QStringLiteral(".md")), QString());

        const QVector<QString> invalidInputs = {
            QString(),
            QStringLiteral("   "),
            QStringLiteral("a/b"),
            QStringLiteral("a\\b"),
            QStringLiteral("../secret"),
            QStringLiteral(".."),
            QStringLiteral("."),
            QStringLiteral(".md"),
            QStringLiteral(".markdown"),
            QStringLiteral("..md"),
            QStringLiteral("...md"),
            QStringLiteral("foo:bar"),
            QStringLiteral("foo*bar"),
            QStringLiteral("foo?bar"),
            QStringLiteral("foo\"bar"),
            QStringLiteral("foo<bar"),
            QStringLiteral("foo>bar"),
            QStringLiteral("foo|bar"),
            QStringLiteral("foo") + QChar(0) + QStringLiteral("bar"),
            QStringLiteral("foo\x1f" "bar"),
            QStringLiteral("foo\x7f" "bar"),
        };
        for (const QString& input : invalidInputs) {
            QVERIFY2(!isValidDocumentTitle(input), qPrintable(input));
            QCOMPARE(commitDocumentFilename(input, QStringLiteral(".md")), QString());
        }

        QVERIFY(isValidDocumentTitle(QStringLiteral("Act I - Café Scene")));
        QCOMPARE(commitDocumentFilename(QStringLiteral("Act I - Café Scene"), QStringLiteral(".md")),
                 QStringLiteral("Act I - Café Scene.md"));
        QCOMPARE(commitDocumentFilename(QStringLiteral("Notes (draft), Q1'26"), QStringLiteral(".markdown")),
                 QStringLiteral("Notes (draft), Q1'26.markdown"));
    }
};

QTEST_MAIN(TestMarkdownBlocks)
#include "tst_markdown_blocks.moc"
