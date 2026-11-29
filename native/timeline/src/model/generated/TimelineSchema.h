// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/api-schemas/timeline.ts
// Regenerate with: npm run generate:timeline-cpp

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

#include <array>
#include <bitset>
#include <cstdint>
#include <memory>
#include <optional>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace nt::schema {

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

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

    static VstPluginRef fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackVstEffect {
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<VstPluginRef> plugin{};
    std::optional<QString> state{};
    double wet{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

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

    static TrackChromaKeyEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using TrackEffect = std::variant<TrackGainEffect, TrackEq3Effect, TrackFilterEffect, TrackCompressorEffect, TrackFableEffect, TrackVstEffect, TrackColorCorrectionEffect, TrackVideoBlurEffect, TrackSharpenEffect, TrackVignetteEffect, TrackChromaKeyEffect, QJsonValue>;
TrackEffect fromJson_TrackEffect(const QJsonValue& val);
QJsonValue toJson_TrackEffect(const TrackEffect& val);

struct JuceMidiInstrument {
    QString type{};
    JuceMidiInstrumentDevice device{};
    QString state{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static SamplerZone fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct SamplerMidiInstrument {
    QString type{};
    std::vector<SamplerZone> zones{};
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

    static ModalMidiInstrument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct VstMidiInstrument {
    QString type{};
    std::optional<VstPluginRef> plugin{};
    std::optional<QString> state{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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
    std::optional<MidiInstrumentWavetableLfo> lfo{};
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
    std::optional<DrumPadFilter> filter{};
    double level{};
    double velocityToLevel{};
    QJsonObject extras;
    std::bitset<17> omittedFields_{};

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
    std::vector<DrumPad> pads{};
    double gainDb{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static TimelineChord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationTargetMixer {
    QString kind{};
    AutomationTargetMixerParam param{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static AutomationTargetMixer fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationTargetDevice {
    QString kind{};
    QString deviceId{};
    QString param{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static AutomationTargetDevice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationTargetClip {
    QString kind{};
    QString property{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static AutomationLanePointsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AutomationLane {
    QString id{};
    AutomationTarget target{};
    std::vector<AutomationLanePointsItem> points{};
    std::optional<bool> enabled{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static AutomationLane fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepKey {
    int64_t tonic{};
    StepKeyMode mode{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static StepKey fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentNote {
    QString type{};
    int64_t pitch{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static StepRowAssignmentNote fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentMelodic {
    QString type{};
    int64_t pitch{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static StepRowAssignmentMelodic fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentKit {
    QString type{};
    int64_t pad{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static StepRowAssignmentKit fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepRowAssignmentDegree {
    QString type{};
    StepDegree degree{};
    int64_t octave{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static StepRowAssignmentDegree fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetCc {
    QString kind{};
    int64_t cc{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static StepAutomationTargetCc fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetPitchBend {
    QString kind{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static StepAutomationTargetPitchBend fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetChannelPressure {
    QString kind{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static StepAutomationTargetChannelPressure fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepAutomationTargetDevice {
    QString kind{};
    QString deviceId{};
    QString param{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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

    static StepConditionAlways fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepConditionRecurrence {
    QString type{};
    int64_t iteration{};
    int64_t cycles{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static StepConditionRecurrence fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepConditionFirst {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static StepConditionFirst fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct StepConditionLast {
    QString type{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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
    std::optional<StepCondition> condition{};
    std::optional<int64_t> midiChannel{};
    std::optional<int64_t> articulation{};
    std::optional<int64_t> velocityRamp{};
    std::optional<int64_t> velocityCurve{};
    std::optional<int64_t> distribution{};
    QJsonObject extras;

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
    std::vector<StepCell> steps{};
    QJsonObject extras;
    std::bitset<13> omittedFields_{};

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
    std::optional<StepKey> key{};
    StepScaleId scale{};
    bool noTranspose{};
    bool scaleQuantize{};
    int64_t midiChannel{};
    StepAutomationMode automationMode{};
    bool mono{};
    QString name{};
    std::optional<StepRowSort> rowSort{};
    std::vector<StepRow> rows{};
    QJsonObject extras;
    std::bitset<17> omittedFields_{};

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
    std::optional<std::vector<TrackEffect>> effects{};
    std::optional<MidiInstrument> instrument{};
    std::optional<double> volumeDb{};
    std::optional<double> pan{};
    std::optional<std::vector<TimelineChord>> chords{};
    std::optional<std::vector<AutomationLane>> automation{};
    std::optional<TimelineTrackAutomationMode> automationMode{};
    std::optional<MusicRole> musicRole{};
    std::optional<StepPattern> stepTemplate{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    static TimelineTrack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineTrackFolder {
    QString id{};
    QString name{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineTrackFolder fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipQuantize {
    TimelineClipQuantizeGrid grid{};
    double strength{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static ProductionGenerationSnapshotSpeech fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionPlayableWindow {
    double startMs{};
    double endMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::optional<std::vector<ProductionGenerationSnapshotReferencesItem>> references{};
    std::optional<std::vector<QString>> requiredCapabilities{};  // zod: .trim()
    std::optional<QString> executionRoute{};  // zod: .trim()
    std::optional<QString> prompt{};  // zod: .trim()
    std::optional<ProductionGenerationSnapshotSpeech> speech{};
    std::optional<QString> provider{};  // zod: .trim()
    std::optional<QString> model{};  // zod: .trim()
    std::optional<QJsonValue> parameters{};
    std::optional<QString> outputFormat{};  // zod: .trim()
    std::optional<int64_t> requestedDurationMs{};
    std::optional<ProductionPlayableWindow> playableWindow{};
    std::optional<QString> parentTakeId{};  // zod: .trim()
    std::optional<ProductionGenerationSnapshotSourceContext> sourceContext{};
    QJsonObject extras;
    std::bitset<9> omittedFields_{};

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

    static CaptionWord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionCandidateResultAudio {
    QString assetId{};  // zod: .trim()
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    std::vector<CaptionWord> words{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    static ProductionCandidateResultAudio fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionCandidateResult {
    double sourceDurationMs{};
    ProductionPlayableWindow playableWindow{};
    std::optional<ProductionCandidateResultAudio> audio{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static ClipVersionGenerationRecipe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipVersionLineDeliverySourceContextVoice {
    QString provider{};  // zod: .trim()
    QString model{};  // zod: .trim()
    QString voice{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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

    static ClipVersionLineDelivery fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipVersionSourceMapping {
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    QJsonObject extras;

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

    static ClipVersionMediaEdit fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MusicKey {
    MusicKeyTonic tonic{};
    MusicKeyMode mode{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::optional<MusicKey> key{};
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
    std::optional<MusicGenerationRecordSplice> splice{};
    std::optional<MusicGenerationRecordAlignment> alignment{};
    std::optional<double> gainDb{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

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
    std::optional<ProductionGenerationSnapshot> productionSnapshot{};
    std::optional<ProductionCandidateResult> productionResult{};
    std::optional<ClipVersionGenerationRecipe> generationRecipe{};
    std::optional<ClipVersionLineDelivery> lineDelivery{};
    std::optional<ClipVersionSourceMapping> sourceMapping{};
    std::optional<ClipVersionMediaEdit> mediaEdit{};
    std::optional<MusicGenerationRecord> musicGeneration{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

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

    static ClipTransformPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransformScale {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipTransformScale fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransformAnchor {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static AnimationKeyframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct AnimationPropertyCurve {
    QString property{};
    std::vector<AnimationKeyframe> keyframes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static AnimationPropertyCurve fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipBypassedFixedEffectsMotion {
    std::optional<ClipTransform> transform{};
    std::optional<std::vector<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    static ClipBypassedFixedEffectsMotion fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipBypassedFixedEffectsOpacity {
    std::optional<double> opacity{};
    std::optional<std::vector<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    static ClipBypassedFixedEffectsOpacity fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipBypassedFixedEffectsVolume {
    std::optional<double> volumeDb{};
    std::optional<std::vector<AnimationPropertyCurve>> curves{};
    QJsonObject extras;

    static ClipBypassedFixedEffectsVolume fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipBypassedFixedEffects {
    std::optional<ClipBypassedFixedEffectsMotion> motion{};
    std::optional<ClipBypassedFixedEffectsOpacity> opacity{};
    std::optional<ClipBypassedFixedEffectsVolume> volume{};
    QJsonObject extras;

    static ClipBypassedFixedEffects fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipLayoutPaddingOption1 {
    std::optional<double> top{};
    std::optional<double> right{};
    std::optional<double> bottom{};
    std::optional<double> left{};
    QJsonObject extras;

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
    std::optional<ClipLayoutPadding> padding{};
    std::optional<ClipLayoutWidth> width{};
    std::optional<ClipLayoutWidth> height{};
    std::optional<ClipLayoutWidth> minWidth{};
    std::optional<ClipLayoutWidth> maxWidth{};
    std::optional<ClipLayoutWidth> minHeight{};
    std::optional<ClipLayoutWidth> maxHeight{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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
    std::optional<ClipLayoutWidth> basis{};
    std::optional<ClipLayoutAlignItems> alignSelf{};
    std::optional<ClipLayoutWidth> width{};
    std::optional<ClipLayoutWidth> height{};
    std::optional<ClipFlexItemMargin> margin{};
    std::optional<ClipFlexItemPosition> position{};
    std::optional<ClipFlexItemInset> inset{};
    QJsonObject extras;

    static ClipFlexItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipRepeaterPositionStep {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipRepeaterPositionStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipRepeaterRowStep {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipRepeaterRowStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipRepeaterColorStep {
    double hueDegrees{};
    std::optional<double> brightness{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static ClipRepeaterColorStep fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipRepeater {
    int64_t count{};
    ClipRepeaterPositionStep positionStep{};
    std::optional<int64_t> columns{};
    std::optional<ClipRepeaterRowStep> rowStep{};
    double timeStepMs{};
    std::optional<ClipRepeaterColorStep> colorStep{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipRepeater fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipMotionBlur {
    int64_t samplesPerFrame{};
    double shutterAngle{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineClipMotionBlur fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipSteppedTime {
    double fps{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static TimelineClipSteppedTime fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipTemporalEcho {
    int64_t copies{};
    double intervalMs{};
    double opacityDecay{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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

    static ClipDenoiseEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipStabilizeAnalysisSource {
    QString assetId{};
    QString mediaPath{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::vector<ClipStabilizeAnalysisSamplesItem> samples{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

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
    std::optional<ClipStabilizeAnalysis> analysis{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipStabilizeEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipDeflickerAnalysisSource {
    QString assetId{};
    QString mediaPath{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipDeflickerAnalysisSource fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipDeflickerAnalysisSamplesItem {
    double timeMs{};
    double stops{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::vector<ClipDeflickerAnalysisSamplesItem> samples{};
    QJsonObject extras;
    std::bitset<8> omittedFields_{};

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
    std::optional<ClipDeflickerAnalysis> analysis{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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

    static EffectMaskVertex fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct EffectMask {
    QString id{};
    QString shape{};
    std::vector<EffectMaskVertex> vertices{};
    std::optional<double> feather{};
    std::optional<double> opacity{};
    std::optional<double> expansion{};
    std::optional<bool> inverted{};
    std::optional<EffectMaskMode> mode{};
    std::optional<bool> enabled{};
    std::optional<QString> name{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static EffectMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipSecondaryColorEffectHueCurveItem {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipSecondaryColorEffectHueCurveItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipSecondaryColorEffect {
    std::optional<std::vector<EffectMask>> masks{};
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
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueCurve{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> saturationCurve{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipSecondaryColorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipExposureEffect {
    std::optional<std::vector<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    std::optional<double> blacks{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipExposureEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipHueSatCurvesEffect {
    std::optional<std::vector<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueVsSat{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueVsHue{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueVsLuma{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> lumaVsSat{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> satVsSat{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipHueSatCurvesEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipColorEffect {
    std::optional<std::vector<EffectMask>> masks{};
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

    static ClipColorEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipBlurEffect {
    std::optional<std::vector<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    double radius{};
    std::optional<double> sigma{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static ClipDropShadowEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipVignetteEffect {
    std::optional<std::vector<EffectMask>> masks{};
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

    static ClipVignetteEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipSharpenEffect {
    std::optional<std::vector<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    double amount{};
    std::optional<double> radius{};
    std::optional<double> threshold{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static ClipChromaKeyEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CurvePoint {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static CurvePoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipCurvesEffect {
    std::optional<std::vector<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::vector<CurvePoint> master{};
    std::optional<std::vector<CurvePoint>> r{};
    std::optional<std::vector<CurvePoint>> g{};
    std::optional<std::vector<CurvePoint>> b{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static ClipLevelsEffect fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipLiftGammaGainEffect {
    std::optional<std::vector<EffectMask>> masks{};
    QString id{};
    QString type{};
    bool enabled{};
    std::array<double, 3> lift{};
    std::array<double, 3> gamma{};
    std::array<double, 3> gain{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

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

    static ClipTransitionOption0Slide fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTransitionOption0Zoom {
    QString type{};
    double durationMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static ClipTextStyleShadow fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTextStyleBackground {
    QString color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipTextStyleBackground fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillSolid {
    QString type{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ShapeFillSolid fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillLinearStopsItem {
    double offset{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ShapeFillLinearStopsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillLinear {
    QString type{};
    double angle{};
    std::vector<ShapeFillLinearStopsItem> stops{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ShapeFillLinear fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillRadialStopsItem {
    double offset{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ShapeFillRadialStopsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ShapeFillRadial {
    QString type{};
    std::vector<ShapeFillRadialStopsItem> stops{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::optional<ClipTextStyleStroke> stroke{};
    std::optional<ClipTextStyleShadow> shadow{};
    std::optional<ClipTextStyleBackground> background{};
    std::optional<ShapeFill> fill{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipTextStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

using ClipShapeStyleFill = std::variant<QString, ShapeFill, QJsonValue>;
ClipShapeStyleFill fromJson_ClipShapeStyleFill(const QJsonValue& val);
QJsonValue toJson_ClipShapeStyleFill(const ClipShapeStyleFill& val);

struct ClipShapeStyle {
    QString kind{};
    std::optional<ClipShapeStyleFill> fill{};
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
    std::optional<ShapeFill> fillStyle{};
    std::optional<std::vector<double>> dash{};
    std::optional<QString> lineCap{};
    std::optional<QString> lineJoin{};
    std::optional<double> trimStart{};
    std::optional<double> trimEnd{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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

    static ClipModel3DCamera fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DAnimation {
    std::optional<QString> clipName{};
    bool loop{};
    double speed{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipModel3DAnimation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DStyleBackgroundTrue {
    bool transparent{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static ClipModel3DStyleBackgroundTrue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DStyleBackgroundFalse {
    bool transparent{};
    QString color{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static ClipModel3DStyleReference fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipModel3DStyle {
    ClipModel3DCamera camera{};
    ClipModel3DAnimation animation{};
    ClipModel3DStyleLighting lighting{};
    double lightIntensity{};
    ClipModel3DStyleBackground background{};
    std::optional<ClipModel3DStyleBake> bake{};
    std::optional<ClipModel3DStyleReference> reference{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    static ClipModel3DStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CaptionStyleOutline {
    QString color{};
    double widthPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static CaptionStyleOutline fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CaptionStyleBackground {
    QString color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static CaptionStyleBackground fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CaptionStyle {
    std::optional<QString> fontFamily{};
    std::optional<double> fontSizeFrac{};
    std::optional<QString> color{};
    std::optional<QString> activeColor{};
    std::optional<CaptionStyleOutline> outline{};
    std::optional<double> bottomMarginFrac{};
    std::optional<CaptionStyleBackground> background{};
    QJsonObject extras;

    static CaptionStyle fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipCaption {
    std::vector<CaptionWord> words{};
    std::optional<CaptionStyle> style{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static ClipCaption fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationBeat {
    int64_t index{};
    ClipAnimationBeatScope scope{};
    std::optional<double> offsetMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static CustomClipAnimationBakedFrom fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CustomClipAnimation {
    std::optional<QString> scriptId{};
    std::optional<QString> code{};
    std::optional<QString> bakedAt{};
    std::optional<CustomClipAnimationTimeBase> timeBase{};
    std::vector<AnimationPropertyCurve> curves{};
    std::optional<CustomClipAnimationMask> mask{};
    std::optional<CustomClipAnimationBakedFrom> bakedFrom{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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

    static ClipAnimationStyleTracksItemKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationStyleTracksItem {
    QString target{};
    std::vector<ClipAnimationStyleTracksItemKeyframesItem> keyframes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static ClipAnimationTextAnimatorOption0 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationTextAnimatorOption1 {
    QString kind{};
    std::optional<QString> charset{};
    std::optional<double> seed{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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

    static ClipAnimationStagger fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimationCaret {
    QString color{};
    double widthPx{};
    double blinkPeriodMs{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static ClipAnimationCaret fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipAnimation {
    QString id{};
    ClipAnimationRole role{};
    QString preset{};
    double durationMs{};
    std::optional<double> delayMs{};
    std::optional<ClipAnimationBeat> beat{};
    std::optional<QString> easing{};
    std::optional<bool> enabled{};
    std::optional<QJsonValue> params{};
    std::optional<CustomClipAnimation> custom{};
    std::optional<std::vector<ClipAnimationStyleTracksItem>> styleTracks{};
    std::optional<ClipAnimationTextAnimator> textAnimator{};
    std::optional<ClipAnimationStagger> stagger{};
    std::optional<ClipAnimationCaret> caret{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static TimelineClipAnimationLinksItemOption0 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem {
    double timeMs{};
    double value{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipAnimationLinksItemOption1 {
    TimelineClipAnimationLinksItemOption1Target target{};
    QString kind{};
    double amplitude{};
    std::optional<std::vector<TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem>> amplitudeKeyframes{};
    double frequencyHz{};
    std::optional<double> seed{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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

    static ClipMask fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipMatte {
    QString sourceClipId{};
    QString mode{};
    std::optional<bool> invert{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipMatte fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipGeneratedMatteSourceRange {
    double fromMs{};
    double toMs{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::optional<std::vector<ClipGeneratedMatteVersionsItem>> versions{};
    std::optional<ClipGeneratedMatteStatus> status{};
    std::optional<QString> error{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    static ClipGeneratedMatte fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackBindingOffset {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TrackBindingOffset fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TrackBinding {
    QString trackId{};
    TrackBindingMode mode{};
    std::optional<TrackBindingOffset> offset{};
    std::optional<double> scale{};
    std::optional<double> rotationOffset{};
    std::optional<double> smoothing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static ReframeKeyframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipReframe {
    ClipReframeMode mode{};
    std::optional<QString> trackId{};
    std::optional<double> safeMargin{};
    std::optional<double> smoothing{};
    std::optional<std::vector<ReframeSample>> samples{};
    std::optional<std::vector<ReframeKeyframe>> keyframes{};
    std::optional<QString> sourceAssetId{};
    std::optional<double> sourceWidth{};
    std::optional<double> sourceHeight{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static ClipReframe fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTimeRemapKeyframesItem {
    double t{};
    double sourceMs{};
    std::optional<QString> easing{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static ClipTimeRemapKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ClipTimeRemap {
    std::vector<ClipTimeRemapKeyframesItem> keyframes{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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

    static MidiExpressionPoint fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MidiNoteExpression {
    std::optional<std::vector<MidiExpressionPoint>> pitch{};
    std::optional<std::vector<MidiExpressionPoint>> volume{};
    std::optional<std::vector<MidiExpressionPoint>> pan{};
    std::optional<std::vector<MidiExpressionPoint>> brightness{};
    QJsonObject extras;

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
    std::optional<MidiNoteExpression> expression{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    static MidiNote fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MidiControllerPoint {
    QString id{};
    int64_t tick{};
    int64_t value{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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
    std::vector<MidiControllerPoint> points{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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

    static ClipHarmony fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineClipPatternRowCyclesValue {
    int64_t cycleOffset{};
    std::optional<int64_t> lastCycle{};
    std::optional<int64_t> wanderPos{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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
    std::optional<TimelineClipQuantize> quantize{};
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
    std::vector<ClipVersion> versions{};
    std::optional<double> opacity{};
    std::optional<TimelineClipBlendMode> blendMode{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    std::optional<double> volumeDb{};
    std::optional<double> fadeInMs{};
    std::optional<double> fadeOutMs{};
    std::optional<ClipFadeShapeEnum> fadeInShape{};
    std::optional<ClipFadeShapeEnum> fadeOutShape{};
    std::optional<std::vector<ClipAudioEffect>> audioEffects{};
    std::optional<ClipAudioRole> audioRole{};
    std::optional<ClipBypassedFixedEffects> bypassedFixedEffects{};
    std::optional<ClipTransform> transform{};
    std::optional<ClipLayout> layout{};
    std::optional<ClipFlexItem> flexItem{};
    std::optional<ClipRepeater> repeater{};
    std::optional<TimelineClipMotionBlur> motionBlur{};
    std::optional<TimelineClipSteppedTime> steppedTime{};
    std::optional<TimelineClipTemporalEcho> temporalEcho{};
    std::optional<double> borderRadius{};
    std::optional<ClipCrop> crop{};
    std::optional<std::vector<ClipEffect>> effects{};
    std::optional<ClipTransition> transitionIn{};
    std::optional<ClipTextStyle> textStyle{};
    std::optional<ClipShapeStyle> shapeStyle{};
    std::optional<ClipModel3DStyle> model3dStyle{};
    std::optional<ClipCaption> caption{};
    std::optional<QString> speaker{};
    std::optional<QString> paragraphId{};
    std::optional<QString> labelColor{};
    std::optional<std::vector<ClipAnimation>> animations{};
    std::optional<std::vector<AnimationPropertyCurve>> paramCurves{};
    std::optional<std::vector<TimelineClipAnimationLinksItem>> animationLinks{};
    std::optional<QString> parentId{};
    std::optional<QString> sourceScene{};
    std::optional<ClipMask> mask{};
    std::optional<ClipMatte> matte{};
    std::optional<ClipGeneratedMatte> generatedMatte{};
    std::optional<TrackBinding> trackBinding{};
    std::optional<ClipReframe> reframe{};
    std::optional<ClipTimeRemap> timeRemap{};
    std::optional<QString> compositionId{};
    std::optional<QJsonValue> compositionParams{};
    std::optional<std::shared_ptr<const std::vector<MidiNote>>> notes{};
    std::optional<std::vector<MidiControllerLane>> controllers{};
    std::optional<ClipHarmony> harmony{};
    std::optional<StepPattern> pattern{};
    std::optional<int64_t> patternPhaseTicks{};
    std::optional<QJsonValue> patternRowCycles{};
    QJsonObject extras;
    std::bitset<10> omittedFields_{};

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

    static TimelineMarker fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineDocumentStoryboardMaterializationsItem {
    QString boardId{};
    std::vector<QString> elementKeys{};
    std::optional<TimelineDocumentStoryboardMaterializationsItemStage> stage{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static TranscriptLine fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineTempoTimeSignature {
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineTempoTimeSignature fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineTempo {
    double bpm{};
    double offsetMs{};
    TimelineTempoTimeSignature timeSignature{};
    std::optional<MusicKey> key{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static TimelineTempo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineMasterChannel {
    double volumeDb{};
    std::optional<double> pan{};
    std::optional<std::vector<TrackEffect>> effects{};
    std::optional<bool> limiter{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static TimelineMasterChannel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineMusic {
    std::optional<double> autoCrossfadeMs{};
    std::optional<std::vector<QString>> promptHistory{};
    QJsonObject extras;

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

    static ProductionReferenceBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct CreativeContextOrigin {
    QString document_id{};  // zod: .trim()
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<QString> authoring_fingerprint{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::optional<std::vector<ProductionReferenceBinding>> reference_bindings{};
    std::optional<CreativeContextOrigin> origin{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    static CreativeContext fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupGenerationSettingsVideo {
    QString provider{};
    QString model{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineSetupGenerationSettingsVideo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupGenerationSettingsVoice {
    QString provider{};
    QString model{};
    QString voice{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static TimelineSetupGenerationSettingsVoice fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupGenerationSettings {
    std::optional<TimelineSetupGenerationSettingsVideo> video{};
    std::optional<TimelineSetupGenerationSettingsVoice> voice{};
    QJsonObject extras;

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

    static TimelineSetupPreparedGenerationRequestsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupPreparedGeneration {
    QString batch_id{};
    QString fingerprint{};
    TimelineSetupPreparedGenerationStatus status{};
    std::vector<TimelineSetupPreparedGenerationRequestsItem> requests{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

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
    std::optional<ProductionSpeechBindingVoice> voice{};
    QJsonObject extras;

    static ProductionSpeechBinding fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ProductionReference {
    QString uri{};  // zod: .trim()
    std::optional<QString> name{};  // zod: .trim()
    std::optional<QString> revision{};  // zod: .trim()
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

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

    static ProductionProtectedInput fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct Production {
    int64_t schema_version = 1;
    std::optional<ProductionEditorialPurpose> editorial_purpose{};
    std::optional<ProductionVisualTreatment> visual_treatment{};
    ProductionSpeechMode speech_mode = ProductionSpeechMode::None;
    std::optional<ProductionSpeechBinding> speech_binding{};
    std::optional<std::vector<ProductionReferenceBinding>> reference_bindings{};
    std::optional<std::vector<ProductionReference>> references{};
    std::optional<ProductionMediaStrategy> media_strategy{};
    std::optional<std::vector<ProductionProtectedInput>> protected_inputs{};
    std::optional<int64_t> duration_ms{};
    std::optional<int64_t> speech_duration_ms{};
    std::optional<QString> local_direction{};  // zod: .trim()
    int64_t requested_take_count = 1;
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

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
    std::optional<Production> production{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static TimelineBeat fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetupDirectorModel {
    QString id{};
    QString provider{};
    std::optional<QString> name{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineSetupDirectorModel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSetup {
    TimelineSetupStage stage{};
    QString brief{};
    std::optional<QString> format{};
    std::optional<bool> voiceover{};
    std::optional<CreativeContext> creative_context{};
    std::optional<QString> production_review_fingerprint{};
    std::optional<TimelineSetupGenerationSettings> generation_settings{};
    std::optional<TimelineSetupPreparedGeneration> prepared_generation{};
    std::optional<std::vector<TimelineBeat>> beats{};
    std::optional<TimelineSetupDirectorModel> directorModel{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineSetup fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSourceScenesValue {
    QString groupId{};
    QString hash{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static MediaTrackSample fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct MediaTrackProvenance {
    std::optional<QString> provider{};
    std::optional<QString> model{};
    std::optional<QJsonValue> settings{};
    QJsonObject extras;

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
    std::vector<MediaTrackSample> samples{};
    std::optional<double> confidence{};
    MediaTrackStatus status{};
    std::optional<MediaTrackProvenance> provenance{};
    QJsonObject extras;
    std::bitset<9> omittedFields_{};

    static MediaTrack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineCamera2dPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    static TimelineCamera2dPosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineCamera2dKeyframesItemPosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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

    static TimelineCamera2dKeyframesItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineCamera2d {
    TimelineCamera2dPosition position{};
    double depthPx{};
    double focalLengthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    std::optional<std::vector<TimelineCamera2dKeyframesItem>> keyframes{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static TimelineCamera2d fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineDocument {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    std::shared_ptr<const std::vector<TimelineTrack>> tracks = std::make_shared<const std::vector<TimelineTrack>>();
    std::optional<std::vector<TimelineTrackFolder>> trackFolders{};
    std::shared_ptr<const std::vector<TimelineClip>> clips = std::make_shared<const std::vector<TimelineClip>>();
    std::vector<TimelineMarker> markers{};
    std::optional<std::vector<TimelineDocumentStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<std::vector<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<TimelineTempo> tempo{};
    std::optional<TimelineMasterChannel> master{};
    std::optional<TimelineMusic> music{};
    std::optional<TimelineSetup> setup{};
    std::optional<Nullable<QString>> templateId{};
    std::optional<Nullable<TimelineSource>> source{};
    std::optional<std::vector<MediaTrack>> mediaTracks{};
    std::optional<Nullable<TimelineCamera2d>> camera2d{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    static TimelineDocument fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct TimelineSequenceResponseStoryboardMaterializationsItem {
    QString boardId{};
    std::vector<QString> elementKeys{};
    std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> stage{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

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
    std::shared_ptr<const std::vector<TimelineTrack>> tracks = std::make_shared<const std::vector<TimelineTrack>>();
    std::optional<std::vector<TimelineTrackFolder>> trackFolders{};
    std::shared_ptr<const std::vector<TimelineClip>> clips = std::make_shared<const std::vector<TimelineClip>>();
    std::vector<TimelineMarker> markers{};
    std::optional<std::vector<TimelineSequenceResponseStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<std::vector<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<TimelineTempo> tempo{};
    std::optional<TimelineMasterChannel> master{};
    std::optional<TimelineMusic> music{};
    std::optional<TimelineSetup> setup{};
    std::optional<Nullable<QString>> templateId{};
    std::optional<Nullable<TimelineSource>> source{};
    std::optional<std::vector<MediaTrack>> mediaTracks{};
    std::optional<Nullable<TimelineCamera2d>> camera2d{};
    QString createdAt{};
    QString updatedAt{};
    std::optional<int64_t> schemaVersion{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

    static TimelineSequenceResponse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

}  // namespace nt::schema
