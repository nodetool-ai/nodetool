#include "model/DocumentEdit.h"
#include "model/DocumentDiff.h"
#include "model/DocumentFields.h"

#include "model/StepPatternValidation.h"
#include "model/TimelineJson.h"
#include "scene/ClipScene.h"
#include "scene/TimeRemap.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>

#include <algorithm>
#include <cmath>
#include <vector>

namespace nt::app {
namespace {

template <typename T>
void reconcileBox(const std::optional<schema::Box<T>>& oldVal,
                  std::optional<schema::Box<T>>& freshVal) {
    if (oldVal && freshVal && oldVal->get() == freshVal->get()) {
        freshVal = oldVal;
    }
}

template <typename T>
void reconcileNullableBox(const std::optional<schema::Nullable<schema::Box<T>>>& oldVal,
                          std::optional<schema::Nullable<schema::Box<T>>>& freshVal) {
    if (oldVal && freshVal && oldVal->value && freshVal->value &&
        oldVal->value->get() == freshVal->value->get()) {
        freshVal->value = oldVal->value;
    }
}

template <typename T>
void reconcileList(const std::optional<schema::List<T>>& oldVal,
                   std::optional<schema::List<T>>& freshVal) {
    if (oldVal && freshVal && *oldVal == *freshVal) {
        freshVal = oldVal;
    }
}

void reconcileBlob(const schema::Box<QString>& oldVal, schema::Box<QString>& freshVal) {
    if (oldVal.get() == freshVal.get()) {
        freshVal = oldVal;
    }
}

void reconcileOptBlob(const std::optional<schema::Box<QString>>& oldVal,
                      std::optional<schema::Box<QString>>& freshVal) {
    if (oldVal && freshVal && oldVal->get() == freshVal->get()) {
        freshVal = oldVal;
    }
}

void reconcileTrackEffectBlobs(const std::optional<schema::List<schema::TrackEffect>>& oldList,
                               std::optional<schema::List<schema::TrackEffect>>& freshList) {
    if (!oldList || !freshList) { return; }
    if (*oldList == *freshList) {
        freshList = oldList;
        return;
    }
    QHash<QString, const schema::TrackVstEffect*> oldVst;
    for (const auto& eff : *oldList) {
        if (const auto* vst = std::get_if<schema::TrackVstEffect>(&eff)) {
            oldVst.insert(vst->id, vst);
        }
    }
    if (oldVst.isEmpty()) { return; }
    bool anyShared = false;
    std::vector<schema::TrackEffect> updated;
    updated.reserve(freshList->size());
    for (auto eff : *freshList) {
        if (auto* vst = std::get_if<schema::TrackVstEffect>(&eff)) {
            if (const auto* prev = oldVst.value(vst->id, nullptr)) {
                if (prev->state && vst->state && prev->state->get() == vst->state->get()) {
                    vst->state = prev->state;
                    anyShared = true;
                }
            }
        }
        updated.push_back(std::move(eff));
    }
    if (anyShared) {
        freshList = schema::List<schema::TrackEffect>(updated.begin(), updated.end());
    }
}

void reconcileInstrument(const std::optional<schema::Box<schema::MidiInstrument>>& oldInst,
                         std::optional<schema::Box<schema::MidiInstrument>>& freshInst) {
    if (!oldInst || !freshInst) { return; }
    if (oldInst->get() == freshInst->get()) {
        freshInst = oldInst;
        return;
    }
    const auto& oldVar = oldInst->get();
    auto freshVar = freshInst->get();
    bool shared = false;
    if (const auto* oldJuce = std::get_if<schema::JuceMidiInstrument>(&oldVar)) {
        if (auto* freshJuce = std::get_if<schema::JuceMidiInstrument>(&freshVar)) {
            if (oldJuce->state.get() == freshJuce->state.get()) {
                reconcileBlob(oldJuce->state, freshJuce->state);
                shared = true;
            }
        }
    } else if (const auto* oldVst = std::get_if<schema::VstMidiInstrument>(&oldVar)) {
        if (auto* freshVst = std::get_if<schema::VstMidiInstrument>(&freshVar)) {
            if (oldVst->state && freshVst->state && oldVst->state->get() == freshVst->state->get()) {
                reconcileOptBlob(oldVst->state, freshVst->state);
                shared = true;
            }
        }
    }
    if (shared) {
        freshInst = schema::Box<schema::MidiInstrument>(std::move(freshVar));
    }
}

void reconcileClipEffects(const std::optional<schema::List<schema::ClipEffect>>& oldEffects,
                          std::optional<schema::List<schema::ClipEffect>>& freshEffects) {
    if (!oldEffects || !freshEffects) { return; }
    if (*oldEffects == *freshEffects) {
        freshEffects = oldEffects;
        return;
    }
    QHash<QString, const schema::ClipStabilizeEffect*> oldStab;
    QHash<QString, const schema::ClipDeflickerEffect*> oldDeflick;
    for (const auto& eff : *oldEffects) {
        if (const auto* known = std::get_if<schema::ClipEffectOption0>(&eff)) {
            if (const auto* stab = std::get_if<schema::ClipStabilizeEffect>(known)) {
                oldStab.insert(stab->id, stab);
            } else if (const auto* defl = std::get_if<schema::ClipDeflickerEffect>(known)) {
                oldDeflick.insert(defl->id, defl);
            }
        }
    }
    if (oldStab.isEmpty() && oldDeflick.isEmpty()) { return; }
    bool anyShared = false;
    std::vector<schema::ClipEffect> updated;
    updated.reserve(freshEffects->size());
    for (auto eff : *freshEffects) {
        if (auto* known = std::get_if<schema::ClipEffectOption0>(&eff)) {
            if (auto* stab = std::get_if<schema::ClipStabilizeEffect>(known)) {
                if (const auto* prev = oldStab.value(stab->id, nullptr)) {
                    if (prev->analysis && stab->analysis) {
                        if (prev->analysis->get() == stab->analysis->get()) {
                            stab->analysis = prev->analysis;
                            anyShared = true;
                        } else if (prev->analysis->get().samples == stab->analysis->get().samples) {
                            auto a = stab->analysis->get();
                            a.samples = prev->analysis->get().samples;
                            stab->analysis = schema::Box<schema::ClipStabilizeAnalysis>(std::move(a));
                            anyShared = true;
                        }
                    }
                }
            } else if (auto* defl = std::get_if<schema::ClipDeflickerEffect>(known)) {
                if (const auto* prev = oldDeflick.value(defl->id, nullptr)) {
                    if (prev->analysis && defl->analysis) {
                        if (prev->analysis->get() == defl->analysis->get()) {
                            defl->analysis = prev->analysis;
                            anyShared = true;
                        } else if (prev->analysis->get().samples == defl->analysis->get().samples) {
                            auto a = defl->analysis->get();
                            a.samples = prev->analysis->get().samples;
                            defl->analysis = schema::Box<schema::ClipDeflickerAnalysis>(std::move(a));
                            anyShared = true;
                        }
                    }
                }
            }
        }
        updated.push_back(std::move(eff));
    }
    if (anyShared) {
        freshEffects = schema::List<schema::ClipEffect>(updated.begin(), updated.end());
    }
}

schema::TimelineTrack reconcileTrackFields(const schema::TimelineTrack& oldTrack,
                                           schema::TimelineTrack freshTrack) {
    reconcileTrackEffectBlobs(oldTrack.effects, freshTrack.effects);
    reconcileInstrument(oldTrack.instrument, freshTrack.instrument);
    reconcileList(oldTrack.chords, freshTrack.chords);
    reconcileList(oldTrack.automation, freshTrack.automation);
    reconcileBox(oldTrack.stepTemplate, freshTrack.stepTemplate);
    return freshTrack;
}

schema::TimelineClip reconcileClipFields(const schema::TimelineClip& oldClip,
                                         schema::TimelineClip freshClip) {
    reconcileList(oldClip.notes, freshClip.notes);
    reconcileList(oldClip.controllers, freshClip.controllers);
    reconcileBox(oldClip.transform, freshClip.transform);
    reconcileClipEffects(oldClip.effects, freshClip.effects);
    reconcileList(oldClip.animations, freshClip.animations);
    reconcileList(oldClip.audioEffects, freshClip.audioEffects);
    reconcileList(oldClip.paramCurves, freshClip.paramCurves);

    // The cold part: share the old one when equal, else its lists and boxes (D26).
    if (oldClip.cold_ == freshClip.cold_) {
        freshClip.cold_ = oldClip.cold_;
    } else if (&freshClip.cold() != &schema::TimelineClipCold::empty()) {
        const auto& was = oldClip.cold();
        freshClip.editCold([&](auto& cold) {
            if (was.versions == cold.versions) { cold.versions = was.versions; }
            reconcileBox(was.transitionIn, cold.transitionIn);
            reconcileBox(was.trackBinding, cold.trackBinding);
            reconcileBox(was.reframe, cold.reframe);
            reconcileBox(was.timeRemap, cold.timeRemap);
            reconcileList(was.animationLinks, cold.animationLinks);
            reconcileBox(was.quantize, cold.quantize);
            reconcileBox(was.bypassedFixedEffects, cold.bypassedFixedEffects);
            reconcileBox(was.layout, cold.layout);
            reconcileBox(was.flexItem, cold.flexItem);
            reconcileBox(was.repeater, cold.repeater);
            reconcileBox(was.motionBlur, cold.motionBlur);
            reconcileBox(was.steppedTime, cold.steppedTime);
            reconcileBox(was.temporalEcho, cold.temporalEcho);
            reconcileBox(was.crop, cold.crop);
            reconcileBox(was.textStyle, cold.textStyle);
            reconcileBox(was.shapeStyle, cold.shapeStyle);
            reconcileBox(was.model3dStyle, cold.model3dStyle);
            reconcileBox(was.caption, cold.caption);
            reconcileBox(was.mask, cold.mask);
            reconcileBox(was.matte, cold.matte);
            reconcileBox(was.generatedMatte, cold.generatedMatte);
            reconcileBox(was.harmony, cold.harmony);
            reconcileBox(was.pattern, cold.pattern);
        });
    }
    return freshClip;
}

bool validFableEffectKind(const QString& kind) {
    return kind == u"eq" || kind == u"ott" || kind == u"comp" || kind == u"drive" ||
           kind == u"lab" || kind == u"chorus" || kind == u"echo" || kind == u"reverb" ||
           kind == u"limiter";
}

bool validFableEffect(const schema::TrackFableEffect& eff) {
    if (!eff.has(schema::TrackFableEffect::Field::Kind) || eff.extras.contains(QStringLiteral("kind"))) {
        // Unknown kind string would be routed to extras by generated enum parser.
        return false;
    }
    if (!validFableEffectKind(schema::toJsonString(eff.kind))) { return false; }
    if (eff.has(schema::TrackFableEffect::Field::Params) && !eff.params.isUndefined()) {
        if (!eff.params.isObject()) { return false; }
        const QJsonObject obj = eff.params.toObject();
        for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
            const bool ok = it.value().isBool() ||
                            (it.value().isDouble() && std::isfinite(it.value().toDouble()));
            if (!ok) { return false; }
        }
    }
    return true;
}

bool validTrackEffects(const std::optional<schema::List<schema::TrackEffect>>& effects) {
    if (!effects) { return true; }
    for (const auto& eff : *effects) {
        if (const auto* fable = std::get_if<schema::TrackFableEffect>(&eff)) {
            if (!validFableEffect(*fable)) { return false; }
        } else if (const auto* raw = std::get_if<QJsonValue>(&eff)) {
            const QJsonObject obj = raw->toObject();
            if (obj.value(u"type").toString() == u"fable") { return false; }
        }
    }
    return true;
}

bool isNonnegativeSafeInt(const QJsonValue& value) {
    if (!value.isDouble()) { return false; }
    const double d = value.toDouble();
    return std::isfinite(d) && d >= 0.0 && d <= 9007199254740991.0 && std::floor(d) == d;
}

constexpr int kMaxNotesPerClip = 4096;
constexpr int kMaxControllerLanesPerClip = 32;
constexpr int kMaxControllerPointsPerLane = 4096;
constexpr int kMaxExpressionPoints = 256;

QString validateExpressionCurve(const std::optional<schema::List<schema::MidiExpressionPoint>>& pts,
                                int64_t durationTick, double low, double high, const char* name) {
    if (!pts) { return {}; }
    if (pts->size() > static_cast<std::size_t>(kMaxExpressionPoints)) {
        return QStringLiteral("expression.%1 exceeds maximum points").arg(QLatin1String(name));
    }
    int64_t prev = 0;
    for (const auto& pt : *pts) {
        if (pt.tick < 0 || pt.tick > durationTick || pt.tick < prev) {
            return QStringLiteral("expression.%1 has invalid or decreasing tick").arg(QLatin1String(name));
        }
        if (!std::isfinite(pt.value) || pt.value < low || pt.value > high) {
            return QStringLiteral("expression.%1 value out of range").arg(QLatin1String(name));
        }
        prev = pt.tick;
    }
    return {};
}

QString validateTrack(const schema::TimelineTrack& track) {
    if (!track.has(schema::TimelineTrack::Field::Type) || track.extras.contains(QStringLiteral("type"))) {
        return QStringLiteral("track %1: unknown type").arg(track.id);
    }
    if (track.extras.contains(QStringLiteral("automationMode"))) {
        return QStringLiteral("track %1: invalid automationMode").arg(track.id);
    }
    if (!validTrackEffects(track.effects)) {
        return QStringLiteral("track %1: invalid fable effect").arg(track.id);
    }
    if (track.extras.contains(QStringLiteral("stepTemplate"))) {
        return QStringLiteral("track %1: invalid step template").arg(track.id);
    }
    if (track.stepTemplate) {
        if (!nt::midi::validateStoredStepPattern(track.stepTemplate->get().toJson()).isEmpty()) {
            return QStringLiteral("track %1: invalid step template").arg(track.id);
        }
    }
    if (track.instrument) {
        if (const auto* sampler = std::get_if<schema::SamplerMidiInstrument>(&track.instrument->get())) {
            const QString err = validateSamplerZones(sampler->zones);
            if (!err.isEmpty()) {
                return QStringLiteral("track %1: %2").arg(track.id, err);
            }
        }
    }
    return {};
}

QString validateSingleMidiNote(const schema::MidiNote& n) {
    constexpr int64_t maxTick = 9007199254740991LL;
    if (n.pitch < 0 || n.pitch > 127) { return QStringLiteral("note pitch out of range"); }
    if (n.velocity < 1 || n.velocity > 127) { return QStringLiteral("note velocity out of range"); }
    if (n.startTick < 0 || n.startTick > maxTick) { return QStringLiteral("note startTick out of range"); }
    if (n.durationTick < 1 || n.durationTick > maxTick) { return QStringLiteral("note durationTick out of range"); }
    if (n.channel() && (*n.channel() < 0 || *n.channel() > 15)) { return QStringLiteral("note channel out of range"); }
    if (n.releaseVelocity() && (*n.releaseVelocity() < 0 || *n.releaseVelocity() > 127)) {
        return QStringLiteral("note releaseVelocity out of range");
    }
    if (n.expression()) {
        const auto& expr = n.expression()->get();
        if (auto e = validateExpressionCurve(expr.pitch, n.durationTick, -48.0, 48.0, "pitch"); !e.isEmpty()) return e;
        if (auto e = validateExpressionCurve(expr.volume, n.durationTick, 0.0, 4.0, "volume"); !e.isEmpty()) return e;
        if (auto e = validateExpressionCurve(expr.pan, n.durationTick, -1.0, 1.0, "pan"); !e.isEmpty()) return e;
        if (auto e = validateExpressionCurve(expr.brightness, n.durationTick, 0.0, 1.0, "brightness"); !e.isEmpty()) return e;
    }
    return {};
}

QString validateClip(const schema::TimelineClip& clip, const QSet<QString>& trackIds,
                     bool checkNotes, bool checkControllers,
                     const QList<QPair<qsizetype, qsizetype>>* noteRanges = nullptr) {
    if (!clip.has(schema::TimelineClip::Field::MediaType) || clip.extras.contains(QStringLiteral("mediaType"))) {
        return QStringLiteral("clip %1: unknown mediaType").arg(clip.id);
    }
    if (!trackIds.contains(clip.trackId)) {
        return QStringLiteral("clip %1: unknown trackId").arg(clip.id);
    }
    if (!std::isfinite(clip.durationMs) || clip.durationMs <= 0.0) {
        return QStringLiteral("clip %1: durationMs must be positive").arg(clip.id);
    }
    const bool hasPattern = clip.pattern().has_value() || clip.extras.contains(QStringLiteral("pattern"));
    const bool hasNotes = clip.notes.has_value() || clip.extras.contains(QStringLiteral("notes"));
    if (clip.extras.contains(QStringLiteral("pattern"))) {
        return QStringLiteral("clip %1: pattern must be an object").arg(clip.id);
    }
    if (hasPattern && hasNotes) {
        return QStringLiteral("clip %1: cannot hold both pattern and notes").arg(clip.id);
    }
    if (clip.extras.contains(QStringLiteral("notes"))) {
        return QStringLiteral("clip %1: invalid MIDI pattern or notes").arg(clip.id);
    }
    if (clip.pattern()) {
        if (clip.mediaType != schema::TimelineClipMediaType::Midi ||
            clip.controllers.has_value() ||
            clip.extras.contains(QStringLiteral("controllers")) ||
            !nt::midi::validateStoredStepPattern(clip.pattern()->get().toJson()).isEmpty()) {
            return QStringLiteral("clip %1: invalid MIDI pattern or notes").arg(clip.id);
        }
    }
    if (clip.extras.contains(QStringLiteral("patternPhaseTicks"))) {
        return QStringLiteral("patternPhaseTicks must be a nonnegative integer.");
    }
    if (clip.patternPhaseTicks() && (*clip.patternPhaseTicks() < 0 || *clip.patternPhaseTicks() > 9007199254740991LL)) {
        return QStringLiteral("patternPhaseTicks must be a nonnegative integer.");
    }
    if (clip.patternRowCycles()) {
        if (!clip.patternRowCycles()->isObject()) {
            return QStringLiteral("patternRowCycles must be an object.");
        }
        const QJsonObject states = clip.patternRowCycles()->toObject();
        for (auto it = states.constBegin(); it != states.constEnd(); ++it) {
            if (!it.value().isObject()) { return QStringLiteral("Invalid pattern row cycle state."); }
            const QJsonObject state = it.value().toObject();
            if (!isNonnegativeSafeInt(state.value(u"cycleOffset")) ||
                (state.contains(u"lastCycle") && !isNonnegativeSafeInt(state.value(u"lastCycle"))) ||
                (state.contains(u"wanderPos") && !isNonnegativeSafeInt(state.value(u"wanderPos")))) {
                return QStringLiteral("Invalid pattern row cycle state.");
            }
        }
    }
    if (checkNotes && clip.notes) {
        const auto& notes = *clip.notes;
        if (notes.size() > static_cast<std::size_t>(kMaxNotesPerClip)) {
            return QStringLiteral("clip %1: notes exceeds maximum count").arg(clip.id);
        }
        if (noteRanges && !noteRanges->isEmpty()) {
            for (const auto& [first, last] : *noteRanges) {
                const std::size_t end = std::min(notes.size(), static_cast<std::size_t>(last) + 1);
                for (std::size_t i = static_cast<std::size_t>(first); i < end; ++i) {
                    if (const QString err = validateSingleMidiNote(notes[i]); !err.isEmpty()) {
                        return QStringLiteral("clip %1: %2").arg(clip.id, err);
                    }
                }
            }
        } else {
            if (const QString err = validateMidiNotes(notes); !err.isEmpty()) {
                return QStringLiteral("clip %1: %2").arg(clip.id, err);
            }
        }
    }
    if (checkControllers && clip.controllers) {
        if (const QString err = validateMidiControllers(*clip.controllers); !err.isEmpty()) {
            return QStringLiteral("clip %1: %2").arg(clip.id, err);
        }
    }
    return {};
}

}  // namespace

