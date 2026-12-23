#include "StoryWorkspace.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QProcess>
#include <QTemporaryDir>
#include <QtTest>

namespace {
class FakeController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result CONSTANT)
    Q_PROPERTY(QVariantMap documentServiceEndpoint MEMBER endpoint)
public:
    QVariantMap endpoint;
    explicit FakeController(QJsonObject board) : m_board(std::move(board)) {}
    QVariantMap result() const { return m_board.toVariantMap(); }
    Q_INVOKABLE QString draftScope() const { return QStringLiteral("test"); }
    Q_INVOKABLE QVariantList linkedResources() const { return {}; }
    Q_INVOKABLE bool saveStoryboard(const QJsonObject&) { ++writes; return true; }
    Q_INVOKABLE bool saveScript(const QJsonObject& edited) {
        ++writes;
        if (edited.value(u"updatedAt") != m_board.value(u"updatedAt")) { return false; }
        m_board = edited;
        m_board.insert("updatedAt", "rev2");
        emit changed();
        return true;
    }
    int writes = 0;
signals:
    void changed();
private:
    QJsonObject m_board;
};

// UI thread only. Simulates the controller's asynchronous daemon lease contract.
class DraftAssetController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result CONSTANT)
public:
    QVariantMap result() const {
        return QJsonObject{{"id", "board"}, {"updatedAt", "rev1"},
            {"document", QJsonObject{{"shots", QJsonArray{QJsonObject{{"id", "shot"}}}}}}}.toVariantMap();
    }

    Q_INVOKABLE QString draftScope() const { return QStringLiteral("test"); }
    Q_INVOKABLE QVariantList linkedResources() const { return {}; }
    Q_INVOKABLE bool protectsDraftAssets() const { return true; }
    Q_INVOKABLE bool draftAssetsReady(const QString& id, const QByteArray& payload) const {
        return id == lease && confirmed == payload;
    }
    Q_INVOKABLE bool registerDraftAssets(const QString& id, const QString& kind, const QByteArray& payload) {
        if (kind != u"storyboard") { return false; }
        lease = id;
        pending = payload;
        return true;
    }
    Q_INVOKABLE bool releaseDraftAssets(const QString& id) {
        if (lease != id) { return false; }
        lease.clear();
        confirmed.clear();
        ++released;
        return true;
    }
    Q_INVOKABLE bool saveRegisteredDraft(const QJsonObject&, const QString& id) {
        if (lease != id || confirmed.isEmpty()) { return false; }
        ++saved;
        return true;
    }
    void settle(const QString& error = {}) {
        if (error.isEmpty()) { confirmed = pending; }
        emit draftAssetsSettled(lease, error);
    }

    QString lease;
    QByteArray pending;
    QByteArray confirmed;
    int released = 0;
    int saved = 0;

signals:
    void changed();
    void draftAssetsSettled(const QString& id, const QString& error);
};

class StoryboardServiceTest : public QObject {
    Q_OBJECT
private slots:
    void draftAssetLifecycle() {
        DraftAssetController controller;
        {
            StoryWorkspace workspace;
            workspace.setController(&controller);
            QVERIFY(!controller.lease.isEmpty());
            controller.settle();

            const auto draft = workspace.resource();
            QVERIFY(workspace.assignShotMedia("shot", "image", "missing"));
            QCOMPARE(workspace.resource(), draft);
            QVERIFY(workspace.save());
            QCOMPARE(controller.saved, 0);
            controller.settle("Asset file is missing");
            QCOMPARE(workspace.resource(), draft);
            QCOMPARE(workspace.error(), QString("Asset file is missing"));
            QCOMPARE(controller.saved, 0);

            QVERIFY(workspace.assignShotMedia("shot", "image", "present"));
            controller.settle();
            QVERIFY(workspace.dirty());
            QVERIFY(workspace.resource() != draft);
            const auto protectedDraft = controller.confirmed;
            controller.confirmed.clear(); // Transport dropped the daemon-side lease.
            emit controller.changed();
            QCOMPARE(controller.pending, protectedDraft);
            QVERIFY(workspace.save());
            QCOMPARE(controller.saved, 0);
            controller.settle();
            QCOMPARE(controller.saved, 1);
        }
        QCOMPARE(controller.released, 1);
    }

