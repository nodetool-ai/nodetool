// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/api-schemas/timeline.ts
// Regenerate with the root package script generate:timeline-cpp.

#include "TimelineSchema.h"

namespace nt::schema {

QString toJsonString(TimelineTrackType value) {
    switch (value) {
    case TimelineTrackType::Video: return QStringLiteral("video");
    case TimelineTrackType::Audio: return QStringLiteral("audio");
    case TimelineTrackType::Overlay: return QStringLiteral("overlay");
    case TimelineTrackType::Subtitle: return QStringLiteral("subtitle");
    case TimelineTrackType::Midi: return QStringLiteral("midi");
    case TimelineTrackType::Chord: return QStringLiteral("chord");
    }
    return QString();
}

std::optional<TimelineTrackType> fromJsonString_TimelineTrackType(const QString& value) {
    if (value == QStringLiteral("video")) return TimelineTrackType::Video;
    if (value == QStringLiteral("audio")) return TimelineTrackType::Audio;
    if (value == QStringLiteral("overlay")) return TimelineTrackType::Overlay;
    if (value == QStringLiteral("subtitle")) return TimelineTrackType::Subtitle;
    if (value == QStringLiteral("midi")) return TimelineTrackType::Midi;
    if (value == QStringLiteral("chord")) return TimelineTrackType::Chord;
    return std::nullopt;
}

QString toJsonString(TrackFilterEffectMode value) {
    switch (value) {
    case TrackFilterEffectMode::Lowpass: return QStringLiteral("lowpass");
    case TrackFilterEffectMode::Highpass: return QStringLiteral("highpass");
    case TrackFilterEffectMode::Bandpass: return QStringLiteral("bandpass");
    }
    return QString();
}

std::optional<TrackFilterEffectMode> fromJsonString_TrackFilterEffectMode(const QString& value) {
    if (value == QStringLiteral("lowpass")) return TrackFilterEffectMode::Lowpass;
    if (value == QStringLiteral("highpass")) return TrackFilterEffectMode::Highpass;
    if (value == QStringLiteral("bandpass")) return TrackFilterEffectMode::Bandpass;
    return std::nullopt;
}

QString toJsonString(TrackFableEffectKind value) {
    switch (value) {
    case TrackFableEffectKind::Eq: return QStringLiteral("eq");
    case TrackFableEffectKind::Ott: return QStringLiteral("ott");
    case TrackFableEffectKind::Comp: return QStringLiteral("comp");
    case TrackFableEffectKind::Drive: return QStringLiteral("drive");
    case TrackFableEffectKind::Lab: return QStringLiteral("lab");
    case TrackFableEffectKind::Chorus: return QStringLiteral("chorus");
    case TrackFableEffectKind::Echo: return QStringLiteral("echo");
    case TrackFableEffectKind::Reverb: return QStringLiteral("reverb");
    case TrackFableEffectKind::Limiter: return QStringLiteral("limiter");
    }
    return QString();
}

std::optional<TrackFableEffectKind> fromJsonString_TrackFableEffectKind(const QString& value) {
    if (value == QStringLiteral("eq")) return TrackFableEffectKind::Eq;
    if (value == QStringLiteral("ott")) return TrackFableEffectKind::Ott;
    if (value == QStringLiteral("comp")) return TrackFableEffectKind::Comp;
    if (value == QStringLiteral("drive")) return TrackFableEffectKind::Drive;
    if (value == QStringLiteral("lab")) return TrackFableEffectKind::Lab;
    if (value == QStringLiteral("chorus")) return TrackFableEffectKind::Chorus;
    if (value == QStringLiteral("echo")) return TrackFableEffectKind::Echo;
    if (value == QStringLiteral("reverb")) return TrackFableEffectKind::Reverb;
    if (value == QStringLiteral("limiter")) return TrackFableEffectKind::Limiter;
    return std::nullopt;
}

QString toJsonString(VstPluginFormat value) {
    switch (value) {
    case VstPluginFormat::Vst3: return QStringLiteral("vst3");
    case VstPluginFormat::Au: return QStringLiteral("au");
    }
    return QString();
}

std::optional<VstPluginFormat> fromJsonString_VstPluginFormat(const QString& value) {
    if (value == QStringLiteral("vst3")) return VstPluginFormat::Vst3;
    if (value == QStringLiteral("au")) return VstPluginFormat::Au;
    return std::nullopt;
}

QString toJsonString(JuceMidiInstrumentDevice value) {
    switch (value) {
    case JuceMidiInstrumentDevice::Prophetx: return QStringLiteral("prophetx");
    case JuceMidiInstrumentDevice::Rhodex: return QStringLiteral("rhodex");
    case JuceMidiInstrumentDevice::Hammondx: return QStringLiteral("hammondx");
    case JuceMidiInstrumentDevice::Grainy: return QStringLiteral("grainy");
    case JuceMidiInstrumentDevice::Dxxx: return QStringLiteral("dxxx");
    case JuceMidiInstrumentDevice::Dreadx: return QStringLiteral("dreadx");
    case JuceMidiInstrumentDevice::Junox: return QStringLiteral("junox");
    case JuceMidiInstrumentDevice::Guitarx: return QStringLiteral("guitarx");
    case JuceMidiInstrumentDevice::Choirx: return QStringLiteral("choirx");
    case JuceMidiInstrumentDevice::Moogx: return QStringLiteral("moogx");
    case JuceMidiInstrumentDevice::Bassx: return QStringLiteral("bassx");
    case JuceMidiInstrumentDevice::Drumx: return QStringLiteral("drumx");
    case JuceMidiInstrumentDevice::Impactx: return QStringLiteral("impactx");
    case JuceMidiInstrumentDevice::Physix: return QStringLiteral("physix");
    case JuceMidiInstrumentDevice::Worldx: return QStringLiteral("worldx");
    case JuceMidiInstrumentDevice::PhysixPiano: return QStringLiteral("physix-piano");
    case JuceMidiInstrumentDevice::PhysixStrings: return QStringLiteral("physix-strings");
    case JuceMidiInstrumentDevice::PhysixBrass: return QStringLiteral("physix-brass");
    case JuceMidiInstrumentDevice::PhysixPercussion: return QStringLiteral("physix-percussion");
    case JuceMidiInstrumentDevice::PhysixPlucked: return QStringLiteral("physix-plucked");
    }
    return QString();
}

std::optional<JuceMidiInstrumentDevice> fromJsonString_JuceMidiInstrumentDevice(const QString& value) {
    if (value == QStringLiteral("prophetx")) return JuceMidiInstrumentDevice::Prophetx;
    if (value == QStringLiteral("rhodex")) return JuceMidiInstrumentDevice::Rhodex;
    if (value == QStringLiteral("hammondx")) return JuceMidiInstrumentDevice::Hammondx;
    if (value == QStringLiteral("grainy")) return JuceMidiInstrumentDevice::Grainy;
    if (value == QStringLiteral("dxxx")) return JuceMidiInstrumentDevice::Dxxx;
    if (value == QStringLiteral("dreadx")) return JuceMidiInstrumentDevice::Dreadx;
    if (value == QStringLiteral("junox")) return JuceMidiInstrumentDevice::Junox;
    if (value == QStringLiteral("guitarx")) return JuceMidiInstrumentDevice::Guitarx;
    if (value == QStringLiteral("choirx")) return JuceMidiInstrumentDevice::Choirx;
    if (value == QStringLiteral("moogx")) return JuceMidiInstrumentDevice::Moogx;
    if (value == QStringLiteral("bassx")) return JuceMidiInstrumentDevice::Bassx;
    if (value == QStringLiteral("drumx")) return JuceMidiInstrumentDevice::Drumx;
    if (value == QStringLiteral("impactx")) return JuceMidiInstrumentDevice::Impactx;
    if (value == QStringLiteral("physix")) return JuceMidiInstrumentDevice::Physix;
    if (value == QStringLiteral("worldx")) return JuceMidiInstrumentDevice::Worldx;
    if (value == QStringLiteral("physix-piano")) return JuceMidiInstrumentDevice::PhysixPiano;
    if (value == QStringLiteral("physix-strings")) return JuceMidiInstrumentDevice::PhysixStrings;
    if (value == QStringLiteral("physix-brass")) return JuceMidiInstrumentDevice::PhysixBrass;
    if (value == QStringLiteral("physix-percussion")) return JuceMidiInstrumentDevice::PhysixPercussion;
    if (value == QStringLiteral("physix-plucked")) return JuceMidiInstrumentDevice::PhysixPlucked;
    return std::nullopt;
}

QString toJsonString(SamplerLoopMode value) {
    switch (value) {
    case SamplerLoopMode::OneShot: return QStringLiteral("oneShot");
    case SamplerLoopMode::Sustain: return QStringLiteral("sustain");
    }
    return QString();
}

std::optional<SamplerLoopMode> fromJsonString_SamplerLoopMode(const QString& value) {
    if (value == QStringLiteral("oneShot")) return SamplerLoopMode::OneShot;
    if (value == QStringLiteral("sustain")) return SamplerLoopMode::Sustain;
    return std::nullopt;
}

QString toJsonString(ModalPresetIdEnum value) {
    switch (value) {
    case ModalPresetIdEnum::ModalMarimba: return QStringLiteral("modal-marimba");
    case ModalPresetIdEnum::ModalConcertMarimba: return QStringLiteral("modal-concert-marimba");
    case ModalPresetIdEnum::ModalVibes: return QStringLiteral("modal-vibes");
    case ModalPresetIdEnum::ModalTubularBells: return QStringLiteral("modal-tubular-bells");
    case ModalPresetIdEnum::ModalChurchBell: return QStringLiteral("modal-church-bell");
    case ModalPresetIdEnum::ModalKalimba: return QStringLiteral("modal-kalimba");
    case ModalPresetIdEnum::ModalSteelDrum: return QStringLiteral("modal-steel-drum");
    case ModalPresetIdEnum::ModalConcertTom: return QStringLiteral("modal-concert-tom");
    case ModalPresetIdEnum::ModalDjembe: return QStringLiteral("modal-djembe");
    case ModalPresetIdEnum::ModalPluckedHarp: return QStringLiteral("modal-plucked-harp");
    case ModalPresetIdEnum::ModalCrystalGlass: return QStringLiteral("modal-crystal-glass");
    case ModalPresetIdEnum::ModalWoodBlock: return QStringLiteral("modal-wood-block");
    case ModalPresetIdEnum::ModalOpenTube: return QStringLiteral("modal-open-tube");
    case ModalPresetIdEnum::ModalClosedTube: return QStringLiteral("modal-closed-tube");
    }
    return QString();
}

std::optional<ModalPresetIdEnum> fromJsonString_ModalPresetIdEnum(const QString& value) {
    if (value == QStringLiteral("modal-marimba")) return ModalPresetIdEnum::ModalMarimba;
    if (value == QStringLiteral("modal-concert-marimba")) return ModalPresetIdEnum::ModalConcertMarimba;
    if (value == QStringLiteral("modal-vibes")) return ModalPresetIdEnum::ModalVibes;
    if (value == QStringLiteral("modal-tubular-bells")) return ModalPresetIdEnum::ModalTubularBells;
    if (value == QStringLiteral("modal-church-bell")) return ModalPresetIdEnum::ModalChurchBell;
    if (value == QStringLiteral("modal-kalimba")) return ModalPresetIdEnum::ModalKalimba;
    if (value == QStringLiteral("modal-steel-drum")) return ModalPresetIdEnum::ModalSteelDrum;
    if (value == QStringLiteral("modal-concert-tom")) return ModalPresetIdEnum::ModalConcertTom;
    if (value == QStringLiteral("modal-djembe")) return ModalPresetIdEnum::ModalDjembe;
    if (value == QStringLiteral("modal-plucked-harp")) return ModalPresetIdEnum::ModalPluckedHarp;
    if (value == QStringLiteral("modal-crystal-glass")) return ModalPresetIdEnum::ModalCrystalGlass;
    if (value == QStringLiteral("modal-wood-block")) return ModalPresetIdEnum::ModalWoodBlock;
    if (value == QStringLiteral("modal-open-tube")) return ModalPresetIdEnum::ModalOpenTube;
    if (value == QStringLiteral("modal-closed-tube")) return ModalPresetIdEnum::ModalClosedTube;
    return std::nullopt;
}

QString toJsonString(ModalNoiseFilterModeEnum value) {
    switch (value) {
    case ModalNoiseFilterModeEnum::Lp: return QStringLiteral("lp");
    case ModalNoiseFilterModeEnum::Bp: return QStringLiteral("bp");
    case ModalNoiseFilterModeEnum::Hp: return QStringLiteral("hp");
    }
    return QString();
}

std::optional<ModalNoiseFilterModeEnum> fromJsonString_ModalNoiseFilterModeEnum(const QString& value) {
    if (value == QStringLiteral("lp")) return ModalNoiseFilterModeEnum::Lp;
    if (value == QStringLiteral("bp")) return ModalNoiseFilterModeEnum::Bp;
    if (value == QStringLiteral("hp")) return ModalNoiseFilterModeEnum::Hp;
    return std::nullopt;
}

QString toJsonString(ModalModelEnum value) {
    switch (value) {
    case ModalModelEnum::String: return QStringLiteral("string");
    case ModalModelEnum::Beam: return QStringLiteral("beam");
    case ModalModelEnum::Squared: return QStringLiteral("squared");
    case ModalModelEnum::Membrane: return QStringLiteral("membrane");
    case ModalModelEnum::Plate: return QStringLiteral("plate");
    case ModalModelEnum::Drumhead: return QStringLiteral("drumhead");
    case ModalModelEnum::Marimba: return QStringLiteral("marimba");
    case ModalModelEnum::OpenTube: return QStringLiteral("openTube");
    case ModalModelEnum::ClosedTube: return QStringLiteral("closedTube");
    case ModalModelEnum::Marimba2: return QStringLiteral("marimba2");
    case ModalModelEnum::Bell: return QStringLiteral("bell");
    case ModalModelEnum::Djembe: return QStringLiteral("djembe");
    }
    return QString();
}

std::optional<ModalModelEnum> fromJsonString_ModalModelEnum(const QString& value) {
    if (value == QStringLiteral("string")) return ModalModelEnum::String;
    if (value == QStringLiteral("beam")) return ModalModelEnum::Beam;
    if (value == QStringLiteral("squared")) return ModalModelEnum::Squared;
    if (value == QStringLiteral("membrane")) return ModalModelEnum::Membrane;
    if (value == QStringLiteral("plate")) return ModalModelEnum::Plate;
    if (value == QStringLiteral("drumhead")) return ModalModelEnum::Drumhead;
    if (value == QStringLiteral("marimba")) return ModalModelEnum::Marimba;
    if (value == QStringLiteral("openTube")) return ModalModelEnum::OpenTube;
    if (value == QStringLiteral("closedTube")) return ModalModelEnum::ClosedTube;
    if (value == QStringLiteral("marimba2")) return ModalModelEnum::Marimba2;
    if (value == QStringLiteral("bell")) return ModalModelEnum::Bell;
    if (value == QStringLiteral("djembe")) return ModalModelEnum::Djembe;
    return std::nullopt;
}

QString toJsonString(ModalCouplingEnum value) {
    switch (value) {
    case ModalCouplingEnum::Parallel: return QStringLiteral("parallel");
    case ModalCouplingEnum::Serial: return QStringLiteral("serial");
    }
    return QString();
}

std::optional<ModalCouplingEnum> fromJsonString_ModalCouplingEnum(const QString& value) {
    if (value == QStringLiteral("parallel")) return ModalCouplingEnum::Parallel;
    if (value == QStringLiteral("serial")) return ModalCouplingEnum::Serial;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentSubtractiveWaveform value) {
    switch (value) {
    case MidiInstrumentSubtractiveWaveform::Saw: return QStringLiteral("saw");
    case MidiInstrumentSubtractiveWaveform::Square: return QStringLiteral("square");
    case MidiInstrumentSubtractiveWaveform::Triangle: return QStringLiteral("triangle");
    case MidiInstrumentSubtractiveWaveform::Sine: return QStringLiteral("sine");
    }
    return QString();
}

std::optional<MidiInstrumentSubtractiveWaveform> fromJsonString_MidiInstrumentSubtractiveWaveform(const QString& value) {
    if (value == QStringLiteral("saw")) return MidiInstrumentSubtractiveWaveform::Saw;
    if (value == QStringLiteral("square")) return MidiInstrumentSubtractiveWaveform::Square;
    if (value == QStringLiteral("triangle")) return MidiInstrumentSubtractiveWaveform::Triangle;
    if (value == QStringLiteral("sine")) return MidiInstrumentSubtractiveWaveform::Sine;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentWavetableSubShape value) {
    switch (value) {
    case MidiInstrumentWavetableSubShape::Sine: return QStringLiteral("sine");
    case MidiInstrumentWavetableSubShape::Square: return QStringLiteral("square");
    }
    return QString();
}

std::optional<MidiInstrumentWavetableSubShape> fromJsonString_MidiInstrumentWavetableSubShape(const QString& value) {
    if (value == QStringLiteral("sine")) return MidiInstrumentWavetableSubShape::Sine;
    if (value == QStringLiteral("square")) return MidiInstrumentWavetableSubShape::Square;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentWavetableNoiseType value) {
    switch (value) {
    case MidiInstrumentWavetableNoiseType::White: return QStringLiteral("white");
    case MidiInstrumentWavetableNoiseType::Pink: return QStringLiteral("pink");
    }
    return QString();
}

std::optional<MidiInstrumentWavetableNoiseType> fromJsonString_MidiInstrumentWavetableNoiseType(const QString& value) {
    if (value == QStringLiteral("white")) return MidiInstrumentWavetableNoiseType::White;
    if (value == QStringLiteral("pink")) return MidiInstrumentWavetableNoiseType::Pink;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentWavetableLfoShape value) {
    switch (value) {
    case MidiInstrumentWavetableLfoShape::Sine: return QStringLiteral("sine");
    case MidiInstrumentWavetableLfoShape::Tri: return QStringLiteral("tri");
    case MidiInstrumentWavetableLfoShape::Saw: return QStringLiteral("saw");
    case MidiInstrumentWavetableLfoShape::Square: return QStringLiteral("square");
    case MidiInstrumentWavetableLfoShape::Sh: return QStringLiteral("sh");
    }
    return QString();
}

std::optional<MidiInstrumentWavetableLfoShape> fromJsonString_MidiInstrumentWavetableLfoShape(const QString& value) {
    if (value == QStringLiteral("sine")) return MidiInstrumentWavetableLfoShape::Sine;
    if (value == QStringLiteral("tri")) return MidiInstrumentWavetableLfoShape::Tri;
    if (value == QStringLiteral("saw")) return MidiInstrumentWavetableLfoShape::Saw;
    if (value == QStringLiteral("square")) return MidiInstrumentWavetableLfoShape::Square;
    if (value == QStringLiteral("sh")) return MidiInstrumentWavetableLfoShape::Sh;
    return std::nullopt;
}

QString toJsonString(MidiWavetableName value) {
    switch (value) {
    case MidiWavetableName::Prime: return QStringLiteral("prime");
    case MidiWavetableName::Bloom: return QStringLiteral("bloom");
    case MidiWavetableName::Pulse: return QStringLiteral("pulse");
    case MidiWavetableName::Vox: return QStringLiteral("vox");
    case MidiWavetableName::Chime: return QStringLiteral("chime");
    case MidiWavetableName::Glitch: return QStringLiteral("glitch");
    }
    return QString();
}

std::optional<MidiWavetableName> fromJsonString_MidiWavetableName(const QString& value) {
    if (value == QStringLiteral("prime")) return MidiWavetableName::Prime;
    if (value == QStringLiteral("bloom")) return MidiWavetableName::Bloom;
    if (value == QStringLiteral("pulse")) return MidiWavetableName::Pulse;
    if (value == QStringLiteral("vox")) return MidiWavetableName::Vox;
    if (value == QStringLiteral("chime")) return MidiWavetableName::Chime;
    if (value == QStringLiteral("glitch")) return MidiWavetableName::Glitch;
    return std::nullopt;
}

QString toJsonString(MidiFilterType value) {
    switch (value) {
    case MidiFilterType::Lp12: return QStringLiteral("lp12");
    case MidiFilterType::Lp24: return QStringLiteral("lp24");
    case MidiFilterType::Bp12: return QStringLiteral("bp12");
    case MidiFilterType::Hp12: return QStringLiteral("hp12");
    case MidiFilterType::Notch: return QStringLiteral("notch");
    case MidiFilterType::Hp24: return QStringLiteral("hp24");
    case MidiFilterType::Bp24: return QStringLiteral("bp24");
    case MidiFilterType::None: return QStringLiteral("none");
    }
    return QString();
}

std::optional<MidiFilterType> fromJsonString_MidiFilterType(const QString& value) {
    if (value == QStringLiteral("lp12")) return MidiFilterType::Lp12;
    if (value == QStringLiteral("lp24")) return MidiFilterType::Lp24;
    if (value == QStringLiteral("bp12")) return MidiFilterType::Bp12;
    if (value == QStringLiteral("hp12")) return MidiFilterType::Hp12;
    if (value == QStringLiteral("notch")) return MidiFilterType::Notch;
    if (value == QStringLiteral("hp24")) return MidiFilterType::Hp24;
    if (value == QStringLiteral("bp24")) return MidiFilterType::Bp24;
    if (value == QStringLiteral("none")) return MidiFilterType::None;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentBassWaveform value) {
    switch (value) {
    case MidiInstrumentBassWaveform::Saw: return QStringLiteral("saw");
    case MidiInstrumentBassWaveform::Square: return QStringLiteral("square");
    case MidiInstrumentBassWaveform::Triangle: return QStringLiteral("triangle");
    case MidiInstrumentBassWaveform::Sine: return QStringLiteral("sine");
    }
    return QString();
}

std::optional<MidiInstrumentBassWaveform> fromJsonString_MidiInstrumentBassWaveform(const QString& value) {
    if (value == QStringLiteral("saw")) return MidiInstrumentBassWaveform::Saw;
    if (value == QStringLiteral("square")) return MidiInstrumentBassWaveform::Square;
    if (value == QStringLiteral("triangle")) return MidiInstrumentBassWaveform::Triangle;
    if (value == QStringLiteral("sine")) return MidiInstrumentBassWaveform::Sine;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentBassSubShape value) {
    switch (value) {
    case MidiInstrumentBassSubShape::Sine: return QStringLiteral("sine");
    case MidiInstrumentBassSubShape::Square: return QStringLiteral("square");
    }
    return QString();
}

std::optional<MidiInstrumentBassSubShape> fromJsonString_MidiInstrumentBassSubShape(const QString& value) {
    if (value == QStringLiteral("sine")) return MidiInstrumentBassSubShape::Sine;
    if (value == QStringLiteral("square")) return MidiInstrumentBassSubShape::Square;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentDrumKit value) {
    switch (value) {
    case MidiInstrumentDrumKit::V_808: return QStringLiteral("808");
    case MidiInstrumentDrumKit::Uzu: return QStringLiteral("uzu");
    }
    return QString();
}

std::optional<MidiInstrumentDrumKit> fromJsonString_MidiInstrumentDrumKit(const QString& value) {
    if (value == QStringLiteral("808")) return MidiInstrumentDrumKit::V_808;
    if (value == QStringLiteral("uzu")) return MidiInstrumentDrumKit::Uzu;
    return std::nullopt;
}

QString toJsonString(MidiInstrumentDrumNoteMap value) {
    switch (value) {
    case MidiInstrumentDrumNoteMap::Gm: return QStringLiteral("gm");
    case MidiInstrumentDrumNoteMap::Sequential: return QStringLiteral("sequential");
    case MidiInstrumentDrumNoteMap::Dr1: return QStringLiteral("dr1");
    }
    return QString();
}

std::optional<MidiInstrumentDrumNoteMap> fromJsonString_MidiInstrumentDrumNoteMap(const QString& value) {
    if (value == QStringLiteral("gm")) return MidiInstrumentDrumNoteMap::Gm;
    if (value == QStringLiteral("sequential")) return MidiInstrumentDrumNoteMap::Sequential;
    if (value == QStringLiteral("dr1")) return MidiInstrumentDrumNoteMap::Dr1;
    return std::nullopt;
}

QString toJsonString(MidiDrumTableName value) {
    switch (value) {
    case MidiDrumTableName::Thud: return QStringLiteral("thud");
    case MidiDrumTableName::Crack: return QStringLiteral("crack");
    case MidiDrumTableName::Tine: return QStringLiteral("tine");
    case MidiDrumTableName::Grit: return QStringLiteral("grit");
    }
    return QString();
}

std::optional<MidiDrumTableName> fromJsonString_MidiDrumTableName(const QString& value) {
    if (value == QStringLiteral("thud")) return MidiDrumTableName::Thud;
    if (value == QStringLiteral("crack")) return MidiDrumTableName::Crack;
    if (value == QStringLiteral("tine")) return MidiDrumTableName::Tine;
    if (value == QStringLiteral("grit")) return MidiDrumTableName::Grit;
    return std::nullopt;
}

QString toJsonString(ChordQuality value) {
    switch (value) {
    case ChordQuality::Maj: return QStringLiteral("maj");
    case ChordQuality::Min: return QStringLiteral("min");
    case ChordQuality::Dim: return QStringLiteral("dim");
    case ChordQuality::Aug: return QStringLiteral("aug");
    case ChordQuality::Sus2: return QStringLiteral("sus2");
    case ChordQuality::Sus4: return QStringLiteral("sus4");
    case ChordQuality::Five: return QStringLiteral("five");
    case ChordQuality::Six: return QStringLiteral("six");
    case ChordQuality::M6: return QStringLiteral("m6");
    case ChordQuality::Dom7: return QStringLiteral("dom7");
    case ChordQuality::Maj7: return QStringLiteral("maj7");
    case ChordQuality::M7: return QStringLiteral("m7");
    case ChordQuality::MMaj7: return QStringLiteral("mMaj7");
    case ChordQuality::M7b5: return QStringLiteral("m7b5");
    case ChordQuality::Dim7: return QStringLiteral("dim7");
    case ChordQuality::Aug7: return QStringLiteral("aug7");
    case ChordQuality::Sus7: return QStringLiteral("sus7");
    case ChordQuality::Add9: return QStringLiteral("add9");
    case ChordQuality::Madd9: return QStringLiteral("madd9");
    case ChordQuality::Dom9: return QStringLiteral("dom9");
    case ChordQuality::Maj9: return QStringLiteral("maj9");
    case ChordQuality::M9: return QStringLiteral("m9");
    case ChordQuality::Dom7b9: return QStringLiteral("dom7b9");
    case ChordQuality::Dom7s9: return QStringLiteral("dom7s9");
    case ChordQuality::M11: return QStringLiteral("m11");
    case ChordQuality::Dom11: return QStringLiteral("dom11");
    case ChordQuality::Maj13: return QStringLiteral("maj13");
    case ChordQuality::Dom13: return QStringLiteral("dom13");
    }
    return QString();
}

std::optional<ChordQuality> fromJsonString_ChordQuality(const QString& value) {
    if (value == QStringLiteral("maj")) return ChordQuality::Maj;
    if (value == QStringLiteral("min")) return ChordQuality::Min;
    if (value == QStringLiteral("dim")) return ChordQuality::Dim;
    if (value == QStringLiteral("aug")) return ChordQuality::Aug;
    if (value == QStringLiteral("sus2")) return ChordQuality::Sus2;
    if (value == QStringLiteral("sus4")) return ChordQuality::Sus4;
    if (value == QStringLiteral("five")) return ChordQuality::Five;
    if (value == QStringLiteral("six")) return ChordQuality::Six;
    if (value == QStringLiteral("m6")) return ChordQuality::M6;
    if (value == QStringLiteral("dom7")) return ChordQuality::Dom7;
    if (value == QStringLiteral("maj7")) return ChordQuality::Maj7;
    if (value == QStringLiteral("m7")) return ChordQuality::M7;
    if (value == QStringLiteral("mMaj7")) return ChordQuality::MMaj7;
    if (value == QStringLiteral("m7b5")) return ChordQuality::M7b5;
    if (value == QStringLiteral("dim7")) return ChordQuality::Dim7;
    if (value == QStringLiteral("aug7")) return ChordQuality::Aug7;
    if (value == QStringLiteral("sus7")) return ChordQuality::Sus7;
    if (value == QStringLiteral("add9")) return ChordQuality::Add9;
    if (value == QStringLiteral("madd9")) return ChordQuality::Madd9;
    if (value == QStringLiteral("dom9")) return ChordQuality::Dom9;
    if (value == QStringLiteral("maj9")) return ChordQuality::Maj9;
    if (value == QStringLiteral("m9")) return ChordQuality::M9;
    if (value == QStringLiteral("dom7b9")) return ChordQuality::Dom7b9;
    if (value == QStringLiteral("dom7s9")) return ChordQuality::Dom7s9;
    if (value == QStringLiteral("m11")) return ChordQuality::M11;
    if (value == QStringLiteral("dom11")) return ChordQuality::Dom11;
    if (value == QStringLiteral("maj13")) return ChordQuality::Maj13;
    if (value == QStringLiteral("dom13")) return ChordQuality::Dom13;
    return std::nullopt;
}

QString toJsonString(AutomationTargetMixerParam value) {
    switch (value) {
    case AutomationTargetMixerParam::VolumeDb: return QStringLiteral("volumeDb");
    case AutomationTargetMixerParam::Pan: return QStringLiteral("pan");
    }
    return QString();
}

std::optional<AutomationTargetMixerParam> fromJsonString_AutomationTargetMixerParam(const QString& value) {
    if (value == QStringLiteral("volumeDb")) return AutomationTargetMixerParam::VolumeDb;
    if (value == QStringLiteral("pan")) return AutomationTargetMixerParam::Pan;
    return std::nullopt;
}

QString toJsonString(TimelineTrackAutomationMode value) {
    switch (value) {
    case TimelineTrackAutomationMode::Off: return QStringLiteral("off");
    case TimelineTrackAutomationMode::Read: return QStringLiteral("read");
    case TimelineTrackAutomationMode::Touch: return QStringLiteral("touch");
    case TimelineTrackAutomationMode::Latch: return QStringLiteral("latch");
    case TimelineTrackAutomationMode::Write: return QStringLiteral("write");
    }
    return QString();
}

std::optional<TimelineTrackAutomationMode> fromJsonString_TimelineTrackAutomationMode(const QString& value) {
    if (value == QStringLiteral("off")) return TimelineTrackAutomationMode::Off;
    if (value == QStringLiteral("read")) return TimelineTrackAutomationMode::Read;
    if (value == QStringLiteral("touch")) return TimelineTrackAutomationMode::Touch;
    if (value == QStringLiteral("latch")) return TimelineTrackAutomationMode::Latch;
    if (value == QStringLiteral("write")) return TimelineTrackAutomationMode::Write;
    return std::nullopt;
}

QString toJsonString(MusicRole value) {
    switch (value) {
    case MusicRole::Vocals: return QStringLiteral("vocals");
    case MusicRole::BackingVocals: return QStringLiteral("backing_vocals");
    case MusicRole::Drums: return QStringLiteral("drums");
    case MusicRole::Bass: return QStringLiteral("bass");
    case MusicRole::Guitar: return QStringLiteral("guitar");
    case MusicRole::Keyboard: return QStringLiteral("keyboard");
    case MusicRole::Percussion: return QStringLiteral("percussion");
    case MusicRole::Strings: return QStringLiteral("strings");
    case MusicRole::Synth: return QStringLiteral("synth");
    case MusicRole::Fx: return QStringLiteral("fx");
    case MusicRole::Brass: return QStringLiteral("brass");
    case MusicRole::Woodwinds: return QStringLiteral("woodwinds");
    }
    return QString();
}

std::optional<MusicRole> fromJsonString_MusicRole(const QString& value) {
    if (value == QStringLiteral("vocals")) return MusicRole::Vocals;
    if (value == QStringLiteral("backing_vocals")) return MusicRole::BackingVocals;
    if (value == QStringLiteral("drums")) return MusicRole::Drums;
    if (value == QStringLiteral("bass")) return MusicRole::Bass;
    if (value == QStringLiteral("guitar")) return MusicRole::Guitar;
    if (value == QStringLiteral("keyboard")) return MusicRole::Keyboard;
    if (value == QStringLiteral("percussion")) return MusicRole::Percussion;
    if (value == QStringLiteral("strings")) return MusicRole::Strings;
    if (value == QStringLiteral("synth")) return MusicRole::Synth;
    if (value == QStringLiteral("fx")) return MusicRole::Fx;
    if (value == QStringLiteral("brass")) return MusicRole::Brass;
    if (value == QStringLiteral("woodwinds")) return MusicRole::Woodwinds;
    return std::nullopt;
}

QString toJsonString(StepRate value) {
    switch (value) {
    case StepRate::V_1: return QStringLiteral("1");
    case StepRate::V_2: return QStringLiteral("2");
    case StepRate::V_4: return QStringLiteral("4");
    case StepRate::V_12: return QStringLiteral("1/2");
    case StepRate::V_14: return QStringLiteral("1/4");
    case StepRate::V_18: return QStringLiteral("1/8");
    case StepRate::V_116: return QStringLiteral("1/16");
    case StepRate::V_132: return QStringLiteral("1/32");
    case StepRate::V_164: return QStringLiteral("1/64");
    case StepRate::V_1T: return QStringLiteral("1T");
    case StepRate::V_2T: return QStringLiteral("2T");
    case StepRate::V_4T: return QStringLiteral("4T");
    case StepRate::V_8T: return QStringLiteral("8T");
    case StepRate::V_16T: return QStringLiteral("16T");
    case StepRate::V_32T: return QStringLiteral("32T");
    case StepRate::V_1D: return QStringLiteral("1D");
    case StepRate::V_2D: return QStringLiteral("2D");
    case StepRate::V_4D: return QStringLiteral("4D");
    case StepRate::V_8D: return QStringLiteral("8D");
    case StepRate::V_16D: return QStringLiteral("16D");
    case StepRate::V_32D: return QStringLiteral("32D");
    case StepRate::V_64D: return QStringLiteral("64D");
    }
    return QString();
}

std::optional<StepRate> fromJsonString_StepRate(const QString& value) {
    if (value == QStringLiteral("1")) return StepRate::V_1;
    if (value == QStringLiteral("2")) return StepRate::V_2;
    if (value == QStringLiteral("4")) return StepRate::V_4;
    if (value == QStringLiteral("1/2")) return StepRate::V_12;
    if (value == QStringLiteral("1/4")) return StepRate::V_14;
    if (value == QStringLiteral("1/8")) return StepRate::V_18;
    if (value == QStringLiteral("1/16")) return StepRate::V_116;
    if (value == QStringLiteral("1/32")) return StepRate::V_132;
    if (value == QStringLiteral("1/64")) return StepRate::V_164;
    if (value == QStringLiteral("1T")) return StepRate::V_1T;
    if (value == QStringLiteral("2T")) return StepRate::V_2T;
    if (value == QStringLiteral("4T")) return StepRate::V_4T;
    if (value == QStringLiteral("8T")) return StepRate::V_8T;
    if (value == QStringLiteral("16T")) return StepRate::V_16T;
    if (value == QStringLiteral("32T")) return StepRate::V_32T;
    if (value == QStringLiteral("1D")) return StepRate::V_1D;
    if (value == QStringLiteral("2D")) return StepRate::V_2D;
    if (value == QStringLiteral("4D")) return StepRate::V_4D;
    if (value == QStringLiteral("8D")) return StepRate::V_8D;
    if (value == QStringLiteral("16D")) return StepRate::V_16D;
    if (value == QStringLiteral("32D")) return StepRate::V_32D;
    if (value == QStringLiteral("64D")) return StepRate::V_64D;
    return std::nullopt;
}

QString toJsonString(StepPlaybackMode value) {
    switch (value) {
    case StepPlaybackMode::Forward: return QStringLiteral("forward");
    case StepPlaybackMode::Backward: return QStringLiteral("backward");
    case StepPlaybackMode::PingPong: return QStringLiteral("pingPong");
    case StepPlaybackMode::Pendulum: return QStringLiteral("pendulum");
    case StepPlaybackMode::Wander: return QStringLiteral("wander");
    case StepPlaybackMode::Shuffle: return QStringLiteral("shuffle");
    case StepPlaybackMode::Random: return QStringLiteral("random");
    }
    return QString();
}

std::optional<StepPlaybackMode> fromJsonString_StepPlaybackMode(const QString& value) {
    if (value == QStringLiteral("forward")) return StepPlaybackMode::Forward;
    if (value == QStringLiteral("backward")) return StepPlaybackMode::Backward;
    if (value == QStringLiteral("pingPong")) return StepPlaybackMode::PingPong;
    if (value == QStringLiteral("pendulum")) return StepPlaybackMode::Pendulum;
    if (value == QStringLiteral("wander")) return StepPlaybackMode::Wander;
    if (value == QStringLiteral("shuffle")) return StepPlaybackMode::Shuffle;
    if (value == QStringLiteral("random")) return StepPlaybackMode::Random;
    return std::nullopt;
}

QString toJsonString(StepSwingDivision value) {
    switch (value) {
    case StepSwingDivision::V_18: return QStringLiteral("1/8");
    case StepSwingDivision::V_116: return QStringLiteral("1/16");
    }
    return QString();
}

std::optional<StepSwingDivision> fromJsonString_StepSwingDivision(const QString& value) {
    if (value == QStringLiteral("1/8")) return StepSwingDivision::V_18;
    if (value == QStringLiteral("1/16")) return StepSwingDivision::V_116;
    return std::nullopt;
}

QString toJsonString(StepPitchSource value) {
    switch (value) {
    case StepPitchSource::Off: return QStringLiteral("off");
    case StepPitchSource::Key: return QStringLiteral("key");
    case StepPitchSource::Chords: return QStringLiteral("chords");
    }
    return QString();
}

std::optional<StepPitchSource> fromJsonString_StepPitchSource(const QString& value) {
    if (value == QStringLiteral("off")) return StepPitchSource::Off;
    if (value == QStringLiteral("key")) return StepPitchSource::Key;
    if (value == QStringLiteral("chords")) return StepPitchSource::Chords;
    return std::nullopt;
}

QString toJsonString(StepKeyMode value) {
    switch (value) {
    case StepKeyMode::Major: return QStringLiteral("major");
    case StepKeyMode::Minor: return QStringLiteral("minor");
    }
    return QString();
}

std::optional<StepKeyMode> fromJsonString_StepKeyMode(const QString& value) {
    if (value == QStringLiteral("major")) return StepKeyMode::Major;
    if (value == QStringLiteral("minor")) return StepKeyMode::Minor;
    return std::nullopt;
}

QString toJsonString(StepScaleId value) {
    switch (value) {
    case StepScaleId::Chromatic: return QStringLiteral("chromatic");
    case StepScaleId::Major: return QStringLiteral("major");
    case StepScaleId::Minor: return QStringLiteral("minor");
    case StepScaleId::Dorian: return QStringLiteral("dorian");
    case StepScaleId::Mixolydian: return QStringLiteral("mixolydian");
    case StepScaleId::Phrygian: return QStringLiteral("phrygian");
    case StepScaleId::Lydian: return QStringLiteral("lydian");
    case StepScaleId::Locrian: return QStringLiteral("locrian");
    case StepScaleId::HarmMinor: return QStringLiteral("harmMinor");
    case StepScaleId::MelMinor: return QStringLiteral("melMinor");
    case StepScaleId::PhrygDom: return QStringLiteral("phrygDom");
    case StepScaleId::LydDom: return QStringLiteral("lydDom");
    case StepScaleId::Locrian2: return QStringLiteral("locrian2");
    case StepScaleId::Altered: return QStringLiteral("altered");
    case StepScaleId::WholeTone: return QStringLiteral("wholeTone");
    case StepScaleId::DimHW: return QStringLiteral("dimHW");
    case StepScaleId::DimWH: return QStringLiteral("dimWH");
    case StepScaleId::MajPent: return QStringLiteral("majPent");
    case StepScaleId::MinPent: return QStringLiteral("minPent");
    case StepScaleId::Blues: return QStringLiteral("blues");
    }
    return QString();
}

std::optional<StepScaleId> fromJsonString_StepScaleId(const QString& value) {
    if (value == QStringLiteral("chromatic")) return StepScaleId::Chromatic;
    if (value == QStringLiteral("major")) return StepScaleId::Major;
    if (value == QStringLiteral("minor")) return StepScaleId::Minor;
    if (value == QStringLiteral("dorian")) return StepScaleId::Dorian;
    if (value == QStringLiteral("mixolydian")) return StepScaleId::Mixolydian;
    if (value == QStringLiteral("phrygian")) return StepScaleId::Phrygian;
    if (value == QStringLiteral("lydian")) return StepScaleId::Lydian;
    if (value == QStringLiteral("locrian")) return StepScaleId::Locrian;
    if (value == QStringLiteral("harmMinor")) return StepScaleId::HarmMinor;
    if (value == QStringLiteral("melMinor")) return StepScaleId::MelMinor;
    if (value == QStringLiteral("phrygDom")) return StepScaleId::PhrygDom;
    if (value == QStringLiteral("lydDom")) return StepScaleId::LydDom;
    if (value == QStringLiteral("locrian2")) return StepScaleId::Locrian2;
    if (value == QStringLiteral("altered")) return StepScaleId::Altered;
    if (value == QStringLiteral("wholeTone")) return StepScaleId::WholeTone;
    if (value == QStringLiteral("dimHW")) return StepScaleId::DimHW;
    if (value == QStringLiteral("dimWH")) return StepScaleId::DimWH;
    if (value == QStringLiteral("majPent")) return StepScaleId::MajPent;
    if (value == QStringLiteral("minPent")) return StepScaleId::MinPent;
    if (value == QStringLiteral("blues")) return StepScaleId::Blues;
    return std::nullopt;
}

QString toJsonString(StepAutomationMode value) {
    switch (value) {
    case StepAutomationMode::Latch: return QStringLiteral("latch");
    case StepAutomationMode::Slide: return QStringLiteral("slide");
    }
    return QString();
}

std::optional<StepAutomationMode> fromJsonString_StepAutomationMode(const QString& value) {
    if (value == QStringLiteral("latch")) return StepAutomationMode::Latch;
    if (value == QStringLiteral("slide")) return StepAutomationMode::Slide;
    return std::nullopt;
}

QString toJsonString(StepRowSort value) {
    switch (value) {
    case StepRowSort::None: return QStringLiteral("none");
    case StepRowSort::TypeAsc: return QStringLiteral("typeAsc");
    case StepRowSort::TypeDesc: return QStringLiteral("typeDesc");
    case StepRowSort::TypeAndNoteAsc: return QStringLiteral("typeAndNoteAsc");
    case StepRowSort::TypeAndNoteDesc: return QStringLiteral("typeAndNoteDesc");
    case StepRowSort::TypeAndNameAsc: return QStringLiteral("typeAndNameAsc");
    case StepRowSort::TypeAndNameDesc: return QStringLiteral("typeAndNameDesc");
    case StepRowSort::TypeAndKitPadAsc: return QStringLiteral("typeAndKitPadAsc");
    case StepRowSort::TypeAndKitPadDesc: return QStringLiteral("typeAndKitPadDesc");
    }
    return QString();
}

std::optional<StepRowSort> fromJsonString_StepRowSort(const QString& value) {
    if (value == QStringLiteral("none")) return StepRowSort::None;
    if (value == QStringLiteral("typeAsc")) return StepRowSort::TypeAsc;
    if (value == QStringLiteral("typeDesc")) return StepRowSort::TypeDesc;
    if (value == QStringLiteral("typeAndNoteAsc")) return StepRowSort::TypeAndNoteAsc;
    if (value == QStringLiteral("typeAndNoteDesc")) return StepRowSort::TypeAndNoteDesc;
    if (value == QStringLiteral("typeAndNameAsc")) return StepRowSort::TypeAndNameAsc;
    if (value == QStringLiteral("typeAndNameDesc")) return StepRowSort::TypeAndNameDesc;
    if (value == QStringLiteral("typeAndKitPadAsc")) return StepRowSort::TypeAndKitPadAsc;
    if (value == QStringLiteral("typeAndKitPadDesc")) return StepRowSort::TypeAndKitPadDesc;
    return std::nullopt;
}

QString toJsonString(StepDegree value) {
    switch (value) {
    case StepDegree::Root: return QStringLiteral("root");
    case StepDegree::V_2nd: return QStringLiteral("2nd");
    case StepDegree::V_3rd: return QStringLiteral("3rd");
    case StepDegree::V_4th: return QStringLiteral("4th");
    case StepDegree::V_5th: return QStringLiteral("5th");
    case StepDegree::V_6th: return QStringLiteral("6th");
    case StepDegree::V_7th: return QStringLiteral("7th");
    }
    return QString();
}

std::optional<StepDegree> fromJsonString_StepDegree(const QString& value) {
    if (value == QStringLiteral("root")) return StepDegree::Root;
    if (value == QStringLiteral("2nd")) return StepDegree::V_2nd;
    if (value == QStringLiteral("3rd")) return StepDegree::V_3rd;
    if (value == QStringLiteral("4th")) return StepDegree::V_4th;
    if (value == QStringLiteral("5th")) return StepDegree::V_5th;
    if (value == QStringLiteral("6th")) return StepDegree::V_6th;
    if (value == QStringLiteral("7th")) return StepDegree::V_7th;
    return std::nullopt;
}

QString toJsonString(StepEditMode value) {
    switch (value) {
    case StepEditMode::OnOff: return QStringLiteral("onOff");
    case StepEditMode::Velocity: return QStringLiteral("velocity");
    case StepEditMode::Value: return QStringLiteral("value");
    case StepEditMode::Gate: return QStringLiteral("gate");
    case StepEditMode::Tie: return QStringLiteral("tie");
    case StepEditMode::Note: return QStringLiteral("note");
    case StepEditMode::Octave: return QStringLiteral("octave");
    case StepEditMode::Repeat: return QStringLiteral("repeat");
    case StepEditMode::Chance: return QStringLiteral("chance");
    case StepEditMode::Offset: return QStringLiteral("offset");
    case StepEditMode::StepRate: return QStringLiteral("stepRate");
    case StepEditMode::Skip: return QStringLiteral("skip");
    case StepEditMode::Loop: return QStringLiteral("loop");
    }
    return QString();
}

std::optional<StepEditMode> fromJsonString_StepEditMode(const QString& value) {
    if (value == QStringLiteral("onOff")) return StepEditMode::OnOff;
    if (value == QStringLiteral("velocity")) return StepEditMode::Velocity;
    if (value == QStringLiteral("value")) return StepEditMode::Value;
    if (value == QStringLiteral("gate")) return StepEditMode::Gate;
    if (value == QStringLiteral("tie")) return StepEditMode::Tie;
    if (value == QStringLiteral("note")) return StepEditMode::Note;
    if (value == QStringLiteral("octave")) return StepEditMode::Octave;
    if (value == QStringLiteral("repeat")) return StepEditMode::Repeat;
    if (value == QStringLiteral("chance")) return StepEditMode::Chance;
    if (value == QStringLiteral("offset")) return StepEditMode::Offset;
    if (value == QStringLiteral("stepRate")) return StepEditMode::StepRate;
    if (value == QStringLiteral("skip")) return StepEditMode::Skip;
    if (value == QStringLiteral("loop")) return StepEditMode::Loop;
    return std::nullopt;
}

QString toJsonString(TimelineClipQuantizeGrid value) {
    switch (value) {
    case TimelineClipQuantizeGrid::V_14: return QStringLiteral("1/4");
    case TimelineClipQuantizeGrid::V_18: return QStringLiteral("1/8");
    case TimelineClipQuantizeGrid::V_116: return QStringLiteral("1/16");
    case TimelineClipQuantizeGrid::V_132: return QStringLiteral("1/32");
    case TimelineClipQuantizeGrid::V_18T: return QStringLiteral("1/8T");
    case TimelineClipQuantizeGrid::V_116T: return QStringLiteral("1/16T");
    }
    return QString();
}

std::optional<TimelineClipQuantizeGrid> fromJsonString_TimelineClipQuantizeGrid(const QString& value) {
    if (value == QStringLiteral("1/4")) return TimelineClipQuantizeGrid::V_14;
    if (value == QStringLiteral("1/8")) return TimelineClipQuantizeGrid::V_18;
    if (value == QStringLiteral("1/16")) return TimelineClipQuantizeGrid::V_116;
    if (value == QStringLiteral("1/32")) return TimelineClipQuantizeGrid::V_132;
    if (value == QStringLiteral("1/8T")) return TimelineClipQuantizeGrid::V_18T;
    if (value == QStringLiteral("1/16T")) return TimelineClipQuantizeGrid::V_116T;
    return std::nullopt;
}

QString toJsonString(TimelineClipMediaType value) {
    switch (value) {
    case TimelineClipMediaType::Image: return QStringLiteral("image");
    case TimelineClipMediaType::Video: return QStringLiteral("video");
    case TimelineClipMediaType::Audio: return QStringLiteral("audio");
    case TimelineClipMediaType::Overlay: return QStringLiteral("overlay");
    case TimelineClipMediaType::Text: return QStringLiteral("text");
    case TimelineClipMediaType::Shape: return QStringLiteral("shape");
    case TimelineClipMediaType::Model3d: return QStringLiteral("model3d");
    case TimelineClipMediaType::Group: return QStringLiteral("group");
    case TimelineClipMediaType::Adjustment: return QStringLiteral("adjustment");
    case TimelineClipMediaType::Midi: return QStringLiteral("midi");
    }
    return QString();
}

std::optional<TimelineClipMediaType> fromJsonString_TimelineClipMediaType(const QString& value) {
    if (value == QStringLiteral("image")) return TimelineClipMediaType::Image;
    if (value == QStringLiteral("video")) return TimelineClipMediaType::Video;
    if (value == QStringLiteral("audio")) return TimelineClipMediaType::Audio;
    if (value == QStringLiteral("overlay")) return TimelineClipMediaType::Overlay;
    if (value == QStringLiteral("text")) return TimelineClipMediaType::Text;
    if (value == QStringLiteral("shape")) return TimelineClipMediaType::Shape;
    if (value == QStringLiteral("model3d")) return TimelineClipMediaType::Model3d;
    if (value == QStringLiteral("group")) return TimelineClipMediaType::Group;
    if (value == QStringLiteral("adjustment")) return TimelineClipMediaType::Adjustment;
    if (value == QStringLiteral("midi")) return TimelineClipMediaType::Midi;
    return std::nullopt;
}

QString toJsonString(TimelineClipSourceType value) {
    switch (value) {
    case TimelineClipSourceType::Imported: return QStringLiteral("imported");
    case TimelineClipSourceType::Generated: return QStringLiteral("generated");
    }
    return QString();
}

std::optional<TimelineClipSourceType> fromJsonString_TimelineClipSourceType(const QString& value) {
    if (value == QStringLiteral("imported")) return TimelineClipSourceType::Imported;
    if (value == QStringLiteral("generated")) return TimelineClipSourceType::Generated;
    return std::nullopt;
}

QString toJsonString(ClipBindingKind value) {
    switch (value) {
    case ClipBindingKind::Workflow: return QStringLiteral("workflow");
    case ClipBindingKind::TextToImage: return QStringLiteral("text-to-image");
    case ClipBindingKind::ImageToImage: return QStringLiteral("image-to-image");
    case ClipBindingKind::TextToVideo: return QStringLiteral("text-to-video");
    case ClipBindingKind::ImageToVideo: return QStringLiteral("image-to-video");
    case ClipBindingKind::TextToMusic: return QStringLiteral("text-to-music");
    case ClipBindingKind::TextToAudio: return QStringLiteral("text-to-audio");
    }
    return QString();
}

std::optional<ClipBindingKind> fromJsonString_ClipBindingKind(const QString& value) {
    if (value == QStringLiteral("workflow")) return ClipBindingKind::Workflow;
    if (value == QStringLiteral("text-to-image")) return ClipBindingKind::TextToImage;
    if (value == QStringLiteral("image-to-image")) return ClipBindingKind::ImageToImage;
    if (value == QStringLiteral("text-to-video")) return ClipBindingKind::TextToVideo;
    if (value == QStringLiteral("image-to-video")) return ClipBindingKind::ImageToVideo;
    if (value == QStringLiteral("text-to-music")) return ClipBindingKind::TextToMusic;
    if (value == QStringLiteral("text-to-audio")) return ClipBindingKind::TextToAudio;
    return std::nullopt;
}

QString toJsonString(TimelineClipStatus value) {
    switch (value) {
    case TimelineClipStatus::Draft: return QStringLiteral("draft");
    case TimelineClipStatus::Queued: return QStringLiteral("queued");
    case TimelineClipStatus::Generating: return QStringLiteral("generating");
    case TimelineClipStatus::Generated: return QStringLiteral("generated");
    case TimelineClipStatus::Stale: return QStringLiteral("stale");
    case TimelineClipStatus::Failed: return QStringLiteral("failed");
    case TimelineClipStatus::Locked: return QStringLiteral("locked");
    case TimelineClipStatus::Missing: return QStringLiteral("missing");
    }
    return QString();
}

std::optional<TimelineClipStatus> fromJsonString_TimelineClipStatus(const QString& value) {
    if (value == QStringLiteral("draft")) return TimelineClipStatus::Draft;
    if (value == QStringLiteral("queued")) return TimelineClipStatus::Queued;
    if (value == QStringLiteral("generating")) return TimelineClipStatus::Generating;
    if (value == QStringLiteral("generated")) return TimelineClipStatus::Generated;
    if (value == QStringLiteral("stale")) return TimelineClipStatus::Stale;
    if (value == QStringLiteral("failed")) return TimelineClipStatus::Failed;
    if (value == QStringLiteral("locked")) return TimelineClipStatus::Locked;
    if (value == QStringLiteral("missing")) return TimelineClipStatus::Missing;
    return std::nullopt;
}

QString toJsonString(ClipVersionStatus value) {
    switch (value) {
    case ClipVersionStatus::Success: return QStringLiteral("success");
    case ClipVersionStatus::Failed: return QStringLiteral("failed");
    case ClipVersionStatus::Cancelled: return QStringLiteral("cancelled");
    }
    return QString();
}

std::optional<ClipVersionStatus> fromJsonString_ClipVersionStatus(const QString& value) {
    if (value == QStringLiteral("success")) return ClipVersionStatus::Success;
    if (value == QStringLiteral("failed")) return ClipVersionStatus::Failed;
    if (value == QStringLiteral("cancelled")) return ClipVersionStatus::Cancelled;
    return std::nullopt;
}

QString toJsonString(ClipVersionSource value) {
    switch (value) {
    case ClipVersionSource::Imported: return QStringLiteral("imported");
    case ClipVersionSource::Generated: return QStringLiteral("generated");
    case ClipVersionSource::Extended: return QStringLiteral("extended");
    case ClipVersionSource::Inpainted: return QStringLiteral("inpainted");
    case ClipVersionSource::ObjectReplace: return QStringLiteral("object_replace");
    case ClipVersionSource::VideoToVideo: return QStringLiteral("video_to_video");
    }
    return QString();
}

std::optional<ClipVersionSource> fromJsonString_ClipVersionSource(const QString& value) {
    if (value == QStringLiteral("imported")) return ClipVersionSource::Imported;
    if (value == QStringLiteral("generated")) return ClipVersionSource::Generated;
    if (value == QStringLiteral("extended")) return ClipVersionSource::Extended;
    if (value == QStringLiteral("inpainted")) return ClipVersionSource::Inpainted;
    if (value == QStringLiteral("object_replace")) return ClipVersionSource::ObjectReplace;
    if (value == QStringLiteral("video_to_video")) return ClipVersionSource::VideoToVideo;
    return std::nullopt;
}

QString toJsonString(ProductionDestinationKind value) {
    switch (value) {
    case ProductionDestinationKind::TimelineClip: return QStringLiteral("timeline_clip");
    case ProductionDestinationKind::StoryboardShot: return QStringLiteral("storyboard_shot");
    case ProductionDestinationKind::ScriptLine: return QStringLiteral("script_line");
    }
    return QString();
}

std::optional<ProductionDestinationKind> fromJsonString_ProductionDestinationKind(const QString& value) {
    if (value == QStringLiteral("timeline_clip")) return ProductionDestinationKind::TimelineClip;
    if (value == QStringLiteral("storyboard_shot")) return ProductionDestinationKind::StoryboardShot;
    if (value == QStringLiteral("script_line")) return ProductionDestinationKind::ScriptLine;
    return std::nullopt;
}

QString toJsonString(ProductionOperation value) {
    switch (value) {
    case ProductionOperation::InitialGeneration: return QStringLiteral("initial_generation");
    case ProductionOperation::NewTake: return QStringLiteral("new_take");
    case ProductionOperation::ChangeLineDelivery: return QStringLiteral("change_line_delivery");
    case ProductionOperation::EditVideo: return QStringLiteral("edit_video");
    }
    return QString();
}

std::optional<ProductionOperation> fromJsonString_ProductionOperation(const QString& value) {
    if (value == QStringLiteral("initial_generation")) return ProductionOperation::InitialGeneration;
    if (value == QStringLiteral("new_take")) return ProductionOperation::NewTake;
    if (value == QStringLiteral("change_line_delivery")) return ProductionOperation::ChangeLineDelivery;
    if (value == QStringLiteral("edit_video")) return ProductionOperation::EditVideo;
    return std::nullopt;
}

QString toJsonString(ProductionReferenceKind value) {
    switch (value) {
    case ProductionReferenceKind::Product: return QStringLiteral("product");
    case ProductionReferenceKind::Character: return QStringLiteral("character");
    case ProductionReferenceKind::Location: return QStringLiteral("location");
    case ProductionReferenceKind::Style: return QStringLiteral("style");
    }
    return QString();
}

std::optional<ProductionReferenceKind> fromJsonString_ProductionReferenceKind(const QString& value) {
    if (value == QStringLiteral("product")) return ProductionReferenceKind::Product;
    if (value == QStringLiteral("character")) return ProductionReferenceKind::Character;
    if (value == QStringLiteral("location")) return ProductionReferenceKind::Location;
    if (value == QStringLiteral("style")) return ProductionReferenceKind::Style;
    return std::nullopt;
}

QString toJsonString(ProductionCandidateResultAudioPlayback value) {
    switch (value) {
    case ProductionCandidateResultAudioPlayback::Embedded: return QStringLiteral("embedded");
    case ProductionCandidateResultAudioPlayback::Separate: return QStringLiteral("separate");
    }
    return QString();
}

std::optional<ProductionCandidateResultAudioPlayback> fromJsonString_ProductionCandidateResultAudioPlayback(const QString& value) {
    if (value == QStringLiteral("embedded")) return ProductionCandidateResultAudioPlayback::Embedded;
    if (value == QStringLiteral("separate")) return ProductionCandidateResultAudioPlayback::Separate;
    return std::nullopt;
}

QString toJsonString(CaptionWordKind value) {
    switch (value) {
    case CaptionWordKind::Word: return QStringLiteral("word");
    case CaptionWordKind::Filler: return QStringLiteral("filler");
    case CaptionWordKind::Pause: return QStringLiteral("pause");
    }
    return QString();
}

std::optional<CaptionWordKind> fromJsonString_CaptionWordKind(const QString& value) {
    if (value == QStringLiteral("word")) return CaptionWordKind::Word;
    if (value == QStringLiteral("filler")) return CaptionWordKind::Filler;
    if (value == QStringLiteral("pause")) return CaptionWordKind::Pause;
    return std::nullopt;
}

QString toJsonString(CaptionWordCue value) {
    switch (value) {
    case CaptionWordCue::Start: return QStringLiteral("start");
    case CaptionWordCue::Continue: return QStringLiteral("continue");
    }
    return QString();
}

std::optional<CaptionWordCue> fromJsonString_CaptionWordCue(const QString& value) {
    if (value == QStringLiteral("start")) return CaptionWordCue::Start;
    if (value == QStringLiteral("continue")) return CaptionWordCue::Continue;
    return std::nullopt;
}

QString toJsonString(ClipVersionLineDeliverySourceContextPace value) {
    switch (value) {
    case ClipVersionLineDeliverySourceContextPace::Slow: return QStringLiteral("slow");
    case ClipVersionLineDeliverySourceContextPace::Normal: return QStringLiteral("normal");
    case ClipVersionLineDeliverySourceContextPace::Fast: return QStringLiteral("fast");
    }
    return QString();
}

std::optional<ClipVersionLineDeliverySourceContextPace> fromJsonString_ClipVersionLineDeliverySourceContextPace(const QString& value) {
    if (value == QStringLiteral("slow")) return ClipVersionLineDeliverySourceContextPace::Slow;
    if (value == QStringLiteral("normal")) return ClipVersionLineDeliverySourceContextPace::Normal;
    if (value == QStringLiteral("fast")) return ClipVersionLineDeliverySourceContextPace::Fast;
    return std::nullopt;
}

QString toJsonString(MusicTask value) {
    switch (value) {
    case MusicTask::Text2music: return QStringLiteral("text2music");
    case MusicTask::Repaint: return QStringLiteral("repaint");
    case MusicTask::Lego: return QStringLiteral("lego");
    }
    return QString();
}

std::optional<MusicTask> fromJsonString_MusicTask(const QString& value) {
    if (value == QStringLiteral("text2music")) return MusicTask::Text2music;
    if (value == QStringLiteral("repaint")) return MusicTask::Repaint;
    if (value == QStringLiteral("lego")) return MusicTask::Lego;
    return std::nullopt;
}

QString toJsonString(MusicKeyTonic value) {
    switch (value) {
    case MusicKeyTonic::C: return QStringLiteral("C");
    case MusicKeyTonic::CSharp: return QStringLiteral("C#");
    case MusicKeyTonic::Db: return QStringLiteral("Db");
    case MusicKeyTonic::D: return QStringLiteral("D");
    case MusicKeyTonic::DSharp: return QStringLiteral("D#");
    case MusicKeyTonic::Eb: return QStringLiteral("Eb");
    case MusicKeyTonic::E: return QStringLiteral("E");
    case MusicKeyTonic::F: return QStringLiteral("F");
    case MusicKeyTonic::FSharp: return QStringLiteral("F#");
    case MusicKeyTonic::Gb: return QStringLiteral("Gb");
    case MusicKeyTonic::G: return QStringLiteral("G");
    case MusicKeyTonic::GSharp: return QStringLiteral("G#");
    case MusicKeyTonic::Ab: return QStringLiteral("Ab");
    case MusicKeyTonic::A: return QStringLiteral("A");
    case MusicKeyTonic::ASharp: return QStringLiteral("A#");
    case MusicKeyTonic::Bb: return QStringLiteral("Bb");
    case MusicKeyTonic::B: return QStringLiteral("B");
    }
    return QString();
}

std::optional<MusicKeyTonic> fromJsonString_MusicKeyTonic(const QString& value) {
    if (value == QStringLiteral("C")) return MusicKeyTonic::C;
    if (value == QStringLiteral("C#")) return MusicKeyTonic::CSharp;
    if (value == QStringLiteral("Db")) return MusicKeyTonic::Db;
    if (value == QStringLiteral("D")) return MusicKeyTonic::D;
    if (value == QStringLiteral("D#")) return MusicKeyTonic::DSharp;
    if (value == QStringLiteral("Eb")) return MusicKeyTonic::Eb;
    if (value == QStringLiteral("E")) return MusicKeyTonic::E;
    if (value == QStringLiteral("F")) return MusicKeyTonic::F;
    if (value == QStringLiteral("F#")) return MusicKeyTonic::FSharp;
    if (value == QStringLiteral("Gb")) return MusicKeyTonic::Gb;
    if (value == QStringLiteral("G")) return MusicKeyTonic::G;
    if (value == QStringLiteral("G#")) return MusicKeyTonic::GSharp;
    if (value == QStringLiteral("Ab")) return MusicKeyTonic::Ab;
    if (value == QStringLiteral("A")) return MusicKeyTonic::A;
    if (value == QStringLiteral("A#")) return MusicKeyTonic::ASharp;
    if (value == QStringLiteral("Bb")) return MusicKeyTonic::Bb;
    if (value == QStringLiteral("B")) return MusicKeyTonic::B;
    return std::nullopt;
}

QString toJsonString(MusicKeyMode value) {
    switch (value) {
    case MusicKeyMode::Major: return QStringLiteral("major");
    case MusicKeyMode::Minor: return QStringLiteral("minor");
    }
    return QString();
}

std::optional<MusicKeyMode> fromJsonString_MusicKeyMode(const QString& value) {
    if (value == QStringLiteral("major")) return MusicKeyMode::Major;
    if (value == QStringLiteral("minor")) return MusicKeyMode::Minor;
    return std::nullopt;
}

QString toJsonString(TimelineClipBlendMode value) {
    switch (value) {
    case TimelineClipBlendMode::Normal: return QStringLiteral("normal");
    case TimelineClipBlendMode::Multiply: return QStringLiteral("multiply");
    case TimelineClipBlendMode::Screen: return QStringLiteral("screen");
    case TimelineClipBlendMode::Overlay: return QStringLiteral("overlay");
    case TimelineClipBlendMode::Darken: return QStringLiteral("darken");
    case TimelineClipBlendMode::Lighten: return QStringLiteral("lighten");
    case TimelineClipBlendMode::ColorDodge: return QStringLiteral("color-dodge");
    case TimelineClipBlendMode::ColorBurn: return QStringLiteral("color-burn");
    case TimelineClipBlendMode::HardLight: return QStringLiteral("hard-light");
    case TimelineClipBlendMode::SoftLight: return QStringLiteral("soft-light");
    case TimelineClipBlendMode::Difference: return QStringLiteral("difference");
    case TimelineClipBlendMode::Exclusion: return QStringLiteral("exclusion");
    case TimelineClipBlendMode::Add: return QStringLiteral("add");
    }
    return QString();
}

std::optional<TimelineClipBlendMode> fromJsonString_TimelineClipBlendMode(const QString& value) {
    if (value == QStringLiteral("normal")) return TimelineClipBlendMode::Normal;
    if (value == QStringLiteral("multiply")) return TimelineClipBlendMode::Multiply;
    if (value == QStringLiteral("screen")) return TimelineClipBlendMode::Screen;
    if (value == QStringLiteral("overlay")) return TimelineClipBlendMode::Overlay;
    if (value == QStringLiteral("darken")) return TimelineClipBlendMode::Darken;
    if (value == QStringLiteral("lighten")) return TimelineClipBlendMode::Lighten;
    if (value == QStringLiteral("color-dodge")) return TimelineClipBlendMode::ColorDodge;
    if (value == QStringLiteral("color-burn")) return TimelineClipBlendMode::ColorBurn;
    if (value == QStringLiteral("hard-light")) return TimelineClipBlendMode::HardLight;
    if (value == QStringLiteral("soft-light")) return TimelineClipBlendMode::SoftLight;
    if (value == QStringLiteral("difference")) return TimelineClipBlendMode::Difference;
    if (value == QStringLiteral("exclusion")) return TimelineClipBlendMode::Exclusion;
    if (value == QStringLiteral("add")) return TimelineClipBlendMode::Add;
    return std::nullopt;
}

QString toJsonString(ClipFadeShapeEnum value) {
    switch (value) {
    case ClipFadeShapeEnum::Linear: return QStringLiteral("linear");
    case ClipFadeShapeEnum::SCurve: return QStringLiteral("sCurve");
    case ClipFadeShapeEnum::Plus3dB: return QStringLiteral("plus3dB");
    case ClipFadeShapeEnum::Minus3dB: return QStringLiteral("minus3dB");
    }
    return QString();
}

std::optional<ClipFadeShapeEnum> fromJsonString_ClipFadeShapeEnum(const QString& value) {
    if (value == QStringLiteral("linear")) return ClipFadeShapeEnum::Linear;
    if (value == QStringLiteral("sCurve")) return ClipFadeShapeEnum::SCurve;
    if (value == QStringLiteral("plus3dB")) return ClipFadeShapeEnum::Plus3dB;
    if (value == QStringLiteral("minus3dB")) return ClipFadeShapeEnum::Minus3dB;
    return std::nullopt;
}

QString toJsonString(ClipAudioRole value) {
    switch (value) {
    case ClipAudioRole::Dialogue: return QStringLiteral("dialogue");
    case ClipAudioRole::Music: return QStringLiteral("music");
    case ClipAudioRole::Sfx: return QStringLiteral("sfx");
    case ClipAudioRole::Ambience: return QStringLiteral("ambience");
    }
    return QString();
}

std::optional<ClipAudioRole> fromJsonString_ClipAudioRole(const QString& value) {
    if (value == QStringLiteral("dialogue")) return ClipAudioRole::Dialogue;
    if (value == QStringLiteral("music")) return ClipAudioRole::Music;
    if (value == QStringLiteral("sfx")) return ClipAudioRole::Sfx;
    if (value == QStringLiteral("ambience")) return ClipAudioRole::Ambience;
    return std::nullopt;
}

QString toJsonString(ClipLayoutFlexDirection value) {
    switch (value) {
    case ClipLayoutFlexDirection::Row: return QStringLiteral("row");
    case ClipLayoutFlexDirection::Column: return QStringLiteral("column");
    }
    return QString();
}

std::optional<ClipLayoutFlexDirection> fromJsonString_ClipLayoutFlexDirection(const QString& value) {
    if (value == QStringLiteral("row")) return ClipLayoutFlexDirection::Row;
    if (value == QStringLiteral("column")) return ClipLayoutFlexDirection::Column;
    return std::nullopt;
}

QString toJsonString(ClipLayoutJustifyContent value) {
    switch (value) {
    case ClipLayoutJustifyContent::FlexStart: return QStringLiteral("flex-start");
    case ClipLayoutJustifyContent::FlexEnd: return QStringLiteral("flex-end");
    case ClipLayoutJustifyContent::Center: return QStringLiteral("center");
    case ClipLayoutJustifyContent::SpaceBetween: return QStringLiteral("space-between");
    case ClipLayoutJustifyContent::SpaceAround: return QStringLiteral("space-around");
    case ClipLayoutJustifyContent::SpaceEvenly: return QStringLiteral("space-evenly");
    }
    return QString();
}

std::optional<ClipLayoutJustifyContent> fromJsonString_ClipLayoutJustifyContent(const QString& value) {
    if (value == QStringLiteral("flex-start")) return ClipLayoutJustifyContent::FlexStart;
    if (value == QStringLiteral("flex-end")) return ClipLayoutJustifyContent::FlexEnd;
    if (value == QStringLiteral("center")) return ClipLayoutJustifyContent::Center;
    if (value == QStringLiteral("space-between")) return ClipLayoutJustifyContent::SpaceBetween;
    if (value == QStringLiteral("space-around")) return ClipLayoutJustifyContent::SpaceAround;
    if (value == QStringLiteral("space-evenly")) return ClipLayoutJustifyContent::SpaceEvenly;
    return std::nullopt;
}

QString toJsonString(ClipLayoutAlignItems value) {
    switch (value) {
    case ClipLayoutAlignItems::FlexStart: return QStringLiteral("flex-start");
    case ClipLayoutAlignItems::FlexEnd: return QStringLiteral("flex-end");
    case ClipLayoutAlignItems::Center: return QStringLiteral("center");
    case ClipLayoutAlignItems::Stretch: return QStringLiteral("stretch");
    case ClipLayoutAlignItems::Baseline: return QStringLiteral("baseline");
    }
    return QString();
}

std::optional<ClipLayoutAlignItems> fromJsonString_ClipLayoutAlignItems(const QString& value) {
    if (value == QStringLiteral("flex-start")) return ClipLayoutAlignItems::FlexStart;
    if (value == QStringLiteral("flex-end")) return ClipLayoutAlignItems::FlexEnd;
    if (value == QStringLiteral("center")) return ClipLayoutAlignItems::Center;
    if (value == QStringLiteral("stretch")) return ClipLayoutAlignItems::Stretch;
    if (value == QStringLiteral("baseline")) return ClipLayoutAlignItems::Baseline;
    return std::nullopt;
}

QString toJsonString(ClipLayoutFlexWrap value) {
    switch (value) {
    case ClipLayoutFlexWrap::Nowrap: return QStringLiteral("nowrap");
    case ClipLayoutFlexWrap::Wrap: return QStringLiteral("wrap");
    case ClipLayoutFlexWrap::WrapReverse: return QStringLiteral("wrap-reverse");
    }
    return QString();
}

std::optional<ClipLayoutFlexWrap> fromJsonString_ClipLayoutFlexWrap(const QString& value) {
    if (value == QStringLiteral("nowrap")) return ClipLayoutFlexWrap::Nowrap;
    if (value == QStringLiteral("wrap")) return ClipLayoutFlexWrap::Wrap;
    if (value == QStringLiteral("wrap-reverse")) return ClipLayoutFlexWrap::WrapReverse;
    return std::nullopt;
}

QString toJsonString(ClipFlexItemPosition value) {
    switch (value) {
    case ClipFlexItemPosition::Relative: return QStringLiteral("relative");
    case ClipFlexItemPosition::Absolute: return QStringLiteral("absolute");
    }
    return QString();
}

std::optional<ClipFlexItemPosition> fromJsonString_ClipFlexItemPosition(const QString& value) {
    if (value == QStringLiteral("relative")) return ClipFlexItemPosition::Relative;
    if (value == QStringLiteral("absolute")) return ClipFlexItemPosition::Absolute;
    return std::nullopt;
}

QString toJsonString(EffectMaskMode value) {
    switch (value) {
    case EffectMaskMode::Add: return QStringLiteral("add");
    case EffectMaskMode::Subtract: return QStringLiteral("subtract");
    case EffectMaskMode::Intersect: return QStringLiteral("intersect");
    }
    return QString();
}

std::optional<EffectMaskMode> fromJsonString_EffectMaskMode(const QString& value) {
    if (value == QStringLiteral("add")) return EffectMaskMode::Add;
    if (value == QStringLiteral("subtract")) return EffectMaskMode::Subtract;
    if (value == QStringLiteral("intersect")) return EffectMaskMode::Intersect;
    return std::nullopt;
}

QString toJsonString(ClipStylizeEffectMode value) {
    switch (value) {
    case ClipStylizeEffectMode::RgbSplit: return QStringLiteral("rgbSplit");
    case ClipStylizeEffectMode::RadialBlur: return QStringLiteral("radialBlur");
    case ClipStylizeEffectMode::ZoomBlur: return QStringLiteral("zoomBlur");
    case ClipStylizeEffectMode::Turbulence: return QStringLiteral("turbulence");
    case ClipStylizeEffectMode::Glitch: return QStringLiteral("glitch");
    case ClipStylizeEffectMode::Halftone: return QStringLiteral("halftone");
    case ClipStylizeEffectMode::Dither: return QStringLiteral("dither");
    case ClipStylizeEffectMode::LightRays: return QStringLiteral("lightRays");
    case ClipStylizeEffectMode::LensFlare: return QStringLiteral("lensFlare");
    case ClipStylizeEffectMode::InnerShadow: return QStringLiteral("innerShadow");
    case ClipStylizeEffectMode::InnerGlow: return QStringLiteral("innerGlow");
    case ClipStylizeEffectMode::EdgeHighlight: return QStringLiteral("edgeHighlight");
    case ClipStylizeEffectMode::Displacement: return QStringLiteral("displacement");
    case ClipStylizeEffectMode::GradientWipe: return QStringLiteral("gradientWipe");
    case ClipStylizeEffectMode::LightLeakOverlay: return QStringLiteral("lightLeakOverlay");
    }
    return QString();
}

std::optional<ClipStylizeEffectMode> fromJsonString_ClipStylizeEffectMode(const QString& value) {
    if (value == QStringLiteral("rgbSplit")) return ClipStylizeEffectMode::RgbSplit;
    if (value == QStringLiteral("radialBlur")) return ClipStylizeEffectMode::RadialBlur;
    if (value == QStringLiteral("zoomBlur")) return ClipStylizeEffectMode::ZoomBlur;
    if (value == QStringLiteral("turbulence")) return ClipStylizeEffectMode::Turbulence;
    if (value == QStringLiteral("glitch")) return ClipStylizeEffectMode::Glitch;
    if (value == QStringLiteral("halftone")) return ClipStylizeEffectMode::Halftone;
    if (value == QStringLiteral("dither")) return ClipStylizeEffectMode::Dither;
    if (value == QStringLiteral("lightRays")) return ClipStylizeEffectMode::LightRays;
    if (value == QStringLiteral("lensFlare")) return ClipStylizeEffectMode::LensFlare;
    if (value == QStringLiteral("innerShadow")) return ClipStylizeEffectMode::InnerShadow;
    if (value == QStringLiteral("innerGlow")) return ClipStylizeEffectMode::InnerGlow;
    if (value == QStringLiteral("edgeHighlight")) return ClipStylizeEffectMode::EdgeHighlight;
    if (value == QStringLiteral("displacement")) return ClipStylizeEffectMode::Displacement;
    if (value == QStringLiteral("gradientWipe")) return ClipStylizeEffectMode::GradientWipe;
    if (value == QStringLiteral("lightLeakOverlay")) return ClipStylizeEffectMode::LightLeakOverlay;
    return std::nullopt;
}

QString toJsonString(ClipGeneratorEffectMode value) {
    switch (value) {
    case ClipGeneratorEffectMode::Noise: return QStringLiteral("noise");
    case ClipGeneratorEffectMode::Fractal: return QStringLiteral("fractal");
    case ClipGeneratorEffectMode::ConicGradient: return QStringLiteral("conicGradient");
    case ClipGeneratorEffectMode::MeshGradient: return QStringLiteral("meshGradient");
    case ClipGeneratorEffectMode::GradientField: return QStringLiteral("gradientField");
    case ClipGeneratorEffectMode::Particles: return QStringLiteral("particles");
    case ClipGeneratorEffectMode::LightLeak: return QStringLiteral("lightLeak");
    case ClipGeneratorEffectMode::GridPattern: return QStringLiteral("gridPattern");
    }
    return QString();
}

std::optional<ClipGeneratorEffectMode> fromJsonString_ClipGeneratorEffectMode(const QString& value) {
    if (value == QStringLiteral("noise")) return ClipGeneratorEffectMode::Noise;
    if (value == QStringLiteral("fractal")) return ClipGeneratorEffectMode::Fractal;
    if (value == QStringLiteral("conicGradient")) return ClipGeneratorEffectMode::ConicGradient;
    if (value == QStringLiteral("meshGradient")) return ClipGeneratorEffectMode::MeshGradient;
    if (value == QStringLiteral("gradientField")) return ClipGeneratorEffectMode::GradientField;
    if (value == QStringLiteral("particles")) return ClipGeneratorEffectMode::Particles;
    if (value == QStringLiteral("lightLeak")) return ClipGeneratorEffectMode::LightLeak;
    if (value == QStringLiteral("gridPattern")) return ClipGeneratorEffectMode::GridPattern;
    return std::nullopt;
}

QString toJsonString(ClipTransitionOption0GradientWipeMap value) {
    switch (value) {
    case ClipTransitionOption0GradientWipeMap::Linear: return QStringLiteral("linear");
    case ClipTransitionOption0GradientWipeMap::Radial: return QStringLiteral("radial");
    case ClipTransitionOption0GradientWipeMap::Noise: return QStringLiteral("noise");
    }
    return QString();
}

std::optional<ClipTransitionOption0GradientWipeMap> fromJsonString_ClipTransitionOption0GradientWipeMap(const QString& value) {
    if (value == QStringLiteral("linear")) return ClipTransitionOption0GradientWipeMap::Linear;
    if (value == QStringLiteral("radial")) return ClipTransitionOption0GradientWipeMap::Radial;
    if (value == QStringLiteral("noise")) return ClipTransitionOption0GradientWipeMap::Noise;
    return std::nullopt;
}

QString toJsonString(ClipTextStyleAlign value) {
    switch (value) {
    case ClipTextStyleAlign::Left: return QStringLiteral("left");
    case ClipTextStyleAlign::Center: return QStringLiteral("center");
    case ClipTextStyleAlign::Right: return QStringLiteral("right");
    }
    return QString();
}

std::optional<ClipTextStyleAlign> fromJsonString_ClipTextStyleAlign(const QString& value) {
    if (value == QStringLiteral("left")) return ClipTextStyleAlign::Left;
    if (value == QStringLiteral("center")) return ClipTextStyleAlign::Center;
    if (value == QStringLiteral("right")) return ClipTextStyleAlign::Right;
    return std::nullopt;
}

QString toJsonString(ClipModel3DCameraMode value) {
    switch (value) {
    case ClipModel3DCameraMode::Orbit: return QStringLiteral("orbit");
    case ClipModel3DCameraMode::Scene: return QStringLiteral("scene");
    case ClipModel3DCameraMode::Free: return QStringLiteral("free");
    }
    return QString();
}

std::optional<ClipModel3DCameraMode> fromJsonString_ClipModel3DCameraMode(const QString& value) {
    if (value == QStringLiteral("orbit")) return ClipModel3DCameraMode::Orbit;
    if (value == QStringLiteral("scene")) return ClipModel3DCameraMode::Scene;
    if (value == QStringLiteral("free")) return ClipModel3DCameraMode::Free;
    return std::nullopt;
}

QString toJsonString(ClipModel3DStyleLighting value) {
    switch (value) {
    case ClipModel3DStyleLighting::Studio: return QStringLiteral("studio");
    case ClipModel3DStyleLighting::Soft: return QStringLiteral("soft");
    case ClipModel3DStyleLighting::Flat: return QStringLiteral("flat");
    }
    return QString();
}

std::optional<ClipModel3DStyleLighting> fromJsonString_ClipModel3DStyleLighting(const QString& value) {
    if (value == QStringLiteral("studio")) return ClipModel3DStyleLighting::Studio;
    if (value == QStringLiteral("soft")) return ClipModel3DStyleLighting::Soft;
    if (value == QStringLiteral("flat")) return ClipModel3DStyleLighting::Flat;
    return std::nullopt;
}

QString toJsonString(ClipModel3DStyleReferencePass value) {
    switch (value) {
    case ClipModel3DStyleReferencePass::Clay: return QStringLiteral("clay");
    case ClipModel3DStyleReferencePass::Depth: return QStringLiteral("depth");
    case ClipModel3DStyleReferencePass::Normal: return QStringLiteral("normal");
    }
    return QString();
}

std::optional<ClipModel3DStyleReferencePass> fromJsonString_ClipModel3DStyleReferencePass(const QString& value) {
    if (value == QStringLiteral("clay")) return ClipModel3DStyleReferencePass::Clay;
    if (value == QStringLiteral("depth")) return ClipModel3DStyleReferencePass::Depth;
    if (value == QStringLiteral("normal")) return ClipModel3DStyleReferencePass::Normal;
    return std::nullopt;
}

QString toJsonString(ClipAnimationRole value) {
    switch (value) {
    case ClipAnimationRole::In: return QStringLiteral("in");
    case ClipAnimationRole::Out: return QStringLiteral("out");
    case ClipAnimationRole::Emphasis: return QStringLiteral("emphasis");
    case ClipAnimationRole::Loop: return QStringLiteral("loop");
    }
    return QString();
}

std::optional<ClipAnimationRole> fromJsonString_ClipAnimationRole(const QString& value) {
    if (value == QStringLiteral("in")) return ClipAnimationRole::In;
    if (value == QStringLiteral("out")) return ClipAnimationRole::Out;
    if (value == QStringLiteral("emphasis")) return ClipAnimationRole::Emphasis;
    if (value == QStringLiteral("loop")) return ClipAnimationRole::Loop;
    return std::nullopt;
}

QString toJsonString(ClipAnimationBeatScope value) {
    switch (value) {
    case ClipAnimationBeatScope::Clip: return QStringLiteral("clip");
    case ClipAnimationBeatScope::Sequence: return QStringLiteral("sequence");
    }
    return QString();
}

std::optional<ClipAnimationBeatScope> fromJsonString_ClipAnimationBeatScope(const QString& value) {
    if (value == QStringLiteral("clip")) return ClipAnimationBeatScope::Clip;
    if (value == QStringLiteral("sequence")) return ClipAnimationBeatScope::Sequence;
    return std::nullopt;
}

QString toJsonString(CustomClipAnimationTimeBase value) {
    switch (value) {
    case CustomClipAnimationTimeBase::Clip: return QStringLiteral("clip");
    case CustomClipAnimationTimeBase::Source: return QStringLiteral("source");
    }
    return QString();
}

std::optional<CustomClipAnimationTimeBase> fromJsonString_CustomClipAnimationTimeBase(const QString& value) {
    if (value == QStringLiteral("clip")) return CustomClipAnimationTimeBase::Clip;
    if (value == QStringLiteral("source")) return CustomClipAnimationTimeBase::Source;
    return std::nullopt;
}

QString toJsonString(ClipAnimationStaggerFrom value) {
    switch (value) {
    case ClipAnimationStaggerFrom::Start: return QStringLiteral("start");
    case ClipAnimationStaggerFrom::End: return QStringLiteral("end");
    case ClipAnimationStaggerFrom::Center: return QStringLiteral("center");
    }
    return QString();
}

std::optional<ClipAnimationStaggerFrom> fromJsonString_ClipAnimationStaggerFrom(const QString& value) {
    if (value == QStringLiteral("start")) return ClipAnimationStaggerFrom::Start;
    if (value == QStringLiteral("end")) return ClipAnimationStaggerFrom::End;
    if (value == QStringLiteral("center")) return ClipAnimationStaggerFrom::Center;
    return std::nullopt;
}

QString toJsonString(TimelineClipAnimationLinksItemOption0Target value) {
    switch (value) {
    case TimelineClipAnimationLinksItemOption0Target::PositionX: return QStringLiteral("positionX");
    case TimelineClipAnimationLinksItemOption0Target::PositionY: return QStringLiteral("positionY");
    case TimelineClipAnimationLinksItemOption0Target::Scale: return QStringLiteral("scale");
    case TimelineClipAnimationLinksItemOption0Target::Rotation: return QStringLiteral("rotation");
    case TimelineClipAnimationLinksItemOption0Target::Opacity: return QStringLiteral("opacity");
    }
    return QString();
}

std::optional<TimelineClipAnimationLinksItemOption0Target> fromJsonString_TimelineClipAnimationLinksItemOption0Target(const QString& value) {
    if (value == QStringLiteral("positionX")) return TimelineClipAnimationLinksItemOption0Target::PositionX;
    if (value == QStringLiteral("positionY")) return TimelineClipAnimationLinksItemOption0Target::PositionY;
    if (value == QStringLiteral("scale")) return TimelineClipAnimationLinksItemOption0Target::Scale;
    if (value == QStringLiteral("rotation")) return TimelineClipAnimationLinksItemOption0Target::Rotation;
    if (value == QStringLiteral("opacity")) return TimelineClipAnimationLinksItemOption0Target::Opacity;
    return std::nullopt;
}

QString toJsonString(TimelineClipAnimationLinksItemOption0Source value) {
    switch (value) {
    case TimelineClipAnimationLinksItemOption0Source::PositionX: return QStringLiteral("positionX");
    case TimelineClipAnimationLinksItemOption0Source::PositionY: return QStringLiteral("positionY");
    case TimelineClipAnimationLinksItemOption0Source::Scale: return QStringLiteral("scale");
    case TimelineClipAnimationLinksItemOption0Source::Rotation: return QStringLiteral("rotation");
    case TimelineClipAnimationLinksItemOption0Source::Opacity: return QStringLiteral("opacity");
    }
    return QString();
}

std::optional<TimelineClipAnimationLinksItemOption0Source> fromJsonString_TimelineClipAnimationLinksItemOption0Source(const QString& value) {
    if (value == QStringLiteral("positionX")) return TimelineClipAnimationLinksItemOption0Source::PositionX;
    if (value == QStringLiteral("positionY")) return TimelineClipAnimationLinksItemOption0Source::PositionY;
    if (value == QStringLiteral("scale")) return TimelineClipAnimationLinksItemOption0Source::Scale;
    if (value == QStringLiteral("rotation")) return TimelineClipAnimationLinksItemOption0Source::Rotation;
    if (value == QStringLiteral("opacity")) return TimelineClipAnimationLinksItemOption0Source::Opacity;
    return std::nullopt;
}

QString toJsonString(TimelineClipAnimationLinksItemOption1Target value) {
    switch (value) {
    case TimelineClipAnimationLinksItemOption1Target::PositionX: return QStringLiteral("positionX");
    case TimelineClipAnimationLinksItemOption1Target::PositionY: return QStringLiteral("positionY");
    case TimelineClipAnimationLinksItemOption1Target::Scale: return QStringLiteral("scale");
    case TimelineClipAnimationLinksItemOption1Target::Rotation: return QStringLiteral("rotation");
    case TimelineClipAnimationLinksItemOption1Target::Opacity: return QStringLiteral("opacity");
    }
    return QString();
}

std::optional<TimelineClipAnimationLinksItemOption1Target> fromJsonString_TimelineClipAnimationLinksItemOption1Target(const QString& value) {
    if (value == QStringLiteral("positionX")) return TimelineClipAnimationLinksItemOption1Target::PositionX;
    if (value == QStringLiteral("positionY")) return TimelineClipAnimationLinksItemOption1Target::PositionY;
    if (value == QStringLiteral("scale")) return TimelineClipAnimationLinksItemOption1Target::Scale;
    if (value == QStringLiteral("rotation")) return TimelineClipAnimationLinksItemOption1Target::Rotation;
    if (value == QStringLiteral("opacity")) return TimelineClipAnimationLinksItemOption1Target::Opacity;
    return std::nullopt;
}

QString toJsonString(ClipGeneratedMatteStatus value) {
    switch (value) {
    case ClipGeneratedMatteStatus::Ready: return QStringLiteral("ready");
    case ClipGeneratedMatteStatus::Generating: return QStringLiteral("generating");
    case ClipGeneratedMatteStatus::Failed: return QStringLiteral("failed");
    }
    return QString();
}

std::optional<ClipGeneratedMatteStatus> fromJsonString_ClipGeneratedMatteStatus(const QString& value) {
    if (value == QStringLiteral("ready")) return ClipGeneratedMatteStatus::Ready;
    if (value == QStringLiteral("generating")) return ClipGeneratedMatteStatus::Generating;
    if (value == QStringLiteral("failed")) return ClipGeneratedMatteStatus::Failed;
    return std::nullopt;
}

QString toJsonString(TrackBindingMode value) {
    switch (value) {
    case TrackBindingMode::Position: return QStringLiteral("position");
    case TrackBindingMode::PositionScale: return QStringLiteral("position_scale");
    case TrackBindingMode::Transform: return QStringLiteral("transform");
    case TrackBindingMode::Mask: return QStringLiteral("mask");
    case TrackBindingMode::EffectRegion: return QStringLiteral("effect_region");
    case TrackBindingMode::Reframe: return QStringLiteral("reframe");
    }
    return QString();
}

std::optional<TrackBindingMode> fromJsonString_TrackBindingMode(const QString& value) {
    if (value == QStringLiteral("position")) return TrackBindingMode::Position;
    if (value == QStringLiteral("position_scale")) return TrackBindingMode::PositionScale;
    if (value == QStringLiteral("transform")) return TrackBindingMode::Transform;
    if (value == QStringLiteral("mask")) return TrackBindingMode::Mask;
    if (value == QStringLiteral("effect_region")) return TrackBindingMode::EffectRegion;
    if (value == QStringLiteral("reframe")) return TrackBindingMode::Reframe;
    return std::nullopt;
}

QString toJsonString(ClipReframeMode value) {
    switch (value) {
    case ClipReframeMode::Center: return QStringLiteral("center");
    case ClipReframeMode::Auto: return QStringLiteral("auto");
    case ClipReframeMode::Track: return QStringLiteral("track");
    }
    return QString();
}

std::optional<ClipReframeMode> fromJsonString_ClipReframeMode(const QString& value) {
    if (value == QStringLiteral("center")) return ClipReframeMode::Center;
    if (value == QStringLiteral("auto")) return ClipReframeMode::Auto;
    if (value == QStringLiteral("track")) return ClipReframeMode::Track;
    return std::nullopt;
}

QString toJsonString(MidiControllerKind value) {
    switch (value) {
    case MidiControllerKind::Cc: return QStringLiteral("cc");
    case MidiControllerKind::PitchBend: return QStringLiteral("pitchBend");
    case MidiControllerKind::ChannelPressure: return QStringLiteral("channelPressure");
    case MidiControllerKind::PolyPressure: return QStringLiteral("polyPressure");
    }
    return QString();
}

std::optional<MidiControllerKind> fromJsonString_MidiControllerKind(const QString& value) {
    if (value == QStringLiteral("cc")) return MidiControllerKind::Cc;
    if (value == QStringLiteral("pitchBend")) return MidiControllerKind::PitchBend;
    if (value == QStringLiteral("channelPressure")) return MidiControllerKind::ChannelPressure;
    if (value == QStringLiteral("polyPressure")) return MidiControllerKind::PolyPressure;
    return std::nullopt;
}

QString toJsonString(MidiControllerLaneInterpolation value) {
    switch (value) {
    case MidiControllerLaneInterpolation::Linear: return QStringLiteral("linear");
    case MidiControllerLaneInterpolation::Step: return QStringLiteral("step");
    }
    return QString();
}

std::optional<MidiControllerLaneInterpolation> fromJsonString_MidiControllerLaneInterpolation(const QString& value) {
    if (value == QStringLiteral("linear")) return MidiControllerLaneInterpolation::Linear;
    if (value == QStringLiteral("step")) return MidiControllerLaneInterpolation::Step;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyStyle value) {
    switch (value) {
    case ClipHarmonyStyle::Off: return QStringLiteral("off");
    case ClipHarmonyStyle::Arp: return QStringLiteral("arp");
    case ClipHarmonyStyle::Comp: return QStringLiteral("comp");
    }
    return QString();
}

std::optional<ClipHarmonyStyle> fromJsonString_ClipHarmonyStyle(const QString& value) {
    if (value == QStringLiteral("off")) return ClipHarmonyStyle::Off;
    if (value == QStringLiteral("arp")) return ClipHarmonyStyle::Arp;
    if (value == QStringLiteral("comp")) return ClipHarmonyStyle::Comp;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyInput value) {
    switch (value) {
    case ClipHarmonyInput::Chords: return QStringLiteral("chords");
    case ClipHarmonyInput::Notes: return QStringLiteral("notes");
    }
    return QString();
}

std::optional<ClipHarmonyInput> fromJsonString_ClipHarmonyInput(const QString& value) {
    if (value == QStringLiteral("chords")) return ClipHarmonyInput::Chords;
    if (value == QStringLiteral("notes")) return ClipHarmonyInput::Notes;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyOrder value) {
    switch (value) {
    case ClipHarmonyOrder::Up: return QStringLiteral("up");
    case ClipHarmonyOrder::Down: return QStringLiteral("down");
    case ClipHarmonyOrder::Updown: return QStringLiteral("updown");
    case ClipHarmonyOrder::Played: return QStringLiteral("played");
    case ClipHarmonyOrder::Random: return QStringLiteral("random");
    }
    return QString();
}

std::optional<ClipHarmonyOrder> fromJsonString_ClipHarmonyOrder(const QString& value) {
    if (value == QStringLiteral("up")) return ClipHarmonyOrder::Up;
    if (value == QStringLiteral("down")) return ClipHarmonyOrder::Down;
    if (value == QStringLiteral("updown")) return ClipHarmonyOrder::Updown;
    if (value == QStringLiteral("played")) return ClipHarmonyOrder::Played;
    if (value == QStringLiteral("random")) return ClipHarmonyOrder::Random;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyStrumDirection value) {
    switch (value) {
    case ClipHarmonyStrumDirection::Up: return QStringLiteral("up");
    case ClipHarmonyStrumDirection::Down: return QStringLiteral("down");
    case ClipHarmonyStrumDirection::Alt: return QStringLiteral("alt");
    }
    return QString();
}

std::optional<ClipHarmonyStrumDirection> fromJsonString_ClipHarmonyStrumDirection(const QString& value) {
    if (value == QStringLiteral("up")) return ClipHarmonyStrumDirection::Up;
    if (value == QStringLiteral("down")) return ClipHarmonyStrumDirection::Down;
    if (value == QStringLiteral("alt")) return ClipHarmonyStrumDirection::Alt;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyVoicing value) {
    switch (value) {
    case ClipHarmonyVoicing::Close: return QStringLiteral("close");
    case ClipHarmonyVoicing::Drop2: return QStringLiteral("drop2");
    case ClipHarmonyVoicing::Drop24: return QStringLiteral("drop24");
    case ClipHarmonyVoicing::Open: return QStringLiteral("open");
    }
    return QString();
}

std::optional<ClipHarmonyVoicing> fromJsonString_ClipHarmonyVoicing(const QString& value) {
    if (value == QStringLiteral("close")) return ClipHarmonyVoicing::Close;
    if (value == QStringLiteral("drop2")) return ClipHarmonyVoicing::Drop2;
    if (value == QStringLiteral("drop24")) return ClipHarmonyVoicing::Drop24;
    if (value == QStringLiteral("open")) return ClipHarmonyVoicing::Open;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyScale value) {
    switch (value) {
    case ClipHarmonyScale::Off: return QStringLiteral("off");
    case ClipHarmonyScale::Key: return QStringLiteral("key");
    case ClipHarmonyScale::Chords: return QStringLiteral("chords");
    }
    return QString();
}

std::optional<ClipHarmonyScale> fromJsonString_ClipHarmonyScale(const QString& value) {
    if (value == QStringLiteral("off")) return ClipHarmonyScale::Off;
    if (value == QStringLiteral("key")) return ClipHarmonyScale::Key;
    if (value == QStringLiteral("chords")) return ClipHarmonyScale::Chords;
    return std::nullopt;
}

QString toJsonString(ClipHarmonyScaleType value) {
    switch (value) {
    case ClipHarmonyScaleType::Auto: return QStringLiteral("auto");
    case ClipHarmonyScaleType::Major: return QStringLiteral("major");
    case ClipHarmonyScaleType::Minor: return QStringLiteral("minor");
    case ClipHarmonyScaleType::Dorian: return QStringLiteral("dorian");
    case ClipHarmonyScaleType::Mixolydian: return QStringLiteral("mixolydian");
    case ClipHarmonyScaleType::Phrygian: return QStringLiteral("phrygian");
    case ClipHarmonyScaleType::Lydian: return QStringLiteral("lydian");
    case ClipHarmonyScaleType::Locrian: return QStringLiteral("locrian");
    case ClipHarmonyScaleType::HarmMinor: return QStringLiteral("harmMinor");
    case ClipHarmonyScaleType::MelMinor: return QStringLiteral("melMinor");
    case ClipHarmonyScaleType::PhrygDom: return QStringLiteral("phrygDom");
    case ClipHarmonyScaleType::LydDom: return QStringLiteral("lydDom");
    case ClipHarmonyScaleType::Locrian2: return QStringLiteral("locrian2");
    case ClipHarmonyScaleType::Altered: return QStringLiteral("altered");
    case ClipHarmonyScaleType::WholeTone: return QStringLiteral("wholeTone");
    case ClipHarmonyScaleType::DimHW: return QStringLiteral("dimHW");
    case ClipHarmonyScaleType::DimWH: return QStringLiteral("dimWH");
    case ClipHarmonyScaleType::MajPent: return QStringLiteral("majPent");
    case ClipHarmonyScaleType::MinPent: return QStringLiteral("minPent");
    case ClipHarmonyScaleType::Blues: return QStringLiteral("blues");
    }
    return QString();
}

std::optional<ClipHarmonyScaleType> fromJsonString_ClipHarmonyScaleType(const QString& value) {
    if (value == QStringLiteral("auto")) return ClipHarmonyScaleType::Auto;
    if (value == QStringLiteral("major")) return ClipHarmonyScaleType::Major;
    if (value == QStringLiteral("minor")) return ClipHarmonyScaleType::Minor;
    if (value == QStringLiteral("dorian")) return ClipHarmonyScaleType::Dorian;
    if (value == QStringLiteral("mixolydian")) return ClipHarmonyScaleType::Mixolydian;
    if (value == QStringLiteral("phrygian")) return ClipHarmonyScaleType::Phrygian;
    if (value == QStringLiteral("lydian")) return ClipHarmonyScaleType::Lydian;
    if (value == QStringLiteral("locrian")) return ClipHarmonyScaleType::Locrian;
    if (value == QStringLiteral("harmMinor")) return ClipHarmonyScaleType::HarmMinor;
    if (value == QStringLiteral("melMinor")) return ClipHarmonyScaleType::MelMinor;
    if (value == QStringLiteral("phrygDom")) return ClipHarmonyScaleType::PhrygDom;
    if (value == QStringLiteral("lydDom")) return ClipHarmonyScaleType::LydDom;
    if (value == QStringLiteral("locrian2")) return ClipHarmonyScaleType::Locrian2;
    if (value == QStringLiteral("altered")) return ClipHarmonyScaleType::Altered;
    if (value == QStringLiteral("wholeTone")) return ClipHarmonyScaleType::WholeTone;
    if (value == QStringLiteral("dimHW")) return ClipHarmonyScaleType::DimHW;
    if (value == QStringLiteral("dimWH")) return ClipHarmonyScaleType::DimWH;
    if (value == QStringLiteral("majPent")) return ClipHarmonyScaleType::MajPent;
    if (value == QStringLiteral("minPent")) return ClipHarmonyScaleType::MinPent;
    if (value == QStringLiteral("blues")) return ClipHarmonyScaleType::Blues;
    return std::nullopt;
}

QString toJsonString(TimelineDocumentStoryboardMaterializationsItemStage value) {
    switch (value) {
    case TimelineDocumentStoryboardMaterializationsItemStage::Layout: return QStringLiteral("layout");
    case TimelineDocumentStoryboardMaterializationsItemStage::Finished: return QStringLiteral("finished");
    }
    return QString();
}

std::optional<TimelineDocumentStoryboardMaterializationsItemStage> fromJsonString_TimelineDocumentStoryboardMaterializationsItemStage(const QString& value) {
    if (value == QStringLiteral("layout")) return TimelineDocumentStoryboardMaterializationsItemStage::Layout;
    if (value == QStringLiteral("finished")) return TimelineDocumentStoryboardMaterializationsItemStage::Finished;
    return std::nullopt;
}

QString toJsonString(TimelineSetupStage value) {
    switch (value) {
    case TimelineSetupStage::Idea: return QStringLiteral("idea");
    case TimelineSetupStage::Format: return QStringLiteral("format");
    case TimelineSetupStage::Review: return QStringLiteral("review");
    case TimelineSetupStage::Look: return QStringLiteral("look");
    case TimelineSetupStage::Done: return QStringLiteral("done");
    }
    return QString();
}

std::optional<TimelineSetupStage> fromJsonString_TimelineSetupStage(const QString& value) {
    if (value == QStringLiteral("idea")) return TimelineSetupStage::Idea;
    if (value == QStringLiteral("format")) return TimelineSetupStage::Format;
    if (value == QStringLiteral("review")) return TimelineSetupStage::Review;
    if (value == QStringLiteral("look")) return TimelineSetupStage::Look;
    if (value == QStringLiteral("done")) return TimelineSetupStage::Done;
    return std::nullopt;
}

QString toJsonString(CreativeContextOriginDocumentKind value) {
    switch (value) {
    case CreativeContextOriginDocumentKind::Timeline: return QStringLiteral("timeline");
    case CreativeContextOriginDocumentKind::Storyboard: return QStringLiteral("storyboard");
    case CreativeContextOriginDocumentKind::Script: return QStringLiteral("script");
    }
    return QString();
}

std::optional<CreativeContextOriginDocumentKind> fromJsonString_CreativeContextOriginDocumentKind(const QString& value) {
    if (value == QStringLiteral("timeline")) return CreativeContextOriginDocumentKind::Timeline;
    if (value == QStringLiteral("storyboard")) return CreativeContextOriginDocumentKind::Storyboard;
    if (value == QStringLiteral("script")) return CreativeContextOriginDocumentKind::Script;
    return std::nullopt;
}

QString toJsonString(TimelineSetupPreparedGenerationStatus value) {
    switch (value) {
    case TimelineSetupPreparedGenerationStatus::Unsubmitted: return QStringLiteral("unsubmitted");
    case TimelineSetupPreparedGenerationStatus::Prepared: return QStringLiteral("prepared");
    case TimelineSetupPreparedGenerationStatus::Submitted: return QStringLiteral("submitted");
    }
    return QString();
}

std::optional<TimelineSetupPreparedGenerationStatus> fromJsonString_TimelineSetupPreparedGenerationStatus(const QString& value) {
    if (value == QStringLiteral("unsubmitted")) return TimelineSetupPreparedGenerationStatus::Unsubmitted;
    if (value == QStringLiteral("prepared")) return TimelineSetupPreparedGenerationStatus::Prepared;
    if (value == QStringLiteral("submitted")) return TimelineSetupPreparedGenerationStatus::Submitted;
    return std::nullopt;
}

QString toJsonString(TimelineSetupPreparedGenerationRequestsItemKind value) {
    switch (value) {
    case TimelineSetupPreparedGenerationRequestsItemKind::Video: return QStringLiteral("video");
    case TimelineSetupPreparedGenerationRequestsItemKind::Voiceover: return QStringLiteral("voiceover");
    case TimelineSetupPreparedGenerationRequestsItemKind::Music: return QStringLiteral("music");
    }
    return QString();
}

std::optional<TimelineSetupPreparedGenerationRequestsItemKind> fromJsonString_TimelineSetupPreparedGenerationRequestsItemKind(const QString& value) {
    if (value == QStringLiteral("video")) return TimelineSetupPreparedGenerationRequestsItemKind::Video;
    if (value == QStringLiteral("voiceover")) return TimelineSetupPreparedGenerationRequestsItemKind::Voiceover;
    if (value == QStringLiteral("music")) return TimelineSetupPreparedGenerationRequestsItemKind::Music;
    return std::nullopt;
}

QString toJsonString(ProductionEditorialPurpose value) {
    switch (value) {
    case ProductionEditorialPurpose::Hook: return QStringLiteral("hook");
    case ProductionEditorialPurpose::Problem: return QStringLiteral("problem");
    case ProductionEditorialPurpose::Demonstration: return QStringLiteral("demonstration");
    case ProductionEditorialPurpose::Proof: return QStringLiteral("proof");
    case ProductionEditorialPurpose::Cta: return QStringLiteral("cta");
    case ProductionEditorialPurpose::Story: return QStringLiteral("story");
    }
    return QString();
}

std::optional<ProductionEditorialPurpose> fromJsonString_ProductionEditorialPurpose(const QString& value) {
    if (value == QStringLiteral("hook")) return ProductionEditorialPurpose::Hook;
    if (value == QStringLiteral("problem")) return ProductionEditorialPurpose::Problem;
    if (value == QStringLiteral("demonstration")) return ProductionEditorialPurpose::Demonstration;
    if (value == QStringLiteral("proof")) return ProductionEditorialPurpose::Proof;
    if (value == QStringLiteral("cta")) return ProductionEditorialPurpose::Cta;
    if (value == QStringLiteral("story")) return ProductionEditorialPurpose::Story;
    return std::nullopt;
}

QString toJsonString(ProductionVisualTreatment value) {
    switch (value) {
    case ProductionVisualTreatment::ActorToCamera: return QStringLiteral("actor_to_camera");
    case ProductionVisualTreatment::ProductCloseUp: return QStringLiteral("product_close_up");
    case ProductionVisualTreatment::LifestyleBRoll: return QStringLiteral("lifestyle_b_roll");
    case ProductionVisualTreatment::GeneratedScene: return QStringLiteral("generated_scene");
    }
    return QString();
}

std::optional<ProductionVisualTreatment> fromJsonString_ProductionVisualTreatment(const QString& value) {
    if (value == QStringLiteral("actor_to_camera")) return ProductionVisualTreatment::ActorToCamera;
    if (value == QStringLiteral("product_close_up")) return ProductionVisualTreatment::ProductCloseUp;
    if (value == QStringLiteral("lifestyle_b_roll")) return ProductionVisualTreatment::LifestyleBRoll;
    if (value == QStringLiteral("generated_scene")) return ProductionVisualTreatment::GeneratedScene;
    return std::nullopt;
}

QString toJsonString(ProductionSpeechMode value) {
    switch (value) {
    case ProductionSpeechMode::None: return QStringLiteral("none");
    case ProductionSpeechMode::OffCamera: return QStringLiteral("off_camera");
    case ProductionSpeechMode::OnCamera: return QStringLiteral("on_camera");
    }
    return QString();
}

std::optional<ProductionSpeechMode> fromJsonString_ProductionSpeechMode(const QString& value) {
    if (value == QStringLiteral("none")) return ProductionSpeechMode::None;
    if (value == QStringLiteral("off_camera")) return ProductionSpeechMode::OffCamera;
    if (value == QStringLiteral("on_camera")) return ProductionSpeechMode::OnCamera;
    return std::nullopt;
}

QString toJsonString(ProductionMediaStrategy value) {
    switch (value) {
    case ProductionMediaStrategy::StillMotionGraphics: return QStringLiteral("still_motion_graphics");
    case ProductionMediaStrategy::Hybrid: return QStringLiteral("hybrid");
    case ProductionMediaStrategy::GeneratedVideo: return QStringLiteral("generated_video");
    }
    return QString();
}

std::optional<ProductionMediaStrategy> fromJsonString_ProductionMediaStrategy(const QString& value) {
    if (value == QStringLiteral("still_motion_graphics")) return ProductionMediaStrategy::StillMotionGraphics;
    if (value == QStringLiteral("hybrid")) return ProductionMediaStrategy::Hybrid;
    if (value == QStringLiteral("generated_video")) return ProductionMediaStrategy::GeneratedVideo;
    return std::nullopt;
}

QString toJsonString(ProductionProtectedContentKind value) {
    switch (value) {
    case ProductionProtectedContentKind::Product: return QStringLiteral("product");
    case ProductionProtectedContentKind::Logo: return QStringLiteral("logo");
    case ProductionProtectedContentKind::ExactText: return QStringLiteral("exact_text");
    case ProductionProtectedContentKind::BrandColor: return QStringLiteral("brand_color");
    case ProductionProtectedContentKind::SourceAsset: return QStringLiteral("source_asset");
    }
    return QString();
}

std::optional<ProductionProtectedContentKind> fromJsonString_ProductionProtectedContentKind(const QString& value) {
    if (value == QStringLiteral("product")) return ProductionProtectedContentKind::Product;
    if (value == QStringLiteral("logo")) return ProductionProtectedContentKind::Logo;
    if (value == QStringLiteral("exact_text")) return ProductionProtectedContentKind::ExactText;
    if (value == QStringLiteral("brand_color")) return ProductionProtectedContentKind::BrandColor;
    if (value == QStringLiteral("source_asset")) return ProductionProtectedContentKind::SourceAsset;
    return std::nullopt;
}

QString toJsonString(ProductionProtectedTransformation value) {
    switch (value) {
    case ProductionProtectedTransformation::Position: return QStringLiteral("position");
    case ProductionProtectedTransformation::Scale: return QStringLiteral("scale");
    case ProductionProtectedTransformation::Crop: return QStringLiteral("crop");
    case ProductionProtectedTransformation::Rotate: return QStringLiteral("rotate");
    case ProductionProtectedTransformation::Mask: return QStringLiteral("mask");
    case ProductionProtectedTransformation::Opacity: return QStringLiteral("opacity");
    case ProductionProtectedTransformation::Composite: return QStringLiteral("composite");
    }
    return QString();
}

std::optional<ProductionProtectedTransformation> fromJsonString_ProductionProtectedTransformation(const QString& value) {
    if (value == QStringLiteral("position")) return ProductionProtectedTransformation::Position;
    if (value == QStringLiteral("scale")) return ProductionProtectedTransformation::Scale;
    if (value == QStringLiteral("crop")) return ProductionProtectedTransformation::Crop;
    if (value == QStringLiteral("rotate")) return ProductionProtectedTransformation::Rotate;
    if (value == QStringLiteral("mask")) return ProductionProtectedTransformation::Mask;
    if (value == QStringLiteral("opacity")) return ProductionProtectedTransformation::Opacity;
    if (value == QStringLiteral("composite")) return ProductionProtectedTransformation::Composite;
    return std::nullopt;
}

QString toJsonString(MediaTrackKind value) {
    switch (value) {
    case MediaTrackKind::Point: return QStringLiteral("point");
    case MediaTrackKind::Box: return QStringLiteral("box");
    case MediaTrackKind::Quad: return QStringLiteral("quad");
    case MediaTrackKind::Mask: return QStringLiteral("mask");
    }
    return QString();
}

std::optional<MediaTrackKind> fromJsonString_MediaTrackKind(const QString& value) {
    if (value == QStringLiteral("point")) return MediaTrackKind::Point;
    if (value == QStringLiteral("box")) return MediaTrackKind::Box;
    if (value == QStringLiteral("quad")) return MediaTrackKind::Quad;
    if (value == QStringLiteral("mask")) return MediaTrackKind::Mask;
    return std::nullopt;
}

QString toJsonString(MediaTrackStatus value) {
    switch (value) {
    case MediaTrackStatus::Ready: return QStringLiteral("ready");
    case MediaTrackStatus::Generating: return QStringLiteral("generating");
    case MediaTrackStatus::Stale: return QStringLiteral("stale");
    case MediaTrackStatus::Failed: return QStringLiteral("failed");
    }
    return QString();
}

std::optional<MediaTrackStatus> fromJsonString_MediaTrackStatus(const QString& value) {
    if (value == QStringLiteral("ready")) return MediaTrackStatus::Ready;
    if (value == QStringLiteral("generating")) return MediaTrackStatus::Generating;
    if (value == QStringLiteral("stale")) return MediaTrackStatus::Stale;
    if (value == QStringLiteral("failed")) return MediaTrackStatus::Failed;
    return std::nullopt;
}

QString toJsonString(TimelineSequenceResponseStoryboardMaterializationsItemStage value) {
    switch (value) {
    case TimelineSequenceResponseStoryboardMaterializationsItemStage::Layout: return QStringLiteral("layout");
    case TimelineSequenceResponseStoryboardMaterializationsItemStage::Finished: return QStringLiteral("finished");
    }
    return QString();
}

std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> fromJsonString_TimelineSequenceResponseStoryboardMaterializationsItemStage(const QString& value) {
    if (value == QStringLiteral("layout")) return TimelineSequenceResponseStoryboardMaterializationsItemStage::Layout;
    if (value == QStringLiteral("finished")) return TimelineSequenceResponseStoryboardMaterializationsItemStage::Finished;
    return std::nullopt;
}

TrackGainEffect TrackGainEffect::fromJson(const QJsonObject& obj) {
    TrackGainEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackGainEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

TrackEq3Effect TrackEq3Effect::fromJson(const QJsonObject& obj) {
    TrackEq3Effect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lowFreq")) {
            if (val.isDouble()) {
                out.lowFreq = val.toDouble();
                out.setOmitted(Field::LowFreq, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lowGainDb")) {
            if (val.isDouble()) {
                out.lowGainDb = val.toDouble();
                out.setOmitted(Field::LowGainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("midFreq")) {
            if (val.isDouble()) {
                out.midFreq = val.toDouble();
                out.setOmitted(Field::MidFreq, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("midQ")) {
            if (val.isDouble()) {
                out.midQ = val.toDouble();
                out.setOmitted(Field::MidQ, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("midGainDb")) {
            if (val.isDouble()) {
                out.midGainDb = val.toDouble();
                out.setOmitted(Field::MidGainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("highFreq")) {
            if (val.isDouble()) {
                out.highFreq = val.toDouble();
                out.setOmitted(Field::HighFreq, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("highGainDb")) {
            if (val.isDouble()) {
                out.highGainDb = val.toDouble();
                out.setOmitted(Field::HighGainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackEq3Effect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::LowFreq)) {
        obj.insert(QStringLiteral("lowFreq"), QJsonValue(lowFreq));
    }
    if (has(Field::LowGainDb)) {
        obj.insert(QStringLiteral("lowGainDb"), QJsonValue(lowGainDb));
    }
    if (has(Field::MidFreq)) {
        obj.insert(QStringLiteral("midFreq"), QJsonValue(midFreq));
    }
    if (has(Field::MidQ)) {
        obj.insert(QStringLiteral("midQ"), QJsonValue(midQ));
    }
    if (has(Field::MidGainDb)) {
        obj.insert(QStringLiteral("midGainDb"), QJsonValue(midGainDb));
    }
    if (has(Field::HighFreq)) {
        obj.insert(QStringLiteral("highFreq"), QJsonValue(highFreq));
    }
    if (has(Field::HighGainDb)) {
        obj.insert(QStringLiteral("highGainDb"), QJsonValue(highGainDb));
    }
    return obj;
}

TrackFilterEffect TrackFilterEffect::fromJson(const QJsonObject& obj) {
    TrackFilterEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TrackFilterEffectMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("frequency")) {
            if (val.isDouble()) {
                out.frequency = val.toDouble();
                out.setOmitted(Field::Frequency, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("q")) {
            if (val.isDouble()) {
                out.q = val.toDouble();
                out.setOmitted(Field::Q, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackFilterEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    if (has(Field::Frequency)) {
        obj.insert(QStringLiteral("frequency"), QJsonValue(frequency));
    }
    if (has(Field::Q)) {
        obj.insert(QStringLiteral("q"), QJsonValue(q));
    }
    return obj;
}

TrackCompressorEffect TrackCompressorEffect::fromJson(const QJsonObject& obj) {
    TrackCompressorEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("thresholdDb")) {
            if (val.isDouble()) {
                out.thresholdDb = val.toDouble();
                out.setOmitted(Field::ThresholdDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ratio")) {
            if (val.isDouble()) {
                out.ratio = val.toDouble();
                out.setOmitted(Field::Ratio, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attackMs")) {
            if (val.isDouble()) {
                out.attackMs = val.toDouble();
                out.setOmitted(Field::AttackMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseMs")) {
            if (val.isDouble()) {
                out.releaseMs = val.toDouble();
                out.setOmitted(Field::ReleaseMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kneeDb")) {
            if (val.isDouble()) {
                out.kneeDb = val.toDouble();
                out.setOmitted(Field::KneeDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackCompressorEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::ThresholdDb)) {
        obj.insert(QStringLiteral("thresholdDb"), QJsonValue(thresholdDb));
    }
    if (has(Field::Ratio)) {
        obj.insert(QStringLiteral("ratio"), QJsonValue(ratio));
    }
    if (has(Field::AttackMs)) {
        obj.insert(QStringLiteral("attackMs"), QJsonValue(attackMs));
    }
    if (has(Field::ReleaseMs)) {
        obj.insert(QStringLiteral("releaseMs"), QJsonValue(releaseMs));
    }
    if (has(Field::KneeDb)) {
        obj.insert(QStringLiteral("kneeDb"), QJsonValue(kneeDb));
    }
    return obj;
}

TrackFableEffect TrackFableEffect::fromJson(const QJsonObject& obj) {
    TrackFableEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TrackFableEffectKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("params")) {
            out.params = val;
            out.setOmitted(Field::Params, false);
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackFableEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::Params)) {
        obj.insert(QStringLiteral("params"), params);
    }
    return obj;
}

VstPluginRef VstPluginRef::fromJson(const QJsonObject& obj) {
    VstPluginRef out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("uid")) {
            if (val.isString()) {
                out.uid = val.toString();
                out.setOmitted(Field::Uid, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("vendor")) {
            if (val.isString()) {
                out.vendor = val.toString();
                out.setOmitted(Field::Vendor, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("path")) {
            if (val.isString()) {
                out.path = val.toString();
                out.setOmitted(Field::Path, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("format")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_VstPluginFormat(val.toString())) {
                    out.format = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject VstPluginRef::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Uid)) {
        obj.insert(QStringLiteral("uid"), QJsonValue(uid));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Vendor)) {
        obj.insert(QStringLiteral("vendor"), QJsonValue(vendor));
    }
    if (has(Field::Path)) {
        obj.insert(QStringLiteral("path"), QJsonValue(path));
    }
    if (format.has_value()) {
        obj.insert(QStringLiteral("format"), QJsonValue(toJsonString(*format)));
    }
    return obj;
}

TrackVstEffect TrackVstEffect::fromJson(const QJsonObject& obj) {
    TrackVstEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("plugin")) {
            if (val.isNull()) {
                out.plugin = std::nullopt;
                out.setOmitted(Field::Plugin, false);
            } else {
                if (val.isObject()) {
                    out.plugin = Box<VstPluginRef>(VstPluginRef::fromJson(val.toObject()));
                    out.setOmitted(Field::Plugin, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("state")) {
            if (val.isNull()) {
                out.state = std::nullopt;
                out.setOmitted(Field::State, false);
            } else {
                if (val.isString()) {
                    out.state = Box<QString>(val.toString());
                    out.setOmitted(Field::State, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("wet")) {
            if (val.isDouble()) {
                out.wet = val.toDouble();
                out.setOmitted(Field::Wet, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackVstEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Plugin)) {
        if (plugin.has_value()) {
            obj.insert(QStringLiteral("plugin"), QJsonValue(((plugin->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("plugin"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::State)) {
        if (state.has_value()) {
            obj.insert(QStringLiteral("state"), QJsonValue((*state).get()));
        } else {
            obj.insert(QStringLiteral("state"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Wet)) {
        obj.insert(QStringLiteral("wet"), QJsonValue(wet));
    }
    return obj;
}

TrackColorCorrectionEffect TrackColorCorrectionEffect::fromJson(const QJsonObject& obj) {
    TrackColorCorrectionEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("exposure")) {
            if (val.isDouble()) {
                out.exposure = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rolloff")) {
            if (val.isDouble()) {
                out.rolloff = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("whites")) {
            if (val.isDouble()) {
                out.whites = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("brightness")) {
            if (val.isDouble()) {
                out.brightness = val.toDouble();
                out.setOmitted(Field::Brightness, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("contrast")) {
            if (val.isDouble()) {
                out.contrast = val.toDouble();
                out.setOmitted(Field::Contrast, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturation")) {
            if (val.isDouble()) {
                out.saturation = val.toDouble();
                out.setOmitted(Field::Saturation, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hue")) {
            if (val.isDouble()) {
                out.hue = val.toDouble();
                out.setOmitted(Field::Hue, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("temperature")) {
            if (val.isDouble()) {
                out.temperature = val.toDouble();
                out.setOmitted(Field::Temperature, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tint")) {
            if (val.isDouble()) {
                out.tint = val.toDouble();
                out.setOmitted(Field::Tint, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shadows")) {
            if (val.isDouble()) {
                out.shadows = val.toDouble();
                out.setOmitted(Field::Shadows, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("highlights")) {
            if (val.isDouble()) {
                out.highlights = val.toDouble();
                out.setOmitted(Field::Highlights, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackColorCorrectionEffect::toJson() const {
    QJsonObject obj = extras;
    if (exposure.has_value()) {
        obj.insert(QStringLiteral("exposure"), QJsonValue(*exposure));
    }
    if (rolloff.has_value()) {
        obj.insert(QStringLiteral("rolloff"), QJsonValue(*rolloff));
    }
    if (whites.has_value()) {
        obj.insert(QStringLiteral("whites"), QJsonValue(*whites));
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Brightness)) {
        obj.insert(QStringLiteral("brightness"), QJsonValue(brightness));
    }
    if (has(Field::Contrast)) {
        obj.insert(QStringLiteral("contrast"), QJsonValue(contrast));
    }
    if (has(Field::Saturation)) {
        obj.insert(QStringLiteral("saturation"), QJsonValue(saturation));
    }
    if (has(Field::Hue)) {
        obj.insert(QStringLiteral("hue"), QJsonValue(hue));
    }
    if (has(Field::Temperature)) {
        obj.insert(QStringLiteral("temperature"), QJsonValue(temperature));
    }
    if (has(Field::Tint)) {
        obj.insert(QStringLiteral("tint"), QJsonValue(tint));
    }
    if (has(Field::Shadows)) {
        obj.insert(QStringLiteral("shadows"), QJsonValue(shadows));
    }
    if (has(Field::Highlights)) {
        obj.insert(QStringLiteral("highlights"), QJsonValue(highlights));
    }
    return obj;
}

TrackVideoBlurEffect TrackVideoBlurEffect::fromJson(const QJsonObject& obj) {
    TrackVideoBlurEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
                out.setOmitted(Field::Radius, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackVideoBlurEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Radius)) {
        obj.insert(QStringLiteral("radius"), QJsonValue(radius));
    }
    return obj;
}

TrackSharpenEffect TrackSharpenEffect::fromJson(const QJsonObject& obj) {
    TrackSharpenEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("threshold")) {
            if (val.isDouble()) {
                out.threshold = val.toDouble();
                out.setOmitted(Field::Threshold, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackSharpenEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (has(Field::Threshold)) {
        obj.insert(QStringLiteral("threshold"), QJsonValue(threshold));
    }
    return obj;
}

TrackVignetteEffect TrackVignetteEffect::fromJson(const QJsonObject& obj) {
    TrackVignetteEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("intensity")) {
            if (val.isDouble()) {
                out.intensity = val.toDouble();
                out.setOmitted(Field::Intensity, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
                out.setOmitted(Field::Radius, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
                out.setOmitted(Field::Softness, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("centerX")) {
            if (val.isDouble()) {
                out.centerX = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("centerY")) {
            if (val.isDouble()) {
                out.centerY = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("roundness")) {
            if (val.isDouble()) {
                out.roundness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackVignetteEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Intensity)) {
        obj.insert(QStringLiteral("intensity"), QJsonValue(intensity));
    }
    if (has(Field::Radius)) {
        obj.insert(QStringLiteral("radius"), QJsonValue(radius));
    }
    if (has(Field::Softness)) {
        obj.insert(QStringLiteral("softness"), QJsonValue(softness));
    }
    if (centerX.has_value()) {
        obj.insert(QStringLiteral("centerX"), QJsonValue(*centerX));
    }
    if (centerY.has_value()) {
        obj.insert(QStringLiteral("centerY"), QJsonValue(*centerY));
    }
    if (roundness.has_value()) {
        obj.insert(QStringLiteral("roundness"), QJsonValue(*roundness));
    }
    return obj;
}

TrackChromaKeyEffect TrackChromaKeyEffect::fromJson(const QJsonObject& obj) {
    TrackChromaKeyEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyColor")) {
            if (val.isString()) {
                out.keyColor = val.toString();
                out.setOmitted(Field::KeyColor, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tolerance")) {
            if (val.isDouble()) {
                out.tolerance = val.toDouble();
                out.setOmitted(Field::Tolerance, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
                out.setOmitted(Field::Softness, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("spill")) {
            if (val.isDouble()) {
                out.spill = val.toDouble();
                out.setOmitted(Field::Spill, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackChromaKeyEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::KeyColor)) {
        obj.insert(QStringLiteral("keyColor"), QJsonValue(keyColor));
    }
    if (has(Field::Tolerance)) {
        obj.insert(QStringLiteral("tolerance"), QJsonValue(tolerance));
    }
    if (has(Field::Softness)) {
        obj.insert(QStringLiteral("softness"), QJsonValue(softness));
    }
    if (has(Field::Spill)) {
        obj.insert(QStringLiteral("spill"), QJsonValue(spill));
    }
    return obj;
}

TrackEffect fromJson_TrackEffect(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("gain")) {
            return TrackGainEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("eq3")) {
            return TrackEq3Effect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("filter")) {
            return TrackFilterEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("compressor")) {
            return TrackCompressorEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("fable")) {
            return TrackFableEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("vst")) {
            return TrackVstEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("colorCorrection")) {
            return TrackColorCorrectionEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("videoBlur")) {
            return TrackVideoBlurEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("sharpen")) {
            return TrackSharpenEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("vignette")) {
            return TrackVignetteEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("chromaKey")) {
            return TrackChromaKeyEffect::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_TrackEffect(const TrackEffect& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, TrackGainEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackEq3Effect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackFilterEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackCompressorEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackFableEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackVstEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackColorCorrectionEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackVideoBlurEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackSharpenEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackVignetteEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackChromaKeyEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

JuceMidiInstrument JuceMidiInstrument::fromJson(const QJsonObject& obj) {
    JuceMidiInstrument out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("device")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_JuceMidiInstrumentDevice(val.toString())) {
                    out.device = *parsed;
                    out.setOmitted(Field::Device, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("state")) {
            if (val.isString()) {
                out.state = Box<QString>(val.toString());
                out.setOmitted(Field::State, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject JuceMidiInstrument::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Device)) {
        obj.insert(QStringLiteral("device"), QJsonValue(toJsonString(device)));
    }
    if (has(Field::State)) {
        obj.insert(QStringLiteral("state"), QJsonValue((state).get()));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

SamplerZone SamplerZone::fromJson(const QJsonObject& obj) {
    SamplerZone out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mediaPath")) {
            if (val.isString()) {
                out.mediaPath = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rootNote")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.rootNote = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::RootNote, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lowNote")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.lowNote = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::LowNote, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("highNote")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.highNote = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::HighNote, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lowVelocity")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.lowVelocity = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("highVelocity")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.highVelocity = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pan")) {
            if (val.isDouble()) {
                out.pan = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tuneCents")) {
            if (val.isDouble()) {
                out.tuneCents = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopMode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_SamplerLoopMode(val.toString())) {
                    out.loopMode = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopStart")) {
            if (val.isDouble()) {
                out.loopStart = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopEnd")) {
            if (val.isDouble()) {
                out.loopEnd = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopCrossfadeMs")) {
            if (val.isDouble()) {
                out.loopCrossfadeMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseAssetId")) {
            if (val.isString()) {
                out.releaseAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseMediaPath")) {
            if (val.isString()) {
                out.releaseMediaPath = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseGainDb")) {
            if (val.isDouble()) {
                out.releaseGainDb = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject SamplerZone::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (mediaPath.has_value()) {
        obj.insert(QStringLiteral("mediaPath"), QJsonValue(*mediaPath));
    }
    if (has(Field::RootNote)) {
        obj.insert(QStringLiteral("rootNote"), QJsonValue(static_cast<qint64>(rootNote)));
    }
    if (has(Field::LowNote)) {
        obj.insert(QStringLiteral("lowNote"), QJsonValue(static_cast<qint64>(lowNote)));
    }
    if (has(Field::HighNote)) {
        obj.insert(QStringLiteral("highNote"), QJsonValue(static_cast<qint64>(highNote)));
    }
    if (lowVelocity.has_value()) {
        obj.insert(QStringLiteral("lowVelocity"), QJsonValue(static_cast<qint64>(*lowVelocity)));
    }
    if (highVelocity.has_value()) {
        obj.insert(QStringLiteral("highVelocity"), QJsonValue(static_cast<qint64>(*highVelocity)));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    if (pan.has_value()) {
        obj.insert(QStringLiteral("pan"), QJsonValue(*pan));
    }
    if (tuneCents.has_value()) {
        obj.insert(QStringLiteral("tuneCents"), QJsonValue(*tuneCents));
    }
    if (loopMode.has_value()) {
        obj.insert(QStringLiteral("loopMode"), QJsonValue(toJsonString(*loopMode)));
    }
    if (loopStart.has_value()) {
        obj.insert(QStringLiteral("loopStart"), QJsonValue(*loopStart));
    }
    if (loopEnd.has_value()) {
        obj.insert(QStringLiteral("loopEnd"), QJsonValue(*loopEnd));
    }
    if (loopCrossfadeMs.has_value()) {
        obj.insert(QStringLiteral("loopCrossfadeMs"), QJsonValue(*loopCrossfadeMs));
    }
    if (releaseAssetId.has_value()) {
        obj.insert(QStringLiteral("releaseAssetId"), QJsonValue(*releaseAssetId));
    }
    if (releaseMediaPath.has_value()) {
        obj.insert(QStringLiteral("releaseMediaPath"), QJsonValue(*releaseMediaPath));
    }
    if (releaseGainDb.has_value()) {
        obj.insert(QStringLiteral("releaseGainDb"), QJsonValue(*releaseGainDb));
    }
    return obj;
}

SamplerMidiInstrument SamplerMidiInstrument::fromJson(const QJsonObject& obj) {
    SamplerMidiInstrument out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("zones")) {
            if (val.isArray()) {
                out.zones = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<SamplerZone>{}; std::vector<SamplerZone> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(SamplerZone::fromJson(el.toObject())); } return List<SamplerZone>(v.begin(), v.end()); }();
                out.setOmitted(Field::Zones, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("oneShot")) {
            if (val.isBool()) {
                out.oneShot = val.toBool();
                out.setOmitted(Field::OneShot, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attackMs")) {
            if (val.isDouble()) {
                out.attackMs = val.toDouble();
                out.setOmitted(Field::AttackMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("decayMs")) {
            if (val.isDouble()) {
                out.decayMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sustain")) {
            if (val.isDouble()) {
                out.sustain = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseMs")) {
            if (val.isDouble()) {
                out.releaseMs = val.toDouble();
                out.setOmitted(Field::ReleaseMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocityCurve")) {
            if (val.isDouble()) {
                out.velocityCurve = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("glideMs")) {
            if (val.isDouble()) {
                out.glideMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voiceLimit")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.voiceLimit = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitchBendRange")) {
            if (val.isDouble()) {
                out.pitchBendRange = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject SamplerMidiInstrument::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Zones)) {
        obj.insert(QStringLiteral("zones"), [&]() { QJsonArray a; for (const auto& el : (zones)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::OneShot)) {
        obj.insert(QStringLiteral("oneShot"), QJsonValue(oneShot));
    }
    if (has(Field::AttackMs)) {
        obj.insert(QStringLiteral("attackMs"), QJsonValue(attackMs));
    }
    if (decayMs.has_value()) {
        obj.insert(QStringLiteral("decayMs"), QJsonValue(*decayMs));
    }
    if (sustain.has_value()) {
        obj.insert(QStringLiteral("sustain"), QJsonValue(*sustain));
    }
    if (has(Field::ReleaseMs)) {
        obj.insert(QStringLiteral("releaseMs"), QJsonValue(releaseMs));
    }
    if (velocityCurve.has_value()) {
        obj.insert(QStringLiteral("velocityCurve"), QJsonValue(*velocityCurve));
    }
    if (glideMs.has_value()) {
        obj.insert(QStringLiteral("glideMs"), QJsonValue(*glideMs));
    }
    if (voiceLimit.has_value()) {
        obj.insert(QStringLiteral("voiceLimit"), QJsonValue(static_cast<qint64>(*voiceLimit)));
    }
    if (pitchBendRange.has_value()) {
        obj.insert(QStringLiteral("pitchBendRange"), QJsonValue(*pitchBendRange));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

ModalMidiInstrument ModalMidiInstrument::fromJson(const QJsonObject& obj) {
    ModalMidiInstrument out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("preset")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModalPresetIdEnum(val.toString())) {
                    out.preset = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("malletMix")) {
            if (val.isDouble()) {
                out.malletMix = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("malletRes")) {
            if (val.isDouble()) {
                out.malletRes = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("malletStiff")) {
            if (val.isDouble()) {
                out.malletStiff = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velMalletMix")) {
            if (val.isDouble()) {
                out.velMalletMix = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velMalletRes")) {
            if (val.isDouble()) {
                out.velMalletRes = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velMalletStiff")) {
            if (val.isDouble()) {
                out.velMalletStiff = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseOsc")) {
            if (val.isDouble()) {
                out.noiseOsc = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseMix")) {
            if (val.isDouble()) {
                out.noiseMix = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseRes")) {
            if (val.isDouble()) {
                out.noiseRes = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseFilterMode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModalNoiseFilterModeEnum(val.toString())) {
                    out.noiseFilterMode = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseFilterFreq")) {
            if (val.isDouble()) {
                out.noiseFilterFreq = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseFilterQ")) {
            if (val.isDouble()) {
                out.noiseFilterQ = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseAttackMs")) {
            if (val.isDouble()) {
                out.noiseAttackMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseDecayMs")) {
            if (val.isDouble()) {
                out.noiseDecayMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseSustain")) {
            if (val.isDouble()) {
                out.noiseSustain = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseReleaseMs")) {
            if (val.isDouble()) {
                out.noiseReleaseMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseAttackTension")) {
            if (val.isDouble()) {
                out.noiseAttackTension = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseDecayTension")) {
            if (val.isDouble()) {
                out.noiseDecayTension = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseReleaseTension")) {
            if (val.isDouble()) {
                out.noiseReleaseTension = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseMix")) {
            if (val.isDouble()) {
                out.velNoiseMix = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseRes")) {
            if (val.isDouble()) {
                out.velNoiseRes = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseFreq")) {
            if (val.isDouble()) {
                out.velNoiseFreq = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseQ")) {
            if (val.isDouble()) {
                out.velNoiseQ = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseAttack")) {
            if (val.isDouble()) {
                out.velNoiseAttack = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseDecay")) {
            if (val.isDouble()) {
                out.velNoiseDecay = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseSustain")) {
            if (val.isDouble()) {
                out.velNoiseSustain = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velNoiseRelease")) {
            if (val.isDouble()) {
                out.velNoiseRelease = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aOn")) {
            if (val.isBool()) {
                out.aOn = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aModel")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModalModelEnum(val.toString())) {
                    out.aModel = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aPartials")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.aPartials = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aDecay")) {
            if (val.isDouble()) {
                out.aDecay = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aDamp")) {
            if (val.isDouble()) {
                out.aDamp = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aTone")) {
            if (val.isDouble()) {
                out.aTone = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aHit")) {
            if (val.isDouble()) {
                out.aHit = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aRelease")) {
            if (val.isDouble()) {
                out.aRelease = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aInharm")) {
            if (val.isDouble()) {
                out.aInharm = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aRatio")) {
            if (val.isDouble()) {
                out.aRatio = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aCut")) {
            if (val.isDouble()) {
                out.aCut = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aRadius")) {
            if (val.isDouble()) {
                out.aRadius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aCoarse")) {
            if (val.isDouble()) {
                out.aCoarse = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aFine")) {
            if (val.isDouble()) {
                out.aFine = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velADecay")) {
            if (val.isDouble()) {
                out.velADecay = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velAHit")) {
            if (val.isDouble()) {
                out.velAHit = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velAInharm")) {
            if (val.isDouble()) {
                out.velAInharm = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velADamp")) {
            if (val.isDouble()) {
                out.velADamp = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velATone")) {
            if (val.isDouble()) {
                out.velATone = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bOn")) {
            if (val.isBool()) {
                out.bOn = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bModel")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModalModelEnum(val.toString())) {
                    out.bModel = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bPartials")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.bPartials = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bDecay")) {
            if (val.isDouble()) {
                out.bDecay = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bDamp")) {
            if (val.isDouble()) {
                out.bDamp = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bTone")) {
            if (val.isDouble()) {
                out.bTone = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bHit")) {
            if (val.isDouble()) {
                out.bHit = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bRelease")) {
            if (val.isDouble()) {
                out.bRelease = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bInharm")) {
            if (val.isDouble()) {
                out.bInharm = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bRatio")) {
            if (val.isDouble()) {
                out.bRatio = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bCut")) {
            if (val.isDouble()) {
                out.bCut = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bRadius")) {
            if (val.isDouble()) {
                out.bRadius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bCoarse")) {
            if (val.isDouble()) {
                out.bCoarse = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bFine")) {
            if (val.isDouble()) {
                out.bFine = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velBDecay")) {
            if (val.isDouble()) {
                out.velBDecay = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velBHit")) {
            if (val.isDouble()) {
                out.velBHit = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velBInharm")) {
            if (val.isDouble()) {
                out.velBInharm = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velBDamp")) {
            if (val.isDouble()) {
                out.velBDamp = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velBTone")) {
            if (val.isDouble()) {
                out.velBTone = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("coupling")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModalCouplingEnum(val.toString())) {
                    out.coupling = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("abMix")) {
            if (val.isDouble()) {
                out.abMix = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("abSplit")) {
            if (val.isDouble()) {
                out.abSplit = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitchBendRange")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.pitchBendRange = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stereoizer")) {
            if (val.isBool()) {
                out.stereoizer = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("polyphony")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.polyphony = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reuseVoices")) {
            if (val.isBool()) {
                out.reuseVoices = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fadeoutRepeats")) {
            if (val.isBool()) {
                out.fadeoutRepeats = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ModalMidiInstrument::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (preset.has_value()) {
        obj.insert(QStringLiteral("preset"), QJsonValue(toJsonString(*preset)));
    }
    if (malletMix.has_value()) {
        obj.insert(QStringLiteral("malletMix"), QJsonValue(*malletMix));
    }
    if (malletRes.has_value()) {
        obj.insert(QStringLiteral("malletRes"), QJsonValue(*malletRes));
    }
    if (malletStiff.has_value()) {
        obj.insert(QStringLiteral("malletStiff"), QJsonValue(*malletStiff));
    }
    if (velMalletMix.has_value()) {
        obj.insert(QStringLiteral("velMalletMix"), QJsonValue(*velMalletMix));
    }
    if (velMalletRes.has_value()) {
        obj.insert(QStringLiteral("velMalletRes"), QJsonValue(*velMalletRes));
    }
    if (velMalletStiff.has_value()) {
        obj.insert(QStringLiteral("velMalletStiff"), QJsonValue(*velMalletStiff));
    }
    if (noiseOsc.has_value()) {
        obj.insert(QStringLiteral("noiseOsc"), QJsonValue(*noiseOsc));
    }
    if (noiseMix.has_value()) {
        obj.insert(QStringLiteral("noiseMix"), QJsonValue(*noiseMix));
    }
    if (noiseRes.has_value()) {
        obj.insert(QStringLiteral("noiseRes"), QJsonValue(*noiseRes));
    }
    if (noiseFilterMode.has_value()) {
        obj.insert(QStringLiteral("noiseFilterMode"), QJsonValue(toJsonString(*noiseFilterMode)));
    }
    if (noiseFilterFreq.has_value()) {
        obj.insert(QStringLiteral("noiseFilterFreq"), QJsonValue(*noiseFilterFreq));
    }
    if (noiseFilterQ.has_value()) {
        obj.insert(QStringLiteral("noiseFilterQ"), QJsonValue(*noiseFilterQ));
    }
    if (noiseAttackMs.has_value()) {
        obj.insert(QStringLiteral("noiseAttackMs"), QJsonValue(*noiseAttackMs));
    }
    if (noiseDecayMs.has_value()) {
        obj.insert(QStringLiteral("noiseDecayMs"), QJsonValue(*noiseDecayMs));
    }
    if (noiseSustain.has_value()) {
        obj.insert(QStringLiteral("noiseSustain"), QJsonValue(*noiseSustain));
    }
    if (noiseReleaseMs.has_value()) {
        obj.insert(QStringLiteral("noiseReleaseMs"), QJsonValue(*noiseReleaseMs));
    }
    if (noiseAttackTension.has_value()) {
        obj.insert(QStringLiteral("noiseAttackTension"), QJsonValue(*noiseAttackTension));
    }
    if (noiseDecayTension.has_value()) {
        obj.insert(QStringLiteral("noiseDecayTension"), QJsonValue(*noiseDecayTension));
    }
    if (noiseReleaseTension.has_value()) {
        obj.insert(QStringLiteral("noiseReleaseTension"), QJsonValue(*noiseReleaseTension));
    }
    if (velNoiseMix.has_value()) {
        obj.insert(QStringLiteral("velNoiseMix"), QJsonValue(*velNoiseMix));
    }
    if (velNoiseRes.has_value()) {
        obj.insert(QStringLiteral("velNoiseRes"), QJsonValue(*velNoiseRes));
    }
    if (velNoiseFreq.has_value()) {
        obj.insert(QStringLiteral("velNoiseFreq"), QJsonValue(*velNoiseFreq));
    }
    if (velNoiseQ.has_value()) {
        obj.insert(QStringLiteral("velNoiseQ"), QJsonValue(*velNoiseQ));
    }
    if (velNoiseAttack.has_value()) {
        obj.insert(QStringLiteral("velNoiseAttack"), QJsonValue(*velNoiseAttack));
    }
    if (velNoiseDecay.has_value()) {
        obj.insert(QStringLiteral("velNoiseDecay"), QJsonValue(*velNoiseDecay));
    }
    if (velNoiseSustain.has_value()) {
        obj.insert(QStringLiteral("velNoiseSustain"), QJsonValue(*velNoiseSustain));
    }
    if (velNoiseRelease.has_value()) {
        obj.insert(QStringLiteral("velNoiseRelease"), QJsonValue(*velNoiseRelease));
    }
    if (aOn.has_value()) {
        obj.insert(QStringLiteral("aOn"), QJsonValue(*aOn));
    }
    if (aModel.has_value()) {
        obj.insert(QStringLiteral("aModel"), QJsonValue(toJsonString(*aModel)));
    }
    if (aPartials.has_value()) {
        obj.insert(QStringLiteral("aPartials"), QJsonValue(static_cast<qint64>(*aPartials)));
    }
    if (aDecay.has_value()) {
        obj.insert(QStringLiteral("aDecay"), QJsonValue(*aDecay));
    }
    if (aDamp.has_value()) {
        obj.insert(QStringLiteral("aDamp"), QJsonValue(*aDamp));
    }
    if (aTone.has_value()) {
        obj.insert(QStringLiteral("aTone"), QJsonValue(*aTone));
    }
    if (aHit.has_value()) {
        obj.insert(QStringLiteral("aHit"), QJsonValue(*aHit));
    }
    if (aRelease.has_value()) {
        obj.insert(QStringLiteral("aRelease"), QJsonValue(*aRelease));
    }
    if (aInharm.has_value()) {
        obj.insert(QStringLiteral("aInharm"), QJsonValue(*aInharm));
    }
    if (aRatio.has_value()) {
        obj.insert(QStringLiteral("aRatio"), QJsonValue(*aRatio));
    }
    if (aCut.has_value()) {
        obj.insert(QStringLiteral("aCut"), QJsonValue(*aCut));
    }
    if (aRadius.has_value()) {
        obj.insert(QStringLiteral("aRadius"), QJsonValue(*aRadius));
    }
    if (aCoarse.has_value()) {
        obj.insert(QStringLiteral("aCoarse"), QJsonValue(*aCoarse));
    }
    if (aFine.has_value()) {
        obj.insert(QStringLiteral("aFine"), QJsonValue(*aFine));
    }
    if (velADecay.has_value()) {
        obj.insert(QStringLiteral("velADecay"), QJsonValue(*velADecay));
    }
    if (velAHit.has_value()) {
        obj.insert(QStringLiteral("velAHit"), QJsonValue(*velAHit));
    }
    if (velAInharm.has_value()) {
        obj.insert(QStringLiteral("velAInharm"), QJsonValue(*velAInharm));
    }
    if (velADamp.has_value()) {
        obj.insert(QStringLiteral("velADamp"), QJsonValue(*velADamp));
    }
    if (velATone.has_value()) {
        obj.insert(QStringLiteral("velATone"), QJsonValue(*velATone));
    }
    if (bOn.has_value()) {
        obj.insert(QStringLiteral("bOn"), QJsonValue(*bOn));
    }
    if (bModel.has_value()) {
        obj.insert(QStringLiteral("bModel"), QJsonValue(toJsonString(*bModel)));
    }
    if (bPartials.has_value()) {
        obj.insert(QStringLiteral("bPartials"), QJsonValue(static_cast<qint64>(*bPartials)));
    }
    if (bDecay.has_value()) {
        obj.insert(QStringLiteral("bDecay"), QJsonValue(*bDecay));
    }
    if (bDamp.has_value()) {
        obj.insert(QStringLiteral("bDamp"), QJsonValue(*bDamp));
    }
    if (bTone.has_value()) {
        obj.insert(QStringLiteral("bTone"), QJsonValue(*bTone));
    }
    if (bHit.has_value()) {
        obj.insert(QStringLiteral("bHit"), QJsonValue(*bHit));
    }
    if (bRelease.has_value()) {
        obj.insert(QStringLiteral("bRelease"), QJsonValue(*bRelease));
    }
    if (bInharm.has_value()) {
        obj.insert(QStringLiteral("bInharm"), QJsonValue(*bInharm));
    }
    if (bRatio.has_value()) {
        obj.insert(QStringLiteral("bRatio"), QJsonValue(*bRatio));
    }
    if (bCut.has_value()) {
        obj.insert(QStringLiteral("bCut"), QJsonValue(*bCut));
    }
    if (bRadius.has_value()) {
        obj.insert(QStringLiteral("bRadius"), QJsonValue(*bRadius));
    }
    if (bCoarse.has_value()) {
        obj.insert(QStringLiteral("bCoarse"), QJsonValue(*bCoarse));
    }
    if (bFine.has_value()) {
        obj.insert(QStringLiteral("bFine"), QJsonValue(*bFine));
    }
    if (velBDecay.has_value()) {
        obj.insert(QStringLiteral("velBDecay"), QJsonValue(*velBDecay));
    }
    if (velBHit.has_value()) {
        obj.insert(QStringLiteral("velBHit"), QJsonValue(*velBHit));
    }
    if (velBInharm.has_value()) {
        obj.insert(QStringLiteral("velBInharm"), QJsonValue(*velBInharm));
    }
    if (velBDamp.has_value()) {
        obj.insert(QStringLiteral("velBDamp"), QJsonValue(*velBDamp));
    }
    if (velBTone.has_value()) {
        obj.insert(QStringLiteral("velBTone"), QJsonValue(*velBTone));
    }
    if (coupling.has_value()) {
        obj.insert(QStringLiteral("coupling"), QJsonValue(toJsonString(*coupling)));
    }
    if (abMix.has_value()) {
        obj.insert(QStringLiteral("abMix"), QJsonValue(*abMix));
    }
    if (abSplit.has_value()) {
        obj.insert(QStringLiteral("abSplit"), QJsonValue(*abSplit));
    }
    if (gainDb.has_value()) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(*gainDb));
    }
    if (pitchBendRange.has_value()) {
        obj.insert(QStringLiteral("pitchBendRange"), QJsonValue(static_cast<qint64>(*pitchBendRange)));
    }
    if (stereoizer.has_value()) {
        obj.insert(QStringLiteral("stereoizer"), QJsonValue(*stereoizer));
    }
    if (polyphony.has_value()) {
        obj.insert(QStringLiteral("polyphony"), QJsonValue(static_cast<qint64>(*polyphony)));
    }
    if (reuseVoices.has_value()) {
        obj.insert(QStringLiteral("reuseVoices"), QJsonValue(*reuseVoices));
    }
    if (fadeoutRepeats.has_value()) {
        obj.insert(QStringLiteral("fadeoutRepeats"), QJsonValue(*fadeoutRepeats));
    }
    return obj;
}

VstMidiInstrument VstMidiInstrument::fromJson(const QJsonObject& obj) {
    VstMidiInstrument out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("plugin")) {
            if (val.isNull()) {
                out.plugin = std::nullopt;
                out.setOmitted(Field::Plugin, false);
            } else {
                if (val.isObject()) {
                    out.plugin = Box<VstPluginRef>(VstPluginRef::fromJson(val.toObject()));
                    out.setOmitted(Field::Plugin, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("state")) {
            if (val.isNull()) {
                out.state = std::nullopt;
                out.setOmitted(Field::State, false);
            } else {
                if (val.isString()) {
                    out.state = Box<QString>(val.toString());
                    out.setOmitted(Field::State, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject VstMidiInstrument::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Plugin)) {
        if (plugin.has_value()) {
            obj.insert(QStringLiteral("plugin"), QJsonValue(((plugin->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("plugin"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::State)) {
        if (state.has_value()) {
            obj.insert(QStringLiteral("state"), QJsonValue((*state).get()));
        } else {
            obj.insert(QStringLiteral("state"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

MidiInstrumentSubtractive MidiInstrumentSubtractive::fromJson(const QJsonObject& obj) {
    MidiInstrumentSubtractive out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("waveform")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentSubtractiveWaveform(val.toString())) {
                    out.waveform = *parsed;
                    out.setOmitted(Field::Waveform, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attackMs")) {
            if (val.isDouble()) {
                out.attackMs = val.toDouble();
                out.setOmitted(Field::AttackMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("decayMs")) {
            if (val.isDouble()) {
                out.decayMs = val.toDouble();
                out.setOmitted(Field::DecayMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sustain")) {
            if (val.isDouble()) {
                out.sustain = val.toDouble();
                out.setOmitted(Field::Sustain, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseMs")) {
            if (val.isDouble()) {
                out.releaseMs = val.toDouble();
                out.setOmitted(Field::ReleaseMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cutoffHz")) {
            if (val.isDouble()) {
                out.cutoffHz = val.toDouble();
                out.setOmitted(Field::CutoffHz, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resonance")) {
            if (val.isDouble()) {
                out.resonance = val.toDouble();
                out.setOmitted(Field::Resonance, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiInstrumentSubtractive::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Waveform)) {
        obj.insert(QStringLiteral("waveform"), QJsonValue(toJsonString(waveform)));
    }
    if (has(Field::AttackMs)) {
        obj.insert(QStringLiteral("attackMs"), QJsonValue(attackMs));
    }
    if (has(Field::DecayMs)) {
        obj.insert(QStringLiteral("decayMs"), QJsonValue(decayMs));
    }
    if (has(Field::Sustain)) {
        obj.insert(QStringLiteral("sustain"), QJsonValue(sustain));
    }
    if (has(Field::ReleaseMs)) {
        obj.insert(QStringLiteral("releaseMs"), QJsonValue(releaseMs));
    }
    if (has(Field::CutoffHz)) {
        obj.insert(QStringLiteral("cutoffHz"), QJsonValue(cutoffHz));
    }
    if (has(Field::Resonance)) {
        obj.insert(QStringLiteral("resonance"), QJsonValue(resonance));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

MidiInstrumentWavetableLfo MidiInstrumentWavetableLfo::fromJson(const QJsonObject& obj) {
    MidiInstrumentWavetableLfo out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("shape")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentWavetableLfoShape(val.toString())) {
                    out.shape = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rateHz")) {
            if (val.isDouble()) {
                out.rateHz = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tempoSync")) {
            if (val.isBool()) {
                out.tempoSync = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("syncDiv")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.syncDiv = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("riseSec")) {
            if (val.isDouble()) {
                out.riseSec = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("phase")) {
            if (val.isDouble()) {
                out.phase = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("retrig")) {
            if (val.isBool()) {
                out.retrig = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("toPitch")) {
            if (val.isDouble()) {
                out.toPitch = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("toPos")) {
            if (val.isDouble()) {
                out.toPos = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("toCutoff")) {
            if (val.isDouble()) {
                out.toCutoff = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiInstrumentWavetableLfo::toJson() const {
    QJsonObject obj = extras;
    if (shape.has_value()) {
        obj.insert(QStringLiteral("shape"), QJsonValue(toJsonString(*shape)));
    }
    if (rateHz.has_value()) {
        obj.insert(QStringLiteral("rateHz"), QJsonValue(*rateHz));
    }
    if (tempoSync.has_value()) {
        obj.insert(QStringLiteral("tempoSync"), QJsonValue(*tempoSync));
    }
    if (syncDiv.has_value()) {
        obj.insert(QStringLiteral("syncDiv"), QJsonValue(static_cast<qint64>(*syncDiv)));
    }
    if (riseSec.has_value()) {
        obj.insert(QStringLiteral("riseSec"), QJsonValue(*riseSec));
    }
    if (phase.has_value()) {
        obj.insert(QStringLiteral("phase"), QJsonValue(*phase));
    }
    if (retrig.has_value()) {
        obj.insert(QStringLiteral("retrig"), QJsonValue(*retrig));
    }
    if (toPitch.has_value()) {
        obj.insert(QStringLiteral("toPitch"), QJsonValue(*toPitch));
    }
    if (toPos.has_value()) {
        obj.insert(QStringLiteral("toPos"), QJsonValue(*toPos));
    }
    if (toCutoff.has_value()) {
        obj.insert(QStringLiteral("toCutoff"), QJsonValue(*toCutoff));
    }
    return obj;
}

WavetableOscillator WavetableOscillator::fromJson(const QJsonObject& obj) {
    WavetableOscillator out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("on")) {
            if (val.isBool()) {
                out.on = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("octave")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.octave = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("spread")) {
            if (val.isDouble()) {
                out.spread = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blend")) {
            if (val.isDouble()) {
                out.blend = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pan")) {
            if (val.isDouble()) {
                out.pan = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("table")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiWavetableName(val.toString())) {
                    out.table = *parsed;
                    out.setOmitted(Field::Table, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("position")) {
            if (val.isDouble()) {
                out.position = val.toDouble();
                out.setOmitted(Field::Position, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("semitones")) {
            if (val.isDouble()) {
                out.semitones = val.toDouble();
                out.setOmitted(Field::Semitones, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fine")) {
            if (val.isDouble()) {
                out.fine = val.toDouble();
                out.setOmitted(Field::Fine, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("level")) {
            if (val.isDouble()) {
                out.level = val.toDouble();
                out.setOmitted(Field::Level, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("unison")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.unison = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Unison, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("detune")) {
            if (val.isDouble()) {
                out.detune = val.toDouble();
                out.setOmitted(Field::Detune, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WavetableOscillator::toJson() const {
    QJsonObject obj = extras;
    if (on.has_value()) {
        obj.insert(QStringLiteral("on"), QJsonValue(*on));
    }
    if (octave.has_value()) {
        obj.insert(QStringLiteral("octave"), QJsonValue(static_cast<qint64>(*octave)));
    }
    if (spread.has_value()) {
        obj.insert(QStringLiteral("spread"), QJsonValue(*spread));
    }
    if (blend.has_value()) {
        obj.insert(QStringLiteral("blend"), QJsonValue(*blend));
    }
    if (pan.has_value()) {
        obj.insert(QStringLiteral("pan"), QJsonValue(*pan));
    }
    if (has(Field::Table)) {
        obj.insert(QStringLiteral("table"), QJsonValue(toJsonString(table)));
    }
    if (has(Field::Position)) {
        obj.insert(QStringLiteral("position"), QJsonValue(position));
    }
    if (has(Field::Semitones)) {
        obj.insert(QStringLiteral("semitones"), QJsonValue(semitones));
    }
    if (has(Field::Fine)) {
        obj.insert(QStringLiteral("fine"), QJsonValue(fine));
    }
    if (has(Field::Level)) {
        obj.insert(QStringLiteral("level"), QJsonValue(level));
    }
    if (has(Field::Unison)) {
        obj.insert(QStringLiteral("unison"), QJsonValue(static_cast<qint64>(unison)));
    }
    if (has(Field::Detune)) {
        obj.insert(QStringLiteral("detune"), QJsonValue(detune));
    }
    return obj;
}

MidiEnvelope MidiEnvelope::fromJson(const QJsonObject& obj) {
    MidiEnvelope out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("attackMs")) {
            if (val.isDouble()) {
                out.attackMs = val.toDouble();
                out.setOmitted(Field::AttackMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("decayMs")) {
            if (val.isDouble()) {
                out.decayMs = val.toDouble();
                out.setOmitted(Field::DecayMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sustain")) {
            if (val.isDouble()) {
                out.sustain = val.toDouble();
                out.setOmitted(Field::Sustain, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseMs")) {
            if (val.isDouble()) {
                out.releaseMs = val.toDouble();
                out.setOmitted(Field::ReleaseMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiEnvelope::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AttackMs)) {
        obj.insert(QStringLiteral("attackMs"), QJsonValue(attackMs));
    }
    if (has(Field::DecayMs)) {
        obj.insert(QStringLiteral("decayMs"), QJsonValue(decayMs));
    }
    if (has(Field::Sustain)) {
        obj.insert(QStringLiteral("sustain"), QJsonValue(sustain));
    }
    if (has(Field::ReleaseMs)) {
        obj.insert(QStringLiteral("releaseMs"), QJsonValue(releaseMs));
    }
    return obj;
}

MidiInstrumentWavetable MidiInstrumentWavetable::fromJson(const QJsonObject& obj) {
    MidiInstrumentWavetable out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("preset")) {
            if (val.isString()) {
                out.preset = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subOn")) {
            if (val.isBool()) {
                out.subOn = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subShape")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentWavetableSubShape(val.toString())) {
                    out.subShape = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseOn")) {
            if (val.isBool()) {
                out.noiseOn = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseType")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentWavetableNoiseType(val.toString())) {
                    out.noiseType = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterOn")) {
            if (val.isBool()) {
                out.filterOn = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velToAmp")) {
            if (val.isDouble()) {
                out.velToAmp = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velToCutoff")) {
            if (val.isDouble()) {
                out.velToCutoff = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mono")) {
            if (val.isBool()) {
                out.mono = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("legato")) {
            if (val.isBool()) {
                out.legato = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("glideMs")) {
            if (val.isDouble()) {
                out.glideMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitchBendRange")) {
            if (val.isDouble()) {
                out.pitchBendRange = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("modWheel")) {
            if (val.isDouble()) {
                out.modWheel = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("masterVolume")) {
            if (val.isDouble()) {
                out.masterVolume = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lfo")) {
            if (val.isObject()) {
                out.lfo = Box<MidiInstrumentWavetableLfo>(MidiInstrumentWavetableLfo::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fableParams")) {
            out.fableParams = val;
        }
        else if (key == QStringLiteral("oscA")) {
            if (val.isObject()) {
                out.oscA = WavetableOscillator::fromJson(val.toObject());
                out.setOmitted(Field::OscA, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("oscB")) {
            if (val.isObject()) {
                out.oscB = WavetableOscillator::fromJson(val.toObject());
                out.setOmitted(Field::OscB, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subLevel")) {
            if (val.isDouble()) {
                out.subLevel = val.toDouble();
                out.setOmitted(Field::SubLevel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subOctave")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.subOctave = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SubOctave, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseLevel")) {
            if (val.isDouble()) {
                out.noiseLevel = val.toDouble();
                out.setOmitted(Field::NoiseLevel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterType")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiFilterType(val.toString())) {
                    out.filterType = *parsed;
                    out.setOmitted(Field::FilterType, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cutoffHz")) {
            if (val.isDouble()) {
                out.cutoffHz = val.toDouble();
                out.setOmitted(Field::CutoffHz, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resonance")) {
            if (val.isDouble()) {
                out.resonance = val.toDouble();
                out.setOmitted(Field::Resonance, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("drive")) {
            if (val.isDouble()) {
                out.drive = val.toDouble();
                out.setOmitted(Field::Drive, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterEnvAmount")) {
            if (val.isDouble()) {
                out.filterEnvAmount = val.toDouble();
                out.setOmitted(Field::FilterEnvAmount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyTrack")) {
            if (val.isDouble()) {
                out.keyTrack = val.toDouble();
                out.setOmitted(Field::KeyTrack, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ampEnv")) {
            if (val.isObject()) {
                out.ampEnv = MidiEnvelope::fromJson(val.toObject());
                out.setOmitted(Field::AmpEnv, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("modEnv")) {
            if (val.isObject()) {
                out.modEnv = MidiEnvelope::fromJson(val.toObject());
                out.setOmitted(Field::ModEnv, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiInstrumentWavetable::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (preset.has_value()) {
        obj.insert(QStringLiteral("preset"), QJsonValue(*preset));
    }
    if (subOn.has_value()) {
        obj.insert(QStringLiteral("subOn"), QJsonValue(*subOn));
    }
    if (subShape.has_value()) {
        obj.insert(QStringLiteral("subShape"), QJsonValue(toJsonString(*subShape)));
    }
    if (noiseOn.has_value()) {
        obj.insert(QStringLiteral("noiseOn"), QJsonValue(*noiseOn));
    }
    if (noiseType.has_value()) {
        obj.insert(QStringLiteral("noiseType"), QJsonValue(toJsonString(*noiseType)));
    }
    if (filterOn.has_value()) {
        obj.insert(QStringLiteral("filterOn"), QJsonValue(*filterOn));
    }
    if (velToAmp.has_value()) {
        obj.insert(QStringLiteral("velToAmp"), QJsonValue(*velToAmp));
    }
    if (velToCutoff.has_value()) {
        obj.insert(QStringLiteral("velToCutoff"), QJsonValue(*velToCutoff));
    }
    if (mono.has_value()) {
        obj.insert(QStringLiteral("mono"), QJsonValue(*mono));
    }
    if (legato.has_value()) {
        obj.insert(QStringLiteral("legato"), QJsonValue(*legato));
    }
    if (glideMs.has_value()) {
        obj.insert(QStringLiteral("glideMs"), QJsonValue(*glideMs));
    }
    if (pitchBendRange.has_value()) {
        obj.insert(QStringLiteral("pitchBendRange"), QJsonValue(*pitchBendRange));
    }
    if (modWheel.has_value()) {
        obj.insert(QStringLiteral("modWheel"), QJsonValue(*modWheel));
    }
    if (masterVolume.has_value()) {
        obj.insert(QStringLiteral("masterVolume"), QJsonValue(*masterVolume));
    }
    if (lfo.has_value()) {
        obj.insert(QStringLiteral("lfo"), QJsonValue(((lfo->get())).toJson()));
    }
    if (fableParams.has_value()) {
        obj.insert(QStringLiteral("fableParams"), *fableParams);
    }
    if (has(Field::OscA)) {
        obj.insert(QStringLiteral("oscA"), QJsonValue((oscA).toJson()));
    }
    if (has(Field::OscB)) {
        obj.insert(QStringLiteral("oscB"), QJsonValue((oscB).toJson()));
    }
    if (has(Field::SubLevel)) {
        obj.insert(QStringLiteral("subLevel"), QJsonValue(subLevel));
    }
    if (has(Field::SubOctave)) {
        obj.insert(QStringLiteral("subOctave"), QJsonValue(static_cast<qint64>(subOctave)));
    }
    if (has(Field::NoiseLevel)) {
        obj.insert(QStringLiteral("noiseLevel"), QJsonValue(noiseLevel));
    }
    if (has(Field::FilterType)) {
        obj.insert(QStringLiteral("filterType"), QJsonValue(toJsonString(filterType)));
    }
    if (has(Field::CutoffHz)) {
        obj.insert(QStringLiteral("cutoffHz"), QJsonValue(cutoffHz));
    }
    if (has(Field::Resonance)) {
        obj.insert(QStringLiteral("resonance"), QJsonValue(resonance));
    }
    if (has(Field::Drive)) {
        obj.insert(QStringLiteral("drive"), QJsonValue(drive));
    }
    if (has(Field::FilterEnvAmount)) {
        obj.insert(QStringLiteral("filterEnvAmount"), QJsonValue(filterEnvAmount));
    }
    if (has(Field::KeyTrack)) {
        obj.insert(QStringLiteral("keyTrack"), QJsonValue(keyTrack));
    }
    if (has(Field::AmpEnv)) {
        obj.insert(QStringLiteral("ampEnv"), QJsonValue((ampEnv).toJson()));
    }
    if (has(Field::ModEnv)) {
        obj.insert(QStringLiteral("modEnv"), QJsonValue((modEnv).toJson()));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

MidiInstrumentBass MidiInstrumentBass::fromJson(const QJsonObject& obj) {
    MidiInstrumentBass out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("preset")) {
            if (val.isString()) {
                out.preset = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("waveform")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentBassWaveform(val.toString())) {
                    out.waveform = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pulseWidth")) {
            if (val.isDouble()) {
                out.pulseWidth = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fine")) {
            if (val.isDouble()) {
                out.fine = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("oscLevel")) {
            if (val.isDouble()) {
                out.oscLevel = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hardSync")) {
            if (val.isBool()) {
                out.hardSync = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("syncSemitones")) {
            if (val.isDouble()) {
                out.syncSemitones = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("analogDrift")) {
            if (val.isDouble()) {
                out.analogDrift = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterSustain")) {
            if (val.isDouble()) {
                out.filterSustain = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterReleaseMs")) {
            if (val.isDouble()) {
                out.filterReleaseMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("retrigger")) {
            if (val.isBool()) {
                out.retrigger = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturation")) {
            if (val.isDouble()) {
                out.saturation = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fableParams")) {
            out.fableParams = val;
        }
        else if (key == QStringLiteral("table")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiWavetableName(val.toString())) {
                    out.table = *parsed;
                    out.setOmitted(Field::Table, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("position")) {
            if (val.isDouble()) {
                out.position = val.toDouble();
                out.setOmitted(Field::Position, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("semitones")) {
            if (val.isDouble()) {
                out.semitones = val.toDouble();
                out.setOmitted(Field::Semitones, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subShape")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentBassSubShape(val.toString())) {
                    out.subShape = *parsed;
                    out.setOmitted(Field::SubShape, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subOctave")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.subOctave = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SubOctave, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subLevel")) {
            if (val.isDouble()) {
                out.subLevel = val.toDouble();
                out.setOmitted(Field::SubLevel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterType")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiFilterType(val.toString())) {
                    out.filterType = *parsed;
                    out.setOmitted(Field::FilterType, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cutoffHz")) {
            if (val.isDouble()) {
                out.cutoffHz = val.toDouble();
                out.setOmitted(Field::CutoffHz, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resonance")) {
            if (val.isDouble()) {
                out.resonance = val.toDouble();
                out.setOmitted(Field::Resonance, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("drive")) {
            if (val.isDouble()) {
                out.drive = val.toDouble();
                out.setOmitted(Field::Drive, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterEnvAmount")) {
            if (val.isDouble()) {
                out.filterEnvAmount = val.toDouble();
                out.setOmitted(Field::FilterEnvAmount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyTrack")) {
            if (val.isDouble()) {
                out.keyTrack = val.toDouble();
                out.setOmitted(Field::KeyTrack, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterAttackMs")) {
            if (val.isDouble()) {
                out.filterAttackMs = val.toDouble();
                out.setOmitted(Field::FilterAttackMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filterDecayMs")) {
            if (val.isDouble()) {
                out.filterDecayMs = val.toDouble();
                out.setOmitted(Field::FilterDecayMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ampEnv")) {
            if (val.isObject()) {
                out.ampEnv = MidiEnvelope::fromJson(val.toObject());
                out.setOmitted(Field::AmpEnv, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("accentAmount")) {
            if (val.isDouble()) {
                out.accentAmount = val.toDouble();
                out.setOmitted(Field::AccentAmount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("accentVelocity")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.accentVelocity = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::AccentVelocity, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("slideMs")) {
            if (val.isDouble()) {
                out.slideMs = val.toDouble();
                out.setOmitted(Field::SlideMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiInstrumentBass::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (preset.has_value()) {
        obj.insert(QStringLiteral("preset"), QJsonValue(*preset));
    }
    if (waveform.has_value()) {
        obj.insert(QStringLiteral("waveform"), QJsonValue(toJsonString(*waveform)));
    }
    if (pulseWidth.has_value()) {
        obj.insert(QStringLiteral("pulseWidth"), QJsonValue(*pulseWidth));
    }
    if (fine.has_value()) {
        obj.insert(QStringLiteral("fine"), QJsonValue(*fine));
    }
    if (oscLevel.has_value()) {
        obj.insert(QStringLiteral("oscLevel"), QJsonValue(*oscLevel));
    }
    if (hardSync.has_value()) {
        obj.insert(QStringLiteral("hardSync"), QJsonValue(*hardSync));
    }
    if (syncSemitones.has_value()) {
        obj.insert(QStringLiteral("syncSemitones"), QJsonValue(*syncSemitones));
    }
    if (analogDrift.has_value()) {
        obj.insert(QStringLiteral("analogDrift"), QJsonValue(*analogDrift));
    }
    if (filterSustain.has_value()) {
        obj.insert(QStringLiteral("filterSustain"), QJsonValue(*filterSustain));
    }
    if (filterReleaseMs.has_value()) {
        obj.insert(QStringLiteral("filterReleaseMs"), QJsonValue(*filterReleaseMs));
    }
    if (retrigger.has_value()) {
        obj.insert(QStringLiteral("retrigger"), QJsonValue(*retrigger));
    }
    if (saturation.has_value()) {
        obj.insert(QStringLiteral("saturation"), QJsonValue(*saturation));
    }
    if (fableParams.has_value()) {
        obj.insert(QStringLiteral("fableParams"), *fableParams);
    }
    if (has(Field::Table)) {
        obj.insert(QStringLiteral("table"), QJsonValue(toJsonString(table)));
    }
    if (has(Field::Position)) {
        obj.insert(QStringLiteral("position"), QJsonValue(position));
    }
    if (has(Field::Semitones)) {
        obj.insert(QStringLiteral("semitones"), QJsonValue(semitones));
    }
    if (has(Field::SubShape)) {
        obj.insert(QStringLiteral("subShape"), QJsonValue(toJsonString(subShape)));
    }
    if (has(Field::SubOctave)) {
        obj.insert(QStringLiteral("subOctave"), QJsonValue(static_cast<qint64>(subOctave)));
    }
    if (has(Field::SubLevel)) {
        obj.insert(QStringLiteral("subLevel"), QJsonValue(subLevel));
    }
    if (has(Field::FilterType)) {
        obj.insert(QStringLiteral("filterType"), QJsonValue(toJsonString(filterType)));
    }
    if (has(Field::CutoffHz)) {
        obj.insert(QStringLiteral("cutoffHz"), QJsonValue(cutoffHz));
    }
    if (has(Field::Resonance)) {
        obj.insert(QStringLiteral("resonance"), QJsonValue(resonance));
    }
    if (has(Field::Drive)) {
        obj.insert(QStringLiteral("drive"), QJsonValue(drive));
    }
    if (has(Field::FilterEnvAmount)) {
        obj.insert(QStringLiteral("filterEnvAmount"), QJsonValue(filterEnvAmount));
    }
    if (has(Field::KeyTrack)) {
        obj.insert(QStringLiteral("keyTrack"), QJsonValue(keyTrack));
    }
    if (has(Field::FilterAttackMs)) {
        obj.insert(QStringLiteral("filterAttackMs"), QJsonValue(filterAttackMs));
    }
    if (has(Field::FilterDecayMs)) {
        obj.insert(QStringLiteral("filterDecayMs"), QJsonValue(filterDecayMs));
    }
    if (has(Field::AmpEnv)) {
        obj.insert(QStringLiteral("ampEnv"), QJsonValue((ampEnv).toJson()));
    }
    if (has(Field::AccentAmount)) {
        obj.insert(QStringLiteral("accentAmount"), QJsonValue(accentAmount));
    }
    if (has(Field::AccentVelocity)) {
        obj.insert(QStringLiteral("accentVelocity"), QJsonValue(static_cast<qint64>(accentVelocity)));
    }
    if (has(Field::SlideMs)) {
        obj.insert(QStringLiteral("slideMs"), QJsonValue(slideMs));
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

DrumPadTable fromJson_DrumPadTable(const QJsonValue& val) {
    if (val.isString()) {
        if (const auto parsed = fromJsonString_MidiWavetableName(val.toString())) {
            return *parsed;
        }
    }
    if (val.isString()) {
        if (const auto parsed = fromJsonString_MidiDrumTableName(val.toString())) {
            return *parsed;
        }
    }
    return val;
}

QJsonValue toJson_DrumPadTable(const DrumPadTable& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, MidiWavetableName>) {
            return QJsonValue(toJsonString(item));
        }
        else if constexpr (std::is_same_v<T, MidiDrumTableName>) {
            return QJsonValue(toJsonString(item));
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

DrumPadFilter DrumPadFilter::fromJson(const QJsonObject& obj) {
    DrumPadFilter out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiFilterType(val.toString())) {
                    out.type = *parsed;
                    out.setOmitted(Field::Type, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cutoffHz")) {
            if (val.isDouble()) {
                out.cutoffHz = val.toDouble();
                out.setOmitted(Field::CutoffHz, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resonance")) {
            if (val.isDouble()) {
                out.resonance = val.toDouble();
                out.setOmitted(Field::Resonance, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject DrumPadFilter::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(toJsonString(type)));
    }
    if (has(Field::CutoffHz)) {
        obj.insert(QStringLiteral("cutoffHz"), QJsonValue(cutoffHz));
    }
    if (has(Field::Resonance)) {
        obj.insert(QStringLiteral("resonance"), QJsonValue(resonance));
    }
    return obj;
}

DrumPad DrumPad::fromJson(const QJsonObject& obj) {
    DrumPad out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("pan")) {
            if (val.isDouble()) {
                out.pan = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tune")) {
            if (val.isDouble()) {
                out.tune = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("chokeGroup")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.chokeGroup = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("choke")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.choke = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("table")) {
            out.table = fromJson_DrumPadTable(val);
            out.setOmitted(Field::Table, false);
        }
        else if (key == QStringLiteral("position")) {
            if (val.isDouble()) {
                out.position = val.toDouble();
                out.setOmitted(Field::Position, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("semitones")) {
            if (val.isDouble()) {
                out.semitones = val.toDouble();
                out.setOmitted(Field::Semitones, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitchEnvAmount")) {
            if (val.isDouble()) {
                out.pitchEnvAmount = val.toDouble();
                out.setOmitted(Field::PitchEnvAmount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitchEnvDecayMs")) {
            if (val.isDouble()) {
                out.pitchEnvDecayMs = val.toDouble();
                out.setOmitted(Field::PitchEnvDecayMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseLevel")) {
            if (val.isDouble()) {
                out.noiseLevel = val.toDouble();
                out.setOmitted(Field::NoiseLevel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noiseColor")) {
            if (val.isDouble()) {
                out.noiseColor = val.toDouble();
                out.setOmitted(Field::NoiseColor, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ringHz")) {
            if (val.isDouble()) {
                out.ringHz = val.toDouble();
                out.setOmitted(Field::RingHz, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ringMix")) {
            if (val.isDouble()) {
                out.ringMix = val.toDouble();
                out.setOmitted(Field::RingMix, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attackMs")) {
            if (val.isDouble()) {
                out.attackMs = val.toDouble();
                out.setOmitted(Field::AttackMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("holdMs")) {
            if (val.isDouble()) {
                out.holdMs = val.toDouble();
                out.setOmitted(Field::HoldMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("decayMs")) {
            if (val.isDouble()) {
                out.decayMs = val.toDouble();
                out.setOmitted(Field::DecayMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("curve")) {
            if (val.isDouble()) {
                out.curve = val.toDouble();
                out.setOmitted(Field::Curve, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("filter")) {
            if (val.isNull()) {
                out.filter = std::nullopt;
                out.setOmitted(Field::Filter, false);
            } else {
                if (val.isObject()) {
                    out.filter = Box<DrumPadFilter>(DrumPadFilter::fromJson(val.toObject()));
                    out.setOmitted(Field::Filter, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("level")) {
            if (val.isDouble()) {
                out.level = val.toDouble();
                out.setOmitted(Field::Level, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocityToLevel")) {
            if (val.isDouble()) {
                out.velocityToLevel = val.toDouble();
                out.setOmitted(Field::VelocityToLevel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject DrumPad::toJson() const {
    QJsonObject obj = extras;
    if (pan.has_value()) {
        obj.insert(QStringLiteral("pan"), QJsonValue(*pan));
    }
    if (tune.has_value()) {
        obj.insert(QStringLiteral("tune"), QJsonValue(*tune));
    }
    if (chokeGroup.has_value()) {
        obj.insert(QStringLiteral("chokeGroup"), QJsonValue(static_cast<qint64>(*chokeGroup)));
    }
    if (choke.has_value()) {
        obj.insert(QStringLiteral("choke"), QJsonValue(static_cast<qint64>(*choke)));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Table)) {
        obj.insert(QStringLiteral("table"), toJson_DrumPadTable(table));
    }
    if (has(Field::Position)) {
        obj.insert(QStringLiteral("position"), QJsonValue(position));
    }
    if (has(Field::Semitones)) {
        obj.insert(QStringLiteral("semitones"), QJsonValue(semitones));
    }
    if (has(Field::PitchEnvAmount)) {
        obj.insert(QStringLiteral("pitchEnvAmount"), QJsonValue(pitchEnvAmount));
    }
    if (has(Field::PitchEnvDecayMs)) {
        obj.insert(QStringLiteral("pitchEnvDecayMs"), QJsonValue(pitchEnvDecayMs));
    }
    if (has(Field::NoiseLevel)) {
        obj.insert(QStringLiteral("noiseLevel"), QJsonValue(noiseLevel));
    }
    if (has(Field::NoiseColor)) {
        obj.insert(QStringLiteral("noiseColor"), QJsonValue(noiseColor));
    }
    if (has(Field::RingHz)) {
        obj.insert(QStringLiteral("ringHz"), QJsonValue(ringHz));
    }
    if (has(Field::RingMix)) {
        obj.insert(QStringLiteral("ringMix"), QJsonValue(ringMix));
    }
    if (has(Field::AttackMs)) {
        obj.insert(QStringLiteral("attackMs"), QJsonValue(attackMs));
    }
    if (has(Field::HoldMs)) {
        obj.insert(QStringLiteral("holdMs"), QJsonValue(holdMs));
    }
    if (has(Field::DecayMs)) {
        obj.insert(QStringLiteral("decayMs"), QJsonValue(decayMs));
    }
    if (has(Field::Curve)) {
        obj.insert(QStringLiteral("curve"), QJsonValue(curve));
    }
    if (has(Field::Filter)) {
        if (filter.has_value()) {
            obj.insert(QStringLiteral("filter"), QJsonValue(((filter->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("filter"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Level)) {
        obj.insert(QStringLiteral("level"), QJsonValue(level));
    }
    if (has(Field::VelocityToLevel)) {
        obj.insert(QStringLiteral("velocityToLevel"), QJsonValue(velocityToLevel));
    }
    return obj;
}

MidiInstrumentDrum MidiInstrumentDrum::fromJson(const QJsonObject& obj) {
    MidiInstrumentDrum out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kit")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentDrumKit(val.toString())) {
                    out.kit = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("preset")) {
            if (val.isString()) {
                out.preset = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noteMap")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiInstrumentDrumNoteMap(val.toString())) {
                    out.noteMap = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voiceLimit")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.voiceLimit = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fableParams")) {
            out.fableParams = val;
        }
        else if (key == QStringLiteral("baseNote")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.baseNote = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::BaseNote, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pads")) {
            if (val.isArray()) {
                out.pads = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<DrumPad>{}; std::vector<DrumPad> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(DrumPad::fromJson(el.toObject())); } return List<DrumPad>(v.begin(), v.end()); }();
                out.setOmitted(Field::Pads, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
                out.setOmitted(Field::GainDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiInstrumentDrum::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (kit.has_value()) {
        obj.insert(QStringLiteral("kit"), QJsonValue(toJsonString(*kit)));
    }
    if (preset.has_value()) {
        obj.insert(QStringLiteral("preset"), QJsonValue(*preset));
    }
    if (noteMap.has_value()) {
        obj.insert(QStringLiteral("noteMap"), QJsonValue(toJsonString(*noteMap)));
    }
    if (voiceLimit.has_value()) {
        obj.insert(QStringLiteral("voiceLimit"), QJsonValue(static_cast<qint64>(*voiceLimit)));
    }
    if (fableParams.has_value()) {
        obj.insert(QStringLiteral("fableParams"), *fableParams);
    }
    if (has(Field::BaseNote)) {
        obj.insert(QStringLiteral("baseNote"), QJsonValue(static_cast<qint64>(baseNote)));
    }
    if (has(Field::Pads)) {
        obj.insert(QStringLiteral("pads"), [&]() { QJsonArray a; for (const auto& el : (pads)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::GainDb)) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(gainDb));
    }
    return obj;
}

MidiInstrument fromJson_MidiInstrument(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("juce")) {
            return JuceMidiInstrument::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("sampler")) {
            return SamplerMidiInstrument::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("modal")) {
            return ModalMidiInstrument::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("vst")) {
            return VstMidiInstrument::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("subtractive")) {
            return MidiInstrumentSubtractive::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("wavetable")) {
            return MidiInstrumentWavetable::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("bass")) {
            return MidiInstrumentBass::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("drum")) {
            return MidiInstrumentDrum::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_MidiInstrument(const MidiInstrument& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, JuceMidiInstrument>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, SamplerMidiInstrument>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ModalMidiInstrument>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, VstMidiInstrument>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, MidiInstrumentSubtractive>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, MidiInstrumentWavetable>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, MidiInstrumentBass>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, MidiInstrumentDrum>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

TimelineChord TimelineChord::fromJson(const QJsonObject& obj) {
    TimelineChord out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("startTick")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.startTick = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::StartTick, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationTick")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.durationTick = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::DurationTick, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("root")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.root = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Root, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("quality")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ChordQuality(val.toString())) {
                    out.quality = *parsed;
                    out.setOmitted(Field::Quality, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inversion")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.inversion = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Inversion, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineChord::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::StartTick)) {
        obj.insert(QStringLiteral("startTick"), QJsonValue(static_cast<qint64>(startTick)));
    }
    if (has(Field::DurationTick)) {
        obj.insert(QStringLiteral("durationTick"), QJsonValue(static_cast<qint64>(durationTick)));
    }
    if (has(Field::Root)) {
        obj.insert(QStringLiteral("root"), QJsonValue(static_cast<qint64>(root)));
    }
    if (has(Field::Quality)) {
        obj.insert(QStringLiteral("quality"), QJsonValue(toJsonString(quality)));
    }
    if (has(Field::Inversion)) {
        obj.insert(QStringLiteral("inversion"), QJsonValue(static_cast<qint64>(inversion)));
    }
    return obj;
}

AutomationTargetMixer AutomationTargetMixer::fromJson(const QJsonObject& obj) {
    AutomationTargetMixer out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("param")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_AutomationTargetMixerParam(val.toString())) {
                    out.param = *parsed;
                    out.setOmitted(Field::Param, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AutomationTargetMixer::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::Param)) {
        obj.insert(QStringLiteral("param"), QJsonValue(toJsonString(param)));
    }
    return obj;
}

AutomationTargetDevice AutomationTargetDevice::fromJson(const QJsonObject& obj) {
    AutomationTargetDevice out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("deviceId")) {
            if (val.isString()) {
                out.deviceId = val.toString();
                out.setOmitted(Field::DeviceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("param")) {
            if (val.isString()) {
                out.param = val.toString();
                out.setOmitted(Field::Param, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AutomationTargetDevice::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::DeviceId)) {
        obj.insert(QStringLiteral("deviceId"), QJsonValue(deviceId));
    }
    if (has(Field::Param)) {
        obj.insert(QStringLiteral("param"), QJsonValue(param));
    }
    return obj;
}

AutomationTargetClip AutomationTargetClip::fromJson(const QJsonObject& obj) {
    AutomationTargetClip out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("property")) {
            if (val.isString()) {
                out.property = val.toString();
                out.setOmitted(Field::Property, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AutomationTargetClip::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::Property)) {
        obj.insert(QStringLiteral("property"), QJsonValue(property));
    }
    return obj;
}

AutomationTarget fromJson_AutomationTarget(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("kind"));
        if (disc.isString() && disc.toString() == QStringLiteral("mixer")) {
            return AutomationTargetMixer::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("device")) {
            return AutomationTargetDevice::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("clip")) {
            return AutomationTargetClip::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_AutomationTarget(const AutomationTarget& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, AutomationTargetMixer>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, AutomationTargetDevice>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, AutomationTargetClip>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

AutomationLanePointsItem AutomationLanePointsItem::fromJson(const QJsonObject& obj) {
    AutomationLanePointsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("timeMs")) {
            if (val.isDouble()) {
                out.timeMs = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if (val.isDouble()) {
                out.value = val.toDouble();
                out.setOmitted(Field::Value, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AutomationLanePointsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("timeMs"), QJsonValue(timeMs));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), QJsonValue(value));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

AutomationLane AutomationLane::fromJson(const QJsonObject& obj) {
    AutomationLane out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("target")) {
            out.target = fromJson_AutomationTarget(val);
            out.setOmitted(Field::Target, false);
        }
        else if (key == QStringLiteral("points")) {
            if (val.isArray()) {
                out.points = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AutomationLanePointsItem>{}; std::vector<AutomationLanePointsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AutomationLanePointsItem::fromJson(el.toObject())); } return List<AutomationLanePointsItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Points, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AutomationLane::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), toJson_AutomationTarget(target));
    }
    if (has(Field::Points)) {
        obj.insert(QStringLiteral("points"), [&]() { QJsonArray a; for (const auto& el : (points)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (enabled.has_value()) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(*enabled));
    }
    return obj;
}

StepKey StepKey::fromJson(const QJsonObject& obj) {
    StepKey out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("tonic")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.tonic = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Tonic, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepKeyMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepKey::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Tonic)) {
        obj.insert(QStringLiteral("tonic"), QJsonValue(static_cast<qint64>(tonic)));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    return obj;
}

StepRowAssignmentNote StepRowAssignmentNote::fromJson(const QJsonObject& obj) {
    StepRowAssignmentNote out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitch")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.pitch = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Pitch, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepRowAssignmentNote::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Pitch)) {
        obj.insert(QStringLiteral("pitch"), QJsonValue(static_cast<qint64>(pitch)));
    }
    return obj;
}

StepRowAssignmentMelodic StepRowAssignmentMelodic::fromJson(const QJsonObject& obj) {
    StepRowAssignmentMelodic out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitch")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.pitch = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Pitch, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepRowAssignmentMelodic::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Pitch)) {
        obj.insert(QStringLiteral("pitch"), QJsonValue(static_cast<qint64>(pitch)));
    }
    return obj;
}

StepRowAssignmentKit StepRowAssignmentKit::fromJson(const QJsonObject& obj) {
    StepRowAssignmentKit out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pad")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.pad = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Pad, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepRowAssignmentKit::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Pad)) {
        obj.insert(QStringLiteral("pad"), QJsonValue(static_cast<qint64>(pad)));
    }
    return obj;
}

StepRowAssignmentDegree StepRowAssignmentDegree::fromJson(const QJsonObject& obj) {
    StepRowAssignmentDegree out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("degree")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepDegree(val.toString())) {
                    out.degree = *parsed;
                    out.setOmitted(Field::Degree, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("octave")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.octave = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Octave, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepRowAssignmentDegree::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Degree)) {
        obj.insert(QStringLiteral("degree"), QJsonValue(toJsonString(degree)));
    }
    if (has(Field::Octave)) {
        obj.insert(QStringLiteral("octave"), QJsonValue(static_cast<qint64>(octave)));
    }
    return obj;
}

StepAutomationTargetCc StepAutomationTargetCc::fromJson(const QJsonObject& obj) {
    StepAutomationTargetCc out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cc")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.cc = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Cc, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepAutomationTargetCc::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::Cc)) {
        obj.insert(QStringLiteral("cc"), QJsonValue(static_cast<qint64>(cc)));
    }
    return obj;
}

StepAutomationTargetPitchBend StepAutomationTargetPitchBend::fromJson(const QJsonObject& obj) {
    StepAutomationTargetPitchBend out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepAutomationTargetPitchBend::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    return obj;
}

StepAutomationTargetChannelPressure StepAutomationTargetChannelPressure::fromJson(const QJsonObject& obj) {
    StepAutomationTargetChannelPressure out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepAutomationTargetChannelPressure::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    return obj;
}

StepAutomationTargetDevice StepAutomationTargetDevice::fromJson(const QJsonObject& obj) {
    StepAutomationTargetDevice out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("deviceId")) {
            if (val.isString()) {
                out.deviceId = val.toString();
                out.setOmitted(Field::DeviceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("param")) {
            if (val.isString()) {
                out.param = val.toString();
                out.setOmitted(Field::Param, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepAutomationTargetDevice::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::DeviceId)) {
        obj.insert(QStringLiteral("deviceId"), QJsonValue(deviceId));
    }
    if (has(Field::Param)) {
        obj.insert(QStringLiteral("param"), QJsonValue(param));
    }
    return obj;
}

StepAutomationTarget fromJson_StepAutomationTarget(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("kind"));
        if (disc.isString() && disc.toString() == QStringLiteral("cc")) {
            return StepAutomationTargetCc::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("pitchBend")) {
            return StepAutomationTargetPitchBend::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("channelPressure")) {
            return StepAutomationTargetChannelPressure::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("device")) {
            return StepAutomationTargetDevice::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_StepAutomationTarget(const StepAutomationTarget& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, StepAutomationTargetCc>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepAutomationTargetPitchBend>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepAutomationTargetChannelPressure>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepAutomationTargetDevice>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

StepRowAssignmentAutomation StepRowAssignmentAutomation::fromJson(const QJsonObject& obj) {
    StepRowAssignmentAutomation out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("target")) {
            out.target = fromJson_StepAutomationTarget(val);
            out.setOmitted(Field::Target, false);
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepRowAssignmentAutomation::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), toJson_StepAutomationTarget(target));
    }
    return obj;
}

StepRowAssignment fromJson_StepRowAssignment(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("note")) {
            return StepRowAssignmentNote::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("melodic")) {
            return StepRowAssignmentMelodic::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("kit")) {
            return StepRowAssignmentKit::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("degree")) {
            return StepRowAssignmentDegree::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("automation")) {
            return StepRowAssignmentAutomation::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_StepRowAssignment(const StepRowAssignment& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, StepRowAssignmentNote>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepRowAssignmentMelodic>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepRowAssignmentKit>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepRowAssignmentDegree>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepRowAssignmentAutomation>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

StepConditionAlways StepConditionAlways::fromJson(const QJsonObject& obj) {
    StepConditionAlways out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepConditionAlways::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    return obj;
}

StepConditionRecurrence StepConditionRecurrence::fromJson(const QJsonObject& obj) {
    StepConditionRecurrence out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("iteration")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.iteration = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Iteration, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cycles")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.cycles = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Cycles, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepConditionRecurrence::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Iteration)) {
        obj.insert(QStringLiteral("iteration"), QJsonValue(static_cast<qint64>(iteration)));
    }
    if (has(Field::Cycles)) {
        obj.insert(QStringLiteral("cycles"), QJsonValue(static_cast<qint64>(cycles)));
    }
    return obj;
}

StepConditionFirst StepConditionFirst::fromJson(const QJsonObject& obj) {
    StepConditionFirst out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepConditionFirst::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    return obj;
}

StepConditionLast StepConditionLast::fromJson(const QJsonObject& obj) {
    StepConditionLast out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepConditionLast::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    return obj;
}

StepCondition fromJson_StepCondition(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("always")) {
            return StepConditionAlways::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("recurrence")) {
            return StepConditionRecurrence::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("first")) {
            return StepConditionFirst::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("last")) {
            return StepConditionLast::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_StepCondition(const StepCondition& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, StepConditionAlways>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepConditionRecurrence>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepConditionFirst>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, StepConditionLast>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

StepCell StepCell::fromJson(const QJsonObject& obj) {
    StepCell out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("on")) {
            if (val.isBool()) {
                out.on = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocity")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.velocity = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gate")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.gate = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tie")) {
            if (val.isBool()) {
                out.tie = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("note")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.note = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("octave")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.octave = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("repeat")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.repeat = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("chance")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.chance = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offset")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.offset = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stepRate")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepRate(val.toString())) {
                    out.stepRate = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("skip")) {
            if (val.isBool()) {
                out.skip = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if (val.isDouble()) {
                out.value = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("condition")) {
            out.condition = Box<StepCondition>(fromJson_StepCondition(val));
        }
        else if (key == QStringLiteral("midiChannel")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.midiChannel = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("articulation")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.articulation = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocityRamp")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.velocityRamp = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocityCurve")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.velocityCurve = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("distribution")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.distribution = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepCell::toJson() const {
    QJsonObject obj = extras;
    if (on.has_value()) {
        obj.insert(QStringLiteral("on"), QJsonValue(*on));
    }
    if (velocity.has_value()) {
        obj.insert(QStringLiteral("velocity"), QJsonValue(static_cast<qint64>(*velocity)));
    }
    if (gate.has_value()) {
        obj.insert(QStringLiteral("gate"), QJsonValue(static_cast<qint64>(*gate)));
    }
    if (tie.has_value()) {
        obj.insert(QStringLiteral("tie"), QJsonValue(*tie));
    }
    if (note.has_value()) {
        obj.insert(QStringLiteral("note"), QJsonValue(static_cast<qint64>(*note)));
    }
    if (octave.has_value()) {
        obj.insert(QStringLiteral("octave"), QJsonValue(static_cast<qint64>(*octave)));
    }
    if (repeat.has_value()) {
        obj.insert(QStringLiteral("repeat"), QJsonValue(static_cast<qint64>(*repeat)));
    }
    if (chance.has_value()) {
        obj.insert(QStringLiteral("chance"), QJsonValue(static_cast<qint64>(*chance)));
    }
    if (offset.has_value()) {
        obj.insert(QStringLiteral("offset"), QJsonValue(static_cast<qint64>(*offset)));
    }
    if (stepRate.has_value()) {
        obj.insert(QStringLiteral("stepRate"), QJsonValue(toJsonString(*stepRate)));
    }
    if (skip.has_value()) {
        obj.insert(QStringLiteral("skip"), QJsonValue(*skip));
    }
    if (value.has_value()) {
        obj.insert(QStringLiteral("value"), QJsonValue(*value));
    }
    if (condition.has_value()) {
        obj.insert(QStringLiteral("condition"), toJson_StepCondition((condition->get())));
    }
    if (midiChannel.has_value()) {
        obj.insert(QStringLiteral("midiChannel"), QJsonValue(static_cast<qint64>(*midiChannel)));
    }
    if (articulation.has_value()) {
        obj.insert(QStringLiteral("articulation"), QJsonValue(static_cast<qint64>(*articulation)));
    }
    if (velocityRamp.has_value()) {
        obj.insert(QStringLiteral("velocityRamp"), QJsonValue(static_cast<qint64>(*velocityRamp)));
    }
    if (velocityCurve.has_value()) {
        obj.insert(QStringLiteral("velocityCurve"), QJsonValue(static_cast<qint64>(*velocityCurve)));
    }
    if (distribution.has_value()) {
        obj.insert(QStringLiteral("distribution"), QJsonValue(static_cast<qint64>(*distribution)));
    }
    return obj;
}

StepRow StepRow::fromJson(const QJsonObject& obj) {
    StepRow out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assignment")) {
            out.assignment = fromJson_StepRowAssignment(val);
            out.setOmitted(Field::Assignment, false);
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mute")) {
            if (val.isBool()) {
                out.mute = val.toBool();
                out.setOmitted(Field::Mute, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("solo")) {
            if (val.isBool()) {
                out.solo = val.toBool();
                out.setOmitted(Field::Solo, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lengthSteps")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.lengthSteps = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::LengthSteps, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopStart")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.loopStart = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::LoopStart, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopEnd")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.loopEnd = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::LoopEnd, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stepRate")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepRate(val.toString())) {
                    out.stepRate = *parsed;
                    out.setOmitted(Field::StepRate, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("playback")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepPlaybackMode(val.toString())) {
                    out.playback = *parsed;
                    out.setOmitted(Field::Playback, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("midiChannel")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.midiChannel = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::MidiChannel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("automationMode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepAutomationMode(val.toString())) {
                    out.automationMode = *parsed;
                    out.setOmitted(Field::AutomationMode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subrows")) {
            if (val.isArray()) {
                out.subrows = [&]() { std::vector<StepEditMode> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJsonString_StepEditMode(el.toString()).value_or(StepEditMode{})); } return v; }();
                out.setOmitted(Field::Subrows, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("subrowsExpanded")) {
            if (val.isBool()) {
                out.subrowsExpanded = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("steps")) {
            if (val.isArray()) {
                out.steps = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<StepCell>{}; std::vector<StepCell> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(StepCell::fromJson(el.toObject())); } return List<StepCell>(v.begin(), v.end()); }();
                out.setOmitted(Field::Steps, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepRow::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Assignment)) {
        obj.insert(QStringLiteral("assignment"), toJson_StepRowAssignment(assignment));
    }
    if (name.has_value()) {
        obj.insert(QStringLiteral("name"), QJsonValue(*name));
    }
    if (color.has_value()) {
        obj.insert(QStringLiteral("color"), QJsonValue(*color));
    }
    if (has(Field::Mute)) {
        obj.insert(QStringLiteral("mute"), QJsonValue(mute));
    }
    if (has(Field::Solo)) {
        obj.insert(QStringLiteral("solo"), QJsonValue(solo));
    }
    if (has(Field::LengthSteps)) {
        obj.insert(QStringLiteral("lengthSteps"), QJsonValue(static_cast<qint64>(lengthSteps)));
    }
    if (has(Field::LoopStart)) {
        obj.insert(QStringLiteral("loopStart"), QJsonValue(static_cast<qint64>(loopStart)));
    }
    if (has(Field::LoopEnd)) {
        obj.insert(QStringLiteral("loopEnd"), QJsonValue(static_cast<qint64>(loopEnd)));
    }
    if (has(Field::StepRate)) {
        obj.insert(QStringLiteral("stepRate"), QJsonValue(toJsonString(stepRate)));
    }
    if (has(Field::Playback)) {
        obj.insert(QStringLiteral("playback"), QJsonValue(toJsonString(playback)));
    }
    if (has(Field::MidiChannel)) {
        obj.insert(QStringLiteral("midiChannel"), QJsonValue(static_cast<qint64>(midiChannel)));
    }
    if (has(Field::AutomationMode)) {
        obj.insert(QStringLiteral("automationMode"), QJsonValue(toJsonString(automationMode)));
    }
    if (has(Field::Subrows)) {
        obj.insert(QStringLiteral("subrows"), [&]() { QJsonArray a; for (const auto& el : (subrows)) { a.append(QJsonValue(toJsonString(el))); } return QJsonValue(a); }());
    }
    if (subrowsExpanded.has_value()) {
        obj.insert(QStringLiteral("subrowsExpanded"), QJsonValue(*subrowsExpanded));
    }
    if (has(Field::Steps)) {
        obj.insert(QStringLiteral("steps"), [&]() { QJsonArray a; for (const auto& el : (steps)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

StepPattern StepPattern::fromJson(const QJsonObject& obj) {
    StepPattern out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Version, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.seed = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Seed, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lengthSteps")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.lengthSteps = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::LengthSteps, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stepRate")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepRate(val.toString())) {
                    out.stepRate = *parsed;
                    out.setOmitted(Field::StepRate, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("playback")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepPlaybackMode(val.toString())) {
                    out.playback = *parsed;
                    out.setOmitted(Field::Playback, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("legato")) {
            if (val.isBool()) {
                out.legato = val.toBool();
                out.setOmitted(Field::Legato, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("swing")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.swing = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Swing, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("swingDivision")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepSwingDivision(val.toString())) {
                    out.swingDivision = *parsed;
                    out.setOmitted(Field::SwingDivision, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitchSource")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepPitchSource(val.toString())) {
                    out.pitchSource = *parsed;
                    out.setOmitted(Field::PitchSource, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("key")) {
            if (val.isObject()) {
                out.key = Box<StepKey>(StepKey::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepScaleId(val.toString())) {
                    out.scale = *parsed;
                    out.setOmitted(Field::Scale, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("noTranspose")) {
            if (val.isBool()) {
                out.noTranspose = val.toBool();
                out.setOmitted(Field::NoTranspose, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scaleQuantize")) {
            if (val.isBool()) {
                out.scaleQuantize = val.toBool();
                out.setOmitted(Field::ScaleQuantize, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("midiChannel")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.midiChannel = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::MidiChannel, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("automationMode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepAutomationMode(val.toString())) {
                    out.automationMode = *parsed;
                    out.setOmitted(Field::AutomationMode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mono")) {
            if (val.isBool()) {
                out.mono = val.toBool();
                out.setOmitted(Field::Mono, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rowSort")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StepRowSort(val.toString())) {
                    out.rowSort = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rows")) {
            if (val.isArray()) {
                out.rows = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<StepRow>{}; std::vector<StepRow> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(StepRow::fromJson(el.toObject())); } return List<StepRow>(v.begin(), v.end()); }();
                out.setOmitted(Field::Rows, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StepPattern::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Version)) {
        obj.insert(QStringLiteral("version"), QJsonValue(static_cast<qint64>(version)));
    }
    if (has(Field::Seed)) {
        obj.insert(QStringLiteral("seed"), QJsonValue(static_cast<qint64>(seed)));
    }
    if (has(Field::LengthSteps)) {
        obj.insert(QStringLiteral("lengthSteps"), QJsonValue(static_cast<qint64>(lengthSteps)));
    }
    if (has(Field::StepRate)) {
        obj.insert(QStringLiteral("stepRate"), QJsonValue(toJsonString(stepRate)));
    }
    if (has(Field::Playback)) {
        obj.insert(QStringLiteral("playback"), QJsonValue(toJsonString(playback)));
    }
    if (has(Field::Legato)) {
        obj.insert(QStringLiteral("legato"), QJsonValue(legato));
    }
    if (has(Field::Swing)) {
        obj.insert(QStringLiteral("swing"), QJsonValue(static_cast<qint64>(swing)));
    }
    if (has(Field::SwingDivision)) {
        obj.insert(QStringLiteral("swingDivision"), QJsonValue(toJsonString(swingDivision)));
    }
    if (has(Field::PitchSource)) {
        obj.insert(QStringLiteral("pitchSource"), QJsonValue(toJsonString(pitchSource)));
    }
    if (key.has_value()) {
        obj.insert(QStringLiteral("key"), QJsonValue(((key->get())).toJson()));
    }
    if (has(Field::Scale)) {
        obj.insert(QStringLiteral("scale"), QJsonValue(toJsonString(scale)));
    }
    if (has(Field::NoTranspose)) {
        obj.insert(QStringLiteral("noTranspose"), QJsonValue(noTranspose));
    }
    if (has(Field::ScaleQuantize)) {
        obj.insert(QStringLiteral("scaleQuantize"), QJsonValue(scaleQuantize));
    }
    if (has(Field::MidiChannel)) {
        obj.insert(QStringLiteral("midiChannel"), QJsonValue(static_cast<qint64>(midiChannel)));
    }
    if (has(Field::AutomationMode)) {
        obj.insert(QStringLiteral("automationMode"), QJsonValue(toJsonString(automationMode)));
    }
    if (has(Field::Mono)) {
        obj.insert(QStringLiteral("mono"), QJsonValue(mono));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (rowSort.has_value()) {
        obj.insert(QStringLiteral("rowSort"), QJsonValue(toJsonString(*rowSort)));
    }
    if (has(Field::Rows)) {
        obj.insert(QStringLiteral("rows"), [&]() { QJsonArray a; for (const auto& el : (rows)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

TimelineTrack TimelineTrack::fromJson(const QJsonObject& obj) {
    TimelineTrack out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineTrackType(val.toString())) {
                    out.type = *parsed;
                    out.setOmitted(Field::Type, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("index")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.index = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Index, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("folderId")) {
            if (val.isString()) {
                out.folderId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("visible")) {
            if (val.isBool()) {
                out.visible = val.toBool();
                out.setOmitted(Field::Visible, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("locked")) {
            if (val.isBool()) {
                out.locked = val.toBool();
                out.setOmitted(Field::Locked, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("muted")) {
            if (val.isBool()) {
                out.muted = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("solo")) {
            if (val.isBool()) {
                out.solo = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("heightPx")) {
            if (val.isDouble()) {
                out.heightPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("effects")) {
            if (val.isArray()) {
                out.effects = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TrackEffect>{}; std::vector<TrackEffect> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_TrackEffect(el)); } return List<TrackEffect>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("instrument")) {
            out.instrument = Box<MidiInstrument>(fromJson_MidiInstrument(val));
        }
        else if (key == QStringLiteral("volumeDb")) {
            if (val.isDouble()) {
                out.volumeDb = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pan")) {
            if (val.isDouble()) {
                out.pan = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("chords")) {
            if (val.isArray()) {
                out.chords = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineChord>{}; std::vector<TimelineChord> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineChord::fromJson(el.toObject())); } return List<TimelineChord>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("automation")) {
            if (val.isArray()) {
                out.automation = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AutomationLane>{}; std::vector<AutomationLane> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AutomationLane::fromJson(el.toObject())); } return List<AutomationLane>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("automationMode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineTrackAutomationMode(val.toString())) {
                    out.automationMode = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("musicRole")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MusicRole(val.toString())) {
                    out.musicRole = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stepTemplate")) {
            if (val.isObject()) {
                out.stepTemplate = Box<StepPattern>(StepPattern::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineTrack::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(toJsonString(type)));
    }
    if (has(Field::Index)) {
        obj.insert(QStringLiteral("index"), QJsonValue(static_cast<qint64>(index)));
    }
    if (folderId.has_value()) {
        obj.insert(QStringLiteral("folderId"), QJsonValue(*folderId));
    }
    if (has(Field::Visible)) {
        obj.insert(QStringLiteral("visible"), QJsonValue(visible));
    }
    if (has(Field::Locked)) {
        obj.insert(QStringLiteral("locked"), QJsonValue(locked));
    }
    if (muted.has_value()) {
        obj.insert(QStringLiteral("muted"), QJsonValue(*muted));
    }
    if (solo.has_value()) {
        obj.insert(QStringLiteral("solo"), QJsonValue(*solo));
    }
    if (heightPx.has_value()) {
        obj.insert(QStringLiteral("heightPx"), QJsonValue(*heightPx));
    }
    if (effects.has_value()) {
        obj.insert(QStringLiteral("effects"), [&]() { QJsonArray a; for (const auto& el : (*effects)) { a.append(toJson_TrackEffect(el)); } return QJsonValue(a); }());
    }
    if (instrument.has_value()) {
        obj.insert(QStringLiteral("instrument"), toJson_MidiInstrument((instrument->get())));
    }
    if (volumeDb.has_value()) {
        obj.insert(QStringLiteral("volumeDb"), QJsonValue(*volumeDb));
    }
    if (pan.has_value()) {
        obj.insert(QStringLiteral("pan"), QJsonValue(*pan));
    }
    if (chords.has_value()) {
        obj.insert(QStringLiteral("chords"), [&]() { QJsonArray a; for (const auto& el : (*chords)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (automation.has_value()) {
        obj.insert(QStringLiteral("automation"), [&]() { QJsonArray a; for (const auto& el : (*automation)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (automationMode.has_value()) {
        obj.insert(QStringLiteral("automationMode"), QJsonValue(toJsonString(*automationMode)));
    }
    if (musicRole.has_value()) {
        obj.insert(QStringLiteral("musicRole"), QJsonValue(toJsonString(*musicRole)));
    }
    if (stepTemplate.has_value()) {
        obj.insert(QStringLiteral("stepTemplate"), QJsonValue(((stepTemplate->get())).toJson()));
    }
    return obj;
}

TimelineTrackFolder TimelineTrackFolder::fromJson(const QJsonObject& obj) {
    TimelineTrackFolder out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineTrackFolder::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    return obj;
}

TimelineClipQuantize TimelineClipQuantize::fromJson(const QJsonObject& obj) {
    TimelineClipQuantize out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("grid")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipQuantizeGrid(val.toString())) {
                    out.grid = *parsed;
                    out.setOmitted(Field::Grid, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
                out.setOmitted(Field::Strength, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipQuantize::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Grid)) {
        obj.insert(QStringLiteral("grid"), QJsonValue(toJsonString(grid)));
    }
    if (has(Field::Strength)) {
        obj.insert(QStringLiteral("strength"), QJsonValue(strength));
    }
    return obj;
}

ProductionGenerationSnapshotReferencesItem ProductionGenerationSnapshotReferencesItem::fromJson(const QJsonObject& obj) {
    ProductionGenerationSnapshotReferencesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("entityId")) {
            if (val.isString()) {
                out.entityId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("descriptor")) {
            if (val.isString()) {
                out.descriptor = val.toString();
                out.setOmitted(Field::Descriptor, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("revision")) {
            if (val.isString()) {
                out.revision = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionGenerationSnapshotReferencesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (entityId.has_value()) {
        obj.insert(QStringLiteral("entityId"), QJsonValue(*entityId));
    }
    if (has(Field::Descriptor)) {
        obj.insert(QStringLiteral("descriptor"), QJsonValue(descriptor));
    }
    if (revision.has_value()) {
        obj.insert(QStringLiteral("revision"), QJsonValue(*revision));
    }
    return obj;
}

ProductionGenerationSnapshotSpeech ProductionGenerationSnapshotSpeech::fromJson(const QJsonObject& obj) {
    ProductionGenerationSnapshotSpeech out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("text")) {
            if (val.isString()) {
                out.text = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            out.voice = val;
        }
        else if (key == QStringLiteral("audioAssetId")) {
            if (val.isString()) {
                out.audioAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scriptId")) {
            if (val.isString()) {
                out.scriptId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scriptLineId")) {
            if (val.isString()) {
                out.scriptLineId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speakerId")) {
            if (val.isString()) {
                out.speakerId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("takeId")) {
            if (val.isString()) {
                out.takeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionGenerationSnapshotSpeech::toJson() const {
    QJsonObject obj = extras;
    if (text.has_value()) {
        obj.insert(QStringLiteral("text"), QJsonValue(*text));
    }
    if (direction.has_value()) {
        obj.insert(QStringLiteral("direction"), QJsonValue(*direction));
    }
    if (voice.has_value()) {
        obj.insert(QStringLiteral("voice"), *voice);
    }
    if (audioAssetId.has_value()) {
        obj.insert(QStringLiteral("audioAssetId"), QJsonValue(*audioAssetId));
    }
    if (scriptId.has_value()) {
        obj.insert(QStringLiteral("scriptId"), QJsonValue(*scriptId));
    }
    if (scriptLineId.has_value()) {
        obj.insert(QStringLiteral("scriptLineId"), QJsonValue(*scriptLineId));
    }
    if (speakerId.has_value()) {
        obj.insert(QStringLiteral("speakerId"), QJsonValue(*speakerId));
    }
    if (takeId.has_value()) {
        obj.insert(QStringLiteral("takeId"), QJsonValue(*takeId));
    }
    if (durationMs.has_value()) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(*durationMs));
    }
    return obj;
}

ProductionPlayableWindow ProductionPlayableWindow::fromJson(const QJsonObject& obj) {
    ProductionPlayableWindow out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("startMs")) {
            if (val.isDouble()) {
                out.startMs = val.toDouble();
                out.setOmitted(Field::StartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("endMs")) {
            if (val.isDouble()) {
                out.endMs = val.toDouble();
                out.setOmitted(Field::EndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionPlayableWindow::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::StartMs)) {
        obj.insert(QStringLiteral("startMs"), QJsonValue(startMs));
    }
    if (has(Field::EndMs)) {
        obj.insert(QStringLiteral("endMs"), QJsonValue(endMs));
    }
    return obj;
}

ProductionGenerationSnapshotSourceContext ProductionGenerationSnapshotSourceContext::fromJson(const QJsonObject& obj) {
    ProductionGenerationSnapshotSourceContext out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sequenceId")) {
            if (val.isString()) {
                out.sequenceId = val.toString();
                out.setOmitted(Field::SequenceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clipId")) {
            if (val.isString()) {
                out.clipId = val.toString();
                out.setOmitted(Field::ClipId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceAssetId")) {
            if (val.isString()) {
                out.sourceAssetId = val.toString();
                out.setOmitted(Field::SourceAssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceTakeId")) {
            if (val.isString()) {
                out.sourceTakeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceStartMs")) {
            if (val.isDouble()) {
                out.sourceStartMs = val.toDouble();
                out.setOmitted(Field::SourceStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceEndMs")) {
            if (val.isDouble()) {
                out.sourceEndMs = val.toDouble();
                out.setOmitted(Field::SourceEndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timelineStartMs")) {
            if (val.isDouble()) {
                out.timelineStartMs = val.toDouble();
                out.setOmitted(Field::TimelineStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timelineDurationMs")) {
            if (val.isDouble()) {
                out.timelineDurationMs = val.toDouble();
                out.setOmitted(Field::TimelineDurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speedMultiplier")) {
            if (val.isDouble()) {
                out.speedMultiplier = val.toDouble();
                out.setOmitted(Field::SpeedMultiplier, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionGenerationSnapshotSourceContext::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SequenceId)) {
        obj.insert(QStringLiteral("sequenceId"), QJsonValue(sequenceId));
    }
    if (has(Field::ClipId)) {
        obj.insert(QStringLiteral("clipId"), QJsonValue(clipId));
    }
    if (has(Field::SourceAssetId)) {
        obj.insert(QStringLiteral("sourceAssetId"), QJsonValue(sourceAssetId));
    }
    if (sourceTakeId.has_value()) {
        obj.insert(QStringLiteral("sourceTakeId"), QJsonValue(*sourceTakeId));
    }
    if (has(Field::SourceStartMs)) {
        obj.insert(QStringLiteral("sourceStartMs"), QJsonValue(sourceStartMs));
    }
    if (has(Field::SourceEndMs)) {
        obj.insert(QStringLiteral("sourceEndMs"), QJsonValue(sourceEndMs));
    }
    if (has(Field::TimelineStartMs)) {
        obj.insert(QStringLiteral("timelineStartMs"), QJsonValue(timelineStartMs));
    }
    if (has(Field::TimelineDurationMs)) {
        obj.insert(QStringLiteral("timelineDurationMs"), QJsonValue(timelineDurationMs));
    }
    if (has(Field::SpeedMultiplier)) {
        obj.insert(QStringLiteral("speedMultiplier"), QJsonValue(speedMultiplier));
    }
    return obj;
}

ProductionGenerationSnapshot ProductionGenerationSnapshot::fromJson(const QJsonObject& obj) {
    ProductionGenerationSnapshot out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("schemaVersion")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.schemaVersion = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SchemaVersion, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("batchId")) {
            if (val.isString()) {
                out.batchId = val.toString();
                out.setOmitted(Field::BatchId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requestId")) {
            if (val.isString()) {
                out.requestId = val.toString();
                out.setOmitted(Field::RequestId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("candidateId")) {
            if (val.isString()) {
                out.candidateId = val.toString();
                out.setOmitted(Field::CandidateId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("variationId")) {
            if (val.isString()) {
                out.variationId = val.toString();
                out.setOmitted(Field::VariationId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("variationIndex")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.variationIndex = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::VariationIndex, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("destinationKind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionDestinationKind(val.toString())) {
                    out.destinationKind = *parsed;
                    out.setOmitted(Field::DestinationKind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("destinationId")) {
            if (val.isString()) {
                out.destinationId = val.toString();
                out.setOmitted(Field::DestinationId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ownerId")) {
            if (val.isString()) {
                out.ownerId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("projectId")) {
            if (val.isString()) {
                out.projectId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("documentId")) {
            if (val.isString()) {
                out.documentId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("targetVersion")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.targetVersion = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("originatingBeatId")) {
            if (val.isString()) {
                out.originatingBeatId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("originatingShotId")) {
            if (val.isString()) {
                out.originatingShotId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("operation")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionOperation(val.toString())) {
                    out.operation = *parsed;
                    out.setOmitted(Field::Operation, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("authoringFingerprint")) {
            if (val.isString()) {
                out.authoringFingerprint = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("entityIds")) {
            if (val.isArray()) {
                out.entityIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("referenceAssetIds")) {
            if (val.isArray()) {
                out.referenceAssetIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("references")) {
            if (val.isArray()) {
                out.references = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ProductionGenerationSnapshotReferencesItem>{}; std::vector<ProductionGenerationSnapshotReferencesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ProductionGenerationSnapshotReferencesItem::fromJson(el.toObject())); } return List<ProductionGenerationSnapshotReferencesItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requiredCapabilities")) {
            if (val.isArray()) {
                out.requiredCapabilities = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("executionRoute")) {
            if (val.isString()) {
                out.executionRoute = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prompt")) {
            if (val.isString()) {
                out.prompt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speech")) {
            if (val.isObject()) {
                out.speech = Box<ProductionGenerationSnapshotSpeech>(ProductionGenerationSnapshotSpeech::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parameters")) {
            out.parameters = val;
        }
        else if (key == QStringLiteral("outputFormat")) {
            if (val.isString()) {
                out.outputFormat = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requestedDurationMs")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.requestedDurationMs = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("playableWindow")) {
            if (val.isObject()) {
                out.playableWindow = Box<ProductionPlayableWindow>(ProductionPlayableWindow::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parentTakeId")) {
            if (val.isString()) {
                out.parentTakeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceContext")) {
            if (val.isObject()) {
                out.sourceContext = Box<ProductionGenerationSnapshotSourceContext>(ProductionGenerationSnapshotSourceContext::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionGenerationSnapshot::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SchemaVersion)) {
        obj.insert(QStringLiteral("schemaVersion"), QJsonValue(static_cast<qint64>(schemaVersion)));
    }
    if (has(Field::BatchId)) {
        obj.insert(QStringLiteral("batchId"), QJsonValue(batchId));
    }
    if (has(Field::RequestId)) {
        obj.insert(QStringLiteral("requestId"), QJsonValue(requestId));
    }
    if (has(Field::CandidateId)) {
        obj.insert(QStringLiteral("candidateId"), QJsonValue(candidateId));
    }
    if (has(Field::VariationId)) {
        obj.insert(QStringLiteral("variationId"), QJsonValue(variationId));
    }
    if (has(Field::VariationIndex)) {
        obj.insert(QStringLiteral("variationIndex"), QJsonValue(static_cast<qint64>(variationIndex)));
    }
    if (has(Field::DestinationKind)) {
        obj.insert(QStringLiteral("destinationKind"), QJsonValue(toJsonString(destinationKind)));
    }
    if (has(Field::DestinationId)) {
        obj.insert(QStringLiteral("destinationId"), QJsonValue(destinationId));
    }
    if (ownerId.has_value()) {
        obj.insert(QStringLiteral("ownerId"), QJsonValue(*ownerId));
    }
    if (projectId.has_value()) {
        obj.insert(QStringLiteral("projectId"), QJsonValue(*projectId));
    }
    if (documentId.has_value()) {
        obj.insert(QStringLiteral("documentId"), QJsonValue(*documentId));
    }
    if (targetVersion.has_value()) {
        obj.insert(QStringLiteral("targetVersion"), QJsonValue(static_cast<qint64>(*targetVersion)));
    }
    if (originatingBeatId.has_value()) {
        obj.insert(QStringLiteral("originatingBeatId"), QJsonValue(*originatingBeatId));
    }
    if (originatingShotId.has_value()) {
        obj.insert(QStringLiteral("originatingShotId"), QJsonValue(*originatingShotId));
    }
    if (has(Field::Operation)) {
        obj.insert(QStringLiteral("operation"), QJsonValue(toJsonString(operation)));
    }
    if (authoringFingerprint.has_value()) {
        obj.insert(QStringLiteral("authoringFingerprint"), QJsonValue(*authoringFingerprint));
    }
    if (entityIds.has_value()) {
        obj.insert(QStringLiteral("entityIds"), [&]() { QJsonArray a; for (const auto& el : (*entityIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (referenceAssetIds.has_value()) {
        obj.insert(QStringLiteral("referenceAssetIds"), [&]() { QJsonArray a; for (const auto& el : (*referenceAssetIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (references.has_value()) {
        obj.insert(QStringLiteral("references"), [&]() { QJsonArray a; for (const auto& el : (*references)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (requiredCapabilities.has_value()) {
        obj.insert(QStringLiteral("requiredCapabilities"), [&]() { QJsonArray a; for (const auto& el : (*requiredCapabilities)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (executionRoute.has_value()) {
        obj.insert(QStringLiteral("executionRoute"), QJsonValue(*executionRoute));
    }
    if (prompt.has_value()) {
        obj.insert(QStringLiteral("prompt"), QJsonValue(*prompt));
    }
    if (speech.has_value()) {
        obj.insert(QStringLiteral("speech"), QJsonValue(((speech->get())).toJson()));
    }
    if (provider.has_value()) {
        obj.insert(QStringLiteral("provider"), QJsonValue(*provider));
    }
    if (model.has_value()) {
        obj.insert(QStringLiteral("model"), QJsonValue(*model));
    }
    if (parameters.has_value()) {
        obj.insert(QStringLiteral("parameters"), *parameters);
    }
    if (outputFormat.has_value()) {
        obj.insert(QStringLiteral("outputFormat"), QJsonValue(*outputFormat));
    }
    if (requestedDurationMs.has_value()) {
        obj.insert(QStringLiteral("requestedDurationMs"), QJsonValue(static_cast<qint64>(*requestedDurationMs)));
    }
    if (playableWindow.has_value()) {
        obj.insert(QStringLiteral("playableWindow"), QJsonValue(((playableWindow->get())).toJson()));
    }
    if (parentTakeId.has_value()) {
        obj.insert(QStringLiteral("parentTakeId"), QJsonValue(*parentTakeId));
    }
    if (sourceContext.has_value()) {
        obj.insert(QStringLiteral("sourceContext"), QJsonValue(((sourceContext->get())).toJson()));
    }
    return obj;
}

CaptionWord CaptionWord::fromJson(const QJsonObject& obj) {
    CaptionWord out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("word")) {
            if (val.isString()) {
                out.word = val.toString();
                out.setOmitted(Field::Word, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("startMs")) {
            if (val.isDouble()) {
                out.startMs = val.toDouble();
                out.setOmitted(Field::StartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("endMs")) {
            if (val.isDouble()) {
                out.endMs = val.toDouble();
                out.setOmitted(Field::EndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_CaptionWordKind(val.toString())) {
                    out.kind = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("confidence")) {
            if (val.isDouble()) {
                out.confidence = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cue")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_CaptionWordCue(val.toString())) {
                    out.cue = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CaptionWord::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Word)) {
        obj.insert(QStringLiteral("word"), QJsonValue(word));
    }
    if (has(Field::StartMs)) {
        obj.insert(QStringLiteral("startMs"), QJsonValue(startMs));
    }
    if (has(Field::EndMs)) {
        obj.insert(QStringLiteral("endMs"), QJsonValue(endMs));
    }
    if (kind.has_value()) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(*kind)));
    }
    if (confidence.has_value()) {
        obj.insert(QStringLiteral("confidence"), QJsonValue(*confidence));
    }
    if (cue.has_value()) {
        obj.insert(QStringLiteral("cue"), QJsonValue(toJsonString(*cue)));
    }
    return obj;
}

ProductionCandidateResultAudio ProductionCandidateResultAudio::fromJson(const QJsonObject& obj) {
    ProductionCandidateResultAudio out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("playback")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioPlayback(val.toString())) {
                    out.playback = *parsed;
                    out.setOmitted(Field::Playback, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("words")) {
            if (val.isArray()) {
                out.words = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<CaptionWord>{}; std::vector<CaptionWord> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(CaptionWord::fromJson(el.toObject())); } return List<CaptionWord>(v.begin(), v.end()); }();
                out.setOmitted(Field::Words, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionCandidateResultAudio::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Playback)) {
        obj.insert(QStringLiteral("playback"), QJsonValue(toJsonString(playback)));
    }
    if (has(Field::Words)) {
        obj.insert(QStringLiteral("words"), [&]() { QJsonArray a; for (const auto& el : (words)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ProductionCandidateResult ProductionCandidateResult::fromJson(const QJsonObject& obj) {
    ProductionCandidateResult out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sourceDurationMs")) {
            if (val.isDouble()) {
                out.sourceDurationMs = val.toDouble();
                out.setOmitted(Field::SourceDurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("playableWindow")) {
            if (val.isObject()) {
                out.playableWindow = ProductionPlayableWindow::fromJson(val.toObject());
                out.setOmitted(Field::PlayableWindow, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("audio")) {
            if (val.isObject()) {
                out.audio = Box<ProductionCandidateResultAudio>(ProductionCandidateResultAudio::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionCandidateResult::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SourceDurationMs)) {
        obj.insert(QStringLiteral("sourceDurationMs"), QJsonValue(sourceDurationMs));
    }
    if (has(Field::PlayableWindow)) {
        obj.insert(QStringLiteral("playableWindow"), QJsonValue((playableWindow).toJson()));
    }
    if (audio.has_value()) {
        obj.insert(QStringLiteral("audio"), QJsonValue(((audio->get())).toJson()));
    }
    return obj;
}

ClipVersionGenerationRecipe ClipVersionGenerationRecipe::fromJson(const QJsonObject& obj) {
    ClipVersionGenerationRecipe out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("schemaVersion")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.schemaVersion = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SchemaVersion, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("task")) {
            if (val.isString()) {
                out.task = val.toString();
                out.setOmitted(Field::Task, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prompt")) {
            if (val.isString()) {
                out.prompt = val.toString();
                out.setOmitted(Field::Prompt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("negativePrompt")) {
            if (val.isString()) {
                out.negativePrompt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aspectRatio")) {
            if (val.isString()) {
                out.aspectRatio = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resolution")) {
            if (val.isString()) {
                out.resolution = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if (val.isDouble()) {
                out.width = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            if (val.isDouble()) {
                out.height = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("numInferenceSteps")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.numInferenceSteps = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.seed = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("referenceAssetIds")) {
            if (val.isArray()) {
                out.referenceAssetIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionGenerationRecipe::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SchemaVersion)) {
        obj.insert(QStringLiteral("schemaVersion"), QJsonValue(static_cast<qint64>(schemaVersion)));
    }
    if (has(Field::Task)) {
        obj.insert(QStringLiteral("task"), QJsonValue(task));
    }
    if (has(Field::Prompt)) {
        obj.insert(QStringLiteral("prompt"), QJsonValue(prompt));
    }
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (negativePrompt.has_value()) {
        obj.insert(QStringLiteral("negativePrompt"), QJsonValue(*negativePrompt));
    }
    if (aspectRatio.has_value()) {
        obj.insert(QStringLiteral("aspectRatio"), QJsonValue(*aspectRatio));
    }
    if (resolution.has_value()) {
        obj.insert(QStringLiteral("resolution"), QJsonValue(*resolution));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), QJsonValue(*width));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), QJsonValue(*height));
    }
    if (strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*strength));
    }
    if (numInferenceSteps.has_value()) {
        obj.insert(QStringLiteral("numInferenceSteps"), QJsonValue(static_cast<qint64>(*numInferenceSteps)));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(static_cast<qint64>(*seed)));
    }
    if (referenceAssetIds.has_value()) {
        obj.insert(QStringLiteral("referenceAssetIds"), [&]() { QJsonArray a; for (const auto& el : (*referenceAssetIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    return obj;
}

ClipVersionLineDeliverySourceContextVoice ClipVersionLineDeliverySourceContextVoice::fromJson(const QJsonObject& obj) {
    ClipVersionLineDeliverySourceContextVoice out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            if (val.isString()) {
                out.voice = val.toString();
                out.setOmitted(Field::Voice, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionLineDeliverySourceContextVoice::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    if (has(Field::Voice)) {
        obj.insert(QStringLiteral("voice"), QJsonValue(voice));
    }
    return obj;
}

ClipVersionLineDeliverySourceContext ClipVersionLineDeliverySourceContext::fromJson(const QJsonObject& obj) {
    ClipVersionLineDeliverySourceContext out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("scriptId")) {
            if (val.isString()) {
                out.scriptId = val.toString();
                out.setOmitted(Field::ScriptId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lineId")) {
            if (val.isString()) {
                out.lineId = val.toString();
                out.setOmitted(Field::LineId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speakerId")) {
            if (val.isString()) {
                out.speakerId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("text")) {
            if (val.isString()) {
                out.text = val.toString();
                out.setOmitted(Field::Text, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            if (val.isObject()) {
                out.voice = ClipVersionLineDeliverySourceContextVoice::fromJson(val.toObject());
                out.setOmitted(Field::Voice, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("language")) {
            if (val.isString()) {
                out.language = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pace")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipVersionLineDeliverySourceContextPace(val.toString())) {
                    out.pace = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("targetDurationMs")) {
            if (val.isDouble()) {
                out.targetDurationMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionLineDeliverySourceContext::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::ScriptId)) {
        obj.insert(QStringLiteral("scriptId"), QJsonValue(scriptId));
    }
    if (has(Field::LineId)) {
        obj.insert(QStringLiteral("lineId"), QJsonValue(lineId));
    }
    if (speakerId.has_value()) {
        obj.insert(QStringLiteral("speakerId"), QJsonValue(*speakerId));
    }
    if (has(Field::Text)) {
        obj.insert(QStringLiteral("text"), QJsonValue(text));
    }
    if (has(Field::Voice)) {
        obj.insert(QStringLiteral("voice"), QJsonValue((voice).toJson()));
    }
    if (direction.has_value()) {
        obj.insert(QStringLiteral("direction"), QJsonValue(*direction));
    }
    if (language.has_value()) {
        obj.insert(QStringLiteral("language"), QJsonValue(*language));
    }
    if (pace.has_value()) {
        obj.insert(QStringLiteral("pace"), QJsonValue(toJsonString(*pace)));
    }
    if (targetDurationMs.has_value()) {
        obj.insert(QStringLiteral("targetDurationMs"), QJsonValue(*targetDurationMs));
    }
    return obj;
}

ClipVersionLineDelivery ClipVersionLineDelivery::fromJson(const QJsonObject& obj) {
    ClipVersionLineDelivery out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("action")) {
            if (val.isString()) {
                out.action = val.toString();
                out.setOmitted(Field::Action, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("modelTask")) {
            if (val.isString()) {
                out.modelTask = val.toString();
                out.setOmitted(Field::ModelTask, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requestId")) {
            if (val.isString()) {
                out.requestId = val.toString();
                out.setOmitted(Field::RequestId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceContext")) {
            if (val.isObject()) {
                out.sourceContext = ClipVersionLineDeliverySourceContext::fromJson(val.toObject());
                out.setOmitted(Field::SourceContext, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("instructions")) {
            if (val.isString()) {
                out.instructions = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speed")) {
            if (val.isDouble()) {
                out.speed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionLineDelivery::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Action)) {
        obj.insert(QStringLiteral("action"), QJsonValue(action));
    }
    if (has(Field::ModelTask)) {
        obj.insert(QStringLiteral("modelTask"), QJsonValue(modelTask));
    }
    if (has(Field::RequestId)) {
        obj.insert(QStringLiteral("requestId"), QJsonValue(requestId));
    }
    if (has(Field::SourceContext)) {
        obj.insert(QStringLiteral("sourceContext"), QJsonValue((sourceContext).toJson()));
    }
    if (instructions.has_value()) {
        obj.insert(QStringLiteral("instructions"), QJsonValue(*instructions));
    }
    if (speed.has_value()) {
        obj.insert(QStringLiteral("speed"), QJsonValue(*speed));
    }
    return obj;
}

ClipVersionSourceMapping ClipVersionSourceMapping::fromJson(const QJsonObject& obj) {
    ClipVersionSourceMapping out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("inPointMs")) {
            if (val.isDouble()) {
                out.inPointMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outPointMs")) {
            if (val.isDouble()) {
                out.outPointMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speedMultiplier")) {
            if (val.isDouble()) {
                out.speedMultiplier = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speedBaked")) {
            if (val.isBool()) {
                out.speedBaked = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionSourceMapping::toJson() const {
    QJsonObject obj = extras;
    if (inPointMs.has_value()) {
        obj.insert(QStringLiteral("inPointMs"), QJsonValue(*inPointMs));
    }
    if (outPointMs.has_value()) {
        obj.insert(QStringLiteral("outPointMs"), QJsonValue(*outPointMs));
    }
    if (speedMultiplier.has_value()) {
        obj.insert(QStringLiteral("speedMultiplier"), QJsonValue(*speedMultiplier));
    }
    if (speedBaked.has_value()) {
        obj.insert(QStringLiteral("speedBaked"), QJsonValue(*speedBaked));
    }
    return obj;
}

ClipVersionMediaEditSourceContext ClipVersionMediaEditSourceContext::fromJson(const QJsonObject& obj) {
    ClipVersionMediaEditSourceContext out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sequenceId")) {
            if (val.isString()) {
                out.sequenceId = val.toString();
                out.setOmitted(Field::SequenceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clipId")) {
            if (val.isString()) {
                out.clipId = val.toString();
                out.setOmitted(Field::ClipId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceAssetId")) {
            if (val.isString()) {
                out.sourceAssetId = val.toString();
                out.setOmitted(Field::SourceAssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceTakeId")) {
            if (val.isString()) {
                out.sourceTakeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceStartMs")) {
            if (val.isDouble()) {
                out.sourceStartMs = val.toDouble();
                out.setOmitted(Field::SourceStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceEndMs")) {
            if (val.isDouble()) {
                out.sourceEndMs = val.toDouble();
                out.setOmitted(Field::SourceEndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timelineStartMs")) {
            if (val.isDouble()) {
                out.timelineStartMs = val.toDouble();
                out.setOmitted(Field::TimelineStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timelineDurationMs")) {
            if (val.isDouble()) {
                out.timelineDurationMs = val.toDouble();
                out.setOmitted(Field::TimelineDurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speedMultiplier")) {
            if (val.isDouble()) {
                out.speedMultiplier = val.toDouble();
                out.setOmitted(Field::SpeedMultiplier, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionMediaEditSourceContext::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SequenceId)) {
        obj.insert(QStringLiteral("sequenceId"), QJsonValue(sequenceId));
    }
    if (has(Field::ClipId)) {
        obj.insert(QStringLiteral("clipId"), QJsonValue(clipId));
    }
    if (has(Field::SourceAssetId)) {
        obj.insert(QStringLiteral("sourceAssetId"), QJsonValue(sourceAssetId));
    }
    if (sourceTakeId.has_value()) {
        obj.insert(QStringLiteral("sourceTakeId"), QJsonValue(*sourceTakeId));
    }
    if (has(Field::SourceStartMs)) {
        obj.insert(QStringLiteral("sourceStartMs"), QJsonValue(sourceStartMs));
    }
    if (has(Field::SourceEndMs)) {
        obj.insert(QStringLiteral("sourceEndMs"), QJsonValue(sourceEndMs));
    }
    if (has(Field::TimelineStartMs)) {
        obj.insert(QStringLiteral("timelineStartMs"), QJsonValue(timelineStartMs));
    }
    if (has(Field::TimelineDurationMs)) {
        obj.insert(QStringLiteral("timelineDurationMs"), QJsonValue(timelineDurationMs));
    }
    if (has(Field::SpeedMultiplier)) {
        obj.insert(QStringLiteral("speedMultiplier"), QJsonValue(speedMultiplier));
    }
    return obj;
}

ClipVersionMediaEdit ClipVersionMediaEdit::fromJson(const QJsonObject& obj) {
    ClipVersionMediaEdit out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("action")) {
            if (val.isString()) {
                out.action = val.toString();
                out.setOmitted(Field::Action, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("modelTask")) {
            if (val.isString()) {
                out.modelTask = val.toString();
                out.setOmitted(Field::ModelTask, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("referenceAssetIds")) {
            if (val.isArray()) {
                out.referenceAssetIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("entityIds")) {
            if (val.isArray()) {
                out.entityIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requestId")) {
            if (val.isString()) {
                out.requestId = val.toString();
                out.setOmitted(Field::RequestId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("instruction")) {
            if (val.isString()) {
                out.instruction = val.toString();
                out.setOmitted(Field::Instruction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceContext")) {
            if (val.isObject()) {
                out.sourceContext = ClipVersionMediaEditSourceContext::fromJson(val.toObject());
                out.setOmitted(Field::SourceContext, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resolution")) {
            if (val.isString()) {
                out.resolution = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersionMediaEdit::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Action)) {
        obj.insert(QStringLiteral("action"), QJsonValue(action));
    }
    if (has(Field::ModelTask)) {
        obj.insert(QStringLiteral("modelTask"), QJsonValue(modelTask));
    }
    if (referenceAssetIds.has_value()) {
        obj.insert(QStringLiteral("referenceAssetIds"), [&]() { QJsonArray a; for (const auto& el : (*referenceAssetIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (entityIds.has_value()) {
        obj.insert(QStringLiteral("entityIds"), [&]() { QJsonArray a; for (const auto& el : (*entityIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (has(Field::RequestId)) {
        obj.insert(QStringLiteral("requestId"), QJsonValue(requestId));
    }
    if (has(Field::Instruction)) {
        obj.insert(QStringLiteral("instruction"), QJsonValue(instruction));
    }
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    if (has(Field::SourceContext)) {
        obj.insert(QStringLiteral("sourceContext"), QJsonValue((sourceContext).toJson()));
    }
    if (strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*strength));
    }
    if (resolution.has_value()) {
        obj.insert(QStringLiteral("resolution"), QJsonValue(*resolution));
    }
    return obj;
}

MusicKey MusicKey::fromJson(const QJsonObject& obj) {
    MusicKey out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("tonic")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MusicKeyTonic(val.toString())) {
                    out.tonic = *parsed;
                    out.setOmitted(Field::Tonic, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MusicKeyMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MusicKey::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Tonic)) {
        obj.insert(QStringLiteral("tonic"), QJsonValue(toJsonString(tonic)));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    return obj;
}

MusicGenerationRecordSplice MusicGenerationRecordSplice::fromJson(const QJsonObject& obj) {
    MusicGenerationRecordSplice out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("parentAssetId")) {
            if (val.isString()) {
                out.parentAssetId = val.toString();
                out.setOmitted(Field::ParentAssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("startFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.startFrame = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::StartFrame, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("endFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.endFrame = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::EndFrame, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("crossfadeFrames")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.crossfadeFrames = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::CrossfadeFrames, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parentResampled")) {
            if (val.isBool()) {
                out.parentResampled = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MusicGenerationRecordSplice::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::ParentAssetId)) {
        obj.insert(QStringLiteral("parentAssetId"), QJsonValue(parentAssetId));
    }
    if (has(Field::StartFrame)) {
        obj.insert(QStringLiteral("startFrame"), QJsonValue(static_cast<qint64>(startFrame)));
    }
    if (has(Field::EndFrame)) {
        obj.insert(QStringLiteral("endFrame"), QJsonValue(static_cast<qint64>(endFrame)));
    }
    if (has(Field::CrossfadeFrames)) {
        obj.insert(QStringLiteral("crossfadeFrames"), QJsonValue(static_cast<qint64>(crossfadeFrames)));
    }
    if (parentResampled.has_value()) {
        obj.insert(QStringLiteral("parentResampled"), QJsonValue(*parentResampled));
    }
    return obj;
}

MusicGenerationRecordAlignment MusicGenerationRecordAlignment::fromJson(const QJsonObject& obj) {
    MusicGenerationRecordAlignment out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("offsetFrames")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.offsetFrames = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::OffsetFrames, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("corrected")) {
            if (val.isBool()) {
                out.corrected = val.toBool();
                out.setOmitted(Field::Corrected, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("confidence")) {
            if (val.isDouble()) {
                out.confidence = val.toDouble();
                out.setOmitted(Field::Confidence, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tempoRatio")) {
            if (val.isDouble()) {
                out.tempoRatio = val.toDouble();
                out.setOmitted(Field::TempoRatio, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lastBeatErrorMs")) {
            if (val.isDouble()) {
                out.lastBeatErrorMs = val.toDouble();
                out.setOmitted(Field::LastBeatErrorMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("drifting")) {
            if (val.isBool()) {
                out.drifting = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MusicGenerationRecordAlignment::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::OffsetFrames)) {
        obj.insert(QStringLiteral("offsetFrames"), QJsonValue(static_cast<qint64>(offsetFrames)));
    }
    if (has(Field::Corrected)) {
        obj.insert(QStringLiteral("corrected"), QJsonValue(corrected));
    }
    if (has(Field::Confidence)) {
        obj.insert(QStringLiteral("confidence"), QJsonValue(confidence));
    }
    if (has(Field::TempoRatio)) {
        obj.insert(QStringLiteral("tempoRatio"), QJsonValue(tempoRatio));
    }
    if (has(Field::LastBeatErrorMs)) {
        obj.insert(QStringLiteral("lastBeatErrorMs"), QJsonValue(lastBeatErrorMs));
    }
    if (drifting.has_value()) {
        obj.insert(QStringLiteral("drifting"), QJsonValue(*drifting));
    }
    return obj;
}

MusicGenerationRecord MusicGenerationRecord::fromJson(const QJsonObject& obj) {
    MusicGenerationRecord out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("task")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MusicTask(val.toString())) {
                    out.task = *parsed;
                    out.setOmitted(Field::Task, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("backend")) {
            if (val.isString()) {
                out.backend = val.toString();
                out.setOmitted(Field::Backend, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("providerOptions")) {
            out.providerOptions = val;
        }
        else if (key == QStringLiteral("providerData")) {
            out.providerData = val;
        }
        else if (key == QStringLiteral("trackRole")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MusicRole(val.toString())) {
                    out.trackRole = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bpm")) {
            if (val.isDouble()) {
                out.bpm = val.toDouble();
                out.setOmitted(Field::Bpm, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("key")) {
            if (val.isObject()) {
                out.key = Box<MusicKey>(MusicKey::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beatsPerBar")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.beatsPerBar = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::BeatsPerBar, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beatUnit")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.beatUnit = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::BeatUnit, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.seed = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Seed, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("candidateIndex")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.candidateIndex = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::CandidateIndex, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("segmentIndex")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.segmentIndex = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SegmentIndex, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("targetStartFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.targetStartFrame = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::TargetStartFrame, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("targetEndFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.targetEndFrame = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::TargetEndFrame, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("contextAssetId")) {
            if (val.isString()) {
                out.contextAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("contextStartFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.contextStartFrame = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("contextEndFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.contextEndFrame = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requestFrames")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.requestFrames = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::RequestFrames, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("splice")) {
            if (val.isObject()) {
                out.splice = Box<MusicGenerationRecordSplice>(MusicGenerationRecordSplice::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("alignment")) {
            if (val.isObject()) {
                out.alignment = Box<MusicGenerationRecordAlignment>(MusicGenerationRecordAlignment::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gainDb")) {
            if (val.isDouble()) {
                out.gainDb = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MusicGenerationRecord::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Task)) {
        obj.insert(QStringLiteral("task"), QJsonValue(toJsonString(task)));
    }
    if (has(Field::Backend)) {
        obj.insert(QStringLiteral("backend"), QJsonValue(backend));
    }
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    if (providerOptions.has_value()) {
        obj.insert(QStringLiteral("providerOptions"), *providerOptions);
    }
    if (providerData.has_value()) {
        obj.insert(QStringLiteral("providerData"), *providerData);
    }
    if (trackRole.has_value()) {
        obj.insert(QStringLiteral("trackRole"), QJsonValue(toJsonString(*trackRole)));
    }
    if (has(Field::Bpm)) {
        obj.insert(QStringLiteral("bpm"), QJsonValue(bpm));
    }
    if (key.has_value()) {
        obj.insert(QStringLiteral("key"), QJsonValue(((key->get())).toJson()));
    }
    if (has(Field::BeatsPerBar)) {
        obj.insert(QStringLiteral("beatsPerBar"), QJsonValue(static_cast<qint64>(beatsPerBar)));
    }
    if (has(Field::BeatUnit)) {
        obj.insert(QStringLiteral("beatUnit"), QJsonValue(static_cast<qint64>(beatUnit)));
    }
    if (has(Field::Seed)) {
        obj.insert(QStringLiteral("seed"), QJsonValue(static_cast<qint64>(seed)));
    }
    if (has(Field::CandidateIndex)) {
        obj.insert(QStringLiteral("candidateIndex"), QJsonValue(static_cast<qint64>(candidateIndex)));
    }
    if (has(Field::SegmentIndex)) {
        obj.insert(QStringLiteral("segmentIndex"), QJsonValue(static_cast<qint64>(segmentIndex)));
    }
    if (has(Field::TargetStartFrame)) {
        obj.insert(QStringLiteral("targetStartFrame"), QJsonValue(static_cast<qint64>(targetStartFrame)));
    }
    if (has(Field::TargetEndFrame)) {
        obj.insert(QStringLiteral("targetEndFrame"), QJsonValue(static_cast<qint64>(targetEndFrame)));
    }
    if (contextAssetId.has_value()) {
        obj.insert(QStringLiteral("contextAssetId"), QJsonValue(*contextAssetId));
    }
    if (contextStartFrame.has_value()) {
        obj.insert(QStringLiteral("contextStartFrame"), QJsonValue(static_cast<qint64>(*contextStartFrame)));
    }
    if (contextEndFrame.has_value()) {
        obj.insert(QStringLiteral("contextEndFrame"), QJsonValue(static_cast<qint64>(*contextEndFrame)));
    }
    if (has(Field::RequestFrames)) {
        obj.insert(QStringLiteral("requestFrames"), QJsonValue(static_cast<qint64>(requestFrames)));
    }
    if (splice.has_value()) {
        obj.insert(QStringLiteral("splice"), QJsonValue(((splice->get())).toJson()));
    }
    if (alignment.has_value()) {
        obj.insert(QStringLiteral("alignment"), QJsonValue(((alignment->get())).toJson()));
    }
    if (gainDb.has_value()) {
        obj.insert(QStringLiteral("gainDb"), QJsonValue(*gainDb));
    }
    return obj;
}

ClipVersion ClipVersion::fromJson(const QJsonObject& obj) {
    ClipVersion out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("createdAt")) {
            if (val.isString()) {
                out.createdAt = val.toString();
                out.setOmitted(Field::CreatedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("jobId")) {
            if (val.isString()) {
                out.jobId = val.toString();
                out.setOmitted(Field::JobId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflowUpdatedAt")) {
            if (val.isString()) {
                out.workflowUpdatedAt = val.toString();
                out.setOmitted(Field::WorkflowUpdatedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dependencyHash")) {
            if (val.isString()) {
                out.dependencyHash = val.toString();
                out.setOmitted(Field::DependencyHash, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("paramOverridesSnapshot")) {
            out.paramOverridesSnapshot = val;
            out.setOmitted(Field::ParamOverridesSnapshot, false);
        }
        else if (key == QStringLiteral("costCredits")) {
            if (val.isDouble()) {
                out.costCredits = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipVersionStatus(val.toString())) {
                    out.status = *parsed;
                    out.setOmitted(Field::Status, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("favorite")) {
            if (val.isBool()) {
                out.favorite = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("label")) {
            if (val.isString()) {
                out.label = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipVersionSource(val.toString())) {
                    out.source = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prompt")) {
            if (val.isString()) {
                out.prompt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("negativePrompt")) {
            if (val.isString()) {
                out.negativePrompt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parentTakeId")) {
            if (val.isString()) {
                out.parentTakeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("candidateId")) {
            if (val.isString()) {
                out.candidateId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("batchId")) {
            if (val.isString()) {
                out.batchId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requestId")) {
            if (val.isString()) {
                out.requestId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("variationId")) {
            if (val.isString()) {
                out.variationId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("variationIndex")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.variationIndex = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("productionSnapshot")) {
            if (val.isObject()) {
                out.productionSnapshot = Box<ProductionGenerationSnapshot>(ProductionGenerationSnapshot::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("productionResult")) {
            if (val.isObject()) {
                out.productionResult = Box<ProductionCandidateResult>(ProductionCandidateResult::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("generationRecipe")) {
            if (val.isObject()) {
                out.generationRecipe = Box<ClipVersionGenerationRecipe>(ClipVersionGenerationRecipe::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lineDelivery")) {
            if (val.isObject()) {
                out.lineDelivery = Box<ClipVersionLineDelivery>(ClipVersionLineDelivery::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceMapping")) {
            if (val.isObject()) {
                out.sourceMapping = Box<ClipVersionSourceMapping>(ClipVersionSourceMapping::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mediaEdit")) {
            if (val.isObject()) {
                out.mediaEdit = Box<ClipVersionMediaEdit>(ClipVersionMediaEdit::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("musicGeneration")) {
            if (val.isObject()) {
                out.musicGeneration = Box<MusicGenerationRecord>(MusicGenerationRecord::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVersion::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::CreatedAt)) {
        obj.insert(QStringLiteral("createdAt"), QJsonValue(createdAt));
    }
    if (has(Field::JobId)) {
        obj.insert(QStringLiteral("jobId"), QJsonValue(jobId));
    }
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::WorkflowUpdatedAt)) {
        obj.insert(QStringLiteral("workflowUpdatedAt"), QJsonValue(workflowUpdatedAt));
    }
    if (has(Field::DependencyHash)) {
        obj.insert(QStringLiteral("dependencyHash"), QJsonValue(dependencyHash));
    }
    if (has(Field::ParamOverridesSnapshot)) {
        obj.insert(QStringLiteral("paramOverridesSnapshot"), paramOverridesSnapshot);
    }
    if (costCredits.has_value()) {
        obj.insert(QStringLiteral("costCredits"), QJsonValue(*costCredits));
    }
    if (durationMs.has_value()) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(*durationMs));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(status)));
    }
    if (favorite.has_value()) {
        obj.insert(QStringLiteral("favorite"), QJsonValue(*favorite));
    }
    if (label.has_value()) {
        obj.insert(QStringLiteral("label"), QJsonValue(*label));
    }
    if (source.has_value()) {
        obj.insert(QStringLiteral("source"), QJsonValue(toJsonString(*source)));
    }
    if (provider.has_value()) {
        obj.insert(QStringLiteral("provider"), QJsonValue(*provider));
    }
    if (model.has_value()) {
        obj.insert(QStringLiteral("model"), QJsonValue(*model));
    }
    if (prompt.has_value()) {
        obj.insert(QStringLiteral("prompt"), QJsonValue(*prompt));
    }
    if (negativePrompt.has_value()) {
        obj.insert(QStringLiteral("negativePrompt"), QJsonValue(*negativePrompt));
    }
    if (parentTakeId.has_value()) {
        obj.insert(QStringLiteral("parentTakeId"), QJsonValue(*parentTakeId));
    }
    if (candidateId.has_value()) {
        obj.insert(QStringLiteral("candidateId"), QJsonValue(*candidateId));
    }
    if (batchId.has_value()) {
        obj.insert(QStringLiteral("batchId"), QJsonValue(*batchId));
    }
    if (requestId.has_value()) {
        obj.insert(QStringLiteral("requestId"), QJsonValue(*requestId));
    }
    if (variationId.has_value()) {
        obj.insert(QStringLiteral("variationId"), QJsonValue(*variationId));
    }
    if (variationIndex.has_value()) {
        obj.insert(QStringLiteral("variationIndex"), QJsonValue(static_cast<qint64>(*variationIndex)));
    }
    if (productionSnapshot.has_value()) {
        obj.insert(QStringLiteral("productionSnapshot"), QJsonValue(((productionSnapshot->get())).toJson()));
    }
    if (productionResult.has_value()) {
        obj.insert(QStringLiteral("productionResult"), QJsonValue(((productionResult->get())).toJson()));
    }
    if (generationRecipe.has_value()) {
        obj.insert(QStringLiteral("generationRecipe"), QJsonValue(((generationRecipe->get())).toJson()));
    }
    if (lineDelivery.has_value()) {
        obj.insert(QStringLiteral("lineDelivery"), QJsonValue(((lineDelivery->get())).toJson()));
    }
    if (sourceMapping.has_value()) {
        obj.insert(QStringLiteral("sourceMapping"), QJsonValue(((sourceMapping->get())).toJson()));
    }
    if (mediaEdit.has_value()) {
        obj.insert(QStringLiteral("mediaEdit"), QJsonValue(((mediaEdit->get())).toJson()));
    }
    if (musicGeneration.has_value()) {
        obj.insert(QStringLiteral("musicGeneration"), QJsonValue(((musicGeneration->get())).toJson()));
    }
    return obj;
}

ClipEchoEffect ClipEchoEffect::fromJson(const QJsonObject& obj) {
    ClipEchoEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("delayMs")) {
            if (val.isDouble()) {
                out.delayMs = val.toDouble();
                out.setOmitted(Field::DelayMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("feedback")) {
            if (val.isDouble()) {
                out.feedback = val.toDouble();
                out.setOmitted(Field::Feedback, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mix")) {
            if (val.isDouble()) {
                out.mix = val.toDouble();
                out.setOmitted(Field::Mix, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipEchoEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::DelayMs)) {
        obj.insert(QStringLiteral("delayMs"), QJsonValue(delayMs));
    }
    if (has(Field::Feedback)) {
        obj.insert(QStringLiteral("feedback"), QJsonValue(feedback));
    }
    if (has(Field::Mix)) {
        obj.insert(QStringLiteral("mix"), QJsonValue(mix));
    }
    return obj;
}

ClipReverbEffect ClipReverbEffect::fromJson(const QJsonObject& obj) {
    ClipReverbEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("decaySec")) {
            if (val.isDouble()) {
                out.decaySec = val.toDouble();
                out.setOmitted(Field::DecaySec, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mix")) {
            if (val.isDouble()) {
                out.mix = val.toDouble();
                out.setOmitted(Field::Mix, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipReverbEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::DecaySec)) {
        obj.insert(QStringLiteral("decaySec"), QJsonValue(decaySec));
    }
    if (has(Field::Mix)) {
        obj.insert(QStringLiteral("mix"), QJsonValue(mix));
    }
    return obj;
}

ClipDistortionEffect ClipDistortionEffect::fromJson(const QJsonObject& obj) {
    ClipDistortionEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("driveDb")) {
            if (val.isDouble()) {
                out.driveDb = val.toDouble();
                out.setOmitted(Field::DriveDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outputDb")) {
            if (val.isDouble()) {
                out.outputDb = val.toDouble();
                out.setOmitted(Field::OutputDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDistortionEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::DriveDb)) {
        obj.insert(QStringLiteral("driveDb"), QJsonValue(driveDb));
    }
    if (has(Field::OutputDb)) {
        obj.insert(QStringLiteral("outputDb"), QJsonValue(outputDb));
    }
    return obj;
}

ClipAudioEffect fromJson_ClipAudioEffect(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("gain")) {
            return TrackGainEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("eq3")) {
            return TrackEq3Effect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("filter")) {
            return TrackFilterEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("compressor")) {
            return TrackCompressorEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("echo")) {
            return ClipEchoEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("reverb")) {
            return ClipReverbEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("distortion")) {
            return ClipDistortionEffect::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_ClipAudioEffect(const ClipAudioEffect& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, TrackGainEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackEq3Effect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackFilterEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TrackCompressorEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipEchoEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipReverbEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipDistortionEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipTransformPosition ClipTransformPosition::fromJson(const QJsonObject& obj) {
    ClipTransformPosition out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransformPosition::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipTransformScale ClipTransformScale::fromJson(const QJsonObject& obj) {
    ClipTransformScale out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransformScale::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipTransformAnchor ClipTransformAnchor::fromJson(const QJsonObject& obj) {
    ClipTransformAnchor out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransformAnchor::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipTransform ClipTransform::fromJson(const QJsonObject& obj) {
    ClipTransform out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("position")) {
            if (val.isObject()) {
                out.position = ClipTransformPosition::fromJson(val.toObject());
                out.setOmitted(Field::Position, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isObject()) {
                out.scale = ClipTransformScale::fromJson(val.toObject());
                out.setOmitted(Field::Scale, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rotation")) {
            if (val.isDouble()) {
                out.rotation = val.toDouble();
                out.setOmitted(Field::Rotation, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rotationX")) {
            if (val.isDouble()) {
                out.rotationX = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rotationY")) {
            if (val.isDouble()) {
                out.rotationY = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("perspective")) {
            if (val.isDouble()) {
                out.perspective = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("depthPx")) {
            if (val.isDouble()) {
                out.depthPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("anchor")) {
            if (val.isObject()) {
                out.anchor = ClipTransformAnchor::fromJson(val.toObject());
                out.setOmitted(Field::Anchor, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransform::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Position)) {
        obj.insert(QStringLiteral("position"), QJsonValue((position).toJson()));
    }
    if (has(Field::Scale)) {
        obj.insert(QStringLiteral("scale"), QJsonValue((scale).toJson()));
    }
    if (has(Field::Rotation)) {
        obj.insert(QStringLiteral("rotation"), QJsonValue(rotation));
    }
    if (rotationX.has_value()) {
        obj.insert(QStringLiteral("rotationX"), QJsonValue(*rotationX));
    }
    if (rotationY.has_value()) {
        obj.insert(QStringLiteral("rotationY"), QJsonValue(*rotationY));
    }
    if (perspective.has_value()) {
        obj.insert(QStringLiteral("perspective"), QJsonValue(*perspective));
    }
    if (depthPx.has_value()) {
        obj.insert(QStringLiteral("depthPx"), QJsonValue(*depthPx));
    }
    if (has(Field::Anchor)) {
        obj.insert(QStringLiteral("anchor"), QJsonValue((anchor).toJson()));
    }
    return obj;
}

AnimationKeyframe AnimationKeyframe::fromJson(const QJsonObject& obj) {
    AnimationKeyframe out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("t")) {
            if (val.isDouble()) {
                out.t = val.toDouble();
                out.setOmitted(Field::T, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if (val.isDouble()) {
                out.value = val.toDouble();
                out.setOmitted(Field::Value, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceMs")) {
            if (val.isDouble()) {
                out.sourceMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AnimationKeyframe::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::T)) {
        obj.insert(QStringLiteral("t"), QJsonValue(t));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), QJsonValue(value));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    if (sourceMs.has_value()) {
        obj.insert(QStringLiteral("sourceMs"), QJsonValue(*sourceMs));
    }
    return obj;
}

AnimationPropertyCurve AnimationPropertyCurve::fromJson(const QJsonObject& obj) {
    AnimationPropertyCurve out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("property")) {
            if (val.isString()) {
                out.property = val.toString();
                out.setOmitted(Field::Property, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyframes")) {
            if (val.isArray()) {
                out.keyframes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationKeyframe>{}; std::vector<AnimationKeyframe> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationKeyframe::fromJson(el.toObject())); } return List<AnimationKeyframe>(v.begin(), v.end()); }();
                out.setOmitted(Field::Keyframes, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject AnimationPropertyCurve::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Property)) {
        obj.insert(QStringLiteral("property"), QJsonValue(property));
    }
    if (has(Field::Keyframes)) {
        obj.insert(QStringLiteral("keyframes"), [&]() { QJsonArray a; for (const auto& el : (keyframes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipBypassedFixedEffectsMotion ClipBypassedFixedEffectsMotion::fromJson(const QJsonObject& obj) {
    ClipBypassedFixedEffectsMotion out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("transform")) {
            if (val.isObject()) {
                out.transform = Box<ClipTransform>(ClipTransform::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("curves")) {
            if (val.isArray()) {
                out.curves = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationPropertyCurve>{}; std::vector<AnimationPropertyCurve> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationPropertyCurve::fromJson(el.toObject())); } return List<AnimationPropertyCurve>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipBypassedFixedEffectsMotion::toJson() const {
    QJsonObject obj = extras;
    if (transform.has_value()) {
        obj.insert(QStringLiteral("transform"), QJsonValue(((transform->get())).toJson()));
    }
    if (curves.has_value()) {
        obj.insert(QStringLiteral("curves"), [&]() { QJsonArray a; for (const auto& el : (*curves)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipBypassedFixedEffectsOpacity ClipBypassedFixedEffectsOpacity::fromJson(const QJsonObject& obj) {
    ClipBypassedFixedEffectsOpacity out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("opacity")) {
            if (val.isDouble()) {
                out.opacity = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("curves")) {
            if (val.isArray()) {
                out.curves = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationPropertyCurve>{}; std::vector<AnimationPropertyCurve> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationPropertyCurve::fromJson(el.toObject())); } return List<AnimationPropertyCurve>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipBypassedFixedEffectsOpacity::toJson() const {
    QJsonObject obj = extras;
    if (opacity.has_value()) {
        obj.insert(QStringLiteral("opacity"), QJsonValue(*opacity));
    }
    if (curves.has_value()) {
        obj.insert(QStringLiteral("curves"), [&]() { QJsonArray a; for (const auto& el : (*curves)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipBypassedFixedEffectsVolume ClipBypassedFixedEffectsVolume::fromJson(const QJsonObject& obj) {
    ClipBypassedFixedEffectsVolume out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("volumeDb")) {
            if (val.isDouble()) {
                out.volumeDb = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("curves")) {
            if (val.isArray()) {
                out.curves = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationPropertyCurve>{}; std::vector<AnimationPropertyCurve> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationPropertyCurve::fromJson(el.toObject())); } return List<AnimationPropertyCurve>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipBypassedFixedEffectsVolume::toJson() const {
    QJsonObject obj = extras;
    if (volumeDb.has_value()) {
        obj.insert(QStringLiteral("volumeDb"), QJsonValue(*volumeDb));
    }
    if (curves.has_value()) {
        obj.insert(QStringLiteral("curves"), [&]() { QJsonArray a; for (const auto& el : (*curves)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipBypassedFixedEffects ClipBypassedFixedEffects::fromJson(const QJsonObject& obj) {
    ClipBypassedFixedEffects out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("motion")) {
            if (val.isObject()) {
                out.motion = Box<ClipBypassedFixedEffectsMotion>(ClipBypassedFixedEffectsMotion::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("opacity")) {
            if (val.isObject()) {
                out.opacity = Box<ClipBypassedFixedEffectsOpacity>(ClipBypassedFixedEffectsOpacity::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("volume")) {
            if (val.isObject()) {
                out.volume = Box<ClipBypassedFixedEffectsVolume>(ClipBypassedFixedEffectsVolume::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipBypassedFixedEffects::toJson() const {
    QJsonObject obj = extras;
    if (motion.has_value()) {
        obj.insert(QStringLiteral("motion"), QJsonValue(((motion->get())).toJson()));
    }
    if (opacity.has_value()) {
        obj.insert(QStringLiteral("opacity"), QJsonValue(((opacity->get())).toJson()));
    }
    if (volume.has_value()) {
        obj.insert(QStringLiteral("volume"), QJsonValue(((volume->get())).toJson()));
    }
    return obj;
}

ClipLayoutPaddingOption1 ClipLayoutPaddingOption1::fromJson(const QJsonObject& obj) {
    ClipLayoutPaddingOption1 out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("top")) {
            if (val.isDouble()) {
                out.top = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("right")) {
            if (val.isDouble()) {
                out.right = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bottom")) {
            if (val.isDouble()) {
                out.bottom = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("left")) {
            if (val.isDouble()) {
                out.left = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipLayoutPaddingOption1::toJson() const {
    QJsonObject obj = extras;
    if (top.has_value()) {
        obj.insert(QStringLiteral("top"), QJsonValue(*top));
    }
    if (right.has_value()) {
        obj.insert(QStringLiteral("right"), QJsonValue(*right));
    }
    if (bottom.has_value()) {
        obj.insert(QStringLiteral("bottom"), QJsonValue(*bottom));
    }
    if (left.has_value()) {
        obj.insert(QStringLiteral("left"), QJsonValue(*left));
    }
    return obj;
}

ClipLayoutPadding fromJson_ClipLayoutPadding(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isObject()) { return ClipLayoutPaddingOption1::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_ClipLayoutPadding(const ClipLayoutPadding& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, ClipLayoutPaddingOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipLayoutWidth fromJson_ClipLayoutWidth(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isString()) { return val.toString(); }
    return val;
}

QJsonValue toJson_ClipLayoutWidth(const ClipLayoutWidth& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipLayout ClipLayout::fromJson(const QJsonObject& obj) {
    ClipLayout out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("display")) {
            if (val.isString()) {
                out.display = val.toString();
                out.setOmitted(Field::Display, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("flexDirection")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipLayoutFlexDirection(val.toString())) {
                    out.flexDirection = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("justifyContent")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipLayoutJustifyContent(val.toString())) {
                    out.justifyContent = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("alignItems")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipLayoutAlignItems(val.toString())) {
                    out.alignItems = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("alignContent")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipLayoutJustifyContent(val.toString())) {
                    out.alignContent = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("flexWrap")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipLayoutFlexWrap(val.toString())) {
                    out.flexWrap = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gap")) {
            if (val.isDouble()) {
                out.gap = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rowGap")) {
            if (val.isDouble()) {
                out.rowGap = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("columnGap")) {
            if (val.isDouble()) {
                out.columnGap = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("padding")) {
            out.padding = Box<ClipLayoutPadding>(fromJson_ClipLayoutPadding(val));
        }
        else if (key == QStringLiteral("width")) {
            out.width = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("height")) {
            out.height = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("minWidth")) {
            out.minWidth = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("maxWidth")) {
            out.maxWidth = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("minHeight")) {
            out.minHeight = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("maxHeight")) {
            out.maxHeight = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipLayout::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Display)) {
        obj.insert(QStringLiteral("display"), QJsonValue(display));
    }
    if (flexDirection.has_value()) {
        obj.insert(QStringLiteral("flexDirection"), QJsonValue(toJsonString(*flexDirection)));
    }
    if (justifyContent.has_value()) {
        obj.insert(QStringLiteral("justifyContent"), QJsonValue(toJsonString(*justifyContent)));
    }
    if (alignItems.has_value()) {
        obj.insert(QStringLiteral("alignItems"), QJsonValue(toJsonString(*alignItems)));
    }
    if (alignContent.has_value()) {
        obj.insert(QStringLiteral("alignContent"), QJsonValue(toJsonString(*alignContent)));
    }
    if (flexWrap.has_value()) {
        obj.insert(QStringLiteral("flexWrap"), QJsonValue(toJsonString(*flexWrap)));
    }
    if (gap.has_value()) {
        obj.insert(QStringLiteral("gap"), QJsonValue(*gap));
    }
    if (rowGap.has_value()) {
        obj.insert(QStringLiteral("rowGap"), QJsonValue(*rowGap));
    }
    if (columnGap.has_value()) {
        obj.insert(QStringLiteral("columnGap"), QJsonValue(*columnGap));
    }
    if (padding.has_value()) {
        obj.insert(QStringLiteral("padding"), toJson_ClipLayoutPadding((padding->get())));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), toJson_ClipLayoutWidth((width->get())));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), toJson_ClipLayoutWidth((height->get())));
    }
    if (minWidth.has_value()) {
        obj.insert(QStringLiteral("minWidth"), toJson_ClipLayoutWidth((minWidth->get())));
    }
    if (maxWidth.has_value()) {
        obj.insert(QStringLiteral("maxWidth"), toJson_ClipLayoutWidth((maxWidth->get())));
    }
    if (minHeight.has_value()) {
        obj.insert(QStringLiteral("minHeight"), toJson_ClipLayoutWidth((minHeight->get())));
    }
    if (maxHeight.has_value()) {
        obj.insert(QStringLiteral("maxHeight"), toJson_ClipLayoutWidth((maxHeight->get())));
    }
    return obj;
}

ClipFlexItemMargin fromJson_ClipFlexItemMargin(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isObject()) { return ClipLayoutPaddingOption1::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_ClipFlexItemMargin(const ClipFlexItemMargin& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, ClipLayoutPaddingOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipFlexItemInset fromJson_ClipFlexItemInset(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isObject()) { return ClipLayoutPaddingOption1::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_ClipFlexItemInset(const ClipFlexItemInset& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, ClipLayoutPaddingOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipFlexItem ClipFlexItem::fromJson(const QJsonObject& obj) {
    ClipFlexItem out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("grow")) {
            if (val.isDouble()) {
                out.grow = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shrink")) {
            if (val.isDouble()) {
                out.shrink = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("basis")) {
            out.basis = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("alignSelf")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipLayoutAlignItems(val.toString())) {
                    out.alignSelf = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            out.width = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("height")) {
            out.height = Box<ClipLayoutWidth>(fromJson_ClipLayoutWidth(val));
        }
        else if (key == QStringLiteral("margin")) {
            out.margin = Box<ClipFlexItemMargin>(fromJson_ClipFlexItemMargin(val));
        }
        else if (key == QStringLiteral("position")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipFlexItemPosition(val.toString())) {
                    out.position = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inset")) {
            out.inset = Box<ClipFlexItemInset>(fromJson_ClipFlexItemInset(val));
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipFlexItem::toJson() const {
    QJsonObject obj = extras;
    if (grow.has_value()) {
        obj.insert(QStringLiteral("grow"), QJsonValue(*grow));
    }
    if (shrink.has_value()) {
        obj.insert(QStringLiteral("shrink"), QJsonValue(*shrink));
    }
    if (basis.has_value()) {
        obj.insert(QStringLiteral("basis"), toJson_ClipLayoutWidth((basis->get())));
    }
    if (alignSelf.has_value()) {
        obj.insert(QStringLiteral("alignSelf"), QJsonValue(toJsonString(*alignSelf)));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), toJson_ClipLayoutWidth((width->get())));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), toJson_ClipLayoutWidth((height->get())));
    }
    if (margin.has_value()) {
        obj.insert(QStringLiteral("margin"), toJson_ClipFlexItemMargin((margin->get())));
    }
    if (position.has_value()) {
        obj.insert(QStringLiteral("position"), QJsonValue(toJsonString(*position)));
    }
    if (inset.has_value()) {
        obj.insert(QStringLiteral("inset"), toJson_ClipFlexItemInset((inset->get())));
    }
    return obj;
}

ClipRepeaterPositionStep ClipRepeaterPositionStep::fromJson(const QJsonObject& obj) {
    ClipRepeaterPositionStep out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipRepeaterPositionStep::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipRepeaterRowStep ClipRepeaterRowStep::fromJson(const QJsonObject& obj) {
    ClipRepeaterRowStep out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipRepeaterRowStep::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipRepeaterColorStep ClipRepeaterColorStep::fromJson(const QJsonObject& obj) {
    ClipRepeaterColorStep out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("hueDegrees")) {
            if (val.isDouble()) {
                out.hueDegrees = val.toDouble();
                out.setOmitted(Field::HueDegrees, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("brightness")) {
            if (val.isDouble()) {
                out.brightness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipRepeaterColorStep::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::HueDegrees)) {
        obj.insert(QStringLiteral("hueDegrees"), QJsonValue(hueDegrees));
    }
    if (brightness.has_value()) {
        obj.insert(QStringLiteral("brightness"), QJsonValue(*brightness));
    }
    return obj;
}

ClipRepeater ClipRepeater::fromJson(const QJsonObject& obj) {
    ClipRepeater out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("count")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.count = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Count, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("positionStep")) {
            if (val.isObject()) {
                out.positionStep = ClipRepeaterPositionStep::fromJson(val.toObject());
                out.setOmitted(Field::PositionStep, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("columns")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.columns = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rowStep")) {
            if (val.isObject()) {
                out.rowStep = Box<ClipRepeaterRowStep>(ClipRepeaterRowStep::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timeStepMs")) {
            if (val.isDouble()) {
                out.timeStepMs = val.toDouble();
                out.setOmitted(Field::TimeStepMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("colorStep")) {
            if (val.isObject()) {
                out.colorStep = Box<ClipRepeaterColorStep>(ClipRepeaterColorStep::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipRepeater::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Count)) {
        obj.insert(QStringLiteral("count"), QJsonValue(static_cast<qint64>(count)));
    }
    if (has(Field::PositionStep)) {
        obj.insert(QStringLiteral("positionStep"), QJsonValue((positionStep).toJson()));
    }
    if (columns.has_value()) {
        obj.insert(QStringLiteral("columns"), QJsonValue(static_cast<qint64>(*columns)));
    }
    if (rowStep.has_value()) {
        obj.insert(QStringLiteral("rowStep"), QJsonValue(((rowStep->get())).toJson()));
    }
    if (has(Field::TimeStepMs)) {
        obj.insert(QStringLiteral("timeStepMs"), QJsonValue(timeStepMs));
    }
    if (colorStep.has_value()) {
        obj.insert(QStringLiteral("colorStep"), QJsonValue(((colorStep->get())).toJson()));
    }
    return obj;
}

TimelineClipMotionBlur TimelineClipMotionBlur::fromJson(const QJsonObject& obj) {
    TimelineClipMotionBlur out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("samplesPerFrame")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.samplesPerFrame = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SamplesPerFrame, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shutterAngle")) {
            if (val.isDouble()) {
                out.shutterAngle = val.toDouble();
                out.setOmitted(Field::ShutterAngle, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipMotionBlur::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SamplesPerFrame)) {
        obj.insert(QStringLiteral("samplesPerFrame"), QJsonValue(static_cast<qint64>(samplesPerFrame)));
    }
    if (has(Field::ShutterAngle)) {
        obj.insert(QStringLiteral("shutterAngle"), QJsonValue(shutterAngle));
    }
    return obj;
}

TimelineClipSteppedTime TimelineClipSteppedTime::fromJson(const QJsonObject& obj) {
    TimelineClipSteppedTime out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("fps")) {
            if (val.isDouble()) {
                out.fps = val.toDouble();
                out.setOmitted(Field::Fps, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipSteppedTime::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Fps)) {
        obj.insert(QStringLiteral("fps"), QJsonValue(fps));
    }
    return obj;
}

TimelineClipTemporalEcho TimelineClipTemporalEcho::fromJson(const QJsonObject& obj) {
    TimelineClipTemporalEcho out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("copies")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.copies = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Copies, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("intervalMs")) {
            if (val.isDouble()) {
                out.intervalMs = val.toDouble();
                out.setOmitted(Field::IntervalMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("opacityDecay")) {
            if (val.isDouble()) {
                out.opacityDecay = val.toDouble();
                out.setOmitted(Field::OpacityDecay, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipTemporalEcho::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Copies)) {
        obj.insert(QStringLiteral("copies"), QJsonValue(static_cast<qint64>(copies)));
    }
    if (has(Field::IntervalMs)) {
        obj.insert(QStringLiteral("intervalMs"), QJsonValue(intervalMs));
    }
    if (has(Field::OpacityDecay)) {
        obj.insert(QStringLiteral("opacityDecay"), QJsonValue(opacityDecay));
    }
    return obj;
}

ClipCrop ClipCrop::fromJson(const QJsonObject& obj) {
    ClipCrop out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("left")) {
            if (val.isDouble()) {
                out.left = val.toDouble();
                out.setOmitted(Field::Left, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("right")) {
            if (val.isDouble()) {
                out.right = val.toDouble();
                out.setOmitted(Field::Right, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("top")) {
            if (val.isDouble()) {
                out.top = val.toDouble();
                out.setOmitted(Field::Top, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bottom")) {
            if (val.isDouble()) {
                out.bottom = val.toDouble();
                out.setOmitted(Field::Bottom, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipCrop::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Left)) {
        obj.insert(QStringLiteral("left"), QJsonValue(left));
    }
    if (has(Field::Right)) {
        obj.insert(QStringLiteral("right"), QJsonValue(right));
    }
    if (has(Field::Top)) {
        obj.insert(QStringLiteral("top"), QJsonValue(top));
    }
    if (has(Field::Bottom)) {
        obj.insert(QStringLiteral("bottom"), QJsonValue(bottom));
    }
    return obj;
}

ClipDenoiseEffect ClipDenoiseEffect::fromJson(const QJsonObject& obj) {
    ClipDenoiseEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lumaStrength")) {
            if (val.isDouble()) {
                out.lumaStrength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("chromaStrength")) {
            if (val.isDouble()) {
                out.chromaStrength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("temporalStrength")) {
            if (val.isDouble()) {
                out.temporalStrength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.radius = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDenoiseEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (lumaStrength.has_value()) {
        obj.insert(QStringLiteral("lumaStrength"), QJsonValue(*lumaStrength));
    }
    if (chromaStrength.has_value()) {
        obj.insert(QStringLiteral("chromaStrength"), QJsonValue(*chromaStrength));
    }
    if (temporalStrength.has_value()) {
        obj.insert(QStringLiteral("temporalStrength"), QJsonValue(*temporalStrength));
    }
    if (radius.has_value()) {
        obj.insert(QStringLiteral("radius"), QJsonValue(static_cast<qint64>(*radius)));
    }
    return obj;
}

ClipStabilizeAnalysisSource ClipStabilizeAnalysisSource::fromJson(const QJsonObject& obj) {
    ClipStabilizeAnalysisSource out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mediaPath")) {
            if (val.isString()) {
                out.mediaPath = val.toString();
                out.setOmitted(Field::MediaPath, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipStabilizeAnalysisSource::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::MediaPath)) {
        obj.insert(QStringLiteral("mediaPath"), QJsonValue(mediaPath));
    }
    return obj;
}

ClipStabilizeAnalysisSamplesItem ClipStabilizeAnalysisSamplesItem::fromJson(const QJsonObject& obj) {
    ClipStabilizeAnalysisSamplesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("timeMs")) {
            if (val.isDouble()) {
                out.timeMs = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("angle")) {
            if (val.isDouble()) {
                out.angle = val.toDouble();
                out.setOmitted(Field::Angle, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
                out.setOmitted(Field::Scale, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipStabilizeAnalysisSamplesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("timeMs"), QJsonValue(timeMs));
    }
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    if (has(Field::Angle)) {
        obj.insert(QStringLiteral("angle"), QJsonValue(angle));
    }
    if (has(Field::Scale)) {
        obj.insert(QStringLiteral("scale"), QJsonValue(scale));
    }
    return obj;
}

ClipStabilizeAnalysis ClipStabilizeAnalysis::fromJson(const QJsonObject& obj) {
    ClipStabilizeAnalysis out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Version, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isObject()) {
                out.source = ClipStabilizeAnalysisSource::fromJson(val.toObject());
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rangeStartMs")) {
            if (val.isDouble()) {
                out.rangeStartMs = val.toDouble();
                out.setOmitted(Field::RangeStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rangeEndMs")) {
            if (val.isDouble()) {
                out.rangeEndMs = val.toDouble();
                out.setOmitted(Field::RangeEndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("windowMs")) {
            if (val.isDouble()) {
                out.windowMs = val.toDouble();
                out.setOmitted(Field::WindowMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("frameRate")) {
            if (val.isDouble()) {
                out.frameRate = val.toDouble();
                out.setOmitted(Field::FrameRate, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.width = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Width, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.height = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Height, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requiredZoom")) {
            if (val.isDouble()) {
                out.requiredZoom = val.toDouble();
                out.setOmitted(Field::RequiredZoom, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trackedFrames")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.trackedFrames = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::TrackedFrames, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("samples")) {
            if (val.isArray()) {
                out.samples = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipStabilizeAnalysisSamplesItem>{}; std::vector<ClipStabilizeAnalysisSamplesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipStabilizeAnalysisSamplesItem::fromJson(el.toObject())); } return List<ClipStabilizeAnalysisSamplesItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Samples, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipStabilizeAnalysis::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Version)) {
        obj.insert(QStringLiteral("version"), QJsonValue(static_cast<qint64>(version)));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue((source).toJson()));
    }
    if (has(Field::RangeStartMs)) {
        obj.insert(QStringLiteral("rangeStartMs"), QJsonValue(rangeStartMs));
    }
    if (has(Field::RangeEndMs)) {
        obj.insert(QStringLiteral("rangeEndMs"), QJsonValue(rangeEndMs));
    }
    if (has(Field::WindowMs)) {
        obj.insert(QStringLiteral("windowMs"), QJsonValue(windowMs));
    }
    if (has(Field::FrameRate)) {
        obj.insert(QStringLiteral("frameRate"), QJsonValue(frameRate));
    }
    if (has(Field::Width)) {
        obj.insert(QStringLiteral("width"), QJsonValue(static_cast<qint64>(width)));
    }
    if (has(Field::Height)) {
        obj.insert(QStringLiteral("height"), QJsonValue(static_cast<qint64>(height)));
    }
    if (has(Field::RequiredZoom)) {
        obj.insert(QStringLiteral("requiredZoom"), QJsonValue(requiredZoom));
    }
    if (has(Field::TrackedFrames)) {
        obj.insert(QStringLiteral("trackedFrames"), QJsonValue(static_cast<qint64>(trackedFrames)));
    }
    if (has(Field::Samples)) {
        obj.insert(QStringLiteral("samples"), [&]() { QJsonArray a; for (const auto& el : (samples)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipStabilizeEffect ClipStabilizeEffect::fromJson(const QJsonObject& obj) {
    ClipStabilizeEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("windowMs")) {
            if (val.isDouble()) {
                out.windowMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("maxZoom")) {
            if (val.isDouble()) {
                out.maxZoom = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("analysis")) {
            if (val.isObject()) {
                out.analysis = Box<ClipStabilizeAnalysis>(ClipStabilizeAnalysis::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipStabilizeEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*strength));
    }
    if (windowMs.has_value()) {
        obj.insert(QStringLiteral("windowMs"), QJsonValue(*windowMs));
    }
    if (maxZoom.has_value()) {
        obj.insert(QStringLiteral("maxZoom"), QJsonValue(*maxZoom));
    }
    if (analysis.has_value()) {
        obj.insert(QStringLiteral("analysis"), QJsonValue(((analysis->get())).toJson()));
    }
    return obj;
}

ClipDeflickerAnalysisSource ClipDeflickerAnalysisSource::fromJson(const QJsonObject& obj) {
    ClipDeflickerAnalysisSource out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mediaPath")) {
            if (val.isString()) {
                out.mediaPath = val.toString();
                out.setOmitted(Field::MediaPath, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDeflickerAnalysisSource::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::MediaPath)) {
        obj.insert(QStringLiteral("mediaPath"), QJsonValue(mediaPath));
    }
    return obj;
}

ClipDeflickerAnalysisSamplesItem ClipDeflickerAnalysisSamplesItem::fromJson(const QJsonObject& obj) {
    ClipDeflickerAnalysisSamplesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("timeMs")) {
            if (val.isDouble()) {
                out.timeMs = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stops")) {
            if (val.isDouble()) {
                out.stops = val.toDouble();
                out.setOmitted(Field::Stops, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDeflickerAnalysisSamplesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("timeMs"), QJsonValue(timeMs));
    }
    if (has(Field::Stops)) {
        obj.insert(QStringLiteral("stops"), QJsonValue(stops));
    }
    return obj;
}

ClipDeflickerAnalysis ClipDeflickerAnalysis::fromJson(const QJsonObject& obj) {
    ClipDeflickerAnalysis out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Version, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isObject()) {
                out.source = ClipDeflickerAnalysisSource::fromJson(val.toObject());
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rangeStartMs")) {
            if (val.isDouble()) {
                out.rangeStartMs = val.toDouble();
                out.setOmitted(Field::RangeStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rangeEndMs")) {
            if (val.isDouble()) {
                out.rangeEndMs = val.toDouble();
                out.setOmitted(Field::RangeEndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("windowMs")) {
            if (val.isDouble()) {
                out.windowMs = val.toDouble();
                out.setOmitted(Field::WindowMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("maxCorrection")) {
            if (val.isDouble()) {
                out.maxCorrection = val.toDouble();
                out.setOmitted(Field::MaxCorrection, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("frameRate")) {
            if (val.isDouble()) {
                out.frameRate = val.toDouble();
                out.setOmitted(Field::FrameRate, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("samples")) {
            if (val.isArray()) {
                out.samples = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipDeflickerAnalysisSamplesItem>{}; std::vector<ClipDeflickerAnalysisSamplesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipDeflickerAnalysisSamplesItem::fromJson(el.toObject())); } return List<ClipDeflickerAnalysisSamplesItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Samples, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDeflickerAnalysis::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Version)) {
        obj.insert(QStringLiteral("version"), QJsonValue(static_cast<qint64>(version)));
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue((source).toJson()));
    }
    if (has(Field::RangeStartMs)) {
        obj.insert(QStringLiteral("rangeStartMs"), QJsonValue(rangeStartMs));
    }
    if (has(Field::RangeEndMs)) {
        obj.insert(QStringLiteral("rangeEndMs"), QJsonValue(rangeEndMs));
    }
    if (has(Field::WindowMs)) {
        obj.insert(QStringLiteral("windowMs"), QJsonValue(windowMs));
    }
    if (has(Field::MaxCorrection)) {
        obj.insert(QStringLiteral("maxCorrection"), QJsonValue(maxCorrection));
    }
    if (has(Field::FrameRate)) {
        obj.insert(QStringLiteral("frameRate"), QJsonValue(frameRate));
    }
    if (has(Field::Samples)) {
        obj.insert(QStringLiteral("samples"), [&]() { QJsonArray a; for (const auto& el : (samples)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipDeflickerEffect ClipDeflickerEffect::fromJson(const QJsonObject& obj) {
    ClipDeflickerEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("windowMs")) {
            if (val.isDouble()) {
                out.windowMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("maxCorrection")) {
            if (val.isDouble()) {
                out.maxCorrection = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("analysis")) {
            if (val.isObject()) {
                out.analysis = Box<ClipDeflickerAnalysis>(ClipDeflickerAnalysis::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDeflickerEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*strength));
    }
    if (windowMs.has_value()) {
        obj.insert(QStringLiteral("windowMs"), QJsonValue(*windowMs));
    }
    if (maxCorrection.has_value()) {
        obj.insert(QStringLiteral("maxCorrection"), QJsonValue(*maxCorrection));
    }
    if (analysis.has_value()) {
        obj.insert(QStringLiteral("analysis"), QJsonValue(((analysis->get())).toJson()));
    }
    return obj;
}

ClipDebandEffect ClipDebandEffect::fromJson(const QJsonObject& obj) {
    ClipDebandEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("range")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.range = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("threshold")) {
            if (val.isDouble()) {
                out.threshold = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dither")) {
            if (val.isDouble()) {
                out.dither = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDebandEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*strength));
    }
    if (range.has_value()) {
        obj.insert(QStringLiteral("range"), QJsonValue(static_cast<qint64>(*range)));
    }
    if (threshold.has_value()) {
        obj.insert(QStringLiteral("threshold"), QJsonValue(*threshold));
    }
    if (dither.has_value()) {
        obj.insert(QStringLiteral("dither"), QJsonValue(*dither));
    }
    return obj;
}

EffectMaskVertex EffectMaskVertex::fromJson(const QJsonObject& obj) {
    EffectMaskVertex out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inX")) {
            if (val.isDouble()) {
                out.inX = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inY")) {
            if (val.isDouble()) {
                out.inY = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outX")) {
            if (val.isDouble()) {
                out.outX = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outY")) {
            if (val.isDouble()) {
                out.outY = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject EffectMaskVertex::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    if (inX.has_value()) {
        obj.insert(QStringLiteral("inX"), QJsonValue(*inX));
    }
    if (inY.has_value()) {
        obj.insert(QStringLiteral("inY"), QJsonValue(*inY));
    }
    if (outX.has_value()) {
        obj.insert(QStringLiteral("outX"), QJsonValue(*outX));
    }
    if (outY.has_value()) {
        obj.insert(QStringLiteral("outY"), QJsonValue(*outY));
    }
    return obj;
}

EffectMask EffectMask::fromJson(const QJsonObject& obj) {
    EffectMask out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shape")) {
            if (val.isString()) {
                out.shape = val.toString();
                out.setOmitted(Field::Shape, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("vertices")) {
            if (val.isArray()) {
                out.vertices = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMaskVertex>{}; std::vector<EffectMaskVertex> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMaskVertex::fromJson(el.toObject())); } return List<EffectMaskVertex>(v.begin(), v.end()); }();
                out.setOmitted(Field::Vertices, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("feather")) {
            if (val.isDouble()) {
                out.feather = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("opacity")) {
            if (val.isDouble()) {
                out.opacity = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("expansion")) {
            if (val.isDouble()) {
                out.expansion = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inverted")) {
            if (val.isBool()) {
                out.inverted = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_EffectMaskMode(val.toString())) {
                    out.mode = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject EffectMask::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Shape)) {
        obj.insert(QStringLiteral("shape"), QJsonValue(shape));
    }
    if (has(Field::Vertices)) {
        obj.insert(QStringLiteral("vertices"), [&]() { QJsonArray a; for (const auto& el : (vertices)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (feather.has_value()) {
        obj.insert(QStringLiteral("feather"), QJsonValue(*feather));
    }
    if (opacity.has_value()) {
        obj.insert(QStringLiteral("opacity"), QJsonValue(*opacity));
    }
    if (expansion.has_value()) {
        obj.insert(QStringLiteral("expansion"), QJsonValue(*expansion));
    }
    if (inverted.has_value()) {
        obj.insert(QStringLiteral("inverted"), QJsonValue(*inverted));
    }
    if (mode.has_value()) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(*mode)));
    }
    if (enabled.has_value()) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(*enabled));
    }
    if (name.has_value()) {
        obj.insert(QStringLiteral("name"), QJsonValue(*name));
    }
    return obj;
}

ClipSecondaryColorEffectHueCurveItem ClipSecondaryColorEffectHueCurveItem::fromJson(const QJsonObject& obj) {
    ClipSecondaryColorEffectHueCurveItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipSecondaryColorEffectHueCurveItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipSecondaryColorEffect ClipSecondaryColorEffect::fromJson(const QJsonObject& obj) {
    ClipSecondaryColorEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueCenter")) {
            if (val.isDouble()) {
                out.hueCenter = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueWidth")) {
            if (val.isDouble()) {
                out.hueWidth = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueSoftness")) {
            if (val.isDouble()) {
                out.hueSoftness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rangeSoftness")) {
            if (val.isDouble()) {
                out.rangeSoftness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturationMin")) {
            if (val.isDouble()) {
                out.saturationMin = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturationMax")) {
            if (val.isDouble()) {
                out.saturationMax = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lightnessMin")) {
            if (val.isDouble()) {
                out.lightnessMin = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lightnessMax")) {
            if (val.isDouble()) {
                out.lightnessMax = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueShift")) {
            if (val.isDouble()) {
                out.hueShift = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturation")) {
            if (val.isDouble()) {
                out.saturation = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lightness")) {
            if (val.isDouble()) {
                out.lightness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueCurve")) {
            if (val.isArray()) {
                out.hueCurve = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturationCurve")) {
            if (val.isArray()) {
                out.saturationCurve = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipSecondaryColorEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (hueCenter.has_value()) {
        obj.insert(QStringLiteral("hueCenter"), QJsonValue(*hueCenter));
    }
    if (hueWidth.has_value()) {
        obj.insert(QStringLiteral("hueWidth"), QJsonValue(*hueWidth));
    }
    if (hueSoftness.has_value()) {
        obj.insert(QStringLiteral("hueSoftness"), QJsonValue(*hueSoftness));
    }
    if (rangeSoftness.has_value()) {
        obj.insert(QStringLiteral("rangeSoftness"), QJsonValue(*rangeSoftness));
    }
    if (saturationMin.has_value()) {
        obj.insert(QStringLiteral("saturationMin"), QJsonValue(*saturationMin));
    }
    if (saturationMax.has_value()) {
        obj.insert(QStringLiteral("saturationMax"), QJsonValue(*saturationMax));
    }
    if (lightnessMin.has_value()) {
        obj.insert(QStringLiteral("lightnessMin"), QJsonValue(*lightnessMin));
    }
    if (lightnessMax.has_value()) {
        obj.insert(QStringLiteral("lightnessMax"), QJsonValue(*lightnessMax));
    }
    if (hueShift.has_value()) {
        obj.insert(QStringLiteral("hueShift"), QJsonValue(*hueShift));
    }
    if (saturation.has_value()) {
        obj.insert(QStringLiteral("saturation"), QJsonValue(*saturation));
    }
    if (lightness.has_value()) {
        obj.insert(QStringLiteral("lightness"), QJsonValue(*lightness));
    }
    if (hueCurve.has_value()) {
        obj.insert(QStringLiteral("hueCurve"), [&]() { QJsonArray a; for (const auto& el : (*hueCurve)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (saturationCurve.has_value()) {
        obj.insert(QStringLiteral("saturationCurve"), [&]() { QJsonArray a; for (const auto& el : (*saturationCurve)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipExposureEffect ClipExposureEffect::fromJson(const QJsonObject& obj) {
    ClipExposureEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("exposure")) {
            if (val.isDouble()) {
                out.exposure = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rolloff")) {
            if (val.isDouble()) {
                out.rolloff = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("whites")) {
            if (val.isDouble()) {
                out.whites = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blacks")) {
            if (val.isDouble()) {
                out.blacks = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipExposureEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (exposure.has_value()) {
        obj.insert(QStringLiteral("exposure"), QJsonValue(*exposure));
    }
    if (rolloff.has_value()) {
        obj.insert(QStringLiteral("rolloff"), QJsonValue(*rolloff));
    }
    if (whites.has_value()) {
        obj.insert(QStringLiteral("whites"), QJsonValue(*whites));
    }
    if (blacks.has_value()) {
        obj.insert(QStringLiteral("blacks"), QJsonValue(*blacks));
    }
    return obj;
}

ClipHueSatCurvesEffect ClipHueSatCurvesEffect::fromJson(const QJsonObject& obj) {
    ClipHueSatCurvesEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueVsSat")) {
            if (val.isArray()) {
                out.hueVsSat = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueVsHue")) {
            if (val.isArray()) {
                out.hueVsHue = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hueVsLuma")) {
            if (val.isArray()) {
                out.hueVsLuma = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lumaVsSat")) {
            if (val.isArray()) {
                out.lumaVsSat = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("satVsSat")) {
            if (val.isArray()) {
                out.satVsSat = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipSecondaryColorEffectHueCurveItem>{}; std::vector<ClipSecondaryColorEffectHueCurveItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipSecondaryColorEffectHueCurveItem::fromJson(el.toObject())); } return List<ClipSecondaryColorEffectHueCurveItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipHueSatCurvesEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (hueVsSat.has_value()) {
        obj.insert(QStringLiteral("hueVsSat"), [&]() { QJsonArray a; for (const auto& el : (*hueVsSat)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (hueVsHue.has_value()) {
        obj.insert(QStringLiteral("hueVsHue"), [&]() { QJsonArray a; for (const auto& el : (*hueVsHue)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (hueVsLuma.has_value()) {
        obj.insert(QStringLiteral("hueVsLuma"), [&]() { QJsonArray a; for (const auto& el : (*hueVsLuma)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (lumaVsSat.has_value()) {
        obj.insert(QStringLiteral("lumaVsSat"), [&]() { QJsonArray a; for (const auto& el : (*lumaVsSat)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (satVsSat.has_value()) {
        obj.insert(QStringLiteral("satVsSat"), [&]() { QJsonArray a; for (const auto& el : (*satVsSat)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipColorEffect ClipColorEffect::fromJson(const QJsonObject& obj) {
    ClipColorEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("brightness")) {
            if (val.isDouble()) {
                out.brightness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("contrast")) {
            if (val.isDouble()) {
                out.contrast = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("saturation")) {
            if (val.isDouble()) {
                out.saturation = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hue")) {
            if (val.isDouble()) {
                out.hue = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("temperature")) {
            if (val.isDouble()) {
                out.temperature = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tint")) {
            if (val.isDouble()) {
                out.tint = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shadows")) {
            if (val.isDouble()) {
                out.shadows = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("highlights")) {
            if (val.isDouble()) {
                out.highlights = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipColorEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (brightness.has_value()) {
        obj.insert(QStringLiteral("brightness"), QJsonValue(*brightness));
    }
    if (contrast.has_value()) {
        obj.insert(QStringLiteral("contrast"), QJsonValue(*contrast));
    }
    if (saturation.has_value()) {
        obj.insert(QStringLiteral("saturation"), QJsonValue(*saturation));
    }
    if (hue.has_value()) {
        obj.insert(QStringLiteral("hue"), QJsonValue(*hue));
    }
    if (temperature.has_value()) {
        obj.insert(QStringLiteral("temperature"), QJsonValue(*temperature));
    }
    if (tint.has_value()) {
        obj.insert(QStringLiteral("tint"), QJsonValue(*tint));
    }
    if (shadows.has_value()) {
        obj.insert(QStringLiteral("shadows"), QJsonValue(*shadows));
    }
    if (highlights.has_value()) {
        obj.insert(QStringLiteral("highlights"), QJsonValue(*highlights));
    }
    return obj;
}

ClipBlurEffect ClipBlurEffect::fromJson(const QJsonObject& obj) {
    ClipBlurEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
                out.setOmitted(Field::Radius, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sigma")) {
            if (val.isDouble()) {
                out.sigma = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipBlurEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Radius)) {
        obj.insert(QStringLiteral("radius"), QJsonValue(radius));
    }
    if (sigma.has_value()) {
        obj.insert(QStringLiteral("sigma"), QJsonValue(*sigma));
    }
    return obj;
}

ClipPixelateEffect ClipPixelateEffect::fromJson(const QJsonObject& obj) {
    ClipPixelateEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cellSize")) {
            if (val.isDouble()) {
                out.cellSize = val.toDouble();
                out.setOmitted(Field::CellSize, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipPixelateEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::CellSize)) {
        obj.insert(QStringLiteral("cellSize"), QJsonValue(cellSize));
    }
    return obj;
}

ClipPosterizeEffect ClipPosterizeEffect::fromJson(const QJsonObject& obj) {
    ClipPosterizeEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("levels")) {
            if (val.isDouble()) {
                out.levels = val.toDouble();
                out.setOmitted(Field::Levels, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipPosterizeEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Levels)) {
        obj.insert(QStringLiteral("levels"), QJsonValue(levels));
    }
    return obj;
}

ClipDirectionalBlurEffect ClipDirectionalBlurEffect::fromJson(const QJsonObject& obj) {
    ClipDirectionalBlurEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
                out.setOmitted(Field::Radius, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("angle")) {
            if (val.isDouble()) {
                out.angle = val.toDouble();
                out.setOmitted(Field::Angle, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDirectionalBlurEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Radius)) {
        obj.insert(QStringLiteral("radius"), QJsonValue(radius));
    }
    if (has(Field::Angle)) {
        obj.insert(QStringLiteral("angle"), QJsonValue(angle));
    }
    return obj;
}

ClipLensDistortionEffect ClipLensDistortionEffect::fromJson(const QJsonObject& obj) {
    ClipLensDistortionEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipLensDistortionEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    return obj;
}

ClipStylizeEffect ClipStylizeEffect::fromJson(const QJsonObject& obj) {
    ClipStylizeEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipStylizeEffectMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("angle")) {
            if (val.isDouble()) {
                out.angle = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("time")) {
            if (val.isDouble()) {
                out.time = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("animate")) {
            if (val.isBool()) {
                out.animate = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipStylizeEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(*scale));
    }
    if (angle.has_value()) {
        obj.insert(QStringLiteral("angle"), QJsonValue(*angle));
    }
    if (time.has_value()) {
        obj.insert(QStringLiteral("time"), QJsonValue(*time));
    }
    if (animate.has_value()) {
        obj.insert(QStringLiteral("animate"), QJsonValue(*animate));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    if (color.has_value()) {
        obj.insert(QStringLiteral("color"), QJsonValue(*color));
    }
    if (softness.has_value()) {
        obj.insert(QStringLiteral("softness"), QJsonValue(*softness));
    }
    return obj;
}

ClipGeneratorEffect ClipGeneratorEffect::fromJson(const QJsonObject& obj) {
    ClipGeneratorEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipGeneratorEffectMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("angle")) {
            if (val.isDouble()) {
                out.angle = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("time")) {
            if (val.isDouble()) {
                out.time = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("animate")) {
            if (val.isBool()) {
                out.animate = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("colorA")) {
            if (val.isString()) {
                out.colorA = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("colorB")) {
            if (val.isString()) {
                out.colorB = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipGeneratorEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    if (amount.has_value()) {
        obj.insert(QStringLiteral("amount"), QJsonValue(*amount));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(*scale));
    }
    if (angle.has_value()) {
        obj.insert(QStringLiteral("angle"), QJsonValue(*angle));
    }
    if (time.has_value()) {
        obj.insert(QStringLiteral("time"), QJsonValue(*time));
    }
    if (animate.has_value()) {
        obj.insert(QStringLiteral("animate"), QJsonValue(*animate));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    if (colorA.has_value()) {
        obj.insert(QStringLiteral("colorA"), QJsonValue(*colorA));
    }
    if (colorB.has_value()) {
        obj.insert(QStringLiteral("colorB"), QJsonValue(*colorB));
    }
    return obj;
}

ClipLutEffect ClipLutEffect::fromJson(const QJsonObject& obj) {
    ClipLutEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cube")) {
            if (val.isString()) {
                out.cube = val.toString();
                out.setOmitted(Field::Cube, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("intensity")) {
            if (val.isDouble()) {
                out.intensity = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipLutEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Cube)) {
        obj.insert(QStringLiteral("cube"), QJsonValue(cube));
    }
    if (intensity.has_value()) {
        obj.insert(QStringLiteral("intensity"), QJsonValue(*intensity));
    }
    return obj;
}

ClipGlowEffect ClipGlowEffect::fromJson(const QJsonObject& obj) {
    ClipGlowEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
                out.setOmitted(Field::Radius, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("intensity")) {
            if (val.isDouble()) {
                out.intensity = val.toDouble();
                out.setOmitted(Field::Intensity, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipGlowEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Radius)) {
        obj.insert(QStringLiteral("radius"), QJsonValue(radius));
    }
    if (has(Field::Intensity)) {
        obj.insert(QStringLiteral("intensity"), QJsonValue(intensity));
    }
    if (color.has_value()) {
        obj.insert(QStringLiteral("color"), QJsonValue(*color));
    }
    return obj;
}

ClipDropShadowEffect ClipDropShadowEffect::fromJson(const QJsonObject& obj) {
    ClipDropShadowEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetX")) {
            if (val.isDouble()) {
                out.offsetX = val.toDouble();
                out.setOmitted(Field::OffsetX, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetY")) {
            if (val.isDouble()) {
                out.offsetY = val.toDouble();
                out.setOmitted(Field::OffsetY, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blur")) {
            if (val.isDouble()) {
                out.blur = val.toDouble();
                out.setOmitted(Field::Blur, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("opacity")) {
            if (val.isDouble()) {
                out.opacity = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipDropShadowEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::OffsetX)) {
        obj.insert(QStringLiteral("offsetX"), QJsonValue(offsetX));
    }
    if (has(Field::OffsetY)) {
        obj.insert(QStringLiteral("offsetY"), QJsonValue(offsetY));
    }
    if (has(Field::Blur)) {
        obj.insert(QStringLiteral("blur"), QJsonValue(blur));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (opacity.has_value()) {
        obj.insert(QStringLiteral("opacity"), QJsonValue(*opacity));
    }
    return obj;
}

ClipVignetteEffect ClipVignetteEffect::fromJson(const QJsonObject& obj) {
    ClipVignetteEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
                out.setOmitted(Field::Softness, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("centerX")) {
            if (val.isDouble()) {
                out.centerX = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("centerY")) {
            if (val.isDouble()) {
                out.centerY = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("roundness")) {
            if (val.isDouble()) {
                out.roundness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipVignetteEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (has(Field::Softness)) {
        obj.insert(QStringLiteral("softness"), QJsonValue(softness));
    }
    if (radius.has_value()) {
        obj.insert(QStringLiteral("radius"), QJsonValue(*radius));
    }
    if (centerX.has_value()) {
        obj.insert(QStringLiteral("centerX"), QJsonValue(*centerX));
    }
    if (centerY.has_value()) {
        obj.insert(QStringLiteral("centerY"), QJsonValue(*centerY));
    }
    if (roundness.has_value()) {
        obj.insert(QStringLiteral("roundness"), QJsonValue(*roundness));
    }
    return obj;
}

ClipSharpenEffect ClipSharpenEffect::fromJson(const QJsonObject& obj) {
    ClipSharpenEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radius")) {
            if (val.isDouble()) {
                out.radius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("threshold")) {
            if (val.isDouble()) {
                out.threshold = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipSharpenEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (radius.has_value()) {
        obj.insert(QStringLiteral("radius"), QJsonValue(*radius));
    }
    if (threshold.has_value()) {
        obj.insert(QStringLiteral("threshold"), QJsonValue(*threshold));
    }
    return obj;
}

ClipChromaKeyEffect ClipChromaKeyEffect::fromJson(const QJsonObject& obj) {
    ClipChromaKeyEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tolerance")) {
            if (val.isDouble()) {
                out.tolerance = val.toDouble();
                out.setOmitted(Field::Tolerance, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
                out.setOmitted(Field::Softness, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("spill")) {
            if (val.isDouble()) {
                out.spill = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipChromaKeyEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::Tolerance)) {
        obj.insert(QStringLiteral("tolerance"), QJsonValue(tolerance));
    }
    if (has(Field::Softness)) {
        obj.insert(QStringLiteral("softness"), QJsonValue(softness));
    }
    if (spill.has_value()) {
        obj.insert(QStringLiteral("spill"), QJsonValue(*spill));
    }
    return obj;
}

CurvePoint CurvePoint::fromJson(const QJsonObject& obj) {
    CurvePoint out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CurvePoint::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

ClipCurvesEffect ClipCurvesEffect::fromJson(const QJsonObject& obj) {
    ClipCurvesEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("master")) {
            if (val.isArray()) {
                out.master = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<CurvePoint>{}; std::vector<CurvePoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(CurvePoint::fromJson(el.toObject())); } return List<CurvePoint>(v.begin(), v.end()); }();
                out.setOmitted(Field::Master, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("r")) {
            if (val.isArray()) {
                out.r = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<CurvePoint>{}; std::vector<CurvePoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(CurvePoint::fromJson(el.toObject())); } return List<CurvePoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("g")) {
            if (val.isArray()) {
                out.g = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<CurvePoint>{}; std::vector<CurvePoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(CurvePoint::fromJson(el.toObject())); } return List<CurvePoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("b")) {
            if (val.isArray()) {
                out.b = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<CurvePoint>{}; std::vector<CurvePoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(CurvePoint::fromJson(el.toObject())); } return List<CurvePoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipCurvesEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Master)) {
        obj.insert(QStringLiteral("master"), [&]() { QJsonArray a; for (const auto& el : (master)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (r.has_value()) {
        obj.insert(QStringLiteral("r"), [&]() { QJsonArray a; for (const auto& el : (*r)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (g.has_value()) {
        obj.insert(QStringLiteral("g"), [&]() { QJsonArray a; for (const auto& el : (*g)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (b.has_value()) {
        obj.insert(QStringLiteral("b"), [&]() { QJsonArray a; for (const auto& el : (*b)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipLevelsEffect ClipLevelsEffect::fromJson(const QJsonObject& obj) {
    ClipLevelsEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inBlack")) {
            if (val.isDouble()) {
                out.inBlack = val.toDouble();
                out.setOmitted(Field::InBlack, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inWhite")) {
            if (val.isDouble()) {
                out.inWhite = val.toDouble();
                out.setOmitted(Field::InWhite, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gamma")) {
            if (val.isDouble()) {
                out.gamma = val.toDouble();
                out.setOmitted(Field::Gamma, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outBlack")) {
            if (val.isDouble()) {
                out.outBlack = val.toDouble();
                out.setOmitted(Field::OutBlack, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outWhite")) {
            if (val.isDouble()) {
                out.outWhite = val.toDouble();
                out.setOmitted(Field::OutWhite, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipLevelsEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::InBlack)) {
        obj.insert(QStringLiteral("inBlack"), QJsonValue(inBlack));
    }
    if (has(Field::InWhite)) {
        obj.insert(QStringLiteral("inWhite"), QJsonValue(inWhite));
    }
    if (has(Field::Gamma)) {
        obj.insert(QStringLiteral("gamma"), QJsonValue(gamma));
    }
    if (has(Field::OutBlack)) {
        obj.insert(QStringLiteral("outBlack"), QJsonValue(outBlack));
    }
    if (has(Field::OutWhite)) {
        obj.insert(QStringLiteral("outWhite"), QJsonValue(outWhite));
    }
    return obj;
}

ClipLiftGammaGainEffect ClipLiftGammaGainEffect::fromJson(const QJsonObject& obj) {
    ClipLiftGammaGainEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("masks")) {
            if (val.isArray()) {
                out.masks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<EffectMask>{}; std::vector<EffectMask> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(EffectMask::fromJson(el.toObject())); } return List<EffectMask>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lift")) {
            if ((val.isArray() && val.toArray().size() == 3)) {
                out.lift = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 3>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }();
                out.setOmitted(Field::Lift, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gamma")) {
            if ((val.isArray() && val.toArray().size() == 3)) {
                out.gamma = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 3>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }();
                out.setOmitted(Field::Gamma, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gain")) {
            if ((val.isArray() && val.toArray().size() == 3)) {
                out.gain = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 3>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }();
                out.setOmitted(Field::Gain, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipLiftGammaGainEffect::toJson() const {
    QJsonObject obj = extras;
    if (masks.has_value()) {
        obj.insert(QStringLiteral("masks"), [&]() { QJsonArray a; for (const auto& el : (*masks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Lift)) {
        obj.insert(QStringLiteral("lift"), [&]() { const auto& tup = (lift); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); return QJsonValue(a); }());
    }
    if (has(Field::Gamma)) {
        obj.insert(QStringLiteral("gamma"), [&]() { const auto& tup = (gamma); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); return QJsonValue(a); }());
    }
    if (has(Field::Gain)) {
        obj.insert(QStringLiteral("gain"), [&]() { const auto& tup = (gain); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); return QJsonValue(a); }());
    }
    return obj;
}

ClipGrainEffect ClipGrainEffect::fromJson(const QJsonObject& obj) {
    ClipGrainEffect out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("size")) {
            if (val.isDouble()) {
                out.size = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("colorAmount")) {
            if (val.isDouble()) {
                out.colorAmount = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("roughness")) {
            if (val.isDouble()) {
                out.roughness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("animate")) {
            if (val.isBool()) {
                out.animate = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipGrainEffect::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (size.has_value()) {
        obj.insert(QStringLiteral("size"), QJsonValue(*size));
    }
    if (colorAmount.has_value()) {
        obj.insert(QStringLiteral("colorAmount"), QJsonValue(*colorAmount));
    }
    if (roughness.has_value()) {
        obj.insert(QStringLiteral("roughness"), QJsonValue(*roughness));
    }
    if (softness.has_value()) {
        obj.insert(QStringLiteral("softness"), QJsonValue(*softness));
    }
    if (animate.has_value()) {
        obj.insert(QStringLiteral("animate"), QJsonValue(*animate));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    return obj;
}

ClipEffectOption0 fromJson_ClipEffectOption0(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("denoise")) {
            return ClipDenoiseEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("stabilize")) {
            return ClipStabilizeEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("deflicker")) {
            return ClipDeflickerEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("deband")) {
            return ClipDebandEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("secondaryColor")) {
            return ClipSecondaryColorEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("exposure")) {
            return ClipExposureEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("hueSatCurves")) {
            return ClipHueSatCurvesEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("color")) {
            return ClipColorEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("blur")) {
            return ClipBlurEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("pixelate")) {
            return ClipPixelateEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("posterize")) {
            return ClipPosterizeEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("directionalBlur")) {
            return ClipDirectionalBlurEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("lensDistortion")) {
            return ClipLensDistortionEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("stylize")) {
            return ClipStylizeEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("generator")) {
            return ClipGeneratorEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("lut")) {
            return ClipLutEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("glow")) {
            return ClipGlowEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("dropShadow")) {
            return ClipDropShadowEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("vignette")) {
            return ClipVignetteEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("sharpen")) {
            return ClipSharpenEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("chromaKey")) {
            return ClipChromaKeyEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("curves")) {
            return ClipCurvesEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("levels")) {
            return ClipLevelsEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("liftGammaGain")) {
            return ClipLiftGammaGainEffect::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("grain")) {
            return ClipGrainEffect::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_ClipEffectOption0(const ClipEffectOption0& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipDenoiseEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipStabilizeEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipDeflickerEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipDebandEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipSecondaryColorEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipExposureEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipHueSatCurvesEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipColorEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipBlurEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipPixelateEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipPosterizeEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipDirectionalBlurEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipLensDistortionEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipStylizeEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipGeneratorEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipLutEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipGlowEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipDropShadowEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipVignetteEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipSharpenEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipChromaKeyEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipCurvesEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipLevelsEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipLiftGammaGainEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipGrainEffect>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipEffectOption1 ClipEffectOption1::fromJson(const QJsonObject& obj) {
    ClipEffectOption1 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
                out.setOmitted(Field::Enabled, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipEffectOption1::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Enabled)) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(enabled));
    }
    return obj;
}

ClipEffect fromJson_ClipEffect(const QJsonValue& val) {
    {
        auto parsed = fromJson_ClipEffectOption0(val);
        if (!std::holds_alternative<QJsonValue>(parsed)) {
            return parsed;
        }
    }
    if (val.isObject()) { return ClipEffectOption1::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_ClipEffect(const ClipEffect& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipEffectOption0>) {
            return toJson_ClipEffectOption0(item);
        }
        else if constexpr (std::is_same_v<T, ClipEffectOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipTransitionOption0Crossfade ClipTransitionOption0Crossfade::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Crossfade out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Crossfade::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0DipToColor ClipTransitionOption0DipToColor::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0DipToColor out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0DipToColor::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Wipe ClipTransitionOption0Wipe::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Wipe out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
                out.setOmitted(Field::Direction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Wipe::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Direction)) {
        obj.insert(QStringLiteral("direction"), QJsonValue(direction));
    }
    if (softness.has_value()) {
        obj.insert(QStringLiteral("softness"), QJsonValue(*softness));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Push ClipTransitionOption0Push::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Push out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
                out.setOmitted(Field::Direction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Push::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Direction)) {
        obj.insert(QStringLiteral("direction"), QJsonValue(direction));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Slide ClipTransitionOption0Slide::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Slide out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
                out.setOmitted(Field::Direction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Slide::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Direction)) {
        obj.insert(QStringLiteral("direction"), QJsonValue(direction));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Zoom ClipTransitionOption0Zoom::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Zoom out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Zoom::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Whip ClipTransitionOption0Whip::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Whip out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
                out.setOmitted(Field::Direction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blur")) {
            if (val.isDouble()) {
                out.blur = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Whip::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Direction)) {
        obj.insert(QStringLiteral("direction"), QJsonValue(direction));
    }
    if (blur.has_value()) {
        obj.insert(QStringLiteral("blur"), QJsonValue(*blur));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0ZoomBlur ClipTransitionOption0ZoomBlur::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0ZoomBlur out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blur")) {
            if (val.isDouble()) {
                out.blur = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0ZoomBlur::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (blur.has_value()) {
        obj.insert(QStringLiteral("blur"), QJsonValue(*blur));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Glitch ClipTransitionOption0Glitch::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Glitch out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Glitch::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (amount.has_value()) {
        obj.insert(QStringLiteral("amount"), QJsonValue(*amount));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0GradientWipe ClipTransitionOption0GradientWipe::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0GradientWipe out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
                out.setOmitted(Field::Direction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("map")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipTransitionOption0GradientWipeMap(val.toString())) {
                    out.map = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0GradientWipe::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (has(Field::Direction)) {
        obj.insert(QStringLiteral("direction"), QJsonValue(direction));
    }
    if (softness.has_value()) {
        obj.insert(QStringLiteral("softness"), QJsonValue(*softness));
    }
    if (map.has_value()) {
        obj.insert(QStringLiteral("map"), QJsonValue(toJsonString(*map)));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(*scale));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0Iris ClipTransitionOption0Iris::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0Iris out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0Iris::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (softness.has_value()) {
        obj.insert(QStringLiteral("softness"), QJsonValue(*softness));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0LightLeak ClipTransitionOption0LightLeak::fromJson(const QJsonObject& obj) {
    ClipTransitionOption0LightLeak out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption0LightLeak::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (color.has_value()) {
        obj.insert(QStringLiteral("color"), QJsonValue(*color));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(*scale));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransitionOption0 fromJson_ClipTransitionOption0(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("crossfade")) {
            return ClipTransitionOption0Crossfade::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("dipToColor")) {
            return ClipTransitionOption0DipToColor::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("wipe")) {
            return ClipTransitionOption0Wipe::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("push")) {
            return ClipTransitionOption0Push::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("slide")) {
            return ClipTransitionOption0Slide::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("zoom")) {
            return ClipTransitionOption0Zoom::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("whip")) {
            return ClipTransitionOption0Whip::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("zoomBlur")) {
            return ClipTransitionOption0ZoomBlur::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("glitch")) {
            return ClipTransitionOption0Glitch::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("gradientWipe")) {
            return ClipTransitionOption0GradientWipe::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("iris")) {
            return ClipTransitionOption0Iris::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("lightLeak")) {
            return ClipTransitionOption0LightLeak::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_ClipTransitionOption0(const ClipTransitionOption0& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipTransitionOption0Crossfade>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0DipToColor>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Wipe>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Push>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Slide>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Zoom>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Whip>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0ZoomBlur>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Glitch>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0GradientWipe>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0Iris>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption0LightLeak>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipTransitionOption1 ClipTransitionOption1::fromJson(const QJsonObject& obj) {
    ClipTransitionOption1 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTransitionOption1::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTransition fromJson_ClipTransition(const QJsonValue& val) {
    {
        auto parsed = fromJson_ClipTransitionOption0(val);
        if (!std::holds_alternative<QJsonValue>(parsed)) {
            return parsed;
        }
    }
    if (val.isObject()) { return ClipTransitionOption1::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_ClipTransition(const ClipTransition& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipTransitionOption0>) {
            return toJson_ClipTransitionOption0(item);
        }
        else if constexpr (std::is_same_v<T, ClipTransitionOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipTextStyleStroke ClipTextStyleStroke::fromJson(const QJsonObject& obj) {
    ClipTextStyleStroke out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("widthPx")) {
            if (val.isDouble()) {
                out.widthPx = val.toDouble();
                out.setOmitted(Field::WidthPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTextStyleStroke::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::WidthPx)) {
        obj.insert(QStringLiteral("widthPx"), QJsonValue(widthPx));
    }
    return obj;
}

ClipTextStyleShadow ClipTextStyleShadow::fromJson(const QJsonObject& obj) {
    ClipTextStyleShadow out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blurPx")) {
            if (val.isDouble()) {
                out.blurPx = val.toDouble();
                out.setOmitted(Field::BlurPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetX")) {
            if (val.isDouble()) {
                out.offsetX = val.toDouble();
                out.setOmitted(Field::OffsetX, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetY")) {
            if (val.isDouble()) {
                out.offsetY = val.toDouble();
                out.setOmitted(Field::OffsetY, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTextStyleShadow::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::BlurPx)) {
        obj.insert(QStringLiteral("blurPx"), QJsonValue(blurPx));
    }
    if (has(Field::OffsetX)) {
        obj.insert(QStringLiteral("offsetX"), QJsonValue(offsetX));
    }
    if (has(Field::OffsetY)) {
        obj.insert(QStringLiteral("offsetY"), QJsonValue(offsetY));
    }
    return obj;
}

ClipTextStyleBackground ClipTextStyleBackground::fromJson(const QJsonObject& obj) {
    ClipTextStyleBackground out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("paddingPx")) {
            if (val.isDouble()) {
                out.paddingPx = val.toDouble();
                out.setOmitted(Field::PaddingPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radiusPx")) {
            if (val.isDouble()) {
                out.radiusPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTextStyleBackground::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::PaddingPx)) {
        obj.insert(QStringLiteral("paddingPx"), QJsonValue(paddingPx));
    }
    if (radiusPx.has_value()) {
        obj.insert(QStringLiteral("radiusPx"), QJsonValue(*radiusPx));
    }
    return obj;
}

ShapeFillSolid ShapeFillSolid::fromJson(const QJsonObject& obj) {
    ShapeFillSolid out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ShapeFillSolid::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    return obj;
}

ShapeFillLinearStopsItem ShapeFillLinearStopsItem::fromJson(const QJsonObject& obj) {
    ShapeFillLinearStopsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("offset")) {
            if (val.isDouble()) {
                out.offset = val.toDouble();
                out.setOmitted(Field::Offset, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ShapeFillLinearStopsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Offset)) {
        obj.insert(QStringLiteral("offset"), QJsonValue(offset));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    return obj;
}

ShapeFillLinear ShapeFillLinear::fromJson(const QJsonObject& obj) {
    ShapeFillLinear out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("angle")) {
            if (val.isDouble()) {
                out.angle = val.toDouble();
                out.setOmitted(Field::Angle, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stops")) {
            if (val.isArray()) {
                out.stops = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ShapeFillLinearStopsItem>{}; std::vector<ShapeFillLinearStopsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ShapeFillLinearStopsItem::fromJson(el.toObject())); } return List<ShapeFillLinearStopsItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Stops, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ShapeFillLinear::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Angle)) {
        obj.insert(QStringLiteral("angle"), QJsonValue(angle));
    }
    if (has(Field::Stops)) {
        obj.insert(QStringLiteral("stops"), [&]() { QJsonArray a; for (const auto& el : (stops)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ShapeFillRadialStopsItem ShapeFillRadialStopsItem::fromJson(const QJsonObject& obj) {
    ShapeFillRadialStopsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("offset")) {
            if (val.isDouble()) {
                out.offset = val.toDouble();
                out.setOmitted(Field::Offset, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ShapeFillRadialStopsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Offset)) {
        obj.insert(QStringLiteral("offset"), QJsonValue(offset));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    return obj;
}

ShapeFillRadial ShapeFillRadial::fromJson(const QJsonObject& obj) {
    ShapeFillRadial out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stops")) {
            if (val.isArray()) {
                out.stops = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ShapeFillRadialStopsItem>{}; std::vector<ShapeFillRadialStopsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ShapeFillRadialStopsItem::fromJson(el.toObject())); } return List<ShapeFillRadialStopsItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Stops, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ShapeFillRadial::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Stops)) {
        obj.insert(QStringLiteral("stops"), [&]() { QJsonArray a; for (const auto& el : (stops)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ShapeFill fromJson_ShapeFill(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("type"));
        if (disc.isString() && disc.toString() == QStringLiteral("solid")) {
            return ShapeFillSolid::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("linear")) {
            return ShapeFillLinear::fromJson(val.toObject());
        }
        if (disc.isString() && disc.toString() == QStringLiteral("radial")) {
            return ShapeFillRadial::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_ShapeFill(const ShapeFill& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ShapeFillSolid>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ShapeFillLinear>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ShapeFillRadial>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipTextStyle ClipTextStyle::fromJson(const QJsonObject& obj) {
    ClipTextStyle out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("text")) {
            if (val.isString()) {
                out.text = val.toString();
                out.setOmitted(Field::Text, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("path")) {
            if (val.isString()) {
                out.path = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fontFamily")) {
            if (val.isString()) {
                out.fontFamily = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fontSizePx")) {
            if (val.isDouble()) {
                out.fontSizePx = val.toDouble();
                out.setOmitted(Field::FontSizePx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fontWeight")) {
            if (val.isDouble()) {
                out.fontWeight = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("align")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipTextStyleAlign(val.toString())) {
                    out.align = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("maxWidthFrac")) {
            if (val.isDouble()) {
                out.maxWidthFrac = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fontStyle")) {
            if (val.isString()) {
                out.fontStyle = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("letterSpacingPx")) {
            if (val.isDouble()) {
                out.letterSpacingPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lineHeight")) {
            if (val.isDouble()) {
                out.lineHeight = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("verticalAlign")) {
            if (val.isString()) {
                out.verticalAlign = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strikethrough")) {
            if (val.isBool()) {
                out.strikethrough = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stroke")) {
            if (val.isObject()) {
                out.stroke = Box<ClipTextStyleStroke>(ClipTextStyleStroke::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shadow")) {
            if (val.isObject()) {
                out.shadow = Box<ClipTextStyleShadow>(ClipTextStyleShadow::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("background")) {
            if (val.isObject()) {
                out.background = Box<ClipTextStyleBackground>(ClipTextStyleBackground::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fill")) {
            out.fill = Box<ShapeFill>(fromJson_ShapeFill(val));
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTextStyle::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Text)) {
        obj.insert(QStringLiteral("text"), QJsonValue(text));
    }
    if (path.has_value()) {
        obj.insert(QStringLiteral("path"), QJsonValue(*path));
    }
    if (fontFamily.has_value()) {
        obj.insert(QStringLiteral("fontFamily"), QJsonValue(*fontFamily));
    }
    if (has(Field::FontSizePx)) {
        obj.insert(QStringLiteral("fontSizePx"), QJsonValue(fontSizePx));
    }
    if (fontWeight.has_value()) {
        obj.insert(QStringLiteral("fontWeight"), QJsonValue(*fontWeight));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (align.has_value()) {
        obj.insert(QStringLiteral("align"), QJsonValue(toJsonString(*align)));
    }
    if (maxWidthFrac.has_value()) {
        obj.insert(QStringLiteral("maxWidthFrac"), QJsonValue(*maxWidthFrac));
    }
    if (fontStyle.has_value()) {
        obj.insert(QStringLiteral("fontStyle"), QJsonValue(*fontStyle));
    }
    if (letterSpacingPx.has_value()) {
        obj.insert(QStringLiteral("letterSpacingPx"), QJsonValue(*letterSpacingPx));
    }
    if (lineHeight.has_value()) {
        obj.insert(QStringLiteral("lineHeight"), QJsonValue(*lineHeight));
    }
    if (verticalAlign.has_value()) {
        obj.insert(QStringLiteral("verticalAlign"), QJsonValue(*verticalAlign));
    }
    if (strikethrough.has_value()) {
        obj.insert(QStringLiteral("strikethrough"), QJsonValue(*strikethrough));
    }
    if (stroke.has_value()) {
        obj.insert(QStringLiteral("stroke"), QJsonValue(((stroke->get())).toJson()));
    }
    if (shadow.has_value()) {
        obj.insert(QStringLiteral("shadow"), QJsonValue(((shadow->get())).toJson()));
    }
    if (background.has_value()) {
        obj.insert(QStringLiteral("background"), QJsonValue(((background->get())).toJson()));
    }
    if (fill.has_value()) {
        obj.insert(QStringLiteral("fill"), toJson_ShapeFill((fill->get())));
    }
    return obj;
}

ClipShapeStyleFill fromJson_ClipShapeStyleFill(const QJsonValue& val) {
    if (val.isString()) { return val.toString(); }
    {
        auto parsed = fromJson_ShapeFill(val);
        if (!std::holds_alternative<QJsonValue>(parsed)) {
            return parsed;
        }
    }
    return val;
}

QJsonValue toJson_ClipShapeStyleFill(const ClipShapeStyleFill& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, ShapeFill>) {
            return toJson_ShapeFill(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipShapeStyle ClipShapeStyle::fromJson(const QJsonObject& obj) {
    ClipShapeStyle out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fill")) {
            out.fill = Box<ClipShapeStyleFill>(fromJson_ClipShapeStyleFill(val));
        }
        else if (key == QStringLiteral("stroke")) {
            if (val.isString()) {
                out.stroke = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strokeWidthPx")) {
            if (val.isDouble()) {
                out.strokeWidthPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if (val.isDouble()) {
                out.width = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            if (val.isDouble()) {
                out.height = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x2")) {
            if (val.isDouble()) {
                out.x2 = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y2")) {
            if (val.isDouble()) {
                out.y2 = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("d")) {
            if (val.isString()) {
                out.d = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sides")) {
            if (val.isDouble()) {
                out.sides = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("innerRadius")) {
            if (val.isDouble()) {
                out.innerRadius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cornerRadius")) {
            if (val.isDouble()) {
                out.cornerRadius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fillStyle")) {
            out.fillStyle = Box<ShapeFill>(fromJson_ShapeFill(val));
        }
        else if (key == QStringLiteral("dash")) {
            if (val.isArray()) {
                out.dash = [&]() { std::vector<double> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toDouble()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lineCap")) {
            if (val.isString()) {
                out.lineCap = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lineJoin")) {
            if (val.isString()) {
                out.lineJoin = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trimStart")) {
            if (val.isDouble()) {
                out.trimStart = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trimEnd")) {
            if (val.isDouble()) {
                out.trimEnd = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipShapeStyle::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (fill.has_value()) {
        obj.insert(QStringLiteral("fill"), toJson_ClipShapeStyleFill((fill->get())));
    }
    if (stroke.has_value()) {
        obj.insert(QStringLiteral("stroke"), QJsonValue(*stroke));
    }
    if (strokeWidthPx.has_value()) {
        obj.insert(QStringLiteral("strokeWidthPx"), QJsonValue(*strokeWidthPx));
    }
    if (x.has_value()) {
        obj.insert(QStringLiteral("x"), QJsonValue(*x));
    }
    if (y.has_value()) {
        obj.insert(QStringLiteral("y"), QJsonValue(*y));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), QJsonValue(*width));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), QJsonValue(*height));
    }
    if (x2.has_value()) {
        obj.insert(QStringLiteral("x2"), QJsonValue(*x2));
    }
    if (y2.has_value()) {
        obj.insert(QStringLiteral("y2"), QJsonValue(*y2));
    }
    if (d.has_value()) {
        obj.insert(QStringLiteral("d"), QJsonValue(*d));
    }
    if (sides.has_value()) {
        obj.insert(QStringLiteral("sides"), QJsonValue(*sides));
    }
    if (innerRadius.has_value()) {
        obj.insert(QStringLiteral("innerRadius"), QJsonValue(*innerRadius));
    }
    if (cornerRadius.has_value()) {
        obj.insert(QStringLiteral("cornerRadius"), QJsonValue(*cornerRadius));
    }
    if (fillStyle.has_value()) {
        obj.insert(QStringLiteral("fillStyle"), toJson_ShapeFill((fillStyle->get())));
    }
    if (dash.has_value()) {
        obj.insert(QStringLiteral("dash"), [&]() { QJsonArray a; for (const auto& el : (*dash)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (lineCap.has_value()) {
        obj.insert(QStringLiteral("lineCap"), QJsonValue(*lineCap));
    }
    if (lineJoin.has_value()) {
        obj.insert(QStringLiteral("lineJoin"), QJsonValue(*lineJoin));
    }
    if (trimStart.has_value()) {
        obj.insert(QStringLiteral("trimStart"), QJsonValue(*trimStart));
    }
    if (trimEnd.has_value()) {
        obj.insert(QStringLiteral("trimEnd"), QJsonValue(*trimEnd));
    }
    return obj;
}

ClipModel3DCamera ClipModel3DCamera::fromJson(const QJsonObject& obj) {
    ClipModel3DCamera out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipModel3DCameraMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("azimuthDeg")) {
            if (val.isDouble()) {
                out.azimuthDeg = val.toDouble();
                out.setOmitted(Field::AzimuthDeg, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("elevationDeg")) {
            if (val.isDouble()) {
                out.elevationDeg = val.toDouble();
                out.setOmitted(Field::ElevationDeg, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fovDeg")) {
            if (val.isDouble()) {
                out.fovDeg = val.toDouble();
                out.setOmitted(Field::FovDeg, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("zoom")) {
            if (val.isDouble()) {
                out.zoom = val.toDouble();
                out.setOmitted(Field::Zoom, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("targetOffset")) {
            if ((val.isArray() && val.toArray().size() == 3)) {
                out.targetOffset = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 3>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sceneCameraName")) {
            if (val.isString()) {
                out.sceneCameraName = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("position")) {
            if ((val.isArray() && val.toArray().size() == 3)) {
                out.position = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 3>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("target")) {
            if ((val.isArray() && val.toArray().size() == 3)) {
                out.target = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 3>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rollDeg")) {
            if (val.isDouble()) {
                out.rollDeg = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DCamera::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    if (has(Field::AzimuthDeg)) {
        obj.insert(QStringLiteral("azimuthDeg"), QJsonValue(azimuthDeg));
    }
    if (has(Field::ElevationDeg)) {
        obj.insert(QStringLiteral("elevationDeg"), QJsonValue(elevationDeg));
    }
    if (has(Field::FovDeg)) {
        obj.insert(QStringLiteral("fovDeg"), QJsonValue(fovDeg));
    }
    if (has(Field::Zoom)) {
        obj.insert(QStringLiteral("zoom"), QJsonValue(zoom));
    }
    if (targetOffset.has_value()) {
        obj.insert(QStringLiteral("targetOffset"), [&]() { const auto& tup = (*targetOffset); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); return QJsonValue(a); }());
    }
    if (sceneCameraName.has_value()) {
        obj.insert(QStringLiteral("sceneCameraName"), QJsonValue(*sceneCameraName));
    }
    if (position.has_value()) {
        obj.insert(QStringLiteral("position"), [&]() { const auto& tup = (*position); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); return QJsonValue(a); }());
    }
    if (target.has_value()) {
        obj.insert(QStringLiteral("target"), [&]() { const auto& tup = (*target); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); return QJsonValue(a); }());
    }
    if (rollDeg.has_value()) {
        obj.insert(QStringLiteral("rollDeg"), QJsonValue(*rollDeg));
    }
    return obj;
}

ClipModel3DAnimation ClipModel3DAnimation::fromJson(const QJsonObject& obj) {
    ClipModel3DAnimation out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("clipName")) {
            if (val.isString()) {
                out.clipName = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loop")) {
            if (val.isBool()) {
                out.loop = val.toBool();
                out.setOmitted(Field::Loop, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speed")) {
            if (val.isDouble()) {
                out.speed = val.toDouble();
                out.setOmitted(Field::Speed, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DAnimation::toJson() const {
    QJsonObject obj = extras;
    if (clipName.has_value()) {
        obj.insert(QStringLiteral("clipName"), QJsonValue(*clipName));
    }
    if (has(Field::Loop)) {
        obj.insert(QStringLiteral("loop"), QJsonValue(loop));
    }
    if (has(Field::Speed)) {
        obj.insert(QStringLiteral("speed"), QJsonValue(speed));
    }
    return obj;
}

ClipModel3DStyleBackgroundTrue ClipModel3DStyleBackgroundTrue::fromJson(const QJsonObject& obj) {
    ClipModel3DStyleBackgroundTrue out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("transparent")) {
            if (val.isBool()) {
                out.transparent = val.toBool();
                out.setOmitted(Field::Transparent, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DStyleBackgroundTrue::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Transparent)) {
        obj.insert(QStringLiteral("transparent"), QJsonValue(transparent));
    }
    return obj;
}

ClipModel3DStyleBackgroundFalse ClipModel3DStyleBackgroundFalse::fromJson(const QJsonObject& obj) {
    ClipModel3DStyleBackgroundFalse out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("transparent")) {
            if (val.isBool()) {
                out.transparent = val.toBool();
                out.setOmitted(Field::Transparent, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DStyleBackgroundFalse::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Transparent)) {
        obj.insert(QStringLiteral("transparent"), QJsonValue(transparent));
    }
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    return obj;
}

ClipModel3DStyleBackground fromJson_ClipModel3DStyleBackground(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("transparent"));
        if (disc.isBool() && disc.toBool() == true) {
            return ClipModel3DStyleBackgroundTrue::fromJson(val.toObject());
        }
        if (disc.isBool() && disc.toBool() == false) {
            return ClipModel3DStyleBackgroundFalse::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_ClipModel3DStyleBackground(const ClipModel3DStyleBackground& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipModel3DStyleBackgroundTrue>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipModel3DStyleBackgroundFalse>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipModel3DStyleBake ClipModel3DStyleBake::fromJson(const QJsonObject& obj) {
    ClipModel3DStyleBake out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dependencyHash")) {
            if (val.isString()) {
                out.dependencyHash = val.toString();
                out.setOmitted(Field::DependencyHash, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assetRevision")) {
            if (val.isString()) {
                out.assetRevision = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DStyleBake::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::DependencyHash)) {
        obj.insert(QStringLiteral("dependencyHash"), QJsonValue(dependencyHash));
    }
    if (assetRevision.has_value()) {
        obj.insert(QStringLiteral("assetRevision"), QJsonValue(*assetRevision));
    }
    return obj;
}

ClipModel3DStyleReference ClipModel3DStyleReference::fromJson(const QJsonObject& obj) {
    ClipModel3DStyleReference out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dependencyHash")) {
            if (val.isString()) {
                out.dependencyHash = val.toString();
                out.setOmitted(Field::DependencyHash, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pass")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipModel3DStyleReferencePass(val.toString())) {
                    out.pass = *parsed;
                    out.setOmitted(Field::Pass, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assetRevision")) {
            if (val.isString()) {
                out.assetRevision = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DStyleReference::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::DependencyHash)) {
        obj.insert(QStringLiteral("dependencyHash"), QJsonValue(dependencyHash));
    }
    if (has(Field::Pass)) {
        obj.insert(QStringLiteral("pass"), QJsonValue(toJsonString(pass)));
    }
    if (assetRevision.has_value()) {
        obj.insert(QStringLiteral("assetRevision"), QJsonValue(*assetRevision));
    }
    return obj;
}

ClipModel3DStyle ClipModel3DStyle::fromJson(const QJsonObject& obj) {
    ClipModel3DStyle out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("camera")) {
            if (val.isObject()) {
                out.camera = ClipModel3DCamera::fromJson(val.toObject());
                out.setOmitted(Field::Camera, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("animation")) {
            if (val.isObject()) {
                out.animation = ClipModel3DAnimation::fromJson(val.toObject());
                out.setOmitted(Field::Animation, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lighting")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipModel3DStyleLighting(val.toString())) {
                    out.lighting = *parsed;
                    out.setOmitted(Field::Lighting, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lightIntensity")) {
            if (val.isDouble()) {
                out.lightIntensity = val.toDouble();
                out.setOmitted(Field::LightIntensity, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("background")) {
            out.background = fromJson_ClipModel3DStyleBackground(val);
            out.setOmitted(Field::Background, false);
        }
        else if (key == QStringLiteral("bake")) {
            if (val.isObject()) {
                out.bake = Box<ClipModel3DStyleBake>(ClipModel3DStyleBake::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reference")) {
            if (val.isObject()) {
                out.reference = Box<ClipModel3DStyleReference>(ClipModel3DStyleReference::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipModel3DStyle::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Camera)) {
        obj.insert(QStringLiteral("camera"), QJsonValue((camera).toJson()));
    }
    if (has(Field::Animation)) {
        obj.insert(QStringLiteral("animation"), QJsonValue((animation).toJson()));
    }
    if (has(Field::Lighting)) {
        obj.insert(QStringLiteral("lighting"), QJsonValue(toJsonString(lighting)));
    }
    if (has(Field::LightIntensity)) {
        obj.insert(QStringLiteral("lightIntensity"), QJsonValue(lightIntensity));
    }
    if (has(Field::Background)) {
        obj.insert(QStringLiteral("background"), toJson_ClipModel3DStyleBackground(background));
    }
    if (bake.has_value()) {
        obj.insert(QStringLiteral("bake"), QJsonValue(((bake->get())).toJson()));
    }
    if (reference.has_value()) {
        obj.insert(QStringLiteral("reference"), QJsonValue(((reference->get())).toJson()));
    }
    return obj;
}

CaptionStyleOutline CaptionStyleOutline::fromJson(const QJsonObject& obj) {
    CaptionStyleOutline out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("widthPx")) {
            if (val.isDouble()) {
                out.widthPx = val.toDouble();
                out.setOmitted(Field::WidthPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CaptionStyleOutline::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::WidthPx)) {
        obj.insert(QStringLiteral("widthPx"), QJsonValue(widthPx));
    }
    return obj;
}

CaptionStyleBackground CaptionStyleBackground::fromJson(const QJsonObject& obj) {
    CaptionStyleBackground out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("paddingPx")) {
            if (val.isDouble()) {
                out.paddingPx = val.toDouble();
                out.setOmitted(Field::PaddingPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radiusPx")) {
            if (val.isDouble()) {
                out.radiusPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CaptionStyleBackground::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::PaddingPx)) {
        obj.insert(QStringLiteral("paddingPx"), QJsonValue(paddingPx));
    }
    if (radiusPx.has_value()) {
        obj.insert(QStringLiteral("radiusPx"), QJsonValue(*radiusPx));
    }
    return obj;
}

CaptionStyle CaptionStyle::fromJson(const QJsonObject& obj) {
    CaptionStyle out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("fontFamily")) {
            if (val.isString()) {
                out.fontFamily = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fontSizeFrac")) {
            if (val.isDouble()) {
                out.fontSizeFrac = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("activeColor")) {
            if (val.isString()) {
                out.activeColor = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outline")) {
            if (val.isObject()) {
                out.outline = Box<CaptionStyleOutline>(CaptionStyleOutline::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bottomMarginFrac")) {
            if (val.isDouble()) {
                out.bottomMarginFrac = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("background")) {
            if (val.isObject()) {
                out.background = Box<CaptionStyleBackground>(CaptionStyleBackground::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CaptionStyle::toJson() const {
    QJsonObject obj = extras;
    if (fontFamily.has_value()) {
        obj.insert(QStringLiteral("fontFamily"), QJsonValue(*fontFamily));
    }
    if (fontSizeFrac.has_value()) {
        obj.insert(QStringLiteral("fontSizeFrac"), QJsonValue(*fontSizeFrac));
    }
    if (color.has_value()) {
        obj.insert(QStringLiteral("color"), QJsonValue(*color));
    }
    if (activeColor.has_value()) {
        obj.insert(QStringLiteral("activeColor"), QJsonValue(*activeColor));
    }
    if (outline.has_value()) {
        obj.insert(QStringLiteral("outline"), QJsonValue(((outline->get())).toJson()));
    }
    if (bottomMarginFrac.has_value()) {
        obj.insert(QStringLiteral("bottomMarginFrac"), QJsonValue(*bottomMarginFrac));
    }
    if (background.has_value()) {
        obj.insert(QStringLiteral("background"), QJsonValue(((background->get())).toJson()));
    }
    return obj;
}

ClipCaption ClipCaption::fromJson(const QJsonObject& obj) {
    ClipCaption out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("words")) {
            if (val.isArray()) {
                out.words = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<CaptionWord>{}; std::vector<CaptionWord> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(CaptionWord::fromJson(el.toObject())); } return List<CaptionWord>(v.begin(), v.end()); }();
                out.setOmitted(Field::Words, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("style")) {
            if (val.isObject()) {
                out.style = Box<CaptionStyle>(CaptionStyle::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipCaption::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Words)) {
        obj.insert(QStringLiteral("words"), [&]() { QJsonArray a; for (const auto& el : (words)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (style.has_value()) {
        obj.insert(QStringLiteral("style"), QJsonValue(((style->get())).toJson()));
    }
    return obj;
}

ClipAnimationBeat ClipAnimationBeat::fromJson(const QJsonObject& obj) {
    ClipAnimationBeat out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("index")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.index = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Index, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scope")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipAnimationBeatScope(val.toString())) {
                    out.scope = *parsed;
                    out.setOmitted(Field::Scope, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetMs")) {
            if (val.isDouble()) {
                out.offsetMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationBeat::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Index)) {
        obj.insert(QStringLiteral("index"), QJsonValue(static_cast<qint64>(index)));
    }
    if (has(Field::Scope)) {
        obj.insert(QStringLiteral("scope"), QJsonValue(toJsonString(scope)));
    }
    if (offsetMs.has_value()) {
        obj.insert(QStringLiteral("offsetMs"), QJsonValue(*offsetMs));
    }
    return obj;
}

ClipAnimationParamsValue fromJson_ClipAnimationParamsValue(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isString()) { return val.toString(); }
    if (val.isBool()) { return val.toBool(); }
    return val;
}

QJsonValue toJson_ClipAnimationParamsValue(const ClipAnimationParamsValue& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, bool>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

CustomClipAnimationMask CustomClipAnimationMask::fromJson(const QJsonObject& obj) {
    CustomClipAnimationMask out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
                out.setOmitted(Field::Direction, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("softness")) {
            if (val.isDouble()) {
                out.softness = val.toDouble();
                out.setOmitted(Field::Softness, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CustomClipAnimationMask::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Direction)) {
        obj.insert(QStringLiteral("direction"), QJsonValue(direction));
    }
    if (has(Field::Softness)) {
        obj.insert(QStringLiteral("softness"), QJsonValue(softness));
    }
    return obj;
}

CustomClipAnimationBakedFromSettingsValue fromJson_CustomClipAnimationBakedFromSettingsValue(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isString()) { return val.toString(); }
    if (val.isBool()) { return val.toBool(); }
    return val;
}

QJsonValue toJson_CustomClipAnimationBakedFromSettingsValue(const CustomClipAnimationBakedFromSettingsValue& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, bool>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

CustomClipAnimationBakedFrom CustomClipAnimationBakedFrom::fromJson(const QJsonObject& obj) {
    CustomClipAnimationBakedFrom out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clipId")) {
            if (val.isString()) {
                out.clipId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("settings")) {
            out.settings = val;
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CustomClipAnimationBakedFrom::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (clipId.has_value()) {
        obj.insert(QStringLiteral("clipId"), QJsonValue(*clipId));
    }
    if (assetId.has_value()) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(*assetId));
    }
    if (settings.has_value()) {
        obj.insert(QStringLiteral("settings"), *settings);
    }
    return obj;
}

CustomClipAnimation CustomClipAnimation::fromJson(const QJsonObject& obj) {
    CustomClipAnimation out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("scriptId")) {
            if (val.isString()) {
                out.scriptId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("code")) {
            if (val.isString()) {
                out.code = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bakedAt")) {
            if (val.isString()) {
                out.bakedAt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timeBase")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_CustomClipAnimationTimeBase(val.toString())) {
                    out.timeBase = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("curves")) {
            if (val.isArray()) {
                out.curves = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationPropertyCurve>{}; std::vector<AnimationPropertyCurve> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationPropertyCurve::fromJson(el.toObject())); } return List<AnimationPropertyCurve>(v.begin(), v.end()); }();
                out.setOmitted(Field::Curves, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mask")) {
            if (val.isObject()) {
                out.mask = Box<CustomClipAnimationMask>(CustomClipAnimationMask::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bakedFrom")) {
            if (val.isObject()) {
                out.bakedFrom = Box<CustomClipAnimationBakedFrom>(CustomClipAnimationBakedFrom::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CustomClipAnimation::toJson() const {
    QJsonObject obj = extras;
    if (scriptId.has_value()) {
        obj.insert(QStringLiteral("scriptId"), QJsonValue(*scriptId));
    }
    if (code.has_value()) {
        obj.insert(QStringLiteral("code"), QJsonValue(*code));
    }
    if (bakedAt.has_value()) {
        obj.insert(QStringLiteral("bakedAt"), QJsonValue(*bakedAt));
    }
    if (timeBase.has_value()) {
        obj.insert(QStringLiteral("timeBase"), QJsonValue(toJsonString(*timeBase)));
    }
    if (has(Field::Curves)) {
        obj.insert(QStringLiteral("curves"), [&]() { QJsonArray a; for (const auto& el : (curves)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (mask.has_value()) {
        obj.insert(QStringLiteral("mask"), QJsonValue(((mask->get())).toJson()));
    }
    if (bakedFrom.has_value()) {
        obj.insert(QStringLiteral("bakedFrom"), QJsonValue(((bakedFrom->get())).toJson()));
    }
    return obj;
}

ClipAnimationStyleTracksItemKeyframesItemValue fromJson_ClipAnimationStyleTracksItemKeyframesItemValue(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isString()) { return val.toString(); }
    return val;
}

QJsonValue toJson_ClipAnimationStyleTracksItemKeyframesItemValue(const ClipAnimationStyleTracksItemKeyframesItemValue& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipAnimationStyleTracksItemKeyframesItem ClipAnimationStyleTracksItemKeyframesItem::fromJson(const QJsonObject& obj) {
    ClipAnimationStyleTracksItemKeyframesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("t")) {
            if (val.isDouble()) {
                out.t = val.toDouble();
                out.setOmitted(Field::T, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            out.value = fromJson_ClipAnimationStyleTracksItemKeyframesItemValue(val);
            out.setOmitted(Field::Value, false);
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationStyleTracksItemKeyframesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::T)) {
        obj.insert(QStringLiteral("t"), QJsonValue(t));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), toJson_ClipAnimationStyleTracksItemKeyframesItemValue(value));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipAnimationStyleTracksItem ClipAnimationStyleTracksItem::fromJson(const QJsonObject& obj) {
    ClipAnimationStyleTracksItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("target")) {
            if (val.isString()) {
                out.target = val.toString();
                out.setOmitted(Field::Target, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyframes")) {
            if (val.isArray()) {
                out.keyframes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipAnimationStyleTracksItemKeyframesItem>{}; std::vector<ClipAnimationStyleTracksItemKeyframesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipAnimationStyleTracksItemKeyframesItem::fromJson(el.toObject())); } return List<ClipAnimationStyleTracksItemKeyframesItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Keyframes, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationStyleTracksItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), QJsonValue(target));
    }
    if (has(Field::Keyframes)) {
        obj.insert(QStringLiteral("keyframes"), [&]() { QJsonArray a; for (const auto& el : (keyframes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipAnimationTextAnimatorOption0 ClipAnimationTextAnimatorOption0::fromJson(const QJsonObject& obj) {
    ClipAnimationTextAnimatorOption0 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("from")) {
            if (val.isDouble()) {
                out.from = val.toDouble();
                out.setOmitted(Field::From, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("to")) {
            if (val.isDouble()) {
                out.to = val.toDouble();
                out.setOmitted(Field::To, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("decimals")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.decimals = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("padTo")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.padTo = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("groupSeparator")) {
            if (val.isString()) {
                out.groupSeparator = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prefix")) {
            if (val.isString()) {
                out.prefix = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("suffix")) {
            if (val.isString()) {
                out.suffix = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationTextAnimatorOption0::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::From)) {
        obj.insert(QStringLiteral("from"), QJsonValue(from));
    }
    if (has(Field::To)) {
        obj.insert(QStringLiteral("to"), QJsonValue(to));
    }
    if (decimals.has_value()) {
        obj.insert(QStringLiteral("decimals"), QJsonValue(static_cast<qint64>(*decimals)));
    }
    if (padTo.has_value()) {
        obj.insert(QStringLiteral("padTo"), QJsonValue(static_cast<qint64>(*padTo)));
    }
    if (groupSeparator.has_value()) {
        obj.insert(QStringLiteral("groupSeparator"), QJsonValue(*groupSeparator));
    }
    if (prefix.has_value()) {
        obj.insert(QStringLiteral("prefix"), QJsonValue(*prefix));
    }
    if (suffix.has_value()) {
        obj.insert(QStringLiteral("suffix"), QJsonValue(*suffix));
    }
    return obj;
}

ClipAnimationTextAnimatorOption1 ClipAnimationTextAnimatorOption1::fromJson(const QJsonObject& obj) {
    ClipAnimationTextAnimatorOption1 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("charset")) {
            if (val.isString()) {
                out.charset = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationTextAnimatorOption1::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (charset.has_value()) {
        obj.insert(QStringLiteral("charset"), QJsonValue(*charset));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    return obj;
}

ClipAnimationTextAnimator fromJson_ClipAnimationTextAnimator(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        if (obj.value(QStringLiteral("kind")).isString() && obj.value(QStringLiteral("kind")).toString() == QStringLiteral("ticker")) {
            return ClipAnimationTextAnimatorOption0::fromJson(obj);
        }
    }
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        if (obj.value(QStringLiteral("kind")).isString() && obj.value(QStringLiteral("kind")).toString() == QStringLiteral("scramble")) {
            return ClipAnimationTextAnimatorOption1::fromJson(obj);
        }
    }
    return val;
}

QJsonValue toJson_ClipAnimationTextAnimator(const ClipAnimationTextAnimator& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipAnimationTextAnimatorOption0>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, ClipAnimationTextAnimatorOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipAnimationStagger ClipAnimationStagger::fromJson(const QJsonObject& obj) {
    ClipAnimationStagger out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("unit")) {
            if (val.isString()) {
                out.unit = val.toString();
                out.setOmitted(Field::Unit, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetMs")) {
            if (val.isDouble()) {
                out.offsetMs = val.toDouble();
                out.setOmitted(Field::OffsetMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("from")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipAnimationStaggerFrom(val.toString())) {
                    out.from = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationStagger::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Unit)) {
        obj.insert(QStringLiteral("unit"), QJsonValue(unit));
    }
    if (has(Field::OffsetMs)) {
        obj.insert(QStringLiteral("offsetMs"), QJsonValue(offsetMs));
    }
    if (from.has_value()) {
        obj.insert(QStringLiteral("from"), QJsonValue(toJsonString(*from)));
    }
    return obj;
}

ClipAnimationCaret ClipAnimationCaret::fromJson(const QJsonObject& obj) {
    ClipAnimationCaret out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
                out.setOmitted(Field::Color, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("widthPx")) {
            if (val.isDouble()) {
                out.widthPx = val.toDouble();
                out.setOmitted(Field::WidthPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blinkPeriodMs")) {
            if (val.isDouble()) {
                out.blinkPeriodMs = val.toDouble();
                out.setOmitted(Field::BlinkPeriodMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimationCaret::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Color)) {
        obj.insert(QStringLiteral("color"), QJsonValue(color));
    }
    if (has(Field::WidthPx)) {
        obj.insert(QStringLiteral("widthPx"), QJsonValue(widthPx));
    }
    if (has(Field::BlinkPeriodMs)) {
        obj.insert(QStringLiteral("blinkPeriodMs"), QJsonValue(blinkPeriodMs));
    }
    return obj;
}

ClipAnimation ClipAnimation::fromJson(const QJsonObject& obj) {
    ClipAnimation out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("role")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipAnimationRole(val.toString())) {
                    out.role = *parsed;
                    out.setOmitted(Field::Role, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("preset")) {
            if (val.isString()) {
                out.preset = val.toString();
                out.setOmitted(Field::Preset, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("delayMs")) {
            if (val.isDouble()) {
                out.delayMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beat")) {
            if (val.isObject()) {
                out.beat = Box<ClipAnimationBeat>(ClipAnimationBeat::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("enabled")) {
            if (val.isBool()) {
                out.enabled = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("params")) {
            out.params = val;
        }
        else if (key == QStringLiteral("custom")) {
            if (val.isObject()) {
                out.custom = Box<CustomClipAnimation>(CustomClipAnimation::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("styleTracks")) {
            if (val.isArray()) {
                out.styleTracks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipAnimationStyleTracksItem>{}; std::vector<ClipAnimationStyleTracksItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipAnimationStyleTracksItem::fromJson(el.toObject())); } return List<ClipAnimationStyleTracksItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("textAnimator")) {
            out.textAnimator = Box<ClipAnimationTextAnimator>(fromJson_ClipAnimationTextAnimator(val));
        }
        else if (key == QStringLiteral("stagger")) {
            if (val.isObject()) {
                out.stagger = Box<ClipAnimationStagger>(ClipAnimationStagger::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("caret")) {
            if (val.isObject()) {
                out.caret = Box<ClipAnimationCaret>(ClipAnimationCaret::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipAnimation::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Role)) {
        obj.insert(QStringLiteral("role"), QJsonValue(toJsonString(role)));
    }
    if (has(Field::Preset)) {
        obj.insert(QStringLiteral("preset"), QJsonValue(preset));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (delayMs.has_value()) {
        obj.insert(QStringLiteral("delayMs"), QJsonValue(*delayMs));
    }
    if (beat.has_value()) {
        obj.insert(QStringLiteral("beat"), QJsonValue(((beat->get())).toJson()));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    if (enabled.has_value()) {
        obj.insert(QStringLiteral("enabled"), QJsonValue(*enabled));
    }
    if (params.has_value()) {
        obj.insert(QStringLiteral("params"), *params);
    }
    if (custom.has_value()) {
        obj.insert(QStringLiteral("custom"), QJsonValue(((custom->get())).toJson()));
    }
    if (styleTracks.has_value()) {
        obj.insert(QStringLiteral("styleTracks"), [&]() { QJsonArray a; for (const auto& el : (*styleTracks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (textAnimator.has_value()) {
        obj.insert(QStringLiteral("textAnimator"), toJson_ClipAnimationTextAnimator((textAnimator->get())));
    }
    if (stagger.has_value()) {
        obj.insert(QStringLiteral("stagger"), QJsonValue(((stagger->get())).toJson()));
    }
    if (caret.has_value()) {
        obj.insert(QStringLiteral("caret"), QJsonValue(((caret->get())).toJson()));
    }
    return obj;
}

TimelineClipAnimationLinksItemOption0 TimelineClipAnimationLinksItemOption0::fromJson(const QJsonObject& obj) {
    TimelineClipAnimationLinksItemOption0 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("target")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipAnimationLinksItemOption0Target(val.toString())) {
                    out.target = *parsed;
                    out.setOmitted(Field::Target, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceClipId")) {
            if (val.isString()) {
                out.sourceClipId = val.toString();
                out.setOmitted(Field::SourceClipId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipAnimationLinksItemOption0Source(val.toString())) {
                    out.source = *parsed;
                    out.setOmitted(Field::Source, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timeOffsetMs")) {
            if (val.isDouble()) {
                out.timeOffsetMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loop")) {
            if (val.isBool()) {
                out.loop = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offset")) {
            if (val.isDouble()) {
                out.offset = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipAnimationLinksItemOption0::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), QJsonValue(toJsonString(target)));
    }
    if (has(Field::SourceClipId)) {
        obj.insert(QStringLiteral("sourceClipId"), QJsonValue(sourceClipId));
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue(toJsonString(source)));
    }
    if (timeOffsetMs.has_value()) {
        obj.insert(QStringLiteral("timeOffsetMs"), QJsonValue(*timeOffsetMs));
    }
    if (loop.has_value()) {
        obj.insert(QStringLiteral("loop"), QJsonValue(*loop));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(*scale));
    }
    if (offset.has_value()) {
        obj.insert(QStringLiteral("offset"), QJsonValue(*offset));
    }
    return obj;
}

TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::fromJson(const QJsonObject& obj) {
    TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("timeMs")) {
            if (val.isDouble()) {
                out.timeMs = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if (val.isDouble()) {
                out.value = val.toDouble();
                out.setOmitted(Field::Value, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("timeMs"), QJsonValue(timeMs));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), QJsonValue(value));
    }
    return obj;
}

TimelineClipAnimationLinksItemOption1 TimelineClipAnimationLinksItemOption1::fromJson(const QJsonObject& obj) {
    TimelineClipAnimationLinksItemOption1 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("target")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipAnimationLinksItemOption1Target(val.toString())) {
                    out.target = *parsed;
                    out.setOmitted(Field::Target, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amplitude")) {
            if (val.isDouble()) {
                out.amplitude = val.toDouble();
                out.setOmitted(Field::Amplitude, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amplitudeKeyframes")) {
            if (val.isArray()) {
                out.amplitudeKeyframes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem>{}; std::vector<TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem::fromJson(el.toObject())); } return List<TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("frequencyHz")) {
            if (val.isDouble()) {
                out.frequencyHz = val.toDouble();
                out.setOmitted(Field::FrequencyHz, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if (val.isDouble()) {
                out.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipAnimationLinksItemOption1::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), QJsonValue(toJsonString(target)));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (has(Field::Amplitude)) {
        obj.insert(QStringLiteral("amplitude"), QJsonValue(amplitude));
    }
    if (amplitudeKeyframes.has_value()) {
        obj.insert(QStringLiteral("amplitudeKeyframes"), [&]() { QJsonArray a; for (const auto& el : (*amplitudeKeyframes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::FrequencyHz)) {
        obj.insert(QStringLiteral("frequencyHz"), QJsonValue(frequencyHz));
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*seed));
    }
    return obj;
}

TimelineClipAnimationLinksItem fromJson_TimelineClipAnimationLinksItem(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        if (obj.value(QStringLiteral("kind")).isString() && obj.value(QStringLiteral("kind")).toString() == QStringLiteral("wiggle")) {
            return TimelineClipAnimationLinksItemOption1::fromJson(obj);
        }
    }
    if (val.isObject()) { return TimelineClipAnimationLinksItemOption0::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_TimelineClipAnimationLinksItem(const TimelineClipAnimationLinksItem& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, TimelineClipAnimationLinksItemOption0>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, TimelineClipAnimationLinksItemOption1>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipMask ClipMask::fromJson(const QJsonObject& obj) {
    ClipMask out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if (val.isDouble()) {
                out.width = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            if (val.isDouble()) {
                out.height = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("radiusPx")) {
            if (val.isDouble()) {
                out.radiusPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("d")) {
            if (val.isString()) {
                out.d = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("featherPx")) {
            if (val.isDouble()) {
                out.featherPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("invert")) {
            if (val.isBool()) {
                out.invert = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipMask::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (x.has_value()) {
        obj.insert(QStringLiteral("x"), QJsonValue(*x));
    }
    if (y.has_value()) {
        obj.insert(QStringLiteral("y"), QJsonValue(*y));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), QJsonValue(*width));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), QJsonValue(*height));
    }
    if (radiusPx.has_value()) {
        obj.insert(QStringLiteral("radiusPx"), QJsonValue(*radiusPx));
    }
    if (d.has_value()) {
        obj.insert(QStringLiteral("d"), QJsonValue(*d));
    }
    if (featherPx.has_value()) {
        obj.insert(QStringLiteral("featherPx"), QJsonValue(*featherPx));
    }
    if (invert.has_value()) {
        obj.insert(QStringLiteral("invert"), QJsonValue(*invert));
    }
    return obj;
}

ClipMatte ClipMatte::fromJson(const QJsonObject& obj) {
    ClipMatte out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sourceClipId")) {
            if (val.isString()) {
                out.sourceClipId = val.toString();
                out.setOmitted(Field::SourceClipId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                out.mode = val.toString();
                out.setOmitted(Field::Mode, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("invert")) {
            if (val.isBool()) {
                out.invert = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipMatte::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SourceClipId)) {
        obj.insert(QStringLiteral("sourceClipId"), QJsonValue(sourceClipId));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(mode));
    }
    if (invert.has_value()) {
        obj.insert(QStringLiteral("invert"), QJsonValue(*invert));
    }
    return obj;
}

ClipGeneratedMatteSourceRange ClipGeneratedMatteSourceRange::fromJson(const QJsonObject& obj) {
    ClipGeneratedMatteSourceRange out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("fromMs")) {
            if (val.isDouble()) {
                out.fromMs = val.toDouble();
                out.setOmitted(Field::FromMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("toMs")) {
            if (val.isDouble()) {
                out.toMs = val.toDouble();
                out.setOmitted(Field::ToMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipGeneratedMatteSourceRange::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::FromMs)) {
        obj.insert(QStringLiteral("fromMs"), QJsonValue(fromMs));
    }
    if (has(Field::ToMs)) {
        obj.insert(QStringLiteral("toMs"), QJsonValue(toMs));
    }
    return obj;
}

ClipGeneratedMatteSettingsValue fromJson_ClipGeneratedMatteSettingsValue(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isString()) { return val.toString(); }
    if (val.isBool()) { return val.toBool(); }
    return val;
}

QJsonValue toJson_ClipGeneratedMatteSettingsValue(const ClipGeneratedMatteSettingsValue& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, bool>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ClipGeneratedMatteVersionsItem ClipGeneratedMatteVersionsItem::fromJson(const QJsonObject& obj) {
    ClipGeneratedMatteVersionsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceAssetId")) {
            if (val.isString()) {
                out.sourceAssetId = val.toString();
                out.setOmitted(Field::SourceAssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("createdAt")) {
            if (val.isString()) {
                out.createdAt = val.toString();
                out.setOmitted(Field::CreatedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("jobId")) {
            if (val.isString()) {
                out.jobId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("settings")) {
            out.settings = val;
            out.setOmitted(Field::Settings, false);
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipGeneratedMatteVersionsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::SourceAssetId)) {
        obj.insert(QStringLiteral("sourceAssetId"), QJsonValue(sourceAssetId));
    }
    if (has(Field::CreatedAt)) {
        obj.insert(QStringLiteral("createdAt"), QJsonValue(createdAt));
    }
    if (jobId.has_value()) {
        obj.insert(QStringLiteral("jobId"), QJsonValue(*jobId));
    }
    if (has(Field::Settings)) {
        obj.insert(QStringLiteral("settings"), settings);
    }
    return obj;
}

ClipGeneratedMatte ClipGeneratedMatte::fromJson(const QJsonObject& obj) {
    ClipGeneratedMatte out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("assetId")) {
            if (val.isString()) {
                out.assetId = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceAssetId")) {
            if (val.isString()) {
                out.sourceAssetId = val.toString();
                out.setOmitted(Field::SourceAssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceRange")) {
            if (val.isObject()) {
                out.sourceRange = ClipGeneratedMatteSourceRange::fromJson(val.toObject());
                out.setOmitted(Field::SourceRange, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("settings")) {
            out.settings = val;
            out.setOmitted(Field::Settings, false);
        }
        else if (key == QStringLiteral("invert")) {
            if (val.isBool()) {
                out.invert = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            if (val.isDouble()) {
                out.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("featherPx")) {
            if (val.isDouble()) {
                out.featherPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("versions")) {
            if (val.isArray()) {
                out.versions = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipGeneratedMatteVersionsItem>{}; std::vector<ClipGeneratedMatteVersionsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipGeneratedMatteVersionsItem::fromJson(el.toObject())); } return List<ClipGeneratedMatteVersionsItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipGeneratedMatteStatus(val.toString())) {
                    out.status = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("error")) {
            if (val.isString()) {
                out.error = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipGeneratedMatte::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("assetId"), QJsonValue(assetId));
    }
    if (has(Field::SourceAssetId)) {
        obj.insert(QStringLiteral("sourceAssetId"), QJsonValue(sourceAssetId));
    }
    if (has(Field::SourceRange)) {
        obj.insert(QStringLiteral("sourceRange"), QJsonValue((sourceRange).toJson()));
    }
    if (has(Field::Settings)) {
        obj.insert(QStringLiteral("settings"), settings);
    }
    if (invert.has_value()) {
        obj.insert(QStringLiteral("invert"), QJsonValue(*invert));
    }
    if (strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*strength));
    }
    if (featherPx.has_value()) {
        obj.insert(QStringLiteral("featherPx"), QJsonValue(*featherPx));
    }
    if (versions.has_value()) {
        obj.insert(QStringLiteral("versions"), [&]() { QJsonArray a; for (const auto& el : (*versions)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (status.has_value()) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(*status)));
    }
    if (error.has_value()) {
        obj.insert(QStringLiteral("error"), QJsonValue(*error));
    }
    return obj;
}

TrackBindingOffset TrackBindingOffset::fromJson(const QJsonObject& obj) {
    TrackBindingOffset out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackBindingOffset::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

TrackBinding TrackBinding::fromJson(const QJsonObject& obj) {
    TrackBinding out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("trackId")) {
            if (val.isString()) {
                out.trackId = val.toString();
                out.setOmitted(Field::TrackId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TrackBindingMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offset")) {
            if (val.isObject()) {
                out.offset = Box<TrackBindingOffset>(TrackBindingOffset::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isDouble()) {
                out.scale = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rotationOffset")) {
            if (val.isDouble()) {
                out.rotationOffset = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("smoothing")) {
            if (val.isDouble()) {
                out.smoothing = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TrackBinding::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TrackId)) {
        obj.insert(QStringLiteral("trackId"), QJsonValue(trackId));
    }
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    if (offset.has_value()) {
        obj.insert(QStringLiteral("offset"), QJsonValue(((offset->get())).toJson()));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(*scale));
    }
    if (rotationOffset.has_value()) {
        obj.insert(QStringLiteral("rotationOffset"), QJsonValue(*rotationOffset));
    }
    if (smoothing.has_value()) {
        obj.insert(QStringLiteral("smoothing"), QJsonValue(*smoothing));
    }
    return obj;
}

ReframeSample ReframeSample::fromJson(const QJsonObject& obj) {
    ReframeSample out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sourceMs")) {
            if (val.isDouble()) {
                out.sourceMs = val.toDouble();
                out.setOmitted(Field::SourceMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if (val.isDouble()) {
                out.width = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            if (val.isDouble()) {
                out.height = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("confidence")) {
            if (val.isDouble()) {
                out.confidence = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ReframeSample::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SourceMs)) {
        obj.insert(QStringLiteral("sourceMs"), QJsonValue(sourceMs));
    }
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), QJsonValue(*width));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), QJsonValue(*height));
    }
    if (confidence.has_value()) {
        obj.insert(QStringLiteral("confidence"), QJsonValue(*confidence));
    }
    return obj;
}

ReframeKeyframe ReframeKeyframe::fromJson(const QJsonObject& obj) {
    ReframeKeyframe out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sourceMs")) {
            if (val.isDouble()) {
                out.sourceMs = val.toDouble();
                out.setOmitted(Field::SourceMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("zoom")) {
            if (val.isDouble()) {
                out.zoom = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ReframeKeyframe::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SourceMs)) {
        obj.insert(QStringLiteral("sourceMs"), QJsonValue(sourceMs));
    }
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    if (zoom.has_value()) {
        obj.insert(QStringLiteral("zoom"), QJsonValue(*zoom));
    }
    return obj;
}

ClipReframe ClipReframe::fromJson(const QJsonObject& obj) {
    ClipReframe out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipReframeMode(val.toString())) {
                    out.mode = *parsed;
                    out.setOmitted(Field::Mode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trackId")) {
            if (val.isString()) {
                out.trackId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("safeMargin")) {
            if (val.isDouble()) {
                out.safeMargin = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("smoothing")) {
            if (val.isDouble()) {
                out.smoothing = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("samples")) {
            if (val.isArray()) {
                out.samples = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ReframeSample>{}; std::vector<ReframeSample> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ReframeSample::fromJson(el.toObject())); } return List<ReframeSample>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyframes")) {
            if (val.isArray()) {
                out.keyframes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ReframeKeyframe>{}; std::vector<ReframeKeyframe> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ReframeKeyframe::fromJson(el.toObject())); } return List<ReframeKeyframe>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceAssetId")) {
            if (val.isString()) {
                out.sourceAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceWidth")) {
            if (val.isDouble()) {
                out.sourceWidth = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceHeight")) {
            if (val.isDouble()) {
                out.sourceHeight = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipReframe::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Mode)) {
        obj.insert(QStringLiteral("mode"), QJsonValue(toJsonString(mode)));
    }
    if (trackId.has_value()) {
        obj.insert(QStringLiteral("trackId"), QJsonValue(*trackId));
    }
    if (safeMargin.has_value()) {
        obj.insert(QStringLiteral("safeMargin"), QJsonValue(*safeMargin));
    }
    if (smoothing.has_value()) {
        obj.insert(QStringLiteral("smoothing"), QJsonValue(*smoothing));
    }
    if (samples.has_value()) {
        obj.insert(QStringLiteral("samples"), [&]() { QJsonArray a; for (const auto& el : (*samples)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (keyframes.has_value()) {
        obj.insert(QStringLiteral("keyframes"), [&]() { QJsonArray a; for (const auto& el : (*keyframes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (sourceAssetId.has_value()) {
        obj.insert(QStringLiteral("sourceAssetId"), QJsonValue(*sourceAssetId));
    }
    if (sourceWidth.has_value()) {
        obj.insert(QStringLiteral("sourceWidth"), QJsonValue(*sourceWidth));
    }
    if (sourceHeight.has_value()) {
        obj.insert(QStringLiteral("sourceHeight"), QJsonValue(*sourceHeight));
    }
    return obj;
}

ClipTimeRemapKeyframesItem ClipTimeRemapKeyframesItem::fromJson(const QJsonObject& obj) {
    ClipTimeRemapKeyframesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("t")) {
            if (val.isDouble()) {
                out.t = val.toDouble();
                out.setOmitted(Field::T, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceMs")) {
            if (val.isDouble()) {
                out.sourceMs = val.toDouble();
                out.setOmitted(Field::SourceMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("easing")) {
            if (val.isString()) {
                out.easing = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTimeRemapKeyframesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::T)) {
        obj.insert(QStringLiteral("t"), QJsonValue(t));
    }
    if (has(Field::SourceMs)) {
        obj.insert(QStringLiteral("sourceMs"), QJsonValue(sourceMs));
    }
    if (easing.has_value()) {
        obj.insert(QStringLiteral("easing"), QJsonValue(*easing));
    }
    return obj;
}

ClipTimeRemap ClipTimeRemap::fromJson(const QJsonObject& obj) {
    ClipTimeRemap out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("keyframes")) {
            if (val.isArray()) {
                out.keyframes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipTimeRemapKeyframesItem>{}; std::vector<ClipTimeRemapKeyframesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipTimeRemapKeyframesItem::fromJson(el.toObject())); } return List<ClipTimeRemapKeyframesItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Keyframes, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipTimeRemap::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Keyframes)) {
        obj.insert(QStringLiteral("keyframes"), [&]() { QJsonArray a; for (const auto& el : (keyframes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

TimelineClipCompositionParamsValue fromJson_TimelineClipCompositionParamsValue(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if (val.isString()) { return val.toString(); }
    if (val.isBool()) { return val.toBool(); }
    return val;
}

QJsonValue toJson_TimelineClipCompositionParamsValue(const TimelineClipCompositionParamsValue& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, bool>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

MidiExpressionPoint MidiExpressionPoint::fromJson(const QJsonObject& obj) {
    MidiExpressionPoint out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("tick")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.tick = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Tick, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if (val.isDouble()) {
                out.value = val.toDouble();
                out.setOmitted(Field::Value, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiExpressionPoint::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Tick)) {
        obj.insert(QStringLiteral("tick"), QJsonValue(static_cast<qint64>(tick)));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), QJsonValue(value));
    }
    return obj;
}

MidiNoteExpression MidiNoteExpression::fromJson(const QJsonObject& obj) {
    MidiNoteExpression out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("pitch")) {
            if (val.isArray()) {
                out.pitch = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiExpressionPoint>{}; std::vector<MidiExpressionPoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiExpressionPoint::fromJson(el.toObject())); } return List<MidiExpressionPoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("volume")) {
            if (val.isArray()) {
                out.volume = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiExpressionPoint>{}; std::vector<MidiExpressionPoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiExpressionPoint::fromJson(el.toObject())); } return List<MidiExpressionPoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pan")) {
            if (val.isArray()) {
                out.pan = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiExpressionPoint>{}; std::vector<MidiExpressionPoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiExpressionPoint::fromJson(el.toObject())); } return List<MidiExpressionPoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("brightness")) {
            if (val.isArray()) {
                out.brightness = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiExpressionPoint>{}; std::vector<MidiExpressionPoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiExpressionPoint::fromJson(el.toObject())); } return List<MidiExpressionPoint>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiNoteExpression::toJson() const {
    QJsonObject obj = extras;
    if (pitch.has_value()) {
        obj.insert(QStringLiteral("pitch"), [&]() { QJsonArray a; for (const auto& el : (*pitch)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (volume.has_value()) {
        obj.insert(QStringLiteral("volume"), [&]() { QJsonArray a; for (const auto& el : (*volume)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (pan.has_value()) {
        obj.insert(QStringLiteral("pan"), [&]() { QJsonArray a; for (const auto& el : (*pan)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (brightness.has_value()) {
        obj.insert(QStringLiteral("brightness"), [&]() { QJsonArray a; for (const auto& el : (*brightness)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

const MidiNoteCold& MidiNoteCold::empty() {
    // Immutable after its first use; no code writes it.
    static const MidiNoteCold value{};
    return value;
}

MidiNote MidiNote::fromJson(const QJsonObject& obj) {
    MidiNote out;
    out.omittedFields_.set();
    MidiNoteCold cold;
    bool coldTouched = false;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitch")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.pitch = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Pitch, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocity")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.velocity = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Velocity, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("startTick")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.startTick = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::StartTick, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationTick")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.durationTick = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::DurationTick, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("muted")) {
            coldTouched = true;
            if (val.isBool()) {
                cold.muted = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("channel")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.channel = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("releaseVelocity")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.releaseVelocity = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("expression")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.expression = Box<MidiNoteExpression>(MidiNoteExpression::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    if (coldTouched) { out.cold_.assign(std::move(cold)); }
    return out;
}

QJsonObject MidiNote::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Pitch)) {
        obj.insert(QStringLiteral("pitch"), QJsonValue(static_cast<qint64>(pitch)));
    }
    if (has(Field::Velocity)) {
        obj.insert(QStringLiteral("velocity"), QJsonValue(static_cast<qint64>(velocity)));
    }
    if (has(Field::StartTick)) {
        obj.insert(QStringLiteral("startTick"), QJsonValue(static_cast<qint64>(startTick)));
    }
    if (has(Field::DurationTick)) {
        obj.insert(QStringLiteral("durationTick"), QJsonValue(static_cast<qint64>(durationTick)));
    }
    if (cold_.get().muted.has_value()) {
        obj.insert(QStringLiteral("muted"), QJsonValue(*cold_.get().muted));
    }
    if (cold_.get().channel.has_value()) {
        obj.insert(QStringLiteral("channel"), QJsonValue(static_cast<qint64>(*cold_.get().channel)));
    }
    if (cold_.get().releaseVelocity.has_value()) {
        obj.insert(QStringLiteral("releaseVelocity"), QJsonValue(static_cast<qint64>(*cold_.get().releaseVelocity)));
    }
    if (cold_.get().expression.has_value()) {
        obj.insert(QStringLiteral("expression"), QJsonValue(((cold_.get().expression->get())).toJson()));
    }
    return obj;
}

MidiControllerPoint MidiControllerPoint::fromJson(const QJsonObject& obj) {
    MidiControllerPoint out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tick")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.tick = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Tick, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.value = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Value, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiControllerPoint::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Tick)) {
        obj.insert(QStringLiteral("tick"), QJsonValue(static_cast<qint64>(tick)));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), QJsonValue(static_cast<qint64>(value)));
    }
    return obj;
}

MidiControllerLane MidiControllerLane::fromJson(const QJsonObject& obj) {
    MidiControllerLane out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiControllerKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cc")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.cc = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pitch")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.pitch = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("channel")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.channel = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("interpolation")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MidiControllerLaneInterpolation(val.toString())) {
                    out.interpolation = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("points")) {
            if (val.isArray()) {
                out.points = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiControllerPoint>{}; std::vector<MidiControllerPoint> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiControllerPoint::fromJson(el.toObject())); } return List<MidiControllerPoint>(v.begin(), v.end()); }();
                out.setOmitted(Field::Points, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MidiControllerLane::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (cc.has_value()) {
        obj.insert(QStringLiteral("cc"), QJsonValue(static_cast<qint64>(*cc)));
    }
    if (pitch.has_value()) {
        obj.insert(QStringLiteral("pitch"), QJsonValue(static_cast<qint64>(*pitch)));
    }
    if (channel.has_value()) {
        obj.insert(QStringLiteral("channel"), QJsonValue(static_cast<qint64>(*channel)));
    }
    if (interpolation.has_value()) {
        obj.insert(QStringLiteral("interpolation"), QJsonValue(toJsonString(*interpolation)));
    }
    if (has(Field::Points)) {
        obj.insert(QStringLiteral("points"), [&]() { QJsonArray a; for (const auto& el : (points)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ClipHarmony ClipHarmony::fromJson(const QJsonObject& obj) {
    ClipHarmony out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("style")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyStyle(val.toString())) {
                    out.style = *parsed;
                    out.setOmitted(Field::Style, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("input")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyInput(val.toString())) {
                    out.input = *parsed;
                    out.setOmitted(Field::Input, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("chordTrackId")) {
            if (val.isString()) {
                out.chordTrackId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("octave")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.octave = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("order")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyOrder(val.toString())) {
                    out.order = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rate")) {
            if (val.isDouble()) {
                out.rate = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("octaves")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.octaves = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("gate")) {
            if (val.isDouble()) {
                out.gate = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hits")) {
            if (val.isArray()) {
                out.hits = [&]() { std::vector<bool> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toBool()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("accents")) {
            if (val.isArray()) {
                out.accents = [&]() { std::vector<bool> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toBool()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.seed = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("comp")) {
            if (val.isArray()) {
                out.comp = [&]() { std::vector<int64_t> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(static_cast<int64_t>(el.toInteger())); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ties")) {
            if (val.isArray()) {
                out.ties = [&]() { std::vector<bool> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toBool()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strumMs")) {
            if (val.isDouble()) {
                out.strumMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strumDirection")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyStrumDirection(val.toString())) {
                    out.strumDirection = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voicing")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyVoicing(val.toString())) {
                    out.voicing = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scale")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyScale(val.toString())) {
                    out.scale = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scaleType")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipHarmonyScaleType(val.toString())) {
                    out.scaleType = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scaleKey")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.scaleKey = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ClipHarmony::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Style)) {
        obj.insert(QStringLiteral("style"), QJsonValue(toJsonString(style)));
    }
    if (has(Field::Input)) {
        obj.insert(QStringLiteral("input"), QJsonValue(toJsonString(input)));
    }
    if (chordTrackId.has_value()) {
        obj.insert(QStringLiteral("chordTrackId"), QJsonValue(*chordTrackId));
    }
    if (octave.has_value()) {
        obj.insert(QStringLiteral("octave"), QJsonValue(static_cast<qint64>(*octave)));
    }
    if (order.has_value()) {
        obj.insert(QStringLiteral("order"), QJsonValue(toJsonString(*order)));
    }
    if (rate.has_value()) {
        obj.insert(QStringLiteral("rate"), QJsonValue(*rate));
    }
    if (octaves.has_value()) {
        obj.insert(QStringLiteral("octaves"), QJsonValue(static_cast<qint64>(*octaves)));
    }
    if (gate.has_value()) {
        obj.insert(QStringLiteral("gate"), QJsonValue(*gate));
    }
    if (hits.has_value()) {
        obj.insert(QStringLiteral("hits"), [&]() { QJsonArray a; for (const auto& el : (*hits)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (accents.has_value()) {
        obj.insert(QStringLiteral("accents"), [&]() { QJsonArray a; for (const auto& el : (*accents)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(static_cast<qint64>(*seed)));
    }
    if (comp.has_value()) {
        obj.insert(QStringLiteral("comp"), [&]() { QJsonArray a; for (const auto& el : (*comp)) { a.append(QJsonValue(static_cast<qint64>(el))); } return QJsonValue(a); }());
    }
    if (ties.has_value()) {
        obj.insert(QStringLiteral("ties"), [&]() { QJsonArray a; for (const auto& el : (*ties)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (strumMs.has_value()) {
        obj.insert(QStringLiteral("strumMs"), QJsonValue(*strumMs));
    }
    if (strumDirection.has_value()) {
        obj.insert(QStringLiteral("strumDirection"), QJsonValue(toJsonString(*strumDirection)));
    }
    if (voicing.has_value()) {
        obj.insert(QStringLiteral("voicing"), QJsonValue(toJsonString(*voicing)));
    }
    if (scale.has_value()) {
        obj.insert(QStringLiteral("scale"), QJsonValue(toJsonString(*scale)));
    }
    if (scaleType.has_value()) {
        obj.insert(QStringLiteral("scaleType"), QJsonValue(toJsonString(*scaleType)));
    }
    if (scaleKey.has_value()) {
        obj.insert(QStringLiteral("scaleKey"), QJsonValue(static_cast<qint64>(*scaleKey)));
    }
    return obj;
}

TimelineClipPatternRowCyclesValue TimelineClipPatternRowCyclesValue::fromJson(const QJsonObject& obj) {
    TimelineClipPatternRowCyclesValue out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("cycleOffset")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.cycleOffset = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::CycleOffset, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lastCycle")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.lastCycle = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("wanderPos")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.wanderPos = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineClipPatternRowCyclesValue::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::CycleOffset)) {
        obj.insert(QStringLiteral("cycleOffset"), QJsonValue(static_cast<qint64>(cycleOffset)));
    }
    if (lastCycle.has_value()) {
        obj.insert(QStringLiteral("lastCycle"), QJsonValue(static_cast<qint64>(*lastCycle)));
    }
    if (wanderPos.has_value()) {
        obj.insert(QStringLiteral("wanderPos"), QJsonValue(static_cast<qint64>(*wanderPos)));
    }
    return obj;
}

const TimelineClipCold& TimelineClipCold::empty() {
    // Immutable after its first use; no code writes it.
    static const TimelineClipCold value{};
    return value;
}

TimelineClip TimelineClip::fromJson(const QJsonObject& obj) {
    TimelineClip out;
    out.omittedFields_.set();
    TimelineClipCold cold;
    bool coldTouched = false;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trackId")) {
            if (val.isString()) {
                out.trackId = val.toString();
                out.setOmitted(Field::TrackId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            coldTouched = true;
            if (val.isString()) {
                cold.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("startMs")) {
            if (val.isDouble()) {
                out.startMs = val.toDouble();
                out.setOmitted(Field::StartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inPointMs")) {
            if (val.isDouble()) {
                out.inPointMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outPointMs")) {
            if (val.isDouble()) {
                out.outPointMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("loopLengthMs")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.loopLengthMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("transpose")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.transpose = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("velocityOffset")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.velocityOffset = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("quantize")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.quantize = Box<TimelineClipQuantize>(TimelineClipQuantize::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mediaType")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipMediaType(val.toString())) {
                    out.mediaType = *parsed;
                    out.setOmitted(Field::MediaType, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceType")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipSourceType(val.toString())) {
                    out.sourceType = *parsed;
                    out.setOmitted(Field::SourceType, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bindingKind")) {
            coldTouched = true;
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipBindingKind(val.toString())) {
                    cold.bindingKind = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflowId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.workflowId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("selectedOutputNodeId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.selectedOutputNodeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("paramOverrides")) {
            coldTouched = true;
            cold.paramOverrides = val;
        }
        else if (key == QStringLiteral("prompt")) {
            coldTouched = true;
            if (val.isString()) {
                cold.prompt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("negativePrompt")) {
            coldTouched = true;
            if (val.isString()) {
                cold.negativePrompt = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            coldTouched = true;
            if (val.isString()) {
                cold.provider = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            coldTouched = true;
            if (val.isString()) {
                cold.model = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            coldTouched = true;
            if (val.isString()) {
                cold.voice = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceClipId")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.sourceClipId = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    cold.sourceClipId = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("linkId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.linkId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.width = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.height = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aspectRatio")) {
            coldTouched = true;
            if (val.isString()) {
                cold.aspectRatio = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resolution")) {
            coldTouched = true;
            if (val.isString()) {
                cold.resolution = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("referenceImageIds")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.referenceImageIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("referenceEntityIds")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.referenceEntityIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("strength")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.strength = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("numInferenceSteps")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.numInferenceSteps = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("seed")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.seed = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dependencyHash")) {
            coldTouched = true;
            if (val.isString()) {
                cold.dependencyHash = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("lastGeneratedHash")) {
            coldTouched = true;
            if (val.isString()) {
                cold.lastGeneratedHash = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("currentAssetId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.currentAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("activeTakeId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.activeTakeId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("thumbnailAssetId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.thumbnailAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("waveformAssetId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.waveformAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardBoardId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.storyboardBoardId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardShotId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.storyboardShotId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardElementId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.storyboardElementId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardElementRole")) {
            coldTouched = true;
            if (val.isString()) {
                cold.storyboardElementRole = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardMaterializationBaseline")) {
            coldTouched = true;
            if (val.isString()) {
                cold.storyboardMaterializationBaseline = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scriptId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.scriptId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scriptLineId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.scriptLineId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beatId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.beatId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipStatus(val.toString())) {
                    out.status = *parsed;
                    out.setOmitted(Field::Status, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("locked")) {
            if (val.isBool()) {
                out.locked = val.toBool();
                out.setOmitted(Field::Locked, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("muted")) {
            coldTouched = true;
            if (val.isBool()) {
                cold.muted = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hidden")) {
            coldTouched = true;
            if (val.isBool()) {
                cold.hidden = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("versions")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.versions = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipVersion>{}; std::vector<ClipVersion> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipVersion::fromJson(el.toObject())); } return List<ClipVersion>(v.begin(), v.end()); }();
                out.setOmitted(Field::Versions, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("opacity")) {
            if (val.isDouble()) {
                out.opacity = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("blendMode")) {
            coldTouched = true;
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineClipBlendMode(val.toString())) {
                    cold.blendMode = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speedMultiplier")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.speedMultiplier = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speedBaked")) {
            coldTouched = true;
            if (val.isBool()) {
                cold.speedBaked = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("volumeDb")) {
            if (val.isDouble()) {
                out.volumeDb = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fadeInMs")) {
            if (val.isDouble()) {
                out.fadeInMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fadeOutMs")) {
            if (val.isDouble()) {
                out.fadeOutMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fadeInShape")) {
            coldTouched = true;
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipFadeShapeEnum(val.toString())) {
                    cold.fadeInShape = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fadeOutShape")) {
            coldTouched = true;
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipFadeShapeEnum(val.toString())) {
                    cold.fadeOutShape = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("audioEffects")) {
            if (val.isArray()) {
                out.audioEffects = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipAudioEffect>{}; std::vector<ClipAudioEffect> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_ClipAudioEffect(el)); } return List<ClipAudioEffect>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("audioRole")) {
            coldTouched = true;
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ClipAudioRole(val.toString())) {
                    cold.audioRole = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bypassedFixedEffects")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.bypassedFixedEffects = Box<ClipBypassedFixedEffects>(ClipBypassedFixedEffects::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("transform")) {
            if (val.isObject()) {
                out.transform = Box<ClipTransform>(ClipTransform::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("layout")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.layout = Box<ClipLayout>(ClipLayout::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("flexItem")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.flexItem = Box<ClipFlexItem>(ClipFlexItem::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("repeater")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.repeater = Box<ClipRepeater>(ClipRepeater::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("motionBlur")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.motionBlur = Box<TimelineClipMotionBlur>(TimelineClipMotionBlur::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("steppedTime")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.steppedTime = Box<TimelineClipSteppedTime>(TimelineClipSteppedTime::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("temporalEcho")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.temporalEcho = Box<TimelineClipTemporalEcho>(TimelineClipTemporalEcho::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("borderRadius")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.borderRadius = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("crop")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.crop = Box<ClipCrop>(ClipCrop::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("effects")) {
            if (val.isArray()) {
                out.effects = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipEffect>{}; std::vector<ClipEffect> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_ClipEffect(el)); } return List<ClipEffect>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("transitionIn")) {
            coldTouched = true;
            cold.transitionIn = Box<ClipTransition>(fromJson_ClipTransition(val));
        }
        else if (key == QStringLiteral("textStyle")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.textStyle = Box<ClipTextStyle>(ClipTextStyle::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("shapeStyle")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.shapeStyle = Box<ClipShapeStyle>(ClipShapeStyle::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model3dStyle")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.model3dStyle = Box<ClipModel3DStyle>(ClipModel3DStyle::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("caption")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.caption = Box<ClipCaption>(ClipCaption::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speaker")) {
            coldTouched = true;
            if (val.isString()) {
                cold.speaker = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("paragraphId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.paragraphId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("labelColor")) {
            coldTouched = true;
            if (val.isString()) {
                cold.labelColor = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("animations")) {
            if (val.isArray()) {
                out.animations = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipAnimation>{}; std::vector<ClipAnimation> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipAnimation::fromJson(el.toObject())); } return List<ClipAnimation>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("paramCurves")) {
            if (val.isArray()) {
                out.paramCurves = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationPropertyCurve>{}; std::vector<AnimationPropertyCurve> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationPropertyCurve::fromJson(el.toObject())); } return List<AnimationPropertyCurve>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("animationLinks")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.animationLinks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineClipAnimationLinksItem>{}; std::vector<TimelineClipAnimationLinksItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_TimelineClipAnimationLinksItem(el)); } return List<TimelineClipAnimationLinksItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parentId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.parentId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceScene")) {
            coldTouched = true;
            if (val.isString()) {
                cold.sourceScene = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("mask")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.mask = Box<ClipMask>(ClipMask::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("matte")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.matte = Box<ClipMatte>(ClipMatte::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("generatedMatte")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.generatedMatte = Box<ClipGeneratedMatte>(ClipGeneratedMatte::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trackBinding")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.trackBinding = Box<TrackBinding>(TrackBinding::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reframe")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.reframe = Box<ClipReframe>(ClipReframe::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timeRemap")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.timeRemap = Box<ClipTimeRemap>(ClipTimeRemap::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("compositionId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.compositionId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("compositionParams")) {
            coldTouched = true;
            cold.compositionParams = val;
        }
        else if (key == QStringLiteral("notes")) {
            if (val.isArray()) {
                out.notes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiNote>{}; std::vector<MidiNote> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiNote::fromJson(el.toObject())); } return List<MidiNote>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("controllers")) {
            if (val.isArray()) {
                out.controllers = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiControllerLane>{}; std::vector<MidiControllerLane> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiControllerLane::fromJson(el.toObject())); } return List<MidiControllerLane>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("harmony")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.harmony = Box<ClipHarmony>(ClipHarmony::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pattern")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.pattern = Box<StepPattern>(StepPattern::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("patternPhaseTicks")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.patternPhaseTicks = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("patternRowCycles")) {
            coldTouched = true;
            cold.patternRowCycles = val;
        }
        else {
            out.extras.insert(key, val);
        }
    }
    if (coldTouched) { out.cold_.assign(std::move(cold)); }
    return out;
}

QJsonObject TimelineClip::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::TrackId)) {
        obj.insert(QStringLiteral("trackId"), QJsonValue(trackId));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(cold_.get().name));
    }
    if (has(Field::StartMs)) {
        obj.insert(QStringLiteral("startMs"), QJsonValue(startMs));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(durationMs));
    }
    if (inPointMs.has_value()) {
        obj.insert(QStringLiteral("inPointMs"), QJsonValue(*inPointMs));
    }
    if (outPointMs.has_value()) {
        obj.insert(QStringLiteral("outPointMs"), QJsonValue(*outPointMs));
    }
    if (cold_.get().loopLengthMs.has_value()) {
        obj.insert(QStringLiteral("loopLengthMs"), QJsonValue(*cold_.get().loopLengthMs));
    }
    if (cold_.get().transpose.has_value()) {
        obj.insert(QStringLiteral("transpose"), QJsonValue(static_cast<qint64>(*cold_.get().transpose)));
    }
    if (cold_.get().velocityOffset.has_value()) {
        obj.insert(QStringLiteral("velocityOffset"), QJsonValue(static_cast<qint64>(*cold_.get().velocityOffset)));
    }
    if (cold_.get().quantize.has_value()) {
        obj.insert(QStringLiteral("quantize"), QJsonValue(((cold_.get().quantize->get())).toJson()));
    }
    if (has(Field::MediaType)) {
        obj.insert(QStringLiteral("mediaType"), QJsonValue(toJsonString(mediaType)));
    }
    if (has(Field::SourceType)) {
        obj.insert(QStringLiteral("sourceType"), QJsonValue(toJsonString(sourceType)));
    }
    if (cold_.get().bindingKind.has_value()) {
        obj.insert(QStringLiteral("bindingKind"), QJsonValue(toJsonString(*cold_.get().bindingKind)));
    }
    if (cold_.get().workflowId.has_value()) {
        obj.insert(QStringLiteral("workflowId"), QJsonValue(*cold_.get().workflowId));
    }
    if (cold_.get().selectedOutputNodeId.has_value()) {
        obj.insert(QStringLiteral("selectedOutputNodeId"), QJsonValue(*cold_.get().selectedOutputNodeId));
    }
    if (cold_.get().paramOverrides.has_value()) {
        obj.insert(QStringLiteral("paramOverrides"), *cold_.get().paramOverrides);
    }
    if (cold_.get().prompt.has_value()) {
        obj.insert(QStringLiteral("prompt"), QJsonValue(*cold_.get().prompt));
    }
    if (cold_.get().negativePrompt.has_value()) {
        obj.insert(QStringLiteral("negativePrompt"), QJsonValue(*cold_.get().negativePrompt));
    }
    if (cold_.get().provider.has_value()) {
        obj.insert(QStringLiteral("provider"), QJsonValue(*cold_.get().provider));
    }
    if (cold_.get().model.has_value()) {
        obj.insert(QStringLiteral("model"), QJsonValue(*cold_.get().model));
    }
    if (cold_.get().voice.has_value()) {
        obj.insert(QStringLiteral("voice"), QJsonValue(*cold_.get().voice));
    }
    if (cold_.get().sourceClipId.has_value()) {
        if (cold_.get().sourceClipId->value.has_value()) {
            obj.insert(QStringLiteral("sourceClipId"), QJsonValue(*cold_.get().sourceClipId->value));
        } else {
            obj.insert(QStringLiteral("sourceClipId"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().linkId.has_value()) {
        obj.insert(QStringLiteral("linkId"), QJsonValue(*cold_.get().linkId));
    }
    if (cold_.get().width.has_value()) {
        obj.insert(QStringLiteral("width"), QJsonValue(*cold_.get().width));
    }
    if (cold_.get().height.has_value()) {
        obj.insert(QStringLiteral("height"), QJsonValue(*cold_.get().height));
    }
    if (cold_.get().aspectRatio.has_value()) {
        obj.insert(QStringLiteral("aspectRatio"), QJsonValue(*cold_.get().aspectRatio));
    }
    if (cold_.get().resolution.has_value()) {
        obj.insert(QStringLiteral("resolution"), QJsonValue(*cold_.get().resolution));
    }
    if (cold_.get().referenceImageIds.has_value()) {
        obj.insert(QStringLiteral("referenceImageIds"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().referenceImageIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (cold_.get().referenceEntityIds.has_value()) {
        obj.insert(QStringLiteral("referenceEntityIds"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().referenceEntityIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (cold_.get().strength.has_value()) {
        obj.insert(QStringLiteral("strength"), QJsonValue(*cold_.get().strength));
    }
    if (cold_.get().numInferenceSteps.has_value()) {
        obj.insert(QStringLiteral("numInferenceSteps"), QJsonValue(*cold_.get().numInferenceSteps));
    }
    if (cold_.get().seed.has_value()) {
        obj.insert(QStringLiteral("seed"), QJsonValue(*cold_.get().seed));
    }
    if (cold_.get().dependencyHash.has_value()) {
        obj.insert(QStringLiteral("dependencyHash"), QJsonValue(*cold_.get().dependencyHash));
    }
    if (cold_.get().lastGeneratedHash.has_value()) {
        obj.insert(QStringLiteral("lastGeneratedHash"), QJsonValue(*cold_.get().lastGeneratedHash));
    }
    if (cold_.get().currentAssetId.has_value()) {
        obj.insert(QStringLiteral("currentAssetId"), QJsonValue(*cold_.get().currentAssetId));
    }
    if (cold_.get().activeTakeId.has_value()) {
        obj.insert(QStringLiteral("activeTakeId"), QJsonValue(*cold_.get().activeTakeId));
    }
    if (cold_.get().thumbnailAssetId.has_value()) {
        obj.insert(QStringLiteral("thumbnailAssetId"), QJsonValue(*cold_.get().thumbnailAssetId));
    }
    if (cold_.get().waveformAssetId.has_value()) {
        obj.insert(QStringLiteral("waveformAssetId"), QJsonValue(*cold_.get().waveformAssetId));
    }
    if (cold_.get().storyboardBoardId.has_value()) {
        obj.insert(QStringLiteral("storyboardBoardId"), QJsonValue(*cold_.get().storyboardBoardId));
    }
    if (cold_.get().storyboardShotId.has_value()) {
        obj.insert(QStringLiteral("storyboardShotId"), QJsonValue(*cold_.get().storyboardShotId));
    }
    if (cold_.get().storyboardElementId.has_value()) {
        obj.insert(QStringLiteral("storyboardElementId"), QJsonValue(*cold_.get().storyboardElementId));
    }
    if (cold_.get().storyboardElementRole.has_value()) {
        obj.insert(QStringLiteral("storyboardElementRole"), QJsonValue(*cold_.get().storyboardElementRole));
    }
    if (cold_.get().storyboardMaterializationBaseline.has_value()) {
        obj.insert(QStringLiteral("storyboardMaterializationBaseline"), QJsonValue(*cold_.get().storyboardMaterializationBaseline));
    }
    if (cold_.get().scriptId.has_value()) {
        obj.insert(QStringLiteral("scriptId"), QJsonValue(*cold_.get().scriptId));
    }
    if (cold_.get().scriptLineId.has_value()) {
        obj.insert(QStringLiteral("scriptLineId"), QJsonValue(*cold_.get().scriptLineId));
    }
    if (cold_.get().beatId.has_value()) {
        obj.insert(QStringLiteral("beatId"), QJsonValue(*cold_.get().beatId));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(status)));
    }
    if (has(Field::Locked)) {
        obj.insert(QStringLiteral("locked"), QJsonValue(locked));
    }
    if (cold_.get().muted.has_value()) {
        obj.insert(QStringLiteral("muted"), QJsonValue(*cold_.get().muted));
    }
    if (cold_.get().hidden.has_value()) {
        obj.insert(QStringLiteral("hidden"), QJsonValue(*cold_.get().hidden));
    }
    if (has(Field::Versions)) {
        obj.insert(QStringLiteral("versions"), [&]() { QJsonArray a; for (const auto& el : (cold_.get().versions)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (opacity.has_value()) {
        obj.insert(QStringLiteral("opacity"), QJsonValue(*opacity));
    }
    if (cold_.get().blendMode.has_value()) {
        obj.insert(QStringLiteral("blendMode"), QJsonValue(toJsonString(*cold_.get().blendMode)));
    }
    if (cold_.get().speedMultiplier.has_value()) {
        obj.insert(QStringLiteral("speedMultiplier"), QJsonValue(*cold_.get().speedMultiplier));
    }
    if (cold_.get().speedBaked.has_value()) {
        obj.insert(QStringLiteral("speedBaked"), QJsonValue(*cold_.get().speedBaked));
    }
    if (volumeDb.has_value()) {
        obj.insert(QStringLiteral("volumeDb"), QJsonValue(*volumeDb));
    }
    if (fadeInMs.has_value()) {
        obj.insert(QStringLiteral("fadeInMs"), QJsonValue(*fadeInMs));
    }
    if (fadeOutMs.has_value()) {
        obj.insert(QStringLiteral("fadeOutMs"), QJsonValue(*fadeOutMs));
    }
    if (cold_.get().fadeInShape.has_value()) {
        obj.insert(QStringLiteral("fadeInShape"), QJsonValue(toJsonString(*cold_.get().fadeInShape)));
    }
    if (cold_.get().fadeOutShape.has_value()) {
        obj.insert(QStringLiteral("fadeOutShape"), QJsonValue(toJsonString(*cold_.get().fadeOutShape)));
    }
    if (audioEffects.has_value()) {
        obj.insert(QStringLiteral("audioEffects"), [&]() { QJsonArray a; for (const auto& el : (*audioEffects)) { a.append(toJson_ClipAudioEffect(el)); } return QJsonValue(a); }());
    }
    if (cold_.get().audioRole.has_value()) {
        obj.insert(QStringLiteral("audioRole"), QJsonValue(toJsonString(*cold_.get().audioRole)));
    }
    if (cold_.get().bypassedFixedEffects.has_value()) {
        obj.insert(QStringLiteral("bypassedFixedEffects"), QJsonValue(((cold_.get().bypassedFixedEffects->get())).toJson()));
    }
    if (transform.has_value()) {
        obj.insert(QStringLiteral("transform"), QJsonValue(((transform->get())).toJson()));
    }
    if (cold_.get().layout.has_value()) {
        obj.insert(QStringLiteral("layout"), QJsonValue(((cold_.get().layout->get())).toJson()));
    }
    if (cold_.get().flexItem.has_value()) {
        obj.insert(QStringLiteral("flexItem"), QJsonValue(((cold_.get().flexItem->get())).toJson()));
    }
    if (cold_.get().repeater.has_value()) {
        obj.insert(QStringLiteral("repeater"), QJsonValue(((cold_.get().repeater->get())).toJson()));
    }
    if (cold_.get().motionBlur.has_value()) {
        obj.insert(QStringLiteral("motionBlur"), QJsonValue(((cold_.get().motionBlur->get())).toJson()));
    }
    if (cold_.get().steppedTime.has_value()) {
        obj.insert(QStringLiteral("steppedTime"), QJsonValue(((cold_.get().steppedTime->get())).toJson()));
    }
    if (cold_.get().temporalEcho.has_value()) {
        obj.insert(QStringLiteral("temporalEcho"), QJsonValue(((cold_.get().temporalEcho->get())).toJson()));
    }
    if (cold_.get().borderRadius.has_value()) {
        obj.insert(QStringLiteral("borderRadius"), QJsonValue(*cold_.get().borderRadius));
    }
    if (cold_.get().crop.has_value()) {
        obj.insert(QStringLiteral("crop"), QJsonValue(((cold_.get().crop->get())).toJson()));
    }
    if (effects.has_value()) {
        obj.insert(QStringLiteral("effects"), [&]() { QJsonArray a; for (const auto& el : (*effects)) { a.append(toJson_ClipEffect(el)); } return QJsonValue(a); }());
    }
    if (cold_.get().transitionIn.has_value()) {
        obj.insert(QStringLiteral("transitionIn"), toJson_ClipTransition((cold_.get().transitionIn->get())));
    }
    if (cold_.get().textStyle.has_value()) {
        obj.insert(QStringLiteral("textStyle"), QJsonValue(((cold_.get().textStyle->get())).toJson()));
    }
    if (cold_.get().shapeStyle.has_value()) {
        obj.insert(QStringLiteral("shapeStyle"), QJsonValue(((cold_.get().shapeStyle->get())).toJson()));
    }
    if (cold_.get().model3dStyle.has_value()) {
        obj.insert(QStringLiteral("model3dStyle"), QJsonValue(((cold_.get().model3dStyle->get())).toJson()));
    }
    if (cold_.get().caption.has_value()) {
        obj.insert(QStringLiteral("caption"), QJsonValue(((cold_.get().caption->get())).toJson()));
    }
    if (cold_.get().speaker.has_value()) {
        obj.insert(QStringLiteral("speaker"), QJsonValue(*cold_.get().speaker));
    }
    if (cold_.get().paragraphId.has_value()) {
        obj.insert(QStringLiteral("paragraphId"), QJsonValue(*cold_.get().paragraphId));
    }
    if (cold_.get().labelColor.has_value()) {
        obj.insert(QStringLiteral("labelColor"), QJsonValue(*cold_.get().labelColor));
    }
    if (animations.has_value()) {
        obj.insert(QStringLiteral("animations"), [&]() { QJsonArray a; for (const auto& el : (*animations)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (paramCurves.has_value()) {
        obj.insert(QStringLiteral("paramCurves"), [&]() { QJsonArray a; for (const auto& el : (*paramCurves)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().animationLinks.has_value()) {
        obj.insert(QStringLiteral("animationLinks"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().animationLinks)) { a.append(toJson_TimelineClipAnimationLinksItem(el)); } return QJsonValue(a); }());
    }
    if (cold_.get().parentId.has_value()) {
        obj.insert(QStringLiteral("parentId"), QJsonValue(*cold_.get().parentId));
    }
    if (cold_.get().sourceScene.has_value()) {
        obj.insert(QStringLiteral("sourceScene"), QJsonValue(*cold_.get().sourceScene));
    }
    if (cold_.get().mask.has_value()) {
        obj.insert(QStringLiteral("mask"), QJsonValue(((cold_.get().mask->get())).toJson()));
    }
    if (cold_.get().matte.has_value()) {
        obj.insert(QStringLiteral("matte"), QJsonValue(((cold_.get().matte->get())).toJson()));
    }
    if (cold_.get().generatedMatte.has_value()) {
        obj.insert(QStringLiteral("generatedMatte"), QJsonValue(((cold_.get().generatedMatte->get())).toJson()));
    }
    if (cold_.get().trackBinding.has_value()) {
        obj.insert(QStringLiteral("trackBinding"), QJsonValue(((cold_.get().trackBinding->get())).toJson()));
    }
    if (cold_.get().reframe.has_value()) {
        obj.insert(QStringLiteral("reframe"), QJsonValue(((cold_.get().reframe->get())).toJson()));
    }
    if (cold_.get().timeRemap.has_value()) {
        obj.insert(QStringLiteral("timeRemap"), QJsonValue(((cold_.get().timeRemap->get())).toJson()));
    }
    if (cold_.get().compositionId.has_value()) {
        obj.insert(QStringLiteral("compositionId"), QJsonValue(*cold_.get().compositionId));
    }
    if (cold_.get().compositionParams.has_value()) {
        obj.insert(QStringLiteral("compositionParams"), *cold_.get().compositionParams);
    }
    if (notes.has_value()) {
        obj.insert(QStringLiteral("notes"), [&]() { QJsonArray a; for (const auto& el : (*notes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (controllers.has_value()) {
        obj.insert(QStringLiteral("controllers"), [&]() { QJsonArray a; for (const auto& el : (*controllers)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().harmony.has_value()) {
        obj.insert(QStringLiteral("harmony"), QJsonValue(((cold_.get().harmony->get())).toJson()));
    }
    if (cold_.get().pattern.has_value()) {
        obj.insert(QStringLiteral("pattern"), QJsonValue(((cold_.get().pattern->get())).toJson()));
    }
    if (cold_.get().patternPhaseTicks.has_value()) {
        obj.insert(QStringLiteral("patternPhaseTicks"), QJsonValue(static_cast<qint64>(*cold_.get().patternPhaseTicks)));
    }
    if (cold_.get().patternRowCycles.has_value()) {
        obj.insert(QStringLiteral("patternRowCycles"), *cold_.get().patternRowCycles);
    }
    return obj;
}

void applyPatch(TimelineClip& out, const QJsonObject& patch) {
    using Field = TimelineClip::Field;
    static const TimelineClip defaults_{};
    for (auto it = patch.constBegin(); it != patch.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        out.extras.remove(key);
        if (key == QStringLiteral("id")) {
            out.id = defaults_.id; out.setOmitted(Field::Id);
            if (!val.isNull()) {
                if (val.isString()) {
                    out.id = val.toString();
                    out.setOmitted(Field::Id, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("trackId")) {
            out.trackId = defaults_.trackId; out.setOmitted(Field::TrackId);
            if (!val.isNull()) {
                if (val.isString()) {
                    out.trackId = val.toString();
                    out.setOmitted(Field::TrackId, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("name")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.name = TimelineClipCold::empty().name; out.setOmitted(Field::Name);
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.name = val.toString();
                    out.setOmitted(Field::Name, false);
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("startMs")) {
            out.startMs = defaults_.startMs; out.setOmitted(Field::StartMs);
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.startMs = val.toDouble();
                    out.setOmitted(Field::StartMs, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            out.durationMs = defaults_.durationMs; out.setOmitted(Field::DurationMs);
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.durationMs = val.toDouble();
                    out.setOmitted(Field::DurationMs, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("inPointMs")) {
            out.inPointMs = defaults_.inPointMs;
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.inPointMs = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("outPointMs")) {
            out.outPointMs = defaults_.outPointMs;
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.outPointMs = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("loopLengthMs")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.loopLengthMs = TimelineClipCold::empty().loopLengthMs;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.loopLengthMs = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("transpose")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.transpose = TimelineClipCold::empty().transpose;
                if (val.isNull()) { return; }
                coldTouched = true;
                if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                    cold.transpose = static_cast<int64_t>(val.toInteger());
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("velocityOffset")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.velocityOffset = TimelineClipCold::empty().velocityOffset;
                if (val.isNull()) { return; }
                coldTouched = true;
                if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                    cold.velocityOffset = static_cast<int64_t>(val.toInteger());
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("quantize")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.quantize = TimelineClipCold::empty().quantize;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.quantize = Box<TimelineClipQuantize>(TimelineClipQuantize::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("mediaType")) {
            out.mediaType = defaults_.mediaType; out.setOmitted(Field::MediaType);
            if (!val.isNull()) {
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_TimelineClipMediaType(val.toString())) {
                        out.mediaType = *parsed;
                        out.setOmitted(Field::MediaType, false);
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("sourceType")) {
            out.sourceType = defaults_.sourceType; out.setOmitted(Field::SourceType);
            if (!val.isNull()) {
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_TimelineClipSourceType(val.toString())) {
                        out.sourceType = *parsed;
                        out.setOmitted(Field::SourceType, false);
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("bindingKind")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.bindingKind = TimelineClipCold::empty().bindingKind;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_ClipBindingKind(val.toString())) {
                        cold.bindingKind = *parsed;
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("workflowId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.workflowId = TimelineClipCold::empty().workflowId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.workflowId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("selectedOutputNodeId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.selectedOutputNodeId = TimelineClipCold::empty().selectedOutputNodeId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.selectedOutputNodeId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("paramOverrides")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.paramOverrides = TimelineClipCold::empty().paramOverrides;
                if (val.isNull()) { return; }
                coldTouched = true;
                cold.paramOverrides = val;
            });
        }
        else if (key == QStringLiteral("prompt")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.prompt = TimelineClipCold::empty().prompt;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.prompt = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("negativePrompt")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.negativePrompt = TimelineClipCold::empty().negativePrompt;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.negativePrompt = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("provider")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.provider = TimelineClipCold::empty().provider;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.provider = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("model")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.model = TimelineClipCold::empty().model;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.model = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("voice")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.voice = TimelineClipCold::empty().voice;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.voice = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("sourceClipId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.sourceClipId = TimelineClipCold::empty().sourceClipId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isNull()) {
                    cold.sourceClipId = Nullable<QString>{std::nullopt};
                } else {
                    if (val.isString()) {
                        cold.sourceClipId = Nullable<QString>{val.toString()};
                    } else {
                        out.extras.insert(key, val);
                    }
                }
            });
        }
        else if (key == QStringLiteral("linkId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.linkId = TimelineClipCold::empty().linkId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.linkId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("width")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.width = TimelineClipCold::empty().width;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.width = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("height")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.height = TimelineClipCold::empty().height;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.height = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("aspectRatio")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.aspectRatio = TimelineClipCold::empty().aspectRatio;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.aspectRatio = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("resolution")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.resolution = TimelineClipCold::empty().resolution;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.resolution = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("referenceImageIds")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.referenceImageIds = TimelineClipCold::empty().referenceImageIds;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isArray()) {
                    cold.referenceImageIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("referenceEntityIds")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.referenceEntityIds = TimelineClipCold::empty().referenceEntityIds;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isArray()) {
                    cold.referenceEntityIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("strength")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.strength = TimelineClipCold::empty().strength;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.strength = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("numInferenceSteps")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.numInferenceSteps = TimelineClipCold::empty().numInferenceSteps;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.numInferenceSteps = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("seed")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.seed = TimelineClipCold::empty().seed;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.seed = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("dependencyHash")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.dependencyHash = TimelineClipCold::empty().dependencyHash;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.dependencyHash = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("lastGeneratedHash")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.lastGeneratedHash = TimelineClipCold::empty().lastGeneratedHash;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.lastGeneratedHash = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("currentAssetId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.currentAssetId = TimelineClipCold::empty().currentAssetId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.currentAssetId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("activeTakeId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.activeTakeId = TimelineClipCold::empty().activeTakeId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.activeTakeId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("thumbnailAssetId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.thumbnailAssetId = TimelineClipCold::empty().thumbnailAssetId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.thumbnailAssetId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("waveformAssetId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.waveformAssetId = TimelineClipCold::empty().waveformAssetId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.waveformAssetId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("storyboardBoardId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.storyboardBoardId = TimelineClipCold::empty().storyboardBoardId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.storyboardBoardId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("storyboardShotId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.storyboardShotId = TimelineClipCold::empty().storyboardShotId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.storyboardShotId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("storyboardElementId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.storyboardElementId = TimelineClipCold::empty().storyboardElementId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.storyboardElementId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("storyboardElementRole")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.storyboardElementRole = TimelineClipCold::empty().storyboardElementRole;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.storyboardElementRole = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("storyboardMaterializationBaseline")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.storyboardMaterializationBaseline = TimelineClipCold::empty().storyboardMaterializationBaseline;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.storyboardMaterializationBaseline = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("scriptId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.scriptId = TimelineClipCold::empty().scriptId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.scriptId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("scriptLineId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.scriptLineId = TimelineClipCold::empty().scriptLineId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.scriptLineId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("beatId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.beatId = TimelineClipCold::empty().beatId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.beatId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("status")) {
            out.status = defaults_.status; out.setOmitted(Field::Status);
            if (!val.isNull()) {
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_TimelineClipStatus(val.toString())) {
                        out.status = *parsed;
                        out.setOmitted(Field::Status, false);
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("locked")) {
            out.locked = defaults_.locked; out.setOmitted(Field::Locked);
            if (!val.isNull()) {
                if (val.isBool()) {
                    out.locked = val.toBool();
                    out.setOmitted(Field::Locked, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("muted")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.muted = TimelineClipCold::empty().muted;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isBool()) {
                    cold.muted = val.toBool();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("hidden")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.hidden = TimelineClipCold::empty().hidden;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isBool()) {
                    cold.hidden = val.toBool();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("versions")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.versions = TimelineClipCold::empty().versions; out.setOmitted(Field::Versions);
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isArray()) {
                    cold.versions = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipVersion>{}; std::vector<ClipVersion> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipVersion::fromJson(el.toObject())); } return List<ClipVersion>(v.begin(), v.end()); }();
                    out.setOmitted(Field::Versions, false);
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("opacity")) {
            out.opacity = defaults_.opacity;
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.opacity = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("blendMode")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.blendMode = TimelineClipCold::empty().blendMode;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_TimelineClipBlendMode(val.toString())) {
                        cold.blendMode = *parsed;
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("speedMultiplier")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.speedMultiplier = TimelineClipCold::empty().speedMultiplier;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.speedMultiplier = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("speedBaked")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.speedBaked = TimelineClipCold::empty().speedBaked;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isBool()) {
                    cold.speedBaked = val.toBool();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("volumeDb")) {
            out.volumeDb = defaults_.volumeDb;
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.volumeDb = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("fadeInMs")) {
            out.fadeInMs = defaults_.fadeInMs;
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.fadeInMs = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("fadeOutMs")) {
            out.fadeOutMs = defaults_.fadeOutMs;
            if (!val.isNull()) {
                if (val.isDouble()) {
                    out.fadeOutMs = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("fadeInShape")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.fadeInShape = TimelineClipCold::empty().fadeInShape;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_ClipFadeShapeEnum(val.toString())) {
                        cold.fadeInShape = *parsed;
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("fadeOutShape")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.fadeOutShape = TimelineClipCold::empty().fadeOutShape;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_ClipFadeShapeEnum(val.toString())) {
                        cold.fadeOutShape = *parsed;
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("audioEffects")) {
            out.audioEffects = defaults_.audioEffects;
            if (!val.isNull()) {
                if (val.isArray()) {
                    out.audioEffects = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipAudioEffect>{}; std::vector<ClipAudioEffect> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_ClipAudioEffect(el)); } return List<ClipAudioEffect>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("audioRole")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.audioRole = TimelineClipCold::empty().audioRole;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_ClipAudioRole(val.toString())) {
                        cold.audioRole = *parsed;
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("bypassedFixedEffects")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.bypassedFixedEffects = TimelineClipCold::empty().bypassedFixedEffects;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.bypassedFixedEffects = Box<ClipBypassedFixedEffects>(ClipBypassedFixedEffects::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("transform")) {
            out.transform = defaults_.transform;
            if (!val.isNull()) {
                if (val.isObject()) {
                    out.transform = Box<ClipTransform>(ClipTransform::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("layout")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.layout = TimelineClipCold::empty().layout;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.layout = Box<ClipLayout>(ClipLayout::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("flexItem")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.flexItem = TimelineClipCold::empty().flexItem;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.flexItem = Box<ClipFlexItem>(ClipFlexItem::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("repeater")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.repeater = TimelineClipCold::empty().repeater;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.repeater = Box<ClipRepeater>(ClipRepeater::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("motionBlur")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.motionBlur = TimelineClipCold::empty().motionBlur;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.motionBlur = Box<TimelineClipMotionBlur>(TimelineClipMotionBlur::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("steppedTime")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.steppedTime = TimelineClipCold::empty().steppedTime;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.steppedTime = Box<TimelineClipSteppedTime>(TimelineClipSteppedTime::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("temporalEcho")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.temporalEcho = TimelineClipCold::empty().temporalEcho;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.temporalEcho = Box<TimelineClipTemporalEcho>(TimelineClipTemporalEcho::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("borderRadius")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.borderRadius = TimelineClipCold::empty().borderRadius;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isDouble()) {
                    cold.borderRadius = val.toDouble();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("crop")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.crop = TimelineClipCold::empty().crop;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.crop = Box<ClipCrop>(ClipCrop::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("effects")) {
            out.effects = defaults_.effects;
            if (!val.isNull()) {
                if (val.isArray()) {
                    out.effects = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipEffect>{}; std::vector<ClipEffect> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_ClipEffect(el)); } return List<ClipEffect>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("transitionIn")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.transitionIn = TimelineClipCold::empty().transitionIn;
                if (val.isNull()) { return; }
                coldTouched = true;
                cold.transitionIn = Box<ClipTransition>(fromJson_ClipTransition(val));
            });
        }
        else if (key == QStringLiteral("textStyle")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.textStyle = TimelineClipCold::empty().textStyle;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.textStyle = Box<ClipTextStyle>(ClipTextStyle::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("shapeStyle")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.shapeStyle = TimelineClipCold::empty().shapeStyle;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.shapeStyle = Box<ClipShapeStyle>(ClipShapeStyle::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("model3dStyle")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.model3dStyle = TimelineClipCold::empty().model3dStyle;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.model3dStyle = Box<ClipModel3DStyle>(ClipModel3DStyle::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("caption")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.caption = TimelineClipCold::empty().caption;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.caption = Box<ClipCaption>(ClipCaption::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("speaker")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.speaker = TimelineClipCold::empty().speaker;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.speaker = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("paragraphId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.paragraphId = TimelineClipCold::empty().paragraphId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.paragraphId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("labelColor")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.labelColor = TimelineClipCold::empty().labelColor;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.labelColor = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("animations")) {
            out.animations = defaults_.animations;
            if (!val.isNull()) {
                if (val.isArray()) {
                    out.animations = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ClipAnimation>{}; std::vector<ClipAnimation> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ClipAnimation::fromJson(el.toObject())); } return List<ClipAnimation>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("paramCurves")) {
            out.paramCurves = defaults_.paramCurves;
            if (!val.isNull()) {
                if (val.isArray()) {
                    out.paramCurves = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<AnimationPropertyCurve>{}; std::vector<AnimationPropertyCurve> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(AnimationPropertyCurve::fromJson(el.toObject())); } return List<AnimationPropertyCurve>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("animationLinks")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.animationLinks = TimelineClipCold::empty().animationLinks;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isArray()) {
                    cold.animationLinks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineClipAnimationLinksItem>{}; std::vector<TimelineClipAnimationLinksItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_TimelineClipAnimationLinksItem(el)); } return List<TimelineClipAnimationLinksItem>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("parentId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.parentId = TimelineClipCold::empty().parentId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.parentId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("sourceScene")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.sourceScene = TimelineClipCold::empty().sourceScene;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.sourceScene = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("mask")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.mask = TimelineClipCold::empty().mask;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.mask = Box<ClipMask>(ClipMask::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("matte")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.matte = TimelineClipCold::empty().matte;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.matte = Box<ClipMatte>(ClipMatte::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("generatedMatte")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.generatedMatte = TimelineClipCold::empty().generatedMatte;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.generatedMatte = Box<ClipGeneratedMatte>(ClipGeneratedMatte::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("trackBinding")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.trackBinding = TimelineClipCold::empty().trackBinding;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.trackBinding = Box<TrackBinding>(TrackBinding::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("reframe")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.reframe = TimelineClipCold::empty().reframe;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.reframe = Box<ClipReframe>(ClipReframe::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("timeRemap")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.timeRemap = TimelineClipCold::empty().timeRemap;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.timeRemap = Box<ClipTimeRemap>(ClipTimeRemap::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("compositionId")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.compositionId = TimelineClipCold::empty().compositionId;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isString()) {
                    cold.compositionId = val.toString();
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("compositionParams")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.compositionParams = TimelineClipCold::empty().compositionParams;
                if (val.isNull()) { return; }
                coldTouched = true;
                cold.compositionParams = val;
            });
        }
        else if (key == QStringLiteral("notes")) {
            out.notes = defaults_.notes;
            if (!val.isNull()) {
                if (val.isArray()) {
                    out.notes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiNote>{}; std::vector<MidiNote> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiNote::fromJson(el.toObject())); } return List<MidiNote>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("controllers")) {
            out.controllers = defaults_.controllers;
            if (!val.isNull()) {
                if (val.isArray()) {
                    out.controllers = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MidiControllerLane>{}; std::vector<MidiControllerLane> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MidiControllerLane::fromJson(el.toObject())); } return List<MidiControllerLane>(v.begin(), v.end()); }();
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("harmony")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.harmony = TimelineClipCold::empty().harmony;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.harmony = Box<ClipHarmony>(ClipHarmony::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("pattern")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.pattern = TimelineClipCold::empty().pattern;
                if (val.isNull()) { return; }
                coldTouched = true;
                if (val.isObject()) {
                    cold.pattern = Box<StepPattern>(StepPattern::fromJson(val.toObject()));
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("patternPhaseTicks")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.patternPhaseTicks = TimelineClipCold::empty().patternPhaseTicks;
                if (val.isNull()) { return; }
                coldTouched = true;
                if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                    cold.patternPhaseTicks = static_cast<int64_t>(val.toInteger());
                } else {
                    out.extras.insert(key, val);
                }
            });
        }
        else if (key == QStringLiteral("patternRowCycles")) {
            out.editCold([&](TimelineClipCold& cold) {
                bool coldTouched = false;
                (void)coldTouched;
                cold.patternRowCycles = TimelineClipCold::empty().patternRowCycles;
                if (val.isNull()) { return; }
                coldTouched = true;
                cold.patternRowCycles = val;
            });
        }
        else if (!val.isNull()) {
            out.extras.insert(key, val);
        }
    }
}

TimelineMarker TimelineMarker::fromJson(const QJsonObject& obj) {
    TimelineMarker out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timeMs")) {
            if (val.isDouble()) {
                out.timeMs = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("label")) {
            if (val.isString()) {
                out.label = val.toString();
                out.setOmitted(Field::Label, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("color")) {
            if (val.isString()) {
                out.color = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("note")) {
            if (val.isString()) {
                out.note = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            if (val.isDouble()) {
                out.durationMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("author")) {
            if (val.isString()) {
                out.author = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineMarker::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("timeMs"), QJsonValue(timeMs));
    }
    if (has(Field::Label)) {
        obj.insert(QStringLiteral("label"), QJsonValue(label));
    }
    if (color.has_value()) {
        obj.insert(QStringLiteral("color"), QJsonValue(*color));
    }
    if (note.has_value()) {
        obj.insert(QStringLiteral("note"), QJsonValue(*note));
    }
    if (durationMs.has_value()) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(*durationMs));
    }
    if (author.has_value()) {
        obj.insert(QStringLiteral("author"), QJsonValue(*author));
    }
    return obj;
}

TimelineDocumentStoryboardMaterializationsItem TimelineDocumentStoryboardMaterializationsItem::fromJson(const QJsonObject& obj) {
    TimelineDocumentStoryboardMaterializationsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("boardId")) {
            if (val.isString()) {
                out.boardId = val.toString();
                out.setOmitted(Field::BoardId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("elementKeys")) {
            if (val.isArray()) {
                out.elementKeys = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::ElementKeys, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stage")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineDocumentStoryboardMaterializationsItemStage(val.toString())) {
                    out.stage = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineDocumentStoryboardMaterializationsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::BoardId)) {
        obj.insert(QStringLiteral("boardId"), QJsonValue(boardId));
    }
    if (has(Field::ElementKeys)) {
        obj.insert(QStringLiteral("elementKeys"), [&]() { QJsonArray a; for (const auto& el : (elementKeys)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (stage.has_value()) {
        obj.insert(QStringLiteral("stage"), QJsonValue(toJsonString(*stage)));
    }
    return obj;
}

TranscriptLine TranscriptLine::fromJson(const QJsonObject& obj) {
    TranscriptLine out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("text")) {
            if (val.isString()) {
                out.text = val.toString();
                out.setOmitted(Field::Text, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beatStartMs")) {
            if (val.isDouble()) {
                out.beatStartMs = val.toDouble();
                out.setOmitted(Field::BeatStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clipIds")) {
            if (val.isArray()) {
                out.clipIds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::ClipIds, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TranscriptLine::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Text)) {
        obj.insert(QStringLiteral("text"), QJsonValue(text));
    }
    if (has(Field::BeatStartMs)) {
        obj.insert(QStringLiteral("beatStartMs"), QJsonValue(beatStartMs));
    }
    if (has(Field::ClipIds)) {
        obj.insert(QStringLiteral("clipIds"), [&]() { QJsonArray a; for (const auto& el : (clipIds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    return obj;
}

TimelineTempoTimeSignature TimelineTempoTimeSignature::fromJson(const QJsonObject& obj) {
    TimelineTempoTimeSignature out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("beatsPerBar")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.beatsPerBar = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::BeatsPerBar, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beatUnit")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.beatUnit = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::BeatUnit, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineTempoTimeSignature::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::BeatsPerBar)) {
        obj.insert(QStringLiteral("beatsPerBar"), QJsonValue(static_cast<qint64>(beatsPerBar)));
    }
    if (has(Field::BeatUnit)) {
        obj.insert(QStringLiteral("beatUnit"), QJsonValue(static_cast<qint64>(beatUnit)));
    }
    return obj;
}

TimelineTempo TimelineTempo::fromJson(const QJsonObject& obj) {
    TimelineTempo out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("bpm")) {
            if (val.isDouble()) {
                out.bpm = val.toDouble();
                out.setOmitted(Field::Bpm, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("offsetMs")) {
            if (val.isDouble()) {
                out.offsetMs = val.toDouble();
                out.setOmitted(Field::OffsetMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("timeSignature")) {
            if (val.isObject()) {
                out.timeSignature = TimelineTempoTimeSignature::fromJson(val.toObject());
                out.setOmitted(Field::TimeSignature, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("key")) {
            if (val.isObject()) {
                out.key = Box<MusicKey>(MusicKey::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineTempo::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Bpm)) {
        obj.insert(QStringLiteral("bpm"), QJsonValue(bpm));
    }
    if (has(Field::OffsetMs)) {
        obj.insert(QStringLiteral("offsetMs"), QJsonValue(offsetMs));
    }
    if (has(Field::TimeSignature)) {
        obj.insert(QStringLiteral("timeSignature"), QJsonValue((timeSignature).toJson()));
    }
    if (key.has_value()) {
        obj.insert(QStringLiteral("key"), QJsonValue(((key->get())).toJson()));
    }
    return obj;
}

TimelineMasterChannel TimelineMasterChannel::fromJson(const QJsonObject& obj) {
    TimelineMasterChannel out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("volumeDb")) {
            if (val.isDouble()) {
                out.volumeDb = val.toDouble();
                out.setOmitted(Field::VolumeDb, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pan")) {
            if (val.isDouble()) {
                out.pan = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("effects")) {
            if (val.isArray()) {
                out.effects = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TrackEffect>{}; std::vector<TrackEffect> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_TrackEffect(el)); } return List<TrackEffect>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("limiter")) {
            if (val.isBool()) {
                out.limiter = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineMasterChannel::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::VolumeDb)) {
        obj.insert(QStringLiteral("volumeDb"), QJsonValue(volumeDb));
    }
    if (pan.has_value()) {
        obj.insert(QStringLiteral("pan"), QJsonValue(*pan));
    }
    if (effects.has_value()) {
        obj.insert(QStringLiteral("effects"), [&]() { QJsonArray a; for (const auto& el : (*effects)) { a.append(toJson_TrackEffect(el)); } return QJsonValue(a); }());
    }
    if (limiter.has_value()) {
        obj.insert(QStringLiteral("limiter"), QJsonValue(*limiter));
    }
    return obj;
}

TimelineMusic TimelineMusic::fromJson(const QJsonObject& obj) {
    TimelineMusic out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("autoCrossfadeMs")) {
            if (val.isDouble()) {
                out.autoCrossfadeMs = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("promptHistory")) {
            if (val.isArray()) {
                out.promptHistory = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineMusic::toJson() const {
    QJsonObject obj = extras;
    if (autoCrossfadeMs.has_value()) {
        obj.insert(QStringLiteral("autoCrossfadeMs"), QJsonValue(*autoCrossfadeMs));
    }
    if (promptHistory.has_value()) {
        obj.insert(QStringLiteral("promptHistory"), [&]() { QJsonArray a; for (const auto& el : (*promptHistory)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    return obj;
}

ProductionReferenceBinding ProductionReferenceBinding::fromJson(const QJsonObject& obj) {
    ProductionReferenceBinding out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("asset_id")) {
            if (val.isString()) {
                out.asset_id = val.toString();
                out.setOmitted(Field::AssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("entity_id")) {
            if (val.isString()) {
                out.entity_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("label")) {
            if (val.isString()) {
                out.label = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionReferenceBinding::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::AssetId)) {
        obj.insert(QStringLiteral("asset_id"), QJsonValue(asset_id));
    }
    if (entity_id.has_value()) {
        obj.insert(QStringLiteral("entity_id"), QJsonValue(*entity_id));
    }
    if (label.has_value()) {
        obj.insert(QStringLiteral("label"), QJsonValue(*label));
    }
    return obj;
}

CreativeContextOrigin CreativeContextOrigin::fromJson(const QJsonObject& obj) {
    CreativeContextOrigin out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("document_id")) {
            if (val.isString()) {
                out.document_id = val.toString();
                out.setOmitted(Field::DocumentId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("document_kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_CreativeContextOriginDocumentKind(val.toString())) {
                    out.document_kind = *parsed;
                    out.setOmitted(Field::DocumentKind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("authoring_fingerprint")) {
            if (val.isString()) {
                out.authoring_fingerprint = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CreativeContextOrigin::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::DocumentId)) {
        obj.insert(QStringLiteral("document_id"), QJsonValue(document_id));
    }
    if (has(Field::DocumentKind)) {
        obj.insert(QStringLiteral("document_kind"), QJsonValue(toJsonString(document_kind)));
    }
    if (authoring_fingerprint.has_value()) {
        obj.insert(QStringLiteral("authoring_fingerprint"), QJsonValue(*authoring_fingerprint));
    }
    return obj;
}

CreativeContext CreativeContext::fromJson(const QJsonObject& obj) {
    CreativeContext out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("schema_version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.schema_version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SchemaVersion, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("product_name")) {
            if (val.isString()) {
                out.product_name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("product_description")) {
            if (val.isString()) {
                out.product_description = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("audience")) {
            if (val.isString()) {
                out.audience = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("objective")) {
            if (val.isString()) {
                out.objective = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tone")) {
            if (val.isString()) {
                out.tone = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("approved_claims")) {
            if (val.isArray()) {
                out.approved_claims = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prohibited_claims")) {
            if (val.isArray()) {
                out.prohibited_claims = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reference_bindings")) {
            if (val.isArray()) {
                out.reference_bindings = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ProductionReferenceBinding>{}; std::vector<ProductionReferenceBinding> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ProductionReferenceBinding::fromJson(el.toObject())); } return List<ProductionReferenceBinding>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("origin")) {
            if (val.isObject()) {
                out.origin = Box<CreativeContextOrigin>(CreativeContextOrigin::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject CreativeContext::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SchemaVersion)) {
        obj.insert(QStringLiteral("schema_version"), QJsonValue(static_cast<qint64>(schema_version)));
    }
    if (product_name.has_value()) {
        obj.insert(QStringLiteral("product_name"), QJsonValue(*product_name));
    }
    if (product_description.has_value()) {
        obj.insert(QStringLiteral("product_description"), QJsonValue(*product_description));
    }
    if (audience.has_value()) {
        obj.insert(QStringLiteral("audience"), QJsonValue(*audience));
    }
    if (objective.has_value()) {
        obj.insert(QStringLiteral("objective"), QJsonValue(*objective));
    }
    if (tone.has_value()) {
        obj.insert(QStringLiteral("tone"), QJsonValue(*tone));
    }
    if (approved_claims.has_value()) {
        obj.insert(QStringLiteral("approved_claims"), [&]() { QJsonArray a; for (const auto& el : (*approved_claims)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (prohibited_claims.has_value()) {
        obj.insert(QStringLiteral("prohibited_claims"), [&]() { QJsonArray a; for (const auto& el : (*prohibited_claims)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (reference_bindings.has_value()) {
        obj.insert(QStringLiteral("reference_bindings"), [&]() { QJsonArray a; for (const auto& el : (*reference_bindings)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (origin.has_value()) {
        obj.insert(QStringLiteral("origin"), QJsonValue(((origin->get())).toJson()));
    }
    return obj;
}

TimelineSetupGenerationSettingsVideo TimelineSetupGenerationSettingsVideo::fromJson(const QJsonObject& obj) {
    TimelineSetupGenerationSettingsVideo out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetupGenerationSettingsVideo::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    return obj;
}

TimelineSetupGenerationSettingsVoice TimelineSetupGenerationSettingsVoice::fromJson(const QJsonObject& obj) {
    TimelineSetupGenerationSettingsVoice out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            if (val.isString()) {
                out.voice = val.toString();
                out.setOmitted(Field::Voice, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetupGenerationSettingsVoice::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    if (has(Field::Voice)) {
        obj.insert(QStringLiteral("voice"), QJsonValue(voice));
    }
    return obj;
}

TimelineSetupGenerationSettings TimelineSetupGenerationSettings::fromJson(const QJsonObject& obj) {
    TimelineSetupGenerationSettings out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("video")) {
            if (val.isObject()) {
                out.video = Box<TimelineSetupGenerationSettingsVideo>(TimelineSetupGenerationSettingsVideo::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            if (val.isObject()) {
                out.voice = Box<TimelineSetupGenerationSettingsVoice>(TimelineSetupGenerationSettingsVoice::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetupGenerationSettings::toJson() const {
    QJsonObject obj = extras;
    if (video.has_value()) {
        obj.insert(QStringLiteral("video"), QJsonValue(((video->get())).toJson()));
    }
    if (voice.has_value()) {
        obj.insert(QStringLiteral("voice"), QJsonValue(((voice->get())).toJson()));
    }
    return obj;
}

TimelineSetupPreparedGenerationRequestsItem TimelineSetupPreparedGenerationRequestsItem::fromJson(const QJsonObject& obj) {
    TimelineSetupPreparedGenerationRequestsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("clip_id")) {
            if (val.isString()) {
                out.clip_id = val.toString();
                out.setOmitted(Field::ClipId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("request_id")) {
            if (val.isString()) {
                out.request_id = val.toString();
                out.setOmitted(Field::RequestId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineSetupPreparedGenerationRequestsItemKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beat_id")) {
            if (val.isString()) {
                out.beat_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("variation_index")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.variation_index = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetupPreparedGenerationRequestsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::ClipId)) {
        obj.insert(QStringLiteral("clip_id"), QJsonValue(clip_id));
    }
    if (has(Field::RequestId)) {
        obj.insert(QStringLiteral("request_id"), QJsonValue(request_id));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (beat_id.has_value()) {
        obj.insert(QStringLiteral("beat_id"), QJsonValue(*beat_id));
    }
    if (variation_index.has_value()) {
        obj.insert(QStringLiteral("variation_index"), QJsonValue(static_cast<qint64>(*variation_index)));
    }
    return obj;
}

TimelineSetupPreparedGeneration TimelineSetupPreparedGeneration::fromJson(const QJsonObject& obj) {
    TimelineSetupPreparedGeneration out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("batch_id")) {
            if (val.isString()) {
                out.batch_id = val.toString();
                out.setOmitted(Field::BatchId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fingerprint")) {
            if (val.isString()) {
                out.fingerprint = val.toString();
                out.setOmitted(Field::Fingerprint, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineSetupPreparedGenerationStatus(val.toString())) {
                    out.status = *parsed;
                    out.setOmitted(Field::Status, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requests")) {
            if (val.isArray()) {
                out.requests = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineSetupPreparedGenerationRequestsItem>{}; std::vector<TimelineSetupPreparedGenerationRequestsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineSetupPreparedGenerationRequestsItem::fromJson(el.toObject())); } return List<TimelineSetupPreparedGenerationRequestsItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Requests, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetupPreparedGeneration::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::BatchId)) {
        obj.insert(QStringLiteral("batch_id"), QJsonValue(batch_id));
    }
    if (has(Field::Fingerprint)) {
        obj.insert(QStringLiteral("fingerprint"), QJsonValue(fingerprint));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(status)));
    }
    if (has(Field::Requests)) {
        obj.insert(QStringLiteral("requests"), [&]() { QJsonArray a; for (const auto& el : (requests)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ProductionSpeechBindingVoice ProductionSpeechBindingVoice::fromJson(const QJsonObject& obj) {
    ProductionSpeechBindingVoice out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
                out.setOmitted(Field::Model, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            if (val.isString()) {
                out.voice = val.toString();
                out.setOmitted(Field::Voice, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("settings")) {
            out.settings = val;
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionSpeechBindingVoice::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Model)) {
        obj.insert(QStringLiteral("model"), QJsonValue(model));
    }
    if (has(Field::Voice)) {
        obj.insert(QStringLiteral("voice"), QJsonValue(voice));
    }
    if (settings.has_value()) {
        obj.insert(QStringLiteral("settings"), *settings);
    }
    return obj;
}

ProductionSpeechBinding ProductionSpeechBinding::fromJson(const QJsonObject& obj) {
    ProductionSpeechBinding out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("script_line_id")) {
            if (val.isString()) {
                out.script_line_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speaker_id")) {
            if (val.isString()) {
                out.speaker_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("text")) {
            if (val.isString()) {
                out.text = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("direction")) {
            if (val.isString()) {
                out.direction = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("audio_asset_id")) {
            if (val.isString()) {
                out.audio_asset_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice_id")) {
            if (val.isString()) {
                out.voice_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voice")) {
            if (val.isObject()) {
                out.voice = Box<ProductionSpeechBindingVoice>(ProductionSpeechBindingVoice::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionSpeechBinding::toJson() const {
    QJsonObject obj = extras;
    if (script_line_id.has_value()) {
        obj.insert(QStringLiteral("script_line_id"), QJsonValue(*script_line_id));
    }
    if (speaker_id.has_value()) {
        obj.insert(QStringLiteral("speaker_id"), QJsonValue(*speaker_id));
    }
    if (text.has_value()) {
        obj.insert(QStringLiteral("text"), QJsonValue(*text));
    }
    if (direction.has_value()) {
        obj.insert(QStringLiteral("direction"), QJsonValue(*direction));
    }
    if (audio_asset_id.has_value()) {
        obj.insert(QStringLiteral("audio_asset_id"), QJsonValue(*audio_asset_id));
    }
    if (voice_id.has_value()) {
        obj.insert(QStringLiteral("voice_id"), QJsonValue(*voice_id));
    }
    if (voice.has_value()) {
        obj.insert(QStringLiteral("voice"), QJsonValue(((voice->get())).toJson()));
    }
    return obj;
}

ProductionReference ProductionReference::fromJson(const QJsonObject& obj) {
    ProductionReference out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("uri")) {
            if (val.isString()) {
                out.uri = val.toString();
                out.setOmitted(Field::Uri, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("revision")) {
            if (val.isString()) {
                out.revision = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionReference::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Uri)) {
        obj.insert(QStringLiteral("uri"), QJsonValue(uri));
    }
    if (name.has_value()) {
        obj.insert(QStringLiteral("name"), QJsonValue(*name));
    }
    if (revision.has_value()) {
        obj.insert(QStringLiteral("revision"), QJsonValue(*revision));
    }
    return obj;
}

ProductionProtectedInput ProductionProtectedInput::fromJson(const QJsonObject& obj) {
    ProductionProtectedInput out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionProtectedContentKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("asset_id")) {
            if (val.isString()) {
                out.asset_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("entity_id")) {
            if (val.isString()) {
                out.entity_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            if (val.isString()) {
                out.value = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("allowed_transformations")) {
            if (val.isArray()) {
                out.allowed_transformations = [&]() { std::vector<ProductionProtectedTransformation> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJsonString_ProductionProtectedTransformation(el.toString()).value_or(ProductionProtectedTransformation{})); } return v; }();
                out.setOmitted(Field::AllowedTransformations, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProductionProtectedInput::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (asset_id.has_value()) {
        obj.insert(QStringLiteral("asset_id"), QJsonValue(*asset_id));
    }
    if (entity_id.has_value()) {
        obj.insert(QStringLiteral("entity_id"), QJsonValue(*entity_id));
    }
    if (value.has_value()) {
        obj.insert(QStringLiteral("value"), QJsonValue(*value));
    }
    if (has(Field::AllowedTransformations)) {
        obj.insert(QStringLiteral("allowed_transformations"), [&]() { QJsonArray a; for (const auto& el : (allowed_transformations)) { a.append(QJsonValue(toJsonString(el))); } return QJsonValue(a); }());
    }
    return obj;
}

Production Production::fromJson(const QJsonObject& obj) {
    Production out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("schema_version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.schema_version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::SchemaVersion, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("editorial_purpose")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionEditorialPurpose(val.toString())) {
                    out.editorial_purpose = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("visual_treatment")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionVisualTreatment(val.toString())) {
                    out.visual_treatment = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speech_mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionSpeechMode(val.toString())) {
                    out.speech_mode = *parsed;
                    out.setOmitted(Field::SpeechMode, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speech_binding")) {
            if (val.isObject()) {
                out.speech_binding = Box<ProductionSpeechBinding>(ProductionSpeechBinding::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reference_bindings")) {
            if (val.isArray()) {
                out.reference_bindings = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ProductionReferenceBinding>{}; std::vector<ProductionReferenceBinding> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ProductionReferenceBinding::fromJson(el.toObject())); } return List<ProductionReferenceBinding>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("references")) {
            if (val.isArray()) {
                out.references = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ProductionReference>{}; std::vector<ProductionReference> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ProductionReference::fromJson(el.toObject())); } return List<ProductionReference>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("media_strategy")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ProductionMediaStrategy(val.toString())) {
                    out.media_strategy = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("protected_inputs")) {
            if (val.isArray()) {
                out.protected_inputs = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ProductionProtectedInput>{}; std::vector<ProductionProtectedInput> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ProductionProtectedInput::fromJson(el.toObject())); } return List<ProductionProtectedInput>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("duration_ms")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.duration_ms = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("speech_duration_ms")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.speech_duration_ms = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("local_direction")) {
            if (val.isString()) {
                out.local_direction = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requested_take_count")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.requested_take_count = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::RequestedTakeCount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject Production::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SchemaVersion)) {
        obj.insert(QStringLiteral("schema_version"), QJsonValue(static_cast<qint64>(schema_version)));
    }
    if (editorial_purpose.has_value()) {
        obj.insert(QStringLiteral("editorial_purpose"), QJsonValue(toJsonString(*editorial_purpose)));
    }
    if (visual_treatment.has_value()) {
        obj.insert(QStringLiteral("visual_treatment"), QJsonValue(toJsonString(*visual_treatment)));
    }
    if (has(Field::SpeechMode)) {
        obj.insert(QStringLiteral("speech_mode"), QJsonValue(toJsonString(speech_mode)));
    }
    if (speech_binding.has_value()) {
        obj.insert(QStringLiteral("speech_binding"), QJsonValue(((speech_binding->get())).toJson()));
    }
    if (reference_bindings.has_value()) {
        obj.insert(QStringLiteral("reference_bindings"), [&]() { QJsonArray a; for (const auto& el : (*reference_bindings)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (references.has_value()) {
        obj.insert(QStringLiteral("references"), [&]() { QJsonArray a; for (const auto& el : (*references)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (media_strategy.has_value()) {
        obj.insert(QStringLiteral("media_strategy"), QJsonValue(toJsonString(*media_strategy)));
    }
    if (protected_inputs.has_value()) {
        obj.insert(QStringLiteral("protected_inputs"), [&]() { QJsonArray a; for (const auto& el : (*protected_inputs)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (duration_ms.has_value()) {
        obj.insert(QStringLiteral("duration_ms"), QJsonValue(static_cast<qint64>(*duration_ms)));
    }
    if (speech_duration_ms.has_value()) {
        obj.insert(QStringLiteral("speech_duration_ms"), QJsonValue(static_cast<qint64>(*speech_duration_ms)));
    }
    if (local_direction.has_value()) {
        obj.insert(QStringLiteral("local_direction"), QJsonValue(*local_direction));
    }
    if (has(Field::RequestedTakeCount)) {
        obj.insert(QStringLiteral("requested_take_count"), QJsonValue(static_cast<qint64>(requested_take_count)));
    }
    return obj;
}

TimelineBeat TimelineBeat::fromJson(const QJsonObject& obj) {
    TimelineBeat out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prompt")) {
            if (val.isString()) {
                out.prompt = val.toString();
                out.setOmitted(Field::Prompt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("duration_ms")) {
            if (val.isDouble()) {
                out.duration_ms = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("transition")) {
            if (val.isString()) {
                out.transition = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voiceover")) {
            if (val.isString()) {
                out.voiceover = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("music")) {
            if (val.isBool()) {
                out.music = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clip_id")) {
            if (val.isString()) {
                out.clip_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source_clip_id")) {
            if (val.isString()) {
                out.source_clip_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("production")) {
            if (val.isObject()) {
                out.production = Box<Production>(Production::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineBeat::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Prompt)) {
        obj.insert(QStringLiteral("prompt"), QJsonValue(prompt));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("duration_ms"), QJsonValue(duration_ms));
    }
    if (transition.has_value()) {
        obj.insert(QStringLiteral("transition"), QJsonValue(*transition));
    }
    if (voiceover.has_value()) {
        obj.insert(QStringLiteral("voiceover"), QJsonValue(*voiceover));
    }
    if (music.has_value()) {
        obj.insert(QStringLiteral("music"), QJsonValue(*music));
    }
    if (clip_id.has_value()) {
        obj.insert(QStringLiteral("clip_id"), QJsonValue(*clip_id));
    }
    if (source_clip_id.has_value()) {
        obj.insert(QStringLiteral("source_clip_id"), QJsonValue(*source_clip_id));
    }
    if (production.has_value()) {
        obj.insert(QStringLiteral("production"), QJsonValue(((production->get())).toJson()));
    }
    return obj;
}

TimelineSetupDirectorModel TimelineSetupDirectorModel::fromJson(const QJsonObject& obj) {
    TimelineSetupDirectorModel out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetupDirectorModel::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (name.has_value()) {
        obj.insert(QStringLiteral("name"), QJsonValue(*name));
    }
    return obj;
}

TimelineSetup TimelineSetup::fromJson(const QJsonObject& obj) {
    TimelineSetup out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("stage")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineSetupStage(val.toString())) {
                    out.stage = *parsed;
                    out.setOmitted(Field::Stage, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("brief")) {
            if (val.isString()) {
                out.brief = val.toString();
                out.setOmitted(Field::Brief, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("format")) {
            if (val.isString()) {
                out.format = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("voiceover")) {
            if (val.isBool()) {
                out.voiceover = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("creative_context")) {
            if (val.isObject()) {
                out.creative_context = Box<CreativeContext>(CreativeContext::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("production_review_fingerprint")) {
            if (val.isString()) {
                out.production_review_fingerprint = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("generation_settings")) {
            if (val.isObject()) {
                out.generation_settings = Box<TimelineSetupGenerationSettings>(TimelineSetupGenerationSettings::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("prepared_generation")) {
            if (val.isObject()) {
                out.prepared_generation = Box<TimelineSetupPreparedGeneration>(TimelineSetupPreparedGeneration::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("beats")) {
            if (val.isArray()) {
                out.beats = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineBeat>{}; std::vector<TimelineBeat> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineBeat::fromJson(el.toObject())); } return List<TimelineBeat>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("directorModel")) {
            if (val.isObject()) {
                out.directorModel = Box<TimelineSetupDirectorModel>(TimelineSetupDirectorModel::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSetup::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Stage)) {
        obj.insert(QStringLiteral("stage"), QJsonValue(toJsonString(stage)));
    }
    if (has(Field::Brief)) {
        obj.insert(QStringLiteral("brief"), QJsonValue(brief));
    }
    if (format.has_value()) {
        obj.insert(QStringLiteral("format"), QJsonValue(*format));
    }
    if (voiceover.has_value()) {
        obj.insert(QStringLiteral("voiceover"), QJsonValue(*voiceover));
    }
    if (creative_context.has_value()) {
        obj.insert(QStringLiteral("creative_context"), QJsonValue(((creative_context->get())).toJson()));
    }
    if (production_review_fingerprint.has_value()) {
        obj.insert(QStringLiteral("production_review_fingerprint"), QJsonValue(*production_review_fingerprint));
    }
    if (generation_settings.has_value()) {
        obj.insert(QStringLiteral("generation_settings"), QJsonValue(((generation_settings->get())).toJson()));
    }
    if (prepared_generation.has_value()) {
        obj.insert(QStringLiteral("prepared_generation"), QJsonValue(((prepared_generation->get())).toJson()));
    }
    if (beats.has_value()) {
        obj.insert(QStringLiteral("beats"), [&]() { QJsonArray a; for (const auto& el : (*beats)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (directorModel.has_value()) {
        obj.insert(QStringLiteral("directorModel"), QJsonValue(((directorModel->get())).toJson()));
    }
    return obj;
}

TimelineSourceScenesValue TimelineSourceScenesValue::fromJson(const QJsonObject& obj) {
    TimelineSourceScenesValue out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("groupId")) {
            if (val.isString()) {
                out.groupId = val.toString();
                out.setOmitted(Field::GroupId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hash")) {
            if (val.isString()) {
                out.hash = val.toString();
                out.setOmitted(Field::Hash, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSourceScenesValue::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::GroupId)) {
        obj.insert(QStringLiteral("groupId"), QJsonValue(groupId));
    }
    if (has(Field::Hash)) {
        obj.insert(QStringLiteral("hash"), QJsonValue(hash));
    }
    return obj;
}

TimelineSource TimelineSource::fromJson(const QJsonObject& obj) {
    TimelineSource out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("lang")) {
            if (val.isString()) {
                out.lang = val.toString();
                out.setOmitted(Field::Lang, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("code")) {
            if (val.isString()) {
                out.code = val.toString();
                out.setOmitted(Field::Code, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("bakedAt")) {
            if (val.isString()) {
                out.bakedAt = val.toString();
                out.setOmitted(Field::BakedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scenes")) {
            out.scenes = val;
            out.setOmitted(Field::Scenes, false);
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSource::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Lang)) {
        obj.insert(QStringLiteral("lang"), QJsonValue(lang));
    }
    if (has(Field::Code)) {
        obj.insert(QStringLiteral("code"), QJsonValue(code));
    }
    if (has(Field::BakedAt)) {
        obj.insert(QStringLiteral("bakedAt"), QJsonValue(bakedAt));
    }
    if (has(Field::Scenes)) {
        obj.insert(QStringLiteral("scenes"), scenes);
    }
    return obj;
}

MediaTrackSample MediaTrackSample::fromJson(const QJsonObject& obj) {
    MediaTrackSample out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sourceMs")) {
            if (val.isDouble()) {
                out.sourceMs = val.toDouble();
                out.setOmitted(Field::SourceMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if (val.isDouble()) {
                out.width = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            if (val.isDouble()) {
                out.height = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("rotation")) {
            if (val.isDouble()) {
                out.rotation = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("quad")) {
            if ((val.isArray() && val.toArray().size() == 8)) {
                out.quad = [&]() { const QJsonArray a = val.toArray(); return std::array<double, 8>{a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble(), a.at(3).toDouble(), a.at(4).toDouble(), a.at(5).toDouble(), a.at(6).toDouble(), a.at(7).toDouble()}; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("maskAssetId")) {
            if (val.isString()) {
                out.maskAssetId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("confidence")) {
            if (val.isDouble()) {
                out.confidence = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MediaTrackSample::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::SourceMs)) {
        obj.insert(QStringLiteral("sourceMs"), QJsonValue(sourceMs));
    }
    if (x.has_value()) {
        obj.insert(QStringLiteral("x"), QJsonValue(*x));
    }
    if (y.has_value()) {
        obj.insert(QStringLiteral("y"), QJsonValue(*y));
    }
    if (width.has_value()) {
        obj.insert(QStringLiteral("width"), QJsonValue(*width));
    }
    if (height.has_value()) {
        obj.insert(QStringLiteral("height"), QJsonValue(*height));
    }
    if (rotation.has_value()) {
        obj.insert(QStringLiteral("rotation"), QJsonValue(*rotation));
    }
    if (quad.has_value()) {
        obj.insert(QStringLiteral("quad"), [&]() { const auto& tup = (*quad); QJsonArray a; a.append(QJsonValue(std::get<0>(tup))); a.append(QJsonValue(std::get<1>(tup))); a.append(QJsonValue(std::get<2>(tup))); a.append(QJsonValue(std::get<3>(tup))); a.append(QJsonValue(std::get<4>(tup))); a.append(QJsonValue(std::get<5>(tup))); a.append(QJsonValue(std::get<6>(tup))); a.append(QJsonValue(std::get<7>(tup))); return QJsonValue(a); }());
    }
    if (maskAssetId.has_value()) {
        obj.insert(QStringLiteral("maskAssetId"), QJsonValue(*maskAssetId));
    }
    if (confidence.has_value()) {
        obj.insert(QStringLiteral("confidence"), QJsonValue(*confidence));
    }
    return obj;
}

MediaTrackProvenance MediaTrackProvenance::fromJson(const QJsonObject& obj) {
    MediaTrackProvenance out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isString()) {
                out.model = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("settings")) {
            out.settings = val;
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MediaTrackProvenance::toJson() const {
    QJsonObject obj = extras;
    if (provider.has_value()) {
        obj.insert(QStringLiteral("provider"), QJsonValue(*provider));
    }
    if (model.has_value()) {
        obj.insert(QStringLiteral("model"), QJsonValue(*model));
    }
    if (settings.has_value()) {
        obj.insert(QStringLiteral("settings"), *settings);
    }
    return obj;
}

MediaTrack MediaTrack::fromJson(const QJsonObject& obj) {
    MediaTrack out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clipId")) {
            if (val.isString()) {
                out.clipId = val.toString();
                out.setOmitted(Field::ClipId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceAssetId")) {
            if (val.isString()) {
                out.sourceAssetId = val.toString();
                out.setOmitted(Field::SourceAssetId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MediaTrackKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceStartMs")) {
            if (val.isDouble()) {
                out.sourceStartMs = val.toDouble();
                out.setOmitted(Field::SourceStartMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceEndMs")) {
            if (val.isDouble()) {
                out.sourceEndMs = val.toDouble();
                out.setOmitted(Field::SourceEndMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("samples")) {
            if (val.isArray()) {
                out.samples = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MediaTrackSample>{}; std::vector<MediaTrackSample> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MediaTrackSample::fromJson(el.toObject())); } return List<MediaTrackSample>(v.begin(), v.end()); }();
                out.setOmitted(Field::Samples, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("confidence")) {
            if (val.isDouble()) {
                out.confidence = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MediaTrackStatus(val.toString())) {
                    out.status = *parsed;
                    out.setOmitted(Field::Status, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provenance")) {
            if (val.isObject()) {
                out.provenance = Box<MediaTrackProvenance>(MediaTrackProvenance::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MediaTrack::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::ClipId)) {
        obj.insert(QStringLiteral("clipId"), QJsonValue(clipId));
    }
    if (has(Field::SourceAssetId)) {
        obj.insert(QStringLiteral("sourceAssetId"), QJsonValue(sourceAssetId));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::SourceStartMs)) {
        obj.insert(QStringLiteral("sourceStartMs"), QJsonValue(sourceStartMs));
    }
    if (has(Field::SourceEndMs)) {
        obj.insert(QStringLiteral("sourceEndMs"), QJsonValue(sourceEndMs));
    }
    if (has(Field::Samples)) {
        obj.insert(QStringLiteral("samples"), [&]() { QJsonArray a; for (const auto& el : (samples)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (confidence.has_value()) {
        obj.insert(QStringLiteral("confidence"), QJsonValue(*confidence));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(status)));
    }
    if (provenance.has_value()) {
        obj.insert(QStringLiteral("provenance"), QJsonValue(((provenance->get())).toJson()));
    }
    return obj;
}

TimelineCamera2dPosition TimelineCamera2dPosition::fromJson(const QJsonObject& obj) {
    TimelineCamera2dPosition out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineCamera2dPosition::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

TimelineCamera2dKeyframesItemPosition TimelineCamera2dKeyframesItemPosition::fromJson(const QJsonObject& obj) {
    TimelineCamera2dKeyframesItemPosition out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineCamera2dKeyframesItemPosition::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

TimelineCamera2dKeyframesItem TimelineCamera2dKeyframesItem::fromJson(const QJsonObject& obj) {
    TimelineCamera2dKeyframesItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("timeMs")) {
            if (val.isDouble()) {
                out.timeMs = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("position")) {
            if (val.isObject()) {
                out.position = TimelineCamera2dKeyframesItemPosition::fromJson(val.toObject());
                out.setOmitted(Field::Position, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("depthPx")) {
            if (val.isDouble()) {
                out.depthPx = val.toDouble();
                out.setOmitted(Field::DepthPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("focusDepthPx")) {
            if (val.isDouble()) {
                out.focusDepthPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aperturePx")) {
            if (val.isDouble()) {
                out.aperturePx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineCamera2dKeyframesItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("timeMs"), QJsonValue(timeMs));
    }
    if (has(Field::Position)) {
        obj.insert(QStringLiteral("position"), QJsonValue((position).toJson()));
    }
    if (has(Field::DepthPx)) {
        obj.insert(QStringLiteral("depthPx"), QJsonValue(depthPx));
    }
    if (focusDepthPx.has_value()) {
        obj.insert(QStringLiteral("focusDepthPx"), QJsonValue(*focusDepthPx));
    }
    if (aperturePx.has_value()) {
        obj.insert(QStringLiteral("aperturePx"), QJsonValue(*aperturePx));
    }
    return obj;
}

TimelineCamera2d TimelineCamera2d::fromJson(const QJsonObject& obj) {
    TimelineCamera2d out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("position")) {
            if (val.isObject()) {
                out.position = TimelineCamera2dPosition::fromJson(val.toObject());
                out.setOmitted(Field::Position, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("depthPx")) {
            if (val.isDouble()) {
                out.depthPx = val.toDouble();
                out.setOmitted(Field::DepthPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("focalLengthPx")) {
            if (val.isDouble()) {
                out.focalLengthPx = val.toDouble();
                out.setOmitted(Field::FocalLengthPx, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("focusDepthPx")) {
            if (val.isDouble()) {
                out.focusDepthPx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("aperturePx")) {
            if (val.isDouble()) {
                out.aperturePx = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("keyframes")) {
            if (val.isArray()) {
                out.keyframes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineCamera2dKeyframesItem>{}; std::vector<TimelineCamera2dKeyframesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineCamera2dKeyframesItem::fromJson(el.toObject())); } return List<TimelineCamera2dKeyframesItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineCamera2d::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Position)) {
        obj.insert(QStringLiteral("position"), QJsonValue((position).toJson()));
    }
    if (has(Field::DepthPx)) {
        obj.insert(QStringLiteral("depthPx"), QJsonValue(depthPx));
    }
    if (has(Field::FocalLengthPx)) {
        obj.insert(QStringLiteral("focalLengthPx"), QJsonValue(focalLengthPx));
    }
    if (focusDepthPx.has_value()) {
        obj.insert(QStringLiteral("focusDepthPx"), QJsonValue(*focusDepthPx));
    }
    if (aperturePx.has_value()) {
        obj.insert(QStringLiteral("aperturePx"), QJsonValue(*aperturePx));
    }
    if (keyframes.has_value()) {
        obj.insert(QStringLiteral("keyframes"), [&]() { QJsonArray a; for (const auto& el : (*keyframes)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

TimelineDocument TimelineDocument::fromJson(const QJsonObject& obj) {
    TimelineDocument out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("workingColorSpaceVersion")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.workingColorSpaceVersion = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dropFrame")) {
            if (val.isBool()) {
                out.dropFrame = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tracks")) {
            if (val.isArray()) {
                out.tracks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return Rows<TimelineTrack>{}; std::vector<Box<TimelineTrack>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<TimelineTrack>(TimelineTrack::fromJson(el.toObject()))); } return Rows<TimelineTrack>(v.begin(), v.end()); }();
                out.setOmitted(Field::Tracks, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trackFolders")) {
            if (val.isArray()) {
                out.trackFolders = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineTrackFolder>{}; std::vector<TimelineTrackFolder> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineTrackFolder::fromJson(el.toObject())); } return List<TimelineTrackFolder>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clips")) {
            if (val.isArray()) {
                out.clips = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return Rows<TimelineClip>{}; std::vector<Box<TimelineClip>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<TimelineClip>(TimelineClip::fromJson(el.toObject()))); } return Rows<TimelineClip>(v.begin(), v.end()); }();
                out.setOmitted(Field::Clips, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("markers")) {
            if (val.isArray()) {
                out.markers = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineMarker>{}; std::vector<TimelineMarker> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineMarker::fromJson(el.toObject())); } return List<TimelineMarker>(v.begin(), v.end()); }();
                out.setOmitted(Field::Markers, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardMaterializations")) {
            if (val.isArray()) {
                out.storyboardMaterializations = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineDocumentStoryboardMaterializationsItem>{}; std::vector<TimelineDocumentStoryboardMaterializationsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineDocumentStoryboardMaterializationsItem::fromJson(el.toObject())); } return List<TimelineDocumentStoryboardMaterializationsItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("transcript")) {
            if (val.isArray()) {
                out.transcript = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TranscriptLine>{}; std::vector<TranscriptLine> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TranscriptLine::fromJson(el.toObject())); } return List<TranscriptLine>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scriptEnabled")) {
            if (val.isBool()) {
                out.scriptEnabled = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tempo")) {
            if (val.isObject()) {
                out.tempo = Box<TimelineTempo>(TimelineTempo::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("master")) {
            if (val.isObject()) {
                out.master = Box<TimelineMasterChannel>(TimelineMasterChannel::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("music")) {
            if (val.isObject()) {
                out.music = Box<TimelineMusic>(TimelineMusic::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("setup")) {
            if (val.isObject()) {
                out.setup = Box<TimelineSetup>(TimelineSetup::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("templateId")) {
            if (val.isNull()) {
                out.templateId = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.templateId = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isNull()) {
                out.source = Nullable<Box<TimelineSource>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.source = Nullable<Box<TimelineSource>>{Box<TimelineSource>(TimelineSource::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("mediaTracks")) {
            if (val.isArray()) {
                out.mediaTracks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MediaTrack>{}; std::vector<MediaTrack> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MediaTrack::fromJson(el.toObject())); } return List<MediaTrack>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("camera2d")) {
            if (val.isNull()) {
                out.camera2d = Nullable<Box<TimelineCamera2d>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.camera2d = Nullable<Box<TimelineCamera2d>>{Box<TimelineCamera2d>(TimelineCamera2d::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineDocument::toJson() const {
    QJsonObject obj = extras;
    if (workingColorSpaceVersion.has_value()) {
        obj.insert(QStringLiteral("workingColorSpaceVersion"), QJsonValue(static_cast<qint64>(*workingColorSpaceVersion)));
    }
    if (dropFrame.has_value()) {
        obj.insert(QStringLiteral("dropFrame"), QJsonValue(*dropFrame));
    }
    if (has(Field::Tracks)) {
        obj.insert(QStringLiteral("tracks"), [&]() { QJsonArray a; for (const auto& el : (tracks)) { a.append(QJsonValue((el.get()).toJson())); } return QJsonValue(a); }());
    }
    if (trackFolders.has_value()) {
        obj.insert(QStringLiteral("trackFolders"), [&]() { QJsonArray a; for (const auto& el : (*trackFolders)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Clips)) {
        obj.insert(QStringLiteral("clips"), [&]() { QJsonArray a; for (const auto& el : (clips)) { a.append(QJsonValue((el.get()).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Markers)) {
        obj.insert(QStringLiteral("markers"), [&]() { QJsonArray a; for (const auto& el : (markers)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (storyboardMaterializations.has_value()) {
        obj.insert(QStringLiteral("storyboardMaterializations"), [&]() { QJsonArray a; for (const auto& el : (*storyboardMaterializations)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (transcript.has_value()) {
        obj.insert(QStringLiteral("transcript"), [&]() { QJsonArray a; for (const auto& el : (*transcript)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (scriptEnabled.has_value()) {
        obj.insert(QStringLiteral("scriptEnabled"), QJsonValue(*scriptEnabled));
    }
    if (tempo.has_value()) {
        obj.insert(QStringLiteral("tempo"), QJsonValue(((tempo->get())).toJson()));
    }
    if (master.has_value()) {
        obj.insert(QStringLiteral("master"), QJsonValue(((master->get())).toJson()));
    }
    if (music.has_value()) {
        obj.insert(QStringLiteral("music"), QJsonValue(((music->get())).toJson()));
    }
    if (setup.has_value()) {
        obj.insert(QStringLiteral("setup"), QJsonValue(((setup->get())).toJson()));
    }
    if (templateId.has_value()) {
        if (templateId->value.has_value()) {
            obj.insert(QStringLiteral("templateId"), QJsonValue(*templateId->value));
        } else {
            obj.insert(QStringLiteral("templateId"), QJsonValue(QJsonValue::Null));
        }
    }
    if (source.has_value()) {
        if (source->value.has_value()) {
            obj.insert(QStringLiteral("source"), QJsonValue(((source->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("source"), QJsonValue(QJsonValue::Null));
        }
    }
    if (mediaTracks.has_value()) {
        obj.insert(QStringLiteral("mediaTracks"), [&]() { QJsonArray a; for (const auto& el : (*mediaTracks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (camera2d.has_value()) {
        if (camera2d->value.has_value()) {
            obj.insert(QStringLiteral("camera2d"), QJsonValue(((camera2d->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("camera2d"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

TimelineSequenceResponseStoryboardMaterializationsItem TimelineSequenceResponseStoryboardMaterializationsItem::fromJson(const QJsonObject& obj) {
    TimelineSequenceResponseStoryboardMaterializationsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("boardId")) {
            if (val.isString()) {
                out.boardId = val.toString();
                out.setOmitted(Field::BoardId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("elementKeys")) {
            if (val.isArray()) {
                out.elementKeys = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::ElementKeys, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stage")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TimelineSequenceResponseStoryboardMaterializationsItemStage(val.toString())) {
                    out.stage = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TimelineSequenceResponseStoryboardMaterializationsItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::BoardId)) {
        obj.insert(QStringLiteral("boardId"), QJsonValue(boardId));
    }
    if (has(Field::ElementKeys)) {
        obj.insert(QStringLiteral("elementKeys"), [&]() { QJsonArray a; for (const auto& el : (elementKeys)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (stage.has_value()) {
        obj.insert(QStringLiteral("stage"), QJsonValue(toJsonString(*stage)));
    }
    return obj;
}

const TimelineSequenceResponseCold& TimelineSequenceResponseCold::empty() {
    // Immutable after its first use; no code writes it.
    static const TimelineSequenceResponseCold value{};
    return value;
}

TimelineSequenceResponse TimelineSequenceResponse::fromJson(const QJsonObject& obj) {
    TimelineSequenceResponse out;
    out.omittedFields_.set();
    TimelineSequenceResponseCold cold;
    bool coldTouched = false;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("workingColorSpaceVersion")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.workingColorSpaceVersion = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dropFrame")) {
            coldTouched = true;
            if (val.isBool()) {
                cold.dropFrame = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            coldTouched = true;
            if (val.isString()) {
                cold.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("projectId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.projectId = val.toString();
                out.setOmitted(Field::ProjectId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflowId")) {
            coldTouched = true;
            if (val.isString()) {
                cold.workflowId = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            coldTouched = true;
            if (val.isString()) {
                cold.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fps")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.fps = val.toDouble();
                out.setOmitted(Field::Fps, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.width = val.toDouble();
                out.setOmitted(Field::Width, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("height")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.height = val.toDouble();
                out.setOmitted(Field::Height, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("durationMs")) {
            coldTouched = true;
            if (val.isDouble()) {
                cold.durationMs = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tracks")) {
            if (val.isArray()) {
                out.tracks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return Rows<TimelineTrack>{}; std::vector<Box<TimelineTrack>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<TimelineTrack>(TimelineTrack::fromJson(el.toObject()))); } return Rows<TimelineTrack>(v.begin(), v.end()); }();
                out.setOmitted(Field::Tracks, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("trackFolders")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.trackFolders = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineTrackFolder>{}; std::vector<TimelineTrackFolder> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineTrackFolder::fromJson(el.toObject())); } return List<TimelineTrackFolder>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("clips")) {
            if (val.isArray()) {
                out.clips = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return Rows<TimelineClip>{}; std::vector<Box<TimelineClip>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<TimelineClip>(TimelineClip::fromJson(el.toObject()))); } return Rows<TimelineClip>(v.begin(), v.end()); }();
                out.setOmitted(Field::Clips, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("markers")) {
            if (val.isArray()) {
                out.markers = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineMarker>{}; std::vector<TimelineMarker> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineMarker::fromJson(el.toObject())); } return List<TimelineMarker>(v.begin(), v.end()); }();
                out.setOmitted(Field::Markers, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("storyboardMaterializations")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.storyboardMaterializations = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TimelineSequenceResponseStoryboardMaterializationsItem>{}; std::vector<TimelineSequenceResponseStoryboardMaterializationsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TimelineSequenceResponseStoryboardMaterializationsItem::fromJson(el.toObject())); } return List<TimelineSequenceResponseStoryboardMaterializationsItem>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("transcript")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.transcript = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TranscriptLine>{}; std::vector<TranscriptLine> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TranscriptLine::fromJson(el.toObject())); } return List<TranscriptLine>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("scriptEnabled")) {
            coldTouched = true;
            if (val.isBool()) {
                cold.scriptEnabled = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tempo")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.tempo = Box<TimelineTempo>(TimelineTempo::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("master")) {
            if (val.isObject()) {
                out.master = Box<TimelineMasterChannel>(TimelineMasterChannel::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("music")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.music = Box<TimelineMusic>(TimelineMusic::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("setup")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.setup = Box<TimelineSetup>(TimelineSetup::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("templateId")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.templateId = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    cold.templateId = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("source")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.source = Nullable<Box<TimelineSource>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    cold.source = Nullable<Box<TimelineSource>>{Box<TimelineSource>(TimelineSource::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("mediaTracks")) {
            coldTouched = true;
            if (val.isArray()) {
                cold.mediaTracks = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MediaTrack>{}; std::vector<MediaTrack> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MediaTrack::fromJson(el.toObject())); } return List<MediaTrack>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("camera2d")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.camera2d = Nullable<Box<TimelineCamera2d>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    cold.camera2d = Nullable<Box<TimelineCamera2d>>{Box<TimelineCamera2d>(TimelineCamera2d::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("createdAt")) {
            coldTouched = true;
            if (val.isString()) {
                cold.createdAt = val.toString();
                out.setOmitted(Field::CreatedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("updatedAt")) {
            coldTouched = true;
            if (val.isString()) {
                cold.updatedAt = val.toString();
                out.setOmitted(Field::UpdatedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("schemaVersion")) {
            coldTouched = true;
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                cold.schemaVersion = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    if (coldTouched) { out.cold_.assign(std::move(cold)); }
    return out;
}

QJsonObject TimelineSequenceResponse::toJson() const {
    QJsonObject obj = extras;
    if (cold_.get().workingColorSpaceVersion.has_value()) {
        obj.insert(QStringLiteral("workingColorSpaceVersion"), QJsonValue(static_cast<qint64>(*cold_.get().workingColorSpaceVersion)));
    }
    if (cold_.get().dropFrame.has_value()) {
        obj.insert(QStringLiteral("dropFrame"), QJsonValue(*cold_.get().dropFrame));
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(cold_.get().id));
    }
    if (has(Field::ProjectId)) {
        obj.insert(QStringLiteral("projectId"), QJsonValue(cold_.get().projectId));
    }
    if (cold_.get().workflowId.has_value()) {
        obj.insert(QStringLiteral("workflowId"), QJsonValue(*cold_.get().workflowId));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(cold_.get().name));
    }
    if (has(Field::Fps)) {
        obj.insert(QStringLiteral("fps"), QJsonValue(cold_.get().fps));
    }
    if (has(Field::Width)) {
        obj.insert(QStringLiteral("width"), QJsonValue(cold_.get().width));
    }
    if (has(Field::Height)) {
        obj.insert(QStringLiteral("height"), QJsonValue(cold_.get().height));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("durationMs"), QJsonValue(cold_.get().durationMs));
    }
    if (has(Field::Tracks)) {
        obj.insert(QStringLiteral("tracks"), [&]() { QJsonArray a; for (const auto& el : (tracks)) { a.append(QJsonValue((el.get()).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().trackFolders.has_value()) {
        obj.insert(QStringLiteral("trackFolders"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().trackFolders)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Clips)) {
        obj.insert(QStringLiteral("clips"), [&]() { QJsonArray a; for (const auto& el : (clips)) { a.append(QJsonValue((el.get()).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Markers)) {
        obj.insert(QStringLiteral("markers"), [&]() { QJsonArray a; for (const auto& el : (markers)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().storyboardMaterializations.has_value()) {
        obj.insert(QStringLiteral("storyboardMaterializations"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().storyboardMaterializations)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().transcript.has_value()) {
        obj.insert(QStringLiteral("transcript"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().transcript)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().scriptEnabled.has_value()) {
        obj.insert(QStringLiteral("scriptEnabled"), QJsonValue(*cold_.get().scriptEnabled));
    }
    if (cold_.get().tempo.has_value()) {
        obj.insert(QStringLiteral("tempo"), QJsonValue(((cold_.get().tempo->get())).toJson()));
    }
    if (master.has_value()) {
        obj.insert(QStringLiteral("master"), QJsonValue(((master->get())).toJson()));
    }
    if (cold_.get().music.has_value()) {
        obj.insert(QStringLiteral("music"), QJsonValue(((cold_.get().music->get())).toJson()));
    }
    if (cold_.get().setup.has_value()) {
        obj.insert(QStringLiteral("setup"), QJsonValue(((cold_.get().setup->get())).toJson()));
    }
    if (cold_.get().templateId.has_value()) {
        if (cold_.get().templateId->value.has_value()) {
            obj.insert(QStringLiteral("templateId"), QJsonValue(*cold_.get().templateId->value));
        } else {
            obj.insert(QStringLiteral("templateId"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().source.has_value()) {
        if (cold_.get().source->value.has_value()) {
            obj.insert(QStringLiteral("source"), QJsonValue(((cold_.get().source->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("source"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().mediaTracks.has_value()) {
        obj.insert(QStringLiteral("mediaTracks"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().mediaTracks)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cold_.get().camera2d.has_value()) {
        if (cold_.get().camera2d->value.has_value()) {
            obj.insert(QStringLiteral("camera2d"), QJsonValue(((cold_.get().camera2d->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("camera2d"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::CreatedAt)) {
        obj.insert(QStringLiteral("createdAt"), QJsonValue(cold_.get().createdAt));
    }
    if (has(Field::UpdatedAt)) {
        obj.insert(QStringLiteral("updatedAt"), QJsonValue(cold_.get().updatedAt));
    }
    if (cold_.get().schemaVersion.has_value()) {
        obj.insert(QStringLiteral("schemaVersion"), QJsonValue(static_cast<qint64>(*cold_.get().schemaVersion)));
    }
    return obj;
}

}  // namespace nt::schema
