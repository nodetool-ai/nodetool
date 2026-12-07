#include "server/projectfolder/ProjectFolderState.h"
#include "model/TimelineJson.h"
#include "TestHttpServer.h"

#include "nodetool/account/project_lock.h"
#include "nodetool/account/storage.h"

#include <nodetool/host_files/files_fake.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QUndoStack>
#include <QUrlQuery>
#include <QtTest>

namespace {
QByteArray answer(const QJsonValue& data) {
    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson(QJsonDocument::Compact);
}
QByteArray failure(const QString& message) {
    return QJsonDocument(QJsonObject{{"error", QJsonObject{{"message", message},
        {"data", QJsonObject{{"code", "FORBIDDEN"}, {"httpStatus", 403}}}}}}).toJson(QJsonDocument::Compact);
}
QJsonObject project(const QString& id, const QString& path, bool accessible, bool personal = false) {
    return {{"id", id}, {"name", personal ? "Personal" : "Film"}, {"kind", "general"}, {"isPersonal", personal},
            {"archivedAt", QJsonValue::Null}, {"threadId", QJsonValue::Null},
            {"folder", QJsonObject{{"workspace_id", "ws-" + id}, {"path", path}, {"origin", "created"},
                                   {"is_accessible", accessible}, {"on_delete", "trash"}}},
            {"createdAt", "2026-01-01T00:00:00.000Z"}, {"updatedAt", "2026-01-01T00:00:00.000Z"}};
}
QJsonObject timelineFile(const QString& state, const QJsonValue& error = QJsonValue::Null) {
    return {{"path", "Timelines/Opening.timeline.json"}, {"state", state}, {"error", error}};
}
QString inputId(const QUrl& url) {
    const auto input = QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded);
    return QJsonDocument::fromJson(input.toUtf8()).object().value("id").toString();
}
// A server with one project folder and the open timeline's file.
struct Fixture {
    TestHttpServer http;
    QTemporaryDir folder;
    QJsonArray projects;
    QJsonObject file = timelineFile("ok");
    QStringList documentsAsked;
    QByteArray postAnswer;
    QList<QPair<QByteArray, QJsonObject>> posts;
    Fixture() {
        projects = {project("p1", folder.path(), true), project("personal:1", folder.path(), true, true)};
        http.setJson([this](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/projects.list") { return answer(projects); }
            if (path == "/trpc/projects.documents") {
                documentsAsked << inputId(url);
                return answer(QJsonArray{
                    QJsonObject{{"type", "workflow"}, {"ref", "seq"}, {"name", "Other"}, {"updatedAt", "x"}},
                    QJsonObject{{"type", "timeline"}, {"ref", "seq"}, {"name", "Opening"}, {"updatedAt", "x"}, {"file", file}}});
            }
            return QByteArray();
        });
        http.setPost([this](const QByteArray& path, const QByteArray& body) {
            posts.append({path, QJsonDocument::fromJson(body).object()});
            return postAnswer;
        });
    }
    int lists() const { return http.countRequests("GET", "/trpc/projects.list"); }
};
std::unique_ptr<TimelineModel> timelineIn(const QString& projectId) {
    QJsonObject raw{{"id", "seq"}, {"name", "Opening"}, {"fps", 30}, {"width", 1920}, {"height", 1080},
                    {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}};
    if (!projectId.isNull()) { raw.insert("projectId", projectId); }
    auto model = std::make_unique<TimelineModel>();
    model->setTimeline(*nt::parseTimeline(raw).timeline);
    return model;
}
}  // namespace

