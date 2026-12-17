#include "aiassist/AssistantReview.h"
#include "aiassist/AssistantCommands.h"
#include "aiassist/CandidatePreview.h"
#include "aiassist/StoryEdits.h"
#include "app/EditRegistry.h"
#include "app/Preferences/PreferencesSettings.h"
#include "model/DocumentDiff.h"
#include "model/DocumentEdit.h"
#include <QJsonArray>
#include <QScopedValueRollback>
#include <QSet>
#include <QUuid>
#include <algorithm>
#include <cmath>
#include <limits>

using nt::aiassist::ReviewOrigin;
using nt::aiassist::ReviewSpan;
using Root = nt::schema::Root;

namespace {
const QString FILLER_EDIT = QStringLiteral("assist.removeFillers");
const QString MODE_KEY = QStringLiteral("assistant/editMode");
const QString LEVEL_KEY = QStringLiteral("assistant/checkLevel");

QString shortId() { return QUuid::createUuid().toString(QUuid::Id128).left(12); }

QString clockText(double ms) {
    const auto total = std::max(0.0, ms) / 1000.0;
    const int minutes = int(total / 60);
    return QStringLiteral("%1:%2").arg(minutes).arg(total - minutes * 60, 4, 'f', 1, QLatin1Char('0'));
}

bool overlaps(const ReviewSpan& a, const ReviewSpan& b) { return a.startMs < b.endMs && b.startMs < a.endMs; }

// The spans of the clips a change touched, as each root has them.
QList<ReviewSpan> changedSpans(const Root& before, const Root& after, const ChangeSet& changes, QStringList* ids = nullptr) {
    QList<ReviewSpan> spans;
    for (const auto* root : {&before, &after}) {
        for (const auto& box : (*root)->clips) {
            const auto& clip = box.get();
            if (!changes.clipChanged(clip.idOr())) { continue; }
            spans.append({clip.startMsOr(), clip.startMsOr() + clip.durationMsOr()});
            if (ids && !ids->contains(clip.idOr())) { ids->append(clip.idOr()); }
        }
    }
    return spans;
}

// The caption words inside a span of sequence time, for a card's one-line summary.
QString wordsIn(const nt::schema::Document& doc, const ReviewSpan& span) {
    QStringList words;
    for (const auto& box : doc.clips) {
        const auto& clip = box.get();
        const auto caption = clip.caption();
        if (!caption) { continue; }
        for (const auto& word : caption->get().words) {
            const double start = clip.startMsOr() + word.startMsOr();
            const double end = clip.startMsOr() + word.endMsOr();
            if (start >= span.startMs - 1 && end <= span.endMs + 1) { words.append(word.wordOr()); }
        }
    }
    return words.join(u' ');
}

QString kindOf(const QString& name) {
    const auto lower = name.toLower();
    for (const auto& [needle, kind] : std::initializer_list<std::pair<const char*, const char*>>{
             {"filler", "cut"}, {"delete", "cut"}, {"extract", "cut"}, {"lift", "cut"}, {"split", "cut"}, {"cut", "cut"},
             {"trim", "trim"}, {"edit", "trim"}, {"move", "move"}, {"nudge", "move"}, {"slide", "move"},
             {"caption", "caption"}, {"transcri", "caption"}, {"effect", "effect"}, {"transition", "effect"},
             {"fade", "effect"}, {"volume", "audio"}, {"duck", "audio"}, {"loudness", "audio"}}) {
        if (lower.contains(QLatin1StringView(needle))) { return QString::fromLatin1(kind); }
    }
    return QStringLiteral("edit");
}

QJsonArray rangesJson(const QList<ReviewSpan>& spans) {
    QJsonArray out;
    for (const auto& span : spans) { out.append(QJsonObject{{"startMs", span.startMs}, {"endMs", span.endMs}}); }
    return out;
}

// The command's own payload, such as its join fades, cut to the ranges being kept.
QJsonObject withRanges(QJsonObject payload, const QList<ReviewSpan>& spans) {
    payload.insert("ranges", rangesJson(spans));
    return payload;
}
}

