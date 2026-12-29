#include "StoryWorkspace.h"
#include "StoryboardSceneModel.h"
#include "StoryboardShotModel.h"

#include <QAbstractItemModelTester>
#include <QJsonArray>
#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

namespace {

class ModelTestController final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit ModelTestController(QJsonObject initial, QObject* parent = nullptr)
        : QObject(parent), m_result(std::move(initial)) {}
    QVariantMap result() const { return m_result.toVariantMap(); }
    bool busy() const { return false; }
    QString error() const { return {}; }
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited, const QByteArray&) {
        m_result = edited;
        emit changed();
        return true;
    }
    void setBoard(QJsonObject next) {
        m_result = std::move(next);
        emit changed();
    }
signals:
    void changed();
private:
    QJsonObject m_result;
};

QJsonObject makeLargeBoard(int count) {
    QJsonArray shots;
    for (int i = 0; i < count; ++i) {
        QJsonObject s{
            {QStringLiteral("id"), QStringLiteral("shot-%1").arg(i, 3, 10, QLatin1Char('0'))},
            {QStringLiteral("scene_id"), i < count / 2 ? QStringLiteral("sc1") : QStringLiteral("sc2")},
            {QStringLiteral("index"), i},
            {QStringLiteral("slug"), QStringLiteral("Slug %1").arg(i)},
            {QStringLiteral("action"), QStringLiteral("Action %1").arg(i)},
            {QStringLiteral("duration_seconds"), 3.0},
            {QStringLiteral("status"), QStringLiteral("planned")},
            {QStringLiteral("custom_ext"), QStringLiteral("keep-%1").arg(i)},
        };
        if (i == 0) {
            s.insert(QStringLiteral("camera"), QStringLiteral("Extreme wide, low at the waterline"));
        } else if (i == 1) {
            s.insert(QStringLiteral("camera"), QJsonValue::Null);
        }
        shots.append(s);
    }
    return QJsonObject{
        {QStringLiteral("id"), QStringLiteral("board-large")},
        {QStringLiteral("name"), QStringLiteral("Large Board")},
        {QStringLiteral("document"), QJsonObject{
            {QStringLiteral("aspectRatio"), QStringLiteral("16:9")},
            {QStringLiteral("shots"), shots},
            {QStringLiteral("screenplay"), QJsonObject{
                {QStringLiteral("scenes"), QJsonArray{
                    QJsonObject{{QStringLiteral("id"), QStringLiteral("sc1")}, {QStringLiteral("slugline"), QStringLiteral("INT. LAKE - DUSK")}},
                    QJsonObject{{QStringLiteral("id"), QStringLiteral("sc2")}, {QStringLiteral("slugline"), QStringLiteral("EXT. PIER - NIGHT")}},
                }},
            }},
        }},
    };
}

} // namespace

class TestStoryboardModels final : public QObject {
    Q_OBJECT
private slots:
    void projectsBoardMetadataAndDraftChanges() {
        auto board = makeLargeBoard(2);
        auto doc = board.value("document").toObject();
        doc.insert("brief", "A test");
        doc.insert("style", "Ink");
        doc.insert("aspectRatio", "4:3");
        doc.insert("imageModel", QJsonObject{{"id", "still"}});
        doc.insert("directorModel", QJsonObject{{"id", "text"}});
        doc.insert("videoModel", QJsonObject{{"id", "movie"}});
        doc.insert("entityIds", QJsonArray{"hero"});
        board.insert("document", doc);
        ModelTestController controller(board);
        StoryWorkspace workspace;
        workspace.setController(&controller);
        QCOMPARE(workspace.metaObject()->indexOfProperty("resource"), -1);
        QCOMPARE(workspace.brief(), "A test");
        QCOMPARE(workspace.style(), "Ink");
        QCOMPARE(workspace.aspectRatio(), "4:3");
        QCOMPARE(workspace.imageModelId(), "still");
        QCOMPARE(workspace.directorModelId(), "text");
        QCOMPARE(workspace.videoModelId(), "movie");
        QCOMPARE(workspace.boardEntityIds(), QStringList{"hero"});
        QSignalSpy changes(&workspace, &StoryWorkspace::resourceChanged);
        QVERIFY(workspace.patchBoard("style", "Paint"));
        QCOMPARE(workspace.style(), "Paint");
        QCOMPARE(changes.count(), 1);
        QVERIFY(workspace.undo());
        QCOMPARE(workspace.style(), "Ink");
    }

