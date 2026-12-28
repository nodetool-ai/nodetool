// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (storyboards)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use storyboards_validators.h for strict Zod-compatible validation before decoding.): 21
//   1. storyboardDocument.screenplay (StoryboardScreenplay, def=object): superRefine#1
//   2. storyboardDocument.screenplay.shots[].graphics (StoryboardShotGraphics, def=object): superRefine#1
//   3. storyboardDocument.screenplay.shots[].keyframe.productionSnapshot (ProductionGenerationSnapshot, def=object): superRefine#1
//   4. storyboardDocument.screenplay.shots[].keyframe.productionSnapshot.playableWindow (ProductionPlayableWindow, def=object): refine#1
//   5. storyboardDocument.screenplay.shots[].keyframe.productionSnapshot.sourceContext ((anon), def=object): refine#1
//   6. storyboardDocument.screenplay.shots[].keyframe.productionResult (ProductionCandidateResult, def=object): superRefine#1
//   7. storyboardDocument.screenplay.shots[].production (Production, def=object): superRefine#1
//   8. storyboardDocument.screenplay.shots[].production.speech_binding (ProductionSpeechBinding, def=object): superRefine#1
//   9. storyboardDocument.screenplay.shots[].production.protected_inputs[] (ProductionProtectedInput, def=object): superRefine#1
//   10. storyboardDocument.screenplay.shots[].production.protected_inputs[].value ((anon), def=string): refine#1
//   11. patchStoryboardInput (PatchStoryboardInput, def=object): refine#1
//   12. patchStoryboardInput.document.screenplay ((anon), def=object): superRefine#1
//   13. patchStoryboardInput.document.screenplay.shots[].graphics ((anon), def=object): superRefine#1
//   14. patchStoryboardInput.document.screenplay.shots[].keyframe.productionSnapshot ((anon), def=object): superRefine#1
//   15. patchStoryboardInput.document.screenplay.shots[].keyframe.productionSnapshot.playableWindow ((anon), def=object): refine#1
//   16. patchStoryboardInput.document.screenplay.shots[].keyframe.productionSnapshot.sourceContext ((anon), def=object): refine#1
//   17. patchStoryboardInput.document.screenplay.shots[].keyframe.productionResult ((anon), def=object): superRefine#1
//   18. patchStoryboardInput.document.screenplay.shots[].production ((anon), def=object): superRefine#1
//   19. patchStoryboardInput.document.screenplay.shots[].production.speech_binding ((anon), def=object): superRefine#1
//   20. patchStoryboardInput.document.screenplay.shots[].production.protected_inputs[] ((anon), def=object): superRefine#1
//   21. storyboardUpdateInput (StoryboardUpdateInput, def=object): refine#1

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

