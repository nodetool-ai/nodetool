#include "midi/PatternOps.h"

#include "midi/PatternExpand.h"
#include "midi/StepPatternTyped.h"
#include "model/DocumentEdit.h"

#include <QCoreApplication>
#include <QThread>
#include <QSaveFile>
#include <QFileInfo>
#include <QDir>
#include <QDirIterator>
#include <QFile>
#include <QHash>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QSet>
#include <QUuid>

#include <limits>

#include <algorithm>
#include <array>
#include <cmath>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nt::midi {
using namespace Qt::Literals::StringLiterals;
namespace {

// Every op of timeline-tool-contracts.ts (SQ49-SQ55) in contract order, then
// Learn and step recording (SQ38, SQ40).
constexpr std::array<const char*, 34> kPatternOps{{
    "get_pattern",
    "create_pattern_region",
    "convert_pattern_to_midi",
    "convert_midi_to_pattern",
    "separate_pattern_rows",
    "set_pattern",
    "set_pattern_seed",
    "add_pattern_rows",
    "set_pattern_row",
    "remove_pattern_rows",
    "move_pattern_row",
    "sort_pattern_rows",
    "set_pattern_row_sort",
    "copy_pattern_row",
    "set_steps",
    "set_pattern_text",
    "clear_pattern",
    "copy_steps",
    "repeat_step",
    "rotate_pattern",
    "transpose_pattern",
    "randomize_pattern",
    "nudge_pattern_values",
    "tie_steps",
    "list_step_patterns",
    "apply_step_pattern",
    "save_step_pattern",
    "set_track_step_template",
    "create_step_pattern_folder",
    "rename_step_pattern_folder",
    "delete_step_pattern_folder",
    "move_step_pattern",
    "learn_pattern_row",
    "step_record",
}};

constexpr QLatin1StringView kPrefix("ui_timeline_");

double jsRound(double x) noexcept {
    if (!std::isfinite(x)) return x;
    const double f = std::floor(x);
    const double r = (x - f >= 0.5) ? (f + 1.0) : f;
    return r == 0.0 ? 0.0 : r;
}

std::int64_t tickInt64(double value) noexcept {
    if (!std::isfinite(value)) return 0;
    return static_cast<std::int64_t>(std::clamp(jsRound(value), -9007199254740991.0, 9007199254740991.0));
}

int clampInt(double v, int lo, int hi) noexcept {
    if (!std::isfinite(v)) return lo;
    const double r = jsRound(v);
    if (r <= static_cast<double>(lo)) return lo;
    if (r >= static_cast<double>(hi)) return hi;
    return static_cast<int>(r);
}

bool isShortResourceId(const QString& s) {
    if (s.size() != 12) return false;
    for (QChar c : s) {
        if (!((c >= u'0' && c <= u'9') || (c >= u'a' && c <= u'f'))) return false;
    }
    return true;
}

std::uint32_t seedForClipId(const QString& clipId) {
    const auto utf8 = clipId.toUtf8();
    const std::uint32_t h = rowKeyHash(std::string_view(utf8.constData(), static_cast<std::size_t>(utf8.size())));
    return h == 0u ? 1u : h;
}

double msToTicks(double ms, double bpm) noexcept {
    return (ms / (60000.0 / bpm)) * static_cast<double>(kMidiPpq);
}

template <typename Event>
schema::List<Event> uniqueBakedEventIds(const schema::List<Event>& events) {
    std::vector<Event> result;
    result.reserve(events.size());
    QSet<QString> ids;
    QHash<QString, int> nextSuffix;
    for (auto event : events) {
        const auto original = event.idOr();
        if (!original.isEmpty()) {
            auto id = original;
            int& occurrence = nextSuffix[original];
            while (ids.contains(id)) id = original + QStringLiteral(":baked:%1").arg(++occurrence);
            ids.insert(id);
            event = event.withId(id);
        }
        result.push_back(std::move(event));
    }
    return schema::List<Event>(result.begin(), result.end());
}

using namespace typed;
using schema::TimelineClip;
using schema::TimelineTrack;

StepPatternOpOutcome fail(const QString& error) { return StepPatternOpOutcome{false, {}, {}, error}; }

QString mintRowId(const StepPattern& pattern) {
    QSet<QString> used;
    for (const auto& row : pattern.rows) used.insert(rowValue(row, "id"_L1).toString());
    int k = 1;
    while (used.contains(QStringLiteral("r%1").arg(k))) ++k;
    return QStringLiteral("r%1").arg(k);
}

// ── Document fields with the defaults of the JSON form ──

const schema::TimelineTempo* tempoOf(const schema::Document& doc) { return doc.tempo() ? &doc.tempo()->get() : nullptr; }

double resolveBpm(const schema::Document& doc) noexcept {
    const auto* tempo = tempoOf(doc);
    const double bpm = tempo ? tempo->bpmOr(120.0) : 120.0;
    return (std::isfinite(bpm) && bpm > 0.0) ? bpm : 120.0;
}

double resolveOffsetMs(const schema::Document& doc) noexcept {
    const auto* tempo = tempoOf(doc);
    const double off = tempo ? tempo->offsetMsOr(0.0) : 0.0;
    return std::isfinite(off) ? off : 0.0;
}

double beatUnitOf(const schema::Document& doc) {
    const auto* tempo = tempoOf(doc);
    if (!tempo) return 4.0;
    if (tempo->has(schema::TimelineTempo::Field::TimeSignature)) return static_cast<double>(tempo->timeSignature.beatUnitOr(4));
    return tempo->extras.value(u"timeSignature").toObject().value(u"beatUnit").toDouble(4.0);
}

double barDurationMs(const schema::Document& doc) noexcept {
    const auto* tempo = tempoOf(doc);
    double beatsPerBar = 4.0;
    if (tempo && tempo->has(schema::TimelineTempo::Field::TimeSignature)) {
        beatsPerBar = static_cast<double>(tempo->timeSignature.beatsPerBarOr(4));
    } else if (tempo) {
        beatsPerBar = tempo->extras.value(u"timeSignature").toObject().value(u"beatsPerBar").toDouble(4.0);
    }
    const double beatUnit = beatUnitOf(doc);
    const double quarterMs = 60000.0 / resolveBpm(doc);
    return quarterMs * (beatsPerBar * (4.0 / (beatUnit > 0.0 ? beatUnit : 4.0)));
}

// The project key {tonic, mode} as the JSON form held it: Undefined when absent.
QJsonValue tempoKeyValue(const schema::Document& doc) {
    const auto* tempo = tempoOf(doc);
    if (!tempo) return QJsonValue(QJsonValue::Undefined);
    if (!tempo->key) return tempo->extras.value(u"key");
    const auto& key = tempo->key->get();
    QJsonObject out;
    if (const auto tonic = key.tonicOr(); key.has(schema::MusicKey::Field::Tonic) || key.extras.contains(u"tonic")) {
        out.insert(QStringLiteral("tonic"), key.has(schema::MusicKey::Field::Tonic) ? QJsonValue(tonic) : key.extras.value(u"tonic"));
    }
    if (key.has(schema::MusicKey::Field::Mode) || key.extras.contains(u"mode")) {
        out.insert(QStringLiteral("mode"), key.has(schema::MusicKey::Field::Mode) ? QJsonValue(key.modeOr()) : key.extras.value(u"mode"));
    }
    return out;
}

std::optional<double> activeLoopMs(const TimelineClip& clip) noexcept {
    const auto len = clip.loopLengthMs() ? QJsonValue(*clip.loopLengthMs()) : clip.extras.value(u"loopLengthMs");
    if (!len.isDouble()) return std::nullopt;
    const double dur = clip.durationMsOr(0.0);
    if (!std::isfinite(len.toDouble()) || len.toDouble() <= 0.0 || len.toDouble() >= dur) return std::nullopt;
    return len.toDouble();
}

double trackEndMs(const schema::Document& doc, const QString& trackId) noexcept {
    double end = 0.0;
    for (const auto& box : doc.clips) {
        const auto& c = box.get();
        if (c.trackIdOr() != trackId) continue;
        end = std::max(end, c.startMsOr(0.0) + c.durationMsOr(0.0));
    }
    return end;
}

// ── Document entity resolution ──

std::optional<std::size_t> resolveMidiTrack(const schema::Document& doc, const QString& target, QString* error) {
    const auto& tracks = doc.tracks;
    const auto midiOr = [&](std::size_t i) -> std::optional<std::size_t> {
        if (tracks[i].get().typeOr() != u"midi") {
            *error = QStringLiteral("Track \"%1\" is not a MIDI track.").arg(tracks[i].get().nameOr());
            return std::nullopt;
        }
        return i;
    };
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (tracks[i].get().idOr() == target) return midiOr(i);
    }
    if (isShortResourceId(target)) {
        std::vector<std::size_t> matches;
        for (std::size_t i = 0; i < tracks.size(); ++i) {
            if (tracks[i].get().idOr().startsWith(target)) matches.push_back(i);
        }
        if (matches.size() > 1) {
            *error = QStringLiteral("Track prefix \"%1\" matches %2 tracks; pass the full id.").arg(target).arg(matches.size());
            return std::nullopt;
        }
        if (matches.size() == 1) return midiOr(matches[0]);
    }
    const QString lower = target.trimmed().toLower();
    std::vector<std::size_t> byName;
    for (std::size_t i = 0; i < tracks.size(); ++i) {
        if (tracks[i].get().nameOr().trimmed().toLower() == lower) byName.push_back(i);
    }
    if (byName.size() == 1) return midiOr(byName[0]);
    if (byName.size() > 1) {
        *error = QStringLiteral("Track name \"%1\" matches %2 tracks; pass a track id.").arg(target).arg(byName.size());
        return std::nullopt;
    }
    *error = QStringLiteral("No track found matching \"%1\".").arg(target);
    return std::nullopt;
}

std::optional<std::size_t> resolveMidiClip(const schema::Document& doc, const QString& target, QString* error) {
    const auto& clips = doc.clips;
    const auto midiOr = [&](std::size_t i) -> std::optional<std::size_t> {
        if (clips[i].get().mediaTypeOr() != u"midi") {
            *error = QStringLiteral("Clip \"%1\" is not a MIDI clip.").arg(clips[i].get().nameOr());
            return std::nullopt;
        }
        return i;
    };
    for (std::size_t i = 0; i < clips.size(); ++i) {
        if (clips[i].get().idOr() == target) return midiOr(i);
    }
    if (isShortResourceId(target)) {
        std::vector<std::size_t> matches;
        for (std::size_t i = 0; i < clips.size(); ++i) {
            if (clips[i].get().idOr().startsWith(target)) matches.push_back(i);
        }
        if (matches.size() > 1) {
            *error = QStringLiteral("Clip prefix \"%1\" matches %2 clips; pass the full id.").arg(target).arg(matches.size());
            return std::nullopt;
        }
        if (matches.size() == 1) return midiOr(matches[0]);
    }
    *error = QStringLiteral("No clip found matching \"%1\".").arg(target);
    return std::nullopt;
}

const TimelineTrack* findTrackById(const schema::Document& doc, const QString& trackId) {
    for (const auto& box : doc.tracks) {
        if (box.get().idOr() == trackId) return &box.get();
    }
    return nullptr;
}

bool checkWritable(const schema::Document& doc, const TimelineClip& clip, QString* error) {
    if (clip.lockedOr(false)) {
        *error = QStringLiteral("Clip \"%1\" is locked.").arg(clip.nameOr());
        return false;
    }
    const auto* track = findTrackById(doc, clip.trackIdOr());
    if (track && track->lockedOr(false)) {
        *error = QStringLiteral("Track \"%1\" is locked.").arg(track->nameOr());
        return false;
    }
    return true;
}

QString formatValidRows(const StepPattern& pattern, const InstrumentView& instrument) {
    const auto& rows = pattern.rows;
    if (rows.empty()) return QStringLiteral("This pattern has no rows yet.");
    QStringList names;
    const std::size_t cap = std::min<std::size_t>(rows.size(), 16);
    for (std::size_t i = 0; i < cap; ++i) {
        names.append(QStringLiteral("%1 (\"%2\")").arg(rowValue(rows[i], "id"_L1).toString(), rowLabel(rows[i], instrument)));
    }
    const QString more = rows.size() > 16 ? QStringLiteral(", and %1 more").arg(rows.size() - 16) : QString{};
    return QStringLiteral("Valid rows: %1%2.").arg(names.join(QStringLiteral(", ")), more);
}

struct ResolvedRow {
    int index = -1;
    StepRow row;
};

std::optional<ResolvedRow> resolveRow(const StepPattern& pattern, const QString& target, const InstrumentView& instrument,
                                      QString* error) {
    const auto& rows = pattern.rows;
    const auto at = [&](std::size_t i) { return ResolvedRow{static_cast<int>(i), rows[i]}; };
    for (std::size_t i = 0; i < rows.size(); ++i) {
        if (rowValue(rows[i], "id"_L1).toString() == target) return at(i);
    }
    if (isShortResourceId(target)) {
        std::vector<std::size_t> matches;
        for (std::size_t i = 0; i < rows.size(); ++i) {
            if (rowValue(rows[i], "id"_L1).toString().startsWith(target)) matches.push_back(i);
        }
        if (matches.size() > 1) {
            *error = QStringLiteral("Row prefix \"%1\" matches %2 rows; use a full row id.").arg(target).arg(matches.size());
            return std::nullopt;
        }
        if (matches.size() == 1) return at(matches[0]);
    }
    const QString lower = target.trimmed().toLower();
    std::vector<std::size_t> matches;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const QString lbl = rowLabel(rows[i], instrument).toLower();
        const QString exp = rowValue(rows[i], "name"_L1).toString().trimmed().toLower();
        if (lbl == lower || (!exp.isEmpty() && exp == lower)) matches.push_back(i);
    }
    if (matches.size() == 1) return at(matches[0]);
    if (matches.size() > 1) {
        *error = QStringLiteral("Row name \"%1\" matches %2 rows; address one by rowId.").arg(target).arg(matches.size());
        return std::nullopt;
    }
    *error = QStringLiteral("No row found matching \"%1\". %2").arg(target, formatValidRows(pattern, instrument));
    return std::nullopt;
}

// ── Tool results (matching TS ops/stepPattern.ts). The result is agent output, not document data. ──

QJsonValue modeValueAtStep(const StepRow& row, int stepIndex, const QString& mode, const InstrumentView& instrument) {
    const StepCell empty;
    const auto& raw = static_cast<std::size_t>(stepIndex) < row.steps.size() ? row.steps[static_cast<std::size_t>(stepIndex)] : empty;
    const auto n = normalizeStep(raw);
    if (mode == u"onOff") return n.on;
    if (mode == u"velocity") return stepHas(raw, "velocity"_L1) ? n.velocity : (n.on ? 100 : 0);
    if (mode == u"value") {
        if (!stepHas(raw, "value"_L1)) return n.on ? 64 : 0;
        return n.value ? QJsonValue(*n.value) : QJsonValue(QJsonValue::Undefined);
    }
    if (mode == u"gate") return n.gate;
    if (mode == u"tie") return n.tie;
    if (mode == u"note") return n.note;
    if (mode == u"octave") {
        if (n.octave) return *n.octave;
        const auto& a = row.assignment;
        const auto t = assignmentType(a);
        if (t == u"degree") return assignmentField(a, "octave"_L1).toInt(3);
        if (t == u"kit") return static_cast<int>(std::floor(kitPadPitch(assignmentField(a, "pad"_L1).toInt(0), instrument) / 12.0)) - 2;
        if (t == u"note" || t == u"melodic") return static_cast<int>(std::floor(assignmentField(a, "pitch"_L1).toInt(60) / 12.0)) - 2;
        return 3;
    }
    if (mode == u"repeat") return n.repeat;
    if (mode == u"chance") return n.chance;
    if (mode == u"offset") return n.offset;
    if (mode == u"stepRate") return n.stepRate ? QJsonValue(*n.stepRate) : rowValue(row, "stepRate"_L1);
    if (mode == u"skip") return n.skip;
    if (mode == u"loop") {
        return stepIndex >= rowValue(row, "loopStart"_L1).toInt(0) &&
               stepIndex < rowValue(row, "loopEnd"_L1).toInt(rowValue(row, "lengthSteps"_L1).toInt(16));
    }
    return QJsonValue{};
}

QJsonValue assignmentOut(const StepRow& row) {
    if (!row.has(StepRow::Field::Assignment)) return row.extras.value(u"assignment");
    return schema::toJson_StepRowAssignment(row.assignment);  // json-boundary: tool result for the agent
}

QJsonObject serializePatternRow(const StepRow& row, const InstrumentView& instrument, const QJsonArray& modes = {}) {
    QJsonObject out{
        {QStringLiteral("id"), rowValue(row, "id"_L1)},
        {QStringLiteral("name"), rowLabel(row, instrument)},
        {QStringLiteral("assignment"), assignmentOut(row)},
        {QStringLiteral("stepRate"), rowValue(row, "stepRate"_L1)},
        {QStringLiteral("lengthSteps"), rowValue(row, "lengthSteps"_L1)},
        {QStringLiteral("playback"), rowValue(row, "playback"_L1)},
        {QStringLiteral("mute"), rowValue(row, "mute"_L1).toBool(false)},
        {QStringLiteral("solo"), rowValue(row, "solo"_L1).toBool(false)},
        // 1-based inclusive loop bounds for agent output (D97).
        {QStringLiteral("loopStart"), rowValue(row, "loopStart"_L1).toInt(0) + 1},
        {QStringLiteral("loopEnd"), rowValue(row, "loopEnd"_L1).toInt(rowValue(row, "lengthSteps"_L1).toInt(16))},
        {QStringLiteral("midiChannel"), rowValue(row, "midiChannel"_L1).toInt(1)},
        {QStringLiteral("automationMode"), rowValue(row, "automationMode"_L1).toString(QStringLiteral("latch"))},
        {QStringLiteral("subrows"), rowValue(row, "subrows"_L1).toArray()},
    };
    if (const auto color = rowValue(row, "color"_L1); !color.isUndefined()) out.insert(QStringLiteral("color"), color);
    if (const auto expanded = rowValue(row, "subrowsExpanded"_L1); !expanded.isUndefined()) out.insert(QStringLiteral("subrowsExpanded"), expanded);
    if (!modes.isEmpty()) {
        QJsonObject values;
        const int len = rowValue(row, "lengthSteps"_L1).toInt(static_cast<int>(row.steps.size()));
        for (const auto& mv : modes) {
            const auto mode = mv.toString();
            QJsonArray arr;
            for (int i = 0; i < len; ++i) arr.append(modeValueAtStep(row, i, mode, instrument));
            values.insert(mode, arr);
        }
        out.insert(QStringLiteral("values"), values);
    }
    return out;
}

QJsonObject serializePatternSettings(const StepPattern& pattern) {
    QJsonObject out;
    for (const auto key : {"name"_L1, "lengthSteps"_L1, "stepRate"_L1, "playback"_L1, "swing"_L1, "swingDivision"_L1, "legato"_L1, "mono"_L1,
                           "midiChannel"_L1, "pitchSource"_L1, "scale"_L1, "noTranspose"_L1, "scaleQuantize"_L1, "automationMode"_L1, "seed"_L1}) {
        if (const auto v = patternValue(pattern, key); !v.isUndefined()) out.insert(QString(key), v);
    }
    if (pattern.key) {
        out.insert(QStringLiteral("key"), pattern.key->get().toJson());  // json-boundary: tool result for the agent
    } else if (pattern.extras.value(u"key").isObject()) {
        out.insert(QStringLiteral("key"), pattern.extras.value(u"key"));
    }
    if (const auto rs = patternValue(pattern, "rowSort"_L1); !rs.isUndefined()) out.insert(QStringLiteral("rowSort"), rs);
    return out;
}

QJsonValue clipField(const TimelineClip& clip, TimelineClip::Field field, QLatin1StringView key, QJsonValue value) {
    return clip.has(field) ? value : clip.extras.value(key);
}

QJsonObject clipOut(const TimelineClip& clip) {
    using F = TimelineClip::Field;
    QJsonObject out;
    const auto put = [&](QLatin1StringView key, const QJsonValue& value) { if (!value.isUndefined()) out.insert(QString(key), value); };
    put("id"_L1, clipField(clip, F::Id, "id"_L1, clip.id));
    put("trackId"_L1, clipField(clip, F::TrackId, "trackId"_L1, clip.trackId));
    put("name"_L1, clipField(clip, F::Name, "name"_L1, clip.name()));
    put("startMs"_L1, clipField(clip, F::StartMs, "startMs"_L1, clip.startMs));
    put("durationMs"_L1, clipField(clip, F::DurationMs, "durationMs"_L1, clip.durationMs));
    put("mediaType"_L1, clipField(clip, F::MediaType, "mediaType"_L1, schema::toJsonString(clip.mediaType)));
    if (clip.pattern()) {
        out.insert(QStringLiteral("patternSummary"), patternSummary(clip.pattern()->get()));
    } else if (clip.notes) {
        out.insert(QStringLiteral("noteCount"), static_cast<qint64>(clip.notes->size()));
    } else if (clip.extras.value(u"notes").isArray()) {
        out.insert(QStringLiteral("noteCount"), clip.extras.value(u"notes").toArray().size());
    }
    return out;
}

QJsonObject trackOut(const TimelineTrack& track) {
    using F = TimelineTrack::Field;
    QJsonObject out;
    const auto put = [&](QLatin1StringView key, F field, const QJsonValue& value) {
        const auto v = track.has(field) ? value : track.extras.value(key);
        if (!v.isUndefined()) out.insert(QString(key), v);
    };
    put("id"_L1, F::Id, track.id);
    put("name"_L1, F::Name, track.name);
    put("type"_L1, F::Type, schema::toJsonString(track.type));
    put("index"_L1, F::Index, static_cast<qint64>(track.index));
    if (track.stepTemplate || track.extras.contains(u"stepTemplate")) out.insert(QStringLiteral("hasStepTemplate"), true);
    return out;
}

