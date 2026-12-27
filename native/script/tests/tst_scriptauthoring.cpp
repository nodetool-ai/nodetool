#include "ScriptAuthoring.h"
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QtTest>
class ScriptAuthoringTest : public QObject {
    Q_OBJECT
private slots:
    void webStoreActionsAndPanelProjection() {
        QFile file(QFileInfo(QString::fromUtf8(__FILE__)).absolutePath() + "/fixtures/script-authoring-web.json");
        QVERIFY(file.open(QIODevice::ReadOnly));
        const auto fixture = QJsonDocument::fromJson(file.readAll()).object();
        QVERIFY(!fixture.isEmpty());
        for (const auto& name : {"add", "addEmpty"}) {
            const auto test = fixture.value(name).toObject();
            QCOMPARE(nt::script::addScriptLine(test.value("script").toObject(), test.value("payload").toObject()), test.value("expected").toObject());
        }
        const auto patch = fixture.value("patch").toObject();
        QCOMPARE(nt::script::patchScriptLineText(patch.value("script").toObject(), patch.value("payload").toObject()), patch.value("expected").toObject());
        const auto remove = fixture.value("remove").toObject();
        QCOMPARE(nt::script::removeEmptyScriptLine(remove.value("script").toObject(), remove.value("payload").toObject()), remove.value("expected").toObject());
        const auto rows = fixture.value("rows").toObject();
        QCOMPARE(nt::script::scriptPanelRows(rows.value("script").toObject(), rows.value("timeline").toObject()), rows.value("expected").toArray());
        QCOMPARE(nt::script::scriptPanelHeader(rows.value("script").toObject()), (QJsonObject{{"title", "Demo script"}, {"lineCount", 5}}));
        QCOMPARE(nt::script::scriptPanelHeader({}), (QJsonObject{{"title", "Untitled script"}, {"lineCount", 0}}));
    }
    void backspaceOnlyRemovesExactlyEmptyText() {
        const QJsonObject empty{{"id", "empty"}, {"text", ""}, {"takes", QJsonArray{}}};
        const QJsonObject spaces{{"id", "spaces"}, {"text", " "}, {"takes", QJsonArray{}}};
        const QJsonObject section{{"id", "section"}, {"lines", QJsonArray{empty, spaces}}};
        const QJsonObject script{{"id", "script"}, {"document", QJsonObject{{"sections", QJsonArray{section}}}}};
        QCOMPARE(nt::script::removeEmptyScriptLine(script, {{"lineId", "spaces"}}), script);
        const auto updated = nt::script::removeEmptyScriptLine(script, {{"lineId", "empty"}});
        const auto lines = updated.value("document").toObject().value("sections").toArray().at(0).toObject().value("lines").toArray();
        QCOMPARE(lines, QJsonArray{spaces});
    }
    void linePrefixesOnlyAliasCanonicalIds() {
        const QString canonical = "123456789abc123456789abc12345678";
        const QString legacy = "abcdef123456zzzzzzzzzzzzzzzzzzzz";
        const QJsonObject first{{"id", canonical}, {"text", "First"}, {"takes", QJsonArray{}}};
        const QJsonObject second{{"id", legacy}, {"text", "Second"}, {"takes", QJsonArray{}}};
        const QJsonObject section{{"id", "section"}, {"lines", QJsonArray{first, second}}};
        const QJsonObject script{{"id", "script"}, {"document", QJsonObject{{"sections", QJsonArray{section}}}}};
        const auto updated = nt::script::patchScriptLineText(script, {{"lineId", canonical.left(12)}, {"text", "Updated"}});
        QCOMPARE(updated.value("document").toObject().value("sections").toArray().at(0).toObject().value("lines").toArray().at(0).toObject().value("text").toString(), QString("Updated"));
        QCOMPARE(nt::script::patchScriptLineText(script, {{"lineId", legacy.left(12)}, {"text", "Refused"}}), script);
        QVERIFY(nt::script::patchScriptLineText(script, {{"lineId", legacy}, {"text", "Exact"}}) != script);
    }
    void lineEditsMatchTheWebStore() {
        const QJsonObject a{{"id", "a"}, {"text", "Hello"}, {"speakerId", "s1"}, {"direction", "warm"}, {"pauseAfterMs", 500}, {"takes", QJsonArray{QJsonObject{{"id", "t1"}}}}, {"currentTakeId", "t1"}};
        const QJsonObject b{{"id", "b"}, {"text", "World"}, {"takes", QJsonArray{}}};
        const QJsonObject c{{"id", "c"}, {"text", "Next scene"}, {"takes", QJsonArray{}}};
        const QJsonObject script{{"id", "script"}, {"updatedAt", "rev"}, {"document", QJsonObject{
            {"cast", QJsonArray{QJsonObject{{"id", "s1"}, {"name", "Ana"}}}},
            {"sections", QJsonArray{QJsonObject{{"id", "one"}, {"title", "One"}, {"lines", QJsonArray{a, b}}}, QJsonObject{{"id", "two"}, {"lines", QJsonArray{c}}}}}}}};
        const auto ids = [](const QJsonObject& updated) {
            QStringList result;
            for (const auto& section : updated.value("document").toObject().value("sections").toArray()) {
                QStringList lines;
                for (const auto& line : section.toObject().value("lines").toArray()) { lines.append(line.toObject().value("id").toString()); }
                result.append(section.toObject().value("id").toString() + ":" + lines.join(","));
            }
            return result.join(" ");
        };
        const auto line = [](const QJsonObject& updated, qsizetype section, qsizetype index) {
            return updated.value("document").toObject().value("sections").toArray().at(section).toObject().value("lines").toArray().at(index).toObject();
        };
        // Removal ignores text and takes. Unknown ids change nothing.
        QCOMPARE(ids(nt::script::removeScriptLine(script, {{"lineId", "a"}})), QString("one:b two:c"));
        QCOMPARE(nt::script::removeScriptLine(script, {{"lineId", "missing"}}), script);
        QCOMPARE(nt::script::removeScriptLine(script, {{"lineId", "a"}}).value("updatedAt").toString(), QString("rev"));
        // Insertion above, below and at a section index. A taken id changes nothing.
        QCOMPARE(ids(nt::script::insertScriptLine(script, {{"anchorLineId", "a"}, {"placement", "above"}, {"lineId", "n"}})), QString("one:n,a,b two:c"));
        QCOMPARE(ids(nt::script::insertScriptLine(script, {{"anchorLineId", "a"}, {"placement", "below"}, {"lineId", "n"}})), QString("one:a,n,b two:c"));
        QCOMPARE(ids(nt::script::insertScriptLine(script, {{"sectionId", "two"}, {"index", 99}, {"lineId", "n"}})), QString("one:a,b two:c,n"));
        QCOMPARE(nt::script::insertScriptLine(script, {{"anchorLineId", "a"}, {"lineId", "b"}}), script);
        const auto inserted = line(nt::script::insertScriptLine(script, {{"anchorLineId", "a"}, {"lineId", "n"}, {"speakerId", "s1"}}), 0, 1);
        QCOMPARE(inserted, (QJsonObject{{"id", "n"}, {"text", ""}, {"takes", QJsonArray{}}, {"speakerId", "s1"}}));
        const auto generated = line(nt::script::insertScriptLine(script, {{"anchorLineId", "b"}}), 0, 2).value("id").toString();
        QVERIFY(QRegularExpression("^[0-9a-f]{32}$").match(generated).hasMatch());
        // A duplicate keeps the writing and drops the takes.
        const auto duplicated = nt::script::duplicateScriptLine(script, {{"lineId", "a"}, {"newLineId", "d"}});
        QCOMPARE(ids(duplicated), QString("one:a,d,b two:c"));
        QCOMPARE(line(duplicated, 0, 1), (QJsonObject{{"id", "d"}, {"text", "Hello"}, {"speakerId", "s1"}, {"direction", "warm"}, {"pauseAfterMs", 500}, {"takes", QJsonArray{}}, {"currentTakeId", QJsonValue::Null}}));
        // A split keeps the head's takes, moves the pause to the tail and continues the speaker.
        const auto split = nt::script::splitScriptLine(script, {{"lineId", "a"}, {"before", "Hel"}, {"after", "lo"}, {"newLineId", "s"}});
        QCOMPARE(ids(split), QString("one:a,s,b two:c"));
        QCOMPARE(line(split, 0, 0).value("text").toString(), QString("Hel"));
        QVERIFY(!line(split, 0, 0).contains("pauseAfterMs"));
        QCOMPARE(line(split, 0, 0).value("currentTakeId").toString(), QString("t1"));
        QCOMPARE(line(split, 0, 1), (QJsonObject{{"id", "s"}, {"text", "lo"}, {"speakerId", "s1"}, {"direction", "warm"}, {"pauseAfterMs", 500}, {"takes", QJsonArray{}}, {"currentTakeId", QJsonValue::Null}}));
        QCOMPARE(nt::script::splitScriptLine(script, {{"lineId", "a"}, {"before", "Hel"}}), script);
        // Moves before a line or to the end of a section, across sections.
        QCOMPARE(ids(nt::script::moveScriptLine(script, {{"lineId", "c"}, {"targetSectionId", "one"}, {"beforeLineId", "b"}})), QString("one:a,c,b two:"));
        QCOMPARE(ids(nt::script::moveScriptLine(script, {{"lineId", "a"}, {"targetSectionId", "one"}, {"beforeLineId", QJsonValue::Null}})), QString("one:b,a two:c"));
        QCOMPARE(nt::script::moveScriptLine(script, {{"lineId", "a"}, {"targetSectionId", "one"}, {"beforeLineId", "a"}}), script);
        QCOMPARE(nt::script::moveScriptLine(script, {{"lineId", "a"}, {"targetSectionId", "missing"}}), script);
        // One step at a time, crossing section edges, stopping at the ends.
        QCOMPARE(ids(nt::script::stepScriptLine(script, {{"lineId", "a"}, {"delta", 1}})), QString("one:b,a two:c"));
        QCOMPARE(ids(nt::script::stepScriptLine(script, {{"lineId", "b"}, {"delta", 1}})), QString("one:a two:b,c"));
        QCOMPARE(ids(nt::script::stepScriptLine(script, {{"lineId", "c"}, {"delta", -1}})), QString("one:a,b,c two:"));
        QCOMPARE(ids(nt::script::stepScriptLine(script, {{"lineId", "b"}, {"delta", -1}})), QString("one:b,a two:c"));
        QCOMPARE(nt::script::stepScriptLine(script, {{"lineId", "a"}, {"delta", -1}}), script);
        QCOMPARE(nt::script::stepScriptLine(script, {{"lineId", "c"}, {"delta", 1}}), script);
        QCOMPARE(nt::script::stepScriptLine(script, {{"lineId", "a"}, {"delta", 2}}), script);
    }
    void sectionAndSpeakerEditsMatchTheWebStore() {
        const QJsonObject a{{"id", "a"}, {"text", "Hello"}, {"speakerId", "s1"}, {"takes", QJsonArray{}}};
        const QJsonObject script{{"id", "script"}, {"document", QJsonObject{
            {"cast", QJsonArray{QJsonObject{{"id", "s1"}, {"name", "Ana"}}}},
            {"sections", QJsonArray{QJsonObject{{"id", "one"}, {"title", "One"}, {"lines", QJsonArray{a}}}}}}}};
        const auto sections = [](const QJsonObject& updated) { return updated.value("document").toObject().value("sections").toArray(); };
        const auto added = nt::script::addScriptSection(script, {{"sectionId", "two"}, {"title", "Two"}, {"lineId", "b"}});
        QCOMPARE(sections(added).at(1).toObject(), (QJsonObject{{"id", "two"}, {"title", "Two"}, {"lines", QJsonArray{QJsonObject{{"id", "b"}, {"text", ""}, {"takes", QJsonArray{}}}}}}));
        const auto before = nt::script::addScriptSection(added, {{"sectionId", "mid"}, {"afterSectionId", "one"}});
        QCOMPARE(sections(before).at(1).toObject(), (QJsonObject{{"id", "mid"}, {"lines", QJsonArray{}}}));
        QCOMPARE(nt::script::addScriptSection(script, {{"sectionId", "one"}}), script);
        QCOMPARE(nt::script::addScriptSection(script, {{"sectionId", "x"}, {"lineId", "a"}}), script);
        QCOMPARE(sections(nt::script::setScriptSectionTitle(script, {{"sectionId", "one"}, {"title", "Opening"}})).at(0).toObject().value("title").toString(), QString("Opening"));
        QCOMPARE(nt::script::setScriptSectionTitle(script, {{"sectionId", "one"}}), script);
        QCOMPARE(sections(nt::script::removeScriptSection(added, {{"sectionId", "one"}})).size(), 1);
        QCOMPARE(nt::script::removeScriptSection(script, {{"sectionId", "missing"}}), script);
        // A new speaker gets a numbered name and joins the line it was made for.
        const auto speaker = nt::script::addScriptSpeaker(script, {{"speakerId", "s2"}, {"lineId", "a"}});
        QCOMPARE(speaker.value("document").toObject().value("cast").toArray().at(1).toObject(), (QJsonObject{{"id", "s2"}, {"name", "Speaker 2"}, {"voice", QJsonValue::Null}}));
        QCOMPARE(sections(speaker).at(0).toObject().value("lines").toArray().at(0).toObject().value("speakerId").toString(), QString("s2"));
        QCOMPARE(nt::script::addScriptSpeaker(script, {{"speakerId", "s1"}}), script);
        // Removing a speaker unassigns its lines.
        const auto removed = nt::script::removeScriptSpeaker(script, {{"speakerId", "s1"}});
        QVERIFY(removed.value("document").toObject().value("cast").toArray().isEmpty());
        QVERIFY(sections(removed).at(0).toObject().value("lines").toArray().at(0).toObject().value("speakerId").isNull());
        QCOMPARE(nt::script::removeScriptSpeaker(script, {{"speakerId", "missing"}}), script);
    }
    void editorUrlPreservesOriginAndEncodesOneIdSegment() {
        const auto url = nt::script::scriptEditorUrl(QUrl("https://user:password@example.test:8123/api?token=secret#fragment"), "personal:alice/a?#");
        QCOMPARE(url.toEncoded(), QByteArray("https://example.test:8123/studio/script/personal%3Aalice%2Fa%3F%23"));
        QVERIFY(nt::script::scriptEditorUrl(QUrl("file:///tmp/api"), "script").isEmpty());
        QVERIFY(nt::script::scriptEditorUrl(QUrl("https://example.test"), "").isEmpty());
    }
    void preservesExactInt64ExtensionFieldsAcrossEdits() {
        constexpr qint64 exact = 9007199254740993LL;
        const QJsonObject script{{"id", "script"}, {"document", QJsonObject{
            {"extensionId", exact},
            {"sections", QJsonArray{QJsonObject{{"id", "one"}, {"lines", QJsonArray{QJsonObject{{"id", "a"}, {"text", "Old"}, {"takes", QJsonArray{}}}}}}}}}}};
        const auto updated = nt::script::patchScriptLineText(script, {{"lineId", "a"}, {"text", "New"}});
        QCOMPARE(updated.value("document").toObject().value("extensionId").toInteger(), exact);
    }
};
QTEST_GUILESS_MAIN(ScriptAuthoringTest)
#include "tst_scriptauthoring.moc"