namespace nodetool::protocol::storyboards {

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

struct StoryboardShotCamera;
struct GraphicsFrameAlign;
struct GraphicsFrame;
struct GraphicsTypography;
struct GraphicsLimits;
struct GraphicsShapeStyle;
struct StoryboardShotGraphicsElement;
struct StoryboardShotGraphics;
struct ProductionGenerationSnapshotReferencesItem;
struct ProductionGenerationSnapshotSpeech;
struct ProductionPlayableWindow;
struct ProductionGenerationSnapshotSourceContext;
struct ProductionGenerationSnapshot;
struct ProductionCandidateResultAudioWordsItem;
struct ProductionCandidateResultAudio;
struct ProductionCandidateResult;
struct StoryboardShotKeyframe;
struct ClipComposition;
struct StoryboardShotClipTake;
struct StoryboardShotClipCoversItem;
struct StoryboardShotClip;
struct ClipEditMarkStroke;
struct ClipEditMarkNote;
struct ClipEditModel;
struct ClipEditRun;
struct ClipEdit;
struct TakeNote;
struct ProductionSpeechBindingVoice;
struct ProductionSpeechBinding;
struct ProductionReferenceBinding;
struct ProductionReference;
struct ProductionProtectedInput;
struct Production;
struct StoryboardShot;
struct StoryboardMotionDesignTransitionsItem;
struct StoryboardMotionDesignContinuitiesItem;
struct StoryboardMotionDesign;
struct StoryboardScene;
struct StoryboardAct;
struct StoryboardScreenplay;
struct StoryboardDocumentDirectorModel;
struct StoryboardImportSource;
struct CreativeContextOrigin;
struct CreativeContext;
struct StoryboardBeat;
struct OneTakeDirectionModel;
struct OneTakeDirection;
struct SceneClipDirection;
struct SceneClipClaim;
struct StoryboardDocument;
struct StoryboardResponse;
struct StoryboardListItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemCamera;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemGraphics;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult;
struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframe;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipTake;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemClip;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun;
struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice;
struct PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding;
struct PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem;
struct PatchStoryboardInputDocumentScreenplayShotsItemProduction;
struct PatchStoryboardInputDocumentScreenplayShotsItem;
struct PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem;
struct PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem;
struct PatchStoryboardInputDocumentScreenplayMotionDesign;
struct PatchStoryboardInputDocumentScreenplayScenesItem;
struct PatchStoryboardInputDocumentScreenplayActsItem;
struct PatchStoryboardInputDocumentScreenplay;
struct PatchStoryboardInputDocumentDirectorModel;
struct PatchStoryboardInputDocumentImportSource;
struct PatchStoryboardInputDocumentCreativeContextOrigin;
struct PatchStoryboardInputDocumentCreativeContext;
struct PatchStoryboardInputDocumentBeatsItem;
struct PatchStoryboardInputDocumentOneTakeModel;
struct PatchStoryboardInputDocumentOneTake;
struct PatchStoryboardInputDocumentSceneClipsItem;
struct PatchStoryboardInputDocumentSceneClipClaimsItem;
struct PatchStoryboardInputDocument;
struct PatchStoryboardInput;
struct StoryboardUpdateInput;
struct StoryboardUpdateOutput;

enum class StoryboardShotGraphicsMode {
    None,
    Overlay,
    GraphicsFirst,
    Hybrid,
};
std::string_view toJsonString(StoryboardShotGraphicsMode value) noexcept;
std::optional<StoryboardShotGraphicsMode> fromJsonString_StoryboardShotGraphicsMode(std::string_view value) noexcept;

enum class StoryboardShotGraphicsElementKind {
    Text,
    Asset,
    Shape,
};
std::string_view toJsonString(StoryboardShotGraphicsElementKind value) noexcept;
std::optional<StoryboardShotGraphicsElementKind> fromJsonString_StoryboardShotGraphicsElementKind(std::string_view value) noexcept;

enum class StoryboardShotGraphicsElementRole {
    Headline,
    Subhead,
    Price,
    Badge,
    Cta,
    Logo,
    Product,
    Decorative,
};
std::string_view toJsonString(StoryboardShotGraphicsElementRole value) noexcept;
std::optional<StoryboardShotGraphicsElementRole> fromJsonString_StoryboardShotGraphicsElementRole(std::string_view value) noexcept;

enum class GraphicsFrameFit {
    Contain,
    Cover,
};
std::string_view toJsonString(GraphicsFrameFit value) noexcept;
std::optional<GraphicsFrameFit> fromJsonString_GraphicsFrameFit(std::string_view value) noexcept;

enum class GraphicsFrameAlignX {
    Start,
    Center,
    End,
};
std::string_view toJsonString(GraphicsFrameAlignX value) noexcept;
std::optional<GraphicsFrameAlignX> fromJsonString_GraphicsFrameAlignX(std::string_view value) noexcept;

enum class GraphicsFrameAlignY {
    Start,
    Center,
    End,
};
std::string_view toJsonString(GraphicsFrameAlignY value) noexcept;
std::optional<GraphicsFrameAlignY> fromJsonString_GraphicsFrameAlignY(std::string_view value) noexcept;

enum class GraphicsTypographyAlign {
    Left,
    Center,
    Right,
};
std::string_view toJsonString(GraphicsTypographyAlign value) noexcept;
std::optional<GraphicsTypographyAlign> fromJsonString_GraphicsTypographyAlign(std::string_view value) noexcept;

enum class StoryboardShotGraphicsElementLockItem {
    Position,
    Scale,
    Crop,
};
std::string_view toJsonString(StoryboardShotGraphicsElementLockItem value) noexcept;
std::optional<StoryboardShotGraphicsElementLockItem> fromJsonString_StoryboardShotGraphicsElementLockItem(std::string_view value) noexcept;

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

enum class ProductionCandidateResultAudioWordsItemKind {
    Word,
    Filler,
    Pause,
};
std::string_view toJsonString(ProductionCandidateResultAudioWordsItemKind value) noexcept;
std::optional<ProductionCandidateResultAudioWordsItemKind> fromJsonString_ProductionCandidateResultAudioWordsItemKind(std::string_view value) noexcept;

enum class ProductionCandidateResultAudioWordsItemCue {
    Start,
    Continue,
};
std::string_view toJsonString(ProductionCandidateResultAudioWordsItemCue value) noexcept;
std::optional<ProductionCandidateResultAudioWordsItemCue> fromJsonString_ProductionCandidateResultAudioWordsItemCue(std::string_view value) noexcept;

enum class ClipEditStatus {
    Open,
    Rendering,
    Ready,
    Kept,
    Failed,
};
std::string_view toJsonString(ClipEditStatus value) noexcept;
std::optional<ClipEditStatus> fromJsonString_ClipEditStatus(std::string_view value) noexcept;

enum class ClipEditCreatedBy {
    User,
    Agent,
};
std::string_view toJsonString(ClipEditCreatedBy value) noexcept;
std::optional<ClipEditCreatedBy> fromJsonString_ClipEditCreatedBy(std::string_view value) noexcept;

enum class TakeNoteCreatedBy {
    User,
    Agent,
};
std::string_view toJsonString(TakeNoteCreatedBy value) noexcept;
std::optional<TakeNoteCreatedBy> fromJsonString_TakeNoteCreatedBy(std::string_view value) noexcept;

enum class StoryboardShotDurationSource {
    Audio,
    Manual,
};
std::string_view toJsonString(StoryboardShotDurationSource value) noexcept;
std::optional<StoryboardShotDurationSource> fromJsonString_StoryboardShotDurationSource(std::string_view value) noexcept;

enum class StoryboardShotRenderMode {
    Keyframe,
    Direct,
    Reference,
};
std::string_view toJsonString(StoryboardShotRenderMode value) noexcept;
std::optional<StoryboardShotRenderMode> fromJsonString_StoryboardShotRenderMode(std::string_view value) noexcept;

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

enum class StoryboardSetupStage {
    Idea,
    Beats,
    Genre,
    Review,
    Entities,
    Look,
    Done,
};
std::string_view toJsonString(StoryboardSetupStage value) noexcept;
std::optional<StoryboardSetupStage> fromJsonString_StoryboardSetupStage(std::string_view value) noexcept;

enum class StoryboardImportSourceKind {
    Fdx,
    Text,
};
std::string_view toJsonString(StoryboardImportSourceKind value) noexcept;
std::optional<StoryboardImportSourceKind> fromJsonString_StoryboardImportSourceKind(std::string_view value) noexcept;

enum class CreativeContextOriginDocumentKind {
    Timeline,
    Storyboard,
    Script,
};
std::string_view toJsonString(CreativeContextOriginDocumentKind value) noexcept;
std::optional<CreativeContextOriginDocumentKind> fromJsonString_CreativeContextOriginDocumentKind(std::string_view value) noexcept;

enum class OneTakeDirectionReferenceSource {
    Stills,
    Entities,
};
std::string_view toJsonString(OneTakeDirectionReferenceSource value) noexcept;
std::optional<OneTakeDirectionReferenceSource> fromJsonString_OneTakeDirectionReferenceSource(std::string_view value) noexcept;

struct StoryboardShotCamera {
    std::optional<std::string> framing{};
    std::optional<std::string> lens{};
    std::optional<std::string> angle{};
    std::optional<std::string> movement{};
    std::optional<std::string> equipment{};
    std::optional<std::vector<std::string>> preset_ids{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const StoryboardShotCamera&) const = default;
};

struct GraphicsFrameAlign {
    std::optional<GraphicsFrameAlignX> x{};
    std::optional<GraphicsFrameAlignY> y{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const GraphicsFrameAlign&) const = default;
};

struct GraphicsFrame {
    std::array<double, 4> box{};
    std::optional<GraphicsFrameFit> fit{};
    std::optional<GraphicsFrameAlign> align{};
    std::optional<bool> clip{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_box = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const GraphicsFrame&) const = default;
};

using GraphicsTypographyWeight = std::variant<int64_t, OpaqueJson>;

struct GraphicsTypography {
    std::optional<double> size{};
    std::optional<GraphicsTypographyWeight> weight{};
    std::optional<GraphicsTypographyAlign> align{};
    std::optional<int64_t> maxLines{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const GraphicsTypography&) const = default;
};

struct GraphicsLimits {
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> scale{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const GraphicsLimits&) const = default;
};

struct GraphicsShapeStyle {
    std::optional<std::string> fill{};
    std::optional<std::string> stroke{};
    std::optional<double> strokeWidth{};
    std::optional<double> cornerRadius{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const GraphicsShapeStyle&) const = default;
};

struct StoryboardShotGraphicsElement {
    std::string id{};
    StoryboardShotGraphicsElementKind kind{};
    std::optional<StoryboardShotGraphicsElementRole> role{};
    std::optional<std::string> text{};
    std::optional<std::string> asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> protected_input_id{};
    std::optional<std::string> direction{};
    std::optional<GraphicsFrame> frame{};
    std::optional<GraphicsTypography> typography{};
    std::optional<std::vector<StoryboardShotGraphicsElementLockItem>> lock{};
    std::optional<GraphicsLimits> limits{};
    std::optional<GraphicsShapeStyle> style{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StoryboardShotGraphicsElement&) const = default;
};

struct StoryboardShotGraphics {
    std::optional<StoryboardShotGraphicsMode> mode{};
    std::optional<std::string> direction{};
    std::optional<std::vector<StoryboardShotGraphicsElement>> elements{};
    std::optional<std::vector<std::string>> review_rules{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const StoryboardShotGraphics&) const = default;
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

struct ProductionCandidateResultAudioWordsItem {
    std::string word{};
    double startMs{};
    double endMs{};
    std::optional<ProductionCandidateResultAudioWordsItemKind> kind{};
    std::optional<double> confidence{};
    std::optional<ProductionCandidateResultAudioWordsItemCue> cue{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_word = 0;
    static constexpr std::size_t kOmitted_startMs = 1;
    static constexpr std::size_t kOmitted_endMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ProductionCandidateResultAudioWordsItem&) const = default;
};

struct ProductionCandidateResultAudio {
    std::string assetId{};
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    std::vector<ProductionCandidateResultAudioWordsItem> words{};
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

struct StoryboardShotKeyframe {
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<ProductionGenerationSnapshot> productionSnapshot{};
    std::optional<ProductionCandidateResult> productionResult{};
    std::string type{};
    std::optional<std::string> uri{};
    std::optional<Nullable<std::string>> asset_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StoryboardShotKeyframe&) const = default;
};

struct ClipComposition {
    std::string base_asset_id{};
    std::vector<std::string> edit_ids{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_base_asset_id = 0;
    static constexpr std::size_t kOmitted_edit_ids = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipComposition&) const = default;
};

struct StoryboardShotClipTake {
    std::string id{};
    std::string from_asset_id{};
    std::vector<std::string> note_ids{};
    std::optional<std::string> still_asset_id{};
    std::string direction{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_from_asset_id = 1;
    static constexpr std::size_t kOmitted_note_ids = 2;
    static constexpr std::size_t kOmitted_direction = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const StoryboardShotClipTake&) const = default;
};

struct StoryboardShotClipCoversItem {
    std::string shot_id{};
    double start_seconds{};
    double end_seconds{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_shot_id = 0;
    static constexpr std::size_t kOmitted_start_seconds = 1;
    static constexpr std::size_t kOmitted_end_seconds = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StoryboardShotClipCoversItem&) const = default;
};

struct StoryboardShotClip {
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<ProductionGenerationSnapshot> productionSnapshot{};
    std::optional<ProductionCandidateResult> productionResult{};
    std::string type{};
    std::optional<std::string> uri{};
    std::optional<Nullable<std::string>> asset_id{};
    std::optional<ClipComposition> composed_from{};
    std::optional<StoryboardShotClipTake> take{};
    std::optional<std::vector<StoryboardShotClipCoversItem>> covers{};
    std::optional<bool> waits_for_pick{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StoryboardShotClip&) const = default;
};

struct ClipEditMarkStroke {
    std::string kind{};
    std::vector<std::array<double, 2>> points{};
    std::optional<std::string> text{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_points = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipEditMarkStroke&) const = default;
};

struct ClipEditMarkNote {
    std::string kind{};
    double x{};
    double y{};
    std::string text{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    static constexpr std::size_t kOmitted_text = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ClipEditMarkNote&) const = default;
};

using ClipEditMark = std::variant<ClipEditMarkStroke, ClipEditMarkNote, OpaqueJson>;

struct ClipEditModel {
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_provider = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ClipEditModel&) const = default;
};

struct ClipEditRun {
    std::string request_id{};
    std::string started_at{};
    std::optional<std::string> source_asset_id{};
    std::vector<std::string> source_edit_ids{};
    double slice_seconds{};
    double offset_seconds{};
    double range_seconds{};
    std::optional<std::string> raw_asset_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_request_id = 0;
    static constexpr std::size_t kOmitted_started_at = 1;
    static constexpr std::size_t kOmitted_source_edit_ids = 2;
    static constexpr std::size_t kOmitted_slice_seconds = 3;
    static constexpr std::size_t kOmitted_offset_seconds = 4;
    static constexpr std::size_t kOmitted_range_seconds = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const ClipEditRun&) const = default;
};