ReviewRows::ReviewRows(QList<QByteArray> roles, QObject* parent) : QAbstractListModel(parent), m_roles(std::move(roles)) {}
QVariant ReviewRows::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() >= m_rows.size()) { return {}; }
    const auto at = role - Qt::UserRole - 1;
    return at >= 0 && at < m_roles.size() ? m_rows.at(index.row()).value(QString::fromLatin1(m_roles.at(at))) : QVariant{};
}
QHash<int, QByteArray> ReviewRows::roleNames() const {
    QHash<int, QByteArray> names;
    for (qsizetype i = 0; i < m_roles.size(); ++i) { names.insert(Qt::UserRole + 1 + int(i), m_roles.at(i)); }
    return names;
}
void ReviewRows::setRows(QList<QVariantHash> rows) {
    const bool counted = rows.size() != m_rows.size();
    beginResetModel();
    m_rows = std::move(rows);
    endResetModel();
    if (counted) { emit countChanged(); }
}

namespace {
QVariantHash toHash(const QVariantMap& map) {
    QVariantHash hash;
    for (auto it = map.cbegin(); it != map.cend(); ++it) { hash.insert(it.key(), it.value()); }
    return hash;
}
const QList<QByteArray> EDIT_ROLES{"editId", "groupId", "groupTitle", "summary", "reason", "state", "needsReview", "attempt", "header",
                                   "open", "count", "expanded"};
}

AssistantReview::AssistantReview(QObject* parent)
    : QObject(parent),
      m_flagged(new ReviewRows(EDIT_ROLES, this)),  // NOLINT(cppcoreguidelines-owning-memory): parented to this review
      m_routine(new ReviewRows(EDIT_ROLES, this)) {}  // NOLINT(cppcoreguidelines-owning-memory): parented to this review

AssistantReview* AssistantReview::forTimeline(TimelineModel* timeline) {
    if (!timeline) { return nullptr; }
    if (auto* existing = timeline->findChild<AssistantReview*>(QString(), Qt::FindDirectChildrenOnly)) { return existing; }
    auto* review = new AssistantReview(timeline);  // NOLINT(cppcoreguidelines-owning-memory): parented to the timeline
    review->setTimeline(timeline);
    return review;
}

void AssistantReview::publish() {
    QList<QVariantHash> flagged;
    for (const auto& value : needsReview()) { flagged.append(toHash(value.toMap())); }
    QList<QVariantHash> routine;
    for (const auto& value : groups()) {
        const auto group = value.toMap();
        const bool expanded = m_openGroups.contains(group.value("id").toString());
        routine.append({{"header", true}, {"groupId", group.value("id")}, {"groupTitle", group.value("title")},
                        {"open", group.value("open")}, {"count", group.value("count")}, {"expanded", expanded}});
        if (!expanded) { continue; }
        for (const auto& edit : group.value("edits").toList()) {
            auto row = edit.toMap();
            row.insert("editId", row.value("id"));
            row.insert("header", false);
            routine.append(toHash(row));
        }
    }
    for (auto& row : flagged) { row.insert("editId", row.value("id")); row.insert("header", false); }
    m_flagged->setRows(std::move(flagged));
    m_routine->setRows(std::move(routine));
    emit changed();
}

void AssistantReview::toggleGroup(const QString& groupId) {
    if (!m_openGroups.remove(groupId)) { m_openGroups.insert(groupId); }
    publish();
}

QString AssistantReview::focusedHistory() const {
    QStringList lines;
    for (const auto& value : focused().value("attempts").toList()) {
        const auto attempt = value.toMap();
        lines.append(QStringLiteral("Attempt %1: %2").arg(attempt.value("attempt").toInt()).arg(attempt.value("summary").toString()));
    }
    return lines.join(u'\n');
}
AssistantReview::~AssistantReview() {
    m_scope.reset();
    if (m_timeline) { m_timeline->setCommitStager({}); m_timeline->clearStagedNext(); }
}

