// The Assistant's review queue (issue #8146): staged edits leave the document alone until kept,
// filler removal splits into one edit per cut, a hand edit stales only the edits it overlaps,
// and the before/after preview never writes to the timeline.
#include "aiassist/AssistantReview.h"
#include "aiassist/CandidatePreview.h"
#include "aiassist/StoryEdits.h"
#include "app/Preferences/PreferencesSettings.h"
#include "wiring/WiringFixture.h"
#include <QJsonArray>
#include <QSignalSpy>

namespace {
// Two 10 s talking clips with five fillers each, every filler 200 ms long.
QByteArray fixture() {
    const auto words = [](const QStringList& fillers) {
        QJsonArray out;
        for (int i = 0; i < 5; ++i) {
            const double at = i * 2000.0;
            out.append(QJsonObject{{"word", QStringLiteral("word%1").arg(i)}, {"startMs", at}, {"endMs", at + 400}});
            out.append(QJsonObject{{"word", fillers.at(i)}, {"startMs", at + 500}, {"endMs", at + 700}});
            out.append(QJsonObject{{"word", QStringLiteral("next%1").arg(i)}, {"startMs", at + 800}, {"endMs", at + 1200}});
        }
        return out;
    };
    const QStringList fillers{"um", "uh", "erm", "er", "hmm"};
    QJsonObject doc{{"id", "review-fixture"}, {"name", "Talk"}, {"fps", 30}, {"width", 640}, {"height", 360}, {"durationMs", 20000},
        {"tracks", QJsonArray{QJsonObject{{"id", "a"}, {"name", "Voice"}, {"type", "audio"}, {"index", 0}, {"heightPx", 80},
                                          {"visible", true}, {"locked", false}, {"muted", false}, {"solo", false}}}},
        {"clips", QJsonArray{
            QJsonObject{{"id", "one"}, {"trackId", "a"}, {"name", "Take one"}, {"mediaType", "audio"}, {"startMs", 0}, {"durationMs", 10000},
                        {"inPointMs", 0}, {"outPointMs", 10000}, {"caption", QJsonObject{{"words", words(fillers)}}}},
            QJsonObject{{"id", "two"}, {"trackId", "a"}, {"name", "Take two"}, {"mediaType", "audio"}, {"startMs", 10000}, {"durationMs", 10000},
                        {"inPointMs", 0}, {"outPointMs", 10000}, {"caption", QJsonObject{{"words", words(fillers)}}}}}}};
    return QJsonDocument(doc).toJson();
}

// The caption words of the document in sequence order.
QStringList spoken(const TimelineModel& model) {
    QList<std::pair<double, QString>> words;
    for (const auto& box : model.root()->clips) {
        const auto caption = box->caption();
        if (!caption) { continue; }
        for (const auto& word : caption->get().words) {
            const double at = box->startMsOr() + word.startMsOr();
            if (at < box->startMsOr() + box->durationMsOr()) { words.append({at, word.wordOr()}); }
        }
    }
    std::sort(words.begin(), words.end());
    QStringList out;
    for (const auto& [at, word] : words) { out.append(word); }
    return out;
}

QStringList without(QStringList words, const QStringList& gone) {
    for (const auto& word : gone) { words.removeOne(word); }
    return words;
}
}

class TestAssistantReview : public WiringFixture {
    Q_OBJECT
    void load() {
        auto parsed = nt::parseTimelineJson(fixture());
        if (!parsed.timeline) { QFAIL(qPrintable(parsed.error)); }
        model.setTimeline(std::move(*parsed.timeline));
        model.undoStack()->clear();
    }
    // What the Assistant's filler command ends in: the edit, staged when review is on.
    QVariantMap removeFillers(AssistantReview& review) {
        return review.run("ui_timeline_run_command", {{"command", "assist.removeFillers"}}, [this] {
            return QVariantMap{{"ok", model.applyEdit("assist.removeFillers", {}) != 0}};
        });
    }
    QStringList editIds(const AssistantReview& review) {
        QStringList ids;
        for (const auto& edit : review.proposals().first().edits) { ids.append(edit.id); }
        return ids;
    }

private slots:
    void init() {
        nt::app::openTimelinePreferences()->clear();
        load();
    }

