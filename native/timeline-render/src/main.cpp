// Thread affinity: single-threaded CLI probe executable (main thread owns
// QCoreApplication/QGuiApplication, QRhi, QPainter, and FFmpeg contexts).

#include <QtCore/QBuffer>
#include <QtCore/QByteArray>
#include <QtCore/QCoreApplication>
#include <QtCore/QCryptographicHash>
#include <QtCore/QDir>
#include <QtCore/QFile>
#include <QtCore/QFileInfo>
#include <QtCore/QJsonArray>
#include <QtCore/QJsonDocument>
#include <QtCore/QJsonObject>
#include <QtCore/QString>
#include <QtCore/QStringList>
#include <QtCore/QTemporaryDir>
#include <QtCore/QVersionNumber>
#include <QtCore/qfloat16.h>
#include <QtGui/QColor>
#include <QtGui/QFont>
#include <QtGui/QFontDatabase>
#include <QtGui/QGuiApplication>
#include <QtGui/QImage>
#include <QtGui/QImageReader>
#include <QtGui/QImageWriter>
#include <QtGui/QMatrix4x4>
#include <QtGui/QPainter>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <rhi/qshader.h>

#if defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
#include <QtGui/QVulkanInstance>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <exception>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#ifndef _WIN32
#include <csignal>
#include <fcntl.h>
#include <unistd.h>
#else
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/audio_fifo.h>
#include <libavutil/channel_layout.h>
#include <libavutil/dict.h>
#include <libavutil/error.h>
#include <libavutil/imgutils.h>
#include <libavutil/log.h>
#include <libavutil/mathematics.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>
}

namespace {

constexpr int kExitOk = 0;
constexpr int kExitRuntimeError = 1;
constexpr int kExitUsageOrPolicyError = 2;
constexpr int kExitCancelled = 3;

// ---------------------------------------------------------------------------
// Async-signal-safe POSIX cancellation guard (TR-LOCK-1, native/AGENTS.md Rule 14)
// ---------------------------------------------------------------------------

#ifndef _WIN32
// Async-signal-safe stop flag written only by POSIX SIGTERM/SIGINT handler.
// POSIX signal handlers carry no user pointer, so a lock-free atomic flag is
// the only portable signal-safe channel back to the main thread.
std::atomic<bool> gCancelRequested{false};
static_assert(std::atomic<bool>::is_always_lock_free);

void handleTerminationSignal(int /*sig*/) noexcept
{
    gCancelRequested.store(true, std::memory_order_release);
}

bool isCancelRequested() noexcept
{
    return gCancelRequested.load(std::memory_order_acquire);
}

// Thread affinity: main thread only. Installs POSIX SIGTERM/SIGINT handlers so
// probe/encode loops unwind QTemporaryDir and unlink temp files cleanly.
class ScopedSignalGuard final {
public:
    ScopedSignalGuard() noexcept
    {
        gCancelRequested.store(false, std::memory_order_relaxed);
        struct sigaction action {};
        action.sa_handler = &handleTerminationSignal;
        sigemptyset(&action.sa_mask);
        action.sa_flags = SA_RESETHAND | SA_RESTART;
        m_termInstalled = (::sigaction(SIGTERM, &action, &m_oldTerm) == 0);
        m_intInstalled = (::sigaction(SIGINT, &action, &m_oldInt) == 0);
    }

    ~ScopedSignalGuard() noexcept
    {
        if (m_termInstalled) {
            (void)::sigaction(SIGTERM, &m_oldTerm, nullptr);
        }
        if (m_intInstalled) {
            (void)::sigaction(SIGINT, &m_oldInt, nullptr);
        }
    }

    ScopedSignalGuard(const ScopedSignalGuard&) = delete;
    ScopedSignalGuard& operator=(const ScopedSignalGuard&) = delete;
    ScopedSignalGuard(ScopedSignalGuard&&) = delete;
    ScopedSignalGuard& operator=(ScopedSignalGuard&&) = delete;

private:
    struct sigaction m_oldTerm {};
    struct sigaction m_oldInt {};
    bool m_termInstalled = false;
    bool m_intInstalled = false;
};

// Thread affinity: main thread only. RAII wrapper for one POSIX file descriptor (Rule 6).
class ScopedFd final {
public:
    explicit ScopedFd(int fd = -1) noexcept : m_fd(fd) {}
    ~ScopedFd() noexcept
    {
        if (m_fd >= 0) {
            (void)::close(m_fd);
            m_fd = -1;
        }
    }

    ScopedFd(const ScopedFd&) = delete;
    ScopedFd& operator=(const ScopedFd&) = delete;
    ScopedFd(ScopedFd&&) = delete;
    ScopedFd& operator=(ScopedFd&&) = delete;

    [[nodiscard]] int get() const noexcept { return m_fd; }
    [[nodiscard]] bool valid() const noexcept { return m_fd >= 0; }

    int closeChecked() noexcept
    {
        if (m_fd < 0) {
            return 0;
        }
        const int fd = m_fd;
        m_fd = -1;
        return ::close(fd);
    }

private:
    int m_fd = -1;
};
#else
bool isCancelRequested() noexcept
{
    return false;
}

// Thread affinity: main thread only. No-op placeholder on Windows.
class ScopedSignalGuard final {
public:
    ScopedSignalGuard() noexcept = default;
    ~ScopedSignalGuard() noexcept = default;
    ScopedSignalGuard(const ScopedSignalGuard&) = delete;
    ScopedSignalGuard& operator=(const ScopedSignalGuard&) = delete;
    ScopedSignalGuard(ScopedSignalGuard&&) = delete;
    ScopedSignalGuard& operator=(ScopedSignalGuard&&) = delete;
};

// Thread affinity: main thread only. RAII wrapper for one Win32 HANDLE (Rule 6).
class ScopedWinHandle final {
public:
    explicit ScopedWinHandle(HANDLE h = INVALID_HANDLE_VALUE) noexcept : m_handle(h) {}
    ~ScopedWinHandle() noexcept
    {
        if (valid()) {
            (void)::CloseHandle(m_handle);
            m_handle = INVALID_HANDLE_VALUE;
        }
    }

    ScopedWinHandle(const ScopedWinHandle&) = delete;
    ScopedWinHandle& operator=(const ScopedWinHandle&) = delete;
    ScopedWinHandle(ScopedWinHandle&&) = delete;
    ScopedWinHandle& operator=(ScopedWinHandle&&) = delete;

    [[nodiscard]] HANDLE get() const noexcept { return m_handle; }
    [[nodiscard]] bool valid() const noexcept { return m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr; }

    bool closeChecked() noexcept
    {
        if (!valid()) {
            return true;
        }
        const HANDLE h = m_handle;
        m_handle = INVALID_HANDLE_VALUE;
        return ::CloseHandle(h) != 0;
    }

private:
    HANDLE m_handle = INVALID_HANDLE_VALUE;
};
#endif

int ffmpegInterruptCallback(void* /*opaque*/) noexcept
{
    return isCancelRequested() ? 1 : 0;
}

// Thread affinity: main thread only. Owns one sibling temporary output path,
// flushing/fsyncing and atomically renaming it into place on commit, or
// unlinking it automatically on error or cancellation (OP56-R5, TR-LOCK-1).
class AtomicOutputFile final {
public:
    explicit AtomicOutputFile(const QString& finalPath)
        : m_finalPath(finalPath)
    {
        const QFileInfo fi(finalPath);
        const qint64 pid = QCoreApplication::applicationPid();
        m_tempPath = QDir(fi.absolutePath())
                         .filePath(QStringLiteral(".%1.%2.tmp").arg(fi.fileName()).arg(pid));
    }

    ~AtomicOutputFile()
    {
        if (!m_committed && !m_tempPath.isEmpty()) {
            QFile::remove(m_tempPath);
        }
    }

    AtomicOutputFile(const AtomicOutputFile&) = delete;
    AtomicOutputFile& operator=(const AtomicOutputFile&) = delete;
    AtomicOutputFile(AtomicOutputFile&&) = delete;
    AtomicOutputFile& operator=(AtomicOutputFile&&) = delete;

    [[nodiscard]] const QString& tempPath() const noexcept { return m_tempPath; }
    [[nodiscard]] const QString& finalPath() const noexcept { return m_finalPath; }

