#include "edit/MusicTypedClip.h"

#include "edit/TypedEdits.h"
#include "midi/PatternExpand.h"
#include "midi/StepPatternTyped.h"
#include "scene/Animation.h"

#include <QJsonArray>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <deque>
#include <limits>
#include <string>
#include <unordered_map>

namespace nt::edit::mclip {

namespace {
constexpr double kSafeInt64Min = -9007199254740991.0;
constexpr double kSafeInt64Max = 9007199254740991.0;
constexpr std::size_t kMaxUnrollCopies = 10000;

std::int64_t truncInt64(double value) noexcept {
    if (!std::isfinite(value)) { return 0; }
    return static_cast<std::int64_t>(std::clamp(std::trunc(value), kSafeInt64Min, kSafeInt64Max));
}

std::int64_t rounded(double value) noexcept {
    if (!std::isfinite(value)) { return 0; }
    return static_cast<std::int64_t>(std::clamp(std::floor(value + 0.5), kSafeInt64Min, kSafeInt64Max));
}

int roundedClamp(double value, int lo, int hi) noexcept {
    if (!std::isfinite(value)) { return lo; }
    return static_cast<int>(std::clamp(std::floor(value + 0.5), static_cast<double>(lo), static_cast<double>(hi)));
}

std::int64_t saturatingAdd(std::int64_t a, std::int64_t b) noexcept {
    if (b > 0 && a > std::numeric_limits<std::int64_t>::max() - b) { return std::numeric_limits<std::int64_t>::max(); }
    if (b < 0 && a < std::numeric_limits<std::int64_t>::min() - b) { return std::numeric_limits<std::int64_t>::min(); }
    return a + b;
}
using schema::ClipAnimation;
using schema::MidiControllerLane;
using schema::MidiControllerPoint;
using schema::MidiExpressionPoint;
using schema::MidiNote;
using schema::MidiNoteExpression;
using Curves = schema::List<schema::AnimationPropertyCurve>;
using Animations = schema::List<ClipAnimation>;

template <typename T>
schema::List<T> listOf(const std::vector<T>& values) {
    schema::List<T> out;
    for (const auto& value : values) { out = out.push_back(value); }
    return out;
}

template <typename T>
std::vector<T> vectorOf(const schema::List<T>& values) {
    return std::vector<T>(values.begin(), values.end());
}

// ── Curves and animations (ClipOps.cpp) ──

double curveValueAtT(const std::vector<schema::AnimationKeyframe>& keys, double t) {
    if (t <= keys.front().tOr()) { return keys.front().valueOr(); }
    const auto& last = keys.back();
    if (t >= last.tOr()) { return last.valueOr(); }
    for (std::size_t i = 1; i < keys.size(); ++i) {
        if (t > keys[i].tOr()) { continue; }
        const auto& a = keys[i - 1];
        const auto& b = keys[i];
        const double span = b.tOr() - a.tOr();
        const double f = span > 0 ? nt::scene::ease(b.easingOr(QStringLiteral("linear")).toStdString(), (t - a.tOr()) / span) : 1;
        return a.valueOr() + (b.valueOr() - a.valueOr()) * f;
    }
    return last.valueOr();
}

schema::AnimationKeyframe freshKey(double t, double value) {
    schema::AnimationKeyframe key;
    key.t = t;
    key.value = value;
    return key;
}

// The curves restricted to fromT..toT and renormalized over that span.
Curves sliceCurves(const Curves& list, double fromT, double toT, double tEpsilon) {
    const double span = toT - fromT;
    const bool collapsed = !std::isfinite(span) || span <= 0.0;
    Curves curves;
    for (const auto& curve : list) {
        if (curve.keyframes.empty()) {
            curves = curves.push_back(curve);
            continue;
        }
        auto sorted = vectorOf(curve.keyframes);
        std::stable_sort(sorted.begin(), sorted.end(), [](const auto& a, const auto& b) { return a.tOr() < b.tOr(); });
        if (collapsed) {
            const double val = curveValueAtT(sorted, fromT);
            const auto tailSource = std::find_if(sorted.begin(), sorted.end(), [&](const auto& key) { return key.tOr() >= toT - tEpsilon; });
            auto tail = freshKey(1.0, val);
            if (tailSource != sorted.end() && tailSource->easing) { tail.easing = tailSource->easing; }
            schema::List<schema::AnimationKeyframe> normalized;
            normalized = normalized.push_back(freshKey(0.0, val));
            normalized = normalized.push_back(std::move(tail));
            curves = curves.push_back(curve.withKeyframes(std::move(normalized)));
            continue;
        }
        std::vector<schema::AnimationKeyframe> sliced{freshKey(fromT, curveValueAtT(sorted, fromT))};
        for (const auto& key : sorted) {
            if (key.tOr() > fromT + tEpsilon && key.tOr() < toT - tEpsilon) { sliced.push_back(key); }
        }
        const auto tailSource = std::find_if(sorted.begin(), sorted.end(), [&](const auto& key) { return key.tOr() >= toT - tEpsilon; });
        auto tail = freshKey(toT, curveValueAtT(sorted, toT));
        if (tailSource != sorted.end() && tailSource->easing) { tail.easing = tailSource->easing; }
        sliced.push_back(std::move(tail));
        schema::List<schema::AnimationKeyframe> normalized;
        for (const auto& key : sliced) {
            normalized = normalized.push_back(key.withT(std::max(0.0, std::min(1.0, (key.tOr() - fromT) / span))));
        }
        curves = curves.push_back(curve.withKeyframes(std::move(normalized)));
    }
    return curves;
}

ClipAnimation sliceKeyframeAnimation(const ClipAnimation& animation, double fromT, double toT, double durationMs) {
    auto next = animation.withDurationMs(durationMs);
    if (!animation.custom || toT - fromT <= 0) { return next; }
    const auto& custom = animation.custom->get();
    // Keys less than half a millisecond from a cut sit on it.
    next.custom = schema::Box<schema::CustomClipAnimation>(custom.withCurves(
        sliceCurves(custom.curves, fromT, toT, durationMs > 0 ? 0.5 * (toT - fromT) / durationMs : 1e-4)));
    return next;
}

void setDelayMs(ClipAnimation& animation, double delayMs) {
    animation.delayMs = delayMs;
    schema::dropExtrasKey(animation.extras, QStringLiteral("delayMs"));
}

// splitClip.ts rebaseLoopDelayMs: the right-half delay of a loop.
double rebaseLoopDelayMs(const ClipAnimation& animation, double splitMs) {
    const double delayMs = animation.delayMsOr(0.0);
    // The only `fullClip` preset (animation/presets.ts).
    if (animation.presetOr() == u"kenBurns") { return std::max(0.0, delayMs); }
    return delayMs - splitMs;
}

struct SplitAnimationSource {
    double inPointMs;
    double leftOutMs;
    double rightInMs;
    double outPointMs;
    double leftDurationMs;
    double rightDurationMs;
};

std::pair<Animations, Animations> splitAnimations(const Animations& animations, double splitMs, const SplitAnimationSource& source) {
    Animations left;
    Animations right;
    for (const auto& animation : animations) {
        const auto role = animation.roleOr();
        if (isSourceAnchoredClipAnimation(animation)) {
            left = left.push_back(sliceSourceClipAnimation(animation, source.inPointMs, source.leftOutMs, source.leftDurationMs));
            right = right.push_back(
                sliceSourceClipAnimation(animation, source.rightInMs, source.outPointMs, source.rightDurationMs).withId(newId()));
        } else if (isKeyframeClipAnimation(animation)) {
            const double totalMs = source.leftDurationMs + source.rightDurationMs;
            const double cutT = totalMs > 0 ? splitMs / totalMs : 0;
            left = left.push_back(sliceKeyframeAnimation(animation, 0, cutT, source.leftDurationMs));
            right = right.push_back(sliceKeyframeAnimation(animation, cutT, 1, source.rightDurationMs).withId(newId()));
        } else if (role == u"in") {
            left = left.push_back(animation);
        } else if (role == u"out") {
            right = right.push_back(animation.withId(newId()));
        } else if (role == u"emphasis") {
            const double delayMs = std::max(0.0, animation.delayMsOr(0.0));
            if (delayMs < splitMs) {
                left = left.push_back(animation);
            } else {
                auto moved = animation.withId(newId());
                setDelayMs(moved, delayMs - splitMs);
                right = right.push_back(std::move(moved));
            }
        } else {
            left = left.push_back(animation);
            auto copy = animation.withId(newId());
            setDelayMs(copy, rebaseLoopDelayMs(animation, splitMs));
            right = right.push_back(std::move(copy));
        }
    }
    return {left, right};
}

std::pair<schema::ClipCaption, schema::ClipCaption> splitCaption(const schema::ClipCaption& caption, double splitMs, double rightDurationMs) {
    schema::List<schema::CaptionWord> left;
    schema::List<schema::CaptionWord> right;
    for (const auto& word : caption.words) {
        const double startMs = word.startMsOr();
        const double endMs = word.endMsOr();
        if (startMs < splitMs) {
            left = left.push_back(word.withEndMs(std::min(endMs, splitMs)));
        } else {
            right = right.push_back(word.withStartMs(std::max(0.0, startMs - splitMs)).withEndMs(std::min(endMs - splitMs, rightDurationMs)));
        }
    }
    return {caption.withWords(std::move(left)), caption.withWords(std::move(right))};
}

void setAnimations(Clip& clip, Animations animations) {
    clip.animations = std::move(animations);
    schema::dropExtrasKey(clip.extras, QStringLiteral("animations"));
}

void setParamCurves(Clip& clip, Curves curves) {
    clip.paramCurves = std::move(curves);
    schema::dropExtrasKey(clip.extras, QStringLiteral("paramCurves"));
}

// ── MIDI ──

template <typename Points>
std::optional<double> midiCurveValue(const Points& points, double tick, bool step = false) {
    const typename Points::value_type* previous = nullptr;
    for (const auto& point : points) {
        const double at = double(point.tick);
        if (at <= tick) {
            previous = &point;
            continue;
        }
        if (!previous) { return std::nullopt; }
        const double v = double(previous->value);
        if (step) { return v; }
        const double from = double(previous->tick);
        return v + (double(point.value) - v) * (tick - from) / (at - from);
    }
    return previous ? std::optional<double>(double(previous->value)) : std::nullopt;
}

using ExpressionField = std::optional<schema::List<MidiExpressionPoint>> MidiNoteExpression::*;
constexpr std::array<ExpressionField, 4> kExpressionFields{&MidiNoteExpression::pitch, &MidiNoteExpression::volume,
                                                           &MidiNoteExpression::pan, &MidiNoteExpression::brightness};

MidiExpressionPoint expressionPoint(double tick, double value) {
    MidiExpressionPoint point;
    point.tick = truncInt64(tick);
    point.value = value;
    return point;
}

std::optional<MidiNoteExpression> midiExpressionAfter(const MidiNoteExpression& expression, double offset) {
    MidiNoteExpression result;
    bool any = false;
    for (const auto field : kExpressionFields) {
        const auto& points = expression.*field;
        if (!points || points->empty()) { continue; }
        std::deque<MidiExpressionPoint> kept;
        for (const auto& point : *points) {
            if (double(point.tick) >= offset) { kept.push_back(point.withTick(truncInt64(double(point.tick) - offset))); }
        }
        if (kept.empty() || kept.front().tick > 0) {
            if (const auto value = midiCurveValue(*points, offset)) { kept.push_front(expressionPoint(0, *value)); }
        }
        result.*field = listOf(std::vector<MidiExpressionPoint>(kept.begin(), kept.end()));
        any = true;
    }
    return any ? std::optional<MidiNoteExpression>(result) : std::nullopt;
}

void setExpression(MidiNote& note, std::optional<MidiNoteExpression> expression) {
    note.editCold([&](auto& cold) {
        if (expression) {
            cold.expression = schema::Box<MidiNoteExpression>(std::move(*expression));
        } else {
            cold.expression.reset();
        }
    });
    schema::dropExtrasKey(note.extras, QStringLiteral("expression"));
}

bool hasExpressionKey(const MidiNote& note) { return note.expression().has_value() || note.extras.contains(u"expression"); }

std::optional<MidiNoteExpression> expressionOf(const MidiNote& note) {
    return note.expression() ? std::optional<MidiNoteExpression>(note.expression()->get()) : std::nullopt;
}

MidiControllerPoint controllerPoint(double tick, double at) {
    MidiControllerPoint point;
    point.id = newId();
    point.tick = truncInt64(tick);
    point.value = rounded(at);
    return point;
}

bool isStepLane(const MidiControllerLane& lane) {
    if (lane.interpolation) { return *lane.interpolation == schema::MidiControllerLaneInterpolation::Step; }
    return lane.extras.value(u"interpolation").toString() == u"step";
}

// ── Region parameters (midi/RegionParams.cpp) ──

double ticksOf(double ms, double bpm) { return ms * bpm * 960 / 60000; }

std::optional<double> quantizeDivisionTicks(const QString& grid) {
    if (grid == u"1/4") { return 960.0; }
    if (grid == u"1/8") { return 960.0 / 2.0; }
    if (grid == u"1/16") { return 960.0 / 4.0; }
    if (grid == u"1/32") { return 960.0 / 8.0; }
    if (grid == u"1/8T") { return (960.0 / 2.0) * (2.0 / 3.0); }
    if (grid == u"1/16T") { return (960.0 / 4.0) * (2.0 / 3.0); }
    return std::nullopt;
}

double expressionValueAt(const schema::List<MidiExpressionPoint>& points, double tick, double neutral) {
    if (points.empty() || tick < double(points[0].tick)) { return neutral; }
    const auto& last = points[points.size() - 1];
    if (tick >= double(last.tick)) { return last.value; }
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto& b = points[i];
        if (tick < double(b.tick)) {
            const auto& a = points[i - 1];
            const double span = double(b.tick - a.tick);
            return span <= 0.0 ? b.value : a.value + ((b.value - a.value) * (tick - double(a.tick))) / span;
        }
    }
    return last.value;
}

MidiNote fitExpressionToDuration(MidiNote note) {
    const auto expression = expressionOf(note);
    if (!expression) { return note; }
    const double duration = double(note.durationTick);
    constexpr std::array<double, 4> kNeutral{0.0, 1.0, 0.0, 0.5};
    MidiNoteExpression next;
    bool changed = false;
    for (std::size_t s = 0; s < kExpressionFields.size(); ++s) {
        const auto& points = (*expression).*kExpressionFields[s];
        if (!points) { continue; }
        const bool allInside = std::all_of(points->begin(), points->end(), [&](const auto& p) { return double(p.tick) <= duration; });
        if (allInside) {
            next.*kExpressionFields[s] = *points;
            continue;
        }
        changed = true;
        std::vector<MidiExpressionPoint> kept;
        for (const auto& point : *points) {
            if (double(point.tick) <= duration) { kept.push_back(point); }
        }
        const double endValue = expressionValueAt(*points, duration, kNeutral[s]);
        if (kept.empty() || double(kept.back().tick) < duration) { kept.push_back(expressionPoint(duration, endValue)); }
        next.*kExpressionFields[s] = listOf(kept);
    }
    if (changed) { setExpression(note, next); }
    return note;
}

bool notesOverlap(const MidiNote& a, const MidiNote& b) noexcept {
    return a.startTick < saturatingAdd(b.startTick, b.durationTick) &&
           b.startTick < saturatingAdd(a.startTick, a.durationTick);
}

// applyMidiRegionParamsToExpandedNotes: quantize, then transpose and velocity offset.
schema::List<MidiNote> applyToNotes(const schema::List<MidiNote>& notes, const Clip& clip, double bpm, double gridOffsetMs) {
    auto out = vectorOf(notes);
    const auto& quantize = clip.quantize();
    const double strengthValue = quantize ? quantize->get().strengthOr(0.0) : 0.0;
    if (quantize && std::isfinite(strengthValue) && strengthValue > 0.0) {
        if (const auto division = quantizeDivisionTicks(quantize->get().gridOr())) {
            const double grid = *division;
            const double strength = std::clamp(strengthValue / 100.0, 0.0, 1.0);
            const double in = clip.inPointMsOr(0.0);
            const double phase = ticksOf(gridOffsetMs - clip.startMsOr() + in, bpm);
            const std::int64_t from = rounded(ticksOf(in, bpm));
            const double duration = clip.durationMsOr();
            const double loop = clip.loopLengthMsOr(0.0);
            const std::int64_t to = rounded(ticksOf(in + (loop > 0 && loop < duration ? loop : duration), bpm));
            const auto raw = out;
            for (std::size_t i = 0; i < out.size(); ++i) {
                const double rawStart = double(raw[i].startTick);
                const double safeRawStart = std::isfinite(rawStart)
                    ? std::clamp(rawStart, kSafeInt64Min, kSafeInt64Max)
                    : 0.0;
                const double k = double(rounded((safeRawStart - phase) / grid));
                const double target = phase + k * grid;
                const std::int64_t qStart = std::max<std::int64_t>(0, rounded(safeRawStart + (target - safeRawStart) * strength));
                const std::int64_t start = truncInt64(safeRawStart);
                const bool wasShown = start >= from && start < to;
                const bool isShown = qStart >= from && qStart < to;
                out[i] = out[i].withStartTick(wasShown && !isShown ? start : qStart);
            }
            // Only overlaps introduced by quantize shorten notes. Stored overlaps keep their sound.
            std::unordered_map<std::uint64_t, std::vector<std::size_t>> groups;
            for (std::size_t i = 0; i < out.size(); ++i) {
                if (out[i].muted().value_or(false)) { continue; }
                const auto ch = static_cast<std::uint32_t>(out[i].channel().value_or(0));
                const auto pitch = static_cast<std::uint32_t>(out[i].pitch);
                groups[(static_cast<std::uint64_t>(ch) << 32U) | pitch].push_back(i);
            }
            std::vector<bool> dropped(out.size(), false);
            for (auto& [_, indices] : groups) {
                if (indices.size() < 2) { continue; }
                std::stable_sort(indices.begin(), indices.end(), [&](std::size_t x, std::size_t y) { return out[x].startTick < out[y].startTick; });
                for (std::size_t k = 0; k + 1 < indices.size(); ++k) {
                    const std::size_t a = indices[k];
                    const std::size_t b = indices[k + 1];
                    if (!notesOverlap(out[a], out[b]) || notesOverlap(raw[a], raw[b])) { continue; }
                    const std::int64_t gap = out[b].startTick - out[a].startTick;
                    if (gap <= 0) {
                        dropped[a] = true;
                    } else {
                        out[a] = fitExpressionToDuration(out[a].withDurationTick(gap));
                    }
                }
            }
            std::vector<MidiNote> kept;
            for (std::size_t i = 0; i < out.size(); ++i) {
                if (!dropped[i]) { kept.push_back(std::move(out[i])); }
            }
            out = std::move(kept);
        }
    }
    const double transpose = std::floor(double(clip.transposeOr(0)) + 0.5);
    if (std::isfinite(transpose) && transpose != 0) {
        for (auto& note : out) { note = note.withPitch(roundedClamp(double(note.pitch) + transpose, 0, 127)); }
    }
    const double velocityOffset = double(clip.velocityOffsetOr(0));
    if (std::isfinite(velocityOffset) && velocityOffset != 0.0) {
        for (auto& note : out) { note = note.withVelocity(roundedClamp(double(note.velocity) + velocityOffset, 1, 127)); }
    }
    return listOf(out);
}

void setNotes(Clip& clip, schema::List<MidiNote> notes) {
    clip.notes = std::move(notes);
    schema::dropExtrasKey(clip.extras, QStringLiteral("notes"));
}

void setControllers(Clip& clip, schema::List<MidiControllerLane> lanes) {
    clip.controllers = std::move(lanes);
    schema::dropExtrasKey(clip.extras, QStringLiteral("controllers"));
}

// ── Pattern loops (computeRowSegmentStates in stepPatternExpand.ts) ──

std::vector<QJsonObject> loopPatternStates(const Clip& clip, double bpm) {
    const double tpm = bpm * 960 / 60000;
    const std::int64_t total = rounded(clip.durationMsOr() * tpm);
    const std::int64_t period = std::max<std::int64_t>(1, rounded(clip.loopLengthMsOr(0.0) * tpm));
    if (total <= 0) { return {}; }
    const std::int64_t rawCount = (total - 1) / period + 1;
    if (rawCount > static_cast<std::int64_t>(kMaxUnrollCopies)) {
        throw OpError("unrollClip pattern loop count exceeds maximum limit");
    }
    const auto count = static_cast<std::size_t>(rawCount);
    std::vector<QJsonObject> states(count);
    const auto pattern = nt::midi::typed::normalizePattern(clip.pattern()->get());
    const auto initial = clip.cold().patternRowCycles.value_or(QJsonValue()).toObject();
    const auto phase = std::max(0.0, std::floor(double(clip.patternPhaseTicksOr(0)) + 0.5)) +
                       std::max(0.0, std::floor(clip.inPointMsOr(0.0) * tpm + 0.5));
    const auto seed = static_cast<std::uint32_t>(pattern.seedOr(1));
    for (const auto& row : pattern.rows) {
        const auto id = row.idOr();
        const auto playback = row.playbackOr(QStringLiteral("forward"));
        const int nSteps = static_cast<int>(row.steps.size());
        const int loopStart = static_cast<int>(row.loopStartOr(0));
        const int loopEnd = static_cast<int>(row.loopEndOr(nSteps));
        const auto rowRate = row.stepRateOr(QStringLiteral("1/16"));
        bool dependent = initial.contains(id) || playback == u"shuffle" || playback == u"random" || playback == u"wander";
        bool hasLast = false;
        std::vector<int> active;
        for (int i = 0; i < nSteps; ++i) {
            const auto norm = nt::midi::typed::normalizeStep(row.steps[static_cast<std::size_t>(i)]);
            hasLast |= norm.condition.type == u"last";
            dependent |= norm.chance < 100 || norm.condition.type != u"always";
            if (i >= loopStart && i < loopEnd && !norm.skip) {
                active.push_back(i);
            }
        }
        if (!dependent) { continue; }
        std::int64_t cycle = truncInt64(initial.value(id).toObject().value(u"cycleOffset").toDouble());
        std::optional<int> wander;
        if (initial.value(id).toObject().contains(u"wanderPos")) { wander = initial.value(id).toObject().value(u"wanderPos").toInt(); }
        std::vector<QJsonObject> starts(count);
        std::vector<std::int64_t> localLast(count, -1);
        std::int64_t last = -1;
        for (std::size_t k = 0; k < count; ++k) {
            starts[k].insert(QStringLiteral("cycleOffset"), static_cast<double>(cycle));
            if (playback == u"wander" && wander && !active.empty()) { starts[k].insert(QStringLiteral("wanderPos"), *wander); }
            const auto limit = std::min(period, total - static_cast<std::int64_t>(k) * period) + (k == 0 ? phase : 0);
            std::int64_t cursor = 0;
            for (int safety = 0; !active.empty() && cursor < limit && safety < 16384; ++safety) {
                const auto order = nt::midi::playOrder(static_cast<int>(active.size()), playback.toStdString(), seed, cycle, id.toStdString(), wander);
                if (order.empty()) { break; }
                wander = order.back();
                last = cycle;
                localLast[k] = cycle;
                std::int64_t length = 0;
                for (const auto position : order) {
                    const auto& step = row.steps[static_cast<std::size_t>(active[static_cast<std::size_t>(position)])];
                    const QString rate = step.stepRate ? schema::toJsonString(*step.stepRate) : step.extras.value(u"stepRate").toString(rowRate);
                    length += nt::midi::stepRateTicks(rate.toStdString()).value_or(240);
                }
                if (length <= 0) { break; }
                cursor += length;
                ++cycle;
            }
        }
        if (initial.value(id).toObject().contains(u"lastCycle")) {
            last = truncInt64(initial.value(id).toObject().value(u"lastCycle").toDouble());
        }
        for (std::size_t k = 0; k < count; ++k) {
            const bool needsLast = hasLast && last >= 0 && last != localLast[k];
            if (starts[k].value(u"cycleOffset").toDouble() > 0 || needsLast || starts[k].contains(u"wanderPos")) {
                if (needsLast) { starts[k].insert(QStringLiteral("lastCycle"), static_cast<double>(last)); }
                states[k].insert(id, starts[k]);
            }
        }
    }
    return states;
}

// ── Media tracks (targeting/RangeSplit.cpp) ──

std::optional<schema::MediaTrackSample> sampleAt(const schema::List<schema::MediaTrackSample>& samples, double ms) {
    if (samples.empty()) { return std::nullopt; }
    const auto& first = samples[0];
    const auto& last = samples[samples.size() - 1];
    if (ms <= first.sourceMs) { return first; }
    if (ms >= last.sourceMs) { return last; }
    for (std::size_t i = 1; i < samples.size(); ++i) {
        const auto& b = samples[i];
        if (ms > b.sourceMs) { continue; }
        const auto& a = samples[i - 1];
        const double span = b.sourceMs - a.sourceMs;
        const double t = span > 0 ? (ms - a.sourceMs) / span : 0;
        const auto& nearer = t < 0.5 ? a : b;
        schema::MediaTrackSample out;
        out.sourceMs = ms;
        using Field = std::optional<double> schema::MediaTrackSample::*;
        for (const Field field : {&schema::MediaTrackSample::x, &schema::MediaTrackSample::y, &schema::MediaTrackSample::width,
                                  &schema::MediaTrackSample::height, &schema::MediaTrackSample::rotation,
                                  &schema::MediaTrackSample::confidence}) {
            const auto& av = a.*field;
            const auto& bv = b.*field;
            if (av && bv) {
                out.*field = *av + (*bv - *av) * t;
            } else if (av || bv) {
                out.*field = av ? av : bv;
            }
        }
        out.quad = nearer.quad;
        out.maskAssetId = nearer.maskAssetId;
        return out;
    }
    return last;
}

}  // namespace