    // The behavior before #8146, and with review turned off: the Assistant's edit lands at once.
    void directModeAppliesAtOnce() {
        AssistantReview review;
        review.setTimeline(&model);
        review.setEditMode("direct");
        const auto before = model.documentJson();
        const auto result = removeFillers(review);
        QVERIFY(result.value("ok").toBool());
        QVERIFY(!result.contains("review"));
        QVERIFY(model.documentJson() != before);
        QCOMPARE(model.undoStack()->count(), 1);
        QCOMPARE(model.contentEndMs(), 18000.);
        QVERIFY(review.proposals().isEmpty());
    }

    void stagedFillersMakeOneGroupAndLeaveTheDocument() {
        AssistantReview review;
        review.setTimeline(&model);
        QCOMPARE(review.editMode(), QString("staged"));
        const auto before = model.documentJson();
        const auto result = removeFillers(review);
        QVERIFY(result.value("ok").toBool());
        const auto staged = result.value("review").toMap();
        QVERIFY(staged.value("staged").toBool());
        QCOMPARE(staged.value("edits").toInt(), 10);
        QCOMPARE(model.documentJson(), before);
        QCOMPARE(model.undoStack()->count(), 0);
        QCOMPARE(review.proposals().size(), 1);
        QCOMPARE(review.groups().size(), 1);
        QCOMPARE(review.groups().first().toMap().value("count").toInt(), 10);
        QCOMPARE(review.groups().first().toMap().value("title").toString(), QString("Removed 10 filler words"));
        QCOMPARE(review.pendingCount(), 10);
        QVERIFY(review.needsReview().isEmpty());
        QCOMPARE(review.proposals().first().edits.first().summary, QString("Cut \"um\" at 0:00.5"));
    }

    void keepAllIsOneUndoEntry() {
        AssistantReview review;
        review.setTimeline(&model);
        removeFillers(review);
        const auto words = spoken(model);
        QVERIFY(review.keepGroup(review.proposals().first().id));
        QCOMPARE(model.undoStack()->count(), 1);
        QCOMPARE(model.undoStack()->undoText(), QString("Keep: Removed 10 filler words"));
        QCOMPARE(model.contentEndMs(), 18000.);
        QCOMPARE(spoken(model), without(words, {"um", "uh", "erm", "er", "hmm", "um", "uh", "erm", "er", "hmm"}));
        QCOMPARE(review.pendingCount(), 0);
        model.undoStack()->undo();
        QCOMPARE(model.contentEndMs(), 20000.);
    }

    void rejectThreeKeepSeven() {
        AssistantReview review;
        review.setTimeline(&model);
        removeFillers(review);
        const auto words = spoken(model);
        const auto ids = editIds(review);
        QVERIFY(review.reject(ids[0]));
        QVERIFY(review.reject(ids[4]));
        QVERIFY(review.reject(ids[9]));
        QVERIFY(review.keepGroup(review.proposals().first().id));
        QCOMPARE(model.undoStack()->count(), 1);
        QCOMPARE(model.contentEndMs(), 20000. - 7 * 200);
        // The first and last fillers of the first take and the last of the second stay.
        QStringList expected = words;
        for (const int at : {25, 22, 19, 16, 10, 7, 4}) { expected.removeAt(at); }
        QCOMPARE(spoken(model), expected);
    }

    // Two keeps in a row: the second cut lands where the first moved it.
    void separateKeepsFollowTheRipple() {
        AssistantReview review;
        review.setTimeline(&model);
        removeFillers(review);
        const auto words = spoken(model);
        const auto ids = editIds(review);
        QVERIFY(review.keep(ids[1]));
        QVERIFY(review.keep(ids[6]));
        QCOMPARE(model.undoStack()->count(), 2);
        QCOMPARE(model.contentEndMs(), 19600.);
        QStringList expected = words;
        expected.removeAt(words.indexOf("uh"));
        expected.removeAt(expected.lastIndexOf("uh"));
        QCOMPARE(spoken(model), expected);
        QVERIFY(review.keepGroup(review.proposals().first().id));
        QCOMPARE(model.contentEndMs(), 18000.);
    }

