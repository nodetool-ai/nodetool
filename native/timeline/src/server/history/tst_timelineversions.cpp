// The History panel's rows: daemon rows and server list items read the same,
// newest first, and a timeline opened from a file keeps no versions.
#include "model/TimelineModel.h"
#include "server/history/TimelineVersions.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QtTest>

// Thread affinity: the test thread only.
class TestTimelineVersions : public QObject {
    Q_OBJECT
private slots:
    void readsDaemonRowsAndServerItemsAlike() {
        const QJsonArray daemonRows{
            QJsonObject{{"id", "a"}, {"timeline_id", "t"}, {"version", 1}, {"save_type", "autosave"},
                        {"created_at", "2026-12-12T10:00:00Z"}, {"duration_ms", 4000}},
            QJsonObject{{"id", "b"}, {"timeline_id", "t"}, {"version", 3}, {"name", "Cut 2"}, {"save_type", "manual"},
                        {"created_at", "2026-12-12T12:00:00Z"}, {"duration_ms", 5000}},
            QJsonObject{{"id", "c"}, {"timeline_id", "t"}, {"version", 2}, {"name", QJsonValue::Null}, {"save_type", "restore"}},
            QJsonObject{{"id", "no-version"}},
        };
        const auto rows = nt::server::timelineVersionRows(daemonRows);
        QCOMPARE(rows.size(), 3);
        QCOMPARE(rows[0].toMap().value("version").toInt(), 3);
        QCOMPARE(rows[0].toMap().value("name").toString(), "Cut 2");
        QCOMPARE(rows[0].toMap().value("saveType").toString(), "manual");
        QCOMPARE(rows[0].toMap().value("durationMs").toDouble(), 5000.0);
        QCOMPARE(rows[1].toMap().value("version").toInt(), 2);
        QCOMPARE(rows[1].toMap().value("name").toString(), QString());
        QCOMPARE(rows[2].toMap().value("createdAt").toString(), "2026-12-12T10:00:00Z");

        const QJsonArray serverItems{QJsonObject{{"id", "b"}, {"timelineId", "t"}, {"version", 3}, {"name", "Cut 2"},
                                                 {"saveType", "manual"}, {"createdAt", "2026-12-12T12:00:00Z"},
                                                 {"durationMs", 5000}, {"fps", 30}, {"width", 1920}, {"height", 1080}}};
        QCOMPARE(nt::server::timelineVersionRows(serverItems).front(), rows.front());
    }
    void unavailableWithoutAStoredTimeline() {
        nt::server::TimelineVersions versions;
        QVERIFY(!versions.available());
        TimelineModel timeline;
        versions.setTimeline(&timeline);
        QVERIFY(!versions.available());
        // Refused rather than started: nothing to ask.
        versions.refresh();
        QVERIFY(!versions.busy());
    }
};

QTEST_MAIN(TestTimelineVersions)
#include "tst_timelineversions.moc"
