#include "midi/HarmonyEditor.h"

#include "midi/ChordTrack.h"
#include "midi/ClipHarmony.h"
#include "midi/HarmonyTables.h"

#include <QJsonArray>
#include <QUuid>

#include <algorithm>
#include <cmath>
#include <set>

namespace nt::midi {
namespace {

constexpr auto kSelectionName = "ntChordSelection";
constexpr int kStepCount = chords::kStepCount;
constexpr double kPpq = 960.0;

QString latin(std::string_view text) { return QString::fromLatin1(text.data(), static_cast<qsizetype>(text.size())); }

const schema::TimelineTrack* trackById(const schema::Document& doc, const QString& id) {
    for (const auto& t : doc.tracks) {
        if (t->idOr() == id) return &t.get();
    }
    return nullptr;
}

const schema::TimelineTrack* followedTrack(const schema::Document& doc, const QString& chordTrackId) {
    const schema::TimelineTrack* first = nullptr;
    for (const auto& box : doc.tracks) {
        const auto& t = box.get();
        if (t.typeOr() != u"chord") continue;
        if (!chordTrackId.isEmpty() && t.idOr() == chordTrackId) return &t;
        if (!first) first = &t;
    }
    return first;
}

chords::ChordList sortedChords(const schema::TimelineTrack* track) {
    chords::ChordList out;
    if (track && track->chords) out.assign(track->chords->begin(), track->chords->end());
    return chords::sortChords(std::move(out));
}

const schema::TimelineChord* chordAt(const chords::ChordList& list, double tick) {
    for (const auto& c : list) {
        if (tick >= static_cast<double>(c.startTickOr(0)) && tick < static_cast<double>(c.startTickOr(0) + c.durationTickOr(0))) return &c;
    }
    return nullptr;
}

QString noteName(int n) {
    static constexpr std::array<const char*, 12> names{"C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"};
    return QString::fromUtf8(names[static_cast<std::size_t>(harmony::pitchClass(n, 12))]) + QString::number(n / 12 - 1);
}

}  // namespace

ChordSelection* ChordSelection::of(TimelineModel* timeline) {
    if (!timeline) return nullptr;
    if (auto* found = timeline->findChild<ChordSelection*>(QLatin1StringView(kSelectionName), Qt::FindDirectChildrenOnly)) return found;
    auto* made = new ChordSelection(timeline);  // NOLINT(cppcoreguidelines-owning-memory): parented to the timeline
    made->setObjectName(QLatin1StringView(kSelectionName));
    return made;
}

void ChordSelection::select(const QString& trackId, const QString& chordId) {
    if (m_trackId == trackId && m_chordId == chordId) return;
    m_trackId = trackId;
    m_chordId = chordId;
    emit changed();
}

HarmonyEditor::HarmonyEditor(QObject* parent)
    : QObject(parent),
      // NOLINTBEGIN(cppcoreguidelines-owning-memory): parented to this editor
      m_steps(new nt::server::NamedRowsModel({"step", "comp", "held", "tied", "accent", "hit", "beat", "chord", "chordRoot"}, this)),
      m_chordTracks(new nt::server::NamedRowsModel({"trackId", "name"}, this)),
      m_progressions(new nt::server::NamedRowsModel({"index", "name", "mood", "family", "numerals"}, this)),
      m_compLibrary(new nt::server::NamedRowsModel({"index", "name", "family", "detail"}, this)),
      m_qualities(new nt::server::NamedRowsModel({"id", "name"}, this)),
      m_pitches(new nt::server::NamedRowsModel({"value", "name"}, this)) {
    // NOLINTEND(cppcoreguidelines-owning-memory)
    QList<QVariantList> rows;
    for (std::size_t i = 0; i < chords::kProgressions.size(); ++i) {
        const auto& p = chords::kProgressions[i];
        rows.append({static_cast<int>(i), QString::fromUtf8(p.name.data(), static_cast<qsizetype>(p.name.size())), latin(p.mood),
                     QString::fromUtf8(p.family.data(), static_cast<qsizetype>(p.family.size())),
                     chords::progressionNumerals(p).join(QStringLiteral(" – "))});
    }
    m_progressions->setRows(std::move(rows));
    rows = {};
    for (std::size_t i = 0; i < chords::kCompLibrary.size(); ++i) {
        const auto& e = chords::kCompLibrary[i];
        rows.append({static_cast<int>(i), QString::fromUtf8(e.name.data(), static_cast<qsizetype>(e.name.size())),
                     QString::fromUtf8(e.family.data(), static_cast<qsizetype>(e.family.size())),
                     QStringLiteral("%1 · gate %2%").arg(latin(e.voicing)).arg(std::lround(e.gate * 100))});
    }
    m_compLibrary->setRows(std::move(rows));
    rows = {};
    for (const auto id : chords::qualityIds()) rows.append({latin(id), chords::qualityLongName(id)});
    m_qualities->setRows(std::move(rows));
    rows = {};
    for (int pc = 0; pc < 12; ++pc) rows.append({pc, chords::pitchName(pc)});
    m_pitches->setRows(std::move(rows));
    refresh();
}

HarmonyEditor::~HarmonyEditor() = default;

void HarmonyEditor::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) return;
    if (m_timeline) disconnect(m_timeline, nullptr, this, nullptr);
    if (m_selection) disconnect(m_selection, nullptr, this, nullptr);
    m_timeline = timeline;
    m_selection = ChordSelection::of(timeline);
    if (m_timeline) connect(m_timeline, &TimelineSource::sourceChanged, this, &HarmonyEditor::refresh);
    if (m_selection) connect(m_selection, &ChordSelection::changed, this, &HarmonyEditor::refreshChord);
    emit timelineChanged();
    refresh();
}