    bool syncAndCommit(QString& errorOut)
    {
        if (isCancelRequested()) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

#ifndef _WIN32
        const QByteArray tmpPathNative = QFile::encodeName(m_tempPath);
        const QByteArray finalPathNative = QFile::encodeName(m_finalPath);

        ScopedFd fd(::open(tmpPathNative.constData(), O_RDWR | O_CLOEXEC));
        if (!fd.valid()) {
            errorOut = QStringLiteral("open(%1) for fsync: %2")
                           .arg(m_tempPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
        int syncRc = 0;
        do {
            syncRc = ::fsync(fd.get());
        } while (syncRc < 0 && errno == EINTR);
        if (syncRc < 0) {
            errorOut = QStringLiteral("fsync(%1): %2")
                           .arg(m_tempPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
        if (fd.closeChecked() < 0) {
            errorOut = QStringLiteral("close(%1): %2")
                           .arg(m_tempPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }

        if (isCancelRequested()) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

        if (::rename(tmpPathNative.constData(), finalPathNative.constData()) != 0) {
            errorOut = QStringLiteral("rename(%1 -> %2): %3")
                           .arg(m_tempPath, m_finalPath, QString::fromLocal8Bit(std::strerror(errno)));
            return false;
        }
#else
        const std::wstring tmpWide = m_tempPath.toStdWString();
        const std::wstring finalWide = m_finalPath.toStdWString();

        ScopedWinHandle handle(::CreateFileW(tmpWide.c_str(),
                                             GENERIC_READ | GENERIC_WRITE,
                                             0,
                                             nullptr,
                                             OPEN_EXISTING,
                                             FILE_ATTRIBUTE_NORMAL,
                                             nullptr));
        if (!handle.valid()) {
            errorOut = QStringLiteral("CreateFileW(%1) for flush failed (err=%2)")
                           .arg(m_tempPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }
        if (::FlushFileBuffers(handle.get()) == 0) {
            errorOut = QStringLiteral("FlushFileBuffers(%1) failed (err=%2)")
                           .arg(m_tempPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }
        if (!handle.closeChecked()) {
            errorOut = QStringLiteral("CloseHandle(%1) failed (err=%2)")
                           .arg(m_tempPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }

        if (isCancelRequested()) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

        if (::MoveFileExW(tmpWide.c_str(),
                          finalWide.c_str(),
                          MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) == 0) {
            errorOut = QStringLiteral("MoveFileExW(%1 -> %2) failed (err=%3)")
                           .arg(m_tempPath, m_finalPath)
                           .arg(static_cast<qulonglong>(::GetLastError()));
            return false;
        }
#endif

        m_committed = true;
        return true;
    }

private:
    QString m_finalPath;
    QString m_tempPath;
    bool m_committed = false;
};

bool verifyWritableDirectory(const QString& dirPath, QString& errorOut)
{
    const QFileInfo info(dirPath);
    if (info.exists() && !info.isDir()) {
        errorOut = QStringLiteral("Output path exists and is not a directory: %1").arg(dirPath);
        return false;
    }
    if (!QDir().mkpath(dirPath)) {
        errorOut = QStringLiteral("Failed to create output directory: %1").arg(dirPath);
        return false;
    }
    const QString probePath = QDir(dirPath).filePath(
        QStringLiteral(".nodetool-write-probe.%1.tmp").arg(QCoreApplication::applicationPid()));
    QFile probeFile(probePath);
    if (!probeFile.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        errorOut = QStringLiteral("Output directory is not writable (%1): %2").arg(dirPath, probeFile.errorString());
        return false;
    }
    probeFile.close();
    QFile::remove(probePath);
    return true;
}

// ---------------------------------------------------------------------------
// RAII deleters for FFmpeg C resources (native/AGENTS.md Rules 5, 6 & 9)
// ---------------------------------------------------------------------------

// Thread affinity: main thread only (stateless custom deleter for AVCodecContext).
struct AvCodecContextDeleter {
    void operator()(AVCodecContext* ctx) const noexcept { avcodec_free_context(&ctx); }
};
constexpr bool hasFlag(int flags, int mask) noexcept
{
    return (static_cast<unsigned int>(flags) & static_cast<unsigned int>(mask)) != 0u;
}

void setFlag(int& flags, int mask) noexcept
{
    flags = static_cast<int>(static_cast<unsigned int>(flags) | static_cast<unsigned int>(mask));
}

// Thread affinity: main thread only (stateless custom deleter for AVFormatContext).
struct AvFormatContextDeleter {
    void operator()(AVFormatContext* ctx) const noexcept
    {
        if (ctx != nullptr) {
            if (ctx->pb != nullptr && (ctx->oformat == nullptr || !hasFlag(ctx->oformat->flags, AVFMT_NOFILE))) {
                avio_closep(&ctx->pb);
            }
            avformat_free_context(ctx);
        }
    }
};
// Thread affinity: main thread only (stateless custom deleter for AVFrame).
struct AvFrameDeleter {
    void operator()(AVFrame* frame) const noexcept { av_frame_free(&frame); }
};
// Thread affinity: main thread only (stateless custom deleter for AVPacket).
struct AvPacketDeleter {
    void operator()(AVPacket* pkt) const noexcept { av_packet_free(&pkt); }
};
// Thread affinity: main thread only (stateless custom deleter for SwrContext).
struct SwrContextDeleter {
    void operator()(SwrContext* swr) const noexcept { swr_free(&swr); }
};
// Thread affinity: main thread only (stateless custom deleter for AVAudioFifo).
struct AudioFifoDeleter {
    void operator()(AVAudioFifo* fifo) const noexcept { av_audio_fifo_free(fifo); }
};

using CodecPtr = std::unique_ptr<AVCodecContext, AvCodecContextDeleter>;
using FormatPtr = std::unique_ptr<AVFormatContext, AvFormatContextDeleter>;
using FramePtr = std::unique_ptr<AVFrame, AvFrameDeleter>;
using PacketPtr = std::unique_ptr<AVPacket, AvPacketDeleter>;
using SwrPtr = std::unique_ptr<SwrContext, SwrContextDeleter>;
using AudioFifoPtr = std::unique_ptr<AVAudioFifo, AudioFifoDeleter>;

QString avErrorString(int errnum)
{
    std::array<char, AV_ERROR_MAX_STRING_SIZE> buf{};
    av_strerror(errnum, buf.data(), buf.size());
    return QString::fromUtf8(buf.data());
}

QString sha256Hex(const QByteArray& bytes)
{
    return QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex());
}

// ---------------------------------------------------------------------------
// Real open + encode + mux FFmpeg probes
// ---------------------------------------------------------------------------

// Thread affinity: main thread only (immutable probe specification value).
struct VideoProbeSpec {
    QString id;
    QString container;
    QString extension;
    QString videoCodecName;
    AVPixelFormat pixelFormat = AV_PIX_FMT_YUV420P;
    bool withAlpha = false;
    QString audioCodecName;
    int width = 128;
    int height = 128;
    int fps = 24;
    int frameCount = 8;
    int sampleRate = 48000;
    std::vector<std::pair<std::string, std::string>> videoOptions;
};

// Thread affinity: main thread only (immutable probe specification value).
struct AudioProbeSpec {
    QString id;
    QString container;
    QString extension;
    QString audioCodecName;
    int sampleRate = 48000;
    int64_t totalSamples = 16384;
};

AVSampleFormat chooseSupportedSampleFormat(AVCodecContext* ctx, const AVCodec* codec)
{
    const void* rawFormats = nullptr;
    int count = 0;
    if (avcodec_get_supported_config(ctx, codec, AV_CODEC_CONFIG_SAMPLE_FORMAT, 0, &rawFormats, &count) >= 0 &&
        rawFormats != nullptr && count > 0) {
        const auto* formats = static_cast<const AVSampleFormat*>(rawFormats);
        return formats[0];
    }
    return AV_SAMPLE_FMT_FLTP;
}

bool drainEncoder(AVCodecContext* codecCtx,
                  AVFormatContext* fmtCtx,
                  AVStream* stream,
                  AVPacket* pkt,
                  int& packetCount,
                  QString& errorOut)
{
    for (;;) {
        if (isCancelRequested()) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }
        const int rc = avcodec_receive_packet(codecCtx, pkt);
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) {
            return true;
        }
        if (rc < 0) {
            errorOut = QStringLiteral("avcodec_receive_packet: %1").arg(avErrorString(rc));
            return false;
        }
        if (codecCtx->codec_type == AVMEDIA_TYPE_VIDEO && pkt->duration <= 0) {
            pkt->duration = 1;
        }
        av_packet_rescale_ts(pkt, codecCtx->time_base, stream->time_base);
        pkt->stream_index = stream->index;
        const int writeRc = av_interleaved_write_frame(fmtCtx, pkt);
        av_packet_unref(pkt);
        if (writeRc < 0) {
            errorOut = QStringLiteral("av_interleaved_write_frame: %1").arg(avErrorString(writeRc));
            return false;
        }
        ++packetCount;
    }
}

void fillSyntheticVideoFrame(AVFrame* frame, int frameIdx)
{
    const int w = frame->width;
    const int h = frame->height;
    if (frame->format == AV_PIX_FMT_YUV420P || frame->format == AV_PIX_FMT_YUVA420P) {
        for (int y = 0; y < h; ++y) {
            auto* row = frame->data[0] + static_cast<std::ptrdiff_t>(y) * frame->linesize[0];
            for (int x = 0; x < w; ++x) {
                row[x] = static_cast<uint8_t>(16 + ((x + y + frameIdx * 7) % 219));
            }
        }
        for (int y = 0; y < h / 2; ++y) {
            auto* uRow = frame->data[1] + static_cast<std::ptrdiff_t>(y) * frame->linesize[1];
            auto* vRow = frame->data[2] + static_cast<std::ptrdiff_t>(y) * frame->linesize[2];
            for (int x = 0; x < w / 2; ++x) {
                uRow[x] = static_cast<uint8_t>(96 + ((x + frameIdx * 3) % 64));
                vRow[x] = static_cast<uint8_t>(96 + ((y + frameIdx * 5) % 64));
            }
        }
        if (frame->format == AV_PIX_FMT_YUVA420P) {
            for (int y = 0; y < h; ++y) {
                auto* aRow = frame->data[3] + static_cast<std::ptrdiff_t>(y) * frame->linesize[3];
                for (int x = 0; x < w; ++x) {
                    if (x < w / 3) {
                        aRow[x] = 0;
                    } else if (x < (2 * w) / 3) {
                        aRow[x] = 128;
                    } else {
                        aRow[x] = 255;
                    }
                }
            }
        }
    } else if (frame->format == AV_PIX_FMT_NV12) {
        for (int y = 0; y < h; ++y) {
            auto* row = frame->data[0] + static_cast<std::ptrdiff_t>(y) * frame->linesize[0];
            for (int x = 0; x < w; ++x) {
                row[x] = static_cast<uint8_t>(16 + ((x + y + frameIdx * 7) % 219));
            }
        }
        for (int y = 0; y < h / 2; ++y) {
            auto* uvRow = frame->data[1] + static_cast<std::ptrdiff_t>(y) * frame->linesize[1];
            for (int x = 0; x < w / 2; ++x) {
                const auto off = static_cast<std::ptrdiff_t>(x) * 2;
                uvRow[off] = static_cast<uint8_t>(96 + ((x + frameIdx * 3) % 64));
                uvRow[off + 1] = static_cast<uint8_t>(96 + ((y + frameIdx * 5) % 64));
            }
        }
    } else if (frame->format == AV_PIX_FMT_YUVA444P10LE) {
        for (int y = 0; y < h; ++y) {
            auto* yRow = reinterpret_cast<uint16_t*>(frame->data[0] + static_cast<std::ptrdiff_t>(y) * frame->linesize[0]);
            auto* uRow = reinterpret_cast<uint16_t*>(frame->data[1] + static_cast<std::ptrdiff_t>(y) * frame->linesize[1]);
            auto* vRow = reinterpret_cast<uint16_t*>(frame->data[2] + static_cast<std::ptrdiff_t>(y) * frame->linesize[2]);
            auto* aRow = reinterpret_cast<uint16_t*>(frame->data[3] + static_cast<std::ptrdiff_t>(y) * frame->linesize[3]);
            for (int x = 0; x < w; ++x) {
                yRow[x] = static_cast<uint16_t>(64 + ((x * 4 + y * 2 + frameIdx * 16) % 876));
                uRow[x] = static_cast<uint16_t>(384 + ((x + frameIdx * 4) % 256));
                vRow[x] = static_cast<uint16_t>(384 + ((y + frameIdx * 4) % 256));
                if (x < w / 3) {
                    aRow[x] = 0;
                } else if (x < (2 * w) / 3) {
                    aRow[x] = 512;
                } else {
                    aRow[x] = 1023;
                }
            }
        }
    }
}

// Thread affinity: main thread only. Owns SwrContext, AVAudioFifo, and two
// reusable AVFrames to feed one audio stream incrementally so video and audio
// packets interleave via av_compare_ts() (TR-LOCK-3).
class AudioTrackFeeder final {
public:
    AudioTrackFeeder(AVCodecContext* audioCtx,
                     AVFormatContext* fmtCtx,
                     AVStream* audioStream,
                     AVPacket* pkt,
                     int64_t totalSamples)
        : m_audioCtx(audioCtx)
        , m_fmtCtx(fmtCtx)
        , m_audioStream(audioStream)
        , m_pkt(pkt)
        , m_totalSamples(totalSamples)
        , m_blockSize(audioCtx->frame_size > 0 ? audioCtx->frame_size : 1024)
        , m_variableFrameSize((audioCtx->frame_size <= 0) ||
                              hasFlag(audioCtx->codec->capabilities, AV_CODEC_CAP_VARIABLE_FRAME_SIZE))
        , m_smallLastFrame(hasFlag(audioCtx->codec->capabilities, AV_CODEC_CAP_SMALL_LAST_FRAME))
    {
    }

    AudioTrackFeeder(const AudioTrackFeeder&) = delete;
    AudioTrackFeeder& operator=(const AudioTrackFeeder&) = delete;
    AudioTrackFeeder(AudioTrackFeeder&&) = delete;
    AudioTrackFeeder& operator=(AudioTrackFeeder&&) = delete;
    ~AudioTrackFeeder() = default;

    bool init(QString& errorOut)
    {
        SwrContext* rawSwr = nullptr;
        AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
        int rc = swr_alloc_set_opts2(&rawSwr,
                                     &m_audioCtx->ch_layout,
                                     m_audioCtx->sample_fmt,
                                     m_audioCtx->sample_rate,
                                     &stereo,
                                     AV_SAMPLE_FMT_FLT,
                                     m_audioCtx->sample_rate,
                                     0,
                                     nullptr);
        m_swr.reset(rawSwr);
        if (rc < 0 || !m_swr) {
            errorOut = QStringLiteral("swr_alloc_set_opts2: %1").arg(avErrorString(rc));
            return false;
        }
        rc = swr_init(m_swr.get());
        if (rc < 0) {
            errorOut = QStringLiteral("swr_init: %1").arg(avErrorString(rc));
            return false;
        }

        m_fifo.reset(av_audio_fifo_alloc(m_audioCtx->sample_fmt, m_audioCtx->ch_layout.nb_channels, m_blockSize * 2));
        if (!m_fifo) {
            errorOut = QStringLiteral("av_audio_fifo_alloc failed");
            return false;
        }

        if (!allocateReusableFrame(m_convertFrame, errorOut) || !allocateReusableFrame(m_encodeFrame, errorOut)) {
            return false;
        }

        m_interleaved.assign(static_cast<std::size_t>(m_blockSize) * 2u, 0.0f);
        return true;
    }

    [[nodiscard]] int64_t nextPts() const noexcept { return m_nextPts; }
    [[nodiscard]] bool finished() const noexcept { return m_encoderFlushed; }

    bool step(int& audioPacketCount, QString& errorOut)
    {
        if (m_encoderFlushed) {
            return true;
        }
        if (isCancelRequested()) {
            errorOut = QStringLiteral("cancelled");
            return false;
        }

        constexpr double kTwoPi = 6.28318530717958647692;
        while (av_audio_fifo_size(m_fifo.get()) < m_blockSize && !m_swrFlushed) {
            if (isCancelRequested()) {
                errorOut = QStringLiteral("cancelled");
                return false;
            }

            int rc = av_frame_make_writable(m_convertFrame.get());
            if (rc < 0) {
                errorOut = QStringLiteral("av_frame_make_writable (audio convert): %1").arg(avErrorString(rc));
                return false;
            }

            int converted = 0;
            if (m_inputGenerated < m_totalSamples) {
                const int64_t remaining = m_totalSamples - m_inputGenerated;
                const int chunk = static_cast<int>(std::min<int64_t>(m_blockSize, remaining));
                for (int i = 0; i < chunk; ++i) {
                    const double t = static_cast<double>(m_inputGenerated + i) /
                        static_cast<double>(m_audioCtx->sample_rate);
                    const float sample = static_cast<float>(0.25 * std::sin(kTwoPi * 440.0 * t));
                    m_interleaved[static_cast<std::size_t>(i) * 2u] = sample;
                    m_interleaved[static_cast<std::size_t>(i) * 2u + 1u] = sample;
                }
                m_inputGenerated += chunk;

                const uint8_t* srcData[1] = {reinterpret_cast<const uint8_t*>(m_interleaved.data())};
                converted = swr_convert(m_swr.get(), m_convertFrame->data, m_blockSize, srcData, chunk);
                if (converted < 0) {
                    errorOut = QStringLiteral("swr_convert: %1").arg(avErrorString(converted));
                    return false;
                }
            } else {
                // Flush any samples buffered inside SwrContext before flushing the encoder.
                converted = swr_convert(m_swr.get(), m_convertFrame->data, m_blockSize, nullptr, 0);
                if (converted < 0) {
                    errorOut = QStringLiteral("swr_convert (flush): %1").arg(avErrorString(converted));
                    return false;
                }
                if (converted == 0) {
                    m_swrFlushed = true;
                }
            }

            if (converted > 0) {
                const int needed = av_audio_fifo_size(m_fifo.get()) + converted;
                rc = av_audio_fifo_realloc(m_fifo.get(), needed);
                if (rc < 0) {
                    errorOut = QStringLiteral("av_audio_fifo_realloc: %1").arg(avErrorString(rc));
                    return false;
                }
                const int written =
                    av_audio_fifo_write(m_fifo.get(), reinterpret_cast<void**>(m_convertFrame->data), converted);
                if (written < converted) {
                    errorOut = QStringLiteral("av_audio_fifo_write short write (%1 < %2)").arg(written).arg(converted);
                    return false;
                }
            }
        }

        const int available = av_audio_fifo_size(m_fifo.get());
        if (available >= m_blockSize || (m_swrFlushed && available > 0)) {
            const int readSamples = std::min(m_blockSize, available);
            const bool needPad = !m_variableFrameSize && !m_smallLastFrame && readSamples < m_blockSize;
            const int frameSamples = needPad ? m_blockSize : readSamples;

            // Keep nb_samples == m_blockSize during av_frame_make_writable so
            // any copy-on-write buffer reallocation preserves full block capacity.
            m_encodeFrame->nb_samples = m_blockSize;
            int rc = av_frame_make_writable(m_encodeFrame.get());
            if (rc < 0) {
                errorOut = QStringLiteral("av_frame_make_writable (audio encode): %1").arg(avErrorString(rc));
                return false;
            }
            const int popped =
                av_audio_fifo_read(m_fifo.get(), reinterpret_cast<void**>(m_encodeFrame->data), readSamples);
            if (popped != readSamples) {
                errorOut = QStringLiteral("av_audio_fifo_read short read (%1 != %2)").arg(popped).arg(readSamples);
                return false;
            }
            if (frameSamples > readSamples) {
                av_samples_set_silence(m_encodeFrame->data,
                                       readSamples,
                                       frameSamples - readSamples,
                                       m_audioCtx->ch_layout.nb_channels,
                                       m_audioCtx->sample_fmt);
            }
            m_encodeFrame->nb_samples = frameSamples;
            m_encodeFrame->pts = m_nextPts;
            m_encodeFrame->duration = frameSamples;
            m_nextPts += frameSamples;

            rc = avcodec_send_frame(m_audioCtx, m_encodeFrame.get());
            if (rc < 0) {
                errorOut = QStringLiteral("avcodec_send_frame (audio): %1").arg(avErrorString(rc));
                return false;
            }
            return drainEncoder(m_audioCtx, m_fmtCtx, m_audioStream, m_pkt, audioPacketCount, errorOut);
        }

        const int rc = avcodec_send_frame(m_audioCtx, nullptr);
        if (rc < 0 && rc != AVERROR_EOF) {
            errorOut = QStringLiteral("avcodec_send_frame (audio flush): %1").arg(avErrorString(rc));
            return false;
        }
        m_encoderFlushed = true;
        return drainEncoder(m_audioCtx, m_fmtCtx, m_audioStream, m_pkt, audioPacketCount, errorOut);
    }

private:
    bool allocateReusableFrame(FramePtr& outFrame, QString& errorOut) const
    {
        outFrame.reset(av_frame_alloc());
        if (!outFrame) {
            errorOut = QStringLiteral("av_frame_alloc (audio) failed");
            return false;
        }
        outFrame->format = m_audioCtx->sample_fmt;
        outFrame->sample_rate = m_audioCtx->sample_rate;
        outFrame->nb_samples = m_blockSize;
        int rc = av_channel_layout_copy(&outFrame->ch_layout, &m_audioCtx->ch_layout);
        if (rc < 0) {
            errorOut = QStringLiteral("av_channel_layout_copy: %1").arg(avErrorString(rc));
            return false;
        }
        rc = av_frame_get_buffer(outFrame.get(), 0);
        if (rc < 0) {
            errorOut = QStringLiteral("av_frame_get_buffer (audio): %1").arg(avErrorString(rc));
            return false;
        }
        return true;
    }

    AVCodecContext* m_audioCtx = nullptr;
    AVFormatContext* m_fmtCtx = nullptr;
    AVStream* m_audioStream = nullptr;
    AVPacket* m_pkt = nullptr;
    int64_t m_totalSamples = 0;
    int m_blockSize = 1024;
    bool m_variableFrameSize = false;
    bool m_smallLastFrame = false;
    SwrPtr m_swr;
    AudioFifoPtr m_fifo;
    FramePtr m_convertFrame;
    FramePtr m_encodeFrame;
    std::vector<float> m_interleaved;
    int64_t m_inputGenerated = 0;
    int64_t m_nextPts = 0;
    bool m_swrFlushed = false;
    bool m_encoderFlushed = false;
};

QJsonObject runVideoMuxProbe(const VideoProbeSpec& spec, const QString& outDir, bool keepOutput)
{
    QJsonObject result{
        {QStringLiteral("id"), spec.id},
        {QStringLiteral("container"), spec.container},
        {QStringLiteral("videoCodec"), spec.videoCodecName},
        {QStringLiteral("audioCodec"), spec.audioCodecName},
        {QStringLiteral("pixelFormat"), QString::fromUtf8(av_get_pix_fmt_name(spec.pixelFormat))},
        {QStringLiteral("withAlpha"), spec.withAlpha},
        {QStringLiteral("available"), false},
        {QStringLiteral("registered"), false},
        {QStringLiteral("opened"), false},
        {QStringLiteral("videoPackets"), 0},
        {QStringLiteral("audioPackets"), 0},
        {QStringLiteral("outputBytes"), 0},
    };

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    const AVCodec* videoEnc = avcodec_find_encoder_by_name(spec.videoCodecName.toUtf8().constData());
    if (videoEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("video_encoder_not_registered"));
        return result;
    }
    const AVCodec* audioEnc = avcodec_find_encoder_by_name(spec.audioCodecName.toUtf8().constData());
    if (audioEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("audio_encoder_not_registered"));
        return result;
    }
    result.insert(QStringLiteral("registered"), true);

    const QString outPath = QDir(outDir).filePath(spec.id + QStringLiteral(".") + spec.extension);
    // Declared before FormatPtr so FFmpeg closes the file handle before ~AtomicOutputFile unlinks .tmp (Rule 1).
    AtomicOutputFile atomicOut(outPath);
    const QByteArray tmpPathUtf8 = QFile::encodeName(atomicOut.tempPath());

    AVFormatContext* rawFmt = nullptr;
    int rc = avformat_alloc_output_context2(
        &rawFmt, nullptr, spec.container.toUtf8().constData(), tmpPathUtf8.constData());
    FormatPtr fmt(rawFmt);
    if (rc < 0 || !fmt) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_alloc_output_context2: %1").arg(avErrorString(rc)));
        return result;
    }
    fmt->interrupt_callback = AVIOInterruptCB{&ffmpegInterruptCallback, nullptr};

    CodecPtr videoCtx(avcodec_alloc_context3(videoEnc));
    if (!videoCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 (video) failed"));
        return result;
    }
    videoCtx->width = spec.width;
    videoCtx->height = spec.height;
    videoCtx->pix_fmt = spec.pixelFormat;
    videoCtx->framerate = AVRational{spec.fps, 1};
    videoCtx->time_base = AVRational{1, spec.fps};
    videoCtx->gop_size = spec.fps;
    videoCtx->max_b_frames = 0;
    videoCtx->bit_rate = 1000000;
    videoCtx->color_primaries = AVCOL_PRI_BT709;
    videoCtx->color_trc = AVCOL_TRC_BT709;
    videoCtx->colorspace = AVCOL_SPC_BT709;
    videoCtx->color_range = AVCOL_RANGE_MPEG;
    if (hasFlag(fmt->oformat->flags, AVFMT_GLOBALHEADER)) {
        setFlag(videoCtx->flags, AV_CODEC_FLAG_GLOBAL_HEADER);
    }
    for (const auto& [k, v] : spec.videoOptions) {
        rc = av_opt_set(videoCtx->priv_data, k.c_str(), v.c_str(), 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("av_opt_set(%1=%2): %3")
                              .arg(QString::fromStdString(k), QString::fromStdString(v), avErrorString(rc)));
            return result;
        }
    }

    rc = avcodec_open2(videoCtx.get(), videoEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2 (video): %1").arg(avErrorString(rc)));
        return result;
    }

    CodecPtr audioCtx(avcodec_alloc_context3(audioEnc));
    if (!audioCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 (audio) failed"));
        return result;
    }
    audioCtx->sample_rate = spec.sampleRate;
    audioCtx->time_base = AVRational{1, spec.sampleRate};
    av_channel_layout_default(&audioCtx->ch_layout, 2);
    audioCtx->sample_fmt = chooseSupportedSampleFormat(audioCtx.get(), audioEnc);
    audioCtx->bit_rate = 128000;
    if (hasFlag(fmt->oformat->flags, AVFMT_GLOBALHEADER)) {
        setFlag(audioCtx->flags, AV_CODEC_FLAG_GLOBAL_HEADER);
    }

    rc = avcodec_open2(audioCtx.get(), audioEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2 (audio): %1").arg(avErrorString(rc)));
        return result;
    }
    result.insert(QStringLiteral("opened"), true);

    AVStream* videoStream = avformat_new_stream(fmt.get(), nullptr);
    AVStream* audioStream = avformat_new_stream(fmt.get(), nullptr);
    if (videoStream == nullptr || audioStream == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_new_stream failed"));
        return result;
    }
    videoStream->time_base = videoCtx->time_base;
    videoStream->avg_frame_rate = videoCtx->framerate;
    videoStream->r_frame_rate = videoCtx->framerate;
    audioStream->time_base = audioCtx->time_base;
    rc = avcodec_parameters_from_context(videoStream->codecpar, videoCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context (video): %1").arg(avErrorString(rc)));
        return result;
    }
    rc = avcodec_parameters_from_context(audioStream->codecpar, audioCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context (audio): %1").arg(avErrorString(rc)));
        return result;
    }
    if (spec.withAlpha && spec.container == QStringLiteral("webm")) {
        rc = av_dict_set(&videoStream->metadata, "alpha_mode", "1", 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"), QStringLiteral("av_dict_set(alpha_mode): %1").arg(avErrorString(rc)));
            return result;
        }
    }

    if (spec.container == QStringLiteral("mp4")) {
        rc = av_opt_set(fmt->priv_data, "movflags", "+faststart", 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"), QStringLiteral("av_opt_set(movflags): %1").arg(avErrorString(rc)));
            return result;
        }
    }

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = avio_open2(&fmt->pb, tmpPathUtf8.constData(), AVIO_FLAG_WRITE, &fmt->interrupt_callback, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_open2: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avformat_write_header(fmt.get(), nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_write_header: %1").arg(avErrorString(rc)));
        return result;
    }

    PacketPtr pkt(av_packet_alloc());
    if (!pkt) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_packet_alloc failed"));
        return result;
    }

    FramePtr videoFrame(av_frame_alloc());
    if (!videoFrame) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_frame_alloc (video) failed"));
        return result;
    }
    videoFrame->format = videoCtx->pix_fmt;
    videoFrame->width = videoCtx->width;
    videoFrame->height = videoCtx->height;
    videoFrame->color_primaries = AVCOL_PRI_BT709;
    videoFrame->color_trc = AVCOL_TRC_BT709;
    videoFrame->colorspace = AVCOL_SPC_BT709;
    videoFrame->color_range = AVCOL_RANGE_MPEG;
    rc = av_frame_get_buffer(videoFrame.get(), 0);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_frame_get_buffer (video): %1").arg(avErrorString(rc)));
        return result;
    }