struct ClipEdit {
    std::string id{};
    std::string base_asset_id{};
    double start_seconds{};
    double end_seconds{};
    double frame_seconds{};
    std::string comment{};
    std::vector<ClipEditMark> marks{};
    std::optional<std::string> instruction{};
    std::optional<Nullable<std::string>> frame_asset_id{};
    std::optional<bool> send_frame{};
    std::optional<ClipEditModel> model{};
    std::optional<std::string> source_asset_id{};
    std::optional<Nullable<std::string>> result_asset_id{};
    ClipEditStatus status{};
    std::optional<std::string> failure_reason{};
    std::optional<std::vector<std::string>> source_edit_ids{};
    std::optional<ClipEditRun> run{};
    ClipEditCreatedBy created_by{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_base_asset_id = 1;
    static constexpr std::size_t kOmitted_start_seconds = 2;
    static constexpr std::size_t kOmitted_end_seconds = 3;
    static constexpr std::size_t kOmitted_frame_seconds = 4;
    static constexpr std::size_t kOmitted_comment = 5;
    static constexpr std::size_t kOmitted_marks = 6;
    static constexpr std::size_t kOmitted_status = 7;
    static constexpr std::size_t kOmitted_created_by = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const ClipEdit&) const = default;
};

struct TakeNote {
    std::string id{};
    std::string take_asset_id{};
    double seconds{};
    std::string text{};
    std::vector<ClipEditMark> marks{};
    TakeNoteCreatedBy created_by{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_take_asset_id = 1;
    static constexpr std::size_t kOmitted_seconds = 2;
    static constexpr std::size_t kOmitted_text = 3;
    static constexpr std::size_t kOmitted_marks = 4;
    static constexpr std::size_t kOmitted_created_by = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const TakeNote&) const = default;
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

struct StoryboardShot {
    std::string type{};
    std::string id{};
    double index{};
    std::string action{};
    std::optional<std::vector<std::string>> look_preset_ids{};
    std::string status{};
    std::optional<std::string> failure_reason{};
    std::optional<std::string> slug{};
    std::optional<std::string> motion{};
    std::optional<std::string> end_state{};
    std::optional<std::string> sound{};
    std::optional<Nullable<StoryboardShotCamera>> camera{};
    std::optional<StoryboardShotGraphics> graphics{};
    std::optional<double> duration_seconds{};
    std::optional<Nullable<StoryboardShotKeyframe>> keyframe{};
    std::optional<Nullable<StoryboardShotClip>> clip{};
    std::optional<std::vector<StoryboardShotKeyframe>> keyframe_versions{};
    std::optional<std::vector<StoryboardShotClip>> clip_versions{};
    std::optional<std::vector<ClipEdit>> clip_edits{};
    std::optional<std::vector<TakeNote>> take_notes{};
    std::optional<ClipEditModel> still_model{};
    std::optional<ClipEditModel> clip_model{};
    std::optional<std::vector<std::string>> script_line_ids{};
    std::optional<std::string> script_text_snapshot{};
    std::optional<StoryboardShotDurationSource> duration_source{};
    std::optional<StoryboardShotRenderMode> render_mode{};
    std::optional<std::string> scene_id{};
    std::optional<Production> production{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_index = 2;
    static constexpr std::size_t kOmitted_action = 3;
    static constexpr std::size_t kOmitted_status = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const StoryboardShot&) const = default;
};

struct StoryboardMotionDesignTransitionsItem {
    std::string from_shot_id{};
    std::string to_shot_id{};
    std::optional<std::string> direction{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_from_shot_id = 0;
    static constexpr std::size_t kOmitted_to_shot_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const StoryboardMotionDesignTransitionsItem&) const = default;
};

struct StoryboardMotionDesignContinuitiesItem {
    std::string id{};
    std::vector<std::string> shot_ids{};
    std::string direction{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_shot_ids = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StoryboardMotionDesignContinuitiesItem&) const = default;
};

struct StoryboardMotionDesign {
    std::optional<std::string> direction{};
    std::optional<std::vector<StoryboardMotionDesignTransitionsItem>> transitions{};
    std::optional<std::vector<StoryboardMotionDesignContinuitiesItem>> continuities{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const StoryboardMotionDesign&) const = default;
};

struct StoryboardScene {
    std::string type{};
    std::string id{};
    std::string slugline{};
    std::optional<std::string> lighting{};
    std::optional<std::string> act_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_slugline = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StoryboardScene&) const = default;
};

