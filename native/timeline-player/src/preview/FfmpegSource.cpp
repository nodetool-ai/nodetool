#include "preview/FfmpegSource.h"
#include "preview/VideoFrameNormalize.h"
#include "preview/StillImageSource.h"

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavformat/avformat.h>
#include <libavutil/display.h>
#include <libavutil/imgutils.h>
#include <libavutil/pixdesc.h>
#include <libswscale/swscale.h>
}

#include "platform/CpuUsage.h"
#include "preview/FrameCache.h"
#include "preview/RetireQueue.h"
#include "preview/hw/HwInterop.h"

#include <QByteArray>
#include <QString>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <optional>
#include <span>
#include <utility>

namespace nt {

namespace {
// native-rules #14: global mutable state
std::atomic<DecodeMode> g_decodeMode{DecodeMode::Software};
}  // namespace

void setDecodeMode(DecodeMode mode) {
    g_decodeMode = mode;
}

DecodeMode decodeMode() {
    return g_decodeMode.load();
}

namespace {
// native-rules #14: global mutable state
std::atomic<int> g_testFailAfterPackets{-1};
}  // namespace

void setTestDecodeFailureAfterPackets(int packets) {
    g_testFailAfterPackets = packets;
}

namespace {
// native-rules #14: global mutable state
std::atomic<int> g_testFailHardwareOnOpen{-1};
}  // namespace

void setTestHardwareSetupFailureOnOpen(int open) {
    g_testFailHardwareOnOpen = open;
}

namespace {
// native-rules #14: global mutable state
std::atomic<int> g_testStallAfterPackets{-1};
// native-rules #14: global mutable state
std::atomic<int> g_testFrameLossAfterFrames{-1};
// native-rules #14: global mutable state
std::mutex g_testStallMutex;
// native-rules #14: global mutable state
std::condition_variable g_testStallCv;
// native-rules #14: global mutable state
long long g_testStallRelease = 0;  // bumped by releaseTestStalls()

// Blocks like a VideoToolbox call that never returns, until the test releases it.
void testStall() {
    std::unique_lock lock(g_testStallMutex);
    const long long release = g_testStallRelease;
    g_testStallCv.wait(lock, [&] { return g_testStallRelease != release; });
}
}  // namespace

void setTestHardwareFrameLossAfterFrames(int frames) {
    g_testFrameLossAfterFrames = frames;
}

void setTestHardwareStallAfterPackets(int packets) {
    g_testStallAfterPackets = packets;
}

void releaseTestStalls() {
    {
        std::lock_guard lock(g_testStallMutex);
        ++g_testStallRelease;
    }
    g_testStallCv.notify_all();
}

namespace {
// native-rules #14: global mutable state
std::atomic<const char*> g_decodeWorkerQos{"none"};
}  // namespace

const char* lastDecodeWorkerQos() {
    return g_decodeWorkerQos.load();
}

namespace {

struct FormatCloser {
    std::unique_ptr<LeaseIo> io;  // outlives avformat_close_input, including during move assignment
    void operator()(AVFormatContext* f) const { avformat_close_input(&f); }
};
struct CodecCloser {
    void operator()(AVCodecContext* c) const { avcodec_free_context(&c); }
};
struct FrameFree {
    void operator()(AVFrame* f) const { av_frame_free(&f); }
};
struct PacketFree {
    void operator()(AVPacket* p) const { av_packet_free(&p); }
};
struct BufferUnref {
    void operator()(AVBufferRef* b) const { av_buffer_unref(&b); }
};
struct SwsFree {
    void operator()(SwsContext* s) const { sws_freeContext(s); }
};

std::string avError(int code) {
    char buf[AV_ERROR_MAX_STRING_SIZE] = {};
    av_strerror(code, buf, sizeof(buf));
    return buf;
}

double rationalToDouble(AVRational r) {
    return r.den == 0 ? 0.0 : static_cast<double>(r.num) / r.den;
}

// D10a facts of an opened stream, and the web's rejection order
// (`decodeRejection`): rotation, pixel aspect, alpha, HDR.
MediaFacts factsFor(AVFormatContext* fmt, AVStream* st) {
    MediaFacts f;
    f.opened = true;
    const AVCodecParameters* par = st->codecpar;
    f.width = par->width;
    f.height = par->height;
    f.frameRate = rationalToDouble(st->avg_frame_rate);
    f.constantRate = st->avg_frame_rate.num > 0 && av_cmp_q(st->avg_frame_rate, st->r_frame_rate) == 0;
    if (fmt->duration != AV_NOPTS_VALUE) f.durationSec = static_cast<double>(fmt->duration) / AV_TIME_BASE;
    f.codec = avcodec_get_name(par->codec_id);
    const auto pixFmt = static_cast<AVPixelFormat>(par->format);
    const AVPixFmtDescriptor* desc = av_pix_fmt_desc_get(pixFmt);
    f.pixelFormat = desc ? desc->name : "unknown";
    if (const AVPacketSideData* sd =
            av_packet_side_data_get(par->coded_side_data, par->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
        sd && sd->data && sd->size >= 9 * sizeof(int32_t)) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): FFmpeg display matrix is 9 int32_t values
        const double rot = av_display_rotation_get(reinterpret_cast<const int32_t*>(sd->data));
        f.rotationDeg = std::isnan(rot) ? 0.0 : rot;
    }
    if (par->sample_aspect_ratio.num > 0 && par->sample_aspect_ratio.den > 0) {
        f.sarNum = par->sample_aspect_ratio.num;
        f.sarDen = par->sample_aspect_ratio.den;
    }
    const char* trc = av_color_transfer_name(par->color_trc);
    f.transfer = trc ? trc : "unknown";

