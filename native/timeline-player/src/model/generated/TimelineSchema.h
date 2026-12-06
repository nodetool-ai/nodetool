// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/api-schemas/timeline.ts
// Regenerate with the root package script generate:timeline-cpp.

// Skipped refinements (validation-only; server remains validator): 26
//   1. TimelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#1
//   2. TimelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#2
//   3. TimelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#3
//   4. TimelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#4
//   5. TimelineDocument.tracks[].stepTemplate.rows[] (StepRow, def=object): superRefine#1
//   6. TimelineDocument.tracks[].stepTemplate.rows[].steps[].condition|1 ((anon), def=object): refine#1
//   7. TimelineDocument.clips[] (TimelineClip, def=object): superRefine#1
//   8. TimelineDocument.clips[].versions[].productionSnapshot (ProductionGenerationSnapshot, def=object): superRefine#1
//   9. TimelineDocument.clips[].versions[].productionSnapshot.playableWindow (ProductionPlayableWindow, def=object): refine#1
//   10. TimelineDocument.clips[].versions[].productionSnapshot.sourceContext ((anon), def=object): refine#1
//   11. TimelineDocument.clips[].versions[].productionResult (ProductionCandidateResult, def=object): superRefine#1
//   12. TimelineDocument.clips[].effects[]|0|1.analysis (ClipStabilizeAnalysis, def=object): refine#1
//   13. TimelineDocument.clips[].effects[]|0|2.analysis (ClipDeflickerAnalysis, def=object): refine#1
//   14. TimelineDocument.clips[].effects[]|1.type ((anon), def=string): refine#1
//   15. TimelineDocument.clips[].transitionIn|1.type ((anon), def=string): refine#1
//   16. TimelineDocument.clips[].notes[] (MidiNote, def=object): superRefine#1
//   17. TimelineDocument.clips[].notes[].expression.pitch ((anon), def=array): superRefine#1
//   18. TimelineDocument.clips[].notes[].expression.volume ((anon), def=array): superRefine#1
//   19. TimelineDocument.clips[].notes[].expression.pan ((anon), def=array): superRefine#1
//   20. TimelineDocument.clips[].notes[].expression.brightness ((anon), def=array): superRefine#1
//   21. TimelineDocument.clips[].controllers (MidiControllerLanes, def=array): superRefine#1
//   22. TimelineDocument.clips[].controllers[] (MidiControllerLane, def=object): superRefine#1
//   23. TimelineDocument.setup.beats[].production (Production, def=object): superRefine#1
//   24. TimelineDocument.setup.beats[].production.speech_binding (ProductionSpeechBinding, def=object): superRefine#1
//   25. TimelineDocument.setup.beats[].production.protected_inputs[] (ProductionProtectedInput, def=object): superRefine#1
//   26. TimelineDocument.setup.beats[].production.protected_inputs[].value ((anon), def=string): refine#1

#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>

#include <immer/box.hpp>
#include <immer/flex_vector.hpp>
#include <immer/heap/cpp_heap.hpp>
#include <immer/heap/heap_policy.hpp>
#include <immer/memory_policy.hpp>
#include <immer/refcount/refcount_policy.hpp>

#include <array>
#include <bitset>
#include <cstdint>
#include <memory>
#include <optional>
#include <tuple>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

namespace nt::schema {

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

// Plain heap, atomic reference counts, no transience across threads.
using Memory = immer::memory_policy<
    immer::heap_policy<immer::cpp_heap>,
    immer::refcount_policy,
    immer::spinlock_policy>;

template <typename T> using Box = immer::box<T, Memory>;

// The immer B and BL bits of the containers of one element type (D27).
template <typename T>
struct ListBits {
    static constexpr immer::detail::rbts::bits_t branch = immer::default_bits;
    static constexpr immer::detail::rbts::bits_t leaf = immer::detail::rbts::derive_bits_leaf<T, Memory, branch>;
};
template <typename T> using List = immer::flex_vector<T, Memory, ListBits<T>::branch, ListBits<T>::leaf>;
template <typename T> using Rows = List<Box<T>>;

// The shared part of a split struct (D26): the fields that edits seldom write.
// A copy of the owner shares the part with one reference count. The part is
// absent while every field holds its default, so it allocates nothing then.
// Thread-safe for reads like `Box<T>`. `edit()` writes in place only when this
// owner holds the only reference, through the move overload of `Box::update`.
template <typename T>
class ColdPart {
public:
    const T& get() const { return box_.has_value() ? box_->get() : T::empty(); }
    // Calls `fn(T&)` on the part. A part that another owner shares is copied first.
    template <typename Fn>
    void edit(Fn&& fn) {
        if (!box_.has_value()) {
            T value = T::empty();
            fn(value);
            box_ = Box<T>(std::move(value));
            return;
        }
        box_ = std::move(*box_).update([&fn](T value) {
            fn(value);
            return value;
        });
    }
    // Installs a part that the caller built, as `fromJson` does.
    void assign(T value) { box_ = Box<T>(std::move(value)); }
    bool operator==(const ColdPart& other) const { return &get() == &other.get() || get() == other.get(); }

private:
    std::optional<Box<T>> box_;
};

// Edit-time normalization helper for Zod `.trim()` string fields (marked `// zod: .trim()`).
// `fromJson()` intentionally preserves exact wire values without normalization;
// apply `normalizeTrimmed()` only when a value is edited.
inline QString normalizeTrimmed(const QString& value) {
    return value.trimmed();
}

// Removes a key from `extras` and rebuilds the object. QJsonObject::remove
// keeps the removed value's bytes in the shared container, so a copy alone
// would keep a large malformed value alive.
inline void dropExtrasKey(QJsonObject& extras, const QString& key) {
    if (!extras.contains(key)) { return; }
    QJsonObject rebuilt;
    for (auto it = extras.constBegin(); it != extras.constEnd(); ++it) {
        if (it.key() != key) { rebuilt.insert(it.key(), it.value()); }
    }
    extras = std::move(rebuilt);
}

struct TrackGainEffect;
struct TrackEq3Effect;
struct TrackFilterEffect;
struct TrackCompressorEffect;
struct TrackFableEffect;
struct VstPluginRef;
struct TrackVstEffect;
struct TrackColorCorrectionEffect;
struct TrackVideoBlurEffect;
struct TrackSharpenEffect;
struct TrackVignetteEffect;
struct TrackChromaKeyEffect;
struct JuceMidiInstrument;
struct SamplerZone;
struct SamplerMidiInstrument;
struct ModalMidiInstrument;
struct VstMidiInstrument;
struct MidiInstrumentSubtractive;
struct MidiInstrumentWavetableLfo;
struct WavetableOscillator;
struct MidiEnvelope;
struct MidiInstrumentWavetable;
struct MidiInstrumentBass;
struct DrumPadFilter;
struct DrumPad;
struct MidiInstrumentDrum;
struct TimelineChord;
struct AutomationTargetMixer;
struct AutomationTargetDevice;
struct AutomationTargetClip;
struct AutomationLanePointsItem;
struct AutomationLane;
struct StepKey;
struct StepRowAssignmentNote;
struct StepRowAssignmentMelodic;
struct StepRowAssignmentKit;
struct StepRowAssignmentDegree;
struct StepAutomationTargetCc;
struct StepAutomationTargetPitchBend;
struct StepAutomationTargetChannelPressure;
struct StepAutomationTargetDevice;
struct StepRowAssignmentAutomation;
struct StepConditionAlways;
struct StepConditionRecurrence;
struct StepConditionFirst;
struct StepConditionLast;
struct StepCell;
struct StepRow;
struct StepPattern;
struct TimelineTrack;
struct TimelineTrackFolder;
struct TimelineClipQuantize;
struct ProductionGenerationSnapshotReferencesItem;
struct ProductionGenerationSnapshotSpeech;
struct ProductionPlayableWindow;
struct ProductionGenerationSnapshotSourceContext;
struct ProductionGenerationSnapshot;
struct CaptionWord;
struct ProductionCandidateResultAudio;
struct ProductionCandidateResult;
struct ClipVersionGenerationRecipe;
struct ClipVersionLineDeliverySourceContextVoice;
struct ClipVersionLineDeliverySourceContext;
struct ClipVersionLineDelivery;
struct ClipVersionSourceMapping;
struct ClipVersionMediaEditSourceContext;
struct ClipVersionMediaEdit;
struct MusicKey;
struct MusicGenerationRecordSplice;
struct MusicGenerationRecordAlignment;
struct MusicGenerationRecord;
struct ClipVersion;
struct ClipEchoEffect;
struct ClipReverbEffect;
struct ClipDistortionEffect;
struct ClipTransformPosition;
struct ClipTransformScale;
struct ClipTransformAnchor;
struct ClipTransform;
struct AnimationKeyframe;
struct AnimationPropertyCurve;
struct ClipBypassedFixedEffectsMotion;
struct ClipBypassedFixedEffectsOpacity;
struct ClipBypassedFixedEffectsVolume;
struct ClipBypassedFixedEffects;
struct ClipLayoutPaddingOption1;
struct ClipLayout;
struct ClipFlexItem;
struct ClipRepeaterPositionStep;
struct ClipRepeaterRowStep;
struct ClipRepeaterColorStep;
struct ClipRepeater;
struct TimelineClipMotionBlur;
struct TimelineClipSteppedTime;
struct TimelineClipTemporalEcho;
struct ClipCrop;
struct ClipDenoiseEffect;
struct ClipStabilizeAnalysisSource;
struct ClipStabilizeAnalysisSamplesItem;
struct ClipStabilizeAnalysis;
struct ClipStabilizeEffect;
struct ClipDeflickerAnalysisSource;
struct ClipDeflickerAnalysisSamplesItem;
struct ClipDeflickerAnalysis;
struct ClipDeflickerEffect;
struct ClipDebandEffect;
struct EffectMaskVertex;
struct EffectMask;
struct ClipSecondaryColorEffectHueCurveItem;
struct ClipSecondaryColorEffect;
struct ClipExposureEffect;
struct ClipHueSatCurvesEffect;
struct ClipColorEffect;
struct ClipBlurEffect;
struct ClipPixelateEffect;
struct ClipPosterizeEffect;
struct ClipDirectionalBlurEffect;
struct ClipLensDistortionEffect;
struct ClipStylizeEffect;
struct ClipGeneratorEffect;
struct ClipLutEffect;
struct ClipGlowEffect;
struct ClipDropShadowEffect;
struct ClipVignetteEffect;
struct ClipSharpenEffect;
struct ClipChromaKeyEffect;
struct CurvePoint;
struct ClipCurvesEffect;
struct ClipLevelsEffect;
struct ClipLiftGammaGainEffect;
struct ClipGrainEffect;
struct ClipEffectOption1;
struct ClipTransitionOption0Crossfade;
struct ClipTransitionOption0DipToColor;
struct ClipTransitionOption0Wipe;
struct ClipTransitionOption0Push;
struct ClipTransitionOption0Slide;
struct ClipTransitionOption0Zoom;
struct ClipTransitionOption0Whip;
struct ClipTransitionOption0ZoomBlur;
struct ClipTransitionOption0Glitch;
struct ClipTransitionOption0GradientWipe;
struct ClipTransitionOption0Iris;
struct ClipTransitionOption0LightLeak;
struct ClipTransitionOption1;
struct ClipTextStyleStroke;
struct ClipTextStyleShadow;
struct ClipTextStyleBackground;
struct ShapeFillSolid;
struct ShapeFillLinearStopsItem;
struct ShapeFillLinear;
struct ShapeFillRadialStopsItem;
struct ShapeFillRadial;
struct ClipTextStyle;
struct ClipShapeStyle;
struct ClipModel3DCamera;
struct ClipModel3DAnimation;
struct ClipModel3DStyleBackgroundTrue;
struct ClipModel3DStyleBackgroundFalse;
struct ClipModel3DStyleBake;
struct ClipModel3DStyleReference;
struct ClipModel3DStyle;
struct CaptionStyleOutline;
struct CaptionStyleBackground;
struct CaptionStyle;
struct ClipCaption;
struct ClipAnimationBeat;
struct CustomClipAnimationMask;
struct CustomClipAnimationBakedFrom;
struct CustomClipAnimation;
struct ClipAnimationStyleTracksItemKeyframesItem;
struct ClipAnimationStyleTracksItem;
struct ClipAnimationTextAnimatorOption0;
struct ClipAnimationTextAnimatorOption1;
struct ClipAnimationStagger;
struct ClipAnimationCaret;
struct ClipAnimation;
struct TimelineClipAnimationLinksItemOption0;
struct TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem;
struct TimelineClipAnimationLinksItemOption1;
struct ClipMask;
struct ClipMatte;
struct ClipGeneratedMatteSourceRange;
struct ClipGeneratedMatteVersionsItem;
struct ClipGeneratedMatte;
struct TrackBindingOffset;
struct TrackBinding;
struct ReframeSample;
struct ReframeKeyframe;
struct ClipReframe;
struct ClipTimeRemapKeyframesItem;
struct ClipTimeRemap;
struct MidiExpressionPoint;
struct MidiNoteExpression;
struct MidiNote;
struct MidiControllerPoint;
struct MidiControllerLane;
struct ClipHarmony;
struct TimelineClipPatternRowCyclesValue;
struct TimelineClip;
struct TimelineMarker;
struct TimelineDocumentStoryboardMaterializationsItem;
struct TranscriptLine;
struct TimelineTempoTimeSignature;
struct TimelineTempo;
struct TimelineMasterChannel;
struct TimelineMusic;
struct ProductionReferenceBinding;
struct CreativeContextOrigin;
struct CreativeContext;
struct TimelineSetupGenerationSettingsVideo;
struct TimelineSetupGenerationSettingsVoice;
struct TimelineSetupGenerationSettings;
struct TimelineSetupPreparedGenerationRequestsItem;
struct TimelineSetupPreparedGeneration;
struct ProductionSpeechBindingVoice;
struct ProductionSpeechBinding;
struct ProductionReference;
struct ProductionProtectedInput;
struct Production;
struct TimelineBeat;
struct TimelineSetupDirectorModel;
struct TimelineSetup;
struct TimelineSourceScenesValue;
struct TimelineSource;
struct MediaTrackSample;
struct MediaTrackProvenance;
struct MediaTrack;
struct TimelineCamera2dPosition;
struct TimelineCamera2dKeyframesItemPosition;
struct TimelineCamera2dKeyframesItem;
struct TimelineCamera2d;
struct TimelineDocument;
struct TimelineSequenceResponseStoryboardMaterializationsItem;
struct TimelineSequenceResponse;

enum class TimelineTrackType {
    Video,
    Audio,
    Overlay,
    Subtitle,
    Midi,
    Chord,
};
QString toJsonString(TimelineTrackType value);
std::optional<TimelineTrackType> fromJsonString_TimelineTrackType(const QString& value);

enum class TrackFilterEffectMode {
    Lowpass,
    Highpass,
    Bandpass,
};
QString toJsonString(TrackFilterEffectMode value);
std::optional<TrackFilterEffectMode> fromJsonString_TrackFilterEffectMode(const QString& value);

enum class TrackFableEffectKind {
    Eq,
    Ott,
    Comp,
    Drive,
    Lab,
    Chorus,
    Echo,
    Reverb,
    Limiter,
};
QString toJsonString(TrackFableEffectKind value);
std::optional<TrackFableEffectKind> fromJsonString_TrackFableEffectKind(const QString& value);

enum class VstPluginFormat {
    Vst3,
    Au,
};
QString toJsonString(VstPluginFormat value);
std::optional<VstPluginFormat> fromJsonString_VstPluginFormat(const QString& value);

enum class JuceMidiInstrumentDevice {
    Prophetx,
    Rhodex,
    Hammondx,
    Grainy,
    Dxxx,
    Dreadx,
    Junox,
    Guitarx,
    Choirx,
    Moogx,
    Bassx,
    Drumx,
    Impactx,
    Physix,
    Worldx,
    PhysixPiano,
    PhysixStrings,
    PhysixBrass,
    PhysixPercussion,
    PhysixPlucked,
};
QString toJsonString(JuceMidiInstrumentDevice value);
std::optional<JuceMidiInstrumentDevice> fromJsonString_JuceMidiInstrumentDevice(const QString& value);

enum class SamplerLoopMode {
    OneShot,
    Sustain,
};
QString toJsonString(SamplerLoopMode value);
std::optional<SamplerLoopMode> fromJsonString_SamplerLoopMode(const QString& value);

enum class ModalPresetIdEnum {
    ModalMarimba,
    ModalConcertMarimba,
    ModalVibes,
    ModalTubularBells,
    ModalChurchBell,
    ModalKalimba,
    ModalSteelDrum,
    ModalConcertTom,
    ModalDjembe,
    ModalPluckedHarp,
    ModalCrystalGlass,
    ModalWoodBlock,
    ModalOpenTube,
    ModalClosedTube,
};
QString toJsonString(ModalPresetIdEnum value);
std::optional<ModalPresetIdEnum> fromJsonString_ModalPresetIdEnum(const QString& value);

enum class ModalNoiseFilterModeEnum {
    Lp,
    Bp,
    Hp,
};
QString toJsonString(ModalNoiseFilterModeEnum value);
std::optional<ModalNoiseFilterModeEnum> fromJsonString_ModalNoiseFilterModeEnum(const QString& value);

enum class ModalModelEnum {
    String,
    Beam,
    Squared,
    Membrane,
    Plate,
    Drumhead,
    Marimba,
    OpenTube,
    ClosedTube,
    Marimba2,
    Bell,
    Djembe,
};
QString toJsonString(ModalModelEnum value);
std::optional<ModalModelEnum> fromJsonString_ModalModelEnum(const QString& value);

enum class ModalCouplingEnum {
    Parallel,
    Serial,
};
QString toJsonString(ModalCouplingEnum value);
std::optional<ModalCouplingEnum> fromJsonString_ModalCouplingEnum(const QString& value);

enum class MidiInstrumentSubtractiveWaveform {
    Saw,
    Square,
    Triangle,
    Sine,
};
QString toJsonString(MidiInstrumentSubtractiveWaveform value);
std::optional<MidiInstrumentSubtractiveWaveform> fromJsonString_MidiInstrumentSubtractiveWaveform(const QString& value);

enum class MidiInstrumentWavetableSubShape {
    Sine,
    Square,
};
QString toJsonString(MidiInstrumentWavetableSubShape value);
std::optional<MidiInstrumentWavetableSubShape> fromJsonString_MidiInstrumentWavetableSubShape(const QString& value);

enum class MidiInstrumentWavetableNoiseType {
    White,
    Pink,
};
QString toJsonString(MidiInstrumentWavetableNoiseType value);
std::optional<MidiInstrumentWavetableNoiseType> fromJsonString_MidiInstrumentWavetableNoiseType(const QString& value);

enum class MidiInstrumentWavetableLfoShape {
    Sine,
    Tri,
    Saw,
    Square,
    Sh,
};
QString toJsonString(MidiInstrumentWavetableLfoShape value);
std::optional<MidiInstrumentWavetableLfoShape> fromJsonString_MidiInstrumentWavetableLfoShape(const QString& value);

enum class MidiWavetableName {
    Prime,
    Bloom,
    Pulse,
    Vox,
    Chime,
    Glitch,
};
QString toJsonString(MidiWavetableName value);
std::optional<MidiWavetableName> fromJsonString_MidiWavetableName(const QString& value);

enum class MidiFilterType {
    Lp12,
    Lp24,
    Bp12,
    Hp12,
    Notch,
    Hp24,
    Bp24,
    None,
};
QString toJsonString(MidiFilterType value);
std::optional<MidiFilterType> fromJsonString_MidiFilterType(const QString& value);

enum class MidiInstrumentBassWaveform {
    Saw,
    Square,
    Triangle,
    Sine,
};
QString toJsonString(MidiInstrumentBassWaveform value);
std::optional<MidiInstrumentBassWaveform> fromJsonString_MidiInstrumentBassWaveform(const QString& value);

enum class MidiInstrumentBassSubShape {
    Sine,
    Square,
};
QString toJsonString(MidiInstrumentBassSubShape value);
std::optional<MidiInstrumentBassSubShape> fromJsonString_MidiInstrumentBassSubShape(const QString& value);

enum class MidiInstrumentDrumKit {
    V_808,
    Uzu,
};
QString toJsonString(MidiInstrumentDrumKit value);
std::optional<MidiInstrumentDrumKit> fromJsonString_MidiInstrumentDrumKit(const QString& value);

enum class MidiInstrumentDrumNoteMap {
    Gm,
    Sequential,
    Dr1,
};
QString toJsonString(MidiInstrumentDrumNoteMap value);
std::optional<MidiInstrumentDrumNoteMap> fromJsonString_MidiInstrumentDrumNoteMap(const QString& value);

enum class MidiDrumTableName {
    Thud,
    Crack,
    Tine,
    Grit,
};
QString toJsonString(MidiDrumTableName value);
std::optional<MidiDrumTableName> fromJsonString_MidiDrumTableName(const QString& value);

enum class ChordQuality {
    Maj,
    Min,
    Dim,
    Aug,
    Sus2,
    Sus4,
    Five,
    Six,
    M6,
    Dom7,
    Maj7,
    M7,
    MMaj7,
    M7b5,
    Dim7,
    Aug7,
    Sus7,
    Add9,
    Madd9,
    Dom9,
    Maj9,
    M9,
    Dom7b9,
    Dom7s9,
    M11,
    Dom11,
    Maj13,
    Dom13,
};
QString toJsonString(ChordQuality value);
std::optional<ChordQuality> fromJsonString_ChordQuality(const QString& value);

enum class AutomationTargetMixerParam {
    VolumeDb,
    Pan,
};
QString toJsonString(AutomationTargetMixerParam value);
std::optional<AutomationTargetMixerParam> fromJsonString_AutomationTargetMixerParam(const QString& value);

enum class TimelineTrackAutomationMode {
    Off,
    Read,
    Touch,
    Latch,
    Write,
};
QString toJsonString(TimelineTrackAutomationMode value);
std::optional<TimelineTrackAutomationMode> fromJsonString_TimelineTrackAutomationMode(const QString& value);

enum class MusicRole {
    Vocals,
    BackingVocals,
    Drums,
    Bass,
    Guitar,
    Keyboard,
    Percussion,
    Strings,
    Synth,
    Fx,
    Brass,
    Woodwinds,
};
QString toJsonString(MusicRole value);
std::optional<MusicRole> fromJsonString_MusicRole(const QString& value);

enum class StepRate {
    V_1,
    V_2,
    V_4,
    V_12,
    V_14,
    V_18,
    V_116,
    V_132,
    V_164,
    V_1T,
    V_2T,
    V_4T,
    V_8T,
    V_16T,
    V_32T,
    V_1D,
    V_2D,
    V_4D,
    V_8D,
    V_16D,
    V_32D,
    V_64D,
};
QString toJsonString(StepRate value);
std::optional<StepRate> fromJsonString_StepRate(const QString& value);

enum class StepPlaybackMode {
    Forward,
    Backward,
    PingPong,
    Pendulum,
    Wander,
    Shuffle,
    Random,
};
QString toJsonString(StepPlaybackMode value);
std::optional<StepPlaybackMode> fromJsonString_StepPlaybackMode(const QString& value);

enum class StepSwingDivision {
    V_18,
    V_116,
};
QString toJsonString(StepSwingDivision value);
std::optional<StepSwingDivision> fromJsonString_StepSwingDivision(const QString& value);

enum class StepPitchSource {
    Off,
    Key,
    Chords,
};
QString toJsonString(StepPitchSource value);
std::optional<StepPitchSource> fromJsonString_StepPitchSource(const QString& value);

enum class StepKeyMode {
    Major,
    Minor,
};
QString toJsonString(StepKeyMode value);
std::optional<StepKeyMode> fromJsonString_StepKeyMode(const QString& value);

enum class StepScaleId {
    Chromatic,
    Major,
    Minor,
    Dorian,
    Mixolydian,
    Phrygian,
    Lydian,
    Locrian,
    HarmMinor,
    MelMinor,
    PhrygDom,
    LydDom,
    Locrian2,
    Altered,
    WholeTone,
    DimHW,
    DimWH,
    MajPent,
    MinPent,
    Blues,
};
QString toJsonString(StepScaleId value);
std::optional<StepScaleId> fromJsonString_StepScaleId(const QString& value);

enum class StepAutomationMode {
    Latch,
    Slide,
};
QString toJsonString(StepAutomationMode value);
std::optional<StepAutomationMode> fromJsonString_StepAutomationMode(const QString& value);

enum class StepRowSort {
    None,
    TypeAsc,
    TypeDesc,
    TypeAndNoteAsc,
    TypeAndNoteDesc,
    TypeAndNameAsc,
    TypeAndNameDesc,
    TypeAndKitPadAsc,
    TypeAndKitPadDesc,
};
QString toJsonString(StepRowSort value);
std::optional<StepRowSort> fromJsonString_StepRowSort(const QString& value);

enum class StepDegree {
    Root,
    V_2nd,
    V_3rd,
    V_4th,
    V_5th,
    V_6th,
    V_7th,
};
QString toJsonString(StepDegree value);
std::optional<StepDegree> fromJsonString_StepDegree(const QString& value);

enum class StepEditMode {
    OnOff,
    Velocity,
    Value,
    Gate,
    Tie,
    Note,
    Octave,
    Repeat,
    Chance,
    Offset,
    StepRate,
    Skip,
    Loop,
};
QString toJsonString(StepEditMode value);
std::optional<StepEditMode> fromJsonString_StepEditMode(const QString& value);

enum class TimelineClipQuantizeGrid {
    V_14,
    V_18,
    V_116,
    V_132,
    V_18T,
    V_116T,
};
QString toJsonString(TimelineClipQuantizeGrid value);
std::optional<TimelineClipQuantizeGrid> fromJsonString_TimelineClipQuantizeGrid(const QString& value);

enum class TimelineClipMediaType {
    Image,
    Video,
    Audio,
    Overlay,
    Text,
    Shape,
    Model3d,
    Group,
    Adjustment,
    Midi,
};
QString toJsonString(TimelineClipMediaType value);
std::optional<TimelineClipMediaType> fromJsonString_TimelineClipMediaType(const QString& value);

enum class TimelineClipSourceType {
    Imported,
    Generated,
};
QString toJsonString(TimelineClipSourceType value);
std::optional<TimelineClipSourceType> fromJsonString_TimelineClipSourceType(const QString& value);

enum class ClipBindingKind {
    Workflow,
    TextToImage,
    ImageToImage,
    TextToVideo,
    ImageToVideo,
    TextToMusic,
    TextToAudio,
};
QString toJsonString(ClipBindingKind value);
std::optional<ClipBindingKind> fromJsonString_ClipBindingKind(const QString& value);

enum class TimelineClipStatus {
    Draft,
    Queued,
    Generating,
    Generated,
    Stale,
    Failed,
    Locked,
    Missing,
};
QString toJsonString(TimelineClipStatus value);
std::optional<TimelineClipStatus> fromJsonString_TimelineClipStatus(const QString& value);

enum class ClipVersionStatus {
    Success,
    Failed,
    Cancelled,
};
QString toJsonString(ClipVersionStatus value);
std::optional<ClipVersionStatus> fromJsonString_ClipVersionStatus(const QString& value);

enum class ClipVersionSource {
    Imported,
    Generated,
    Extended,
    Inpainted,
    ObjectReplace,
    VideoToVideo,
};
QString toJsonString(ClipVersionSource value);
std::optional<ClipVersionSource> fromJsonString_ClipVersionSource(const QString& value);

enum class ProductionDestinationKind {
    TimelineClip,
    StoryboardShot,
    ScriptLine,
};
QString toJsonString(ProductionDestinationKind value);
std::optional<ProductionDestinationKind> fromJsonString_ProductionDestinationKind(const QString& value);

enum class ProductionOperation {
    InitialGeneration,
    NewTake,
    ChangeLineDelivery,
    EditVideo,
};
QString toJsonString(ProductionOperation value);
std::optional<ProductionOperation> fromJsonString_ProductionOperation(const QString& value);

enum class ProductionReferenceKind {
    Product,
    Character,
    Location,
    Style,
};
QString toJsonString(ProductionReferenceKind value);
std::optional<ProductionReferenceKind> fromJsonString_ProductionReferenceKind(const QString& value);

enum class ProductionCandidateResultAudioPlayback {
    Embedded,
    Separate,
};
QString toJsonString(ProductionCandidateResultAudioPlayback value);
std::optional<ProductionCandidateResultAudioPlayback> fromJsonString_ProductionCandidateResultAudioPlayback(const QString& value);

enum class CaptionWordKind {
    Word,
    Filler,
    Pause,
};
QString toJsonString(CaptionWordKind value);
std::optional<CaptionWordKind> fromJsonString_CaptionWordKind(const QString& value);

enum class CaptionWordCue {
    Start,
    Continue,
};
QString toJsonString(CaptionWordCue value);
std::optional<CaptionWordCue> fromJsonString_CaptionWordCue(const QString& value);

enum class ClipVersionLineDeliverySourceContextPace {
    Slow,
    Normal,
    Fast,
};
QString toJsonString(ClipVersionLineDeliverySourceContextPace value);
std::optional<ClipVersionLineDeliverySourceContextPace> fromJsonString_ClipVersionLineDeliverySourceContextPace(const QString& value);

enum class MusicTask {
    Text2music,
    Repaint,
    Lego,
};
QString toJsonString(MusicTask value);
std::optional<MusicTask> fromJsonString_MusicTask(const QString& value);

enum class MusicKeyTonic {
    C,
    CSharp,
    Db,
    D,
    DSharp,
    Eb,
    E,
    F,
    FSharp,
    Gb,
    G,
    GSharp,
    Ab,
    A,
    ASharp,
    Bb,
    B,
};
QString toJsonString(MusicKeyTonic value);
std::optional<MusicKeyTonic> fromJsonString_MusicKeyTonic(const QString& value);

enum class MusicKeyMode {
    Major,
    Minor,
};
QString toJsonString(MusicKeyMode value);
std::optional<MusicKeyMode> fromJsonString_MusicKeyMode(const QString& value);

enum class TimelineClipBlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    ColorDodge,
    ColorBurn,
    HardLight,
    SoftLight,
    Difference,
    Exclusion,
    Add,
};
QString toJsonString(TimelineClipBlendMode value);
std::optional<TimelineClipBlendMode> fromJsonString_TimelineClipBlendMode(const QString& value);

enum class ClipFadeShapeEnum {
    Linear,
    SCurve,
    Plus3dB,
    Minus3dB,
};
QString toJsonString(ClipFadeShapeEnum value);
std::optional<ClipFadeShapeEnum> fromJsonString_ClipFadeShapeEnum(const QString& value);

enum class ClipAudioRole {
    Dialogue,
    Music,
    Sfx,
    Ambience,
};
QString toJsonString(ClipAudioRole value);
std::optional<ClipAudioRole> fromJsonString_ClipAudioRole(const QString& value);

enum class ClipLayoutFlexDirection {
    Row,
    Column,
};
QString toJsonString(ClipLayoutFlexDirection value);
std::optional<ClipLayoutFlexDirection> fromJsonString_ClipLayoutFlexDirection(const QString& value);

enum class ClipLayoutJustifyContent {
    FlexStart,
    FlexEnd,
    Center,
    SpaceBetween,
    SpaceAround,
    SpaceEvenly,
};
QString toJsonString(ClipLayoutJustifyContent value);
std::optional<ClipLayoutJustifyContent> fromJsonString_ClipLayoutJustifyContent(const QString& value);

enum class ClipLayoutAlignItems {
    FlexStart,
    FlexEnd,
    Center,
    Stretch,
    Baseline,
};
QString toJsonString(ClipLayoutAlignItems value);
std::optional<ClipLayoutAlignItems> fromJsonString_ClipLayoutAlignItems(const QString& value);

enum class ClipLayoutFlexWrap {
    Nowrap,
    Wrap,
    WrapReverse,
};
QString toJsonString(ClipLayoutFlexWrap value);
std::optional<ClipLayoutFlexWrap> fromJsonString_ClipLayoutFlexWrap(const QString& value);

enum class ClipFlexItemPosition {
    Relative,
    Absolute,
};
QString toJsonString(ClipFlexItemPosition value);
std::optional<ClipFlexItemPosition> fromJsonString_ClipFlexItemPosition(const QString& value);

enum class EffectMaskMode {
    Add,
    Subtract,
    Intersect,
};
QString toJsonString(EffectMaskMode value);
std::optional<EffectMaskMode> fromJsonString_EffectMaskMode(const QString& value);

enum class ClipStylizeEffectMode {
    RgbSplit,
    RadialBlur,
    ZoomBlur,
    Turbulence,
    Glitch,
    Halftone,
    Dither,
    LightRays,
    LensFlare,
    InnerShadow,
    InnerGlow,
    EdgeHighlight,
    Displacement,
    GradientWipe,
    LightLeakOverlay,
};
QString toJsonString(ClipStylizeEffectMode value);
std::optional<ClipStylizeEffectMode> fromJsonString_ClipStylizeEffectMode(const QString& value);

enum class ClipGeneratorEffectMode {
    Noise,
    Fractal,
    ConicGradient,
    MeshGradient,
    GradientField,
    Particles,
    LightLeak,
    GridPattern,
};
QString toJsonString(ClipGeneratorEffectMode value);
std::optional<ClipGeneratorEffectMode> fromJsonString_ClipGeneratorEffectMode(const QString& value);

enum class ClipTransitionOption0GradientWipeMap {
    Linear,
    Radial,
    Noise,
};
QString toJsonString(ClipTransitionOption0GradientWipeMap value);
std::optional<ClipTransitionOption0GradientWipeMap> fromJsonString_ClipTransitionOption0GradientWipeMap(const QString& value);

enum class ClipTextStyleAlign {
    Left,
    Center,
    Right,
};
QString toJsonString(ClipTextStyleAlign value);
std::optional<ClipTextStyleAlign> fromJsonString_ClipTextStyleAlign(const QString& value);

enum class ClipModel3DCameraMode {
    Orbit,
    Scene,
    Free,
};
QString toJsonString(ClipModel3DCameraMode value);
std::optional<ClipModel3DCameraMode> fromJsonString_ClipModel3DCameraMode(const QString& value);

enum class ClipModel3DStyleLighting {
    Studio,
    Soft,
    Flat,
};
QString toJsonString(ClipModel3DStyleLighting value);
std::optional<ClipModel3DStyleLighting> fromJsonString_ClipModel3DStyleLighting(const QString& value);

enum class ClipModel3DStyleReferencePass {
    Clay,
    Depth,
    Normal,
};
QString toJsonString(ClipModel3DStyleReferencePass value);
std::optional<ClipModel3DStyleReferencePass> fromJsonString_ClipModel3DStyleReferencePass(const QString& value);

enum class ClipAnimationRole {
    In,
    Out,
    Emphasis,
    Loop,
};
QString toJsonString(ClipAnimationRole value);
std::optional<ClipAnimationRole> fromJsonString_ClipAnimationRole(const QString& value);

enum class ClipAnimationBeatScope {
    Clip,
    Sequence,
};
QString toJsonString(ClipAnimationBeatScope value);
std::optional<ClipAnimationBeatScope> fromJsonString_ClipAnimationBeatScope(const QString& value);

enum class CustomClipAnimationTimeBase {
    Clip,
    Source,
};
QString toJsonString(CustomClipAnimationTimeBase value);
std::optional<CustomClipAnimationTimeBase> fromJsonString_CustomClipAnimationTimeBase(const QString& value);

enum class ClipAnimationStaggerFrom {
    Start,
    End,
    Center,
};
QString toJsonString(ClipAnimationStaggerFrom value);
std::optional<ClipAnimationStaggerFrom> fromJsonString_ClipAnimationStaggerFrom(const QString& value);

enum class TimelineClipAnimationLinksItemOption0Target {
    PositionX,
    PositionY,
    Scale,
    Rotation,
    Opacity,
};
QString toJsonString(TimelineClipAnimationLinksItemOption0Target value);
std::optional<TimelineClipAnimationLinksItemOption0Target> fromJsonString_TimelineClipAnimationLinksItemOption0Target(const QString& value);

enum class TimelineClipAnimationLinksItemOption0Source {
    PositionX,
    PositionY,
    Scale,
    Rotation,
    Opacity,
};
QString toJsonString(TimelineClipAnimationLinksItemOption0Source value);
std::optional<TimelineClipAnimationLinksItemOption0Source> fromJsonString_TimelineClipAnimationLinksItemOption0Source(const QString& value);

enum class TimelineClipAnimationLinksItemOption1Target {
    PositionX,
    PositionY,
    Scale,
    Rotation,
    Opacity,
};
QString toJsonString(TimelineClipAnimationLinksItemOption1Target value);
std::optional<TimelineClipAnimationLinksItemOption1Target> fromJsonString_TimelineClipAnimationLinksItemOption1Target(const QString& value);

enum class ClipGeneratedMatteStatus {
    Ready,
    Generating,
    Failed,
};
QString toJsonString(ClipGeneratedMatteStatus value);
std::optional<ClipGeneratedMatteStatus> fromJsonString_ClipGeneratedMatteStatus(const QString& value);

enum class TrackBindingMode {
    Position,
    PositionScale,
    Transform,
    Mask,
    EffectRegion,
    Reframe,
};
QString toJsonString(TrackBindingMode value);
std::optional<TrackBindingMode> fromJsonString_TrackBindingMode(const QString& value);

enum class ClipReframeMode {
    Center,
    Auto,
    Track,
};
QString toJsonString(ClipReframeMode value);
std::optional<ClipReframeMode> fromJsonString_ClipReframeMode(const QString& value);

enum class MidiControllerKind {
    Cc,
    PitchBend,
    ChannelPressure,
    PolyPressure,
};
QString toJsonString(MidiControllerKind value);
std::optional<MidiControllerKind> fromJsonString_MidiControllerKind(const QString& value);

enum class MidiControllerLaneInterpolation {
    Linear,
    Step,
};
QString toJsonString(MidiControllerLaneInterpolation value);
std::optional<MidiControllerLaneInterpolation> fromJsonString_MidiControllerLaneInterpolation(const QString& value);

enum class ClipHarmonyStyle {
    Off,
    Arp,
    Comp,
};
QString toJsonString(ClipHarmonyStyle value);
std::optional<ClipHarmonyStyle> fromJsonString_ClipHarmonyStyle(const QString& value);

enum class ClipHarmonyInput {
    Chords,
    Notes,
};
QString toJsonString(ClipHarmonyInput value);
std::optional<ClipHarmonyInput> fromJsonString_ClipHarmonyInput(const QString& value);

enum class ClipHarmonyOrder {
    Up,
    Down,
    Updown,
    Played,
    Random,
};
QString toJsonString(ClipHarmonyOrder value);
std::optional<ClipHarmonyOrder> fromJsonString_ClipHarmonyOrder(const QString& value);

enum class ClipHarmonyStrumDirection {
    Up,
    Down,
    Alt,
};
QString toJsonString(ClipHarmonyStrumDirection value);
std::optional<ClipHarmonyStrumDirection> fromJsonString_ClipHarmonyStrumDirection(const QString& value);

enum class ClipHarmonyVoicing {
    Close,
    Drop2,
    Drop24,
    Open,
};
QString toJsonString(ClipHarmonyVoicing value);
std::optional<ClipHarmonyVoicing> fromJsonString_ClipHarmonyVoicing(const QString& value);

enum class ClipHarmonyScale {
    Off,
    Key,
    Chords,
};
QString toJsonString(ClipHarmonyScale value);
std::optional<ClipHarmonyScale> fromJsonString_ClipHarmonyScale(const QString& value);

enum class ClipHarmonyScaleType {
    Auto,
    Major,
    Minor,
    Dorian,
    Mixolydian,
    Phrygian,
    Lydian,
    Locrian,
    HarmMinor,
    MelMinor,
    PhrygDom,
    LydDom,
    Locrian2,
    Altered,
    WholeTone,
    DimHW,
    DimWH,
    MajPent,
    MinPent,
    Blues,
};
QString toJsonString(ClipHarmonyScaleType value);
std::optional<ClipHarmonyScaleType> fromJsonString_ClipHarmonyScaleType(const QString& value);

enum class TimelineDocumentStoryboardMaterializationsItemStage {
    Layout,
    Finished,
};
QString toJsonString(TimelineDocumentStoryboardMaterializationsItemStage value);
std::optional<TimelineDocumentStoryboardMaterializationsItemStage> fromJsonString_TimelineDocumentStoryboardMaterializationsItemStage(const QString& value);

enum class TimelineSetupStage {
    Idea,
    Format,
    Review,
    Look,
    Done,
};
QString toJsonString(TimelineSetupStage value);
std::optional<TimelineSetupStage> fromJsonString_TimelineSetupStage(const QString& value);

enum class CreativeContextOriginDocumentKind {
    Timeline,
    Storyboard,
    Script,
};
QString toJsonString(CreativeContextOriginDocumentKind value);
std::optional<CreativeContextOriginDocumentKind> fromJsonString_CreativeContextOriginDocumentKind(const QString& value);

enum class TimelineSetupPreparedGenerationStatus {
    Unsubmitted,
    Prepared,
    Submitted,
};
QString toJsonString(TimelineSetupPreparedGenerationStatus value);
std::optional<TimelineSetupPreparedGenerationStatus> fromJsonString_TimelineSetupPreparedGenerationStatus(const QString& value);

enum class TimelineSetupPreparedGenerationRequestsItemKind {
    Video,
    Voiceover,
    Music,
};
QString toJsonString(TimelineSetupPreparedGenerationRequestsItemKind value);
std::optional<TimelineSetupPreparedGenerationRequestsItemKind> fromJsonString_TimelineSetupPreparedGenerationRequestsItemKind(const QString& value);

enum class ProductionEditorialPurpose {
    Hook,
    Problem,
    Demonstration,
    Proof,
    Cta,
    Story,
};
QString toJsonString(ProductionEditorialPurpose value);
std::optional<ProductionEditorialPurpose> fromJsonString_ProductionEditorialPurpose(const QString& value);

enum class ProductionVisualTreatment {
    ActorToCamera,
    ProductCloseUp,
    LifestyleBRoll,
    GeneratedScene,
};
QString toJsonString(ProductionVisualTreatment value);
std::optional<ProductionVisualTreatment> fromJsonString_ProductionVisualTreatment(const QString& value);

enum class ProductionSpeechMode {
    None,
    OffCamera,
    OnCamera,
};
QString toJsonString(ProductionSpeechMode value);
std::optional<ProductionSpeechMode> fromJsonString_ProductionSpeechMode(const QString& value);

enum class ProductionMediaStrategy {
    StillMotionGraphics,
    Hybrid,
    GeneratedVideo,
};
QString toJsonString(ProductionMediaStrategy value);
std::optional<ProductionMediaStrategy> fromJsonString_ProductionMediaStrategy(const QString& value);

enum class ProductionProtectedContentKind {
    Product,
    Logo,
    ExactText,
    BrandColor,
    SourceAsset,
};
QString toJsonString(ProductionProtectedContentKind value);
std::optional<ProductionProtectedContentKind> fromJsonString_ProductionProtectedContentKind(const QString& value);

enum class ProductionProtectedTransformation {
    Position,
    Scale,
    Crop,
    Rotate,
    Mask,
    Opacity,
    Composite,
};
QString toJsonString(ProductionProtectedTransformation value);
std::optional<ProductionProtectedTransformation> fromJsonString_ProductionProtectedTransformation(const QString& value);

enum class MediaTrackKind {
    Point,
    Box,
    Quad,
    Mask,
};
QString toJsonString(MediaTrackKind value);
std::optional<MediaTrackKind> fromJsonString_MediaTrackKind(const QString& value);

enum class MediaTrackStatus {
    Ready,
    Generating,
    Stale,
    Failed,
};
QString toJsonString(MediaTrackStatus value);
std::optional<MediaTrackStatus> fromJsonString_MediaTrackStatus(const QString& value);

enum class TimelineSequenceResponseStoryboardMaterializationsItemStage {
    Layout,
    Finished,
};
QString toJsonString(TimelineSequenceResponseStoryboardMaterializationsItemStage value);
std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> fromJsonString_TimelineSequenceResponseStoryboardMaterializationsItemStage(const QString& value);

struct TrackGainEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, GainDb = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackGainEffect&) const = default;
    TrackGainEffect withId(QString value) const { TrackGainEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackGainEffect withType(QString value) const { TrackGainEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackGainEffect withEnabled(bool value) const { TrackGainEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackGainEffect withGainDb(double value) const { TrackGainEffect copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static TrackGainEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct TrackEq3Effect {
    QString id{};
    QString type{};
    bool enabled{};
    double lowFreq{};
    double lowGainDb{};
    double midFreq{};
    double midQ{};
    double midGainDb{};
    double highFreq{};
    double highGainDb{};
    QJsonObject extras;
    std::bitset<10> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, LowFreq = 3, LowGainDb = 4, MidFreq = 5, MidQ = 6, MidGainDb = 7, HighFreq = 8, HighGainDb = 9 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackEq3Effect&) const = default;
    TrackEq3Effect withId(QString value) const { TrackEq3Effect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackEq3Effect withType(QString value) const { TrackEq3Effect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackEq3Effect withEnabled(bool value) const { TrackEq3Effect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackEq3Effect withLowFreq(double value) const { TrackEq3Effect copy = *this; copy.lowFreq = std::move(value); copy.setOmitted(Field::LowFreq, false); dropExtrasKey(copy.extras, QStringLiteral("lowFreq")); return copy; }
    TrackEq3Effect withLowGainDb(double value) const { TrackEq3Effect copy = *this; copy.lowGainDb = std::move(value); copy.setOmitted(Field::LowGainDb, false); dropExtrasKey(copy.extras, QStringLiteral("lowGainDb")); return copy; }
    TrackEq3Effect withMidFreq(double value) const { TrackEq3Effect copy = *this; copy.midFreq = std::move(value); copy.setOmitted(Field::MidFreq, false); dropExtrasKey(copy.extras, QStringLiteral("midFreq")); return copy; }
    TrackEq3Effect withMidQ(double value) const { TrackEq3Effect copy = *this; copy.midQ = std::move(value); copy.setOmitted(Field::MidQ, false); dropExtrasKey(copy.extras, QStringLiteral("midQ")); return copy; }
    TrackEq3Effect withMidGainDb(double value) const { TrackEq3Effect copy = *this; copy.midGainDb = std::move(value); copy.setOmitted(Field::MidGainDb, false); dropExtrasKey(copy.extras, QStringLiteral("midGainDb")); return copy; }
    TrackEq3Effect withHighFreq(double value) const { TrackEq3Effect copy = *this; copy.highFreq = std::move(value); copy.setOmitted(Field::HighFreq, false); dropExtrasKey(copy.extras, QStringLiteral("highFreq")); return copy; }
    TrackEq3Effect withHighGainDb(double value) const { TrackEq3Effect copy = *this; copy.highGainDb = std::move(value); copy.setOmitted(Field::HighGainDb, false); dropExtrasKey(copy.extras, QStringLiteral("highGainDb")); return copy; }

    static TrackEq3Effect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double lowFreqOr(double fallback_ = 0) const { return has(Field::LowFreq) ? double(lowFreq) : extras.value(QLatin1StringView("lowFreq")).toDouble(fallback_); }
    double lowGainDbOr(double fallback_ = 0) const { return has(Field::LowGainDb) ? double(lowGainDb) : extras.value(QLatin1StringView("lowGainDb")).toDouble(fallback_); }
    double midFreqOr(double fallback_ = 0) const { return has(Field::MidFreq) ? double(midFreq) : extras.value(QLatin1StringView("midFreq")).toDouble(fallback_); }
    double midQOr(double fallback_ = 0) const { return has(Field::MidQ) ? double(midQ) : extras.value(QLatin1StringView("midQ")).toDouble(fallback_); }
    double midGainDbOr(double fallback_ = 0) const { return has(Field::MidGainDb) ? double(midGainDb) : extras.value(QLatin1StringView("midGainDb")).toDouble(fallback_); }
    double highFreqOr(double fallback_ = 0) const { return has(Field::HighFreq) ? double(highFreq) : extras.value(QLatin1StringView("highFreq")).toDouble(fallback_); }
    double highGainDbOr(double fallback_ = 0) const { return has(Field::HighGainDb) ? double(highGainDb) : extras.value(QLatin1StringView("highGainDb")).toDouble(fallback_); }
};

struct TrackFilterEffect {
    QString id{};
    QString type{};
    bool enabled{};
    TrackFilterEffectMode mode{};
    double frequency{};
    double q{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Mode = 3, Frequency = 4, Q = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackFilterEffect&) const = default;
    TrackFilterEffect withId(QString value) const { TrackFilterEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackFilterEffect withType(QString value) const { TrackFilterEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackFilterEffect withEnabled(bool value) const { TrackFilterEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackFilterEffect withMode(TrackFilterEffectMode value) const { TrackFilterEffect copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }
    TrackFilterEffect withFrequency(double value) const { TrackFilterEffect copy = *this; copy.frequency = std::move(value); copy.setOmitted(Field::Frequency, false); dropExtrasKey(copy.extras, QStringLiteral("frequency")); return copy; }
    TrackFilterEffect withQ(double value) const { TrackFilterEffect copy = *this; copy.q = std::move(value); copy.setOmitted(Field::Q, false); dropExtrasKey(copy.extras, QStringLiteral("q")); return copy; }

    static TrackFilterEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    double frequencyOr(double fallback_ = 0) const { return has(Field::Frequency) ? double(frequency) : extras.value(QLatin1StringView("frequency")).toDouble(fallback_); }
    double qOr(double fallback_ = 0) const { return has(Field::Q) ? double(q) : extras.value(QLatin1StringView("q")).toDouble(fallback_); }
};

struct TrackCompressorEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double thresholdDb{};
    double ratio{};
    double attackMs{};
    double releaseMs{};
    double kneeDb{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, ThresholdDb = 3, Ratio = 4, AttackMs = 5, ReleaseMs = 6, KneeDb = 7 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackCompressorEffect&) const = default;
    TrackCompressorEffect withId(QString value) const { TrackCompressorEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackCompressorEffect withType(QString value) const { TrackCompressorEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackCompressorEffect withEnabled(bool value) const { TrackCompressorEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackCompressorEffect withThresholdDb(double value) const { TrackCompressorEffect copy = *this; copy.thresholdDb = std::move(value); copy.setOmitted(Field::ThresholdDb, false); dropExtrasKey(copy.extras, QStringLiteral("thresholdDb")); return copy; }
    TrackCompressorEffect withRatio(double value) const { TrackCompressorEffect copy = *this; copy.ratio = std::move(value); copy.setOmitted(Field::Ratio, false); dropExtrasKey(copy.extras, QStringLiteral("ratio")); return copy; }
    TrackCompressorEffect withAttackMs(double value) const { TrackCompressorEffect copy = *this; copy.attackMs = std::move(value); copy.setOmitted(Field::AttackMs, false); dropExtrasKey(copy.extras, QStringLiteral("attackMs")); return copy; }
    TrackCompressorEffect withReleaseMs(double value) const { TrackCompressorEffect copy = *this; copy.releaseMs = std::move(value); copy.setOmitted(Field::ReleaseMs, false); dropExtrasKey(copy.extras, QStringLiteral("releaseMs")); return copy; }
    TrackCompressorEffect withKneeDb(double value) const { TrackCompressorEffect copy = *this; copy.kneeDb = std::move(value); copy.setOmitted(Field::KneeDb, false); dropExtrasKey(copy.extras, QStringLiteral("kneeDb")); return copy; }

    static TrackCompressorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double thresholdDbOr(double fallback_ = 0) const { return has(Field::ThresholdDb) ? double(thresholdDb) : extras.value(QLatin1StringView("thresholdDb")).toDouble(fallback_); }
    double ratioOr(double fallback_ = 0) const { return has(Field::Ratio) ? double(ratio) : extras.value(QLatin1StringView("ratio")).toDouble(fallback_); }
    double attackMsOr(double fallback_ = 0) const { return has(Field::AttackMs) ? double(attackMs) : extras.value(QLatin1StringView("attackMs")).toDouble(fallback_); }
    double releaseMsOr(double fallback_ = 0) const { return has(Field::ReleaseMs) ? double(releaseMs) : extras.value(QLatin1StringView("releaseMs")).toDouble(fallback_); }
    double kneeDbOr(double fallback_ = 0) const { return has(Field::KneeDb) ? double(kneeDb) : extras.value(QLatin1StringView("kneeDb")).toDouble(fallback_); }
};

struct TrackFableEffect {
    QString id{};
    QString type{};
    bool enabled{};
    TrackFableEffectKind kind{};
    QJsonValue params{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Kind = 3, Params = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackFableEffect&) const = default;
    TrackFableEffect withId(QString value) const { TrackFableEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackFableEffect withType(QString value) const { TrackFableEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackFableEffect withEnabled(bool value) const { TrackFableEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackFableEffect withKind(TrackFableEffectKind value) const { TrackFableEffect copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    TrackFableEffect withParams(QJsonValue value) const { TrackFableEffect copy = *this; copy.params = std::move(value); copy.setOmitted(Field::Params, false); dropExtrasKey(copy.extras, QStringLiteral("params")); return copy; }

    static TrackFableEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
};

struct VstPluginRef {
    QString uid{};
    QString name{};
    QString vendor{};
    QString path{};
    std::optional<VstPluginFormat> format{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Uid = 0, Name = 1, Vendor = 2, Path = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const VstPluginRef&) const = default;
    VstPluginRef withUid(QString value) const { VstPluginRef copy = *this; copy.uid = std::move(value); copy.setOmitted(Field::Uid, false); dropExtrasKey(copy.extras, QStringLiteral("uid")); return copy; }
    VstPluginRef withName(QString value) const { VstPluginRef copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    VstPluginRef withVendor(QString value) const { VstPluginRef copy = *this; copy.vendor = std::move(value); copy.setOmitted(Field::Vendor, false); dropExtrasKey(copy.extras, QStringLiteral("vendor")); return copy; }
    VstPluginRef withPath(QString value) const { VstPluginRef copy = *this; copy.path = std::move(value); copy.setOmitted(Field::Path, false); dropExtrasKey(copy.extras, QStringLiteral("path")); return copy; }

    static VstPluginRef fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString uidOr(const QString& fallback_ = {}) const { return has(Field::Uid) ? QString(uid) : extras.value(QLatin1StringView("uid")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString vendorOr(const QString& fallback_ = {}) const { return has(Field::Vendor) ? QString(vendor) : extras.value(QLatin1StringView("vendor")).toString(fallback_); }
    QString pathOr(const QString& fallback_ = {}) const { return has(Field::Path) ? QString(path) : extras.value(QLatin1StringView("path")).toString(fallback_); }
    QString formatOr(const QString& fallback_ = {}) const { return format.has_value() ? QString(toJsonString(*format)) : extras.value(QLatin1StringView("format")).toString(fallback_); }
};

struct TrackVstEffect {
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<Box<VstPluginRef>> plugin{};
    std::optional<Box<QString>> state{};
    double wet{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Plugin = 3, State = 4, Wet = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackVstEffect&) const = default;
    TrackVstEffect withId(QString value) const { TrackVstEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackVstEffect withType(QString value) const { TrackVstEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackVstEffect withEnabled(bool value) const { TrackVstEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackVstEffect withPlugin(std::optional<Box<VstPluginRef>> value) const { TrackVstEffect copy = *this; copy.plugin = std::move(value); copy.setOmitted(Field::Plugin, false); dropExtrasKey(copy.extras, QStringLiteral("plugin")); return copy; }
    TrackVstEffect withState(std::optional<QString> value) const { TrackVstEffect copy = *this; if (!value.has_value()) { copy.state = std::nullopt; } else if (!state.has_value() || state->get() != *value) { copy.state = Box<QString>(std::move(*value)); } copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    TrackVstEffect withState(const Box<QString>& value) const { TrackVstEffect copy = *this; if (!state.has_value() || state->get() != value.get()) { copy.state = value; } copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    TrackVstEffect withWet(double value) const { TrackVstEffect copy = *this; copy.wet = std::move(value); copy.setOmitted(Field::Wet, false); dropExtrasKey(copy.extras, QStringLiteral("wet")); return copy; }

    static TrackVstEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString stateOr(const QString& fallback_ = {}) const { return has(Field::State) && state.has_value() ? QString((*state).get()) : extras.value(QLatin1StringView("state")).toString(fallback_); }
    double wetOr(double fallback_ = 0) const { return has(Field::Wet) ? double(wet) : extras.value(QLatin1StringView("wet")).toDouble(fallback_); }
};

struct TrackColorCorrectionEffect {
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    QString id{};
    QString type{};
    bool enabled{};
    double brightness{};
    double contrast{};
    double saturation{};
    double hue{};
    double temperature{};
    double tint{};
    double shadows{};
    double highlights{};
    QJsonObject extras;
    std::bitset<11> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Brightness = 3, Contrast = 4, Saturation = 5, Hue = 6, Temperature = 7, Tint = 8, Shadows = 9, Highlights = 10 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackColorCorrectionEffect&) const = default;
    TrackColorCorrectionEffect withId(QString value) const { TrackColorCorrectionEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackColorCorrectionEffect withType(QString value) const { TrackColorCorrectionEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackColorCorrectionEffect withEnabled(bool value) const { TrackColorCorrectionEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackColorCorrectionEffect withBrightness(double value) const { TrackColorCorrectionEffect copy = *this; copy.brightness = std::move(value); copy.setOmitted(Field::Brightness, false); dropExtrasKey(copy.extras, QStringLiteral("brightness")); return copy; }
    TrackColorCorrectionEffect withContrast(double value) const { TrackColorCorrectionEffect copy = *this; copy.contrast = std::move(value); copy.setOmitted(Field::Contrast, false); dropExtrasKey(copy.extras, QStringLiteral("contrast")); return copy; }
    TrackColorCorrectionEffect withSaturation(double value) const { TrackColorCorrectionEffect copy = *this; copy.saturation = std::move(value); copy.setOmitted(Field::Saturation, false); dropExtrasKey(copy.extras, QStringLiteral("saturation")); return copy; }
    TrackColorCorrectionEffect withHue(double value) const { TrackColorCorrectionEffect copy = *this; copy.hue = std::move(value); copy.setOmitted(Field::Hue, false); dropExtrasKey(copy.extras, QStringLiteral("hue")); return copy; }
    TrackColorCorrectionEffect withTemperature(double value) const { TrackColorCorrectionEffect copy = *this; copy.temperature = std::move(value); copy.setOmitted(Field::Temperature, false); dropExtrasKey(copy.extras, QStringLiteral("temperature")); return copy; }
    TrackColorCorrectionEffect withTint(double value) const { TrackColorCorrectionEffect copy = *this; copy.tint = std::move(value); copy.setOmitted(Field::Tint, false); dropExtrasKey(copy.extras, QStringLiteral("tint")); return copy; }
    TrackColorCorrectionEffect withShadows(double value) const { TrackColorCorrectionEffect copy = *this; copy.shadows = std::move(value); copy.setOmitted(Field::Shadows, false); dropExtrasKey(copy.extras, QStringLiteral("shadows")); return copy; }
    TrackColorCorrectionEffect withHighlights(double value) const { TrackColorCorrectionEffect copy = *this; copy.highlights = std::move(value); copy.setOmitted(Field::Highlights, false); dropExtrasKey(copy.extras, QStringLiteral("highlights")); return copy; }

    static TrackColorCorrectionEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double exposureOr(double fallback_ = 0) const { return exposure.has_value() ? double(*exposure) : extras.value(QLatin1StringView("exposure")).toDouble(fallback_); }
    double rolloffOr(double fallback_ = 0) const { return rolloff.has_value() ? double(*rolloff) : extras.value(QLatin1StringView("rolloff")).toDouble(fallback_); }
    double whitesOr(double fallback_ = 0) const { return whites.has_value() ? double(*whites) : extras.value(QLatin1StringView("whites")).toDouble(fallback_); }
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double brightnessOr(double fallback_ = 0) const { return has(Field::Brightness) ? double(brightness) : extras.value(QLatin1StringView("brightness")).toDouble(fallback_); }
    double contrastOr(double fallback_ = 0) const { return has(Field::Contrast) ? double(contrast) : extras.value(QLatin1StringView("contrast")).toDouble(fallback_); }
    double saturationOr(double fallback_ = 0) const { return has(Field::Saturation) ? double(saturation) : extras.value(QLatin1StringView("saturation")).toDouble(fallback_); }
    double hueOr(double fallback_ = 0) const { return has(Field::Hue) ? double(hue) : extras.value(QLatin1StringView("hue")).toDouble(fallback_); }
    double temperatureOr(double fallback_ = 0) const { return has(Field::Temperature) ? double(temperature) : extras.value(QLatin1StringView("temperature")).toDouble(fallback_); }
    double tintOr(double fallback_ = 0) const { return has(Field::Tint) ? double(tint) : extras.value(QLatin1StringView("tint")).toDouble(fallback_); }
    double shadowsOr(double fallback_ = 0) const { return has(Field::Shadows) ? double(shadows) : extras.value(QLatin1StringView("shadows")).toDouble(fallback_); }
    double highlightsOr(double fallback_ = 0) const { return has(Field::Highlights) ? double(highlights) : extras.value(QLatin1StringView("highlights")).toDouble(fallback_); }
};

struct TrackVideoBlurEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Radius = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackVideoBlurEffect&) const = default;
    TrackVideoBlurEffect withId(QString value) const { TrackVideoBlurEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackVideoBlurEffect withType(QString value) const { TrackVideoBlurEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackVideoBlurEffect withEnabled(bool value) const { TrackVideoBlurEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackVideoBlurEffect withRadius(double value) const { TrackVideoBlurEffect copy = *this; copy.radius = std::move(value); copy.setOmitted(Field::Radius, false); dropExtrasKey(copy.extras, QStringLiteral("radius")); return copy; }

    static TrackVideoBlurEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double radiusOr(double fallback_ = 0) const { return has(Field::Radius) ? double(radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
};

struct TrackSharpenEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    double threshold{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Amount = 3, Threshold = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackSharpenEffect&) const = default;
    TrackSharpenEffect withId(QString value) const { TrackSharpenEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackSharpenEffect withType(QString value) const { TrackSharpenEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackSharpenEffect withEnabled(bool value) const { TrackSharpenEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackSharpenEffect withAmount(double value) const { TrackSharpenEffect copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }
    TrackSharpenEffect withThreshold(double value) const { TrackSharpenEffect copy = *this; copy.threshold = std::move(value); copy.setOmitted(Field::Threshold, false); dropExtrasKey(copy.extras, QStringLiteral("threshold")); return copy; }

    static TrackSharpenEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    double thresholdOr(double fallback_ = 0) const { return has(Field::Threshold) ? double(threshold) : extras.value(QLatin1StringView("threshold")).toDouble(fallback_); }
};

struct TrackVignetteEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double intensity{};
    double radius{};
    double softness{};
    std::optional<double> centerX{};
    std::optional<double> centerY{};
    std::optional<double> roundness{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Intensity = 3, Radius = 4, Softness = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackVignetteEffect&) const = default;
    TrackVignetteEffect withId(QString value) const { TrackVignetteEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackVignetteEffect withType(QString value) const { TrackVignetteEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackVignetteEffect withEnabled(bool value) const { TrackVignetteEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackVignetteEffect withIntensity(double value) const { TrackVignetteEffect copy = *this; copy.intensity = std::move(value); copy.setOmitted(Field::Intensity, false); dropExtrasKey(copy.extras, QStringLiteral("intensity")); return copy; }
    TrackVignetteEffect withRadius(double value) const { TrackVignetteEffect copy = *this; copy.radius = std::move(value); copy.setOmitted(Field::Radius, false); dropExtrasKey(copy.extras, QStringLiteral("radius")); return copy; }
    TrackVignetteEffect withSoftness(double value) const { TrackVignetteEffect copy = *this; copy.softness = std::move(value); copy.setOmitted(Field::Softness, false); dropExtrasKey(copy.extras, QStringLiteral("softness")); return copy; }

    static TrackVignetteEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double intensityOr(double fallback_ = 0) const { return has(Field::Intensity) ? double(intensity) : extras.value(QLatin1StringView("intensity")).toDouble(fallback_); }
    double radiusOr(double fallback_ = 0) const { return has(Field::Radius) ? double(radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
    double softnessOr(double fallback_ = 0) const { return has(Field::Softness) ? double(softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    double centerXOr(double fallback_ = 0) const { return centerX.has_value() ? double(*centerX) : extras.value(QLatin1StringView("centerX")).toDouble(fallback_); }
    double centerYOr(double fallback_ = 0) const { return centerY.has_value() ? double(*centerY) : extras.value(QLatin1StringView("centerY")).toDouble(fallback_); }
    double roundnessOr(double fallback_ = 0) const { return roundness.has_value() ? double(*roundness) : extras.value(QLatin1StringView("roundness")).toDouble(fallback_); }
};

struct TrackChromaKeyEffect {
    QString id{};
    QString type{};
    bool enabled{};
    QString keyColor{};
    double tolerance{};
    double softness{};
    double spill{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, KeyColor = 3, Tolerance = 4, Softness = 5, Spill = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackChromaKeyEffect&) const = default;
    TrackChromaKeyEffect withId(QString value) const { TrackChromaKeyEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TrackChromaKeyEffect withType(QString value) const { TrackChromaKeyEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TrackChromaKeyEffect withEnabled(bool value) const { TrackChromaKeyEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    TrackChromaKeyEffect withKeyColor(QString value) const { TrackChromaKeyEffect copy = *this; copy.keyColor = std::move(value); copy.setOmitted(Field::KeyColor, false); dropExtrasKey(copy.extras, QStringLiteral("keyColor")); return copy; }
    TrackChromaKeyEffect withTolerance(double value) const { TrackChromaKeyEffect copy = *this; copy.tolerance = std::move(value); copy.setOmitted(Field::Tolerance, false); dropExtrasKey(copy.extras, QStringLiteral("tolerance")); return copy; }
    TrackChromaKeyEffect withSoftness(double value) const { TrackChromaKeyEffect copy = *this; copy.softness = std::move(value); copy.setOmitted(Field::Softness, false); dropExtrasKey(copy.extras, QStringLiteral("softness")); return copy; }
    TrackChromaKeyEffect withSpill(double value) const { TrackChromaKeyEffect copy = *this; copy.spill = std::move(value); copy.setOmitted(Field::Spill, false); dropExtrasKey(copy.extras, QStringLiteral("spill")); return copy; }

    static TrackChromaKeyEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString keyColorOr(const QString& fallback_ = {}) const { return has(Field::KeyColor) ? QString(keyColor) : extras.value(QLatin1StringView("keyColor")).toString(fallback_); }
    double toleranceOr(double fallback_ = 0) const { return has(Field::Tolerance) ? double(tolerance) : extras.value(QLatin1StringView("tolerance")).toDouble(fallback_); }
    double softnessOr(double fallback_ = 0) const { return has(Field::Softness) ? double(softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    double spillOr(double fallback_ = 0) const { return has(Field::Spill) ? double(spill) : extras.value(QLatin1StringView("spill")).toDouble(fallback_); }
};

using TrackEffect = std::variant<TrackGainEffect, TrackEq3Effect, TrackFilterEffect, TrackCompressorEffect, TrackFableEffect, TrackVstEffect, TrackColorCorrectionEffect, TrackVideoBlurEffect, TrackSharpenEffect, TrackVignetteEffect, TrackChromaKeyEffect, QJsonValue>;
TrackEffect fromJson_TrackEffect(const QJsonValue& val);
QJsonValue toJson_TrackEffect(const TrackEffect& val);

struct JuceMidiInstrument {
    QString type{};
    JuceMidiInstrumentDevice device{};
    Box<QString> state{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Device = 1, State = 2, GainDb = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const JuceMidiInstrument&) const = default;
    JuceMidiInstrument withType(QString value) const { JuceMidiInstrument copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    JuceMidiInstrument withDevice(JuceMidiInstrumentDevice value) const { JuceMidiInstrument copy = *this; copy.device = std::move(value); copy.setOmitted(Field::Device, false); dropExtrasKey(copy.extras, QStringLiteral("device")); return copy; }
    JuceMidiInstrument withState(QString value) const { JuceMidiInstrument copy = *this; if (state.get() != value) { copy.state = Box<QString>(std::move(value)); } copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    JuceMidiInstrument withState(const Box<QString>& value) const { JuceMidiInstrument copy = *this; if (state.get() != value.get()) { copy.state = value; } copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    JuceMidiInstrument withGainDb(double value) const { JuceMidiInstrument copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static JuceMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString deviceOr(const QString& fallback_ = {}) const { return has(Field::Device) ? QString(toJsonString(device)) : extras.value(QLatin1StringView("device")).toString(fallback_); }
    QString stateOr(const QString& fallback_ = {}) const { return has(Field::State) ? QString((state).get()) : extras.value(QLatin1StringView("state")).toString(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct SamplerZone {
    QString id{};
    QString name{};
    QString assetId{};
    std::optional<QString> mediaPath{};
    int64_t rootNote{};
    int64_t lowNote{};
    int64_t highNote{};
    std::optional<int64_t> lowVelocity{};
    std::optional<int64_t> highVelocity{};
    double gainDb{};
    std::optional<double> pan{};
    std::optional<double> tuneCents{};
    std::optional<SamplerLoopMode> loopMode{};
    std::optional<double> loopStart{};
    std::optional<double> loopEnd{};
    std::optional<double> loopCrossfadeMs{};
    std::optional<QString> releaseAssetId{};
    std::optional<QString> releaseMediaPath{};
    std::optional<double> releaseGainDb{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Name = 1, AssetId = 2, RootNote = 3, LowNote = 4, HighNote = 5, GainDb = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const SamplerZone&) const = default;
    SamplerZone withId(QString value) const { SamplerZone copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    SamplerZone withName(QString value) const { SamplerZone copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    SamplerZone withAssetId(QString value) const { SamplerZone copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    SamplerZone withRootNote(int64_t value) const { SamplerZone copy = *this; copy.rootNote = std::move(value); copy.setOmitted(Field::RootNote, false); dropExtrasKey(copy.extras, QStringLiteral("rootNote")); return copy; }
    SamplerZone withLowNote(int64_t value) const { SamplerZone copy = *this; copy.lowNote = std::move(value); copy.setOmitted(Field::LowNote, false); dropExtrasKey(copy.extras, QStringLiteral("lowNote")); return copy; }
    SamplerZone withHighNote(int64_t value) const { SamplerZone copy = *this; copy.highNote = std::move(value); copy.setOmitted(Field::HighNote, false); dropExtrasKey(copy.extras, QStringLiteral("highNote")); return copy; }
    SamplerZone withGainDb(double value) const { SamplerZone copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static SamplerZone fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString mediaPathOr(const QString& fallback_ = {}) const { return mediaPath.has_value() ? QString(*mediaPath) : extras.value(QLatin1StringView("mediaPath")).toString(fallback_); }
    int64_t rootNoteOr(int64_t fallback_ = 0) const { return has(Field::RootNote) ? int64_t(rootNote) : static_cast<int64_t>(extras.value(QLatin1StringView("rootNote")).toInteger(fallback_)); }
    int64_t lowNoteOr(int64_t fallback_ = 0) const { return has(Field::LowNote) ? int64_t(lowNote) : static_cast<int64_t>(extras.value(QLatin1StringView("lowNote")).toInteger(fallback_)); }
    int64_t highNoteOr(int64_t fallback_ = 0) const { return has(Field::HighNote) ? int64_t(highNote) : static_cast<int64_t>(extras.value(QLatin1StringView("highNote")).toInteger(fallback_)); }
    int64_t lowVelocityOr(int64_t fallback_ = 0) const { return lowVelocity.has_value() ? int64_t(*lowVelocity) : static_cast<int64_t>(extras.value(QLatin1StringView("lowVelocity")).toInteger(fallback_)); }
    int64_t highVelocityOr(int64_t fallback_ = 0) const { return highVelocity.has_value() ? int64_t(*highVelocity) : static_cast<int64_t>(extras.value(QLatin1StringView("highVelocity")).toInteger(fallback_)); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
    double panOr(double fallback_ = 0) const { return pan.has_value() ? double(*pan) : extras.value(QLatin1StringView("pan")).toDouble(fallback_); }
    double tuneCentsOr(double fallback_ = 0) const { return tuneCents.has_value() ? double(*tuneCents) : extras.value(QLatin1StringView("tuneCents")).toDouble(fallback_); }
    QString loopModeOr(const QString& fallback_ = {}) const { return loopMode.has_value() ? QString(toJsonString(*loopMode)) : extras.value(QLatin1StringView("loopMode")).toString(fallback_); }
    double loopStartOr(double fallback_ = 0) const { return loopStart.has_value() ? double(*loopStart) : extras.value(QLatin1StringView("loopStart")).toDouble(fallback_); }
    double loopEndOr(double fallback_ = 0) const { return loopEnd.has_value() ? double(*loopEnd) : extras.value(QLatin1StringView("loopEnd")).toDouble(fallback_); }
    double loopCrossfadeMsOr(double fallback_ = 0) const { return loopCrossfadeMs.has_value() ? double(*loopCrossfadeMs) : extras.value(QLatin1StringView("loopCrossfadeMs")).toDouble(fallback_); }
    QString releaseAssetIdOr(const QString& fallback_ = {}) const { return releaseAssetId.has_value() ? QString(*releaseAssetId) : extras.value(QLatin1StringView("releaseAssetId")).toString(fallback_); }
    QString releaseMediaPathOr(const QString& fallback_ = {}) const { return releaseMediaPath.has_value() ? QString(*releaseMediaPath) : extras.value(QLatin1StringView("releaseMediaPath")).toString(fallback_); }
    double releaseGainDbOr(double fallback_ = 0) const { return releaseGainDb.has_value() ? double(*releaseGainDb) : extras.value(QLatin1StringView("releaseGainDb")).toDouble(fallback_); }
};

struct SamplerMidiInstrument {
    QString type{};
    List<SamplerZone> zones{};
    bool oneShot{};
    double attackMs{};
    std::optional<double> decayMs{};
    std::optional<double> sustain{};
    double releaseMs{};
    std::optional<double> velocityCurve{};
    std::optional<double> glideMs{};
    std::optional<int64_t> voiceLimit{};
    std::optional<double> pitchBendRange{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Zones = 1, OneShot = 2, AttackMs = 3, ReleaseMs = 4, GainDb = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const SamplerMidiInstrument&) const = default;
    SamplerMidiInstrument withType(QString value) const { SamplerMidiInstrument copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    SamplerMidiInstrument withZones(List<SamplerZone> value) const { SamplerMidiInstrument copy = *this; copy.zones = std::move(value); copy.setOmitted(Field::Zones, false); dropExtrasKey(copy.extras, QStringLiteral("zones")); return copy; }
    SamplerMidiInstrument withOneShot(bool value) const { SamplerMidiInstrument copy = *this; copy.oneShot = std::move(value); copy.setOmitted(Field::OneShot, false); dropExtrasKey(copy.extras, QStringLiteral("oneShot")); return copy; }
    SamplerMidiInstrument withAttackMs(double value) const { SamplerMidiInstrument copy = *this; copy.attackMs = std::move(value); copy.setOmitted(Field::AttackMs, false); dropExtrasKey(copy.extras, QStringLiteral("attackMs")); return copy; }
    SamplerMidiInstrument withReleaseMs(double value) const { SamplerMidiInstrument copy = *this; copy.releaseMs = std::move(value); copy.setOmitted(Field::ReleaseMs, false); dropExtrasKey(copy.extras, QStringLiteral("releaseMs")); return copy; }
    SamplerMidiInstrument withGainDb(double value) const { SamplerMidiInstrument copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static SamplerMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool oneShotOr(bool fallback_ = false) const { return has(Field::OneShot) ? bool(oneShot) : extras.value(QLatin1StringView("oneShot")).toBool(fallback_); }
    double attackMsOr(double fallback_ = 0) const { return has(Field::AttackMs) ? double(attackMs) : extras.value(QLatin1StringView("attackMs")).toDouble(fallback_); }
    double decayMsOr(double fallback_ = 0) const { return decayMs.has_value() ? double(*decayMs) : extras.value(QLatin1StringView("decayMs")).toDouble(fallback_); }
    double sustainOr(double fallback_ = 0) const { return sustain.has_value() ? double(*sustain) : extras.value(QLatin1StringView("sustain")).toDouble(fallback_); }
    double releaseMsOr(double fallback_ = 0) const { return has(Field::ReleaseMs) ? double(releaseMs) : extras.value(QLatin1StringView("releaseMs")).toDouble(fallback_); }
    double velocityCurveOr(double fallback_ = 0) const { return velocityCurve.has_value() ? double(*velocityCurve) : extras.value(QLatin1StringView("velocityCurve")).toDouble(fallback_); }
    double glideMsOr(double fallback_ = 0) const { return glideMs.has_value() ? double(*glideMs) : extras.value(QLatin1StringView("glideMs")).toDouble(fallback_); }
    int64_t voiceLimitOr(int64_t fallback_ = 0) const { return voiceLimit.has_value() ? int64_t(*voiceLimit) : static_cast<int64_t>(extras.value(QLatin1StringView("voiceLimit")).toInteger(fallback_)); }
    double pitchBendRangeOr(double fallback_ = 0) const { return pitchBendRange.has_value() ? double(*pitchBendRange) : extras.value(QLatin1StringView("pitchBendRange")).toDouble(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct ModalMidiInstrument {
    QString type{};
    std::optional<ModalPresetIdEnum> preset{};
    std::optional<double> malletMix{};
    std::optional<double> malletRes{};
    std::optional<double> malletStiff{};
    std::optional<double> velMalletMix{};
    std::optional<double> velMalletRes{};
    std::optional<double> velMalletStiff{};
    std::optional<double> noiseOsc{};
    std::optional<double> noiseMix{};
    std::optional<double> noiseRes{};
    std::optional<ModalNoiseFilterModeEnum> noiseFilterMode{};
    std::optional<double> noiseFilterFreq{};
    std::optional<double> noiseFilterQ{};
    std::optional<double> noiseAttackMs{};
    std::optional<double> noiseDecayMs{};
    std::optional<double> noiseSustain{};
    std::optional<double> noiseReleaseMs{};
    std::optional<double> noiseAttackTension{};
    std::optional<double> noiseDecayTension{};
    std::optional<double> noiseReleaseTension{};
    std::optional<double> velNoiseMix{};
    std::optional<double> velNoiseRes{};
    std::optional<double> velNoiseFreq{};
    std::optional<double> velNoiseQ{};
    std::optional<double> velNoiseAttack{};
    std::optional<double> velNoiseDecay{};
    std::optional<double> velNoiseSustain{};
    std::optional<double> velNoiseRelease{};
    std::optional<bool> aOn{};
    std::optional<ModalModelEnum> aModel{};
    std::optional<int64_t> aPartials{};
    std::optional<double> aDecay{};
    std::optional<double> aDamp{};
    std::optional<double> aTone{};
    std::optional<double> aHit{};
    std::optional<double> aRelease{};
    std::optional<double> aInharm{};
    std::optional<double> aRatio{};
    std::optional<double> aCut{};
    std::optional<double> aRadius{};
    std::optional<double> aCoarse{};
    std::optional<double> aFine{};
    std::optional<double> velADecay{};
    std::optional<double> velAHit{};
    std::optional<double> velAInharm{};
    std::optional<double> velADamp{};
    std::optional<double> velATone{};
    std::optional<bool> bOn{};
    std::optional<ModalModelEnum> bModel{};
    std::optional<int64_t> bPartials{};
    std::optional<double> bDecay{};
    std::optional<double> bDamp{};
    std::optional<double> bTone{};
    std::optional<double> bHit{};
    std::optional<double> bRelease{};
    std::optional<double> bInharm{};
    std::optional<double> bRatio{};
    std::optional<double> bCut{};
    std::optional<double> bRadius{};
    std::optional<double> bCoarse{};
    std::optional<double> bFine{};
    std::optional<double> velBDecay{};
    std::optional<double> velBHit{};
    std::optional<double> velBInharm{};
    std::optional<double> velBDamp{};
    std::optional<double> velBTone{};
    std::optional<ModalCouplingEnum> coupling{};
    std::optional<double> abMix{};
    std::optional<double> abSplit{};
    std::optional<double> gainDb{};
    std::optional<int64_t> pitchBendRange{};
    std::optional<bool> stereoizer{};
    std::optional<int64_t> polyphony{};
    std::optional<bool> reuseVoices{};
    std::optional<bool> fadeoutRepeats{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ModalMidiInstrument&) const = default;
    ModalMidiInstrument withType(QString value) const { ModalMidiInstrument copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static ModalMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString presetOr(const QString& fallback_ = {}) const { return preset.has_value() ? QString(toJsonString(*preset)) : extras.value(QLatin1StringView("preset")).toString(fallback_); }
    double malletMixOr(double fallback_ = 0) const { return malletMix.has_value() ? double(*malletMix) : extras.value(QLatin1StringView("malletMix")).toDouble(fallback_); }
    double malletResOr(double fallback_ = 0) const { return malletRes.has_value() ? double(*malletRes) : extras.value(QLatin1StringView("malletRes")).toDouble(fallback_); }
    double malletStiffOr(double fallback_ = 0) const { return malletStiff.has_value() ? double(*malletStiff) : extras.value(QLatin1StringView("malletStiff")).toDouble(fallback_); }
    double velMalletMixOr(double fallback_ = 0) const { return velMalletMix.has_value() ? double(*velMalletMix) : extras.value(QLatin1StringView("velMalletMix")).toDouble(fallback_); }
    double velMalletResOr(double fallback_ = 0) const { return velMalletRes.has_value() ? double(*velMalletRes) : extras.value(QLatin1StringView("velMalletRes")).toDouble(fallback_); }
    double velMalletStiffOr(double fallback_ = 0) const { return velMalletStiff.has_value() ? double(*velMalletStiff) : extras.value(QLatin1StringView("velMalletStiff")).toDouble(fallback_); }
    double noiseOscOr(double fallback_ = 0) const { return noiseOsc.has_value() ? double(*noiseOsc) : extras.value(QLatin1StringView("noiseOsc")).toDouble(fallback_); }
    double noiseMixOr(double fallback_ = 0) const { return noiseMix.has_value() ? double(*noiseMix) : extras.value(QLatin1StringView("noiseMix")).toDouble(fallback_); }
    double noiseResOr(double fallback_ = 0) const { return noiseRes.has_value() ? double(*noiseRes) : extras.value(QLatin1StringView("noiseRes")).toDouble(fallback_); }
    QString noiseFilterModeOr(const QString& fallback_ = {}) const { return noiseFilterMode.has_value() ? QString(toJsonString(*noiseFilterMode)) : extras.value(QLatin1StringView("noiseFilterMode")).toString(fallback_); }
    double noiseFilterFreqOr(double fallback_ = 0) const { return noiseFilterFreq.has_value() ? double(*noiseFilterFreq) : extras.value(QLatin1StringView("noiseFilterFreq")).toDouble(fallback_); }
    double noiseFilterQOr(double fallback_ = 0) const { return noiseFilterQ.has_value() ? double(*noiseFilterQ) : extras.value(QLatin1StringView("noiseFilterQ")).toDouble(fallback_); }
    double noiseAttackMsOr(double fallback_ = 0) const { return noiseAttackMs.has_value() ? double(*noiseAttackMs) : extras.value(QLatin1StringView("noiseAttackMs")).toDouble(fallback_); }
    double noiseDecayMsOr(double fallback_ = 0) const { return noiseDecayMs.has_value() ? double(*noiseDecayMs) : extras.value(QLatin1StringView("noiseDecayMs")).toDouble(fallback_); }
    double noiseSustainOr(double fallback_ = 0) const { return noiseSustain.has_value() ? double(*noiseSustain) : extras.value(QLatin1StringView("noiseSustain")).toDouble(fallback_); }
    double noiseReleaseMsOr(double fallback_ = 0) const { return noiseReleaseMs.has_value() ? double(*noiseReleaseMs) : extras.value(QLatin1StringView("noiseReleaseMs")).toDouble(fallback_); }
    double noiseAttackTensionOr(double fallback_ = 0) const { return noiseAttackTension.has_value() ? double(*noiseAttackTension) : extras.value(QLatin1StringView("noiseAttackTension")).toDouble(fallback_); }
    double noiseDecayTensionOr(double fallback_ = 0) const { return noiseDecayTension.has_value() ? double(*noiseDecayTension) : extras.value(QLatin1StringView("noiseDecayTension")).toDouble(fallback_); }
    double noiseReleaseTensionOr(double fallback_ = 0) const { return noiseReleaseTension.has_value() ? double(*noiseReleaseTension) : extras.value(QLatin1StringView("noiseReleaseTension")).toDouble(fallback_); }
    double velNoiseMixOr(double fallback_ = 0) const { return velNoiseMix.has_value() ? double(*velNoiseMix) : extras.value(QLatin1StringView("velNoiseMix")).toDouble(fallback_); }
    double velNoiseResOr(double fallback_ = 0) const { return velNoiseRes.has_value() ? double(*velNoiseRes) : extras.value(QLatin1StringView("velNoiseRes")).toDouble(fallback_); }
    double velNoiseFreqOr(double fallback_ = 0) const { return velNoiseFreq.has_value() ? double(*velNoiseFreq) : extras.value(QLatin1StringView("velNoiseFreq")).toDouble(fallback_); }
    double velNoiseQOr(double fallback_ = 0) const { return velNoiseQ.has_value() ? double(*velNoiseQ) : extras.value(QLatin1StringView("velNoiseQ")).toDouble(fallback_); }
    double velNoiseAttackOr(double fallback_ = 0) const { return velNoiseAttack.has_value() ? double(*velNoiseAttack) : extras.value(QLatin1StringView("velNoiseAttack")).toDouble(fallback_); }
    double velNoiseDecayOr(double fallback_ = 0) const { return velNoiseDecay.has_value() ? double(*velNoiseDecay) : extras.value(QLatin1StringView("velNoiseDecay")).toDouble(fallback_); }
    double velNoiseSustainOr(double fallback_ = 0) const { return velNoiseSustain.has_value() ? double(*velNoiseSustain) : extras.value(QLatin1StringView("velNoiseSustain")).toDouble(fallback_); }
    double velNoiseReleaseOr(double fallback_ = 0) const { return velNoiseRelease.has_value() ? double(*velNoiseRelease) : extras.value(QLatin1StringView("velNoiseRelease")).toDouble(fallback_); }
    bool aOnOr(bool fallback_ = false) const { return aOn.has_value() ? bool(*aOn) : extras.value(QLatin1StringView("aOn")).toBool(fallback_); }
    QString aModelOr(const QString& fallback_ = {}) const { return aModel.has_value() ? QString(toJsonString(*aModel)) : extras.value(QLatin1StringView("aModel")).toString(fallback_); }
    int64_t aPartialsOr(int64_t fallback_ = 0) const { return aPartials.has_value() ? int64_t(*aPartials) : static_cast<int64_t>(extras.value(QLatin1StringView("aPartials")).toInteger(fallback_)); }
    double aDecayOr(double fallback_ = 0) const { return aDecay.has_value() ? double(*aDecay) : extras.value(QLatin1StringView("aDecay")).toDouble(fallback_); }
    double aDampOr(double fallback_ = 0) const { return aDamp.has_value() ? double(*aDamp) : extras.value(QLatin1StringView("aDamp")).toDouble(fallback_); }
    double aToneOr(double fallback_ = 0) const { return aTone.has_value() ? double(*aTone) : extras.value(QLatin1StringView("aTone")).toDouble(fallback_); }
    double aHitOr(double fallback_ = 0) const { return aHit.has_value() ? double(*aHit) : extras.value(QLatin1StringView("aHit")).toDouble(fallback_); }
    double aReleaseOr(double fallback_ = 0) const { return aRelease.has_value() ? double(*aRelease) : extras.value(QLatin1StringView("aRelease")).toDouble(fallback_); }
    double aInharmOr(double fallback_ = 0) const { return aInharm.has_value() ? double(*aInharm) : extras.value(QLatin1StringView("aInharm")).toDouble(fallback_); }
    double aRatioOr(double fallback_ = 0) const { return aRatio.has_value() ? double(*aRatio) : extras.value(QLatin1StringView("aRatio")).toDouble(fallback_); }
    double aCutOr(double fallback_ = 0) const { return aCut.has_value() ? double(*aCut) : extras.value(QLatin1StringView("aCut")).toDouble(fallback_); }
    double aRadiusOr(double fallback_ = 0) const { return aRadius.has_value() ? double(*aRadius) : extras.value(QLatin1StringView("aRadius")).toDouble(fallback_); }
    double aCoarseOr(double fallback_ = 0) const { return aCoarse.has_value() ? double(*aCoarse) : extras.value(QLatin1StringView("aCoarse")).toDouble(fallback_); }
    double aFineOr(double fallback_ = 0) const { return aFine.has_value() ? double(*aFine) : extras.value(QLatin1StringView("aFine")).toDouble(fallback_); }
    double velADecayOr(double fallback_ = 0) const { return velADecay.has_value() ? double(*velADecay) : extras.value(QLatin1StringView("velADecay")).toDouble(fallback_); }
    double velAHitOr(double fallback_ = 0) const { return velAHit.has_value() ? double(*velAHit) : extras.value(QLatin1StringView("velAHit")).toDouble(fallback_); }
    double velAInharmOr(double fallback_ = 0) const { return velAInharm.has_value() ? double(*velAInharm) : extras.value(QLatin1StringView("velAInharm")).toDouble(fallback_); }
    double velADampOr(double fallback_ = 0) const { return velADamp.has_value() ? double(*velADamp) : extras.value(QLatin1StringView("velADamp")).toDouble(fallback_); }
    double velAToneOr(double fallback_ = 0) const { return velATone.has_value() ? double(*velATone) : extras.value(QLatin1StringView("velATone")).toDouble(fallback_); }
    bool bOnOr(bool fallback_ = false) const { return bOn.has_value() ? bool(*bOn) : extras.value(QLatin1StringView("bOn")).toBool(fallback_); }
    QString bModelOr(const QString& fallback_ = {}) const { return bModel.has_value() ? QString(toJsonString(*bModel)) : extras.value(QLatin1StringView("bModel")).toString(fallback_); }
    int64_t bPartialsOr(int64_t fallback_ = 0) const { return bPartials.has_value() ? int64_t(*bPartials) : static_cast<int64_t>(extras.value(QLatin1StringView("bPartials")).toInteger(fallback_)); }
    double bDecayOr(double fallback_ = 0) const { return bDecay.has_value() ? double(*bDecay) : extras.value(QLatin1StringView("bDecay")).toDouble(fallback_); }
    double bDampOr(double fallback_ = 0) const { return bDamp.has_value() ? double(*bDamp) : extras.value(QLatin1StringView("bDamp")).toDouble(fallback_); }
    double bToneOr(double fallback_ = 0) const { return bTone.has_value() ? double(*bTone) : extras.value(QLatin1StringView("bTone")).toDouble(fallback_); }
    double bHitOr(double fallback_ = 0) const { return bHit.has_value() ? double(*bHit) : extras.value(QLatin1StringView("bHit")).toDouble(fallback_); }
    double bReleaseOr(double fallback_ = 0) const { return bRelease.has_value() ? double(*bRelease) : extras.value(QLatin1StringView("bRelease")).toDouble(fallback_); }
    double bInharmOr(double fallback_ = 0) const { return bInharm.has_value() ? double(*bInharm) : extras.value(QLatin1StringView("bInharm")).toDouble(fallback_); }
    double bRatioOr(double fallback_ = 0) const { return bRatio.has_value() ? double(*bRatio) : extras.value(QLatin1StringView("bRatio")).toDouble(fallback_); }
    double bCutOr(double fallback_ = 0) const { return bCut.has_value() ? double(*bCut) : extras.value(QLatin1StringView("bCut")).toDouble(fallback_); }
    double bRadiusOr(double fallback_ = 0) const { return bRadius.has_value() ? double(*bRadius) : extras.value(QLatin1StringView("bRadius")).toDouble(fallback_); }
    double bCoarseOr(double fallback_ = 0) const { return bCoarse.has_value() ? double(*bCoarse) : extras.value(QLatin1StringView("bCoarse")).toDouble(fallback_); }
    double bFineOr(double fallback_ = 0) const { return bFine.has_value() ? double(*bFine) : extras.value(QLatin1StringView("bFine")).toDouble(fallback_); }
    double velBDecayOr(double fallback_ = 0) const { return velBDecay.has_value() ? double(*velBDecay) : extras.value(QLatin1StringView("velBDecay")).toDouble(fallback_); }
    double velBHitOr(double fallback_ = 0) const { return velBHit.has_value() ? double(*velBHit) : extras.value(QLatin1StringView("velBHit")).toDouble(fallback_); }
    double velBInharmOr(double fallback_ = 0) const { return velBInharm.has_value() ? double(*velBInharm) : extras.value(QLatin1StringView("velBInharm")).toDouble(fallback_); }
    double velBDampOr(double fallback_ = 0) const { return velBDamp.has_value() ? double(*velBDamp) : extras.value(QLatin1StringView("velBDamp")).toDouble(fallback_); }
    double velBToneOr(double fallback_ = 0) const { return velBTone.has_value() ? double(*velBTone) : extras.value(QLatin1StringView("velBTone")).toDouble(fallback_); }
    QString couplingOr(const QString& fallback_ = {}) const { return coupling.has_value() ? QString(toJsonString(*coupling)) : extras.value(QLatin1StringView("coupling")).toString(fallback_); }
    double abMixOr(double fallback_ = 0) const { return abMix.has_value() ? double(*abMix) : extras.value(QLatin1StringView("abMix")).toDouble(fallback_); }
    double abSplitOr(double fallback_ = 0) const { return abSplit.has_value() ? double(*abSplit) : extras.value(QLatin1StringView("abSplit")).toDouble(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return gainDb.has_value() ? double(*gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
    int64_t pitchBendRangeOr(int64_t fallback_ = 0) const { return pitchBendRange.has_value() ? int64_t(*pitchBendRange) : static_cast<int64_t>(extras.value(QLatin1StringView("pitchBendRange")).toInteger(fallback_)); }
    bool stereoizerOr(bool fallback_ = false) const { return stereoizer.has_value() ? bool(*stereoizer) : extras.value(QLatin1StringView("stereoizer")).toBool(fallback_); }
    int64_t polyphonyOr(int64_t fallback_ = 0) const { return polyphony.has_value() ? int64_t(*polyphony) : static_cast<int64_t>(extras.value(QLatin1StringView("polyphony")).toInteger(fallback_)); }
    bool reuseVoicesOr(bool fallback_ = false) const { return reuseVoices.has_value() ? bool(*reuseVoices) : extras.value(QLatin1StringView("reuseVoices")).toBool(fallback_); }
    bool fadeoutRepeatsOr(bool fallback_ = false) const { return fadeoutRepeats.has_value() ? bool(*fadeoutRepeats) : extras.value(QLatin1StringView("fadeoutRepeats")).toBool(fallback_); }
};

struct VstMidiInstrument {
    QString type{};
    std::optional<Box<VstPluginRef>> plugin{};
    std::optional<Box<QString>> state{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Plugin = 1, State = 2, GainDb = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const VstMidiInstrument&) const = default;
    VstMidiInstrument withType(QString value) const { VstMidiInstrument copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    VstMidiInstrument withPlugin(std::optional<Box<VstPluginRef>> value) const { VstMidiInstrument copy = *this; copy.plugin = std::move(value); copy.setOmitted(Field::Plugin, false); dropExtrasKey(copy.extras, QStringLiteral("plugin")); return copy; }
    VstMidiInstrument withState(std::optional<QString> value) const { VstMidiInstrument copy = *this; if (!value.has_value()) { copy.state = std::nullopt; } else if (!state.has_value() || state->get() != *value) { copy.state = Box<QString>(std::move(*value)); } copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    VstMidiInstrument withState(const Box<QString>& value) const { VstMidiInstrument copy = *this; if (!state.has_value() || state->get() != value.get()) { copy.state = value; } copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    VstMidiInstrument withGainDb(double value) const { VstMidiInstrument copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static VstMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString stateOr(const QString& fallback_ = {}) const { return has(Field::State) && state.has_value() ? QString((*state).get()) : extras.value(QLatin1StringView("state")).toString(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct MidiInstrumentSubtractive {
    QString type{};
    MidiInstrumentSubtractiveWaveform waveform{};
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    double cutoffHz{};
    double resonance{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<9> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Waveform = 1, AttackMs = 2, DecayMs = 3, Sustain = 4, ReleaseMs = 5, CutoffHz = 6, Resonance = 7, GainDb = 8 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiInstrumentSubtractive&) const = default;
    MidiInstrumentSubtractive withType(QString value) const { MidiInstrumentSubtractive copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    MidiInstrumentSubtractive withWaveform(MidiInstrumentSubtractiveWaveform value) const { MidiInstrumentSubtractive copy = *this; copy.waveform = std::move(value); copy.setOmitted(Field::Waveform, false); dropExtrasKey(copy.extras, QStringLiteral("waveform")); return copy; }
    MidiInstrumentSubtractive withAttackMs(double value) const { MidiInstrumentSubtractive copy = *this; copy.attackMs = std::move(value); copy.setOmitted(Field::AttackMs, false); dropExtrasKey(copy.extras, QStringLiteral("attackMs")); return copy; }
    MidiInstrumentSubtractive withDecayMs(double value) const { MidiInstrumentSubtractive copy = *this; copy.decayMs = std::move(value); copy.setOmitted(Field::DecayMs, false); dropExtrasKey(copy.extras, QStringLiteral("decayMs")); return copy; }
    MidiInstrumentSubtractive withSustain(double value) const { MidiInstrumentSubtractive copy = *this; copy.sustain = std::move(value); copy.setOmitted(Field::Sustain, false); dropExtrasKey(copy.extras, QStringLiteral("sustain")); return copy; }
    MidiInstrumentSubtractive withReleaseMs(double value) const { MidiInstrumentSubtractive copy = *this; copy.releaseMs = std::move(value); copy.setOmitted(Field::ReleaseMs, false); dropExtrasKey(copy.extras, QStringLiteral("releaseMs")); return copy; }
    MidiInstrumentSubtractive withCutoffHz(double value) const { MidiInstrumentSubtractive copy = *this; copy.cutoffHz = std::move(value); copy.setOmitted(Field::CutoffHz, false); dropExtrasKey(copy.extras, QStringLiteral("cutoffHz")); return copy; }
    MidiInstrumentSubtractive withResonance(double value) const { MidiInstrumentSubtractive copy = *this; copy.resonance = std::move(value); copy.setOmitted(Field::Resonance, false); dropExtrasKey(copy.extras, QStringLiteral("resonance")); return copy; }
    MidiInstrumentSubtractive withGainDb(double value) const { MidiInstrumentSubtractive copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static MidiInstrumentSubtractive fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString waveformOr(const QString& fallback_ = {}) const { return has(Field::Waveform) ? QString(toJsonString(waveform)) : extras.value(QLatin1StringView("waveform")).toString(fallback_); }
    double attackMsOr(double fallback_ = 0) const { return has(Field::AttackMs) ? double(attackMs) : extras.value(QLatin1StringView("attackMs")).toDouble(fallback_); }
    double decayMsOr(double fallback_ = 0) const { return has(Field::DecayMs) ? double(decayMs) : extras.value(QLatin1StringView("decayMs")).toDouble(fallback_); }
    double sustainOr(double fallback_ = 0) const { return has(Field::Sustain) ? double(sustain) : extras.value(QLatin1StringView("sustain")).toDouble(fallback_); }
    double releaseMsOr(double fallback_ = 0) const { return has(Field::ReleaseMs) ? double(releaseMs) : extras.value(QLatin1StringView("releaseMs")).toDouble(fallback_); }
    double cutoffHzOr(double fallback_ = 0) const { return has(Field::CutoffHz) ? double(cutoffHz) : extras.value(QLatin1StringView("cutoffHz")).toDouble(fallback_); }
    double resonanceOr(double fallback_ = 0) const { return has(Field::Resonance) ? double(resonance) : extras.value(QLatin1StringView("resonance")).toDouble(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct MidiInstrumentWavetableLfo {
    std::optional<MidiInstrumentWavetableLfoShape> shape{};
    std::optional<double> rateHz{};
    std::optional<bool> tempoSync{};
    std::optional<int64_t> syncDiv{};
    std::optional<double> riseSec{};
    std::optional<double> phase{};
    std::optional<bool> retrig{};
    std::optional<double> toPitch{};
    std::optional<double> toPos{};
    std::optional<double> toCutoff{};
    QJsonObject extras;

    bool operator==(const MidiInstrumentWavetableLfo&) const = default;

    static MidiInstrumentWavetableLfo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString shapeOr(const QString& fallback_ = {}) const { return shape.has_value() ? QString(toJsonString(*shape)) : extras.value(QLatin1StringView("shape")).toString(fallback_); }
    double rateHzOr(double fallback_ = 0) const { return rateHz.has_value() ? double(*rateHz) : extras.value(QLatin1StringView("rateHz")).toDouble(fallback_); }
    bool tempoSyncOr(bool fallback_ = false) const { return tempoSync.has_value() ? bool(*tempoSync) : extras.value(QLatin1StringView("tempoSync")).toBool(fallback_); }
    int64_t syncDivOr(int64_t fallback_ = 0) const { return syncDiv.has_value() ? int64_t(*syncDiv) : static_cast<int64_t>(extras.value(QLatin1StringView("syncDiv")).toInteger(fallback_)); }
    double riseSecOr(double fallback_ = 0) const { return riseSec.has_value() ? double(*riseSec) : extras.value(QLatin1StringView("riseSec")).toDouble(fallback_); }
    double phaseOr(double fallback_ = 0) const { return phase.has_value() ? double(*phase) : extras.value(QLatin1StringView("phase")).toDouble(fallback_); }
    bool retrigOr(bool fallback_ = false) const { return retrig.has_value() ? bool(*retrig) : extras.value(QLatin1StringView("retrig")).toBool(fallback_); }
    double toPitchOr(double fallback_ = 0) const { return toPitch.has_value() ? double(*toPitch) : extras.value(QLatin1StringView("toPitch")).toDouble(fallback_); }
    double toPosOr(double fallback_ = 0) const { return toPos.has_value() ? double(*toPos) : extras.value(QLatin1StringView("toPos")).toDouble(fallback_); }
    double toCutoffOr(double fallback_ = 0) const { return toCutoff.has_value() ? double(*toCutoff) : extras.value(QLatin1StringView("toCutoff")).toDouble(fallback_); }
};

struct WavetableOscillator {
    std::optional<bool> on{};
    std::optional<int64_t> octave{};
    std::optional<double> spread{};
    std::optional<double> blend{};
    std::optional<double> pan{};
    MidiWavetableName table{};
    double position{};
    double semitones{};
    double fine{};
    double level{};
    int64_t unison{};
    double detune{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Table = 0, Position = 1, Semitones = 2, Fine = 3, Level = 4, Unison = 5, Detune = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WavetableOscillator&) const = default;
    WavetableOscillator withTable(MidiWavetableName value) const { WavetableOscillator copy = *this; copy.table = std::move(value); copy.setOmitted(Field::Table, false); dropExtrasKey(copy.extras, QStringLiteral("table")); return copy; }
    WavetableOscillator withPosition(double value) const { WavetableOscillator copy = *this; copy.position = std::move(value); copy.setOmitted(Field::Position, false); dropExtrasKey(copy.extras, QStringLiteral("position")); return copy; }
    WavetableOscillator withSemitones(double value) const { WavetableOscillator copy = *this; copy.semitones = std::move(value); copy.setOmitted(Field::Semitones, false); dropExtrasKey(copy.extras, QStringLiteral("semitones")); return copy; }
    WavetableOscillator withFine(double value) const { WavetableOscillator copy = *this; copy.fine = std::move(value); copy.setOmitted(Field::Fine, false); dropExtrasKey(copy.extras, QStringLiteral("fine")); return copy; }
    WavetableOscillator withLevel(double value) const { WavetableOscillator copy = *this; copy.level = std::move(value); copy.setOmitted(Field::Level, false); dropExtrasKey(copy.extras, QStringLiteral("level")); return copy; }
    WavetableOscillator withUnison(int64_t value) const { WavetableOscillator copy = *this; copy.unison = std::move(value); copy.setOmitted(Field::Unison, false); dropExtrasKey(copy.extras, QStringLiteral("unison")); return copy; }
    WavetableOscillator withDetune(double value) const { WavetableOscillator copy = *this; copy.detune = std::move(value); copy.setOmitted(Field::Detune, false); dropExtrasKey(copy.extras, QStringLiteral("detune")); return copy; }

    static WavetableOscillator fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    bool onOr(bool fallback_ = false) const { return on.has_value() ? bool(*on) : extras.value(QLatin1StringView("on")).toBool(fallback_); }
    int64_t octaveOr(int64_t fallback_ = 0) const { return octave.has_value() ? int64_t(*octave) : static_cast<int64_t>(extras.value(QLatin1StringView("octave")).toInteger(fallback_)); }
    double spreadOr(double fallback_ = 0) const { return spread.has_value() ? double(*spread) : extras.value(QLatin1StringView("spread")).toDouble(fallback_); }
    double blendOr(double fallback_ = 0) const { return blend.has_value() ? double(*blend) : extras.value(QLatin1StringView("blend")).toDouble(fallback_); }
    double panOr(double fallback_ = 0) const { return pan.has_value() ? double(*pan) : extras.value(QLatin1StringView("pan")).toDouble(fallback_); }
    QString tableOr(const QString& fallback_ = {}) const { return has(Field::Table) ? QString(toJsonString(table)) : extras.value(QLatin1StringView("table")).toString(fallback_); }
    double positionOr(double fallback_ = 0) const { return has(Field::Position) ? double(position) : extras.value(QLatin1StringView("position")).toDouble(fallback_); }
    double semitonesOr(double fallback_ = 0) const { return has(Field::Semitones) ? double(semitones) : extras.value(QLatin1StringView("semitones")).toDouble(fallback_); }
    double fineOr(double fallback_ = 0) const { return has(Field::Fine) ? double(fine) : extras.value(QLatin1StringView("fine")).toDouble(fallback_); }
    double levelOr(double fallback_ = 0) const { return has(Field::Level) ? double(level) : extras.value(QLatin1StringView("level")).toDouble(fallback_); }
    int64_t unisonOr(int64_t fallback_ = 0) const { return has(Field::Unison) ? int64_t(unison) : static_cast<int64_t>(extras.value(QLatin1StringView("unison")).toInteger(fallback_)); }
    double detuneOr(double fallback_ = 0) const { return has(Field::Detune) ? double(detune) : extras.value(QLatin1StringView("detune")).toDouble(fallback_); }
};

struct MidiEnvelope {
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AttackMs = 0, DecayMs = 1, Sustain = 2, ReleaseMs = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiEnvelope&) const = default;
    MidiEnvelope withAttackMs(double value) const { MidiEnvelope copy = *this; copy.attackMs = std::move(value); copy.setOmitted(Field::AttackMs, false); dropExtrasKey(copy.extras, QStringLiteral("attackMs")); return copy; }
    MidiEnvelope withDecayMs(double value) const { MidiEnvelope copy = *this; copy.decayMs = std::move(value); copy.setOmitted(Field::DecayMs, false); dropExtrasKey(copy.extras, QStringLiteral("decayMs")); return copy; }
    MidiEnvelope withSustain(double value) const { MidiEnvelope copy = *this; copy.sustain = std::move(value); copy.setOmitted(Field::Sustain, false); dropExtrasKey(copy.extras, QStringLiteral("sustain")); return copy; }
    MidiEnvelope withReleaseMs(double value) const { MidiEnvelope copy = *this; copy.releaseMs = std::move(value); copy.setOmitted(Field::ReleaseMs, false); dropExtrasKey(copy.extras, QStringLiteral("releaseMs")); return copy; }

    static MidiEnvelope fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double attackMsOr(double fallback_ = 0) const { return has(Field::AttackMs) ? double(attackMs) : extras.value(QLatin1StringView("attackMs")).toDouble(fallback_); }
    double decayMsOr(double fallback_ = 0) const { return has(Field::DecayMs) ? double(decayMs) : extras.value(QLatin1StringView("decayMs")).toDouble(fallback_); }
    double sustainOr(double fallback_ = 0) const { return has(Field::Sustain) ? double(sustain) : extras.value(QLatin1StringView("sustain")).toDouble(fallback_); }
    double releaseMsOr(double fallback_ = 0) const { return has(Field::ReleaseMs) ? double(releaseMs) : extras.value(QLatin1StringView("releaseMs")).toDouble(fallback_); }
};

struct MidiInstrumentWavetable {
    QString type{};
    std::optional<QString> preset{};
    std::optional<bool> subOn{};
    std::optional<MidiInstrumentWavetableSubShape> subShape{};
    std::optional<bool> noiseOn{};
    std::optional<MidiInstrumentWavetableNoiseType> noiseType{};
    std::optional<bool> filterOn{};
    std::optional<double> velToAmp{};
    std::optional<double> velToCutoff{};
    std::optional<bool> mono{};
    std::optional<bool> legato{};
    std::optional<double> glideMs{};
    std::optional<double> pitchBendRange{};
    std::optional<double> modWheel{};
    std::optional<double> masterVolume{};
    std::optional<Box<MidiInstrumentWavetableLfo>> lfo{};
    std::optional<QJsonValue> fableParams{};
    WavetableOscillator oscA{};
    WavetableOscillator oscB{};
    double subLevel{};
    int64_t subOctave{};
    double noiseLevel{};
    MidiFilterType filterType{};
    double cutoffHz{};
    double resonance{};
    double drive{};
    double filterEnvAmount{};
    double keyTrack{};
    MidiEnvelope ampEnv{};
    MidiEnvelope modEnv{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<15> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, OscA = 1, OscB = 2, SubLevel = 3, SubOctave = 4, NoiseLevel = 5, FilterType = 6, CutoffHz = 7, Resonance = 8, Drive = 9, FilterEnvAmount = 10, KeyTrack = 11, AmpEnv = 12, ModEnv = 13, GainDb = 14 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiInstrumentWavetable&) const = default;
    MidiInstrumentWavetable withType(QString value) const { MidiInstrumentWavetable copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    MidiInstrumentWavetable withOscA(WavetableOscillator value) const { MidiInstrumentWavetable copy = *this; copy.oscA = std::move(value); copy.setOmitted(Field::OscA, false); dropExtrasKey(copy.extras, QStringLiteral("oscA")); return copy; }
    MidiInstrumentWavetable withOscB(WavetableOscillator value) const { MidiInstrumentWavetable copy = *this; copy.oscB = std::move(value); copy.setOmitted(Field::OscB, false); dropExtrasKey(copy.extras, QStringLiteral("oscB")); return copy; }
    MidiInstrumentWavetable withSubLevel(double value) const { MidiInstrumentWavetable copy = *this; copy.subLevel = std::move(value); copy.setOmitted(Field::SubLevel, false); dropExtrasKey(copy.extras, QStringLiteral("subLevel")); return copy; }
    MidiInstrumentWavetable withSubOctave(int64_t value) const { MidiInstrumentWavetable copy = *this; copy.subOctave = std::move(value); copy.setOmitted(Field::SubOctave, false); dropExtrasKey(copy.extras, QStringLiteral("subOctave")); return copy; }
    MidiInstrumentWavetable withNoiseLevel(double value) const { MidiInstrumentWavetable copy = *this; copy.noiseLevel = std::move(value); copy.setOmitted(Field::NoiseLevel, false); dropExtrasKey(copy.extras, QStringLiteral("noiseLevel")); return copy; }
    MidiInstrumentWavetable withFilterType(MidiFilterType value) const { MidiInstrumentWavetable copy = *this; copy.filterType = std::move(value); copy.setOmitted(Field::FilterType, false); dropExtrasKey(copy.extras, QStringLiteral("filterType")); return copy; }
    MidiInstrumentWavetable withCutoffHz(double value) const { MidiInstrumentWavetable copy = *this; copy.cutoffHz = std::move(value); copy.setOmitted(Field::CutoffHz, false); dropExtrasKey(copy.extras, QStringLiteral("cutoffHz")); return copy; }
    MidiInstrumentWavetable withResonance(double value) const { MidiInstrumentWavetable copy = *this; copy.resonance = std::move(value); copy.setOmitted(Field::Resonance, false); dropExtrasKey(copy.extras, QStringLiteral("resonance")); return copy; }
    MidiInstrumentWavetable withDrive(double value) const { MidiInstrumentWavetable copy = *this; copy.drive = std::move(value); copy.setOmitted(Field::Drive, false); dropExtrasKey(copy.extras, QStringLiteral("drive")); return copy; }
    MidiInstrumentWavetable withFilterEnvAmount(double value) const { MidiInstrumentWavetable copy = *this; copy.filterEnvAmount = std::move(value); copy.setOmitted(Field::FilterEnvAmount, false); dropExtrasKey(copy.extras, QStringLiteral("filterEnvAmount")); return copy; }
    MidiInstrumentWavetable withKeyTrack(double value) const { MidiInstrumentWavetable copy = *this; copy.keyTrack = std::move(value); copy.setOmitted(Field::KeyTrack, false); dropExtrasKey(copy.extras, QStringLiteral("keyTrack")); return copy; }
    MidiInstrumentWavetable withAmpEnv(MidiEnvelope value) const { MidiInstrumentWavetable copy = *this; copy.ampEnv = std::move(value); copy.setOmitted(Field::AmpEnv, false); dropExtrasKey(copy.extras, QStringLiteral("ampEnv")); return copy; }
    MidiInstrumentWavetable withModEnv(MidiEnvelope value) const { MidiInstrumentWavetable copy = *this; copy.modEnv = std::move(value); copy.setOmitted(Field::ModEnv, false); dropExtrasKey(copy.extras, QStringLiteral("modEnv")); return copy; }
    MidiInstrumentWavetable withGainDb(double value) const { MidiInstrumentWavetable copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static MidiInstrumentWavetable fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString presetOr(const QString& fallback_ = {}) const { return preset.has_value() ? QString(*preset) : extras.value(QLatin1StringView("preset")).toString(fallback_); }
    bool subOnOr(bool fallback_ = false) const { return subOn.has_value() ? bool(*subOn) : extras.value(QLatin1StringView("subOn")).toBool(fallback_); }
    QString subShapeOr(const QString& fallback_ = {}) const { return subShape.has_value() ? QString(toJsonString(*subShape)) : extras.value(QLatin1StringView("subShape")).toString(fallback_); }
    bool noiseOnOr(bool fallback_ = false) const { return noiseOn.has_value() ? bool(*noiseOn) : extras.value(QLatin1StringView("noiseOn")).toBool(fallback_); }
    QString noiseTypeOr(const QString& fallback_ = {}) const { return noiseType.has_value() ? QString(toJsonString(*noiseType)) : extras.value(QLatin1StringView("noiseType")).toString(fallback_); }
    bool filterOnOr(bool fallback_ = false) const { return filterOn.has_value() ? bool(*filterOn) : extras.value(QLatin1StringView("filterOn")).toBool(fallback_); }
    double velToAmpOr(double fallback_ = 0) const { return velToAmp.has_value() ? double(*velToAmp) : extras.value(QLatin1StringView("velToAmp")).toDouble(fallback_); }
    double velToCutoffOr(double fallback_ = 0) const { return velToCutoff.has_value() ? double(*velToCutoff) : extras.value(QLatin1StringView("velToCutoff")).toDouble(fallback_); }
    bool monoOr(bool fallback_ = false) const { return mono.has_value() ? bool(*mono) : extras.value(QLatin1StringView("mono")).toBool(fallback_); }
    bool legatoOr(bool fallback_ = false) const { return legato.has_value() ? bool(*legato) : extras.value(QLatin1StringView("legato")).toBool(fallback_); }
    double glideMsOr(double fallback_ = 0) const { return glideMs.has_value() ? double(*glideMs) : extras.value(QLatin1StringView("glideMs")).toDouble(fallback_); }
    double pitchBendRangeOr(double fallback_ = 0) const { return pitchBendRange.has_value() ? double(*pitchBendRange) : extras.value(QLatin1StringView("pitchBendRange")).toDouble(fallback_); }
    double modWheelOr(double fallback_ = 0) const { return modWheel.has_value() ? double(*modWheel) : extras.value(QLatin1StringView("modWheel")).toDouble(fallback_); }
    double masterVolumeOr(double fallback_ = 0) const { return masterVolume.has_value() ? double(*masterVolume) : extras.value(QLatin1StringView("masterVolume")).toDouble(fallback_); }
    double subLevelOr(double fallback_ = 0) const { return has(Field::SubLevel) ? double(subLevel) : extras.value(QLatin1StringView("subLevel")).toDouble(fallback_); }
    int64_t subOctaveOr(int64_t fallback_ = 0) const { return has(Field::SubOctave) ? int64_t(subOctave) : static_cast<int64_t>(extras.value(QLatin1StringView("subOctave")).toInteger(fallback_)); }
    double noiseLevelOr(double fallback_ = 0) const { return has(Field::NoiseLevel) ? double(noiseLevel) : extras.value(QLatin1StringView("noiseLevel")).toDouble(fallback_); }
    QString filterTypeOr(const QString& fallback_ = {}) const { return has(Field::FilterType) ? QString(toJsonString(filterType)) : extras.value(QLatin1StringView("filterType")).toString(fallback_); }
    double cutoffHzOr(double fallback_ = 0) const { return has(Field::CutoffHz) ? double(cutoffHz) : extras.value(QLatin1StringView("cutoffHz")).toDouble(fallback_); }
    double resonanceOr(double fallback_ = 0) const { return has(Field::Resonance) ? double(resonance) : extras.value(QLatin1StringView("resonance")).toDouble(fallback_); }
    double driveOr(double fallback_ = 0) const { return has(Field::Drive) ? double(drive) : extras.value(QLatin1StringView("drive")).toDouble(fallback_); }
    double filterEnvAmountOr(double fallback_ = 0) const { return has(Field::FilterEnvAmount) ? double(filterEnvAmount) : extras.value(QLatin1StringView("filterEnvAmount")).toDouble(fallback_); }
    double keyTrackOr(double fallback_ = 0) const { return has(Field::KeyTrack) ? double(keyTrack) : extras.value(QLatin1StringView("keyTrack")).toDouble(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct MidiInstrumentBass {
    QString type{};
    std::optional<QString> preset{};
    std::optional<MidiInstrumentBassWaveform> waveform{};
    std::optional<double> pulseWidth{};
    std::optional<double> fine{};
    std::optional<double> oscLevel{};
    std::optional<bool> hardSync{};
    std::optional<double> syncSemitones{};
    std::optional<double> analogDrift{};
    std::optional<double> filterSustain{};
    std::optional<double> filterReleaseMs{};
    std::optional<bool> retrigger{};
    std::optional<double> saturation{};
    std::optional<QJsonValue> fableParams{};
    MidiWavetableName table{};
    double position{};
    double semitones{};
    MidiInstrumentBassSubShape subShape{};
    int64_t subOctave{};
    double subLevel{};
    MidiFilterType filterType{};
    double cutoffHz{};
    double resonance{};
    double drive{};
    double filterEnvAmount{};
    double keyTrack{};
    double filterAttackMs{};
    double filterDecayMs{};
    MidiEnvelope ampEnv{};
    double accentAmount{};
    int64_t accentVelocity{};
    double slideMs{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<20> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Table = 1, Position = 2, Semitones = 3, SubShape = 4, SubOctave = 5, SubLevel = 6, FilterType = 7, CutoffHz = 8, Resonance = 9, Drive = 10, FilterEnvAmount = 11, KeyTrack = 12, FilterAttackMs = 13, FilterDecayMs = 14, AmpEnv = 15, AccentAmount = 16, AccentVelocity = 17, SlideMs = 18, GainDb = 19 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiInstrumentBass&) const = default;
    MidiInstrumentBass withType(QString value) const { MidiInstrumentBass copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    MidiInstrumentBass withTable(MidiWavetableName value) const { MidiInstrumentBass copy = *this; copy.table = std::move(value); copy.setOmitted(Field::Table, false); dropExtrasKey(copy.extras, QStringLiteral("table")); return copy; }
    MidiInstrumentBass withPosition(double value) const { MidiInstrumentBass copy = *this; copy.position = std::move(value); copy.setOmitted(Field::Position, false); dropExtrasKey(copy.extras, QStringLiteral("position")); return copy; }
    MidiInstrumentBass withSemitones(double value) const { MidiInstrumentBass copy = *this; copy.semitones = std::move(value); copy.setOmitted(Field::Semitones, false); dropExtrasKey(copy.extras, QStringLiteral("semitones")); return copy; }
    MidiInstrumentBass withSubShape(MidiInstrumentBassSubShape value) const { MidiInstrumentBass copy = *this; copy.subShape = std::move(value); copy.setOmitted(Field::SubShape, false); dropExtrasKey(copy.extras, QStringLiteral("subShape")); return copy; }
    MidiInstrumentBass withSubOctave(int64_t value) const { MidiInstrumentBass copy = *this; copy.subOctave = std::move(value); copy.setOmitted(Field::SubOctave, false); dropExtrasKey(copy.extras, QStringLiteral("subOctave")); return copy; }
    MidiInstrumentBass withSubLevel(double value) const { MidiInstrumentBass copy = *this; copy.subLevel = std::move(value); copy.setOmitted(Field::SubLevel, false); dropExtrasKey(copy.extras, QStringLiteral("subLevel")); return copy; }
    MidiInstrumentBass withFilterType(MidiFilterType value) const { MidiInstrumentBass copy = *this; copy.filterType = std::move(value); copy.setOmitted(Field::FilterType, false); dropExtrasKey(copy.extras, QStringLiteral("filterType")); return copy; }
    MidiInstrumentBass withCutoffHz(double value) const { MidiInstrumentBass copy = *this; copy.cutoffHz = std::move(value); copy.setOmitted(Field::CutoffHz, false); dropExtrasKey(copy.extras, QStringLiteral("cutoffHz")); return copy; }
    MidiInstrumentBass withResonance(double value) const { MidiInstrumentBass copy = *this; copy.resonance = std::move(value); copy.setOmitted(Field::Resonance, false); dropExtrasKey(copy.extras, QStringLiteral("resonance")); return copy; }
    MidiInstrumentBass withDrive(double value) const { MidiInstrumentBass copy = *this; copy.drive = std::move(value); copy.setOmitted(Field::Drive, false); dropExtrasKey(copy.extras, QStringLiteral("drive")); return copy; }
    MidiInstrumentBass withFilterEnvAmount(double value) const { MidiInstrumentBass copy = *this; copy.filterEnvAmount = std::move(value); copy.setOmitted(Field::FilterEnvAmount, false); dropExtrasKey(copy.extras, QStringLiteral("filterEnvAmount")); return copy; }
    MidiInstrumentBass withKeyTrack(double value) const { MidiInstrumentBass copy = *this; copy.keyTrack = std::move(value); copy.setOmitted(Field::KeyTrack, false); dropExtrasKey(copy.extras, QStringLiteral("keyTrack")); return copy; }
    MidiInstrumentBass withFilterAttackMs(double value) const { MidiInstrumentBass copy = *this; copy.filterAttackMs = std::move(value); copy.setOmitted(Field::FilterAttackMs, false); dropExtrasKey(copy.extras, QStringLiteral("filterAttackMs")); return copy; }
    MidiInstrumentBass withFilterDecayMs(double value) const { MidiInstrumentBass copy = *this; copy.filterDecayMs = std::move(value); copy.setOmitted(Field::FilterDecayMs, false); dropExtrasKey(copy.extras, QStringLiteral("filterDecayMs")); return copy; }
    MidiInstrumentBass withAmpEnv(MidiEnvelope value) const { MidiInstrumentBass copy = *this; copy.ampEnv = std::move(value); copy.setOmitted(Field::AmpEnv, false); dropExtrasKey(copy.extras, QStringLiteral("ampEnv")); return copy; }
    MidiInstrumentBass withAccentAmount(double value) const { MidiInstrumentBass copy = *this; copy.accentAmount = std::move(value); copy.setOmitted(Field::AccentAmount, false); dropExtrasKey(copy.extras, QStringLiteral("accentAmount")); return copy; }
    MidiInstrumentBass withAccentVelocity(int64_t value) const { MidiInstrumentBass copy = *this; copy.accentVelocity = std::move(value); copy.setOmitted(Field::AccentVelocity, false); dropExtrasKey(copy.extras, QStringLiteral("accentVelocity")); return copy; }
    MidiInstrumentBass withSlideMs(double value) const { MidiInstrumentBass copy = *this; copy.slideMs = std::move(value); copy.setOmitted(Field::SlideMs, false); dropExtrasKey(copy.extras, QStringLiteral("slideMs")); return copy; }
    MidiInstrumentBass withGainDb(double value) const { MidiInstrumentBass copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static MidiInstrumentBass fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString presetOr(const QString& fallback_ = {}) const { return preset.has_value() ? QString(*preset) : extras.value(QLatin1StringView("preset")).toString(fallback_); }
    QString waveformOr(const QString& fallback_ = {}) const { return waveform.has_value() ? QString(toJsonString(*waveform)) : extras.value(QLatin1StringView("waveform")).toString(fallback_); }
    double pulseWidthOr(double fallback_ = 0) const { return pulseWidth.has_value() ? double(*pulseWidth) : extras.value(QLatin1StringView("pulseWidth")).toDouble(fallback_); }
    double fineOr(double fallback_ = 0) const { return fine.has_value() ? double(*fine) : extras.value(QLatin1StringView("fine")).toDouble(fallback_); }
    double oscLevelOr(double fallback_ = 0) const { return oscLevel.has_value() ? double(*oscLevel) : extras.value(QLatin1StringView("oscLevel")).toDouble(fallback_); }
    bool hardSyncOr(bool fallback_ = false) const { return hardSync.has_value() ? bool(*hardSync) : extras.value(QLatin1StringView("hardSync")).toBool(fallback_); }
    double syncSemitonesOr(double fallback_ = 0) const { return syncSemitones.has_value() ? double(*syncSemitones) : extras.value(QLatin1StringView("syncSemitones")).toDouble(fallback_); }
    double analogDriftOr(double fallback_ = 0) const { return analogDrift.has_value() ? double(*analogDrift) : extras.value(QLatin1StringView("analogDrift")).toDouble(fallback_); }
    double filterSustainOr(double fallback_ = 0) const { return filterSustain.has_value() ? double(*filterSustain) : extras.value(QLatin1StringView("filterSustain")).toDouble(fallback_); }
    double filterReleaseMsOr(double fallback_ = 0) const { return filterReleaseMs.has_value() ? double(*filterReleaseMs) : extras.value(QLatin1StringView("filterReleaseMs")).toDouble(fallback_); }
    bool retriggerOr(bool fallback_ = false) const { return retrigger.has_value() ? bool(*retrigger) : extras.value(QLatin1StringView("retrigger")).toBool(fallback_); }
    double saturationOr(double fallback_ = 0) const { return saturation.has_value() ? double(*saturation) : extras.value(QLatin1StringView("saturation")).toDouble(fallback_); }
    QString tableOr(const QString& fallback_ = {}) const { return has(Field::Table) ? QString(toJsonString(table)) : extras.value(QLatin1StringView("table")).toString(fallback_); }
    double positionOr(double fallback_ = 0) const { return has(Field::Position) ? double(position) : extras.value(QLatin1StringView("position")).toDouble(fallback_); }
    double semitonesOr(double fallback_ = 0) const { return has(Field::Semitones) ? double(semitones) : extras.value(QLatin1StringView("semitones")).toDouble(fallback_); }
    QString subShapeOr(const QString& fallback_ = {}) const { return has(Field::SubShape) ? QString(toJsonString(subShape)) : extras.value(QLatin1StringView("subShape")).toString(fallback_); }
    int64_t subOctaveOr(int64_t fallback_ = 0) const { return has(Field::SubOctave) ? int64_t(subOctave) : static_cast<int64_t>(extras.value(QLatin1StringView("subOctave")).toInteger(fallback_)); }
    double subLevelOr(double fallback_ = 0) const { return has(Field::SubLevel) ? double(subLevel) : extras.value(QLatin1StringView("subLevel")).toDouble(fallback_); }
    QString filterTypeOr(const QString& fallback_ = {}) const { return has(Field::FilterType) ? QString(toJsonString(filterType)) : extras.value(QLatin1StringView("filterType")).toString(fallback_); }
    double cutoffHzOr(double fallback_ = 0) const { return has(Field::CutoffHz) ? double(cutoffHz) : extras.value(QLatin1StringView("cutoffHz")).toDouble(fallback_); }
    double resonanceOr(double fallback_ = 0) const { return has(Field::Resonance) ? double(resonance) : extras.value(QLatin1StringView("resonance")).toDouble(fallback_); }
    double driveOr(double fallback_ = 0) const { return has(Field::Drive) ? double(drive) : extras.value(QLatin1StringView("drive")).toDouble(fallback_); }
    double filterEnvAmountOr(double fallback_ = 0) const { return has(Field::FilterEnvAmount) ? double(filterEnvAmount) : extras.value(QLatin1StringView("filterEnvAmount")).toDouble(fallback_); }
    double keyTrackOr(double fallback_ = 0) const { return has(Field::KeyTrack) ? double(keyTrack) : extras.value(QLatin1StringView("keyTrack")).toDouble(fallback_); }
    double filterAttackMsOr(double fallback_ = 0) const { return has(Field::FilterAttackMs) ? double(filterAttackMs) : extras.value(QLatin1StringView("filterAttackMs")).toDouble(fallback_); }
    double filterDecayMsOr(double fallback_ = 0) const { return has(Field::FilterDecayMs) ? double(filterDecayMs) : extras.value(QLatin1StringView("filterDecayMs")).toDouble(fallback_); }
    double accentAmountOr(double fallback_ = 0) const { return has(Field::AccentAmount) ? double(accentAmount) : extras.value(QLatin1StringView("accentAmount")).toDouble(fallback_); }
    int64_t accentVelocityOr(int64_t fallback_ = 0) const { return has(Field::AccentVelocity) ? int64_t(accentVelocity) : static_cast<int64_t>(extras.value(QLatin1StringView("accentVelocity")).toInteger(fallback_)); }
    double slideMsOr(double fallback_ = 0) const { return has(Field::SlideMs) ? double(slideMs) : extras.value(QLatin1StringView("slideMs")).toDouble(fallback_); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

using DrumPadTable = std::variant<MidiWavetableName, MidiDrumTableName, QJsonValue>;
DrumPadTable fromJson_DrumPadTable(const QJsonValue& val);
QJsonValue toJson_DrumPadTable(const DrumPadTable& val);

struct DrumPadFilter {
    MidiFilterType type{};
    double cutoffHz{};
    double resonance{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, CutoffHz = 1, Resonance = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const DrumPadFilter&) const = default;
    DrumPadFilter withType(MidiFilterType value) const { DrumPadFilter copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    DrumPadFilter withCutoffHz(double value) const { DrumPadFilter copy = *this; copy.cutoffHz = std::move(value); copy.setOmitted(Field::CutoffHz, false); dropExtrasKey(copy.extras, QStringLiteral("cutoffHz")); return copy; }
    DrumPadFilter withResonance(double value) const { DrumPadFilter copy = *this; copy.resonance = std::move(value); copy.setOmitted(Field::Resonance, false); dropExtrasKey(copy.extras, QStringLiteral("resonance")); return copy; }

    static DrumPadFilter fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(toJsonString(type)) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double cutoffHzOr(double fallback_ = 0) const { return has(Field::CutoffHz) ? double(cutoffHz) : extras.value(QLatin1StringView("cutoffHz")).toDouble(fallback_); }
    double resonanceOr(double fallback_ = 0) const { return has(Field::Resonance) ? double(resonance) : extras.value(QLatin1StringView("resonance")).toDouble(fallback_); }
};

struct DrumPad {
    std::optional<double> pan{};
    std::optional<double> tune{};
    std::optional<int64_t> chokeGroup{};
    std::optional<int64_t> choke{};
    QString name{};
    DrumPadTable table{};
    double position{};
    double semitones{};
    double pitchEnvAmount{};
    double pitchEnvDecayMs{};
    double noiseLevel{};
    double noiseColor{};
    double ringHz{};
    double ringMix{};
    double attackMs{};
    double holdMs{};
    double decayMs{};
    double curve{};
    std::optional<Box<DrumPadFilter>> filter{};
    double level{};
    double velocityToLevel{};
    QJsonObject extras;
    std::bitset<17> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Name = 0, Table = 1, Position = 2, Semitones = 3, PitchEnvAmount = 4, PitchEnvDecayMs = 5, NoiseLevel = 6, NoiseColor = 7, RingHz = 8, RingMix = 9, AttackMs = 10, HoldMs = 11, DecayMs = 12, Curve = 13, Filter = 14, Level = 15, VelocityToLevel = 16 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const DrumPad&) const = default;
    DrumPad withName(QString value) const { DrumPad copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    DrumPad withTable(DrumPadTable value) const { DrumPad copy = *this; copy.table = std::move(value); copy.setOmitted(Field::Table, false); dropExtrasKey(copy.extras, QStringLiteral("table")); return copy; }
    DrumPad withPosition(double value) const { DrumPad copy = *this; copy.position = std::move(value); copy.setOmitted(Field::Position, false); dropExtrasKey(copy.extras, QStringLiteral("position")); return copy; }
    DrumPad withSemitones(double value) const { DrumPad copy = *this; copy.semitones = std::move(value); copy.setOmitted(Field::Semitones, false); dropExtrasKey(copy.extras, QStringLiteral("semitones")); return copy; }
    DrumPad withPitchEnvAmount(double value) const { DrumPad copy = *this; copy.pitchEnvAmount = std::move(value); copy.setOmitted(Field::PitchEnvAmount, false); dropExtrasKey(copy.extras, QStringLiteral("pitchEnvAmount")); return copy; }
    DrumPad withPitchEnvDecayMs(double value) const { DrumPad copy = *this; copy.pitchEnvDecayMs = std::move(value); copy.setOmitted(Field::PitchEnvDecayMs, false); dropExtrasKey(copy.extras, QStringLiteral("pitchEnvDecayMs")); return copy; }
    DrumPad withNoiseLevel(double value) const { DrumPad copy = *this; copy.noiseLevel = std::move(value); copy.setOmitted(Field::NoiseLevel, false); dropExtrasKey(copy.extras, QStringLiteral("noiseLevel")); return copy; }
    DrumPad withNoiseColor(double value) const { DrumPad copy = *this; copy.noiseColor = std::move(value); copy.setOmitted(Field::NoiseColor, false); dropExtrasKey(copy.extras, QStringLiteral("noiseColor")); return copy; }
    DrumPad withRingHz(double value) const { DrumPad copy = *this; copy.ringHz = std::move(value); copy.setOmitted(Field::RingHz, false); dropExtrasKey(copy.extras, QStringLiteral("ringHz")); return copy; }
    DrumPad withRingMix(double value) const { DrumPad copy = *this; copy.ringMix = std::move(value); copy.setOmitted(Field::RingMix, false); dropExtrasKey(copy.extras, QStringLiteral("ringMix")); return copy; }
    DrumPad withAttackMs(double value) const { DrumPad copy = *this; copy.attackMs = std::move(value); copy.setOmitted(Field::AttackMs, false); dropExtrasKey(copy.extras, QStringLiteral("attackMs")); return copy; }
    DrumPad withHoldMs(double value) const { DrumPad copy = *this; copy.holdMs = std::move(value); copy.setOmitted(Field::HoldMs, false); dropExtrasKey(copy.extras, QStringLiteral("holdMs")); return copy; }
    DrumPad withDecayMs(double value) const { DrumPad copy = *this; copy.decayMs = std::move(value); copy.setOmitted(Field::DecayMs, false); dropExtrasKey(copy.extras, QStringLiteral("decayMs")); return copy; }
    DrumPad withCurve(double value) const { DrumPad copy = *this; copy.curve = std::move(value); copy.setOmitted(Field::Curve, false); dropExtrasKey(copy.extras, QStringLiteral("curve")); return copy; }
    DrumPad withFilter(std::optional<Box<DrumPadFilter>> value) const { DrumPad copy = *this; copy.filter = std::move(value); copy.setOmitted(Field::Filter, false); dropExtrasKey(copy.extras, QStringLiteral("filter")); return copy; }
    DrumPad withLevel(double value) const { DrumPad copy = *this; copy.level = std::move(value); copy.setOmitted(Field::Level, false); dropExtrasKey(copy.extras, QStringLiteral("level")); return copy; }
    DrumPad withVelocityToLevel(double value) const { DrumPad copy = *this; copy.velocityToLevel = std::move(value); copy.setOmitted(Field::VelocityToLevel, false); dropExtrasKey(copy.extras, QStringLiteral("velocityToLevel")); return copy; }

    static DrumPad fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double panOr(double fallback_ = 0) const { return pan.has_value() ? double(*pan) : extras.value(QLatin1StringView("pan")).toDouble(fallback_); }
    double tuneOr(double fallback_ = 0) const { return tune.has_value() ? double(*tune) : extras.value(QLatin1StringView("tune")).toDouble(fallback_); }
    int64_t chokeGroupOr(int64_t fallback_ = 0) const { return chokeGroup.has_value() ? int64_t(*chokeGroup) : static_cast<int64_t>(extras.value(QLatin1StringView("chokeGroup")).toInteger(fallback_)); }
    int64_t chokeOr(int64_t fallback_ = 0) const { return choke.has_value() ? int64_t(*choke) : static_cast<int64_t>(extras.value(QLatin1StringView("choke")).toInteger(fallback_)); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    double positionOr(double fallback_ = 0) const { return has(Field::Position) ? double(position) : extras.value(QLatin1StringView("position")).toDouble(fallback_); }
    double semitonesOr(double fallback_ = 0) const { return has(Field::Semitones) ? double(semitones) : extras.value(QLatin1StringView("semitones")).toDouble(fallback_); }
    double pitchEnvAmountOr(double fallback_ = 0) const { return has(Field::PitchEnvAmount) ? double(pitchEnvAmount) : extras.value(QLatin1StringView("pitchEnvAmount")).toDouble(fallback_); }
    double pitchEnvDecayMsOr(double fallback_ = 0) const { return has(Field::PitchEnvDecayMs) ? double(pitchEnvDecayMs) : extras.value(QLatin1StringView("pitchEnvDecayMs")).toDouble(fallback_); }
    double noiseLevelOr(double fallback_ = 0) const { return has(Field::NoiseLevel) ? double(noiseLevel) : extras.value(QLatin1StringView("noiseLevel")).toDouble(fallback_); }
    double noiseColorOr(double fallback_ = 0) const { return has(Field::NoiseColor) ? double(noiseColor) : extras.value(QLatin1StringView("noiseColor")).toDouble(fallback_); }
    double ringHzOr(double fallback_ = 0) const { return has(Field::RingHz) ? double(ringHz) : extras.value(QLatin1StringView("ringHz")).toDouble(fallback_); }
    double ringMixOr(double fallback_ = 0) const { return has(Field::RingMix) ? double(ringMix) : extras.value(QLatin1StringView("ringMix")).toDouble(fallback_); }
    double attackMsOr(double fallback_ = 0) const { return has(Field::AttackMs) ? double(attackMs) : extras.value(QLatin1StringView("attackMs")).toDouble(fallback_); }
    double holdMsOr(double fallback_ = 0) const { return has(Field::HoldMs) ? double(holdMs) : extras.value(QLatin1StringView("holdMs")).toDouble(fallback_); }
    double decayMsOr(double fallback_ = 0) const { return has(Field::DecayMs) ? double(decayMs) : extras.value(QLatin1StringView("decayMs")).toDouble(fallback_); }
    double curveOr(double fallback_ = 0) const { return has(Field::Curve) ? double(curve) : extras.value(QLatin1StringView("curve")).toDouble(fallback_); }
    double levelOr(double fallback_ = 0) const { return has(Field::Level) ? double(level) : extras.value(QLatin1StringView("level")).toDouble(fallback_); }
    double velocityToLevelOr(double fallback_ = 0) const { return has(Field::VelocityToLevel) ? double(velocityToLevel) : extras.value(QLatin1StringView("velocityToLevel")).toDouble(fallback_); }
};

struct MidiInstrumentDrum {
    QString type{};
    std::optional<MidiInstrumentDrumKit> kit{};
    std::optional<QString> preset{};
    std::optional<MidiInstrumentDrumNoteMap> noteMap{};
    std::optional<int64_t> voiceLimit{};
    std::optional<QJsonValue> fableParams{};
    int64_t baseNote{};
    List<DrumPad> pads{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, BaseNote = 1, Pads = 2, GainDb = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiInstrumentDrum&) const = default;
    MidiInstrumentDrum withType(QString value) const { MidiInstrumentDrum copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    MidiInstrumentDrum withBaseNote(int64_t value) const { MidiInstrumentDrum copy = *this; copy.baseNote = std::move(value); copy.setOmitted(Field::BaseNote, false); dropExtrasKey(copy.extras, QStringLiteral("baseNote")); return copy; }
    MidiInstrumentDrum withPads(List<DrumPad> value) const { MidiInstrumentDrum copy = *this; copy.pads = std::move(value); copy.setOmitted(Field::Pads, false); dropExtrasKey(copy.extras, QStringLiteral("pads")); return copy; }
    MidiInstrumentDrum withGainDb(double value) const { MidiInstrumentDrum copy = *this; copy.gainDb = std::move(value); copy.setOmitted(Field::GainDb, false); dropExtrasKey(copy.extras, QStringLiteral("gainDb")); return copy; }

    static MidiInstrumentDrum fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString kitOr(const QString& fallback_ = {}) const { return kit.has_value() ? QString(toJsonString(*kit)) : extras.value(QLatin1StringView("kit")).toString(fallback_); }
    QString presetOr(const QString& fallback_ = {}) const { return preset.has_value() ? QString(*preset) : extras.value(QLatin1StringView("preset")).toString(fallback_); }
    QString noteMapOr(const QString& fallback_ = {}) const { return noteMap.has_value() ? QString(toJsonString(*noteMap)) : extras.value(QLatin1StringView("noteMap")).toString(fallback_); }
    int64_t voiceLimitOr(int64_t fallback_ = 0) const { return voiceLimit.has_value() ? int64_t(*voiceLimit) : static_cast<int64_t>(extras.value(QLatin1StringView("voiceLimit")).toInteger(fallback_)); }
    int64_t baseNoteOr(int64_t fallback_ = 0) const { return has(Field::BaseNote) ? int64_t(baseNote) : static_cast<int64_t>(extras.value(QLatin1StringView("baseNote")).toInteger(fallback_)); }
    double gainDbOr(double fallback_ = 0) const { return has(Field::GainDb) ? double(gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

using MidiInstrument = std::variant<JuceMidiInstrument, SamplerMidiInstrument, ModalMidiInstrument, VstMidiInstrument, MidiInstrumentSubtractive, MidiInstrumentWavetable, MidiInstrumentBass, MidiInstrumentDrum, QJsonValue>;
MidiInstrument fromJson_MidiInstrument(const QJsonValue& val);
QJsonValue toJson_MidiInstrument(const MidiInstrument& val);

struct TimelineChord {
    QString id{};
    int64_t startTick{};
    int64_t durationTick{};
    int64_t root{};
    ChordQuality quality{};
    int64_t inversion{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, StartTick = 1, DurationTick = 2, Root = 3, Quality = 4, Inversion = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineChord&) const = default;
    TimelineChord withId(QString value) const { TimelineChord copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineChord withStartTick(int64_t value) const { TimelineChord copy = *this; copy.startTick = std::move(value); copy.setOmitted(Field::StartTick, false); dropExtrasKey(copy.extras, QStringLiteral("startTick")); return copy; }
    TimelineChord withDurationTick(int64_t value) const { TimelineChord copy = *this; copy.durationTick = std::move(value); copy.setOmitted(Field::DurationTick, false); dropExtrasKey(copy.extras, QStringLiteral("durationTick")); return copy; }
    TimelineChord withRoot(int64_t value) const { TimelineChord copy = *this; copy.root = std::move(value); copy.setOmitted(Field::Root, false); dropExtrasKey(copy.extras, QStringLiteral("root")); return copy; }
    TimelineChord withQuality(ChordQuality value) const { TimelineChord copy = *this; copy.quality = std::move(value); copy.setOmitted(Field::Quality, false); dropExtrasKey(copy.extras, QStringLiteral("quality")); return copy; }
    TimelineChord withInversion(int64_t value) const { TimelineChord copy = *this; copy.inversion = std::move(value); copy.setOmitted(Field::Inversion, false); dropExtrasKey(copy.extras, QStringLiteral("inversion")); return copy; }

    static TimelineChord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    int64_t startTickOr(int64_t fallback_ = 0) const { return has(Field::StartTick) ? int64_t(startTick) : static_cast<int64_t>(extras.value(QLatin1StringView("startTick")).toInteger(fallback_)); }
    int64_t durationTickOr(int64_t fallback_ = 0) const { return has(Field::DurationTick) ? int64_t(durationTick) : static_cast<int64_t>(extras.value(QLatin1StringView("durationTick")).toInteger(fallback_)); }
    int64_t rootOr(int64_t fallback_ = 0) const { return has(Field::Root) ? int64_t(root) : static_cast<int64_t>(extras.value(QLatin1StringView("root")).toInteger(fallback_)); }
    QString qualityOr(const QString& fallback_ = {}) const { return has(Field::Quality) ? QString(toJsonString(quality)) : extras.value(QLatin1StringView("quality")).toString(fallback_); }
    int64_t inversionOr(int64_t fallback_ = 0) const { return has(Field::Inversion) ? int64_t(inversion) : static_cast<int64_t>(extras.value(QLatin1StringView("inversion")).toInteger(fallback_)); }
};

struct AutomationTargetMixer {
    QString kind{};
    AutomationTargetMixerParam param{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, Param = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AutomationTargetMixer&) const = default;
    AutomationTargetMixer withKind(QString value) const { AutomationTargetMixer copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    AutomationTargetMixer withParam(AutomationTargetMixerParam value) const { AutomationTargetMixer copy = *this; copy.param = std::move(value); copy.setOmitted(Field::Param, false); dropExtrasKey(copy.extras, QStringLiteral("param")); return copy; }

    static AutomationTargetMixer fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString paramOr(const QString& fallback_ = {}) const { return has(Field::Param) ? QString(toJsonString(param)) : extras.value(QLatin1StringView("param")).toString(fallback_); }
};

struct AutomationTargetDevice {
    QString kind{};
    QString deviceId{};
    QString param{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, DeviceId = 1, Param = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AutomationTargetDevice&) const = default;
    AutomationTargetDevice withKind(QString value) const { AutomationTargetDevice copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    AutomationTargetDevice withDeviceId(QString value) const { AutomationTargetDevice copy = *this; copy.deviceId = std::move(value); copy.setOmitted(Field::DeviceId, false); dropExtrasKey(copy.extras, QStringLiteral("deviceId")); return copy; }
    AutomationTargetDevice withParam(QString value) const { AutomationTargetDevice copy = *this; copy.param = std::move(value); copy.setOmitted(Field::Param, false); dropExtrasKey(copy.extras, QStringLiteral("param")); return copy; }

    static AutomationTargetDevice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString deviceIdOr(const QString& fallback_ = {}) const { return has(Field::DeviceId) ? QString(deviceId) : extras.value(QLatin1StringView("deviceId")).toString(fallback_); }
    QString paramOr(const QString& fallback_ = {}) const { return has(Field::Param) ? QString(param) : extras.value(QLatin1StringView("param")).toString(fallback_); }
};

struct AutomationTargetClip {
    QString kind{};
    QString property{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, Property = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AutomationTargetClip&) const = default;
    AutomationTargetClip withKind(QString value) const { AutomationTargetClip copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    AutomationTargetClip withProperty(QString value) const { AutomationTargetClip copy = *this; copy.property = std::move(value); copy.setOmitted(Field::Property, false); dropExtrasKey(copy.extras, QStringLiteral("property")); return copy; }

    static AutomationTargetClip fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString propertyOr(const QString& fallback_ = {}) const { return has(Field::Property) ? QString(property) : extras.value(QLatin1StringView("property")).toString(fallback_); }
};

using AutomationTarget = std::variant<AutomationTargetMixer, AutomationTargetDevice, AutomationTargetClip, QJsonValue>;
AutomationTarget fromJson_AutomationTarget(const QJsonValue& val);
QJsonValue toJson_AutomationTarget(const AutomationTarget& val);

struct AutomationLanePointsItem {
    double timeMs{};
    double value{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TimeMs = 0, Value = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AutomationLanePointsItem&) const = default;
    AutomationLanePointsItem withTimeMs(double value) const { AutomationLanePointsItem copy = *this; copy.timeMs = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeMs")); return copy; }
    AutomationLanePointsItem withValue(double value) const { AutomationLanePointsItem copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }

    static AutomationLanePointsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double timeMsOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(timeMs) : extras.value(QLatin1StringView("timeMs")).toDouble(fallback_); }
    double valueOr(double fallback_ = 0) const { return has(Field::Value) ? double(value) : extras.value(QLatin1StringView("value")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct AutomationLane {
    QString id{};
    AutomationTarget target{};
    List<AutomationLanePointsItem> points{};
    std::optional<bool> enabled{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Target = 1, Points = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AutomationLane&) const = default;
    AutomationLane withId(QString value) const { AutomationLane copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    AutomationLane withTarget(AutomationTarget value) const { AutomationLane copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }
    AutomationLane withPoints(List<AutomationLanePointsItem> value) const { AutomationLane copy = *this; copy.points = std::move(value); copy.setOmitted(Field::Points, false); dropExtrasKey(copy.extras, QStringLiteral("points")); return copy; }

    static AutomationLane fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return enabled.has_value() ? bool(*enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
};

struct StepKey {
    int64_t tonic{};
    StepKeyMode mode{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Tonic = 0, Mode = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepKey&) const = default;
    StepKey withTonic(int64_t value) const { StepKey copy = *this; copy.tonic = std::move(value); copy.setOmitted(Field::Tonic, false); dropExtrasKey(copy.extras, QStringLiteral("tonic")); return copy; }
    StepKey withMode(StepKeyMode value) const { StepKey copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }

    static StepKey fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t tonicOr(int64_t fallback_ = 0) const { return has(Field::Tonic) ? int64_t(tonic) : static_cast<int64_t>(extras.value(QLatin1StringView("tonic")).toInteger(fallback_)); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
};

struct StepRowAssignmentNote {
    QString type{};
    int64_t pitch{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Pitch = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepRowAssignmentNote&) const = default;
    StepRowAssignmentNote withType(QString value) const { StepRowAssignmentNote copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    StepRowAssignmentNote withPitch(int64_t value) const { StepRowAssignmentNote copy = *this; copy.pitch = std::move(value); copy.setOmitted(Field::Pitch, false); dropExtrasKey(copy.extras, QStringLiteral("pitch")); return copy; }

    static StepRowAssignmentNote fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    int64_t pitchOr(int64_t fallback_ = 0) const { return has(Field::Pitch) ? int64_t(pitch) : static_cast<int64_t>(extras.value(QLatin1StringView("pitch")).toInteger(fallback_)); }
};

struct StepRowAssignmentMelodic {
    QString type{};
    int64_t pitch{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Pitch = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepRowAssignmentMelodic&) const = default;
    StepRowAssignmentMelodic withType(QString value) const { StepRowAssignmentMelodic copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    StepRowAssignmentMelodic withPitch(int64_t value) const { StepRowAssignmentMelodic copy = *this; copy.pitch = std::move(value); copy.setOmitted(Field::Pitch, false); dropExtrasKey(copy.extras, QStringLiteral("pitch")); return copy; }

    static StepRowAssignmentMelodic fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    int64_t pitchOr(int64_t fallback_ = 0) const { return has(Field::Pitch) ? int64_t(pitch) : static_cast<int64_t>(extras.value(QLatin1StringView("pitch")).toInteger(fallback_)); }
};

struct StepRowAssignmentKit {
    QString type{};
    int64_t pad{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Pad = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepRowAssignmentKit&) const = default;
    StepRowAssignmentKit withType(QString value) const { StepRowAssignmentKit copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    StepRowAssignmentKit withPad(int64_t value) const { StepRowAssignmentKit copy = *this; copy.pad = std::move(value); copy.setOmitted(Field::Pad, false); dropExtrasKey(copy.extras, QStringLiteral("pad")); return copy; }

    static StepRowAssignmentKit fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    int64_t padOr(int64_t fallback_ = 0) const { return has(Field::Pad) ? int64_t(pad) : static_cast<int64_t>(extras.value(QLatin1StringView("pad")).toInteger(fallback_)); }
};

struct StepRowAssignmentDegree {
    QString type{};
    StepDegree degree{};
    int64_t octave{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Degree = 1, Octave = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepRowAssignmentDegree&) const = default;
    StepRowAssignmentDegree withType(QString value) const { StepRowAssignmentDegree copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    StepRowAssignmentDegree withDegree(StepDegree value) const { StepRowAssignmentDegree copy = *this; copy.degree = std::move(value); copy.setOmitted(Field::Degree, false); dropExtrasKey(copy.extras, QStringLiteral("degree")); return copy; }
    StepRowAssignmentDegree withOctave(int64_t value) const { StepRowAssignmentDegree copy = *this; copy.octave = std::move(value); copy.setOmitted(Field::Octave, false); dropExtrasKey(copy.extras, QStringLiteral("octave")); return copy; }

    static StepRowAssignmentDegree fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString degreeOr(const QString& fallback_ = {}) const { return has(Field::Degree) ? QString(toJsonString(degree)) : extras.value(QLatin1StringView("degree")).toString(fallback_); }
    int64_t octaveOr(int64_t fallback_ = 0) const { return has(Field::Octave) ? int64_t(octave) : static_cast<int64_t>(extras.value(QLatin1StringView("octave")).toInteger(fallback_)); }
};

struct StepAutomationTargetCc {
    QString kind{};
    int64_t cc{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, Cc = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepAutomationTargetCc&) const = default;
    StepAutomationTargetCc withKind(QString value) const { StepAutomationTargetCc copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    StepAutomationTargetCc withCc(int64_t value) const { StepAutomationTargetCc copy = *this; copy.cc = std::move(value); copy.setOmitted(Field::Cc, false); dropExtrasKey(copy.extras, QStringLiteral("cc")); return copy; }

    static StepAutomationTargetCc fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    int64_t ccOr(int64_t fallback_ = 0) const { return has(Field::Cc) ? int64_t(cc) : static_cast<int64_t>(extras.value(QLatin1StringView("cc")).toInteger(fallback_)); }
};

struct StepAutomationTargetPitchBend {
    QString kind{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepAutomationTargetPitchBend&) const = default;
    StepAutomationTargetPitchBend withKind(QString value) const { StepAutomationTargetPitchBend copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static StepAutomationTargetPitchBend fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
};

struct StepAutomationTargetChannelPressure {
    QString kind{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepAutomationTargetChannelPressure&) const = default;
    StepAutomationTargetChannelPressure withKind(QString value) const { StepAutomationTargetChannelPressure copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static StepAutomationTargetChannelPressure fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
};

struct StepAutomationTargetDevice {
    QString kind{};
    QString deviceId{};
    QString param{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, DeviceId = 1, Param = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepAutomationTargetDevice&) const = default;
    StepAutomationTargetDevice withKind(QString value) const { StepAutomationTargetDevice copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    StepAutomationTargetDevice withDeviceId(QString value) const { StepAutomationTargetDevice copy = *this; copy.deviceId = std::move(value); copy.setOmitted(Field::DeviceId, false); dropExtrasKey(copy.extras, QStringLiteral("deviceId")); return copy; }
    StepAutomationTargetDevice withParam(QString value) const { StepAutomationTargetDevice copy = *this; copy.param = std::move(value); copy.setOmitted(Field::Param, false); dropExtrasKey(copy.extras, QStringLiteral("param")); return copy; }

    static StepAutomationTargetDevice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString deviceIdOr(const QString& fallback_ = {}) const { return has(Field::DeviceId) ? QString(deviceId) : extras.value(QLatin1StringView("deviceId")).toString(fallback_); }
    QString paramOr(const QString& fallback_ = {}) const { return has(Field::Param) ? QString(param) : extras.value(QLatin1StringView("param")).toString(fallback_); }
};

using StepAutomationTarget = std::variant<StepAutomationTargetCc, StepAutomationTargetPitchBend, StepAutomationTargetChannelPressure, StepAutomationTargetDevice, QJsonValue>;
StepAutomationTarget fromJson_StepAutomationTarget(const QJsonValue& val);
QJsonValue toJson_StepAutomationTarget(const StepAutomationTarget& val);

struct StepRowAssignmentAutomation {
    QString type{};
    StepAutomationTarget target{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Target = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepRowAssignmentAutomation&) const = default;
    StepRowAssignmentAutomation withType(QString value) const { StepRowAssignmentAutomation copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    StepRowAssignmentAutomation withTarget(StepAutomationTarget value) const { StepRowAssignmentAutomation copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }

    static StepRowAssignmentAutomation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
};

using StepRowAssignment = std::variant<StepRowAssignmentNote, StepRowAssignmentMelodic, StepRowAssignmentKit, StepRowAssignmentDegree, StepRowAssignmentAutomation, QJsonValue>;
StepRowAssignment fromJson_StepRowAssignment(const QJsonValue& val);
QJsonValue toJson_StepRowAssignment(const StepRowAssignment& val);

struct StepConditionAlways {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepConditionAlways&) const = default;
    StepConditionAlways withType(QString value) const { StepConditionAlways copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static StepConditionAlways fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
};

struct StepConditionRecurrence {
    QString type{};
    int64_t iteration{};
    int64_t cycles{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Iteration = 1, Cycles = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepConditionRecurrence&) const = default;
    StepConditionRecurrence withType(QString value) const { StepConditionRecurrence copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    StepConditionRecurrence withIteration(int64_t value) const { StepConditionRecurrence copy = *this; copy.iteration = std::move(value); copy.setOmitted(Field::Iteration, false); dropExtrasKey(copy.extras, QStringLiteral("iteration")); return copy; }
    StepConditionRecurrence withCycles(int64_t value) const { StepConditionRecurrence copy = *this; copy.cycles = std::move(value); copy.setOmitted(Field::Cycles, false); dropExtrasKey(copy.extras, QStringLiteral("cycles")); return copy; }

    static StepConditionRecurrence fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    int64_t iterationOr(int64_t fallback_ = 0) const { return has(Field::Iteration) ? int64_t(iteration) : static_cast<int64_t>(extras.value(QLatin1StringView("iteration")).toInteger(fallback_)); }
    int64_t cyclesOr(int64_t fallback_ = 0) const { return has(Field::Cycles) ? int64_t(cycles) : static_cast<int64_t>(extras.value(QLatin1StringView("cycles")).toInteger(fallback_)); }
};

struct StepConditionFirst {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepConditionFirst&) const = default;
    StepConditionFirst withType(QString value) const { StepConditionFirst copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static StepConditionFirst fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
};

struct StepConditionLast {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepConditionLast&) const = default;
    StepConditionLast withType(QString value) const { StepConditionLast copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static StepConditionLast fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
};

using StepCondition = std::variant<StepConditionAlways, StepConditionRecurrence, StepConditionFirst, StepConditionLast, QJsonValue>;
StepCondition fromJson_StepCondition(const QJsonValue& val);
QJsonValue toJson_StepCondition(const StepCondition& val);

struct StepCell {
    std::optional<bool> on{};
    std::optional<int64_t> velocity{};
    std::optional<int64_t> gate{};
    std::optional<bool> tie{};
    std::optional<int64_t> note{};
    std::optional<int64_t> octave{};
    std::optional<int64_t> repeat{};
    std::optional<int64_t> chance{};
    std::optional<int64_t> offset{};
    std::optional<StepRate> stepRate{};
    std::optional<bool> skip{};
    std::optional<double> value{};
    std::optional<Box<StepCondition>> condition{};
    std::optional<int64_t> midiChannel{};
    std::optional<int64_t> articulation{};
    std::optional<int64_t> velocityRamp{};
    std::optional<int64_t> velocityCurve{};
    std::optional<int64_t> distribution{};
    QJsonObject extras;

    bool operator==(const StepCell&) const = default;

    static StepCell fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    bool onOr(bool fallback_ = false) const { return on.has_value() ? bool(*on) : extras.value(QLatin1StringView("on")).toBool(fallback_); }
    int64_t velocityOr(int64_t fallback_ = 0) const { return velocity.has_value() ? int64_t(*velocity) : static_cast<int64_t>(extras.value(QLatin1StringView("velocity")).toInteger(fallback_)); }
    int64_t gateOr(int64_t fallback_ = 0) const { return gate.has_value() ? int64_t(*gate) : static_cast<int64_t>(extras.value(QLatin1StringView("gate")).toInteger(fallback_)); }
    bool tieOr(bool fallback_ = false) const { return tie.has_value() ? bool(*tie) : extras.value(QLatin1StringView("tie")).toBool(fallback_); }
    int64_t noteOr(int64_t fallback_ = 0) const { return note.has_value() ? int64_t(*note) : static_cast<int64_t>(extras.value(QLatin1StringView("note")).toInteger(fallback_)); }
    int64_t octaveOr(int64_t fallback_ = 0) const { return octave.has_value() ? int64_t(*octave) : static_cast<int64_t>(extras.value(QLatin1StringView("octave")).toInteger(fallback_)); }
    int64_t repeatOr(int64_t fallback_ = 0) const { return repeat.has_value() ? int64_t(*repeat) : static_cast<int64_t>(extras.value(QLatin1StringView("repeat")).toInteger(fallback_)); }
    int64_t chanceOr(int64_t fallback_ = 0) const { return chance.has_value() ? int64_t(*chance) : static_cast<int64_t>(extras.value(QLatin1StringView("chance")).toInteger(fallback_)); }
    int64_t offsetOr(int64_t fallback_ = 0) const { return offset.has_value() ? int64_t(*offset) : static_cast<int64_t>(extras.value(QLatin1StringView("offset")).toInteger(fallback_)); }
    QString stepRateOr(const QString& fallback_ = {}) const { return stepRate.has_value() ? QString(toJsonString(*stepRate)) : extras.value(QLatin1StringView("stepRate")).toString(fallback_); }
    bool skipOr(bool fallback_ = false) const { return skip.has_value() ? bool(*skip) : extras.value(QLatin1StringView("skip")).toBool(fallback_); }
    double valueOr(double fallback_ = 0) const { return value.has_value() ? double(*value) : extras.value(QLatin1StringView("value")).toDouble(fallback_); }
    int64_t midiChannelOr(int64_t fallback_ = 0) const { return midiChannel.has_value() ? int64_t(*midiChannel) : static_cast<int64_t>(extras.value(QLatin1StringView("midiChannel")).toInteger(fallback_)); }
    int64_t articulationOr(int64_t fallback_ = 0) const { return articulation.has_value() ? int64_t(*articulation) : static_cast<int64_t>(extras.value(QLatin1StringView("articulation")).toInteger(fallback_)); }
    int64_t velocityRampOr(int64_t fallback_ = 0) const { return velocityRamp.has_value() ? int64_t(*velocityRamp) : static_cast<int64_t>(extras.value(QLatin1StringView("velocityRamp")).toInteger(fallback_)); }
    int64_t velocityCurveOr(int64_t fallback_ = 0) const { return velocityCurve.has_value() ? int64_t(*velocityCurve) : static_cast<int64_t>(extras.value(QLatin1StringView("velocityCurve")).toInteger(fallback_)); }
    int64_t distributionOr(int64_t fallback_ = 0) const { return distribution.has_value() ? int64_t(*distribution) : static_cast<int64_t>(extras.value(QLatin1StringView("distribution")).toInteger(fallback_)); }
};

struct StepRow {
    QString id{};
    StepRowAssignment assignment{};
    std::optional<QString> name{};
    std::optional<QString> color{};
    bool mute{};
    bool solo{};
    int64_t lengthSteps{};
    int64_t loopStart{};
    int64_t loopEnd{};
    StepRate stepRate{};
    StepPlaybackMode playback{};
    int64_t midiChannel{};
    StepAutomationMode automationMode{};
    std::vector<StepEditMode> subrows{};
    std::optional<bool> subrowsExpanded{};
    List<StepCell> steps{};
    QJsonObject extras;
    std::bitset<13> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Assignment = 1, Mute = 2, Solo = 3, LengthSteps = 4, LoopStart = 5, LoopEnd = 6, StepRate = 7, Playback = 8, MidiChannel = 9, AutomationMode = 10, Subrows = 11, Steps = 12 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepRow&) const = default;
    StepRow withId(QString value) const { StepRow copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    StepRow withAssignment(StepRowAssignment value) const { StepRow copy = *this; copy.assignment = std::move(value); copy.setOmitted(Field::Assignment, false); dropExtrasKey(copy.extras, QStringLiteral("assignment")); return copy; }
    StepRow withMute(bool value) const { StepRow copy = *this; copy.mute = std::move(value); copy.setOmitted(Field::Mute, false); dropExtrasKey(copy.extras, QStringLiteral("mute")); return copy; }
    StepRow withSolo(bool value) const { StepRow copy = *this; copy.solo = std::move(value); copy.setOmitted(Field::Solo, false); dropExtrasKey(copy.extras, QStringLiteral("solo")); return copy; }
    StepRow withLengthSteps(int64_t value) const { StepRow copy = *this; copy.lengthSteps = std::move(value); copy.setOmitted(Field::LengthSteps, false); dropExtrasKey(copy.extras, QStringLiteral("lengthSteps")); return copy; }
    StepRow withLoopStart(int64_t value) const { StepRow copy = *this; copy.loopStart = std::move(value); copy.setOmitted(Field::LoopStart, false); dropExtrasKey(copy.extras, QStringLiteral("loopStart")); return copy; }
    StepRow withLoopEnd(int64_t value) const { StepRow copy = *this; copy.loopEnd = std::move(value); copy.setOmitted(Field::LoopEnd, false); dropExtrasKey(copy.extras, QStringLiteral("loopEnd")); return copy; }
    StepRow withStepRate(StepRate value) const { StepRow copy = *this; copy.stepRate = std::move(value); copy.setOmitted(Field::StepRate, false); dropExtrasKey(copy.extras, QStringLiteral("stepRate")); return copy; }
    StepRow withPlayback(StepPlaybackMode value) const { StepRow copy = *this; copy.playback = std::move(value); copy.setOmitted(Field::Playback, false); dropExtrasKey(copy.extras, QStringLiteral("playback")); return copy; }
    StepRow withMidiChannel(int64_t value) const { StepRow copy = *this; copy.midiChannel = std::move(value); copy.setOmitted(Field::MidiChannel, false); dropExtrasKey(copy.extras, QStringLiteral("midiChannel")); return copy; }
    StepRow withAutomationMode(StepAutomationMode value) const { StepRow copy = *this; copy.automationMode = std::move(value); copy.setOmitted(Field::AutomationMode, false); dropExtrasKey(copy.extras, QStringLiteral("automationMode")); return copy; }
    StepRow withSubrows(std::vector<StepEditMode> value) const { StepRow copy = *this; copy.subrows = std::move(value); copy.setOmitted(Field::Subrows, false); dropExtrasKey(copy.extras, QStringLiteral("subrows")); return copy; }
    StepRow withSteps(List<StepCell> value) const { StepRow copy = *this; copy.steps = std::move(value); copy.setOmitted(Field::Steps, false); dropExtrasKey(copy.extras, QStringLiteral("steps")); return copy; }

    static StepRow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return name.has_value() ? QString(*name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return color.has_value() ? QString(*color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    bool muteOr(bool fallback_ = false) const { return has(Field::Mute) ? bool(mute) : extras.value(QLatin1StringView("mute")).toBool(fallback_); }
    bool soloOr(bool fallback_ = false) const { return has(Field::Solo) ? bool(solo) : extras.value(QLatin1StringView("solo")).toBool(fallback_); }
    int64_t lengthStepsOr(int64_t fallback_ = 0) const { return has(Field::LengthSteps) ? int64_t(lengthSteps) : static_cast<int64_t>(extras.value(QLatin1StringView("lengthSteps")).toInteger(fallback_)); }
    int64_t loopStartOr(int64_t fallback_ = 0) const { return has(Field::LoopStart) ? int64_t(loopStart) : static_cast<int64_t>(extras.value(QLatin1StringView("loopStart")).toInteger(fallback_)); }
    int64_t loopEndOr(int64_t fallback_ = 0) const { return has(Field::LoopEnd) ? int64_t(loopEnd) : static_cast<int64_t>(extras.value(QLatin1StringView("loopEnd")).toInteger(fallback_)); }
    QString stepRateOr(const QString& fallback_ = {}) const { return has(Field::StepRate) ? QString(toJsonString(stepRate)) : extras.value(QLatin1StringView("stepRate")).toString(fallback_); }
    QString playbackOr(const QString& fallback_ = {}) const { return has(Field::Playback) ? QString(toJsonString(playback)) : extras.value(QLatin1StringView("playback")).toString(fallback_); }
    int64_t midiChannelOr(int64_t fallback_ = 0) const { return has(Field::MidiChannel) ? int64_t(midiChannel) : static_cast<int64_t>(extras.value(QLatin1StringView("midiChannel")).toInteger(fallback_)); }
    QString automationModeOr(const QString& fallback_ = {}) const { return has(Field::AutomationMode) ? QString(toJsonString(automationMode)) : extras.value(QLatin1StringView("automationMode")).toString(fallback_); }
    bool subrowsExpandedOr(bool fallback_ = false) const { return subrowsExpanded.has_value() ? bool(*subrowsExpanded) : extras.value(QLatin1StringView("subrowsExpanded")).toBool(fallback_); }
};

struct StepPattern {
    int64_t version{};
    int64_t seed{};
    int64_t lengthSteps{};
    StepRate stepRate{};
    StepPlaybackMode playback{};
    bool legato{};
    int64_t swing{};
    StepSwingDivision swingDivision{};
    StepPitchSource pitchSource{};
    std::optional<Box<StepKey>> key{};
    StepScaleId scale{};
    bool noTranspose{};
    bool scaleQuantize{};
    int64_t midiChannel{};
    StepAutomationMode automationMode{};
    bool mono{};
    QString name{};
    std::optional<StepRowSort> rowSort{};
    List<StepRow> rows{};
    QJsonObject extras;
    std::bitset<17> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Version = 0, Seed = 1, LengthSteps = 2, StepRate = 3, Playback = 4, Legato = 5, Swing = 6, SwingDivision = 7, PitchSource = 8, Scale = 9, NoTranspose = 10, ScaleQuantize = 11, MidiChannel = 12, AutomationMode = 13, Mono = 14, Name = 15, Rows = 16 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StepPattern&) const = default;
    StepPattern withVersion(int64_t value) const { StepPattern copy = *this; copy.version = std::move(value); copy.setOmitted(Field::Version, false); dropExtrasKey(copy.extras, QStringLiteral("version")); return copy; }
    StepPattern withSeed(int64_t value) const { StepPattern copy = *this; copy.seed = std::move(value); copy.setOmitted(Field::Seed, false); dropExtrasKey(copy.extras, QStringLiteral("seed")); return copy; }
    StepPattern withLengthSteps(int64_t value) const { StepPattern copy = *this; copy.lengthSteps = std::move(value); copy.setOmitted(Field::LengthSteps, false); dropExtrasKey(copy.extras, QStringLiteral("lengthSteps")); return copy; }
    StepPattern withStepRate(StepRate value) const { StepPattern copy = *this; copy.stepRate = std::move(value); copy.setOmitted(Field::StepRate, false); dropExtrasKey(copy.extras, QStringLiteral("stepRate")); return copy; }
    StepPattern withPlayback(StepPlaybackMode value) const { StepPattern copy = *this; copy.playback = std::move(value); copy.setOmitted(Field::Playback, false); dropExtrasKey(copy.extras, QStringLiteral("playback")); return copy; }
    StepPattern withLegato(bool value) const { StepPattern copy = *this; copy.legato = std::move(value); copy.setOmitted(Field::Legato, false); dropExtrasKey(copy.extras, QStringLiteral("legato")); return copy; }
    StepPattern withSwing(int64_t value) const { StepPattern copy = *this; copy.swing = std::move(value); copy.setOmitted(Field::Swing, false); dropExtrasKey(copy.extras, QStringLiteral("swing")); return copy; }
    StepPattern withSwingDivision(StepSwingDivision value) const { StepPattern copy = *this; copy.swingDivision = std::move(value); copy.setOmitted(Field::SwingDivision, false); dropExtrasKey(copy.extras, QStringLiteral("swingDivision")); return copy; }
    StepPattern withPitchSource(StepPitchSource value) const { StepPattern copy = *this; copy.pitchSource = std::move(value); copy.setOmitted(Field::PitchSource, false); dropExtrasKey(copy.extras, QStringLiteral("pitchSource")); return copy; }
    StepPattern withScale(StepScaleId value) const { StepPattern copy = *this; copy.scale = std::move(value); copy.setOmitted(Field::Scale, false); dropExtrasKey(copy.extras, QStringLiteral("scale")); return copy; }
    StepPattern withNoTranspose(bool value) const { StepPattern copy = *this; copy.noTranspose = std::move(value); copy.setOmitted(Field::NoTranspose, false); dropExtrasKey(copy.extras, QStringLiteral("noTranspose")); return copy; }
    StepPattern withScaleQuantize(bool value) const { StepPattern copy = *this; copy.scaleQuantize = std::move(value); copy.setOmitted(Field::ScaleQuantize, false); dropExtrasKey(copy.extras, QStringLiteral("scaleQuantize")); return copy; }
    StepPattern withMidiChannel(int64_t value) const { StepPattern copy = *this; copy.midiChannel = std::move(value); copy.setOmitted(Field::MidiChannel, false); dropExtrasKey(copy.extras, QStringLiteral("midiChannel")); return copy; }
    StepPattern withAutomationMode(StepAutomationMode value) const { StepPattern copy = *this; copy.automationMode = std::move(value); copy.setOmitted(Field::AutomationMode, false); dropExtrasKey(copy.extras, QStringLiteral("automationMode")); return copy; }
    StepPattern withMono(bool value) const { StepPattern copy = *this; copy.mono = std::move(value); copy.setOmitted(Field::Mono, false); dropExtrasKey(copy.extras, QStringLiteral("mono")); return copy; }
    StepPattern withName(QString value) const { StepPattern copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    StepPattern withRows(List<StepRow> value) const { StepPattern copy = *this; copy.rows = std::move(value); copy.setOmitted(Field::Rows, false); dropExtrasKey(copy.extras, QStringLiteral("rows")); return copy; }

    static StepPattern fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t versionOr(int64_t fallback_ = 0) const { return has(Field::Version) ? int64_t(version) : static_cast<int64_t>(extras.value(QLatin1StringView("version")).toInteger(fallback_)); }
    int64_t seedOr(int64_t fallback_ = 0) const { return has(Field::Seed) ? int64_t(seed) : static_cast<int64_t>(extras.value(QLatin1StringView("seed")).toInteger(fallback_)); }
    int64_t lengthStepsOr(int64_t fallback_ = 0) const { return has(Field::LengthSteps) ? int64_t(lengthSteps) : static_cast<int64_t>(extras.value(QLatin1StringView("lengthSteps")).toInteger(fallback_)); }
    QString stepRateOr(const QString& fallback_ = {}) const { return has(Field::StepRate) ? QString(toJsonString(stepRate)) : extras.value(QLatin1StringView("stepRate")).toString(fallback_); }
    QString playbackOr(const QString& fallback_ = {}) const { return has(Field::Playback) ? QString(toJsonString(playback)) : extras.value(QLatin1StringView("playback")).toString(fallback_); }
    bool legatoOr(bool fallback_ = false) const { return has(Field::Legato) ? bool(legato) : extras.value(QLatin1StringView("legato")).toBool(fallback_); }
    int64_t swingOr(int64_t fallback_ = 0) const { return has(Field::Swing) ? int64_t(swing) : static_cast<int64_t>(extras.value(QLatin1StringView("swing")).toInteger(fallback_)); }
    QString swingDivisionOr(const QString& fallback_ = {}) const { return has(Field::SwingDivision) ? QString(toJsonString(swingDivision)) : extras.value(QLatin1StringView("swingDivision")).toString(fallback_); }
    QString pitchSourceOr(const QString& fallback_ = {}) const { return has(Field::PitchSource) ? QString(toJsonString(pitchSource)) : extras.value(QLatin1StringView("pitchSource")).toString(fallback_); }
    QString scaleOr(const QString& fallback_ = {}) const { return has(Field::Scale) ? QString(toJsonString(scale)) : extras.value(QLatin1StringView("scale")).toString(fallback_); }
    bool noTransposeOr(bool fallback_ = false) const { return has(Field::NoTranspose) ? bool(noTranspose) : extras.value(QLatin1StringView("noTranspose")).toBool(fallback_); }
    bool scaleQuantizeOr(bool fallback_ = false) const { return has(Field::ScaleQuantize) ? bool(scaleQuantize) : extras.value(QLatin1StringView("scaleQuantize")).toBool(fallback_); }
    int64_t midiChannelOr(int64_t fallback_ = 0) const { return has(Field::MidiChannel) ? int64_t(midiChannel) : static_cast<int64_t>(extras.value(QLatin1StringView("midiChannel")).toInteger(fallback_)); }
    QString automationModeOr(const QString& fallback_ = {}) const { return has(Field::AutomationMode) ? QString(toJsonString(automationMode)) : extras.value(QLatin1StringView("automationMode")).toString(fallback_); }
    bool monoOr(bool fallback_ = false) const { return has(Field::Mono) ? bool(mono) : extras.value(QLatin1StringView("mono")).toBool(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString rowSortOr(const QString& fallback_ = {}) const { return rowSort.has_value() ? QString(toJsonString(*rowSort)) : extras.value(QLatin1StringView("rowSort")).toString(fallback_); }
};

struct TimelineTrack {
    QString id{};
    QString name{};
    TimelineTrackType type{};
    int64_t index{};
    std::optional<QString> folderId{};
    bool visible{};
    bool locked{};
    std::optional<bool> muted{};
    std::optional<bool> solo{};
    std::optional<double> heightPx{};
    std::optional<List<TrackEffect>> effects{};
    std::optional<Box<MidiInstrument>> instrument{};
    std::optional<double> volumeDb{};
    std::optional<double> pan{};
    std::optional<List<TimelineChord>> chords{};
    std::optional<List<AutomationLane>> automation{};
    std::optional<TimelineTrackAutomationMode> automationMode{};
    std::optional<MusicRole> musicRole{};
    std::optional<Box<StepPattern>> stepTemplate{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Name = 1, Type = 2, Index = 3, Visible = 4, Locked = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineTrack&) const = default;
    TimelineTrack withId(QString value) const { TimelineTrack copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineTrack withName(QString value) const { TimelineTrack copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    TimelineTrack withType(TimelineTrackType value) const { TimelineTrack copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    TimelineTrack withIndex(int64_t value) const { TimelineTrack copy = *this; copy.index = std::move(value); copy.setOmitted(Field::Index, false); dropExtrasKey(copy.extras, QStringLiteral("index")); return copy; }
    TimelineTrack withVisible(bool value) const { TimelineTrack copy = *this; copy.visible = std::move(value); copy.setOmitted(Field::Visible, false); dropExtrasKey(copy.extras, QStringLiteral("visible")); return copy; }
    TimelineTrack withLocked(bool value) const { TimelineTrack copy = *this; copy.locked = std::move(value); copy.setOmitted(Field::Locked, false); dropExtrasKey(copy.extras, QStringLiteral("locked")); return copy; }

    static TimelineTrack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(toJsonString(type)) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    int64_t indexOr(int64_t fallback_ = 0) const { return has(Field::Index) ? int64_t(index) : static_cast<int64_t>(extras.value(QLatin1StringView("index")).toInteger(fallback_)); }
    QString folderIdOr(const QString& fallback_ = {}) const { return folderId.has_value() ? QString(*folderId) : extras.value(QLatin1StringView("folderId")).toString(fallback_); }
    bool visibleOr(bool fallback_ = false) const { return has(Field::Visible) ? bool(visible) : extras.value(QLatin1StringView("visible")).toBool(fallback_); }
    bool lockedOr(bool fallback_ = false) const { return has(Field::Locked) ? bool(locked) : extras.value(QLatin1StringView("locked")).toBool(fallback_); }
    bool mutedOr(bool fallback_ = false) const { return muted.has_value() ? bool(*muted) : extras.value(QLatin1StringView("muted")).toBool(fallback_); }
    bool soloOr(bool fallback_ = false) const { return solo.has_value() ? bool(*solo) : extras.value(QLatin1StringView("solo")).toBool(fallback_); }
    double heightPxOr(double fallback_ = 0) const { return heightPx.has_value() ? double(*heightPx) : extras.value(QLatin1StringView("heightPx")).toDouble(fallback_); }
    double volumeDbOr(double fallback_ = 0) const { return volumeDb.has_value() ? double(*volumeDb) : extras.value(QLatin1StringView("volumeDb")).toDouble(fallback_); }
    double panOr(double fallback_ = 0) const { return pan.has_value() ? double(*pan) : extras.value(QLatin1StringView("pan")).toDouble(fallback_); }
    QString automationModeOr(const QString& fallback_ = {}) const { return automationMode.has_value() ? QString(toJsonString(*automationMode)) : extras.value(QLatin1StringView("automationMode")).toString(fallback_); }
    QString musicRoleOr(const QString& fallback_ = {}) const { return musicRole.has_value() ? QString(toJsonString(*musicRole)) : extras.value(QLatin1StringView("musicRole")).toString(fallback_); }
};

struct TimelineTrackFolder {
    QString id{};
    QString name{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Name = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineTrackFolder&) const = default;
    TimelineTrackFolder withId(QString value) const { TimelineTrackFolder copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineTrackFolder withName(QString value) const { TimelineTrackFolder copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }

    static TimelineTrackFolder fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
};

struct TimelineClipQuantize {
    TimelineClipQuantizeGrid grid{};
    double strength{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Grid = 0, Strength = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipQuantize&) const = default;
    TimelineClipQuantize withGrid(TimelineClipQuantizeGrid value) const { TimelineClipQuantize copy = *this; copy.grid = std::move(value); copy.setOmitted(Field::Grid, false); dropExtrasKey(copy.extras, QStringLiteral("grid")); return copy; }
    TimelineClipQuantize withStrength(double value) const { TimelineClipQuantize copy = *this; copy.strength = std::move(value); copy.setOmitted(Field::Strength, false); dropExtrasKey(copy.extras, QStringLiteral("strength")); return copy; }

    static TimelineClipQuantize fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString gridOr(const QString& fallback_ = {}) const { return has(Field::Grid) ? QString(toJsonString(grid)) : extras.value(QLatin1StringView("grid")).toString(fallback_); }
    double strengthOr(double fallback_ = 0) const { return has(Field::Strength) ? double(strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
};

struct ProductionGenerationSnapshotReferencesItem {
    ProductionReferenceKind kind{};
    QString assetId{};  // zod: .trim()
    std::optional<QString> entityId{};  // zod: .trim()
    QString descriptor{};  // zod: .trim()
    std::optional<QString> revision{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, AssetId = 1, Descriptor = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionGenerationSnapshotReferencesItem&) const = default;
    ProductionGenerationSnapshotReferencesItem withKind(ProductionReferenceKind value) const { ProductionGenerationSnapshotReferencesItem copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ProductionGenerationSnapshotReferencesItem withAssetId(QString value) const { ProductionGenerationSnapshotReferencesItem copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ProductionGenerationSnapshotReferencesItem withDescriptor(QString value) const { ProductionGenerationSnapshotReferencesItem copy = *this; copy.descriptor = std::move(value); copy.setOmitted(Field::Descriptor, false); dropExtrasKey(copy.extras, QStringLiteral("descriptor")); return copy; }

    static ProductionGenerationSnapshotReferencesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString entityIdOr(const QString& fallback_ = {}) const { return entityId.has_value() ? QString(*entityId) : extras.value(QLatin1StringView("entityId")).toString(fallback_); }
    QString descriptorOr(const QString& fallback_ = {}) const { return has(Field::Descriptor) ? QString(descriptor) : extras.value(QLatin1StringView("descriptor")).toString(fallback_); }
    QString revisionOr(const QString& fallback_ = {}) const { return revision.has_value() ? QString(*revision) : extras.value(QLatin1StringView("revision")).toString(fallback_); }
};

struct ProductionGenerationSnapshotSpeech {
    std::optional<QString> text{};  // zod: .trim()
    std::optional<QString> direction{};  // zod: .trim()
    std::optional<QJsonValue> voice{};
    std::optional<QString> audioAssetId{};  // zod: .trim()
    std::optional<QString> scriptId{};  // zod: .trim()
    std::optional<QString> scriptLineId{};  // zod: .trim()
    std::optional<QString> speakerId{};  // zod: .trim()
    std::optional<QString> takeId{};  // zod: .trim()
    std::optional<double> durationMs{};
    QJsonObject extras;

    bool operator==(const ProductionGenerationSnapshotSpeech&) const = default;

    static ProductionGenerationSnapshotSpeech fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString textOr(const QString& fallback_ = {}) const { return text.has_value() ? QString(*text) : extras.value(QLatin1StringView("text")).toString(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return direction.has_value() ? QString(*direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    QString audioAssetIdOr(const QString& fallback_ = {}) const { return audioAssetId.has_value() ? QString(*audioAssetId) : extras.value(QLatin1StringView("audioAssetId")).toString(fallback_); }
    QString scriptIdOr(const QString& fallback_ = {}) const { return scriptId.has_value() ? QString(*scriptId) : extras.value(QLatin1StringView("scriptId")).toString(fallback_); }
    QString scriptLineIdOr(const QString& fallback_ = {}) const { return scriptLineId.has_value() ? QString(*scriptLineId) : extras.value(QLatin1StringView("scriptLineId")).toString(fallback_); }
    QString speakerIdOr(const QString& fallback_ = {}) const { return speakerId.has_value() ? QString(*speakerId) : extras.value(QLatin1StringView("speakerId")).toString(fallback_); }
    QString takeIdOr(const QString& fallback_ = {}) const { return takeId.has_value() ? QString(*takeId) : extras.value(QLatin1StringView("takeId")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return durationMs.has_value() ? double(*durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
};

struct ProductionPlayableWindow {
    double startMs{};
    double endMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { StartMs = 0, EndMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionPlayableWindow&) const = default;
    ProductionPlayableWindow withStartMs(double value) const { ProductionPlayableWindow copy = *this; copy.startMs = std::move(value); copy.setOmitted(Field::StartMs, false); dropExtrasKey(copy.extras, QStringLiteral("startMs")); return copy; }
    ProductionPlayableWindow withEndMs(double value) const { ProductionPlayableWindow copy = *this; copy.endMs = std::move(value); copy.setOmitted(Field::EndMs, false); dropExtrasKey(copy.extras, QStringLiteral("endMs")); return copy; }

    static ProductionPlayableWindow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double startMsOr(double fallback_ = 0) const { return has(Field::StartMs) ? double(startMs) : extras.value(QLatin1StringView("startMs")).toDouble(fallback_); }
    double endMsOr(double fallback_ = 0) const { return has(Field::EndMs) ? double(endMs) : extras.value(QLatin1StringView("endMs")).toDouble(fallback_); }
};

struct ProductionGenerationSnapshotSourceContext {
    QString sequenceId{};  // zod: .trim()
    QString clipId{};  // zod: .trim()
    QString sourceAssetId{};  // zod: .trim()
    std::optional<QString> sourceTakeId{};  // zod: .trim()
    double sourceStartMs{};
    double sourceEndMs{};
    double timelineStartMs{};
    double timelineDurationMs{};
    double speedMultiplier{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SequenceId = 0, ClipId = 1, SourceAssetId = 2, SourceStartMs = 3, SourceEndMs = 4, TimelineStartMs = 5, TimelineDurationMs = 6, SpeedMultiplier = 7 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionGenerationSnapshotSourceContext&) const = default;
    ProductionGenerationSnapshotSourceContext withSequenceId(QString value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sequenceId = std::move(value); copy.setOmitted(Field::SequenceId, false); dropExtrasKey(copy.extras, QStringLiteral("sequenceId")); return copy; }
    ProductionGenerationSnapshotSourceContext withClipId(QString value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.clipId = std::move(value); copy.setOmitted(Field::ClipId, false); dropExtrasKey(copy.extras, QStringLiteral("clipId")); return copy; }
    ProductionGenerationSnapshotSourceContext withSourceAssetId(QString value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sourceAssetId = std::move(value); copy.setOmitted(Field::SourceAssetId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceAssetId")); return copy; }
    ProductionGenerationSnapshotSourceContext withSourceStartMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sourceStartMs = std::move(value); copy.setOmitted(Field::SourceStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceStartMs")); return copy; }
    ProductionGenerationSnapshotSourceContext withSourceEndMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sourceEndMs = std::move(value); copy.setOmitted(Field::SourceEndMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceEndMs")); return copy; }
    ProductionGenerationSnapshotSourceContext withTimelineStartMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.timelineStartMs = std::move(value); copy.setOmitted(Field::TimelineStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("timelineStartMs")); return copy; }
    ProductionGenerationSnapshotSourceContext withTimelineDurationMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.timelineDurationMs = std::move(value); copy.setOmitted(Field::TimelineDurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("timelineDurationMs")); return copy; }
    ProductionGenerationSnapshotSourceContext withSpeedMultiplier(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.speedMultiplier = std::move(value); copy.setOmitted(Field::SpeedMultiplier, false); dropExtrasKey(copy.extras, QStringLiteral("speedMultiplier")); return copy; }

    static ProductionGenerationSnapshotSourceContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString sequenceIdOr(const QString& fallback_ = {}) const { return has(Field::SequenceId) ? QString(sequenceId) : extras.value(QLatin1StringView("sequenceId")).toString(fallback_); }
    QString clipIdOr(const QString& fallback_ = {}) const { return has(Field::ClipId) ? QString(clipId) : extras.value(QLatin1StringView("clipId")).toString(fallback_); }
    QString sourceAssetIdOr(const QString& fallback_ = {}) const { return has(Field::SourceAssetId) ? QString(sourceAssetId) : extras.value(QLatin1StringView("sourceAssetId")).toString(fallback_); }
    QString sourceTakeIdOr(const QString& fallback_ = {}) const { return sourceTakeId.has_value() ? QString(*sourceTakeId) : extras.value(QLatin1StringView("sourceTakeId")).toString(fallback_); }
    double sourceStartMsOr(double fallback_ = 0) const { return has(Field::SourceStartMs) ? double(sourceStartMs) : extras.value(QLatin1StringView("sourceStartMs")).toDouble(fallback_); }
    double sourceEndMsOr(double fallback_ = 0) const { return has(Field::SourceEndMs) ? double(sourceEndMs) : extras.value(QLatin1StringView("sourceEndMs")).toDouble(fallback_); }
    double timelineStartMsOr(double fallback_ = 0) const { return has(Field::TimelineStartMs) ? double(timelineStartMs) : extras.value(QLatin1StringView("timelineStartMs")).toDouble(fallback_); }
    double timelineDurationMsOr(double fallback_ = 0) const { return has(Field::TimelineDurationMs) ? double(timelineDurationMs) : extras.value(QLatin1StringView("timelineDurationMs")).toDouble(fallback_); }
    double speedMultiplierOr(double fallback_ = 0) const { return has(Field::SpeedMultiplier) ? double(speedMultiplier) : extras.value(QLatin1StringView("speedMultiplier")).toDouble(fallback_); }
};

struct ProductionGenerationSnapshot {
    int64_t schemaVersion = 1;
    QString batchId{};  // zod: .trim()
    QString requestId{};  // zod: .trim()
    QString candidateId{};  // zod: .trim()
    QString variationId{};  // zod: .trim()
    int64_t variationIndex{};
    ProductionDestinationKind destinationKind{};
    QString destinationId{};  // zod: .trim()
    std::optional<QString> ownerId{};  // zod: .trim()
    std::optional<QString> projectId{};  // zod: .trim()
    std::optional<QString> documentId{};  // zod: .trim()
    std::optional<int64_t> targetVersion{};
    std::optional<QString> originatingBeatId{};  // zod: .trim()
    std::optional<QString> originatingShotId{};  // zod: .trim()
    ProductionOperation operation{};
    std::optional<QString> authoringFingerprint{};  // zod: .trim()
    std::optional<std::vector<QString>> entityIds{};  // zod: .trim()
    std::optional<std::vector<QString>> referenceAssetIds{};  // zod: .trim()
    std::optional<List<ProductionGenerationSnapshotReferencesItem>> references{};
    std::optional<std::vector<QString>> requiredCapabilities{};  // zod: .trim()
    std::optional<QString> executionRoute{};  // zod: .trim()
    std::optional<QString> prompt{};  // zod: .trim()
    std::optional<Box<ProductionGenerationSnapshotSpeech>> speech{};
    std::optional<QString> provider{};  // zod: .trim()
    std::optional<QString> model{};  // zod: .trim()
    std::optional<QJsonValue> parameters{};
    std::optional<QString> outputFormat{};  // zod: .trim()
    std::optional<int64_t> requestedDurationMs{};
    std::optional<Box<ProductionPlayableWindow>> playableWindow{};
    std::optional<QString> parentTakeId{};  // zod: .trim()
    std::optional<Box<ProductionGenerationSnapshotSourceContext>> sourceContext{};
    QJsonObject extras;
    std::bitset<9> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SchemaVersion = 0, BatchId = 1, RequestId = 2, CandidateId = 3, VariationId = 4, VariationIndex = 5, DestinationKind = 6, DestinationId = 7, Operation = 8 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionGenerationSnapshot&) const = default;
    ProductionGenerationSnapshot withSchemaVersion(int64_t value) const { ProductionGenerationSnapshot copy = *this; copy.schemaVersion = std::move(value); copy.setOmitted(Field::SchemaVersion, false); dropExtrasKey(copy.extras, QStringLiteral("schemaVersion")); return copy; }
    ProductionGenerationSnapshot withBatchId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.batchId = std::move(value); copy.setOmitted(Field::BatchId, false); dropExtrasKey(copy.extras, QStringLiteral("batchId")); return copy; }
    ProductionGenerationSnapshot withRequestId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.requestId = std::move(value); copy.setOmitted(Field::RequestId, false); dropExtrasKey(copy.extras, QStringLiteral("requestId")); return copy; }
    ProductionGenerationSnapshot withCandidateId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.candidateId = std::move(value); copy.setOmitted(Field::CandidateId, false); dropExtrasKey(copy.extras, QStringLiteral("candidateId")); return copy; }
    ProductionGenerationSnapshot withVariationId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.variationId = std::move(value); copy.setOmitted(Field::VariationId, false); dropExtrasKey(copy.extras, QStringLiteral("variationId")); return copy; }
    ProductionGenerationSnapshot withVariationIndex(int64_t value) const { ProductionGenerationSnapshot copy = *this; copy.variationIndex = std::move(value); copy.setOmitted(Field::VariationIndex, false); dropExtrasKey(copy.extras, QStringLiteral("variationIndex")); return copy; }
    ProductionGenerationSnapshot withDestinationKind(ProductionDestinationKind value) const { ProductionGenerationSnapshot copy = *this; copy.destinationKind = std::move(value); copy.setOmitted(Field::DestinationKind, false); dropExtrasKey(copy.extras, QStringLiteral("destinationKind")); return copy; }
    ProductionGenerationSnapshot withDestinationId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.destinationId = std::move(value); copy.setOmitted(Field::DestinationId, false); dropExtrasKey(copy.extras, QStringLiteral("destinationId")); return copy; }
    ProductionGenerationSnapshot withOperation(ProductionOperation value) const { ProductionGenerationSnapshot copy = *this; copy.operation = std::move(value); copy.setOmitted(Field::Operation, false); dropExtrasKey(copy.extras, QStringLiteral("operation")); return copy; }

    static ProductionGenerationSnapshot fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t schemaVersionOr(int64_t fallback_ = 0) const { return has(Field::SchemaVersion) ? int64_t(schemaVersion) : static_cast<int64_t>(extras.value(QLatin1StringView("schemaVersion")).toInteger(fallback_)); }
    QString batchIdOr(const QString& fallback_ = {}) const { return has(Field::BatchId) ? QString(batchId) : extras.value(QLatin1StringView("batchId")).toString(fallback_); }
    QString requestIdOr(const QString& fallback_ = {}) const { return has(Field::RequestId) ? QString(requestId) : extras.value(QLatin1StringView("requestId")).toString(fallback_); }
    QString candidateIdOr(const QString& fallback_ = {}) const { return has(Field::CandidateId) ? QString(candidateId) : extras.value(QLatin1StringView("candidateId")).toString(fallback_); }
    QString variationIdOr(const QString& fallback_ = {}) const { return has(Field::VariationId) ? QString(variationId) : extras.value(QLatin1StringView("variationId")).toString(fallback_); }
    int64_t variationIndexOr(int64_t fallback_ = 0) const { return has(Field::VariationIndex) ? int64_t(variationIndex) : static_cast<int64_t>(extras.value(QLatin1StringView("variationIndex")).toInteger(fallback_)); }
    QString destinationKindOr(const QString& fallback_ = {}) const { return has(Field::DestinationKind) ? QString(toJsonString(destinationKind)) : extras.value(QLatin1StringView("destinationKind")).toString(fallback_); }
    QString destinationIdOr(const QString& fallback_ = {}) const { return has(Field::DestinationId) ? QString(destinationId) : extras.value(QLatin1StringView("destinationId")).toString(fallback_); }
    QString ownerIdOr(const QString& fallback_ = {}) const { return ownerId.has_value() ? QString(*ownerId) : extras.value(QLatin1StringView("ownerId")).toString(fallback_); }
    QString projectIdOr(const QString& fallback_ = {}) const { return projectId.has_value() ? QString(*projectId) : extras.value(QLatin1StringView("projectId")).toString(fallback_); }
    QString documentIdOr(const QString& fallback_ = {}) const { return documentId.has_value() ? QString(*documentId) : extras.value(QLatin1StringView("documentId")).toString(fallback_); }
    int64_t targetVersionOr(int64_t fallback_ = 0) const { return targetVersion.has_value() ? int64_t(*targetVersion) : static_cast<int64_t>(extras.value(QLatin1StringView("targetVersion")).toInteger(fallback_)); }
    QString originatingBeatIdOr(const QString& fallback_ = {}) const { return originatingBeatId.has_value() ? QString(*originatingBeatId) : extras.value(QLatin1StringView("originatingBeatId")).toString(fallback_); }
    QString originatingShotIdOr(const QString& fallback_ = {}) const { return originatingShotId.has_value() ? QString(*originatingShotId) : extras.value(QLatin1StringView("originatingShotId")).toString(fallback_); }
    QString operationOr(const QString& fallback_ = {}) const { return has(Field::Operation) ? QString(toJsonString(operation)) : extras.value(QLatin1StringView("operation")).toString(fallback_); }
    QString authoringFingerprintOr(const QString& fallback_ = {}) const { return authoringFingerprint.has_value() ? QString(*authoringFingerprint) : extras.value(QLatin1StringView("authoringFingerprint")).toString(fallback_); }
    QString executionRouteOr(const QString& fallback_ = {}) const { return executionRoute.has_value() ? QString(*executionRoute) : extras.value(QLatin1StringView("executionRoute")).toString(fallback_); }
    QString promptOr(const QString& fallback_ = {}) const { return prompt.has_value() ? QString(*prompt) : extras.value(QLatin1StringView("prompt")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return provider.has_value() ? QString(*provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return model.has_value() ? QString(*model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString outputFormatOr(const QString& fallback_ = {}) const { return outputFormat.has_value() ? QString(*outputFormat) : extras.value(QLatin1StringView("outputFormat")).toString(fallback_); }
    int64_t requestedDurationMsOr(int64_t fallback_ = 0) const { return requestedDurationMs.has_value() ? int64_t(*requestedDurationMs) : static_cast<int64_t>(extras.value(QLatin1StringView("requestedDurationMs")).toInteger(fallback_)); }
    QString parentTakeIdOr(const QString& fallback_ = {}) const { return parentTakeId.has_value() ? QString(*parentTakeId) : extras.value(QLatin1StringView("parentTakeId")).toString(fallback_); }
};

struct CaptionWord {
    QString word{};
    double startMs{};
    double endMs{};
    std::optional<CaptionWordKind> kind{};
    std::optional<double> confidence{};
    std::optional<CaptionWordCue> cue{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Word = 0, StartMs = 1, EndMs = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CaptionWord&) const = default;
    CaptionWord withWord(QString value) const { CaptionWord copy = *this; copy.word = std::move(value); copy.setOmitted(Field::Word, false); dropExtrasKey(copy.extras, QStringLiteral("word")); return copy; }
    CaptionWord withStartMs(double value) const { CaptionWord copy = *this; copy.startMs = std::move(value); copy.setOmitted(Field::StartMs, false); dropExtrasKey(copy.extras, QStringLiteral("startMs")); return copy; }
    CaptionWord withEndMs(double value) const { CaptionWord copy = *this; copy.endMs = std::move(value); copy.setOmitted(Field::EndMs, false); dropExtrasKey(copy.extras, QStringLiteral("endMs")); return copy; }

    static CaptionWord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString wordOr(const QString& fallback_ = {}) const { return has(Field::Word) ? QString(word) : extras.value(QLatin1StringView("word")).toString(fallback_); }
    double startMsOr(double fallback_ = 0) const { return has(Field::StartMs) ? double(startMs) : extras.value(QLatin1StringView("startMs")).toDouble(fallback_); }
    double endMsOr(double fallback_ = 0) const { return has(Field::EndMs) ? double(endMs) : extras.value(QLatin1StringView("endMs")).toDouble(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return kind.has_value() ? QString(toJsonString(*kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double confidenceOr(double fallback_ = 0) const { return confidence.has_value() ? double(*confidence) : extras.value(QLatin1StringView("confidence")).toDouble(fallback_); }
    QString cueOr(const QString& fallback_ = {}) const { return cue.has_value() ? QString(toJsonString(*cue)) : extras.value(QLatin1StringView("cue")).toString(fallback_); }
};

struct ProductionCandidateResultAudio {
    QString assetId{};  // zod: .trim()
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    List<CaptionWord> words{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, DurationMs = 1, Playback = 2, Words = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionCandidateResultAudio&) const = default;
    ProductionCandidateResultAudio withAssetId(QString value) const { ProductionCandidateResultAudio copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ProductionCandidateResultAudio withDurationMs(double value) const { ProductionCandidateResultAudio copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ProductionCandidateResultAudio withPlayback(ProductionCandidateResultAudioPlayback value) const { ProductionCandidateResultAudio copy = *this; copy.playback = std::move(value); copy.setOmitted(Field::Playback, false); dropExtrasKey(copy.extras, QStringLiteral("playback")); return copy; }
    ProductionCandidateResultAudio withWords(List<CaptionWord> value) const { ProductionCandidateResultAudio copy = *this; copy.words = std::move(value); copy.setOmitted(Field::Words, false); dropExtrasKey(copy.extras, QStringLiteral("words")); return copy; }

    static ProductionCandidateResultAudio fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString playbackOr(const QString& fallback_ = {}) const { return has(Field::Playback) ? QString(toJsonString(playback)) : extras.value(QLatin1StringView("playback")).toString(fallback_); }
};

struct ProductionCandidateResult {
    double sourceDurationMs{};
    ProductionPlayableWindow playableWindow{};
    std::optional<Box<ProductionCandidateResultAudio>> audio{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SourceDurationMs = 0, PlayableWindow = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionCandidateResult&) const = default;
    ProductionCandidateResult withSourceDurationMs(double value) const { ProductionCandidateResult copy = *this; copy.sourceDurationMs = std::move(value); copy.setOmitted(Field::SourceDurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceDurationMs")); return copy; }
    ProductionCandidateResult withPlayableWindow(ProductionPlayableWindow value) const { ProductionCandidateResult copy = *this; copy.playableWindow = std::move(value); copy.setOmitted(Field::PlayableWindow, false); dropExtrasKey(copy.extras, QStringLiteral("playableWindow")); return copy; }

    static ProductionCandidateResult fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double sourceDurationMsOr(double fallback_ = 0) const { return has(Field::SourceDurationMs) ? double(sourceDurationMs) : extras.value(QLatin1StringView("sourceDurationMs")).toDouble(fallback_); }
};

struct ClipVersionGenerationRecipe {
    int64_t schemaVersion{};
    QString task{};
    QString prompt{};  // zod: .trim()
    QString provider{};  // zod: .trim()
    QString model{};  // zod: .trim()
    double durationMs{};
    std::optional<QString> negativePrompt{};  // zod: .trim()
    std::optional<QString> aspectRatio{};  // zod: .trim()
    std::optional<QString> resolution{};  // zod: .trim()
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> strength{};
    std::optional<int64_t> numInferenceSteps{};
    std::optional<int64_t> seed{};
    std::optional<std::vector<QString>> referenceAssetIds{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SchemaVersion = 0, Task = 1, Prompt = 2, Provider = 3, Model = 4, DurationMs = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersionGenerationRecipe&) const = default;
    ClipVersionGenerationRecipe withSchemaVersion(int64_t value) const { ClipVersionGenerationRecipe copy = *this; copy.schemaVersion = std::move(value); copy.setOmitted(Field::SchemaVersion, false); dropExtrasKey(copy.extras, QStringLiteral("schemaVersion")); return copy; }
    ClipVersionGenerationRecipe withTask(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.task = std::move(value); copy.setOmitted(Field::Task, false); dropExtrasKey(copy.extras, QStringLiteral("task")); return copy; }
    ClipVersionGenerationRecipe withPrompt(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.prompt = std::move(value); copy.setOmitted(Field::Prompt, false); dropExtrasKey(copy.extras, QStringLiteral("prompt")); return copy; }
    ClipVersionGenerationRecipe withProvider(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    ClipVersionGenerationRecipe withModel(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }
    ClipVersionGenerationRecipe withDurationMs(double value) const { ClipVersionGenerationRecipe copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipVersionGenerationRecipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t schemaVersionOr(int64_t fallback_ = 0) const { return has(Field::SchemaVersion) ? int64_t(schemaVersion) : static_cast<int64_t>(extras.value(QLatin1StringView("schemaVersion")).toInteger(fallback_)); }
    QString taskOr(const QString& fallback_ = {}) const { return has(Field::Task) ? QString(task) : extras.value(QLatin1StringView("task")).toString(fallback_); }
    QString promptOr(const QString& fallback_ = {}) const { return has(Field::Prompt) ? QString(prompt) : extras.value(QLatin1StringView("prompt")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString negativePromptOr(const QString& fallback_ = {}) const { return negativePrompt.has_value() ? QString(*negativePrompt) : extras.value(QLatin1StringView("negativePrompt")).toString(fallback_); }
    QString aspectRatioOr(const QString& fallback_ = {}) const { return aspectRatio.has_value() ? QString(*aspectRatio) : extras.value(QLatin1StringView("aspectRatio")).toString(fallback_); }
    QString resolutionOr(const QString& fallback_ = {}) const { return resolution.has_value() ? QString(*resolution) : extras.value(QLatin1StringView("resolution")).toString(fallback_); }
    double widthOr(double fallback_ = 0) const { return width.has_value() ? double(*width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return height.has_value() ? double(*height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double strengthOr(double fallback_ = 0) const { return strength.has_value() ? double(*strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    int64_t numInferenceStepsOr(int64_t fallback_ = 0) const { return numInferenceSteps.has_value() ? int64_t(*numInferenceSteps) : static_cast<int64_t>(extras.value(QLatin1StringView("numInferenceSteps")).toInteger(fallback_)); }
    int64_t seedOr(int64_t fallback_ = 0) const { return seed.has_value() ? int64_t(*seed) : static_cast<int64_t>(extras.value(QLatin1StringView("seed")).toInteger(fallback_)); }
};

struct ClipVersionLineDeliverySourceContextVoice {
    QString provider{};  // zod: .trim()
    QString model{};  // zod: .trim()
    QString voice{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Provider = 0, Model = 1, Voice = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersionLineDeliverySourceContextVoice&) const = default;
    ClipVersionLineDeliverySourceContextVoice withProvider(QString value) const { ClipVersionLineDeliverySourceContextVoice copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    ClipVersionLineDeliverySourceContextVoice withModel(QString value) const { ClipVersionLineDeliverySourceContextVoice copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }
    ClipVersionLineDeliverySourceContextVoice withVoice(QString value) const { ClipVersionLineDeliverySourceContextVoice copy = *this; copy.voice = std::move(value); copy.setOmitted(Field::Voice, false); dropExtrasKey(copy.extras, QStringLiteral("voice")); return copy; }

    static ClipVersionLineDeliverySourceContextVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString voiceOr(const QString& fallback_ = {}) const { return has(Field::Voice) ? QString(voice) : extras.value(QLatin1StringView("voice")).toString(fallback_); }
};

struct ClipVersionLineDeliverySourceContext {
    QString scriptId{};  // zod: .trim()
    QString lineId{};  // zod: .trim()
    std::optional<QString> speakerId{};  // zod: .trim()
    QString text{};  // zod: .trim()
    ClipVersionLineDeliverySourceContextVoice voice{};
    std::optional<QString> direction{};  // zod: .trim()
    std::optional<QString> language{};  // zod: .trim()
    std::optional<ClipVersionLineDeliverySourceContextPace> pace{};
    std::optional<double> targetDurationMs{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { ScriptId = 0, LineId = 1, Text = 2, Voice = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersionLineDeliverySourceContext&) const = default;
    ClipVersionLineDeliverySourceContext withScriptId(QString value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.scriptId = std::move(value); copy.setOmitted(Field::ScriptId, false); dropExtrasKey(copy.extras, QStringLiteral("scriptId")); return copy; }
    ClipVersionLineDeliverySourceContext withLineId(QString value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.lineId = std::move(value); copy.setOmitted(Field::LineId, false); dropExtrasKey(copy.extras, QStringLiteral("lineId")); return copy; }
    ClipVersionLineDeliverySourceContext withText(QString value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.text = std::move(value); copy.setOmitted(Field::Text, false); dropExtrasKey(copy.extras, QStringLiteral("text")); return copy; }
    ClipVersionLineDeliverySourceContext withVoice(ClipVersionLineDeliverySourceContextVoice value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.voice = std::move(value); copy.setOmitted(Field::Voice, false); dropExtrasKey(copy.extras, QStringLiteral("voice")); return copy; }

    static ClipVersionLineDeliverySourceContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString scriptIdOr(const QString& fallback_ = {}) const { return has(Field::ScriptId) ? QString(scriptId) : extras.value(QLatin1StringView("scriptId")).toString(fallback_); }
    QString lineIdOr(const QString& fallback_ = {}) const { return has(Field::LineId) ? QString(lineId) : extras.value(QLatin1StringView("lineId")).toString(fallback_); }
    QString speakerIdOr(const QString& fallback_ = {}) const { return speakerId.has_value() ? QString(*speakerId) : extras.value(QLatin1StringView("speakerId")).toString(fallback_); }
    QString textOr(const QString& fallback_ = {}) const { return has(Field::Text) ? QString(text) : extras.value(QLatin1StringView("text")).toString(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return direction.has_value() ? QString(*direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    QString languageOr(const QString& fallback_ = {}) const { return language.has_value() ? QString(*language) : extras.value(QLatin1StringView("language")).toString(fallback_); }
    QString paceOr(const QString& fallback_ = {}) const { return pace.has_value() ? QString(toJsonString(*pace)) : extras.value(QLatin1StringView("pace")).toString(fallback_); }
    double targetDurationMsOr(double fallback_ = 0) const { return targetDurationMs.has_value() ? double(*targetDurationMs) : extras.value(QLatin1StringView("targetDurationMs")).toDouble(fallback_); }
};

struct ClipVersionLineDelivery {
    QString action{};
    QString modelTask{};
    QString requestId{};
    ClipVersionLineDeliverySourceContext sourceContext{};
    std::optional<QString> instructions{};  // zod: .trim()
    std::optional<double> speed{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Action = 0, ModelTask = 1, RequestId = 2, SourceContext = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersionLineDelivery&) const = default;
    ClipVersionLineDelivery withAction(QString value) const { ClipVersionLineDelivery copy = *this; copy.action = std::move(value); copy.setOmitted(Field::Action, false); dropExtrasKey(copy.extras, QStringLiteral("action")); return copy; }
    ClipVersionLineDelivery withModelTask(QString value) const { ClipVersionLineDelivery copy = *this; copy.modelTask = std::move(value); copy.setOmitted(Field::ModelTask, false); dropExtrasKey(copy.extras, QStringLiteral("modelTask")); return copy; }
    ClipVersionLineDelivery withRequestId(QString value) const { ClipVersionLineDelivery copy = *this; copy.requestId = std::move(value); copy.setOmitted(Field::RequestId, false); dropExtrasKey(copy.extras, QStringLiteral("requestId")); return copy; }
    ClipVersionLineDelivery withSourceContext(ClipVersionLineDeliverySourceContext value) const { ClipVersionLineDelivery copy = *this; copy.sourceContext = std::move(value); copy.setOmitted(Field::SourceContext, false); dropExtrasKey(copy.extras, QStringLiteral("sourceContext")); return copy; }

    static ClipVersionLineDelivery fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString actionOr(const QString& fallback_ = {}) const { return has(Field::Action) ? QString(action) : extras.value(QLatin1StringView("action")).toString(fallback_); }
    QString modelTaskOr(const QString& fallback_ = {}) const { return has(Field::ModelTask) ? QString(modelTask) : extras.value(QLatin1StringView("modelTask")).toString(fallback_); }
    QString requestIdOr(const QString& fallback_ = {}) const { return has(Field::RequestId) ? QString(requestId) : extras.value(QLatin1StringView("requestId")).toString(fallback_); }
    QString instructionsOr(const QString& fallback_ = {}) const { return instructions.has_value() ? QString(*instructions) : extras.value(QLatin1StringView("instructions")).toString(fallback_); }
    double speedOr(double fallback_ = 0) const { return speed.has_value() ? double(*speed) : extras.value(QLatin1StringView("speed")).toDouble(fallback_); }
};

struct ClipVersionSourceMapping {
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    QJsonObject extras;

    bool operator==(const ClipVersionSourceMapping&) const = default;

    static ClipVersionSourceMapping fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double inPointMsOr(double fallback_ = 0) const { return inPointMs.has_value() ? double(*inPointMs) : extras.value(QLatin1StringView("inPointMs")).toDouble(fallback_); }
    double outPointMsOr(double fallback_ = 0) const { return outPointMs.has_value() ? double(*outPointMs) : extras.value(QLatin1StringView("outPointMs")).toDouble(fallback_); }
    double speedMultiplierOr(double fallback_ = 0) const { return speedMultiplier.has_value() ? double(*speedMultiplier) : extras.value(QLatin1StringView("speedMultiplier")).toDouble(fallback_); }
    bool speedBakedOr(bool fallback_ = false) const { return speedBaked.has_value() ? bool(*speedBaked) : extras.value(QLatin1StringView("speedBaked")).toBool(fallback_); }
};

struct ClipVersionMediaEditSourceContext {
    QString sequenceId{};
    QString clipId{};
    QString sourceAssetId{};
    std::optional<QString> sourceTakeId{};
    double sourceStartMs{};
    double sourceEndMs{};
    double timelineStartMs{};
    double timelineDurationMs{};
    double speedMultiplier{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SequenceId = 0, ClipId = 1, SourceAssetId = 2, SourceStartMs = 3, SourceEndMs = 4, TimelineStartMs = 5, TimelineDurationMs = 6, SpeedMultiplier = 7 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersionMediaEditSourceContext&) const = default;
    ClipVersionMediaEditSourceContext withSequenceId(QString value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sequenceId = std::move(value); copy.setOmitted(Field::SequenceId, false); dropExtrasKey(copy.extras, QStringLiteral("sequenceId")); return copy; }
    ClipVersionMediaEditSourceContext withClipId(QString value) const { ClipVersionMediaEditSourceContext copy = *this; copy.clipId = std::move(value); copy.setOmitted(Field::ClipId, false); dropExtrasKey(copy.extras, QStringLiteral("clipId")); return copy; }
    ClipVersionMediaEditSourceContext withSourceAssetId(QString value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sourceAssetId = std::move(value); copy.setOmitted(Field::SourceAssetId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceAssetId")); return copy; }
    ClipVersionMediaEditSourceContext withSourceStartMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sourceStartMs = std::move(value); copy.setOmitted(Field::SourceStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceStartMs")); return copy; }
    ClipVersionMediaEditSourceContext withSourceEndMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sourceEndMs = std::move(value); copy.setOmitted(Field::SourceEndMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceEndMs")); return copy; }
    ClipVersionMediaEditSourceContext withTimelineStartMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.timelineStartMs = std::move(value); copy.setOmitted(Field::TimelineStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("timelineStartMs")); return copy; }
    ClipVersionMediaEditSourceContext withTimelineDurationMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.timelineDurationMs = std::move(value); copy.setOmitted(Field::TimelineDurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("timelineDurationMs")); return copy; }
    ClipVersionMediaEditSourceContext withSpeedMultiplier(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.speedMultiplier = std::move(value); copy.setOmitted(Field::SpeedMultiplier, false); dropExtrasKey(copy.extras, QStringLiteral("speedMultiplier")); return copy; }

    static ClipVersionMediaEditSourceContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString sequenceIdOr(const QString& fallback_ = {}) const { return has(Field::SequenceId) ? QString(sequenceId) : extras.value(QLatin1StringView("sequenceId")).toString(fallback_); }
    QString clipIdOr(const QString& fallback_ = {}) const { return has(Field::ClipId) ? QString(clipId) : extras.value(QLatin1StringView("clipId")).toString(fallback_); }
    QString sourceAssetIdOr(const QString& fallback_ = {}) const { return has(Field::SourceAssetId) ? QString(sourceAssetId) : extras.value(QLatin1StringView("sourceAssetId")).toString(fallback_); }
    QString sourceTakeIdOr(const QString& fallback_ = {}) const { return sourceTakeId.has_value() ? QString(*sourceTakeId) : extras.value(QLatin1StringView("sourceTakeId")).toString(fallback_); }
    double sourceStartMsOr(double fallback_ = 0) const { return has(Field::SourceStartMs) ? double(sourceStartMs) : extras.value(QLatin1StringView("sourceStartMs")).toDouble(fallback_); }
    double sourceEndMsOr(double fallback_ = 0) const { return has(Field::SourceEndMs) ? double(sourceEndMs) : extras.value(QLatin1StringView("sourceEndMs")).toDouble(fallback_); }
    double timelineStartMsOr(double fallback_ = 0) const { return has(Field::TimelineStartMs) ? double(timelineStartMs) : extras.value(QLatin1StringView("timelineStartMs")).toDouble(fallback_); }
    double timelineDurationMsOr(double fallback_ = 0) const { return has(Field::TimelineDurationMs) ? double(timelineDurationMs) : extras.value(QLatin1StringView("timelineDurationMs")).toDouble(fallback_); }
    double speedMultiplierOr(double fallback_ = 0) const { return has(Field::SpeedMultiplier) ? double(speedMultiplier) : extras.value(QLatin1StringView("speedMultiplier")).toDouble(fallback_); }
};

struct ClipVersionMediaEdit {
    QString action{};
    QString modelTask{};
    std::optional<std::vector<QString>> referenceAssetIds{};  // zod: .trim()
    std::optional<std::vector<QString>> entityIds{};  // zod: .trim()
    QString requestId{};
    QString instruction{};
    QString provider{};
    QString model{};
    ClipVersionMediaEditSourceContext sourceContext{};
    std::optional<double> strength{};
    std::optional<QString> resolution{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Action = 0, ModelTask = 1, RequestId = 2, Instruction = 3, Provider = 4, Model = 5, SourceContext = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersionMediaEdit&) const = default;
    ClipVersionMediaEdit withAction(QString value) const { ClipVersionMediaEdit copy = *this; copy.action = std::move(value); copy.setOmitted(Field::Action, false); dropExtrasKey(copy.extras, QStringLiteral("action")); return copy; }
    ClipVersionMediaEdit withModelTask(QString value) const { ClipVersionMediaEdit copy = *this; copy.modelTask = std::move(value); copy.setOmitted(Field::ModelTask, false); dropExtrasKey(copy.extras, QStringLiteral("modelTask")); return copy; }
    ClipVersionMediaEdit withRequestId(QString value) const { ClipVersionMediaEdit copy = *this; copy.requestId = std::move(value); copy.setOmitted(Field::RequestId, false); dropExtrasKey(copy.extras, QStringLiteral("requestId")); return copy; }
    ClipVersionMediaEdit withInstruction(QString value) const { ClipVersionMediaEdit copy = *this; copy.instruction = std::move(value); copy.setOmitted(Field::Instruction, false); dropExtrasKey(copy.extras, QStringLiteral("instruction")); return copy; }
    ClipVersionMediaEdit withProvider(QString value) const { ClipVersionMediaEdit copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    ClipVersionMediaEdit withModel(QString value) const { ClipVersionMediaEdit copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }
    ClipVersionMediaEdit withSourceContext(ClipVersionMediaEditSourceContext value) const { ClipVersionMediaEdit copy = *this; copy.sourceContext = std::move(value); copy.setOmitted(Field::SourceContext, false); dropExtrasKey(copy.extras, QStringLiteral("sourceContext")); return copy; }

    static ClipVersionMediaEdit fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString actionOr(const QString& fallback_ = {}) const { return has(Field::Action) ? QString(action) : extras.value(QLatin1StringView("action")).toString(fallback_); }
    QString modelTaskOr(const QString& fallback_ = {}) const { return has(Field::ModelTask) ? QString(modelTask) : extras.value(QLatin1StringView("modelTask")).toString(fallback_); }
    QString requestIdOr(const QString& fallback_ = {}) const { return has(Field::RequestId) ? QString(requestId) : extras.value(QLatin1StringView("requestId")).toString(fallback_); }
    QString instructionOr(const QString& fallback_ = {}) const { return has(Field::Instruction) ? QString(instruction) : extras.value(QLatin1StringView("instruction")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    double strengthOr(double fallback_ = 0) const { return strength.has_value() ? double(*strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    QString resolutionOr(const QString& fallback_ = {}) const { return resolution.has_value() ? QString(*resolution) : extras.value(QLatin1StringView("resolution")).toString(fallback_); }
};

struct MusicKey {
    MusicKeyTonic tonic{};
    MusicKeyMode mode{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Tonic = 0, Mode = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MusicKey&) const = default;
    MusicKey withTonic(MusicKeyTonic value) const { MusicKey copy = *this; copy.tonic = std::move(value); copy.setOmitted(Field::Tonic, false); dropExtrasKey(copy.extras, QStringLiteral("tonic")); return copy; }
    MusicKey withMode(MusicKeyMode value) const { MusicKey copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }

    static MusicKey fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString tonicOr(const QString& fallback_ = {}) const { return has(Field::Tonic) ? QString(toJsonString(tonic)) : extras.value(QLatin1StringView("tonic")).toString(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
};

struct MusicGenerationRecordSplice {
    QString parentAssetId{};
    int64_t startFrame{};
    int64_t endFrame{};
    int64_t crossfadeFrames{};
    std::optional<bool> parentResampled{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { ParentAssetId = 0, StartFrame = 1, EndFrame = 2, CrossfadeFrames = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MusicGenerationRecordSplice&) const = default;
    MusicGenerationRecordSplice withParentAssetId(QString value) const { MusicGenerationRecordSplice copy = *this; copy.parentAssetId = std::move(value); copy.setOmitted(Field::ParentAssetId, false); dropExtrasKey(copy.extras, QStringLiteral("parentAssetId")); return copy; }
    MusicGenerationRecordSplice withStartFrame(int64_t value) const { MusicGenerationRecordSplice copy = *this; copy.startFrame = std::move(value); copy.setOmitted(Field::StartFrame, false); dropExtrasKey(copy.extras, QStringLiteral("startFrame")); return copy; }
    MusicGenerationRecordSplice withEndFrame(int64_t value) const { MusicGenerationRecordSplice copy = *this; copy.endFrame = std::move(value); copy.setOmitted(Field::EndFrame, false); dropExtrasKey(copy.extras, QStringLiteral("endFrame")); return copy; }
    MusicGenerationRecordSplice withCrossfadeFrames(int64_t value) const { MusicGenerationRecordSplice copy = *this; copy.crossfadeFrames = std::move(value); copy.setOmitted(Field::CrossfadeFrames, false); dropExtrasKey(copy.extras, QStringLiteral("crossfadeFrames")); return copy; }

    static MusicGenerationRecordSplice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString parentAssetIdOr(const QString& fallback_ = {}) const { return has(Field::ParentAssetId) ? QString(parentAssetId) : extras.value(QLatin1StringView("parentAssetId")).toString(fallback_); }
    int64_t startFrameOr(int64_t fallback_ = 0) const { return has(Field::StartFrame) ? int64_t(startFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("startFrame")).toInteger(fallback_)); }
    int64_t endFrameOr(int64_t fallback_ = 0) const { return has(Field::EndFrame) ? int64_t(endFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("endFrame")).toInteger(fallback_)); }
    int64_t crossfadeFramesOr(int64_t fallback_ = 0) const { return has(Field::CrossfadeFrames) ? int64_t(crossfadeFrames) : static_cast<int64_t>(extras.value(QLatin1StringView("crossfadeFrames")).toInteger(fallback_)); }
    bool parentResampledOr(bool fallback_ = false) const { return parentResampled.has_value() ? bool(*parentResampled) : extras.value(QLatin1StringView("parentResampled")).toBool(fallback_); }
};

struct MusicGenerationRecordAlignment {
    int64_t offsetFrames{};
    bool corrected{};
    double confidence{};
    double tempoRatio{};
    double lastBeatErrorMs{};
    std::optional<bool> drifting{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { OffsetFrames = 0, Corrected = 1, Confidence = 2, TempoRatio = 3, LastBeatErrorMs = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MusicGenerationRecordAlignment&) const = default;
    MusicGenerationRecordAlignment withOffsetFrames(int64_t value) const { MusicGenerationRecordAlignment copy = *this; copy.offsetFrames = std::move(value); copy.setOmitted(Field::OffsetFrames, false); dropExtrasKey(copy.extras, QStringLiteral("offsetFrames")); return copy; }
    MusicGenerationRecordAlignment withCorrected(bool value) const { MusicGenerationRecordAlignment copy = *this; copy.corrected = std::move(value); copy.setOmitted(Field::Corrected, false); dropExtrasKey(copy.extras, QStringLiteral("corrected")); return copy; }
    MusicGenerationRecordAlignment withConfidence(double value) const { MusicGenerationRecordAlignment copy = *this; copy.confidence = std::move(value); copy.setOmitted(Field::Confidence, false); dropExtrasKey(copy.extras, QStringLiteral("confidence")); return copy; }
    MusicGenerationRecordAlignment withTempoRatio(double value) const { MusicGenerationRecordAlignment copy = *this; copy.tempoRatio = std::move(value); copy.setOmitted(Field::TempoRatio, false); dropExtrasKey(copy.extras, QStringLiteral("tempoRatio")); return copy; }
    MusicGenerationRecordAlignment withLastBeatErrorMs(double value) const { MusicGenerationRecordAlignment copy = *this; copy.lastBeatErrorMs = std::move(value); copy.setOmitted(Field::LastBeatErrorMs, false); dropExtrasKey(copy.extras, QStringLiteral("lastBeatErrorMs")); return copy; }

    static MusicGenerationRecordAlignment fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t offsetFramesOr(int64_t fallback_ = 0) const { return has(Field::OffsetFrames) ? int64_t(offsetFrames) : static_cast<int64_t>(extras.value(QLatin1StringView("offsetFrames")).toInteger(fallback_)); }
    bool correctedOr(bool fallback_ = false) const { return has(Field::Corrected) ? bool(corrected) : extras.value(QLatin1StringView("corrected")).toBool(fallback_); }
    double confidenceOr(double fallback_ = 0) const { return has(Field::Confidence) ? double(confidence) : extras.value(QLatin1StringView("confidence")).toDouble(fallback_); }
    double tempoRatioOr(double fallback_ = 0) const { return has(Field::TempoRatio) ? double(tempoRatio) : extras.value(QLatin1StringView("tempoRatio")).toDouble(fallback_); }
    double lastBeatErrorMsOr(double fallback_ = 0) const { return has(Field::LastBeatErrorMs) ? double(lastBeatErrorMs) : extras.value(QLatin1StringView("lastBeatErrorMs")).toDouble(fallback_); }
    bool driftingOr(bool fallback_ = false) const { return drifting.has_value() ? bool(*drifting) : extras.value(QLatin1StringView("drifting")).toBool(fallback_); }
};

struct MusicGenerationRecord {
    MusicTask task{};
    QString backend{};
    QString provider{};
    QString model{};
    std::optional<QJsonValue> providerOptions{};
    std::optional<QJsonValue> providerData{};
    std::optional<MusicRole> trackRole{};
    double bpm{};
    std::optional<Box<MusicKey>> key{};
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    int64_t seed{};
    int64_t candidateIndex{};
    int64_t segmentIndex{};
    int64_t targetStartFrame{};
    int64_t targetEndFrame{};
    std::optional<QString> contextAssetId{};
    std::optional<int64_t> contextStartFrame{};
    std::optional<int64_t> contextEndFrame{};
    int64_t requestFrames{};
    std::optional<Box<MusicGenerationRecordSplice>> splice{};
    std::optional<Box<MusicGenerationRecordAlignment>> alignment{};
    std::optional<double> gainDb{};
    QJsonObject extras;
    std::bitset<13> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Task = 0, Backend = 1, Provider = 2, Model = 3, Bpm = 4, BeatsPerBar = 5, BeatUnit = 6, Seed = 7, CandidateIndex = 8, SegmentIndex = 9, TargetStartFrame = 10, TargetEndFrame = 11, RequestFrames = 12 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MusicGenerationRecord&) const = default;
    MusicGenerationRecord withTask(MusicTask value) const { MusicGenerationRecord copy = *this; copy.task = std::move(value); copy.setOmitted(Field::Task, false); dropExtrasKey(copy.extras, QStringLiteral("task")); return copy; }
    MusicGenerationRecord withBackend(QString value) const { MusicGenerationRecord copy = *this; copy.backend = std::move(value); copy.setOmitted(Field::Backend, false); dropExtrasKey(copy.extras, QStringLiteral("backend")); return copy; }
    MusicGenerationRecord withProvider(QString value) const { MusicGenerationRecord copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    MusicGenerationRecord withModel(QString value) const { MusicGenerationRecord copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }
    MusicGenerationRecord withBpm(double value) const { MusicGenerationRecord copy = *this; copy.bpm = std::move(value); copy.setOmitted(Field::Bpm, false); dropExtrasKey(copy.extras, QStringLiteral("bpm")); return copy; }
    MusicGenerationRecord withBeatsPerBar(int64_t value) const { MusicGenerationRecord copy = *this; copy.beatsPerBar = std::move(value); copy.setOmitted(Field::BeatsPerBar, false); dropExtrasKey(copy.extras, QStringLiteral("beatsPerBar")); return copy; }
    MusicGenerationRecord withBeatUnit(int64_t value) const { MusicGenerationRecord copy = *this; copy.beatUnit = std::move(value); copy.setOmitted(Field::BeatUnit, false); dropExtrasKey(copy.extras, QStringLiteral("beatUnit")); return copy; }
    MusicGenerationRecord withSeed(int64_t value) const { MusicGenerationRecord copy = *this; copy.seed = std::move(value); copy.setOmitted(Field::Seed, false); dropExtrasKey(copy.extras, QStringLiteral("seed")); return copy; }
    MusicGenerationRecord withCandidateIndex(int64_t value) const { MusicGenerationRecord copy = *this; copy.candidateIndex = std::move(value); copy.setOmitted(Field::CandidateIndex, false); dropExtrasKey(copy.extras, QStringLiteral("candidateIndex")); return copy; }
    MusicGenerationRecord withSegmentIndex(int64_t value) const { MusicGenerationRecord copy = *this; copy.segmentIndex = std::move(value); copy.setOmitted(Field::SegmentIndex, false); dropExtrasKey(copy.extras, QStringLiteral("segmentIndex")); return copy; }
    MusicGenerationRecord withTargetStartFrame(int64_t value) const { MusicGenerationRecord copy = *this; copy.targetStartFrame = std::move(value); copy.setOmitted(Field::TargetStartFrame, false); dropExtrasKey(copy.extras, QStringLiteral("targetStartFrame")); return copy; }
    MusicGenerationRecord withTargetEndFrame(int64_t value) const { MusicGenerationRecord copy = *this; copy.targetEndFrame = std::move(value); copy.setOmitted(Field::TargetEndFrame, false); dropExtrasKey(copy.extras, QStringLiteral("targetEndFrame")); return copy; }
    MusicGenerationRecord withRequestFrames(int64_t value) const { MusicGenerationRecord copy = *this; copy.requestFrames = std::move(value); copy.setOmitted(Field::RequestFrames, false); dropExtrasKey(copy.extras, QStringLiteral("requestFrames")); return copy; }

    static MusicGenerationRecord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString taskOr(const QString& fallback_ = {}) const { return has(Field::Task) ? QString(toJsonString(task)) : extras.value(QLatin1StringView("task")).toString(fallback_); }
    QString backendOr(const QString& fallback_ = {}) const { return has(Field::Backend) ? QString(backend) : extras.value(QLatin1StringView("backend")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString trackRoleOr(const QString& fallback_ = {}) const { return trackRole.has_value() ? QString(toJsonString(*trackRole)) : extras.value(QLatin1StringView("trackRole")).toString(fallback_); }
    double bpmOr(double fallback_ = 0) const { return has(Field::Bpm) ? double(bpm) : extras.value(QLatin1StringView("bpm")).toDouble(fallback_); }
    int64_t beatsPerBarOr(int64_t fallback_ = 0) const { return has(Field::BeatsPerBar) ? int64_t(beatsPerBar) : static_cast<int64_t>(extras.value(QLatin1StringView("beatsPerBar")).toInteger(fallback_)); }
    int64_t beatUnitOr(int64_t fallback_ = 0) const { return has(Field::BeatUnit) ? int64_t(beatUnit) : static_cast<int64_t>(extras.value(QLatin1StringView("beatUnit")).toInteger(fallback_)); }
    int64_t seedOr(int64_t fallback_ = 0) const { return has(Field::Seed) ? int64_t(seed) : static_cast<int64_t>(extras.value(QLatin1StringView("seed")).toInteger(fallback_)); }
    int64_t candidateIndexOr(int64_t fallback_ = 0) const { return has(Field::CandidateIndex) ? int64_t(candidateIndex) : static_cast<int64_t>(extras.value(QLatin1StringView("candidateIndex")).toInteger(fallback_)); }
    int64_t segmentIndexOr(int64_t fallback_ = 0) const { return has(Field::SegmentIndex) ? int64_t(segmentIndex) : static_cast<int64_t>(extras.value(QLatin1StringView("segmentIndex")).toInteger(fallback_)); }
    int64_t targetStartFrameOr(int64_t fallback_ = 0) const { return has(Field::TargetStartFrame) ? int64_t(targetStartFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("targetStartFrame")).toInteger(fallback_)); }
    int64_t targetEndFrameOr(int64_t fallback_ = 0) const { return has(Field::TargetEndFrame) ? int64_t(targetEndFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("targetEndFrame")).toInteger(fallback_)); }
    QString contextAssetIdOr(const QString& fallback_ = {}) const { return contextAssetId.has_value() ? QString(*contextAssetId) : extras.value(QLatin1StringView("contextAssetId")).toString(fallback_); }
    int64_t contextStartFrameOr(int64_t fallback_ = 0) const { return contextStartFrame.has_value() ? int64_t(*contextStartFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("contextStartFrame")).toInteger(fallback_)); }
    int64_t contextEndFrameOr(int64_t fallback_ = 0) const { return contextEndFrame.has_value() ? int64_t(*contextEndFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("contextEndFrame")).toInteger(fallback_)); }
    int64_t requestFramesOr(int64_t fallback_ = 0) const { return has(Field::RequestFrames) ? int64_t(requestFrames) : static_cast<int64_t>(extras.value(QLatin1StringView("requestFrames")).toInteger(fallback_)); }
    double gainDbOr(double fallback_ = 0) const { return gainDb.has_value() ? double(*gainDb) : extras.value(QLatin1StringView("gainDb")).toDouble(fallback_); }
};

struct ClipVersion {
    QString id{};
    QString createdAt{};
    QString jobId{};
    QString assetId{};
    QString workflowUpdatedAt{};
    QString dependencyHash{};
    QJsonValue paramOverridesSnapshot{};
    std::optional<double> costCredits{};
    std::optional<double> durationMs{};
    ClipVersionStatus status{};
    std::optional<bool> favorite{};
    std::optional<QString> label{};
    std::optional<ClipVersionSource> source{};
    std::optional<QString> provider{};
    std::optional<QString> model{};
    std::optional<QString> prompt{};
    std::optional<QString> negativePrompt{};
    std::optional<QString> parentTakeId{};
    std::optional<QString> candidateId{};  // zod: .trim()
    std::optional<QString> batchId{};  // zod: .trim()
    std::optional<QString> requestId{};  // zod: .trim()
    std::optional<QString> variationId{};  // zod: .trim()
    std::optional<int64_t> variationIndex{};
    std::optional<Box<ProductionGenerationSnapshot>> productionSnapshot{};
    std::optional<Box<ProductionCandidateResult>> productionResult{};
    std::optional<Box<ClipVersionGenerationRecipe>> generationRecipe{};
    std::optional<Box<ClipVersionLineDelivery>> lineDelivery{};
    std::optional<Box<ClipVersionSourceMapping>> sourceMapping{};
    std::optional<Box<ClipVersionMediaEdit>> mediaEdit{};
    std::optional<Box<MusicGenerationRecord>> musicGeneration{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, CreatedAt = 1, JobId = 2, AssetId = 3, WorkflowUpdatedAt = 4, DependencyHash = 5, ParamOverridesSnapshot = 6, Status = 7 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVersion&) const = default;
    ClipVersion withId(QString value) const { ClipVersion copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipVersion withCreatedAt(QString value) const { ClipVersion copy = *this; copy.createdAt = std::move(value); copy.setOmitted(Field::CreatedAt, false); dropExtrasKey(copy.extras, QStringLiteral("createdAt")); return copy; }
    ClipVersion withJobId(QString value) const { ClipVersion copy = *this; copy.jobId = std::move(value); copy.setOmitted(Field::JobId, false); dropExtrasKey(copy.extras, QStringLiteral("jobId")); return copy; }
    ClipVersion withAssetId(QString value) const { ClipVersion copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipVersion withWorkflowUpdatedAt(QString value) const { ClipVersion copy = *this; copy.workflowUpdatedAt = std::move(value); copy.setOmitted(Field::WorkflowUpdatedAt, false); dropExtrasKey(copy.extras, QStringLiteral("workflowUpdatedAt")); return copy; }
    ClipVersion withDependencyHash(QString value) const { ClipVersion copy = *this; copy.dependencyHash = std::move(value); copy.setOmitted(Field::DependencyHash, false); dropExtrasKey(copy.extras, QStringLiteral("dependencyHash")); return copy; }
    ClipVersion withParamOverridesSnapshot(QJsonValue value) const { ClipVersion copy = *this; copy.paramOverridesSnapshot = std::move(value); copy.setOmitted(Field::ParamOverridesSnapshot, false); dropExtrasKey(copy.extras, QStringLiteral("paramOverridesSnapshot")); return copy; }
    ClipVersion withStatus(ClipVersionStatus value) const { ClipVersion copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }

    static ClipVersion fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString createdAtOr(const QString& fallback_ = {}) const { return has(Field::CreatedAt) ? QString(createdAt) : extras.value(QLatin1StringView("createdAt")).toString(fallback_); }
    QString jobIdOr(const QString& fallback_ = {}) const { return has(Field::JobId) ? QString(jobId) : extras.value(QLatin1StringView("jobId")).toString(fallback_); }
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString workflowUpdatedAtOr(const QString& fallback_ = {}) const { return has(Field::WorkflowUpdatedAt) ? QString(workflowUpdatedAt) : extras.value(QLatin1StringView("workflowUpdatedAt")).toString(fallback_); }
    QString dependencyHashOr(const QString& fallback_ = {}) const { return has(Field::DependencyHash) ? QString(dependencyHash) : extras.value(QLatin1StringView("dependencyHash")).toString(fallback_); }
    double costCreditsOr(double fallback_ = 0) const { return costCredits.has_value() ? double(*costCredits) : extras.value(QLatin1StringView("costCredits")).toDouble(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return durationMs.has_value() ? double(*durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(toJsonString(status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    bool favoriteOr(bool fallback_ = false) const { return favorite.has_value() ? bool(*favorite) : extras.value(QLatin1StringView("favorite")).toBool(fallback_); }
    QString labelOr(const QString& fallback_ = {}) const { return label.has_value() ? QString(*label) : extras.value(QLatin1StringView("label")).toString(fallback_); }
    QString sourceOr(const QString& fallback_ = {}) const { return source.has_value() ? QString(toJsonString(*source)) : extras.value(QLatin1StringView("source")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return provider.has_value() ? QString(*provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return model.has_value() ? QString(*model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString promptOr(const QString& fallback_ = {}) const { return prompt.has_value() ? QString(*prompt) : extras.value(QLatin1StringView("prompt")).toString(fallback_); }
    QString negativePromptOr(const QString& fallback_ = {}) const { return negativePrompt.has_value() ? QString(*negativePrompt) : extras.value(QLatin1StringView("negativePrompt")).toString(fallback_); }
    QString parentTakeIdOr(const QString& fallback_ = {}) const { return parentTakeId.has_value() ? QString(*parentTakeId) : extras.value(QLatin1StringView("parentTakeId")).toString(fallback_); }
    QString candidateIdOr(const QString& fallback_ = {}) const { return candidateId.has_value() ? QString(*candidateId) : extras.value(QLatin1StringView("candidateId")).toString(fallback_); }
    QString batchIdOr(const QString& fallback_ = {}) const { return batchId.has_value() ? QString(*batchId) : extras.value(QLatin1StringView("batchId")).toString(fallback_); }
    QString requestIdOr(const QString& fallback_ = {}) const { return requestId.has_value() ? QString(*requestId) : extras.value(QLatin1StringView("requestId")).toString(fallback_); }
    QString variationIdOr(const QString& fallback_ = {}) const { return variationId.has_value() ? QString(*variationId) : extras.value(QLatin1StringView("variationId")).toString(fallback_); }
    int64_t variationIndexOr(int64_t fallback_ = 0) const { return variationIndex.has_value() ? int64_t(*variationIndex) : static_cast<int64_t>(extras.value(QLatin1StringView("variationIndex")).toInteger(fallback_)); }
};

struct ClipEchoEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double delayMs{};
    double feedback{};
    double mix{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, DelayMs = 3, Feedback = 4, Mix = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipEchoEffect&) const = default;
    ClipEchoEffect withId(QString value) const { ClipEchoEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipEchoEffect withType(QString value) const { ClipEchoEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipEchoEffect withEnabled(bool value) const { ClipEchoEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipEchoEffect withDelayMs(double value) const { ClipEchoEffect copy = *this; copy.delayMs = std::move(value); copy.setOmitted(Field::DelayMs, false); dropExtrasKey(copy.extras, QStringLiteral("delayMs")); return copy; }
    ClipEchoEffect withFeedback(double value) const { ClipEchoEffect copy = *this; copy.feedback = std::move(value); copy.setOmitted(Field::Feedback, false); dropExtrasKey(copy.extras, QStringLiteral("feedback")); return copy; }
    ClipEchoEffect withMix(double value) const { ClipEchoEffect copy = *this; copy.mix = std::move(value); copy.setOmitted(Field::Mix, false); dropExtrasKey(copy.extras, QStringLiteral("mix")); return copy; }

    static ClipEchoEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double delayMsOr(double fallback_ = 0) const { return has(Field::DelayMs) ? double(delayMs) : extras.value(QLatin1StringView("delayMs")).toDouble(fallback_); }
    double feedbackOr(double fallback_ = 0) const { return has(Field::Feedback) ? double(feedback) : extras.value(QLatin1StringView("feedback")).toDouble(fallback_); }
    double mixOr(double fallback_ = 0) const { return has(Field::Mix) ? double(mix) : extras.value(QLatin1StringView("mix")).toDouble(fallback_); }
};

struct ClipReverbEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double decaySec{};
    double mix{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, DecaySec = 3, Mix = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipReverbEffect&) const = default;
    ClipReverbEffect withId(QString value) const { ClipReverbEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipReverbEffect withType(QString value) const { ClipReverbEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipReverbEffect withEnabled(bool value) const { ClipReverbEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipReverbEffect withDecaySec(double value) const { ClipReverbEffect copy = *this; copy.decaySec = std::move(value); copy.setOmitted(Field::DecaySec, false); dropExtrasKey(copy.extras, QStringLiteral("decaySec")); return copy; }
    ClipReverbEffect withMix(double value) const { ClipReverbEffect copy = *this; copy.mix = std::move(value); copy.setOmitted(Field::Mix, false); dropExtrasKey(copy.extras, QStringLiteral("mix")); return copy; }

    static ClipReverbEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double decaySecOr(double fallback_ = 0) const { return has(Field::DecaySec) ? double(decaySec) : extras.value(QLatin1StringView("decaySec")).toDouble(fallback_); }
    double mixOr(double fallback_ = 0) const { return has(Field::Mix) ? double(mix) : extras.value(QLatin1StringView("mix")).toDouble(fallback_); }
};

struct ClipDistortionEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double driveDb{};
    double outputDb{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, DriveDb = 3, OutputDb = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDistortionEffect&) const = default;
    ClipDistortionEffect withId(QString value) const { ClipDistortionEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipDistortionEffect withType(QString value) const { ClipDistortionEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipDistortionEffect withEnabled(bool value) const { ClipDistortionEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipDistortionEffect withDriveDb(double value) const { ClipDistortionEffect copy = *this; copy.driveDb = std::move(value); copy.setOmitted(Field::DriveDb, false); dropExtrasKey(copy.extras, QStringLiteral("driveDb")); return copy; }
    ClipDistortionEffect withOutputDb(double value) const { ClipDistortionEffect copy = *this; copy.outputDb = std::move(value); copy.setOmitted(Field::OutputDb, false); dropExtrasKey(copy.extras, QStringLiteral("outputDb")); return copy; }

    static ClipDistortionEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double driveDbOr(double fallback_ = 0) const { return has(Field::DriveDb) ? double(driveDb) : extras.value(QLatin1StringView("driveDb")).toDouble(fallback_); }
    double outputDbOr(double fallback_ = 0) const { return has(Field::OutputDb) ? double(outputDb) : extras.value(QLatin1StringView("outputDb")).toDouble(fallback_); }
};

using ClipAudioEffect = std::variant<TrackGainEffect, TrackEq3Effect, TrackFilterEffect, TrackCompressorEffect, ClipEchoEffect, ClipReverbEffect, ClipDistortionEffect, QJsonValue>;
ClipAudioEffect fromJson_ClipAudioEffect(const QJsonValue& val);
QJsonValue toJson_ClipAudioEffect(const ClipAudioEffect& val);

struct ClipTransformPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransformPosition&) const = default;
    ClipTransformPosition withX(double value) const { ClipTransformPosition copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipTransformPosition withY(double value) const { ClipTransformPosition copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ClipTransformPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipTransformScale {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransformScale&) const = default;
    ClipTransformScale withX(double value) const { ClipTransformScale copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipTransformScale withY(double value) const { ClipTransformScale copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ClipTransformScale fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipTransformAnchor {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransformAnchor&) const = default;
    ClipTransformAnchor withX(double value) const { ClipTransformAnchor copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipTransformAnchor withY(double value) const { ClipTransformAnchor copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ClipTransformAnchor fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipTransform {
    ClipTransformPosition position{};
    ClipTransformScale scale{};
    double rotation{};
    std::optional<double> rotationX{};
    std::optional<double> rotationY{};
    std::optional<double> perspective{};
    std::optional<double> depthPx{};
    ClipTransformAnchor anchor{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Position = 0, Scale = 1, Rotation = 2, Anchor = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransform&) const = default;
    ClipTransform withPosition(ClipTransformPosition value) const { ClipTransform copy = *this; copy.position = std::move(value); copy.setOmitted(Field::Position, false); dropExtrasKey(copy.extras, QStringLiteral("position")); return copy; }
    ClipTransform withScale(ClipTransformScale value) const { ClipTransform copy = *this; copy.scale = std::move(value); copy.setOmitted(Field::Scale, false); dropExtrasKey(copy.extras, QStringLiteral("scale")); return copy; }
    ClipTransform withRotation(double value) const { ClipTransform copy = *this; copy.rotation = std::move(value); copy.setOmitted(Field::Rotation, false); dropExtrasKey(copy.extras, QStringLiteral("rotation")); return copy; }
    ClipTransform withAnchor(ClipTransformAnchor value) const { ClipTransform copy = *this; copy.anchor = std::move(value); copy.setOmitted(Field::Anchor, false); dropExtrasKey(copy.extras, QStringLiteral("anchor")); return copy; }

    static ClipTransform fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double rotationOr(double fallback_ = 0) const { return has(Field::Rotation) ? double(rotation) : extras.value(QLatin1StringView("rotation")).toDouble(fallback_); }
    double rotationXOr(double fallback_ = 0) const { return rotationX.has_value() ? double(*rotationX) : extras.value(QLatin1StringView("rotationX")).toDouble(fallback_); }
    double rotationYOr(double fallback_ = 0) const { return rotationY.has_value() ? double(*rotationY) : extras.value(QLatin1StringView("rotationY")).toDouble(fallback_); }
    double perspectiveOr(double fallback_ = 0) const { return perspective.has_value() ? double(*perspective) : extras.value(QLatin1StringView("perspective")).toDouble(fallback_); }
    double depthPxOr(double fallback_ = 0) const { return depthPx.has_value() ? double(*depthPx) : extras.value(QLatin1StringView("depthPx")).toDouble(fallback_); }
};

struct AnimationKeyframe {
    double t = 0.0;
    double value{};
    std::optional<QString> easing{};
    std::optional<double> sourceMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { T = 0, Value = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AnimationKeyframe&) const = default;
    AnimationKeyframe withT(double value) const { AnimationKeyframe copy = *this; copy.t = std::move(value); copy.setOmitted(Field::T, false); dropExtrasKey(copy.extras, QStringLiteral("t")); return copy; }
    AnimationKeyframe withValue(double value) const { AnimationKeyframe copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }

    static AnimationKeyframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double tOr(double fallback_ = 0) const { return has(Field::T) ? double(t) : extras.value(QLatin1StringView("t")).toDouble(fallback_); }
    double valueOr(double fallback_ = 0) const { return has(Field::Value) ? double(value) : extras.value(QLatin1StringView("value")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
    double sourceMsOr(double fallback_ = 0) const { return sourceMs.has_value() ? double(*sourceMs) : extras.value(QLatin1StringView("sourceMs")).toDouble(fallback_); }
};

struct AnimationPropertyCurve {
    QString property{};
    List<AnimationKeyframe> keyframes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Property = 0, Keyframes = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const AnimationPropertyCurve&) const = default;
    AnimationPropertyCurve withProperty(QString value) const { AnimationPropertyCurve copy = *this; copy.property = std::move(value); copy.setOmitted(Field::Property, false); dropExtrasKey(copy.extras, QStringLiteral("property")); return copy; }
    AnimationPropertyCurve withKeyframes(List<AnimationKeyframe> value) const { AnimationPropertyCurve copy = *this; copy.keyframes = std::move(value); copy.setOmitted(Field::Keyframes, false); dropExtrasKey(copy.extras, QStringLiteral("keyframes")); return copy; }

    static AnimationPropertyCurve fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString propertyOr(const QString& fallback_ = {}) const { return has(Field::Property) ? QString(property) : extras.value(QLatin1StringView("property")).toString(fallback_); }
};

struct ClipBypassedFixedEffectsMotion {
    std::optional<Box<ClipTransform>> transform{};
    std::optional<List<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    bool operator==(const ClipBypassedFixedEffectsMotion&) const = default;

    static ClipBypassedFixedEffectsMotion fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipBypassedFixedEffectsOpacity {
    std::optional<double> opacity{};
    std::optional<List<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    bool operator==(const ClipBypassedFixedEffectsOpacity&) const = default;

    static ClipBypassedFixedEffectsOpacity fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double opacityOr(double fallback_ = 0) const { return opacity.has_value() ? double(*opacity) : extras.value(QLatin1StringView("opacity")).toDouble(fallback_); }
};

struct ClipBypassedFixedEffectsVolume {
    std::optional<double> volumeDb{};
    std::optional<List<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    bool operator==(const ClipBypassedFixedEffectsVolume&) const = default;

    static ClipBypassedFixedEffectsVolume fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double volumeDbOr(double fallback_ = 0) const { return volumeDb.has_value() ? double(*volumeDb) : extras.value(QLatin1StringView("volumeDb")).toDouble(fallback_); }
};

struct ClipBypassedFixedEffects {
    std::optional<Box<ClipBypassedFixedEffectsMotion>> motion{};
    std::optional<Box<ClipBypassedFixedEffectsOpacity>> opacity{};
    std::optional<Box<ClipBypassedFixedEffectsVolume>> volume{};
    QJsonObject extras;

    bool operator==(const ClipBypassedFixedEffects&) const = default;

    static ClipBypassedFixedEffects fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipLayoutPaddingOption1 {
    std::optional<double> top{};
    std::optional<double> right{};
    std::optional<double> bottom{};
    std::optional<double> left{};
    QJsonObject extras;

    bool operator==(const ClipLayoutPaddingOption1&) const = default;

    static ClipLayoutPaddingOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double topOr(double fallback_ = 0) const { return top.has_value() ? double(*top) : extras.value(QLatin1StringView("top")).toDouble(fallback_); }
    double rightOr(double fallback_ = 0) const { return right.has_value() ? double(*right) : extras.value(QLatin1StringView("right")).toDouble(fallback_); }
    double bottomOr(double fallback_ = 0) const { return bottom.has_value() ? double(*bottom) : extras.value(QLatin1StringView("bottom")).toDouble(fallback_); }
    double leftOr(double fallback_ = 0) const { return left.has_value() ? double(*left) : extras.value(QLatin1StringView("left")).toDouble(fallback_); }
};

using ClipLayoutPadding = std::variant<double, ClipLayoutPaddingOption1, QJsonValue>;
ClipLayoutPadding fromJson_ClipLayoutPadding(const QJsonValue& val);
QJsonValue toJson_ClipLayoutPadding(const ClipLayoutPadding& val);

using ClipLayoutWidth = std::variant<double, QString, QJsonValue>;
ClipLayoutWidth fromJson_ClipLayoutWidth(const QJsonValue& val);
QJsonValue toJson_ClipLayoutWidth(const ClipLayoutWidth& val);

struct ClipLayout {
    QString display{};
    std::optional<ClipLayoutFlexDirection> flexDirection{};
    std::optional<ClipLayoutJustifyContent> justifyContent{};
    std::optional<ClipLayoutAlignItems> alignItems{};
    std::optional<ClipLayoutJustifyContent> alignContent{};
    std::optional<ClipLayoutFlexWrap> flexWrap{};
    std::optional<double> gap{};
    std::optional<double> rowGap{};
    std::optional<double> columnGap{};
    std::optional<Box<ClipLayoutPadding>> padding{};
    std::optional<Box<ClipLayoutWidth>> width{};
    std::optional<Box<ClipLayoutWidth>> height{};
    std::optional<Box<ClipLayoutWidth>> minWidth{};
    std::optional<Box<ClipLayoutWidth>> maxWidth{};
    std::optional<Box<ClipLayoutWidth>> minHeight{};
    std::optional<Box<ClipLayoutWidth>> maxHeight{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Display = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipLayout&) const = default;
    ClipLayout withDisplay(QString value) const { ClipLayout copy = *this; copy.display = std::move(value); copy.setOmitted(Field::Display, false); dropExtrasKey(copy.extras, QStringLiteral("display")); return copy; }

    static ClipLayout fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString displayOr(const QString& fallback_ = {}) const { return has(Field::Display) ? QString(display) : extras.value(QLatin1StringView("display")).toString(fallback_); }
    QString flexDirectionOr(const QString& fallback_ = {}) const { return flexDirection.has_value() ? QString(toJsonString(*flexDirection)) : extras.value(QLatin1StringView("flexDirection")).toString(fallback_); }
    QString justifyContentOr(const QString& fallback_ = {}) const { return justifyContent.has_value() ? QString(toJsonString(*justifyContent)) : extras.value(QLatin1StringView("justifyContent")).toString(fallback_); }
    QString alignItemsOr(const QString& fallback_ = {}) const { return alignItems.has_value() ? QString(toJsonString(*alignItems)) : extras.value(QLatin1StringView("alignItems")).toString(fallback_); }
    QString alignContentOr(const QString& fallback_ = {}) const { return alignContent.has_value() ? QString(toJsonString(*alignContent)) : extras.value(QLatin1StringView("alignContent")).toString(fallback_); }
    QString flexWrapOr(const QString& fallback_ = {}) const { return flexWrap.has_value() ? QString(toJsonString(*flexWrap)) : extras.value(QLatin1StringView("flexWrap")).toString(fallback_); }
    double gapOr(double fallback_ = 0) const { return gap.has_value() ? double(*gap) : extras.value(QLatin1StringView("gap")).toDouble(fallback_); }
    double rowGapOr(double fallback_ = 0) const { return rowGap.has_value() ? double(*rowGap) : extras.value(QLatin1StringView("rowGap")).toDouble(fallback_); }
    double columnGapOr(double fallback_ = 0) const { return columnGap.has_value() ? double(*columnGap) : extras.value(QLatin1StringView("columnGap")).toDouble(fallback_); }
};

using ClipFlexItemMargin = std::variant<double, ClipLayoutPaddingOption1, QJsonValue>;
ClipFlexItemMargin fromJson_ClipFlexItemMargin(const QJsonValue& val);
QJsonValue toJson_ClipFlexItemMargin(const ClipFlexItemMargin& val);

using ClipFlexItemInset = std::variant<double, ClipLayoutPaddingOption1, QJsonValue>;
ClipFlexItemInset fromJson_ClipFlexItemInset(const QJsonValue& val);
QJsonValue toJson_ClipFlexItemInset(const ClipFlexItemInset& val);

struct ClipFlexItem {
    std::optional<double> grow{};
    std::optional<double> shrink{};
    std::optional<Box<ClipLayoutWidth>> basis{};
    std::optional<ClipLayoutAlignItems> alignSelf{};
    std::optional<Box<ClipLayoutWidth>> width{};
    std::optional<Box<ClipLayoutWidth>> height{};
    std::optional<Box<ClipFlexItemMargin>> margin{};
    std::optional<ClipFlexItemPosition> position{};
    std::optional<Box<ClipFlexItemInset>> inset{};
    QJsonObject extras;

    bool operator==(const ClipFlexItem&) const = default;

    static ClipFlexItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double growOr(double fallback_ = 0) const { return grow.has_value() ? double(*grow) : extras.value(QLatin1StringView("grow")).toDouble(fallback_); }
    double shrinkOr(double fallback_ = 0) const { return shrink.has_value() ? double(*shrink) : extras.value(QLatin1StringView("shrink")).toDouble(fallback_); }
    QString alignSelfOr(const QString& fallback_ = {}) const { return alignSelf.has_value() ? QString(toJsonString(*alignSelf)) : extras.value(QLatin1StringView("alignSelf")).toString(fallback_); }
    QString positionOr(const QString& fallback_ = {}) const { return position.has_value() ? QString(toJsonString(*position)) : extras.value(QLatin1StringView("position")).toString(fallback_); }
};

struct ClipRepeaterPositionStep {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipRepeaterPositionStep&) const = default;
    ClipRepeaterPositionStep withX(double value) const { ClipRepeaterPositionStep copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipRepeaterPositionStep withY(double value) const { ClipRepeaterPositionStep copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ClipRepeaterPositionStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipRepeaterRowStep {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipRepeaterRowStep&) const = default;
    ClipRepeaterRowStep withX(double value) const { ClipRepeaterRowStep copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipRepeaterRowStep withY(double value) const { ClipRepeaterRowStep copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ClipRepeaterRowStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipRepeaterColorStep {
    double hueDegrees{};
    std::optional<double> brightness{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { HueDegrees = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipRepeaterColorStep&) const = default;
    ClipRepeaterColorStep withHueDegrees(double value) const { ClipRepeaterColorStep copy = *this; copy.hueDegrees = std::move(value); copy.setOmitted(Field::HueDegrees, false); dropExtrasKey(copy.extras, QStringLiteral("hueDegrees")); return copy; }

    static ClipRepeaterColorStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double hueDegreesOr(double fallback_ = 0) const { return has(Field::HueDegrees) ? double(hueDegrees) : extras.value(QLatin1StringView("hueDegrees")).toDouble(fallback_); }
    double brightnessOr(double fallback_ = 0) const { return brightness.has_value() ? double(*brightness) : extras.value(QLatin1StringView("brightness")).toDouble(fallback_); }
};

struct ClipRepeater {
    int64_t count{};
    ClipRepeaterPositionStep positionStep{};
    std::optional<int64_t> columns{};
    std::optional<Box<ClipRepeaterRowStep>> rowStep{};
    double timeStepMs{};
    std::optional<Box<ClipRepeaterColorStep>> colorStep{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Count = 0, PositionStep = 1, TimeStepMs = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipRepeater&) const = default;
    ClipRepeater withCount(int64_t value) const { ClipRepeater copy = *this; copy.count = std::move(value); copy.setOmitted(Field::Count, false); dropExtrasKey(copy.extras, QStringLiteral("count")); return copy; }
    ClipRepeater withPositionStep(ClipRepeaterPositionStep value) const { ClipRepeater copy = *this; copy.positionStep = std::move(value); copy.setOmitted(Field::PositionStep, false); dropExtrasKey(copy.extras, QStringLiteral("positionStep")); return copy; }
    ClipRepeater withTimeStepMs(double value) const { ClipRepeater copy = *this; copy.timeStepMs = std::move(value); copy.setOmitted(Field::TimeStepMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeStepMs")); return copy; }

    static ClipRepeater fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t countOr(int64_t fallback_ = 0) const { return has(Field::Count) ? int64_t(count) : static_cast<int64_t>(extras.value(QLatin1StringView("count")).toInteger(fallback_)); }
    int64_t columnsOr(int64_t fallback_ = 0) const { return columns.has_value() ? int64_t(*columns) : static_cast<int64_t>(extras.value(QLatin1StringView("columns")).toInteger(fallback_)); }
    double timeStepMsOr(double fallback_ = 0) const { return has(Field::TimeStepMs) ? double(timeStepMs) : extras.value(QLatin1StringView("timeStepMs")).toDouble(fallback_); }
};

struct TimelineClipMotionBlur {
    int64_t samplesPerFrame{};
    double shutterAngle{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SamplesPerFrame = 0, ShutterAngle = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipMotionBlur&) const = default;
    TimelineClipMotionBlur withSamplesPerFrame(int64_t value) const { TimelineClipMotionBlur copy = *this; copy.samplesPerFrame = std::move(value); copy.setOmitted(Field::SamplesPerFrame, false); dropExtrasKey(copy.extras, QStringLiteral("samplesPerFrame")); return copy; }
    TimelineClipMotionBlur withShutterAngle(double value) const { TimelineClipMotionBlur copy = *this; copy.shutterAngle = std::move(value); copy.setOmitted(Field::ShutterAngle, false); dropExtrasKey(copy.extras, QStringLiteral("shutterAngle")); return copy; }

    static TimelineClipMotionBlur fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t samplesPerFrameOr(int64_t fallback_ = 0) const { return has(Field::SamplesPerFrame) ? int64_t(samplesPerFrame) : static_cast<int64_t>(extras.value(QLatin1StringView("samplesPerFrame")).toInteger(fallback_)); }
    double shutterAngleOr(double fallback_ = 0) const { return has(Field::ShutterAngle) ? double(shutterAngle) : extras.value(QLatin1StringView("shutterAngle")).toDouble(fallback_); }
};

struct TimelineClipSteppedTime {
    double fps{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Fps = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipSteppedTime&) const = default;
    TimelineClipSteppedTime withFps(double value) const { TimelineClipSteppedTime copy = *this; copy.fps = std::move(value); copy.setOmitted(Field::Fps, false); dropExtrasKey(copy.extras, QStringLiteral("fps")); return copy; }

    static TimelineClipSteppedTime fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double fpsOr(double fallback_ = 0) const { return has(Field::Fps) ? double(fps) : extras.value(QLatin1StringView("fps")).toDouble(fallback_); }
};

struct TimelineClipTemporalEcho {
    int64_t copies{};
    double intervalMs{};
    double opacityDecay{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Copies = 0, IntervalMs = 1, OpacityDecay = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipTemporalEcho&) const = default;
    TimelineClipTemporalEcho withCopies(int64_t value) const { TimelineClipTemporalEcho copy = *this; copy.copies = std::move(value); copy.setOmitted(Field::Copies, false); dropExtrasKey(copy.extras, QStringLiteral("copies")); return copy; }
    TimelineClipTemporalEcho withIntervalMs(double value) const { TimelineClipTemporalEcho copy = *this; copy.intervalMs = std::move(value); copy.setOmitted(Field::IntervalMs, false); dropExtrasKey(copy.extras, QStringLiteral("intervalMs")); return copy; }
    TimelineClipTemporalEcho withOpacityDecay(double value) const { TimelineClipTemporalEcho copy = *this; copy.opacityDecay = std::move(value); copy.setOmitted(Field::OpacityDecay, false); dropExtrasKey(copy.extras, QStringLiteral("opacityDecay")); return copy; }

    static TimelineClipTemporalEcho fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t copiesOr(int64_t fallback_ = 0) const { return has(Field::Copies) ? int64_t(copies) : static_cast<int64_t>(extras.value(QLatin1StringView("copies")).toInteger(fallback_)); }
    double intervalMsOr(double fallback_ = 0) const { return has(Field::IntervalMs) ? double(intervalMs) : extras.value(QLatin1StringView("intervalMs")).toDouble(fallback_); }
    double opacityDecayOr(double fallback_ = 0) const { return has(Field::OpacityDecay) ? double(opacityDecay) : extras.value(QLatin1StringView("opacityDecay")).toDouble(fallback_); }
};

struct ClipCrop {
    double left{};
    double right{};
    double top{};
    double bottom{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Left = 0, Right = 1, Top = 2, Bottom = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipCrop&) const = default;
    ClipCrop withLeft(double value) const { ClipCrop copy = *this; copy.left = std::move(value); copy.setOmitted(Field::Left, false); dropExtrasKey(copy.extras, QStringLiteral("left")); return copy; }
    ClipCrop withRight(double value) const { ClipCrop copy = *this; copy.right = std::move(value); copy.setOmitted(Field::Right, false); dropExtrasKey(copy.extras, QStringLiteral("right")); return copy; }
    ClipCrop withTop(double value) const { ClipCrop copy = *this; copy.top = std::move(value); copy.setOmitted(Field::Top, false); dropExtrasKey(copy.extras, QStringLiteral("top")); return copy; }
    ClipCrop withBottom(double value) const { ClipCrop copy = *this; copy.bottom = std::move(value); copy.setOmitted(Field::Bottom, false); dropExtrasKey(copy.extras, QStringLiteral("bottom")); return copy; }

    static ClipCrop fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double leftOr(double fallback_ = 0) const { return has(Field::Left) ? double(left) : extras.value(QLatin1StringView("left")).toDouble(fallback_); }
    double rightOr(double fallback_ = 0) const { return has(Field::Right) ? double(right) : extras.value(QLatin1StringView("right")).toDouble(fallback_); }
    double topOr(double fallback_ = 0) const { return has(Field::Top) ? double(top) : extras.value(QLatin1StringView("top")).toDouble(fallback_); }
    double bottomOr(double fallback_ = 0) const { return has(Field::Bottom) ? double(bottom) : extras.value(QLatin1StringView("bottom")).toDouble(fallback_); }
};

struct ClipDenoiseEffect {
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> lumaStrength{};
    std::optional<double> chromaStrength{};
    std::optional<double> temporalStrength{};
    std::optional<int64_t> radius{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDenoiseEffect&) const = default;
    ClipDenoiseEffect withId(QString value) const { ClipDenoiseEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipDenoiseEffect withType(QString value) const { ClipDenoiseEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipDenoiseEffect withEnabled(bool value) const { ClipDenoiseEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipDenoiseEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double lumaStrengthOr(double fallback_ = 0) const { return lumaStrength.has_value() ? double(*lumaStrength) : extras.value(QLatin1StringView("lumaStrength")).toDouble(fallback_); }
    double chromaStrengthOr(double fallback_ = 0) const { return chromaStrength.has_value() ? double(*chromaStrength) : extras.value(QLatin1StringView("chromaStrength")).toDouble(fallback_); }
    double temporalStrengthOr(double fallback_ = 0) const { return temporalStrength.has_value() ? double(*temporalStrength) : extras.value(QLatin1StringView("temporalStrength")).toDouble(fallback_); }
    int64_t radiusOr(int64_t fallback_ = 0) const { return radius.has_value() ? int64_t(*radius) : static_cast<int64_t>(extras.value(QLatin1StringView("radius")).toInteger(fallback_)); }
};

struct ClipStabilizeAnalysisSource {
    QString assetId{};
    QString mediaPath{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, MediaPath = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipStabilizeAnalysisSource&) const = default;
    ClipStabilizeAnalysisSource withAssetId(QString value) const { ClipStabilizeAnalysisSource copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipStabilizeAnalysisSource withMediaPath(QString value) const { ClipStabilizeAnalysisSource copy = *this; copy.mediaPath = std::move(value); copy.setOmitted(Field::MediaPath, false); dropExtrasKey(copy.extras, QStringLiteral("mediaPath")); return copy; }

    static ClipStabilizeAnalysisSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString mediaPathOr(const QString& fallback_ = {}) const { return has(Field::MediaPath) ? QString(mediaPath) : extras.value(QLatin1StringView("mediaPath")).toString(fallback_); }
};

struct ClipStabilizeAnalysisSamplesItem {
    double timeMs{};
    double x{};
    double y{};
    double angle{};
    double scale{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TimeMs = 0, X = 1, Y = 2, Angle = 3, Scale = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipStabilizeAnalysisSamplesItem&) const = default;
    ClipStabilizeAnalysisSamplesItem withTimeMs(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.timeMs = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeMs")); return copy; }
    ClipStabilizeAnalysisSamplesItem withX(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipStabilizeAnalysisSamplesItem withY(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }
    ClipStabilizeAnalysisSamplesItem withAngle(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.angle = std::move(value); copy.setOmitted(Field::Angle, false); dropExtrasKey(copy.extras, QStringLiteral("angle")); return copy; }
    ClipStabilizeAnalysisSamplesItem withScale(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.scale = std::move(value); copy.setOmitted(Field::Scale, false); dropExtrasKey(copy.extras, QStringLiteral("scale")); return copy; }

    static ClipStabilizeAnalysisSamplesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double timeMsOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(timeMs) : extras.value(QLatin1StringView("timeMs")).toDouble(fallback_); }
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double angleOr(double fallback_ = 0) const { return has(Field::Angle) ? double(angle) : extras.value(QLatin1StringView("angle")).toDouble(fallback_); }
    double scaleOr(double fallback_ = 0) const { return has(Field::Scale) ? double(scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
};

struct ClipStabilizeAnalysis {
    int64_t version{};
    QString kind{};
    ClipStabilizeAnalysisSource source{};
    double rangeStartMs{};
    double rangeEndMs{};
    double windowMs{};
    double frameRate{};
    int64_t width{};
    int64_t height{};
    double requiredZoom{};
    int64_t trackedFrames{};
    List<ClipStabilizeAnalysisSamplesItem> samples{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Version = 0, Kind = 1, Source = 2, RangeStartMs = 3, RangeEndMs = 4, WindowMs = 5, FrameRate = 6, Width = 7, Height = 8, RequiredZoom = 9, TrackedFrames = 10, Samples = 11 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipStabilizeAnalysis&) const = default;
    ClipStabilizeAnalysis withVersion(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.version = std::move(value); copy.setOmitted(Field::Version, false); dropExtrasKey(copy.extras, QStringLiteral("version")); return copy; }
    ClipStabilizeAnalysis withKind(QString value) const { ClipStabilizeAnalysis copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ClipStabilizeAnalysis withSource(ClipStabilizeAnalysisSource value) const { ClipStabilizeAnalysis copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }
    ClipStabilizeAnalysis withRangeStartMs(double value) const { ClipStabilizeAnalysis copy = *this; copy.rangeStartMs = std::move(value); copy.setOmitted(Field::RangeStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("rangeStartMs")); return copy; }
    ClipStabilizeAnalysis withRangeEndMs(double value) const { ClipStabilizeAnalysis copy = *this; copy.rangeEndMs = std::move(value); copy.setOmitted(Field::RangeEndMs, false); dropExtrasKey(copy.extras, QStringLiteral("rangeEndMs")); return copy; }
    ClipStabilizeAnalysis withWindowMs(double value) const { ClipStabilizeAnalysis copy = *this; copy.windowMs = std::move(value); copy.setOmitted(Field::WindowMs, false); dropExtrasKey(copy.extras, QStringLiteral("windowMs")); return copy; }
    ClipStabilizeAnalysis withFrameRate(double value) const { ClipStabilizeAnalysis copy = *this; copy.frameRate = std::move(value); copy.setOmitted(Field::FrameRate, false); dropExtrasKey(copy.extras, QStringLiteral("frameRate")); return copy; }
    ClipStabilizeAnalysis withWidth(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.width = std::move(value); copy.setOmitted(Field::Width, false); dropExtrasKey(copy.extras, QStringLiteral("width")); return copy; }
    ClipStabilizeAnalysis withHeight(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.height = std::move(value); copy.setOmitted(Field::Height, false); dropExtrasKey(copy.extras, QStringLiteral("height")); return copy; }
    ClipStabilizeAnalysis withRequiredZoom(double value) const { ClipStabilizeAnalysis copy = *this; copy.requiredZoom = std::move(value); copy.setOmitted(Field::RequiredZoom, false); dropExtrasKey(copy.extras, QStringLiteral("requiredZoom")); return copy; }
    ClipStabilizeAnalysis withTrackedFrames(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.trackedFrames = std::move(value); copy.setOmitted(Field::TrackedFrames, false); dropExtrasKey(copy.extras, QStringLiteral("trackedFrames")); return copy; }
    ClipStabilizeAnalysis withSamples(List<ClipStabilizeAnalysisSamplesItem> value) const { ClipStabilizeAnalysis copy = *this; copy.samples = std::move(value); copy.setOmitted(Field::Samples, false); dropExtrasKey(copy.extras, QStringLiteral("samples")); return copy; }

    static ClipStabilizeAnalysis fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t versionOr(int64_t fallback_ = 0) const { return has(Field::Version) ? int64_t(version) : static_cast<int64_t>(extras.value(QLatin1StringView("version")).toInteger(fallback_)); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double rangeStartMsOr(double fallback_ = 0) const { return has(Field::RangeStartMs) ? double(rangeStartMs) : extras.value(QLatin1StringView("rangeStartMs")).toDouble(fallback_); }
    double rangeEndMsOr(double fallback_ = 0) const { return has(Field::RangeEndMs) ? double(rangeEndMs) : extras.value(QLatin1StringView("rangeEndMs")).toDouble(fallback_); }
    double windowMsOr(double fallback_ = 0) const { return has(Field::WindowMs) ? double(windowMs) : extras.value(QLatin1StringView("windowMs")).toDouble(fallback_); }
    double frameRateOr(double fallback_ = 0) const { return has(Field::FrameRate) ? double(frameRate) : extras.value(QLatin1StringView("frameRate")).toDouble(fallback_); }
    int64_t widthOr(int64_t fallback_ = 0) const { return has(Field::Width) ? int64_t(width) : static_cast<int64_t>(extras.value(QLatin1StringView("width")).toInteger(fallback_)); }
    int64_t heightOr(int64_t fallback_ = 0) const { return has(Field::Height) ? int64_t(height) : static_cast<int64_t>(extras.value(QLatin1StringView("height")).toInteger(fallback_)); }
    double requiredZoomOr(double fallback_ = 0) const { return has(Field::RequiredZoom) ? double(requiredZoom) : extras.value(QLatin1StringView("requiredZoom")).toDouble(fallback_); }
    int64_t trackedFramesOr(int64_t fallback_ = 0) const { return has(Field::TrackedFrames) ? int64_t(trackedFrames) : static_cast<int64_t>(extras.value(QLatin1StringView("trackedFrames")).toInteger(fallback_)); }
};

struct ClipStabilizeEffect {
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<double> windowMs{};
    std::optional<double> maxZoom{};
    std::optional<Box<ClipStabilizeAnalysis>> analysis{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipStabilizeEffect&) const = default;
    ClipStabilizeEffect withId(QString value) const { ClipStabilizeEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipStabilizeEffect withType(QString value) const { ClipStabilizeEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipStabilizeEffect withEnabled(bool value) const { ClipStabilizeEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipStabilizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double strengthOr(double fallback_ = 0) const { return strength.has_value() ? double(*strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    double windowMsOr(double fallback_ = 0) const { return windowMs.has_value() ? double(*windowMs) : extras.value(QLatin1StringView("windowMs")).toDouble(fallback_); }
    double maxZoomOr(double fallback_ = 0) const { return maxZoom.has_value() ? double(*maxZoom) : extras.value(QLatin1StringView("maxZoom")).toDouble(fallback_); }
};

struct ClipDeflickerAnalysisSource {
    QString assetId{};
    QString mediaPath{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, MediaPath = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDeflickerAnalysisSource&) const = default;
    ClipDeflickerAnalysisSource withAssetId(QString value) const { ClipDeflickerAnalysisSource copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipDeflickerAnalysisSource withMediaPath(QString value) const { ClipDeflickerAnalysisSource copy = *this; copy.mediaPath = std::move(value); copy.setOmitted(Field::MediaPath, false); dropExtrasKey(copy.extras, QStringLiteral("mediaPath")); return copy; }

    static ClipDeflickerAnalysisSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString mediaPathOr(const QString& fallback_ = {}) const { return has(Field::MediaPath) ? QString(mediaPath) : extras.value(QLatin1StringView("mediaPath")).toString(fallback_); }
};

struct ClipDeflickerAnalysisSamplesItem {
    double timeMs{};
    double stops{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TimeMs = 0, Stops = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDeflickerAnalysisSamplesItem&) const = default;
    ClipDeflickerAnalysisSamplesItem withTimeMs(double value) const { ClipDeflickerAnalysisSamplesItem copy = *this; copy.timeMs = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeMs")); return copy; }
    ClipDeflickerAnalysisSamplesItem withStops(double value) const { ClipDeflickerAnalysisSamplesItem copy = *this; copy.stops = std::move(value); copy.setOmitted(Field::Stops, false); dropExtrasKey(copy.extras, QStringLiteral("stops")); return copy; }

    static ClipDeflickerAnalysisSamplesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double timeMsOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(timeMs) : extras.value(QLatin1StringView("timeMs")).toDouble(fallback_); }
    double stopsOr(double fallback_ = 0) const { return has(Field::Stops) ? double(stops) : extras.value(QLatin1StringView("stops")).toDouble(fallback_); }
};

struct ClipDeflickerAnalysis {
    int64_t version{};
    ClipDeflickerAnalysisSource source{};
    double rangeStartMs{};
    double rangeEndMs{};
    double windowMs{};
    double maxCorrection{};
    double frameRate{};
    List<ClipDeflickerAnalysisSamplesItem> samples{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Version = 0, Source = 1, RangeStartMs = 2, RangeEndMs = 3, WindowMs = 4, MaxCorrection = 5, FrameRate = 6, Samples = 7 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDeflickerAnalysis&) const = default;
    ClipDeflickerAnalysis withVersion(int64_t value) const { ClipDeflickerAnalysis copy = *this; copy.version = std::move(value); copy.setOmitted(Field::Version, false); dropExtrasKey(copy.extras, QStringLiteral("version")); return copy; }
    ClipDeflickerAnalysis withSource(ClipDeflickerAnalysisSource value) const { ClipDeflickerAnalysis copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }
    ClipDeflickerAnalysis withRangeStartMs(double value) const { ClipDeflickerAnalysis copy = *this; copy.rangeStartMs = std::move(value); copy.setOmitted(Field::RangeStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("rangeStartMs")); return copy; }
    ClipDeflickerAnalysis withRangeEndMs(double value) const { ClipDeflickerAnalysis copy = *this; copy.rangeEndMs = std::move(value); copy.setOmitted(Field::RangeEndMs, false); dropExtrasKey(copy.extras, QStringLiteral("rangeEndMs")); return copy; }
    ClipDeflickerAnalysis withWindowMs(double value) const { ClipDeflickerAnalysis copy = *this; copy.windowMs = std::move(value); copy.setOmitted(Field::WindowMs, false); dropExtrasKey(copy.extras, QStringLiteral("windowMs")); return copy; }
    ClipDeflickerAnalysis withMaxCorrection(double value) const { ClipDeflickerAnalysis copy = *this; copy.maxCorrection = std::move(value); copy.setOmitted(Field::MaxCorrection, false); dropExtrasKey(copy.extras, QStringLiteral("maxCorrection")); return copy; }
    ClipDeflickerAnalysis withFrameRate(double value) const { ClipDeflickerAnalysis copy = *this; copy.frameRate = std::move(value); copy.setOmitted(Field::FrameRate, false); dropExtrasKey(copy.extras, QStringLiteral("frameRate")); return copy; }
    ClipDeflickerAnalysis withSamples(List<ClipDeflickerAnalysisSamplesItem> value) const { ClipDeflickerAnalysis copy = *this; copy.samples = std::move(value); copy.setOmitted(Field::Samples, false); dropExtrasKey(copy.extras, QStringLiteral("samples")); return copy; }

    static ClipDeflickerAnalysis fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t versionOr(int64_t fallback_ = 0) const { return has(Field::Version) ? int64_t(version) : static_cast<int64_t>(extras.value(QLatin1StringView("version")).toInteger(fallback_)); }
    double rangeStartMsOr(double fallback_ = 0) const { return has(Field::RangeStartMs) ? double(rangeStartMs) : extras.value(QLatin1StringView("rangeStartMs")).toDouble(fallback_); }
    double rangeEndMsOr(double fallback_ = 0) const { return has(Field::RangeEndMs) ? double(rangeEndMs) : extras.value(QLatin1StringView("rangeEndMs")).toDouble(fallback_); }
    double windowMsOr(double fallback_ = 0) const { return has(Field::WindowMs) ? double(windowMs) : extras.value(QLatin1StringView("windowMs")).toDouble(fallback_); }
    double maxCorrectionOr(double fallback_ = 0) const { return has(Field::MaxCorrection) ? double(maxCorrection) : extras.value(QLatin1StringView("maxCorrection")).toDouble(fallback_); }
    double frameRateOr(double fallback_ = 0) const { return has(Field::FrameRate) ? double(frameRate) : extras.value(QLatin1StringView("frameRate")).toDouble(fallback_); }
};

struct ClipDeflickerEffect {
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<double> windowMs{};
    std::optional<double> maxCorrection{};
    std::optional<Box<ClipDeflickerAnalysis>> analysis{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDeflickerEffect&) const = default;
    ClipDeflickerEffect withId(QString value) const { ClipDeflickerEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipDeflickerEffect withType(QString value) const { ClipDeflickerEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipDeflickerEffect withEnabled(bool value) const { ClipDeflickerEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipDeflickerEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double strengthOr(double fallback_ = 0) const { return strength.has_value() ? double(*strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    double windowMsOr(double fallback_ = 0) const { return windowMs.has_value() ? double(*windowMs) : extras.value(QLatin1StringView("windowMs")).toDouble(fallback_); }
    double maxCorrectionOr(double fallback_ = 0) const { return maxCorrection.has_value() ? double(*maxCorrection) : extras.value(QLatin1StringView("maxCorrection")).toDouble(fallback_); }
};

struct ClipDebandEffect {
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<int64_t> range{};
    std::optional<double> threshold{};
    std::optional<double> dither{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDebandEffect&) const = default;
    ClipDebandEffect withId(QString value) const { ClipDebandEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipDebandEffect withType(QString value) const { ClipDebandEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipDebandEffect withEnabled(bool value) const { ClipDebandEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipDebandEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double strengthOr(double fallback_ = 0) const { return strength.has_value() ? double(*strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    int64_t rangeOr(int64_t fallback_ = 0) const { return range.has_value() ? int64_t(*range) : static_cast<int64_t>(extras.value(QLatin1StringView("range")).toInteger(fallback_)); }
    double thresholdOr(double fallback_ = 0) const { return threshold.has_value() ? double(*threshold) : extras.value(QLatin1StringView("threshold")).toDouble(fallback_); }
    double ditherOr(double fallback_ = 0) const { return dither.has_value() ? double(*dither) : extras.value(QLatin1StringView("dither")).toDouble(fallback_); }
};

struct EffectMaskVertex {
    double x{};
    double y{};
    std::optional<double> inX{};
    std::optional<double> inY{};
    std::optional<double> outX{};
    std::optional<double> outY{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const EffectMaskVertex&) const = default;
    EffectMaskVertex withX(double value) const { EffectMaskVertex copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    EffectMaskVertex withY(double value) const { EffectMaskVertex copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static EffectMaskVertex fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double inXOr(double fallback_ = 0) const { return inX.has_value() ? double(*inX) : extras.value(QLatin1StringView("inX")).toDouble(fallback_); }
    double inYOr(double fallback_ = 0) const { return inY.has_value() ? double(*inY) : extras.value(QLatin1StringView("inY")).toDouble(fallback_); }
    double outXOr(double fallback_ = 0) const { return outX.has_value() ? double(*outX) : extras.value(QLatin1StringView("outX")).toDouble(fallback_); }
    double outYOr(double fallback_ = 0) const { return outY.has_value() ? double(*outY) : extras.value(QLatin1StringView("outY")).toDouble(fallback_); }
};

struct EffectMask {
    QString id{};
    QString shape{};
    List<EffectMaskVertex> vertices{};
    std::optional<double> feather{};
    std::optional<double> opacity{};
    std::optional<double> expansion{};
    std::optional<bool> inverted{};
    std::optional<EffectMaskMode> mode{};
    std::optional<bool> enabled{};
    std::optional<QString> name{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Shape = 1, Vertices = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const EffectMask&) const = default;
    EffectMask withId(QString value) const { EffectMask copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    EffectMask withShape(QString value) const { EffectMask copy = *this; copy.shape = std::move(value); copy.setOmitted(Field::Shape, false); dropExtrasKey(copy.extras, QStringLiteral("shape")); return copy; }
    EffectMask withVertices(List<EffectMaskVertex> value) const { EffectMask copy = *this; copy.vertices = std::move(value); copy.setOmitted(Field::Vertices, false); dropExtrasKey(copy.extras, QStringLiteral("vertices")); return copy; }

    static EffectMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString shapeOr(const QString& fallback_ = {}) const { return has(Field::Shape) ? QString(shape) : extras.value(QLatin1StringView("shape")).toString(fallback_); }
    double featherOr(double fallback_ = 0) const { return feather.has_value() ? double(*feather) : extras.value(QLatin1StringView("feather")).toDouble(fallback_); }
    double opacityOr(double fallback_ = 0) const { return opacity.has_value() ? double(*opacity) : extras.value(QLatin1StringView("opacity")).toDouble(fallback_); }
    double expansionOr(double fallback_ = 0) const { return expansion.has_value() ? double(*expansion) : extras.value(QLatin1StringView("expansion")).toDouble(fallback_); }
    bool invertedOr(bool fallback_ = false) const { return inverted.has_value() ? bool(*inverted) : extras.value(QLatin1StringView("inverted")).toBool(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return mode.has_value() ? QString(toJsonString(*mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return enabled.has_value() ? bool(*enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return name.has_value() ? QString(*name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
};

struct ClipSecondaryColorEffectHueCurveItem {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipSecondaryColorEffectHueCurveItem&) const = default;
    ClipSecondaryColorEffectHueCurveItem withX(double value) const { ClipSecondaryColorEffectHueCurveItem copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ClipSecondaryColorEffectHueCurveItem withY(double value) const { ClipSecondaryColorEffectHueCurveItem copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ClipSecondaryColorEffectHueCurveItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipSecondaryColorEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> hueCenter{};
    std::optional<double> hueWidth{};
    std::optional<double> hueSoftness{};
    std::optional<double> rangeSoftness{};
    std::optional<double> saturationMin{};
    std::optional<double> saturationMax{};
    std::optional<double> lightnessMin{};
    std::optional<double> lightnessMax{};
    std::optional<double> hueShift{};
    std::optional<double> saturation{};
    std::optional<double> lightness{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> hueCurve{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> saturationCurve{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipSecondaryColorEffect&) const = default;
    ClipSecondaryColorEffect withId(QString value) const { ClipSecondaryColorEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipSecondaryColorEffect withType(QString value) const { ClipSecondaryColorEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipSecondaryColorEffect withEnabled(bool value) const { ClipSecondaryColorEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipSecondaryColorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double hueCenterOr(double fallback_ = 0) const { return hueCenter.has_value() ? double(*hueCenter) : extras.value(QLatin1StringView("hueCenter")).toDouble(fallback_); }
    double hueWidthOr(double fallback_ = 0) const { return hueWidth.has_value() ? double(*hueWidth) : extras.value(QLatin1StringView("hueWidth")).toDouble(fallback_); }
    double hueSoftnessOr(double fallback_ = 0) const { return hueSoftness.has_value() ? double(*hueSoftness) : extras.value(QLatin1StringView("hueSoftness")).toDouble(fallback_); }
    double rangeSoftnessOr(double fallback_ = 0) const { return rangeSoftness.has_value() ? double(*rangeSoftness) : extras.value(QLatin1StringView("rangeSoftness")).toDouble(fallback_); }
    double saturationMinOr(double fallback_ = 0) const { return saturationMin.has_value() ? double(*saturationMin) : extras.value(QLatin1StringView("saturationMin")).toDouble(fallback_); }
    double saturationMaxOr(double fallback_ = 0) const { return saturationMax.has_value() ? double(*saturationMax) : extras.value(QLatin1StringView("saturationMax")).toDouble(fallback_); }
    double lightnessMinOr(double fallback_ = 0) const { return lightnessMin.has_value() ? double(*lightnessMin) : extras.value(QLatin1StringView("lightnessMin")).toDouble(fallback_); }
    double lightnessMaxOr(double fallback_ = 0) const { return lightnessMax.has_value() ? double(*lightnessMax) : extras.value(QLatin1StringView("lightnessMax")).toDouble(fallback_); }
    double hueShiftOr(double fallback_ = 0) const { return hueShift.has_value() ? double(*hueShift) : extras.value(QLatin1StringView("hueShift")).toDouble(fallback_); }
    double saturationOr(double fallback_ = 0) const { return saturation.has_value() ? double(*saturation) : extras.value(QLatin1StringView("saturation")).toDouble(fallback_); }
    double lightnessOr(double fallback_ = 0) const { return lightness.has_value() ? double(*lightness) : extras.value(QLatin1StringView("lightness")).toDouble(fallback_); }
};

struct ClipExposureEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    std::optional<double> blacks{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipExposureEffect&) const = default;
    ClipExposureEffect withId(QString value) const { ClipExposureEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipExposureEffect withType(QString value) const { ClipExposureEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipExposureEffect withEnabled(bool value) const { ClipExposureEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipExposureEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double exposureOr(double fallback_ = 0) const { return exposure.has_value() ? double(*exposure) : extras.value(QLatin1StringView("exposure")).toDouble(fallback_); }
    double rolloffOr(double fallback_ = 0) const { return rolloff.has_value() ? double(*rolloff) : extras.value(QLatin1StringView("rolloff")).toDouble(fallback_); }
    double whitesOr(double fallback_ = 0) const { return whites.has_value() ? double(*whites) : extras.value(QLatin1StringView("whites")).toDouble(fallback_); }
    double blacksOr(double fallback_ = 0) const { return blacks.has_value() ? double(*blacks) : extras.value(QLatin1StringView("blacks")).toDouble(fallback_); }
};

struct ClipHueSatCurvesEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> hueVsSat{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> hueVsHue{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> hueVsLuma{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> lumaVsSat{};
    std::optional<List<ClipSecondaryColorEffectHueCurveItem>> satVsSat{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipHueSatCurvesEffect&) const = default;
    ClipHueSatCurvesEffect withId(QString value) const { ClipHueSatCurvesEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipHueSatCurvesEffect withType(QString value) const { ClipHueSatCurvesEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipHueSatCurvesEffect withEnabled(bool value) const { ClipHueSatCurvesEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipHueSatCurvesEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
};

struct ClipColorEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> brightness{};
    std::optional<double> contrast{};
    std::optional<double> saturation{};
    std::optional<double> hue{};
    std::optional<double> temperature{};
    std::optional<double> tint{};
    std::optional<double> shadows{};
    std::optional<double> highlights{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipColorEffect&) const = default;
    ClipColorEffect withId(QString value) const { ClipColorEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipColorEffect withType(QString value) const { ClipColorEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipColorEffect withEnabled(bool value) const { ClipColorEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipColorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double brightnessOr(double fallback_ = 0) const { return brightness.has_value() ? double(*brightness) : extras.value(QLatin1StringView("brightness")).toDouble(fallback_); }
    double contrastOr(double fallback_ = 0) const { return contrast.has_value() ? double(*contrast) : extras.value(QLatin1StringView("contrast")).toDouble(fallback_); }
    double saturationOr(double fallback_ = 0) const { return saturation.has_value() ? double(*saturation) : extras.value(QLatin1StringView("saturation")).toDouble(fallback_); }
    double hueOr(double fallback_ = 0) const { return hue.has_value() ? double(*hue) : extras.value(QLatin1StringView("hue")).toDouble(fallback_); }
    double temperatureOr(double fallback_ = 0) const { return temperature.has_value() ? double(*temperature) : extras.value(QLatin1StringView("temperature")).toDouble(fallback_); }
    double tintOr(double fallback_ = 0) const { return tint.has_value() ? double(*tint) : extras.value(QLatin1StringView("tint")).toDouble(fallback_); }
    double shadowsOr(double fallback_ = 0) const { return shadows.has_value() ? double(*shadows) : extras.value(QLatin1StringView("shadows")).toDouble(fallback_); }
    double highlightsOr(double fallback_ = 0) const { return highlights.has_value() ? double(*highlights) : extras.value(QLatin1StringView("highlights")).toDouble(fallback_); }
};

struct ClipBlurEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    std::optional<double> sigma{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Radius = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipBlurEffect&) const = default;
    ClipBlurEffect withId(QString value) const { ClipBlurEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipBlurEffect withType(QString value) const { ClipBlurEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipBlurEffect withEnabled(bool value) const { ClipBlurEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipBlurEffect withRadius(double value) const { ClipBlurEffect copy = *this; copy.radius = std::move(value); copy.setOmitted(Field::Radius, false); dropExtrasKey(copy.extras, QStringLiteral("radius")); return copy; }

    static ClipBlurEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double radiusOr(double fallback_ = 0) const { return has(Field::Radius) ? double(radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
    double sigmaOr(double fallback_ = 0) const { return sigma.has_value() ? double(*sigma) : extras.value(QLatin1StringView("sigma")).toDouble(fallback_); }
};

struct ClipPixelateEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double cellSize{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, CellSize = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipPixelateEffect&) const = default;
    ClipPixelateEffect withId(QString value) const { ClipPixelateEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipPixelateEffect withType(QString value) const { ClipPixelateEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipPixelateEffect withEnabled(bool value) const { ClipPixelateEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipPixelateEffect withCellSize(double value) const { ClipPixelateEffect copy = *this; copy.cellSize = std::move(value); copy.setOmitted(Field::CellSize, false); dropExtrasKey(copy.extras, QStringLiteral("cellSize")); return copy; }

    static ClipPixelateEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double cellSizeOr(double fallback_ = 0) const { return has(Field::CellSize) ? double(cellSize) : extras.value(QLatin1StringView("cellSize")).toDouble(fallback_); }
};

struct ClipPosterizeEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double levels{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Levels = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipPosterizeEffect&) const = default;
    ClipPosterizeEffect withId(QString value) const { ClipPosterizeEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipPosterizeEffect withType(QString value) const { ClipPosterizeEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipPosterizeEffect withEnabled(bool value) const { ClipPosterizeEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipPosterizeEffect withLevels(double value) const { ClipPosterizeEffect copy = *this; copy.levels = std::move(value); copy.setOmitted(Field::Levels, false); dropExtrasKey(copy.extras, QStringLiteral("levels")); return copy; }

    static ClipPosterizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double levelsOr(double fallback_ = 0) const { return has(Field::Levels) ? double(levels) : extras.value(QLatin1StringView("levels")).toDouble(fallback_); }
};

struct ClipDirectionalBlurEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    double angle{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Radius = 3, Angle = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDirectionalBlurEffect&) const = default;
    ClipDirectionalBlurEffect withId(QString value) const { ClipDirectionalBlurEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipDirectionalBlurEffect withType(QString value) const { ClipDirectionalBlurEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipDirectionalBlurEffect withEnabled(bool value) const { ClipDirectionalBlurEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipDirectionalBlurEffect withRadius(double value) const { ClipDirectionalBlurEffect copy = *this; copy.radius = std::move(value); copy.setOmitted(Field::Radius, false); dropExtrasKey(copy.extras, QStringLiteral("radius")); return copy; }
    ClipDirectionalBlurEffect withAngle(double value) const { ClipDirectionalBlurEffect copy = *this; copy.angle = std::move(value); copy.setOmitted(Field::Angle, false); dropExtrasKey(copy.extras, QStringLiteral("angle")); return copy; }

    static ClipDirectionalBlurEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double radiusOr(double fallback_ = 0) const { return has(Field::Radius) ? double(radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
    double angleOr(double fallback_ = 0) const { return has(Field::Angle) ? double(angle) : extras.value(QLatin1StringView("angle")).toDouble(fallback_); }
};

struct ClipLensDistortionEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Amount = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipLensDistortionEffect&) const = default;
    ClipLensDistortionEffect withId(QString value) const { ClipLensDistortionEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipLensDistortionEffect withType(QString value) const { ClipLensDistortionEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipLensDistortionEffect withEnabled(bool value) const { ClipLensDistortionEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipLensDistortionEffect withAmount(double value) const { ClipLensDistortionEffect copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }

    static ClipLensDistortionEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
};

struct ClipStylizeEffect {
    QString id{};
    QString type{};
    bool enabled{};
    ClipStylizeEffectMode mode{};
    double amount{};
    std::optional<double> scale{};
    std::optional<double> angle{};
    std::optional<double> time{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::optional<QString> color{};
    std::optional<double> softness{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Mode = 3, Amount = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipStylizeEffect&) const = default;
    ClipStylizeEffect withId(QString value) const { ClipStylizeEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipStylizeEffect withType(QString value) const { ClipStylizeEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipStylizeEffect withEnabled(bool value) const { ClipStylizeEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipStylizeEffect withMode(ClipStylizeEffectMode value) const { ClipStylizeEffect copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }
    ClipStylizeEffect withAmount(double value) const { ClipStylizeEffect copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }

    static ClipStylizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    double scaleOr(double fallback_ = 0) const { return scale.has_value() ? double(*scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
    double angleOr(double fallback_ = 0) const { return angle.has_value() ? double(*angle) : extras.value(QLatin1StringView("angle")).toDouble(fallback_); }
    double timeOr(double fallback_ = 0) const { return time.has_value() ? double(*time) : extras.value(QLatin1StringView("time")).toDouble(fallback_); }
    bool animateOr(bool fallback_ = false) const { return animate.has_value() ? bool(*animate) : extras.value(QLatin1StringView("animate")).toBool(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return color.has_value() ? QString(*color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double softnessOr(double fallback_ = 0) const { return softness.has_value() ? double(*softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
};

struct ClipGeneratorEffect {
    QString id{};
    QString type{};
    bool enabled{};
    ClipGeneratorEffectMode mode{};
    std::optional<double> amount{};
    std::optional<double> scale{};
    std::optional<double> angle{};
    std::optional<double> time{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::optional<QString> colorA{};
    std::optional<QString> colorB{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Mode = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipGeneratorEffect&) const = default;
    ClipGeneratorEffect withId(QString value) const { ClipGeneratorEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipGeneratorEffect withType(QString value) const { ClipGeneratorEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipGeneratorEffect withEnabled(bool value) const { ClipGeneratorEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipGeneratorEffect withMode(ClipGeneratorEffectMode value) const { ClipGeneratorEffect copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }

    static ClipGeneratorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    double amountOr(double fallback_ = 0) const { return amount.has_value() ? double(*amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    double scaleOr(double fallback_ = 0) const { return scale.has_value() ? double(*scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
    double angleOr(double fallback_ = 0) const { return angle.has_value() ? double(*angle) : extras.value(QLatin1StringView("angle")).toDouble(fallback_); }
    double timeOr(double fallback_ = 0) const { return time.has_value() ? double(*time) : extras.value(QLatin1StringView("time")).toDouble(fallback_); }
    bool animateOr(bool fallback_ = false) const { return animate.has_value() ? bool(*animate) : extras.value(QLatin1StringView("animate")).toBool(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
    QString colorAOr(const QString& fallback_ = {}) const { return colorA.has_value() ? QString(*colorA) : extras.value(QLatin1StringView("colorA")).toString(fallback_); }
    QString colorBOr(const QString& fallback_ = {}) const { return colorB.has_value() ? QString(*colorB) : extras.value(QLatin1StringView("colorB")).toString(fallback_); }
};

struct ClipLutEffect {
    QString id{};
    QString type{};
    bool enabled{};
    QString cube{};
    std::optional<double> intensity{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Cube = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipLutEffect&) const = default;
    ClipLutEffect withId(QString value) const { ClipLutEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipLutEffect withType(QString value) const { ClipLutEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipLutEffect withEnabled(bool value) const { ClipLutEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipLutEffect withCube(QString value) const { ClipLutEffect copy = *this; copy.cube = std::move(value); copy.setOmitted(Field::Cube, false); dropExtrasKey(copy.extras, QStringLiteral("cube")); return copy; }

    static ClipLutEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString cubeOr(const QString& fallback_ = {}) const { return has(Field::Cube) ? QString(cube) : extras.value(QLatin1StringView("cube")).toString(fallback_); }
    double intensityOr(double fallback_ = 0) const { return intensity.has_value() ? double(*intensity) : extras.value(QLatin1StringView("intensity")).toDouble(fallback_); }
};

struct ClipGlowEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    double intensity{};
    std::optional<QString> color{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Radius = 3, Intensity = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipGlowEffect&) const = default;
    ClipGlowEffect withId(QString value) const { ClipGlowEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipGlowEffect withType(QString value) const { ClipGlowEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipGlowEffect withEnabled(bool value) const { ClipGlowEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipGlowEffect withRadius(double value) const { ClipGlowEffect copy = *this; copy.radius = std::move(value); copy.setOmitted(Field::Radius, false); dropExtrasKey(copy.extras, QStringLiteral("radius")); return copy; }
    ClipGlowEffect withIntensity(double value) const { ClipGlowEffect copy = *this; copy.intensity = std::move(value); copy.setOmitted(Field::Intensity, false); dropExtrasKey(copy.extras, QStringLiteral("intensity")); return copy; }

    static ClipGlowEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double radiusOr(double fallback_ = 0) const { return has(Field::Radius) ? double(radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
    double intensityOr(double fallback_ = 0) const { return has(Field::Intensity) ? double(intensity) : extras.value(QLatin1StringView("intensity")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return color.has_value() ? QString(*color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
};

struct ClipDropShadowEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double offsetX{};
    double offsetY{};
    double blur{};
    QString color{};
    std::optional<double> opacity{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, OffsetX = 3, OffsetY = 4, Blur = 5, Color = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipDropShadowEffect&) const = default;
    ClipDropShadowEffect withId(QString value) const { ClipDropShadowEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipDropShadowEffect withType(QString value) const { ClipDropShadowEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipDropShadowEffect withEnabled(bool value) const { ClipDropShadowEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipDropShadowEffect withOffsetX(double value) const { ClipDropShadowEffect copy = *this; copy.offsetX = std::move(value); copy.setOmitted(Field::OffsetX, false); dropExtrasKey(copy.extras, QStringLiteral("offsetX")); return copy; }
    ClipDropShadowEffect withOffsetY(double value) const { ClipDropShadowEffect copy = *this; copy.offsetY = std::move(value); copy.setOmitted(Field::OffsetY, false); dropExtrasKey(copy.extras, QStringLiteral("offsetY")); return copy; }
    ClipDropShadowEffect withBlur(double value) const { ClipDropShadowEffect copy = *this; copy.blur = std::move(value); copy.setOmitted(Field::Blur, false); dropExtrasKey(copy.extras, QStringLiteral("blur")); return copy; }
    ClipDropShadowEffect withColor(QString value) const { ClipDropShadowEffect copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ClipDropShadowEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double offsetXOr(double fallback_ = 0) const { return has(Field::OffsetX) ? double(offsetX) : extras.value(QLatin1StringView("offsetX")).toDouble(fallback_); }
    double offsetYOr(double fallback_ = 0) const { return has(Field::OffsetY) ? double(offsetY) : extras.value(QLatin1StringView("offsetY")).toDouble(fallback_); }
    double blurOr(double fallback_ = 0) const { return has(Field::Blur) ? double(blur) : extras.value(QLatin1StringView("blur")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double opacityOr(double fallback_ = 0) const { return opacity.has_value() ? double(*opacity) : extras.value(QLatin1StringView("opacity")).toDouble(fallback_); }
};

struct ClipVignetteEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    double softness{};
    std::optional<double> radius{};
    std::optional<double> centerX{};
    std::optional<double> centerY{};
    std::optional<double> roundness{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Amount = 3, Softness = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipVignetteEffect&) const = default;
    ClipVignetteEffect withId(QString value) const { ClipVignetteEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipVignetteEffect withType(QString value) const { ClipVignetteEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipVignetteEffect withEnabled(bool value) const { ClipVignetteEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipVignetteEffect withAmount(double value) const { ClipVignetteEffect copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }
    ClipVignetteEffect withSoftness(double value) const { ClipVignetteEffect copy = *this; copy.softness = std::move(value); copy.setOmitted(Field::Softness, false); dropExtrasKey(copy.extras, QStringLiteral("softness")); return copy; }

    static ClipVignetteEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    double softnessOr(double fallback_ = 0) const { return has(Field::Softness) ? double(softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    double radiusOr(double fallback_ = 0) const { return radius.has_value() ? double(*radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
    double centerXOr(double fallback_ = 0) const { return centerX.has_value() ? double(*centerX) : extras.value(QLatin1StringView("centerX")).toDouble(fallback_); }
    double centerYOr(double fallback_ = 0) const { return centerY.has_value() ? double(*centerY) : extras.value(QLatin1StringView("centerY")).toDouble(fallback_); }
    double roundnessOr(double fallback_ = 0) const { return roundness.has_value() ? double(*roundness) : extras.value(QLatin1StringView("roundness")).toDouble(fallback_); }
};

struct ClipSharpenEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    std::optional<double> radius{};
    std::optional<double> threshold{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Amount = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipSharpenEffect&) const = default;
    ClipSharpenEffect withId(QString value) const { ClipSharpenEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipSharpenEffect withType(QString value) const { ClipSharpenEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipSharpenEffect withEnabled(bool value) const { ClipSharpenEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipSharpenEffect withAmount(double value) const { ClipSharpenEffect copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }

    static ClipSharpenEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    double radiusOr(double fallback_ = 0) const { return radius.has_value() ? double(*radius) : extras.value(QLatin1StringView("radius")).toDouble(fallback_); }
    double thresholdOr(double fallback_ = 0) const { return threshold.has_value() ? double(*threshold) : extras.value(QLatin1StringView("threshold")).toDouble(fallback_); }
};

struct ClipChromaKeyEffect {
    QString id{};
    QString type{};
    bool enabled{};
    QString color{};
    double tolerance{};
    double softness{};
    std::optional<double> spill{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Color = 3, Tolerance = 4, Softness = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipChromaKeyEffect&) const = default;
    ClipChromaKeyEffect withId(QString value) const { ClipChromaKeyEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipChromaKeyEffect withType(QString value) const { ClipChromaKeyEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipChromaKeyEffect withEnabled(bool value) const { ClipChromaKeyEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipChromaKeyEffect withColor(QString value) const { ClipChromaKeyEffect copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    ClipChromaKeyEffect withTolerance(double value) const { ClipChromaKeyEffect copy = *this; copy.tolerance = std::move(value); copy.setOmitted(Field::Tolerance, false); dropExtrasKey(copy.extras, QStringLiteral("tolerance")); return copy; }
    ClipChromaKeyEffect withSoftness(double value) const { ClipChromaKeyEffect copy = *this; copy.softness = std::move(value); copy.setOmitted(Field::Softness, false); dropExtrasKey(copy.extras, QStringLiteral("softness")); return copy; }

    static ClipChromaKeyEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double toleranceOr(double fallback_ = 0) const { return has(Field::Tolerance) ? double(tolerance) : extras.value(QLatin1StringView("tolerance")).toDouble(fallback_); }
    double softnessOr(double fallback_ = 0) const { return has(Field::Softness) ? double(softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    double spillOr(double fallback_ = 0) const { return spill.has_value() ? double(*spill) : extras.value(QLatin1StringView("spill")).toDouble(fallback_); }
};

struct CurvePoint {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CurvePoint&) const = default;
    CurvePoint withX(double value) const { CurvePoint copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    CurvePoint withY(double value) const { CurvePoint copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static CurvePoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct ClipCurvesEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    List<CurvePoint> master{};
    std::optional<List<CurvePoint>> r{};
    std::optional<List<CurvePoint>> g{};
    std::optional<List<CurvePoint>> b{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Master = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipCurvesEffect&) const = default;
    ClipCurvesEffect withId(QString value) const { ClipCurvesEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipCurvesEffect withType(QString value) const { ClipCurvesEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipCurvesEffect withEnabled(bool value) const { ClipCurvesEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipCurvesEffect withMaster(List<CurvePoint> value) const { ClipCurvesEffect copy = *this; copy.master = std::move(value); copy.setOmitted(Field::Master, false); dropExtrasKey(copy.extras, QStringLiteral("master")); return copy; }

    static ClipCurvesEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
};

struct ClipLevelsEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double inBlack{};
    double inWhite{};
    double gamma{};
    double outBlack{};
    double outWhite{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, InBlack = 3, InWhite = 4, Gamma = 5, OutBlack = 6, OutWhite = 7 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipLevelsEffect&) const = default;
    ClipLevelsEffect withId(QString value) const { ClipLevelsEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipLevelsEffect withType(QString value) const { ClipLevelsEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipLevelsEffect withEnabled(bool value) const { ClipLevelsEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipLevelsEffect withInBlack(double value) const { ClipLevelsEffect copy = *this; copy.inBlack = std::move(value); copy.setOmitted(Field::InBlack, false); dropExtrasKey(copy.extras, QStringLiteral("inBlack")); return copy; }
    ClipLevelsEffect withInWhite(double value) const { ClipLevelsEffect copy = *this; copy.inWhite = std::move(value); copy.setOmitted(Field::InWhite, false); dropExtrasKey(copy.extras, QStringLiteral("inWhite")); return copy; }
    ClipLevelsEffect withGamma(double value) const { ClipLevelsEffect copy = *this; copy.gamma = std::move(value); copy.setOmitted(Field::Gamma, false); dropExtrasKey(copy.extras, QStringLiteral("gamma")); return copy; }
    ClipLevelsEffect withOutBlack(double value) const { ClipLevelsEffect copy = *this; copy.outBlack = std::move(value); copy.setOmitted(Field::OutBlack, false); dropExtrasKey(copy.extras, QStringLiteral("outBlack")); return copy; }
    ClipLevelsEffect withOutWhite(double value) const { ClipLevelsEffect copy = *this; copy.outWhite = std::move(value); copy.setOmitted(Field::OutWhite, false); dropExtrasKey(copy.extras, QStringLiteral("outWhite")); return copy; }

    static ClipLevelsEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double inBlackOr(double fallback_ = 0) const { return has(Field::InBlack) ? double(inBlack) : extras.value(QLatin1StringView("inBlack")).toDouble(fallback_); }
    double inWhiteOr(double fallback_ = 0) const { return has(Field::InWhite) ? double(inWhite) : extras.value(QLatin1StringView("inWhite")).toDouble(fallback_); }
    double gammaOr(double fallback_ = 0) const { return has(Field::Gamma) ? double(gamma) : extras.value(QLatin1StringView("gamma")).toDouble(fallback_); }
    double outBlackOr(double fallback_ = 0) const { return has(Field::OutBlack) ? double(outBlack) : extras.value(QLatin1StringView("outBlack")).toDouble(fallback_); }
    double outWhiteOr(double fallback_ = 0) const { return has(Field::OutWhite) ? double(outWhite) : extras.value(QLatin1StringView("outWhite")).toDouble(fallback_); }
};

struct ClipLiftGammaGainEffect {
    std::optional<List<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::array<double, 3> lift{};
    std::array<double, 3> gamma{};
    std::array<double, 3> gain{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Lift = 3, Gamma = 4, Gain = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipLiftGammaGainEffect&) const = default;
    ClipLiftGammaGainEffect withId(QString value) const { ClipLiftGammaGainEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipLiftGammaGainEffect withType(QString value) const { ClipLiftGammaGainEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipLiftGammaGainEffect withEnabled(bool value) const { ClipLiftGammaGainEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipLiftGammaGainEffect withLift(std::array<double, 3> value) const { ClipLiftGammaGainEffect copy = *this; copy.lift = std::move(value); copy.setOmitted(Field::Lift, false); dropExtrasKey(copy.extras, QStringLiteral("lift")); return copy; }
    ClipLiftGammaGainEffect withGamma(std::array<double, 3> value) const { ClipLiftGammaGainEffect copy = *this; copy.gamma = std::move(value); copy.setOmitted(Field::Gamma, false); dropExtrasKey(copy.extras, QStringLiteral("gamma")); return copy; }
    ClipLiftGammaGainEffect withGain(std::array<double, 3> value) const { ClipLiftGammaGainEffect copy = *this; copy.gain = std::move(value); copy.setOmitted(Field::Gain, false); dropExtrasKey(copy.extras, QStringLiteral("gain")); return copy; }

    static ClipLiftGammaGainEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
};

struct ClipGrainEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    std::optional<double> size{};
    std::optional<double> colorAmount{};
    std::optional<double> roughness{};
    std::optional<double> softness{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2, Amount = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipGrainEffect&) const = default;
    ClipGrainEffect withId(QString value) const { ClipGrainEffect copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipGrainEffect withType(QString value) const { ClipGrainEffect copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipGrainEffect withEnabled(bool value) const { ClipGrainEffect copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }
    ClipGrainEffect withAmount(double value) const { ClipGrainEffect copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }

    static ClipGrainEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    double sizeOr(double fallback_ = 0) const { return size.has_value() ? double(*size) : extras.value(QLatin1StringView("size")).toDouble(fallback_); }
    double colorAmountOr(double fallback_ = 0) const { return colorAmount.has_value() ? double(*colorAmount) : extras.value(QLatin1StringView("colorAmount")).toDouble(fallback_); }
    double roughnessOr(double fallback_ = 0) const { return roughness.has_value() ? double(*roughness) : extras.value(QLatin1StringView("roughness")).toDouble(fallback_); }
    double softnessOr(double fallback_ = 0) const { return softness.has_value() ? double(*softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    bool animateOr(bool fallback_ = false) const { return animate.has_value() ? bool(*animate) : extras.value(QLatin1StringView("animate")).toBool(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
};

using ClipEffectOption0 = std::variant<ClipDenoiseEffect, ClipStabilizeEffect, ClipDeflickerEffect, ClipDebandEffect, ClipSecondaryColorEffect, ClipExposureEffect, ClipHueSatCurvesEffect, ClipColorEffect, ClipBlurEffect, ClipPixelateEffect, ClipPosterizeEffect, ClipDirectionalBlurEffect, ClipLensDistortionEffect, ClipStylizeEffect, ClipGeneratorEffect, ClipLutEffect, ClipGlowEffect, ClipDropShadowEffect, ClipVignetteEffect, ClipSharpenEffect, ClipChromaKeyEffect, ClipCurvesEffect, ClipLevelsEffect, ClipLiftGammaGainEffect, ClipGrainEffect, QJsonValue>;
ClipEffectOption0 fromJson_ClipEffectOption0(const QJsonValue& val);
QJsonValue toJson_ClipEffectOption0(const ClipEffectOption0& val);

struct ClipEffectOption1 {
    QString id{};
    QString type{};
    bool enabled{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1, Enabled = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipEffectOption1&) const = default;
    ClipEffectOption1 withId(QString value) const { ClipEffectOption1 copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipEffectOption1 withType(QString value) const { ClipEffectOption1 copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipEffectOption1 withEnabled(bool value) const { ClipEffectOption1 copy = *this; copy.enabled = std::move(value); copy.setOmitted(Field::Enabled, false); dropExtrasKey(copy.extras, QStringLiteral("enabled")); return copy; }

    static ClipEffectOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return has(Field::Enabled) ? bool(enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
};

using ClipEffect = std::variant<ClipEffectOption0, ClipEffectOption1, QJsonValue>;
ClipEffect fromJson_ClipEffect(const QJsonValue& val);
QJsonValue toJson_ClipEffect(const ClipEffect& val);

struct ClipTransitionOption0Crossfade {
    QString type{};
    double durationMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Crossfade&) const = default;
    ClipTransitionOption0Crossfade withType(QString value) const { ClipTransitionOption0Crossfade copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Crossfade withDurationMs(double value) const { ClipTransitionOption0Crossfade copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption0Crossfade fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0DipToColor {
    QString type{};
    double durationMs{};
    QString color{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1, Color = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0DipToColor&) const = default;
    ClipTransitionOption0DipToColor withType(QString value) const { ClipTransitionOption0DipToColor copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0DipToColor withDurationMs(double value) const { ClipTransitionOption0DipToColor copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ClipTransitionOption0DipToColor withColor(QString value) const { ClipTransitionOption0DipToColor copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ClipTransitionOption0DipToColor fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Wipe {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<double> softness{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1, Direction = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Wipe&) const = default;
    ClipTransitionOption0Wipe withType(QString value) const { ClipTransitionOption0Wipe copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Wipe withDurationMs(double value) const { ClipTransitionOption0Wipe copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ClipTransitionOption0Wipe withDirection(QString value) const { ClipTransitionOption0Wipe copy = *this; copy.direction = std::move(value); copy.setOmitted(Field::Direction, false); dropExtrasKey(copy.extras, QStringLiteral("direction")); return copy; }

    static ClipTransitionOption0Wipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return has(Field::Direction) ? QString(direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    double softnessOr(double fallback_ = 0) const { return softness.has_value() ? double(*softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Push {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1, Direction = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Push&) const = default;
    ClipTransitionOption0Push withType(QString value) const { ClipTransitionOption0Push copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Push withDurationMs(double value) const { ClipTransitionOption0Push copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ClipTransitionOption0Push withDirection(QString value) const { ClipTransitionOption0Push copy = *this; copy.direction = std::move(value); copy.setOmitted(Field::Direction, false); dropExtrasKey(copy.extras, QStringLiteral("direction")); return copy; }

    static ClipTransitionOption0Push fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return has(Field::Direction) ? QString(direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Slide {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1, Direction = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Slide&) const = default;
    ClipTransitionOption0Slide withType(QString value) const { ClipTransitionOption0Slide copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Slide withDurationMs(double value) const { ClipTransitionOption0Slide copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ClipTransitionOption0Slide withDirection(QString value) const { ClipTransitionOption0Slide copy = *this; copy.direction = std::move(value); copy.setOmitted(Field::Direction, false); dropExtrasKey(copy.extras, QStringLiteral("direction")); return copy; }

    static ClipTransitionOption0Slide fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return has(Field::Direction) ? QString(direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Zoom {
    QString type{};
    double durationMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Zoom&) const = default;
    ClipTransitionOption0Zoom withType(QString value) const { ClipTransitionOption0Zoom copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Zoom withDurationMs(double value) const { ClipTransitionOption0Zoom copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption0Zoom fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Whip {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<double> blur{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1, Direction = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Whip&) const = default;
    ClipTransitionOption0Whip withType(QString value) const { ClipTransitionOption0Whip copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Whip withDurationMs(double value) const { ClipTransitionOption0Whip copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ClipTransitionOption0Whip withDirection(QString value) const { ClipTransitionOption0Whip copy = *this; copy.direction = std::move(value); copy.setOmitted(Field::Direction, false); dropExtrasKey(copy.extras, QStringLiteral("direction")); return copy; }

    static ClipTransitionOption0Whip fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return has(Field::Direction) ? QString(direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    double blurOr(double fallback_ = 0) const { return blur.has_value() ? double(*blur) : extras.value(QLatin1StringView("blur")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0ZoomBlur {
    QString type{};
    double durationMs{};
    std::optional<double> blur{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0ZoomBlur&) const = default;
    ClipTransitionOption0ZoomBlur withType(QString value) const { ClipTransitionOption0ZoomBlur copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0ZoomBlur withDurationMs(double value) const { ClipTransitionOption0ZoomBlur copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption0ZoomBlur fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    double blurOr(double fallback_ = 0) const { return blur.has_value() ? double(*blur) : extras.value(QLatin1StringView("blur")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Glitch {
    QString type{};
    double durationMs{};
    std::optional<double> amount{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Glitch&) const = default;
    ClipTransitionOption0Glitch withType(QString value) const { ClipTransitionOption0Glitch copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Glitch withDurationMs(double value) const { ClipTransitionOption0Glitch copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption0Glitch fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    double amountOr(double fallback_ = 0) const { return amount.has_value() ? double(*amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0GradientWipe {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<double> softness{};
    std::optional<ClipTransitionOption0GradientWipeMap> map{};
    std::optional<double> scale{};
    std::optional<double> seed{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1, Direction = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0GradientWipe&) const = default;
    ClipTransitionOption0GradientWipe withType(QString value) const { ClipTransitionOption0GradientWipe copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0GradientWipe withDurationMs(double value) const { ClipTransitionOption0GradientWipe copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    ClipTransitionOption0GradientWipe withDirection(QString value) const { ClipTransitionOption0GradientWipe copy = *this; copy.direction = std::move(value); copy.setOmitted(Field::Direction, false); dropExtrasKey(copy.extras, QStringLiteral("direction")); return copy; }

    static ClipTransitionOption0GradientWipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return has(Field::Direction) ? QString(direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    double softnessOr(double fallback_ = 0) const { return softness.has_value() ? double(*softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    QString mapOr(const QString& fallback_ = {}) const { return map.has_value() ? QString(toJsonString(*map)) : extras.value(QLatin1StringView("map")).toString(fallback_); }
    double scaleOr(double fallback_ = 0) const { return scale.has_value() ? double(*scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0Iris {
    QString type{};
    double durationMs{};
    std::optional<double> softness{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0Iris&) const = default;
    ClipTransitionOption0Iris withType(QString value) const { ClipTransitionOption0Iris copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0Iris withDurationMs(double value) const { ClipTransitionOption0Iris copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption0Iris fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    double softnessOr(double fallback_ = 0) const { return softness.has_value() ? double(*softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTransitionOption0LightLeak {
    QString type{};
    double durationMs{};
    std::optional<QString> color{};
    std::optional<double> scale{};
    std::optional<double> seed{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption0LightLeak&) const = default;
    ClipTransitionOption0LightLeak withType(QString value) const { ClipTransitionOption0LightLeak copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption0LightLeak withDurationMs(double value) const { ClipTransitionOption0LightLeak copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption0LightLeak fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return color.has_value() ? QString(*color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double scaleOr(double fallback_ = 0) const { return scale.has_value() ? double(*scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

using ClipTransitionOption0 = std::variant<ClipTransitionOption0Crossfade, ClipTransitionOption0DipToColor, ClipTransitionOption0Wipe, ClipTransitionOption0Push, ClipTransitionOption0Slide, ClipTransitionOption0Zoom, ClipTransitionOption0Whip, ClipTransitionOption0ZoomBlur, ClipTransitionOption0Glitch, ClipTransitionOption0GradientWipe, ClipTransitionOption0Iris, ClipTransitionOption0LightLeak, QJsonValue>;
ClipTransitionOption0 fromJson_ClipTransitionOption0(const QJsonValue& val);
QJsonValue toJson_ClipTransitionOption0(const ClipTransitionOption0& val);

struct ClipTransitionOption1 {
    QString type{};
    double durationMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, DurationMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTransitionOption1&) const = default;
    ClipTransitionOption1 withType(QString value) const { ClipTransitionOption1 copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ClipTransitionOption1 withDurationMs(double value) const { ClipTransitionOption1 copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipTransitionOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

using ClipTransition = std::variant<ClipTransitionOption0, ClipTransitionOption1, QJsonValue>;
ClipTransition fromJson_ClipTransition(const QJsonValue& val);
QJsonValue toJson_ClipTransition(const ClipTransition& val);

struct ClipTextStyleStroke {
    QString color{};
    double widthPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Color = 0, WidthPx = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTextStyleStroke&) const = default;
    ClipTextStyleStroke withColor(QString value) const { ClipTextStyleStroke copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    ClipTextStyleStroke withWidthPx(double value) const { ClipTextStyleStroke copy = *this; copy.widthPx = std::move(value); copy.setOmitted(Field::WidthPx, false); dropExtrasKey(copy.extras, QStringLiteral("widthPx")); return copy; }

    static ClipTextStyleStroke fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double widthPxOr(double fallback_ = 0) const { return has(Field::WidthPx) ? double(widthPx) : extras.value(QLatin1StringView("widthPx")).toDouble(fallback_); }
};

struct ClipTextStyleShadow {
    QString color{};
    double blurPx{};
    double offsetX{};
    double offsetY{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Color = 0, BlurPx = 1, OffsetX = 2, OffsetY = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTextStyleShadow&) const = default;
    ClipTextStyleShadow withColor(QString value) const { ClipTextStyleShadow copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    ClipTextStyleShadow withBlurPx(double value) const { ClipTextStyleShadow copy = *this; copy.blurPx = std::move(value); copy.setOmitted(Field::BlurPx, false); dropExtrasKey(copy.extras, QStringLiteral("blurPx")); return copy; }
    ClipTextStyleShadow withOffsetX(double value) const { ClipTextStyleShadow copy = *this; copy.offsetX = std::move(value); copy.setOmitted(Field::OffsetX, false); dropExtrasKey(copy.extras, QStringLiteral("offsetX")); return copy; }
    ClipTextStyleShadow withOffsetY(double value) const { ClipTextStyleShadow copy = *this; copy.offsetY = std::move(value); copy.setOmitted(Field::OffsetY, false); dropExtrasKey(copy.extras, QStringLiteral("offsetY")); return copy; }

    static ClipTextStyleShadow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double blurPxOr(double fallback_ = 0) const { return has(Field::BlurPx) ? double(blurPx) : extras.value(QLatin1StringView("blurPx")).toDouble(fallback_); }
    double offsetXOr(double fallback_ = 0) const { return has(Field::OffsetX) ? double(offsetX) : extras.value(QLatin1StringView("offsetX")).toDouble(fallback_); }
    double offsetYOr(double fallback_ = 0) const { return has(Field::OffsetY) ? double(offsetY) : extras.value(QLatin1StringView("offsetY")).toDouble(fallback_); }
};

struct ClipTextStyleBackground {
    QString color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Color = 0, PaddingPx = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTextStyleBackground&) const = default;
    ClipTextStyleBackground withColor(QString value) const { ClipTextStyleBackground copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    ClipTextStyleBackground withPaddingPx(double value) const { ClipTextStyleBackground copy = *this; copy.paddingPx = std::move(value); copy.setOmitted(Field::PaddingPx, false); dropExtrasKey(copy.extras, QStringLiteral("paddingPx")); return copy; }

    static ClipTextStyleBackground fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double paddingPxOr(double fallback_ = 0) const { return has(Field::PaddingPx) ? double(paddingPx) : extras.value(QLatin1StringView("paddingPx")).toDouble(fallback_); }
    double radiusPxOr(double fallback_ = 0) const { return radiusPx.has_value() ? double(*radiusPx) : extras.value(QLatin1StringView("radiusPx")).toDouble(fallback_); }
};

struct ShapeFillSolid {
    QString type{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Color = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ShapeFillSolid&) const = default;
    ShapeFillSolid withType(QString value) const { ShapeFillSolid copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ShapeFillSolid withColor(QString value) const { ShapeFillSolid copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ShapeFillSolid fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
};

struct ShapeFillLinearStopsItem {
    double offset{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Offset = 0, Color = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ShapeFillLinearStopsItem&) const = default;
    ShapeFillLinearStopsItem withOffset(double value) const { ShapeFillLinearStopsItem copy = *this; copy.offset = std::move(value); copy.setOmitted(Field::Offset, false); dropExtrasKey(copy.extras, QStringLiteral("offset")); return copy; }
    ShapeFillLinearStopsItem withColor(QString value) const { ShapeFillLinearStopsItem copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ShapeFillLinearStopsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double offsetOr(double fallback_ = 0) const { return has(Field::Offset) ? double(offset) : extras.value(QLatin1StringView("offset")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
};

struct ShapeFillLinear {
    QString type{};
    double angle{};
    List<ShapeFillLinearStopsItem> stops{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Angle = 1, Stops = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ShapeFillLinear&) const = default;
    ShapeFillLinear withType(QString value) const { ShapeFillLinear copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ShapeFillLinear withAngle(double value) const { ShapeFillLinear copy = *this; copy.angle = std::move(value); copy.setOmitted(Field::Angle, false); dropExtrasKey(copy.extras, QStringLiteral("angle")); return copy; }
    ShapeFillLinear withStops(List<ShapeFillLinearStopsItem> value) const { ShapeFillLinear copy = *this; copy.stops = std::move(value); copy.setOmitted(Field::Stops, false); dropExtrasKey(copy.extras, QStringLiteral("stops")); return copy; }

    static ShapeFillLinear fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    double angleOr(double fallback_ = 0) const { return has(Field::Angle) ? double(angle) : extras.value(QLatin1StringView("angle")).toDouble(fallback_); }
};

struct ShapeFillRadialStopsItem {
    double offset{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Offset = 0, Color = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ShapeFillRadialStopsItem&) const = default;
    ShapeFillRadialStopsItem withOffset(double value) const { ShapeFillRadialStopsItem copy = *this; copy.offset = std::move(value); copy.setOmitted(Field::Offset, false); dropExtrasKey(copy.extras, QStringLiteral("offset")); return copy; }
    ShapeFillRadialStopsItem withColor(QString value) const { ShapeFillRadialStopsItem copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ShapeFillRadialStopsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double offsetOr(double fallback_ = 0) const { return has(Field::Offset) ? double(offset) : extras.value(QLatin1StringView("offset")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
};

struct ShapeFillRadial {
    QString type{};
    List<ShapeFillRadialStopsItem> stops{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Stops = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ShapeFillRadial&) const = default;
    ShapeFillRadial withType(QString value) const { ShapeFillRadial copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ShapeFillRadial withStops(List<ShapeFillRadialStopsItem> value) const { ShapeFillRadial copy = *this; copy.stops = std::move(value); copy.setOmitted(Field::Stops, false); dropExtrasKey(copy.extras, QStringLiteral("stops")); return copy; }

    static ShapeFillRadial fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
};

using ShapeFill = std::variant<ShapeFillSolid, ShapeFillLinear, ShapeFillRadial, QJsonValue>;
ShapeFill fromJson_ShapeFill(const QJsonValue& val);
QJsonValue toJson_ShapeFill(const ShapeFill& val);

struct ClipTextStyle {
    QString text{};
    std::optional<QString> path{};
    std::optional<QString> fontFamily{};
    double fontSizePx{};
    std::optional<double> fontWeight{};
    QString color{};
    std::optional<ClipTextStyleAlign> align{};
    std::optional<double> maxWidthFrac{};
    std::optional<QString> fontStyle{};
    std::optional<double> letterSpacingPx{};
    std::optional<double> lineHeight{};
    std::optional<QString> verticalAlign{};
    std::optional<bool> strikethrough{};
    std::optional<Box<ClipTextStyleStroke>> stroke{};
    std::optional<Box<ClipTextStyleShadow>> shadow{};
    std::optional<Box<ClipTextStyleBackground>> background{};
    std::optional<Box<ShapeFill>> fill{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Text = 0, FontSizePx = 1, Color = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTextStyle&) const = default;
    ClipTextStyle withText(QString value) const { ClipTextStyle copy = *this; copy.text = std::move(value); copy.setOmitted(Field::Text, false); dropExtrasKey(copy.extras, QStringLiteral("text")); return copy; }
    ClipTextStyle withFontSizePx(double value) const { ClipTextStyle copy = *this; copy.fontSizePx = std::move(value); copy.setOmitted(Field::FontSizePx, false); dropExtrasKey(copy.extras, QStringLiteral("fontSizePx")); return copy; }
    ClipTextStyle withColor(QString value) const { ClipTextStyle copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ClipTextStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString textOr(const QString& fallback_ = {}) const { return has(Field::Text) ? QString(text) : extras.value(QLatin1StringView("text")).toString(fallback_); }
    QString pathOr(const QString& fallback_ = {}) const { return path.has_value() ? QString(*path) : extras.value(QLatin1StringView("path")).toString(fallback_); }
    QString fontFamilyOr(const QString& fallback_ = {}) const { return fontFamily.has_value() ? QString(*fontFamily) : extras.value(QLatin1StringView("fontFamily")).toString(fallback_); }
    double fontSizePxOr(double fallback_ = 0) const { return has(Field::FontSizePx) ? double(fontSizePx) : extras.value(QLatin1StringView("fontSizePx")).toDouble(fallback_); }
    double fontWeightOr(double fallback_ = 0) const { return fontWeight.has_value() ? double(*fontWeight) : extras.value(QLatin1StringView("fontWeight")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    QString alignOr(const QString& fallback_ = {}) const { return align.has_value() ? QString(toJsonString(*align)) : extras.value(QLatin1StringView("align")).toString(fallback_); }
    double maxWidthFracOr(double fallback_ = 0) const { return maxWidthFrac.has_value() ? double(*maxWidthFrac) : extras.value(QLatin1StringView("maxWidthFrac")).toDouble(fallback_); }
    QString fontStyleOr(const QString& fallback_ = {}) const { return fontStyle.has_value() ? QString(*fontStyle) : extras.value(QLatin1StringView("fontStyle")).toString(fallback_); }
    double letterSpacingPxOr(double fallback_ = 0) const { return letterSpacingPx.has_value() ? double(*letterSpacingPx) : extras.value(QLatin1StringView("letterSpacingPx")).toDouble(fallback_); }
    double lineHeightOr(double fallback_ = 0) const { return lineHeight.has_value() ? double(*lineHeight) : extras.value(QLatin1StringView("lineHeight")).toDouble(fallback_); }
    QString verticalAlignOr(const QString& fallback_ = {}) const { return verticalAlign.has_value() ? QString(*verticalAlign) : extras.value(QLatin1StringView("verticalAlign")).toString(fallback_); }
    bool strikethroughOr(bool fallback_ = false) const { return strikethrough.has_value() ? bool(*strikethrough) : extras.value(QLatin1StringView("strikethrough")).toBool(fallback_); }
};

using ClipShapeStyleFill = std::variant<QString, ShapeFill, QJsonValue>;
ClipShapeStyleFill fromJson_ClipShapeStyleFill(const QJsonValue& val);
QJsonValue toJson_ClipShapeStyleFill(const ClipShapeStyleFill& val);

struct ClipShapeStyle {
    QString kind{};
    std::optional<Box<ClipShapeStyleFill>> fill{};
    std::optional<QString> stroke{};
    std::optional<double> strokeWidthPx{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> x2{};
    std::optional<double> y2{};
    std::optional<QString> d{};
    std::optional<double> sides{};
    std::optional<double> innerRadius{};
    std::optional<double> cornerRadius{};
    std::optional<Box<ShapeFill>> fillStyle{};
    std::optional<std::vector<double>> dash{};
    std::optional<QString> lineCap{};
    std::optional<QString> lineJoin{};
    std::optional<double> trimStart{};
    std::optional<double> trimEnd{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipShapeStyle&) const = default;
    ClipShapeStyle withKind(QString value) const { ClipShapeStyle copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static ClipShapeStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString strokeOr(const QString& fallback_ = {}) const { return stroke.has_value() ? QString(*stroke) : extras.value(QLatin1StringView("stroke")).toString(fallback_); }
    double strokeWidthPxOr(double fallback_ = 0) const { return strokeWidthPx.has_value() ? double(*strokeWidthPx) : extras.value(QLatin1StringView("strokeWidthPx")).toDouble(fallback_); }
    double xOr(double fallback_ = 0) const { return x.has_value() ? double(*x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return y.has_value() ? double(*y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double widthOr(double fallback_ = 0) const { return width.has_value() ? double(*width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return height.has_value() ? double(*height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double x2Or(double fallback_ = 0) const { return x2.has_value() ? double(*x2) : extras.value(QLatin1StringView("x2")).toDouble(fallback_); }
    double y2Or(double fallback_ = 0) const { return y2.has_value() ? double(*y2) : extras.value(QLatin1StringView("y2")).toDouble(fallback_); }
    QString dOr(const QString& fallback_ = {}) const { return d.has_value() ? QString(*d) : extras.value(QLatin1StringView("d")).toString(fallback_); }
    double sidesOr(double fallback_ = 0) const { return sides.has_value() ? double(*sides) : extras.value(QLatin1StringView("sides")).toDouble(fallback_); }
    double innerRadiusOr(double fallback_ = 0) const { return innerRadius.has_value() ? double(*innerRadius) : extras.value(QLatin1StringView("innerRadius")).toDouble(fallback_); }
    double cornerRadiusOr(double fallback_ = 0) const { return cornerRadius.has_value() ? double(*cornerRadius) : extras.value(QLatin1StringView("cornerRadius")).toDouble(fallback_); }
    QString lineCapOr(const QString& fallback_ = {}) const { return lineCap.has_value() ? QString(*lineCap) : extras.value(QLatin1StringView("lineCap")).toString(fallback_); }
    QString lineJoinOr(const QString& fallback_ = {}) const { return lineJoin.has_value() ? QString(*lineJoin) : extras.value(QLatin1StringView("lineJoin")).toString(fallback_); }
    double trimStartOr(double fallback_ = 0) const { return trimStart.has_value() ? double(*trimStart) : extras.value(QLatin1StringView("trimStart")).toDouble(fallback_); }
    double trimEndOr(double fallback_ = 0) const { return trimEnd.has_value() ? double(*trimEnd) : extras.value(QLatin1StringView("trimEnd")).toDouble(fallback_); }
};

struct ClipModel3DCamera {
    ClipModel3DCameraMode mode{};
    double azimuthDeg{};
    double elevationDeg{};
    double fovDeg{};
    double zoom{};
    std::optional<std::array<double, 3>> targetOffset{};
    std::optional<QString> sceneCameraName{};
    std::optional<std::array<double, 3>> position{};
    std::optional<std::array<double, 3>> target{};
    std::optional<double> rollDeg{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Mode = 0, AzimuthDeg = 1, ElevationDeg = 2, FovDeg = 3, Zoom = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DCamera&) const = default;
    ClipModel3DCamera withMode(ClipModel3DCameraMode value) const { ClipModel3DCamera copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }
    ClipModel3DCamera withAzimuthDeg(double value) const { ClipModel3DCamera copy = *this; copy.azimuthDeg = std::move(value); copy.setOmitted(Field::AzimuthDeg, false); dropExtrasKey(copy.extras, QStringLiteral("azimuthDeg")); return copy; }
    ClipModel3DCamera withElevationDeg(double value) const { ClipModel3DCamera copy = *this; copy.elevationDeg = std::move(value); copy.setOmitted(Field::ElevationDeg, false); dropExtrasKey(copy.extras, QStringLiteral("elevationDeg")); return copy; }
    ClipModel3DCamera withFovDeg(double value) const { ClipModel3DCamera copy = *this; copy.fovDeg = std::move(value); copy.setOmitted(Field::FovDeg, false); dropExtrasKey(copy.extras, QStringLiteral("fovDeg")); return copy; }
    ClipModel3DCamera withZoom(double value) const { ClipModel3DCamera copy = *this; copy.zoom = std::move(value); copy.setOmitted(Field::Zoom, false); dropExtrasKey(copy.extras, QStringLiteral("zoom")); return copy; }

    static ClipModel3DCamera fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    double azimuthDegOr(double fallback_ = 0) const { return has(Field::AzimuthDeg) ? double(azimuthDeg) : extras.value(QLatin1StringView("azimuthDeg")).toDouble(fallback_); }
    double elevationDegOr(double fallback_ = 0) const { return has(Field::ElevationDeg) ? double(elevationDeg) : extras.value(QLatin1StringView("elevationDeg")).toDouble(fallback_); }
    double fovDegOr(double fallback_ = 0) const { return has(Field::FovDeg) ? double(fovDeg) : extras.value(QLatin1StringView("fovDeg")).toDouble(fallback_); }
    double zoomOr(double fallback_ = 0) const { return has(Field::Zoom) ? double(zoom) : extras.value(QLatin1StringView("zoom")).toDouble(fallback_); }
    QString sceneCameraNameOr(const QString& fallback_ = {}) const { return sceneCameraName.has_value() ? QString(*sceneCameraName) : extras.value(QLatin1StringView("sceneCameraName")).toString(fallback_); }
    double rollDegOr(double fallback_ = 0) const { return rollDeg.has_value() ? double(*rollDeg) : extras.value(QLatin1StringView("rollDeg")).toDouble(fallback_); }
};

struct ClipModel3DAnimation {
    std::optional<QString> clipName{};
    bool loop{};
    double speed{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Loop = 0, Speed = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DAnimation&) const = default;
    ClipModel3DAnimation withLoop(bool value) const { ClipModel3DAnimation copy = *this; copy.loop = std::move(value); copy.setOmitted(Field::Loop, false); dropExtrasKey(copy.extras, QStringLiteral("loop")); return copy; }
    ClipModel3DAnimation withSpeed(double value) const { ClipModel3DAnimation copy = *this; copy.speed = std::move(value); copy.setOmitted(Field::Speed, false); dropExtrasKey(copy.extras, QStringLiteral("speed")); return copy; }

    static ClipModel3DAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString clipNameOr(const QString& fallback_ = {}) const { return clipName.has_value() ? QString(*clipName) : extras.value(QLatin1StringView("clipName")).toString(fallback_); }
    bool loopOr(bool fallback_ = false) const { return has(Field::Loop) ? bool(loop) : extras.value(QLatin1StringView("loop")).toBool(fallback_); }
    double speedOr(double fallback_ = 0) const { return has(Field::Speed) ? double(speed) : extras.value(QLatin1StringView("speed")).toDouble(fallback_); }
};

struct ClipModel3DStyleBackgroundTrue {
    bool transparent{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Transparent = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DStyleBackgroundTrue&) const = default;
    ClipModel3DStyleBackgroundTrue withTransparent(bool value) const { ClipModel3DStyleBackgroundTrue copy = *this; copy.transparent = std::move(value); copy.setOmitted(Field::Transparent, false); dropExtrasKey(copy.extras, QStringLiteral("transparent")); return copy; }

    static ClipModel3DStyleBackgroundTrue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    bool transparentOr(bool fallback_ = false) const { return has(Field::Transparent) ? bool(transparent) : extras.value(QLatin1StringView("transparent")).toBool(fallback_); }
};

struct ClipModel3DStyleBackgroundFalse {
    bool transparent{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Transparent = 0, Color = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DStyleBackgroundFalse&) const = default;
    ClipModel3DStyleBackgroundFalse withTransparent(bool value) const { ClipModel3DStyleBackgroundFalse copy = *this; copy.transparent = std::move(value); copy.setOmitted(Field::Transparent, false); dropExtrasKey(copy.extras, QStringLiteral("transparent")); return copy; }
    ClipModel3DStyleBackgroundFalse withColor(QString value) const { ClipModel3DStyleBackgroundFalse copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }

    static ClipModel3DStyleBackgroundFalse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    bool transparentOr(bool fallback_ = false) const { return has(Field::Transparent) ? bool(transparent) : extras.value(QLatin1StringView("transparent")).toBool(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
};

using ClipModel3DStyleBackground = std::variant<ClipModel3DStyleBackgroundTrue, ClipModel3DStyleBackgroundFalse, QJsonValue>;
ClipModel3DStyleBackground fromJson_ClipModel3DStyleBackground(const QJsonValue& val);
QJsonValue toJson_ClipModel3DStyleBackground(const ClipModel3DStyleBackground& val);

struct ClipModel3DStyleBake {
    QString assetId{};
    QString dependencyHash{};
    std::optional<QString> assetRevision{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, DependencyHash = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DStyleBake&) const = default;
    ClipModel3DStyleBake withAssetId(QString value) const { ClipModel3DStyleBake copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipModel3DStyleBake withDependencyHash(QString value) const { ClipModel3DStyleBake copy = *this; copy.dependencyHash = std::move(value); copy.setOmitted(Field::DependencyHash, false); dropExtrasKey(copy.extras, QStringLiteral("dependencyHash")); return copy; }

    static ClipModel3DStyleBake fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString dependencyHashOr(const QString& fallback_ = {}) const { return has(Field::DependencyHash) ? QString(dependencyHash) : extras.value(QLatin1StringView("dependencyHash")).toString(fallback_); }
    QString assetRevisionOr(const QString& fallback_ = {}) const { return assetRevision.has_value() ? QString(*assetRevision) : extras.value(QLatin1StringView("assetRevision")).toString(fallback_); }
};

struct ClipModel3DStyleReference {
    QString assetId{};
    QString dependencyHash{};
    ClipModel3DStyleReferencePass pass{};
    std::optional<QString> assetRevision{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, DependencyHash = 1, Pass = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DStyleReference&) const = default;
    ClipModel3DStyleReference withAssetId(QString value) const { ClipModel3DStyleReference copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipModel3DStyleReference withDependencyHash(QString value) const { ClipModel3DStyleReference copy = *this; copy.dependencyHash = std::move(value); copy.setOmitted(Field::DependencyHash, false); dropExtrasKey(copy.extras, QStringLiteral("dependencyHash")); return copy; }
    ClipModel3DStyleReference withPass(ClipModel3DStyleReferencePass value) const { ClipModel3DStyleReference copy = *this; copy.pass = std::move(value); copy.setOmitted(Field::Pass, false); dropExtrasKey(copy.extras, QStringLiteral("pass")); return copy; }

    static ClipModel3DStyleReference fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString dependencyHashOr(const QString& fallback_ = {}) const { return has(Field::DependencyHash) ? QString(dependencyHash) : extras.value(QLatin1StringView("dependencyHash")).toString(fallback_); }
    QString passOr(const QString& fallback_ = {}) const { return has(Field::Pass) ? QString(toJsonString(pass)) : extras.value(QLatin1StringView("pass")).toString(fallback_); }
    QString assetRevisionOr(const QString& fallback_ = {}) const { return assetRevision.has_value() ? QString(*assetRevision) : extras.value(QLatin1StringView("assetRevision")).toString(fallback_); }
};

struct ClipModel3DStyle {
    ClipModel3DCamera camera{};
    ClipModel3DAnimation animation{};
    ClipModel3DStyleLighting lighting{};
    double lightIntensity{};
    ClipModel3DStyleBackground background{};
    std::optional<Box<ClipModel3DStyleBake>> bake{};
    std::optional<Box<ClipModel3DStyleReference>> reference{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Camera = 0, Animation = 1, Lighting = 2, LightIntensity = 3, Background = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipModel3DStyle&) const = default;
    ClipModel3DStyle withCamera(ClipModel3DCamera value) const { ClipModel3DStyle copy = *this; copy.camera = std::move(value); copy.setOmitted(Field::Camera, false); dropExtrasKey(copy.extras, QStringLiteral("camera")); return copy; }
    ClipModel3DStyle withAnimation(ClipModel3DAnimation value) const { ClipModel3DStyle copy = *this; copy.animation = std::move(value); copy.setOmitted(Field::Animation, false); dropExtrasKey(copy.extras, QStringLiteral("animation")); return copy; }
    ClipModel3DStyle withLighting(ClipModel3DStyleLighting value) const { ClipModel3DStyle copy = *this; copy.lighting = std::move(value); copy.setOmitted(Field::Lighting, false); dropExtrasKey(copy.extras, QStringLiteral("lighting")); return copy; }
    ClipModel3DStyle withLightIntensity(double value) const { ClipModel3DStyle copy = *this; copy.lightIntensity = std::move(value); copy.setOmitted(Field::LightIntensity, false); dropExtrasKey(copy.extras, QStringLiteral("lightIntensity")); return copy; }
    ClipModel3DStyle withBackground(ClipModel3DStyleBackground value) const { ClipModel3DStyle copy = *this; copy.background = std::move(value); copy.setOmitted(Field::Background, false); dropExtrasKey(copy.extras, QStringLiteral("background")); return copy; }

    static ClipModel3DStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString lightingOr(const QString& fallback_ = {}) const { return has(Field::Lighting) ? QString(toJsonString(lighting)) : extras.value(QLatin1StringView("lighting")).toString(fallback_); }
    double lightIntensityOr(double fallback_ = 0) const { return has(Field::LightIntensity) ? double(lightIntensity) : extras.value(QLatin1StringView("lightIntensity")).toDouble(fallback_); }
};

struct CaptionStyleOutline {
    QString color{};
    double widthPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Color = 0, WidthPx = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CaptionStyleOutline&) const = default;
    CaptionStyleOutline withColor(QString value) const { CaptionStyleOutline copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    CaptionStyleOutline withWidthPx(double value) const { CaptionStyleOutline copy = *this; copy.widthPx = std::move(value); copy.setOmitted(Field::WidthPx, false); dropExtrasKey(copy.extras, QStringLiteral("widthPx")); return copy; }

    static CaptionStyleOutline fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double widthPxOr(double fallback_ = 0) const { return has(Field::WidthPx) ? double(widthPx) : extras.value(QLatin1StringView("widthPx")).toDouble(fallback_); }
};

struct CaptionStyleBackground {
    QString color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Color = 0, PaddingPx = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CaptionStyleBackground&) const = default;
    CaptionStyleBackground withColor(QString value) const { CaptionStyleBackground copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    CaptionStyleBackground withPaddingPx(double value) const { CaptionStyleBackground copy = *this; copy.paddingPx = std::move(value); copy.setOmitted(Field::PaddingPx, false); dropExtrasKey(copy.extras, QStringLiteral("paddingPx")); return copy; }

    static CaptionStyleBackground fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double paddingPxOr(double fallback_ = 0) const { return has(Field::PaddingPx) ? double(paddingPx) : extras.value(QLatin1StringView("paddingPx")).toDouble(fallback_); }
    double radiusPxOr(double fallback_ = 0) const { return radiusPx.has_value() ? double(*radiusPx) : extras.value(QLatin1StringView("radiusPx")).toDouble(fallback_); }
};

struct CaptionStyle {
    std::optional<QString> fontFamily{};
    std::optional<double> fontSizeFrac{};
    std::optional<QString> color{};
    std::optional<QString> activeColor{};
    std::optional<Box<CaptionStyleOutline>> outline{};
    std::optional<double> bottomMarginFrac{};
    std::optional<Box<CaptionStyleBackground>> background{};
    QJsonObject extras;

    bool operator==(const CaptionStyle&) const = default;

    static CaptionStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString fontFamilyOr(const QString& fallback_ = {}) const { return fontFamily.has_value() ? QString(*fontFamily) : extras.value(QLatin1StringView("fontFamily")).toString(fallback_); }
    double fontSizeFracOr(double fallback_ = 0) const { return fontSizeFrac.has_value() ? double(*fontSizeFrac) : extras.value(QLatin1StringView("fontSizeFrac")).toDouble(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return color.has_value() ? QString(*color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    QString activeColorOr(const QString& fallback_ = {}) const { return activeColor.has_value() ? QString(*activeColor) : extras.value(QLatin1StringView("activeColor")).toString(fallback_); }
    double bottomMarginFracOr(double fallback_ = 0) const { return bottomMarginFrac.has_value() ? double(*bottomMarginFrac) : extras.value(QLatin1StringView("bottomMarginFrac")).toDouble(fallback_); }
};

struct ClipCaption {
    List<CaptionWord> words{};
    std::optional<Box<CaptionStyle>> style{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Words = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipCaption&) const = default;
    ClipCaption withWords(List<CaptionWord> value) const { ClipCaption copy = *this; copy.words = std::move(value); copy.setOmitted(Field::Words, false); dropExtrasKey(copy.extras, QStringLiteral("words")); return copy; }

    static ClipCaption fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationBeat {
    int64_t index{};
    ClipAnimationBeatScope scope{};
    std::optional<double> offsetMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Index = 0, Scope = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationBeat&) const = default;
    ClipAnimationBeat withIndex(int64_t value) const { ClipAnimationBeat copy = *this; copy.index = std::move(value); copy.setOmitted(Field::Index, false); dropExtrasKey(copy.extras, QStringLiteral("index")); return copy; }
    ClipAnimationBeat withScope(ClipAnimationBeatScope value) const { ClipAnimationBeat copy = *this; copy.scope = std::move(value); copy.setOmitted(Field::Scope, false); dropExtrasKey(copy.extras, QStringLiteral("scope")); return copy; }

    static ClipAnimationBeat fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t indexOr(int64_t fallback_ = 0) const { return has(Field::Index) ? int64_t(index) : static_cast<int64_t>(extras.value(QLatin1StringView("index")).toInteger(fallback_)); }
    QString scopeOr(const QString& fallback_ = {}) const { return has(Field::Scope) ? QString(toJsonString(scope)) : extras.value(QLatin1StringView("scope")).toString(fallback_); }
    double offsetMsOr(double fallback_ = 0) const { return offsetMs.has_value() ? double(*offsetMs) : extras.value(QLatin1StringView("offsetMs")).toDouble(fallback_); }
};

using ClipAnimationParamsValue = std::variant<double, QString, bool, QJsonValue>;
ClipAnimationParamsValue fromJson_ClipAnimationParamsValue(const QJsonValue& val);
QJsonValue toJson_ClipAnimationParamsValue(const ClipAnimationParamsValue& val);

struct CustomClipAnimationMask {
    QString direction{};
    double softness{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Direction = 0, Softness = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CustomClipAnimationMask&) const = default;
    CustomClipAnimationMask withDirection(QString value) const { CustomClipAnimationMask copy = *this; copy.direction = std::move(value); copy.setOmitted(Field::Direction, false); dropExtrasKey(copy.extras, QStringLiteral("direction")); return copy; }
    CustomClipAnimationMask withSoftness(double value) const { CustomClipAnimationMask copy = *this; copy.softness = std::move(value); copy.setOmitted(Field::Softness, false); dropExtrasKey(copy.extras, QStringLiteral("softness")); return copy; }

    static CustomClipAnimationMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString directionOr(const QString& fallback_ = {}) const { return has(Field::Direction) ? QString(direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    double softnessOr(double fallback_ = 0) const { return has(Field::Softness) ? double(softness) : extras.value(QLatin1StringView("softness")).toDouble(fallback_); }
};

using CustomClipAnimationBakedFromSettingsValue = std::variant<double, QString, bool, QJsonValue>;
CustomClipAnimationBakedFromSettingsValue fromJson_CustomClipAnimationBakedFromSettingsValue(const QJsonValue& val);
QJsonValue toJson_CustomClipAnimationBakedFromSettingsValue(const CustomClipAnimationBakedFromSettingsValue& val);

struct CustomClipAnimationBakedFrom {
    QString kind{};
    std::optional<QString> clipId{};
    std::optional<QString> assetId{};
    std::optional<QJsonValue> settings{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CustomClipAnimationBakedFrom&) const = default;
    CustomClipAnimationBakedFrom withKind(QString value) const { CustomClipAnimationBakedFrom copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static CustomClipAnimationBakedFrom fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString clipIdOr(const QString& fallback_ = {}) const { return clipId.has_value() ? QString(*clipId) : extras.value(QLatin1StringView("clipId")).toString(fallback_); }
    QString assetIdOr(const QString& fallback_ = {}) const { return assetId.has_value() ? QString(*assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
};

struct CustomClipAnimation {
    std::optional<QString> scriptId{};
    std::optional<QString> code{};
    std::optional<QString> bakedAt{};
    std::optional<CustomClipAnimationTimeBase> timeBase{};
    List<AnimationPropertyCurve> curves{};
    std::optional<Box<CustomClipAnimationMask>> mask{};
    std::optional<Box<CustomClipAnimationBakedFrom>> bakedFrom{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Curves = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CustomClipAnimation&) const = default;
    CustomClipAnimation withCurves(List<AnimationPropertyCurve> value) const { CustomClipAnimation copy = *this; copy.curves = std::move(value); copy.setOmitted(Field::Curves, false); dropExtrasKey(copy.extras, QStringLiteral("curves")); return copy; }

    static CustomClipAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString scriptIdOr(const QString& fallback_ = {}) const { return scriptId.has_value() ? QString(*scriptId) : extras.value(QLatin1StringView("scriptId")).toString(fallback_); }
    QString codeOr(const QString& fallback_ = {}) const { return code.has_value() ? QString(*code) : extras.value(QLatin1StringView("code")).toString(fallback_); }
    QString bakedAtOr(const QString& fallback_ = {}) const { return bakedAt.has_value() ? QString(*bakedAt) : extras.value(QLatin1StringView("bakedAt")).toString(fallback_); }
    QString timeBaseOr(const QString& fallback_ = {}) const { return timeBase.has_value() ? QString(toJsonString(*timeBase)) : extras.value(QLatin1StringView("timeBase")).toString(fallback_); }
};

using ClipAnimationStyleTracksItemKeyframesItemValue = std::variant<double, QString, QJsonValue>;
ClipAnimationStyleTracksItemKeyframesItemValue fromJson_ClipAnimationStyleTracksItemKeyframesItemValue(const QJsonValue& val);
QJsonValue toJson_ClipAnimationStyleTracksItemKeyframesItemValue(const ClipAnimationStyleTracksItemKeyframesItemValue& val);

struct ClipAnimationStyleTracksItemKeyframesItem {
    double t{};
    ClipAnimationStyleTracksItemKeyframesItemValue value{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { T = 0, Value = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationStyleTracksItemKeyframesItem&) const = default;
    ClipAnimationStyleTracksItemKeyframesItem withT(double value) const { ClipAnimationStyleTracksItemKeyframesItem copy = *this; copy.t = std::move(value); copy.setOmitted(Field::T, false); dropExtrasKey(copy.extras, QStringLiteral("t")); return copy; }
    ClipAnimationStyleTracksItemKeyframesItem withValue(ClipAnimationStyleTracksItemKeyframesItemValue value) const { ClipAnimationStyleTracksItemKeyframesItem copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }

    static ClipAnimationStyleTracksItemKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double tOr(double fallback_ = 0) const { return has(Field::T) ? double(t) : extras.value(QLatin1StringView("t")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipAnimationStyleTracksItem {
    QString target{};
    List<ClipAnimationStyleTracksItemKeyframesItem> keyframes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Target = 0, Keyframes = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationStyleTracksItem&) const = default;
    ClipAnimationStyleTracksItem withTarget(QString value) const { ClipAnimationStyleTracksItem copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }
    ClipAnimationStyleTracksItem withKeyframes(List<ClipAnimationStyleTracksItemKeyframesItem> value) const { ClipAnimationStyleTracksItem copy = *this; copy.keyframes = std::move(value); copy.setOmitted(Field::Keyframes, false); dropExtrasKey(copy.extras, QStringLiteral("keyframes")); return copy; }

    static ClipAnimationStyleTracksItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString targetOr(const QString& fallback_ = {}) const { return has(Field::Target) ? QString(target) : extras.value(QLatin1StringView("target")).toString(fallback_); }
};

struct ClipAnimationTextAnimatorOption0 {
    QString kind{};
    double from{};
    double to{};
    std::optional<int64_t> decimals{};
    std::optional<int64_t> padTo{};
    std::optional<QString> groupSeparator{};
    std::optional<QString> prefix{};
    std::optional<QString> suffix{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, From = 1, To = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationTextAnimatorOption0&) const = default;
    ClipAnimationTextAnimatorOption0 withKind(QString value) const { ClipAnimationTextAnimatorOption0 copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ClipAnimationTextAnimatorOption0 withFrom(double value) const { ClipAnimationTextAnimatorOption0 copy = *this; copy.from = std::move(value); copy.setOmitted(Field::From, false); dropExtrasKey(copy.extras, QStringLiteral("from")); return copy; }
    ClipAnimationTextAnimatorOption0 withTo(double value) const { ClipAnimationTextAnimatorOption0 copy = *this; copy.to = std::move(value); copy.setOmitted(Field::To, false); dropExtrasKey(copy.extras, QStringLiteral("to")); return copy; }

    static ClipAnimationTextAnimatorOption0 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double fromOr(double fallback_ = 0) const { return has(Field::From) ? double(from) : extras.value(QLatin1StringView("from")).toDouble(fallback_); }
    double toOr(double fallback_ = 0) const { return has(Field::To) ? double(to) : extras.value(QLatin1StringView("to")).toDouble(fallback_); }
    int64_t decimalsOr(int64_t fallback_ = 0) const { return decimals.has_value() ? int64_t(*decimals) : static_cast<int64_t>(extras.value(QLatin1StringView("decimals")).toInteger(fallback_)); }
    int64_t padToOr(int64_t fallback_ = 0) const { return padTo.has_value() ? int64_t(*padTo) : static_cast<int64_t>(extras.value(QLatin1StringView("padTo")).toInteger(fallback_)); }
    QString groupSeparatorOr(const QString& fallback_ = {}) const { return groupSeparator.has_value() ? QString(*groupSeparator) : extras.value(QLatin1StringView("groupSeparator")).toString(fallback_); }
    QString prefixOr(const QString& fallback_ = {}) const { return prefix.has_value() ? QString(*prefix) : extras.value(QLatin1StringView("prefix")).toString(fallback_); }
    QString suffixOr(const QString& fallback_ = {}) const { return suffix.has_value() ? QString(*suffix) : extras.value(QLatin1StringView("suffix")).toString(fallback_); }
};

struct ClipAnimationTextAnimatorOption1 {
    QString kind{};
    std::optional<QString> charset{};
    std::optional<double> seed{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationTextAnimatorOption1&) const = default;
    ClipAnimationTextAnimatorOption1 withKind(QString value) const { ClipAnimationTextAnimatorOption1 copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static ClipAnimationTextAnimatorOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString charsetOr(const QString& fallback_ = {}) const { return charset.has_value() ? QString(*charset) : extras.value(QLatin1StringView("charset")).toString(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
};

using ClipAnimationTextAnimator = std::variant<ClipAnimationTextAnimatorOption0, ClipAnimationTextAnimatorOption1, QJsonValue>;
ClipAnimationTextAnimator fromJson_ClipAnimationTextAnimator(const QJsonValue& val);
QJsonValue toJson_ClipAnimationTextAnimator(const ClipAnimationTextAnimator& val);

struct ClipAnimationStagger {
    QString unit{};
    double offsetMs{};
    std::optional<ClipAnimationStaggerFrom> from{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Unit = 0, OffsetMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationStagger&) const = default;
    ClipAnimationStagger withUnit(QString value) const { ClipAnimationStagger copy = *this; copy.unit = std::move(value); copy.setOmitted(Field::Unit, false); dropExtrasKey(copy.extras, QStringLiteral("unit")); return copy; }
    ClipAnimationStagger withOffsetMs(double value) const { ClipAnimationStagger copy = *this; copy.offsetMs = std::move(value); copy.setOmitted(Field::OffsetMs, false); dropExtrasKey(copy.extras, QStringLiteral("offsetMs")); return copy; }

    static ClipAnimationStagger fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString unitOr(const QString& fallback_ = {}) const { return has(Field::Unit) ? QString(unit) : extras.value(QLatin1StringView("unit")).toString(fallback_); }
    double offsetMsOr(double fallback_ = 0) const { return has(Field::OffsetMs) ? double(offsetMs) : extras.value(QLatin1StringView("offsetMs")).toDouble(fallback_); }
    QString fromOr(const QString& fallback_ = {}) const { return from.has_value() ? QString(toJsonString(*from)) : extras.value(QLatin1StringView("from")).toString(fallback_); }
};

struct ClipAnimationCaret {
    QString color{};
    double widthPx{};
    double blinkPeriodMs{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Color = 0, WidthPx = 1, BlinkPeriodMs = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimationCaret&) const = default;
    ClipAnimationCaret withColor(QString value) const { ClipAnimationCaret copy = *this; copy.color = std::move(value); copy.setOmitted(Field::Color, false); dropExtrasKey(copy.extras, QStringLiteral("color")); return copy; }
    ClipAnimationCaret withWidthPx(double value) const { ClipAnimationCaret copy = *this; copy.widthPx = std::move(value); copy.setOmitted(Field::WidthPx, false); dropExtrasKey(copy.extras, QStringLiteral("widthPx")); return copy; }
    ClipAnimationCaret withBlinkPeriodMs(double value) const { ClipAnimationCaret copy = *this; copy.blinkPeriodMs = std::move(value); copy.setOmitted(Field::BlinkPeriodMs, false); dropExtrasKey(copy.extras, QStringLiteral("blinkPeriodMs")); return copy; }

    static ClipAnimationCaret fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString colorOr(const QString& fallback_ = {}) const { return has(Field::Color) ? QString(color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    double widthPxOr(double fallback_ = 0) const { return has(Field::WidthPx) ? double(widthPx) : extras.value(QLatin1StringView("widthPx")).toDouble(fallback_); }
    double blinkPeriodMsOr(double fallback_ = 0) const { return has(Field::BlinkPeriodMs) ? double(blinkPeriodMs) : extras.value(QLatin1StringView("blinkPeriodMs")).toDouble(fallback_); }
};

struct ClipAnimation {
    QString id{};
    ClipAnimationRole role{};
    QString preset{};
    double durationMs{};
    std::optional<double> delayMs{};
    std::optional<Box<ClipAnimationBeat>> beat{};
    std::optional<QString> easing{};
    std::optional<bool> enabled{};
    std::optional<QJsonValue> params{};
    std::optional<Box<CustomClipAnimation>> custom{};
    std::optional<List<ClipAnimationStyleTracksItem>> styleTracks{};
    std::optional<Box<ClipAnimationTextAnimator>> textAnimator{};
    std::optional<Box<ClipAnimationStagger>> stagger{};
    std::optional<Box<ClipAnimationCaret>> caret{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Role = 1, Preset = 2, DurationMs = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipAnimation&) const = default;
    ClipAnimation withId(QString value) const { ClipAnimation copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ClipAnimation withRole(ClipAnimationRole value) const { ClipAnimation copy = *this; copy.role = std::move(value); copy.setOmitted(Field::Role, false); dropExtrasKey(copy.extras, QStringLiteral("role")); return copy; }
    ClipAnimation withPreset(QString value) const { ClipAnimation copy = *this; copy.preset = std::move(value); copy.setOmitted(Field::Preset, false); dropExtrasKey(copy.extras, QStringLiteral("preset")); return copy; }
    ClipAnimation withDurationMs(double value) const { ClipAnimation copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }

    static ClipAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString roleOr(const QString& fallback_ = {}) const { return has(Field::Role) ? QString(toJsonString(role)) : extras.value(QLatin1StringView("role")).toString(fallback_); }
    QString presetOr(const QString& fallback_ = {}) const { return has(Field::Preset) ? QString(preset) : extras.value(QLatin1StringView("preset")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    double delayMsOr(double fallback_ = 0) const { return delayMs.has_value() ? double(*delayMs) : extras.value(QLatin1StringView("delayMs")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
    bool enabledOr(bool fallback_ = false) const { return enabled.has_value() ? bool(*enabled) : extras.value(QLatin1StringView("enabled")).toBool(fallback_); }
};

struct TimelineClipAnimationLinksItemOption0 {
    TimelineClipAnimationLinksItemOption0Target target{};
    QString sourceClipId{};
    TimelineClipAnimationLinksItemOption0Source source{};
    std::optional<double> timeOffsetMs{};
    std::optional<bool> loop{};
    std::optional<double> scale{};
    std::optional<double> offset{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Target = 0, SourceClipId = 1, Source = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipAnimationLinksItemOption0&) const = default;
    TimelineClipAnimationLinksItemOption0 withTarget(TimelineClipAnimationLinksItemOption0Target value) const { TimelineClipAnimationLinksItemOption0 copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }
    TimelineClipAnimationLinksItemOption0 withSourceClipId(QString value) const { TimelineClipAnimationLinksItemOption0 copy = *this; copy.sourceClipId = std::move(value); copy.setOmitted(Field::SourceClipId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceClipId")); return copy; }
    TimelineClipAnimationLinksItemOption0 withSource(TimelineClipAnimationLinksItemOption0Source value) const { TimelineClipAnimationLinksItemOption0 copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }

    static TimelineClipAnimationLinksItemOption0 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString targetOr(const QString& fallback_ = {}) const { return has(Field::Target) ? QString(toJsonString(target)) : extras.value(QLatin1StringView("target")).toString(fallback_); }
    QString sourceClipIdOr(const QString& fallback_ = {}) const { return has(Field::SourceClipId) ? QString(sourceClipId) : extras.value(QLatin1StringView("sourceClipId")).toString(fallback_); }
    QString sourceOr(const QString& fallback_ = {}) const { return has(Field::Source) ? QString(toJsonString(source)) : extras.value(QLatin1StringView("source")).toString(fallback_); }
    double timeOffsetMsOr(double fallback_ = 0) const { return timeOffsetMs.has_value() ? double(*timeOffsetMs) : extras.value(QLatin1StringView("timeOffsetMs")).toDouble(fallback_); }
    bool loopOr(bool fallback_ = false) const { return loop.has_value() ? bool(*loop) : extras.value(QLatin1StringView("loop")).toBool(fallback_); }
    double scaleOr(double fallback_ = 0) const { return scale.has_value() ? double(*scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
    double offsetOr(double fallback_ = 0) const { return offset.has_value() ? double(*offset) : extras.value(QLatin1StringView("offset")).toDouble(fallback_); }
};

struct TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem {
    double timeMs{};
    double value{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TimeMs = 0, Value = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem&) const = default;
    TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem withTimeMs(double value) const { TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem copy = *this; copy.timeMs = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeMs")); return copy; }
    TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem withValue(double value) const { TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }

    static TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double timeMsOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(timeMs) : extras.value(QLatin1StringView("timeMs")).toDouble(fallback_); }
    double valueOr(double fallback_ = 0) const { return has(Field::Value) ? double(value) : extras.value(QLatin1StringView("value")).toDouble(fallback_); }
};

struct TimelineClipAnimationLinksItemOption1 {
    TimelineClipAnimationLinksItemOption1Target target{};
    QString kind{};
    double amplitude{};
    std::optional<List<TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem>> amplitudeKeyframes{};
    double frequencyHz{};
    std::optional<double> seed{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Target = 0, Kind = 1, Amplitude = 2, FrequencyHz = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipAnimationLinksItemOption1&) const = default;
    TimelineClipAnimationLinksItemOption1 withTarget(TimelineClipAnimationLinksItemOption1Target value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }
    TimelineClipAnimationLinksItemOption1 withKind(QString value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    TimelineClipAnimationLinksItemOption1 withAmplitude(double value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.amplitude = std::move(value); copy.setOmitted(Field::Amplitude, false); dropExtrasKey(copy.extras, QStringLiteral("amplitude")); return copy; }
    TimelineClipAnimationLinksItemOption1 withFrequencyHz(double value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.frequencyHz = std::move(value); copy.setOmitted(Field::FrequencyHz, false); dropExtrasKey(copy.extras, QStringLiteral("frequencyHz")); return copy; }

    static TimelineClipAnimationLinksItemOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString targetOr(const QString& fallback_ = {}) const { return has(Field::Target) ? QString(toJsonString(target)) : extras.value(QLatin1StringView("target")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double amplitudeOr(double fallback_ = 0) const { return has(Field::Amplitude) ? double(amplitude) : extras.value(QLatin1StringView("amplitude")).toDouble(fallback_); }
    double frequencyHzOr(double fallback_ = 0) const { return has(Field::FrequencyHz) ? double(frequencyHz) : extras.value(QLatin1StringView("frequencyHz")).toDouble(fallback_); }
    double seedOr(double fallback_ = 0) const { return seed.has_value() ? double(*seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
};

using TimelineClipAnimationLinksItem = std::variant<TimelineClipAnimationLinksItemOption0, TimelineClipAnimationLinksItemOption1, QJsonValue>;
TimelineClipAnimationLinksItem fromJson_TimelineClipAnimationLinksItem(const QJsonValue& val);
QJsonValue toJson_TimelineClipAnimationLinksItem(const TimelineClipAnimationLinksItem& val);

struct ClipMask {
    QString kind{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> radiusPx{};
    std::optional<QString> d{};
    std::optional<double> featherPx{};
    std::optional<bool> invert{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipMask&) const = default;
    ClipMask withKind(QString value) const { ClipMask copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static ClipMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double xOr(double fallback_ = 0) const { return x.has_value() ? double(*x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return y.has_value() ? double(*y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double widthOr(double fallback_ = 0) const { return width.has_value() ? double(*width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return height.has_value() ? double(*height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double radiusPxOr(double fallback_ = 0) const { return radiusPx.has_value() ? double(*radiusPx) : extras.value(QLatin1StringView("radiusPx")).toDouble(fallback_); }
    QString dOr(const QString& fallback_ = {}) const { return d.has_value() ? QString(*d) : extras.value(QLatin1StringView("d")).toString(fallback_); }
    double featherPxOr(double fallback_ = 0) const { return featherPx.has_value() ? double(*featherPx) : extras.value(QLatin1StringView("featherPx")).toDouble(fallback_); }
    bool invertOr(bool fallback_ = false) const { return invert.has_value() ? bool(*invert) : extras.value(QLatin1StringView("invert")).toBool(fallback_); }
};

struct ClipMatte {
    QString sourceClipId{};
    QString mode{};
    std::optional<bool> invert{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SourceClipId = 0, Mode = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipMatte&) const = default;
    ClipMatte withSourceClipId(QString value) const { ClipMatte copy = *this; copy.sourceClipId = std::move(value); copy.setOmitted(Field::SourceClipId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceClipId")); return copy; }
    ClipMatte withMode(QString value) const { ClipMatte copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }

    static ClipMatte fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString sourceClipIdOr(const QString& fallback_ = {}) const { return has(Field::SourceClipId) ? QString(sourceClipId) : extras.value(QLatin1StringView("sourceClipId")).toString(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(mode) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    bool invertOr(bool fallback_ = false) const { return invert.has_value() ? bool(*invert) : extras.value(QLatin1StringView("invert")).toBool(fallback_); }
};

struct ClipGeneratedMatteSourceRange {
    double fromMs{};
    double toMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { FromMs = 0, ToMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipGeneratedMatteSourceRange&) const = default;
    ClipGeneratedMatteSourceRange withFromMs(double value) const { ClipGeneratedMatteSourceRange copy = *this; copy.fromMs = std::move(value); copy.setOmitted(Field::FromMs, false); dropExtrasKey(copy.extras, QStringLiteral("fromMs")); return copy; }
    ClipGeneratedMatteSourceRange withToMs(double value) const { ClipGeneratedMatteSourceRange copy = *this; copy.toMs = std::move(value); copy.setOmitted(Field::ToMs, false); dropExtrasKey(copy.extras, QStringLiteral("toMs")); return copy; }

    static ClipGeneratedMatteSourceRange fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double fromMsOr(double fallback_ = 0) const { return has(Field::FromMs) ? double(fromMs) : extras.value(QLatin1StringView("fromMs")).toDouble(fallback_); }
    double toMsOr(double fallback_ = 0) const { return has(Field::ToMs) ? double(toMs) : extras.value(QLatin1StringView("toMs")).toDouble(fallback_); }
};

using ClipGeneratedMatteSettingsValue = std::variant<double, QString, bool, QJsonValue>;
ClipGeneratedMatteSettingsValue fromJson_ClipGeneratedMatteSettingsValue(const QJsonValue& val);
QJsonValue toJson_ClipGeneratedMatteSettingsValue(const ClipGeneratedMatteSettingsValue& val);

struct ClipGeneratedMatteVersionsItem {
    QString assetId{};
    QString sourceAssetId{};
    QString createdAt{};
    std::optional<QString> jobId{};
    QJsonValue settings{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, SourceAssetId = 1, CreatedAt = 2, Settings = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipGeneratedMatteVersionsItem&) const = default;
    ClipGeneratedMatteVersionsItem withAssetId(QString value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipGeneratedMatteVersionsItem withSourceAssetId(QString value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.sourceAssetId = std::move(value); copy.setOmitted(Field::SourceAssetId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceAssetId")); return copy; }
    ClipGeneratedMatteVersionsItem withCreatedAt(QString value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.createdAt = std::move(value); copy.setOmitted(Field::CreatedAt, false); dropExtrasKey(copy.extras, QStringLiteral("createdAt")); return copy; }
    ClipGeneratedMatteVersionsItem withSettings(QJsonValue value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.settings = std::move(value); copy.setOmitted(Field::Settings, false); dropExtrasKey(copy.extras, QStringLiteral("settings")); return copy; }

    static ClipGeneratedMatteVersionsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString sourceAssetIdOr(const QString& fallback_ = {}) const { return has(Field::SourceAssetId) ? QString(sourceAssetId) : extras.value(QLatin1StringView("sourceAssetId")).toString(fallback_); }
    QString createdAtOr(const QString& fallback_ = {}) const { return has(Field::CreatedAt) ? QString(createdAt) : extras.value(QLatin1StringView("createdAt")).toString(fallback_); }
    QString jobIdOr(const QString& fallback_ = {}) const { return jobId.has_value() ? QString(*jobId) : extras.value(QLatin1StringView("jobId")).toString(fallback_); }
};

struct ClipGeneratedMatte {
    QString assetId{};
    QString sourceAssetId{};
    ClipGeneratedMatteSourceRange sourceRange{};
    QJsonValue settings{};
    std::optional<bool> invert{};
    std::optional<double> strength{};
    std::optional<double> featherPx{};
    std::optional<List<ClipGeneratedMatteVersionsItem>> versions{};
    std::optional<ClipGeneratedMatteStatus> status{};
    std::optional<QString> error{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { AssetId = 0, SourceAssetId = 1, SourceRange = 2, Settings = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipGeneratedMatte&) const = default;
    ClipGeneratedMatte withAssetId(QString value) const { ClipGeneratedMatte copy = *this; copy.assetId = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("assetId")); return copy; }
    ClipGeneratedMatte withSourceAssetId(QString value) const { ClipGeneratedMatte copy = *this; copy.sourceAssetId = std::move(value); copy.setOmitted(Field::SourceAssetId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceAssetId")); return copy; }
    ClipGeneratedMatte withSourceRange(ClipGeneratedMatteSourceRange value) const { ClipGeneratedMatte copy = *this; copy.sourceRange = std::move(value); copy.setOmitted(Field::SourceRange, false); dropExtrasKey(copy.extras, QStringLiteral("sourceRange")); return copy; }
    ClipGeneratedMatte withSettings(QJsonValue value) const { ClipGeneratedMatte copy = *this; copy.settings = std::move(value); copy.setOmitted(Field::Settings, false); dropExtrasKey(copy.extras, QStringLiteral("settings")); return copy; }

    static ClipGeneratedMatte fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString assetIdOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(assetId) : extras.value(QLatin1StringView("assetId")).toString(fallback_); }
    QString sourceAssetIdOr(const QString& fallback_ = {}) const { return has(Field::SourceAssetId) ? QString(sourceAssetId) : extras.value(QLatin1StringView("sourceAssetId")).toString(fallback_); }
    bool invertOr(bool fallback_ = false) const { return invert.has_value() ? bool(*invert) : extras.value(QLatin1StringView("invert")).toBool(fallback_); }
    double strengthOr(double fallback_ = 0) const { return strength.has_value() ? double(*strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    double featherPxOr(double fallback_ = 0) const { return featherPx.has_value() ? double(*featherPx) : extras.value(QLatin1StringView("featherPx")).toDouble(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return status.has_value() ? QString(toJsonString(*status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    QString errorOr(const QString& fallback_ = {}) const { return error.has_value() ? QString(*error) : extras.value(QLatin1StringView("error")).toString(fallback_); }
};

struct TrackBindingOffset {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackBindingOffset&) const = default;
    TrackBindingOffset withX(double value) const { TrackBindingOffset copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    TrackBindingOffset withY(double value) const { TrackBindingOffset copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static TrackBindingOffset fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct TrackBinding {
    QString trackId{};
    TrackBindingMode mode{};
    std::optional<Box<TrackBindingOffset>> offset{};
    std::optional<double> scale{};
    std::optional<double> rotationOffset{};
    std::optional<double> smoothing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TrackId = 0, Mode = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TrackBinding&) const = default;
    TrackBinding withTrackId(QString value) const { TrackBinding copy = *this; copy.trackId = std::move(value); copy.setOmitted(Field::TrackId, false); dropExtrasKey(copy.extras, QStringLiteral("trackId")); return copy; }
    TrackBinding withMode(TrackBindingMode value) const { TrackBinding copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }

    static TrackBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString trackIdOr(const QString& fallback_ = {}) const { return has(Field::TrackId) ? QString(trackId) : extras.value(QLatin1StringView("trackId")).toString(fallback_); }
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    double scaleOr(double fallback_ = 0) const { return scale.has_value() ? double(*scale) : extras.value(QLatin1StringView("scale")).toDouble(fallback_); }
    double rotationOffsetOr(double fallback_ = 0) const { return rotationOffset.has_value() ? double(*rotationOffset) : extras.value(QLatin1StringView("rotationOffset")).toDouble(fallback_); }
    double smoothingOr(double fallback_ = 0) const { return smoothing.has_value() ? double(*smoothing) : extras.value(QLatin1StringView("smoothing")).toDouble(fallback_); }
};

struct ReframeSample {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> confidence{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SourceMs = 0, X = 1, Y = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ReframeSample&) const = default;
    ReframeSample withSourceMs(double value) const { ReframeSample copy = *this; copy.sourceMs = std::move(value); copy.setOmitted(Field::SourceMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceMs")); return copy; }
    ReframeSample withX(double value) const { ReframeSample copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ReframeSample withY(double value) const { ReframeSample copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ReframeSample fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double sourceMsOr(double fallback_ = 0) const { return has(Field::SourceMs) ? double(sourceMs) : extras.value(QLatin1StringView("sourceMs")).toDouble(fallback_); }
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double widthOr(double fallback_ = 0) const { return width.has_value() ? double(*width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return height.has_value() ? double(*height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double confidenceOr(double fallback_ = 0) const { return confidence.has_value() ? double(*confidence) : extras.value(QLatin1StringView("confidence")).toDouble(fallback_); }
};

struct ReframeKeyframe {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> zoom{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SourceMs = 0, X = 1, Y = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ReframeKeyframe&) const = default;
    ReframeKeyframe withSourceMs(double value) const { ReframeKeyframe copy = *this; copy.sourceMs = std::move(value); copy.setOmitted(Field::SourceMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceMs")); return copy; }
    ReframeKeyframe withX(double value) const { ReframeKeyframe copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    ReframeKeyframe withY(double value) const { ReframeKeyframe copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static ReframeKeyframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double sourceMsOr(double fallback_ = 0) const { return has(Field::SourceMs) ? double(sourceMs) : extras.value(QLatin1StringView("sourceMs")).toDouble(fallback_); }
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double zoomOr(double fallback_ = 0) const { return zoom.has_value() ? double(*zoom) : extras.value(QLatin1StringView("zoom")).toDouble(fallback_); }
};

struct ClipReframe {
    ClipReframeMode mode{};
    std::optional<QString> trackId{};
    std::optional<double> safeMargin{};
    std::optional<double> smoothing{};
    std::optional<List<ReframeSample>> samples{};
    std::optional<List<ReframeKeyframe>> keyframes{};
    std::optional<QString> sourceAssetId{};
    std::optional<double> sourceWidth{};
    std::optional<double> sourceHeight{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Mode = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipReframe&) const = default;
    ClipReframe withMode(ClipReframeMode value) const { ClipReframe copy = *this; copy.mode = std::move(value); copy.setOmitted(Field::Mode, false); dropExtrasKey(copy.extras, QStringLiteral("mode")); return copy; }

    static ClipReframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString modeOr(const QString& fallback_ = {}) const { return has(Field::Mode) ? QString(toJsonString(mode)) : extras.value(QLatin1StringView("mode")).toString(fallback_); }
    QString trackIdOr(const QString& fallback_ = {}) const { return trackId.has_value() ? QString(*trackId) : extras.value(QLatin1StringView("trackId")).toString(fallback_); }
    double safeMarginOr(double fallback_ = 0) const { return safeMargin.has_value() ? double(*safeMargin) : extras.value(QLatin1StringView("safeMargin")).toDouble(fallback_); }
    double smoothingOr(double fallback_ = 0) const { return smoothing.has_value() ? double(*smoothing) : extras.value(QLatin1StringView("smoothing")).toDouble(fallback_); }
    QString sourceAssetIdOr(const QString& fallback_ = {}) const { return sourceAssetId.has_value() ? QString(*sourceAssetId) : extras.value(QLatin1StringView("sourceAssetId")).toString(fallback_); }
    double sourceWidthOr(double fallback_ = 0) const { return sourceWidth.has_value() ? double(*sourceWidth) : extras.value(QLatin1StringView("sourceWidth")).toDouble(fallback_); }
    double sourceHeightOr(double fallback_ = 0) const { return sourceHeight.has_value() ? double(*sourceHeight) : extras.value(QLatin1StringView("sourceHeight")).toDouble(fallback_); }
};

struct ClipTimeRemapKeyframesItem {
    double t{};
    double sourceMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { T = 0, SourceMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTimeRemapKeyframesItem&) const = default;
    ClipTimeRemapKeyframesItem withT(double value) const { ClipTimeRemapKeyframesItem copy = *this; copy.t = std::move(value); copy.setOmitted(Field::T, false); dropExtrasKey(copy.extras, QStringLiteral("t")); return copy; }
    ClipTimeRemapKeyframesItem withSourceMs(double value) const { ClipTimeRemapKeyframesItem copy = *this; copy.sourceMs = std::move(value); copy.setOmitted(Field::SourceMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceMs")); return copy; }

    static ClipTimeRemapKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double tOr(double fallback_ = 0) const { return has(Field::T) ? double(t) : extras.value(QLatin1StringView("t")).toDouble(fallback_); }
    double sourceMsOr(double fallback_ = 0) const { return has(Field::SourceMs) ? double(sourceMs) : extras.value(QLatin1StringView("sourceMs")).toDouble(fallback_); }
    QString easingOr(const QString& fallback_ = {}) const { return easing.has_value() ? QString(*easing) : extras.value(QLatin1StringView("easing")).toString(fallback_); }
};

struct ClipTimeRemap {
    List<ClipTimeRemapKeyframesItem> keyframes{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Keyframes = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipTimeRemap&) const = default;
    ClipTimeRemap withKeyframes(List<ClipTimeRemapKeyframesItem> value) const { ClipTimeRemap copy = *this; copy.keyframes = std::move(value); copy.setOmitted(Field::Keyframes, false); dropExtrasKey(copy.extras, QStringLiteral("keyframes")); return copy; }

    static ClipTimeRemap fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using TimelineClipCompositionParamsValue = std::variant<double, QString, bool, QJsonValue>;
TimelineClipCompositionParamsValue fromJson_TimelineClipCompositionParamsValue(const QJsonValue& val);
QJsonValue toJson_TimelineClipCompositionParamsValue(const TimelineClipCompositionParamsValue& val);

struct MidiExpressionPoint {
    int64_t tick{};
    double value{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Tick = 0, Value = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiExpressionPoint&) const = default;
    MidiExpressionPoint withTick(int64_t value) const { MidiExpressionPoint copy = *this; copy.tick = std::move(value); copy.setOmitted(Field::Tick, false); dropExtrasKey(copy.extras, QStringLiteral("tick")); return copy; }
    MidiExpressionPoint withValue(double value) const { MidiExpressionPoint copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }

    static MidiExpressionPoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t tickOr(int64_t fallback_ = 0) const { return has(Field::Tick) ? int64_t(tick) : static_cast<int64_t>(extras.value(QLatin1StringView("tick")).toInteger(fallback_)); }
    double valueOr(double fallback_ = 0) const { return has(Field::Value) ? double(value) : extras.value(QLatin1StringView("value")).toDouble(fallback_); }
};

struct MidiNoteExpression {
    std::optional<List<MidiExpressionPoint>> pitch{};
    std::optional<List<MidiExpressionPoint>> volume{};
    std::optional<List<MidiExpressionPoint>> pan{};
    std::optional<List<MidiExpressionPoint>> brightness{};
    QJsonObject extras;

    bool operator==(const MidiNoteExpression&) const = default;

    static MidiNoteExpression fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

// The fields of MidiNote that edits seldom write (D26). MidiNote holds them in
// `cold_`, so a copy of it shares them.
struct MidiNoteCold {
    std::optional<bool> muted{};
    std::optional<int64_t> channel{};
    std::optional<int64_t> releaseVelocity{};
    std::optional<Box<MidiNoteExpression>> expression{};

    bool operator==(const MidiNoteCold&) const = default;
    // The value with each field at its default. An absent part reads it.
    static const MidiNoteCold& empty();
};

struct MidiNote {
    QString id{};
    int64_t pitch{};
    int64_t velocity{};
    int64_t startTick{};
    int64_t durationTick{};
    ColdPart<MidiNoteCold> cold_{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Pitch = 1, Velocity = 2, StartTick = 3, DurationTick = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    // The fields in `cold_`. Write them with `editCold([&](auto& cold) { cold.<field> = value; })`,
    // which copies a shared part first.
    const MidiNoteCold& cold() const { return cold_.get(); }
    template <typename Fn>
    void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }
    const std::optional<bool>& muted() const { return cold_.get().muted; }
    const std::optional<int64_t>& channel() const { return cold_.get().channel; }
    const std::optional<int64_t>& releaseVelocity() const { return cold_.get().releaseVelocity; }
    const std::optional<Box<MidiNoteExpression>>& expression() const { return cold_.get().expression; }

    bool operator==(const MidiNote&) const = default;
    MidiNote withId(QString value) const { MidiNote copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    MidiNote withPitch(int64_t value) const { MidiNote copy = *this; copy.pitch = std::move(value); copy.setOmitted(Field::Pitch, false); dropExtrasKey(copy.extras, QStringLiteral("pitch")); return copy; }
    MidiNote withVelocity(int64_t value) const { MidiNote copy = *this; copy.velocity = std::move(value); copy.setOmitted(Field::Velocity, false); dropExtrasKey(copy.extras, QStringLiteral("velocity")); return copy; }
    MidiNote withStartTick(int64_t value) const { MidiNote copy = *this; copy.startTick = std::move(value); copy.setOmitted(Field::StartTick, false); dropExtrasKey(copy.extras, QStringLiteral("startTick")); return copy; }
    MidiNote withDurationTick(int64_t value) const { MidiNote copy = *this; copy.durationTick = std::move(value); copy.setOmitted(Field::DurationTick, false); dropExtrasKey(copy.extras, QStringLiteral("durationTick")); return copy; }

    static MidiNote fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    int64_t pitchOr(int64_t fallback_ = 0) const { return has(Field::Pitch) ? int64_t(pitch) : static_cast<int64_t>(extras.value(QLatin1StringView("pitch")).toInteger(fallback_)); }
    int64_t velocityOr(int64_t fallback_ = 0) const { return has(Field::Velocity) ? int64_t(velocity) : static_cast<int64_t>(extras.value(QLatin1StringView("velocity")).toInteger(fallback_)); }
    int64_t startTickOr(int64_t fallback_ = 0) const { return has(Field::StartTick) ? int64_t(startTick) : static_cast<int64_t>(extras.value(QLatin1StringView("startTick")).toInteger(fallback_)); }
    int64_t durationTickOr(int64_t fallback_ = 0) const { return has(Field::DurationTick) ? int64_t(durationTick) : static_cast<int64_t>(extras.value(QLatin1StringView("durationTick")).toInteger(fallback_)); }
    bool mutedOr(bool fallback_ = false) const { return cold_.get().muted.has_value() ? bool(*cold_.get().muted) : extras.value(QLatin1StringView("muted")).toBool(fallback_); }
    int64_t channelOr(int64_t fallback_ = 0) const { return cold_.get().channel.has_value() ? int64_t(*cold_.get().channel) : static_cast<int64_t>(extras.value(QLatin1StringView("channel")).toInteger(fallback_)); }
    int64_t releaseVelocityOr(int64_t fallback_ = 0) const { return cold_.get().releaseVelocity.has_value() ? int64_t(*cold_.get().releaseVelocity) : static_cast<int64_t>(extras.value(QLatin1StringView("releaseVelocity")).toInteger(fallback_)); }
};

struct MidiControllerPoint {
    QString id{};
    int64_t tick{};
    int64_t value{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Tick = 1, Value = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiControllerPoint&) const = default;
    MidiControllerPoint withId(QString value) const { MidiControllerPoint copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    MidiControllerPoint withTick(int64_t value) const { MidiControllerPoint copy = *this; copy.tick = std::move(value); copy.setOmitted(Field::Tick, false); dropExtrasKey(copy.extras, QStringLiteral("tick")); return copy; }
    MidiControllerPoint withValue(int64_t value) const { MidiControllerPoint copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }

    static MidiControllerPoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    int64_t tickOr(int64_t fallback_ = 0) const { return has(Field::Tick) ? int64_t(tick) : static_cast<int64_t>(extras.value(QLatin1StringView("tick")).toInteger(fallback_)); }
    int64_t valueOr(int64_t fallback_ = 0) const { return has(Field::Value) ? int64_t(value) : static_cast<int64_t>(extras.value(QLatin1StringView("value")).toInteger(fallback_)); }
};

struct MidiControllerLane {
    QString id{};
    MidiControllerKind kind{};
    std::optional<int64_t> cc{};
    std::optional<int64_t> pitch{};
    std::optional<int64_t> channel{};
    std::optional<MidiControllerLaneInterpolation> interpolation{};
    List<MidiControllerPoint> points{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Kind = 1, Points = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MidiControllerLane&) const = default;
    MidiControllerLane withId(QString value) const { MidiControllerLane copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    MidiControllerLane withKind(MidiControllerKind value) const { MidiControllerLane copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    MidiControllerLane withPoints(List<MidiControllerPoint> value) const { MidiControllerLane copy = *this; copy.points = std::move(value); copy.setOmitted(Field::Points, false); dropExtrasKey(copy.extras, QStringLiteral("points")); return copy; }

    static MidiControllerLane fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    int64_t ccOr(int64_t fallback_ = 0) const { return cc.has_value() ? int64_t(*cc) : static_cast<int64_t>(extras.value(QLatin1StringView("cc")).toInteger(fallback_)); }
    int64_t pitchOr(int64_t fallback_ = 0) const { return pitch.has_value() ? int64_t(*pitch) : static_cast<int64_t>(extras.value(QLatin1StringView("pitch")).toInteger(fallback_)); }
    int64_t channelOr(int64_t fallback_ = 0) const { return channel.has_value() ? int64_t(*channel) : static_cast<int64_t>(extras.value(QLatin1StringView("channel")).toInteger(fallback_)); }
    QString interpolationOr(const QString& fallback_ = {}) const { return interpolation.has_value() ? QString(toJsonString(*interpolation)) : extras.value(QLatin1StringView("interpolation")).toString(fallback_); }
};

struct ClipHarmony {
    ClipHarmonyStyle style{};
    ClipHarmonyInput input{};
    std::optional<QString> chordTrackId{};
    std::optional<int64_t> octave{};
    std::optional<ClipHarmonyOrder> order{};
    std::optional<double> rate{};
    std::optional<int64_t> octaves{};
    std::optional<double> gate{};
    std::optional<std::vector<bool>> hits{};
    std::optional<std::vector<bool>> accents{};
    std::optional<int64_t> seed{};
    std::optional<std::vector<int64_t>> comp{};
    std::optional<std::vector<bool>> ties{};
    std::optional<double> strumMs{};
    std::optional<ClipHarmonyStrumDirection> strumDirection{};
    std::optional<ClipHarmonyVoicing> voicing{};
    std::optional<ClipHarmonyScale> scale{};
    std::optional<ClipHarmonyScaleType> scaleType{};
    std::optional<int64_t> scaleKey{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Style = 0, Input = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ClipHarmony&) const = default;
    ClipHarmony withStyle(ClipHarmonyStyle value) const { ClipHarmony copy = *this; copy.style = std::move(value); copy.setOmitted(Field::Style, false); dropExtrasKey(copy.extras, QStringLiteral("style")); return copy; }
    ClipHarmony withInput(ClipHarmonyInput value) const { ClipHarmony copy = *this; copy.input = std::move(value); copy.setOmitted(Field::Input, false); dropExtrasKey(copy.extras, QStringLiteral("input")); return copy; }

    static ClipHarmony fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString styleOr(const QString& fallback_ = {}) const { return has(Field::Style) ? QString(toJsonString(style)) : extras.value(QLatin1StringView("style")).toString(fallback_); }
    QString inputOr(const QString& fallback_ = {}) const { return has(Field::Input) ? QString(toJsonString(input)) : extras.value(QLatin1StringView("input")).toString(fallback_); }
    QString chordTrackIdOr(const QString& fallback_ = {}) const { return chordTrackId.has_value() ? QString(*chordTrackId) : extras.value(QLatin1StringView("chordTrackId")).toString(fallback_); }
    int64_t octaveOr(int64_t fallback_ = 0) const { return octave.has_value() ? int64_t(*octave) : static_cast<int64_t>(extras.value(QLatin1StringView("octave")).toInteger(fallback_)); }
    QString orderOr(const QString& fallback_ = {}) const { return order.has_value() ? QString(toJsonString(*order)) : extras.value(QLatin1StringView("order")).toString(fallback_); }
    double rateOr(double fallback_ = 0) const { return rate.has_value() ? double(*rate) : extras.value(QLatin1StringView("rate")).toDouble(fallback_); }
    int64_t octavesOr(int64_t fallback_ = 0) const { return octaves.has_value() ? int64_t(*octaves) : static_cast<int64_t>(extras.value(QLatin1StringView("octaves")).toInteger(fallback_)); }
    double gateOr(double fallback_ = 0) const { return gate.has_value() ? double(*gate) : extras.value(QLatin1StringView("gate")).toDouble(fallback_); }
    int64_t seedOr(int64_t fallback_ = 0) const { return seed.has_value() ? int64_t(*seed) : static_cast<int64_t>(extras.value(QLatin1StringView("seed")).toInteger(fallback_)); }
    double strumMsOr(double fallback_ = 0) const { return strumMs.has_value() ? double(*strumMs) : extras.value(QLatin1StringView("strumMs")).toDouble(fallback_); }
    QString strumDirectionOr(const QString& fallback_ = {}) const { return strumDirection.has_value() ? QString(toJsonString(*strumDirection)) : extras.value(QLatin1StringView("strumDirection")).toString(fallback_); }
    QString voicingOr(const QString& fallback_ = {}) const { return voicing.has_value() ? QString(toJsonString(*voicing)) : extras.value(QLatin1StringView("voicing")).toString(fallback_); }
    QString scaleOr(const QString& fallback_ = {}) const { return scale.has_value() ? QString(toJsonString(*scale)) : extras.value(QLatin1StringView("scale")).toString(fallback_); }
    QString scaleTypeOr(const QString& fallback_ = {}) const { return scaleType.has_value() ? QString(toJsonString(*scaleType)) : extras.value(QLatin1StringView("scaleType")).toString(fallback_); }
    int64_t scaleKeyOr(int64_t fallback_ = 0) const { return scaleKey.has_value() ? int64_t(*scaleKey) : static_cast<int64_t>(extras.value(QLatin1StringView("scaleKey")).toInteger(fallback_)); }
};

struct TimelineClipPatternRowCyclesValue {
    int64_t cycleOffset{};
    std::optional<int64_t> lastCycle{};
    std::optional<int64_t> wanderPos{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { CycleOffset = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineClipPatternRowCyclesValue&) const = default;
    TimelineClipPatternRowCyclesValue withCycleOffset(int64_t value) const { TimelineClipPatternRowCyclesValue copy = *this; copy.cycleOffset = std::move(value); copy.setOmitted(Field::CycleOffset, false); dropExtrasKey(copy.extras, QStringLiteral("cycleOffset")); return copy; }

    static TimelineClipPatternRowCyclesValue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t cycleOffsetOr(int64_t fallback_ = 0) const { return has(Field::CycleOffset) ? int64_t(cycleOffset) : static_cast<int64_t>(extras.value(QLatin1StringView("cycleOffset")).toInteger(fallback_)); }
    int64_t lastCycleOr(int64_t fallback_ = 0) const { return lastCycle.has_value() ? int64_t(*lastCycle) : static_cast<int64_t>(extras.value(QLatin1StringView("lastCycle")).toInteger(fallback_)); }
    int64_t wanderPosOr(int64_t fallback_ = 0) const { return wanderPos.has_value() ? int64_t(*wanderPos) : static_cast<int64_t>(extras.value(QLatin1StringView("wanderPos")).toInteger(fallback_)); }
};

// The fields of TimelineClip that edits seldom write (D26). TimelineClip holds them in
// `cold_`, so a copy of it shares them.
struct TimelineClipCold {
    QString name{};
    std::optional<double> loopLengthMs{};
    std::optional<int64_t> transpose{};
    std::optional<int64_t> velocityOffset{};
    std::optional<Box<TimelineClipQuantize>> quantize{};
    std::optional<ClipBindingKind> bindingKind{};
    std::optional<QString> workflowId{};
    std::optional<QString> selectedOutputNodeId{};
    std::optional<QJsonValue> paramOverrides{};
    std::optional<QString> prompt{};
    std::optional<QString> negativePrompt{};
    std::optional<QString> provider{};
    std::optional<QString> model{};
    std::optional<QString> voice{};
    std::optional<Nullable<QString>> sourceClipId{};
    std::optional<QString> linkId{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<QString> aspectRatio{};
    std::optional<QString> resolution{};
    std::optional<std::vector<QString>> referenceImageIds{};
    std::optional<std::vector<QString>> referenceEntityIds{};
    std::optional<double> strength{};
    std::optional<double> numInferenceSteps{};
    std::optional<double> seed{};
    std::optional<QString> dependencyHash{};
    std::optional<QString> lastGeneratedHash{};
    std::optional<QString> currentAssetId{};
    std::optional<QString> activeTakeId{};
    std::optional<QString> thumbnailAssetId{};
    std::optional<QString> waveformAssetId{};
    std::optional<QString> storyboardBoardId{};
    std::optional<QString> storyboardShotId{};
    std::optional<QString> storyboardElementId{};
    std::optional<QString> storyboardElementRole{};
    std::optional<QString> storyboardMaterializationBaseline{};
    std::optional<QString> scriptId{};
    std::optional<QString> scriptLineId{};
    std::optional<QString> beatId{};
    std::optional<bool> muted{};
    std::optional<bool> hidden{};
    List<ClipVersion> versions{};
    std::optional<TimelineClipBlendMode> blendMode{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    std::optional<ClipFadeShapeEnum> fadeInShape{};
    std::optional<ClipFadeShapeEnum> fadeOutShape{};
    std::optional<ClipAudioRole> audioRole{};
    std::optional<Box<ClipBypassedFixedEffects>> bypassedFixedEffects{};
    std::optional<Box<ClipLayout>> layout{};
    std::optional<Box<ClipFlexItem>> flexItem{};
    std::optional<Box<ClipRepeater>> repeater{};
    std::optional<Box<TimelineClipMotionBlur>> motionBlur{};
    std::optional<Box<TimelineClipSteppedTime>> steppedTime{};
    std::optional<Box<TimelineClipTemporalEcho>> temporalEcho{};
    std::optional<double> borderRadius{};
    std::optional<Box<ClipCrop>> crop{};
    std::optional<Box<ClipTransition>> transitionIn{};
    std::optional<Box<ClipTextStyle>> textStyle{};
    std::optional<Box<ClipShapeStyle>> shapeStyle{};
    std::optional<Box<ClipModel3DStyle>> model3dStyle{};
    std::optional<Box<ClipCaption>> caption{};
    std::optional<QString> speaker{};
    std::optional<QString> paragraphId{};
    std::optional<QString> labelColor{};
    std::optional<List<TimelineClipAnimationLinksItem>> animationLinks{};
    std::optional<QString> parentId{};
    std::optional<QString> sourceScene{};
    std::optional<Box<ClipMask>> mask{};
    std::optional<Box<ClipMatte>> matte{};
    std::optional<Box<ClipGeneratedMatte>> generatedMatte{};
    std::optional<Box<TrackBinding>> trackBinding{};
    std::optional<Box<ClipReframe>> reframe{};
    std::optional<Box<ClipTimeRemap>> timeRemap{};
    std::optional<QString> compositionId{};
    std::optional<QJsonValue> compositionParams{};
    std::optional<Box<ClipHarmony>> harmony{};
    std::optional<Box<StepPattern>> pattern{};
    std::optional<int64_t> patternPhaseTicks{};
    std::optional<QJsonValue> patternRowCycles{};

    bool operator==(const TimelineClipCold&) const = default;
    // The value with each field at its default. An absent part reads it.
    static const TimelineClipCold& empty();
};

struct TimelineClip {
    QString id{};
    QString trackId{};
    double startMs{};
    double durationMs{};
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    TimelineClipMediaType mediaType{};
    TimelineClipSourceType sourceType{};
    TimelineClipStatus status{};
    bool locked{};
    std::optional<double> opacity{};
    std::optional<double> volumeDb{};
    std::optional<double> fadeInMs{};
    std::optional<double> fadeOutMs{};
    std::optional<List<ClipAudioEffect>> audioEffects{};
    std::optional<Box<ClipTransform>> transform{};
    std::optional<List<ClipEffect>> effects{};
    std::optional<List<ClipAnimation>> animations{};
    std::optional<List<AnimationPropertyCurve>> paramCurves{};
    std::optional<List<MidiNote>> notes{};
    std::optional<List<MidiControllerLane>> controllers{};
    ColdPart<TimelineClipCold> cold_{};
    QJsonObject extras;
    std::bitset<10> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, TrackId = 1, Name = 2, StartMs = 3, DurationMs = 4, MediaType = 5, SourceType = 6, Status = 7, Locked = 8, Versions = 9 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    // The fields in `cold_`. Write them with `editCold([&](auto& cold) { cold.<field> = value; })`,
    // which copies a shared part first.
    const TimelineClipCold& cold() const { return cold_.get(); }
    template <typename Fn>
    void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }
    const QString& name() const { return cold_.get().name; }
    const std::optional<double>& loopLengthMs() const { return cold_.get().loopLengthMs; }
    const std::optional<int64_t>& transpose() const { return cold_.get().transpose; }
    const std::optional<int64_t>& velocityOffset() const { return cold_.get().velocityOffset; }
    const std::optional<Box<TimelineClipQuantize>>& quantize() const { return cold_.get().quantize; }
    const std::optional<ClipBindingKind>& bindingKind() const { return cold_.get().bindingKind; }
    const std::optional<QString>& workflowId() const { return cold_.get().workflowId; }
    const std::optional<QString>& selectedOutputNodeId() const { return cold_.get().selectedOutputNodeId; }
    const std::optional<QJsonValue>& paramOverrides() const { return cold_.get().paramOverrides; }
    const std::optional<QString>& prompt() const { return cold_.get().prompt; }
    const std::optional<QString>& negativePrompt() const { return cold_.get().negativePrompt; }
    const std::optional<QString>& provider() const { return cold_.get().provider; }
    const std::optional<QString>& model() const { return cold_.get().model; }
    const std::optional<QString>& voice() const { return cold_.get().voice; }
    const std::optional<Nullable<QString>>& sourceClipId() const { return cold_.get().sourceClipId; }
    const std::optional<QString>& linkId() const { return cold_.get().linkId; }
    const std::optional<double>& width() const { return cold_.get().width; }
    const std::optional<double>& height() const { return cold_.get().height; }
    const std::optional<QString>& aspectRatio() const { return cold_.get().aspectRatio; }
    const std::optional<QString>& resolution() const { return cold_.get().resolution; }
    const std::optional<std::vector<QString>>& referenceImageIds() const { return cold_.get().referenceImageIds; }
    const std::optional<std::vector<QString>>& referenceEntityIds() const { return cold_.get().referenceEntityIds; }
    const std::optional<double>& strength() const { return cold_.get().strength; }
    const std::optional<double>& numInferenceSteps() const { return cold_.get().numInferenceSteps; }
    const std::optional<double>& seed() const { return cold_.get().seed; }
    const std::optional<QString>& dependencyHash() const { return cold_.get().dependencyHash; }
    const std::optional<QString>& lastGeneratedHash() const { return cold_.get().lastGeneratedHash; }
    const std::optional<QString>& currentAssetId() const { return cold_.get().currentAssetId; }
    const std::optional<QString>& activeTakeId() const { return cold_.get().activeTakeId; }
    const std::optional<QString>& thumbnailAssetId() const { return cold_.get().thumbnailAssetId; }
    const std::optional<QString>& waveformAssetId() const { return cold_.get().waveformAssetId; }
    const std::optional<QString>& storyboardBoardId() const { return cold_.get().storyboardBoardId; }
    const std::optional<QString>& storyboardShotId() const { return cold_.get().storyboardShotId; }
    const std::optional<QString>& storyboardElementId() const { return cold_.get().storyboardElementId; }
    const std::optional<QString>& storyboardElementRole() const { return cold_.get().storyboardElementRole; }
    const std::optional<QString>& storyboardMaterializationBaseline() const { return cold_.get().storyboardMaterializationBaseline; }
    const std::optional<QString>& scriptId() const { return cold_.get().scriptId; }
    const std::optional<QString>& scriptLineId() const { return cold_.get().scriptLineId; }
    const std::optional<QString>& beatId() const { return cold_.get().beatId; }
    const std::optional<bool>& muted() const { return cold_.get().muted; }
    const std::optional<bool>& hidden() const { return cold_.get().hidden; }
    const List<ClipVersion>& versions() const { return cold_.get().versions; }
    const std::optional<TimelineClipBlendMode>& blendMode() const { return cold_.get().blendMode; }
    const std::optional<double>& speedMultiplier() const { return cold_.get().speedMultiplier; }
    const std::optional<bool>& speedBaked() const { return cold_.get().speedBaked; }
    const std::optional<ClipFadeShapeEnum>& fadeInShape() const { return cold_.get().fadeInShape; }
    const std::optional<ClipFadeShapeEnum>& fadeOutShape() const { return cold_.get().fadeOutShape; }
    const std::optional<ClipAudioRole>& audioRole() const { return cold_.get().audioRole; }
    const std::optional<Box<ClipBypassedFixedEffects>>& bypassedFixedEffects() const { return cold_.get().bypassedFixedEffects; }
    const std::optional<Box<ClipLayout>>& layout() const { return cold_.get().layout; }
    const std::optional<Box<ClipFlexItem>>& flexItem() const { return cold_.get().flexItem; }
    const std::optional<Box<ClipRepeater>>& repeater() const { return cold_.get().repeater; }
    const std::optional<Box<TimelineClipMotionBlur>>& motionBlur() const { return cold_.get().motionBlur; }
    const std::optional<Box<TimelineClipSteppedTime>>& steppedTime() const { return cold_.get().steppedTime; }
    const std::optional<Box<TimelineClipTemporalEcho>>& temporalEcho() const { return cold_.get().temporalEcho; }
    const std::optional<double>& borderRadius() const { return cold_.get().borderRadius; }
    const std::optional<Box<ClipCrop>>& crop() const { return cold_.get().crop; }
    const std::optional<Box<ClipTransition>>& transitionIn() const { return cold_.get().transitionIn; }
    const std::optional<Box<ClipTextStyle>>& textStyle() const { return cold_.get().textStyle; }
    const std::optional<Box<ClipShapeStyle>>& shapeStyle() const { return cold_.get().shapeStyle; }
    const std::optional<Box<ClipModel3DStyle>>& model3dStyle() const { return cold_.get().model3dStyle; }
    const std::optional<Box<ClipCaption>>& caption() const { return cold_.get().caption; }
    const std::optional<QString>& speaker() const { return cold_.get().speaker; }
    const std::optional<QString>& paragraphId() const { return cold_.get().paragraphId; }
    const std::optional<QString>& labelColor() const { return cold_.get().labelColor; }
    const std::optional<List<TimelineClipAnimationLinksItem>>& animationLinks() const { return cold_.get().animationLinks; }
    const std::optional<QString>& parentId() const { return cold_.get().parentId; }
    const std::optional<QString>& sourceScene() const { return cold_.get().sourceScene; }
    const std::optional<Box<ClipMask>>& mask() const { return cold_.get().mask; }
    const std::optional<Box<ClipMatte>>& matte() const { return cold_.get().matte; }
    const std::optional<Box<ClipGeneratedMatte>>& generatedMatte() const { return cold_.get().generatedMatte; }
    const std::optional<Box<TrackBinding>>& trackBinding() const { return cold_.get().trackBinding; }
    const std::optional<Box<ClipReframe>>& reframe() const { return cold_.get().reframe; }
    const std::optional<Box<ClipTimeRemap>>& timeRemap() const { return cold_.get().timeRemap; }
    const std::optional<QString>& compositionId() const { return cold_.get().compositionId; }
    const std::optional<QJsonValue>& compositionParams() const { return cold_.get().compositionParams; }
    const std::optional<Box<ClipHarmony>>& harmony() const { return cold_.get().harmony; }
    const std::optional<Box<StepPattern>>& pattern() const { return cold_.get().pattern; }
    const std::optional<int64_t>& patternPhaseTicks() const { return cold_.get().patternPhaseTicks; }
    const std::optional<QJsonValue>& patternRowCycles() const { return cold_.get().patternRowCycles; }

    bool operator==(const TimelineClip&) const = default;
    TimelineClip withId(QString value) const { TimelineClip copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineClip withTrackId(QString value) const { TimelineClip copy = *this; copy.trackId = std::move(value); copy.setOmitted(Field::TrackId, false); dropExtrasKey(copy.extras, QStringLiteral("trackId")); return copy; }
    TimelineClip withName(QString value) const { TimelineClip copy = *this; copy.cold_.edit([&](auto& cold) { cold.name = std::move(value); }); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    TimelineClip withStartMs(double value) const { TimelineClip copy = *this; copy.startMs = std::move(value); copy.setOmitted(Field::StartMs, false); dropExtrasKey(copy.extras, QStringLiteral("startMs")); return copy; }
    TimelineClip withDurationMs(double value) const { TimelineClip copy = *this; copy.durationMs = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    TimelineClip withMediaType(TimelineClipMediaType value) const { TimelineClip copy = *this; copy.mediaType = std::move(value); copy.setOmitted(Field::MediaType, false); dropExtrasKey(copy.extras, QStringLiteral("mediaType")); return copy; }
    TimelineClip withSourceType(TimelineClipSourceType value) const { TimelineClip copy = *this; copy.sourceType = std::move(value); copy.setOmitted(Field::SourceType, false); dropExtrasKey(copy.extras, QStringLiteral("sourceType")); return copy; }
    TimelineClip withStatus(TimelineClipStatus value) const { TimelineClip copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }
    TimelineClip withLocked(bool value) const { TimelineClip copy = *this; copy.locked = std::move(value); copy.setOmitted(Field::Locked, false); dropExtrasKey(copy.extras, QStringLiteral("locked")); return copy; }
    TimelineClip withVersions(List<ClipVersion> value) const { TimelineClip copy = *this; copy.cold_.edit([&](auto& cold) { cold.versions = std::move(value); }); copy.setOmitted(Field::Versions, false); dropExtrasKey(copy.extras, QStringLiteral("versions")); return copy; }

    static TimelineClip fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString trackIdOr(const QString& fallback_ = {}) const { return has(Field::TrackId) ? QString(trackId) : extras.value(QLatin1StringView("trackId")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(cold_.get().name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    double startMsOr(double fallback_ = 0) const { return has(Field::StartMs) ? double(startMs) : extras.value(QLatin1StringView("startMs")).toDouble(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    double inPointMsOr(double fallback_ = 0) const { return inPointMs.has_value() ? double(*inPointMs) : extras.value(QLatin1StringView("inPointMs")).toDouble(fallback_); }
    double outPointMsOr(double fallback_ = 0) const { return outPointMs.has_value() ? double(*outPointMs) : extras.value(QLatin1StringView("outPointMs")).toDouble(fallback_); }
    double loopLengthMsOr(double fallback_ = 0) const { return cold_.get().loopLengthMs.has_value() ? double(*cold_.get().loopLengthMs) : extras.value(QLatin1StringView("loopLengthMs")).toDouble(fallback_); }
    int64_t transposeOr(int64_t fallback_ = 0) const { return cold_.get().transpose.has_value() ? int64_t(*cold_.get().transpose) : static_cast<int64_t>(extras.value(QLatin1StringView("transpose")).toInteger(fallback_)); }
    int64_t velocityOffsetOr(int64_t fallback_ = 0) const { return cold_.get().velocityOffset.has_value() ? int64_t(*cold_.get().velocityOffset) : static_cast<int64_t>(extras.value(QLatin1StringView("velocityOffset")).toInteger(fallback_)); }
    QString mediaTypeOr(const QString& fallback_ = {}) const { return has(Field::MediaType) ? QString(toJsonString(mediaType)) : extras.value(QLatin1StringView("mediaType")).toString(fallback_); }
    QString sourceTypeOr(const QString& fallback_ = {}) const { return has(Field::SourceType) ? QString(toJsonString(sourceType)) : extras.value(QLatin1StringView("sourceType")).toString(fallback_); }
    QString bindingKindOr(const QString& fallback_ = {}) const { return cold_.get().bindingKind.has_value() ? QString(toJsonString(*cold_.get().bindingKind)) : extras.value(QLatin1StringView("bindingKind")).toString(fallback_); }
    QString workflowIdOr(const QString& fallback_ = {}) const { return cold_.get().workflowId.has_value() ? QString(*cold_.get().workflowId) : extras.value(QLatin1StringView("workflowId")).toString(fallback_); }
    QString selectedOutputNodeIdOr(const QString& fallback_ = {}) const { return cold_.get().selectedOutputNodeId.has_value() ? QString(*cold_.get().selectedOutputNodeId) : extras.value(QLatin1StringView("selectedOutputNodeId")).toString(fallback_); }
    QString promptOr(const QString& fallback_ = {}) const { return cold_.get().prompt.has_value() ? QString(*cold_.get().prompt) : extras.value(QLatin1StringView("prompt")).toString(fallback_); }
    QString negativePromptOr(const QString& fallback_ = {}) const { return cold_.get().negativePrompt.has_value() ? QString(*cold_.get().negativePrompt) : extras.value(QLatin1StringView("negativePrompt")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return cold_.get().provider.has_value() ? QString(*cold_.get().provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return cold_.get().model.has_value() ? QString(*cold_.get().model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString voiceOr(const QString& fallback_ = {}) const { return cold_.get().voice.has_value() ? QString(*cold_.get().voice) : extras.value(QLatin1StringView("voice")).toString(fallback_); }
    QString sourceClipIdOr(const QString& fallback_ = {}) const { return cold_.get().sourceClipId.has_value() && cold_.get().sourceClipId->value.has_value() ? QString(*cold_.get().sourceClipId->value) : extras.value(QLatin1StringView("sourceClipId")).toString(fallback_); }
    QString linkIdOr(const QString& fallback_ = {}) const { return cold_.get().linkId.has_value() ? QString(*cold_.get().linkId) : extras.value(QLatin1StringView("linkId")).toString(fallback_); }
    double widthOr(double fallback_ = 0) const { return cold_.get().width.has_value() ? double(*cold_.get().width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return cold_.get().height.has_value() ? double(*cold_.get().height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    QString aspectRatioOr(const QString& fallback_ = {}) const { return cold_.get().aspectRatio.has_value() ? QString(*cold_.get().aspectRatio) : extras.value(QLatin1StringView("aspectRatio")).toString(fallback_); }
    QString resolutionOr(const QString& fallback_ = {}) const { return cold_.get().resolution.has_value() ? QString(*cold_.get().resolution) : extras.value(QLatin1StringView("resolution")).toString(fallback_); }
    double strengthOr(double fallback_ = 0) const { return cold_.get().strength.has_value() ? double(*cold_.get().strength) : extras.value(QLatin1StringView("strength")).toDouble(fallback_); }
    double numInferenceStepsOr(double fallback_ = 0) const { return cold_.get().numInferenceSteps.has_value() ? double(*cold_.get().numInferenceSteps) : extras.value(QLatin1StringView("numInferenceSteps")).toDouble(fallback_); }
    double seedOr(double fallback_ = 0) const { return cold_.get().seed.has_value() ? double(*cold_.get().seed) : extras.value(QLatin1StringView("seed")).toDouble(fallback_); }
    QString dependencyHashOr(const QString& fallback_ = {}) const { return cold_.get().dependencyHash.has_value() ? QString(*cold_.get().dependencyHash) : extras.value(QLatin1StringView("dependencyHash")).toString(fallback_); }
    QString lastGeneratedHashOr(const QString& fallback_ = {}) const { return cold_.get().lastGeneratedHash.has_value() ? QString(*cold_.get().lastGeneratedHash) : extras.value(QLatin1StringView("lastGeneratedHash")).toString(fallback_); }
    QString currentAssetIdOr(const QString& fallback_ = {}) const { return cold_.get().currentAssetId.has_value() ? QString(*cold_.get().currentAssetId) : extras.value(QLatin1StringView("currentAssetId")).toString(fallback_); }
    QString activeTakeIdOr(const QString& fallback_ = {}) const { return cold_.get().activeTakeId.has_value() ? QString(*cold_.get().activeTakeId) : extras.value(QLatin1StringView("activeTakeId")).toString(fallback_); }
    QString thumbnailAssetIdOr(const QString& fallback_ = {}) const { return cold_.get().thumbnailAssetId.has_value() ? QString(*cold_.get().thumbnailAssetId) : extras.value(QLatin1StringView("thumbnailAssetId")).toString(fallback_); }
    QString waveformAssetIdOr(const QString& fallback_ = {}) const { return cold_.get().waveformAssetId.has_value() ? QString(*cold_.get().waveformAssetId) : extras.value(QLatin1StringView("waveformAssetId")).toString(fallback_); }
    QString storyboardBoardIdOr(const QString& fallback_ = {}) const { return cold_.get().storyboardBoardId.has_value() ? QString(*cold_.get().storyboardBoardId) : extras.value(QLatin1StringView("storyboardBoardId")).toString(fallback_); }
    QString storyboardShotIdOr(const QString& fallback_ = {}) const { return cold_.get().storyboardShotId.has_value() ? QString(*cold_.get().storyboardShotId) : extras.value(QLatin1StringView("storyboardShotId")).toString(fallback_); }
    QString storyboardElementIdOr(const QString& fallback_ = {}) const { return cold_.get().storyboardElementId.has_value() ? QString(*cold_.get().storyboardElementId) : extras.value(QLatin1StringView("storyboardElementId")).toString(fallback_); }
    QString storyboardElementRoleOr(const QString& fallback_ = {}) const { return cold_.get().storyboardElementRole.has_value() ? QString(*cold_.get().storyboardElementRole) : extras.value(QLatin1StringView("storyboardElementRole")).toString(fallback_); }
    QString storyboardMaterializationBaselineOr(const QString& fallback_ = {}) const { return cold_.get().storyboardMaterializationBaseline.has_value() ? QString(*cold_.get().storyboardMaterializationBaseline) : extras.value(QLatin1StringView("storyboardMaterializationBaseline")).toString(fallback_); }
    QString scriptIdOr(const QString& fallback_ = {}) const { return cold_.get().scriptId.has_value() ? QString(*cold_.get().scriptId) : extras.value(QLatin1StringView("scriptId")).toString(fallback_); }
    QString scriptLineIdOr(const QString& fallback_ = {}) const { return cold_.get().scriptLineId.has_value() ? QString(*cold_.get().scriptLineId) : extras.value(QLatin1StringView("scriptLineId")).toString(fallback_); }
    QString beatIdOr(const QString& fallback_ = {}) const { return cold_.get().beatId.has_value() ? QString(*cold_.get().beatId) : extras.value(QLatin1StringView("beatId")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(toJsonString(status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    bool lockedOr(bool fallback_ = false) const { return has(Field::Locked) ? bool(locked) : extras.value(QLatin1StringView("locked")).toBool(fallback_); }
    bool mutedOr(bool fallback_ = false) const { return cold_.get().muted.has_value() ? bool(*cold_.get().muted) : extras.value(QLatin1StringView("muted")).toBool(fallback_); }
    bool hiddenOr(bool fallback_ = false) const { return cold_.get().hidden.has_value() ? bool(*cold_.get().hidden) : extras.value(QLatin1StringView("hidden")).toBool(fallback_); }
    double opacityOr(double fallback_ = 0) const { return opacity.has_value() ? double(*opacity) : extras.value(QLatin1StringView("opacity")).toDouble(fallback_); }
    QString blendModeOr(const QString& fallback_ = {}) const { return cold_.get().blendMode.has_value() ? QString(toJsonString(*cold_.get().blendMode)) : extras.value(QLatin1StringView("blendMode")).toString(fallback_); }
    double speedMultiplierOr(double fallback_ = 0) const { return cold_.get().speedMultiplier.has_value() ? double(*cold_.get().speedMultiplier) : extras.value(QLatin1StringView("speedMultiplier")).toDouble(fallback_); }
    bool speedBakedOr(bool fallback_ = false) const { return cold_.get().speedBaked.has_value() ? bool(*cold_.get().speedBaked) : extras.value(QLatin1StringView("speedBaked")).toBool(fallback_); }
    double volumeDbOr(double fallback_ = 0) const { return volumeDb.has_value() ? double(*volumeDb) : extras.value(QLatin1StringView("volumeDb")).toDouble(fallback_); }
    double fadeInMsOr(double fallback_ = 0) const { return fadeInMs.has_value() ? double(*fadeInMs) : extras.value(QLatin1StringView("fadeInMs")).toDouble(fallback_); }
    double fadeOutMsOr(double fallback_ = 0) const { return fadeOutMs.has_value() ? double(*fadeOutMs) : extras.value(QLatin1StringView("fadeOutMs")).toDouble(fallback_); }
    QString fadeInShapeOr(const QString& fallback_ = {}) const { return cold_.get().fadeInShape.has_value() ? QString(toJsonString(*cold_.get().fadeInShape)) : extras.value(QLatin1StringView("fadeInShape")).toString(fallback_); }
    QString fadeOutShapeOr(const QString& fallback_ = {}) const { return cold_.get().fadeOutShape.has_value() ? QString(toJsonString(*cold_.get().fadeOutShape)) : extras.value(QLatin1StringView("fadeOutShape")).toString(fallback_); }
    QString audioRoleOr(const QString& fallback_ = {}) const { return cold_.get().audioRole.has_value() ? QString(toJsonString(*cold_.get().audioRole)) : extras.value(QLatin1StringView("audioRole")).toString(fallback_); }
    double borderRadiusOr(double fallback_ = 0) const { return cold_.get().borderRadius.has_value() ? double(*cold_.get().borderRadius) : extras.value(QLatin1StringView("borderRadius")).toDouble(fallback_); }
    QString speakerOr(const QString& fallback_ = {}) const { return cold_.get().speaker.has_value() ? QString(*cold_.get().speaker) : extras.value(QLatin1StringView("speaker")).toString(fallback_); }
    QString paragraphIdOr(const QString& fallback_ = {}) const { return cold_.get().paragraphId.has_value() ? QString(*cold_.get().paragraphId) : extras.value(QLatin1StringView("paragraphId")).toString(fallback_); }
    QString labelColorOr(const QString& fallback_ = {}) const { return cold_.get().labelColor.has_value() ? QString(*cold_.get().labelColor) : extras.value(QLatin1StringView("labelColor")).toString(fallback_); }
    QString parentIdOr(const QString& fallback_ = {}) const { return cold_.get().parentId.has_value() ? QString(*cold_.get().parentId) : extras.value(QLatin1StringView("parentId")).toString(fallback_); }
    QString sourceSceneOr(const QString& fallback_ = {}) const { return cold_.get().sourceScene.has_value() ? QString(*cold_.get().sourceScene) : extras.value(QLatin1StringView("sourceScene")).toString(fallback_); }
    QString compositionIdOr(const QString& fallback_ = {}) const { return cold_.get().compositionId.has_value() ? QString(*cold_.get().compositionId) : extras.value(QLatin1StringView("compositionId")).toString(fallback_); }
    int64_t patternPhaseTicksOr(int64_t fallback_ = 0) const { return cold_.get().patternPhaseTicks.has_value() ? int64_t(*cold_.get().patternPhaseTicks) : static_cast<int64_t>(extras.value(QLatin1StringView("patternPhaseTicks")).toInteger(fallback_)); }
};

// Writes each key of `patch` into its field with the rules of `fromJson`: a cold field through
// `editCold`, the omitted bit kept current, an unknown key or a value of the wrong type in
// `extras`. JSON null removes the key (the web's `undefined`). The patch is the JSON boundary.
void applyPatch(TimelineClip& out, const QJsonObject& patch);

struct TimelineMarker {
    QString id{};
    double timeMs{};
    QString label{};
    std::optional<QString> color{};
    std::optional<QString> note{};
    std::optional<double> durationMs{};
    std::optional<QString> author{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, TimeMs = 1, Label = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineMarker&) const = default;
    TimelineMarker withId(QString value) const { TimelineMarker copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineMarker withTimeMs(double value) const { TimelineMarker copy = *this; copy.timeMs = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeMs")); return copy; }
    TimelineMarker withLabel(QString value) const { TimelineMarker copy = *this; copy.label = std::move(value); copy.setOmitted(Field::Label, false); dropExtrasKey(copy.extras, QStringLiteral("label")); return copy; }

    static TimelineMarker fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    double timeMsOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(timeMs) : extras.value(QLatin1StringView("timeMs")).toDouble(fallback_); }
    QString labelOr(const QString& fallback_ = {}) const { return has(Field::Label) ? QString(label) : extras.value(QLatin1StringView("label")).toString(fallback_); }
    QString colorOr(const QString& fallback_ = {}) const { return color.has_value() ? QString(*color) : extras.value(QLatin1StringView("color")).toString(fallback_); }
    QString noteOr(const QString& fallback_ = {}) const { return note.has_value() ? QString(*note) : extras.value(QLatin1StringView("note")).toString(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return durationMs.has_value() ? double(*durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    QString authorOr(const QString& fallback_ = {}) const { return author.has_value() ? QString(*author) : extras.value(QLatin1StringView("author")).toString(fallback_); }
};

struct TimelineDocumentStoryboardMaterializationsItem {
    QString boardId{};
    std::vector<QString> elementKeys{};
    std::optional<TimelineDocumentStoryboardMaterializationsItemStage> stage{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { BoardId = 0, ElementKeys = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineDocumentStoryboardMaterializationsItem&) const = default;
    TimelineDocumentStoryboardMaterializationsItem withBoardId(QString value) const { TimelineDocumentStoryboardMaterializationsItem copy = *this; copy.boardId = std::move(value); copy.setOmitted(Field::BoardId, false); dropExtrasKey(copy.extras, QStringLiteral("boardId")); return copy; }
    TimelineDocumentStoryboardMaterializationsItem withElementKeys(std::vector<QString> value) const { TimelineDocumentStoryboardMaterializationsItem copy = *this; copy.elementKeys = std::move(value); copy.setOmitted(Field::ElementKeys, false); dropExtrasKey(copy.extras, QStringLiteral("elementKeys")); return copy; }

    static TimelineDocumentStoryboardMaterializationsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString boardIdOr(const QString& fallback_ = {}) const { return has(Field::BoardId) ? QString(boardId) : extras.value(QLatin1StringView("boardId")).toString(fallback_); }
    QString stageOr(const QString& fallback_ = {}) const { return stage.has_value() ? QString(toJsonString(*stage)) : extras.value(QLatin1StringView("stage")).toString(fallback_); }
};

struct TranscriptLine {
    QString id{};
    QString text{};
    double beatStartMs{};
    std::vector<QString> clipIds{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Text = 1, BeatStartMs = 2, ClipIds = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TranscriptLine&) const = default;
    TranscriptLine withId(QString value) const { TranscriptLine copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TranscriptLine withText(QString value) const { TranscriptLine copy = *this; copy.text = std::move(value); copy.setOmitted(Field::Text, false); dropExtrasKey(copy.extras, QStringLiteral("text")); return copy; }
    TranscriptLine withBeatStartMs(double value) const { TranscriptLine copy = *this; copy.beatStartMs = std::move(value); copy.setOmitted(Field::BeatStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("beatStartMs")); return copy; }
    TranscriptLine withClipIds(std::vector<QString> value) const { TranscriptLine copy = *this; copy.clipIds = std::move(value); copy.setOmitted(Field::ClipIds, false); dropExtrasKey(copy.extras, QStringLiteral("clipIds")); return copy; }

    static TranscriptLine fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString textOr(const QString& fallback_ = {}) const { return has(Field::Text) ? QString(text) : extras.value(QLatin1StringView("text")).toString(fallback_); }
    double beatStartMsOr(double fallback_ = 0) const { return has(Field::BeatStartMs) ? double(beatStartMs) : extras.value(QLatin1StringView("beatStartMs")).toDouble(fallback_); }
};

struct TimelineTempoTimeSignature {
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { BeatsPerBar = 0, BeatUnit = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineTempoTimeSignature&) const = default;
    TimelineTempoTimeSignature withBeatsPerBar(int64_t value) const { TimelineTempoTimeSignature copy = *this; copy.beatsPerBar = std::move(value); copy.setOmitted(Field::BeatsPerBar, false); dropExtrasKey(copy.extras, QStringLiteral("beatsPerBar")); return copy; }
    TimelineTempoTimeSignature withBeatUnit(int64_t value) const { TimelineTempoTimeSignature copy = *this; copy.beatUnit = std::move(value); copy.setOmitted(Field::BeatUnit, false); dropExtrasKey(copy.extras, QStringLiteral("beatUnit")); return copy; }

    static TimelineTempoTimeSignature fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t beatsPerBarOr(int64_t fallback_ = 0) const { return has(Field::BeatsPerBar) ? int64_t(beatsPerBar) : static_cast<int64_t>(extras.value(QLatin1StringView("beatsPerBar")).toInteger(fallback_)); }
    int64_t beatUnitOr(int64_t fallback_ = 0) const { return has(Field::BeatUnit) ? int64_t(beatUnit) : static_cast<int64_t>(extras.value(QLatin1StringView("beatUnit")).toInteger(fallback_)); }
};

struct TimelineTempo {
    double bpm{};
    double offsetMs{};
    TimelineTempoTimeSignature timeSignature{};
    std::optional<Box<MusicKey>> key{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Bpm = 0, OffsetMs = 1, TimeSignature = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineTempo&) const = default;
    TimelineTempo withBpm(double value) const { TimelineTempo copy = *this; copy.bpm = std::move(value); copy.setOmitted(Field::Bpm, false); dropExtrasKey(copy.extras, QStringLiteral("bpm")); return copy; }
    TimelineTempo withOffsetMs(double value) const { TimelineTempo copy = *this; copy.offsetMs = std::move(value); copy.setOmitted(Field::OffsetMs, false); dropExtrasKey(copy.extras, QStringLiteral("offsetMs")); return copy; }
    TimelineTempo withTimeSignature(TimelineTempoTimeSignature value) const { TimelineTempo copy = *this; copy.timeSignature = std::move(value); copy.setOmitted(Field::TimeSignature, false); dropExtrasKey(copy.extras, QStringLiteral("timeSignature")); return copy; }

    static TimelineTempo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double bpmOr(double fallback_ = 0) const { return has(Field::Bpm) ? double(bpm) : extras.value(QLatin1StringView("bpm")).toDouble(fallback_); }
    double offsetMsOr(double fallback_ = 0) const { return has(Field::OffsetMs) ? double(offsetMs) : extras.value(QLatin1StringView("offsetMs")).toDouble(fallback_); }
};

struct TimelineMasterChannel {
    double volumeDb{};
    std::optional<double> pan{};
    std::optional<List<TrackEffect>> effects{};
    std::optional<bool> limiter{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { VolumeDb = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineMasterChannel&) const = default;
    TimelineMasterChannel withVolumeDb(double value) const { TimelineMasterChannel copy = *this; copy.volumeDb = std::move(value); copy.setOmitted(Field::VolumeDb, false); dropExtrasKey(copy.extras, QStringLiteral("volumeDb")); return copy; }

    static TimelineMasterChannel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double volumeDbOr(double fallback_ = 0) const { return has(Field::VolumeDb) ? double(volumeDb) : extras.value(QLatin1StringView("volumeDb")).toDouble(fallback_); }
    double panOr(double fallback_ = 0) const { return pan.has_value() ? double(*pan) : extras.value(QLatin1StringView("pan")).toDouble(fallback_); }
    bool limiterOr(bool fallback_ = false) const { return limiter.has_value() ? bool(*limiter) : extras.value(QLatin1StringView("limiter")).toBool(fallback_); }
};

struct TimelineMusic {
    std::optional<double> autoCrossfadeMs{};
    std::optional<std::vector<QString>> promptHistory{};
    QJsonObject extras;

    bool operator==(const TimelineMusic&) const = default;

    static TimelineMusic fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double autoCrossfadeMsOr(double fallback_ = 0) const { return autoCrossfadeMs.has_value() ? double(*autoCrossfadeMs) : extras.value(QLatin1StringView("autoCrossfadeMs")).toDouble(fallback_); }
};

struct ProductionReferenceBinding {
    ProductionReferenceKind kind{};
    QString asset_id{};  // zod: .trim()
    std::optional<QString> entity_id{};  // zod: .trim()
    std::optional<QString> label{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, AssetId = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionReferenceBinding&) const = default;
    ProductionReferenceBinding withKind(ProductionReferenceKind value) const { ProductionReferenceBinding copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ProductionReferenceBinding withAssetId(QString value) const { ProductionReferenceBinding copy = *this; copy.asset_id = std::move(value); copy.setOmitted(Field::AssetId, false); dropExtrasKey(copy.extras, QStringLiteral("asset_id")); return copy; }

    static ProductionReferenceBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString asset_idOr(const QString& fallback_ = {}) const { return has(Field::AssetId) ? QString(asset_id) : extras.value(QLatin1StringView("asset_id")).toString(fallback_); }
    QString entity_idOr(const QString& fallback_ = {}) const { return entity_id.has_value() ? QString(*entity_id) : extras.value(QLatin1StringView("entity_id")).toString(fallback_); }
    QString labelOr(const QString& fallback_ = {}) const { return label.has_value() ? QString(*label) : extras.value(QLatin1StringView("label")).toString(fallback_); }
};

struct CreativeContextOrigin {
    QString document_id{};  // zod: .trim()
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<QString> authoring_fingerprint{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { DocumentId = 0, DocumentKind = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CreativeContextOrigin&) const = default;
    CreativeContextOrigin withDocumentId(QString value) const { CreativeContextOrigin copy = *this; copy.document_id = std::move(value); copy.setOmitted(Field::DocumentId, false); dropExtrasKey(copy.extras, QStringLiteral("document_id")); return copy; }
    CreativeContextOrigin withDocumentKind(CreativeContextOriginDocumentKind value) const { CreativeContextOrigin copy = *this; copy.document_kind = std::move(value); copy.setOmitted(Field::DocumentKind, false); dropExtrasKey(copy.extras, QStringLiteral("document_kind")); return copy; }

    static CreativeContextOrigin fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString document_idOr(const QString& fallback_ = {}) const { return has(Field::DocumentId) ? QString(document_id) : extras.value(QLatin1StringView("document_id")).toString(fallback_); }
    QString document_kindOr(const QString& fallback_ = {}) const { return has(Field::DocumentKind) ? QString(toJsonString(document_kind)) : extras.value(QLatin1StringView("document_kind")).toString(fallback_); }
    QString authoring_fingerprintOr(const QString& fallback_ = {}) const { return authoring_fingerprint.has_value() ? QString(*authoring_fingerprint) : extras.value(QLatin1StringView("authoring_fingerprint")).toString(fallback_); }
};

struct CreativeContext {
    int64_t schema_version = 1;
    std::optional<QString> product_name{};  // zod: .trim()
    std::optional<QString> product_description{};  // zod: .trim()
    std::optional<QString> audience{};  // zod: .trim()
    std::optional<QString> objective{};  // zod: .trim()
    std::optional<QString> tone{};  // zod: .trim()
    std::optional<std::vector<QString>> approved_claims{};  // zod: .trim()
    std::optional<std::vector<QString>> prohibited_claims{};  // zod: .trim()
    std::optional<List<ProductionReferenceBinding>> reference_bindings{};
    std::optional<Box<CreativeContextOrigin>> origin{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SchemaVersion = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const CreativeContext&) const = default;
    CreativeContext withSchemaVersion(int64_t value) const { CreativeContext copy = *this; copy.schema_version = std::move(value); copy.setOmitted(Field::SchemaVersion, false); dropExtrasKey(copy.extras, QStringLiteral("schema_version")); return copy; }

    static CreativeContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t schema_versionOr(int64_t fallback_ = 0) const { return has(Field::SchemaVersion) ? int64_t(schema_version) : static_cast<int64_t>(extras.value(QLatin1StringView("schema_version")).toInteger(fallback_)); }
    QString product_nameOr(const QString& fallback_ = {}) const { return product_name.has_value() ? QString(*product_name) : extras.value(QLatin1StringView("product_name")).toString(fallback_); }
    QString product_descriptionOr(const QString& fallback_ = {}) const { return product_description.has_value() ? QString(*product_description) : extras.value(QLatin1StringView("product_description")).toString(fallback_); }
    QString audienceOr(const QString& fallback_ = {}) const { return audience.has_value() ? QString(*audience) : extras.value(QLatin1StringView("audience")).toString(fallback_); }
    QString objectiveOr(const QString& fallback_ = {}) const { return objective.has_value() ? QString(*objective) : extras.value(QLatin1StringView("objective")).toString(fallback_); }
    QString toneOr(const QString& fallback_ = {}) const { return tone.has_value() ? QString(*tone) : extras.value(QLatin1StringView("tone")).toString(fallback_); }
};

struct TimelineSetupGenerationSettingsVideo {
    QString provider{};
    QString model{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Provider = 0, Model = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSetupGenerationSettingsVideo&) const = default;
    TimelineSetupGenerationSettingsVideo withProvider(QString value) const { TimelineSetupGenerationSettingsVideo copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    TimelineSetupGenerationSettingsVideo withModel(QString value) const { TimelineSetupGenerationSettingsVideo copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }

    static TimelineSetupGenerationSettingsVideo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
};

struct TimelineSetupGenerationSettingsVoice {
    QString provider{};
    QString model{};
    QString voice{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Provider = 0, Model = 1, Voice = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSetupGenerationSettingsVoice&) const = default;
    TimelineSetupGenerationSettingsVoice withProvider(QString value) const { TimelineSetupGenerationSettingsVoice copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    TimelineSetupGenerationSettingsVoice withModel(QString value) const { TimelineSetupGenerationSettingsVoice copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }
    TimelineSetupGenerationSettingsVoice withVoice(QString value) const { TimelineSetupGenerationSettingsVoice copy = *this; copy.voice = std::move(value); copy.setOmitted(Field::Voice, false); dropExtrasKey(copy.extras, QStringLiteral("voice")); return copy; }

    static TimelineSetupGenerationSettingsVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString voiceOr(const QString& fallback_ = {}) const { return has(Field::Voice) ? QString(voice) : extras.value(QLatin1StringView("voice")).toString(fallback_); }
};

struct TimelineSetupGenerationSettings {
    std::optional<Box<TimelineSetupGenerationSettingsVideo>> video{};
    std::optional<Box<TimelineSetupGenerationSettingsVoice>> voice{};
    QJsonObject extras;

    bool operator==(const TimelineSetupGenerationSettings&) const = default;

    static TimelineSetupGenerationSettings fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupPreparedGenerationRequestsItem {
    QString clip_id{};
    QString request_id{};
    TimelineSetupPreparedGenerationRequestsItemKind kind{};
    std::optional<QString> beat_id{};
    std::optional<int64_t> variation_index{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { ClipId = 0, RequestId = 1, Kind = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSetupPreparedGenerationRequestsItem&) const = default;
    TimelineSetupPreparedGenerationRequestsItem withClipId(QString value) const { TimelineSetupPreparedGenerationRequestsItem copy = *this; copy.clip_id = std::move(value); copy.setOmitted(Field::ClipId, false); dropExtrasKey(copy.extras, QStringLiteral("clip_id")); return copy; }
    TimelineSetupPreparedGenerationRequestsItem withRequestId(QString value) const { TimelineSetupPreparedGenerationRequestsItem copy = *this; copy.request_id = std::move(value); copy.setOmitted(Field::RequestId, false); dropExtrasKey(copy.extras, QStringLiteral("request_id")); return copy; }
    TimelineSetupPreparedGenerationRequestsItem withKind(TimelineSetupPreparedGenerationRequestsItemKind value) const { TimelineSetupPreparedGenerationRequestsItem copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }

    static TimelineSetupPreparedGenerationRequestsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString clip_idOr(const QString& fallback_ = {}) const { return has(Field::ClipId) ? QString(clip_id) : extras.value(QLatin1StringView("clip_id")).toString(fallback_); }
    QString request_idOr(const QString& fallback_ = {}) const { return has(Field::RequestId) ? QString(request_id) : extras.value(QLatin1StringView("request_id")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString beat_idOr(const QString& fallback_ = {}) const { return beat_id.has_value() ? QString(*beat_id) : extras.value(QLatin1StringView("beat_id")).toString(fallback_); }
    int64_t variation_indexOr(int64_t fallback_ = 0) const { return variation_index.has_value() ? int64_t(*variation_index) : static_cast<int64_t>(extras.value(QLatin1StringView("variation_index")).toInteger(fallback_)); }
};

struct TimelineSetupPreparedGeneration {
    QString batch_id{};
    QString fingerprint{};
    TimelineSetupPreparedGenerationStatus status{};
    List<TimelineSetupPreparedGenerationRequestsItem> requests{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { BatchId = 0, Fingerprint = 1, Status = 2, Requests = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSetupPreparedGeneration&) const = default;
    TimelineSetupPreparedGeneration withBatchId(QString value) const { TimelineSetupPreparedGeneration copy = *this; copy.batch_id = std::move(value); copy.setOmitted(Field::BatchId, false); dropExtrasKey(copy.extras, QStringLiteral("batch_id")); return copy; }
    TimelineSetupPreparedGeneration withFingerprint(QString value) const { TimelineSetupPreparedGeneration copy = *this; copy.fingerprint = std::move(value); copy.setOmitted(Field::Fingerprint, false); dropExtrasKey(copy.extras, QStringLiteral("fingerprint")); return copy; }
    TimelineSetupPreparedGeneration withStatus(TimelineSetupPreparedGenerationStatus value) const { TimelineSetupPreparedGeneration copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }
    TimelineSetupPreparedGeneration withRequests(List<TimelineSetupPreparedGenerationRequestsItem> value) const { TimelineSetupPreparedGeneration copy = *this; copy.requests = std::move(value); copy.setOmitted(Field::Requests, false); dropExtrasKey(copy.extras, QStringLiteral("requests")); return copy; }

    static TimelineSetupPreparedGeneration fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString batch_idOr(const QString& fallback_ = {}) const { return has(Field::BatchId) ? QString(batch_id) : extras.value(QLatin1StringView("batch_id")).toString(fallback_); }
    QString fingerprintOr(const QString& fallback_ = {}) const { return has(Field::Fingerprint) ? QString(fingerprint) : extras.value(QLatin1StringView("fingerprint")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(toJsonString(status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
};

struct ProductionSpeechBindingVoice {
    QString provider{};  // zod: .trim()
    QString model{};  // zod: .trim()
    QString voice{};  // zod: .trim()
    std::optional<QJsonValue> settings{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Provider = 0, Model = 1, Voice = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionSpeechBindingVoice&) const = default;
    ProductionSpeechBindingVoice withProvider(QString value) const { ProductionSpeechBindingVoice copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    ProductionSpeechBindingVoice withModel(QString value) const { ProductionSpeechBindingVoice copy = *this; copy.model = std::move(value); copy.setOmitted(Field::Model, false); dropExtrasKey(copy.extras, QStringLiteral("model")); return copy; }
    ProductionSpeechBindingVoice withVoice(QString value) const { ProductionSpeechBindingVoice copy = *this; copy.voice = std::move(value); copy.setOmitted(Field::Voice, false); dropExtrasKey(copy.extras, QStringLiteral("voice")); return copy; }

    static ProductionSpeechBindingVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return has(Field::Model) ? QString(model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString voiceOr(const QString& fallback_ = {}) const { return has(Field::Voice) ? QString(voice) : extras.value(QLatin1StringView("voice")).toString(fallback_); }
};

struct ProductionSpeechBinding {
    std::optional<QString> script_line_id{};  // zod: .trim()
    std::optional<QString> speaker_id{};  // zod: .trim()
    std::optional<QString> text{};  // zod: .trim()
    std::optional<QString> direction{};  // zod: .trim()
    std::optional<QString> audio_asset_id{};  // zod: .trim()
    std::optional<QString> voice_id{};  // zod: .trim()
    std::optional<Box<ProductionSpeechBindingVoice>> voice{};
    QJsonObject extras;

    bool operator==(const ProductionSpeechBinding&) const = default;

    static ProductionSpeechBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString script_line_idOr(const QString& fallback_ = {}) const { return script_line_id.has_value() ? QString(*script_line_id) : extras.value(QLatin1StringView("script_line_id")).toString(fallback_); }
    QString speaker_idOr(const QString& fallback_ = {}) const { return speaker_id.has_value() ? QString(*speaker_id) : extras.value(QLatin1StringView("speaker_id")).toString(fallback_); }
    QString textOr(const QString& fallback_ = {}) const { return text.has_value() ? QString(*text) : extras.value(QLatin1StringView("text")).toString(fallback_); }
    QString directionOr(const QString& fallback_ = {}) const { return direction.has_value() ? QString(*direction) : extras.value(QLatin1StringView("direction")).toString(fallback_); }
    QString audio_asset_idOr(const QString& fallback_ = {}) const { return audio_asset_id.has_value() ? QString(*audio_asset_id) : extras.value(QLatin1StringView("audio_asset_id")).toString(fallback_); }
    QString voice_idOr(const QString& fallback_ = {}) const { return voice_id.has_value() ? QString(*voice_id) : extras.value(QLatin1StringView("voice_id")).toString(fallback_); }
};

struct ProductionReference {
    QString uri{};  // zod: .trim()
    std::optional<QString> name{};  // zod: .trim()
    std::optional<QString> revision{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Uri = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionReference&) const = default;
    ProductionReference withUri(QString value) const { ProductionReference copy = *this; copy.uri = std::move(value); copy.setOmitted(Field::Uri, false); dropExtrasKey(copy.extras, QStringLiteral("uri")); return copy; }

    static ProductionReference fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString uriOr(const QString& fallback_ = {}) const { return has(Field::Uri) ? QString(uri) : extras.value(QLatin1StringView("uri")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return name.has_value() ? QString(*name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString revisionOr(const QString& fallback_ = {}) const { return revision.has_value() ? QString(*revision) : extras.value(QLatin1StringView("revision")).toString(fallback_); }
};

struct ProductionProtectedInput {
    QString id{};  // zod: .trim()
    ProductionProtectedContentKind kind{};
    std::optional<QString> asset_id{};  // zod: .trim()
    std::optional<QString> entity_id{};  // zod: .trim()
    std::optional<QString> value{};
    std::vector<ProductionProtectedTransformation> allowed_transformations = {};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Kind = 1, AllowedTransformations = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProductionProtectedInput&) const = default;
    ProductionProtectedInput withId(QString value) const { ProductionProtectedInput copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    ProductionProtectedInput withKind(ProductionProtectedContentKind value) const { ProductionProtectedInput copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ProductionProtectedInput withAllowedTransformations(std::vector<ProductionProtectedTransformation> value) const { ProductionProtectedInput copy = *this; copy.allowed_transformations = std::move(value); copy.setOmitted(Field::AllowedTransformations, false); dropExtrasKey(copy.extras, QStringLiteral("allowed_transformations")); return copy; }

    static ProductionProtectedInput fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString asset_idOr(const QString& fallback_ = {}) const { return asset_id.has_value() ? QString(*asset_id) : extras.value(QLatin1StringView("asset_id")).toString(fallback_); }
    QString entity_idOr(const QString& fallback_ = {}) const { return entity_id.has_value() ? QString(*entity_id) : extras.value(QLatin1StringView("entity_id")).toString(fallback_); }
    QString valueOr(const QString& fallback_ = {}) const { return value.has_value() ? QString(*value) : extras.value(QLatin1StringView("value")).toString(fallback_); }
};

struct Production {
    int64_t schema_version = 1;
    std::optional<ProductionEditorialPurpose> editorial_purpose{};
    std::optional<ProductionVisualTreatment> visual_treatment{};
    ProductionSpeechMode speech_mode = ProductionSpeechMode::None;
    std::optional<Box<ProductionSpeechBinding>> speech_binding{};
    std::optional<List<ProductionReferenceBinding>> reference_bindings{};
    std::optional<List<ProductionReference>> references{};
    std::optional<ProductionMediaStrategy> media_strategy{};
    std::optional<List<ProductionProtectedInput>> protected_inputs{};
    std::optional<int64_t> duration_ms{};
    std::optional<int64_t> speech_duration_ms{};
    std::optional<QString> local_direction{};  // zod: .trim()
    int64_t requested_take_count = 1;
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SchemaVersion = 0, SpeechMode = 1, RequestedTakeCount = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const Production&) const = default;
    Production withSchemaVersion(int64_t value) const { Production copy = *this; copy.schema_version = std::move(value); copy.setOmitted(Field::SchemaVersion, false); dropExtrasKey(copy.extras, QStringLiteral("schema_version")); return copy; }
    Production withSpeechMode(ProductionSpeechMode value) const { Production copy = *this; copy.speech_mode = std::move(value); copy.setOmitted(Field::SpeechMode, false); dropExtrasKey(copy.extras, QStringLiteral("speech_mode")); return copy; }
    Production withRequestedTakeCount(int64_t value) const { Production copy = *this; copy.requested_take_count = std::move(value); copy.setOmitted(Field::RequestedTakeCount, false); dropExtrasKey(copy.extras, QStringLiteral("requested_take_count")); return copy; }

    static Production fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t schema_versionOr(int64_t fallback_ = 0) const { return has(Field::SchemaVersion) ? int64_t(schema_version) : static_cast<int64_t>(extras.value(QLatin1StringView("schema_version")).toInteger(fallback_)); }
    QString editorial_purposeOr(const QString& fallback_ = {}) const { return editorial_purpose.has_value() ? QString(toJsonString(*editorial_purpose)) : extras.value(QLatin1StringView("editorial_purpose")).toString(fallback_); }
    QString visual_treatmentOr(const QString& fallback_ = {}) const { return visual_treatment.has_value() ? QString(toJsonString(*visual_treatment)) : extras.value(QLatin1StringView("visual_treatment")).toString(fallback_); }
    QString speech_modeOr(const QString& fallback_ = {}) const { return has(Field::SpeechMode) ? QString(toJsonString(speech_mode)) : extras.value(QLatin1StringView("speech_mode")).toString(fallback_); }
    QString media_strategyOr(const QString& fallback_ = {}) const { return media_strategy.has_value() ? QString(toJsonString(*media_strategy)) : extras.value(QLatin1StringView("media_strategy")).toString(fallback_); }
    int64_t duration_msOr(int64_t fallback_ = 0) const { return duration_ms.has_value() ? int64_t(*duration_ms) : static_cast<int64_t>(extras.value(QLatin1StringView("duration_ms")).toInteger(fallback_)); }
    int64_t speech_duration_msOr(int64_t fallback_ = 0) const { return speech_duration_ms.has_value() ? int64_t(*speech_duration_ms) : static_cast<int64_t>(extras.value(QLatin1StringView("speech_duration_ms")).toInteger(fallback_)); }
    QString local_directionOr(const QString& fallback_ = {}) const { return local_direction.has_value() ? QString(*local_direction) : extras.value(QLatin1StringView("local_direction")).toString(fallback_); }
    int64_t requested_take_countOr(int64_t fallback_ = 0) const { return has(Field::RequestedTakeCount) ? int64_t(requested_take_count) : static_cast<int64_t>(extras.value(QLatin1StringView("requested_take_count")).toInteger(fallback_)); }
};

struct TimelineBeat {
    QString id{};
    QString prompt{};
    double duration_ms{};
    std::optional<QString> transition{};
    std::optional<QString> voiceover{};
    std::optional<bool> music{};
    std::optional<QString> clip_id{};
    std::optional<QString> source_clip_id{};
    std::optional<Box<Production>> production{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Prompt = 1, DurationMs = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineBeat&) const = default;
    TimelineBeat withId(QString value) const { TimelineBeat copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineBeat withPrompt(QString value) const { TimelineBeat copy = *this; copy.prompt = std::move(value); copy.setOmitted(Field::Prompt, false); dropExtrasKey(copy.extras, QStringLiteral("prompt")); return copy; }
    TimelineBeat withDurationMs(double value) const { TimelineBeat copy = *this; copy.duration_ms = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("duration_ms")); return copy; }

    static TimelineBeat fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString promptOr(const QString& fallback_ = {}) const { return has(Field::Prompt) ? QString(prompt) : extras.value(QLatin1StringView("prompt")).toString(fallback_); }
    double duration_msOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(duration_ms) : extras.value(QLatin1StringView("duration_ms")).toDouble(fallback_); }
    QString transitionOr(const QString& fallback_ = {}) const { return transition.has_value() ? QString(*transition) : extras.value(QLatin1StringView("transition")).toString(fallback_); }
    QString voiceoverOr(const QString& fallback_ = {}) const { return voiceover.has_value() ? QString(*voiceover) : extras.value(QLatin1StringView("voiceover")).toString(fallback_); }
    bool musicOr(bool fallback_ = false) const { return music.has_value() ? bool(*music) : extras.value(QLatin1StringView("music")).toBool(fallback_); }
    QString clip_idOr(const QString& fallback_ = {}) const { return clip_id.has_value() ? QString(*clip_id) : extras.value(QLatin1StringView("clip_id")).toString(fallback_); }
    QString source_clip_idOr(const QString& fallback_ = {}) const { return source_clip_id.has_value() ? QString(*source_clip_id) : extras.value(QLatin1StringView("source_clip_id")).toString(fallback_); }
};

struct TimelineSetupDirectorModel {
    QString id{};
    QString provider{};
    std::optional<QString> name{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Provider = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSetupDirectorModel&) const = default;
    TimelineSetupDirectorModel withId(QString value) const { TimelineSetupDirectorModel copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineSetupDirectorModel withProvider(QString value) const { TimelineSetupDirectorModel copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }

    static TimelineSetupDirectorModel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return name.has_value() ? QString(*name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
};

struct TimelineSetup {
    TimelineSetupStage stage{};
    QString brief{};
    std::optional<QString> format{};
    std::optional<bool> voiceover{};
    std::optional<Box<CreativeContext>> creative_context{};
    std::optional<QString> production_review_fingerprint{};
    std::optional<Box<TimelineSetupGenerationSettings>> generation_settings{};
    std::optional<Box<TimelineSetupPreparedGeneration>> prepared_generation{};
    std::optional<List<TimelineBeat>> beats{};
    std::optional<Box<TimelineSetupDirectorModel>> directorModel{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Stage = 0, Brief = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSetup&) const = default;
    TimelineSetup withStage(TimelineSetupStage value) const { TimelineSetup copy = *this; copy.stage = std::move(value); copy.setOmitted(Field::Stage, false); dropExtrasKey(copy.extras, QStringLiteral("stage")); return copy; }
    TimelineSetup withBrief(QString value) const { TimelineSetup copy = *this; copy.brief = std::move(value); copy.setOmitted(Field::Brief, false); dropExtrasKey(copy.extras, QStringLiteral("brief")); return copy; }

    static TimelineSetup fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString stageOr(const QString& fallback_ = {}) const { return has(Field::Stage) ? QString(toJsonString(stage)) : extras.value(QLatin1StringView("stage")).toString(fallback_); }
    QString briefOr(const QString& fallback_ = {}) const { return has(Field::Brief) ? QString(brief) : extras.value(QLatin1StringView("brief")).toString(fallback_); }
    QString formatOr(const QString& fallback_ = {}) const { return format.has_value() ? QString(*format) : extras.value(QLatin1StringView("format")).toString(fallback_); }
    bool voiceoverOr(bool fallback_ = false) const { return voiceover.has_value() ? bool(*voiceover) : extras.value(QLatin1StringView("voiceover")).toBool(fallback_); }
    QString production_review_fingerprintOr(const QString& fallback_ = {}) const { return production_review_fingerprint.has_value() ? QString(*production_review_fingerprint) : extras.value(QLatin1StringView("production_review_fingerprint")).toString(fallback_); }
};

struct TimelineSourceScenesValue {
    QString groupId{};
    QString hash{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { GroupId = 0, Hash = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSourceScenesValue&) const = default;
    TimelineSourceScenesValue withGroupId(QString value) const { TimelineSourceScenesValue copy = *this; copy.groupId = std::move(value); copy.setOmitted(Field::GroupId, false); dropExtrasKey(copy.extras, QStringLiteral("groupId")); return copy; }
    TimelineSourceScenesValue withHash(QString value) const { TimelineSourceScenesValue copy = *this; copy.hash = std::move(value); copy.setOmitted(Field::Hash, false); dropExtrasKey(copy.extras, QStringLiteral("hash")); return copy; }

    static TimelineSourceScenesValue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString groupIdOr(const QString& fallback_ = {}) const { return has(Field::GroupId) ? QString(groupId) : extras.value(QLatin1StringView("groupId")).toString(fallback_); }
    QString hashOr(const QString& fallback_ = {}) const { return has(Field::Hash) ? QString(hash) : extras.value(QLatin1StringView("hash")).toString(fallback_); }
};

struct TimelineSource {
    QString lang{};
    QString code{};
    QString bakedAt{};
    QJsonValue scenes{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Lang = 0, Code = 1, BakedAt = 2, Scenes = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSource&) const = default;
    TimelineSource withLang(QString value) const { TimelineSource copy = *this; copy.lang = std::move(value); copy.setOmitted(Field::Lang, false); dropExtrasKey(copy.extras, QStringLiteral("lang")); return copy; }
    TimelineSource withCode(QString value) const { TimelineSource copy = *this; copy.code = std::move(value); copy.setOmitted(Field::Code, false); dropExtrasKey(copy.extras, QStringLiteral("code")); return copy; }
    TimelineSource withBakedAt(QString value) const { TimelineSource copy = *this; copy.bakedAt = std::move(value); copy.setOmitted(Field::BakedAt, false); dropExtrasKey(copy.extras, QStringLiteral("bakedAt")); return copy; }
    TimelineSource withScenes(QJsonValue value) const { TimelineSource copy = *this; copy.scenes = std::move(value); copy.setOmitted(Field::Scenes, false); dropExtrasKey(copy.extras, QStringLiteral("scenes")); return copy; }

    static TimelineSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString langOr(const QString& fallback_ = {}) const { return has(Field::Lang) ? QString(lang) : extras.value(QLatin1StringView("lang")).toString(fallback_); }
    QString codeOr(const QString& fallback_ = {}) const { return has(Field::Code) ? QString(code) : extras.value(QLatin1StringView("code")).toString(fallback_); }
    QString bakedAtOr(const QString& fallback_ = {}) const { return has(Field::BakedAt) ? QString(bakedAt) : extras.value(QLatin1StringView("bakedAt")).toString(fallback_); }
};

struct MediaTrackSample {
    double sourceMs{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> rotation{};
    std::optional<std::array<double, 8>> quad{};
    std::optional<QString> maskAssetId{};
    std::optional<double> confidence{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { SourceMs = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MediaTrackSample&) const = default;
    MediaTrackSample withSourceMs(double value) const { MediaTrackSample copy = *this; copy.sourceMs = std::move(value); copy.setOmitted(Field::SourceMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceMs")); return copy; }

    static MediaTrackSample fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double sourceMsOr(double fallback_ = 0) const { return has(Field::SourceMs) ? double(sourceMs) : extras.value(QLatin1StringView("sourceMs")).toDouble(fallback_); }
    double xOr(double fallback_ = 0) const { return x.has_value() ? double(*x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return y.has_value() ? double(*y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
    double widthOr(double fallback_ = 0) const { return width.has_value() ? double(*width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return height.has_value() ? double(*height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double rotationOr(double fallback_ = 0) const { return rotation.has_value() ? double(*rotation) : extras.value(QLatin1StringView("rotation")).toDouble(fallback_); }
    QString maskAssetIdOr(const QString& fallback_ = {}) const { return maskAssetId.has_value() ? QString(*maskAssetId) : extras.value(QLatin1StringView("maskAssetId")).toString(fallback_); }
    double confidenceOr(double fallback_ = 0) const { return confidence.has_value() ? double(*confidence) : extras.value(QLatin1StringView("confidence")).toDouble(fallback_); }
};

struct MediaTrackProvenance {
    std::optional<QString> provider{};
    std::optional<QString> model{};
    std::optional<QJsonValue> settings{};
    QJsonObject extras;

    bool operator==(const MediaTrackProvenance&) const = default;

    static MediaTrackProvenance fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString providerOr(const QString& fallback_ = {}) const { return provider.has_value() ? QString(*provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return model.has_value() ? QString(*model) : extras.value(QLatin1StringView("model")).toString(fallback_); }
};

struct MediaTrack {
    QString id{};
    QString clipId{};
    QString sourceAssetId{};
    QString name{};
    MediaTrackKind kind{};
    double sourceStartMs{};
    double sourceEndMs{};
    List<MediaTrackSample> samples{};
    std::optional<double> confidence{};
    MediaTrackStatus status{};
    std::optional<Box<MediaTrackProvenance>> provenance{};
    QJsonObject extras;
    std::bitset<9> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, ClipId = 1, SourceAssetId = 2, Name = 3, Kind = 4, SourceStartMs = 5, SourceEndMs = 6, Samples = 7, Status = 8 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MediaTrack&) const = default;
    MediaTrack withId(QString value) const { MediaTrack copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    MediaTrack withClipId(QString value) const { MediaTrack copy = *this; copy.clipId = std::move(value); copy.setOmitted(Field::ClipId, false); dropExtrasKey(copy.extras, QStringLiteral("clipId")); return copy; }
    MediaTrack withSourceAssetId(QString value) const { MediaTrack copy = *this; copy.sourceAssetId = std::move(value); copy.setOmitted(Field::SourceAssetId, false); dropExtrasKey(copy.extras, QStringLiteral("sourceAssetId")); return copy; }
    MediaTrack withName(QString value) const { MediaTrack copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    MediaTrack withKind(MediaTrackKind value) const { MediaTrack copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    MediaTrack withSourceStartMs(double value) const { MediaTrack copy = *this; copy.sourceStartMs = std::move(value); copy.setOmitted(Field::SourceStartMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceStartMs")); return copy; }
    MediaTrack withSourceEndMs(double value) const { MediaTrack copy = *this; copy.sourceEndMs = std::move(value); copy.setOmitted(Field::SourceEndMs, false); dropExtrasKey(copy.extras, QStringLiteral("sourceEndMs")); return copy; }
    MediaTrack withSamples(List<MediaTrackSample> value) const { MediaTrack copy = *this; copy.samples = std::move(value); copy.setOmitted(Field::Samples, false); dropExtrasKey(copy.extras, QStringLiteral("samples")); return copy; }
    MediaTrack withStatus(MediaTrackStatus value) const { MediaTrack copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }

    static MediaTrack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString clipIdOr(const QString& fallback_ = {}) const { return has(Field::ClipId) ? QString(clipId) : extras.value(QLatin1StringView("clipId")).toString(fallback_); }
    QString sourceAssetIdOr(const QString& fallback_ = {}) const { return has(Field::SourceAssetId) ? QString(sourceAssetId) : extras.value(QLatin1StringView("sourceAssetId")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double sourceStartMsOr(double fallback_ = 0) const { return has(Field::SourceStartMs) ? double(sourceStartMs) : extras.value(QLatin1StringView("sourceStartMs")).toDouble(fallback_); }
    double sourceEndMsOr(double fallback_ = 0) const { return has(Field::SourceEndMs) ? double(sourceEndMs) : extras.value(QLatin1StringView("sourceEndMs")).toDouble(fallback_); }
    double confidenceOr(double fallback_ = 0) const { return confidence.has_value() ? double(*confidence) : extras.value(QLatin1StringView("confidence")).toDouble(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(toJsonString(status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
};

struct TimelineCamera2dPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineCamera2dPosition&) const = default;
    TimelineCamera2dPosition withX(double value) const { TimelineCamera2dPosition copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    TimelineCamera2dPosition withY(double value) const { TimelineCamera2dPosition copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static TimelineCamera2dPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct TimelineCamera2dKeyframesItemPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineCamera2dKeyframesItemPosition&) const = default;
    TimelineCamera2dKeyframesItemPosition withX(double value) const { TimelineCamera2dKeyframesItemPosition copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    TimelineCamera2dKeyframesItemPosition withY(double value) const { TimelineCamera2dKeyframesItemPosition copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static TimelineCamera2dKeyframesItemPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct TimelineCamera2dKeyframesItem {
    double timeMs{};
    TimelineCamera2dKeyframesItemPosition position{};
    double depthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TimeMs = 0, Position = 1, DepthPx = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineCamera2dKeyframesItem&) const = default;
    TimelineCamera2dKeyframesItem withTimeMs(double value) const { TimelineCamera2dKeyframesItem copy = *this; copy.timeMs = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("timeMs")); return copy; }
    TimelineCamera2dKeyframesItem withPosition(TimelineCamera2dKeyframesItemPosition value) const { TimelineCamera2dKeyframesItem copy = *this; copy.position = std::move(value); copy.setOmitted(Field::Position, false); dropExtrasKey(copy.extras, QStringLiteral("position")); return copy; }
    TimelineCamera2dKeyframesItem withDepthPx(double value) const { TimelineCamera2dKeyframesItem copy = *this; copy.depthPx = std::move(value); copy.setOmitted(Field::DepthPx, false); dropExtrasKey(copy.extras, QStringLiteral("depthPx")); return copy; }

    static TimelineCamera2dKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double timeMsOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(timeMs) : extras.value(QLatin1StringView("timeMs")).toDouble(fallback_); }
    double depthPxOr(double fallback_ = 0) const { return has(Field::DepthPx) ? double(depthPx) : extras.value(QLatin1StringView("depthPx")).toDouble(fallback_); }
    double focusDepthPxOr(double fallback_ = 0) const { return focusDepthPx.has_value() ? double(*focusDepthPx) : extras.value(QLatin1StringView("focusDepthPx")).toDouble(fallback_); }
    double aperturePxOr(double fallback_ = 0) const { return aperturePx.has_value() ? double(*aperturePx) : extras.value(QLatin1StringView("aperturePx")).toDouble(fallback_); }
};

struct TimelineCamera2d {
    TimelineCamera2dPosition position{};
    double depthPx{};
    double focalLengthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    std::optional<List<TimelineCamera2dKeyframesItem>> keyframes{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Position = 0, DepthPx = 1, FocalLengthPx = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineCamera2d&) const = default;
    TimelineCamera2d withPosition(TimelineCamera2dPosition value) const { TimelineCamera2d copy = *this; copy.position = std::move(value); copy.setOmitted(Field::Position, false); dropExtrasKey(copy.extras, QStringLiteral("position")); return copy; }
    TimelineCamera2d withDepthPx(double value) const { TimelineCamera2d copy = *this; copy.depthPx = std::move(value); copy.setOmitted(Field::DepthPx, false); dropExtrasKey(copy.extras, QStringLiteral("depthPx")); return copy; }
    TimelineCamera2d withFocalLengthPx(double value) const { TimelineCamera2d copy = *this; copy.focalLengthPx = std::move(value); copy.setOmitted(Field::FocalLengthPx, false); dropExtrasKey(copy.extras, QStringLiteral("focalLengthPx")); return copy; }

    static TimelineCamera2d fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double depthPxOr(double fallback_ = 0) const { return has(Field::DepthPx) ? double(depthPx) : extras.value(QLatin1StringView("depthPx")).toDouble(fallback_); }
    double focalLengthPxOr(double fallback_ = 0) const { return has(Field::FocalLengthPx) ? double(focalLengthPx) : extras.value(QLatin1StringView("focalLengthPx")).toDouble(fallback_); }
    double focusDepthPxOr(double fallback_ = 0) const { return focusDepthPx.has_value() ? double(*focusDepthPx) : extras.value(QLatin1StringView("focusDepthPx")).toDouble(fallback_); }
    double aperturePxOr(double fallback_ = 0) const { return aperturePx.has_value() ? double(*aperturePx) : extras.value(QLatin1StringView("aperturePx")).toDouble(fallback_); }
};

struct TimelineDocument {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    Rows<TimelineTrack> tracks{};
    std::optional<List<TimelineTrackFolder>> trackFolders{};
    Rows<TimelineClip> clips{};
    List<TimelineMarker> markers{};
    std::optional<List<TimelineDocumentStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<List<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<Box<TimelineTempo>> tempo{};
    std::optional<Box<TimelineMasterChannel>> master{};
    std::optional<Box<TimelineMusic>> music{};
    std::optional<Box<TimelineSetup>> setup{};
    std::optional<Nullable<QString>> templateId{};
    std::optional<Nullable<Box<TimelineSource>>> source{};
    std::optional<List<MediaTrack>> mediaTracks{};
    std::optional<Nullable<Box<TimelineCamera2d>>> camera2d{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Tracks = 0, Clips = 1, Markers = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineDocument&) const = default;
    TimelineDocument withTracks(Rows<TimelineTrack> value) const { TimelineDocument copy = *this; copy.tracks = std::move(value); copy.setOmitted(Field::Tracks, false); dropExtrasKey(copy.extras, QStringLiteral("tracks")); return copy; }
    TimelineDocument withClips(Rows<TimelineClip> value) const { TimelineDocument copy = *this; copy.clips = std::move(value); copy.setOmitted(Field::Clips, false); dropExtrasKey(copy.extras, QStringLiteral("clips")); return copy; }
    TimelineDocument withMarkers(List<TimelineMarker> value) const { TimelineDocument copy = *this; copy.markers = std::move(value); copy.setOmitted(Field::Markers, false); dropExtrasKey(copy.extras, QStringLiteral("markers")); return copy; }

    static TimelineDocument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t workingColorSpaceVersionOr(int64_t fallback_ = 0) const { return workingColorSpaceVersion.has_value() ? int64_t(*workingColorSpaceVersion) : static_cast<int64_t>(extras.value(QLatin1StringView("workingColorSpaceVersion")).toInteger(fallback_)); }
    bool dropFrameOr(bool fallback_ = false) const { return dropFrame.has_value() ? bool(*dropFrame) : extras.value(QLatin1StringView("dropFrame")).toBool(fallback_); }
    bool scriptEnabledOr(bool fallback_ = false) const { return scriptEnabled.has_value() ? bool(*scriptEnabled) : extras.value(QLatin1StringView("scriptEnabled")).toBool(fallback_); }
    QString templateIdOr(const QString& fallback_ = {}) const { return templateId.has_value() && templateId->value.has_value() ? QString(*templateId->value) : extras.value(QLatin1StringView("templateId")).toString(fallback_); }
};

struct TimelineSequenceResponseStoryboardMaterializationsItem {
    QString boardId{};
    std::vector<QString> elementKeys{};
    std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> stage{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { BoardId = 0, ElementKeys = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TimelineSequenceResponseStoryboardMaterializationsItem&) const = default;
    TimelineSequenceResponseStoryboardMaterializationsItem withBoardId(QString value) const { TimelineSequenceResponseStoryboardMaterializationsItem copy = *this; copy.boardId = std::move(value); copy.setOmitted(Field::BoardId, false); dropExtrasKey(copy.extras, QStringLiteral("boardId")); return copy; }
    TimelineSequenceResponseStoryboardMaterializationsItem withElementKeys(std::vector<QString> value) const { TimelineSequenceResponseStoryboardMaterializationsItem copy = *this; copy.elementKeys = std::move(value); copy.setOmitted(Field::ElementKeys, false); dropExtrasKey(copy.extras, QStringLiteral("elementKeys")); return copy; }

    static TimelineSequenceResponseStoryboardMaterializationsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString boardIdOr(const QString& fallback_ = {}) const { return has(Field::BoardId) ? QString(boardId) : extras.value(QLatin1StringView("boardId")).toString(fallback_); }
    QString stageOr(const QString& fallback_ = {}) const { return stage.has_value() ? QString(toJsonString(*stage)) : extras.value(QLatin1StringView("stage")).toString(fallback_); }
};

// The fields of TimelineSequenceResponse that edits seldom write (D26). TimelineSequenceResponse holds them in
// `cold_`, so a copy of it shares them.
struct TimelineSequenceResponseCold {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    QString id{};
    QString projectId{};
    std::optional<QString> workflowId{};
    QString name{};
    double fps{};
    double width{};
    double height{};
    double durationMs{};
    std::optional<List<TimelineTrackFolder>> trackFolders{};
    std::optional<List<TimelineSequenceResponseStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<List<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<Box<TimelineTempo>> tempo{};
    std::optional<Box<TimelineMusic>> music{};
    std::optional<Box<TimelineSetup>> setup{};
    std::optional<Nullable<QString>> templateId{};
    std::optional<Nullable<Box<TimelineSource>>> source{};
    std::optional<List<MediaTrack>> mediaTracks{};
    std::optional<Nullable<Box<TimelineCamera2d>>> camera2d{};
    QString createdAt{};
    QString updatedAt{};
    std::optional<int64_t> schemaVersion{};

    bool operator==(const TimelineSequenceResponseCold&) const = default;
    // The value with each field at its default. An absent part reads it.
    static const TimelineSequenceResponseCold& empty();
};

struct TimelineSequenceResponse {
    Rows<TimelineTrack> tracks{};
    Rows<TimelineClip> clips{};
    List<TimelineMarker> markers{};
    std::optional<Box<TimelineMasterChannel>> master{};
    ColdPart<TimelineSequenceResponseCold> cold_{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, ProjectId = 1, Name = 2, Fps = 3, Width = 4, Height = 5, DurationMs = 6, Tracks = 7, Clips = 8, Markers = 9, CreatedAt = 10, UpdatedAt = 11 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    // The fields in `cold_`. Write them with `editCold([&](auto& cold) { cold.<field> = value; })`,
    // which copies a shared part first.
    const TimelineSequenceResponseCold& cold() const { return cold_.get(); }
    template <typename Fn>
    void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }
    const std::optional<int64_t>& workingColorSpaceVersion() const { return cold_.get().workingColorSpaceVersion; }
    const std::optional<bool>& dropFrame() const { return cold_.get().dropFrame; }
    const QString& id() const { return cold_.get().id; }
    const QString& projectId() const { return cold_.get().projectId; }
    const std::optional<QString>& workflowId() const { return cold_.get().workflowId; }
    const QString& name() const { return cold_.get().name; }
    const double& fps() const { return cold_.get().fps; }
    const double& width() const { return cold_.get().width; }
    const double& height() const { return cold_.get().height; }
    const double& durationMs() const { return cold_.get().durationMs; }
    const std::optional<List<TimelineTrackFolder>>& trackFolders() const { return cold_.get().trackFolders; }
    const std::optional<List<TimelineSequenceResponseStoryboardMaterializationsItem>>& storyboardMaterializations() const { return cold_.get().storyboardMaterializations; }
    const std::optional<List<TranscriptLine>>& transcript() const { return cold_.get().transcript; }
    const std::optional<bool>& scriptEnabled() const { return cold_.get().scriptEnabled; }
    const std::optional<Box<TimelineTempo>>& tempo() const { return cold_.get().tempo; }
    const std::optional<Box<TimelineMusic>>& music() const { return cold_.get().music; }
    const std::optional<Box<TimelineSetup>>& setup() const { return cold_.get().setup; }
    const std::optional<Nullable<QString>>& templateId() const { return cold_.get().templateId; }
    const std::optional<Nullable<Box<TimelineSource>>>& source() const { return cold_.get().source; }
    const std::optional<List<MediaTrack>>& mediaTracks() const { return cold_.get().mediaTracks; }
    const std::optional<Nullable<Box<TimelineCamera2d>>>& camera2d() const { return cold_.get().camera2d; }
    const QString& createdAt() const { return cold_.get().createdAt; }
    const QString& updatedAt() const { return cold_.get().updatedAt; }
    const std::optional<int64_t>& schemaVersion() const { return cold_.get().schemaVersion; }

    bool operator==(const TimelineSequenceResponse&) const = default;
    TimelineSequenceResponse withId(QString value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.id = std::move(value); }); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    TimelineSequenceResponse withProjectId(QString value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.projectId = std::move(value); }); copy.setOmitted(Field::ProjectId, false); dropExtrasKey(copy.extras, QStringLiteral("projectId")); return copy; }
    TimelineSequenceResponse withName(QString value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.name = std::move(value); }); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    TimelineSequenceResponse withFps(double value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.fps = std::move(value); }); copy.setOmitted(Field::Fps, false); dropExtrasKey(copy.extras, QStringLiteral("fps")); return copy; }
    TimelineSequenceResponse withWidth(double value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.width = std::move(value); }); copy.setOmitted(Field::Width, false); dropExtrasKey(copy.extras, QStringLiteral("width")); return copy; }
    TimelineSequenceResponse withHeight(double value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.height = std::move(value); }); copy.setOmitted(Field::Height, false); dropExtrasKey(copy.extras, QStringLiteral("height")); return copy; }
    TimelineSequenceResponse withDurationMs(double value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.durationMs = std::move(value); }); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("durationMs")); return copy; }
    TimelineSequenceResponse withTracks(Rows<TimelineTrack> value) const { TimelineSequenceResponse copy = *this; copy.tracks = std::move(value); copy.setOmitted(Field::Tracks, false); dropExtrasKey(copy.extras, QStringLiteral("tracks")); return copy; }
    TimelineSequenceResponse withClips(Rows<TimelineClip> value) const { TimelineSequenceResponse copy = *this; copy.clips = std::move(value); copy.setOmitted(Field::Clips, false); dropExtrasKey(copy.extras, QStringLiteral("clips")); return copy; }
    TimelineSequenceResponse withMarkers(List<TimelineMarker> value) const { TimelineSequenceResponse copy = *this; copy.markers = std::move(value); copy.setOmitted(Field::Markers, false); dropExtrasKey(copy.extras, QStringLiteral("markers")); return copy; }
    TimelineSequenceResponse withCreatedAt(QString value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.createdAt = std::move(value); }); copy.setOmitted(Field::CreatedAt, false); dropExtrasKey(copy.extras, QStringLiteral("createdAt")); return copy; }
    TimelineSequenceResponse withUpdatedAt(QString value) const { TimelineSequenceResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.updatedAt = std::move(value); }); copy.setOmitted(Field::UpdatedAt, false); dropExtrasKey(copy.extras, QStringLiteral("updatedAt")); return copy; }

    static TimelineSequenceResponse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t workingColorSpaceVersionOr(int64_t fallback_ = 0) const { return cold_.get().workingColorSpaceVersion.has_value() ? int64_t(*cold_.get().workingColorSpaceVersion) : static_cast<int64_t>(extras.value(QLatin1StringView("workingColorSpaceVersion")).toInteger(fallback_)); }
    bool dropFrameOr(bool fallback_ = false) const { return cold_.get().dropFrame.has_value() ? bool(*cold_.get().dropFrame) : extras.value(QLatin1StringView("dropFrame")).toBool(fallback_); }
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(cold_.get().id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString projectIdOr(const QString& fallback_ = {}) const { return has(Field::ProjectId) ? QString(cold_.get().projectId) : extras.value(QLatin1StringView("projectId")).toString(fallback_); }
    QString workflowIdOr(const QString& fallback_ = {}) const { return cold_.get().workflowId.has_value() ? QString(*cold_.get().workflowId) : extras.value(QLatin1StringView("workflowId")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(cold_.get().name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    double fpsOr(double fallback_ = 0) const { return has(Field::Fps) ? double(cold_.get().fps) : extras.value(QLatin1StringView("fps")).toDouble(fallback_); }
    double widthOr(double fallback_ = 0) const { return has(Field::Width) ? double(cold_.get().width) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return has(Field::Height) ? double(cold_.get().height) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double durationMsOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(cold_.get().durationMs) : extras.value(QLatin1StringView("durationMs")).toDouble(fallback_); }
    bool scriptEnabledOr(bool fallback_ = false) const { return cold_.get().scriptEnabled.has_value() ? bool(*cold_.get().scriptEnabled) : extras.value(QLatin1StringView("scriptEnabled")).toBool(fallback_); }
    QString templateIdOr(const QString& fallback_ = {}) const { return cold_.get().templateId.has_value() && cold_.get().templateId->value.has_value() ? QString(*cold_.get().templateId->value) : extras.value(QLatin1StringView("templateId")).toString(fallback_); }
    QString createdAtOr(const QString& fallback_ = {}) const { return has(Field::CreatedAt) ? QString(cold_.get().createdAt) : extras.value(QLatin1StringView("createdAt")).toString(fallback_); }
    QString updatedAtOr(const QString& fallback_ = {}) const { return has(Field::UpdatedAt) ? QString(cold_.get().updatedAt) : extras.value(QLatin1StringView("updatedAt")).toString(fallback_); }
    int64_t schemaVersionOr(int64_t fallback_ = 0) const { return cold_.get().schemaVersion.has_value() ? int64_t(*cold_.get().schemaVersion) : static_cast<int64_t>(extras.value(QLatin1StringView("schemaVersion")).toInteger(fallback_)); }
};

using Document = TimelineSequenceResponse;

// Shared: the UI thread, the save worker and the undo history hold one root.
using Root = std::shared_ptr<const Document>;

}  // namespace nt::schema
