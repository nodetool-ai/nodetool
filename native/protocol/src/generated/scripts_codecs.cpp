// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (scripts)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/scripts_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::scripts {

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

std::string_view toJsonString(ScriptSetupStage value) noexcept {
    switch (value) {
    case ScriptSetupStage::Idea: return "idea";
    case ScriptSetupStage::Format: return "format";
    case ScriptSetupStage::Review: return "review";
    case ScriptSetupStage::Voices: return "voices";
    case ScriptSetupStage::Done: return "done";
    }
    return "";
}

std::optional<ScriptSetupStage> fromJsonString_ScriptSetupStage(std::string_view value) noexcept {
    if (value == "idea") return ScriptSetupStage::Idea;
    if (value == "format") return ScriptSetupStage::Format;
    if (value == "review") return ScriptSetupStage::Review;
    if (value == "voices") return ScriptSetupStage::Voices;
    if (value == "done") return ScriptSetupStage::Done;
    return std::nullopt;
}

std::string_view toJsonString(ScriptPace value) noexcept {
    switch (value) {
    case ScriptPace::Slow: return "slow";
    case ScriptPace::Normal: return "normal";
    case ScriptPace::Fast: return "fast";
    }
    return "";
}

std::optional<ScriptPace> fromJsonString_ScriptPace(std::string_view value) noexcept {
    if (value == "slow") return ScriptPace::Slow;
    if (value == "normal") return ScriptPace::Normal;
    if (value == "fast") return ScriptPace::Fast;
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

VoiceBinding fromJson_VoiceBinding(const nlohmann::json& obj) {
    VoiceBinding out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(VoiceBinding::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = val.get<std::string>();
                out.omittedFields_.reset(VoiceBinding::kOmitted_model);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_string()) {
                out.voice = val.get<std::string>();
                out.omittedFields_.reset(VoiceBinding::kOmitted_voice);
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

nlohmann::json toJson_VoiceBinding(const VoiceBinding& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(VoiceBinding::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(VoiceBinding::kOmitted_model)) {
        obj["model"] = nlohmann::json(value.model);
    }
    if (!value.omittedFields_.test(VoiceBinding::kOmitted_voice)) {
        obj["voice"] = nlohmann::json(value.voice);
    }
    if (value.settings.has_value()) {
        obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const VoiceBinding& value) { return toJson_VoiceBinding(value); }

Speaker fromJson_Speaker(const nlohmann::json& obj) {
    Speaker out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(Speaker::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(Speaker::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voice") {
            if (val.is_null()) {
                out.voice = Nullable<VoiceBinding>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.voice = Nullable<VoiceBinding>{fromJson_VoiceBinding(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "entityId") {
            if (val.is_null()) {
                out.entityId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.entityId = Nullable<std::string>{val.get<std::string>()};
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

nlohmann::json toJson_Speaker(const Speaker& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(Speaker::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(Speaker::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.color.has_value()) {
        obj["color"] = nlohmann::json(*value.color);
    }
    if (value.voice.has_value()) {
        if (value.voice->value.has_value()) {
            obj["voice"] = toJson_VoiceBinding(*value.voice->value);
        } else {
            obj["voice"] = nullptr;
        }
    }
    if (value.entityId.has_value()) {
        if (value.entityId->value.has_value()) {
            obj["entityId"] = nlohmann::json(*value.entityId->value);
        } else {
            obj["entityId"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const Speaker& value) { return toJson_Speaker(value); }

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

Take fromJson_Take(const nlohmann::json& obj) {
    Take out;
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
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(Take::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(Take::kOmitted_assetId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
                out.omittedFields_.reset(Take::kOmitted_durationMs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "words") {
            if (val.is_array()) {
                out.words = [&]() { std::vector<ProductionCandidateResultAudioWordsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ProductionCandidateResultAudioWordsItem(el)); } return v; }();
                out.omittedFields_.reset(Take::kOmitted_words);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "textSnapshot") {
            if (val.is_string()) {
                out.textSnapshot = val.get<std::string>();
                out.omittedFields_.reset(Take::kOmitted_textSnapshot);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voiceSnapshot") {
            if (val.is_null()) {
                out.voiceSnapshot = std::nullopt;
                out.omittedFields_.reset(Take::kOmitted_voiceSnapshot);
            } else {
                if (val.is_object()) {
                    out.voiceSnapshot = fromJson_VoiceBinding(val);
                    out.omittedFields_.reset(Take::kOmitted_voiceSnapshot);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "directionSnapshot") {
            if (val.is_string()) {
                out.directionSnapshot = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speedSnapshot") {
            if (val.is_null()) {
                out.speedSnapshot = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.speedSnapshot = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(Take::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "favorite") {
            if (val.is_boolean()) {
                out.favorite = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "costCredits") {
            if (val.is_number()) {
                out.costCredits = val.get<double>();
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

nlohmann::json toJson_Take(const Take& value) {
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
    if (!value.omittedFields_.test(Take::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(Take::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(Take::kOmitted_durationMs)) {
        obj["durationMs"] = nlohmann::json(value.durationMs);
    }
    if (!value.omittedFields_.test(Take::kOmitted_words)) {
        obj["words"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.words)) { a.push_back(toJson_ProductionCandidateResultAudioWordsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(Take::kOmitted_textSnapshot)) {
        obj["textSnapshot"] = nlohmann::json(value.textSnapshot);
    }
    if (!value.omittedFields_.test(Take::kOmitted_voiceSnapshot)) {
        if (value.voiceSnapshot.has_value()) {
            obj["voiceSnapshot"] = toJson_VoiceBinding(*value.voiceSnapshot);
        } else {
            obj["voiceSnapshot"] = nullptr;
        }
    }
    if (value.directionSnapshot.has_value()) {
        obj["directionSnapshot"] = nlohmann::json(*value.directionSnapshot);
    }
    if (value.speedSnapshot.has_value()) {
        if (value.speedSnapshot->value.has_value()) {
            obj["speedSnapshot"] = nlohmann::json(*value.speedSnapshot->value);
        } else {
            obj["speedSnapshot"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(Take::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (value.favorite.has_value()) {
        obj["favorite"] = nlohmann::json(*value.favorite);
    }
    if (value.costCredits.has_value()) {
        obj["costCredits"] = nlohmann::json(*value.costCredits);
    }
    return obj;
}

nlohmann::json toJson(const Take& value) { return toJson_Take(value); }

ScriptLine fromJson_ScriptLine(const nlohmann::json& obj) {
    ScriptLine out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptLine::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "speakerId") {
            if (val.is_null()) {
                out.speakerId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.speakerId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(ScriptLine::kOmitted_text);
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
        else if (key == "pauseAfterMs") {
            if (val.is_number()) {
                out.pauseAfterMs = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "targetDurationMs") {
            if (val.is_number()) {
                out.targetDurationMs = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "voiceOverride") {
            if (val.is_null()) {
                out.voiceOverride = Nullable<VoiceBinding>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.voiceOverride = Nullable<VoiceBinding>{fromJson_VoiceBinding(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "takes") {
            if (val.is_array()) {
                out.takes = [&]() { std::vector<Take> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_Take(el)); } return v; }();
                out.omittedFields_.reset(ScriptLine::kOmitted_takes);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "currentTakeId") {
            if (val.is_null()) {
                out.currentTakeId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.currentTakeId = Nullable<std::string>{val.get<std::string>()};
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

nlohmann::json toJson_ScriptLine(const ScriptLine& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptLine::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.speakerId.has_value()) {
        if (value.speakerId->value.has_value()) {
            obj["speakerId"] = nlohmann::json(*value.speakerId->value);
        } else {
            obj["speakerId"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ScriptLine::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.pauseAfterMs.has_value()) {
        obj["pauseAfterMs"] = nlohmann::json(*value.pauseAfterMs);
    }
    if (value.targetDurationMs.has_value()) {
        obj["targetDurationMs"] = nlohmann::json(*value.targetDurationMs);
    }
    if (value.voiceOverride.has_value()) {
        if (value.voiceOverride->value.has_value()) {
            obj["voiceOverride"] = toJson_VoiceBinding(*value.voiceOverride->value);
        } else {
            obj["voiceOverride"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ScriptLine::kOmitted_takes)) {
        obj["takes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.takes)) { a.push_back(toJson_Take(el)); } return a; }();
    }
    if (value.currentTakeId.has_value()) {
        if (value.currentTakeId->value.has_value()) {
            obj["currentTakeId"] = nlohmann::json(*value.currentTakeId->value);
        } else {
            obj["currentTakeId"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const ScriptLine& value) { return toJson_ScriptLine(value); }

ScriptSection fromJson_ScriptSection(const nlohmann::json& obj) {
    ScriptSection out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptSection::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lines") {
            if (val.is_array()) {
                out.lines = [&]() { std::vector<ScriptLine> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ScriptLine(el)); } return v; }();
                out.omittedFields_.reset(ScriptSection::kOmitted_lines);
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

nlohmann::json toJson_ScriptSection(const ScriptSection& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptSection::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.title.has_value()) {
        obj["title"] = nlohmann::json(*value.title);
    }
    if (!value.omittedFields_.test(ScriptSection::kOmitted_lines)) {
        obj["lines"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.lines)) { a.push_back(toJson_ScriptLine(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const ScriptSection& value) { return toJson_ScriptSection(value); }

ScriptWriterModel fromJson_ScriptWriterModel(const nlohmann::json& obj) {
    ScriptWriterModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(ScriptWriterModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptWriterModel::kOmitted_id);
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

nlohmann::json toJson_ScriptWriterModel(const ScriptWriterModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptWriterModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(ScriptWriterModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    return obj;
}

nlohmann::json toJson(const ScriptWriterModel& value) { return toJson_ScriptWriterModel(value); }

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

ScriptSetup fromJson_ScriptSetup(const nlohmann::json& obj) {
    ScriptSetup out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "stage") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ScriptSetupStage(val.get_ref<const std::string&>())) {
                    out.stage = *parsed;
                    out.omittedFields_.reset(ScriptSetup::kOmitted_stage);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "brief") {
            if (val.is_string()) {
                out.brief = val.get<std::string>();
                out.omittedFields_.reset(ScriptSetup::kOmitted_brief);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "format") {
            if (val.is_string()) {
                out.format = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "length_seconds") {
            if (val.is_number()) {
                out.length_seconds = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "pace") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ScriptPace(val.get_ref<const std::string&>())) {
                    out.pace = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "language") {
            if (val.is_string()) {
                out.language = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "writer_model") {
            if (val.is_object()) {
                out.writer_model = fromJson_ScriptWriterModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "creative_context") {
            if (val.is_object()) {
                out.creative_context = fromJson_CreativeContext(val);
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

nlohmann::json toJson_ScriptSetup(const ScriptSetup& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptSetup::kOmitted_stage)) {
        obj["stage"] = nlohmann::json(std::string(toJsonString(value.stage)));
    }
    if (!value.omittedFields_.test(ScriptSetup::kOmitted_brief)) {
        obj["brief"] = nlohmann::json(value.brief);
    }
    if (value.format.has_value()) {
        obj["format"] = nlohmann::json(*value.format);
    }
    if (value.length_seconds.has_value()) {
        obj["length_seconds"] = nlohmann::json(*value.length_seconds);
    }
    if (value.pace.has_value()) {
        obj["pace"] = nlohmann::json(std::string(toJsonString(*value.pace)));
    }
    if (value.language.has_value()) {
        obj["language"] = nlohmann::json(*value.language);
    }
    if (value.writer_model.has_value()) {
        obj["writer_model"] = toJson_ScriptWriterModel(*value.writer_model);
    }
    if (value.creative_context.has_value()) {
        obj["creative_context"] = toJson_CreativeContext(*value.creative_context);
    }
    return obj;
}

nlohmann::json toJson(const ScriptSetup& value) { return toJson_ScriptSetup(value); }

ScriptDocument fromJson_ScriptDocument(const nlohmann::json& obj) {
    ScriptDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "cast") {
            if (val.is_array()) {
                out.cast = [&]() { std::vector<Speaker> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_Speaker(el)); } return v; }();
                out.omittedFields_.reset(ScriptDocument::kOmitted_cast);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sections") {
            if (val.is_array()) {
                out.sections = [&]() { std::vector<ScriptSection> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ScriptSection(el)); } return v; }();
                out.omittedFields_.reset(ScriptDocument::kOmitted_sections);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "setup") {
            if (val.is_object()) {
                out.setup = fromJson_ScriptSetup(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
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
        else if (key == "creative_context") {
            if (val.is_object()) {
                out.creative_context = fromJson_CreativeContext(val);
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

nlohmann::json toJson_ScriptDocument(const ScriptDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptDocument::kOmitted_cast)) {
        obj["cast"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.cast)) { a.push_back(toJson_Speaker(el)); } return a; }();
    }
    if (!value.omittedFields_.test(ScriptDocument::kOmitted_sections)) {
        obj["sections"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.sections)) { a.push_back(toJson_ScriptSection(el)); } return a; }();
    }
    if (value.setup.has_value()) {
        obj["setup"] = toJson_ScriptSetup(*value.setup);
    }
    if (value.templateId.has_value()) {
        if (value.templateId->value.has_value()) {
            obj["templateId"] = nlohmann::json(*value.templateId->value);
        } else {
            obj["templateId"] = nullptr;
        }
    }
    if (value.creative_context.has_value()) {
        obj["creative_context"] = toJson_CreativeContext(*value.creative_context);
    }
    return obj;
}

nlohmann::json toJson(const ScriptDocument& value) { return toJson_ScriptDocument(value); }

ScriptResponse fromJson_ScriptResponse(const nlohmann::json& obj) {
    ScriptResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ScriptResponse::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ScriptResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_ScriptDocument(val);
                out.omittedFields_.reset(ScriptResponse::kOmitted_document);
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
        else if (key == "storyboardId") {
            if (val.is_string()) {
                out.storyboardId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ScriptResponse::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ScriptResponse::kOmitted_updatedAt);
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

nlohmann::json toJson_ScriptResponse(const ScriptResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ScriptResponse::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ScriptResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ScriptResponse::kOmitted_document)) {
        obj["document"] = toJson_ScriptDocument(value.document);
    }
    if (value.timelineId.has_value()) {
        obj["timelineId"] = nlohmann::json(*value.timelineId);
    }
    if (value.storyboardId.has_value()) {
        obj["storyboardId"] = nlohmann::json(*value.storyboardId);
    }
    if (!value.omittedFields_.test(ScriptResponse::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ScriptResponse::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ScriptResponse& value) { return toJson_ScriptResponse(value); }

ScriptListItem fromJson_ScriptListItem(const nlohmann::json& obj) {
    ScriptListItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptListItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ScriptListItem::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ScriptListItem::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lineCount") {
            if (val.is_number()) {
                out.lineCount = val.get<double>();
                out.omittedFields_.reset(ScriptListItem::kOmitted_lineCount);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ScriptListItem::kOmitted_updatedAt);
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

nlohmann::json toJson_ScriptListItem(const ScriptListItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptListItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ScriptListItem::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ScriptListItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ScriptListItem::kOmitted_lineCount)) {
        obj["lineCount"] = nlohmann::json(value.lineCount);
    }
    if (!value.omittedFields_.test(ScriptListItem::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ScriptListItem& value) { return toJson_ScriptListItem(value); }

PatchScriptInputDocumentCastItemVoice fromJson_PatchScriptInputDocumentCastItemVoice(const nlohmann::json& obj) {
    PatchScriptInputDocumentCastItemVoice out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentCastItemVoice::kOmitted_provider);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentCastItemVoice::kOmitted_model);
            }
        }
        else if (key == "voice") {
            if (val.is_string()) {
                out.voice = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentCastItemVoice::kOmitted_voice);
            }
        }
        else if (key == "settings") {
            if (val.is_object()) {
                out.settings = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentCastItemVoice(const PatchScriptInputDocumentCastItemVoice& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentCastItemVoice::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentCastItemVoice::kOmitted_model)) {
        obj["model"] = nlohmann::json(value.model);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentCastItemVoice::kOmitted_voice)) {
        obj["voice"] = nlohmann::json(value.voice);
    }
    if (value.settings.has_value()) {
        obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentCastItemVoice& value) { return toJson_PatchScriptInputDocumentCastItemVoice(value); }

PatchScriptInputDocumentCastItem fromJson_PatchScriptInputDocumentCastItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentCastItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentCastItem::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentCastItem::kOmitted_name);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            }
        }
        else if (key == "voice") {
            if (val.is_null()) {
                out.voice = Nullable<PatchScriptInputDocumentCastItemVoice>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.voice = Nullable<PatchScriptInputDocumentCastItemVoice>{fromJson_PatchScriptInputDocumentCastItemVoice(val)};
                }
            }
        }
        else if (key == "entityId") {
            if (val.is_null()) {
                out.entityId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.entityId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentCastItem(const PatchScriptInputDocumentCastItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentCastItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentCastItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.color.has_value()) {
        obj["color"] = nlohmann::json(*value.color);
    }
    if (value.voice.has_value()) {
        if (value.voice->value.has_value()) {
            obj["voice"] = toJson_PatchScriptInputDocumentCastItemVoice(*value.voice->value);
        } else {
            obj["voice"] = nullptr;
        }
    }
    if (value.entityId.has_value()) {
        if (value.entityId->value.has_value()) {
            obj["entityId"] = nlohmann::json(*value.entityId->value);
        } else {
            obj["entityId"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentCastItem& value) { return toJson_PatchScriptInputDocumentCastItem(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem::kOmitted_kind);
                }
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem::kOmitted_assetId);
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
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem::kOmitted_descriptor);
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

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem::kOmitted_descriptor)) {
        obj["descriptor"] = nlohmann::json(value.descriptor);
    }
    if (value.revision.has_value()) {
        obj["revision"] = nlohmann::json(*value.revision);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech out;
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

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech& value) {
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

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "startMs") {
            if (val.is_number()) {
                out.startMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow::kOmitted_startMs);
            }
        }
        else if (key == "endMs") {
            if (val.is_number()) {
                out.endMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow::kOmitted_endMs);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow::kOmitted_startMs)) {
        obj["startMs"] = nlohmann::json(value.startMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow::kOmitted_endMs)) {
        obj["endMs"] = nlohmann::json(value.endMs);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sequenceId") {
            if (val.is_string()) {
                out.sequenceId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sequenceId);
            }
        }
        else if (key == "clipId") {
            if (val.is_string()) {
                out.clipId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_clipId);
            }
        }
        else if (key == "sourceAssetId") {
            if (val.is_string()) {
                out.sourceAssetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sourceAssetId);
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
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sourceStartMs);
            }
        }
        else if (key == "sourceEndMs") {
            if (val.is_number()) {
                out.sourceEndMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sourceEndMs);
            }
        }
        else if (key == "timelineStartMs") {
            if (val.is_number()) {
                out.timelineStartMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_timelineStartMs);
            }
        }
        else if (key == "timelineDurationMs") {
            if (val.is_number()) {
                out.timelineDurationMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_timelineDurationMs);
            }
        }
        else if (key == "speedMultiplier") {
            if (val.is_number()) {
                out.speedMultiplier = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_speedMultiplier);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sequenceId)) {
        obj["sequenceId"] = nlohmann::json(value.sequenceId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_clipId)) {
        obj["clipId"] = nlohmann::json(value.clipId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sourceAssetId)) {
        obj["sourceAssetId"] = nlohmann::json(value.sourceAssetId);
    }
    if (value.sourceTakeId.has_value()) {
        obj["sourceTakeId"] = nlohmann::json(*value.sourceTakeId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sourceStartMs)) {
        obj["sourceStartMs"] = nlohmann::json(value.sourceStartMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_sourceEndMs)) {
        obj["sourceEndMs"] = nlohmann::json(value.sourceEndMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_timelineStartMs)) {
        obj["timelineStartMs"] = nlohmann::json(value.timelineStartMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_timelineDurationMs)) {
        obj["timelineDurationMs"] = nlohmann::json(value.timelineDurationMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext::kOmitted_speedMultiplier)) {
        obj["speedMultiplier"] = nlohmann::json(value.speedMultiplier);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_schemaVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_batchId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_requestId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_candidateId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_variationId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_variationIndex);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "destinationKind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionDestinationKind(val.get_ref<const std::string&>())) {
                    out.destinationKind = *parsed;
                    out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_destinationKind);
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
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_destinationId);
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
                    out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_operation);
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
                out.references = [&]() { std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem(el)); } return v; }();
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
                out.speech = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech(val);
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
                out.playableWindow = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(val);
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
                out.sourceContext = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext(val);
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

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_batchId)) {
        obj["batchId"] = nlohmann::json(value.batchId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_requestId)) {
        obj["requestId"] = nlohmann::json(value.requestId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_candidateId)) {
        obj["candidateId"] = nlohmann::json(value.candidateId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_variationId)) {
        obj["variationId"] = nlohmann::json(value.variationId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_variationIndex)) {
        obj["variationIndex"] = nlohmann::json(value.variationIndex);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_destinationKind)) {
        obj["destinationKind"] = nlohmann::json(std::string(toJsonString(value.destinationKind)));
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_destinationId)) {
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
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot::kOmitted_operation)) {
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
        obj["references"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.references)) { a.push_back(toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotReferencesItem(el)); } return a; }();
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
        obj["speech"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSpeech(*value.speech);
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
        obj["playableWindow"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(*value.playableWindow);
    }
    if (value.parentTakeId.has_value()) {
        obj["parentTakeId"] = nlohmann::json(*value.parentTakeId);
    }
    if (value.sourceContext.has_value()) {
        obj["sourceContext"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotSourceContext(*value.sourceContext);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "word") {
            if (val.is_string()) {
                out.word = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem::kOmitted_word);
            }
        }
        else if (key == "startMs") {
            if (val.is_number()) {
                out.startMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem::kOmitted_startMs);
            }
        }
        else if (key == "endMs") {
            if (val.is_number()) {
                out.endMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem::kOmitted_endMs);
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

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem::kOmitted_word)) {
        obj["word"] = nlohmann::json(value.word);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem::kOmitted_startMs)) {
        obj["startMs"] = nlohmann::json(value.startMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem::kOmitted_endMs)) {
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

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_assetId);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_durationMs);
            }
        }
        else if (key == "playback") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionCandidateResultAudioPlayback(val.get_ref<const std::string&>())) {
                    out.playback = *parsed;
                    out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_playback);
                }
            }
        }
        else if (key == "words") {
            if (val.is_array()) {
                out.words = [&]() { std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_words);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_durationMs)) {
        obj["durationMs"] = nlohmann::json(value.durationMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_playback)) {
        obj["playback"] = nlohmann::json(std::string(toJsonString(value.playback)));
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio::kOmitted_words)) {
        obj["words"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.words)) { a.push_back(toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sourceDurationMs") {
            if (val.is_number()) {
                out.sourceDurationMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult::kOmitted_sourceDurationMs);
            }
        }
        else if (key == "playableWindow") {
            if (val.is_object()) {
                out.playableWindow = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(val);
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult::kOmitted_playableWindow);
            }
        }
        else if (key == "audio") {
            if (val.is_object()) {
                out.audio = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult::kOmitted_sourceDurationMs)) {
        obj["sourceDurationMs"] = nlohmann::json(value.sourceDurationMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult::kOmitted_playableWindow)) {
        obj["playableWindow"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshotPlayableWindow(value.playableWindow);
    }
    if (value.audio.has_value()) {
        obj["audio"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudio(*value.audio);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult(value); }

PatchScriptInputDocumentSectionsItemLinesItemTakesItem fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItemTakesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "candidateId") {
            if (val.is_string()) {
                out.candidateId = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "batchId") {
            if (val.is_string()) {
                out.batchId = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "variationId") {
            if (val.is_string()) {
                out.variationId = detail::trimString(val.get_ref<const std::string&>());
            }
        }
        else if (key == "variationIndex") {
            if (val.is_number()) {
                out.variationIndex = detail::toInt64(val);
            }
        }
        else if (key == "productionSnapshot") {
            if (val.is_object()) {
                out.productionSnapshot = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot(val);
            }
        }
        else if (key == "productionResult") {
            if (val.is_object()) {
                out.productionResult = fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_id);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_assetId);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_durationMs);
            }
        }
        else if (key == "words") {
            if (val.is_array()) {
                out.words = [&]() { std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_words);
            }
        }
        else if (key == "textSnapshot") {
            if (val.is_string()) {
                out.textSnapshot = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_textSnapshot);
            }
        }
        else if (key == "voiceSnapshot") {
            if (val.is_null()) {
                out.voiceSnapshot = std::nullopt;
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_voiceSnapshot);
            } else {
                if (val.is_object()) {
                    out.voiceSnapshot = fromJson_PatchScriptInputDocumentCastItemVoice(val);
                    out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_voiceSnapshot);
                }
            }
        }
        else if (key == "directionSnapshot") {
            if (val.is_string()) {
                out.directionSnapshot = val.get<std::string>();
            }
        }
        else if (key == "speedSnapshot") {
            if (val.is_null()) {
                out.speedSnapshot = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.speedSnapshot = Nullable<double>{val.get<double>()};
                }
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_createdAt);
            }
        }
        else if (key == "favorite") {
            if (val.is_boolean()) {
                out.favorite = val.get<bool>();
            }
        }
        else if (key == "costCredits") {
            if (val.is_number()) {
                out.costCredits = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItem(const PatchScriptInputDocumentSectionsItemLinesItemTakesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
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
        obj["productionSnapshot"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionSnapshot(*value.productionSnapshot);
    }
    if (value.productionResult.has_value()) {
        obj["productionResult"] = toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResult(*value.productionResult);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_durationMs)) {
        obj["durationMs"] = nlohmann::json(value.durationMs);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_words)) {
        obj["words"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.words)) { a.push_back(toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItemProductionResultAudioWordsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_textSnapshot)) {
        obj["textSnapshot"] = nlohmann::json(value.textSnapshot);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_voiceSnapshot)) {
        if (value.voiceSnapshot.has_value()) {
            obj["voiceSnapshot"] = toJson_PatchScriptInputDocumentCastItemVoice(*value.voiceSnapshot);
        } else {
            obj["voiceSnapshot"] = nullptr;
        }
    }
    if (value.directionSnapshot.has_value()) {
        obj["directionSnapshot"] = nlohmann::json(*value.directionSnapshot);
    }
    if (value.speedSnapshot.has_value()) {
        if (value.speedSnapshot->value.has_value()) {
            obj["speedSnapshot"] = nlohmann::json(*value.speedSnapshot->value);
        } else {
            obj["speedSnapshot"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItemTakesItem::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (value.favorite.has_value()) {
        obj["favorite"] = nlohmann::json(*value.favorite);
    }
    if (value.costCredits.has_value()) {
        obj["costCredits"] = nlohmann::json(*value.costCredits);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItemTakesItem& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItem(value); }

PatchScriptInputDocumentSectionsItemLinesItem fromJson_PatchScriptInputDocumentSectionsItemLinesItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItemLinesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItem::kOmitted_id);
            }
        }
        else if (key == "speakerId") {
            if (val.is_null()) {
                out.speakerId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.speakerId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItem::kOmitted_text);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            }
        }
        else if (key == "pauseAfterMs") {
            if (val.is_number()) {
                out.pauseAfterMs = val.get<double>();
            }
        }
        else if (key == "targetDurationMs") {
            if (val.is_number()) {
                out.targetDurationMs = val.get<double>();
            }
        }
        else if (key == "voiceOverride") {
            if (val.is_null()) {
                out.voiceOverride = Nullable<PatchScriptInputDocumentCastItemVoice>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.voiceOverride = Nullable<PatchScriptInputDocumentCastItemVoice>{fromJson_PatchScriptInputDocumentCastItemVoice(val)};
                }
            }
        }
        else if (key == "takes") {
            if (val.is_array()) {
                out.takes = [&]() { std::vector<PatchScriptInputDocumentSectionsItemLinesItemTakesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItem(el)); } return v; }();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItemLinesItem::kOmitted_takes);
            }
        }
        else if (key == "currentTakeId") {
            if (val.is_null()) {
                out.currentTakeId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.currentTakeId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItemLinesItem(const PatchScriptInputDocumentSectionsItemLinesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.speakerId.has_value()) {
        if (value.speakerId->value.has_value()) {
            obj["speakerId"] = nlohmann::json(*value.speakerId->value);
        } else {
            obj["speakerId"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItem::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.pauseAfterMs.has_value()) {
        obj["pauseAfterMs"] = nlohmann::json(*value.pauseAfterMs);
    }
    if (value.targetDurationMs.has_value()) {
        obj["targetDurationMs"] = nlohmann::json(*value.targetDurationMs);
    }
    if (value.voiceOverride.has_value()) {
        if (value.voiceOverride->value.has_value()) {
            obj["voiceOverride"] = toJson_PatchScriptInputDocumentCastItemVoice(*value.voiceOverride->value);
        } else {
            obj["voiceOverride"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItemLinesItem::kOmitted_takes)) {
        obj["takes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.takes)) { a.push_back(toJson_PatchScriptInputDocumentSectionsItemLinesItemTakesItem(el)); } return a; }();
    }
    if (value.currentTakeId.has_value()) {
        if (value.currentTakeId->value.has_value()) {
            obj["currentTakeId"] = nlohmann::json(*value.currentTakeId->value);
        } else {
            obj["currentTakeId"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItemLinesItem& value) { return toJson_PatchScriptInputDocumentSectionsItemLinesItem(value); }

PatchScriptInputDocumentSectionsItem fromJson_PatchScriptInputDocumentSectionsItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentSectionsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItem::kOmitted_id);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
            }
        }
        else if (key == "lines") {
            if (val.is_array()) {
                out.lines = [&]() { std::vector<PatchScriptInputDocumentSectionsItemLinesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSectionsItemLinesItem(el)); } return v; }();
                out.omittedFields_.reset(PatchScriptInputDocumentSectionsItem::kOmitted_lines);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocumentSectionsItem(const PatchScriptInputDocumentSectionsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.title.has_value()) {
        obj["title"] = nlohmann::json(*value.title);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSectionsItem::kOmitted_lines)) {
        obj["lines"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.lines)) { a.push_back(toJson_PatchScriptInputDocumentSectionsItemLinesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSectionsItem& value) { return toJson_PatchScriptInputDocumentSectionsItem(value); }

PatchScriptInputDocumentSetupWriterModel fromJson_PatchScriptInputDocumentSetupWriterModel(const nlohmann::json& obj) {
    PatchScriptInputDocumentSetupWriterModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSetupWriterModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSetupWriterModel::kOmitted_id);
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

nlohmann::json toJson_PatchScriptInputDocumentSetupWriterModel(const PatchScriptInputDocumentSetupWriterModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupWriterModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupWriterModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSetupWriterModel& value) { return toJson_PatchScriptInputDocumentSetupWriterModel(value); }

PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem fromJson_PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem(const nlohmann::json& obj) {
    PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProductionReferenceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem::kOmitted_kind);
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
                out.omittedFields_.reset(PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem::kOmitted_asset_id);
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

nlohmann::json toJson_PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem(const PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem::kOmitted_asset_id)) {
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

nlohmann::json toJson(const PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem& value) { return toJson_PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem(value); }

PatchScriptInputDocumentSetupCreativeContextOrigin fromJson_PatchScriptInputDocumentSetupCreativeContextOrigin(const nlohmann::json& obj) {
    PatchScriptInputDocumentSetupCreativeContextOrigin out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "document_id") {
            if (val.is_string()) {
                out.document_id = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchScriptInputDocumentSetupCreativeContextOrigin::kOmitted_document_id);
            }
        }
        else if (key == "document_kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_CreativeContextOriginDocumentKind(val.get_ref<const std::string&>())) {
                    out.document_kind = *parsed;
                    out.omittedFields_.reset(PatchScriptInputDocumentSetupCreativeContextOrigin::kOmitted_document_kind);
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

nlohmann::json toJson_PatchScriptInputDocumentSetupCreativeContextOrigin(const PatchScriptInputDocumentSetupCreativeContextOrigin& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupCreativeContextOrigin::kOmitted_document_id)) {
        obj["document_id"] = nlohmann::json(value.document_id);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupCreativeContextOrigin::kOmitted_document_kind)) {
        obj["document_kind"] = nlohmann::json(std::string(toJsonString(value.document_kind)));
    }
    if (value.authoring_fingerprint.has_value()) {
        obj["authoring_fingerprint"] = nlohmann::json(*value.authoring_fingerprint);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSetupCreativeContextOrigin& value) { return toJson_PatchScriptInputDocumentSetupCreativeContextOrigin(value); }

PatchScriptInputDocumentSetupCreativeContext fromJson_PatchScriptInputDocumentSetupCreativeContext(const nlohmann::json& obj) {
    PatchScriptInputDocumentSetupCreativeContext out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
                out.omittedFields_.reset(PatchScriptInputDocumentSetupCreativeContext::kOmitted_schema_version);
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
                out.reference_bindings = [&]() { std::vector<PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = fromJson_PatchScriptInputDocumentSetupCreativeContextOrigin(val);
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

nlohmann::json toJson_PatchScriptInputDocumentSetupCreativeContext(const PatchScriptInputDocumentSetupCreativeContext& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetupCreativeContext::kOmitted_schema_version)) {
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
        obj["reference_bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reference_bindings)) { a.push_back(toJson_PatchScriptInputDocumentSetupCreativeContextReferenceBindingsItem(el)); } return a; }();
    }
    if (value.origin.has_value()) {
        obj["origin"] = toJson_PatchScriptInputDocumentSetupCreativeContextOrigin(*value.origin);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSetupCreativeContext& value) { return toJson_PatchScriptInputDocumentSetupCreativeContext(value); }

PatchScriptInputDocumentSetup fromJson_PatchScriptInputDocumentSetup(const nlohmann::json& obj) {
    PatchScriptInputDocumentSetup out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "stage") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ScriptSetupStage(val.get_ref<const std::string&>())) {
                    out.stage = *parsed;
                    out.omittedFields_.reset(PatchScriptInputDocumentSetup::kOmitted_stage);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "brief") {
            if (val.is_string()) {
                out.brief = val.get<std::string>();
                out.omittedFields_.reset(PatchScriptInputDocumentSetup::kOmitted_brief);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "format") {
            if (val.is_string()) {
                out.format = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "length_seconds") {
            if (val.is_number()) {
                out.length_seconds = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "pace") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ScriptPace(val.get_ref<const std::string&>())) {
                    out.pace = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "language") {
            if (val.is_string()) {
                out.language = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "writer_model") {
            if (val.is_object()) {
                out.writer_model = fromJson_PatchScriptInputDocumentSetupWriterModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "creative_context") {
            if (val.is_object()) {
                out.creative_context = fromJson_PatchScriptInputDocumentSetupCreativeContext(val);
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

nlohmann::json toJson_PatchScriptInputDocumentSetup(const PatchScriptInputDocumentSetup& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetup::kOmitted_stage)) {
        obj["stage"] = nlohmann::json(std::string(toJsonString(value.stage)));
    }
    if (!value.omittedFields_.test(PatchScriptInputDocumentSetup::kOmitted_brief)) {
        obj["brief"] = nlohmann::json(value.brief);
    }
    if (value.format.has_value()) {
        obj["format"] = nlohmann::json(*value.format);
    }
    if (value.length_seconds.has_value()) {
        obj["length_seconds"] = nlohmann::json(*value.length_seconds);
    }
    if (value.pace.has_value()) {
        obj["pace"] = nlohmann::json(std::string(toJsonString(*value.pace)));
    }
    if (value.language.has_value()) {
        obj["language"] = nlohmann::json(*value.language);
    }
    if (value.writer_model.has_value()) {
        obj["writer_model"] = toJson_PatchScriptInputDocumentSetupWriterModel(*value.writer_model);
    }
    if (value.creative_context.has_value()) {
        obj["creative_context"] = toJson_PatchScriptInputDocumentSetupCreativeContext(*value.creative_context);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocumentSetup& value) { return toJson_PatchScriptInputDocumentSetup(value); }

PatchScriptInputDocument fromJson_PatchScriptInputDocument(const nlohmann::json& obj) {
    PatchScriptInputDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "cast") {
            if (val.is_array()) {
                out.cast = [&]() { std::vector<PatchScriptInputDocumentCastItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentCastItem(el)); } return v; }();
                out.omittedFields_.reset(PatchScriptInputDocument::kOmitted_cast);
            }
        }
        else if (key == "sections") {
            if (val.is_array()) {
                out.sections = [&]() { std::vector<PatchScriptInputDocumentSectionsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchScriptInputDocumentSectionsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchScriptInputDocument::kOmitted_sections);
            }
        }
        else if (key == "setup") {
            if (val.is_object()) {
                out.setup = fromJson_PatchScriptInputDocumentSetup(val);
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
        else if (key == "creative_context") {
            if (val.is_object()) {
                out.creative_context = fromJson_PatchScriptInputDocumentSetupCreativeContext(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchScriptInputDocument(const PatchScriptInputDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchScriptInputDocument::kOmitted_cast)) {
        obj["cast"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.cast)) { a.push_back(toJson_PatchScriptInputDocumentCastItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchScriptInputDocument::kOmitted_sections)) {
        obj["sections"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.sections)) { a.push_back(toJson_PatchScriptInputDocumentSectionsItem(el)); } return a; }();
    }
    if (value.setup.has_value()) {
        obj["setup"] = toJson_PatchScriptInputDocumentSetup(*value.setup);
    }
    if (value.templateId.has_value()) {
        if (value.templateId->value.has_value()) {
            obj["templateId"] = nlohmann::json(*value.templateId->value);
        } else {
            obj["templateId"] = nullptr;
        }
    }
    if (value.creative_context.has_value()) {
        obj["creative_context"] = toJson_PatchScriptInputDocumentSetupCreativeContext(*value.creative_context);
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInputDocument& value) { return toJson_PatchScriptInputDocument(value); }

PatchScriptInput fromJson_PatchScriptInput(const nlohmann::json& obj) {
    PatchScriptInput out;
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
                out.document = fromJson_PatchScriptInputDocument(val);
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
        else if (key == "storyboardId") {
            if (val.is_null()) {
                out.storyboardId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.storyboardId = Nullable<std::string>{val.get<std::string>()};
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

nlohmann::json toJson_PatchScriptInput(const PatchScriptInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchScriptInputDocument(*value.document);
    }
    if (value.timelineId.has_value()) {
        if (value.timelineId->value.has_value()) {
            obj["timelineId"] = nlohmann::json(*value.timelineId->value);
        } else {
            obj["timelineId"] = nullptr;
        }
    }
    if (value.storyboardId.has_value()) {
        if (value.storyboardId->value.has_value()) {
            obj["storyboardId"] = nlohmann::json(*value.storyboardId->value);
        } else {
            obj["storyboardId"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const PatchScriptInput& value) { return toJson_PatchScriptInput(value); }

ScriptUpdateInput fromJson_ScriptUpdateInput(const nlohmann::json& obj) {
    ScriptUpdateInput out;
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
                out.document = fromJson_PatchScriptInputDocument(val);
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
        else if (key == "storyboardId") {
            if (val.is_null()) {
                out.storyboardId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.storyboardId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptUpdateInput::kOmitted_id);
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

nlohmann::json toJson_ScriptUpdateInput(const ScriptUpdateInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchScriptInputDocument(*value.document);
    }
    if (value.timelineId.has_value()) {
        if (value.timelineId->value.has_value()) {
            obj["timelineId"] = nlohmann::json(*value.timelineId->value);
        } else {
            obj["timelineId"] = nullptr;
        }
    }
    if (value.storyboardId.has_value()) {
        if (value.storyboardId->value.has_value()) {
            obj["storyboardId"] = nlohmann::json(*value.storyboardId->value);
        } else {
            obj["storyboardId"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ScriptUpdateInput::kOmitted_id)) {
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

nlohmann::json toJson(const ScriptUpdateInput& value) { return toJson_ScriptUpdateInput(value); }

ScriptUpdateOutput fromJson_ScriptUpdateOutput(const nlohmann::json& obj) {
    ScriptUpdateOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ScriptUpdateOutput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ScriptUpdateOutput::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ScriptUpdateOutput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_ScriptDocument(val);
                out.omittedFields_.reset(ScriptUpdateOutput::kOmitted_document);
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
        else if (key == "storyboardId") {
            if (val.is_string()) {
                out.storyboardId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ScriptUpdateOutput::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ScriptUpdateOutput::kOmitted_updatedAt);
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

nlohmann::json toJson_ScriptUpdateOutput(const ScriptUpdateOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ScriptUpdateOutput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ScriptUpdateOutput::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ScriptUpdateOutput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ScriptUpdateOutput::kOmitted_document)) {
        obj["document"] = toJson_ScriptDocument(value.document);
    }
    if (value.timelineId.has_value()) {
        obj["timelineId"] = nlohmann::json(*value.timelineId);
    }
    if (value.storyboardId.has_value()) {
        obj["storyboardId"] = nlohmann::json(*value.storyboardId);
    }
    if (!value.omittedFields_.test(ScriptUpdateOutput::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ScriptUpdateOutput::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const ScriptUpdateOutput& value) { return toJson_ScriptUpdateOutput(value); }

}  // namespace nodetool::protocol::scripts