std::optional<std::size_t> findClipIndex(const schema::Root& root, const QString& id) {
    if (!root || id.isEmpty()) { return std::nullopt; }
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        if (root->clips[i].get().id == id) { return i; }
    }
    return std::nullopt;
}

const schema::TimelineClip* findClip(const schema::Root& root, const QString& id) {
    const auto idx = findClipIndex(root, id);
    return idx ? &root->clips[*idx].get() : nullptr;
}

std::optional<std::size_t> findTrackIndex(const schema::Root& root, const QString& id) {
    if (!root || id.isEmpty()) { return std::nullopt; }
    for (std::size_t i = 0; i < root->tracks.size(); ++i) {
        if (root->tracks[i].get().id == id) { return i; }
    }
    return std::nullopt;
}

const schema::TimelineTrack* findTrack(const schema::Root& root, const QString& id) {
    const auto idx = findTrackIndex(root, id);
    return idx ? &root->tracks[*idx].get() : nullptr;
}

schema::Root updateRoot(const schema::Root& root,
                        const std::function<schema::Document(schema::Document)>& fn) {
    schema::Document base = root ? *root : schema::Document{};
    schema::Document next = fn(std::move(base));
    if (root && next == *root) { return root; }
    return std::make_shared<const schema::Document>(std::move(next));
}