    void projectsLargeBoardWithTargetedRowNotificationsAndUndo() {
        ModelTestController controller(makeLargeBoard(120));
        StoryWorkspace workspace;
        workspace.setController(&controller);

        auto* shots = workspace.shotModel();
        auto* scenes = workspace.sceneModel();
        QVERIFY(shots != nullptr);
        QVERIFY(scenes != nullptr);

        QAbstractItemModelTester shotTester(shots, QAbstractItemModelTester::FailureReportingMode::QtTest);
        QAbstractItemModelTester sceneTester(scenes, QAbstractItemModelTester::FailureReportingMode::QtTest);

        QCOMPARE(shots->count(), 120);
        QCOMPARE(scenes->count(), 2);
        QCOMPARE(shots->shotAt(0).cameraMovement, QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(shots->shotAt(1).cameraMovement, QString());

        QSignalSpy resetSpy(shots, &QAbstractItemModel::modelReset);
        QSignalSpy dataSpy(shots, &QAbstractItemModel::dataChanged);
        QSignalSpy insertSpy(shots, &QAbstractItemModel::rowsInserted);
        QSignalSpy removeSpy(shots, &QAbstractItemModel::rowsRemoved);
        QSignalSpy moveSpy(shots, &QAbstractItemModel::rowsMoved);

        // Editing one shot emits targeted dataChanged for that single row only (zero resets).
        QVERIFY(workspace.patchShot(QStringLiteral("shot-042"), QStringLiteral("action"), QStringLiteral("Updated action 42")));
        QCOMPARE(resetSpy.count(), 0);
        QCOMPARE(dataSpy.count(), 1);
        QCOMPARE(dataSpy.first().at(0).toModelIndex().row(), 42);
        QCOMPARE(dataSpy.first().at(1).toModelIndex().row(), 42);
        QCOMPARE(shots->shotById(QStringLiteral("shot-042")).action, QStringLiteral("Updated action 42"));
        // Unknown extension field survives on the underlying document.
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray()
                     .at(42).toObject().value(u"custom_ext").toString(),
                 QStringLiteral("keep-42"));

        // Inserting a shot emits rowsInserted without resetting.
        const QString insertedId = workspace.insertShot(QStringLiteral("shot-005"));
        QVERIFY(!insertedId.isEmpty());
        QCOMPARE(resetSpy.count(), 0);
        QCOMPARE(insertSpy.count(), 1);
        QCOMPARE(shots->count(), 121);
        QCOMPARE(shots->indexOfShot(insertedId), 6);

        // Moving a shot emits rowsMoved without resetting.
        QVERIFY(workspace.nudgeShot(insertedId, -1));
        QCOMPARE(resetSpy.count(), 0);
        QCOMPARE(moveSpy.count(), 1);
        QCOMPARE(shots->indexOfShot(insertedId), 5);

        // Undo restores previous order without resetting.
        QVERIFY(workspace.undo());
        QCOMPARE(resetSpy.count(), 0);
        QCOMPARE(shots->indexOfShot(insertedId), 6);

        // Removing the shot emits rowsRemoved without resetting.
        QVERIFY(workspace.removeShot(insertedId));
        QCOMPARE(resetSpy.count(), 0);
        QCOMPARE(removeSpy.count(), 1);
        QCOMPARE(shots->count(), 120);

        // Switching to a different document resets the model cleanly.
        QJsonObject other = makeLargeBoard(4);
        other.insert(QStringLiteral("id"), QStringLiteral("board-other"));
        controller.setBoard(other);
        QCOMPARE(resetSpy.count(), 1);
        QCOMPARE(shots->count(), 4);
    }

