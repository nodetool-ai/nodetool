// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (storyboards)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/storyboards_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::storyboards {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val) {
    return OpaqueJson{val.dump()};
}

nlohmann::json toJson(const OpaqueJson& val) {
    if (val.raw.empty()) { return nlohmann::json(nullptr); }
    return nlohmann::json::parse(val.raw);
}

namespace detail {
[[maybe_unused]] inline std::string trimString(std::string_view sv) {
    size_t start = 0;
    while (start < sv.size() && std::isspace(static_cast<unsigned char>(sv[start]))) ++start;
    size_t end = sv.size();
    while (end > start && std::isspace(static_cast<unsigned char>(sv[end - 1]))) --end;
    return std::string(sv.substr(start, end - start));
}
[[maybe_unused]] inline int64_t toInt64(const nlohmann::json& v) {
    if (v.is_number_unsigned()) {
        const auto u = v.get<uint64_t>();
        if (u > static_cast<uint64_t>(std::numeric_limits<int64_t>::max())) {
            throw std::invalid_argument("JSON unsigned integer out of int64_t range");
        }
        return static_cast<int64_t>(u);
    }
    if (v.is_number_integer()) {
        return v.get<int64_t>();
    }
    if (v.is_number_float()) {
        const double d = v.get<double>();
        if (!std::isfinite(d) || std::trunc(d) != d ||
            d < -9007199254740992.0 || d > 9007199254740992.0) {
            throw std::invalid_argument("JSON float is not a safe exact int64_t");
        }
        return static_cast<int64_t>(d);
    }
    throw std::invalid_argument("JSON value is not a valid int64_t");
}
template <typename EnumT, typename ParseFn>
[[maybe_unused]] inline EnumT requireEnum(const nlohmann::json& v, ParseFn parseFn, const char* typeName) {
    if (!v.is_string()) {
        throw std::invalid_argument(std::string("Expected string for enum ") + typeName);
    }
    const auto& s = v.get_ref<const std::string&>();
    if (const auto parsed = parseFn(s)) {
        return *parsed;
    }
    throw std::invalid_argument(std::string("Invalid enum value for ") + typeName + ": " + s);
}
}  // namespace detail

std::string_view toJsonString(StoryboardShotGraphicsMode value) noexcept {
    switch (value) {
    case StoryboardShotGraphicsMode::None: return "none";
    case StoryboardShotGraphicsMode::Overlay: return "overlay";
    case StoryboardShotGraphicsMode::GraphicsFirst: return "graphics_first";
    case StoryboardShotGraphicsMode::Hybrid: return "hybrid";
    }
    return "";
}

std::optional<StoryboardShotGraphicsMode> fromJsonString_StoryboardShotGraphicsMode(std::string_view value) noexcept {
    if (value == "none") return StoryboardShotGraphicsMode::None;
    if (value == "overlay") return StoryboardShotGraphicsMode::Overlay;
    if (value == "graphics_first") return StoryboardShotGraphicsMode::GraphicsFirst;
    if (value == "hybrid") return StoryboardShotGraphicsMode::Hybrid;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardShotGraphicsElementKind value) noexcept {
    switch (value) {
    case StoryboardShotGraphicsElementKind::Text: return "text";
    case StoryboardShotGraphicsElementKind::Asset: return "asset";
    case StoryboardShotGraphicsElementKind::Shape: return "shape";
    }
    return "";
}

std::optional<StoryboardShotGraphicsElementKind> fromJsonString_StoryboardShotGraphicsElementKind(std::string_view value) noexcept {
    if (value == "text") return StoryboardShotGraphicsElementKind::Text;
    if (value == "asset") return StoryboardShotGraphicsElementKind::Asset;
    if (value == "shape") return StoryboardShotGraphicsElementKind::Shape;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardShotGraphicsElementRole value) noexcept {
    switch (value) {
    case StoryboardShotGraphicsElementRole::Headline: return "headline";
    case StoryboardShotGraphicsElementRole::Subhead: return "subhead";
    case StoryboardShotGraphicsElementRole::Price: return "price";
    case StoryboardShotGraphicsElementRole::Badge: return "badge";
    case StoryboardShotGraphicsElementRole::Cta: return "cta";
    case StoryboardShotGraphicsElementRole::Logo: return "logo";
    case StoryboardShotGraphicsElementRole::Product: return "product";
    case StoryboardShotGraphicsElementRole::Decorative: return "decorative";
    }
    return "";
}

std::optional<StoryboardShotGraphicsElementRole> fromJsonString_StoryboardShotGraphicsElementRole(std::string_view value) noexcept {
    if (value == "headline") return StoryboardShotGraphicsElementRole::Headline;
    if (value == "subhead") return StoryboardShotGraphicsElementRole::Subhead;
    if (value == "price") return StoryboardShotGraphicsElementRole::Price;
    if (value == "badge") return StoryboardShotGraphicsElementRole::Badge;
    if (value == "cta") return StoryboardShotGraphicsElementRole::Cta;
    if (value == "logo") return StoryboardShotGraphicsElementRole::Logo;
    if (value == "product") return StoryboardShotGraphicsElementRole::Product;
    if (value == "decorative") return StoryboardShotGraphicsElementRole::Decorative;
    return std::nullopt;
}

std::string_view toJsonString(GraphicsFrameFit value) noexcept {
    switch (value) {
    case GraphicsFrameFit::Contain: return "contain";
    case GraphicsFrameFit::Cover: return "cover";
    }
    return "";
}

std::optional<GraphicsFrameFit> fromJsonString_GraphicsFrameFit(std::string_view value) noexcept {
    if (value == "contain") return GraphicsFrameFit::Contain;
    if (value == "cover") return GraphicsFrameFit::Cover;
    return std::nullopt;
}

std::string_view toJsonString(GraphicsFrameAlignX value) noexcept {
    switch (value) {
    case GraphicsFrameAlignX::Start: return "start";
    case GraphicsFrameAlignX::Center: return "center";
    case GraphicsFrameAlignX::End: return "end";
    }
    return "";
}

std::optional<GraphicsFrameAlignX> fromJsonString_GraphicsFrameAlignX(std::string_view value) noexcept {
    if (value == "start") return GraphicsFrameAlignX::Start;
    if (value == "center") return GraphicsFrameAlignX::Center;
    if (value == "end") return GraphicsFrameAlignX::End;
    return std::nullopt;
}

std::string_view toJsonString(GraphicsFrameAlignY value) noexcept {
    switch (value) {
    case GraphicsFrameAlignY::Start: return "start";
    case GraphicsFrameAlignY::Center: return "center";
    case GraphicsFrameAlignY::End: return "end";
    }
    return "";
}

std::optional<GraphicsFrameAlignY> fromJsonString_GraphicsFrameAlignY(std::string_view value) noexcept {
    if (value == "start") return GraphicsFrameAlignY::Start;
    if (value == "center") return GraphicsFrameAlignY::Center;
    if (value == "end") return GraphicsFrameAlignY::End;
    return std::nullopt;
}

std::string_view toJsonString(GraphicsTypographyAlign value) noexcept {
    switch (value) {
    case GraphicsTypographyAlign::Left: return "left";
    case GraphicsTypographyAlign::Center: return "center";
    case GraphicsTypographyAlign::Right: return "right";
    }
    return "";
}

std::optional<GraphicsTypographyAlign> fromJsonString_GraphicsTypographyAlign(std::string_view value) noexcept {
    if (value == "left") return GraphicsTypographyAlign::Left;
    if (value == "center") return GraphicsTypographyAlign::Center;
    if (value == "right") return GraphicsTypographyAlign::Right;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardShotGraphicsElementLockItem value) noexcept {
    switch (value) {
    case StoryboardShotGraphicsElementLockItem::Position: return "position";
    case StoryboardShotGraphicsElementLockItem::Scale: return "scale";
    case StoryboardShotGraphicsElementLockItem::Crop: return "crop";
    }
    return "";
}

std::optional<StoryboardShotGraphicsElementLockItem> fromJsonString_StoryboardShotGraphicsElementLockItem(std::string_view value) noexcept {
    if (value == "position") return StoryboardShotGraphicsElementLockItem::Position;
    if (value == "scale") return StoryboardShotGraphicsElementLockItem::Scale;
    if (value == "crop") return StoryboardShotGraphicsElementLockItem::Crop;
    return std::nullopt;
}

std::string_view toJsonString(ProductionDestinationKind value) noexcept {
    switch (value) {
    case ProductionDestinationKind::TimelineClip: return "timeline_clip";
    case ProductionDestinationKind::StoryboardShot: return "storyboard_shot";
    case ProductionDestinationKind::ScriptLine: return "script_line";
    }
    return "";
}

std::optional<ProductionDestinationKind> fromJsonString_ProductionDestinationKind(std::string_view value) noexcept {
    if (value == "timeline_clip") return ProductionDestinationKind::TimelineClip;
    if (value == "storyboard_shot") return ProductionDestinationKind::StoryboardShot;
    if (value == "script_line") return ProductionDestinationKind::ScriptLine;
    return std::nullopt;
}

std::string_view toJsonString(ProductionOperation value) noexcept {
    switch (value) {
    case ProductionOperation::InitialGeneration: return "initial_generation";
    case ProductionOperation::NewTake: return "new_take";
    case ProductionOperation::ChangeLineDelivery: return "change_line_delivery";
    case ProductionOperation::EditVideo: return "edit_video";
    }
    return "";
}

std::optional<ProductionOperation> fromJsonString_ProductionOperation(std::string_view value) noexcept {
    if (value == "initial_generation") return ProductionOperation::InitialGeneration;
    if (value == "new_take") return ProductionOperation::NewTake;
    if (value == "change_line_delivery") return ProductionOperation::ChangeLineDelivery;
    if (value == "edit_video") return ProductionOperation::EditVideo;
    return std::nullopt;
}

std::string_view toJsonString(ProductionReferenceKind value) noexcept {
    switch (value) {
    case ProductionReferenceKind::Product: return "product";
    case ProductionReferenceKind::Character: return "character";
    case ProductionReferenceKind::Location: return "location";
    case ProductionReferenceKind::Style: return "style";
    }
    return "";
}

std::optional<ProductionReferenceKind> fromJsonString_ProductionReferenceKind(std::string_view value) noexcept {
    if (value == "product") return ProductionReferenceKind::Product;
    if (value == "character") return ProductionReferenceKind::Character;
    if (value == "location") return ProductionReferenceKind::Location;
    if (value == "style") return ProductionReferenceKind::Style;
    return std::nullopt;
}

std::string_view toJsonString(ProductionCandidateResultAudioPlayback value) noexcept {
    switch (value) {
    case ProductionCandidateResultAudioPlayback::Embedded: return "embedded";
    case ProductionCandidateResultAudioPlayback::Separate: return "separate";
    }
    return "";
}

std::optional<ProductionCandidateResultAudioPlayback> fromJsonString_ProductionCandidateResultAudioPlayback(std::string_view value) noexcept {
    if (value == "embedded") return ProductionCandidateResultAudioPlayback::Embedded;
    if (value == "separate") return ProductionCandidateResultAudioPlayback::Separate;
    return std::nullopt;
}

std::string_view toJsonString(ProductionCandidateResultAudioWordsItemKind value) noexcept {
    switch (value) {
    case ProductionCandidateResultAudioWordsItemKind::Word: return "word";
    case ProductionCandidateResultAudioWordsItemKind::Filler: return "filler";
    case ProductionCandidateResultAudioWordsItemKind::Pause: return "pause";
    }
    return "";
}

std::optional<ProductionCandidateResultAudioWordsItemKind> fromJsonString_ProductionCandidateResultAudioWordsItemKind(std::string_view value) noexcept {
    if (value == "word") return ProductionCandidateResultAudioWordsItemKind::Word;
    if (value == "filler") return ProductionCandidateResultAudioWordsItemKind::Filler;
    if (value == "pause") return ProductionCandidateResultAudioWordsItemKind::Pause;
    return std::nullopt;
}

std::string_view toJsonString(ProductionCandidateResultAudioWordsItemCue value) noexcept {
    switch (value) {
    case ProductionCandidateResultAudioWordsItemCue::Start: return "start";
    case ProductionCandidateResultAudioWordsItemCue::Continue: return "continue";
    }
    return "";
}

std::optional<ProductionCandidateResultAudioWordsItemCue> fromJsonString_ProductionCandidateResultAudioWordsItemCue(std::string_view value) noexcept {
    if (value == "start") return ProductionCandidateResultAudioWordsItemCue::Start;
    if (value == "continue") return ProductionCandidateResultAudioWordsItemCue::Continue;
    return std::nullopt;
}

std::string_view toJsonString(ClipEditStatus value) noexcept {
    switch (value) {
    case ClipEditStatus::Open: return "open";
    case ClipEditStatus::Rendering: return "rendering";
    case ClipEditStatus::Ready: return "ready";
    case ClipEditStatus::Kept: return "kept";
    case ClipEditStatus::Failed: return "failed";
    }
    return "";
}

std::optional<ClipEditStatus> fromJsonString_ClipEditStatus(std::string_view value) noexcept {
    if (value == "open") return ClipEditStatus::Open;
    if (value == "rendering") return ClipEditStatus::Rendering;
    if (value == "ready") return ClipEditStatus::Ready;
    if (value == "kept") return ClipEditStatus::Kept;
    if (value == "failed") return ClipEditStatus::Failed;
    return std::nullopt;
}

std::string_view toJsonString(ClipEditCreatedBy value) noexcept {
    switch (value) {
    case ClipEditCreatedBy::User: return "user";
    case ClipEditCreatedBy::Agent: return "agent";
    }
    return "";
}

std::optional<ClipEditCreatedBy> fromJsonString_ClipEditCreatedBy(std::string_view value) noexcept {
    if (value == "user") return ClipEditCreatedBy::User;
    if (value == "agent") return ClipEditCreatedBy::Agent;
    return std::nullopt;
}

std::string_view toJsonString(TakeNoteCreatedBy value) noexcept {
    switch (value) {
    case TakeNoteCreatedBy::User: return "user";
    case TakeNoteCreatedBy::Agent: return "agent";
    }
    return "";
}

std::optional<TakeNoteCreatedBy> fromJsonString_TakeNoteCreatedBy(std::string_view value) noexcept {
    if (value == "user") return TakeNoteCreatedBy::User;
    if (value == "agent") return TakeNoteCreatedBy::Agent;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardShotDurationSource value) noexcept {
    switch (value) {
    case StoryboardShotDurationSource::Audio: return "audio";
    case StoryboardShotDurationSource::Manual: return "manual";
    }
    return "";
}

std::optional<StoryboardShotDurationSource> fromJsonString_StoryboardShotDurationSource(std::string_view value) noexcept {
    if (value == "audio") return StoryboardShotDurationSource::Audio;
    if (value == "manual") return StoryboardShotDurationSource::Manual;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardShotRenderMode value) noexcept {
    switch (value) {
    case StoryboardShotRenderMode::Keyframe: return "keyframe";
    case StoryboardShotRenderMode::Direct: return "direct";
    case StoryboardShotRenderMode::Reference: return "reference";
    }
    return "";
}

std::optional<StoryboardShotRenderMode> fromJsonString_StoryboardShotRenderMode(std::string_view value) noexcept {
    if (value == "keyframe") return StoryboardShotRenderMode::Keyframe;
    if (value == "direct") return StoryboardShotRenderMode::Direct;
    if (value == "reference") return StoryboardShotRenderMode::Reference;
    return std::nullopt;
}

std::string_view toJsonString(ProductionEditorialPurpose value) noexcept {
    switch (value) {
    case ProductionEditorialPurpose::Hook: return "hook";
    case ProductionEditorialPurpose::Problem: return "problem";
    case ProductionEditorialPurpose::Demonstration: return "demonstration";
    case ProductionEditorialPurpose::Proof: return "proof";
    case ProductionEditorialPurpose::Cta: return "cta";
    case ProductionEditorialPurpose::Story: return "story";
    }
    return "";
}

std::optional<ProductionEditorialPurpose> fromJsonString_ProductionEditorialPurpose(std::string_view value) noexcept {
    if (value == "hook") return ProductionEditorialPurpose::Hook;
    if (value == "problem") return ProductionEditorialPurpose::Problem;
    if (value == "demonstration") return ProductionEditorialPurpose::Demonstration;
    if (value == "proof") return ProductionEditorialPurpose::Proof;
    if (value == "cta") return ProductionEditorialPurpose::Cta;
    if (value == "story") return ProductionEditorialPurpose::Story;
    return std::nullopt;
}

std::string_view toJsonString(ProductionVisualTreatment value) noexcept {
    switch (value) {
    case ProductionVisualTreatment::ActorToCamera: return "actor_to_camera";
    case ProductionVisualTreatment::ProductCloseUp: return "product_close_up";
    case ProductionVisualTreatment::LifestyleBRoll: return "lifestyle_b_roll";
    case ProductionVisualTreatment::GeneratedScene: return "generated_scene";
    }
    return "";
}

std::optional<ProductionVisualTreatment> fromJsonString_ProductionVisualTreatment(std::string_view value) noexcept {
    if (value == "actor_to_camera") return ProductionVisualTreatment::ActorToCamera;
    if (value == "product_close_up") return ProductionVisualTreatment::ProductCloseUp;
    if (value == "lifestyle_b_roll") return ProductionVisualTreatment::LifestyleBRoll;
    if (value == "generated_scene") return ProductionVisualTreatment::GeneratedScene;
    return std::nullopt;
}

std::string_view toJsonString(ProductionSpeechMode value) noexcept {
    switch (value) {
    case ProductionSpeechMode::None: return "none";
    case ProductionSpeechMode::OffCamera: return "off_camera";
    case ProductionSpeechMode::OnCamera: return "on_camera";
    }
    return "";
}

std::optional<ProductionSpeechMode> fromJsonString_ProductionSpeechMode(std::string_view value) noexcept {
    if (value == "none") return ProductionSpeechMode::None;
    if (value == "off_camera") return ProductionSpeechMode::OffCamera;
    if (value == "on_camera") return ProductionSpeechMode::OnCamera;
    return std::nullopt;
}

std::string_view toJsonString(ProductionMediaStrategy value) noexcept {
    switch (value) {
    case ProductionMediaStrategy::StillMotionGraphics: return "still_motion_graphics";
    case ProductionMediaStrategy::Hybrid: return "hybrid";
    case ProductionMediaStrategy::GeneratedVideo: return "generated_video";
    }
    return "";
}

std::optional<ProductionMediaStrategy> fromJsonString_ProductionMediaStrategy(std::string_view value) noexcept {
    if (value == "still_motion_graphics") return ProductionMediaStrategy::StillMotionGraphics;
    if (value == "hybrid") return ProductionMediaStrategy::Hybrid;
    if (value == "generated_video") return ProductionMediaStrategy::GeneratedVideo;
    return std::nullopt;
}

std::string_view toJsonString(ProductionProtectedContentKind value) noexcept {
    switch (value) {
    case ProductionProtectedContentKind::Product: return "product";
    case ProductionProtectedContentKind::Logo: return "logo";
    case ProductionProtectedContentKind::ExactText: return "exact_text";
    case ProductionProtectedContentKind::BrandColor: return "brand_color";
    case ProductionProtectedContentKind::SourceAsset: return "source_asset";
    }
    return "";
}

std::optional<ProductionProtectedContentKind> fromJsonString_ProductionProtectedContentKind(std::string_view value) noexcept {
    if (value == "product") return ProductionProtectedContentKind::Product;
    if (value == "logo") return ProductionProtectedContentKind::Logo;
    if (value == "exact_text") return ProductionProtectedContentKind::ExactText;
    if (value == "brand_color") return ProductionProtectedContentKind::BrandColor;
    if (value == "source_asset") return ProductionProtectedContentKind::SourceAsset;
    return std::nullopt;
}

std::string_view toJsonString(ProductionProtectedTransformation value) noexcept {
    switch (value) {
    case ProductionProtectedTransformation::Position: return "position";
    case ProductionProtectedTransformation::Scale: return "scale";
    case ProductionProtectedTransformation::Crop: return "crop";
    case ProductionProtectedTransformation::Rotate: return "rotate";
    case ProductionProtectedTransformation::Mask: return "mask";
    case ProductionProtectedTransformation::Opacity: return "opacity";
    case ProductionProtectedTransformation::Composite: return "composite";
    }
    return "";
}

std::optional<ProductionProtectedTransformation> fromJsonString_ProductionProtectedTransformation(std::string_view value) noexcept {
    if (value == "position") return ProductionProtectedTransformation::Position;
    if (value == "scale") return ProductionProtectedTransformation::Scale;
    if (value == "crop") return ProductionProtectedTransformation::Crop;
    if (value == "rotate") return ProductionProtectedTransformation::Rotate;
    if (value == "mask") return ProductionProtectedTransformation::Mask;
    if (value == "opacity") return ProductionProtectedTransformation::Opacity;
    if (value == "composite") return ProductionProtectedTransformation::Composite;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardSetupStage value) noexcept {
    switch (value) {
    case StoryboardSetupStage::Idea: return "idea";
    case StoryboardSetupStage::Beats: return "beats";
    case StoryboardSetupStage::Genre: return "genre";
    case StoryboardSetupStage::Review: return "review";
    case StoryboardSetupStage::Entities: return "entities";
    case StoryboardSetupStage::Look: return "look";
    case StoryboardSetupStage::Done: return "done";
    }
    return "";
}

std::optional<StoryboardSetupStage> fromJsonString_StoryboardSetupStage(std::string_view value) noexcept {
    if (value == "idea") return StoryboardSetupStage::Idea;
    if (value == "beats") return StoryboardSetupStage::Beats;
    if (value == "genre") return StoryboardSetupStage::Genre;
    if (value == "review") return StoryboardSetupStage::Review;
    if (value == "entities") return StoryboardSetupStage::Entities;
    if (value == "look") return StoryboardSetupStage::Look;
    if (value == "done") return StoryboardSetupStage::Done;
    return std::nullopt;
}

std::string_view toJsonString(StoryboardImportSourceKind value) noexcept {
    switch (value) {
    case StoryboardImportSourceKind::Fdx: return "fdx";
    case StoryboardImportSourceKind::Text: return "text";
    }
    return "";
}

std::optional<StoryboardImportSourceKind> fromJsonString_StoryboardImportSourceKind(std::string_view value) noexcept {
    if (value == "fdx") return StoryboardImportSourceKind::Fdx;
    if (value == "text") return StoryboardImportSourceKind::Text;
    return std::nullopt;
}

std::string_view toJsonString(CreativeContextOriginDocumentKind value) noexcept {
    switch (value) {
    case CreativeContextOriginDocumentKind::Timeline: return "timeline";
    case CreativeContextOriginDocumentKind::Storyboard: return "storyboard";
    case CreativeContextOriginDocumentKind::Script: return "script";
    }
    return "";
}

std::optional<CreativeContextOriginDocumentKind> fromJsonString_CreativeContextOriginDocumentKind(std::string_view value) noexcept {
    if (value == "timeline") return CreativeContextOriginDocumentKind::Timeline;
    if (value == "storyboard") return CreativeContextOriginDocumentKind::Storyboard;
    if (value == "script") return CreativeContextOriginDocumentKind::Script;
    return std::nullopt;
}

