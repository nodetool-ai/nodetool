#include "StoryWorkspaceFixture.h"
#include "StoryboardSceneModel.h"
#include "StoryboardShotModel.h"
#include "StoryboardTextDraft.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QtQml/qqmlextensionplugin.h>
#include <QtTest>

Q_IMPORT_QML_PLUGIN(NodeTool_StoryboardPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_MediaPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ModelPickerPlugin)

using nt::storyboard::test::DeterministicStoryController;
using nt::storyboard::test::StoryWorkspaceFixture;

namespace {

class StubRenders final : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool busy READ busy CONSTANT)
    Q_PROPERTY(QString error READ error CONSTANT)
    Q_PROPERTY(QString state READ state NOTIFY stateChanged)
    Q_PROPERTY(int activeRenderCount READ activeRenderCount CONSTANT)
    Q_PROPERTY(int queuedRenderCount READ queuedRenderCount CONSTANT)
public:
    bool busy() const { return false; }
    QString error() const { return {}; }
    QString state() const { return QStringLiteral("idle"); }
    int activeRenderCount() const { return 0; }
    int queuedRenderCount() const { return 0; }
    Q_INVOKABLE bool isShotRendering(const QString&) const { return false; }
    Q_INVOKABLE void cancel() {}
signals:
    void stateChanged();
};

class StubMediaBrowser final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap details READ details NOTIFY detailsChanged)
    Q_PROPERTY(QVariantMap thumbnails READ thumbnails NOTIFY thumbnailsChanged)
    Q_PROPERTY(QVariantMap originals READ originals NOTIFY originalsChanged)
public:
    QVariantMap details() const { return {}; }
    QVariantMap thumbnails() const { return {}; }
    QVariantMap originals() const { return {}; }
    Q_INVOKABLE void requestThumbnail(const QString&) {}
    Q_INVOKABLE void requestOriginal(const QString&) {}
signals:
    void detailsChanged();
    void thumbnailsChanged();
    void originalsChanged();
};

void typeIntoMarkdownEditor(QQuickWindow& window, QQuickItem* editor, const QString& textToAppend) {
    QVERIFY(editor != nullptr);
    editor->forceActiveFocus();
    QCoreApplication::processEvents();
    QVERIFY(editor->hasActiveFocus());

    const int startLen = editor->property("text").toString().size();
    editor->setProperty("cursorPosition", startLen);

    const QStringList lines = textToAppend.split(QLatin1Char('\n'));
    for (int i = 0; i < lines.size(); ++i) {
        if (i > 0) {
            QTest::keyClick(&window, Qt::Key_Return);
        }
        for (const QChar ch : lines.at(i)) {
            QTest::keyClick(&window, ch.toLatin1());
        }
    }
    QCoreApplication::processEvents();
    QVERIFY(editor->hasActiveFocus());
    QCOMPARE(editor->property("cursorPosition").toInt(), startLen + textToAppend.size());
}

void clickQuickItem(QQuickWindow& window, QQuickItem* item) {
    QVERIFY(item != nullptr);
    QTRY_VERIFY(item->isVisible() && item->isEnabled() && item->width() > 0 && item->height() > 0);
    const QPoint center = item->mapToScene(QPointF(item->width() * 0.5, item->height() * 0.5)).toPoint();
    QTest::mouseClick(&window, Qt::LeftButton, Qt::NoModifier, center);
    QCoreApplication::processEvents();
}

} // namespace

// End-to-end production QML integration test (P3.2) exercising the real
// StoryWorkspace, StoryboardShotModel, StoryboardSceneModel, StoryboardTextDraft,
// and production StoryboardBoard / BeatSheet / CutPreview / TextView QML.
class TestStoryboardQml final : public QObject {
    Q_OBJECT
private slots:
    void fullLegacyBoardEditSwitchConflictSaveReopenUndoFlow() {
        StoryWorkspaceFixture fixture(StoryWorkspaceFixture::legacyWaterlineBoard());
        auto& workspace = fixture.workspace();
        auto& controller = fixture.controller();
        StubRenders renders;
        StubMediaBrowser browser;

        // Opening a legacy board creates zero implicit saves or dirty state.
        QCOMPARE(controller.saveStarts, 0);
        QVERIFY(!workspace.dirty());
        QCOMPARE(workspace.shotModel()->count(), 2);
        QCOMPARE(workspace.sceneModel()->count(), 1);
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraMovement,
                 QStringLiteral("Extreme wide, low at the waterline"));

