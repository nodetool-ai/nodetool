#include "CodeDocumentHelper.h"

#include <QClipboard>
#include <QColor>
#include <QGuiApplication>
#include <QImage>
#include <QKeyEvent>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QSignalSpy>
#include <QTextBlock>
#include <QTextDocument>
#include <QTextLayout>
#include <QtTest>
#include <memory>

namespace {

QQuickItem *named(QQuickItem *root, const QString &name) {
    if (root == nullptr) {
        return nullptr;
    }
    QList<QQuickItem *> pending{root};
    while (!pending.isEmpty()) {
        QQuickItem *item = pending.takeLast();
        if (item->objectName() == name) {
            return item;
        }
        pending.append(item->childItems());
    }
    return nullptr;
}

QTextCharFormat formatAt(const QTextDocument &doc, int blockNumber, int column) {
    const QTextBlock block = doc.findBlockByNumber(blockNumber);
    if (!block.isValid() || block.layout() == nullptr) {
        return {};
    }
    const auto formats = block.layout()->formats();
    for (const auto &range : formats) {
        if (column >= range.start && column < range.start + range.length) {
            return range.format;
        }
    }
    return {};
}

QColor formatColorAt(const QTextDocument &doc, int blockNumber, int column) {
    const QTextCharFormat fmt = formatAt(doc, blockNumber, column);
    return fmt.hasProperty(QTextFormat::ForegroundBrush) ? fmt.foreground().color() : QColor{};
}

constexpr auto kHarnessQml = R"QML(
import QtQuick
import NodeTool.CodeEditor
import NodeTool.UiPrimitives as Ui

Item {
    id: harness
    width: 640
    height: 360

    property alias editor: codeEditor
    property string lastCommitted: ""
    property string lastPreview: ""
    property int startedCount: 0
    property int committedCount: 0
    property int canceledCount: 0
    property int saveCount: 0
    property int cancelRequestCount: 0

    Component.onCompleted: {
        Ui.Theme.preference = Ui.Theme.Dark
        Ui.Theme.reducedMotion = true
    }

    CodeEditor {
        id: codeEditor
        anchors.fill: parent
        value: "const x = 1;\nreturn x;"
        language: "javascript"
        onEditStarted: harness.startedCount += 1
        onValuePreviewed: v => { harness.lastPreview = v }
        onValueCommitted: v => {
            harness.lastCommitted = v
            harness.committedCount += 1
        }
        onEditCanceled: harness.canceledCount += 1
        onSaveRequested: harness.saveCount += 1
        onCancelRequested: harness.cancelRequestCount += 1
    }
}
)QML";

struct CodeEditorHarness {
    QQmlEngine engine;
    QQuickRenderControl control;
    QQuickWindow window{&control};
    std::unique_ptr<QObject> rootObject;
    QImage image{640, 360, QImage::Format_ARGB32_Premultiplied};
    QString error;

    CodeEditorHarness() {
        window.resize(640, 360);

        QQmlComponent component(&engine);
        component.setData(kHarnessQml, QUrl(QStringLiteral("qrc:/tst_code_editor/Harness.qml")));
        if (!component.isReady()) {
            error = component.errorString();
            return;
        }
        rootObject.reset(component.create());
        if (!rootObject) {
            error = component.errorString();
            return;
        }
        root()->setParentItem(window.contentItem());
        window.setRenderTarget(QQuickRenderTarget::fromPaintDevice(&image));
        render();
    }

    ~CodeEditorHarness() {
        window.setRenderTarget(QQuickRenderTarget{});
    }

    QQuickItem *root() const { return qobject_cast<QQuickItem *>(rootObject.get()); }
    QQuickItem *editor() const { return named(root(), QStringLiteral("codeEditor")); }

    void render() {
        QCoreApplication::processEvents();
        control.polishItems();
        control.sync();
        control.render();
        QCoreApplication::processEvents();
        control.polishItems();
        control.sync();
        control.render();
    }

    void sendKey(Qt::Key key, Qt::KeyboardModifiers mods = Qt::NoModifier, const QString &text = QString()) {
        QKeyEvent press(QEvent::KeyPress, key, mods, text);
        QKeyEvent release(QEvent::KeyRelease, key, mods, text);
        QCoreApplication::sendEvent(&window, &press);
        QCoreApplication::sendEvent(&window, &release);
        render();
    }
};

} // namespace

