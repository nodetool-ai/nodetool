#include "midi/StepPatternTyped.h"

#include <QCollator>
#include <QLocale>
#include <QRegularExpression>

#include <algorithm>
#include <array>
#include <cmath>
#include <variant>

namespace nt::midi::typed {
namespace {

using namespace Qt::Literals::StringLiterals;

template <class... Fs>
struct Overloaded : Fs... {
    using Fs::operator()...;
};
template <class... Fs>
Overloaded(Fs...) -> Overloaded<Fs...>;

double jsRound(double x) noexcept {
    if (!std::isfinite(x)) return x;
    const double f = std::floor(x);
    const double r = (x - f >= 0.5) ? (f + 1.0) : f;
    return r == 0.0 ? 0.0 : r;
}

int clampInt(double v, int lo, int hi) noexcept {
    if (!std::isfinite(v)) return lo;
    const double r = jsRound(v);
    if (r <= static_cast<double>(lo)) return lo;
    if (r >= static_cast<double>(hi)) return hi;
    return static_cast<int>(r);
}

int floorMod(int a, int m) noexcept { return ((a % m) + m) % m; }

template <class T, class F>
QJsonValue fieldValue(const T& object, F field, QLatin1StringView key, QJsonValue typedValue) {
    return object.has(field) ? typedValue : object.extras.value(key);
}

template <class T>
QJsonValue optionalValue(const std::optional<T>& value, const QJsonObject& extras, QLatin1StringView key) {
    if (!value) return extras.value(key);
    if constexpr (std::is_same_v<T, schema::StepRate>) {
        return schema::toJsonString(*value);
    } else if constexpr (std::is_integral_v<T> && !std::is_same_v<T, bool>) {
        return QJsonValue(static_cast<qint64>(*value));
    } else {
        return QJsonValue(*value);
    }
}

template <class T, class M, class F>
void put(T& object, M T::*member, F field, QLatin1StringView key, M value) {
    object.*member = std::move(value);
    object.setOmitted(field, false);
    schema::dropExtrasKey(object.extras, QString(key));
}

// A JSON insert of a string into an enum field: an unknown string stays in `extras`, as the decoder keeps it.
template <class T, class E, class F>
void putEnum(T& object, E T::*member, F field, QLatin1StringView key, const QString& value,
             std::optional<E> (*parse)(const QString&)) {
    if (const auto parsed = parse(value)) {
        put(object, member, field, key, *parsed);
    } else {
        object.setOmitted(field, true);
        object.extras.insert(QString(key), value);
    }
}

template <class T>
void putOptional(std::optional<T>& member, QJsonObject& extras, QLatin1StringView key, const std::optional<T>& value) {
    member = value;
    extras.remove(QString(key));
}

constexpr std::array<QLatin1StringView, 17> kStepScalarKeys{
    "on"_L1, "velocity"_L1, "gate"_L1, "tie"_L1, "note"_L1, "octave"_L1, "repeat"_L1, "chance"_L1, "offset"_L1,
    "stepRate"_L1, "skip"_L1, "value"_L1, "midiChannel"_L1, "articulation"_L1, "velocityRamp"_L1,
    "velocityCurve"_L1, "distribution"_L1};

// normalizeStep for one key.
void normalizeKey(NormalStep& n, QLatin1StringView key, const QJsonValue& v) {
    const auto num = [&](int lo, int hi, int fallback) { return v.isDouble() ? clampInt(v.toDouble(), lo, hi) : fallback; };
    if (key == "on"_L1) n.on = v.toBool(false);
    else if (key == "velocity"_L1) n.velocity = num(1, 127, 100);
    else if (key == "gate"_L1) n.gate = num(1, 100, 100);
    else if (key == "tie"_L1) n.tie = v.toBool(false);
    else if (key == "note"_L1) n.note = num(-12, 12, 0);
    else if (key == "repeat"_L1) n.repeat = num(1, 16, 1);
    else if (key == "chance"_L1) n.chance = num(0, 100, 100);
    else if (key == "offset"_L1) n.offset = num(-50, 50, 0);
    else if (key == "skip"_L1) n.skip = v.toBool(false);
    else if (key == "articulation"_L1) n.articulation = num(0, 255, 0);
    else if (key == "velocityRamp"_L1) n.velocityRamp = num(-100, 100, 0);
    else if (key == "velocityCurve"_L1) n.velocityCurve = num(-100, 100, 0);
    else if (key == "distribution"_L1) n.distribution = num(-100, 100, 0);
    else if (key == "octave"_L1) n.octave = v.isDouble() ? std::optional<int>(clampInt(v.toDouble(), -2, 8)) : std::nullopt;
    else if (key == "stepRate"_L1) {
        n.stepRate = v.isString() && !v.toString().isEmpty() ? std::optional<QString>(v.toString()) : std::nullopt;
    } else if (key == "value"_L1) {
        n.value = v.isDouble() && std::isfinite(v.toDouble()) ? std::optional<double>(v.toDouble() == 0.0 ? 0.0 : v.toDouble())
                                                              : std::nullopt;
    } else if (key == "midiChannel"_L1) {
        n.midiChannel = v.isDouble() ? std::optional<int>(clampInt(v.toDouble(), 1, 16)) : std::nullopt;
    }
}

StepCondition conditionFrom(const QString& type, const QJsonValue& cycles, const QJsonValue& iteration) {
    StepCondition out;
    if (type == u"recurrence") {
        out.type = type;
        out.cycles = clampInt(cycles.toDouble(2.0), 2, 16);
        out.iteration = clampInt(iteration.toDouble(1.0), 1, out.cycles);
    } else if (type == u"first" || type == u"last") {
        out.type = type;
    }
    return out;
}

StepCondition conditionFrom(const QJsonValue& value) {
    const auto object = value.toObject();
    return conditionFrom(object.value(u"type").toString(), object.value(u"cycles"), object.value(u"iteration"));
}

StepCondition conditionOf(const StepCell& step) {
    if (!step.condition) return conditionFrom(step.extras.value(u"condition"));
    return std::visit(
        Overloaded{
            [](const schema::StepConditionRecurrence& c) {
                using F = schema::StepConditionRecurrence::Field;
                return conditionFrom(c.typeOr(), fieldValue(c, F::Cycles, "cycles"_L1, QJsonValue(static_cast<qint64>(c.cycles))),
                                     fieldValue(c, F::Iteration, "iteration"_L1, QJsonValue(static_cast<qint64>(c.iteration))));
            },
            [](const QJsonValue& c) { return conditionFrom(c); },
            [](const auto& c) { return conditionFrom(c.typeOr(), c.extras.value(u"cycles"), c.extras.value(u"iteration")); },
        },
        step.condition->get());
}

QString modeToField(const QString& mode) {
    if (mode == u"onOff") return QStringLiteral("on");
    if (mode == u"velocity" || mode == u"value" || mode == u"gate" || mode == u"tie" || mode == u"note" ||
        mode == u"octave" || mode == u"repeat" || mode == u"chance" || mode == u"offset" || mode == u"stepRate" ||
        mode == u"skip") {
        return mode;
    }
    return {};
}

int assignmentTypeRank(const StepRowAssignment& a) {
    const auto type = assignmentType(a);
    if (type == u"note" || type == u"kit") return 0;
    if (type == u"melodic" || type == u"degree") return 1;
    if (type == u"automation") {
        const auto kind = targetField(a, "kind"_L1).toString();
        if (kind == u"cc") return 2;
        if (kind == u"pitchBend") return 3;
        if (kind == u"channelPressure") return 4;
        return 5;
    }
    return 6;
}

int degreeIndex(const QString& deg) {
    static const QStringList degrees{"root", "2nd", "3rd", "4th", "5th", "6th", "7th"};
    return std::max(0, static_cast<int>(degrees.indexOf(deg)));
}

int assignmentNoteKey(const StepRowAssignment& a, const InstrumentView& instrument) {
    const auto type = assignmentType(a);
    if (type == u"note" || type == u"melodic") return assignmentField(a, "pitch"_L1).toInt(60);
    if (type == u"kit") return kitPadPitch(assignmentField(a, "pad"_L1).toInt(0), instrument);
    if (type == u"degree") {
        return (assignmentField(a, "octave"_L1).toInt(3) + 2) * 12 + degreeIndex(assignmentField(a, "degree"_L1).toString());
    }
    if (type == u"automation") return targetField(a, "kind"_L1).toString() == u"cc" ? targetField(a, "cc"_L1).toInt(0) : 0;
    return 0;
}

}  // namespace

// ── Instrument ──

namespace {
// An instrument the schema did not decode keeps its JSON in the typed struct.
InstrumentView rawInstrumentView(const QJsonObject& raw) {
    InstrumentView out;
    out.present = !raw.isEmpty();
    out.type = raw.value(u"type").toString();
    out.baseNote = raw.value(u"baseNote");
    out.oneShot = raw.value(u"oneShot").toBool(false);
    for (const auto& pad : raw.value(u"pads").toArray()) out.padNames.append(pad.toObject().value(u"name").toString());
    for (const auto& zone : raw.value(u"zones").toArray()) {
        out.zoneNames.append(zone.toObject().value(u"name").toString());
        out.zoneRootNotes.push_back(zone.toObject().value(u"rootNote"));
    }
    return out;
}
}  // namespace

InstrumentView instrumentView(const schema::TimelineTrack* track) {
    InstrumentView out;
    if (!track || !track->instrument) return track ? rawInstrumentView(track->extras.value(u"instrument").toObject()) : out;
    out.present = true;
    std::visit(Overloaded{
                   [&](const schema::MidiInstrumentDrum& drum) {
                       out.type = drum.typeOr();
                       out.baseNote = fieldValue(drum, schema::MidiInstrumentDrum::Field::BaseNote, "baseNote"_L1,
                                                 QJsonValue(static_cast<qint64>(drum.baseNote)));
                       for (const auto& pad : drum.pads) { out.padNames.append(pad.nameOr()); }
                   },
                   [&](const schema::SamplerMidiInstrument& sampler) {
                       out.type = sampler.typeOr();
                       out.oneShot = sampler.oneShotOr(false);
                       for (const auto& zone : sampler.zones) {
                           out.zoneNames.append(zone.nameOr());
                           out.zoneRootNotes.push_back(fieldValue(zone, schema::SamplerZone::Field::RootNote, "rootNote"_L1,
                                                                  QJsonValue(static_cast<qint64>(zone.rootNote))));
                       }
                   },
                   [&](const QJsonValue& raw) { out = rawInstrumentView(raw.toObject()); },
                   [&](const auto& other) { out.type = other.typeOr(); },
               },
               track->instrument->get());
    return out;
}

int kitPadPitch(int pad, const InstrumentView& instrument) {
    if (instrument.type == u"drum") return clampInt(instrument.baseNote.toDouble(36) + static_cast<double>(pad), 0, 127);
    if (instrument.type == u"sampler" && pad >= 0 && pad < static_cast<int>(instrument.zoneRootNotes.size())) {
        return std::clamp(instrument.zoneRootNotes[static_cast<std::size_t>(pad)].toInt(60), 0, 127);
    }
    return clampInt(36.0 + static_cast<double>(pad), 0, 127);
}

// ── Assignments ──

QJsonValue assignmentField(const StepRowAssignment& a, QLatin1StringView key) {
    return std::visit(
        Overloaded{
            [&](const schema::StepRowAssignmentNote& n) {
                using F = schema::StepRowAssignmentNote::Field;
                if (key == "type"_L1) return fieldValue(n, F::Type, key, n.type);
                if (key == "pitch"_L1) return fieldValue(n, F::Pitch, key, QJsonValue(static_cast<qint64>(n.pitch)));
                return n.extras.value(key);
            },
            [&](const schema::StepRowAssignmentMelodic& n) {
                using F = schema::StepRowAssignmentMelodic::Field;
                if (key == "type"_L1) return fieldValue(n, F::Type, key, n.type);
                if (key == "pitch"_L1) return fieldValue(n, F::Pitch, key, QJsonValue(static_cast<qint64>(n.pitch)));
                return n.extras.value(key);
            },
            [&](const schema::StepRowAssignmentKit& k) {
                using F = schema::StepRowAssignmentKit::Field;
                if (key == "type"_L1) return fieldValue(k, F::Type, key, k.type);
                if (key == "pad"_L1) return fieldValue(k, F::Pad, key, QJsonValue(static_cast<qint64>(k.pad)));
                return k.extras.value(key);
            },
            [&](const schema::StepRowAssignmentDegree& d) {
                using F = schema::StepRowAssignmentDegree::Field;
                if (key == "type"_L1) return fieldValue(d, F::Type, key, d.type);
                if (key == "degree"_L1) return fieldValue(d, F::Degree, key, schema::toJsonString(d.degree));
                if (key == "octave"_L1) return fieldValue(d, F::Octave, key, QJsonValue(static_cast<qint64>(d.octave)));
                return d.extras.value(key);
            },
            [&](const schema::StepRowAssignmentAutomation& au) {
                using F = schema::StepRowAssignmentAutomation::Field;
                if (key == "type"_L1) return fieldValue(au, F::Type, key, au.type);
                return au.extras.value(key);
            },
            [&](const QJsonValue& raw) { return raw.toObject().value(key); },
        },
        a);
}

QString assignmentType(const StepRowAssignment& a) { return assignmentField(a, "type"_L1).toString(); }

QJsonValue targetField(const StepRowAssignment& a, QLatin1StringView key) {
    if (const auto* au = std::get_if<schema::StepRowAssignmentAutomation>(&a)) {
        if (!au->has(schema::StepRowAssignmentAutomation::Field::Target)) return au->extras.value(u"target").toObject().value(key);
        return std::visit(Overloaded{
                              [&](const schema::StepAutomationTargetCc& t) {
                                  using F = schema::StepAutomationTargetCc::Field;
                                  if (key == "kind"_L1) return fieldValue(t, F::Kind, key, t.kind);
                                  if (key == "cc"_L1) return fieldValue(t, F::Cc, key, QJsonValue(static_cast<qint64>(t.cc)));
                                  return t.extras.value(key);
                              },
                              [&](const schema::StepAutomationTargetDevice& t) {
                                  using F = schema::StepAutomationTargetDevice::Field;
                                  if (key == "kind"_L1) return fieldValue(t, F::Kind, key, t.kind);
                                  if (key == "deviceId"_L1) return fieldValue(t, F::DeviceId, key, t.deviceId);
                                  if (key == "param"_L1) return fieldValue(t, F::Param, key, t.param);
                                  return t.extras.value(key);
                              },
                              [&](const QJsonValue& raw) { return raw.toObject().value(key); },
                              [&](const auto& t) { return key == "kind"_L1 ? QJsonValue(t.kindOr()) : t.extras.value(key); },
                          },
                          au->target);
    }
    if (const auto* raw = std::get_if<QJsonValue>(&a)) return raw->toObject().value(u"target").toObject().value(key);
    return std::visit([&](const auto& other) -> QJsonValue {
        if constexpr (std::is_same_v<std::decay_t<decltype(other)>, QJsonValue>) {
            return {};
        } else {
            return other.extras.value(u"target").toObject().value(key);
        }
    }, a);
}

StepRowAssignment noteAssignment(int pitch) {
    schema::StepRowAssignmentNote n;
    n.type = QStringLiteral("note");
    n.pitch = pitch;
    return n;
}

StepRowAssignment melodicAssignment(int pitch) {
    schema::StepRowAssignmentMelodic n;
    n.type = QStringLiteral("melodic");
    n.pitch = pitch;
    return n;
}

StepRowAssignment melodicFrom(const StepRowAssignment& a) {
    schema::StepRowAssignmentMelodic n;
    n.type = QStringLiteral("melodic");
    const auto pitch = assignmentField(a, "pitch"_L1);
    if (pitch.isDouble() && pitch.toDouble() == static_cast<double>(pitch.toInteger())) {
        n.pitch = pitch.toInteger();
    } else {
        n.setOmitted(schema::StepRowAssignmentMelodic::Field::Pitch, true);
        if (!pitch.isUndefined()) n.extras.insert(QStringLiteral("pitch"), pitch);
    }
    return n;
}

StepRowAssignment retypedMelodic(const StepRowAssignment& a) {
    if (const auto* note = std::get_if<schema::StepRowAssignmentNote>(&a)) {
        schema::StepRowAssignmentMelodic m;
        m.type = QStringLiteral("melodic");
        m.pitch = note->pitch;
        m.extras = note->extras;
        m.omittedFields_ = note->omittedFields_;
        m.setOmitted(schema::StepRowAssignmentMelodic::Field::Type, false);
        return m;
    }
    if (const auto* raw = std::get_if<QJsonValue>(&a)) {
        auto object = raw->toObject();
        object.insert(QStringLiteral("type"), QStringLiteral("melodic"));
        return QJsonValue(object);
    }
    return a;
}

StepRowAssignment kitAssignment(int pad) {
    schema::StepRowAssignmentKit k;
    k.type = QStringLiteral("kit");
    k.pad = pad;
    return k;
}

StepRowAssignment degreeAssignment(const QString& degree, int octave) {
    schema::StepRowAssignmentDegree d;
    d.type = QStringLiteral("degree");
    d.octave = octave;
    putEnum(d, &schema::StepRowAssignmentDegree::degree, schema::StepRowAssignmentDegree::Field::Degree, "degree"_L1, degree,
            &schema::fromJsonString_StepDegree);
    return d;
}

StepRowAssignment automationAssignment(const QString& kind, std::optional<int> cc, const QString& deviceId, const QString& param) {
    schema::StepRowAssignmentAutomation a;
    a.type = QStringLiteral("automation");
    if (kind == u"cc") {
        schema::StepAutomationTargetCc t;
        t.kind = kind;
        t.cc = cc.value_or(0);
        a.target = t;
    } else if (kind == u"pitchBend") {
        schema::StepAutomationTargetPitchBend t;
        t.kind = kind;
        a.target = t;
    } else if (kind == u"channelPressure") {
        schema::StepAutomationTargetChannelPressure t;
        t.kind = kind;
        a.target = t;
    } else {
        schema::StepAutomationTargetDevice t;
        t.kind = kind;
        t.deviceId = deviceId;
        t.param = param;
        a.target = t;
    }
    return a;
}

StepRowAssignment withAssignmentInt(const StepRowAssignment& a, QLatin1StringView key, int value) {
    return std::visit(
        Overloaded{
            [&](const schema::StepRowAssignmentNote& n) -> StepRowAssignment {
                return key == "pitch"_L1 ? n.withPitch(value) : [&] { auto c = n; c.extras.insert(QString(key), value); return c; }();
            },
            [&](const schema::StepRowAssignmentMelodic& n) -> StepRowAssignment {
                return key == "pitch"_L1 ? n.withPitch(value) : [&] { auto c = n; c.extras.insert(QString(key), value); return c; }();
            },
            [&](const schema::StepRowAssignmentKit& k) -> StepRowAssignment {
                return key == "pad"_L1 ? k.withPad(value) : [&] { auto c = k; c.extras.insert(QString(key), value); return c; }();
            },
            [&](const schema::StepRowAssignmentDegree& d) -> StepRowAssignment {
                return key == "octave"_L1 ? d.withOctave(value) : [&] { auto c = d; c.extras.insert(QString(key), value); return c; }();
            },
            [&](const QJsonValue& raw) -> StepRowAssignment {
                auto object = raw.toObject();
                object.insert(QString(key), value);
                return QJsonValue(object);
            },
            [&](const auto& other) -> StepRowAssignment {
                auto c = other;
                c.extras.insert(QString(key), value);
                return c;
            },
        },
        a);
}

bool isNoteRow(const StepRow& row) { return assignmentType(row.assignment) != u"automation"; }

// ── Steps ──

QJsonValue stepValue(const StepCell& s, QLatin1StringView key) {
    if (key == "on"_L1) return optionalValue(s.on, s.extras, key);
    if (key == "velocity"_L1) return optionalValue(s.velocity, s.extras, key);
    if (key == "gate"_L1) return optionalValue(s.gate, s.extras, key);
    if (key == "tie"_L1) return optionalValue(s.tie, s.extras, key);
    if (key == "note"_L1) return optionalValue(s.note, s.extras, key);
    if (key == "octave"_L1) return optionalValue(s.octave, s.extras, key);
    if (key == "repeat"_L1) return optionalValue(s.repeat, s.extras, key);
    if (key == "chance"_L1) return optionalValue(s.chance, s.extras, key);
    if (key == "offset"_L1) return optionalValue(s.offset, s.extras, key);
    if (key == "stepRate"_L1) return optionalValue(s.stepRate, s.extras, key);
    if (key == "skip"_L1) return optionalValue(s.skip, s.extras, key);
    if (key == "value"_L1) return optionalValue(s.value, s.extras, key);
    if (key == "midiChannel"_L1) return optionalValue(s.midiChannel, s.extras, key);
    if (key == "articulation"_L1) return optionalValue(s.articulation, s.extras, key);
    if (key == "velocityRamp"_L1) return optionalValue(s.velocityRamp, s.extras, key);
    if (key == "velocityCurve"_L1) return optionalValue(s.velocityCurve, s.extras, key);
    if (key == "distribution"_L1) return optionalValue(s.distribution, s.extras, key);
    return s.extras.value(key);
}

bool stepHas(const StepCell& s, QLatin1StringView key) {
    if (key == "condition"_L1) return s.condition.has_value() || s.extras.contains(key);
    return !stepValue(s, key).isUndefined();
}

NormalStep normalizeStep(const StepCell& step) {
    NormalStep n;
    for (const auto key : kStepScalarKeys) normalizeKey(n, key, stepValue(step, key));
    n.condition = conditionOf(step);
    return n;
}

StepCell patchedStep(const StepCell& step, const QJsonObject& patch) {
    NormalStep n;
    for (const auto key : kStepScalarKeys) {
        const auto it = patch.constFind(key);
        normalizeKey(n, key, it == patch.constEnd() ? stepValue(step, key) : (it->isNull() ? QJsonValue(QJsonValue::Undefined) : *it));
    }
    const auto cond = patch.constFind("condition"_L1);
    n.condition = cond == patch.constEnd() ? conditionOf(step) : conditionFrom(*cond);
    return compactStep(n);
}

StepCell compactStep(const NormalStep& n) {
    StepCell out;
    if (n.on) out.on = true;
    if (n.velocity != 100) out.velocity = n.velocity;
    if (n.gate != 100) out.gate = n.gate;
    if (n.tie) out.tie = true;
    if (n.note != 0) out.note = n.note;
    if (n.octave) out.octave = *n.octave;
    if (n.repeat != 1) out.repeat = n.repeat;
    if (n.chance != 100) out.chance = n.chance;
    if (n.offset != 0) out.offset = n.offset;
    if (n.stepRate) {
        if (const auto rate = schema::fromJsonString_StepRate(*n.stepRate)) out.stepRate = *rate;
        else out.extras.insert(QStringLiteral("stepRate"), *n.stepRate);
    }
    if (n.skip) out.skip = true;
    if (n.value) out.value = *n.value;
    if (n.condition.type == u"recurrence") {
        schema::StepConditionRecurrence c;
        c.type = n.condition.type;
        c.cycles = n.condition.cycles;
        c.iteration = n.condition.iteration;
        out.condition = schema::Box<schema::StepCondition>(schema::StepCondition(c));
    } else if (n.condition.type == u"first") {
        schema::StepConditionFirst c;
        c.type = n.condition.type;
        out.condition = schema::Box<schema::StepCondition>(schema::StepCondition(c));
    } else if (n.condition.type == u"last") {
        schema::StepConditionLast c;
        c.type = n.condition.type;
        out.condition = schema::Box<schema::StepCondition>(schema::StepCondition(c));
    }
    if (n.midiChannel) out.midiChannel = *n.midiChannel;
    if (n.articulation != 0) out.articulation = n.articulation;
    if (n.velocityRamp != 0) out.velocityRamp = n.velocityRamp;
    if (n.velocityCurve != 0) out.velocityCurve = n.velocityCurve;
    if (n.distribution != 0) out.distribution = n.distribution;
    return out;
}

// ── Row and pattern fields ──

QJsonValue rowValue(const StepRow& r, QLatin1StringView key) {
    using F = StepRow::Field;
    if (key == "id"_L1) return fieldValue(r, F::Id, key, r.id);
    if (key == "mute"_L1) return fieldValue(r, F::Mute, key, r.mute);
    if (key == "solo"_L1) return fieldValue(r, F::Solo, key, r.solo);
    if (key == "lengthSteps"_L1) return fieldValue(r, F::LengthSteps, key, QJsonValue(static_cast<qint64>(r.lengthSteps)));
    if (key == "loopStart"_L1) return fieldValue(r, F::LoopStart, key, QJsonValue(static_cast<qint64>(r.loopStart)));
    if (key == "loopEnd"_L1) return fieldValue(r, F::LoopEnd, key, QJsonValue(static_cast<qint64>(r.loopEnd)));
    if (key == "stepRate"_L1) return fieldValue(r, F::StepRate, key, schema::toJsonString(r.stepRate));
    if (key == "playback"_L1) return fieldValue(r, F::Playback, key, schema::toJsonString(r.playback));
    if (key == "midiChannel"_L1) return fieldValue(r, F::MidiChannel, key, QJsonValue(static_cast<qint64>(r.midiChannel)));
    if (key == "automationMode"_L1) return fieldValue(r, F::AutomationMode, key, schema::toJsonString(r.automationMode));
    if (key == "name"_L1) return r.name ? QJsonValue(*r.name) : r.extras.value(key);
    if (key == "color"_L1) return r.color ? QJsonValue(*r.color) : r.extras.value(key);
    if (key == "subrowsExpanded"_L1) return r.subrowsExpanded ? QJsonValue(*r.subrowsExpanded) : r.extras.value(key);
    if (key == "subrows"_L1) return r.has(F::Subrows) ? QJsonValue(QJsonArray::fromStringList(rowSubrows(r))) : r.extras.value(key);
    return r.extras.value(key);
}

QStringList rowSubrows(const StepRow& r) {
    if (!r.has(StepRow::Field::Subrows)) {
        QStringList out;
        for (const auto& v : r.extras.value(u"subrows").toArray()) out.append(v.toString());
        return out;
    }
    QStringList out;
    for (const auto mode : r.subrows) out.append(schema::toJsonString(mode));
    return out;
}

QJsonValue patternValue(const StepPattern& p, QLatin1StringView key) {
    using F = StepPattern::Field;
    const auto i64 = [](std::int64_t v) { return QJsonValue(static_cast<qint64>(v)); };
    if (key == "version"_L1) return fieldValue(p, F::Version, key, i64(p.version));
    if (key == "seed"_L1) return fieldValue(p, F::Seed, key, i64(p.seed));
    if (key == "lengthSteps"_L1) return fieldValue(p, F::LengthSteps, key, i64(p.lengthSteps));
    if (key == "stepRate"_L1) return fieldValue(p, F::StepRate, key, schema::toJsonString(p.stepRate));
    if (key == "playback"_L1) return fieldValue(p, F::Playback, key, schema::toJsonString(p.playback));
    if (key == "legato"_L1) return fieldValue(p, F::Legato, key, p.legato);
    if (key == "swing"_L1) return fieldValue(p, F::Swing, key, i64(p.swing));
    if (key == "swingDivision"_L1) return fieldValue(p, F::SwingDivision, key, schema::toJsonString(p.swingDivision));
    if (key == "pitchSource"_L1) return fieldValue(p, F::PitchSource, key, schema::toJsonString(p.pitchSource));
    if (key == "scale"_L1) return fieldValue(p, F::Scale, key, schema::toJsonString(p.scale));
    if (key == "noTranspose"_L1) return fieldValue(p, F::NoTranspose, key, p.noTranspose);
    if (key == "scaleQuantize"_L1) return fieldValue(p, F::ScaleQuantize, key, p.scaleQuantize);
    if (key == "midiChannel"_L1) return fieldValue(p, F::MidiChannel, key, i64(p.midiChannel));
    if (key == "automationMode"_L1) return fieldValue(p, F::AutomationMode, key, schema::toJsonString(p.automationMode));
    if (key == "mono"_L1) return fieldValue(p, F::Mono, key, p.mono);
    if (key == "name"_L1) return fieldValue(p, F::Name, key, p.name);
    if (key == "rowSort"_L1) return p.rowSort ? QJsonValue(schema::toJsonString(*p.rowSort)) : p.extras.value(key);
    return p.extras.value(key);
}

void setRowId(StepRow& row, const QString& id) { put(row, &StepRow::id, StepRow::Field::Id, "id"_L1, id); }

void setRowAssignment(StepRow& row, StepRowAssignment assignment) {
    put(row, &StepRow::assignment, StepRow::Field::Assignment, "assignment"_L1, std::move(assignment));
}

void setRowInt(StepRow& row, QLatin1StringView key, int value) {
    using F = StepRow::Field;
    if (key == "lengthSteps"_L1) put(row, &StepRow::lengthSteps, F::LengthSteps, key, std::int64_t{value});
    else if (key == "loopStart"_L1) put(row, &StepRow::loopStart, F::LoopStart, key, std::int64_t{value});
    else if (key == "loopEnd"_L1) put(row, &StepRow::loopEnd, F::LoopEnd, key, std::int64_t{value});
    else if (key == "midiChannel"_L1) put(row, &StepRow::midiChannel, F::MidiChannel, key, std::int64_t{value});
}

void setRowString(StepRow& row, QLatin1StringView key, const QString& value) {
    using F = StepRow::Field;
    if (key == "stepRate"_L1) putEnum(row, &StepRow::stepRate, F::StepRate, key, value, &schema::fromJsonString_StepRate);
    else if (key == "playback"_L1) putEnum(row, &StepRow::playback, F::Playback, key, value, &schema::fromJsonString_StepPlaybackMode);
    else if (key == "automationMode"_L1) {
        putEnum(row, &StepRow::automationMode, F::AutomationMode, key, value, &schema::fromJsonString_StepAutomationMode);
    }
}

void setRowBool(StepRow& row, QLatin1StringView key, bool value) {
    using F = StepRow::Field;
    if (key == "mute"_L1) put(row, &StepRow::mute, F::Mute, key, value);
    else if (key == "solo"_L1) put(row, &StepRow::solo, F::Solo, key, value);
    else if (key == "subrowsExpanded"_L1) putOptional(row.subrowsExpanded, row.extras, key, std::optional<bool>(value));
}

void setRowSubrows(StepRow& row, const QStringList& modes) {
    std::vector<schema::StepEditMode> parsed;
    for (const auto& mode : modes) {
        const auto value = schema::fromJsonString_StepEditMode(mode);
        if (!value) {
            row.setOmitted(StepRow::Field::Subrows, true);
            row.subrows.clear();
            row.extras.insert(QStringLiteral("subrows"), QJsonArray::fromStringList(modes));
            return;
        }
        parsed.push_back(*value);
    }
    put(row, &StepRow::subrows, StepRow::Field::Subrows, "subrows"_L1, std::move(parsed));
}

void setRowName(StepRow& row, const std::optional<QString>& name) { putOptional(row.name, row.extras, "name"_L1, name); }
void setRowColor(StepRow& row, const std::optional<QString>& color) { putOptional(row.color, row.extras, "color"_L1, color); }
void setRowSteps(StepRow& row, schema::List<StepCell> steps) {
    put(row, &StepRow::steps, StepRow::Field::Steps, "steps"_L1, std::move(steps));
}

void setPatternInt(StepPattern& p, QLatin1StringView key, std::int64_t value) {
    using F = StepPattern::Field;
    if (key == "lengthSteps"_L1) put(p, &StepPattern::lengthSteps, F::LengthSteps, key, value);
    else if (key == "swing"_L1) put(p, &StepPattern::swing, F::Swing, key, value);
    else if (key == "midiChannel"_L1) put(p, &StepPattern::midiChannel, F::MidiChannel, key, value);
    else if (key == "seed"_L1) put(p, &StepPattern::seed, F::Seed, key, value);
    else if (key == "version"_L1) put(p, &StepPattern::version, F::Version, key, value);
}

void setPatternString(StepPattern& p, QLatin1StringView key, const QString& value) {
    using F = StepPattern::Field;
    if (key == "stepRate"_L1) putEnum(p, &StepPattern::stepRate, F::StepRate, key, value, &schema::fromJsonString_StepRate);
    else if (key == "playback"_L1) putEnum(p, &StepPattern::playback, F::Playback, key, value, &schema::fromJsonString_StepPlaybackMode);
    else if (key == "swingDivision"_L1) {
        putEnum(p, &StepPattern::swingDivision, F::SwingDivision, key, value, &schema::fromJsonString_StepSwingDivision);
    } else if (key == "pitchSource"_L1) {
        putEnum(p, &StepPattern::pitchSource, F::PitchSource, key, value, &schema::fromJsonString_StepPitchSource);
    } else if (key == "scale"_L1) putEnum(p, &StepPattern::scale, F::Scale, key, value, &schema::fromJsonString_StepScaleId);
    else if (key == "automationMode"_L1) {
        putEnum(p, &StepPattern::automationMode, F::AutomationMode, key, value, &schema::fromJsonString_StepAutomationMode);
    } else if (key == "name"_L1) put(p, &StepPattern::name, F::Name, key, value);
}

void setPatternBool(StepPattern& p, QLatin1StringView key, bool value) {
    using F = StepPattern::Field;
    if (key == "legato"_L1) put(p, &StepPattern::legato, F::Legato, key, value);
    else if (key == "mono"_L1) put(p, &StepPattern::mono, F::Mono, key, value);
    else if (key == "scaleQuantize"_L1) put(p, &StepPattern::scaleQuantize, F::ScaleQuantize, key, value);
    else if (key == "noTranspose"_L1) put(p, &StepPattern::noTranspose, F::NoTranspose, key, value);
}

void setPatternRowSort(StepPattern& p, const std::optional<QString>& rowSort) {
    p.extras.remove(QStringLiteral("rowSort"));
    if (!rowSort) {
        p.rowSort.reset();
        return;
    }
    if (const auto parsed = schema::fromJsonString_StepRowSort(*rowSort)) {
        p.rowSort = *parsed;
    } else {
        p.rowSort.reset();
        p.extras.insert(QStringLiteral("rowSort"), *rowSort);
    }
}

void setPatternKeyValue(StepPattern& p, const std::optional<nt::midi::StepKey>& key) {
    p.extras.remove(QStringLiteral("key"));
    if (!key) {
        p.key.reset();
        return;
    }
    schema::StepKey k;
    k.tonic = key->tonic;
    putEnum(k, &schema::StepKey::mode, schema::StepKey::Field::Mode, "mode"_L1, QString::fromStdString(key->mode),
            &schema::fromJsonString_StepKeyMode);
    p.key = schema::Box<schema::StepKey>(std::move(k));
}

void setPatternRows(StepPattern& p, schema::List<StepRow> rows) {
    put(p, &StepPattern::rows, StepPattern::Field::Rows, "rows"_L1, std::move(rows));
}

nt::midi::StepKey patternKey(const StepPattern& p) {
    if (!p.key) return resolveStepKey(p.extras.value(u"key"));
    const auto& k = p.key->get();
    using F = schema::StepKey::Field;
    QJsonObject scalars;
    if (const auto tonic = fieldValue(k, F::Tonic, "tonic"_L1, QJsonValue(static_cast<qint64>(k.tonic))); !tonic.isUndefined()) {
        scalars.insert(QStringLiteral("tonic"), tonic);
    }
    if (const auto mode = fieldValue(k, F::Mode, "mode"_L1, schema::toJsonString(k.mode)); !mode.isUndefined()) {
        scalars.insert(QStringLiteral("mode"), mode);
    }
    return resolveStepKey(scalars);
}

QString patternRowSort(const StepPattern& p) { return patternValue(p, "rowSort"_L1).toString(); }

// ── normalizeRow, normalizePattern ──

QStringList defaultSubrows(const QString& type) {
    if (type == u"melodic") return {QStringLiteral("note"), QStringLiteral("octave")};
    if (type == u"degree") return {QStringLiteral("velocity"), QStringLiteral("octave")};
    if (type == u"automation") return {QStringLiteral("value")};
    return {QStringLiteral("velocity"), QStringLiteral("gate")};
}

RowDefaults rowDefaults(const StepPattern& p) {
    RowDefaults d;
    d.lengthSteps = patternValue(p, "lengthSteps"_L1).toDouble(16.0);
    d.stepRate = patternValue(p, "stepRate"_L1).toString(QStringLiteral("1/16"));
    d.playback = patternValue(p, "playback"_L1).toString(QStringLiteral("forward"));
    d.midiChannel = patternValue(p, "midiChannel"_L1).toDouble(1);
    d.automationMode = patternValue(p, "automationMode"_L1).toString(QStringLiteral("latch"));
    return d;
}

StepRow normalizeRow(const StepRow& partial, const RowDefaults& d) {
    const int maxLen = clampInt(d.lengthSteps, 1, kStepPatternMaxSteps);
    const auto len = rowValue(partial, "lengthSteps"_L1);
    const int lengthSteps = clampInt(len.isDouble() ? len.toDouble() : maxLen, 1, maxLen);
    const auto end = rowValue(partial, "loopEnd"_L1);
    const int loopEnd = clampInt(end.isDouble() ? end.toDouble() : lengthSteps, 1, lengthSteps);
    const auto start = rowValue(partial, "loopStart"_L1);
    const int loopStart = clampInt(start.isDouble() ? start.toDouble() : 0.0, 0, loopEnd - 1);

    QStringList subrows;
    if (rowValue(partial, "subrows"_L1).isArray()) {
        for (const auto& s : rowSubrows(partial)) {
            if (!subrows.contains(s)) subrows.append(s);
        }
    } else {
        subrows = defaultSubrows(assignmentType(partial.assignment));
    }
    std::vector<StepCell> cells;
    cells.reserve(static_cast<std::size_t>(lengthSteps));
    for (int i = 0; i < lengthSteps; ++i) {
        cells.push_back(static_cast<std::size_t>(i) < partial.steps.size() ? compactStep(partial.steps[static_cast<std::size_t>(i)]) : StepCell{});
    }
    StepRow row;
    row.id = rowValue(partial, "id"_L1).toString();
    row.assignment = partial.has(StepRow::Field::Assignment) ? partial.assignment : StepRowAssignment(QJsonValue(QJsonObject{}));
    row.mute = rowValue(partial, "mute"_L1).toBool(false);
    row.solo = rowValue(partial, "solo"_L1).toBool(false);
    row.lengthSteps = lengthSteps;
    row.loopStart = loopStart;
    row.loopEnd = loopEnd;
    const auto rate = rowValue(partial, "stepRate"_L1);
    setRowString(row, "stepRate"_L1, rate.isString() ? rate.toString() : d.stepRate);
    const auto playback = rowValue(partial, "playback"_L1);
    setRowString(row, "playback"_L1, playback.isString() ? playback.toString() : d.playback);
    const auto channel = rowValue(partial, "midiChannel"_L1);
    row.midiChannel = clampInt(channel.isDouble() ? channel.toDouble() : d.midiChannel, 1, 16);
    const auto mode = rowValue(partial, "automationMode"_L1);
    setRowString(row, "automationMode"_L1, mode.isString() ? mode.toString() : d.automationMode);
    setRowSubrows(row, subrows);
    row.steps = schema::List<StepCell>(cells.begin(), cells.end());
    if (const auto name = rowValue(partial, "name"_L1); name.isString()) row.name = name.toString();
    if (const auto color = rowValue(partial, "color"_L1); color.isString()) row.color = color.toString();
    if (const auto expanded = rowValue(partial, "subrowsExpanded"_L1); expanded.isBool()) row.subrowsExpanded = expanded.toBool();
    return row;
}

StepPattern normalizePattern(const StepPattern& partial) {
    const auto len = patternValue(partial, "lengthSteps"_L1);
    const int lengthSteps = clampInt(len.isDouble() ? len.toDouble() : 16.0, 1, kStepPatternMaxSteps);
    const auto str = [&](QLatin1StringView key, const QString& fallback) {
        const auto v = patternValue(partial, key);
        return v.isString() ? v.toString() : fallback;
    };
    const QString stepRate = str("stepRate"_L1, QStringLiteral("1/16"));
    const QString playback = str("playback"_L1, QStringLiteral("forward"));
    const auto channel = patternValue(partial, "midiChannel"_L1);
    const int midiChannel = clampInt(channel.isDouble() ? channel.toDouble() : 1.0, 1, 16);
    const QString automationMode = str("automationMode"_L1, QStringLiteral("latch"));
    const auto seedValue = patternValue(partial, "seed"_L1);
    std::uint32_t seed = 1u;
    if (seedValue.isDouble() && std::isfinite(seedValue.toDouble())) {
        const double modular = std::fmod(std::trunc(seedValue.toDouble()), 4294967296.0);
        seed = static_cast<std::uint32_t>(modular < 0 ? modular + 4294967296.0 : modular);
    }
    const RowDefaults defaults{static_cast<double>(lengthSteps), stepRate, playback, static_cast<double>(midiChannel), automationMode};
    std::vector<StepRow> rows;
    const std::size_t count = std::min<std::size_t>(partial.rows.size(), kStepPatternMaxRows);
    for (std::size_t i = 0; i < count; ++i) rows.push_back(normalizeRow(partial.rows[i], defaults));

    StepPattern out;
    out.version = 1;
    out.seed = seed;
    out.lengthSteps = lengthSteps;
    setPatternString(out, "stepRate"_L1, stepRate);
    setPatternString(out, "playback"_L1, playback);
    out.legato = patternValue(partial, "legato"_L1).toBool(false);
    out.swing = clampInt(patternValue(partial, "swing"_L1).toDouble(0.0), 0, 100);
    setPatternString(out, "swingDivision"_L1, str("swingDivision"_L1, QStringLiteral("1/16")));
    setPatternString(out, "pitchSource"_L1, str("pitchSource"_L1, QStringLiteral("off")));
    setPatternString(out, "scale"_L1, str("scale"_L1, QStringLiteral("chromatic")));
    out.noTranspose = patternValue(partial, "noTranspose"_L1).toBool(false);
    out.scaleQuantize = patternValue(partial, "scaleQuantize"_L1).toBool(false);
    out.midiChannel = midiChannel;
    setPatternString(out, "automationMode"_L1, automationMode);
    out.mono = patternValue(partial, "mono"_L1).toBool(false);
    out.name = str("name"_L1, QStringLiteral("Pattern"));
    out.rows = schema::List<StepRow>(rows.begin(), rows.end());
    if (partial.key || partial.extras.value(u"key").isObject()) setPatternKeyValue(out, patternKey(partial));
    if (const auto rs = patternValue(partial, "rowSort"_L1); rs.isString()) {
        static const QStringList valid{"typeAsc", "typeDesc", "typeAndNoteAsc", "typeAndNoteDesc", "typeAndNameAsc",
                                       "typeAndNameDesc", "typeAndKitPadAsc", "typeAndKitPadDesc"};
        if (valid.contains(rs.toString())) setPatternRowSort(out, rs.toString());
    }
    return out;
}

// ── Pattern-level mutations ──

StepRow resizeRowLength(const StepRow& row, int newLength) {
    const int nextLen = clampInt(newLength, 1, kStepPatternMaxSteps);
    const auto& oldSteps = row.steps;
    const int oldLen = static_cast<int>(oldSteps.size());
    std::vector<StepCell> steps;
    steps.reserve(static_cast<std::size_t>(nextLen));
    for (int i = 0; i < nextLen; ++i) steps.push_back(oldLen > 0 ? oldSteps[static_cast<std::size_t>(i % oldLen)] : StepCell{});
    const int curLen = rowValue(row, "lengthSteps"_L1).toInt(oldLen);
    const int curLoopEnd = rowValue(row, "loopEnd"_L1).toInt(curLen);
    const int loopEnd = (curLoopEnd == curLen) ? nextLen : std::min(curLoopEnd, nextLen);
    const int loopStart = std::min(rowValue(row, "loopStart"_L1).toInt(0), loopEnd - 1);
    auto out = row;
    setRowInt(out, "lengthSteps"_L1, nextLen);
    setRowInt(out, "loopStart"_L1, loopStart);
    setRowInt(out, "loopEnd"_L1, loopEnd);
    setRowSteps(out, schema::List<StepCell>(steps.begin(), steps.end()));
    return out;
}

StepPattern resizePatternLength(const StepPattern& p, int newLength) {
    const int nextLen = clampInt(newLength, 1, kStepPatternMaxSteps);
    const int oldLen = patternValue(p, "lengthSteps"_L1).toInt(16);
    auto rows = p.rows;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const auto& row = rows[i];
        const int rLen = rowValue(row, "lengthSteps"_L1).toInt(oldLen);
        if (rLen == oldLen || rLen > nextLen) rows = rows.set(i, resizeRowLength(row, nextLen));
    }
    auto out = p;
    setPatternInt(out, "lengthSteps"_L1, nextLen);
    setPatternRows(out, std::move(rows));
    return out;
}