void HarmonyEditor::setGestures(ClipGestureController* gestures) {
    if (m_gestures == gestures) return;
    if (m_gestures) disconnect(m_gestures, nullptr, this, nullptr);
    m_gestures = gestures;
    if (m_gestures) connect(m_gestures, &ClipGestureController::selectionChanged, this, &HarmonyEditor::refresh);
    emit gesturesChanged();
    refresh();
}

bool HarmonyEditor::editable() const { return m_timeline && !m_timeline->readOnly(); }

QString HarmonyEditor::compName() const {
    if (m_compIndex < 0) return tr("Custom pattern");
    const auto& e = chords::kCompLibrary[static_cast<std::size_t>(m_compIndex)];
    return QString::fromUtf8(e.name.data(), static_cast<qsizetype>(e.name.size()));
}

void HarmonyEditor::setProgressionKey(int key) {
    key = harmony::pitchClass(key, 12);
    m_progressionKeySet = true;
    if (key == m_progressionKey) return;
    m_progressionKey = key;
    emit progressionKeyChanged();
    refresh();
}

void HarmonyEditor::refresh() {
    const schema::Document* doc = m_timeline && m_timeline->root() ? m_timeline->root().get() : nullptr;
    const auto selection = m_gestures ? m_gestures->selection() : QStringList{};
    const schema::TimelineClip* clip = nullptr;
    m_firstMidiClipId.clear();
    QList<QVariantList> trackRows;
    if (doc) {
        for (const auto& box : doc->clips) {
            if (box->mediaTypeOr() != u"midi") continue;
            if (m_firstMidiClipId.isEmpty()) m_firstMidiClipId = box->id;
            if (!clip && selection.contains(box->id)) clip = &box.get();
        }
        for (const auto& t : doc->tracks) {
            if (t->typeOr() == u"chord") trackRows.append({t->idOr(), t->nameOr()});
        }
    }
    m_chordTracks->setRows(std::move(trackRows));

    const auto tempo = doc ? chords::tempoOf(*doc) : chords::TempoInfo{};
    const auto current = clip ? clip->harmony() : decltype(clip->harmony()){};
    const schema::ClipHarmony stored = current ? current->get() : schema::ClipHarmony::fromJson({{"style", "off"}, {"input", "chords"}});
    const auto h = resolveHarmony(stored);
    m_clipId = clip ? clip->id : QString();
    m_clipName = clip ? clip->nameOr() : QString();
    m_style = h.style;
    m_input = h.input;
    m_octave = h.octave;
    m_order = h.order;
    m_octaves = h.octaves;
    m_rate = h.rate;
    m_gate = h.gate;
    m_seed = h.seed;
    m_strumMs = h.strumMs;
    m_strumDirection = h.strumDirection;
    m_voicing = h.voicing;
    m_scale = h.scale;
    m_scaleType = h.scaleType;
    m_scaleKey = h.scaleKey.value_or(tempo.keyTonic >= 0 ? tempo.keyTonic : 0);
    m_comp = h.comp;
    m_ties = h.ties;
    m_accents = h.accents;
    m_hits = h.hits;
    m_active = clip && isHarmonyActive(*clip) && h.style != u"off";
    unsigned ties = 0;
    unsigned accents = 0;
    for (int i = 0; i < kStepCount; ++i) {
        if (h.ties[static_cast<std::size_t>(i)]) ties |= 1U << i;
        if (h.accents[static_cast<std::size_t>(i)]) accents |= 1U << i;
    }
    m_compIndex = h.style == u"comp" ? chords::compLibraryIndex(h.comp, ties, accents, h.rate) : -1;

    const auto* track = doc ? followedTrack(*doc, h.chordTrackId) : nullptr;
    m_chordTrackId = track ? track->idOr() : QString();
    const auto list = sortedChords(track);
    if (!m_progressionKeySet) {
        const int key = tempo.keyTonic >= 0 ? tempo.keyTonic : list.empty() ? 0 : static_cast<int>(list.front().rootOr(0));
        if (key != m_progressionKey) {
            m_progressionKey = key;
            emit progressionKeyChanged();
        }
    }

    QStringList pool;
    chords::ChordList under;
    m_clipStartMs = clip ? clip->startMsOr(0) : 0;
    m_clipEndMs = clip ? m_clipStartMs + clip->durationMsOr(0) : 0;
    const bool chordMode = h.input == u"chords";
    if (clip && chordMode) {
        for (const auto& c : list) {
            const double start = tempo.tickToMs(static_cast<double>(c.startTickOr(0)));
            const double end = tempo.tickToMs(static_cast<double>(c.startTickOr(0) + c.durationTickOr(0)));
            if (end > m_clipStartMs && start < m_clipEndMs) {
                under.push_back(c);
                pool.append(chords::chordName(static_cast<int>(c.rootOr(0)), chords::qualityId(c)));
            }
        }
    } else if (clip && clip->notes) {
        std::set<int> pitches;
        for (const auto& n : *clip->notes) pitches.insert(static_cast<int>(n.pitchOr(0)));
        for (int p : pitches) pool.append(noteName(p));
    }
    m_pool = pool.join(QStringLiteral(" · "));
    m_progressionIndex = chords::progressionIndex(under, m_progressionKey);

    const auto expanded = clip ? expandClipHarmony(*clip, clip->notes ? *clip->notes : schema::List<schema::MidiNote>{}, doc)
                               : schema::List<schema::MidiNote>{};
    if (!clip) {
        m_status.clear();
    } else if (h.style == u"off") {
        m_status = h.scale != u"off" ? tr("Written notes, snapped to the scale") : tr("Off: the written notes play");
    } else if (chordMode && !track) {
        m_status = tr("Add a chord track");
    } else if (chordMode && under.empty()) {
        m_status = tr("Draw chords under the clip");
    } else if (!chordMode && !(clip->notes && !clip->notes->empty())) {
        m_status = tr("Write notes to arpeggiate");
    } else {
        m_status = tr("%n note(s)", nullptr, static_cast<int>(expanded.size()));
    }

    // One lane cycle of 16 steps from the clip's first step (web stepPage).
    QList<QVariantList> stepRows;
    const double stepTicks = h.rate * kPpq;
    const double inPoint = clip ? clip->inPointMsOr(0) : 0;
    const double shift = tempo.msToTick(m_clipStartMs - inPoint);
    const auto k0 = static_cast<std::int64_t>(std::ceil((shift + inPoint / (60000.0 / tempo.bpm) * kPpq) / stepTicks - 1e-6));
    const std::int64_t kBase = k0 - (((k0 % kStepCount) + kStepCount) % kStepCount);
    int held = 0;
    const schema::TimelineChord* previous = nullptr;
    for (int i = 0; i < kStepCount; ++i) {
        const auto si = static_cast<std::size_t>(i);
        held = h.ties[si] ? held : h.comp[si];
        const double docTick = static_cast<double>(kBase + i) * stepTicks;
        const auto* c = chordMode ? chordAt(list, docTick + 1e-6) : nullptr;
        const bool starts = c && c != previous;
        previous = c;
        stepRows.append({i, h.comp[si], held, h.ties[si], h.accents[si], h.hits[si], i % 4 == 0,
                         starts ? chords::chordName(static_cast<int>(c->rootOr(0)), chords::qualityId(*c)) : QString(),
                         c ? static_cast<int>(c->rootOr(0)) : -1});
    }
    m_steps->setRows(std::move(stepRows));
    emit changed();
    refreshChord();
}

