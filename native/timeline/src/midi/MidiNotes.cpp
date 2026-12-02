#include "midi/MidiNotes.h"
#include <stdexcept>
#include "app/EditRegistry.h"

#include <immer/algorithm.hpp>

#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>
#include <limits>

namespace nt::midi {
namespace {

bool integerIn(const QJsonValue& value, double low, double high, double& out) {
    if (!value.isDouble()) {
        return false;
    }
    out = value.toDouble();
    return std::isfinite(out) && out == std::floor(out) && out >= low && out <= high;
}

bool numberIn(const QJsonValue& value, double low, double high, double& out) {
    if (!value.isDouble()) {
        return false;
    }
    out = value.toDouble();
    return std::isfinite(out) && out >= low && out <= high;
}

struct ExpressionKind {
    QLatin1StringView key;
    double low = 0;
    double high = 0;
};
constexpr ExpressionKind kExpressionKinds[] = {
    {QLatin1StringView("pitch"), -48.0, 48.0},
    {QLatin1StringView("volume"), 0.0, 4.0},
    {QLatin1StringView("pan"), -1.0, 1.0},
    {QLatin1StringView("brightness"), 0.0, 1.0},
};

bool sanitizeExpression(const QJsonValue& value, double durationTick, QJsonObject& out) {
    if (!value.isObject()) {
        return false;
    }
    const auto expression = value.toObject();
    for (const auto& kind : kExpressionKinds) {
        const QString key(kind.key);
        if (!expression.contains(key)) {
            continue;
        }
        if (!expression.value(key).isArray()) {
            return false;
        }
        const auto points = expression.value(key).toArray();
        if (points.size() > MAX_EXPRESSION_POINTS) {
            return false;
        }
        QJsonArray cleaned;
        double previous = 0;
        for (const auto& entry : points) {
            const auto point = entry.toObject();
            double tick = 0;
            double pointValue = 0;
            if (!entry.isObject() ||
                !integerIn(point.value(u"tick"), 0, durationTick, tick) || tick < previous ||
                !numberIn(point.value(u"value"), kind.low, kind.high, pointValue)) {
                return false;
            }
            previous = tick;
            cleaned.append(QJsonObject{{"tick", tick}, {"value", pointValue}});
        }
        out.insert(key, cleaned);
    }
    return true;
}

}  // namespace

bool sanitizeNotes(const QJsonArray& notes, QJsonArray& out) {
    if (notes.size() > MAX_NOTES_PER_CLIP) {
        return false;
    }
    constexpr double maxTick = 9007199254740991.0;
    QJsonArray result;
    QSet<QString> ids;
    for (const auto& value : notes) {
        const auto note = value.toObject();
        double pitch = 0;
        double velocity = 0;
        double startTick = 0;
        double durationTick = 0;
        if (!integerIn(note.value(u"pitch"), 0, 127, pitch) || !integerIn(note.value(u"velocity"), 1, 127, velocity) ||
            !integerIn(note.value(u"startTick"), 0, maxTick, startTick) ||
            !integerIn(note.value(u"durationTick"), 1, maxTick, durationTick)) {
            return false;
        }
        auto id = note.value(u"id").toString();
        if (id.isEmpty() || ids.contains(id)) {
            id = QUuid::createUuid().toString(QUuid::Id128);
        }
        ids.insert(id);
        QJsonObject clean{{"id", id},
                          {"pitch", pitch},
                          {"velocity", velocity},
                          {"startTick", startTick},
                          {"durationTick", durationTick}};
        if (note.contains(u"muted")) {
            if (!note.value(u"muted").isBool()) {
                return false;
            }
            clean.insert("muted", note.value(u"muted").toBool());
        }
        double optional = 0;
        if (note.contains(u"channel")) {
            if (!integerIn(note.value(u"channel"), 0, 15, optional)) {
                return false;
            }
            clean.insert("channel", optional);
        }
        if (note.contains(u"releaseVelocity")) {
            if (!integerIn(note.value(u"releaseVelocity"), 0, 127, optional)) {
                return false;
            }
            clean.insert("releaseVelocity", optional);
        }
        if (note.contains(u"expression")) {
            QJsonObject expression;
            if (!sanitizeExpression(note.value(u"expression"), durationTick, expression)) {
                return false;
            }
            clean.insert("expression", expression);
        }
        result.append(clean);
    }
    out = result;
    return true;
}

bool sanitizeControllers(const QJsonArray& lanes, QJsonArray& out) {
    if (lanes.size() > MAX_CONTROLLER_LANES_PER_CLIP) {
        return false;
    }
    constexpr double maxTick = 9007199254740991.0;
    QJsonArray result;
    QSet<QString> laneIds;
    QSet<QString> identities;
    for (const auto& entry : lanes) {
        const auto lane = entry.toObject();
        if (!entry.isObject() || !lane.value(u"points").isArray()) {
            return false;
        }
        const auto kind = lane.value(u"kind").toString();
        double low = 0;
        double high = 127;
        if (kind == u"pitchBend") {
            low = -8192;
            high = 8191;
        } else if (kind != u"cc" && kind != u"channelPressure" && kind != u"polyPressure") {
            return false;
        }
        QJsonObject clean{{"kind", kind}};
        double cc = -1;
        double pitch = -1;
        double channel = 0;
        if (kind == u"cc") {
            if (!integerIn(lane.value(u"cc"), 0, 127, cc)) {
                return false;
            }
            clean.insert("cc", cc);
        } else if (lane.contains(u"cc")) {
            return false;
        }
        if (kind == u"polyPressure") {
            if (!integerIn(lane.value(u"pitch"), 0, 127, pitch)) {
                return false;
            }
            clean.insert("pitch", pitch);
        } else if (lane.contains(u"pitch")) {
            return false;
        }
        if (lane.contains(u"channel")) {
            if (!integerIn(lane.value(u"channel"), 0, 15, channel)) {
                return false;
            }
            clean.insert("channel", channel);
        }
        if (lane.contains(u"interpolation")) {
            const auto interpolation = lane.value(u"interpolation").toString();
            if (interpolation != u"linear" && interpolation != u"step") {
                return false;
            }
            clean.insert("interpolation", interpolation);
        }
        const auto identity = QStringLiteral("%1/%2/%3/%4").arg(kind).arg(cc).arg(pitch).arg(channel);
        if (identities.contains(identity)) {
            return false;
        }
        identities.insert(identity);
        auto laneId = lane.value(u"id").toString();
        if (laneId.isEmpty() || laneIds.contains(laneId)) {
            laneId = QUuid::createUuid().toString(QUuid::Id128);
        }
        laneIds.insert(laneId);
        clean.insert("id", laneId);

        const auto points = lane.value(u"points").toArray();
        if (points.size() > MAX_CONTROLLER_POINTS_PER_LANE) {
            return false;
        }
        QJsonArray cleanPoints;
        QSet<QString> pointIds;
        double previous = 0;
        for (const auto& pointValue : points) {
            const auto point = pointValue.toObject();
            double tick = 0;
            double value = 0;
            if (!pointValue.isObject() || !integerIn(point.value(u"tick"), 0, maxTick, tick) || tick < previous ||
                !integerIn(point.value(u"value"), low, high, value)) {
                return false;
            }
            previous = tick;
            auto pointId = point.value(u"id").toString();
            if (pointId.isEmpty() || pointIds.contains(pointId)) {
                pointId = QUuid::createUuid().toString(QUuid::Id128);
            }
            pointIds.insert(pointId);
            cleanPoints.append(QJsonObject{{"id", pointId}, {"tick", tick}, {"value", value}});
        }
        clean.insert("points", cleanPoints);
        result.append(clean);
    }
    out = result;
    return true;
}

namespace {

// The clip `clipId` of an editable midi clip (clip and track unlocked), or -1.
qsizetype editableMidiClip(const QJsonObject& raw, const QString& clipId) {
    const auto clips = raw.value(u"clips").toArray();
    for (qsizetype index = 0; index < clips.size(); ++index) {
        const auto clip = clips.at(index).toObject();
        if (clip.value(u"id").toString() != clipId) {
            continue;
        }
        if (clip.value(u"mediaType").toString() != u"midi" || clip.value(u"locked").toBool() ||
            clip.contains(u"pattern")) {
            return -1;
        }
        const auto trackId = clip.value(u"trackId").toString();
        for (const auto& track : raw.value(u"tracks").toArray()) {
            if (track.toObject().value(u"id").toString() == trackId && track.toObject().value(u"locked").toBool()) {
                return -1;
            }
        }
        return index;
    }
    return -1;
}

}  // namespace

QJsonObject setClipEvents(QJsonObject raw, const QJsonObject& payload) {
    const auto clipId = payload.value(u"clipId").toString();
    QJsonArray notes;
    QJsonArray controllers;
    if (clipId.isEmpty() || !payload.value(u"notes").isArray() || !payload.value(u"controllers").isArray() ||
        !sanitizeNotes(payload.value(u"notes").toArray(), notes) ||
        !sanitizeControllers(payload.value(u"controllers").toArray(), controllers)) {
        return raw;
    }
    const auto index = editableMidiClip(raw, clipId);
    if (index < 0) {
        return raw;
    }
    auto clips = raw.value(u"clips").toArray();
    auto clip = clips.at(index).toObject();
    clip.insert("notes", notes);
    if (controllers.isEmpty()) {
        clip.remove("controllers");
    } else {
        clip.insert("controllers", controllers);
    }
    clips.replace(index, clip);
    raw.insert("clips", clips);
    return raw;
}

QJsonObject setClipControllers(QJsonObject raw, const QJsonObject& payload) {
    const auto clipId = payload.value(u"clipId").toString();
    QJsonArray lanes;
    if (clipId.isEmpty() || !payload.value(u"controllers").isArray() ||
        !sanitizeControllers(payload.value(u"controllers").toArray(), lanes)) {
        return raw;
    }
    const auto index = editableMidiClip(raw, clipId);
    if (index < 0) {
        return raw;
    }
    auto clips = raw.value(u"clips").toArray();
    auto clip = clips.at(index).toObject();
    if (lanes.isEmpty()) {
        clip.remove("controllers");
    } else {
        clip.insert("controllers", lanes);
    }
    clips.replace(index, clip);
    raw.insert("clips", clips);
    return raw;
}

QJsonObject setClipNotes(QJsonObject raw, const QJsonObject& payload) {
    const auto clipId = payload.value(u"clipId").toString();
    QJsonArray notes;
    if (clipId.isEmpty() || !payload.value(u"notes").isArray() || !sanitizeNotes(payload.value(u"notes").toArray(), notes)) {
        return raw;
    }
    auto clips = raw.value(u"clips").toArray();
    for (qsizetype index = 0; index < clips.size(); ++index) {
        auto clip = clips.at(index).toObject();
        if (clip.value(u"id").toString() != clipId) {
            continue;
        }
        if (clip.value(u"mediaType").toString() != u"midi" || clip.value(u"locked").toBool()) {
            return raw;
        }
        const auto trackId = clip.value(u"trackId").toString();
        for (const auto& track : raw.value(u"tracks").toArray()) {
            if (track.toObject().value(u"id").toString() == trackId && track.toObject().value(u"locked").toBool()) {
                return raw;
            }
        }
        clip.insert("notes", notes);
        clips.replace(index, clip);
        raw.insert("clips", clips);
        return raw;
    }
    return raw;
}

}  // namespace nt::midi