class TestProjectFolder : public QObject {
    Q_OBJECT
private slots:
    void folderAndFileState_data() {
        QTest::addColumn<QString>("state");
        QTest::addColumn<QString>("error");
        QTest::newRow("ok") << "ok" << "";
        QTest::newRow("invalid") << "invalid" << "\"document\" must be an object";
        QTest::newRow("missing") << "missing" << "";
    }
    void folderAndFileState() {
        QFETCH(QString, state);
        QFETCH(QString, error);
        Fixture server;
        server.file = timelineFile(state, error.isEmpty() ? QJsonValue::Null : QJsonValue(error));
        const auto model = timelineIn("p1");
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        QTest::qWait(50);
        QCOMPARE(server.lists(), 0);  // nothing is asked before the view does
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QVERIFY(folder.error().isEmpty());
        QCOMPARE(folder.projectId(), QString("p1"));
        QCOMPARE(folder.projectName(), QString("Film"));
        QVERIFY(folder.hasFolder());
        QCOMPARE(folder.folderPath(), server.folder.path());
        QVERIFY(folder.folderAccessible());
        QVERIFY(folder.canReveal());
        QCOMPARE(folder.workspaceId(), QString("ws-p1"));
        QCOMPARE(server.documentsAsked, QStringList{"p1"});
        QCOMPARE(folder.fileState(), state);
        QCOMPARE(folder.filePath(), QString("Timelines/Opening.timeline.json"));
        QCOMPARE(folder.fileError(), error);
        // An edit asks nothing again. A move to another project does.
        model->addMarker(10, "edit");
        QTest::qWait(50);
        QCOMPARE(server.lists(), 1);
        model->setProjectId("personal:1");
        QTRY_COMPARE(server.lists(), 2);
        QTRY_COMPARE(folder.projectId(), QString("personal:1"));
    }
    // WP2.13, AC25: another computer's app holds the project, so the
    // timeline opens read-only until the person takes the lock over.
    void heldProjectOpensReadOnly() {
        namespace acc = nodetool::account;
        Fixture server;
        const auto folderPath = std::filesystem::path(server.folder.path().toStdU16String());
        acc::writeFileAtomically(acc::projectLockPath(folderPath),
                                 acc::serializeProjectLock({"node-editor", 4242, "laptop", "1.0", "p1"}));
        const auto model = timelineIn("p1");
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QCOMPARE(folder.lock()->state(), QString("heldElsewhere"));
        QCOMPARE(folder.lock()->holderHost(), QString("laptop"));
        QVERIFY(model->readOnly());
        QVERIFY(model->addMarker(10, "edit").isEmpty());
        folder.lock()->takeOver();
        QCOMPARE(folder.lock()->state(), QString("writing"));
        QVERIFY(!model->readOnly());
        const auto bytes = acc::readWholeFile(acc::projectLockPath(folderPath));
        QVERIFY(bytes.has_value());
        QCOMPARE(QString::fromStdString(acc::parseProjectLock(*bytes)->app), QString("timeline"));
    }
    // A lock left by a process that is gone is replaced, and the timeline
    // stays editable. Closing the editor gives the lock back.
    void staleLockIsReplaced() {
        namespace acc = nodetool::account;
        Fixture server;
        const auto folderPath = std::filesystem::path(server.folder.path().toStdU16String());
        acc::writeFileAtomically(acc::projectLockPath(folderPath),
                                 acc::serializeProjectLock({"node-editor", 0, acc::currentHostName(), "gone", "p1"}));
        const auto model = timelineIn("p1");
        {
            ProjectFolderState folder;
            folder.setTarget({server.http.base(), {}, "seq", {}, {}});
            folder.setTimeline(model.get());
            folder.refresh();
            QTRY_VERIFY(folder.loaded());
            QCOMPARE(folder.lock()->state(), QString("writing"));
            QVERIFY(!model->readOnly());
        }
        QVERIFY(!std::filesystem::exists(acc::projectLockPath(folderPath)));
    }
    void looseTimelineIsInPersonal() {
        Fixture server;
        const auto model = timelineIn(QString());
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QCOMPARE(folder.projectId(), QString("personal:1"));
        QCOMPARE(server.documentsAsked, QStringList{"personal:1"});
    }
    // A Local host answers from the daemon's rows: a loose database timeline
    // is in Personal, with its folder, and no call blocks or makes a thread.
    void localHostGivesThePersonalFolder() {
        QTemporaryDir personal;
        QVERIFY(personal.isValid());
        auto files = std::make_shared<nodetool::files::FakeFiles>();
        files->setUnsupported({"documentFile", "documentByFile", "relocate", "restoreDocumentFile", "move", "upload"});
        files->setFolder("", {"personal:1", "Personal", "w1", personal.path().toStdString(), true});
        const auto model = timelineIn(QString());
        ProjectFolderState folder;
        folder.setFiles(files);
        folder.setTimeline(model.get());
        folder.refresh();
        QVERIFY(folder.busy());  // the answer arrives through the event loop
        QTRY_VERIFY(folder.loaded());
        QVERIFY(!folder.busy());
        QVERIFY(folder.error().isEmpty());
        QCOMPARE(folder.projectId(), QString("personal:1"));
        QCOMPARE(folder.projectName(), QString("Personal"));
        QVERIFY(folder.hasFolder());
        QVERIFY(!folder.isLocalFolder());
        QCOMPARE(folder.workspaceId(), QString("w1"));
        QCOMPARE(folder.folderPath(), personal.path());
        QVERIFY(folder.folderAccessible());
        QVERIFY(folder.canReveal());
        QVERIFY(folder.fileState().isEmpty());  // the Local group has no document files
        QVERIFY(!folder.configured());          // no server: no project switch, no transfer
        QCOMPARE(files->calls(), std::vector<std::string>{"folder"});
        // Locate and Restore need the server.
        folder.locate(QUrl::fromLocalFile(personal.path()));
        folder.restoreFile();
        QVERIFY(!folder.busy());
        QCOMPARE(files->calls().size(), std::size_t{1});
        // A failed folder call names the error and keeps the last state.
        files->failNext("folder", {nodetool::Errc::Offline, "the NodeTool daemon is not connected", {}});
        model->setProjectId("p9");
        QTRY_COMPARE(folder.error(), QString("the NodeTool daemon is not connected"));
        QCOMPARE(folder.projectId(), QString("personal:1"));
    }
    // File > Publish to Cloud and Synchronize need a project folder on this
    // launch's bundled server: not Personal, not another server.
    void transferNeedsAProjectOnTheBundledServer() {
        const QString id("fedcba9876543210fedcba9876543210");
        Fixture server;
        server.projects.append(project(id, server.folder.path(), true));
        const auto model = timelineIn(id);
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), "fixture-token", "seq", {}, {}});
        folder.setTimeline(model.get());
        qputenv("NT_BUNDLED_SERVER_USERS", server.folder.path().toUtf8());
        qputenv("NT_BUNDLED_SERVER_URL", server.http.base().toString().toUtf8());
        QVERIFY(!folder.canTransfer());  // nothing is known before the refresh
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QCOMPARE(folder.projectId(), id);
        QVERIFY(folder.canTransfer());
        QCOMPARE(folder.serverUrl(), server.http.base());
        QCOMPARE(folder.serverToken(), QString("fixture-token"));
        QCOMPARE(folder.bundledServerUrl(), server.http.base());
        // Another server is not this launch's own.
        qputenv("NT_BUNDLED_SERVER_URL", "http://127.0.0.1:1");
        QVERIFY(!folder.canTransfer());
        qunsetenv("NT_BUNDLED_SERVER_URL");
        qunsetenv("NT_BUNDLED_SERVER_USERS");
        QVERIFY(!folder.canTransfer());
        qputenv("NT_BUNDLED_SERVER_USERS", server.folder.path().toUtf8());
        qputenv("NT_BUNDLED_SERVER_URL", server.http.base().toString().toUtf8());
        // Personal has no generated id to link.
        model->setProjectId("personal:1");
        QTRY_COMPARE(folder.projectId(), QString("personal:1"));
        QVERIFY(!folder.canTransfer());
        qunsetenv("NT_BUNDLED_SERVER_URL");
        qunsetenv("NT_BUNDLED_SERVER_USERS");
    }
    void folderNotFoundAndLocate() {
        Fixture server;
        const QString away = server.folder.filePath("moved-away");
        server.projects = {project("p1", away, false)};
        const auto model = timelineIn("p1");
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QVERIFY(!folder.folderAccessible());
        QVERIFY2(!folder.canReveal(), "a folder that is not on this machine cannot be shown");
        QVERIFY(!folder.reveal());
        // A refused Locate shows the server's reason and keeps the state.
        server.postAnswer = failure("Opening a folder is available on local installs only");
        folder.locate(QUrl::fromLocalFile(server.folder.path()));
        QTRY_VERIFY(!folder.locateError().isEmpty());
        QCOMPARE(folder.locateError(), QString("Could not locate the folder: Opening a folder is available on local installs only"));
        QVERIFY(folder.error().isEmpty());
        QVERIFY(!folder.folderAccessible());
        QCOMPARE(server.posts.size(), 1);
        QCOMPARE(server.posts[0].first, QByteArray("/trpc/projects.relocate"));
        QCOMPARE(server.posts[0].second, (QJsonObject{{"project_id", "p1"}, {"path", server.folder.path()}}));
        // An accepted one takes the new place and refreshes the file state.
        const auto lists = server.lists();
        server.projects = {project("p1", server.folder.path(), true)};
        server.postAnswer = answer(server.projects[0]);
        folder.locate(QUrl::fromLocalFile(server.folder.path()));
        QTRY_COMPARE(server.lists(), lists + 1);
        QTRY_VERIFY(!folder.busy());
        QVERIFY(folder.locateError().isEmpty());
        QVERIFY(folder.folderAccessible());
        QVERIFY(folder.canReveal());
    }
    void restoreMissingFile() {
        Fixture server;
        server.file = timelineFile("missing");
        const auto model = timelineIn("p1");
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        folder.refresh();
        QTRY_COMPARE(folder.fileState(), QString("missing"));
        server.postAnswer = failure("The project folder is not available");
        folder.restoreFile();
        QTRY_COMPARE(folder.restoreError(), QString("The file was not restored: The project folder is not available"));
        QCOMPARE(folder.fileState(), QString("missing"));
        QCOMPARE(server.posts.last().second, (QJsonObject{{"type", "timeline"}, {"ref", "seq"}}));
        server.postAnswer = answer(QJsonObject{{"type", "timeline"}, {"ref", "seq"}, {"name", "Opening"},
                                               {"updatedAt", "x"}, {"file", timelineFile("ok")}});
        folder.restoreFile();
        QTRY_COMPARE(folder.fileState(), QString("ok"));
        QVERIFY(folder.restoreError().isEmpty());
    }
    void documentFilePushRefreshes() {
        Fixture server;
        const auto model = timelineIn("p1");
        QTemporaryDir cache;
        QUndoStack undo;
        nt::server::AutosaveController save(nt::server::AssetCacheRoot(cache.path()), {server.http.base(), {}, "seq", cache.path(), {}}, &undo,
                                            [&] { return model->root(); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        folder.setAutosave(&save);
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QCOMPARE(server.lists(), 1);
        server.file = timelineFile("invalid", "bad JSON");
        emit save.documentFileChanged(QJsonObject{{"id", "other"}, {"type", "timeline"}});
        QTest::qWait(50);
        QCOMPARE(server.lists(), 1);
        emit save.documentFileChanged(QJsonObject{{"id", "seq"}, {"type", "timeline"}, {"file_error", "bad JSON"}});
        // Pushes while a refresh runs fold into one more.
        emit save.documentFileChanged(QJsonObject{{"id", "seq"}, {"type", "timeline"}});
        emit save.documentFileChanged(QJsonObject{{"id", "seq"}, {"type", "timeline"}});
        QTRY_COMPARE(folder.fileState(), QString("invalid"));
        QTRY_VERIFY(!folder.busy());
        QCOMPARE(folder.fileError(), QString("bad JSON"));
        QCOMPARE(server.lists(), 3);
    }
    void archivedProjectResolvesFolder() {
        Fixture server;
        const QJsonArray archived{project("arch1", server.folder.path(), true)};
        auto archRow = archived.first().toObject();
        archRow.insert("name", "Archived Film");
        server.projects = {project("personal:1", server.folder.path(), true, true)};
        server.http.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/projects.list") { return answer(server.projects); }
            if (path == "/trpc/projects.archived") { return answer(QJsonArray{archRow}); }
            if (path == "/trpc/projects.documents") {
                server.documentsAsked << inputId(url);
                return answer(QJsonArray{});
            }
            return QByteArray();
        });
        const auto model = timelineIn("arch1");
        ProjectFolderState folder;
        folder.setTarget({server.http.base(), {}, "seq", {}, {}});
        folder.setTimeline(model.get());
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QVERIFY(folder.error().isEmpty());
        QCOMPARE(folder.projectId(), QString("arch1"));
        QCOMPARE(folder.projectName(), QString("Archived Film"));
        QVERIFY(folder.hasFolder());
        QVERIFY(!folder.isLocalFolder());
        QCOMPARE(folder.workspaceId(), QString("ws-arch1"));
        QCOMPARE(server.documentsAsked, QStringList{"arch1"});
    }
    void localFileFindsEnclosingProjectFolderAndIgnoresUnrelatedFixture() {
        QTemporaryDir temp;
        QVERIFY(temp.isValid());
        QDir base(temp.path());
        QVERIFY(base.mkpath("myproj/.nodetool"));
        QVERIFY(base.mkpath("myproj/Timelines"));
        QVERIFY(base.mkpath("standalone"));
        {
            QFile meta(base.filePath("myproj/.nodetool/project.json"));
            QVERIFY(meta.open(QIODevice::WriteOnly));
            meta.write(R"({"format":"nodetool.project","version":1,"id":"local-proj-1","name":"Local Doc"})");
        }
        const QByteArray timelineJson = R"({"format":"nodetool.timeline","version":1,"id":"t1","fps":30,"width":640,"height":360,"document":{"tracks":[],"clips":[]}})";
        const QString inProjectPath = base.filePath("myproj/Timelines/cut.timeline.json");
        {
            QFile f(inProjectPath);
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write(timelineJson);
        }
        const QString standalonePath = base.filePath("standalone/loose.timeline.json");
        {
            QFile f(standalonePath);
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write(timelineJson);
        }

        const auto loaded = nt::loadTimelineFile(inProjectPath);
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        QCOMPARE(loaded.timeline->sourcePath, QFileInfo(inProjectPath).absoluteFilePath());

        TimelineModel model;
        model.setTimeline(*loaded.timeline);
        QCOMPARE(model.sourcePath(), QFileInfo(inProjectPath).absoluteFilePath());
        model.addMarker(100, "keep-source");
        QCOMPARE(model.sourcePath(), QFileInfo(inProjectPath).absoluteFilePath());

        ProjectFolderState folder;
        QVERIFY(!folder.configured());
        folder.setTimeline(&model);
        folder.refresh();
        QVERIFY(folder.loaded());
        QVERIFY(folder.isLocalFolder());
        QVERIFY(folder.hasFolder());
        QCOMPARE(folder.projectId(), QString("local-proj-1"));
        QCOMPARE(folder.projectName(), QString("Local Doc"));
        QCOMPARE(folder.folderPath(), QFileInfo(base.filePath("myproj")).canonicalFilePath());
        QVERIFY(folder.folderAccessible());
        QVERIFY(folder.canReveal());
        QVERIFY(!folder.canTransfer());

        // Switching to a local file outside any project folder clears the state.
        const auto standalone = nt::loadTimelineFile(standalonePath);
        QVERIFY2(standalone.timeline.has_value(), qPrintable(standalone.error));
        model.setTimeline(*standalone.timeline);
        QVERIFY(!folder.loaded());
        QVERIFY(!folder.isLocalFolder());
        QVERIFY(!folder.hasFolder());
        QVERIFY(folder.projectId().isEmpty());
        QVERIFY(folder.projectName().isEmpty());
    }
    // A timeline file inside a project folder takes the project lock with no
    // server, the same as a server project with a folder on this computer.
    void localFileTakesTheProjectLock() {
        namespace acc = nodetool::account;
        QTemporaryDir temp;
        QVERIFY(temp.isValid());
        QDir base(temp.path());
        QVERIFY(base.mkpath("myproj/.nodetool"));
        QVERIFY(base.mkpath("standalone"));
        {
            QFile meta(base.filePath("myproj/.nodetool/project.json"));
            QVERIFY(meta.open(QIODevice::WriteOnly));
            meta.write(R"({"format":"nodetool.project","version":1,"id":"local-proj-1","name":"Local Doc"})");
        }
        const QByteArray timelineJson = R"({"format":"nodetool.timeline","version":1,"id":"t1","fps":30,"width":640,"height":360,"document":{"tracks":[],"clips":[]}})";
        for (const auto* name : {"myproj/cut.timeline.json", "standalone/loose.timeline.json"}) {
            QFile f(base.filePath(name));
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write(timelineJson);
        }
        const auto folderPath = std::filesystem::path(QFileInfo(base.filePath("myproj")).canonicalFilePath().toStdU16String());
        acc::writeFileAtomically(acc::projectLockPath(folderPath),
                                 acc::serializeProjectLock({"node-editor", 4242, "laptop", "1.0", "local-proj-1"}));

        const auto inProject = nt::loadTimelineFile(base.filePath("myproj/cut.timeline.json"));
        QVERIFY2(inProject.timeline.has_value(), qPrintable(inProject.error));
        TimelineModel model;
        model.setTimeline(*inProject.timeline);
        ProjectFolderState folder;
        folder.setTimeline(&model);
        folder.refresh();
        QVERIFY(folder.isLocalFolder());
        QCOMPARE(folder.lock()->state(), QString("heldElsewhere"));
        QVERIFY(model.readOnly());

        // A file outside any project folder leaves the lock and is editable.
        const auto standalone = nt::loadTimelineFile(base.filePath("standalone/loose.timeline.json"));
        QVERIFY2(standalone.timeline.has_value(), qPrintable(standalone.error));
        model.setTimeline(*standalone.timeline);
        QCOMPARE(folder.lock()->state(), QString());
        QVERIFY(!model.readOnly());
    }
};

QTEST_MAIN(TestProjectFolder)
#include "tst_projectfolder.moc"