    const int64_t audioSamples =
        (static_cast<int64_t>(spec.sampleRate) * static_cast<int64_t>(spec.frameCount)) / static_cast<int64_t>(spec.fps);

    QString err;
    AudioTrackFeeder audioFeeder(audioCtx.get(), fmt.get(), audioStream, pkt.get(), audioSamples);
    if (!audioFeeder.init(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    int videoPackets = 0;
    int audioPackets = 0;
    int64_t nextVideoPts = 0;
    bool videoFlushed = false;

    while (!videoFlushed || !audioFeeder.finished()) {
        if (isCancelRequested()) {
            result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
            return result;
        }

        const bool encodeVideo = !videoFlushed &&
            (audioFeeder.finished() ||
             av_compare_ts(nextVideoPts, videoCtx->time_base, audioFeeder.nextPts(), audioCtx->time_base) <= 0);

        if (encodeVideo) {
            if (nextVideoPts < spec.frameCount) {
                rc = av_frame_make_writable(videoFrame.get());
                if (rc < 0) {
                    result.insert(QStringLiteral("error"),
                                  QStringLiteral("av_frame_make_writable (video): %1").arg(avErrorString(rc)));
                    return result;
                }
                videoFrame->pts = nextVideoPts;
                videoFrame->duration = 1;
                fillSyntheticVideoFrame(videoFrame.get(), static_cast<int>(nextVideoPts));
                rc = avcodec_send_frame(videoCtx.get(), videoFrame.get());
                if (rc < 0) {
                    result.insert(QStringLiteral("error"), QStringLiteral("avcodec_send_frame (video): %1").arg(avErrorString(rc)));
                    return result;
                }
                if (!drainEncoder(videoCtx.get(), fmt.get(), videoStream, pkt.get(), videoPackets, err)) {
                    result.insert(QStringLiteral("error"), err);
                    return result;
                }
                ++nextVideoPts;
            } else {
                rc = avcodec_send_frame(videoCtx.get(), nullptr);
                if (rc < 0 && rc != AVERROR_EOF) {
                    result.insert(QStringLiteral("error"),
                                  QStringLiteral("avcodec_send_frame (video flush): %1").arg(avErrorString(rc)));
                    return result;
                }
                if (!drainEncoder(videoCtx.get(), fmt.get(), videoStream, pkt.get(), videoPackets, err)) {
                    result.insert(QStringLiteral("error"), err);
                    return result;
                }
                videoFlushed = true;
            }
        } else {
            if (!audioFeeder.step(audioPackets, err)) {
                result.insert(QStringLiteral("error"), err);
                return result;
            }
        }
    }

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = av_write_trailer(fmt.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_write_trailer: %1").arg(avErrorString(rc)));
        return result;
    }
    avio_flush(fmt->pb);
    rc = avio_closep(&fmt->pb);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_closep: %1").arg(avErrorString(rc)));
        return result;
    }

    if (!atomicOut.syncAndCommit(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    const qint64 bytes = QFileInfo(outPath).size();
    result.insert(QStringLiteral("videoPackets"), videoPackets);
    result.insert(QStringLiteral("audioPackets"), audioPackets);
    result.insert(QStringLiteral("outputBytes"), bytes);
    result.insert(QStringLiteral("available"), videoPackets > 0 && audioPackets > 0 && bytes > 0);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

QJsonObject runAudioMuxProbe(const AudioProbeSpec& spec, const QString& outDir, bool keepOutput)
{
    QJsonObject result{
        {QStringLiteral("id"), spec.id},
        {QStringLiteral("container"), spec.container},
        {QStringLiteral("audioCodec"), spec.audioCodecName},
        {QStringLiteral("available"), false},
        {QStringLiteral("registered"), false},
        {QStringLiteral("opened"), false},
        {QStringLiteral("audioPackets"), 0},
        {QStringLiteral("outputBytes"), 0},
    };

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    const AVCodec* audioEnc = avcodec_find_encoder_by_name(spec.audioCodecName.toUtf8().constData());
    if (audioEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("audio_encoder_not_registered"));
        return result;
    }
    result.insert(QStringLiteral("registered"), true);

    const QString outPath = QDir(outDir).filePath(spec.id + QStringLiteral(".") + spec.extension);
    // Declared before FormatPtr so FFmpeg closes the file handle before ~AtomicOutputFile unlinks .tmp (Rule 1).
    AtomicOutputFile atomicOut(outPath);
    const QByteArray tmpPathUtf8 = QFile::encodeName(atomicOut.tempPath());

    AVFormatContext* rawFmt = nullptr;
    int rc = avformat_alloc_output_context2(
        &rawFmt, nullptr, spec.container.toUtf8().constData(), tmpPathUtf8.constData());
    FormatPtr fmt(rawFmt);
    if (rc < 0 || !fmt) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_alloc_output_context2: %1").arg(avErrorString(rc)));
        return result;
    }
    fmt->interrupt_callback = AVIOInterruptCB{&ffmpegInterruptCallback, nullptr};

    CodecPtr audioCtx(avcodec_alloc_context3(audioEnc));
    if (!audioCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 failed"));
        return result;
    }
    audioCtx->sample_rate = spec.sampleRate;
    audioCtx->time_base = AVRational{1, spec.sampleRate};
    av_channel_layout_default(&audioCtx->ch_layout, 2);
    audioCtx->sample_fmt = chooseSupportedSampleFormat(audioCtx.get(), audioEnc);
    if (audioEnc->id == AV_CODEC_ID_MP3) {
        audioCtx->bit_rate = 192000;
    }
    if (hasFlag(fmt->oformat->flags, AVFMT_GLOBALHEADER)) {
        setFlag(audioCtx->flags, AV_CODEC_FLAG_GLOBAL_HEADER);
    }

    rc = avcodec_open2(audioCtx.get(), audioEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2: %1").arg(avErrorString(rc)));
        return result;
    }
    result.insert(QStringLiteral("opened"), true);

    AVStream* audioStream = avformat_new_stream(fmt.get(), nullptr);
    if (audioStream == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_new_stream failed"));
        return result;
    }
    audioStream->time_base = audioCtx->time_base;
    rc = avcodec_parameters_from_context(audioStream->codecpar, audioCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context: %1").arg(avErrorString(rc)));
        return result;
    }

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = avio_open2(&fmt->pb, tmpPathUtf8.constData(), AVIO_FLAG_WRITE, &fmt->interrupt_callback, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_open2: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avformat_write_header(fmt.get(), nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_write_header: %1").arg(avErrorString(rc)));
        return result;
    }

    PacketPtr pkt(av_packet_alloc());
    if (!pkt) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_packet_alloc failed"));
        return result;
    }

    QString err;
    AudioTrackFeeder audioFeeder(audioCtx.get(), fmt.get(), audioStream, pkt.get(), spec.totalSamples);
    if (!audioFeeder.init(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    int audioPackets = 0;
    while (!audioFeeder.finished()) {
        if (isCancelRequested()) {
            result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
            return result;
        }
        if (!audioFeeder.step(audioPackets, err)) {
            result.insert(QStringLiteral("error"), err);
            return result;
        }
    }

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    rc = av_write_trailer(fmt.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_write_trailer: %1").arg(avErrorString(rc)));
        return result;
    }
    avio_flush(fmt->pb);
    rc = avio_closep(&fmt->pb);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_closep: %1").arg(avErrorString(rc)));
        return result;
    }

    if (!atomicOut.syncAndCommit(err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    const qint64 bytes = QFileInfo(outPath).size();
    result.insert(QStringLiteral("audioPackets"), audioPackets);
    result.insert(QStringLiteral("outputBytes"), bytes);
    result.insert(QStringLiteral("available"), audioPackets > 0 && bytes > 0);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

QJsonObject runPngQImageProbe(const QString& outDir, bool keepOutput)
{
    QJsonObject result{
        {QStringLiteral("id"), QStringLiteral("png_qimage")},
        {QStringLiteral("container"), QStringLiteral("png")},
        {QStringLiteral("available"), false},
        {QStringLiteral("outputBytes"), 0},
        {QStringLiteral("alphaPreserved"), false},
    };

    if (isCancelRequested()) {
        result.insert(QStringLiteral("error"), QStringLiteral("cancelled"));
        return result;
    }

    QImage img(64, 64, QImage::Format_RGBA8888);
    img.fill(Qt::transparent);
    for (int y = 0; y < 64; ++y) {
        for (int x = 0; x < 64; ++x) {
            if (x < 16) {
                img.setPixelColor(x, y, QColor(0, 0, 0, 0));
            } else if (x < 48) {
                img.setPixelColor(x, y, QColor(40 + x * 3, 90 + y * 2, 180, 128));
            } else {
                img.setPixelColor(x, y, QColor(200, 120, 60, 255));
            }
        }
    }

    QByteArray encoded;
    QBuffer writeBuf(&encoded);
    if (!writeBuf.open(QIODevice::WriteOnly)) {
        result.insert(QStringLiteral("error"), QStringLiteral("png_write_buffer_open_failed"));
        return result;
    }
    const bool saved = img.save(&writeBuf, "PNG");
    writeBuf.close();

    QImage decoded;
    if (saved && !encoded.isEmpty()) {
        QBuffer readBuf(&encoded);
        if (readBuf.open(QIODevice::ReadOnly)) {
            QImageReader reader(&readBuf, "PNG");
            decoded = reader.read().convertToFormat(QImage::Format_RGBA8888);
        }
    }

    const bool alphaOk = !decoded.isNull() && decoded.size() == QSize(64, 64) &&
        decoded.pixelColor(4, 4).alpha() == 0 &&
        decoded.pixelColor(32, 32).alpha() == 128 &&
        decoded.pixelColor(56, 32).alpha() == 255;

    result.insert(QStringLiteral("outputBytes"), static_cast<qint64>(encoded.size()));
    result.insert(QStringLiteral("alphaPreserved"), alphaOk);
    result.insert(QStringLiteral("sha256"), sha256Hex(encoded));

    bool available = saved && alphaOk && !encoded.isEmpty();
    if (!available) {
        result.insert(QStringLiteral("error"), QStringLiteral("png_roundtrip_failed"));
        return result;
    }

    const QString outPath = QDir(outDir).filePath(QStringLiteral("png_qimage.png"));
    AtomicOutputFile atomicOut(outPath);
    {
        QFile f(atomicOut.tempPath());
        if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("QFile::open(%1): %2").arg(atomicOut.tempPath(), f.errorString()));
            return result;
        }
        const qint64 written = f.write(encoded);
        if (written != encoded.size() || !f.flush()) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("QFile::write(%1): %2").arg(atomicOut.tempPath(), f.errorString()));
            return result;
        }
        f.close();
    }

    QString commitErr;
    if (!atomicOut.syncAndCommit(commitErr)) {
        result.insert(QStringLiteral("error"), commitErr);
        return result;
    }

    result.insert(QStringLiteral("available"), true);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

int runCapabilitiesCommand(int& argc, char** argv, const QString& keepOutputsDir)
{
    QCoreApplication app(argc, argv);
    av_log_set_level(AV_LOG_QUIET);

    if (isCancelRequested()) {
        return kExitCancelled;
    }

    std::optional<QTemporaryDir> tempDir;
    QString outDir = keepOutputsDir;
    const bool keepOutputs = !keepOutputsDir.isEmpty();
    if (!keepOutputs) {
        tempDir.emplace();
        if (!tempDir->isValid()) {
            std::fprintf(stderr, "Failed to create temporary directory for encoder probes\n");
            return kExitRuntimeError;
        }
        if (isCancelRequested()) {
            return kExitCancelled;
        }
        outDir = tempDir->path();
    } else {
        QString dirErr;
        if (!verifyWritableDirectory(outDir, dirErr)) {
            std::fprintf(stderr, "%s\n", dirErr.toUtf8().constData());
            return kExitRuntimeError;
        }
    }

    const QString cfg = QString::fromUtf8(avcodec_configuration());
    const QString license = QString::fromUtf8(avcodec_license());
    QJsonArray disallowedFound;
    for (const char* name : {"libopenh264", "libx264", "libx265"}) {
        if (avcodec_find_encoder_by_name(name) != nullptr) {
            disallowedFound.append(QString::fromLatin1(name));
        }
    }
    const bool hasEnableGpl = cfg.contains(QLatin1String("--enable-gpl"));
    const bool hasEnableNonfree = cfg.contains(QLatin1String("--enable-nonfree"));
    const bool hasEnableOpenh264 = cfg.contains(QLatin1String("--enable-libopenh264"));
    const bool d2Compliant = !hasEnableGpl && !hasEnableNonfree && !hasEnableOpenh264 && disallowedFound.isEmpty();

    QJsonObject probes;
    auto runVideoProbe = [&](const VideoProbeSpec& spec) -> bool {
        if (isCancelRequested()) {
            return false;
        }
        probes.insert(spec.id, runVideoMuxProbe(spec, outDir, keepOutputs));
        return !isCancelRequested();
    };
    auto runAudioProbe = [&](const AudioProbeSpec& spec) -> bool {
        if (isCancelRequested()) {
            return false;
        }
        probes.insert(spec.id, runAudioMuxProbe(spec, outDir, keepOutputs));
        return !isCancelRequested();
    };

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("h264_videotoolbox_mp4"),
            .container = QStringLiteral("mp4"),
            .extension = QStringLiteral("mp4"),
            .videoCodecName = QStringLiteral("h264_videotoolbox"),
            .pixelFormat = AV_PIX_FMT_YUV420P,
            .withAlpha = false,
            .audioCodecName = QStringLiteral("aac"),
            .videoOptions = {{"allow_sw", "1"}},
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("h264_mf_mp4"),
            .container = QStringLiteral("mp4"),
            .extension = QStringLiteral("mp4"),
            .videoCodecName = QStringLiteral("h264_mf"),
            .pixelFormat = AV_PIX_FMT_NV12,
            .withAlpha = false,
            .audioCodecName = QStringLiteral("aac"),
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("webm_vp9_opus"),
            .container = QStringLiteral("webm"),
            .extension = QStringLiteral("webm"),
            .videoCodecName = QStringLiteral("libvpx-vp9"),
            .pixelFormat = AV_PIX_FMT_YUV420P,
            .withAlpha = false,
            .audioCodecName = QStringLiteral("libopus"),
            .videoOptions = {{"row-mt", "1"}, {"cpu-used", "6"}},
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("webm_vp9_alpha_opus"),
            .container = QStringLiteral("webm"),
            .extension = QStringLiteral("webm"),
            .videoCodecName = QStringLiteral("libvpx-vp9"),
            .pixelFormat = AV_PIX_FMT_YUVA420P,
            .withAlpha = true,
            .audioCodecName = QStringLiteral("libopus"),
            .videoOptions = {{"row-mt", "1"}, {"cpu-used", "6"}, {"auto-alt-ref", "0"}},
        })) {
        return kExitCancelled;
    }