void HarmonyEditor::refreshChord() {
    const schema::Document* doc = m_timeline && m_timeline->root() ? m_timeline->root().get() : nullptr;
    m_selectedTrack = m_selection ? m_selection->trackId() : QString();
    m_selectedChord = m_selection ? m_selection->chordId() : QString();
    const auto* track = doc ? trackById(*doc, m_selectedTrack) : nullptr;
    const schema::TimelineChord* chord = nullptr;
    if (track && track->chords) {
        for (const auto& c : *track->chords) {
            if (c.idOr() == m_selectedChord) chord = &c;
        }
    }
    m_hasChord = chord != nullptr;
    m_chordRoot = chord ? static_cast<int>(chord->rootOr(0)) : 0;
    const auto quality = chord ? chords::qualityId(*chord) : std::string_view{"maj"};
    m_chordQuality = latin(quality);
    m_chordInversion = chord ? static_cast<int>(chord->inversionOr(0)) : 0;
    m_chordToneCount = chords::qualityToneCount(quality);
    m_chordLabel = chord ? chords::chordSymbol(m_chordRoot, quality, m_chordInversion) : QString();
    emit chordChanged();
}

quint64 HarmonyEditor::apply(const QString& edit, const QJsonObject& payload) {
    if (!editable()) return 0;
    return m_timeline->applyEdit(edit, payload);
}