    void synchronousRowNotificationSlotsSeeConsistentIdMaps() {
        StoryboardShotModel shots;
        StoryboardSceneModel scenes;
        QAbstractItemModelTester shotTester(&shots, QAbstractItemModelTester::FailureReportingMode::QtTest);
        QAbstractItemModelTester sceneTester(&scenes, QAbstractItemModelTester::FailureReportingMode::QtTest);

        auto makeProj = [](const QList<QPair<QString, QString>>& pairs) {
            QJsonArray rawShots;
            QJsonArray rawScenes;
            QSet<QString> seenScenes;
            for (int i = 0; i < pairs.size(); ++i) {
                rawShots.append(QJsonObject{
                    {QStringLiteral("id"), pairs.at(i).first},
                    {QStringLiteral("scene_id"), pairs.at(i).second},
                    {QStringLiteral("index"), i},
                    {QStringLiteral("action"), QStringLiteral("Action ") + pairs.at(i).first},
                });
                if (!seenScenes.contains(pairs.at(i).second)) {
                    seenScenes.insert(pairs.at(i).second);
                    rawScenes.append(QJsonObject{
                        {QStringLiteral("id"), pairs.at(i).second},
                        {QStringLiteral("slugline"), QStringLiteral("Scene ") + pairs.at(i).second},
                    });
                }
            }
            return nt::storyboard::projectStoryboardDocument(QJsonObject{
                {QStringLiteral("shots"), rawShots},
                {QStringLiteral("screenplay"), QJsonObject{{QStringLiteral("scenes"), rawScenes}}},
            });
        };

        const QString docId = QStringLiteral("doc-sync-slots");
        const auto initial = makeProj({
            {QStringLiteral("A"), QStringLiteral("sc1")},
            {QStringLiteral("B"), QStringLiteral("sc2")},
        });
        shots.sync(docId, initial);
        scenes.sync(docId, initial);

        int shotInsertHits = 0;
        int shotMoveHits = 0;
        int shotRemoveHits = 0;
        int sceneInsertHits = 0;
        int sceneMoveHits = 0;
        int sceneRemoveHits = 0;

        auto verifyAllShots = [&shots]() {
            for (int r = 0; r < shots.count(); ++r) {
                const auto v = shots.shotAt(r);
                QCOMPARE(shots.indexOfShot(v.id), r);
                QCOMPARE(shots.shotById(v.id).id, v.id);
            }
        };
        auto verifyAllScenes = [&scenes]() {
            for (int r = 0; r < scenes.count(); ++r) {
                const auto v = scenes.sceneAt(r);
                QCOMPARE(scenes.indexOfScene(v.id), r);
                QCOMPARE(scenes.sceneById(v.id).id, v.id);
            }
        };

        connect(&shots, &QAbstractItemModel::rowsInserted, this, [&](const QModelIndex&, int first, int last) {
            ++shotInsertHits;
            for (int r = first; r <= last; ++r) {
                const QString id = shots.shotAt(r).id;
                QCOMPARE(shots.indexOfShot(id), r);
                QCOMPARE(shots.shotById(id).id, id);
            }
            verifyAllShots();
        }, Qt::DirectConnection);
        connect(&shots, &QAbstractItemModel::rowsMoved, this, [&](const QModelIndex&, int, int, const QModelIndex&, int) {
            ++shotMoveHits;
            verifyAllShots();
        }, Qt::DirectConnection);
        connect(&shots, &QAbstractItemModel::rowsRemoved, this, [&](const QModelIndex&, int, int) {
            ++shotRemoveHits;
            // Looking up the removed tail ID must return an empty ShotView (never out-of-bounds).
            QCOMPARE(shots.shotById(QStringLiteral("B")).id, QString());
            QCOMPARE(shots.indexOfShot(QStringLiteral("B")), -1);
            verifyAllShots();
        }, Qt::DirectConnection);

        connect(&scenes, &QAbstractItemModel::rowsInserted, this, [&](const QModelIndex&, int first, int last) {
            ++sceneInsertHits;
            for (int r = first; r <= last; ++r) {
                const QString id = scenes.sceneAt(r).id;
                QCOMPARE(scenes.indexOfScene(id), r);
                QCOMPARE(scenes.sceneById(id).id, id);
            }
            verifyAllScenes();
        }, Qt::DirectConnection);
        connect(&scenes, &QAbstractItemModel::rowsMoved, this, [&](const QModelIndex&, int, int, const QModelIndex&, int) {
            ++sceneMoveHits;
            verifyAllScenes();
        }, Qt::DirectConnection);
        connect(&scenes, &QAbstractItemModel::rowsRemoved, this, [&](const QModelIndex&, int, int) {
            ++sceneRemoveHits;
            QCOMPARE(scenes.sceneById(QStringLiteral("sc2")).id, QString());
            QCOMPARE(scenes.indexOfScene(QStringLiteral("sc2")), -1);
            verifyAllScenes();
        }, Qt::DirectConnection);

        // Insert C / sc3.
        const auto withC = makeProj({
            {QStringLiteral("A"), QStringLiteral("sc1")},
            {QStringLiteral("C"), QStringLiteral("sc3")},
            {QStringLiteral("B"), QStringLiteral("sc2")},
        });
        shots.sync(docId, withC);
        scenes.sync(docId, withC);
        QCOMPARE(shotInsertHits, 1);
        QCOMPARE(sceneInsertHits, 1);

        // Move B / sc2 ahead of C / sc3.
        const auto moved = makeProj({
            {QStringLiteral("A"), QStringLiteral("sc1")},
            {QStringLiteral("B"), QStringLiteral("sc2")},
            {QStringLiteral("C"), QStringLiteral("sc3")},
        });
        shots.sync(docId, moved);
        scenes.sync(docId, moved);
        QCOMPARE(shotMoveHits, 1);
        QCOMPARE(sceneMoveHits, 1);

        // Remove B / sc2 (triggers rowsRemoved slot querying shotById("B") / sceneById("sc2")).
        const auto removed = makeProj({
            {QStringLiteral("A"), QStringLiteral("sc1")},
            {QStringLiteral("C"), QStringLiteral("sc3")},
        });
        shots.sync(docId, removed);
        scenes.sync(docId, removed);
        QCOMPARE(shotRemoveHits, 1);
        QCOMPARE(sceneRemoveHits, 1);
    }