QString effectId(const schema::TrackEffect& effect) {
    return std::visit([](const auto& e) -> QString {
        if constexpr (std::is_same_v<std::decay_t<decltype(e)>, QJsonValue>) {
            return e.toObject().value(u"id").toString();
        } else {
            return e.idOr();
        }
    }, effect);
}

QString resolveDeviceId(const QString& deviceId, const TimelineTrack* track, QString* error) {
    if (deviceId.isEmpty() || deviceId == u"instrument") return QStringLiteral("instrument");
    QStringList ids;
    if (track && track->effects) {
        for (const auto& e : *track->effects) ids.append(effectId(e));
    } else if (track) {
        for (const auto& ev : track->extras.value(u"effects").toArray()) ids.append(ev.toObject().value(u"id").toString());
    }
    if (ids.contains(deviceId)) return deviceId;
    if (isShortResourceId(deviceId)) {
        QStringList matches;
        for (const auto& id : ids) {
            if (id.startsWith(deviceId)) matches.append(id);
        }
        if (matches.size() > 1) {
            *error = QStringLiteral("Device prefix \"%1\" matches %2 effects on track \"%3\"; use a full effect id.")
                         .arg(deviceId)
                         .arg(matches.size())
                         .arg(track ? track->nameOr() : QString());
            return {};
        }
        if (matches.size() == 1) return matches.first();
    }
    return deviceId;
}

bool assertAssignmentAllowed(const StepRowAssignment& assignment, const StepPattern& pattern, const InstrumentView& instrument,
                             QString* error) {
    const auto type = assignmentType(assignment);
    if (type == u"degree" && patternValue(pattern, "pitchSource"_L1).toString() != u"chords") {
        *error = QStringLiteral(
            "Degree rows require pattern pitchSource \"chords\" (call set_pattern with pitchSource: \"chords\" first).");
        return false;
    }
    const auto& instType = instrument.type;
    if (type == u"kit" && instType != u"drum" && instType != u"sampler") {
        *error = QStringLiteral("Kit rows require a DR-1 drum or Sampler track (this track uses %1 instrument).")
                     .arg(instType.isEmpty() ? QStringLiteral("no") : instType);
        return false;
    }
    return true;
}

// The payload's subrow list (a tool argument).
bool assertUniqueSubrows(const QJsonValue& subrowsVal, QString* error) {
    if (!subrowsVal.isArray()) return true;
    QSet<QString> seen;
    for (const auto& v : subrowsVal.toArray()) {
        const auto mode = v.toString();
        if (seen.contains(mode)) {
            *error = QStringLiteral("Duplicate subrow mode \"%1\". Two subrows on the same row cannot share an edit mode.")
                         .arg(mode);
            return false;
        }
        seen.insert(mode);
    }
    return true;
}

struct LoopBounds {
    int loopStart = 0;
    int loopEnd = 16;
};

std::optional<LoopBounds> validateLoopBounds1Based(const QJsonValue& loopStart1, const QJsonValue& loopEnd1,
                                                   int lengthSteps, int currentStart0, int currentEndExcl,
                                                   QString* error) {
    const int nextStart0 = loopStart1.isDouble() ? (loopStart1.toInt() - 1) : currentStart0;
    const int nextEndExcl = loopEnd1.isDouble() ? loopEnd1.toInt() : currentEndExcl;
    if (nextStart0 < 0 || nextStart0 >= lengthSteps) {
        *error = QStringLiteral("loopStart must be between 1 and %1.").arg(lengthSteps);
        return std::nullopt;
    }
    if (nextEndExcl < 1 || nextEndExcl > lengthSteps) {
        *error = QStringLiteral("loopEnd must be between 1 and %1.").arg(lengthSteps);
        return std::nullopt;
    }
    if (nextStart0 >= nextEndExcl) {
        *error = QStringLiteral("loopStart (%1) must be <= loopEnd (%2).").arg(nextStart0 + 1).arg(nextEndExcl);
        return std::nullopt;
    }
    return LoopBounds{nextStart0, nextEndExcl};
}

std::vector<int> onSteps(const StepRow& row) {
    std::vector<int> out;
    for (std::size_t i = 0; i < row.steps.size(); ++i) {
        if (stepValue(row.steps[i], "on"_L1).toBool(false)) out.push_back(static_cast<int>(i));
    }
    return out;
}

StepRow partialRow() {
    StepRow row;
    row.omittedFields_.set();
    return row;
}

StepPattern partialPattern() {
    StepPattern pattern;
    pattern.omittedFields_.set();
    return pattern;
}

std::optional<StepPattern> applyPatternTextToPattern(const StepPattern& base, const QString& text, const QString& mode,
                                                     const InstrumentView& instrument, QString* error) {
    QString parseErr;
    const auto lines = parseTextLines(text, &parseErr);
    if (!lines) {
        *error = parseErr;
        return std::nullopt;
    }
    if (lines->empty()) {
        *error = QStringLiteral(
            "Pattern text contained no rows. Format each line as \"<Row> [| rate] : <steps>\", e.g. \"Kick: x... "
            "x... x... x...\".");
        return std::nullopt;
    }
    if (mode == u"replace") {
        const auto name = patternValue(base, "name"_L1);
        const auto rate = patternValue(base, "stepRate"_L1);
        const auto parsed = patternFromText(text, name.isString() ? name.toString() : QStringLiteral("Pattern"), patternValue(base, "seed"_L1),
                                            rate.isString() ? rate.toString() : QStringLiteral("1/16"), instrument, &parseErr);
        if (!parsed) {
            *error = parseErr;
            return std::nullopt;
        }
        auto next = base;
        setPatternInt(next, "lengthSteps"_L1, parsed->lengthSteps);
        setPatternRows(next, parsed->rows);
        return normalizePattern(next);
    }

    StepPattern pattern = base;
    int maxLineLen = 1;
    for (const auto& l : *lines) maxLineLen = std::max(maxLineLen, static_cast<int>(l.steps.size()));
    if (maxLineLen > patternValue(pattern, "lengthSteps"_L1).toInt(16)) {
        pattern = resizePatternLength(pattern, std::min(kStepPatternMaxSteps, maxLineLen));
    }
    const auto monoAfter = [&](const StepRow& row) {
        if (patternValue(pattern, "mono"_L1).toBool(false) && isNoteRow(row)) {
            pattern = applyMonoAtSteps(pattern, rowValue(row, "id"_L1).toString(), onSteps(row));
        }
    };

    for (const auto& line : *lines) {
        const QString lower = line.name.trimmed().toLower();
        int existingIdx = -1;
        for (std::size_t i = 0; i < pattern.rows.size(); ++i) {
            const auto& r = pattern.rows[i];
            const QString lbl = rowLabel(r, instrument).toLower();
            const QString exp = rowValue(r, "name"_L1).toString().trimmed().toLower();
            if (lbl == lower || (!exp.isEmpty() && exp == lower)) {
                existingIdx = static_cast<int>(i);
                break;
            }
        }
        if (existingIdx >= 0) {
            const auto& existing = pattern.rows[static_cast<std::size_t>(existingIdx)];
            const int nextLen = static_cast<int>(line.steps.size());
            const int curLen = rowValue(existing, "lengthSteps"_L1).toInt(nextLen);
            const int curLoopEnd = rowValue(existing, "loopEnd"_L1).toInt(curLen);
            auto partial = existing;
            setRowInt(partial, "lengthSteps"_L1, nextLen);
            setRowInt(partial, "loopStart"_L1, std::min(rowValue(existing, "loopStart"_L1).toInt(0), nextLen - 1));
            setRowInt(partial, "loopEnd"_L1, (curLoopEnd == curLen) ? nextLen : std::min(curLoopEnd, nextLen));
            setRowString(partial, "stepRate"_L1, line.stepRate.value_or(rowValue(existing, "stepRate"_L1).toString(QStringLiteral("1/16"))));
            setRowSteps(partial, line.steps);
            const auto updatedRow = normalizeRow(partial, rowDefaults(pattern));
            setPatternRows(pattern, pattern.rows.set(static_cast<std::size_t>(existingIdx), updatedRow));
            monoAfter(updatedRow);
        } else {
            if (pattern.rows.size() >= static_cast<std::size_t>(kStepPatternMaxRows)) {
                *error = QStringLiteral("Cannot add row \"%1\": a pattern holds at most %2 rows.").arg(line.name).arg(kStepPatternMaxRows);
                return std::nullopt;
            }
            const auto inferred = assignmentFromRowName(line.name, instrument);
            const QString id = mintRowId(pattern);
            auto partial = partialRow();
            setRowId(partial, id);
            setRowName(partial, inferred.customName.value_or(line.name));
            setRowAssignment(partial, inferred.assignment);
            setRowInt(partial, "lengthSteps"_L1, static_cast<int>(line.steps.size()));
            setRowInt(partial, "loopStart"_L1, 0);
            setRowInt(partial, "loopEnd"_L1, static_cast<int>(line.steps.size()));
            setRowString(partial, "stepRate"_L1, line.stepRate.value_or(patternValue(pattern, "stepRate"_L1).toString(QStringLiteral("1/16"))));
            setRowSteps(partial, line.steps);
            const auto newRow = normalizeRow(partial, rowDefaults(pattern));
            setPatternRows(pattern, pattern.rows.push_back(newRow));
            pattern = applyPatternRowSort(pattern, instrument);
            monoAfter(newRow);
        }
    }
    return pattern;
}

// ── User step pattern library (SQ44): JSON files under the root ─────────────
// <root>/<Patterns|Templates>/<folder>/<slug>.json, each {id, name, kind,
// category, tags, pattern}. UI thread only.

bool onLibraryThread() {
    const auto* app = QCoreApplication::instance();
    return app && QThread::currentThread() == app->thread();
}

QString userLibraryRoot() {
    return onLibraryThread() ? QCoreApplication::instance()->property("ntStepPatternLibraryRoot").toString() : QString();
}

bool containedPath(const QString& path) {
    const auto root = QFileInfo(userLibraryRoot()).canonicalFilePath();
    if (root.isEmpty()) return false;
    auto current = QFileInfo(path).absoluteFilePath();
    while (!QFileInfo::exists(current)) {
        if (QFileInfo(current).isSymLink()) return false;
        const auto parent = QFileInfo(current).absolutePath();
        if (parent == current) return false;
        current = parent;
    }
    const auto canonical = QFileInfo(current).canonicalFilePath();
    if (canonical != root && !canonical.startsWith(root + u'/')) return false;
    const auto lexicalRoot = QFileInfo(userLibraryRoot()).absoluteFilePath();
    current = QFileInfo(path).absoluteFilePath();
    while (current != lexicalRoot) {
        if (QFileInfo(current).isSymLink()) return false;
        const auto parent = QFileInfo(current).absolutePath();
        if (parent == current) return false;
        current = parent;
    }
    return true;
}

bool sameFile(const QString& a, const QString& b) { // NOLINT(bugprone-easily-swappable-parameters): file identity comparison is symmetric.
    const auto ca = QFileInfo(a).canonicalFilePath();
    return !ca.isEmpty() && ca == QFileInfo(b).canonicalFilePath();
}

QString kindDirName(const QString& kind) { return kind == u"template" ? QStringLiteral("Templates") : QStringLiteral("Patterns"); }

// The folder as "a/b" relative to its kind root, or nullopt for a path that leaves it.
std::optional<QString> cleanFolder(const QString& folder) {
    if (folder.startsWith(u'/') || folder.startsWith(u'\\')) return std::nullopt;
    for (const auto c : folder) {
        if (c == u':' || c.unicode() < 32 || c.unicode() == 127) return std::nullopt;
    }
    QStringList parts;
    for (const auto& part : QString(folder).replace(u'\\', u'/').split(u'/')) {
        const auto p = part.trimmed();
        if (p.isEmpty()) continue;
        if (p.startsWith(u'.')) return std::nullopt;
        parts.append(p);
    }
    return parts.join(u'/');
}

QString kindRootDir(const QString& kind) { return QDir(userLibraryRoot()).filePath(kindDirName(kind)); }

struct UserPatternFile {
    QJsonObject entry;
    QString path;
    QString folder;
};

std::vector<UserPatternFile> userPatternFiles() {
    std::vector<UserPatternFile> out;
    if (userLibraryRoot().isEmpty()) return out;
    for (const QString& kind : {QStringLiteral("pattern"), QStringLiteral("template")}) {
        const QDir base(kindRootDir(kind));
        QDirIterator it(base.path(), {QStringLiteral("*.json")}, QDir::Files, QDirIterator::Subdirectories);
        while (it.hasNext()) {
            const auto path = it.next();
            if (!containedPath(path)) continue;
            QFile file(path);
            if (!file.open(QIODevice::ReadOnly)) continue;
            const auto entry = QJsonDocument::fromJson(file.readAll()).object();  // json-boundary: a library file
            if (!entry.value(u"pattern").isObject() || entry.value(u"id").toString().isEmpty()) continue;
            const auto rel = base.relativeFilePath(QFileInfo(path).path());
            out.push_back({entry, path, rel == u"." ? QString() : rel});
        }
    }
    std::ranges::sort(out, [](const UserPatternFile& a, const UserPatternFile& b) { return a.path < b.path; });
    return out;
}

QStringList userPatternFolders(const QString& kind) {
    QStringList out;
    if (userLibraryRoot().isEmpty()) return out;
    const QDir base(kindRootDir(kind));
    QDirIterator it(base.path(), QDir::Dirs | QDir::NoDotAndDotDot, QDirIterator::Subdirectories);
    while (it.hasNext()) {
        const auto path = it.next();
        if (containedPath(path)) out.append(base.relativeFilePath(path));
    }
    out.sort();
    return out;
}

std::optional<UserPatternFile> findUserPattern(const QString& ref) {
    const auto needle = ref.trimmed().toLower();
    if (needle.isEmpty()) return std::nullopt;
    for (const auto& f : userPatternFiles()) {
        if (f.entry.value(u"id").toString().toLower() == needle || f.entry.value(u"name").toString().toLower() == needle) return f;
    }
    return std::nullopt;
}

bool writeJsonFile(const QString& path, const QJsonObject& json) {
    if (!QDir().mkpath(QFileInfo(path).path())) return false;
    QSaveFile file(path);
    const auto payload = QJsonDocument(json).toJson(QJsonDocument::Indented);  // json-boundary: a library file
    return file.open(QIODevice::WriteOnly) && file.write(payload) == payload.size() && file.commit();
}

std::optional<QJsonObject> findFactoryEntry(const QString& ref) {
    const QString needle = ref.trimmed().toLower();
    if (needle.isEmpty()) return std::nullopt;
    const auto lib = factoryStepPatternLibrary();
    for (const auto& ev : lib) {
        const auto e = ev.toObject();
        if (e.value(u"id").toString().toLower() == needle || e.value(u"name").toString().toLower() == needle) {
            return e;
        }
    }
    if (const auto user = findUserPattern(ref)) return user->entry;
    return std::nullopt;
}

// ── Argument contracts (timeline-tool-params.ts, strictParams) ──────────────
// Every op rejects unknown keys and wrong types before it touches the document,
// like the TS zod schemas. `timeline_id` is the assistant's routing key.

enum class ArgKind { Str, NonEmpty, Int, Num, Bool, StrList, StrListMin1, Obj, ObjListMin1, Enum, EnumList, Steps, IntListMin1 };

struct ArgSpec {
    QString key;
    ArgKind kind = ArgKind::Str;
    bool required = false;
    double min = -std::numeric_limits<double>::infinity();
    double max = std::numeric_limits<double>::infinity();
    QStringList values;
    bool nullable = false;
    QString description;
};

struct OpSpec {
    QString description;
    std::vector<ArgSpec> args;
};

const QStringList& editModeNames() {
    static const QStringList modes{"onOff", "velocity", "value", "gate", "tie", "note", "octave", "repeat", "chance", "offset", "stepRate", "skip", "loop"};
    return modes;
}

ArgSpec arg(const char* key, ArgKind kind, bool required = false, QString description = {}) {
    return ArgSpec{QString::fromLatin1(key), kind, required, -std::numeric_limits<double>::infinity(),
                   std::numeric_limits<double>::infinity(), {}, false, std::move(description)};
}
ArgSpec intArg(const char* key, double min, double max, bool required = false, QString description = {}) {
    auto a = arg(key, ArgKind::Int, required, std::move(description));
    a.min = min;
    a.max = max;
    return a;
}
ArgSpec numArg(const char* key, double min, double max, bool required = false, QString description = {}) {
    auto a = arg(key, ArgKind::Num, required, std::move(description));
    a.min = min;
    a.max = max;
    return a;
}
ArgSpec enumArg(const char* key, QStringList values, bool required = false, QString description = {}) {
    auto a = arg(key, ArgKind::Enum, required, std::move(description));
    a.values = std::move(values);
    return a;
}
ArgSpec clipArg(const char* key = "clipId") { return arg(key, ArgKind::NonEmpty, true, QStringLiteral("Pattern region clip id or name.")); }
ArgSpec rowArg(bool required = true) { return arg("row", ArgKind::NonEmpty, required, QStringLiteral("Row id or unique case-insensitive row name.")); }
ArgSpec stepsArg(bool required) {
    return arg("steps", ArgKind::Steps, required, QStringLiteral("1-based steps: \"1-4,9\" or an integer array."));
}
ArgSpec modeArg(bool required) { return enumArg("mode", editModeNames(), required, QStringLiteral("Step edit mode.")); }