schema::Root updateClipAt(const schema::Root& root,
                          std::size_t index,
                          const std::function<schema::TimelineClip(schema::TimelineClip)>& fn) {
    if (!root || index >= root->clips.size()) { return root; }
    const auto& oldBox = root->clips[index];
    schema::TimelineClip updated = fn(oldBox.get());
    if (updated == oldBox.get()) { return root; }
    schema::Document next = *root;
    next.clips = next.clips.set(index, schema::Box<schema::TimelineClip>(std::move(updated)));
    next.setOmitted(schema::Document::Field::Clips, false);
    return std::make_shared<const schema::Document>(std::move(next));
}

schema::Root updateClip(const schema::Root& root,
                        const QString& id,
                        const std::function<schema::TimelineClip(schema::TimelineClip)>& fn) {
    const auto idx = findClipIndex(root, id);
    if (!idx) { return root; }
    return updateClipAt(root, *idx, fn);
}

schema::Root updateTrackAt(const schema::Root& root,
                           std::size_t index,
                           const std::function<schema::TimelineTrack(schema::TimelineTrack)>& fn) {
    if (!root || index >= root->tracks.size()) { return root; }
    const auto& oldBox = root->tracks[index];
    schema::TimelineTrack updated = fn(oldBox.get());
    if (updated == oldBox.get()) { return root; }
    schema::Document next = *root;
    next.tracks = next.tracks.set(index, schema::Box<schema::TimelineTrack>(std::move(updated)));
    next.setOmitted(schema::Document::Field::Tracks, false);
    return std::make_shared<const schema::Document>(std::move(next));
}

schema::Root updateTrack(const schema::Root& root,
                         const QString& id,
                         const std::function<schema::TimelineTrack(schema::TimelineTrack)>& fn) {
    const auto idx = findTrackIndex(root, id);
    if (!idx) { return root; }
    return updateTrackAt(root, *idx, fn);
}

schema::Root insertClip(const schema::Root& root,
                        schema::TimelineClip clip,
                        std::optional<std::size_t> index) {
    schema::Document next = root ? *root : schema::Document{};
    schema::Box<schema::TimelineClip> boxed(std::move(clip));
    if (index && *index < next.clips.size()) {
        next.clips = next.clips.insert(*index, std::move(boxed));
    } else {
        next.clips = next.clips.push_back(std::move(boxed));
    }
    next.setOmitted(schema::Document::Field::Clips, false);
    return std::make_shared<const schema::Document>(std::move(next));
}

schema::Root eraseClip(const schema::Root& root, const QString& id) {
    const auto idx = findClipIndex(root, id);
    if (!idx) { return root; }
    schema::Document next = *root;
    next.clips = next.clips.erase(*idx);
    next.setOmitted(schema::Document::Field::Clips, false);
    return std::make_shared<const schema::Document>(std::move(next));
}