// Patch payloads are a codec boundary. Each update names an existing note and
// supplies absolute fields, so replay and undo do not depend on gesture state.
namespace nt::midi {
namespace {
std::optional<QJsonObject> updatedNote(const QString& name, const QJsonObject& existing, const QJsonObject& patch, bool adding) {
    const QSet<QString> fields{"id", "pitch", "velocity", "startTick", "durationTick", "muted", "channel", "releaseVelocity", "expression"};
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        if (!fields.contains(it.key())) { return std::nullopt; }
    }
    if ((name == "midi.resizeNotes" && !patch.contains("durationTick")) ||
        (name == "midi.setNoteVelocities" && !patch.contains("velocity"))) { return std::nullopt; }
    auto note = adding || name == "midi.patchNotes" ? patch : existing;
    if (!adding) {
        for (auto it = patch.begin(); it != patch.end(); ++it) {
            const bool allowed = name == "midi.patchNotes" || it.key() == "id" ||
                (name == "midi.moveNotes" && (it.key() == "startTick" || it.key() == "pitch")) ||
                (name == "midi.resizeNotes" && it.key() == "durationTick") ||
                (name == "midi.setNoteVelocities" && it.key() == "velocity");
            if (!allowed) { return std::nullopt; }
            note.insert(it.key(), it.value());
        }
    }
    // A shortened note keeps expression points only within its new length.
    if ((name == "midi.resizeNotes" || name == "midi.patchNotes") && note.contains("expression")) {
        QJsonObject checked;
        if (!sanitizeExpression(note.value("expression"), 9007199254740991.0, checked)) { return std::nullopt; }
        auto expression = checked;
        for (auto it = expression.begin(); it != expression.end(); ++it) {
            QJsonArray kept;
            for (const auto& point : it.value().toArray()) {
                if (point.toObject().value("tick").toDouble() <= note.value("durationTick").toDouble()) { kept.append(point); }
            }
            const auto points = it.value().toArray();
            const double duration = note.value("durationTick").toDouble();
            if (kept.size() < points.size() && (kept.isEmpty() || kept.last().toObject().value("tick").toDouble() < duration)) {
                double atEnd = it.key() == "volume" ? 1 : it.key() == "brightness" ? 0.5 : 0;
                for (qsizetype p = 0; p < points.size(); ++p) {
                    const auto point = points.at(p).toObject();
                    const double tick = point.value("tick").toDouble();
                    if (tick > duration) {
                        if (p > 0) {
                            const auto previous = points.at(p - 1).toObject();
                            const double from = previous.value("tick").toDouble();
                            const double value = previous.value("value").toDouble();
                            atEnd = value + (point.value("value").toDouble() - value) * (duration - from) / (tick - from);
                        }
                        break;
                    }
                    atEnd = point.value("value").toDouble();
                }
                kept.append(QJsonObject{{"tick", duration}, {"value", atEnd}});
            }
            it.value() = kept;
        }
        note.insert("expression", expression);
    }
    QJsonArray clean;
    if (!sanitizeNotes(QJsonArray{note}, clean)) { return std::nullopt; }
    return clean.first().toObject();
}
} // namespace

