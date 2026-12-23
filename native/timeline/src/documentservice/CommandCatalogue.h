#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QSet>
#include <QStringList>
#include <QStringView>

#include <cmath>
#include <initializer_list>
#include <optional>
#include <utility>

namespace nt::documentservice::commands {

enum class Operation {
    Move, Trim, RippleTrim, Split, Delete, RippleDelete, Drop, Roll, Stretch, Slide, Slip, Gap, Range,
    Group, Ungroup, CreateTrack, TrackSetting, DuplicateTrack, RemoveTrack, AddText, Reorder,
    Transition, TransitionDuration, RemoveTransition, FrameHold, InsertFrameHold, FrameHoldOptions,
    AddMarker, UpdateMarkers, RemoveMarkers, AutomationMode, AutomationPass,
    KeyInput, KeyField, KeyStopwatch, KeyToggle, KeyDelete, KeyRows, KeyMove, KeyEasing, KeyAnimations, KeyMoveMany, KeyEasingMany, KeyDeleteMany, KeyBypass, MidiNotes, MidiControllers, MidiEvents, MidiMove, MidiResize, MidiVelocity, MidiAdd, MidiRemove, MidiPatch,
    ClipboardPaste, ClipboardInsert, ClipboardAttributes, ClipboardDuplicate, ClipboardDuplicateGap, ClipboardDragCopy, TranscriptionResult
};

struct Contract {
    Operation operation;
    QStringView name;
    QStringView payload;
    QStringView fields;
};

struct Handler {
    Operation operation;
    QStringView name;
    QStringView variant = {};
    bool targeting = false;
};

// Only these operations can be published or dispatched by the document service.
inline constexpr Contract catalogue[]{
    {Operation::Move, u"moveClips", u"clipId and/or selectedIds; exactly one of deltaMs or integer frames; optional linked and, with deltaMs, toTrackId", u"clipId selectedIds deltaMs frames toTrackId linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Trim, u"trimClip", u"clipId, edge (start or end), deltaMs; optional linked and maxSourceDurationMs", u"clipId edge deltaMs linked maxSourceDurationMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::RippleTrim, u"rippleTrimClip", u"clipId, edge (start or end), deltaMs; optional linked, maxSourceDurationMs, and targeting", u"clipId edge deltaMs linked maxSourceDurationMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Split, u"splitClips", u"scope (clip, selection, or all), atMs; clipId for clip, nonempty selectedIds for selection; optional crossing (shorten or split)", u"scope atMs clipId selectedIds crossing linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Delete, u"deleteClips", u"selectedIds or clipId", u"clipId selectedIds linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::RippleDelete, u"rippleDeleteClips", u"selectedIds or clipId; optional targeting", u"clipId selectedIds linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Drop, u"resolveDropAction", u"selectedIds or clipId, mode (overwrite, insert, or overlap); optional targeting", u"clipId selectedIds mode linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Roll, u"rollClipEdge", u"clipId, edge (start or end), deltaMs; optional linked and maxSourceDurationMs", u"clipId edge deltaMs linked maxSourceDurationMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Stretch, u"rateStretchClip", u"clipId, edge (start or end), positive durationMs; optional linked", u"clipId edge durationMs linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Slide, u"slideClip", u"clipId, deltaMs; optional linked", u"clipId deltaMs linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Slip, u"slipClip", u"clipId, sourceDeltaMs; optional linked and maxSourceDurationMs", u"clipId sourceDeltaMs linked maxSourceDurationMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Gap, u"closeGapAt", u"trackId, timeMs; optional targeting", u"trackId timeMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Range, u"removeRange", u"startMs, endMs; optional ripple, targeting, joinFadeMs and joinFadeTrackIds", u"startMs endMs ripple untargetedTrackIds syncLockOffTrackIds joinFadeMs joinFadeTrackIds"},
    {Operation::Group, u"groupClips", u"selectedIds or clipId; optional linked", u"clipId selectedIds linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::Ungroup, u"ungroupClips", u"selectedIds or clipId", u"clipId selectedIds linked untargetedTrackIds syncLockOffTrackIds"},
    {Operation::CreateTrack, u"createTrack", u"type (video, audio, overlay, subtitle, midi, or chord); optional name and integer atIndex; append when atIndex is omitted", u"type name atIndex"},
    {Operation::TrackSetting, u"setTrack", u"trackId, property (name, heightPx, visible, locked, muted, or solo), value; name is a string, heightPx a finite number, the others booleans", u"trackId property value"},
    {Operation::DuplicateTrack, u"duplicateTrack", u"trackId", u"trackId"},
    {Operation::RemoveTrack, u"removeTrack", u"trackId", u"trackId"},
    {Operation::AddText, u"addTextOnTop", u"atMs; optional text and positive durationMs", u"atMs text durationMs"},
    {Operation::Reorder, u"reorderTracks", u"nonempty orderedIds", u"orderedIds"},
    {Operation::Transition, u"setClipTransition", u"clipId and either mode or patch; optional sourceCaps keyed by clip ID", u"clipId mode patch sourceCaps"},
    {Operation::TransitionDuration, u"setTransitionDuration", u"clipId, durationMs; optional sourceCaps keyed by clip ID", u"clipId durationMs sourceCaps"},
    {Operation::RemoveTransition, u"removeTransition", u"clipId", u"clipId"},
    {Operation::FrameHold, u"frameHold.add", u"clipIds, atMs", u"clipIds atMs"},
    {Operation::InsertFrameHold, u"frameHold.insertSegment", u"clipId, atMs, positive durationMs; optional syncLockOffTrackIds", u"clipId atMs durationMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::FrameHoldOptions, u"frameHold.options", u"clipIds; optional enabled and holdOn; playheadMs or timeMs required for the corresponding holdOn mode", u"clipIds enabled holdOn playheadMs timeMs"},
    {Operation::AddMarker, u"markers.add", u"timeMs; optional id, label, durationMs, color, note and author", u"timeMs id label durationMs color note author"},
    {Operation::UpdateMarkers, u"markers.update", u"ids, patch of label, timeMs, durationMs, color, note or author; time or duration changes require one ID", u"ids patch"},
    {Operation::RemoveMarkers, u"markers.remove", u"either ids (bulk removal) or id (single legacy removal semantics)", u"ids id"},
    {Operation::AutomationMode, u"setTrackAutomationMode", u"trackId, mode (off, read, touch, latch or write)", u"trackId mode"},
    {Operation::AutomationPass, u"writeTrackAutomationPass", u"trackId, param, pass with startMs, endMs and ordered samples; optional target, base and wasWrite", u"trackId param target pass base wasWrite"},
    {Operation::KeyInput, u"keyframes.input", u"Fields for keyframes.input", u"clipId row input value atMs"},
    {Operation::KeyField, u"keyframes.field", u"Fields for keyframes.field", u"clipId field value atMs"},
    {Operation::KeyStopwatch, u"keyframes.stopwatch", u"Fields for keyframes.stopwatch", u"clipId row atMs"},
    {Operation::KeyToggle, u"keyframes.toggle", u"Fields for keyframes.toggle", u"clipId row atMs"},
    {Operation::KeyDelete, u"keyframes.delete", u"Fields for keyframes.delete", u"clipId row atMs"},
    {Operation::KeyRows, u"keyframes.key", u"Fields for keyframes.key", u"clipId rows atMs"},
    {Operation::KeyMove, u"keyframes.move", u"Fields for keyframes.move", u"clipId row fromMs toMs atMs"},
    {Operation::KeyEasing, u"keyframes.easing", u"Fields for keyframes.easing", u"clipId row easing atMs"},
    {Operation::KeyAnimations, u"keyframes.animations", u"Fields for keyframes.animations", u"clipId animations atMs"},
    {Operation::KeyMoveMany, u"keyframes.moveMany", u"Fields for keyframes.moveMany", u"clipId keys deltaMs atMs"},
    {Operation::KeyEasingMany, u"keyframes.easingMany", u"Fields for keyframes.easingMany", u"clipId keys easing atMs"},
    {Operation::KeyDeleteMany, u"keyframes.deleteMany", u"Fields for keyframes.deleteMany", u"clipId keys atMs"},
    {Operation::KeyBypass, u"keyframes.bypass", u"Fields for keyframes.bypass", u"clipId group enabled atMs"},
    {Operation::MidiNotes, u"midi.setNotes", u"Fields for midi.setNotes", u"clipId notes"},
    {Operation::MidiControllers, u"midi.setControllers", u"Fields for midi.setControllers", u"clipId controllers"},
    {Operation::MidiEvents, u"midi.setEvents", u"Fields for midi.setEvents", u"clipId notes controllers"},
    {Operation::MidiMove, u"midi.moveNotes", u"Fields for midi.moveNotes", u"clipId notes noteIds deltaTick deltaPitch"},
    {Operation::MidiResize, u"midi.resizeNotes", u"Fields for midi.resizeNotes", u"clipId notes noteIds deltaTick minTick"},
    {Operation::MidiVelocity, u"midi.setNoteVelocities", u"Fields for midi.setNoteVelocities", u"clipId notes"},
    {Operation::MidiAdd, u"midi.addNotes", u"Fields for midi.addNotes", u"clipId notes"},
    {Operation::MidiRemove, u"midi.removeNotes", u"Fields for midi.removeNotes", u"clipId noteIds"},
    {Operation::MidiPatch, u"midi.patchNotes", u"Fields for midi.patchNotes", u"clipId notes noteIds addedNotes"},
    {Operation::ClipboardPaste, u"paste", u"clips atMs mode untargetedTrackIds syncLockOffTrackIds", u"clips atMs mode untargetedTrackIds syncLockOffTrackIds"},
    {Operation::ClipboardInsert, u"pasteInsert", u"clips atMs mode untargetedTrackIds syncLockOffTrackIds", u"clips atMs mode untargetedTrackIds syncLockOffTrackIds"},
    {Operation::ClipboardAttributes, u"pasteAttributes", u"selectedIds source groups", u"selectedIds source groups"},
    {Operation::ClipboardDuplicate, u"duplicate", u"clipId selectedIds linked mode offsetMs untargetedTrackIds syncLockOffTrackIds", u"clipId selectedIds linked mode offsetMs untargetedTrackIds syncLockOffTrackIds"},
    {Operation::ClipboardDuplicateGap, u"duplicateWithGap", u"clipId selectedIds linked mode untargetedTrackIds syncLockOffTrackIds", u"clipId selectedIds linked mode untargetedTrackIds syncLockOffTrackIds"},
    {Operation::ClipboardDragCopy, u"altDragCopy", u"clipId selectedIds linked mode deltaMs toTrackId untargetedTrackIds syncLockOffTrackIds", u"clipId selectedIds linked mode deltaMs toTrackId untargetedTrackIds syncLockOffTrackIds"},
    {Operation::TranscriptionResult, u"assist.applyTranscription", u"clipId, expectedClip observed at request time, and clip-relative words", u"clipId expectedClip words"},
};

inline constexpr Handler handlers[]{
    {Operation::Move, u"moveClip", u"clip"},
    {Operation::Move, u"moveSelectedClips", u"selection"},
    {Operation::Move, u"nudge", u"frames"},
    {Operation::Trim, u"trimClipStart", u"start"},
    {Operation::Trim, u"trimClipEnd", u"end"},
    {Operation::RippleTrim, u"rippleTrimClipStart", u"start", true},
    {Operation::RippleTrim, u"rippleTrimClipEnd", u"end", true},
    {Operation::Split, u"splitClipAtTime", u"clip"},
    {Operation::Split, u"splitSelectedAtPlayhead", u"selection"},
    {Operation::Delete, u"deleteSelected"},
    {Operation::RippleDelete, u"rippleDeleteSelected", {}, true},
    {Operation::Drop, u"resolveDropAction", {}, true},
    {Operation::Roll, u"rollClipEdge"},
    {Operation::Stretch, u"rateStretchClip"},
    {Operation::Slide, u"slideClip"},
    {Operation::Slip, u"slipClip"},
    {Operation::Gap, u"closeGapAt", {}, true},
    {Operation::Range, u"removeRange", {}, true},
    {Operation::Group, u"groupClips"},
    {Operation::Ungroup, u"ungroupClips"},
    {Operation::CreateTrack, u"addTrack", u"append"},
    {Operation::CreateTrack, u"insertTrack", u"atIndex"},
    {Operation::TrackSetting, u"setTrackName", u"name"},
    {Operation::TrackSetting, u"setTrackHeight", u"heightPx"},
    {Operation::TrackSetting, u"setTrackVisible", u"visible"},
    {Operation::TrackSetting, u"setTrackLocked", u"locked"},
    {Operation::TrackSetting, u"setTrackMuted", u"muted"},
    {Operation::TrackSetting, u"setTrackSolo", u"solo"},
    {Operation::DuplicateTrack, u"duplicateTrack"},
    {Operation::RemoveTrack, u"removeTrack"},
    {Operation::AddText, u"addTextOnTop"},
    {Operation::Reorder, u"reorderTracks"},
    {Operation::Transition, u"setClipTransition"},
    {Operation::TransitionDuration, u"setTransitionDuration"},
    {Operation::RemoveTransition, u"removeTransition"},
    {Operation::FrameHold, u"frameHold.add"},
    {Operation::InsertFrameHold, u"frameHold.insertSegment", {}, true},
    {Operation::FrameHoldOptions, u"frameHold.options"},
    {Operation::AddMarker, u"markers.add"},
    {Operation::AddMarker, u"addMarker", u"legacy"},
    {Operation::UpdateMarkers, u"markers.update"},
    {Operation::RemoveMarkers, u"markers.remove"},
    {Operation::RemoveMarkers, u"deleteMarker", u"single"},
    {Operation::AutomationMode, u"setTrackAutomationMode"},
    {Operation::AutomationPass, u"writeTrackAutomationPass"},
    {Operation::KeyInput, u"keyframes.input"},
    {Operation::KeyField, u"keyframes.field"},
    {Operation::KeyStopwatch, u"keyframes.stopwatch"},
    {Operation::KeyToggle, u"keyframes.toggle"},
    {Operation::KeyDelete, u"keyframes.delete"},
    {Operation::KeyRows, u"keyframes.key"},
    {Operation::KeyMove, u"keyframes.move"},
    {Operation::KeyEasing, u"keyframes.easing"},
    {Operation::KeyAnimations, u"keyframes.animations"},
    {Operation::KeyMoveMany, u"keyframes.moveMany"},
    {Operation::KeyEasingMany, u"keyframes.easingMany"},
    {Operation::KeyDeleteMany, u"keyframes.deleteMany"},
    {Operation::KeyBypass, u"keyframes.bypass"},
    {Operation::MidiNotes, u"midi.setNotes"},
    {Operation::MidiControllers, u"midi.setControllers"},
    {Operation::MidiEvents, u"midi.setEvents"},
    {Operation::MidiMove, u"midi.moveNotes"},
    {Operation::MidiResize, u"midi.resizeNotes"},
    {Operation::MidiVelocity, u"midi.setNoteVelocities"},
    {Operation::MidiAdd, u"midi.addNotes"},
    {Operation::MidiRemove, u"midi.removeNotes"},
    {Operation::MidiPatch, u"midi.patchNotes"},
    {Operation::ClipboardPaste, u"paste", {}, true},
    {Operation::ClipboardInsert, u"pasteInsert", {}, true},
    {Operation::ClipboardAttributes, u"pasteAttributes", {}, true},
    {Operation::ClipboardDuplicate, u"duplicate", {}, true},
    {Operation::ClipboardDuplicateGap, u"duplicateWithGap", {}, true},
    {Operation::ClipboardDragCopy, u"altDragCopy", {}, true},
    {Operation::TranscriptionResult, u"assist.applyTranscription"},
};

constexpr bool sameName(QStringView a, QStringView b) {
    if (a.size() != b.size()) { return false; }
    for (qsizetype i = 0; i < a.size(); ++i) {
        if (a[i].unicode() != b[i].unicode()) { return false; }
    }
    return true;
}

constexpr bool consistentCatalogue() {
    for (const auto& contract : catalogue) {
        if (contract.name.isEmpty() || contract.payload.isEmpty() || contract.fields.isEmpty()) { return false; }
        bool hasHandler = false;
        for (const auto& other : catalogue) {
            if (&other != &contract && (other.operation == contract.operation || sameName(other.name, contract.name))) {
                return false;
            }
        }
        for (const auto& handler : handlers) {
            hasHandler |= handler.operation == contract.operation;
            if (sameName(handler.name, contract.name) && handler.operation != contract.operation) { return false; }
        }
        if (!hasHandler) { return false; }
    }
    for (const auto& handler : handlers) {
        bool hasContract = false;
        for (const auto& contract : catalogue) { hasContract |= contract.operation == handler.operation; }
        if (!hasContract || handler.name.isEmpty()) { return false; }
        for (const auto& other : handlers) {
            if (&other != &handler && (sameName(other.name, handler.name) ||
                    (other.operation == handler.operation && sameName(other.variant, handler.variant)))) { return false; }
        }
    }
    return true;
}

static_assert(consistentCatalogue());

inline const Contract* contractFor(QStringView name) {
    for (const auto& contract : catalogue) {
        if (contract.name == name) { return &contract; }
    }
    return nullptr;
}

inline const Contract* contractFor(Operation operation) {
    for (const auto& contract : catalogue) {
        if (contract.operation == operation) { return &contract; }
    }
    return nullptr;
}

inline const Handler* legacyHandler(QStringView name) {
    for (const auto& handler : handlers) {
        if (handler.name == name) { return &handler; }
    }
    return nullptr;
}

inline const Handler* handlerFor(Operation operation, QStringView variant = {}) {
    for (const auto& handler : handlers) {
        if (handler.operation == operation && handler.variant == variant) { return &handler; }
    }
    return nullptr;
}

inline QJsonObject discovery(qint64 revision, bool canonical, const auto& available) {
    QStringList canonicalNames;
    QStringList legacyNames;
    QJsonObject contracts;
    QJsonObject aliases;
    for (const auto& contract : catalogue) {
        QStringList nativeNames;
        for (const auto& handler : handlers) {
            if (handler.operation != contract.operation || !available(handler.name)) { continue; }
            const auto legacy = handler.name.toString();
            nativeNames.append(legacy);
            legacyNames.append(legacy);
            if (handler.name != contract.name) { aliases.insert(legacy, contract.name.toString()); }
        }
        if (nativeNames.isEmpty()) { continue; }
        nativeNames.sort();
        const auto name = contract.name.toString();
        canonicalNames.append(name);
        contracts.insert(name, QJsonObject{{"payload", contract.payload.toString()},
                                          {"fields", QJsonArray::fromStringList(contract.fields.toString().split(u' '))},
                                          {"legacyNames", QJsonArray::fromStringList(nativeNames)}});
    }
    legacyNames.sort();
    canonicalNames.sort();
    return {{"type", "commands"}, {"revision", revision},
            {"commands", QJsonArray::fromStringList(canonical ? canonicalNames : legacyNames)},
            {"canonicalCommands", QJsonArray::fromStringList(canonicalNames)},
            {"legacyCommands", QJsonArray::fromStringList(legacyNames)},
            {"contracts", contracts}, {"legacyAliases", aliases}};
}

namespace detail {
inline bool number(const QJsonValue& value) {
    return value.isDouble() && std::isfinite(value.toDouble());
}
inline bool integer(const QJsonValue& value) {
    return number(value) && value.toDouble() == static_cast<double>(value.toInteger());
}
inline bool nonnegative(const QJsonValue& value) { return number(value) && value.toDouble() >= 0; }
inline bool positive(const QJsonValue& value) { return number(value) && value.toDouble() > 0; }
inline bool id(const QJsonValue& value) { return value.isString() && !value.toString().isEmpty(); }
inline bool ids(const QJsonValue& value, bool empty = false) {
    if (!value.isArray()) { return false; }
    const auto list = value.toArray();
    if (!empty && list.isEmpty()) { return false; }
    QSet<QString> unique;
    for (const auto& entry : list) {
        const auto key = entry.toString();
        if (key.isEmpty() || unique.contains(key)) { return false; }
        unique.insert(key);
    }
    return true;
}
inline bool oneOf(const QJsonValue& value, std::initializer_list<QStringView> choices) {
    const auto key = value.toString();
    for (const auto choice : choices) {
        if (key == choice) { return true; }
    }
    return false;
}
inline bool optional(const QJsonObject& object, QStringView key, const auto& check) {
    const auto value = object.value(key);
    return value.isUndefined() || check(value);
}
inline bool text(const QJsonValue& value) { return value.isString(); }
inline bool boolean(const QJsonValue& value) { return value.isBool(); }
inline bool selection(const QJsonObject& p) {
    const auto clip = p.value(u"clipId");
    const auto selected = p.value(u"selectedIds");
    if (selected.isUndefined()) { return id(clip); }
    return ids(selected) && (clip.isUndefined() || selected.toArray().contains(clip));
}
inline bool edge(const QJsonObject& p) { return oneOf(p.value(u"edge"), {u"start", u"end"}); }
inline bool caps(const QJsonValue& value) {
    if (!value.isObject()) { return false; }
    const auto object = value.toObject();
    for (auto it = object.cbegin(); it != object.cend(); ++it) {
        if (it.key().isEmpty() || !nonnegative(it.value())) { return false; }
    }
    return true;
}

inline bool markerFields(const QJsonObject& fields) {
    for (auto it = fields.cbegin(); it != fields.cend(); ++it) {
        const auto& key = it.key();
        if (key == u"timeMs" || key == u"durationMs") {
            if (!nonnegative(it.value())) { return false; }
        } else if (key == u"label" || key == u"color" || key == u"note" || key == u"author") {
            if (!text(it.value())) { return false; }
        } else {
            return false;
        }
    }
    return true;
}

inline bool automationPass(const QJsonValue& value) {
    const auto pass = value.toObject();
    const auto start = pass.value(u"startMs");
    const auto end = pass.value(u"endMs");
    const auto samples = pass.value(u"samples").toArray();
    if (pass.size() != 3 || !nonnegative(start) || !nonnegative(end) || samples.isEmpty()) { return false; }
    double previous = -1;
    for (const auto& entry : samples) {
        const auto sample = entry.toObject();
        const auto time = sample.value(u"timeMs");
        if (sample.size() != 2 || !nonnegative(time) || time.toDouble() <= previous ||
            !number(sample.value(u"value"))) { return false; }
        previous = time.toDouble();
    }
    return samples.first().toObject().value(u"timeMs") == start && previous == end.toDouble();
}

inline bool automationTarget(const QJsonValue& value, QStringView param) {
    const auto target = value.toObject();
    const auto targetParam = target.value(u"param");
    if (target.value(u"kind").toString() == u"device") {
        const auto device = target.value(u"deviceId");
        if (target.size() != 3 || !id(device) || !id(targetParam)) { return false; }
        return param == targetParam.toString() ||
               param == device.toString() + QChar(0x1f) + targetParam.toString();
    }
    return (param == u"pan" || param == u"volumeDb") &&
           (value.isUndefined() || (target.size() == 2 && target.value(u"kind").toString() == u"mixer" &&
                                    targetParam.toString() == param));
}

inline bool transitionPatch(const QJsonValue& value) {
    const auto patch = value.toObject();
    if (patch.isEmpty()) { return false; }
    for (auto it = patch.cbegin(); it != patch.cend(); ++it) {
        const auto& key = it.key();
        const auto v = it.value();
        if (key == u"direction" || key == u"color" || key == u"easing" || key == u"map") {
            if (!text(v) && !(key == u"easing" && v.isNull())) { return false; }
        } else if (key == u"softness" || key == u"scale" || key == u"blur" || key == u"amount" || key == u"seed") {
            if (!number(v)) { return false; }
        } else {
            return false;
        }
    }
    return true;
}
} // namespace detail

struct NativeCall {
    const Handler* handler;
    QJsonObject payload;
};

// Check the public contract and adapt only the opcode and differing wire fields.
inline std::optional<NativeCall> canonicalCall(const Contract& contract, QJsonObject p) {
    using namespace detail;
    const auto fields = contract.fields.split(u' ');
    for (auto it = p.cbegin(); it != p.cend(); ++it) {
        if (!fields.contains(QStringView(it.key()))) { return {}; }
    }
    const auto op = contract.operation;
    const auto clip = p.value(u"clipId");
    const auto track = p.value(u"trackId");
    const auto idList = [](const QJsonValue& value) { return ids(value, true); };
    if (!optional(p, u"linked", boolean) || !optional(p, u"maxSourceDurationMs", nonnegative) ||
        !optional(p, u"untargetedTrackIds", idList) || !optional(p, u"syncLockOffTrackIds", idList)) { return {}; }

    if (contract.name.startsWith(u"keyframes.") &&
        !optional(p, u"atMs", [](const QJsonValue& value) { return value.isNull() || nonnegative(value); })) { return {}; }

    QString variant;
    switch (op) {
    case Operation::Move: {
        const auto selected = p.value(u"selectedIds");
        const auto frames = p.value(u"frames");
        const auto delta = p.value(u"deltaMs");
        if (!selection(p) || frames.isUndefined() == delta.isUndefined() ||
            !optional(p, u"toTrackId", text)) { return {}; }
        const auto selectionIds = selected.toArray();
        if (!frames.isUndefined()) {
            if (!integer(frames) || p.contains(u"toTrackId")) { return {}; }
            variant = QStringLiteral("frames");
        } else {
            if (!number(delta)) { return {}; }
            variant = selected.isArray() ? QStringLiteral("selection") : QStringLiteral("clip");
        }
        if (!id(clip)) { p.insert("clipId", selectionIds.first()); }
        break;
    }
    case Operation::Trim:
    case Operation::RippleTrim:
        if (!id(clip) || !edge(p) || !number(p.value(u"deltaMs"))) { return {}; }
        variant = p.take("edge").toString();
        break;
    case Operation::Split: {
        const auto scope = p.take("scope").toString();
        const auto time = p.value(u"atMs");
        if (!nonnegative(time) ||
            !optional(p, u"crossing", [](const QJsonValue& value) { return oneOf(value, {u"shorten", u"split"}); })) { return {}; }
        if (scope == u"clip") {
            if (!id(clip) || p.contains(u"selectedIds")) { return {}; }
            variant = QStringLiteral("clip");
        } else {
            if (p.contains(u"clipId") || (scope == u"all" ? p.contains(u"selectedIds")
                    : scope != u"selection" || !ids(p.value(u"selectedIds")))) { return {}; }
            variant = QStringLiteral("selection");
            p.remove("atMs");
            p.insert("timeMs", time);
        }
        break;
    }
    case Operation::Delete:
    case Operation::RippleDelete:
    case Operation::Group:
    case Operation::Ungroup:
        if (!selection(p)) { return {}; }
        break;
    case Operation::Drop:
        if (!selection(p) || !oneOf(p.value(u"mode"), {u"overwrite", u"insert", u"overlap"})) { return {}; }
        break;
    case Operation::Roll:
        if (!id(clip) || !edge(p) || !number(p.value(u"deltaMs"))) { return {}; }
        break;
    case Operation::Stretch:
        if (!id(clip) || !edge(p) || !positive(p.value(u"durationMs"))) { return {}; }
        break;
    case Operation::Slide:
        if (!id(clip) || !number(p.value(u"deltaMs"))) { return {}; }
        break;
    case Operation::Slip:
        if (!id(clip) || !number(p.value(u"sourceDeltaMs"))) { return {}; }
        break;
    case Operation::Gap:
        if (!id(track) || !nonnegative(p.value(u"timeMs"))) { return {}; }
        break;
    case Operation::Range:
        if (!nonnegative(p.value(u"startMs")) || !nonnegative(p.value(u"endMs")) ||
            p.value(u"startMs").toDouble() >= p.value(u"endMs").toDouble() ||
            !optional(p, u"ripple", boolean) || !optional(p, u"joinFadeMs", nonnegative) ||
            !optional(p, u"joinFadeTrackIds", idList)) { return {}; }
        break;
    case Operation::CreateTrack:
        if (!oneOf(p.value(u"type"), {u"video", u"audio", u"overlay", u"subtitle", u"midi", u"chord"}) ||
            !optional(p, u"name", text) || !optional(p, u"atIndex", [](const QJsonValue& value) {
                return integer(value) && nonnegative(value);
            })) { return {}; }
        variant = p.contains(u"atIndex") ? QStringLiteral("atIndex") : QStringLiteral("append");
        break;
    case Operation::TrackSetting: {
        variant = p.take("property").toString();
        const auto value = p.take("value");
        if (!id(track) || !handlerFor(op, variant) ||
            !(variant == u"name" ? text(value) : variant == u"heightPx" ? number(value) : boolean(value))) { return {}; }
        p = {{"trackId", track}, {variant, value}};
        break;
    }
    case Operation::DuplicateTrack:
    case Operation::RemoveTrack:
        if (!id(track)) { return {}; }
        break;
    case Operation::AddText:
        if (!nonnegative(p.value(u"atMs")) || !optional(p, u"text", text) || !optional(p, u"durationMs", positive)) { return {}; }
        break;
    case Operation::Reorder:
        if (!ids(p.value(u"orderedIds"))) { return {}; }
        break;
    case Operation::Transition:
        if (!id(clip) || (p.contains(u"mode") == p.contains(u"patch")) ||
            !optional(p, u"mode", [](const QJsonValue& value) {
                return oneOf(value, {u"auto", u"none", u"crossfade", u"dipToColor", u"wipe", u"push", u"slide", u"zoom"});
            }) || !optional(p, u"patch", transitionPatch) || !optional(p, u"sourceCaps", caps)) { return {}; }
        break;
    case Operation::TransitionDuration:
        if (!id(clip) || !nonnegative(p.value(u"durationMs")) || !optional(p, u"sourceCaps", caps)) { return {}; }
        break;
    case Operation::RemoveTransition:
        if (!id(clip)) { return {}; }
        break;
    case Operation::FrameHold:
        if (!ids(p.value(u"clipIds")) || !nonnegative(p.value(u"atMs"))) { return {}; }
        break;
    case Operation::InsertFrameHold:
        if (!id(clip) || !nonnegative(p.value(u"atMs")) || !positive(p.value(u"durationMs"))) { return {}; }
        break;
    case Operation::FrameHoldOptions: {
        const auto holdOn = p.value(u"holdOn");
        if (!ids(p.value(u"clipIds")) || !optional(p, u"enabled", boolean) ||
            !optional(p, u"playheadMs", number) || !optional(p, u"timeMs", number) ||
            (!holdOn.isUndefined() && !oneOf(holdOn, {u"in", u"out", u"playhead", u"sequenceTime", u"sourceTime"}))) { return {}; }
        if (p.value(u"enabled").toBool(true)) {
            const auto mode = holdOn.toString();
            if ((mode == u"playhead" && !p.contains(u"playheadMs")) ||
                ((mode == u"sequenceTime" || mode == u"sourceTime") && !p.contains(u"timeMs"))) { return {}; }
        }
        break;
    }
    case Operation::AddMarker: {
        auto fields = p;
        fields.remove("id");
        if (!optional(p, u"id", id) || !nonnegative(p.value(u"timeMs")) || !markerFields(fields)) { return {}; }
        break;
    }
    case Operation::UpdateMarkers: {
        const auto list = p.value(u"ids");
        const auto patch = p.value(u"patch").toObject();
        if (!ids(list) || patch.isEmpty() || !markerFields(patch) ||
            ((patch.contains(u"timeMs") || patch.contains(u"durationMs")) && list.toArray().size() != 1)) { return {}; }
        break;
    }
    case Operation::AutomationMode:
        if (!id(track) || !oneOf(p.value(u"mode"), {u"off", u"read", u"touch", u"latch", u"write"})) { return {}; }
        break;
    case Operation::AutomationPass:
        if (!id(track) || !automationTarget(p.value(u"target"), p.value(u"param").toString()) ||
            !automationPass(p.value(u"pass")) || !optional(p, u"base", number) ||
            !optional(p, u"wasWrite", boolean)) { return {}; }
        break;
    case Operation::KeyInput:
        if (!id(clip) || !id(p.value(u"row")) || !integer(p.value(u"input")) ||
            !number(p.value(u"value"))) { return {}; }
        break;
    case Operation::KeyField:
        if (!id(clip) || !id(p.value(u"field")) || !number(p.value(u"value"))) { return {}; }
        break;
    case Operation::KeyStopwatch:
    case Operation::KeyToggle:
    case Operation::KeyDelete:
        if (!id(clip) || !id(p.value(u"row"))) { return {}; }
        break;
    case Operation::KeyRows:
        if (!id(clip) || !ids(p.value(u"rows")) || !nonnegative(p.value(u"atMs"))) { return {}; }
        break;
    case Operation::KeyMove:
        if (!id(clip) || !optional(p, u"row", text) || !nonnegative(p.value(u"fromMs")) ||
            !nonnegative(p.value(u"toMs"))) { return {}; }
        break;
    case Operation::KeyEasing:
        if (!id(clip) || !optional(p, u"row", text) || !id(p.value(u"easing")) ||
            !nonnegative(p.value(u"atMs"))) { return {}; }
        break;
    case Operation::KeyAnimations:
        if (!id(clip) || !(p.value(u"animations").isNull() || p.value(u"animations").isArray())) { return {}; }
        break;
    case Operation::KeyMoveMany:
    case Operation::KeyEasingMany:
    case Operation::KeyDeleteMany:
        if (!id(clip) || p.value(u"keys").toArray().isEmpty() ||
            (op == Operation::KeyMoveMany && !number(p.value(u"deltaMs"))) ||
            (op == Operation::KeyEasingMany && !id(p.value(u"easing")))) { return {}; }
        break;
    case Operation::KeyBypass:
        if (!id(clip) || !id(p.value(u"group")) || !boolean(p.value(u"enabled"))) { return {}; }
        break;
    case Operation::MidiNotes:
    case Operation::MidiVelocity:
    case Operation::MidiAdd:
        if (!id(clip) || !p.value(u"notes").isArray()) { return {}; }
        break;
    case Operation::MidiControllers:
        if (!id(clip) || !p.value(u"controllers").isArray()) { return {}; }
        break;
    case Operation::MidiEvents:
        if (!id(clip) || !p.value(u"notes").isArray() || !p.value(u"controllers").isArray()) { return {}; }
        break;
    case Operation::MidiMove:
    case Operation::MidiResize:
        if (!id(clip)) { return {}; }
        if (p.contains(u"notes")) {
            if (p.size() != 2 || !p.value(u"notes").isArray()) { return {}; }
        } else if (!ids(p.value(u"noteIds")) || !number(p.value(u"deltaTick")) ||
                   (op == Operation::MidiMove ? !number(p.value(u"deltaPitch")) : !positive(p.value(u"minTick")))) {
            return {};
        }
        break;
    case Operation::MidiRemove:
        if (!id(clip) || !ids(p.value(u"noteIds"))) { return {}; }
        break;
    case Operation::MidiPatch:
        if (!id(clip) || !p.value(u"notes").isArray() || !optional(p, u"noteIds", idList) ||
            !optional(p, u"addedNotes", [](const QJsonValue& value) { return value.isArray(); })) { return {}; }
        break;
    case Operation::ClipboardPaste:
    case Operation::ClipboardInsert: {
        const auto content = p.value(u"clips").toArray();
        if (content.isEmpty() || !nonnegative(p.value(u"atMs"))) { return {}; }
        QSet<QString> seen;
        for (const auto& entry : content) {
            const auto row = entry.toObject();
            const auto key = row.value(u"id").toString();
            if (key.isEmpty() || seen.contains(key) || !id(row.value(u"trackId")) ||
                !nonnegative(row.value(u"startMs")) || !nonnegative(row.value(u"durationMs"))) { return {}; }
            seen.insert(key);
        }
        break;
    }
    case Operation::ClipboardAttributes:
        if (!ids(p.value(u"selectedIds")) || !ids(p.value(u"groups")) ||
            p.value(u"source").toObject().isEmpty()) { return {}; }
        break;
    case Operation::ClipboardDuplicate:
    case Operation::ClipboardDuplicateGap:
        if (!selection(p) || !optional(p, u"offsetMs", number)) { return {}; }
        break;
    case Operation::ClipboardDragCopy:
        if (!selection(p) || !id(clip) || !number(p.value(u"deltaMs")) || !optional(p, u"toTrackId", text)) { return {}; }
        break;
    case Operation::TranscriptionResult: {
        const auto expected = p.value(u"expectedClip").toObject();
        if (!id(clip) || expected.value(u"id") != clip || !id(expected.value(u"currentAssetId")) ||
            !p.value(u"words").isArray()) { return {}; }
        for (const auto& value : p.value(u"words").toArray()) {
            const auto word = value.toObject();
            if (!text(word.value(u"word")) || !nonnegative(word.value(u"startMs")) ||
                !nonnegative(word.value(u"endMs")) ||
                word.value(u"endMs").toDouble() < word.value(u"startMs").toDouble()) { return {}; }
        }
        break;
    }
    case Operation::RemoveMarkers:
        if (p.contains(u"id") == p.contains(u"ids")) { return {}; }
        if (p.contains(u"id")) {
            if (!id(p.value(u"id"))) { return {}; }
            variant = QStringLiteral("single");
        } else if (!ids(p.value(u"ids"))) {
            return {};
        }
        break;
    }

    if (op >= Operation::ClipboardPaste && op <= Operation::ClipboardDragCopy &&
        !optional(p, u"mode", [](const QJsonValue& value) {
            return oneOf(value, {u"overwrite", u"insert", u"overlap"});
        })) { return {}; }
    const auto* handler = handlerFor(op, variant);
    if (!handler) { return {}; }
    return NativeCall{handler, std::move(p)};
}

struct WireCall {
    QString name;
    QJsonObject payload;
};

// Convert an editor-originated legacy call when it has an equivalent canonical
// request. Less constrained legacy payloads retain the exact legacy handler.
inline std::optional<WireCall> canonicalWireCall(QStringView name, QJsonObject p) {
    using namespace detail;
    const auto* legacy = legacyHandler(name);
    const auto* contract = legacy ? contractFor(legacy->operation) : contractFor(name);
    if (!contract) { return {}; }
    if (legacy && legacy->name != contract->name) {
        switch (legacy->operation) {
        case Operation::Move:
            if (legacy->variant == u"clip") {
                p.remove("selectedIds");
                p.remove("frames");
                if (!p.contains(u"deltaMs")) { p.insert("deltaMs", 0); }
            } else if (legacy->variant == u"frames") {
                p.remove("toTrackId");
                if (p.contains(u"frames")) {
                    if (!id(p.value(u"clipId"))) { return {}; }
                    p.remove("deltaMs");
                } else if (p.value(u"selectedIds").toArray().isEmpty() && id(p.value(u"clipId"))) {
                    p.insert("selectedIds", QJsonArray{p.value(u"clipId")});
                }
            }
            if (legacy->variant == u"selection") {
                // The native selection handler reads only milliseconds.
                p.remove("frames");
                if (!p.contains(u"deltaMs")) { p.insert("deltaMs", 0); }
                // A track change needs an explicit anchor on this older path.
                if (!p.value(u"toTrackId").toString().isEmpty() && !id(p.value(u"clipId"))) { return {}; }
                if (!p.contains(u"selectedIds") && id(p.value(u"clipId"))) {
                    p.insert("selectedIds", QJsonArray{p.value(u"clipId")});
                }
            }
            break;
        case Operation::Trim:
        case Operation::RippleTrim:
            p.insert("edge", legacy->variant.toString());
            break;
        case Operation::Split:
            if (legacy->variant == u"clip") {
                p.remove("selectedIds");
                p.insert("scope", "clip");
            } else {
                p.insert("atMs", p.take("timeMs"));
                auto selected = p.value(u"selectedIds").toArray();
                if (selected.isEmpty() && id(p.value(u"clipId"))) { selected.append(p.value(u"clipId")); }
                p.remove("clipId");
                if (selected.isEmpty()) {
                    p.remove("selectedIds");
                    p.insert("scope", "all");
                } else {
                    p.insert("selectedIds", selected);
                    p.insert("scope", "selection");
                }
            }
            break;
        case Operation::CreateTrack:
            if (legacy->variant == u"append") { p.remove("atIndex"); }
            else if (!p.contains(u"atIndex")) { p.insert("atIndex", 0); }
            break;
        case Operation::TrackSetting:
            p = {{"trackId", p.value(u"trackId")}, {"property", legacy->variant.toString()},
                 {"value", p.value(legacy->variant)}};
            break;
        case Operation::AddMarker:
            if (!text(p.value(u"label"))) { return {}; }
            for (const auto key : {u"color", u"note", u"author"}) {
                if (!optional(p, key, id)) { return {}; }
            }
            if (!optional(p, u"durationMs", [](const QJsonValue& v) { return integer(v) && positive(v); })) { return {}; }
            break;
        default:
            break;
        }
    }
    if (contract->operation == Operation::Group || contract->operation == Operation::Ungroup) {
        p.remove("atMs");
        p.remove("mode");
    }
    if (contract->name.startsWith(u"keyframes.") && p.value(u"action").toString() == contract->name.mid(10)) {
        p.remove("action");
    }
    if (!canonicalCall(*contract, p)) { return {}; }
    return WireCall{contract->name.toString(), std::move(p)};
}

} // namespace nt::documentservice::commands