schema::Root reconcile(const schema::Root& oldRoot, const schema::Root& freshRoot) {
    if (!oldRoot || !freshRoot) { return freshRoot; }
    if (oldRoot == freshRoot) { return oldRoot; }

    schema::Document out = *freshRoot;

    // 1. Reconcile tracks by id
    if (oldRoot->tracks.identity() == out.tracks.identity()) {
        // Already identical
    } else {
        QHash<QString, const schema::Box<schema::TimelineTrack>*> oldTracks;
        oldTracks.reserve(static_cast<qsizetype>(oldRoot->tracks.size()));
        for (std::size_t i = 0; i < oldRoot->tracks.size(); ++i) {
            oldTracks.insert(oldRoot->tracks[i].get().id, &oldRoot->tracks[i]);
        }
        bool allSameInOrder = (oldRoot->tracks.size() == out.tracks.size());
        std::vector<schema::Box<schema::TimelineTrack>> nextTracks;
        nextTracks.reserve(out.tracks.size());
        for (std::size_t i = 0; i < out.tracks.size(); ++i) {
            const auto& freshBox = out.tracks[i];
            const auto* oldBox = oldTracks.value(freshBox.get().id, nullptr);
            if (oldBox && oldBox->get() == freshBox.get()) {
                nextTracks.push_back(*oldBox);
                if (allSameInOrder && &oldRoot->tracks[i].get() != &oldBox->get()) {
                    allSameInOrder = false;
                }
            } else {
                allSameInOrder = false;
                if (oldBox) {
                    nextTracks.emplace_back(reconcileTrackFields(oldBox->get(), freshBox.get()));
                } else {
                    nextTracks.push_back(freshBox);
                }
            }
        }
        out.tracks = allSameInOrder
            ? oldRoot->tracks
            : schema::Rows<schema::TimelineTrack>(nextTracks.begin(), nextTracks.end());
    }

    // 2. Reconcile clips by id
    if (oldRoot->clips.identity() == out.clips.identity()) {
        // Already identical
    } else {
        QHash<QString, const schema::Box<schema::TimelineClip>*> oldClips;
        oldClips.reserve(static_cast<qsizetype>(oldRoot->clips.size()));
        for (std::size_t i = 0; i < oldRoot->clips.size(); ++i) {
            oldClips.insert(oldRoot->clips[i].get().id, &oldRoot->clips[i]);
        }
        bool allSameInOrder = (oldRoot->clips.size() == out.clips.size());
        std::vector<schema::Box<schema::TimelineClip>> nextClips;
        nextClips.reserve(out.clips.size());
        for (std::size_t i = 0; i < out.clips.size(); ++i) {
            const auto& freshBox = out.clips[i];
            const auto* oldBox = oldClips.value(freshBox.get().id, nullptr);
            if (oldBox && oldBox->get() == freshBox.get()) {
                nextClips.push_back(*oldBox);
                if (allSameInOrder && &oldRoot->clips[i].get() != &oldBox->get()) {
                    allSameInOrder = false;
                }
            } else {
                allSameInOrder = false;
                if (oldBox) {
                    nextClips.emplace_back(reconcileClipFields(oldBox->get(), freshBox.get()));
                } else {
                    nextClips.push_back(freshBox);
                }
            }
        }
        out.clips = allSameInOrder
            ? oldRoot->clips
            : schema::Rows<schema::TimelineClip>(nextClips.begin(), nextClips.end());
    }

    // 3. Reconcile root lists
    if (oldRoot->markers == out.markers) { out.markers = oldRoot->markers; }
    if (oldRoot->master && out.master) {
        if (oldRoot->master->get() == out.master->get()) {
            out.master = oldRoot->master;
        } else {
            auto m = out.master->get();
            reconcileTrackEffectBlobs(oldRoot->master->get().effects, m.effects);
            out.master = schema::Box<schema::TimelineMasterChannel>(std::move(m));
        }
    }
    // 4. Reconcile the cold part: share the old one when equal, else its lists and boxes (D26).
    if (oldRoot->cold_ == out.cold_) {
        out.cold_ = oldRoot->cold_;
    } else if (&out.cold() != &schema::TimelineSequenceResponseCold::empty()) {
        const auto& was = oldRoot->cold();
        out.editCold([&](auto& cold) {
            reconcileList(was.trackFolders, cold.trackFolders);
            reconcileList(was.storyboardMaterializations, cold.storyboardMaterializations);
            reconcileList(was.transcript, cold.transcript);
            reconcileList(was.mediaTracks, cold.mediaTracks);
            reconcileBox(was.tempo, cold.tempo);
            reconcileBox(was.music, cold.music);
            reconcileBox(was.setup, cold.setup);
            reconcileNullableBox(was.source, cold.source);
            reconcileNullableBox(was.camera2d, cold.camera2d);
        });
    }

    if (out == *oldRoot) {
        return oldRoot;
    }
    return std::make_shared<const schema::Document>(std::move(out));
}

namespace {

QString primaryMediaKey(const schema::TimelineClip& clip) {
    const QString mediaType = !clip.has(schema::TimelineClip::Field::MediaType)
        ? clip.extras.value(u"mediaType").toString()
        : schema::toJsonString(clip.mediaType);
    return mediaType + QChar(0x1f) + clip.extras.value(u"mediaPath").toString() + QChar(0x1f) +
           clip.extras.value(u"originalMediaPath").toString() + QChar(0x1f) +
           clip.extras.value(u"audioPath").toString() + QChar(0x1f) +
           clip.currentAssetId().value_or(QString());
}

}  // namespace

QString mediaKey(const schema::TimelineClip& clip) {
    QString key = primaryMediaKey(clip);
    const QString matteId = nt::doc::generatedMatteAssetId(clip);
    if (!matteId.isEmpty()) {
        key += QChar(0x1f) + matteId;
    }
    return key;
}

schema::Document parseAndNormalizeDocument(const QJsonObject& raw) {
    return normalizeDocument(schema::Document::fromJson(raw));
}

schema::Document normalizeDocument(schema::Document doc) {
    // R1: legacy track instrument normalization. A track with an instrument
    // object round-trips through JSON, because the normalization works on
    // the JSON form. The decode keeps every value (D2), so the result equals a
    // normalization before the decode.
    for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
        const auto& track = doc.tracks[i].get();
        if (!track.instrument && !track.extras.value(u"instrument").isObject()) { continue; }
        QJsonObject json = track.toJson();
        json.insert(QStringLiteral("instrument"), nt::normalizeMidiInstrument(json.value(u"instrument").toObject()));
        doc.tracks = doc.tracks.set(i, schema::Box<schema::TimelineTrack>(schema::TimelineTrack::fromJson(json)));
    }

    // R1: normalize clip sourceType, status, and versions if missing/invalid (matching TimelineJson.cpp).
    bool clipsChanged = false;
    std::vector<schema::Box<schema::TimelineClip>> normClips;
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        const auto& box = doc.clips[i];
        const auto& c = box.get();
        const bool needSourceType = !c.has(schema::TimelineClip::Field::SourceType) || c.extras.contains(QStringLiteral("sourceType"));
        const bool needStatus = !c.has(schema::TimelineClip::Field::Status) || c.extras.contains(QStringLiteral("status"));
        const bool needVersions = !c.has(schema::TimelineClip::Field::Versions) || c.extras.contains(QStringLiteral("versions"));
        if (!needSourceType && !needStatus && !needVersions) {
            if (clipsChanged) { normClips.push_back(box); }
            continue;
        }
        if (!clipsChanged) {
            clipsChanged = true;
            normClips.reserve(doc.clips.size());
            for (std::size_t j = 0; j < i; ++j) { normClips.push_back(doc.clips[j]); }
        }
        schema::TimelineClip copy = c;
        if (needSourceType) {
            copy.extras.remove(QStringLiteral("sourceType"));
            copy = copy.withSourceType(copy.workflowId().has_value()
                ? schema::TimelineClipSourceType::Generated
                : schema::TimelineClipSourceType::Imported);
        }
        if (needStatus) {
            copy.extras.remove(QStringLiteral("status"));
            const bool isGenerated = copy.sourceType == schema::TimelineClipSourceType::Imported ||
                (copy.has(schema::TimelineClip::Field::MediaType) && copy.mediaType == schema::TimelineClipMediaType::Midi) ||
                copy.currentAssetId().has_value();
            copy = copy.withStatus(isGenerated ? schema::TimelineClipStatus::Generated
                                               : schema::TimelineClipStatus::Draft);
        }
        if (needVersions) {
            copy.extras.remove(QStringLiteral("versions"));
            copy = copy.withVersions({});
        }
        normClips.emplace_back(std::move(copy));
    }
    if (clipsChanged) {
        doc.clips = schema::Rows<schema::TimelineClip>(normClips.begin(), normClips.end());
    }
    return doc;
}