    const AVDictionaryEntry* alphaMode = av_dict_get(st->metadata, "alpha_mode", nullptr, 0);
    const bool alpha = (desc && (desc->flags & AV_PIX_FMT_FLAG_ALPHA)) || (alphaMode && std::string(alphaMode->value) == "1");
    const int cwRot = nt::video::cwRotationDeg(f.rotationDeg);
    if (cwRot == 90 || cwRot == 270) {
        std::swap(f.width, f.height);
    }
    if (!nt::video::isOrthogonalRotation(cwRot)) {
        f.rejection = "rotation";
    } else if (f.sarNum != f.sarDen) {
        f.rejection = "pixel-aspect";
    } else if (alpha) {
        f.rejection = "alpha";
    }
    return f;
}

struct Opened {
    std::unique_ptr<AVFormatContext, FormatCloser> fmt;
    AVStream* stream = nullptr;
    const AVCodec* codec = nullptr;
    MediaFacts facts;
};

// Opens the container. `interrupt` (may be null) lets the owner cancel any
// blocking I/O FFmpeg does here and in later reads.
Opened openStream(const MediaInput& input, const AVIOInterruptCB* interrupt, std::stop_token stop) {
    Opened o;
    AVFormatContext* raw = avformat_alloc_context();
    if (!raw) {
        o.facts.error = "cannot allocate video demuxer";
        return o;
    }
    if (interrupt) raw->interrupt_callback = *interrupt;
    int rc = LeaseIo::openInput(&raw, input, stop, o.fmt.get_deleter().io);
    if (rc < 0) {
        o.facts.error = "open: " + avError(rc);
        return o;  // avformat_open_input freed the context
    }
    o.fmt.reset(raw);
    rc = avformat_find_stream_info(raw, nullptr);
    if (rc < 0) {
        o.facts.error = "stream info: " + avError(rc);
        return o;
    }
    rc = av_find_best_stream(raw, AVMEDIA_TYPE_VIDEO, -1, -1, &o.codec, 0);
    if (rc < 0) {
        o.facts.error = "no video stream";
        return o;
    }
    o.stream = raw->streams[rc];
    o.facts = factsFor(raw, o.stream);
    return o;
}

YuvMatrix matrixFor(AVColorSpace cs, int height) {
    switch (cs) {
    case AVCOL_SPC_BT709: return YuvMatrix::Bt709;
    case AVCOL_SPC_BT470BG:
    case AVCOL_SPC_SMPTE170M: return YuvMatrix::Bt601;
    default: return defaultMatrixForHeight(height);
    }
}

// Codec-side state so Auto hybrid mode can share one open container between
// the hardware and software AVCodecContexts (never used concurrently).
struct CodecEngine {
    std::unique_ptr<AVCodecContext, CodecCloser> ctx;
    std::unique_ptr<AVBufferRef, BufferUnref> hwDevice;
    bool hardware = false;   // decoding with hardware interop
    bool gotFrame = false;   // a frame came out since the codec opened
};

// The decoder state the worker owns: container, active codec engine, and the
// timestamp bookkeeping for one pass through the stream.
struct Stream {
    Opened o;
    CodecEngine engine;
    double tb = 0.0;
    int64_t start = 0;
    double frameDur = 1.0 / 30.0;
    int nalLengthSize = 0;       // AVCC/HVCC length prefix size (1..4), or 0
    int hevcTemporalLayers = 0;  // HVCC numTemporalLayers (1..7), or 0 when unknown
    bool draining = false;
    bool eof = false;
    // True while decoding from the first packet: the first timestamp-less
    // frame is then frame 0. False after a seek, where it is unknown.
    bool fromStart = true;
    std::optional<double> lastPts;  // unset until a frame is placed
};

// Allocates and opens one codec context on an already-opened stream container.
bool openCodecEngine(CodecEngine& eng, const Opened& o, bool hardware, std::string* hwReason,
                     bool failHardwareForTest = false, std::string* errorOut = nullptr,
                     int softwareThreads = 0, [[maybe_unused]] void* windowDevice = nullptr) {
    eng.ctx.reset();
    eng.hwDevice.reset();
    eng.hardware = false;
    eng.gotFrame = false;
    eng.ctx.reset(avcodec_alloc_context3(o.codec));
    if (!eng.ctx) {
        if (errorOut) *errorOut = "codec alloc failed";
        return false;
    }
    avcodec_parameters_to_context(eng.ctx.get(), o.stream->codecpar);
    if (hardware) {
        std::string reason;
        if (failHardwareForTest) {
            reason = std::string(hw::apiName()) + " setup failed (test)";
        } else {
            AVBufferRef* device = nullptr;
#if NT_HW_D3D11VA
            reason = hw::setUpDecoder(eng.ctx.get(), o.codec, o.facts.codec, &device, windowDevice);
#else
            reason = hw::setUpDecoder(eng.ctx.get(), o.codec, o.facts.codec, &device);
#endif
            if (device) eng.hwDevice.reset(device);
        }
        eng.hardware = reason.empty();
        if (hwReason) *hwReason = reason;
    }
    if (eng.hardware) {
        eng.ctx->thread_count = 1;  // VideoToolbox decodes on its own threads
    } else {
        // Software decode thread budget: 0 lets FFmpeg use every core for a
        // solo clip, while SourcePool scales down per decoder when multiple
        // tracks seek concurrently to avoid thread oversubscription.
        eng.ctx->thread_count = softwareThreads > 0 ? softwareThreads : 0;
        eng.ctx->thread_type = FF_THREAD_FRAME;
    }
    const int rc = avcodec_open2(eng.ctx.get(), o.codec, nullptr);
    if (rc < 0) {
        if (errorOut) *errorOut = "codec open: " + avError(rc);
        return false;
    }
    return true;
}

// Opens the container and the codec. With `hardware`, it tries VideoToolbox
// first and writes why not into `hwReason` when that fails.
bool openDecoder(Stream& s, const MediaInput& input, const AVIOInterruptCB* interrupt, std::stop_token stop, bool hardware,
                 std::string* hwReason, bool failHardwareForTest = false, int softwareThreads = 0, void* windowDevice = nullptr) {
    s.o = openStream(input, interrupt, stop);
    s.engine = CodecEngine{};
    s.nalLengthSize = 0;
    s.hevcTemporalLayers = 0;
    if (!s.o.facts.usable()) return false;
    const int cwRot = nt::video::cwRotationDeg(s.o.facts.rotationDeg);
    const bool needsSwNormalize = cwRot != 0 || nt::video::isHdrTransfer(s.o.stream->codecpar->color_trc) ||
                                  nt::video::isHighBitDepthFormat(static_cast<AVPixelFormat>(s.o.stream->codecpar->format));
    if (hardware && needsSwNormalize) {
        if (hwReason) *hwReason = "software decode for rotation, HDR tone-mapping, or 10-bit video";
        hardware = false;
    }
    if (!openCodecEngine(s.engine, s.o, hardware, hwReason, failHardwareForTest, &s.o.facts.error,
                         softwareThreads, windowDevice)) {
        return false;
    }
    AVStream* st = s.o.stream;
    s.tb = rationalToDouble(st->time_base);
    s.start = st->start_time == AV_NOPTS_VALUE ? 0 : st->start_time;
    // The codec's own rate (an H.264 VUI timing) is the better guess for a
    // raw stream, where the container rate is a default.
    const double codecRate = rationalToDouble(s.engine.ctx->framerate);
    if (s.o.facts.frameRate <= 0.0 || (codecRate > 0.0 && st->start_time == AV_NOPTS_VALUE)) {
        s.o.facts.frameRate = codecRate > 0.0 ? codecRate : 30.0;
    }
    s.frameDur = 1.0 / s.o.facts.frameRate;
    const AVCodecParameters* par = st->codecpar;
    if (par->extradata && par->extradata_size > 0) {
        const std::span<const uint8_t> extra(par->extradata, static_cast<size_t>(par->extradata_size));
        if (par->codec_id == AV_CODEC_ID_H264 && extra.size() >= 7 && extra[0] == 1) {
            s.nalLengthSize = static_cast<int>(extra[4] & 0x03u) + 1;
        } else if (par->codec_id == AV_CODEC_ID_HEVC && extra.size() >= 23 && extra[0] == 1) {
            s.nalLengthSize = static_cast<int>(extra[21] & 0x03u) + 1;
            s.hevcTemporalLayers = static_cast<int>((extra[21] >> 3) & 0x07u);
        }
    }
    s.o.facts.decoder = s.engine.hardware ? hw::decoderName() : "software";
    s.draining = false;
    s.eof = false;
    s.fromStart = true;
    s.lastPts.reset();
    return true;
}

// True only when `pkt` is provably never referenced by any subsequent picture
// in decoding order, so dropping it before avcodec_send_packet() during
// software catch-up cannot affect any later frame's decoded pixels.
bool isProvablyNonReferencePacket(AVCodecID codecId, const AVPacket* pkt, int nalLengthSize, int hevcTemporalLayers) {
    if (!pkt || !pkt->data || pkt->size <= 0) return false;
    if (pkt->flags & AV_PKT_FLAG_KEY) return false;
    if (pkt->flags & AV_PKT_FLAG_DISPOSABLE) return true;
    if (nalLengthSize <= 0 || nalLengthSize > 4) return false;
    if (codecId != AV_CODEC_ID_H264 && codecId != AV_CODEC_ID_HEVC) return false;
    if (codecId == AV_CODEC_ID_HEVC && hevcTemporalLayers <= 0) return false;

    const std::span<const uint8_t> data(pkt->data, static_cast<size_t>(pkt->size));
    size_t pos = 0;
    bool sawVcl = false;
    while (pos + static_cast<size_t>(nalLengthSize) <= data.size()) {
        size_t nalSize = 0;
        for (int i = 0; i < nalLengthSize; ++i) {
            nalSize = (nalSize << 8) | data[pos + static_cast<size_t>(i)];
        }
        pos += static_cast<size_t>(nalLengthSize);
        if (nalSize == 0 || nalSize > data.size() - pos) return false;
        const uint8_t hdr = data[pos];
        if (codecId == AV_CODEC_ID_H264) {
            const uint8_t nalRefIdc = (hdr >> 5) & 0x03u;
            const uint8_t nalType = hdr & 0x1Fu;
            if (nalType == 5 || nalType == 7 || nalType == 8 || nalType == 13 || nalType == 15) return false;
            if (nalType >= 1 && nalType <= 5) {
                sawVcl = true;
                if (nalRefIdc != 0) return false;
            }
        } else {
            if (nalSize < 2) return false;
            const uint8_t nalType = (hdr >> 1) & 0x3Fu;
            const int temporalIdPlus1 = static_cast<int>(data[pos + 1] & 0x07u);
            if (nalType == 32 || nalType == 33 || nalType == 34 || (nalType >= 16 && nalType <= 23)) return false;
            if (nalType <= 31) {
                sawVcl = true;
                // ITU-T H.265 Table 7-1 sub-layer non-reference picture types at the
                // highest temporal sub-layer cannot be referenced by any other picture.
                const bool subLayerNonRef =
                    nalType == 0 || nalType == 2 || nalType == 4 || nalType == 6 || nalType == 8;
                if (!subLayerNonRef || temporalIdPlus1 < hevcTemporalLayers) return false;
            }
        }
        pos += nalSize;
    }
    return sawVcl && pos == data.size();
}

// A container time base coarser than the frame grid rounds frame times: in
// WebM (1/1000 s) frame 2 of 30 fps footage is stored as 67 ms, after its true
// start at 66.67 ms, and a target of 66.67 ms would show frame 1. The stored
// time only says the true time is within half a tick, so a time that close
// to the grid of the stream's rate is moved onto it. A time further off the
// grid (a real variable rate) is kept as stored.
double snapToFrameGrid(double ptsSec, double tb, double frameDur) {
    if (tb <= 0.0 || frameDur <= 0.0) return ptsSec;
    const double grid = std::round(ptsSec / frameDur) * frameDur;
    return std::abs(grid - ptsSec) <= tb / 2.0 + kTimestampEpsilonSec ? grid : ptsSec;
}

// Whether a hardware frame is one the interop wraps. Empty when it is,
// else why not.
std::string checkHardwareFrame(const AVFrame* frame) {
    return hw::checkFrame(frame);
}

}  // namespace

MediaFacts probeMedia(const std::string& path) {
    // Facts only; the decoder in use is known once a source decodes.
    MediaInput input(path);
    if (auto error = acquireLocalInput(input)) {
        MediaFacts facts;
        facts.error = "open: " + error->message;
        return facts;
    }
    return openStream(input, nullptr, {}).facts;
}

size_t frameBytes(const DecodedFrame& f) {
    if (!f.frame) return 0;
    if (f.hardware) {
        // The surface allocation, with its row and plane alignment.
        return hw::frameBytes(f.frame);
    }
    // The distinct buffers behind the planes, with their padding.
    size_t bytes = 0;
    for (int i = 0; i < AV_NUM_DATA_POINTERS && f.frame->buf[i]; ++i) {
        bool seen = false;
        for (int j = 0; j < i; ++j) seen = seen || f.frame->buf[j]->buffer == f.frame->buf[i]->buffer;
        if (!seen) bytes += f.frame->buf[i]->size;
    }
    return bytes;
}

DecodedFrame::~DecodedFrame() {
    av_frame_free(&frame);
}

FfmpegDecoder::FfmpegDecoder(MediaInput input, double initialSec, std::optional<DecodeMode> mode,
                             std::shared_ptr<void> mediaLeases, std::function<void()> beforeRead,
                             int softwareThreads, std::shared_ptr<FrameCache> cache, bool image,
                             std::shared_ptr<void> windowDevice)
    : m_mediaLeases(std::move(mediaLeases)),
      m_beforeRead(std::move(beforeRead)),
      m_input(std::move(input)),
      m_cache(cache),
      m_windowDevice(std::move(windowDevice)),
      m_image(image),
      m_mode(mode.value_or(decodeMode())),
      m_failAfterPackets(g_testFailAfterPackets.load()),
      m_failHardwareOnOpen(g_testFailHardwareOnOpen.load()),
      m_stallAfterPackets(g_testStallAfterPackets.load()),
      m_frameLossAfterFrames(g_testFrameLossAfterFrames.load()),
      m_skipNonReference(qEnvironmentVariable("NT_DECODE_SKIP") != QLatin1String("off")),
      m_softwareSeeks(qEnvironmentVariable("NT_SEEK_SOFTWARE") != QLatin1String("off")),
      m_softwareThreads(std::max(0, softwareThreads)),
      m_targetSec(initialSec),
      m_restartSec(initialSec) {
    if (m_image) StillImageSource::prepareImagePlugins();
    beat();
    // native-rules #12: lambda captures raw this and runs on the worker thread (detached after stopWithin grace)
    m_thread = std::thread([this] {
        run();
        std::unique_lock lock(m_doneMutex);
        m_done = true;
        if (m_abandoned) {
            // stopWithin() gave up on this worker and detached it: nothing
            // else owns the decoder now.
            lock.unlock();
            // native-rules #1: ownership passes to the detached worker, not expressed in the type
            // native-rules #2: naked delete this from the detached worker thread
            delete this;
            return;
        }
        m_doneCv.notify_all();
    });
}

FfmpegDecoder::FfmpegDecoder(NoWorkerForTest)
    : m_targetSec(0.0), m_hasWorker(false), m_restartSec(0.0), m_done(true) {
    m_ring.reset(m_requestGen.load());
}

void FfmpegDecoder::publishSkipFloor(long long gen, double floorSec) {
    std::lock_guard lock(m_skipMutex);
    if (m_skipFloorGen != gen) {
        m_skipFloorGen = gen;
        m_skipFloorSec = floorSec;
    } else {
        m_skipFloorSec = std::max(m_skipFloorSec, floorSec);
    }
}

