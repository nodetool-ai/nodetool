// The typed transition edits (setClipTransition, setTransitionDuration,
// removeTransition) on one fixture document. Each row compares the changed
// clips, or the refusal, with fixtures/transition-edits-expected.json.
// Run with NT_WRITE_EXPECTED=1 to write that file again, and read the diff.
#include "edit/transitions/TransitionEdits.h"
#include "model/DocumentEdit.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTest>

using namespace nt::edit::transitions;

namespace {

QJsonObject clip(const QString& id, const QString& track, double start, double duration, const QJsonValue& transition = QJsonValue(QJsonValue::Undefined)) {
    QJsonObject c{{"id", id}, {"trackId", track}, {"name", id}, {"startMs", start}, {"durationMs", duration}, {"inPointMs", 1000},
                  {"outPointMs", 1000 + duration}, {"mediaType", "video"}, {"sourceType", "imported"}, {"status", "generated"},
                  {"locked", false}, {"versions", QJsonArray()}};
    if (!transition.isUndefined()) { c.insert("transitionIn", transition); }
    return c;
}

// One track per transition kind: a previous clip, then the incoming clip `<kind>` that overlaps it.
QJsonObject fixture() {
    const QJsonObject cases{
        {"none", QJsonValue::Undefined},
        {"cross", QJsonObject{{"type", "crossfade"}, {"durationMs", 400}, {"easing", "easeIn"}}},
        {"dip", QJsonObject{{"type", "dipToColor"}, {"durationMs", 600}, {"color", "#ff0000"}}},
        {"wipe", QJsonObject{{"type", "wipe"}, {"durationMs", 500}, {"direction", "up"}, {"softness", 0.3}, {"custom", 7}}},
        {"grad", QJsonObject{{"type", "gradientWipe"}, {"durationMs", 500}, {"direction", "left"}, {"map", "noise"}, {"scale", 2}, {"seed", 3}}},
        {"leak", QJsonObject{{"type", "lightLeak"}, {"durationMs", 700}, {"color", "#ffaa00"}}},
        {"open", QJsonObject{{"type", "morph"}, {"durationMs", 300}, {"strength", 0.5}}},
        {"zero", QJsonObject{{"type", "push"}, {"durationMs", 0}, {"direction", "right"}}},
        {"badtype", QJsonObject{{"type", "wipe"}, {"durationMs", "long"}, {"direction", 3}}},
        {"raw", QJsonValue(5)},
    };
    QJsonArray tracks;
    QJsonArray clips;
    int index = 0;
    for (auto it = cases.begin(); it != cases.end(); ++it, ++index) {
        const auto track = "t" + it.key();
        tracks.append(QJsonObject{{"id", track}, {"name", track}, {"type", "video"}, {"index", index}});
        clips.append(clip("p" + it.key(), track, 0, 5000));
        clips.append(clip(it.key(), track, 5000, 5000, it.value()));
    }
    tracks.append(QJsonObject{{"id", "tl"}, {"name", "locked"}, {"type", "video"}, {"index", index}, {"locked", true}});
    clips.append(clip("plocked", "tl", 0, 5000));
    clips.append(clip("locked", "tl", 5000, 5000, QJsonObject{{"type", "crossfade"}, {"durationMs", 400}}));
    return {{"id", "doc"}, {"name", "Transitions"}, {"durationMs", 10000}, {"tracks", tracks}, {"clips", clips}};
}

nt::schema::Root fixtureRoot() {
    static const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    return root;
}

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/transition-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject readExpectedRows() {
    QFile file(expectedPath());
    if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
    return QJsonDocument::fromJson(file.readAll()).object();
}

}  // namespace

// Thread affinity: QTest runs every slot on the main thread.
class TestTransitionEdits : public QObject {
    Q_OBJECT

    static void add(const char* name, const QString& edit, const QJsonObject& payload) { QTest::newRow(name) << edit << payload; }

