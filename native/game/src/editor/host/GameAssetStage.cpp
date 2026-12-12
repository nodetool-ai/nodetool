#include "editor/host/GameAssetStage.h"
#include <QFileInfo>
#include <algorithm>
#include <future>

namespace nodetool::game {
namespace {

template <class Assets> std::vector<AssetManifestEntry> manifestOf(const Assets &assets) {
  std::vector<AssetManifestEntry> entries;
  entries.reserve(assets.size());
  for (const auto &asset : assets) {
    AssetManifestEntry entry;
    entry.id = asset.id;
    entry.kind = std::string(schema::toJsonString(asset.kind));
    entry.path = asset.path;
    entry.digest = asset.digest;
    entry.size = static_cast<std::size_t>(std::max<std::int64_t>(0, asset.size));
    entry.dependencies = asset.dependencies;
    if (asset.importSettings.has_value()) {
      const auto &source = *asset.importSettings;
      using Omitted = schema::NativeGameAssetImportSettings;
      AssetImportSettings settings;
      if (!source.omittedFields_.test(Omitted::kOmitted_maxVertices) && source.maxVertices >= 0) {
        settings.maxVertices = static_cast<std::size_t>(source.maxVertices);
      }
      if (!source.omittedFields_.test(Omitted::kOmitted_maxIndices) && source.maxIndices >= 0) {
        settings.maxIndices = static_cast<std::size_t>(source.maxIndices);
      }
      if (!source.omittedFields_.test(Omitted::kOmitted_maxNodes) && source.maxNodes >= 0) {
        settings.maxNodes = static_cast<std::size_t>(source.maxNodes);
      }
      entry.importSettings = settings;
    }
    entries.push_back(std::move(entry));
  }
  return entries;
}

} // namespace

std::vector<AssetManifestEntry> assetManifestOf(const schema::NativeGameDocument &document) {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document)) {
    return manifestOf(doc3d->assets);
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document)) {
    return manifestOf(doc2d->assets);
  }
  return {};
}

GameAssetStage::GameAssetStage(QObject *parent)
    : QObject(parent), lane_(std::make_unique<nodetool::Lane>(1)),
      receiver_(nodetool::qt::Receiver::create(this)) {}

GameAssetStage::~GameAssetStage() = default;

void GameAssetStage::cancel() {
  releaseGeneration();
  ++generation_;
  task_ = nodetool::Task{};
}

void GameAssetStage::waitForLane() {
  auto ran = std::make_shared<std::promise<void>>();
  auto done = ran->get_future();
  if (lane_->post(nodetool::Priority::Default, [ran](std::stop_token) { ran->set_value(); })) {
    done.wait();
  }
}

void GameAssetStage::resetRoot(QString root) {
  cancel();
  root_ = std::move(root);
}

void FileGameAssetStage::setLocation(const QString &location) {
  auto root = location.isEmpty() ? QString{} : QFileInfo(location).absolutePath();
  // A save to another file in the same directory keeps the running load.
  if (root != this->root()) {
    resetRoot(std::move(root));
  }
}

GameAssetStage::Stager FileGameAssetStage::stager() const {
  return [](const std::vector<AssetManifestEntry> &manifest, StagedAssets current,
            std::stop_token) -> nodetool::Result<StagedAssets> {
    if (!manifest.empty() && current.root.isEmpty()) {
      return nodetool::Error{nodetool::Errc::Invalid,
                             "Save the document before loading workspace assets", {}};
    }
    return current;
  };
}

} // namespace nodetool::game