void AssistantReview::setTimeline(TimelineModel* model) {
    if (m_timeline == model) { return; }
    m_scope.reset();
    if (m_timeline) {
        m_timeline->setCommitStager({});
        m_timeline->clearStagedNext();
        disconnect(m_timeline, nullptr, this, nullptr);
    }
    m_timeline = model;
    m_proposals.clear();
    m_focused.clear();
    if (model) {
        const QPointer<AssistantReview> self(this);
        model->setCommitStager([self](const TimelineModel::StagedCommit& commit) { if (self) { self->onCommit(commit); } });
        connect(model, &TimelineModel::changed, this, [this] { if (!m_applying) { refreshStale(); } });
        connect(model, &TimelineModel::documentReplaced, this, &AssistantReview::clear);
    }
    publish();
}

void AssistantReview::setPreview(CandidatePreview* preview) {
    if (m_preview == preview) { return; }
    m_preview = preview;
}

QString AssistantReview::editMode() const {
    return nt::app::openTimelinePreferences()->value(MODE_KEY, QStringLiteral("staged")).toString() == u"direct" ? QStringLiteral("direct") : QStringLiteral("staged");
}
void AssistantReview::setEditMode(const QString& mode) {
    if ((mode != u"staged" && mode != u"direct") || mode == editMode()) { return; }
    nt::app::openTimelinePreferences()->setValue(MODE_KEY, mode);
    emit settingsChanged();
}
QString AssistantReview::storedCheckLevel() {
    const auto level = nt::app::openTimelinePreferences()->value(LEVEL_KEY, QStringLiteral("balanced")).toString();
    return level == u"less" || level == u"more" ? level : QStringLiteral("balanced");
}
QString AssistantReview::checkLevel() const { return storedCheckLevel(); }
void AssistantReview::setCheckLevel(const QString& level) {
    if ((level != u"less" && level != u"balanced" && level != u"more") || level == checkLevel()) { return; }
    nt::app::openTimelinePreferences()->setValue(LEVEL_KEY, level);
    emit settingsChanged();
}
QString AssistantReview::checkSentence(const QString& level) {
    if (level == u"less") {
        return QStringLiteral("Set needs_review only when you doubt the edit is what the person asked for.");
    }
    if (level == u"more") {
        return QStringLiteral("Set needs_review on every edit except routine ones you are sure of, such as a filler cut between clear words.");
    }
    return QStringLiteral("Set needs_review for a taste call or an edit that may be a mistake, such as a cut that could clip a word, "
                          "and say why in review_reason.");
}
QString AssistantReview::stateName(State state) {
    switch (state) {
    case State::Proposed: return QStringLiteral("proposed");
    case State::Kept: return QStringLiteral("kept");
    case State::Rejected: return QStringLiteral("rejected");
    case State::Stale: return QStringLiteral("stale");
    case State::Revising: return QStringLiteral("revising");
    case State::Revised: return QStringLiteral("revised");
    }
    return {};
}

void AssistantReview::begin(const ReviewOrigin& origin) {
    m_turn = origin;
    m_turnGroups.clear();
    if (m_timeline && !m_scope) { m_scope = std::make_unique<TimelineModel::StagingScope>(*m_timeline); }
}

QJsonObject AssistantReview::end() {
    m_scope.reset();
    m_turn.reset();
    if (m_turnGroups.isEmpty()) { return {}; }
    QJsonArray groups;
    int edits = 0;
    for (const auto& id : std::as_const(m_turnGroups)) {
        for (const auto& proposal : std::as_const(m_proposals)) {
            if (proposal.id != id) { continue; }
            edits += int(proposal.edits.size());
            groups.append(QJsonObject{{"groupId", proposal.id}, {"summary", proposal.title}, {"edits", int(proposal.edits.size())}});
        }
    }
    m_turnGroups.clear();
    return {{"staged", true},
            {"groups", groups},
            {"edits", edits},
            {"note", "Proposed for review. The document does not change until the person keeps the edit, so the state you "
                     "read next does not include it. Do not repeat the edit."}};
}

