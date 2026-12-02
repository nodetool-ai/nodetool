#include "preview/StillImageSource.h"

#include <QImageReader>
#include <QIODevice>
#include <QFileInfo>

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
        : m_reader(lease.openReader()), m_stop(stop) { open(ReadOnly); }
    qint64 size() const override { return static_cast<qint64>(m_reader->size()); }

private:
    qint64 readData(char* data, qint64 length) override {
        if (length <= 0) return 0;
        auto n = m_reader->read(static_cast<std::uint64_t>(pos()), std::as_writable_bytes(std::span(data, static_cast<size_t>(length))), m_stop);
        if (!n) return -1;
        return static_cast<qint64>(n.value());
    }
    qint64 writeData(const char*, qint64) override { return -1; }
    std::unique_ptr<nodetool::host::ByteReader> m_reader;
    std::stop_token m_stop;
};

QByteArray formatHint(const nodetool::host::MediaLease& lease) {
    return QFileInfo(QString::fromStdString(lease.filenameHint())).suffix().toLatin1();
}
} // namespace

QSize StillImageSource::imageSize(const nodetool::host::MediaLease& lease, std::stop_token stop) {
    ImageDevice device(lease, stop);
    QImageReader reader(&device, formatHint(lease));
    if (!reader.canRead()) return {};
    QSize size = reader.size();
    if (reader.transformation() & QImageIOHandler::TransformationRotate90) size.transpose();
    return size;
}

bool StillImageSource::canRead(const QString& path) {
    QImageReader reader(path);
    return reader.canRead() && reader.size().isValid();
}

void StillImageSource::prepareImagePlugins() {
    [[maybe_unused]] static const auto plugins = QImageReader::supportedImageFormats();
}

StillImageSource::StillImageSource(const QString& path, std::shared_ptr<void> pins, std::function<void()> beforeRead)
    : m_decode(std::make_shared<Decode>()) {
    start(path, std::move(pins), std::move(beforeRead));
}

StillImageSource::StillImageSource(nodetool::host::MediaLease lease, QSize size, std::shared_ptr<void> pins,
                                   std::function<void()> beforeRead)
    : m_decode(std::make_shared<Decode>()), m_size(size) {
    start(std::move(lease), std::move(pins), std::move(beforeRead));
}

void StillImageSource::start(std::variant<QString, nodetool::host::MediaLease> input, std::shared_ptr<void> pins,
                             std::function<void()> beforeRead) {
    prepareImagePlugins();
    std::thread([decode = m_decode, input = std::move(input), pins = std::move(pins),
                 beforeRead = std::move(beforeRead), stop = m_stop.get_token()]() mutable {
        if (beforeRead) beforeRead();
        if (const auto* path = std::get_if<QString>(&input)) {
            auto opened = nodetool::host::MediaLease::openLocal(path->toStdU16String(), stop);
            if (!opened) return;
            input = std::move(opened).value();
        }
        const auto& lease = std::get<nodetool::host::MediaLease>(input);
        ImageDevice device(lease, stop);
        QImageReader imageReader(&device, formatHint(lease));
        imageReader.setAutoTransform(true);
        auto image = imageReader.read().convertToFormat(QImage::Format_RGBA8888_Premultiplied);
        {
            std::lock_guard lock(decode->mutex);
            decode->image = std::move(image);
        }
        decode->done = true;
    }).detach();
}

StillImageSource::~StillImageSource() { m_stop.request_stop(); }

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