void HarmonyEditor::patchHarmony(const QJsonObject& patch) {
    if (m_clipId.isEmpty()) return;
    apply(QStringLiteral("harmony.set"), {{"clipId", m_clipId}, {"harmony", patch}});
}

void HarmonyEditor::setText(const QString& field, const QString& value) {
    patchHarmony({{field, value}});
}

void HarmonyEditor::setNumber(const QString& field, double value) { patchHarmony({{field, value}}); }

void HarmonyEditor::toggleVoice(int step, int voiceBit) {
    if (step < 0 || step >= kStepCount) return;
    // A tied step becomes a strike of what it held, without the toggled voice.
    int held = 0;
    for (int i = 0; i <= step; ++i) held = m_ties[static_cast<std::size_t>(i)] ? held : m_comp[static_cast<std::size_t>(i)];
    QJsonArray comp;
    QJsonArray ties;
    for (int i = 0; i < kStepCount; ++i) {
        const auto si = static_cast<std::size_t>(i);
        int mask = m_comp[si];
        bool tie = m_ties[si];
        if (i == step) {
            mask = tie ? (held ^ voiceBit) : (mask ^ voiceBit);
            tie = false;
        }
        comp.append(mask);
        ties.append(tie);
    }
    patchHarmony({{"comp", comp}, {"ties", ties}});
}

