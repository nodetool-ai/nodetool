#include "../../../tests/TestAssetCacheRoot.h"
#include "../../../tests/JsonTestEdit.h"
#include "app/PanelRegistry.h"
#include "server/ServerTimelineProbe.h"
#include "app/EditRegistry.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"
#include "server/AutosaveController.h"
#include "server/CacheRoot.h"
#include "server/sync/DocumentApplier.h"
#include "TestHttpServer.h"
#include <nodetool/media/media.h>

#include <QFile>
#include <QDirIterator>
#include <QJsonArray>
#include <QJsonDocument>
#include <QQmlComponent>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQuickItem>
#include <QTemporaryDir>
#include <QtTest>

using namespace nt::server;
namespace {
QJsonObject document(int a = 0, int b = 1500, const QString& revision = "u0") {
    return {{"id", "seq"}, {"name", "Sync model"}, {"fps", 30}, {"width", 640}, {"height", 360},
        {"durationMs", 5000}, {"updatedAt", revision},
        {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}, {"name", "Video"}}}},
        {"clips", QJsonArray{QJsonObject{{"id", "a"}, {"currentAssetId", "asset-a"}, {"name", "A"}, {"trackId", "v"}, {"mediaType", "shape"}, {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}}, {"startMs", a}, {"durationMs", 1000}},
                              QJsonObject{{"id", "b"}, {"currentAssetId", "asset-b"}, {"name", "B"}, {"trackId", "v"}, {"mediaType", "shape"}, {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}}, {"startMs", b}, {"durationMs", 1000}}}}};
}
QQuickItem* findItem(QQuickItem* root, const QString& name) {
    if (root->objectName() == name) {
        return root;
    }
    for (auto* child : root->childItems()) {
        if (auto* found = findItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}
}

class TestSyncModel : public QObject {
    Q_OBJECT
private slots:
    void deferredFetchKeepsMediaUntilPreviewEnds() {
        QTemporaryDir cache;
        QVERIFY(cache.isValid());
        TestHttpServer http;
        QFile media(QFINDTESTDATA("../../../tests/fuzz/corpus/media_probe/tiny.mp4"));
        QVERIFY(media.open(QIODevice::ReadOnly));
        const QByteArray bytes = media.readAll();
        http.setFile("/deferred.mp4", ServedFile(bytes));
        const QJsonObject base = document();
        auto server = base;
        auto remoteClip = server.value("clips").toArray().first().toObject();
        remoteClip.insert("mediaType", "video");
        remoteClip.insert("status", "generated");
        remoteClip.insert("currentAssetId", QString(32, u'b'));
        auto remoteClips = server.value("clips").toArray();
        remoteClips[0] = remoteClip;
        server.insert("clips", remoteClips);
        server.insert("updatedAt", "u1");
        http.setJson([&](const QByteArray& path, const QUrl&) {
            const QJsonObject data = path == "/trpc/assets.get"
                ? QJsonObject{{"get_url", "/deferred.mp4"}, {"content_type", "video/mp4"},
                    {"size", bytes.size()}, {"updated_at", "u1"}}
                : server;
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson();
        });
        auto parsed = nt::parseTimelineJson(QJsonDocument(base).toJson());
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AutosaveController save(nt::server::AssetCacheRoot(cache.path()), {http.base(), {}, "seq", cache.path(), {}}, model.undoStack(),
            [&] { return model.root(); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        save.setQuitFallbackDirs({});
        save.refreshExternal();
        auto previewClips = base.value("clips").toArray();
        auto previewClip = previewClips.first().toObject();
        previewClip.insert("startMs", 50);
        previewClips[0] = previewClip;
        QVERIFY(model.replaceClips(previewClips));
        QTRY_COMPARE_WITH_TIMEOUT(AutosaveController::liveFetchWorkers(), 0, 5000);
        QTest::qWait(50); // dispatch the completed worker while the preview remains uncommitted
        QCOMPARE(save.baseUpdatedAt(), QString("u0"));
        QVERIFY(model.replaceClips(base.value("clips").toArray()));
        QTRY_COMPARE_WITH_TIMEOUT(save.baseUpdatedAt(), QString("u1"), 5000);
        QTRY_VERIFY_WITH_TIMEOUT(!model.timeline().clips.front().mediaPath.empty() &&
                                 model.timeline().clips.front().pictureLoadState == nt::MediaLoadState::Ready, 5000);
        const QString path = QString::fromStdString(model.timeline().clips.front().mediaPath);
        QVERIFY(QFile::exists(path));
        save.assetCache().evict(1, {});
        QVERIFY(QFile::exists(path));
    }
    void cleanAdoptionRetiresOldConflictCandidates_data() {
        QTest::addColumn<QString>("mode");
        QTest::newRow("clean-edited") << QString("edited");
        QTest::newRow("clean-deleted") << QString("deleted");
        QTest::newRow("dirty-unrelated-keeps-offer") << QString("dirty");
        QTest::newRow("dirty-absent-setup-keeps-offer") << QString("dirty-setup");
    }
    void cleanAdoptionRetiresOldConflictCandidates() {
        QFETCH(QString, mode);
        QTemporaryDir cache;
        TestHttpServer http;
        auto server = document(200, 1500, "u1");
        http.setJson([&](const QByteArray&, const QUrl&) {
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", server}}}}).toJson();
        });
        http.setPost([&](const QByteArray&, const QByteArray&) {
            return QByteArray(R"({"result":{"data":{"updatedAt":"u2"}}})");
        });
        TimelineModel model;
        auto initial = document();
        if (mode == "dirty-setup") { initial["setup"] = QJsonObject{{"base", true}}; }
        auto parsed = nt::parseTimelineJson(QJsonDocument(initial).toJson());
        QVERIFY(parsed.timeline);
        model.setTimeline(std::move(*parsed.timeline));
        AutosaveController save(nt::server::AssetCacheRoot(cache.path()), {http.base(), {}, "seq", cache.path(), {}}, model.undoStack(),
            [&] { return model.root(); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        save.setQuitFallbackDirs({});
        QVERIFY(model.moveClip("a", 100));
        if (mode == "dirty-setup") {
            nt::app::registerEdit("testSetSetup", nt::test::jsonTestEdit([](QJsonObject raw, const QJsonObject& setup) {
                raw["setup"] = setup;
                return raw;
            }));
            QVERIFY(model.applyEdit("testSetSetup", {{"draft", true}}));
        }
        const QJsonArray ops{QJsonObject{{"tool", "ui_timeline_update_clip"},
            {"input", QJsonObject{{"id", "a"}}}}};
        if (mode == "dirty-setup") { save.refreshExternal(); }
        else { save.externalChanged("updated", "u1", ops, true); }
        QTRY_COMPARE(save.baseUpdatedAt(), QString("u1"));
        QCOMPARE(save.externalConflicts().size(), mode == "dirty-setup" ? 2 : 1);
        if (mode.startsWith("dirty")) {
            QVERIFY(model.moveClip("b", 1700));
            server = document(200, 1500, "u2");
            const QJsonArray unrelated{QJsonObject{{"tool", "ui_timeline_update_clip"},
                {"input", QJsonObject{{"id", "b"}}}}};
            save.externalChanged("updated", "u2", unrelated, true);
            QTRY_COMPARE(save.baseUpdatedAt(), QString("u2"));
            QCOMPARE(save.externalConflicts().size(), mode == "dirty-setup" ? 2 : 1);
            QCOMPARE(model.timeline().clips[0].startMs, 100.0);
            QCOMPARE(model.timeline().clips[1].startMs, 1700.0);
            return;
        }
        QVERIFY(save.saveNow().ok);
        QVERIFY(!save.dirty());
        server = document(300, 1500, "u3");
        if (mode == "deleted") {
            auto clips = server["clips"].toArray();
            clips.removeFirst();
            server["clips"] = clips;
        }
        save.externalChanged("updated", "u3", ops, true);
        QTRY_COMPARE(save.baseUpdatedAt(), QString("u3"));
        if (mode != "deleted") { QCOMPARE(model.timeline().clips[0].startMs, 300.0); }
        QCOMPARE(model.timeline().clips.size(), mode == "deleted" ? size_t(1) : size_t(2));
        const auto adopted = model.documentObject();  // json-boundary: whole-document comparison
        const bool accepted = save.acceptExternalConflict("a", &model);
        QCOMPARE(model.documentObject(), adopted);  // json-boundary: whole-document comparison
        QVERIFY(!accepted);
        QVERIFY(save.externalConflicts().isEmpty());
        QVERIFY(!save.dirty());
    }

    void manyUnchangedConflictCandidatesSurviveDirtyRefresh() {
        constexpr int count = 2000;
        auto initial = document();
        QJsonArray baseClips, localClips, serverClips;
        for (int i = 0; i < count; ++i) {
            auto clip = initial["clips"].toArray().first().toObject();
            clip["id"] = QString::number(i);
            clip["startMs"] = i * 2000;
            baseClips.append(clip);
            clip["startMs"] = i * 2000 + 100;
            localClips.append(clip);
            clip["startMs"] = i * 2000 + 200;
            serverClips.append(clip);
        }
        initial["clips"] = baseClips;
        auto server = initial;
        server["clips"] = serverClips;
        server["updatedAt"] = "u1";
        QTemporaryDir cache;
        TestHttpServer http;
        http.setJson([&](const QByteArray&, const QUrl&) {
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", server}}}}).toJson();
        });
        auto parsed = nt::parseTimelineJson(QJsonDocument(initial).toJson());
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        AutosaveController save(nt::server::AssetCacheRoot(cache.path()), {http.base(), {}, "seq", cache.path(), {}}, model.undoStack(),
            [&] { return model.root(); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        save.setQuitFallbackDirs({});
        QVERIFY(model.commitEdit("Move clips", baseClips, localClips));
        save.externalChanged("updated", "u1", QJsonArray{QJsonObject{{"tool", "ui_timeline_update_clip"}}}, true);
        QTRY_COMPARE(save.baseUpdatedAt(), QString("u1"));
        QCOMPARE(save.externalConflicts().size(), count);
        server["updatedAt"] = "u2";
        server["markers"] = QJsonArray{QJsonObject{{"id", "0"}, {"timeMs", 0}}};
        save.externalChanged("updated", "u2", QJsonArray{QJsonObject{{"tool", "ui_timeline_add_marker"}}}, true);
        QTRY_COMPARE(save.baseUpdatedAt(), QString("u2"));
        QCOMPARE(save.externalConflicts().size(), count);
        QCOMPARE(model.clipsJson(), localClips);
        QCOMPARE(model.markersJson(), server["markers"].toArray());
    }

    void bannerResource() {
        const auto panels = PanelRegistry().forSlot("overlay");
        for (const auto& entry : panels) {
            const auto panel = entry.toMap();
            if (panel["id"].toString() == "externalConflicts") {
                const auto url = panel["source"].toUrl();
                QCOMPARE(url, QUrl("qrc:/nodetool/sync/ExternalConflictsBanner.qml"));
                QVERIFY(QFile::exists(":" + url.path()));
                return;
            }
        }
        QFAIL("external conflicts overlay must be registered");
    }
    void realModel_data() {
        QTest::addColumn<QString>("mode");
        QTest::newRow("clean") << QString("clean");
        QTest::newRow("dirty") << QString("dirty");
        QTest::newRow("accept") << QString("accept");
        QTest::newRow("discard") << QString("discard");
    }
    void realModel() {
        QFETCH(QString, mode);
        QTemporaryDir cache;
        TestHttpServer http;
        TimelineModel model;
        auto parsed = nt::parseTimelineJson(QJsonDocument(document()).toJson());
        QVERIFY(parsed.timeline);
        model.setTimeline(std::move(*parsed.timeline));
        const auto server = document(500, mode == "discard" ? 2500 : 1500, "u1");
        http.setJson([&](const QByteArray&, const QUrl&) {
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", server}}}}).toJson();
        });
        http.setPost([](const QByteArray&, const QByteArray&) { return QByteArray(R"({"result":{"data":{"updatedAt":"u2"}}})"); });
        AutosaveController save(nt::server::AssetCacheRoot(cache.path()), {http.base(), {}, "seq", cache.path(), {}}, model.undoStack(), [&] { return model.root(); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        save.setQuitFallbackDirs({});
        PlaybackClock clock;
        clock.setFps(12);
        TestAssetCacheRoot assetCache;
        QQmlEngine engine;
        assetCache.install(engine);
        engine.rootContext()->setContextProperty("autosave", &save);
        QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/Timeline/qml/TimelineEditor.qml"));
        const auto object = std::unique_ptr<QObject>(component.createWithInitialProperties({{"timeline", QVariant::fromValue(&model)},
            {"clock", QVariant::fromValue(&clock)}, {"width", 1280}, {"height", 800}}));
        QVERIFY2(object, qPrintable(component.errorString()));
        QCOMPARE(clock.fps(), model.fps());
        auto* root = qobject_cast<QQuickItem*>(object.get());
        QVERIFY(root);
        auto* banner = findItem(root, "externalConflictsBanner");
        QVERIFY2(banner, "external conflicts banner must be registered in the editor overlay");
        QVERIFY(!banner->isVisible());
        QCOMPARE(banner->width(), root->width());
        QCOMPARE(banner->height(), root->height());
        QCOMPARE(banner->acceptedMouseButtons(), Qt::MouseButtons(Qt::NoButton));
        // No window is shown and no playback starts. These are the actual QML
        // clip delegates that the scene graph renders in the visible editor.
        QTRY_VERIFY(findItem(root, "clip-a"));
        const qreal beforeX = findItem(root, "clip-a")->x();
        if (mode == "dirty") {
            QVERIFY(model.moveClip("b", 2000));
        }
        if (mode == "accept" || mode == "discard") {
            QVERIFY(model.moveClip("a", 100));
        }
        if (mode == "discard") {
            QVERIFY(model.moveClip("b", 2000));
        }
        QJsonArray ops{QJsonObject{{"tool", "ui_timeline_move_clip"}, {"input", QJsonObject{{"id", "a"}}}}};
        if (mode == "discard") {
            ops.append(QJsonObject{{"tool", "ui_timeline_move_clip"}, {"input", QJsonObject{{"id", "b"}}}});
        }
        save.externalChanged("updated", "u1", ops, true);
        QTRY_COMPARE(save.baseUpdatedAt(), QString("u1"));
        // B54: an external change rebases the local history instead of clearing it.
        QCOMPARE(model.undoStack()->count(), mode == "clean" ? 0 : mode == "discard" ? 2 : 1);
        if (mode != "clean") {
            const auto merged = model.documentObject();  // json-boundary: whole-document comparison
            model.undoStack()->undo();
            // Undo takes back only the local edit. An adopted server value stays.
            if (mode == "dirty") {
                QCOMPARE(model.timeline().clips[0].startMs, 500.0);
                QCOMPARE(model.timeline().clips[1].startMs, 1500.0);
            } else if (mode == "accept") {
                QCOMPARE(model.timeline().clips[0].startMs, 0.0);
            } else {
                QCOMPARE(model.timeline().clips[0].startMs, 100.0);
                QCOMPARE(model.timeline().clips[1].startMs, 1500.0);
            }
            model.undoStack()->redo();
            QCOMPARE(model.documentObject(), merged);  // json-boundary: whole-document comparison
        }
        if (mode == "accept" || mode == "discard") {
            QCOMPARE(model.timeline().clips[0].startMs, 100.0);
            QCOMPARE(save.externalConflicts().size(), mode == "discard" ? 2 : 1);
            if (mode == "accept") {
                QTRY_VERIFY(banner->isVisible());
                auto* accept = findItem(banner, "acceptExternalConflict-a");
                QVERIFY(accept);
                QVERIFY(QMetaObject::invokeMethod(accept, "clicked"));
                QCOMPARE(model.timeline().clips[0].startMs, 500.0);
                QCOMPARE(model.undoStack()->count(), 2);
                QCOMPARE(save.externalConflicts().size(), 0);
                model.undoStack()->undo();
                QCOMPARE(model.timeline().clips[0].startMs, 100.0);
                model.undoStack()->redo();
                QCOMPARE(model.timeline().clips[0].startMs, 500.0);
            } else {
                QTRY_VERIFY(banner->isVisible());
                auto* discard = findItem(banner, "discardExternalConflict-a");
                QVERIFY(discard);
                QVERIFY(QMetaObject::invokeMethod(discard, "clicked"));
                QCOMPARE(model.timeline().clips[0].startMs, 100.0);
                QCOMPARE(model.timeline().clips[1].startMs, 2000.0);
                QCOMPARE(save.externalConflicts().size(), 1);
                QCOMPARE(save.externalConflicts()[0].toMap()["id"].toString(), QString("b"));
                bool discarded = true;
                QVERIFY(QMetaObject::invokeMethod(&save, "discardExternalConflict", Q_RETURN_ARG(bool, discarded),
                    Q_ARG(QString, QStringLiteral("a"))));
                QVERIFY(!discarded);
                QCOMPARE(save.externalConflicts().size(), 1);
                QTRY_VERIFY(findItem(banner, "acceptExternalConflict-b"));
                QVERIFY(QMetaObject::invokeMethod(findItem(banner, "acceptExternalConflict-b"), "clicked"));
                QCOMPARE(model.timeline().clips[1].startMs, 2500.0);
                QCOMPARE(save.externalConflicts().size(), 0);
            }
            QTRY_VERIFY(!banner->isVisible());
        } else {
            QVERIFY(!banner->isVisible());
            QCOMPARE(model.timeline().clips[0].startMs, 500.0);
            QTRY_VERIFY(findItem(root, "clip-a"));
            QTRY_VERIFY(findItem(root, "clip-a")->x() > beforeX);
            if (mode == "dirty") {
                QCOMPARE(model.timeline().clips[1].startMs, 2000.0);
                QVERIFY(save.dirty());
                QVERIFY(save.saveNow().ok);
                QCOMPARE(http.countRequests("POST", "/trpc/timeline.update"), 1);
                const auto sent = QJsonDocument::fromJson(http.requests().back().body).object();
                QCOMPARE(sent["baseUpdatedAt"].toString(), QString("u1"));
                QCOMPARE(sent["document"].toObject()["clips"], document(500, 2000)["clips"]);
            } else {
                QVERIFY(!save.dirty());
                QCOMPARE(http.countRequests("POST", "/trpc/timeline.update"), 0);
            }
        }
    }
    void acceptedMediaReplacementKeepsPathsThroughUndoRedo() {
        QTemporaryDir cache;
        TestHttpServer http;
        QFile media(QFINDTESTDATA("../../../tests/fuzz/corpus/media_probe/tiny.mp4"));
        QVERIFY(media.open(QIODevice::ReadOnly));
        const auto bytes = media.readAll();
        http.setFile("/media-b.mp4", ServedFile(bytes));
        auto base = document();
        auto clip = base["clips"].toArray()[0].toObject();
        clip["mediaType"] = "video";
        clip["status"] = "generated";
        clip["currentAssetId"] = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        clip["transitionIn"] = QJsonObject{{"type", "fade"}, {"durationMs", 250}};
        base["clips"] = QJsonArray{clip};
        auto loaded = nt::parseTimelineJson(QJsonDocument(base).toJson());
        QVERIFY(loaded.timeline);
        loaded.timeline->clips[0].mediaPath = "/resolved/asset-a.mp4";
        loaded.timeline->clips[0].audioPath = "/resolved/asset-a-audio.mp4";
        loaded.timeline->clips[0].pictureLoadState = nt::MediaLoadState::Ready;
        loaded.timeline->clips[0].audioLoadState = nt::MediaLoadState::Ready;
        TimelineModel model;
        model.setTimeline(*loaded.timeline);
        auto server = base;
        clip["currentAssetId"] = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        clip.remove("transitionIn");
        server["clips"] = QJsonArray{clip};
        server["updatedAt"] = "u1";
        http.setJson([&](const QByteArray& path, const QUrl&) {
            const QJsonObject data = path == "/trpc/assets.get"
                ? QJsonObject{{"get_url", "/media-b.mp4"}, {"content_type", "video/mp4"},
                    {"size", bytes.size()}, {"updated_at", "u1"}}
                : server;
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson();
        });
        const AssetCacheRoot root(cache.path());
        auto fetched = runOnTestWorker([&] {
            return openProbedServerTimeline({http.base(), "seq", root, {}, true, {}, {}});
        });
        if (!fetched.timeline) {
            QFAIL(qPrintable(fetched.error));
        }
        TimelineModel probeModel;
        probeModel.setTimeline(*fetched.timeline);
        QTRY_VERIFY_WITH_TIMEOUT(!probeModel.timeline().clips[0].mediaPath.empty() &&
                                 probeModel.timeline().clips[0].pictureLoadState == nt::MediaLoadState::Ready &&
                                 !probeModel.timeline().clips[0].audioPath.empty(), 5000);
        const auto replacement = probeModel.timeline().clips[0];
        QVERIFY(QFile::exists(QString::fromStdString(replacement.mediaPath)));
        AutosaveController save(root, {http.base(), {}, "seq", cache.path(), {}}, model.undoStack(),
            [&] { return model.root(); }, "u0");
        save.setExternalSync(false);
        save.setAutosave(false);
        save.setQuitFallbackDirs({});
        QVERIFY(model.moveClip("a", 100));
        save.externalChanged("updated", "u1", QJsonArray{QJsonObject{{"tool", "ui_timeline_update_clip"},
            {"input", QJsonObject{{"id", "a"}}}}}, true);
        QTRY_COMPARE(save.baseUpdatedAt(), QString("u1"));
        QCOMPARE(save.externalConflicts().size(), 1);
        QCOMPARE(model.timeline().clips[0].mediaPath, loaded.timeline->clips[0].mediaPath);
        save.assetCache().evict(1, {});
        QVERIFY(QFile::exists(QString::fromStdString(replacement.mediaPath)));
        QVERIFY(save.acceptExternalConflict("a", &model));
        QCOMPARE(model.timeline().clips[0].node.get().currentAssetIdOr(), clip["currentAssetId"].toString());
        QTRY_COMPARE_WITH_TIMEOUT(model.timeline().clips[0].mediaPath, replacement.mediaPath, 5000);
        QTRY_COMPARE_WITH_TIMEOUT(model.timeline().clips[0].audioPath, replacement.audioPath, 5000);
        QVERIFY(!model.timeline().clips[0].node.get().transitionIn().has_value());
        model.undoStack()->undo();
        QVERIFY(model.timeline().clips[0].node.get().transitionIn().has_value());
        QCOMPARE(model.timeline().clips[0].mediaPath, loaded.timeline->clips[0].mediaPath);
        QCOMPARE(model.timeline().clips[0].audioPath, loaded.timeline->clips[0].audioPath);
        model.undoStack()->redo();
        QVERIFY(!model.timeline().clips[0].node.get().transitionIn().has_value());
        QCOMPARE(model.timeline().clips[0].mediaPath, replacement.mediaPath);
        QCOMPARE(model.timeline().clips[0].audioPath, replacement.audioPath);
    }
    void clearedAudioResolution_data() {
        QTest::addColumn<bool>("serverHasClip");
        QTest::newRow("explicit-empty-resolution") << true;
        QTest::newRow("changed-draft-media-identity") << false;
    }
    void clearedAudioResolution() {
        QFETCH(bool, serverHasClip);
        auto raw = document();
        auto clips = raw["clips"].toArray();
        auto audio = clips[0].toObject();
        audio["mediaType"] = "audio";
        clips[0] = audio;
        raw["clips"] = clips;
        auto loaded = nt::parseTimelineJson(QJsonDocument(raw).toJson());
        QVERIFY(loaded.timeline);
        loaded.timeline->clips[0].audioPath = "/resolved/old.wav";
        TimelineModel model;
        model.setTimeline(*loaded.timeline);
        audio.remove("currentAssetId");
        clips[0] = audio;
        raw["clips"] = clips;
        auto server = nt::parseTimelineJson(QJsonDocument(raw).toJson());
        QVERIFY(server.timeline);
        if (!serverHasClip) {
            server.timeline->clips.clear();
        }
        QVERIFY(sync::applyDocument(model.undoStack(), raw, *server.timeline));
        QVERIFY2(model.timeline().clips[0].audioPath.empty(), "cleared asset must clear playback path");
    }
    void resolvedMediaSurvives() {
        TimelineModel model;
        auto loaded = nt::parseTimelineJson(QJsonDocument(document()).toJson());
        QVERIFY(loaded.timeline);
        loaded.timeline->clips[0].mediaPath = "/resolved/original.mov";
        loaded.timeline->clips[0].audioPath = "/resolved/audio.mov";
        loaded.timeline->clips[0].pictureLoadState = nt::MediaLoadState::Ready;
        loaded.timeline->clips[0].audioLoadState = nt::MediaLoadState::Ready;
        loaded.timeline->clips[1].mediaPath = "/local/other.mov";
        loaded.timeline->clips[1].audioPath = "/local/other-audio.mov";
        loaded.timeline->clips[1].pictureLoadState = nt::MediaLoadState::Ready;
        loaded.timeline->clips[1].audioLoadState = nt::MediaLoadState::Ready;
        model.setTimeline(*loaded.timeline);
        auto server = *loaded.timeline;
        server.clips.pop_back(); // draft-only clip falls back to current id
        auto raw = document(500, 2000, "u1");
        auto clips = raw["clips"].toArray();
        auto renamed = clips[0].toObject();
        renamed["id"] = "new-clip-same-media";
        clips[0] = renamed;
        raw["clips"] = clips;
        QVERIFY(sync::applyDocument(model.undoStack(), raw, server));
        QCOMPARE(model.timeline().clips[0].mediaPath, std::string("/resolved/original.mov"));
        QCOMPARE(model.timeline().clips[0].audioPath, std::string("/resolved/audio.mov"));
        QCOMPARE(model.timeline().clips[1].mediaPath, std::string("/local/other.mov"));
        QCOMPARE(model.timeline().clips[1].audioPath, std::string("/local/other-audio.mov"));
    }
    void failedMatteWithEmptyPathUpdatesLiveTimeline() {
        const QString primaryId(32, u'a');
        const QString matteId(32, u'b');
        const QJsonObject raw{
            {"id", "seq"}, {"name", "Matte fail"}, {"fps", 30}, {"width", 640}, {"height", 360},
            {"durationMs", 2000}, {"updatedAt", "u0"},
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}, {"name", "Video"}}}},
            {"clips", QJsonArray{QJsonObject{
                {"id", "c1"}, {"trackId", "v"}, {"name", "Clip"}, {"mediaType", "video"},
                {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                {"currentAssetId", primaryId},
                {"generatedMatte", QJsonObject{{"assetId", matteId}, {"status", "ready"}}},
                {"startMs", 0}, {"durationMs", 1000}}}}};
        auto parsed = nt::parseTimelineJson(QJsonDocument(raw).toJson());
        QVERIFY(parsed.timeline);
        parsed.timeline->clips[0].mediaPath = "/resolved/video.mp4";
        parsed.timeline->clips[0].audioPath = "/resolved/video.mp4";
        parsed.timeline->clips[0].pictureLoadState = nt::MediaLoadState::Ready;
        parsed.timeline->clips[0].audioLoadState = nt::MediaLoadState::Ready;
        parsed.timeline->clips[0].matteLoadState = nt::MediaLoadState::Pending;
        parsed.timeline->clips[0].generatedMattePath.clear();

        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        QCOMPARE(model.timeline().clips[0].matteLoadState, nt::MediaLoadState::Pending);
        QVERIFY(model.timeline().clips[0].generatedMattePath.empty());

        QSignalSpy sourceSpy(&model, &TimelineSource::sourceChanged);
        QSignalSpy changeSpy(&model, &TimelineModel::changed);

        nt::Clip failed = model.timeline().clips[0];
        failed.generatedMattePath.clear();
        failed.media.matte.reset();
        failed.matteLoadState = nt::MediaLoadState::Failed;
        failed.matteLoadError = "NotFound";
        failed.matteRequestGeneration = 1;
        model.registerMedia(failed);

        QVERIFY(sourceSpy.count() >= 1);
        QVERIFY(changeSpy.count() >= 1);
        const auto& live = model.timeline().clips[0];
        QCOMPARE(live.matteLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(live.matteLoadError, std::string("NotFound"));
        QVERIFY(live.generatedMattePath.empty());
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(live.audioLoadState, nt::MediaLoadState::Ready);
    }
    void matteIdentityAndPartialLeasePreservation() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto makeLease = [&](const QString& name) {
            const QString path = dir.filePath(name);
            QFile file(path);
            if (!file.open(QIODevice::WriteOnly)) { qFatal("cannot create test lease file"); }
            file.write(name.toUtf8());
            file.close();
            auto opened = nodetool::MediaLease::openLocal(path.toStdString());
            if (!opened) { qFatal("cannot open local lease"); }
            return std::pair{path.toStdString(),
                             std::make_shared<const nodetool::MediaLease>(std::move(opened).value())};
        };
        const auto [p1Path, p1Lease] = makeLease("p1.mp4");
        const auto [p2Path, p2Lease] = makeLease("p2.mp4");
        const auto [a1Path, a1Lease] = makeLease("a1.wav");
        const auto [m1Path, m1Lease] = makeLease("m1.mp4");
        const auto [m2Path, m2Lease] = makeLease("m2.mp4");

        const QString primaryId(32, u'a');
        const QString matte1Id(32, u'1');
        const QString matte2Id(32, u'2');
        const QJsonObject raw{
            {"id", "seq"}, {"name", "Matte isolation"}, {"fps", 30}, {"width", 640}, {"height", 360},
            {"durationMs", 3000}, {"updatedAt", "u0"},
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}, {"name", "Video"}}}},
            {"clips", QJsonArray{
                QJsonObject{{"id", "c1"}, {"trackId", "v"}, {"name", "C1"}, {"mediaType", "video"},
                    {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                    {"currentAssetId", primaryId},
                    {"generatedMatte", QJsonObject{{"assetId", matte1Id}, {"status", "ready"}}},
                    {"startMs", 0}, {"durationMs", 1000}},
                QJsonObject{{"id", "c2"}, {"trackId", "v"}, {"name", "C2"}, {"mediaType", "video"},
                    {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                    {"currentAssetId", primaryId},
                    {"generatedMatte", QJsonObject{{"assetId", matte2Id}, {"status", "ready"}}},
                    {"startMs", 1000}, {"durationMs", 1000}}}}};
        auto parsed = nt::parseTimelineJson(QJsonDocument(raw).toJson());
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));

        // Register c1 with matte 1: must NOT overwrite c2's matte lease or path.
        nt::Clip c1Ready = model.timeline().clips[0];
        c1Ready.mediaPath = p1Path;
        c1Ready.audioPath = a1Path;
        c1Ready.generatedMattePath = m1Path;
        c1Ready.media.picture = p1Lease;
        c1Ready.media.audio = a1Lease;
        c1Ready.media.matte = m1Lease;
        c1Ready.pictureLoadState = nt::MediaLoadState::Ready;
        c1Ready.audioLoadState = nt::MediaLoadState::Ready;
        c1Ready.matteLoadState = nt::MediaLoadState::Ready;
        c1Ready.pictureRequestGeneration = 1;
        c1Ready.audioRequestGeneration = 1;
        c1Ready.matteRequestGeneration = 1;
        model.registerMedia(c1Ready);

        QCOMPARE(model.timeline().clips[0].media.matte, m1Lease);
        QCOMPARE(model.timeline().clips[0].generatedMattePath, m1Path);
        QVERIFY(!model.timeline().clips[1].media.matte);
        QVERIFY(model.timeline().clips[1].generatedMattePath.empty());

        // Register c2 with matte 2: must keep c1's matte 1 untouched.
        nt::Clip c2Ready = model.timeline().clips[1];
        c2Ready.mediaPath = p1Path;
        c2Ready.audioPath = a1Path;
        c2Ready.generatedMattePath = m2Path;
        c2Ready.media.picture = p1Lease;
        c2Ready.media.audio = a1Lease;
        c2Ready.media.matte = m2Lease;
        c2Ready.pictureLoadState = nt::MediaLoadState::Ready;
        c2Ready.audioLoadState = nt::MediaLoadState::Ready;
        c2Ready.matteLoadState = nt::MediaLoadState::Ready;
        c2Ready.pictureRequestGeneration = 1;
        c2Ready.audioRequestGeneration = 1;
        c2Ready.matteRequestGeneration = 1;
        model.registerMedia(c2Ready);

        QCOMPARE(model.timeline().clips[0].media.matte, m1Lease);
        QCOMPARE(model.timeline().clips[0].generatedMattePath, m1Path);
        QCOMPARE(model.timeline().clips[1].media.matte, m2Lease);
        QCOMPARE(model.timeline().clips[1].generatedMattePath, m2Path);

        // Picture-only refresh on c1 must preserve its ready audio and matte leases/paths/states.
        nt::Clip picOnly;
        picOnly.node = model.timeline().clips[0].node;
        picOnly.mediaType = nt::MediaType::Video;
        picOnly.mediaPath = p2Path;
        picOnly.media.picture = p2Lease;
        picOnly.pictureLoadState = nt::MediaLoadState::Ready;
        picOnly.pictureRequestGeneration = 2;
        model.registerMedia(picOnly);

        const auto& after = model.timeline().clips[0];
        QCOMPARE(after.media.picture, p2Lease);
        QCOMPARE(after.mediaPath, p2Path);
        QCOMPARE(after.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(after.media.audio, a1Lease);
        QCOMPARE(after.audioPath, a1Path);
        QCOMPARE(after.audioLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(after.media.matte, m1Lease);
        QCOMPARE(after.generatedMattePath, m1Path);
        QCOMPARE(after.matteLoadState, nt::MediaLoadState::Ready);
    }
    void perSlotGenerationAndPendingRefreshHighWaterMark() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto makeLease = [&](const QString& name) {
            const QString path = dir.filePath(name);
            QFile file(path);
            if (!file.open(QIODevice::WriteOnly)) { qFatal("cannot create test lease file"); }
            file.write(name.toUtf8());
            file.close();
            auto opened = nodetool::MediaLease::openLocal(path.toStdString());
            if (!opened) { qFatal("cannot open local lease"); }
            return std::pair{path.toStdString(),
                             std::make_shared<const nodetool::MediaLease>(std::move(opened).value())};
        };
        const auto [p1Path, p1Lease] = makeLease("gen1.mp4");
        const auto [p2Path, p2Lease] = makeLease("gen2.mp4");
        const auto [p3Path, p3Lease] = makeLease("gen3.mp4");
        const auto [m1Path, m1Lease] = makeLease("matte1.mp4");
        const auto [m5Path, m5Lease] = makeLease("matte5.mp4");

        const QString primaryId(32, u'a');
        const QString matteId(32, u'b');
        const QJsonObject raw{
            {"id", "seq"}, {"name", "Generations"}, {"fps", 30}, {"width", 640}, {"height", 360},
            {"durationMs", 2000}, {"updatedAt", "u0"},
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}, {"name", "Video"}}}},
            {"clips", QJsonArray{QJsonObject{
                {"id", "c1"}, {"trackId", "v"}, {"name", "C1"}, {"mediaType", "video"},
                {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                {"currentAssetId", primaryId},
                {"generatedMatte", QJsonObject{{"assetId", matteId}, {"status", "ready"}}},
                {"startMs", 0}, {"durationMs", 1000}}}}};
        auto parsed = nt::parseTimelineJson(QJsonDocument(raw).toJson());
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        const auto clipNode = model.timeline().clips[0].node;

        // 1. Register ready picture & matte at generation 1.
        nt::Clip gen1;
        gen1.node = clipNode;
        gen1.mediaType = nt::MediaType::Video;
        gen1.mediaPath = p1Path;
        gen1.media.picture = p1Lease;
        gen1.pictureLoadState = nt::MediaLoadState::Ready;
        gen1.pictureRequestGeneration = 1;
        gen1.generatedMattePath = m1Path;
        gen1.media.matte = m1Lease;
        gen1.matteLoadState = nt::MediaLoadState::Ready;
        gen1.matteRequestGeneration = 1;
        model.registerMedia(gen1);

        QCOMPARE(model.timeline().clips[0].media.picture, p1Lease);
        QCOMPARE(model.timeline().clips[0].pictureRequestGeneration, std::uint64_t{1});

        // 2. Pending refresh at generation 3 suppresses blanking p1, but MUST record generation 3.
        nt::Clip pendingGen3;
        pendingGen3.node = clipNode;
        pendingGen3.mediaType = nt::MediaType::Video;
        pendingGen3.pictureLoadState = nt::MediaLoadState::Pending;
        pendingGen3.pictureRequestGeneration = 3;
        model.registerMedia(pendingGen3);

        QCOMPARE(model.timeline().clips[0].media.picture, p1Lease);
        QCOMPARE(model.timeline().clips[0].pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(model.timeline().clips[0].pictureRequestGeneration, std::uint64_t{3});

        // 3. Delayed generation-2 completion MUST be rejected because generation 3 already started.
        nt::Clip staleGen2;
        staleGen2.node = clipNode;
        staleGen2.mediaType = nt::MediaType::Video;
        staleGen2.mediaPath = p2Path;
        staleGen2.media.picture = p2Lease;
        staleGen2.pictureLoadState = nt::MediaLoadState::Ready;
        staleGen2.pictureRequestGeneration = 2;
        model.registerMedia(staleGen2);

        QCOMPARE(model.timeline().clips[0].media.picture, p1Lease);
        QCOMPARE(model.timeline().clips[0].mediaPath, p1Path);
        QCOMPARE(model.timeline().clips[0].pictureRequestGeneration, std::uint64_t{3});

        // 4. Independent matte completion at generation 5 succeeds without blocking picture gen 3.
        nt::Clip matteGen5;
        matteGen5.node = clipNode;
        matteGen5.mediaType = nt::MediaType::Video;
        matteGen5.generatedMattePath = m5Path;
        matteGen5.media.matte = m5Lease;
        matteGen5.matteLoadState = nt::MediaLoadState::Ready;
        matteGen5.matteRequestGeneration = 5;
        model.registerMedia(matteGen5);

        QCOMPARE(model.timeline().clips[0].media.matte, m5Lease);
        QCOMPARE(model.timeline().clips[0].matteRequestGeneration, std::uint64_t{5});
        QCOMPARE(model.timeline().clips[0].media.picture, p1Lease);

        // 5. Real picture completion at generation 3 succeeds and does not regress matte gen 5.
        nt::Clip readyGen3;
        readyGen3.node = clipNode;
        readyGen3.mediaType = nt::MediaType::Video;
        readyGen3.mediaPath = p3Path;
        readyGen3.media.picture = p3Lease;
        readyGen3.pictureLoadState = nt::MediaLoadState::Ready;
        readyGen3.pictureRequestGeneration = 3;
        readyGen3.matteLoadState = nt::MediaLoadState::Pending;
        readyGen3.matteRequestGeneration = 3;
        model.registerMedia(readyGen3);

        QCOMPARE(model.timeline().clips[0].media.picture, p3Lease);
        QCOMPARE(model.timeline().clips[0].mediaPath, p3Path);
        QCOMPARE(model.timeline().clips[0].pictureRequestGeneration, std::uint64_t{3});
        QCOMPARE(model.timeline().clips[0].media.matte, m5Lease);
        QCOMPARE(model.timeline().clips[0].generatedMattePath, m5Path);
        QCOMPARE(model.timeline().clips[0].matteRequestGeneration, std::uint64_t{5});
    }
};
QTEST_MAIN(TestSyncModel)
#include "tst_syncmodel.moc"