namespace {

schema::TimelineClip normalizeLoadedClip(schema::TimelineClip copy) {
    const bool needSourceType = !copy.has(schema::TimelineClip::Field::SourceType) || copy.extras.contains(QStringLiteral("sourceType"));
    const bool needStatus = !copy.has(schema::TimelineClip::Field::Status) || copy.extras.contains(QStringLiteral("status"));
    const bool needVersions = !copy.has(schema::TimelineClip::Field::Versions) || copy.extras.contains(QStringLiteral("versions"));
    if (needSourceType) {
        copy.extras.remove(QStringLiteral("sourceType"));
        copy = copy.withSourceType(copy.workflowId().has_value()
            ? schema::TimelineClipSourceType::Generated
            : schema::TimelineClipSourceType::Imported);
    }
    if (needStatus) {
        copy.extras.remove(QStringLiteral("status"));
        const bool isGenerated = copy.sourceType == schema::TimelineClipSourceType::Imported ||
            (copy.has(schema::TimelineClip::Field::MediaType) && copy.mediaType == schema::TimelineClipMediaType::Midi) ||
            copy.currentAssetId().has_value();
        copy = copy.withStatus(isGenerated ? schema::TimelineClipStatus::Generated
                                           : schema::TimelineClipStatus::Draft);
    }
    if (needVersions) {
        copy.extras.remove(QStringLiteral("versions"));
        copy = copy.withVersions({});
    }
    return copy;
}

nt::TrackType toPlayerTrackType(schema::TimelineTrackType t) {
    switch (t) {
    case schema::TimelineTrackType::Video: return nt::TrackType::Video;
    case schema::TimelineTrackType::Audio: return nt::TrackType::Audio;
    case schema::TimelineTrackType::Overlay: return nt::TrackType::Overlay;
    case schema::TimelineTrackType::Subtitle: return nt::TrackType::Subtitle;
    case schema::TimelineTrackType::Midi: return nt::TrackType::Midi;
    case schema::TimelineTrackType::Chord: return nt::TrackType::Chord;
    }
    return nt::TrackType::Video;
}

nt::MediaType toPlayerMediaType(schema::TimelineClipMediaType t) {
    switch (t) {
    case schema::TimelineClipMediaType::Image: return nt::MediaType::Image;
    case schema::TimelineClipMediaType::Video: return nt::MediaType::Video;
    case schema::TimelineClipMediaType::Audio: return nt::MediaType::Audio;
    case schema::TimelineClipMediaType::Overlay: return nt::MediaType::Overlay;
    case schema::TimelineClipMediaType::Text: return nt::MediaType::Text;
    case schema::TimelineClipMediaType::Shape: return nt::MediaType::Shape;
    case schema::TimelineClipMediaType::Model3d: return nt::MediaType::Model3d;
    case schema::TimelineClipMediaType::Group: return nt::MediaType::Group;
    case schema::TimelineClipMediaType::Adjustment: return nt::MediaType::Adjustment;
    case schema::TimelineClipMediaType::Midi: return nt::MediaType::Midi;
    }
    return nt::MediaType::Video;
}

nt::Track projectTrack(const schema::TimelineTrack& t, std::size_t ordinal) {
    nt::Track out;
    out.id = t.id.toStdString();
    out.name = t.name.toStdString();
    out.type = toPlayerTrackType(t.type);
    out.index = !t.has(schema::TimelineTrack::Field::Index) ? static_cast<int>(ordinal) : static_cast<int>(t.index);
    out.visible = !t.has(schema::TimelineTrack::Field::Visible) ? true : t.visible;
    out.locked = !t.has(schema::TimelineTrack::Field::Locked) ? false : t.locked;
    out.muted = t.muted.value_or(false);
    out.solo = t.solo.value_or(false);
    out.volumeDb = t.volumeDb.value_or(0.0);
    out.pan = t.pan.value_or(0.0);
    return out;
}

bool clipSceneFieldsChanged(const QSet<QString>& fields) {
    for (const QString& f : fields) {
        if (f != u"startMs" && f != u"durationMs" && f != u"inPointMs" && f != u"outPointMs" &&
            f != u"name" && f != u"trackId" && f != u"notes" && f != u"controllers" &&
            f != u"volumeDb" && f != u"muted" && f != u"locked" && f != u"fadeInMs" &&
            f != u"fadeOutMs" && f != u"fadeInShape" && f != u"fadeOutShape" &&
            f != u"labelColor" && f != u"status" && f != u"versions" && f != u"activeTakeId" &&
            f != u"transpose" && f != u"velocityOffset" && f != u"quantize" && f != u"loopLengthMs") {
            return true;
        }
    }
    return false;
}

void attachMediaPaths(const schema::TimelineClip& c,
                      const QHash<QString, ResolvedMediaPaths>& media,
                      const QHash<QString, std::string>& mattes,
                      nt::Clip& out) {
    const QString matteId = nt::doc::generatedMatteAssetId(c);
    const auto it = media.constFind(mediaKey(c));
    if (it != media.constEnd()) {
        out.mediaPath = it->picture;
        out.originalMediaPath = it->originalPicture;
        out.audioPath = it->audio;
        out.generatedMattePath = it->matte;
        out.media = it->leases;
        out.pictureLoadState = it->pictureLoadState;
        out.audioLoadState = it->audioLoadState;
        out.matteLoadState = it->matteLoadState;
        out.pictureLoadError = it->pictureLoadError;
        out.audioLoadError = it->audioLoadError;
        out.matteLoadError = it->matteLoadError;
        out.pictureRequestGeneration = it->pictureRequestGeneration;
        out.audioRequestGeneration = it->audioRequestGeneration;
        out.matteRequestGeneration = it->matteRequestGeneration;
    } else {
        const auto primaryIt = !matteId.isEmpty() ? media.constFind(primaryMediaKey(c)) : media.constEnd();
        if (primaryIt != media.constEnd()) {
            out.mediaPath = primaryIt->picture;
            out.originalMediaPath = primaryIt->originalPicture;
            out.audioPath = primaryIt->audio;
            out.media.picture = primaryIt->leases.picture;
            out.media.original = primaryIt->leases.original;
            out.media.audio = primaryIt->leases.audio;
            out.pictureLoadState = primaryIt->pictureLoadState;
            out.audioLoadState = primaryIt->audioLoadState;
            out.pictureLoadError = primaryIt->pictureLoadError;
            out.audioLoadError = primaryIt->audioLoadError;
            out.pictureRequestGeneration = primaryIt->pictureRequestGeneration;
            out.audioRequestGeneration = primaryIt->audioRequestGeneration;
        } else {
            const QString mp = c.extras.value(u"mediaPath").toString();
            const QString omp = c.extras.value(u"originalMediaPath").toString();
            const QString ap = c.extras.value(u"audioPath").toString();
            if (!mp.isEmpty()) {
                out.mediaPath = mp.toStdString();
                out.pictureLoadState = nt::MediaLoadState::Ready;
            }
            if (!omp.isEmpty()) out.originalMediaPath = omp.toStdString();
            if (!ap.isEmpty()) {
                out.audioPath = ap.toStdString();
                out.audioLoadState = nt::MediaLoadState::Ready;
            }
        }
    }
    if (!matteId.isEmpty() && out.generatedMattePath.empty() &&
        out.matteLoadState != nt::MediaLoadState::Failed &&
        out.matteLoadState != nt::MediaLoadState::Pending) {
        const auto matteIt = mattes.constFind(matteId);
        if (matteIt != mattes.constEnd() && !matteIt->empty()) {
            out.generatedMattePath = *matteIt;
            if (out.matteLoadState == nt::MediaLoadState::Unresolved) {
                out.matteLoadState = nt::MediaLoadState::Ready;
            }
        }
    }
}

nt::Clip projectClip(const schema::TimelineClip& c,
                     const QHash<QString, ResolvedMediaPaths>& media,
                     const QHash<QString, std::string>& mattes,
                     const nt::Clip* prevClip = nullptr,
                     const QSet<QString>* changedFields = nullptr) {
    // Ultra-fast path: only `notes` changed on an existing clip. The projected
    // fields and the scene do not read notes, so the previous clip stays valid.
    // The caller sets `node`.
    if (prevClip && changedFields && changedFields->size() == 1 && changedFields->contains(QStringLiteral("notes"))) {
        return *prevClip;
    }

    nt::Clip out;
    out.id = c.id.toStdString();
    out.trackId = c.trackId.toStdString();
    out.name = c.name().toStdString();
    out.startMs = c.startMs;
    out.durationMs = c.durationMs;
    out.inPointMs = c.inPointMs.value_or(0.0);
    out.mediaType = toPlayerMediaType(c.mediaType);
    if (c.width()) out.width = static_cast<int>(*c.width());
    if (c.height()) out.height = static_cast<int>(*c.height());
    out.hidden = c.hidden().value_or(false);
    out.muted = c.muted().value_or(false);
    out.opacity = c.opacity.value_or(1.0);
    out.fadeInMs = c.fadeInMs.value_or(0.0);
    out.fadeOutMs = c.fadeOutMs.value_or(0.0);
    out.hasFadeInMs = c.fadeInMs.has_value();
    out.hasFadeOutMs = c.fadeOutMs.has_value();
    if (c.fadeInShape()) out.fadeInShape = schema::toJsonString(*c.fadeInShape()).toStdString();
    if (c.fadeOutShape()) out.fadeOutShape = schema::toJsonString(*c.fadeOutShape()).toStdString();
    out.speedMultiplier = c.speedMultiplier().value_or(1.0);
    out.speedBaked = c.speedBaked().value_or(false);
    out.volumeDb = c.volumeDb.value_or(0.0);
    if (c.linkId()) out.linkId = c.linkId()->toStdString();
    if (c.has(schema::TimelineClip::Field::Status)) out.status = schema::toJsonString(c.status).toStdString();

    if (c.transform) {
        const auto& t = c.transform->get();
        nt::ClipTransform xf;
        if (t.has(schema::ClipTransform::Field::Position)) {
            xf.position = {!t.position.has(schema::ClipTransformPosition::Field::X) ? 0.0 : t.position.x,
                           !t.position.has(schema::ClipTransformPosition::Field::Y) ? 0.0 : t.position.y};
        }
        if (t.has(schema::ClipTransform::Field::Scale)) {
            xf.scale = {!t.scale.has(schema::ClipTransformScale::Field::X) ? 1.0 : t.scale.x,
                        !t.scale.has(schema::ClipTransformScale::Field::Y) ? 1.0 : t.scale.y};
        }
        xf.rotation = !t.has(schema::ClipTransform::Field::Rotation) ? 0.0 : t.rotation;
        if (t.has(schema::ClipTransform::Field::Anchor)) {
            xf.anchor = {!t.anchor.has(schema::ClipTransformAnchor::Field::X) ? 0.5 : t.anchor.x,
                         !t.anchor.has(schema::ClipTransformAnchor::Field::Y) ? 0.5 : t.anchor.y};
        }
        xf.rotationX = t.rotationX;
        xf.rotationY = t.rotationY;
        xf.perspective = t.perspective;
        xf.depthPx = t.depthPx;
        out.transform = xf;
    }

    if (c.transitionIn()) {
        const QJsonObject trObj = schema::toJson_ClipTransition(c.transitionIn()->get()).toObject();
        nt::ClipTransitionIn tr;
        tr.type = trObj.value(u"type").toString().toStdString();
        tr.durationMs = trObj.value(u"durationMs").toDouble(0.0);
        tr.easing = trObj.value(u"easing").toString().toStdString();
        out.transitionIn = tr;
    }

    if (c.timeRemap()) {
        out.timeRemap = nt::speed::parseTimeRemap(c.timeRemap()->get().toJson());
    }

    if (prevClip && changedFields && !clipSceneFieldsChanged(*changedFields)) {
        out.scene = prevClip->scene;
    } else {
        // The scene parser does not read notes: encode the clip without them.
        schema::TimelineClip withoutNotes = c;
        withoutNotes.notes.reset();
        out.scene = nt::scene::parseClipScene(withoutNotes.toJson());  // json-boundary: ClipScene parser takes JSON
    }

    attachMediaPaths(c, media, mattes, out);
    return out;
}

}  // namespace