const QHash<QString, OpSpec>& opSpecs() {
    static const QHash<QString, OpSpec> specs = [] {
        constexpr double kMaxSteps = 64;
        constexpr double kMaxSeed = 4294967295.0;
        const QStringList playback{"forward", "backward", "pingPong", "shuffle", "pendulum", "wander", "random"};
        const QStringList automation{"latch", "slide"};
        const QStringList kinds{"pattern", "template"};
        const QStringList rowSorts{"none", "typeAsc", "typeDesc", "typeAndNoteAsc", "typeAndNoteDesc", "typeAndNameAsc",
                                   "typeAndNameDesc", "typeAndKitPadAsc", "typeAndKitPadDesc"};
        const auto barTime = [](std::vector<ArgSpec> args) {
            args.push_back(intArg("atBar", 1, std::numeric_limits<double>::infinity(), false, QStringLiteral("Start bar, counted from 1. Use it or atMs, never both.")));
            args.push_back(numArg("beat", 1, std::numeric_limits<double>::infinity(), false, QStringLiteral("Beat in atBar, counted from 1.")));
            args.push_back(numArg("atMs", 0, std::numeric_limits<double>::infinity(), false, QStringLiteral("Start time in ms.")));
            auto bars = numArg("bars", 0, std::numeric_limits<double>::infinity(), false, QStringLiteral("Length in bars. Default 1."));
            bars.min = std::nextafter(0.0, 1.0);
            args.push_back(bars);
            return args;
        };
        auto key = arg("key", ArgKind::Obj);
        key.nullable = true;
        auto color = arg("color", ArgKind::NonEmpty);
        color.nullable = true;
        auto folderNullable = arg("folder", ArgKind::Str, false, QStringLiteral("Destination folder path or id; empty or null is the section root."));
        folderNullable.nullable = true;
        auto subrows = arg("subrows", ArgKind::EnumList);
        subrows.values = editModeNames();
        auto modes = arg("modes", ArgKind::EnumList, false, QStringLiteral("Edit modes whose per-step values to include."));
        modes.values = editModeNames();
        QHash<QString, OpSpec> s;
        s.insert("get_pattern", {QStringLiteral("Read a step sequencer pattern region: settings, SQ47 ASCII grid text, and rows (with optional per-step edit mode values)."),
                                 {clipArg(), modes}});
        s.insert("create_pattern_region", {QStringLiteral("Create an empty, templated or text-authored step sequencer pattern region on a MIDI track."),
                                           barTime({arg("trackId", ArgKind::NonEmpty, true, QStringLiteral("MIDI track id or name.")),
                                                    arg("name", ArgKind::NonEmpty), arg("template", ArgKind::NonEmpty, false, QStringLiteral("Factory pattern or template id or name, or \"track default\".")),
                                                    arg("text", ArgKind::Str, false, QStringLiteral("SQ47 pattern text."))})});
        s.insert("convert_pattern_to_midi", {QStringLiteral("Bake step sequencer pattern regions into plain MIDI notes, controllers, and track automation."),
                                             {arg("clipIds", ArgKind::StrListMin1, true)}});
        s.insert("convert_midi_to_pattern", {QStringLiteral("Quantize plain MIDI clips into step sequencer pattern regions."),
                                             {arg("clipIds", ArgKind::StrListMin1, true), arg("stepRate", ArgKind::Str)}});
        s.insert("separate_pattern_rows", {QStringLiteral("Split a pattern region into one pattern region per row, each on a new MIDI track under the source track."),
                                           {clipArg()}});
        s.insert("set_pattern", {QStringLiteral("Update pattern-level settings (lengthSteps, stepRate, playback, swing, key, scale, legato, mono, midiChannel, pitchSource, automationMode, loopStart, loopEnd)."),
                                 {clipArg(), arg("name", ArgKind::Str), intArg("lengthSteps", 1, kMaxSteps), arg("stepRate", ArgKind::Str),
                                  enumArg("playback", playback), intArg("swing", 0, 100), enumArg("swingDivision", {"1/8", "1/16"}),
                                  arg("legato", ArgKind::Bool), arg("mono", ArgKind::Bool), intArg("midiChannel", 1, 16), key,
                                  enumArg("pitchSource", {"off", "key", "chords"}), arg("scale", ArgKind::Str), arg("scaleQuantize", ArgKind::Bool),
                                  arg("noTranspose", ArgKind::Bool), enumArg("automationMode", automation), intArg("loopStart", 1, kMaxSteps),
                                  intArg("loopEnd", 1, kMaxSteps)}});
        s.insert("set_pattern_seed", {QStringLiteral("Set the pattern's random seed (chance, shuffle, random playback). Absent seed picks a new one and returns it."),
                                      {clipArg(), intArg("seed", 0, kMaxSeed)}});
        s.insert("add_pattern_rows", {QStringLiteral("Add note, melodic, kit, degree, or automation rows to a step pattern (max 128 rows)."),
                                      {clipArg(), arg("rows", ArgKind::ObjListMin1, true)}});
        s.insert("set_pattern_row", {QStringLiteral("Change one row's settings: name, assignment, stepRate, playback, mute, solo, midiChannel, automationMode, color, subrows, subrowsExpanded, lengthSteps, loopStart, loopEnd (1-based)."),
                                     {clipArg(), rowArg(), arg("name", ArgKind::NonEmpty), arg("assignment", ArgKind::Obj), arg("stepRate", ArgKind::Str),
                                      intArg("lengthSteps", 1, kMaxSteps), enumArg("playback", playback), arg("mute", ArgKind::Bool), arg("solo", ArgKind::Bool),
                                      intArg("loopStart", 1, kMaxSteps), intArg("loopEnd", 1, kMaxSteps), intArg("midiChannel", 1, 16),
                                      enumArg("automationMode", automation), color, subrows, arg("subrowsExpanded", ArgKind::Bool)}});
        s.insert("remove_pattern_rows", {QStringLiteral("Remove rows by id or name, or every row with no step on (unused: true)."),
                                         {clipArg(), arg("rows", ArgKind::StrList), arg("unused", ArgKind::Bool)}});
        s.insert("move_pattern_row", {QStringLiteral("Move one row to a 0-based index. Clears the stored row sort."),
                                      {clipArg(), rowArg(), intArg("toIndex", 0, std::numeric_limits<double>::infinity(), true)}});
        s.insert("sort_pattern_rows", {QStringLiteral("Sort rows once: by type, typeAndNote, typeAndName or typeAndKitPad, optionally descending."),
                                       {clipArg(), enumArg("by", {"type", "typeAndNote", "typeAndName", "typeAndKitPad"}, true), arg("descending", ArgKind::Bool)}});
        s.insert("set_pattern_row_sort", {QStringLiteral("Set or clear the persistent row sort mode of a step sequencer pattern (\"none\" or a sort mode); sorts existing rows immediately when not \"none\" and keeps newly added rows in sorted order."),
                                          {clipArg(), enumArg("rowSort", rowSorts, true)}});
        s.insert("copy_pattern_row", {QStringLiteral("Copy a row onto another row or as a new row, in the same or another pattern region. settingsOnly copies row settings without steps."),
                                      {clipArg(), arg("row", ArgKind::NonEmpty, true), arg("toClipId", ArgKind::NonEmpty), arg("toRow", ArgKind::NonEmpty),
                                       arg("asNew", ArgKind::Bool), arg("settingsOnly", ArgKind::Bool), arg("nextAssignment", ArgKind::Bool)}});
        s.insert("set_steps", {QStringLiteral("Set step fields and/or a linear ramp across 1-based step indices on one pattern row."),
                               {clipArg(), rowArg(), stepsArg(true), arg("values", ArgKind::Obj), arg("ramp", ArgKind::Obj)}});
        s.insert("set_pattern_text", {QStringLiteral("Author or update pattern rows from SQ47 ASCII step text (merge or replace)."),
                                      {clipArg(), arg("text", ArgKind::NonEmpty, true), enumArg("mode", {"merge", "replace"})}});
        s.insert("clear_pattern", {QStringLiteral("Clear steps, a row, or the full pattern (optionally only one edit mode)."),
                                   {clipArg(), enumArg("scope", {"steps", "row", "pattern"}, true), rowArg(false), stepsArg(false), modeArg(false),
                                    enumArg("rowType", {"note", "automation"})}});
        s.insert("copy_steps", {QStringLiteral("Copy (or cut) steps from one row to a start step on another row of the same type, in the same or another pattern region."),
                                {clipArg(), arg("row", ArgKind::NonEmpty, true), stepsArg(true), arg("toRow", ArgKind::NonEmpty, true),
                                 intArg("toStep", 1, kMaxSteps, true), arg("toClipId", ArgKind::NonEmpty), arg("cut", ArgKind::Bool)}});
        s.insert("repeat_step", {QStringLiteral("Copy one step into the step after it on the same row."),
                                 {clipArg(), rowArg(), intArg("step", 1, kMaxSteps, true)}});
        s.insert("rotate_pattern", {QStringLiteral("Rotate steps right (by > 0) or left, on one row or all rows. With mode, only that edit mode's values move."),
                                    {clipArg(), intArg("by", -std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(), true), rowArg(false), modeArg(false)}});
        s.insert("transpose_pattern", {QStringLiteral("Transpose note and melodic rows (or selected steps) by semitones."),
                                       {clipArg(), intArg("semitones", -std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(), true),
                                        rowArg(false), stepsArg(false)}});
        s.insert("randomize_pattern", {QStringLiteral("Seeded randomize of one edit mode on rows and steps. density 0..100 applies to onOff. Same seed, same result."),
                                       {clipArg(), modeArg(true), arg("rows", ArgKind::StrList), stepsArg(false), intArg("seed", 0, kMaxSeed), numArg("density", 0, 100)}});
        s.insert("nudge_pattern_values", {QStringLiteral("Increment (delta > 0) or decrement one edit mode's values on a row or all rows. onOff: all on/off. tie: tie all/untie all."),
                                          {clipArg(), modeArg(true), arg("delta", ArgKind::Num, true), rowArg(false)}});
        s.insert("tie_steps", {QStringLiteral("Tie (tie: true) or untie the 1-based steps from..to on one row."),
                               {clipArg(), rowArg(), intArg("from", 1, kMaxSteps, true), intArg("to", 1, kMaxSteps, true), arg("tie", ArgKind::Bool, true)}});
        s.insert("list_step_patterns", {QStringLiteral("List step patterns and templates: entries (id, name, kind, category, tags, source, instrumentPreset) and folders."),
                                        {arg("query", ArgKind::Str), enumArg("kind", kinds), arg("category", ArgKind::Str), arg("folder", ArgKind::Str)}});
        s.insert("apply_step_pattern", {QStringLiteral("Load a factory step pattern or template onto an existing clip or a new clip on a MIDI track."),
                                        barTime({arg("clipId", ArgKind::NonEmpty), arg("trackId", ArgKind::NonEmpty), arg("pattern", ArgKind::NonEmpty, true),
                                                 arg("useProjectKey", ArgKind::Bool)})});
        s.insert("save_step_pattern", {QStringLiteral("Save a pattern region as a reusable pattern or step-free template."),
                                       {clipArg(), arg("name", ArgKind::NonEmpty, true), enumArg("kind", kinds, true), arg("folder", ArgKind::Str)}});
        s.insert("set_track_step_template", {QStringLiteral("Store a pattern region's rows (without steps) as the track's default template, or clear it."),
                                             {arg("trackId", ArgKind::NonEmpty, true), arg("fromClipId", ArgKind::NonEmpty), arg("clear", ArgKind::Bool)}});
        s.insert("create_step_pattern_folder", {QStringLiteral("Create a folder in the step pattern library."),
                                                {arg("name", ArgKind::NonEmpty, true), enumArg("kind", kinds), arg("parentFolder", ArgKind::Str)}});
        s.insert("rename_step_pattern_folder", {QStringLiteral("Rename a folder in the step pattern library."),
                                                {arg("folder", ArgKind::NonEmpty, true), arg("newName", ArgKind::NonEmpty, true), enumArg("kind", kinds)}});
        s.insert("delete_step_pattern_folder", {QStringLiteral("Delete a folder in the step pattern library."),
                                                {arg("folder", ArgKind::NonEmpty, true), enumArg("kind", kinds)}});
        s.insert("move_step_pattern", {QStringLiteral("Move a saved step pattern to another library folder."),
                                       {arg("pattern", ArgKind::NonEmpty, true), folderNullable}});
        auto pitches = arg("pitches", ArgKind::IntListMin1, true, QStringLiteral("MIDI note numbers 0..127 played together."));
        pitches.min = 0;
        pitches.max = 127;
        s.insert("learn_pattern_row", {QStringLiteral("Learn a played note or controller (SQ38). mode add (default): add a row for a note or controller that has none; a known one changes nothing. mode assign: give `row` this sound."),
                                       {clipArg(), enumArg("mode", {"add", "assign"}), intArg("pitch", 0, 127),
                                        arg("controller", ArgKind::Obj, false, QStringLiteral("Automation target: {kind: cc, cc} or {kind: pitchBend} or {kind: channelPressure}.")),
                                        rowArg(false)}});
        s.insert("step_record", {QStringLiteral("Step-record a chord (SQ40): turn on the 1-based step on the row of each pitch, add missing rows, and return nextStep."),
                                 {clipArg(), intArg("step", 1, kMaxSteps, true), pitches, intArg("velocity", 1, 127)}});
        return s;
    }();
    return specs;
}

QString describeKind(const ArgSpec& a) {
    switch (a.kind) {
    case ArgKind::Str: return QStringLiteral("a string");
    case ArgKind::NonEmpty: return QStringLiteral("a nonempty string");
    case ArgKind::Int:
        if (std::isfinite(a.min) && std::isfinite(a.max)) return QStringLiteral("an integer %1..%2").arg(a.min, 0, 'f', 0).arg(a.max, 0, 'f', 0);
        if (std::isfinite(a.min)) return QStringLiteral("an integer >= %1").arg(a.min, 0, 'f', 0);
        return QStringLiteral("an integer");
    case ArgKind::Num:
        if (std::isfinite(a.min) && std::isfinite(a.max)) return QStringLiteral("a number %1..%2").arg(a.min).arg(a.max);
        if (std::isfinite(a.min)) return a.min > 0 && a.min < 1e-300 ? QStringLiteral("a positive number") : QStringLiteral("a number >= %1").arg(a.min);
        return QStringLiteral("a finite number");
    case ArgKind::Bool: return QStringLiteral("true or false");
    case ArgKind::StrList: return QStringLiteral("an array of nonempty strings");
    case ArgKind::StrListMin1: return QStringLiteral("a nonempty array of nonempty strings");
    case ArgKind::Obj: return QStringLiteral("an object");
    case ArgKind::ObjListMin1: return QStringLiteral("a nonempty array of objects");
    case ArgKind::Enum: return QStringLiteral("one of %1").arg(a.values.join(QStringLiteral(", ")));
    case ArgKind::EnumList: return QStringLiteral("an array of %1").arg(a.values.join(QStringLiteral(", ")));
    case ArgKind::Steps: return QStringLiteral("a step string like \"1-4,9\" or a nonempty array of integers 1..64");
    case ArgKind::IntListMin1: return QStringLiteral("a nonempty array of integers %1..%2").arg(a.min).arg(a.max);
    }
    return {};
}

bool isWholeIn(const QJsonValue& v, double min, double max) {
    if (!v.isDouble()) return false;
    const double d = v.toDouble();
    return std::isfinite(d) && std::trunc(d) == d && d >= min && d <= max;
}

bool argMatches(const ArgSpec& a, const QJsonValue& v) {
    if (v.isNull()) return a.nullable;
    switch (a.kind) {
    case ArgKind::Str: return v.isString();
    case ArgKind::NonEmpty: return v.isString() && !v.toString().trimmed().isEmpty();
    case ArgKind::Int: return isWholeIn(v, a.min, a.max);
    case ArgKind::Num: return v.isDouble() && std::isfinite(v.toDouble()) && v.toDouble() >= a.min && v.toDouble() <= a.max;
    case ArgKind::Bool: return v.isBool();
    case ArgKind::StrList:
    case ArgKind::StrListMin1: {
        if (!v.isArray()) return false;
        const auto list = v.toArray();
        if (a.kind == ArgKind::StrListMin1 && list.isEmpty()) return false;
        return std::ranges::all_of(list, [](const QJsonValue& item) { return item.isString() && !item.toString().isEmpty(); });
    }
    case ArgKind::Obj: return v.isObject();
    case ArgKind::ObjListMin1: {
        if (!v.isArray() || v.toArray().isEmpty()) return false;
        const auto list = v.toArray();
        return std::ranges::all_of(list, [](const QJsonValue& item) { return item.isObject(); });
    }
    case ArgKind::Enum: return v.isString() && a.values.contains(v.toString());
    case ArgKind::EnumList: {
        if (!v.isArray()) return false;
        const auto list = v.toArray();
        return std::ranges::all_of(list, [&](const QJsonValue& item) { return item.isString() && a.values.contains(item.toString()); });
    }
    case ArgKind::Steps: {
        if (v.isString()) return !v.toString().isEmpty();
        if (!v.isArray() || v.toArray().isEmpty()) return false;
        const auto list = v.toArray();
        return std::ranges::all_of(list, [](const QJsonValue& item) { return isWholeIn(item, 1, 64); });
    }
    case ArgKind::IntListMin1: {
        if (!v.isArray() || v.toArray().isEmpty()) return false;
        const auto list = v.toArray();
        return std::ranges::all_of(list, [&](const QJsonValue& item) { return isWholeIn(item, a.min, a.max); });
    }
    }
    return false;
}

// Empty when `args` satisfies the op's contract, else the error to return.
QString validateArgs(const QString& op, const QJsonObject& args) {
    const auto it = opSpecs().constFind(op);
    if (it == opSpecs().constEnd()) return QStringLiteral("Unknown step sequencer tool \"%1\".").arg(op);
    QStringList names;
    for (const auto& a : it->args) names.append(a.key);
    for (auto entry = args.begin(); entry != args.end(); ++entry) {
        if (entry.key() == u"timeline_id") continue;
        const auto spec = std::ranges::find_if(it->args, [&](const ArgSpec& a) { return a.key == entry.key(); });
        if (spec == it->args.end()) {
            return QStringLiteral("Unknown argument \"%1\" for %2. Valid arguments: %3.").arg(entry.key(), op, names.join(QStringLiteral(", ")));
        }
        if (!argMatches(*spec, entry.value())) {
            return QStringLiteral("%1 must be %2%3.").arg(spec->key, describeKind(*spec), spec->nullable ? QStringLiteral(" or null") : QString{});
        }
    }
    for (const auto& a : it->args) {
        if (a.required && !args.contains(a.key)) return QStringLiteral("%1 is required for %2.").arg(a.key, op);
    }
    return {};
}

QVariantMap schemaFor(const ArgSpec& a) {
    QVariantMap out;
    const auto typed = [&](const QString& type) {
        return a.nullable ? QVariant(QVariantList{type, QStringLiteral("null")}) : QVariant(type);
    };
    const QVariantMap stringItem{{QStringLiteral("type"), QStringLiteral("string")}, {QStringLiteral("minLength"), 1}};
    switch (a.kind) {
    case ArgKind::Str: out.insert("type", typed("string")); break;
    case ArgKind::NonEmpty: out.insert("type", typed("string")); out.insert("minLength", 1); break;
    case ArgKind::Int:
    case ArgKind::Num:
        out.insert("type", typed(a.kind == ArgKind::Int ? QStringLiteral("integer") : QStringLiteral("number")));
        if (std::isfinite(a.min)) out.insert(a.min > 0 && a.min < 1e-300 ? QStringLiteral("exclusiveMinimum") : QStringLiteral("minimum"), a.min > 0 && a.min < 1e-300 ? 0.0 : a.min);
        if (std::isfinite(a.max)) out.insert("maximum", a.max);
        break;
    case ArgKind::Bool: out.insert("type", typed("boolean")); break;
    case ArgKind::StrList:
    case ArgKind::StrListMin1:
        out.insert("type", "array");
        out.insert("items", stringItem);
        if (a.kind == ArgKind::StrListMin1) out.insert("minItems", 1);
        break;
    case ArgKind::Obj: out.insert("type", typed("object")); break;
    case ArgKind::ObjListMin1:
        out.insert("type", "array");
        out.insert("items", QVariantMap{{QStringLiteral("type"), QStringLiteral("object")}});
        out.insert("minItems", 1);
        break;
    case ArgKind::Enum: out.insert("type", typed("string")); out.insert("enum", a.values); break;
    case ArgKind::EnumList:
        out.insert("type", "array");
        out.insert("items", QVariantMap{{QStringLiteral("type"), QStringLiteral("string")}, {QStringLiteral("enum"), a.values}});
        break;
    case ArgKind::Steps:
        out.insert("anyOf", QVariantList{QVariantMap{{QStringLiteral("type"), QStringLiteral("string")}, {QStringLiteral("minLength"), 1}},
                                         QVariantMap{{QStringLiteral("type"), QStringLiteral("array")}, {QStringLiteral("minItems"), 1},
                                                     {QStringLiteral("items"), QVariantMap{{QStringLiteral("type"), QStringLiteral("integer")},
                                                                                          {QStringLiteral("minimum"), 1}, {QStringLiteral("maximum"), 64}}}}});
        break;
    case ArgKind::IntListMin1:
        out.insert("type", "array");
        out.insert("minItems", 1);
        out.insert("items", QVariantMap{{QStringLiteral("type"), QStringLiteral("integer")}, {QStringLiteral("minimum"), a.min}, {QStringLiteral("maximum"), a.max}});
        break;
    }
    if (!a.description.isEmpty()) out.insert("description", a.description);
    return out;
}

// JS `value >>> 0` for a stored seed.
std::uint32_t seedU32(const QJsonValue& value) noexcept {
    if (!value.isDouble() || !std::isfinite(value.toDouble())) return 0;
    const double modular = std::fmod(std::trunc(value.toDouble()), 4294967296.0);
    return static_cast<std::uint32_t>(modular < 0 ? modular + 4294967296.0 : modular);
}

// `Step Patterns/<Patterns|Templates>[/sub/path]` (stepPatternLibrary.ts).
QString stepPatternFolderPath(const QString& kind, const QString& folder) {
    const QString root = kind == u"template" ? QStringLiteral("Step Patterns/Templates") : QStringLiteral("Step Patterns/Patterns");
    QStringList parts;
    for (const auto& part : QString(folder).replace(u'\\', u'/').split(u'/')) {
        if (!part.trimmed().isEmpty()) parts.append(part.trimmed());
    }
    return parts.isEmpty() ? root : root + u'/' + parts.join(u'/');
}

}  // namespace

QString stepPatternLibraryRootForAppData(const QString& appData) { return appData.isEmpty() ? QString() : QDir(appData).filePath(QStringLiteral("Step Patterns")); }

void setUserStepPatternLibraryRoot(const QString& root) {
    if (!onLibraryThread()) return;
    if (!root.isEmpty()) QDir().mkpath(root);
    QCoreApplication::instance()->setProperty("ntStepPatternLibraryRoot", root);
}
QString userStepPatternLibraryRoot() { return userLibraryRoot(); }

QVariantList stepPatternAssistantTools() {
    QVariantList out;
    for (const char* name : kPatternOps) {
        const auto& spec = opSpecs()[QLatin1String(name)];
        QVariantMap properties{{QStringLiteral("timeline_id"), QVariantMap{{QStringLiteral("type"), QStringLiteral("string")}}}};
        QStringList required{QStringLiteral("timeline_id")};
        for (const auto& a : spec.args) {
            properties.insert(a.key, schemaFor(a));
            if (a.required) required.append(a.key);
        }
        out.append(QVariantMap{
            {QStringLiteral("name"), QString(kPrefix) + QLatin1String(name)},
            {QStringLiteral("description"), spec.description},
            {QStringLiteral("parameters"), QVariantMap{{QStringLiteral("type"), QStringLiteral("object")},
                                                       {QStringLiteral("properties"), properties},
                                                       {QStringLiteral("required"), required},
                                                       {QStringLiteral("additionalProperties"), false}}},
        });
    }
    return out;
}

bool stepPatternOpTakes(const QString& op, const QString& key) {
    const auto it = opSpecs().constFind(canonicalStepPatternOp(op));
    return it != opSpecs().constEnd() && std::ranges::any_of(it->args, [&](const ArgSpec& a) { return a.key == key; });
}

QString canonicalStepPatternOp(const QString& name) {
    QString bare = name;
    if (bare.startsWith(kPrefix)) bare = bare.mid(kPrefix.size());
    for (const char* op : kPatternOps) {
        if (bare == QLatin1String(op)) return bare;
    }
    return {};
}

bool isStepPatternTool(const QString& name) {
    return !canonicalStepPatternOp(name).isEmpty();
}

QJsonArray factoryStepPatternLibrary() {
    static constexpr std::array kChunks
#include "midi/StepPatternFactoryLibrary.inc"
        ;
    std::size_t total = 0;
    for (std::string_view sv : kChunks) total += sv.size();
    QByteArray joined;
    joined.reserve(static_cast<qsizetype>(total));
    for (std::string_view sv : kChunks) joined.append(sv.data(), static_cast<qsizetype>(sv.size()));
    return QJsonDocument::fromJson(joined).array();  // json-boundary: the factory library is JSON
}