    if (!runVideoProbe(VideoProbeSpec{
            .id = QStringLiteral("prores_ks_alpha_mov"),
            .container = QStringLiteral("mov"),
            .extension = QStringLiteral("mov"),
            .videoCodecName = QStringLiteral("prores_ks"),
            .pixelFormat = AV_PIX_FMT_YUVA444P10LE,
            .withAlpha = true,
            .audioCodecName = QStringLiteral("pcm_s16le"),
            .frameCount = 4,
            .videoOptions = {{"profile", "4"}, {"alpha_bits", "16"}},
        })) {
        return kExitCancelled;
    }

    if (!runAudioProbe(AudioProbeSpec{
            .id = QStringLiteral("mp3_libmp3lame"),
            .container = QStringLiteral("mp3"),
            .extension = QStringLiteral("mp3"),
            .audioCodecName = QStringLiteral("libmp3lame"),
        })) {
        return kExitCancelled;
    }

    if (!runAudioProbe(AudioProbeSpec{
            .id = QStringLiteral("wav_pcm_s16le"),
            .container = QStringLiteral("wav"),
            .extension = QStringLiteral("wav"),
            .audioCodecName = QStringLiteral("pcm_s16le"),
        })) {
        return kExitCancelled;
    }

    if (isCancelRequested()) {
        return kExitCancelled;
    }
    probes.insert(QStringLiteral("png_qimage"), runPngQImageProbe(outDir, keepOutputs));
    if (isCancelRequested()) {
        return kExitCancelled;
    }

