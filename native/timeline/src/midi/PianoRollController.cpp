#include "midi/PianoRollController.h"

#include "app/EditRegistry.h"
#include "midi/MidiNotes.h"
#include "model/DocumentFields.h"
#include "model/TimelineModel.h"
#include "ui/Tempo/TempoGrid.h"
#include "ui/Tempo/TempoJson.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QUuid>

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <map>
#include <set>
#include <utility>

namespace {
// Match Math.round at the QML gesture boundary, including negative half steps.
double roundGestureValue(double value) noexcept {
    const double lower = std::floor(value);
    return value - lower < 0.5 ? lower : lower + 1;
}

bool registerNotePatches() noexcept {
    for (const auto* key : {"midi.moveNotes", "midi.resizeNotes", "midi.setNoteVelocities", "midi.addNotes", "midi.removeNotes", "midi.patchNotes"}) {
        const QString name(key);
        nt::app::registerEdit(name, nt::app::TypedEdit(
            [name](const nt::schema::Root& before, const QJsonObject& payload) {
                return nt::midi::patchTypedNotes(name, before, payload);
            }));
    }
    return true;
}
const bool patchesRegistered = registerNotePatches();
const bool setNotesRegistered = nt::app::registerEdit("midi.setNotes", nt::app::TypedEdit(&nt::midi::setTypedClipNotes));
const bool setControllersRegistered = nt::app::registerEdit("midi.setControllers", nt::app::TypedEdit(&nt::midi::setTypedClipControllers));
const bool setEventsRegistered = nt::app::registerEdit("midi.setEvents", nt::app::TypedEdit(&nt::midi::setTypedClipEvents));

bool noteOnlyCoreFieldsDiffer(const nt::schema::MidiNote& a, const nt::schema::MidiNote& b) {
    return a.id == b.id &&
           a.muted() == b.muted() &&
           a.channel() == b.channel() &&
           a.releaseVelocity() == b.releaseVelocity() &&
           a.expression() == b.expression() &&
           a.extras == b.extras &&
           a.omittedFields_ == b.omittedFields_;
}
}  // namespace

void PianoRollController::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) {
        return;
    }
    if (m_timeline) {
        disconnect(m_timeline, nullptr, this, nullptr);
    }
    cancelNoteDrag(); cancelTool();
    m_timeline = timeline;
    m_reloadInputs = {};
    m_previousNotes = {};
    m_hasPreviousNotes = false;
    m_noteOnsetsValid = false;
    if (m_timeline) {
        connect(m_timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            const auto* clip = m_timeline->findSchemaClip(m_clipId);
            const bool trackChanged = clip && changes.trackChanged(clip->trackId);
            const bool tempoChanged = changes.documentFields.contains("tempo");
            if (!changes.clipChanged(m_clipId) && !trackChanged && !tempoChanged) { return; }
            cancelNoteDrag();
            cancelTool();
            const auto fields = changes.clips.value(m_clipId);
            if (!changes.fullReplacement && !changes.clipsStructural && !trackChanged && !tempoChanged &&
                fields.size() == 1 && fields.contains(QStringLiteral("notes")) &&
                applyNotesOnlyChange(changes)) {
                return;
            }
            reload();
        });
        connect(m_timeline, &TimelineModel::readOnlyChanged, this, [this] { cancelNoteDrag(); emit clipChanged(); });
    }
    emit timelineChanged();
    reload();
}

void PianoRollController::setClipId(const QString& clipId) {
    if (m_clipId == clipId) {
        return;
    }
    cancelNoteDrag(); cancelTool();
    m_clipId = clipId;
    m_reloadInputs = {};
    m_previousNotes = {};
    m_hasPreviousNotes = false;
    m_noteOnsetsValid = false;
    emit clipIdChanged();
    reload();
}

bool PianoRollController::applyNotesOnlyChange(const ChangeSet& changes) {
    if (!m_valid || !m_timeline || m_clipId.isEmpty() || !m_hasPreviousNotes) { return false; }
    const auto* clip = m_timeline->findSchemaClip(m_clipId);
    if (!clip || !clip->has(nt::schema::TimelineClip::Field::MediaType) || clip->mediaType != nt::schema::TimelineClipMediaType::Midi) { return false; }
    static const nt::schema::List<nt::schema::MidiNote> empty;
    const auto& nextNotes = clip->notes ? *clip->notes : empty;
    if (nextNotes.identity() == m_previousNotes.identity()) { return true; }
    const auto rangesIt = changes.noteRanges.constFind(m_clipId);
    if (rangesIt == changes.noteRanges.cend() || rangesIt->isEmpty()) { return false; }
    const auto& oldNotes = m_previousNotes;
    const auto& newNotes = nextNotes;
    const std::size_t oldSize = oldNotes.size();
    const std::size_t newSize = newNotes.size();
    const std::size_t maxSize = std::max(oldSize, newSize);

    QStringList patchedIds;
    bool incrementalNotes = oldSize == newSize;
    for (const auto& [first, last] : *rangesIt) {
        if (first < 0 || last < first || static_cast<std::size_t>(last) >= maxSize) { return false; }
        if (!incrementalNotes) { continue; }
        for (qsizetype i = first; i <= last; ++i) {
            const auto idx = static_cast<std::size_t>(i);
            const auto& oldNote = oldNotes[idx];
            const auto& newNote = newNotes[idx];
            if (oldNote == newNote) { continue; }
            if (newNote.id.isEmpty() || !noteOnlyCoreFieldsDiffer(oldNote, newNote)) {
                incrementalNotes = false;
                break;
            }
            patchedIds.append(newNote.id);
        }
    }

    if (!incrementalNotes) {
        for (const auto& [first, last] : *rangesIt) {
            const std::size_t endOld = std::min(oldSize, static_cast<std::size_t>(last) + 1);
            for (std::size_t i = static_cast<std::size_t>(first); i < endOld; ++i) {
                const auto it = m_noteIndex.find(oldNotes[i].id);
                if (it != m_noteIndex.end() && *it == i) { m_noteIndex.erase(it); }
            }
        }
        for (const auto& [first, last] : *rangesIt) {
            const std::size_t endNew = std::min(newSize, static_cast<std::size_t>(last) + 1);
            for (std::size_t i = static_cast<std::size_t>(first); i < endNew; ++i) {
                m_noteIndex.insert(newNotes[i].id, i);
            }
        }
    }

    ++m_noteRevision;
    m_previousNotes = nextNotes;
    m_hasPreviousNotes = true;
    m_notesValid = false;
    m_noteOnsetsValid = false;

    const auto summary = computeNoteSummary();
    if (summary != m_noteSummary) {
        m_noteSummary = summary;
        emit noteSummaryChanged();
    }
    const TimelineModel::Measurement measurement(*m_timeline, "note_notifications");
    if (incrementalNotes) { emit notesPatched(patchedIds); }
    else { emit notesReset(); }
    emit notesChanged();
    return true;
}

