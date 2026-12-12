#include "timeline_validation.h"

#include <nodetool/documents/document_writer.h>
#include <nodetool/documents/documents.h>
#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/sketch_validators.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/timeline_validators.h>
#include <nodetool/protocol/generated/workflows_validators.h>
#include <nodetool/protocol/refs.h>
#include <nodetool/protocol/validation.h>

#include <algorithm>
#include <cstddef>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::documents {

namespace {

using Json = nlohmann::json;

// Mirrors UNKNOWN_FIELDS_IN_MESSAGE in packages/websocket/src/trpc/error-formatter.ts.
constexpr std::size_t kUnknownFieldsInMessage = 5;

std::string_view viewAsString(std::span<const std::byte> bytes) noexcept {
    if (bytes.empty()) return {};
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

std::string stripPrefix(std::string path, std::string_view prefix) {
    if (!prefix.empty() && path.starts_with(prefix)) {
        path.erase(0, prefix.size());
    }
    return path;
}

Error formatUnknownFieldsError(std::vector<std::string> fields) {
    std::string named;
    const std::size_t shown = std::min(fields.size(), kUnknownFieldsInMessage);
    for (std::size_t i = 0; i < shown; ++i) {
        if (i > 0) named += ", ";
        named += fields[i];
    }
    std::string message = "The document has fields the schema does not declare: " + named;
    if (fields.size() > kUnknownFieldsInMessage) {
        message += " and " + std::to_string(fields.size() - kUnknownFieldsInMessage) + " more";
    }
    message += ". Nothing was saved.";

    std::string joined;
    for (std::size_t i = 0; i < fields.size(); ++i) {
        if (i > 0) joined.push_back(',');
        joined += fields[i];
    }
    return Error{Errc::Invalid, std::move(message), std::move(joined), false, std::move(fields)};
}

Result<void> toDocumentsResult(const protocol::ValidationResult& res, std::string_view stripPathPrefix = {}) {
    if (res.success) return {};
    if (auto unknown = protocol::unknownFieldPaths(res.issues); unknown.has_value() && !unknown->empty()) {
        if (!stripPathPrefix.empty()) {
            for (auto& path : *unknown) {
                path = stripPrefix(std::move(path), stripPathPrefix);
            }
        }
        return formatUnknownFieldsError(std::move(*unknown));
    }

    std::string message = "invalid save input";
    std::string subject;
    if (!res.issues.empty()) {
        const auto& first = res.issues.front();
        subject = stripPrefix(protocol::formatIssuePath(first.path), stripPathPrefix);
        if (!subject.empty() && !first.message.empty()) {
            message = subject + ": " + first.message;
        } else if (!first.message.empty()) {
            message = first.message;
        }
    }
    return Error{Errc::Invalid, std::move(message), std::move(subject), false, {}};
}

// Mirrors parseStored in packages/document-services/src/refs.ts.
Json parseStoredJson(const Json& value) {
    if (!value.is_string()) return value;
    const auto& text = value.get_ref<const std::string&>();
    if (text.empty()) return nullptr;
    const Json parsed = Json::parse(text, nullptr, false);
    return parsed.is_discarded() ? value : parsed;
}

} // namespace

namespace detail {

Result<void> validateTimelineUpdateJson(const Json& input) {
    if (!input.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    if (const auto opsIt = input.find("ops"); opsIt != input.end()) {
        if (auto opsOk = validateTimelineOpsJson(opsIt->dump()); !opsOk) {
            return opsOk.error();
        }
        Json stripped = input;
        stripped.erase("ops");
        return toDocumentsResult(protocol::timeline::validate_timelineUpdateInput(stripped));
    }
    const auto validated = protocol::timeline::validate_timelineUpdateInput(input);
    return toDocumentsResult(validated);
}

Result<void> validateWorkflowUpdateJson(const Json& input) {
    const auto graphIt = input.find("graph");
    if (graphIt == input.end() || graphIt->is_null()) {
        return {};
    }
    if (!graphIt->is_object() || !graphIt->contains("nodes") || !(*graphIt)["nodes"].is_array() ||
        !graphIt->contains("edges") || !(*graphIt)["edges"].is_array()) {
        return Error{Errc::Invalid, "graph must be an object with nodes and edges lists", "graph"};
    }
    const std::string id =
        (input.contains("id") && input["id"].is_string()) ? input["id"].get<std::string>() : std::string("wf");
    const auto checked =
        protocol::workflows::validate_updateInput(Json{{"id", id}, {"name", ""}, {"access", "private"}, {"graph", *graphIt}});
    protocol::ValidationResult graphOnly;
    for (const auto& issue : checked.issues) {
        const auto* first = issue.path.empty() ? nullptr : std::get_if<std::string>(&issue.path.front());
        if (first != nullptr && *first == "graph") {
            graphOnly.issues.push_back(issue);
        }
    }
    graphOnly.success = graphOnly.issues.empty();
    return toDocumentsResult(graphOnly);
}

Result<void> validateSaveInputJson(DocumentKind kind, const Json& input) {
    if (!input.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    switch (kind) {
    case DocumentKind::Timeline: return validateTimelineUpdateJson(input);
    case DocumentKind::Script: return toDocumentsResult(protocol::scripts::validate_scriptUpdateInput(input));
    case DocumentKind::Storyboard: return toDocumentsResult(protocol::storyboards::validate_storyboardUpdateInput(input));
    case DocumentKind::JsScript: return toDocumentsResult(protocol::jsscript::validate_jsScriptUpdateInput(input));
    case DocumentKind::Application:
        return toDocumentsResult(protocol::application::validate_applicationUpdateInput(input));
    case DocumentKind::Workflow: return validateWorkflowUpdateJson(input);
    case DocumentKind::ImageDocument:
        return toDocumentsResult(protocol::sketch::validate_imageDocumentUpdateInput(input));
    // No native save schema yet: the backend checks this.
    case DocumentKind::NativeGame: return {};
    }
    return {};
}

} // namespace detail

Result<void> validateTimelineSaveInput(std::string_view inputJson) {
    const Json parsed = Json::parse(inputJson, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    if (parsed.contains("id")) {
        return detail::validateTimelineUpdateJson(parsed);
    }
    const auto validated = protocol::timeline::validate_patchTimelineInput(parsed);
    return toDocumentsResult(validated);
}

Result<void> validateTimelineSaveInput(std::span<const std::byte> inputJson) {
    return validateTimelineSaveInput(viewAsString(inputJson));
}

Result<void> validateTimelineDocument(std::string_view documentJson) {
    const Json parsed = Json::parse(documentJson, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) {
        return Error{Errc::Invalid, "timeline document is not a JSON object", {}};
    }
    const Json wrapped = Json{{"document", parsed}};
    const auto validated = protocol::timeline::validate_patchTimelineInput(wrapped);
    return toDocumentsResult(validated, "document.");
}

Result<void> validateTimelineDocument(std::span<const std::byte> documentJson) {
    return validateTimelineDocument(viewAsString(documentJson));
}

Result<void> validateSaveRequest(const SaveRequest& request) {
    if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
        return Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}};
    }
    switch (request.kind) {
    case DocumentKind::Timeline:
    case DocumentKind::Script:
    case DocumentKind::Storyboard:
    case DocumentKind::JsScript:
    case DocumentKind::Application:
    case DocumentKind::Workflow:
    case DocumentKind::ImageDocument: break;
    case DocumentKind::NativeGame: return {};
    }
    const Json body = Json::parse(viewAsString(request.body.view()), nullptr, false);
    if (body.is_discarded() || !body.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    Json input = body;
    input["id"] = request.id;
    input["baseUpdatedAt"] = request.base.updatedAt;
    input["mutationId"] = request.mutationId;
    if (!request.editingInstance.empty()) {
        input["editingInstance"] = request.editingInstance;
    } else {
        input.erase("editingInstance");
    }
    return detail::validateSaveInputJson(request.kind, input);
}

std::vector<std::string> refsOf(std::string_view json) {
    return protocol::refsOf(json);
}

std::optional<std::int64_t> detail::nativeGameRevisionOf(std::span<const std::byte> saveBody) {
    const Json parsed = Json::parse(viewAsString(saveBody), nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
    const auto document = parsed.find("document");
    if (document == parsed.end() || !document->is_object()) return std::nullopt;
    const auto revision = document->find("revision");
    if (revision == document->end() || !revision->is_number_integer()) return std::nullopt;
    return revision->get<std::int64_t>();
}

std::optional<std::string> detail::nativeGameDocumentOf(std::span<const std::byte> saveBody) {
    const Json parsed = Json::parse(viewAsString(saveBody), nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return std::nullopt;
    const auto document = parsed.find("document");
    if (document == parsed.end() || !document->is_object()) return std::nullopt;
    return document->dump();
}

detail::NativeGameReply detail::splitNativeGameReply(std::string_view reply) {
    Json parsed = Json::parse(reply, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) return {std::string(reply), {}};
    std::string workspaceId;
    if (const auto found = parsed.find("workspaceId"); found != parsed.end()) {
        if (found->is_string()) workspaceId = found->get<std::string>();
        parsed.erase(found);
    }
    return {parsed.dump(), std::move(workspaceId)};
}

std::vector<std::string> refsOf(std::span<const std::byte> json) {
    return protocol::refsOf(viewAsString(json));
}

std::vector<std::string> refsOf(const Bytes& bytes) {
    return refsOf(bytes.view());
}

std::vector<std::string> refsOf(const DocumentEnvelope& envelope) {
    const std::string_view raw = viewAsString(envelope.body.view());
    const Json parsed = Json::parse(raw, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) {
        return {};
    }

    // Project onto the exact content fields REF_KIND_SOURCES scans in packages/document-services/src/refs.ts.
    switch (envelope.kind) {
        case DocumentKind::Workflow: {
            if (const auto it = parsed.find("graph"); it != parsed.end()) {
                return protocol::refsOf(parseStoredJson(*it).dump());
            }
            if (const auto wf = parsed.find("workflow"); wf != parsed.end() && wf->is_object()) {
                if (const auto it = wf->find("graph"); it != wf->end()) {
                    return protocol::refsOf(parseStoredJson(*it).dump());
                }
            }
            return {};
        }
        case DocumentKind::ImageDocument: {
            Json projected = Json::object();
            if (const auto it = parsed.find("document"); it != parsed.end()) {
                projected["document"] = parseStoredJson(*it);
            }
            if (const auto it = parsed.find("thumbnailAssetId"); it != parsed.end()) {
                projected["thumbnail_asset_id"] = *it;
            } else if (const auto snake = parsed.find("thumbnail_asset_id"); snake != parsed.end()) {
                projected["thumbnail_asset_id"] = *snake;
            }
            return projected.empty() ? std::vector<std::string>{} : protocol::refsOf(projected.dump());
        }
        // REF_KIND_SOURCES scans the `document` column of both.
        case DocumentKind::JsScript:
        case DocumentKind::Application:
        case DocumentKind::Storyboard:
        case DocumentKind::Script: {
            if (const auto it = parsed.find("document"); it != parsed.end()) {
                return protocol::refsOf(parseStoredJson(*it).dump());
            }
            return {};
        }
        case DocumentKind::Timeline: {
            if (const auto it = parsed.find("document"); it != parsed.end()) {
                return protocol::refsOf(parseStoredJson(*it).dump());
            }
            // TimelineSequenceResponse flattens TimelineDocument onto the sequence row.
            // Strip row metadata keys so only document content fields are scanned.
            Json projected = parsed;
            for (const char* key : {"id", "projectId", "project_id", "workflowId", "workflow_id", "name", "fps",
                                    "width", "height", "durationMs", "duration_ms", "createdAt", "created_at",
                                    "updatedAt", "updated_at", "schemaVersion", "schema_version", "user_id",
                                    "revision", "file_path", "file_hash", "file_error"}) {
                projected.erase(key);
            }
            return protocol::refsOf(projected.dump());
        }
        case DocumentKind::NativeGame:
            // A native game is no reference-set kind (REF_KIND_SOURCES has no
            // entry). Its assets are digests in its workspace, not asset ids.
            return {};
    }
    return {};
}

} // namespace nodetool::documents