namespace {
template <class Fn>
StepPattern withEveryRow(const StepPattern& p, Fn&& fn) {
    auto rows = p.rows;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        auto row = rows[i];
        fn(row);
        rows = rows.set(i, std::move(row));
    }
    auto out = p;
    setPatternRows(out, std::move(rows));
    return out;
}
}  // namespace

StepPattern setPatternStepRate(const StepPattern& p, const QString& stepRate) {
    auto out = withEveryRow(p, [&](StepRow& row) { setRowString(row, "stepRate"_L1, stepRate); });
    setPatternString(out, "stepRate"_L1, stepRate);
    return out;
}

StepPattern setPatternPlayback(const StepPattern& p, const QString& playback) {
    auto out = withEveryRow(p, [&](StepRow& row) { setRowString(row, "playback"_L1, playback); });
    setPatternString(out, "playback"_L1, playback);
    return out;
}

StepPattern setPatternMidiChannel(const StepPattern& p, int midiChannel) {
    const int ch = clampInt(midiChannel, 1, 16);
    auto out = withEveryRow(p, [&](StepRow& row) { setRowInt(row, "midiChannel"_L1, ch); });
    setPatternInt(out, "midiChannel"_L1, ch);
    return out;
}

StepPattern setPatternAutomationMode(const StepPattern& p, const QString& automationMode) {
    auto out = withEveryRow(p, [&](StepRow& row) { setRowString(row, "automationMode"_L1, automationMode); });
    setPatternString(out, "automationMode"_L1, automationMode);
    return out;
}