bool PianoRollController::editable() const {
    return m_valid && !m_locked && m_timeline && !m_timeline->readOnly();
}

int PianoRollController::maxNotes() const { return nt::midi::MAX_NOTES_PER_CLIP; }

void PianoRollController::reload() {
    const nt::Clip* clip = m_timeline && !m_clipId.isEmpty() ? m_timeline->findClip(m_clipId) : nullptr;
    const auto* schemaClip = m_timeline && !m_clipId.isEmpty() ? m_timeline->findSchemaClip(m_clipId) : nullptr;
    // Notes are tracked directly via persistent `List<MidiNote>` identity rather than QJsonArray,
    // so the clip JSON leaves them out and an edit encodes no note.
    QJsonObject raw;
    if (clip) {
        auto header = clip->node.get();
        header.notes.reset();
        raw = header.toJson();  // json-boundary: the reload inputs compare the clip as JSON
        raw.remove(QStringLiteral("notes"));
    }
    // resolveTempo reads only the tempo of the document.
    const QJsonObject document = m_timeline
        ? QJsonObject{{QStringLiteral("tempo"), nt::doc::tempoJson(m_timeline->timeline().document())}}  // json-boundary: resolveTempo takes the document JSON
        : QJsonObject{};
    QJsonObject trackData;
    if (schemaClip) {
        if (const auto* track = m_timeline->findSchemaTrack(schemaClip->trackId)) {
            trackData = QJsonObject{
                {QStringLiteral("name"), track->name},
                {QStringLiteral("color"), track->extras.value(u"color")},
                {QStringLiteral("locked"), track->has(nt::schema::TimelineTrack::Field::Locked) && track->locked}};
        }
    }
    const QJsonObject inputs{{QStringLiteral("clip"), raw}, {QStringLiteral("track"), trackData},
                             {QStringLiteral("tempo"), nt::tempo::json::resolveTempo(document)}};

    static const nt::schema::List<nt::schema::MidiNote> emptyNotes;
    const auto& nextNotes = (schemaClip && schemaClip->notes) ? *schemaClip->notes : emptyNotes;
    const bool notesDiffer = !m_hasPreviousNotes
        ? !nextNotes.empty()
        : (nextNotes.identity() != m_previousNotes.identity() && nextNotes != m_previousNotes);

    if (inputs == m_reloadInputs && !notesDiffer) {
        return;
    }

    auto previousMetadata = m_reloadInputs.value("clip").toObject();
    auto metadata = raw;
    previousMetadata.remove("controllers");
    metadata.remove("controllers");
    for (const auto* field : {"startMs", "inPointMs", "durationMs"}) {
        previousMetadata.remove(QLatin1String(field)); metadata.remove(QLatin1String(field));
    }
    const double oldStart = m_startMs, oldFrom = windowFromTick(), oldTo = windowToTick();
    const double oldInPoint = m_inPointMs, oldDuration = m_durationMs;
    const double oldBpm = m_bpm, oldOffset = m_offsetMs, oldBeats = m_beatsPerBar, oldUnit = m_beatUnit;
    const bool metadataDiffer = previousMetadata != metadata ||
        inputs.value("track") != m_reloadInputs.value("track") || inputs.value("tempo") != m_reloadInputs.value("tempo");
    m_reloadInputs = inputs;
    const auto controllerData = raw.value(u"controllers").toArray();
    const bool controllersDiffer = controllerData != m_controllerData;
    m_valid = schemaClip && schemaClip->has(nt::schema::TimelineClip::Field::MediaType) &&
              schemaClip->mediaType == nt::schema::TimelineClipMediaType::Midi;
    m_regionParams.clear();
    for (const auto* key : {"transpose", "velocityOffset", "quantize"}) {
        if (raw.contains(QLatin1String(key))) { m_regionParams.insert(QLatin1String(key), raw.value(QLatin1String(key)).toVariant()); }
    }
    m_clipName = schemaClip ? schemaClip->name() : QString();
    QStringList patchedIds;
    bool incrementalNotes = notesDiffer && m_hasPreviousNotes && nextNotes.size() == m_previousNotes.size();
    if (incrementalNotes) {
        for (std::size_t i = 0; i < nextNotes.size(); ++i) {
            if (nextNotes[i] == m_previousNotes[i]) { continue; }
            if (nextNotes[i].id.isEmpty() || !noteOnlyCoreFieldsDiffer(m_previousNotes[i], nextNotes[i])) {
                incrementalNotes = false;
                break;
            }
            patchedIds.append(nextNotes[i].id);
        }
    }
    if (notesDiffer) {
        ++m_noteRevision;
        m_notesValid = false;
        m_noteOnsetsValid = false;
        if (!incrementalNotes) {
            m_noteIndex.clear();
            for (std::size_t i = 0; i < nextNotes.size(); ++i) {
                m_noteIndex.insert(nextNotes[i].id, i);
            }
        }
    } else if (!m_hasPreviousNotes) {
        m_noteIndex.clear();
    }
    m_previousNotes = nextNotes;
    m_hasPreviousNotes = (schemaClip != nullptr);
    if (controllersDiffer) {
        m_controllerData = controllerData;
        m_controllers = controllerData.toVariantList();
    }
    m_startMs = schemaClip ? schemaClip->startMs : 0.0;
    m_inPointMs = schemaClip ? schemaClip->inPointMs.value_or(0.0) : 0.0;
    m_durationMs = schemaClip ? schemaClip->durationMs : 0.0;
    m_locked = schemaClip && schemaClip->has(nt::schema::TimelineClip::Field::Locked) && schemaClip->locked;
    m_clipColor = schemaClip
        ? schemaClip->labelColor().value_or(schemaClip->extras.value(u"color").toString())
        : QString();
    m_trackColor.clear();
    m_trackName.clear();
    m_keyTonic.clear();
    if (m_valid) {
        m_locked = m_locked || trackData.value(u"locked").toBool();
        m_trackName = trackData.value(u"name").toString();
        m_trackColor = trackData.value(u"color").toString();
        const auto& timelineDocument = m_timeline->timeline().document();
        if (timelineDocument.tempo()) {
            const auto& tempoNode = timelineDocument.tempo()->get();
            m_keyTonic = tempoNode.key ? tempoNode.key->get().tonicOr()
                                       : tempoNode.extras.value(u"key").toObject().value(u"tonic").toString();
        } else {
            m_keyTonic = timelineDocument.extras.value(u"tempo").toObject().value(u"key").toObject().value(u"tonic").toString();
        }
    }
    const auto tempo = nt::tempo::json::tempo(nt::tempo::json::resolveTempo(document));
    m_bpm = std::isfinite(tempo.bpm) && tempo.bpm > 0 ? tempo.bpm : 120;
    m_offsetMs = std::isfinite(tempo.offsetMs) ? tempo.offsetMs : 0;
    m_beatsPerBar = std::isfinite(tempo.beatsPerBar) && tempo.beatsPerBar > 0 ? tempo.beatsPerBar : 4;
    m_beatUnit = std::isfinite(tempo.beatUnit) && tempo.beatUnit > 0 ? tempo.beatUnit : 4;
    const bool windowDiffer = windowFromTick() != oldFrom || windowToTick() != oldTo;
    if (notesDiffer || metadataDiffer || (nextNotes.empty() && windowDiffer)) {
        const auto summary = computeNoteSummary();
        if (summary != m_noteSummary) {
            m_noteSummary = summary;
            emit noteSummaryChanged();
        }
    }
    if (notesDiffer) {
        m_noteOnsetsValid = false;
        if (m_timeline) {
            const TimelineModel::Measurement measurement(*m_timeline, "note_notifications");
            if (incrementalNotes) { emit notesPatched(patchedIds); }
            else { emit notesReset(); }
            emit notesChanged();
        } else { emit notesReset(); emit notesChanged(); }
    }
    if (controllersDiffer) {
        emit controllersChanged();
    }
    if (m_startMs != oldStart) { emit positionChanged(); }
    if (m_bpm != oldBpm || m_offsetMs != oldOffset || m_beatsPerBar != oldBeats || m_beatUnit != oldUnit) { emit tempoChanged(); }
    if (m_inPointMs != oldInPoint || m_durationMs != oldDuration || windowFromTick() != oldFrom || windowToTick() != oldTo) { emit windowChanged(); }
    if (metadataDiffer) { emit clipChanged(); }
}