bool AssistantReview::stagesTool(const QString& tool) {
    static const QSet<QString> tools{"ui_timeline_run_command", "ui_timeline_move_clip", "ui_timeline_delete_clip", "ui_timeline_split_clip"};
    return tools.contains(tool);
}

QVariantMap AssistantReview::run(const QString& tool, const QVariantMap& args, const std::function<QVariantMap()>& call) {
    if (!m_timeline || !staged() || !stagesTool(tool)) { return call(); }
    ReviewOrigin origin{tool, args.value("command").toString(), args.value("needs_review").toBool(),
                        args.value("review_reason").toString().trimmed(), args.value("summary").toString().trimmed()};
    begin(origin);
    auto result = call();
    const auto review = end();
    if (!review.isEmpty()) {
        result.insert("review", review.toVariantMap());
    } else if (result.value("running").toBool()) {
        const auto edit = nt::aiassist::backgroundEditName(origin.command);
        if (!edit.isEmpty()) {
            expectLater(edit, origin);
            result.insert("review", QVariantMap{{"staged", true}, {"pending", true},
                {"note", "The edit lands in the person's Assistant Review panel when the job finishes. The document does not change until they keep it."}});
        }
    }
    return result;
}

void AssistantReview::expectLater(const QString& editName, const ReviewOrigin& origin) {
    if (!m_timeline || editName.isEmpty()) { return; }
    m_later.insert(editName, origin);
    m_timeline->stageNextEdit(editName);
}

void AssistantReview::onCommit(const TimelineModel::StagedCommit& commit) {
    ReviewOrigin origin;
    if (m_turn) {
        origin = *m_turn;
    } else if (const auto later = m_later.constFind(commit.editName); later != m_later.constEnd()) {
        origin = *later;
        m_later.erase(later);
    }
    Proposal proposal;
    proposal.id = shortId();
    proposal.label = commit.label;
    proposal.editName = commit.editName;
    proposal.payload = commit.payload;
    proposal.base = commit.before;
    proposal.after = commit.after;
    proposal.expected = commit.before;
    proposal.origin = origin;
    proposal.splitCuts = commit.editName == FILLER_EDIT;
    if (proposal.splitCuts) {
        std::vector<std::pair<double, double>> ranges;
        if (commit.payload.contains("ranges")) {
            for (const auto& value : commit.payload.value("ranges").toArray()) {
                const auto range = value.toObject();
                const double start = range.value("startMs").toDouble(NAN);
                const double end = range.value("endMs").toDouble(NAN);
                if (std::isfinite(start) && std::isfinite(end) && end > start) { ranges.emplace_back(start, end); }
            }
        } else {
            ranges = nt::aiassist::typed::fillerWordRanges(*commit.before);
        }
        std::sort(ranges.begin(), ranges.end());
        for (const auto& [start, end] : ranges) {
            Edit edit;
            edit.id = shortId();
            edit.kind = QStringLiteral("cut");
            const ReviewSpan span{start, end};
            const auto words = wordsIn(*commit.before, span);
            edit.summary = words.isEmpty() ? QStringLiteral("Cut at %1").arg(clockText(start))
                                           : QStringLiteral("Cut \"%1\" at %2").arg(words, clockText(start));
            edit.ranges = {span};
            edit.needsReview = origin.needsReview;
            edit.reason = origin.reason;
            proposal.edits.append(edit);
        }
        proposal.kind = QStringLiteral("cut");
        proposal.title = ranges.size() == 1 ? QStringLiteral("Removed 1 filler word")
                                            : QStringLiteral("Removed %1 filler words").arg(ranges.size());
    }
    if (proposal.edits.isEmpty()) {
        proposal.splitCuts = false;
        Edit edit;
        edit.id = shortId();
        edit.kind = kindOf(commit.editName.isEmpty() ? commit.label : commit.editName);
        const auto changes = nt::app::diff(commit.before, commit.after);
        edit.ranges = changedSpans(commit.before, commit.after, changes, &edit.clipIds);
        if (edit.ranges.isEmpty() || changes.isFullReplacement()) { edit.ranges = {{0, std::numeric_limits<double>::max()}}; }
        QStringList names;
        for (const auto& box : commit.before->clips) {
            if (edit.clipIds.contains(box->idOr()) && names.size() < 3) { names.append(box->nameOr()); }
        }
        names.removeAll(QString());
        edit.summary = !origin.summary.isEmpty() ? origin.summary
            : names.isEmpty() ? commit.label : QStringLiteral("%1: %2").arg(commit.label, names.join(QStringLiteral(", ")));
        edit.needsReview = origin.needsReview;
        edit.reason = origin.reason;
        proposal.edits.append(edit);
        proposal.kind = edit.kind;
        proposal.title = !origin.summary.isEmpty() ? origin.summary : commit.label;
    }
    if (!m_revising.isEmpty()) {
        if (const auto at = find(m_revising)) {
            auto& old = m_proposals[at->first].edits[at->second];
            for (auto& edit : proposal.edits) {
                edit.attempt = old.attempt + 1;
                edit.attempts = old.attempts;
                edit.attempts.append(QVariantMap{{"attempt", old.attempt}, {"summary", old.summary}, {"reason", old.reason}});
                // A revision is the answer to the person's note, so it asks for their look.
                edit.needsReview = true;
                if (edit.reason.isEmpty()) { edit.reason = QStringLiteral("Revised after your note."); }
            }
            old.state = State::Revised;
        }
        m_revising.clear();
    }
    m_proposals.append(proposal);
    if (m_turn) { m_turnGroups.append(proposal.id); }
    emit proposed();
    if (m_focused.isEmpty() || !find(m_focused)) { m_focused = proposal.edits.first().id; }
    publish();
}