    // All cross-platform D2 codecs + QImage PNG must pass on every host, and
    // any registered OS H.264 encoder must succeed at open+encode+mux.
    bool probesOk = true;
    const std::array<QLatin1String, 6> requiredProbes{
        QLatin1String("webm_vp9_opus"),
        QLatin1String("webm_vp9_alpha_opus"),
        QLatin1String("prores_ks_alpha_mov"),
        QLatin1String("mp3_libmp3lame"),
        QLatin1String("wav_pcm_s16le"),
        QLatin1String("png_qimage"),
    };
    for (const QLatin1String id : requiredProbes) {
        if (!probes.value(id).toObject().value(QStringLiteral("available")).toBool()) {
            probesOk = false;
        }
    }
    const std::array<QLatin1String, 2> platformProbes{
        QLatin1String("h264_videotoolbox_mp4"),
        QLatin1String("h264_mf_mp4"),
    };
    for (const QLatin1String id : platformProbes) {
        const QJsonObject p = probes.value(id).toObject();
        if (p.value(QStringLiteral("registered")).toBool() && !p.value(QStringLiteral("available")).toBool()) {
            probesOk = false;
        }
    }

    const QJsonObject root{
        {QStringLiteral("command"), QStringLiteral("capabilities")},
        {QStringLiteral("probesOk"), probesOk},
        {QStringLiteral("qtVersion"), QString::fromLatin1(qVersion())},
        {QStringLiteral("ffmpeg"),
         QJsonObject{
             {QStringLiteral("avcodecVersion"),
              QStringLiteral("%1.%2.%3")
                  .arg(AV_VERSION_MAJOR(avcodec_version()))
                  .arg(AV_VERSION_MINOR(avcodec_version()))
                  .arg(AV_VERSION_MICRO(avcodec_version()))},
             {QStringLiteral("avformatVersion"),
              QStringLiteral("%1.%2.%3")
                  .arg(AV_VERSION_MAJOR(avformat_version()))
                  .arg(AV_VERSION_MINOR(avformat_version()))
                  .arg(AV_VERSION_MICRO(avformat_version()))},
             {QStringLiteral("license"), license},
             {QStringLiteral("configuration"), cfg},
         }},
        {QStringLiteral("d2Compliance"),
         QJsonObject{
             {QStringLiteral("compliant"), d2Compliant},
             {QStringLiteral("hasEnableGpl"), hasEnableGpl},
             {QStringLiteral("hasEnableNonfree"), hasEnableNonfree},
             {QStringLiteral("hasEnableLibopenh264"), hasEnableOpenh264},
             {QStringLiteral("disallowedEncodersRegistered"), disallowedFound},
         }},
        {QStringLiteral("probes"), probes},
    };