QVariantList PianoRollController::notes() const {
    if (!m_notesValid) {
        QJsonArray arr;
        const auto& list = typedNotes();
        for (const auto& n : list) { arr.append(n.toJson()); }
        if (m_timeline) {
            const TimelineModel::Measurement measurement(*m_timeline, "note_codec");
            m_timeline->crossing("PianoRoll.reloadNotes", [&arr] { return arr; });
            m_notes = arr.toVariantList();
        } else { m_notes = arr.toVariantList(); }
        m_notesValid = true;
    }
    return m_notes;
}

double PianoRollController::msToTicks(double ms) const { return ms * m_bpm * nt::tempo::MIDI_PPQ / 60000.0; }

double PianoRollController::tickToTimelineMs(double tick) const {
    return m_startMs + nt::tempo::ticksToMs(tick, m_bpm) - m_inPointMs;
}

double PianoRollController::timelineMsToTick(double ms) const { return msToTicks(ms - m_startMs + m_inPointMs); }

double PianoRollController::gridStepTicks(const QString& division) const {
    const nt::tempo::Tempo tempo{m_bpm, m_offsetMs, m_beatsPerBar, m_beatUnit};
    if (division == u"bar") {
        return msToTicks(nt::tempo::barDurationMs(tempo));
    }
    if (division == u"beat") {
        return msToTicks(nt::tempo::beatDurationMs(tempo));
    }
    return nt::tempo::divisionToTicks(division.toStdString());
}

QVariantList PianoRollController::gridTicks(const QString& division, double fromTick, double toTick) const {
    nt::tempo::GridSpec spec;
    spec.tempo = {m_bpm, m_offsetMs, m_beatsPerBar, m_beatUnit};
    spec.division = division.toStdString();
    spec.fromMs = std::max(0.0, tickToTimelineMs(fromTick));
    spec.toMs = tickToTimelineMs(toTick);
    QVariantList result;
    if (!(spec.toMs > spec.fromMs)) {
        return result;
    }
    for (const double ms : nt::tempo::visibleTempoGrid(spec)) {
        result.append(timelineMsToTick(ms));
    }
    return result;
}

bool PianoRollController::setNotes(const QVariantList& notes) {
    if (!editable()) {
        return false;
    }
    const auto jsonNotes = QJsonArray::fromVariantList(notes);
    m_timeline->crossing("PianoRoll.setNotes", [&jsonNotes] { return jsonNotes; });
    return m_timeline->applyEdit(QStringLiteral("midi.setNotes"),
                                 QJsonObject{{"clipId", m_clipId}, {"notes", jsonNotes}}) != 0;
}

bool PianoRollController::setControllers(const QVariantList& controllers) {
    if (!editable()) {
        return false;
    }
    return m_timeline->applyEdit(QStringLiteral("midi.setControllers"),
                                 QJsonObject{{"clipId", m_clipId},
                                             {"controllers", QJsonArray::fromVariantList(controllers)}}) != 0;
}

