// WorkflowSession in local mode (A7) on a temporary data folder with an
// in-memory secret store: open, edit, autosave, reload after a restart, a
// read-only load when another instance holds the writer lock, and an open
// asked for before the local host opens.
#include "host/EditorHost.h"
#include "document/WorkflowDocument.h"
#include "server/WorkflowSession.h"
#include "server/WorkflowVersions.h"

#include <nodetool/secrets/secrets.h>

#include <QDir>
#include <QJsonArray>
#include <QJsonObject>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>

#include <sqlite3.h>

using namespace nodetool;
using namespace nodetool::node_editor;

namespace {
EditorHost::LocalOptions options(const QString &dataDir) {
    EditorHost::LocalOptions local;
    local.dataDir = dataDir;
    local.moduleDir = QStringLiteral(NODETOOL_EDITOR_MODULE_DIR);
    local.secretItems = secrets::memoryItems();
    return local;
}
const QString kId = QStringLiteral("b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6");
// Opens and migrates the data folder, then seeds one workflow row as the server would.
bool prepare(const QString &dataDir) {
    auto opened = EditorHost::openLocal(options(dataDir));
    if (!opened) { qWarning() << opened.error().message.c_str(); return false; }
    (void)opened.value()->shutdown();
    sqlite3 *db = nullptr;
    if (sqlite3_open(QDir(dataDir).filePath(QStringLiteral("nodetool.sqlite3")).toUtf8().constData(), &db) != SQLITE_OK) { return false; }
    const auto sql = QStringLiteral(
        "insert into nodetool_workflows (id, user_id, access, created_at, updated_at, name, graph) values "
        "('%1', '1', 'private', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', 'Local', '{\"nodes\":[],\"edges\":[]}')")
        .arg(kId).toUtf8();
    char *error = nullptr;
    const bool ok = sqlite3_exec(db, sql.constData(), nullptr, nullptr, &error) == SQLITE_OK;
    if (!ok) { qWarning() << "seed failed:" << error; sqlite3_free(error); }
    sqlite3_close(db);
    return ok;
}
std::shared_ptr<EditorHost> open(const QString &dataDir) {
    auto opened = EditorHost::openLocal(options(dataDir));
    if (!opened) { qWarning() << opened.error().message.c_str(); return nullptr; }
    return std::move(opened).value();
}
QStringList nodeIds(const QJsonObject &workflow) {
    QStringList ids;
    for (const auto &node : workflow["graph"].toObject()["nodes"].toArray()) { ids.append(node.toObject()["id"].toString()); }
    return ids;
}
} // namespace