        QQuickWindow window;
        window.resize(1024, 760);
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));

        QQmlEngine engine;
        QQmlComponent comp(&engine);
        comp.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardBoard { width: 1024; height: 760 }
        )", QUrl());
        QVERIFY2(comp.isReady(), qPrintable(comp.errorString()));
        QScopedPointer<QObject> board(comp.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&workspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("renders"), QVariant::fromValue(&renders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
        }));
        QVERIFY2(board != nullptr, qPrintable(comp.errorString()));
        auto* boardItem = qobject_cast<QQuickItem*>(board.get());
        QVERIFY(boardItem != nullptr);
        boardItem->setParentItem(window.contentItem());
        boardItem->setSize(QSizeF(1024, 760));
        QCoreApplication::processEvents();

        // 1. Switch to Beat Sheet and Cut Preview: both see all 2 shots via real Qt sequences/models.
        board->setProperty("viewMode", QStringLiteral("beats"));
        QCoreApplication::processEvents();
        auto* beatLoader = board->findChild<QObject*>(QStringLiteral("storyboardBeatSheetLoader"));
        QVERIFY(beatLoader && beatLoader->property("item").value<QObject*>());
        QCOMPARE(beatLoader->property("item").value<QObject*>()->property("shotCount").toInt(), 2);

        board->setProperty("viewMode", QStringLiteral("preview"));
        QCoreApplication::processEvents();
        auto* previewLoader = board->findChild<QObject*>(QStringLiteral("storyboardCutPreviewLoader"));
        QVERIFY(previewLoader && previewLoader->property("item").value<QObject*>());
        QCOMPARE(previewLoader->property("item").value<QObject*>()->property("shotCount").toInt(), 2);

        // 2. Switch to Text View, drive storyboardMarkdownEditor via real Qt key events,
        //    switch to Board View (unloads Text View), and switch back.
        board->setProperty("viewMode", QStringLiteral("text"));
        QCoreApplication::processEvents();
        auto* textLoader = board->findChild<QObject*>(QStringLiteral("storyboardTextViewLoader"));
        QVERIFY(textLoader != nullptr);
        auto* textView = textLoader->property("item").value<QObject*>();
        QVERIFY(textView != nullptr);
        auto* draft = workspace.textDraft();
        QVERIFY(draft != nullptr);

        auto* editor = textView->findChild<QQuickItem*>(QStringLiteral("storyboardMarkdownEditor"));
        const QString baseMd = draft->markdown();
        const QString appended1 = QStringLiteral("\n### Boat departs {#sh-3}\nRipples fade.\n");
        typeIntoMarkdownEditor(window, editor, appended1);
        const QString editedMd = baseMd + appended1;
        QCOMPARE(draft->markdown(), editedMd);
        QTRY_COMPARE(draft->stateName(), QStringLiteral("dirty"));

        board->setProperty("viewMode", QStringLiteral("board"));
        QCoreApplication::processEvents();
        QVERIFY(textLoader->property("item").value<QObject*>() == nullptr);

        board->setProperty("viewMode", QStringLiteral("text"));
        QCoreApplication::processEvents();
        auto* reloadedTextView = textLoader->property("item").value<QObject*>();
        QVERIFY(reloadedTextView != nullptr);
        QCOMPARE(reloadedTextView->property("markdownText").toString(), editedMd);
        QVERIFY(reloadedTextView->property("dirty").toBool());
        auto* reloadedEditor = reloadedTextView->findChild<QQuickItem*>(QStringLiteral("storyboardMarkdownEditor"));
        QVERIFY(reloadedEditor != nullptr);
        QCOMPARE(reloadedEditor->property("text").toString(), editedMd);

        // 3. Inject concurrent external update -> Conflict disables Apply and blocks overwrite.
        QJsonObject concurrent = controller.resultJson();
        auto concDoc = concurrent.value(u"document").toObject();
        concDoc.insert(QStringLiteral("brief"), QStringLiteral("Concurrent external brief"));
        concurrent.insert(QStringLiteral("document"), concDoc);
        controller.injectExternalUpdate(concurrent);
        QCOMPARE(draft->stateName(), QStringLiteral("conflict"));
        auto* applyBtn = reloadedTextView->findChild<QQuickItem*>(QStringLiteral("markdownApplyButton"));
        QVERIFY(applyBtn != nullptr);
        QVERIFY(!applyBtn->isEnabled());
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"brief").toString(),
                 QStringLiteral("Concurrent external brief"));

        // Reload resolves conflict; type new shot in storyboardMarkdownEditor and click markdownApplyButton.
        draft->reloadFromWorkspace();
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        const QString appended2 = QStringLiteral("\n### Pier night {#sh-3}\nMist rolls in.\n");
        typeIntoMarkdownEditor(window, reloadedEditor, appended2);
        QTRY_COMPARE(draft->stateName(), QStringLiteral("dirty"));

        // 4. Deferred save failure -> UI shows Retry save -> clicking markdownApplyButton retries ->
        //    typing during in-flight save keeps newer text Dirty -> clicking markdownRevertButton reverts cleanly.
        controller.deferSaves = true;
        clickQuickItem(window, applyBtn);
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        controller.finishDeferredSave(false, QStringLiteral("Simulated network timeout"));
        QCOMPARE(draft->stateName(), QStringLiteral("saveFailed"));
        QVERIFY(draft->canRetrySave());
        QCOMPARE(applyBtn->property("text").toString(), QStringLiteral("Retry save"));
        QVERIFY(applyBtn->isEnabled());

        // Click the Retry save button in QML.
        const QString confirmedMd = draft->markdown();
        clickQuickItem(window, applyBtn);
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        // Type another edit while the deferred retry save is still in flight.
        const QString inFlightAppend = QStringLiteral("\n### Dawn fog {#sh-4}\nBirds call.\n");
        typeIntoMarkdownEditor(window, reloadedEditor, inFlightAppend);
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        // Deferred save completes for sh-3 -> newer sh-4 edit remains Dirty.
        controller.finishDeferredSave(true);
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));
        QCOMPARE(workspace.shotModel()->count(), 3);
        QCOMPARE(draft->markdown(), confirmedMd + inFlightAppend);

        // Blur editor to exercise onValueCommitted, then click Revert button in QML ->
        // restores confirmed sh-3 text and outline cleanly.
        boardItem->forceActiveFocus();
        QCoreApplication::processEvents();
        auto* revertBtn = reloadedTextView->findChild<QQuickItem*>(QStringLiteral("markdownRevertButton"));
        clickQuickItem(window, revertBtn);
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QCOMPARE(draft->markdown(), confirmedMd);
        QCOMPARE(reloadedEditor->property("text").toString(), confirmedMd);
        QCOMPARE(draft->shotCount(), 3);

        // 5. Loader destruction while a deferred save is in flight still confirms cleanly.
        const QString appended4 = QStringLiteral("\n### Morning shore {#sh-4}\nSun breaks.\n");
        typeIntoMarkdownEditor(window, reloadedEditor, appended4);
        QTRY_COMPARE(draft->stateName(), QStringLiteral("dirty"));
        clickQuickItem(window, applyBtn);
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        board->setProperty("viewMode", QStringLiteral("board"));
        QCoreApplication::processEvents();
        QVERIFY(textLoader->property("item").value<QObject*>() == nullptr);

        controller.finishDeferredSave(true);
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QCOMPARE(workspace.shotModel()->count(), 4);
        controller.deferSaves = false;

        // 6. Patch legacy shot's camera.lens -> normalizes & preserves legacy movement + int64 extension.
        QVERIFY(workspace.editStoryboard(
            QStringLiteral("patchShotField"),
            QJsonObject{{QStringLiteral("shotId"), QStringLiteral("sh-1")},
                        {QStringLiteral("field"), QStringLiteral("camera.lens")},
                        {QStringLiteral("value"), QStringLiteral("35mm")}}));
        QVERIFY(workspace.save());
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraMovement,
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraLens, QStringLiteral("35mm"));

        // Same-session undo restores previous camera state cleanly; redo returns to the saved state.
        QVERIFY(workspace.canUndo());
        QVERIFY(workspace.undo());
        QVERIFY(workspace.dirty());
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraMovement,
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraLens, QString());
        QVERIFY(workspace.redo());
        QVERIFY(!workspace.dirty());

        // 7. Real reopen from serialized JSON bytes into a brand-new workspace and board instance.
        const QByteArray persistedBytes = controller.persistedJsonBytes();
        QVERIFY(!persistedBytes.isEmpty());
        const QJsonObject reloadedBoardJson = DeterministicStoryController::parseBoardJsonBytes(persistedBytes);
        QVERIFY(!reloadedBoardJson.isEmpty());

        StoryWorkspaceFixture reopenedFixture(reloadedBoardJson);
        auto& reopenedWs = reopenedFixture.workspace();
        QCOMPARE(reopenedWs.shotModel()->count(), 4);
        const QJsonObject persistedShot0 = reopenedWs.activeResourceJson()
            .value(u"document").toObject().value(u"shots").toArray().at(0).toObject();
        QCOMPARE(persistedShot0.value(u"custom_seed").toInteger(), qint64(9007199254740993LL));
        QCOMPARE(persistedShot0.value(u"camera").toObject().value(u"movement").toString(),
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(persistedShot0.value(u"camera").toObject().value(u"lens").toString(),
                 QStringLiteral("35mm"));
        QCOMPARE(reopenedWs.shotModel()->shotAt(0).cameraMovement,
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(reopenedWs.shotModel()->shotAt(0).cameraLens, QStringLiteral("35mm"));
    }
};

QTEST_MAIN(TestStoryboardQml)
#include "tst_storyboardqml.moc"