StepPattern setPatternLoop(const StepPattern& p, std::optional<int> loopStart0, std::optional<int> loopEndExcl) {
    return withEveryRow(p, [&](StepRow& row) {
        const int rLen = rowValue(row, "lengthSteps"_L1).toInt(16);
        const int nextEnd = loopEndExcl ? clampInt(*loopEndExcl, 1, rLen) : rowValue(row, "loopEnd"_L1).toInt(rLen);
        const int nextStart = loopStart0 ? clampInt(*loopStart0, 0, nextEnd - 1)
                                         : std::min(rowValue(row, "loopStart"_L1).toInt(0), nextEnd - 1);
        setRowInt(row, "loopStart"_L1, nextStart);
        setRowInt(row, "loopEnd"_L1, nextEnd);
    });
}

StepPattern setPatternKey(const StepPattern& p, const QJsonObject& nextKey) {
    const auto oldK = patternKey(p);
    const auto newK = resolveStepKey(nextKey);
    auto out = p;
    setPatternKeyValue(out, newK);
    if (patternValue(p, "noTranspose"_L1).toBool(false) || oldK.tonic == newK.tonic) return out;
    const int delta = shortestTonicDelta(oldK.tonic, newK.tonic);
    auto rows = p.rows;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        auto row = rows[i];
        const auto type = assignmentType(row.assignment);
        if (type != u"note" && type != u"melodic") continue;
        const int oldPitch = assignmentField(row.assignment, "pitch"_L1).toInt(60);
        const int octWrap = static_cast<int>(std::floor(static_cast<double>(floorMod(oldPitch, 12) + delta) / 12.0));
        setRowAssignment(row, withAssignmentInt(row.assignment, "pitch"_L1, clampInt(oldPitch + delta, 0, 127)));
        if (octWrap != 0) {
            auto steps = row.steps;
            for (std::size_t s = 0; s < steps.size(); ++s) {
                const auto octave = stepValue(steps[s], "octave"_L1);
                if (!octave.isDouble()) continue;
                steps = steps.set(s, patchedStep(steps[s], {{QStringLiteral("octave"), clampInt(octave.toInt() + octWrap, -2, 8)}}));
            }
            setRowSteps(row, std::move(steps));
        }
        rows = rows.set(i, std::move(row));
    }
    setPatternRows(out, std::move(rows));
    return out;
}

