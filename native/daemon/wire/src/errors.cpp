#include "nodetool/daemon/wire/errors.h"

#include <array>
#include <utility>

namespace nodetool::daemon::wire {
namespace {

struct Row {
    ErrorCode code;
    std::string_view text;
    Errc errc;
    bool retryable;
};

// One row per line of the 4.5 table, in enum order.
constexpr std::array<Row, 23> kRows{{
    {ErrorCode::GrantDenied, "grant_denied", Errc::NotGranted, false},
    {ErrorCode::Unauthorized, "unauthorized", Errc::Unauthorized, false},
    {ErrorCode::Conflict, "conflict", Errc::Conflict, false},
    {ErrorCode::Validation, "validation", Errc::Invalid, false},
    {ErrorCode::SchemaDowngrade, "schema_downgrade", Errc::SchemaMismatch, false},
    {ErrorCode::AttachDenied, "attach_denied", Errc::NotGranted, false},
    {ErrorCode::NotFound, "not_found", Errc::NotFound, false},
    {ErrorCode::InUse, "in_use", Errc::Conflict, false},
    {ErrorCode::SchemaTooNew, "schema_too_new", Errc::SchemaMismatch, false},
    {ErrorCode::WrongDatabase, "wrong_database", Errc::Invalid, false},
    {ErrorCode::ShuttingDown, "shutting_down", Errc::Offline, true},
    {ErrorCode::Busy, "busy", Errc::Busy, true},
    {ErrorCode::TooLarge, "too_large", Errc::Invalid, false},
    {ErrorCode::Unsupported, "unsupported", Errc::Unsupported, false},
    {ErrorCode::Cancelled, "cancelled", Errc::Cancelled, false},
    {ErrorCode::ManifestMismatch, "manifest_mismatch", Errc::Invalid, true},
    {ErrorCode::Incompatible, "incompatible", Errc::Unsupported, false},
    {ErrorCode::Protocol, "protocol", Errc::Internal, false},
    {ErrorCode::Corrupt, "corrupt", Errc::Corrupt, false},
    {ErrorCode::Unavailable, "unavailable", Errc::Offline, false},
    {ErrorCode::FileChanged, "file_changed", Errc::Conflict, false},
    {ErrorCode::SqlError, "sql_error", Errc::Invalid, false},
    {ErrorCode::Internal, "internal", Errc::Internal, false},
}};

const Row& row(ErrorCode code) noexcept {
    const auto index = static_cast<std::size_t>(code);
    return index < kRows.size() ? kRows[index] : kRows.back();
}

} // namespace

std::string_view toString(ErrorCode code) noexcept { return row(code).text; }

std::optional<ErrorCode> parseErrorCode(std::string_view text) noexcept {
    for (const auto& r : kRows) if (r.text == text) return r.code;
    return std::nullopt;
}

Errc toErrc(ErrorCode code) noexcept { return row(code).errc; }

bool defaultRetryable(ErrorCode code) noexcept { return row(code).retryable; }

WireError WireError::make(ErrorCode code, std::string message, nlohmann::json data) {
    return {code, std::move(message), defaultRetryable(code), std::move(data)};
}

Error toCoreError(const WireError& error) {
    Error out{toErrc(error.code), error.message, {}, error.retryable};
    if (!error.data.is_object()) return out;
    if (error.code == ErrorCode::Conflict) {
        const auto it = error.data.find("currentUpdatedAt");
        if (it != error.data.end() && it->is_string()) out.subject = it->get<std::string>();
    } else if (error.code == ErrorCode::Validation) {
        const auto it = error.data.find("unknownFields");
        if (it != error.data.end() && it->is_array()) {
            for (const auto& field : *it) if (field.is_string()) out.unknownFields.push_back(field.get<std::string>());
        }
    } else if (!error.data.empty()) {
        // Q16: core::Error has no data field, so the other refusals carry
        // their `data` object as JSON text in the subject.
        out.subject = error.data.dump();
    }
    return out;
}

} // namespace nodetool::daemon::wire
