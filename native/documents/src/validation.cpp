#include "timeline_validation.h"

#include <nodetool/documents/documents.h>
#include <nodetool/protocol/generated/timeline_validators.h>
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

    std::string message = "invalid timeline save input";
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

} // namespace

namespace detail {

Result<void> validateTimelineUpdateJson(const Json& input) {
    if (!input.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    const auto validated = protocol::timeline::validate_timelineUpdateInput(input);
    return toDocumentsResult(validated);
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
    if (request.kind != DocumentKind::Timeline) {
        return {};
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
    }
    return detail::validateTimelineUpdateJson(input);
}

std::vector<std::string> refsOf(std::string_view json) {
    return protocol::refsOf(json);
}

std::vector<std::string> refsOf(std::span<const std::byte> json) {
    return protocol::refsOf(viewAsString(json));
}

std::vector<std::string> refsOf(const Bytes& bytes) {
    return refsOf(bytes.view());
}

std::vector<std::string> refsOf(const DocumentEnvelope& envelope) {
    return refsOf(envelope.body);
}

} // namespace nodetool::documents