double AssistantReview::mapped(const Proposal& proposal, double baseMs) const {
    double removed = 0;
    for (const auto& cut : proposal.keptCuts) {
        if (cut.endMs <= baseMs) { removed += cut.endMs - cut.startMs; }
    }
    return baseMs - removed;
}
ReviewSpan AssistantReview::mapped(const Proposal& proposal, const ReviewSpan& span) const {
    return {mapped(proposal, span.startMs), mapped(proposal, span.endMs)};
}

void AssistantReview::refreshStale() {
    if (!m_timeline) { return; }
    const Root live = m_timeline->root();
    bool any = false;
    for (auto& proposal : m_proposals) {
        if (proposal.expected == live) { continue; }
        const bool open = std::any_of(proposal.edits.cbegin(), proposal.edits.cend(),
            [](const Edit& edit) { return edit.state == State::Proposed || edit.state == State::Revising; });
        if (!open) { proposal.expected = live; continue; }
        const auto changes = nt::app::diff(proposal.expected, live);
        const auto spans = changedSpans(proposal.expected, live, changes);
        for (auto& edit : proposal.edits) {
            if (edit.state != State::Proposed && edit.state != State::Revising) { continue; }
            bool hit = changes.isFullReplacement();
            for (const auto& range : edit.ranges) {
                const auto at = mapped(proposal, range);
                for (const auto& span : spans) { hit = hit || overlaps(at, span); }
            }
            for (const auto& id : edit.clipIds) { hit = hit || changes.clipChanged(id); }
            if (hit) {
                edit.state = State::Stale;
                edit.staleReason = QStringLiteral("The clips it changes were edited after it was proposed.");
                any = true;
            }
        }
        proposal.expected = live;
    }
    if (any) { publish(); }
}