StepRow setStepValue(const StepRow& row, int stepIndex, const QJsonObject& values, bool keepOff, QString* error) {
    if (error) error->clear();
    const int count = static_cast<int>(row.steps.size());
    if (stepIndex < 0 || stepIndex >= count) {
        if (error) *error = QStringLiteral("Step %1 is outside row length 1..%2.").arg(stepIndex + 1).arg(count);
        return row;
    }
    auto out = row;
    if (assignmentType(row.assignment) == u"note" && (values.contains(u"note") || values.contains(u"octave"))) {
        setRowAssignment(out, retypedMelodic(row.assignment));
    }
    const auto& current = row.steps[static_cast<std::size_t>(stepIndex)];
    static constexpr std::array<QLatin1StringView, 14> kActivationKeys{
        "velocity"_L1, "gate"_L1, "note"_L1, "octave"_L1, "repeat"_L1, "chance"_L1, "offset"_L1,
        "value"_L1, "condition"_L1, "midiChannel"_L1, "articulation"_L1, "velocityRamp"_L1, "velocityCurve"_L1, "distribution"_L1};
    const bool setsValue = std::ranges::any_of(kActivationKeys, [&](QLatin1StringView k) { return values.contains(k); });
    auto patch = values;
    if (setsValue && !values.contains(u"on") && !keepOff && !stepValue(current, "on"_L1).toBool(false)) {
        patch.insert(QStringLiteral("on"), true);
    }
    setRowSteps(out, row.steps.set(static_cast<std::size_t>(stepIndex), patchedStep(current, patch)));
    return out;
}