void HarmonyEditor::toggleLane(const QString& lane, int step) {
    if (step < 0 || step >= kStepCount) return;
    const auto& source = lane == u"hits" ? m_hits : lane == u"ties" ? m_ties : m_accents;
    if (lane != u"hits" && lane != u"ties" && lane != u"accents") return;
    QJsonArray values;
    for (int i = 0; i < kStepCount; ++i) values.append(i == step ? !source[static_cast<std::size_t>(i)] : source[static_cast<std::size_t>(i)]);
    patchHarmony({{lane, values}});
}

void HarmonyEditor::loadComp(int index) {
    if (m_clipId.isEmpty()) return;
    apply(QStringLiteral("harmony.loadComp"), {{"clipId", m_clipId}, {"index", index}});
}

void HarmonyEditor::stepComp(int delta) {
    const int size = static_cast<int>(chords::kCompLibrary.size());
    const int from = std::max(m_compIndex, delta > 0 ? -1 : 0);
    loadComp(((from + delta) % size + size) % size);
}

void HarmonyEditor::addChordTrack() {
    if (m_clipId.isEmpty()) return;
    apply(QStringLiteral("harmony.addChordTrack"), {{"clipId", m_clipId}, {"name", tr("Chords")}});
}

void HarmonyEditor::loadProgression(int index) {
    if (m_clipId.isEmpty() || m_chordTrackId.isEmpty() || !m_timeline || !m_timeline->root()) return;
    const auto tempo = chords::tempoOf(*m_timeline->root());
    apply(QStringLiteral("chords.fillProgression"),
          {{"trackId", m_chordTrackId}, {"index", index}, {"key", m_progressionKey},
           {"fromTick", std::round(tempo.msToTick(m_clipStartMs))}, {"toTick", std::round(tempo.msToTick(m_clipEndMs))}});
}

void HarmonyEditor::detectChords(const QString& resolution) {
    if (m_clipId.isEmpty()) return;
    QJsonObject payload{{"clipIds", QJsonArray{m_clipId}}, {"resolution", resolution}};
    if (!m_chordTrackId.isEmpty()) payload.insert(QStringLiteral("trackId"), m_chordTrackId);
    apply(QStringLiteral("chords.detect"), payload);
}

void HarmonyEditor::fitNotes(const QString& mode) {
    if (m_clipId.isEmpty()) return;
    apply(QStringLiteral("chords.fitNotes"), {{"clipIds", QJsonArray{m_clipId}}, {"chordTrackId", m_chordTrackId}, {"mode", mode}});
}

void HarmonyEditor::transposeChords(int semitones) {
    const QString track = m_hasChord ? m_selectedTrack : m_chordTrackId;
    if (track.isEmpty()) return;
    apply(QStringLiteral("chords.transpose"), {{"trackId", track}, {"semitones", semitones}});
}

void HarmonyEditor::selectChord(const QString& trackId, const QString& chordId) {
    if (m_selection) m_selection->select(trackId, chordId);
}

void HarmonyEditor::setChordRoot(int root) {
    if (m_hasChord) apply(QStringLiteral("chords.update"), {{"trackId", m_selectedTrack}, {"chordId", m_selectedChord}, {"root", root}});
}

void HarmonyEditor::setChordQuality(const QString& quality) {
    if (m_hasChord) apply(QStringLiteral("chords.update"), {{"trackId", m_selectedTrack}, {"chordId", m_selectedChord}, {"quality", quality}});
}

void HarmonyEditor::setChordInversion(int inversion) {
    if (m_hasChord) {
        apply(QStringLiteral("chords.update"), {{"trackId", m_selectedTrack}, {"chordId", m_selectedChord}, {"inversion", inversion}});
    }
}