class WorkflowSessionLocalTest : public QObject {
    Q_OBJECT
private slots:
    // An open asked for while the local host opens runs once it is bound.
    void openBeforeLocalHostWaits() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        WorkflowSession session;
        connect(&session, &WorkflowSession::errorOccurred, [](const QString &m) { qWarning() << "session error:" << m; });
        QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        session.expectLocalHost();
        session.openWorkflow(kId);
        QCOMPARE(errors.count(), 0);
        auto host = open(dir.path());
        QVERIFY(host);
        session.setLocalHost(host);
        QTRY_COMPARE(opened.count(), 1);
        QCOMPARE(session.workflow()["id"].toString(), kId);
    }

    // An edit made while the local host opened keeps the local document over the queued load.
    void editBeforeLocalHostKeepsTheDocument() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        WorkflowSession session;
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        session.expectLocalHost();
        session.openWorkflow(kId);
        session.documentChanged();
        auto host = open(dir.path());
        QVERIFY(host);
        session.setLocalHost(host);
        QTest::qWait(300);
        QCOMPARE(opened.count(), 0);
    }

    // A failed local open fails the waiting load.
    void failedLocalHostFailsWaitingOpen() {
        WorkflowSession session;
        connect(&session, &WorkflowSession::errorOccurred, [](const QString &m) { qWarning() << "session error:" << m; });
        QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
        session.expectLocalHost();
        session.openWorkflow(kId);
        session.failLocalHost(QStringLiteral("Local data folder did not open"));
        QCOMPARE(errors.count(), 1);
        QCOMPARE(errors.first().first().toString(), QStringLiteral("Local data folder did not open"));
    }

    void editAutosavesAndReloadsAfterRestart() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        {
            auto host = open(dir.path());
            QVERIFY(host);
            WorkflowSession session;
            connect(&session, &WorkflowSession::errorOccurred, [](const QString &m) { qWarning() << "session error:" << m; });
        connect(&session, &WorkflowSession::errorOccurred, [](const QString &m) { qWarning() << "session error:" << m; });
            QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
            QSignalSpy saved(&session, &WorkflowSession::saved);
            session.setAutosaveDelay(1);
            session.setLocalHost(host);
            session.openWorkflow(kId);
            QTRY_COMPARE(opened.count(), 1);
            // A save needs the revision the local load returns.
            QVERIFY2(session.serverBound(), "the local workflow load returned no revision");
            auto edited = session.workflow();
            auto graph = edited["graph"].toObject();
            graph["nodes"] = QJsonArray{QJsonObject{{"id", "n1"}, {"type", "nodetool.constant.String"}}};
            edited["graph"] = graph;
            session.setSnapshot(edited);
            session.documentChanged();
            QVERIFY(session.dirty());
            QTRY_VERIFY_WITH_TIMEOUT(saved.count() >= 1, 10000);
            QTRY_VERIFY(!session.dirty());
            QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
        }
        auto host = open(dir.path());
        QVERIFY(host);
        WorkflowSession session;
        connect(&session, &WorkflowSession::errorOccurred, [](const QString &m) { qWarning() << "session error:" << m; });
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        session.setLocalHost(host);
        session.openWorkflow(kId);
        QTRY_COMPARE(opened.count(), 1);
        QCOMPARE(nodeIds(session.workflow()), QStringList{QStringLiteral("n1")});
    }

    // Another instance holds the writer lock: the load goes through
    // Rows::loadDocument and a save is refused with the lock message.
    void readOnlyLoadsAndRefusesSaves() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        auto writer = open(dir.path());
        QVERIFY(writer);
        QVERIFY(!writer->readOnly());
        auto host = open(dir.path());
        QVERIFY(host);
        QVERIFY(host->readOnly());
        WorkflowSession session;
        connect(&session, &WorkflowSession::errorOccurred, [](const QString &m) { qWarning() << "session error:" << m; });
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
        QSignalSpy saved(&session, &WorkflowSession::saved);
        session.setLocalHost(host);
        session.openWorkflow(kId);
        QTRY_COMPARE(opened.count(), 1);
        QCOMPARE(session.workflow()["id"].toString(), kId);
        const auto before = errors.count();
        session.documentChanged();
        session.save();
        QCOMPARE(errors.count(), before + 1);
        QCOMPARE(errors.last().first().toString(), host->writerLockError());
        QTest::qWait(50);
        QCOMPARE(saved.count(), 0);
        QVERIFY(writer->app().holdsWriterLock());
    }

    // Versions made before the local host binds read through it, without hostChanged.
    void versionsReadTheLocalHost() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        WorkflowSession session;
        WorkflowDocument document;
        WorkflowVersions versions(&session, &document);
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        auto host = open(dir.path());
        QVERIFY(host);
        session.setLocalHost(host);
        session.openWorkflow(kId);
        QTRY_COMPARE(opened.count(), 1);
        versions.load(QStringLiteral("versions"));
        QTRY_VERIFY(!versions.busy());
        QVERIFY2(!versions.error().contains(QStringLiteral("Connect to a server")), qPrintable(versions.error()));
    }

    // A failed open keeps the open workflow bound and saving.
    void failedOpenKeepsTheWorkflow() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        auto host = open(dir.path());
        QVERIFY(host);
        WorkflowSession session;
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
        QSignalSpy saved(&session, &WorkflowSession::saved);
        session.setAutosaveDelay(1);
        session.setLocalHost(host);
        session.openWorkflow(kId);
        QTRY_COMPARE(opened.count(), 1);
        session.openWorkflow(QStringLiteral("ffffffffffffffffffffffffffffffff"));
        QTRY_COMPARE(errors.count(), 1);
        QVERIFY(session.serverBound());
        auto edited = session.workflow();
        auto graph = edited["graph"].toObject();
        graph["nodes"] = QJsonArray{QJsonObject{{"id", "n2"}, {"type", "nodetool.constant.String"}}};
        edited["graph"] = graph;
        session.setSnapshot(edited);
        session.documentChanged();
        QTRY_VERIFY_WITH_TIMEOUT(saved.count() >= 1, 10000);
        QCOMPARE(session.workflow()["id"].toString(), kId);
        QCOMPARE(opened.count(), 1);
    }
};

QTEST_MAIN(WorkflowSessionLocalTest)
#include "WorkflowSessionLocalTest.moc"