    void handEditStalesOnlyOverlappingEdits() {
        AssistantReview review;
        review.setTimeline(&model);
        removeFillers(review);
        const auto words = spoken(model);
        // The person renames the second take while the proposal is open.
        const auto renamed = nt::app::updateClip(model.root(), "two", [](nt::schema::TimelineClip clip) { return clip.withName("Best take"); });
        QVERIFY(model.commitRoot("Rename clip", model.root(), renamed));
        int stale = 0;
        for (const auto& edit : review.proposals().first().edits) { stale += edit.state == AssistantReview::State::Stale; }
        QCOMPARE(stale, 5);
        QCOMPARE(review.needsReview().size(), 5);
        QCOMPARE(review.needsReview().first().toMap().value("state").toString(), QString("stale"));
        QVERIFY(review.keepGroup(review.proposals().first().id));
        QCOMPARE(model.contentEndMs(), 19000.);
        QCOMPARE(spoken(model), without(words, {"um", "uh", "erm", "er", "hmm"}));
    }

    void flaggedEditsComeFirst() {
        AssistantReview review;
        review.setTimeline(&model);
        review.run("ui_timeline_run_command", {{"command", "move_clip"}, {"needs_review", true}, {"review_reason", "Tight on the breath."}}, [this] {
            const auto moved = nt::app::updateClip(model.root(), "two", [](nt::schema::TimelineClip clip) { return clip.withStartMs(11000); });
            return QVariantMap{{"ok", model.commitRoot("Move clip", model.root(), moved) != 0}};
        });
        removeFillers(review);
        QCOMPARE(review.needsReview().size(), 1);
        const auto flagged = review.needsReview().first().toMap();
        QCOMPARE(flagged.value("reason").toString(), QString("Tight on the breath."));
        QCOMPARE(review.focusedId(), flagged.value("id").toString());
        QCOMPARE(review.groups().size(), 1);
        // Keeping the cuts moves the second take, so the flagged move no longer applies.
        QVERIFY(review.keepGroup(review.proposals().last().id));
        QVERIFY(review.keep(flagged.value("id").toString()) == false);
        QCOMPARE(review.proposals().first().edits.first().state, AssistantReview::State::Stale);
    }

    void movesApplyWhenTheDocumentIsUnchanged() {
        AssistantReview review;
        review.setTimeline(&model);
        review.run("ui_timeline_move_clip", {}, [this] {
            const auto moved = nt::app::updateClip(model.root(), "two", [](nt::schema::TimelineClip clip) { return clip.withStartMs(11000); });
            return QVariantMap{{"ok", model.commitRoot("Move clip", model.root(), moved) != 0}};
        });
        QCOMPARE(model.findSchemaClip("two")->startMsOr(), 10000.);
        QVERIFY(review.keep(review.proposals().first().edits.first().id));
        QCOMPARE(model.findSchemaClip("two")->startMsOr(), 11000.);
    }

    void previewNeverWritesTheTimeline() {
        AssistantReview review;
        review.setTimeline(&model);
        CandidatePreview preview(m_testCache.root());
        preview.setTimeline(&model);
        review.setPreview(&preview);
        removeFillers(review);
        const auto before = model.documentJson();
        const auto ids = editIds(review);
        QSignalSpy focus(&review, &AssistantReview::focusRequested);
        QVERIFY(review.focus(ids[1]));
        QCOMPARE(focus.size(), 1);
        QCOMPARE(focus.first().first().toDouble(), 2500.);
        QVERIFY(review.showBefore(false));
        QVERIFY(preview.ready());
        QCOMPARE(preview.previewTimeline()->contentEndMs(), 19800.);
        QCOMPARE(preview.spanFromMs(), 500.);
        QCOMPARE(preview.spanToMs(), 4500.);
        QVERIFY(review.showBefore(true));
        QCOMPARE(preview.previewTimeline()->contentEndMs(), 20000.);
        QCOMPARE(preview.spanToMs(), 4700.);
        QCOMPARE(model.documentJson(), before);
        QCOMPARE(model.undoStack()->count(), 0);
    }

