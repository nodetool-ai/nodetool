#include "../support/OverlayProbe.h"
#include "graph/InlinePropertyPresenter.h"
#include "graph/WorkflowGraphModel.h"
#include "ui/EditorWindow.h"
#include <QApplication>
#include <QClipboard>
#include <QDialog>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonObject>
#include <QPointer>
#include <QQuickItem>
#include <QQuickWidget>
#include <QQuickWindow>
#include <QtTest>
#include <cmath>

using namespace nodetool;

namespace {

QJsonArray testCatalog() {
    const QJsonObject codeField{
        {"name", "code"},
        {"title", "Code"},
        {"type", QJsonObject{{"type", "str"}}},
        {"default", ""},
    };
    return QJsonArray{
        QJsonObject{
            {"node_type", "nodetool.code.Code"},
            {"title", "Code"},
            {"inline_fields", QJsonArray{"code"}},
            {"properties", QJsonArray{codeField}},
            {"supports_dynamic_inputs", true},
            {"supports_dynamic_outputs", true},
        },
        QJsonObject{
            {"node_type", "nodetool.python.Script"},
            {"title", "Python Script"},
            {"inline_fields", QJsonArray{"code"}},
            {"properties", QJsonArray{codeField}},
        },
        QJsonObject{
            {"node_type", "source"},
            {"title", "Source"},
            {"outputs", QJsonArray{QJsonObject{{"name", "out"}, {"type", QJsonObject{{"type", "str"}}}}}},
        },
    };
}

QJsonObject codeNode(const QString &id, const QString &type, const QString &code, double x = 0, double y = 0) {
    return QJsonObject{
        {"id", id},
        {"type", type},
        {"data", QJsonObject{{"code", code}}},
        {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", x}, {"y", y}}}}},
    };
}

QQuickItem *findItem(QQuickItem *root, const QString &name) {
    if (!root) { return nullptr; }
    if (root->objectName() == name) { return root; }
    for (auto *child : root->childItems()) {
        if (auto *found = findItem(child, name)) { return found; }
    }
    return nullptr;
}

void clickInWidget(QQuickWidget *widget, QQuickItem *item) {
    QVERIFY(widget);
    QVERIFY(item);
    QTRY_VERIFY(item->isVisible() && item->width() > 0 && item->height() > 0);
    const QPoint point = item->mapToScene(QPointF(item->width() / 2.0, item->height() / 2.0)).toPoint();
    QTest::mouseClick(widget, Qt::LeftButton, Qt::NoModifier, point);
}

QQuickWidget *findInspectorCodePanel(EditorWindow &window) {
    for (auto *widget : window.findChildren<QQuickWidget *>()) {
        if (widget->objectName() == QLatin1String("code-editor-dialog-view")) { continue; }
        // Each tab and the root window keep an inspector. Only the shown one takes clicks.
        if (!widget->isVisible() || widget->height() == 0) { continue; }
        if (widget->rootObject() && findItem(widget->rootObject(), QStringLiteral("codeTextArea"))) {
            return widget;
        }
    }
    return nullptr;
}

QDialog *findCodeDialog(EditorWindow &window) {
    return window.findChild<QDialog *>(QStringLiteral("code-editor-dialog-host"));
}

QQuickWidget *findCodeDialogView(QDialog *dialog) {
    return dialog ? dialog->findChild<QQuickWidget *>(QStringLiteral("code-editor-dialog-view")) : nullptr;
}

} // namespace

// UI thread only. Tests the spacious CodeEditorDialog from both the inspector
// and the canvas inline code editor, including draft handoff, shortcuts,
// read-only viewing/copying, and scope invalidation.
class CodeEditorDialogTest final : public QObject {
    Q_OBJECT
private slots:
    void inspectorOpensDialogPreservesDraftAndSaves() {
        EditorWindow window;
        window.setCatalog(testCatalog());
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("code", "nodetool.code.Code", "return { a: 1 };")}},
            {"edges", QJsonArray{}},
        }}}));
        window.resize(1280, 800);
        window.setDarkTheme(true);
        window.show();
        QVERIFY(window.selectNode("code"));
        if (!window.inspectorVisible()) { window.action("Toggle inspector"); }
        QTRY_VERIFY(window.inspectorVisible());

        QQuickWidget *panel = nullptr;
        QTRY_VERIFY(findInspectorCodePanel(window) != nullptr);
        panel = findInspectorCodePanel(window);
        auto *inspectorEditor = findItem(panel->rootObject(), QStringLiteral("codeTextArea"));
        QVERIFY(inspectorEditor);
        auto *openBtn = findItem(panel->rootObject(), QStringLiteral("code-open-dialog"));
        QVERIFY(openBtn);
        QVERIFY(openBtn->isVisible());

        // Type an unsaved draft in the inspector without committing.
        panel->setFocus();
        clickInWidget(panel, inspectorEditor);
        inspectorEditor->forceActiveFocus();
        QTest::keyClick(panel, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClicks(panel, "return { draft: inputs.x };");
        QCOMPARE(window.document()->undoStack()->count(), 0);

        // Open the dialog: focus moves away from the inspector without creating a premature commit.
        clickInWidget(panel, openBtn);
        QPointer<QDialog> dialog;
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        QTRY_VERIFY(dialog->isVisible());
        QVERIFY(dialog->isModal());
        QVERIFY(dialog->width() >= 720);
        QVERIFY(dialog->height() >= 520);
        QCOMPARE(window.document()->undoStack()->count(), 0);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("return { a: 1 };"));

        auto *view = findCodeDialogView(dialog);
        QVERIFY(view);
        auto *root = view->rootObject();
        QVERIFY(root);
        QCOMPARE(findItem(root, QStringLiteral("code-dialog-title"))->property("text").toString(),
                 QStringLiteral("Code"));
        QCOMPARE(findItem(root, QStringLiteral("code-dialog-language"))->property("text").toString(),
                 QStringLiteral("JavaScript"));
        QVERIFY(!findItem(root, QStringLiteral("code-dialog-readonly"))->isVisible());

        auto *dialogEditor = findItem(root, QStringLiteral("codeTextArea"));
        QVERIFY(dialogEditor);
        QCOMPARE(dialogEditor->property("text").toString(), QStringLiteral("return { draft: inputs.x };"));

        // Unsaved draft already differs from committed value, so Save is enabled immediately.
        auto *saveBtn = findItem(root, QStringLiteral("code-dialog-save"));
        QVERIFY(saveBtn);
        QVERIFY(saveBtn->isEnabled());

        // Edit with plain Enter (inserts newline instead of saving) and check live status bar.
        view->setFocus();
        dialogEditor->forceActiveFocus();
        QTRY_VERIFY(dialogEditor->hasActiveFocus());
        QTest::keyClick(view, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClicks(view, "const y = inputs.x * 2;");
        QTest::keyClick(view, Qt::Key_Return);
        QTest::keyClicks(view, "return { doubled: y };");
        QVERIFY(dialog && dialog->isVisible());
        QCOMPARE(dialogEditor->property("text").toString(),
                 QStringLiteral("const y = inputs.x * 2;\nreturn { doubled: y };"));
        QCOMPARE(findItem(root, QStringLiteral("code-dialog-lines"))->property("text").toString(),
                 QStringLiteral("2 lines"));
        QVERIFY(findItem(root, QStringLiteral("code-dialog-cursor"))->property("text").toString()
                    .startsWith(QStringLiteral("Ln 2, Col ")));

        // Save commits once, updates inferred ports, and supports single-step undo.
        clickInWidget(view, saveBtn);
        QTRY_VERIFY(!dialog);
        QCOMPARE(window.document()->undoStack()->count(), 1);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("const y = inputs.x * 2;\nreturn { doubled: y };"));
        QVERIFY(window.document()->node("code")["dynamic_properties"].toObject().contains("x"));
        QVERIFY(window.document()->node("code")["dynamic_outputs"].toObject().contains("doubled"));

        window.document()->undo();
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("return { a: 1 };"));
    }

    void inlineCanvasOpensDialogPreservesDraftAndSavesWithCtrlEnter() {
        EditorWindow window;
        window.setCatalog(testCatalog());
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("code", "nodetool.code.Code", "return { init: 0 };")}},
            {"edges", QJsonArray{}},
        }}}));
        window.resize(1280, 800);
        window.setDarkTheme(true);
        window.show();
        QVERIFY(window.selectNode("code"));

        auto view = nodetool::test::view(window);
        QVERIFY(view);
        auto &model = static_cast<WorkflowGraphModel &>(window.scene()->graphModel());
        QtNodes::NodeId codeId = QtNodes::InvalidNodeId;
        for (const auto id : model.allNodeIds()) {
            if (model.resourceId(id) == QLatin1String("code")) { codeId = id; }
        }
        QVERIFY(codeId != QtNodes::InvalidNodeId);
        view->fitInView(nodetool::test::itemsBoundingRect(window).adjusted(-40, -40, 40, 40), Qt::KeepAspectRatio);

        auto *presenter = window.findChild<InlinePropertyPresenter *>();
        QVERIFY(presenter);
        const QPointF fieldCenter = window.canvas().nodeOrigin(codeId) + model.inlineFieldRect(codeId, "code").center();
        QTest::mouseClick(view->viewport(), Qt::LeftButton, Qt::NoModifier, view->mapFromScene(fieldCenter));
        QTRY_VERIFY(presenter->active());

        // Geometry alignment with paintCodeField must remain exact.
        const QPoint fieldTopLeft = view->mapFromScene(
            window.canvas().nodeOrigin(codeId) + model.inlineFieldRect(codeId, "code").topLeft());
        QVERIFY(std::abs(presenter->editorRect().left() - fieldTopLeft.x()) <= 1);
        QVERIFY(std::abs(presenter->editorRect().top() - fieldTopLeft.y()) <= 1);
        QVERIFY(std::abs(presenter->editorRect().height()
                         - model.inlineFieldRect(codeId, "code").height() * view->transform().m11()) <= 1);

        auto popup = nodetool::test::overlay(window, "inline-property-overlay");
        QVERIFY(popup);
        auto *inlineEditor = findItem(popup->rootObject(), QStringLiteral("codeTextArea"));
        auto *inlineOpenBtn = findItem(popup->rootObject(), QStringLiteral("code-open-dialog"));
        QVERIFY(inlineEditor);
        QVERIFY(inlineOpenBtn);
        QVERIFY(inlineOpenBtn->isVisible());

        // Type an unsaved draft inside the inline overlay (auto-pairs `{}`), then pop open the dialog.
        inlineEditor->forceActiveFocus();
        inlineEditor->setProperty("text", QString());
        inlineEditor->setProperty("cursorPosition", 0);
        QTest::keyClicks(popup->inputWidget(), "if (inputs.flag) {");
        QCOMPARE(inlineEditor->property("text").toString(), QStringLiteral("if (inputs.flag) {}"));
        QCOMPARE(window.document()->undoStack()->count(), 0);

        // The overlay lays out on its first polish. Click once the button sits on the code frame.
        const auto buttonCenter = [&] {
            return inlineOpenBtn->mapToScene(QPointF(inlineOpenBtn->width() / 2.0, inlineOpenBtn->height() / 2.0));
        };
        QTRY_VERIFY(presenter->editorRect().contains(buttonCenter()));
        QTest::mouseClick(popup->inputWidget(), Qt::LeftButton, Qt::NoModifier, buttonCenter().toPoint());

        // Inline overlay closes cleanly without committing; dialog survives with the unsaved draft.
        QTRY_VERIFY(!presenter->active());
        QPointer<QDialog> dialog;
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        QTRY_VERIFY(dialog->isVisible());
        QCOMPARE(window.document()->undoStack()->count(), 0);

        auto *dialogView = findCodeDialogView(dialog);
        QVERIFY(dialogView);
        auto *dialogEditor = findItem(dialogView->rootObject(), QStringLiteral("codeTextArea"));
        QVERIFY(dialogEditor);
        QCOMPARE(dialogEditor->property("text").toString(), QStringLiteral("if (inputs.flag) {}"));

        // Place cursor inside `{}` -> plain Enter auto-indents, Ctrl+Enter saves and closes.
        dialogView->setFocus();
        dialogEditor->forceActiveFocus();
        QTRY_VERIFY(dialogEditor->hasActiveFocus());
        dialogEditor->setProperty("cursorPosition", QStringLiteral("if (inputs.flag) {").size());
        QTest::keyClick(dialogView, Qt::Key_Return);
        QTest::keyClicks(dialogView, "return { ok: 1 };");
        QVERIFY(dialog && dialog->isVisible());
        QCOMPARE(dialogEditor->property("text").toString(),
                 QStringLiteral("if (inputs.flag) {\n  return { ok: 1 };\n}"));

        QTest::keyClick(dialogView, Qt::Key_Return, Qt::ControlModifier);
        QTRY_VERIFY(!dialog);
        QCOMPARE(window.document()->undoStack()->count(), 1);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("if (inputs.flag) {\n  return { ok: 1 };\n}"));
        QVERIFY(window.document()->node("code")["dynamic_properties"].toObject().contains("flag"));
        QVERIFY(window.document()->node("code")["dynamic_outputs"].toObject().contains("ok"));
    }

    void cancelAndEscapeDiscardChanges() {
        EditorWindow window;
        window.setCatalog(testCatalog());
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("code", "nodetool.code.Code", "return { keep: 1 };")}},
            {"edges", QJsonArray{}},
        }}}));
        window.resize(1280, 800);
        window.show();
        QVERIFY(window.selectNode("code"));

        // Escape discards dialog edits without mutating the node.
        window.showCodeEditorDialog("code", "code", "return { keep: 1 };", "nodetool.code.Code", "Code", true);
        QPointer<QDialog> dialog;
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        auto *view = findCodeDialogView(dialog);
        QVERIFY(view);
        auto *editor = findItem(view->rootObject(), QStringLiteral("codeTextArea"));
        QVERIFY(editor);
        editor->forceActiveFocus();
        QTest::keyClick(view, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClicks(view, "return { discarded: 2 };");
        QTest::keyClick(view, Qt::Key_Escape);
        QTRY_VERIFY(!dialog);
        QCOMPARE(window.document()->undoStack()->count(), 0);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("return { keep: 1 };"));

        // Cancel button also discards edits.
        window.showCodeEditorDialog("code", "code", "return { draft: 99 };", "nodetool.code.Code", "Code", true);
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        view = findCodeDialogView(dialog);
        QVERIFY(view);
        clickInWidget(view, findItem(view->rootObject(), QStringLiteral("code-dialog-cancel")));
        QTRY_VERIFY(!dialog);
        QCOMPARE(window.document()->undoStack()->count(), 0);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("return { keep: 1 };"));
    }

    void pythonLanguageWordWrapAndCopy() {
        EditorWindow window;
        window.setCatalog(testCatalog());
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("scene", "nodetool.python.Script", "class MyScene(Scene):\n  pass")}},
            {"edges", QJsonArray{}},
        }}}));
        window.resize(1280, 800);
        window.show();
        QVERIFY(window.selectNode("scene"));

        window.showCodeEditorDialog("scene", "code", "class MyScene(Scene):\n  pass",
                                    "nodetool.python.Script", "Code", true);
        QPointer<QDialog> dialog;
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        auto *view = findCodeDialogView(dialog);
        QVERIFY(view);
        auto *root = view->rootObject();
        QVERIFY(root);

        QCOMPARE(findItem(root, QStringLiteral("code-dialog-title"))->property("text").toString(),
                 QStringLiteral("Code — Python Script"));
        QCOMPARE(findItem(root, QStringLiteral("code-dialog-language"))->property("text").toString(),
                 QStringLiteral("Python"));

        // Word wrap toggle flips wordWrap state.
        QCOMPARE(root->property("wordWrap").toBool(), false);
        auto *wrapBtn = findItem(root, QStringLiteral("code-dialog-wrap"));
        clickInWidget(view, wrapBtn);
        QTRY_COMPARE(root->property("wordWrap").toBool(), true);
        // Wrapped mode numbers each source line once: two lines, rows 0 and 1.
        auto *frame = findItem(root, QStringLiteral("code-frame"));
        QVERIFY(frame);
        QTRY_COMPARE(frame->property("wrappedGutterLineNumbers").value<QList<int>>(), (QList<int>{0, 1}));
        QCOMPARE(frame->property("wrappedGutterYs").value<QList<qreal>>().size(), 2);
        clickInWidget(view, wrapBtn);
        QTRY_COMPARE(root->property("wordWrap").toBool(), false);

        // Ctrl+/ comments Python code with `# `.
        auto *editor = findItem(root, QStringLiteral("codeTextArea"));
        QVERIFY(editor);
        editor->forceActiveFocus();
        editor->setProperty("cursorPosition", 0);
        QTest::keyClick(view, Qt::Key_Slash, Qt::ControlModifier);
        QCOMPARE(editor->property("text").toString(), QStringLiteral("# class MyScene(Scene):\n  pass"));

        // Copy button puts current editor text on the clipboard.
        QGuiApplication::clipboard()->clear();
        clickInWidget(view, findItem(root, QStringLiteral("code-dialog-copy")));
        QTRY_COMPARE(QGuiApplication::clipboard()->text(), QStringLiteral("# class MyScene(Scene):\n  pass"));

        QTest::keyClick(view, Qt::Key_Escape);
        QTRY_VERIFY(!dialog);
    }

    void readOnlyModeAllowsViewingAndCopyButBlocksEditsAndSave() {
        EditorWindow window;
        window.setCatalog(testCatalog());
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{
                codeNode("code", "nodetool.code.Code", "return { locked: true };", 0, 0),
                QJsonObject{{"id", "src"}, {"type", "source"}, {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", -300}, {"y", 0}}}}}},
            }},
            {"edges", QJsonArray{}},
        }}}));
        window.resize(1280, 800);
        window.show();
        QVERIFY(window.selectNode("code"));

        // Open explicitly in read-only mode.
        window.showCodeEditorDialog("code", "code", "return { locked: true };",
                                    "nodetool.code.Code", "Code", false);
        QPointer<QDialog> dialog;
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        auto *view = findCodeDialogView(dialog);
        QVERIFY(view);
        auto *root = view->rootObject();
        QVERIFY(root);

        QVERIFY(findItem(root, QStringLiteral("code-dialog-readonly"))->isVisible());
        auto *saveBtn = findItem(root, QStringLiteral("code-dialog-save"));
        QVERIFY(saveBtn);
        QVERIFY(!saveBtn->isEnabled());
        QCOMPARE(findItem(root, QStringLiteral("code-dialog-cancel"))->property("text").toString(),
                 QStringLiteral("Close"));

        auto *editor = findItem(root, QStringLiteral("codeTextArea"));
        QVERIFY(editor);
        QCOMPARE(editor->property("readOnly").toBool(), true);
        QCOMPARE(editor->property("enabled").toBool(), true);

        // Typing, Enter, and Ctrl+Enter must not modify text or commit.
        view->setFocus();
        editor->forceActiveFocus();
        QTRY_VERIFY(editor->hasActiveFocus());
        QTest::keyClicks(view, "mutated");
        QTest::keyClick(view, Qt::Key_Return);
        QTest::keyClick(view, Qt::Key_Return, Qt::ControlModifier);
        QCoreApplication::processEvents();
        QVERIFY(dialog && dialog->isVisible());
        QCOMPARE(editor->property("text").toString(), QStringLiteral("return { locked: true };"));
        // Tab inserts no indent in a read-only editor. It moves focus to the footer.
        QTest::keyClick(view, Qt::Key_Tab);
        QVERIFY(!editor->hasActiveFocus());
        QCoreApplication::processEvents();
        QVERIFY(dialog && dialog->isVisible());
        QCOMPARE(editor->property("text").toString(), QStringLiteral("return { locked: true };"));
        QCOMPARE(window.document()->undoStack()->count(), 0);

        // Copy still works in read-only mode.
        QGuiApplication::clipboard()->clear();
        clickInWidget(view, findItem(root, QStringLiteral("code-dialog-copy")));
        QTRY_COMPARE(QGuiApplication::clipboard()->text(), QStringLiteral("return { locked: true };"));

        QTest::keyClick(view, Qt::Key_Escape);
        QTRY_VERIFY(!dialog);

        // Live transition to non-writable (connecting an edge to `code`) disables editing and blocks save.
        window.showCodeEditorDialog("code", "code", "return { edited: 1 };",
                                    "nodetool.code.Code", "Code", true);
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        view = findCodeDialogView(dialog);
        root = view->rootObject();
        QVERIFY(root->property("writable").toBool());

        QVERIFY(window.document()->applyCommand({
            {"op", "addEdge"},
            {"edge", QJsonObject{
                {"id", "e1"},
                {"source", "src"},
                {"sourceHandle", "out"},
                {"target", "code"},
                {"targetHandle", "code"},
            }},
        }));
        QTRY_VERIFY(!root->property("writable").toBool());
        QVERIFY(!findItem(root, QStringLiteral("code-dialog-save"))->isEnabled());
        // Even if saveRequested were somehow emitted, C++ rejects stale/unwritable commit.
        QMetaObject::invokeMethod(root, "saveRequested", Q_ARG(QString, QStringLiteral("return { bad: 1 };")));
        QTRY_VERIFY(!dialog);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("return { locked: true };"));
    }

    void scopeInvalidationPreventsStaleCommits() {
        EditorWindow window;
        window.setCatalog(testCatalog());
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("code", "nodetool.code.Code", "return { v: 1 };")}},
            {"edges", QJsonArray{}},
        }}}));
        window.resize(1280, 800);
        window.show();
        QVERIFY(window.selectNode("code"));

        // Deleting the target node closes the dialog safely.
        window.showCodeEditorDialog("code", "code", "return { unsaved: 2 };",
                                    "nodetool.code.Code", "Code", true);
        QPointer<QDialog> dialog;
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);
        QVERIFY(window.document()->applyCommand({{"op", "removeNodes"}, {"ids", QJsonArray{"code"}}}));
        QTRY_VERIFY(!dialog);

        // Reloading a new document (documentEpochChanged) closes the dialog without committing.
        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("code", "nodetool.code.Code", "return { doc: 1 };")}},
            {"edges", QJsonArray{}},
        }}}));
        QVERIFY(window.selectNode("code"));
        window.showCodeEditorDialog("code", "code", "return { stale: 99 };",
                                    "nodetool.code.Code", "Code", true);
        QTRY_VERIFY(findCodeDialog(window) != nullptr);
        dialog = findCodeDialog(window);

        QVERIFY(window.document()->load({{"graph", QJsonObject{
            {"nodes", QJsonArray{codeNode("code", "nodetool.code.Code", "return { doc: 2 };")}},
            {"edges", QJsonArray{}},
        }}}));
        QTRY_VERIFY(!dialog);
        QCOMPARE(window.document()->node("code")["data"].toObject()["code"].toString(),
                 QStringLiteral("return { doc: 2 };"));
        QCOMPARE(window.document()->undoStack()->count(), 0);
    }
};

QTEST_MAIN(CodeEditorDialogTest)
#include "CodeEditorDialogTest.moc"
