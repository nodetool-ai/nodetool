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
#include "server/ComfyBackend.h"
#include "server/ProjectFolder.h"
#include "server/WorkflowSession.h"
#include "server/WorkflowVersions.h"

#include <ProjectFiles.h>
#include <RunTraceController.h>
#include <nodetool/secrets/secrets.h>

#include <QDir>
#include <QFile>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlEngine>
#include <QQuickImageResponse>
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

        // --- G. New Comfy workflow creation in daemon mode ---
        {
            ComfyBackend comfy;
            comfy.setHost(host);
            QVERIFY(comfy.configured());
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
        }

        QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
    }
};

QTEST_MAIN(WorkflowSessionLocalTest)
#include "WorkflowSessionLocalTest.moc"
