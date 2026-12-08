// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (timeline)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use timeline_validators.h for strict Zod-compatible validation before decoding.): 51
//   1. timelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#1
//   2. timelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#2
//   3. timelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#3
//   4. timelineDocument.tracks[].instrument|1.zones[] (SamplerZone, def=object): refine#4
//   5. timelineDocument.tracks[].stepTemplate.rows[] (StepRow, def=object): superRefine#1
//   6. timelineDocument.tracks[].stepTemplate.rows[].steps[].condition|1 ((anon), def=object): refine#1
//   7. timelineDocument.clips[] (TimelineClip, def=object): superRefine#1
//   8. timelineDocument.clips[].versions[].productionSnapshot (ProductionGenerationSnapshot, def=object): superRefine#1
//   9. timelineDocument.clips[].versions[].productionSnapshot.playableWindow (ProductionPlayableWindow, def=object): refine#1
//   10. timelineDocument.clips[].versions[].productionSnapshot.sourceContext ((anon), def=object): refine#1
//   11. timelineDocument.clips[].versions[].productionResult (ProductionCandidateResult, def=object): superRefine#1
//   12. timelineDocument.clips[].effects[]|0|1.analysis (ClipStabilizeAnalysis, def=object): refine#1
//   13. timelineDocument.clips[].effects[]|0|2.analysis (ClipDeflickerAnalysis, def=object): refine#1
//   14. timelineDocument.clips[].effects[]|1.type ((anon), def=string): refine#1
//   15. timelineDocument.clips[].transitionIn|1.type ((anon), def=string): refine#1
//   16. timelineDocument.clips[].notes[] (MidiNote, def=object): superRefine#1
//   17. timelineDocument.clips[].notes[].expression.pitch ((anon), def=array): superRefine#1
//   18. timelineDocument.clips[].notes[].expression.volume ((anon), def=array): superRefine#1
//   19. timelineDocument.clips[].notes[].expression.pan ((anon), def=array): superRefine#1
//   20. timelineDocument.clips[].notes[].expression.brightness ((anon), def=array): superRefine#1
//   21. timelineDocument.clips[].controllers (MidiControllerLanes, def=array): superRefine#1
//   22. timelineDocument.clips[].controllers[] (MidiControllerLane, def=object): superRefine#1
//   23. timelineDocument.setup.beats[].production (Production, def=object): superRefine#1
//   24. timelineDocument.setup.beats[].production.speech_binding (ProductionSpeechBinding, def=object): superRefine#1
//   25. timelineDocument.setup.beats[].production.protected_inputs[] (ProductionProtectedInput, def=object): superRefine#1
//   26. timelineDocument.setup.beats[].production.protected_inputs[].value ((anon), def=string): refine#1
//   27. patchTimelineInput (PatchTimelineInput, def=object): refine#1
//   28. patchTimelineInput.document.tracks[].instrument|1.zones[] ((anon), def=object): refine#1
//   29. patchTimelineInput.document.tracks[].instrument|1.zones[] ((anon), def=object): refine#2
//   30. patchTimelineInput.document.tracks[].instrument|1.zones[] ((anon), def=object): refine#3
//   31. patchTimelineInput.document.tracks[].instrument|1.zones[] ((anon), def=object): refine#4
//   32. patchTimelineInput.document.tracks[].stepTemplate.rows[] ((anon), def=object): superRefine#1
//   33. patchTimelineInput.document.tracks[].stepTemplate.rows[].steps[].condition|1 ((anon), def=object): refine#1
//   34. patchTimelineInput.document.clips[] ((anon), def=object): superRefine#1
//   35. patchTimelineInput.document.clips[].versions[].productionSnapshot ((anon), def=object): superRefine#1
//   36. patchTimelineInput.document.clips[].versions[].productionSnapshot.playableWindow ((anon), def=object): refine#1
//   37. patchTimelineInput.document.clips[].versions[].productionSnapshot.sourceContext ((anon), def=object): refine#1
//   38. patchTimelineInput.document.clips[].versions[].productionResult ((anon), def=object): superRefine#1
//   39. patchTimelineInput.document.clips[].effects[]|0|1.analysis ((anon), def=object): refine#1
//   40. patchTimelineInput.document.clips[].effects[]|0|2.analysis ((anon), def=object): refine#1
//   41. patchTimelineInput.document.clips[].notes[] ((anon), def=object): superRefine#1
//   42. patchTimelineInput.document.clips[].notes[].expression.pitch ((anon), def=array): superRefine#1
//   43. patchTimelineInput.document.clips[].notes[].expression.volume ((anon), def=array): superRefine#1
//   44. patchTimelineInput.document.clips[].notes[].expression.pan ((anon), def=array): superRefine#1
//   45. patchTimelineInput.document.clips[].notes[].expression.brightness ((anon), def=array): superRefine#1
//   46. patchTimelineInput.document.clips[].controllers ((anon), def=array): superRefine#1
//   47. patchTimelineInput.document.clips[].controllers[] ((anon), def=object): superRefine#1
//   48. patchTimelineInput.document.setup.beats[].production ((anon), def=object): superRefine#1
//   49. patchTimelineInput.document.setup.beats[].production.speech_binding ((anon), def=object): superRefine#1
//   50. patchTimelineInput.document.setup.beats[].production.protected_inputs[] ((anon), def=object): superRefine#1
//   51. timelineUpdateInput (TimelineUpdateInput, def=object): refine#1

#pragma once

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace nodetool::protocol::timeline {

// Opaque canonical JSON text for open guest payloads (props, save data, emit payloads).
// Keeps <nlohmann/json.hpp> out of internal headers; parsed only at boundary codecs and ScriptHost.
struct OpaqueJson {
    std::string raw = "null";
    bool operator==(const OpaqueJson&) const = default;
    bool isNull() const noexcept { return raw.empty() || raw == "null"; }
    bool isEmptyObject() const noexcept { return raw.empty() || raw == "{}"; }
};

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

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
struct TimelineSequenceListItem;
struct PatchTimelineInputDocumentTracksItemEffectsItemGain;
struct PatchTimelineInputDocumentTracksItemEffectsItemEq3;
struct PatchTimelineInputDocumentTracksItemEffectsItemFilter;
struct PatchTimelineInputDocumentTracksItemEffectsItemCompressor;
struct PatchTimelineInputDocumentTracksItemEffectsItemFable;
struct PatchTimelineInputDocumentTracksItemEffectsItemVstPlugin;
struct PatchTimelineInputDocumentTracksItemEffectsItemVst;
struct PatchTimelineInputDocumentTracksItemEffectsItemColorCorrection;
struct PatchTimelineInputDocumentTracksItemEffectsItemVideoBlur;
struct PatchTimelineInputDocumentTracksItemEffectsItemSharpen;
struct PatchTimelineInputDocumentTracksItemEffectsItemVignette;
struct PatchTimelineInputDocumentTracksItemEffectsItemChromaKey;
struct PatchTimelineInputDocumentTracksItemInstrumentJuce;
struct PatchTimelineInputDocumentTracksItemInstrumentSamplerZonesItem;
struct PatchTimelineInputDocumentTracksItemInstrumentSampler;
struct PatchTimelineInputDocumentTracksItemInstrumentModal;
struct PatchTimelineInputDocumentTracksItemInstrumentVst;
struct PatchTimelineInputDocumentTracksItemInstrumentSubtractive;
struct PatchTimelineInputDocumentTracksItemInstrumentWavetableLfo;
struct PatchTimelineInputDocumentTracksItemInstrumentWavetableOscA;
struct PatchTimelineInputDocumentTracksItemInstrumentWavetableAmpEnv;
struct PatchTimelineInputDocumentTracksItemInstrumentWavetable;
struct PatchTimelineInputDocumentTracksItemInstrumentBass;
struct PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItemFilter;
struct PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItem;
struct PatchTimelineInputDocumentTracksItemInstrumentDrum;
struct PatchTimelineInputDocumentTracksItemChordsItem;
struct PatchTimelineInputDocumentTracksItemAutomationItemTargetMixer;
struct PatchTimelineInputDocumentTracksItemAutomationItemTargetDevice;
struct PatchTimelineInputDocumentTracksItemAutomationItemTargetClip;
struct PatchTimelineInputDocumentTracksItemAutomationItemPointsItem;
struct PatchTimelineInputDocumentTracksItemAutomationItem;
struct PatchTimelineInputDocumentTracksItemStepTemplateKey;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentNote;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentMelodic;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentKit;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentDegree;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetCc;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetPitchBend;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetChannelPressure;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetDevice;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomation;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionAlways;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionRecurrence;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionFirst;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionLast;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItem;
struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItem;
struct PatchTimelineInputDocumentTracksItemStepTemplate;
struct PatchTimelineInputDocumentTracksItem;
struct PatchTimelineInputDocumentTrackFoldersItem;
struct PatchTimelineInputDocumentClipsItemQuantize;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotReferencesItem;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSpeech;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotPlayableWindow;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSourceContext;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshot;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudioWordsItem;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudio;
struct PatchTimelineInputDocumentClipsItemVersionsItemProductionResult;
struct PatchTimelineInputDocumentClipsItemVersionsItemGenerationRecipe;
struct PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContextVoice;
struct PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContext;
struct PatchTimelineInputDocumentClipsItemVersionsItemLineDelivery;
struct PatchTimelineInputDocumentClipsItemVersionsItemSourceMapping;
struct PatchTimelineInputDocumentClipsItemVersionsItemMediaEditSourceContext;
struct PatchTimelineInputDocumentClipsItemVersionsItemMediaEdit;
struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationKey;
struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationSplice;
struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationAlignment;
struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGeneration;
struct PatchTimelineInputDocumentClipsItemVersionsItem;
struct PatchTimelineInputDocumentClipsItemAudioEffectsItemEcho;
struct PatchTimelineInputDocumentClipsItemAudioEffectsItemReverb;
struct PatchTimelineInputDocumentClipsItemAudioEffectsItemDistortion;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformPosition;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformScale;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformAnchor;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransform;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItemKeyframesItem;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotion;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsOpacity;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsVolume;
struct PatchTimelineInputDocumentClipsItemBypassedFixedEffects;
struct PatchTimelineInputDocumentClipsItemLayoutPaddingOption1;
struct PatchTimelineInputDocumentClipsItemLayout;
struct PatchTimelineInputDocumentClipsItemFlexItem;
struct PatchTimelineInputDocumentClipsItemRepeaterPositionStep;
struct PatchTimelineInputDocumentClipsItemRepeaterRowStep;
struct PatchTimelineInputDocumentClipsItemRepeaterColorStep;
struct PatchTimelineInputDocumentClipsItemRepeater;
struct PatchTimelineInputDocumentClipsItemMotionBlur;
struct PatchTimelineInputDocumentClipsItemSteppedTime;
struct PatchTimelineInputDocumentClipsItemTemporalEcho;
struct PatchTimelineInputDocumentClipsItemCrop;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Denoise;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSource;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSamplesItem;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysis;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Stabilize;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSource;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSamplesItem;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysis;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Deflicker;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Deband;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItemVerticesItem;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColor;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Exposure;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0HueSatCurves;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Color;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Blur;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Pixelate;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Posterize;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DirectionalBlur;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0LensDistortion;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Stylize;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Generator;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Lut;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Glow;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DropShadow;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Vignette;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Sharpen;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0ChromaKey;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Curves;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Levels;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0LiftGammaGain;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Grain;
struct PatchTimelineInputDocumentClipsItemEffectsItemOption1;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Crossfade;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0DipToColor;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Wipe;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Push;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Slide;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Zoom;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Whip;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0ZoomBlur;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Glitch;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0GradientWipe;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0Iris;
struct PatchTimelineInputDocumentClipsItemTransitionInOption0LightLeak;
struct PatchTimelineInputDocumentClipsItemTransitionInOption1;
struct PatchTimelineInputDocumentClipsItemTextStyleStroke;
struct PatchTimelineInputDocumentClipsItemTextStyleShadow;
struct PatchTimelineInputDocumentClipsItemTextStyleBackground;
struct PatchTimelineInputDocumentClipsItemTextStyleFillSolid;
struct PatchTimelineInputDocumentClipsItemTextStyleFillLinearStopsItem;
struct PatchTimelineInputDocumentClipsItemTextStyleFillLinear;
struct PatchTimelineInputDocumentClipsItemTextStyleFillRadialStopsItem;
struct PatchTimelineInputDocumentClipsItemTextStyleFillRadial;
struct PatchTimelineInputDocumentClipsItemTextStyle;
struct PatchTimelineInputDocumentClipsItemShapeStyle;
struct PatchTimelineInputDocumentClipsItemModel3dStyleCamera;
struct PatchTimelineInputDocumentClipsItemModel3dStyleAnimation;
struct PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundTrue;
struct PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundFalse;
struct PatchTimelineInputDocumentClipsItemModel3dStyleBake;
struct PatchTimelineInputDocumentClipsItemModel3dStyleReference;
struct PatchTimelineInputDocumentClipsItemModel3dStyle;
struct PatchTimelineInputDocumentClipsItemCaptionStyleOutline;
struct PatchTimelineInputDocumentClipsItemCaptionStyleBackground;
struct PatchTimelineInputDocumentClipsItemCaptionStyle;
struct PatchTimelineInputDocumentClipsItemCaption;
struct PatchTimelineInputDocumentClipsItemAnimationsItemBeat;
struct PatchTimelineInputDocumentClipsItemAnimationsItemCustomMask;
struct PatchTimelineInputDocumentClipsItemAnimationsItemCustomBakedFrom;
struct PatchTimelineInputDocumentClipsItemAnimationsItemCustom;
struct PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItemKeyframesItem;
struct PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItem;
struct PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption0;
struct PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption1;
struct PatchTimelineInputDocumentClipsItemAnimationsItemStagger;
struct PatchTimelineInputDocumentClipsItemAnimationsItemCaret;
struct PatchTimelineInputDocumentClipsItemAnimationsItem;
struct PatchTimelineInputDocumentClipsItemAnimationLinksItemOption0;
struct PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1AmplitudeKeyframesItem;
struct PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1;
struct PatchTimelineInputDocumentClipsItemMask;
struct PatchTimelineInputDocumentClipsItemMatte;
struct PatchTimelineInputDocumentClipsItemGeneratedMatteSourceRange;
struct PatchTimelineInputDocumentClipsItemGeneratedMatteVersionsItem;
struct PatchTimelineInputDocumentClipsItemGeneratedMatte;
struct PatchTimelineInputDocumentClipsItemTrackBindingOffset;
struct PatchTimelineInputDocumentClipsItemTrackBinding;
struct PatchTimelineInputDocumentClipsItemReframeSamplesItem;
struct PatchTimelineInputDocumentClipsItemReframeKeyframesItem;
struct PatchTimelineInputDocumentClipsItemReframe;
struct PatchTimelineInputDocumentClipsItemTimeRemapKeyframesItem;
struct PatchTimelineInputDocumentClipsItemTimeRemap;
struct PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem;
struct PatchTimelineInputDocumentClipsItemNotesItemExpression;
struct PatchTimelineInputDocumentClipsItemNotesItem;
struct PatchTimelineInputDocumentClipsItemControllersItemPointsItem;
struct PatchTimelineInputDocumentClipsItemControllersItem;
struct PatchTimelineInputDocumentClipsItemHarmony;
struct PatchTimelineInputDocumentClipsItemPatternRowCyclesValue;
struct PatchTimelineInputDocumentClipsItem;
struct PatchTimelineInputDocumentMarkersItem;
struct PatchTimelineInputDocumentStoryboardMaterializationsItem;
struct PatchTimelineInputDocumentTranscriptItem;
struct PatchTimelineInputDocumentTempoTimeSignature;
struct PatchTimelineInputDocumentTempo;
struct PatchTimelineInputDocumentMaster;
struct PatchTimelineInputDocumentMusic;
struct PatchTimelineInputDocumentSetupCreativeContextReferenceBindingsItem;
struct PatchTimelineInputDocumentSetupCreativeContextOrigin;
struct PatchTimelineInputDocumentSetupCreativeContext;
struct PatchTimelineInputDocumentSetupGenerationSettingsVideo;
struct PatchTimelineInputDocumentSetupGenerationSettingsVoice;
struct PatchTimelineInputDocumentSetupGenerationSettings;
struct PatchTimelineInputDocumentSetupPreparedGenerationRequestsItem;
struct PatchTimelineInputDocumentSetupPreparedGeneration;
struct PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBindingVoice;
struct PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBinding;
struct PatchTimelineInputDocumentSetupBeatsItemProductionReferencesItem;
struct PatchTimelineInputDocumentSetupBeatsItemProductionProtectedInputsItem;
struct PatchTimelineInputDocumentSetupBeatsItemProduction;
struct PatchTimelineInputDocumentSetupBeatsItem;
struct PatchTimelineInputDocumentSetupDirectorModel;
struct PatchTimelineInputDocumentSetup;
struct PatchTimelineInputDocumentSourceScenesValue;
struct PatchTimelineInputDocumentSource;
struct PatchTimelineInputDocumentMediaTracksItemSamplesItem;
struct PatchTimelineInputDocumentMediaTracksItemProvenance;
struct PatchTimelineInputDocumentMediaTracksItem;
struct PatchTimelineInputDocumentCamera2dPosition;
struct PatchTimelineInputDocumentCamera2dKeyframesItemPosition;
struct PatchTimelineInputDocumentCamera2dKeyframesItem;
struct PatchTimelineInputDocumentCamera2d;
struct PatchTimelineInputDocument;
struct PatchTimelineInput;
struct TimelineUpdateInput;
struct TimelineUpdateOutput;

enum class TimelineTrackType {
    Video,
    Audio,
    Overlay,
    Subtitle,
    Midi,
    Chord,
};
std::string_view toJsonString(TimelineTrackType value) noexcept;
std::optional<TimelineTrackType> fromJsonString_TimelineTrackType(std::string_view value) noexcept;

enum class TrackFilterEffectMode {
    Lowpass,
    Highpass,
    Bandpass,
};
std::string_view toJsonString(TrackFilterEffectMode value) noexcept;
std::optional<TrackFilterEffectMode> fromJsonString_TrackFilterEffectMode(std::string_view value) noexcept;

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
std::string_view toJsonString(TrackFableEffectKind value) noexcept;
std::optional<TrackFableEffectKind> fromJsonString_TrackFableEffectKind(std::string_view value) noexcept;

enum class VstPluginFormat {
    Vst3,
    Au,
};
std::string_view toJsonString(VstPluginFormat value) noexcept;
std::optional<VstPluginFormat> fromJsonString_VstPluginFormat(std::string_view value) noexcept;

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
std::string_view toJsonString(JuceMidiInstrumentDevice value) noexcept;
std::optional<JuceMidiInstrumentDevice> fromJsonString_JuceMidiInstrumentDevice(std::string_view value) noexcept;

enum class SamplerLoopMode {
    OneShot,
    Sustain,
};
std::string_view toJsonString(SamplerLoopMode value) noexcept;
std::optional<SamplerLoopMode> fromJsonString_SamplerLoopMode(std::string_view value) noexcept;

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
std::string_view toJsonString(ModalPresetIdEnum value) noexcept;
std::optional<ModalPresetIdEnum> fromJsonString_ModalPresetIdEnum(std::string_view value) noexcept;

enum class ModalNoiseFilterModeEnum {
    Lp,
    Bp,
    Hp,
};
std::string_view toJsonString(ModalNoiseFilterModeEnum value) noexcept;
std::optional<ModalNoiseFilterModeEnum> fromJsonString_ModalNoiseFilterModeEnum(std::string_view value) noexcept;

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
std::string_view toJsonString(ModalModelEnum value) noexcept;
std::optional<ModalModelEnum> fromJsonString_ModalModelEnum(std::string_view value) noexcept;

enum class ModalCouplingEnum {
    Parallel,
    Serial,
};
std::string_view toJsonString(ModalCouplingEnum value) noexcept;
std::optional<ModalCouplingEnum> fromJsonString_ModalCouplingEnum(std::string_view value) noexcept;

enum class MidiInstrumentSubtractiveWaveform {
    Saw,
    Square,
    Triangle,
    Sine,
};
std::string_view toJsonString(MidiInstrumentSubtractiveWaveform value) noexcept;
std::optional<MidiInstrumentSubtractiveWaveform> fromJsonString_MidiInstrumentSubtractiveWaveform(std::string_view value) noexcept;

enum class MidiInstrumentWavetableSubShape {
    Sine,
    Square,
};
std::string_view toJsonString(MidiInstrumentWavetableSubShape value) noexcept;
std::optional<MidiInstrumentWavetableSubShape> fromJsonString_MidiInstrumentWavetableSubShape(std::string_view value) noexcept;

enum class MidiInstrumentWavetableNoiseType {
    White,
    Pink,
};
std::string_view toJsonString(MidiInstrumentWavetableNoiseType value) noexcept;
std::optional<MidiInstrumentWavetableNoiseType> fromJsonString_MidiInstrumentWavetableNoiseType(std::string_view value) noexcept;

enum class MidiInstrumentWavetableLfoShape {
    Sine,
    Tri,
    Saw,
    Square,
    Sh,
};
std::string_view toJsonString(MidiInstrumentWavetableLfoShape value) noexcept;
std::optional<MidiInstrumentWavetableLfoShape> fromJsonString_MidiInstrumentWavetableLfoShape(std::string_view value) noexcept;

enum class MidiWavetableName {
    Prime,
    Bloom,
    Pulse,
    Vox,
    Chime,
    Glitch,
};
std::string_view toJsonString(MidiWavetableName value) noexcept;
std::optional<MidiWavetableName> fromJsonString_MidiWavetableName(std::string_view value) noexcept;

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
std::string_view toJsonString(MidiFilterType value) noexcept;
std::optional<MidiFilterType> fromJsonString_MidiFilterType(std::string_view value) noexcept;

enum class MidiInstrumentBassWaveform {
    Saw,
    Square,
    Triangle,
    Sine,
};
std::string_view toJsonString(MidiInstrumentBassWaveform value) noexcept;
std::optional<MidiInstrumentBassWaveform> fromJsonString_MidiInstrumentBassWaveform(std::string_view value) noexcept;

enum class MidiInstrumentBassSubShape {
    Sine,
    Square,
};
std::string_view toJsonString(MidiInstrumentBassSubShape value) noexcept;
std::optional<MidiInstrumentBassSubShape> fromJsonString_MidiInstrumentBassSubShape(std::string_view value) noexcept;

enum class MidiInstrumentDrumKit {
    V_808,
    Uzu,
};
std::string_view toJsonString(MidiInstrumentDrumKit value) noexcept;
std::optional<MidiInstrumentDrumKit> fromJsonString_MidiInstrumentDrumKit(std::string_view value) noexcept;

enum class MidiInstrumentDrumNoteMap {
    Gm,
    Sequential,
    Dr1,
};
std::string_view toJsonString(MidiInstrumentDrumNoteMap value) noexcept;
std::optional<MidiInstrumentDrumNoteMap> fromJsonString_MidiInstrumentDrumNoteMap(std::string_view value) noexcept;

enum class MidiDrumTableName {
    Thud,
    Crack,
    Tine,
    Grit,
};
std::string_view toJsonString(MidiDrumTableName value) noexcept;
std::optional<MidiDrumTableName> fromJsonString_MidiDrumTableName(std::string_view value) noexcept;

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
std::string_view toJsonString(ChordQuality value) noexcept;
std::optional<ChordQuality> fromJsonString_ChordQuality(std::string_view value) noexcept;

enum class AutomationTargetMixerParam {
    VolumeDb,
    Pan,
};
std::string_view toJsonString(AutomationTargetMixerParam value) noexcept;
std::optional<AutomationTargetMixerParam> fromJsonString_AutomationTargetMixerParam(std::string_view value) noexcept;

enum class TimelineTrackAutomationMode {
    Off,
    Read,
    Touch,
    Latch,
    Write,
};
std::string_view toJsonString(TimelineTrackAutomationMode value) noexcept;
std::optional<TimelineTrackAutomationMode> fromJsonString_TimelineTrackAutomationMode(std::string_view value) noexcept;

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
std::string_view toJsonString(MusicRole value) noexcept;
std::optional<MusicRole> fromJsonString_MusicRole(std::string_view value) noexcept;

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
std::string_view toJsonString(StepRate value) noexcept;
std::optional<StepRate> fromJsonString_StepRate(std::string_view value) noexcept;

enum class StepPlaybackMode {
    Forward,
    Backward,
    PingPong,
    Pendulum,
    Wander,
    Shuffle,
    Random,
};
std::string_view toJsonString(StepPlaybackMode value) noexcept;
std::optional<StepPlaybackMode> fromJsonString_StepPlaybackMode(std::string_view value) noexcept;

enum class StepSwingDivision {
    V_18,
    V_116,
};
std::string_view toJsonString(StepSwingDivision value) noexcept;
std::optional<StepSwingDivision> fromJsonString_StepSwingDivision(std::string_view value) noexcept;

enum class StepPitchSource {
    Off,
    Key,
    Chords,
};
std::string_view toJsonString(StepPitchSource value) noexcept;
std::optional<StepPitchSource> fromJsonString_StepPitchSource(std::string_view value) noexcept;

enum class StepKeyMode {
    Major,
    Minor,
};
std::string_view toJsonString(StepKeyMode value) noexcept;
std::optional<StepKeyMode> fromJsonString_StepKeyMode(std::string_view value) noexcept;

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
std::string_view toJsonString(StepScaleId value) noexcept;
std::optional<StepScaleId> fromJsonString_StepScaleId(std::string_view value) noexcept;

enum class StepAutomationMode {
    Latch,
    Slide,
};
std::string_view toJsonString(StepAutomationMode value) noexcept;
std::optional<StepAutomationMode> fromJsonString_StepAutomationMode(std::string_view value) noexcept;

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
std::string_view toJsonString(StepRowSort value) noexcept;
std::optional<StepRowSort> fromJsonString_StepRowSort(std::string_view value) noexcept;

enum class StepDegree {
    Root,
    V_2nd,
    V_3rd,
    V_4th,
    V_5th,
    V_6th,
    V_7th,
};
std::string_view toJsonString(StepDegree value) noexcept;
std::optional<StepDegree> fromJsonString_StepDegree(std::string_view value) noexcept;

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
std::string_view toJsonString(StepEditMode value) noexcept;
std::optional<StepEditMode> fromJsonString_StepEditMode(std::string_view value) noexcept;

enum class TimelineClipQuantizeGrid {
    V_14,
    V_18,
    V_116,
    V_132,
    V_18T,
    V_116T,
};
std::string_view toJsonString(TimelineClipQuantizeGrid value) noexcept;
std::optional<TimelineClipQuantizeGrid> fromJsonString_TimelineClipQuantizeGrid(std::string_view value) noexcept;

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
std::string_view toJsonString(TimelineClipMediaType value) noexcept;
std::optional<TimelineClipMediaType> fromJsonString_TimelineClipMediaType(std::string_view value) noexcept;

enum class TimelineClipSourceType {
    Imported,
    Generated,
};
std::string_view toJsonString(TimelineClipSourceType value) noexcept;
std::optional<TimelineClipSourceType> fromJsonString_TimelineClipSourceType(std::string_view value) noexcept;

enum class ClipBindingKind {
    Workflow,
    TextToImage,
    ImageToImage,
    TextToVideo,
    ImageToVideo,
    TextToMusic,
    TextToAudio,
};
std::string_view toJsonString(ClipBindingKind value) noexcept;
std::optional<ClipBindingKind> fromJsonString_ClipBindingKind(std::string_view value) noexcept;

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
std::string_view toJsonString(TimelineClipStatus value) noexcept;
std::optional<TimelineClipStatus> fromJsonString_TimelineClipStatus(std::string_view value) noexcept;

enum class ClipVersionStatus {
    Success,
    Failed,
    Cancelled,
};
std::string_view toJsonString(ClipVersionStatus value) noexcept;
std::optional<ClipVersionStatus> fromJsonString_ClipVersionStatus(std::string_view value) noexcept;

enum class ClipVersionSource {
    Imported,
    Generated,
    Extended,
    Inpainted,
    ObjectReplace,
    VideoToVideo,
};
std::string_view toJsonString(ClipVersionSource value) noexcept;
std::optional<ClipVersionSource> fromJsonString_ClipVersionSource(std::string_view value) noexcept;

enum class ProductionDestinationKind {
    TimelineClip,
    StoryboardShot,
    ScriptLine,
};
std::string_view toJsonString(ProductionDestinationKind value) noexcept;
std::optional<ProductionDestinationKind> fromJsonString_ProductionDestinationKind(std::string_view value) noexcept;

enum class ProductionOperation {
    InitialGeneration,
    NewTake,
    ChangeLineDelivery,
    EditVideo,
};
std::string_view toJsonString(ProductionOperation value) noexcept;
std::optional<ProductionOperation> fromJsonString_ProductionOperation(std::string_view value) noexcept;

enum class ProductionReferenceKind {
    Product,
    Character,
    Location,
    Style,
};
std::string_view toJsonString(ProductionReferenceKind value) noexcept;
std::optional<ProductionReferenceKind> fromJsonString_ProductionReferenceKind(std::string_view value) noexcept;

enum class ProductionCandidateResultAudioPlayback {
    Embedded,
    Separate,
};
std::string_view toJsonString(ProductionCandidateResultAudioPlayback value) noexcept;
std::optional<ProductionCandidateResultAudioPlayback> fromJsonString_ProductionCandidateResultAudioPlayback(std::string_view value) noexcept;

enum class CaptionWordKind {
    Word,
    Filler,
    Pause,
};
std::string_view toJsonString(CaptionWordKind value) noexcept;
std::optional<CaptionWordKind> fromJsonString_CaptionWordKind(std::string_view value) noexcept;

enum class CaptionWordCue {
    Start,
    Continue,
};
std::string_view toJsonString(CaptionWordCue value) noexcept;
std::optional<CaptionWordCue> fromJsonString_CaptionWordCue(std::string_view value) noexcept;

enum class ClipVersionLineDeliverySourceContextPace {
    Slow,
    Normal,
    Fast,
};
std::string_view toJsonString(ClipVersionLineDeliverySourceContextPace value) noexcept;
std::optional<ClipVersionLineDeliverySourceContextPace> fromJsonString_ClipVersionLineDeliverySourceContextPace(std::string_view value) noexcept;

enum class MusicTask {
    Text2music,
    Repaint,
    Lego,
};
std::string_view toJsonString(MusicTask value) noexcept;
std::optional<MusicTask> fromJsonString_MusicTask(std::string_view value) noexcept;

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
std::string_view toJsonString(MusicKeyTonic value) noexcept;
std::optional<MusicKeyTonic> fromJsonString_MusicKeyTonic(std::string_view value) noexcept;

enum class MusicKeyMode {
    Major,
    Minor,
};
std::string_view toJsonString(MusicKeyMode value) noexcept;
std::optional<MusicKeyMode> fromJsonString_MusicKeyMode(std::string_view value) noexcept;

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
std::string_view toJsonString(TimelineClipBlendMode value) noexcept;
std::optional<TimelineClipBlendMode> fromJsonString_TimelineClipBlendMode(std::string_view value) noexcept;

enum class ClipFadeShapeEnum {
    Linear,
    SCurve,
    Plus3dB,
    Minus3dB,
};
std::string_view toJsonString(ClipFadeShapeEnum value) noexcept;
std::optional<ClipFadeShapeEnum> fromJsonString_ClipFadeShapeEnum(std::string_view value) noexcept;

enum class ClipAudioRole {
    Dialogue,
    Music,
    Sfx,
    Ambience,
};
std::string_view toJsonString(ClipAudioRole value) noexcept;
std::optional<ClipAudioRole> fromJsonString_ClipAudioRole(std::string_view value) noexcept;

enum class ClipLayoutFlexDirection {
    Row,
    Column,
};
std::string_view toJsonString(ClipLayoutFlexDirection value) noexcept;
std::optional<ClipLayoutFlexDirection> fromJsonString_ClipLayoutFlexDirection(std::string_view value) noexcept;

enum class ClipLayoutJustifyContent {
    FlexStart,
    FlexEnd,
    Center,
    SpaceBetween,
    SpaceAround,
    SpaceEvenly,
};
std::string_view toJsonString(ClipLayoutJustifyContent value) noexcept;
std::optional<ClipLayoutJustifyContent> fromJsonString_ClipLayoutJustifyContent(std::string_view value) noexcept;

enum class ClipLayoutAlignItems {
    FlexStart,
    FlexEnd,
    Center,
    Stretch,
    Baseline,
};
std::string_view toJsonString(ClipLayoutAlignItems value) noexcept;
std::optional<ClipLayoutAlignItems> fromJsonString_ClipLayoutAlignItems(std::string_view value) noexcept;

enum class ClipLayoutFlexWrap {
    Nowrap,
    Wrap,
    WrapReverse,
};
std::string_view toJsonString(ClipLayoutFlexWrap value) noexcept;
std::optional<ClipLayoutFlexWrap> fromJsonString_ClipLayoutFlexWrap(std::string_view value) noexcept;

enum class ClipFlexItemPosition {
    Relative,
    Absolute,
};
std::string_view toJsonString(ClipFlexItemPosition value) noexcept;
std::optional<ClipFlexItemPosition> fromJsonString_ClipFlexItemPosition(std::string_view value) noexcept;

enum class EffectMaskMode {
    Add,
    Subtract,
    Intersect,
};
std::string_view toJsonString(EffectMaskMode value) noexcept;
std::optional<EffectMaskMode> fromJsonString_EffectMaskMode(std::string_view value) noexcept;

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
std::string_view toJsonString(ClipStylizeEffectMode value) noexcept;
std::optional<ClipStylizeEffectMode> fromJsonString_ClipStylizeEffectMode(std::string_view value) noexcept;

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
std::string_view toJsonString(ClipGeneratorEffectMode value) noexcept;
std::optional<ClipGeneratorEffectMode> fromJsonString_ClipGeneratorEffectMode(std::string_view value) noexcept;

enum class ClipTransitionOption0GradientWipeMap {
    Linear,
    Radial,
    Noise,
};
std::string_view toJsonString(ClipTransitionOption0GradientWipeMap value) noexcept;
std::optional<ClipTransitionOption0GradientWipeMap> fromJsonString_ClipTransitionOption0GradientWipeMap(std::string_view value) noexcept;

enum class ClipTextStyleAlign {
    Left,
    Center,
    Right,
};
std::string_view toJsonString(ClipTextStyleAlign value) noexcept;
std::optional<ClipTextStyleAlign> fromJsonString_ClipTextStyleAlign(std::string_view value) noexcept;

enum class ClipModel3DCameraMode {
    Orbit,
    Scene,
    Free,
};
std::string_view toJsonString(ClipModel3DCameraMode value) noexcept;
std::optional<ClipModel3DCameraMode> fromJsonString_ClipModel3DCameraMode(std::string_view value) noexcept;

enum class ClipModel3DStyleLighting {
    Studio,
    Soft,
    Flat,
};
std::string_view toJsonString(ClipModel3DStyleLighting value) noexcept;
std::optional<ClipModel3DStyleLighting> fromJsonString_ClipModel3DStyleLighting(std::string_view value) noexcept;

enum class ClipModel3DStyleReferencePass {
    Clay,
    Depth,
    Normal,
};
std::string_view toJsonString(ClipModel3DStyleReferencePass value) noexcept;
std::optional<ClipModel3DStyleReferencePass> fromJsonString_ClipModel3DStyleReferencePass(std::string_view value) noexcept;

enum class ClipAnimationRole {
    In,
    Out,
    Emphasis,
    Loop,
};
std::string_view toJsonString(ClipAnimationRole value) noexcept;
std::optional<ClipAnimationRole> fromJsonString_ClipAnimationRole(std::string_view value) noexcept;

enum class ClipAnimationBeatScope {
    Clip,
    Sequence,
};
std::string_view toJsonString(ClipAnimationBeatScope value) noexcept;
std::optional<ClipAnimationBeatScope> fromJsonString_ClipAnimationBeatScope(std::string_view value) noexcept;

enum class CustomClipAnimationTimeBase {
    Clip,
    Source,
};
std::string_view toJsonString(CustomClipAnimationTimeBase value) noexcept;
std::optional<CustomClipAnimationTimeBase> fromJsonString_CustomClipAnimationTimeBase(std::string_view value) noexcept;

enum class ClipAnimationStaggerFrom {
    Start,
    End,
    Center,
};
std::string_view toJsonString(ClipAnimationStaggerFrom value) noexcept;
std::optional<ClipAnimationStaggerFrom> fromJsonString_ClipAnimationStaggerFrom(std::string_view value) noexcept;

enum class TimelineClipAnimationLinksItemOption0Target {
    PositionX,
    PositionY,
    Scale,
    Rotation,
    Opacity,
};
std::string_view toJsonString(TimelineClipAnimationLinksItemOption0Target value) noexcept;
std::optional<TimelineClipAnimationLinksItemOption0Target> fromJsonString_TimelineClipAnimationLinksItemOption0Target(std::string_view value) noexcept;

enum class TimelineClipAnimationLinksItemOption0Source {
    PositionX,
    PositionY,
    Scale,
    Rotation,
    Opacity,
};
std::string_view toJsonString(TimelineClipAnimationLinksItemOption0Source value) noexcept;
std::optional<TimelineClipAnimationLinksItemOption0Source> fromJsonString_TimelineClipAnimationLinksItemOption0Source(std::string_view value) noexcept;

enum class TimelineClipAnimationLinksItemOption1Target {
    PositionX,
    PositionY,
    Scale,
    Rotation,
    Opacity,
};
std::string_view toJsonString(TimelineClipAnimationLinksItemOption1Target value) noexcept;
std::optional<TimelineClipAnimationLinksItemOption1Target> fromJsonString_TimelineClipAnimationLinksItemOption1Target(std::string_view value) noexcept;

enum class ClipGeneratedMatteStatus {
    Ready,
    Generating,
    Failed,
};
std::string_view toJsonString(ClipGeneratedMatteStatus value) noexcept;
std::optional<ClipGeneratedMatteStatus> fromJsonString_ClipGeneratedMatteStatus(std::string_view value) noexcept;

enum class TrackBindingMode {
    Position,
    PositionScale,
    Transform,
    Mask,
    EffectRegion,
    Reframe,
};
std::string_view toJsonString(TrackBindingMode value) noexcept;
std::optional<TrackBindingMode> fromJsonString_TrackBindingMode(std::string_view value) noexcept;

enum class ClipReframeMode {
    Center,
    Auto,
    Track,
};
std::string_view toJsonString(ClipReframeMode value) noexcept;
std::optional<ClipReframeMode> fromJsonString_ClipReframeMode(std::string_view value) noexcept;

enum class MidiControllerKind {
    Cc,
    PitchBend,
    ChannelPressure,
    PolyPressure,
};
std::string_view toJsonString(MidiControllerKind value) noexcept;
std::optional<MidiControllerKind> fromJsonString_MidiControllerKind(std::string_view value) noexcept;

enum class MidiControllerLaneInterpolation {
    Linear,
    Step,
};
std::string_view toJsonString(MidiControllerLaneInterpolation value) noexcept;
std::optional<MidiControllerLaneInterpolation> fromJsonString_MidiControllerLaneInterpolation(std::string_view value) noexcept;

enum class ClipHarmonyStyle {
    Off,
    Arp,
    Comp,
};
std::string_view toJsonString(ClipHarmonyStyle value) noexcept;
std::optional<ClipHarmonyStyle> fromJsonString_ClipHarmonyStyle(std::string_view value) noexcept;

enum class ClipHarmonyInput {
    Chords,
    Notes,
};
std::string_view toJsonString(ClipHarmonyInput value) noexcept;
std::optional<ClipHarmonyInput> fromJsonString_ClipHarmonyInput(std::string_view value) noexcept;

enum class ClipHarmonyOrder {
    Up,
    Down,
    Updown,
    Played,
    Random,
};
std::string_view toJsonString(ClipHarmonyOrder value) noexcept;
std::optional<ClipHarmonyOrder> fromJsonString_ClipHarmonyOrder(std::string_view value) noexcept;

enum class ClipHarmonyStrumDirection {
    Up,
    Down,
    Alt,
};
std::string_view toJsonString(ClipHarmonyStrumDirection value) noexcept;
std::optional<ClipHarmonyStrumDirection> fromJsonString_ClipHarmonyStrumDirection(std::string_view value) noexcept;

enum class ClipHarmonyVoicing {
    Close,
    Drop2,
    Drop24,
    Open,
};
std::string_view toJsonString(ClipHarmonyVoicing value) noexcept;
std::optional<ClipHarmonyVoicing> fromJsonString_ClipHarmonyVoicing(std::string_view value) noexcept;

enum class ClipHarmonyScale {
    Off,
    Key,
    Chords,
};
std::string_view toJsonString(ClipHarmonyScale value) noexcept;
std::optional<ClipHarmonyScale> fromJsonString_ClipHarmonyScale(std::string_view value) noexcept;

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
std::string_view toJsonString(ClipHarmonyScaleType value) noexcept;
std::optional<ClipHarmonyScaleType> fromJsonString_ClipHarmonyScaleType(std::string_view value) noexcept;

enum class TimelineDocumentStoryboardMaterializationsItemStage {
    Layout,
    Finished,
};
std::string_view toJsonString(TimelineDocumentStoryboardMaterializationsItemStage value) noexcept;
std::optional<TimelineDocumentStoryboardMaterializationsItemStage> fromJsonString_TimelineDocumentStoryboardMaterializationsItemStage(std::string_view value) noexcept;

enum class TimelineSetupStage {
    Idea,
    Format,
    Review,
    Look,
    Done,
};
std::string_view toJsonString(TimelineSetupStage value) noexcept;
std::optional<TimelineSetupStage> fromJsonString_TimelineSetupStage(std::string_view value) noexcept;

enum class CreativeContextOriginDocumentKind {
    Timeline,
    Storyboard,
    Script,
};
std::string_view toJsonString(CreativeContextOriginDocumentKind value) noexcept;
std::optional<CreativeContextOriginDocumentKind> fromJsonString_CreativeContextOriginDocumentKind(std::string_view value) noexcept;

enum class TimelineSetupPreparedGenerationStatus {
    Unsubmitted,
    Prepared,
    Submitted,
};
std::string_view toJsonString(TimelineSetupPreparedGenerationStatus value) noexcept;
std::optional<TimelineSetupPreparedGenerationStatus> fromJsonString_TimelineSetupPreparedGenerationStatus(std::string_view value) noexcept;

enum class TimelineSetupPreparedGenerationRequestsItemKind {
    Video,
    Voiceover,
    Music,
};
std::string_view toJsonString(TimelineSetupPreparedGenerationRequestsItemKind value) noexcept;
std::optional<TimelineSetupPreparedGenerationRequestsItemKind> fromJsonString_TimelineSetupPreparedGenerationRequestsItemKind(std::string_view value) noexcept;

enum class ProductionEditorialPurpose {
    Hook,
    Problem,
    Demonstration,
    Proof,
    Cta,
    Story,
};
std::string_view toJsonString(ProductionEditorialPurpose value) noexcept;
std::optional<ProductionEditorialPurpose> fromJsonString_ProductionEditorialPurpose(std::string_view value) noexcept;

enum class ProductionVisualTreatment {
    ActorToCamera,
    ProductCloseUp,
    LifestyleBRoll,
    GeneratedScene,
};
std::string_view toJsonString(ProductionVisualTreatment value) noexcept;
std::optional<ProductionVisualTreatment> fromJsonString_ProductionVisualTreatment(std::string_view value) noexcept;

enum class ProductionSpeechMode {
    None,
    OffCamera,
    OnCamera,
};
std::string_view toJsonString(ProductionSpeechMode value) noexcept;
std::optional<ProductionSpeechMode> fromJsonString_ProductionSpeechMode(std::string_view value) noexcept;

enum class ProductionMediaStrategy {
    StillMotionGraphics,
    Hybrid,
    GeneratedVideo,
};
std::string_view toJsonString(ProductionMediaStrategy value) noexcept;
std::optional<ProductionMediaStrategy> fromJsonString_ProductionMediaStrategy(std::string_view value) noexcept;

enum class ProductionProtectedContentKind {
    Product,
    Logo,
    ExactText,
    BrandColor,
    SourceAsset,
};
std::string_view toJsonString(ProductionProtectedContentKind value) noexcept;
std::optional<ProductionProtectedContentKind> fromJsonString_ProductionProtectedContentKind(std::string_view value) noexcept;

enum class ProductionProtectedTransformation {
    Position,
    Scale,
    Crop,
    Rotate,
    Mask,
    Opacity,
    Composite,
};
std::string_view toJsonString(ProductionProtectedTransformation value) noexcept;
std::optional<ProductionProtectedTransformation> fromJsonString_ProductionProtectedTransformation(std::string_view value) noexcept;

enum class MediaTrackKind {
    Point,
    Box,
    Quad,
    Mask,
};
std::string_view toJsonString(MediaTrackKind value) noexcept;
std::optional<MediaTrackKind> fromJsonString_MediaTrackKind(std::string_view value) noexcept;

enum class MediaTrackStatus {
    Ready,
    Generating,
    Stale,
    Failed,
};
std::string_view toJsonString(MediaTrackStatus value) noexcept;
std::optional<MediaTrackStatus> fromJsonString_MediaTrackStatus(std::string_view value) noexcept;

enum class TimelineSequenceResponseStoryboardMaterializationsItemStage {
    Layout,
    Finished,
};
std::string_view toJsonString(TimelineSequenceResponseStoryboardMaterializationsItemStage value) noexcept;
std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> fromJsonString_TimelineSequenceResponseStoryboardMaterializationsItemStage(std::string_view value) noexcept;

struct TrackGainEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double gainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TrackGainEffect&) const = default;
};