schema::Box<schema::TimelineClip> decodeClipRow(const QJsonObject& row,
                                                const schema::Box<schema::TimelineClip>* previous) {
    auto fresh = normalizeLoadedClip(schema::TimelineClip::fromJson(row));
    if (!previous) { return schema::Box<schema::TimelineClip>(std::move(fresh)); }
    if (previous->get() == fresh) { return *previous; }
    return schema::Box<schema::TimelineClip>(reconcileClipFields(previous->get(), std::move(fresh)));
}

schema::Box<schema::TimelineTrack> decodeTrackRow(QJsonObject row,
                                                  const schema::Box<schema::TimelineTrack>* previous) {
    if (row.value(u"instrument").isObject()) {
        row.insert(QStringLiteral("instrument"), nt::normalizeMidiInstrument(row.value(u"instrument").toObject()));
    }
    auto fresh = schema::TimelineTrack::fromJson(row);
    if (!previous) { return schema::Box<schema::TimelineTrack>(std::move(fresh)); }
    if (previous->get() == fresh) { return *previous; }
    return schema::Box<schema::TimelineTrack>(reconcileTrackFields(previous->get(), std::move(fresh)));
}

schema::Root parseAndReconcileFromRaw(const schema::Root& prevRoot,
                                      const QJsonObject& prevRaw,
                                      const QJsonObject& nextRaw) {
    if (prevRoot && nextRaw == prevRaw) { return prevRoot; }
    if (!prevRoot) {
        return std::make_shared<const schema::Document>(parseAndNormalizeDocument(nextRaw));
    }

    const QJsonValue prevClipsVal = prevRaw.value(u"clips");
    const QJsonValue nextClipsVal = nextRaw.value(u"clips");
    const QJsonValue prevTracksVal = prevRaw.value(u"tracks");
    const QJsonValue nextTracksVal = nextRaw.value(u"tracks");
    const QJsonValue prevMarkersVal = prevRaw.value(u"markers");
    const QJsonValue nextMarkersVal = nextRaw.value(u"markers");

    const bool reuseClips = prevClipsVal == nextClipsVal && prevRaw.contains(u"clips") == nextRaw.contains(u"clips");
    const bool reuseTracks = prevTracksVal == nextTracksVal && prevRaw.contains(u"tracks") == nextRaw.contains(u"tracks");
    const bool reuseMarkers = prevMarkersVal == nextMarkersVal && prevRaw.contains(u"markers") == nextRaw.contains(u"markers");

    // Incremental clip array parse: reuse Box<TimelineClip> for every unchanged QJsonValue.
    std::optional<schema::Rows<schema::TimelineClip>> parsedClips;
    if (!reuseClips && nextClipsVal.isArray()) {
        const QJsonArray prevArr = prevClipsVal.toArray();
        const QJsonArray nextArr = nextClipsVal.toArray();
        const bool prevAligned = prevArr.size() == static_cast<qsizetype>(prevRoot->clips.size());
        QHash<QString, std::pair<QJsonObject, std::size_t>> prevById;
        if (prevAligned) {
            prevById.reserve(prevArr.size());
            for (qsizetype i = 0; i < prevArr.size(); ++i) {
                const auto obj = prevArr.at(i).toObject();
                prevById.insert(obj.value(u"id").toString(), {obj, static_cast<std::size_t>(i)});
            }
        }
        std::vector<schema::Box<schema::TimelineClip>> boxes;
        boxes.reserve(static_cast<std::size_t>(nextArr.size()));
        bool allSameInOrder = prevAligned && nextArr.size() == prevArr.size();
        for (qsizetype i = 0; i < nextArr.size(); ++i) {
            const QJsonValue el = nextArr.at(i);
            if (prevAligned && i < prevArr.size() && prevArr.at(i) == el) {
                boxes.push_back(prevRoot->clips[static_cast<std::size_t>(i)]);
                continue;
            }
            allSameInOrder = false;
            const QJsonObject obj = el.toObject();
            const QString id = obj.value(u"id").toString();
            const auto found = prevById.constFind(id);
            if (found != prevById.cend() && found->first == obj) {
                boxes.push_back(prevRoot->clips[found->second]);
            } else {
                const auto* previous = found == prevById.cend() ? nullptr : &prevRoot->clips[found->second];
                boxes.push_back(decodeClipRow(obj, previous));
            }
        }
        parsedClips = allSameInOrder
            ? prevRoot->clips
            : schema::Rows<schema::TimelineClip>(boxes.begin(), boxes.end());
    }

    // Incremental track array parse
    std::optional<schema::Rows<schema::TimelineTrack>> parsedTracks;
    if (!reuseTracks && nextTracksVal.isArray()) {
        const QJsonArray prevArr = prevTracksVal.toArray();
        const QJsonArray nextArr = nextTracksVal.toArray();
        const bool prevAligned = prevArr.size() == static_cast<qsizetype>(prevRoot->tracks.size());
        QHash<QString, std::pair<QJsonObject, std::size_t>> prevById;
        if (prevAligned) {
            prevById.reserve(prevArr.size());
            for (qsizetype i = 0; i < prevArr.size(); ++i) {
                const auto obj = prevArr.at(i).toObject();
                prevById.insert(obj.value(u"id").toString(), {obj, static_cast<std::size_t>(i)});
            }
        }
        std::vector<schema::Box<schema::TimelineTrack>> boxes;
        boxes.reserve(static_cast<std::size_t>(nextArr.size()));
        bool allSameInOrder = prevAligned && nextArr.size() == prevArr.size();
        for (qsizetype i = 0; i < nextArr.size(); ++i) {
            const QJsonValue el = nextArr.at(i);
            if (prevAligned && i < prevArr.size() && prevArr.at(i) == el) {
                boxes.push_back(prevRoot->tracks[static_cast<std::size_t>(i)]);
                continue;
            }
            allSameInOrder = false;
            QJsonObject obj = el.toObject();
            const QString id = obj.value(u"id").toString();
            const auto found = prevById.constFind(id);
            if (found != prevById.cend() && found->first == obj) {
                boxes.push_back(prevRoot->tracks[found->second]);
            } else {
                const auto* previous = found == prevById.cend() ? nullptr : &prevRoot->tracks[found->second];
                boxes.push_back(decodeTrackRow(std::move(obj), previous));
            }
        }
        parsedTracks = allSameInOrder
            ? prevRoot->tracks
            : schema::Rows<schema::TimelineTrack>(boxes.begin(), boxes.end());
    }

    // Parse remaining top-level fields without re-parsing handled arrays.
    QJsonObject slim = nextRaw;
    if (reuseClips || parsedClips.has_value()) { slim.remove(QStringLiteral("clips")); }
    if (reuseTracks || parsedTracks.has_value()) { slim.remove(QStringLiteral("tracks")); }
    if (reuseMarkers) { slim.remove(QStringLiteral("markers")); }

    schema::Document doc = schema::Document::fromJson(slim);
    if (reuseClips) {
        doc.clips = prevRoot->clips;
        if (prevRoot->has(schema::Document::Field::Clips)) { doc.setOmitted(schema::Document::Field::Clips, false); }
        if (prevRoot->extras.contains(u"clips")) {
            doc.extras.insert(QStringLiteral("clips"), prevRoot->extras.value(u"clips"));
        }
    } else if (parsedClips) {
        doc.clips = std::move(*parsedClips);
        doc.setOmitted(schema::Document::Field::Clips, false);
    }

    if (reuseTracks) {
        doc.tracks = prevRoot->tracks;
        if (prevRoot->has(schema::Document::Field::Tracks)) { doc.setOmitted(schema::Document::Field::Tracks, false); }
        if (prevRoot->extras.contains(u"tracks")) {
            doc.extras.insert(QStringLiteral("tracks"), prevRoot->extras.value(u"tracks"));
        }
    } else if (parsedTracks) {
        doc.tracks = std::move(*parsedTracks);
        doc.setOmitted(schema::Document::Field::Tracks, false);
    }

    if (reuseMarkers) {
        doc.markers = prevRoot->markers;
        if (prevRoot->has(schema::Document::Field::Markers)) { doc.setOmitted(schema::Document::Field::Markers, false); }
        if (prevRoot->extras.contains(u"markers")) {
            doc.extras.insert(QStringLiteral("markers"), prevRoot->extras.value(u"markers"));
        }
    }

    auto fresh = std::make_shared<const schema::Document>(std::move(doc));
    return reconcile(prevRoot, fresh);
}

