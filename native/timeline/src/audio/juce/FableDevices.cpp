#include "FableDevices.h"

#include "midi/BassSynthPresets.h"
#include "midi/DrumSampler.h"
#include "midi/DrumSamplerSamples.h"
#include "midi/WavetablePresets.h"
#include "midi/WavetableSynth.h"

#include <QJsonArray>
#include <algorithm>
#include <cmath>

namespace nt::fable {
namespace {
using fui::Curve;
using fui::Kind;
using fui::ParamInfo;
using fui::Unit;
using midi::BassSynthParams;
using midi::WavetableSynthParams;

QJsonValue asNumber(double v) { return v; }
QJsonValue asInt(double v) { return static_cast<double>(std::llround(v)); }
QJsonValue asBool(double v) { return v >= 0.5; }

ParamInfo num(const char* pid, const char* label, float lo, float hi, float def, Unit unit, Curve curve = Curve::Lin) {
    return {pid, label, lo, hi, def, curve, Kind::Float, unit, {}};
}
ParamInfo integer(const char* pid, const char* label, float lo, float hi, float def, Unit unit = Unit::Num) {
    return {pid, label, lo, hi, def, Curve::Int, Kind::Float, unit, {}};
}
ParamInfo flag(const char* pid, const char* label, bool def) {
    return {pid, label, 0, 1, def ? 1.0f : 0.0f, Curve::Lin, Kind::Bool, Unit::Num, {}};
}
ParamInfo choice(const char* pid, const char* label, std::vector<std::string> options, int def) {
    return {pid, label, 0, 0, static_cast<float>(def), Curve::Int, Kind::Enum, Unit::Num, std::move(options)};
}

// ---- BL-1: bass.setParams, keys as in BassSynthEdits.cpp ----
// json-boundary: the Fable editor reads the instrument as a QML property object
FableDevice makeBass() {
    FableDevice d{QStringLiteral("bass"), {}};
    const auto add = [&](ParamInfo info, auto field, QJsonValue (*encode)(double) = asNumber) {
        d.params.push_back({std::move(info),
                            [field](const QJsonObject& i) { return static_cast<double>(field(midi::bassParamsFromJson(i))); },
                            encode});
    };
    const BassSynthParams def{};
    d.params.push_back({choice("waveform", "Wave", {"saw", "square", "tri"}, 0),
                        [](const QJsonObject& i) { return static_cast<double>(midi::bassParamsFromJson(i).waveform); },
                        [](double v) -> QJsonValue {
                            return QString::fromLatin1(midi::bassWaveformName(static_cast<midi::BassWaveform>(std::clamp<int>(int(std::lround(v)), 0, 2))).data());
                        }});
    add(num("pulseWidth", "PW", 0.05f, 0.95f, def.pulseWidth, Unit::Pct), [](const BassSynthParams& p) { return p.pulseWidth; });
    add(integer("semitones", "Tune", -24, 24, 0, Unit::Semi), [](const BassSynthParams& p) { return p.semitones; }, asInt);
    add(num("fine", "Fine", -100, 100, 0, Unit::Cents), [](const BassSynthParams& p) { return p.fine; });
    add(num("oscLevel", "Lvl", 0, 1.2f, def.oscLevel, Unit::Pct), [](const BassSynthParams& p) { return p.oscLevel; });
    add(flag("hardSync", "Sync", false), [](const BassSynthParams& p) { return p.hardSync ? 1 : 0; }, asBool);
    add(num("syncSemitones", "Sync ST", 0, 36, def.syncSemitones, Unit::Semi), [](const BassSynthParams& p) { return p.syncSemitones; });
    add(num("analogDrift", "Drift", 0, 1, def.analogDrift, Unit::Pct), [](const BassSynthParams& p) { return p.analogDrift; });
    d.params.push_back({choice("subShape", "Shape", {"sine", "square"}, 0),
                        [](const QJsonObject& i) { return static_cast<double>(midi::bassParamsFromJson(i).subShape); },
                        [](double v) -> QJsonValue {
                            return QString::fromLatin1(midi::bassSubShapeName(static_cast<midi::BassSubShape>(std::clamp<int>(int(std::lround(v)), 0, 1))).data());
                        }});
    add(integer("subOctave", "Oct", -2, -1, -1), [](const BassSynthParams& p) { return p.subOctave; }, asInt);
    add(num("subLevel", "Lvl", 0, 1, def.subLevel, Unit::Pct), [](const BassSynthParams& p) { return p.subLevel; });
    add(num("cutoffHz", "Cut", 20, 18000, def.cutoffHz, Unit::Hz, Curve::Log), [](const BassSynthParams& p) { return p.cutoffHz; });
    add(num("resonance", "Res", 0, 1, def.resonance, Unit::Pct), [](const BassSynthParams& p) { return p.resonance; });
    add(num("drive", "Drive", 0, 1, def.drive, Unit::Pct), [](const BassSynthParams& p) { return p.drive; });
    add(num("filterEnvAmount", "Env", -5, 5, def.filterEnvAmount, Unit::Oct), [](const BassSynthParams& p) { return p.filterEnvAmount; });
    add(num("keyTrack", "Track", 0, 1, def.keyTrack, Unit::Pct), [](const BassSynthParams& p) { return p.keyTrack; });
    add(num("filterAttackMs", "F-Att", 0.5f, 500, def.filterAttackMs, Unit::Ms, Curve::Log), [](const BassSynthParams& p) { return p.filterAttackMs; });
    add(num("filterDecayMs", "F-Dec", 5, 4000, def.filterDecayMs, Unit::Ms, Curve::Log), [](const BassSynthParams& p) { return p.filterDecayMs; });
    add(num("filterSustain", "F-Sus", 0, 1, def.filterSustain, Unit::Pct), [](const BassSynthParams& p) { return p.filterSustain; });
    add(num("filterReleaseMs", "F-Rel", 5, 2000, def.filterReleaseMs, Unit::Ms, Curve::Log), [](const BassSynthParams& p) { return p.filterReleaseMs; });
    add(num("attackMs", "Att", 0.5f, 500, def.attackMs, Unit::Ms, Curve::Log), [](const BassSynthParams& p) { return p.attackMs; });
    add(num("decayMs", "Dec", 5, 4000, def.decayMs, Unit::Ms, Curve::Log), [](const BassSynthParams& p) { return p.decayMs; });
    add(num("sustain", "Sus", 0, 1, def.sustain, Unit::Pct), [](const BassSynthParams& p) { return p.sustain; });
    add(num("releaseMs", "Rel", 5, 2000, def.releaseMs, Unit::Ms, Curve::Log), [](const BassSynthParams& p) { return p.releaseMs; });
    add(num("accentAmount", "Acc Amt", 0, 1, def.accentAmount, Unit::Pct), [](const BassSynthParams& p) { return p.accentAmount; });
    add(integer("accentVelocity", "Acc Vel", 1, 127, 100), [](const BassSynthParams& p) { return p.accentVelocity; }, asInt);
    add(num("slideMs", "Sld Time", 0, 500, def.slideMs, Unit::Ms), [](const BassSynthParams& p) { return p.slideMs; });
    add(flag("retrigger", "Retrig", false), [](const BassSynthParams& p) { return p.retrigger ? 1 : 0; }, asBool);
    add(num("saturation", "Sat", 0, 1, def.saturation, Unit::Pct), [](const BassSynthParams& p) { return p.saturation; });
    add(num("gainDb", "Output", -60, 12, def.gainDb, Unit::Db), [](const BassSynthParams& p) { return p.gainDb; });
    return d;
}

// ---- WT-1: wavetable.setParams, camel keys in document units ----
// json-boundary: the Fable editor reads the instrument as a QML property object
FableDevice makeWavetable() {
    FableDevice d{QStringLiteral("wavetable"), {}};
    const auto add = [&](ParamInfo info, auto field, QJsonValue (*encode)(double) = asNumber) {
        d.params.push_back({std::move(info),
                            [field](const QJsonObject& i) { return static_cast<double>(field(midi::wavetableParamsFromJson(i))); },
                            encode});
    };
    using P = WavetableSynthParams;
    const std::vector<std::string> tables{"Prime", "Bloom", "Pulse", "Vox", "Chime", "Glitch"};
    for (const bool b : {false, true}) {
        const auto osc = [b](const P& p) -> const P::Osc& { return b ? p.oscB : p.oscA; };
        const std::string pre = b ? "oscB" : "oscA";
        const auto id = [&](const char* s) { return pre + s; };
        const auto make = [](std::string pid, const char* label, ParamInfo info) { info.pid = std::move(pid); info.label = label; return info; };
        add(make(id("On"), "On", flag("", "", !b)), [osc](const P& p) { return osc(p).on ? 1 : 0; }, asBool);
        add(make(id("Table"), "Table", choice("", "", tables, b ? 1 : 0)), [osc](const P& p) { return static_cast<int>(osc(p).table); }, asInt);
        add(make(id("Position"), "Pos", num("", "", 0, 1, 0, Unit::Pct)), [osc](const P& p) { return osc(p).position; });
        add(make(id("Octave"), "Oct", integer("", "", -3, 3, 0)), [osc](const P& p) { return osc(p).octave; }, asInt);
        add(make(id("Semitones"), "Semi", integer("", "", -24, 24, 0, Unit::Semi)), [osc](const P& p) { return osc(p).semitones; }, asInt);
        add(make(id("Fine"), "Fine", num("", "", -100, 100, 0, Unit::Cents)), [osc](const P& p) { return osc(p).fine; });
        add(make(id("Unison"), "Unison", integer("", "", 1, midi::WavetableSynth::kMaxUnison, 1)), [osc](const P& p) { return osc(p).unison; }, asInt);
        add(make(id("Detune"), "Det", num("", "", 0, 1, 0.2f, Unit::Pct)), [osc](const P& p) { return osc(p).detune; });
        add(make(id("Spread"), "Sprd", num("", "", 0, 1, 0.6f, Unit::Pct)), [osc](const P& p) { return osc(p).spread; });
        add(make(id("Blend"), "Blend", num("", "", 0, 1, 1, Unit::Pct)), [osc](const P& p) { return osc(p).blend; });
        add(make(id("Level"), "Lvl", num("", "", 0, 1.2f, b ? 0 : 0.75f, Unit::Pct)), [osc](const P& p) { return osc(p).level; });
        add(make(id("Pan"), "Pan", num("", "", -1, 1, 0, Unit::Pan)), [osc](const P& p) { return osc(p).pan; });
    }
    add(flag("subOn", "Sub", false), [](const P& p) { return p.sub.on ? 1 : 0; }, asBool);
    add(choice("subShape", "Shape", {"sine", "square"}, 0), [](const P& p) { return static_cast<int>(p.sub.shape); }, asInt);
    add(integer("subOctave", "Oct", -2, 0, -1), [](const P& p) { return p.sub.octave; }, asInt);
    add(num("subLevel", "Lvl", 0, 1, 0, Unit::Pct), [](const P& p) { return p.sub.level; });
    add(flag("noiseOn", "Noise", false), [](const P& p) { return p.noise.on ? 1 : 0; }, asBool);
    add(choice("noiseType", "Type", {"white", "pink"}, 0), [](const P& p) { return static_cast<int>(p.noise.type); }, asInt);
    add(num("noiseLevel", "Lvl", 0, 1, 0, Unit::Pct), [](const P& p) { return p.noise.level; });
    add(flag("filterOn", "On", true), [](const P& p) { return p.filter.on ? 1 : 0; }, asBool);
    add(choice("filterType", "Type", {"LP 12", "LP 24", "BP 12", "HP 12", "HP 24", "BP 24"}, 1),
        [](const P& p) { return std::min(static_cast<int>(p.filter.type), 5); }, asInt);
    add(num("cutoffHz", "Cut", 20, 20000, 9000, Unit::Hz, Curve::Log), [](const P& p) { return p.filter.cutoffHz; });
    add(num("resonance", "Res", 0, 0.99f, 0.18f, Unit::Pct), [](const P& p) { return p.filter.resonance; });
    add(num("drive", "Drive", 0, 1, 0, Unit::Pct), [](const P& p) { return p.filter.drive; });
    add(num("filterEnvAmount", "Env", -4, 4, 0, Unit::Oct), [](const P& p) { return p.filter.envAmount * 4.0f; });
    add(num("keyTrack", "Key", 0, 1, 0, Unit::Pct), [](const P& p) { return p.filter.keyTrack; });
    for (const bool mod : {false, true}) {
        const auto env = [mod](const P& p) -> const P::Env& { return mod ? p.modEnv : p.ampEnv; };
        const std::string pre = mod ? "mod" : "amp";
        const auto set = [&](const char* suffix, const char* label, ParamInfo info) { info.pid = pre + suffix; info.label = label; return info; };
        add(set("AttackMs", "A", num("", "", 1, 8000, mod ? 10 : 4, Unit::Ms, Curve::Log)), [env](const P& p) { return env(p).attackSec * 1000.0f; });
        add(set("DecayMs", "D", num("", "", 5, 10000, mod ? 350 : 250, Unit::Ms, Curve::Log)), [env](const P& p) { return env(p).decaySec * 1000.0f; });
        add(set("Sustain", "S", num("", "", 0, 1, mod ? 0 : 0.8f, Unit::Pct)), [env](const P& p) { return env(p).sustain; });
        add(set("ReleaseMs", "R", num("", "", 5, 12000, 300, Unit::Ms, Curve::Log)), [env](const P& p) { return env(p).releaseSec * 1000.0f; });
    }
    add(choice("lfoShape", "Shape", {"sine", "tri", "saw", "square", "s&h"}, 0), [](const P& p) { return static_cast<int>(p.lfo.shape); }, asInt);
    add(num("lfoRateHz", "Rate", 0.02f, 30, 2, Unit::Hz, Curve::Log), [](const P& p) { return p.lfo.rateHz; });
    add(flag("lfoTempoSync", "Sync", false), [](const P& p) { return p.lfo.tempoSync ? 1 : 0; }, asBool);
    add(choice("lfoSyncDiv", "Div", {"1/1", "1/2", "1/4", "1/4.", "1/4T", "1/8", "1/8.", "1/8T", "1/16", "1/16T", "1/32"}, 2),
        [](const P& p) { return p.lfo.syncDiv; }, asInt);
    add(num("lfoRiseSec", "Rise", 0, 5, 0, Unit::Sec), [](const P& p) { return p.lfo.riseSec; });
    add(num("lfoPhase", "Phase", 0, 1, 0, Unit::Pct), [](const P& p) { return p.lfo.phase; });
    add(flag("lfoRetrig", "Retrig", false), [](const P& p) { return p.lfo.retrig ? 1 : 0; }, asBool);
    add(num("lfoToPitch", "Pitch", -1, 1, 0, Unit::Bi), [](const P& p) { return p.lfo.toPitch; });
    add(num("lfoToPos", "Pos", -1, 1, 0, Unit::Bi), [](const P& p) { return p.lfo.toPos; });
    add(num("lfoToCutoff", "Cut", -1, 1, 0, Unit::Bi), [](const P& p) { return p.lfo.toCutoff; });
    add(num("velToAmp", "Vel Amp", 0, 1, 1, Unit::Pct), [](const P& p) { return p.velToAmp; });
    add(num("velToCutoff", "Vel Cut", -1, 1, 0, Unit::Bi), [](const P& p) { return p.velToCutoff; });
    add(flag("mono", "Mono", false), [](const P& p) { return p.mono ? 1 : 0; }, asBool);
    add(flag("legato", "Legato", false), [](const P& p) { return p.legato ? 1 : 0; }, asBool);
    add(num("glideMs", "Glide", 0, 2000, 0, Unit::Ms), [](const P& p) { return p.glideSec * 1000.0f; });
    add(integer("pitchBendRange", "Bend", 0, 24, 2, Unit::Semi), [](const P& p) { return p.pitchBendRange; }, asInt);
    add(num("modWheel", "Mod Whl", 0, 1, 0, Unit::Pct), [](const P& p) { return p.modWheel; });
    add(num("masterVolume", "Volume", 0, 1.5f, 0.75f, Unit::Pct), [](const P& p) { return p.masterVolume; });
    return d;
}

// ---- DR-1: per-pad fields as DrumSampler reads them ----
midi::DrumKitId kitOf(const QJsonObject& instrument) {
    return instrument.value(u"kit").toString().toLower() == u"uzu" ? midi::DrumKitId::Uzu : midi::DrumKitId::Classic808;
}
struct PadField { const char* key; const char* label; float lo, hi; Unit unit; Curve curve; };
constexpr PadField kPadFields[] = {
    {"level", "Lvl", 0, 1.2f, Unit::Pct, Curve::Lin},
    {"pan", "Pan", -1, 1, Unit::Pan, Curve::Lin},
    {"tune", "Tune", -48, 48, Unit::Semi, Curve::Lin},
    {"attackMs", "Att", 0, 2000, Unit::Ms, Curve::Lin},
    {"holdMs", "Hold", 0, 2000, Unit::Ms, Curve::Lin},
    {"decayMs", "Dec", 1, 60000, Unit::Ms, Curve::Log},
    {"curve", "Curve", 0, 1, Unit::Pct, Curve::Lin},
    {"velocityToLevel", "V-Lvl", 0, 1, Unit::Pct, Curve::Lin},
    {"chokeGroup", "Choke", 0, 4, Unit::Num, Curve::Int},
};
// The pad value the sampler uses: the document field, else the kit default.
double padValue(const QJsonObject& instrument, int pad, const QString& key) {
    const auto obj = instrument.value(u"pads").toArray().at(pad).toObject();
    if (key == u"chokeGroup" && !obj.value(key).isDouble() && obj.value(u"choke").isDouble()) { return obj.value(u"choke").toDouble(); }
    if (obj.value(key).isDouble() && std::isfinite(obj.value(key).toDouble())) { return obj.value(key).toDouble(); }
    const auto& stock = midi::stockDrumKit(kitOf(instrument)).pads[static_cast<std::size_t>(pad)];
    if (key == u"level") return stock.level;
    if (key == u"tune") return stock.tuneSemitones;
    if (key == u"decayMs") return stock.decaySec * 1000.0;
    if (key == u"chokeGroup") return stock.chokeGroup;
    if (key == u"holdMs") return 10.0;
    if (key == u"curve") return 0.35;
    if (key == u"velocityToLevel") return 1.0;
    return 0.0;
}

FableDevice makeDrum() {
    FableDevice d{QStringLiteral("drum"), {}};
    d.params.push_back({choice("kit", "Kit", {"808 Classic", "UZU"}, 0),
                        [](const QJsonObject& i) { return kitOf(i) == midi::DrumKitId::Uzu ? 1.0 : 0.0; },
                        [](double v) -> QJsonValue { return v >= 0.5 ? QStringLiteral("uzu") : QStringLiteral("808"); }});
    d.params.push_back({num("gainDb", "Gain", -60, 12, 0, Unit::Db),
                        [](const QJsonObject& i) { return i.value(u"gainDb").toDouble(0.0); }, asNumber});
    for (int pad = 0; pad < midi::kDrumPadCount; ++pad) {
        for (const auto& f : kPadFields) {
            const auto stock = padValue(QJsonObject{}, pad, QString::fromLatin1(f.key));
            ParamInfo info{"pad" + std::to_string(pad) + "." + f.key, f.label, f.lo, f.hi,
                           static_cast<float>(std::clamp<double>(stock, f.lo, f.hi)), f.curve, Kind::Float, f.unit, {}};
            const auto key = QString::fromLatin1(f.key);
            d.params.push_back({std::move(info), [pad, key](const QJsonObject& i) { return padValue(i, pad, key); },
                                f.curve == Curve::Int ? asInt : asNumber});
        }
    }
    return d;
}

bool isDrumPad(const std::string& pid, int& pad, QString& key) {
    if (pid.rfind("pad", 0) != 0) return false;
    const auto dot = pid.find('.');
    if (dot == std::string::npos) return false;
    pad = std::stoi(pid.substr(3, dot - 3));
    key = QString::fromStdString(pid.substr(dot + 1));
    return true;
}
} // namespace

const DeviceParam* FableDevice::find(const std::string& pid) const {
    const auto it = std::find_if(params.begin(), params.end(), [&](const DeviceParam& p) { return p.info.pid == pid; });
    return it == params.end() ? nullptr : &*it;
}

std::vector<fui::ParamInfo> FableDevice::catalog() const {
    std::vector<fui::ParamInfo> out;
    out.reserve(params.size());
    for (const auto& p : params) out.push_back(p.info);
    return out;
}

const FableDevice* fableDevice(const QString& type) {
    // Immutable after construction; the C++ runtime guards the first call.
    static const FableDevice bass = makeBass();
    static const FableDevice wavetable = makeWavetable();
    static const FableDevice drum = makeDrum();
    if (type == u"bass") return &bass;
    if (type == u"wavetable") return &wavetable;
    if (type == u"drum") return &drum;
    return nullptr;
}

std::unordered_map<std::string, float> readValues(const FableDevice& device, const QJsonObject& instrument) {
    std::unordered_map<std::string, float> values;
    values.reserve(device.params.size());
    for (const auto& p : device.params) values.emplace(p.info.pid, static_cast<float>(p.read(instrument)));
    return values;
}

FableEdit fableEdit(const FableDevice& device, const QString& trackId, const QJsonObject& instrument,
                    const DeviceParam& param, double value) {
    const auto key = QString::fromStdString(param.info.pid);
    const auto encoded = param.encode(value);
    if (device.type != u"drum") {
        FableEdit edit{device.type == u"bass" ? QStringLiteral("bass.setParams") : QStringLiteral("wavetable.setParams"),
                       QJsonObject{{"trackId", trackId}, {key, encoded}}, {}};
        if (encoded.isDouble()) edit.preview = QJsonObject{{key, encoded}};
        return edit;
    }
    if (key == u"kit") {
        return {QStringLiteral("instrument.setBuiltin"),
                QJsonObject{{"trackId", trackId}, {"type", "drum"}, {"preset", encoded}}, {}};
    }
    auto next = instrument;
    FableEdit edit{QStringLiteral("setTrackInstrument"), {}, {}};
    int pad = 0;
    QString field;
    if (isDrumPad(param.info.pid, pad, field)) {
        // A new pad entry carries every field, so the document keeps the kit
        // defaults of the fields the edit does not change.
        auto pads = next.value(u"pads").toArray();
        while (pads.size() <= pad) {
            const int index = static_cast<int>(pads.size());
            QJsonObject entry{{"name", drumPadName(instrument, index)}};
            for (const auto& f : kPadFields) {
                const auto k = QString::fromLatin1(f.key);
                entry.insert(k, padValue(instrument, index, k));
            }
            pads.append(entry);
        }
        auto entry = pads.at(pad).toObject();
        for (const auto& f : kPadFields) {
            const auto k = QString::fromLatin1(f.key);
            if (!entry.value(k).isDouble()) entry.insert(k, padValue(instrument, pad, k));
        }
        entry.insert(field, encoded);
        entry.remove(u"choke");
        pads[pad] = entry;
        next.insert(u"pads", pads);
    } else {
        next.insert(key, encoded);
        edit.preview = QJsonObject{{key, encoded}};
    }
    edit.payload = QJsonObject{{"trackId", trackId}, {"instrument", next}};
    return edit;
}

QString drumPadName(const QJsonObject& instrument, int pad) {
    const auto obj = instrument.value(u"pads").toArray().at(pad).toObject();
    const auto name = obj.value(u"name").toString();
    if (!name.isEmpty() && name != u"Pad") return name;
    if (pad < 0 || pad >= midi::kDrumPadCount) return {};
    return QString::fromLatin1(midi::stockDrumKit(kitOf(instrument)).pads[static_cast<std::size_t>(pad)].name);
}

} // namespace nt::fable