void HarmonyEditor::deleteChord() {
    if (!m_hasChord) return;
    if (apply(QStringLiteral("chords.remove"), {{"trackId", m_selectedTrack}, {"chordIds", QJsonArray{m_selectedChord}}}) != 0) {
        selectChord({}, {});
    }
}

// ── ChordLaneModel ──────────────────────────────────────────────────────────

ChordLaneModel::ChordLaneModel(QObject* parent) : QAbstractListModel(parent) {}

void ChordLaneModel::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) return;
    if (m_timeline) disconnect(m_timeline, nullptr, this, nullptr);
    if (m_selection) disconnect(m_selection, nullptr, this, nullptr);
    m_timeline = timeline;
    m_selection = ChordSelection::of(timeline);
    if (m_timeline) connect(m_timeline, &TimelineSource::sourceChanged, this, &ChordLaneModel::reload);
    if (m_selection) {
        connect(m_selection, &ChordSelection::changed, this, [this] {
            if (!m_rows.empty()) emit dataChanged(index(0), index(count() - 1), {SelectedRole});
        });
    }
    emit timelineChanged();
    reload();
}

void ChordLaneModel::setTrackId(const QString& trackId) {
    if (m_trackId == trackId) return;
    m_trackId = trackId;
    emit trackIdChanged();
    reload();
}

double ChordLaneModel::beatMs() const {
    if (!m_timeline || !m_timeline->root()) return 500;
    const auto t = chords::tempoOf(*m_timeline->root());
    return static_cast<double>(t.beatTicks()) / kPpq * (60000.0 / t.bpm);
}

double ChordLaneModel::barMs() const {
    if (!m_timeline || !m_timeline->root()) return 2000;
    const auto t = chords::tempoOf(*m_timeline->root());
    return static_cast<double>(t.barTicks()) / kPpq * (60000.0 / t.bpm);
}

void ChordLaneModel::reload() {
    std::vector<Row> rows;
    const auto& root = m_timeline ? m_timeline->root() : schema::Root{};
    if (root && !m_trackId.isEmpty()) {
        const auto tempo = chords::tempoOf(*root);
        for (const auto& c : sortedChords(trackById(*root, m_trackId))) {
            Row r;
            r.id = c.idOr();
            r.startTick = c.startTickOr(0);
            r.durationTick = c.durationTickOr(0);
            r.startMs = tempo.tickToMs(static_cast<double>(r.startTick));
            r.durationMs = tempo.tickToMs(static_cast<double>(r.startTick + r.durationTick)) - r.startMs;
            r.root = static_cast<int>(c.rootOr(0));
            r.inversion = static_cast<int>(c.inversionOr(0));
            const auto q = chords::qualityId(c);
            r.quality = latin(q);
            r.label = chords::chordSymbol(r.root, q, r.inversion);
            rows.push_back(std::move(r));
        }
    }
    const bool counted = rows.size() != m_rows.size();
    beginResetModel();
    m_rows = std::move(rows);
    endResetModel();
    if (counted) emit countChanged();
}

int ChordLaneModel::rowCount(const QModelIndex& parent) const { return parent.isValid() ? 0 : count(); }

QVariant ChordLaneModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() >= count()) return {};
    const auto& r = m_rows[static_cast<std::size_t>(index.row())];
    switch (role) {
    case ChordIdRole: return r.id;
    case StartMsRole: return r.startMs;
    case DurationMsRole: return r.durationMs;
    case LabelRole: return r.label;
    case RootRole: return r.root;
    case SelectedRole: return m_selection && m_selection->trackId() == m_trackId && m_selection->chordId() == r.id;
    default: return {};
    }
}

QHash<int, QByteArray> ChordLaneModel::roleNames() const {
    return {{ChordIdRole, "chordId"}, {StartMsRole, "startMs"}, {DurationMsRole, "durationMs"},
            {LabelRole, "label"},     {RootRole, "root"},       {SelectedRole, "selected"}};
}