std::shared_ptr<const nt::Timeline> projectTimeline(
    const schema::Root& nextRoot,
    const ChangeSet* changes,
    const schema::Root& prevRoot,
    const std::shared_ptr<const nt::Timeline>& prevTimeline,
    const QHash<QString, ResolvedMediaPaths>& media,
    const QHash<QString, std::string>& mattes) {
    auto next = std::make_shared<nt::Timeline>();
    if (!nextRoot) { return next; }

    const auto& doc = *nextRoot;
    next->root = nextRoot;
    next->id = doc.id().toStdString();
    next->name = doc.name().toStdString();
    next->fps = !doc.has(schema::Document::Field::Fps) ? 30.0 : doc.fps();
    next->dropFrame = doc.dropFrame().value_or(false);
    next->width = !doc.has(schema::Document::Field::Width) ? 1920 : static_cast<int>(doc.width());
    next->height = !doc.has(schema::Document::Field::Height) ? 1080 : static_cast<int>(doc.height());
    next->durationMs = !doc.has(schema::Document::Field::DurationMs) ? 0.0 : doc.durationMs();
    next->masterVolumeDb = (doc.master && doc.master->get().has(schema::TimelineMasterChannel::Field::VolumeDb))
        ? doc.master->get().volumeDb : 0.0;
    if (prevTimeline) {
        next->matteClipId = prevTimeline->matteClipId;
        next->matteEffectId = prevTimeline->matteEffectId;
        next->sourcePath = prevTimeline->sourcePath;
    }

    const bool hasPrev = prevRoot && prevTimeline && (!changes || !changes->fullReplacement);

    // 1. Project tracks, reusing unchanged rows by Box pointer identity.
    if (hasPrev && prevRoot->tracks.identity() == doc.tracks.identity() &&
        prevTimeline->tracks.size() == doc.tracks.size()) {
        next->tracks = prevTimeline->tracks;
    } else {
        QHash<const schema::TimelineTrack*, std::size_t> prevTrackByPtr;
        if (hasPrev && prevTimeline->tracks.size() == prevRoot->tracks.size()) {
            prevTrackByPtr.reserve(static_cast<qsizetype>(prevRoot->tracks.size()));
            for (std::size_t i = 0; i < prevRoot->tracks.size(); ++i) {
                prevTrackByPtr.insert(&prevRoot->tracks[i].get(), i);
            }
        }
        next->tracks.reserve(doc.tracks.size());
        for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
            const auto& t = doc.tracks[i].get();
            const auto found = prevTrackByPtr.constFind(&t);
            if (found != prevTrackByPtr.cend()) {
                nt::Track reused = prevTimeline->tracks[*found];
                if (!t.has(schema::TimelineTrack::Field::Index)) {
                    reused.index = static_cast<int>(i);
                }
                next->tracks.push_back(std::move(reused));
            } else {
                next->tracks.push_back(projectTrack(t, i));
            }
            next->tracks.back().node = doc.tracks[i];
        }
    }

    // 2. Project clips, reusing unchanged rows by Box pointer identity.
    bool clipOrderSame = hasPrev && prevRoot->clips.size() == doc.clips.size() &&
                         prevTimeline->clips.size() == doc.clips.size() &&
                         (!changes || !changes->clipsStructural);
    if (hasPrev && prevRoot->clips.identity() == doc.clips.identity() &&
        prevTimeline->clips.size() == doc.clips.size()) {
        next->clips = prevTimeline->clips;
    } else {
        QHash<const schema::TimelineClip*, std::size_t> prevClipByPtr;
        if (hasPrev && prevTimeline->clips.size() == prevRoot->clips.size()) {
            prevClipByPtr.reserve(static_cast<qsizetype>(prevRoot->clips.size()));
            for (std::size_t i = 0; i < prevRoot->clips.size(); ++i) {
                prevClipByPtr.insert(&prevRoot->clips[i].get(), i);
            }
        }
        next->clips.reserve(doc.clips.size());
        for (std::size_t i = 0; i < doc.clips.size(); ++i) {
            const auto& c = doc.clips[i].get();
            if (hasPrev && i < prevRoot->clips.size() && i < prevTimeline->clips.size() &&
                &prevRoot->clips[i].get() == &c) {
                next->clips.push_back(prevTimeline->clips[i]);
                next->clips.back().node = doc.clips[i];
                continue;
            }
            const auto byPtr = prevClipByPtr.constFind(&c);
            if (byPtr != prevClipByPtr.cend()) {
                clipOrderSame = false;
                next->clips.push_back(prevTimeline->clips[*byPtr]);
                next->clips.back().node = doc.clips[i];
                continue;
            }
            const nt::Clip* prevSameIdx =
                (hasPrev && i < prevTimeline->clips.size() && prevTimeline->clips[i].id == c.id.toStdString())
                ? &prevTimeline->clips[i]
                : nullptr;
            if (!prevSameIdx) { clipOrderSame = false; }
            const QSet<QString>* fields = nullptr;
            if (changes) {
                const auto fIt = changes->clips.constFind(c.id);
                if (fIt != changes->clips.cend()) { fields = &fIt.value(); }
            }
            next->clips.push_back(projectClip(c, media, mattes, prevSameIdx, fields));
            next->clips.back().node = doc.clips[i];
        }
    }

    // 3. Sequence scene & clip index reuse
    if (hasPrev && prevRoot->camera2d() == doc.camera2d()) {
        next->scene = prevTimeline->scene;
    } else {
        // The sequence scene reads only camera2d. A camera2d that is not an
        // object decodes to extras, and the parser ignores it.
        QJsonObject sequence;
        if (doc.camera2d() && doc.camera2d()->value) {
            sequence.insert(QStringLiteral("camera2d"), doc.camera2d()->value->get().toJson());
        }
        next->scene = nt::scene::parseSequenceScene(sequence);  // json-boundary: SequenceScene parser takes JSON
    }
    if (clipOrderSame && prevTimeline->clipIndex) {
        next->clipIndex = prevTimeline->clipIndex;
    } else {
        next->indexClips();
    }
    next->revision = nt::nextTimelineRevision();
    return next;
}

QString validateMidiNotes(const schema::List<schema::MidiNote>& notes) {
    if (notes.size() > static_cast<std::size_t>(kMaxNotesPerClip)) {
        return QStringLiteral("notes exceeds maximum count");
    }
    for (const auto& n : notes) {
        if (const QString err = validateSingleMidiNote(n); !err.isEmpty()) { return err; }
    }
    return {};
}

QString validateMidiControllers(const schema::List<schema::MidiControllerLane>& lanes) {
    if (lanes.size() > static_cast<std::size_t>(kMaxControllerLanesPerClip)) {
        return QStringLiteral("controllers exceeds maximum lane count");
    }
    constexpr int64_t maxTick = 9007199254740991LL;
    QSet<QString> identities;
    for (const auto& lane : lanes) {
        int64_t low = 0;
        int64_t high = 127;
        if (lane.kind == schema::MidiControllerKind::PitchBend) {
            low = -8192;
            high = 8191;
        }
        int64_t cc = -1;
        int64_t pitch = -1;
        int64_t channel = lane.channel.value_or(0);
        if (lane.kind == schema::MidiControllerKind::Cc) {
            if (!lane.cc || *lane.cc < 0 || *lane.cc > 127) {
                return QStringLiteral("controller cc out of range");
            }
            cc = *lane.cc;
        } else if (lane.cc.has_value()) {
            return QStringLiteral("unexpected cc on non-cc controller lane");
        }
        if (lane.kind == schema::MidiControllerKind::PolyPressure) {
            if (!lane.pitch || *lane.pitch < 0 || *lane.pitch > 127) {
                return QStringLiteral("controller pitch out of range");
            }
            pitch = *lane.pitch;
        } else if (lane.pitch.has_value()) {
            return QStringLiteral("unexpected pitch on non-polyPressure controller lane");
        }
        if (lane.channel && (*lane.channel < 0 || *lane.channel > 15)) {
            return QStringLiteral("controller channel out of range");
        }
        const auto identity = QStringLiteral("%1/%2/%3/%4")
            .arg(schema::toJsonString(lane.kind)).arg(cc).arg(pitch).arg(channel);
        if (identities.contains(identity)) {
            return QStringLiteral("duplicate controller lane identity");
        }
        identities.insert(identity);
        if (lane.points.size() > static_cast<std::size_t>(kMaxControllerPointsPerLane)) {
            return QStringLiteral("controller lane exceeds maximum points");
        }
        QSet<QString> ptIds;
        int64_t prev = 0;
        for (const auto& pt : lane.points) {
            if (pt.tick < 0 || pt.tick > maxTick || pt.tick < prev) {
                return QStringLiteral("controller point has invalid or decreasing tick");
            }
            if (pt.value < low || pt.value > high) {
                return QStringLiteral("controller point value out of range");
            }
            if (!pt.id.isEmpty() && ptIds.contains(pt.id)) {
                return QStringLiteral("duplicate controller point id");
            }
            ptIds.insert(pt.id);
            prev = pt.tick;
        }
    }
    return {};
}