struct TrackEq3Effect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double lowFreq{};
    double lowGainDb{};
    double midFreq{};
    double midQ{};
    double midGainDb{};
    double highFreq{};
    double highGainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_lowFreq = 3;
    static constexpr std::size_t kOmitted_lowGainDb = 4;
    static constexpr std::size_t kOmitted_midFreq = 5;
    static constexpr std::size_t kOmitted_midQ = 6;
    static constexpr std::size_t kOmitted_midGainDb = 7;
    static constexpr std::size_t kOmitted_highFreq = 8;
    static constexpr std::size_t kOmitted_highGainDb = 9;
    std::bitset<10> omittedFields_{};

    bool operator==(const TrackEq3Effect&) const = default;
};

struct TrackFilterEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    TrackFilterEffectMode mode{};
    double frequency{};
    double q{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_mode = 3;
    static constexpr std::size_t kOmitted_frequency = 4;
    static constexpr std::size_t kOmitted_q = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const TrackFilterEffect&) const = default;
};

struct TrackCompressorEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double thresholdDb{};
    double ratio{};
    double attackMs{};
    double releaseMs{};
    double kneeDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_thresholdDb = 3;
    static constexpr std::size_t kOmitted_ratio = 4;
    static constexpr std::size_t kOmitted_attackMs = 5;
    static constexpr std::size_t kOmitted_releaseMs = 6;
    static constexpr std::size_t kOmitted_kneeDb = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const TrackCompressorEffect&) const = default;
};

struct TrackFableEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    TrackFableEffectKind kind{};
    std::map<std::string, double> params{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_kind = 3;
    static constexpr std::size_t kOmitted_params = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const TrackFableEffect&) const = default;
};

struct VstPluginRef {
    std::string uid{};
    std::string name{};
    std::string vendor{};
    std::string path{};
    std::optional<VstPluginFormat> format{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_uid = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_vendor = 2;
    static constexpr std::size_t kOmitted_path = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const VstPluginRef&) const = default;
};

struct TrackVstEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<VstPluginRef> plugin{};
    std::optional<std::string> state{};
    double wet{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_plugin = 3;
    static constexpr std::size_t kOmitted_state = 4;
    static constexpr std::size_t kOmitted_wet = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const TrackVstEffect&) const = default;
};

struct TrackColorCorrectionEffect {
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double brightness{};
    double contrast{};
    double saturation{};
    double hue{};
    double temperature{};
    double tint{};
    double shadows{};
    double highlights{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_brightness = 3;
    static constexpr std::size_t kOmitted_contrast = 4;
    static constexpr std::size_t kOmitted_saturation = 5;
    static constexpr std::size_t kOmitted_hue = 6;
    static constexpr std::size_t kOmitted_temperature = 7;
    static constexpr std::size_t kOmitted_tint = 8;
    static constexpr std::size_t kOmitted_shadows = 9;
    static constexpr std::size_t kOmitted_highlights = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const TrackColorCorrectionEffect&) const = default;
};

struct TrackVideoBlurEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TrackVideoBlurEffect&) const = default;
};

struct TrackSharpenEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    double threshold{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    static constexpr std::size_t kOmitted_threshold = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const TrackSharpenEffect&) const = default;
};

struct TrackVignetteEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double intensity{};
    double radius{};
    double softness{};
    std::optional<double> centerX{};
    std::optional<double> centerY{};
    std::optional<double> roundness{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_intensity = 3;
    static constexpr std::size_t kOmitted_radius = 4;
    static constexpr std::size_t kOmitted_softness = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const TrackVignetteEffect&) const = default;
};

struct TrackChromaKeyEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::string keyColor{};
    double tolerance{};
    double softness{};
    double spill{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_keyColor = 3;
    static constexpr std::size_t kOmitted_tolerance = 4;
    static constexpr std::size_t kOmitted_softness = 5;
    static constexpr std::size_t kOmitted_spill = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const TrackChromaKeyEffect&) const = default;
};

using TrackEffect = std::variant<TrackGainEffect, TrackEq3Effect, TrackFilterEffect, TrackCompressorEffect, TrackFableEffect, TrackVstEffect, TrackColorCorrectionEffect, TrackVideoBlurEffect, TrackSharpenEffect, TrackVignetteEffect, TrackChromaKeyEffect, OpaqueJson>;

struct JuceMidiInstrument {
    std::string type{};
    JuceMidiInstrumentDevice device{};
    std::string state{};
    double gainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_device = 1;
    static constexpr std::size_t kOmitted_state = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const JuceMidiInstrument&) const = default;
};

struct SamplerZone {
    std::string id{};
    std::string name{};
    std::string assetId{};
    std::optional<std::string> mediaPath{};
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
    std::optional<std::string> releaseAssetId{};
    std::optional<std::string> releaseMediaPath{};
    std::optional<double> releaseGainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_assetId = 2;
    static constexpr std::size_t kOmitted_rootNote = 3;
    static constexpr std::size_t kOmitted_lowNote = 4;
    static constexpr std::size_t kOmitted_highNote = 5;
    static constexpr std::size_t kOmitted_gainDb = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const SamplerZone&) const = default;
};

struct SamplerMidiInstrument {
    std::string type{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_zones = 1;
    static constexpr std::size_t kOmitted_oneShot = 2;
    static constexpr std::size_t kOmitted_attackMs = 3;
    static constexpr std::size_t kOmitted_releaseMs = 4;
    static constexpr std::size_t kOmitted_gainDb = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const SamplerMidiInstrument&) const = default;
};

struct ModalMidiInstrument {
    std::string type{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ModalMidiInstrument&) const = default;
};

struct VstMidiInstrument {
    std::string type{};
    std::optional<VstPluginRef> plugin{};
    std::optional<std::string> state{};
    double gainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_plugin = 1;
    static constexpr std::size_t kOmitted_state = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const VstMidiInstrument&) const = default;
};

struct MidiInstrumentSubtractive {
    std::string type{};
    MidiInstrumentSubtractiveWaveform waveform{};
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    double cutoffHz{};
    double resonance{};
    double gainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_waveform = 1;
    static constexpr std::size_t kOmitted_attackMs = 2;
    static constexpr std::size_t kOmitted_decayMs = 3;
    static constexpr std::size_t kOmitted_sustain = 4;
    static constexpr std::size_t kOmitted_releaseMs = 5;
    static constexpr std::size_t kOmitted_cutoffHz = 6;
    static constexpr std::size_t kOmitted_resonance = 7;
    static constexpr std::size_t kOmitted_gainDb = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const MidiInstrumentSubtractive&) const = default;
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
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const MidiInstrumentWavetableLfo&) const = default;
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_table = 0;
    static constexpr std::size_t kOmitted_position = 1;
    static constexpr std::size_t kOmitted_semitones = 2;
    static constexpr std::size_t kOmitted_fine = 3;
    static constexpr std::size_t kOmitted_level = 4;
    static constexpr std::size_t kOmitted_unison = 5;
    static constexpr std::size_t kOmitted_detune = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const WavetableOscillator&) const = default;
};

struct MidiEnvelope {
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_attackMs = 0;
    static constexpr std::size_t kOmitted_decayMs = 1;
    static constexpr std::size_t kOmitted_sustain = 2;
    static constexpr std::size_t kOmitted_releaseMs = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const MidiEnvelope&) const = default;
};

