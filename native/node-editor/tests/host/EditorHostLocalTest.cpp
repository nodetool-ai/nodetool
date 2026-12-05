// EditorHost in local mode (A7a, A7c, A7e) on a temporary data folder: the
// datastore, the module bundles, writer.lock and an in-memory secret store.
// Nothing reads the OS keychain.
#include "host/EditorHost.h"
#include "host/RowJson.h"

#include <nodetool/secrets/secrets.h>

#include <QCoreApplication>
#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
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
QString text(const Bytes &bytes) {
    const auto view = bytes.view();
    return QString::fromUtf8(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()));
}
// LocalDocuments::load leaves a workflow's revision empty: the row sits under "workflow".
documents::Revision workflowRevision(const documents::DocumentEnvelope &envelope) {
    const auto row = QJsonDocument::fromJson(text(envelope.body).toUtf8()).object()["workflow"].toObject();
    return {row["updated_at"].toString().toStdString(), 0};
}
QStringList workflowIds(EditorHost &host) {
    auto page = std::move(host.rows()->listPage(rows::Kind::Workflow, {})).wait();
    if (!page) { qWarning() << "list failed:" << page.error().message.c_str(); return {}; }
    auto listed = rowjson::workflows(page.value());
    if (!listed) { return {}; }
    QStringList ids;
    for (const auto &row : listed.value()) { ids.append(row.toObject()["id"].toString()); }
    return ids;
}
// The local documents module has no create procedure yet, so the test seeds
// the workflow row as the server would.
QString seedWorkflow(const QString &dataDir, const QString &name) {
    const QString id = QStringLiteral("a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6");
    sqlite3 *db = nullptr;
    if (sqlite3_open(QDir(dataDir).filePath(QStringLiteral("nodetool.sqlite3")).toUtf8().constData(), &db) != SQLITE_OK) { return {}; }
    const auto sql = QStringLiteral(
        "insert into nodetool_workflows (id, user_id, access, created_at, updated_at, name, graph) values "
        "('%1', '1', 'private', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', '%2', '{\"nodes\":[],\"edges\":[]}')")
        .arg(id, name).toUtf8();
    char *error = nullptr;
    const bool ok = sqlite3_exec(db, sql.constData(), nullptr, nullptr, &error) == SQLITE_OK;
    if (!ok) { qWarning() << "seed failed:" << error; sqlite3_free(error); }
    sqlite3_close(db);
    return ok ? id : QString();
}
// Opens, migrates and closes the data folder, then seeds one workflow.
QString prepare(const QString &dataDir, const QString &name) {
    auto opened = EditorHost::openLocal(options(dataDir));
    if (!opened) { qWarning() << opened.error().message.c_str(); return {}; }
    (void)opened.value()->shutdown();
    return seedWorkflow(dataDir, name);
}
} // namespace

class EditorHostLocalTest : public QObject {
    Q_OBJECT
private slots:
    void opensListsSavesAndReloads() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        const QString id = prepare(dir.path(), QStringLiteral("Local"));
        QVERIFY(!id.isEmpty());
        {
            auto opened = EditorHost::openLocal(options(dir.path()));
            QVERIFY2(opened, opened ? "" : opened.error().message.c_str());
            auto host = std::move(opened).value();
            QVERIFY(host->isLocal());
            QVERIFY(!host->readOnly());
            QVERIFY(host->app().holdsWriterLock());
            QVERIFY(!host->session());
            QCOMPARE(workflowIds(*host), QStringList{id});
            auto made = std::move(host->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
            QVERIFY2(made, made ? "" : made.error().message.c_str());

            const QJsonObject edited{{"name", "Local"}, {"graph", QJsonObject{
                {"nodes", QJsonArray{QJsonObject{{"id", "n1"}, {"type", "nodetool.constant.String"}}}}, {"edges", QJsonArray{}}}}};
            auto saved = std::move(host->documents()->save({documents::DocumentKind::Workflow, id.toStdString(),
                std::string(32, 'a'), workflowRevision(made.value()), rowjson::bytesOf(QJsonDocument(edited).toJson(QJsonDocument::Compact)),
                {}, {"autosave", false, {}, 10}})).wait();
            QVERIFY2(saved, saved ? "" : saved.error().message.c_str());

            // EditorRpc has no server in local mode (A7e).
            auto rpc = std::move(host->rpc().query(QStringLiteral("workers.list"))).wait();
            QVERIFY(!rpc);
            QCOMPARE(rpc.error().code, Errc::Unsupported);
            auto rest = std::move(host->rpc().rest("GET", QStringLiteral("/api/assets"))).wait();
            QVERIFY(!rest);
            QCOMPARE(rest.error().code, Errc::Unsupported);
            QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
        }
        // A restart reads the edit back.
        auto reopened = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(reopened, reopened ? "" : reopened.error().message.c_str());
        auto host = std::move(reopened).value();
        auto loaded = std::move(host->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY2(loaded, loaded ? "" : loaded.error().message.c_str());
        QVERIFY(text(loaded.value().body).contains(QStringLiteral("n1")));
    }

    // A second instance on the same folder reports the writer lock and opens read-only (A7c).
    void secondInstanceOpensReadOnly() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        const QString id = prepare(dir.path(), QStringLiteral("Shared"));
        QVERIFY(!id.isEmpty());
        auto first = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(first, first ? "" : first.error().message.c_str());

        auto second = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(second, second ? "" : second.error().message.c_str());
        auto host = std::move(second).value();
        QVERIFY(host->readOnly());
        QVERIFY(!host->app().holdsWriterLock());
        QVERIFY(host->writerLockError().startsWith(QStringLiteral("Another NodeTool app is currently using")));
        // Reads work, and the lock holder keeps the writer role.
        QCOMPARE(workflowIds(*host), QStringList{id});
        // Documents::load runs on the write module, so a read-only host loads through Rows.
        auto loaded = std::move(host->rows()->loadDocument(rows::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY2(loaded, loaded ? "" : loaded.error().message.c_str());
        QVERIFY(text(loaded.value()).contains(id));
        auto writable = std::move(first.value()->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY(writable);
        const QJsonObject body{{"name", "Shared"}, {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}};
        auto refused = std::move(host->documents()->save({documents::DocumentKind::Workflow, id.toStdString(),
            std::string(32, 'b'), workflowRevision(writable.value()), rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)),
            {}, {}})).wait();
        QVERIFY(!refused);
        QCOMPARE(refused.error().code, Errc::NotGranted);
        QVERIFY(first.value()->app().holdsWriterLock());
    }

    void missingModulesFail() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        auto local = options(dir.path());
        local.moduleDir = dir.filePath(QStringLiteral("none"));
        auto opened = EditorHost::openLocal(std::move(local));
        QVERIFY(!opened);
        QCOMPARE(opened.error().code, Errc::NotFound);
    }
};

QTEST_GUILESS_MAIN(EditorHostLocalTest)
#include "EditorHostLocalTest.moc"