class TestCodeEditor : public QObject {
    Q_OBJECT

private slots:
    void cursorLineColumnAndLineCount() {
        QTextDocument doc;
        doc.setPlainText(QStringLiteral("alpha\nbeta\ngamma"));

        CodeDocumentHelper helper;
        helper.setTextDocument(&doc);

        QCOMPARE(helper.lineCount(), 3);
        QCOMPARE(helper.cursorLine(), 0);
        QCOMPARE(helper.cursorColumn(), 0);
        QCOMPARE(helper.lineStartPosition(0), 0);
        QCOMPARE(helper.lineStartPosition(1), 6);
        QCOMPARE(helper.lineStartPosition(2), 11);
        QCOMPARE(helper.lineStartPosition(99), 11);
        QCOMPARE(helper.lineStartPosition(-5), 0);

        QSignalSpy lineSpy(&helper, &CodeDocumentHelper::cursorLineChanged);
        QSignalSpy colSpy(&helper, &CodeDocumentHelper::cursorColumnChanged);

        // Move horizontally on line 0: column changes, line does not.
        helper.setCursorPosition(3);
        QCOMPARE(helper.cursorLine(), 0);
        QCOMPARE(helper.cursorColumn(), 3);
        QCOMPARE(lineSpy.count(), 0);
        QCOMPARE(colSpy.count(), 1);

        // Move to line 1, col 2 ('t' in "beta").
        helper.setCursorPosition(8);
        QCOMPARE(helper.cursorLine(), 1);
        QCOMPARE(helper.cursorColumn(), 2);
        QCOMPARE(lineSpy.count(), 1);

        // Move to line 2, end of "gamma".
        helper.setCursorPosition(16);
        QCOMPARE(helper.cursorLine(), 2);
        QCOMPARE(helper.cursorColumn(), 5);

        // Appending a newline updates lineCount.
        QSignalSpy countSpy(&helper, &CodeDocumentHelper::lineCountChanged);
        doc.setPlainText(QStringLiteral("a\nb\nc\nd"));
        QCOMPARE(helper.lineCount(), 4);
        QCOMPARE(countSpy.count(), 1);
    }

