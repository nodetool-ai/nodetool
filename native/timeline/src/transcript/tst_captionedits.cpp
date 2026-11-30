// The caption edits on the typed document (src/transcript/TranscriptDocument.h).
// Each row runs one edit on one fixture document, and compares the typed
// result with the expected values in fixtures/caption-edits-expected.json. A
// parity test against the JSON edits produced those values, and the JSON
// edits are gone now. A no-op and a refusal have rows too: they return no root.
//
// Run with NT_WRITE_EXPECTED=1 to write the file again from the typed
// results, after a change that is meant to change them. Read the diff.
#include "model/DocumentEdit.h"
#include "transcript/TranscriptDocument.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTest>

using namespace nt::transcript;

namespace {

QJsonObject word(const QString& text, double start, double end, QJsonObject extra = {}) {
    extra.insert("word", text);
    extra.insert("startMs", start);
    extra.insert("endMs", end);
    return extra;
}

QJsonObject clip(const QString& id, const QString& track, double start, double duration, const QString& type,
                 const QJsonArray& words, QJsonObject extra = {}) {
    extra.insert("id", id);
    extra.insert("trackId", track);
    extra.insert("name", id);
    extra.insert("startMs", start);
    extra.insert("durationMs", duration);
    extra.insert("mediaType", type);
    extra.insert("sourceType", "imported");
    extra.insert("status", "generated");
    extra.insert("versions", QJsonArray());
    if (!words.isEmpty()) { extra.insert("caption", QJsonObject{{"words", words}, {"style", QJsonObject{{"color", "#fff"}}}}); }
    return extra;
}

QJsonObject fixture() {
    QJsonArray cWords{word("hid", -50, 0), word("one", 0, 200), word("two", 200, 400, {{"confidence", 0.5}}),
                      word("three", 400, 600), word("four", 600, 800, {{"kind", "word"}}),
                      word("five", 1800, 2000), word("six", 2000, 2200), word("late", 7000, 7200)};
    QJsonArray dWords;
    for (int i = 0; i < 14; ++i) { dWords.append(word(QStringLiteral("w%1").arg(i), i * 100, i * 100 + 100)); }
    QJsonArray clips{
        clip("c", "a", 1000, 6000, "audio", cWords),
        clip("d", "b", 1000, 5000, "audio", dWords),
        clip("e", "v", 8000, 2000, "video", {}),
        clip("f", "a", 30000, 3000, "audio", QJsonArray{word("lk", 0, 400), word("w", 400, 800)}, {{"locked", true}}),
        clip("g", "frozen", 40000, 3000, "audio", QJsonArray{word("lk", 0, 400), word("w", 400, 800)}),
        clip("h", "a", 50000, 3000, "audio", QJsonArray{word("lk", 0, 400), word("w", 400, 800)}, {{"linkId", "L"}}),
        clip("i", "b", 50000, 3000, "audio", {}, {{"linkId", "L"}, {"locked", true}}),
        clip("j", "a", 60000, 3000, "audio", QJsonArray{word("off", 0, 400), word("x", 400, 800)}, {{"enabled", false}}),
        clip("k", "a", 70000, 3000, "audio", QJsonArray{word("rev", 0, 400)}, {{"reverse", true}}),
        clip("l", "a", 80000, 3000, "audio", QJsonArray{word("remap", 0, 400)},
             {{"timeRemap", QJsonObject{{"keyframes", QJsonArray{QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 1}, {"sourceMs", 3000}}}}}}}),
        clip("m", "v", 90000, 3000, "image", {}),
        clip("n", "v", 8500, 1000, "video", QJsonArray{word("v", 0, 300)}),
        clip("p", "b", 100000, 4000, "audio", QJsonArray{word("a", 0, 100), word("b", 100, 200), word("c", 200, 300, {{"cue", "start"}}), word("d", 300, 400, {{"cue", "bogus"}})}),
    };
    QJsonArray tracks{QJsonObject{{"id", "v"}, {"type", "video"}, {"index", 0}},
                      QJsonObject{{"id", "b"}, {"type", "audio"}, {"index", 2}},
                      QJsonObject{{"id", "a"}, {"type", "audio"}, {"index", 1}},
                      QJsonObject{{"id", "frozen"}, {"type", "audio"}, {"index", 3}, {"locked", true}}};
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 25}, {"clips", clips}, {"tracks", tracks}};
}