namespace {
template<class Index>
QString resolveNoteId(const Index& positions, const QString& id) {
    if (positions.contains(id)) { return id; }
    if (id.size() == 12 && std::all_of(id.cbegin(), id.cend(), [](QChar c) {
        return (c >= u'0' && c <= u'9') || (c >= u'a' && c <= u'f');
    })) {
        QString match;
        for (auto it = positions.cbegin(); it != positions.cend(); ++it) {
            if (!it.key().startsWith(id)) { continue; }
            if (!match.isEmpty()) { throw std::invalid_argument("Ambiguous note id prefix. Use a full id."); }
            match = it.key();
        }
        if (!match.isEmpty()) { return match; }
    }
    throw std::invalid_argument("Unknown note id.");
}
} // namespace

QJsonObject patchClipNotes(const QString& name, QJsonObject raw, const QJsonObject& payload) {
    const auto index = editableMidiClip(raw, payload.value("clipId").toString());
    if (index < 0) { return raw; }
    auto clips = raw.value("clips").toArray();
    auto clip = clips.at(index).toObject();
    auto notes = clip.value("notes").toArray();
    QHash<QString, qsizetype> positions;
    for (qsizetype i = 0; i < notes.size(); ++i) {
        const auto id = notes.at(i).toObject().value("id").toString();
        if (id.isEmpty() || positions.contains(id)) { return raw; }
        positions.insert(id, i);
    }
    QSet<QString> seen;
    if (name == "midi.removeNotes") {
        if (!payload.value("noteIds").isArray()) { return raw; }
        for (const auto& entry : payload.value("noteIds").toArray()) {
            const auto id = resolveNoteId(positions, entry.toString());
            if (!positions.contains(id) || seen.contains(id)) { return raw; }
            seen.insert(id);
        }
        QJsonArray kept;
        for (const auto& entry : notes) {
            if (!seen.contains(entry.toObject().value("id").toString())) { kept.append(entry); }
        }
        notes = kept;
    } else {
        if (!payload.value("notes").isArray()) { return raw; }
        const auto updates = payload.value("notes").toArray();
        if (updates.size() > MAX_NOTES_PER_CLIP) { return raw; }
        for (const auto& entry : updates) {
            if (!entry.isObject()) { return raw; }
            auto patch = entry.toObject();
            const bool adding = name == "midi.addNotes";
            const auto id = adding ? patch.value("id").toString() : resolveNoteId(positions, patch.value("id").toString());
            patch.insert("id", id);
            if (id.isEmpty() || seen.contains(id) || (adding ? positions.contains(id) : !positions.contains(id))) { return raw; }
            seen.insert(id);
            const auto updated = updatedNote(name, adding ? QJsonObject{} : notes.at(positions.value(id)).toObject(), patch, adding);
            if (!updated) { return raw; }
            if (adding) { notes.append(*updated); }
            else { notes.replace(positions.value(id), *updated); }
        }
    }
    if (name == "midi.patchNotes" && payload.contains("noteIds")) {
        if (!payload.value("noteIds").isArray()) { return raw; }
        QSet<QString> removed;
        for (const auto& value : payload.value("noteIds").toArray()) {
            const auto id = resolveNoteId(positions, value.toString());
            if (!positions.contains(id) || seen.contains(id) || removed.contains(id)) { return raw; }
            removed.insert(id);
        }
        QJsonArray kept;
        for (const auto& value : notes) {
            if (!removed.contains(value.toObject().value("id").toString())) { kept.append(value); }
        }
        notes = kept;
    }
    if (name == "midi.patchNotes" && payload.contains("addedNotes")) {
        if (!payload.value("addedNotes").isArray()) { return raw; }
        for (const auto& value : payload.value("addedNotes").toArray()) {
            if (!value.isObject()) { return raw; }
            const auto patch = value.toObject();
            const auto id = patch.value("id").toString();
            if (id.isEmpty() || positions.contains(id) || seen.contains(id)) { return raw; }
            const auto added = updatedNote("midi.addNotes", {}, patch, true);
            if (!added) { return raw; }
            seen.insert(id);
            notes.append(*added);
        }
    }
    if (notes.size() > MAX_NOTES_PER_CLIP || notes == clip.value("notes").toArray()) { return raw; }
    clip.insert("notes", notes);
    clips.replace(index, clip);
    raw.insert("clips", clips);
    return raw;
}

