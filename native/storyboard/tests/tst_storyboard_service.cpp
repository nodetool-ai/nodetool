#include "StoryWorkspace.h"
#include "StoryboardTextDraft.h"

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
    Q_INVOKABLE QByteArray documentBytes() const { return document; }
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited, const QByteArray& payload) {
        document = payload;
        ++writes;
        if (m_updateOnSave) {
            if (edited.value(u"updatedAt") != m_board.value(u"updatedAt")) { return false; }
            m_board = edited;
            m_board.insert("updatedAt", QStringLiteral("rev%1").arg(++m_rev));
            emit changed();
        }
        return true;
    }
    Q_INVOKABLE bool saveScript(const QJsonObject& edited, const QByteArray& payload) {
        document = payload;
        ++writes;
        if (edited.value(u"updatedAt") != m_board.value(u"updatedAt")) { return false; }
        m_board = edited;
        m_board.insert("updatedAt", "rev2");
        emit changed();
        return true;
    }
    void setBoard(QJsonObject board) {
        m_board = std::move(board);
        emit changed();
    }
    void setUpdateOnSave(bool enabled) { m_updateOnSave = enabled; }
    QByteArray document;
    int writes = 0;
signals:
    void changed();
private:
    QJsonObject m_board;
    bool m_updateOnSave = false;
    int m_rev = 1;
};

// UI thread only. Simulates the controller's asynchronous daemon lease contract.
class DraftAssetController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result NOTIFY changed)
public:
    DraftAssetController()
        : m_board(QJsonObject{{"id", "board"}, {"updatedAt", "rev1"},
            {"document", QJsonObject{{"shots", QJsonArray{QJsonObject{{"id", "shot"}, {"action", "Opening"}}}}}}}) {}
    QVariantMap result() const { return m_board.toVariantMap(); }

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
    Q_INVOKABLE bool saveRegisteredDraft(const QJsonObject& edited, const QString& id) {
        if (failSaveSilently) { return false; }
        if (lease != id || confirmed.isEmpty()) { return false; }
        ++saved;
        if (commitOnSave) {
            m_board = edited;
            emit changed();
        }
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
    bool failSaveSilently = false;
    bool commitOnSave = false;

signals:
    void changed();
    void draftAssetsSettled(const QString& id, const QString& error);

private:
    QJsonObject m_board;
};

class StoryboardServiceTest : public QObject {
    Q_OBJECT
private slots:
    void saveRetainsDocumentOrderAndExactNumbers() {
        const QByteArray original = R"({"shots":[{"id":"s","action":"Open"}],"style":"Old","extension":{"z":9007199254740993,"a":1e-7}})";
        FakeController controller({{"id", "board"}, {"updatedAt", "rev1"},
                                   {"document", QJsonDocument::fromJson(original).object()}});
        controller.document = original;
        controller.setUpdateOnSave(true);
        StoryWorkspace workspace;
        workspace.setController(&controller);
        QVERIFY(workspace.patchBoard("style", "New"));
        QVERIFY(workspace.undo());
        QVERIFY(workspace.redo());
        QVERIFY(workspace.save());
        QCOMPARE(controller.document, QByteArray(original).replace("Old", "New"));
    }