    void duplicateAndEmptyIdsFallBackToCleanResetWithoutStaleRows() {
        StoryboardShotModel shots;
        StoryboardSceneModel scenes;
        QAbstractItemModelTester shotTester(&shots, QAbstractItemModelTester::FailureReportingMode::QtTest);
        QAbstractItemModelTester sceneTester(&scenes, QAbstractItemModelTester::FailureReportingMode::QtTest);

        const QString docId = QStringLiteral("doc-dup");
        nt::storyboard::StoryboardProjection dupProj;
        nt::storyboard::ShotView sA1; sA1.id = QStringLiteral("A"); sA1.action = QStringLiteral("First A");
        nt::storyboard::ShotView sA2; sA2.id = QStringLiteral("A"); sA2.action = QStringLiteral("Second A");
        nt::storyboard::ShotView sB; sB.id = QStringLiteral("B"); sB.action = QStringLiteral("Shot B");
        dupProj.shots = {sA1, sA2, sB};
        nt::storyboard::SceneView scA1; scA1.id = QStringLiteral("scA");
        nt::storyboard::SceneView scA2; scA2.id = QStringLiteral("scA");
        nt::storyboard::SceneView scB; scB.id = QStringLiteral("scB");
        dupProj.scenes = {scA1, scA2, scB};

        shots.sync(docId, dupProj);
        scenes.sync(docId, dupProj);
        QCOMPARE(shots.count(), 3);
        QCOMPARE(scenes.count(), 3);

        QSignalSpy shotResetSpy(&shots, &QAbstractItemModel::modelReset);
        QSignalSpy sceneResetSpy(&scenes, &QAbstractItemModel::modelReset);

        // Shrinking [A, A, B] -> [A, B] must reset cleanly to 2 rows (never leave [A, B, A]).
        nt::storyboard::StoryboardProjection cleanProj;
        cleanProj.shots = {sA1, sB};
        cleanProj.scenes = {scA1, scB};
        shots.sync(docId, cleanProj);
        scenes.sync(docId, cleanProj);

        QCOMPARE(shotResetSpy.count(), 1);
        QCOMPARE(sceneResetSpy.count(), 1);
        QCOMPARE(shots.count(), 2);
        QCOMPARE(shots.shotAt(0).id, QStringLiteral("A"));
        QCOMPARE(shots.shotAt(1).id, QStringLiteral("B"));
        QCOMPARE(shots.indexOfShot(QStringLiteral("B")), 1);
        QCOMPARE(scenes.count(), 2);
        QCOMPARE(scenes.sceneAt(0).id, QStringLiteral("scA"));
        QCOMPARE(scenes.sceneAt(1).id, QStringLiteral("scB"));

        // Empty IDs also fall back to reset cleanly.
        nt::storyboard::StoryboardProjection emptyIdProj;
        nt::storyboard::ShotView sEmpty; sEmpty.id = QString();
        nt::storyboard::SceneView scEmpty; scEmpty.id = QString();
        emptyIdProj.shots = {sEmpty, sB};
        emptyIdProj.scenes = {scEmpty, scB};
        shots.sync(docId, emptyIdProj);
        scenes.sync(docId, emptyIdProj);
        QCOMPARE(shotResetSpy.count(), 2);
        QCOMPARE(sceneResetSpy.count(), 2);
        QCOMPARE(shots.count(), 2);
        QCOMPARE(scenes.count(), 2);
    }