std::optional<std::pair<qsizetype, qsizetype>> AssistantReview::find(const QString& editId) const {
    for (qsizetype p = 0; p < m_proposals.size(); ++p) {
        for (qsizetype e = 0; e < m_proposals[p].edits.size(); ++e) {
            if (m_proposals[p].edits[e].id == editId) { return std::pair{p, e}; }
        }
    }
    return std::nullopt;
}

bool AssistantReview::keepEdits(qsizetype index, const QStringList& ids) {
    if (!m_timeline || m_timeline->readOnly()) { return false; }
    refreshStale();
    auto& proposal = m_proposals[index];
    QList<qsizetype> open;
    for (qsizetype e = 0; e < proposal.edits.size(); ++e) {
        if (ids.contains(proposal.edits[e].id) && proposal.edits[e].state == State::Proposed) { open.append(e); }
    }
    if (open.isEmpty()) { return false; }
    const Root live = m_timeline->root();
    const QString label = QStringLiteral("Keep: %1").arg(open.size() == 1 ? proposal.edits[open.first()].summary
        : proposal.splitCuts ? QStringLiteral("Removed %1 filler words").arg(open.size()) : proposal.title);
    quint64 token = 0;
    {
        const QScopedValueRollback<bool> applying(m_applying, true);
        if (proposal.splitCuts) {
            QList<ReviewSpan> ranges;
            for (const auto e : std::as_const(open)) {
                for (const auto& range : proposal.edits[e].ranges) { ranges.append(mapped(proposal, range)); }
            }
            token = m_timeline->applyEdit(label, withRanges(proposal.payload, ranges), nt::app::findEdit(proposal.editName));
        } else if (live == proposal.base) {
            token = m_timeline->commitRoot(label, live, proposal.after);
        } else if (const auto edit = nt::app::findEdit(proposal.editName); !proposal.editName.isEmpty() && edit) {
            token = m_timeline->applyEdit(label, proposal.payload, edit);
        } else {
            // A commit of roots with no edit to run again: carry its clip rows onto the live document.
            const auto changes = nt::app::diff(proposal.base, proposal.after);
            if (!changes.tracks.isEmpty() || changes.tracksStructural || !changes.markers.isEmpty() || changes.markersStructural ||
                !changes.documentFields.isEmpty() || changes.isFullReplacement()) {
                token = 0;
            } else {
                QHash<QString, nt::schema::Box<nt::schema::TimelineClip>> wanted;
                for (const auto& box : proposal.after->clips) {
                    if (changes.clipChanged(box->idOr())) { wanted.insert(box->idOr(), box); }
                }
                std::vector<nt::schema::Box<nt::schema::TimelineClip>> rows;
                for (const auto& box : live->clips) {
                    const auto id = box->idOr();
                    if (!changes.clipChanged(id)) { rows.push_back(box); }
                    else if (const auto row = wanted.constFind(id); row != wanted.constEnd()) { rows.push_back(*row); wanted.remove(id); }
                }
                for (const auto& row : std::as_const(wanted)) { rows.push_back(row); }
                auto doc = *live;
                doc.clips = nt::schema::Rows<nt::schema::TimelineClip>(rows.begin(), rows.end());
                doc.setOmitted(nt::schema::Document::Field::Clips, false);
                token = m_timeline->commitRoot(label, live, std::make_shared<const nt::schema::Document>(std::move(doc)));
            }
        }
    }
    if (token == 0) {
        for (const auto e : std::as_const(open)) {
            proposal.edits[e].state = State::Stale;
            proposal.edits[e].staleReason = QStringLiteral("It no longer applies to the timeline as it is now.");
        }
        publish();
        return false;
    }
    for (const auto e : std::as_const(open)) {
        proposal.edits[e].state = State::Kept;
        if (proposal.splitCuts) { proposal.keptCuts.append(proposal.edits[e].ranges); }
    }
    proposal.expected = m_timeline->root();
    // The other proposals see this keep as a change to the timeline.
    refreshStale();
    if (!find(m_focused) || m_proposals[find(m_focused)->first].edits[find(m_focused)->second].state != State::Proposed) {
        const auto next = order();
        m_focused = next.isEmpty() ? QString() : next.first();
    }
    publish();
    return true;
}

