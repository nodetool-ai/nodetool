#pragma once

#include <nodetool/host/media.h>

#include "preview/LayerSource.h"

#include <QImage>
#include <QString>

#include <functional>
#include <memory>

namespace nt {

// A still image as one premultiplied RGBA8 texture. It keeps the alpha channel
// that the YUV decoder path rejects (D10a), so a transparent PNG draws as
// the web preview does. A worker thread decodes the file. The render thread
// uploads it once and then reuses the texture.
// Render thread only. The worker shares the decode result under its mutex.
class StillImageSource final : public LayerSource {
public:
    explicit StillImageSource(const QString& path, std::shared_ptr<void> mediaLeases = {},
                              std::function<void()> beforeRead = {});
    StillImageSource(nodetool::host::MediaLease lease, QSize size, std::shared_ptr<void> mediaLeases,
                     std::function<void()> beforeRead);
    static void prepareImagePlugins();
    static QSize imageSize(const nodetool::host::MediaLease& lease, std::stop_token stop);
    ~StillImageSource() override;

    QSize frameSize() const override { return m_size; }
    LayerFrame frameAt(const FrameContext& ctx, double sourceTimeMs) override;

    // Whether the file decodes as an image (QImageReader can read it).
    static bool canRead(const QString& path);

private:
    struct Decode;
    void start(std::variant<QString, nodetool::host::MediaLease> input, std::shared_ptr<void> pins, std::function<void()> beforeRead);
    // Detached image decode and render can finish in either order.
    std::shared_ptr<Decode> m_decode;
    std::stop_source m_stop;
    QSize m_size;
    std::unique_ptr<QRhiTexture> m_texture;
};

}  // namespace nt