namespace {

bool isEditableTypedMidiClip(const schema::Root& root, const QString& clipId,
                             bool rejectPattern, std::size_t& outIndex) {
    if (!root || clipId.isEmpty()) { return false; }
    const auto idx = app::findClipIndex(root, clipId);
    if (!idx) { return false; }
    const auto& clip = root->clips[*idx].get();
    if (!clip.has(schema::TimelineClip::Field::MediaType) || clip.mediaType != schema::TimelineClipMediaType::Midi) { return false; }
    if (clip.has(schema::TimelineClip::Field::Locked) && clip.locked) { return false; }
    if (rejectPattern && (clip.pattern().has_value() || clip.extras.contains(QStringLiteral("pattern")))) { return false; }
    if (const auto* track = app::findTrack(root, clip.trackId)) {
        if (track->has(schema::TimelineTrack::Field::Locked) && track->locked) { return false; }
    }
    outIndex = *idx;
    return true;
}

schema::MidiNote noteFromCleanJson(const QJsonObject& clean) {
    return schema::MidiNote::fromJson(clean);  // json-boundary: a sanitized note
}

schema::List<schema::MidiNote> noteListFromCleanArray(const QJsonArray& arr) {
    std::vector<schema::MidiNote> vec;
    vec.reserve(static_cast<std::size_t>(arr.size()));
    for (const auto& entry : arr) {
        vec.push_back(schema::MidiNote::fromJson(entry.toObject()));  // json-boundary: the sanitized payload notes
    }
    return schema::List<schema::MidiNote>(vec.begin(), vec.end());
}

schema::List<schema::MidiControllerLane> controllerListFromCleanArray(const QJsonArray& arr) {
    std::vector<schema::MidiControllerLane> vec;
    vec.reserve(static_cast<std::size_t>(arr.size()));
    for (const auto& entry : arr) {
        vec.push_back(schema::MidiControllerLane::fromJson(entry.toObject()));  // json-boundary: the sanitized payload lanes
    }
    return schema::List<schema::MidiControllerLane>(vec.begin(), vec.end());
}

}  // namespace

nt::app::EditResult setTypedClipNotes(const schema::Root& before, const QJsonObject& payload) {
    const auto clipId = payload.value(u"clipId").toString();
    QJsonArray cleanNotes;
    if (clipId.isEmpty() || !payload.value(u"notes").isArray() ||
        !sanitizeNotes(payload.value(u"notes").toArray(), cleanNotes)) {
        return {};
    }
    std::size_t clipIdx = 0;
    if (!isEditableTypedMidiClip(before, clipId, false, clipIdx)) { return {}; }
    const auto nextList = noteListFromCleanArray(cleanNotes);
    const auto nextRoot = app::updateClipAt(before, clipIdx, [&](schema::TimelineClip clip) {
        clip.notes = nextList;
        return clip;
    });
    if (nextRoot == before) { return {}; }
    return {nextRoot, {}};
}

nt::app::EditResult setTypedClipControllers(const schema::Root& before, const QJsonObject& payload) {
    const auto clipId = payload.value(u"clipId").toString();
    QJsonArray cleanLanes;
    if (clipId.isEmpty() || !payload.value(u"controllers").isArray() ||
        !sanitizeControllers(payload.value(u"controllers").toArray(), cleanLanes)) {
        return {};
    }
    std::size_t clipIdx = 0;
    if (!isEditableTypedMidiClip(before, clipId, true, clipIdx)) { return {}; }
    const auto nextRoot = app::updateClipAt(before, clipIdx, [&](schema::TimelineClip clip) {
        if (cleanLanes.isEmpty()) {
            clip.controllers.reset();
        } else {
            clip.controllers = controllerListFromCleanArray(cleanLanes);
        }
        return clip;
    });
    if (nextRoot == before) { return {}; }
    return {nextRoot, {}};
}