bool PianoRollController::setEvents(const QVariantList& notes, const QVariantList& controllers) {
    if (!editable()) {
        return false;
    }
    return m_timeline->applyEdit(QStringLiteral("midi.setEvents"),
                                 QJsonObject{{"clipId", m_clipId}, {"notes", QJsonArray::fromVariantList(notes)},
                                             {"controllers", QJsonArray::fromVariantList(controllers)}}) != 0;
}

QString PianoRollController::newNoteId() const { return QUuid::createUuid().toString(QUuid::Id128); }


bool PianoRollController::beginNoteDrag(const QStringList& ids, const QString& kind) {
    cancelNoteDrag();
    if (!editable() || (kind != "move" && kind != "resize" && kind != "velocity" && kind != "duplicate")) { return false; }
    const QSet<QString> selected(ids.begin(), ids.end());
    const auto& list = typedNotes();
    if (list.empty()) { return false; }
    for (std::size_t i = 0; i < list.size(); ++i) {
        const auto& note = list[i];
        if (selected.contains(note.id)) {
            m_dragNotes.push_back({note.id, static_cast<int>(i), static_cast<double>(note.startTick),
                static_cast<double>(note.durationTick), static_cast<int>(note.pitch), static_cast<int>(note.velocity)});
        }
    }
    if (m_dragNotes.empty() || m_dragNotes.size() != static_cast<std::size_t>(selected.size())) { m_dragNotes.clear(); return false; }
    if (kind == "duplicate") {
        if (list.size() + m_dragNotes.size() > static_cast<std::size_t>(maxNotes())) { m_dragNotes.clear(); return false; }
        for (auto& note : m_dragNotes) { note.id = newNoteId(); }
    }
    for (std::size_t i = 0; i < m_dragNotes.size(); ++i) { m_dragIndex.insert(m_dragNotes[i].id, i); }
    m_dragKind = kind;
    emit noteDragChanged();
    return true;
}

void PianoRollController::updateNoteDrag(double ticks, double pitch, double minimum, const QList<int>& rows, const QList<int>& scale) {
    if (!noteDragActive() || !std::isfinite(ticks) || !std::isfinite(pitch) || !std::isfinite(minimum)) { return; }
    m_dragRows = rows;
    m_dragScale = scale;
    m_dragTicks = roundGestureValue(ticks);
    m_dragPitch = std::clamp(roundGestureValue(pitch), -127.0, 127.0);
    m_dragMinimum = std::max(1.0, roundGestureValue(minimum));
    if (m_dragKind == "velocity") {
        for (const auto& note : m_dragNotes) {
            m_dragTicks = std::clamp(m_dragTicks, 1.0 - note.velocity, 127.0 - note.velocity);
        }
    }
    if (m_dragKind == "move" || m_dragKind == "duplicate") {
        for (const auto& note : m_dragNotes) {
            m_dragTicks = std::max(m_dragTicks, -note.start);
            if (rows.isEmpty()) { m_dragPitch = std::clamp(m_dragPitch, -static_cast<double>(note.pitch), 127.0 - note.pitch); }
            else {
                const auto row = rows.indexOf(note.pitch);
                if (row >= 0) { m_dragPitch = std::clamp(m_dragPitch, -static_cast<double>(row), static_cast<double>(rows.size() - 1 - row)); }
            }
        }
    }
    emit noteDragChanged();
}

QJsonArray PianoRollController::dragPatch() const {
    QJsonArray patch;
    const auto& list = typedNotes();
    for (const auto& note : m_dragNotes) {
        const auto preview = previewNote(note.id);
        QJsonObject value = (m_dragKind == "duplicate" && note.row >= 0 && static_cast<std::size_t>(note.row) < list.size())
            ? list[static_cast<std::size_t>(note.row)].toJson()
            : QJsonObject{};
        value.insert("id", note.id);
        if (m_dragKind == "move" || m_dragKind == "duplicate") {
            value.insert("startTick", note.start + m_dragTicks);
            value.insert("pitch", preview.pitch);
        } else if (m_dragKind == "resize") {
            value.insert("durationTick", std::max(m_dragMinimum, note.duration + m_dragTicks));
        } else if (m_dragKind == "velocity") {
            value.insert("velocity", std::clamp(note.velocity + m_dragTicks, 1.0, 127.0));
        }
        patch.append(value);
    }
    return patch;
}

QStringList PianoRollController::noteDragIds() const {
    QStringList ids;
    for (const auto& note : m_dragNotes) { ids.append(note.id); }
    return ids;
}

int PianoRollController::noteDragRow(const QString& id) const {
    const auto found = m_dragIndex.constFind(id);
    return found == m_dragIndex.cend() ? -1 : m_dragNotes[*found].row;
}

NoteDragValue PianoRollController::previewNote(const QString& id) const {
    const auto found = m_dragIndex.constFind(id);
    if (found == m_dragIndex.cend()) {
        const auto& list = typedNotes();
        const auto row = m_noteIndex.constFind(id);
        if (row == m_noteIndex.cend() || *row >= list.size()) { return {}; }
        const auto& note = list[*row];
        return {static_cast<double>(note.startTick), static_cast<double>(note.durationTick),
                static_cast<int>(note.pitch), static_cast<int>(note.velocity)};
    }
    const auto& note = m_dragNotes[*found];
    int pitch = note.pitch;
    if (m_dragKind == "move" || m_dragKind == "duplicate") {
        if (m_dragRows.isEmpty()) { pitch += static_cast<int>(m_dragPitch); }
        else {
            const auto index = m_dragRows.indexOf(note.pitch);
            if (index >= 0) { pitch = m_dragRows.at(std::clamp(index + static_cast<qsizetype>(m_dragPitch), qsizetype{0}, m_dragRows.size() - 1)); }
        }
        if (!m_dragScale.isEmpty()) {
            int distance = 128;
            const int target = pitch;
            for (const int candidate : m_dragScale) {
                if (candidate < 0 || candidate > 127) { continue; }
                const int next = std::abs(candidate - target);
                if (next < distance || (next == distance && candidate < pitch)) { distance = next; pitch = candidate; }
            }
        }
    }
    return {note.start + ((m_dragKind == "move" || m_dragKind == "duplicate") ? m_dragTicks : 0),
        m_dragKind == "resize" ? std::max(m_dragMinimum, note.duration + m_dragTicks) : note.duration,
        pitch,
        m_dragKind == "velocity" ? static_cast<int>(std::clamp(note.velocity + m_dragTicks, 1.0, 127.0)) : note.velocity};
}

