// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (scripts)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use scripts_validators.h for strict Zod-compatible validation before decoding.): 10
//   1. scriptDocument.sections[].lines[].takes[].productionSnapshot (ProductionGenerationSnapshot, def=object): superRefine#1
//   2. scriptDocument.sections[].lines[].takes[].productionSnapshot.playableWindow (ProductionPlayableWindow, def=object): refine#1
//   3. scriptDocument.sections[].lines[].takes[].productionSnapshot.sourceContext ((anon), def=object): refine#1
//   4. scriptDocument.sections[].lines[].takes[].productionResult (ProductionCandidateResult, def=object): superRefine#1
//   5. patchScriptInput (PatchScriptInput, def=object): refine#1
//   6. patchScriptInput.document.sections[].lines[].takes[].productionSnapshot ((anon), def=object): superRefine#1
//   7. patchScriptInput.document.sections[].lines[].takes[].productionSnapshot.playableWindow ((anon), def=object): refine#1
//   8. patchScriptInput.document.sections[].lines[].takes[].productionSnapshot.sourceContext ((anon), def=object): refine#1
//   9. patchScriptInput.document.sections[].lines[].takes[].productionResult ((anon), def=object): superRefine#1
//   10. scriptUpdateInput (ScriptUpdateInput, def=object): refine#1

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

namespace nodetool::protocol::scripts {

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

struct VoiceBinding;
struct Speaker;
struct ProductionGenerationSnapshotReferencesItem;
struct ProductionGenerationSnapshotSpeech;
struct ProductionPlayableWindow;
struct ProductionGenerationSnapshotSourceContext;
struct ProductionGenerationSnapshot;
struct ProductionCandidateResultAudioWordsItem;
struct ProductionCandidateResultAudio;
struct ProductionCandidateResult;
struct Take;
struct ScriptLine;
struct ScriptSection;
struct ScriptWriterModel;
struct ProductionReferenceBinding;
struct CreativeContextOrigin;
struct CreativeContext;
struct ScriptSetup;
struct ScriptDocument;
struct ScriptResponse;
struct ScriptListItem;
struct PatchScriptInputDocumentCastItemVoice;
struct PatchScriptInputDocumentCastItem;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult;
struct PatchScriptInputDocumentSectionsItemLinesItemTakesItem;
struct PatchScriptInputDocumentSectionsItemLinesItem;
struct PatchScriptInputDocumentSectionsItem;
struct PatchScriptInputDocumentSetupWriterModel;
struct PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem;
struct PatchScriptInputDocumentSetupCreativeContextOrigin;
struct PatchScriptInputDocumentSetupCreativeContext;
struct PatchScriptInputDocumentSetup;
struct PatchScriptInputDocument;
struct PatchScriptInput;
struct ScriptUpdateInput;
struct ScriptUpdateOutput;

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

enum class ScriptSetupStage {
    Idea,
    Format,
    Review,
    Voices,
    Done,
};
std::string_view toJsonString(ScriptSetupStage value) noexcept;
std::optional<ScriptSetupStage> fromJsonString_ScriptSetupStage(std::string_view value) noexcept;

enum class ScriptPace {
    Slow,
    Normal,
    Fast,
};
std::string_view toJsonString(ScriptPace value) noexcept;
std::optional<ScriptPace> fromJsonString_ScriptPace(std::string_view value) noexcept;

enum class CreativeContextOriginDocumentKind {
    Timeline,
    Storyboard,
    Script,
};
std::string_view toJsonString(CreativeContextOriginDocumentKind value) noexcept;
std::optional<CreativeContextOriginDocumentKind> fromJsonString_CreativeContextOriginDocumentKind(std::string_view value) noexcept;

struct VoiceBinding {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const VoiceBinding&) const = default;
};

struct Speaker {
    std::string id{};
    std::string name{};
    std::optional<std::string> color{};
    std::optional<Nullable<VoiceBinding>> voice{};
    std::optional<Nullable<std::string>> entityId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const Speaker&) const = default;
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

struct Take {
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<ProductionGenerationSnapshot> productionSnapshot{};
    std::optional<ProductionCandidateResult> productionResult{};
    std::string id{};
    std::string assetId{};
    double durationMs{};
    std::vector<ProductionCandidateResultAudioWordsItem> words = {};
    std::string textSnapshot{};
    std::optional<VoiceBinding> voiceSnapshot{};
    std::optional<std::string> directionSnapshot{};
    std::optional<Nullable<double>> speedSnapshot{};
    std::string createdAt{};
    std::optional<bool> favorite{};
    std::optional<double> costCredits{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_durationMs = 2;
    static constexpr std::size_t kOmitted_words = 3;
    static constexpr std::size_t kOmitted_textSnapshot = 4;
    static constexpr std::size_t kOmitted_voiceSnapshot = 5;
    static constexpr std::size_t kOmitted_createdAt = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const Take&) const = default;
};