    void syntaxHighlightingJsJsonAndThemes() {
        QTextDocument doc;
        doc.setPlainText(QStringLiteral(
            "const count = 42; // total\n"
            "/* block\n"
            "   comment */\n"
            "const msg = `hello\n"
            "world`;\n"
            "Math.max(ctx, compute(1));"));
        CodeDocumentHelper helper;
        helper.setDark(true);
        helper.setLanguage(QStringLiteral("javascript"));
        helper.setTextDocument(&doc);
        QCoreApplication::processEvents();

        const auto darkPal = CodeDocumentHelper::syntaxPalette(true);
        QCOMPARE(formatColorAt(doc, 0, 0), darkPal.keyword);   // const
        QCOMPARE(formatColorAt(doc, 0, 14), darkPal.number);   // 42
        QCOMPARE(formatColorAt(doc, 0, 18), darkPal.comment);  // // total
        QCOMPARE(formatColorAt(doc, 1, 0), darkPal.comment);   // /* block
        QCOMPARE(formatColorAt(doc, 2, 3), darkPal.comment);   // comment */
        QCOMPARE(formatColorAt(doc, 3, 12), darkPal.string);   // `hello
        QCOMPARE(formatColorAt(doc, 4, 0), darkPal.string);    // world`
        QCOMPARE(formatColorAt(doc, 5, 0), darkPal.builtin);   // Math
        QCOMPARE(formatColorAt(doc, 5, 9), darkPal.builtin);   // ctx
        QCOMPARE(formatColorAt(doc, 5, 14), darkPal.function); // compute(

        // Switch to Light theme and verify colors update.
        helper.setDark(false);
        const auto lightPal = CodeDocumentHelper::syntaxPalette(false);
        QCOMPARE(formatColorAt(doc, 0, 0), lightPal.keyword);
        QCOMPARE(formatColorAt(doc, 0, 14), lightPal.number);
        QCOMPARE(formatColorAt(doc, 5, 0), lightPal.builtin);
        QVERIFY(lightPal.keyword != darkPal.keyword);

        // JSON highlighting distinguishes keys, strings, numbers, booleans.
        doc.setPlainText(QStringLiteral("{\"name\": \"hero\", \"hp\": 100, \"alive\": true}"));
        helper.setLanguage(QStringLiteral("json"));
        QCOMPARE(formatColorAt(doc, 0, 1), lightPal.key);      // "name"
        QCOMPARE(formatColorAt(doc, 0, 10), lightPal.string);  // "hero"
        QCOMPARE(formatColorAt(doc, 0, 23), lightPal.number);  // 100
        QCOMPARE(formatColorAt(doc, 0, 37), lightPal.keyword); // true

        // Python and C++ highlighting.
        doc.setPlainText(QStringLiteral("def step(dt): # tick\n  return True"));
        helper.setLanguage(QStringLiteral("python"));
        QCOMPARE(formatColorAt(doc, 0, 0), lightPal.keyword);
        QCOMPARE(formatColorAt(doc, 0, 14), lightPal.comment);
        QCOMPARE(formatColorAt(doc, 1, 2), lightPal.keyword);

        doc.setPlainText(QStringLiteral("#include <vector>\nint main() { return 0; }"));
        helper.setLanguage(QStringLiteral("cpp"));
        QCOMPARE(formatColorAt(doc, 0, 0), lightPal.keyword);
        QCOMPARE(formatColorAt(doc, 1, 0), lightPal.keyword);
        QCOMPARE(formatColorAt(doc, 1, 4), lightPal.function);

        // Plain mode clears highlighting.
        helper.setLanguage(QStringLiteral("plain"));
        QVERIFY(!formatColorAt(doc, 1, 0).isValid());

        // Blank lines inside multi-line comments and template literals preserve block state.
        helper.setDark(true);
        doc.setPlainText(QStringLiteral(
            "/* block\n"
            "\n"
            "   still comment */\n"
            "const s = `first\n"
            "\n"
            "still string`;\n"
            "const ok = 1;"));
        helper.setLanguage(QStringLiteral("javascript"));
        QCoreApplication::processEvents();
        QCOMPARE(formatColorAt(doc, 0, 0), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 2, 3), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 3, 10), darkPal.string);
        QCOMPARE(formatColorAt(doc, 5, 0), darkPal.string);
        QCOMPARE(formatColorAt(doc, 6, 0), darkPal.keyword);
    }

    void syntaxHighlightingAndToggleCommentsLuau() {
        QCOMPARE(CodeDocumentHelper::languageFamily(QStringLiteral("luau")), QStringLiteral("luau"));
        QCOMPARE(CodeDocumentHelper::languageFamily(QStringLiteral("lua")), QStringLiteral("luau"));

        QTextDocument doc;
        doc.setPlainText(QStringLiteral(
            "local count = 1_000 -- total\n"
            "--[[ multi-line\n"
            "     block comment ]]\n"
            "local hex = 0xFF_00 + 0b1010_0101\n"
            "local raw = [[hello\n"
            "world]]\n"
            "local msg = `tick {ctx.tick}` .. 'ok' .. \"go\"\n"
            "export type State = typeof(nil)\n"
            "if true and not false then\n"
            "  command({ kind = \"score\", amount = math.sin(step(1)) })\n"
            "  return nil\n"
            "end"));

        CodeDocumentHelper helper;
        helper.setDark(true);
        helper.setLanguage(QStringLiteral("luau"));
        helper.setTextDocument(&doc);
        QCoreApplication::processEvents();

        const auto darkPal = CodeDocumentHelper::syntaxPalette(true);
        QCOMPARE(formatColorAt(doc, 0, 0), darkPal.keyword);   // local
        QCOMPARE(formatColorAt(doc, 0, 14), darkPal.number);   // 1_000
        QCOMPARE(formatColorAt(doc, 0, 20), darkPal.comment);  // -- total
        QCOMPARE(formatColorAt(doc, 1, 0), darkPal.comment);   // --[[ multi-line
        QCOMPARE(formatColorAt(doc, 2, 5), darkPal.comment);   // block comment ]]
        QCOMPARE(formatColorAt(doc, 3, 12), darkPal.number);   // 0xFF_00
        QCOMPARE(formatColorAt(doc, 3, 22), darkPal.number);   // 0b1010_0101
        QCOMPARE(formatColorAt(doc, 4, 12), darkPal.string);   // [[hello
        QCOMPARE(formatColorAt(doc, 5, 0), darkPal.string);    // world]]
        QCOMPARE(formatColorAt(doc, 6, 12), darkPal.string);   // `tick {ctx.tick}`
        QCOMPARE(formatColorAt(doc, 6, 33), darkPal.string);   // 'ok'
        QCOMPARE(formatColorAt(doc, 6, 41), darkPal.string);   // "go"
        QCOMPARE(formatColorAt(doc, 7, 0), darkPal.keyword);   // export
        QCOMPARE(formatColorAt(doc, 7, 7), darkPal.keyword);   // type
        QCOMPARE(formatColorAt(doc, 7, 20), darkPal.keyword);  // typeof
        QCOMPARE(formatColorAt(doc, 7, 27), darkPal.keyword);  // nil
        QCOMPARE(formatColorAt(doc, 8, 0), darkPal.keyword);   // if
        QCOMPARE(formatColorAt(doc, 8, 3), darkPal.keyword);   // true
        QCOMPARE(formatColorAt(doc, 8, 8), darkPal.keyword);   // and
        QCOMPARE(formatColorAt(doc, 8, 12), darkPal.keyword);  // not
        QCOMPARE(formatColorAt(doc, 8, 16), darkPal.keyword);  // false
        QCOMPARE(formatColorAt(doc, 8, 22), darkPal.keyword);  // then
        QCOMPARE(formatColorAt(doc, 9, 2), darkPal.builtin);   // command
        QCOMPARE(formatColorAt(doc, 9, 37), darkPal.builtin);  // math
        QCOMPARE(formatColorAt(doc, 9, 42), darkPal.function); // sin(
        QCOMPARE(formatColorAt(doc, 9, 46), darkPal.function); // step(
        QCOMPARE(formatColorAt(doc, 10, 2), darkPal.keyword);  // return
        QCOMPARE(formatColorAt(doc, 11, 0), darkPal.keyword);  // end

        // "lua" alias produces identical highlighting.
        helper.setLanguage(QStringLiteral("lua"));
        QCOMPARE(formatColorAt(doc, 0, 0), darkPal.keyword);
        QCOMPARE(formatColorAt(doc, 1, 0), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 9, 2), darkPal.builtin);

        // toggleComments uses "-- " for both "luau" and "lua".
        helper.setLanguage(QStringLiteral("luau"));
        doc.setPlainText(QStringLiteral("  local a = 1\n\n  return a"));
        QVERIFY(helper.toggleComments(0, doc.toPlainText().size()));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  -- local a = 1\n\n  -- return a"));
        QVERIFY(helper.toggleComments(0, doc.toPlainText().size()));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  local a = 1\n\n  return a"));

        helper.setLanguage(QStringLiteral("lua"));
        doc.setPlainText(QStringLiteral("  --bare"));
        QVERIFY(helper.toggleComments(2, 2));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  bare"));
        QVERIFY(helper.toggleComments(2, 2));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  -- bare"));
    }

    void syntaxHighlightingMarkdown() {
        QCOMPARE(CodeDocumentHelper::languageFamily(QStringLiteral("markdown")), QStringLiteral("markdown"));
        QCOMPARE(CodeDocumentHelper::languageFamily(QStringLiteral("md")), QStringLiteral("markdown"));
        QCOMPARE(CodeDocumentHelper::languageFamily(QStringLiteral(" MD ")), QStringLiteral("markdown"));

        QTextDocument doc;
        doc.setPlainText(QStringLiteral(
            "---\n"                                                            // 0: frontmatter open
            "title: NodeTool Guide\n"                                          // 1: yaml key: value
            "\n"                                                               // 2: blank inside frontmatter
            "# yaml comment\n"                                                 // 3: yaml comment
            "  - native\n"                                                     // 4: yaml list item
            "---\n"                                                            // 5: frontmatter close
            "# Top Heading\n"                                                  // 6: H1
            "###### Small `code` Heading\n"                                    // 7: H6 with inline code
            "#nospace ####### seven\n"                                         // 8: not headings
            "> Quoted text and **bold**\n"                                     // 9: blockquote
            "---\n"                                                            // 10: horizontal rule (not frontmatter)
            "***\n"                                                            // 11: horizontal rule
            "___\n"                                                            // 12: horizontal rule
            "* * *\n"                                                          // 13: spaced horizontal rule
            "- bullet\n"                                                       // 14: unordered list '-'
            "* star\n"                                                         // 15: unordered list '*'
            "+ plus\n"                                                         // 16: unordered list '+'
            "1. ordered\n"                                                     // 17: ordered list
            "- [ ] todo\n"                                                     // 18: unchecked task
            "- [x] done\n"                                                     // 19: checked task (x)
            "- [X] DONE\n"                                                     // 20: checked task (X)
            "Inline `**raw**` and ``has ` tick``\n"                            // 21: inline code spans
            "See [NodeTool](https://nodetool.ai/a_b) and ![Logo](img_(1).png)\n" // 22: link + image embed
            "**bold** __bold2__ *em* _em2_ ***both*** ~~strike~~\n"            // 23: emphasis & strikethrough
            "snake_case_name \\*escaped\\* ```inline```\n"                     // 24: non-emphasis & single-line ticks
            "```cpp\n"                                                         // 25: backtick fence open
            "# not a heading\n"                                                // 26: fence body
            "\n"                                                               // 27: blank inside fence
            "int x = 1;\n"                                                     // 28: fence body after blank
            "```\n"                                                            // 29: backtick fence close
            "````\n"                                                           // 30: 4-backtick fence open
            "```\n"                                                            // 31: 3 ticks inside 4-tick fence (body)
            "````\n"                                                           // 32: 4-backtick fence close
            "~~~python\n"                                                      // 33: tilde fence open
            "```\n"                                                            // 34: backticks inside tilde fence (body)
            "print(1)\n"                                                       // 35: tilde fence body
            "~~~\n"                                                            // 36: tilde fence close
            "## After Fences"));                                               // 37: normal heading after fences

        CodeDocumentHelper helper;
        helper.setDark(true);
        helper.setLanguage(QStringLiteral("markdown"));
        helper.setTextDocument(&doc);
        QCoreApplication::processEvents();

        const auto darkPal = CodeDocumentHelper::syntaxPalette(true);

        // YAML frontmatter (lines 0..5).
        QCOMPARE(formatColorAt(doc, 0, 0), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 1, 0), darkPal.key);     // title
        QCOMPARE(formatColorAt(doc, 1, 5), darkPal.comment); // :
        QCOMPARE(formatColorAt(doc, 1, 7), darkPal.string);  // NodeTool Guide
        QCOMPARE(formatColorAt(doc, 3, 0), darkPal.comment); // # yaml comment
        QCOMPARE(formatColorAt(doc, 4, 2), darkPal.number);  // -
        QCOMPARE(formatColorAt(doc, 4, 4), darkPal.string);  // native
        QCOMPARE(formatColorAt(doc, 5, 0), darkPal.comment); // closing ---

        // ATX headings (lines 6..8).
        QCOMPARE(formatColorAt(doc, 6, 0), darkPal.key);
        QCOMPARE(formatColorAt(doc, 6, 2), darkPal.key);
        QCOMPARE(formatAt(doc, 6, 2).fontWeight(), QFont::Bold);
        QCOMPARE(formatColorAt(doc, 7, 0), darkPal.key);
        QCOMPARE(formatColorAt(doc, 7, 13), darkPal.string); // `code` inside H6
        QCOMPARE(formatAt(doc, 7, 13).fontWeight(), QFont::Bold);
        QVERIFY(!formatColorAt(doc, 8, 0).isValid()); // #nospace is not a heading
        QVERIFY(!formatColorAt(doc, 8, 9).isValid()); // ####### is not a heading

        // Blockquote (line 9).
        QCOMPARE(formatColorAt(doc, 9, 0), darkPal.comment);
        QVERIFY(formatAt(doc, 9, 2).fontItalic());
        QCOMPARE(formatColorAt(doc, 9, 18), darkPal.number); // **bold** inside quote
        QCOMPARE(formatAt(doc, 9, 18).fontWeight(), QFont::Bold);
        QVERIFY(formatAt(doc, 9, 18).fontItalic());

        // Horizontal rules (lines 10..13), including --- after frontmatter closed.
        QCOMPARE(formatColorAt(doc, 10, 0), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 11, 0), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 12, 0), darkPal.comment);
        QCOMPARE(formatColorAt(doc, 13, 0), darkPal.comment);

        // List markers and GFM task checkboxes (lines 14..20).
        QCOMPARE(formatColorAt(doc, 14, 0), darkPal.number);  // -
        QCOMPARE(formatColorAt(doc, 15, 0), darkPal.number);  // *
        QCOMPARE(formatColorAt(doc, 16, 0), darkPal.number);  // +
        QCOMPARE(formatColorAt(doc, 17, 0), darkPal.number);  // 1.
        QCOMPARE(formatColorAt(doc, 18, 0), darkPal.number);  // -
        QCOMPARE(formatColorAt(doc, 18, 2), darkPal.keyword); // [ ]
        QCOMPARE(formatColorAt(doc, 19, 2), darkPal.keyword); // [x]
        QCOMPARE(formatColorAt(doc, 20, 2), darkPal.keyword); // [X]

        // Inline code spans (line 21): inner **raw** must remain code string, not bold.
        QCOMPARE(formatColorAt(doc, 21, 7), darkPal.string);
        QCOMPARE(formatColorAt(doc, 21, 10), darkPal.string);
        QVERIFY(formatAt(doc, 21, 10).fontWeight() != QFont::Bold);
        QCOMPARE(formatColorAt(doc, 21, 22), darkPal.string); // ``has ` tick``
        QCOMPARE(formatColorAt(doc, 21, 28), darkPal.string);

        // Links and image embeds (line 22): underscores in URL must not trigger italic.
        QCOMPARE(formatColorAt(doc, 22, 4), darkPal.function);  // [NodeTool]
        QCOMPARE(formatColorAt(doc, 22, 14), darkPal.builtin);  // (https://nodetool.ai/a_b)
        QCOMPARE(formatColorAt(doc, 22, 36), darkPal.builtin);  // _ inside URL
        QVERIFY(!formatAt(doc, 22, 36).fontItalic());
        QCOMPARE(formatColorAt(doc, 22, 44), darkPal.keyword);  // !
        QCOMPARE(formatColorAt(doc, 22, 45), darkPal.function); // [Logo]
        QCOMPARE(formatColorAt(doc, 22, 51), darkPal.builtin);  // (img_(1).png)
        QCOMPARE(formatColorAt(doc, 22, 62), darkPal.builtin);  // closing )

        // Bold, italic, bold+italic, strikethrough (line 23).
        QCOMPARE(formatColorAt(doc, 23, 2), darkPal.number); // **bold**
        QCOMPARE(formatAt(doc, 23, 2).fontWeight(), QFont::Bold);
        QCOMPARE(formatColorAt(doc, 23, 11), darkPal.number); // __bold2__
        QCOMPARE(formatAt(doc, 23, 11).fontWeight(), QFont::Bold);
        QCOMPARE(formatColorAt(doc, 23, 20), darkPal.keyword); // *em*
        QVERIFY(formatAt(doc, 23, 20).fontItalic());
        QCOMPARE(formatColorAt(doc, 23, 25), darkPal.keyword); // _em2_
        QVERIFY(formatAt(doc, 23, 25).fontItalic());
        QCOMPARE(formatColorAt(doc, 23, 33), darkPal.number); // ***both***
        QCOMPARE(formatAt(doc, 23, 33).fontWeight(), QFont::Bold);
        QVERIFY(formatAt(doc, 23, 33).fontItalic());
        QCOMPARE(formatColorAt(doc, 23, 43), darkPal.comment); // ~~strike~~
        QVERIFY(formatAt(doc, 23, 43).fontStrikeOut());

        // Intraword underscores, escaped emphasis, and single-line triple-backtick code (line 24).
        QVERIFY(!formatColorAt(doc, 24, 5).isValid());  // snake_case_name
        QVERIFY(!formatColorAt(doc, 24, 18).isValid()); // \*escaped\*
        QCOMPARE(formatColorAt(doc, 24, 28), darkPal.string); // ```inline```

        // Fenced code blocks across lines (lines 25..37).
        QCOMPARE(formatColorAt(doc, 25, 0), darkPal.comment); // ```
        QCOMPARE(formatColorAt(doc, 25, 3), darkPal.builtin); // cpp info string
        QCOMPARE(formatColorAt(doc, 26, 0), darkPal.string);  // # not a heading (body)
        QCOMPARE(formatColorAt(doc, 28, 0), darkPal.string);  // int x = 1; after blank line
        QCOMPARE(formatColorAt(doc, 29, 0), darkPal.comment); // closing ```
        QVERIFY(darkPal.comment != darkPal.string);

        // 4-backtick fence stays open across 3-backtick inner line.
        QCOMPARE(formatColorAt(doc, 30, 0), darkPal.comment); // ````
        QCOMPARE(formatColorAt(doc, 31, 0), darkPal.string);  // ``` stays body
        QCOMPARE(formatColorAt(doc, 32, 0), darkPal.comment); // ```` closes

        // Tilde fence stays open across backtick inner line.
        QCOMPARE(formatColorAt(doc, 33, 0), darkPal.comment); // ~~~
        QCOMPARE(formatColorAt(doc, 33, 3), darkPal.builtin); // python info string
        QCOMPARE(formatColorAt(doc, 34, 0), darkPal.string);  // ``` stays body
        QCOMPARE(formatColorAt(doc, 35, 0), darkPal.string);  // print(1)
        QCOMPARE(formatColorAt(doc, 36, 0), darkPal.comment); // ~~~ closes

        // Normal Markdown resumes after fences close.
        QCOMPARE(formatColorAt(doc, 37, 0), darkPal.key);
        QCOMPARE(formatAt(doc, 37, 0).fontWeight(), QFont::Bold);

        // "md" alias produces identical highlighting.
        helper.setLanguage(QStringLiteral("md"));
        QCOMPARE(formatColorAt(doc, 1, 0), darkPal.key);
        QCOMPARE(formatColorAt(doc, 6, 0), darkPal.key);
        QCOMPARE(formatColorAt(doc, 22, 4), darkPal.function);
        QCOMPARE(formatColorAt(doc, 26, 0), darkPal.string);
        QCOMPARE(formatColorAt(doc, 37, 0), darkPal.key);

        // Switching to light theme rehighlights all Markdown tokens with light palette.
        helper.setDark(false);
        const auto lightPal = CodeDocumentHelper::syntaxPalette(false);
        QVERIFY(lightPal.key != darkPal.key);
        QVERIFY(lightPal.string != darkPal.string);
        QCOMPARE(formatColorAt(doc, 1, 0), lightPal.key);
        QCOMPARE(formatColorAt(doc, 6, 0), lightPal.key);
        QCOMPARE(formatColorAt(doc, 9, 0), lightPal.comment);
        QCOMPARE(formatColorAt(doc, 18, 0), lightPal.number);
        QCOMPARE(formatColorAt(doc, 18, 2), lightPal.keyword);
        QCOMPARE(formatColorAt(doc, 21, 7), lightPal.string);
        QCOMPARE(formatColorAt(doc, 22, 4), lightPal.function);
        QCOMPARE(formatColorAt(doc, 22, 14), lightPal.builtin);
        QCOMPARE(formatColorAt(doc, 25, 0), lightPal.comment);
        QCOMPARE(formatColorAt(doc, 25, 3), lightPal.builtin);
        QCOMPARE(formatColorAt(doc, 26, 0), lightPal.string);
        QCOMPARE(formatColorAt(doc, 37, 0), lightPal.key);
    }

    void indentOutdentToggleCommentsAndAutoIndent() {
        QTextDocument doc;
        CodeDocumentHelper helper;
        helper.setLanguage(QStringLiteral("javascript"));
        helper.setTextDocument(&doc);

        // Single-caret indent inserts two spaces.
        doc.setPlainText(QStringLiteral("let a = 1;"));
        QVERIFY(helper.indentSelection(0, 0, false));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  let a = 1;"));
        QCOMPARE(helper.lastSelectionStart(), 2);
        QCOMPARE(helper.lastSelectionEnd(), 2);

        // Single-caret outdent removes two spaces.
        QVERIFY(helper.indentSelection(4, 4, true));
        QCOMPARE(doc.toPlainText(), QStringLiteral("let a = 1;"));
        QCOMPARE(helper.lastSelectionStart(), 2);
        QCOMPARE(helper.lastSelectionEnd(), 2);

        // Outdenting unindented line returns false (no-op).
        QVERIFY(!helper.indentSelection(0, 0, true));

        // Multi-line block indent & outdent.
        doc.setPlainText(QStringLiteral("line1\nline2\nline3"));
        QVERIFY(helper.indentSelection(0, 11, false));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  line1\n  line2\nline3"));
        QCOMPARE(helper.lastSelectionStart(), 0);
        QCOMPARE(helper.lastSelectionEnd(), 15);

        QVERIFY(helper.indentSelection(0, 15, true));
        QCOMPARE(doc.toPlainText(), QStringLiteral("line1\nline2\nline3"));

        // Toggle comments (JS) preserves blank lines and indentation.
        doc.setPlainText(QStringLiteral("  a();\n\n  b();"));
        QVERIFY(helper.toggleComments(0, doc.toPlainText().size()));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  // a();\n\n  // b();"));

        // Toggle again uncomments cleanly.
        QVERIFY(helper.toggleComments(0, doc.toPlainText().size()));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  a();\n\n  b();"));

        // Toggle comments in Python uses "# ".
        helper.setLanguage(QStringLiteral("python"));
        doc.setPlainText(QStringLiteral("  x = 1"));
        QVERIFY(helper.toggleComments(2, 2));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  # x = 1"));
        QVERIFY(helper.toggleComments(4, 4));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  x = 1"));

        // Auto-indent newline between matching braces expands into 3 lines.
        helper.setLanguage(QStringLiteral("javascript"));
        doc.setPlainText(QStringLiteral("  if (ok) {}"));
        QVERIFY(helper.autoIndentNewline(11, 11));
        QCOMPARE(doc.toPlainText(), QStringLiteral("  if (ok) {\n    \n  }"));
        QCOMPARE(helper.lastSelectionStart(), 16);
        QCOMPARE(helper.lastSelectionEnd(), 16);

        // Auto-pair, overtype, and backspace empty pair.
        doc.setPlainText(QStringLiteral("fn"));
        QVERIFY(helper.insertAutoPair(2, 2, QStringLiteral("(")));
        QCOMPARE(doc.toPlainText(), QStringLiteral("fn()"));
        QCOMPARE(helper.lastSelectionStart(), 3);
        QVERIFY(helper.isOvertypeChar(3, QStringLiteral(")")));
        QVERIFY(helper.deleteEmptyPair(3));
        QCOMPARE(doc.toPlainText(), QStringLiteral("fn"));
        QCOMPARE(helper.lastSelectionStart(), 2);
    }

    void qmlEditorRenderEditCommitCancelErrorLineAndGoToLine() {
        CodeEditorHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));

        QQuickItem *codeEditor = h.editor();
        QQuickItem *textArea = named(h.root(), QStringLiteral("codeTextArea"));
        QQuickItem *errorHighlight = named(h.root(), QStringLiteral("codeErrorLine"));
        QQuickItem *scroll = named(h.root(), QStringLiteral("codeScroll"));
        QVERIFY(codeEditor && textArea && errorHighlight && scroll);

        QCOMPARE(codeEditor->property("lineCount").toInt(), 2);
        QCOMPARE(codeEditor->property("dirty").toBool(), false);
        QCOMPARE(codeEditor->property("draftText").toString(), QStringLiteral("const x = 1;\nreturn x;"));
        QVERIFY(!errorHighlight->isVisible());

        // Focus and type into editor -> dirty becomes true, then Mod+S commits.
        QMetaObject::invokeMethod(codeEditor, "focusEditor");
        h.render();
        QVERIFY(textArea->hasActiveFocus());

        textArea->setProperty("cursorPosition", 0);
        h.render();
        h.sendKey(Qt::Key_Tab);
        QCOMPARE(codeEditor->property("dirty").toBool(), true);
        QCOMPARE(codeEditor->property("draftText").toString(), QStringLiteral("  const x = 1;\nreturn x;"));
        QCOMPARE(h.rootObject->property("startedCount").toInt(), 1);
        QCOMPARE(h.rootObject->property("lastPreview").toString(), QStringLiteral("  const x = 1;\nreturn x;"));

        // Commit via Ctrl+S.
        h.sendKey(Qt::Key_S, Qt::ControlModifier);
        QCOMPARE(h.rootObject->property("committedCount").toInt(), 1);
        QCOMPARE(h.rootObject->property("lastCommitted").toString(), QStringLiteral("  const x = 1;\nreturn x;"));
        QCOMPARE(codeEditor->property("dirty").toBool(), false);

        // Sync host value, edit again with Mod+/, then Escape cancels and restores value.
        codeEditor->setProperty("value", QStringLiteral("  const x = 1;\nreturn x;"));
        h.render();
        h.sendKey(Qt::Key_Slash, Qt::ControlModifier);
        QCOMPARE(codeEditor->property("dirty").toBool(), true);
        QCOMPARE(codeEditor->property("draftText").toString(), QStringLiteral("  // const x = 1;\nreturn x;"));

        h.sendKey(Qt::Key_Escape);
        QCOMPARE(h.rootObject->property("canceledCount").toInt(), 1);
        QCOMPARE(codeEditor->property("dirty").toBool(), false);
        QCOMPARE(codeEditor->property("draftText").toString(), QStringLiteral("  const x = 1;\nreturn x;"));

        // External value updates when clean, but does not clobber dirty draft.
        QStringList bigLines;
        bigLines.reserve(120);
        for (int i = 0; i < 120; ++i) {
            bigLines.append(QStringLiteral("const line_%1 = %1;").arg(i));
        }
        const QString bigSource = bigLines.join(QLatin1Char('\n'));
        codeEditor->setProperty("value", bigSource);
        h.render();
        QCOMPARE(codeEditor->property("lineCount").toInt(), 120);
        QCOMPARE(codeEditor->property("draftText").toString(), bigSource);

        // Virtualized gutter only instantiates visible line slots, far fewer than 120 lines.
        QObject *gutterRepeater = h.root()->findChild<QObject *>(QStringLiteral("codeGutterRepeater"));
        QVERIFY(gutterRepeater != nullptr);
        const int gutterCount = gutterRepeater->property("count").toInt();
        QVERIFY2(gutterCount > 0 && gutterCount < 40, qPrintable(QString::number(gutterCount)));

        // Error line highlight becomes visible at the target line's y offset.
        codeEditor->setProperty("errorLine", 5);
        h.render();
        QVERIFY(errorHighlight->isVisible());
        const double rowHeight = codeEditor->property("rowHeight").toDouble();
        QVERIFY(rowHeight > 1.0);
        QVERIFY(qAbs(errorHighlight->y() - (textArea->y() + 5.0 * rowHeight)) < 1.0);

        // goToLine moves cursorLine and scrolls viewport down to line 80.
        QMetaObject::invokeMethod(codeEditor, "goToLine", Q_ARG(int, 80));
        h.render();
        QCOMPARE(codeEditor->property("cursorLine").toInt(), 80);
        QCOMPARE(codeEditor->property("cursorColumn").toInt(), 0);
        QVERIFY(scroll->property("contentY").toDouble() > 0.0);

        // Read-only blocks mutating keys while preserving goToLine.
        codeEditor->setProperty("readOnly", true);
        h.render();
        const QString beforeReadOnly = codeEditor->property("draftText").toString();
        h.sendKey(Qt::Key_Tab);
        h.sendKey(Qt::Key_Slash, Qt::ControlModifier);
        QCOMPARE(codeEditor->property("draftText").toString(), beforeReadOnly);
        QMetaObject::invokeMethod(codeEditor, "goToLine", Q_ARG(int, 10));
        h.render();
        QCOMPARE(codeEditor->property("cursorLine").toInt(), 10);
    }

    void lineOfPositionClampsToTheDocument() {
        QTextDocument document(QStringLiteral("a\nbc\n\nd"));
        CodeDocumentHelper helper;
        helper.setTextDocument(&document);
        QCOMPARE(helper.lineOfPosition(-4), 0);
        QCOMPARE(helper.lineOfPosition(2), 1);
        QCOMPARE(helper.lineOfPosition(5), 2);
        QCOMPARE(helper.lineOfPosition(6), 3);
        QCOMPARE(helper.lineOfPosition(1000), 3);
    }

    void qmlEditorExplicitCommitWordWrapAndCopyAll() {
        CodeEditorHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));
        QQuickItem *codeEditor = h.editor();
        QQuickItem *textArea = named(h.root(), QStringLiteral("codeTextArea"));
        QVERIFY(codeEditor && textArea);

        // Explicit commit: Mod+S asks the host, Escape asks the host, and the draft stays.
        codeEditor->setProperty("explicitCommit", true);
        QMetaObject::invokeMethod(codeEditor, "focusEditor");
        h.render();
        textArea->setProperty("cursorPosition", 0);
        h.sendKey(Qt::Key_Tab);
        h.sendKey(Qt::Key_S, Qt::ControlModifier);
        QCOMPARE(h.rootObject->property("saveCount").toInt(), 1);
        QCOMPARE(h.rootObject->property("committedCount").toInt(), 0);
        QCOMPARE(codeEditor->property("draftText").toString(), QStringLiteral("  const x = 1;\nreturn x;"));

        // Copy all keeps the caret and puts the whole draft on the clipboard.
        QGuiApplication::clipboard()->clear();
        QMetaObject::invokeMethod(codeEditor, "copyAll");
        QCOMPARE(QGuiApplication::clipboard()->text(), QStringLiteral("  const x = 1;\nreturn x;"));
        QCOMPARE(textArea->property("selectionStart").toInt(), textArea->property("selectionEnd").toInt());

        // discardDraft reverts without a signal.
        QMetaObject::invokeMethod(codeEditor, "discardDraft");
        QCOMPARE(codeEditor->property("draftText").toString(), QStringLiteral("const x = 1;\nreturn x;"));
        QCOMPARE(h.rootObject->property("canceledCount").toInt(), 0);
        h.sendKey(Qt::Key_Escape);
        QCOMPARE(h.rootObject->property("cancelRequestCount").toInt(), 1);

        // Word wrap numbers each source line once, even when a line wraps.
        codeEditor->setProperty("value", QStringLiteral("short\n") + QString(400, QLatin1Char('x')) + QStringLiteral("\nend"));
        codeEditor->setProperty("wordWrap", true);
        h.render();
        QTRY_COMPARE(codeEditor->property("wrappedGutterLineNumbers").value<QList<int>>(), (QList<int>{0, 1, 2}));
        const auto ys = codeEditor->property("wrappedGutterYs").value<QList<qreal>>();
        QCOMPARE(ys.size(), 3);
        const double rowHeight = codeEditor->property("rowHeight").toDouble();
        QVERIFY2(ys[2] - ys[1] > rowHeight * 1.5, "the long line wraps");
        codeEditor->setProperty("wordWrap", false);
        h.render();
        QTRY_VERIFY(codeEditor->property("wrappedGutterLineNumbers").value<QList<int>>().isEmpty());
    }
};

QTEST_MAIN(TestCodeEditor)

#include "tst_code_editor.moc"