void assertNotTimeRemapped(const Clip& clip, const char* op) {
    if (!hasTimeRemap(clip) || isHoldRemap(clip)) { return; }
    throw OpError(std::string(op) +
                  " cannot edit a clip that carries a time remap — the curve is normalized over the clip's "
                  "window, so changing the window would retime every frame. Bake the remap into the media first "
                  "(`bake_time_remap`), or clear `timeRemap` to edit at the clip's rate.");
}

MidiNote cutNoteExpression(MidiNote note, double length) {
    if (!hasExpressionKey(note)) { return note; }
    const auto expression = expressionOf(note);
    setExpression(note, expression ? midiExpressionBefore(*expression, length) : std::nullopt);
    return note;
}

double ticksPerMs(double bpm) { return bpm * 960 / 60000; }

bool hasKey(const Clip& clip, QStringView key) {
    bool typed = false;
    if (key == u"pattern") { typed = clip.pattern().has_value(); }
    else if (key == u"quantize") { typed = clip.quantize().has_value(); }
    else if (key == u"inPointMs") { typed = clip.inPointMs.has_value(); }
    else if (key == u"outPointMs") { typed = clip.outPointMs.has_value(); }
    else if (key == u"notes") { typed = clip.notes.has_value(); }
    else if (key == u"controllers") { typed = clip.controllers.has_value(); }
    else if (key == u"animations") { typed = clip.animations.has_value(); }
    else if (key == u"paramCurves") { typed = clip.paramCurves.has_value(); }
    else if (key == u"caption") { typed = clip.caption().has_value(); }
    else if (key == u"linkId") { typed = clip.linkId().has_value(); }
    else if (key == u"parentId") { typed = clip.parentId().has_value(); }
    else if (key == u"fadeOutMs") { typed = clip.fadeOutMs.has_value(); }
    else if (key == u"fadeOutShape") { typed = clip.fadeOutShape().has_value(); }
    else if (key == u"transpose") { typed = clip.transpose().has_value(); }
    else if (key == u"velocityOffset") { typed = clip.velocityOffset().has_value(); }
    return typed || clip.extras.contains(key);
}