nt::app::EditResult setTypedClipEvents(const schema::Root& before, const QJsonObject& payload) {
    const auto clipId = payload.value(u"clipId").toString();
    QJsonArray cleanNotes;
    QJsonArray cleanLanes;
    if (clipId.isEmpty() || !payload.value(u"notes").isArray() || !payload.value(u"controllers").isArray() ||
        !sanitizeNotes(payload.value(u"notes").toArray(), cleanNotes) ||
        !sanitizeControllers(payload.value(u"controllers").toArray(), cleanLanes)) {
        return {};
    }
    std::size_t clipIdx = 0;
    if (!isEditableTypedMidiClip(before, clipId, true, clipIdx)) { return {}; }
    const auto nextNotes = noteListFromCleanArray(cleanNotes);
    const auto nextRoot = app::updateClipAt(before, clipIdx, [&](schema::TimelineClip clip) {
        clip.notes = nextNotes;
        if (cleanLanes.isEmpty()) {
            clip.controllers.reset();
        } else {
            clip.controllers = controllerListFromCleanArray(cleanLanes);
        }
        return clip;
    });
    if (nextRoot == before) { return {}; }
    return {nextRoot, {}};
}

namespace {

// The largest tick a note takes (2^53 - 1). It also keeps the casts to int64_t defined.
constexpr double kMaxTick = 9007199254740991.0;

// Math.round at the QML boundary: half steps round up, also below zero.
double roundHalfUp(double value) { return std::floor(value + 0.5); }

// The rows of the notes that `ids` name, ascending and without repeats.
std::vector<std::size_t> noteRows(const schema::List<schema::MidiNote>& notes, const QStringList& ids,
                                  const QHash<QString, std::size_t>* hint) {
    std::vector<std::size_t> rows;
    rows.reserve(static_cast<std::size_t>(ids.size()));
    bool hinted = hint != nullptr;
    if (hinted) {
        for (const auto& id : ids) {
            const auto row = hint->constFind(id);
            if (row == hint->cend()) { continue; }
            if (*row >= notes.size() || notes[*row].id != id) { hinted = false; break; }
            rows.push_back(*row);
        }
    }
    if (!hinted) {
        rows.clear();
        QHash<QString, std::size_t> positions;
        positions.reserve(static_cast<qsizetype>(notes.size()));
        std::size_t row = 0;
        for (const auto& note : notes) { positions.insert(note.id, row++); }
        for (const auto& id : ids) {
            const auto found = positions.constFind(id);
            if (found != positions.cend()) { rows.push_back(*found); }
        }
    }
    std::sort(rows.begin(), rows.end());
    rows.erase(std::unique(rows.begin(), rows.end()), rows.end());
    return rows;
}

// The curve value at `tick`: the kind's neutral before the first point, linear between
// points, held after the last (PianoRollNotes.js expressionValueAt).
double expressionValueAt(const schema::List<schema::MidiExpressionPoint>& points, double neutral, int64_t tick) {
    if (points.empty() || tick < points[0].tick) { return neutral; }
    for (std::size_t i = 0; i < points.size(); ++i) {
        if (points[i].tick < tick) { continue; }
        if (i == 0 || points[i].tick == tick) { return points[i].value; }
        const auto& from = points[i - 1];
        const auto span = static_cast<double>(points[i].tick - from.tick);
        return from.value + (points[i].value - from.value) * static_cast<double>(tick - from.tick) / span;
    }
    return points[points.size() - 1].value;
}

// The note with its expression cut to its length (PianoRollNotes.js fitExpression). A cut
// curve ends at the note end with its value there, rounded to two decimals.
schema::MidiNote fitTypedExpression(schema::MidiNote note) {
    if (!note.expression()) { return note; }
    auto expression = note.expression()->get();
    const int64_t end = note.durationTick;
    bool changed = false;
    const auto fit = [&](std::optional<schema::List<schema::MidiExpressionPoint>>& curve, double neutral) {
        if (!curve) { return; }
        std::vector<schema::MidiExpressionPoint> kept;
        for (const auto& point : *curve) {
            if (point.tick <= end) { kept.push_back(point); }
        }
        if (kept.size() == curve->size()) { return; }
        changed = true;
        if (kept.empty() || kept.back().tick < end) {
            const double value = roundHalfUp(expressionValueAt(*curve, neutral, end) * 100) / 100;
            kept.push_back(schema::MidiExpressionPoint{}.withTick(end).withValue(value));
        }
        curve = schema::List<schema::MidiExpressionPoint>(kept.begin(), kept.end());
    };
    fit(expression.pitch, 0);
    fit(expression.volume, 1);
    fit(expression.pan, 0);
    fit(expression.brightness, 0.5);
    if (!changed) { return note; }
    note.editCold([&](schema::MidiNoteCold& cold) { cold.expression = schema::Box<schema::MidiNoteExpression>(std::move(expression)); });
    return note;
}

// Applies `change` to the notes at `rows` and installs the list. No result when no note changes.
template <typename Change>
nt::app::EditResult changeTypedNotes(const schema::Root& before, std::size_t clipIdx,
                                     const std::vector<std::size_t>& rows, Change&& change) {
    auto notes = *before->clips[clipIdx].get().notes;
    bool changed = false;
    for (const auto row : rows) {
        auto next = change(notes[row]);
        if (next == notes[row]) { continue; }
        changed = true;
        notes = std::move(notes).set(row, std::move(next));
    }
    if (!changed) { return {}; }
    const auto nextRoot = app::updateClipAt(before, clipIdx, [&](schema::TimelineClip clip) {
        clip.notes = std::move(notes);
        return clip;
    });
    if (nextRoot == before) { return {}; }
    return {nextRoot, {}};
}

bool sanitizeTypedExpressionCurve(const std::optional<schema::List<schema::MidiExpressionPoint>>& curve,
                                  double low, double high, double neutral, int64_t durationTick, bool trim,
                                  std::optional<schema::List<schema::MidiExpressionPoint>>& out) {
    if (!curve) {
        out.reset();
        return true;
    }
    if (curve->size() > static_cast<std::size_t>(MAX_EXPRESSION_POINTS)) {
        return false;
    }
    const double maxAllowedTick = trim ? kMaxTick : static_cast<double>(durationTick);
    std::vector<schema::MidiExpressionPoint> valid;
    valid.reserve(curve->size());
    int64_t previous = 0;
    for (const auto& point : *curve) {
        if (!point.has(schema::MidiExpressionPoint::Field::Tick) ||
            !point.has(schema::MidiExpressionPoint::Field::Value)) {
            return false;
        }
        const double tick = static_cast<double>(point.tick);
        if (!std::isfinite(tick) || point.tick < 0 || tick > maxAllowedTick || point.tick < previous ||
            !std::isfinite(point.value) || point.value < low || point.value > high) {
            return false;
        }
        previous = point.tick;
        valid.push_back(schema::MidiExpressionPoint{}.withTick(point.tick).withValue(point.value));
    }
    if (trim) {
        std::vector<schema::MidiExpressionPoint> kept;
        kept.reserve(valid.size() + 1);
        for (const auto& point : valid) {
            if (point.tick <= durationTick) {
                kept.push_back(point);
            }
        }
        if (kept.size() < valid.size() && (kept.empty() || kept.back().tick < durationTick)) {
            double atEnd = neutral;
            const double duration = static_cast<double>(durationTick);
            for (std::size_t p = 0; p < valid.size(); ++p) {
                const double tick = static_cast<double>(valid[p].tick);
                if (tick > duration) {
                    if (p > 0) {
                        const double from = static_cast<double>(valid[p - 1].tick);
                        const double val = valid[p - 1].value;
                        atEnd = val + (valid[p].value - val) * (duration - from) / (tick - from);
                    }
                    break;
                }
                atEnd = valid[p].value;
            }
            if (!std::isfinite(atEnd) || atEnd < low || atEnd > high) {
                return false;
            }
            kept.push_back(schema::MidiExpressionPoint{}.withTick(durationTick).withValue(atEnd));
        }
        if (kept.size() > static_cast<std::size_t>(MAX_EXPRESSION_POINTS)) {
            return false;
        }
        valid = std::move(kept);
    }
    out = schema::List<schema::MidiExpressionPoint>(valid.begin(), valid.end());
    return true;
}

std::optional<schema::MidiNote> updatedTypedNote(const QString& name, const schema::MidiNote* existing,
                                                 const QJsonObject& patch, bool adding) {
    if (adding || name == u"midi.patchNotes") {
        const auto updated = updatedNote(name, {}, patch, adding);
        if (!updated) { return std::nullopt; }
        return noteFromCleanJson(*updated);
    }
    if (!existing) { return std::nullopt; }
    const bool isMove = (name == u"midi.moveNotes");
    const bool isResize = (name == u"midi.resizeNotes");
    const bool isVelocity = (name == u"midi.setNoteVelocities");
    if (!isMove && !isResize && !isVelocity) { return std::nullopt; }
    if ((isResize && !patch.contains(u"durationTick")) || (isVelocity && !patch.contains(u"velocity"))) {
        return std::nullopt;
    }
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        const QString& k = it.key();
        const bool allowed = (k == u"id") ||
                             (isMove && (k == u"startTick" || k == u"pitch")) ||
                             (isResize && k == u"durationTick") ||
                             (isVelocity && k == u"velocity");
        if (!allowed) { return std::nullopt; }
    }

