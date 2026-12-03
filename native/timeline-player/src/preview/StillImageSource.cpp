#include "preview/StillImageSource.h"

#include <QImageReader>
#include <QIODevice>

#include <atomic>
#include <mutex>
#include <thread>
#include <utility>

namespace nt {

struct StillImageSource::Decode {
    std::mutex mutex;
    QImage image;
    std::atomic<bool> done{false};
};

namespace {
// Image decode thread only. QImageReader can probe and seek the same open file.
class ImageDevice final : public QIODevice {
public:
    ImageDevice(const nodetool::host::MediaLease& lease, std::stop_token stop)
        : m_reader(lease.openReader()), m_stop(stop) {
        if (m_reader) open(ReadOnly);
    }
    qint64 size() const override { return m_reader ? static_cast<qint64>(m_reader->size()) : 0; }

    bool seek(qint64 offset) override {
        if (!QIODevice::seek(offset)) return false;
        m_offset = offset;
        return true;
    }

private:
    qint64 readData(char* data, qint64 length) override {
        if (!m_reader) return -1;
        if (length <= 0) return 0;
        auto n = m_reader->read(m_offset, std::as_writable_bytes(std::span(data, static_cast<size_t>(length))), m_stop);
        if (!n) return -1;
        m_offset += n.value();
        return static_cast<qint64>(n.value());
    }
    qint64 writeData(const char*, qint64) override { return -1; }
    std::unique_ptr<nodetool::host::ByteReader> m_reader;
    std::stop_token m_stop;
    std::uint64_t m_offset = 0;
};
} // namespace

QSize StillImageSource::imageSize(const LeasedInput& input, std::stop_token stop) {
    ImageDevice device(input.lease, stop);
    QImageReader reader(&device, QByteArray::fromStdString(input.extension));
    if (!reader.canRead()) return {};
    QSize size = reader.size();
    if (reader.transformation() & QImageIOHandler::TransformationRotate90) size.transpose();
    return size;
}

QImage StillImageSource::readImage(const LeasedInput& input, std::stop_token stop) {
    ImageDevice device(input.lease, stop);
    QImageReader imageReader(&device, QByteArray::fromStdString(input.extension));
    imageReader.setAutoTransform(true);
    return imageReader.read().convertToFormat(QImage::Format_RGBA8888_Premultiplied);
}

void StillImageSource::prepareImagePlugins() {
    [[maybe_unused]] static const auto plugins = QImageReader::supportedImageFormats();
}

StillImageSource::StillImageSource(LeasedInput input, QSize size, std::shared_ptr<void> pins,
                                   std::function<void()> beforeRead)
    : m_decode(std::make_shared<Decode>()), m_size(size) {
    prepareImagePlugins();
    m_worker = std::jthread([decode = m_decode, input = std::move(input), pins = std::move(pins),
                             beforeRead = std::move(beforeRead)](std::stop_token stop) mutable {
        if (beforeRead) beforeRead();
        auto image = readImage(input, stop);
        {
            std::lock_guard lock(decode->mutex);
            decode->image = std::move(image);
        }
        decode->done = true;
    });
}

// The stop ends a read in progress, so the join waits for at most one read call.
StillImageSource::~StillImageSource() = default;

std::jthread StillImageSource::retireWorker() {
    m_worker.request_stop();
    return std::move(m_worker);
}

LayerFrame StillImageSource::frameAt(const FrameContext& ctx, double) {
    LayerFrame frame;
    if (!m_texture) {
        if (!ctx.rhi || !ctx.updates || !m_decode->done) return frame;
        QImage image;
        {
            std::lock_guard lock(m_decode->mutex);
            image = std::move(m_decode->image);
        }
        if (image.isNull()) return frame;
        m_size = image.size();
        m_texture.reset(ctx.rhi->newTexture(QRhiTexture::RGBA8, m_size));
        if (!m_texture->create()) {
            m_texture.reset();
            return frame;
        }
        ctx.updates->uploadTexture(m_texture.get(), image);
        frame.cpuCopies = 1;
    }
    frame.format = LayerFrame::Format::Rgba8Premultiplied;
    // Encoded sRGB, uploaded without transfer conversion, like raster layers.
    frame.transfer = "iec61966-2-1";
    frame.planes[0] = m_texture.get();
    frame.size = m_size;
    return frame;
}

}  // namespace nt