bool isMidi(const Clip& clip) { return clip.mediaTypeOr() == u"midi"; }

bool hasPattern(const Clip& clip) { return clip.pattern().has_value(); }

void removeKey(Clip& clip, QStringView key) {
    if (key == u"inPointMs") { clip.inPointMs.reset(); }
    else if (key == u"outPointMs") { clip.outPointMs.reset(); }
    else if (key == u"notes") { clip.notes.reset(); }
    else if (key == u"controllers") { clip.controllers.reset(); }
    else if (key == u"fadeInMs") { clip.fadeInMs.reset(); }
    else if (key == u"fadeOutMs") { clip.fadeOutMs.reset(); }
    else if (key == u"animations") { clip.animations.reset(); }
    else if (key == u"paramCurves") { clip.paramCurves.reset(); }
    else if (key == u"fadeInShape" && clip.fadeInShape()) { clip.editCold([](auto& c) { c.fadeInShape.reset(); }); }
    else if (key == u"fadeOutShape" && clip.fadeOutShape()) { clip.editCold([](auto& c) { c.fadeOutShape.reset(); }); }
    else if (key == u"transitionIn" && clip.transitionIn()) { clip.editCold([](auto& c) { c.transitionIn.reset(); }); }
    else if (key == u"linkId" && clip.linkId()) { clip.editCold([](auto& c) { c.linkId.reset(); }); }
    else if (key == u"parentId" && clip.parentId()) { clip.editCold([](auto& c) { c.parentId.reset(); }); }
    else if (key == u"loopLengthMs" && clip.loopLengthMs()) { clip.editCold([](auto& c) { c.loopLengthMs.reset(); }); }
    else if (key == u"patternPhaseTicks" && clip.patternPhaseTicks()) { clip.editCold([](auto& c) { c.patternPhaseTicks.reset(); }); }
    else if (key == u"patternRowCycles" && clip.cold().patternRowCycles) { clip.editCold([](auto& c) { c.patternRowCycles.reset(); }); }
    else if (key == u"pattern" && clip.pattern()) { clip.editCold([](auto& c) { c.pattern.reset(); }); }
    else if (key == u"quantize" && clip.quantize()) { clip.editCold([](auto& c) { c.quantize.reset(); }); }
    else if (key == u"transpose" && clip.transpose()) { clip.editCold([](auto& c) { c.transpose.reset(); }); }
    else if (key == u"velocityOffset" && clip.velocityOffset()) { clip.editCold([](auto& c) { c.velocityOffset.reset(); }); }
    else if (key == u"trackBinding" && clip.trackBinding()) { clip.editCold([](auto& c) { c.trackBinding.reset(); }); }
    schema::dropExtrasKey(clip.extras, key.toString());
}

