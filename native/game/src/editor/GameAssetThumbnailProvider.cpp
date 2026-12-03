#include "GameAssetThumbnailProvider.h"
#include <QImage>
#include <QImageReader>
#include <QMetaObject>
#include <QThreadPool>
#include <QUrl>
#include <memory>
#include <mutex>
#include <utility>

namespace nodetool::game {
namespace {

// Thread affinity: created and destroyed on the Qt Quick request thread; worker pool
// decodes image bytes off the GUI thread and posts completion via Qt::QueuedConnection.
// SharedState is guarded by SharedState::mutex; image_ and errorString_ are guarded by
// resultMutex_ so textureFactory() may safely read them from the render thread.
class ThumbnailImageResponse final : public QQuickImageResponse {
public:
  ThumbnailImageResponse(QString filePath, const QSize &requestedSize)
      : state_(std::make_shared<SharedState>()) {
    {
      std::scoped_lock lock(state_->mutex);
      state_->owner = this;
    }

    if (filePath.isEmpty()) {
      std::shared_ptr<SharedState> shared = state_;
      QMetaObject::invokeMethod(
          this,
          [shared = std::move(shared)]() {
            ThumbnailImageResponse *target = nullptr;
            {
              std::scoped_lock lock(shared->mutex);
              if (shared->cancelled || shared->owner == nullptr) {
                return;
              }
              target = shared->owner;
            }
            target->complete(QImage{}, QStringLiteral("Asset thumbnail path not found"));
          },
          Qt::QueuedConnection);
      return;
    }

    // Shared between the response and the thread-pool task so destruction/cancel never races
    // with the worker posting completion back to this QObject's thread.
    std::shared_ptr<SharedState> shared = state_;
    QThreadPool::globalInstance()->start([shared = std::move(shared), path = std::move(filePath),
                                          targetSize = requestedSize]() {
      {
        std::scoped_lock lock(shared->mutex);
        if (shared->cancelled || shared->owner == nullptr) {
          return;
        }
      }

      QImageReader reader(path);
      reader.setAutoTransform(true);
      if (targetSize.isValid() && targetSize.width() > 0 && targetSize.height() > 0) {
        const QSize originalSize = reader.size();
        if (originalSize.isValid()) {
          const QSize scaled = originalSize.scaled(targetSize, Qt::KeepAspectRatio);
          if (scaled.width() > 0 && scaled.height() > 0 &&
              (scaled.width() < originalSize.width() || scaled.height() < originalSize.height())) {
            reader.setScaledSize(scaled);
          }
        }
      }

      QImage decoded = reader.read();
      QString error;
      if (decoded.isNull()) {
        error = reader.errorString().isEmpty() ? QStringLiteral("Failed to decode image")
                                               : reader.errorString();
      } else if (targetSize.isValid() && targetSize.width() > 0 && targetSize.height() > 0 &&
                 (decoded.width() > targetSize.width() || decoded.height() > targetSize.height())) {
        decoded = decoded.scaled(targetSize, Qt::KeepAspectRatio, Qt::SmoothTransformation);
      }

      std::scoped_lock lock(shared->mutex);
      if (shared->cancelled || shared->owner == nullptr) {
        return;
      }
      // Qt::QueuedConnection only posts an event to owner's thread while lock keeps owner
      // alive until ~ThumbnailImageResponse() can acquire the same mutex.
      QMetaObject::invokeMethod(
          shared->owner,
          [shared, img = std::move(decoded), err = std::move(error)]() mutable {
            ThumbnailImageResponse *target = nullptr;
            {
              std::scoped_lock innerLock(shared->mutex);
              if (shared->cancelled || shared->owner == nullptr) {
                return;
              }
              target = shared->owner;
            }
            target->complete(std::move(img), std::move(err));
          },
          Qt::QueuedConnection);
    });
  }

  ~ThumbnailImageResponse() override {
    std::scoped_lock lock(state_->mutex);
    state_->cancelled = true;
    state_->owner = nullptr;
  }