StepPattern applyMonoAtSteps(const StepPattern& p, const QString& activeRowId, const std::vector<int>& stepIndices) {
    if (!patternValue(p, "mono"_L1).toBool(false) || stepIndices.empty()) return p;
    bool activeIsNote = false;
    for (const auto& r : p.rows) {
        if (rowValue(r, "id"_L1).toString() == activeRowId) {
            activeIsNote = isNoteRow(r);
            break;
        }
    }
    if (!activeIsNote) return p;
    const QSet<int> idx(stepIndices.begin(), stepIndices.end());
    auto rows = p.rows;
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const auto& r = rows[i];
        if (rowValue(r, "id"_L1).toString() == activeRowId || !isNoteRow(r)) continue;
        auto steps = r.steps;
        bool changed = false;
        for (std::size_t s = 0; s < steps.size(); ++s) {
            if (!idx.contains(static_cast<int>(s)) || !stepValue(steps[s], "on"_L1).toBool(false)) continue;
            steps = steps.set(s, patchedStep(steps[s], {{QStringLiteral("on"), false}}));
            changed = true;
        }
        if (changed) {
            auto next = r;
            setRowSteps(next, std::move(steps));
            rows = rows.set(i, std::move(next));
        }
    }
    auto out = p;
    setPatternRows(out, std::move(rows));
    return out;
}

StepRow clearRowSteps(const StepRow& row, const std::optional<std::vector<int>>& indices, const QString& mode) {
    QSet<int> target;
    if (indices) target = QSet<int>(indices->begin(), indices->end());
    const QString field = mode.isEmpty() ? QString{} : modeToField(mode);
    auto steps = row.steps;
    for (std::size_t i = 0; i < steps.size(); ++i) {
        if (indices && !target.contains(static_cast<int>(i))) continue;
        if (mode.isEmpty()) {
            steps = steps.set(i, StepCell{});
        } else if (!field.isEmpty()) {
            steps = steps.set(i, patchedStep(steps[i], {{field, QJsonValue::Null}}));
        }
    }
    auto out = row;
    setRowSteps(out, std::move(steps));
    return out;
}