void setLinkId(Clip& clip, const QString& linkId) {
    if (clip.linkId() != linkId) { clip.editCold([&](auto& c) { c.linkId = linkId; }); }
    schema::dropExtrasKey(clip.extras, QStringLiteral("linkId"));
}

void setId(Clip& clip, const QString& id) { clip = clip.withId(id); }

void setLocked(Clip& clip, bool locked) { clip = clip.withLocked(locked); }

void setPatternPhaseTicks(Clip& clip, double ticks) {
    const auto value = truncInt64(ticks);
    if (clip.patternPhaseTicks() != value) { clip.editCold([&](auto& c) { c.patternPhaseTicks = value; }); }
    schema::dropExtrasKey(clip.extras, QStringLiteral("patternPhaseTicks"));
}

Clip bakeRegionQuantize(Clip clip, double bpm, double gridOffsetMs) {
    if (!hasKey(clip, u"quantize")) { return clip; }
    if (hasKey(clip, u"notes")) {
        auto quantized = clip;
        removeKey(quantized, u"transpose");
        removeKey(quantized, u"velocityOffset");
        setNotes(clip, applyToNotes(clip.notes.value_or(schema::List<MidiNote>{}), quantized, bpm, gridOffsetMs));
    }
    removeKey(clip, u"quantize");
    return clip;
}

