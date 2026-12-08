#include "model/TimelineJson.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QTest>

class TestTimelineJson : public QObject {
    Q_OBJECT

private slots:
    void normalizesLegacyInstruments() {
        const auto r = nt::parseTimelineJson(R"({"tracks":[
          {"id":"d","type":"midi","instrument":{"type":"drum","kit":"uzu"}},
          {"id":"w","type":"midi","instrument":{"type":"wavetable","oscA":{"table":2},"filterType":"LP 24"}},
          {"id":"b","type":"midi","instrument":{"type":"bass","waveform":"square"}},
          {"id":"s","type":"midi","instrument":{"type":"sampler"}},
          {"id":"v","type":"midi","instrument":{"type":"vst","plugin":{"uid":"test"},"state":"saved"}},
          {"id":"f","type":"midi","instrument":{"type":"future","custom":42}}
        ]})");
        QVERIFY2(r.timeline.has_value(), qPrintable(r.error));
        const auto tracks = r.timeline->document().toJson().value("tracks").toArray();  // json-boundary: the test checks the instrument JSON shape that decode keeps
        const auto drum = tracks[0].toObject().value("instrument").toObject();
        QCOMPARE(drum.value("kit").toString(), QString("uzu"));
        QCOMPARE(drum.value("baseNote").toInt(), 36);
        QVERIFY(drum.value("pads").isArray());
        const auto wt = tracks[1].toObject().value("instrument").toObject();
        QCOMPARE(wt.value("oscA").toObject().value("table").toString(), QString("pulse"));
        QCOMPARE(wt.value("oscA").toObject().value("position").toDouble(), 0.0);
        QCOMPARE(wt.value("filterType").toString(), QString("lp24"));
        QCOMPARE(tracks[2].toObject().value("instrument").toObject().value("position").toDouble(), 1.0);
        QVERIFY(tracks[3].toObject().value("instrument").toObject().value("oneShot").isBool());
        const auto vst = tracks[4].toObject().value("instrument").toObject();
        QCOMPARE(vst.value("plugin").toObject().value("uid").toString(), QString("test"));
        QCOMPARE(vst.value("state").toString(), QString("saved"));
        QCOMPARE(tracks[5].toObject().value("instrument").toObject().value("custom").toInt(), 42);
        const auto again = nt::parseTimeline(r.timeline->document().toJson());  // json-boundary: whole-document JSON equals the expected JSON
        QVERIFY(again.timeline.has_value());
        QCOMPARE(again.timeline->document().toJson(), r.timeline->document().toJson());  // json-boundary: whole-document JSON equals the expected JSON
        for (qsizetype i = 0; i < tracks.size(); ++i) {
            QCOMPARE(r.timeline->tracks[static_cast<std::size_t>(i)].node.get().toJson(), tracks[i].toObject());  // json-boundary: clip JSON equals the expected JSON
        }
    }
    void parsesThreeTracksFixture() {
        const auto r = nt::loadTimelineFile(QStringLiteral(NT_FIXTURES_DIR "/three-tracks.json"));
        QVERIFY2(r.timeline.has_value(), qPrintable(r.error));
        const nt::Timeline& tl = *r.timeline;
        QCOMPARE(tl.id, std::string("seq-three-tracks"));
        QCOMPARE(tl.fps, 30.0);
        QCOMPARE(tl.width, 1920);
        QCOMPARE(tl.height, 1080);
        QCOMPARE(tl.durationMs, 20000.0);
        QCOMPARE(tl.tracks.size(), size_t(3));
        QCOMPARE(tl.clips.size(), size_t(6));
        QCOMPARE(tl.tracks[0].type, nt::TrackType::Overlay);

        const nt::Clip& pipB = tl.clips[2];
        QCOMPARE(pipB.id, std::string("clip-pip-b"));
        QCOMPARE(pipB.inPointMs, 1500.0);
        QVERIFY(pipB.transform.has_value());
        QCOMPARE(pipB.transform->position.x, 460.0);
        QCOMPARE(pipB.transform->scale.y, 0.5);
        QCOMPARE(pipB.transform->rotation, 0.15);
    }

    void keepsRawObjects() {
        const auto r = nt::loadTimelineFile(QStringLiteral(NT_FIXTURES_DIR "/three-tracks.json"));
        QVERIFY(r.timeline.has_value());
        // Fields the model does not own survive in `raw`.
        QCOMPARE(r.timeline->document().projectIdOr(), QStringLiteral("native-prototype"));
        QCOMPARE(r.timeline->tracks[0].node.get().idOr(), QStringLiteral("track-v1"));
        QCOMPARE(r.timeline->clips[0].node.get().statusOr(), QStringLiteral("generated"));
    }

    void resolvesMediaPathAgainstFixtureDir() {
        const auto r = nt::loadTimelineFile(QStringLiteral(NT_FIXTURES_DIR "/media-tracks.json"));
        QVERIFY2(r.timeline.has_value(), qPrintable(r.error));
        const QString path = QString::fromStdString(r.timeline->clips[0].mediaPath);
        QVERIFY(QFileInfo(path).isAbsolute());
        QVERIFY(path.endsWith(QStringLiteral("fixtures/media/background-1080p.mp4")));
    }

    // `audioPath` (prototype-only, like `mediaPath`): the file the sound
    // reads when `mediaPath` is a video proxy with no audio (M5a, review F11).
    void resolvesAudioPathAgainstFixtureDir() {
        const auto r = nt::loadTimelineFile(QStringLiteral(NT_FIXTURES_DIR "/audio-proxy.json"));
        QVERIFY2(r.timeline.has_value(), qPrintable(r.error));
        QCOMPARE(r.timeline->clips.size(), static_cast<std::size_t>(3));
        const nt::Clip& proxied = r.timeline->clips[0];
        QVERIFY(QString::fromStdString(proxied.mediaPath).endsWith(QStringLiteral("fixtures/media/numbered-a-1080p30.mp4")));
        QVERIFY(proxied.audioPath.empty());
        const nt::Clip& proxiedAudio = r.timeline->clips[1];
        const QString audio = QString::fromStdString(proxiedAudio.audioPath);
        QVERIFY(QFileInfo(audio).isAbsolute());
        QVERIFY(audio.endsWith(QStringLiteral("fixtures/media/tone-lr-48k-stereo.wav")));
        const nt::Clip& audioOnly = r.timeline->clips[2];
        QVERIFY(audioOnly.mediaPath.empty());
        QVERIFY(QString::fromStdString(audioOnly.audioPath).endsWith(QStringLiteral("fixtures/media/tone-220-48k-mono.wav")));
    }

    void defaultsOptionalFields() {
        const QByteArray json = R"({"id":"s","name":"n","fps":24,"width":640,"height":360,"durationMs":1000,
            "tracks":[{"id":"t","name":"T","type":"video","index":0,"visible":true,"locked":false}],
            "clips":[{"id":"c","trackId":"t","name":"C","startMs":0,"durationMs":500,"mediaType":"image"}]})";
        const auto r = nt::parseTimelineJson(json);
        QVERIFY2(r.timeline.has_value(), qPrintable(r.error));
        const nt::Clip& c = r.timeline->clips[0];
        QCOMPARE(c.opacity, 1.0);
        QCOMPARE(c.inPointMs, 0.0);
        QVERIFY(!c.transform.has_value());
        QVERIFY(!c.width.has_value());
        QVERIFY(!c.transitionIn.has_value());
    }

    void parsesTransitionIn() {
        const QByteArray json = R"({"fps":30,"width":640,"height":360,
            "tracks":[{"id":"t","name":"T","type":"video","index":0,"visible":true,"locked":false}],
            "clips":[{"id":"c","trackId":"t","name":"C","startMs":0,"durationMs":500,"mediaType":"video",
                      "transitionIn":{"type":"dipToColor","durationMs":250,"easing":"easeIn"}}]})";
        const auto r = nt::parseTimelineJson(json);
        QVERIFY2(r.timeline.has_value(), qPrintable(r.error));
        const auto& tr = r.timeline->clips[0].transitionIn;
        QVERIFY(tr.has_value());
        QCOMPARE(tr->type, std::string("dipToColor"));
        QCOMPARE(tr->durationMs, 250.0);
        QCOMPARE(tr->easing, std::string("easeIn"));
    }

    void rejectsBadInput_data() {
        QTest::addColumn<QByteArray>("json");
        QTest::newRow("not json") << QByteArray("{");
        QTest::newRow("bad track type")
            << QByteArray(R"({"fps":30,"width":1,"height":1,"tracks":[{"id":"t","type":"bogus"}],"clips":[]})");
        QTest::newRow("unknown trackId")
            << QByteArray(R"({"fps":30,"width":1,"height":1,"tracks":[],"clips":[{"id":"c","trackId":"x","durationMs":1,"mediaType":"video"}]})");
        QTest::newRow("zero fps") << QByteArray(R"({"fps":0,"width":1,"height":1,"tracks":[],"clips":[]})");
    }
    void rejectsBadInput() {
        QFETCH(QByteArray, json);
        const auto r = nt::parseTimelineJson(json);
        QVERIFY(!r.timeline.has_value());
        QVERIFY(!r.error.isEmpty());
    }
};

QTEST_APPLESS_MAIN(TestTimelineJson)
#include "tst_timelinejson.moc"