StepPattern applyPatternRowSort(const StepPattern& p, const InstrumentView& instrument) {
    const auto rs = patternRowSort(p);
    QString by;
    bool desc = false;
    if (rs == u"typeAsc") { by = QStringLiteral("type"); }
    else if (rs == u"typeDesc") { by = QStringLiteral("type"); desc = true; }
    else if (rs == u"typeAndNoteAsc") { by = QStringLiteral("typeAndNote"); }
    else if (rs == u"typeAndNoteDesc") { by = QStringLiteral("typeAndNote"); desc = true; }
    else if (rs == u"typeAndNameAsc") { by = QStringLiteral("typeAndName"); }
    else if (rs == u"typeAndNameDesc") { by = QStringLiteral("typeAndName"); desc = true; }
    else if (rs == u"typeAndKitPadAsc") { by = QStringLiteral("typeAndKitPad"); }
    else if (rs == u"typeAndKitPadDesc") { by = QStringLiteral("typeAndKitPad"); desc = true; }
    else return p;
    const int dir = desc ? -1 : 1;
    std::vector<StepRow> rows(p.rows.begin(), p.rows.end());
    // Pinned like sortNotes, so the order does not follow the host locale.
    const QCollator collator(QLocale(QLocale::English, QLocale::UnitedStates));
    std::stable_sort(rows.begin(), rows.end(), [&](const StepRow& a, const StepRow& b) {
        const int typeCmp = assignmentTypeRank(a.assignment) - assignmentTypeRank(b.assignment);
        if (typeCmp != 0) return typeCmp * dir < 0;
        if (by == u"typeAndNote") {
            const int noteCmp = assignmentNoteKey(a.assignment, instrument) - assignmentNoteKey(b.assignment, instrument);
            if (noteCmp != 0) return noteCmp * dir < 0;
        } else if (by == u"typeAndName") {
            const int nameCmp = collator.compare(rowLabel(a, instrument), rowLabel(b, instrument));
            if (nameCmp != 0) return nameCmp * dir < 0;
        } else if (by == u"typeAndKitPad") {
            const auto pad = [&](const StepRowAssignment& x) {
                return assignmentType(x) == u"kit" ? assignmentField(x, "pad"_L1).toInt(0) : assignmentNoteKey(x, instrument);
            };
            const int padA = pad(a.assignment);
            const int padB = pad(b.assignment);
            if (padA != padB) return (padA - padB) * dir < 0;
        }
        return false;
    });
    auto out = p;
    setPatternRows(out, schema::List<StepRow>(rows.begin(), rows.end()));
    return out;
}

StepRow rotateRowSteps(const StepRow& row, double by, const QString& mode) {
    const auto& steps = row.steps;
    const int n = static_cast<int>(steps.size());
    if (n <= 1 || !std::isfinite(by)) return row;
    // fmod is exact, so a huge `by` reduces like TS `Math.trunc(by) % n`.
    const int shift = floorMod(static_cast<int>(std::fmod(std::trunc(by), static_cast<double>(n))), n);
    if (shift == 0) return row;
    std::vector<StepCell> next;
    next.reserve(static_cast<std::size_t>(n));
    if (mode.isEmpty()) {
        for (int i = 0; i < n; ++i) next.push_back(steps[static_cast<std::size_t>(floorMod(i - shift, n))]);
    } else {
        const QString field = modeToField(mode);
        if (field.isEmpty()) return row;
        const QByteArray latin = field.toLatin1();
        const QLatin1StringView key(latin);
        for (int i = 0; i < n; ++i) {
            const auto& cur = steps[static_cast<std::size_t>(i)];
            const auto value = stepValue(steps[static_cast<std::size_t>(floorMod(i - shift, n))], key);
            next.push_back(patchedStep(cur, {{field, value.isUndefined() ? QJsonValue(QJsonValue::Null) : value}}));
        }
    }
    auto out = row;
    setRowSteps(out, schema::List<StepCell>(next.begin(), next.end()));
    return out;
}

StepRow nudgeRowValues(const StepRow& row, const QString& mode, double delta, const InstrumentView& instrument) {
    const auto type = assignmentType(row.assignment);
    const auto kind = targetField(row.assignment, "kind"_L1).toString();
    const bool isDeviceValue = mode == u"value" && type == u"automation" && kind == u"device";
    if (!std::isfinite(delta) || delta == 0) return row;
    const int d = static_cast<int>(std::trunc(std::clamp(delta, -1e9, 1e9)));
    if (!isDeviceValue && d == 0) return row;
    auto out = row;
    if (mode == u"loop") {
        const int lengthSteps = rowValue(row, "lengthSteps"_L1).toInt(static_cast<int>(row.steps.size()));
        const int loopStart = rowValue(row, "loopStart"_L1).toInt(0);
        setRowInt(out, "loopEnd"_L1, clampInt(rowValue(row, "loopEnd"_L1).toInt(lengthSteps) + d, loopStart + 1, lengthSteps));
        return out;
    }
    std::vector<StepCell> next;
    next.reserve(row.steps.size());
    for (std::size_t i = 0; i < row.steps.size(); ++i) {
        const auto& s = row.steps[i];
        const auto n = normalizeStep(s);
        QJsonObject patch;
        if (mode == u"onOff") patch.insert(QStringLiteral("on"), d > 0);
        else if (mode == u"tie") patch.insert(QStringLiteral("tie"), d > 0 && i > 0);
        else if (mode == u"skip") patch.insert(QStringLiteral("skip"), d > 0);
        else if (mode == u"velocity") patch.insert(QStringLiteral("velocity"), clampInt(n.velocity + d, 1, 127));
        else if (mode == u"gate") patch.insert(QStringLiteral("gate"), clampInt(n.gate + d, 1, 100));
        else if (mode == u"note") patch.insert(QStringLiteral("note"), clampInt(n.note + d, -12, 12));
        else if (mode == u"octave") {
            int cur = 3;
            if (n.octave) cur = *n.octave;
            else if (type == u"degree") cur = assignmentField(row.assignment, "octave"_L1).toInt(3);
            else if (type == u"kit") cur = static_cast<int>(std::floor(kitPadPitch(assignmentField(row.assignment, "pad"_L1).toInt(0), instrument) / 12.0)) - 2;
            else if (type == u"note" || type == u"melodic") cur = static_cast<int>(std::floor(assignmentField(row.assignment, "pitch"_L1).toInt(60) / 12.0)) - 2;
            patch.insert(QStringLiteral("octave"), clampInt(cur + d, -2, 8));
        } else if (mode == u"repeat") patch.insert(QStringLiteral("repeat"), clampInt(n.repeat + d, 1, 16));
        else if (mode == u"chance") patch.insert(QStringLiteral("chance"), clampInt(n.chance + d, 0, 100));
        else if (mode == u"offset") patch.insert(QStringLiteral("offset"), clampInt(n.offset + d, -50, 50));
        else if (mode == u"stepRate") {
            const auto rate = n.stepRate ? *n.stepRate : rowValue(row, "stepRate"_L1).toString();
            patch.insert(QStringLiteral("stepRate"), QString::fromUtf8(nudgeStepRate(rate.toStdString(), d)));
        } else if (mode == u"value") {
            const double cur = n.value.value_or(0);
            if (isDeviceValue) {
                patch.insert(QStringLiteral("value"), cur + delta);
            } else {
                const bool bend = type == u"automation" && kind == u"pitchBend";
                patch.insert(QStringLiteral("value"), clampInt(cur + d, bend ? -8192 : 0, bend ? 8191 : 127));
            }
        }
        next.push_back(patchedStep(s, patch));
    }
    setRowSteps(out, schema::List<StepCell>(next.begin(), next.end()));
    if ((mode == u"note" || mode == u"octave") && type == u"note") setRowAssignment(out, melodicFrom(row.assignment));
    return out;
}

StepRow tieRowSteps(const StepRow& row, int fromIdx, int toIdx, bool tie) {
    auto steps = row.steps;
    const int lo = std::max(0, std::min(fromIdx, toIdx));
    const int hi = std::min(static_cast<int>(steps.size()) - 1, std::max(fromIdx, toIdx));
    if (lo > hi) return row;
    const auto at = [](int i) { return static_cast<std::size_t>(i); };
    if (tie) {
        if (!stepValue(steps[at(lo)], "on"_L1).toBool(false)) {
            steps = steps.set(at(lo), patchedStep(steps[at(lo)], {{QStringLiteral("on"), true}, {QStringLiteral("tie"), false}}));
        }
        for (int i = lo + 1; i <= hi; ++i) steps = steps.set(at(i), patchedStep(steps[at(i)], {{QStringLiteral("tie"), true}}));
    } else {
        for (int i = lo; i <= hi; ++i) steps = steps.set(at(i), patchedStep(steps[at(i)], {{QStringLiteral("tie"), false}}));
    }
    auto out = row;
    setRowSteps(out, std::move(steps));
    return out;
}