struct MidiInstrumentWavetable {
    std::string type{};
    std::optional<std::string> preset{};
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
    std::optional<std::map<std::string, double>> fableParams{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_oscA = 1;
    static constexpr std::size_t kOmitted_oscB = 2;
    static constexpr std::size_t kOmitted_subLevel = 3;
    static constexpr std::size_t kOmitted_subOctave = 4;
    static constexpr std::size_t kOmitted_noiseLevel = 5;
    static constexpr std::size_t kOmitted_filterType = 6;
    static constexpr std::size_t kOmitted_cutoffHz = 7;
    static constexpr std::size_t kOmitted_resonance = 8;
    static constexpr std::size_t kOmitted_drive = 9;
    static constexpr std::size_t kOmitted_filterEnvAmount = 10;
    static constexpr std::size_t kOmitted_keyTrack = 11;
    static constexpr std::size_t kOmitted_ampEnv = 12;
    static constexpr std::size_t kOmitted_modEnv = 13;
    static constexpr std::size_t kOmitted_gainDb = 14;
    std::bitset<15> omittedFields_{};

    bool operator==(const MidiInstrumentWavetable&) const = default;
};

struct MidiInstrumentBass {
    std::string type{};
    std::optional<std::string> preset{};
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
    std::optional<std::map<std::string, double>> fableParams{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_table = 1;
    static constexpr std::size_t kOmitted_position = 2;
    static constexpr std::size_t kOmitted_semitones = 3;
    static constexpr std::size_t kOmitted_subShape = 4;
    static constexpr std::size_t kOmitted_subOctave = 5;
    static constexpr std::size_t kOmitted_subLevel = 6;
    static constexpr std::size_t kOmitted_filterType = 7;
    static constexpr std::size_t kOmitted_cutoffHz = 8;
    static constexpr std::size_t kOmitted_resonance = 9;
    static constexpr std::size_t kOmitted_drive = 10;
    static constexpr std::size_t kOmitted_filterEnvAmount = 11;
    static constexpr std::size_t kOmitted_keyTrack = 12;
    static constexpr std::size_t kOmitted_filterAttackMs = 13;
    static constexpr std::size_t kOmitted_filterDecayMs = 14;
    static constexpr std::size_t kOmitted_ampEnv = 15;
    static constexpr std::size_t kOmitted_accentAmount = 16;
    static constexpr std::size_t kOmitted_accentVelocity = 17;
    static constexpr std::size_t kOmitted_slideMs = 18;
    static constexpr std::size_t kOmitted_gainDb = 19;
    std::bitset<20> omittedFields_{};

    bool operator==(const MidiInstrumentBass&) const = default;
};

using DrumPadTable = std::variant<MidiWavetableName, MidiDrumTableName, OpaqueJson>;

struct DrumPadFilter {
    MidiFilterType type{};
    double cutoffHz{};
    double resonance{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_cutoffHz = 1;
    static constexpr std::size_t kOmitted_resonance = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const DrumPadFilter&) const = default;
};

struct DrumPad {
    std::optional<double> pan{};
    std::optional<double> tune{};
    std::optional<int64_t> chokeGroup{};
    std::optional<int64_t> choke{};
    std::string name{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_table = 1;
    static constexpr std::size_t kOmitted_position = 2;
    static constexpr std::size_t kOmitted_semitones = 3;
    static constexpr std::size_t kOmitted_pitchEnvAmount = 4;
    static constexpr std::size_t kOmitted_pitchEnvDecayMs = 5;
    static constexpr std::size_t kOmitted_noiseLevel = 6;
    static constexpr std::size_t kOmitted_noiseColor = 7;
    static constexpr std::size_t kOmitted_ringHz = 8;
    static constexpr std::size_t kOmitted_ringMix = 9;
    static constexpr std::size_t kOmitted_attackMs = 10;
    static constexpr std::size_t kOmitted_holdMs = 11;
    static constexpr std::size_t kOmitted_decayMs = 12;
    static constexpr std::size_t kOmitted_curve = 13;
    static constexpr std::size_t kOmitted_filter = 14;
    static constexpr std::size_t kOmitted_level = 15;
    static constexpr std::size_t kOmitted_velocityToLevel = 16;
    std::bitset<17> omittedFields_{};

    bool operator==(const DrumPad&) const = default;
};

struct MidiInstrumentDrum {
    std::string type{};
    std::optional<MidiInstrumentDrumKit> kit{};
    std::optional<std::string> preset{};
    std::optional<MidiInstrumentDrumNoteMap> noteMap{};
    std::optional<int64_t> voiceLimit{};
    std::optional<std::map<std::string, double>> fableParams{};
    int64_t baseNote{};
    std::vector<DrumPad> pads{};
    double gainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_baseNote = 1;
    static constexpr std::size_t kOmitted_pads = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const MidiInstrumentDrum&) const = default;
};

using MidiInstrument = std::variant<JuceMidiInstrument, SamplerMidiInstrument, ModalMidiInstrument, VstMidiInstrument, MidiInstrumentSubtractive, MidiInstrumentWavetable, MidiInstrumentBass, MidiInstrumentDrum, OpaqueJson>;

struct TimelineChord {
    std::string id{};
    int64_t startTick{};
    int64_t durationTick{};
    int64_t root{};
    ChordQuality quality{};
    int64_t inversion{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_startTick = 1;
    static constexpr std::size_t kOmitted_durationTick = 2;
    static constexpr std::size_t kOmitted_root = 3;
    static constexpr std::size_t kOmitted_quality = 4;
    static constexpr std::size_t kOmitted_inversion = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const TimelineChord&) const = default;
};

struct AutomationTargetMixer {
    std::string kind{};
    AutomationTargetMixerParam param{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_param = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutomationTargetMixer&) const = default;
};

struct AutomationTargetDevice {
    std::string kind{};
    std::string deviceId{};
    std::string param{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_deviceId = 1;
    static constexpr std::size_t kOmitted_param = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const AutomationTargetDevice&) const = default;
};

struct AutomationTargetClip {
    std::string kind{};
    std::string property{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_property = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutomationTargetClip&) const = default;
};

using AutomationTarget = std::variant<AutomationTargetMixer, AutomationTargetDevice, AutomationTargetClip, OpaqueJson>;

struct AutomationLanePointsItem {
    double timeMs{};
    double value{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutomationLanePointsItem&) const = default;
};

struct AutomationLane {
    std::string id{};
    AutomationTarget target{};
    std::vector<AutomationLanePointsItem> points{};
    std::optional<bool> enabled{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_target = 1;
    static constexpr std::size_t kOmitted_points = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const AutomationLane&) const = default;
};

struct StepKey {
    int64_t tonic{};
    StepKeyMode mode{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_tonic = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepKey&) const = default;
};

struct StepRowAssignmentNote {
    std::string type{};
    int64_t pitch{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_pitch = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentNote&) const = default;
};

struct StepRowAssignmentMelodic {
    std::string type{};
    int64_t pitch{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_pitch = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentMelodic&) const = default;
};

struct StepRowAssignmentKit {
    std::string type{};
    int64_t pad{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_pad = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentKit&) const = default;
};

struct StepRowAssignmentDegree {
    std::string type{};
    StepDegree degree{};
    int64_t octave{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_degree = 1;
    static constexpr std::size_t kOmitted_octave = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StepRowAssignmentDegree&) const = default;
};

struct StepAutomationTargetCc {
    std::string kind{};
    int64_t cc{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_cc = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepAutomationTargetCc&) const = default;
};

struct StepAutomationTargetPitchBend {
    std::string kind{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepAutomationTargetPitchBend&) const = default;
};

struct StepAutomationTargetChannelPressure {
    std::string kind{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepAutomationTargetChannelPressure&) const = default;
};

struct StepAutomationTargetDevice {
    std::string kind{};
    std::string deviceId{};
    std::string param{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_deviceId = 1;
    static constexpr std::size_t kOmitted_param = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StepAutomationTargetDevice&) const = default;
};

using StepAutomationTarget = std::variant<StepAutomationTargetCc, StepAutomationTargetPitchBend, StepAutomationTargetChannelPressure, StepAutomationTargetDevice, OpaqueJson>;

struct StepRowAssignmentAutomation {
    std::string type{};
    StepAutomationTarget target{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_target = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StepRowAssignmentAutomation&) const = default;
};

using StepRowAssignment = std::variant<StepRowAssignmentNote, StepRowAssignmentMelodic, StepRowAssignmentKit, StepRowAssignmentDegree, StepRowAssignmentAutomation, OpaqueJson>;

struct StepConditionAlways {
    std::string type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepConditionAlways&) const = default;
};

struct StepConditionRecurrence {
    std::string type{};
    int64_t iteration{};
    int64_t cycles{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_iteration = 1;
    static constexpr std::size_t kOmitted_cycles = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StepConditionRecurrence&) const = default;
};

struct StepConditionFirst {
    std::string type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepConditionFirst&) const = default;
};

struct StepConditionLast {
    std::string type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StepConditionLast&) const = default;
};

using StepCondition = std::variant<StepConditionAlways, StepConditionRecurrence, StepConditionFirst, StepConditionLast, OpaqueJson>;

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
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const StepCell&) const = default;
};

struct StepRow {
    std::string id{};
    StepRowAssignment assignment{};
    std::optional<std::string> name{};
    std::optional<std::string> color{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_assignment = 1;
    static constexpr std::size_t kOmitted_mute = 2;
    static constexpr std::size_t kOmitted_solo = 3;
    static constexpr std::size_t kOmitted_lengthSteps = 4;
    static constexpr std::size_t kOmitted_loopStart = 5;
    static constexpr std::size_t kOmitted_loopEnd = 6;
    static constexpr std::size_t kOmitted_stepRate = 7;
    static constexpr std::size_t kOmitted_playback = 8;
    static constexpr std::size_t kOmitted_midiChannel = 9;
    static constexpr std::size_t kOmitted_automationMode = 10;
    static constexpr std::size_t kOmitted_subrows = 11;
    static constexpr std::size_t kOmitted_steps = 12;
    std::bitset<13> omittedFields_{};

    bool operator==(const StepRow&) const = default;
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
    std::string name{};
    std::optional<StepRowSort> rowSort{};
    std::vector<StepRow> rows{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_seed = 1;
    static constexpr std::size_t kOmitted_lengthSteps = 2;
    static constexpr std::size_t kOmitted_stepRate = 3;
    static constexpr std::size_t kOmitted_playback = 4;
    static constexpr std::size_t kOmitted_legato = 5;
    static constexpr std::size_t kOmitted_swing = 6;
    static constexpr std::size_t kOmitted_swingDivision = 7;
    static constexpr std::size_t kOmitted_pitchSource = 8;
    static constexpr std::size_t kOmitted_scale = 9;
    static constexpr std::size_t kOmitted_noTranspose = 10;
    static constexpr std::size_t kOmitted_scaleQuantize = 11;
    static constexpr std::size_t kOmitted_midiChannel = 12;
    static constexpr std::size_t kOmitted_automationMode = 13;
    static constexpr std::size_t kOmitted_mono = 14;
    static constexpr std::size_t kOmitted_name = 15;
    static constexpr std::size_t kOmitted_rows = 16;
    std::bitset<17> omittedFields_{};

    bool operator==(const StepPattern&) const = default;
};

struct TimelineTrack {
    std::string id{};
    std::string name{};
    TimelineTrackType type{};
    int64_t index{};
    std::optional<std::string> folderId{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_type = 2;
    static constexpr std::size_t kOmitted_index = 3;
    static constexpr std::size_t kOmitted_visible = 4;
    static constexpr std::size_t kOmitted_locked = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const TimelineTrack&) const = default;
};

struct TimelineTrackFolder {
    std::string id{};
    std::string name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineTrackFolder&) const = default;
};

struct TimelineClipQuantize {
    TimelineClipQuantizeGrid grid{};
    double strength{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_grid = 0;
    static constexpr std::size_t kOmitted_strength = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineClipQuantize&) const = default;
};

struct ProductionGenerationSnapshotReferencesItem {
    ProductionReferenceKind kind{};
    std::string assetId{};
    std::optional<std::string> entityId{};
    std::string descriptor{};
    std::optional<std::string> revision{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_descriptor = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ProductionGenerationSnapshotReferencesItem&) const = default;
};

struct ProductionGenerationSnapshotSpeech {
    std::optional<std::string> text{};
    std::optional<std::string> direction{};
    std::optional<std::map<std::string, OpaqueJson>> voice{};
    std::optional<std::string> audioAssetId{};
    std::optional<std::string> scriptId{};
    std::optional<std::string> scriptLineId{};
    std::optional<std::string> speakerId{};
    std::optional<std::string> takeId{};
    std::optional<double> durationMs{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ProductionGenerationSnapshotSpeech&) const = default;
};

struct ProductionPlayableWindow {
    double startMs{};
    double endMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_startMs = 0;
    static constexpr std::size_t kOmitted_endMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProductionPlayableWindow&) const = default;
};

struct ProductionGenerationSnapshotSourceContext {
    std::string sequenceId{};
    std::string clipId{};
    std::string sourceAssetId{};
    std::optional<std::string> sourceTakeId{};
    double sourceStartMs{};
    double sourceEndMs{};
    double timelineStartMs{};
    double timelineDurationMs{};
    double speedMultiplier{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sequenceId = 0;
    static constexpr std::size_t kOmitted_clipId = 1;
    static constexpr std::size_t kOmitted_sourceAssetId = 2;
    static constexpr std::size_t kOmitted_sourceStartMs = 3;
    static constexpr std::size_t kOmitted_sourceEndMs = 4;
    static constexpr std::size_t kOmitted_timelineStartMs = 5;
    static constexpr std::size_t kOmitted_timelineDurationMs = 6;
    static constexpr std::size_t kOmitted_speedMultiplier = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const ProductionGenerationSnapshotSourceContext&) const = default;
};

struct ProductionGenerationSnapshot {
    int64_t schemaVersion = 1;
    std::string batchId{};
    std::string requestId{};
    std::string candidateId{};
    std::string variationId{};
    int64_t variationIndex{};
    ProductionDestinationKind destinationKind{};
    std::string destinationId{};
    std::optional<std::string> ownerId{};
    std::optional<std::string> projectId{};
    std::optional<std::string> documentId{};
    std::optional<int64_t> targetVersion{};
    std::optional<std::string> originatingBeatId{};
    std::optional<std::string> originatingShotId{};
    ProductionOperation operation{};
    std::optional<std::string> authoringFingerprint{};
    std::optional<std::vector<std::string>> entityIds{};
    std::optional<std::vector<std::string>> referenceAssetIds{};
    std::optional<std::vector<ProductionGenerationSnapshotReferencesItem>> references{};
    std::optional<std::vector<std::string>> requiredCapabilities{};
    std::optional<std::string> executionRoute{};
    std::optional<std::string> prompt{};
    std::optional<ProductionGenerationSnapshotSpeech> speech{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::map<std::string, OpaqueJson>> parameters{};
    std::optional<std::string> outputFormat{};
    std::optional<int64_t> requestedDurationMs{};
    std::optional<ProductionPlayableWindow> playableWindow{};
    std::optional<std::string> parentTakeId{};
    std::optional<ProductionGenerationSnapshotSourceContext> sourceContext{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_batchId = 1;
    static constexpr std::size_t kOmitted_requestId = 2;
    static constexpr std::size_t kOmitted_candidateId = 3;
    static constexpr std::size_t kOmitted_variationId = 4;
    static constexpr std::size_t kOmitted_variationIndex = 5;
    static constexpr std::size_t kOmitted_destinationKind = 6;
    static constexpr std::size_t kOmitted_destinationId = 7;
    static constexpr std::size_t kOmitted_operation = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const ProductionGenerationSnapshot&) const = default;
};

struct CaptionWord {
    std::string word{};
    double startMs{};
    double endMs{};
    std::optional<CaptionWordKind> kind{};
    std::optional<double> confidence{};
    std::optional<CaptionWordCue> cue{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_word = 0;
    static constexpr std::size_t kOmitted_startMs = 1;
    static constexpr std::size_t kOmitted_endMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const CaptionWord&) const = default;
};

struct ProductionCandidateResultAudio {
    std::string assetId{};
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    std::vector<CaptionWord> words{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_playback = 2;
    static constexpr std::size_t kOmitted_words = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ProductionCandidateResultAudio&) const = default;
};

struct ProductionCandidateResult {
    double sourceDurationMs{};
    ProductionPlayableWindow playableWindow{};
    std::optional<ProductionCandidateResultAudio> audio{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sourceDurationMs = 0;
    static constexpr std::size_t kOmitted_playableWindow = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProductionCandidateResult&) const = default;
};

struct ClipVersionGenerationRecipe {
    int64_t schemaVersion{};
    std::string task{};
    std::string prompt{};
    std::string provider{};
    std::string model{};
    double durationMs{};
    std::optional<std::string> negativePrompt{};
    std::optional<std::string> aspectRatio{};
    std::optional<std::string> resolution{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> strength{};
    std::optional<int64_t> numInferenceSteps{};
    std::optional<int64_t> seed{};
    std::optional<std::vector<std::string>> referenceAssetIds{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_task = 1;
    static constexpr std::size_t kOmitted_prompt = 2;
    static constexpr std::size_t kOmitted_provider = 3;
    static constexpr std::size_t kOmitted_model = 4;
    static constexpr std::size_t kOmitted_durationMs = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const ClipVersionGenerationRecipe&) const = default;
};

struct ClipVersionLineDeliverySourceContextVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipVersionLineDeliverySourceContextVoice&) const = default;
};

struct ClipVersionLineDeliverySourceContext {
    std::string scriptId{};
    std::string lineId{};
    std::optional<std::string> speakerId{};
    std::string text{};
    ClipVersionLineDeliverySourceContextVoice voice{};
    std::optional<std::string> direction{};
    std::optional<std::string> language{};
    std::optional<ClipVersionLineDeliverySourceContextPace> pace{};
    std::optional<double> targetDurationMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_scriptId = 0;
    static constexpr std::size_t kOmitted_lineId = 1;
    static constexpr std::size_t kOmitted_text = 2;
    static constexpr std::size_t kOmitted_voice = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipVersionLineDeliverySourceContext&) const = default;
};

struct ClipVersionLineDelivery {
    std::string action{};
    std::string modelTask{};
    std::string requestId{};
    ClipVersionLineDeliverySourceContext sourceContext{};
    std::optional<std::string> instructions{};
    std::optional<double> speed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_action = 0;
    static constexpr std::size_t kOmitted_modelTask = 1;
    static constexpr std::size_t kOmitted_requestId = 2;
    static constexpr std::size_t kOmitted_sourceContext = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipVersionLineDelivery&) const = default;
};

struct ClipVersionSourceMapping {
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipVersionSourceMapping&) const = default;
};

struct ClipVersionMediaEditSourceContext {
    std::string sequenceId{};
    std::string clipId{};
    std::string sourceAssetId{};
    std::optional<std::string> sourceTakeId{};
    double sourceStartMs{};
    double sourceEndMs{};
    double timelineStartMs{};
    double timelineDurationMs{};
    double speedMultiplier{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sequenceId = 0;
    static constexpr std::size_t kOmitted_clipId = 1;
    static constexpr std::size_t kOmitted_sourceAssetId = 2;
    static constexpr std::size_t kOmitted_sourceStartMs = 3;
    static constexpr std::size_t kOmitted_sourceEndMs = 4;
    static constexpr std::size_t kOmitted_timelineStartMs = 5;
    static constexpr std::size_t kOmitted_timelineDurationMs = 6;
    static constexpr std::size_t kOmitted_speedMultiplier = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const ClipVersionMediaEditSourceContext&) const = default;
};

struct ClipVersionMediaEdit {
    std::string action{};
    std::string modelTask{};
    std::optional<std::vector<std::string>> referenceAssetIds{};
    std::optional<std::vector<std::string>> entityIds{};
    std::string requestId{};
    std::string instruction{};
    std::string provider{};
    std::string model{};
    ClipVersionMediaEditSourceContext sourceContext{};
    std::optional<double> strength{};
    std::optional<std::string> resolution{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_action = 0;
    static constexpr std::size_t kOmitted_modelTask = 1;
    static constexpr std::size_t kOmitted_requestId = 2;
    static constexpr std::size_t kOmitted_instruction = 3;
    static constexpr std::size_t kOmitted_provider = 4;
    static constexpr std::size_t kOmitted_model = 5;
    static constexpr std::size_t kOmitted_sourceContext = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const ClipVersionMediaEdit&) const = default;
};

struct MusicKey {
    MusicKeyTonic tonic{};
    MusicKeyMode mode{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_tonic = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const MusicKey&) const = default;
};

struct MusicGenerationRecordSplice {
    std::string parentAssetId{};
    int64_t startFrame{};
    int64_t endFrame{};
    int64_t crossfadeFrames{};
    std::optional<bool> parentResampled{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_parentAssetId = 0;
    static constexpr std::size_t kOmitted_startFrame = 1;
    static constexpr std::size_t kOmitted_endFrame = 2;
    static constexpr std::size_t kOmitted_crossfadeFrames = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const MusicGenerationRecordSplice&) const = default;
};

struct MusicGenerationRecordAlignment {
    int64_t offsetFrames{};
    bool corrected{};
    double confidence{};
    double tempoRatio{};
    double lastBeatErrorMs{};
    std::optional<bool> drifting{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_offsetFrames = 0;
    static constexpr std::size_t kOmitted_corrected = 1;
    static constexpr std::size_t kOmitted_confidence = 2;
    static constexpr std::size_t kOmitted_tempoRatio = 3;
    static constexpr std::size_t kOmitted_lastBeatErrorMs = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const MusicGenerationRecordAlignment&) const = default;
};

struct MusicGenerationRecord {
    MusicTask task{};
    std::string backend{};
    std::string provider{};
    std::string model{};
    std::optional<std::map<std::string, OpaqueJson>> providerOptions{};
    std::optional<std::map<std::string, OpaqueJson>> providerData{};
    std::optional<MusicRole> trackRole{};
    double bpm{};
    std::optional<MusicKey> key{};
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    int64_t seed{};
    int64_t candidateIndex{};
    int64_t segmentIndex{};
    int64_t targetStartFrame{};
    int64_t targetEndFrame{};
    std::optional<std::string> contextAssetId{};
    std::optional<int64_t> contextStartFrame{};
    std::optional<int64_t> contextEndFrame{};
    int64_t requestFrames{};
    std::optional<MusicGenerationRecordSplice> splice{};
    std::optional<MusicGenerationRecordAlignment> alignment{};
    std::optional<double> gainDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_task = 0;
    static constexpr std::size_t kOmitted_backend = 1;
    static constexpr std::size_t kOmitted_provider = 2;
    static constexpr std::size_t kOmitted_model = 3;
    static constexpr std::size_t kOmitted_bpm = 4;
    static constexpr std::size_t kOmitted_beatsPerBar = 5;
    static constexpr std::size_t kOmitted_beatUnit = 6;
    static constexpr std::size_t kOmitted_seed = 7;
    static constexpr std::size_t kOmitted_candidateIndex = 8;
    static constexpr std::size_t kOmitted_segmentIndex = 9;
    static constexpr std::size_t kOmitted_targetStartFrame = 10;
    static constexpr std::size_t kOmitted_targetEndFrame = 11;
    static constexpr std::size_t kOmitted_requestFrames = 12;
    std::bitset<13> omittedFields_{};

    bool operator==(const MusicGenerationRecord&) const = default;
};

struct ClipVersion {
    std::string id{};
    std::string createdAt{};
    std::string jobId{};
    std::string assetId{};
    std::string workflowUpdatedAt{};
    std::string dependencyHash{};
    std::map<std::string, OpaqueJson> paramOverridesSnapshot{};
    std::optional<double> costCredits{};
    std::optional<double> durationMs{};
    ClipVersionStatus status{};
    std::optional<bool> favorite{};
    std::optional<std::string> label{};
    std::optional<ClipVersionSource> source{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::string> prompt{};
    std::optional<std::string> negativePrompt{};
    std::optional<std::string> parentTakeId{};
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<ProductionGenerationSnapshot> productionSnapshot{};
    std::optional<ProductionCandidateResult> productionResult{};
    std::optional<ClipVersionGenerationRecipe> generationRecipe{};
    std::optional<ClipVersionLineDelivery> lineDelivery{};
    std::optional<ClipVersionSourceMapping> sourceMapping{};
    std::optional<ClipVersionMediaEdit> mediaEdit{};
    std::optional<MusicGenerationRecord> musicGeneration{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_createdAt = 1;
    static constexpr std::size_t kOmitted_jobId = 2;
    static constexpr std::size_t kOmitted_assetId = 3;
    static constexpr std::size_t kOmitted_workflowUpdatedAt = 4;
    static constexpr std::size_t kOmitted_dependencyHash = 5;
    static constexpr std::size_t kOmitted_paramOverridesSnapshot = 6;
    static constexpr std::size_t kOmitted_status = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const ClipVersion&) const = default;
};

struct ClipEchoEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double delayMs{};
    double feedback{};
    double mix{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_delayMs = 3;
    static constexpr std::size_t kOmitted_feedback = 4;
    static constexpr std::size_t kOmitted_mix = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const ClipEchoEffect&) const = default;
};

struct ClipReverbEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double decaySec{};
    double mix{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_decaySec = 3;
    static constexpr std::size_t kOmitted_mix = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipReverbEffect&) const = default;
};

struct ClipDistortionEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double driveDb{};
    double outputDb{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_driveDb = 3;
    static constexpr std::size_t kOmitted_outputDb = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipDistortionEffect&) const = default;
};

using ClipAudioEffect = std::variant<TrackGainEffect, TrackEq3Effect, TrackFilterEffect, TrackCompressorEffect, ClipEchoEffect, ClipReverbEffect, ClipDistortionEffect, OpaqueJson>;

struct ClipTransformPosition {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransformPosition&) const = default;
};

struct ClipTransformScale {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransformScale&) const = default;
};

struct ClipTransformAnchor {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransformAnchor&) const = default;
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_position = 0;
    static constexpr std::size_t kOmitted_scale = 1;
    static constexpr std::size_t kOmitted_rotation = 2;
    static constexpr std::size_t kOmitted_anchor = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipTransform&) const = default;
};

struct AnimationKeyframe {
    double t = 0.0;
    double value{};
    std::optional<std::string> easing{};
    std::optional<double> sourceMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AnimationKeyframe&) const = default;
};

struct AnimationPropertyCurve {
    std::string property{};
    std::vector<AnimationKeyframe> keyframes{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_property = 0;
    static constexpr std::size_t kOmitted_keyframes = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AnimationPropertyCurve&) const = default;
};

struct ClipBypassedFixedEffectsMotion {
    std::optional<ClipTransform> transform{};
    std::optional<std::vector<AnimationPropertyCurve>> curves{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipBypassedFixedEffectsMotion&) const = default;
};

struct ClipBypassedFixedEffectsOpacity {
    std::optional<double> opacity{};
    std::optional<std::vector<AnimationPropertyCurve>> curves{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipBypassedFixedEffectsOpacity&) const = default;
};

struct ClipBypassedFixedEffectsVolume {
    std::optional<double> volumeDb{};
    std::optional<std::vector<AnimationPropertyCurve>> curves{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipBypassedFixedEffectsVolume&) const = default;
};

struct ClipBypassedFixedEffects {
    std::optional<ClipBypassedFixedEffectsMotion> motion{};
    std::optional<ClipBypassedFixedEffectsOpacity> opacity{};
    std::optional<ClipBypassedFixedEffectsVolume> volume{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipBypassedFixedEffects&) const = default;
};

struct ClipLayoutPaddingOption1 {
    std::optional<double> top{};
    std::optional<double> right{};
    std::optional<double> bottom{};
    std::optional<double> left{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipLayoutPaddingOption1&) const = default;
};

using ClipLayoutPadding = std::variant<double, ClipLayoutPaddingOption1, OpaqueJson>;

using ClipLayoutWidth = std::variant<double, std::string, OpaqueJson>;

struct ClipLayout {
    std::string display{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_display = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipLayout&) const = default;
};

using ClipFlexItemMargin = std::variant<double, ClipLayoutPaddingOption1, OpaqueJson>;

using ClipFlexItemInset = std::variant<double, ClipLayoutPaddingOption1, OpaqueJson>;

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
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ClipFlexItem&) const = default;
};

struct ClipRepeaterPositionStep {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipRepeaterPositionStep&) const = default;
};

struct ClipRepeaterRowStep {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipRepeaterRowStep&) const = default;
};

struct ClipRepeaterColorStep {
    double hueDegrees{};
    std::optional<double> brightness{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_hueDegrees = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipRepeaterColorStep&) const = default;
};

struct ClipRepeater {
    int64_t count{};
    ClipRepeaterPositionStep positionStep{};
    std::optional<int64_t> columns{};
    std::optional<ClipRepeaterRowStep> rowStep{};
    double timeStepMs{};
    std::optional<ClipRepeaterColorStep> colorStep{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_count = 0;
    static constexpr std::size_t kOmitted_positionStep = 1;
    static constexpr std::size_t kOmitted_timeStepMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipRepeater&) const = default;
};

struct TimelineClipMotionBlur {
    int64_t samplesPerFrame{};
    double shutterAngle{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_samplesPerFrame = 0;
    static constexpr std::size_t kOmitted_shutterAngle = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineClipMotionBlur&) const = default;
};

struct TimelineClipSteppedTime {
    double fps{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_fps = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineClipSteppedTime&) const = default;
};

struct TimelineClipTemporalEcho {
    int64_t copies{};
    double intervalMs{};
    double opacityDecay{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_copies = 0;
    static constexpr std::size_t kOmitted_intervalMs = 1;
    static constexpr std::size_t kOmitted_opacityDecay = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineClipTemporalEcho&) const = default;
};

struct ClipCrop {
    double left{};
    double right{};
    double top{};
    double bottom{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_left = 0;
    static constexpr std::size_t kOmitted_right = 1;
    static constexpr std::size_t kOmitted_top = 2;
    static constexpr std::size_t kOmitted_bottom = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipCrop&) const = default;
};

struct ClipDenoiseEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> lumaStrength{};
    std::optional<double> chromaStrength{};
    std::optional<double> temporalStrength{};
    std::optional<int64_t> radius{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipDenoiseEffect&) const = default;
};

struct ClipStabilizeAnalysisSource {
    std::string assetId{};
    std::string mediaPath{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_mediaPath = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipStabilizeAnalysisSource&) const = default;
};

struct ClipStabilizeAnalysisSamplesItem {
    double timeMs{};
    double x{};
    double y{};
    double angle{};
    double scale{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    static constexpr std::size_t kOmitted_angle = 3;
    static constexpr std::size_t kOmitted_scale = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipStabilizeAnalysisSamplesItem&) const = default;
};

