#pragma once

// The pictures of Library tiles in local mode. A local asset row has no
// thumb_url, because no server made one. The browser gives each picture,
// video and audio row the URL of localPreviewUrl() (LocalPreviewUrl.h), and
// this provider makes the picture from the asset's file, as the server's
// thumbnail.ts does:
//
// - The file comes from the Host media store first: a thumbnail that the
//   server made before (<id>_thumb.jpg), so a tile shows what the server path
//   shows, or an old server asset stored by id under <data folder>/assets.
// - When the store finds no file, the daemon names it (assets.localPath): a
//   file in the project folder, or an old server asset with another name. The
//   job asks, because a Host lane thread (where the store's resolver runs)
//   may not wait. The daemon checked that the file stays in its folder.
// - A picture fits in POSTER_MAX_PX, a video shows the frame one second in
//   (the first frame of a shorter clip), and audio shows a blue waveform on
//   black, as showwavespic draws it.
// - Work runs on the two threads of the provider, never on the GUI thread.
//   Results persist in a ThumbnailDiskCache folder of their own, keyed by the
//   file's revision (device, inode, change and modification time).
// - A request larger than POSTER_MAX_PX for a picture (the lightbox) decodes
//   the original at that size and is not stored.

#include "assets/librarypreview/LocalPreviewUrl.h"

#include <nodetool/media/media.h>

#include <QQuickAsyncImageProvider>
#include <QString>
#include <QThreadPool>

#include <atomic>
#include <functional>
#include <memory>
#include <stop_token>

class QQmlEngine;

namespace nt::server {
class TimelineHost;
}

namespace nt::assets {

struct LocalPreviewStats {
    int decodes = 0;           // pictures made from a file
    int diskHits = 0;          // pictures read from the disk cache
    int guiThreadDecodes = 0;  // jobs that ran on the GUI thread (tests: none)
};

// Thread-safe. The QML image reader thread calls requestImageResponse, and the
// jobs run on m_pool. The media source and the cache folder are immutable, and
// the counters are atomics.
class LocalAssetPreviewProvider final : public QQuickAsyncImageProvider {
public:
    // Called on the job threads, so it must be thread-safe.
    using MediaSource = std::function<std::shared_ptr<nodetool::MediaStore>()>;
    // The file the daemon names for an asset, or empty. Called on the job
    // threads, which may wait; it must be thread-safe and honor `stop`.
    using LocalPathSource = std::function<QString(const std::string& assetId, std::stop_token stop)>;

    LocalAssetPreviewProvider(MediaSource media, LocalPathSource localPath, QString cacheDirectory);
    ~LocalAssetPreviewProvider() override;
    LocalAssetPreviewProvider(const LocalAssetPreviewProvider&) = delete;
    LocalAssetPreviewProvider& operator=(const LocalAssetPreviewProvider&) = delete;

    QQuickImageResponse* requestImageResponse(const QString& id, const QSize& requestedSize) override;
    LocalPreviewStats stats() const;

    struct Counters {
        std::atomic<int> decodes{0};
        std::atomic<int> diskHits{0};
        std::atomic<int> guiThreadDecodes{0};
    };

private:
    const MediaSource m_media;
    const LocalPathSource m_localPath;
    const QString m_cacheDirectory;
    // Shared with the jobs, which count after the provider's call returns.
    std::shared_ptr<Counters> m_counters = std::make_shared<Counters>();
    std::stop_source m_shutdown;
    // Last member: the destructor drains it before the members it reads go.
    QThreadPool m_pool;
};

// Installs the provider on `engine`, which owns it, in place of one installed
// before. It reads files through `host`'s media store and daemon. An empty
// `cacheDirectory` is the default folder beside the thumbnail cache.
void installLocalAssetPreviews(QQmlEngine& engine, std::weak_ptr<nt::server::TimelineHost> host,
                               QString cacheDirectory = {});
// The provider installed on `engine`, or null.
LocalAssetPreviewProvider* localAssetPreviews(QQmlEngine& engine);

}  // namespace nt::assets