struct ScriptLine {
    std::string id{};
    std::optional<Nullable<std::string>> speakerId{};
    std::string text = std::string("");
    std::optional<std::string> direction{};
    std::optional<double> pauseAfterMs{};
    std::optional<double> targetDurationMs{};
    std::optional<Nullable<VoiceBinding>> voiceOverride{};
    std::vector<Take> takes = {};
    std::optional<Nullable<std::string>> currentTakeId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_text = 1;
    static constexpr std::size_t kOmitted_takes = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const ScriptLine&) const = default;
};

struct ScriptSection {
    std::string id{};
    std::optional<std::string> title{};
    std::vector<ScriptLine> lines = {};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_lines = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ScriptSection&) const = default;
};

struct ScriptWriterModel {
    std::string provider{};
    std::string id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ScriptWriterModel&) const = default;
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

struct ScriptSetup {
    ScriptSetupStage stage{};
    std::string brief = std::string("");
    std::optional<std::string> format{};
    std::optional<double> length_seconds{};
    std::optional<ScriptPace> pace{};
    std::optional<std::string> language{};
    std::optional<ScriptWriterModel> writer_model{};
    std::optional<CreativeContext> creative_context{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_stage = 0;
    static constexpr std::size_t kOmitted_brief = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ScriptSetup&) const = default;
};

struct ScriptDocument {
    std::vector<Speaker> cast = {};
    std::vector<ScriptSection> sections = {};
    std::optional<ScriptSetup> setup{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<CreativeContext> creative_context{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_cast = 0;
    static constexpr std::size_t kOmitted_sections = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ScriptDocument&) const = default;
};

struct ScriptResponse {
    std::string id{};
    std::string projectId{};
    std::string name{};
    ScriptDocument document{};
    std::optional<std::string> timelineId{};
    std::optional<std::string> storyboardId{};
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