void FfmpegDecoder::publishLanded(std::shared_ptr<DecodedFrame> frame, long long gen) {
    std::shared_ptr<DecodedFrame> retired;
    {
        std::lock_guard lock(m_landedMutex);
        if (gen >= m_landedGen) {
            retired = std::exchange(m_landedFrame, std::move(frame));
            m_landedGen = gen;
        }
    }
}

std::shared_ptr<DecodedFrame> FfmpegDecoder::takeLandedAfter(long long& shownGen) {
    std::lock_guard lock(m_landedMutex);
    if (m_landedGen <= shownGen || !m_landedFrame) {
        return nullptr;
    }
    shownGen = m_landedGen;
    return std::exchange(m_landedFrame, nullptr);
}

void FfmpegDecoder::clearLandedUpTo(long long gen) {
    std::shared_ptr<DecodedFrame> retired;
    {
        std::lock_guard lock(m_landedMutex);
        if (m_landedGen <= gen) {
            retired = std::exchange(m_landedFrame, nullptr);
        }
    }
}

void FfmpegDecoder::beat() {
    m_heartbeatNs = std::chrono::duration_cast<std::chrono::nanoseconds>(
                        std::chrono::steady_clock::now().time_since_epoch())
                        .count();
}

bool FfmpegDecoder::stalled(std::chrono::milliseconds limit) const {
    const long long now = std::chrono::duration_cast<std::chrono::nanoseconds>(
                              std::chrono::steady_clock::now().time_since_epoch())
                              .count();
    if (!m_hardwareActive.load() || m_exact) return false;
    return now - m_heartbeatNs.load() > std::chrono::duration_cast<std::chrono::nanoseconds>(limit).count();
}

bool FfmpegDecoder::stopWithin(std::unique_ptr<FfmpegDecoder> decoder, std::chrono::milliseconds grace) {
    if (!decoder) return true;
    decoder->requestStop();
    std::unique_lock lock(decoder->m_doneMutex);
    if (decoder->m_doneCv.wait_for(lock, grace, [&] { return decoder->m_done; })) {
        lock.unlock();
        decoder.reset();  // the worker has returned: the join is immediate
        return true;
    }
    // The worker is blocked in a call that does not return (a VideoToolbox
    // session). Its queued frames, and their decoder surfaces, go now; the
    // frame in its own call stack stays until the call returns.
    decoder->m_ring.reset(decoder->m_requestGen.load() + 1);
    std::shared_ptr<DecodedFrame> retiredLanded;
    {
        std::lock_guard landedLock(decoder->m_landedMutex);
        retiredLanded = std::exchange(decoder->m_landedFrame, nullptr);
    }
    decoder->m_abandoned = true;
    decoder->m_thread.detach();
    lock.unlock();
    retiredLanded.reset();
    // native-rules #1: unique_ptr released, the detached worker becomes the owner
    (void)decoder.release();  // the worker deletes it if it ever returns
    return false;
}

void FfmpegDecoder::testPush(double ptsSec) {
    auto f = std::make_shared<DecodedFrame>();
    f->ptsSec = ptsSec;
    f->generation = m_requestGen.load();
    m_ring.push(std::move(f));
}

void FfmpegDecoder::notifyWorker() {
    {
        std::lock_guard lock(m_wakeMutex);
        m_wakePending = true;
    }
    m_wake.notify_one();
}

void FfmpegDecoder::reportImportFailure(const std::string& reason, bool hardwareFrameShown) {
    {
        std::lock_guard lock(m_importMutex);
        m_importFailure = reason;
        m_importAfterShown = hardwareFrameShown;
    }
    m_importFailed = true;
    notifyWorker();
}

void FfmpegDecoder::requestStop() {
    if (auto cache = m_cache.lock()) cache->stopInserts(m_insertsStopped);
    m_readStop.request_stop();
    {
        std::lock_guard lock(m_wakeMutex);
        m_wakePending = true;
    }
    m_wake.notify_all();
}

FfmpegDecoder::~FfmpegDecoder() {
    requestStop();
    if (m_thread.joinable()) m_thread.join();
}

int FfmpegDecoder::interruptCallback(void* opaque) {
    return static_cast<FfmpegDecoder*>(opaque)->m_readStop.stop_requested() ? 1 : 0;
}

void FfmpegDecoder::publishFacts(const MediaFacts& facts) {
    std::lock_guard lock(m_factsMutex);
    m_facts = std::make_shared<const MediaFacts>(facts);
}

std::shared_ptr<const MediaFacts> FfmpegDecoder::facts() const {
    std::lock_guard lock(m_factsMutex);
    return m_facts;
}

void FfmpegDecoder::setSoftwareThreads(int threads) {
    m_softwareThreads.store(std::max(0, threads), std::memory_order_relaxed);
}

void FfmpegDecoder::resetForClip(double targetSec) {
    m_shown.reset();
    m_exact = false;
    m_nextFrameSec.reset();
    m_settling = true;
    m_forwardStreak = 0;
    m_sequentialPlayback.store(false, std::memory_order_relaxed);
    m_lastTargetSec = -1e300;
    m_lastMoveDeltaSec = 0.0;
    const long long genBefore = m_requestGen.load(std::memory_order_acquire);
    clearLandedUpTo(genBefore);
    m_shownLandedGen = genBefore;
    (void)frameAt(targetSec);
    if (m_exact) return;
    // Target is not immediately exact: ensure no frame from the previous clip
    // remains displayed or queued, and start seeking to `targetSec`.
    m_shown.reset();
    bool needWake = false;
    {
        std::lock_guard lock(m_requestMutex);
        long long gen = m_requestGen.load(std::memory_order_relaxed);
        // A generation that already seeks to `targetSec` is kept: frameAt()
        // above started it, or the worker adopted it with this target. Any
        // other one is the worker's self-chain to the previous clip's
        // position, whose frames must not show, so a new seek replaces it.
        if (gen == genBefore || m_restartSec.load(std::memory_order_relaxed) != targetSec) {
            m_backwardScrub.store(false, std::memory_order_relaxed);
            m_restartSec.store(targetSec, std::memory_order_release);
            ++gen;
            m_requestGen.store(gen, std::memory_order_release);
            needWake = true;
        }
        // Frames landed by an older generation belong to the previous clip.
        m_shownLandedGen = gen;
    }
    if (needWake) notifyWorker();
}

std::shared_ptr<DecodedFrame> FfmpegDecoder::frameAt(double targetSec, FrameAccess access) {
    m_nextFrameSec.reset();
    m_cachedAccess.store(access == FrameAccess::Cached, std::memory_order_release);
    m_targetSec.store(targetSec, std::memory_order_release);
    const bool hadPrevTarget = m_lastTargetSec > -1e200;
    const double stepDelta = hadPrevTarget ? targetSec - m_lastTargetSec : 0.0;
    const bool targetChanged = !hadPrevTarget || std::abs(stepDelta) > kTimestampEpsilonSec;
    if (hadPrevTarget && std::abs(stepDelta) > kTimestampEpsilonSec) {
        m_lastMoveDeltaSec = stepDelta;
    }
    if (targetSec < m_lastTargetSec - kTimestampEpsilonSec || stepDelta > kSeekJumpSec) {
        m_settling = true;
        m_forwardStreak = 0;
        m_sequentialPlayback.store(false, std::memory_order_relaxed);
    } else if (hadPrevTarget && stepDelta > kTimestampEpsilonSec && stepDelta <= 0.35 && !m_settling) {
        if (++m_forwardStreak >= 3) {
            m_sequentialPlayback.store(true, std::memory_order_relaxed);
        }
    }
    m_lastTargetSec = targetSec;
    // One snapshot: the pick, whether a later frame is queued, end of
    // stream, and the generation they belong to (F1).
    auto snap = m_ring.pick(targetSec);
    const long long gen = m_requestGen.load(std::memory_order_acquire);
    // A paused scrub checks the cache before it seeks (D19): a frame decoded
    // earlier that the cache proves is the D17 pick is shown now, exact, and
    // the decoder is left where it is.
    const bool queueHasPick = snap.front && snap.generation == gen && snap.front->generation == gen &&
                              frameStartsBy(snap.front->ptsSec, targetSec) && (snap.frameAfter || snap.eof);
    if (queueHasPick) {
        m_shownLandedGen = std::max(m_shownLandedGen, gen);
        clearLandedUpTo(gen);
    }
    if (!queueHasPick && access == FrameAccess::Cached) {
        const auto cache = m_cache.lock();
        if (auto cached = cache && leasedInput() ? cache->lookup(m_cacheKey, targetSec) : nullptr) {
            m_shown = std::move(cached);
            m_shownLandedGen = std::max(m_shownLandedGen, gen);
            clearLandedUpTo(gen);
            m_exact = true;
            m_settling = false;
            m_lastQueued = snap.size;
            m_lastNewest = snap.newestPts;
            return m_shown;
        }
        // D17: a superseded seek that finished before the next seek starts still
        // paints, so continuous scrubbing updates the monitor instead of freezing.
        if (auto landed = takeLandedAfter(m_shownLandedGen)) {
            m_shown = std::move(landed);
        }
    }
    const bool queueCurrent = snap.generation == gen;
    m_lastQueued = snap.size;
    m_lastNewest = snap.newestPts;
    // The decoder's position: where the last seek put it, or the frame it
    // has reached past that. Frames still catching up to a seek count as the
    // seek target, so a pending seek is not restarted every frame.
    double position = m_restartSec.load(std::memory_order_acquire);
    {
        // Frames before the skip floor may have been skipped: a target there
        // needs a new run.
        std::lock_guard lock(m_skipMutex);
        if (m_skipFloorGen == gen) position = std::max(position, m_skipFloorSec);
    }
    if (queueCurrent && snap.front) {
        position = std::max(position, snap.front->ptsSec);
    } else if (queueCurrent && m_shown && m_shown->generation == gen) {
        position = std::max(position, m_shown->ptsSec);
    }
    const double newest = queueCurrent ? snap.newestPts : -1e300;
    const bool backward = targetSec < position - kTimestampEpsilonSec;
    const bool farForward = targetSec - std::max(position, newest) > kMaxSequentialGapSec;
    // Let an in-flight seek finish and paint before starting the next seek:
    // restarting on every display tick during a drag starves the decoder on
    // 60 Hz and 120 Hz screens.
    const bool seekInFlight =
        m_hasWorker && access == FrameAccess::Cached && m_settledGen.load(std::memory_order_acquire) < gen;
    long long current = gen;
    bool bumpedGen = false;
    if ((backward || farForward) && !seekInFlight) {
        std::lock_guard lock(m_requestMutex);
        if (m_requestGen.load(std::memory_order_relaxed) == gen) {
            const bool backwardScrub =
                backward && m_lastMoveDeltaSec < -kTimestampEpsilonSec && m_lastMoveDeltaSec >= -kMaxSequentialGapSec;
            m_backwardScrub.store(backwardScrub, std::memory_order_relaxed);
            m_forwardStreak = 0;
            m_sequentialPlayback.store(false, std::memory_order_relaxed);
            m_restartSec.store(targetSec, std::memory_order_release);
            current = gen + 1;
            m_requestGen.store(current, std::memory_order_release);
            bumpedGen = true;
            snap = {};
        } else {
            current = m_requestGen.load(std::memory_order_acquire);
        }
    }
    if (bumpedGen || targetChanged || (!seekInFlight && !queueHasPick)) {
        notifyWorker();
    }
    if (m_testHook) m_testHook();

    const bool pickReady = snap.front && snap.generation == current && snap.front->generation == current &&
                           frameStartsBy(snap.front->ptsSec, targetSec);
    const bool pickExact = pickReady && (snap.frameAfter || snap.eof);
    // While a seek settles, only the exact pick replaces the shown frame.
    if (pickReady && (pickExact || !m_settling || !m_shown)) {
        m_shown = snap.front;  // a superseded seek's frame stays until this lands
    }
    if (pickExact) m_settling = false;
    m_exact = pickExact;
    if (pickExact) { m_nextFrameSec = snap.nextPts; }
    return m_shown;
}

