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
        loaded.timeline->clips[1].mediaPath = "/local/other.mov";
        loaded.timeline->clips[1].audioPath = "/local/other-audio.mov";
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
};
QTEST_MAIN(TestSyncModel)
#include "tst_syncmodel.moc"