namespace {

// The ops that change no document: reads and user library file edits.
StepPatternOpOutcome done(QJsonObject result) { return StepPatternOpOutcome{true, {}, std::move(result), {}}; }

QString mintId(const StepPatternIds& newId) { return newId ? newId() : QUuid::createUuid().toString(QUuid::Id128); }

// One pattern region: its clip, pattern and the instrument of its track.
struct PatClip {
    std::size_t index = 0;
    TimelineClip clip;
    StepPattern pattern;
    InstrumentView instrument;
    const TimelineTrack* track = nullptr;
};

std::optional<PatClip> resolvePatClip(const schema::Document& doc, const QString& clipId, QString* error) {
    const auto index = resolveMidiClip(doc, clipId, error);
    if (!index) return std::nullopt;
    const auto& clip = doc.clips[*index].get();
    if (!clip.pattern()) {
        *error = QStringLiteral(
                     "Clip \"%1\" is a regular MIDI clip, not a step sequencer pattern region. Convert it with "
                     "convert_midi_to_pattern or create one with create_pattern_region.")
                     .arg(clip.nameOr());
        return std::nullopt;
    }
    const auto* track = findTrackById(doc, clip.trackIdOr());
    return PatClip{*index, clip, clip.pattern()->get(), instrumentView(track), track};
}

void setClipPattern(TimelineClip& clip, std::optional<StepPattern> pattern) {
    clip.editCold([&](auto& cold) {
        if (pattern) cold.pattern = schema::Box<StepPattern>(std::move(*pattern));
        else cold.pattern.reset();
    });
    clip.extras.remove(QStringLiteral("pattern"));
}

// The document an op builds. Each clip write keeps the boxes of the other clips (D5).
// Thread affinity: one op run owns it on the calling thread.
class DocWriter {
public:
    explicit DocWriter(const schema::Document& doc) : m_doc(doc) {}
    const schema::Document& doc() const { return m_doc; }
    schema::Document& edit() {
        m_changed = true;
        return m_doc;
    }
    void setClip(std::size_t index, TimelineClip clip) {
        if (clip == m_doc.clips[index].get()) return;
        edit().clips = m_doc.clips.set(index, schema::Box<TimelineClip>(std::move(clip)));
    }
    void setPattern(std::size_t index, const StepPattern& pattern) {
        auto clip = m_doc.clips[index].get();
        setClipPattern(clip, pattern);
        setClip(index, std::move(clip));
    }
    void setTrack(std::size_t index, TimelineTrack track) {
        if (track == m_doc.tracks[index].get()) return;
        edit().tracks = m_doc.tracks.set(index, schema::Box<TimelineTrack>(std::move(track)));
    }
    void growDuration(double endMs) {
        if (endMs > m_doc.durationMsOr(0.0)) edit() = m_doc.withDurationMs(endMs);
    }
    schema::Root root() const { return m_changed ? std::make_shared<const schema::Document>(m_doc) : schema::Root{}; }

private:
    schema::Document m_doc;
    bool m_changed = false;
};

std::optional<std::size_t> trackIndexById(const schema::Document& doc, const QString& id) {
    for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
        if (doc.tracks[i].get().idOr() == id) return i;
    }
    return std::nullopt;
}

TimelineClip newPatternClip(const QString& id, const QString& trackId, const QString& name, double startMs, double durationMs,
                            StepPattern pattern) {
    TimelineClip clip;
    clip.id = id;
    clip.trackId = trackId;
    clip.startMs = startMs;
    clip.durationMs = durationMs;
    clip.inPointMs = 0.0;
    clip.outPointMs = durationMs;
    clip.mediaType = schema::TimelineClipMediaType::Midi;
    clip.sourceType = schema::TimelineClipSourceType::Imported;
    clip.status = schema::TimelineClipStatus::Generated;
    clip.locked = false;
    clip.editCold([&](auto& cold) {
        cold.name = name;
        cold.pattern = schema::Box<StepPattern>(std::move(pattern));
    });
    return clip;
}

// A payload assignment (a tool argument). A device target names one effect of the track.
std::optional<StepRowAssignment> payloadAssignment(QJsonObject assignment, const TimelineTrack* track, QString* error) {
    if (assignment.value(u"type").toString() == u"automation" &&
        assignment.value(u"target").toObject().value(u"kind").toString() == u"device") {
        auto target = assignment.value(u"target").toObject();
        const QString did = resolveDeviceId(target.value(u"deviceId").toString(), track, error);
        if (!error->isEmpty()) return std::nullopt;
        target.insert(QStringLiteral("deviceId"), did);
        assignment.insert(QStringLiteral("target"), target);
    }
    return schema::fromJson_StepRowAssignment(assignment);  // json-boundary: the payload's assignment
}

// The pitch that one `on` step of an assignment plays (stepPitch), for Learn.
std::optional<int> learnedPitch(const StepRowAssignment& assignment, const StepPattern& pattern, const InstrumentView& instrument,
                                const schema::Document& doc) {
    StepRow row;
    row.assignment = assignment;
    StepCell onStep;
    onStep.on = true;
    StepPitchContext ctx;
    ctx.pattern = &pattern;
    if (doc.extras.contains(u"key") && !doc.extras.value(u"key").isNull()) {
        ctx.key = resolveStepKey(doc.extras.value(u"key"));
    }
    schema::List<schema::TimelineChord> chords;
    if (doc.extras.value(u"chords").isArray()) {
        std::vector<schema::TimelineChord> vec;
        for (const auto& ch : doc.extras.value(u"chords").toArray()) {
            vec.push_back(schema::TimelineChord::fromJson(ch.toObject()));  // json-boundary: legacy top-level chords in document extras
        }
        chords = schema::List<schema::TimelineChord>(vec.begin(), vec.end());
        ctx.chords = &chords;
    }
    QJsonObject rawInst;
    if (instrument.present) {
        rawInst.insert(QStringLiteral("type"), instrument.type);
        if (!instrument.baseNote.isUndefined()) rawInst.insert(QStringLiteral("baseNote"), instrument.baseNote);
        QJsonArray zones;
        for (const auto& root : instrument.zoneRootNotes) zones.append(QJsonObject{{QStringLiteral("rootNote"), root}});
        rawInst.insert(QStringLiteral("zones"), zones);
        ctx.rawInstrument = &rawInst;
    }
    return stepPitch(row, onStep, ctx);
}

QJsonObject defaultValidationPatternJson(int lengthSteps, const QJsonArray& rows = {}) {
    return QJsonObject{
        {QStringLiteral("version"), 1},
        {QStringLiteral("seed"), 1.0},
        {QStringLiteral("lengthSteps"), lengthSteps},
        {QStringLiteral("stepRate"), QStringLiteral("1/16")},
        {QStringLiteral("playback"), QStringLiteral("forward")},
        {QStringLiteral("legato"), false},
        {QStringLiteral("swing"), 0},
        {QStringLiteral("swingDivision"), QStringLiteral("1/16")},
        {QStringLiteral("pitchSource"), QStringLiteral("off")},
        {QStringLiteral("scale"), QStringLiteral("chromatic")},
        {QStringLiteral("noTranspose"), false},
        {QStringLiteral("scaleQuantize"), false},
        {QStringLiteral("midiChannel"), 1},
        {QStringLiteral("automationMode"), QStringLiteral("latch")},
        {QStringLiteral("mono"), false},
        {QStringLiteral("name"), QStringLiteral("Pattern")},
        {QStringLiteral("rows"), rows},
    };
}

QJsonObject defaultValidationRowJson(int lengthSteps) {
    QJsonArray steps;
    for (int i = 0; i < lengthSteps; ++i) steps.append(QJsonObject{});
    return QJsonObject{
        {QStringLiteral("id"), QStringLiteral("validation")},
        {QStringLiteral("assignment"), QJsonObject{{QStringLiteral("type"), QStringLiteral("note")}, {QStringLiteral("pitch"), 60}}},
        {QStringLiteral("mute"), false},
        {QStringLiteral("solo"), false},
        {QStringLiteral("lengthSteps"), lengthSteps},
        {QStringLiteral("loopStart"), 0},
        {QStringLiteral("loopEnd"), lengthSteps},
        {QStringLiteral("stepRate"), QStringLiteral("1/16")},
        {QStringLiteral("playback"), QStringLiteral("forward")},
        {QStringLiteral("midiChannel"), 1},
        {QStringLiteral("automationMode"), QStringLiteral("latch")},
        {QStringLiteral("subrows"), QJsonArray{QStringLiteral("velocity"), QStringLiteral("gate")}},
        {QStringLiteral("steps"), steps},
    };
}

// Copies one row field as the JSON form did: the value when present, else no key.
void copyRowField(StepRow& dst, const StepRow& src, QLatin1StringView key) {
    using F = StepRow::Field;
    const auto copyBit = [&](F field, auto member) {
        dst.*member = src.*member;
        dst.setOmitted(field, !src.has(field));
    };
    if (key == "stepRate"_L1) copyBit(F::StepRate, &StepRow::stepRate);
    else if (key == "playback"_L1) copyBit(F::Playback, &StepRow::playback);
    else if (key == "mute"_L1) copyBit(F::Mute, &StepRow::mute);
    else if (key == "solo"_L1) copyBit(F::Solo, &StepRow::solo);
    else if (key == "midiChannel"_L1) copyBit(F::MidiChannel, &StepRow::midiChannel);
    else if (key == "automationMode"_L1) copyBit(F::AutomationMode, &StepRow::automationMode);
    else if (key == "subrows"_L1) copyBit(F::Subrows, &StepRow::subrows);
    dst.extras.remove(QString(key));
    if (src.extras.contains(key)) dst.extras.insert(QString(key), src.extras.value(key));
}

}  // namespace