void FfmpegDecoder::run() {
    struct SettleOnExit {
        std::atomic<long long>& requestGen;
        std::atomic<long long>& settledGen;
        ~SettleOnExit() { settledGen.store(requestGen.load(std::memory_order_acquire), std::memory_order_release); }
    } settleOnExit{m_requestGen, m_settledGen};
    if (auto beforeRead = std::exchange(m_beforeRead, {})) {
        beforeRead();
    }
    if (auto error = acquireLocalInput(m_input, m_readStop.get_token())) {
        MediaFacts failed;
        failed.error = "open: " + error->message;
        publishFacts(failed);
        return;
    }
    if (auto* local = std::get_if<LeasedInput>(&m_input)) m_cacheKey = local->lease.cacheKey();
    m_inputReady.store(true);
    g_decodeWorkerQos = cpu::currentThreadQos();
    const AVIOInterruptCB interrupt{&FfmpegDecoder::interruptCallback, this};
    const DecodeMode mode = m_mode;
    Stream s;
    std::string fallback;  // why VideoToolbox is not used, in Auto
    int opens = 0;
    int activeSwThreads = m_softwareThreads.load(std::memory_order_relaxed);
    // One open policy for the first open and every reopen (F4). With
    // VideoToolbox wanted, a setup or codec-open failure fails the clip in
    // Hardware mode and continues in software in Auto, with the reason.
    const auto openWithPolicy = [&](bool wantHardware) -> bool {
        beat();
        m_hardwareActive = false;
        activeSwThreads = m_softwareThreads.load(std::memory_order_relaxed);
        std::string reason;
        bool ok = openDecoder(s, m_input, &interrupt, m_readStop.get_token(), wantHardware, &reason, m_failHardwareOnOpen == opens++,
                              activeSwThreads, m_windowDevice.get());
        const bool streamFine = s.o.facts.opened && s.o.facts.rejection.empty();
        if (wantHardware && streamFine && (!ok || !s.engine.hardware)) {
            if (!ok) reason = s.o.facts.error;  // the codec did not open with VideoToolbox
            if (mode == DecodeMode::Hardware) {
                MediaFacts failed = s.o.facts;
                failed.error = "hardware decode: " + reason;
                failed.fallback = fallback;
                publishFacts(failed);
                return false;
            }
            fallback = reason;
            if (!ok) ok = openDecoder(s, m_input, &interrupt, m_readStop.get_token(), false, nullptr, false, activeSwThreads);
        }
        MediaFacts facts = s.o.facts;
        if (m_image && facts.rejection == "alpha" && leasedInput()) {
            facts.stillSize = StillImageSource::imageSize(*leasedInput(), m_readStop.get_token());
        }
        facts.fallback = fallback;
        if (!ok && facts.error.empty() && facts.rejection.empty()) facts.error = "open failed";
        publishFacts(facts);
        beat();
        m_hardwareActive = ok && s.engine.hardware;
        return ok;
    };
    if (!openWithPolicy(mode != DecodeMode::Software)) {
        return;  // rejected or failed: the pool draws a placeholder
    }
    // Auto with VideoToolbox: a seek decodes to its target in software on
    // every core (about 3x faster than VideoToolbox, which takes one frame at
    // a time), and sustained playback goes back to VideoToolbox at the next
    // keyframe. `parkedEngine` shares `s.o` (one open container).
    bool hybrid = mode == DecodeMode::Auto && s.engine.hardware && m_softwareSeeks;
    CodecEngine parkedEngine;
    bool switching = false;            // the software decoder drains before the switch to VideoToolbox
    int64_t switchKeyTs = 0;           // the keyframe VideoToolbox starts at
    double switchFloorSec = -1e300;    // frames up to here were queued before the switch

    std::unique_ptr<AVPacket, PacketFree> pkt(av_packet_alloc());
    std::unique_ptr<AVPacket, PacketFree> drainHeldPkt(av_packet_alloc());
    std::unique_ptr<AVFrame, FrameFree> frm(av_frame_alloc());
    std::unique_ptr<SwsContext, SwsFree> sws;
    long long workerGen = 0;
    double seekTarget = 0.0;
    bool workerSettled = false;
    bool allowSkip = m_skipNonReference;
    bool backwardScrubRun = false;
    double backwardCacheFloorSec = -1e300;
    // Latest frame decoded in this seek whose PTS starts by seekTarget.
    // Published to frameAt() when the seek lands so a superseded seek still paints.
    std::shared_ptr<DecodedFrame> seekPick;
    double lastCachedPts = -1.0;  // the frame this run cached last
    double anchorSec = -1e300;  // the latest packet start of this run that starts by the target
    // Every frame skipped in this run starts before this floor, so two frames
    // decoded at or after it are neighbours in presentation order.
    double runSkipFloor = -1e300;

    // Early soft-drain state for software seeks: stops FF_THREAD_FRAME from
    // decoding ~12 extra frames past seekTarget once the pick and its true
    // immediate successor are provably already in the codec.
    bool seekDraining = false;
    bool seekDrained = false;
    std::chrono::steady_clock::time_point seekDrainedAt{};
    bool drainHasHeldPkt = false;
    bool dtsValid = true;
    bool sawFirstPacket = false;
    double lastPacketDtsSec = -1e300;
    double dtsMarginSec = 0.0;
    bool sawPastTarget = false;
    double minPastPts = 1e300;
    double drainDtsCeiling = 1e300;
    double drainLastEmittedPts = -1e300;
    double resumeSkipUntilPts = -1e300;

    const auto resetSeekDrainState = [&]() {
        seekDraining = false;
        seekDrained = false;
        if (drainHasHeldPkt) {
            av_packet_unref(drainHeldPkt.get());
            drainHasHeldPkt = false;
        }
        dtsValid = true;
        sawFirstPacket = false;
        lastPacketDtsSec = -1e300;
        dtsMarginSec = 0.0;
        sawPastTarget = false;
        minPastPts = 1e300;
        drainDtsCeiling = 1e300;
        drainLastEmittedPts = -1e300;
        resumeSkipUntilPts = -1e300;
    };

    // Open GOP: whether this run has decoded a frame that starts by the
    // target, and how far before the target the last re-seek went.
    bool runHasPick = false;
    double reseekBackSec = 0.0;

    const auto markSettled = [&]() {
        if (workerSettled) return;
        if (seekPick) publishLanded(std::move(seekPick), workerGen);
        workerSettled = true;
        // Zero-idle self-chaining: if continuous dragging moved the target
        // backward or past the sequential gap while this seek was in flight
        // and the new target is not cached, start the next seek immediately
        // instead of idling until the next vsync.
        if (m_cachedAccess.load(std::memory_order_acquire)) {
            const double latestTarget = m_targetSec.load(std::memory_order_acquire);
            const bool needChain = latestTarget < seekTarget - kTimestampEpsilonSec ||
                                   latestTarget - seekTarget > kMaxSequentialGapSec;
            const auto cache = m_cache.lock();
            if (needChain && (!cache || !cache->contains(m_cacheKey, latestTarget))) {
                std::lock_guard lock(m_requestMutex);
                if (m_requestGen.load(std::memory_order_relaxed) == workerGen) {
                    const bool back = latestTarget < seekTarget - kTimestampEpsilonSec &&
                                      seekTarget - latestTarget <= kMaxSequentialGapSec;
                    m_backwardScrub.store(back, std::memory_order_relaxed);
                    m_restartSec.store(latestTarget, std::memory_order_release);
                    m_requestGen.store(workerGen + 1, std::memory_order_release);
                    // Leave m_settledGen < workerGen + 1 so frameAt() keeps
                    // seekInFlight true for the newly chained seek.
                    return;
                }
            }
        }
        m_settledGen.store(workerGen, std::memory_order_release);
    };

    // Reopens the input to decode from its first packet: the recovery when a
    // seek fails, or when frames after a seek carry no timestamps (F3, F4).
    // `hardware` keeps or drops VideoToolbox.
    const auto reopen = [&](bool hardware) -> bool {
        ++m_reopenCount;
        parkedEngine = CodecEngine{};
        const bool ok = openWithPolicy(hardware);
        hybrid = hybrid && ok && s.engine.hardware;
        return ok;
    };
    bool pendingPacket = false;  // `pkt` holds a packet the decoder refused with EAGAIN
    // Seeks to the random access point at or before `sec`; on a failed seek,
    // reopens to decode from the first packet. False when that fails too.
    const auto seekTo = [&](double sec) -> bool {
        AVStream* st = s.o.stream;
        const int64_t ts =
            s.start + av_rescale_q(std::llround(std::max(0.0, sec) * AV_TIME_BASE), AV_TIME_BASE_Q, st->time_base);
        if (av_seek_frame(s.o.fmt.get(), st->index, ts, AVSEEK_FLAG_BACKWARD) >= 0) {
            avcodec_flush_buffers(s.engine.ctx.get());
            s.draining = false;
            s.eof = false;
            s.fromStart = false;
            s.lastPts.reset();
            return true;
        }
        return reopen(s.engine.hardware);
    };
    // Resumes forward decoding after an early seek soft-drain. On paused jumps
    // that landed within kMaxSequentialGapSec forward (where frameAt did not
    // bump m_requestGen), seeks directly to `target` instead of re-decoding the
    // previous GOP from its keyframe. On intra/zero-reorder streams with a held
    // keyframe and small steps, resumes with zero seek overhead.
    const auto resumeFromSeekDrain = [&](double resumeGoal, long long activeGen, bool allowDirectJump) -> bool {
        seekDrained = false;
        const int reorderDelay = std::max({0, s.engine.ctx->has_b_frames, s.o.stream->codecpar->video_delay});
        const bool heldFastKey = drainHasHeldPkt && (drainHeldPkt->flags & AV_PKT_FLAG_KEY) && reorderDelay == 0;
        const bool directSeekJump =
            allowDirectJump && m_cachedAccess.load(std::memory_order_acquire) &&
            !m_sequentialPlayback.load(std::memory_order_relaxed) &&
            (resumeGoal - seekTarget > kSeekJumpSec ||
             (heldFastKey && resumeGoal - drainLastEmittedPts > 2.0 * s.frameDur));
        if (directSeekJump) {
            seekTarget = resumeGoal;
            workerSettled = false;
            seekPick.reset();
            resetSeekDrainState();
            backwardScrubRun = false;
            backwardCacheFloorSec = -1e300;
            allowSkip = m_skipNonReference;
            lastCachedPts = -1.0;
            anchorSec = -1e300;
            runSkipFloor = -1e300;
            runHasPick = false;
            reseekBackSec = 0.0;
            if (!seekTo(resumeGoal)) return false;
            m_ring.reset(activeGen);
            beat();
            return true;
        }
        if (heldFastKey) {
            avcodec_flush_buffers(s.engine.ctx.get());
            s.draining = false;
            s.eof = false;
            av_packet_move_ref(pkt.get(), drainHeldPkt.get());
            drainHasHeldPkt = false;
            pendingPacket = true;
            resumeSkipUntilPts = drainLastEmittedPts;
            allowSkip = false;
            backwardScrubRun = false;
            backwardCacheFloorSec = -1e300;
            return true;
        }
        if (drainHasHeldPkt) {
            av_packet_unref(drainHeldPkt.get());
            drainHasHeldPkt = false;
        }
        const double resumeTarget = drainLastEmittedPts > -1e200 ? drainLastEmittedPts : seekTarget;
        if (!seekTo(resumeTarget)) return false;
        resumeSkipUntilPts = drainLastEmittedPts;
        runHasPick = false;
        reseekBackSec = 0.0;
        allowSkip = m_skipNonReference;
        backwardScrubRun = false;
        backwardCacheFloorSec = -1e300;
        anchorSec = -1e300;
        runSkipFloor = -1e300;
        return true;
    };
    // Sends a packet; the test seam fails one send after N packets.
    int packetsSent = 0;
    int failAfter = m_failAfterPackets;
    int stallAfter = m_stallAfterPackets;
    const int lossAfter = m_frameLossAfterFrames;
    int hwFramesSeen = 0;
    const auto sendPacket = [&](AVPacket* packet) -> int {
        if (s.engine.hardware && stallAfter >= 0 && stallAfter-- == 0) testStall();
        if (failAfter >= 0 && packetsSent++ >= failAfter) {
            failAfter = -1;
            return AVERROR_INVALIDDATA;
        }
        return avcodec_send_packet(s.engine.ctx.get(), packet);
    };
    // VideoToolbox failed before its first frame: Auto continues in software
    // from the same position (D15), Hardware fails the clip.
    const auto hardwareFailed = [&](const std::string& reason, long long gen) -> bool {
        hybrid = false;
        parkedEngine = CodecEngine{};
        if (mode == DecodeMode::Hardware) {
            MediaFacts failed = s.o.facts;
            failed.error = "hardware decode: " + reason;
            publishFacts(failed);
            return false;
        }
        fallback = reason;
        if (!reopen(false)) return false;
        m_ring.reset(gen);
        return true;
    };

    // The watchdog's progress marks (beat): an open, a seek, a decoded frame,
    // and an idle wait with a full queue. Packets read or accepted are not
    // progress: a VideoToolbox session can accept every packet and return no
    // frame (seen on open-GOP HEVC under fast seeking), reach the end of the
    // stream and sit there with the target never decoded. A worker blocked in
    // a call makes no progress either.
    while (!m_readStop.stop_requested()) {
        const long long gen = m_requestGen.load(std::memory_order_acquire);
        const double target = m_targetSec.load(std::memory_order_acquire);
        if (m_importFailed.exchange(false)) {
            std::string reason;
            bool afterShown = false;
            {
                std::lock_guard lock(m_importMutex);
                reason = "GPU import: " + m_importFailure;
                afterShown = m_importAfterShown;
            }
            if ((s.engine.hardware || hybrid) && mode == DecodeMode::Auto && !afterShown) {
                hybrid = false;
                parkedEngine = CodecEngine{};
                switching = false;
                resetSeekDrainState();
                fallback = reason;
                if (!reopen(false)) return;
                m_ring.reset(gen);
                workerGen = 0;  // seek the software decoder to the target
                continue;
            }
            MediaFacts failed = s.o.facts;
            failed.error = "hardware decode: " + reason;
            failed.fallback = fallback;
            publishFacts(failed);
            return;  // the pool shows a placeholder with the reason
        }
        if (gen != workerGen) {
            seekTarget = target;
            {
                // The target can have moved since frameAt() started this
                // generation. frameAt() measures a backward move from
                // m_restartSec, so it follows the seek that runs. Without
                // this, the next frameAt() at `seekTarget` sees a backward
                // move from the older target and seeks to it a second time.
                std::lock_guard lock(m_requestMutex);
                if (m_requestGen.load(std::memory_order_relaxed) == gen) {
                    m_restartSec.store(seekTarget, std::memory_order_release);
                }
            }
            workerSettled = false;
            seekPick.reset();
            resetSeekDrainState();
            backwardScrubRun = m_backwardScrub.load(std::memory_order_relaxed);
            backwardCacheFloorSec = -1e300;
            if (const auto cache = m_cache.lock(); cache && backwardScrubRun) {
                // Only decode without skipping for the window behind seekTarget that fits
                // in FrameCache (75% of budget), so 4K backward drags do not decode and
                // immediately evict doomed frames at the start of a long GOP.
                const size_t estBytes = std::max<size_t>(
                    1u, static_cast<size_t>(std::max(1, s.o.facts.width)) *
                            static_cast<size_t>(std::max(1, s.o.facts.height)) * 3u / 2u);
                const size_t usableBudget = cache->budgetBytes() * 3u / 4u;
                const double maxFramesInCache = std::max(4.0, static_cast<double>(usableBudget / estBytes));
                backwardCacheFloorSec = seekTarget - maxFramesInCache * s.frameDur;
            }
            allowSkip = m_skipNonReference;
            lastCachedPts = -1.0;  // a seek breaks the run: no successor link across it
            anchorSec = -1e300;
            runSkipFloor = -1e300;
            if (pendingPacket) {  // a packet from before the seek
                av_packet_unref(pkt.get());
                pendingPacket = false;
            }
            // From the first packet, a target within the sequential gap
            // decodes through: no seek, which also serves streams with no
            // seek index (a raw Annex-B file).
            switching = false;
            switchFloorSec = -1e300;
            if (hybrid && s.engine.hardware) {
                const int wantedSw = m_softwareThreads.load(std::memory_order_relaxed);
                if (!parkedEngine.ctx &&
                    !openCodecEngine(parkedEngine, s.o, false, nullptr, false, nullptr, wantedSw)) {
                    hybrid = false;  // VideoToolbox serves seeks as before
                    parkedEngine = CodecEngine{};
                } else {
                    if (parkedEngine.ctx && wantedSw != activeSwThreads) {
                        CodecEngine resized;
                        if (openCodecEngine(resized, s.o, false, nullptr, false, nullptr, wantedSw)) {
                            parkedEngine = std::move(resized);
                        }
                    }
                    activeSwThreads = wantedSw;
                    std::swap(s.engine, parkedEngine);
                    m_hardwareActive = false;
                    ++m_engineSwitches;
                }
            }
            const bool decodeThrough = s.fromStart && !s.lastPts && target <= kMaxSequentialGapSec;
            if (!s.engine.hardware && !decodeThrough) {
                const int wantedSw = m_softwareThreads.load(std::memory_order_relaxed);
                if (wantedSw != activeSwThreads) {
                    CodecEngine resized;
                    if (openCodecEngine(resized, s.o, false, nullptr, false, nullptr, wantedSw)) {
                        s.engine = std::move(resized);
                        activeSwThreads = wantedSw;
                    }
                }
            }
            runHasPick = false;
            reseekBackSec = 0.0;
            if (!decodeThrough && !seekTo(target)) {
                return;  // the failure is in the facts: the pool shows a placeholder
            }
            m_ring.reset(gen);
            workerGen = gen;
            ++m_seekCount;
            beat();
        }
        // While a seek is still settling, keep decoding toward seekTarget even
        // if m_targetSec moves behind it; otherwise wantsMoreFrames() could go
        // idle and never mark workerGen settled.
        const double decodeGoal = workerSettled ? target : seekTarget;
        const double newestQueued = m_ring.newestPts();
        if (seekDraining && workerSettled && !wantsMoreFrames(m_ring.size(), newestQueued, decodeGoal)) {
            seekDraining = false;
            seekDrained = true;
            seekDrainedAt = std::chrono::steady_clock::now();
        }
        if (seekDrained) {
            const bool forwardAdvance = target > seekTarget + kTimestampEpsilonSec;
            const bool backwardMove = target < seekTarget - kTimestampEpsilonSec;
            // Match frameAt()'s farForward boundary (`target - max(position, newest)`)
            // so a step in (1.0, 1.0 + frameDur] never deadlocks between seekDrained and frameAt().
            const bool farAhead = target - std::max(seekTarget, newestQueued) > kMaxSequentialGapSec;
            const bool wantMore = !backwardMove && !farAhead &&
                                  wantsMoreFrames(m_ring.size(), newestQueued, target);
            constexpr auto kDrainIdleResumeDelay = std::chrono::milliseconds(50);
            const auto now = std::chrono::steady_clock::now();
            const bool idleExpired = now - seekDrainedAt >= kDrainIdleResumeDelay;
            if (wantMore && (forwardAdvance || idleExpired)) {
                if (!resumeFromSeekDrain(target, gen, forwardAdvance)) return;
                continue;
            }
            beat();
            auto waitFor = std::chrono::milliseconds(10);
            if (wantMore && !idleExpired) {
                const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(
                    kDrainIdleResumeDelay - (now - seekDrainedAt));
                waitFor = std::clamp(rem, std::chrono::milliseconds(1), std::chrono::milliseconds(50));
            }
            std::unique_lock lock(m_wakeMutex);
            m_wake.wait_for(lock, waitFor, [&] {
                return m_wakePending || m_readStop.stop_requested() ||
                       m_importFailed.load(std::memory_order_relaxed) ||
                       m_requestGen.load(std::memory_order_acquire) != workerGen;
            });
            m_wakePending = false;
            continue;
        }
        const bool farAheadSettled =
            workerSettled && m_ring.size() > 0 && target - std::max(seekTarget, newestQueued) > kMaxSequentialGapSec;
        if (s.eof || farAheadSettled || (!seekDraining && !wantsMoreFrames(m_ring.size(), newestQueued, decodeGoal))) {
            // A full queue is idle, not stalled. The end of the stream is no
            // progress: with a target still pending there, frames were lost.
            if (!s.eof) beat();
            std::unique_lock lock(m_wakeMutex);
            m_wake.wait_for(lock, std::chrono::milliseconds(10), [&] {
                return m_wakePending || m_readStop.stop_requested() ||
                       m_importFailed.load(std::memory_order_relaxed) ||
                       m_requestGen.load(std::memory_order_acquire) != workerGen;
            });
            m_wakePending = false;
            continue;
        }

        // Send and receive errors take one path (F3). EAGAIN from send keeps
        // the packet for after the next receive; EOF is the end, not an
        // error. Any other error before VideoToolbox's first frame falls back
        // (Auto) or fails the clip (Hardware); later, it fails the clip with
        // the reason, so the report never says "ok" over a frozen picture.
        const auto decodeError = [&](int code, const char* where) -> bool {
            const std::string reason = std::string(where) + ": " + avError(code);
            if (s.engine.hardware && !s.engine.gotFrame) {
                if (!hardwareFailed(std::string(hw::apiName()) + " decode " + reason, gen)) return false;
                pendingPacket = false;
                av_packet_unref(pkt.get());
                resetSeekDrainState();
                workerGen = 0;  // seek the software decoder to the target
                return true;
            }
            MediaFacts failed = s.o.facts;
            failed.error = "decode failed" + (s.lastPts ? " after " + std::to_string(*s.lastPts) + " s" : std::string()) +
                           " (" + reason + ")";
            failed.fallback = fallback;
            publishFacts(failed);
            return false;
        };

        // The software decoder has drained up to the keyframe: VideoToolbox
        // continues from it. On a failed seek, software decodes on.
        const auto finishSwitch = [&]() {
            switching = false;
            if (!parkedEngine.ctx) {
                hybrid = false;
                return;
            }
            std::swap(s.engine, parkedEngine);
            if (av_seek_frame(s.o.fmt.get(), s.o.stream->index, switchKeyTs, AVSEEK_FLAG_BACKWARD) >= 0) {
                avcodec_flush_buffers(s.engine.ctx.get());
                s.draining = false;
                s.eof = false;
                s.fromStart = false;
                s.lastPts.reset();
                switchFloorSec = m_ring.newestPts();
                m_hardwareActive = true;
                ++m_engineSwitches;
                return;
            }
            std::swap(s.engine, parkedEngine);
            hybrid = false;
            parkedEngine = CodecEngine{};
            const double keySec = static_cast<double>(switchKeyTs - s.start) * s.tb;
            if (!seekTo(keySec)) requestStop();
            switchFloorSec = m_ring.newestPts();
        };

        int rc = avcodec_receive_frame(s.engine.ctx.get(), frm.get());
        if (switching && (rc == AVERROR_EOF || (rc == AVERROR(EAGAIN) && s.draining))) {
            finishSwitch();
            continue;
        }
        if (seekDraining && (rc == AVERROR_EOF || rc == AVERROR(EAGAIN))) {
            seekDraining = false;
            if (workerSettled) {
                seekDrained = true;
                seekDrainedAt = std::chrono::steady_clock::now();
            } else if (!runHasPick && !s.fromStart && reseekBackSec < seekTarget) {
                resetSeekDrainState();
                reseekBackSec = reseekBackSec <= 0.0 ? 1.0 : 2.0 * reseekBackSec;
                if (!seekTo(seekTarget - reseekBackSec)) return;
                lastCachedPts = -1.0;
                anchorSec = -1e300;
                runSkipFloor = -1e300;
                seekPick.reset();
                m_ring.reset(gen);
                ++m_seekCount;
                beat();
            } else {
                dtsValid = false;
                if (!resumeFromSeekDrain(seekTarget, gen, false)) return;
            }
            continue;
        }
        if (rc == AVERROR(EAGAIN)) {
            if (s.draining) {
                s.eof = true;
                m_ring.setEof(gen);
                markSettled();
                continue;
            }
            if (!pendingPacket) {
                rc = av_read_frame(s.o.fmt.get(), pkt.get());
                if (rc == AVERROR_EOF) {
                    const int drain = avcodec_send_packet(s.engine.ctx.get(), nullptr);
                    if (drain < 0 && drain != AVERROR_EOF && !decodeError(drain, "drain")) return;
                    s.draining = true;
                    continue;
                }
                if (rc < 0) {
                    if (m_readStop.stop_requested()) return;  // the interrupt callback ended the read
                    if (!decodeError(rc, "read")) return;
                    continue;
                }
                if (pkt->stream_index != s.o.stream->index) {
                    av_packet_unref(pkt.get());
                    continue;
                }
                // Sustained forward playback after a software seek: at a keyframe,
                // drain the software decoder and switch to VideoToolbox.
                if (hybrid && !s.engine.hardware && workerSettled && (pkt->flags & AV_PKT_FLAG_KEY) &&
                    pkt->pts != AV_NOPTS_VALUE && m_sequentialPlayback.load(std::memory_order_relaxed) &&
                    m_targetSec.load(std::memory_order_relaxed) - seekTarget > kSeekJumpSec) {
                    switchKeyTs = pkt->pts;
                    av_packet_unref(pkt.get());
                    switching = true;
                    const int drain = avcodec_send_packet(s.engine.ctx.get(), nullptr);
                    if (drain < 0 && drain != AVERROR_EOF) {
                        finishSwitch();
                    } else {
                        s.draining = true;
                    }
                    continue;
                }
                // Early soft-drain on software seeks: once a packet's monotonic DTS
                // exceeds the smallest already-sent PTS past seekTarget (plus any
                // unshifted reorder margin), every frame up to that successor is
                // already in s.engine.ctx. Drain now instead of feeding ~12 extra
                // frames through FF_THREAD_FRAME's pipeline.
                if (!s.engine.hardware && !workerSettled && !s.fromStart && dtsValid) {
                    if (pkt->pts == AV_NOPTS_VALUE || pkt->dts == AV_NOPTS_VALUE) {
                        dtsValid = false;
                    } else {
                        const double psec = static_cast<double>(pkt->pts - s.start) * s.tb;
                        const double dsec = static_cast<double>(pkt->dts - s.start) * s.tb;
                        if (dsec < lastPacketDtsSec - kTimestampEpsilonSec || psec < dsec - kTimestampEpsilonSec) {
                            dtsValid = false;
                        } else {
                            if (!sawFirstPacket) {
                                sawFirstPacket = true;
                                const int reorderDelay =
                                    std::max({0, s.engine.ctx->has_b_frames, s.o.stream->codecpar->video_delay});
                                if (reorderDelay > 0 && (psec - dsec) < reorderDelay * s.frameDur * 0.5) {
                                    dtsMarginSec = reorderDelay * s.frameDur;
                                } else {
                                    dtsMarginSec = 0.0;
                                }
                            }
                            lastPacketDtsSec = dsec;
                            if (sawPastTarget && dsec > minPastPts + dtsMarginSec + s.tb + kTimestampEpsilonSec) {
                                av_packet_move_ref(drainHeldPkt.get(), pkt.get());
                                drainHasHeldPkt = true;
                                drainDtsCeiling = dsec;
                                const int drain = avcodec_send_packet(s.engine.ctx.get(), nullptr);
                                if (drain < 0 && drain != AVERROR_EOF && !decodeError(drain, "drain")) return;
                                seekDraining = true;
                                continue;
                            }
                            if (psec > seekTarget + kTimestampEpsilonSec) {
                                sawPastTarget = true;
                                minPastPts = std::min(minPastPts, psec);
                            }
                        }
                    }
                }
                pendingPacket = true;
                // Catching up to a target after a seek, a non-reference frame
                // is skipped only when it provably cannot be the D17 pick: a
                // packet read earlier in this run starts later than it and by
                // the anchor goal. Reference status says nothing about display,
                // so a frame before a long presentation gap decodes (review F2).
                // The anchor becomes the run's skip floor: a target below it
                // restarts the decoder.
                bool skip = false;
                if (pkt->pts != AV_NOPTS_VALUE) {
                    const double packetSec = static_cast<double>(pkt->pts - s.start) * s.tb;
                    const double anchorGoal =
                        backwardScrubRun
                            ? backwardCacheFloorSec
                            : (resumeSkipUntilPts > -1e200 ? std::min(decodeGoal, resumeSkipUntilPts) : decodeGoal);
                    skip = allowSkip && packetSec < anchorSec - kTimestampEpsilonSec;
                    if (skip) {
                        publishSkipFloor(gen, anchorSec);
                        runSkipFloor = std::max(runSkipFloor, anchorSec);
                    }
                    if (frameStartsBy(packetSec, anchorGoal)) anchorSec = std::max(anchorSec, packetSec);
                }
                if (!s.engine.hardware && skip &&
                    isProvablyNonReferencePacket(s.o.stream->codecpar->codec_id, pkt.get(), s.nalLengthSize,
                                                 s.hevcTemporalLayers)) {
                    av_packet_unref(pkt.get());
                    pendingPacket = false;
                    continue;
                }
                s.engine.ctx->skip_frame = skip ? AVDISCARD_NONREF : AVDISCARD_DEFAULT;
            }
            rc = sendPacket(pkt.get());
            if (rc == AVERROR(EAGAIN)) continue;  // receive first, then send it again
            av_packet_unref(pkt.get());
            pendingPacket = false;
            if (rc < 0 && rc != AVERROR_EOF && !decodeError(rc, "send")) return;
            continue;
        }
        if (rc == AVERROR_EOF) {
            s.eof = true;
            m_ring.setEof(gen);
            markSettled();
            continue;
        }
        if (rc < 0) {
            if (!decodeError(rc, "receive")) return;
            continue;
        }
        if (s.engine.hardware && lossAfter >= 0 && hwFramesSeen++ >= lossAfter) {
            av_frame_unref(frm.get());  // test seam: the session loses its output
            continue;
        }
        beat();
#if NT_HW_VAAPI
        if (frm->format == hw::pixelFormat()) {
            // On this thread, before the render thread maps it (hw::syncFrame).
            const int synced = hw::syncFrame(frm.get());
            if (synced < 0) {
                av_frame_unref(frm.get());
                if (!decodeError(synced, "VAAPI sync")) return;
                continue;
            }
        }
#endif
        if (s.engine.hardware && !s.engine.gotFrame) {
            const std::string bad = checkHardwareFrame(frm.get());
            if (!bad.empty()) {
                av_frame_unref(frm.get());
                if (!hardwareFailed(bad, gen)) return;
                resetSeekDrainState();
                workerGen = 0;
                continue;
            }
        }
        s.engine.gotFrame = true;

        // Presentation time: the frame's timestamp, else one frame after the
        // last placed frame, else 0 at the start of the stream. A frame with
        // no timestamp right after a seek has no known place: decode from
        // the start instead (F4).
        const int64_t raw = frm->best_effort_timestamp != AV_NOPTS_VALUE ? frm->best_effort_timestamp : frm->pts;
        double ptsSec = 0.0;
        if (raw != AV_NOPTS_VALUE) {
            ptsSec = snapToFrameGrid(static_cast<double>(raw - s.start) * s.tb, s.tb, s.frameDur);
        } else if (s.lastPts) {
            ptsSec = *s.lastPts + s.frameDur;
        } else if (s.fromStart) {
            ptsSec = 0.0;
        } else {
            av_frame_unref(frm.get());
            if (pendingPacket) {
                av_packet_unref(pkt.get());
                pendingPacket = false;
            }
            resetSeekDrainState();
            if (!reopen(s.engine.hardware)) return;
            seekPick.reset();
            m_ring.reset(gen);
            continue;
        }
        // Open GOP: a seek can land on a random access point whose leading
        // frames (presented before it, decoded after it) reference the GOP
        // before it. Those frames are dropped, so the first frame out starts
        // after the target and the pick never comes. Seek further back,
        // doubling the distance, instead of restarting at the same place.
        const bool resumingDrain = resumeSkipUntilPts > -1e200;
        const double wanted = resumingDrain ? resumeSkipUntilPts : decodeGoal;
        if (frameStartsBy(ptsSec, wanted)) {
            runHasPick = true;
        } else if (!runHasPick && !s.fromStart && reseekBackSec < wanted) {
            av_frame_unref(frm.get());
            if (pendingPacket) {
                av_packet_unref(pkt.get());
                pendingPacket = false;
            }
            const double savedResumeSkip = resumeSkipUntilPts;
            resetSeekDrainState();
            reseekBackSec = reseekBackSec <= 0.0 ? 1.0 : 2.0 * reseekBackSec;
            if (!seekTo(wanted - reseekBackSec)) return;
            anchorSec = -1e300;
            runSkipFloor = -1e300;
            if (resumingDrain) {
                resumeSkipUntilPts = savedResumeSkip;
            } else {
                lastCachedPts = -1.0;
                seekPick.reset();
                m_ring.reset(gen);
                ++m_seekCount;
            }
            beat();
            continue;
        }
        if (ptsSec <= switchFloorSec + kTimestampEpsilonSec) {
            av_frame_unref(frm.get());  // queued already by the software decoder
            continue;
        }
        if (resumingDrain) {
            if (ptsSec <= resumeSkipUntilPts + kTimestampEpsilonSec) {
                s.lastPts = ptsSec;
                av_frame_unref(frm.get());  // already queued/cached before early drain
                continue;
            }
            resumeSkipUntilPts = -1e300;
        }
        if (seekDraining && ptsSec >= drainDtsCeiling - kTimestampEpsilonSec) {
            // Past the held trigger packet's DTS: an unsent packet could still
            // belong before this frame, so do not queue or link it.
            av_frame_unref(frm.get());
            continue;
        }
        s.lastPts = ptsSec;

        // Intermediate catch-up frames strictly before both runSkipFloor and
        // seekTarget can neither become the D17 pick nor enter FrameCache:
        // drop before wrapping, cloning, sws_scale, or ring push.
        if (!workerSettled && ptsSec < runSkipFloor - kTimestampEpsilonSec &&
            ptsSec < seekTarget - kTimestampEpsilonSec) {
            av_frame_unref(frm.get());
            continue;
        }

        auto out = std::make_shared<DecodedFrame>();
        out->generation = gen;
        out->ptsSec = ptsSec;
        out->width = frm->width;
        out->height = frm->height;
        const auto fmt = static_cast<AVPixelFormat>(frm->format);
        const AVColorSpace cs =
            frm->colorspace != AVCOL_SPC_UNSPECIFIED ? frm->colorspace : s.o.stream->codecpar->color_space;
        const auto trc = frm->color_trc != AVCOL_TRC_UNSPECIFIED
            ? frm->color_trc : s.o.stream->codecpar->color_trc;
        const auto primaries = frm->color_primaries != AVCOL_PRI_UNSPECIFIED
            ? frm->color_primaries : s.o.stream->codecpar->color_primaries;
        const char* transfer = av_color_transfer_name(trc);
        out->transfer = trc != AVCOL_TRC_UNSPECIFIED && transfer ? transfer : "unknown";
        const bool full = frm->color_range == AVCOL_RANGE_JPEG || fmt == AV_PIX_FMT_YUVJ420P;
        const int cwRot = nt::video::cwRotationDeg(s.o.facts.rotationDeg);
        if (nt::video::isHdrTransfer(trc) && static_cast<int>(fmt) != hw::pixelFormat()) {
            // Tone-map 10-bit HLG (ARIB STD-B67) or PQ (ST.2084) HDR frames to 8-bit BT.709 SDR RGBA.
            auto sdr = nt::video::toneMapHdrToRgb0(*frm, sws, cs, trc, primaries, full);
            av_frame_unref(frm.get());
            if (!sdr) continue;
            if (cwRot != 0) {
                sdr = nt::video::rotateAvFrame(*sdr, cwRot);
                if (!sdr) continue;
            }
            out->width = sdr->width;
            out->height = sdr->height;
            out->layout = PlaneLayout::Rgba;
            out->transfer = "bt709";
            out->frame = sdr.release();
        } else if (static_cast<int>(fmt) == hw::pixelFormat()) {
            // Zero copy: the frame keeps its CVPixelBuffer; the render thread
            // wraps its planes as Metal textures.
            out->layout = PlaneLayout::Nv12;
            out->hardware = true;
            out->matrix = matrixFor(cs, frm->height);
            out->range = full ? YuvRange::Full : YuvRange::Limited;
            out->frame = av_frame_alloc();
            if (!out->frame) {
                av_frame_unref(frm.get());
                continue;
            }
            av_frame_move_ref(out->frame, frm.get());
        } else if (cwRot == 0 && (fmt == AV_PIX_FMT_YUV420P || fmt == AV_PIX_FMT_YUVJ420P || fmt == AV_PIX_FMT_NV12)) {
            out->layout = fmt == AV_PIX_FMT_NV12 ? PlaneLayout::Nv12 : PlaneLayout::I420;
            out->matrix = matrixFor(cs, frm->height);
            out->range = full ? YuvRange::Full : YuvRange::Limited;
            out->frame = av_frame_alloc();
            if (!out->frame) {
                av_frame_unref(frm.get());
                continue;
            }
            av_frame_move_ref(out->frame, frm.get());
        } else if (cwRot != 0 && (fmt == AV_PIX_FMT_YUV420P || fmt == AV_PIX_FMT_YUVJ420P)) {
            auto rotated = nt::video::rotateAvFrame(*frm, cwRot);
            av_frame_unref(frm.get());
            if (!rotated) continue;
            out->width = rotated->width;
            out->height = rotated->height;
            out->layout = PlaneLayout::I420;
            out->matrix = matrixFor(cs, rotated->height);
            out->range = full ? YuvRange::Full : YuvRange::Limited;
            out->frame = rotated.release();
        } else if (const AVPixFmtDescriptor* desc = av_pix_fmt_desc_get(fmt);
                   desc && ((desc->flags & AV_PIX_FMT_FLAG_RGB) ||
                            (s.o.stream->codecpar->codec_id == AV_CODEC_ID_MJPEG &&
                             (desc->log2_chroma_w == 0 && desc->log2_chroma_h == 0)))) {
            // Full-chroma JPEG stills must not lose colour detail through
            // the video fallback's I420 subsampling before keying and scaling.
            sws.reset(sws_getCachedContext(sws.release(), frm->width, frm->height, fmt, frm->width, frm->height,
                                           AV_PIX_FMT_RGB0, SWS_POINT, nullptr, nullptr, nullptr));
            if (!sws) {
                av_frame_unref(frm.get());
                continue;
            }
            if (!(desc->flags & AV_PIX_FMT_FLAG_RGB)) {
                const int sourceSpace = matrixFor(cs, frm->height) == YuvMatrix::Bt709 ? SWS_CS_ITU709 : SWS_CS_ITU601;
                sws_setColorspaceDetails(sws.get(), sws_getCoefficients(sourceSpace), full ? 1 : 0,
                                         sws_getCoefficients(sourceSpace), 1, 0, 1 << 16, 1 << 16);
            }
            std::unique_ptr<AVFrame, FrameFree> conv(av_frame_alloc());
            if (!conv) {
                av_frame_unref(frm.get());
                continue;
            }
            conv->format = AV_PIX_FMT_RGB0;
            conv->width = frm->width;
            conv->height = frm->height;
            if (av_frame_get_buffer(conv.get(), 32) < 0) {
                av_frame_unref(frm.get());
                continue;
            }
            sws_scale(sws.get(), frm->data, frm->linesize, 0, frm->height, conv->data, conv->linesize);
            for (int y = 0; y < conv->height; ++y) {  // RGB0 leaves the 4th byte undefined: make it opaque
                uint8_t* row = conv->data[0] + static_cast<ptrdiff_t>(y) * conv->linesize[0];
                for (int x = 0; x < conv->width; ++x) row[x * 4 + 3] = 255;
            }
            av_frame_unref(frm.get());
            if (cwRot != 0) {
                auto rotated = nt::video::rotateAvFrame(*conv, cwRot);
                if (!rotated) continue;
                out->width = rotated->width;
                out->height = rotated->height;
                out->layout = PlaneLayout::Rgba;
                out->frame = rotated.release();
            } else {
                out->layout = PlaneLayout::Rgba;
                out->frame = conv.release();
            }
        } else {
            // Any other YUV format (4:2:2, 4:4:4, 10-bit SDR, NV12 with rotation): convert to I420
            // on this worker. The conversion is configured explicitly (F5):
            // the input is read with its own tags, or the D10 default for an
            // untagged stream, and the output is written as BT.709 limited
            // range, which is what the planes are labelled.
            sws.reset(sws_getCachedContext(sws.release(), frm->width, frm->height, fmt, frm->width, frm->height,
                                           AV_PIX_FMT_YUV420P, SWS_BILINEAR, nullptr, nullptr, nullptr));
            if (!sws) {
                av_frame_unref(frm.get());
                continue;
            }
            const int srcSpace = matrixFor(cs, frm->height) == YuvMatrix::Bt709 ? SWS_CS_ITU709 : SWS_CS_ITU601;
            sws_setColorspaceDetails(sws.get(), sws_getCoefficients(srcSpace), full ? 1 : 0,
                                     sws_getCoefficients(SWS_CS_ITU709), 0, 0, 1 << 16, 1 << 16);
            std::unique_ptr<AVFrame, FrameFree> conv(av_frame_alloc());
            if (!conv) {
                av_frame_unref(frm.get());
                continue;
            }
            conv->format = AV_PIX_FMT_YUV420P;
            conv->width = frm->width;
            conv->height = frm->height;
            if (av_frame_get_buffer(conv.get(), 32) < 0) {
                av_frame_unref(frm.get());
                continue;
            }
            sws_scale(sws.get(), frm->data, frm->linesize, 0, frm->height, conv->data, conv->linesize);
            av_frame_unref(frm.get());
            if (cwRot != 0) {
                auto rotated = nt::video::rotateAvFrame(*conv, cwRot);
                if (!rotated) continue;
                out->width = rotated->width;
                out->height = rotated->height;
                out->layout = PlaneLayout::I420;
                out->matrix = YuvMatrix::Bt709;
                out->range = YuvRange::Limited;
                out->frame = rotated.release();
            } else {
                out->layout = PlaneLayout::I420;
                out->matrix = YuvMatrix::Bt709;
                out->range = YuvRange::Limited;
                out->frame = conv.release();
            }
        }
        const double pts = out->ptsSec;
        const bool shouldCache = pts >= runSkipFloor - kTimestampEpsilonSec &&
                                 pts >= backwardCacheFloorSec - kTimestampEpsilonSec;
        std::shared_ptr<DecodedFrame> cached;
        if (shouldCache && !m_cacheKey.empty() && !m_cache.expired()) {
            cached = out;
#if NT_HW_VAAPI || NT_HW_D3D11VA
            if (out->hardware) {
                // Cache independent storage: system memory for VAAPI, GPU
                // textures for D3D11. A failed copy leaves playback unaffected.
                cached.reset();
                if (hw::CacheFrame copy = hw::cacheCopy(out->frame)) {
                    cached = std::make_shared<DecodedFrame>();
                    cached->frame = copy.release();  // DecodedFrame frees it
                    cached->ptsSec = out->ptsSec;
                    cached->generation = out->generation;
                    cached->layout = PlaneLayout::Nv12;
                    cached->matrix = out->matrix;
                    cached->range = out->range;
                    cached->transfer = out->transfer;
                    cached->width = out->width;
                    cached->height = out->height;
                    cached->hardware = cached->frame->format == hw::pixelFormat();
                }
            }
#endif
        }
        const bool beforeSeekTarget = frameStartsBy(pts, seekTarget);
        if (!workerSettled && beforeSeekTarget) {
            seekPick = out;
        }
        const size_t bytes = cached ? frameBytes(*cached) : 0;
        if (m_ring.push(std::move(out))) {
            drainLastEmittedPts = std::max(drainLastEmittedPts, pts);
            m_ring.prune(decodeGoal);  // keep only the newest frame behind the target
            // The scrub cache keeps frames after they leave the queue (D19);
            // only frames at or after runSkipFloor (and within the backward
            // cache window) can form a provable successor interval without
            // thrashing usable entries.
            if (auto cache = m_cache.lock(); cached && cache) {
                const bool contiguous = lastCachedPts >= 0.0 && lastCachedPts >= runSkipFloor - kTimestampEpsilonSec;
                cache->insert(m_cacheKey, pts, std::move(cached), bytes, contiguous ? lastCachedPts : -1.0,
                              &m_insertsStopped);
                lastCachedPts = pts;
            } else {
                lastCachedPts = -1.0;  // the next frame has no cached predecessor
            }
            if (!workerSettled && !beforeSeekTarget) {
                markSettled();
            }
        }
    }
}