    void configuredScriptHistory() {
        const auto binary = qEnvironmentVariable("NODETOOL_STORYBOARD_TEST_SERVICE");
        if (binary.isEmpty()) { QSKIP("Set NODETOOL_STORYBOARD_TEST_SERVICE to timeline-document-service."); }
        const QJsonObject line{{"id", "line"}, {"text", "Original"}};
        const QJsonObject section{{"id", "section"}, {"title", "Opening"}, {"lines", QJsonArray{line}}};
        const QJsonObject script{{"id", "script"}, {"updatedAt", "rev1"}, {"document", QJsonObject{{"sections", QJsonArray{section}}}}};
        QTemporaryDir directory;
        QFile fixture(directory.filePath("script.json"));
        QVERIFY(fixture.open(QIODevice::WriteOnly));
        QVERIFY(fixture.write(QJsonDocument(script).toJson()) > 0);
        fixture.close();

        QProcess service;
        service.start(binary, {"--script", "--state", directory.filePath("session.json"), fixture.fileName()});
        QVERIFY2(service.waitForStarted(), qPrintable(service.errorString()));
        QTRY_VERIFY_WITH_TIMEOUT(service.canReadLine(), 5000);
        const auto endpoint = QJsonDocument::fromJson(service.readLine()).object();
        FakeController controller(script);
        controller.endpoint = endpoint.toVariantMap();
        controller.endpoint.insert("projectSave", true);
        StoryWorkspace left, right;
        left.setController(&controller);
        right.setController(&controller);
        QTRY_VERIFY(left.serviceCanEdit() && right.serviceCanEdit());

        const auto changed = [&] {
            return QJsonObject::fromVariantMap(right.resource()).value(u"document").toObject()
                .value(u"sections").toArray().first().toObject().value(u"lines").toArray().first().toObject()
                .value(u"text").toString();
        };
        left.stageScriptText("line", "Edited");
        QCOMPARE(left.scriptTextDrafts().value("line").toString(), QString("Edited"));
        QCOMPARE(changed(), QString("Original"));
        QVERIFY(!left.save());
        QVERIFY(left.submitScriptText("line"));
        QTRY_COMPARE(changed(), QString("Edited"));
        QTRY_VERIFY(left.scriptTextDrafts().isEmpty());
        QVERIFY(right.undo());
        QTRY_COMPARE(changed(), QString("Original"));
        StoryWorkspace reopened;
        reopened.setController(&controller);
        QTRY_VERIFY(reopened.canRedo());
        QVERIFY(reopened.redo());
        QTRY_COMPARE(changed(), QString("Edited"));
        QVERIFY(left.dirty());
        QVERIFY(left.projectSaveEnabled());
        QVERIFY(left.save());
        QCOMPARE(controller.writes, 1);
        QTRY_VERIFY(!left.dirty());
        QCOMPARE(controller.result().value("document").toMap(), right.resource().value("document").toMap());
        QVERIFY(right.canUndo());
        QVERIFY(right.undo());
        QTRY_COMPARE(changed(), QString("Original"));
        QVERIFY(!right.save()); // Controller changed since this workspace attached.
        QCOMPARE(controller.writes, 1);
        left.stageScriptText("line", "Retained offline");
        service.terminate();
        QVERIFY(service.waitForFinished());
        QTRY_VERIFY(!left.serviceAvailable());
        QVERIFY(!left.submitScriptText("line"));
        QCOMPARE(left.scriptTextDrafts().value("line").toString(), QString("Retained offline"));
    }

    void sharedHistory_data() {
        QTest::addColumn<bool>("bare");
        QTest::newRow("resource envelope") << false;
        QTest::newRow("bare document") << true;
    }