struct ClipStabilizeAnalysis {
    int64_t version{};
    std::string kind{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_source = 2;
    static constexpr std::size_t kOmitted_rangeStartMs = 3;
    static constexpr std::size_t kOmitted_rangeEndMs = 4;
    static constexpr std::size_t kOmitted_windowMs = 5;
    static constexpr std::size_t kOmitted_frameRate = 6;
    static constexpr std::size_t kOmitted_width = 7;
    static constexpr std::size_t kOmitted_height = 8;
    static constexpr std::size_t kOmitted_requiredZoom = 9;
    static constexpr std::size_t kOmitted_trackedFrames = 10;
    static constexpr std::size_t kOmitted_samples = 11;
    std::bitset<12> omittedFields_{};

    bool operator==(const ClipStabilizeAnalysis&) const = default;
};

struct ClipStabilizeEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<double> windowMs{};
    std::optional<double> maxZoom{};
    std::optional<ClipStabilizeAnalysis> analysis{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipStabilizeEffect&) const = default;
};

struct ClipDeflickerAnalysisSource {
    std::string assetId{};
    std::string mediaPath{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_mediaPath = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipDeflickerAnalysisSource&) const = default;
};

struct ClipDeflickerAnalysisSamplesItem {
    double timeMs{};
    double stops{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_stops = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipDeflickerAnalysisSamplesItem&) const = default;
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_source = 1;
    static constexpr std::size_t kOmitted_rangeStartMs = 2;
    static constexpr std::size_t kOmitted_rangeEndMs = 3;
    static constexpr std::size_t kOmitted_windowMs = 4;
    static constexpr std::size_t kOmitted_maxCorrection = 5;
    static constexpr std::size_t kOmitted_frameRate = 6;
    static constexpr std::size_t kOmitted_samples = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const ClipDeflickerAnalysis&) const = default;
};

struct ClipDeflickerEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<double> windowMs{};
    std::optional<double> maxCorrection{};
    std::optional<ClipDeflickerAnalysis> analysis{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipDeflickerEffect&) const = default;
};

struct ClipDebandEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<int64_t> range{};
    std::optional<double> threshold{};
    std::optional<double> dither{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipDebandEffect&) const = default;
};

struct EffectMaskVertex {
    double x{};
    double y{};
    std::optional<double> inX{};
    std::optional<double> inY{};
    std::optional<double> outX{};
    std::optional<double> outY{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const EffectMaskVertex&) const = default;
};

struct EffectMask {
    std::string id{};
    std::string shape{};
    std::vector<EffectMaskVertex> vertices{};
    std::optional<double> feather{};
    std::optional<double> opacity{};
    std::optional<double> expansion{};
    std::optional<bool> inverted{};
    std::optional<EffectMaskMode> mode{};
    std::optional<bool> enabled{};
    std::optional<std::string> name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_shape = 1;
    static constexpr std::size_t kOmitted_vertices = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const EffectMask&) const = default;
};

struct ClipSecondaryColorEffectHueCurveItem {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipSecondaryColorEffectHueCurveItem&) const = default;
};

struct ClipSecondaryColorEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipSecondaryColorEffect&) const = default;
};

struct ClipExposureEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    std::optional<double> blacks{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipExposureEffect&) const = default;
};

struct ClipHueSatCurvesEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueVsSat{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueVsHue{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> hueVsLuma{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> lumaVsSat{};
    std::optional<std::vector<ClipSecondaryColorEffectHueCurveItem>> satVsSat{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipHueSatCurvesEffect&) const = default;
};

struct ClipColorEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> brightness{};
    std::optional<double> contrast{};
    std::optional<double> saturation{};
    std::optional<double> hue{};
    std::optional<double> temperature{};
    std::optional<double> tint{};
    std::optional<double> shadows{};
    std::optional<double> highlights{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipColorEffect&) const = default;
};

struct ClipBlurEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    std::optional<double> sigma{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipBlurEffect&) const = default;
};

struct ClipPixelateEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double cellSize{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_cellSize = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipPixelateEffect&) const = default;
};

struct ClipPosterizeEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double levels{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_levels = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipPosterizeEffect&) const = default;
};

struct ClipDirectionalBlurEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    double angle{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    static constexpr std::size_t kOmitted_angle = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipDirectionalBlurEffect&) const = default;
};

struct ClipLensDistortionEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipLensDistortionEffect&) const = default;
};

struct ClipStylizeEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    ClipStylizeEffectMode mode{};
    double amount{};
    std::optional<double> scale{};
    std::optional<double> angle{};
    std::optional<double> time{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::optional<std::string> color{};
    std::optional<double> softness{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_mode = 3;
    static constexpr std::size_t kOmitted_amount = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipStylizeEffect&) const = default;
};

struct ClipGeneratorEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    ClipGeneratorEffectMode mode{};
    std::optional<double> amount{};
    std::optional<double> scale{};
    std::optional<double> angle{};
    std::optional<double> time{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::optional<std::string> colorA{};
    std::optional<std::string> colorB{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_mode = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipGeneratorEffect&) const = default;
};

struct ClipLutEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::string cube{};
    std::optional<double> intensity{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_cube = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipLutEffect&) const = default;
};

struct ClipGlowEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    double intensity{};
    std::optional<std::string> color{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    static constexpr std::size_t kOmitted_intensity = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipGlowEffect&) const = default;
};

struct ClipDropShadowEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double offsetX{};
    double offsetY{};
    double blur{};
    std::string color{};
    std::optional<double> opacity{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_offsetX = 3;
    static constexpr std::size_t kOmitted_offsetY = 4;
    static constexpr std::size_t kOmitted_blur = 5;
    static constexpr std::size_t kOmitted_color = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const ClipDropShadowEffect&) const = default;
};

struct ClipVignetteEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    double softness{};
    std::optional<double> radius{};
    std::optional<double> centerX{};
    std::optional<double> centerY{};
    std::optional<double> roundness{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    static constexpr std::size_t kOmitted_softness = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipVignetteEffect&) const = default;
};

struct ClipSharpenEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    std::optional<double> radius{};
    std::optional<double> threshold{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipSharpenEffect&) const = default;
};

struct ClipChromaKeyEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::string color{};
    double tolerance{};
    double softness{};
    std::optional<double> spill{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_color = 3;
    static constexpr std::size_t kOmitted_tolerance = 4;
    static constexpr std::size_t kOmitted_softness = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const ClipChromaKeyEffect&) const = default;
};

struct CurvePoint {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const CurvePoint&) const = default;
};

struct ClipCurvesEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::vector<CurvePoint> master{};
    std::optional<std::vector<CurvePoint>> r{};
    std::optional<std::vector<CurvePoint>> g{};
    std::optional<std::vector<CurvePoint>> b{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_master = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipCurvesEffect&) const = default;
};

struct ClipLevelsEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double inBlack{};
    double inWhite{};
    double gamma{};
    double outBlack{};
    double outWhite{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_inBlack = 3;
    static constexpr std::size_t kOmitted_inWhite = 4;
    static constexpr std::size_t kOmitted_gamma = 5;
    static constexpr std::size_t kOmitted_outBlack = 6;
    static constexpr std::size_t kOmitted_outWhite = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const ClipLevelsEffect&) const = default;
};

struct ClipLiftGammaGainEffect {
    std::optional<std::vector<EffectMask>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::array<double, 3> lift{};
    std::array<double, 3> gamma{};
    std::array<double, 3> gain{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_lift = 3;
    static constexpr std::size_t kOmitted_gamma = 4;
    static constexpr std::size_t kOmitted_gain = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const ClipLiftGammaGainEffect&) const = default;
};

struct ClipGrainEffect {
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    std::optional<double> size{};
    std::optional<double> colorAmount{};
    std::optional<double> roughness{};
    std::optional<double> softness{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipGrainEffect&) const = default;
};

using ClipEffectOption0 = std::variant<ClipDenoiseEffect, ClipStabilizeEffect, ClipDeflickerEffect, ClipDebandEffect, ClipSecondaryColorEffect, ClipExposureEffect, ClipHueSatCurvesEffect, ClipColorEffect, ClipBlurEffect, ClipPixelateEffect, ClipPosterizeEffect, ClipDirectionalBlurEffect, ClipLensDistortionEffect, ClipStylizeEffect, ClipGeneratorEffect, ClipLutEffect, ClipGlowEffect, ClipDropShadowEffect, ClipVignetteEffect, ClipSharpenEffect, ClipChromaKeyEffect, ClipCurvesEffect, ClipLevelsEffect, ClipLiftGammaGainEffect, ClipGrainEffect, OpaqueJson>;

struct ClipEffectOption1 {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipEffectOption1&) const = default;
};

using ClipEffect = std::variant<ClipEffectOption0, ClipEffectOption1, OpaqueJson>;

struct ClipTransitionOption0Crossfade {
    std::string type{};
    double durationMs{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Crossfade&) const = default;
};

struct ClipTransitionOption0DipToColor {
    std::string type{};
    double durationMs{};
    std::string color{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_color = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0DipToColor&) const = default;
};

struct ClipTransitionOption0Wipe {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<double> softness{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Wipe&) const = default;
};

struct ClipTransitionOption0Push {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Push&) const = default;
};

struct ClipTransitionOption0Slide {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Slide&) const = default;
};

struct ClipTransitionOption0Zoom {
    std::string type{};
    double durationMs{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Zoom&) const = default;
};

struct ClipTransitionOption0Whip {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<double> blur{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0Whip&) const = default;
};

struct ClipTransitionOption0ZoomBlur {
    std::string type{};
    double durationMs{};
    std::optional<double> blur{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0ZoomBlur&) const = default;
};

struct ClipTransitionOption0Glitch {
    std::string type{};
    double durationMs{};
    std::optional<double> amount{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Glitch&) const = default;
};

struct ClipTransitionOption0GradientWipe {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<double> softness{};
    std::optional<ClipTransitionOption0GradientWipeMap> map{};
    std::optional<double> scale{};
    std::optional<double> seed{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTransitionOption0GradientWipe&) const = default;
};

struct ClipTransitionOption0Iris {
    std::string type{};
    double durationMs{};
    std::optional<double> softness{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0Iris&) const = default;
};

struct ClipTransitionOption0LightLeak {
    std::string type{};
    double durationMs{};
    std::optional<std::string> color{};
    std::optional<double> scale{};
    std::optional<double> seed{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption0LightLeak&) const = default;
};

using ClipTransitionOption0 = std::variant<ClipTransitionOption0Crossfade, ClipTransitionOption0DipToColor, ClipTransitionOption0Wipe, ClipTransitionOption0Push, ClipTransitionOption0Slide, ClipTransitionOption0Zoom, ClipTransitionOption0Whip, ClipTransitionOption0ZoomBlur, ClipTransitionOption0Glitch, ClipTransitionOption0GradientWipe, ClipTransitionOption0Iris, ClipTransitionOption0LightLeak, OpaqueJson>;

struct ClipTransitionOption1 {
    std::string type{};
    double durationMs{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTransitionOption1&) const = default;
};

using ClipTransition = std::variant<ClipTransitionOption0, ClipTransitionOption1, OpaqueJson>;

struct ClipTextStyleStroke {
    std::string color{};
    double widthPx{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_widthPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTextStyleStroke&) const = default;
};

struct ClipTextStyleShadow {
    std::string color{};
    double blurPx{};
    double offsetX{};
    double offsetY{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_blurPx = 1;
    static constexpr std::size_t kOmitted_offsetX = 2;
    static constexpr std::size_t kOmitted_offsetY = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipTextStyleShadow&) const = default;
};

struct ClipTextStyleBackground {
    std::string color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_paddingPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTextStyleBackground&) const = default;
};

struct ShapeFillSolid {
    std::string type{};
    std::string color{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillSolid&) const = default;
};

struct ShapeFillLinearStopsItem {
    double offset{};
    std::string color{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_offset = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillLinearStopsItem&) const = default;
};

struct ShapeFillLinear {
    std::string type{};
    double angle{};
    std::vector<ShapeFillLinearStopsItem> stops{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_angle = 1;
    static constexpr std::size_t kOmitted_stops = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ShapeFillLinear&) const = default;
};

struct ShapeFillRadialStopsItem {
    double offset{};
    std::string color{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_offset = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillRadialStopsItem&) const = default;
};

struct ShapeFillRadial {
    std::string type{};
    std::vector<ShapeFillRadialStopsItem> stops{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_stops = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ShapeFillRadial&) const = default;
};

using ShapeFill = std::variant<ShapeFillSolid, ShapeFillLinear, ShapeFillRadial, OpaqueJson>;

struct ClipTextStyle {
    std::string text{};
    std::optional<std::string> path{};
    std::optional<std::string> fontFamily{};
    double fontSizePx{};
    std::optional<double> fontWeight{};
    std::string color{};
    std::optional<ClipTextStyleAlign> align{};
    std::optional<double> maxWidthFrac{};
    std::optional<std::string> fontStyle{};
    std::optional<double> letterSpacingPx{};
    std::optional<double> lineHeight{};
    std::optional<std::string> verticalAlign{};
    std::optional<bool> strikethrough{};
    std::optional<ClipTextStyleStroke> stroke{};
    std::optional<ClipTextStyleShadow> shadow{};
    std::optional<ClipTextStyleBackground> background{};
    std::optional<ShapeFill> fill{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_text = 0;
    static constexpr std::size_t kOmitted_fontSizePx = 1;
    static constexpr std::size_t kOmitted_color = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipTextStyle&) const = default;
};

using ClipShapeStyleFill = std::variant<std::string, ShapeFill, OpaqueJson>;

struct ClipShapeStyle {
    std::string kind{};
    std::optional<ClipShapeStyleFill> fill{};
    std::optional<std::string> stroke{};
    std::optional<double> strokeWidthPx{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> x2{};
    std::optional<double> y2{};
    std::optional<std::string> d{};
    std::optional<double> sides{};
    std::optional<double> innerRadius{};
    std::optional<double> cornerRadius{};
    std::optional<ShapeFill> fillStyle{};
    std::optional<std::vector<double>> dash{};
    std::optional<std::string> lineCap{};
    std::optional<std::string> lineJoin{};
    std::optional<double> trimStart{};
    std::optional<double> trimEnd{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipShapeStyle&) const = default;
};

struct ClipModel3DCamera {
    ClipModel3DCameraMode mode{};
    double azimuthDeg{};
    double elevationDeg{};
    double fovDeg{};
    double zoom{};
    std::optional<std::array<double, 3>> targetOffset{};
    std::optional<std::string> sceneCameraName{};
    std::optional<std::array<double, 3>> position{};
    std::optional<std::array<double, 3>> target{};
    std::optional<double> rollDeg{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_mode = 0;
    static constexpr std::size_t kOmitted_azimuthDeg = 1;
    static constexpr std::size_t kOmitted_elevationDeg = 2;
    static constexpr std::size_t kOmitted_fovDeg = 3;
    static constexpr std::size_t kOmitted_zoom = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipModel3DCamera&) const = default;
};

struct ClipModel3DAnimation {
    std::optional<std::string> clipName{};
    bool loop{};
    double speed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_loop = 0;
    static constexpr std::size_t kOmitted_speed = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipModel3DAnimation&) const = default;
};

struct ClipModel3DStyleBackgroundTrue {
    bool transparent{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_transparent = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipModel3DStyleBackgroundTrue&) const = default;
};

struct ClipModel3DStyleBackgroundFalse {
    bool transparent{};
    std::string color{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_transparent = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipModel3DStyleBackgroundFalse&) const = default;
};

using ClipModel3DStyleBackground = std::variant<ClipModel3DStyleBackgroundTrue, ClipModel3DStyleBackgroundFalse, OpaqueJson>;

struct ClipModel3DStyleBake {
    std::string assetId{};
    std::string dependencyHash{};
    std::optional<std::string> assetRevision{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_dependencyHash = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipModel3DStyleBake&) const = default;
};

struct ClipModel3DStyleReference {
    std::string assetId{};
    std::string dependencyHash{};
    ClipModel3DStyleReferencePass pass{};
    std::optional<std::string> assetRevision{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_dependencyHash = 1;
    static constexpr std::size_t kOmitted_pass = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipModel3DStyleReference&) const = default;
};

struct ClipModel3DStyle {
    ClipModel3DCamera camera{};
    ClipModel3DAnimation animation{};
    ClipModel3DStyleLighting lighting{};
    double lightIntensity{};
    ClipModel3DStyleBackground background{};
    std::optional<ClipModel3DStyleBake> bake{};
    std::optional<ClipModel3DStyleReference> reference{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_camera = 0;
    static constexpr std::size_t kOmitted_animation = 1;
    static constexpr std::size_t kOmitted_lighting = 2;
    static constexpr std::size_t kOmitted_lightIntensity = 3;
    static constexpr std::size_t kOmitted_background = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ClipModel3DStyle&) const = default;
};

struct CaptionStyleOutline {
    std::string color{};
    double widthPx{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_widthPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const CaptionStyleOutline&) const = default;
};

struct CaptionStyleBackground {
    std::string color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_paddingPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const CaptionStyleBackground&) const = default;
};

struct CaptionStyle {
    std::optional<std::string> fontFamily{};
    std::optional<double> fontSizeFrac{};
    std::optional<std::string> color{};
    std::optional<std::string> activeColor{};
    std::optional<CaptionStyleOutline> outline{};
    std::optional<double> bottomMarginFrac{};
    std::optional<CaptionStyleBackground> background{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const CaptionStyle&) const = default;
};

struct ClipCaption {
    std::vector<CaptionWord> words{};
    std::optional<CaptionStyle> style{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_words = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipCaption&) const = default;
};

struct ClipAnimationBeat {
    int64_t index{};
    ClipAnimationBeatScope scope{};
    std::optional<double> offsetMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_index = 0;
    static constexpr std::size_t kOmitted_scope = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipAnimationBeat&) const = default;
};

using ClipAnimationParamsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct CustomClipAnimationMask {
    std::string direction{};
    double softness{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_direction = 0;
    static constexpr std::size_t kOmitted_softness = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const CustomClipAnimationMask&) const = default;
};

using CustomClipAnimationBakedFromSettingsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct CustomClipAnimationBakedFrom {
    std::string kind{};
    std::optional<std::string> clipId{};
    std::optional<std::string> assetId{};
    std::optional<std::map<std::string, CustomClipAnimationBakedFromSettingsValue>> settings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const CustomClipAnimationBakedFrom&) const = default;
};

struct CustomClipAnimation {
    std::optional<std::string> scriptId{};
    std::optional<std::string> code{};
    std::optional<std::string> bakedAt{};
    std::optional<CustomClipAnimationTimeBase> timeBase{};
    std::vector<AnimationPropertyCurve> curves{};
    std::optional<CustomClipAnimationMask> mask{};
    std::optional<CustomClipAnimationBakedFrom> bakedFrom{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_curves = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const CustomClipAnimation&) const = default;
};

using ClipAnimationStyleTracksItemKeyframesItemValue = std::variant<double, std::string, OpaqueJson>;

struct ClipAnimationStyleTracksItemKeyframesItem {
    double t{};
    ClipAnimationStyleTracksItemKeyframesItemValue value{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipAnimationStyleTracksItemKeyframesItem&) const = default;
};

struct ClipAnimationStyleTracksItem {
    std::string target{};
    std::vector<ClipAnimationStyleTracksItemKeyframesItem> keyframes{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_target = 0;
    static constexpr std::size_t kOmitted_keyframes = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipAnimationStyleTracksItem&) const = default;
};

struct ClipAnimationTextAnimatorOption0 {
    std::string kind{};
    double from{};
    double to{};
    std::optional<int64_t> decimals{};
    std::optional<int64_t> padTo{};
    std::optional<std::string> groupSeparator{};
    std::optional<std::string> prefix{};
    std::optional<std::string> suffix{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_from = 1;
    static constexpr std::size_t kOmitted_to = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipAnimationTextAnimatorOption0&) const = default;
};

struct ClipAnimationTextAnimatorOption1 {
    std::string kind{};
    std::optional<std::string> charset{};
    std::optional<double> seed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipAnimationTextAnimatorOption1&) const = default;
};

using ClipAnimationTextAnimator = std::variant<ClipAnimationTextAnimatorOption0, ClipAnimationTextAnimatorOption1, OpaqueJson>;

struct ClipAnimationStagger {
    std::string unit{};
    double offsetMs{};
    std::optional<ClipAnimationStaggerFrom> from{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_unit = 0;
    static constexpr std::size_t kOmitted_offsetMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipAnimationStagger&) const = default;
};

struct ClipAnimationCaret {
    std::string color{};
    double widthPx{};
    double blinkPeriodMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_widthPx = 1;
    static constexpr std::size_t kOmitted_blinkPeriodMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ClipAnimationCaret&) const = default;
};

struct ClipAnimation {
    std::string id{};
    ClipAnimationRole role{};
    std::string preset{};
    double durationMs{};
    std::optional<double> delayMs{};
    std::optional<ClipAnimationBeat> beat{};
    std::optional<std::string> easing{};
    std::optional<bool> enabled{};
    std::optional<std::map<std::string, ClipAnimationParamsValue>> params{};
    std::optional<CustomClipAnimation> custom{};
    std::optional<std::vector<ClipAnimationStyleTracksItem>> styleTracks{};
    std::optional<ClipAnimationTextAnimator> textAnimator{};
    std::optional<ClipAnimationStagger> stagger{};
    std::optional<ClipAnimationCaret> caret{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_role = 1;
    static constexpr std::size_t kOmitted_preset = 2;
    static constexpr std::size_t kOmitted_durationMs = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipAnimation&) const = default;
};

struct TimelineClipAnimationLinksItemOption0 {
    TimelineClipAnimationLinksItemOption0Target target{};
    std::string sourceClipId{};
    TimelineClipAnimationLinksItemOption0Source source{};
    std::optional<double> timeOffsetMs{};
    std::optional<bool> loop{};
    std::optional<double> scale{};
    std::optional<double> offset{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_target = 0;
    static constexpr std::size_t kOmitted_sourceClipId = 1;
    static constexpr std::size_t kOmitted_source = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineClipAnimationLinksItemOption0&) const = default;
};

struct TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem {
    double timeMs{};
    double value{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem&) const = default;
};

struct TimelineClipAnimationLinksItemOption1 {
    TimelineClipAnimationLinksItemOption1Target target{};
    std::string kind{};
    double amplitude{};
    std::optional<std::vector<TimelineClipAnimationLinksItemOption1AmplitudeKeyframesItem>> amplitudeKeyframes{};
    double frequencyHz{};
    std::optional<double> seed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_target = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_amplitude = 2;
    static constexpr std::size_t kOmitted_frequencyHz = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TimelineClipAnimationLinksItemOption1&) const = default;
};

using TimelineClipAnimationLinksItem = std::variant<TimelineClipAnimationLinksItemOption0, TimelineClipAnimationLinksItemOption1, OpaqueJson>;

struct ClipMask {
    std::string kind{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> radiusPx{};
    std::optional<std::string> d{};
    std::optional<double> featherPx{};
    std::optional<bool> invert{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipMask&) const = default;
};

struct ClipMatte {
    std::string sourceClipId{};
    std::string mode{};
    std::optional<bool> invert{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sourceClipId = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipMatte&) const = default;
};

struct ClipGeneratedMatteSourceRange {
    double fromMs{};
    double toMs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_fromMs = 0;
    static constexpr std::size_t kOmitted_toMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipGeneratedMatteSourceRange&) const = default;
};

using ClipGeneratedMatteSettingsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct ClipGeneratedMatteVersionsItem {
    std::string assetId{};
    std::string sourceAssetId{};
    std::string createdAt{};
    std::optional<std::string> jobId{};
    std::map<std::string, ClipGeneratedMatteSettingsValue> settings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_sourceAssetId = 1;
    static constexpr std::size_t kOmitted_createdAt = 2;
    static constexpr std::size_t kOmitted_settings = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipGeneratedMatteVersionsItem&) const = default;
};

struct ClipGeneratedMatte {
    std::string assetId{};
    std::string sourceAssetId{};
    ClipGeneratedMatteSourceRange sourceRange{};
    std::map<std::string, ClipGeneratedMatteSettingsValue> settings{};
    std::optional<bool> invert{};
    std::optional<double> strength{};
    std::optional<double> featherPx{};
    std::optional<std::vector<ClipGeneratedMatteVersionsItem>> versions{};
    std::optional<ClipGeneratedMatteStatus> status{};
    std::optional<std::string> error{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_sourceAssetId = 1;
    static constexpr std::size_t kOmitted_sourceRange = 2;
    static constexpr std::size_t kOmitted_settings = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipGeneratedMatte&) const = default;
};

struct TrackBindingOffset {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TrackBindingOffset&) const = default;
};

struct TrackBinding {
    std::string trackId{};
    TrackBindingMode mode{};
    std::optional<TrackBindingOffset> offset{};
    std::optional<double> scale{};
    std::optional<double> rotationOffset{};
    std::optional<double> smoothing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_trackId = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TrackBinding&) const = default;
};

struct ReframeSample {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> confidence{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sourceMs = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ReframeSample&) const = default;
};

struct ReframeKeyframe {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> zoom{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sourceMs = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ReframeKeyframe&) const = default;
};

struct ClipReframe {
    ClipReframeMode mode{};
    std::optional<std::string> trackId{};
    std::optional<double> safeMargin{};
    std::optional<double> smoothing{};
    std::optional<std::vector<ReframeSample>> samples{};
    std::optional<std::vector<ReframeKeyframe>> keyframes{};
    std::optional<std::string> sourceAssetId{};
    std::optional<double> sourceWidth{};
    std::optional<double> sourceHeight{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_mode = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipReframe&) const = default;
};

struct ClipTimeRemapKeyframesItem {
    double t{};
    double sourceMs{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_sourceMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipTimeRemapKeyframesItem&) const = default;
};

struct ClipTimeRemap {
    std::vector<ClipTimeRemapKeyframesItem> keyframes{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_keyframes = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ClipTimeRemap&) const = default;
};

using TimelineClipCompositionParamsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct MidiExpressionPoint {
    int64_t tick{};
    double value{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_tick = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const MidiExpressionPoint&) const = default;
};

struct MidiNoteExpression {
    std::optional<std::vector<MidiExpressionPoint>> pitch{};
    std::optional<std::vector<MidiExpressionPoint>> volume{};
    std::optional<std::vector<MidiExpressionPoint>> pan{};
    std::optional<std::vector<MidiExpressionPoint>> brightness{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const MidiNoteExpression&) const = default;
};

struct MidiNote {
    std::string id{};
    int64_t pitch{};
    int64_t velocity{};
    int64_t startTick{};
    int64_t durationTick{};
    std::optional<bool> muted{};
    std::optional<int64_t> channel{};
    std::optional<int64_t> releaseVelocity{};
    std::optional<MidiNoteExpression> expression{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_pitch = 1;
    static constexpr std::size_t kOmitted_velocity = 2;
    static constexpr std::size_t kOmitted_startTick = 3;
    static constexpr std::size_t kOmitted_durationTick = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const MidiNote&) const = default;
};

struct MidiControllerPoint {
    std::string id{};
    int64_t tick{};
    int64_t value{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_tick = 1;
    static constexpr std::size_t kOmitted_value = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const MidiControllerPoint&) const = default;
};

struct MidiControllerLane {
    std::string id{};
    MidiControllerKind kind{};
    std::optional<int64_t> cc{};
    std::optional<int64_t> pitch{};
    std::optional<int64_t> channel{};
    std::optional<MidiControllerLaneInterpolation> interpolation{};
    std::vector<MidiControllerPoint> points{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_points = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const MidiControllerLane&) const = default;
};

struct ClipHarmony {
    ClipHarmonyStyle style{};
    ClipHarmonyInput input{};
    std::optional<std::string> chordTrackId{};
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
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_style = 0;
    static constexpr std::size_t kOmitted_input = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipHarmony&) const = default;
};

