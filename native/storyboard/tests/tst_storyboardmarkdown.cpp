// The native-only behaviour of the storyboard Markdown port. Agreement with
// the TypeScript reference is checked by storyboard-markdown.oracle.test.mjs.
#include "StoryboardMarkdown.h"

#include <QElapsedTimer>
#include <QJsonArray>
#include <QRegularExpression>
#include <QtTest>

using namespace nt::storyboard;

class TestStoryboardMarkdown : public QObject {
    Q_OBJECT
private slots:
    void trailingLineBreakEndsTheText() {
        QCOMPARE(markdownLines(QStringLiteral("a\nb\n")), QStringList({"a", "b"}));
        QCOMPARE(markdownLines(QString()), QStringList({QString()}));
    }

    void newHeadingsGetHexIds() {
        const auto result = parseStoryboardMarkdown(markdownLines(QStringLiteral("### Shot\nAction.")), nullptr);
        QCOMPARE(result.missingIds.size(), 1);
        static const QRegularExpression hex(QStringLiteral("^[0-9a-f]{32}$"));
        QVERIFY(hex.match(result.missingIds.first().id).hasMatch());
        QVERIFY(!result.missingIds.first().replace.has_value());
        QCOMPARE(result.shotOrder, QStringList({result.missingIds.first().id}));
    }

    void roundTripsABoard() {
        const MarkdownEntities entities{{QStringLiteral("nova"), {QStringLiteral("Nova"), QStringLiteral("character"), {}}}};
        const QString markdown = QStringLiteral("# Film {#sp}\n\n- **Aspect ratio:** 16:9\n\n### Opening {#s1}\n![Still](asset://abc.png)\n\n"
                                                "[Nova](entity://nova) wakes.\n\n- **Duration:** 2.5s\n");
        const auto first = parseStoryboardMarkdown(markdownLines(markdown), nullptr, entities);
        QVERIFY(first.warnings.isEmpty());
        QVERIFY(first.missingIds.isEmpty());
        const QJsonObject shot = first.document.value("shots").toArray().first().toObject();
        QCOMPARE(shot.value("action").toString(), QStringLiteral("Nova wakes."));
        QCOMPARE(shot.value("entity_ids").toArray(), QJsonArray({"nova"}));
        QCOMPARE(shot.value("keyframe").toObject().value("asset_id").toString(), QStringLiteral("abc"));
        QCOMPARE(storyboardToMarkdown(first.document, entities), markdown);
        const auto second = parseStoryboardMarkdown(markdownLines(markdown), &first.document, entities);
        QCOMPARE(second.document, first.document);
    }

    void tokensAddUpToTheLine() {
        const QString line = QStringLiteral("- **Continuity:** until [Shot 2](#b) with [Nova](entity://nova) {#c1}");
        QString joined;
        for (const auto& token : tokenizeStoryboardLine(line)) joined += token.text;
        QCOMPARE(joined, line);
    }

    void readsLongLinesInLinearTime() {
        const QString uri = QStringLiteral("asset://a.mp4#") + QStringLiteral(".m4v#").repeated(50000);
        const QStringList lines{QStringLiteral("### Shot {#s1}"), QStringLiteral("![Clip](%1)").arg(uri), QStringLiteral("Action."),
            QStringLiteral("- **Motion:**") + QString(50000, QLatin1Char(' ')) + QStringLiteral("slow"),
            QStringLiteral("#") + QString(50000, QLatin1Char(' ')) + QStringLiteral("Act"),
            QStringLiteral("*") + QString(50000, QLatin1Char(' ')) + QStringLiteral("note")};
        QElapsedTimer timer;
        timer.start();
        const auto result = parseStoryboardMarkdown(lines, nullptr);
        for (const auto& line : lines) tokenizeStoryboardLine(line);
        QVERIFY2(timer.elapsed() < 2000, qPrintable(QStringLiteral("%1 ms").arg(timer.elapsed())));
        const QJsonObject shot = result.document.value("shots").toArray().first().toObject();
        QCOMPARE(shot.value("clip").toObject().value("uri").toString(), uri);
        QCOMPARE(shot.value("motion").toString(), QStringLiteral("slow"));
    }

