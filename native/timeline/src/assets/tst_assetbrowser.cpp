#include "../../tests/TestAssetCacheRoot.h"
#include "assets/AssetBrowser.h"
#include "assets/AssetClip.h"
#include "assets/librarypreview/LocalAssetPreviews.h"
#include "aiassist/CandidatePreview.h"
#include <QBuffer>
#include <QProcess>
#include "export/ExportController.h"
#include "motion/mattes/MatteResolver.h"
#include "app/EditRegistry.h"
#include "edit/tracks/TrackEdits.h"
#include "edit/sourceEdit/SourceViewerState.h"
#include "edit/sourceEdit/SourceEdit.h"
#include "edit/targeting/TrackTargeting.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include "server/projectfolder/ProjectFolderState.h"
#include "takes/TakeSwitcher.h"
#include "../../tests/TestHttpServer.h"
#include "../../tests/TrickleHttpServer.h"
#include <sqlite3.h>
#include <cmath>
#include <filesystem>
#include <QDataStream>
#include <QFile>
#include <QImage>
#include <QDir>
#include <QEventLoop>
#include <QFileInfo>
#include <QJsonDocument>
#include <QLockFile>
#include <QTimer>
#include <QTemporaryDir>
#include <QUndoStack>
#include <QUrlQuery>
#include <QScopeGuard>
#include <cstdio>
#include <QGuiApplication>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QtTest>
#include <memory>

namespace {
QQuickItem* itemNamed(QQuickItem* root, const QString& name) {
    if (root->objectName() == name) { return root; }
    for (auto* child : root->childItems()) {
        if (auto* found = itemNamed(child, name)) { return found; }
    }
    return nullptr;
}
}