struct TimelineClipPatternRowCyclesValue {
    int64_t cycleOffset{};
    std::optional<int64_t> lastCycle{};
    std::optional<int64_t> wanderPos{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_cycleOffset = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineClipPatternRowCyclesValue&) const = default;
};

struct TimelineClip {
    std::string id{};
    std::string trackId{};
    std::string name{};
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
    std::optional<std::string> workflowId{};
    std::optional<std::string> selectedOutputNodeId{};
    std::optional<std::map<std::string, OpaqueJson>> paramOverrides{};
    std::optional<std::string> prompt{};
    std::optional<std::string> negativePrompt{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::string> voice{};
    std::optional<Nullable<std::string>> sourceClipId{};
    std::optional<std::string> linkId{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<std::string> aspectRatio{};
    std::optional<std::string> resolution{};
    std::optional<std::vector<std::string>> referenceImageIds{};
    std::optional<std::vector<std::string>> referenceEntityIds{};
    std::optional<double> strength{};
    std::optional<double> numInferenceSteps{};
    std::optional<double> seed{};
    std::optional<std::string> dependencyHash{};
    std::optional<std::string> lastGeneratedHash{};
    std::optional<std::string> currentAssetId{};
    std::optional<std::string> activeTakeId{};
    std::optional<std::string> thumbnailAssetId{};
    std::optional<std::string> waveformAssetId{};
    std::optional<std::string> storyboardBoardId{};
    std::optional<std::string> storyboardShotId{};
    std::optional<std::string> storyboardElementId{};
    std::optional<std::string> storyboardElementRole{};
    std::optional<std::string> storyboardMaterializationBaseline{};
    std::optional<std::string> scriptId{};
    std::optional<std::string> scriptLineId{};
    std::optional<std::string> beatId{};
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
    std::optional<std::string> speaker{};
    std::optional<std::string> paragraphId{};
    std::optional<std::string> labelColor{};
    std::optional<std::vector<ClipAnimation>> animations{};
    std::optional<std::vector<AnimationPropertyCurve>> paramCurves{};
    std::optional<std::vector<TimelineClipAnimationLinksItem>> animationLinks{};
    std::optional<std::string> parentId{};
    std::optional<std::string> sourceScene{};
    std::optional<ClipMask> mask{};
    std::optional<ClipMatte> matte{};
    std::optional<ClipGeneratedMatte> generatedMatte{};
    std::optional<TrackBinding> trackBinding{};
    std::optional<ClipReframe> reframe{};
    std::optional<ClipTimeRemap> timeRemap{};
    std::optional<std::string> compositionId{};
    std::optional<std::map<std::string, TimelineClipCompositionParamsValue>> compositionParams{};
    std::optional<std::vector<MidiNote>> notes{};
    std::optional<std::vector<MidiControllerLane>> controllers{};
    std::optional<ClipHarmony> harmony{};
    std::optional<StepPattern> pattern{};
    std::optional<int64_t> patternPhaseTicks{};
    std::optional<std::map<std::string, TimelineClipPatternRowCyclesValue>> patternRowCycles{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_trackId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_startMs = 3;
    static constexpr std::size_t kOmitted_durationMs = 4;
    static constexpr std::size_t kOmitted_mediaType = 5;
    static constexpr std::size_t kOmitted_sourceType = 6;
    static constexpr std::size_t kOmitted_status = 7;
    static constexpr std::size_t kOmitted_locked = 8;
    static constexpr std::size_t kOmitted_versions = 9;
    std::bitset<10> omittedFields_{};

    bool operator==(const TimelineClip&) const = default;
};

struct TimelineMarker {
    std::string id{};
    double timeMs{};
    std::string label{};
    std::optional<std::string> color{};
    std::optional<std::string> note{};
    std::optional<double> durationMs{};
    std::optional<std::string> author{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_timeMs = 1;
    static constexpr std::size_t kOmitted_label = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineMarker&) const = default;
};

struct TimelineDocumentStoryboardMaterializationsItem {
    std::string boardId{};
    std::vector<std::string> elementKeys{};
    std::optional<TimelineDocumentStoryboardMaterializationsItemStage> stage{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_boardId = 0;
    static constexpr std::size_t kOmitted_elementKeys = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineDocumentStoryboardMaterializationsItem&) const = default;
};

struct TranscriptLine {
    std::string id{};
    std::string text{};
    double beatStartMs{};
    std::vector<std::string> clipIds{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_text = 1;
    static constexpr std::size_t kOmitted_beatStartMs = 2;
    static constexpr std::size_t kOmitted_clipIds = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TranscriptLine&) const = default;
};

struct TimelineTempoTimeSignature {
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_beatsPerBar = 0;
    static constexpr std::size_t kOmitted_beatUnit = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineTempoTimeSignature&) const = default;
};

struct TimelineTempo {
    double bpm{};
    double offsetMs{};
    TimelineTempoTimeSignature timeSignature{};
    std::optional<MusicKey> key{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_bpm = 0;
    static constexpr std::size_t kOmitted_offsetMs = 1;
    static constexpr std::size_t kOmitted_timeSignature = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineTempo&) const = default;
};

struct TimelineMasterChannel {
    double volumeDb{};
    std::optional<double> pan{};
    std::optional<std::vector<TrackEffect>> effects{};
    std::optional<bool> limiter{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_volumeDb = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineMasterChannel&) const = default;
};

struct TimelineMusic {
    std::optional<double> autoCrossfadeMs{};
    std::optional<std::vector<std::string>> promptHistory{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const TimelineMusic&) const = default;
};

struct ProductionReferenceBinding {
    ProductionReferenceKind kind{};
    std::string asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> label{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_asset_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProductionReferenceBinding&) const = default;
};

struct CreativeContextOrigin {
    std::string document_id{};
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<std::string> authoring_fingerprint{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_document_id = 0;
    static constexpr std::size_t kOmitted_document_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const CreativeContextOrigin&) const = default;
};

struct CreativeContext {
    int64_t schema_version = 1;
    std::optional<std::string> product_name{};
    std::optional<std::string> product_description{};
    std::optional<std::string> audience{};
    std::optional<std::string> objective{};
    std::optional<std::string> tone{};
    std::optional<std::vector<std::string>> approved_claims{};
    std::optional<std::vector<std::string>> prohibited_claims{};
    std::optional<std::vector<ProductionReferenceBinding>> reference_bindings{};
    std::optional<CreativeContextOrigin> origin{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const CreativeContext&) const = default;
};

struct TimelineSetupGenerationSettingsVideo {
    std::string provider{};
    std::string model{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSetupGenerationSettingsVideo&) const = default;
};

struct TimelineSetupGenerationSettingsVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineSetupGenerationSettingsVoice&) const = default;
};

struct TimelineSetupGenerationSettings {
    std::optional<TimelineSetupGenerationSettingsVideo> video{};
    std::optional<TimelineSetupGenerationSettingsVoice> voice{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const TimelineSetupGenerationSettings&) const = default;
};

struct TimelineSetupPreparedGenerationRequestsItem {
    std::string clip_id{};
    std::string request_id{};
    TimelineSetupPreparedGenerationRequestsItemKind kind{};
    std::optional<std::string> beat_id{};
    std::optional<int64_t> variation_index{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_clip_id = 0;
    static constexpr std::size_t kOmitted_request_id = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineSetupPreparedGenerationRequestsItem&) const = default;
};

struct TimelineSetupPreparedGeneration {
    std::string batch_id{};
    std::string fingerprint{};
    TimelineSetupPreparedGenerationStatus status{};
    std::vector<TimelineSetupPreparedGenerationRequestsItem> requests{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_batch_id = 0;
    static constexpr std::size_t kOmitted_fingerprint = 1;
    static constexpr std::size_t kOmitted_status = 2;
    static constexpr std::size_t kOmitted_requests = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TimelineSetupPreparedGeneration&) const = default;
};

struct ProductionSpeechBindingVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ProductionSpeechBindingVoice&) const = default;
};

struct ProductionSpeechBinding {
    std::optional<std::string> script_line_id{};
    std::optional<std::string> speaker_id{};
    std::optional<std::string> text{};
    std::optional<std::string> direction{};
    std::optional<std::string> audio_asset_id{};
    std::optional<std::string> voice_id{};
    std::optional<ProductionSpeechBindingVoice> voice{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ProductionSpeechBinding&) const = default;
};

struct ProductionReference {
    std::string uri{};
    std::optional<std::string> name{};
    std::optional<std::string> revision{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_uri = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ProductionReference&) const = default;
};

struct ProductionProtectedInput {
    std::string id{};
    ProductionProtectedContentKind kind{};
    std::optional<std::string> asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> value{};
    std::vector<ProductionProtectedTransformation> allowed_transformations = {};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_allowed_transformations = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ProductionProtectedInput&) const = default;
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
    std::optional<std::string> local_direction{};
    int64_t requested_take_count = 1;
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    static constexpr std::size_t kOmitted_speech_mode = 1;
    static constexpr std::size_t kOmitted_requested_take_count = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const Production&) const = default;
};

struct TimelineBeat {
    std::string id{};
    std::string prompt{};
    double duration_ms{};
    std::optional<std::string> transition{};
    std::optional<std::string> voiceover{};
    std::optional<bool> music{};
    std::optional<std::string> clip_id{};
    std::optional<std::string> source_clip_id{};
    std::optional<Production> production{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_prompt = 1;
    static constexpr std::size_t kOmitted_duration_ms = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineBeat&) const = default;
};

struct TimelineSetupDirectorModel {
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_provider = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSetupDirectorModel&) const = default;
};

struct TimelineSetup {
    TimelineSetupStage stage{};
    std::string brief{};
    std::optional<std::string> format{};
    std::optional<bool> voiceover{};
    std::optional<CreativeContext> creative_context{};
    std::optional<std::string> production_review_fingerprint{};
    std::optional<TimelineSetupGenerationSettings> generation_settings{};
    std::optional<TimelineSetupPreparedGeneration> prepared_generation{};
    std::optional<std::vector<TimelineBeat>> beats{};
    std::optional<TimelineSetupDirectorModel> directorModel{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_stage = 0;
    static constexpr std::size_t kOmitted_brief = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSetup&) const = default;
};

struct TimelineSourceScenesValue {
    std::string groupId{};
    std::string hash{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_groupId = 0;
    static constexpr std::size_t kOmitted_hash = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSourceScenesValue&) const = default;
};

struct TimelineSource {
    std::string lang{};
    std::string code{};
    std::string bakedAt{};
    std::map<std::string, TimelineSourceScenesValue> scenes{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_lang = 0;
    static constexpr std::size_t kOmitted_code = 1;
    static constexpr std::size_t kOmitted_bakedAt = 2;
    static constexpr std::size_t kOmitted_scenes = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TimelineSource&) const = default;
};

struct MediaTrackSample {
    double sourceMs{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> rotation{};
    std::optional<std::array<double, 8>> quad{};
    std::optional<std::string> maskAssetId{};
    std::optional<double> confidence{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sourceMs = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const MediaTrackSample&) const = default;
};

struct MediaTrackProvenance {
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const MediaTrackProvenance&) const = default;
};

struct MediaTrack {
    std::string id{};
    std::string clipId{};
    std::string sourceAssetId{};
    std::string name{};
    MediaTrackKind kind{};
    double sourceStartMs{};
    double sourceEndMs{};
    std::vector<MediaTrackSample> samples{};
    std::optional<double> confidence{};
    MediaTrackStatus status{};
    std::optional<MediaTrackProvenance> provenance{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_clipId = 1;
    static constexpr std::size_t kOmitted_sourceAssetId = 2;
    static constexpr std::size_t kOmitted_name = 3;
    static constexpr std::size_t kOmitted_kind = 4;
    static constexpr std::size_t kOmitted_sourceStartMs = 5;
    static constexpr std::size_t kOmitted_sourceEndMs = 6;
    static constexpr std::size_t kOmitted_samples = 7;
    static constexpr std::size_t kOmitted_status = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const MediaTrack&) const = default;
};

struct TimelineCamera2dPosition {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineCamera2dPosition&) const = default;
};

struct TimelineCamera2dKeyframesItemPosition {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineCamera2dKeyframesItemPosition&) const = default;
};

struct TimelineCamera2dKeyframesItem {
    double timeMs{};
    TimelineCamera2dKeyframesItemPosition position{};
    double depthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_position = 1;
    static constexpr std::size_t kOmitted_depthPx = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineCamera2dKeyframesItem&) const = default;
};

struct TimelineCamera2d {
    TimelineCamera2dPosition position{};
    double depthPx{};
    double focalLengthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    std::optional<std::vector<TimelineCamera2dKeyframesItem>> keyframes{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_position = 0;
    static constexpr std::size_t kOmitted_depthPx = 1;
    static constexpr std::size_t kOmitted_focalLengthPx = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineCamera2d&) const = default;
};