using TypedFn = nt::app::EditResult (*)(const nt::schema::Root&, const QJsonObject&);
struct Edit { const char* name; TypedFn typed; };
const Edit kEdits[] = {{"setText", setCueText}, {"setTimes", setCueTimes}, {"split", splitCue},
                       {"merge", mergeCue},     {"delete", deleteCue},     {"add", addCue}};

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/caption-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

QString dump(const QJsonObject& v) { return QString::fromUtf8(QJsonDocument(v).toJson(QJsonDocument::Compact)); }

// One row: the clips that differ from the fixture, by index, or "unchanged".
QJsonObject outcome(const nt::schema::Root& before, const nt::app::EditResult& result) {
    if (!result.error.isEmpty()) { return {{"error", result.error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto old = before->toJson().value("clips").toArray();
    const auto now = result.root->toJson().value("clips").toArray();
    QJsonObject changed;
    for (qsizetype i = 0; i < now.size(); ++i) {
        if (i >= old.size() || now[i] != old[i]) { changed.insert(QString::number(i), now[i]); }
    }
    return {{"count", now.size()}, {"clips", changed}};
}

void check(const Edit& edit, const QJsonObject& payload) {
    const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    const auto actual = edit.typed(root, payload);
    const auto got = outcome(root, actual);
    const QString key = QStringLiteral("%1 | %2").arg(QLatin1String(edit.name), QLatin1String(QTest::currentDataTag()));
    if (writing()) {
        expectedRows().insert(key, got);
        return;
    }
    QVERIFY2(expectedRows().contains(key), qPrintable(key + ": no expected row"));
    const auto want = expectedRows().value(key).toObject();
    QVERIFY2(got == want, qPrintable(key + "\n typed: " + dump(got) + "\n want:  " + dump(want)));
    // An unchanged clip keeps its box (D5).
    if (actual.root) {
        for (std::size_t i = 0; i < std::min(actual.root->clips.size(), root->clips.size()); ++i) {
            if (actual.root->clips[i]->toJson() == root->clips[i]->toJson()) {
                QVERIFY2(&actual.root->clips[i].get() == &root->clips[i].get(), qPrintable(root->clips[i]->id));
            }
        }
    }
}

QJsonObject cue(const char* clipId, int first, int count, QJsonObject more = {}) {
    more.insert("clipId", clipId);
    more.insert("firstWord", first);
    more.insert("wordCount", count);
    return more;
}

}  // namespace

class TstCaptionEdits : public QObject {
    Q_OBJECT
private slots:
    void rows_data() {
        QTest::addColumn<int>("edit");
        QTest::addColumn<QJsonObject>("payload");
        const auto row = [](const char* label, int edit, QJsonObject payload) {
            QTest::newRow(label) << edit << payload;
        };
        // setText
        row("text same count", 0, cue("c", 1, 4, {{"text", "uno dos  tres cuatro"}}));
        row("text fewer", 0, cue("c", 1, 4, {{"text", "a b"}}));
        row("text more", 0, cue("c", 1, 4, {{"text", "a b c d e f g h i j k l"}}));
        row("text second cue", 0, cue("c", 5, 2, {{"text", "x"}}));
        row("text same", 0, cue("c", 1, 4, {{"text", "one two three four"}}));
        row("text empty", 0, cue("c", 1, 4, {{"text", "  "}}));
        row("text absent", 0, cue("c", 1, 4));
        row("text wrong cue", 0, cue("c", 2, 3, {{"text", "x"}}));
        row("text missing clip", 0, cue("zz", 1, 4, {{"text", "x"}}));
        row("text locked clip", 0, cue("f", 0, 2, {{"text", "x y"}}));
        row("text locked track", 0, cue("g", 0, 2, {{"text", "x y"}}));
        row("text locked link", 0, cue("h", 0, 2, {{"text", "x y"}}));
        row("text long cue", 0, cue("d", 0, 10, {{"text", "p q r"}}));
        row("text marked cue", 0, cue("p", 0, 2, {{"text", "p"}}));
        // setTimes
        row("times move", 1, cue("c", 5, 2, {{"startMs", 2900}, {"endMs", 3500}}));
        row("times clamp low", 1, cue("c", 5, 2, {{"startMs", 0}, {"endMs", 3300}}));
        row("times clamp high", 1, cue("c", 1, 4, {{"startMs", 1100}, {"endMs", 90000}}));
        row("times end first", 1, cue("c", 5, 2, {{"startMs", 3000}, {"endMs", 2500}}));
        row("times too short", 1, cue("c", 5, 2, {{"startMs", 3000}, {"endMs", 3010}}));
        row("times absent", 1, cue("c", 5, 2));
        row("times same", 1, cue("c", 5, 2, {{"startMs", 2800}, {"endMs", 3200}}));
        row("times locked", 1, cue("f", 0, 2, {{"startMs", 30100}, {"endMs", 30500}}));
        row("times long cue", 1, cue("d", 0, 10, {{"startMs", 1200}, {"endMs", 1800}}));
        // split
        row("split mid", 2, cue("c", 1, 4, {{"atWord", 3}}));
        row("split at one", 2, cue("c", 1, 4, {{"atWord", 2}}));
        row("split at first", 2, cue("c", 1, 4, {{"atWord", 1}}));
        row("split past end", 2, cue("c", 1, 4, {{"atWord", 5}}));
        row("split absent", 2, cue("c", 1, 4));
        row("split long", 2, cue("d", 0, 10, {{"atWord", 5}}));
        row("split locked", 2, cue("f", 0, 2, {{"atWord", 1}}));
        row("split marked", 2, cue("p", 0, 2, {{"atWord", 1}}));
        // merge
        row("merge", 3, cue("c", 1, 4));
        row("merge last", 3, cue("c", 5, 2));
        row("merge long", 3, cue("d", 0, 10));
        row("merge locked", 3, cue("g", 0, 2));
        row("merge missing cue", 3, cue("c", 1, 3));
        // delete
        row("delete first", 4, cue("c", 1, 4));
        row("delete second", 4, cue("c", 5, 2));
        row("delete long", 4, cue("d", 10, 4));
        row("delete locked", 4, cue("h", 0, 2));
        row("delete missing", 4, cue("zz", 0, 2));
        // add
        row("add in gap", 5, {{"atMs", 2000}, {"text", "new words"}});
        row("add in gap duration", 5, {{"atMs", 2000}, {"text", "new"}, {"durationMs", 100}});
        row("add in gap too short", 5, {{"atMs", 2750}, {"text", "new"}});
        row("add inside word", 5, {{"atMs", 1100}, {"text", "x"}});
        row("add splits cue", 5, {{"atMs", 1300}, {"text", "mid"}});
        row("add before words", 5, {{"atMs", 1000}, {"text", "first"}});
        row("add after clip", 5, {{"atMs", 7500}, {"text", "late"}});
        row("add on plain video", 5, {{"atMs", 8100}, {"text", "caption me"}});
        row("add video with caption wins", 5, {{"atMs", 8600}, {"text", "v"}});
        row("add on two audio tracks", 5, {{"atMs", 1500}, {"text", "ranked"}});
        row("add negative", 5, {{"atMs", -1}, {"text", "x"}});
        row("add absent time", 5, {{"text", "x"}});
        row("add empty text", 5, {{"atMs", 2000}, {"text", " "}});
        row("add locked clip", 5, {{"atMs", 30100}, {"text", "x"}});
        row("add locked track", 5, {{"atMs", 40100}, {"text", "x"}});
        row("add locked link", 5, {{"atMs", 50100}, {"text", "x"}});
        row("add disabled", 5, {{"atMs", 60100}, {"text", "x"}});
        row("add reversed", 5, {{"atMs", 70100}, {"text", "x"}});
        row("add remapped", 5, {{"atMs", 80100}, {"text", "x"}});
        row("add image", 5, {{"atMs", 90100}, {"text", "x"}});
        row("add marked clip", 5, {{"atMs", 100250}, {"text", "ins"}});
    }
    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }
    void rows() {
        QFETCH(int, edit);
        QFETCH(QJsonObject, payload);
        check(kEdits[edit], payload);
    }
};

QTEST_APPLESS_MAIN(TstCaptionEdits)
#include "tst_captionedits.moc"