std::string_view toJsonString(OneTakeDirectionReferenceSource value) noexcept {
    switch (value) {
    case OneTakeDirectionReferenceSource::Stills: return "stills";
    case OneTakeDirectionReferenceSource::Entities: return "entities";
    }
    return "";
}

std::optional<OneTakeDirectionReferenceSource> fromJsonString_OneTakeDirectionReferenceSource(std::string_view value) noexcept {
    if (value == "stills") return OneTakeDirectionReferenceSource::Stills;
    if (value == "entities") return OneTakeDirectionReferenceSource::Entities;
    return std::nullopt;
}

StoryboardShotCamera fromJson_StoryboardShotCamera(const nlohmann::json& obj) {
    StoryboardShotCamera out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "framing") {
            if (val.is_string()) {
                out.framing = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lens") {
            if (val.is_string()) {
                out.lens = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "angle") {
            if (val.is_string()) {
                out.angle = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "movement") {
            if (val.is_string()) {
                out.movement = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "equipment") {
            if (val.is_string()) {
                out.equipment = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "preset_ids") {
            if (val.is_array()) {
                out.preset_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotCamera(const StoryboardShotCamera& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.framing.has_value()) {
        obj["framing"] = nlohmann::json(*value.framing);
    }
    if (value.lens.has_value()) {
        obj["lens"] = nlohmann::json(*value.lens);
    }
    if (value.angle.has_value()) {
        obj["angle"] = nlohmann::json(*value.angle);
    }
    if (value.movement.has_value()) {
        obj["movement"] = nlohmann::json(*value.movement);
    }
    if (value.equipment.has_value()) {
        obj["equipment"] = nlohmann::json(*value.equipment);
    }
    if (value.preset_ids.has_value()) {
        obj["preset_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.preset_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotCamera& value) { return toJson_StoryboardShotCamera(value); }

GraphicsFrameAlign fromJson_GraphicsFrameAlign(const nlohmann::json& obj) {
    GraphicsFrameAlign out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsFrameAlignX(val.get_ref<const std::string&>())) {
                    out.x = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsFrameAlignY(val.get_ref<const std::string&>())) {
                    out.y = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphicsFrameAlign(const GraphicsFrameAlign& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(std::string(toJsonString(*value.x)));
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(std::string(toJsonString(*value.y)));
    }
    return obj;
}

nlohmann::json toJson(const GraphicsFrameAlign& value) { return toJson_GraphicsFrameAlign(value); }

GraphicsFrame fromJson_GraphicsFrame(const nlohmann::json& obj) {
    GraphicsFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "box") {
            if ((val.is_array() && val.size() == 4)) {
                out.box = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(GraphicsFrame::kOmitted_box);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "fit") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsFrameFit(val.get_ref<const std::string&>())) {
                    out.fit = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "align") {
            if (val.is_object()) {
                out.align = fromJson_GraphicsFrameAlign(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip") {
            if (val.is_boolean()) {
                out.clip = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphicsFrame(const GraphicsFrame& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(GraphicsFrame::kOmitted_box)) {
        obj["box"] = [&]() { const auto& tup = (value.box); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (value.fit.has_value()) {
        obj["fit"] = nlohmann::json(std::string(toJsonString(*value.fit)));
    }
    if (value.align.has_value()) {
        obj["align"] = toJson_GraphicsFrameAlign(*value.align);
    }
    if (value.clip.has_value()) {
        obj["clip"] = nlohmann::json(*value.clip);
    }
    return obj;
}

nlohmann::json toJson(const GraphicsFrame& value) { return toJson_GraphicsFrame(value); }

GraphicsTypographyWeight fromJson_GraphicsTypographyWeight(const nlohmann::json& val) {
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_GraphicsTypographyWeight(const GraphicsTypographyWeight& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, int64_t>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const GraphicsTypographyWeight& val) { return toJson_GraphicsTypographyWeight(val); }

GraphicsTypography fromJson_GraphicsTypography(const nlohmann::json& obj) {
    GraphicsTypography out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "weight") {
            out.weight = fromJson_GraphicsTypographyWeight(val);
        }
        else if (key == "align") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsTypographyAlign(val.get_ref<const std::string&>())) {
                    out.align = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "maxLines") {
            if (val.is_number()) {
                out.maxLines = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphicsTypography(const GraphicsTypography& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.size.has_value()) {
        obj["size"] = nlohmann::json(*value.size);
    }
    if (value.weight.has_value()) {
        obj["weight"] = toJson_GraphicsTypographyWeight(*value.weight);
    }
    if (value.align.has_value()) {
        obj["align"] = nlohmann::json(std::string(toJsonString(*value.align)));
    }
    if (value.maxLines.has_value()) {
        obj["maxLines"] = nlohmann::json(*value.maxLines);
    }
    return obj;
}

nlohmann::json toJson(const GraphicsTypography& value) { return toJson_GraphicsTypography(value); }

GraphicsLimits fromJson_GraphicsLimits(const nlohmann::json& obj) {
    GraphicsLimits out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scale") {
            if (val.is_number()) {
                out.scale = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphicsLimits(const GraphicsLimits& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(*value.x);
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(*value.y);
    }
    if (value.scale.has_value()) {
        obj["scale"] = nlohmann::json(*value.scale);
    }
    return obj;
}

nlohmann::json toJson(const GraphicsLimits& value) { return toJson_GraphicsLimits(value); }

GraphicsShapeStyle fromJson_GraphicsShapeStyle(const nlohmann::json& obj) {
    GraphicsShapeStyle out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "fill") {
            if (val.is_string()) {
                out.fill = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "stroke") {
            if (val.is_string()) {
                out.stroke = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "strokeWidth") {
            if (val.is_number()) {
                out.strokeWidth = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "cornerRadius") {
            if (val.is_number()) {
                out.cornerRadius = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphicsShapeStyle(const GraphicsShapeStyle& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.fill.has_value()) {
        obj["fill"] = nlohmann::json(*value.fill);
    }
    if (value.stroke.has_value()) {
        obj["stroke"] = nlohmann::json(*value.stroke);
    }
    if (value.strokeWidth.has_value()) {
        obj["strokeWidth"] = nlohmann::json(*value.strokeWidth);
    }
    if (value.cornerRadius.has_value()) {
        obj["cornerRadius"] = nlohmann::json(*value.cornerRadius);
    }
    return obj;
}

nlohmann::json toJson(const GraphicsShapeStyle& value) { return toJson_GraphicsShapeStyle(value); }

StoryboardShotGraphicsElement fromJson_StoryboardShotGraphicsElement(const nlohmann::json& obj) {
    StoryboardShotGraphicsElement out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotGraphicsElement::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotGraphicsElementKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(StoryboardShotGraphicsElement::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "role") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotGraphicsElementRole(val.get_ref<const std::string&>())) {
                    out.role = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_string()) {
                out.asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_id") {
            if (val.is_string()) {
                out.entity_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "protected_input_id") {
            if (val.is_string()) {
                out.protected_input_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_GraphicsFrame(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "typography") {
            if (val.is_object()) {
                out.typography = fromJson_GraphicsTypography(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lock") {
            if (val.is_array()) {
                out.lock = [&]() { std::vector<StoryboardShotGraphicsElementLockItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<StoryboardShotGraphicsElementLockItem>(el, fromJsonString_StoryboardShotGraphicsElementLockItem, "StoryboardShotGraphicsElementLockItem")); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "limits") {
            if (val.is_object()) {
                out.limits = fromJson_GraphicsLimits(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "style") {
            if (val.is_object()) {
                out.style = fromJson_GraphicsShapeStyle(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotGraphicsElement(const StoryboardShotGraphicsElement& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardShotGraphicsElement::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardShotGraphicsElement::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (value.role.has_value()) {
        obj["role"] = nlohmann::json(std::string(toJsonString(*value.role)));
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.asset_id.has_value()) {
        obj["asset_id"] = nlohmann::json(*value.asset_id);
    }
    if (value.entity_id.has_value()) {
        obj["entity_id"] = nlohmann::json(*value.entity_id);
    }
    if (value.protected_input_id.has_value()) {
        obj["protected_input_id"] = nlohmann::json(*value.protected_input_id);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_GraphicsFrame(*value.frame);
    }
    if (value.typography.has_value()) {
        obj["typography"] = toJson_GraphicsTypography(*value.typography);
    }
    if (value.lock.has_value()) {
        obj["lock"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.lock)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    if (value.limits.has_value()) {
        obj["limits"] = toJson_GraphicsLimits(*value.limits);
    }
    if (value.style.has_value()) {
        obj["style"] = toJson_GraphicsShapeStyle(*value.style);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotGraphicsElement& value) { return toJson_StoryboardShotGraphicsElement(value); }

StoryboardShotGraphics fromJson_StoryboardShotGraphics(const nlohmann::json& obj) {
    StoryboardShotGraphics out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotGraphicsMode(val.get_ref<const std::string&>())) {
                    out.mode = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "elements") {
            if (val.is_array()) {
                out.elements = [&]() { std::vector<StoryboardShotGraphicsElement> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardShotGraphicsElement(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "review_rules") {
            if (val.is_array()) {
                out.review_rules = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotGraphics(const StoryboardShotGraphics& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.mode.has_value()) {
        obj["mode"] = nlohmann::json(std::string(toJsonString(*value.mode)));
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.elements.has_value()) {
        obj["elements"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.elements)) { a.push_back(toJson_StoryboardShotGraphicsElement(el)); } return a; }();
    }
    if (value.review_rules.has_value()) {
        obj["review_rules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.review_rules)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotGraphics& value) { return toJson_StoryboardShotGraphics(value); }

ProductionGenerationSnapshotReferencesItem fromJson_ProductionGenerationSnapshotReferencesItem(const nlohmann::json& obj) {
    ProductionGenerationSnapshotReferencesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(ProductionGenerationSnapshotReferencesItem::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshotReferencesItem::kOmitted_assetId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "descriptor") {
            if (val.is_string()) {
                out.descriptor = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshotReferencesItem::kOmitted_descriptor);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "revision") {
            if (val.is_string()) {
                out.revision = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionGenerationSnapshotReferencesItem(const ProductionGenerationSnapshotReferencesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotReferencesItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotReferencesItem::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotReferencesItem::kOmitted_descriptor)) {
        obj["descriptor"] = nlohmann::json(value.descriptor);
    }
    if (value.revision.has_value()) {
        obj["revision"] = nlohmann::json(*value.revision);
    }
    return obj;
}

nlohmann::json toJson(const ProductionGenerationSnapshotReferencesItem& value) { return toJson_ProductionGenerationSnapshotReferencesItem(value); }

ProductionGenerationSnapshotSpeech fromJson_ProductionGenerationSnapshotSpeech(const nlohmann::json& obj) {
    ProductionGenerationSnapshotSpeech out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "text") {
            if (val.is_string()) {
                out.text = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_object()) {
                out.voice = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audioAssetId") {
            if (val.is_string()) {
                out.audioAssetId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scriptLineId") {
            if (val.is_string()) {
                out.scriptLineId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speakerId") {
            if (val.is_string()) {
                out.speakerId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "takeId") {
            if (val.is_string()) {
                out.takeId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionGenerationSnapshotSpeech(const ProductionGenerationSnapshotSpeech& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.voice.has_value()) {
        obj["voice"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.voice)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.audioAssetId.has_value()) {
        obj["audioAssetId"] = nlohmann::json(*value.audioAssetId);
    }
    if (value.scriptId.has_value()) {
        obj["scriptId"] = nlohmann::json(*value.scriptId);
    }
    if (value.scriptLineId.has_value()) {
        obj["scriptLineId"] = nlohmann::json(*value.scriptLineId);
    }
    if (value.speakerId.has_value()) {
        obj["speakerId"] = nlohmann::json(*value.speakerId);
    }
    if (value.takeId.has_value()) {
        obj["takeId"] = nlohmann::json(*value.takeId);
    }
    if (value.durationMs.has_value()) {
        obj["durationMs"] = nlohmann::json(*value.durationMs);
    }
    return obj;
}

nlohmann::json toJson(const ProductionGenerationSnapshotSpeech& value) { return toJson_ProductionGenerationSnapshotSpeech(value); }

ProductionPlayableWindow fromJson_ProductionPlayableWindow(const nlohmann::json& obj) {
    ProductionPlayableWindow out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "startMs") {
            if (val.is_number()) {
                out.startMs = val.get<double>();
                out.omittedFields_.reset(ProductionPlayableWindow::kOmitted_startMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "endMs") {
            if (val.is_number()) {
                out.endMs = val.get<double>();
                out.omittedFields_.reset(ProductionPlayableWindow::kOmitted_endMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionPlayableWindow(const ProductionPlayableWindow& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionPlayableWindow::kOmitted_startMs)) {
        obj["startMs"] = nlohmann::json(value.startMs);
    }
    if (!value.omittedFields_.test(ProductionPlayableWindow::kOmitted_endMs)) {
        obj["endMs"] = nlohmann::json(value.endMs);
    }
    return obj;
}

nlohmann::json toJson(const ProductionPlayableWindow& value) { return toJson_ProductionPlayableWindow(value); }

ProductionGenerationSnapshotSourceContext fromJson_ProductionGenerationSnapshotSourceContext(const nlohmann::json& obj) {
    ProductionGenerationSnapshotSourceContext out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sequenceId") {
            if (val.is_string()) {
                out.sequenceId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_sequenceId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clipId") {
            if (val.is_string()) {
                out.clipId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_clipId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceAssetId") {
            if (val.is_string()) {
                out.sourceAssetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_sourceAssetId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceTakeId") {
            if (val.is_string()) {
                out.sourceTakeId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceStartMs") {
            if (val.is_number()) {
                out.sourceStartMs = val.get<double>();
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_sourceStartMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceEndMs") {
            if (val.is_number()) {
                out.sourceEndMs = val.get<double>();
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_sourceEndMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timelineStartMs") {
            if (val.is_number()) {
                out.timelineStartMs = val.get<double>();
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_timelineStartMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timelineDurationMs") {
            if (val.is_number()) {
                out.timelineDurationMs = val.get<double>();
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_timelineDurationMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speedMultiplier") {
            if (val.is_number()) {
                out.speedMultiplier = val.get<double>();
                out.omittedFields_.reset(ProductionGenerationSnapshotSourceContext::kOmitted_speedMultiplier);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionGenerationSnapshotSourceContext(const ProductionGenerationSnapshotSourceContext& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_sequenceId)) {
        obj["sequenceId"] = nlohmann::json(value.sequenceId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_clipId)) {
        obj["clipId"] = nlohmann::json(value.clipId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_sourceAssetId)) {
        obj["sourceAssetId"] = nlohmann::json(value.sourceAssetId);
    }
    if (value.sourceTakeId.has_value()) {
        obj["sourceTakeId"] = nlohmann::json(*value.sourceTakeId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_sourceStartMs)) {
        obj["sourceStartMs"] = nlohmann::json(value.sourceStartMs);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_sourceEndMs)) {
        obj["sourceEndMs"] = nlohmann::json(value.sourceEndMs);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_timelineStartMs)) {
        obj["timelineStartMs"] = nlohmann::json(value.timelineStartMs);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_timelineDurationMs)) {
        obj["timelineDurationMs"] = nlohmann::json(value.timelineDurationMs);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshotSourceContext::kOmitted_speedMultiplier)) {
        obj["speedMultiplier"] = nlohmann::json(value.speedMultiplier);
    }
    return obj;
}

nlohmann::json toJson(const ProductionGenerationSnapshotSourceContext& value) { return toJson_ProductionGenerationSnapshotSourceContext(value); }

ProductionGenerationSnapshot fromJson_ProductionGenerationSnapshot(const nlohmann::json& obj) {
    ProductionGenerationSnapshot out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_schemaVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_batchId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_requestId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_candidateId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_variationId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_variationIndex);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "destinationKind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionDestinationKind(val.get_ref<const std::string&>())) {
                    out.destinationKind = *parsed;
                    out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_destinationKind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "destinationId") {
            if (val.is_string()) {
                out.destinationId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_destinationId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "ownerId") {
            if (val.is_string()) {
                out.ownerId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "documentId") {
            if (val.is_string()) {
                out.documentId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "targetVersion") {
            if (val.is_number()) {
                out.targetVersion = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "originatingBeatId") {
            if (val.is_string()) {
                out.originatingBeatId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "originatingShotId") {
            if (val.is_string()) {
                out.originatingShotId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "operation") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionOperation(val.get_ref<const std::string&>())) {
                    out.operation = *parsed;
                    out.omittedFields_.reset(ProductionGenerationSnapshot::kOmitted_operation);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "authoringFingerprint") {
            if (val.is_string()) {
                out.authoringFingerprint = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entityIds") {
            if (val.is_array()) {
                out.entityIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "referenceAssetIds") {
            if (val.is_array()) {
                out.referenceAssetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "references") {
            if (val.is_array()) {
                out.references = [&]() { std::vector<ProductionGenerationSnapshotReferencesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionGenerationSnapshotReferencesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requiredCapabilities") {
            if (val.is_array()) {
                out.requiredCapabilities = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "executionRoute") {
            if (val.is_string()) {
                out.executionRoute = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech") {
            if (val.is_object()) {
                out.speech = fromJson_ProductionGenerationSnapshotSpeech(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parameters") {
            if (val.is_object()) {
                out.parameters = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "outputFormat") {
            if (val.is_string()) {
                out.outputFormat = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestedDurationMs") {
            if (val.is_number()) {
                out.requestedDurationMs = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "playableWindow") {
            if (val.is_object()) {
                out.playableWindow = fromJson_ProductionPlayableWindow(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parentTakeId") {
            if (val.is_string()) {
                out.parentTakeId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceContext") {
            if (val.is_object()) {
                out.sourceContext = fromJson_ProductionGenerationSnapshotSourceContext(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionGenerationSnapshot(const ProductionGenerationSnapshot& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_batchId)) {
        obj["batchId"] = nlohmann::json(value.batchId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_requestId)) {
        obj["requestId"] = nlohmann::json(value.requestId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_candidateId)) {
        obj["candidateId"] = nlohmann::json(value.candidateId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_variationId)) {
        obj["variationId"] = nlohmann::json(value.variationId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_variationIndex)) {
        obj["variationIndex"] = nlohmann::json(value.variationIndex);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_destinationKind)) {
        obj["destinationKind"] = nlohmann::json(std::string(toJsonString(value.destinationKind)));
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_destinationId)) {
        obj["destinationId"] = nlohmann::json(value.destinationId);
    }
    if (value.ownerId.has_value()) {
        obj["ownerId"] = nlohmann::json(*value.ownerId);
    }
    if (value.projectId.has_value()) {
        obj["projectId"] = nlohmann::json(*value.projectId);
    }
    if (value.documentId.has_value()) {
        obj["documentId"] = nlohmann::json(*value.documentId);
    }
    if (value.targetVersion.has_value()) {
        obj["targetVersion"] = nlohmann::json(*value.targetVersion);
    }
    if (value.originatingBeatId.has_value()) {
        obj["originatingBeatId"] = nlohmann::json(*value.originatingBeatId);
    }
    if (value.originatingShotId.has_value()) {
        obj["originatingShotId"] = nlohmann::json(*value.originatingShotId);
    }
    if (!value.omittedFields_.test(ProductionGenerationSnapshot::kOmitted_operation)) {
        obj["operation"] = nlohmann::json(std::string(toJsonString(value.operation)));
    }
    if (value.authoringFingerprint.has_value()) {
        obj["authoringFingerprint"] = nlohmann::json(*value.authoringFingerprint);
    }
    if (value.entityIds.has_value()) {
        obj["entityIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.entityIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.referenceAssetIds.has_value()) {
        obj["referenceAssetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.referenceAssetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.references.has_value()) {
        obj["references"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.references)) { a.push_back(toJson_ProductionGenerationSnapshotReferencesItem(el)); } return a; }();
    }
    if (value.requiredCapabilities.has_value()) {
        obj["requiredCapabilities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.requiredCapabilities)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.executionRoute.has_value()) {
        obj["executionRoute"] = nlohmann::json(*value.executionRoute);
    }
    if (value.prompt.has_value()) {
        obj["prompt"] = nlohmann::json(*value.prompt);
    }
    if (value.speech.has_value()) {
        obj["speech"] = toJson_ProductionGenerationSnapshotSpeech(*value.speech);
    }
    if (value.provider.has_value()) {
        obj["provider"] = nlohmann::json(*value.provider);
    }
    if (value.model.has_value()) {
        obj["model"] = nlohmann::json(*value.model);
    }
    if (value.parameters.has_value()) {
        obj["parameters"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.parameters)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.outputFormat.has_value()) {
        obj["outputFormat"] = nlohmann::json(*value.outputFormat);
    }
    if (value.requestedDurationMs.has_value()) {
        obj["requestedDurationMs"] = nlohmann::json(*value.requestedDurationMs);
    }
    if (value.playableWindow.has_value()) {
        obj["playableWindow"] = toJson_ProductionPlayableWindow(*value.playableWindow);
    }
    if (value.parentTakeId.has_value()) {
        obj["parentTakeId"] = nlohmann::json(*value.parentTakeId);
    }
    if (value.sourceContext.has_value()) {
        obj["sourceContext"] = toJson_ProductionGenerationSnapshotSourceContext(*value.sourceContext);
    }
    return obj;
}

nlohmann::json toJson(const ProductionGenerationSnapshot& value) { return toJson_ProductionGenerationSnapshot(value); }

ProductionCandidateResultAudioWordsItem fromJson_ProductionCandidateResultAudioWordsItem(const nlohmann::json& obj) {
    ProductionCandidateResultAudioWordsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "word") {
            if (val.is_string()) {
                out.word = val.get<std::string>();
                out.omittedFields_.reset(ProductionCandidateResultAudioWordsItem::kOmitted_word);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "startMs") {
            if (val.is_number()) {
                out.startMs = val.get<double>();
                out.omittedFields_.reset(ProductionCandidateResultAudioWordsItem::kOmitted_startMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "endMs") {
            if (val.is_number()) {
                out.endMs = val.get<double>();
                out.omittedFields_.reset(ProductionCandidateResultAudioWordsItem::kOmitted_endMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioWordsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "confidence") {
            if (val.is_number()) {
                out.confidence = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "cue") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioWordsItemCue(val.get_ref<const std::string&>())) {
                    out.cue = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionCandidateResultAudioWordsItem(const ProductionCandidateResultAudioWordsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudioWordsItem::kOmitted_word)) {
        obj["word"] = nlohmann::json(value.word);
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudioWordsItem::kOmitted_startMs)) {
        obj["startMs"] = nlohmann::json(value.startMs);
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudioWordsItem::kOmitted_endMs)) {
        obj["endMs"] = nlohmann::json(value.endMs);
    }
    if (value.kind.has_value()) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(*value.kind)));
    }
    if (value.confidence.has_value()) {
        obj["confidence"] = nlohmann::json(*value.confidence);
    }
    if (value.cue.has_value()) {
        obj["cue"] = nlohmann::json(std::string(toJsonString(*value.cue)));
    }
    return obj;
}

nlohmann::json toJson(const ProductionCandidateResultAudioWordsItem& value) { return toJson_ProductionCandidateResultAudioWordsItem(value); }

ProductionCandidateResultAudio fromJson_ProductionCandidateResultAudio(const nlohmann::json& obj) {
    ProductionCandidateResultAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionCandidateResultAudio::kOmitted_assetId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
                out.omittedFields_.reset(ProductionCandidateResultAudio::kOmitted_durationMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "playback") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioPlayback(val.get_ref<const std::string&>())) {
                    out.playback = *parsed;
                    out.omittedFields_.reset(ProductionCandidateResultAudio::kOmitted_playback);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "words") {
            if (val.is_array()) {
                out.words = [&]() { std::vector<ProductionCandidateResultAudioWordsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionCandidateResultAudioWordsItem(el)); } return v; }();
                out.omittedFields_.reset(ProductionCandidateResultAudio::kOmitted_words);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionCandidateResultAudio(const ProductionCandidateResultAudio& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudio::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudio::kOmitted_durationMs)) {
        obj["durationMs"] = nlohmann::json(value.durationMs);
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudio::kOmitted_playback)) {
        obj["playback"] = nlohmann::json(std::string(toJsonString(value.playback)));
    }
    if (!value.omittedFields_.test(ProductionCandidateResultAudio::kOmitted_words)) {
        obj["words"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.words)) { a.push_back(toJson_ProductionCandidateResultAudioWordsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const ProductionCandidateResultAudio& value) { return toJson_ProductionCandidateResultAudio(value); }

ProductionCandidateResult fromJson_ProductionCandidateResult(const nlohmann::json& obj) {
    ProductionCandidateResult out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sourceDurationMs") {
            if (val.is_number()) {
                out.sourceDurationMs = val.get<double>();
                out.omittedFields_.reset(ProductionCandidateResult::kOmitted_sourceDurationMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "playableWindow") {
            if (val.is_object()) {
                out.playableWindow = fromJson_ProductionPlayableWindow(val);
                out.omittedFields_.reset(ProductionCandidateResult::kOmitted_playableWindow);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audio") {
            if (val.is_object()) {
                out.audio = fromJson_ProductionCandidateResultAudio(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionCandidateResult(const ProductionCandidateResult& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionCandidateResult::kOmitted_sourceDurationMs)) {
        obj["sourceDurationMs"] = nlohmann::json(value.sourceDurationMs);
    }
    if (!value.omittedFields_.test(ProductionCandidateResult::kOmitted_playableWindow)) {
        obj["playableWindow"] = toJson_ProductionPlayableWindow(value.playableWindow);
    }
    if (value.audio.has_value()) {
        obj["audio"] = toJson_ProductionCandidateResultAudio(*value.audio);
    }
    return obj;
}

nlohmann::json toJson(const ProductionCandidateResult& value) { return toJson_ProductionCandidateResult(value); }

StoryboardShotKeyframe fromJson_StoryboardShotKeyframe(const nlohmann::json& obj) {
    StoryboardShotKeyframe out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionSnapshot") {
            if (val.is_object()) {
                out.productionSnapshot = fromJson_ProductionGenerationSnapshot(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionResult") {
            if (val.is_object()) {
                out.productionResult = fromJson_ProductionCandidateResult(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotKeyframe::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "uri") {
            if (val.is_string()) {
                out.uri = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_null()) {
                out.asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotKeyframe(const StoryboardShotKeyframe& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.candidateId.has_value()) {
        obj["candidateId"] = nlohmann::json(*value.candidateId);
    }
    if (value.batchId.has_value()) {
        obj["batchId"] = nlohmann::json(*value.batchId);
    }
    if (value.requestId.has_value()) {
        obj["requestId"] = nlohmann::json(*value.requestId);
    }
    if (value.variationId.has_value()) {
        obj["variationId"] = nlohmann::json(*value.variationId);
    }
    if (value.variationIndex.has_value()) {
        obj["variationIndex"] = nlohmann::json(*value.variationIndex);
    }
    if (value.productionSnapshot.has_value()) {
        obj["productionSnapshot"] = toJson_ProductionGenerationSnapshot(*value.productionSnapshot);
    }
    if (value.productionResult.has_value()) {
        obj["productionResult"] = toJson_ProductionCandidateResult(*value.productionResult);
    }
    if (!value.omittedFields_.test(StoryboardShotKeyframe::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.uri.has_value()) {
        obj["uri"] = nlohmann::json(*value.uri);
    }
    if (value.asset_id.has_value()) {
        if (value.asset_id->value.has_value()) {
            obj["asset_id"] = nlohmann::json(*value.asset_id->value);
        } else {
            obj["asset_id"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotKeyframe& value) { return toJson_StoryboardShotKeyframe(value); }

ClipComposition fromJson_ClipComposition(const nlohmann::json& obj) {
    ClipComposition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "base_asset_id") {
            if (val.is_string()) {
                out.base_asset_id = val.get<std::string>();
                out.omittedFields_.reset(ClipComposition::kOmitted_base_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "edit_ids") {
            if (val.is_array()) {
                out.edit_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(ClipComposition::kOmitted_edit_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ClipComposition(const ClipComposition& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ClipComposition::kOmitted_base_asset_id)) {
        obj["base_asset_id"] = nlohmann::json(value.base_asset_id);
    }
    if (!value.omittedFields_.test(ClipComposition::kOmitted_edit_ids)) {
        obj["edit_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.edit_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const ClipComposition& value) { return toJson_ClipComposition(value); }

StoryboardShotClipTake fromJson_StoryboardShotClipTake(const nlohmann::json& obj) {
    StoryboardShotClipTake out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotClipTake::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "from_asset_id") {
            if (val.is_string()) {
                out.from_asset_id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotClipTake::kOmitted_from_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "note_ids") {
            if (val.is_array()) {
                out.note_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(StoryboardShotClipTake::kOmitted_note_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "still_asset_id") {
            if (val.is_string()) {
                out.still_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotClipTake::kOmitted_direction);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotClipTake(const StoryboardShotClipTake& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardShotClipTake::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardShotClipTake::kOmitted_from_asset_id)) {
        obj["from_asset_id"] = nlohmann::json(value.from_asset_id);
    }
    if (!value.omittedFields_.test(StoryboardShotClipTake::kOmitted_note_ids)) {
        obj["note_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.note_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.still_asset_id.has_value()) {
        obj["still_asset_id"] = nlohmann::json(*value.still_asset_id);
    }
    if (!value.omittedFields_.test(StoryboardShotClipTake::kOmitted_direction)) {
        obj["direction"] = nlohmann::json(value.direction);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotClipTake& value) { return toJson_StoryboardShotClipTake(value); }

StoryboardShotClipCoversItem fromJson_StoryboardShotClipCoversItem(const nlohmann::json& obj) {
    StoryboardShotClipCoversItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shot_id") {
            if (val.is_string()) {
                out.shot_id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotClipCoversItem::kOmitted_shot_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "start_seconds") {
            if (val.is_number()) {
                out.start_seconds = val.get<double>();
                out.omittedFields_.reset(StoryboardShotClipCoversItem::kOmitted_start_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "end_seconds") {
            if (val.is_number()) {
                out.end_seconds = val.get<double>();
                out.omittedFields_.reset(StoryboardShotClipCoversItem::kOmitted_end_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotClipCoversItem(const StoryboardShotClipCoversItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardShotClipCoversItem::kOmitted_shot_id)) {
        obj["shot_id"] = nlohmann::json(value.shot_id);
    }
    if (!value.omittedFields_.test(StoryboardShotClipCoversItem::kOmitted_start_seconds)) {
        obj["start_seconds"] = nlohmann::json(value.start_seconds);
    }
    if (!value.omittedFields_.test(StoryboardShotClipCoversItem::kOmitted_end_seconds)) {
        obj["end_seconds"] = nlohmann::json(value.end_seconds);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotClipCoversItem& value) { return toJson_StoryboardShotClipCoversItem(value); }

StoryboardShotClip fromJson_StoryboardShotClip(const nlohmann::json& obj) {
    StoryboardShotClip out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionSnapshot") {
            if (val.is_object()) {
                out.productionSnapshot = fromJson_ProductionGenerationSnapshot(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionResult") {
            if (val.is_object()) {
                out.productionResult = fromJson_ProductionCandidateResult(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShotClip::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "uri") {
            if (val.is_string()) {
                out.uri = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_null()) {
                out.asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "composed_from") {
            if (val.is_object()) {
                out.composed_from = fromJson_ClipComposition(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "take") {
            if (val.is_object()) {
                out.take = fromJson_StoryboardShotClipTake(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "covers") {
            if (val.is_array()) {
                out.covers = [&]() { std::vector<StoryboardShotClipCoversItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardShotClipCoversItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "waits_for_pick") {
            if (val.is_boolean()) {
                out.waits_for_pick = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShotClip(const StoryboardShotClip& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.candidateId.has_value()) {
        obj["candidateId"] = nlohmann::json(*value.candidateId);
    }
    if (value.batchId.has_value()) {
        obj["batchId"] = nlohmann::json(*value.batchId);
    }
    if (value.requestId.has_value()) {
        obj["requestId"] = nlohmann::json(*value.requestId);
    }
    if (value.variationId.has_value()) {
        obj["variationId"] = nlohmann::json(*value.variationId);
    }
    if (value.variationIndex.has_value()) {
        obj["variationIndex"] = nlohmann::json(*value.variationIndex);
    }
    if (value.productionSnapshot.has_value()) {
        obj["productionSnapshot"] = toJson_ProductionGenerationSnapshot(*value.productionSnapshot);
    }
    if (value.productionResult.has_value()) {
        obj["productionResult"] = toJson_ProductionCandidateResult(*value.productionResult);
    }
    if (!value.omittedFields_.test(StoryboardShotClip::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.uri.has_value()) {
        obj["uri"] = nlohmann::json(*value.uri);
    }
    if (value.asset_id.has_value()) {
        if (value.asset_id->value.has_value()) {
            obj["asset_id"] = nlohmann::json(*value.asset_id->value);
        } else {
            obj["asset_id"] = nullptr;
        }
    }
    if (value.composed_from.has_value()) {
        obj["composed_from"] = toJson_ClipComposition(*value.composed_from);
    }
    if (value.take.has_value()) {
        obj["take"] = toJson_StoryboardShotClipTake(*value.take);
    }
    if (value.covers.has_value()) {
        obj["covers"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.covers)) { a.push_back(toJson_StoryboardShotClipCoversItem(el)); } return a; }();
    }
    if (value.waits_for_pick.has_value()) {
        obj["waits_for_pick"] = nlohmann::json(*value.waits_for_pick);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShotClip& value) { return toJson_StoryboardShotClip(value); }

ClipEditMarkStroke fromJson_ClipEditMarkStroke(const nlohmann::json& obj) {
    ClipEditMarkStroke out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(ClipEditMarkStroke::kOmitted_kind);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "points") {
            if (val.is_array()) {
                out.points = [&]() { std::vector<std::array<double, 2>> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(std::array<double, 2>{el.at(0).get<double>(), el.at(1).get<double>()}); } return v; }();
                out.omittedFields_.reset(ClipEditMarkStroke::kOmitted_points);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ClipEditMarkStroke(const ClipEditMarkStroke& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ClipEditMarkStroke::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(ClipEditMarkStroke::kOmitted_points)) {
        obj["points"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.points)) { a.push_back([&]() { const auto& tup = (el); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); return a; }()); } return a; }();
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    return obj;
}

nlohmann::json toJson(const ClipEditMarkStroke& value) { return toJson_ClipEditMarkStroke(value); }

ClipEditMarkNote fromJson_ClipEditMarkNote(const nlohmann::json& obj) {
    ClipEditMarkNote out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(ClipEditMarkNote::kOmitted_kind);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(ClipEditMarkNote::kOmitted_x);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(ClipEditMarkNote::kOmitted_y);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(ClipEditMarkNote::kOmitted_text);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ClipEditMarkNote(const ClipEditMarkNote& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ClipEditMarkNote::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(ClipEditMarkNote::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(ClipEditMarkNote::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(ClipEditMarkNote::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    return obj;
}

nlohmann::json toJson(const ClipEditMarkNote& value) { return toJson_ClipEditMarkNote(value); }

ClipEditMark fromJson_ClipEditMark(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stroke") {
                return fromJson_ClipEditMarkStroke(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "note") {
                return fromJson_ClipEditMarkNote(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_ClipEditMark(const ClipEditMark& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, ClipEditMarkStroke>) {
            return toJson_ClipEditMarkStroke(item);
        }
        else if constexpr (std::is_same_v<T, ClipEditMarkNote>) {
            return toJson_ClipEditMarkNote(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const ClipEditMark& val) { return toJson_ClipEditMark(val); }

ClipEditModel fromJson_ClipEditModel(const nlohmann::json& obj) {
    ClipEditModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ClipEditModel::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(ClipEditModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ClipEditModel(const ClipEditModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ClipEditModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ClipEditModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    return obj;
}

nlohmann::json toJson(const ClipEditModel& value) { return toJson_ClipEditModel(value); }

ClipEditRun fromJson_ClipEditRun(const nlohmann::json& obj) {
    ClipEditRun out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "request_id") {
            if (val.is_string()) {
                out.request_id = val.get<std::string>();
                out.omittedFields_.reset(ClipEditRun::kOmitted_request_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "started_at") {
            if (val.is_string()) {
                out.started_at = val.get<std::string>();
                out.omittedFields_.reset(ClipEditRun::kOmitted_started_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_asset_id") {
            if (val.is_string()) {
                out.source_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_edit_ids") {
            if (val.is_array()) {
                out.source_edit_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(ClipEditRun::kOmitted_source_edit_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slice_seconds") {
            if (val.is_number()) {
                out.slice_seconds = val.get<double>();
                out.omittedFields_.reset(ClipEditRun::kOmitted_slice_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "offset_seconds") {
            if (val.is_number()) {
                out.offset_seconds = val.get<double>();
                out.omittedFields_.reset(ClipEditRun::kOmitted_offset_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "range_seconds") {
            if (val.is_number()) {
                out.range_seconds = val.get<double>();
                out.omittedFields_.reset(ClipEditRun::kOmitted_range_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "raw_asset_id") {
            if (val.is_string()) {
                out.raw_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ClipEditRun(const ClipEditRun& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ClipEditRun::kOmitted_request_id)) {
        obj["request_id"] = nlohmann::json(value.request_id);
    }
    if (!value.omittedFields_.test(ClipEditRun::kOmitted_started_at)) {
        obj["started_at"] = nlohmann::json(value.started_at);
    }
    if (value.source_asset_id.has_value()) {
        obj["source_asset_id"] = nlohmann::json(*value.source_asset_id);
    }
    if (!value.omittedFields_.test(ClipEditRun::kOmitted_source_edit_ids)) {
        obj["source_edit_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.source_edit_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(ClipEditRun::kOmitted_slice_seconds)) {
        obj["slice_seconds"] = nlohmann::json(value.slice_seconds);
    }
    if (!value.omittedFields_.test(ClipEditRun::kOmitted_offset_seconds)) {
        obj["offset_seconds"] = nlohmann::json(value.offset_seconds);
    }
    if (!value.omittedFields_.test(ClipEditRun::kOmitted_range_seconds)) {
        obj["range_seconds"] = nlohmann::json(value.range_seconds);
    }
    if (value.raw_asset_id.has_value()) {
        obj["raw_asset_id"] = nlohmann::json(*value.raw_asset_id);
    }
    return obj;
}

nlohmann::json toJson(const ClipEditRun& value) { return toJson_ClipEditRun(value); }

ClipEdit fromJson_ClipEdit(const nlohmann::json& obj) {
    ClipEdit out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ClipEdit::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "base_asset_id") {
            if (val.is_string()) {
                out.base_asset_id = val.get<std::string>();
                out.omittedFields_.reset(ClipEdit::kOmitted_base_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "start_seconds") {
            if (val.is_number()) {
                out.start_seconds = val.get<double>();
                out.omittedFields_.reset(ClipEdit::kOmitted_start_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "end_seconds") {
            if (val.is_number()) {
                out.end_seconds = val.get<double>();
                out.omittedFields_.reset(ClipEdit::kOmitted_end_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame_seconds") {
            if (val.is_number()) {
                out.frame_seconds = val.get<double>();
                out.omittedFields_.reset(ClipEdit::kOmitted_frame_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "comment") {
            if (val.is_string()) {
                out.comment = val.get<std::string>();
                out.omittedFields_.reset(ClipEdit::kOmitted_comment);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "marks") {
            if (val.is_array()) {
                out.marks = [&]() { std::vector<ClipEditMark> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ClipEditMark(el)); } return v; }();
                out.omittedFields_.reset(ClipEdit::kOmitted_marks);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "instruction") {
            if (val.is_string()) {
                out.instruction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame_asset_id") {
            if (val.is_null()) {
                out.frame_asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.frame_asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "send_frame") {
            if (val.is_boolean()) {
                out.send_frame = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_object()) {
                out.model = fromJson_ClipEditModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_asset_id") {
            if (val.is_string()) {
                out.source_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "result_asset_id") {
            if (val.is_null()) {
                out.result_asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.result_asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ClipEditStatus(val.get_ref<const std::string&>())) {
                    out.status = *parsed;
                    out.omittedFields_.reset(ClipEdit::kOmitted_status);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "failure_reason") {
            if (val.is_string()) {
                out.failure_reason = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_edit_ids") {
            if (val.is_array()) {
                out.source_edit_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "run") {
            if (val.is_object()) {
                out.run = fromJson_ClipEditRun(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_by") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ClipEditCreatedBy(val.get_ref<const std::string&>())) {
                    out.created_by = *parsed;
                    out.omittedFields_.reset(ClipEdit::kOmitted_created_by);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ClipEdit(const ClipEdit& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_base_asset_id)) {
        obj["base_asset_id"] = nlohmann::json(value.base_asset_id);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_start_seconds)) {
        obj["start_seconds"] = nlohmann::json(value.start_seconds);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_end_seconds)) {
        obj["end_seconds"] = nlohmann::json(value.end_seconds);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_frame_seconds)) {
        obj["frame_seconds"] = nlohmann::json(value.frame_seconds);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_comment)) {
        obj["comment"] = nlohmann::json(value.comment);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_marks)) {
        obj["marks"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.marks)) { a.push_back(toJson_ClipEditMark(el)); } return a; }();
    }
    if (value.instruction.has_value()) {
        obj["instruction"] = nlohmann::json(*value.instruction);
    }
    if (value.frame_asset_id.has_value()) {
        if (value.frame_asset_id->value.has_value()) {
            obj["frame_asset_id"] = nlohmann::json(*value.frame_asset_id->value);
        } else {
            obj["frame_asset_id"] = nullptr;
        }
    }
    if (value.send_frame.has_value()) {
        obj["send_frame"] = nlohmann::json(*value.send_frame);
    }
    if (value.model.has_value()) {
        obj["model"] = toJson_ClipEditModel(*value.model);
    }
    if (value.source_asset_id.has_value()) {
        obj["source_asset_id"] = nlohmann::json(*value.source_asset_id);
    }
    if (value.result_asset_id.has_value()) {
        if (value.result_asset_id->value.has_value()) {
            obj["result_asset_id"] = nlohmann::json(*value.result_asset_id->value);
        } else {
            obj["result_asset_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_status)) {
        obj["status"] = nlohmann::json(std::string(toJsonString(value.status)));
    }
    if (value.failure_reason.has_value()) {
        obj["failure_reason"] = nlohmann::json(*value.failure_reason);
    }
    if (value.source_edit_ids.has_value()) {
        obj["source_edit_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.source_edit_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.run.has_value()) {
        obj["run"] = toJson_ClipEditRun(*value.run);
    }
    if (!value.omittedFields_.test(ClipEdit::kOmitted_created_by)) {
        obj["created_by"] = nlohmann::json(std::string(toJsonString(value.created_by)));
    }
    return obj;
}

nlohmann::json toJson(const ClipEdit& value) { return toJson_ClipEdit(value); }

TakeNote fromJson_TakeNote(const nlohmann::json& obj) {
    TakeNote out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(TakeNote::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "take_asset_id") {
            if (val.is_string()) {
                out.take_asset_id = val.get<std::string>();
                out.omittedFields_.reset(TakeNote::kOmitted_take_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "seconds") {
            if (val.is_number()) {
                out.seconds = val.get<double>();
                out.omittedFields_.reset(TakeNote::kOmitted_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(TakeNote::kOmitted_text);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "marks") {
            if (val.is_array()) {
                out.marks = [&]() { std::vector<ClipEditMark> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ClipEditMark(el)); } return v; }();
                out.omittedFields_.reset(TakeNote::kOmitted_marks);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_by") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_TakeNoteCreatedBy(val.get_ref<const std::string&>())) {
                    out.created_by = *parsed;
                    out.omittedFields_.reset(TakeNote::kOmitted_created_by);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_TakeNote(const TakeNote& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(TakeNote::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(TakeNote::kOmitted_take_asset_id)) {
        obj["take_asset_id"] = nlohmann::json(value.take_asset_id);
    }
    if (!value.omittedFields_.test(TakeNote::kOmitted_seconds)) {
        obj["seconds"] = nlohmann::json(value.seconds);
    }
    if (!value.omittedFields_.test(TakeNote::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    if (!value.omittedFields_.test(TakeNote::kOmitted_marks)) {
        obj["marks"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.marks)) { a.push_back(toJson_ClipEditMark(el)); } return a; }();
    }
    if (!value.omittedFields_.test(TakeNote::kOmitted_created_by)) {
        obj["created_by"] = nlohmann::json(std::string(toJsonString(value.created_by)));
    }
    return obj;
}

nlohmann::json toJson(const TakeNote& value) { return toJson_TakeNote(value); }

ProductionSpeechBindingVoice fromJson_ProductionSpeechBindingVoice(const nlohmann::json& obj) {
    ProductionSpeechBindingVoice out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionSpeechBindingVoice::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionSpeechBindingVoice::kOmitted_model);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_string()) {
                out.voice = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionSpeechBindingVoice::kOmitted_voice);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "settings") {
            if (val.is_object()) {
                out.settings = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionSpeechBindingVoice(const ProductionSpeechBindingVoice& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionSpeechBindingVoice::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(ProductionSpeechBindingVoice::kOmitted_model)) {
        obj["model"] = nlohmann::json(value.model);
    }
    if (!value.omittedFields_.test(ProductionSpeechBindingVoice::kOmitted_voice)) {
        obj["voice"] = nlohmann::json(value.voice);
    }
    if (value.settings.has_value()) {
        obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const ProductionSpeechBindingVoice& value) { return toJson_ProductionSpeechBindingVoice(value); }

ProductionSpeechBinding fromJson_ProductionSpeechBinding(const nlohmann::json& obj) {
    ProductionSpeechBinding out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "script_line_id") {
            if (val.is_string()) {
                out.script_line_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speaker_id") {
            if (val.is_string()) {
                out.speaker_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audio_asset_id") {
            if (val.is_string()) {
                out.audio_asset_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice_id") {
            if (val.is_string()) {
                out.voice_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_object()) {
                out.voice = fromJson_ProductionSpeechBindingVoice(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionSpeechBinding(const ProductionSpeechBinding& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.script_line_id.has_value()) {
        obj["script_line_id"] = nlohmann::json(*value.script_line_id);
    }
    if (value.speaker_id.has_value()) {
        obj["speaker_id"] = nlohmann::json(*value.speaker_id);
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.audio_asset_id.has_value()) {
        obj["audio_asset_id"] = nlohmann::json(*value.audio_asset_id);
    }
    if (value.voice_id.has_value()) {
        obj["voice_id"] = nlohmann::json(*value.voice_id);
    }
    if (value.voice.has_value()) {
        obj["voice"] = toJson_ProductionSpeechBindingVoice(*value.voice);
    }
    return obj;
}

nlohmann::json toJson(const ProductionSpeechBinding& value) { return toJson_ProductionSpeechBinding(value); }

ProductionReferenceBinding fromJson_ProductionReferenceBinding(const nlohmann::json& obj) {
    ProductionReferenceBinding out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(ProductionReferenceBinding::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_string()) {
                out.asset_id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionReferenceBinding::kOmitted_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_id") {
            if (val.is_string()) {
                out.entity_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionReferenceBinding(const ProductionReferenceBinding& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionReferenceBinding::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(ProductionReferenceBinding::kOmitted_asset_id)) {
        obj["asset_id"] = nlohmann::json(value.asset_id);
    }
    if (value.entity_id.has_value()) {
        obj["entity_id"] = nlohmann::json(*value.entity_id);
    }
    if (value.label.has_value()) {
        obj["label"] = nlohmann::json(*value.label);
    }
    return obj;
}

nlohmann::json toJson(const ProductionReferenceBinding& value) { return toJson_ProductionReferenceBinding(value); }

ProductionReference fromJson_ProductionReference(const nlohmann::json& obj) {
    ProductionReference out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "uri") {
            if (val.is_string()) {
                out.uri = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionReference::kOmitted_uri);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "revision") {
            if (val.is_string()) {
                out.revision = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionReference(const ProductionReference& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionReference::kOmitted_uri)) {
        obj["uri"] = nlohmann::json(value.uri);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.revision.has_value()) {
        obj["revision"] = nlohmann::json(*value.revision);
    }
    return obj;
}

nlohmann::json toJson(const ProductionReference& value) { return toJson_ProductionReference(value); }

ProductionProtectedInput fromJson_ProductionProtectedInput(const nlohmann::json& obj) {
    ProductionProtectedInput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(ProductionProtectedInput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionProtectedContentKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(ProductionProtectedInput::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_string()) {
                out.asset_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_id") {
            if (val.is_string()) {
                out.entity_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "value") {
            if (val.is_string()) {
                out.value = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "allowed_transformations") {
            if (val.is_array()) {
                out.allowed_transformations = [&]() { std::vector<ProductionProtectedTransformation> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<ProductionProtectedTransformation>(el, fromJsonString_ProductionProtectedTransformation, "ProductionProtectedTransformation")); } return v; }();
                out.omittedFields_.reset(ProductionProtectedInput::kOmitted_allowed_transformations);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ProductionProtectedInput(const ProductionProtectedInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProductionProtectedInput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ProductionProtectedInput::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (value.asset_id.has_value()) {
        obj["asset_id"] = nlohmann::json(*value.asset_id);
    }
    if (value.entity_id.has_value()) {
        obj["entity_id"] = nlohmann::json(*value.entity_id);
    }
    if (value.value.has_value()) {
        obj["value"] = nlohmann::json(*value.value);
    }
    if (!value.omittedFields_.test(ProductionProtectedInput::kOmitted_allowed_transformations)) {
        obj["allowed_transformations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.allowed_transformations)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const ProductionProtectedInput& value) { return toJson_ProductionProtectedInput(value); }

Production fromJson_Production(const nlohmann::json& obj) {
    Production out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
                out.omittedFields_.reset(Production::kOmitted_schema_version);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "editorial_purpose") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionEditorialPurpose(val.get_ref<const std::string&>())) {
                    out.editorial_purpose = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "visual_treatment") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionVisualTreatment(val.get_ref<const std::string&>())) {
                    out.visual_treatment = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech_mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionSpeechMode(val.get_ref<const std::string&>())) {
                    out.speech_mode = *parsed;
                    out.omittedFields_.reset(Production::kOmitted_speech_mode);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech_binding") {
            if (val.is_object()) {
                out.speech_binding = fromJson_ProductionSpeechBinding(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reference_bindings") {
            if (val.is_array()) {
                out.reference_bindings = [&]() { std::vector<ProductionReferenceBinding> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionReferenceBinding(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "references") {
            if (val.is_array()) {
                out.references = [&]() { std::vector<ProductionReference> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionReference(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "media_strategy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionMediaStrategy(val.get_ref<const std::string&>())) {
                    out.media_strategy = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "protected_inputs") {
            if (val.is_array()) {
                out.protected_inputs = [&]() { std::vector<ProductionProtectedInput> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionProtectedInput(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_ms") {
            if (val.is_number()) {
                out.duration_ms = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech_duration_ms") {
            if (val.is_number()) {
                out.speech_duration_ms = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "local_direction") {
            if (val.is_string()) {
                out.local_direction = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requested_take_count") {
            if (val.is_number()) {
                out.requested_take_count = detail::toInt64(val);
                out.omittedFields_.reset(Production::kOmitted_requested_take_count);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_Production(const Production& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(Production::kOmitted_schema_version)) {
        obj["schema_version"] = nlohmann::json(value.schema_version);
    }
    if (value.editorial_purpose.has_value()) {
        obj["editorial_purpose"] = nlohmann::json(std::string(toJsonString(*value.editorial_purpose)));
    }
    if (value.visual_treatment.has_value()) {
        obj["visual_treatment"] = nlohmann::json(std::string(toJsonString(*value.visual_treatment)));
    }
    if (!value.omittedFields_.test(Production::kOmitted_speech_mode)) {
        obj["speech_mode"] = nlohmann::json(std::string(toJsonString(value.speech_mode)));
    }
    if (value.speech_binding.has_value()) {
        obj["speech_binding"] = toJson_ProductionSpeechBinding(*value.speech_binding);
    }
    if (value.reference_bindings.has_value()) {
        obj["reference_bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_bindings)) { a.push_back(toJson_ProductionReferenceBinding(el)); } return a; }();
    }
    if (value.references.has_value()) {
        obj["references"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.references)) { a.push_back(toJson_ProductionReference(el)); } return a; }();
    }
    if (value.media_strategy.has_value()) {
        obj["media_strategy"] = nlohmann::json(std::string(toJsonString(*value.media_strategy)));
    }
    if (value.protected_inputs.has_value()) {
        obj["protected_inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.protected_inputs)) { a.push_back(toJson_ProductionProtectedInput(el)); } return a; }();
    }
    if (value.duration_ms.has_value()) {
        obj["duration_ms"] = nlohmann::json(*value.duration_ms);
    }
    if (value.speech_duration_ms.has_value()) {
        obj["speech_duration_ms"] = nlohmann::json(*value.speech_duration_ms);
    }
    if (value.local_direction.has_value()) {
        obj["local_direction"] = nlohmann::json(*value.local_direction);
    }
    if (!value.omittedFields_.test(Production::kOmitted_requested_take_count)) {
        obj["requested_take_count"] = nlohmann::json(value.requested_take_count);
    }
    return obj;
}

nlohmann::json toJson(const Production& value) { return toJson_Production(value); }

StoryboardShot fromJson_StoryboardShot(const nlohmann::json& obj) {
    StoryboardShot out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShot::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShot::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "index") {
            if (val.is_number()) {
                out.index = val.get<double>();
                out.omittedFields_.reset(StoryboardShot::kOmitted_index);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShot::kOmitted_action);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "look_preset_ids") {
            if (val.is_array()) {
                out.look_preset_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                out.status = val.get<std::string>();
                out.omittedFields_.reset(StoryboardShot::kOmitted_status);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "failure_reason") {
            if (val.is_string()) {
                out.failure_reason = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slug") {
            if (val.is_string()) {
                out.slug = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "motion") {
            if (val.is_string()) {
                out.motion = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "end_state") {
            if (val.is_string()) {
                out.end_state = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sound") {
            if (val.is_string()) {
                out.sound = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "camera") {
            if (val.is_null()) {
                out.camera = Nullable<StoryboardShotCamera>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.camera = Nullable<StoryboardShotCamera>{fromJson_StoryboardShotCamera(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "graphics") {
            if (val.is_object()) {
                out.graphics = fromJson_StoryboardShotGraphics(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_number()) {
                out.duration_seconds = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "keyframe") {
            if (val.is_null()) {
                out.keyframe = Nullable<StoryboardShotKeyframe>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.keyframe = Nullable<StoryboardShotKeyframe>{fromJson_StoryboardShotKeyframe(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "clip") {
            if (val.is_null()) {
                out.clip = Nullable<StoryboardShotClip>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.clip = Nullable<StoryboardShotClip>{fromJson_StoryboardShotClip(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "keyframe_versions") {
            if (val.is_array()) {
                out.keyframe_versions = [&]() { std::vector<StoryboardShotKeyframe> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardShotKeyframe(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip_versions") {
            if (val.is_array()) {
                out.clip_versions = [&]() { std::vector<StoryboardShotClip> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardShotClip(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip_edits") {
            if (val.is_array()) {
                out.clip_edits = [&]() { std::vector<ClipEdit> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ClipEdit(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "take_notes") {
            if (val.is_array()) {
                out.take_notes = [&]() { std::vector<TakeNote> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_TakeNote(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "still_model") {
            if (val.is_object()) {
                out.still_model = fromJson_ClipEditModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip_model") {
            if (val.is_object()) {
                out.clip_model = fromJson_ClipEditModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "script_line_ids") {
            if (val.is_array()) {
                out.script_line_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "script_text_snapshot") {
            if (val.is_string()) {
                out.script_text_snapshot = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_source") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotDurationSource(val.get_ref<const std::string&>())) {
                    out.duration_source = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "render_mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotRenderMode(val.get_ref<const std::string&>())) {
                    out.render_mode = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scene_id") {
            if (val.is_string()) {
                out.scene_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "production") {
            if (val.is_object()) {
                out.production = fromJson_Production(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardShot(const StoryboardShot& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardShot::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(StoryboardShot::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardShot::kOmitted_index)) {
        obj["index"] = nlohmann::json(value.index);
    }
    if (!value.omittedFields_.test(StoryboardShot::kOmitted_action)) {
        obj["action"] = nlohmann::json(value.action);
    }
    if (value.look_preset_ids.has_value()) {
        obj["look_preset_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.look_preset_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(StoryboardShot::kOmitted_status)) {
        obj["status"] = nlohmann::json(value.status);
    }
    if (value.failure_reason.has_value()) {
        obj["failure_reason"] = nlohmann::json(*value.failure_reason);
    }
    if (value.slug.has_value()) {
        obj["slug"] = nlohmann::json(*value.slug);
    }
    if (value.motion.has_value()) {
        obj["motion"] = nlohmann::json(*value.motion);
    }
    if (value.end_state.has_value()) {
        obj["end_state"] = nlohmann::json(*value.end_state);
    }
    if (value.sound.has_value()) {
        obj["sound"] = nlohmann::json(*value.sound);
    }
    if (value.camera.has_value()) {
        if (value.camera->value.has_value()) {
            obj["camera"] = toJson_StoryboardShotCamera(*value.camera->value);
        } else {
            obj["camera"] = nullptr;
        }
    }
    if (value.graphics.has_value()) {
        obj["graphics"] = toJson_StoryboardShotGraphics(*value.graphics);
    }
    if (value.duration_seconds.has_value()) {
        obj["duration_seconds"] = nlohmann::json(*value.duration_seconds);
    }
    if (value.keyframe.has_value()) {
        if (value.keyframe->value.has_value()) {
            obj["keyframe"] = toJson_StoryboardShotKeyframe(*value.keyframe->value);
        } else {
            obj["keyframe"] = nullptr;
        }
    }
    if (value.clip.has_value()) {
        if (value.clip->value.has_value()) {
            obj["clip"] = toJson_StoryboardShotClip(*value.clip->value);
        } else {
            obj["clip"] = nullptr;
        }
    }
    if (value.keyframe_versions.has_value()) {
        obj["keyframe_versions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.keyframe_versions)) { a.push_back(toJson_StoryboardShotKeyframe(el)); } return a; }();
    }
    if (value.clip_versions.has_value()) {
        obj["clip_versions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.clip_versions)) { a.push_back(toJson_StoryboardShotClip(el)); } return a; }();
    }
    if (value.clip_edits.has_value()) {
        obj["clip_edits"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.clip_edits)) { a.push_back(toJson_ClipEdit(el)); } return a; }();
    }
    if (value.take_notes.has_value()) {
        obj["take_notes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.take_notes)) { a.push_back(toJson_TakeNote(el)); } return a; }();
    }
    if (value.still_model.has_value()) {
        obj["still_model"] = toJson_ClipEditModel(*value.still_model);
    }
    if (value.clip_model.has_value()) {
        obj["clip_model"] = toJson_ClipEditModel(*value.clip_model);
    }
    if (value.script_line_ids.has_value()) {
        obj["script_line_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.script_line_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.script_text_snapshot.has_value()) {
        obj["script_text_snapshot"] = nlohmann::json(*value.script_text_snapshot);
    }
    if (value.duration_source.has_value()) {
        obj["duration_source"] = nlohmann::json(std::string(toJsonString(*value.duration_source)));
    }
    if (value.render_mode.has_value()) {
        obj["render_mode"] = nlohmann::json(std::string(toJsonString(*value.render_mode)));
    }
    if (value.scene_id.has_value()) {
        obj["scene_id"] = nlohmann::json(*value.scene_id);
    }
    if (value.production.has_value()) {
        obj["production"] = toJson_Production(*value.production);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardShot& value) { return toJson_StoryboardShot(value); }

StoryboardMotionDesignTransitionsItem fromJson_StoryboardMotionDesignTransitionsItem(const nlohmann::json& obj) {
    StoryboardMotionDesignTransitionsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from_shot_id") {
            if (val.is_string()) {
                out.from_shot_id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardMotionDesignTransitionsItem::kOmitted_from_shot_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "to_shot_id") {
            if (val.is_string()) {
                out.to_shot_id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardMotionDesignTransitionsItem::kOmitted_to_shot_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardMotionDesignTransitionsItem(const StoryboardMotionDesignTransitionsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardMotionDesignTransitionsItem::kOmitted_from_shot_id)) {
        obj["from_shot_id"] = nlohmann::json(value.from_shot_id);
    }
    if (!value.omittedFields_.test(StoryboardMotionDesignTransitionsItem::kOmitted_to_shot_id)) {
        obj["to_shot_id"] = nlohmann::json(value.to_shot_id);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardMotionDesignTransitionsItem& value) { return toJson_StoryboardMotionDesignTransitionsItem(value); }

StoryboardMotionDesignContinuitiesItem fromJson_StoryboardMotionDesignContinuitiesItem(const nlohmann::json& obj) {
    StoryboardMotionDesignContinuitiesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardMotionDesignContinuitiesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shot_ids") {
            if (val.is_array()) {
                out.shot_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(StoryboardMotionDesignContinuitiesItem::kOmitted_shot_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
                out.omittedFields_.reset(StoryboardMotionDesignContinuitiesItem::kOmitted_direction);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardMotionDesignContinuitiesItem(const StoryboardMotionDesignContinuitiesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardMotionDesignContinuitiesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardMotionDesignContinuitiesItem::kOmitted_shot_ids)) {
        obj["shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shot_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(StoryboardMotionDesignContinuitiesItem::kOmitted_direction)) {
        obj["direction"] = nlohmann::json(value.direction);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardMotionDesignContinuitiesItem& value) { return toJson_StoryboardMotionDesignContinuitiesItem(value); }

StoryboardMotionDesign fromJson_StoryboardMotionDesign(const nlohmann::json& obj) {
    StoryboardMotionDesign out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "transitions") {
            if (val.is_array()) {
                out.transitions = [&]() { std::vector<StoryboardMotionDesignTransitionsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardMotionDesignTransitionsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "continuities") {
            if (val.is_array()) {
                out.continuities = [&]() { std::vector<StoryboardMotionDesignContinuitiesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardMotionDesignContinuitiesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardMotionDesign(const StoryboardMotionDesign& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.transitions.has_value()) {
        obj["transitions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.transitions)) { a.push_back(toJson_StoryboardMotionDesignTransitionsItem(el)); } return a; }();
    }
    if (value.continuities.has_value()) {
        obj["continuities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.continuities)) { a.push_back(toJson_StoryboardMotionDesignContinuitiesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const StoryboardMotionDesign& value) { return toJson_StoryboardMotionDesign(value); }

StoryboardScene fromJson_StoryboardScene(const nlohmann::json& obj) {
    StoryboardScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardScene::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardScene::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slugline") {
            if (val.is_string()) {
                out.slugline = val.get<std::string>();
                out.omittedFields_.reset(StoryboardScene::kOmitted_slugline);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lighting") {
            if (val.is_string()) {
                out.lighting = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "act_id") {
            if (val.is_string()) {
                out.act_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardScene(const StoryboardScene& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardScene::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(StoryboardScene::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardScene::kOmitted_slugline)) {
        obj["slugline"] = nlohmann::json(value.slugline);
    }
    if (value.lighting.has_value()) {
        obj["lighting"] = nlohmann::json(*value.lighting);
    }
    if (value.act_id.has_value()) {
        obj["act_id"] = nlohmann::json(*value.act_id);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardScene& value) { return toJson_StoryboardScene(value); }

StoryboardAct fromJson_StoryboardAct(const nlohmann::json& obj) {
    StoryboardAct out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardAct::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardAct::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(StoryboardAct::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "objective") {
            if (val.is_string()) {
                out.objective = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardAct(const StoryboardAct& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardAct::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(StoryboardAct::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardAct::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (value.objective.has_value()) {
        obj["objective"] = nlohmann::json(*value.objective);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardAct& value) { return toJson_StoryboardAct(value); }

StoryboardScreenplay fromJson_StoryboardScreenplay(const nlohmann::json& obj) {
    StoryboardScreenplay out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardScreenplay::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardScreenplay::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(StoryboardScreenplay::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shots") {
            if (val.is_array()) {
                out.shots = [&]() { std::vector<StoryboardShot> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardShot(el)); } return v; }();
                out.omittedFields_.reset(StoryboardScreenplay::kOmitted_shots);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "script_id") {
            if (val.is_null()) {
                out.script_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.script_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "genre") {
            if (val.is_string()) {
                out.genre = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "motion_design") {
            if (val.is_object()) {
                out.motion_design = fromJson_StoryboardMotionDesign(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scenes") {
            if (val.is_array()) {
                out.scenes = [&]() { std::vector<StoryboardScene> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardScene(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "acts") {
            if (val.is_array()) {
                out.acts = [&]() { std::vector<StoryboardAct> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardAct(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardScreenplay(const StoryboardScreenplay& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardScreenplay::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(StoryboardScreenplay::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardScreenplay::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(StoryboardScreenplay::kOmitted_shots)) {
        obj["shots"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shots)) { a.push_back(toJson_StoryboardShot(el)); } return a; }();
    }
    if (value.script_id.has_value()) {
        if (value.script_id->value.has_value()) {
            obj["script_id"] = nlohmann::json(*value.script_id->value);
        } else {
            obj["script_id"] = nullptr;
        }
    }
    if (value.genre.has_value()) {
        obj["genre"] = nlohmann::json(*value.genre);
    }
    if (value.motion_design.has_value()) {
        obj["motion_design"] = toJson_StoryboardMotionDesign(*value.motion_design);
    }
    if (value.scenes.has_value()) {
        obj["scenes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.scenes)) { a.push_back(toJson_StoryboardScene(el)); } return a; }();
    }
    if (value.acts.has_value()) {
        obj["acts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.acts)) { a.push_back(toJson_StoryboardAct(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const StoryboardScreenplay& value) { return toJson_StoryboardScreenplay(value); }

StoryboardDocumentDirectorModel fromJson_StoryboardDocumentDirectorModel(const nlohmann::json& obj) {
    StoryboardDocumentDirectorModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocumentDirectorModel::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocumentDirectorModel::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocumentDirectorModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardDocumentDirectorModel(const StoryboardDocumentDirectorModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardDocumentDirectorModel::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(StoryboardDocumentDirectorModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardDocumentDirectorModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardDocumentDirectorModel& value) { return toJson_StoryboardDocumentDirectorModel(value); }

StoryboardImportSource fromJson_StoryboardImportSource(const nlohmann::json& obj) {
    StoryboardImportSource out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardImportSourceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(StoryboardImportSource::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "fileName") {
            if (val.is_string()) {
                out.fileName = val.get<std::string>();
                out.omittedFields_.reset(StoryboardImportSource::kOmitted_fileName);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "importedAt") {
            if (val.is_string()) {
                out.importedAt = val.get<std::string>();
                out.omittedFields_.reset(StoryboardImportSource::kOmitted_importedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "preserveWords") {
            if (val.is_boolean()) {
                out.preserveWords = val.get<bool>();
                out.omittedFields_.reset(StoryboardImportSource::kOmitted_preserveWords);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardImportSource(const StoryboardImportSource& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardImportSource::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(StoryboardImportSource::kOmitted_fileName)) {
        obj["fileName"] = nlohmann::json(value.fileName);
    }
    if (!value.omittedFields_.test(StoryboardImportSource::kOmitted_importedAt)) {
        obj["importedAt"] = nlohmann::json(value.importedAt);
    }
    if (!value.omittedFields_.test(StoryboardImportSource::kOmitted_preserveWords)) {
        obj["preserveWords"] = nlohmann::json(value.preserveWords);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardImportSource& value) { return toJson_StoryboardImportSource(value); }

CreativeContextOrigin fromJson_CreativeContextOrigin(const nlohmann::json& obj) {
    CreativeContextOrigin out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "document_id") {
            if (val.is_string()) {
                out.document_id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(CreativeContextOrigin::kOmitted_document_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document_kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_CreativeContextOriginDocumentKind(val.get_ref<const std::string&>())) {
                    out.document_kind = *parsed;
                    out.omittedFields_.reset(CreativeContextOrigin::kOmitted_document_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "authoring_fingerprint") {
            if (val.is_string()) {
                out.authoring_fingerprint = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_CreativeContextOrigin(const CreativeContextOrigin& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(CreativeContextOrigin::kOmitted_document_id)) {
        obj["document_id"] = nlohmann::json(value.document_id);
    }
    if (!value.omittedFields_.test(CreativeContextOrigin::kOmitted_document_kind)) {
        obj["document_kind"] = nlohmann::json(std::string(toJsonString(value.document_kind)));
    }
    if (value.authoring_fingerprint.has_value()) {
        obj["authoring_fingerprint"] = nlohmann::json(*value.authoring_fingerprint);
    }
    return obj;
}

nlohmann::json toJson(const CreativeContextOrigin& value) { return toJson_CreativeContextOrigin(value); }

CreativeContext fromJson_CreativeContext(const nlohmann::json& obj) {
    CreativeContext out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
                out.omittedFields_.reset(CreativeContext::kOmitted_schema_version);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "product_name") {
            if (val.is_string()) {
                out.product_name = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "product_description") {
            if (val.is_string()) {
                out.product_description = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audience") {
            if (val.is_string()) {
                out.audience = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "objective") {
            if (val.is_string()) {
                out.objective = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tone") {
            if (val.is_string()) {
                out.tone = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "approved_claims") {
            if (val.is_array()) {
                out.approved_claims = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "prohibited_claims") {
            if (val.is_array()) {
                out.prohibited_claims = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reference_bindings") {
            if (val.is_array()) {
                out.reference_bindings = [&]() { std::vector<ProductionReferenceBinding> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionReferenceBinding(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = fromJson_CreativeContextOrigin(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_CreativeContext(const CreativeContext& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(CreativeContext::kOmitted_schema_version)) {
        obj["schema_version"] = nlohmann::json(value.schema_version);
    }
    if (value.product_name.has_value()) {
        obj["product_name"] = nlohmann::json(*value.product_name);
    }
    if (value.product_description.has_value()) {
        obj["product_description"] = nlohmann::json(*value.product_description);
    }
    if (value.audience.has_value()) {
        obj["audience"] = nlohmann::json(*value.audience);
    }
    if (value.objective.has_value()) {
        obj["objective"] = nlohmann::json(*value.objective);
    }
    if (value.tone.has_value()) {
        obj["tone"] = nlohmann::json(*value.tone);
    }
    if (value.approved_claims.has_value()) {
        obj["approved_claims"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.approved_claims)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.prohibited_claims.has_value()) {
        obj["prohibited_claims"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.prohibited_claims)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.reference_bindings.has_value()) {
        obj["reference_bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_bindings)) { a.push_back(toJson_ProductionReferenceBinding(el)); } return a; }();
    }
    if (value.origin.has_value()) {
        obj["origin"] = toJson_CreativeContextOrigin(*value.origin);
    }
    return obj;
}

nlohmann::json toJson(const CreativeContext& value) { return toJson_CreativeContext(value); }

StoryboardBeat fromJson_StoryboardBeat(const nlohmann::json& obj) {
    StoryboardBeat out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardBeat::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
                out.omittedFields_.reset(StoryboardBeat::kOmitted_label);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "line") {
            if (val.is_string()) {
                out.line = val.get<std::string>();
                out.omittedFields_.reset(StoryboardBeat::kOmitted_line);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_number()) {
                out.duration_seconds = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_ids") {
            if (val.is_array()) {
                out.entity_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shot_id") {
            if (val.is_null()) {
                out.shot_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.shot_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardBeat(const StoryboardBeat& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardBeat::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardBeat::kOmitted_label)) {
        obj["label"] = nlohmann::json(value.label);
    }
    if (!value.omittedFields_.test(StoryboardBeat::kOmitted_line)) {
        obj["line"] = nlohmann::json(value.line);
    }
    if (value.duration_seconds.has_value()) {
        obj["duration_seconds"] = nlohmann::json(*value.duration_seconds);
    }
    if (value.entity_ids.has_value()) {
        obj["entity_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.entity_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.shot_id.has_value()) {
        if (value.shot_id->value.has_value()) {
            obj["shot_id"] = nlohmann::json(*value.shot_id->value);
        } else {
            obj["shot_id"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const StoryboardBeat& value) { return toJson_StoryboardBeat(value); }

OneTakeDirectionModel fromJson_OneTakeDirectionModel(const nlohmann::json& obj) {
    OneTakeDirectionModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(OneTakeDirectionModel::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(OneTakeDirectionModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OneTakeDirectionModel(const OneTakeDirectionModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OneTakeDirectionModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(OneTakeDirectionModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    return obj;
}

nlohmann::json toJson(const OneTakeDirectionModel& value) { return toJson_OneTakeDirectionModel(value); }

OneTakeDirection fromJson_OneTakeDirection(const nlohmann::json& obj) {
    OneTakeDirection out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = val.get<std::string>();
                out.omittedFields_.reset(OneTakeDirection::kOmitted_prompt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_null()) {
                out.duration_seconds = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.duration_seconds = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "aspect_ratio") {
            if (val.is_null()) {
                out.aspect_ratio = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.aspect_ratio = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "resolution") {
            if (val.is_null()) {
                out.resolution = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.resolution = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "model") {
            if (val.is_null()) {
                out.model = Nullable<OneTakeDirectionModel>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.model = Nullable<OneTakeDirectionModel>{fromJson_OneTakeDirectionModel(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "reference_source") {
            if (val.is_null()) {
                out.reference_source = Nullable<OneTakeDirectionReferenceSource>{std::nullopt};
            } else {
                if (val.is_string()) {
                    if (const auto parsed = fromJsonString_OneTakeDirectionReferenceSource(val.get_ref<const std::string&>())) {
                        out.reference_source = Nullable<OneTakeDirectionReferenceSource>{*parsed};
                    } else {
                        out.extras[key] = fromJson_OpaqueJson(val);
                    }
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OneTakeDirection(const OneTakeDirection& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OneTakeDirection::kOmitted_prompt)) {
        obj["prompt"] = nlohmann::json(value.prompt);
    }
    if (value.duration_seconds.has_value()) {
        if (value.duration_seconds->value.has_value()) {
            obj["duration_seconds"] = nlohmann::json(*value.duration_seconds->value);
        } else {
            obj["duration_seconds"] = nullptr;
        }
    }
    if (value.aspect_ratio.has_value()) {
        if (value.aspect_ratio->value.has_value()) {
            obj["aspect_ratio"] = nlohmann::json(*value.aspect_ratio->value);
        } else {
            obj["aspect_ratio"] = nullptr;
        }
    }
    if (value.resolution.has_value()) {
        if (value.resolution->value.has_value()) {
            obj["resolution"] = nlohmann::json(*value.resolution->value);
        } else {
            obj["resolution"] = nullptr;
        }
    }
    if (value.model.has_value()) {
        if (value.model->value.has_value()) {
            obj["model"] = toJson_OneTakeDirectionModel(*value.model->value);
        } else {
            obj["model"] = nullptr;
        }
    }
    if (value.reference_source.has_value()) {
        if (value.reference_source->value.has_value()) {
            obj["reference_source"] = nlohmann::json(std::string(toJsonString(*value.reference_source->value)));
        } else {
            obj["reference_source"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const OneTakeDirection& value) { return toJson_OneTakeDirection(value); }

SceneClipDirection fromJson_SceneClipDirection(const nlohmann::json& obj) {
    SceneClipDirection out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = val.get<std::string>();
                out.omittedFields_.reset(SceneClipDirection::kOmitted_prompt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_null()) {
                out.duration_seconds = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.duration_seconds = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "aspect_ratio") {
            if (val.is_null()) {
                out.aspect_ratio = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.aspect_ratio = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "resolution") {
            if (val.is_null()) {
                out.resolution = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.resolution = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "model") {
            if (val.is_null()) {
                out.model = Nullable<OneTakeDirectionModel>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.model = Nullable<OneTakeDirectionModel>{fromJson_OneTakeDirectionModel(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "reference_source") {
            if (val.is_null()) {
                out.reference_source = Nullable<OneTakeDirectionReferenceSource>{std::nullopt};
            } else {
                if (val.is_string()) {
                    if (const auto parsed = fromJsonString_OneTakeDirectionReferenceSource(val.get_ref<const std::string&>())) {
                        out.reference_source = Nullable<OneTakeDirectionReferenceSource>{*parsed};
                    } else {
                        out.extras[key] = fromJson_OpaqueJson(val);
                    }
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(SceneClipDirection::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shot_ids") {
            if (val.is_array()) {
                out.shot_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(SceneClipDirection::kOmitted_shot_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reference_shot_ids") {
            if (val.is_null()) {
                out.reference_shot_ids = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.reference_shot_ids = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "reference_entity_ids") {
            if (val.is_null()) {
                out.reference_entity_ids = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.reference_entity_ids = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_SceneClipDirection(const SceneClipDirection& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SceneClipDirection::kOmitted_prompt)) {
        obj["prompt"] = nlohmann::json(value.prompt);
    }
    if (value.duration_seconds.has_value()) {
        if (value.duration_seconds->value.has_value()) {
            obj["duration_seconds"] = nlohmann::json(*value.duration_seconds->value);
        } else {
            obj["duration_seconds"] = nullptr;
        }
    }
    if (value.aspect_ratio.has_value()) {
        if (value.aspect_ratio->value.has_value()) {
            obj["aspect_ratio"] = nlohmann::json(*value.aspect_ratio->value);
        } else {
            obj["aspect_ratio"] = nullptr;
        }
    }
    if (value.resolution.has_value()) {
        if (value.resolution->value.has_value()) {
            obj["resolution"] = nlohmann::json(*value.resolution->value);
        } else {
            obj["resolution"] = nullptr;
        }
    }
    if (value.model.has_value()) {
        if (value.model->value.has_value()) {
            obj["model"] = toJson_OneTakeDirectionModel(*value.model->value);
        } else {
            obj["model"] = nullptr;
        }
    }
    if (value.reference_source.has_value()) {
        if (value.reference_source->value.has_value()) {
            obj["reference_source"] = nlohmann::json(std::string(toJsonString(*value.reference_source->value)));
        } else {
            obj["reference_source"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(SceneClipDirection::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(SceneClipDirection::kOmitted_shot_ids)) {
        obj["shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shot_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.reference_shot_ids.has_value()) {
        if (value.reference_shot_ids->value.has_value()) {
            obj["reference_shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_shot_ids->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["reference_shot_ids"] = nullptr;
        }
    }
    if (value.reference_entity_ids.has_value()) {
        if (value.reference_entity_ids->value.has_value()) {
            obj["reference_entity_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_entity_ids->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["reference_entity_ids"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const SceneClipDirection& value) { return toJson_SceneClipDirection(value); }

SceneClipClaim fromJson_SceneClipClaim(const nlohmann::json& obj) {
    SceneClipClaim out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "claim_id") {
            if (val.is_string()) {
                out.claim_id = val.get<std::string>();
                out.omittedFields_.reset(SceneClipClaim::kOmitted_claim_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "owner_shot_id") {
            if (val.is_string()) {
                out.owner_shot_id = val.get<std::string>();
                out.omittedFields_.reset(SceneClipClaim::kOmitted_owner_shot_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shot_ids") {
            if (val.is_array()) {
                out.shot_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(SceneClipClaim::kOmitted_shot_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "claimed_at") {
            if (val.is_number()) {
                out.claimed_at = val.get<double>();
                out.omittedFields_.reset(SceneClipClaim::kOmitted_claimed_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lease_until") {
            if (val.is_number()) {
                out.lease_until = val.get<double>();
                out.omittedFields_.reset(SceneClipClaim::kOmitted_lease_until);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_SceneClipClaim(const SceneClipClaim& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SceneClipClaim::kOmitted_claim_id)) {
        obj["claim_id"] = nlohmann::json(value.claim_id);
    }
    if (!value.omittedFields_.test(SceneClipClaim::kOmitted_owner_shot_id)) {
        obj["owner_shot_id"] = nlohmann::json(value.owner_shot_id);
    }
    if (!value.omittedFields_.test(SceneClipClaim::kOmitted_shot_ids)) {
        obj["shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shot_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(SceneClipClaim::kOmitted_claimed_at)) {
        obj["claimed_at"] = nlohmann::json(value.claimed_at);
    }
    if (!value.omittedFields_.test(SceneClipClaim::kOmitted_lease_until)) {
        obj["lease_until"] = nlohmann::json(value.lease_until);
    }
    return obj;
}

nlohmann::json toJson(const SceneClipClaim& value) { return toJson_SceneClipClaim(value); }

StoryboardDocument fromJson_StoryboardDocument(const nlohmann::json& obj) {
    StoryboardDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "screenplay") {
            if (val.is_null()) {
                out.screenplay = std::nullopt;
                out.omittedFields_.reset(StoryboardDocument::kOmitted_screenplay);
            } else {
                if (val.is_object()) {
                    out.screenplay = fromJson_StoryboardScreenplay(val);
                    out.omittedFields_.reset(StoryboardDocument::kOmitted_screenplay);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "shots") {
            if (val.is_array()) {
                out.shots = [&]() { std::vector<StoryboardShot> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardShot(el)); } return v; }();
                out.omittedFields_.reset(StoryboardDocument::kOmitted_shots);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "brief") {
            if (val.is_string()) {
                out.brief = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocument::kOmitted_brief);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "style") {
            if (val.is_string()) {
                out.style = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocument::kOmitted_style);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entityIds") {
            if (val.is_array()) {
                out.entityIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(StoryboardDocument::kOmitted_entityIds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "look_preset_ids") {
            if (val.is_array()) {
                out.look_preset_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "aspectRatio") {
            if (val.is_string()) {
                out.aspectRatio = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocument::kOmitted_aspectRatio);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "setupStage") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardSetupStage(val.get_ref<const std::string&>())) {
                    out.setupStage = *parsed;
                    out.omittedFields_.reset(StoryboardDocument::kOmitted_setupStage);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "genre") {
            if (val.is_string()) {
                out.genre = val.get<std::string>();
                out.omittedFields_.reset(StoryboardDocument::kOmitted_genre);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "directorModel") {
            if (val.is_null()) {
                out.directorModel = std::nullopt;
                out.omittedFields_.reset(StoryboardDocument::kOmitted_directorModel);
            } else {
                if (val.is_object()) {
                    out.directorModel = fromJson_StoryboardDocumentDirectorModel(val);
                    out.omittedFields_.reset(StoryboardDocument::kOmitted_directorModel);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "imageModel") {
            if (val.is_null()) {
                out.imageModel = std::nullopt;
                out.omittedFields_.reset(StoryboardDocument::kOmitted_imageModel);
            } else {
                if (val.is_object()) {
                    out.imageModel = fromJson_StoryboardDocumentDirectorModel(val);
                    out.omittedFields_.reset(StoryboardDocument::kOmitted_imageModel);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "videoModel") {
            if (val.is_null()) {
                out.videoModel = std::nullopt;
                out.omittedFields_.reset(StoryboardDocument::kOmitted_videoModel);
            } else {
                if (val.is_object()) {
                    out.videoModel = fromJson_StoryboardDocumentDirectorModel(val);
                    out.omittedFields_.reset(StoryboardDocument::kOmitted_videoModel);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "templateId") {
            if (val.is_null()) {
                out.templateId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.templateId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "recastKey") {
            if (val.is_null()) {
                out.recastKey = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.recastKey = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "importSource") {
            if (val.is_null()) {
                out.importSource = Nullable<StoryboardImportSource>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.importSource = Nullable<StoryboardImportSource>{fromJson_StoryboardImportSource(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "setupShotCount") {
            if (val.is_number()) {
                out.setupShotCount = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "setupDirectedFrom") {
            if (val.is_null()) {
                out.setupDirectedFrom = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.setupDirectedFrom = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "creative_context") {
            if (val.is_object()) {
                out.creative_context = fromJson_CreativeContext(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "beats") {
            if (val.is_array()) {
                out.beats = [&]() { std::vector<StoryboardBeat> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_StoryboardBeat(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "one_take") {
            if (val.is_object()) {
                out.one_take = fromJson_OneTakeDirection(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scene_clips") {
            if (val.is_array()) {
                out.scene_clips = [&]() { std::vector<SceneClipDirection> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_SceneClipDirection(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scene_clip_claims") {
            if (val.is_array()) {
                out.scene_clip_claims = [&]() { std::vector<SceneClipClaim> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_SceneClipClaim(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardDocument(const StoryboardDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_screenplay)) {
        if (value.screenplay.has_value()) {
            obj["screenplay"] = toJson_StoryboardScreenplay(*value.screenplay);
        } else {
            obj["screenplay"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_shots)) {
        obj["shots"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shots)) { a.push_back(toJson_StoryboardShot(el)); } return a; }();
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_brief)) {
        obj["brief"] = nlohmann::json(value.brief);
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_style)) {
        obj["style"] = nlohmann::json(value.style);
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_entityIds)) {
        obj["entityIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entityIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.look_preset_ids.has_value()) {
        obj["look_preset_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.look_preset_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_aspectRatio)) {
        obj["aspectRatio"] = nlohmann::json(value.aspectRatio);
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_setupStage)) {
        obj["setupStage"] = nlohmann::json(std::string(toJsonString(value.setupStage)));
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_genre)) {
        obj["genre"] = nlohmann::json(value.genre);
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_directorModel)) {
        if (value.directorModel.has_value()) {
            obj["directorModel"] = toJson_StoryboardDocumentDirectorModel(*value.directorModel);
        } else {
            obj["directorModel"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_imageModel)) {
        if (value.imageModel.has_value()) {
            obj["imageModel"] = toJson_StoryboardDocumentDirectorModel(*value.imageModel);
        } else {
            obj["imageModel"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(StoryboardDocument::kOmitted_videoModel)) {
        if (value.videoModel.has_value()) {
            obj["videoModel"] = toJson_StoryboardDocumentDirectorModel(*value.videoModel);
        } else {
            obj["videoModel"] = nullptr;
        }
    }
    if (value.templateId.has_value()) {
        if (value.templateId->value.has_value()) {
            obj["templateId"] = nlohmann::json(*value.templateId->value);
        } else {
            obj["templateId"] = nullptr;
        }
    }
    if (value.recastKey.has_value()) {
        if (value.recastKey->value.has_value()) {
            obj["recastKey"] = nlohmann::json(*value.recastKey->value);
        } else {
            obj["recastKey"] = nullptr;
        }
    }
    if (value.importSource.has_value()) {
        if (value.importSource->value.has_value()) {
            obj["importSource"] = toJson_StoryboardImportSource(*value.importSource->value);
        } else {
            obj["importSource"] = nullptr;
        }
    }
    if (value.setupShotCount.has_value()) {
        obj["setupShotCount"] = nlohmann::json(*value.setupShotCount);
    }
    if (value.setupDirectedFrom.has_value()) {
        if (value.setupDirectedFrom->value.has_value()) {
            obj["setupDirectedFrom"] = nlohmann::json(*value.setupDirectedFrom->value);
        } else {
            obj["setupDirectedFrom"] = nullptr;
        }
    }
    if (value.creative_context.has_value()) {
        obj["creative_context"] = toJson_CreativeContext(*value.creative_context);
    }
    if (value.beats.has_value()) {
        obj["beats"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.beats)) { a.push_back(toJson_StoryboardBeat(el)); } return a; }();
    }
    if (value.one_take.has_value()) {
        obj["one_take"] = toJson_OneTakeDirection(*value.one_take);
    }
    if (value.scene_clips.has_value()) {
        obj["scene_clips"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.scene_clips)) { a.push_back(toJson_SceneClipDirection(el)); } return a; }();
    }
    if (value.scene_clip_claims.has_value()) {
        obj["scene_clip_claims"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.scene_clip_claims)) { a.push_back(toJson_SceneClipClaim(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const StoryboardDocument& value) { return toJson_StoryboardDocument(value); }

StoryboardResponse fromJson_StoryboardResponse(const nlohmann::json& obj) {
    StoryboardResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(StoryboardResponse::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(StoryboardResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_StoryboardDocument(val);
                out.omittedFields_.reset(StoryboardResponse::kOmitted_document);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timelineId") {
            if (val.is_string()) {
                out.timelineId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(StoryboardResponse::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(StoryboardResponse::kOmitted_updatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardResponse(const StoryboardResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardResponse::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(StoryboardResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(StoryboardResponse::kOmitted_document)) {
        obj["document"] = toJson_StoryboardDocument(value.document);
    }
    if (value.timelineId.has_value()) {
        obj["timelineId"] = nlohmann::json(*value.timelineId);
    }
    if (!value.omittedFields_.test(StoryboardResponse::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(StoryboardResponse::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardResponse& value) { return toJson_StoryboardResponse(value); }

StoryboardListItem fromJson_StoryboardListItem(const nlohmann::json& obj) {
    StoryboardListItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardListItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(StoryboardListItem::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(StoryboardListItem::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shotCount") {
            if (val.is_number()) {
                out.shotCount = val.get<double>();
                out.omittedFields_.reset(StoryboardListItem::kOmitted_shotCount);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(StoryboardListItem::kOmitted_updatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardListItem(const StoryboardListItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardListItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardListItem::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(StoryboardListItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(StoryboardListItem::kOmitted_shotCount)) {
        obj["shotCount"] = nlohmann::json(value.shotCount);
    }
    if (!value.omittedFields_.test(StoryboardListItem::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardListItem& value) { return toJson_StoryboardListItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemCamera fromJson_PatchStoryboardInputDocumentScreenplayShotsItemCamera(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemCamera out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "framing") {
            if (val.is_string()) {
                out.framing = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lens") {
            if (val.is_string()) {
                out.lens = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "angle") {
            if (val.is_string()) {
                out.angle = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "movement") {
            if (val.is_string()) {
                out.movement = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "equipment") {
            if (val.is_string()) {
                out.equipment = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "preset_ids") {
            if (val.is_array()) {
                out.preset_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemCamera(const PatchStoryboardInputDocumentScreenplayShotsItemCamera& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.framing.has_value()) {
        obj["framing"] = nlohmann::json(*value.framing);
    }
    if (value.lens.has_value()) {
        obj["lens"] = nlohmann::json(*value.lens);
    }
    if (value.angle.has_value()) {
        obj["angle"] = nlohmann::json(*value.angle);
    }
    if (value.movement.has_value()) {
        obj["movement"] = nlohmann::json(*value.movement);
    }
    if (value.equipment.has_value()) {
        obj["equipment"] = nlohmann::json(*value.equipment);
    }
    if (value.preset_ids.has_value()) {
        obj["preset_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.preset_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemCamera& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemCamera(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsFrameAlignX(val.get_ref<const std::string&>())) {
                    out.x = *parsed;
                }
            }
        }
        else if (key == "y") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsFrameAlignY(val.get_ref<const std::string&>())) {
                    out.y = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(std::string(toJsonString(*value.x)));
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(std::string(toJsonString(*value.y)));
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "box") {
            if ((val.is_array() && val.size() == 4)) {
                out.box = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame::kOmitted_box);
            }
        }
        else if (key == "fit") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsFrameFit(val.get_ref<const std::string&>())) {
                    out.fit = *parsed;
                }
            }
        }
        else if (key == "align") {
            if (val.is_object()) {
                out.align = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign(val);
            }
        }
        else if (key == "clip") {
            if (val.is_boolean()) {
                out.clip = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame::kOmitted_box)) {
        obj["box"] = [&]() { const auto& tup = (value.box); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (value.fit.has_value()) {
        obj["fit"] = nlohmann::json(std::string(toJsonString(*value.fit)));
    }
    if (value.align.has_value()) {
        obj["align"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrameAlign(*value.align);
    }
    if (value.clip.has_value()) {
        obj["clip"] = nlohmann::json(*value.clip);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight(const nlohmann::json& val) {
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, int64_t>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
            }
        }
        else if (key == "weight") {
            out.weight = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight(val);
        }
        else if (key == "align") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_GraphicsTypographyAlign(val.get_ref<const std::string&>())) {
                    out.align = *parsed;
                }
            }
        }
        else if (key == "maxLines") {
            if (val.is_number()) {
                out.maxLines = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.size.has_value()) {
        obj["size"] = nlohmann::json(*value.size);
    }
    if (value.weight.has_value()) {
        obj["weight"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypographyWeight(*value.weight);
    }
    if (value.align.has_value()) {
        obj["align"] = nlohmann::json(std::string(toJsonString(*value.align)));
    }
    if (value.maxLines.has_value()) {
        obj["maxLines"] = nlohmann::json(*value.maxLines);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
            }
        }
        else if (key == "scale") {
            if (val.is_number()) {
                out.scale = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(*value.x);
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(*value.y);
    }
    if (value.scale.has_value()) {
        obj["scale"] = nlohmann::json(*value.scale);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "fill") {
            if (val.is_string()) {
                out.fill = val.get<std::string>();
            }
        }
        else if (key == "stroke") {
            if (val.is_string()) {
                out.stroke = val.get<std::string>();
            }
        }
        else if (key == "strokeWidth") {
            if (val.is_number()) {
                out.strokeWidth = val.get<double>();
            }
        }
        else if (key == "cornerRadius") {
            if (val.is_number()) {
                out.cornerRadius = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.fill.has_value()) {
        obj["fill"] = nlohmann::json(*value.fill);
    }
    if (value.stroke.has_value()) {
        obj["stroke"] = nlohmann::json(*value.stroke);
    }
    if (value.strokeWidth.has_value()) {
        obj["strokeWidth"] = nlohmann::json(*value.strokeWidth);
    }
    if (value.cornerRadius.has_value()) {
        obj["cornerRadius"] = nlohmann::json(*value.cornerRadius);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotGraphicsElementKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "role") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotGraphicsElementRole(val.get_ref<const std::string&>())) {
                    out.role = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_string()) {
                out.asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_id") {
            if (val.is_string()) {
                out.entity_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "protected_input_id") {
            if (val.is_string()) {
                out.protected_input_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "typography") {
            if (val.is_object()) {
                out.typography = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lock") {
            if (val.is_array()) {
                out.lock = [&]() { std::vector<StoryboardShotGraphicsElementLockItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<StoryboardShotGraphicsElementLockItem>(el, fromJsonString_StoryboardShotGraphicsElementLockItem, "StoryboardShotGraphicsElementLockItem")); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "limits") {
            if (val.is_object()) {
                out.limits = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "style") {
            if (val.is_object()) {
                out.style = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (value.role.has_value()) {
        obj["role"] = nlohmann::json(std::string(toJsonString(*value.role)));
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.asset_id.has_value()) {
        obj["asset_id"] = nlohmann::json(*value.asset_id);
    }
    if (value.entity_id.has_value()) {
        obj["entity_id"] = nlohmann::json(*value.entity_id);
    }
    if (value.protected_input_id.has_value()) {
        obj["protected_input_id"] = nlohmann::json(*value.protected_input_id);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemFrame(*value.frame);
    }
    if (value.typography.has_value()) {
        obj["typography"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemTypography(*value.typography);
    }
    if (value.lock.has_value()) {
        obj["lock"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.lock)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    if (value.limits.has_value()) {
        obj["limits"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemLimits(*value.limits);
    }
    if (value.style.has_value()) {
        obj["style"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItemStyle(*value.style);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemGraphics fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphics(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemGraphics out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotGraphicsMode(val.get_ref<const std::string&>())) {
                    out.mode = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "elements") {
            if (val.is_array()) {
                out.elements = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "review_rules") {
            if (val.is_array()) {
                out.review_rules = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphics(const PatchStoryboardInputDocumentScreenplayShotsItemGraphics& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.mode.has_value()) {
        obj["mode"] = nlohmann::json(std::string(toJsonString(*value.mode)));
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.elements.has_value()) {
        obj["elements"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.elements)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphicsElementsItem(el)); } return a; }();
    }
    if (value.review_rules.has_value()) {
        obj["review_rules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.review_rules)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemGraphics& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphics(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem::kOmitted_kind);
                }
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem::kOmitted_assetId);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "descriptor") {
            if (val.is_string()) {
                out.descriptor = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem::kOmitted_descriptor);
            }
        }
        else if (key == "revision") {
            if (val.is_string()) {
                out.revision = detail::trimString(val.get_ref<const std::string&>());
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem::kOmitted_descriptor)) {
        obj["descriptor"] = nlohmann::json(value.descriptor);
    }
    if (value.revision.has_value()) {
        obj["revision"] = nlohmann::json(*value.revision);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "text") {
            if (val.is_string()) {
                out.text = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_object()) {
                out.voice = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audioAssetId") {
            if (val.is_string()) {
                out.audioAssetId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scriptLineId") {
            if (val.is_string()) {
                out.scriptLineId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speakerId") {
            if (val.is_string()) {
                out.speakerId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "takeId") {
            if (val.is_string()) {
                out.takeId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.voice.has_value()) {
        obj["voice"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.voice)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.audioAssetId.has_value()) {
        obj["audioAssetId"] = nlohmann::json(*value.audioAssetId);
    }
    if (value.scriptId.has_value()) {
        obj["scriptId"] = nlohmann::json(*value.scriptId);
    }
    if (value.scriptLineId.has_value()) {
        obj["scriptLineId"] = nlohmann::json(*value.scriptLineId);
    }
    if (value.speakerId.has_value()) {
        obj["speakerId"] = nlohmann::json(*value.speakerId);
    }
    if (value.takeId.has_value()) {
        obj["takeId"] = nlohmann::json(*value.takeId);
    }
    if (value.durationMs.has_value()) {
        obj["durationMs"] = nlohmann::json(*value.durationMs);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "startMs") {
            if (val.is_number()) {
                out.startMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow::kOmitted_startMs);
            }
        }
        else if (key == "endMs") {
            if (val.is_number()) {
                out.endMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow::kOmitted_endMs);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow::kOmitted_startMs)) {
        obj["startMs"] = nlohmann::json(value.startMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow::kOmitted_endMs)) {
        obj["endMs"] = nlohmann::json(value.endMs);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sequenceId") {
            if (val.is_string()) {
                out.sequenceId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sequenceId);
            }
        }
        else if (key == "clipId") {
            if (val.is_string()) {
                out.clipId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_clipId);
            }
        }
        else if (key == "sourceAssetId") {
            if (val.is_string()) {
                out.sourceAssetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sourceAssetId);
            }
        }
        else if (key == "sourceTakeId") {
            if (val.is_string()) {
                out.sourceTakeId = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "sourceStartMs") {
            if (val.is_number()) {
                out.sourceStartMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sourceStartMs);
            }
        }
        else if (key == "sourceEndMs") {
            if (val.is_number()) {
                out.sourceEndMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sourceEndMs);
            }
        }
        else if (key == "timelineStartMs") {
            if (val.is_number()) {
                out.timelineStartMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_timelineStartMs);
            }
        }
        else if (key == "timelineDurationMs") {
            if (val.is_number()) {
                out.timelineDurationMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_timelineDurationMs);
            }
        }
        else if (key == "speedMultiplier") {
            if (val.is_number()) {
                out.speedMultiplier = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_speedMultiplier);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sequenceId)) {
        obj["sequenceId"] = nlohmann::json(value.sequenceId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_clipId)) {
        obj["clipId"] = nlohmann::json(value.clipId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sourceAssetId)) {
        obj["sourceAssetId"] = nlohmann::json(value.sourceAssetId);
    }
    if (value.sourceTakeId.has_value()) {
        obj["sourceTakeId"] = nlohmann::json(*value.sourceTakeId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sourceStartMs)) {
        obj["sourceStartMs"] = nlohmann::json(value.sourceStartMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_sourceEndMs)) {
        obj["sourceEndMs"] = nlohmann::json(value.sourceEndMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_timelineStartMs)) {
        obj["timelineStartMs"] = nlohmann::json(value.timelineStartMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_timelineDurationMs)) {
        obj["timelineDurationMs"] = nlohmann::json(value.timelineDurationMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext::kOmitted_speedMultiplier)) {
        obj["speedMultiplier"] = nlohmann::json(value.speedMultiplier);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_schemaVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_batchId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_requestId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_candidateId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_variationId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_variationIndex);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "destinationKind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionDestinationKind(val.get_ref<const std::string&>())) {
                    out.destinationKind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_destinationKind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "destinationId") {
            if (val.is_string()) {
                out.destinationId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_destinationId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "ownerId") {
            if (val.is_string()) {
                out.ownerId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "documentId") {
            if (val.is_string()) {
                out.documentId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "targetVersion") {
            if (val.is_number()) {
                out.targetVersion = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "originatingBeatId") {
            if (val.is_string()) {
                out.originatingBeatId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "originatingShotId") {
            if (val.is_string()) {
                out.originatingShotId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "operation") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionOperation(val.get_ref<const std::string&>())) {
                    out.operation = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_operation);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "authoringFingerprint") {
            if (val.is_string()) {
                out.authoringFingerprint = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entityIds") {
            if (val.is_array()) {
                out.entityIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "referenceAssetIds") {
            if (val.is_array()) {
                out.referenceAssetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "references") {
            if (val.is_array()) {
                out.references = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requiredCapabilities") {
            if (val.is_array()) {
                out.requiredCapabilities = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "executionRoute") {
            if (val.is_string()) {
                out.executionRoute = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech") {
            if (val.is_object()) {
                out.speech = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parameters") {
            if (val.is_object()) {
                out.parameters = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "outputFormat") {
            if (val.is_string()) {
                out.outputFormat = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestedDurationMs") {
            if (val.is_number()) {
                out.requestedDurationMs = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "playableWindow") {
            if (val.is_object()) {
                out.playableWindow = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parentTakeId") {
            if (val.is_string()) {
                out.parentTakeId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceContext") {
            if (val.is_object()) {
                out.sourceContext = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_batchId)) {
        obj["batchId"] = nlohmann::json(value.batchId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_requestId)) {
        obj["requestId"] = nlohmann::json(value.requestId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_candidateId)) {
        obj["candidateId"] = nlohmann::json(value.candidateId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_variationId)) {
        obj["variationId"] = nlohmann::json(value.variationId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_variationIndex)) {
        obj["variationIndex"] = nlohmann::json(value.variationIndex);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_destinationKind)) {
        obj["destinationKind"] = nlohmann::json(std::string(toJsonString(value.destinationKind)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_destinationId)) {
        obj["destinationId"] = nlohmann::json(value.destinationId);
    }
    if (value.ownerId.has_value()) {
        obj["ownerId"] = nlohmann::json(*value.ownerId);
    }
    if (value.projectId.has_value()) {
        obj["projectId"] = nlohmann::json(*value.projectId);
    }
    if (value.documentId.has_value()) {
        obj["documentId"] = nlohmann::json(*value.documentId);
    }
    if (value.targetVersion.has_value()) {
        obj["targetVersion"] = nlohmann::json(*value.targetVersion);
    }
    if (value.originatingBeatId.has_value()) {
        obj["originatingBeatId"] = nlohmann::json(*value.originatingBeatId);
    }
    if (value.originatingShotId.has_value()) {
        obj["originatingShotId"] = nlohmann::json(*value.originatingShotId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot::kOmitted_operation)) {
        obj["operation"] = nlohmann::json(std::string(toJsonString(value.operation)));
    }
    if (value.authoringFingerprint.has_value()) {
        obj["authoringFingerprint"] = nlohmann::json(*value.authoringFingerprint);
    }
    if (value.entityIds.has_value()) {
        obj["entityIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.entityIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.referenceAssetIds.has_value()) {
        obj["referenceAssetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.referenceAssetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.references.has_value()) {
        obj["references"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.references)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotReferencesItem(el)); } return a; }();
    }
    if (value.requiredCapabilities.has_value()) {
        obj["requiredCapabilities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.requiredCapabilities)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.executionRoute.has_value()) {
        obj["executionRoute"] = nlohmann::json(*value.executionRoute);
    }
    if (value.prompt.has_value()) {
        obj["prompt"] = nlohmann::json(*value.prompt);
    }
    if (value.speech.has_value()) {
        obj["speech"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSpeech(*value.speech);
    }
    if (value.provider.has_value()) {
        obj["provider"] = nlohmann::json(*value.provider);
    }
    if (value.model.has_value()) {
        obj["model"] = nlohmann::json(*value.model);
    }
    if (value.parameters.has_value()) {
        obj["parameters"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.parameters)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.outputFormat.has_value()) {
        obj["outputFormat"] = nlohmann::json(*value.outputFormat);
    }
    if (value.requestedDurationMs.has_value()) {
        obj["requestedDurationMs"] = nlohmann::json(*value.requestedDurationMs);
    }
    if (value.playableWindow.has_value()) {
        obj["playableWindow"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(*value.playableWindow);
    }
    if (value.parentTakeId.has_value()) {
        obj["parentTakeId"] = nlohmann::json(*value.parentTakeId);
    }
    if (value.sourceContext.has_value()) {
        obj["sourceContext"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotSourceContext(*value.sourceContext);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "word") {
            if (val.is_string()) {
                out.word = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem::kOmitted_word);
            }
        }
        else if (key == "startMs") {
            if (val.is_number()) {
                out.startMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem::kOmitted_startMs);
            }
        }
        else if (key == "endMs") {
            if (val.is_number()) {
                out.endMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem::kOmitted_endMs);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioWordsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                }
            }
        }
        else if (key == "confidence") {
            if (val.is_number()) {
                out.confidence = val.get<double>();
            }
        }
        else if (key == "cue") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioWordsItemCue(val.get_ref<const std::string&>())) {
                    out.cue = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem::kOmitted_word)) {
        obj["word"] = nlohmann::json(value.word);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem::kOmitted_startMs)) {
        obj["startMs"] = nlohmann::json(value.startMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem::kOmitted_endMs)) {
        obj["endMs"] = nlohmann::json(value.endMs);
    }
    if (value.kind.has_value()) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(*value.kind)));
    }
    if (value.confidence.has_value()) {
        obj["confidence"] = nlohmann::json(*value.confidence);
    }
    if (value.cue.has_value()) {
        obj["cue"] = nlohmann::json(std::string(toJsonString(*value.cue)));
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_assetId);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_durationMs);
            }
        }
        else if (key == "playback") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioPlayback(val.get_ref<const std::string&>())) {
                    out.playback = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_playback);
                }
            }
        }
        else if (key == "words") {
            if (val.is_array()) {
                out.words = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_words);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_durationMs)) {
        obj["durationMs"] = nlohmann::json(value.durationMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_playback)) {
        obj["playback"] = nlohmann::json(std::string(toJsonString(value.playback)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio::kOmitted_words)) {
        obj["words"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.words)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudioWordsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sourceDurationMs") {
            if (val.is_number()) {
                out.sourceDurationMs = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult::kOmitted_sourceDurationMs);
            }
        }
        else if (key == "playableWindow") {
            if (val.is_object()) {
                out.playableWindow = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(val);
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult::kOmitted_playableWindow);
            }
        }
        else if (key == "audio") {
            if (val.is_object()) {
                out.audio = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult::kOmitted_sourceDurationMs)) {
        obj["sourceDurationMs"] = nlohmann::json(value.sourceDurationMs);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult::kOmitted_playableWindow)) {
        obj["playableWindow"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshotPlayableWindow(value.playableWindow);
    }
    if (value.audio.has_value()) {
        obj["audio"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResultAudio(*value.audio);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(value); }

PatchStoryboardInputDocumentScreenplayShotsItemKeyframe fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemKeyframe out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionSnapshot") {
            if (val.is_object()) {
                out.productionSnapshot = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionResult") {
            if (val.is_object()) {
                out.productionResult = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemKeyframe::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "uri") {
            if (val.is_string()) {
                out.uri = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_null()) {
                out.asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframe& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.candidateId.has_value()) {
        obj["candidateId"] = nlohmann::json(*value.candidateId);
    }
    if (value.batchId.has_value()) {
        obj["batchId"] = nlohmann::json(*value.batchId);
    }
    if (value.requestId.has_value()) {
        obj["requestId"] = nlohmann::json(*value.requestId);
    }
    if (value.variationId.has_value()) {
        obj["variationId"] = nlohmann::json(*value.variationId);
    }
    if (value.variationIndex.has_value()) {
        obj["variationIndex"] = nlohmann::json(*value.variationIndex);
    }
    if (value.productionSnapshot.has_value()) {
        obj["productionSnapshot"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(*value.productionSnapshot);
    }
    if (value.productionResult.has_value()) {
        obj["productionResult"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(*value.productionResult);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemKeyframe::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.uri.has_value()) {
        obj["uri"] = nlohmann::json(*value.uri);
    }
    if (value.asset_id.has_value()) {
        if (value.asset_id->value.has_value()) {
            obj["asset_id"] = nlohmann::json(*value.asset_id->value);
        } else {
            obj["asset_id"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemKeyframe& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "base_asset_id") {
            if (val.is_string()) {
                out.base_asset_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom::kOmitted_base_asset_id);
            }
        }
        else if (key == "edit_ids") {
            if (val.is_array()) {
                out.edit_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom::kOmitted_edit_ids);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom(const PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom::kOmitted_base_asset_id)) {
        obj["base_asset_id"] = nlohmann::json(value.base_asset_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom::kOmitted_edit_ids)) {
        obj["edit_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.edit_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipTake fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipTake(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipTake out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "from_asset_id") {
            if (val.is_string()) {
                out.from_asset_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_from_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "note_ids") {
            if (val.is_array()) {
                out.note_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_note_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "still_asset_id") {
            if (val.is_string()) {
                out.still_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_direction);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipTake(const PatchStoryboardInputDocumentScreenplayShotsItemClipTake& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_from_asset_id)) {
        obj["from_asset_id"] = nlohmann::json(value.from_asset_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_note_ids)) {
        obj["note_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.note_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.still_asset_id.has_value()) {
        obj["still_asset_id"] = nlohmann::json(*value.still_asset_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipTake::kOmitted_direction)) {
        obj["direction"] = nlohmann::json(value.direction);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipTake& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipTake(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shot_id") {
            if (val.is_string()) {
                out.shot_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem::kOmitted_shot_id);
            }
        }
        else if (key == "start_seconds") {
            if (val.is_number()) {
                out.start_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem::kOmitted_start_seconds);
            }
        }
        else if (key == "end_seconds") {
            if (val.is_number()) {
                out.end_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem::kOmitted_end_seconds);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem(const PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem::kOmitted_shot_id)) {
        obj["shot_id"] = nlohmann::json(value.shot_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem::kOmitted_start_seconds)) {
        obj["start_seconds"] = nlohmann::json(value.start_seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem::kOmitted_end_seconds)) {
        obj["end_seconds"] = nlohmann::json(value.end_seconds);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClip fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClip out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionSnapshot") {
            if (val.is_object()) {
                out.productionSnapshot = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "productionResult") {
            if (val.is_object()) {
                out.productionResult = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClip::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "uri") {
            if (val.is_string()) {
                out.uri = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_null()) {
                out.asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "composed_from") {
            if (val.is_object()) {
                out.composed_from = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "take") {
            if (val.is_object()) {
                out.take = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipTake(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "covers") {
            if (val.is_array()) {
                out.covers = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "waits_for_pick") {
            if (val.is_boolean()) {
                out.waits_for_pick = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(const PatchStoryboardInputDocumentScreenplayShotsItemClip& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.candidateId.has_value()) {
        obj["candidateId"] = nlohmann::json(*value.candidateId);
    }
    if (value.batchId.has_value()) {
        obj["batchId"] = nlohmann::json(*value.batchId);
    }
    if (value.requestId.has_value()) {
        obj["requestId"] = nlohmann::json(*value.requestId);
    }
    if (value.variationId.has_value()) {
        obj["variationId"] = nlohmann::json(*value.variationId);
    }
    if (value.variationIndex.has_value()) {
        obj["variationIndex"] = nlohmann::json(*value.variationIndex);
    }
    if (value.productionSnapshot.has_value()) {
        obj["productionSnapshot"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionSnapshot(*value.productionSnapshot);
    }
    if (value.productionResult.has_value()) {
        obj["productionResult"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframeProductionResult(*value.productionResult);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClip::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.uri.has_value()) {
        obj["uri"] = nlohmann::json(*value.uri);
    }
    if (value.asset_id.has_value()) {
        if (value.asset_id->value.has_value()) {
            obj["asset_id"] = nlohmann::json(*value.asset_id->value);
        } else {
            obj["asset_id"] = nullptr;
        }
    }
    if (value.composed_from.has_value()) {
        obj["composed_from"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipComposedFrom(*value.composed_from);
    }
    if (value.take.has_value()) {
        obj["take"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipTake(*value.take);
    }
    if (value.covers.has_value()) {
        obj["covers"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.covers)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipCoversItem(el)); } return a; }();
    }
    if (value.waits_for_pick.has_value()) {
        obj["waits_for_pick"] = nlohmann::json(*value.waits_for_pick);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClip& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke::kOmitted_kind);
            }
        }
        else if (key == "points") {
            if (val.is_array()) {
                out.points = [&]() { std::vector<std::array<double, 2>> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(std::array<double, 2>{el.at(0).get<double>(), el.at(1).get<double>()}); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke::kOmitted_points);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke::kOmitted_points)) {
        obj["points"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.points)) { a.push_back([&]() { const auto& tup = (el); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); return a; }()); } return a; }();
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_kind);
            }
        }
        else if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_y);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_text);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stroke") {
                return fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "note") {
                return fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke>) {
            return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemStroke(item);
        }
        else if constexpr (std::is_same_v<T, PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote>) {
            return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItemNote(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem& val) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(val); }

PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel::kOmitted_id);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel::kOmitted_provider);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "request_id") {
            if (val.is_string()) {
                out.request_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_request_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "started_at") {
            if (val.is_string()) {
                out.started_at = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_started_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_asset_id") {
            if (val.is_string()) {
                out.source_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_edit_ids") {
            if (val.is_array()) {
                out.source_edit_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_source_edit_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slice_seconds") {
            if (val.is_number()) {
                out.slice_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_slice_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "offset_seconds") {
            if (val.is_number()) {
                out.offset_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_offset_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "range_seconds") {
            if (val.is_number()) {
                out.range_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_range_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "raw_asset_id") {
            if (val.is_string()) {
                out.raw_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_request_id)) {
        obj["request_id"] = nlohmann::json(value.request_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_started_at)) {
        obj["started_at"] = nlohmann::json(value.started_at);
    }
    if (value.source_asset_id.has_value()) {
        obj["source_asset_id"] = nlohmann::json(*value.source_asset_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_source_edit_ids)) {
        obj["source_edit_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.source_edit_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_slice_seconds)) {
        obj["slice_seconds"] = nlohmann::json(value.slice_seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_offset_seconds)) {
        obj["offset_seconds"] = nlohmann::json(value.offset_seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun::kOmitted_range_seconds)) {
        obj["range_seconds"] = nlohmann::json(value.range_seconds);
    }
    if (value.raw_asset_id.has_value()) {
        obj["raw_asset_id"] = nlohmann::json(*value.raw_asset_id);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun(value); }

PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "base_asset_id") {
            if (val.is_string()) {
                out.base_asset_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_base_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "start_seconds") {
            if (val.is_number()) {
                out.start_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_start_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "end_seconds") {
            if (val.is_number()) {
                out.end_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_end_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame_seconds") {
            if (val.is_number()) {
                out.frame_seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_frame_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "comment") {
            if (val.is_string()) {
                out.comment = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_comment);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "marks") {
            if (val.is_array()) {
                out.marks = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(el)); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_marks);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "instruction") {
            if (val.is_string()) {
                out.instruction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame_asset_id") {
            if (val.is_null()) {
                out.frame_asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.frame_asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "send_frame") {
            if (val.is_boolean()) {
                out.send_frame = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_object()) {
                out.model = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_asset_id") {
            if (val.is_string()) {
                out.source_asset_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "result_asset_id") {
            if (val.is_null()) {
                out.result_asset_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.result_asset_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ClipEditStatus(val.get_ref<const std::string&>())) {
                    out.status = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_status);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "failure_reason") {
            if (val.is_string()) {
                out.failure_reason = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source_edit_ids") {
            if (val.is_array()) {
                out.source_edit_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "run") {
            if (val.is_object()) {
                out.run = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_by") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ClipEditCreatedBy(val.get_ref<const std::string&>())) {
                    out.created_by = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_created_by);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_base_asset_id)) {
        obj["base_asset_id"] = nlohmann::json(value.base_asset_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_start_seconds)) {
        obj["start_seconds"] = nlohmann::json(value.start_seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_end_seconds)) {
        obj["end_seconds"] = nlohmann::json(value.end_seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_frame_seconds)) {
        obj["frame_seconds"] = nlohmann::json(value.frame_seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_comment)) {
        obj["comment"] = nlohmann::json(value.comment);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_marks)) {
        obj["marks"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.marks)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(el)); } return a; }();
    }
    if (value.instruction.has_value()) {
        obj["instruction"] = nlohmann::json(*value.instruction);
    }
    if (value.frame_asset_id.has_value()) {
        if (value.frame_asset_id->value.has_value()) {
            obj["frame_asset_id"] = nlohmann::json(*value.frame_asset_id->value);
        } else {
            obj["frame_asset_id"] = nullptr;
        }
    }
    if (value.send_frame.has_value()) {
        obj["send_frame"] = nlohmann::json(*value.send_frame);
    }
    if (value.model.has_value()) {
        obj["model"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(*value.model);
    }
    if (value.source_asset_id.has_value()) {
        obj["source_asset_id"] = nlohmann::json(*value.source_asset_id);
    }
    if (value.result_asset_id.has_value()) {
        if (value.result_asset_id->value.has_value()) {
            obj["result_asset_id"] = nlohmann::json(*value.result_asset_id->value);
        } else {
            obj["result_asset_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_status)) {
        obj["status"] = nlohmann::json(std::string(toJsonString(value.status)));
    }
    if (value.failure_reason.has_value()) {
        obj["failure_reason"] = nlohmann::json(*value.failure_reason);
    }
    if (value.source_edit_ids.has_value()) {
        obj["source_edit_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.source_edit_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.run.has_value()) {
        obj["run"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemRun(*value.run);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem::kOmitted_created_by)) {
        obj["created_by"] = nlohmann::json(std::string(toJsonString(value.created_by)));
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "take_asset_id") {
            if (val.is_string()) {
                out.take_asset_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_take_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "seconds") {
            if (val.is_number()) {
                out.seconds = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_seconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_text);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "marks") {
            if (val.is_array()) {
                out.marks = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(el)); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_marks);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_by") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_TakeNoteCreatedBy(val.get_ref<const std::string&>())) {
                    out.created_by = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_created_by);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem(const PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_take_asset_id)) {
        obj["take_asset_id"] = nlohmann::json(value.take_asset_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_seconds)) {
        obj["seconds"] = nlohmann::json(value.seconds);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_marks)) {
        obj["marks"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.marks)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemMarksItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem::kOmitted_created_by)) {
        obj["created_by"] = nlohmann::json(std::string(toJsonString(value.created_by)));
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice::kOmitted_model);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_string()) {
                out.voice = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice::kOmitted_voice);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "settings") {
            if (val.is_object()) {
                out.settings = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice(const PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice::kOmitted_model)) {
        obj["model"] = nlohmann::json(value.model);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice::kOmitted_voice)) {
        obj["voice"] = nlohmann::json(value.voice);
    }
    if (value.settings.has_value()) {
        obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice(value); }

PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "script_line_id") {
            if (val.is_string()) {
                out.script_line_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speaker_id") {
            if (val.is_string()) {
                out.speaker_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audio_asset_id") {
            if (val.is_string()) {
                out.audio_asset_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice_id") {
            if (val.is_string()) {
                out.voice_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_object()) {
                out.voice = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding(const PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.script_line_id.has_value()) {
        obj["script_line_id"] = nlohmann::json(*value.script_line_id);
    }
    if (value.speaker_id.has_value()) {
        obj["speaker_id"] = nlohmann::json(*value.speaker_id);
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.audio_asset_id.has_value()) {
        obj["audio_asset_id"] = nlohmann::json(*value.audio_asset_id);
    }
    if (value.voice_id.has_value()) {
        obj["voice_id"] = nlohmann::json(*value.voice_id);
    }
    if (value.voice.has_value()) {
        obj["voice"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBindingVoice(*value.voice);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding(value); }

PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "asset_id") {
            if (val.is_string()) {
                out.asset_id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem::kOmitted_asset_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_id") {
            if (val.is_string()) {
                out.entity_id = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(const PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem::kOmitted_asset_id)) {
        obj["asset_id"] = nlohmann::json(value.asset_id);
    }
    if (value.entity_id.has_value()) {
        obj["entity_id"] = nlohmann::json(*value.entity_id);
    }
    if (value.label.has_value()) {
        obj["label"] = nlohmann::json(*value.label);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "uri") {
            if (val.is_string()) {
                out.uri = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem::kOmitted_uri);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "revision") {
            if (val.is_string()) {
                out.revision = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem(const PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem::kOmitted_uri)) {
        obj["uri"] = nlohmann::json(value.uri);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.revision.has_value()) {
        obj["revision"] = nlohmann::json(*value.revision);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem::kOmitted_id);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionProtectedContentKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem::kOmitted_kind);
                }
            }
        }
        else if (key == "asset_id") {
            if (val.is_string()) {
                out.asset_id = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "entity_id") {
            if (val.is_string()) {
                out.entity_id = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "value") {
            if (val.is_string()) {
                out.value = val.get<std::string>();
            }
        }
        else if (key == "allowed_transformations") {
            if (val.is_array()) {
                out.allowed_transformations = [&]() { std::vector<ProductionProtectedTransformation> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<ProductionProtectedTransformation>(el, fromJsonString_ProductionProtectedTransformation, "ProductionProtectedTransformation")); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem::kOmitted_allowed_transformations);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem(const PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (value.asset_id.has_value()) {
        obj["asset_id"] = nlohmann::json(*value.asset_id);
    }
    if (value.entity_id.has_value()) {
        obj["entity_id"] = nlohmann::json(*value.entity_id);
    }
    if (value.value.has_value()) {
        obj["value"] = nlohmann::json(*value.value);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem::kOmitted_allowed_transformations)) {
        obj["allowed_transformations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.allowed_transformations)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem(value); }

PatchStoryboardInputDocumentScreenplayShotsItemProduction fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProduction(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItemProduction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProduction::kOmitted_schema_version);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "editorial_purpose") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionEditorialPurpose(val.get_ref<const std::string&>())) {
                    out.editorial_purpose = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "visual_treatment") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionVisualTreatment(val.get_ref<const std::string&>())) {
                    out.visual_treatment = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech_mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionSpeechMode(val.get_ref<const std::string&>())) {
                    out.speech_mode = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProduction::kOmitted_speech_mode);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech_binding") {
            if (val.is_object()) {
                out.speech_binding = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reference_bindings") {
            if (val.is_array()) {
                out.reference_bindings = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "references") {
            if (val.is_array()) {
                out.references = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "media_strategy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionMediaStrategy(val.get_ref<const std::string&>())) {
                    out.media_strategy = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "protected_inputs") {
            if (val.is_array()) {
                out.protected_inputs = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_ms") {
            if (val.is_number()) {
                out.duration_ms = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speech_duration_ms") {
            if (val.is_number()) {
                out.speech_duration_ms = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "local_direction") {
            if (val.is_string()) {
                out.local_direction = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requested_take_count") {
            if (val.is_number()) {
                out.requested_take_count = detail::toInt64(val);
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItemProduction::kOmitted_requested_take_count);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItemProduction(const PatchStoryboardInputDocumentScreenplayShotsItemProduction& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProduction::kOmitted_schema_version)) {
        obj["schema_version"] = nlohmann::json(value.schema_version);
    }
    if (value.editorial_purpose.has_value()) {
        obj["editorial_purpose"] = nlohmann::json(std::string(toJsonString(*value.editorial_purpose)));
    }
    if (value.visual_treatment.has_value()) {
        obj["visual_treatment"] = nlohmann::json(std::string(toJsonString(*value.visual_treatment)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProduction::kOmitted_speech_mode)) {
        obj["speech_mode"] = nlohmann::json(std::string(toJsonString(value.speech_mode)));
    }
    if (value.speech_binding.has_value()) {
        obj["speech_binding"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionSpeechBinding(*value.speech_binding);
    }
    if (value.reference_bindings.has_value()) {
        obj["reference_bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_bindings)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(el)); } return a; }();
    }
    if (value.references.has_value()) {
        obj["references"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.references)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferencesItem(el)); } return a; }();
    }
    if (value.media_strategy.has_value()) {
        obj["media_strategy"] = nlohmann::json(std::string(toJsonString(*value.media_strategy)));
    }
    if (value.protected_inputs.has_value()) {
        obj["protected_inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.protected_inputs)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionProtectedInputsItem(el)); } return a; }();
    }
    if (value.duration_ms.has_value()) {
        obj["duration_ms"] = nlohmann::json(*value.duration_ms);
    }
    if (value.speech_duration_ms.has_value()) {
        obj["speech_duration_ms"] = nlohmann::json(*value.speech_duration_ms);
    }
    if (value.local_direction.has_value()) {
        obj["local_direction"] = nlohmann::json(*value.local_direction);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItemProduction::kOmitted_requested_take_count)) {
        obj["requested_take_count"] = nlohmann::json(value.requested_take_count);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItemProduction& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItemProduction(value); }

PatchStoryboardInputDocumentScreenplayShotsItem fromJson_PatchStoryboardInputDocumentScreenplayShotsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayShotsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "index") {
            if (val.is_number()) {
                out.index = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_index);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_action);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "look_preset_ids") {
            if (val.is_array()) {
                out.look_preset_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                out.status = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_status);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "failure_reason") {
            if (val.is_string()) {
                out.failure_reason = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slug") {
            if (val.is_string()) {
                out.slug = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "motion") {
            if (val.is_string()) {
                out.motion = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "end_state") {
            if (val.is_string()) {
                out.end_state = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sound") {
            if (val.is_string()) {
                out.sound = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "camera") {
            if (val.is_null()) {
                out.camera = Nullable<PatchStoryboardInputDocumentScreenplayShotsItemCamera>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.camera = Nullable<PatchStoryboardInputDocumentScreenplayShotsItemCamera>{fromJson_PatchStoryboardInputDocumentScreenplayShotsItemCamera(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "graphics") {
            if (val.is_object()) {
                out.graphics = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphics(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_number()) {
                out.duration_seconds = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "keyframe") {
            if (val.is_null()) {
                out.keyframe = Nullable<PatchStoryboardInputDocumentScreenplayShotsItemKeyframe>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.keyframe = Nullable<PatchStoryboardInputDocumentScreenplayShotsItemKeyframe>{fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "clip") {
            if (val.is_null()) {
                out.clip = Nullable<PatchStoryboardInputDocumentScreenplayShotsItemClip>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.clip = Nullable<PatchStoryboardInputDocumentScreenplayShotsItemClip>{fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "keyframe_versions") {
            if (val.is_array()) {
                out.keyframe_versions = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemKeyframe> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip_versions") {
            if (val.is_array()) {
                out.clip_versions = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClip> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip_edits") {
            if (val.is_array()) {
                out.clip_edits = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "take_notes") {
            if (val.is_array()) {
                out.take_notes = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "still_model") {
            if (val.is_object()) {
                out.still_model = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip_model") {
            if (val.is_object()) {
                out.clip_model = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "script_line_ids") {
            if (val.is_array()) {
                out.script_line_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "script_text_snapshot") {
            if (val.is_string()) {
                out.script_text_snapshot = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_source") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotDurationSource(val.get_ref<const std::string&>())) {
                    out.duration_source = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "render_mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardShotRenderMode(val.get_ref<const std::string&>())) {
                    out.render_mode = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scene_id") {
            if (val.is_string()) {
                out.scene_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "production") {
            if (val.is_object()) {
                out.production = fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProduction(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayShotsItem(const PatchStoryboardInputDocumentScreenplayShotsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_index)) {
        obj["index"] = nlohmann::json(value.index);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_action)) {
        obj["action"] = nlohmann::json(value.action);
    }
    if (value.look_preset_ids.has_value()) {
        obj["look_preset_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.look_preset_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayShotsItem::kOmitted_status)) {
        obj["status"] = nlohmann::json(value.status);
    }
    if (value.failure_reason.has_value()) {
        obj["failure_reason"] = nlohmann::json(*value.failure_reason);
    }
    if (value.slug.has_value()) {
        obj["slug"] = nlohmann::json(*value.slug);
    }
    if (value.motion.has_value()) {
        obj["motion"] = nlohmann::json(*value.motion);
    }
    if (value.end_state.has_value()) {
        obj["end_state"] = nlohmann::json(*value.end_state);
    }
    if (value.sound.has_value()) {
        obj["sound"] = nlohmann::json(*value.sound);
    }
    if (value.camera.has_value()) {
        if (value.camera->value.has_value()) {
            obj["camera"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemCamera(*value.camera->value);
        } else {
            obj["camera"] = nullptr;
        }
    }
    if (value.graphics.has_value()) {
        obj["graphics"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemGraphics(*value.graphics);
    }
    if (value.duration_seconds.has_value()) {
        obj["duration_seconds"] = nlohmann::json(*value.duration_seconds);
    }
    if (value.keyframe.has_value()) {
        if (value.keyframe->value.has_value()) {
            obj["keyframe"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(*value.keyframe->value);
        } else {
            obj["keyframe"] = nullptr;
        }
    }
    if (value.clip.has_value()) {
        if (value.clip->value.has_value()) {
            obj["clip"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(*value.clip->value);
        } else {
            obj["clip"] = nullptr;
        }
    }
    if (value.keyframe_versions.has_value()) {
        obj["keyframe_versions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.keyframe_versions)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemKeyframe(el)); } return a; }();
    }
    if (value.clip_versions.has_value()) {
        obj["clip_versions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.clip_versions)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemClip(el)); } return a; }();
    }
    if (value.clip_edits.has_value()) {
        obj["clip_edits"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.clip_edits)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItem(el)); } return a; }();
    }
    if (value.take_notes.has_value()) {
        obj["take_notes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.take_notes)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemTakeNotesItem(el)); } return a; }();
    }
    if (value.still_model.has_value()) {
        obj["still_model"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(*value.still_model);
    }
    if (value.clip_model.has_value()) {
        obj["clip_model"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemClipEditsItemModel(*value.clip_model);
    }
    if (value.script_line_ids.has_value()) {
        obj["script_line_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.script_line_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.script_text_snapshot.has_value()) {
        obj["script_text_snapshot"] = nlohmann::json(*value.script_text_snapshot);
    }
    if (value.duration_source.has_value()) {
        obj["duration_source"] = nlohmann::json(std::string(toJsonString(*value.duration_source)));
    }
    if (value.render_mode.has_value()) {
        obj["render_mode"] = nlohmann::json(std::string(toJsonString(*value.render_mode)));
    }
    if (value.scene_id.has_value()) {
        obj["scene_id"] = nlohmann::json(*value.scene_id);
    }
    if (value.production.has_value()) {
        obj["production"] = toJson_PatchStoryboardInputDocumentScreenplayShotsItemProduction(*value.production);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayShotsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayShotsItem(value); }

PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem fromJson_PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from_shot_id") {
            if (val.is_string()) {
                out.from_shot_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem::kOmitted_from_shot_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "to_shot_id") {
            if (val.is_string()) {
                out.to_shot_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem::kOmitted_to_shot_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem(const PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem::kOmitted_from_shot_id)) {
        obj["from_shot_id"] = nlohmann::json(value.from_shot_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem::kOmitted_to_shot_id)) {
        obj["to_shot_id"] = nlohmann::json(value.to_shot_id);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem(value); }

PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem fromJson_PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shot_ids") {
            if (val.is_array()) {
                out.shot_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem::kOmitted_shot_ids);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem::kOmitted_direction);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem(const PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem::kOmitted_shot_ids)) {
        obj["shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shot_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem::kOmitted_direction)) {
        obj["direction"] = nlohmann::json(value.direction);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem(value); }

PatchStoryboardInputDocumentScreenplayMotionDesign fromJson_PatchStoryboardInputDocumentScreenplayMotionDesign(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayMotionDesign out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "transitions") {
            if (val.is_array()) {
                out.transitions = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "continuities") {
            if (val.is_array()) {
                out.continuities = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayMotionDesign(const PatchStoryboardInputDocumentScreenplayMotionDesign& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.transitions.has_value()) {
        obj["transitions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.transitions)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayMotionDesignTransitionsItem(el)); } return a; }();
    }
    if (value.continuities.has_value()) {
        obj["continuities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.continuities)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayMotionDesignContinuitiesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayMotionDesign& value) { return toJson_PatchStoryboardInputDocumentScreenplayMotionDesign(value); }

PatchStoryboardInputDocumentScreenplayScenesItem fromJson_PatchStoryboardInputDocumentScreenplayScenesItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayScenesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayScenesItem::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayScenesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slugline") {
            if (val.is_string()) {
                out.slugline = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayScenesItem::kOmitted_slugline);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lighting") {
            if (val.is_string()) {
                out.lighting = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "act_id") {
            if (val.is_string()) {
                out.act_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayScenesItem(const PatchStoryboardInputDocumentScreenplayScenesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayScenesItem::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayScenesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayScenesItem::kOmitted_slugline)) {
        obj["slugline"] = nlohmann::json(value.slugline);
    }
    if (value.lighting.has_value()) {
        obj["lighting"] = nlohmann::json(*value.lighting);
    }
    if (value.act_id.has_value()) {
        obj["act_id"] = nlohmann::json(*value.act_id);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayScenesItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayScenesItem(value); }

PatchStoryboardInputDocumentScreenplayActsItem fromJson_PatchStoryboardInputDocumentScreenplayActsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplayActsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayActsItem::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayActsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplayActsItem::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "objective") {
            if (val.is_string()) {
                out.objective = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplayActsItem(const PatchStoryboardInputDocumentScreenplayActsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayActsItem::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayActsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplayActsItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (value.objective.has_value()) {
        obj["objective"] = nlohmann::json(*value.objective);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplayActsItem& value) { return toJson_PatchStoryboardInputDocumentScreenplayActsItem(value); }

PatchStoryboardInputDocumentScreenplay fromJson_PatchStoryboardInputDocumentScreenplay(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentScreenplay out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplay::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplay::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplay::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shots") {
            if (val.is_array()) {
                out.shots = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentScreenplay::kOmitted_shots);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "script_id") {
            if (val.is_null()) {
                out.script_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.script_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "genre") {
            if (val.is_string()) {
                out.genre = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "motion_design") {
            if (val.is_object()) {
                out.motion_design = fromJson_PatchStoryboardInputDocumentScreenplayMotionDesign(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scenes") {
            if (val.is_array()) {
                out.scenes = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayScenesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayScenesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "acts") {
            if (val.is_array()) {
                out.acts = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayActsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayActsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentScreenplay(const PatchStoryboardInputDocumentScreenplay& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplay::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplay::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplay::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentScreenplay::kOmitted_shots)) {
        obj["shots"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shots)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItem(el)); } return a; }();
    }
    if (value.script_id.has_value()) {
        if (value.script_id->value.has_value()) {
            obj["script_id"] = nlohmann::json(*value.script_id->value);
        } else {
            obj["script_id"] = nullptr;
        }
    }
    if (value.genre.has_value()) {
        obj["genre"] = nlohmann::json(*value.genre);
    }
    if (value.motion_design.has_value()) {
        obj["motion_design"] = toJson_PatchStoryboardInputDocumentScreenplayMotionDesign(*value.motion_design);
    }
    if (value.scenes.has_value()) {
        obj["scenes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.scenes)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayScenesItem(el)); } return a; }();
    }
    if (value.acts.has_value()) {
        obj["acts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.acts)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayActsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentScreenplay& value) { return toJson_PatchStoryboardInputDocumentScreenplay(value); }

PatchStoryboardInputDocumentDirectorModel fromJson_PatchStoryboardInputDocumentDirectorModel(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentDirectorModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentDirectorModel::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentDirectorModel::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentDirectorModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentDirectorModel(const PatchStoryboardInputDocumentDirectorModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentDirectorModel::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentDirectorModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentDirectorModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentDirectorModel& value) { return toJson_PatchStoryboardInputDocumentDirectorModel(value); }

PatchStoryboardInputDocumentImportSource fromJson_PatchStoryboardInputDocumentImportSource(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentImportSource out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardImportSourceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentImportSource::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "fileName") {
            if (val.is_string()) {
                out.fileName = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentImportSource::kOmitted_fileName);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "importedAt") {
            if (val.is_string()) {
                out.importedAt = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentImportSource::kOmitted_importedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "preserveWords") {
            if (val.is_boolean()) {
                out.preserveWords = val.get<bool>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentImportSource::kOmitted_preserveWords);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentImportSource(const PatchStoryboardInputDocumentImportSource& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentImportSource::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentImportSource::kOmitted_fileName)) {
        obj["fileName"] = nlohmann::json(value.fileName);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentImportSource::kOmitted_importedAt)) {
        obj["importedAt"] = nlohmann::json(value.importedAt);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentImportSource::kOmitted_preserveWords)) {
        obj["preserveWords"] = nlohmann::json(value.preserveWords);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentImportSource& value) { return toJson_PatchStoryboardInputDocumentImportSource(value); }

PatchStoryboardInputDocumentCreativeContextOrigin fromJson_PatchStoryboardInputDocumentCreativeContextOrigin(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentCreativeContextOrigin out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "document_id") {
            if (val.is_string()) {
                out.document_id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchStoryboardInputDocumentCreativeContextOrigin::kOmitted_document_id);
            }
        }
        else if (key == "document_kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_CreativeContextOriginDocumentKind(val.get_ref<const std::string&>())) {
                    out.document_kind = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocumentCreativeContextOrigin::kOmitted_document_kind);
                }
            }
        }
        else if (key == "authoring_fingerprint") {
            if (val.is_string()) {
                out.authoring_fingerprint = detail::trimString(val.get_ref<const std::string&>());
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentCreativeContextOrigin(const PatchStoryboardInputDocumentCreativeContextOrigin& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentCreativeContextOrigin::kOmitted_document_id)) {
        obj["document_id"] = nlohmann::json(value.document_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentCreativeContextOrigin::kOmitted_document_kind)) {
        obj["document_kind"] = nlohmann::json(std::string(toJsonString(value.document_kind)));
    }
    if (value.authoring_fingerprint.has_value()) {
        obj["authoring_fingerprint"] = nlohmann::json(*value.authoring_fingerprint);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentCreativeContextOrigin& value) { return toJson_PatchStoryboardInputDocumentCreativeContextOrigin(value); }

PatchStoryboardInputDocumentCreativeContext fromJson_PatchStoryboardInputDocumentCreativeContext(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentCreativeContext out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
                out.omittedFields_.reset(PatchStoryboardInputDocumentCreativeContext::kOmitted_schema_version);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "product_name") {
            if (val.is_string()) {
                out.product_name = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "product_description") {
            if (val.is_string()) {
                out.product_description = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "audience") {
            if (val.is_string()) {
                out.audience = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "objective") {
            if (val.is_string()) {
                out.objective = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tone") {
            if (val.is_string()) {
                out.tone = detail::trimString(val.get_ref<const std::string&>());
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "approved_claims") {
            if (val.is_array()) {
                out.approved_claims = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "prohibited_claims") {
            if (val.is_array()) {
                out.prohibited_claims = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::trimString(el.get_ref<const std::string&>())); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reference_bindings") {
            if (val.is_array()) {
                out.reference_bindings = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = fromJson_PatchStoryboardInputDocumentCreativeContextOrigin(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentCreativeContext(const PatchStoryboardInputDocumentCreativeContext& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentCreativeContext::kOmitted_schema_version)) {
        obj["schema_version"] = nlohmann::json(value.schema_version);
    }
    if (value.product_name.has_value()) {
        obj["product_name"] = nlohmann::json(*value.product_name);
    }
    if (value.product_description.has_value()) {
        obj["product_description"] = nlohmann::json(*value.product_description);
    }
    if (value.audience.has_value()) {
        obj["audience"] = nlohmann::json(*value.audience);
    }
    if (value.objective.has_value()) {
        obj["objective"] = nlohmann::json(*value.objective);
    }
    if (value.tone.has_value()) {
        obj["tone"] = nlohmann::json(*value.tone);
    }
    if (value.approved_claims.has_value()) {
        obj["approved_claims"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.approved_claims)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.prohibited_claims.has_value()) {
        obj["prohibited_claims"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.prohibited_claims)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.reference_bindings.has_value()) {
        obj["reference_bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_bindings)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItemProductionReferenceBindingsItem(el)); } return a; }();
    }
    if (value.origin.has_value()) {
        obj["origin"] = toJson_PatchStoryboardInputDocumentCreativeContextOrigin(*value.origin);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentCreativeContext& value) { return toJson_PatchStoryboardInputDocumentCreativeContext(value); }

PatchStoryboardInputDocumentBeatsItem fromJson_PatchStoryboardInputDocumentBeatsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentBeatsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentBeatsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentBeatsItem::kOmitted_label);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "line") {
            if (val.is_string()) {
                out.line = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentBeatsItem::kOmitted_line);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_number()) {
                out.duration_seconds = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "entity_ids") {
            if (val.is_array()) {
                out.entity_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shot_id") {
            if (val.is_null()) {
                out.shot_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.shot_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentBeatsItem(const PatchStoryboardInputDocumentBeatsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentBeatsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentBeatsItem::kOmitted_label)) {
        obj["label"] = nlohmann::json(value.label);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentBeatsItem::kOmitted_line)) {
        obj["line"] = nlohmann::json(value.line);
    }
    if (value.duration_seconds.has_value()) {
        obj["duration_seconds"] = nlohmann::json(*value.duration_seconds);
    }
    if (value.entity_ids.has_value()) {
        obj["entity_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.entity_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.shot_id.has_value()) {
        if (value.shot_id->value.has_value()) {
            obj["shot_id"] = nlohmann::json(*value.shot_id->value);
        } else {
            obj["shot_id"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentBeatsItem& value) { return toJson_PatchStoryboardInputDocumentBeatsItem(value); }

PatchStoryboardInputDocumentOneTakeModel fromJson_PatchStoryboardInputDocumentOneTakeModel(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentOneTakeModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentOneTakeModel::kOmitted_id);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentOneTakeModel::kOmitted_provider);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentOneTakeModel(const PatchStoryboardInputDocumentOneTakeModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentOneTakeModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentOneTakeModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentOneTakeModel& value) { return toJson_PatchStoryboardInputDocumentOneTakeModel(value); }

PatchStoryboardInputDocumentOneTake fromJson_PatchStoryboardInputDocumentOneTake(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentOneTake out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentOneTake::kOmitted_prompt);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_null()) {
                out.duration_seconds = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.duration_seconds = Nullable<double>{val.get<double>()};
                }
            }
        }
        else if (key == "aspect_ratio") {
            if (val.is_null()) {
                out.aspect_ratio = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.aspect_ratio = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "resolution") {
            if (val.is_null()) {
                out.resolution = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.resolution = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "model") {
            if (val.is_null()) {
                out.model = Nullable<PatchStoryboardInputDocumentOneTakeModel>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.model = Nullable<PatchStoryboardInputDocumentOneTakeModel>{fromJson_PatchStoryboardInputDocumentOneTakeModel(val)};
                }
            }
        }
        else if (key == "reference_source") {
            if (val.is_null()) {
                out.reference_source = Nullable<OneTakeDirectionReferenceSource>{std::nullopt};
            } else {
                if (val.is_string()) {
                    if (const auto parsed = fromJsonString_OneTakeDirectionReferenceSource(val.get_ref<const std::string&>())) {
                        out.reference_source = Nullable<OneTakeDirectionReferenceSource>{*parsed};
                    }
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentOneTake(const PatchStoryboardInputDocumentOneTake& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentOneTake::kOmitted_prompt)) {
        obj["prompt"] = nlohmann::json(value.prompt);
    }
    if (value.duration_seconds.has_value()) {
        if (value.duration_seconds->value.has_value()) {
            obj["duration_seconds"] = nlohmann::json(*value.duration_seconds->value);
        } else {
            obj["duration_seconds"] = nullptr;
        }
    }
    if (value.aspect_ratio.has_value()) {
        if (value.aspect_ratio->value.has_value()) {
            obj["aspect_ratio"] = nlohmann::json(*value.aspect_ratio->value);
        } else {
            obj["aspect_ratio"] = nullptr;
        }
    }
    if (value.resolution.has_value()) {
        if (value.resolution->value.has_value()) {
            obj["resolution"] = nlohmann::json(*value.resolution->value);
        } else {
            obj["resolution"] = nullptr;
        }
    }
    if (value.model.has_value()) {
        if (value.model->value.has_value()) {
            obj["model"] = toJson_PatchStoryboardInputDocumentOneTakeModel(*value.model->value);
        } else {
            obj["model"] = nullptr;
        }
    }
    if (value.reference_source.has_value()) {
        if (value.reference_source->value.has_value()) {
            obj["reference_source"] = nlohmann::json(std::string(toJsonString(*value.reference_source->value)));
        } else {
            obj["reference_source"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentOneTake& value) { return toJson_PatchStoryboardInputDocumentOneTake(value); }

PatchStoryboardInputDocumentSceneClipsItem fromJson_PatchStoryboardInputDocumentSceneClipsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentSceneClipsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipsItem::kOmitted_prompt);
            }
        }
        else if (key == "duration_seconds") {
            if (val.is_null()) {
                out.duration_seconds = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.duration_seconds = Nullable<double>{val.get<double>()};
                }
            }
        }
        else if (key == "aspect_ratio") {
            if (val.is_null()) {
                out.aspect_ratio = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.aspect_ratio = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "resolution") {
            if (val.is_null()) {
                out.resolution = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.resolution = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "model") {
            if (val.is_null()) {
                out.model = Nullable<PatchStoryboardInputDocumentOneTakeModel>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.model = Nullable<PatchStoryboardInputDocumentOneTakeModel>{fromJson_PatchStoryboardInputDocumentOneTakeModel(val)};
                }
            }
        }
        else if (key == "reference_source") {
            if (val.is_null()) {
                out.reference_source = Nullable<OneTakeDirectionReferenceSource>{std::nullopt};
            } else {
                if (val.is_string()) {
                    if (const auto parsed = fromJsonString_OneTakeDirectionReferenceSource(val.get_ref<const std::string&>())) {
                        out.reference_source = Nullable<OneTakeDirectionReferenceSource>{*parsed};
                    }
                }
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipsItem::kOmitted_id);
            }
        }
        else if (key == "shot_ids") {
            if (val.is_array()) {
                out.shot_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipsItem::kOmitted_shot_ids);
            }
        }
        else if (key == "reference_shot_ids") {
            if (val.is_null()) {
                out.reference_shot_ids = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.reference_shot_ids = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                }
            }
        }
        else if (key == "reference_entity_ids") {
            if (val.is_null()) {
                out.reference_entity_ids = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.reference_entity_ids = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentSceneClipsItem(const PatchStoryboardInputDocumentSceneClipsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipsItem::kOmitted_prompt)) {
        obj["prompt"] = nlohmann::json(value.prompt);
    }
    if (value.duration_seconds.has_value()) {
        if (value.duration_seconds->value.has_value()) {
            obj["duration_seconds"] = nlohmann::json(*value.duration_seconds->value);
        } else {
            obj["duration_seconds"] = nullptr;
        }
    }
    if (value.aspect_ratio.has_value()) {
        if (value.aspect_ratio->value.has_value()) {
            obj["aspect_ratio"] = nlohmann::json(*value.aspect_ratio->value);
        } else {
            obj["aspect_ratio"] = nullptr;
        }
    }
    if (value.resolution.has_value()) {
        if (value.resolution->value.has_value()) {
            obj["resolution"] = nlohmann::json(*value.resolution->value);
        } else {
            obj["resolution"] = nullptr;
        }
    }
    if (value.model.has_value()) {
        if (value.model->value.has_value()) {
            obj["model"] = toJson_PatchStoryboardInputDocumentOneTakeModel(*value.model->value);
        } else {
            obj["model"] = nullptr;
        }
    }
    if (value.reference_source.has_value()) {
        if (value.reference_source->value.has_value()) {
            obj["reference_source"] = nlohmann::json(std::string(toJsonString(*value.reference_source->value)));
        } else {
            obj["reference_source"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipsItem::kOmitted_shot_ids)) {
        obj["shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shot_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.reference_shot_ids.has_value()) {
        if (value.reference_shot_ids->value.has_value()) {
            obj["reference_shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_shot_ids->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["reference_shot_ids"] = nullptr;
        }
    }
    if (value.reference_entity_ids.has_value()) {
        if (value.reference_entity_ids->value.has_value()) {
            obj["reference_entity_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_entity_ids->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["reference_entity_ids"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentSceneClipsItem& value) { return toJson_PatchStoryboardInputDocumentSceneClipsItem(value); }

PatchStoryboardInputDocumentSceneClipClaimsItem fromJson_PatchStoryboardInputDocumentSceneClipClaimsItem(const nlohmann::json& obj) {
    PatchStoryboardInputDocumentSceneClipClaimsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "claim_id") {
            if (val.is_string()) {
                out.claim_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_claim_id);
            }
        }
        else if (key == "owner_shot_id") {
            if (val.is_string()) {
                out.owner_shot_id = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_owner_shot_id);
            }
        }
        else if (key == "shot_ids") {
            if (val.is_array()) {
                out.shot_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_shot_ids);
            }
        }
        else if (key == "claimed_at") {
            if (val.is_number()) {
                out.claimed_at = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_claimed_at);
            }
        }
        else if (key == "lease_until") {
            if (val.is_number()) {
                out.lease_until = val.get<double>();
                out.omittedFields_.reset(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_lease_until);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocumentSceneClipClaimsItem(const PatchStoryboardInputDocumentSceneClipClaimsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_claim_id)) {
        obj["claim_id"] = nlohmann::json(value.claim_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_owner_shot_id)) {
        obj["owner_shot_id"] = nlohmann::json(value.owner_shot_id);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_shot_ids)) {
        obj["shot_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shot_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_claimed_at)) {
        obj["claimed_at"] = nlohmann::json(value.claimed_at);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocumentSceneClipClaimsItem::kOmitted_lease_until)) {
        obj["lease_until"] = nlohmann::json(value.lease_until);
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocumentSceneClipClaimsItem& value) { return toJson_PatchStoryboardInputDocumentSceneClipClaimsItem(value); }

PatchStoryboardInputDocument fromJson_PatchStoryboardInputDocument(const nlohmann::json& obj) {
    PatchStoryboardInputDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "screenplay") {
            if (val.is_null()) {
                out.screenplay = std::nullopt;
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_screenplay);
            } else {
                if (val.is_object()) {
                    out.screenplay = fromJson_PatchStoryboardInputDocumentScreenplay(val);
                    out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_screenplay);
                }
            }
        }
        else if (key == "shots") {
            if (val.is_array()) {
                out.shots = [&]() { std::vector<PatchStoryboardInputDocumentScreenplayShotsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentScreenplayShotsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_shots);
            }
        }
        else if (key == "brief") {
            if (val.is_string()) {
                out.brief = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_brief);
            }
        }
        else if (key == "style") {
            if (val.is_string()) {
                out.style = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_style);
            }
        }
        else if (key == "entityIds") {
            if (val.is_array()) {
                out.entityIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_entityIds);
            }
        }
        else if (key == "look_preset_ids") {
            if (val.is_array()) {
                out.look_preset_ids = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
        else if (key == "aspectRatio") {
            if (val.is_string()) {
                out.aspectRatio = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_aspectRatio);
            }
        }
        else if (key == "setupStage") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_StoryboardSetupStage(val.get_ref<const std::string&>())) {
                    out.setupStage = *parsed;
                    out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_setupStage);
                }
            }
        }
        else if (key == "genre") {
            if (val.is_string()) {
                out.genre = val.get<std::string>();
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_genre);
            }
        }
        else if (key == "directorModel") {
            if (val.is_null()) {
                out.directorModel = std::nullopt;
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_directorModel);
            } else {
                if (val.is_object()) {
                    out.directorModel = fromJson_PatchStoryboardInputDocumentDirectorModel(val);
                    out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_directorModel);
                }
            }
        }
        else if (key == "imageModel") {
            if (val.is_null()) {
                out.imageModel = std::nullopt;
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_imageModel);
            } else {
                if (val.is_object()) {
                    out.imageModel = fromJson_PatchStoryboardInputDocumentDirectorModel(val);
                    out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_imageModel);
                }
            }
        }
        else if (key == "videoModel") {
            if (val.is_null()) {
                out.videoModel = std::nullopt;
                out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_videoModel);
            } else {
                if (val.is_object()) {
                    out.videoModel = fromJson_PatchStoryboardInputDocumentDirectorModel(val);
                    out.omittedFields_.reset(PatchStoryboardInputDocument::kOmitted_videoModel);
                }
            }
        }
        else if (key == "templateId") {
            if (val.is_null()) {
                out.templateId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.templateId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "recastKey") {
            if (val.is_null()) {
                out.recastKey = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.recastKey = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "importSource") {
            if (val.is_null()) {
                out.importSource = Nullable<PatchStoryboardInputDocumentImportSource>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.importSource = Nullable<PatchStoryboardInputDocumentImportSource>{fromJson_PatchStoryboardInputDocumentImportSource(val)};
                }
            }
        }
        else if (key == "setupShotCount") {
            if (val.is_number()) {
                out.setupShotCount = val.get<double>();
            }
        }
        else if (key == "setupDirectedFrom") {
            if (val.is_null()) {
                out.setupDirectedFrom = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.setupDirectedFrom = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "creative_context") {
            if (val.is_object()) {
                out.creative_context = fromJson_PatchStoryboardInputDocumentCreativeContext(val);
            }
        }
        else if (key == "beats") {
            if (val.is_array()) {
                out.beats = [&]() { std::vector<PatchStoryboardInputDocumentBeatsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentBeatsItem(el)); } return v; }();
            }
        }
        else if (key == "one_take") {
            if (val.is_object()) {
                out.one_take = fromJson_PatchStoryboardInputDocumentOneTake(val);
            }
        }
        else if (key == "scene_clips") {
            if (val.is_array()) {
                out.scene_clips = [&]() { std::vector<PatchStoryboardInputDocumentSceneClipsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentSceneClipsItem(el)); } return v; }();
            }
        }
        else if (key == "scene_clip_claims") {
            if (val.is_array()) {
                out.scene_clip_claims = [&]() { std::vector<PatchStoryboardInputDocumentSceneClipClaimsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchStoryboardInputDocumentSceneClipClaimsItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInputDocument(const PatchStoryboardInputDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_screenplay)) {
        if (value.screenplay.has_value()) {
            obj["screenplay"] = toJson_PatchStoryboardInputDocumentScreenplay(*value.screenplay);
        } else {
            obj["screenplay"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_shots)) {
        obj["shots"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shots)) { a.push_back(toJson_PatchStoryboardInputDocumentScreenplayShotsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_brief)) {
        obj["brief"] = nlohmann::json(value.brief);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_style)) {
        obj["style"] = nlohmann::json(value.style);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_entityIds)) {
        obj["entityIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entityIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.look_preset_ids.has_value()) {
        obj["look_preset_ids"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.look_preset_ids)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_aspectRatio)) {
        obj["aspectRatio"] = nlohmann::json(value.aspectRatio);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_setupStage)) {
        obj["setupStage"] = nlohmann::json(std::string(toJsonString(value.setupStage)));
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_genre)) {
        obj["genre"] = nlohmann::json(value.genre);
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_directorModel)) {
        if (value.directorModel.has_value()) {
            obj["directorModel"] = toJson_PatchStoryboardInputDocumentDirectorModel(*value.directorModel);
        } else {
            obj["directorModel"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_imageModel)) {
        if (value.imageModel.has_value()) {
            obj["imageModel"] = toJson_PatchStoryboardInputDocumentDirectorModel(*value.imageModel);
        } else {
            obj["imageModel"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchStoryboardInputDocument::kOmitted_videoModel)) {
        if (value.videoModel.has_value()) {
            obj["videoModel"] = toJson_PatchStoryboardInputDocumentDirectorModel(*value.videoModel);
        } else {
            obj["videoModel"] = nullptr;
        }
    }
    if (value.templateId.has_value()) {
        if (value.templateId->value.has_value()) {
            obj["templateId"] = nlohmann::json(*value.templateId->value);
        } else {
            obj["templateId"] = nullptr;
        }
    }
    if (value.recastKey.has_value()) {
        if (value.recastKey->value.has_value()) {
            obj["recastKey"] = nlohmann::json(*value.recastKey->value);
        } else {
            obj["recastKey"] = nullptr;
        }
    }
    if (value.importSource.has_value()) {
        if (value.importSource->value.has_value()) {
            obj["importSource"] = toJson_PatchStoryboardInputDocumentImportSource(*value.importSource->value);
        } else {
            obj["importSource"] = nullptr;
        }
    }
    if (value.setupShotCount.has_value()) {
        obj["setupShotCount"] = nlohmann::json(*value.setupShotCount);
    }
    if (value.setupDirectedFrom.has_value()) {
        if (value.setupDirectedFrom->value.has_value()) {
            obj["setupDirectedFrom"] = nlohmann::json(*value.setupDirectedFrom->value);
        } else {
            obj["setupDirectedFrom"] = nullptr;
        }
    }
    if (value.creative_context.has_value()) {
        obj["creative_context"] = toJson_PatchStoryboardInputDocumentCreativeContext(*value.creative_context);
    }
    if (value.beats.has_value()) {
        obj["beats"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.beats)) { a.push_back(toJson_PatchStoryboardInputDocumentBeatsItem(el)); } return a; }();
    }
    if (value.one_take.has_value()) {
        obj["one_take"] = toJson_PatchStoryboardInputDocumentOneTake(*value.one_take);
    }
    if (value.scene_clips.has_value()) {
        obj["scene_clips"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.scene_clips)) { a.push_back(toJson_PatchStoryboardInputDocumentSceneClipsItem(el)); } return a; }();
    }
    if (value.scene_clip_claims.has_value()) {
        obj["scene_clip_claims"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.scene_clip_claims)) { a.push_back(toJson_PatchStoryboardInputDocumentSceneClipClaimsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInputDocument& value) { return toJson_PatchStoryboardInputDocument(value); }

PatchStoryboardInput fromJson_PatchStoryboardInput(const nlohmann::json& obj) {
    PatchStoryboardInput out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchStoryboardInputDocument(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timelineId") {
            if (val.is_null()) {
                out.timelineId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.timelineId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchStoryboardInput(const PatchStoryboardInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchStoryboardInputDocument(*value.document);
    }
    if (value.timelineId.has_value()) {
        if (value.timelineId->value.has_value()) {
            obj["timelineId"] = nlohmann::json(*value.timelineId->value);
        } else {
            obj["timelineId"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchStoryboardInput& value) { return toJson_PatchStoryboardInput(value); }

StoryboardUpdateInput fromJson_StoryboardUpdateInput(const nlohmann::json& obj) {
    StoryboardUpdateInput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchStoryboardInputDocument(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timelineId") {
            if (val.is_null()) {
                out.timelineId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.timelineId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardUpdateInput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "baseUpdatedAt") {
            if (val.is_string()) {
                out.baseUpdatedAt = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "editingInstance") {
            if (val.is_string()) {
                out.editingInstance = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "mutationId") {
            if (val.is_string()) {
                out.mutationId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardUpdateInput(const StoryboardUpdateInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchStoryboardInputDocument(*value.document);
    }
    if (value.timelineId.has_value()) {
        if (value.timelineId->value.has_value()) {
            obj["timelineId"] = nlohmann::json(*value.timelineId->value);
        } else {
            obj["timelineId"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(StoryboardUpdateInput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.baseUpdatedAt.has_value()) {
        obj["baseUpdatedAt"] = nlohmann::json(*value.baseUpdatedAt);
    }
    if (value.editingInstance.has_value()) {
        obj["editingInstance"] = nlohmann::json(*value.editingInstance);
    }
    if (value.mutationId.has_value()) {
        obj["mutationId"] = nlohmann::json(*value.mutationId);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardUpdateInput& value) { return toJson_StoryboardUpdateInput(value); }

StoryboardUpdateOutput fromJson_StoryboardUpdateOutput(const nlohmann::json& obj) {
    StoryboardUpdateOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(StoryboardUpdateOutput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(StoryboardUpdateOutput::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(StoryboardUpdateOutput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_StoryboardDocument(val);
                out.omittedFields_.reset(StoryboardUpdateOutput::kOmitted_document);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timelineId") {
            if (val.is_string()) {
                out.timelineId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(StoryboardUpdateOutput::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(StoryboardUpdateOutput::kOmitted_updatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "replayed") {
            if (val.is_boolean()) {
                out.replayed = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_StoryboardUpdateOutput(const StoryboardUpdateOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(StoryboardUpdateOutput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(StoryboardUpdateOutput::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(StoryboardUpdateOutput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(StoryboardUpdateOutput::kOmitted_document)) {
        obj["document"] = toJson_StoryboardDocument(value.document);
    }
    if (value.timelineId.has_value()) {
        obj["timelineId"] = nlohmann::json(*value.timelineId);
    }
    if (!value.omittedFields_.test(StoryboardUpdateOutput::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(StoryboardUpdateOutput::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const StoryboardUpdateOutput& value) { return toJson_StoryboardUpdateOutput(value); }

}  // namespace nodetool::protocol::storyboards