FfmpegSource::FfmpegSource(MediaInput input, double initialSec, QSize nominalSize,
                           std::optional<DecodeMode> mode, std::shared_ptr<void> mediaLeases,
                           std::function<void()> beforeRead, int softwareThreads, std::shared_ptr<FrameCache> cache, bool image,
                             std::shared_ptr<void> windowDevice)
    : m_decoder(std::make_unique<FfmpegDecoder>(std::move(input), initialSec, mode, std::move(mediaLeases),
                                                std::move(beforeRead), softwareThreads, std::move(cache), image,
                                                std::move(windowDevice))),
      m_nominalSize(nominalSize) {}

FfmpegSource::~FfmpegSource() {
    // The displayed hardware frame may still be sampled by a command buffer
    // in flight: it goes to the retire queue, not straight to release (D11).
    if (m_retire && m_frameRef) m_retire->retire(std::move(m_frameRef), m_lastUseFrame);
}

void FfmpegSource::resetForClip(double targetSec, QSize nominalSize) {
    m_nominalSize = nominalSize;
    m_uploaded = nullptr;
    m_uploadedRef.reset();
    m_wrapped = nullptr;
    m_wrappedRef.reset();
    if (m_decoder) m_decoder->resetForClip(targetSec);
}

void FfmpegSource::setSoftwareThreads(int threads) {
    if (m_decoder) m_decoder->setSoftwareThreads(threads);
}