    void sharedHistory() {
        QFETCH(bool, bare);
        const auto binary = qEnvironmentVariable("NODETOOL_STORYBOARD_TEST_SERVICE");
        if (binary.isEmpty()) { QSKIP("Set NODETOOL_STORYBOARD_TEST_SERVICE to timeline-document-service."); }

        const QJsonObject first{{"id", "a"}, {"action", "Cut away"}, {"scene_id", "one"},
                                {"extension", QJsonArray{"keep", 4}}};
        const QJsonObject second{{"id", "b"}, {"scene_id", "two"}};
        const QJsonObject third{{"id", "c"}, {"scene_id", "two"}};
        const QJsonObject document{{"shots", QJsonArray{first, second, third}}, {"aspectRatio", "16:9"}};
        const QJsonObject board{{"id", "board"}, {"name", "Film"}, {"document", document}};
        const auto original = QJsonDocument(bare ? document : board).toJson();
        QTemporaryDir directory;
        QVERIFY(directory.isValid());
        QFile fixture(directory.filePath("board.json"));
        QVERIFY(fixture.open(QIODevice::WriteOnly));
        QCOMPARE(fixture.write(original), original.size());
        fixture.close();

        QProcess service;
        service.start(binary, {"--storyboard", fixture.fileName()});
        QVERIFY2(service.waitForStarted(), qPrintable(service.errorString()));
        QTRY_VERIFY_WITH_TIMEOUT(service.canReadLine(), 5000);
        const auto endpoint = QJsonDocument::fromJson(service.readLine()).object();
        const auto port = endpoint.value("port").toInt();
        const auto token = endpoint.value("token").toString();
        QVERIFY(port > 0);
        QVERIFY(!token.isEmpty());

        FakeController controller(board);
        StoryWorkspace left, right;
        left.setController(&controller);
        right.setController(&controller);
        QVERIFY(left.patchShot("a", "action", "Unsaved note"));
        const auto draft = left.resource();
        QVERIFY(!left.openDocumentService(port, token));
        QCOMPARE(left.resource(), draft);
        QVERIFY(left.dirty());
        left.discard();

        QVERIFY(left.openDocumentService(port, token));
        QVERIFY(right.openDocumentService(port, token));
        QVERIFY(left.serviceMode());
        QTRY_VERIFY(left.serviceCanEdit());
        QTRY_VERIFY(right.serviceCanEdit());
        QCOMPARE(QJsonObject::fromVariantMap(left.resource()), board);

        auto shots = [](const StoryWorkspace& workspace) {
            return QJsonObject::fromVariantMap(workspace.resource()).value("document").toObject()
                .value("shots").toArray();
        };
        QVERIFY(left.moveShot("a", "two", 1));
        QVERIFY(!left.serviceCanEdit());
        QCOMPARE(shots(left).first().toObject(), first);
        QTRY_VERIFY(left.canUndo() && right.canUndo());
        auto moved = first;
        moved.insert("scene_id", "two");
        moved.insert("index", 1);
        QCOMPARE(shots(right).at(1).toObject(), moved);
        QCOMPARE(shots(left), shots(right));
        QVERIFY(!left.dirty());
        QVERIFY(!left.patchShot("a", "action", "Blocked"));
        left.setJsonDraft("a", "camera", "{}");
        QVERIFY(!left.dirty());
        QVERIFY(!left.save());
        QCOMPARE(controller.writes, 0);

        QVERIFY(right.undo());
        QTRY_VERIFY(left.canRedo() && right.canRedo());
        QCOMPARE(shots(left), QJsonArray({first, second, third}));
        QCOMPARE(shots(left), shots(right));
        QVERIFY(left.redo());
        QTRY_VERIFY(right.canUndo());
        QCOMPARE(shots(right).at(1).toObject(), moved);
        QVERIFY(right.nudgeShot("a", 1));
        QTRY_COMPARE(shots(left).last().toObject().value("id").toString(), QStringLiteral("a"));

        service.terminate();
        QVERIFY(service.waitForFinished());
        QTRY_VERIFY(!left.serviceAvailable() && !right.serviceAvailable());
        QVERIFY(!left.moveShot("a", "one", 0));
        QVERIFY(!left.removeShot("a"));
        QCOMPARE(controller.writes, 0);
        QVERIFY(fixture.open(QIODevice::ReadOnly));
        QCOMPARE(fixture.readAll(), original);
    }
};
}

QTEST_GUILESS_MAIN(StoryboardServiceTest)
#include "tst_storyboard_service.moc"
