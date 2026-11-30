#pragma once
#include "assets/PreparedAssets.h"
#include "document/Document.h"
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::game {

inline constexpr AssetLimits BrowserModelLimits{
    8 * 1024 * 1024, 16 * 1024 * 1024, 50000, 150000, 1000};

struct BrowserAssetImportSettings {
  std::optional<std::size_t> maxVertices;
  std::optional<std::size_t> maxIndices;
  std::optional<std::size_t> maxNodes;
  bool operator==(const BrowserAssetImportSettings &) const = default;
};

struct BrowserAssetManifestEntry {
  std::string id;
  std::string kind;
  std::string digest;
  std::string path;
  std::uint64_t size = 0;
  std::vector<std::string> dependencies;
  std::optional<BrowserAssetImportSettings> importSettings;
  bool operator==(const BrowserAssetManifestEntry &) const = default;
};

struct BrowserModelRequest {
  std::string id;
  std::vector<BrowserAssetManifestEntry> manifest;
  bool operator==(const BrowserModelRequest &) const = default;
};

struct BrowserPreparedImage {
  std::string mimeType;
  ModelImageSource source;
  bool operator==(const BrowserPreparedImage &other) const {
    return mimeType == other.mimeType &&
           source.assetId == other.source.assetId &&
           source.offset == other.source.offset &&
           source.length == other.source.length &&
           source.digest == other.source.digest;
  }
};

struct BrowserModelResult {
  std::vector<std::vector<ModelPrimitive>> meshes;
  std::vector<ModelMaterial> materials;
  std::vector<BrowserPreparedImage> images;
  std::vector<ModelNode> nodes;
  std::vector<int> roots;
  std::vector<ModelSkin> skins;
  std::vector<ModelAnimation> animations;
  AssetJson source;
};

BrowserModelResult buildBrowserModelResult(const PreparedModel &model);

BrowserModelResult prepareBrowserModelTyped(
    const BrowserModelRequest &request,
    const std::filesystem::path &assetRoot,
    AssetLimits limits = BrowserModelLimits);

BrowserModelResult prepareBrowserModelTyped(const BrowserModelRequest &request);

BrowserModelRequest browserModelRequestFromJson(const Json &envelope);
Json browserModelResultToJson(const BrowserModelResult &result);
Json prepareBrowserModel(const Json &envelope);

} // namespace nodetool::game