    bool operator==(const ScriptResponse&) const = default;
};

struct ScriptListItem {
    std::string id{};
    std::string projectId{};
    std::string name{};
    double lineCount{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_lineCount = 3;
    static constexpr std::size_t kOmitted_updatedAt = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ScriptListItem&) const = default;
};

struct PatchScriptInputDocumentCastItemVoice {
    std::string provider{};
    std::string model{};
    std::string voice{};
    std::optional<std::map<std::string, OpaqueJson>> settings{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_model = 1;
    static constexpr std::size_t kOmitted_voice = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentCastItemVoice&) const = default;
};

struct PatchScriptInputDocumentCastItem {
    std::string id{};
    std::string name{};
    std::optional<std::string> color{};
    std::optional<Nullable<PatchScriptInputDocumentCastItemVoice>> voice{};
    std::optional<Nullable<std::string>> entityId{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentCastItem&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem {
    ProductionReferenceKind kind{};
    std::string assetId{};
    std::optional<std::string> entityId{};
    std::string descriptor{};
    std::optional<std::string> revision{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_descriptor = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech {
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

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow {
    double startMs{};
    double endMs{};
    static constexpr std::size_t kOmitted_startMs = 0;
    static constexpr std::size_t kOmitted_endMs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext {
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

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot {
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
    std::optional<std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem>> references{};
    std::optional<std::vector<std::string>> requiredCapabilities{};
    std::optional<std::string> executionRoute{};
    std::optional<std::string> prompt{};
    std::optional<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech> speech{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<std::map<std::string, OpaqueJson>> parameters{};
    std::optional<std::string> outputFormat{};
    std::optional<int64_t> requestedDurationMs{};
    std::optional<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow> playableWindow{};
    std::optional<std::string> parentTakeId{};
    std::optional<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext> sourceContext{};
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

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem {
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

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio {
    std::string assetId{};
    double durationMs{};
    ProductionCandidateResultAudioPlayback playback{};
    std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem> words{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_durationMs = 1;
    static constexpr std::size_t kOmitted_playback = 2;
    static constexpr std::size_t kOmitted_words = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult {
    double sourceDurationMs{};
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow playableWindow{};
    std::optional<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio> audio{};
    static constexpr std::size_t kOmitted_sourceDurationMs = 0;
    static constexpr std::size_t kOmitted_playableWindow = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItemTakesItem {
    std::optional<std::string> candidateId{};
    std::optional<std::string> batchId{};
    std::optional<std::string> requestId{};
    std::optional<std::string> variationId{};
    std::optional<int64_t> variationIndex{};
    std::optional<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot> productionSnapshot{};
    std::optional<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult> productionResult{};
    std::string id{};
    std::string assetId{};
    double durationMs{};
    std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem> words = {};
    std::string textSnapshot{};
    std::optional<PatchScriptInputDocumentCastItemVoice> voiceSnapshot{};
    std::optional<std::string> directionSnapshot{};
    std::optional<Nullable<double>> speedSnapshot{};
    std::string createdAt{};
    std::optional<bool> favorite{};
    std::optional<double> costCredits{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_durationMs = 2;
    static constexpr std::size_t kOmitted_words = 3;
    static constexpr std::size_t kOmitted_textSnapshot = 4;
    static constexpr std::size_t kOmitted_voiceSnapshot = 5;
    static constexpr std::size_t kOmitted_createdAt = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItemTakesItem&) const = default;
};

struct PatchScriptInputDocumentSectionsItemLinesItem {
    std::string id{};
    std::optional<Nullable<std::string>> speakerId{};
    std::string text = std::string("");
    std::optional<std::string> direction{};
    std::optional<double> pauseAfterMs{};
    std::optional<double> targetDurationMs{};
    std::optional<Nullable<PatchScriptInputDocumentCastItemVoice>> voiceOverride{};
    std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItem> takes = {};
    std::optional<Nullable<std::string>> currentTakeId{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_text = 1;
    static constexpr std::size_t kOmitted_takes = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItemLinesItem&) const = default;
};

struct PatchScriptInputDocumentSectionsItem {
    std::string id{};
    std::optional<std::string> title{};
    std::vector<PatchScriptInputDocumentSectionsItemLinesItem> lines = {};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_lines = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSectionsItem&) const = default;
};

struct PatchScriptInputDocumentSetupWriterModel {
    std::string provider{};
    std::string id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSetupWriterModel&) const = default;
};

struct PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem {
    ProductionReferenceKind kind{};
    std::string asset_id{};
    std::optional<std::string> entity_id{};
    std::optional<std::string> label{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_asset_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem&) const = default;
};

struct PatchScriptInputDocumentSetupCreativeContextOrigin {
    std::string document_id{};
    CreativeContextOriginDocumentKind document_kind{};
    std::optional<std::string> authoring_fingerprint{};
    static constexpr std::size_t kOmitted_document_id = 0;
    static constexpr std::size_t kOmitted_document_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSetupCreativeContextOrigin&) const = default;
};

struct PatchScriptInputDocumentSetupCreativeContext {
    int64_t schema_version = 1;
    std::optional<std::string> product_name{};
    std::optional<std::string> product_description{};
    std::optional<std::string> audience{};
    std::optional<std::string> objective{};
    std::optional<std::string> tone{};
    std::optional<std::vector<std::string>> approved_claims{};
    std::optional<std::vector<std::string>> prohibited_claims{};
    std::optional<std::vector<PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem>> reference_bindings{};
    std::optional<PatchScriptInputDocumentSetupCreativeContextOrigin> origin{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schema_version = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSetupCreativeContext&) const = default;
};

struct PatchScriptInputDocumentSetup {
    ScriptSetupStage stage{};
    std::string brief = std::string("");
    std::optional<std::string> format{};
    std::optional<double> length_seconds{};
    std::optional<ScriptPace> pace{};
    std::optional<std::string> language{};
    std::optional<PatchScriptInputDocumentSetupWriterModel> writer_model{};
    std::optional<PatchScriptInputDocumentSetupCreativeContext> creative_context{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_stage = 0;
    static constexpr std::size_t kOmitted_brief = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocumentSetup&) const = default;
};

struct PatchScriptInputDocument {
    std::vector<PatchScriptInputDocumentCastItem> cast = {};
    std::vector<PatchScriptInputDocumentSectionsItem> sections = {};
    std::optional<PatchScriptInputDocumentSetup> setup{};
    std::optional<Nullable<std::string>> templateId{};
    std::optional<PatchScriptInputDocumentSetupCreativeContext> creative_context{};
    static constexpr std::size_t kOmitted_cast = 0;
    static constexpr std::size_t kOmitted_sections = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchScriptInputDocument&) const = default;
};

struct PatchScriptInput {
    std::optional<std::string> name{};
    std::optional<PatchScriptInputDocument> document{};
    std::optional<Nullable<std::string>> timelineId{};
    std::optional<Nullable<std::string>> storyboardId{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchScriptInput&) const = default;
};

struct ScriptUpdateInput {
    std::optional<std::string> name{};
    std::optional<PatchScriptInputDocument> document{};
    std::optional<Nullable<std::string>> timelineId{};
    std::optional<Nullable<std::string>> storyboardId{};
    std::string id{};
    std::optional<std::string> baseUpdatedAt{};
    std::optional<std::string> editingInstance{};
    std::optional<std::string> mutationId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ScriptUpdateInput&) const = default;
};

struct ScriptUpdateOutput {
    std::string id{};
    std::string projectId{};
    std::string name{};
    ScriptDocument document{};
    std::optional<std::string> timelineId{};
    std::optional<std::string> storyboardId{};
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

    bool operator==(const ScriptUpdateOutput&) const = default;
};

}  // namespace nodetool::protocol::scripts
