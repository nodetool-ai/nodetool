// The edge resolver of transcript cuts (issue #8145) on synthetic level strips.
#include "transcript/SpeechEdges.h"

#include <QtTest>

#include <initializer_list>

using nt::transcript::EdgeStatus;
using nt::transcript::LevelStrip;
using nt::transcript::resolveCut;
using nt::transcript::Span;

namespace {

struct Sound {
    double fromMs;
    double toMs;
    float db;
};

// A strip from 0 to `lengthMs` at `floorDb`, with `sounds` laid over it.
LevelStrip strip(double lengthMs, float floorDb, std::initializer_list<Sound> sounds) {
    LevelStrip out;
    out.stepMs = 5;
    out.db.assign(static_cast<std::size_t>(lengthMs / out.stepMs), floorDb);
    for (const auto& sound : sounds) {
        for (std::size_t i = 0; i < out.db.size(); ++i) {
            const double at = out.stepMs * (static_cast<double>(i) + 0.5);
            if (at >= sound.fromMs && at < sound.toMs) { out.db[i] = sound.db; }
        }
    }
    return out;
}

// "so" 0-300 ms, a filler 400-600 ms, "then" 700-1000 ms, in a quiet studio.
LevelStrip studio() { return strip(1200, -75, {{0, 300, -18}, {400, 600, -22}, {700, 1000, -18}}); }

}  // namespace

class TestSpeechEdges : public QObject {
    Q_OBJECT
private slots:
    void wordTimesInQuietStayWhereTheyAre() {
        const auto cut = resolveCut(studio(), {380, 620}, Span{0, 300}, Span{700, 1000});
        QVERIFY(!cut.held);
        QCOMPARE(cut.startMs, 380.0);
        QCOMPARE(cut.endMs, 620.0);
        QVERIFY(cut.start == EdgeStatus::Unchanged);
        QVERIFY(cut.end == EdgeStatus::Unchanged);
    }

    // The transcript puts the filler 60 ms late: its end lies inside "then", which a cut there would clip.
    void anEdgeInsideTheNextWordMovesBackOntoQuiet() {
        const auto cut = resolveCut(studio(), {460, 760}, Span{0, 300}, Span{760, 1000});
        QVERIFY(!cut.held);
        // The start, inside the filler, moves back to the filler's onset. The end keeps 50 ms before "then".
        QCOMPARE(cut.startMs, 400.0);
        QCOMPARE(cut.endMs, 650.0);
        QVERIFY(cut.start == EdgeStatus::Snapped);
        QVERIFY(cut.end == EdgeStatus::Snapped);
    }

    // The transcript puts the filler 60 ms early: its start lies inside "so".
    void anEdgeInsideThePreviousWordMovesForwardOntoQuiet() {
        const auto cut = resolveCut(studio(), {240, 540}, Span{0, 240}, Span{700, 1000});
        QVERIFY(!cut.held);
        QVERIFY(cut.startMs >= 300 + 50 - 0.5);
        QVERIFY(cut.startMs <= 400);
        QVERIFY(cut.start == EdgeStatus::Snapped);
        // The end at 540 is inside the filler's sound, so it moves past the filler's end.
        QVERIFY(cut.endMs >= 600);
        QVERIFY(cut.endMs <= 650 + 0.5);
    }

    void aFillerRunningStraightIntoSpeechIsHeld() {
        const auto joined = strip(1200, -75, {{0, 300, -18}, {400, 600, -22}, {600, 1000, -18}});
        const auto cut = resolveCut(joined, {400, 600}, Span{0, 300}, Span{600, 1000});
        QVERIFY(cut.held);
        QCOMPARE(cut.reason, std::string("no-quiet-after"));
        QCOMPARE(cut.startMs, 400.0);
        QCOMPARE(cut.endMs, 600.0);
    }

    // A 10 ms dip between syllables is shorter than a pause and is no place to cut.
    void aGapInsideAWordIsNotQuiet() {
        const auto stop = strip(1200, -75, {{0, 300, -18}, {400, 600, -22}, {600, 700, -20}, {710, 1000, -18}});
        const auto cut = resolveCut(stop, {400, 600}, Span{0, 300}, Span{600, 1000});
        QVERIFY(cut.held);
    }

    void aNoisyRoomStillHasQuiet() {
        const auto noisy = strip(1200, -35, {{0, 300, -14}, {400, 600, -16}, {700, 1000, -14}});
        QVERIFY(nt::transcript::quietThresholdDb(noisy) > -35);
        const auto cut = resolveCut(noisy, {460, 760}, Span{0, 300}, Span{760, 1000});
        QVERIFY(!cut.held);
        QVERIFY(cut.endMs < 700);
        QVERIFY(cut.endMs >= 600);
    }

    // An edge that finds quiet only beyond the filler would cut silence and keep the filler.
    void aCutMustTakeTheFillerItself() {
        const auto cut = resolveCut(studio(), {610, 690}, Span{0, 300}, Span{700, 1000});
        QVERIFY(cut.held);
        QCOMPARE(cut.reason, std::string("inside-word"));
    }

    void edgesStayInsideTheStripAndTheKeptWords() {
        // No quiet before the filler inside the strip: the strip starts at the filler.
        const auto late = strip(400, -75, {{0, 200, -22}, {300, 400, -18}});
        const auto cut = resolveCut(late, {0, 200}, std::nullopt, Span{300, 400});
        QVERIFY(cut.held);
        QCOMPARE(cut.reason, std::string("no-quiet-before"));
    }
};

QTEST_GUILESS_MAIN(TestSpeechEdges)
#include "tst_speechedges.moc"