void ChordLaneModel::placeTicks(const QString& id, std::int64_t startTick, std::int64_t durationTick, int root,
                                const QString& quality, int inversion) {
    if (!m_timeline || m_timeline->readOnly() || durationTick <= 0) return;
    const QString chordId = id.isEmpty() ? QUuid::createUuid().toString(QUuid::WithoutBraces) : id;
    const QJsonObject chord{{"id", chordId}, {"startTick", static_cast<double>(std::max<std::int64_t>(0, startTick))},
                            {"durationTick", static_cast<double>(durationTick)}, {"root", root}, {"quality", quality}, {"inversion", inversion}};
    if (m_timeline->applyEdit(QStringLiteral("chords.place"), {{"trackId", m_trackId}, {"chord", chord}}) != 0 && m_selection) {
        m_selection->select(m_trackId, chordId);
    }
}

void ChordLaneModel::addAt(double atMs) {
    if (!m_timeline || !m_timeline->root()) return;
    const auto tempo = chords::tempoOf(*m_timeline->root());
    const auto bar = tempo.barTicks();
    const auto start = static_cast<std::int64_t>(std::floor(tempo.msToTick(atMs) / static_cast<double>(bar))) * bar;
    // The chord before it gives the new one its shape, as web's template.
    const Row* before = nullptr;
    for (const auto& r : m_rows) {
        if (r.startTick < start) before = &r;
    }
    const int root = before ? before->root : tempo.keyTonic >= 0 ? tempo.keyTonic : 0;
    const QString quality = before ? before->quality : tempo.keyMinor ? QStringLiteral("min") : QStringLiteral("maj");
    placeTicks({}, start, bar, root, quality, 0);
}

void ChordLaneModel::draw(double fromMs, double toMs) {
    if (!m_timeline || !m_timeline->root()) return;
    const auto tempo = chords::tempoOf(*m_timeline->root());
    const auto beat = static_cast<double>(tempo.beatTicks());
    const auto a = static_cast<std::int64_t>(std::round(tempo.msToTick(std::min(fromMs, toMs)) / beat) * beat);
    const auto b = static_cast<std::int64_t>(std::round(tempo.msToTick(std::max(fromMs, toMs)) / beat) * beat);
    const int root = tempo.keyTonic >= 0 ? tempo.keyTonic : 0;
    placeTicks({}, a, std::max<std::int64_t>(b - a, tempo.beatTicks()), root, tempo.keyMinor ? QStringLiteral("min") : QStringLiteral("maj"), 0);
}

void ChordLaneModel::place(const QString& chordId, double startMs, double durationMs) {
    if (!m_timeline || !m_timeline->root()) return;
    const auto it = std::ranges::find_if(m_rows, [&](const Row& r) { return r.id == chordId; });
    if (it == m_rows.end()) return;
    const auto tempo = chords::tempoOf(*m_timeline->root());
    const auto beat = static_cast<double>(tempo.beatTicks());
    const auto start = static_cast<std::int64_t>(std::round(tempo.msToTick(startMs) / beat) * beat);
    const auto end = static_cast<std::int64_t>(std::round(tempo.msToTick(startMs + durationMs) / beat) * beat);
    if (start == it->startTick && end - start == it->durationTick) return;
    placeTicks(chordId, start, std::max<std::int64_t>(end - start, tempo.beatTicks()), it->root, it->quality, it->inversion);
}

void ChordLaneModel::select(const QString& chordId) {
    if (m_selection) m_selection->select(m_trackId, chordId);
}

void ChordLaneModel::remove(const QString& chordId) {
    if (!m_timeline || m_timeline->readOnly()) return;
    if (m_timeline->applyEdit(QStringLiteral("chords.remove"), {{"trackId", m_trackId}, {"chordIds", QJsonArray{chordId}}}) != 0 &&
        m_selection && m_selection->chordId() == chordId) {
        m_selection->select({}, {});
    }
}

}  // namespace nt::midi
