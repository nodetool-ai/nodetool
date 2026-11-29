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
template <typename T> using List = immer::flex_vector<T, Memory>;
template <typename T> using Rows = immer::flex_vector<Box<T>, Memory>;

// Edit-time normalization helper for Zod `.trim()` string fields (marked `// zod: .trim()`).
// `fromJson()` intentionally preserves exact wire values without normalization;
// apply `normalizeTrimmed()` only when a value is edited.
inline QString normalizeTrimmed(const QString& value) {
    return value.trimmed();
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

    bool operator==(const TrackGainEffect&) const = default;
    TrackGainEffect withId(QString value) const { TrackGainEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackGainEffect withType(QString value) const { TrackGainEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackGainEffect withEnabled(bool value) const { TrackGainEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackGainEffect withGainDb(double value) const { TrackGainEffect copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static TrackGainEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackEq3Effect&) const = default;
    TrackEq3Effect withId(QString value) const { TrackEq3Effect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackEq3Effect withType(QString value) const { TrackEq3Effect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackEq3Effect withEnabled(bool value) const { TrackEq3Effect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackEq3Effect withLowFreq(double value) const { TrackEq3Effect copy = *this; copy.lowFreq = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackEq3Effect withLowGainDb(double value) const { TrackEq3Effect copy = *this; copy.lowGainDb = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TrackEq3Effect withMidFreq(double value) const { TrackEq3Effect copy = *this; copy.midFreq = std::move(value); copy.omittedFields_.reset(5); return copy; }
    TrackEq3Effect withMidQ(double value) const { TrackEq3Effect copy = *this; copy.midQ = std::move(value); copy.omittedFields_.reset(6); return copy; }
    TrackEq3Effect withMidGainDb(double value) const { TrackEq3Effect copy = *this; copy.midGainDb = std::move(value); copy.omittedFields_.reset(7); return copy; }
    TrackEq3Effect withHighFreq(double value) const { TrackEq3Effect copy = *this; copy.highFreq = std::move(value); copy.omittedFields_.reset(8); return copy; }
    TrackEq3Effect withHighGainDb(double value) const { TrackEq3Effect copy = *this; copy.highGainDb = std::move(value); copy.omittedFields_.reset(9); return copy; }

    static TrackEq3Effect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackFilterEffect&) const = default;
    TrackFilterEffect withId(QString value) const { TrackFilterEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackFilterEffect withType(QString value) const { TrackFilterEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackFilterEffect withEnabled(bool value) const { TrackFilterEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackFilterEffect withMode(TrackFilterEffectMode value) const { TrackFilterEffect copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackFilterEffect withFrequency(double value) const { TrackFilterEffect copy = *this; copy.frequency = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TrackFilterEffect withQ(double value) const { TrackFilterEffect copy = *this; copy.q = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static TrackFilterEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackCompressorEffect&) const = default;
    TrackCompressorEffect withId(QString value) const { TrackCompressorEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackCompressorEffect withType(QString value) const { TrackCompressorEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackCompressorEffect withEnabled(bool value) const { TrackCompressorEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackCompressorEffect withThresholdDb(double value) const { TrackCompressorEffect copy = *this; copy.thresholdDb = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackCompressorEffect withRatio(double value) const { TrackCompressorEffect copy = *this; copy.ratio = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TrackCompressorEffect withAttackMs(double value) const { TrackCompressorEffect copy = *this; copy.attackMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    TrackCompressorEffect withReleaseMs(double value) const { TrackCompressorEffect copy = *this; copy.releaseMs = std::move(value); copy.omittedFields_.reset(6); return copy; }
    TrackCompressorEffect withKneeDb(double value) const { TrackCompressorEffect copy = *this; copy.kneeDb = std::move(value); copy.omittedFields_.reset(7); return copy; }

    static TrackCompressorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackFableEffect {
    QString id{};
    QString type{};
    bool enabled{};
    TrackFableEffectKind kind{};
    QJsonValue params{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const TrackFableEffect&) const = default;
    TrackFableEffect withId(QString value) const { TrackFableEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackFableEffect withType(QString value) const { TrackFableEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackFableEffect withEnabled(bool value) const { TrackFableEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackFableEffect withKind(TrackFableEffectKind value) const { TrackFableEffect copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackFableEffect withParams(QJsonValue value) const { TrackFableEffect copy = *this; copy.params = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static TrackFableEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct VstPluginRef {
    QString uid{};
    QString name{};
    QString vendor{};
    QString path{};
    std::optional<VstPluginFormat> format{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const VstPluginRef&) const = default;
    VstPluginRef withUid(QString value) const { VstPluginRef copy = *this; copy.uid = std::move(value); copy.omittedFields_.reset(0); return copy; }
    VstPluginRef withName(QString value) const { VstPluginRef copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(1); return copy; }
    VstPluginRef withVendor(QString value) const { VstPluginRef copy = *this; copy.vendor = std::move(value); copy.omittedFields_.reset(2); return copy; }
    VstPluginRef withPath(QString value) const { VstPluginRef copy = *this; copy.path = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static VstPluginRef fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackVstEffect&) const = default;
    TrackVstEffect withId(QString value) const { TrackVstEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackVstEffect withType(QString value) const { TrackVstEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackVstEffect withEnabled(bool value) const { TrackVstEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackVstEffect withPlugin(std::optional<Box<VstPluginRef>> value) const { TrackVstEffect copy = *this; copy.plugin = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackVstEffect withState(std::optional<QString> value) const { TrackVstEffect copy = *this; if (!value.has_value()) { copy.state = std::nullopt; } else if (!copy.state.has_value() || copy.state->get() != *value) { copy.state = Box<QString>(std::move(*value)); } copy.omittedFields_.reset(4); return copy; }
    TrackVstEffect withState(const Box<QString>& value) const { TrackVstEffect copy = *this; if (!copy.state.has_value() || copy.state->get() != value.get()) { copy.state = value; } copy.omittedFields_.reset(4); return copy; }
    TrackVstEffect withWet(double value) const { TrackVstEffect copy = *this; copy.wet = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static TrackVstEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackColorCorrectionEffect&) const = default;
    TrackColorCorrectionEffect withId(QString value) const { TrackColorCorrectionEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackColorCorrectionEffect withType(QString value) const { TrackColorCorrectionEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackColorCorrectionEffect withEnabled(bool value) const { TrackColorCorrectionEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackColorCorrectionEffect withBrightness(double value) const { TrackColorCorrectionEffect copy = *this; copy.brightness = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackColorCorrectionEffect withContrast(double value) const { TrackColorCorrectionEffect copy = *this; copy.contrast = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TrackColorCorrectionEffect withSaturation(double value) const { TrackColorCorrectionEffect copy = *this; copy.saturation = std::move(value); copy.omittedFields_.reset(5); return copy; }
    TrackColorCorrectionEffect withHue(double value) const { TrackColorCorrectionEffect copy = *this; copy.hue = std::move(value); copy.omittedFields_.reset(6); return copy; }
    TrackColorCorrectionEffect withTemperature(double value) const { TrackColorCorrectionEffect copy = *this; copy.temperature = std::move(value); copy.omittedFields_.reset(7); return copy; }
    TrackColorCorrectionEffect withTint(double value) const { TrackColorCorrectionEffect copy = *this; copy.tint = std::move(value); copy.omittedFields_.reset(8); return copy; }
    TrackColorCorrectionEffect withShadows(double value) const { TrackColorCorrectionEffect copy = *this; copy.shadows = std::move(value); copy.omittedFields_.reset(9); return copy; }
    TrackColorCorrectionEffect withHighlights(double value) const { TrackColorCorrectionEffect copy = *this; copy.highlights = std::move(value); copy.omittedFields_.reset(10); return copy; }

    static TrackColorCorrectionEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackVideoBlurEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const TrackVideoBlurEffect&) const = default;
    TrackVideoBlurEffect withId(QString value) const { TrackVideoBlurEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackVideoBlurEffect withType(QString value) const { TrackVideoBlurEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackVideoBlurEffect withEnabled(bool value) const { TrackVideoBlurEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackVideoBlurEffect withRadius(double value) const { TrackVideoBlurEffect copy = *this; copy.radius = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static TrackVideoBlurEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackSharpenEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    double threshold{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const TrackSharpenEffect&) const = default;
    TrackSharpenEffect withId(QString value) const { TrackSharpenEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackSharpenEffect withType(QString value) const { TrackSharpenEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackSharpenEffect withEnabled(bool value) const { TrackSharpenEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackSharpenEffect withAmount(double value) const { TrackSharpenEffect copy = *this; copy.amount = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackSharpenEffect withThreshold(double value) const { TrackSharpenEffect copy = *this; copy.threshold = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static TrackSharpenEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackVignetteEffect&) const = default;
    TrackVignetteEffect withId(QString value) const { TrackVignetteEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackVignetteEffect withType(QString value) const { TrackVignetteEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackVignetteEffect withEnabled(bool value) const { TrackVignetteEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackVignetteEffect withIntensity(double value) const { TrackVignetteEffect copy = *this; copy.intensity = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackVignetteEffect withRadius(double value) const { TrackVignetteEffect copy = *this; copy.radius = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TrackVignetteEffect withSoftness(double value) const { TrackVignetteEffect copy = *this; copy.softness = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static TrackVignetteEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackChromaKeyEffect&) const = default;
    TrackChromaKeyEffect withId(QString value) const { TrackChromaKeyEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackChromaKeyEffect withType(QString value) const { TrackChromaKeyEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TrackChromaKeyEffect withEnabled(bool value) const { TrackChromaKeyEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TrackChromaKeyEffect withKeyColor(QString value) const { TrackChromaKeyEffect copy = *this; copy.keyColor = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TrackChromaKeyEffect withTolerance(double value) const { TrackChromaKeyEffect copy = *this; copy.tolerance = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TrackChromaKeyEffect withSoftness(double value) const { TrackChromaKeyEffect copy = *this; copy.softness = std::move(value); copy.omittedFields_.reset(5); return copy; }
    TrackChromaKeyEffect withSpill(double value) const { TrackChromaKeyEffect copy = *this; copy.spill = std::move(value); copy.omittedFields_.reset(6); return copy; }

    static TrackChromaKeyEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const JuceMidiInstrument&) const = default;
    JuceMidiInstrument withType(QString value) const { JuceMidiInstrument copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    JuceMidiInstrument withDevice(JuceMidiInstrumentDevice value) const { JuceMidiInstrument copy = *this; copy.device = std::move(value); copy.omittedFields_.reset(1); return copy; }
    JuceMidiInstrument withState(QString value) const { JuceMidiInstrument copy = *this; if (copy.state.get() != value) { copy.state = Box<QString>(std::move(value)); } copy.omittedFields_.reset(2); return copy; }
    JuceMidiInstrument withState(const Box<QString>& value) const { JuceMidiInstrument copy = *this; if (copy.state.get() != value.get()) { copy.state = value; } copy.omittedFields_.reset(2); return copy; }
    JuceMidiInstrument withGainDb(double value) const { JuceMidiInstrument copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static JuceMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const SamplerZone&) const = default;
    SamplerZone withId(QString value) const { SamplerZone copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    SamplerZone withName(QString value) const { SamplerZone copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(1); return copy; }
    SamplerZone withAssetId(QString value) const { SamplerZone copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    SamplerZone withRootNote(int64_t value) const { SamplerZone copy = *this; copy.rootNote = std::move(value); copy.omittedFields_.reset(3); return copy; }
    SamplerZone withLowNote(int64_t value) const { SamplerZone copy = *this; copy.lowNote = std::move(value); copy.omittedFields_.reset(4); return copy; }
    SamplerZone withHighNote(int64_t value) const { SamplerZone copy = *this; copy.highNote = std::move(value); copy.omittedFields_.reset(5); return copy; }
    SamplerZone withGainDb(double value) const { SamplerZone copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(6); return copy; }

    static SamplerZone fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const SamplerMidiInstrument&) const = default;
    SamplerMidiInstrument withType(QString value) const { SamplerMidiInstrument copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    SamplerMidiInstrument withZones(List<SamplerZone> value) const { SamplerMidiInstrument copy = *this; copy.zones = std::move(value); copy.omittedFields_.reset(1); return copy; }
    SamplerMidiInstrument withOneShot(bool value) const { SamplerMidiInstrument copy = *this; copy.oneShot = std::move(value); copy.omittedFields_.reset(2); return copy; }
    SamplerMidiInstrument withAttackMs(double value) const { SamplerMidiInstrument copy = *this; copy.attackMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    SamplerMidiInstrument withReleaseMs(double value) const { SamplerMidiInstrument copy = *this; copy.releaseMs = std::move(value); copy.omittedFields_.reset(4); return copy; }
    SamplerMidiInstrument withGainDb(double value) const { SamplerMidiInstrument copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static SamplerMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ModalMidiInstrument&) const = default;
    ModalMidiInstrument withType(QString value) const { ModalMidiInstrument copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ModalMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct VstMidiInstrument {
    QString type{};
    std::optional<Box<VstPluginRef>> plugin{};
    std::optional<Box<QString>> state{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const VstMidiInstrument&) const = default;
    VstMidiInstrument withType(QString value) const { VstMidiInstrument copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    VstMidiInstrument withPlugin(std::optional<Box<VstPluginRef>> value) const { VstMidiInstrument copy = *this; copy.plugin = std::move(value); copy.omittedFields_.reset(1); return copy; }
    VstMidiInstrument withState(std::optional<QString> value) const { VstMidiInstrument copy = *this; if (!value.has_value()) { copy.state = std::nullopt; } else if (!copy.state.has_value() || copy.state->get() != *value) { copy.state = Box<QString>(std::move(*value)); } copy.omittedFields_.reset(2); return copy; }
    VstMidiInstrument withState(const Box<QString>& value) const { VstMidiInstrument copy = *this; if (!copy.state.has_value() || copy.state->get() != value.get()) { copy.state = value; } copy.omittedFields_.reset(2); return copy; }
    VstMidiInstrument withGainDb(double value) const { VstMidiInstrument copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static VstMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MidiInstrumentSubtractive&) const = default;
    MidiInstrumentSubtractive withType(QString value) const { MidiInstrumentSubtractive copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiInstrumentSubtractive withWaveform(MidiInstrumentSubtractiveWaveform value) const { MidiInstrumentSubtractive copy = *this; copy.waveform = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiInstrumentSubtractive withAttackMs(double value) const { MidiInstrumentSubtractive copy = *this; copy.attackMs = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MidiInstrumentSubtractive withDecayMs(double value) const { MidiInstrumentSubtractive copy = *this; copy.decayMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MidiInstrumentSubtractive withSustain(double value) const { MidiInstrumentSubtractive copy = *this; copy.sustain = std::move(value); copy.omittedFields_.reset(4); return copy; }
    MidiInstrumentSubtractive withReleaseMs(double value) const { MidiInstrumentSubtractive copy = *this; copy.releaseMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    MidiInstrumentSubtractive withCutoffHz(double value) const { MidiInstrumentSubtractive copy = *this; copy.cutoffHz = std::move(value); copy.omittedFields_.reset(6); return copy; }
    MidiInstrumentSubtractive withResonance(double value) const { MidiInstrumentSubtractive copy = *this; copy.resonance = std::move(value); copy.omittedFields_.reset(7); return copy; }
    MidiInstrumentSubtractive withGainDb(double value) const { MidiInstrumentSubtractive copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(8); return copy; }

    static MidiInstrumentSubtractive fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const WavetableOscillator&) const = default;
    WavetableOscillator withTable(MidiWavetableName value) const { WavetableOscillator copy = *this; copy.table = std::move(value); copy.omittedFields_.reset(0); return copy; }
    WavetableOscillator withPosition(double value) const { WavetableOscillator copy = *this; copy.position = std::move(value); copy.omittedFields_.reset(1); return copy; }
    WavetableOscillator withSemitones(double value) const { WavetableOscillator copy = *this; copy.semitones = std::move(value); copy.omittedFields_.reset(2); return copy; }
    WavetableOscillator withFine(double value) const { WavetableOscillator copy = *this; copy.fine = std::move(value); copy.omittedFields_.reset(3); return copy; }
    WavetableOscillator withLevel(double value) const { WavetableOscillator copy = *this; copy.level = std::move(value); copy.omittedFields_.reset(4); return copy; }
    WavetableOscillator withUnison(int64_t value) const { WavetableOscillator copy = *this; copy.unison = std::move(value); copy.omittedFields_.reset(5); return copy; }
    WavetableOscillator withDetune(double value) const { WavetableOscillator copy = *this; copy.detune = std::move(value); copy.omittedFields_.reset(6); return copy; }

    static WavetableOscillator fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MidiEnvelope {
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const MidiEnvelope&) const = default;
    MidiEnvelope withAttackMs(double value) const { MidiEnvelope copy = *this; copy.attackMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiEnvelope withDecayMs(double value) const { MidiEnvelope copy = *this; copy.decayMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiEnvelope withSustain(double value) const { MidiEnvelope copy = *this; copy.sustain = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MidiEnvelope withReleaseMs(double value) const { MidiEnvelope copy = *this; copy.releaseMs = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static MidiEnvelope fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MidiInstrumentWavetable&) const = default;
    MidiInstrumentWavetable withType(QString value) const { MidiInstrumentWavetable copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiInstrumentWavetable withOscA(WavetableOscillator value) const { MidiInstrumentWavetable copy = *this; copy.oscA = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiInstrumentWavetable withOscB(WavetableOscillator value) const { MidiInstrumentWavetable copy = *this; copy.oscB = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MidiInstrumentWavetable withSubLevel(double value) const { MidiInstrumentWavetable copy = *this; copy.subLevel = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MidiInstrumentWavetable withSubOctave(int64_t value) const { MidiInstrumentWavetable copy = *this; copy.subOctave = std::move(value); copy.omittedFields_.reset(4); return copy; }
    MidiInstrumentWavetable withNoiseLevel(double value) const { MidiInstrumentWavetable copy = *this; copy.noiseLevel = std::move(value); copy.omittedFields_.reset(5); return copy; }
    MidiInstrumentWavetable withFilterType(MidiFilterType value) const { MidiInstrumentWavetable copy = *this; copy.filterType = std::move(value); copy.omittedFields_.reset(6); return copy; }
    MidiInstrumentWavetable withCutoffHz(double value) const { MidiInstrumentWavetable copy = *this; copy.cutoffHz = std::move(value); copy.omittedFields_.reset(7); return copy; }
    MidiInstrumentWavetable withResonance(double value) const { MidiInstrumentWavetable copy = *this; copy.resonance = std::move(value); copy.omittedFields_.reset(8); return copy; }
    MidiInstrumentWavetable withDrive(double value) const { MidiInstrumentWavetable copy = *this; copy.drive = std::move(value); copy.omittedFields_.reset(9); return copy; }
    MidiInstrumentWavetable withFilterEnvAmount(double value) const { MidiInstrumentWavetable copy = *this; copy.filterEnvAmount = std::move(value); copy.omittedFields_.reset(10); return copy; }
    MidiInstrumentWavetable withKeyTrack(double value) const { MidiInstrumentWavetable copy = *this; copy.keyTrack = std::move(value); copy.omittedFields_.reset(11); return copy; }
    MidiInstrumentWavetable withAmpEnv(MidiEnvelope value) const { MidiInstrumentWavetable copy = *this; copy.ampEnv = std::move(value); copy.omittedFields_.reset(12); return copy; }
    MidiInstrumentWavetable withModEnv(MidiEnvelope value) const { MidiInstrumentWavetable copy = *this; copy.modEnv = std::move(value); copy.omittedFields_.reset(13); return copy; }
    MidiInstrumentWavetable withGainDb(double value) const { MidiInstrumentWavetable copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(14); return copy; }

    static MidiInstrumentWavetable fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MidiInstrumentBass&) const = default;
    MidiInstrumentBass withType(QString value) const { MidiInstrumentBass copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiInstrumentBass withTable(MidiWavetableName value) const { MidiInstrumentBass copy = *this; copy.table = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiInstrumentBass withPosition(double value) const { MidiInstrumentBass copy = *this; copy.position = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MidiInstrumentBass withSemitones(double value) const { MidiInstrumentBass copy = *this; copy.semitones = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MidiInstrumentBass withSubShape(MidiInstrumentBassSubShape value) const { MidiInstrumentBass copy = *this; copy.subShape = std::move(value); copy.omittedFields_.reset(4); return copy; }
    MidiInstrumentBass withSubOctave(int64_t value) const { MidiInstrumentBass copy = *this; copy.subOctave = std::move(value); copy.omittedFields_.reset(5); return copy; }
    MidiInstrumentBass withSubLevel(double value) const { MidiInstrumentBass copy = *this; copy.subLevel = std::move(value); copy.omittedFields_.reset(6); return copy; }
    MidiInstrumentBass withFilterType(MidiFilterType value) const { MidiInstrumentBass copy = *this; copy.filterType = std::move(value); copy.omittedFields_.reset(7); return copy; }
    MidiInstrumentBass withCutoffHz(double value) const { MidiInstrumentBass copy = *this; copy.cutoffHz = std::move(value); copy.omittedFields_.reset(8); return copy; }
    MidiInstrumentBass withResonance(double value) const { MidiInstrumentBass copy = *this; copy.resonance = std::move(value); copy.omittedFields_.reset(9); return copy; }
    MidiInstrumentBass withDrive(double value) const { MidiInstrumentBass copy = *this; copy.drive = std::move(value); copy.omittedFields_.reset(10); return copy; }
    MidiInstrumentBass withFilterEnvAmount(double value) const { MidiInstrumentBass copy = *this; copy.filterEnvAmount = std::move(value); copy.omittedFields_.reset(11); return copy; }
    MidiInstrumentBass withKeyTrack(double value) const { MidiInstrumentBass copy = *this; copy.keyTrack = std::move(value); copy.omittedFields_.reset(12); return copy; }
    MidiInstrumentBass withFilterAttackMs(double value) const { MidiInstrumentBass copy = *this; copy.filterAttackMs = std::move(value); copy.omittedFields_.reset(13); return copy; }
    MidiInstrumentBass withFilterDecayMs(double value) const { MidiInstrumentBass copy = *this; copy.filterDecayMs = std::move(value); copy.omittedFields_.reset(14); return copy; }
    MidiInstrumentBass withAmpEnv(MidiEnvelope value) const { MidiInstrumentBass copy = *this; copy.ampEnv = std::move(value); copy.omittedFields_.reset(15); return copy; }
    MidiInstrumentBass withAccentAmount(double value) const { MidiInstrumentBass copy = *this; copy.accentAmount = std::move(value); copy.omittedFields_.reset(16); return copy; }
    MidiInstrumentBass withAccentVelocity(int64_t value) const { MidiInstrumentBass copy = *this; copy.accentVelocity = std::move(value); copy.omittedFields_.reset(17); return copy; }
    MidiInstrumentBass withSlideMs(double value) const { MidiInstrumentBass copy = *this; copy.slideMs = std::move(value); copy.omittedFields_.reset(18); return copy; }
    MidiInstrumentBass withGainDb(double value) const { MidiInstrumentBass copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(19); return copy; }

    static MidiInstrumentBass fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const DrumPadFilter&) const = default;
    DrumPadFilter withType(MidiFilterType value) const { DrumPadFilter copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    DrumPadFilter withCutoffHz(double value) const { DrumPadFilter copy = *this; copy.cutoffHz = std::move(value); copy.omittedFields_.reset(1); return copy; }
    DrumPadFilter withResonance(double value) const { DrumPadFilter copy = *this; copy.resonance = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static DrumPadFilter fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const DrumPad&) const = default;
    DrumPad withName(QString value) const { DrumPad copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(0); return copy; }
    DrumPad withTable(DrumPadTable value) const { DrumPad copy = *this; copy.table = std::move(value); copy.omittedFields_.reset(1); return copy; }
    DrumPad withPosition(double value) const { DrumPad copy = *this; copy.position = std::move(value); copy.omittedFields_.reset(2); return copy; }
    DrumPad withSemitones(double value) const { DrumPad copy = *this; copy.semitones = std::move(value); copy.omittedFields_.reset(3); return copy; }
    DrumPad withPitchEnvAmount(double value) const { DrumPad copy = *this; copy.pitchEnvAmount = std::move(value); copy.omittedFields_.reset(4); return copy; }
    DrumPad withPitchEnvDecayMs(double value) const { DrumPad copy = *this; copy.pitchEnvDecayMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    DrumPad withNoiseLevel(double value) const { DrumPad copy = *this; copy.noiseLevel = std::move(value); copy.omittedFields_.reset(6); return copy; }
    DrumPad withNoiseColor(double value) const { DrumPad copy = *this; copy.noiseColor = std::move(value); copy.omittedFields_.reset(7); return copy; }
    DrumPad withRingHz(double value) const { DrumPad copy = *this; copy.ringHz = std::move(value); copy.omittedFields_.reset(8); return copy; }
    DrumPad withRingMix(double value) const { DrumPad copy = *this; copy.ringMix = std::move(value); copy.omittedFields_.reset(9); return copy; }
    DrumPad withAttackMs(double value) const { DrumPad copy = *this; copy.attackMs = std::move(value); copy.omittedFields_.reset(10); return copy; }
    DrumPad withHoldMs(double value) const { DrumPad copy = *this; copy.holdMs = std::move(value); copy.omittedFields_.reset(11); return copy; }
    DrumPad withDecayMs(double value) const { DrumPad copy = *this; copy.decayMs = std::move(value); copy.omittedFields_.reset(12); return copy; }
    DrumPad withCurve(double value) const { DrumPad copy = *this; copy.curve = std::move(value); copy.omittedFields_.reset(13); return copy; }
    DrumPad withFilter(std::optional<Box<DrumPadFilter>> value) const { DrumPad copy = *this; copy.filter = std::move(value); copy.omittedFields_.reset(14); return copy; }
    DrumPad withLevel(double value) const { DrumPad copy = *this; copy.level = std::move(value); copy.omittedFields_.reset(15); return copy; }
    DrumPad withVelocityToLevel(double value) const { DrumPad copy = *this; copy.velocityToLevel = std::move(value); copy.omittedFields_.reset(16); return copy; }

    static DrumPad fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MidiInstrumentDrum&) const = default;
    MidiInstrumentDrum withType(QString value) const { MidiInstrumentDrum copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiInstrumentDrum withBaseNote(int64_t value) const { MidiInstrumentDrum copy = *this; copy.baseNote = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiInstrumentDrum withPads(List<DrumPad> value) const { MidiInstrumentDrum copy = *this; copy.pads = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MidiInstrumentDrum withGainDb(double value) const { MidiInstrumentDrum copy = *this; copy.gainDb = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static MidiInstrumentDrum fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineChord&) const = default;
    TimelineChord withId(QString value) const { TimelineChord copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineChord withStartTick(int64_t value) const { TimelineChord copy = *this; copy.startTick = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineChord withDurationTick(int64_t value) const { TimelineChord copy = *this; copy.durationTick = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineChord withRoot(int64_t value) const { TimelineChord copy = *this; copy.root = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TimelineChord withQuality(ChordQuality value) const { TimelineChord copy = *this; copy.quality = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TimelineChord withInversion(int64_t value) const { TimelineChord copy = *this; copy.inversion = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static TimelineChord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationTargetMixer {
    QString kind{};
    AutomationTargetMixerParam param{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutomationTargetMixer&) const = default;
    AutomationTargetMixer withKind(QString value) const { AutomationTargetMixer copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AutomationTargetMixer withParam(AutomationTargetMixerParam value) const { AutomationTargetMixer copy = *this; copy.param = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static AutomationTargetMixer fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationTargetDevice {
    QString kind{};
    QString deviceId{};
    QString param{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const AutomationTargetDevice&) const = default;
    AutomationTargetDevice withKind(QString value) const { AutomationTargetDevice copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AutomationTargetDevice withDeviceId(QString value) const { AutomationTargetDevice copy = *this; copy.deviceId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    AutomationTargetDevice withParam(QString value) const { AutomationTargetDevice copy = *this; copy.param = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static AutomationTargetDevice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationTargetClip {
    QString kind{};
    QString property{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutomationTargetClip&) const = default;
    AutomationTargetClip withKind(QString value) const { AutomationTargetClip copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AutomationTargetClip withProperty(QString value) const { AutomationTargetClip copy = *this; copy.property = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static AutomationTargetClip fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const AutomationLanePointsItem&) const = default;
    AutomationLanePointsItem withTimeMs(double value) const { AutomationLanePointsItem copy = *this; copy.timeMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AutomationLanePointsItem withValue(double value) const { AutomationLanePointsItem copy = *this; copy.value = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static AutomationLanePointsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationLane {
    QString id{};
    AutomationTarget target{};
    List<AutomationLanePointsItem> points{};
    std::optional<bool> enabled{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const AutomationLane&) const = default;
    AutomationLane withId(QString value) const { AutomationLane copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AutomationLane withTarget(AutomationTarget value) const { AutomationLane copy = *this; copy.target = std::move(value); copy.omittedFields_.reset(1); return copy; }
    AutomationLane withPoints(List<AutomationLanePointsItem> value) const { AutomationLane copy = *this; copy.points = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static AutomationLane fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepKey {
    int64_t tonic{};
    StepKeyMode mode{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepKey&) const = default;
    StepKey withTonic(int64_t value) const { StepKey copy = *this; copy.tonic = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepKey withMode(StepKeyMode value) const { StepKey copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static StepKey fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentNote {
    QString type{};
    int64_t pitch{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentNote&) const = default;
    StepRowAssignmentNote withType(QString value) const { StepRowAssignmentNote copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepRowAssignmentNote withPitch(int64_t value) const { StepRowAssignmentNote copy = *this; copy.pitch = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static StepRowAssignmentNote fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentMelodic {
    QString type{};
    int64_t pitch{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentMelodic&) const = default;
    StepRowAssignmentMelodic withType(QString value) const { StepRowAssignmentMelodic copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepRowAssignmentMelodic withPitch(int64_t value) const { StepRowAssignmentMelodic copy = *this; copy.pitch = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static StepRowAssignmentMelodic fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentKit {
    QString type{};
    int64_t pad{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentKit&) const = default;
    StepRowAssignmentKit withType(QString value) const { StepRowAssignmentKit copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepRowAssignmentKit withPad(int64_t value) const { StepRowAssignmentKit copy = *this; copy.pad = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static StepRowAssignmentKit fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentDegree {
    QString type{};
    StepDegree degree{};
    int64_t octave{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const StepRowAssignmentDegree&) const = default;
    StepRowAssignmentDegree withType(QString value) const { StepRowAssignmentDegree copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepRowAssignmentDegree withDegree(StepDegree value) const { StepRowAssignmentDegree copy = *this; copy.degree = std::move(value); copy.omittedFields_.reset(1); return copy; }
    StepRowAssignmentDegree withOctave(int64_t value) const { StepRowAssignmentDegree copy = *this; copy.octave = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static StepRowAssignmentDegree fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetCc {
    QString kind{};
    int64_t cc{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepAutomationTargetCc&) const = default;
    StepAutomationTargetCc withKind(QString value) const { StepAutomationTargetCc copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepAutomationTargetCc withCc(int64_t value) const { StepAutomationTargetCc copy = *this; copy.cc = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static StepAutomationTargetCc fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetPitchBend {
    QString kind{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepAutomationTargetPitchBend&) const = default;
    StepAutomationTargetPitchBend withKind(QString value) const { StepAutomationTargetPitchBend copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static StepAutomationTargetPitchBend fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetChannelPressure {
    QString kind{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepAutomationTargetChannelPressure&) const = default;
    StepAutomationTargetChannelPressure withKind(QString value) const { StepAutomationTargetChannelPressure copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static StepAutomationTargetChannelPressure fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetDevice {
    QString kind{};
    QString deviceId{};
    QString param{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const StepAutomationTargetDevice&) const = default;
    StepAutomationTargetDevice withKind(QString value) const { StepAutomationTargetDevice copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepAutomationTargetDevice withDeviceId(QString value) const { StepAutomationTargetDevice copy = *this; copy.deviceId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    StepAutomationTargetDevice withParam(QString value) const { StepAutomationTargetDevice copy = *this; copy.param = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static StepAutomationTargetDevice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using StepAutomationTarget = std::variant<StepAutomationTargetCc, StepAutomationTargetPitchBend, StepAutomationTargetChannelPressure, StepAutomationTargetDevice, QJsonValue>;
StepAutomationTarget fromJson_StepAutomationTarget(const QJsonValue& val);
QJsonValue toJson_StepAutomationTarget(const StepAutomationTarget& val);

struct StepRowAssignmentAutomation {
    QString type{};
    StepAutomationTarget target{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentAutomation&) const = default;
    StepRowAssignmentAutomation withType(QString value) const { StepRowAssignmentAutomation copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepRowAssignmentAutomation withTarget(StepAutomationTarget value) const { StepRowAssignmentAutomation copy = *this; copy.target = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static StepRowAssignmentAutomation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using StepRowAssignment = std::variant<StepRowAssignmentNote, StepRowAssignmentMelodic, StepRowAssignmentKit, StepRowAssignmentDegree, StepRowAssignmentAutomation, QJsonValue>;
StepRowAssignment fromJson_StepRowAssignment(const QJsonValue& val);
QJsonValue toJson_StepRowAssignment(const StepRowAssignment& val);

struct StepConditionAlways {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepConditionAlways&) const = default;
    StepConditionAlways withType(QString value) const { StepConditionAlways copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static StepConditionAlways fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepConditionRecurrence {
    QString type{};
    int64_t iteration{};
    int64_t cycles{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const StepConditionRecurrence&) const = default;
    StepConditionRecurrence withType(QString value) const { StepConditionRecurrence copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepConditionRecurrence withIteration(int64_t value) const { StepConditionRecurrence copy = *this; copy.iteration = std::move(value); copy.omittedFields_.reset(1); return copy; }
    StepConditionRecurrence withCycles(int64_t value) const { StepConditionRecurrence copy = *this; copy.cycles = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static StepConditionRecurrence fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepConditionFirst {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepConditionFirst&) const = default;
    StepConditionFirst withType(QString value) const { StepConditionFirst copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static StepConditionFirst fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepConditionLast {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepConditionLast&) const = default;
    StepConditionLast withType(QString value) const { StepConditionLast copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static StepConditionLast fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const StepRow&) const = default;
    StepRow withId(QString value) const { StepRow copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepRow withAssignment(StepRowAssignment value) const { StepRow copy = *this; copy.assignment = std::move(value); copy.omittedFields_.reset(1); return copy; }
    StepRow withMute(bool value) const { StepRow copy = *this; copy.mute = std::move(value); copy.omittedFields_.reset(2); return copy; }
    StepRow withSolo(bool value) const { StepRow copy = *this; copy.solo = std::move(value); copy.omittedFields_.reset(3); return copy; }
    StepRow withLengthSteps(int64_t value) const { StepRow copy = *this; copy.lengthSteps = std::move(value); copy.omittedFields_.reset(4); return copy; }
    StepRow withLoopStart(int64_t value) const { StepRow copy = *this; copy.loopStart = std::move(value); copy.omittedFields_.reset(5); return copy; }
    StepRow withLoopEnd(int64_t value) const { StepRow copy = *this; copy.loopEnd = std::move(value); copy.omittedFields_.reset(6); return copy; }
    StepRow withStepRate(StepRate value) const { StepRow copy = *this; copy.stepRate = std::move(value); copy.omittedFields_.reset(7); return copy; }
    StepRow withPlayback(StepPlaybackMode value) const { StepRow copy = *this; copy.playback = std::move(value); copy.omittedFields_.reset(8); return copy; }
    StepRow withMidiChannel(int64_t value) const { StepRow copy = *this; copy.midiChannel = std::move(value); copy.omittedFields_.reset(9); return copy; }
    StepRow withAutomationMode(StepAutomationMode value) const { StepRow copy = *this; copy.automationMode = std::move(value); copy.omittedFields_.reset(10); return copy; }
    StepRow withSubrows(std::vector<StepEditMode> value) const { StepRow copy = *this; copy.subrows = std::move(value); copy.omittedFields_.reset(11); return copy; }
    StepRow withSteps(List<StepCell> value) const { StepRow copy = *this; copy.steps = std::move(value); copy.omittedFields_.reset(12); return copy; }

    static StepRow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const StepPattern&) const = default;
    StepPattern withVersion(int64_t value) const { StepPattern copy = *this; copy.version = std::move(value); copy.omittedFields_.reset(0); return copy; }
    StepPattern withSeed(int64_t value) const { StepPattern copy = *this; copy.seed = std::move(value); copy.omittedFields_.reset(1); return copy; }
    StepPattern withLengthSteps(int64_t value) const { StepPattern copy = *this; copy.lengthSteps = std::move(value); copy.omittedFields_.reset(2); return copy; }
    StepPattern withStepRate(StepRate value) const { StepPattern copy = *this; copy.stepRate = std::move(value); copy.omittedFields_.reset(3); return copy; }
    StepPattern withPlayback(StepPlaybackMode value) const { StepPattern copy = *this; copy.playback = std::move(value); copy.omittedFields_.reset(4); return copy; }
    StepPattern withLegato(bool value) const { StepPattern copy = *this; copy.legato = std::move(value); copy.omittedFields_.reset(5); return copy; }
    StepPattern withSwing(int64_t value) const { StepPattern copy = *this; copy.swing = std::move(value); copy.omittedFields_.reset(6); return copy; }
    StepPattern withSwingDivision(StepSwingDivision value) const { StepPattern copy = *this; copy.swingDivision = std::move(value); copy.omittedFields_.reset(7); return copy; }
    StepPattern withPitchSource(StepPitchSource value) const { StepPattern copy = *this; copy.pitchSource = std::move(value); copy.omittedFields_.reset(8); return copy; }
    StepPattern withScale(StepScaleId value) const { StepPattern copy = *this; copy.scale = std::move(value); copy.omittedFields_.reset(9); return copy; }
    StepPattern withNoTranspose(bool value) const { StepPattern copy = *this; copy.noTranspose = std::move(value); copy.omittedFields_.reset(10); return copy; }
    StepPattern withScaleQuantize(bool value) const { StepPattern copy = *this; copy.scaleQuantize = std::move(value); copy.omittedFields_.reset(11); return copy; }
    StepPattern withMidiChannel(int64_t value) const { StepPattern copy = *this; copy.midiChannel = std::move(value); copy.omittedFields_.reset(12); return copy; }
    StepPattern withAutomationMode(StepAutomationMode value) const { StepPattern copy = *this; copy.automationMode = std::move(value); copy.omittedFields_.reset(13); return copy; }
    StepPattern withMono(bool value) const { StepPattern copy = *this; copy.mono = std::move(value); copy.omittedFields_.reset(14); return copy; }
    StepPattern withName(QString value) const { StepPattern copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(15); return copy; }
    StepPattern withRows(List<StepRow> value) const { StepPattern copy = *this; copy.rows = std::move(value); copy.omittedFields_.reset(16); return copy; }

    static StepPattern fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineTrack&) const = default;
    TimelineTrack withId(QString value) const { TimelineTrack copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineTrack withName(QString value) const { TimelineTrack copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineTrack withType(TimelineTrackType value) const { TimelineTrack copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineTrack withIndex(int64_t value) const { TimelineTrack copy = *this; copy.index = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TimelineTrack withVisible(bool value) const { TimelineTrack copy = *this; copy.visible = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TimelineTrack withLocked(bool value) const { TimelineTrack copy = *this; copy.locked = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static TimelineTrack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineTrackFolder {
    QString id{};
    QString name{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineTrackFolder&) const = default;
    TimelineTrackFolder withId(QString value) const { TimelineTrackFolder copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineTrackFolder withName(QString value) const { TimelineTrackFolder copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineTrackFolder fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipQuantize {
    TimelineClipQuantizeGrid grid{};
    double strength{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineClipQuantize&) const = default;
    TimelineClipQuantize withGrid(TimelineClipQuantizeGrid value) const { TimelineClipQuantize copy = *this; copy.grid = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClipQuantize withStrength(double value) const { TimelineClipQuantize copy = *this; copy.strength = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineClipQuantize fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionGenerationSnapshotReferencesItem {
    ProductionReferenceKind kind{};
    QString assetId{};  // zod: .trim()
    std::optional<QString> entityId{};  // zod: .trim()
    QString descriptor{};  // zod: .trim()
    std::optional<QString> revision{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ProductionGenerationSnapshotReferencesItem&) const = default;
    ProductionGenerationSnapshotReferencesItem withKind(ProductionReferenceKind value) const { ProductionGenerationSnapshotReferencesItem copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionGenerationSnapshotReferencesItem withAssetId(QString value) const { ProductionGenerationSnapshotReferencesItem copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ProductionGenerationSnapshotReferencesItem withDescriptor(QString value) const { ProductionGenerationSnapshotReferencesItem copy = *this; copy.descriptor = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ProductionGenerationSnapshotReferencesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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
};

struct ProductionPlayableWindow {
    double startMs{};
    double endMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProductionPlayableWindow&) const = default;
    ProductionPlayableWindow withStartMs(double value) const { ProductionPlayableWindow copy = *this; copy.startMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionPlayableWindow withEndMs(double value) const { ProductionPlayableWindow copy = *this; copy.endMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ProductionPlayableWindow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ProductionGenerationSnapshotSourceContext&) const = default;
    ProductionGenerationSnapshotSourceContext withSequenceId(QString value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sequenceId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionGenerationSnapshotSourceContext withClipId(QString value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.clipId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ProductionGenerationSnapshotSourceContext withSourceAssetId(QString value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sourceAssetId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ProductionGenerationSnapshotSourceContext withSourceStartMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sourceStartMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ProductionGenerationSnapshotSourceContext withSourceEndMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.sourceEndMs = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ProductionGenerationSnapshotSourceContext withTimelineStartMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.timelineStartMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ProductionGenerationSnapshotSourceContext withTimelineDurationMs(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.timelineDurationMs = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ProductionGenerationSnapshotSourceContext withSpeedMultiplier(double value) const { ProductionGenerationSnapshotSourceContext copy = *this; copy.speedMultiplier = std::move(value); copy.omittedFields_.reset(7); return copy; }

    static ProductionGenerationSnapshotSourceContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ProductionGenerationSnapshot&) const = default;
    ProductionGenerationSnapshot withSchemaVersion(int64_t value) const { ProductionGenerationSnapshot copy = *this; copy.schemaVersion = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionGenerationSnapshot withBatchId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.batchId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ProductionGenerationSnapshot withRequestId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.requestId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ProductionGenerationSnapshot withCandidateId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.candidateId = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ProductionGenerationSnapshot withVariationId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.variationId = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ProductionGenerationSnapshot withVariationIndex(int64_t value) const { ProductionGenerationSnapshot copy = *this; copy.variationIndex = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ProductionGenerationSnapshot withDestinationKind(ProductionDestinationKind value) const { ProductionGenerationSnapshot copy = *this; copy.destinationKind = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ProductionGenerationSnapshot withDestinationId(QString value) const { ProductionGenerationSnapshot copy = *this; copy.destinationId = std::move(value); copy.omittedFields_.reset(7); return copy; }
    ProductionGenerationSnapshot withOperation(ProductionOperation value) const { ProductionGenerationSnapshot copy = *this; copy.operation = std::move(value); copy.omittedFields_.reset(8); return copy; }

    static ProductionGenerationSnapshot fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const CaptionWord&) const = default;
    CaptionWord withWord(QString value) const { CaptionWord copy = *this; copy.word = std::move(value); copy.omittedFields_.reset(0); return copy; }
    CaptionWord withStartMs(double value) const { CaptionWord copy = *this; copy.startMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    CaptionWord withEndMs(double value) const { CaptionWord copy = *this; copy.endMs = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static CaptionWord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionCandidateResultAudio {
    QString assetId{};  // zod: .trim()
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    List<CaptionWord> words{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ProductionCandidateResultAudio&) const = default;
    ProductionCandidateResultAudio withAssetId(QString value) const { ProductionCandidateResultAudio copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionCandidateResultAudio withDurationMs(double value) const { ProductionCandidateResultAudio copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ProductionCandidateResultAudio withPlayback(ProductionCandidateResultAudioPlayback value) const { ProductionCandidateResultAudio copy = *this; copy.playback = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ProductionCandidateResultAudio withWords(List<CaptionWord> value) const { ProductionCandidateResultAudio copy = *this; copy.words = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ProductionCandidateResultAudio fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionCandidateResult {
    double sourceDurationMs{};
    ProductionPlayableWindow playableWindow{};
    std::optional<Box<ProductionCandidateResultAudio>> audio{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProductionCandidateResult&) const = default;
    ProductionCandidateResult withSourceDurationMs(double value) const { ProductionCandidateResult copy = *this; copy.sourceDurationMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionCandidateResult withPlayableWindow(ProductionPlayableWindow value) const { ProductionCandidateResult copy = *this; copy.playableWindow = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ProductionCandidateResult fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVersionGenerationRecipe&) const = default;
    ClipVersionGenerationRecipe withSchemaVersion(int64_t value) const { ClipVersionGenerationRecipe copy = *this; copy.schemaVersion = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersionGenerationRecipe withTask(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.task = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersionGenerationRecipe withPrompt(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.prompt = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVersionGenerationRecipe withProvider(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipVersionGenerationRecipe withModel(QString value) const { ClipVersionGenerationRecipe copy = *this; copy.model = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipVersionGenerationRecipe withDurationMs(double value) const { ClipVersionGenerationRecipe copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static ClipVersionGenerationRecipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipVersionLineDeliverySourceContextVoice {
    QString provider{};  // zod: .trim()
    QString model{};  // zod: .trim()
    QString voice{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipVersionLineDeliverySourceContextVoice&) const = default;
    ClipVersionLineDeliverySourceContextVoice withProvider(QString value) const { ClipVersionLineDeliverySourceContextVoice copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersionLineDeliverySourceContextVoice withModel(QString value) const { ClipVersionLineDeliverySourceContextVoice copy = *this; copy.model = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersionLineDeliverySourceContextVoice withVoice(QString value) const { ClipVersionLineDeliverySourceContextVoice copy = *this; copy.voice = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipVersionLineDeliverySourceContextVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVersionLineDeliverySourceContext&) const = default;
    ClipVersionLineDeliverySourceContext withScriptId(QString value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.scriptId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersionLineDeliverySourceContext withLineId(QString value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.lineId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersionLineDeliverySourceContext withText(QString value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.text = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVersionLineDeliverySourceContext withVoice(ClipVersionLineDeliverySourceContextVoice value) const { ClipVersionLineDeliverySourceContext copy = *this; copy.voice = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipVersionLineDeliverySourceContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVersionLineDelivery&) const = default;
    ClipVersionLineDelivery withAction(QString value) const { ClipVersionLineDelivery copy = *this; copy.action = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersionLineDelivery withModelTask(QString value) const { ClipVersionLineDelivery copy = *this; copy.modelTask = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersionLineDelivery withRequestId(QString value) const { ClipVersionLineDelivery copy = *this; copy.requestId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVersionLineDelivery withSourceContext(ClipVersionLineDeliverySourceContext value) const { ClipVersionLineDelivery copy = *this; copy.sourceContext = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipVersionLineDelivery fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVersionMediaEditSourceContext&) const = default;
    ClipVersionMediaEditSourceContext withSequenceId(QString value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sequenceId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersionMediaEditSourceContext withClipId(QString value) const { ClipVersionMediaEditSourceContext copy = *this; copy.clipId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersionMediaEditSourceContext withSourceAssetId(QString value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sourceAssetId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVersionMediaEditSourceContext withSourceStartMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sourceStartMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipVersionMediaEditSourceContext withSourceEndMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.sourceEndMs = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipVersionMediaEditSourceContext withTimelineStartMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.timelineStartMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipVersionMediaEditSourceContext withTimelineDurationMs(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.timelineDurationMs = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ClipVersionMediaEditSourceContext withSpeedMultiplier(double value) const { ClipVersionMediaEditSourceContext copy = *this; copy.speedMultiplier = std::move(value); copy.omittedFields_.reset(7); return copy; }

    static ClipVersionMediaEditSourceContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVersionMediaEdit&) const = default;
    ClipVersionMediaEdit withAction(QString value) const { ClipVersionMediaEdit copy = *this; copy.action = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersionMediaEdit withModelTask(QString value) const { ClipVersionMediaEdit copy = *this; copy.modelTask = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersionMediaEdit withRequestId(QString value) const { ClipVersionMediaEdit copy = *this; copy.requestId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVersionMediaEdit withInstruction(QString value) const { ClipVersionMediaEdit copy = *this; copy.instruction = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipVersionMediaEdit withProvider(QString value) const { ClipVersionMediaEdit copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipVersionMediaEdit withModel(QString value) const { ClipVersionMediaEdit copy = *this; copy.model = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipVersionMediaEdit withSourceContext(ClipVersionMediaEditSourceContext value) const { ClipVersionMediaEdit copy = *this; copy.sourceContext = std::move(value); copy.omittedFields_.reset(6); return copy; }

    static ClipVersionMediaEdit fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MusicKey {
    MusicKeyTonic tonic{};
    MusicKeyMode mode{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const MusicKey&) const = default;
    MusicKey withTonic(MusicKeyTonic value) const { MusicKey copy = *this; copy.tonic = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MusicKey withMode(MusicKeyMode value) const { MusicKey copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static MusicKey fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MusicGenerationRecordSplice {
    QString parentAssetId{};
    int64_t startFrame{};
    int64_t endFrame{};
    int64_t crossfadeFrames{};
    std::optional<bool> parentResampled{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const MusicGenerationRecordSplice&) const = default;
    MusicGenerationRecordSplice withParentAssetId(QString value) const { MusicGenerationRecordSplice copy = *this; copy.parentAssetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MusicGenerationRecordSplice withStartFrame(int64_t value) const { MusicGenerationRecordSplice copy = *this; copy.startFrame = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MusicGenerationRecordSplice withEndFrame(int64_t value) const { MusicGenerationRecordSplice copy = *this; copy.endFrame = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MusicGenerationRecordSplice withCrossfadeFrames(int64_t value) const { MusicGenerationRecordSplice copy = *this; copy.crossfadeFrames = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static MusicGenerationRecordSplice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MusicGenerationRecordAlignment&) const = default;
    MusicGenerationRecordAlignment withOffsetFrames(int64_t value) const { MusicGenerationRecordAlignment copy = *this; copy.offsetFrames = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MusicGenerationRecordAlignment withCorrected(bool value) const { MusicGenerationRecordAlignment copy = *this; copy.corrected = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MusicGenerationRecordAlignment withConfidence(double value) const { MusicGenerationRecordAlignment copy = *this; copy.confidence = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MusicGenerationRecordAlignment withTempoRatio(double value) const { MusicGenerationRecordAlignment copy = *this; copy.tempoRatio = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MusicGenerationRecordAlignment withLastBeatErrorMs(double value) const { MusicGenerationRecordAlignment copy = *this; copy.lastBeatErrorMs = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static MusicGenerationRecordAlignment fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MusicGenerationRecord {
    MusicTask task{};
    QString backend{};
    std::optional<QString> lmModel{};
    int64_t steps{};
    std::optional<QString> instruction{};
    std::optional<MusicRole> trackRole{};
    double bpm{};
    std::optional<Box<MusicKey>> key{};
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    int64_t seed{};
    std::optional<QString> audioCodes{};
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
    std::bitset<12> omittedFields_{};

    bool operator==(const MusicGenerationRecord&) const = default;
    MusicGenerationRecord withTask(MusicTask value) const { MusicGenerationRecord copy = *this; copy.task = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MusicGenerationRecord withBackend(QString value) const { MusicGenerationRecord copy = *this; copy.backend = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MusicGenerationRecord withSteps(int64_t value) const { MusicGenerationRecord copy = *this; copy.steps = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MusicGenerationRecord withBpm(double value) const { MusicGenerationRecord copy = *this; copy.bpm = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MusicGenerationRecord withBeatsPerBar(int64_t value) const { MusicGenerationRecord copy = *this; copy.beatsPerBar = std::move(value); copy.omittedFields_.reset(4); return copy; }
    MusicGenerationRecord withBeatUnit(int64_t value) const { MusicGenerationRecord copy = *this; copy.beatUnit = std::move(value); copy.omittedFields_.reset(5); return copy; }
    MusicGenerationRecord withSeed(int64_t value) const { MusicGenerationRecord copy = *this; copy.seed = std::move(value); copy.omittedFields_.reset(6); return copy; }
    MusicGenerationRecord withCandidateIndex(int64_t value) const { MusicGenerationRecord copy = *this; copy.candidateIndex = std::move(value); copy.omittedFields_.reset(7); return copy; }
    MusicGenerationRecord withSegmentIndex(int64_t value) const { MusicGenerationRecord copy = *this; copy.segmentIndex = std::move(value); copy.omittedFields_.reset(8); return copy; }
    MusicGenerationRecord withTargetStartFrame(int64_t value) const { MusicGenerationRecord copy = *this; copy.targetStartFrame = std::move(value); copy.omittedFields_.reset(9); return copy; }
    MusicGenerationRecord withTargetEndFrame(int64_t value) const { MusicGenerationRecord copy = *this; copy.targetEndFrame = std::move(value); copy.omittedFields_.reset(10); return copy; }
    MusicGenerationRecord withRequestFrames(int64_t value) const { MusicGenerationRecord copy = *this; copy.requestFrames = std::move(value); copy.omittedFields_.reset(11); return copy; }

    static MusicGenerationRecord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVersion&) const = default;
    ClipVersion withId(QString value) const { ClipVersion copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVersion withCreatedAt(QString value) const { ClipVersion copy = *this; copy.createdAt = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVersion withJobId(QString value) const { ClipVersion copy = *this; copy.jobId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVersion withAssetId(QString value) const { ClipVersion copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipVersion withWorkflowUpdatedAt(QString value) const { ClipVersion copy = *this; copy.workflowUpdatedAt = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipVersion withDependencyHash(QString value) const { ClipVersion copy = *this; copy.dependencyHash = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipVersion withParamOverridesSnapshot(QJsonValue value) const { ClipVersion copy = *this; copy.paramOverridesSnapshot = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ClipVersion withStatus(ClipVersionStatus value) const { ClipVersion copy = *this; copy.status = std::move(value); copy.omittedFields_.reset(7); return copy; }

    static ClipVersion fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipEchoEffect&) const = default;
    ClipEchoEffect withId(QString value) const { ClipEchoEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipEchoEffect withType(QString value) const { ClipEchoEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipEchoEffect withEnabled(bool value) const { ClipEchoEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipEchoEffect withDelayMs(double value) const { ClipEchoEffect copy = *this; copy.delayMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipEchoEffect withFeedback(double value) const { ClipEchoEffect copy = *this; copy.feedback = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipEchoEffect withMix(double value) const { ClipEchoEffect copy = *this; copy.mix = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static ClipEchoEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipReverbEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double decaySec{};
    double mix{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipReverbEffect&) const = default;
    ClipReverbEffect withId(QString value) const { ClipReverbEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipReverbEffect withType(QString value) const { ClipReverbEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipReverbEffect withEnabled(bool value) const { ClipReverbEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipReverbEffect withDecaySec(double value) const { ClipReverbEffect copy = *this; copy.decaySec = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipReverbEffect withMix(double value) const { ClipReverbEffect copy = *this; copy.mix = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipReverbEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipDistortionEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double driveDb{};
    double outputDb{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipDistortionEffect&) const = default;
    ClipDistortionEffect withId(QString value) const { ClipDistortionEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDistortionEffect withType(QString value) const { ClipDistortionEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDistortionEffect withEnabled(bool value) const { ClipDistortionEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipDistortionEffect withDriveDb(double value) const { ClipDistortionEffect copy = *this; copy.driveDb = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipDistortionEffect withOutputDb(double value) const { ClipDistortionEffect copy = *this; copy.outputDb = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipDistortionEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using ClipAudioEffect = std::variant<TrackGainEffect, TrackEq3Effect, TrackFilterEffect, TrackCompressorEffect, ClipEchoEffect, ClipReverbEffect, ClipDistortionEffect, QJsonValue>;
ClipAudioEffect fromJson_ClipAudioEffect(const QJsonValue& val);
QJsonValue toJson_ClipAudioEffect(const ClipAudioEffect& val);

struct ClipTransformPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransformPosition&) const = default;
    ClipTransformPosition withX(double value) const { ClipTransformPosition copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransformPosition withY(double value) const { ClipTransformPosition copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransformPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransformScale {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransformScale&) const = default;
    ClipTransformScale withX(double value) const { ClipTransformScale copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransformScale withY(double value) const { ClipTransformScale copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransformScale fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransformAnchor {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransformAnchor&) const = default;
    ClipTransformAnchor withX(double value) const { ClipTransformAnchor copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransformAnchor withY(double value) const { ClipTransformAnchor copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransformAnchor fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipTransform&) const = default;
    ClipTransform withPosition(ClipTransformPosition value) const { ClipTransform copy = *this; copy.position = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransform withScale(ClipTransformScale value) const { ClipTransform copy = *this; copy.scale = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransform withRotation(double value) const { ClipTransform copy = *this; copy.rotation = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipTransform withAnchor(ClipTransformAnchor value) const { ClipTransform copy = *this; copy.anchor = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipTransform fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AnimationKeyframe {
    double t = 0.0;
    double value{};
    std::optional<QString> easing{};
    std::optional<double> sourceMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const AnimationKeyframe&) const = default;
    AnimationKeyframe withT(double value) const { AnimationKeyframe copy = *this; copy.t = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AnimationKeyframe withValue(double value) const { AnimationKeyframe copy = *this; copy.value = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static AnimationKeyframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AnimationPropertyCurve {
    QString property{};
    List<AnimationKeyframe> keyframes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const AnimationPropertyCurve&) const = default;
    AnimationPropertyCurve withProperty(QString value) const { AnimationPropertyCurve copy = *this; copy.property = std::move(value); copy.omittedFields_.reset(0); return copy; }
    AnimationPropertyCurve withKeyframes(List<AnimationKeyframe> value) const { AnimationPropertyCurve copy = *this; copy.keyframes = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static AnimationPropertyCurve fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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
};

struct ClipBypassedFixedEffectsVolume {
    std::optional<double> volumeDb{};
    std::optional<List<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    bool operator==(const ClipBypassedFixedEffectsVolume&) const = default;

    static ClipBypassedFixedEffectsVolume fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipLayout&) const = default;
    ClipLayout withDisplay(QString value) const { ClipLayout copy = *this; copy.display = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipLayout fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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
};

struct ClipRepeaterPositionStep {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipRepeaterPositionStep&) const = default;
    ClipRepeaterPositionStep withX(double value) const { ClipRepeaterPositionStep copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipRepeaterPositionStep withY(double value) const { ClipRepeaterPositionStep copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipRepeaterPositionStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipRepeaterRowStep {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipRepeaterRowStep&) const = default;
    ClipRepeaterRowStep withX(double value) const { ClipRepeaterRowStep copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipRepeaterRowStep withY(double value) const { ClipRepeaterRowStep copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipRepeaterRowStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipRepeaterColorStep {
    double hueDegrees{};
    std::optional<double> brightness{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipRepeaterColorStep&) const = default;
    ClipRepeaterColorStep withHueDegrees(double value) const { ClipRepeaterColorStep copy = *this; copy.hueDegrees = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipRepeaterColorStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipRepeater&) const = default;
    ClipRepeater withCount(int64_t value) const { ClipRepeater copy = *this; copy.count = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipRepeater withPositionStep(ClipRepeaterPositionStep value) const { ClipRepeater copy = *this; copy.positionStep = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipRepeater withTimeStepMs(double value) const { ClipRepeater copy = *this; copy.timeStepMs = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipRepeater fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipMotionBlur {
    int64_t samplesPerFrame{};
    double shutterAngle{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineClipMotionBlur&) const = default;
    TimelineClipMotionBlur withSamplesPerFrame(int64_t value) const { TimelineClipMotionBlur copy = *this; copy.samplesPerFrame = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClipMotionBlur withShutterAngle(double value) const { TimelineClipMotionBlur copy = *this; copy.shutterAngle = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineClipMotionBlur fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipSteppedTime {
    double fps{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineClipSteppedTime&) const = default;
    TimelineClipSteppedTime withFps(double value) const { TimelineClipSteppedTime copy = *this; copy.fps = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static TimelineClipSteppedTime fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipTemporalEcho {
    int64_t copies{};
    double intervalMs{};
    double opacityDecay{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineClipTemporalEcho&) const = default;
    TimelineClipTemporalEcho withCopies(int64_t value) const { TimelineClipTemporalEcho copy = *this; copy.copies = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClipTemporalEcho withIntervalMs(double value) const { TimelineClipTemporalEcho copy = *this; copy.intervalMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineClipTemporalEcho withOpacityDecay(double value) const { TimelineClipTemporalEcho copy = *this; copy.opacityDecay = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineClipTemporalEcho fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipCrop {
    double left{};
    double right{};
    double top{};
    double bottom{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipCrop&) const = default;
    ClipCrop withLeft(double value) const { ClipCrop copy = *this; copy.left = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipCrop withRight(double value) const { ClipCrop copy = *this; copy.right = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipCrop withTop(double value) const { ClipCrop copy = *this; copy.top = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipCrop withBottom(double value) const { ClipCrop copy = *this; copy.bottom = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipCrop fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipDenoiseEffect&) const = default;
    ClipDenoiseEffect withId(QString value) const { ClipDenoiseEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDenoiseEffect withType(QString value) const { ClipDenoiseEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDenoiseEffect withEnabled(bool value) const { ClipDenoiseEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipDenoiseEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipStabilizeAnalysisSource {
    QString assetId{};
    QString mediaPath{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipStabilizeAnalysisSource&) const = default;
    ClipStabilizeAnalysisSource withAssetId(QString value) const { ClipStabilizeAnalysisSource copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipStabilizeAnalysisSource withMediaPath(QString value) const { ClipStabilizeAnalysisSource copy = *this; copy.mediaPath = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipStabilizeAnalysisSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipStabilizeAnalysisSamplesItem {
    double timeMs{};
    double x{};
    double y{};
    double angle{};
    double scale{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipStabilizeAnalysisSamplesItem&) const = default;
    ClipStabilizeAnalysisSamplesItem withTimeMs(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.timeMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipStabilizeAnalysisSamplesItem withX(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipStabilizeAnalysisSamplesItem withY(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipStabilizeAnalysisSamplesItem withAngle(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.angle = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipStabilizeAnalysisSamplesItem withScale(double value) const { ClipStabilizeAnalysisSamplesItem copy = *this; copy.scale = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipStabilizeAnalysisSamplesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipStabilizeAnalysis&) const = default;
    ClipStabilizeAnalysis withVersion(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.version = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipStabilizeAnalysis withKind(QString value) const { ClipStabilizeAnalysis copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipStabilizeAnalysis withSource(ClipStabilizeAnalysisSource value) const { ClipStabilizeAnalysis copy = *this; copy.source = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipStabilizeAnalysis withRangeStartMs(double value) const { ClipStabilizeAnalysis copy = *this; copy.rangeStartMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipStabilizeAnalysis withRangeEndMs(double value) const { ClipStabilizeAnalysis copy = *this; copy.rangeEndMs = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipStabilizeAnalysis withWindowMs(double value) const { ClipStabilizeAnalysis copy = *this; copy.windowMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipStabilizeAnalysis withFrameRate(double value) const { ClipStabilizeAnalysis copy = *this; copy.frameRate = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ClipStabilizeAnalysis withWidth(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.width = std::move(value); copy.omittedFields_.reset(7); return copy; }
    ClipStabilizeAnalysis withHeight(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.height = std::move(value); copy.omittedFields_.reset(8); return copy; }
    ClipStabilizeAnalysis withRequiredZoom(double value) const { ClipStabilizeAnalysis copy = *this; copy.requiredZoom = std::move(value); copy.omittedFields_.reset(9); return copy; }
    ClipStabilizeAnalysis withTrackedFrames(int64_t value) const { ClipStabilizeAnalysis copy = *this; copy.trackedFrames = std::move(value); copy.omittedFields_.reset(10); return copy; }
    ClipStabilizeAnalysis withSamples(List<ClipStabilizeAnalysisSamplesItem> value) const { ClipStabilizeAnalysis copy = *this; copy.samples = std::move(value); copy.omittedFields_.reset(11); return copy; }

    static ClipStabilizeAnalysis fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipStabilizeEffect&) const = default;
    ClipStabilizeEffect withId(QString value) const { ClipStabilizeEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipStabilizeEffect withType(QString value) const { ClipStabilizeEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipStabilizeEffect withEnabled(bool value) const { ClipStabilizeEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipStabilizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipDeflickerAnalysisSource {
    QString assetId{};
    QString mediaPath{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipDeflickerAnalysisSource&) const = default;
    ClipDeflickerAnalysisSource withAssetId(QString value) const { ClipDeflickerAnalysisSource copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDeflickerAnalysisSource withMediaPath(QString value) const { ClipDeflickerAnalysisSource copy = *this; copy.mediaPath = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipDeflickerAnalysisSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipDeflickerAnalysisSamplesItem {
    double timeMs{};
    double stops{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipDeflickerAnalysisSamplesItem&) const = default;
    ClipDeflickerAnalysisSamplesItem withTimeMs(double value) const { ClipDeflickerAnalysisSamplesItem copy = *this; copy.timeMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDeflickerAnalysisSamplesItem withStops(double value) const { ClipDeflickerAnalysisSamplesItem copy = *this; copy.stops = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipDeflickerAnalysisSamplesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipDeflickerAnalysis&) const = default;
    ClipDeflickerAnalysis withVersion(int64_t value) const { ClipDeflickerAnalysis copy = *this; copy.version = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDeflickerAnalysis withSource(ClipDeflickerAnalysisSource value) const { ClipDeflickerAnalysis copy = *this; copy.source = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDeflickerAnalysis withRangeStartMs(double value) const { ClipDeflickerAnalysis copy = *this; copy.rangeStartMs = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipDeflickerAnalysis withRangeEndMs(double value) const { ClipDeflickerAnalysis copy = *this; copy.rangeEndMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipDeflickerAnalysis withWindowMs(double value) const { ClipDeflickerAnalysis copy = *this; copy.windowMs = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipDeflickerAnalysis withMaxCorrection(double value) const { ClipDeflickerAnalysis copy = *this; copy.maxCorrection = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipDeflickerAnalysis withFrameRate(double value) const { ClipDeflickerAnalysis copy = *this; copy.frameRate = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ClipDeflickerAnalysis withSamples(List<ClipDeflickerAnalysisSamplesItem> value) const { ClipDeflickerAnalysis copy = *this; copy.samples = std::move(value); copy.omittedFields_.reset(7); return copy; }

    static ClipDeflickerAnalysis fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipDeflickerEffect&) const = default;
    ClipDeflickerEffect withId(QString value) const { ClipDeflickerEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDeflickerEffect withType(QString value) const { ClipDeflickerEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDeflickerEffect withEnabled(bool value) const { ClipDeflickerEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipDeflickerEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipDebandEffect&) const = default;
    ClipDebandEffect withId(QString value) const { ClipDebandEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDebandEffect withType(QString value) const { ClipDebandEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDebandEffect withEnabled(bool value) const { ClipDebandEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipDebandEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const EffectMaskVertex&) const = default;
    EffectMaskVertex withX(double value) const { EffectMaskVertex copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    EffectMaskVertex withY(double value) const { EffectMaskVertex copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static EffectMaskVertex fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const EffectMask&) const = default;
    EffectMask withId(QString value) const { EffectMask copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    EffectMask withShape(QString value) const { EffectMask copy = *this; copy.shape = std::move(value); copy.omittedFields_.reset(1); return copy; }
    EffectMask withVertices(List<EffectMaskVertex> value) const { EffectMask copy = *this; copy.vertices = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static EffectMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipSecondaryColorEffectHueCurveItem {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipSecondaryColorEffectHueCurveItem&) const = default;
    ClipSecondaryColorEffectHueCurveItem withX(double value) const { ClipSecondaryColorEffectHueCurveItem copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipSecondaryColorEffectHueCurveItem withY(double value) const { ClipSecondaryColorEffectHueCurveItem copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipSecondaryColorEffectHueCurveItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipSecondaryColorEffect&) const = default;
    ClipSecondaryColorEffect withId(QString value) const { ClipSecondaryColorEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipSecondaryColorEffect withType(QString value) const { ClipSecondaryColorEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipSecondaryColorEffect withEnabled(bool value) const { ClipSecondaryColorEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipSecondaryColorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipExposureEffect&) const = default;
    ClipExposureEffect withId(QString value) const { ClipExposureEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipExposureEffect withType(QString value) const { ClipExposureEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipExposureEffect withEnabled(bool value) const { ClipExposureEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipExposureEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipHueSatCurvesEffect&) const = default;
    ClipHueSatCurvesEffect withId(QString value) const { ClipHueSatCurvesEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipHueSatCurvesEffect withType(QString value) const { ClipHueSatCurvesEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipHueSatCurvesEffect withEnabled(bool value) const { ClipHueSatCurvesEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipHueSatCurvesEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipColorEffect&) const = default;
    ClipColorEffect withId(QString value) const { ClipColorEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipColorEffect withType(QString value) const { ClipColorEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipColorEffect withEnabled(bool value) const { ClipColorEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipColorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipBlurEffect&) const = default;
    ClipBlurEffect withId(QString value) const { ClipBlurEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipBlurEffect withType(QString value) const { ClipBlurEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipBlurEffect withEnabled(bool value) const { ClipBlurEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipBlurEffect withRadius(double value) const { ClipBlurEffect copy = *this; copy.radius = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipBlurEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipPixelateEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double cellSize{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipPixelateEffect&) const = default;
    ClipPixelateEffect withId(QString value) const { ClipPixelateEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipPixelateEffect withType(QString value) const { ClipPixelateEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipPixelateEffect withEnabled(bool value) const { ClipPixelateEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipPixelateEffect withCellSize(double value) const { ClipPixelateEffect copy = *this; copy.cellSize = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipPixelateEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipPosterizeEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double levels{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipPosterizeEffect&) const = default;
    ClipPosterizeEffect withId(QString value) const { ClipPosterizeEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipPosterizeEffect withType(QString value) const { ClipPosterizeEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipPosterizeEffect withEnabled(bool value) const { ClipPosterizeEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipPosterizeEffect withLevels(double value) const { ClipPosterizeEffect copy = *this; copy.levels = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipPosterizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipDirectionalBlurEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    double angle{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipDirectionalBlurEffect&) const = default;
    ClipDirectionalBlurEffect withId(QString value) const { ClipDirectionalBlurEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDirectionalBlurEffect withType(QString value) const { ClipDirectionalBlurEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDirectionalBlurEffect withEnabled(bool value) const { ClipDirectionalBlurEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipDirectionalBlurEffect withRadius(double value) const { ClipDirectionalBlurEffect copy = *this; copy.radius = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipDirectionalBlurEffect withAngle(double value) const { ClipDirectionalBlurEffect copy = *this; copy.angle = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipDirectionalBlurEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipLensDistortionEffect {
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipLensDistortionEffect&) const = default;
    ClipLensDistortionEffect withId(QString value) const { ClipLensDistortionEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipLensDistortionEffect withType(QString value) const { ClipLensDistortionEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipLensDistortionEffect withEnabled(bool value) const { ClipLensDistortionEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipLensDistortionEffect withAmount(double value) const { ClipLensDistortionEffect copy = *this; copy.amount = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipLensDistortionEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipStylizeEffect&) const = default;
    ClipStylizeEffect withId(QString value) const { ClipStylizeEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipStylizeEffect withType(QString value) const { ClipStylizeEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipStylizeEffect withEnabled(bool value) const { ClipStylizeEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipStylizeEffect withMode(ClipStylizeEffectMode value) const { ClipStylizeEffect copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipStylizeEffect withAmount(double value) const { ClipStylizeEffect copy = *this; copy.amount = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipStylizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipGeneratorEffect&) const = default;
    ClipGeneratorEffect withId(QString value) const { ClipGeneratorEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipGeneratorEffect withType(QString value) const { ClipGeneratorEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipGeneratorEffect withEnabled(bool value) const { ClipGeneratorEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipGeneratorEffect withMode(ClipGeneratorEffectMode value) const { ClipGeneratorEffect copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipGeneratorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipLutEffect {
    QString id{};
    QString type{};
    bool enabled{};
    QString cube{};
    std::optional<double> intensity{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipLutEffect&) const = default;
    ClipLutEffect withId(QString value) const { ClipLutEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipLutEffect withType(QString value) const { ClipLutEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipLutEffect withEnabled(bool value) const { ClipLutEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipLutEffect withCube(QString value) const { ClipLutEffect copy = *this; copy.cube = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipLutEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipGlowEffect&) const = default;
    ClipGlowEffect withId(QString value) const { ClipGlowEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipGlowEffect withType(QString value) const { ClipGlowEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipGlowEffect withEnabled(bool value) const { ClipGlowEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipGlowEffect withRadius(double value) const { ClipGlowEffect copy = *this; copy.radius = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipGlowEffect withIntensity(double value) const { ClipGlowEffect copy = *this; copy.intensity = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipGlowEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipDropShadowEffect&) const = default;
    ClipDropShadowEffect withId(QString value) const { ClipDropShadowEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipDropShadowEffect withType(QString value) const { ClipDropShadowEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipDropShadowEffect withEnabled(bool value) const { ClipDropShadowEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipDropShadowEffect withOffsetX(double value) const { ClipDropShadowEffect copy = *this; copy.offsetX = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipDropShadowEffect withOffsetY(double value) const { ClipDropShadowEffect copy = *this; copy.offsetY = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipDropShadowEffect withBlur(double value) const { ClipDropShadowEffect copy = *this; copy.blur = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipDropShadowEffect withColor(QString value) const { ClipDropShadowEffect copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(6); return copy; }

    static ClipDropShadowEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipVignetteEffect&) const = default;
    ClipVignetteEffect withId(QString value) const { ClipVignetteEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipVignetteEffect withType(QString value) const { ClipVignetteEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipVignetteEffect withEnabled(bool value) const { ClipVignetteEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipVignetteEffect withAmount(double value) const { ClipVignetteEffect copy = *this; copy.amount = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipVignetteEffect withSoftness(double value) const { ClipVignetteEffect copy = *this; copy.softness = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipVignetteEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipSharpenEffect&) const = default;
    ClipSharpenEffect withId(QString value) const { ClipSharpenEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipSharpenEffect withType(QString value) const { ClipSharpenEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipSharpenEffect withEnabled(bool value) const { ClipSharpenEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipSharpenEffect withAmount(double value) const { ClipSharpenEffect copy = *this; copy.amount = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipSharpenEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipChromaKeyEffect&) const = default;
    ClipChromaKeyEffect withId(QString value) const { ClipChromaKeyEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipChromaKeyEffect withType(QString value) const { ClipChromaKeyEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipChromaKeyEffect withEnabled(bool value) const { ClipChromaKeyEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipChromaKeyEffect withColor(QString value) const { ClipChromaKeyEffect copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipChromaKeyEffect withTolerance(double value) const { ClipChromaKeyEffect copy = *this; copy.tolerance = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipChromaKeyEffect withSoftness(double value) const { ClipChromaKeyEffect copy = *this; copy.softness = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static ClipChromaKeyEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CurvePoint {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const CurvePoint&) const = default;
    CurvePoint withX(double value) const { CurvePoint copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    CurvePoint withY(double value) const { CurvePoint copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static CurvePoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipCurvesEffect&) const = default;
    ClipCurvesEffect withId(QString value) const { ClipCurvesEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipCurvesEffect withType(QString value) const { ClipCurvesEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipCurvesEffect withEnabled(bool value) const { ClipCurvesEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipCurvesEffect withMaster(List<CurvePoint> value) const { ClipCurvesEffect copy = *this; copy.master = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipCurvesEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipLevelsEffect&) const = default;
    ClipLevelsEffect withId(QString value) const { ClipLevelsEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipLevelsEffect withType(QString value) const { ClipLevelsEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipLevelsEffect withEnabled(bool value) const { ClipLevelsEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipLevelsEffect withInBlack(double value) const { ClipLevelsEffect copy = *this; copy.inBlack = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipLevelsEffect withInWhite(double value) const { ClipLevelsEffect copy = *this; copy.inWhite = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipLevelsEffect withGamma(double value) const { ClipLevelsEffect copy = *this; copy.gamma = std::move(value); copy.omittedFields_.reset(5); return copy; }
    ClipLevelsEffect withOutBlack(double value) const { ClipLevelsEffect copy = *this; copy.outBlack = std::move(value); copy.omittedFields_.reset(6); return copy; }
    ClipLevelsEffect withOutWhite(double value) const { ClipLevelsEffect copy = *this; copy.outWhite = std::move(value); copy.omittedFields_.reset(7); return copy; }

    static ClipLevelsEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipLiftGammaGainEffect&) const = default;
    ClipLiftGammaGainEffect withId(QString value) const { ClipLiftGammaGainEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipLiftGammaGainEffect withType(QString value) const { ClipLiftGammaGainEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipLiftGammaGainEffect withEnabled(bool value) const { ClipLiftGammaGainEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipLiftGammaGainEffect withLift(std::array<double, 3> value) const { ClipLiftGammaGainEffect copy = *this; copy.lift = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipLiftGammaGainEffect withGamma(std::array<double, 3> value) const { ClipLiftGammaGainEffect copy = *this; copy.gamma = std::move(value); copy.omittedFields_.reset(4); return copy; }
    ClipLiftGammaGainEffect withGain(std::array<double, 3> value) const { ClipLiftGammaGainEffect copy = *this; copy.gain = std::move(value); copy.omittedFields_.reset(5); return copy; }

    static ClipLiftGammaGainEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipGrainEffect&) const = default;
    ClipGrainEffect withId(QString value) const { ClipGrainEffect copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipGrainEffect withType(QString value) const { ClipGrainEffect copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipGrainEffect withEnabled(bool value) const { ClipGrainEffect copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipGrainEffect withAmount(double value) const { ClipGrainEffect copy = *this; copy.amount = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipGrainEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipEffectOption1&) const = default;
    ClipEffectOption1 withId(QString value) const { ClipEffectOption1 copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipEffectOption1 withType(QString value) const { ClipEffectOption1 copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipEffectOption1 withEnabled(bool value) const { ClipEffectOption1 copy = *this; copy.enabled = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipEffectOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipTransitionOption0Crossfade&) const = default;
    ClipTransitionOption0Crossfade withType(QString value) const { ClipTransitionOption0Crossfade copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Crossfade withDurationMs(double value) const { ClipTransitionOption0Crossfade copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption0Crossfade fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0DipToColor {
    QString type{};
    double durationMs{};
    QString color{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0DipToColor&) const = default;
    ClipTransitionOption0DipToColor withType(QString value) const { ClipTransitionOption0DipToColor copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0DipToColor withDurationMs(double value) const { ClipTransitionOption0DipToColor copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransitionOption0DipToColor withColor(QString value) const { ClipTransitionOption0DipToColor copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTransitionOption0DipToColor fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Wipe {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<double> softness{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Wipe&) const = default;
    ClipTransitionOption0Wipe withType(QString value) const { ClipTransitionOption0Wipe copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Wipe withDurationMs(double value) const { ClipTransitionOption0Wipe copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransitionOption0Wipe withDirection(QString value) const { ClipTransitionOption0Wipe copy = *this; copy.direction = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTransitionOption0Wipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Push {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Push&) const = default;
    ClipTransitionOption0Push withType(QString value) const { ClipTransitionOption0Push copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Push withDurationMs(double value) const { ClipTransitionOption0Push copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransitionOption0Push withDirection(QString value) const { ClipTransitionOption0Push copy = *this; copy.direction = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTransitionOption0Push fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Slide {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Slide&) const = default;
    ClipTransitionOption0Slide withType(QString value) const { ClipTransitionOption0Slide copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Slide withDurationMs(double value) const { ClipTransitionOption0Slide copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransitionOption0Slide withDirection(QString value) const { ClipTransitionOption0Slide copy = *this; copy.direction = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTransitionOption0Slide fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Zoom {
    QString type{};
    double durationMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Zoom&) const = default;
    ClipTransitionOption0Zoom withType(QString value) const { ClipTransitionOption0Zoom copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Zoom withDurationMs(double value) const { ClipTransitionOption0Zoom copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption0Zoom fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Whip {
    QString type{};
    double durationMs{};
    QString direction{};
    std::optional<double> blur{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Whip&) const = default;
    ClipTransitionOption0Whip withType(QString value) const { ClipTransitionOption0Whip copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Whip withDurationMs(double value) const { ClipTransitionOption0Whip copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransitionOption0Whip withDirection(QString value) const { ClipTransitionOption0Whip copy = *this; copy.direction = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTransitionOption0Whip fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0ZoomBlur {
    QString type{};
    double durationMs{};
    std::optional<double> blur{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0ZoomBlur&) const = default;
    ClipTransitionOption0ZoomBlur withType(QString value) const { ClipTransitionOption0ZoomBlur copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0ZoomBlur withDurationMs(double value) const { ClipTransitionOption0ZoomBlur copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption0ZoomBlur fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Glitch {
    QString type{};
    double durationMs{};
    std::optional<double> amount{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Glitch&) const = default;
    ClipTransitionOption0Glitch withType(QString value) const { ClipTransitionOption0Glitch copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Glitch withDurationMs(double value) const { ClipTransitionOption0Glitch copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption0Glitch fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipTransitionOption0GradientWipe&) const = default;
    ClipTransitionOption0GradientWipe withType(QString value) const { ClipTransitionOption0GradientWipe copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0GradientWipe withDurationMs(double value) const { ClipTransitionOption0GradientWipe copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTransitionOption0GradientWipe withDirection(QString value) const { ClipTransitionOption0GradientWipe copy = *this; copy.direction = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTransitionOption0GradientWipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Iris {
    QString type{};
    double durationMs{};
    std::optional<double> softness{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Iris&) const = default;
    ClipTransitionOption0Iris withType(QString value) const { ClipTransitionOption0Iris copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0Iris withDurationMs(double value) const { ClipTransitionOption0Iris copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption0Iris fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipTransitionOption0LightLeak&) const = default;
    ClipTransitionOption0LightLeak withType(QString value) const { ClipTransitionOption0LightLeak copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption0LightLeak withDurationMs(double value) const { ClipTransitionOption0LightLeak copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption0LightLeak fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipTransitionOption1&) const = default;
    ClipTransitionOption1 withType(QString value) const { ClipTransitionOption1 copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTransitionOption1 withDurationMs(double value) const { ClipTransitionOption1 copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTransitionOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using ClipTransition = std::variant<ClipTransitionOption0, ClipTransitionOption1, QJsonValue>;
ClipTransition fromJson_ClipTransition(const QJsonValue& val);
QJsonValue toJson_ClipTransition(const ClipTransition& val);

struct ClipTextStyleStroke {
    QString color{};
    double widthPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTextStyleStroke&) const = default;
    ClipTextStyleStroke withColor(QString value) const { ClipTextStyleStroke copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTextStyleStroke withWidthPx(double value) const { ClipTextStyleStroke copy = *this; copy.widthPx = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTextStyleStroke fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTextStyleShadow {
    QString color{};
    double blurPx{};
    double offsetX{};
    double offsetY{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipTextStyleShadow&) const = default;
    ClipTextStyleShadow withColor(QString value) const { ClipTextStyleShadow copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTextStyleShadow withBlurPx(double value) const { ClipTextStyleShadow copy = *this; copy.blurPx = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTextStyleShadow withOffsetX(double value) const { ClipTextStyleShadow copy = *this; copy.offsetX = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipTextStyleShadow withOffsetY(double value) const { ClipTextStyleShadow copy = *this; copy.offsetY = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipTextStyleShadow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTextStyleBackground {
    QString color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTextStyleBackground&) const = default;
    ClipTextStyleBackground withColor(QString value) const { ClipTextStyleBackground copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTextStyleBackground withPaddingPx(double value) const { ClipTextStyleBackground copy = *this; copy.paddingPx = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTextStyleBackground fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillSolid {
    QString type{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillSolid&) const = default;
    ShapeFillSolid withType(QString value) const { ShapeFillSolid copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ShapeFillSolid withColor(QString value) const { ShapeFillSolid copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ShapeFillSolid fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillLinearStopsItem {
    double offset{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillLinearStopsItem&) const = default;
    ShapeFillLinearStopsItem withOffset(double value) const { ShapeFillLinearStopsItem copy = *this; copy.offset = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ShapeFillLinearStopsItem withColor(QString value) const { ShapeFillLinearStopsItem copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ShapeFillLinearStopsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillLinear {
    QString type{};
    double angle{};
    List<ShapeFillLinearStopsItem> stops{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ShapeFillLinear&) const = default;
    ShapeFillLinear withType(QString value) const { ShapeFillLinear copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ShapeFillLinear withAngle(double value) const { ShapeFillLinear copy = *this; copy.angle = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ShapeFillLinear withStops(List<ShapeFillLinearStopsItem> value) const { ShapeFillLinear copy = *this; copy.stops = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ShapeFillLinear fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillRadialStopsItem {
    double offset{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillRadialStopsItem&) const = default;
    ShapeFillRadialStopsItem withOffset(double value) const { ShapeFillRadialStopsItem copy = *this; copy.offset = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ShapeFillRadialStopsItem withColor(QString value) const { ShapeFillRadialStopsItem copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ShapeFillRadialStopsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillRadial {
    QString type{};
    List<ShapeFillRadialStopsItem> stops{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillRadial&) const = default;
    ShapeFillRadial withType(QString value) const { ShapeFillRadial copy = *this; copy.type = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ShapeFillRadial withStops(List<ShapeFillRadialStopsItem> value) const { ShapeFillRadial copy = *this; copy.stops = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ShapeFillRadial fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipTextStyle&) const = default;
    ClipTextStyle withText(QString value) const { ClipTextStyle copy = *this; copy.text = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTextStyle withFontSizePx(double value) const { ClipTextStyle copy = *this; copy.fontSizePx = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipTextStyle withColor(QString value) const { ClipTextStyle copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipTextStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipShapeStyle&) const = default;
    ClipShapeStyle withKind(QString value) const { ClipShapeStyle copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipShapeStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipModel3DCamera&) const = default;
    ClipModel3DCamera withMode(ClipModel3DCameraMode value) const { ClipModel3DCamera copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipModel3DCamera withAzimuthDeg(double value) const { ClipModel3DCamera copy = *this; copy.azimuthDeg = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipModel3DCamera withElevationDeg(double value) const { ClipModel3DCamera copy = *this; copy.elevationDeg = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipModel3DCamera withFovDeg(double value) const { ClipModel3DCamera copy = *this; copy.fovDeg = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipModel3DCamera withZoom(double value) const { ClipModel3DCamera copy = *this; copy.zoom = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipModel3DCamera fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DAnimation {
    std::optional<QString> clipName{};
    bool loop{};
    double speed{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipModel3DAnimation&) const = default;
    ClipModel3DAnimation withLoop(bool value) const { ClipModel3DAnimation copy = *this; copy.loop = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipModel3DAnimation withSpeed(double value) const { ClipModel3DAnimation copy = *this; copy.speed = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipModel3DAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DStyleBackgroundTrue {
    bool transparent{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipModel3DStyleBackgroundTrue&) const = default;
    ClipModel3DStyleBackgroundTrue withTransparent(bool value) const { ClipModel3DStyleBackgroundTrue copy = *this; copy.transparent = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipModel3DStyleBackgroundTrue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DStyleBackgroundFalse {
    bool transparent{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipModel3DStyleBackgroundFalse&) const = default;
    ClipModel3DStyleBackgroundFalse withTransparent(bool value) const { ClipModel3DStyleBackgroundFalse copy = *this; copy.transparent = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipModel3DStyleBackgroundFalse withColor(QString value) const { ClipModel3DStyleBackgroundFalse copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipModel3DStyleBackgroundFalse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using ClipModel3DStyleBackground = std::variant<ClipModel3DStyleBackgroundTrue, ClipModel3DStyleBackgroundFalse, QJsonValue>;
ClipModel3DStyleBackground fromJson_ClipModel3DStyleBackground(const QJsonValue& val);
QJsonValue toJson_ClipModel3DStyleBackground(const ClipModel3DStyleBackground& val);

struct ClipModel3DStyleBake {
    QString assetId{};
    QString dependencyHash{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipModel3DStyleBake&) const = default;
    ClipModel3DStyleBake withAssetId(QString value) const { ClipModel3DStyleBake copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipModel3DStyleBake withDependencyHash(QString value) const { ClipModel3DStyleBake copy = *this; copy.dependencyHash = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipModel3DStyleBake fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DStyleReference {
    QString assetId{};
    QString dependencyHash{};
    ClipModel3DStyleReferencePass pass{};
    std::optional<QString> assetRevision{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipModel3DStyleReference&) const = default;
    ClipModel3DStyleReference withAssetId(QString value) const { ClipModel3DStyleReference copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipModel3DStyleReference withDependencyHash(QString value) const { ClipModel3DStyleReference copy = *this; copy.dependencyHash = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipModel3DStyleReference withPass(ClipModel3DStyleReferencePass value) const { ClipModel3DStyleReference copy = *this; copy.pass = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipModel3DStyleReference fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipModel3DStyle&) const = default;
    ClipModel3DStyle withCamera(ClipModel3DCamera value) const { ClipModel3DStyle copy = *this; copy.camera = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipModel3DStyle withAnimation(ClipModel3DAnimation value) const { ClipModel3DStyle copy = *this; copy.animation = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipModel3DStyle withLighting(ClipModel3DStyleLighting value) const { ClipModel3DStyle copy = *this; copy.lighting = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipModel3DStyle withLightIntensity(double value) const { ClipModel3DStyle copy = *this; copy.lightIntensity = std::move(value); copy.omittedFields_.reset(3); return copy; }
    ClipModel3DStyle withBackground(ClipModel3DStyleBackground value) const { ClipModel3DStyle copy = *this; copy.background = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static ClipModel3DStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CaptionStyleOutline {
    QString color{};
    double widthPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const CaptionStyleOutline&) const = default;
    CaptionStyleOutline withColor(QString value) const { CaptionStyleOutline copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(0); return copy; }
    CaptionStyleOutline withWidthPx(double value) const { CaptionStyleOutline copy = *this; copy.widthPx = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static CaptionStyleOutline fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CaptionStyleBackground {
    QString color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const CaptionStyleBackground&) const = default;
    CaptionStyleBackground withColor(QString value) const { CaptionStyleBackground copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(0); return copy; }
    CaptionStyleBackground withPaddingPx(double value) const { CaptionStyleBackground copy = *this; copy.paddingPx = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static CaptionStyleBackground fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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
};

struct ClipCaption {
    List<CaptionWord> words{};
    std::optional<Box<CaptionStyle>> style{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipCaption&) const = default;
    ClipCaption withWords(List<CaptionWord> value) const { ClipCaption copy = *this; copy.words = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipCaption fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationBeat {
    int64_t index{};
    ClipAnimationBeatScope scope{};
    std::optional<double> offsetMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipAnimationBeat&) const = default;
    ClipAnimationBeat withIndex(int64_t value) const { ClipAnimationBeat copy = *this; copy.index = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimationBeat withScope(ClipAnimationBeatScope value) const { ClipAnimationBeat copy = *this; copy.scope = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipAnimationBeat fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using ClipAnimationParamsValue = std::variant<double, QString, bool, QJsonValue>;
ClipAnimationParamsValue fromJson_ClipAnimationParamsValue(const QJsonValue& val);
QJsonValue toJson_ClipAnimationParamsValue(const ClipAnimationParamsValue& val);

struct CustomClipAnimationMask {
    QString direction{};
    double softness{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const CustomClipAnimationMask&) const = default;
    CustomClipAnimationMask withDirection(QString value) const { CustomClipAnimationMask copy = *this; copy.direction = std::move(value); copy.omittedFields_.reset(0); return copy; }
    CustomClipAnimationMask withSoftness(double value) const { CustomClipAnimationMask copy = *this; copy.softness = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static CustomClipAnimationMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const CustomClipAnimationBakedFrom&) const = default;
    CustomClipAnimationBakedFrom withKind(QString value) const { CustomClipAnimationBakedFrom copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static CustomClipAnimationBakedFrom fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const CustomClipAnimation&) const = default;
    CustomClipAnimation withCurves(List<AnimationPropertyCurve> value) const { CustomClipAnimation copy = *this; copy.curves = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static CustomClipAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipAnimationStyleTracksItemKeyframesItem&) const = default;
    ClipAnimationStyleTracksItemKeyframesItem withT(double value) const { ClipAnimationStyleTracksItemKeyframesItem copy = *this; copy.t = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimationStyleTracksItemKeyframesItem withValue(ClipAnimationStyleTracksItemKeyframesItemValue value) const { ClipAnimationStyleTracksItemKeyframesItem copy = *this; copy.value = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipAnimationStyleTracksItemKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationStyleTracksItem {
    QString target{};
    List<ClipAnimationStyleTracksItemKeyframesItem> keyframes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipAnimationStyleTracksItem&) const = default;
    ClipAnimationStyleTracksItem withTarget(QString value) const { ClipAnimationStyleTracksItem copy = *this; copy.target = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimationStyleTracksItem withKeyframes(List<ClipAnimationStyleTracksItemKeyframesItem> value) const { ClipAnimationStyleTracksItem copy = *this; copy.keyframes = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipAnimationStyleTracksItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipAnimationTextAnimatorOption0&) const = default;
    ClipAnimationTextAnimatorOption0 withKind(QString value) const { ClipAnimationTextAnimatorOption0 copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimationTextAnimatorOption0 withFrom(double value) const { ClipAnimationTextAnimatorOption0 copy = *this; copy.from = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipAnimationTextAnimatorOption0 withTo(double value) const { ClipAnimationTextAnimatorOption0 copy = *this; copy.to = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipAnimationTextAnimatorOption0 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationTextAnimatorOption1 {
    QString kind{};
    std::optional<QString> charset{};
    std::optional<double> seed{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipAnimationTextAnimatorOption1&) const = default;
    ClipAnimationTextAnimatorOption1 withKind(QString value) const { ClipAnimationTextAnimatorOption1 copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipAnimationTextAnimatorOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipAnimationStagger&) const = default;
    ClipAnimationStagger withUnit(QString value) const { ClipAnimationStagger copy = *this; copy.unit = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimationStagger withOffsetMs(double value) const { ClipAnimationStagger copy = *this; copy.offsetMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipAnimationStagger fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationCaret {
    QString color{};
    double widthPx{};
    double blinkPeriodMs{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipAnimationCaret&) const = default;
    ClipAnimationCaret withColor(QString value) const { ClipAnimationCaret copy = *this; copy.color = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimationCaret withWidthPx(double value) const { ClipAnimationCaret copy = *this; copy.widthPx = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipAnimationCaret withBlinkPeriodMs(double value) const { ClipAnimationCaret copy = *this; copy.blinkPeriodMs = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ClipAnimationCaret fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipAnimation&) const = default;
    ClipAnimation withId(QString value) const { ClipAnimation copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipAnimation withRole(ClipAnimationRole value) const { ClipAnimation copy = *this; copy.role = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipAnimation withPreset(QString value) const { ClipAnimation copy = *this; copy.preset = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipAnimation withDurationMs(double value) const { ClipAnimation copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineClipAnimationLinksItemOption0&) const = default;
    TimelineClipAnimationLinksItemOption0 withTarget(TimelineClipAnimationLinksItemOption0Target value) const { TimelineClipAnimationLinksItemOption0 copy = *this; copy.target = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClipAnimationLinksItemOption0 withSourceClipId(QString value) const { TimelineClipAnimationLinksItemOption0 copy = *this; copy.sourceClipId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineClipAnimationLinksItemOption0 withSource(TimelineClipAnimationLinksItemOption0Source value) const { TimelineClipAnimationLinksItemOption0 copy = *this; copy.source = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineClipAnimationLinksItemOption0 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem {
    double timeMs{};
    double value{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem&) const = default;
    TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem withTimeMs(double value) const { TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem copy = *this; copy.timeMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem withValue(double value) const { TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem copy = *this; copy.value = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineClipAnimationLinksItemOption1&) const = default;
    TimelineClipAnimationLinksItemOption1 withTarget(TimelineClipAnimationLinksItemOption1Target value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.target = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClipAnimationLinksItemOption1 withKind(QString value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineClipAnimationLinksItemOption1 withAmplitude(double value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.amplitude = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineClipAnimationLinksItemOption1 withFrequencyHz(double value) const { TimelineClipAnimationLinksItemOption1 copy = *this; copy.frequencyHz = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static TimelineClipAnimationLinksItemOption1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipMask&) const = default;
    ClipMask withKind(QString value) const { ClipMask copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipMatte {
    QString sourceClipId{};
    QString mode{};
    std::optional<bool> invert{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipMatte&) const = default;
    ClipMatte withSourceClipId(QString value) const { ClipMatte copy = *this; copy.sourceClipId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipMatte withMode(QString value) const { ClipMatte copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipMatte fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipGeneratedMatteSourceRange {
    double fromMs{};
    double toMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipGeneratedMatteSourceRange&) const = default;
    ClipGeneratedMatteSourceRange withFromMs(double value) const { ClipGeneratedMatteSourceRange copy = *this; copy.fromMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipGeneratedMatteSourceRange withToMs(double value) const { ClipGeneratedMatteSourceRange copy = *this; copy.toMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipGeneratedMatteSourceRange fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipGeneratedMatteVersionsItem&) const = default;
    ClipGeneratedMatteVersionsItem withAssetId(QString value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipGeneratedMatteVersionsItem withSourceAssetId(QString value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.sourceAssetId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipGeneratedMatteVersionsItem withCreatedAt(QString value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.createdAt = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipGeneratedMatteVersionsItem withSettings(QJsonValue value) const { ClipGeneratedMatteVersionsItem copy = *this; copy.settings = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipGeneratedMatteVersionsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipGeneratedMatte&) const = default;
    ClipGeneratedMatte withAssetId(QString value) const { ClipGeneratedMatte copy = *this; copy.assetId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipGeneratedMatte withSourceAssetId(QString value) const { ClipGeneratedMatte copy = *this; copy.sourceAssetId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ClipGeneratedMatte withSourceRange(ClipGeneratedMatteSourceRange value) const { ClipGeneratedMatte copy = *this; copy.sourceRange = std::move(value); copy.omittedFields_.reset(2); return copy; }
    ClipGeneratedMatte withSettings(QJsonValue value) const { ClipGeneratedMatte copy = *this; copy.settings = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static ClipGeneratedMatte fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackBindingOffset {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TrackBindingOffset&) const = default;
    TrackBindingOffset withX(double value) const { TrackBindingOffset copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackBindingOffset withY(double value) const { TrackBindingOffset copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TrackBindingOffset fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TrackBinding&) const = default;
    TrackBinding withTrackId(QString value) const { TrackBinding copy = *this; copy.trackId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TrackBinding withMode(TrackBindingMode value) const { TrackBinding copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TrackBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ReframeSample&) const = default;
    ReframeSample withSourceMs(double value) const { ReframeSample copy = *this; copy.sourceMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ReframeSample withX(double value) const { ReframeSample copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ReframeSample withY(double value) const { ReframeSample copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ReframeSample fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ReframeKeyframe {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> zoom{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ReframeKeyframe&) const = default;
    ReframeKeyframe withSourceMs(double value) const { ReframeKeyframe copy = *this; copy.sourceMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ReframeKeyframe withX(double value) const { ReframeKeyframe copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ReframeKeyframe withY(double value) const { ReframeKeyframe copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ReframeKeyframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipReframe&) const = default;
    ClipReframe withMode(ClipReframeMode value) const { ClipReframe copy = *this; copy.mode = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ClipReframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTimeRemapKeyframesItem {
    double t{};
    double sourceMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTimeRemapKeyframesItem&) const = default;
    ClipTimeRemapKeyframesItem withT(double value) const { ClipTimeRemapKeyframesItem copy = *this; copy.t = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipTimeRemapKeyframesItem withSourceMs(double value) const { ClipTimeRemapKeyframesItem copy = *this; copy.sourceMs = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipTimeRemapKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTimeRemap {
    List<ClipTimeRemapKeyframesItem> keyframes{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipTimeRemap&) const = default;
    ClipTimeRemap withKeyframes(List<ClipTimeRemapKeyframesItem> value) const { ClipTimeRemap copy = *this; copy.keyframes = std::move(value); copy.omittedFields_.reset(0); return copy; }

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

    bool operator==(const MidiExpressionPoint&) const = default;
    MidiExpressionPoint withTick(int64_t value) const { MidiExpressionPoint copy = *this; copy.tick = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiExpressionPoint withValue(double value) const { MidiExpressionPoint copy = *this; copy.value = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static MidiExpressionPoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

struct MidiNote {
    QString id{};
    int64_t pitch{};
    int64_t velocity{};
    int64_t startTick{};
    int64_t durationTick{};
    std::optional<bool> muted{};
    std::optional<int64_t> channel{};
    std::optional<int64_t> releaseVelocity{};
    std::optional<Box<MidiNoteExpression>> expression{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    bool operator==(const MidiNote&) const = default;
    MidiNote withId(QString value) const { MidiNote copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiNote withPitch(int64_t value) const { MidiNote copy = *this; copy.pitch = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiNote withVelocity(int64_t value) const { MidiNote copy = *this; copy.velocity = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MidiNote withStartTick(int64_t value) const { MidiNote copy = *this; copy.startTick = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MidiNote withDurationTick(int64_t value) const { MidiNote copy = *this; copy.durationTick = std::move(value); copy.omittedFields_.reset(4); return copy; }

    static MidiNote fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MidiControllerPoint {
    QString id{};
    int64_t tick{};
    int64_t value{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const MidiControllerPoint&) const = default;
    MidiControllerPoint withId(QString value) const { MidiControllerPoint copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiControllerPoint withTick(int64_t value) const { MidiControllerPoint copy = *this; copy.tick = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiControllerPoint withValue(int64_t value) const { MidiControllerPoint copy = *this; copy.value = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static MidiControllerPoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MidiControllerLane&) const = default;
    MidiControllerLane withId(QString value) const { MidiControllerLane copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MidiControllerLane withKind(MidiControllerKind value) const { MidiControllerLane copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MidiControllerLane withPoints(List<MidiControllerPoint> value) const { MidiControllerLane copy = *this; copy.points = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static MidiControllerLane fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ClipHarmony&) const = default;
    ClipHarmony withStyle(ClipHarmonyStyle value) const { ClipHarmony copy = *this; copy.style = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ClipHarmony withInput(ClipHarmonyInput value) const { ClipHarmony copy = *this; copy.input = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ClipHarmony fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipPatternRowCyclesValue {
    int64_t cycleOffset{};
    std::optional<int64_t> lastCycle{};
    std::optional<int64_t> wanderPos{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineClipPatternRowCyclesValue&) const = default;
    TimelineClipPatternRowCyclesValue withCycleOffset(int64_t value) const { TimelineClipPatternRowCyclesValue copy = *this; copy.cycleOffset = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static TimelineClipPatternRowCyclesValue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClip {
    QString id{};
    QString trackId{};
    QString name{};
    double startMs{};
    double durationMs{};
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    std::optional<double> loopLengthMs{};
    std::optional<int64_t> transpose{};
    std::optional<int64_t> velocityOffset{};
    std::optional<Box<TimelineClipQuantize>> quantize{};
    TimelineClipMediaType mediaType{};
    TimelineClipSourceType sourceType{};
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
    TimelineClipStatus status{};
    bool locked{};
    std::optional<bool> muted{};
    std::optional<bool> hidden{};
    List<ClipVersion> versions{};
    std::optional<double> opacity{};
    std::optional<TimelineClipBlendMode> blendMode{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    std::optional<double> volumeDb{};
    std::optional<double> fadeInMs{};
    std::optional<double> fadeOutMs{};
    std::optional<ClipFadeShapeEnum> fadeInShape{};
    std::optional<ClipFadeShapeEnum> fadeOutShape{};
    std::optional<List<ClipAudioEffect>> audioEffects{};
    std::optional<ClipAudioRole> audioRole{};
    std::optional<Box<ClipBypassedFixedEffects>> bypassedFixedEffects{};
    std::optional<Box<ClipTransform>> transform{};
    std::optional<Box<ClipLayout>> layout{};
    std::optional<Box<ClipFlexItem>> flexItem{};
    std::optional<Box<ClipRepeater>> repeater{};
    std::optional<Box<TimelineClipMotionBlur>> motionBlur{};
    std::optional<Box<TimelineClipSteppedTime>> steppedTime{};
    std::optional<Box<TimelineClipTemporalEcho>> temporalEcho{};
    std::optional<double> borderRadius{};
    std::optional<Box<ClipCrop>> crop{};
    std::optional<List<ClipEffect>> effects{};
    std::optional<Box<ClipTransition>> transitionIn{};
    std::optional<Box<ClipTextStyle>> textStyle{};
    std::optional<Box<ClipShapeStyle>> shapeStyle{};
    std::optional<Box<ClipModel3DStyle>> model3dStyle{};
    std::optional<Box<ClipCaption>> caption{};
    std::optional<QString> speaker{};
    std::optional<QString> paragraphId{};
    std::optional<QString> labelColor{};
    std::optional<List<ClipAnimation>> animations{};
    std::optional<List<AnimationPropertyCurve>> paramCurves{};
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
    std::optional<List<MidiNote>> notes{};
    std::optional<List<MidiControllerLane>> controllers{};
    std::optional<Box<ClipHarmony>> harmony{};
    std::optional<Box<StepPattern>> pattern{};
    std::optional<int64_t> patternPhaseTicks{};
    std::optional<QJsonValue> patternRowCycles{};
    QJsonObject extras;
    std::bitset<10> omittedFields_{};

    bool operator==(const TimelineClip&) const = default;
    TimelineClip withId(QString value) const { TimelineClip copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineClip withTrackId(QString value) const { TimelineClip copy = *this; copy.trackId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineClip withName(QString value) const { TimelineClip copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineClip withStartMs(double value) const { TimelineClip copy = *this; copy.startMs = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TimelineClip withDurationMs(double value) const { TimelineClip copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TimelineClip withMediaType(TimelineClipMediaType value) const { TimelineClip copy = *this; copy.mediaType = std::move(value); copy.omittedFields_.reset(5); return copy; }
    TimelineClip withSourceType(TimelineClipSourceType value) const { TimelineClip copy = *this; copy.sourceType = std::move(value); copy.omittedFields_.reset(6); return copy; }
    TimelineClip withStatus(TimelineClipStatus value) const { TimelineClip copy = *this; copy.status = std::move(value); copy.omittedFields_.reset(7); return copy; }
    TimelineClip withLocked(bool value) const { TimelineClip copy = *this; copy.locked = std::move(value); copy.omittedFields_.reset(8); return copy; }
    TimelineClip withVersions(List<ClipVersion> value) const { TimelineClip copy = *this; copy.versions = std::move(value); copy.omittedFields_.reset(9); return copy; }

    static TimelineClip fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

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

    bool operator==(const TimelineMarker&) const = default;
    TimelineMarker withId(QString value) const { TimelineMarker copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineMarker withTimeMs(double value) const { TimelineMarker copy = *this; copy.timeMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineMarker withLabel(QString value) const { TimelineMarker copy = *this; copy.label = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineMarker fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineDocumentStoryboardMaterializationsItem {
    QString boardId{};
    std::vector<QString> elementKeys{};
    std::optional<TimelineDocumentStoryboardMaterializationsItemStage> stage{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineDocumentStoryboardMaterializationsItem&) const = default;
    TimelineDocumentStoryboardMaterializationsItem withBoardId(QString value) const { TimelineDocumentStoryboardMaterializationsItem copy = *this; copy.boardId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineDocumentStoryboardMaterializationsItem withElementKeys(std::vector<QString> value) const { TimelineDocumentStoryboardMaterializationsItem copy = *this; copy.elementKeys = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineDocumentStoryboardMaterializationsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TranscriptLine {
    QString id{};
    QString text{};
    double beatStartMs{};
    std::vector<QString> clipIds{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const TranscriptLine&) const = default;
    TranscriptLine withId(QString value) const { TranscriptLine copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TranscriptLine withText(QString value) const { TranscriptLine copy = *this; copy.text = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TranscriptLine withBeatStartMs(double value) const { TranscriptLine copy = *this; copy.beatStartMs = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TranscriptLine withClipIds(std::vector<QString> value) const { TranscriptLine copy = *this; copy.clipIds = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static TranscriptLine fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineTempoTimeSignature {
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineTempoTimeSignature&) const = default;
    TimelineTempoTimeSignature withBeatsPerBar(int64_t value) const { TimelineTempoTimeSignature copy = *this; copy.beatsPerBar = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineTempoTimeSignature withBeatUnit(int64_t value) const { TimelineTempoTimeSignature copy = *this; copy.beatUnit = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineTempoTimeSignature fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineTempo {
    double bpm{};
    double offsetMs{};
    TimelineTempoTimeSignature timeSignature{};
    std::optional<Box<MusicKey>> key{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineTempo&) const = default;
    TimelineTempo withBpm(double value) const { TimelineTempo copy = *this; copy.bpm = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineTempo withOffsetMs(double value) const { TimelineTempo copy = *this; copy.offsetMs = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineTempo withTimeSignature(TimelineTempoTimeSignature value) const { TimelineTempo copy = *this; copy.timeSignature = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineTempo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineMasterChannel {
    double volumeDb{};
    std::optional<double> pan{};
    std::optional<List<TrackEffect>> effects{};
    std::optional<bool> limiter{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineMasterChannel&) const = default;
    TimelineMasterChannel withVolumeDb(double value) const { TimelineMasterChannel copy = *this; copy.volumeDb = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static TimelineMasterChannel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineMusic {
    std::optional<double> autoCrossfadeMs{};
    std::optional<std::vector<QString>> promptHistory{};
    QJsonObject extras;

    bool operator==(const TimelineMusic&) const = default;

    static TimelineMusic fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionReferenceBinding {
    ProductionReferenceKind kind{};
    QString asset_id{};  // zod: .trim()
    std::optional<QString> entity_id{};  // zod: .trim()
    std::optional<QString> label{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProductionReferenceBinding&) const = default;
    ProductionReferenceBinding withKind(ProductionReferenceKind value) const { ProductionReferenceBinding copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionReferenceBinding withAssetId(QString value) const { ProductionReferenceBinding copy = *this; copy.asset_id = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static ProductionReferenceBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CreativeContextOrigin {
    QString document_id{};  // zod: .trim()
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<QString> authoring_fingerprint{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const CreativeContextOrigin&) const = default;
    CreativeContextOrigin withDocumentId(QString value) const { CreativeContextOrigin copy = *this; copy.document_id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    CreativeContextOrigin withDocumentKind(CreativeContextOriginDocumentKind value) const { CreativeContextOrigin copy = *this; copy.document_kind = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static CreativeContextOrigin fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const CreativeContext&) const = default;
    CreativeContext withSchemaVersion(int64_t value) const { CreativeContext copy = *this; copy.schema_version = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static CreativeContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupGenerationSettingsVideo {
    QString provider{};
    QString model{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSetupGenerationSettingsVideo&) const = default;
    TimelineSetupGenerationSettingsVideo withProvider(QString value) const { TimelineSetupGenerationSettingsVideo copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSetupGenerationSettingsVideo withModel(QString value) const { TimelineSetupGenerationSettingsVideo copy = *this; copy.model = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineSetupGenerationSettingsVideo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupGenerationSettingsVoice {
    QString provider{};
    QString model{};
    QString voice{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineSetupGenerationSettingsVoice&) const = default;
    TimelineSetupGenerationSettingsVoice withProvider(QString value) const { TimelineSetupGenerationSettingsVoice copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSetupGenerationSettingsVoice withModel(QString value) const { TimelineSetupGenerationSettingsVoice copy = *this; copy.model = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineSetupGenerationSettingsVoice withVoice(QString value) const { TimelineSetupGenerationSettingsVoice copy = *this; copy.voice = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineSetupGenerationSettingsVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineSetupPreparedGenerationRequestsItem&) const = default;
    TimelineSetupPreparedGenerationRequestsItem withClipId(QString value) const { TimelineSetupPreparedGenerationRequestsItem copy = *this; copy.clip_id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSetupPreparedGenerationRequestsItem withRequestId(QString value) const { TimelineSetupPreparedGenerationRequestsItem copy = *this; copy.request_id = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineSetupPreparedGenerationRequestsItem withKind(TimelineSetupPreparedGenerationRequestsItemKind value) const { TimelineSetupPreparedGenerationRequestsItem copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineSetupPreparedGenerationRequestsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupPreparedGeneration {
    QString batch_id{};
    QString fingerprint{};
    TimelineSetupPreparedGenerationStatus status{};
    List<TimelineSetupPreparedGenerationRequestsItem> requests{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const TimelineSetupPreparedGeneration&) const = default;
    TimelineSetupPreparedGeneration withBatchId(QString value) const { TimelineSetupPreparedGeneration copy = *this; copy.batch_id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSetupPreparedGeneration withFingerprint(QString value) const { TimelineSetupPreparedGeneration copy = *this; copy.fingerprint = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineSetupPreparedGeneration withStatus(TimelineSetupPreparedGenerationStatus value) const { TimelineSetupPreparedGeneration copy = *this; copy.status = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineSetupPreparedGeneration withRequests(List<TimelineSetupPreparedGenerationRequestsItem> value) const { TimelineSetupPreparedGeneration copy = *this; copy.requests = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static TimelineSetupPreparedGeneration fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionSpeechBindingVoice {
    QString provider{};  // zod: .trim()
    QString model{};  // zod: .trim()
    QString voice{};  // zod: .trim()
    std::optional<QJsonValue> settings{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const ProductionSpeechBindingVoice&) const = default;
    ProductionSpeechBindingVoice withProvider(QString value) const { ProductionSpeechBindingVoice copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionSpeechBindingVoice withModel(QString value) const { ProductionSpeechBindingVoice copy = *this; copy.model = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ProductionSpeechBindingVoice withVoice(QString value) const { ProductionSpeechBindingVoice copy = *this; copy.voice = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ProductionSpeechBindingVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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
};

struct ProductionReference {
    QString uri{};  // zod: .trim()
    std::optional<QString> name{};  // zod: .trim()
    std::optional<QString> revision{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    bool operator==(const ProductionReference&) const = default;
    ProductionReference withUri(QString value) const { ProductionReference copy = *this; copy.uri = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static ProductionReference fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const ProductionProtectedInput&) const = default;
    ProductionProtectedInput withId(QString value) const { ProductionProtectedInput copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    ProductionProtectedInput withKind(ProductionProtectedContentKind value) const { ProductionProtectedInput copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(1); return copy; }
    ProductionProtectedInput withAllowedTransformations(std::vector<ProductionProtectedTransformation> value) const { ProductionProtectedInput copy = *this; copy.allowed_transformations = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static ProductionProtectedInput fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const Production&) const = default;
    Production withSchemaVersion(int64_t value) const { Production copy = *this; copy.schema_version = std::move(value); copy.omittedFields_.reset(0); return copy; }
    Production withSpeechMode(ProductionSpeechMode value) const { Production copy = *this; copy.speech_mode = std::move(value); copy.omittedFields_.reset(1); return copy; }
    Production withRequestedTakeCount(int64_t value) const { Production copy = *this; copy.requested_take_count = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static Production fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineBeat&) const = default;
    TimelineBeat withId(QString value) const { TimelineBeat copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineBeat withPrompt(QString value) const { TimelineBeat copy = *this; copy.prompt = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineBeat withDurationMs(double value) const { TimelineBeat copy = *this; copy.duration_ms = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineBeat fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupDirectorModel {
    QString id{};
    QString provider{};
    std::optional<QString> name{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSetupDirectorModel&) const = default;
    TimelineSetupDirectorModel withId(QString value) const { TimelineSetupDirectorModel copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSetupDirectorModel withProvider(QString value) const { TimelineSetupDirectorModel copy = *this; copy.provider = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineSetupDirectorModel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineSetup&) const = default;
    TimelineSetup withStage(TimelineSetupStage value) const { TimelineSetup copy = *this; copy.stage = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSetup withBrief(QString value) const { TimelineSetup copy = *this; copy.brief = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineSetup fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSourceScenesValue {
    QString groupId{};
    QString hash{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSourceScenesValue&) const = default;
    TimelineSourceScenesValue withGroupId(QString value) const { TimelineSourceScenesValue copy = *this; copy.groupId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSourceScenesValue withHash(QString value) const { TimelineSourceScenesValue copy = *this; copy.hash = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineSourceScenesValue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSource {
    QString lang{};
    QString code{};
    QString bakedAt{};
    QJsonValue scenes{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    bool operator==(const TimelineSource&) const = default;
    TimelineSource withLang(QString value) const { TimelineSource copy = *this; copy.lang = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSource withCode(QString value) const { TimelineSource copy = *this; copy.code = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineSource withBakedAt(QString value) const { TimelineSource copy = *this; copy.bakedAt = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineSource withScenes(QJsonValue value) const { TimelineSource copy = *this; copy.scenes = std::move(value); copy.omittedFields_.reset(3); return copy; }

    static TimelineSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MediaTrackSample&) const = default;
    MediaTrackSample withSourceMs(double value) const { MediaTrackSample copy = *this; copy.sourceMs = std::move(value); copy.omittedFields_.reset(0); return copy; }

    static MediaTrackSample fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MediaTrackProvenance {
    std::optional<QString> provider{};
    std::optional<QString> model{};
    std::optional<QJsonValue> settings{};
    QJsonObject extras;

    bool operator==(const MediaTrackProvenance&) const = default;

    static MediaTrackProvenance fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const MediaTrack&) const = default;
    MediaTrack withId(QString value) const { MediaTrack copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    MediaTrack withClipId(QString value) const { MediaTrack copy = *this; copy.clipId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    MediaTrack withSourceAssetId(QString value) const { MediaTrack copy = *this; copy.sourceAssetId = std::move(value); copy.omittedFields_.reset(2); return copy; }
    MediaTrack withName(QString value) const { MediaTrack copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(3); return copy; }
    MediaTrack withKind(MediaTrackKind value) const { MediaTrack copy = *this; copy.kind = std::move(value); copy.omittedFields_.reset(4); return copy; }
    MediaTrack withSourceStartMs(double value) const { MediaTrack copy = *this; copy.sourceStartMs = std::move(value); copy.omittedFields_.reset(5); return copy; }
    MediaTrack withSourceEndMs(double value) const { MediaTrack copy = *this; copy.sourceEndMs = std::move(value); copy.omittedFields_.reset(6); return copy; }
    MediaTrack withSamples(List<MediaTrackSample> value) const { MediaTrack copy = *this; copy.samples = std::move(value); copy.omittedFields_.reset(7); return copy; }
    MediaTrack withStatus(MediaTrackStatus value) const { MediaTrack copy = *this; copy.status = std::move(value); copy.omittedFields_.reset(8); return copy; }

    static MediaTrack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineCamera2dPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineCamera2dPosition&) const = default;
    TimelineCamera2dPosition withX(double value) const { TimelineCamera2dPosition copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineCamera2dPosition withY(double value) const { TimelineCamera2dPosition copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineCamera2dPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineCamera2dKeyframesItemPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineCamera2dKeyframesItemPosition&) const = default;
    TimelineCamera2dKeyframesItemPosition withX(double value) const { TimelineCamera2dKeyframesItemPosition copy = *this; copy.x = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineCamera2dKeyframesItemPosition withY(double value) const { TimelineCamera2dKeyframesItemPosition copy = *this; copy.y = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineCamera2dKeyframesItemPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineCamera2dKeyframesItem {
    double timeMs{};
    TimelineCamera2dKeyframesItemPosition position{};
    double depthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineCamera2dKeyframesItem&) const = default;
    TimelineCamera2dKeyframesItem withTimeMs(double value) const { TimelineCamera2dKeyframesItem copy = *this; copy.timeMs = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineCamera2dKeyframesItem withPosition(TimelineCamera2dKeyframesItemPosition value) const { TimelineCamera2dKeyframesItem copy = *this; copy.position = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineCamera2dKeyframesItem withDepthPx(double value) const { TimelineCamera2dKeyframesItem copy = *this; copy.depthPx = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineCamera2dKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineCamera2d&) const = default;
    TimelineCamera2d withPosition(TimelineCamera2dPosition value) const { TimelineCamera2d copy = *this; copy.position = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineCamera2d withDepthPx(double value) const { TimelineCamera2d copy = *this; copy.depthPx = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineCamera2d withFocalLengthPx(double value) const { TimelineCamera2d copy = *this; copy.focalLengthPx = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineCamera2d fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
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

    bool operator==(const TimelineDocument&) const = default;
    TimelineDocument withTracks(Rows<TimelineTrack> value) const { TimelineDocument copy = *this; copy.tracks = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineDocument withClips(Rows<TimelineClip> value) const { TimelineDocument copy = *this; copy.clips = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineDocument withMarkers(List<TimelineMarker> value) const { TimelineDocument copy = *this; copy.markers = std::move(value); copy.omittedFields_.reset(2); return copy; }

    static TimelineDocument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSequenceResponseStoryboardMaterializationsItem {
    QString boardId{};
    std::vector<QString> elementKeys{};
    std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> stage{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSequenceResponseStoryboardMaterializationsItem&) const = default;
    TimelineSequenceResponseStoryboardMaterializationsItem withBoardId(QString value) const { TimelineSequenceResponseStoryboardMaterializationsItem copy = *this; copy.boardId = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSequenceResponseStoryboardMaterializationsItem withElementKeys(std::vector<QString> value) const { TimelineSequenceResponseStoryboardMaterializationsItem copy = *this; copy.elementKeys = std::move(value); copy.omittedFields_.reset(1); return copy; }

    static TimelineSequenceResponseStoryboardMaterializationsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSequenceResponse {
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
    Rows<TimelineTrack> tracks{};
    std::optional<List<TimelineTrackFolder>> trackFolders{};
    Rows<TimelineClip> clips{};
    List<TimelineMarker> markers{};
    std::optional<List<TimelineSequenceResponseStoryboardMaterializationsItem>> storyboardMaterializations{};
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
    QString createdAt{};
    QString updatedAt{};
    std::optional<int64_t> schemaVersion{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

    bool operator==(const TimelineSequenceResponse&) const = default;
    TimelineSequenceResponse withId(QString value) const { TimelineSequenceResponse copy = *this; copy.id = std::move(value); copy.omittedFields_.reset(0); return copy; }
    TimelineSequenceResponse withProjectId(QString value) const { TimelineSequenceResponse copy = *this; copy.projectId = std::move(value); copy.omittedFields_.reset(1); return copy; }
    TimelineSequenceResponse withName(QString value) const { TimelineSequenceResponse copy = *this; copy.name = std::move(value); copy.omittedFields_.reset(2); return copy; }
    TimelineSequenceResponse withFps(double value) const { TimelineSequenceResponse copy = *this; copy.fps = std::move(value); copy.omittedFields_.reset(3); return copy; }
    TimelineSequenceResponse withWidth(double value) const { TimelineSequenceResponse copy = *this; copy.width = std::move(value); copy.omittedFields_.reset(4); return copy; }
    TimelineSequenceResponse withHeight(double value) const { TimelineSequenceResponse copy = *this; copy.height = std::move(value); copy.omittedFields_.reset(5); return copy; }
    TimelineSequenceResponse withDurationMs(double value) const { TimelineSequenceResponse copy = *this; copy.durationMs = std::move(value); copy.omittedFields_.reset(6); return copy; }
    TimelineSequenceResponse withTracks(Rows<TimelineTrack> value) const { TimelineSequenceResponse copy = *this; copy.tracks = std::move(value); copy.omittedFields_.reset(7); return copy; }
    TimelineSequenceResponse withClips(Rows<TimelineClip> value) const { TimelineSequenceResponse copy = *this; copy.clips = std::move(value); copy.omittedFields_.reset(8); return copy; }
    TimelineSequenceResponse withMarkers(List<TimelineMarker> value) const { TimelineSequenceResponse copy = *this; copy.markers = std::move(value); copy.omittedFields_.reset(9); return copy; }
    TimelineSequenceResponse withCreatedAt(QString value) const { TimelineSequenceResponse copy = *this; copy.createdAt = std::move(value); copy.omittedFields_.reset(10); return copy; }
    TimelineSequenceResponse withUpdatedAt(QString value) const { TimelineSequenceResponse copy = *this; copy.updatedAt = std::move(value); copy.omittedFields_.reset(11); return copy; }

    static TimelineSequenceResponse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using Document = TimelineSequenceResponse;

// Shared: the UI thread, the save worker and the undo history hold one root.
using Root = std::shared_ptr<const Document>;

}  // namespace nt::schema
