// The Files dock in the production timeline editor: it registers in the left
// slot, shows the shared FilesPanel without its own close button, and follows
// the editor's project folder.
#include "projectfiles/TimelineProjectFiles.h"
#include "assets/AssetBrowser.h"
#include "assets/AssetClip.h"
#include "assets/AssetDrop.h"
#include "ProjectFiles.h"
#include "server/ServerSource.h"
#include "server/TimelineList/TimelineSession.h"
#include "server/projectfolder/ProjectFolderState.h"
#include "model/TimelineJson.h"
#include "wiring/WiringFixture.h"
#include "aiassist/CandidatePreview.h"
#include "TestHttpServer.h"

#include <nodetool/host_files/files_fake.h>

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMutex>
#include <QMutexLocker>
#include <QQmlComponent>
#include <QQmlContext>
#include <QScopeGuard>
#include <QTemporaryDir>
#include <QUrlQuery>
#include <QtEndian>

class TestProjectFiles : public WiringFixture {
    Q_OBJECT
    // Shows the Files tab in its left group. The dock places a registered left
    // panel there, so the reveal needs no layout of its own.
    static void reveal(DockLayoutStore* dock) {
        dock->dispatch({{"type", "reveal"}, {"panelId", "files"}});  // false when the layout already shows it
        QCoreApplication::processEvents();
        const auto layout = dock->layout();
        QVERIFY(!layout.value("hidden").toStringList().contains("files"));
        bool active = false;
        for (const auto& group : layout.value("regions").toMap().value("left").toList()) {
            active = active || group.toMap().value("activePanelId").toString() == "files";
        }
        QVERIFY(active);
    }
    void clickItem(QQuickItem* target) {
        QVERIFY(target);
        QList<QQuickItem*> ancestors;
        for (auto* p = target; p; p = p->parentItem()) { ancestors.prepend(p); }
        for (auto* p : ancestors) { p->ensurePolished(); }
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier,
                          target->mapToScene({target->width() / 2, target->height() / 2}).toPoint());
    }