Clip applyRegionParams(Clip clip, double bpm, double gridOffsetMs) {
    const double strength = clip.quantize() ? clip.quantize()->get().strengthOr(0.0) : 0.0;
    if (clip.transposeOr(0) == 0 && clip.velocityOffsetOr(0) == 0 && strength <= 0) { return clip; }
    if (hasKey(clip, u"notes")) { setNotes(clip, applyToNotes(clip.notes.value_or(schema::List<MidiNote>{}), clip, bpm, gridOffsetMs)); }
    const double transpose = std::floor(double(clip.transposeOr(0)) + 0.5);
    if (std::isfinite(transpose) && transpose != 0 && hasKey(clip, u"controllers")) {
        schema::List<MidiControllerLane> lanes;
        for (const auto& lane : clip.controllers.value_or(schema::List<MidiControllerLane>{})) {
            auto next = lane;
            if (lane.kind == schema::MidiControllerKind::PolyPressure && lane.pitch) {
                next.pitch = roundedClamp(double(*lane.pitch) + transpose, 0, 127);
            }
            lanes = lanes.push_back(std::move(next));
        }
        setControllers(clip, std::move(lanes));
    }
    removeKey(clip, u"transpose");
    removeKey(clip, u"velocityOffset");
    removeKey(clip, u"quantize");
    return clip;
}