    void sendBackMakesAttemptTwo() {
        AssistantReview review;
        review.setTimeline(&model);
        removeFillers(review);
        const auto first = editIds(review).first();
        QSignalSpy sent(&review, &AssistantReview::sendBackRequested);
        QVERIFY(review.sendBack(first, "Keep the breath before it."));
        QCOMPARE(sent.size(), 1);
        QVERIFY(sent.first().first().toString().contains("Keep the breath before it."));
        review.run("ui_timeline_run_command", {{"command", "assist.removeFillers"}}, [this] {
            return QVariantMap{{"ok", model.applyEdit("assist.removeFillers", {{"ranges", QJsonArray{QJsonObject{{"startMs", 520}, {"endMs", 700}}}}}) != 0}};
        });
        QCOMPARE(review.proposals().size(), 2);
        const auto& revised = review.proposals().last().edits.first();
        QCOMPARE(revised.attempt, 2);
        QCOMPARE(revised.attempts.size(), 1);
        QVERIFY(revised.needsReview);
        QCOMPARE(review.proposals().first().edits.first().state, AssistantReview::State::Revised);
    }

    void laterEditIsStagedWhenItLands() {
        AssistantReview review;
        review.setTimeline(&model);
        const auto result = review.run("ui_timeline_run_command", {{"command", "assist.removeFillers"}}, [] {
            return QVariantMap{{"ok", true}, {"running", true}};
        });
        QVERIFY(result.value("review").toMap().value("pending").toBool());
        const auto before = model.documentJson();
        // The analysis finishes later and applies its measured ranges.
        QVERIFY(model.applyEdit("assist.removeFillers", {{"ranges", QJsonArray{QJsonObject{{"startMs", 500}, {"endMs", 700}},
                                                                               QJsonObject{{"startMs", 2500}, {"endMs", 2700}}}}}) != 0);
        QCOMPARE(model.documentJson(), before);
        QCOMPARE(review.pendingCount(), 2);
        // Only that one edit: the next one applies.
        QVERIFY(model.applyEdit("assist.removeFillers", {}) != 0);
        QCOMPARE(model.contentEndMs(), 18000.);
    }

    void checkLevelChangesTheSentence() {
        AssistantReview review;
        QSignalSpy settings(&review, &AssistantReview::settingsChanged);
        review.setCheckLevel("more");
        QCOMPARE(settings.size(), 1);
        QCOMPARE(AssistantReview::storedCheckLevel(), QString("more"));
        QVERIFY(AssistantReview::checkSentence("more") != AssistantReview::checkSentence("balanced"));
        QVERIFY(AssistantReview::checkSentence("less") != AssistantReview::checkSentence("balanced"));
    }

    // A16: the registered panel in the editor, driven through its own controls.
    void panelKeepsAGroup() {
        // The editor and the panel share the timeline's own queue.
        AssistantReview& review = *AssistantReview::forTimeline(&model);
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{"timeline", QVariant::fromValue(&model)}, {"clock", QVariant::fromValue(&clock)}});
        view->loadFromModule("NodeTool.Timeline", "TimelineEditor");
        QVERIFY2(view->status() == QQuickView::Ready, qPrintable(view->errors().isEmpty() ? QString() : view->errors().first().toString()));
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(1800, 900);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        removeFillers(review);
        const auto group = review.proposals().first().id;
        QTRY_VERIFY(item("assistantReviewPanel") && item("assistantReviewPanel")->isVisible());
        QTRY_VERIFY(item("assistantReviewCard") && item("assistantReviewCard")->isVisible());
        QTRY_VERIFY(item("assistantReviewKeepAll_" + group));
        // The playhead follows the focused edit.
        QVERIFY(review.step(1));
        QTRY_COMPARE(clock.time(), 2500.);
        click("assistantReviewKeepAll_" + group);
        QCOMPARE(model.undoStack()->count(), 1);
        QCOMPARE(model.contentEndMs(), 18000.);
        QTRY_VERIFY(item("assistantReviewEmpty")->isVisible());
        view.reset();
    }
};

QTEST_MAIN(TestAssistantReview)
#include "tst_assistantreview.moc"