struct StoryboardAct {
    std::string type{};
    std::string id{};
    std::string title{};
    std::optional<std::string> objective{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_title = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StoryboardAct&) const = default;
};

struct StoryboardScreenplay {
    std::string type{};
    std::string id{};
    std::string title{};
    std::vector<StoryboardShot> shots{};
    std::optional<Nullable<std::string>> script_id{};
    std::optional<std::string> genre{};
    std::optional<StoryboardMotionDesign> motion_design{};
    std::optional<std::vector<StoryboardScene>> scenes{};
    std::optional<std::vector<StoryboardAct>> acts{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_title = 2;
    static constexpr std::size_t kOmitted_shots = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const StoryboardScreenplay&) const = default;
};

struct StoryboardDocumentDirectorModel {
    std::string type{};
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_provider = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StoryboardDocumentDirectorModel&) const = default;
};

struct StoryboardImportSource {
    StoryboardImportSourceKind kind{};
    std::string fileName{};
    std::string importedAt{};
    bool preserveWords{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_fileName = 1;
    static constexpr std::size_t kOmitted_importedAt = 2;
    static constexpr std::size_t kOmitted_preserveWords = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const StoryboardImportSource&) const = default;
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

struct StoryboardBeat {
    std::string id{};
    std::string label{};
    std::string line{};
    std::optional<double> duration_seconds{};
    std::optional<std::vector<std::string>> entity_ids{};
    std::optional<Nullable<std::string>> shot_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_label = 1;
    static constexpr std::size_t kOmitted_line = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const StoryboardBeat&) const = default;
};