bool PianoRollController::commitNoteDrag(bool noOverlap) {
    if (!noteDragActive() || !editable()) { cancelNoteDrag(); return false; }
    auto patch = dragPatch();
    if (noOverlap && m_dragKind != "velocity") {
        const auto& list = typedNotes();
        QHash<QString, QJsonObject> state;
        QSet<QString> moved, removed;
        for (const auto& note : list) { state.insert(note.id, note.toJson()); }
        for (const auto& value : patch) {
            const auto fields = value.toObject();
            const auto id = fields.value("id").toString();
            moved.insert(id);
            auto& note = state[id];
            for (auto it = fields.begin(); it != fields.end(); ++it) { note.insert(it.key(), it.value()); }
        }
        QHash<int, QStringList> untouched;
        for (const auto& note : list) {
            if (!moved.contains(note.id)) { untouched[static_cast<int>(note.pitch) * 16 + static_cast<int>(note.channel().value_or(0))].append(note.id); }
        }
        for (const auto& dragged : m_dragNotes) {
            const auto current = state.value(dragged.id);
            const auto candidates = untouched.value(current.value("pitch").toInt() * 16 + current.value("channel").toInt());
            for (const auto& otherId : candidates) {
                if (removed.contains(otherId)) { continue; }
                auto& a = state[dragged.id];
                auto& b = state[otherId];
                if (a.value("pitch") != b.value("pitch") || a.value("channel").toInt() != b.value("channel").toInt()) { continue; }
                const double startA = a.value("startTick").toDouble(), startB = b.value("startTick").toDouble();
                if (!(startB < startA + a.value("durationTick").toDouble() && startA < startB + b.value("durationTick").toDouble())) { continue; }
                if (startB < startA) { b.insert("durationTick", startA - startB); }
                else if (startB > startA) { a.insert("durationTick", startB - startA); }
                else { removed.insert(otherId); }
            }
        }
        patch = {};
        QJsonArray deletions;
        for (const auto& note : list) {
            if (removed.contains(note.id)) { deletions.append(note.id); }
            else if (state.value(note.id) != note.toJson()) { patch.append(state.value(note.id)); }
        }
        if (m_dragKind == "duplicate") {
            QJsonArray additions;
            for (const auto& note : m_dragNotes) { additions.append(state.value(note.id)); }
            cancelNoteDrag();
            return applyPatch("midi.patchNotes", {{"notes", patch}, {"noteIds", deletions}, {"addedNotes", additions}});
        }
        cancelNoteDrag();
        return m_timeline->applyEdit("midi.patchNotes", {{"clipId", m_clipId}, {"notes", patch}, {"noteIds", deletions}}) != 0;
    }
    const auto name = m_dragKind == "duplicate" ? "midi.addNotes" : m_dragKind == "move" ? "midi.moveNotes" : m_dragKind == "resize" ? "midi.resizeNotes" : "midi.setNoteVelocities";
    cancelNoteDrag();
    return m_timeline->applyEdit(QString::fromLatin1(name), {{"clipId", m_clipId}, {"notes", patch}}) != 0;
}

void PianoRollController::cancelNoteDrag() {
    if (!noteDragActive()) { return; }
    m_dragKind.clear();
    m_dragNotes.clear();
    m_dragIndex.clear();
    m_dragTicks = m_dragPitch = 0;
    m_dragMinimum = 1;
    m_dragRows.clear();
    m_dragScale.clear();
    emit noteDragChanged();
}


bool PianoRollController::patchNotes(const QVariantList& values) {
    if (!editable()) { return false; }
    const auto next = QJsonArray::fromVariantList(values);
    m_timeline->crossing("PianoRoll.patchNotes", [&next] { return next; });
    const auto& list = typedNotes();
    QHash<QString, QJsonObject> previous;
    for (const auto& note : list) {
        previous.insert(note.id, note.toJson());
    }
    QStringList requestedIds, patchOrder;
    QSet<QString> uniqueIds;
    for (const auto& value : next) {
        const auto id = value.toObject().value("id").toString();
        if (id.isEmpty() || uniqueIds.contains(id)) { return setNotes(values); }
        uniqueIds.insert(id);
        requestedIds.append(id);
    }
    for (const auto& note : list) {
        if (uniqueIds.contains(note.id)) { patchOrder.append(note.id); }
    }
    for (const auto& id : requestedIds) {
        if (!previous.contains(id)) { return setNotes(values); }
    }
    if (patchOrder != requestedIds) { return setNotes(values); }
    QJsonArray patches, removed;
    for (const auto& value : next) {
        const auto note = value.toObject();
        const auto id = note.value("id").toString();
        if (note != previous.take(id)) { patches.append(note); }
    }
    for (auto it = previous.cbegin(); it != previous.cend(); ++it) { removed.append(it.key()); }
    return m_timeline->applyEdit("midi.patchNotes", {{"clipId", m_clipId}, {"notes", patches}, {"noteIds", removed}}) != 0;
}

const nt::schema::List<nt::schema::MidiNote>& PianoRollController::typedNotes() const {
    const auto* clip = m_timeline ? m_timeline->findSchemaClip(m_clipId) : nullptr;
    // The empty value is immutable and has no thread-affine resources.
    static const nt::schema::List<nt::schema::MidiNote> empty;
    return clip && clip->notes ? *clip->notes : empty;
}

TimelineModel* PianoRollController::timeline() const { return m_timeline; }

nt::schema::List<nt::schema::MidiNote> PianoRollController::noteStorage() const {
    return typedNotes();
}