    void preservesNullAndLegacyCameraOnUnrelatedEdit() {
        const QJsonObject base{
            {QStringLiteral("brief"), QString()},
            {QStringLiteral("style"), QString()},
            {QStringLiteral("aspectRatio"), QStringLiteral("16:9")},
            {QStringLiteral("shots"), QJsonArray{
                QJsonObject{{QStringLiteral("id"), QStringLiteral("s1")}, {QStringLiteral("action"), QStringLiteral("Lake.")},
                            {QStringLiteral("camera"), QStringLiteral("Extreme wide, low at the waterline")}},
                QJsonObject{{QStringLiteral("id"), QStringLiteral("s2")}, {QStringLiteral("action"), QStringLiteral("Dock.")},
                            {QStringLiteral("camera"), QJsonValue::Null}},
                QJsonObject{{QStringLiteral("id"), QStringLiteral("s3")}, {QStringLiteral("action"), QStringLiteral("Pier.")}},
                QJsonObject{{QStringLiteral("id"), QStringLiteral("s4")}, {QStringLiteral("action"), QStringLiteral("Lantern.")},
                            {QStringLiteral("camera"), QJsonObject{}}},
                QJsonObject{{QStringLiteral("id"), QStringLiteral("s5")}, {QStringLiteral("action"), QStringLiteral("Boat.")},
                            {QStringLiteral("camera"), QJsonObject{{QStringLiteral("framing"), QStringLiteral("wide")},
                                                                   {QStringLiteral("custom_rig"), QStringLiteral("crane")}}}},
            }},
        };

        const QString md = storyboardToMarkdown(base).replace(QStringLiteral("Lake."), QStringLiteral("Lake at dusk."));
        const auto parsed = parseStoryboardMarkdown(markdownLines(md), &base);
        QVERIFY(parsed.warnings.isEmpty());
        const QJsonArray shots = parsed.document.value(QStringLiteral("shots")).toArray();
        QCOMPARE(shots.size(), 5);
        QCOMPARE(shots.at(0).toObject().value(QStringLiteral("action")).toString(), QStringLiteral("Lake at dusk."));
        QCOMPARE(shots.at(0).toObject().value(QStringLiteral("camera")).toString(),
                 QStringLiteral("Extreme wide, low at the waterline"));
        QVERIFY(shots.at(1).toObject().contains(QStringLiteral("camera")));
        QVERIFY(shots.at(1).toObject().value(QStringLiteral("camera")).isNull());
        QVERIFY(!shots.at(2).toObject().contains(QStringLiteral("camera")));
        QVERIFY(shots.at(3).toObject().value(QStringLiteral("camera")).isObject());
        QVERIFY(shots.at(3).toObject().value(QStringLiteral("camera")).toObject().isEmpty());
        QCOMPARE(shots.at(4).toObject().value(QStringLiteral("camera")).toObject().value(QStringLiteral("custom_rig")).toString(),
                 QStringLiteral("crane"));

        // Explicit camera edit in Markdown seeds legacy string into movement instead of discarding it.
        const QString editedCam = QStringLiteral("### Shot {#s1}\nLake.\n\n- **Lens:** 35mm\n");
        const auto parsedCam = parseStoryboardMarkdown(markdownLines(editedCam), &base);
        const QJsonObject camObj = parsedCam.document.value(QStringLiteral("shots")).toArray().at(0)
            .toObject().value(QStringLiteral("camera")).toObject();
        QCOMPARE(camObj.value(QStringLiteral("lens")).toString(), QStringLiteral("35mm"));
        QCOMPARE(camObj.value(QStringLiteral("movement")).toString(),
                 QStringLiteral("Extreme wide, low at the waterline"));

        // Explicit Camera movement overrides the legacy string.
        const QString overrideMov = QStringLiteral(
            "### Shot {#s1}\nLake.\n\n- **Lens:** 35mm\n- **Camera movement:** Static\n");
        const auto parsedOverride = parseStoryboardMarkdown(markdownLines(overrideMov), &base);
        const QJsonObject overrideCam = parsedOverride.document.value(QStringLiteral("shots")).toArray().at(0)
            .toObject().value(QStringLiteral("camera")).toObject();
        QCOMPARE(overrideCam.value(QStringLiteral("lens")).toString(), QStringLiteral("35mm"));
        QCOMPARE(overrideCam.value(QStringLiteral("movement")).toString(), QStringLiteral("Static"));

        // Whitespace-only legacy camera string does not seed an empty movement.
        const QJsonObject wsBase{
            {QStringLiteral("shots"), QJsonArray{
                QJsonObject{{QStringLiteral("id"), QStringLiteral("ws1")},
                            {QStringLiteral("action"), QStringLiteral("Pier.")},
                            {QStringLiteral("camera"), QStringLiteral("  \u2003  ")}},
            }},
        };
        const QString wsEdit = QStringLiteral("### Shot {#ws1}\nPier.\n\n- **Lens:** 85mm\n");
        const auto parsedWs = parseStoryboardMarkdown(markdownLines(wsEdit), &wsBase);
        const QJsonObject wsCam = parsedWs.document.value(QStringLiteral("shots")).toArray().at(0)
            .toObject().value(QStringLiteral("camera")).toObject();
        QCOMPARE(wsCam.value(QStringLiteral("lens")).toString(), QStringLiteral("85mm"));
        QVERIFY(!wsCam.contains(QStringLiteral("movement")));
    }
};

QTEST_GUILESS_MAIN(TestStoryboardMarkdown)
#include "tst_storyboardmarkdown.moc"