std::optional<MidiNoteExpression> midiExpressionBefore(const MidiNoteExpression& expression, double length) {
    MidiNoteExpression result;
    bool any = false;
    for (const auto field : kExpressionFields) {
        const auto& points = expression.*field;
        if (!points) { continue; }
        std::vector<MidiExpressionPoint> kept;
        for (const auto& point : *points) {
            if (double(point.tick) <= length) { kept.push_back(point); }
        }
        if (!kept.empty() && kept.size() < points->size() && double(kept.back().tick) < length) {
            if (const auto value = midiCurveValue(*points, length)) { kept.push_back(expressionPoint(length, *value)); }
        }
        if (!kept.empty()) {
            result.*field = listOf(kept);
            any = true;
        }
    }
    return any ? std::optional<MidiNoteExpression>(result) : std::nullopt;
}

std::pair<schema::List<MidiControllerLane>, schema::List<MidiControllerLane>>
midiSplitControllers(const schema::List<MidiControllerLane>& lanes, double from, double cut, double end) {
    schema::List<MidiControllerLane> left;
    schema::List<MidiControllerLane> right;
    for (const auto& lane : lanes) {
        const auto& points = lane.points;
        const bool step = isStepLane(lane);
        std::deque<MidiControllerPoint> visible;
        bool beforeWindow = false;
        bool afterWindow = false;
        for (const auto& point : points) {
            const double tick = double(point.tick);
            beforeWindow = beforeWindow || tick < from;
            afterWindow = afterWindow || tick >= end;
            if (tick >= from && tick < end) { visible.push_back(point); }
        }
        if (beforeWindow && (visible.empty() || double(visible.front().tick) > from)) {
            if (const auto v = midiCurveValue(points, from, step)) { visible.push_front(controllerPoint(from, *v)); }
        }
        if (!step && afterWindow && !visible.empty() && double(visible.back().tick) < end - 1) {
            if (const auto v = midiCurveValue(points, end - 1)) { visible.push_back(controllerPoint(end - 1, *v)); }
        }
        std::vector<MidiControllerPoint> before;
        std::deque<MidiControllerPoint> after;
        for (const auto& point : visible) {
            if (double(point.tick) < cut) {
                before.push_back(point);
            } else {
                after.push_back(point.withId(newId()).withTick(truncInt64(double(point.tick) - cut)));
            }
        }
        if (!step && !before.empty() && !after.empty() && double(before.back().tick) < cut - 1) {
            if (const auto v = midiCurveValue(points, cut - 1)) { before.push_back(controllerPoint(cut - 1, *v)); }
        }
        if (!before.empty()) {
            left = left.push_back(lane.withPoints(listOf(before)));
            if (after.empty() || after.front().tick > 0) {
                if (const auto v = midiCurveValue(points, cut, step)) { after.push_front(controllerPoint(0, *v)); }
            }
        }
        if (!after.empty()) {
            right = right.push_back(lane.withId(newId()).withPoints(listOf(std::vector<MidiControllerPoint>(after.begin(), after.end()))));
        }
    }
    return {left, right};
}

