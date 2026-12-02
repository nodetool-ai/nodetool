#include "media/LeaseIo.h"

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/hwcontext.h>
}

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <algorithm>
#include <array>
#include <chrono>
#include <iostream>
#include <stdexcept>

namespace {
constexpr int frameCount = 1800;
constexpr int pairCount = 11;
using Clock = std::chrono::steady_clock;

void check(int rc, const char* operation) {
    if (rc >= 0) return;
    std::array<char, AV_ERROR_MAX_STRING_SIZE> message{};
    av_strerror(rc, message.data(), message.size());
    throw std::runtime_error(std::string(operation) + ": " + message.data());
}

template<class T, void (*Free)(T**)> struct Close {
    void operator()(T* ptr) const { Free(&ptr); }
};

AVPixelFormat selectFormat(AVCodecContext* codec, const AVPixelFormat* formats) {
    const auto wanted = *static_cast<const AVPixelFormat*>(codec->opaque);
    for (; *formats != AV_PIX_FMT_NONE; ++formats) {
        if (*formats == wanted) return wanted;
    }
    return AV_PIX_FMT_NONE;
}

// Single benchmark thread. Both arms use the same demux, codec and drain loop.
double decode(const std::string& path, bool byLease, bool hardware) {
    Clock::time_point start;
    std::unique_ptr<nt::LeaseIo> io;
    std::stop_source stop;
    if (byLease) {
        auto lease = nodetool::host::MediaLease::openLocal(std::u8string(path.begin(), path.end()), stop.get_token());
        if (!lease) throw std::runtime_error(lease.error().message);
        io = std::make_unique<nt::LeaseIo>(lease.value(), stop.get_token());
    }
    auto* raw = avformat_alloc_context();
    if (!raw) throw std::bad_alloc();
    raw->interrupt_callback = {[](void* source) {
        return static_cast<std::stop_source*>(source)->stop_requested() ? 1 : 0;
    }, &stop};
    check(io ? io->open(&raw) : avformat_open_input(&raw, path.c_str(), nullptr, nullptr), "open input");
    std::unique_ptr<AVFormatContext, Close<AVFormatContext, avformat_close_input>> format(raw);
    check(avformat_find_stream_info(raw, nullptr), "stream info");
    const AVCodec* codec = nullptr;
    const int stream = av_find_best_stream(raw, AVMEDIA_TYPE_VIDEO, -1, -1, &codec, 0);
    check(stream, "video stream");
    AVPixelFormat hardwareFormat = AV_PIX_FMT_NONE;
    std::unique_ptr<AVCodecContext, Close<AVCodecContext, avcodec_free_context>> ctx(avcodec_alloc_context3(codec));
    if (!ctx) throw std::bad_alloc();
    check(avcodec_parameters_to_context(ctx.get(), raw->streams[stream]->codecpar), "codec parameters");
    ctx->thread_count = hardware ? 1 : 0;
    ctx->thread_type = FF_THREAD_FRAME;
    if (hardware) {
#ifdef __APPLE__
        constexpr auto device = AV_HWDEVICE_TYPE_VIDEOTOOLBOX;
#elif defined(_WIN32)
        constexpr auto device = AV_HWDEVICE_TYPE_D3D11VA;
#else
        constexpr auto device = AV_HWDEVICE_TYPE_VAAPI;
#endif
        for (int i = 0; const auto* config = avcodec_get_hw_config(codec, i); ++i) {
            if (config->device_type == device && (static_cast<unsigned>(config->methods) & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX)) {
                hardwareFormat = config->pix_fmt;
                break;
            }
        }
        if (hardwareFormat == AV_PIX_FMT_NONE) throw std::runtime_error("codec has no hardware configuration");
        check(av_hwdevice_ctx_create(&ctx->hw_device_ctx, device, nullptr, nullptr, 0), "hardware device");
        ctx->opaque = &hardwareFormat;
        ctx->get_format = selectFormat;
    }
    check(avcodec_open2(ctx.get(), codec, nullptr), "codec open");
    std::unique_ptr<AVFrame, Close<AVFrame, av_frame_free>> frame(av_frame_alloc());
    std::unique_ptr<AVPacket, Close<AVPacket, av_packet_free>> packet(av_packet_alloc());
    if (!frame || !packet) throw std::bad_alloc();
    int frames = 0;
    while (frames < frameCount) {
        const int read = av_read_frame(raw, packet.get());
        const bool draining = read == AVERROR_EOF;
        if (!draining) check(read, "read packet");
        if (draining || packet->stream_index == stream) {
            check(avcodec_send_packet(ctx.get(), draining ? nullptr : packet.get()), "send packet");
            while (frames < frameCount) {
                const int got = avcodec_receive_frame(ctx.get(), frame.get());
                if (got == AVERROR(EAGAIN) || got == AVERROR_EOF) break;
                check(got, "receive frame");
                if (hardware && frame->format != hardwareFormat) throw std::runtime_error("software fallback");
                ++frames;
                if (frames == 1) start = Clock::now();
                av_frame_unref(frame.get());
            }
        }
        av_packet_unref(packet.get());
        if (draining) break;
    }
    if (frames != frameCount) throw std::runtime_error("input has fewer than 1800 video frames");
    return std::chrono::duration<double>(Clock::now() - start).count();
}

double median(std::array<double, pairCount> values) {
    std::sort(values.begin(), values.end());
    return values[pairCount / 2];
}
} // namespace