    void uriOnlyMediaDoesNotAdvertisePlayableClipOrKeyframe() {
        const QJsonObject doc{
            {QStringLiteral("shots"), QJsonArray{
                QJsonObject{
                    {QStringLiteral("id"), QStringLiteral("s-uri-only")},
                    {QStringLiteral("scene_id"), QStringLiteral("sc1")},
                    {QStringLiteral("action"), QStringLiteral("Remote URI only")},
                    {QStringLiteral("clip"), QJsonObject{{QStringLiteral("uri"), QStringLiteral("https://example.com/clip.mp4")}}},
                    {QStringLiteral("keyframe"), QJsonObject{{QStringLiteral("uri"), QStringLiteral("https://example.com/still.png")}}},
                },
                QJsonObject{
                    {QStringLiteral("id"), QStringLiteral("s-asset-clip")},
                    {QStringLiteral("scene_id"), QStringLiteral("sc1")},
                    {QStringLiteral("action"), QStringLiteral("Playable asset clip")},
                    {QStringLiteral("clip"), QJsonObject{{QStringLiteral("uri"), QStringLiteral("asset://vid-123")}}},
                },
                QJsonObject{
                    {QStringLiteral("id"), QStringLiteral("s-asset-still")},
                    {QStringLiteral("scene_id"), QStringLiteral("sc1")},
                    {QStringLiteral("action"), QStringLiteral("Playable asset still")},
                    {QStringLiteral("keyframe"), QJsonObject{
                        {QStringLiteral("asset_id"), QStringLiteral("img-456")},
                        {QStringLiteral("uri"), QStringLiteral("https://cdn.example.com/img.png")},
                    }},
                },
            }},
        };

        const auto proj = nt::storyboard::projectStoryboardDocument(doc);
        QCOMPARE(proj.shots.size(), 3);

        // URI-only clip/keyframe exposes clipUri/keyframeUri but does NOT set hasClip/hasKeyframe.
        const auto& s0 = proj.shots.at(0);
        QCOMPARE(s0.clipAssetId, QString());
        QCOMPARE(s0.clipUri, QStringLiteral("https://example.com/clip.mp4"));
        QVERIFY(!s0.hasClip);
        QCOMPARE(s0.keyframeAssetId, QString());
        QCOMPARE(s0.keyframeUri, QStringLiteral("https://example.com/still.png"));
        QVERIFY(!s0.hasKeyframe);
        QCOMPARE(s0.mediaStatus, QStringLiteral("Planned"));

        const auto& s1 = proj.shots.at(1);
        QCOMPARE(s1.clipAssetId, QStringLiteral("vid-123"));
        QVERIFY(s1.hasClip);
        QCOMPARE(s1.mediaStatus, QStringLiteral("Clip"));

        const auto& s2 = proj.shots.at(2);
        QCOMPARE(s2.keyframeAssetId, QStringLiteral("img-456"));
        QVERIFY(s2.hasKeyframe);
        QCOMPARE(s2.mediaStatus, QStringLiteral("Still"));

        QCOMPARE(proj.clipCount, 1);
        QCOMPARE(proj.stillCount, 1);
        QCOMPARE(proj.unrenderedCount, 1);
    }