PianoRollNote PianoRollController::noteAtRow(int row) const {
    const auto& notes = typedNotes();
    if (row < 0 || static_cast<std::size_t>(row) >= notes.size()) { return {}; }
    return noteById(notes[static_cast<std::size_t>(row)].id);
}
PianoRollNote PianoRollController::noteById(const QString& id) const {
    const auto* note = shownNote(id);
    if (!note) { return {}; }
    return {note->id,
            static_cast<int>(note->pitch),
            static_cast<int>(note->velocity),
            static_cast<double>(note->startTick),
            static_cast<double>(note->durationTick),
            note->muted().value_or(false),
            static_cast<int>(note->channelOr(0)),
            static_cast<int>(note->releaseVelocityOr(0))};
}
int PianoRollController::expressionPointCount(const QString& id, const QString& key) const {
    const auto* note = shownNote(id);
    if (!note) { return 0; }
    const auto expr = note->toJson().value(QStringLiteral("expression")).toObject();
    return static_cast<int>(expr.value(key).toArray().size());
}
QJsonArray PianoRollController::selectedNotesArray(const QStringList& ids) const {
    QJsonArray result;
    std::vector<std::pair<int, QString>> rows;
    rows.reserve(static_cast<std::size_t>(ids.size()));
    for (const auto& id : ids) {
        const auto row = m_noteIndex.constFind(id);
        rows.emplace_back(row == m_noteIndex.cend() ? maxNotes() : static_cast<int>(*row), id);
    }
    std::stable_sort(rows.begin(), rows.end());
    for (const auto& [row, id] : rows) {
        if (const auto* note = shownNote(id)) { result.append(note->toJson()); }
    }
    return result;
}
QString PianoRollController::selectedNotesJson(const QStringList& ids) const {
    return QString::fromUtf8(QJsonDocument(selectedNotesArray(ids)).toJson(QJsonDocument::Compact));
}
PianoRollNoteSummary PianoRollController::computeNoteSummary() const {
    const auto& notes = typedNotes();
    int low = notes.empty() ? 48 : 127, high = notes.empty() ? 72 : 0;
    double from = notes.empty() ? windowFromTick() : std::numeric_limits<double>::infinity();
    double to = notes.empty() ? windowToTick() : 0;
    std::array<bool, 128> seen{};
    QSet<int> extra;
    for (const auto& note : notes) {
        const int pitch = static_cast<int>(note.pitch);
        const double start = static_cast<double>(note.startTick);
        const double dur = static_cast<double>(note.durationTick);
        low = std::min(low, pitch); high = std::max(high, pitch);
        from = std::min(from, start); to = std::max(to, start + dur);
        if (pitch >= 0 && pitch < 128) { seen[static_cast<std::size_t>(pitch)] = true; }
        else { extra.insert(pitch); }
    }
    QList<int> rows;
    rows.reserve(128);
    for (int p = 127; p >= 0; --p) {
        if (seen[static_cast<std::size_t>(p)]) { rows.append(p); }
    }
    if (!extra.isEmpty()) {
        for (const int p : std::as_const(extra)) { rows.append(p); }
        std::sort(rows.begin(), rows.end(), std::greater<int>());
    }
    return {low, high, from, to, std::move(rows)};
}
QStringList PianoRollController::selectNotes(const QString& action, const QStringList& ids, double tick) const {
    const QSet<QString> chosen(ids.begin(), ids.end());
    if (action == "keep") {
        QStringList result;
        for (const auto& id : ids) { if (m_noteIndex.contains(id)) { result.append(id); } }
        return result;
    }
    QSet<int> pitches;
    bool any = false;
    for (const auto& note : typedNotes()) {
        if (!chosen.contains(note.id)) { continue; }
        const double st = static_cast<double>(note.startTick);
        tick = any ? std::min(tick, st) : st;
        any = true; pitches.insert(static_cast<int>(note.pitch));
    }
    QStringList result;
    for (const auto& note : typedNotes()) {
        if (action == "all" || (action == "following" && static_cast<double>(note.startTick) >= tick) ||
            (action == "samePitch" && pitches.contains(static_cast<int>(note.pitch))) ||
            (action == "pitch" && static_cast<int>(note.pitch) == static_cast<int>(tick)) ||
            (action == "muted" && note.muted().value_or(false)) ||
            (action == "invert" && !chosen.contains(note.id)) || (action == "keep" && chosen.contains(note.id))) { result.append(note.id); }
    }
    return result;
}
bool PianoRollController::applyPatch(const QString& name, QJsonObject payload) {
    if (!editable()) { return false; }
    payload.insert("clipId", m_clipId);
    m_timeline->crossing("PianoRoll.notePatch", [&payload] { return payload; });
    return m_timeline->applyEdit(name, payload) != 0;
}
bool PianoRollController::removeNotes(const QStringList& ids) {
    return applyPatch("midi.removeNotes", {{"noteIds", QJsonArray::fromStringList(ids)}});
}
bool PianoRollController::patchSelection(const QVariantList& values, const QStringList& replacedIds) {
    QSet<QString> remaining(replacedIds.begin(), replacedIds.end());
    QJsonArray updates, additions;
    const auto& list = typedNotes();
    for (const auto& value : values) {
        const auto note = QJsonObject::fromVariantMap(value.toMap());
        const auto id = note.value("id").toString();
        remaining.remove(id);
        const auto row = m_noteIndex.constFind(id);
        if (row == m_noteIndex.cend()) { additions.append(note); }
        else if (*row < list.size() && note != list[*row].toJson()) { updates.append(note); }
    }
    if (updates.isEmpty() && remaining.isEmpty()) { return applyPatch("midi.addNotes", {{"notes", additions}}); }
    return applyPatch("midi.patchNotes", {{"notes", updates}, {"addedNotes", additions},
        {"noteIds", QJsonArray::fromStringList(QStringList(remaining.begin(), remaining.end()))}});
}
bool PianoRollController::moveSelection(const QStringList& ids, double deltaTick, double deltaPitch) {
    if (!editable() || ids.isEmpty()) { return false; }
    // The edit runs inside applyEdit and reads the row index of the current notes as a hint.
    const auto& rows = m_noteIndex;
    const auto clipId = m_clipId;
    return m_timeline->applyEdit(QStringLiteral("midi.moveNotes"), QJsonObject{{"clipId", clipId}},
        nt::app::Edit([&rows, &clipId, &ids, deltaTick, deltaPitch](const nt::schema::Root& root, const QJsonObject&) {
            return nt::midi::moveTypedNotes(root, clipId, ids, deltaTick, deltaPitch, &rows);
        })) != 0;
}
bool PianoRollController::resizeSelection(const QStringList& ids, double deltaTick, double minTick) {
    if (!editable() || ids.isEmpty()) { return false; }
    const auto& rows = m_noteIndex;
    const auto clipId = m_clipId;
    return m_timeline->applyEdit(QStringLiteral("midi.resizeNotes"), QJsonObject{{"clipId", clipId}},
        nt::app::Edit([&rows, &clipId, &ids, deltaTick, minTick](const nt::schema::Root& root, const QJsonObject&) {
            return nt::midi::resizeTypedNotes(root, clipId, ids, deltaTick, minTick, &rows);
        })) != 0;
}
const nt::schema::MidiNote* PianoRollController::shownNote(const QString& id) const {
    for (const auto& note : m_toolNotes) { if (note.id == id) { return &note; } }
    if (m_toolRemoved.contains(id)) { return nullptr; }
    const auto row = m_noteIndex.constFind(id);
    const auto& notes = typedNotes();
    return row == m_noteIndex.cend() || *row >= notes.size() ? nullptr : &notes[*row];
}
NoteSelectionSummary PianoRollController::selectionSummary(const QStringList& ids) const {
    // The order of selectedNotes(): clip rows first, notes without a row after them.
    std::vector<std::pair<int, const nt::schema::MidiNote*>> rows;
    rows.reserve(static_cast<std::size_t>(ids.size()));
    for (const auto& id : ids) {
        const auto* note = shownNote(id);
        if (!note) { continue; }
        const auto row = m_noteIndex.constFind(id);
        rows.emplace_back(row == m_noteIndex.cend() ? maxNotes() : static_cast<int>(*row), note);
    }
    std::stable_sort(rows.begin(), rows.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    const nt::schema::MidiNote* first = nullptr;
    int64_t channel = 0, release = 0;
    bool channelMixed = false, releaseMixed = false;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const auto& note = *rows[i].second;
        if (i == 0) { channel = note.channelOr(0); release = note.releaseVelocityOr(0); }
        channelMixed = channelMixed || note.channelOr(0) != channel;
        releaseMixed = releaseMixed || note.releaseVelocityOr(0) != release;
        if (!first || note.startTick < first->startTick) { first = &note; }
    }
    return {static_cast<int>(rows.size()),
            {channelMixed, static_cast<int>(channel)},
            {releaseMixed, static_cast<int>(release)},
            first ? static_cast<int>(first->velocity) : 100,
            first ? static_cast<int>(first->pitch) : -1,
            first ? static_cast<double>(first->startTick) : 0.0};
}
bool PianoRollController::beginTool(const QString& kind) {
    cancelNoteDrag(); cancelTool();
    if (!editable() || (kind != "pencil" && kind != "brush" && kind != "erase" && kind != "expression")) { return false; }
    m_toolKind = kind;
    emit toolChanged();
    return true;
}
QString PianoRollController::previewAdd(int pitch, double tick, double duration, bool unique) {
    if (!toolActive() || pitch < 0 || pitch > 127 || !std::isfinite(tick) || !std::isfinite(duration)) { return {}; }
    tick = std::max(0.0, roundGestureValue(tick)); duration = std::max(1.0, roundGestureValue(duration));
    if (unique) {
        if (!m_noteOnsetsValid) {
            m_noteOnsets.clear();
            for (const auto& note : typedNotes()) {
                m_noteOnsets.insert({static_cast<int>(note.pitch), static_cast<double>(note.startTick)});
            }
            m_noteOnsetsValid = true;
        }
        if (m_noteOnsets.contains({pitch, tick}) || m_toolOnsets.contains({pitch, tick})) { return {}; }
    }
    if (typedNotes().size() + m_toolNotes.size() >= static_cast<std::size_t>(maxNotes())) { return {}; }
    const auto id = newNoteId();
    m_toolOnsets.insert({pitch, tick});
    nt::schema::MidiNote n;
    n = n.withId(id)
         .withPitch(pitch)
         .withVelocity(100)
         .withStartTick(static_cast<int64_t>(tick))
         .withDurationTick(static_cast<int64_t>(duration));
    m_toolNotes.push_back(std::move(n));
    emit toolChanged();
    return id;
}
void PianoRollController::previewLength(const QString& id, double duration) {
    if (!std::isfinite(duration)) { return; }
    for (auto& note : m_toolNotes) {
        if (note.id != id) { continue; }
        note = note.withDurationTick(static_cast<int64_t>(std::max(1.0, roundGestureValue(duration))));
        emit toolChanged(); return;
    }
}
void PianoRollController::previewErase(const QString& id) {
    if (!toolActive() || !m_noteIndex.contains(id) || m_toolRemoved.contains(id)) { return; }
    m_toolRemoved.insert(id); emit toolChanged();
}
void PianoRollController::previewExpression(const QString& id, const QString& key, const QVariantList& points) {
    if (!toolActive() && !beginTool("expression")) { return; }
    const auto* shown = shownNote(id);
    if (!shown) { return; }
    auto raw = shown->toJson();
    auto expression = raw.value("expression").toObject();
    QJsonArray curve;
    for (const auto& value : points) {
        const auto point = value.toMap();
        curve.append(QJsonObject{{"tick", point.value("tick").toDouble()}, {"value", point.value("value").toDouble()}});
    }
    if (curve.isEmpty()) { expression.remove(key); } else { expression.insert(key, curve); }
    if (expression.isEmpty()) { raw.remove("expression"); } else { raw.insert("expression", expression); }
    m_toolNotes = {nt::schema::MidiNote::fromJson(raw)};
    emit toolChanged();
}
QStringList PianoRollController::toolHiddenIds() const {
    QStringList ids(m_toolRemoved.begin(), m_toolRemoved.end());
    for (const auto& note : m_toolNotes) { if (m_noteIndex.contains(note.id)) { ids.append(note.id); } }
    return ids;
}
bool PianoRollController::commitTool() {
    if (!toolActive()) { return false; }
    const auto kind = m_toolKind;
    QJsonArray notes;
    for (const auto& note : m_toolNotes) { notes.append(note.toJson()); }
    const auto removed = QJsonArray::fromStringList(QStringList(m_toolRemoved.begin(), m_toolRemoved.end()));
    cancelTool();
    if (kind == "erase") { return applyPatch("midi.removeNotes", {{"noteIds", removed}}); }
    return applyPatch(kind == "expression" ? "midi.patchNotes" : "midi.addNotes", {{"notes", notes}});
}
void PianoRollController::cancelTool() {
    if (!toolActive()) { return; }
    m_toolKind.clear(); m_toolNotes.clear(); m_toolRemoved.clear(); m_toolOnsets.clear(); emit toolChanged();
}

