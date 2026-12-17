#pragma once

#include <string>
#include <string_view>
#include <vector>

namespace nodetool::protocol {

// Single-pass streaming JSON reference scanner mirroring
// `packages/protocol/src/closure.ts` `refsOf()`.
//
// Extracts deduplicated, lexicographically sorted 32-hex asset IDs from:
// - `asset://` locators
// - `/api/storage/<id>.<ext>` and `/api/storage/<owner>/<id>_{thumb,proxy}.<ext>` URLs
// - 32-hex values (or nested arrays of them) under keys matching `/(?:asset|entity)_?ids?$/i`
// - 32-hex keys of objects under keys matching `/by_?asset_?id$/i`
// - `ntlayer:` base64 JSON sketch layer envelopes
//
// Falls back to scanning `input` as a bare string when `input` is not valid JSON.
// Stateless and thread-safe.
std::vector<std::string> refsOf(std::string_view input);

// True if `value` is exactly 32 lowercase hexadecimal characters.
bool isAssetId(std::string_view value) noexcept;

} // namespace nodetool::protocol