struct OneTakeDirectionModel {
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_provider = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const OneTakeDirectionModel&) const = default;
};

struct OneTakeDirection {
    std::string prompt = std::string("");
    std::optional<Nullable<double>> duration_seconds{};
    std::optional<Nullable<std::string>> aspect_ratio{};
    std::optional<Nullable<std::string>> resolution{};
    std::optional<Nullable<OneTakeDirectionModel>> model{};
    std::optional<Nullable<OneTakeDirectionReferenceSource>> reference_source{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_prompt = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const OneTakeDirection&) const = default;
};

struct SceneClipDirection {
    std::string prompt = std::string("");
    std::optional<Nullable<double>> duration_seconds{};
    std::optional<Nullable<std::string>> aspect_ratio{};
    std::optional<Nullable<std::string>> resolution{};
    std::optional<Nullable<OneTakeDirectionModel>> model{};
    std::optional<Nullable<OneTakeDirectionReferenceSource>> reference_source{};
    std::string id{};
    std::vector<std::string> shot_ids{};
    std::optional<Nullable<std::vector<std::string>>> reference_shot_ids{};
    std::optional<Nullable<std::vector<std::string>>> reference_entity_ids{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_prompt = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_shot_ids = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const SceneClipDirection&) const = default;
};

struct SceneClipClaim {
    std::string claim_id{};
    std::string owner_shot_id{};
    std::vector<std::string> shot_ids{};
    double claimed_at{};
    double lease_until{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_claim_id = 0;
    static constexpr std::size_t kOmitted_owner_shot_id = 1;
    static constexpr std::size_t kOmitted_shot_ids = 2;
    static constexpr std::size_t kOmitted_claimed_at = 3;
    static constexpr std::size_t kOmitted_lease_until = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const SceneClipClaim&) const = default;
};