bool AssistantReview::keep(const QString& editId) {
    const auto at = find(editId);
    return at && keepEdits(at->first, {editId});
}

bool AssistantReview::reject(const QString& editId) {
    const auto at = find(editId);
    if (!at) { return false; }
    auto& edit = m_proposals[at->first].edits[at->second];
    if (edit.state != State::Proposed && edit.state != State::Stale && edit.state != State::Revising) { return false; }
    edit.state = State::Rejected;
    if (m_revising == editId) { m_revising.clear(); }
    if (m_focused == editId) {
        const auto next = order();
        m_focused = next.isEmpty() ? QString() : next.first();
    }
    publish();
    return true;
}

bool AssistantReview::keepGroup(const QString& groupId) {
    for (qsizetype p = 0; p < m_proposals.size(); ++p) {
        if (m_proposals[p].id != groupId) { continue; }
        QStringList ids;
        for (const auto& edit : std::as_const(m_proposals[p].edits)) { ids.append(edit.id); }
        return keepEdits(p, ids);
    }
    return false;
}

bool AssistantReview::rejectGroup(const QString& groupId) {
    bool any = false;
    for (auto& proposal : m_proposals) {
        if (proposal.id != groupId) { continue; }
        for (auto& edit : proposal.edits) {
            if (edit.state == State::Proposed || edit.state == State::Stale || edit.state == State::Revising) {
                edit.state = State::Rejected;
                any = true;
            }
        }
    }
    if (any) {
        const auto next = order();
        if (!next.contains(m_focused)) { m_focused = next.isEmpty() ? QString() : next.first(); }
        publish();
    }
    return any;
}

QStringList AssistantReview::order() const {
    QStringList flagged;
    QStringList stale;
    QStringList routine;
    for (const auto& proposal : m_proposals) {
        for (const auto& edit : proposal.edits) {
            if (edit.state == State::Stale) { stale.append(edit.id); }
            else if (edit.state == State::Proposed || edit.state == State::Revising) {
                (edit.needsReview ? flagged : routine).append(edit.id);
            }
        }
    }
    return flagged + stale + routine;
}

bool AssistantReview::focus(const QString& editId) {
    const auto at = find(editId);
    if (!at) { return false; }
    m_focused = editId;
    m_showingBefore = false;
    const auto& proposal = m_proposals[at->first];
    const auto& edit = proposal.edits[at->second];
    if (!edit.ranges.isEmpty() && edit.ranges.first().endMs < std::numeric_limits<double>::max()) {
        emit focusRequested(mapped(proposal, edit.ranges.first().startMs));
    }
    publish();
    return true;
}

bool AssistantReview::step(int delta) {
    const auto ids = order();
    if (ids.isEmpty()) { return false; }
    const auto at = ids.indexOf(m_focused);
    const auto next = at < 0 ? 0 : std::clamp(at + qsizetype(delta), qsizetype(0), ids.size() - 1);
    return focus(ids.at(next));
}

bool AssistantReview::showBefore(bool before) {
    m_showingBefore = before;
    const bool shown = playFocused();
    publish();
    return shown;
}

bool AssistantReview::playFocused() {
    const auto at = find(m_focused);
    if (!at || !m_preview) { return false; }
    const auto& proposal = m_proposals[at->first];
    const auto& edit = proposal.edits[at->second];
    ReviewSpan span{0, 0};
    for (const auto& range : edit.ranges) {
        span = span.endMs > span.startMs ? ReviewSpan{std::min(span.startMs, range.startMs), std::max(span.endMs, range.endMs)} : range;
    }
    if (span.endMs >= std::numeric_limits<double>::max()) { span = {0, 0}; }
    Root root = proposal.base;
    double from = std::max(0.0, span.startMs - HANDLE_MS);
    double to = span.endMs + HANDLE_MS;
    if (!m_showingBefore) {
        if (proposal.splitCuts) {
            root = nt::app::findEdit(proposal.editName)(proposal.base, withRanges(proposal.payload, edit.ranges)).root;
            to = span.startMs + HANDLE_MS;
        } else {
            root = proposal.after;
        }
    }
    if (!root) { return false; }
    return m_preview->previewDocument(root, from, to);
}