    const QByteArray json = QJsonDocument(root).toJson(QJsonDocument::Indented);
    std::fwrite(json.constData(), 1, static_cast<std::size_t>(json.size()), stdout);
    if (!probesOk) {
        return kExitRuntimeError;
    }
    return d2Compliant ? kExitOk : kExitUsageOrPolicyError;
}

// ---------------------------------------------------------------------------
// Direct QRhi offscreen render + baked .qsb shader + font + image format probe
// ---------------------------------------------------------------------------

// Thread affinity: main thread only (GPU uniform buffer payload).
struct ProbeUniforms {
    std::array<float, 16> mvp{};
    std::array<float, 4> params{};
};
static_assert(sizeof(ProbeUniforms) == 80);

// Thread affinity: main thread only (GPU vertex buffer payload).
struct QuadVertex {
    float x = 0.0f;
    float y = 0.0f;
    float u = 0.0f;
    float v = 0.0f;
};
static_assert(sizeof(QuadVertex) == 16);

QShader loadBakedShader(const QString& resourcePath)
{
    QFile file(resourcePath);
    if (!file.open(QIODevice::ReadOnly)) {
        return {};
    }
    return QShader::fromSerialized(file.readAll());
}

// Thread affinity: main thread only (owns QRhi and optional Linux QVulkanInstance).
struct PlatformRhiHandle {
#if defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
    QVulkanInstance vulkanInstance;
#endif
    std::unique_ptr<QRhi> rhi;
    bool usedSoftwareRenderer = false;
    QString error;

    bool create()
    {
#if defined(Q_OS_MACOS)
        QRhiMetalInitParams params;
        rhi.reset(QRhi::create(QRhi::Metal, &params));
        if (!rhi) {
            error = QStringLiteral("QRhi::create(Metal) returned null");
            return false;
        }
        return true;
#elif defined(Q_OS_WIN)
        QRhiD3D11InitParams params;
        const bool preferSw = qEnvironmentVariableIntValue("QSG_RHI_PREFER_SOFTWARE_RENDERER") != 0;
        if (!preferSw) {
            rhi.reset(QRhi::create(QRhi::D3D11, &params));
        }
        if (!rhi) {
            rhi.reset(QRhi::create(QRhi::D3D11, &params, QRhi::PreferSoftwareRenderer));
            usedSoftwareRenderer = (rhi != nullptr);
        }
        if (!rhi) {
            error = QStringLiteral("QRhi::create(D3D11/WARP) returned null");
            return false;
        }
        return true;
#elif defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
        vulkanInstance.setApiVersion(QVersionNumber(1, 1));
        vulkanInstance.setExtensions(QRhiVulkanInitParams::preferredInstanceExtensions());
        if (!vulkanInstance.create()) {
            error = QStringLiteral("QVulkanInstance::create failed (errorCode=%1)").arg(vulkanInstance.errorCode());
            return false;
        }
        QRhiVulkanInitParams params;
        params.inst = &vulkanInstance;
        rhi.reset(QRhi::create(QRhi::Vulkan, &params));
        if (!rhi) {
            error = QStringLiteral("QRhi::create(Vulkan) returned null");
            return false;
        }
        return true;
#else
        error = QStringLiteral("Unsupported platform for hardware/software QRhi probe");
        return false;
#endif
    }
};

// Thread affinity: main thread only. Guarantees QRhi::finish() drains any
// queued offscreen readback callback before stack-allocated QRhiReadbackResult
// and its captured locals unwind (TR-LOCK-4, native/AGENTS.md Rule 13).
class ScopedRhiFinish final {
public:
    explicit ScopedRhiFinish(QRhi* rhi) noexcept : m_rhi(rhi) {}
    ~ScopedRhiFinish()
    {
        if (m_rhi != nullptr) {
            m_rhi->finish();
            m_rhi = nullptr;
        }
    }

    ScopedRhiFinish(const ScopedRhiFinish&) = delete;
    ScopedRhiFinish& operator=(const ScopedRhiFinish&) = delete;
    ScopedRhiFinish(ScopedRhiFinish&&) = delete;
    ScopedRhiFinish& operator=(ScopedRhiFinish&&) = delete;

    void finishNow()
    {
        if (m_rhi != nullptr) {
            m_rhi->finish();
            m_rhi = nullptr;
        }
    }

private:
    QRhi* m_rhi = nullptr;
};

QJsonObject renderOffscreenTarget(QRhi* rhi,
                                  const QShader& vertShader,
                                  const QShader& fragShader,
                                  QRhiTexture::Format format,
                                  const QString& formatLabel,
                                  float hdrBoost)
{
    constexpr int kSize = 64;
    const QSize pixelSize(kSize, kSize);
    const bool formatSupported = rhi->isTextureFormatSupported(format);

    QJsonObject report{
        {QStringLiteral("format"), formatLabel},
        {QStringLiteral("width"), kSize},
        {QStringLiteral("height"), kSize},
        {QStringLiteral("supported"), formatSupported},
        {QStringLiteral("ok"), false},
    };
    if (!formatSupported) {
        report.insert(QStringLiteral("error"), QStringLiteral("texture_format_unsupported"));
        return report;
    }

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(format, pixelSize, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!colorTex || !colorTex->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_texture_failed"));
        return report;
    }

    // Declare rpDesc before rt so rt (which stores a non-owning pointer to rpDesc)
    // is destroyed before rpDesc on scope exit (TR-LOCK-4, native/AGENTS.md Rule 1).
    std::unique_ptr<QRhiRenderPassDescriptor> rpDesc;
    std::unique_ptr<QRhiTextureRenderTarget> rt(rhi->newTextureRenderTarget({colorTex.get()}));
    if (!rt) {
        report.insert(QStringLiteral("error"), QStringLiteral("alloc_render_target_failed"));
        return report;
    }
    rpDesc.reset(rt->newCompatibleRenderPassDescriptor());
    if (!rpDesc) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_render_pass_descriptor_failed"));
        return report;
    }
    rt->setRenderPassDescriptor(rpDesc.get());
    if (!rt->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_render_target_failed"));
        return report;
    }

    const std::array<QuadVertex, 4> vertices{{
        {-1.0f, -1.0f, 0.0f, 0.0f},
        { 1.0f, -1.0f, 1.0f, 0.0f},
        {-1.0f,  1.0f, 0.0f, 1.0f},
        { 1.0f,  1.0f, 1.0f, 1.0f},
    }};
    std::unique_ptr<QRhiBuffer> vbuf(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, static_cast<quint32>(sizeof(vertices))));
    if (!vbuf || !vbuf->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_vbuf_failed"));
        return report;
    }

    ProbeUniforms uniforms;
    const QMatrix4x4 corr = rhi->clipSpaceCorrMatrix();
    std::memcpy(uniforms.mvp.data(), corr.constData(), sizeof(uniforms.mvp));
    uniforms.params = {1.0f, hdrBoost, 0.0f, 0.0f};

    std::unique_ptr<QRhiBuffer> ubuf(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, static_cast<quint32>(sizeof(uniforms))));
    if (!ubuf || !ubuf->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_ubuf_failed"));
        return report;
    }

    std::unique_ptr<QRhiShaderResourceBindings> srb(rhi->newShaderResourceBindings());
    if (!srb) {
        report.insert(QStringLiteral("error"), QStringLiteral("alloc_srb_failed"));
        return report;
    }
    srb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(
            0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, ubuf.get()),
    });
    if (!srb->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_srb_failed"));
        return report;
    }

    std::unique_ptr<QRhiGraphicsPipeline> pipeline(rhi->newGraphicsPipeline());
    if (!pipeline) {
        report.insert(QStringLiteral("error"), QStringLiteral("alloc_pipeline_failed"));
        return report;
    }
    pipeline->setTopology(QRhiGraphicsPipeline::TriangleStrip);
    pipeline->setShaderStages({
        {QRhiShaderStage::Vertex, vertShader},
        {QRhiShaderStage::Fragment, fragShader},
    });
    QRhiVertexInputLayout inputLayout;
    inputLayout.setBindings({{sizeof(QuadVertex)}});
    inputLayout.setAttributes({
        {0, 0, QRhiVertexInputAttribute::Float2, 0},
        {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)},
    });
    pipeline->setVertexInputLayout(inputLayout);
    pipeline->setShaderResourceBindings(srb.get());
    pipeline->setRenderPassDescriptor(rpDesc.get());

    QRhiGraphicsPipeline::TargetBlend blend;
    blend.enable = true;
    blend.srcColor = QRhiGraphicsPipeline::One;
    blend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    blend.srcAlpha = QRhiGraphicsPipeline::One;
    blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    pipeline->setTargetBlends({blend});

    if (!pipeline->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_pipeline_failed"));
        return report;
    }

    QRhiCommandBuffer* cb = nullptr;
    if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess || cb == nullptr) {
        report.insert(QStringLiteral("error"), QStringLiteral("begin_offscreen_frame_failed"));
        return report;
    }

    QRhiResourceUpdateBatch* uploads = rhi->nextResourceUpdateBatch();
    uploads->uploadStaticBuffer(vbuf.get(), vertices.data());
    uploads->updateDynamicBuffer(ubuf.get(), 0, static_cast<quint32>(sizeof(uniforms)), &uniforms);

    cb->beginPass(rt.get(), QColor(0, 0, 0, 0), {1.0f, 0}, uploads);
    cb->setGraphicsPipeline(pipeline.get());
    cb->setViewport(QRhiViewport(0.0f, 0.0f, static_cast<float>(kSize), static_cast<float>(kSize)));
    cb->setShaderResources(srb.get());
    const QRhiCommandBuffer::VertexInput vInput(vbuf.get(), 0);
    cb->setVertexInput(0, 1, &vInput);
    cb->draw(4);
    cb->endPass();

    bool readbackDone = false;
    QRhiReadbackResult readback;
    // Destroyed before readback and readbackDone so queued readback callbacks
    // always complete even on endOffscreenFrame() error paths (TR-LOCK-4).
    ScopedRhiFinish finishGuard(rhi);
    readback.completed = [&readbackDone] { readbackDone = true; };
    QRhiResourceUpdateBatch* readBatch = rhi->nextResourceUpdateBatch();
    readBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &readback);
    cb->resourceUpdate(readBatch);

    if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        finishGuard.finishNow();
        report.insert(QStringLiteral("error"), QStringLiteral("end_offscreen_frame_failed"));
        return report;
    }
    finishGuard.finishNow();

    const int expectedBytes = kSize * kSize * (format == QRhiTexture::RGBA16F ? 8 : 4);
    if (!readbackDone || readback.data.size() != expectedBytes) {
        report.insert(QStringLiteral("error"),
                      QStringLiteral("readback_mismatch: done=%1 bytes=%2 expected=%3")
                          .arg(readbackDone)
                          .arg(readback.data.size())
                          .arg(expectedBytes));
        return report;
    }

    const int totalPixels = kSize * kSize;
    int transparentPixels = 0;
    int semiTransparentPixels = 0;
    int opaquePixels = 0;
    int nonFiniteValues = 0;
    double alphaSum = 0.0;
    float minAlpha = 2.0f;
    float maxAlpha = -1.0f;
    float maxRgb = 0.0f;

    const char* raw = readback.data.constData();
    for (int i = 0; i < totalPixels; ++i) {
        float rgba[4]{};
        if (format == QRhiTexture::RGBA16F) {
            qfloat16 half[4];
            std::memcpy(half, raw + static_cast<std::size_t>(i) * 8u, 8u);
            for (int c = 0; c < 4; ++c) {
                rgba[c] = static_cast<float>(half[c]);
                if (!std::isfinite(rgba[c])) {
                    ++nonFiniteValues;
                }
            }
        } else {
            for (int c = 0; c < 4; ++c) {
                rgba[c] = static_cast<float>(static_cast<unsigned char>(raw[i * 4 + c])) / 255.0f;
            }
        }
        const float a = rgba[3];
        minAlpha = std::min(minAlpha, a);
        maxAlpha = std::max(maxAlpha, a);
        alphaSum += static_cast<double>(a);
        maxRgb = std::max(maxRgb, std::max({rgba[0], rgba[1], rgba[2]}));
        if (a <= 0.0005f) {
            ++transparentPixels;
        } else if (a >= 0.9995f) {
            ++opaquePixels;
        } else {
            ++semiTransparentPixels;
        }
    }

    const int nonOpaquePixels = transparentPixels + semiTransparentPixels;
    const bool alphaVerified = (transparentPixels > 0) && (semiTransparentPixels > 0) &&
        (opaquePixels > 0) && (nonOpaquePixels > 0) && (nonFiniteValues == 0);
    const bool hdrVerified = (format != QRhiTexture::RGBA16F) || (maxRgb > 1.05f);

    report.insert(QStringLiteral("ok"), alphaVerified && hdrVerified);
    report.insert(QStringLiteral("readbackBytes"), readback.data.size());
    report.insert(QStringLiteral("sha256"), sha256Hex(readback.data));
    report.insert(QStringLiteral("minAlpha"), static_cast<double>(minAlpha));
    report.insert(QStringLiteral("maxAlpha"), static_cast<double>(maxAlpha));
    report.insert(QStringLiteral("meanAlpha"), alphaSum / static_cast<double>(totalPixels));
    report.insert(QStringLiteral("maxRgb"), static_cast<double>(maxRgb));
    report.insert(QStringLiteral("transparentPixels"), transparentPixels);
    report.insert(QStringLiteral("semiTransparentPixels"), semiTransparentPixels);
    report.insert(QStringLiteral("opaquePixels"), opaquePixels);
    report.insert(QStringLiteral("nonOpaquePixels"), nonOpaquePixels);
    report.insert(QStringLiteral("nonFiniteValues"), nonFiniteValues);
    report.insert(QStringLiteral("alphaVerified"), alphaVerified);
    if (format == QRhiTexture::RGBA16F) {
        report.insert(QStringLiteral("hdrAboveOneVerified"), hdrVerified);
    }
    return report;
}