    const auto readIntField = [&](QLatin1StringView key, bool hasTyped, int64_t typedValue,
                                  double low, double high, int64_t& out) -> bool {
        if (patch.contains(key)) {
            double v = 0;
            if (!integerIn(patch.value(key), low, high, v)) { return false; }
            out = static_cast<int64_t>(v);
            return true;
        }
        if (hasTyped) {
            const double v = static_cast<double>(typedValue);
            if (!std::isfinite(v) || v < low || v > high) { return false; }
            out = typedValue;
            return true;
        }
        if (existing->extras.contains(key)) {
            double v = 0;
            if (!integerIn(existing->extras.value(key), low, high, v)) { return false; }
            out = static_cast<int64_t>(v);
            return true;
        }
        return false;
    };

    int64_t pitch = 0;
    int64_t velocity = 0;
    int64_t startTick = 0;
    int64_t durationTick = 0;
    if (!readIntField(QLatin1StringView("pitch"), existing->has(schema::MidiNote::Field::Pitch), existing->pitch, 0, 127, pitch) ||
        !readIntField(QLatin1StringView("velocity"), existing->has(schema::MidiNote::Field::Velocity), existing->velocity, 1, 127, velocity) ||
        !readIntField(QLatin1StringView("startTick"), existing->has(schema::MidiNote::Field::StartTick), existing->startTick, 0, kMaxTick, startTick) ||
        !readIntField(QLatin1StringView("durationTick"), existing->has(schema::MidiNote::Field::DurationTick), existing->durationTick, 1, kMaxTick, durationTick)) {
        return std::nullopt;
    }

    std::optional<bool> muted;
    if (existing->muted()) {
        muted = *existing->muted();
    } else if (existing->extras.contains(u"muted")) {
        if (!existing->extras.value(u"muted").isBool()) { return std::nullopt; }
        muted = existing->extras.value(u"muted").toBool();
    }

    std::optional<int64_t> channel;
    if (existing->channel()) {
        if (*existing->channel() < 0 || *existing->channel() > 15) { return std::nullopt; }
        channel = *existing->channel();
    } else if (existing->extras.contains(u"channel")) {
        double v = 0;
        if (!integerIn(existing->extras.value(u"channel"), 0, 15, v)) { return std::nullopt; }
        channel = static_cast<int64_t>(v);
    }

