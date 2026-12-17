// WorkflowSession in local mode (A7) on a temporary data folder with an
// in-memory secret store: open, edit, autosave, reload after a restart, a
// read-only load when another instance holds the writer lock, and an open
// asked for before the local host opens.
#include "host/EditorHost.h"
#include "host/PanelBindings.h"
#include "document/WorkflowDocument.h"
#include "interfaces/ExampleGallery.h"
#include "library/LibraryBrowser.h"
#include "library/LocalAssetPreviews.h"
#include "media/MediaResolver.h"
#include "properties/AssetPickerController.h"
#include "properties/ModelPickerController.h"
#include "server/ComfyBackend.h"
#include "server/PackSetup.h"
#include "server/ProjectFolder.h"
#include "server/SetupController.h"
#include "server/WorkflowBrowser.h"
#include "server/WorkflowSession.h"
#include "server/WorkflowVersions.h"

#include <ProjectFiles.h>
#include <RunTraceController.h>
#include <nodetool/app_host/services.h>
#include <nodetool/runs/local.h>
#include <nodetool/secrets/secrets.h>

#include <QDir>
#include <QFile>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlEngine>
#include <QQuickImageResponse>
#include <QScopeGuard>
#include <QSignalSpy>
#include <QTcpServer>
#include <QTcpSocket>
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
QString kId() { return QStringLiteral("b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"); }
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
        .arg(kId()).toUtf8();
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
        session.openWorkflow(kId());
        QCOMPARE(errors.count(), 0);
        auto host = open(dir.path());
        QVERIFY(host);
        session.setLocalHost(host);
        QTRY_COMPARE(opened.count(), 1);
        QCOMPARE(session.workflow()["id"].toString(), kId());
    }

    // An edit made while the local host opened keeps the local document over the queued load.
    void editBeforeLocalHostKeepsTheDocument() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        QVERIFY(prepare(dir.path()));
        WorkflowSession session;
        QSignalSpy opened(&session, &WorkflowSession::workflowOpened);
        session.expectLocalHost();
        session.openWorkflow(kId());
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
        session.openWorkflow(kId());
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
            session.openWorkflow(kId());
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
        session.openWorkflow(kId());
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
        session.openWorkflow(kId());
        QTRY_COMPARE(opened.count(), 1);
        QCOMPARE(session.workflow()["id"].toString(), kId());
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
        session.openWorkflow(kId());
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
        session.openWorkflow(kId());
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
        QCOMPARE(session.workflow()["id"].toString(), kId());
        QCOMPARE(opened.count(), 1);
    }

    // End-to-end daemon mode: Examples, Files, Library previews, Generations,
    // Run Trace, and Node Library catalog snapshot all load without a dev server.
    void daemonModeLoadsAllPanels() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) {
            QSKIP("NODETOOL_DAEMON_PATH is not set");
        }
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        const auto keyGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE"); });

        QTemporaryDir dir;
        QVERIFY(dir.isValid());

        // 1. Seed a fake examples + thumbnails folder and a local project folder on disk.
        const QString examplesDir = dir.filePath(QStringLiteral("examples/nodetool-base"));
        const QString thumbDir = dir.filePath(QStringLiteral("assets/nodetool-base"));
        const QString projectDir = dir.filePath(QStringLiteral("personal-folder"));
        QVERIFY(QDir().mkpath(examplesDir));
        QVERIFY(QDir().mkpath(thumbDir));
        QVERIFY(QDir().mkpath(projectDir));

        // Write a tiny valid PNG for both the example thumbnail and a library asset.
        QImage sampleImg(32, 24, QImage::Format_RGBA8888);
        sampleImg.fill(QColor(0x30, 0x90, 0xe0));
        QVERIFY(sampleImg.save(QDir(thumbDir).filePath(QStringLiteral("demo.png")), "PNG"));
        const QString assetId = QStringLiteral("a1a2a3a4b1b2b3b4c1c2c3c4d1d2d3d4");
        const QString assetFile = QDir(dir.filePath(QStringLiteral("assets/1"))).filePath(assetId + QStringLiteral(".png"));
        QVERIFY(QDir().mkpath(QFileInfo(assetFile).path()));
        QVERIFY(sampleImg.save(assetFile, "PNG"));

        {
            QFile exampleFile(QDir(examplesDir).filePath(QStringLiteral("Demo Example.json")));
            QVERIFY(exampleFile.open(QIODevice::WriteOnly));
            const QJsonObject exampleJson{
                {"id", "Demo Example.json"},
                {"name", "Demo Example"},
                {"description", "Daemon example workflow"},
                {"thumbnail", "demo.png"},
                {"tags", QJsonArray{"image"}},
                {"graph", QJsonObject{{"nodes", QJsonArray{QJsonObject{{"id", "n1"}, {"type", "nodetool.constant.String"}}}}, {"edges", QJsonArray{}}}},
            };
            exampleFile.write(QJsonDocument(exampleJson).toJson(QJsonDocument::Compact));
        }
        {
            QFile pf(QDir(projectDir).filePath(QStringLiteral("notes.txt")));
            QVERIFY(pf.open(QIODevice::WriteOnly));
            pf.write("hello project files");
        }

        qputenv("NODETOOL_EXAMPLES_DIR", examplesDir.toUtf8());
        const auto examplesGuard = qScopeGuard([] { qunsetenv("NODETOOL_EXAMPLES_DIR"); });

        // First boot migrates the SQLite schema; then shut down briefly to seed DB rows.
        const auto openDaemon = [&]() -> std::shared_ptr<EditorHost> {
            EditorHost::LocalOptions local;
            local.owner = nodetool::app::LocalOwner::Daemon;
            local.dataDir = dir.path();
            local.moduleDir = dir.filePath(QStringLiteral("none"));
            auto res = EditorHost::openLocal(std::move(local));
            if (!res) { qWarning() << "openLocal(Daemon) failed:" << res.error().message.c_str(); return {}; }
            return std::move(res).value();
        };
        {
            auto initHost = openDaemon();
            QVERIFY(initHost);
            QCOMPARE(initHost->shutdown(), ShutdownStatus::Complete);
        }

        // Seed project + workspace, asset, prediction (generation), and run trace + span rows.
        {
            sqlite3 *db = nullptr;
            QCOMPARE(sqlite3_open(QDir(dir.path()).filePath(QStringLiteral("nodetool.sqlite3")).toUtf8().constData(), &db), SQLITE_OK);
            const auto execSql = [&](const QString &sql) {
                char *err = nullptr;
                const int rc = sqlite3_exec(db, sql.toUtf8().constData(), nullptr, nullptr, &err);
                if (rc != SQLITE_OK) { qWarning() << "seed SQL error:" << err << "SQL:" << sql; sqlite3_free(err); }
                return rc == SQLITE_OK;
            };
            const QString wsId = QStringLiteral("ws111111111111111111111111111111");
            const QString predId = QStringLiteral("p1p2p3p4p5p6p7p8p9p0a1a2a3a4a5a6");
            const QString runId = QStringLiteral("r1r2r3r4r5r6r7r8r9r0a1a2a3a4a5a6");
            const QString traceId = QStringLiteral("t1t2t3t4t5t6t7t8t9t0a1a2a3a4a5a6");
            QVERIFY(execSql(QStringLiteral(
                "INSERT OR REPLACE INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
                "VALUES ('%1', '1', 'Personal', '%2', 1, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', 'personal:1', 'created')")
                                .arg(wsId, projectDir)));
            QVERIFY(execSql(QStringLiteral(
                "INSERT OR REPLACE INTO projects (id, user_id, name, kind, created_at, updated_at, workspace_id) "
                "VALUES ('personal:1', '1', 'Personal', 'personal', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', '%1')")
                                .arg(wsId)));
            QVERIFY(execSql(QStringLiteral(
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, created_at, project_id) "
                "VALUES ('%1', '1', '1', 'sample.png', 'image/png', '2026-12-05T00:00:00.000Z', 'personal:1')")
                                .arg(assetId)));
            QVERIFY(execSql(QStringLiteral(
                "INSERT INTO nodetool_predictions (id, user_id, node_id, node_type, provider, model, capability, status, lifecycle_owner, "
                "provider_status, output_status, asset_ids, parameters, created_at, started_at, completed_at) VALUES "
                "('%1', '1', 'n1', 'nodetool.image.Generate', 'openai', 'gpt-image-1', 'text_to_image', 'completed', 'durable', "
                "'succeeded', 'ready', '[\"%2\"]', '{\"prompt\":\"a blue square\"}', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:05.000Z')")
                                .arg(predId, assetId)));
            QVERIFY(execSql(QStringLiteral(
                "INSERT INTO nodetool_run_traces (id, user_id, kind, source_id, canonical_root_id, trace_id, root_span_id, origin, status, "
                "started_at, ended_at, parents, span_count, event_count) VALUES "
                "('%1', '1', 'workflow', 'wf1', '%1', '%2', 'span000000000001', 'local', 'completed', "
                "'2026-12-05T00:00:00.000Z', '2026-12-05T00:00:02.000Z', '[{\"kind\":\"workflow\",\"id\":\"wf1\"}]', 1, 1)")
                                .arg(runId, traceId)));
            QVERIFY(execSql(QStringLiteral(
                "INSERT INTO nodetool_run_spans (id, user_id, run_id, trace_id, span_id, cursor, update_kind, metadata, content) VALUES "
                "('sp1', '1', '%1', '%2', 'span000000000001', 1, 'span_ended', "
                "'{\"trace_id\":\"%2\",\"span_id\":\"span000000000001\",\"parent_span_id\":null,\"name\":\"workflow.run\",\"start_time_ms\":1000,\"end_time_ms\":3000,\"duration_ms\":2000,\"status\":{\"code\":\"OK\"},\"attributes\":{},\"resource\":{},\"events\":[{\"id\":\"ev0\",\"name\":\"log\",\"time_ms\":1500,\"attributes\":{\"log.level\":\"info\"}}]}', "
                "'{\"events\":[{\"id\":\"ev0\",\"name\":\"log\",\"time_ms\":1500,\"attributes\":{\"log.message\":\"hello trace\"}}]}')")
                                .arg(runId, traceId)));
            sqlite3_close(db);
        }

        auto host = openDaemon();
        QVERIFY(host);
        QVERIFY(host->app().usesDaemon());

        // --- A. Examples gallery + example thumbnail + copy ---
        {
            ExampleGallery gallery;
            gallery.setHost(host);
            QVERIFY(gallery.connected());
            gallery.refresh();
            QTRY_VERIFY_WITH_TIMEOUT(!gallery.loading() && !gallery.rows().isEmpty(), 5000);
            QVERIFY2(gallery.error().isEmpty(), qPrintable(gallery.error()));
            const auto row = gallery.rows().first().toMap();
            QCOMPARE(row["name"].toString(), QStringLiteral("Demo Example"));
            QVERIFY(row["thumbnail"].toString().startsWith(QStringLiteral("/api/workflows/examples/thumbnails/")));

            MediaResolver resolver;
            resolver.setHost(host);
            QSignalSpy resolved(&resolver, &MediaResolver::resolved);
            resolver.resolve(QStringLiteral("ex-thumb"), row["thumbnail"].toString());
            QTRY_COMPARE_WITH_TIMEOUT(resolved.count(), 1, 5000);
            const QUrl localThumb = resolved.first().at(1).toUrl();
            QVERIFY(localThumb.isLocalFile());
            QVERIFY(!QImage(localThumb.toLocalFile()).isNull());

            QSignalSpy copied(&gallery, &ExampleGallery::workflowCopied);
            gallery.open(row["key"].toString());
            QTRY_COMPARE_WITH_TIMEOUT(copied.count(), 1, 5000);
            const QString newId = copied.first().at(0).toString();
            auto loaded = std::move(host->documents()->load(documents::DocumentKind::Workflow, newId.toStdString())).wait();
            QVERIFY(loaded);
            const auto view = loaded.value().body.view();
            auto wf = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object();
            if (wf["workflow"].isObject()) { wf = wf["workflow"].toObject(); }
            QCOMPARE(wf["graph"].toObject()["nodes"].toArray().size(), 1);
            QVERIFY(!loaded.value().revision.updatedAt.empty());

            // Opening the copied workflow through WorkflowSession populates its graph and can save edits.
            WorkflowSession openSession;
            openSession.setAutosaveDelay(1);
            openSession.setLocalHost(host);
            QSignalSpy opened(&openSession, &WorkflowSession::workflowOpened);
            QSignalSpy errors(&openSession, &WorkflowSession::errorOccurred);
            QSignalSpy saved(&openSession, &WorkflowSession::saved);
            openSession.openWorkflow(newId);
            QTRY_COMPARE_WITH_TIMEOUT(opened.count(), 1, 5000);
            QVERIFY2(errors.isEmpty(), qPrintable(errors.isEmpty() ? QString() : errors.first().first().toString()));
            QCOMPARE(openSession.workflow()["graph"].toObject()["nodes"].toArray().size(), 1);
            QVERIFY(openSession.serverBound());

            // Saving an edited graph back to the daemon persists it.
            auto edited = openSession.workflow();
            auto graph = edited["graph"].toObject();
            auto nodes = graph["nodes"].toArray();
            nodes.append(QJsonObject{{"id", "n2"}, {"type", "nodetool.constant.String"}});
            graph["nodes"] = nodes;
            edited["graph"] = graph;
            openSession.setSnapshot(edited);
            openSession.documentChanged();
            QTRY_VERIFY_WITH_TIMEOUT(saved.count() >= 1, 5000);
            QVERIFY2(errors.isEmpty(), qPrintable(errors.isEmpty() ? QString() : errors.first().first().toString()));

            auto reloaded = std::move(host->documents()->load(documents::DocumentKind::Workflow, newId.toStdString())).wait();
            QVERIFY(reloaded);
            QVERIFY(!reloaded.value().revision.updatedAt.empty());
            const auto rView = reloaded.value().body.view();
            auto rWf = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(rView.data()), qsizetype(rView.size()))).object();
            if (rWf["workflow"].isObject()) { rWf = rWf["workflow"].toObject(); }
            QCOMPARE(rWf["graph"].toObject()["nodes"].toArray().size(), 2);
        }

        // --- B. ProjectFolder + ProjectFiles local listing ---
        {
            ProjectFolder folder;
            setProjectFolderHost(folder, host);
            QTRY_VERIFY_WITH_TIMEOUT(folder.revealable(), 5000);
            QCOMPARE(QFileInfo(folder.folderPath()).canonicalFilePath(), QFileInfo(projectDir).canonicalFilePath());

            files::ProjectFiles projectFiles;
            bindProjectFiles(projectFiles, host);
            projectFiles.setLocalFolder(folder.folderPath());
            QTRY_VERIFY_WITH_TIMEOUT(projectFiles.rowCount() >= 2, 5000);
            QStringList names;
            for (int i = 0; i < projectFiles.rowCount(); ++i) {
                names.append(projectFiles.data(projectFiles.index(i), files::ProjectFiles::NameRole).toString());
            }
            QVERIFY2(names.contains(QStringLiteral("notes.txt")), qPrintable(names.join(", ")));
        }

        // --- C. LibraryBrowser + LocalAssetPreviewProvider ---
        {
            LibraryBrowser library;
            setLibraryHost(library, host);
            library.refresh();
            QTRY_VERIFY_WITH_TIMEOUT(!library.busy() && library.assetModel()->rowCount() >= 1, 5000);
            const auto firstRow = library.assetModel()->get(assetId);
            const QString thumb = firstRow.value(QStringLiteral("thumb_url")).toString();
            QVERIFY2(thumb.startsWith(QStringLiteral("image://localasset/")), qPrintable(thumb));
            QCOMPARE(library.mediaUrl(thumb), QUrl(thumb));

            QQmlEngine engine;
            installLocalAssetPreviews(engine, host, dir.filePath(QStringLiteral("preview-cache")));
            auto *provider = dynamic_cast<LocalAssetPreviewProvider *>(engine.imageProvider(QString::fromLatin1(kLocalPreviewProvider)));
            QVERIFY(provider != nullptr);
            const QUrl thumbUrl(thumb);
            const QString providerReq = thumbUrl.path().mid(1) + QLatin1Char('?') + thumbUrl.query();
            std::unique_ptr<QQuickImageResponse> response(provider->requestImageResponse(providerReq, QSize(128, 128)));
            QSignalSpy done(response.get(), &QQuickImageResponse::finished);
            QTRY_COMPARE_WITH_TIMEOUT(done.count(), 1, 5000);
            QVERIFY2(response->errorString().isEmpty(), qPrintable(response->errorString()));
            std::unique_ptr<QQuickTextureFactory> factory(response->textureFactory());
            QVERIFY(factory != nullptr);
            QVERIFY(!factory->image().isNull());
        }

        // --- D. Generations panel listGenerations ---
        {
            WorkflowSession session;
            session.setLocalHost(host);
            QJsonArray listed;
            QString listErr;
            bool gotReply = false;
            session.listGenerations([&](const QJsonArray &records, const QString &error) {
                listed = records;
                listErr = error;
                gotReply = true;
            });
            QTRY_VERIFY_WITH_TIMEOUT(gotReply, 5000);
            QVERIFY2(listErr.isEmpty(), qPrintable(listErr));
            QCOMPARE(listed.size(), 1);
            QCOMPARE(listed.first().toObject()["status"].toString(), QStringLiteral("completed"));
            QCOMPARE(listed.first().toObject()["prompt"].toString(), QStringLiteral("a blue square"));
        }

        // --- E. Run Trace panel (runs.list, runs.get, runs.trace, runs.logs) ---
        {
            runtrace::RunTraceController trace;
            bindRunTrace(trace, host);
            trace.refresh();
            QTRY_VERIFY_WITH_TIMEOUT(!trace.runs().isEmpty(), 5000);
            QVERIFY2(trace.error().isEmpty(), qPrintable(trace.error()));
            QTRY_VERIFY_WITH_TIMEOUT(!trace.serverSpans().isEmpty(), 5000);
            trace.setView(QStringLiteral("logs"));
            QTRY_VERIFY_WITH_TIMEOUT(!trace.logs().isEmpty(), 5000);
        }

        // --- F. Node Library snapshot ---
        {
            const QString snapDir = dir.filePath(QStringLiteral("snap"));
            QVERIFY(QDir().mkpath(snapDir));
            QFile types(QDir(snapDir).filePath(QStringLiteral("types.json")));
            QVERIFY(types.open(QIODevice::WriteOnly));
            types.write(R"({"types":{"nodetool.constant.String":{"nodeType":"nodetool.constant.String","propertyTypes":{"value":"str"},"outputs":{"output":"str"},"supportsDynamicInputs":false,"descriptorDefaults":{"name":"String"}}},"flags":{}})");
            types.close();

            CatalogSource source;
            source.setSnapshotDir(snapDir);
            QSignalSpy loaded(&source, &CatalogSource::loaded);
            source.load();
            QTRY_COMPARE_WITH_TIMEOUT(loaded.count(), 1, 5000);
            QCOMPARE(loaded.first().at(0).toJsonObject()["nodes"].toArray().size(), 1);

            // Default local catalog resolves the full shipped node-catalog ndjson (including AI/provider nodes).
            const QString catalogPath = CatalogSource::defaultCatalogPath();
            QVERIFY2(!catalogPath.isEmpty(), "defaultCatalogPath() did not find packages/node-catalog/data/nodes.ndjson");
            CatalogSource fullSource;
            QSignalSpy fullLoaded(&fullSource, &CatalogSource::loaded);
            fullSource.load();
            QTRY_COMPARE_WITH_TIMEOUT(fullLoaded.count(), 1, 10000);
            const auto allNodes = fullLoaded.first().at(0).toJsonObject()["nodes"].toArray();
            QVERIFY2(allNodes.size() > 1000, qPrintable(QString::number(allNodes.size())));
            QSet<QString> nodeTypes;
            for (const auto &entry : allNodes) { nodeTypes.insert(entry.toObject()["node_type"].toString()); }
            QVERIFY(nodeTypes.contains(QStringLiteral("nodetool.agents.Agent")));
            QVERIFY(nodeTypes.contains(QStringLiteral("nodetool.image.TextToImage")));
            QVERIFY(nodeTypes.contains(QStringLiteral("nodetool.video.TextToVideo")));
            QVERIFY(nodeTypes.contains(QStringLiteral("lib.svg.SVGToImage")));
        }

        // --- G. New Comfy workflow creation & sidecar catalog/status in daemon mode ---
        {
            const auto providers = host->app().services() ? host->app().services()->providers() : nullptr;
            QVERIFY(providers != nullptr);
            QVERIFY(providers->supports("comfy.nodes"));
            QVERIFY(providers->supports("comfy.serverStatus"));
            QVERIFY(providers->supports("comfy.importGraph"));

            QTcpServer mockComfy;
            QVERIFY(mockComfy.listen(QHostAddress::LocalHost, 0));
            QObject::connect(&mockComfy, &QTcpServer::newConnection, &mockComfy, [&mockComfy] {
                while (auto *sock = mockComfy.nextPendingConnection()) {
                    QObject::connect(sock, &QTcpSocket::readyRead, sock, [sock] {
                        const auto req = sock->readAll();
                        const auto lineEnd = req.indexOf("\r\n");
                        const auto line = lineEnd > 0 ? req.left(lineEnd) : req;
                        const auto parts = line.split(' ');
                        const QByteArray path = parts.size() >= 2 ? parts.at(1) : QByteArray{};
                        QByteArray body = "{}";
                        if (path == "/object_info") {
                            body = R"({"KSampler":{"input":{"required":{"seed":["INT",{"default":0,"min":0,"max":100}]}},"output":["LATENT"],"output_name":["LATENT"],"name":"KSampler","display_name":"KSampler","category":"sampling"}})";
                        } else if (path == "/system_stats") {
                            body = R"({"system":{"comfyui_version":"0.3.68"},"devices":[{"name":"cuda:0 Test GPU"}]})";
                        } else if (path == "/models/checkpoints") {
                            body = R"(["sdxl_base.safetensors"])";
                        } else if (path == "/models/diffusion_models" || path == "/models/loras") {
                            body = R"([])";
                        }
                        const QByteArray resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                                QByteArray::number(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
                        sock->write(resp);
                        sock->disconnectFromHost();
                    });
                    QObject::connect(sock, &QTcpSocket::disconnected, sock, &QObject::deleteLater);
                }
            });

            ComfyBackend comfy;
            comfy.setHost(host);
            QVERIFY(comfy.configured());
            QTRY_VERIFY_WITH_TIMEOUT(comfy.ready(), 5000);

            const QString mockUrl = QStringLiteral("http://127.0.0.1:%1").arg(mockComfy.serverPort());
            comfy.selectServer(mockUrl);
            QTRY_COMPARE_WITH_TIMEOUT(comfy.statusState(), QStringLiteral("connected"), 15000);
            QVERIFY(comfy.statusText().contains(QStringLiteral("0.3.68")));

            QVector<schema::NodeMetadata> comfyNodes;
            QString comfyErr;
            bool gotCatalog = false;
            comfy.loadCatalogTyped([&](QVector<schema::NodeMetadata> records, QString err) {
                comfyNodes = std::move(records);
                comfyErr = std::move(err);
                gotCatalog = true;
            });
            QTRY_VERIFY_WITH_TIMEOUT(gotCatalog, 15000);
            QVERIFY2(comfyErr.isEmpty(), qPrintable(comfyErr));
            QCOMPARE(comfyNodes.size(), 1);
            QCOMPARE(comfyNodes.first().node_type, QStringLiteral("comfy.KSampler"));

            QSignalSpy created(&comfy, &ComfyBackend::workflowCreated);
            QSignalSpy failed(&comfy, &ComfyBackend::errorOccurred);
            comfy.createWorkflow(QStringLiteral("personal:1"));
            QTRY_COMPARE_WITH_TIMEOUT(created.count(), 1, 5000);
            QVERIFY2(failed.isEmpty(), qPrintable(failed.isEmpty() ? QString() : failed.first().first().toString()));
            const QString comfyId = created.first().at(0).toString();
            auto loaded = std::move(host->documents()->load(documents::DocumentKind::Workflow, comfyId.toStdString())).wait();
            QVERIFY(loaded);
            const auto view = loaded.value().body.view();
            auto wf = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object();
            if (wf["workflow"].isObject()) { wf = wf["workflow"].toObject(); }
            QCOMPARE(wf["run_mode"].toString(), QStringLiteral("comfy"));
            QCOMPARE(wf["graph"].toObject()["nodes"].toArray().size(), 7);
            QCOMPARE(wf["graph"].toObject()["edges"].toArray().size(), 9);

            // --- H. WorkflowBrowser rename on non-open daemon workflow (F7) ---
            WorkflowBrowser browser;
            browser.setHost(host);
            QSignalSpy renamed(&browser, &WorkflowBrowser::renamed);
            browser.renameWorkflow(comfyId, QStringLiteral("Renamed Comfy"));
            QTRY_COMPARE_WITH_TIMEOUT(renamed.count(), 1, 5000);
            QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));

            // --- I. Workflow version history create/list/restore in daemon mode (F6) ---
            auto createReq = QJsonDocument(QJsonObject{{"id", comfyId}, {"name", "v1-snap"}}).toJson(QJsonDocument::Compact);
            auto createdVer = std::move(host->documents()->workflowVersions(
                documents::VersionCall::Create,
                Bytes(std::vector<std::byte>(reinterpret_cast<const std::byte *>(createReq.constData()),
                                             reinterpret_cast<const std::byte *>(createReq.constData()) + createReq.size())))).wait();
            QVERIFY2(createdVer, createdVer ? "" : createdVer.error().message.c_str());
            const auto cvView = createdVer.value().view();
            const auto cvObj = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(cvView.data()), qsizetype(cvView.size()))).object();
            QVERIFY(!cvObj["id"].toString().isEmpty());
            const int verNum = cvObj["version"].toInt();
            QVERIFY(verNum >= 1);

            auto listReq = QJsonDocument(QJsonObject{{"id", comfyId}}).toJson(QJsonDocument::Compact);
            auto listedVer = std::move(host->documents()->workflowVersions(
                documents::VersionCall::List,
                Bytes(std::vector<std::byte>(reinterpret_cast<const std::byte *>(listReq.constData()),
                                             reinterpret_cast<const std::byte *>(listReq.constData()) + listReq.size())))).wait();
            QVERIFY2(listedVer, listedVer ? "" : listedVer.error().message.c_str());
            const auto lvView = listedVer.value().view();
            const auto lvArr = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(lvView.data()), qsizetype(lvView.size()))).object()["versions"].toArray();
            QVERIFY(!lvArr.isEmpty());
            QVERIFY(lvArr.first().toObject()["graph"].isObject());

            auto restoreReq = QJsonDocument(QJsonObject{{"id", comfyId}, {"version", verNum}}).toJson(QJsonDocument::Compact);
            auto restored = std::move(host->documents()->workflowVersions(
                documents::VersionCall::Restore,
                Bytes(std::vector<std::byte>(reinterpret_cast<const std::byte *>(restoreReq.constData()),
                                             reinterpret_cast<const std::byte *>(restoreReq.constData()) + restoreReq.size())))).wait();
            QVERIFY2(restored, restored ? "" : restored.error().message.c_str());
            const auto rvView = restored.value().view();
            const auto rvObj = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(rvView.data()), qsizetype(rvView.size()))).object();
            QCOMPARE(rvObj["id"].toString(), comfyId);
            QVERIFY(rvObj["graph"].isObject());
            QVERIFY(!rvObj["updated_at"].toString().isEmpty());
        }

        // --- J. PackSetup (F16), SetupController (F26), AssetPicker upload+search (F5) ---
        {
            PackSetup packSetup;
            packSetup.setHost(host);
            QTRY_VERIFY_WITH_TIMEOUT(packSetup.secretsLoaded(), 5000);
            QVERIFY2(packSetup.error().isEmpty(), qPrintable(packSetup.error()));

            SetupController setup;
            setup.setHost(host);
            setup.browseTemplates();
            QTRY_COMPARE_WITH_TIMEOUT(setup.state(), QStringLiteral("templates"), 5000);
            QVERIFY(!setup.templates().isEmpty());

            QImage img(16, 16, QImage::Format_RGBA8888);
            img.fill(QColor(0x22, 0x88, 0xcc));
            const QString uploadPath = dir.filePath(QStringLiteral("upload-test.png"));
            QVERIFY(img.save(uploadPath, "PNG"));
            AssetPickerController picker;
            picker.setHost(host);
            QSignalSpy uploaded(&picker, &AssetPickerController::uploaded);
            QSignalSpy uploadFailed(&picker, &AssetPickerController::failed);
            picker.upload(QStringLiteral("k1"), QStringLiteral("image"), QUrl::fromLocalFile(uploadPath));
            QTRY_VERIFY_WITH_TIMEOUT(uploaded.count() == 1 || uploadFailed.count() > 0, 5000);
            QVERIFY2(uploadFailed.isEmpty(), qPrintable(uploadFailed.isEmpty() ? QString() : uploadFailed.first().at(1).toString()));

            QSignalSpy listed(&picker, &AssetPickerController::listed);
            picker.search(QStringLiteral("k2"), QStringLiteral("image"), QStringLiteral("upload-test"));
            QTRY_COMPARE_WITH_TIMEOUT(listed.count(), 1, 5000);
            QVERIFY(!listed.first().at(1).toList().isEmpty());
        }

        QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
    }

    void localRunnerDiscoversPackageAssetsDir() {
        QTemporaryDir customAssets;
        QTemporaryDir siblingRoot;
        QVERIFY(customAssets.isValid() && siblingRoot.isValid());
        const auto envGuard = qScopeGuard([] {
            qunsetenv("NODETOOL_PACKAGE_ASSETS_DIR");
            qunsetenv("NODETOOL_EXAMPLES_DIR");
        });

        // 1. Checkout discovery finds packages/base-nodes/nodetool/assets by default.
        qunsetenv("NODETOOL_PACKAGE_ASSETS_DIR");
        qunsetenv("NODETOOL_EXAMPLES_DIR");
        const auto discovered = nodetool::runs::local::findPackageAssetsDir();
        QVERIFY2(!discovered.empty(), "expected repo package assets directory");
        QVERIFY(std::filesystem::is_directory(discovered / "nodetool-base"));

        // 2. NODETOOL_EXAMPLES_DIR resolves sibling assets directory.
        QVERIFY(QDir(siblingRoot.path()).mkpath(QStringLiteral("examples/nodetool-base")));
        QVERIFY(QDir(siblingRoot.path()).mkpath(QStringLiteral("assets/nodetool-base")));
        qputenv("NODETOOL_EXAMPLES_DIR", siblingRoot.filePath(QStringLiteral("examples/nodetool-base")).toUtf8());
        const auto fromExamples = nodetool::runs::local::findPackageAssetsDir();
        QCOMPARE(std::filesystem::weakly_canonical(fromExamples),
                 std::filesystem::weakly_canonical(
                     std::filesystem::path(siblingRoot.filePath(QStringLiteral("assets")).toStdString())));

        // 3. NODETOOL_PACKAGE_ASSETS_DIR takes priority.
        qputenv("NODETOOL_PACKAGE_ASSETS_DIR", customAssets.path().toUtf8());
        const auto fromEnv = nodetool::runs::local::findPackageAssetsDir();
        QCOMPARE(std::filesystem::weakly_canonical(fromEnv),
                 std::filesystem::weakly_canonical(std::filesystem::path(customAssets.path().toStdString())));
    }
};

QTEST_MAIN(WorkflowSessionLocalTest)
#include "WorkflowSessionLocalTest.moc"