    // The expected rows: read in initTestCase, or collected and written when NT_WRITE_EXPECTED is set.
    QJsonObject m_expected;

private slots:
    void initTestCase() { m_expected = readExpectedRows(); }

    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(m_expected).toJson(QJsonDocument::Indented));
    }

    void rows_data() {
        QTest::addColumn<QString>("edit");
        QTest::addColumn<QJsonObject>("payload");
        const auto patch = [](const char* id, const QJsonObject& p) { return QJsonObject{{"clipId", id}, {"patch", p}}; };
        const auto mode = [](const char* id, const char* m) { return QJsonObject{{"clipId", id}, {"mode", m}}; };
        const auto duration = [](const char* id, const QJsonValue& ms) { return QJsonObject{{"clipId", id}, {"durationMs", ms}}; };
        add("patch easing", "set", patch("cross", {{"easing", "easeOut"}}));
        add("patch easing clear", "set", patch("cross", {{"easing", QJsonValue::Null}}));
        add("patch easing blank", "set", patch("cross", {{"easing", "  "}}));
        add("patch duration", "set", patch("dip", {{"durationMs", 900}}));
        add("patch color", "set", patch("dip", {{"color", "#00ff00"}}));
        add("patch color wrong type", "set", patch("dip", {{"color", 4}}));
        add("patch softness", "set", patch("wipe", {{"softness", 0.8}}));
        add("patch softness null", "set", patch("wipe", {{"softness", QJsonValue::Null}}));
        add("patch unknown key", "set", patch("wipe", {{"glow", true}, {"custom", QJsonValue::Null}}));
        add("patch map", "set", patch("grad", {{"map", "radial"}, {"seed", 9}}));
        add("patch map bad", "set", patch("grad", {{"map", "spiral"}}));
        add("patch leak color", "set", patch("leak", {{"color", "#0000ff"}, {"scale", 1.5}}));
        add("patch open", "set", patch("open", {{"strength", 1}, {"durationMs", 350}}));
        add("patch type change", "set", patch("wipe", {{"type", "push"}}));
        add("patch type to dip", "set", patch("cross", {{"type", "dipToColor"}}));
        add("patch type to open", "set", patch("dip", {{"type", "morph"}, {"color", "#123456"}}));
        add("patch open to known", "set", patch("open", {{"type", "zoom"}}));
        add("patch type not text", "set", patch("cross", {{"type", 3}}));
        add("patch bad type values", "set", patch("badtype", {{"softness", 0.2}}));
        add("patch bad type fixed", "set", patch("badtype", {{"durationMs", 300}, {"direction", "down"}}));
        add("patch raw", "set", patch("raw", {{"durationMs", 300}}));
        add("patch none", "set", patch("none", {{"durationMs", 300}}));
        add("patch same", "set", patch("dip", {{"color", "#ff0000"}}));
        add("patch locked", "set", patch("locked", {{"durationMs", 300}}));
        add("mode crossfade from dip", "set", mode("dip", "crossfade"));
        add("mode dip from wipe", "set", mode("wipe", "dipToColor"));
        add("mode wipe from dip", "set", mode("dip", "wipe"));
        add("mode push from wipe", "set", mode("wipe", "push"));
        add("mode slide from grad", "set", mode("grad", "slide"));
        add("mode zoom from cross", "set", mode("cross", "zoom"));
        add("mode none", "set", mode("leak", "none"));
        add("mode auto", "set", mode("dip", "auto"));
        add("mode on none", "set", mode("none", "wipe"));
        add("mode on zero", "set", mode("zero", "dipToColor"));
        add("mode on raw", "set", mode("raw", "crossfade"));
        add("mode on bad", "set", mode("badtype", "wipe"));
        add("mode unknown", "set", mode("dip", "spin"));
        add("duration set", "duration", duration("dip", 1200));
        add("duration clamp", "duration", duration("wipe", 99999));
        add("duration zero kind", "duration", duration("zero", 300));
        add("duration none", "duration", duration("none", 300));
        add("duration raw", "duration", duration("raw", 300));
        add("duration open", "duration", duration("open", 450));
        add("duration bad", "duration", duration("open", "x"));
        add("remove", "remove", QJsonObject{{"clipId", "grad"}});
        add("remove none", "remove", QJsonObject{{"clipId", "none"}});
    }

    void rows() {
        QFETCH(QString, edit);
        QFETCH(QJsonObject, payload);
        const auto root = fixtureRoot();
        const auto run = edit == u"set" ? setClipTransitionTyped : edit == u"duration" ? setTransitionDurationTyped : removeTransitionTyped;
        const auto result = run(root, payload);
        QJsonObject got;
        if (!result.error.isEmpty()) { got.insert("error", result.error); }
        if (result.root) {
            const auto before = root->toJson().value("clips").toArray();
            const auto after = result.root->toJson().value("clips").toArray();
            QJsonObject changed;
            for (qsizetype i = 0; i < after.size(); ++i) {
                if (after.at(i) != before.at(i)) { changed.insert(after.at(i).toObject().value("id").toString(), after.at(i)); }
            }
            got.insert("changed", changed);
        } else {
            got.insert("unchanged", true);
        }
        const auto name = QString::fromLatin1(QTest::currentDataTag());
        if (writing()) {
            m_expected.insert(name, got);
            return;
        }
        QVERIFY2(m_expected.contains(name), qPrintable("No expected value for row " + name));
        QCOMPARE(got, m_expected.value(name).toObject());
    }
};

QTEST_GUILESS_MAIN(TestTransitionEdits)
#include "tst_transitionedits.moc"