QJsonObject runBundledFontProbe(const QString& requestedFontsDir)
{
    QString fontsDir = requestedFontsDir;
    if (fontsDir.isEmpty()) {
        fontsDir = qEnvironmentVariable("NODETOOL_TIMELINE_FONTS_DIR");
    }

    QJsonObject report{
        {QStringLiteral("fontsDir"), fontsDir},
        {QStringLiteral("ok"), false},
    };
    if (fontsDir.isEmpty() || !QDir(fontsDir).exists()) {
        report.insert(QStringLiteral("error"), QStringLiteral("fonts_dir_missing"));
        return report;
    }

    // CoreText on macOS requires an absolute file path for addApplicationFont.
    const QString absFontsDir = QFileInfo(fontsDir).absoluteFilePath();
    report.insert(QStringLiteral("fontsDir"), absFontsDir);

    const QDir dir(absFontsDir);
    const QStringList ttfFiles = dir.entryList({QStringLiteral("*.ttf"), QStringLiteral("*.otf")},
                                               QDir::Files,
                                               QDir::Name);
    QJsonArray loadedFiles;
    QJsonArray loadedFamilies;
    QString primaryFamily;
    QString primaryFile;

    for (const QString& fileName : ttfFiles) {
        const QString fullPath = dir.absoluteFilePath(fileName);
        const int fontId = QFontDatabase::addApplicationFont(fullPath);
        if (fontId >= 0) {
            loadedFiles.append(fileName);
            const QStringList families = QFontDatabase::applicationFontFamilies(fontId);
            for (const QString& fam : families) {
                if (!loadedFamilies.contains(fam)) {
                    loadedFamilies.append(fam);
                }
            }
            if (primaryFamily.isEmpty() && !families.isEmpty() && fileName.startsWith(QLatin1String("Inter"))) {
                primaryFamily = families.first();
                primaryFile = fileName;
            }
        }
    }
    if (primaryFamily.isEmpty() && !loadedFamilies.isEmpty()) {
        primaryFamily = loadedFamilies.first().toString();
        primaryFile = loadedFiles.first().toString();
    }

    report.insert(QStringLiteral("loadedFontFileCount"), loadedFiles.size());
    report.insert(QStringLiteral("loadedFontFiles"), loadedFiles);
    report.insert(QStringLiteral("loadedFamilies"), loadedFamilies);
    report.insert(QStringLiteral("primaryFile"), primaryFile);
    report.insert(QStringLiteral("primaryFamily"), primaryFamily);

    if (primaryFamily.isEmpty()) {
        report.insert(QStringLiteral("error"), QStringLiteral("no_application_fonts_loaded"));
        return report;
    }

    QImage canvas(256, 64, QImage::Format_RGBA8888_Premultiplied);
    canvas.fill(Qt::transparent);
    {
        QPainter painter(&canvas);
        painter.setRenderHint(QPainter::Antialiasing, true);
        painter.setRenderHint(QPainter::TextAntialiasing, true);
        QFont font(primaryFamily);
        font.setPixelSize(34);
        font.setWeight(QFont::DemiBold);
        painter.setFont(font);
        painter.setPen(QColor(255, 255, 255, 230));
        painter.drawText(canvas.rect(), Qt::AlignCenter, QStringLiteral("NodeTool A1"));
    }

    int inkedPixels = 0;
    int antiAliasedPixels = 0;
    int transparentPixels = 0;
    for (int y = 0; y < canvas.height(); ++y) {
        const auto* row = canvas.constScanLine(y);
        for (int x = 0; x < canvas.width(); ++x) {
            const uint8_t a = row[x * 4 + 3];
            if (a == 0) {
                ++transparentPixels;
            } else {
                ++inkedPixels;
                if (a < 230) {
                    ++antiAliasedPixels;
                }
            }
        }
    }

    const QByteArray rawBytes(reinterpret_cast<const char*>(canvas.constBits()),
                              static_cast<qsizetype>(canvas.sizeInBytes()));
    report.insert(QStringLiteral("inkedPixels"), inkedPixels);
    report.insert(QStringLiteral("antiAliasedPixels"), antiAliasedPixels);
    report.insert(QStringLiteral("transparentPixels"), transparentPixels);
    report.insert(QStringLiteral("sha256"), sha256Hex(rawBytes));
    report.insert(QStringLiteral("ok"), inkedPixels > 100 && transparentPixels > 0);
    return report;
}

QJsonObject testImageFormatRoundtrip(const QByteArray& formatName)
{
    QImage src(16, 16, QImage::Format_RGBA8888);
    for (int y = 0; y < 16; ++y) {
        for (int x = 0; x < 16; ++x) {
            src.setPixelColor(x, y, QColor(x * 16, y * 16, 128, formatName == "jpeg" ? 255 : (x < 8 ? 64 : 255)));
        }
    }
    QByteArray data;
    QBuffer writeBuf(&data);
    bool written = false;
    QString writeErr;
    if (writeBuf.open(QIODevice::WriteOnly)) {
        QImageWriter writer(&writeBuf, formatName);
        written = writer.write(src);
        if (!written) {
            writeErr = writer.errorString();
        }
        writeBuf.close();
    } else {
        writeErr = writeBuf.errorString();
    }

    bool readOk = false;
    QString readErr;
    if (written && !data.isEmpty()) {
        QBuffer readBuf(&data);
        if (readBuf.open(QIODevice::ReadOnly)) {
            QImageReader reader(&readBuf, formatName);
            const QImage decoded = reader.read();
            readOk = !decoded.isNull() && decoded.size() == QSize(16, 16);
            if (!readOk) {
                readErr = reader.errorString();
            }
        } else {
            readErr = readBuf.errorString();
        }
    } else {
        readErr = QStringLiteral("skipped_due_to_write_failure");
    }

    QJsonObject obj{
        {QStringLiteral("written"), written},
        {QStringLiteral("read"), readOk},
        {QStringLiteral("bytes"), static_cast<qint64>(data.size())},
    };
    if (!written) {
        obj.insert(QStringLiteral("writeError"), writeErr);
    }
    if (!readOk) {
        obj.insert(QStringLiteral("readError"), readErr);
    }
    return obj;
}

