#pragma once

#include "nodetool/core/result.h"

#include <nlohmann/json.hpp>

#include <cstddef>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::daemon::server::examples {

struct ThumbnailData {
    std::vector<std::byte> bytes;
    std::string contentType;
};

// Resolves the directory containing shipped workflow example JSON files
// (NODETOOL_EXAMPLES_DIR, packaged app resources beside nodetool-daemon, or
// packages/base-nodes/nodetool/examples/nodetool-base in a repo checkout).
// Empty when no directory exists.
std::filesystem::path findExamplesDir();

// Derives the sibling thumbnail assets directory for `examplesDir`
// (<examplesDir>/../../assets/<package>).
std::filesystem::path findAssetsDir(const std::filesystem::path& examplesDir);

// Lightweight workflow example list matching GET /api/workflows/examples:
// {"workflows": [...]}. Caches by directory path and mtime.
nlohmann::json listExamples(std::string_view query = {});

// Whether `procedure` is one of the workflows.examples* read methods.
bool serves(std::string_view procedure) noexcept;

// Loads one full example workflow JSON (including graph) by filename, slug,
// display name, or id from the examples directory.
Result<nlohmann::json> loadExample(std::string_view packageName, std::string_view exampleRef);

// Reads one thumbnail image file from the examples assets directory.
Result<ThumbnailData> readThumbnail(std::string_view filename);

} // namespace nodetool::daemon::server::examples
