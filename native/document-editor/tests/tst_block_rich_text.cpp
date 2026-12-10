#include "model/BlockRichTextHelper.h"

#include <QSignalSpy>
#include <QTextDocument>
#include <QtTest/QtTest>

using namespace nt::document_editor;

// Thread affinity: UI thread only.
class TestBlockRichText : public QObject {
    Q_OBJECT

private slots:
    void inlineRoundTrip() {
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);

        const QString md =
            QStringLiteral("Hello **bold**, *italic*, ***both***, ~~gone~~, `code`, and [link](https://example.com).");
        helper.loadFromMarkdown(md);

        QCOMPARE(helper.blockKind(), QStringLiteral("paragraph"));
        QCOMPARE(doc.toPlainText(), QStringLiteral("Hello bold, italic, both, gone, code, and link."));
        QCOMPARE(helper.toMarkdown(), md);
    }

    void inlineCodeBackticksAndEscapes() {
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);

        helper.loadFromMarkdown(QStringLiteral("Use ``a ` b`` and foo_bar_baz"));
        QCOMPARE(doc.toPlainText(), QStringLiteral("Use a ` b and foo_bar_baz"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Use ``a ` b`` and foo_bar_baz"));

        helper.loadFromMarkdown(QStringLiteral("Link [**bold label**](https://nodetool.ai/docs)"));
        QCOMPARE(doc.toPlainText(), QStringLiteral("Link bold label"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Link [**bold label**](https://nodetool.ai/docs)"));

        helper.loadFromMarkdown(QStringLiteral("Visit https://nodetool.ai/path."));
        QCOMPARE(doc.toPlainText(), QStringLiteral("Visit https://nodetool.ai/path."));
        QCOMPARE(
            helper.toMarkdown(),
            QStringLiteral("Visit [https://nodetool.ai/path](https://nodetool.ai/path)."));
    }

    void headingsQuotesAndListsRoundTrip() {
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);

        helper.loadFromMarkdown(QStringLiteral("### Section **Three**"));
        QCOMPARE(helper.blockKind(), QStringLiteral("heading"));
        QCOMPARE(helper.headingLevel(), 3);
        QCOMPARE(doc.toPlainText(), QStringLiteral("Section Three"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("### Section **Three**"));

        helper.loadFromMarkdown(QStringLiteral("> First *quote*\n>> Nested"));
        QCOMPARE(helper.blockKind(), QStringLiteral("quote"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("> First *quote*\n>> Nested"));

        helper.loadFromMarkdown(QStringLiteral("- One\n  - Nested\n- Two"));
        QCOMPARE(helper.blockKind(), QStringLiteral("list"));
        QCOMPARE(helper.listType(), QStringLiteral("bullet"));
        QCOMPARE(helper.lineCount(), 3);
        QCOMPARE(helper.lineIndent(0), 0);
        QCOMPARE(helper.lineIndent(1), 1);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("- One\n  - Nested\n- Two"));

        helper.loadFromMarkdown(QStringLiteral("1. Alpha\n2. Beta"));
        QCOMPARE(helper.listType(), QStringLiteral("numbered"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("1. Alpha\n2. Beta"));

        helper.loadFromMarkdown(QStringLiteral("- [ ] Todo\n- [X] Done"));
        QCOMPARE(helper.listType(), QStringLiteral("check"));
        QCOMPARE(helper.lineTaskChecked(0), false);
        QCOMPARE(helper.lineTaskChecked(1), true);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("- [ ] Todo\n- [x] Done"));

        helper.toggleTaskAtLine(0);
        QCOMPARE(helper.lineTaskChecked(0), true);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("- [x] Todo\n- [x] Done"));
    }

    void formattingActions() {
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);
        helper.loadFromMarkdown(QStringLiteral("Hello world"));

        // Select "world" (6..11)
        helper.setSelectionStart(6);
        helper.setSelectionEnd(11);
        QCOMPARE(helper.bold(), false);

        helper.toggleBold();
        QCOMPARE(helper.bold(), true);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello **world**"));

        helper.toggleItalic();
        QCOMPARE(helper.italic(), true);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello ***world***"));

        helper.toggleBold();
        QCOMPARE(helper.bold(), false);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello *world*"));

        helper.toggleStrikethrough();
        QCOMPARE(helper.strikethrough(), true);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello *~~world~~*"));
        helper.toggleStrikethrough();
        helper.toggleItalic();

        helper.toggleInlineCode();
        QCOMPARE(helper.inlineCode(), true);
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello `world`"));
        helper.toggleInlineCode();
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello world"));

        helper.setLink(QStringLiteral("https://example.org"));
        QCOMPARE(helper.linkUrl(), QStringLiteral("https://example.org"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello [world](https://example.org)"));

        // Collapse cursor inside link and remove it.
        helper.setSelectionStart(8);
        helper.setSelectionEnd(8);
        helper.setCursorPosition(8);
        QCOMPARE(helper.linkUrl(), QStringLiteral("https://example.org"));
        helper.removeLink();
        QCOMPARE(helper.linkUrl(), QString());
        QCOMPARE(helper.toMarkdown(), QStringLiteral("Hello world"));

        // Multi-styled link with 3+ fragments expands span backward across all fragments.
        helper.loadFromMarkdown(QStringLiteral("See [**bold** *italic* tail](https://example.org/multi)."));
        QCOMPARE(doc.toPlainText(), QStringLiteral("See bold italic tail."));
        // Place caret inside the trailing fragment ("tail").
        helper.setSelectionStart(18);
        helper.setSelectionEnd(18);
        helper.setCursorPosition(18);
        QCOMPARE(helper.linkUrl(), QStringLiteral("https://example.org/multi"));
        helper.removeLink();
        QCOMPARE(helper.linkUrl(), QString());
        QCOMPARE(helper.toMarkdown(), QStringLiteral("See **bold** *italic* tail."));
    }

    void markdownShortcuts() {
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);

        struct Case {
            QString typed;
            QString expectedKind;
            int expectedLevel;
            QString expectedPayload;
        };
        const QList<Case> cases = {
            {QStringLiteral("## "), QStringLiteral("heading"), 2, QString()},
            {QStringLiteral("> "), QStringLiteral("quote"), 0, QString()},
            {QStringLiteral("- "), QStringLiteral("list"), 0, QStringLiteral("bullet:")},
            {QStringLiteral("* "), QStringLiteral("list"), 0, QStringLiteral("bullet:")},
            {QStringLiteral("1. "), QStringLiteral("list"), 0, QStringLiteral("numbered:")},
            {QStringLiteral("- [ ] "), QStringLiteral("list"), 0, QStringLiteral("check:0:")},
            {QStringLiteral("- [x] "), QStringLiteral("list"), 0, QStringLiteral("check:1:")},
            {QStringLiteral("---"), QStringLiteral("rule"), 0, QString()},
            {QStringLiteral("```cpp"), QStringLiteral("fence"), 0, QStringLiteral("cpp")},
            {QStringLiteral("![hero](img.png)"), QStringLiteral("embed"), 0, QStringLiteral("![hero](img.png)")},
        };

        for (const auto &tc : cases) {
            helper.loadFromMarkdown(QString());
            doc.setPlainText(tc.typed);
            helper.setBlockKind(QStringLiteral("paragraph"));
            helper.setCursorPosition(static_cast<int>(tc.typed.size()));

            QSignalSpy spy(&helper, &BlockRichTextHelper::blockTransformRequested);
            QVERIFY2(helper.checkMarkdownShortcut(), qPrintable(tc.typed));
            QCOMPARE(spy.count(), 1);
            QCOMPARE(spy.at(0).at(0).toString(), tc.expectedKind);
            QCOMPARE(spy.at(0).at(1).toInt(), tc.expectedLevel);
            QCOMPARE(spy.at(0).at(2).toString(), tc.expectedPayload);
        }
    }

    void blockStartEscaping() {
        QCOMPARE(
            BlockRichTextHelper::escapeParagraphBlockStart(QStringLiteral("# Not heading")),
            QStringLiteral("\\# Not heading"));
        QCOMPARE(
            BlockRichTextHelper::escapeParagraphBlockStart(QStringLiteral("> Not quote")),
            QStringLiteral("\\> Not quote"));
        QCOMPARE(
            BlockRichTextHelper::escapeParagraphBlockStart(QStringLiteral("- Not list")),
            QStringLiteral("\\- Not list"));
        QCOMPARE(
            BlockRichTextHelper::escapeParagraphBlockStart(QStringLiteral("1. Not ordered")),
            QStringLiteral("1\\. Not ordered"));
        QCOMPARE(
            BlockRichTextHelper::escapeParagraphBlockStart(QStringLiteral("===")),
            QStringLiteral("\\==="));
        QCOMPARE(
            BlockRichTextHelper::escapeParagraphBlockStart(QStringLiteral("Normal text")),
            QStringLiteral("Normal text"));

        // Lossless round-trip of escaped paragraph line.
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);
        helper.loadFromMarkdown(QStringLiteral("\\# literal hash"));
        QCOMPARE(helper.blockKind(), QStringLiteral("paragraph"));
        QCOMPARE(doc.toPlainText(), QStringLiteral("# literal hash"));
        QCOMPARE(helper.toMarkdown(), QStringLiteral("\\# literal hash"));
    }

    void caretBoundariesAndSplit() {
        QTextDocument doc;
        BlockRichTextHelper helper;
        helper.setTextDocument(&doc);
        helper.loadFromMarkdown(QStringLiteral("Line one\nLine two"));

        helper.setCursorPosition(0);
        QCOMPARE(helper.isOnFirstVisualLine(), true);
        QCOMPARE(helper.isOnLastVisualLine(), false);

        helper.setCursorPosition(doc.characterCount() - 1);
        QCOMPARE(helper.isOnFirstVisualLine(), false);
        QCOMPARE(helper.isOnLastVisualLine(), true);

        helper.loadFromMarkdown(QStringLiteral("Hello **bold** world"));
        helper.setCursorPosition(10);  // right after "Hello bold"
        const SplitResult split = helper.splitAtCursor();
        QCOMPARE(split.before, QStringLiteral("Hello **bold**"));
        QCOMPARE(split.after, QStringLiteral(" world"));

        helper.loadFromMarkdown(QStringLiteral("## Title here"));
        helper.setCursorPosition(5);  // after "Title"
        const SplitResult headingSplit = helper.splitAtCursor();
        QCOMPARE(headingSplit.before, QStringLiteral("## Title"));
        QCOMPARE(headingSplit.after, QStringLiteral(" here"));
    }
};

QTEST_MAIN(TestBlockRichText)
#include "tst_block_rich_text.moc"