StepPattern randomizePatternSteps(const StepPattern& p, const QString& mode, const std::optional<QSet<QString>>& rowIds,
                                  const std::optional<std::vector<int>>& stepIndices, std::uint32_t seed, double density) {
    const int dens = clampInt(density, 0, 100);
    QSet<int> targetSteps;
    if (stepIndices) targetSteps = QSet<int>(stepIndices->begin(), stepIndices->end());
    const bool mono = patternValue(p, "mono"_L1).toBool(false);
    QSet<int> monoOccupied;
    if (mode == u"onOff" && mono) {
        for (const auto& r : p.rows) {
            if (rowIds && !rowIds->contains(rowValue(r, "id"_L1).toString()) && isNoteRow(r)) {
                for (std::size_t i = 0; i < r.steps.size(); ++i) {
                    if (stepValue(r.steps[i], "on"_L1).toBool(false)) monoOccupied.insert(static_cast<int>(i));
                }
            }
        }
    }
    auto rows = p.rows;
    for (std::size_t ri = 0; ri < rows.size(); ++ri) {
        auto row = rows[ri];
        const QString rowId = rowValue(row, "id"_L1).toString();
        if (rowIds && !rowIds->contains(rowId)) continue;
        const std::uint32_t rk = rowKeyHash(rowId.toStdString());
        const auto type = assignmentType(row.assignment);
        const auto kind = targetField(row.assignment, "kind"_L1).toString();
        std::optional<std::pair<double, double>> devRange;
        if (mode == u"value" && type == u"automation" && kind == u"device") {
            std::vector<double> vals;
            for (const auto& s : row.steps) {
                const auto v = stepValue(s, "value"_L1);
                if (v.isDouble() && std::isfinite(v.toDouble())) vals.push_back(v.toDouble());
            }
            if (vals.size() >= 2) {
                const double lo = *std::min_element(vals.begin(), vals.end());
                const double hi = *std::max_element(vals.begin(), vals.end());
                devRange = hi > lo ? std::pair{lo, hi} : (lo > 1 ? std::pair{0.0, lo * 2} : std::pair{0.0, 1.0});
            } else if (vals.size() == 1) {
                devRange = vals[0] > 1 ? std::pair{0.0, vals[0] * 2} : std::pair{0.0, 1.0};
            } else {
                devRange = std::pair{0.0, 1.0};
            }
        }
        auto steps = row.steps;
        for (std::size_t si = 0; si < steps.size(); ++si) {
            const int i = static_cast<int>(si);
            if (stepIndices && !targetSteps.contains(i)) continue;
            const double u = stepHash(seed, rk, static_cast<std::uint32_t>(i), 0);
            QJsonObject patch;
            if (mode == u"onOff") {
                bool on = u * 100 < dens;
                if (on && mono && isNoteRow(row)) {
                    if (monoOccupied.contains(i)) on = false;
                    else monoOccupied.insert(i);
                }
                patch.insert(QStringLiteral("on"), on);
            } else if (mode == u"velocity") patch.insert(QStringLiteral("velocity"), clampInt(1 + u * 126, 1, 127));
            else if (mode == u"gate") patch.insert(QStringLiteral("gate"), clampInt(10 + u * 90, 1, 100));
            else if (mode == u"tie") patch.insert(QStringLiteral("tie"), i > 0 && u < 0.35);
            else if (mode == u"note") patch.insert(QStringLiteral("note"), clampInt(-12 + u * 24, -12, 12));
            else if (mode == u"octave") patch.insert(QStringLiteral("octave"), clampInt(1 + u * 4, -2, 8));
            else if (mode == u"repeat") patch.insert(QStringLiteral("repeat"), clampInt(1 + u * 3, 1, 16));
            else if (mode == u"chance") patch.insert(QStringLiteral("chance"), clampInt(u * 100, 0, 100));
            else if (mode == u"offset") patch.insert(QStringLiteral("offset"), clampInt(-50 + u * 100, -50, 50));
            else if (mode == u"stepRate") {
                static const std::array<const char*, 4> choices{"1/8", "1/16", "1/32", "16T"};
                patch.insert(QStringLiteral("stepRate"), QString::fromLatin1(choices[static_cast<std::size_t>(std::floor(u * 4))]));
            } else if (mode == u"skip") patch.insert(QStringLiteral("skip"), u < 0.25);
            else if (mode == u"value") {
                if (devRange) patch.insert(QStringLiteral("value"), jsToFixed(devRange->first + u * (devRange->second - devRange->first), 4));
                else if (type == u"automation" && kind == u"pitchBend") patch.insert(QStringLiteral("value"), clampInt(-8192 + u * 16383, -8192, 8191));
                else patch.insert(QStringLiteral("value"), clampInt(u * 127, 0, 127));
            } else {
                continue;
            }
            steps = steps.set(si, patchedStep(steps[si], patch));
        }
        if ((mode == u"note" || mode == u"octave") && type == u"note") setRowAssignment(row, melodicFrom(row.assignment));
        setRowSteps(row, std::move(steps));
        rows = rows.set(ri, std::move(row));
    }
    auto out = p;
    setPatternRows(out, std::move(rows));
    return out;
}

StepRow transposeRowSteps(const StepRow& row, double semitones, const std::optional<std::vector<int>>& indices,
                          const InstrumentView& instrument) {
    const auto type = assignmentType(row.assignment);
    if (type == u"automation" || semitones == 0 || !std::isfinite(semitones)) return row;
    const int semi = static_cast<int>(std::trunc(std::clamp(semitones, -1e6, 1e6)));
    if (semi == 0) return row;
    if (!indices) {
        if (type == u"note" || type == u"melodic") {
            const int oldPitch = assignmentField(row.assignment, "pitch"_L1).toInt();
            const int nextPitch = std::clamp(oldPitch + semi, 0, 127);
            const int octWrap = static_cast<int>(std::floor((floorMod(oldPitch, 12) + (nextPitch - oldPitch)) / 12.0));
            auto out = row;
            setRowAssignment(out, withAssignmentInt(row.assignment, "pitch"_L1, nextPitch));
            if (octWrap != 0) {
                auto steps = row.steps;
                for (std::size_t s = 0; s < steps.size(); ++s) {
                    const auto octave = stepValue(steps[s], "octave"_L1);
                    if (octave.isUndefined()) continue;
                    steps = steps.set(s, patchedStep(steps[s], {{QStringLiteral("octave"), std::clamp(octave.toInt() + octWrap, -2, 8)}}));
                }
                setRowSteps(out, std::move(steps));
            }
            return out;
        }
        if (type == u"degree") {
            auto out = row;
            setRowAssignment(out, withAssignmentInt(row.assignment, "octave"_L1,
                                                    std::clamp(assignmentField(row.assignment, "octave"_L1).toInt(3) + semi / 12, -2, 8)));
            return out;
        }
        if (type == u"kit") {
            std::vector<int> target;
            for (std::size_t i = 0; i < row.steps.size(); ++i) {
                const auto& s = row.steps[i];
                if (stepValue(s, "on"_L1).toBool(false) || stepHas(s, "note"_L1) || stepHas(s, "octave"_L1)) target.push_back(static_cast<int>(i));
            }
            return target.empty() ? row : transposeRowSteps(row, semi, target, instrument);
        }
        return row;
    }
    auto next = row;
    for (const int idx : *indices) {
        const auto& cur = next.steps[static_cast<std::size_t>(idx)];
        const auto nextType = assignmentType(next.assignment);
        int baseOct = 3;
        if (stepHas(cur, "octave"_L1)) baseOct = stepValue(cur, "octave"_L1).toInt();
        else if (nextType == u"degree") baseOct = assignmentField(next.assignment, "octave"_L1).toInt(3);
        else if (nextType == u"kit") baseOct = static_cast<int>(std::floor(kitPadPitch(assignmentField(next.assignment, "pad"_L1).toInt(), instrument) / 12.0)) - 2;
        else if (nextType == u"note" || nextType == u"melodic") baseOct = static_cast<int>(std::floor(assignmentField(next.assignment, "pitch"_L1).toInt() / 12.0)) - 2;
        int noteVal = stepValue(cur, "note"_L1).toInt(0) + semi;
        std::optional<int> octaveVal;
        if (stepHas(cur, "octave"_L1)) octaveVal = stepValue(cur, "octave"_L1).toInt();
        if (noteVal > 12 || noteVal < -12) {
            const int octShift = noteVal / 12;
            noteVal -= octShift * 12;
            octaveVal = std::clamp(baseOct + octShift, -2, 8);
        }
        QJsonObject values{{QStringLiteral("note"), std::clamp(noteVal, -12, 12)}};
        if (octaveVal) values.insert(QStringLiteral("octave"), *octaveVal);
        next = setStepValue(next, idx, values, !stepValue(cur, "on"_L1).toBool(false), nullptr);
    }
    return next;
}

StepPattern stripPatternSteps(const StepPattern& p) {
    return withEveryRow(p, [](StepRow& row) {
        const int len = rowValue(row, "lengthSteps"_L1).toInt(16);
        std::vector<StepCell> empty(static_cast<std::size_t>(std::max(0, len)));
        setRowSteps(row, schema::List<StepCell>(empty.begin(), empty.end()));
    });
}

// ── Labels and text ──

QString rowLabel(const StepRow& row, const InstrumentView& instrument) {
    const auto explicitName = rowValue(row, "name"_L1).toString();
    if (!explicitName.trimmed().isEmpty()) return explicitName;
    const auto& a = row.assignment;
    const auto type = assignmentType(a);
    const auto& instType = instrument.type;
    if (type == u"kit") {
        const int pad = assignmentField(a, "pad"_L1).toInt(0);
        if (instType == u"drum") {
            if (pad >= 0 && pad < instrument.padNames.size() && !instrument.padNames.at(pad).isEmpty()) return instrument.padNames.at(pad);
            return QStringLiteral("Pad %1").arg(pad + 1);
        }
        if (instType == u"sampler") {
            if (pad >= 0 && pad < instrument.zoneNames.size() && !instrument.zoneNames.at(pad).isEmpty()) return instrument.zoneNames.at(pad);
            return QStringLiteral("Pad %1").arg(pad + 1);
        }
        if (const char* gm = gmDrumLaneName(36 + pad)) return QString::fromLatin1(gm);
        return QStringLiteral("Pad %1").arg(pad + 1);
    }
    if (type == u"note") {
        const int pitch = assignmentField(a, "pitch"_L1).toInt(60);
        if (instType == u"drum" || (instType == u"sampler" && instrument.oneShot)) {
            if (const char* gm = gmDrumLaneName(pitch)) return QString::fromLatin1(gm);
        }
        return stepNoteName(pitch);
    }
    if (type == u"melodic") return stepNoteName(assignmentField(a, "pitch"_L1).toInt(60));
    if (type == u"degree") {
        const auto deg = assignmentField(a, "degree"_L1).toString();
        return QStringLiteral("%1 : %2").arg(deg == u"root" ? QStringLiteral("Root") : deg).arg(assignmentField(a, "octave"_L1).toInt(3));
    }
    if (type == u"automation") {
        const auto kind = targetField(a, "kind"_L1).toString();
        if (kind == u"cc") return QStringLiteral("CC %1").arg(targetField(a, "cc"_L1).toInt(0));
        if (kind == u"pitchBend") return QStringLiteral("Pitch Bend");
        if (kind == u"channelPressure") return QStringLiteral("Channel Pressure");
        return targetField(a, "param"_L1).toString();
    }
    return QStringLiteral("Row");
}