    std::optional<int64_t> releaseVelocity;
    if (existing->releaseVelocity()) {
        if (*existing->releaseVelocity() < 0 || *existing->releaseVelocity() > 127) { return std::nullopt; }
        releaseVelocity = *existing->releaseVelocity();
    } else if (existing->extras.contains(u"releaseVelocity")) {
        double v = 0;
        if (!integerIn(existing->extras.value(u"releaseVelocity"), 0, 127, v)) { return std::nullopt; }
        releaseVelocity = static_cast<int64_t>(v);
    }

    std::optional<schema::MidiNoteExpression> expression;
    if (existing->expression()) {
        const auto& srcExpr = existing->expression()->get();
        if (srcExpr.extras.contains(u"pitch") || srcExpr.extras.contains(u"volume") ||
            srcExpr.extras.contains(u"pan") || srcExpr.extras.contains(u"brightness")) {
            return std::nullopt;
        }
        schema::MidiNoteExpression cleanExpr;
        if (!sanitizeTypedExpressionCurve(srcExpr.pitch, -48.0, 48.0, 0.0, durationTick, isResize, cleanExpr.pitch) ||
            !sanitizeTypedExpressionCurve(srcExpr.volume, 0.0, 4.0, 1.0, durationTick, isResize, cleanExpr.volume) ||
            !sanitizeTypedExpressionCurve(srcExpr.pan, -1.0, 1.0, 0.0, durationTick, isResize, cleanExpr.pan) ||
            !sanitizeTypedExpressionCurve(srcExpr.brightness, 0.0, 1.0, 0.5, durationTick, isResize, cleanExpr.brightness)) {
            return std::nullopt;
        }
        expression = std::move(cleanExpr);
    } else if (existing->extras.contains(u"expression")) {
        return std::nullopt;
    }

    auto noteId = patch.value(u"id").toString();
    if (noteId.isEmpty()) {
        noteId = QUuid::createUuid().toString(QUuid::Id128);
    }
    schema::MidiNote out;
    out = out.withId(noteId).withPitch(pitch).withVelocity(velocity).withStartTick(startTick).withDurationTick(durationTick);
    if (muted || channel || releaseVelocity || expression) {
        out.editCold([&](schema::MidiNoteCold& cold) {
            cold.muted = muted;
            cold.channel = channel;
            cold.releaseVelocity = releaseVelocity;
            if (expression) {
                cold.expression = schema::Box<schema::MidiNoteExpression>(std::move(*expression));
            }
        });
    }
    return out;
}

}  // namespace

nt::app::EditResult moveTypedNotes(const schema::Root& before, const QString& clipId, const QStringList& ids,
                                   double deltaTick, double deltaPitch, const QHash<QString, std::size_t>* rows) {
    std::size_t clipIdx = 0;
    if (!std::isfinite(deltaTick) || !std::isfinite(deltaPitch) || !isEditableTypedMidiClip(before, clipId, true, clipIdx)) { return {}; }
    const auto& clip = before->clips[clipIdx].get();
    if (!clip.notes) { return {}; }
    const auto chosen = noteRows(*clip.notes, ids, rows);
    if (chosen.empty()) { return {}; }
    int64_t minStart = std::numeric_limits<int64_t>::max(), minPitch = 127, maxPitch = 0;
    for (const auto row : chosen) {
        const auto& note = (*clip.notes)[row];
        minStart = std::min(minStart, note.startTick);
        minPitch = std::min(minPitch, note.pitch);
        maxPitch = std::max(maxPitch, note.pitch);
    }
    const auto dt = static_cast<int64_t>(std::max(-static_cast<double>(minStart), std::clamp(roundHalfUp(deltaTick), -kMaxTick, kMaxTick)));
    const auto dp = static_cast<int64_t>(std::max(-static_cast<double>(minPitch),
        std::min(static_cast<double>(127 - maxPitch), std::clamp(roundHalfUp(deltaPitch), -kMaxTick, kMaxTick))));
    if (dt == 0 && dp == 0) { return {}; }
    return changeTypedNotes(before, clipIdx, chosen, [dt, dp](const schema::MidiNote& note) {
        return note.withStartTick(note.startTick + dt).withPitch(note.pitch + dp);
    });
}

nt::app::EditResult resizeTypedNotes(const schema::Root& before, const QString& clipId, const QStringList& ids,
                                     double deltaTick, double minTick, const QHash<QString, std::size_t>* rows) {
    std::size_t clipIdx = 0;
    if (!std::isfinite(deltaTick) || !isEditableTypedMidiClip(before, clipId, true, clipIdx)) { return {}; }
    const auto& clip = before->clips[clipIdx].get();
    if (!clip.notes) { return {}; }
    const auto chosen = noteRows(*clip.notes, ids, rows);
    const double shortest = std::max(1.0, std::isfinite(minTick) && minTick != 0 ? std::min(roundHalfUp(minTick), kMaxTick) : 1.0);
    return changeTypedNotes(before, clipIdx, chosen, [shortest, deltaTick](const schema::MidiNote& note) {
        const double length = std::max(shortest, std::min(roundHalfUp(static_cast<double>(note.durationTick) + deltaTick), kMaxTick));
        return fitTypedExpression(note.withDurationTick(static_cast<int64_t>(length)));
    });
}