std::unique_ptr<FfmpegDecoder> FfmpegSource::takeDecoder() {
    if (m_decoder) m_decoder->requestStop();
    m_uploaded = nullptr;
    m_uploadedRef.reset();
    m_wrapped = nullptr;
    m_wrappedRef.reset();
    return std::move(m_decoder);
}

QSize FfmpegSource::frameSize() const {
    return m_texSize.isValid() ? m_texSize : m_nominalSize;
}

bool FfmpegSource::ensureTextures(QRhi* rhi, const DecodedFrame& f) {
    const QSize size(f.width, f.height);
    if (m_planes[0] && size == m_texSize && f.layout == m_layout) {
        return true;
    }
    const QSize chroma((f.width + 1) / 2, (f.height + 1) / 2);
    for (auto& p : m_planes) p.reset();
    switch (f.layout) {
    case PlaneLayout::Rgba:
        m_planes[0].reset(rhi->newTexture(QRhiTexture::RGBA8, size));
        break;
    case PlaneLayout::I420:
        m_planes[0].reset(rhi->newTexture(QRhiTexture::R8, size));
        m_planes[1].reset(rhi->newTexture(QRhiTexture::R8, chroma));
        m_planes[2].reset(rhi->newTexture(QRhiTexture::R8, chroma));
        break;
    case PlaneLayout::Nv12:
        m_planes[0].reset(rhi->newTexture(QRhiTexture::R8, size));
        m_planes[1].reset(rhi->newTexture(QRhiTexture::RG8, chroma));
        break;
    }
    for (auto& p : m_planes) {
        if (p && !p->create()) return false;
    }
    m_texSize = size;
    m_layout = f.layout;
    m_uploaded = nullptr;
    return true;
}

