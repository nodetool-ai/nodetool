#pragma once

#include "nodetool/core/result.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

// Wire error codes of daemon.md 4.5 and their client Errc.
namespace nodetool::daemon::wire {

enum class ErrorCode : std::uint8_t {
    GrantDenied, Unauthorized, Conflict, Validation, SchemaDowngrade, AttachDenied, NotFound, InUse,
    SchemaTooNew, WrongDatabase, ShuttingDown, Busy, TooLarge, Unsupported, Cancelled, ManifestMismatch,
    Incompatible, Protocol, Corrupt, Unavailable, FileChanged, SqlError, Internal
};

std::string_view toString(ErrorCode code) noexcept;
// Exact wire spelling. An unknown code is nullopt; a receiver treats it as Internal.
std::optional<ErrorCode> parseErrorCode(std::string_view text) noexcept;
// The Errc column of 4.5.
Errc toErrc(ErrorCode code) noexcept;
// The retryable column of 4.5.
bool defaultRetryable(ErrorCode code) noexcept;

// Immutable value. The `error` object of a response, also carried by goodbye.
struct WireError {
    ErrorCode code = ErrorCode::Internal;
    std::string message;
    bool retryable = false;
    nlohmann::json data = nullptr;

    // A WireError with the retryable value of 4.5.
    static WireError make(ErrorCode code, std::string message, nlohmann::json data = nullptr);
};

// The client Error: `conflict` copies data.currentUpdatedAt to subject,
// `validation` copies data.unknownFields to unknownFields.
Error toCoreError(const WireError& error);

} // namespace nodetool::daemon::wire
