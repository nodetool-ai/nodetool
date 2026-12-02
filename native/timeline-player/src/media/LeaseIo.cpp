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
        const char* protocol = avio_find_protocol_name(path->c_str());
        const bool schemeUrl = !scheme.isEmpty() && name.compare(scheme.size(), 3, "://") == 0;
        if (protocol ? std::string_view(protocol) != "file" : schemeUrl) return {};
    }
#ifdef _WIN32
    auto lease = nodetool::host::MediaLease::openLocal(std::u8string(name.begin(), name.end()), stop);
#else
    auto lease = nodetool::host::MediaLease::openLocal(name, stop);
#endif
    if (!lease) return lease.error();
    const auto dot = name.rfind('.');
    std::string suffix = dot == name.npos ? std::string{} : name.substr(dot + 1);
    if (suffix.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") != suffix.npos) suffix.clear();
    input = LeasedInput(std::move(lease).value(), std::move(suffix));
    return {};
}

void LeaseIo::AvioCloser::operator()(AVIOContext* context) const {
    // FFmpeg can replace the original probe buffer.
    av_freep(static_cast<void*>(&context->buffer));
    avio_context_free(&context);
}

LeaseIo::LeaseIo(std::unique_ptr<nodetool::host::ByteReader> reader, std::stop_token stop)
    : m_reader(std::move(reader)), m_stop(stop) {
    constexpr int size = 64 * 1024;
    if (!m_reader) return;
    std::unique_ptr<uint8_t, decltype(&av_free)> buffer(static_cast<uint8_t*>(av_malloc(size)), av_free);
    if (!buffer) return;
    m_context.reset(avio_alloc_context(buffer.get(), size, 0, this, read, nullptr, seek));
    if (m_context) buffer.release(); // NOLINT(bugprone-unused-return-value) The AVIOContext already holds this pointer.
}

int LeaseIo::openInput(AVFormatContext** format, const MediaInput& input, std::stop_token stop,
                       std::unique_ptr<LeaseIo>& io) {
    if (const auto* path = std::get_if<std::string>(&input)) {
        return avformat_open_input(format, path->c_str(), nullptr, nullptr);
    }
    std::unique_ptr<AVFormatContext, decltype(&avformat_free_context)> context(
        std::exchange(*format, nullptr), avformat_free_context);
    const auto& local = std::get<LeasedInput>(input);
    io = std::make_unique<LeaseIo>(local.lease.openReader(), stop);
    if (!io->m_context || !context) return AVERROR(ENOMEM);
    io->m_interrupt = context->interrupt_callback.callback;
    io->m_interruptContext = context->interrupt_callback.opaque;
    context->pb = io->m_context.get();
    context->flags = static_cast<int>(static_cast<unsigned>(context->flags) | AVFMT_FLAG_CUSTOM_IO);
    const auto hint = local.extension.empty() ? std::string{} : "input." + local.extension;
    *format = context.release();
    return avformat_open_input(format, hint.c_str(), nullptr, nullptr);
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
    // Exceptions must not cross FFmpeg's callback.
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