LayerFrame FfmpegSource::hardwareFrame(const FrameContext& ctx, const std::shared_ptr<DecodedFrame>& shown) {
    // An import failure is part of the source's state: the decoder falls
    // back to software or fails the clip, so the picture is not silently
    // missing (F2).
    const auto importFailed = [&](const std::string& reason) {
        if (!m_importReported) {
            m_decoder->reportImportFailure(reason, m_importOk);
            m_importReported = true;
        }
        return LayerFrame{};
    };
    if (!ctx.interop) return importFailed(std::string("no GPU import for ") + hw::apiName() + " frames");
    if (shown.get() != m_wrapped) {
        std::string error;
        std::shared_ptr<hw::FrameRef> ref = hw::wrapFrame(*ctx.interop, shown->frame, &error);
        if (!ref) {
            if (m_frameRef && ctx.retire) ctx.retire->retire(std::move(m_frameRef), m_lastUseFrame);
            else m_frameRef.reset();
            m_wrapped = nullptr;
            m_wrappedRef.reset();
            return importFailed(error);
        }
        m_importOk = true;
        // The replaced frame waits in the retire queue until no command
        // buffer that sampled it is in flight.
        if (m_frameRef && ctx.retire) ctx.retire->retire(std::move(m_frameRef), m_lastUseFrame);
        m_frameRef = ref;
        m_wrapped = shown.get();
        m_wrappedRef = shown;
    }
    auto* ref = static_cast<hw::FrameRef*>(m_frameRef.get());
    m_lastUseFrame = ctx.frameNumber;
    ref->markUsed(ctx.frameNumber);
    LayerFrame out;
    out.format = LayerFrame::Format::Nv12;
    out.planes = {ref->plane(0), ref->plane(1), nullptr};
    out.size = ref->size();
    out.hardware = true;
    return out;
}