QString validateSamplerZones(const schema::List<schema::SamplerZone>& zones) {
    for (const auto& z : zones) {
        if (z.rootNote < 0 || z.rootNote > 127 || z.lowNote < 0 || z.lowNote > 127 ||
            z.highNote < 0 || z.highNote > 127) {
            return QStringLiteral("sampler zone note out of range");
        }
        if (z.highNote < z.lowNote) {
            return QStringLiteral("sampler zone highNote < lowNote");
        }
        if (z.lowVelocity && z.highVelocity && *z.highVelocity < *z.lowVelocity) {
            return QStringLiteral("sampler zone highVelocity < lowVelocity");
        }
        if (z.loopStart && z.loopEnd && *z.loopEnd < *z.loopStart) {
            return QStringLiteral("sampler zone loopEnd < loopStart");
        }
    }
    return {};
}

namespace {

// Structural edits can remove a tracked owner or its track. Retain every
// unrelated row and clear bindings only when their referenced row disappeared.
schema::Root pruneRemovedTracking(const schema::Root& before, const schema::Root& after, const ChangeSet& changes) {
    if (!before || (!before->mediaTracks() && !after->mediaTracks()) ||
        (!changes.clipsStructural && !changes.documentFields.contains(QStringLiteral("mediaTracks")))) {
        return after;
    }

    QSet<QString> remainingClips;
    for (const auto& clip : after->clips) { remainingClips.insert(clip->id); }
    QHash<QString, QString> priorOwners;
    if (before->mediaTracks()) {
        for (const auto& row : *before->mediaTracks()) { priorOwners.insert(row.id, row.clipIdOr()); }
    }
    QSet<QString> existingClips;
    for (const auto& clip : before->clips) { existingClips.insert(clip->id); }

    schema::Document candidate = *after;
    QSet<QString> removedTracks;
    if (after->mediaTracks()) {
        auto rows = *after->mediaTracks();
        for (auto i = rows.size(); i > 0; --i) {
            const auto& row = rows[i - 1];
            const auto owner = row.clipIdOr();
            const auto prior = priorOwners.constFind(row.id);
            const bool existingOrphan = prior != priorOwners.cend() && *prior == owner &&
                                        !existingClips.contains(owner);
            priorOwners.remove(row.id);
            if (!owner.isEmpty() && !remainingClips.contains(owner) && !existingOrphan) {
                removedTracks.insert(row.id);
                rows = std::move(rows).erase(i - 1);
            }
        }
        if (rows.identity() != after->mediaTracks()->identity()) {
            candidate.editCold([&](auto& cold) { cold.mediaTracks = std::move(rows); });
        }
    }
    for (auto it = priorOwners.cbegin(); it != priorOwners.cend(); ++it) { removedTracks.insert(it.key()); }
    for (std::size_t i = 0; i < candidate.clips.size(); ++i) {
        const auto& clip = candidate.clips[i].get();
        if (clip.trackBinding() && removedTracks.contains(clip.trackBinding()->get().trackId)) {
            auto updated = clip;
            updated.editCold([](auto& cold) { cold.trackBinding.reset(); });
            schema::dropExtrasKey(updated.extras, QStringLiteral("trackBinding"));
            candidate.clips = std::move(candidate.clips).set(i, schema::Box<schema::TimelineClip>(std::move(updated)));
        }
    }
    return candidate == *after ? after : std::make_shared<const schema::Document>(std::move(candidate));
}

} // namespace

schema::Root validatedEdit(const schema::Root& before, const EditResult& result) {
    if (!result.root || result.root == before) { return {}; }
    auto pending = diff(before, result.root);
    const auto next = pruneRemovedTracking(before, result.root, pending);
    if (next != result.root) { pending = diff(before, next); }
    if (!validate(*next, &pending).isEmpty()) { return {}; }
    return next;
}

QString validate(const schema::Document& doc, const ChangeSet* changes) {
    const bool full = !changes || changes->fullReplacement;
    const auto fieldChanged = [&](const QString& key) {
        return full || changes->documentFields.contains(key);
    };

    if (fieldChanged(QStringLiteral("workingColorSpaceVersion"))) {
        if (doc.extras.contains(QStringLiteral("workingColorSpaceVersion"))) {
            const QJsonValue v = doc.extras.value(QStringLiteral("workingColorSpaceVersion"));
            const auto encoded = QJsonDocument(QJsonArray{v}).toJson(QJsonDocument::Compact);
            return QStringLiteral("Document workingColorSpaceVersion is %1. This build supports versions up to 1. Open it with a build that supports this value.")
                .arg(QString::fromUtf8(encoded.mid(1, encoded.size() - 2)));
        }
        if (doc.workingColorSpaceVersion() && *doc.workingColorSpaceVersion() != 1) {
            return QStringLiteral("Document workingColorSpaceVersion is %1. This build supports versions up to 1. Open it with a build that supports this value.")
                .arg(*doc.workingColorSpaceVersion());
        }
    }

    if (fieldChanged(QStringLiteral("fps")) || fieldChanged(QStringLiteral("width")) ||
        fieldChanged(QStringLiteral("height"))) {
        const double fps = !doc.has(schema::Document::Field::Fps) ? 30.0 : doc.fps();
        const int width = !doc.has(schema::Document::Field::Width) ? 1920 : static_cast<int>(doc.width());
        const int height = !doc.has(schema::Document::Field::Height) ? 1080 : static_cast<int>(doc.height());
        if (!std::isfinite(fps) || fps <= 0.0 || width <= 0 || height <= 0) {
            return QStringLiteral("fps, width and height must be positive");
        }
    }

    if (fieldChanged(QStringLiteral("master")) && doc.master) {
        const auto& m = doc.master->get();
        if (m.extras.contains(QStringLiteral("automationMode"))) {
            const QJsonValue am = m.extras.value(QStringLiteral("automationMode"));
            const QString s = am.toString();
            const bool ok = am.isString() &&
                (s == u"off" || s == u"read" || s == u"touch" || s == u"latch" || s == u"write");
            if (!ok) { return QStringLiteral("master: invalid automationMode"); }
        }
        if (!validTrackEffects(m.effects)) {
            return QStringLiteral("master: invalid fable effect");
        }
    }

    if (fieldChanged(QStringLiteral("markers")) && doc.extras.contains(QStringLiteral("markers"))) {
        return QStringLiteral("markers must be an array");
    }

    const bool checkTracks = full || changes->tracksStructural || !changes->tracks.isEmpty();
    const bool checkClips = full || changes->clipsStructural || !changes->clips.isEmpty() || checkTracks;

    if (checkTracks) {
        if (doc.extras.contains(QStringLiteral("tracks"))) {
            return QStringLiteral("tracks must be an array");
        }
        for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
            const auto& track = doc.tracks[i].get();
            if (!full && !changes->tracksStructural && !changes->tracks.contains(track.id)) {
                continue;
            }
            if (const QString err = validateTrack(track); !err.isEmpty()) { return err; }
        }
    }

    if (checkClips) {
        if (doc.extras.contains(QStringLiteral("clips"))) {
            return QStringLiteral("clips must be an array");
        }
        QSet<QString> trackIds;
        trackIds.reserve(static_cast<qsizetype>(doc.tracks.size()));
        for (std::size_t i = 0; i < doc.tracks.size(); ++i) {
            trackIds.insert(doc.tracks[i].get().id);
        }
        for (std::size_t i = 0; i < doc.clips.size(); ++i) {
            const auto& clip = doc.clips[i].get();
            const bool clipEdited = !full && changes->clips.contains(clip.id);
            if (!full && !changes->clipsStructural && !changes->tracksStructural &&
                !checkTracks && !clipEdited) {
                continue;
            }
            const bool checkNotes = full || (clipEdited && changes->clips.value(clip.id).contains(QStringLiteral("notes")));
            const bool checkControllers = full || (clipEdited && changes->clips.value(clip.id).contains(QStringLiteral("controllers")));
            const QList<QPair<qsizetype, qsizetype>>* ranges = nullptr;
            if (!full && checkNotes) {
                const auto rangeIt = changes->noteRanges.constFind(clip.id);
                if (rangeIt != changes->noteRanges.cend()) {
                    ranges = &rangeIt.value();
                }
            }
            if (const QString err = validateClip(clip, trackIds, checkNotes, checkControllers, ranges); !err.isEmpty()) {
                return err;
            }
        }
    }

    return {};
}

}  // namespace nt::app
