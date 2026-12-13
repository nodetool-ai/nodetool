// The Code panel's reads: server scene reports, the stored source of a local
// document, and a timeline opened from a file has no code to show.
#include "model/TimelineModel.h"
#include "server/code/TimelineCode.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QtTest>

// Thread affinity: the test thread only.
class TestTimelineCode : public QObject {
    Q_OBJECT
private slots:
    void readsServerScenes() {
        const QJsonArray scenes{QJsonObject{{"name", "intro"}, {"groupId", "g1"}, {"edited", false}},
                                QJsonObject{{"name", "outro"}, {"groupId", "g2"}, {"edited", true}},
                                QJsonObject{{"groupId", "nameless"}}};
        const auto rows = nt::server::timelineCodeScenes(scenes);
        QCOMPARE(rows.size(), 2);
        QCOMPARE(rows[0].toMap().value("name").toString(), "intro");
        QCOMPARE(rows[0].toMap().value("edited").toBool(), false);
        QCOMPARE(rows[1].toMap().value("groupId").toString(), "g2");
        QCOMPARE(rows[1].toMap().value("edited").toBool(), true);
    }
    void readsTheStoredSourceOfALocalDocument() {
        const auto clip = [](const char* id, const char* scene) {
            QJsonObject c{{"id", id}, {"trackId", "v"}, {"name", id}, {"startMs", 0}, {"durationMs", 1000},
                          {"mediaType", "group"}, {"sourceType", "generated"}, {"status", "draft"}, {"versions", QJsonArray{}}};
            if (scene) c.insert("sourceScene", scene);
            return c;
        };
        const QJsonObject json{
            {"id", "t"}, {"name", "T"}, {"fps", 30}, {"width", 640}, {"height", 360},
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"name", "v"}, {"type", "video"}, {"index", 0}}}},
            {"clips", QJsonArray{clip("g1", "intro"), clip("other", nullptr)}},
            {"source", QJsonObject{{"lang", "js"}, {"code", "scene('intro')"}, {"bakedAt", "2026-12-13T09:00:00Z"},
                                   {"scenes", QJsonObject{{"intro", QJsonObject{{"hash", "a"}}},
                                                          {"gone", QJsonObject{{"hash", "b"}}}}}}}};
        const auto local = nt::server::localTimelineCode(nt::schema::Document::fromJson(json));
        QCOMPARE(local.value("code").toString(), "scene('intro')");
        QCOMPARE(local.value("bakedAt").toString(), "2026-12-13T09:00:00Z");
        const auto scenes = local.value("scenes").toList();
        QCOMPARE(scenes.size(), 2);
        // QJsonObject keys come sorted: "gone" first. Its group is missing, so it counts as edited.
        QCOMPARE(scenes[0].toMap().value("name").toString(), "gone");
        QCOMPARE(scenes[0].toMap().value("edited").toBool(), true);
        QCOMPARE(scenes[1].toMap().value("groupId").toString(), "g1");
        QCOMPARE(scenes[1].toMap().value("edited").toBool(), false);

        QJsonObject plain = json;
        plain.remove("source");
        const auto none = nt::server::localTimelineCode(nt::schema::Document::fromJson(plain));
        QCOMPARE(none.value("code").toString(), QString());
        QVERIFY(none.value("scenes").toList().isEmpty());
    }
    void unavailableWithoutAStoredTimeline() {
        nt::server::TimelineCode code;
        QVERIFY(!code.available());
        QVERIFY(!code.canBake());
        TimelineModel timeline;
        code.setTimeline(&timeline);
        QVERIFY(!code.available());
        code.refresh();
        QVERIFY(!code.busy());
        QVERIFY(!code.loaded());
        // A bake is refused without a server.
        code.bake("x");
        QVERIFY(!code.busy());
    }
};

QTEST_MAIN(TestTimelineCode)
#include "tst_timelinecode.moc"