LayerFrame FfmpegSource::frameAt(const FrameContext& ctx, double sourceTimeMs) {
    if (!m_decoder) return {};
    m_retire = ctx.retire;
    const std::shared_ptr<DecodedFrame> shown = m_decoder->frameAt(sourceTimeMs / 1000.0);
    if (!shown || !shown->frame) {
        return {};
    }
    LayerFrame out;
    if (shown->hardware) {
        out = hardwareFrame(ctx, shown);
        if (out.format == LayerFrame::Format::None) return {};
    } else {
        if (!ensureTextures(ctx.rhi, *shown)) return {};
        if (shown.get() != m_uploaded) {
            const AVFrame* fr = shown->frame;
            const int planes = shown->layout == PlaneLayout::I420 ? 3 : (shown->layout == PlaneLayout::Nv12 ? 2 : 1);
            // Repeated layers can replace m_uploadedRef again before this batch is
            // submitted. Keep every queued frame alive through the retire queue.
            if (ctx.retire) { ctx.retire->retire(shown, ctx.frameNumber); }
            for (int i = 0; i < planes; ++i) {
                const int rows = i == 0 ? fr->height : (fr->height + 1) / 2;
                const int cols = i == 0 ? fr->width : (fr->width + 1) / 2;
                const auto* data = reinterpret_cast<const char*>(fr->data[i]);
                const qsizetype bytes = qsizetype(fr->linesize[i]) * rows;
                // A caller without a retire queue needs an owning byte copy.
                QRhiTextureSubresourceUploadDescription desc(ctx.retire
                    ? QByteArray::fromRawData(data, bytes) : QByteArray(data, bytes));
                desc.setDataStride(static_cast<quint32>(fr->linesize[i]));
                desc.setSourceSize(QSize(cols, rows));
                ctx.updates->uploadTexture(m_planes[static_cast<size_t>(i)].get(), QRhiTextureUploadEntry(0, 0, desc));
            }
            m_uploaded = shown.get();
            m_uploadedRef = shown;
            out.cpuCopies = planes;
        }
        out.format = shown->layout == PlaneLayout::I420   ? LayerFrame::Format::I420
                     : shown->layout == PlaneLayout::Nv12 ? LayerFrame::Format::Nv12
                                                          : LayerFrame::Format::Rgba8Premultiplied;
        out.planes = {m_planes[0].get(), m_planes[1].get(), m_planes[2].get()};
        out.size = m_texSize;
    }
    out.colorMatrix = yuvToRgbMatrix(shown->matrix, shown->range);
    out.transfer = shown->transfer;
    out.ptsSec = shown->ptsSec;
    if (const auto facts = m_decoder->facts()) {
        out.frameRate = facts->frameRate;
        out.constantRate = facts->constantRate;
        out.durationSec = facts->durationSec;
    }
    out.exact = m_decoder->exact();
    return out;
}

}  // namespace nt