struct StoryboardDocument {
    std::optional<StoryboardScreenplay> screenplay{};
    std::vector<StoryboardShot> shots{};
    std::string brief{};
    std::string style{};
    std::vector<std::string> entityIds = {};
    std::optional<std::vector<std::string>> look_preset_ids{};
    std::string aspectRatio{};
    StoryboardSetupStage setupStage = StoryboardSetupStage::Done;
    std::string genre = std::string("");
    std::optional<StoryboardDocumentDirectorModel> directorModel{};
    std::optional<StoryboardDocumentDirectorModel> imageModel{};
    std::optional<StoryboardDocumentDirectorModel> videoModel{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<Nullable<std::string>> recastKey{};
    std::optional<Nullable<StoryboardImportSource>> importSource{};
    std::optional<double> setupShotCount{};
    std::optional<Nullable<std::string>> setupDirectedFrom{};
    std::optional<CreativeContext> creative_context{};
    std::optional<std::vector<StoryboardBeat>> beats{};
    std::optional<OneTakeDirection> one_take{};
    std::optional<std::vector<SceneClipDirection>> scene_clips{};
    std::optional<std::vector<SceneClipClaim>> scene_clip_claims{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_screenplay = 0;
    static constexpr std::size_t kOmitted_shots = 1;
    static constexpr std::size_t kOmitted_brief = 2;
    static constexpr std::size_t kOmitted_style = 3;
    static constexpr std::size_t kOmitted_entityIds = 4;
    static constexpr std::size_t kOmitted_aspectRatio = 5;
    static constexpr std::size_t kOmitted_setupStage = 6;
    static constexpr std::size_t kOmitted_genre = 7;
    static constexpr std::size_t kOmitted_directorModel = 8;
    static constexpr std::size_t kOmitted_imageModel = 9;
    static constexpr std::size_t kOmitted_videoModel = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const StoryboardDocument&) const = default;
};

struct StoryboardResponse {
    std::string id{};
    std::string projectId{};
    std::string name{};
    StoryboardDocument document{};
    std::optional<std::string> timelineId{};
    std::string createdAt{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_document = 3;
    static constexpr std::size_t kOmitted_createdAt = 4;
    static constexpr std::size_t kOmitted_updatedAt = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const StoryboardResponse&) const = default;
};

struct StoryboardListItem {
    std::string id{};
    std::string projectId{};
    std::string name{};
    double shotCount{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_shotCount = 3;
    static constexpr std::size_t kOmitted_updatedAt = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const StoryboardListItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemCamera {
    std::optional<std::string> framing{};
    std::optional<std::string> lens{};
    std::optional<std::string> angle{};
    std::optional<std::string> movement{};
    std::optional<std::string> equipment{};
    std::optional<std::vector<std::string>> preset_ids{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemCamera&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign {
    std::optional<GraphicsFrameAlignX> x{};
    std::optional<GraphicsFrameAlignY> y{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame {
    std::array<double, 4> box{};
    std::optional<GraphicsFrameFit> fit{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign> align{};
    std::optional<bool> clip{};
    static constexpr std::size_t kOmitted_box = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame&) const = default;
};

using PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight = std::variant<int64_t, OpaqueJson>;

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography {
    std::optional<double> size{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight> weight{};
    std::optional<GraphicsTypographyAlign> align{};
    std::optional<int64_t> maxLines{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits {
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> scale{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle {
    std::optional<std::string> fill{};
    std::optional<std::string> stroke{};
    std::optional<double> strokeWidth{};
    std::optional<double> cornerRadius{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem {
    std::string id{};
    StoryboardShotGraphicsElementKind kind{};
    std::optional<StoryboardShotGraphicsElementRole> role{};
    std::optional<std::string> text{};
    std::optional<std::string> asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> protected_input_id{};
    std::optional<std::string> direction{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame> frame{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography> typography{};
    std::optional<std::vector<StoryboardShotGraphicsElementLockItem>> lock{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits> limits{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle> style{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemGraphics {
    std::optional<StoryboardShotGraphicsMode> mode{};
    std::optional<std::string> direction{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem>> elements{};
    std::optional<std::vector<std::string>> review_rules{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemGraphics&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem {
    ProductionReferenceKind kind{};
    std::string assetId{};
    std::optional<std::string> entityId{};
    std::string descriptor{};
    std::optional<std::string> revision{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_descriptor = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech {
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

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow {
    double startMs{};
    double endMs{};
    static constexpr std::size_t kOmitted_startMs = 0;
    static constexpr std::size_t kOmitted_endMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext {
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

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot {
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
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem>> references{};
    std::optional<std::vector<std::string>> requiredCapabilities{};
    std::optional<std::string> executionRoute{};
    std::optional<std::string> prompt{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech> speech{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::map<std::string, OpaqueJson>> parameters{};
    std::optional<std::string> outputFormat{};
    std::optional<int64_t> requestedDurationMs{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow> playableWindow{};
    std::optional<std::string> parentTakeId{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext> sourceContext{};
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

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem {
    std::string word{};
    double startMs{};
    double endMs{};
    std::optional<ProductionCandidateResultAudioWordsItemKind> kind{};
    std::optional<double> confidence{};
    std::optional<ProductionCandidateResultAudioWordsItemCue> cue{};
    static constexpr std::size_t kOmitted_word = 0;
    static constexpr std::size_t kOmitted_startMs = 1;
    static constexpr std::size_t kOmitted_endMs = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio {
    std::string assetId{};
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    std::vector<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem> words{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_playback = 2;
    static constexpr std::size_t kOmitted_words = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult {
    double sourceDurationMs{};
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow playableWindow{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio> audio{};
    static constexpr std::size_t kOmitted_sourceDurationMs = 0;
    static constexpr std::size_t kOmitted_playableWindow = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemKeyframe {
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot> productionSnapshot{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult> productionResult{};
    std::string type{};
    std::optional<std::string> uri{};
    std::optional<Nullable<std::string>> asset_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframe&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom {
    std::string base_asset_id{};
    std::vector<std::string> edit_ids{};
    static constexpr std::size_t kOmitted_base_asset_id = 0;
    static constexpr std::size_t kOmitted_edit_ids = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipTake {
    std::string id{};
    std::string from_asset_id{};
    std::vector<std::string> note_ids{};
    std::optional<std::string> still_asset_id{};
    std::string direction{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_from_asset_id = 1;
    static constexpr std::size_t kOmitted_note_ids = 2;
    static constexpr std::size_t kOmitted_direction = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipTake&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem {
    std::string shot_id{};
    double start_seconds{};
    double end_seconds{};
    static constexpr std::size_t kOmitted_shot_id = 0;
    static constexpr std::size_t kOmitted_start_seconds = 1;
    static constexpr std::size_t kOmitted_end_seconds = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClip {
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot> productionSnapshot{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult> productionResult{};
    std::string type{};
    std::optional<std::string> uri{};
    std::optional<Nullable<std::string>> asset_id{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom> composed_from{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemClipTake> take{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem>> covers{};
    std::optional<bool> waits_for_pick{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClip&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke {
    std::string kind{};
    std::vector<std::array<double, 2>> points{};
    std::optional<std::string> text{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_points = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote {
    std::string kind{};
    double x{};
    double y{};
    std::string text{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_x = 1;
    static constexpr std::size_t kOmitted_y = 2;
    static constexpr std::size_t kOmitted_text = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote&) const = default;
};

using PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem = std::variant<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke, PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote, OpaqueJson>;

struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel {
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_provider = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun {
    std::string request_id{};
    std::string started_at{};
    std::optional<std::string> source_asset_id{};
    std::vector<std::string> source_edit_ids{};
    double slice_seconds{};
    double offset_seconds{};
    double range_seconds{};
    std::optional<std::string> raw_asset_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_request_id = 0;
    static constexpr std::size_t kOmitted_started_at = 1;
    static constexpr std::size_t kOmitted_source_edit_ids = 2;
    static constexpr std::size_t kOmitted_slice_seconds = 3;
    static constexpr std::size_t kOmitted_offset_seconds = 4;
    static constexpr std::size_t kOmitted_range_seconds = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem {
    std::string id{};
    std::string base_asset_id{};
    double start_seconds{};
    double end_seconds{};
    double frame_seconds{};
    std::string comment{};
    std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem> marks{};
    std::optional<std::string> instruction{};
    std::optional<Nullable<std::string>> frame_asset_id{};
    std::optional<bool> send_frame{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel> model{};
    std::optional<std::string> source_asset_id{};
    std::optional<Nullable<std::string>> result_asset_id{};
    ClipEditStatus status{};
    std::optional<std::string> failure_reason{};
    std::optional<std::vector<std::string>> source_edit_ids{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun> run{};
    ClipEditCreatedBy created_by{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_base_asset_id = 1;
    static constexpr std::size_t kOmitted_start_seconds = 2;
    static constexpr std::size_t kOmitted_end_seconds = 3;
    static constexpr std::size_t kOmitted_frame_seconds = 4;
    static constexpr std::size_t kOmitted_comment = 5;
    static constexpr std::size_t kOmitted_marks = 6;
    static constexpr std::size_t kOmitted_status = 7;
    static constexpr std::size_t kOmitted_created_by = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem {
    std::string id{};
    std::string take_asset_id{};
    double seconds{};
    std::string text{};
    std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem> marks{};
    TakeNoteCreatedBy created_by{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_take_asset_id = 1;
    static constexpr std::size_t kOmitted_seconds = 2;
    static constexpr std::size_t kOmitted_text = 3;
    static constexpr std::size_t kOmitted_marks = 4;
    static constexpr std::size_t kOmitted_created_by = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding {
    std::optional<std::string> script_line_id{};
    std::optional<std::string> speaker_id{};
    std::optional<std::string> text{};
    std::optional<std::string> direction{};
    std::optional<std::string> audio_asset_id{};
    std::optional<std::string> voice_id{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice> voice{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem {
    ProductionReferenceKind kind{};
    std::string asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> label{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_asset_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem {
    std::string uri{};
    std::optional<std::string> name{};
    std::optional<std::string> revision{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_uri = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem {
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

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItemProduction {
    int64_t schema_version = 1;
    std::optional<ProductionEditorialPurpose> editorial_purpose{};
    std::optional<ProductionVisualTreatment> visual_treatment{};
    ProductionSpeechMode speech_mode = ProductionSpeechMode::None;
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding> speech_binding{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem>> reference_bindings{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem>> references{};
    std::optional<ProductionMediaStrategy> media_strategy{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem>> protected_inputs{};
    std::optional<int64_t> duration_ms{};
    std::optional<int64_t> speech_duration_ms{};
    std::optional<std::string> local_direction{};
    int64_t requested_take_count = 1;
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    static constexpr std::size_t kOmitted_speech_mode = 1;
    static constexpr std::size_t kOmitted_requested_take_count = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItemProduction&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayShotsItem {
    std::string type{};
    std::string id{};
    double index{};
    std::string action{};
    std::optional<std::vector<std::string>> look_preset_ids{};
    std::string status{};
    std::optional<std::string> failure_reason{};
    std::optional<std::string> slug{};
    std::optional<std::string> motion{};
    std::optional<std::string> end_state{};
    std::optional<std::string> sound{};
    std::optional<Nullable<PatchStoryboardInputDocumentScreenplayShotsItemCamera>> camera{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemGraphics> graphics{};
    std::optional<double> duration_seconds{};
    std::optional<Nullable<PatchStoryboardInputDocumentScreenplayShotsItemKeyframe>> keyframe{};
    std::optional<Nullable<PatchStoryboardInputDocumentScreenplayShotsItemClip>> clip{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemKeyframe>> keyframe_versions{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClip>> clip_versions{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem>> clip_edits{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem>> take_notes{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel> still_model{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel> clip_model{};
    std::optional<std::vector<std::string>> script_line_ids{};
    std::optional<std::string> script_text_snapshot{};
    std::optional<StoryboardShotDurationSource> duration_source{};
    std::optional<StoryboardShotRenderMode> render_mode{};
    std::optional<std::string> scene_id{};
    std::optional<PatchStoryboardInputDocumentScreenplayShotsItemProduction> production{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_index = 2;
    static constexpr std::size_t kOmitted_action = 3;
    static constexpr std::size_t kOmitted_status = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayShotsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem {
    std::string from_shot_id{};
    std::string to_shot_id{};
    std::optional<std::string> direction{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_from_shot_id = 0;
    static constexpr std::size_t kOmitted_to_shot_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem {
    std::string id{};
    std::vector<std::string> shot_ids{};
    std::string direction{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_shot_ids = 1;
    static constexpr std::size_t kOmitted_direction = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayMotionDesign {
    std::optional<std::string> direction{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem>> transitions{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem>> continuities{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayMotionDesign&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayScenesItem {
    std::string type{};
    std::string id{};
    std::string slugline{};
    std::optional<std::string> lighting{};
    std::optional<std::string> act_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_slugline = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayScenesItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplayActsItem {
    std::string type{};
    std::string id{};
    std::string title{};
    std::optional<std::string> objective{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_title = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplayActsItem&) const = default;
};

struct PatchStoryboardInputDocumentScreenplay {
    std::string type{};
    std::string id{};
    std::string title{};
    std::vector<PatchStoryboardInputDocumentScreenplayShotsItem> shots{};
    std::optional<Nullable<std::string>> script_id{};
    std::optional<std::string> genre{};
    std::optional<PatchStoryboardInputDocumentScreenplayMotionDesign> motion_design{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayScenesItem>> scenes{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayActsItem>> acts{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_title = 2;
    static constexpr std::size_t kOmitted_shots = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentScreenplay&) const = default;
};

struct PatchStoryboardInputDocumentDirectorModel {
    std::string type{};
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_provider = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentDirectorModel&) const = default;
};

struct PatchStoryboardInputDocumentImportSource {
    StoryboardImportSourceKind kind{};
    std::string fileName{};
    std::string importedAt{};
    bool preserveWords{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_fileName = 1;
    static constexpr std::size_t kOmitted_importedAt = 2;
    static constexpr std::size_t kOmitted_preserveWords = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentImportSource&) const = default;
};

struct PatchStoryboardInputDocumentCreativeContextOrigin {
    std::string document_id{};
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<std::string> authoring_fingerprint{};
    static constexpr std::size_t kOmitted_document_id = 0;
    static constexpr std::size_t kOmitted_document_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentCreativeContextOrigin&) const = default;
};

struct PatchStoryboardInputDocumentCreativeContext {
    int64_t schema_version = 1;
    std::optional<std::string> product_name{};
    std::optional<std::string> product_description{};
    std::optional<std::string> audience{};
    std::optional<std::string> objective{};
    std::optional<std::string> tone{};
    std::optional<std::vector<std::string>> approved_claims{};
    std::optional<std::vector<std::string>> prohibited_claims{};
    std::optional<std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem>> reference_bindings{};
    std::optional<PatchStoryboardInputDocumentCreativeContextOrigin> origin{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentCreativeContext&) const = default;
};

struct PatchStoryboardInputDocumentBeatsItem {
    std::string id{};
    std::string label{};
    std::string line{};
    std::optional<double> duration_seconds{};
    std::optional<std::vector<std::string>> entity_ids{};
    std::optional<Nullable<std::string>> shot_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_label = 1;
    static constexpr std::size_t kOmitted_line = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentBeatsItem&) const = default;
};

struct PatchStoryboardInputDocumentOneTakeModel {
    std::string id{};
    std::string provider{};
    std::optional<std::string> name{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_provider = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentOneTakeModel&) const = default;
};

struct PatchStoryboardInputDocumentOneTake {
    std::string prompt = std::string("");
    std::optional<Nullable<double>> duration_seconds{};
    std::optional<Nullable<std::string>> aspect_ratio{};
    std::optional<Nullable<std::string>> resolution{};
    std::optional<Nullable<PatchStoryboardInputDocumentOneTakeModel>> model{};
    std::optional<Nullable<OneTakeDirectionReferenceSource>> reference_source{};
    static constexpr std::size_t kOmitted_prompt = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentOneTake&) const = default;
};

struct PatchStoryboardInputDocumentSceneClipsItem {
    std::string prompt = std::string("");
    std::optional<Nullable<double>> duration_seconds{};
    std::optional<Nullable<std::string>> aspect_ratio{};
    std::optional<Nullable<std::string>> resolution{};
    std::optional<Nullable<PatchStoryboardInputDocumentOneTakeModel>> model{};
    std::optional<Nullable<OneTakeDirectionReferenceSource>> reference_source{};
    std::string id{};
    std::vector<std::string> shot_ids{};
    std::optional<Nullable<std::vector<std::string>>> reference_shot_ids{};
    std::optional<Nullable<std::vector<std::string>>> reference_entity_ids{};
    static constexpr std::size_t kOmitted_prompt = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_shot_ids = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentSceneClipsItem&) const = default;
};

struct PatchStoryboardInputDocumentSceneClipClaimsItem {
    std::string claim_id{};
    std::string owner_shot_id{};
    std::vector<std::string> shot_ids{};
    double claimed_at{};
    double lease_until{};
    static constexpr std::size_t kOmitted_claim_id = 0;
    static constexpr std::size_t kOmitted_owner_shot_id = 1;
    static constexpr std::size_t kOmitted_shot_ids = 2;
    static constexpr std::size_t kOmitted_claimed_at = 3;
    static constexpr std::size_t kOmitted_lease_until = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocumentSceneClipClaimsItem&) const = default;
};

struct PatchStoryboardInputDocument {
    std::optional<PatchStoryboardInputDocumentScreenplay> screenplay{};
    std::vector<PatchStoryboardInputDocumentScreenplayShotsItem> shots{};
    std::string brief{};
    std::string style{};
    std::vector<std::string> entityIds = {};
    std::optional<std::vector<std::string>> look_preset_ids{};
    std::string aspectRatio{};
    StoryboardSetupStage setupStage = StoryboardSetupStage::Done;
    std::string genre = std::string("");
    std::optional<PatchStoryboardInputDocumentDirectorModel> directorModel{};
    std::optional<PatchStoryboardInputDocumentDirectorModel> imageModel{};
    std::optional<PatchStoryboardInputDocumentDirectorModel> videoModel{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<Nullable<std::string>> recastKey{};
    std::optional<Nullable<PatchStoryboardInputDocumentImportSource>> importSource{};
    std::optional<double> setupShotCount{};
    std::optional<Nullable<std::string>> setupDirectedFrom{};
    std::optional<PatchStoryboardInputDocumentCreativeContext> creative_context{};
    std::optional<std::vector<PatchStoryboardInputDocumentBeatsItem>> beats{};
    std::optional<PatchStoryboardInputDocumentOneTake> one_take{};
    std::optional<std::vector<PatchStoryboardInputDocumentSceneClipsItem>> scene_clips{};
    std::optional<std::vector<PatchStoryboardInputDocumentSceneClipClaimsItem>> scene_clip_claims{};
    static constexpr std::size_t kOmitted_screenplay = 0;
    static constexpr std::size_t kOmitted_shots = 1;
    static constexpr std::size_t kOmitted_brief = 2;
    static constexpr std::size_t kOmitted_style = 3;
    static constexpr std::size_t kOmitted_entityIds = 4;
    static constexpr std::size_t kOmitted_aspectRatio = 5;
    static constexpr std::size_t kOmitted_setupStage = 6;
    static constexpr std::size_t kOmitted_genre = 7;
    static constexpr std::size_t kOmitted_directorModel = 8;
    static constexpr std::size_t kOmitted_imageModel = 9;
    static constexpr std::size_t kOmitted_videoModel = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const PatchStoryboardInputDocument&) const = default;
};

struct PatchStoryboardInput {
    std::optional<std::string> name{};
    std::optional<PatchStoryboardInputDocument> document{};
    std::optional<Nullable<std::string>> timelineId{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchStoryboardInput&) const = default;
};

struct StoryboardUpdateInput {
    std::optional<std::string> name{};
    std::optional<PatchStoryboardInputDocument> document{};
    std::optional<Nullable<std::string>> timelineId{};
    std::string id{};
    std::optional<std::string> baseUpdatedAt{};
    std::optional<std::string> editingInstance{};
    std::optional<std::string> mutationId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const StoryboardUpdateInput&) const = default;
};

struct StoryboardUpdateOutput {
    std::string id{};
    std::string projectId{};
    std::string name{};
    StoryboardDocument document{};
    std::optional<std::string> timelineId{};
    std::string createdAt{};
    std::string updatedAt{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_document = 3;
    static constexpr std::size_t kOmitted_createdAt = 4;
    static constexpr std::size_t kOmitted_updatedAt = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const StoryboardUpdateOutput&) const = default;
};

}  // namespace nodetool::protocol::storyboards