static StepPatternOpOutcome runStepPatternOpImpl(const schema::Root& root, const QString& name, const QJsonObject& args,
                                                 const StepPatternIds& newId) {
    if (!onLibraryThread()) return fail(QStringLiteral("Step pattern operations must run on the application thread."));
    const QString op = canonicalStepPatternOp(name);
    if (op.isEmpty()) return fail(QStringLiteral("Unknown step sequencer tool \"%1\".").arg(name));
    if (const auto problem = validateArgs(op, args); !problem.isEmpty()) return fail(problem);

    // Validate the payload before resolving or mutating any target. These
    // candidates hold tool arguments only. The document validator also checks
    // complete patterns at load time.
    if (args.contains(u"stepRate") && !isValidStepRate(args.value(u"stepRate").toString().toStdString())) {
        return fail(QStringLiteral("Invalid stepRate."));
    }
    const QStringList editModes{"onOff", "velocity", "value", "gate", "tie", "note", "octave", "repeat", "chance", "offset", "stepRate", "skip", "loop"};
    if (op == u"clear_pattern") {
        if ((args.contains(u"scope") && !QStringList{"pattern", "row", "steps"}.contains(args.value(u"scope").toString())) ||
            (args.contains(u"mode") && !editModes.contains(args.value(u"mode").toString())) ||
            (args.contains(u"rowType") && !QStringList{"note", "automation"}.contains(args.value(u"rowType").toString()))) {
            return fail(QStringLiteral("scope must be pattern, row or steps. mode must be a step edit mode. rowType must be note or automation."));
        }
    }
    if (op == u"set_pattern") {
        auto candidate = defaultValidationPatternJson(16);
        for (auto it = args.begin(); it != args.end(); ++it) {
            if (candidate.contains(it.key()) || it.key() == u"key") candidate.insert(it.key(), it.value());
        }
        if (candidate.value(u"key").isNull()) candidate.remove("key");
        const auto problems = validateStepPattern(candidate);
        if (!problems.isEmpty()) return fail(problems.join(' '));
        for (const char* field : {"loopStart", "loopEnd"}) {
            const auto v = args.value(QLatin1String(field));
            if (!v.isUndefined() && (!v.isDouble() || v.toDouble() != std::floor(v.toDouble()) || v.toDouble() < 1 || v.toDouble() > 64)) {
                return fail(QStringLiteral("Loop endpoints must be integers 1..64."));
            }
        }
    }
    const auto validationPattern = [](const QJsonObject& row) {
        auto base = defaultValidationRowJson(1);
        for (auto it = row.begin(); it != row.end(); ++it) base.insert(it.key(), it.value());
        return validateStepPattern(defaultValidationPatternJson(1, QJsonArray{base}));
    };
    if (op == u"set_steps") {
        auto values = args.value(u"values").toObject();
        const QStringList stepFields{"on", "velocity", "gate", "tie", "note", "octave", "repeat", "chance", "offset",
            "stepRate", "skip", "value", "condition", "midiChannel", "articulation", "velocityRamp", "velocityCurve", "distribution"};
        for (auto it = values.begin(); it != values.end(); ++it) {
            if (!stepFields.contains(it.key())) return fail(QStringLiteral("Unknown step field %1.").arg(it.key()));
        }
        // Null is a patch operation that clears the override, never a stored rate.
        if (values.value(u"stepRate").isNull()) { values.remove("stepRate"); }
        const auto problems = validationPattern({{"steps", QJsonArray{values}}});
        if (!problems.isEmpty()) return fail(problems.join(' '));
        if (args.contains(u"ramp")) {
            const auto ramp = args.value(u"ramp").toObject();
            if (!QStringList{"velocity", "gate", "note", "octave", "repeat", "chance", "offset", "value", "velocityRamp", "velocityCurve", "distribution"}.contains(ramp.value(u"field").toString()) ||
                !ramp.value(u"from").isDouble() || !ramp.value(u"to").isDouble() ||
                !std::isfinite(ramp.value(u"from").toDouble()) || !std::isfinite(ramp.value(u"to").toDouble())) {
                return fail(QStringLiteral("ramp requires a valid field and finite numeric from/to."));
            }
        }
    }
    if (op == u"add_pattern_rows") {
        if (!args.value(u"rows").isArray() || args.value(u"rows").toArray().isEmpty()) return fail(QStringLiteral("rows must be a nonempty array."));
        for (const auto& value : args.value(u"rows").toArray()) {
            if (!value.isObject()) return fail(QStringLiteral("Each row must be an object."));
            const auto input = value.toObject();
            QJsonObject row;
            for (const char* field : {"stepRate", "playback", "automationMode", "midiChannel", "subrows", "assignment", "name", "color"}) {
                if (input.contains(QLatin1String(field))) row.insert(QLatin1String(field), input.value(QLatin1String(field)));
            }
            if (input.contains(u"degree")) row.insert("assignment", QJsonObject{{"type", "degree"}, {"degree", input.value(u"degree")}, {"octave", input.value(u"octave").toDouble(3)}});
            auto base = defaultValidationRowJson(16);
            for (auto it = row.begin(); it != row.end(); ++it) base.insert(it.key(), it.value());
            const auto problems = validateStepPattern(defaultValidationPatternJson(16, QJsonArray{base}));
            if (!problems.isEmpty()) return fail(problems.join(' '));
        }
    }

    const auto base = root ? root : std::make_shared<const schema::Document>();
    const schema::Document& doc = *base;
    DocWriter out(doc);
    const auto changed = [&](QJsonObject result) { return StepPatternOpOutcome{true, out.root(), std::move(result), {}}; };

    // ── 1. get_pattern ──────────────────────────────────────────────────────
    if (op == u"get_pattern") {
        QString err;
        const auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        const auto modes = args.value(u"modes").toArray();
        QJsonArray rowsOut;
        for (const auto& row : pc->pattern.rows) rowsOut.append(serializePatternRow(row, pc->instrument, modes));
        QJsonObject result{{QStringLiteral("ok"), true}};
        if (const auto v = clipField(pc->clip, TimelineClip::Field::Id, "id"_L1, pc->clip.id); !v.isUndefined()) result.insert(QStringLiteral("clipId"), v);
        if (const auto v = clipField(pc->clip, TimelineClip::Field::Name, "name"_L1, pc->clip.name()); !v.isUndefined()) result.insert(QStringLiteral("name"), v);
        result.insert(QStringLiteral("summary"), patternSummary(pc->pattern));
        result.insert(QStringLiteral("settings"), serializePatternSettings(pc->pattern));
        result.insert(QStringLiteral("text"), patternToText(pc->pattern, pc->instrument));
        result.insert(QStringLiteral("rows"), rowsOut);
        return done(result);
    }

    // ── 2. set_steps ────────────────────────────────────────────────────────
    if (op == u"set_steps") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const bool hasValues = args.value(u"values").isObject();
        const bool hasRamp = args.value(u"ramp").isObject();
        if (!hasValues && !hasRamp) return fail(QStringLiteral("set_steps requires `values` and/or `ramp`."));

        const auto resolvedRow = resolveRow(pc->pattern, args.value(u"row").toString(), pc->instrument, &err);
        if (!resolvedRow) return fail(err);
        const int rowLen = rowValue(resolvedRow->row, "lengthSteps"_L1).toInt(static_cast<int>(resolvedRow->row.steps.size()));
        const auto stepIndicesOpt = parseStepSelection(args.value(u"steps"), rowLen, &err);
        if (!stepIndicesOpt) return fail(err);
        const auto& stepIndices = *stepIndicesOpt;

        const auto valuesObj = hasValues ? args.value(u"values").toObject() : QJsonObject{};
        const auto rampObj = hasRamp ? args.value(u"ramp").toObject() : QJsonObject{};
        StepRow updated = resolvedRow->row;
        std::vector<int> turnedOn;
        for (std::size_t pos = 0; pos < stepIndices.size(); ++pos) {
            const int stepIdx = stepIndices[pos];
            QJsonObject patch;
            for (auto it = valuesObj.begin(); it != valuesObj.end(); ++it) {
                if (!it.value().isUndefined()) patch.insert(it.key(), it.value());
            }
            if (hasRamp) {
                const QString field = rampObj.value(u"field").toString();
                const double from = rampObj.value(u"from").toDouble();
                const double to = rampObj.value(u"to").toDouble();
                const bool isDeviceVal = field == u"value" && assignmentType(updated.assignment) == u"automation" &&
                                         targetField(updated.assignment, "kind"_L1).toString() == u"device";
                const double raw = (stepIndices.size() <= 1)
                                       ? from
                                       : from + ((to - from) * static_cast<double>(pos)) / static_cast<double>(stepIndices.size() - 1);
                patch.insert(field, isDeviceVal ? raw : jsRound(raw));
            }
            const bool keepOff = hasRamp && rampObj.value(u"leaveOff").toBool(false) && !(hasValues && valuesObj.value(u"on").toBool(false));
            updated = setStepValue(updated, stepIdx, patch, keepOff, &err);
            if (!err.isEmpty()) return fail(err);
            if (stepValue(updated.steps[static_cast<std::size_t>(stepIdx)], "on"_L1).toBool(false)) turnedOn.push_back(stepIdx);
        }
        auto pattern = pc->pattern;
        setPatternRows(pattern, pattern.rows.set(static_cast<std::size_t>(resolvedRow->index), updated));
        if (patternValue(pattern, "mono"_L1).toBool(false) && !turnedOn.empty()) {
            pattern = applyMonoAtSteps(pattern, rowValue(updated, "id"_L1).toString(), turnedOn);
        }
        out.setPattern(pc->index, pattern);
        QJsonArray editedSteps1;
        for (int i : stepIndices) editedSteps1.append(i + 1);
        return changed(QJsonObject{{QStringLiteral("ok"), true},
                                   {QStringLiteral("clipId"), pc->clip.idOr()},
                                   {QStringLiteral("row"), serializePatternRow(pattern.rows[static_cast<std::size_t>(resolvedRow->index)], pc->instrument)},
                                   {QStringLiteral("editedSteps"), editedSteps1},
                                   {QStringLiteral("text"), patternToText(pattern, pc->instrument)}});
    }

    // ── 3. set_pattern_text ─────────────────────────────────────────────────
    if (op == u"set_pattern_text") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const QString mode = args.value(u"mode").toString(QStringLiteral("merge"));
        if (mode != u"merge" && mode != u"replace") {
            return fail(QStringLiteral("Invalid mode \"%1\"; expected \"merge\" or \"replace\".").arg(mode));
        }
        const auto next = applyPatternTextToPattern(pc->pattern, args.value(u"text").toString(), mode, pc->instrument, &err);
        if (!next) return fail(err);
        out.setPattern(pc->index, *next);
        return changed(QJsonObject{{QStringLiteral("ok"), true},
                                   {QStringLiteral("clip"), clipOut(out.doc().clips[pc->index].get())},
                                   {QStringLiteral("pattern"), patternSummary(*next)},
                                   {QStringLiteral("text"), patternToText(*next, pc->instrument)}});
    }

    // ── 4. set_pattern ──────────────────────────────────────────────────────
    if (op == u"set_pattern") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        auto pattern = pc->pattern;
        if (args.value(u"name").isString()) setPatternString(pattern, "name"_L1, args.value(u"name").toString());
        if (args.value(u"lengthSteps").isDouble()) pattern = resizePatternLength(pattern, args.value(u"lengthSteps").toInt());
        if (args.value(u"stepRate").isString()) {
            const auto r = args.value(u"stepRate").toString();
            if (!isValidStepRate(r.toStdString())) return fail(QStringLiteral("Unknown stepRate \"%1\".").arg(r));
            pattern = setPatternStepRate(pattern, r);
        }
        if (args.value(u"playback").isString()) pattern = setPatternPlayback(pattern, args.value(u"playback").toString());
        if (args.value(u"swing").isDouble()) setPatternInt(pattern, "swing"_L1, clampInt(args.value(u"swing").toDouble(), 0, 100));
        if (args.value(u"swingDivision").isString()) setPatternString(pattern, "swingDivision"_L1, args.value(u"swingDivision").toString());
        if (args.value(u"legato").isBool()) setPatternBool(pattern, "legato"_L1, args.value(u"legato").toBool());
        if (args.value(u"mono").isBool()) setPatternBool(pattern, "mono"_L1, args.value(u"mono").toBool());
        if (args.value(u"midiChannel").isDouble()) pattern = setPatternMidiChannel(pattern, args.value(u"midiChannel").toInt());
        if (args.value(u"pitchSource").isString()) setPatternString(pattern, "pitchSource"_L1, args.value(u"pitchSource").toString());
        if (args.value(u"scale").isString()) setPatternString(pattern, "scale"_L1, args.value(u"scale").toString());
        if (args.value(u"scaleQuantize").isBool()) setPatternBool(pattern, "scaleQuantize"_L1, args.value(u"scaleQuantize").toBool());
        if (args.value(u"noTranspose").isBool()) setPatternBool(pattern, "noTranspose"_L1, args.value(u"noTranspose").toBool());
        if (args.contains(u"key")) {
            if (args.value(u"key").isNull()) setPatternKeyValue(pattern, std::nullopt);
            else if (args.value(u"key").isObject()) pattern = setPatternKey(pattern, args.value(u"key").toObject());
        }
        if (args.value(u"automationMode").isString()) pattern = setPatternAutomationMode(pattern, args.value(u"automationMode").toString());
        if (args.value(u"loopStart").isDouble() || args.value(u"loopEnd").isDouble()) {
            const std::optional<int> start0 =
                args.value(u"loopStart").isDouble() ? std::optional<int>(args.value(u"loopStart").toInt() - 1) : std::nullopt;
            const std::optional<int> endExcl =
                args.value(u"loopEnd").isDouble() ? std::optional<int>(args.value(u"loopEnd").toInt()) : std::nullopt;
            if (start0.has_value() && endExcl.has_value() && *start0 >= *endExcl) {
                return fail(QStringLiteral("loopStart (%1) must be <= loopEnd (%2).").arg(*start0 + 1).arg(*endExcl));
            }
            pattern = setPatternLoop(pattern, start0, endExcl);
        }
        out.setPattern(pc->index, pattern);
        return changed(QJsonObject{{QStringLiteral("ok"), true},
                                   {QStringLiteral("clip"), clipOut(out.doc().clips[pc->index].get())},
                                   {QStringLiteral("settings"), serializePatternSettings(pattern)},
                                   {QStringLiteral("text"), patternToText(pattern, pc->instrument)}});
    }

    // ── 5. add_pattern_rows ─────────────────────────────────────────────────
    if (op == u"add_pattern_rows") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const auto& instrument = pc->instrument;
        const auto inRows = args.value(u"rows").toArray();
        const int curCount = static_cast<int>(pc->pattern.rows.size());
        if (curCount + inRows.size() > kStepPatternMaxRows) {
            return fail(QStringLiteral("Cannot add %1 row(s): pattern already has %2 rows and supports at most %3.")
                            .arg(inRows.size())
                            .arg(curCount)
                            .arg(kStepPatternMaxRows));
        }
        auto pattern = pc->pattern;
        QJsonArray addedIds;
        for (const auto& rv : inRows) {
            const auto rowIn = rv.toObject();
            if (!assertUniqueSubrows(rowIn.value(u"subrows"), &err)) return fail(err);
            const auto present = [&](const char16_t* key) {
                return rowIn.contains(QStringView(key)) && !rowIn.value(QStringView(key)).isUndefined() && !rowIn.value(QStringView(key)).isNull();
            };
            std::optional<StepRowAssignment> assignment;
            std::optional<QString> defaultName;
            if (rowIn.value(u"assignment").isObject()) {
                assignment = payloadAssignment(rowIn.value(u"assignment").toObject(), pc->track, &err);
                if (!assignment) return fail(err);
            } else if (present(u"pad")) {
                if (rowIn.value(u"pad").isDouble()) {
                    assignment = kitAssignment(clampInt(rowIn.value(u"pad").toDouble(), 0, 15));
                } else {
                    const QString padStr = rowIn.value(u"pad").toString();
                    const QString lower = padStr.trimmed().toLower();
                    if (instrument.type == u"drum") {
                        int found = -1;
                        for (int p = 0; p < instrument.padNames.size(); ++p) {
                            if (instrument.padNames.at(p).toLower() == lower) {
                                found = p;
                                break;
                            }
                        }
                        if (found < 0) return fail(QStringLiteral("No drum pad named \"%1\".").arg(padStr));
                        assignment = kitAssignment(found);
                        defaultName = instrument.padNames.at(found);
                    } else {
                        const auto inf = assignmentFromRowName(padStr, instrument);
                        assignment = inf.assignment;
                        defaultName = inf.customName.value_or(padStr);
                    }
                }
            } else if (present(u"pitch")) {
                std::optional<int> pitch;
                if (rowIn.value(u"pitch").isDouble()) pitch = clampInt(rowIn.value(u"pitch").toDouble(), 0, 127);
                else if (rowIn.value(u"pitch").isString()) pitch = parseStepNoteName(rowIn.value(u"pitch").toString());
                if (!pitch) {
                    return fail(QStringLiteral("Invalid pitch \"%1\". Pass an integer 0..127 or a note name like \"C3\".")
                                    .arg(rowIn.value(u"pitch").toVariant().toString()));
                }
                assignment = noteAssignment(*pitch);
            } else if (present(u"degree")) {
                static constexpr std::array<const char*, 7> kDegs{"root", "2nd", "3rd", "4th", "5th", "6th", "7th"};
                const QString deg = rowIn.value(u"degree").isDouble()
                                        ? QString::fromLatin1(kDegs[static_cast<std::size_t>(clampInt(rowIn.value(u"degree").toDouble(), 0, 6))])
                                        : rowIn.value(u"degree").toString();
                const int oct = rowIn.value(u"octave").isDouble() ? clampInt(rowIn.value(u"octave").toDouble(), -2, 8) : 3;
                assignment = degreeAssignment(deg, oct);
            } else if (rowIn.value(u"cc").isDouble()) {
                assignment = automationAssignment(QStringLiteral("cc"), clampInt(rowIn.value(u"cc").toDouble(), 0, 127));
            } else if (rowIn.value(u"param").isString()) {
                const QString param = rowIn.value(u"param").toString();
                const QString lower = param.trimmed().toLower();
                if (lower == u"pitchbend" || lower == u"pitch bend") {
                    assignment = automationAssignment(QStringLiteral("pitchBend"));
                } else if (lower == u"channelpressure" || lower == u"channel pressure") {
                    assignment = automationAssignment(QStringLiteral("channelPressure"));
                } else {
                    const QString did = resolveDeviceId(rowIn.value(u"deviceId").toString(), pc->track, &err);
                    if (!err.isEmpty()) return fail(err);
                    assignment = automationAssignment(QStringLiteral("device"), std::nullopt, did, param);
                }
            } else if (rowIn.value(u"name").isString() && !rowIn.value(u"name").toString().isEmpty()) {
                assignment = assignmentFromRowName(rowIn.value(u"name").toString(), instrument).assignment;
                defaultName = rowIn.value(u"name").toString();
            } else {
                return fail(QStringLiteral("Each row in add_pattern_rows needs one of: assignment, pitch, pad, degree, cc, param, or name."));
            }
            if (!assertAssignmentAllowed(*assignment, pattern, instrument, &err)) return fail(err);

            const QString id = mintRowId(pattern);
            const int patLen = patternValue(pattern, "lengthSteps"_L1).toInt(16);
            int lengthSteps = rowIn.value(u"lengthSteps").isDouble() ? rowIn.value(u"lengthSteps").toInt() : patLen;
            QString stepRate = rowIn.value(u"stepRate").isString() ? rowIn.value(u"stepRate").toString()
                                                                    : patternValue(pattern, "stepRate"_L1).toString(QStringLiteral("1/16"));
            std::optional<schema::List<StepCell>> steps;
            if (rowIn.value(u"text").isString()) {
                const QString rawText = rowIn.value(u"text").toString();
                const QString lineText = rawText.contains(u':')
                                             ? rawText
                                             : QStringLiteral("%1: %2").arg(rowIn.value(u"name").toString(defaultName.value_or(QStringLiteral("Row"))), rawText);
                const auto parsed = parseTextLines(lineText, &err);
                if (!parsed) return fail(err);
                if (!parsed->empty()) {
                    steps = parsed->front().steps;
                    if (!rowIn.value(u"lengthSteps").isDouble()) lengthSteps = static_cast<int>(steps->size());
                    if (!rowIn.value(u"stepRate").isString() && parsed->front().stepRate.has_value()) stepRate = *parsed->front().stepRate;
                }
            }
            if (lengthSteps > patLen) {
                return fail(QStringLiteral("Row lengthSteps (%1) cannot exceed pattern lengthSteps (%2). Resize the pattern length first.")
                                .arg(lengthSteps)
                                .arg(patLen));
            }
            const auto bounds = validateLoopBounds1Based(rowIn.value(u"loopStart"), rowIn.value(u"loopEnd"), lengthSteps, 0, lengthSteps, &err);
            if (!bounds) return fail(err);

            auto partial = partialRow();
            setRowId(partial, id);
            setRowAssignment(partial, *assignment);
            setRowString(partial, "stepRate"_L1, stepRate);
            setRowInt(partial, "lengthSteps"_L1, lengthSteps);
            setRowString(partial, "playback"_L1, rowIn.value(u"playback").isString() ? rowIn.value(u"playback").toString()
                                                                                     : patternValue(pattern, "playback"_L1).toString(QStringLiteral("forward")));
            setRowBool(partial, "mute"_L1, rowIn.value(u"mute").toBool(false));
            setRowBool(partial, "solo"_L1, rowIn.value(u"solo").toBool(false));
            setRowInt(partial, "loopStart"_L1, bounds->loopStart);
            setRowInt(partial, "loopEnd"_L1, bounds->loopEnd);
            setRowInt(partial, "midiChannel"_L1, rowIn.value(u"midiChannel").isDouble() ? rowIn.value(u"midiChannel").toInt()
                                                                                         : patternValue(pattern, "midiChannel"_L1).toInt(1));
            setRowString(partial, "automationMode"_L1, rowIn.value(u"automationMode").isString()
                                                           ? rowIn.value(u"automationMode").toString()
                                                           : patternValue(pattern, "automationMode"_L1).toString(QStringLiteral("latch")));
            QStringList subrows;
            if (rowIn.value(u"subrows").isArray()) {
                for (const auto& s : rowIn.value(u"subrows").toArray()) subrows.append(s.toString());
            } else {
                subrows = defaultSubrows(assignmentType(*assignment));
            }
            setRowSubrows(partial, subrows);
            if (rowIn.value(u"name").isString()) setRowName(partial, rowIn.value(u"name").toString());
            else if (defaultName.has_value()) setRowName(partial, *defaultName);
            if (rowIn.value(u"color").isString()) setRowColor(partial, rowIn.value(u"color").toString());
            if (rowIn.value(u"subrowsExpanded").isBool()) setRowBool(partial, "subrowsExpanded"_L1, rowIn.value(u"subrowsExpanded").toBool());
            if (steps) setRowSteps(partial, *steps);

            setPatternRows(pattern, pattern.rows.push_back(normalizeRow(partial, rowDefaults(pattern))));
            pattern = applyPatternRowSort(pattern, instrument);
            addedIds.append(id);
        }
        out.setPattern(pc->index, pattern);
        QJsonArray rowsOut;
        for (const auto& row : pattern.rows) rowsOut.append(serializePatternRow(row, instrument));
        return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), pc->clip.idOr()},
                                   {QStringLiteral("addedRowIds"), addedIds}, {QStringLiteral("rows"), rowsOut}});
    }

    // ── 6. clear_pattern ────────────────────────────────────────────────────
    if (op == u"clear_pattern") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const QString scopeStr = args.value(u"scope").toString(QStringLiteral("pattern"));
        const QString modeStr = args.value(u"mode").toString();
        auto rows = pc->pattern.rows;
        if (scopeStr == u"steps") {
            if (!args.value(u"row").isString() || !args.contains(u"steps")) {
                return fail(QStringLiteral("clear_pattern with scope \"steps\" requires `row` and `steps`."));
            }
            const auto resolvedRow = resolveRow(pc->pattern, args.value(u"row").toString(), pc->instrument, &err);
            if (!resolvedRow) return fail(err);
            const auto indices = parseStepSelection(
                args.value(u"steps"), rowValue(resolvedRow->row, "lengthSteps"_L1).toInt(static_cast<int>(resolvedRow->row.steps.size())), &err);
            if (!indices) return fail(err);
            rows = rows.set(static_cast<std::size_t>(resolvedRow->index), clearRowSteps(resolvedRow->row, indices, modeStr));
        } else if (scopeStr == u"row") {
            if (!args.value(u"row").isString()) return fail(QStringLiteral("clear_pattern with scope \"row\" requires `row`."));
            const auto resolvedRow = resolveRow(pc->pattern, args.value(u"row").toString(), pc->instrument, &err);
            if (!resolvedRow) return fail(err);
            rows = rows.set(static_cast<std::size_t>(resolvedRow->index), clearRowSteps(resolvedRow->row, std::nullopt, modeStr));
        } else {
            const QString rowType = args.value(u"rowType").toString();
            for (std::size_t i = 0; i < rows.size(); ++i) {
                const bool isNote = isNoteRow(rows[i]);
                if (rowType == u"note" && !isNote) continue;
                if (rowType == u"automation" && isNote) continue;
                rows = rows.set(i, clearRowSteps(rows[i], std::nullopt, modeStr));
            }
        }
        auto pattern = pc->pattern;
        setPatternRows(pattern, std::move(rows));
        out.setPattern(pc->index, pattern);
        return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), pc->clip.idOr()},
                                   {QStringLiteral("text"), patternToText(pattern, pc->instrument)}});
    }

    // ── 7. convert_pattern_to_midi ──────────────────────────────────────────
    if (op == u"convert_pattern_to_midi") {
        const auto idsArr = args.value(u"clipIds").toArray();
        if (idsArr.isEmpty()) return fail(QStringLiteral("convert_pattern_to_midi requires `clipIds`."));
        const double bpm = resolveBpm(doc);
        const double offsetMs = resolveOffsetMs(doc);
        std::vector<PatClip> targets;
        QString err;
        for (const auto& iv : idsArr) {
            auto pc = resolvePatClip(doc, iv.toString(), &err);
            if (!pc) return fail(err);
            if (!checkWritable(doc, pc->clip, &err)) return fail(err);
            targets.push_back(std::move(*pc));
        }
        const schema::List<schema::TimelineChord>* chordsPtr = nullptr;
        const schema::List<schema::TimelineChord> emptyChords;
        for (const auto& box : doc.tracks) {
            const auto& t = box.get();
            if (t.typeOr() != u"chord") continue;
            chordsPtr = t.chords ? &(*t.chords) : &emptyChords;
            break;
        }
        schema::Document tempoDoc;
        tempoDoc.editCold([bpm](auto& cold) {
            schema::TimelineTempo t;
            t.bpm = bpm;
            t.offsetMs = 0.0;
            t.setOmitted(schema::TimelineTempo::Field::TimeSignature, true);
            cold.tempo = schema::Box<schema::TimelineTempo>(std::move(t));
        });
        std::optional<StepKey> docKey;
        if (doc.tempo() && doc.tempo()->get().key) {
            docKey = resolveStepKey(doc.tempo()->get().key->get());
        } else if (const auto key = tempoKeyValue(doc); key.isObject()) {
            docKey = resolveStepKey(key);
        }
        // The JSON test: a `condition` object whose type is not "always".
        const auto conditionNotAlways = [](const StepCell& s) {
            if (!s.condition) {
                const auto raw = s.extras.value(u"condition");
                return raw.isObject() && raw.toObject().value(u"type").toString() != u"always";
            }
            return std::visit([](const auto& c) {
                if constexpr (std::is_same_v<std::decay_t<decltype(c)>, QJsonValue>) {
                    return c.isObject() && c.toObject().value(u"type").toString() != u"always";
                } else {
                    return c.typeOr() != u"always";
                }
            }, s.condition->get());
        };
        QJsonArray converted;
        for (auto& t : targets) {
            const auto curClip = out.doc().clips[t.index].get();
            const auto loopMs = activeLoopMs(t.clip);
            const double inPointMs = curClip.inPointMs.has_value() ? *curClip.inPointMs : curClip.extras.value(u"inPointMs").toDouble(0.0);
            const double phaseRaw = curClip.patternPhaseTicks().has_value()
                                        ? static_cast<double>(*curClip.patternPhaseTicks())
                                        : curClip.extras.value(u"patternPhaseTicks").toDouble(0.0);
            const std::int64_t inPointTicks = std::max<std::int64_t>(0, tickInt64(jsRound(msToTicks(inPointMs, bpm))));
            const std::int64_t phaseTicks = tickInt64(phaseRaw) + inPointTicks;
            bool hasCycleDependentRow = false;
            for (const auto& row : t.pattern.rows) {
                const auto pb = rowValue(row, "playback"_L1).toString();
                if (pb == u"shuffle" || pb == u"random" || pb == u"wander") hasCycleDependentRow = true;
                for (const auto& s : row.steps) {
                    const auto chance = stepValue(s, "chance"_L1);
                    if ((chance.isDouble() && chance.toDouble() < 100.0) || conditionNotAlways(s)) {
                        hasCycleDependentRow = true;
                    }
                }
                if (hasCycleDependentRow) break;
            }
            const bool repeatVaries = loopMs.has_value() &&
                                      (phaseTicks > 0 || patternValue(t.pattern, "pitchSource"_L1).toString() == u"chords" || hasCycleDependentRow);
            const double durMs = t.clip.durationMsOr(0.0);
            const double expandDurMs = repeatVaries ? durMs : loopMs.value_or(durMs);
            const std::int64_t clipLengthTicks = std::max<std::int64_t>(1, tickInt64(jsRound(msToTicks(expandDurMs, bpm))));
            ExpandPatternContext ctx;
            ctx.clipLengthTicks = static_cast<double>(clipLengthTicks);
            ctx.patternPhaseTicks = static_cast<double>(phaseTicks);
            ctx.clipStartDocTick = jsRound(msToTicks(t.clip.startMsOr(0.0) - offsetMs, bpm));
            if (repeatVaries && loopMs.has_value()) {
                ctx.loopLengthTicks = static_cast<double>(std::max<std::int64_t>(1, tickInt64(jsRound(msToTicks(*loopMs, bpm)))));
            }
            if (curClip.patternRowCycles().has_value()) {
                ctx.rowCycles = parsePatternRowCycles(*curClip.patternRowCycles());
            } else if (curClip.extras.value(u"patternRowCycles").isObject()) {
                ctx.rowCycles = parsePatternRowCycles(curClip.extras.value(u"patternRowCycles"));
            }
            QJsonObject rawInstHolder;
            if (t.track) {
                if (t.track->instrument) {
                    ctx.instrument = &t.track->instrument->get();
                } else if (t.track->extras.value(u"instrument").isObject()) {
                    rawInstHolder = t.track->extras.value(u"instrument").toObject();
                    ctx.rawInstrument = &rawInstHolder;
                }
            }
            ctx.chords = chordsPtr;
            ctx.key = docKey;

            const auto expanded = expandPattern(t.pattern, ctx);
            if (expanded.error) return fail(*expanded.error);
            if (!expanded.deviceAutomation.empty() && t.track) {
                if (const auto ti = trackIndexById(out.doc(), t.clip.trackIdOr())) {
                    auto track = out.doc().tracks[*ti].get();
                    track.automation = deriveTrackAutomationFromPatterns(track, std::span<const TimelineClip>(&curClip, 1), &tempoDoc);
                    schema::dropExtrasKey(track.extras, QStringLiteral("automation"));
                    out.setTrack(*ti, std::move(track));
                }
            }
            auto baked = curClip;
            baked.editCold([&](auto& cold) {
                cold.pattern.reset();
                cold.patternPhaseTicks.reset();
                cold.patternRowCycles.reset();
                if (repeatVaries) cold.loopLengthMs.reset();
            });
            schema::dropExtrasKey(baked.extras, QStringLiteral("pattern"));
            schema::dropExtrasKey(baked.extras, QStringLiteral("patternPhaseTicks"));
            schema::dropExtrasKey(baked.extras, QStringLiteral("patternRowCycles"));
            if (repeatVaries) schema::dropExtrasKey(baked.extras, QStringLiteral("loopLengthMs"));
            baked.inPointMs = 0.0;
            schema::dropExtrasKey(baked.extras, QStringLiteral("inPointMs"));
            if (baked.outPointMs.has_value() || baked.extras.contains(u"outPointMs")) {
                baked.outPointMs = repeatVaries ? durMs : loopMs.value_or(durMs);
                schema::dropExtrasKey(baked.extras, QStringLiteral("outPointMs"));
            }
            baked.notes = uniqueBakedEventIds(expanded.notes);
            schema::dropExtrasKey(baked.extras, QStringLiteral("notes"));
            if (!expanded.controllers.empty()) {
                std::vector<schema::MidiControllerLane> ctrls;
                ctrls.reserve(expanded.controllers.size());
                for (auto lane : expanded.controllers) {
                    lane = lane.withPoints(uniqueBakedEventIds(lane.points));
                    ctrls.push_back(std::move(lane));
                }
                baked.controllers = schema::List<schema::MidiControllerLane>(ctrls.begin(), ctrls.end());
            } else {
                baked.controllers.reset();
            }
            schema::dropExtrasKey(baked.extras, QStringLiteral("controllers"));
            out.setClip(t.index, std::move(baked));
            converted.append(clipOut(out.doc().clips[t.index].get()));
        }
        return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clips"), converted}});
    }

    // ── 8. convert_midi_to_pattern ──────────────────────────────────────────
    if (op == u"convert_midi_to_pattern") {
        const auto idsArr = args.value(u"clipIds").toArray();
        if (idsArr.isEmpty()) return fail(QStringLiteral("convert_midi_to_pattern requires `clipIds`."));
        const double bpm = resolveBpm(doc);
        std::vector<std::size_t> targets;
        QString err;
        for (const auto& iv : idsArr) {
            const auto index = resolveMidiClip(doc, iv.toString(), &err);
            if (!index) return fail(err);
            const auto& clip = doc.clips[*index].get();
            if (!checkWritable(doc, clip, &err)) return fail(err);
            if (clip.pattern()) return fail(QStringLiteral("Clip \"%1\" is already a step sequencer pattern region.").arg(clip.nameOr()));
            targets.push_back(*index);
        }
        int totalDropped = 0;
        int totalCollisions = 0;
        QJsonArray conversions;
        QJsonArray clipsOut;
        for (const auto index : targets) {
            auto clip = out.doc().clips[index].get();
            const auto* track = findTrackById(doc, clip.trackIdOr());
            const double inPointMs = clip.inPointMs.has_value() ? *clip.inPointMs : clip.extras.value(u"inPointMs").toDouble(0.0);
            const std::int64_t windowStartTick = std::max<std::int64_t>(0, tickInt64(jsRound(msToTicks(inPointMs, bpm))));
            const double durMs = activeLoopMs(clip).value_or(clip.durationMsOr(0.0));
            const std::int64_t clipLengthTicks = std::max<std::int64_t>(1, tickInt64(jsRound(msToTicks(durMs, bpm))));
            MidiToPatternOptions opts;
            opts.clipLengthTicks = static_cast<double>(clipLengthTicks);
            opts.windowStartTick = static_cast<double>(windowStartTick);
            opts.seed = static_cast<double>(seedForClipId(clip.idOr()));
            opts.name = clip.nameOr();
            if (args.value(u"stepRate").isString()) opts.stepRate = args.value(u"stepRate").toString();
            QJsonObject rawInstHolder;
            if (track) {
                if (track->instrument) {
                    opts.instrument = &track->instrument->get();
                } else if (track->extras.value(u"instrument").isObject()) {
                    rawInstHolder = track->extras.value(u"instrument").toObject();
                    opts.rawInstrument = &rawInstHolder;
                }
            }
            const auto res = midiToPattern(clip.notes.value_or(schema::List<schema::MidiNote>{}),
                                           clip.controllers.value_or(schema::List<schema::MidiControllerLane>{}), opts);
            if (res.error) return fail(*res.error);
            const auto pat = res.pattern.value_or(StepPattern{});
            clip.notes.reset();
            clip.controllers.reset();
            clip.inPointMs = 0.0;
            clip.editCold([&](auto& cold) {
                cold.patternPhaseTicks.reset();
                cold.pattern = schema::Box<StepPattern>(pat);
            });
            schema::dropExtrasKey(clip.extras, QStringLiteral("notes"));
            schema::dropExtrasKey(clip.extras, QStringLiteral("controllers"));
            schema::dropExtrasKey(clip.extras, QStringLiteral("patternPhaseTicks"));
            schema::dropExtrasKey(clip.extras, QStringLiteral("inPointMs"));
            schema::dropExtrasKey(clip.extras, QStringLiteral("pattern"));
            const QString clipId = clip.idOr();
            out.setClip(index, std::move(clip));
            totalDropped += res.droppedNotes;
            totalCollisions += res.mergedCollisions;
            conversions.append(QJsonObject{{QStringLiteral("clipId"), clipId},
                                           {QStringLiteral("droppedNotes"), res.droppedNotes},
                                           {QStringLiteral("collisions"), res.mergedCollisions},
                                           {QStringLiteral("stepRate"), pat.stepRateOr()},
                                           {QStringLiteral("lengthSteps"), static_cast<qint64>(pat.lengthStepsOr())},
                                           {QStringLiteral("rowCount"), static_cast<qint64>(pat.rows.size())}});
            clipsOut.append(clipOut(out.doc().clips[index].get()));
        }
        return changed(QJsonObject{{QStringLiteral("ok"), true},
                                   {QStringLiteral("droppedNotes"), totalDropped},
                                   {QStringLiteral("collisions"), totalCollisions},
                                   {QStringLiteral("conversions"), conversions},
                                   {QStringLiteral("clips"), clipsOut}});
    }

    // A library pattern: the factory and user files are JSON.
    const auto libraryPattern = [](const QJsonObject& pattern) {
        return normalizePattern(StepPattern::fromJson(pattern));  // json-boundary: the step pattern library is JSON files
    };

    // ── 9. apply_step_pattern ───────────────────────────────────────────────
    if (op == u"apply_step_pattern") {
        const QString clipIdArg = args.value(u"clipId").toString();
        const QString trackIdArg = args.value(u"trackId").toString();
        if (clipIdArg.isEmpty() && trackIdArg.isEmpty()) {
            return fail(QStringLiteral(
                "apply_step_pattern requires either `clipId` (existing clip) or `trackId` (create a new pattern region)."));
        }
        const QString ref = args.value(u"pattern").toString();
        const auto entryOpt = findFactoryEntry(ref);
        if (!entryOpt) return fail(QStringLiteral("No step pattern or template found matching \"%1\".").arg(ref));
        const auto& entry = *entryOpt;
        StepPattern loaded = libraryPattern(entry.value(u"pattern").toObject());
        if (args.value(u"useProjectKey").toBool(false)) {
            if (const auto projKey = tempoKeyValue(doc); projKey.isObject()) {
                const auto k = resolveStepKey(projKey);
                loaded = setPatternKey(loaded, QJsonObject{{QStringLiteral("tonic"), k.tonic}, {QStringLiteral("mode"), QString::fromStdString(k.mode)}});
            }
        }
        QString err;
        if (!clipIdArg.isEmpty()) {
            const auto index = resolveMidiClip(doc, clipIdArg, &err);
            if (!index) return fail(err);
            auto clip = doc.clips[*index].get();
            if (!checkWritable(doc, clip, &err)) return fail(err);
            const bool hasNotes = clip.notes ? !clip.notes->empty() : !clip.extras.value(u"notes").toArray().isEmpty();
            if (!clip.pattern() && hasNotes) {
                return fail(QStringLiteral(
                                "Clip \"%1\" already holds MIDI notes. Convert it with convert_midi_to_pattern or pass "
                                "trackId to create a new pattern region.")
                                .arg(clip.nameOr()));
            }
            const auto existingSeed = clip.pattern() ? patternValue(clip.pattern()->get(), "seed"_L1) : QJsonValue();
            setPatternInt(loaded, "seed"_L1,
                          existingSeed.isDouble() ? static_cast<std::int64_t>(existingSeed.toDouble())
                                                  : static_cast<std::int64_t>(seedForClipId(clip.idOr())));
            clip.notes.reset();
            clip.controllers.reset();
            clip.extras.remove(QStringLiteral("notes"));
            clip.extras.remove(QStringLiteral("controllers"));
            setClipPattern(clip, loaded);
            out.setClip(*index, clip);
            return changed(QJsonObject{{QStringLiteral("ok"), true},
                                       {QStringLiteral("clip"), clipOut(out.doc().clips[*index].get())},
                                       {QStringLiteral("appliedPattern"), entry.value(u"name")},
                                       {QStringLiteral("source"), QStringLiteral("factory")},
                                       {QStringLiteral("text"), patternToText(loaded, instrumentView(findTrackById(doc, clip.trackIdOr())))}});
        }

        const auto trackIndex = resolveMidiTrack(doc, trackIdArg, &err);
        if (!trackIndex) return fail(err);
        const auto& track = doc.tracks[*trackIndex].get();
        if (track.lockedOr(false)) return fail(QStringLiteral("Track \"%1\" is locked.").arg(track.nameOr()));
        const QString trackId = track.idOr();
        if (args.contains(u"atBar") && args.contains(u"atMs")) return fail(QStringLiteral("Use atBar or atMs, never both."));
        if (args.contains(u"atBar") && (!args.value(u"atBar").isDouble() || args.value(u"atBar").toDouble() < 1 ||
            std::floor(args.value(u"atBar").toDouble()) != args.value(u"atBar").toDouble())) return fail(QStringLiteral("atBar must be a positive integer."));
        const double startMs = args.value(u"atBar").isDouble()
            ? resolveOffsetMs(doc) + (args.value(u"atBar").toDouble() - 1) * barDurationMs(doc)
            : (args.value(u"atMs").isDouble() ? std::max(0.0, args.value(u"atMs").toDouble()) : trackEndMs(doc, trackId));
        static constexpr std::array presetChunks
#include "midi/StepInstrumentPresets.inc"
            ;
        QByteArray presetJson;
        for (const auto chunk : presetChunks) presetJson.append(chunk.data(), static_cast<qsizetype>(chunk.size()));
        const auto instrumentLibrary = QJsonDocument::fromJson(presetJson).object();  // json-boundary: the instrument preset library is JSON
        const bool emptyTrack = std::ranges::none_of(doc.clips, [&](const auto& box) { return box.get().trackIdOr() == trackId; });
        const bool noInstrument = !track.instrument && !track.extras.contains(u"instrument");
        const auto defaultInstrument = schema::fromJson_MidiInstrument(instrumentLibrary.value(u"defaultInstrument"));  // json-boundary: the instrument preset library is JSON
        bool instrumentApplied = false;
        TimelineTrack appliedTrack = track;
        if (emptyTrack && (noInstrument || (track.instrument && track.instrument->get() == defaultInstrument))) {
            for (const auto& value : instrumentLibrary.value(u"presets").toArray()) {
                const auto preset = value.toObject();
                if (preset.value(u"id") != entry.value(u"instrumentPreset")) continue;
                appliedTrack.instrument = schema::Box<schema::MidiInstrument>(schema::fromJson_MidiInstrument(preset.value(u"instrument")));  // json-boundary: the instrument preset library is JSON
                appliedTrack.extras.remove(QStringLiteral("instrument"));
                out.setTrack(*trackIndex, appliedTrack);
                instrumentApplied = true;
                break;
            }
        }
        const double bars = args.value(u"bars").isDouble() ? std::max(0.25, args.value(u"bars").toDouble()) : 1.0;
        const double durationMs = std::max(1.0, jsRound(bars * barDurationMs(doc)));
        const QString newClipId = mintId(newId);
        setPatternInt(loaded, "seed"_L1, static_cast<std::int64_t>(seedForClipId(newClipId)));
        auto newClip = newPatternClip(newClipId, trackId, entry.value(u"name").toString(), startMs, durationMs, loaded);
        const auto clipResult = clipOut(newClip);
        out.edit().clips = out.doc().clips.push_back(schema::Box<TimelineClip>(std::move(newClip)));
        out.growDuration(startMs + durationMs);
        QJsonObject response{{QStringLiteral("ok"), true},
                             {QStringLiteral("clip"), clipResult},
                             {QStringLiteral("appliedPattern"), entry.value(u"name")},
                             {QStringLiteral("source"), QStringLiteral("factory")},
                             {QStringLiteral("text"), patternToText(loaded, instrumentView(&appliedTrack))}};
        if (instrumentApplied) {
            response.insert("instrumentApplied", true);
            response.insert("instrumentPreset", entry.value(u"instrumentPreset"));
            response.insert("track", appliedTrack.toJson());  // json-boundary: tool result for the agent
        }
        return changed(response);
    }

    // ── list_step_patterns (SQ43, SQ54). Native sessions hold factory entries only. ──
    if (op == u"list_step_patterns") {
        const QString q = args.value(u"query").toString().trimmed().toLower();
        const QString kind = args.value(u"kind").toString();
        const QString cat = args.value(u"category").toString().trimmed().toLower();
        // A folder filter selects user entries only (TS lists no factory entry then).
        const bool folderFilter = !args.value(u"folder").toString().trimmed().isEmpty();
        QJsonArray entries;
        for (const auto& ev : folderFilter ? QJsonArray{} : factoryStepPatternLibrary()) {
            const auto e = ev.toObject();
            const QString eKind = e.value(u"kind").toString(QStringLiteral("pattern"));
            if (!kind.isEmpty() && eKind != kind) continue;
            if (!cat.isEmpty() && e.value(u"category").toString().toLower() != cat) continue;
            if (!q.isEmpty()) {
                QStringList hay{e.value(u"id").toString(), e.value(u"name").toString(), e.value(u"category").toString()};
                for (const auto& t : e.value(u"tags").toArray()) hay.append(t.toString());
                if (!hay.join(u' ').toLower().contains(q)) continue;
            }
            QJsonObject item{{QStringLiteral("id"), e.value(u"id")}, {QStringLiteral("name"), e.value(u"name")},
                             {QStringLiteral("kind"), eKind}, {QStringLiteral("category"), e.value(u"category")},
                             {QStringLiteral("tags"), e.value(u"tags")}, {QStringLiteral("source"), QStringLiteral("factory")}};
            if (e.value(u"instrumentPreset").isString()) item.insert(QStringLiteral("instrumentPreset"), e.value(u"instrumentPreset"));
            entries.append(item);
        }
        const auto folderArg = cleanFolder(args.value(u"folder").toString());
        for (const auto& f : userPatternFiles()) {
            const auto& e = f.entry;
            const QString eKind = e.value(u"kind").toString(QStringLiteral("pattern"));
            if (!kind.isEmpty() && eKind != kind) continue;
            if (!cat.isEmpty() && e.value(u"category").toString().toLower() != cat) continue;
            if (folderFilter && (!folderArg || f.folder.compare(*folderArg, Qt::CaseInsensitive) != 0)) continue;
            if (!q.isEmpty()) {
                QStringList hay{e.value(u"id").toString(), e.value(u"name").toString(), e.value(u"category").toString(), f.folder};
                if (!hay.join(u' ').toLower().contains(q)) continue;
            }
            entries.append(QJsonObject{{QStringLiteral("id"), e.value(u"id")}, {QStringLiteral("name"), e.value(u"name")},
                                       {QStringLiteral("kind"), eKind}, {QStringLiteral("category"), e.value(u"category")},
                                       {QStringLiteral("tags"), e.value(u"tags")}, {QStringLiteral("source"), QStringLiteral("user")},
                                       {QStringLiteral("folder"), f.folder}});
        }
        QJsonArray folders;
        for (const QString& k : {QStringLiteral("pattern"), QStringLiteral("template")}) {
            if (!kind.isEmpty() && k != kind) continue;
            for (const auto& name : userPatternFolders(k)) {
                if (!folders.contains(QJsonValue(name))) folders.append(name);
            }
        }
        return done(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("entries"), entries}, {QStringLiteral("folders"), folders}});
    }

    // ── Library folders and moves (SQ43, SQ44). Without a library root they fail like TS. ──
    if (op == u"create_step_pattern_folder" || op == u"rename_step_pattern_folder" || op == u"delete_step_pattern_folder") {
        if (userLibraryRoot().isEmpty()) return fail(QStringLiteral("This session's step pattern library does not support folder operations."));
        const QString kind = args.value(u"kind").toString(QStringLiteral("pattern"));
        const QDir base(kindRootDir(kind));
        if (op == u"create_step_pattern_folder") {
            const auto parent = cleanFolder(args.value(u"parentFolder").toString());
            const auto name = cleanFolder(args.value(u"name").toString());
            if (!parent || !name || name->isEmpty() || name->contains(u'/')) return fail(QStringLiteral("Folder name must be one plain name."));
            const auto rel = parent->isEmpty() ? *name : *parent + u'/' + *name;
            if (!containedPath(base.filePath(rel))) return fail(QStringLiteral("folder must stay inside the library."));
            if (QFileInfo::exists(base.filePath(rel))) return fail(QStringLiteral("Folder \"%1\" already exists.").arg(rel));
            if (!QDir().mkpath(base.filePath(rel))) return fail(QStringLiteral("Could not create folder \"%1\".").arg(rel));
            return done(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("folder"), rel}});
        }
        const auto folder = cleanFolder(args.value(u"folder").toString());
        if (!folder || folder->isEmpty() || !containedPath(base.filePath(*folder)) || !QFileInfo(base.filePath(*folder)).isDir()) {
            return fail(QStringLiteral("No %1 folder \"%2\".").arg(kind, args.value(u"folder").toString()));
        }
        if (op == u"rename_step_pattern_folder") {
            const auto name = cleanFolder(args.value(u"newName").toString());
            if (!name || name->isEmpty() || name->contains(u'/')) return fail(QStringLiteral("newName must be one plain name."));
            const auto parent = QFileInfo(*folder).path();
            const auto rel = parent == u"." ? *name : parent + u'/' + *name;
            if (!containedPath(base.filePath(rel))) return fail(QStringLiteral("folder must stay inside the library."));
            if (QFileInfo::exists(base.filePath(rel)) && !sameFile(base.filePath(*folder), base.filePath(rel))) return fail(QStringLiteral("Folder \"%1\" already exists.").arg(rel));
            if (!QDir().rename(base.filePath(*folder), base.filePath(rel))) return fail(QStringLiteral("Could not rename folder \"%1\".").arg(*folder));
            return done(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("folder"), rel}});
        }
        if (!QDir(base.filePath(*folder)).isEmpty(QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot)) return fail(QStringLiteral("Folder \"%1\" is not empty. Move or delete its patterns first.").arg(*folder));
        if (!base.rmdir(*folder)) return fail(QStringLiteral("Could not delete folder \"%1\".").arg(*folder));
        return done(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("deleted"), *folder}});
    }
    if (op == u"move_step_pattern") {
        if (userLibraryRoot().isEmpty()) return fail(QStringLiteral("This session's step pattern library does not support moving patterns between folders."));
        const auto found = findUserPattern(args.value(u"pattern").toString());
        if (!found) return fail(QStringLiteral("No saved step pattern \"%1\".").arg(args.value(u"pattern").toString()));
        const auto folder = cleanFolder(args.value(u"folder").toString());
        if (!folder) return fail(QStringLiteral("folder must stay inside the library."));
        const QString kind = found->entry.value(u"kind").toString(QStringLiteral("pattern"));
        const auto target = QDir(QDir(kindRootDir(kind)).filePath(*folder)).filePath(QFileInfo(found->path).fileName());
        if (!containedPath(target)) return fail(QStringLiteral("folder must stay inside the library."));
        if (target != found->path && !sameFile(target, found->path)) {
            if (QFileInfo::exists(target)) return fail(QStringLiteral("Folder \"%1\" already holds a pattern with that name.").arg(*folder));
            if (!QDir().mkpath(QFileInfo(target).path()) || !QFile::rename(found->path, target)) return fail(QStringLiteral("Could not move the pattern."));
        }
        return done(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("id"), found->entry.value(u"id")}, {QStringLiteral("folder"), *folder}});
    }

    // ── learn_pattern_row (SQ38): add a row for an unknown sound, or reassign one ──
    if (op == u"learn_pattern_row") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const bool assign = args.value(u"mode").toString() == u"assign";
        if (assign && !args.contains(u"row")) return fail(QStringLiteral("row is required for mode assign."));
        const auto& pattern = pc->pattern;
        const auto& instrument = pc->instrument;
        QJsonObject assignment;  // the learned assignment, as a payload for the follow-up op
        std::optional<StepRow> known;
        if (args.contains(u"pitch")) {
            const int pitch = args.value(u"pitch").toInt();
            int storedPitch = pitch;
            if (patternValue(pattern, "pitchSource"_L1).toString() == u"key" && !patternValue(pattern, "noTranspose"_L1).toBool(false)) {
                const auto docKey = doc.extras.value(u"key");
                const auto pk = patternKey(pattern);
                const auto projectKey = docKey.isNull() || docKey.isUndefined() ? pk : resolveStepKey(docKey);
                storedPitch = std::clamp(pitch - shortestTonicDelta(pk.tonic, projectKey.tonic), 0, 127);
            }
            assignment = QJsonObject{{QStringLiteral("type"), QStringLiteral("note")}, {QStringLiteral("pitch"), storedPitch}};
            // A kit track learns the pad that plays this pitch.
            if (instrument.type == u"drum") {
                for (int pad = 0; pad < instrument.padNames.size(); ++pad) {
                    if (const auto p = learnedPitch(kitAssignment(pad), pattern, instrument, doc); p && *p == pitch) {
                        assignment = QJsonObject{{QStringLiteral("type"), QStringLiteral("kit")}, {QStringLiteral("pad"), pad}};
                        break;
                    }
                }
            }
            for (const auto& r : pattern.rows) {
                if (!isNoteRow(r)) continue;
                if (const auto p = learnedPitch(r.assignment, pattern, instrument, doc); p && *p == pitch) {
                    known = r;
                    break;
                }
            }
        } else if (args.value(u"controller").isObject()) {
            const auto target = args.value(u"controller").toObject();
            const auto kind = target.value(u"kind").toString();
            if (kind == u"cc") {
                if (!isWholeIn(target.value(u"cc"), 0, 127)) return fail(QStringLiteral("controller.cc must be an integer 0..127."));
            } else if (kind != u"pitchBend" && kind != u"channelPressure") {
                return fail(QStringLiteral("controller.kind must be cc, pitchBend or channelPressure."));
            }
            const QJsonObject cleanTarget = kind == u"cc" ? QJsonObject{{QStringLiteral("kind"), kind}, {QStringLiteral("cc"), target.value(u"cc").toInt()}}
                                                          : QJsonObject{{QStringLiteral("kind"), kind}};
            assignment = QJsonObject{{QStringLiteral("type"), QStringLiteral("automation")}, {QStringLiteral("target"), cleanTarget}};
            const auto typedAssignment = schema::fromJson_StepRowAssignment(assignment);  // json-boundary: the payload's controller
            for (const auto& r : pattern.rows) {
                if (r.has(StepRow::Field::Assignment) && r.assignment == typedAssignment) {
                    known = r;
                    break;
                }
            }
        } else {
            return fail(QStringLiteral("pitch or controller is required."));
        }
        const QString clipId = pc->clip.idOr();
        if (assign) {
            auto result = runStepPatternOpImpl(base, QStringLiteral("set_pattern_row"),
                                               QJsonObject{{QStringLiteral("clipId"), clipId}, {QStringLiteral("row"), args.value(u"row")},
                                                           {QStringLiteral("assignment"), assignment}},
                                               newId);
            if (result.ok) result.result.insert(QStringLiteral("added"), false);
            return result;
        }
        if (known) {
            return done(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), clipId}, {QStringLiteral("added"), false},
                                    {QStringLiteral("row"), serializePatternRow(*known, instrument)}});
        }
        QSet<QString> before;
        for (const auto& r : pattern.rows) before.insert(rowValue(r, "id"_L1).toString());
        auto result = runStepPatternOpImpl(base, QStringLiteral("add_pattern_rows"),
                                           QJsonObject{{QStringLiteral("clipId"), clipId},
                                                       {QStringLiteral("rows"), QJsonArray{QJsonObject{{QStringLiteral("assignment"), assignment}}}}},
                                           newId);
        if (!result.ok || !result.root) return result;
        const auto* clip = app::findClip(result.root, pc->clip.idOr());
        if (clip && clip->pattern()) {
            for (const auto& r : clip->pattern()->get().rows) {
                if (!before.contains(rowValue(r, "id"_L1).toString())) {
                    result.result = QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), clipId}, {QStringLiteral("added"), true},
                                                {QStringLiteral("row"), serializePatternRow(r, instrument)}};
                }
            }
        }
        return result;
    }

    // ── step_record (SQ40): one chord at one step, missing rows added as in Learn ──
    if (op == u"step_record") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const QString clipId = pc->clip.idOr();
        const int step = args.value(u"step").toInt();
        const int length = patternValue(pc->pattern, "lengthSteps"_L1).toInt(16);
        if (step > length) return fail(QStringLiteral("step %1 is past the pattern length %2.").arg(step).arg(length));
        QJsonObject values{{QStringLiteral("on"), true}};
        if (args.contains(u"velocity")) values.insert(QStringLiteral("velocity"), args.value(u"velocity").toInt());
        schema::Root current = base;
        bool any = false;
        QJsonArray rowIds;
        for (const auto& pv : args.value(u"pitches").toArray()) {
            const auto learned = runStepPatternOpImpl(current, QStringLiteral("learn_pattern_row"),
                                                      QJsonObject{{QStringLiteral("clipId"), clipId}, {QStringLiteral("pitch"), pv.toInt()}}, newId);
            if (!learned.ok) return learned;
            if (learned.root) current = learned.root;
            const auto learnedRow = learned.result.value(u"row").toObject();
            const auto rowId = learnedRow.value(u"id").toString();
            const int rowLength = learnedRow.value(u"lengthSteps").toInt(length);
            const int rowStep = (step - 1) % rowLength + 1;
            const auto set = runStepPatternOpImpl(current, QStringLiteral("set_steps"),
                                                  QJsonObject{{QStringLiteral("clipId"), clipId}, {QStringLiteral("row"), rowId},
                                                              {QStringLiteral("steps"), QJsonArray{rowStep}}, {QStringLiteral("values"), values}},
                                                  newId);
            if (!set.ok) return set;
            if (set.root) current = set.root;
            any = any || learned.root || set.root;
            rowIds.append(rowId);
        }
        return StepPatternOpOutcome{true, any ? current : schema::Root{},
                                    QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), clipId}, {QStringLiteral("rows"), rowIds},
                                                {QStringLiteral("nextStep"), step % length + 1}},
                                    {}};
    }

    const auto startMsFor = [&](const QString& trackId, QString* error) -> std::optional<double> {
        if (args.contains(u"atBar") && args.contains(u"atMs")) {
            *error = QStringLiteral("Use atBar or atMs, never both.");
            return std::nullopt;
        }
        if (args.contains(u"beat") && !args.contains(u"atBar")) {
            *error = QStringLiteral("beat needs atBar.");
            return std::nullopt;
        }
        if (args.value(u"atBar").isDouble()) {
            const double beatUnit = beatUnitOf(doc);
            const double beatMs = (60000.0 / resolveBpm(doc)) * (4.0 / (beatUnit > 0.0 ? beatUnit : 4.0));
            return resolveOffsetMs(doc) + (args.value(u"atBar").toDouble() - 1) * barDurationMs(doc) +
                   (args.value(u"beat").toDouble(1) - 1) * beatMs;
        }
        if (args.value(u"atMs").isDouble()) return args.value(u"atMs").toDouble();
        return trackEndMs(doc, trackId);
    };

    // ── create_pattern_region (SQ1, SQ49) ───────────────────────────────────
    if (op == u"create_pattern_region") {
        QString err;
        const auto trackIndex = resolveMidiTrack(doc, args.value(u"trackId").toString(), &err);
        if (!trackIndex) return fail(err);
        const auto& track = doc.tracks[*trackIndex].get();
        if (track.lockedOr(false)) return fail(QStringLiteral("Track \"%1\" is locked.").arg(track.nameOr()));
        const auto startMs = startMsFor(track.idOr(), &err);
        if (!startMs) return fail(err);
        const double durationMs = std::max(1.0, jsRound(args.value(u"bars").toDouble(1.0) * barDurationMs(doc)));
        const QString clipId = mintId(newId);
        const auto seed = static_cast<std::int64_t>(seedForClipId(clipId));
        const auto instrument = instrumentView(&track);
        const QString name = args.value(u"name").toString();
        const auto withSeed = [&](StepPattern p) {
            setPatternInt(p, "seed"_L1, seed);
            return normalizePattern(p);
        };
        const auto defaultPattern = [&] {
            auto p = partialPattern();
            setPatternString(p, "name"_L1, name.isEmpty() ? QStringLiteral("Pattern") : name);
            setPatternRows(p, defaultRowsForTrack(track));
            return withSeed(p);
        };
        StepPattern pattern;
        if (args.contains(u"template")) {
            if (args.value(u"template").toString().trimmed().toLower() == u"track default") {
                pattern = track.stepTemplate ? withSeed(track.stepTemplate->get()) : defaultPattern();
            } else {
                const auto entry = findFactoryEntry(args.value(u"template").toString());
                if (!entry) return fail(QStringLiteral("No step pattern or template found matching \"%1\".").arg(args.value(u"template").toString()));
                auto withEntrySeed = entry->value(u"pattern").toObject();
                withEntrySeed.insert(QStringLiteral("seed"), static_cast<double>(seed));
                pattern = libraryPattern(withEntrySeed);
            }
            if (args.contains(u"text")) {
                const auto merged = applyPatternTextToPattern(pattern, args.value(u"text").toString(), QStringLiteral("merge"), instrument, &err);
                if (!merged) return fail(err);
                pattern = *merged;
            }
        } else if (args.contains(u"text")) {
            const auto parsed = patternFromText(args.value(u"text").toString(), name.isEmpty() ? QStringLiteral("Pattern") : name,
                                                static_cast<double>(seed), QStringLiteral("1/16"), instrument, &err);
            if (!parsed) return fail(err);
            pattern = *parsed;
        } else if (track.stepTemplate) {
            auto tpl = track.stepTemplate->get();
            if (!name.isEmpty()) setPatternString(tpl, "name"_L1, name);
            pattern = withSeed(tpl);
        } else {
            pattern = defaultPattern();
        }
        if (!name.isEmpty()) setPatternString(pattern, "name"_L1, name);
        auto clip = newPatternClip(clipId, track.idOr(), name.isEmpty() ? patternValue(pattern, "name"_L1).toString() : name, *startMs,
                                   durationMs, pattern);
        const auto clipResult = clipOut(clip);
        out.edit().clips = out.doc().clips.push_back(schema::Box<TimelineClip>(std::move(clip)));
        out.growDuration(*startMs + durationMs);
        return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clip"), clipResult},
                                   {QStringLiteral("pattern"), patternSummary(pattern)}, {QStringLiteral("text"), patternToText(pattern, instrument)}});
    }

    // ── separate_pattern_rows (SQ22, SQ49) ──────────────────────────────────
    if (op == u"separate_pattern_rows") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const auto& clip = pc->clip;
        const auto& rows = pc->pattern.rows;
        if (rows.empty()) return fail(QStringLiteral("Pattern \"%1\" has no rows to separate.").arg(clip.nameOr()));
        std::optional<std::size_t> srcIdx;
        for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
            if (doc.tracks[i].get().idOr() == clip.trackIdOr()) srcIdx = i;
        }
        if (!srcIdx) return fail(QStringLiteral("Source track \"%1\" not found.").arg(clip.trackIdOr()));
        const auto& srcTrack = doc.tracks[*srcIdx].get();
        const bool anySolo = std::ranges::any_of(rows, [](const StepRow& r) { return rowValue(r, "solo"_L1).toBool(false); });
        std::vector<TimelineTrack> newTracks;
        std::vector<TimelineClip> newClips;
        for (const auto& row : rows) {
            const QString name = rowLabel(row, pc->instrument);
            const QString trackId = mintId(newId);
            TimelineTrack track;
            track.id = trackId;
            track.type = schema::TimelineTrackType::Midi;
            track.name = name;
            track.index = 0;
            track.visible = true;
            track.locked = false;
            track.instrument = srcTrack.instrument;
            track.volumeDb = srcTrack.volumeDb;
            track.pan = srcTrack.pan;
            track.effects = srcTrack.effects;
            track.folderId = srcTrack.folderId;
            track.musicRole = srcTrack.musicRole;
            for (const auto key : {"instrument"_L1, "volumeDb"_L1, "pan"_L1, "effects"_L1, "folderId"_L1, "musicRole"_L1}) {
                if (srcTrack.extras.contains(key)) track.extras.insert(QString(key), srcTrack.extras.value(key));
            }
            auto cloned = row;
            if (anySolo) {
                setRowBool(cloned, "mute"_L1, !rowValue(row, "solo"_L1).toBool(false));
                setRowBool(cloned, "solo"_L1, false);
            }
            auto oneRow = pc->pattern;
            setPatternString(oneRow, "name"_L1, name);
            setPatternRows(oneRow, schema::List<StepRow>{cloned});

            using F = TimelineClip::Field;
            TimelineClip nc;
            nc.omittedFields_.set();
            nc.id = mintId(newId);
            nc.trackId = trackId;
            nc.locked = false;
            // Document normalization gives every clip a `versions` list.
            for (const auto field : {F::Id, F::TrackId, F::Name, F::Locked, F::Versions}) nc.setOmitted(field, false);
            const auto copyBit = [&](F field, auto member) {
                nc.*member = clip.*member;
                nc.setOmitted(field, !clip.has(field));
            };
            copyBit(F::StartMs, &TimelineClip::startMs);
            copyBit(F::DurationMs, &TimelineClip::durationMs);
            copyBit(F::MediaType, &TimelineClip::mediaType);
            copyBit(F::SourceType, &TimelineClip::sourceType);
            copyBit(F::Status, &TimelineClip::status);
            nc.inPointMs = clip.inPointMs;
            nc.outPointMs = clip.outPointMs;
            const auto rowId = rowValue(row, "id"_L1).toString();
            const auto cycles = clip.patternRowCycles() ? clip.patternRowCycles()->toObject().value(rowId) : clip.extras.value(u"patternRowCycles").toObject().value(rowId);
            nc.editCold([&](auto& cold) {
                const auto& src = clip.cold();
                cold.name = name;
                cold.pattern = schema::Box<StepPattern>(oneRow);
                cold.loopLengthMs = src.loopLengthMs;
                cold.transpose = src.transpose;
                cold.velocityOffset = src.velocityOffset;
                cold.quantize = src.quantize;
                cold.harmony = src.harmony;
                cold.patternPhaseTicks = src.patternPhaseTicks;
                if (cycles.isObject()) cold.patternRowCycles = QJsonValue(QJsonObject{{rowId, cycles}});
            });
            for (const auto key : {"startMs"_L1, "durationMs"_L1, "inPointMs"_L1, "outPointMs"_L1, "mediaType"_L1, "sourceType"_L1, "status"_L1,
                                   "loopLengthMs"_L1, "transpose"_L1, "velocityOffset"_L1, "quantize"_L1, "harmony"_L1, "patternPhaseTicks"_L1}) {
                if (clip.extras.contains(key)) nc.extras.insert(QString(key), clip.extras.value(key));
            }
            newTracks.push_back(std::move(track));
            newClips.push_back(std::move(nc));
        }
        auto& next = out.edit();
        schema::Rows<TimelineTrack> nextTracks;
        QSet<QString> newIds;
        for (const auto& t : newTracks) newIds.insert(t.id);
        for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
            nextTracks = nextTracks.push_back(doc.tracks[i]);
            if (i == *srcIdx) {
                for (const auto& t : newTracks) nextTracks = nextTracks.push_back(schema::Box<TimelineTrack>(t));
            }
        }
        QJsonArray tracksOut;
        for (std::size_t i = 0; i < nextTracks.size(); ++i) {
            const auto& t = nextTracks[i].get();
            if (!t.has(TimelineTrack::Field::Index) || t.index != static_cast<std::int64_t>(i)) {
                nextTracks = nextTracks.set(i, schema::Box<TimelineTrack>(t.withIndex(static_cast<std::int64_t>(i))));
            }
            if (newIds.contains(nextTracks[i].get().idOr())) tracksOut.append(trackOut(nextTracks[i].get()));
        }
        next.tracks = nextTracks;
        next.clips = next.clips.erase(pc->index);
        QJsonArray clipsOut;
        for (auto& c : newClips) {
            clipsOut.append(clipOut(c));
            next.clips = next.clips.push_back(schema::Box<TimelineClip>(std::move(c)));
        }
        return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("removedClipId"), clip.idOr()},
                                   {QStringLiteral("tracks"), tracksOut}, {QStringLiteral("clips"), clipsOut}});
    }

    // ── set_track_step_template (SQ45, SQ54) ────────────────────────────────
    if (op == u"set_track_step_template") {
        QString err;
        const auto trackIndex = resolveMidiTrack(doc, args.value(u"trackId").toString(), &err);
        if (!trackIndex) return fail(err);
        auto track = doc.tracks[*trackIndex].get();
        if (track.lockedOr(false)) return fail(QStringLiteral("Track \"%1\" is locked.").arg(track.nameOr()));
        QJsonObject response{{QStringLiteral("ok"), true}};
        track.extras.remove(QStringLiteral("stepTemplate"));
        if (args.value(u"clear").toBool(false)) {
            track.stepTemplate.reset();
            response.insert(QStringLiteral("cleared"), true);
        } else {
            if (!args.contains(u"fromClipId")) return fail(QStringLiteral("set_track_step_template requires `fromClipId` or `clear: true`."));
            const auto pc = resolvePatClip(doc, args.value(u"fromClipId").toString(), &err);
            if (!pc) return fail(err);
            const auto tpl = stripPatternSteps(pc->pattern);
            track.stepTemplate = schema::Box<StepPattern>(tpl);
            response.insert(QStringLiteral("rowCount"), static_cast<qint64>(tpl.rows.size()));
        }
        out.setTrack(*trackIndex, track);
        response.insert(QStringLiteral("track"), trackOut(track));
        return changed(response);
    }

    // ── save_step_pattern (SQ44, SQ54): without a library the result carries the pattern ──
    if (op == u"save_step_pattern") {
        QString err;
        const auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        const QString kind = args.value(u"kind").toString();
        const QString name = args.value(u"name").toString().trimmed();
        auto savedPattern = kind == u"template" ? stripPatternSteps(pc->pattern) : pc->pattern;
        setPatternString(savedPattern, "name"_L1, name);
        const QJsonObject saved = normalizePattern(savedPattern).toJson();  // json-boundary: export to a library file and the tool result
        QString slug = name.toLower();
        slug.replace(QRegularExpression(QStringLiteral("[^a-z0-9]+")), QStringLiteral("-"));
        slug.remove(QRegularExpression(QStringLiteral("^-|-$")));
        QJsonObject result{{QStringLiteral("ok"), true},
                           {QStringLiteral("id"), QStringLiteral("user:%1:%2").arg(kind, slug.isEmpty() ? QStringLiteral("pattern") : slug)},
                           {QStringLiteral("name"), name}, {QStringLiteral("kind"), kind},
                           {QStringLiteral("folder"), stepPatternFolderPath(kind, args.value(u"folder").toString())},
                           {QStringLiteral("contentType"), QStringLiteral("application/x-nodetool-step-pattern+json")},
                           {QStringLiteral("clipId"), pc->clip.idOr()}, {QStringLiteral("pattern"), saved}};
        if (pc->track && pc->track->instrument) {
            const auto instrument = schema::toJson_MidiInstrument(pc->track->instrument->get()).toObject();  // json-boundary: tool result for the agent
            if (!instrument.isEmpty()) result.insert(QStringLiteral("instrument"), instrument);
        } else if (pc->track && !pc->track->extras.value(u"instrument").toObject().isEmpty()) {
            result.insert(QStringLiteral("instrument"), pc->track->extras.value(u"instrument"));
        }
        if (!userLibraryRoot().isEmpty()) {
            const auto folder = cleanFolder(args.value(u"folder").toString());
            if (!folder) return fail(QStringLiteral("folder must stay inside the library."));
            const auto baseSlug = result.value(u"id").toString().section(u':', 2);
            auto uniqueSlug = baseSlug;
            QSet<QString> savedIds;
            for (const auto& file : userPatternFiles()) savedIds.insert(file.entry.value(u"id").toString());
            int suffix = 2;
            while (savedIds.contains(QStringLiteral("user:%1:%2").arg(kind, uniqueSlug)) ||
                   QFileInfo::exists(QDir(QDir(kindRootDir(kind)).filePath(*folder)).filePath(uniqueSlug + QStringLiteral(".json")))) {
                uniqueSlug = baseSlug + u'-' + QString::number(suffix++);
            }
            const auto id = QStringLiteral("user:%1:%2").arg(kind, uniqueSlug);
            result.insert(QStringLiteral("id"), id);
            QJsonObject entry{{QStringLiteral("id"), id}, {QStringLiteral("name"), name}, {QStringLiteral("kind"), kind},
                              {QStringLiteral("category"), QStringLiteral("User")}, {QStringLiteral("tags"), QJsonArray{}},
                              {QStringLiteral("pattern"), saved}};
            const auto path = QDir(QDir(kindRootDir(kind)).filePath(*folder)).filePath(id.section(u':', 2) + QStringLiteral(".json"));
            if (!containedPath(path)) return fail(QStringLiteral("folder must stay inside the library."));
            if (!writeJsonFile(path, entry)) return fail(QStringLiteral("Could not save the step pattern."));
            result.insert(QStringLiteral("saved"), true);
        }
        return done(result);
    }

    // ── copy_pattern_row (SQ35, SQ51) and copy_steps (SQ35, SQ52) ───────────
    if (op == u"copy_pattern_row" || op == u"copy_steps") {
        QString err;
        auto srcPc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!srcPc) return fail(err);
        auto dstPc = srcPc;
        if (args.contains(u"toClipId")) {
            dstPc = resolvePatClip(doc, args.value(u"toClipId").toString(), &err);
            if (!dstPc) return fail(err);
        }
        const bool sameClip = dstPc->index == srcPc->index;
        if (!checkWritable(doc, dstPc->clip, &err)) return fail(err);
        const auto& srcInst = srcPc->instrument;
        const auto& dstInst = dstPc->instrument;
        auto srcPattern = srcPc->pattern;
        auto dstPattern = dstPc->pattern;
        const auto src = resolveRow(srcPattern, args.value(u"row").toString(), srcInst, &err);
        if (!src) return fail(err);
        const int dstLen = patternValue(dstPattern, "lengthSteps"_L1).toInt(16);
        const auto typeOf = [](const StepRow& r) { return assignmentType(r.assignment); };
        if (op == u"copy_pattern_row") {
            const auto& srcRow = src->row;
            const int srcRowLen = rowValue(srcRow, "lengthSteps"_L1).toInt(16);
            if (args.contains(u"toRow") && !args.value(u"asNew").toBool(false) && !args.value(u"nextAssignment").toBool(false)) {
                const auto dst = resolveRow(dstPattern, args.value(u"toRow").toString(), dstInst, &err);
                if (!dst) return fail(err);
                const auto& dstRow = dst->row;
                if (isNoteRow(srcRow) != isNoteRow(dstRow)) {
                    return fail(QStringLiteral("Cannot copy %1 row \"%2\" onto %3 row \"%4\": row types must match (note vs automation).")
                                    .arg(typeOf(srcRow), rowLabel(srcRow, srcInst), typeOf(dstRow), rowLabel(dstRow, dstInst)));
                }
                StepRow updated;
                if (args.value(u"settingsOnly").toBool(false)) {
                    const int targetLen = std::min(srcRowLen, dstLen);
                    const int loopEnd = std::min(rowValue(srcRow, "loopEnd"_L1).toInt(srcRowLen), targetLen);
                    const int loopStart = std::min(rowValue(srcRow, "loopStart"_L1).toInt(0), loopEnd - 1);
                    updated = resizeRowLength(dstRow, targetLen);
                    for (const auto key : {"stepRate"_L1, "playback"_L1, "mute"_L1, "solo"_L1, "midiChannel"_L1, "automationMode"_L1, "subrows"_L1}) {
                        copyRowField(updated, srcRow, key);
                    }
                    setRowInt(updated, "loopStart"_L1, loopStart);
                    setRowInt(updated, "loopEnd"_L1, loopEnd);
                } else {
                    updated = srcRowLen > dstLen ? resizeRowLength(srcRow, dstLen) : srcRow;
                    const bool melodicOffsets = std::ranges::any_of(updated.steps, [](const StepCell& s) {
                        return stepHas(s, "note"_L1) || stepHas(s, "octave"_L1);
                    });
                    const QString srcType = typeOf(srcRow);
                    if (typeOf(dstRow) == u"note" && (srcType == u"melodic" || melodicOffsets)) {
                        setRowAssignment(updated, melodicFrom(dstRow.assignment));
                    } else {
                        updated.assignment = dstRow.assignment;
                        updated.setOmitted(StepRow::Field::Assignment, !dstRow.has(StepRow::Field::Assignment));
                        updated.extras.remove(QStringLiteral("assignment"));
                        if (dstRow.extras.contains(u"assignment")) updated.extras.insert(QStringLiteral("assignment"), dstRow.extras.value(u"assignment"));
                    }
                    setRowId(updated, rowValue(dstRow, "id"_L1).toString());
                    const auto dstName = rowValue(dstRow, "name"_L1);
                    setRowName(updated, dstName.isString() ? std::optional<QString>(dstName.toString()) : std::nullopt);
                }
                setPatternRows(dstPattern, dstPattern.rows.set(static_cast<std::size_t>(dst->index), updated));
                out.setPattern(dstPc->index, dstPattern);
                return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), dstPc->clip.idOr()},
                                           {QStringLiteral("row"), serializePatternRow(updated, dstInst)}});
            }
            if (dstPattern.rows.size() >= 128) return fail(QStringLiteral("Cannot copy row: destination pattern already has 128 rows."));
            auto cloned = srcRowLen > dstLen ? resizeRowLength(srcRow, dstLen) : srcRow;
            setRowId(cloned, mintRowId(dstPattern));
            if (args.value(u"settingsOnly").toBool(false)) {
                std::vector<StepCell> empty(static_cast<std::size_t>(std::max(0, rowValue(cloned, "lengthSteps"_L1).toInt(16))));
                setRowSteps(cloned, schema::List<StepCell>(empty.begin(), empty.end()));
            }
            if (args.value(u"nextAssignment").toBool(false)) {
                setRowAssignment(cloned, advanceAssignment(srcRow.assignment, dstInst));
                setRowName(cloned, std::nullopt);
            }
            if (!assertAssignmentAllowed(cloned.assignment, dstPattern, dstInst, &err)) return fail(err);
            const auto at = sameClip ? static_cast<std::size_t>(src->index + 1) : dstPattern.rows.size();
            setPatternRows(dstPattern, dstPattern.rows.insert(at, cloned));
            out.setPattern(dstPc->index, dstPattern);
            return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), dstPc->clip.idOr()},
                                       {QStringLiteral("row"), serializePatternRow(cloned, dstInst)}});
        }
        // copy_steps
        const bool cut = args.value(u"cut").toBool(false);
        if (cut && !sameClip && !checkWritable(doc, srcPc->clip, &err)) return fail(err);
        const auto dst = resolveRow(dstPattern, args.value(u"toRow").toString(), dstInst, &err);
        if (!dst) return fail(err);
        const auto& srcRow = src->row;
        if (isNoteRow(srcRow) != isNoteRow(dst->row)) {
            return fail(QStringLiteral("Cannot paste steps from %1 row \"%2\" to %3 row \"%4\": row types must match (note vs automation).")
                            .arg(typeOf(srcRow), rowLabel(srcRow, srcInst), typeOf(dst->row), rowLabel(dst->row, dstInst)));
        }
        const auto srcIndices = parseStepSelection(args.value(u"steps"), rowValue(srcRow, "lengthSteps"_L1).toInt(16), &err);
        if (!srcIndices) return fail(err);
        const int dstRowLen = rowValue(dst->row, "lengthSteps"_L1).toInt(16);
        const int dstStart = args.value(u"toStep").toInt() - 1;
        if (dstStart < 0 || dstStart >= dstRowLen) {
            return fail(QStringLiteral("toStep %1 is out of range. Valid steps are 1..%2.").arg(dstStart + 1).arg(dstRowLen));
        }
        const int baseIdx = srcIndices->front();
        const StepCell emptyStep;
        const auto stepAt = [&](const StepRow& r, int i) -> const StepCell& {
            return i >= 0 && static_cast<std::size_t>(i) < r.steps.size() ? r.steps[static_cast<std::size_t>(i)] : emptyStep;
        };
        std::vector<StepCell> copied;
        std::vector<QJsonValue> prevRates;
        for (int idx : *srcIndices) {
            copied.push_back(stepAt(srcRow, idx));
            const int target = dstStart + (idx - baseIdx);
            prevRates.push_back(target >= 0 && target < dstRowLen ? stepValue(stepAt(dst->row, target), "stepRate"_L1) : QJsonValue(QJsonValue::Undefined));
        }
        // Clear the source first, so a cut and paste on the same row keeps the pasted steps.
        if (cut) {
            setPatternRows(srcPattern, srcPattern.rows.set(static_cast<std::size_t>(src->index), clearRowSteps(srcRow, *srcIndices)));
            if (sameClip) dstPattern = srcPattern;
            else out.setPattern(srcPc->index, srcPattern);
        }
        auto active = dstPattern.rows[static_cast<std::size_t>(dst->index)];
        auto nextSteps = active.steps;
        std::vector<int> pastedOn;
        QJsonArray pasted;
        bool pastedMelodic = false;
        for (std::size_t k = 0; k < srcIndices->size(); ++k) {
            const int target = dstStart + ((*srcIndices)[k] - baseIdx);
            if (target < 0 || target >= dstRowLen) continue;
            const auto& incoming = copied[k];
            if (stepHas(incoming, "note"_L1) || stepHas(incoming, "octave"_L1)) pastedMelodic = true;
            QJsonObject patch;
            if (!stepHas(incoming, "stepRate"_L1) && !prevRates[k].isUndefined()) patch.insert(QStringLiteral("stepRate"), prevRates[k]);
            const auto compact = patchedStep(incoming, patch);
            if (static_cast<std::size_t>(target) < nextSteps.size()) nextSteps = nextSteps.set(static_cast<std::size_t>(target), compact);
            pasted.append(target + 1);
            if (stepValue(compact, "on"_L1).toBool(false)) pastedOn.push_back(target);
        }
        if (pastedMelodic && assignmentType(active.assignment) == u"note") setRowAssignment(active, melodicFrom(active.assignment));
        setRowSteps(active, std::move(nextSteps));
        setPatternRows(dstPattern, dstPattern.rows.set(static_cast<std::size_t>(dst->index), active));
        if (patternValue(dstPattern, "mono"_L1).toBool(false) && !pastedOn.empty()) {
            dstPattern = applyMonoAtSteps(dstPattern, rowValue(active, "id"_L1).toString(), pastedOn);
        }
        out.setPattern(dstPc->index, dstPattern);
        return changed(QJsonObject{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), dstPc->clip.idOr()},
                                   {QStringLiteral("pastedSteps"), pasted}, {QStringLiteral("text"), patternToText(dstPattern, dstInst)}});
    }

    // ── 11-18. Row settings and transforms (SQ50, SQ51, SQ53) ─────────────────
    if (op == u"set_pattern_seed" || op == u"set_pattern_row" || op == u"remove_pattern_rows" || op == u"move_pattern_row" ||
        op == u"rotate_pattern" || op == u"randomize_pattern" || op == u"nudge_pattern_values" || op == u"tie_steps" ||
        op == u"sort_pattern_rows" || op == u"set_pattern_row_sort" || op == u"repeat_step" || op == u"transpose_pattern") {
        QString err;
        auto pc = resolvePatClip(doc, args.value(u"clipId").toString(), &err);
        if (!pc) return fail(err);
        if (!checkWritable(doc, pc->clip, &err)) return fail(err);
        const auto& instrument = pc->instrument;
        auto pattern = pc->pattern;
        auto rows = pattern.rows;
        const auto needMode = [&](bool required) -> bool {
            const QString mode = args.value(u"mode").toString();
            if (mode.isEmpty()) {
                if (required) err = QStringLiteral("mode is required. Valid modes: %1.").arg(editModes.join(QStringLiteral(", ")));
                return !required;
            }
            if (!editModes.contains(mode)) {
                err = QStringLiteral("Unknown mode \"%1\". Valid modes: %2.").arg(mode, editModes.join(QStringLiteral(", ")));
                return false;
            }
            return true;
        };
        QJsonObject response{{QStringLiteral("ok"), true}, {QStringLiteral("clipId"), pc->clip.idOr()}};
        const auto rowsOut = [&]() {
            QJsonArray arr;
            for (const auto& row : pattern.rows) arr.append(serializePatternRow(row, instrument));
            return arr;
        };

        if (op == u"set_pattern_seed") {
            std::uint32_t seed = 0;
            if (args.value(u"seed").isDouble()) {
                seed = static_cast<std::uint32_t>(args.value(u"seed").toDouble());
            } else {
                const auto cur = seedU32(patternValue(pattern, "seed"_L1));
                const auto id = pc->clip.idOr().toUtf8();
                seed = fnv1a32Uints(rowKeyHash(std::string_view(id.constData(), static_cast<std::size_t>(id.size()))), cur, 0x9e3779b9u, 1u);
                if (seed == 0 || seed == cur) seed = (cur + 1u) == 0u ? 1u : cur + 1u;
            }
            setPatternInt(pattern, "seed"_L1, seed);
            response.insert(QStringLiteral("seed"), static_cast<double>(seed));
        } else if (op == u"set_pattern_row") {
            const auto resolved = resolveRow(pattern, args.value(u"row").toString(), instrument, &err);
            if (!resolved) return fail(err);
            StepRow next = resolved->row;
            if (args.contains(u"subrows") && !assertUniqueSubrows(args.value(u"subrows"), &err)) return fail(err);
            if (args.value(u"lengthSteps").isDouble()) {
                const int len = args.value(u"lengthSteps").toInt();
                const int patLen = patternValue(pattern, "lengthSteps"_L1).toInt(16);
                if (len > patLen) {
                    return fail(QStringLiteral("Row lengthSteps (%1) cannot exceed pattern lengthSteps (%2). Resize the pattern length first.").arg(len).arg(patLen));
                }
                if (len < 1) return fail(QStringLiteral("Row lengthSteps must be 1..%1.").arg(patLen));
                if (len != rowValue(next, "lengthSteps"_L1).toInt()) next = resizeRowLength(next, len);
            }
            if (args.value(u"name").isString()) setRowName(next, args.value(u"name").toString());
            if (args.value(u"assignment").isObject()) {
                const auto assign = payloadAssignment(args.value(u"assignment").toObject(), pc->track, &err);
                if (!assign) return fail(err);
                if (!assertAssignmentAllowed(*assign, pattern, instrument, &err)) return fail(err);
                // A new sound drops the old name, so the label follows the sound (S-F32).
                const bool same = next.has(StepRow::Field::Assignment) && next.assignment == *assign;
                if (!same && !args.value(u"name").isString()) setRowName(next, std::nullopt);
                setRowAssignment(next, *assign);
            }
            if (args.value(u"stepRate").isString()) setRowString(next, "stepRate"_L1, args.value(u"stepRate").toString());
            if (args.value(u"playback").isString()) {
                static const QStringList modes{"forward", "backward", "pingPong", "shuffle", "pendulum", "wander", "random"};
                if (!modes.contains(args.value(u"playback").toString())) {
                    return fail(QStringLiteral("Unknown playback \"%1\". Valid values: %2.").arg(args.value(u"playback").toString(), modes.join(QStringLiteral(", "))));
                }
                setRowString(next, "playback"_L1, args.value(u"playback").toString());
            }
            for (const auto key : {"mute"_L1, "solo"_L1, "subrowsExpanded"_L1}) {
                if (args.value(key).isBool()) setRowBool(next, key, args.value(key).toBool());
            }
            if (args.value(u"midiChannel").isDouble()) setRowInt(next, "midiChannel"_L1, args.value(u"midiChannel").toInt());
            if (args.value(u"automationMode").isString()) setRowString(next, "automationMode"_L1, args.value(u"automationMode").toString());
            if (args.contains(u"color")) {
                setRowColor(next, args.value(u"color").isNull() ? std::nullopt : std::optional<QString>(args.value(u"color").toString()));
            }
            if (args.value(u"subrows").isArray()) {
                QStringList modes;
                for (const auto& s : args.value(u"subrows").toArray()) modes.append(s.toString());
                setRowSubrows(next, modes);
            }
            if (args.contains(u"loopStart") || args.contains(u"loopEnd")) {
                const auto bounds = validateLoopBounds1Based(args.value(u"loopStart"), args.value(u"loopEnd"),
                                                             rowValue(next, "lengthSteps"_L1).toInt(16), rowValue(next, "loopStart"_L1).toInt(0),
                                                             rowValue(next, "loopEnd"_L1).toInt(16), &err);
                if (!bounds) return fail(err);
                setRowInt(next, "loopStart"_L1, bounds->loopStart);
                setRowInt(next, "loopEnd"_L1, bounds->loopEnd);
            }
            // The patched fields must make a valid row (stepRate, assignment, subrows, color). The
            // candidate holds the tool arguments only. The other fields were valid at load time.
            QJsonObject candidateRow;
            for (const char* field : {"stepRate", "playback", "automationMode", "midiChannel", "subrows", "assignment", "name", "color"}) {
                const auto v = args.value(QLatin1String(field));
                if (!v.isUndefined() && !v.isNull()) candidateRow.insert(QLatin1String(field), v);
            }
            if (const auto problems = validationPattern(candidateRow); !problems.isEmpty()) return fail(problems.join(u' '));
            rows = rows.set(static_cast<std::size_t>(resolved->index), next);
            setPatternRows(pattern, rows);
            response.insert(QStringLiteral("row"), serializePatternRow(next, instrument));
        } else if (op == u"remove_pattern_rows") {
            const bool unused = args.value(u"unused").toBool(false);
            const auto refs = args.value(u"rows").toArray();
            if (!unused && refs.isEmpty()) return fail(QStringLiteral("remove_pattern_rows requires `rows` (row ids or names) or `unused: true`."));
            QSet<QString> remove;
            for (const auto& ref : refs) {
                const auto resolved = resolveRow(pattern, ref.toString(), instrument, &err);
                if (!resolved) return fail(err);
                remove.insert(rowValue(resolved->row, "id"_L1).toString());
            }
            if (unused) {
                for (const auto& r : rows) {
                    if (onSteps(r).empty()) remove.insert(rowValue(r, "id"_L1).toString());
                }
            }
            schema::List<StepRow> kept;
            QJsonArray removed;
            for (const auto& r : rows) {
                const QString id = rowValue(r, "id"_L1).toString();
                if (remove.contains(id)) removed.append(id);
                else kept = kept.push_back(r);
            }
            setPatternRows(pattern, kept);
            response.insert(QStringLiteral("removedRowIds"), removed);
            response.insert(QStringLiteral("rows"), rowsOut());
        } else if (op == u"move_pattern_row") {
            const auto resolved = resolveRow(pattern, args.value(u"row").toString(), instrument, &err);
            if (!resolved) return fail(err);
            const auto toIndex = args.value(u"toIndex");
            if (toIndex.toDouble() >= static_cast<double>(rows.size())) {
                return fail(QStringLiteral("toIndex %1 is out of range. Valid indices are 0..%2.")
                                .arg(toIndex.toDouble(), 0, 'f', 0)
                                .arg(std::max<std::size_t>(1, rows.size()) - 1));
            }
            rows = rows.erase(static_cast<std::size_t>(resolved->index));
            rows = rows.insert(static_cast<std::size_t>(toIndex.toDouble()), resolved->row);
            setPatternRows(pattern, rows);
            setPatternRowSort(pattern, std::nullopt);
            response.insert(QStringLiteral("rows"), rowsOut());
        } else if (op == u"rotate_pattern" || op == u"nudge_pattern_values") {
            const bool rotate = op == u"rotate_pattern";
            if (!needMode(!rotate)) return fail(err);
            const double amount = args.value(rotate ? QStringLiteral("by") : QStringLiteral("delta")).toDouble();
            const QString mode = args.value(u"mode").toString();
            const auto apply = [&](const StepRow& r) {
                return rotate ? rotateRowSteps(r, amount, mode) : nudgeRowValues(r, mode, amount, instrument);
            };
            if (args.contains(u"row")) {
                const auto resolved = resolveRow(pattern, args.value(u"row").toString(), instrument, &err);
                if (!resolved) return fail(err);
                rows = rows.set(static_cast<std::size_t>(resolved->index), apply(resolved->row));
            } else {
                for (std::size_t i = 0; i < rows.size(); ++i) rows = rows.set(i, apply(rows[i]));
            }
            setPatternRows(pattern, rows);
        } else if (op == u"randomize_pattern") {
            if (!needMode(true)) return fail(err);
            const QString mode = args.value(u"mode").toString();
            std::optional<QSet<QString>> rowIds;
            if (args.contains(u"rows") && !args.value(u"rows").toArray().isEmpty()) {
                rowIds.emplace();
                for (const auto& ref : args.value(u"rows").toArray()) {
                    const auto resolved = resolveRow(pattern, ref.toString(), instrument, &err);
                    if (!resolved) return fail(err);
                    rowIds->insert(rowValue(resolved->row, "id"_L1).toString());
                }
            }
            int maxLen = patternValue(pattern, "lengthSteps"_L1).toInt(16);
            if (!rows.empty()) {
                maxLen = 0;
                for (const auto& r : rows) maxLen = std::max(maxLen, rowValue(r, "lengthSteps"_L1).toInt(16));
            }
            std::optional<std::vector<int>> stepIndices;
            if (args.contains(u"steps")) {
                stepIndices = parseStepSelection(args.value(u"steps"), maxLen, &err);
                if (!stepIndices) return fail(err);
            }
            const double density = args.value(u"density").toDouble(50);
            std::uint32_t seed = 0;
            if (args.value(u"seed").isDouble()) {
                seed = static_cast<std::uint32_t>(args.value(u"seed").toDouble());
            } else {
                const auto id = pc->clip.idOr().toUtf8();
                const auto m = mode.toUtf8();
                seed = fnv1a32Uints(seedU32(patternValue(pattern, "seed"_L1)),
                                    rowKeyHash(std::string_view(id.constData(), static_cast<std::size_t>(id.size()))),
                                    rowKeyHash(std::string_view(m.constData(), static_cast<std::size_t>(m.size()))),
                                    static_cast<std::uint32_t>(jsRound(density)));
                if (seed == 0) seed = 1;
            }
            pattern = randomizePatternSteps(pattern, mode, rowIds, stepIndices, seed, density);
            response.insert(QStringLiteral("seed"), static_cast<double>(seed));
        } else if (op == u"sort_pattern_rows") {
            static const QStringList sorts{"type", "typeAndNote", "typeAndName", "typeAndKitPad"};
            const QString by = args.value(u"by").toString();
            if (!sorts.contains(by)) return fail(QStringLiteral("Unknown sort \"%1\". Valid values: %2.").arg(by, sorts.join(QStringLiteral(", "))));
            const auto kept = patternValue(pattern, "rowSort"_L1);
            setPatternRowSort(pattern, by + (args.value(u"descending").toBool(false) ? u"Desc" : u"Asc"));
            pattern = applyPatternRowSort(pattern, instrument);
            setPatternRowSort(pattern, kept.isUndefined() ? std::nullopt : std::optional<QString>(kept.toString()));
            response.insert(QStringLiteral("rows"), rowsOut());
        } else if (op == u"set_pattern_row_sort") {
            const QString rowSort = args.value(u"rowSort").toString();
            if (rowSort == u"none") {
                setPatternRowSort(pattern, std::nullopt);
            } else {
                setPatternRowSort(pattern, rowSort);
                pattern = applyPatternRowSort(pattern, instrument);
            }
            response.insert(QStringLiteral("rowSort"), patternValue(pattern, "rowSort"_L1).toString(QStringLiteral("none")));
            response.insert(QStringLiteral("rows"), rowsOut());
        } else if (op == u"repeat_step") {
            const auto resolved = resolveRow(pattern, args.value(u"row").toString(), instrument, &err);
            if (!resolved) return fail(err);
            const int len = rowValue(resolved->row, "lengthSteps"_L1).toInt(16);
            const int idx = args.value(u"step").toInt() - 1;
            if (idx < 0 || idx >= len) return fail(QStringLiteral("Step %1 is out of range. Valid steps are 1..%2.").arg(idx + 1).arg(len));
            if (idx + 1 >= len) {
                return fail(QStringLiteral("Step %1 is the last step of row \"%2\" (length %3); there is no following step to repeat into.")
                                .arg(idx + 1).arg(rowLabel(resolved->row, instrument)).arg(len));
            }
            auto row = resolved->row;
            const StepCell emptyStep;
            const auto& source = static_cast<std::size_t>(idx) < row.steps.size() ? row.steps[static_cast<std::size_t>(idx)] : emptyStep;
            const auto copied = compactStep(source);
            if (static_cast<std::size_t>(idx + 1) < row.steps.size()) setRowSteps(row, row.steps.set(static_cast<std::size_t>(idx + 1), copied));
            setPatternRows(pattern, rows.set(static_cast<std::size_t>(resolved->index), row));
            if (patternValue(pattern, "mono"_L1).toBool(false) && stepValue(copied, "on"_L1).toBool(false)) {
                pattern = applyMonoAtSteps(pattern, rowValue(row, "id"_L1).toString(), {idx + 1});
            }
            response.insert(QStringLiteral("repeatedToStep"), idx + 2);
        } else if (op == u"transpose_pattern") {
            const double semitones = args.value(u"semitones").toDouble();
            const auto transposed = [&](const StepRow& r) -> std::optional<StepRow> {
                std::optional<std::vector<int>> indices;
                if (args.contains(u"steps")) {
                    indices = parseStepSelection(args.value(u"steps"), rowValue(r, "lengthSteps"_L1).toInt(16), &err);
                    if (!indices) return std::nullopt;
                }
                return transposeRowSteps(r, semitones, indices, instrument);
            };
            if (args.contains(u"row")) {
                const auto resolved = resolveRow(pattern, args.value(u"row").toString(), instrument, &err);
                if (!resolved) return fail(err);
                const auto next = transposed(resolved->row);
                if (!next) return fail(err);
                rows = rows.set(static_cast<std::size_t>(resolved->index), *next);
            } else {
                for (std::size_t i = 0; i < rows.size(); ++i) {
                    const auto next = transposed(rows[i]);
                    if (!next) return fail(err);
                    rows = rows.set(i, *next);
                }
            }
            setPatternRows(pattern, rows);
            response.insert(QStringLiteral("rows"), rowsOut());
        } else {  // tie_steps
            const auto resolved = resolveRow(pattern, args.value(u"row").toString(), instrument, &err);
            if (!resolved) return fail(err);
            const int len = rowValue(resolved->row, "lengthSteps"_L1).toInt(16);
            const int from = args.value(u"from").toInt(0);
            const int to = args.value(u"to").toInt(0);
            if (from < 1 || from > len || to < 1 || to > len) {
                return fail(QStringLiteral("tie_steps range [%1, %2] is outside 1..%3.").arg(from).arg(to).arg(len));
            }
            if (!args.value(u"tie").isBool()) return fail(QStringLiteral("tie must be true or false."));
            setPatternRows(pattern, rows.set(static_cast<std::size_t>(resolved->index), tieRowSteps(resolved->row, from - 1, to - 1, args.value(u"tie").toBool())));
        }
        response.insert(QStringLiteral("text"), patternToText(pattern, instrument));
        out.setPattern(pc->index, pattern);
        return changed(response);
    }

    return fail(QStringLiteral("Unsupported step sequencer tool \"%1\".").arg(name));
}

StepPatternOpOutcome runStepPatternOp(const schema::Root& root, const QString& name, const QJsonObject& args,
                                      const StepPatternIds& newId) {
    auto out = runStepPatternOpImpl(root, name, args, newId);
    const auto op = canonicalStepPatternOp(name);
    if (out.ok && onLibraryThread() && !userLibraryRoot().isEmpty() &&
        (op == u"save_step_pattern" || op == u"create_step_pattern_folder" || op == u"rename_step_pattern_folder" ||
         op == u"delete_step_pattern_folder" || op == u"move_step_pattern")) {
        auto* app = QCoreApplication::instance();
        app->setProperty("ntStepPatternLibraryRevision", app->property("ntStepPatternLibraryRevision").toULongLong() + 1);
    }
    return out;
}

}  // namespace nt::midi