int runProbeRhiCommand(int& argc, char** argv, const QString& fontsDir)
{
    QGuiApplication app(argc, argv);

    if (isCancelRequested()) {
        return kExitCancelled;
    }

    QJsonArray libPaths;
    for (const QString& p : QCoreApplication::libraryPaths()) {
        libPaths.append(p);
    }

    QJsonArray readerFormats;
    bool hasPng = false;
    bool hasJpeg = false;
    bool hasWebp = false;
    for (const QByteArray& fmt : QImageReader::supportedImageFormats()) {
        const QString s = QString::fromLatin1(fmt).toLower();
        readerFormats.append(s);
        if (s == QLatin1String("png")) {
            hasPng = true;
        } else if (s == QLatin1String("jpeg") || s == QLatin1String("jpg")) {
            hasJpeg = true;
        } else if (s == QLatin1String("webp")) {
            hasWebp = true;
        }
    }

    const QJsonObject pngRoundtrip = testImageFormatRoundtrip("png");
    const QJsonObject jpegRoundtrip = testImageFormatRoundtrip("jpeg");
    const QJsonObject webpRoundtrip = testImageFormatRoundtrip("webp");
    const auto roundtripPassed = [](const QJsonObject& obj) {
        return obj.value(QStringLiteral("written")).toBool() && obj.value(QStringLiteral("read")).toBool();
    };
    const bool roundtripsOk =
        roundtripPassed(pngRoundtrip) && roundtripPassed(jpegRoundtrip) && roundtripPassed(webpRoundtrip);

    QJsonObject imageFormatsObj{
        {QStringLiteral("supportedReaderFormats"), readerFormats},
        {QStringLiteral("png"), hasPng},
        {QStringLiteral("jpeg"), hasJpeg},
        {QStringLiteral("webp"), hasWebp},
        {QStringLiteral("roundtrip"),
         QJsonObject{
             {QStringLiteral("png"), pngRoundtrip},
             {QStringLiteral("jpeg"), jpegRoundtrip},
             {QStringLiteral("webp"), webpRoundtrip},
         }},
    };

    if (isCancelRequested()) {
        return kExitCancelled;
    }

    const QShader vert = loadBakedShader(QStringLiteral(":/probe/alpha_gradient.vert.qsb"));
    const QShader frag = loadBakedShader(QStringLiteral(":/probe/alpha_gradient.frag.qsb"));
    const bool shadersLoaded = vert.isValid() && frag.isValid();

    PlatformRhiHandle platformRhi;
    const bool rhiCreated = shadersLoaded && platformRhi.create();

    QJsonObject rgba8Report;
    QJsonObject rgba16fReport;
    QString rhiBackend;
    QString driverDeviceName;

    if (rhiCreated) {
        rhiBackend = QString::fromLatin1(platformRhi.rhi->backendName());
        driverDeviceName = QString::fromUtf8(platformRhi.rhi->driverInfo().deviceName);
        rgba8Report = renderOffscreenTarget(
            platformRhi.rhi.get(), vert, frag, QRhiTexture::RGBA8, QStringLiteral("RGBA8"), 1.0f);
        if (isCancelRequested()) {
            return kExitCancelled;
        }
        rgba16fReport = renderOffscreenTarget(
            platformRhi.rhi.get(), vert, frag, QRhiTexture::RGBA16F, QStringLiteral("RGBA16F"), 1.5f);
    }

    if (isCancelRequested()) {
        return kExitCancelled;
    }

    const QJsonObject fontReport = runBundledFontProbe(fontsDir);

    if (isCancelRequested()) {
        return kExitCancelled;
    }

    const bool ok = shadersLoaded && rhiCreated &&
        rgba8Report.value(QStringLiteral("ok")).toBool() &&
        rgba16fReport.value(QStringLiteral("ok")).toBool() &&
        fontReport.value(QStringLiteral("ok")).toBool() &&
        hasPng && hasJpeg && hasWebp && roundtripsOk;

    QJsonObject root{
        {QStringLiteral("command"), QStringLiteral("probe-rhi")},
        {QStringLiteral("ok"), ok},
        {QStringLiteral("qtVersion"), QString::fromLatin1(qVersion())},
        {QStringLiteral("platformName"), QGuiApplication::platformName()},
        {QStringLiteral("libraryPaths"), libPaths},
        {QStringLiteral("shadersLoaded"), shadersLoaded},
        {QStringLiteral("rhiCreated"), rhiCreated},
        {QStringLiteral("rhiBackend"), rhiBackend},
        {QStringLiteral("driverDeviceName"), driverDeviceName},
        {QStringLiteral("usedSoftwareRenderer"), platformRhi.usedSoftwareRenderer},
        {QStringLiteral("rgba8"), rgba8Report},
        {QStringLiteral("rgba16f"), rgba16fReport},
        {QStringLiteral("fontRasterization"), fontReport},
        {QStringLiteral("imageFormats"), imageFormatsObj},
    };
    if (!rhiCreated && !platformRhi.error.isEmpty()) {
        root.insert(QStringLiteral("rhiError"), platformRhi.error);
    }

    const QByteArray json = QJsonDocument(root).toJson(QJsonDocument::Indented);
    std::fwrite(json.constData(), 1, static_cast<std::size_t>(json.size()), stdout);
    return ok ? kExitOk : kExitRuntimeError;
}

void printUsage()
{
    std::fprintf(stderr,
                 "Usage: nodetool-timeline-render <subcommand> [options]\n"
                 "\n"
                 "Subcommands:\n"
                 "  capabilities [--json] [--keep-outputs <dir>]\n"
                 "      Run real open+encode+mux probes for D2 LGPL FFmpeg codecs and QImage PNG.\n"
                 "  probe-rhi [--json] [--fonts-dir <dir>] [-platform <name>]\n"
                 "      Run displayless offscreen direct-QRhi RGBA8/RGBA16F alpha shader, bundled font,\n"
                 "      and QImageReader format probes (use QT_QPA_PLATFORM=offscreen or -platform offscreen).\n");
}

// ---------------------------------------------------------------------------
// Strict CLI argument parser (TR-LOCK-2)
// ---------------------------------------------------------------------------

enum class Subcommand {
    None,
    Help,
    Capabilities,
    ProbeRhi,
};

// Thread affinity: main thread only (parsed CLI arguments value).
struct ParsedCliArgs {
    Subcommand subcommand = Subcommand::None;
    QString fontsDir;
    QString keepOutputsDir;
    std::vector<char*> qtArgv;
    QString error;
};

bool isQtValueOption(const QString& arg)
{
    return arg == QLatin1String("-platform") ||
        arg == QLatin1String("-platformpluginpath") ||
        arg == QLatin1String("-platformtheme") ||
        arg == QLatin1String("-plugin");
}

bool consumeOptionValue(int argc,
                        char** argv,
                        int& index,
                        const QString& optName,
                        QString& valueOut,
                        QString& errorOut)
{
    if (index + 1 >= argc) {
        errorOut = QStringLiteral("Option %1 requires a value").arg(optName);
        return false;
    }
    const QString next = QString::fromLocal8Bit(argv[index + 1]);
    if (next.isEmpty() || next.startsWith(QLatin1Char('-'))) {
        errorOut = QStringLiteral("Option %1 requires a value (got '%2')").arg(optName, next);
        return false;
    }
    ++index;
    valueOut = next;
    return true;
}

ParsedCliArgs parseCliArgs(int argc, char** argv)
{
    ParsedCliArgs parsed;
    if (argc > 0) {
        parsed.qtArgv.push_back(argv[0]);
    }
    if (argc < 2) {
        parsed.error = QStringLiteral("Missing subcommand");
        return parsed;
    }

    // First locate and validate the subcommand (permitting leading Qt platform
    // flags such as `-platform offscreen` before the subcommand).
    int subcommandIndex = -1;
    for (int i = 1; i < argc; ++i) {
        const QString arg = QString::fromLocal8Bit(argv[i]);
        if (arg == QLatin1String("--help") || arg == QLatin1String("-h")) {
            parsed.subcommand = Subcommand::Help;
            return parsed;
        }
        if (isQtValueOption(arg)) {
            QString val;
            if (!consumeOptionValue(argc, argv, i, arg, val, parsed.error)) {
                return parsed;
            }
            parsed.qtArgv.push_back(argv[i - 1]);
            parsed.qtArgv.push_back(argv[i]);
            continue;
        }
        subcommandIndex = i;
        break;
    }

    if (subcommandIndex < 0) {
        parsed.error = QStringLiteral("Missing subcommand");
        return parsed;
    }

    const QString subcmdToken = QString::fromLocal8Bit(argv[subcommandIndex]);
    if (subcmdToken == QLatin1String("capabilities")) {
        parsed.subcommand = Subcommand::Capabilities;
    } else if (subcmdToken == QLatin1String("probe-rhi")) {
        parsed.subcommand = Subcommand::ProbeRhi;
    } else {
        parsed.error = QStringLiteral("Unknown subcommand: %1").arg(subcmdToken);
        return parsed;
    }

    // Now strictly parse options valid for the validated subcommand.
    for (int i = subcommandIndex + 1; i < argc; ++i) {
        const QString arg = QString::fromLocal8Bit(argv[i]);
        if (arg == QLatin1String("--help") || arg == QLatin1String("-h")) {
            parsed.subcommand = Subcommand::Help;
            return parsed;
        }
        if (arg == QLatin1String("--json")) {
            continue;
        }
        if (isQtValueOption(arg)) {
            QString val;
            if (!consumeOptionValue(argc, argv, i, arg, val, parsed.error)) {
                return parsed;
            }
            parsed.qtArgv.push_back(argv[i - 1]);
            parsed.qtArgv.push_back(argv[i]);
            continue;
        }
        if (parsed.subcommand == Subcommand::Capabilities) {
            if (arg == QLatin1String("--keep-outputs")) {
                if (!consumeOptionValue(argc, argv, i, arg, parsed.keepOutputsDir, parsed.error)) {
                    return parsed;
                }
                continue;
            }
            if (arg.startsWith(QLatin1String("--keep-outputs="))) {
                const QString val = arg.mid(static_cast<qsizetype>(std::strlen("--keep-outputs=")));
                if (val.isEmpty()) {
                    parsed.error = QStringLiteral("Option --keep-outputs requires a non-empty directory");
                    return parsed;
                }
                parsed.keepOutputsDir = val;
                continue;
            }
        }
        if (parsed.subcommand == Subcommand::ProbeRhi) {
            if (arg == QLatin1String("--fonts-dir")) {
                if (!consumeOptionValue(argc, argv, i, arg, parsed.fontsDir, parsed.error)) {
                    return parsed;
                }
                continue;
            }
            if (arg.startsWith(QLatin1String("--fonts-dir="))) {
                const QString val = arg.mid(static_cast<qsizetype>(std::strlen("--fonts-dir=")));
                if (val.isEmpty()) {
                    parsed.error = QStringLiteral("Option --fonts-dir requires a non-empty directory");
                    return parsed;
                }
                parsed.fontsDir = val;
                continue;
            }
        }
        parsed.error = QStringLiteral("Unknown argument: %1").arg(arg);
        return parsed;
    }

    return parsed;
}

}  // namespace

int main(int argc, char** argv)
{
    try {
        ParsedCliArgs parsed = parseCliArgs(argc, argv);
        if (!parsed.error.isEmpty()) {
            std::fprintf(stderr, "%s\n", parsed.error.toUtf8().constData());
            printUsage();
            return kExitUsageOrPolicyError;
        }
        if (parsed.subcommand == Subcommand::Help) {
            printUsage();
            return kExitOk;
        }

        ScopedSignalGuard signalGuard;
        int qtArgc = static_cast<int>(parsed.qtArgv.size());
        parsed.qtArgv.push_back(nullptr);

        if (parsed.subcommand == Subcommand::Capabilities) {
            return runCapabilitiesCommand(qtArgc, parsed.qtArgv.data(), parsed.keepOutputsDir);
        }
        if (parsed.subcommand == Subcommand::ProbeRhi) {
            return runProbeRhiCommand(qtArgc, parsed.qtArgv.data(), parsed.fontsDir);
        }

        printUsage();
        return kExitUsageOrPolicyError;
    } catch (const std::exception& ex) {
        std::fprintf(stderr, "Unhandled exception: %s\n", ex.what());
        return kExitRuntimeError;
    } catch (...) {
        std::fprintf(stderr, "Unhandled unknown exception\n");
        return kExitRuntimeError;
    }
}
