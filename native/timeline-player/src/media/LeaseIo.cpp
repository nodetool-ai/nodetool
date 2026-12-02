#include "media/LeaseIo.h"

extern "C" {
#include <libavformat/avformat.h>
}

#include <QUrl>
#include <limits>

namespace nt {

std::optional<nodetool::host::Error> acquireLocalInput(MediaInput& input, std::stop_token stop) {
    auto* path = std::get_if<std::string>(&input);
    if (!path) return {};
    std::string name = *path;
    const auto url = QUrl::fromEncoded(QByteArray::fromStdString(name));
    const auto scheme = url.scheme();
    if (scheme == u"file") {
        auto local = url;
        if (local.host().compare(QStringLiteral("localhost"), Qt::CaseInsensitive) == 0) local.setHost({});
#ifdef _WIN32
        name = local.toLocalFile().toStdString();
#else
        auto bytes = QByteArray::fromPercentEncoding(local.path(QUrl::FullyEncoded).toLatin1());
        if (!local.host().isEmpty()) bytes.prepend("//" + local.host().toUtf8());
        name = bytes.toStdString();
#endif
    } else {
        if (scheme.size() > 1) return {};
        const char* protocol = avio_find_protocol_name(path->c_str());
        if (protocol && std::string_view(protocol) != "file") return {};
    }
#ifdef _WIN32
    auto lease = nodetool::host::MediaLease::openLocal(std::u8string(name.begin(), name.end()), stop);
#else
    auto lease = nodetool::host::MediaLease::openLocal(name, stop);
#endif
    if (!lease) return lease.error();
    input = std::move(lease).value();
    return {};
}

void AvioCloser::operator()(AVIOContext* context) const {
    // FFmpeg can replace the original probe buffer.
    av_freep(static_cast<void*>(&context->buffer));
    avio_context_free(&context);
}

AvioPtr makeReadIo(void* source, int (*read)(void*, uint8_t*, int), int64_t (*seek)(void*, int64_t, int)) {
    constexpr int size = 64 * 1024;
    std::unique_ptr<uint8_t, decltype(&av_free)> buffer(static_cast<uint8_t*>(av_malloc(size)), av_free);
    if (!buffer) return {};
    AvioPtr io(avio_alloc_context(buffer.get(), size, 0, source, read, nullptr, seek));
    if (io) io->buffer = buffer.release();
    return io;
}

LeaseIo::LeaseIo(const nodetool::host::MediaLease& lease, std::stop_token stop)
    : LeaseIo(lease.openReader(), stop, lease.filenameHint()) {}

LeaseIo::LeaseIo(std::unique_ptr<nodetool::host::ByteReader> reader, std::stop_token stop, std::string filenameHint)
    : m_reader(std::move(reader)), m_stop(stop), m_filenameHint(std::move(filenameHint)),
      m_context(m_reader ? makeReadIo(this, read, seek) : AvioPtr{}) {}

int LeaseIo::open(AVFormatContext** format) {
    if (!m_context || !*format) {
        avformat_free_context(*format);
        *format = nullptr;
        return AVERROR(ENOMEM);
    }
    m_interrupt = (*format)->interrupt_callback.callback;
    m_interruptContext = (*format)->interrupt_callback.opaque;
    (*format)->pb = m_context.get();
    (*format)->flags = static_cast<int>(static_cast<unsigned>((*format)->flags) | AVFMT_FLAG_CUSTOM_IO);
    return avformat_open_input(format, m_filenameHint.c_str(), nullptr, nullptr);
}

int LeaseIo::read(void* opaque, uint8_t* data, int size) try {
    auto& io = *static_cast<LeaseIo*>(opaque);
    if (size <= 0) return AVERROR(EINVAL);
    if (io.m_interrupt && io.m_interrupt(io.m_interruptContext)) return AVERROR_EXIT;
    const auto n = io.m_reader->read(io.m_offset, std::as_writable_bytes(std::span(data, size)),
                                     io.m_stop);
    if (!n) return n.error().code == nodetool::host::Errc::Cancelled ? AVERROR_EXIT : AVERROR(EIO);
    io.m_offset += static_cast<int64_t>(n.value());
    return n.value() ? static_cast<int>(n.value()) : AVERROR_EOF;
} catch (const std::bad_alloc&) {
    return AVERROR(ENOMEM);
} catch (const std::exception&) {
    // Thread creation and synchronization failures cannot cross FFmpeg's callback.
    return AVERROR(EIO);
}

int64_t LeaseIo::seek(void* opaque, int64_t offset, int whence) {
    auto& io = *static_cast<LeaseIo*>(opaque);
    const auto size = static_cast<int64_t>(io.m_reader->size());
    int64_t base = 0;
    switch (static_cast<unsigned>(whence) & ~static_cast<unsigned>(AVSEEK_FORCE)) {
    case AVSEEK_SIZE: return size;
    case SEEK_SET: break;
    case SEEK_CUR: base = io.m_offset; break;
    case SEEK_END: base = size; break;
    default: return AVERROR(EINVAL);
    }
    if (offset < -base || offset > std::numeric_limits<int64_t>::max() - base) return AVERROR(EINVAL);
    io.m_offset = base + offset;
    return io.m_offset;
}

} // namespace nt