private slots:
    void init() { open(); }
    void cleanup() { view.reset(); }
    void theFilesDockOpensFromTheLeftSlot() {
        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        auto* host = item("projectFilesDock");
        QVERIFY(host);
        QTRY_VERIFY(host->isVisible());
        QVERIFY(host->width() > 0 && host->height() > 0);
        QVERIFY(item("files-header"));
        // The dock tab closes the panel, so the panel has no close button.
        auto* close = item("files-close");
        QVERIFY(close);
        QVERIFY(!close->isVisible());
        // A local timeline has no project folder.
        QTRY_VERIFY(item("files-no-folder") && item("files-no-folder")->isVisible());
        QVERIFY(!item("files-refresh")->isVisible());
    }
    void theDockFollowsTheEditorsProjectFolder() {
        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        // The dock host owns the panel, so it is found under the panel item.
        auto* source = item("projectFilesDock")->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        QTRY_VERIFY(source->folder());
        QCOMPARE(source->folder(), view->rootObject()->property("projectFolder").value<ProjectFolderState*>());
        QVERIFY(!source->model().hasFolder());
    }
    void theDockGivesThePanelThePreviewPlayer() {
        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        QQuickItem* panel = nullptr;
        for (auto* child : item("projectFilesDock")->childItems()) {
            if (child->property("previewDelegate").isValid()) { panel = child; }
        }
        QVERIFY(panel);
        QVERIFY(panel->property("previewDelegate").value<QObject*>());
        QCOMPARE(panel->property("previewDelegateKinds").toStringList(), (QStringList{"video", "audio"}));
    }
    // The preview plays a project folder file through the timeline decoder.
    void aReviewPlaysALocalFile() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        // One second of 16-bit mono silence at 8 kHz.
        const int rate = 8000, samples = rate;
        QByteArray wav("RIFF");
        const auto u32 = [&wav](quint32 v) { char b[4]; qToLittleEndian(v, b); wav.append(b, 4); };
        const auto u16 = [&wav](quint16 v) { char b[2]; qToLittleEndian(v, b); wav.append(b, 2); };
        u32(36 + samples * 2); wav.append("WAVEfmt "); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16);
        wav.append("data"); u32(samples * 2); wav.append(QByteArray(samples * 2, '\0'));
        QFile file(dir.filePath("tone.wav"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(wav);
        file.close();
        CandidatePreview review(m_testCache.root());
        review.setTimeline(view->rootObject()->property("timeline").value<TimelineModel*>());
        QVERIFY(review.timeline());
        QVERIFY(!review.previewFile(dir.filePath("missing.wav"), "audio"));
        QVERIFY(review.previewFile(file.fileName(), "audio"));
        QTRY_VERIFY2_WITH_TIMEOUT(review.ready() || !review.error().isEmpty(), "no result", 10000);
        QVERIFY2(review.ready(), qPrintable(review.error()));
        QVERIFY(review.previewClock()->durationMs() > 900);
        review.close();
    }
    // Selecting a local file in FilesDock's previewDelegate must settle ready
    // without re-triggering load() via CandidatePreview::timelineChanged.
    void theDockPreviewDelegateLoadsALocalFileWithoutLooping() {
        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* host = item("projectFilesDock");
        QTRY_VERIFY(host->property("editor").value<QObject*>());
        QQuickItem* panel = nullptr;
        for (auto* child : host->childItems()) {
            if (child->property("previewDelegate").isValid()) { panel = child; }
        }
        QVERIFY(panel);
        auto* delegate = qobject_cast<QQmlComponent*>(panel->property("previewDelegate").value<QObject*>());
        QVERIFY(delegate);
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const int rate = 8000, samples = rate;
        QByteArray wav("RIFF");
        const auto u32 = [&wav](quint32 v) { char b[4]; qToLittleEndian(v, b); wav.append(b, 4); };
        const auto u16 = [&wav](quint16 v) { char b[2]; qToLittleEndian(v, b); wav.append(b, 2); };
        u32(36 + samples * 2); wav.append("WAVEfmt "); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16);
        wav.append("data"); u32(samples * 2); wav.append(QByteArray(samples * 2, '\0'));
        QFile file(dir.filePath("01a-Caf\xC3\xA9-(LTX-2.3).wav"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(wav);
        file.close();
        std::unique_ptr<QObject> instance(delegate->create(delegate->creationContext()));
        QVERIFY2(instance, qPrintable(delegate->errorString()));
        auto* review = instance->findChild<CandidatePreview*>("files-preview-review");
        QVERIFY(review);
        QTRY_VERIFY(review->timeline());
        QSignalSpy timelineChanges(review, &CandidatePreview::timelineChanged);
        instance->setProperty("source", QUrl::fromLocalFile(file.fileName()));
        instance->setProperty("kind", QStringLiteral("audio"));
        QTRY_VERIFY2_WITH_TIMEOUT(review->ready() && !review->busy(), qPrintable(review->error()), 10000);
        QVERIFY(review->error().isEmpty());
        QVERIFY(review->previewClock()->durationMs() > 900);
        QCOMPARE(timelineChanges.count(), 0);
        review->close();
    }
    void localProjectTimelineShowsOnlyItsProjectFolder() {
        QTemporaryDir parentDir;
        QVERIFY(parentDir.isValid());
        QDir root(parentDir.path());
        QVERIFY(root.mkpath("myproj/.nodetool"));
        QVERIFY(root.mkpath("myproj/Timelines"));
        QVERIFY(root.mkpath("myproj/nested/.nodetool"));
        const auto writeFile = [&](const QString& rel, const QByteArray& bytes) {
            QFile f(root.filePath(rel));
            QVERIFY(f.open(QIODevice::WriteOnly));
            QCOMPARE(f.write(bytes), bytes.size());
        };
        writeFile("sibling.txt", "outside");
        writeFile("myproj/.nodetool/project.json",
                  R"({"format":"nodetool.project","version":1,"id":"local-p1","name":"Short Film"})");
        writeFile("myproj/notes.md", "# shot notes\n");
        writeFile("myproj/nested/.nodetool/project.json",
                  R"({"format":"nodetool.project","version":1,"id":"nested-p2","name":"Other"})");
        writeFile("myproj/nested/other.txt", "nested");
        writeFile("myproj/Timelines/edit.timeline.json",
                  R"({"format":"nodetool.timeline","version":1,"id":"t-local","fps":30,"width":640,"height":360,"document":{"tracks":[],"clips":[]}})");

        auto* model = view->rootObject()->property("timeline").value<TimelineModel*>();
        QVERIFY(model);
        const auto loaded = nt::loadTimelineFile(root.filePath("myproj/Timelines/edit.timeline.json"));
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        model->setTimeline(*loaded.timeline);

        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* filesDock = item("projectFilesDock");
        auto* source = filesDock->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        auto* folder = view->rootObject()->property("projectFolder").value<ProjectFolderState*>();
        QVERIFY(folder);
        QTRY_VERIFY(folder->isLocalFolder());
        QCOMPARE(folder->projectName(), QString("Short Film"));

        // DocumentBar shows the local project badge.
        auto* badge = item("documentProjectButton");
        QVERIFY(badge);
        QTRY_VERIFY(badge->isVisible());
        QCOMPARE(badge->property("text").toString(), QString("Short Film"));
        QCOMPARE(badge->property("trailingIconName").toString(), QString());

        // FilesPanel header and notice match the local project, and only its folder entries appear.
        QTRY_COMPARE(named(filesDock, "files-header")->property("text").toString(), QString("Files · Short Film"));
        QVERIFY(named(filesDock, "files-header-reveal")->isVisible());
        QTRY_VERIFY(named(filesDock, "project-folder-path") && named(filesDock, "project-folder-path")->isVisible());
        QCOMPARE(named(filesDock, "project-folder-path")->property("text").toString(),
                 QFileInfo(root.filePath("myproj")).canonicalFilePath());
        QVERIFY(!named(filesDock, "project-folder-reveal")->isVisible());
        QTRY_COMPARE(source->model().rowCount(), 2);
        QStringList listed;
        for (int i = 0; i < source->model().rowCount(); ++i) {
            listed.append(source->model().index(i).data(nodetool::files::ProjectFiles::NameRole).toString());
        }
        QCOMPARE(listed, (QStringList{"Timelines", "notes.md"}));
    }
    void inaccessibleFolderShowsNoticeWithoutListingWorkspace() {
        TestHttpServer server;
        server.setJson([](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/projects.list") {
                const QJsonObject project{
                    {"id", "p1"}, {"name", "Remote Cut"}, {"kind", "general"}, {"isPersonal", false},
                    {"folder", QJsonObject{{"workspace_id", "ws-p1"}, {"path", "/definitely-missing/folder"},
                                           {"origin", "created"}, {"is_accessible", false}, {"on_delete", "trash"}}}};
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonArray{project}}}}})
                    .toJson(QJsonDocument::Compact);
            }
            if (path == "/trpc/projects.documents") {
                return QByteArray(R"({"result":{"data":[]}})");
            }
            return QByteArray(R"({"result":{"data":[]}})");
        });

        auto* model = view->rootObject()->property("timeline").value<TimelineModel*>();
        QVERIFY(model);
        auto parsed = nt::parseTimeline(QJsonObject{{"id", "seq"}, {"projectId", "p1"}, {"name", "Cut"},
            {"fps", 30}, {"width", 640}, {"height", 360}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}});
        QVERIFY(parsed.timeline.has_value());
        model->setTimeline(*parsed.timeline);

        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* filesDock = item("projectFilesDock");
        auto* source = filesDock->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        auto* folder = view->rootObject()->property("projectFolder").value<ProjectFolderState*>();
        QVERIFY(folder);
        folder->setTarget({server.base(), {}, "seq", {}, {}});
        folder->refresh();
        // While ProjectFolderState is resolving projects.list, Files shows a spinner instead of "No project folder".
        QVERIFY(source->model().folderResolving());
        QVERIFY(source->model().loading());
        QVERIFY(named(filesDock, "files-loading")->isVisible());
        QVERIFY(!named(filesDock, "files-no-folder")->isVisible());
        QTRY_VERIFY(folder->loaded());

        QTRY_COMPARE(named(filesDock, "files-header")->property("text").toString(), QString("Files · Remote Cut"));
        QTRY_VERIFY(named(filesDock, "project-folder-missing") && named(filesDock, "project-folder-missing")->isVisible());
        QVERIFY(!named(filesDock, "files-no-folder")->isVisible());
        QVERIFY(!named(filesDock, "files-error")->isVisible());
        QTRY_VERIFY(!source->model().hasFolder());
        QCOMPARE(server.countRequests("GET", "/trpc/workspace.listFiles"), 0);
    }
    // A Local host: the daemon's Personal folder and its files, with no server.
    void aLocalHostListsThePersonalFolder() {
        QTemporaryDir personal;
        QVERIFY(personal.isValid());
        auto group = std::make_shared<nodetool::files::FakeFiles>();
        group->setUnsupported({"documentFile", "documentByFile", "relocate", "restoreDocumentFile", "move", "upload"});
        group->setFolder("", {"personal:1", "Personal", "w1", personal.path().toStdString(), true});
        group->setListing("w1", ".", {{"Timelines", "Timelines", 0, true, "1970-01-01T00:00:00.000Z"},
                                      {"notes.md", "notes.md", 5, false, "2026-12-07T00:00:00.000Z"}});

        auto* model = view->rootObject()->property("timeline").value<TimelineModel*>();
        QVERIFY(model);
        auto parsed = nt::parseTimeline(QJsonObject{{"id", "seq"}, {"name", "Cut"}, {"fps", 30}, {"width", 640},
            {"height", 360}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}});
        if (!parsed.timeline) { QFAIL("the timeline parses"); }
        model->setTimeline(*parsed.timeline);

        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* filesDock = item("projectFilesDock");
        auto* source = filesDock->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        auto* folder = view->rootObject()->property("projectFolder").value<ProjectFolderState*>();
        QVERIFY(folder);
        folder->setFiles(group);
        folder->refresh();
        QTRY_VERIFY(folder->loaded());
        QCOMPARE(folder->projectId(), QString("personal:1"));
        QCOMPARE(folder->folderPath(), personal.path());
        QTRY_COMPARE(source->model().rowCount(), 2);
        QCOMPARE(source->model().workspaceId(), QString("w1"));
        QVERIFY(!named(filesDock, "files-no-folder")->isVisible());
        QTRY_COMPARE(named(filesDock, "files-header")->property("text").toString(), QString("Files · Personal"));
        // The Local group has no move or upload, so the tree offers neither.
        QVERIFY(!source->model().moveEntry("notes.md", "Timelines"));
        QCOMPARE(source->model().copyIn({QUrl::fromLocalFile(personal.filePath("x"))}, "."), 0);
        const auto calls = group->calls();
        QCOMPARE(QString::fromStdString(calls.front()), QString("folder"));
        QVERIFY(std::find(calls.begin(), calls.end(), "list w1 .") != calls.end());
    }
    void clickingServerTimelineFileOpensItInPlace() {
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());
        const auto savedPrefs = qgetenv("NODETOOL_TIMELINE_PREFERENCES");
        const auto hadPrefs = qEnvironmentVariableIsSet("NODETOOL_TIMELINE_PREFERENCES");
        qputenv("NODETOOL_TIMELINE_PREFERENCES", tempDir.filePath("prefs.ini").toUtf8());
        const auto restoreEnv = qScopeGuard([savedPrefs, hadPrefs] {
            nt::server::clearActiveServerTarget();
            if (hadPrefs) { qputenv("NODETOOL_TIMELINE_PREFERENCES", savedPrefs); }
            else { qunsetenv("NODETOOL_TIMELINE_PREFERENCES"); }
        });

        QMutex mutex;
        QString lookupPath;
        QString flushedId;
        int flushedWidth = 0;

        TestHttpServer server;
        server.setJson([&](const QByteArray& path, const QUrl& url) -> QByteArray {
            const auto rawInput = QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8();
            const auto input = QJsonDocument::fromJson(rawInput).object();
            if (path == "/trpc/projects.list") {
                const QJsonObject project{
                    {"id", "p1"}, {"name", "Alpha"}, {"kind", "general"}, {"isPersonal", false},
                    {"folder", QJsonObject{{"workspace_id", "ws-p1"}, {"path", tempDir.path()},
                                           {"origin", "created"}, {"is_accessible", true}, {"on_delete", "trash"}}}};
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonArray{project}}}}})
                    .toJson(QJsonDocument::Compact);
            }
            if (path == "/trpc/projects.documents") {
                return R"({"result":{"data":[]}})";
            }
            if (path == "/trpc/workspace.listFiles") {
                const QJsonArray entries{
                    QJsonObject{{"name", "Second.timeline.json"}, {"path", "Second.timeline.json"}, {"is_dir", false}, {"size", 120}},
                    QJsonObject{{"name", "Stray.timeline.json"}, {"path", "Stray.timeline.json"}, {"is_dir", false}, {"size", 80}},
                };
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", entries}}}}).toJson(QJsonDocument::Compact);
            }
            if (path == "/trpc/projects.documentByFile") {
                const auto filePath = input.value("path").toString();
                {
                    QMutexLocker lock(&mutex);
                    lookupPath = filePath;
                }
                if (filePath == "Second.timeline.json") {
                    return R"({"result":{"data":{"type":"timeline","ref":"t2","name":"Second Cut","updatedAt":"2026-01-02T00:00:00.000Z","file":{"path":"Second.timeline.json","state":"ok","error":null}}}})";
                }
                return R"({"result":{"data":null}})";
            }
            if (path == "/trpc/timeline.get") {
                const auto id = input.value("id").toString();
                if (id == "t2") {
                    return R"({"result":{"data":{"id":"t2","name":"Second Cut","projectId":"p1","width":1920,"height":1080,"fps":24,"durationMs":4000,"updatedAt":"2026-01-02T00:00:00.000Z","tracks":[],"clips":[],"markers":[]}}})";
                }
                return R"({"result":{"data":{"id":"t1","name":"First Cut","projectId":"p1","width":640,"height":360,"fps":30,"durationMs":6000,"updatedAt":"2026-01-01T00:00:00.000Z","tracks":[],"clips":[],"markers":[]}}})";
            }
            return R"({"result":{"data":{}}})";
        });
        server.setPost([&](const QByteArray& path, const QByteArray& body) -> QByteArray {
            if (path == "/trpc/timeline.update") {
                const auto obj = QJsonDocument::fromJson(body).object();
                QMutexLocker lock(&mutex);
                flushedId = obj.value("id").toString();
                flushedWidth = obj.value("width").toInt();
                return R"({"result":{"data":{"updatedAt":"2026-01-01T00:01:00.000Z"}}})";
            }
            return R"({"result":{"data":{}}})";
        });

        const nt::server::AssetCacheRoot cacheRoot(tempDir.filePath("cache"));
        nt::server::setActiveServerTarget(server.base(), QStringLiteral("t1"), {}, cacheRoot.path());

        auto* model = view->rootObject()->property("timeline").value<TimelineModel*>();
        auto* clock = view->rootObject()->property("clock").value<PlaybackClock*>();
        QVERIFY(model && clock);
        auto parsed = nt::parseTimelineJson(
            R"({"id":"t1","name":"First Cut","projectId":"p1","width":640,"height":360,"fps":30,"durationMs":6000,"updatedAt":"2026-01-01T00:00:00.000Z","tracks":[],"clips":[],"markers":[]})");
        QVERIFY(parsed.timeline);
        model->setTimeline(std::move(*parsed.timeline));

        nt::server::TimelineSession session(*model, *clock, cacheRoot);
        session.attachInitialServer(QStringLiteral("2026-01-01T00:00:00.000Z"));
        QVERIFY(session.autosaveController());
        session.autosaveController()->setExternalSync(false);
        session.autosaveController()->setAutosave(false);

        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* filesDock = item("projectFilesDock");
        auto* source = filesDock->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        source->setSession(&session);

        auto* folder = view->rootObject()->property("projectFolder").value<ProjectFolderState*>();
        QVERIFY(folder);
        folder->setTarget({server.base(), {}, "t1", cacheRoot.path(), {}});
        folder->refresh();
        QTRY_VERIFY(folder->loaded());
        QTRY_COMPARE(source->model().rowCount(), 2);

        QVERIFY(model->applyEdit("setProjectSettings", {{"width", 1280}, {"height", 720}, {"fps", 24}}));
        QVERIFY(session.autosaveController()->dirty());

        auto* list = named(filesDock, "files-list");
        QVERIFY(list);
        const auto rowFor = [&](const QString& path) -> QQuickItem* {
            auto* content = qobject_cast<QQuickItem*>(list->property("contentItem").value<QObject*>());
            if (!content) { return nullptr; }
            for (auto* child : content->childItems()) {
                if (child->objectName() == u"files-row" && child->property("path").toString() == path) { return child; }
            }
            return nullptr;
        };
        QTRY_VERIFY(rowFor("Second.timeline.json"));
        clickItem(rowFor("Second.timeline.json"));

        QTRY_COMPARE(model->timelineId(), QStringLiteral("t2"));
        QTRY_VERIFY(!session.switching());
        QCOMPARE(model->name(), QStringLiteral("Second Cut"));
        QCOMPARE(model->canvasWidth(), 1920);
        {
            QMutexLocker lock(&mutex);
            QCOMPARE(lookupPath, QStringLiteral("Second.timeline.json"));
            QCOMPARE(flushedId, QStringLiteral("t1"));
            QCOMPARE(flushedWidth, 1280);
        }
        auto* errorBanner = named(filesDock, "files-open-error");
        QVERIFY(errorBanner);
        QVERIFY(!errorBanner->isVisible());

        // Clicking an unlinked timeline file keeps the current timeline open and shows an error banner.
        QTRY_VERIFY(rowFor("Stray.timeline.json"));
        clickItem(rowFor("Stray.timeline.json"));
        QTRY_VERIFY(errorBanner->isVisible());
        QCOMPARE(model->timelineId(), QStringLiteral("t2"));
        QVERIFY(source->openError().contains(QStringLiteral("not linked")));
    }
    void clickingLocalTimelineFileOpensItInPlace() {
        QTemporaryDir parentDir;
        QVERIFY(parentDir.isValid());
        QDir root(parentDir.path());
        QVERIFY(root.mkpath("myproj/.nodetool"));
        QVERIFY(root.mkpath("myproj/Timelines"));
        const auto writeFile = [&](const QString& rel, const QByteArray& bytes) {
            QFile f(root.filePath(rel));
            QVERIFY(f.open(QIODevice::WriteOnly));
            QCOMPARE(f.write(bytes), bytes.size());
        };
        writeFile("myproj/.nodetool/project.json",
                  R"({"format":"nodetool.project","version":1,"id":"local-p1","name":"Short Film"})");
        writeFile("myproj/Timelines/first.timeline.json",
                  R"({"format":"nodetool.timeline","version":1,"id":"t-first","fps":30,"width":640,"height":360,"document":{"tracks":[],"clips":[]}})");
        writeFile("myproj/Timelines/second.timeline.json",
                  R"({"format":"nodetool.timeline","version":1,"id":"t-second","fps":24,"width":1920,"height":1080,"document":{"tracks":[],"clips":[]}})");
        writeFile("myproj/Timelines/broken.timeline.json", "{not json");

        auto* model = view->rootObject()->property("timeline").value<TimelineModel*>();
        auto* clock = view->rootObject()->property("clock").value<PlaybackClock*>();
        QVERIFY(model && clock);
        const auto loaded = nt::loadTimelineFile(root.filePath("myproj/Timelines/first.timeline.json"));
        QVERIFY2(loaded.timeline.has_value(), qPrintable(loaded.error));
        model->setTimeline(*loaded.timeline);

        nt::server::TimelineSession session(*model, *clock, m_testCache.root());

        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* filesDock = item("projectFilesDock");
        auto* source = filesDock->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        source->setSession(&session);

        auto* folder = view->rootObject()->property("projectFolder").value<ProjectFolderState*>();
        QVERIFY(folder);
        QTRY_VERIFY(folder->isLocalFolder());
        QTRY_COMPARE(source->model().rowCount(), 1);

        auto* list = named(filesDock, "files-list");
        QVERIFY(list);
        const auto rowFor = [&](const QString& path) -> QQuickItem* {
            auto* content = qobject_cast<QQuickItem*>(list->property("contentItem").value<QObject*>());
            if (!content) { return nullptr; }
            for (auto* child : content->childItems()) {
                if (child->objectName() == u"files-row" && child->property("path").toString() == path) { return child; }
            }
            return nullptr;
        };
        QTRY_VERIFY(rowFor("Timelines"));
        clickItem(rowFor("Timelines"));
        QTRY_VERIFY(rowFor("Timelines/second.timeline.json"));
        clickItem(rowFor("Timelines/second.timeline.json"));

        QTRY_COMPARE(model->timelineId(), QStringLiteral("t-second"));
        QCOMPARE(model->canvasWidth(), 1920);
        QCOMPARE(model->fps(), 24.0);
        QVERIFY(model->sourcePath().endsWith(QStringLiteral("/Timelines/second.timeline.json")));
        auto* errorBanner = named(filesDock, "files-open-error");
        QVERIFY(errorBanner);
        QVERIFY(!errorBanner->isVisible());

        // Clicking a malformed timeline file keeps t-second open and displays the error.
        QTRY_VERIFY(rowFor("Timelines/broken.timeline.json"));
        clickItem(rowFor("Timelines/broken.timeline.json"));
        QTRY_VERIFY(errorBanner->isVisible());
        QCOMPARE(model->timelineId(), QStringLiteral("t-second"));
    }
    // A Local host folder without a remote server opens clicked timeline files instead of
    // rejecting them as requiring a NodeTool server.
    void clickingLocalHostTimelineFileOpensItInPlace() {
        QTemporaryDir personal;
        QVERIFY(personal.isValid());
        QDir root(personal.path());
        QVERIFY(root.mkpath("Timelines"));
        QFile file(root.filePath("Timelines/cut.timeline.json"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(R"({"format":"nodetool.timeline","version":1,"id":"t-local-host","name":"Daemon Cut","fps":25,"width":1280,"height":720,"document":{"tracks":[],"clips":[]}})");
        file.close();

        auto group = std::make_shared<nodetool::files::FakeFiles>();
        group->setUnsupported({"documentFile", "documentByFile", "relocate", "restoreDocumentFile", "move", "upload"});
        group->setFolder("", {"personal:1", "Personal", "w1", personal.path().toStdString(), true});
        group->setListing("w1", ".", {{"Timelines", "Timelines", 0, true, "1970-01-01T00:00:00.000Z"}});
        group->setListing("w1", "Timelines", {{"cut.timeline.json", "Timelines/cut.timeline.json", 120, false, "2026-12-08T00:00:00.000Z"}});

        auto* model = view->rootObject()->property("timeline").value<TimelineModel*>();
        auto* clock = view->rootObject()->property("clock").value<PlaybackClock*>();
        QVERIFY(model && clock);
        auto parsed = nt::parseTimelineJson(
            R"({"id":"t-initial","name":"Initial","fps":30,"width":640,"height":360,"tracks":[],"clips":[],"markers":[]})");
        if (!parsed.timeline) { QFAIL("the timeline parses"); }
        model->setTimeline(std::move(*parsed.timeline));

        nt::server::TimelineSession session(*model, *clock, m_testCache.root());

        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        reveal(dock);
        QTRY_VERIFY(item("projectFilesDock"));
        auto* filesDock = item("projectFilesDock");
        auto* source = filesDock->findChild<TimelineProjectFiles*>();
        QVERIFY(source);
        source->setSession(&session);

        auto* folder = view->rootObject()->property("projectFolder").value<ProjectFolderState*>();
        QVERIFY(folder);
        folder->setFiles(group);
        folder->refresh();
        QTRY_VERIFY(folder->loaded());
        QVERIFY(!folder->isLocalFolder());

        auto* list = named(filesDock, "files-list");
        QVERIFY(list);
        const auto rowFor = [&](const QString& path) -> QQuickItem* {
            auto* content = qobject_cast<QQuickItem*>(list->property("contentItem").value<QObject*>());
            if (!content) { return nullptr; }
            for (auto* child : content->childItems()) {
                if (child->objectName() == u"files-row" && child->property("path").toString() == path) { return child; }
            }
            return nullptr;
        };
        QTRY_VERIFY(rowFor("Timelines"));
        clickItem(rowFor("Timelines"));
        QTRY_VERIFY(rowFor("Timelines/cut.timeline.json"));
        clickItem(rowFor("Timelines/cut.timeline.json"));

        QTRY_COMPARE(model->timelineId(), QStringLiteral("t-local-host"));
        QCOMPARE(model->canvasWidth(), 1280);
        QCOMPARE(model->fps(), 25.0);
        auto* errorBanner = named(filesDock, "files-open-error");
        QVERIFY(errorBanner);
        QVERIFY(!errorBanner->isVisible());
    }

    void fileMediaKindClassifiesTrackMedia_data() {
        QTest::addColumn<QString>("name");
        QTest::addColumn<QString>("kind");
        for (const auto* ext : {"mp4", "mov", "mkv", "webm", "m4v", "avi", "mts", "mxf"}) {
            QTest::addRow("video %s", ext) << QStringLiteral("Footage/take.%1").arg(ext) << "video";
        }
        for (const auto* ext : {"png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "heic", "avif"}) {
            QTest::addRow("image %s", ext) << QStringLiteral("still.%1").arg(ext) << "image";
        }
        for (const auto* ext : {"wav", "mp3", "aac", "m4a", "flac", "ogg", "opus", "aif", "aiff"}) {
            QTest::addRow("audio %s", ext) << QStringLiteral("voice.%1").arg(ext) << "audio";
        }
        QTest::addRow("upper case") << "TAKE.MOV" << "video";
        QTest::addRow("text") << "notes.txt" << "";
        QTest::addRow("model") << "scene.glb" << "";
        QTest::addRow("timeline") << "cut.timeline.json" << "";
        QTest::addRow("no extension") << "README" << "";
        QTest::addRow("dotfile") << ".mp4" << "";
    }
    void fileMediaKindClassifiesTrackMedia() {
        QFETCH(QString, name);
        QFETCH(QString, kind);
        QCOMPARE(nt::assets::fileMediaKind(name), kind);
        // The stand-in content type is one assetMediaType reads as the same kind.
        QCOMPARE(nt::assets::assetMediaType({{"content_type", nt::assets::fileContentType(name)}}), kind);
    }
    void projectFileDragPayloadRoundTrips() {
        // The drag a Files panel row starts (ProjectFiles::dragData) names the file for the drop.
        QTemporaryDir root;
        QVERIFY(root.isValid());
        QVERIFY(QDir(root.path()).mkpath("Footage"));
        QFile take(root.filePath("Footage/take.mp4"));
        QVERIFY(take.open(QIODevice::WriteOnly));
        take.close();
        nodetool::files::ProjectFiles files;
        files.setProject("p1");
        files.setLocalFolder(root.path());
        QTRY_VERIFY(!files.loading());
        const auto rowOf = [&files](const QString& path) {
            for (int i = 0; i < files.rowCount(); ++i) {
                const auto index = files.index(i);
                if (files.data(index, nodetool::files::ProjectFiles::PathRole).toString() == path &&
                    !files.data(index, nodetool::files::ProjectFiles::PlaceholderRole).toBool()) {
                    return i;
                }
            }
            return -1;
        };
        QTRY_VERIFY(rowOf("Footage") >= 0);
        files.toggle(rowOf("Footage"));
        QTRY_VERIFY(rowOf("Footage/take.mp4") >= 0);
        const auto text = files.dragData(rowOf("Footage/take.mp4"))
                              .value(nodetool::files::ProjectFiles::DragMime).toString();
        QCOMPARE(QString(TimelineFileDrop::DragMime), QString(nodetool::files::ProjectFiles::DragMime));
        const auto file = nt::assets::parseProjectFileDrag(text);
        QVERIFY(file);
        QCOMPARE(file->projectId, QStringLiteral("p1"));
        QCOMPARE(file->path, QStringLiteral("Footage/take.mp4"));
        QCOMPARE(file->directoryId, nodetool::files::ProjectFiles::projectDirectoryId("p1", "Footage"));
        QCOMPARE(file->name(), QStringLiteral("take.mp4"));
        // A folder row carries no file drag.
        QVERIFY(files.dragData(rowOf("Footage")).value(nodetool::files::ProjectFiles::DragMime).toString().isEmpty());

        TimelineFileDrop drop;
        const auto described = drop.describe(text, QList<QUrl>{});
        QVERIFY(described.present);
        QCOMPARE(described.name, QStringLiteral("take.mp4"));
        QCOMPARE(described.kind, QStringLiteral("video"));
        QCOMPARE(described.count, 1);
        QCOMPARE(described.asset().value("content_type").toString(), QStringLiteral("video/mp4"));
        // An OS drop of one local file describes it from its URL.
        const auto os = drop.describe(QString(), {QUrl::fromLocalFile(root.filePath("Footage/voice.WAV"))});
        QCOMPARE(os.kind, QStringLiteral("audio"));
        QCOMPARE(drop.describe(QString(), {QUrl::fromLocalFile("/a.png"), QUrl::fromLocalFile("/b.png")}).count, 2);
        // A Library asset drag is not a file drag.
        QVERIFY(!drop.describe(QStringList{TimelineFileDrop::AssetMime}, text, {}).present);
        QVERIFY(drop.describe(QStringList{TimelineFileDrop::DragMime}, text, {}).present);
        QVERIFY(!drop.noFile().present);

        QVERIFY(!nt::assets::parseProjectFileDrag(R"({"type":"asset","payload":{"id":"a"}})"));
        QVERIFY(!nt::assets::parseProjectFileDrag(R"({"type":"project-file","payload":{"projectId":"p1","path":"a.png"}})"));
        QVERIFY(!nt::assets::parseProjectFileDrag("not json"));
    }
    void projectFileAssetMatchesTheFilesRow() {
        const nt::assets::ProjectFileRef file{"p1", "Footage/take.mp4", "dir:p1:Footage"};
        const QJsonArray rows{
            QJsonObject{{"id", "other"}, {"name", "take.mp4"}, {"workspace_path", "Other/take.mp4"}},
            QJsonObject{{"id", "take"}, {"name", "take.mp4"}, {"workspace_path", "Footage/take.mp4"}}};
        QCOMPARE(nt::assets::projectFileAsset(rows, file).value("id").toString(), QStringLiteral("take"));
        // Leading slashes or "./" prefixes in workspace_path still match.
        QCOMPARE(nt::assets::projectFileAsset(
                     {QJsonObject{{"id", "slash"}, {"name", "other.mp4"}, {"workspace_path", "/Footage/take.mp4"}}},
                     file)
                     .value("id")
                     .toString(),
                 QStringLiteral("slash"));
        QCOMPARE(nt::assets::projectFileAsset(
                     {QJsonObject{{"id", "dot"}, {"name", "other.mp4"}, {"workspace_path", "./Footage/take.mp4"}}},
                     file)
                     .value("id")
                     .toString(),
                 QStringLiteral("dot"));
        // A row without workspace_path (or with an empty one) matches by its name in the folder.
        QCOMPARE(nt::assets::projectFileAsset({QJsonObject{{"id", "n"}, {"name", "take.mp4"}, {"workspace_path", ""}}}, file)
                     .value("id").toString(), QStringLiteral("n"));
        QVERIFY(nt::assets::projectFileAsset({QJsonObject{{"id", "x"}, {"name", "else.mp4"}}}, file).isEmpty());
        QVERIFY(nt::assets::projectFileAsset({QJsonObject{{"name", "take.mp4"}}}, file).isEmpty());
    }
    void filesPanelMediaDropsOntoMatchingTracks() {
        // The folder of the dragged files lists their assets, as the server's assets.list does.
        QMutex mutex;
        QStringList askedParents;
        TestHttpServer http;
        http.setJson([&](const QByteArray& path, const QUrl& url) -> QByteArray {
            if (path != "/trpc/assets.list") { return {}; }
            const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
            {
                QMutexLocker lock(&mutex);
                askedParents.append(input.value("parent_id").toString());
            }
            const auto row = [](const QString& id, const QString& name, const QString& type, QJsonValue duration) {
                QJsonObject asset{{"id", id}, {"name", name}, {"content_type", type}, {"parent_id", "dir:p1:Footage"},
                                  {"user_id", "u"}, {"project_id", "p1"}, {"workspace_path", "Footage/" + name}};
                if (!duration.isNull()) { asset.insert("duration", duration); }
                return asset;
            };
            const QJsonArray assets{row("take", "take.mp4", "video/mp4", 2.5), row("still", "still.png", "image/png", {}),
                                    row("voice", "voice.wav", "audio/wav", 1.25), row("notes", "notes.txt", "text/plain", {})};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonObject{
                {"assets", assets}, {"next", QJsonValue::Null}}}}}}).toJson(QJsonDocument::Compact);
        });
        const auto drag = [](const QString& name) {
            return QString::fromUtf8(QJsonDocument(QJsonObject{{"type", "project-file"}, {"payload", QJsonObject{
                {"projectId", "p1"}, {"path", "Footage/" + name}, {"directoryId", "dir:p1:Footage"}}}})
                .toJson(QJsonDocument::Compact));
        };
        auto parsed = nt::parseTimelineJson(R"({"projectId":"p1","fps":30,"width":640,"height":360,"tracks":[
            {"id":"v","type":"video","index":0},{"id":"a","type":"audio","index":1},
            {"id":"locked","type":"video","index":2,"locked":true}],"clips":[]})");
        QVERIFY(parsed.timeline);
        QTemporaryDir cacheDir;
        QVERIFY(cacheDir.isValid());
        TimelineModel timeline;
        timeline.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser{nt::server::AssetCacheRoot(cacheDir.path())};
        browser.setTimeline(&timeline);
        TimelineFileDrop drop;
        drop.setServerForTest(http.base(), {});
        const auto clipNamed = [&timeline](const QString& name) -> const nt::Clip* {
            for (const auto& clip : timeline.timeline().clips) {
                if (clip.node.get().nameOr() == name) { return &clip; }
            }
            return nullptr;
        };

        // An image lands at the drop time with the default image duration, as one undoable edit.
        QVERIFY(drop.place(&browser, drag("still.png"), {}, "v", 1000, "overlap", 0));
        QVERIFY(drop.busy());
        QTRY_VERIFY(clipNamed("still.png"));
        QTRY_VERIFY(!drop.busy());
        QVERIFY(drop.error().isEmpty());
        {
            const auto& node = clipNamed("still.png")->node.get();
            QCOMPARE(node.trackIdOr(), QStringLiteral("v"));
            QCOMPARE(node.startMsOr(), 1000.0);
            QCOMPARE(node.durationMsOr(), 4000.0);
            QCOMPARE(node.mediaTypeOr(), QStringLiteral("image"));
            QCOMPARE(node.currentAssetIdOr(), QStringLiteral("still"));
        }
        QCOMPARE(timeline.undoStack()->count(), 1);
        timeline.undoStack()->undo();
        QVERIFY(!clipNamed("still.png"));
        timeline.undoStack()->redo();
        QVERIFY(clipNamed("still.png"));
        {
            QMutexLocker lock(&mutex);
            QCOMPARE(askedParents, QStringList{"dir:p1:Footage"});
        }

        // Audio lands on the audio track with the asset's duration.
        QVERIFY(drop.place(&browser, drag("voice.wav"), {}, "a", 500, "overlap", 0));
        QTRY_VERIFY(clipNamed("voice.wav"));
        QTRY_VERIFY(!drop.busy());
        QCOMPARE(clipNamed("voice.wav")->node.get().trackIdOr(), QStringLiteral("a"));
        QCOMPARE(clipNamed("voice.wav")->node.get().startMsOr(), 500.0);
        QCOMPARE(clipNamed("voice.wav")->node.get().durationMsOr(), 1250.0);

        // A video lands on the video track with its duration.
        QVERIFY(drop.place(&browser, drag("take.mp4"), {}, "v", 6000, "overlap", 0));
        QTRY_VERIFY(clipNamed("take.mp4"));
        QTRY_VERIFY(!drop.busy());
        QCOMPARE(clipNamed("take.mp4")->node.get().mediaTypeOr(), QStringLiteral("video"));
        QCOMPARE(clipNamed("take.mp4")->node.get().startMsOr(), 6000.0);
        QCOMPARE(clipNamed("take.mp4")->node.get().durationMsOr(), 2500.0);

        // Below the last track, an image gets a new video track.
        const auto tracksBefore = timeline.timeline().document().tracks.size();
        QVERIFY(drop.place(&browser, drag("still.png"), {}, "", 0, "overlap", 0));
        QTRY_COMPARE(timeline.timeline().document().tracks.size(), tracksBefore + 1);
        QTRY_VERIFY(!drop.busy());
        QCOMPARE(timeline.timeline().document().tracks.back().get().typeOr(), QStringLiteral("video"));

        // Mismatched tracks, a locked track and files a track cannot take are refused at once.
        const auto clips = timeline.timeline().clips.size();
        QVERIFY(!drop.place(&browser, drag("voice.wav"), {}, "v", 0, "overlap", 0));
        QVERIFY(drop.error().contains("audio track"));
        QVERIFY(!drop.place(&browser, drag("still.png"), {}, "a", 0, "overlap", 0));
        QVERIFY(drop.error().contains("video or overlay track"));
        QVERIFY(!drop.place(&browser, drag("take.mp4"), {}, "locked", 0, "overlap", 0));
        QVERIFY(!drop.place(&browser, drag("notes.txt"), {}, "v", 0, "overlap", 0));
        QVERIFY(drop.error().contains("video, image and audio"));
        QVERIFY(!drop.place(&browser, {}, {QUrl::fromLocalFile("/tmp/a.png"), QUrl::fromLocalFile("/tmp/b.png")}, "v", 0, "overlap", 0));
        QVERIFY(drop.error().contains("one file at a time"));
        QVERIFY(!drop.busy());
        QCOMPARE(timeline.timeline().clips.size(), clips);

        // A remote-only file the folder listing does not name places nothing and says why.
        QVERIFY(drop.place(&browser, drag("missing.mov"), {}, "v", 0, "overlap", 0));
        QTRY_VERIFY(!drop.busy());
        QVERIFY(drop.error().contains("no library asset"));
        QCOMPARE(timeline.timeline().clips.size(), clips);

        // An unindexed project file that exists on disk is imported automatically on drop.
        int uploadCount = 0;
        http.setPost([&](const QByteArray& path, const QByteArray&) -> QByteArray {
            if (path == "/api/assets" || path.startsWith("/api/assets/")) {
                ++uploadCount;
                return R"({"id":"imported-local","name":"unindexed.png","content_type":"image/png","workspace_path":"Footage/unindexed.png"})";
            }
            return {};
        });
        const QString unindexedPath = cacheDir.filePath("unindexed.png");
        {
            QFile f(unindexedPath);
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write("\x89PNG\r\n\x1a\n", 8);
        }
        QVERIFY(drop.place(&browser, drag("unindexed.png"), {QUrl::fromLocalFile(unindexedPath)}, "v", 5000, "overlap", 0));
        QTRY_VERIFY(clipNamed("unindexed.png"));
        QTRY_VERIFY(!drop.busy());
        QVERIFY2(drop.error().isEmpty(), qPrintable(drop.error()));
        QCOMPARE(uploadCount, 1);
        QCOMPARE(clipNamed("unindexed.png")->node.get().currentAssetIdOr(), QStringLiteral("imported-local"));

        // resolveFile resolves indexed and local image/video drops for storyboard cards, and rejects audio.
        QSignalSpy resolvedSpy(&drop, &TimelineFileDrop::resolved);
        QVERIFY(drop.resolveFile("shot-1", drag("still.png"), {}));
        QTRY_COMPARE(resolvedSpy.count(), 1);
        QCOMPARE(resolvedSpy.at(0).at(0).toString(), QString("shot-1"));
        QCOMPARE(resolvedSpy.at(0).at(1).toString(), QString("image"));
        QCOMPARE(resolvedSpy.at(0).at(2).toString(), QString("still"));
        QCOMPARE(resolvedSpy.at(0).at(3).toString(), QString("asset://still"));
        QVERIFY(drop.resolveFile("shot-2", drag("take.mp4"), {}));
        QTRY_COMPARE(resolvedSpy.count(), 2);
        QCOMPARE(resolvedSpy.at(1).at(1).toString(), QString("video"));
        QCOMPARE(resolvedSpy.at(1).at(2).toString(), QString("take"));
        QVERIFY(drop.resolveFile("shot-3", drag("unindexed.png"), {QUrl::fromLocalFile(unindexedPath)}));
        QTRY_COMPARE(resolvedSpy.count(), 3);
        QCOMPARE(resolvedSpy.at(2).at(1).toString(), QString("image"));
        QCOMPARE(resolvedSpy.at(2).at(2).toString(), QString("imported-local"));
        QVERIFY(!drop.resolveFile("shot-4", drag("voice.wav"), {}));
        QVERIFY(drop.error().contains("image or video"));

        // Without a server the drop refuses before any lookup.
        if (!nt::server::serverSaveTarget()) {
            TimelineFileDrop offline;
            QVERIFY(!offline.place(&browser, drag("still.png"), {}, "v", 0, "overlap", 0));
            QVERIFY(offline.error().contains("server"));
        }
    }
};
QTEST_MAIN(TestProjectFiles)
#include "tst_projectfiles.moc"