QString patternToText(const StepPattern& p, const InstrumentView& instrument) {
    const auto patRate = patternValue(p, "stepRate"_L1).toString(QStringLiteral("1/16"));
    QStringList lines;
    for (const auto& row : p.rows) {
        const auto rowRate = rowValue(row, "stepRate"_L1).toString(patRate);
        const QString ratePart = rowRate != patRate ? QStringLiteral(" | %1").arg(rowRate) : QString{};
        QString chars;
        chars.reserve(static_cast<qsizetype>(row.steps.size()));
        for (const auto& st : row.steps) {
            if (stepValue(st, "skip"_L1).toBool(false)) chars.append(u'_');
            else if (stepValue(st, "tie"_L1).toBool(false)) chars.append(u'-');
            else if (!stepValue(st, "on"_L1).toBool(false)) chars.append(u'.');
            else {
                const int vel = stepValue(st, "velocity"_L1).toInt(100);
                chars.append(vel >= 120 ? u'X' : (vel <= 60 ? u'o' : u'x'));
            }
        }
        QStringList groups;
        for (qsizetype i = 0; i < chars.size(); i += 4) groups.append(chars.mid(i, 4));
        lines.append(QStringLiteral("%1%2: %3").arg(rowLabel(row, instrument), ratePart, groups.join(u' ')));
    }
    return lines.join(u'\n');
}

QString patternSummary(const StepPattern& p) {
    return QStringLiteral("%1 rows x %2 @%3")
        .arg(p.rows.size())
        .arg(patternValue(p, "lengthSteps"_L1).toInt(16))
        .arg(patternValue(p, "stepRate"_L1).toString(QStringLiteral("1/16")));
}

InferredAssignment assignmentFromRowName(const QString& name, const InstrumentView& instrument) {
    const QString trimmed = name.trimmed();
    const QString lower = trimmed.toLower();
    if (instrument.type == u"drum") {
        for (qsizetype i = 0; i < instrument.padNames.size(); ++i) {
            if (instrument.padNames.at(i).toLower() == lower) return {kitAssignment(static_cast<int>(i)), std::nullopt};
        }
    } else if (instrument.type == u"sampler") {
        for (qsizetype i = 0; i < instrument.zoneNames.size() && i < 16; ++i) {
            if (instrument.zoneNames.at(i).toLower() == lower) return {kitAssignment(static_cast<int>(i)), std::nullopt};
        }
    }
    static const QRegularExpression ccRe(QStringLiteral("^cc\\s*(\\d+)$"), QRegularExpression::CaseInsensitiveOption);
    if (const auto m = ccRe.match(trimmed); m.hasMatch()) {
        const int cc = m.captured(1).toInt();
        if (cc >= 0 && cc <= 127) return {automationAssignment(QStringLiteral("cc"), cc), std::nullopt};
    }
    if (lower == u"pitch bend" || lower == u"pitchbend") return {automationAssignment(QStringLiteral("pitchBend")), std::nullopt};
    if (lower == u"channel pressure" || lower == u"channelpressure") {
        return {automationAssignment(QStringLiteral("channelPressure")), std::nullopt};
    }
    static const QRegularExpression degRe(QStringLiteral("^(root|2nd|3rd|4th|5th|6th|7th)\\s*:\\s*(-?\\d+)$"),
                                          QRegularExpression::CaseInsensitiveOption);
    if (const auto m = degRe.match(trimmed); m.hasMatch()) {
        return {degreeAssignment(m.captured(1).toLower(), clampInt(m.captured(2).toInt(), -2, 8)), std::nullopt};
    }
    const auto drumPad = [&](int pitch) -> std::optional<int> {
        if (instrument.type != u"drum") return std::nullopt;
        const int idx = pitch - instrument.baseNote.toInt(36);
        return idx >= 0 && idx < instrument.padNames.size() ? std::optional<int>(idx) : std::nullopt;
    };
    for (const auto& [pitch, laneName] : gmDrumLanes()) {
        if (lower == laneName.toLower()) {
            if (const auto pad = drumPad(pitch)) return {kitAssignment(*pad), std::nullopt};
            return {noteAssignment(pitch), laneName};
        }
    }
    if (const auto aliasPitch = drumAliasPitch(lower)) {
        if (const auto pad = drumPad(*aliasPitch)) return {kitAssignment(*pad), std::nullopt};
        return {noteAssignment(*aliasPitch), trimmed};
    }
    if (const auto notePitch = parseStepNoteName(trimmed)) return {noteAssignment(*notePitch), std::nullopt};
    return {noteAssignment(60), trimmed};
}

StepRowAssignment advanceAssignment(const StepRowAssignment& a, const InstrumentView& instrument) {
    const auto type = assignmentType(a);
    if (type == u"note") return noteAssignment(std::min(127, assignmentField(a, "pitch"_L1).toInt() + 1));
    if (type == u"melodic") return melodicAssignment(std::min(127, assignmentField(a, "pitch"_L1).toInt() + 1));
    if (type == u"kit") {
        int maxPad = 15;
        if (instrument.type == u"drum") maxPad = std::max(0, static_cast<int>(instrument.padNames.size()) - 1);
        else if (instrument.type == u"sampler") maxPad = std::max(0, std::min(15, static_cast<int>(instrument.zoneNames.size()) - 1));
        return kitAssignment(std::min(maxPad, assignmentField(a, "pad"_L1).toInt() + 1));
    }
    if (type == u"degree") {
        static const QStringList degrees{"root", "2nd", "3rd", "4th", "5th", "6th", "7th"};
        const auto idx = degrees.indexOf(assignmentField(a, "degree"_L1).toString());
        const auto nextIdx = (idx + 1) % degrees.size();
        const int octave = assignmentField(a, "octave"_L1).toInt(3);
        return degreeAssignment(degrees.at(nextIdx), nextIdx == 0 ? std::min(8, octave + 1) : octave);
    }
    if (type == u"automation" && targetField(a, "kind"_L1).toString() == u"cc") {
        return automationAssignment(QStringLiteral("cc"), std::min(127, targetField(a, "cc"_L1).toInt() + 1));
    }
    return a;
}

std::optional<std::vector<TextLine>> parseTextLines(const QString& text, QString* error) {
    QString err;
    const auto lines = parsePatternTextLines(text, &err);
    if (!err.isEmpty()) {
        if (error) *error = err;
        return std::nullopt;
    }
    std::vector<TextLine> out;
    out.reserve(lines.size());
    for (const auto& line : lines) {
        // The parsed step objects are the text payload, not document data.
        std::vector<StepCell> steps;
        for (const auto& v : line.steps) steps.push_back(patchedStep(StepCell{}, v.toObject()));
        out.push_back(TextLine{line.name, line.stepRate, schema::List<StepCell>(steps.begin(), steps.end())});
    }
    return out;
}

std::optional<StepPattern> patternFromText(const QString& text, const QString& name, const QJsonValue& seed, const QString& stepRate,
                                           const InstrumentView& instrument, QString* error) {
    QString err;
    const auto lines = parseTextLines(text, &err);
    if (!lines) {
        if (error) *error = err;
        return std::nullopt;
    }
    int lengthSteps = 16;
    if (!lines->empty()) {
        int maxSteps = 1;
        for (const auto& l : *lines) maxSteps = std::max(maxSteps, static_cast<int>(l.steps.size()));
        lengthSteps = clampInt(maxSteps, 1, kStepPatternMaxSteps);
    }
    const RowDefaults defaults{static_cast<double>(lengthSteps), stepRate, QStringLiteral("forward"), 1, QStringLiteral("latch")};
    std::vector<StepRow> rows;
    for (std::size_t i = 0; i < lines->size(); ++i) {
        const auto& line = (*lines)[i];
        const auto inferred = assignmentFromRowName(line.name, instrument);
        StepRow partial;
        partial.omittedFields_.set();
        setRowId(partial, QStringLiteral("row_%1").arg(i + 1));
        setRowAssignment(partial, inferred.assignment);
        setRowInt(partial, "lengthSteps"_L1, static_cast<int>(line.steps.size()));
        setRowInt(partial, "loopStart"_L1, 0);
        setRowInt(partial, "loopEnd"_L1, static_cast<int>(line.steps.size()));
        setRowString(partial, "stepRate"_L1, line.stepRate.value_or(stepRate));
        setRowSteps(partial, line.steps);
        if (inferred.customName) setRowName(partial, inferred.customName);
        rows.push_back(normalizeRow(partial, defaults));
    }
    StepPattern pat;
    pat.omittedFields_.set();
    setPatternString(pat, "name"_L1, name);
    std::uint32_t s = 1u;
    if (seed.isDouble() && std::isfinite(seed.toDouble())) {
        const double modular = std::fmod(std::trunc(seed.toDouble()), 4294967296.0);
        s = static_cast<std::uint32_t>(modular < 0 ? modular + 4294967296.0 : modular);
    }
    setPatternInt(pat, "seed"_L1, s);
    setPatternInt(pat, "lengthSteps"_L1, lengthSteps);
    setPatternString(pat, "stepRate"_L1, stepRate);
    setPatternRows(pat, schema::List<StepRow>(rows.begin(), rows.end()));
    return normalizePattern(pat);
}

schema::List<StepRow> defaultRowsForTrack(const schema::TimelineTrack& track) {
    const RowDefaults defaults;
    std::vector<StepRow> rows;
    const auto instrument = instrumentView(&track);
    const auto named = [&](int idx, const QString& name, StepRowAssignment assignment) {
        StepRow partial;
        partial.omittedFields_.set();
        setRowId(partial, QStringLiteral("r%1").arg(idx + 1));
        setRowName(partial, name);
        setRowAssignment(partial, std::move(assignment));
        rows.push_back(normalizeRow(partial, defaults));
    };
    if (instrument.type == u"drum" && !instrument.padNames.isEmpty()) {
        for (int i = 0; i < instrument.padNames.size(); ++i) named(i, instrument.padNames.at(i), kitAssignment(i));
    } else if (instrument.type == u"sampler" && !instrument.zoneNames.isEmpty()) {
        for (int i = 0; i < std::min<qsizetype>(16, instrument.zoneNames.size()); ++i) named(i, instrument.zoneNames.at(i), kitAssignment(i));
    } else if ((track.musicRole ? schema::toJsonString(*track.musicRole) : track.extras.value(u"musicRole").toString()) == u"drums") {
        const std::array<std::pair<const char*, int>, 4> drums{{{"Kick", 36}, {"Snare", 38}, {"Closed Hat", 42}, {"Clap", 39}}};
        for (int i = 0; i < 4; ++i) {
            named(i, QString::fromLatin1(drums[static_cast<std::size_t>(i)].first), noteAssignment(drums[static_cast<std::size_t>(i)].second));
        }
    } else {
        named(0, QStringLiteral("C3"), melodicAssignment(60));
    }
    return schema::List<StepRow>(rows.begin(), rows.end());
}

}  // namespace nt::midi::typed