std::pair<Clip, Clip> splitClip(const Clip& source, double atMs, double bpm, const QString& crossing, double gridOffsetMs) {
    const auto clip = isMidi(source) && !hasKey(source, u"pattern") ? bakeRegionQuantize(source, bpm, gridOffsetMs) : source;
    if (isGroupClip(clip)) { throw OpError("splitClip cannot split a group — split the clips inside it instead"); }
    assertNotTimeRemapped(clip, "splitClip");
    const double startMs = clip.startMsOr();
    const double endMs = clipEndMs(clip);
    if (!std::isfinite(atMs) || atMs <= startMs || atMs >= endMs) { throw OpError("splitClip requires startMs < atMs < startMs + durationMs"); }
    const double duration = clip.durationMsOr();
    const double leftDurationMs = atMs - startMs;
    const double rightDurationMs = endMs - atMs;
    const double rate = sourceRate(clip);
    const double inPointMs = clip.inPointMsOr(0.0);
    const double outPointMs = clip.outPointMsOr(inPointMs + duration * rate);
    const double cutPointMs = inPointMs + leftDurationMs * rate;
    if (!std::isfinite(startMs) || !std::isfinite(endMs) || !std::isfinite(duration) ||
        !std::isfinite(leftDurationMs) || !std::isfinite(rightDurationMs) || !std::isfinite(rate) ||
        !std::isfinite(inPointMs) || !std::isfinite(outPointMs) || !std::isfinite(cutPointMs)) {
        throw OpError("splitClip produced non-finite clip timing");
    }
    const bool hold = isHoldRemap(clip);

    std::optional<std::pair<schema::ClipCaption, schema::ClipCaption>> captions;
    if (clip.caption()) { captions = splitCaption(clip.caption()->get(), leftDurationMs, rightDurationMs); }
    std::optional<std::pair<Animations, Animations>> animations;
    if (clip.animations) {
        // Both halves of a hold show the same source window, so each keeps the whole curve.
        animations = splitAnimations(*clip.animations, leftDurationMs,
                                     {inPointMs, hold ? outPointMs : cutPointMs, hold ? inPointMs : cutPointMs, outPointMs,
                                      leftDurationMs, rightDurationMs});
    }

    Clip left = clip;
    setId(left, newId());
    setClipDurationMs(left, leftDurationMs);
    if (!hold) {
        setClipInPointMs(left, inPointMs);
        setClipOutPointMs(left, cutPointMs);
    }
    removeKey(left, u"fadeOutMs");
    removeKey(left, u"fadeOutShape");
    if (captions) { setClipCaption(left, captions->first); }
    if (animations) { setAnimations(left, animations->first); }
    // `sliceParamCurves` in splitClip.ts keeps the same half millisecond: a key near the cut stays.
    const bool curves = clip.paramCurves && !clip.paramCurves->empty();
    const double cutT = leftDurationMs / duration;
    const double paramTolerance = 0.5 / duration;
    if (curves) { setParamCurves(left, sliceCurves(*clip.paramCurves, 0, cutT, paramTolerance)); }

    Clip right = clip;
    setId(right, newId());
    setClipStartMs(right, atMs);
    setClipDurationMs(right, rightDurationMs);
    if (!hold) {
        setClipInPointMs(right, cutPointMs);
        setClipOutPointMs(right, outPointMs);
    }
    removeKey(right, u"fadeInMs");
    removeKey(right, u"fadeInShape");
    removeKey(right, u"transitionIn");
    if (captions) { setClipCaption(right, captions->second); }
    if (animations) { setAnimations(right, animations->second); }
    if (curves) { setParamCurves(right, sliceCurves(*clip.paramCurves, cutT, 1, paramTolerance)); }

    if (isMidi(clip) && hasPattern(clip)) {
        const double phase = double(clip.patternPhaseTicksOr(0)) + std::floor(inPointMs * ticksPerMs(bpm) + 0.5);
        const bool hadOut = hasKey(clip, u"outPointMs");
        for (auto* half : {&left, &right}) {
            removeKey(*half, u"notes");
            removeKey(*half, u"controllers");
            setClipInPointMs(*half, 0);
            if (hadOut) {
                setClipOutPointMs(*half, half->durationMsOr());
            } else {
                removeKey(*half, u"outPointMs");
            }
        }
        if (phase > 0) {
            setPatternPhaseTicks(left, phase);
        } else {
            removeKey(left, u"patternPhaseTicks");
        }
        setPatternPhaseTicks(right, phase + std::floor(leftDurationMs * ticksPerMs(bpm) + 0.5));
    } else if (isMidi(clip)) {
        const double tpm = ticksPerMs(bpm);
        const double windowStart = std::floor(inPointMs * tpm + 0.5);
        const double windowEnd = std::floor((inPointMs + duration) * tpm + 0.5);
        const double cut = std::floor((inPointMs + leftDurationMs) * tpm + 0.5);
        std::vector<MidiNote> before;
        std::deque<MidiNote> after;
        for (const auto& stored : clip.notes.value_or(schema::List<MidiNote>{})) {
            const double tick = double(stored.startTick);
            if (tick < windowStart || tick >= windowEnd) { continue; }
            if (tick >= cut) {
                after.push_back(stored.withId(newId()).withStartTick(truncInt64(tick - cut)));
                continue;
            }
            auto note = stored;
            const double durationTick = double(note.durationTick);
            const double length = std::min(durationTick, cut - tick);
            const double end = tick + durationTick;
            if (end > cut && crossing == u"split") {
                auto tail = note.withId(newId()).withStartTick(0).withDurationTick(truncInt64(end - cut));
                if (hasExpressionKey(note)) {
                    const auto expression = expressionOf(note);
                    setExpression(tail, expression ? midiExpressionAfter(*expression, cut - tick) : std::nullopt);
                }
                after.push_front(std::move(tail));
            }
            if (length < durationTick && hasExpressionKey(note)) {
                const auto expression = expressionOf(note);
                setExpression(note, expression ? midiExpressionBefore(*expression, length) : std::nullopt);
            }
            before.push_back(note.withDurationTick(truncInt64(length)));
        }
        if (hasKey(clip, u"notes")) {
            setNotes(left, listOf(before));
            setNotes(right, listOf(std::vector<MidiNote>(after.begin(), after.end())));
        }
        if (hasKey(clip, u"controllers")) {
            auto [leftLanes, rightLanes] =
                midiSplitControllers(clip.controllers.value_or(schema::List<MidiControllerLane>{}), windowStart, cut, windowEnd);
            setControllers(left, std::move(leftLanes));
            setControllers(right, std::move(rightLanes));
        }
        setClipInPointMs(right, 0);
        if (hasKey(clip, u"outPointMs")) {
            setClipOutPointMs(right, rightDurationMs);
        } else {
            removeKey(right, u"outPointMs");
        }
    }
    return {left, right};
}

