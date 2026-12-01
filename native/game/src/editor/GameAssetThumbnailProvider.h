#pragma once
#include <QQuickAsyncImageProvider>
#include <QSize>
#include <QString>
#include <map>
#include <memory>
#include <mutex>
#include <string>

namespace nodetool::game {

// Thread-safe shared path table owned jointly by EditorController and any
// QQmlEngine-owned GameAssetThumbnailProvider instances so engine/controller
// destruction order can never dangle.
struct AssetPathStore {
  mutable std::mutex mutex;
  // Guarded by mutex.
  std::map<std::string, std::string> paths;
};

// Thread affinity: thread-safe. setAssetPaths() or shared AssetPathStore updates
// run on the Qt GUI thread; requestImageResponse() may be invoked from Qt Quick's
// loader or GUI thread.
class GameAssetThumbnailProvider final : public QQuickAsyncImageProvider {
public:
  GameAssetThumbnailProvider();
  explicit GameAssetThumbnailProvider(std::shared_ptr<AssetPathStore> store);
  ~GameAssetThumbnailProvider() override = default;

  GameAssetThumbnailProvider(const GameAssetThumbnailProvider &) = delete;
  GameAssetThumbnailProvider &operator=(const GameAssetThumbnailProvider &) = delete;
  GameAssetThumbnailProvider(GameAssetThumbnailProvider &&) = delete;
  GameAssetThumbnailProvider &operator=(GameAssetThumbnailProvider &&) = delete;

  void setAssetPaths(std::map<std::string, std::string> paths);
  std::shared_ptr<AssetPathStore> pathStore() const noexcept { return store_; }

  QQuickImageResponse *requestImageResponse(const QString &id, const QSize &requestedSize) override;

private:
  QString resolvePath(const QString &id) const;

  // Shared with EditorController across QQmlEngine ownership boundaries.
  std::shared_ptr<AssetPathStore> store_;
};

} // namespace nodetool::game