struct TimelineDocument {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    std::vector<TimelineTrack> tracks{};
    std::optional<std::vector<TimelineTrackFolder>> trackFolders{};
    std::vector<TimelineClip> clips{};
    std::vector<TimelineMarker> markers{};
    std::optional<std::vector<TimelineDocumentStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<std::vector<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<TimelineTempo> tempo{};
    std::optional<TimelineMasterChannel> master{};
    std::optional<TimelineMusic> music{};
    std::optional<TimelineSetup> setup{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<Nullable<TimelineSource>> source{};
    std::optional<std::vector<MediaTrack>> mediaTracks{};
    std::optional<Nullable<TimelineCamera2d>> camera2d{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_tracks = 0;
    static constexpr std::size_t kOmitted_clips = 1;
    static constexpr std::size_t kOmitted_markers = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const TimelineDocument&) const = default;
};

struct TimelineSequenceResponseStoryboardMaterializationsItem {
    std::string boardId{};
    std::vector<std::string> elementKeys{};
    std::optional<TimelineSequenceResponseStoryboardMaterializationsItemStage> stage{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_boardId = 0;
    static constexpr std::size_t kOmitted_elementKeys = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const TimelineSequenceResponseStoryboardMaterializationsItem&) const = default;
};

struct TimelineSequenceResponse {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    std::string id{};
    std::string projectId{};
    std::optional<std::string> workflowId{};
    std::string name{};
    double fps{};
    double width{};
    double height{};
    double durationMs{};
    std::vector<TimelineTrack> tracks{};
    std::optional<std::vector<TimelineTrackFolder>> trackFolders{};
    std::vector<TimelineClip> clips{};
    std::vector<TimelineMarker> markers{};
    std::optional<std::vector<TimelineSequenceResponseStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<std::vector<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<TimelineTempo> tempo{};
    std::optional<TimelineMasterChannel> master{};
    std::optional<TimelineMusic> music{};
    std::optional<TimelineSetup> setup{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<Nullable<TimelineSource>> source{};
    std::optional<std::vector<MediaTrack>> mediaTracks{};
    std::optional<Nullable<TimelineCamera2d>> camera2d{};
    std::string createdAt{};
    std::string updatedAt{};
    std::optional<int64_t> schemaVersion{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_fps = 3;
    static constexpr std::size_t kOmitted_width = 4;
    static constexpr std::size_t kOmitted_height = 5;
    static constexpr std::size_t kOmitted_durationMs = 6;
    static constexpr std::size_t kOmitted_tracks = 7;
    static constexpr std::size_t kOmitted_clips = 8;
    static constexpr std::size_t kOmitted_markers = 9;
    static constexpr std::size_t kOmitted_createdAt = 10;
    static constexpr std::size_t kOmitted_updatedAt = 11;
    std::bitset<12> omittedFields_{};

    bool operator==(const TimelineSequenceResponse&) const = default;
};

struct TimelineSequenceListItem {
    std::string id{};
    std::string projectId{};
    std::string name{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_updatedAt = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const TimelineSequenceListItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemGain {
    std::string id{};
    std::string type{};
    bool enabled{};
    double gainDb{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemGain&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemEq3 {
    std::string id{};
    std::string type{};
    bool enabled{};
    double lowFreq{};
    double lowGainDb{};
    double midFreq{};
    double midQ{};
    double midGainDb{};
    double highFreq{};
    double highGainDb{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_lowFreq = 3;
    static constexpr std::size_t kOmitted_lowGainDb = 4;
    static constexpr std::size_t kOmitted_midFreq = 5;
    static constexpr std::size_t kOmitted_midQ = 6;
    static constexpr std::size_t kOmitted_midGainDb = 7;
    static constexpr std::size_t kOmitted_highFreq = 8;
    static constexpr std::size_t kOmitted_highGainDb = 9;
    std::bitset<10> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemEq3&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemFilter {
    std::string id{};
    std::string type{};
    bool enabled{};
    TrackFilterEffectMode mode{};
    double frequency{};
    double q{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_mode = 3;
    static constexpr std::size_t kOmitted_frequency = 4;
    static constexpr std::size_t kOmitted_q = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemFilter&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemCompressor {
    std::string id{};
    std::string type{};
    bool enabled{};
    double thresholdDb{};
    double ratio{};
    double attackMs{};
    double releaseMs{};
    double kneeDb{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_thresholdDb = 3;
    static constexpr std::size_t kOmitted_ratio = 4;
    static constexpr std::size_t kOmitted_attackMs = 5;
    static constexpr std::size_t kOmitted_releaseMs = 6;
    static constexpr std::size_t kOmitted_kneeDb = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemCompressor&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemFable {
    std::string id{};
    std::string type{};
    bool enabled{};
    TrackFableEffectKind kind{};
    std::map<std::string, double> params{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_kind = 3;
    static constexpr std::size_t kOmitted_params = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemFable&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemVstPlugin {
    std::string uid{};
    std::string name{};
    std::string vendor{};
    std::string path{};
    std::optional<VstPluginFormat> format{};
    static constexpr std::size_t kOmitted_uid = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_vendor = 2;
    static constexpr std::size_t kOmitted_path = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemVstPlugin&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemVst {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<PatchTimelineInputDocumentTracksItemEffectsItemVstPlugin> plugin{};
    std::optional<std::string> state{};
    double wet{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_plugin = 3;
    static constexpr std::size_t kOmitted_state = 4;
    static constexpr std::size_t kOmitted_wet = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemVst&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemColorCorrection {
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double brightness{};
    double contrast{};
    double saturation{};
    double hue{};
    double temperature{};
    double tint{};
    double shadows{};
    double highlights{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_brightness = 3;
    static constexpr std::size_t kOmitted_contrast = 4;
    static constexpr std::size_t kOmitted_saturation = 5;
    static constexpr std::size_t kOmitted_hue = 6;
    static constexpr std::size_t kOmitted_temperature = 7;
    static constexpr std::size_t kOmitted_tint = 8;
    static constexpr std::size_t kOmitted_shadows = 9;
    static constexpr std::size_t kOmitted_highlights = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemColorCorrection&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemVideoBlur {
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemVideoBlur&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemSharpen {
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    double threshold{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    static constexpr std::size_t kOmitted_threshold = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemSharpen&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemVignette {
    std::string id{};
    std::string type{};
    bool enabled{};
    double intensity{};
    double radius{};
    double softness{};
    std::optional<double> centerX{};
    std::optional<double> centerY{};
    std::optional<double> roundness{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_intensity = 3;
    static constexpr std::size_t kOmitted_radius = 4;
    static constexpr std::size_t kOmitted_softness = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemVignette&) const = default;
};

struct PatchTimelineInputDocumentTracksItemEffectsItemChromaKey {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::string keyColor{};
    double tolerance{};
    double softness{};
    double spill{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_keyColor = 3;
    static constexpr std::size_t kOmitted_tolerance = 4;
    static constexpr std::size_t kOmitted_softness = 5;
    static constexpr std::size_t kOmitted_spill = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemEffectsItemChromaKey&) const = default;
};

using PatchTimelineInputDocumentTracksItemEffectsItem = std::variant<PatchTimelineInputDocumentTracksItemEffectsItemGain, PatchTimelineInputDocumentTracksItemEffectsItemEq3, PatchTimelineInputDocumentTracksItemEffectsItemFilter, PatchTimelineInputDocumentTracksItemEffectsItemCompressor, PatchTimelineInputDocumentTracksItemEffectsItemFable, PatchTimelineInputDocumentTracksItemEffectsItemVst, PatchTimelineInputDocumentTracksItemEffectsItemColorCorrection, PatchTimelineInputDocumentTracksItemEffectsItemVideoBlur, PatchTimelineInputDocumentTracksItemEffectsItemSharpen, PatchTimelineInputDocumentTracksItemEffectsItemVignette, PatchTimelineInputDocumentTracksItemEffectsItemChromaKey, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemInstrumentJuce {
    std::string type{};
    JuceMidiInstrumentDevice device{};
    std::string state{};
    double gainDb{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_device = 1;
    static constexpr std::size_t kOmitted_state = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentJuce&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentSamplerZonesItem {
    std::string id{};
    std::string name{};
    std::string assetId{};
    std::optional<std::string> mediaPath{};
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
    std::optional<std::string> releaseAssetId{};
    std::optional<std::string> releaseMediaPath{};
    std::optional<double> releaseGainDb{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_assetId = 2;
    static constexpr std::size_t kOmitted_rootNote = 3;
    static constexpr std::size_t kOmitted_lowNote = 4;
    static constexpr std::size_t kOmitted_highNote = 5;
    static constexpr std::size_t kOmitted_gainDb = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentSamplerZonesItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentSampler {
    std::string type{};
    std::vector<PatchTimelineInputDocumentTracksItemInstrumentSamplerZonesItem> zones{};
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
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_zones = 1;
    static constexpr std::size_t kOmitted_oneShot = 2;
    static constexpr std::size_t kOmitted_attackMs = 3;
    static constexpr std::size_t kOmitted_releaseMs = 4;
    static constexpr std::size_t kOmitted_gainDb = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentSampler&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentModal {
    std::string type{};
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
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentModal&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentVst {
    std::string type{};
    std::optional<PatchTimelineInputDocumentTracksItemEffectsItemVstPlugin> plugin{};
    std::optional<std::string> state{};
    double gainDb{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_plugin = 1;
    static constexpr std::size_t kOmitted_state = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentVst&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentSubtractive {
    std::string type{};
    MidiInstrumentSubtractiveWaveform waveform{};
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    double cutoffHz{};
    double resonance{};
    double gainDb{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_waveform = 1;
    static constexpr std::size_t kOmitted_attackMs = 2;
    static constexpr std::size_t kOmitted_decayMs = 3;
    static constexpr std::size_t kOmitted_sustain = 4;
    static constexpr std::size_t kOmitted_releaseMs = 5;
    static constexpr std::size_t kOmitted_cutoffHz = 6;
    static constexpr std::size_t kOmitted_resonance = 7;
    static constexpr std::size_t kOmitted_gainDb = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentSubtractive&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentWavetableLfo {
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

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentWavetableLfo&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentWavetableOscA {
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
    static constexpr std::size_t kOmitted_table = 0;
    static constexpr std::size_t kOmitted_position = 1;
    static constexpr std::size_t kOmitted_semitones = 2;
    static constexpr std::size_t kOmitted_fine = 3;
    static constexpr std::size_t kOmitted_level = 4;
    static constexpr std::size_t kOmitted_unison = 5;
    static constexpr std::size_t kOmitted_detune = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentWavetableOscA&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentWavetableAmpEnv {
    double attackMs{};
    double decayMs{};
    double sustain{};
    double releaseMs{};
    static constexpr std::size_t kOmitted_attackMs = 0;
    static constexpr std::size_t kOmitted_decayMs = 1;
    static constexpr std::size_t kOmitted_sustain = 2;
    static constexpr std::size_t kOmitted_releaseMs = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentWavetableAmpEnv&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentWavetable {
    std::string type{};
    std::optional<std::string> preset{};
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
    std::optional<PatchTimelineInputDocumentTracksItemInstrumentWavetableLfo> lfo{};
    std::optional<std::map<std::string, double>> fableParams{};
    PatchTimelineInputDocumentTracksItemInstrumentWavetableOscA oscA{};
    PatchTimelineInputDocumentTracksItemInstrumentWavetableOscA oscB{};
    double subLevel{};
    int64_t subOctave{};
    double noiseLevel{};
    MidiFilterType filterType{};
    double cutoffHz{};
    double resonance{};
    double drive{};
    double filterEnvAmount{};
    double keyTrack{};
    PatchTimelineInputDocumentTracksItemInstrumentWavetableAmpEnv ampEnv{};
    PatchTimelineInputDocumentTracksItemInstrumentWavetableAmpEnv modEnv{};
    double gainDb{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_oscA = 1;
    static constexpr std::size_t kOmitted_oscB = 2;
    static constexpr std::size_t kOmitted_subLevel = 3;
    static constexpr std::size_t kOmitted_subOctave = 4;
    static constexpr std::size_t kOmitted_noiseLevel = 5;
    static constexpr std::size_t kOmitted_filterType = 6;
    static constexpr std::size_t kOmitted_cutoffHz = 7;
    static constexpr std::size_t kOmitted_resonance = 8;
    static constexpr std::size_t kOmitted_drive = 9;
    static constexpr std::size_t kOmitted_filterEnvAmount = 10;
    static constexpr std::size_t kOmitted_keyTrack = 11;
    static constexpr std::size_t kOmitted_ampEnv = 12;
    static constexpr std::size_t kOmitted_modEnv = 13;
    static constexpr std::size_t kOmitted_gainDb = 14;
    std::bitset<15> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentWavetable&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentBass {
    std::string type{};
    std::optional<std::string> preset{};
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
    std::optional<std::map<std::string, double>> fableParams{};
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
    PatchTimelineInputDocumentTracksItemInstrumentWavetableAmpEnv ampEnv{};
    double accentAmount{};
    int64_t accentVelocity{};
    double slideMs{};
    double gainDb{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_table = 1;
    static constexpr std::size_t kOmitted_position = 2;
    static constexpr std::size_t kOmitted_semitones = 3;
    static constexpr std::size_t kOmitted_subShape = 4;
    static constexpr std::size_t kOmitted_subOctave = 5;
    static constexpr std::size_t kOmitted_subLevel = 6;
    static constexpr std::size_t kOmitted_filterType = 7;
    static constexpr std::size_t kOmitted_cutoffHz = 8;
    static constexpr std::size_t kOmitted_resonance = 9;
    static constexpr std::size_t kOmitted_drive = 10;
    static constexpr std::size_t kOmitted_filterEnvAmount = 11;
    static constexpr std::size_t kOmitted_keyTrack = 12;
    static constexpr std::size_t kOmitted_filterAttackMs = 13;
    static constexpr std::size_t kOmitted_filterDecayMs = 14;
    static constexpr std::size_t kOmitted_ampEnv = 15;
    static constexpr std::size_t kOmitted_accentAmount = 16;
    static constexpr std::size_t kOmitted_accentVelocity = 17;
    static constexpr std::size_t kOmitted_slideMs = 18;
    static constexpr std::size_t kOmitted_gainDb = 19;
    std::bitset<20> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentBass&) const = default;
};

using PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItemTable = std::variant<MidiWavetableName, MidiDrumTableName, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItemFilter {
    MidiFilterType type{};
    double cutoffHz{};
    double resonance{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_cutoffHz = 1;
    static constexpr std::size_t kOmitted_resonance = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItemFilter&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItem {
    std::optional<double> pan{};
    std::optional<double> tune{};
    std::optional<int64_t> chokeGroup{};
    std::optional<int64_t> choke{};
    std::string name{};
    PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItemTable table{};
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
    std::optional<PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItemFilter> filter{};
    double level{};
    double velocityToLevel{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_table = 1;
    static constexpr std::size_t kOmitted_position = 2;
    static constexpr std::size_t kOmitted_semitones = 3;
    static constexpr std::size_t kOmitted_pitchEnvAmount = 4;
    static constexpr std::size_t kOmitted_pitchEnvDecayMs = 5;
    static constexpr std::size_t kOmitted_noiseLevel = 6;
    static constexpr std::size_t kOmitted_noiseColor = 7;
    static constexpr std::size_t kOmitted_ringHz = 8;
    static constexpr std::size_t kOmitted_ringMix = 9;
    static constexpr std::size_t kOmitted_attackMs = 10;
    static constexpr std::size_t kOmitted_holdMs = 11;
    static constexpr std::size_t kOmitted_decayMs = 12;
    static constexpr std::size_t kOmitted_curve = 13;
    static constexpr std::size_t kOmitted_filter = 14;
    static constexpr std::size_t kOmitted_level = 15;
    static constexpr std::size_t kOmitted_velocityToLevel = 16;
    std::bitset<17> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemInstrumentDrum {
    std::string type{};
    std::optional<MidiInstrumentDrumKit> kit{};
    std::optional<std::string> preset{};
    std::optional<MidiInstrumentDrumNoteMap> noteMap{};
    std::optional<int64_t> voiceLimit{};
    std::optional<std::map<std::string, double>> fableParams{};
    int64_t baseNote{};
    std::vector<PatchTimelineInputDocumentTracksItemInstrumentDrumPadsItem> pads{};
    double gainDb{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_baseNote = 1;
    static constexpr std::size_t kOmitted_pads = 2;
    static constexpr std::size_t kOmitted_gainDb = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemInstrumentDrum&) const = default;
};

using PatchTimelineInputDocumentTracksItemInstrument = std::variant<PatchTimelineInputDocumentTracksItemInstrumentJuce, PatchTimelineInputDocumentTracksItemInstrumentSampler, PatchTimelineInputDocumentTracksItemInstrumentModal, PatchTimelineInputDocumentTracksItemInstrumentVst, PatchTimelineInputDocumentTracksItemInstrumentSubtractive, PatchTimelineInputDocumentTracksItemInstrumentWavetable, PatchTimelineInputDocumentTracksItemInstrumentBass, PatchTimelineInputDocumentTracksItemInstrumentDrum, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemChordsItem {
    std::string id{};
    int64_t startTick{};
    int64_t durationTick{};
    int64_t root{};
    ChordQuality quality{};
    int64_t inversion{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_startTick = 1;
    static constexpr std::size_t kOmitted_durationTick = 2;
    static constexpr std::size_t kOmitted_root = 3;
    static constexpr std::size_t kOmitted_quality = 4;
    static constexpr std::size_t kOmitted_inversion = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemChordsItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemAutomationItemTargetMixer {
    std::string kind{};
    AutomationTargetMixerParam param{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_param = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemAutomationItemTargetMixer&) const = default;
};

struct PatchTimelineInputDocumentTracksItemAutomationItemTargetDevice {
    std::string kind{};
    std::string deviceId{};
    std::string param{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_deviceId = 1;
    static constexpr std::size_t kOmitted_param = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemAutomationItemTargetDevice&) const = default;
};

struct PatchTimelineInputDocumentTracksItemAutomationItemTargetClip {
    std::string kind{};
    std::string property{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_property = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemAutomationItemTargetClip&) const = default;
};

using PatchTimelineInputDocumentTracksItemAutomationItemTarget = std::variant<PatchTimelineInputDocumentTracksItemAutomationItemTargetMixer, PatchTimelineInputDocumentTracksItemAutomationItemTargetDevice, PatchTimelineInputDocumentTracksItemAutomationItemTargetClip, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemAutomationItemPointsItem {
    double timeMs{};
    double value{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemAutomationItemPointsItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemAutomationItem {
    std::string id{};
    PatchTimelineInputDocumentTracksItemAutomationItemTarget target{};
    std::vector<PatchTimelineInputDocumentTracksItemAutomationItemPointsItem> points{};
    std::optional<bool> enabled{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_target = 1;
    static constexpr std::size_t kOmitted_points = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemAutomationItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateKey {
    int64_t tonic{};
    StepKeyMode mode{};
    static constexpr std::size_t kOmitted_tonic = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateKey&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentNote {
    std::string type{};
    int64_t pitch{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_pitch = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentNote&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentMelodic {
    std::string type{};
    int64_t pitch{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_pitch = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentMelodic&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentKit {
    std::string type{};
    int64_t pad{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_pad = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentKit&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentDegree {
    std::string type{};
    StepDegree degree{};
    int64_t octave{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_degree = 1;
    static constexpr std::size_t kOmitted_octave = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentDegree&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetCc {
    std::string kind{};
    int64_t cc{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_cc = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetCc&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetPitchBend {
    std::string kind{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetPitchBend&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetChannelPressure {
    std::string kind{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetChannelPressure&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetDevice {
    std::string kind{};
    std::string deviceId{};
    std::string param{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_deviceId = 1;
    static constexpr std::size_t kOmitted_param = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetDevice&) const = default;
};

using PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTarget = std::variant<PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetCc, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetPitchBend, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetChannelPressure, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTargetDevice, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomation {
    std::string type{};
    PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomationTarget target{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_target = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomation&) const = default;
};

using PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignment = std::variant<PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentNote, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentMelodic, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentKit, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentDegree, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignmentAutomation, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionAlways {
    std::string type{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionAlways&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionRecurrence {
    std::string type{};
    int64_t iteration{};
    int64_t cycles{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_iteration = 1;
    static constexpr std::size_t kOmitted_cycles = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionRecurrence&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionFirst {
    std::string type{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionFirst&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionLast {
    std::string type{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionLast&) const = default;
};

using PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemCondition = std::variant<PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionAlways, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionRecurrence, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionFirst, PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemConditionLast, OpaqueJson>;

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItem {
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
    std::optional<PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItemCondition> condition{};
    std::optional<int64_t> midiChannel{};
    std::optional<int64_t> articulation{};
    std::optional<int64_t> velocityRamp{};
    std::optional<int64_t> velocityCurve{};
    std::optional<int64_t> distribution{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplateRowsItem {
    std::string id{};
    PatchTimelineInputDocumentTracksItemStepTemplateRowsItemAssignment assignment{};
    std::optional<std::string> name{};
    std::optional<std::string> color{};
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
    std::vector<PatchTimelineInputDocumentTracksItemStepTemplateRowsItemStepsItem> steps{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_assignment = 1;
    static constexpr std::size_t kOmitted_mute = 2;
    static constexpr std::size_t kOmitted_solo = 3;
    static constexpr std::size_t kOmitted_lengthSteps = 4;
    static constexpr std::size_t kOmitted_loopStart = 5;
    static constexpr std::size_t kOmitted_loopEnd = 6;
    static constexpr std::size_t kOmitted_stepRate = 7;
    static constexpr std::size_t kOmitted_playback = 8;
    static constexpr std::size_t kOmitted_midiChannel = 9;
    static constexpr std::size_t kOmitted_automationMode = 10;
    static constexpr std::size_t kOmitted_subrows = 11;
    static constexpr std::size_t kOmitted_steps = 12;
    std::bitset<13> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplateRowsItem&) const = default;
};

struct PatchTimelineInputDocumentTracksItemStepTemplate {
    int64_t version{};
    int64_t seed{};
    int64_t lengthSteps{};
    StepRate stepRate{};
    StepPlaybackMode playback{};
    bool legato{};
    int64_t swing{};
    StepSwingDivision swingDivision{};
    StepPitchSource pitchSource{};
    std::optional<PatchTimelineInputDocumentTracksItemStepTemplateKey> key{};
    StepScaleId scale{};
    bool noTranspose{};
    bool scaleQuantize{};
    int64_t midiChannel{};
    StepAutomationMode automationMode{};
    bool mono{};
    std::string name{};
    std::optional<StepRowSort> rowSort{};
    std::vector<PatchTimelineInputDocumentTracksItemStepTemplateRowsItem> rows{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_seed = 1;
    static constexpr std::size_t kOmitted_lengthSteps = 2;
    static constexpr std::size_t kOmitted_stepRate = 3;
    static constexpr std::size_t kOmitted_playback = 4;
    static constexpr std::size_t kOmitted_legato = 5;
    static constexpr std::size_t kOmitted_swing = 6;
    static constexpr std::size_t kOmitted_swingDivision = 7;
    static constexpr std::size_t kOmitted_pitchSource = 8;
    static constexpr std::size_t kOmitted_scale = 9;
    static constexpr std::size_t kOmitted_noTranspose = 10;
    static constexpr std::size_t kOmitted_scaleQuantize = 11;
    static constexpr std::size_t kOmitted_midiChannel = 12;
    static constexpr std::size_t kOmitted_automationMode = 13;
    static constexpr std::size_t kOmitted_mono = 14;
    static constexpr std::size_t kOmitted_name = 15;
    static constexpr std::size_t kOmitted_rows = 16;
    std::bitset<17> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItemStepTemplate&) const = default;
};

struct PatchTimelineInputDocumentTracksItem {
    std::string id{};
    std::string name{};
    TimelineTrackType type{};
    int64_t index{};
    std::optional<std::string> folderId{};
    bool visible{};
    bool locked{};
    std::optional<bool> muted{};
    std::optional<bool> solo{};
    std::optional<double> heightPx{};
    std::optional<std::vector<PatchTimelineInputDocumentTracksItemEffectsItem>> effects{};
    std::optional<PatchTimelineInputDocumentTracksItemInstrument> instrument{};
    std::optional<double> volumeDb{};
    std::optional<double> pan{};
    std::optional<std::vector<PatchTimelineInputDocumentTracksItemChordsItem>> chords{};
    std::optional<std::vector<PatchTimelineInputDocumentTracksItemAutomationItem>> automation{};
    std::optional<TimelineTrackAutomationMode> automationMode{};
    std::optional<MusicRole> musicRole{};
    std::optional<PatchTimelineInputDocumentTracksItemStepTemplate> stepTemplate{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_type = 2;
    static constexpr std::size_t kOmitted_index = 3;
    static constexpr std::size_t kOmitted_visible = 4;
    static constexpr std::size_t kOmitted_locked = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTracksItem&) const = default;
};

struct PatchTimelineInputDocumentTrackFoldersItem {
    std::string id{};
    std::string name{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTrackFoldersItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemQuantize {
    TimelineClipQuantizeGrid grid{};
    double strength{};
    static constexpr std::size_t kOmitted_grid = 0;
    static constexpr std::size_t kOmitted_strength = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemQuantize&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotReferencesItem {
    ProductionReferenceKind kind{};
    std::string assetId{};
    std::optional<std::string> entityId{};
    std::string descriptor{};
    std::optional<std::string> revision{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_descriptor = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotReferencesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSpeech {
    std::optional<std::string> text{};
    std::optional<std::string> direction{};
    std::optional<std::map<std::string, OpaqueJson>> voice{};
    std::optional<std::string> audioAssetId{};
    std::optional<std::string> scriptId{};
    std::optional<std::string> scriptLineId{};
    std::optional<std::string> speakerId{};
    std::optional<std::string> takeId{};
    std::optional<double> durationMs{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSpeech&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotPlayableWindow {
    double startMs{};
    double endMs{};
    static constexpr std::size_t kOmitted_startMs = 0;
    static constexpr std::size_t kOmitted_endMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotPlayableWindow&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSourceContext {
    std::string sequenceId{};
    std::string clipId{};
    std::string sourceAssetId{};
    std::optional<std::string> sourceTakeId{};
    double sourceStartMs{};
    double sourceEndMs{};
    double timelineStartMs{};
    double timelineDurationMs{};
    double speedMultiplier{};
    static constexpr std::size_t kOmitted_sequenceId = 0;
    static constexpr std::size_t kOmitted_clipId = 1;
    static constexpr std::size_t kOmitted_sourceAssetId = 2;
    static constexpr std::size_t kOmitted_sourceStartMs = 3;
    static constexpr std::size_t kOmitted_sourceEndMs = 4;
    static constexpr std::size_t kOmitted_timelineStartMs = 5;
    static constexpr std::size_t kOmitted_timelineDurationMs = 6;
    static constexpr std::size_t kOmitted_speedMultiplier = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSourceContext&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshot {
    int64_t schemaVersion = 1;
    std::string batchId{};
    std::string requestId{};
    std::string candidateId{};
    std::string variationId{};
    int64_t variationIndex{};
    ProductionDestinationKind destinationKind{};
    std::string destinationId{};
    std::optional<std::string> ownerId{};
    std::optional<std::string> projectId{};
    std::optional<std::string> documentId{};
    std::optional<int64_t> targetVersion{};
    std::optional<std::string> originatingBeatId{};
    std::optional<std::string> originatingShotId{};
    ProductionOperation operation{};
    std::optional<std::string> authoringFingerprint{};
    std::optional<std::vector<std::string>> entityIds{};
    std::optional<std::vector<std::string>> referenceAssetIds{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotReferencesItem>> references{};
    std::optional<std::vector<std::string>> requiredCapabilities{};
    std::optional<std::string> executionRoute{};
    std::optional<std::string> prompt{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSpeech> speech{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::map<std::string, OpaqueJson>> parameters{};
    std::optional<std::string> outputFormat{};
    std::optional<int64_t> requestedDurationMs{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotPlayableWindow> playableWindow{};
    std::optional<std::string> parentTakeId{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotSourceContext> sourceContext{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_batchId = 1;
    static constexpr std::size_t kOmitted_requestId = 2;
    static constexpr std::size_t kOmitted_candidateId = 3;
    static constexpr std::size_t kOmitted_variationId = 4;
    static constexpr std::size_t kOmitted_variationIndex = 5;
    static constexpr std::size_t kOmitted_destinationKind = 6;
    static constexpr std::size_t kOmitted_destinationId = 7;
    static constexpr std::size_t kOmitted_operation = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshot&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudioWordsItem {
    std::string word{};
    double startMs{};
    double endMs{};
    std::optional<CaptionWordKind> kind{};
    std::optional<double> confidence{};
    std::optional<CaptionWordCue> cue{};
    static constexpr std::size_t kOmitted_word = 0;
    static constexpr std::size_t kOmitted_startMs = 1;
    static constexpr std::size_t kOmitted_endMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudioWordsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudio {
    std::string assetId{};
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    std::vector<PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudioWordsItem> words{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_playback = 2;
    static constexpr std::size_t kOmitted_words = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudio&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemProductionResult {
    double sourceDurationMs{};
    PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshotPlayableWindow playableWindow{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudio> audio{};
    static constexpr std::size_t kOmitted_sourceDurationMs = 0;
    static constexpr std::size_t kOmitted_playableWindow = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemProductionResult&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemGenerationRecipe {
    int64_t schemaVersion{};
    std::string task{};
    std::string prompt{};
    std::string provider{};
    std::string model{};
    double durationMs{};
    std::optional<std::string> negativePrompt{};
    std::optional<std::string> aspectRatio{};
    std::optional<std::string> resolution{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> strength{};
    std::optional<int64_t> numInferenceSteps{};
    std::optional<int64_t> seed{};
    std::optional<std::vector<std::string>> referenceAssetIds{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_task = 1;
    static constexpr std::size_t kOmitted_prompt = 2;
    static constexpr std::size_t kOmitted_provider = 3;
    static constexpr std::size_t kOmitted_model = 4;
    static constexpr std::size_t kOmitted_durationMs = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemGenerationRecipe&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContextVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContextVoice&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContext {
    std::string scriptId{};
    std::string lineId{};
    std::optional<std::string> speakerId{};
    std::string text{};
    PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContextVoice voice{};
    std::optional<std::string> direction{};
    std::optional<std::string> language{};
    std::optional<ClipVersionLineDeliverySourceContextPace> pace{};
    std::optional<double> targetDurationMs{};
    static constexpr std::size_t kOmitted_scriptId = 0;
    static constexpr std::size_t kOmitted_lineId = 1;
    static constexpr std::size_t kOmitted_text = 2;
    static constexpr std::size_t kOmitted_voice = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContext&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemLineDelivery {
    std::string action{};
    std::string modelTask{};
    std::string requestId{};
    PatchTimelineInputDocumentClipsItemVersionsItemLineDeliverySourceContext sourceContext{};
    std::optional<std::string> instructions{};
    std::optional<double> speed{};
    static constexpr std::size_t kOmitted_action = 0;
    static constexpr std::size_t kOmitted_modelTask = 1;
    static constexpr std::size_t kOmitted_requestId = 2;
    static constexpr std::size_t kOmitted_sourceContext = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemLineDelivery&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemSourceMapping {
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemSourceMapping&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemMediaEditSourceContext {
    std::string sequenceId{};
    std::string clipId{};
    std::string sourceAssetId{};
    std::optional<std::string> sourceTakeId{};
    double sourceStartMs{};
    double sourceEndMs{};
    double timelineStartMs{};
    double timelineDurationMs{};
    double speedMultiplier{};
    static constexpr std::size_t kOmitted_sequenceId = 0;
    static constexpr std::size_t kOmitted_clipId = 1;
    static constexpr std::size_t kOmitted_sourceAssetId = 2;
    static constexpr std::size_t kOmitted_sourceStartMs = 3;
    static constexpr std::size_t kOmitted_sourceEndMs = 4;
    static constexpr std::size_t kOmitted_timelineStartMs = 5;
    static constexpr std::size_t kOmitted_timelineDurationMs = 6;
    static constexpr std::size_t kOmitted_speedMultiplier = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemMediaEditSourceContext&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemMediaEdit {
    std::string action{};
    std::string modelTask{};
    std::optional<std::vector<std::string>> referenceAssetIds{};
    std::optional<std::vector<std::string>> entityIds{};
    std::string requestId{};
    std::string instruction{};
    std::string provider{};
    std::string model{};
    PatchTimelineInputDocumentClipsItemVersionsItemMediaEditSourceContext sourceContext{};
    std::optional<double> strength{};
    std::optional<std::string> resolution{};
    static constexpr std::size_t kOmitted_action = 0;
    static constexpr std::size_t kOmitted_modelTask = 1;
    static constexpr std::size_t kOmitted_requestId = 2;
    static constexpr std::size_t kOmitted_instruction = 3;
    static constexpr std::size_t kOmitted_provider = 4;
    static constexpr std::size_t kOmitted_model = 5;
    static constexpr std::size_t kOmitted_sourceContext = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemMediaEdit&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationKey {
    MusicKeyTonic tonic{};
    MusicKeyMode mode{};
    static constexpr std::size_t kOmitted_tonic = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationKey&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationSplice {
    std::string parentAssetId{};
    int64_t startFrame{};
    int64_t endFrame{};
    int64_t crossfadeFrames{};
    std::optional<bool> parentResampled{};
    static constexpr std::size_t kOmitted_parentAssetId = 0;
    static constexpr std::size_t kOmitted_startFrame = 1;
    static constexpr std::size_t kOmitted_endFrame = 2;
    static constexpr std::size_t kOmitted_crossfadeFrames = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationSplice&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationAlignment {
    int64_t offsetFrames{};
    bool corrected{};
    double confidence{};
    double tempoRatio{};
    double lastBeatErrorMs{};
    std::optional<bool> drifting{};
    static constexpr std::size_t kOmitted_offsetFrames = 0;
    static constexpr std::size_t kOmitted_corrected = 1;
    static constexpr std::size_t kOmitted_confidence = 2;
    static constexpr std::size_t kOmitted_tempoRatio = 3;
    static constexpr std::size_t kOmitted_lastBeatErrorMs = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationAlignment&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItemMusicGeneration {
    MusicTask task{};
    std::string backend{};
    std::string provider{};
    std::string model{};
    std::optional<std::map<std::string, OpaqueJson>> providerOptions{};
    std::optional<std::map<std::string, OpaqueJson>> providerData{};
    std::optional<MusicRole> trackRole{};
    double bpm{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationKey> key{};
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    int64_t seed{};
    int64_t candidateIndex{};
    int64_t segmentIndex{};
    int64_t targetStartFrame{};
    int64_t targetEndFrame{};
    std::optional<std::string> contextAssetId{};
    std::optional<int64_t> contextStartFrame{};
    std::optional<int64_t> contextEndFrame{};
    int64_t requestFrames{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationSplice> splice{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationAlignment> alignment{};
    std::optional<double> gainDb{};
    static constexpr std::size_t kOmitted_task = 0;
    static constexpr std::size_t kOmitted_backend = 1;
    static constexpr std::size_t kOmitted_provider = 2;
    static constexpr std::size_t kOmitted_model = 3;
    static constexpr std::size_t kOmitted_bpm = 4;
    static constexpr std::size_t kOmitted_beatsPerBar = 5;
    static constexpr std::size_t kOmitted_beatUnit = 6;
    static constexpr std::size_t kOmitted_seed = 7;
    static constexpr std::size_t kOmitted_candidateIndex = 8;
    static constexpr std::size_t kOmitted_segmentIndex = 9;
    static constexpr std::size_t kOmitted_targetStartFrame = 10;
    static constexpr std::size_t kOmitted_targetEndFrame = 11;
    static constexpr std::size_t kOmitted_requestFrames = 12;
    std::bitset<13> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItemMusicGeneration&) const = default;
};

struct PatchTimelineInputDocumentClipsItemVersionsItem {
    std::string id{};
    std::string createdAt{};
    std::string jobId{};
    std::string assetId{};
    std::string workflowUpdatedAt{};
    std::string dependencyHash{};
    std::map<std::string, OpaqueJson> paramOverridesSnapshot{};
    std::optional<double> costCredits{};
    std::optional<double> durationMs{};
    ClipVersionStatus status{};
    std::optional<bool> favorite{};
    std::optional<std::string> label{};
    std::optional<ClipVersionSource> source{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::string> prompt{};
    std::optional<std::string> negativePrompt{};
    std::optional<std::string> parentTakeId{};
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemProductionSnapshot> productionSnapshot{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemProductionResult> productionResult{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemGenerationRecipe> generationRecipe{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemLineDelivery> lineDelivery{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemSourceMapping> sourceMapping{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemMediaEdit> mediaEdit{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemMusicGeneration> musicGeneration{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_createdAt = 1;
    static constexpr std::size_t kOmitted_jobId = 2;
    static constexpr std::size_t kOmitted_assetId = 3;
    static constexpr std::size_t kOmitted_workflowUpdatedAt = 4;
    static constexpr std::size_t kOmitted_dependencyHash = 5;
    static constexpr std::size_t kOmitted_paramOverridesSnapshot = 6;
    static constexpr std::size_t kOmitted_status = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemVersionsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAudioEffectsItemEcho {
    std::string id{};
    std::string type{};
    bool enabled{};
    double delayMs{};
    double feedback{};
    double mix{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_delayMs = 3;
    static constexpr std::size_t kOmitted_feedback = 4;
    static constexpr std::size_t kOmitted_mix = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAudioEffectsItemEcho&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAudioEffectsItemReverb {
    std::string id{};
    std::string type{};
    bool enabled{};
    double decaySec{};
    double mix{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_decaySec = 3;
    static constexpr std::size_t kOmitted_mix = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAudioEffectsItemReverb&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAudioEffectsItemDistortion {
    std::string id{};
    std::string type{};
    bool enabled{};
    double driveDb{};
    double outputDb{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_driveDb = 3;
    static constexpr std::size_t kOmitted_outputDb = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAudioEffectsItemDistortion&) const = default;
};

using PatchTimelineInputDocumentClipsItemAudioEffectsItem = std::variant<PatchTimelineInputDocumentTracksItemEffectsItemGain, PatchTimelineInputDocumentTracksItemEffectsItemEq3, PatchTimelineInputDocumentTracksItemEffectsItemFilter, PatchTimelineInputDocumentTracksItemEffectsItemCompressor, PatchTimelineInputDocumentClipsItemAudioEffectsItemEcho, PatchTimelineInputDocumentClipsItemAudioEffectsItemReverb, PatchTimelineInputDocumentClipsItemAudioEffectsItemDistortion, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformPosition {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformPosition&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformScale {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformScale&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformAnchor {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformAnchor&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransform {
    PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformPosition position{};
    PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformScale scale{};
    double rotation{};
    std::optional<double> rotationX{};
    std::optional<double> rotationY{};
    std::optional<double> perspective{};
    std::optional<double> depthPx{};
    PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransformAnchor anchor{};
    static constexpr std::size_t kOmitted_position = 0;
    static constexpr std::size_t kOmitted_scale = 1;
    static constexpr std::size_t kOmitted_rotation = 2;
    static constexpr std::size_t kOmitted_anchor = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransform&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItemKeyframesItem {
    double t = 0.0;
    double value{};
    std::optional<std::string> easing{};
    std::optional<double> sourceMs{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItemKeyframesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem {
    std::string property{};
    std::vector<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItemKeyframesItem> keyframes{};
    static constexpr std::size_t kOmitted_property = 0;
    static constexpr std::size_t kOmitted_keyframes = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotion {
    std::optional<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransform> transform{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem>> curves{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotion&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsOpacity {
    std::optional<double> opacity{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem>> curves{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsOpacity&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffectsVolume {
    std::optional<double> volumeDb{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem>> curves{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffectsVolume&) const = default;
};

struct PatchTimelineInputDocumentClipsItemBypassedFixedEffects {
    std::optional<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotion> motion{};
    std::optional<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsOpacity> opacity{};
    std::optional<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsVolume> volume{};

    bool operator==(const PatchTimelineInputDocumentClipsItemBypassedFixedEffects&) const = default;
};

struct PatchTimelineInputDocumentClipsItemLayoutPaddingOption1 {
    std::optional<double> top{};
    std::optional<double> right{};
    std::optional<double> bottom{};
    std::optional<double> left{};

    bool operator==(const PatchTimelineInputDocumentClipsItemLayoutPaddingOption1&) const = default;
};

using PatchTimelineInputDocumentClipsItemLayoutPadding = std::variant<double, PatchTimelineInputDocumentClipsItemLayoutPaddingOption1, OpaqueJson>;

using PatchTimelineInputDocumentClipsItemLayoutWidth = std::variant<double, std::string, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemLayout {
    std::string display{};
    std::optional<ClipLayoutFlexDirection> flexDirection{};
    std::optional<ClipLayoutJustifyContent> justifyContent{};
    std::optional<ClipLayoutAlignItems> alignItems{};
    std::optional<ClipLayoutJustifyContent> alignContent{};
    std::optional<ClipLayoutFlexWrap> flexWrap{};
    std::optional<double> gap{};
    std::optional<double> rowGap{};
    std::optional<double> columnGap{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutPadding> padding{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> width{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> height{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> minWidth{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> maxWidth{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> minHeight{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> maxHeight{};
    static constexpr std::size_t kOmitted_display = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemLayout&) const = default;
};

using PatchTimelineInputDocumentClipsItemFlexItemMargin = std::variant<double, PatchTimelineInputDocumentClipsItemLayoutPaddingOption1, OpaqueJson>;

using PatchTimelineInputDocumentClipsItemFlexItemInset = std::variant<double, PatchTimelineInputDocumentClipsItemLayoutPaddingOption1, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemFlexItem {
    std::optional<double> grow{};
    std::optional<double> shrink{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> basis{};
    std::optional<ClipLayoutAlignItems> alignSelf{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> width{};
    std::optional<PatchTimelineInputDocumentClipsItemLayoutWidth> height{};
    std::optional<PatchTimelineInputDocumentClipsItemFlexItemMargin> margin{};
    std::optional<ClipFlexItemPosition> position{};
    std::optional<PatchTimelineInputDocumentClipsItemFlexItemInset> inset{};

    bool operator==(const PatchTimelineInputDocumentClipsItemFlexItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemRepeaterPositionStep {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemRepeaterPositionStep&) const = default;
};

struct PatchTimelineInputDocumentClipsItemRepeaterRowStep {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemRepeaterRowStep&) const = default;
};

struct PatchTimelineInputDocumentClipsItemRepeaterColorStep {
    double hueDegrees{};
    std::optional<double> brightness{};
    static constexpr std::size_t kOmitted_hueDegrees = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemRepeaterColorStep&) const = default;
};

struct PatchTimelineInputDocumentClipsItemRepeater {
    int64_t count{};
    PatchTimelineInputDocumentClipsItemRepeaterPositionStep positionStep{};
    std::optional<int64_t> columns{};
    std::optional<PatchTimelineInputDocumentClipsItemRepeaterRowStep> rowStep{};
    double timeStepMs{};
    std::optional<PatchTimelineInputDocumentClipsItemRepeaterColorStep> colorStep{};
    static constexpr std::size_t kOmitted_count = 0;
    static constexpr std::size_t kOmitted_positionStep = 1;
    static constexpr std::size_t kOmitted_timeStepMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemRepeater&) const = default;
};

struct PatchTimelineInputDocumentClipsItemMotionBlur {
    int64_t samplesPerFrame{};
    double shutterAngle{};
    static constexpr std::size_t kOmitted_samplesPerFrame = 0;
    static constexpr std::size_t kOmitted_shutterAngle = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemMotionBlur&) const = default;
};

struct PatchTimelineInputDocumentClipsItemSteppedTime {
    double fps{};
    static constexpr std::size_t kOmitted_fps = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemSteppedTime&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTemporalEcho {
    int64_t copies{};
    double intervalMs{};
    double opacityDecay{};
    static constexpr std::size_t kOmitted_copies = 0;
    static constexpr std::size_t kOmitted_intervalMs = 1;
    static constexpr std::size_t kOmitted_opacityDecay = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTemporalEcho&) const = default;
};

struct PatchTimelineInputDocumentClipsItemCrop {
    double left{};
    double right{};
    double top{};
    double bottom{};
    static constexpr std::size_t kOmitted_left = 0;
    static constexpr std::size_t kOmitted_right = 1;
    static constexpr std::size_t kOmitted_top = 2;
    static constexpr std::size_t kOmitted_bottom = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemCrop&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Denoise {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> lumaStrength{};
    std::optional<double> chromaStrength{};
    std::optional<double> temporalStrength{};
    std::optional<int64_t> radius{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Denoise&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSource {
    std::string assetId{};
    std::string mediaPath{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_mediaPath = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSource&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSamplesItem {
    double timeMs{};
    double x{};
    double y{};
    double angle{};
    double scale{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    static constexpr std::size_t kOmitted_angle = 3;
    static constexpr std::size_t kOmitted_scale = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSamplesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysis {
    int64_t version{};
    std::string kind{};
    PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSource source{};
    double rangeStartMs{};
    double rangeEndMs{};
    double windowMs{};
    double frameRate{};
    int64_t width{};
    int64_t height{};
    double requiredZoom{};
    int64_t trackedFrames{};
    std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysisSamplesItem> samples{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_source = 2;
    static constexpr std::size_t kOmitted_rangeStartMs = 3;
    static constexpr std::size_t kOmitted_rangeEndMs = 4;
    static constexpr std::size_t kOmitted_windowMs = 5;
    static constexpr std::size_t kOmitted_frameRate = 6;
    static constexpr std::size_t kOmitted_width = 7;
    static constexpr std::size_t kOmitted_height = 8;
    static constexpr std::size_t kOmitted_requiredZoom = 9;
    static constexpr std::size_t kOmitted_trackedFrames = 10;
    static constexpr std::size_t kOmitted_samples = 11;
    std::bitset<12> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysis&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Stabilize {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<double> windowMs{};
    std::optional<double> maxZoom{};
    std::optional<PatchTimelineInputDocumentClipsItemEffectsItemOption0StabilizeAnalysis> analysis{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Stabilize&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSource {
    std::string assetId{};
    std::string mediaPath{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_mediaPath = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSource&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSamplesItem {
    double timeMs{};
    double stops{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_stops = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSamplesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysis {
    int64_t version{};
    PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSource source{};
    double rangeStartMs{};
    double rangeEndMs{};
    double windowMs{};
    double maxCorrection{};
    double frameRate{};
    std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysisSamplesItem> samples{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_source = 1;
    static constexpr std::size_t kOmitted_rangeStartMs = 2;
    static constexpr std::size_t kOmitted_rangeEndMs = 3;
    static constexpr std::size_t kOmitted_windowMs = 4;
    static constexpr std::size_t kOmitted_maxCorrection = 5;
    static constexpr std::size_t kOmitted_frameRate = 6;
    static constexpr std::size_t kOmitted_samples = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysis&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Deflicker {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<double> windowMs{};
    std::optional<double> maxCorrection{};
    std::optional<PatchTimelineInputDocumentClipsItemEffectsItemOption0DeflickerAnalysis> analysis{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Deflicker&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Deband {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> strength{};
    std::optional<int64_t> range{};
    std::optional<double> threshold{};
    std::optional<double> dither{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Deband&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItemVerticesItem {
    double x{};
    double y{};
    std::optional<double> inX{};
    std::optional<double> inY{};
    std::optional<double> outX{};
    std::optional<double> outY{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItemVerticesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem {
    std::string id{};
    std::string shape{};
    std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItemVerticesItem> vertices{};
    std::optional<double> feather{};
    std::optional<double> opacity{};
    std::optional<double> expansion{};
    std::optional<bool> inverted{};
    std::optional<EffectMaskMode> mode{};
    std::optional<bool> enabled{};
    std::optional<std::string> name{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_shape = 1;
    static constexpr std::size_t kOmitted_vertices = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColor {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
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
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> hueCurve{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> saturationCurve{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColor&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Exposure {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> exposure{};
    std::optional<double> rolloff{};
    std::optional<double> whites{};
    std::optional<double> blacks{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Exposure&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0HueSatCurves {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> hueVsSat{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> hueVsHue{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> hueVsLuma{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> lumaVsSat{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorHueCurveItem>> satVsSat{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0HueSatCurves&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Color {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::optional<double> brightness{};
    std::optional<double> contrast{};
    std::optional<double> saturation{};
    std::optional<double> hue{};
    std::optional<double> temperature{};
    std::optional<double> tint{};
    std::optional<double> shadows{};
    std::optional<double> highlights{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Color&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Blur {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    std::optional<double> sigma{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Blur&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Pixelate {
    std::string id{};
    std::string type{};
    bool enabled{};
    double cellSize{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_cellSize = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Pixelate&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Posterize {
    std::string id{};
    std::string type{};
    bool enabled{};
    double levels{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_levels = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Posterize&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DirectionalBlur {
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    double angle{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    static constexpr std::size_t kOmitted_angle = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0DirectionalBlur&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0LensDistortion {
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0LensDistortion&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Stylize {
    std::string id{};
    std::string type{};
    bool enabled{};
    ClipStylizeEffectMode mode{};
    double amount{};
    std::optional<double> scale{};
    std::optional<double> angle{};
    std::optional<double> time{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::optional<std::string> color{};
    std::optional<double> softness{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_mode = 3;
    static constexpr std::size_t kOmitted_amount = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Stylize&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Generator {
    std::string id{};
    std::string type{};
    bool enabled{};
    ClipGeneratorEffectMode mode{};
    std::optional<double> amount{};
    std::optional<double> scale{};
    std::optional<double> angle{};
    std::optional<double> time{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    std::optional<std::string> colorA{};
    std::optional<std::string> colorB{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_mode = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Generator&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Lut {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::string cube{};
    std::optional<double> intensity{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_cube = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Lut&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Glow {
    std::string id{};
    std::string type{};
    bool enabled{};
    double radius{};
    double intensity{};
    std::optional<std::string> color{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_radius = 3;
    static constexpr std::size_t kOmitted_intensity = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Glow&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0DropShadow {
    std::string id{};
    std::string type{};
    bool enabled{};
    double offsetX{};
    double offsetY{};
    double blur{};
    std::string color{};
    std::optional<double> opacity{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_offsetX = 3;
    static constexpr std::size_t kOmitted_offsetY = 4;
    static constexpr std::size_t kOmitted_blur = 5;
    static constexpr std::size_t kOmitted_color = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0DropShadow&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Vignette {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    double softness{};
    std::optional<double> radius{};
    std::optional<double> centerX{};
    std::optional<double> centerY{};
    std::optional<double> roundness{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    static constexpr std::size_t kOmitted_softness = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Vignette&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Sharpen {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    std::optional<double> radius{};
    std::optional<double> threshold{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Sharpen&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0ChromaKey {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::string color{};
    double tolerance{};
    double softness{};
    std::optional<double> spill{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_color = 3;
    static constexpr std::size_t kOmitted_tolerance = 4;
    static constexpr std::size_t kOmitted_softness = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0ChromaKey&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Curves {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem> master{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem>> r{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem>> g{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0CurvesMasterItem>> b{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_master = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Curves&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Levels {
    std::string id{};
    std::string type{};
    bool enabled{};
    double inBlack{};
    double inWhite{};
    double gamma{};
    double outBlack{};
    double outWhite{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_inBlack = 3;
    static constexpr std::size_t kOmitted_inWhite = 4;
    static constexpr std::size_t kOmitted_gamma = 5;
    static constexpr std::size_t kOmitted_outBlack = 6;
    static constexpr std::size_t kOmitted_outWhite = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Levels&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0LiftGammaGain {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColorMasksItem>> masks{};
    std::string id{};
    std::string type{};
    bool enabled{};
    std::array<double, 3> lift{};
    std::array<double, 3> gamma{};
    std::array<double, 3> gain{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_lift = 3;
    static constexpr std::size_t kOmitted_gamma = 4;
    static constexpr std::size_t kOmitted_gain = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0LiftGammaGain&) const = default;
};

struct PatchTimelineInputDocumentClipsItemEffectsItemOption0Grain {
    std::string id{};
    std::string type{};
    bool enabled{};
    double amount{};
    std::optional<double> size{};
    std::optional<double> colorAmount{};
    std::optional<double> roughness{};
    std::optional<double> softness{};
    std::optional<bool> animate{};
    std::optional<double> seed{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    static constexpr std::size_t kOmitted_amount = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption0Grain&) const = default;
};

using PatchTimelineInputDocumentClipsItemEffectsItemOption0 = std::variant<PatchTimelineInputDocumentClipsItemEffectsItemOption0Denoise, PatchTimelineInputDocumentClipsItemEffectsItemOption0Stabilize, PatchTimelineInputDocumentClipsItemEffectsItemOption0Deflicker, PatchTimelineInputDocumentClipsItemEffectsItemOption0Deband, PatchTimelineInputDocumentClipsItemEffectsItemOption0SecondaryColor, PatchTimelineInputDocumentClipsItemEffectsItemOption0Exposure, PatchTimelineInputDocumentClipsItemEffectsItemOption0HueSatCurves, PatchTimelineInputDocumentClipsItemEffectsItemOption0Color, PatchTimelineInputDocumentClipsItemEffectsItemOption0Blur, PatchTimelineInputDocumentClipsItemEffectsItemOption0Pixelate, PatchTimelineInputDocumentClipsItemEffectsItemOption0Posterize, PatchTimelineInputDocumentClipsItemEffectsItemOption0DirectionalBlur, PatchTimelineInputDocumentClipsItemEffectsItemOption0LensDistortion, PatchTimelineInputDocumentClipsItemEffectsItemOption0Stylize, PatchTimelineInputDocumentClipsItemEffectsItemOption0Generator, PatchTimelineInputDocumentClipsItemEffectsItemOption0Lut, PatchTimelineInputDocumentClipsItemEffectsItemOption0Glow, PatchTimelineInputDocumentClipsItemEffectsItemOption0DropShadow, PatchTimelineInputDocumentClipsItemEffectsItemOption0Vignette, PatchTimelineInputDocumentClipsItemEffectsItemOption0Sharpen, PatchTimelineInputDocumentClipsItemEffectsItemOption0ChromaKey, PatchTimelineInputDocumentClipsItemEffectsItemOption0Curves, PatchTimelineInputDocumentClipsItemEffectsItemOption0Levels, PatchTimelineInputDocumentClipsItemEffectsItemOption0LiftGammaGain, PatchTimelineInputDocumentClipsItemEffectsItemOption0Grain, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemEffectsItemOption1 {
    std::string id{};
    std::string type{};
    bool enabled{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    static constexpr std::size_t kOmitted_enabled = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemEffectsItemOption1&) const = default;
};

using PatchTimelineInputDocumentClipsItemEffectsItem = std::variant<PatchTimelineInputDocumentClipsItemEffectsItemOption0, PatchTimelineInputDocumentClipsItemEffectsItemOption1, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Crossfade {
    std::string type{};
    double durationMs{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Crossfade&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0DipToColor {
    std::string type{};
    double durationMs{};
    std::string color{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_color = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0DipToColor&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Wipe {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<double> softness{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Wipe&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Push {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Push&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Slide {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Slide&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Zoom {
    std::string type{};
    double durationMs{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Zoom&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Whip {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<double> blur{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Whip&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0ZoomBlur {
    std::string type{};
    double durationMs{};
    std::optional<double> blur{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0ZoomBlur&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Glitch {
    std::string type{};
    double durationMs{};
    std::optional<double> amount{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Glitch&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0GradientWipe {
    std::string type{};
    double durationMs{};
    std::string direction{};
    std::optional<double> softness{};
    std::optional<ClipTransitionOption0GradientWipeMap> map{};
    std::optional<double> scale{};
    std::optional<double> seed{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0GradientWipe&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0Iris {
    std::string type{};
    double durationMs{};
    std::optional<double> softness{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0Iris&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTransitionInOption0LightLeak {
    std::string type{};
    double durationMs{};
    std::optional<std::string> color{};
    std::optional<double> scale{};
    std::optional<double> seed{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption0LightLeak&) const = default;
};

using PatchTimelineInputDocumentClipsItemTransitionInOption0 = std::variant<PatchTimelineInputDocumentClipsItemTransitionInOption0Crossfade, PatchTimelineInputDocumentClipsItemTransitionInOption0DipToColor, PatchTimelineInputDocumentClipsItemTransitionInOption0Wipe, PatchTimelineInputDocumentClipsItemTransitionInOption0Push, PatchTimelineInputDocumentClipsItemTransitionInOption0Slide, PatchTimelineInputDocumentClipsItemTransitionInOption0Zoom, PatchTimelineInputDocumentClipsItemTransitionInOption0Whip, PatchTimelineInputDocumentClipsItemTransitionInOption0ZoomBlur, PatchTimelineInputDocumentClipsItemTransitionInOption0Glitch, PatchTimelineInputDocumentClipsItemTransitionInOption0GradientWipe, PatchTimelineInputDocumentClipsItemTransitionInOption0Iris, PatchTimelineInputDocumentClipsItemTransitionInOption0LightLeak, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemTransitionInOption1 {
    std::string type{};
    double durationMs{};
    std::optional<std::string> easing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTransitionInOption1&) const = default;
};

using PatchTimelineInputDocumentClipsItemTransitionIn = std::variant<PatchTimelineInputDocumentClipsItemTransitionInOption0, PatchTimelineInputDocumentClipsItemTransitionInOption1, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemTextStyleStroke {
    std::string color{};
    double widthPx{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_widthPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleStroke&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleShadow {
    std::string color{};
    double blurPx{};
    double offsetX{};
    double offsetY{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_blurPx = 1;
    static constexpr std::size_t kOmitted_offsetX = 2;
    static constexpr std::size_t kOmitted_offsetY = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleShadow&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleBackground {
    std::string color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_paddingPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleBackground&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleFillSolid {
    std::string type{};
    std::string color{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleFillSolid&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleFillLinearStopsItem {
    double offset{};
    std::string color{};
    static constexpr std::size_t kOmitted_offset = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleFillLinearStopsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleFillLinear {
    std::string type{};
    double angle{};
    std::vector<PatchTimelineInputDocumentClipsItemTextStyleFillLinearStopsItem> stops{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_angle = 1;
    static constexpr std::size_t kOmitted_stops = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleFillLinear&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleFillRadialStopsItem {
    double offset{};
    std::string color{};
    static constexpr std::size_t kOmitted_offset = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleFillRadialStopsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTextStyleFillRadial {
    std::string type{};
    std::vector<PatchTimelineInputDocumentClipsItemTextStyleFillRadialStopsItem> stops{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_stops = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyleFillRadial&) const = default;
};

using PatchTimelineInputDocumentClipsItemTextStyleFill = std::variant<PatchTimelineInputDocumentClipsItemTextStyleFillSolid, PatchTimelineInputDocumentClipsItemTextStyleFillLinear, PatchTimelineInputDocumentClipsItemTextStyleFillRadial, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemTextStyle {
    std::string text{};
    std::optional<std::string> path{};
    std::optional<std::string> fontFamily{};
    double fontSizePx{};
    std::optional<double> fontWeight{};
    std::string color{};
    std::optional<ClipTextStyleAlign> align{};
    std::optional<double> maxWidthFrac{};
    std::optional<std::string> fontStyle{};
    std::optional<double> letterSpacingPx{};
    std::optional<double> lineHeight{};
    std::optional<std::string> verticalAlign{};
    std::optional<bool> strikethrough{};
    std::optional<PatchTimelineInputDocumentClipsItemTextStyleStroke> stroke{};
    std::optional<PatchTimelineInputDocumentClipsItemTextStyleShadow> shadow{};
    std::optional<PatchTimelineInputDocumentClipsItemTextStyleBackground> background{};
    std::optional<PatchTimelineInputDocumentClipsItemTextStyleFill> fill{};
    static constexpr std::size_t kOmitted_text = 0;
    static constexpr std::size_t kOmitted_fontSizePx = 1;
    static constexpr std::size_t kOmitted_color = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTextStyle&) const = default;
};

using PatchTimelineInputDocumentClipsItemShapeStyleFill = std::variant<std::string, PatchTimelineInputDocumentClipsItemTextStyleFill, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemShapeStyle {
    std::string kind{};
    std::optional<PatchTimelineInputDocumentClipsItemShapeStyleFill> fill{};
    std::optional<std::string> stroke{};
    std::optional<double> strokeWidthPx{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> x2{};
    std::optional<double> y2{};
    std::optional<std::string> d{};
    std::optional<double> sides{};
    std::optional<double> innerRadius{};
    std::optional<double> cornerRadius{};
    std::optional<PatchTimelineInputDocumentClipsItemTextStyleFill> fillStyle{};
    std::optional<std::vector<double>> dash{};
    std::optional<std::string> lineCap{};
    std::optional<std::string> lineJoin{};
    std::optional<double> trimStart{};
    std::optional<double> trimEnd{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemShapeStyle&) const = default;
};

struct PatchTimelineInputDocumentClipsItemModel3dStyleCamera {
    ClipModel3DCameraMode mode{};
    double azimuthDeg{};
    double elevationDeg{};
    double fovDeg{};
    double zoom{};
    std::optional<std::array<double, 3>> targetOffset{};
    std::optional<std::string> sceneCameraName{};
    std::optional<std::array<double, 3>> position{};
    std::optional<std::array<double, 3>> target{};
    std::optional<double> rollDeg{};
    static constexpr std::size_t kOmitted_mode = 0;
    static constexpr std::size_t kOmitted_azimuthDeg = 1;
    static constexpr std::size_t kOmitted_elevationDeg = 2;
    static constexpr std::size_t kOmitted_fovDeg = 3;
    static constexpr std::size_t kOmitted_zoom = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyleCamera&) const = default;
};

struct PatchTimelineInputDocumentClipsItemModel3dStyleAnimation {
    std::optional<std::string> clipName{};
    bool loop{};
    double speed{};
    static constexpr std::size_t kOmitted_loop = 0;
    static constexpr std::size_t kOmitted_speed = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyleAnimation&) const = default;
};

struct PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundTrue {
    bool transparent{};
    static constexpr std::size_t kOmitted_transparent = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundTrue&) const = default;
};

struct PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundFalse {
    bool transparent{};
    std::string color{};
    static constexpr std::size_t kOmitted_transparent = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundFalse&) const = default;
};

using PatchTimelineInputDocumentClipsItemModel3dStyleBackground = std::variant<PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundTrue, PatchTimelineInputDocumentClipsItemModel3dStyleBackgroundFalse, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemModel3dStyleBake {
    std::string assetId{};
    std::string dependencyHash{};
    std::optional<std::string> assetRevision{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_dependencyHash = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyleBake&) const = default;
};

struct PatchTimelineInputDocumentClipsItemModel3dStyleReference {
    std::string assetId{};
    std::string dependencyHash{};
    ClipModel3DStyleReferencePass pass{};
    std::optional<std::string> assetRevision{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_dependencyHash = 1;
    static constexpr std::size_t kOmitted_pass = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyleReference&) const = default;
};

struct PatchTimelineInputDocumentClipsItemModel3dStyle {
    PatchTimelineInputDocumentClipsItemModel3dStyleCamera camera{};
    PatchTimelineInputDocumentClipsItemModel3dStyleAnimation animation{};
    ClipModel3DStyleLighting lighting{};
    double lightIntensity{};
    PatchTimelineInputDocumentClipsItemModel3dStyleBackground background{};
    std::optional<PatchTimelineInputDocumentClipsItemModel3dStyleBake> bake{};
    std::optional<PatchTimelineInputDocumentClipsItemModel3dStyleReference> reference{};
    static constexpr std::size_t kOmitted_camera = 0;
    static constexpr std::size_t kOmitted_animation = 1;
    static constexpr std::size_t kOmitted_lighting = 2;
    static constexpr std::size_t kOmitted_lightIntensity = 3;
    static constexpr std::size_t kOmitted_background = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemModel3dStyle&) const = default;
};

struct PatchTimelineInputDocumentClipsItemCaptionStyleOutline {
    std::string color{};
    double widthPx{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_widthPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemCaptionStyleOutline&) const = default;
};

struct PatchTimelineInputDocumentClipsItemCaptionStyleBackground {
    std::string color{};
    double paddingPx{};
    std::optional<double> radiusPx{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_paddingPx = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemCaptionStyleBackground&) const = default;
};

struct PatchTimelineInputDocumentClipsItemCaptionStyle {
    std::optional<std::string> fontFamily{};
    std::optional<double> fontSizeFrac{};
    std::optional<std::string> color{};
    std::optional<std::string> activeColor{};
    std::optional<PatchTimelineInputDocumentClipsItemCaptionStyleOutline> outline{};
    std::optional<double> bottomMarginFrac{};
    std::optional<PatchTimelineInputDocumentClipsItemCaptionStyleBackground> background{};

    bool operator==(const PatchTimelineInputDocumentClipsItemCaptionStyle&) const = default;
};

struct PatchTimelineInputDocumentClipsItemCaption {
    std::vector<PatchTimelineInputDocumentClipsItemVersionsItemProductionResultAudioWordsItem> words{};
    std::optional<PatchTimelineInputDocumentClipsItemCaptionStyle> style{};
    static constexpr std::size_t kOmitted_words = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemCaption&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItemBeat {
    int64_t index{};
    ClipAnimationBeatScope scope{};
    std::optional<double> offsetMs{};
    static constexpr std::size_t kOmitted_index = 0;
    static constexpr std::size_t kOmitted_scope = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemBeat&) const = default;
};

using PatchTimelineInputDocumentClipsItemAnimationsItemParamsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemAnimationsItemCustomMask {
    std::string direction{};
    double softness{};
    static constexpr std::size_t kOmitted_direction = 0;
    static constexpr std::size_t kOmitted_softness = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemCustomMask&) const = default;
};

using PatchTimelineInputDocumentClipsItemAnimationsItemCustomBakedFromSettingsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemAnimationsItemCustomBakedFrom {
    std::string kind{};
    std::optional<std::string> clipId{};
    std::optional<std::string> assetId{};
    std::optional<std::map<std::string, PatchTimelineInputDocumentClipsItemAnimationsItemCustomBakedFromSettingsValue>> settings{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemCustomBakedFrom&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItemCustom {
    std::optional<std::string> scriptId{};
    std::optional<std::string> code{};
    std::optional<std::string> bakedAt{};
    std::optional<CustomClipAnimationTimeBase> timeBase{};
    std::vector<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem> curves{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemCustomMask> mask{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemCustomBakedFrom> bakedFrom{};
    static constexpr std::size_t kOmitted_curves = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemCustom&) const = default;
};

using PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItemKeyframesItemValue = std::variant<double, std::string, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItemKeyframesItem {
    double t{};
    PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItemKeyframesItemValue value{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItemKeyframesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItem {
    std::string target{};
    std::vector<PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItemKeyframesItem> keyframes{};
    static constexpr std::size_t kOmitted_target = 0;
    static constexpr std::size_t kOmitted_keyframes = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption0 {
    std::string kind{};
    double from{};
    double to{};
    std::optional<int64_t> decimals{};
    std::optional<int64_t> padTo{};
    std::optional<std::string> groupSeparator{};
    std::optional<std::string> prefix{};
    std::optional<std::string> suffix{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_from = 1;
    static constexpr std::size_t kOmitted_to = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption0&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption1 {
    std::string kind{};
    std::optional<std::string> charset{};
    std::optional<double> seed{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption1&) const = default;
};

using PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimator = std::variant<PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption0, PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimatorOption1, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemAnimationsItemStagger {
    std::string unit{};
    double offsetMs{};
    std::optional<ClipAnimationStaggerFrom> from{};
    static constexpr std::size_t kOmitted_unit = 0;
    static constexpr std::size_t kOmitted_offsetMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemStagger&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItemCaret {
    std::string color{};
    double widthPx{};
    double blinkPeriodMs{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_widthPx = 1;
    static constexpr std::size_t kOmitted_blinkPeriodMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItemCaret&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationsItem {
    std::string id{};
    ClipAnimationRole role{};
    std::string preset{};
    double durationMs{};
    std::optional<double> delayMs{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemBeat> beat{};
    std::optional<std::string> easing{};
    std::optional<bool> enabled{};
    std::optional<std::map<std::string, PatchTimelineInputDocumentClipsItemAnimationsItemParamsValue>> params{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemCustom> custom{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemAnimationsItemStyleTracksItem>> styleTracks{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemTextAnimator> textAnimator{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemStagger> stagger{};
    std::optional<PatchTimelineInputDocumentClipsItemAnimationsItemCaret> caret{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_role = 1;
    static constexpr std::size_t kOmitted_preset = 2;
    static constexpr std::size_t kOmitted_durationMs = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationLinksItemOption0 {
    TimelineClipAnimationLinksItemOption0Target target{};
    std::string sourceClipId{};
    TimelineClipAnimationLinksItemOption0Source source{};
    std::optional<double> timeOffsetMs{};
    std::optional<bool> loop{};
    std::optional<double> scale{};
    std::optional<double> offset{};
    static constexpr std::size_t kOmitted_target = 0;
    static constexpr std::size_t kOmitted_sourceClipId = 1;
    static constexpr std::size_t kOmitted_source = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationLinksItemOption0&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1AmplitudeKeyframesItem {
    double timeMs{};
    double value{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1AmplitudeKeyframesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1 {
    TimelineClipAnimationLinksItemOption1Target target{};
    std::string kind{};
    double amplitude{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1AmplitudeKeyframesItem>> amplitudeKeyframes{};
    double frequencyHz{};
    std::optional<double> seed{};
    static constexpr std::size_t kOmitted_target = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_amplitude = 2;
    static constexpr std::size_t kOmitted_frequencyHz = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1&) const = default;
};

using PatchTimelineInputDocumentClipsItemAnimationLinksItem = std::variant<PatchTimelineInputDocumentClipsItemAnimationLinksItemOption0, PatchTimelineInputDocumentClipsItemAnimationLinksItemOption1, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemMask {
    std::string kind{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> radiusPx{};
    std::optional<std::string> d{};
    std::optional<double> featherPx{};
    std::optional<bool> invert{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemMask&) const = default;
};

struct PatchTimelineInputDocumentClipsItemMatte {
    std::string sourceClipId{};
    std::string mode{};
    std::optional<bool> invert{};
    static constexpr std::size_t kOmitted_sourceClipId = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemMatte&) const = default;
};

struct PatchTimelineInputDocumentClipsItemGeneratedMatteSourceRange {
    double fromMs{};
    double toMs{};
    static constexpr std::size_t kOmitted_fromMs = 0;
    static constexpr std::size_t kOmitted_toMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemGeneratedMatteSourceRange&) const = default;
};

using PatchTimelineInputDocumentClipsItemGeneratedMatteSettingsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemGeneratedMatteVersionsItem {
    std::string assetId{};
    std::string sourceAssetId{};
    std::string createdAt{};
    std::optional<std::string> jobId{};
    std::map<std::string, PatchTimelineInputDocumentClipsItemGeneratedMatteSettingsValue> settings{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_sourceAssetId = 1;
    static constexpr std::size_t kOmitted_createdAt = 2;
    static constexpr std::size_t kOmitted_settings = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemGeneratedMatteVersionsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemGeneratedMatte {
    std::string assetId{};
    std::string sourceAssetId{};
    PatchTimelineInputDocumentClipsItemGeneratedMatteSourceRange sourceRange{};
    std::map<std::string, PatchTimelineInputDocumentClipsItemGeneratedMatteSettingsValue> settings{};
    std::optional<bool> invert{};
    std::optional<double> strength{};
    std::optional<double> featherPx{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemGeneratedMatteVersionsItem>> versions{};
    std::optional<ClipGeneratedMatteStatus> status{};
    std::optional<std::string> error{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_sourceAssetId = 1;
    static constexpr std::size_t kOmitted_sourceRange = 2;
    static constexpr std::size_t kOmitted_settings = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemGeneratedMatte&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTrackBindingOffset {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTrackBindingOffset&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTrackBinding {
    std::string trackId{};
    TrackBindingMode mode{};
    std::optional<PatchTimelineInputDocumentClipsItemTrackBindingOffset> offset{};
    std::optional<double> scale{};
    std::optional<double> rotationOffset{};
    std::optional<double> smoothing{};
    static constexpr std::size_t kOmitted_trackId = 0;
    static constexpr std::size_t kOmitted_mode = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTrackBinding&) const = default;
};

struct PatchTimelineInputDocumentClipsItemReframeSamplesItem {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> confidence{};
    static constexpr std::size_t kOmitted_sourceMs = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemReframeSamplesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemReframeKeyframesItem {
    double sourceMs{};
    double x{};
    double y{};
    std::optional<double> zoom{};
    static constexpr std::size_t kOmitted_sourceMs = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemReframeKeyframesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemReframe {
    ClipReframeMode mode{};
    std::optional<std::string> trackId{};
    std::optional<double> safeMargin{};
    std::optional<double> smoothing{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemReframeSamplesItem>> samples{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemReframeKeyframesItem>> keyframes{};
    std::optional<std::string> sourceAssetId{};
    std::optional<double> sourceWidth{};
    std::optional<double> sourceHeight{};
    static constexpr std::size_t kOmitted_mode = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemReframe&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTimeRemapKeyframesItem {
    double t{};
    double sourceMs{};
    std::optional<std::string> easing{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_sourceMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTimeRemapKeyframesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemTimeRemap {
    std::vector<PatchTimelineInputDocumentClipsItemTimeRemapKeyframesItem> keyframes{};
    static constexpr std::size_t kOmitted_keyframes = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemTimeRemap&) const = default;
};

using PatchTimelineInputDocumentClipsItemCompositionParamsValue = std::variant<double, std::string, bool, OpaqueJson>;

struct PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem {
    int64_t tick{};
    double value{};
    static constexpr std::size_t kOmitted_tick = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemNotesItemExpression {
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem>> pitch{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem>> volume{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem>> pan{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemNotesItemExpressionPitchItem>> brightness{};

    bool operator==(const PatchTimelineInputDocumentClipsItemNotesItemExpression&) const = default;
};

struct PatchTimelineInputDocumentClipsItemNotesItem {
    std::string id{};
    int64_t pitch{};
    int64_t velocity{};
    int64_t startTick{};
    int64_t durationTick{};
    std::optional<bool> muted{};
    std::optional<int64_t> channel{};
    std::optional<int64_t> releaseVelocity{};
    std::optional<PatchTimelineInputDocumentClipsItemNotesItemExpression> expression{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_pitch = 1;
    static constexpr std::size_t kOmitted_velocity = 2;
    static constexpr std::size_t kOmitted_startTick = 3;
    static constexpr std::size_t kOmitted_durationTick = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemNotesItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemControllersItemPointsItem {
    std::string id{};
    int64_t tick{};
    int64_t value{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_tick = 1;
    static constexpr std::size_t kOmitted_value = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemControllersItemPointsItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemControllersItem {
    std::string id{};
    MidiControllerKind kind{};
    std::optional<int64_t> cc{};
    std::optional<int64_t> pitch{};
    std::optional<int64_t> channel{};
    std::optional<MidiControllerLaneInterpolation> interpolation{};
    std::vector<PatchTimelineInputDocumentClipsItemControllersItemPointsItem> points{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_points = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemControllersItem&) const = default;
};

struct PatchTimelineInputDocumentClipsItemHarmony {
    ClipHarmonyStyle style{};
    ClipHarmonyInput input{};
    std::optional<std::string> chordTrackId{};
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
    static constexpr std::size_t kOmitted_style = 0;
    static constexpr std::size_t kOmitted_input = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemHarmony&) const = default;
};

struct PatchTimelineInputDocumentClipsItemPatternRowCyclesValue {
    int64_t cycleOffset{};
    std::optional<int64_t> lastCycle{};
    std::optional<int64_t> wanderPos{};
    static constexpr std::size_t kOmitted_cycleOffset = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItemPatternRowCyclesValue&) const = default;
};

struct PatchTimelineInputDocumentClipsItem {
    std::string id{};
    std::string trackId{};
    std::string name{};
    double startMs{};
    double durationMs{};
    std::optional<double> inPointMs{};
    std::optional<double> outPointMs{};
    std::optional<double> loopLengthMs{};
    std::optional<int64_t> transpose{};
    std::optional<int64_t> velocityOffset{};
    std::optional<PatchTimelineInputDocumentClipsItemQuantize> quantize{};
    TimelineClipMediaType mediaType{};
    TimelineClipSourceType sourceType{};
    std::optional<ClipBindingKind> bindingKind{};
    std::optional<std::string> workflowId{};
    std::optional<std::string> selectedOutputNodeId{};
    std::optional<std::map<std::string, OpaqueJson>> paramOverrides{};
    std::optional<std::string> prompt{};
    std::optional<std::string> negativePrompt{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::string> voice{};
    std::optional<Nullable<std::string>> sourceClipId{};
    std::optional<std::string> linkId{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<std::string> aspectRatio{};
    std::optional<std::string> resolution{};
    std::optional<std::vector<std::string>> referenceImageIds{};
    std::optional<std::vector<std::string>> referenceEntityIds{};
    std::optional<double> strength{};
    std::optional<double> numInferenceSteps{};
    std::optional<double> seed{};
    std::optional<std::string> dependencyHash{};
    std::optional<std::string> lastGeneratedHash{};
    std::optional<std::string> currentAssetId{};
    std::optional<std::string> activeTakeId{};
    std::optional<std::string> thumbnailAssetId{};
    std::optional<std::string> waveformAssetId{};
    std::optional<std::string> storyboardBoardId{};
    std::optional<std::string> storyboardShotId{};
    std::optional<std::string> storyboardElementId{};
    std::optional<std::string> storyboardElementRole{};
    std::optional<std::string> storyboardMaterializationBaseline{};
    std::optional<std::string> scriptId{};
    std::optional<std::string> scriptLineId{};
    std::optional<std::string> beatId{};
    TimelineClipStatus status{};
    bool locked{};
    std::optional<bool> muted{};
    std::optional<bool> hidden{};
    std::vector<PatchTimelineInputDocumentClipsItemVersionsItem> versions{};
    std::optional<double> opacity{};
    std::optional<TimelineClipBlendMode> blendMode{};
    std::optional<double> speedMultiplier{};
    std::optional<bool> speedBaked{};
    std::optional<double> volumeDb{};
    std::optional<double> fadeInMs{};
    std::optional<double> fadeOutMs{};
    std::optional<ClipFadeShapeEnum> fadeInShape{};
    std::optional<ClipFadeShapeEnum> fadeOutShape{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemAudioEffectsItem>> audioEffects{};
    std::optional<ClipAudioRole> audioRole{};
    std::optional<PatchTimelineInputDocumentClipsItemBypassedFixedEffects> bypassedFixedEffects{};
    std::optional<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionTransform> transform{};
    std::optional<PatchTimelineInputDocumentClipsItemLayout> layout{};
    std::optional<PatchTimelineInputDocumentClipsItemFlexItem> flexItem{};
    std::optional<PatchTimelineInputDocumentClipsItemRepeater> repeater{};
    std::optional<PatchTimelineInputDocumentClipsItemMotionBlur> motionBlur{};
    std::optional<PatchTimelineInputDocumentClipsItemSteppedTime> steppedTime{};
    std::optional<PatchTimelineInputDocumentClipsItemTemporalEcho> temporalEcho{};
    std::optional<double> borderRadius{};
    std::optional<PatchTimelineInputDocumentClipsItemCrop> crop{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemEffectsItem>> effects{};
    std::optional<PatchTimelineInputDocumentClipsItemTransitionIn> transitionIn{};
    std::optional<PatchTimelineInputDocumentClipsItemTextStyle> textStyle{};
    std::optional<PatchTimelineInputDocumentClipsItemShapeStyle> shapeStyle{};
    std::optional<PatchTimelineInputDocumentClipsItemModel3dStyle> model3dStyle{};
    std::optional<PatchTimelineInputDocumentClipsItemCaption> caption{};
    std::optional<std::string> speaker{};
    std::optional<std::string> paragraphId{};
    std::optional<std::string> labelColor{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemAnimationsItem>> animations{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemBypassedFixedEffectsMotionCurvesItem>> paramCurves{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemAnimationLinksItem>> animationLinks{};
    std::optional<std::string> parentId{};
    std::optional<std::string> sourceScene{};
    std::optional<PatchTimelineInputDocumentClipsItemMask> mask{};
    std::optional<PatchTimelineInputDocumentClipsItemMatte> matte{};
    std::optional<PatchTimelineInputDocumentClipsItemGeneratedMatte> generatedMatte{};
    std::optional<PatchTimelineInputDocumentClipsItemTrackBinding> trackBinding{};
    std::optional<PatchTimelineInputDocumentClipsItemReframe> reframe{};
    std::optional<PatchTimelineInputDocumentClipsItemTimeRemap> timeRemap{};
    std::optional<std::string> compositionId{};
    std::optional<std::map<std::string, PatchTimelineInputDocumentClipsItemCompositionParamsValue>> compositionParams{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemNotesItem>> notes{};
    std::optional<std::vector<PatchTimelineInputDocumentClipsItemControllersItem>> controllers{};
    std::optional<PatchTimelineInputDocumentClipsItemHarmony> harmony{};
    std::optional<PatchTimelineInputDocumentTracksItemStepTemplate> pattern{};
    std::optional<int64_t> patternPhaseTicks{};
    std::optional<std::map<std::string, PatchTimelineInputDocumentClipsItemPatternRowCyclesValue>> patternRowCycles{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_trackId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_startMs = 3;
    static constexpr std::size_t kOmitted_durationMs = 4;
    static constexpr std::size_t kOmitted_mediaType = 5;
    static constexpr std::size_t kOmitted_sourceType = 6;
    static constexpr std::size_t kOmitted_status = 7;
    static constexpr std::size_t kOmitted_locked = 8;
    static constexpr std::size_t kOmitted_versions = 9;
    std::bitset<10> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentClipsItem&) const = default;
};

struct PatchTimelineInputDocumentMarkersItem {
    std::string id{};
    double timeMs{};
    std::string label{};
    std::optional<std::string> color{};
    std::optional<std::string> note{};
    std::optional<double> durationMs{};
    std::optional<std::string> author{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_timeMs = 1;
    static constexpr std::size_t kOmitted_label = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentMarkersItem&) const = default;
};

struct PatchTimelineInputDocumentStoryboardMaterializationsItem {
    std::string boardId{};
    std::vector<std::string> elementKeys{};
    std::optional<TimelineDocumentStoryboardMaterializationsItemStage> stage{};
    static constexpr std::size_t kOmitted_boardId = 0;
    static constexpr std::size_t kOmitted_elementKeys = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentStoryboardMaterializationsItem&) const = default;
};

struct PatchTimelineInputDocumentTranscriptItem {
    std::string id{};
    std::string text{};
    double beatStartMs{};
    std::vector<std::string> clipIds{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_text = 1;
    static constexpr std::size_t kOmitted_beatStartMs = 2;
    static constexpr std::size_t kOmitted_clipIds = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTranscriptItem&) const = default;
};

struct PatchTimelineInputDocumentTempoTimeSignature {
    int64_t beatsPerBar{};
    int64_t beatUnit{};
    static constexpr std::size_t kOmitted_beatsPerBar = 0;
    static constexpr std::size_t kOmitted_beatUnit = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTempoTimeSignature&) const = default;
};

struct PatchTimelineInputDocumentTempo {
    double bpm{};
    double offsetMs{};
    PatchTimelineInputDocumentTempoTimeSignature timeSignature{};
    std::optional<PatchTimelineInputDocumentClipsItemVersionsItemMusicGenerationKey> key{};
    static constexpr std::size_t kOmitted_bpm = 0;
    static constexpr std::size_t kOmitted_offsetMs = 1;
    static constexpr std::size_t kOmitted_timeSignature = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentTempo&) const = default;
};

struct PatchTimelineInputDocumentMaster {
    double volumeDb{};
    std::optional<double> pan{};
    std::optional<std::vector<PatchTimelineInputDocumentTracksItemEffectsItem>> effects{};
    std::optional<bool> limiter{};
    static constexpr std::size_t kOmitted_volumeDb = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentMaster&) const = default;
};

struct PatchTimelineInputDocumentMusic {
    std::optional<double> autoCrossfadeMs{};
    std::optional<std::vector<std::string>> promptHistory{};

    bool operator==(const PatchTimelineInputDocumentMusic&) const = default;
};

struct PatchTimelineInputDocumentSetupCreativeContextReferenceBindingsItem {
    ProductionReferenceKind kind{};
    std::string asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> label{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_asset_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupCreativeContextReferenceBindingsItem&) const = default;
};

struct PatchTimelineInputDocumentSetupCreativeContextOrigin {
    std::string document_id{};
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<std::string> authoring_fingerprint{};
    static constexpr std::size_t kOmitted_document_id = 0;
    static constexpr std::size_t kOmitted_document_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupCreativeContextOrigin&) const = default;
};

struct PatchTimelineInputDocumentSetupCreativeContext {
    int64_t schema_version = 1;
    std::optional<std::string> product_name{};
    std::optional<std::string> product_description{};
    std::optional<std::string> audience{};
    std::optional<std::string> objective{};
    std::optional<std::string> tone{};
    std::optional<std::vector<std::string>> approved_claims{};
    std::optional<std::vector<std::string>> prohibited_claims{};
    std::optional<std::vector<PatchTimelineInputDocumentSetupCreativeContextReferenceBindingsItem>> reference_bindings{};
    std::optional<PatchTimelineInputDocumentSetupCreativeContextOrigin> origin{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupCreativeContext&) const = default;
};

struct PatchTimelineInputDocumentSetupGenerationSettingsVideo {
    std::string provider{};
    std::string model{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupGenerationSettingsVideo&) const = default;
};

struct PatchTimelineInputDocumentSetupGenerationSettingsVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupGenerationSettingsVoice&) const = default;
};

struct PatchTimelineInputDocumentSetupGenerationSettings {
    std::optional<PatchTimelineInputDocumentSetupGenerationSettingsVideo> video{};
    std::optional<PatchTimelineInputDocumentSetupGenerationSettingsVoice> voice{};

    bool operator==(const PatchTimelineInputDocumentSetupGenerationSettings&) const = default;
};

struct PatchTimelineInputDocumentSetupPreparedGenerationRequestsItem {
    std::string clip_id{};
    std::string request_id{};
    TimelineSetupPreparedGenerationRequestsItemKind kind{};
    std::optional<std::string> beat_id{};
    std::optional<int64_t> variation_index{};
    static constexpr std::size_t kOmitted_clip_id = 0;
    static constexpr std::size_t kOmitted_request_id = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupPreparedGenerationRequestsItem&) const = default;
};

struct PatchTimelineInputDocumentSetupPreparedGeneration {
    std::string batch_id{};
    std::string fingerprint{};
    TimelineSetupPreparedGenerationStatus status{};
    std::vector<PatchTimelineInputDocumentSetupPreparedGenerationRequestsItem> requests{};
    static constexpr std::size_t kOmitted_batch_id = 0;
    static constexpr std::size_t kOmitted_fingerprint = 1;
    static constexpr std::size_t kOmitted_status = 2;
    static constexpr std::size_t kOmitted_requests = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupPreparedGeneration&) const = default;
};

struct PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBindingVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBindingVoice&) const = default;
};

struct PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBinding {
    std::optional<std::string> script_line_id{};
    std::optional<std::string> speaker_id{};
    std::optional<std::string> text{};
    std::optional<std::string> direction{};
    std::optional<std::string> audio_asset_id{};
    std::optional<std::string> voice_id{};
    std::optional<PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBindingVoice> voice{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBinding&) const = default;
};

struct PatchTimelineInputDocumentSetupBeatsItemProductionReferencesItem {
    std::string uri{};
    std::optional<std::string> name{};
    std::optional<std::string> revision{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_uri = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupBeatsItemProductionReferencesItem&) const = default;
};

struct PatchTimelineInputDocumentSetupBeatsItemProductionProtectedInputsItem {
    std::string id{};
    ProductionProtectedContentKind kind{};
    std::optional<std::string> asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> value{};
    std::vector<ProductionProtectedTransformation> allowed_transformations = {};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_allowed_transformations = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupBeatsItemProductionProtectedInputsItem&) const = default;
};

struct PatchTimelineInputDocumentSetupBeatsItemProduction {
    int64_t schema_version = 1;
    std::optional<ProductionEditorialPurpose> editorial_purpose{};
    std::optional<ProductionVisualTreatment> visual_treatment{};
    ProductionSpeechMode speech_mode = ProductionSpeechMode::None;
    std::optional<PatchTimelineInputDocumentSetupBeatsItemProductionSpeechBinding> speech_binding{};
    std::optional<std::vector<PatchTimelineInputDocumentSetupCreativeContextReferenceBindingsItem>> reference_bindings{};
    std::optional<std::vector<PatchTimelineInputDocumentSetupBeatsItemProductionReferencesItem>> references{};
    std::optional<ProductionMediaStrategy> media_strategy{};
    std::optional<std::vector<PatchTimelineInputDocumentSetupBeatsItemProductionProtectedInputsItem>> protected_inputs{};
    std::optional<int64_t> duration_ms{};
    std::optional<int64_t> speech_duration_ms{};
    std::optional<std::string> local_direction{};
    int64_t requested_take_count = 1;
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    static constexpr std::size_t kOmitted_speech_mode = 1;
    static constexpr std::size_t kOmitted_requested_take_count = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupBeatsItemProduction&) const = default;
};

struct PatchTimelineInputDocumentSetupBeatsItem {
    std::string id{};
    std::string prompt{};
    double duration_ms{};
    std::optional<std::string> transition{};
    std::optional<std::string> voiceover{};
    std::optional<bool> music{};
    std::optional<std::string> clip_id{};
    std::optional<std::string> source_clip_id{};
    std::optional<PatchTimelineInputDocumentSetupBeatsItemProduction> production{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_prompt = 1;
    static constexpr std::size_t kOmitted_duration_ms = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupBeatsItem&) const = default;
};

struct PatchTimelineInputDocumentSetupDirectorModel {
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_provider = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetupDirectorModel&) const = default;
};

struct PatchTimelineInputDocumentSetup {
    TimelineSetupStage stage{};
    std::string brief{};
    std::optional<std::string> format{};
    std::optional<bool> voiceover{};
    std::optional<PatchTimelineInputDocumentSetupCreativeContext> creative_context{};
    std::optional<std::string> production_review_fingerprint{};
    std::optional<PatchTimelineInputDocumentSetupGenerationSettings> generation_settings{};
    std::optional<PatchTimelineInputDocumentSetupPreparedGeneration> prepared_generation{};
    std::optional<std::vector<PatchTimelineInputDocumentSetupBeatsItem>> beats{};
    std::optional<PatchTimelineInputDocumentSetupDirectorModel> directorModel{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_stage = 0;
    static constexpr std::size_t kOmitted_brief = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSetup&) const = default;
};

struct PatchTimelineInputDocumentSourceScenesValue {
    std::string groupId{};
    std::string hash{};
    static constexpr std::size_t kOmitted_groupId = 0;
    static constexpr std::size_t kOmitted_hash = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSourceScenesValue&) const = default;
};

struct PatchTimelineInputDocumentSource {
    std::string lang{};
    std::string code{};
    std::string bakedAt{};
    std::map<std::string, PatchTimelineInputDocumentSourceScenesValue> scenes{};
    static constexpr std::size_t kOmitted_lang = 0;
    static constexpr std::size_t kOmitted_code = 1;
    static constexpr std::size_t kOmitted_bakedAt = 2;
    static constexpr std::size_t kOmitted_scenes = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentSource&) const = default;
};

struct PatchTimelineInputDocumentMediaTracksItemSamplesItem {
    double sourceMs{};
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<double> rotation{};
    std::optional<std::array<double, 8>> quad{};
    std::optional<std::string> maskAssetId{};
    std::optional<double> confidence{};
    static constexpr std::size_t kOmitted_sourceMs = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentMediaTracksItemSamplesItem&) const = default;
};

struct PatchTimelineInputDocumentMediaTracksItemProvenance {
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};

    bool operator==(const PatchTimelineInputDocumentMediaTracksItemProvenance&) const = default;
};

struct PatchTimelineInputDocumentMediaTracksItem {
    std::string id{};
    std::string clipId{};
    std::string sourceAssetId{};
    std::string name{};
    MediaTrackKind kind{};
    double sourceStartMs{};
    double sourceEndMs{};
    std::vector<PatchTimelineInputDocumentMediaTracksItemSamplesItem> samples{};
    std::optional<double> confidence{};
    MediaTrackStatus status{};
    std::optional<PatchTimelineInputDocumentMediaTracksItemProvenance> provenance{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_clipId = 1;
    static constexpr std::size_t kOmitted_sourceAssetId = 2;
    static constexpr std::size_t kOmitted_name = 3;
    static constexpr std::size_t kOmitted_kind = 4;
    static constexpr std::size_t kOmitted_sourceStartMs = 5;
    static constexpr std::size_t kOmitted_sourceEndMs = 6;
    static constexpr std::size_t kOmitted_samples = 7;
    static constexpr std::size_t kOmitted_status = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentMediaTracksItem&) const = default;
};

struct PatchTimelineInputDocumentCamera2dPosition {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentCamera2dPosition&) const = default;
};

struct PatchTimelineInputDocumentCamera2dKeyframesItemPosition {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentCamera2dKeyframesItemPosition&) const = default;
};

struct PatchTimelineInputDocumentCamera2dKeyframesItem {
    double timeMs{};
    PatchTimelineInputDocumentCamera2dKeyframesItemPosition position{};
    double depthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    static constexpr std::size_t kOmitted_timeMs = 0;
    static constexpr std::size_t kOmitted_position = 1;
    static constexpr std::size_t kOmitted_depthPx = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentCamera2dKeyframesItem&) const = default;
};

struct PatchTimelineInputDocumentCamera2d {
    PatchTimelineInputDocumentCamera2dPosition position{};
    double depthPx{};
    double focalLengthPx{};
    std::optional<double> focusDepthPx{};
    std::optional<double> aperturePx{};
    std::optional<std::vector<PatchTimelineInputDocumentCamera2dKeyframesItem>> keyframes{};
    static constexpr std::size_t kOmitted_position = 0;
    static constexpr std::size_t kOmitted_depthPx = 1;
    static constexpr std::size_t kOmitted_focalLengthPx = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocumentCamera2d&) const = default;
};

struct PatchTimelineInputDocument {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    std::vector<PatchTimelineInputDocumentTracksItem> tracks{};
    std::optional<std::vector<PatchTimelineInputDocumentTrackFoldersItem>> trackFolders{};
    std::vector<PatchTimelineInputDocumentClipsItem> clips{};
    std::vector<PatchTimelineInputDocumentMarkersItem> markers{};
    std::optional<std::vector<PatchTimelineInputDocumentStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<std::vector<PatchTimelineInputDocumentTranscriptItem>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<PatchTimelineInputDocumentTempo> tempo{};
    std::optional<PatchTimelineInputDocumentMaster> master{};
    std::optional<PatchTimelineInputDocumentMusic> music{};
    std::optional<PatchTimelineInputDocumentSetup> setup{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<Nullable<PatchTimelineInputDocumentSource>> source{};
    std::optional<std::vector<PatchTimelineInputDocumentMediaTracksItem>> mediaTracks{};
    std::optional<Nullable<PatchTimelineInputDocumentCamera2d>> camera2d{};
    static constexpr std::size_t kOmitted_tracks = 0;
    static constexpr std::size_t kOmitted_clips = 1;
    static constexpr std::size_t kOmitted_markers = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchTimelineInputDocument&) const = default;
};

struct PatchTimelineInput {
    std::optional<std::string> name{};
    std::optional<int64_t> fps{};
    std::optional<int64_t> width{};
    std::optional<int64_t> height{};
    std::optional<int64_t> durationMs{};
    std::optional<PatchTimelineInputDocument> document{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchTimelineInput&) const = default;
};

struct TimelineUpdateInput {
    std::optional<std::string> name{};
    std::optional<int64_t> fps{};
    std::optional<int64_t> width{};
    std::optional<int64_t> height{};
    std::optional<int64_t> durationMs{};
    std::optional<PatchTimelineInputDocument> document{};
    std::string id{};
    std::optional<std::string> baseUpdatedAt{};
    std::optional<std::string> editingInstance{};
    std::optional<int64_t> schemaVersion{};
    std::optional<std::string> mutationId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const TimelineUpdateInput&) const = default;
};

struct TimelineUpdateOutput {
    std::optional<int64_t> workingColorSpaceVersion{};
    std::optional<bool> dropFrame{};
    std::string id{};
    std::string projectId{};
    std::optional<std::string> workflowId{};
    std::string name{};
    double fps{};
    double width{};
    double height{};
    double durationMs{};
    std::vector<TimelineTrack> tracks{};
    std::optional<std::vector<TimelineTrackFolder>> trackFolders{};
    std::vector<TimelineClip> clips{};
    std::vector<TimelineMarker> markers{};
    std::optional<std::vector<TimelineSequenceResponseStoryboardMaterializationsItem>> storyboardMaterializations{};
    std::optional<std::vector<TranscriptLine>> transcript{};
    std::optional<bool> scriptEnabled{};
    std::optional<TimelineTempo> tempo{};
    std::optional<TimelineMasterChannel> master{};
    std::optional<TimelineMusic> music{};
    std::optional<TimelineSetup> setup{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<Nullable<TimelineSource>> source{};
    std::optional<std::vector<MediaTrack>> mediaTracks{};
    std::optional<Nullable<TimelineCamera2d>> camera2d{};
    std::string createdAt{};
    std::string updatedAt{};
    std::optional<int64_t> schemaVersion{};
    std::optional<std::vector<std::string>> stripped{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_fps = 3;
    static constexpr std::size_t kOmitted_width = 4;
    static constexpr std::size_t kOmitted_height = 5;
    static constexpr std::size_t kOmitted_durationMs = 6;
    static constexpr std::size_t kOmitted_tracks = 7;
    static constexpr std::size_t kOmitted_clips = 8;
    static constexpr std::size_t kOmitted_markers = 9;
    static constexpr std::size_t kOmitted_createdAt = 10;
    static constexpr std::size_t kOmitted_updatedAt = 11;
    std::bitset<12> omittedFields_{};

    bool operator==(const TimelineUpdateOutput&) const = default;
};

}  // namespace nodetool::protocol::timeline