std::vector<Clip> unrollClip(const Clip& source, double bpm, double gridOffsetMs) {
    const auto clip = isMidi(source) && !hasKey(source, u"pattern") ? bakeRegionQuantize(source, bpm, gridOffsetMs) : source;
    const double period = clip.loopLengthMsOr(0.0);
    const double total = clip.durationMsOr();
    const double start = clip.startMsOr();
    if (!std::isfinite(total) || !std::isfinite(period) || !std::isfinite(bpm) || !std::isfinite(start)) {
        throw OpError("unrollClip requires finite clip timing");
    }
    if (period <= 0 || period >= total) { return {clip}; }
    if (total <= SECTION_EPS) {
        throw OpError("unrollClip requires looped clip duration larger than epsilon");
    }
    const double estimatedCopies = std::ceil((total - SECTION_EPS) / period);
    if (!std::isfinite(estimatedCopies) || estimatedCopies > static_cast<double>(kMaxUnrollCopies)) {
        throw OpError("unrollClip copy count exceeds maximum limit");
    }
    const bool pattern = isMidi(clip) && hasPattern(clip);
    const auto rowStates = pattern ? loopPatternStates(clip, bpm) : std::vector<QJsonObject>{};
    std::vector<Clip> copies;
    copies.reserve(static_cast<std::size_t>(std::max(1.0, estimatedCopies)));
    for (std::size_t k = 0; static_cast<double>(k) * period < total - SECTION_EPS; ++k) {
        if (k >= kMaxUnrollCopies) {
            throw OpError("unrollClip copy count exceeds maximum limit");
        }
        const double offset = static_cast<double>(k) * period;
        auto copy = clip;
        removeKey(copy, u"loopLengthMs");
        const double duration = std::min(period, total - offset);
        // Cutting a longer temporary window uses the same MIDI expression and controller boundary rules.
        setClipDurationMs(copy, duration + 1);
        if (pattern) {
            setClipDurationMs(copy, duration);
            setClipInPointMs(copy, 0);
            const double phase = double(clip.patternPhaseTicksOr(0)) + std::max(0.0, std::floor(clip.inPointMsOr(0.0) * bpm * 960 / 60000 + 0.5));
            if (k == 0 && phase > 0) {
                setPatternPhaseTicks(copy, phase);
            } else {
                removeKey(copy, u"patternPhaseTicks");
            }
            if (k < rowStates.size() && !rowStates[k].isEmpty()) {
                copy.editCold([&](auto& c) { c.patternRowCycles = QJsonValue(rowStates[k]); });
                schema::dropExtrasKey(copy.extras, QStringLiteral("patternRowCycles"));
            } else {
                removeKey(copy, u"patternRowCycles");
            }
            if (hasKey(copy, u"outPointMs")) { setClipOutPointMs(copy, duration); }
            removeKey(copy, u"notes");
            removeKey(copy, u"controllers");
        } else {
            copy = splitClip(copy, start + duration, bpm, QStringLiteral("shorten"), gridOffsetMs).first;
        }
        if (hasKey(clip, u"paramCurves")) {
            setParamCurves(copy, sliceCurves(clip.paramCurves.value_or(Curves{}), offset / total, (offset + duration) / total, 0.5 / total));
        }
        if (hasKey(clip, u"animations")) {
            Animations animations;
            for (const auto& original : clip.animations.value_or(Animations{})) {
                auto animation = original;
                const auto role = animation.roleOr();
                if (isSourceAnchoredClipAnimation(animation)) {
                    const double from = clip.inPointMsOr(0.0);
                    animation = sliceSourceClipAnimation(animation, from, from + duration * sourceRate(clip), duration);
                } else if (isKeyframeClipAnimation(animation)) {
                    animation = sliceKeyframeAnimation(animation, offset / total, (offset + duration) / total, duration);
                } else if (role == u"in") {
                    if (offset > 0) { continue; }
                } else if (role == u"out") {
                    if (offset + duration < total - SECTION_EPS) { continue; }
                } else if (role == u"emphasis") {
                    const double delay = std::max(0.0, animation.delayMsOr(0.0));
                    if (delay < offset - SECTION_EPS || (offset + duration < total - SECTION_EPS && delay >= offset + duration)) { continue; }
                    setDelayMs(animation, delay - offset);
                } else {
                    setDelayMs(animation, rebaseLoopDelayMs(animation, offset));
                }
                if (offset > 0) { animation = animation.withId(newId()); }
                animations = animations.push_back(std::move(animation));
            }
            setAnimations(copy, std::move(animations));
        }
        setId(copy, offset == 0 ? clip.idOr() : newId());
        setClipStartMs(copy, start + offset);
        if (offset > 0) {
            setLocked(copy, false);
            for (const auto key : {u"linkId", u"fadeInMs", u"fadeInShape", u"transitionIn"}) { removeKey(copy, key); }
        }
        if (offset + duration >= total - SECTION_EPS) {
            if (hasKey(clip, u"fadeOutMs")) {
                copy.fadeOutMs = clip.fadeOutMs;
                if (!clip.fadeOutMs) { copy.extras.insert(QStringLiteral("fadeOutMs"), clip.extras.value(u"fadeOutMs")); }
            }
            if (hasKey(clip, u"fadeOutShape")) {
                copy.editCold([&](auto& c) { c.fadeOutShape = clip.fadeOutShape(); });
                if (!clip.fadeOutShape()) { copy.extras.insert(QStringLiteral("fadeOutShape"), clip.extras.value(u"fadeOutShape")); }
            }
        }
        copies.push_back(std::move(copy));
    }
    if (copies.empty()) {
        throw OpError("unrollClip produced no clips");
    }
    return copies;
}

schema::MediaTrack sliceMediaTrack(const schema::MediaTrack& track, const Clip& half) {
    const double fromMs = std::max(0.0, half.inPointMsOr(0.0));
    const double toMs = fromMs + half.durationMsOr() * sourceRate(half);
    const auto& samples = track.samples;
    std::vector<schema::MediaTrackSample> kept;
    for (const auto& sample : samples) {
        if (sample.sourceMs >= fromMs && sample.sourceMs <= toMs) { kept.push_back(sample); }
    }
    schema::List<schema::MediaTrackSample> sliced;
    if (!samples.empty()) {
        if (kept.empty() || kept.front().sourceMs > fromMs) {
            if (auto boundary = sampleAt(samples, fromMs)) { sliced = sliced.push_back(boundary->withSourceMs(fromMs)); }
        }
        for (const auto& sample : kept) { sliced = sliced.push_back(sample); }
        if (kept.empty() || kept.back().sourceMs < toMs) {
            if (auto boundary = sampleAt(samples, toMs)) { sliced = sliced.push_back(boundary->withSourceMs(toMs)); }
        }
    }
    return track.withSourceStartMs(fromMs).withSourceEndMs(toMs).withSamples(std::move(sliced)).withId(newId()).withClipId(half.idOr());
}

void splitOwnedMediaTracks(std::vector<schema::MediaTrack>& tracks, const QString& originalId, Clip& left, Clip& right) {
    std::vector<schema::MediaTrack> next;
    const auto originalReframeId = left.reframe() ? left.reframe()->get().trackId.value_or(QString()) : QString();
    const auto rebind = [](Clip& clip, const QString& trackId) {
        auto reframe = clip.reframe()->get();
        reframe.trackId = trackId;
        clip.editCold([&](auto& c) { c.reframe = schema::Box<schema::ClipReframe>(std::move(reframe)); });
    };
    for (const auto& track : tracks) {
        if (track.clipId != originalId) {
            next.push_back(track);
            continue;
        }
        auto leftTrack = sliceMediaTrack(track, left);
        auto rightTrack = sliceMediaTrack(track, right);
        if (!originalReframeId.isEmpty() && track.id == originalReframeId) {
            rebind(left, leftTrack.id);
            rebind(right, rightTrack.id);
        }
        next.push_back(std::move(leftTrack));
        next.push_back(std::move(rightTrack));
    }
    tracks = std::move(next);
}

}  // namespace nt::edit::mclip