  ThumbnailImageResponse(const ThumbnailImageResponse &) = delete;
  ThumbnailImageResponse &operator=(const ThumbnailImageResponse &) = delete;
  ThumbnailImageResponse(ThumbnailImageResponse &&) = delete;
  ThumbnailImageResponse &operator=(ThumbnailImageResponse &&) = delete;

  QQuickTextureFactory *textureFactory() const override {
    std::scoped_lock lock(resultMutex_);
    if (image_.isNull()) {
      return nullptr;
    }
    return QQuickTextureFactory::textureFactoryForImage(image_);
  }

  QString errorString() const override {
    std::scoped_lock lock(resultMutex_);
    return errorString_;
  }

  void cancel() override {
    bool shouldEmitFinished = false;
    {
      std::scoped_lock lock(state_->mutex);
      state_->cancelled = true;
      if (!state_->finishedEmitted) {
        state_->finishedEmitted = true;
        shouldEmitFinished = true;
      }
    }
    if (shouldEmitFinished) {
      emit finished();
    }
  }

private:
  struct SharedState {
    std::mutex mutex;
    // Guarded by mutex.
    bool cancelled = false;
    bool finishedEmitted = false;
    ThumbnailImageResponse *owner = nullptr;
  };

  void complete(QImage image, QString error) {
    {
      std::scoped_lock lock(resultMutex_);
      image_ = std::move(image);
      errorString_ = std::move(error);
    }
    bool shouldEmitFinished = false;
    {
      std::scoped_lock lock(state_->mutex);
      if (!state_->finishedEmitted) {
        state_->finishedEmitted = true;
        shouldEmitFinished = true;
      }
    }
    if (shouldEmitFinished) {
      emit finished();
    }
  }

  // Shared with worker lambda so async decode can observe cancellation/destruction safely.
  std::shared_ptr<SharedState> state_;
  mutable std::mutex resultMutex_;
  // Guarded by resultMutex_.
  QImage image_;
  QString errorString_;
};

} // namespace

GameAssetThumbnailProvider::GameAssetThumbnailProvider()
    : store_(std::make_shared<AssetPathStore>()) {}

GameAssetThumbnailProvider::GameAssetThumbnailProvider(std::shared_ptr<AssetPathStore> store)
    : store_(store ? std::move(store) : std::make_shared<AssetPathStore>()) {}

void GameAssetThumbnailProvider::setAssetPaths(std::map<std::string, std::string> paths) {
  std::scoped_lock lock(store_->mutex);
  store_->paths = std::move(paths);
}

QString GameAssetThumbnailProvider::resolvePath(const QString &id) const {
  std::scoped_lock lock(store_->mutex);
  auto findKey = [&](const QString &candidate) -> QString {
    const auto it = store_->paths.find(candidate.toStdString());
    if (it != store_->paths.end()) {
      return QString::fromStdString(it->second);
    }
    return {};
  };

  if (QString direct = findKey(id); !direct.isEmpty()) {
    return direct;
  }

  const qsizetype queryIdx = id.indexOf(QLatin1Char('?'));
  const QString stripped = queryIdx >= 0 ? id.left(queryIdx) : id;
  if (stripped != id) {
    if (QString withoutQuery = findKey(stripped); !withoutQuery.isEmpty()) {
      return withoutQuery;
    }
  }

  const QString decoded = QUrl::fromPercentEncoding(stripped.toUtf8());
  if (decoded != stripped) {
    if (QString fromDecoded = findKey(decoded); !fromDecoded.isEmpty()) {
      return fromDecoded;
    }
  }
  return {};
}

QQuickImageResponse *GameAssetThumbnailProvider::requestImageResponse(const QString &id,
                                                                      const QSize &requestedSize) {
  const QString path = resolvePath(id);
  // NOLINT(cppcoreguidelines-owning-memory): Qt Quick takes ownership of the returned response.
  return new ThumbnailImageResponse(path, requestedSize);
}

} // namespace nodetool::game