nt::app::EditResult patchTypedNotes(const QString& name, const schema::Root& before, const QJsonObject& payload) {
    const auto id = payload.value(u"clipId").toString();
    std::size_t clipIdx = 0;
    if (!isEditableTypedMidiClip(before, id, true, clipIdx)) {
        throw std::invalid_argument("Clip is missing, locked, non-MIDI or a pattern region.");
    }
    const auto& oldClip = before->clips[clipIdx].get();
    static const schema::List<schema::MidiNote> emptyNotes;
    const auto& oldNotes = oldClip.notes ? *oldClip.notes : emptyNotes;

    QHash<QString, std::size_t> positions;
    positions.reserve(static_cast<qsizetype>(oldNotes.size()));
    std::size_t noteIdx = 0;
    immer::for_each_chunk(oldNotes, [&](const schema::MidiNote* first, const schema::MidiNote* last) {
        for (auto it = first; it != last; ++it, ++noteIdx) {
            if (it->id.isEmpty() || positions.contains(it->id)) {
                throw std::invalid_argument("Duplicate or missing note id in clip.");
            }
            positions.insert(it->id, noteIdx);
        }
    });

    QSet<QString> seen, removed;
    std::vector<std::pair<std::size_t, schema::MidiNote>> updatedEntries;
    std::vector<std::size_t> removedIndices;
    std::vector<schema::MidiNote> addedEntries;

    const auto markRemoved = [&](const QJsonValue& value) {
        if (!value.isArray()) { return false; }
        for (const auto& entry : value.toArray()) {
            const auto noteId = resolveNoteId(positions, entry.toString());
            if (!positions.contains(noteId) || removed.contains(noteId) || seen.contains(noteId)) { return false; }
            removed.insert(noteId);
            removedIndices.push_back(positions.value(noteId));
        }
        return true;
    };

    if (name == u"midi.removeNotes") {
        if (!markRemoved(payload.value(u"noteIds"))) {
            throw std::invalid_argument("Invalid or duplicate removed note id.");
        }
    } else {
        if (!payload.value(u"notes").isArray()) {
            throw std::invalid_argument("Invalid notes array or note limit exceeded.");
        }
        const auto updates = payload.value(u"notes").toArray();
        if (updates.size() > MAX_NOTES_PER_CLIP) {
            throw std::invalid_argument("Invalid notes array or note limit exceeded.");
        }
        for (const auto& entry : updates) {
            if (!entry.isObject()) {
                throw std::invalid_argument("Invalid notes array or note limit exceeded.");
            }
            auto patch = entry.toObject();
            const bool adding = (name == u"midi.addNotes");
            const auto noteId = adding ? patch.value(u"id").toString()
                                       : resolveNoteId(positions, patch.value(u"id").toString());
            patch.insert(QStringLiteral("id"), noteId);
            const bool exists = positions.contains(noteId);
            if (noteId.isEmpty() || seen.contains(noteId) || (adding ? exists : !exists)) {
                throw std::invalid_argument("Invalid or duplicate patch note id.");
            }
            seen.insert(noteId);
            const std::size_t pos = adding ? 0 : positions.value(noteId);
            const auto updated = updatedTypedNote(name, adding ? nullptr : &oldNotes[pos], patch, adding);
            if (!updated) {
                throw std::invalid_argument("Invalid note patch fields, values or expression.");
            }
            schema::MidiNote note = *updated;
            if (adding) {
                addedEntries.push_back(std::move(note));
            } else if (oldNotes[pos] != note) {
                updatedEntries.emplace_back(pos, std::move(note));
            }
        }
        if (name == u"midi.patchNotes" && payload.contains(u"noteIds") && !markRemoved(payload.value(u"noteIds"))) {
            throw std::invalid_argument("Invalid or duplicate removed note id.");
        }
    }

    if (name == u"midi.patchNotes" && payload.contains(u"addedNotes")) {
        if (!payload.value(u"addedNotes").isArray()) {
            throw std::invalid_argument("Invalid added notes.");
        }
        for (const auto& value : payload.value(u"addedNotes").toArray()) {
            if (!value.isObject()) { throw std::invalid_argument("Invalid added note."); }
            const auto patch = value.toObject();
            const auto noteId = patch.value(u"id").toString();
            if (noteId.isEmpty() || positions.contains(noteId) || seen.contains(noteId)) {
                throw std::invalid_argument("Duplicate added note id.");
            }
            const auto added = updatedNote(QStringLiteral("midi.addNotes"), {}, patch, true);
            if (!added) { throw std::invalid_argument("Invalid added note."); }
            seen.insert(noteId);
            addedEntries.push_back(noteFromCleanJson(*added));
        }
    }

    const std::size_t nextSize = oldNotes.size() - removedIndices.size() + addedEntries.size();
    if (nextSize > static_cast<std::size_t>(MAX_NOTES_PER_CLIP)) {
        throw std::invalid_argument("Invalid notes array or note limit exceeded.");
    }
    if (updatedEntries.empty() && removedIndices.empty() && addedEntries.empty()) {
        return {};
    }

    // Apply updates, removals (descending so earlier indices stay valid), and additions
    // directly on the persistent flex_vector<MidiNote> (O(log N) per changed note!).
    schema::List<schema::MidiNote> nextNotes = oldNotes;
    for (auto& [pos, note] : updatedEntries) {
        nextNotes = nextNotes.set(pos, std::move(note));
    }
    if (!removedIndices.empty()) {
        std::sort(removedIndices.begin(), removedIndices.end(), std::greater<std::size_t>());
        for (const std::size_t idx : removedIndices) {
            nextNotes = nextNotes.erase(idx);
        }
    }
    for (auto& added : addedEntries) {
        nextNotes = nextNotes.push_back(std::move(added));
    }

    const schema::Root nextRoot = app::updateClipAt(before, clipIdx, [&](schema::TimelineClip clip) {
        clip.notes = std::move(nextNotes);
        return clip;
    });
    if (nextRoot == before) { return {}; }
    return {nextRoot, {}};
}

}  // namespace nt::midi