    void draftAssetLifecycle() {
        DraftAssetController controller;
        {
            StoryWorkspace workspace;
            workspace.setController(&controller);
            QVERIFY(!controller.lease.isEmpty());
            controller.settle();

            const auto draft = workspace.activeResourceJson();
            QVERIFY(workspace.assignShotMedia("shot", "image", "missing"));
            QCOMPARE(workspace.activeResourceJson(), draft);
            QVERIFY(workspace.save());
            QCOMPARE(controller.saved, 0);
            controller.settle("Asset file is missing");
            QCOMPARE(workspace.activeResourceJson(), draft);
            QCOMPARE(workspace.error(), QString("Asset file is missing"));
            QCOMPARE(controller.saved, 0);

            QVERIFY(workspace.assignShotMedia("shot", "image", "present"));
            controller.settle();
            QVERIFY(workspace.dirty());
            QVERIFY(workspace.activeResourceJson() != draft);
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

    void deferredAssetRegistrationRejectionTransitionsTextDraftToSaveFailed() {
        DraftAssetController controller;
        controller.commitOnSave = true;
        StoryWorkspace workspace;
        workspace.setController(&controller);
        controller.settle();

        auto* draft = workspace.textDraft();
        QVERIFY(draft != nullptr);
        const QString nextMd = draft->markdown() + QStringLiteral("\n### Second shot {#shot2}\nStorm arrives.\n");
        draft->setMarkdown(nextMd);
        QVERIFY(draft->parseNow());

        // Apply enters Saving while waiting for draft asset registration to settle.
        QVERIFY(draft->apply());
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        // Synchronous save rejection after assets settle must emit saveFinished(false, ...)
        // once and move the text draft out of Saving into SaveFailed.
        controller.failSaveSilently = true;
        QSignalSpy saveSpy(&workspace, &StoryWorkspace::saveFinished);
        controller.settle();
        QCOMPARE(saveSpy.count(), 1);
        QCOMPARE(saveSpy.first().at(0).toBool(), false);
        QCOMPARE(draft->stateName(), QStringLiteral("saveFailed"));
        QVERIFY(draft->canRetrySave());

        // Once the controller accepts saves again, retrySave completes cleanly.
        controller.failSaveSilently = false;
        QVERIFY(draft->retrySave());
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QCOMPARE(controller.saved, 1);
        QCOMPARE(QJsonObject::fromVariantMap(controller.result())
                     .value(u"document").toObject().value(u"shots").toArray().size(), 2);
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
            return right.activeResourceJson().value(u"document").toObject()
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
        QCOMPARE(controller.result().value("document").toMap(), right.activeResourceJson().value("document").toObject().toVariantMap());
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
        const auto draft = left.activeResourceJson();
        QVERIFY(!left.openDocumentService(port, token));
        QCOMPARE(left.activeResourceJson(), draft);
        QVERIFY(left.dirty());
        left.discard();

        QVERIFY(left.openDocumentService(port, token));
        QVERIFY(right.openDocumentService(port, token));
        QVERIFY(left.serviceMode());
        QTRY_VERIFY(left.serviceCanEdit());
        QTRY_VERIFY(right.serviceCanEdit());
        QCOMPARE(left.activeResourceJson(), board);

        auto shots = [](const StoryWorkspace& workspace) {
            return workspace.activeResourceJson().value("document").toObject()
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

    void localUndoRedoStack() {
        const QString entityA = QStringLiteral("abcdef123456abcdef123456abcdef12");
        const QString entityB = QStringLiteral("11111111111111111111111111111111");
        const QJsonObject initialBoard{
            {"id", "board-local"},
            {"name", "Original Film"},
            {"updatedAt", "rev1"},
            {"document", QJsonObject{
                {"brief", "Opening brief"},
                {"style", "noir"},
                {"aspectRatio", "16:9"},
                {"entityIds", QJsonArray{entityA}},
                {"shots", QJsonArray{
                    QJsonObject{{"id", "s1"}, {"type", "shot"}, {"index", 0}, {"scene_id", "sc1"},
                                {"action", "First action"}, {"status", "planned"}},
                    QJsonObject{{"id", "s2"}, {"type", "shot"}, {"index", 1}, {"scene_id", "sc1"},
                                {"action", "Second action"}, {"status", "planned"}}
                }}
            }}
        };
        FakeController controller(initialBoard);
        controller.setUpdateOnSave(true);
        StoryWorkspace workspace;
        workspace.setController(&controller);

        auto shotsOf = [&] {
            return workspace.activeResourceJson()
                .value(u"document").toObject().value(u"shots").toArray();
        };
        auto docOf = [&] {
            return workspace.activeResourceJson().value(u"document").toObject();
        };

        QVERIFY(!workspace.canUndo());
        QVERIFY(!workspace.canRedo());

        // 1. Structural & field mutations push local undo snapshots and survive auto-save with CAS revisions.
        const QString addedId = workspace.insertShot(QStringLiteral("s1"));
        QVERIFY(!addedId.isEmpty());
        QVERIFY(workspace.canUndo());
        QVERIFY(!workspace.canRedo());
        QCOMPARE(shotsOf().size(), 3);
        QVERIFY(workspace.save());
        QVERIFY(!workspace.dirty());
        QVERIFY(workspace.canUndo());
        QCOMPARE(controller.writes, 1);

        QVERIFY(workspace.patchShot(addedId, QStringLiteral("action"), QStringLiteral("Inserted action")));
        QVERIFY(workspace.save());
        QVERIFY(workspace.patchBoard(QStringLiteral("name"), QStringLiteral("Renamed Film")));
        QVERIFY(workspace.save());
        QVERIFY(workspace.patchDocument(QStringLiteral("entityIds"), QJsonArray{entityA, entityB}));
        QVERIFY(workspace.save());
        QVERIFY(workspace.toggleShotEntity(addedId, entityB));
        QVERIFY(workspace.save());
        QVERIFY(workspace.nudgeShot(addedId, 1));
        QVERIFY(workspace.save());
        QCOMPARE(shotsOf().last().toObject().value(u"id").toString(), addedId);

        // Undo step-by-step across saved revisions (must adopt current updatedAt so CAS save succeeds).
        QVERIFY(workspace.undo());
        QVERIFY(workspace.save());
        QCOMPARE(shotsOf().at(1).toObject().value(u"id").toString(), addedId);
        QVERIFY(workspace.canRedo());

        QVERIFY(workspace.undo()); // undo toggleShotEntity
        QVERIFY(workspace.save());
        QVERIFY(workspace.undo()); // undo entityIds
        QVERIFY(workspace.save());
        QCOMPARE(docOf().value(u"entityIds").toArray(), QJsonArray{entityA});

        QVERIFY(workspace.undo()); // undo board name
        QVERIFY(workspace.save());
        QCOMPARE(workspace.activeResourceJson().value(u"name").toString(), QStringLiteral("Original Film"));

        // Redo restores board name and saves cleanly.
        QVERIFY(workspace.redo());
        QVERIFY(workspace.save());
        QCOMPARE(workspace.activeResourceJson().value(u"name").toString(), QStringLiteral("Renamed Film"));

        // A new edit after undo clears the redo stack.
        QVERIFY(workspace.canRedo());
        QVERIFY(workspace.patchBoard(QStringLiteral("brief"), QStringLiteral("Branched brief")));
        QVERIFY(!workspace.canRedo());
        QVERIFY(workspace.canUndo());

        // No-op edit does not push duplicate history or drop redo after an undo.
        QVERIFY(workspace.undo());
        QVERIFY(workspace.canRedo());
        QVERIFY(workspace.patchBoard(QStringLiteral("brief"), QStringLiteral("Opening brief")));
        QVERIFY(workspace.canRedo());

        // Scene & beat ops through editStoryboard participate in local undo/redo.
        const QString scene2 = workspace.createScene(QStringLiteral("INT. STUDIO - DAY"), QStringLiteral("sc1"));
        QVERIFY(!scene2.isEmpty());
        QVERIFY(workspace.updateScene(scene2, QJsonObject{{"slugline", "EXT. ROOF - NIGHT"}}));
        QVERIFY(workspace.editStoryboard(QStringLiteral("addBeat"),
            QJsonObject{{"beat", QJsonObject{{"id", "b1"}, {"label", "Hook"}, {"line", "Opening beat"}}}}));
        QCOMPARE(docOf().value(u"beats").toArray().size(), 1);
        QVERIFY(workspace.undo());
        QCOMPARE(docOf().value(u"beats").toArray().size(), 0);
        QVERIFY(workspace.mergeSceneIntoPrevious(scene2));
        QVERIFY(workspace.undo());

        // Bounded stack: > 64 mutations caps cleanly at 64 entries.
        workspace.discard();
        QVERIFY(!workspace.canUndo());
        QVERIFY(!workspace.canRedo());
        for (int i = 0; i < 72; ++i) {
            QVERIFY(workspace.patchShot(QStringLiteral("s1"), QStringLiteral("action"), QStringLiteral("Step %1").arg(i)));
        }
        int undoSteps = 0;
        while (workspace.canUndo()) {
            QVERIFY(workspace.undo());
            ++undoSteps;
        }
        QCOMPARE(undoSteps, 64);

        // External reload clears local undo/redo history.
        QVERIFY(workspace.redo());
        QVERIFY(workspace.canUndo());
        QJsonObject externalBoard = QJsonObject::fromVariantMap(controller.result());
        externalBoard.insert("updatedAt", "external-rev");
        controller.setBoard(externalBoard);
        QVERIFY(!workspace.canUndo());
        QVERIFY(!workspace.canRedo());
    }

    void collaborativeServiceFullOpsAndDeltas() {
        // Cross-platform loopback mock document service using Node's built-in net module
        // speaking the exact DocumentServiceClient protocol with full storyboard ops & deltas.
        const QString mockServerJs = QStringLiteral(R"JS(
const net = require('net');
const token = 'mock-storyboard-token';
const commands = [
  'insertShot', 'duplicateShot', 'removeShot', 'moveShot', 'nudgeShot',
  'patchShotField', 'applyShotDraft', 'assignShotMedia', 'removeShotVersion',
  'setBoardMeta', 'setEntityIds', 'toggleShotEntity',
  'createScene', 'updateScene', 'mergeSceneIntoPrevious',
  'addBeat', 'replaceStoryboard'
];
let state = {
  id: 'board',
  name: 'Film',
  updatedAt: 'rev1',
  document: {
    brief: 'Init',
    style: 'noir',
    aspectRatio: '16:9',
    entityIds: ['abcdef123456abcdef123456abcdef12'],
    screenplay: { id: 'sp1', type: 'screenplay', title: 'Film', scenes: [{ id: 'one', type: 'scene', slugline: 'INT. ROOM' }], shots: [] },
    shots: [
      { id: 'a', type: 'shot', index: 0, scene_id: 'one', action: 'Shot A', status: 'planned' },
      { id: 'b', type: 'shot', index: 1, scene_id: 'one', action: 'Shot B', status: 'planned' }
    ]
  }
};
let rev = 0;
const undoStack = [];
const redoStack = [];
const clients = new Set();

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function historyObj() {
  return { canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, undoText: '', redoText: '' };
}
function send(sock, obj) { sock.write(JSON.stringify(obj) + '\n'); }
function broadcast(obj) { for (const c of clients) send(c, obj); }
function diffRows(before, after) {
  const bMap = new Map(before.map(r => [r.id, r]));
  const aMap = new Map(after.map(r => [r.id, r]));
  const removed = before.filter(r => !aMap.has(r.id)).map(r => r.id);
  const fields = [];
  for (const row of after) {
    const prev = bMap.get(row.id);
    const set = {}, unset = [];
    if (!prev) {
      for (const [k, v] of Object.entries(row)) if (k !== 'id') set[k] = v;
      fields.push({ id: row.id, set, unset });
    } else if (JSON.stringify(prev) !== JSON.stringify(row)) {
      for (const [k, v] of Object.entries(row)) if (k !== 'id' && JSON.stringify(prev[k]) !== JSON.stringify(v)) set[k] = v;
      for (const k of Object.keys(prev)) if (k !== 'id' && !(k in row)) unset.push(k);
      fields.push({ id: row.id, set, unset });
    }
  }
  const bIds = before.map(r => r.id);
  const aIds = after.map(r => r.id);
  const delta = {};
  if (removed.length) delta.removed = removed;
  if (fields.length) delta.fields = fields;
  if (JSON.stringify(bIds) !== JSON.stringify(aIds)) delta.orderIds = aIds;
  return delta;
}
function computeDelta(before, after) {
  const delta = { kind: 'storyboard' };
  const shotsDelta = diffRows(before.document.shots, after.document.shots);
  if (Object.keys(shotsDelta).length) delta.shots = shotsDelta;
  const bScenes = (before.document.screenplay && before.document.screenplay.scenes) || [];
  const aScenes = (after.document.screenplay && after.document.screenplay.scenes) || [];
  const scDelta = diffRows(bScenes, aScenes);
  if (Object.keys(scDelta).length) {
    if (scDelta.orderIds) { scDelta.order = scDelta.orderIds; delete scDelta.orderIds; }
    delta.scenes = scDelta;
  }
  const bBeats = before.document.beats || [];
  const aBeats = after.document.beats || [];
  if (before.document.beats || after.document.beats) {
    const btDelta = diffRows(bBeats, aBeats);
    if (Boolean(before.document.beats) !== Boolean(after.document.beats)) btDelta.present = Boolean(after.document.beats);
    if (btDelta.orderIds) { btDelta.order = btDelta.orderIds; delete btDelta.orderIds; }
    if (Object.keys(btDelta).length) delta.beats = btDelta;
  }
  const metaSet = {}, metaUnset = [];
  if (before.name !== after.name) metaSet.name = after.name;
  for (const k of ['brief', 'style', 'aspectRatio', 'entityIds']) {
    if (JSON.stringify(before.document[k]) !== JSON.stringify(after.document[k])) metaSet[k] = after.document[k];
  }
  if (Object.keys(metaSet).length || metaUnset.length) delta.meta = { set: metaSet, unset: metaUnset };
  return delta;
}
function restamp(shots) { return shots.map((s, i) => ({ ...s, index: i })); }
function applyEdit(doc, name, p) {
  const next = clone(doc);
  const shots = next.document.shots;
  if (name === 'insertShot') {
    const idx = p.afterShotId ? shots.findIndex(s => s.id === p.afterShotId) : shots.length - 1;
    const sceneId = idx >= 0 ? (shots[idx].scene_id || '') : '';
    const shot = { id: p.newShotId, type: 'shot', index: 0, action: '', status: 'planned' };
    if (sceneId) shot.scene_id = sceneId;
    shots.splice(idx + 1, 0, shot);
    next.document.shots = restamp(shots);
  } else if (name === 'duplicateShot') {
    const idx = shots.findIndex(s => s.id === p.shotId);
    const copy = { ...clone(shots[idx]), id: p.newShotId, duration_source: 'manual' };
    shots.splice(idx + 1, 0, copy);
    next.document.shots = restamp(shots);
  } else if (name === 'removeShot') {
    next.document.shots = restamp(shots.filter(s => s.id !== p.shotId));
  } else if (name === 'patchShotField') {
    const s = shots.find(x => x.id === p.shotId);
    s[p.field] = p.value;
  } else if (name === 'applyShotDraft') {
    const s = shots.find(x => x.id === p.shotId);
    for (const [k, v] of Object.entries(p.patch)) {
      if (v === null) delete s[k]; else s[k] = v;
    }
  } else if (name === 'assignShotMedia') {
    const s = shots.find(x => x.id === p.shotId);
    const key = p.mediaKind === 'image' ? 'keyframe' : 'clip';
    const ref = { asset_id: p.assetId, uri: p.uri || ('asset://' + p.assetId) };
    s[key] = ref;
    s[key + '_versions'] = (s[key + '_versions'] || []).concat([ref]);
    s.status = p.mediaKind === 'video' ? 'rendered' : 'keyframe_ready';
  } else if (name === 'removeShotVersion') {
    const s = shots.find(x => x.id === p.shotId);
    const key = p.mediaKind === 'image' ? 'keyframe' : 'clip';
    const vers = s[key + '_versions'] || [];
    vers.splice(p.index, 1);
    s[key + '_versions'] = vers;
    s[key] = vers[0] || null;
    if (!vers.length) s.status = 'planned';
  } else if (name === 'setBoardMeta') {
    for (const [k, v] of Object.entries(p)) {
      if (k === 'name') next.name = v; else next.document[k] = v;
    }
  } else if (name === 'setEntityIds') {
    next.document.entityIds = p.entityIds;
  } else if (name === 'toggleShotEntity') {
    const s = shots.find(x => x.id === p.shotId);
    const cur = s.entity_ids || [];
    s.entity_ids = cur.includes(p.entityId) ? cur.filter(x => x !== p.entityId) : cur.concat([p.entityId]);
  } else if (name === 'nudgeShot') {
    const idx = shots.findIndex(x => x.id === p.shotId);
    const to = idx + p.direction;
    const [m] = shots.splice(idx, 1);
    shots.splice(to, 0, m);
    next.document.shots = restamp(shots);
  } else if (name === 'createScene') {
    next.document.screenplay.scenes.push({ id: p.sceneId, type: 'scene', slugline: p.slugline || '' });
    shots.push({ id: p.shotId, type: 'shot', index: shots.length, scene_id: p.sceneId, action: '', status: 'planned' });
    next.document.shots = restamp(shots);
  } else if (name === 'updateScene') {
    const sc = next.document.screenplay.scenes.find(x => x.id === p.sceneId);
    Object.assign(sc, p.patch);
  } else if (name === 'addBeat') {
    next.document.beats = (next.document.beats || []).concat([p.beat]);
  } else if (name === 'replaceStoryboard') {
    next.document = p.document;
    if (typeof p.name === 'string') next.name = p.name;
  }
  return next;
}

const server = net.createServer(sock => {
  let buf = '';
  sock.on('data', chunk => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      const req = JSON.parse(line);
      if (req.op === 'open' && req.token === token) {
        clients.add(sock);
        send(sock, { type: 'snapshot', kind: 'storyboard', revision: rev, history: historyObj(), document: state });
      } else if (req.op === 'commands') {
        send(sock, { type: 'commands', kind: 'storyboard', revision: rev, commands, canonicalCommands: commands, legacyCommands: commands });
      } else if (req.op === 'read') {
        send(sock, { type: 'snapshot', kind: 'storyboard', revision: rev, history: historyObj(), document: state });
      } else if (req.op === 'edit') {
        const before = state;
        const after = applyEdit(before, req.name, req.payload);
        undoStack.push(before);
        redoStack.length = 0;
        const delta = computeDelta(before, after);
        state = after;
        const baseRevision = rev;
        rev += 1;
        broadcast({ ...delta, type: 'changed', mutationId: req.mutationId, op: 'edit', baseRevision, revision: rev, history: historyObj() });
      } else if (req.op === 'undo' && undoStack.length) {
        const before = state;
        const after = undoStack.pop();
        redoStack.push(before);
        const delta = computeDelta(before, after);
        state = after;
        const baseRevision = rev;
        rev += 1;
        broadcast({ ...delta, type: 'changed', mutationId: req.mutationId, op: 'undo', baseRevision, revision: rev, history: historyObj() });
      } else if (req.op === 'redo' && redoStack.length) {
        const before = state;
        const after = redoStack.pop();
        undoStack.push(before);
        const delta = computeDelta(before, after);
        state = after;
        const baseRevision = rev;
        rev += 1;
        broadcast({ ...delta, type: 'changed', mutationId: req.mutationId, op: 'redo', baseRevision, revision: rev, history: historyObj() });
      }
    }
  });
  sock.on('close', () => clients.delete(sock));
});
server.listen(0, '127.0.0.1', () => {
  console.log(JSON.stringify({ port: server.address().port, token }));
});
)JS");

        QProcess server;
        server.start(QStringLiteral("node"), {QStringLiteral("-e"), mockServerJs});
        if (!server.waitForStarted(3000)) {
            QSKIP("Node.js is required to run the mock collaborative document service test.");
        }
        QTRY_VERIFY_WITH_TIMEOUT(server.canReadLine(), 5000);
        const auto endpoint = QJsonDocument::fromJson(server.readLine()).object();
        const int port = endpoint.value(u"port").toInt();
        const QString token = endpoint.value(u"token").toString();
        QVERIFY(port > 0);
        QVERIFY(!token.isEmpty());

        const QString entityA = QStringLiteral("abcdef123456abcdef123456abcdef12");
        const QString entityB = QStringLiteral("22222222222222222222222222222222");
        const QJsonObject initial{
            {"id", "board"}, {"name", "Film"}, {"updatedAt", "rev1"},
            {"document", QJsonObject{
                {"brief", "Init"}, {"style", "noir"}, {"aspectRatio", "16:9"},
                {"entityIds", QJsonArray{entityA}},
                {"screenplay", QJsonObject{{"id", "sp1"}, {"type", "screenplay"}, {"title", "Film"},
                    {"scenes", QJsonArray{QJsonObject{{"id", "one"}, {"type", "scene"}, {"slugline", "INT. ROOM"}}}},
                    {"shots", QJsonArray{}}}},
                {"shots", QJsonArray{
                    QJsonObject{{"id", "a"}, {"type", "shot"}, {"index", 0}, {"scene_id", "one"}, {"action", "Shot A"}, {"status", "planned"}},
                    QJsonObject{{"id", "b"}, {"type", "shot"}, {"index", 1}, {"scene_id", "one"}, {"action", "Shot B"}, {"status", "planned"}}
                }}
            }}
        };
        FakeController controller(initial);
        controller.setUpdateOnSave(true);
        controller.endpoint = QVariantMap{{"port", port}, {"token", token}, {"projectSave", true}, {"persistent", true}};

        StoryWorkspace left, right;
        left.setController(&controller);
        right.setController(&controller);
        QTRY_VERIFY(left.serviceCanEdit() && right.serviceCanEdit());

        auto shotsOf = [](const StoryWorkspace& ws) {
            return ws.activeResourceJson().value(u"document").toObject().value(u"shots").toArray();
        };
        auto docOf = [](const StoryWorkspace& ws) {
            return ws.activeResourceJson().value(u"document").toObject();
        };

        // 1. Insert shot in serviceMode and verify delta syncs to peer.
        const QString newId = left.insertShot(QStringLiteral("a"));
        QVERIFY(!newId.isEmpty());
        QTRY_COMPARE(shotsOf(right).size(), 3);
        QCOMPARE(shotsOf(right).at(1).toObject().value(u"id").toString(), newId);
        QCOMPARE(shotsOf(left), shotsOf(right));

        // 2. Patch shot field + applyShotDraft.
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.patchShot(newId, QStringLiteral("action"), QStringLiteral("Hero enters")));
        QTRY_COMPARE(shotsOf(right).at(1).toObject().value(u"action").toString(), QStringLiteral("Hero enters"));

        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.applyShotDraft(newId, QJsonObject{{"slug", "Arrival"}, {"duration_seconds", 4.5}, {"notes", "Wide lens"}}));
        QTRY_COMPARE(shotsOf(right).at(1).toObject().value(u"slug").toString(), QStringLiteral("Arrival"));
        QCOMPARE(shotsOf(right).at(1).toObject().value(u"duration_seconds").toDouble(), 4.5);

        // 3. Assign & remove shot media version.
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.assignShotMedia(newId, QStringLiteral("image"), QStringLiteral("img-1"), QStringLiteral("asset://img-1")));
        QTRY_COMPARE(shotsOf(right).at(1).toObject().value(u"keyframe").toObject().value(u"asset_id").toString(), QStringLiteral("img-1"));
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.removeShotVersion(newId, QStringLiteral("image"), 0));
        QTRY_VERIFY(shotsOf(right).at(1).toObject().value(u"keyframe").isNull());

        // 4. Duplicate + nudge + remove shot.
        QTRY_VERIFY(left.serviceCanEdit());
        const QString dupId = left.duplicateShot(newId);
        QVERIFY(!dupId.isEmpty());
        QTRY_COMPARE(shotsOf(right).size(), 4);
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.nudgeShot(dupId, -1));
        QTRY_COMPARE(shotsOf(right).at(1).toObject().value(u"id").toString(), dupId);
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.removeShot(dupId));
        QTRY_COMPARE(shotsOf(right).size(), 3);

        // 5. Board settings (name, brief, aspectRatio) & entityIds & toggleShotEntity.
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.patchBoard(QStringLiteral("name"), QStringLiteral("Collaborative Cut")));
        QTRY_COMPARE(right.activeResourceJson().value(u"name").toString(), QStringLiteral("Collaborative Cut"));
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.patchBoard(QStringLiteral("aspectRatio"), QStringLiteral("9:16")));
        QTRY_COMPARE(docOf(right).value(u"aspectRatio").toString(), QStringLiteral("9:16"));
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.patchDocument(QStringLiteral("entityIds"), QJsonArray{entityA, entityB}));
        QTRY_COMPARE(docOf(right).value(u"entityIds").toArray(), (QJsonArray{entityA, entityB}));
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.toggleShotEntity(newId, entityB));
        QTRY_COMPARE(shotsOf(right).at(1).toObject().value(u"entity_ids").toArray(), QJsonArray{entityB});

        // 6. Scene & beat ops in serviceMode.
        QTRY_VERIFY(left.serviceCanEdit());
        const QString scene2 = left.createScene(QStringLiteral("EXT. STREET"), QStringLiteral("one"));
        QVERIFY(!scene2.isEmpty());
        QTRY_COMPARE(docOf(right).value(u"screenplay").toObject().value(u"scenes").toArray().size(), 2);
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.updateScene(scene2, QJsonObject{{"slugline", "EXT. ALLEY - NIGHT"}}));
        QTRY_COMPARE(docOf(right).value(u"screenplay").toObject().value(u"scenes").toArray().at(1).toObject().value(u"slugline").toString(),
                     QStringLiteral("EXT. ALLEY - NIGHT"));
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.editStoryboard(QStringLiteral("addBeat"),
            QJsonObject{{"beat", QJsonObject{{"id", "beat1"}, {"label", "Climax"}, {"line", "The twist"}}}}));
        QTRY_COMPARE(docOf(right).value(u"beats").toArray().size(), 1);

        // 7. Collaborative undo / redo from peer.
        QTRY_VERIFY(right.canUndo());
        QVERIFY(right.undo());
        QTRY_VERIFY(!docOf(left).contains(u"beats") || docOf(left).value(u"beats").toArray().isEmpty());
        QTRY_VERIFY(left.canRedo());
        QVERIFY(left.redo());
        QTRY_COMPARE(docOf(right).value(u"beats").toArray().size(), 1);

        // 8. Save collaborative edits (including renamed board title) back to project.
        QTRY_VERIFY(left.serviceCanEdit());
        QVERIFY(left.dirty());
        QVERIFY(left.save());
        QCOMPARE(controller.writes, 1);
        QTRY_VERIFY(!left.dirty());
        QCOMPARE(controller.result().value(QStringLiteral("name")).toString(), QStringLiteral("Collaborative Cut"));
        QCOMPARE(QJsonDocument::fromJson(controller.document).object(), docOf(left));
        QVERIFY(controller.document.startsWith(R"({"brief":)"));

        // 9. Queued Markdown draft conflict: a peer edit advances revision while left's textDraft
        //    still holds an older base revision; apply() must refuse and enter Conflict without
        //    overwriting the peer's edit.
        auto* leftDraft = left.textDraft();
        QVERIFY(leftDraft != nullptr);
        leftDraft->reloadFromWorkspace();
        QCOMPARE(leftDraft->stateName(), QStringLiteral("clean"));
        const QString staleEditMd = leftDraft->markdown() + QStringLiteral("\n### Stale shot {#stale1}\nShould not overwrite.\n");
        leftDraft->setMarkdown(staleEditMd);
        leftDraft->parseNow();
        QCOMPARE(leftDraft->stateName(), QStringLiteral("dirty"));
        QVERIFY(leftDraft->canApply());

        // Peer mutates the board first.
        QTRY_VERIFY(right.serviceCanEdit());
        QVERIFY(right.patchBoard(QStringLiteral("brief"), QStringLiteral("Peer updated brief")));
        QTRY_COMPARE(docOf(left).value(u"brief").toString(), QStringLiteral("Peer updated brief"));

        QCOMPARE(leftDraft->stateName(), QStringLiteral("conflict"));
        QVERIFY(!leftDraft->apply());
        QCOMPARE(docOf(left).value(u"brief").toString(), QStringLiteral("Peer updated brief"));

        // Reloading resolves the conflict and allows a fresh guarded apply to succeed.
        leftDraft->reloadFromWorkspace();
        QCOMPARE(leftDraft->stateName(), QStringLiteral("clean"));
        const QString freshEditMd = leftDraft->markdown() + QStringLiteral("\n### Fresh shot {#fresh1}\nFresh action.\n");
        leftDraft->setMarkdown(freshEditMd);
        leftDraft->parseNow();
        QVERIFY(leftDraft->canApply());
        QVERIFY(leftDraft->apply());
        QTRY_COMPARE(leftDraft->stateName(), QStringLiteral("clean"));
        QTRY_VERIFY(shotsOf(right).size() >= 5);

        // Blocking parse warning (e.g. bad duration) puts draft in Invalid and blocks apply().
        leftDraft->setMarkdown(leftDraft->markdown() + QStringLiteral("\n### Bad shot {#bad1}\nAction.\n- **Duration:** not-a-number\n"));
        QVERIFY(!leftDraft->parseNow());
        QCOMPARE(leftDraft->stateName(), QStringLiteral("invalid"));
        QVERIFY(!leftDraft->canApply());
        QVERIFY(!leftDraft->apply());

        server.terminate();
        QVERIFY(server.waitForFinished());
    }
};
}

QTEST_GUILESS_MAIN(StoryboardServiceTest)
#include "tst_storyboard_service.moc"