QStringList PianoRollController::splitNotes(const QStringList& ids, double tick) {
    if (!std::isfinite(tick)) { return ids; }
    tick = roundGestureValue(tick);
    QJsonArray updates, additions;
    QStringList result;
    for (const auto& value : selectedNotesArray(ids)) {
        const auto note = value.toObject();
        const auto id = note.value("id").toString();
        result.append(id);
        const double start = note.value("startTick").toDouble(), duration = note.value("durationTick").toDouble();
        if (tick <= start || tick >= start + duration) { continue; }
        auto left = note, right = note;
        const auto addedId = newNoteId();
        left.insert("durationTick", tick - start);
        right.insert("id", addedId); right.insert("startTick", tick); right.insert("durationTick", start + duration - tick);
        if (note.contains("expression")) {
            QJsonObject leftCurves, rightCurves;
            const auto curves = note.value("expression").toObject();
            for (auto it = curves.begin(); it != curves.end(); ++it) {
                const auto points = it.value().toArray();
                if (points.isEmpty()) { continue; }
                const double cut = tick - start;
                QJsonArray before, after;
                for (const auto& entry : points) {
                    auto point = entry.toObject();
                    const double at = point.value("tick").toDouble();
                    if (at < cut) { before.append(point); }
                    else { point.insert("tick", at - cut); after.append(point); }
                }
                if (!before.isEmpty()) { leftCurves.insert(it.key(), before); }
                if (!after.isEmpty()) { rightCurves.insert(it.key(), after); }
            }
            if (leftCurves.isEmpty()) { left.remove("expression"); } else { left.insert("expression", leftCurves); }
            if (rightCurves.isEmpty()) { right.remove("expression"); } else { right.insert("expression", rightCurves); }
        }
        updates.append(left); additions.append(right); result.append(addedId);
    }
    if (updates.isEmpty() || !applyPatch("midi.patchNotes", {{"notes", updates}, {"addedNotes", additions}})) { return ids; }
    return result;
}
bool PianoRollController::glueNotes(const QStringList& ids) {
    QHash<int, QJsonArray> groups;
    for (const auto& value : selectedNotesArray(ids)) {
        const auto note = value.toObject();
        groups[note.value("pitch").toInt() * 16 + note.value("channel").toInt()].append(note);
    }
    QJsonArray updates, removed;
    for (const auto& group : groups) {
        if (group.size() < 2) { continue; }
        auto first = group.first().toObject();
        double end = 0;
        for (const auto& value : group) {
            const auto note = value.toObject();
            if (note.value("startTick").toDouble() < first.value("startTick").toDouble()) { first = note; }
            end = std::max(end, note.value("startTick").toDouble() + note.value("durationTick").toDouble());
        }
        first.insert("durationTick", end - first.value("startTick").toDouble());
        updates.append(first);
        for (const auto& value : group) {
            const auto id = value.toObject().value("id").toString();
            if (id != first.value("id").toString()) { removed.append(id); }
        }
    }
    return applyPatch("midi.patchNotes", {{"notes", updates}, {"noteIds", removed}});
}
bool PianoRollController::finishNotes(const QString& action, const QStringList& ids) {
    if (action != "forceLegato" && action != "removeOverlaps" && action != "deleteDuplicates") { return false; }
    const QSet<QString> chosen(ids.begin(), ids.end());
    QJsonArray updates, removed;
    QSet<QString> seen;
    std::map<int, std::set<double>> starts;
    if (action != "deleteDuplicates") {
        for (const auto& note : typedNotes()) {
            const int key = action == "forceLegato" ? 0 : static_cast<int>(note.pitch) * 16 + static_cast<int>(note.channel().value_or(0));
            starts[key].insert(static_cast<double>(note.startTick));
        }
    }
    for (const auto& note : typedNotes()) {
        const double st = static_cast<double>(note.startTick);
        const double dur = static_cast<double>(note.durationTick);
        if (action == "deleteDuplicates") {
            const auto key = QString::number(static_cast<int>(note.pitch) * 16 + static_cast<int>(note.channel().value_or(0))) + ":" + QString::number(st, 'g', 17);
            if (chosen.contains(note.id) && seen.contains(key)) { removed.append(note.id); }
            seen.insert(key); continue;
        }
        if (!chosen.contains(note.id)) { continue; }
        const int key = action == "forceLegato" ? 0 : static_cast<int>(note.pitch) * 16 + static_cast<int>(note.channel().value_or(0));
        const auto& group = starts.at(key);
        const auto next = group.upper_bound(st);
        if (next == group.end()) { continue; }
        const double duration = *next - st;
        if (action == "removeOverlaps" && duration >= dur) { continue; }
        auto raw = note.toJson(); raw.insert("durationTick", duration); updates.append(raw);
    }
    return applyPatch("midi.patchNotes", {{"notes", updates}, {"noteIds", removed}});
}
