#include "StoryWorkspaceFixture.h"
#include "StoryboardSceneModel.h"
#include "StoryboardShotModel.h"
#include "StoryboardTextDraft.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QtQml/qqmlextensionplugin.h>
#include <QtTest>

Q_IMPORT_QML_PLUGIN(NodeTool_StoryboardPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_MediaPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ModelPickerPlugin)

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

        // 2. Switch to Text View, edit Markdown, switch to Board View (unloads Text View), switch back.
        board->setProperty("viewMode", QStringLiteral("text"));
        QCoreApplication::processEvents();
        auto* textLoader = board->findChild<QObject*>(QStringLiteral("storyboardTextViewLoader"));
        QVERIFY(textLoader && textLoader->property("item").value<QObject*>());
        auto* draft = workspace.textDraft();
        QVERIFY(draft != nullptr);
        const QString editedMd = draft->markdown() + QStringLiteral("\n### Boat departs {#sh-3}\nRipples fade.\n");
        draft->setMarkdown(editedMd);
        QVERIFY(draft->parseNow());
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));

        board->setProperty("viewMode", QStringLiteral("board"));
        QCoreApplication::processEvents();
        QVERIFY(textLoader->property("item").value<QObject*>() == nullptr);

        board->setProperty("viewMode", QStringLiteral("text"));
        QCoreApplication::processEvents();
        auto* reloadedTextView = textLoader->property("item").value<QObject*>();
        QVERIFY(reloadedTextView != nullptr);
        QCOMPARE(reloadedTextView->property("markdownText").toString(), editedMd);
        QVERIFY(reloadedTextView->property("dirty").toBool());

        // 3. Inject concurrent external update -> Conflict blocks Apply without overwriting.
        QJsonObject concurrent = controller.resultJson();
        auto concDoc = concurrent.value(u"document").toObject();
        concDoc.insert(QStringLiteral("brief"), QStringLiteral("Concurrent external brief"));
        concurrent.insert(QStringLiteral("document"), concDoc);
        controller.injectExternalUpdate(concurrent);
        QCOMPARE(draft->stateName(), QStringLiteral("conflict"));
        QVERIFY(!draft->apply());
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"brief").toString(),
                 QStringLiteral("Concurrent external brief"));

        // 4. Reload resolves conflict; apply + fail save + retrySave succeeds cleanly.
        draft->reloadFromWorkspace();
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        const QString finalMd = draft->markdown() + QStringLiteral("\n### Pier night {#sh-3}\nMist rolls in.\n");
        draft->setMarkdown(finalMd);
        QVERIFY(draft->parseNow());

        controller.failNextSaveStart = true;
        QVERIFY(!draft->apply());
        QCOMPARE(draft->stateName(), QStringLiteral("saveFailed"));
        QVERIFY(draft->canRetrySave());

        QVERIFY(draft->retrySave());
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QCOMPARE(workspace.shotModel()->count(), 3);

        // 5. Patch legacy shot's camera.lens -> normalizes & preserves legacy movement + int64 extension.
        QVERIFY(workspace.editStoryboard(
            QStringLiteral("patchShotField"),
            QJsonObject{{QStringLiteral("shotId"), QStringLiteral("sh-1")},
                        {QStringLiteral("field"), QStringLiteral("camera.lens")},
                        {QStringLiteral("value"), QStringLiteral("35mm")}}));
        QVERIFY(workspace.save());
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraMovement,
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraLens, QStringLiteral("35mm"));

        // 6. Reopen from persisted state & verify exact int64 survived, then undo restores previous state.
        controller.reopenFromDisk();
        const QJsonObject persistedShot0 = workspace.activeResourceJson()
            .value(u"document").toObject().value(u"shots").toArray().at(0).toObject();
        QCOMPARE(persistedShot0.value(u"custom_seed").toInteger(), qint64(9007199254740993LL));
        QCOMPARE(persistedShot0.value(u"camera").toObject().value(u"movement").toString(),
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(persistedShot0.value(u"camera").toObject().value(u"lens").toString(),
                 QStringLiteral("35mm"));

        QVERIFY(workspace.canUndo());
        QVERIFY(workspace.undo());
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraMovement,
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(workspace.shotModel()->shotAt(0).cameraLens, QString());
    }
};

QTEST_MAIN(TestStoryboardQml)
#include "tst_storyboardqml.moc"