    void projectsRenderAndViewerMetadataAndNotifiesViewRoleOnModelOnlyChange() {
        QJsonObject doc{
            {QStringLiteral("shots"), QJsonArray{
                QJsonObject{
                    {QStringLiteral("id"), QStringLiteral("s-meta")},
                    {QStringLiteral("scene_id"), QStringLiteral("sc1")},
                    {QStringLiteral("action"), QStringLiteral("Hero shot")},
                    {QStringLiteral("duration_seconds"), 5.0},
                    {QStringLiteral("still_model"), QJsonObject{{QStringLiteral("id"), QStringLiteral("flux-pro")}, {QStringLiteral("provider"), QStringLiteral("fal")}}},
                    {QStringLiteral("clip_model"), QJsonObject{{QStringLiteral("id"), QStringLiteral("veo-3")}, {QStringLiteral("provider"), QStringLiteral("google")}}},
                    {QStringLiteral("cost_estimate"), 0.42},
                    {QStringLiteral("script_text_snapshot"), QStringLiteral("HERO walks through fog.")},
                    {QStringLiteral("keyframe"), QJsonObject{{QStringLiteral("asset_id"), QStringLiteral("img-2")}, {QStringLiteral("uri"), QStringLiteral("asset://img-2")}}},
                    {QStringLiteral("keyframe_versions"), QJsonArray{
                        QJsonObject{{QStringLiteral("asset_id"), QStringLiteral("img-1")}, {QStringLiteral("uri"), QStringLiteral("asset://img-1")}},
                        QJsonObject{{QStringLiteral("uri"), QStringLiteral("asset://img-2")}},
                    }},
                    {QStringLiteral("clip"), QJsonObject{{QStringLiteral("asset_id"), QStringLiteral("vid-1")}, {QStringLiteral("uri"), QStringLiteral("asset://vid-1")}, {QStringLiteral("duration"), 4.5}}},
                    {QStringLiteral("clip_versions"), QJsonArray{
                        QJsonObject{{QStringLiteral("asset_id"), QStringLiteral("vid-1")}, {QStringLiteral("uri"), QStringLiteral("asset://vid-1")}, {QStringLiteral("duration_ms"), 4500.0}},
                    }},
                },
            }},
        };

        const auto proj1 = nt::storyboard::projectStoryboardDocument(doc);
        QCOMPARE(proj1.shots.size(), 1);
        const auto& v1 = proj1.shots.at(0);
        QCOMPARE(v1.stillModelId, QStringLiteral("flux-pro"));
        QCOMPARE(v1.stillModelProvider, QStringLiteral("fal"));
        QCOMPARE(v1.clipModelId, QStringLiteral("veo-3"));
        QCOMPARE(v1.clipModelProvider, QStringLiteral("google"));
        QCOMPARE(v1.costEstimate, 0.42);
        QCOMPARE(v1.scriptTextSnapshot, QStringLiteral("HERO walks through fog."));
        QCOMPARE(v1.keyframeVersionAssetIds.size(), 2);
        QCOMPARE(v1.keyframeVersionAssetIds.at(0), QStringLiteral("img-1"));
        QCOMPARE(v1.keyframeVersionAssetIds.at(1), QStringLiteral("img-2"));
        QCOMPARE(v1.keyframeVersionUris.at(1), QStringLiteral("asset://img-2"));
        QCOMPARE(v1.clipVersionAssetIds.size(), 1);
        QCOMPARE(v1.clipVersionAssetIds.at(0), QStringLiteral("vid-1"));
        QCOMPARE(v1.clipVersionDurations.at(0), 4.5);

        // Updating only still_model must update ShotView in StoryboardShotModel and emit dataChanged(ViewRole).
        StoryboardShotModel model;
        QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);
        model.sync(QStringLiteral("doc-meta"), proj1);

        QSignalSpy dataSpy(&model, &QAbstractItemModel::dataChanged);
        QJsonArray updatedShots = doc.value(u"shots").toArray();
        QJsonObject s0 = updatedShots.at(0).toObject();
        s0.insert(QStringLiteral("still_model"), QJsonObject{{QStringLiteral("id"), QStringLiteral("gpt-image-1")}, {QStringLiteral("provider"), QStringLiteral("openai")}});
        updatedShots[0] = s0;
        doc.insert(QStringLiteral("shots"), updatedShots);

        model.sync(QStringLiteral("doc-meta"), nt::storyboard::projectStoryboardDocument(doc));
        QCOMPARE(dataSpy.count(), 1);
        QCOMPARE(model.shotAt(0).stillModelId, QStringLiteral("gpt-image-1"));
        QCOMPARE(model.shotAt(0).stillModelProvider, QStringLiteral("openai"));
    }
};

QTEST_GUILESS_MAIN(TestStoryboardModels)
#include "tst_storyboardmodels.moc"