int main(int argc, char** argv) {
    QJsonObject result;
    bool passed = false;
    try {
        bool hardware = false;
        std::string path;
        if (argc != 4 || std::string_view(argv[1]) != "decode") {
            throw std::runtime_error("usage: lease-bench decode <file> --sw|--hw");
        }
        std::string_view mode = argv[3];
        path = argv[2];
        if (path == "--hw" || path == "--sw") { mode = argv[2]; path = argv[3]; }
        if (mode != "--hw" && mode != "--sw") throw std::runtime_error("choose --hw or --sw");
        hardware = mode == "--hw";
        result["mode"] = hardware ? "hw" : "sw";
        std::array<double, pairCount> direct{}, leased{}, ratio{};
        const double warmPath = decode(path, false, hardware);
        const double warmLease = decode(path, true, hardware);
        const int repeats = std::max(1, static_cast<int>(4.0 / std::max(warmPath, warmLease)));
        const auto seconds = [&](bool useLease) {
            double elapsed = 0.0;
            for (int i = 0; i < repeats; ++i) elapsed += decode(path, useLease, hardware);
            return elapsed;
        };
        QJsonArray pairRatios;
        for (int pair = 0; pair < pairCount; ++pair) {
            const bool leaseFirst = pair % 2 != 0;
            std::array<double, 2> elapsed{};
            for (bool useLease : {leaseFirst, !leaseFirst, !leaseFirst, leaseFirst}) {
                elapsed[useLease] += seconds(useLease);
            }
            const double frames = 2.0 * repeats * (frameCount - 1);
            direct[pair] = frames / elapsed[0];
            leased[pair] = frames / elapsed[1];
            ratio[pair] = leased[pair] / direct[pair];
            pairRatios.append(ratio[pair]);
        }
        result["pair_rate_ratios"] = pairRatios;
        std::sort(ratio.begin(), ratio.end());
        const double middle = ratio[5];
        // Linear interpolation at the 25th and 75th percentiles of eleven ratios.
        const double spread = ((ratio[7] + ratio[8]) - (ratio[2] + ratio[3])) / (2 * middle);
        result["spread_definition"] = "interquartile range of 11 pair rate ratios divided by their median";
        result["order"] = "ABBA, BAAB on alternate pairs";
        result["loops_per_run"] = repeats;
        result["timed_frames_per_loop"] = frameCount - 1;
        passed = spread < 0.01 && middle >= 0.99;
        result["status"] = spread >= 0.01 ? "inconclusive" : passed ? "pass" : "fail";
        result["frames"] = frameCount;
        result["pairs"] = pairCount;
        result["path_fps"] = median(direct);
        result["lease_fps"] = median(leased);
        result["median_rate_ratio"] = middle;
        result["relative_spread"] = spread;
    } catch (const std::exception& e) {
        result["status"] = "error";
        result["error"] = QString::fromUtf8(e.what());
    }
    std::cout << QJsonDocument(result).toJson(QJsonDocument::Compact).constData() << '\n';
    return passed ? 0 : 1;
}