bool AssistantReview::sendBack(const QString& editId, const QString& note) {
    const auto at = find(editId);
    if (!at || note.trimmed().isEmpty()) { return false; }
    const auto& proposal = m_proposals[at->first];
    auto& edit = m_proposals[at->first].edits[at->second];
    if (edit.state != State::Proposed && edit.state != State::Stale) { return false; }
    edit.state = State::Revising;
    m_revising = editId;
    QString where;
    if (!edit.ranges.isEmpty() && edit.ranges.first().endMs < std::numeric_limits<double>::max()) {
        const auto span = mapped(proposal, edit.ranges.first());
        where = QStringLiteral(" from %1 to %2").arg(clockText(span.startMs), clockText(span.endMs));
    }
    emit sendBackRequested(QStringLiteral("Revise your proposed edit \"%1\"%2, and only that part of the timeline. My note: %3")
                               .arg(edit.summary, where, note.trimmed()));
    publish();
    return true;
}

void AssistantReview::clear() {
    m_proposals.clear();
    m_later.clear();
    m_revising.clear();
    m_focused.clear();
    if (m_timeline) { m_timeline->clearStagedNext(); }
    if (m_preview) { m_preview->close(); }
    publish();
}

QVariantMap AssistantReview::editMap(const Proposal& proposal, const Edit& edit) const {
    QVariantMap map{{"id", edit.id}, {"groupId", proposal.id}, {"groupTitle", proposal.title}, {"kind", edit.kind},
                    {"summary", edit.summary}, {"reason", edit.state == State::Stale ? edit.staleReason : edit.reason},
                    {"needsReview", edit.needsReview}, {"state", stateName(edit.state)}, {"attempt", edit.attempt},
                    {"attempts", edit.attempts}};
    if (!edit.ranges.isEmpty() && edit.ranges.first().endMs < std::numeric_limits<double>::max()) {
        const auto span = mapped(proposal, edit.ranges.first());
        map.insert("startMs", span.startMs);
        map.insert("endMs", span.endMs);
    }
    return map;
}

QVariantList AssistantReview::needsReview() const {
    QVariantList out;
    for (const auto& id : order()) {
        const auto at = find(id);
        if (!at) { continue; }
        const auto& proposal = m_proposals[at->first];
        const auto& edit = proposal.edits[at->second];
        if (edit.needsReview || edit.state == State::Stale) { out.append(editMap(proposal, edit)); }
    }
    return out;
}

QVariantList AssistantReview::groups() const {
    QVariantList out;
    for (const auto& proposal : m_proposals) {
        QVariantList edits;
        int open = 0;
        for (const auto& edit : proposal.edits) {
            if (edit.needsReview || edit.state == State::Stale || edit.state == State::Revised) { continue; }
            if (edit.state == State::Proposed || edit.state == State::Revising) { ++open; }
            edits.append(editMap(proposal, edit));
        }
        if (open == 0) { continue; }
        out.append(QVariantMap{{"id", proposal.id}, {"title", proposal.title}, {"kind", proposal.kind}, {"open", open},
                               {"count", int(proposal.edits.size())}, {"edits", edits}});
    }
    return out;
}

int AssistantReview::pendingCount() const { return int(order().size()); }

QVariantMap AssistantReview::focused() const {
    const auto at = find(m_focused);
    return at ? editMap(m_proposals[at->first], m_proposals[at->first].edits[at->second]) : QVariantMap{};
}