class TestAssetBrowser : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_testCache;
private slots:
    void qmlBrowserProtectsMediaInHostRegistry() {
        QTemporaryDir directory;
        QVERIFY(directory.isValid());
        const nt::server::AssetCacheRoot cache(directory.path());
        const QString path = directory.filePath("leased.mp4");
        QFile file(path);
        QVERIFY(file.open(QIODevice::WriteOnly));
        QCOMPARE(file.write("media"), 5);
        file.close();

        qmlRegisterType<AssetBrowser>("CacheInjectionTest", 1, 0, "AssetBrowser");
        QQmlEngine engine;
        nt::server::TimelineAssetCacheContext::install(engine, cache);
        QQmlComponent component(&engine);
        component.setData("import CacheInjectionTest 1.0; AssetBrowser {}", QUrl());
        auto browser = std::unique_ptr<QObject>(component.create());
        QVERIFY2(browser, qPrintable(component.errorString()));
        auto* controller = qobject_cast<AssetBrowser*>(browser.get());
        QVERIFY(controller);
        controller->mediaProtection()->reset({path});
        cache.evict(1, {});
        QVERIFY(QFileInfo::exists(path));

        browser.reset();
        cache.evict(1, {});
        QVERIFY(!QFileInfo::exists(path));
    }

    void pollResultsDiffTheAssetModel() {
        AssetBrowser browser(m_testCache.root());
        auto* model = browser.assetModel();
        const auto row = [](const char* id, const char* name) {
            return QJsonObject{{"id", id}, {"name", name}, {"content_type", "video/mp4"}, {"proxy_status", "running"}};
        };
        const auto poll = [&](const QJsonArray& assets) {
            AssetBrowser::Result result;
            result.assets = assets;
            result.replace = true;
            browser.receive(result);
        };
        poll({row("a", "one"), row("b", "two"), row("c", "three")});
        QCOMPARE(model->rowCount(), 3);
        QSignalSpy resets(model, &QAbstractItemModel::modelReset);
        QSignalSpy inserted(model, &QAbstractItemModel::rowsInserted);
        QSignalSpy removed(model, &QAbstractItemModel::rowsRemoved);
        QSignalSpy moved(model, &QAbstractItemModel::rowsMoved);
        QSignalSpy changed(model, &QAbstractItemModel::dataChanged);
        QSignalSpy assetsChanged(&browser, &AssetBrowser::assetsChanged);
        const auto structural = [&] { return resets.count() + inserted.count() + removed.count() + moved.count(); };

        poll({row("a", "one"), row("b", "two"), row("c", "three")});
        QCOMPARE(structural(), 0);
        QCOMPARE(changed.count(), 0);
        QCOMPARE(assetsChanged.count(), 0);

        poll({row("a", "one"), row("b", "renamed"), row("c", "three")});
        QCOMPARE(structural(), 0);
        QCOMPARE(changed.count(), 1);
        QCOMPARE(changed.first().at(0).toModelIndex().row(), 1);
        QCOMPARE(changed.first().at(1).toModelIndex().row(), 1);
        QCOMPARE(model->get("b").value("name").toString(), QString("renamed"));
        QCOMPARE(assetsChanged.count(), 1);

        changed.clear();
        poll({row("new", "fresh"), row("a", "one"), row("b", "renamed"), row("c", "three")});
        QCOMPARE(resets.count(), 0);
        QCOMPARE(inserted.count(), 1);
        QCOMPARE(inserted.first().at(1).toInt(), 0);
        QCOMPARE(inserted.first().at(2).toInt(), 0);
        QCOMPARE(changed.count(), 0);
        QCOMPARE(model->indexOf("a"), 1);

        poll({row("c", "three"), row("new", "fresh"), row("b", "renamed")});
        QCOMPARE(resets.count(), 0);
        QCOMPARE(removed.count(), 1);
        QCOMPARE(model->rowCount(), 3);
        for (int i = 0; i < 3; ++i) {
            QCOMPARE(model->data(model->index(i), AssetListModel::IdRole).toString(),
                     QStringList({"c", "new", "b"}).at(i));
        }
        QCOMPARE(browser.assets().size(), 3);
    }
    // MR10: a generation's context bounce never shows in the library, from a query or a poll.
    void generationContextAssetsStayHidden() {
        TestHttpServer http;
        const QJsonObject song{{"id", "44444444444444444444444444444444"}, {"user_id", "u"}, {"parent_id", "u"},
            {"name", "song.wav"}, {"content_type", "audio/wav"}};
        const QJsonObject bounce{{"id", "55555555555555555555555555555555"}, {"user_id", "u"}, {"parent_id", "u"},
            {"name", "music-mix-context-0.wav"}, {"content_type", "audio/wav"},
            {"metadata", QJsonObject{{"generation_context", "music"}, {"sequence_id", "s"}}}};
        http.setJson([&](const QByteArray& path, const QUrl&) {
            const QJsonValue result = path == "/trpc/assets.search" ? QJsonValue(QJsonObject{{"assets", QJsonArray{bounce, song}}, {"next_cursor", QJsonValue::Null}})
                                                                    : QJsonValue(QJsonObject{});
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", result}}}}).toJson();
        });
        AssetBrowser browser(m_testCache.root());
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        QSignalSpy changed(&browser, &AssetBrowser::assetsChanged);
        browser.refresh();
        QTRY_VERIFY(changed.count() > 0 && !browser.busy());
        QCOMPARE(browser.assets().size(), 1);
        QCOMPARE(browser.assets().first().toMap().value("id").toString(), song.value("id").toString());
        QCOMPARE(browser.assetModel()->rowCount(), 1);
        AssetBrowser::Result poll;
        poll.assets = {bounce, song};
        poll.replace = true;
        browser.receive(poll);
        QCOMPARE(browser.assetModel()->rowCount(), 1);
        QCOMPARE(browser.assetModel()->indexOf(bounce.value("id").toString()), -1);
        QVERIFY(nt::assets::isGenerationContextAsset(bounce));
        QVERIFY(!nt::assets::isGenerationContextAsset(song));
    }
    void destructionCancelsTricklingQuery() {
        TrickleHttpServer http;
        auto browser = std::make_unique<AssetBrowser>(m_testCache.root());
        browser->m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        browser->refresh();
        QTRY_VERIFY(http.requests() > 0 && http.chunks() >= 2);
        QElapsedTimer elapsed;
        elapsed.start();
        browser.reset();
        QVERIFY2(elapsed.elapsed() < 1000, "Browser destruction waited for the trickling response");
    }
    void resolvesExistingMatteAfterEdit_data() {
        QTest::addColumn<QString>("reference");
        QTest::addColumn<bool>("resolves");
        QTest::addColumn<int>("browserCount");
        const QString full = "cccccccccccccccccccccccccccccccc";
        QTest::newRow("full-no-browser") << full << true << 0;
        QTest::newRow("full-two-browsers") << full << true << 2;
        QTest::newRow("asset-uri") << "asset://" + full << true << 0;
        QTest::newRow("prefix") << full.left(12) << false << 0;
        QTest::newRow("asset-uri-prefix") << "asset://" + full.left(12) << false << 0;
        QTest::newRow("missing") << QString("dddddddddddddddddddddddddddddddd") << false << 0;
        QTest::newRow("ambiguous") << QString("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee") << false << 0;
    }
    void resolvesExistingMatteAfterEdit() {
        QFETCH(QString, reference);
        QFETCH(bool, resolves);
        QFETCH(int, browserCount);
        const QString id = "cccccccccccccccccccccccccccccccc";
        TestHttpServer http;
        QVERIFY(http.base().port() != 7777);
        const QByteArray bytes(1000, 'm');
        http.setFile("/matte.mp4", ServedFile{bytes});
        http.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path != "/trpc/assets.get") { return QByteArray(); }
            const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
            if (input.value("id").toString() != id) {
                const bool ambiguous = input.value("id").toString().startsWith("eeee");
                const QJsonObject details{{"code", ambiguous ? "CONFLICT" : "NOT_FOUND"},
                                          {"httpStatus", ambiguous ? 403 : 404}};
                return QJsonDocument(QJsonObject{{"error", QJsonObject{{"message", "unavailable"},
                    {"code", -32004}, {"data", details}}}}).toJson(QJsonDocument::Compact);
            }
            const QJsonObject asset{{"id", id}, {"get_url", "/matte.mp4"},
                {"size", bytes.size()}, {"content_type", "video/mp4"}};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact);
        });
        QTemporaryDir dir;
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":64,"height":64,
            "tracks":[{"id":"v","type":"video"}],"clips":[{"id":"c","trackId":"v",
            "mediaType":"video","durationMs":1000}]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        nt::server::SaveTarget target;
        target.server = http.base();
        target.backupDir = dir.filePath("server/user/timelines");
        const nt::server::AssetCacheRoot root(dir.path());
        nt::motion::MatteResolver resolver(model,
            nt::server::MediaSource{target.server, target.token, {}, target.expectedInstance}, root);
        std::vector<std::unique_ptr<AssetBrowser>> browsers;
        for (int i = 0; i < browserCount; ++i) {
            auto browser = std::make_unique<AssetBrowser>(root);
            browser->m_target = target;
            browser->setTimeline(&model);
            browsers.push_back(std::move(browser));
        }
        auto clips = model.clipsJson();
        auto clip = clips[0].toObject();
        clip.insert("generatedMatte", QJsonObject{{"assetId", reference}, {"unknown", 42}});
        clips[0] = clip;
        QVERIFY(model.commitEdit("Matte", model.clipsJson(), clips));
        const auto before = model.documentJson();
        if (resolves) {
            QTRY_VERIFY_WITH_TIMEOUT(!model.timeline().clips.front().generatedMattePath.empty(), 10000);
            QVERIFY(QFileInfo::exists(QString::fromStdString(model.timeline().clips.front().generatedMattePath)));
            const auto snapshot = nt::exporting::exportSnapshot(model);
            const auto exportedMatte = snapshot.value("clips").toArray()[0].toObject().value("generatedMatte").toObject();
            QCOMPARE(exportedMatte.value("mediaPath").toString(), QString::fromStdString(model.timeline().clips.front().generatedMattePath));
            QCOMPARE(exportedMatte.value("assetId").toString(), reference);
            QCOMPARE(exportedMatte.value("unknown").toInt(), 42);
        } else {
            QTRY_VERIFY_WITH_TIMEOUT(http.countRequests("GET", "/trpc/assets.get") > 0 ||
                reference.endsWith("cccccccccccc"), 10000);
            QTest::qWait(100);
            QVERIFY(model.timeline().clips.front().generatedMattePath.empty());
        }
        QCOMPARE(model.documentJson(), before);
        if (resolves) QCOMPARE(http.countRequests("GET", "/trpc/assets.get"), 1);
    }
    void sourceViewerResolvesFreshAsset_data() {
        QTest::addColumn<QString>("kind");
        QTest::addColumn<QString>("media");
        for (const auto* kind : {"append", "insert", "overwrite"}) {
            for (const auto* media : {"image", "audio", "video"}) {
                QTest::newRow(qPrintable(QString::fromLatin1(kind) + '-' + media)) << QString(kind) << QString(media);
            }
        }
    }
    void sourceViewerResolvesFreshAsset() {
        QFETCH(QString, kind);
        QFETCH(QString, media);
        QTemporaryDir cache;
        TestHttpServer http;
        http.setFile("/fresh.bin", ServedFile{QByteArray("source-media")});
        const QJsonObject freshAsset{{"id", "0123456789abcdef0123456789abcdef"}, {"name", "Fresh"},
            {"content_type", media + (media == "image" ? "/png" : media == "audio" ? "/wav" : "/mp4")},
            {"get_url", "/fresh.bin"}, {"size", 12}, {"duration", 2}};
        http.setJson([freshAsset](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/assets.get") {
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", freshAsset}}}}).toJson(QJsonDocument::Compact);
            }
            return QByteArray{};
        });
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0},
                      {"id":"a","type":"audio","index":1}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        PlaybackClock clock;
        ClipGestureController gestures;
        gestures.setTimeline(&model);
        gestures.setClock(&clock);
        nt::targeting::TrackTargeting::current().setTrackTargeted("v", true);
        nt::targeting::TrackTargeting::current().setTrackTargeted("a", true);
        AssetBrowser browser{nt::server::AssetCacheRoot(cache.path())};
        browser.setTimeline(&model);
        browser.m_target = nt::server::SaveTarget{http.base(), {}, "seq",
            cache.filePath("server/user/timelines"), {}};
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        clipMedia.m_target = browser.m_target;
        SourceViewerState source(m_testCache.root());
        source.setMediaBrowser(&browser);
        source.setAsset({{"id", "0123456789abcdef0123456789abcdef"}, {"name", "Fresh"},
            {"content_type", media + (media == "image" ? "/png" : media == "audio" ? "/wav" : "/mp4")},
            {"get_url", "/fresh.bin"}, {"size", 12}, {"duration", 2}});
        QVERIFY(source.perform(kind, &gestures));
        QCOMPARE(model.clipCount(), 1);
        QTRY_VERIFY_WITH_TIMEOUT(!model.timeline().clips.front().mediaPath.empty() ||
                                 !model.timeline().clips.front().audioPath.empty(), 5000);
        QTRY_VERIFY_WITH_TIMEOUT(!clipMedia.busy() && clipMedia.m_requests.empty(), 2000);
        const auto clip = model.timeline().clips.front();
        if (media != "audio") {
            QVERIFY2(!clip.mediaPath.empty(), "source edits must resolve uncached picture media");
            QVERIFY(QFileInfo::exists(QString::fromStdString(clip.mediaPath)));
        }
        if (media != "image") {
            QVERIFY2(!clip.audioPath.empty(), "source edits must resolve uncached audio media");
            QVERIFY(QFileInfo::exists(QString::fromStdString(clip.audioPath)));
        }
        QCOMPARE(model.undoStack()->count(), 1);
        model.undoStack()->undo();
        QCOMPARE(model.clipCount(), 0);
        model.undoStack()->redo();
        QCOMPARE(model.timeline().clips.front().mediaPath, clip.mediaPath);
        QCOMPARE(model.timeline().clips.front().audioPath, clip.audioPath);
    }

    // A clip gets its media however it arrived. No AssetBrowser and no drop take part here: the
    // clip comes from a plain edit, or from a document that replaces the open one.
    void documentChangeResolvesClipMedia_data() {
        QTest::addColumn<QString>("arrival");
        QTest::newRow("edit") << QString("edit");
        QTest::newRow("replaced-document") << QString("replaced-document");
    }
    void documentChangeResolvesClipMedia() {
        QFETCH(QString, arrival);
        QTemporaryDir cache;
        TestHttpServer http;
        http.setFile("/tone.bin", ServedFile{QByteArray("tone-media")});
        const QJsonObject asset{{"id", "0123456789abcdef0123456789abcd01"}, {"name", "Tone"},
            {"content_type", "audio/wav"}, {"get_url", "/tone.bin"}, {"size", 10}, {"duration", 2}};
        http.setJson([asset](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/assets.get") {
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact);
            }
            return QByteArray{};
        });
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"a","type":"audio","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        auto& clipMedia = *ClipMediaResolver::attach(model, nt::server::AssetCacheRoot(cache.path()));
        clipMedia.m_target = nt::server::SaveTarget{http.base(), {}, "seq", cache.filePath("server/user/timelines"), {}};
        const auto clip = nt::assets::assetToClip(asset, "a", 0);
        QVERIFY(clip);
        if (arrival == "edit") {
            QVERIFY(model.commitEdit("Add clip", model.clipsJson(), QJsonArray{*clip}));  // json-boundary: commitEdit takes JSON clip arrays
        } else {
            auto document = QJsonDocument::fromJson(model.documentJson()).object();
            document.insert("clips", QJsonArray{*clip});
            auto next = nt::parseTimelineJson(QJsonDocument(document).toJson());
            QVERIFY(next.timeline);
            model.setTimeline(std::move(*next.timeline));
        }
        QCOMPARE(model.clipCount(), 1);
        QVERIFY(model.timeline().clips.front().audioPath.empty());
        QTRY_VERIFY2_WITH_TIMEOUT(!model.timeline().clips.front().audioPath.empty(),
                                  "a clip that did not come from a drop has no media", 5000);
        QVERIFY(QFileInfo::exists(QString::fromStdString(model.timeline().clips.front().audioPath)));
    }
    // One request for each (clip, asset) pair, not one for each model change.
    void clipMediaResolvesOnce() {
        QTemporaryDir cache;
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"a","type":"audio","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        auto& clipMedia = *ClipMediaResolver::attach(model, nt::server::AssetCacheRoot(cache.path()));
        clipMedia.m_target = nt::server::SaveTarget{};
        // The worker is busy, so each request stays in the queue, where the test counts it.
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        const auto clearWorker = qScopeGuard([&clipMedia] { clipMedia.m_thread.clear(); });
        const auto clipOf = [](const QString& assetId) {
            return *nt::assets::assetToClip({{"id", assetId}, {"name", assetId}, {"content_type", "audio/wav"}, {"duration", 2}}, "a", 0);
        };
        auto first = clipOf("first");
        QVERIFY(model.commitEdit("Add clip", model.clipsJson(), QJsonArray{first}));  // json-boundary: commitEdit takes JSON clip arrays
        QTRY_COMPARE(clipMedia.m_requests.size(), size_t(1));
        // Changes that keep the pair: a move, a marker, an undo and a redo, a second look.
        first.insert("startMs", 500);
        QVERIFY(model.commitEdit("Move clip", model.clipsJson(), QJsonArray{first}));  // json-boundary: commitEdit takes JSON clip arrays
        QVERIFY(!model.addMarker(100, "m").isEmpty());
        model.undoStack()->undo();
        model.undoStack()->undo();
        model.undoStack()->undo();
        QCOMPARE(model.clipCount(), 0);
        model.undoStack()->redo();
        model.undoStack()->redo();
        clipMedia.resolvePending();
        QCoreApplication::processEvents();
        QCoreApplication::processEvents();
        QCOMPARE(clipMedia.m_requests.size(), size_t(1));
        // A new pair resolves: another clip, and another asset on the first clip.
        auto second = clipOf("second");
        second.insert("startMs", 4000);
        QVERIFY(model.commitEdit("Add clip", model.clipsJson(), QJsonArray{first, second}));  // json-boundary: commitEdit takes JSON clip arrays
        QTRY_COMPARE(clipMedia.m_requests.size(), size_t(2));
        first.insert("currentAssetId", "third");
        QVERIFY(model.commitEdit("Swap asset", model.clipsJson(), QJsonArray{first, second}));  // json-boundary: commitEdit takes JSON clip arrays
        QTRY_COMPARE(clipMedia.m_requests.size(), size_t(3));
        QCoreApplication::processEvents();
        QCOMPARE(clipMedia.m_requests.size(), size_t(3));
        // A document that replaces the old one starts over.
        auto replacement = nt::parseTimelineJson(model.documentJson());
        QVERIFY(replacement.timeline);
        clipMedia.m_requests.clear();
        model.setTimeline(std::move(*replacement.timeline));
        QTRY_COMPARE(clipMedia.m_requests.size(), size_t(2));
    }

    void documentSwitchDuringEviction() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QStringList paths;
        for (const auto& name : {"old.mp4", "loaded.mp4", "loaded.wav", "fetched.png"}) {
            const auto path = dir.filePath(name);
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            QCOMPARE(file.write(QByteArray(700000, 'b')), 700000);
            QVERIFY(file.setFileTime(QDateTime::fromSecsSinceEpoch(paths.size() + 1),
                                     QFileDevice::FileModificationTime));
            paths.append(path);
        }
        const auto document = [] {
            return nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
                "tracks":[{"id":"v","type":"video","index":0}],
                "clips":[{"id":"loaded","trackId":"v","mediaType":"video","durationMs":2000}]})");
        };
        auto first = document();
        auto second = document();
        QVERIFY(first.timeline);
        QVERIFY(second.timeline);
        first.timeline->clips.front().mediaPath = paths[0].toStdString();
        second.timeline->clips.front().mediaPath = paths[1].toStdString();
        second.timeline->clips.front().audioPath = QDir::current().relativeFilePath(paths[2]).toStdString();
        TimelineModel model;
        model.setTimeline(std::move(*first.timeline));
        const nt::server::AssetCacheRoot root(dir.path());
        AssetBrowser browser(root);
        browser.setTimeline(&model);
        bool switched = false;
        root.evict(1024 * 1024, paths[3], [&] {
            model.setTimeline(std::move(*second.timeline));
            switched = true;
        });
        QVERIFY(switched);
        QVERIFY2(QFileInfo::exists(paths[1]), "new document video was evicted after reset returned");
        QVERIFY2(QFileInfo::exists(paths[2]), "new document audio was evicted after reset returned");
        QVERIFY2(!QFileInfo::exists(paths[0]), "unprotected old file was not evicted");
        QVERIFY(QFileInfo::exists(paths[3]));
    }
    void mediaEvictionPolicy_data() {
        QTest::addColumn<qint64>("budget");
        QTest::addColumn<bool>("evicted");
        QTest::newRow("negative-unlimited") << qint64(-1) << false;
        QTest::newRow("zero-unlimited") << qint64(0) << false;
        QTest::newRow("within-budget") << qint64(4 * 1024 * 1024) << false;
        QTest::newRow("over-budget") << qint64(3 * 1024 * 1024) << true;
    }
    void mediaEvictionPolicy() {
        QFETCH(qint64, budget);
        QFETCH(bool, evicted);
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(QDir(dir.path()).mkpath("locked"));
        QStringList paths;
        for (const auto& name : {"protected.png", "locked/other.png", "old.png", "recent.png",
                                 "locked/fetched.png", ".hidden", "download.part", "download.total", "report.json"}) {
            const auto path = dir.filePath(name);
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            QCOMPARE(file.write(QByteArray(700000, 'b')), 700000);
            QVERIFY(file.setFileTime(QDateTime::fromSecsSinceEpoch(paths.size() + 1),
                                     QFileDevice::FileModificationTime));
            QVERIFY(file.setFileTime(QDateTime::fromSecsSinceEpoch(paths.size() + 1),
                                     QFileDevice::FileAccessTime));
            paths.append(path);
        }
        QLockFile held(dir.filePath("locked/.lock"));
        held.setStaleLockTime(0);
        QVERIFY(held.tryLock(0));
        const nt::server::AssetCacheRoot cache(dir.path());
        nt::assets::MediaProtection protection{cache};
        protection.protect(QDir::current().relativeFilePath(paths[0]));
        cache.evict(budget, paths[4]);
        QCOMPARE(QFileInfo::exists(paths[2]), !evicted);
        for (const auto& path : paths) {
            if (path != paths[2]) { QVERIFY2(QFileInfo::exists(path), qPrintable(path)); }
        }
    }
    void mediaLeasesReleaseWithOwner() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QStringList paths;
        for (const auto& name : {"document.png", "export.png", "new.png"}) {
            const QString path = dir.filePath(name);
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            QCOMPARE(file.write(QByteArray(700000, 'b')), 700000);
            paths.append(path);
        }
        const nt::server::AssetCacheRoot cache(dir.path());
        nt::assets::MediaProtection document(cache);
        document.reset({paths[0]});
        auto exportLeases = nt::assets::MediaProtection::leasePaths(cache, {paths[1]});
        cache.evict(700000, paths[2]);
        QVERIFY(QFileInfo::exists(paths[0]));
        QVERIFY(QFileInfo::exists(paths[1]));
        document.reset({});
        exportLeases.clear();
        cache.evict(700000, paths[2]);
        QVERIFY(!QFileInfo::exists(paths[0]));
        QVERIFY(!QFileInfo::exists(paths[1]));
        QVERIFY(QFileInfo::exists(paths[2]));
    }
    void proxyVideoRetainsOriginalPicturePath() {
        TestHttpServer http;
        QVERIFY(http.base().port() > 0);
        http.setFile("/proxy.mp4", ServedFile{QByteArray(400000, 'p')});
        http.setFile("/original.mp4", ServedFile{QByteArray(700000, 'o')});
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        nt::assets::MediaProtection protection{nt::server::AssetCacheRoot(dir.path())};
        const QJsonObject asset{{"id", "video"}, {"get_url", "/original.mp4"},
            {"size", 700000}, {"content_type", "video/mp4"},
            {"proxy_status", "ready"}, {"proxy_url", "/proxy.mp4?v=proxy1"}};
        http.setJson([asset](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/assets.get") {
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact);
            }
            return QByteArray{};
        });
        const auto media = runOnTestWorker([&] {
            nt::server::SessionRpcClient client(http.base());
            return nt::assets::resolveDroppedMedia(client, asset,
                {{"id", "clip"}, {"mediaType", "video"}}, protection, protection.generation());
        });
        const QString preview = QString::fromStdString(media.mediaPath);
        const QString original = QString::fromStdString(media.originalMediaPath);
        QVERIFY(QFileInfo::exists(preview));
        QVERIFY(QFileInfo::exists(original));
        QVERIFY(preview != original);
        QCOMPARE(media.audioPath, media.originalMediaPath);
    }
    void sourcePlacementQueuesAndSettlesRangedAudio() {
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0},{"id":"a","type":"audio","index":1}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model; model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser(m_testCache.root()); browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model); browser.m_target = clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupiedWorker; clipMedia.m_thread = &occupiedWorker;
        const auto clearWorker = qScopeGuard([&clipMedia] { clipMedia.m_thread.clear(); });
        nt::sourceedit::Placement p;
        p.asset = {{"id", "video"}, {"name", "Take"}, {"content_type", "video/mp4"}, {"duration", 20}};
        p.videoTrackId = "v"; p.audioTrackId = "a"; p.inMs = 1000; p.outMs = 3000; p.mode = "overlap";
        QVERIFY(browser.placeSource(nt::sourceedit::placementToJson(p)));
        QCOMPARE(model.undoStack()->count(), 1); QCOMPARE(model.clipCount(), 2);
        QCOMPARE(clipMedia.m_requests.size(), size_t(2));
        auto completion = std::move(clipMedia.m_requests.back().done); clipMedia.m_requests.clear(); QVERIFY(completion);
        ClipMediaResolver::Result result;
        result.settlement = {{"outcome", "audio"}, {"asset", QJsonObject{{"id", "extracted"}, {"duration", 20}}}};
        completion(result);
        const auto audio = model.clipsJson().last().toObject();
        QCOMPARE(audio.value("status").toString(), QString("generated"));
        QCOMPARE(audio.value("durationMs").toDouble(), 2000.0);
        QCOMPARE(audio.value("inPointMs").toDouble(), 1000.0);
        QCOMPARE(audio.value("outPointMs").toDouble(), 3000.0);
        QCOMPARE(clipMedia.m_requests.size(), size_t(1)); QCOMPARE(model.undoStack()->count(), 1);
        model.undoStack()->undo(); QCOMPARE(model.clipCount(), 0);
        model.undoStack()->redo(); QCOMPARE(model.clipsJson().last().toObject(), audio);
    }
    void linkedAudioTrackedDeletion_data() {
        QTest::addColumn<QString>("outcome");
        QTest::newRow("audio") << QString("audio");
        QTest::newRow("failed") << QString("failed");
    }
    void linkedAudioTrackedDeletion() {
        QFETCH(QString, outcome);
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser(m_testCache.root());
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        browser.m_target = clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        const auto clearWorker = qScopeGuard([&clipMedia] { clipMedia.m_thread.clear(); });
        QVERIFY(browser.drop({{"id", "video"}, {"name", "take.mp4"},
            {"content_type", "video/mp4"}, {"duration", 2}}, "v", 0, "overlap", 0));
        auto completion = std::move(clipMedia.m_requests.back().done);
        clipMedia.m_requests.clear();
        browser.m_target.reset(); clipMedia.m_target.reset();
        QVERIFY(completion);
        QVERIFY(model.commitEdit("Delete clips", model.clipsJson(), {}));
        QCOMPARE(model.clipCount(), 0);
        ClipMediaResolver::Result result;
        result.settlement = {{"outcome", outcome},
            {"asset", QJsonObject{{"id", "extracted-wav"}, {"duration", 1.5}}}};
        // Retain a target only to observe queued media, without starting network work.
        browser.m_target = clipMedia.m_target = nt::server::SaveTarget{};
        completion(result);
        QCOMPARE(model.clipCount(), 0);
        model.undoStack()->undo();
        QCOMPARE(model.clipCount(), 2);
        const auto audio = model.clipsJson().last().toObject();
        QCOMPARE(audio.value("status").toString(), outcome == "audio" ? QString("generated") : QString("failed"));
        if (outcome == "audio") {
            QCOMPARE(audio.value("currentAssetId").toString(), QString("extracted-wav"));
            // The resolver's queued look finds the restored clip and its extracted asset.
            QTRY_COMPARE(clipMedia.m_requests.size(), size_t(1));
        }
        model.undoStack()->redo();
        QCOMPARE(model.clipCount(), 0);
        QCOMPARE(model.undoStack()->count(), 2);
    }
    void linkedAudioLaterHistory_data() {
        QTest::addColumn<QString>("outcome");
        QTest::addColumn<bool>("documentMarker");
        QTest::addColumn<bool>("checkAfterMarkerUndo");
        for (const auto& outcome : {QString("audio"), QString("failed"), QString("silent")}) {
            for (const bool documentMarker : {false, true}) {
                for (const bool checkAfterMarkerUndo : {false, true}) {
                    const auto name = outcome + (documentMarker ? "-document" : "-markers") +
                        (checkAfterMarkerUndo ? "-undo-marker" : "-redo-drop");
                    QTest::newRow(qPrintable(name)) << outcome << documentMarker << checkAfterMarkerUndo;
                }
            }
        }
    }
    void linkedAudioLaterHistory() {
        QFETCH(QString, outcome);
        QFETCH(bool, documentMarker);
        QFETCH(bool, checkAfterMarkerUndo);
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser(m_testCache.root());
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        browser.m_target = clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        QVERIFY(browser.drop({{"id", "video"}, {"name", "take.mp4"},
            {"content_type", "video/mp4"}, {"duration", 2}}, "v", 0, "overlap", 0));
        auto completion = std::move(clipMedia.m_requests.back().done);
        clipMedia.m_requests.clear();
        clipMedia.m_thread.clear();
        browser.m_target.reset(); clipMedia.m_target.reset();
        QVERIFY(completion);
        if (documentMarker) {
            QVERIFY(model.applyEdit("addMarker", {{"timeMs", 500}, {"label", "Later edit"}}));
        } else { model.addMarker(500, "Later edit"); }
        const auto markers = model.markersJson();
        ClipMediaResolver::Result result;
        result.settlement = {{"outcome", outcome},
            {"asset", QJsonObject{{"id", "extracted-wav"}, {"duration", 1.5}}}};
        completion(result);
        QCOMPARE(model.markersJson(), markers);
        model.undoStack()->undo();
        if (!checkAfterMarkerUndo) {
            model.undoStack()->undo();
            QCOMPARE(model.clipCount(), 0);
            model.undoStack()->redo();
        }
        QCOMPARE(model.markersJson().size(), 0);
        if (outcome == "silent") {
            QCOMPARE(model.clipCount(), 1);
            QVERIFY(!model.clipsJson().first().toObject().contains("linkId"));
            QCOMPARE(static_cast<int>(model.root()->tracks.size()), 1);
        } else {
            const auto audio = model.clipsJson().last().toObject();
            QCOMPARE(audio.value("status").toString(), outcome == "failed" ? QString("failed") : QString("generated"));
            if (outcome == "audio") { QCOMPARE(audio.value("currentAssetId").toString(), QString("extracted-wav")); }
        }
        QCOMPARE(model.undoStack()->count(), 2);
        QVERIFY(!clipMedia.m_settlements.isEmpty());
        model.undoStack()->redo();
        QCOMPARE(model.markersJson(), markers);
        if (outcome != "silent") {
            const auto audio = model.clipsJson().last().toObject();
            QCOMPARE(audio.value("status").toString(), outcome == "failed" ? QString("failed") : QString("generated"));
        }
        const auto protection = clipMedia.mediaProtection();
        const auto protectionGeneration = protection->generation();
        auto replacement = nt::parseTimelineJson(model.documentJson());
        QVERIFY(replacement.timeline);
        model.setTimeline(std::move(*replacement.timeline));
        QVERIFY(clipMedia.m_settlements.isEmpty());
        QCOMPARE(clipMedia.mediaProtection(), protection);
        QVERIFY(protection->generation() != protectionGeneration);
    }
    void linkedSilentSettlementPreservesLaterTrack() {
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser(m_testCache.root());
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        browser.m_target = clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupied;
        clipMedia.m_thread = &occupied;
        QVERIFY(browser.drop({{"id", "video"}, {"name", "Silent"}, {"content_type", "video/mp4"},
            {"duration", 2}}, "v", 0, "overlap", 0));
        auto complete = std::move(clipMedia.m_requests.back().done);
        clipMedia.m_requests.clear();
        clipMedia.m_thread.clear();
        browser.m_target.reset(); clipMedia.m_target.reset();
        nt::app::registerEdit("testAddTrack", nt::tracks::addTrackEdit);
        QVERIFY(model.applyEdit("testAddTrack", {{"type", "audio"}}));
        const auto added = model.root()->tracks.back().get().idOr();
        ClipMediaResolver::Result result;
        result.settlement = {{"outcome", "silent"}};
        complete(result);
        QCOMPARE(static_cast<int>(model.root()->tracks.size()), 2);
        QCOMPARE(model.root()->tracks.back().get().idOr(), added);
        QCOMPARE(model.undoStack()->count(), 2);
        model.undoStack()->undo();
        QCOMPARE(static_cast<int>(model.root()->tracks.size()), 1);
        model.undoStack()->redo();
        QCOMPARE(static_cast<int>(model.root()->tracks.size()), 2);
        QCOMPARE(model.root()->tracks.back().get().idOr(), added);
    }

    void documentSwitchProtectsMedia_data() {
        QTest::addColumn<QString>("scenario");
        for (const auto& scenario : {"queued", "running", "new-document"}) {
            QTest::newRow(scenario) << QString(scenario);
        }
    }
    void documentSwitchProtectsMedia() {
        QFETCH(QString, scenario);
        const auto oldBudget = qgetenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB");
        qputenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB", "1");
        const auto restoreBudget = qScopeGuard([oldBudget] {
            if (oldBudget.isNull()) { qunsetenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB"); }
            else { qputenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB", oldBudget); }
        });
        TestHttpServer http;
        QVERIFY(http.base().port() > 0 && http.base().port() != 7777);
        ServedFile download{QByteArray(700000, 'a')};
        download.chunkDelayMs = 10;
        http.setFile("/download.png", download);
        http.setJson([](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/assets.get") {
                const QJsonObject asset{{"id", "download"}, {"get_url", "/download.png"},
                    {"size", 700000}, {"content_type", "image/png"}};
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact);
            }
            return QByteArray{};
        });
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QStringList paths;
        for (const auto& name : {"old.mp4", "loaded.mp4", "loaded.wav"}) {
            const auto path = dir.filePath(name);
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            QCOMPARE(file.write(QByteArray(700000, 'b')), 700000);
            QVERIFY(file.setFileTime(QDateTime::fromSecsSinceEpoch(1), QFileDevice::FileModificationTime));
            paths.append(path);
        }
        const auto document = [] {
            return nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
                "tracks":[{"id":"v","type":"video","index":0}],
                "clips":[{"id":"loaded","trackId":"v","mediaType":"video","durationMs":2000}]})");
        };
        auto first = document();
        auto second = document();
        QVERIFY(first.timeline);
        QVERIFY(second.timeline);
        first.timeline->clips.front().mediaPath = paths[0].toStdString();
        second.timeline->clips.front().mediaPath = paths[1].toStdString();
        second.timeline->clips.front().audioPath = paths[2].toStdString();
        TimelineModel model;
        model.setTimeline(std::move(*first.timeline));
        AssetBrowser browser{nt::server::AssetCacheRoot(dir.path())};
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        nt::server::SaveTarget target;
        target.server = http.base();
        target.backupDir = dir.filePath("server/user/timelines");
        browser.m_target = clipMedia.m_target = target;
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        const auto clearWorker = qScopeGuard([&clipMedia] { clipMedia.m_thread.clear(); });
        const auto queue = [&] {
            clipMedia.queueMedia({{"id", "download"}, {"get_url", "/download.png"},
                {"size", 700000}, {"content_type", "image/png"}},
                {{"id", "download"}, {"mediaType", "image"}, {"currentAssetId", "download"}},
                model.documentGeneration());
        };
        queue();
        QCOMPARE(clipMedia.m_requests.size(), size_t(1));
        auto request = std::move(clipMedia.m_requests.front());
        clipMedia.m_requests.clear();
        const auto runOnWorker = [&clipMedia](ClipMediaResolver::Request& req) {
            auto host = clipMedia.resolveHost();
            const auto targetSnapshot = clipMedia.m_target;
            return runOnTestWorker([&req, host = std::move(host), targetSnapshot] {
                ClipMediaResolver::RequestContext ctx{host, targetSnapshot, {}, nullptr};
                return req.work(ctx);
            });
        };
        ClipMediaResolver::Result result;
        if (scenario == "running") {
            auto host = clipMedia.resolveHost();
            const auto targetSnapshot = clipMedia.m_target;
            auto worker = std::unique_ptr<QThread>(QThread::create([&request, &result, host = std::move(host), targetSnapshot] {
                ClipMediaResolver::RequestContext ctx{host, targetSnapshot, {}, nullptr};
                result = request.work(ctx);
            }));
            const auto finishWorker = qScopeGuard([&worker] { worker->requestInterruption(); worker->wait(); });
            worker->start();
            QTRY_VERIFY(http.countRequests("GET", "/download.png") > 0);
            QVERIFY(!worker->isFinished());
            model.setTimeline(std::move(*second.timeline));
            QTRY_VERIFY_WITH_TIMEOUT(worker->isFinished(), 15000);
            worker->wait();
            QVERIFY(result.media);
            QVERIFY(QFileInfo::exists(QString::fromStdString(result.media->mediaPath)));
            QVERIFY2(!QFileInfo::exists(paths[0]), "running fetch did not evict unprotected old media");
        } else {
            model.setTimeline(std::move(*second.timeline));
            result = runOnWorker(request);
        }
        if (request.done) { request.done(result); }
        for (const auto& path : {paths[1], paths[2]}) {
            QVERIFY2(QFileInfo::exists(path), qPrintable("new document media was evicted: " + path));
        }
        QCOMPARE(QString::fromStdString(model.timeline().clips.front().mediaPath), paths[1]);
        QCOMPARE(QString::fromStdString(model.timeline().clips.front().audioPath), paths[2]);
        if (scenario != "running") {
            QVERIFY(!result.media);
            QCOMPARE(http.countRequests("GET", "/download.png"), 0);
        }
        if (scenario == "new-document") {
            queue();
            auto current = std::move(clipMedia.m_requests.front());
            clipMedia.m_requests.clear();
            const auto media = runOnWorker(current);
            QVERIFY(media.media);
            QVERIFY(QFileInfo::exists(QString::fromStdString(media.media->mediaPath)));
            QVERIFY(!QFileInfo::exists(paths[0]));
            QVERIFY(QFileInfo::exists(paths[1]));
            QVERIFY(QFileInfo::exists(paths[2]));
        }
    }
    void dropMediaSurvivesEviction_data() {
        QTest::addColumn<QString>("scenario");
        for (const auto& scenario : {"sequential", "extracted-audio", "open-document"}) {
            QTest::newRow(scenario) << QString(scenario);
        }
    }
    void dropMediaSurvivesEviction() {
        QFETCH(QString, scenario);
        const auto oldBudget = qgetenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB");
        qputenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB", "1");
        const auto restoreBudget = qScopeGuard([oldBudget] {
            if (oldBudget.isNull()) { qunsetenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB"); }
            else { qputenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB", oldBudget); }
        });
        TestHttpServer http;
        QVERIFY(http.base().port() > 0 && http.base().port() != 7777);
        http.setFile("/first.mp4", ServedFile{QByteArray(700000, 'a')});
        http.setFile("/second.wav", ServedFile{QByteArray(700000, 'b')});
        http.setJson([scenario](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/assets.get") {
                const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                const auto id = input.value("id").toString();
                const QJsonObject asset = id == "first"
                    ? QJsonObject{{"id", "first"}, {"get_url", "/first.mp4"}, {"size", 700000},
                        {"content_type", scenario == "extracted-audio" ? "video/mp4" : "image/png"}}
                    : QJsonObject{{"id", "second"}, {"get_url", "/second.wav"}, {"size", 700000},
                        {"content_type", scenario == "extracted-audio" ? "audio/wav" : "image/png"}};
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact);
            }
            return QByteArray{};
        });
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0}],
            "clips":[{"id":"loaded","trackId":"v","mediaType":"video","durationMs":2000}]})");
        QVERIFY(parsed.timeline);
        QStringList paths;
        if (scenario == "open-document") {
            for (const auto& name : {"loaded.mp4", "loaded.wav"}) {
                const auto path = dir.filePath(name);
                QFile file(path);
                QVERIFY(file.open(QIODevice::WriteOnly));
                QCOMPARE(file.write(QByteArray(700000, 'c')), 700000);
                paths.append(path);
            }
            parsed.timeline->clips.front().mediaPath = paths[0].toStdString();
            parsed.timeline->clips.front().audioPath = paths[1].toStdString();
        }
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser{nt::server::AssetCacheRoot(dir.path())};
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        nt::server::SaveTarget target;
        target.server = http.base();
        target.backupDir = dir.filePath("server/user/timelines");
        browser.m_target = clipMedia.m_target = target;
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        const auto queue = [&](const QString& id, const QString& type, const QString& url) {
            const QJsonObject asset{{"id", id}, {"get_url", url}, {"size", 700000},
                {"content_type", type == "audio" ? "audio/wav" : "video/mp4"}};
            clipMedia.queueMedia(asset, {{"id", id}, {"mediaType", type}, {"currentAssetId", id}},
                model.documentGeneration());
        };
        if (scenario != "open-document") { queue("first", scenario == "extracted-audio" ? "video" : "image", "/first.mp4"); }
        queue("second", scenario == "extracted-audio" ? "audio" : "image", "/second.wav");
        auto requests = std::move(clipMedia.m_requests);
        clipMedia.m_thread.clear();
        auto host = clipMedia.resolveHost();
        const auto targetSnapshot = clipMedia.m_target;
        for (auto& request : requests) {
            const auto result = runOnTestWorker([&request, host, targetSnapshot] {
                ClipMediaResolver::RequestContext ctx{host, targetSnapshot, {}, nullptr};
                return request.work(ctx);
            });
            QVERIFY(result.media);
            const auto path = QString::fromStdString(result.media->mediaType == nt::MediaType::Audio
                ? result.media->audioPath : result.media->mediaPath);
            QVERIFY2(QFileInfo::exists(path), qPrintable(path));
            if (result.media->mediaType == nt::MediaType::Video) {
                QCOMPARE(result.media->originalMediaPath, result.media->audioPath);
            } else if (result.media->mediaType == nt::MediaType::Image) {
                QCOMPARE(result.media->originalMediaPath, result.media->mediaPath);
            }
            paths.append(path);
            if (request.done) { request.done(result); }
        }
        for (const auto& path : paths) {
            QVERIFY2(QFileInfo::exists(path), qPrintable("open document media was evicted: " + path));
        }
    }
    void droppedModel3dQueuesAndRegistersMedia() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        TestHttpServer http;
        const QByteArray glb("glTF\x02\x00\x00\x00\x0c\x00\x00\x00", 12);
        http.setFile("/scene.glb", ServedFile(glb));
        const QJsonObject asset{{"id", "m3d-asset"}, {"name", "scene.glb"}, {"get_url", "/scene.glb"},
            {"size", glb.size()}, {"content_type", "model/gltf-binary"}};
        http.setJson([asset](const QByteArray& path, const QUrl&) {
            if (path == "/trpc/assets.get") {
                return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact);
            }
            return QByteArray{};
        });
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,"tracks":[{"id":"v","type":"video","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser{nt::server::AssetCacheRoot(dir.path())};
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        nt::server::SaveTarget target;
        target.server = http.base();
        target.backupDir = dir.filePath("server/user/timelines");
        browser.m_target = clipMedia.m_target = target;
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        QVERIFY(browser.drop(asset.toVariantMap(), "v", 0, "overlap", 0));
        QCOMPARE(clipMedia.m_requests.size(), std::size_t{1});
        auto requests = std::move(clipMedia.m_requests);
        clipMedia.m_thread.clear();
        auto host = clipMedia.resolveHost();
        const auto targetSnapshot = clipMedia.m_target;
        const auto result = runOnTestWorker([&requests, host, targetSnapshot] {
            ClipMediaResolver::RequestContext ctx{host, targetSnapshot, {}, nullptr};
            return requests.front().work(ctx);
        });
        QVERIFY(result.media);
        QCOMPARE(result.media->mediaType, nt::MediaType::Model3d);
        QVERIFY(!result.media->mediaPath.empty());
        QCOMPARE(result.media->originalMediaPath, result.media->mediaPath);
        QVERIFY(result.media->audioPath.empty());
        QVERIFY(QFileInfo::exists(QString::fromStdString(result.media->mediaPath)));
        requests.front().done(result);
        QCOMPARE(model.timeline().clips.size(), std::size_t{1});
        QCOMPARE(model.timeline().clips.front().mediaPath, result.media->mediaPath);
    }
    void linkedAudioHistory_data() {
        QTest::addColumn<QString>("scenario");
        for (const auto& scenario : {"audio", "undone", "silent", "later", "later-undone", "deleted"}) {
            QTest::newRow(scenario) << QString(scenario);
        }
    }
    void linkedAudioHistory() {
        QFETCH(QString, scenario);
        const auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        const auto before = model.documentObject();  // json-boundary: whole-document comparison  // json-boundary: whole-document comparison
        AssetBrowser browser(m_testCache.root());
        browser.setTimeline(&model);
        auto& clipMedia = *ClipMediaResolver::forTimeline(&model);
        browser.m_target = clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        QVERIFY(browser.drop({{"id", "video"}, {"name", "take.mp4"},
            {"content_type", "video/mp4"}, {"duration", 2}}, "v", 0, "overlap", 0));
        // Run the queued completion deterministically without a server or decoder.
        QVERIFY(!clipMedia.m_requests.empty());
        auto completion = std::move(clipMedia.m_requests.back().done);
        clipMedia.m_requests.clear();
        clipMedia.m_thread.clear();
        browser.m_target.reset(); clipMedia.m_target.reset();
        QVERIFY(completion);
        const bool later = scenario.startsWith("later");
        if (later) { model.addMarker(500, "Later edit"); }
        if (scenario == "undone" || scenario == "later-undone") { model.undoStack()->undo(); }
        if (scenario == "deleted") { model.replaceClips({}); }
        const auto atSettlement = model.documentObject();  // json-boundary: whole-document comparison
        ClipMediaResolver::Result result;
        result.settlement = {{"outcome", scenario == "silent" ? "silent" : "audio"},
            {"asset", QJsonObject{{"id", "extracted-wav"}, {"duration", 1.5}}}};
        completion(result);
        if (scenario == "deleted") {
            QCOMPARE(model.clipsJson().size(), 0);
            return;
        }
        if (scenario == "undone") { QCOMPARE(model.documentObject(), atSettlement); }  // json-boundary: whole-document comparison
        if (!later) {
            if (scenario != "undone") { model.undoStack()->undo(); }
            QCOMPARE(model.documentObject(), before);  // json-boundary: whole-document comparison  // json-boundary: whole-document comparison
            model.undoStack()->redo();
        } else {
            QCOMPARE(model.documentObject().value("markers"), atSettlement.value("markers"));  // json-boundary: whole-document comparison
        }
        const auto clips = model.clipsJson();
        if (scenario == "silent") {
            QCOMPARE(clips.size(), 1);
            QVERIFY(!clips.first().toObject().contains("linkId"));
            QCOMPARE(static_cast<int>(model.root()->tracks.size()), 1);
        } else {
            const auto audio = clips.last().toObject();
            QCOMPARE(audio.value("status").toString(), QString("generated"));
            QCOMPARE(audio.value("currentAssetId").toString(), QString("extracted-wav"));
        }
        QCOMPARE(model.undoStack()->count(), later ? 2 : 1);
    }
    void batchedLinkedAudioSettlesAllClips() {
        const auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0},{"id":"a","type":"audio","index":1}],"clips":[]})");
        QVERIFY(parsed.timeline.has_value());
        if (!parsed.timeline) { return; }
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        const auto before = model.documentObject();  // json-boundary: whole-document comparison
        auto& clipMedia = *ClipMediaResolver::attach(model, m_testCache.root());
        clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        const auto clearWorker = qScopeGuard([&clipMedia] { clipMedia.m_thread.clear(); });

        // Fold 3 video + linked audio pairs into one undo entry (as TimelineMcpHost::closeMacro does).
        QJsonArray clips;
        for (int i = 0; i < 3; ++i) {
            const QString n = QString::number(i + 1);
            clips.append(QJsonObject{{"id", "vid-" + n}, {"trackId", "v"}, {"name", "v" + n},
                {"startMs", i * 2000}, {"durationMs", 2000}, {"mediaType", "video"},
                {"currentAssetId", "asset-v" + n}, {"linkId", "link-" + n}, {"status", "generated"}});
            clips.append(QJsonObject{{"id", "aud-" + n}, {"trackId", "a"}, {"name", "a" + n},
                {"startMs", i * 2000}, {"durationMs", 2000}, {"mediaType", "audio"},
                {"sourceType", "imported"}, {"linkId", "link-" + n}, {"status", "generating"}});
        }
        auto after = before;
        after.insert("clips", clips);
        QVERIFY(model.applyEdit(QStringLiteral("assistant.foldedCommand"), {{QStringLiteral("document"), after}}) != 0);

        // Expect 3 video media requests followed by 3 linked audio extraction requests; settle the 3 audio ones.
        QCOMPARE(clipMedia.m_requests.size(), std::size_t{6});
        auto requests = std::move(clipMedia.m_requests);
        clipMedia.m_requests.clear();
        clipMedia.m_thread.clear();
        clipMedia.m_target.reset();
        for (std::size_t i = 0; i < 3; ++i) {
            ClipMediaResolver::Result result;
            result.settlement = {{"outcome", "audio"},
                {"asset", QJsonObject{{"id", QStringLiteral("wav-%1").arg(static_cast<int>(i + 1))}, {"duration", 2.0}}}};
            requests[3 + i].done(result);
        }

        // Every single audio clip in the batch must be settled (not only the last one).
        for (int i = 0; i < 3; ++i) {
            const auto* clip = model.findClip(QStringLiteral("aud-%1").arg(i + 1));
            QVERIFY(clip != nullptr);
            QCOMPARE(clip->node.get().statusOr(), QStringLiteral("generated"));
            QCOMPARE(clip->node.get().currentAssetIdOr(), QStringLiteral("wav-%1").arg(i + 1));
        }
        model.undoStack()->undo();
        QCOMPARE(model.documentObject(), before);  // json-boundary: whole-document comparison
        model.undoStack()->redo();
        for (int i = 0; i < 3; ++i) {
            const auto* clip = model.findClip(QStringLiteral("aud-%1").arg(i + 1));
            QVERIFY(clip != nullptr);
            QCOMPARE(clip->node.get().statusOr(), QStringLiteral("generated"));
            QCOMPARE(clip->node.get().currentAssetIdOr(), QStringLiteral("wav-%1").arg(i + 1));
        }
    }
    void reopenedGeneratingAudioRecovers() {
        const auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"v","type":"video","index":0},{"id":"a","type":"audio","index":1}],
            "clips":[
                {"id":"vid-1","trackId":"v","name":"v1","startMs":0,"durationMs":2000,"mediaType":"video","currentAssetId":"asset-v1","linkId":"link-1","status":"generated"},
                {"id":"aud-1","trackId":"a","name":"a1","startMs":0,"durationMs":2000,"mediaType":"audio","sourceType":"imported","linkId":"link-1","status":"generating"}
            ]})");
        QVERIFY(parsed.timeline.has_value());
        if (!parsed.timeline) { return; }
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        auto& clipMedia = *ClipMediaResolver::attach(model, m_testCache.root());
        clipMedia.m_target = nt::server::SaveTarget{};
        QThread occupiedWorker;
        clipMedia.m_thread = &occupiedWorker;
        const auto clearWorker = qScopeGuard([&clipMedia] { clipMedia.m_thread.clear(); });

        clipMedia.resolvePending();
        QVERIFY(!clipMedia.m_requests.empty());
        auto completion = std::move(clipMedia.m_requests.back().done);
        clipMedia.m_requests.clear();
        clipMedia.m_thread.clear();
        clipMedia.m_target.reset();

        ClipMediaResolver::Result result;
        result.settlement = {{"outcome", "audio"}, {"asset", QJsonObject{{"id", "recovered-wav"}, {"duration", 2.0}}}};
        completion(result);
        const auto* clip = model.findClip(QStringLiteral("aud-1"));
        QVERIFY(clip != nullptr);
        QCOMPARE(clip->node.get().statusOr(), QStringLiteral("generated"));
        QCOMPARE(clip->node.get().currentAssetIdOr(), QStringLiteral("recovered-wav"));
    }
    void queuedImportsKeepDestination_data() {
        QTest::addColumn<QString>("folder");
        QTest::addColumn<QString>("project");
        QTest::addColumn<QString>("nextFolder");
        QTest::addColumn<QString>("nextProject");
        QTest::newRow("folder-navigation") << QString("A") << QString("project-A") << QString("B") << QString("project-A");
        QTest::newRow("project-switch") << QString("A") << QString("project-A") << QString("A") << QString("project-B");
        QTest::newRow("home-to-folder-and-project") << QString() << QString() << QString("B") << QString("project-B");
    }
    void queuedImportsKeepDestination() {
        QFETCH(QString, folder);
        QFETCH(QString, project);
        QFETCH(QString, nextFolder);
        QFETCH(QString, nextProject);
        TimelineModel original;
        TimelineModel replacement;
        const auto document = [](const QString& projectId) {
            return QJsonDocument(QJsonObject{{"fps", 30}, {"width", 640}, {"height", 360},
                {"durationMs", 1000}, {"projectId", projectId}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}}).toJson();
        };
        auto first = nt::parseTimelineJson(document(project));
        auto second = nt::parseTimelineJson(document(nextProject));
        QVERIFY(first.timeline);
        QVERIFY(second.timeline);
        original.setTimeline(std::move(*first.timeline));
        replacement.setTimeline(std::move(*second.timeline));
        QThread occupiedWorker; // Hold uploads in the queue without starting a server or thread.
        AssetBrowser browser(m_testCache.root());
        browser.m_target = nt::server::SaveTarget{};
        browser.m_thread = &occupiedWorker;
        browser.setTimeline(&original);
        browser.setFolderId(folder);
        browser.importFiles({QUrl::fromLocalFile("/first.wav"), QUrl::fromLocalFile("/second.wav")});
        const auto firstUpload = browser.takeNextImport();
        QCOMPARE(firstUpload.file, QString("/first.wav"));
        QCOMPARE(firstUpload.folder, folder);
        QCOMPARE(firstUpload.fields.value("parent_id").toString(), folder);
        QCOMPARE(firstUpload.fields.value("project_id").toString(), project);
        browser.setFolderId(nextFolder);
        browser.setTimeline(&replacement);
        const auto secondUpload = browser.takeNextImport();
        QCOMPARE(secondUpload.file, QString("/second.wav"));
        QCOMPARE(secondUpload.folder, folder);
        QCOMPARE(secondUpload.fields, firstUpload.fields);
        QCOMPARE(secondUpload.fields.contains("parent_id"), !folder.isEmpty());
        QCOMPARE(secondUpload.fields.contains("project_id"), !project.isEmpty());
        browser.m_thread.clear();
    }
    void foldersOpenWithKeyboardAndMouse() {
        AssetBrowser browser(m_testCache.root());
        QVERIFY2(browser.property("folderId").isValid(), "AssetBrowser must expose current folderId");
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/Media/qml/AssetItem.qml"));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.createWithInitialProperties({
            {"asset", QVariantMap{{"id", "footage"}, {"name", "Footage"}, {"content_type", "folder"}}},
            {"browser", QVariant::fromValue(&browser)}, {"width", 84}, {"height", 84}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* tile = qobject_cast<QQuickItem*>(object.get());
        QVERIFY(tile);
        QQuickWindow window;
        window.resize(120, 120);
        tile->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        tile->forceActiveFocus();
        QTest::keyClick(&window, Qt::Key_Return);
        QCOMPARE(browser.property("folderId").toString(), QString("footage"));
        QVERIFY(QMetaObject::invokeMethod(&browser, "openFolder", Q_ARG(QString, "nested")));
        QCOMPARE(browser.property("folderId").toString(), QString("nested"));
        QVERIFY(QMetaObject::invokeMethod(&browser, "goUp"));
        QCOMPARE(browser.property("folderId").toString(), QString("footage"));
        QVERIFY(QMetaObject::invokeMethod(&browser, "goUp"));
        QCOMPARE(browser.property("folderId").toString(), QString());
        QTest::mouseDClick(&window, Qt::LeftButton, {}, QPoint(40, 40));
        QCOMPARE(browser.property("folderId").toString(), QString("footage"));
        TimelineModel model;
        browser.setTimeline(&model);
        QVERIFY(!browser.drop({{"id", "footage"}, {"content_type", "folder"}}, "", 0, "overlap", 0));
        QCOMPARE(model.undoStack()->count(), 0);
    }
    void noServer() {
        AssetBrowser browser(m_testCache.root());
        QVERIFY(!browser.configured());
        QVERIFY(!browser.busy());
        QVERIFY(browser.assets().isEmpty());
        browser.importFiles({QUrl::fromLocalFile("/missing.mp4")});
        QVERIFY(!browser.busy());
    }
    void panelAndLaneDrop() {
        TimelineModel model;
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,"durationMs":20000,
            "tracks":[{"id":"v","name":"Video","type":"video","index":0}],"clips":[]})");
        QVERIFY(parsed.timeline);
        model.setTimeline(std::move(*parsed.timeline));
        PlaybackClock clock;
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/Timeline/qml/TimelineEditor.qml"));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> editor(component.createWithInitialProperties({
            {"timeline", QVariant::fromValue(&model)}, {"clock", QVariant::fromValue(&clock)},
            {"width", 1400}, {"height", 900}}));
        QVERIFY2(editor, qPrintable(component.errorString()));
        auto* root = qobject_cast<QQuickItem*>(editor.get());
        QVERIFY(root);
        QQuickWindow window;
        window.resize(1400, 900);
        root->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        auto* dockStore = root->findChild<QObject*>("dockLayoutStore");
        QVERIFY(dockStore);
        QVERIFY(QMetaObject::invokeMethod(dockStore, "dispatch", Q_ARG(QVariantMap,
            (QVariantMap{{"type", "reveal"}, {"panelId", "assets"}}))));
        QTRY_VERIFY(itemNamed(root, "assetExplorer"));
        QTRY_VERIFY(itemNamed(root, "assetDropOverlay"));
        QTRY_VERIFY(itemNamed(root, "timelineScriptPanel"));
        QTRY_VERIFY(itemNamed(root, "timelineStoryboardPanel"));
        auto* story = itemNamed(root, "timelineScriptPanel");
        QVERIFY(itemNamed(story, "storyWorkspaceEditor"));
        // The shared StoryWorkspace from NodeTool.Storyboard holds each panel's drafts.
        for (const auto& [name, drafts] : {std::pair{"timelineStoryboardPanel", "storyboardDrafts"}, std::pair{"timelineScriptPanel", "scriptDrafts"}}) {
            auto* workspace = itemNamed(root, name)->findChild<QObject*>(drafts);
            QVERIFY(workspace);
            QCOMPARE(QString(workspace->metaObject()->className()), QString("StoryWorkspace"));
            QVERIFY(workspace->property("controller").value<QObject*>());
        }
        for (auto* child : story->findChildren<QObject*>()) {
            const auto text = child->property("text").toString();
            QVERIFY(text != "Production" && text != "Workspace");
        }
        auto* panel = itemNamed(root, "assetExplorer");
        auto* overlay = itemNamed(root, "assetDropOverlay");
        QTRY_VERIFY(panel->property("timeline").value<QObject*>() == &model);
        QTRY_VERIFY(overlay->property("region").value<QObject*>());
        QVERIFY(panel->width() > 0);
        QVERIFY(panel->height() > 0);
        QVERIFY(itemNamed(root, "assetImportButton"));
        QVERIFY(!itemNamed(root, "assetImportButton")->isEnabled());
        QVariant applied;
        const QVariant asset = QVariantMap{{"id", "picture"}, {"name", "still.png"}, {"content_type", "image/png"}};
        QVERIFY(QMetaObject::invokeMethod(overlay, "dropAt", Q_RETURN_ARG(QVariant, applied),
            Q_ARG(QVariant, asset), Q_ARG(QVariant, 30), Q_ARG(QVariant, 20)));
        QVERIFY2(applied.toBool(), "asset overlay must resolve the lane without shared-file changes");
        QCOMPARE(model.clipCount(), 1);
        QCOMPARE(model.clipsJson().first().toObject().value("trackId").toString(), QString("v"));
        QCOMPARE(model.undoStack()->count(), 1);
        model.undoStack()->undo();
        QCOMPARE(model.clipCount(), 0);
    }
    void libraryDragToTimeline_data() {
        QTest::addColumn<bool>("newTrack");
        QTest::addColumn<bool>("locked");
        QTest::addColumn<bool>("resizeDock");
        QTest::addColumn<int>("trackCount");
        QTest::newRow("existing-track") << false << false << false << 1;
        QTest::newRow("new-track") << true << false << false << 1;
        QTest::newRow("empty-timeline") << true << false << false << 0;
        QTest::newRow("locked-track") << false << true << false << 1;
        QTest::newRow("resized-timeline-dock") << false << false << true << 1;
        QTest::newRow("resized-new-track") << true << false << true << 1;
        QTest::newRow("new-track-in-full-viewport") << true << false << false << 12;
    }
    void libraryDragToTimeline() {
        QFETCH(bool, newTrack);
        QFETCH(bool, locked);
        QFETCH(bool, resizeDock);
        QFETCH(int, trackCount);
        QTemporaryDir preferences;
        const auto oldPreferences = qgetenv("NODETOOL_TIMELINE_PREFERENCES");
        qputenv("NODETOOL_TIMELINE_PREFERENCES", (preferences.path() + "/settings.ini").toUtf8());
        const auto restorePreferences = qScopeGuard([oldPreferences] {
            if (oldPreferences.isNull()) { qunsetenv("NODETOOL_TIMELINE_PREFERENCES"); }
            else { qputenv("NODETOOL_TIMELINE_PREFERENCES", oldPreferences); }
        });
        TimelineModel model;
        QJsonObject document{{"fps", 30}, {"width", 640}, {"height", 360}, {"durationMs", 20000},
            {"clips", QJsonArray{}}};
        QJsonArray tracks;
        for (int i = 0; i < trackCount; ++i) {
            tracks.append(QJsonObject{{"id", i == 0 ? QString("v") : QString("v%1").arg(i)},
                {"name", "Video"}, {"type", "video"}, {"index", i}, {"locked", locked}});
        }
        document.insert("tracks", tracks);
        auto parsed = nt::parseTimelineJson(QJsonDocument(document).toJson());
        QVERIFY(parsed.timeline);
        model.setTimeline(std::move(*parsed.timeline));
        const auto before = model.documentJson();
        const auto undoCount = model.undoStack()->count();
        PlaybackClock clock;
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/Timeline/qml/TimelineEditor.qml"));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> editor(component.createWithInitialProperties({
            {"timeline", QVariant::fromValue(&model)}, {"clock", QVariant::fromValue(&clock)},
            {"width", 1400}, {"height", 900}}));
        QVERIFY2(editor, qPrintable(component.errorString()));
        auto* root = qobject_cast<QQuickItem*>(editor.get());
        QVERIFY(root);
        QQuickWindow window;
        window.resize(1400, 900);
        root->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        auto* dockStore = root->findChild<QObject*>("dockLayoutStore");
        QVERIFY(dockStore);
        QVERIFY(QMetaObject::invokeMethod(dockStore, "dispatch", Q_ARG(QVariantMap,
            (QVariantMap{{"type", "reveal"}, {"panelId", "assets"}}))));
        QTRY_VERIFY(itemNamed(root, "assetExplorer"));
        auto* explorer = itemNamed(root, "assetExplorer");
        auto* browser = explorer->findChild<AssetBrowser*>();
        QVERIFY(browser);
        browser->applyAssets(QJsonArray{QJsonObject{{"id", "picture"}, {"name", "still.png"}, {"content_type", "image/png"}}});
        auto* grid = itemNamed(root, "libraryGrid");
        QVERIFY(grid);
        QTRY_VERIFY(grid->isVisible());
        QTRY_VERIFY(!grid->childItems().isEmpty());
        auto* lanes = itemNamed(root, "lanesViewport");
        QVERIFY(lanes);
        if (resizeDock) {
            auto* store = root->findChild<QObject*>("dockLayoutStore");
            QVERIFY(store);
            const auto oldTop = lanes->mapToScene(QPointF()).y();
            QVERIFY(QMetaObject::invokeMethod(store, "dispatch", Q_ARG(QVariantMap,
                (QVariantMap{{"type", "resize"}, {"region", "bottom"}, {"size", 450}}))));
            QTRY_VERIFY(lanes->mapToScene(QPointF()).y() < oldTop);
        }
        const auto from = grid->mapToScene(QPointF(40, 40)).toPoint();
        const auto to = lanes->mapToScene(QPointF(60, newTrack ? lanes->height() - 20 : 20)).toPoint();
        QVERIFY(window.contentItem()->contains(from));
        QVERIFY(window.contentItem()->contains(to));
        QTest::mousePress(&window, Qt::LeftButton, {}, from);
        for (int step = 1; step <= 30; ++step) {
            QTest::mouseMove(&window, from + (to - from) * step / 30, 10);
        }
        auto* preview = itemNamed(window.contentItem(), "assetDragPreview");
        QVERIFY(preview);
        QTRY_VERIFY(preview->isVisible());
        QVERIFY(preview->parentItem()->parentItem()->parentItem() == window.contentItem());
        QVERIFY(preview->x() >= 0);
        QVERIFY(preview->y() >= 0);
        QVERIFY(preview->x() + preview->width() <= window.width());
        QVERIFY(preview->y() + preview->height() <= window.height());
        auto* source = itemNamed(root, "libraryAsset_picture");
        QVERIFY(source);
        QTRY_COMPARE(source->property("dropAllowed").toBool(), !locked);
        auto* pointer = source->findChild<QObject*>("assetDragPointer");
        QVERIFY(pointer);
        QCOMPARE(pointer->property("cursorShape").toInt(), int(locked ? Qt::ForbiddenCursor : Qt::DragCopyCursor));
        QTRY_COMPARE(window.cursor().shape(), locked ? Qt::ForbiddenCursor : Qt::DragCopyCursor);
        QTest::mouseRelease(&window, Qt::LeftButton, {}, to);
        QTRY_VERIFY(!itemNamed(window.contentItem(), "assetDragPreview"));
        if (locked) {
            QCOMPARE(model.documentJson(), before);
            QCOMPARE(model.undoStack()->count(), undoCount);
            QVERIFY(browser->error().contains("locked"));
            return;
        }
        QTRY_COMPARE(model.clipCount(), 1);
        QCOMPARE(model.tracks()->rowCount(), trackCount + (newTrack ? 1 : 0));
        const auto clip = model.clipsJson().first().toObject();
        QCOMPARE(clip.value("currentAssetId").toString(), QString("picture"));
        QCOMPARE(clip.value("trackId").toString() == "v", !newTrack);
        QCOMPARE(model.undoStack()->count(), undoCount + 1);
        model.undoStack()->undo();
        QCOMPARE(model.documentJson(), before);
        model.undoStack()->redo();
        QCOMPARE(model.clipCount(), 1);
    }
    // Match Frame finds an asset's folder by asking for that one asset.
    void locateAssetReportsTheAsset() {
        TestHttpServer http;
        http.setJson([](const QByteArray&, const QUrl& url) {
            const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
            if (input.value("id") != "known") {
                return QJsonDocument(QJsonObject{{"error", QJsonObject{{"message", "Not found"}}}}).toJson();
            }
            const QJsonObject asset{{"id", "known"}, {"name", "Take"}, {"parent_id", "folder-1"}, {"content_type", "video/mp4"}};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson();
        });
        AssetBrowser browser(m_testCache.root());
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        QSignalSpy located(&browser, &AssetBrowser::assetLocated);
        browser.locateAsset("known");
        QTRY_COMPARE(located.size(), 1);
        const auto asset = located.first().first().toMap();
        QCOMPARE(asset.value("id").toString(), QString("known"));
        QCOMPARE(asset.value("parent_id").toString(), QString("folder-1"));
        browser.locateAsset("gone");
        QTRY_VERIFY(!browser.busy());
        QCOMPARE(located.size(), 1);
        AssetBrowser noServer(m_testCache.root());
        QSignalSpy nothing(&noServer, &AssetBrowser::assetLocated);
        noServer.locateAsset("known");
        QVERIFY(!noServer.busy());
        QCOMPARE(nothing.size(), 0);
    }
    void workspacePushRefreshesRows() {
        TestHttpServer http;
        QJsonArray rows{QJsonObject{{"id", "a"}, {"name", "take.mp4"}, {"content_type", "video/mp4"}, {"parent_id", ""}}};
        http.setJson([&](const QByteArray& path, const QUrl&) {
            if (path != "/trpc/assets.search") { return QByteArray(); }
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonObject{
                {"assets", rows}, {"next_cursor", QJsonValue::Null}}}}}}).toJson();
        });
        QTemporaryDir cache;
        QUndoStack undo;
        const QJsonObject raw{{"id", "seq"}};
        nt::server::AutosaveController save(nt::server::AssetCacheRoot(cache.path()), {http.base(), {}, "seq", cache.path(), {}}, &undo, [&] { return nt::server::rootFromJson(raw); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        AssetBrowser browser(m_testCache.root());
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        browser.setAutosave(&save);
        const auto searches = [&] { return http.countRequests("GET", "/trpc/assets.search"); };
        // A view that never listed has nothing to refresh.
        emit save.workspaceFilesChanged("ws-1");
        QTest::qWait(50);
        QCOMPARE(searches(), 0);
        browser.refresh();
        QTRY_COMPARE(browser.assetModel()->rowCount(), 1);
        QTRY_VERIFY(!browser.busy());
        // An outside rename and an outside delete: the next push shows both.
        rows = {QJsonObject{{"id", "a"}, {"name", "renamed.mp4"}, {"content_type", "video/mp4"}, {"parent_id", ""}, {"offline", true}}};
        // Unknown workspace: every push refreshes.
        emit save.workspaceFilesChanged("ws-other");
        QTRY_COMPARE(searches(), 2);
        QTRY_VERIFY(!browser.busy());
        QCOMPARE(browser.assetModel()->get("a").value("name").toString(), QString("renamed.mp4"));
        QVERIFY(browser.assetModel()->get("a").value("offline").toBool());
        // Known workspace: only its own pushes refresh.
        browser.setFolderWorkspaceId("ws-1");
        emit save.workspaceFilesChanged("ws-other");
        QTest::qWait(50);
        QCOMPARE(searches(), 2);
        emit save.workspaceFilesChanged("ws-1");
        QTRY_COMPARE(searches(), 3);
        QTRY_VERIFY(!browser.busy());
        browser.setAutosave(nullptr);
        emit save.workspaceFilesChanged("ws-1");
        QTest::qWait(50);
        QCOMPARE(searches(), 3);
    }
    void projectListsItsDirectories() {
        // In a project the Library lists one directory of the project folder through assets.list,
        // as the web Library does. Directories have no rows, so assets.search would never return them.
        TestHttpServer http;
        const QString footage = "dir:p1:Footage";
        QJsonArray asked;
        http.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path != "/trpc/assets.list") { return QByteArray(); }
            const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
            asked.append(input);
            const bool home = !input.contains("parent_id");
            const QJsonArray rows = home
                ? QJsonArray{QJsonObject{{"id", footage}, {"name", "Footage"}, {"content_type", "folder"},
                      {"parent_id", "dir:p1:"}, {"user_id", "u"}, {"project_id", "p1"}}}
                : QJsonArray{QJsonObject{{"id", "take"}, {"name", "take.mp4"}, {"content_type", "video/mp4"},
                      {"parent_id", footage}, {"user_id", "u"}, {"project_id", "p1"}}};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonObject{
                {"assets", rows}, {"next", QJsonValue::Null}}}}}}).toJson();
        });
        TimelineModel model;
        model.setTimeline(*nt::parseTimeline(QJsonObject{{"projectId", "p1"}, {"fps", 30}, {"width", 640},
            {"height", 360}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}}).timeline);
        AssetBrowser browser(m_testCache.root());
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        browser.setTimeline(&model);
        browser.refresh();
        QTRY_COMPARE(browser.assetModel()->rowCount(), 1);
        QTRY_VERIFY(!browser.busy());
        QCOMPARE(browser.assetModel()->get(footage).value("name").toString(), QString("Footage"));
        browser.openFolder(footage);
        QTRY_VERIFY(browser.assetModel()->get("take").contains("name"));
        QTRY_VERIFY(!browser.busy());
        QCOMPARE(browser.assetModel()->rowCount(), 1);
        QCOMPARE(asked.last().toObject(), (QJsonObject{{"project_id", "p1"}, {"parent_id", footage}}));
        QCOMPARE(asked.first().toObject(), (QJsonObject{{"project_id", "p1"}}));
        QCOMPARE(http.countRequests("GET", "/trpc/assets.search"), 0);
    }
    void relinkOfflineAsset() {
        TestHttpServer http;
        QByteArray answer;
        QList<QJsonObject> posts;
        http.setJson([&](const QByteArray& path, const QUrl&) {
            if (path != "/trpc/assets.search") { return QByteArray(); }
            const QJsonArray rows{QJsonObject{{"id", "a"}, {"name", "take.mp4"}, {"content_type", "video/mp4"},
                                              {"parent_id", ""}, {"offline", true}}};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonObject{
                {"assets", rows}, {"next_cursor", QJsonValue::Null}}}}}}).toJson();
        });
        http.setPost([&](const QByteArray& path, const QByteArray& body) {
            if (path == "/trpc/assets.relinkExternal") { posts.append(QJsonDocument::fromJson(body).object()); }
            return answer;
        });
        AssetBrowser browser(m_testCache.root());
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        browser.refresh();
        QTRY_COMPARE(browser.assetModel()->rowCount(), 1);
        QTRY_VERIFY(!browser.busy());
        QTemporaryDir dir;
        const auto file = dir.filePath("take.mp4");
        answer = QJsonDocument(QJsonObject{{"error", QJsonObject{{"message", "Path is outside the allowed folders"},
            {"data", QJsonObject{{"code", "FORBIDDEN"}}}}}}).toJson();
        browser.relinkAsset("a", QUrl::fromLocalFile(file));
        QTRY_COMPARE(browser.error(), QString("Relink failed: Path is outside the allowed folders"));
        QCOMPARE(posts.size(), 1);
        QCOMPARE(posts[0], (QJsonObject{{"id", "a"}, {"path", file}}));
        QVERIFY(browser.assetModel()->get("a").value("offline").toBool());
        answer = QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonObject{
            {"id", "a"}, {"name", "take.mp4"}, {"content_type", "video/mp4"}, {"parent_id", ""}, {"linked", true}}}}}}).toJson();
        browser.relinkAsset("a", QUrl::fromLocalFile(file));
        QTRY_VERIFY(!browser.assetModel()->get("a").value("offline").toBool());
        QVERIFY(browser.assetModel()->get("a").value("linked").toBool());
        QVERIFY(browser.error().isEmpty());
        QCOMPARE(browser.assetModel()->rowCount(), 1);
    }
    void thumbnailRequestsUseAssetMetadata_data() {
        QTest::addColumn<bool>("hasThumbnail");
        QTest::newRow("thumbnail") << true;
        QTest::newRow("image-fallback") << false;
    }
    void thumbnailRequestsUseAssetMetadata() {
        QFETCH(bool, hasThumbnail);
        TestHttpServer http;
        const QString id = "123456789abc123456789abc12345678";
        int reads = 0;
        QString requested;
        http.setJson([&](const QByteArray&, const QUrl& url) {
            ++reads;
            const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
            requested = input.value("id").toString();
            QJsonObject asset{{"id", id}, {"content_type", "image/png"}, {"get_url", "/original.png"}};
            if (hasThumbnail) { asset.insert("thumb_url", "/thumbnail.png?revision=one"); }
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson();
        });
        TimelineModel timeline;
        AssetBrowser browser(m_testCache.root());
        browser.setTimeline(&timeline);
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        const auto before = timeline.documentJson();
        browser.requestThumbnail(id);
        browser.requestThumbnail(id);
        QTRY_VERIFY(!browser.busy());
        QCOMPARE(reads, 1);
        QCOMPARE(requested, id);
        QCOMPARE(browser.thumbnails().value(id).toString(), http.base().resolved(QUrl(hasThumbnail ? "/thumbnail.png?revision=one" : "/original.png")).toString());
        QVERIFY(browser.assets().isEmpty());
        QCOMPARE(timeline.documentJson(), before);
        timeline.setTimeline(nt::Timeline{});
        QVERIFY(browser.thumbnails().isEmpty());
    }
    void folderDragMovesAsset_data() {
        QTest::addColumn<bool>("alreadyInFolder");
        QTest::newRow("move-into-folder") << false;
        QTest::newRow("already-in-folder") << true;
    }
    void folderDragMovesAsset() {
        QFETCH(bool, alreadyInFolder);
        TestHttpServer http;
        const QString assetId = "11111111111111111111111111111111";
        const QString folderId = "22222222222222222222222222222222";
        QJsonObject asset{{"id", assetId}, {"name", "Still"}, {"content_type", "image/png"},
            {"parent_id", alreadyInFolder ? folderId : QString("owner")}, {"user_id", "owner"}};
        const QJsonObject folder{{"id", folderId}, {"name", "References"}, {"content_type", "folder"},
            {"parent_id", "owner"}, {"user_id", "owner"}};
        QList<QJsonObject> writes;
        http.setJson([&](const QByteArray& path, const QUrl&) {
            const QJsonValue data = path == "/trpc/assets.get" ? QJsonValue(asset)
                : QJsonValue(QJsonObject{{"assets", QJsonArray{asset, folder}}, {"next_cursor", QJsonValue::Null}});
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson();
        });
        http.setPost([&](const QByteArray& path, const QByteArray& bytes) {
            if (path == "/trpc/assets.update") {
                const auto input = QJsonDocument::fromJson(bytes).object();
                writes.append(input);
                asset.insert("parent_id", input.value("parent_id"));
            }
            return QByteArray(R"({"result":{"data":{}}})");
        });
        TimelineModel timeline;
        AssetBrowser browser(m_testCache.root());
        browser.setTimeline(&timeline);
        browser.m_target = nt::server::SaveTarget{http.base(), {}, {}, {}, {}};
        browser.applyAssets(QJsonArray{asset, folder});
        const auto before = timeline.documentJson();
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/Media/qml/AssetGrid.qml"));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.createWithInitialProperties({
            {"browser", QVariant::fromValue(&browser)}, {"width", 400}, {"height", 180}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* root = qobject_cast<QQuickItem*>(object.get());
        QVERIFY(root);
        QQuickWindow window;
        window.resize(400, 180);
        root->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        QTRY_VERIFY(itemNamed(root, "libraryAsset_" + assetId));
        auto* source = itemNamed(root, "libraryAsset_" + assetId);
        auto* target = itemNamed(root, "libraryAsset_" + folderId);
        QVERIFY(target);
        const auto from = source->mapToScene(QPointF(source->width() / 2, source->height() / 2)).toPoint();
        const auto to = target->mapToScene(QPointF(target->width() / 2, target->height() / 2)).toPoint();
        QTest::mousePress(&window, Qt::LeftButton, {}, from);
        for (int step = 1; step <= 15; ++step) {
            QTest::mouseMove(&window, from + (to - from) * step / 15, 10);
        }
        QTRY_COMPARE(source->property("dropAllowed").toBool(), !alreadyInFolder);
        QCOMPARE(target->property("folderDropActive").toBool(), !alreadyInFolder);
        QTRY_COMPARE(window.cursor().shape(), alreadyInFolder ? Qt::ForbiddenCursor : Qt::DragMoveCursor);
        QTest::mouseRelease(&window, Qt::LeftButton, {}, to);
        if (!alreadyInFolder) {
            QTRY_COMPARE(writes.size(), 1);
            QCOMPARE(writes.first().value("id").toString(), assetId);
            QCOMPARE(writes.first().value("parent_id").toString(), folderId);
            QTRY_VERIFY(!browser.busy());
            QTRY_COMPARE(browser.assets().size(), 1);
        } else {
            QCOMPARE(writes.size(), 0);
        }
        QCOMPARE(timeline.documentJson(), before);
        QCOMPARE(timeline.undoStack()->count(), 0);
        QVERIFY(!itemNamed(window.contentItem(), "assetDragPreview"));
    }
    // A small resize keeps the thumbnail decode size, and a pooled tile drops its fade.
    void tileThumbnailKeepsCacheBucket() {
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine);
        component.setData(R"(import QtQuick
import NodeTool.Timeline
import NodeTool.Media
Item {
    width: 200; height: 200
    AssetBrowser { id: browser }
    AssetItem {
        objectName: "tile"
        width: 84; height: 84
        browser: browser
        asset: ({id: "asset", name: "still.png", content_type: "image/png", thumb_url: ""})
    }
})", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.create());
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* tile = object->findChild<QQuickItem*>(QStringLiteral("tile"));
        QVERIFY(tile);
        auto* image = itemNamed(tile, "assetPosterImage");
        QVERIFY(image);
        auto* icon = itemNamed(tile, "assetTypeIcon");
        QVERIFY(icon);
        QVERIFY(icon->isVisible());
        const QSize before = image->property("sourceSize").toSize();
        QVERIFY(before.width() >= 128);
        QCOMPARE(before.width() % 128, 0);
        tile->setSize(QSizeF(90, 90));
        QCOMPARE(image->property("sourceSize").toSize(), before);
        image->setProperty("fadeIn", true);
        QMetaObject::invokeMethod(tile, "resetForReuse");
        QCOMPARE(image->property("fadeIn").toBool(), false);
    }
    void tileDragCarriesSingleAsset_data() {
        QTest::addColumn<bool>("folder");
        QTest::newRow("media") << false;
        QTest::newRow("folder") << true;
    }
    void tileDragCarriesSingleAsset() {
        QFETCH(bool, folder);
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine);
        component.setData(R"(import QtQuick
import NodeTool.Timeline
import NodeTool.Media
Item {
    id: root
    width: 400; height: 120
    property bool dropped: false
    property string contentType: "video/mp4"
    property string thumbnail: ""
    AssetBrowser { id: browser }
    AssetItem {
        width: 84; height: 84
        browser: browser
        asset: ({id: "asset", name: "take.mp4", content_type: root.contentType, thumb_url: root.thumbnail})
    }
    DropArea {
        x: 200; width: 150; height: 120
        keys: ["application/x-nodetool-asset"]
        onDropped: event => {
            root.dropped = event.source.asset.id === "asset"
            event.acceptProposedAction()
        }
    }
})", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        QQuickWindow window;
        window.resize(400, 120);
        std::unique_ptr<QObject> object(component.create());
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* root = qobject_cast<QQuickItem*>(object.get());
        QVERIFY(root);
        if (folder) { root->setProperty("contentType", "folder"); }
        auto* browser = root->findChild<AssetBrowser*>();
        QVERIFY(browser);
        browser->m_target = nt::server::SaveTarget{QUrl("http://127.0.0.1:1"), {}, {}, {}, {}};
        QImage thumbnail(64, 40, QImage::Format_RGB32);
        thumbnail.fill(QColor("#406080"));
        QByteArray png;
        QBuffer buffer(&png);
        QVERIFY(buffer.open(QIODevice::WriteOnly));
        QVERIFY(thumbnail.save(&buffer, "PNG"));
        root->setProperty("thumbnail", "data:image/png;base64," + png.toBase64());
        root->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        QTest::mousePress(&window, Qt::LeftButton, {}, QPoint(40, 40));
        for (int x = 50; x <= 250; x += 10) { QTest::mouseMove(&window, QPoint(x, 40)); }
        auto* preview = itemNamed(window.contentItem(), "assetDragPreview");
        QCOMPARE(preview != nullptr, !folder);
        if (!folder) {
            QVERIFY(preview->isVisible());
            auto* image = itemNamed(preview, "assetDragImage");
            QVERIFY(image);
            QTRY_COMPARE(image->property("status").toInt(), 1);
            auto* status = itemNamed(preview, "assetDragStatus");
            QVERIFY(status);
            QTRY_COMPARE(status->property("status").toInt(), 1);
            const auto capture = qEnvironmentVariable("NODETOOL_ASSET_DRAG_CAPTURE");
            if (!capture.isEmpty()) { QVERIFY(window.grabWindow().save(capture)); }
        }
        QTest::mouseRelease(&window, Qt::LeftButton, {}, QPoint(250, 40));
        QTRY_VERIFY(!itemNamed(window.contentItem(), "assetDragPreview"));
        if (folder) { QVERIFY2(!root->property("dropped").toBool(), "folders must not start timeline drags"); }
        else { QTRY_VERIFY2(root->property("dropped").toBool(), "dragging an asset tile must deliver its asset to the lane drop key"); }
    }
    void libraryPanelFlow() {
        TestHttpServer http;
        QVERIFY(http.base().port() != 7777);
        QTemporaryDir cache;
        QImage image(64, 32, QImage::Format_RGB32);
        image.fill(QColor("#406080"));
        QByteArray png;
        QBuffer buffer(&png);
        QVERIFY(buffer.open(QIODevice::WriteOnly));
        QVERIFY(image.save(&buffer, "PNG"));
        http.setFile("/library.png", ServedFile(png));
        const QString pictureId = "11111111111111111111111111111111";
        const QString folderId = "22222222222222222222222222222222";
        const QString createdId = "33333333333333333333333333333333";
        QJsonObject picture{{"id", pictureId}, {"user_id", "library-user"}, {"parent_id", "library-user"},
            {"name", "Reference image"}, {"content_type", "image/png"}, {"size", png.size()},
            {"get_url", "/library.png"}, {"favorite", false},
            {"metadata", QJsonObject{{"tags", QJsonArray{"old"}}, {"description", "Keep this"}, {"width", 64}, {"height", 32}}}};
        QJsonArray rows{picture, QJsonObject{{"id", folderId}, {"user_id", "library-user"},
            {"parent_id", "library-user"}, {"name", "Footage"}, {"content_type", "folder"}}};
        bool failTagOnce = true;
        int tagWrites = 0;
        http.setJson([&](const QByteArray& path, const QUrl& url) {
            QJsonValue result;
            if (path == "/trpc/assets.search") {
                result = QJsonObject{{"assets", rows}, {"next_cursor", QJsonValue::Null}};
            } else if (path == "/trpc/assets.get") {
                const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                for (const auto& row : rows) {
                    if (row.toObject().value("id") == input.value("id")) { result = row; break; }
                }
            }
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", result}}}}).toJson();
        });
        http.setPost([&](const QByteArray& path, const QByteArray& bytes) {
            const auto input = QJsonDocument::fromJson(bytes).object();
            if (path == "/api/assets") {
                auto folder = input;
                folder.insert("id", createdId); folder.insert("user_id", "library-user");
                folder.insert("parent_id", "library-user"); rows.append(folder);
                return QJsonDocument(folder).toJson();
            }
            if (path == "/trpc/assets.update") {
                if (input.contains("metadata")) {
                    ++tagWrites;
                    if (failTagOnce) {
                        failTagOnce = false;
                        return QByteArray(R"({"error":{"message":"Tag write failed","data":{"code":"INTERNAL_SERVER_ERROR"}}})");
                    }
                }
                for (qsizetype i = 0; i < rows.size(); ++i) {
                    auto row = rows[i].toObject();
                    if (row.value("id") != input.value("id")) { continue; }
                    for (const auto& key : {"name", "favorite", "metadata", "parent_id"}) {
                        if (input.contains(key)) { row.insert(key, input.value(key)); }
                    }
                    rows[i] = row;
                    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", row}}}}).toJson();
                }
            }
            return QByteArray(R"({"result":{"data":{}}})");
        });
        QProcess child;
        child.setProcessChannelMode(QProcess::MergedChannels);
        child.start(QCoreApplication::applicationFilePath(), {"--probe-library", "--server", http.base().toString(),
            "--timeline", "library-test", "--cache-dir", cache.path()});
        QTRY_COMPARE_WITH_TIMEOUT(child.state(), QProcess::NotRunning, 60000);
        const auto output = child.readAll();
        QVERIFY2(child.exitStatus() == QProcess::NormalExit && child.exitCode() == 0, output.constData());
        QCOMPARE(tagWrites, 2);
        const auto saved = rows.first().toObject();
        QCOMPARE(saved.value("name").toString(), QString("renamed image"));
        QVERIFY(saved.value("favorite").toBool());
        QCOMPARE(saved.value("metadata").toObject().value("tags").toArray(), QJsonArray({"hero", "reference"}));
        QCOMPARE(saved.value("metadata").toObject().value("description").toString(), QString("Keep this"));
        QCOMPARE(rows.size(), 3);
        QCOMPARE(rows.last().toObject().value("name").toString(), QString("references"));
    }
    void libraryPanelServerSession() {
        if (!qApp->property("libraryProbe").toBool()) { QSKIP("Driven by the isolated libraryPanelFlow subprocess"); }
        TimelineModel cut;
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":320,"height":180,"durationMs":4000,"tracks":[],"clips":[]})");
        QVERIFY(parsed.timeline);
        cut.setTimeline(std::move(*parsed.timeline));
        const auto before = cut.documentJson();
        const auto generation = cut.documentGeneration();
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine, QUrl::fromLocalFile(QFINDTESTDATA("../../qml/assets/AssetExplorer.qml")));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.createWithInitialProperties({{"timeline", QVariant::fromValue(&cut)}, {"width", 320}, {"height", 640}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* panel = qobject_cast<QQuickItem*>(object.get());
        QVERIFY(panel);
        QQuickWindow window;
        window.resize(320, 640);
        panel->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        auto* browser = panel->findChild<AssetBrowser*>();
        QVERIFY(browser);
        QTRY_VERIFY(!browser->busy() && browser->assets().size() == 2);
        const QString pictureId = "11111111111111111111111111111111";
        panel->setProperty("selectedId", pictureId);
        QTRY_COMPARE(panel->property("selectedId").toString(), pictureId);
        auto* dialog = panel->findChild<QObject*>("libraryActionDialog");
        auto* input = panel->findChild<QObject*>("libraryActionInput");
        QVERIFY(dialog && input);
        const auto editTags = [&](const QString& shown) {
            QVERIFY(QMetaObject::invokeMethod(panel, "editTagsSelected"));
            QTRY_VERIFY(dialog->property("opened").toBool());
            QCOMPARE(input->property("text").toString(), shown);
            qobject_cast<QQuickItem*>(input)->forceActiveFocus();
            QTest::keyClick(&window, Qt::Key_A, Qt::ControlModifier);
            for (const QChar letter : QStringLiteral("hero, reference")) {
                QTest::keyClick(&window, static_cast<Qt::Key>(letter.toUpper().unicode()),
                    letter.isUpper() ? Qt::ShiftModifier : Qt::NoModifier);
            }
            QTest::keyClick(&window, Qt::Key_Return);
        };
        editTags(QStringLiteral("old"));
        QTRY_VERIFY(!browser->busy() && browser->error().contains("Tag write failed"));
        // A failed write keeps the typed tags for the next try.
        editTags(QStringLiteral("hero, reference"));
        QTRY_VERIFY(!browser->busy() && browser->error().isEmpty());
        QTRY_COMPARE(browser->assets().first().toMap().value("metadata").toMap().value("tags").toStringList(), QStringList({"hero", "reference"}));
        QVERIFY(QMetaObject::invokeMethod(panel, "renameSelected"));
        QTRY_VERIFY(dialog->property("opened").toBool());
        qobject_cast<QQuickItem*>(input)->forceActiveFocus();
        QTest::keyClick(&window, Qt::Key_A, Qt::ControlModifier);
        for (const QChar letter : QStringLiteral("renamed image")) {
            QTest::keyClick(&window, static_cast<Qt::Key>(letter.toUpper().unicode()),
                letter.isUpper() ? Qt::ShiftModifier : Qt::NoModifier);
        }
        QTest::keyClick(&window, Qt::Key_Return);
        QTRY_VERIFY(!browser->busy() && browser->assets().first().toMap().value("name").toString() == "renamed image");
        QVERIFY(QMetaObject::invokeMethod(panel, "toggleFavoriteSelected"));
        QTRY_VERIFY(!browser->busy() && browser->assets().first().toMap().value("favorite").toBool());
        auto* create = panel->findChild<QObject*>("libraryCreateFolder");
        QVERIFY(create);
        qobject_cast<QQuickItem*>(create)->forceActiveFocus(); QTest::keyClick(&window, Qt::Key_Space);
        QTRY_VERIFY(dialog->property("opened").toBool());
        qobject_cast<QQuickItem*>(input)->forceActiveFocus();
        QTest::keyClick(&window, Qt::Key_A, Qt::ControlModifier);
        for (const QChar letter : QStringLiteral("references")) {
            QTest::keyClick(&window, static_cast<Qt::Key>(letter.toUpper().unicode()),
                letter.isUpper() ? Qt::ShiftModifier : Qt::NoModifier);
        }
        QTest::keyClick(&window, Qt::Key_Return);
        QTRY_VERIFY(!browser->busy() && browser->assets().size() == 3);
        QVERIFY(QMetaObject::invokeMethod(panel, "navigateFolder", Q_ARG(QVariant, QString("33333333333333333333333333333333"))));
        QTRY_VERIFY(!browser->busy() && browser->assets().isEmpty());
        QVERIFY(QMetaObject::invokeMethod(panel, "navigateFolder", Q_ARG(QVariant, QString())));
        QTRY_VERIFY(!browser->busy() && browser->assets().size() == 3);
        panel->setProperty("selectedId", pictureId);
        const auto asset = browser->assets().first().toMap();
        QVERIFY(QMetaObject::invokeMethod(panel, "showPreview", Q_ARG(QVariant, asset)));
        auto* review = panel->findChild<CandidatePreview*>("libraryPreviewService");
        QVERIFY(review);
        QTRY_VERIFY_WITH_TIMEOUT(review->ready() || !review->error().isEmpty(), 15000);
        QVERIFY2(review->ready(), qPrintable(review->error()));
        QCOMPARE(review->previewTimeline()->timeline().width, 64);
        QCOMPARE(review->previewTimeline()->timeline().height, 32);
        QCOMPARE(review->audioMode(), QString("none"));
        auto* audioChoice = panel->findChild<QObject*>("libraryPreviewAudio");
        QVERIFY(audioChoice);
        QVERIFY(!audioChoice->property("visible").toBool());
        auto* preview = panel->findChild<QObject*>("assetPreview");
        QVERIFY(preview);
        QVERIFY(QMetaObject::invokeMethod(preview, "closePreview"));
        QVERIFY(!review->ready());
        auto* gallery = panel->findChild<QObject*>("assetGallery");
        QVERIFY(gallery);
        QVERIFY(QMetaObject::invokeMethod(gallery, "openAsset", Q_ARG(QVariant, asset)));
        QTRY_VERIFY(gallery->property("opened").toBool());
        QCOMPARE(gallery->property("index").toInt(), 0);
        const int galleryCount = gallery->property("items").toList().size();
        QVERIFY(galleryCount > 0);
        QVERIFY(QMetaObject::invokeMethod(gallery, "step", Q_ARG(QVariant, 1)));
        QCOMPARE(gallery->property("index").toInt(), qMin(1, galleryCount - 1));
        QVERIFY(QMetaObject::invokeMethod(gallery, "wheelStep", Q_ARG(QVariant, 60)));
        QCOMPARE(gallery->property("index").toInt(), qMin(1, galleryCount - 1));
        QVERIFY(QMetaObject::invokeMethod(gallery, "wheelStep", Q_ARG(QVariant, 60)));
        QCOMPARE(gallery->property("index").toInt(), 0);
        QVERIFY(QMetaObject::invokeMethod(gallery, "close"));
        QTRY_COMPARE(gallery->property("index").toInt(), -1);
        QCOMPARE(cut.documentJson(), before);
        QCOMPARE(cut.documentGeneration(), generation);
        QCOMPARE(cut.undoStack()->count(), 0);
        const auto capture = qEnvironmentVariable("NT_LIBRARY_CAPTURE");
        if (!capture.isEmpty()) {
            QTest::qWait(100);
            QVERIFY(window.grabWindow().save(capture));
        }
    }

    void libraryShowsFolderAndFileState() {
        TestHttpServer http;
        QTemporaryDir root;
        const auto here = root.path();
        bool accessible = false;
        const auto projectRow = [&] {
            return QJsonObject{{"id", "p1"}, {"name", "Film"}, {"isPersonal", false},
                {"folder", QJsonObject{{"workspace_id", "ws-p1"}, {"path", accessible ? here : here + "/away"},
                                       {"origin", "created"}, {"is_accessible", accessible}, {"on_delete", "trash"}}}};
        };
        http.setJson([&](const QByteArray& path, const QUrl&) {
            QJsonValue data;
            if (path == "/trpc/projects.list") { data = QJsonArray{projectRow()}; }
            if (path == "/trpc/projects.documents") { data = QJsonArray{}; }
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson();
        });
        http.setPost([](const QByteArray&, const QByteArray&) {
            return QByteArray(R"({"error":{"message":"Opening a folder is available on local installs only","data":{"code":"FORBIDDEN"}}})");
        });
        TimelineModel model;
        model.setTimeline(*nt::parseTimeline(QJsonObject{{"id", "seq"}, {"projectId", "p1"}, {"fps", 30},
            {"width", 640}, {"height", 360}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}}).timeline);
        ProjectFolderState folder;
        folder.setTarget({http.base(), {}, "seq", {}, {}});
        folder.setTimeline(&model);
        folder.refresh();
        QTRY_VERIFY(folder.loaded());
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent hostComponent(&engine);
        hostComponent.setData("import QtQuick\nItem { property var timeline: null; property var clock: ({});"
            " property var projectFolder: null; property var saver: null }", QUrl());
        std::unique_ptr<QObject> hostObject(hostComponent.create());
        QVERIFY2(hostObject, qPrintable(hostComponent.errorString()));
        auto* host = qobject_cast<QQuickItem*>(hostObject.get());
        host->setProperty("projectFolder", QVariant::fromValue(static_cast<QObject*>(&folder)));
        QQmlComponent component(&engine, QUrl::fromLocalFile(QFINDTESTDATA("../../qml/assets/AssetExplorer.qml")));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.createWithInitialProperties({{"width", 320}, {"height", 640}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* explorer = qobject_cast<QQuickItem*>(object.get());
        explorer->setParentItem(host);
        QQuickWindow window;
        window.resize(480, 640);
        host->setSize(QSizeF(480, 640));
        host->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        auto* browser = explorer->findChild<AssetBrowser*>();
        QVERIFY(browser);
        QTRY_COMPARE(browser->folderWorkspaceId(), QString("ws-p1"));
        const auto named = [&](const char* name) { return explorer->findChild<QQuickItem*>(QString::fromLatin1(name)); };
        QVERIFY(named("project-folder-missing"));
        QTRY_VERIFY(named("project-folder-missing")->isVisible());
        QVERIFY(named("project-folder-missing")->property("message").toString().startsWith("<b>Folder not found</b><br>The folder of Film was moved"));
        QVERIFY(!named("project-folder-reveal")->isVisible());
        folder.locate(QUrl::fromLocalFile(here));
        QTRY_VERIFY(named("project-folder-locate-error")->isVisible());
        QCOMPARE(named("project-folder-locate-error")->property("message").toString(),
                 QString("Could not locate the folder: Opening a folder is available on local installs only"));
        accessible = true;
        folder.refresh();
        QTRY_VERIFY(named("project-folder-path")->isVisible());
        QVERIFY(!named("project-folder-missing")->isVisible());
        QCOMPARE(named("project-folder-path")->property("text").toString(), here);
        QVERIFY(named("project-folder-reveal")->isVisible());
        QCOMPARE(named("project-folder-reveal")->property("text").toString(), ProjectFolderState::revealLabel());
        // The selected asset's file state.
        browser->applyAssets(QJsonArray{
            QJsonObject{{"id", "gone"}, {"name", "take.mp4"}, {"content_type", "video/mp4"}, {"offline", true}},
            QJsonObject{{"id", "outside"}, {"name", "music.wav"}, {"content_type", "audio/wav"}, {"linked", true}},
            QJsonObject{{"id", "plain"}, {"name", "still.png"}, {"content_type", "image/png"}}});
        explorer->setProperty("selectedId", QString("plain"));
        QTRY_VERIFY(!named("libraryFileState")->isVisible());
        explorer->setProperty("selectedId", QString("gone"));
        QTRY_VERIFY(named("libraryFileState")->isVisible());
        QCOMPARE(named("libraryFileStateChip")->property("text").toString(), QString("Missing"));
        QVERIFY(named("libraryRelink")->isVisible());
        QVERIFY(explorer->findChild<QObject*>("libraryRelinkAction")->property("enabled").toBool());
        explorer->setProperty("selectedId", QString("outside"));
        QTRY_COMPARE(named("libraryFileStateChip")->property("text").toString(), QString("Linked"));
        QVERIFY(!named("libraryRelink")->isVisible());
        QVERIFY(!explorer->findChild<QObject*>("libraryRelinkAction")->property("enabled").toBool());
    }
    void documentFileBannerRestores() {
        TestHttpServer http;
        QJsonObject file{{"path", "Timelines/Opening.timeline.json"}, {"state", "invalid"}, {"error", "\"document\" must be an object"}};
        http.setJson([&](const QByteArray& path, const QUrl&) {
            QJsonValue data;
            if (path == "/trpc/projects.list") {
                data = QJsonArray{QJsonObject{{"id", "p1"}, {"name", "Film"}, {"folder", QJsonValue::Null}}};
            }
            if (path == "/trpc/projects.documents") {
                data = QJsonArray{QJsonObject{{"type", "timeline"}, {"ref", "seq"}, {"name", "Opening"}, {"file", file}}};
            }
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson();
        });
        int restores = 0;
        http.setPost([&](const QByteArray& path, const QByteArray&) {
            if (path == "/trpc/projects.restoreDocumentFile") { ++restores; }
            file = {{"path", "Timelines/Opening.timeline.json"}, {"state", "ok"}, {"error", QJsonValue::Null}};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", QJsonObject{
                {"type", "timeline"}, {"ref", "seq"}, {"name", "Opening"}, {"updatedAt", "x"}, {"file", file}}}}}}).toJson();
        });
        TimelineModel model;
        model.setTimeline(*nt::parseTimeline(QJsonObject{{"id", "seq"}, {"projectId", "p1"}, {"fps", 30},
            {"width", 640}, {"height", 360}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}}).timeline);
        ProjectFolderState folder;
        folder.setTarget({http.base(), {}, "seq", {}, {}});
        folder.setTimeline(&model);
        QQmlEngine engine;
        m_testCache.install(engine);
        // The shared banner with the bindings TimelineEditor.qml gives it.
        QQmlComponent component(&engine);
        component.setData("import QtQuick\nimport NodeTool.ProjectFolder\n"
            "DocumentFileBanner { property var folder: null; fileState: folder ? folder.fileState : \"\"; "
            "filePath: folder ? folder.filePath : \"\"; fileError: folder ? folder.fileError : \"\"; "
            "restoreError: folder ? folder.restoreError : \"\"; busy: folder ? folder.busy : false; "
            "onRestoreRequested: folder.restoreFile() }", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.createWithInitialProperties({{"width", 480},
            {"folder", QVariant::fromValue(&folder)}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* banner = qobject_cast<QQuickItem*>(object.get());
        QQuickWindow window;
        window.resize(480, 240);
        banner->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        QVERIFY(!banner->isVisible());  // nothing before the state is known
        folder.refresh();
        const auto named = [&](const char* name) { return banner->findChild<QQuickItem*>(QString::fromLatin1(name)); };
        QTRY_VERIFY(named("document-file-invalid")->isVisible());
        QCOMPARE(named("document-file-invalid")->property("message").toString(),
                 QString("<b>This file has an error</b><br>Timelines/Opening.timeline.json was not loaded: \"document\" must be an object. "
                         "The last valid version stays open and still runs."));
        QVERIFY(!named("document-file-missing")->isVisible());
        file = {{"path", "Timelines/Opening.timeline.json"}, {"state", "missing"}, {"error", QJsonValue::Null}};
        folder.refresh();
        QTRY_VERIFY(named("document-file-missing")->isVisible());
        QVERIFY(!named("document-file-invalid")->isVisible());
        auto* restore = named("document-file-missing")->findChild<QQuickItem*>("bannerActionButton");
        QVERIFY(restore && restore->isVisible());
        QCOMPARE(restore->property("text").toString(), QString("Restore"));
        QVERIFY(QMetaObject::invokeMethod(restore, "clicked"));
        QTRY_COMPARE(restores, 1);
        QTRY_VERIFY(!banner->isVisible());
    }
    void libraryOffersEntityActions() {
        QQmlEngine engine;
        m_testCache.install(engine);
        // A stand-in for the editor, which is what the Library menu hands an image to.
        QQmlComponent hostComponent(&engine);
        hostComponent.setData("import QtQuick\nItem { property var timeline: null; property var clock: ({}); property var calls: []\n"
            "function openEntityEditor(id, existing) { calls = calls.concat([[id, existing]]) } }", QUrl());
        std::unique_ptr<QObject> hostObject(hostComponent.create());
        QVERIFY2(hostObject, qPrintable(hostComponent.errorString()));
        auto* host = qobject_cast<QQuickItem*>(hostObject.get());
        QQmlComponent component(&engine, QUrl::fromLocalFile(QFINDTESTDATA("../../qml/assets/AssetExplorer.qml")));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> object(component.createWithInitialProperties({{"width", 320}, {"height", 640}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* explorer = qobject_cast<QQuickItem*>(object.get());
        explorer->setParentItem(host);
        QQuickWindow window;
        window.resize(480, 640);
        host->setSize(QSizeF(480, 640));
        host->setParentItem(window.contentItem());
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        auto* browser = explorer->findChild<AssetBrowser*>();
        QVERIFY(browser);
        QTest::qWait(100);
        const QJsonObject entity{{"kind", "character"}, {"name", "Mara"}, {"descriptor", "A captain."}};
        browser->applyAssets(QJsonArray{
            QJsonObject{{"id", "plain"}, {"name", "Plain image"}, {"content_type", "image/png"}},
            QJsonObject{{"id", "tagged"}, {"name", "Mara"}, {"content_type", "image/png"}, {"metadata", QJsonObject{{"nodetool_entity", entity}}}},
            QJsonObject{{"id", "broken"}, {"name", "Odd tag"}, {"content_type", "image/png"}, {"metadata", QJsonObject{{"nodetool_entity", QJsonObject{{"kind", "monster"}}}}}},
            QJsonObject{{"id", "sound"}, {"name", "Voice"}, {"content_type", "audio/wav"}}});
        auto* item = explorer->findChild<QObject*>("libraryEntityAction");
        QVERIFY(item);
        auto select = [&](const char* id) {
            explorer->setProperty("selectedId", QString::fromLatin1(id));
            QTRY_COMPARE(explorer->property("selectedId").toString(), QString::fromLatin1(id));
        };
        select("plain");
        QCOMPARE(item->property("text").toString(), QString("Use as entity…"));
        QVERIFY(item->property("enabled").toBool());
        select("tagged");
        QCOMPARE(item->property("text").toString(), QString("Edit entity…"));
        QVERIFY(item->property("enabled").toBool());
        select("broken");
        QCOMPARE(item->property("text").toString(), QString("Use as entity…"));
        select("sound");
        QCOMPARE(item->property("text").toString(), QString("Use as entity…"));
        QVERIFY(!item->property("enabled").toBool());
        select("plain");
        QVERIFY(QMetaObject::invokeMethod(item, "triggered"));
        select("tagged");
        QVERIFY(QMetaObject::invokeMethod(item, "triggered"));
        // The editor opens after the menu has had its turn to close.
        QCOMPARE(host->property("calls").toList().size(), 0);
        QTRY_COMPARE(host->property("calls").toList().size(), 2);
        const auto calls = host->property("calls").toList();
        QCOMPARE(calls[0].toList(), QVariantList({"plain", false}));
        QCOMPARE(calls[1].toList(), QVariantList({"tagged", true}));
        const auto capture = qEnvironmentVariable("NT_ENTITY_CAPTURE_DIR");
        if (capture.isEmpty()) return;
        QDir().mkpath(capture);
        auto* theme = engine.singletonInstance<QObject*>("NodeTool.UiPrimitives", "Theme");
        QVERIFY(theme);
        auto* grid = explorer->findChild<QObject*>("libraryGrid");
        QVERIFY(grid);
        select("plain");
        for (const auto& [name, preference] : {std::pair{QString("dark"), 2}, std::pair{QString("light"), 3}}) {
            theme->setProperty("preference", preference);
            QVERIFY(QMetaObject::invokeMethod(grid, "actionsRequested", Q_ARG(QVariant, browser->assets().first())));
            QTest::qWait(300);
            QVERIFY(window.grabWindow().save(QDir(capture).filePath(name + "-library-menu-use-as-entity.png")));
            QTest::keyClick(&window, Qt::Key_Escape);
            QTest::qWait(100);
        }
        theme->setProperty("preference", 2);
    }

    void localPaginationTraversesCursorsAndFiltersParentId() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto toFs = [](const QString& p) {
            const QByteArray u8 = p.toUtf8();
            return std::filesystem::path(
                std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
        };

        nodetool::datastore::DatastoreOptions dsOpts;
        dsOpts.dataDir = toFs(dir.path());
#ifdef NODETOOL_DATASTORE_MODULE_DIR
        {
            const std::filesystem::path builtDir(NODETOOL_DATASTORE_MODULE_DIR);
            if (std::filesystem::is_regular_file(builtDir / "documents.bin")) { dsOpts.writeModuleDir = builtDir; }
        }
#endif
        std::filesystem::path probe = toFs(QCoreApplication::applicationDirPath());
        for (int depth = 0; depth < 6 && dsOpts.writeModuleDir.empty() && !probe.empty(); ++depth) {
            for (const auto& candidate : {
                     probe / "documents" / "datastore" / "modules",
                     probe / "modules",
                     probe / "native" / "datastore" / "build" / "modules",
                     probe / "datastore" / "build" / "modules",
                 }) {
                if (std::filesystem::is_regular_file(candidate / "documents.bin")) { dsOpts.writeModuleDir = candidate; break; }
            }
            probe = probe.parent_path();
        }
        QVERIFY2(!dsOpts.writeModuleDir.empty(), "Could not locate datastore modules (documents.bin)");
        dsOpts.projectFolders = {dsOpts.dataDir};
        const auto migrated = nodetool::datastore::Datastore::migrateDatabase(dsOpts);
        QVERIFY2(migrated.has_value(), migrated ? "" : migrated.error().message.c_str());

        sqlite3* db = nullptr;
        const QString dbPath = QDir(dir.path()).filePath(QStringLiteral("nodetool.sqlite3"));
        QCOMPARE(sqlite3_open(dbPath.toUtf8().constData(), &db), SQLITE_OK);
        const auto closeDb = qScopeGuard([db] { sqlite3_close(db); });

        const QString folderId = QStringLiteral("ffffffffffffffffffffffffffffffff");
        sqlite3_exec(db, "BEGIN;", nullptr, nullptr, nullptr);
        {
            const char* sql =
                "INSERT INTO nodetool_assets (id, user_id, parent_id, project_id, name, content_type, metadata, created_at) "
                "VALUES (?1, 'local-u', ?2, 'proj-1', ?3, ?4, '{}', ?5)";
            sqlite3_stmt* stmt = nullptr;
            QCOMPARE(sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr), SQLITE_OK);
            const auto insertRow = [&](const QString& id, const QString& parentId, const QString& name,
                                       const QString& contentType, int sec) {
                sqlite3_reset(stmt);
                const QString ts = QStringLiteral("2026-10-01T00:%1:%2.000Z")
                                       .arg(sec / 60, 2, 10, QLatin1Char('0'))
                                       .arg(sec % 60, 2, 10, QLatin1Char('0'));
                sqlite3_bind_text(stmt, 1, id.toUtf8().constData(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(stmt, 2, parentId.toUtf8().constData(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(stmt, 3, name.toUtf8().constData(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(stmt, 4, contentType.toUtf8().constData(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(stmt, 5, ts.toUtf8().constData(), -1, SQLITE_TRANSIENT);
                QCOMPARE(sqlite3_step(stmt), SQLITE_DONE);
            };
            insertRow(folderId, QStringLiteral("local-u"), QStringLiteral("Subfolder"), QStringLiteral("folder"), 1);
            for (int i = 0; i < 65; ++i) {
                insertRow(QStringLiteral("%1").arg(i + 1, 32, 16, QLatin1Char('0')), QStringLiteral("local-u"),
                          QStringLiteral("root-%1.png").arg(i), QStringLiteral("image/png"), i + 2);
            }
            for (int i = 0; i < 5; ++i) {
                insertRow(QStringLiteral("e%1").arg(i + 1, 31, 16, QLatin1Char('0')), folderId,
                          QStringLiteral("nested-%1.png").arg(i), QStringLiteral("image/png"), 100 + i);
            }
            sqlite3_finalize(stmt);
        }
        sqlite3_exec(db, "COMMIT;", nullptr, nullptr, nullptr);

        nt::server::LocalHostOptions hostOpts;
        hostOpts.owner = nodetool::app::LocalOwner::InProcess;
        hostOpts.dataDir = toFs(dir.path());
        hostOpts.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(hostOpts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto hostCleanup = qScopeGuard([&] { (void)host->shutdown(); });

        TimelineModel model;
        auto parsed = nt::parseTimelineJson(
            R"({"id":"tl1","projectId":"proj-1","fps":30,"width":320,"height":180,"durationMs":1000,"tracks":[],"clips":[]})");
        QVERIFY(parsed.timeline.has_value());
        if (!parsed.timeline) {
            return;
        }
        model.setTimeline(std::move(*parsed.timeline));

        AssetBrowser browser(m_testCache.root());
        browser.setHostForTest(host);
        browser.setTimeline(&model);
        browser.refresh();
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && !browser.assets().isEmpty(), 10000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));

        // AT-16: Must traverse past 50-item page 1 (65 files + 1 folder = 66) AND exclude all 5 nested assets.
        QCOMPARE(browser.assets().size(), 66);
        for (const auto& entry : browser.assets()) {
            QVERIFY(!entry.toMap().value("name").toString().startsWith(QStringLiteral("nested-")));
        }

        // Opening the subfolder lists ONLY the 5 nested assets.
        browser.openFolder(folderId);
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().size() == 5, 10000);
        for (const auto& entry : browser.assets()) {
            QVERIFY(entry.toMap().value("name").toString().startsWith(QStringLiteral("nested-")));
        }
    }

    // Local mode with the daemon: the Library shows a picture for a project
    // file and for an old server asset under <data folder>/assets. The daemon
    // gives the file (assets.localPath). Runs when NODETOOL_DAEMON_PATH names a
    // built daemon.
    void localDaemonLibraryShowsPreviews() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) {
            QSKIP("NODETOOL_DAEMON_PATH is not set");
        }
        QTemporaryDir data;
        QTemporaryDir folder;
        QTemporaryDir cache;
        QVERIFY(data.isValid() && folder.isValid() && cache.isValid());
        const QString dataPath = QFileInfo(data.path()).canonicalFilePath();
        const QString folderPath = QFileInfo(folder.path()).canonicalFilePath();
        const auto toFs = [](const QString& p) {
            const QByteArray u8 = p.toUtf8();
            return std::filesystem::path(
                std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
        };
        qputenv("NODETOOL_DAEMON", "1");
        // No case asks for a secret. A daemon without test hooks still takes this test key before the keychain.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        qputenv("SECRETS_MASTER_KEY", QByteArray(32, '\x07').toBase64());
        const auto envGuard = qScopeGuard([] {
            qunsetenv("NODETOOL_DAEMON");
            qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE");
            qunsetenv("SECRETS_MASTER_KEY");
        });

        nt::server::LocalHostOptions hostOpts;
        hostOpts.dataDir = toFs(dataPath);
        hostOpts.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(hostOpts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto hostCleanup = qScopeGuard([&] { (void)host->shutdown(); });
        QVERIFY(host->appHost()->usesDaemon());

        // The files: a picture, a video and a tone in the project folder, and
        // an old server asset stored by id in the data folder.
        const auto solid = [](int w, int h, QColor color) { QImage image(w, h, QImage::Format_RGB32); image.fill(color); return image; };
        QVERIFY(solid(640, 360, Qt::red).save(QDir(folderPath).filePath("still.png")));
        QVERIFY(QDir(dataPath).mkpath("assets"));
        const QString oldId = QStringLiteral("0000000000000000000000000000b0b0");
        QVERIFY(solid(300, 200, Qt::blue).save(QDir(dataPath).filePath("assets/" + oldId + ".png")));
        QProcess ffmpeg;
        ffmpeg.start("ffmpeg", {"-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=8", "-t", "2",
                                "-pix_fmt", "yuv420p", "-y", QDir(folderPath).filePath("clip.mp4")});
        QVERIFY(ffmpeg.waitForFinished(20000));
        QCOMPARE(ffmpeg.exitCode(), 0);
        {
            QFile wav(QDir(folderPath).filePath("tone.wav"));
            QVERIFY(wav.open(QIODevice::WriteOnly));
            QDataStream stream(&wav);
            stream.setByteOrder(QDataStream::LittleEndian);
            constexpr quint32 rate = 8000;
            constexpr quint32 samples = rate;
            stream.writeRawData("RIFF", 4); stream << quint32(36 + samples * 2);
            stream.writeRawData("WAVEfmt ", 8); stream << quint32(16) << quint16(1) << quint16(1)
                << rate << quint32(rate * 2) << quint16(2) << quint16(16);
            stream.writeRawData("data", 4); stream << quint32(samples * 2);
            for (quint32 i = 0; i < samples; ++i) {
                stream << qint16(std::lround(16000.0 * std::sin(2.0 * M_PI * 440.0 * double(i) / double(rate))));
            }
        }

        const QString stillId = QStringLiteral("0000000000000000000000000000a001");
        const QString clipId = QStringLiteral("0000000000000000000000000000a002");
        const QString toneId = QStringLiteral("0000000000000000000000000000a003");
        const QString dbPath = QDir(dataPath).filePath(QStringLiteral("nodetool.sqlite3"));
        const auto exec = [&dbPath](const QString& statement) {
            sqlite3* db = nullptr;
            bool ok = sqlite3_open(dbPath.toUtf8().constData(), &db) == SQLITE_OK;
            if (ok) {
                sqlite3_busy_timeout(db, 5000);
                ok = sqlite3_exec(db, statement.toUtf8().constData(), nullptr, nullptr, nullptr) == SQLITE_OK;
            }
            sqlite3_close(db);
            return ok;
        };
        const QString now = QStringLiteral("2026-12-01T00:00:00.000Z");
        QVERIFY(exec(QStringLiteral("INSERT INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at, project_id) "
                                    "VALUES ('w1', 'local-u', 'Shoot', '%1', '%2', '%2', 'p1')").arg(folderPath, now)));
        QVERIFY(exec(QStringLiteral("INSERT INTO projects (id, user_id, name, created_at, updated_at, workspace_id) "
                                    "VALUES ('p1', 'local-u', 'Shoot', '%1', '%1', 'w1')").arg(now)));
        const auto asset = [&](const QString& id, const QString& name, const QString& type, const QString& path) {
            return exec(QStringLiteral("INSERT INTO nodetool_assets (id, user_id, parent_id, project_id, name, content_type, metadata, "
                                       "created_at, updated_at, workspace_path) VALUES ('%1', 'local-u', 'local-u', 'p1', '%2', '%3', "
                                       "'{}', '%4', '%4', %5)").arg(id, name, type, now, path.isEmpty() ? "NULL" : "'" + path + "'"));
        };
        QVERIFY(asset(stillId, "still.png", "image/png", "still.png"));
        QVERIFY(asset(clipId, "clip.mp4", "video/mp4", "clip.mp4"));
        QVERIFY(asset(toneId, "tone.wav", "audio/wav", "tone.wav"));
        QVERIFY(asset(oldId, "old.png", "image/png", {}));

        TimelineModel model;
        auto parsed = nt::parseTimelineJson(
            R"({"id":"tl1","projectId":"p1","fps":30,"width":320,"height":180,"durationMs":1000,"tracks":[],"clips":[]})");
        QVERIFY(parsed.timeline.has_value());
        if (!parsed.timeline) { return; }
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser(m_testCache.root());
        browser.setHostForTest(host);
        browser.setTimeline(&model);
        browser.refresh();
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().size() == 4, 20000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
        QHash<QString, QVariantMap> rows;
        for (const auto& entry : browser.assets()) { rows.insert(entry.toMap().value("id").toString(), entry.toMap()); }
        for (const auto& id : {stillId, clipId, toneId, oldId}) {
            const QUrl poster = browser.mediaUrl(rows.value(id).value("thumb_url").toString());
            QVERIFY2(poster.scheme() == u"image" && poster.host() == u"localasset", qPrintable(id + ": " + poster.toString()));
        }

        // The provider makes each picture off the GUI thread, from the file.
        QQmlEngine engine;
        m_testCache.install(engine);
        nt::assets::installLocalAssetPreviews(engine, host, cache.path());
        auto* previews = nt::assets::localAssetPreviews(engine);
        QVERIFY(previews);
        const auto fetch = [&](const QString& id, QSize size) -> QImage {
            const QUrl url(rows.value(id).value("thumb_url").toString());
            // The id that the QML image reader passes: the URL without scheme and provider.
            const QString providerId = url.toString(QUrl::RemoveScheme | QUrl::RemoveAuthority).mid(1);
            std::unique_ptr<QQuickImageResponse> response(previews->requestImageResponse(providerId, size));
            QSignalSpy finished(response.get(), &QQuickImageResponse::finished);
            if (!finished.wait(20000)) { return {}; }
            if (!response->errorString().isEmpty()) {
                qWarning() << id << response->errorString();
                return {};
            }
            std::unique_ptr<QQuickTextureFactory> factory(response->textureFactory());
            return factory ? factory->image() : QImage{};
        };
        const auto isColor = [](QRgb pixel, int r, int g, int b) {
            return std::abs(qRed(pixel) - r) < 40 && std::abs(qGreen(pixel) - g) < 40 && std::abs(qBlue(pixel) - b) < 40;
        };
        // A 640x360 picture fits 512 px, then the copy covers the 256 px tile.
        const QImage still = fetch(stillId, QSize(256, 256));
        QCOMPARE(still.size(), QSize(455, 256));
        QVERIFY(isColor(still.pixel(227, 128), 255, 0, 0));
        // The old server asset: 300x200 already covers the tile.
        const QImage old = fetch(oldId, QSize(256, 256));
        QCOMPARE(old.size(), QSize(300, 200));
        QVERIFY(isColor(old.pixel(150, 100), 0, 0, 255));
        const QImage clip = fetch(clipId, QSize(256, 256));
        QCOMPARE(clip.size(), QSize(455, 256));
        // Audio: the blue waveform on black of thumbnail.ts, 512x256.
        const QImage tone = fetch(toneId, QSize(256, 256));
        QCOMPARE(tone.size(), QSize(512, 256));
        QVERIFY(isColor(tone.pixel(256, 128), 0x4a, 0x90, 0xe2));
        QVERIFY(isColor(tone.pixel(256, 2), 0, 0, 0));
        auto stats = previews->stats();
        QCOMPARE(stats.decodes, 4);
        QCOMPARE(stats.diskHits, 0);
        QCOMPARE(stats.guiThreadDecodes, 0);
        // A second request reads the disk cache.
        QCOMPARE(fetch(stillId, QSize(128, 128)).size(), QSize(228, 128));
        stats = previews->stats();
        QCOMPARE(stats.decodes, 4);
        QCOMPARE(stats.diskHits, 1);
        // The lightbox size decodes the original, never larger than it is.
        QCOMPARE(fetch(stillId, QSize(1024, 1024)).size(), QSize(640, 360));

        // The Library tile shows the video's poster through the QML image reader.
        QQmlEngine::setObjectOwnership(&browser, QQmlEngine::CppOwnership);
        QQmlComponent component(&engine);
        component.setData("import QtQuick\nimport NodeTool.Media\nAssetItem { width: 84; height: 84 }\n", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        std::unique_ptr<QObject> tile(component.createWithInitialProperties(
            {{"browser", QVariant::fromValue<QObject*>(&browser)}, {"asset", rows.value(clipId)}}));
        QVERIFY2(tile, qPrintable(component.errorString()));
        auto* posterImage = itemNamed(qobject_cast<QQuickItem*>(tile.get()), "assetPosterImage");
        QVERIFY(posterImage);
        QTRY_COMPARE_WITH_TIMEOUT(posterImage->property("status").toInt(), 1, 20000);  // Image.Ready
    }

    // Local mode with the daemon: Import copies a file into the project
    // folder and lists it with a picture, tags save, and a rename and a delete
    // write the file of the project folder with the row. Runs when
    // NODETOOL_DAEMON_PATH names a built daemon.
    void localDaemonLibraryWrites() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) {
            QSKIP("NODETOOL_DAEMON_PATH is not set");
        }
        QTemporaryDir data;
        QTemporaryDir folder;
        QTemporaryDir source;
        QTemporaryDir cache;
        QVERIFY(data.isValid() && folder.isValid() && source.isValid() && cache.isValid());
        const QString dataPath = QFileInfo(data.path()).canonicalFilePath();
        const QString folderPath = QFileInfo(folder.path()).canonicalFilePath();
        const auto toFs = [](const QString& p) {
            const QByteArray u8 = p.toUtf8();
            return std::filesystem::path(
                std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
        };
        qputenv("NODETOOL_DAEMON", "1");
        // No case asks for a secret. A daemon without test hooks still takes this test key before the keychain.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        qputenv("SECRETS_MASTER_KEY", QByteArray(32, '\x07').toBase64());
        const auto envGuard = qScopeGuard([] {
            qunsetenv("NODETOOL_DAEMON");
            qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE");
            qunsetenv("SECRETS_MASTER_KEY");
        });

        nt::server::LocalHostOptions hostOpts;
        hostOpts.dataDir = toFs(dataPath);
        hostOpts.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(hostOpts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto hostCleanup = qScopeGuard([&] { (void)host->shutdown(); });
        QVERIFY(host->appHost()->usesDaemon());

        const QString dbPath = QDir(dataPath).filePath(QStringLiteral("nodetool.sqlite3"));
        const auto exec = [&dbPath](const QString& statement) {
            sqlite3* db = nullptr;
            bool ok = sqlite3_open(dbPath.toUtf8().constData(), &db) == SQLITE_OK;
            if (ok) {
                sqlite3_busy_timeout(db, 5000);
                ok = sqlite3_exec(db, statement.toUtf8().constData(), nullptr, nullptr, nullptr) == SQLITE_OK;
            }
            sqlite3_close(db);
            return ok;
        };
        const QString now = QStringLiteral("2026-12-01T00:00:00.000Z");
        QVERIFY(exec(QStringLiteral("INSERT INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at, project_id) "
                                    "VALUES ('w1', 'local-u', 'Shoot', '%1', '%2', '%2', 'p1')").arg(folderPath, now)));
        QVERIFY(exec(QStringLiteral("INSERT INTO projects (id, user_id, name, created_at, updated_at, workspace_id) "
                                    "VALUES ('p1', 'local-u', 'Shoot', '%1', '%1', 'w1')").arg(now)));
        QImage picture(640, 360, QImage::Format_RGB32);
        picture.fill(Qt::red);
        const QString still = QDir(source.path()).filePath("still.png");
        QVERIFY(picture.save(still));

        TimelineModel model;
        auto parsed = nt::parseTimelineJson(
            R"({"id":"tl1","projectId":"p1","fps":30,"width":320,"height":180,"durationMs":1000,"tracks":[],"clips":[]})");
        QVERIFY(parsed.timeline.has_value());
        if (!parsed.timeline) { return; }
        model.setTimeline(std::move(*parsed.timeline));
        AssetBrowser browser(m_testCache.root());
        browser.setHostForTest(host);
        browser.setTimeline(&model);
        browser.refresh();
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy(), 20000);
        QCOMPARE(browser.assets().size(), 0);

        // Import: the transfer completes and the root listing shows the Imported folder (F35).
        browser.importFiles({QUrl::fromLocalFile(still)});
        QTRY_VERIFY_WITH_TIMEOUT(browser.transfers().size() == 1 &&
                                     browser.transfers().first().toMap().value("status").toString() != u"running" &&
                                     browser.transfers().first().toMap().value("status").toString() != u"queued",
                                 20000);
        const auto transfer = browser.transfers().first().toMap();
        QVERIFY2(transfer.value("status").toString() == u"complete", qPrintable(transfer.value("error").toString()));
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().size() == 1, 20000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
        const auto importedFolder = browser.assets().first().toMap();
        QCOMPARE(importedFolder.value("name").toString(), QStringLiteral("Imported"));
        QCOMPARE(importedFolder.value("content_type").toString(), QStringLiteral("folder"));
        browser.openFolder(importedFolder.value("id").toString());
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().size() == 1, 20000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
        const auto row = browser.assets().first().toMap();
        const QString id = row.value("id").toString();
        QCOMPARE(row.value("name").toString(), QStringLiteral("still.png"));
        QCOMPARE(row.value("content_type").toString(), QStringLiteral("image/png"));
        QVERIFY(QFileInfo::exists(QDir(folderPath).filePath("Imported/still.png")));
        QVERIFY(QFileInfo::exists(still));
        const QUrl thumb(row.value("thumb_url").toString());
        QVERIFY2(browser.mediaUrl(thumb.toString()).host() == u"localasset", qPrintable(thumb.toString()));

        // The picture comes from the imported file.
        QQmlEngine engine;
        m_testCache.install(engine);
        nt::assets::installLocalAssetPreviews(engine, host, cache.path());
        auto* previews = nt::assets::localAssetPreviews(engine);
        QVERIFY(previews);
        const QString providerId = thumb.toString(QUrl::RemoveScheme | QUrl::RemoveAuthority).mid(1);
        std::unique_ptr<QQuickImageResponse> response(previews->requestImageResponse(providerId, QSize(256, 256)));
        QSignalSpy finished(response.get(), &QQuickImageResponse::finished);
        QVERIFY(finished.wait(20000));
        QVERIFY2(response->errorString().isEmpty(), qPrintable(response->errorString()));
        std::unique_ptr<QQuickTextureFactory> factory(response->textureFactory());
        QVERIFY(factory);
        QCOMPARE(factory->image().size(), QSize(455, 256));

        // Tags save through assets.updateMetadata.
        browser.setAssetTags(id, {QStringLiteral("hero")});
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy(), 20000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
        browser.refresh();
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().size() == 1, 20000);
        const auto tags = browser.assets().first().toMap().value("metadata").toMap().value("tags").toStringList();
        QCOMPARE(tags, QStringList{QStringLiteral("hero")});

        // A rename renames the file in its directory, with its extension.
        browser.renameAsset(id, QStringLiteral("other"));
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().size() == 1 &&
                                     browser.assets().first().toMap().value("name").toString() == u"other",
                                 20000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
        QVERIFY(QFileInfo::exists(QDir(folderPath).filePath("Imported/other.png")));
        QVERIFY(!QFileInfo::exists(QDir(folderPath).filePath("Imported/still.png")));
        // A delete takes the row and the file.
        browser.deleteAsset(id);
        QTRY_VERIFY_WITH_TIMEOUT(!browser.busy() && browser.assets().isEmpty(), 20000);
        QVERIFY2(browser.error().isEmpty(), qPrintable(browser.error()));
        QVERIFY(!QFileInfo::exists(QDir(folderPath).filePath("Imported/other.png")));
    }

    void cloudAuthorizerPropagatesAccountKeyAndKeepsLeasesAlive() {
        TestHttpServer http;
        QImage img(16, 16, QImage::Format_RGB32);
        img.fill(Qt::green);
        QByteArray png;
        {
            QBuffer buf(&png);
            QVERIFY(buf.open(QIODevice::WriteOnly));
            QVERIFY(img.save(&buf, "PNG"));
        }
        http.setFile("/cloud/matte.png", ServedFile(png));
        http.setFile("/cloud/take.png", ServedFile(png));
        const QString matteId = QStringLiteral("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        http.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/assets.get") {
                const auto input =
                    QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                const QString id = input.value("id").toString();
                const QString getUrl = (id == matteId) ? QStringLiteral("/cloud/matte.png")
                                                       : QStringLiteral("/cloud/take.png");
                return QJsonDocument(
                           QJsonObject{{"result",
                                        QJsonObject{{"data",
                                                     QJsonObject{{"id", id},
                                                                 {"user_id", "cloud-acct-42"},
                                                                 {"content_type", "image/png"},
                                                                 {"size", png.size()},
                                                                 {"updated_at", "2026-10-01T00:00:00.000Z"},
                                                                 {"get_url", getUrl}}}}}})
                    .toJson(QJsonDocument::Compact);
            }
            return QByteArray("{}");
        });

        nt::server::RpcAuthorizer authorizer = [](std::stop_token) {
            nt::server::RpcAuthorization out;
            out.token = QStringLiteral("cloud-bearer-token");
            out.accountKey = QStringLiteral("cloud-acct-42");
            out.signedOut = [] { return false; };
            return out;
        };

        // 1. MatteResolver with cloud authorizer (no activeTimelineHost).
        nt::server::clearActiveTimelineHost();
        TimelineModel matteModel;
        auto parsedMatte = nt::parseTimelineJson(
            R"({"id":"tl-m","fps":30,"width":320,"height":180,"durationMs":1000,"tracks":[{"id":"v1","type":"video","index":0}],"clips":[{"id":"c1","trackId":"v1","mediaType":"image","status":"generated","startMs":0,"durationMs":1000,"currentAssetId":"other","generatedMatte":{"assetId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","status":"ready"}}]})");
        QVERIFY(parsedMatte.timeline.has_value());
        if (!parsedMatte.timeline) {
            return;
        }
        matteModel.setTimeline(std::move(*parsedMatte.timeline));

        nt::server::MediaSource cloudSource{http.base(), QStringLiteral("cloud-bearer-token"), authorizer, {}};
        nt::motion::MatteResolver resolver(matteModel, cloudSource, m_testCache.root());
        QTRY_VERIFY_WITH_TIMEOUT(!matteModel.timeline().clips.front().generatedMattePath.empty(), 10000);
        QVERIFY(QFileInfo::exists(QString::fromStdString(matteModel.timeline().clips.front().generatedMattePath)));

        // 2. TakeSwitcher with cloud MediaSource authorizer (via active cloud source) keeps lease alive.
        TimelineModel takeModel;
        auto parsedTake = nt::parseTimelineJson(
            R"({"id":"tl-t","fps":30,"width":320,"height":180,"durationMs":1000,"tracks":[{"id":"v1","type":"video","index":0}],"clips":[{"id":"c1","trackId":"v1","mediaType":"image","status":"generated","startMs":0,"durationMs":1000,"currentAssetId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","versions":[{"id":"v1","status":"success","assetId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},{"id":"v2","status":"success","assetId":"cccccccccccccccccccccccccccccccc"}]}]})");
        QVERIFY(parsedTake.timeline.has_value());
        if (!parsedTake.timeline) {
            return;
        }
        takeModel.setTimeline(std::move(*parsedTake.timeline));

        // Reuse remote host without matching server to force TakeSwitcher's fallback MediaStore path.
        nt::server::setActiveServerTarget(http.base(), QStringLiteral("tl-t"), QStringLiteral("cloud-bearer-token"),
                                          m_testCache.root().path());
        const auto clearTarget = qScopeGuard([] { nt::server::clearActiveServerTarget(); });
        auto* switcher = TakeSwitcher::attach(takeModel, m_testCache.root());
        QSignalSpy resolvedSpy(switcher, &TakeSwitcher::mediaResolved);
        switcher->ensureMedia(takeModel.clipObject(takeModel.timeline().clips.front())); // json-boundary: TakeSwitcher::ensureMedia takes raw clip JSON
        QTRY_VERIFY_WITH_TIMEOUT(resolvedSpy.size() >= 1, 10000);
        const auto* clip = takeModel.findClip(QStringLiteral("c1"));
        QVERIFY(clip != nullptr);
        QVERIFY(clip->media.picture != nullptr);
        auto reader = clip->media.picture->openReader();
        QVERIFY(reader != nullptr);
        std::vector<std::byte> readBuf(static_cast<std::size_t>(png.size()));
        const auto n = reader->read(0, readBuf);
        QVERIFY2(n.has_value(), n ? "" : n.error().message.c_str());
        QCOMPARE(n.value(), static_cast<std::size_t>(png.size()));
    }
};
int main(int argc, char** argv) {
    const bool probeLibrary = argc > 1 && QByteArray(argv[1]) == "--probe-library";
    const bool probeDrop = argc > 1 && QByteArray(argv[1]) == "--probe-drop";
    const bool listFolder = argc > 1 && QByteArray(argv[1]) == "--list-folder";
    if (probeDrop || listFolder || probeLibrary) {
        const int status = nt::server::takeServerArgs(argc, argv);
        if (status != 0) { return status; }
    }
    QGuiApplication app(argc, argv);
    if (probeLibrary) {
        app.setProperty("libraryProbe", true);
        TestAssetBrowser test;
        return QTest::qExec(&test, QStringList{app.arguments().first(), "libraryPanelServerSession"});
    }
    if (listFolder) {
        const auto target = nt::server::serverSaveTarget();
        if (!target || target->server.port() == 7777) { return 2; }
        const nt::server::AssetCacheRoot cache(nt::server::timelineCacheDirectory());
        AssetBrowser browser(cache);
        // An optional project, carried by the open timeline as in the Library.
        TimelineModel model;
        if (const auto project = app.arguments().value(3); !project.isEmpty()) {
            model.setTimeline(*nt::parseTimeline(QJsonObject{{"projectId", project}, {"fps", 30}, {"width", 640},
                {"height", 360}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}}).timeline);
            browser.setTimeline(&model);
        }
        QEventLoop loop;
        QObject::connect(&browser, &AssetBrowser::stateChanged, &loop, [&] {
            if (!browser.busy()) { loop.quit(); }
        });
        QTimer::singleShot(60000, &loop, &QEventLoop::quit);
        browser.openFolder(app.arguments().value(2));
        if (browser.busy()) { loop.exec(); }
        const auto children = QJsonArray::fromVariantList(browser.assets());
        const auto folder = browser.folderId();
        browser.goUp();
        if (browser.busy()) { loop.exec(); }
        const QJsonObject report{{"folder", folder}, {"assets", children},
            {"home", browser.folderId()}, {"homeAssets", QJsonArray::fromVariantList(browser.assets())}};
        std::printf("%s\n", QJsonDocument(report).toJson(QJsonDocument::Compact).constData());
        return browser.busy() || !browser.error().isEmpty() ? 1 : 0;
    }
    if (probeDrop) {
        const auto args = app.arguments();
        const auto asset = QJsonDocument::fromJson(args.value(2).toUtf8()).object();
        const auto target = nt::server::serverSaveTarget();
        if (!target || target->server.port() == 7777 || asset.isEmpty()) { return 2; }
        auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,"durationMs":30000,
            "tracks":[{"id":"v","name":"Video","type":"video","index":0}],
            "clips":[{"id":"existing","trackId":"v","mediaType":"video","startMs":0,"durationMs":20000}]})");
        if (!parsed.timeline) { return 2; }
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        const nt::server::AssetCacheRoot cache(nt::server::timelineCacheDirectory());
        AssetBrowser browser(cache);
        browser.setTimeline(&model);
        const auto before = model.documentJson();
        const auto scenario = args.value(3);
        if (scenario == "queued") { browser.refresh(); }
        const bool accepted = browser.drop(asset.toVariantMap(), "v", 1000, "overwrite", 0);
        const bool deferred = model.documentJson() == before && model.undoStack()->count() == 0;
        TimelineModel replacement;
        if (scenario == "undo") { model.undoStack()->undo(); }
        if (scenario == "replace") {
            auto fresh = nt::parseTimelineJson(before);
            model.setTimeline(std::move(*fresh.timeline));
        }
        if (scenario == "switch") { browser.setTimeline(&replacement); }
        if (scenario == "delete") { model.replaceClips({}); }
        const auto afterAction = model.documentJson();
        auto* resolver = ClipMediaResolver::forTimeline(&model);
        const auto isBusy = [&] {
            return browser.busy() || (resolver && (resolver->busy() || resolver->hasPendingMedia()));
        };
        QEventLoop loop;
        const auto maybeQuit = [&] {
            if (!isBusy()) { loop.quit(); }
        };
        QObject::connect(&browser, &AssetBrowser::stateChanged, &loop, maybeQuit);
        if (resolver) {
            QObject::connect(resolver, &ClipMediaResolver::mediaIdle, &loop, maybeQuit);
        }
        QTimer::singleShot(60000, &loop, &QEventLoop::quit);
        if (isBusy()) { loop.exec(); }
        const bool finished = !isBusy();
        const auto after = model.documentJson();
        const auto runtimePaths = [&model] {
            QJsonArray runtime;
            for (const auto& clip : model.snapshot()->clips) {
                runtime.append(QJsonObject{{"id", QString::fromStdString(clip.id)},
                    {"mediaPath", QString::fromStdString(clip.mediaPath)},
                    {"audioPath", QString::fromStdString(clip.audioPath)},
                    {"pictureExists", QFileInfo::exists(QString::fromStdString(clip.mediaPath))},
                    {"audioExists", QFileInfo::exists(QString::fromStdString(clip.audioPath))}});
            }
            return runtime;
        };
        const auto runtime = runtimePaths();
        const auto undoCount = model.undoStack()->count();
        model.undoStack()->undo();
        const bool undone = model.documentJson() == before;
        model.undoStack()->redo();
        const QJsonObject report{{"runtime", runtime}, {"runtimeRedone", runtimePaths()},
            {"redoneDocument", model.documentObject()}, {"accepted", accepted}, {"deferred", deferred},  // json-boundary: whole-document comparison
            {"finished", finished}, {"undoCount", undoCount}, {"undone", undone}, {"replacementClips", replacement.clipCount()},
            {"redone", model.documentJson() == after}, {"unchangedAfterAction", afterAction == after}, {"document", QJsonDocument::fromJson(after).object()}};
        std::printf("%s\n", QJsonDocument(report).toJson(QJsonDocument::Compact).constData());
        return 0;
    }
    TestAssetBrowser test;
    return QTest::qExec(&test, argc, argv);
}
#include "tst_assetbrowser.moc"
