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
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited) {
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
};

QTEST_GUILESS_MAIN(TestStoryboardModels)
#include "tst_storyboardmodels.moc"
