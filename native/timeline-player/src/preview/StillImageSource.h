#pragma once

#include "media/LeaseIo.h"

#include "preview/LayerSource.h"

#include <QImage>

#include <functional>
#include <memory>
#include <thread>

namespace nt {

// A still image as one premultiplied RGBA8 texture. It keeps the alpha channel
// that the YUV decoder path rejects (D10a), so a transparent PNG draws as
// the web preview does. A worker thread decodes the file. The render thread
// uploads it once and then reuses the texture.
// Render thread only. The worker shares the decode result under its mutex.
class StillImageSource final : public LayerSource {
public:
    StillImageSource(LeasedInput input, QSize size, std::shared_ptr<void> mediaLeases,
                     std::function<void()> beforeRead);
    static void prepareImagePlugins();
    static QImage readImage(const LeasedInput& input, std::stop_token stop);
    static QSize imageSize(const LeasedInput& input, std::stop_token stop);
    ~StillImageSource() override;
    // Stops the decode and hands its thread to the caller, which joins it off
    // the render thread. Without this the destructor joins.
    std::jthread retireWorker();

    QSize frameSize() const override { return m_size; }
    LayerFrame frameAt(const FrameContext& ctx, double sourceTimeMs) override;

private:
    struct Decode;
    // The decode thread and render read the result in either order.
    std::shared_ptr<Decode> m_decode;
    QSize m_size;
    std::unique_ptr<QRhiTexture> m_texture;
    // Declared last: its destructor stops and joins the decode before the members above go.
    std::jthread m_worker;
};

}  // namespace nt
