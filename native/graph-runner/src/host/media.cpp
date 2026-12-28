#include "host/media.h"
#include "host/image.h"
#include "host/media_job.h"
#include "host/paths.h"
#include "host/platform_fs.h"
#include "host/sandbox_av_tracks.h"
#include "host/unique_fd.h"
#include "kernel/async_jobs.h"
#include "kernel/job_inputs.h"
#include "kernel/json.h"
#include "nodetool/jobs/admission.h"
#include "nodetool/jobs/resource_control.h"
#include "nodetool/jobs/session_stop.h"
#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cmath>
#include <cstring>
#include <deque>
#include <filesystem>
#include <limits>
#include <map>
#include <random>
#include <tuple>
#include <utility>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavfilter/avfilter.h>
#include <libavfilter/buffersink.h>
#include <libavfilter/buffersrc.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/display.h>
#include <libavutil/opt.h>
#include <libavutil/pixdesc.h>
#include <libavutil/samplefmt.h>
#include <libswscale/swscale.h>
}

using nodetool::jobs::JobCost;
using nodetool::jobs::JobOutcome;
using nodetool::jobs::JobPayload;
using nodetool::jobs::Reservation;
using nodetool::jobs::ResourceControl;
using nodetool::jobs::ResourceLease;
using nodetool::jobs::ResourceOperationContext;
using nodetool::jobs::SessionStopBridge;
using nodetool::jobs::checkedMul;

namespace gr::host {
namespace {
constexpr double kMaxSeekSec = 86400.0 * 365.0;
constexpr double kMaxBatchSec = 3600.0;

int64_t secondsToPts(double sec, AVRational tb) {
  const double tbSec = av_q2d(tb);
  if (!std::isfinite(sec) || sec < 0.0 || !std::isfinite(tbSec) || tbSec <= 0.0)
    throw std::runtime_error("RangeError: native media seek time out of range");
  const double scaled = sec / tbSec;
  // 2^62 leaves headroom for start_time addition and pts subtraction without signed overflow.
  constexpr double kMaxPts = 4611686018427387904.0;
  if (!std::isfinite(scaled) || scaled < 0.0 || scaled > kMaxPts)
    throw std::runtime_error("RangeError: native media seek time out of range");
  return static_cast<int64_t>(std::llround(scaled));
}

int64_t checkedAddI64(int64_t a, int64_t b) {
  if ((b > 0 && a > std::numeric_limits<int64_t>::max() - b) ||
      (b < 0 && a < std::numeric_limits<int64_t>::min() - b)) {
    throw std::runtime_error("RangeError: native media timestamp overflow");
  }
  return a + b;
}

int64_t checkedSubI64(int64_t a, int64_t b) {
  if ((b < 0 && a > std::numeric_limits<int64_t>::max() + b) ||
      (b > 0 && a < std::numeric_limits<int64_t>::min() + b)) {
    throw std::runtime_error("RangeError: native media timestamp overflow");
  }
  return a - b;
}

std::string normalizeFormatHint(const std::string &raw) {
  if (raw.empty())
    return {};
  std::string lower = raw;
  std::transform(lower.begin(), lower.end(), lower.begin(),
                 [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (!lower.empty() && lower[0] == '.')
    lower.erase(0, 1);
  if (lower == "m4v")
    return "mp4";
  if (lower == "m4a")
    return "ipod";
  if (lower == "aac")
    return "adts";
  if (lower == "mkv")
    return "matroska";
  static const std::set<std::string> allowed = {
      "mp4", "ipod", "adts", "mov", "webm", "matroska",
      "wav", "mp3",  "ogg",  "opus", "flac", "h264"};
  if (!allowed.contains(lower))
    throw std::runtime_error("native media format is not granted: " + raw);
  return lower;
}

// Guest handle ids are converted to int only after this check. NaN, infinite
// and out-of-range values are undefined behavior in the cast. The "RangeError: "
// prefix is the convention of the sqlite host.
int intArg(js::Engine &e, const js::Value &v) {
  const double d = e.toNumber(v);
  if (!(d >= INT_MIN && d <= INT_MAX) || d != std::floor(d))
    throw std::runtime_error("RangeError: native media: expected an integer id");
  return int(d);
}
// Validates numeric type, finiteness, integral value, and [minVal, maxVal]
// range before narrowing JSON numbers to int (ASTRA-R4-GR-6).
int jsonIntRange(const Json &v, const char *name, int minVal,
                 int maxVal = INT_MAX) {
  if (!v.is_number()) {
    throw std::runtime_error(std::string("RangeError: native media ") + name +
                             " must be an integer");
  }
  const double d = v.get<double>();
  if (!std::isfinite(d) || d < static_cast<double>(minVal) ||
      d > static_cast<double>(maxVal) || d != std::floor(d)) {
    throw std::runtime_error(std::string("RangeError: native media ") + name +
                             " out of range");
  }
  return static_cast<int>(d);
}
// Exact relative timestamp preserved in a source stream's original time base so
// keyframe-aligned copy start boundaries never lose precision through
// AV_TIME_BASE_Q rounding (ASTRA-R4-GR-3).
// Thread affinity: plain value type.
struct ExactPts {
  int64_t pts = 0;
  AVRational timeBase {1, 1};
};
std::optional<ExactPts> parseExactPtsFromJson(const Json &obj) {
  if (!obj.contains("seekPts") || obj["seekPts"].is_null())
    return std::nullopt;
  if (!obj["seekPts"].is_number()) {
    throw std::runtime_error(
        "RangeError: native media seekPts must be a non-negative integer");
  }
  const double rawPts = obj["seekPts"].get<double>();
  constexpr double kMaxSafe = 9007199254740991.0;
  if (!std::isfinite(rawPts) || rawPts < 0.0 || rawPts > kMaxSafe ||
      rawPts != std::floor(rawPts)) {
    throw std::runtime_error("RangeError: native media seekPts out of range");
  }
  const int tbNum = jsonIntRange(obj.at("seekTimeBaseNum"), "seekTimeBaseNum", 1);
  const int tbDen = jsonIntRange(obj.at("seekTimeBaseDen"), "seekTimeBaseDen", 1);
  return ExactPts{static_cast<int64_t>(rawPts), AVRational{tbNum, tbDen}};
}
void check(int code) {
  if (code >= 0)
    return;
  char error[AV_ERROR_MAX_STRING_SIZE];
  av_strerror(code, error, sizeof(error));
  throw std::runtime_error(std::string("native media: ") + error);
}
// Validate before libav initializes filters: some filters open their own files.
void filterPolicy(const std::string &chain) {
  // Every filter of the linked libavfilter that works on its streams in
  // memory. Left out: filters that read or write files or load models,
  // fonts or plugins (movie, sendcmd, lut3d, drawtext, ladspa, ...), stats
  // writers (psnr, ssim, loudnorm), hardware and OS device filters, wall-clock
  // waits (realtime, cue) and the buffer and sink endpoints the host adds.
  static const std::set<std::string> allowed = {
      "a3dscope", "aap", "abench", "abitscope", "acompressor", "acontrast", "acopy",
      "acrossfade", "acrossover", "acrusher", "addroi", "adeclick", "adeclip",
      "adecorrelate", "adelay", "adenorm", "aderivative", "adrawgraph", "adrc",
      "adynamicequalizer", "adynamicsmooth", "aecho", "aemphasis", "aeval", "aevalsrc",
      "aexciter", "afade", "afdelaysrc", "afftdn", "afftfilt", "afir", "afireqsrc",
      "afirsrc", "aformat", "afreqshift", "afwtdn", "agate", "agraphmonitor",
      "ahistogram", "aiir", "aintegral", "ainterleave", "alatency", "alimiter",
      "allpass", "allrgb", "allyuv", "aloop", "alphaextract", "alphamerge", "amerge",
      "amix", "amplify", "amultiply", "anequalizer", "anlmdn", "anlmf", "anlms",
      "anoisesrc", "anull", "anullsrc", "apad", "aperms", "aphasemeter", "aphaser",
      "aphaseshift", "apsnr", "apsyclip", "apulsator", "aresample", "areverse",
      "arls", "asdr", "asegment", "aselect", "asetnsamples", "asetpts", "asetrate",
      "asettb", "ashowinfo", "asidedata", "asisdr", "asoftclip", "aspectralstats",
      "asplit", "astats", "astreamselect", "asubboost", "asubcut", "asupercut",
      "asuperpass", "asuperstop", "atadenoise", "atempo", "atilt", "atrim", "avectorscope",
      "avgblur", "avsynctest", "axcorrelate", "backgroundkey", "bandpass", "bandreject",
      "bass", "bbox", "bench", "bilateral", "biquad", "bitplanenoise", "blackdetect",
      "blackframe", "blend", "blockdetect", "blurdetect", "bm3d", "boxblur", "bwdif",
      "cas", "ccrepack", "channelmap", "channelsplit", "chorus", "chromahold",
      "chromakey", "chromanr", "chromashift", "ciescope", "codecview", "color",
      "colorbalance", "colorchannelmixer", "colorchart", "colorcontrast", "colorcorrect",
      "colordetect", "colorhold", "colorize", "colorkey", "colorlevels", "colormap",
      "colormatrix", "colorspace", "colorspectrum", "colortemperature", "compand",
      "compensationdelay", "concat", "convolution", "convolve", "copy", "corr",
      "crop", "cropdetect", "crossfeed", "crystalizer", "datascope", "dblur",
      "dcshift", "dctdnoiz", "deband", "deblock", "decimate", "deconvolve", "dedot",
      "deesser", "deflate", "deflicker", "dejudder", "delogo", "deshake", "despill", "detelecine",
      "dialoguenhance", "dilation", "displace", "doubleweave", "drawbox", "drawgraph",
      "drawgrid", "drmeter", "dynaudnorm", "earwax", "ebur128", "edgedetect",
      "elbg", "entropy", "epx", "eq", "equalizer", "erosion", "estdif", "exposure",
      "extractplanes", "extrastereo", "fade", "feedback", "fftdnoiz", "fftfilt",
      "field", "fieldmatch", "fieldorder", "fillborders", "flanger", "floodfill",
      "format", "fps", "framepack", "framerate", "framestep", "freezedetect",
      "freezeframes", "fspp", "gblur", "geq", "gradfun", "gradients", "graphmonitor",
      "grayworld", "greyedge", "guided", "haas", "haldclut", "haldclutsrc", "hdcd",
      "headphone", "hflip", "highpass", "highshelf", "hilbert", "histeq", "histogram",
      "hqdn3d", "hqx", "hstack", "hsvhold", "hsvkey", "hue", "huesaturation",
      "hwdownload", "hwmap", "hwupload", "hysteresis", "identity", "idet", "il",
      "inflate", "interlace", "interleave", "join", "kerndeint", "kirsch", "lagfun",
      "latency", "lenscorrection", "limitdiff", "limiter", "loop", "lowpass",
      "lowshelf", "lumakey", "lut", "lut2", "lutrgb", "lutyuv", "mandelbrot",
      "maskedclamp", "maskedmax", "maskedmerge", "maskedmin", "maskedthreshold",
      "maskfun", "mcdeint", "mcompand", "median", "mergeplanes", "mestimate",
      "midequalizer", "minterpolate", "mix", "monochrome", "morpho", "mpdecimate",
      "mptestsrc", "msad", "multiply", "negate", "nlmeans", "noformat", "noise",
      "normalize", "null", "nullsrc", "oscilloscope", "overlay", "owdenoise",
      "pad", "pal100bars", "pal75bars", "palettegen", "pan", "perlin", "perms",
      "perspective", "phase", "photosensitivity", "pixdesctest", "pixelize", "pixscope",
      "pp7", "premultiply", "premultiply_dynamic", "prewitt", "pseudocolor", "pullup",
      "qp", "random", "readeia608", "readvitc", "remap", "removegrain", "repeatfields",
      "replaygain", "reverse", "rgbashift", "rgbtestsrc", "roberts", "rotate",
      "sab", "scale", "scale2ref", "scdet", "scharr", "scroll", "segment", "select",
      "separatefields", "setdar", "setfield", "setparams", "setpts", "setrange",
      "setsar", "settb", "shear", "showcwt", "showfreqs", "showinfo", "showpalette",
      "showspatial", "showspectrum", "showspectrumpic", "showvolume", "showwaves",
      "showwavespic", "shuffleframes", "shufflepixels", "shuffleplanes", "sidechaincompress",
      "sidechaingate", "sidedata", "sierpinski", "signalstats", "silencedetect",
      "silenceremove", "sinc", "sine", "siti", "smartblur", "smptebars", "smptehdbars",
      "sobel", "spectrumsynth", "speechnorm", "split", "spp", "stereo3d", "stereotools",
      "stereowiden", "streamselect", "super2xsai", "superequalizer", "surround",
      "swaprect", "swapuv", "tblend", "telecine", "testsrc", "testsrc2", "thistogram",
      "threshold", "thumbnail", "tile", "tiltandshift", "tiltshelf", "tinterlace",
      "tlut2", "tmedian", "tmidequalizer", "tmix", "tonemap", "tpad", "transpose",
      "treble", "tremolo", "trim", "unpremultiply", "unsharp", "untile", "uspp",
      "v360", "vaguedenoiser", "varblur", "vectorscope", "vflip", "vfrdet", "vibrance",
      "vibrato", "vif", "vignette", "virtualbass", "volume", "volumedetect", "vstack",
      "w3fdif", "waveform", "weave", "xbr", "xcorrelate", "xfade", "xmedian",
      "xstack", "yadif", "yaepblur", "yuvtestsrc", "zoneplate", "zoompan",};
  if (chain.size() > 65536)
    throw std::runtime_error("native media filter size quota exceeded");
  bool start = true, quote = false, escape = false;
  for (size_t i = 0; i < chain.size(); ++i) {
    char c = chain[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (c == '\\') {
      escape = true;
      continue;
    }
    if (c == '\'') {
      quote = !quote;
      continue;
    }
    if (quote)
      continue;
    if (c == ',' || c == ';') {
      start = true;
      continue;
    }
    if (!start || std::isspace(static_cast<unsigned char>(c)))
      continue;
    if (c == '[') {
      auto end = chain.find(']', i);
      if (end == std::string::npos)
        throw std::runtime_error("native media invalid filter label");
      i = end;
      continue;
    }
    size_t end = i;
    while (end < chain.size() &&
           (std::isalnum(static_cast<unsigned char>(chain[end])) ||
            chain[end] == '_'))
      ++end;
    if (!allowed.contains(chain.substr(i, end - i)))
      throw std::runtime_error("native media filter is not granted: " +
                               chain.substr(i, end - i));
    start = false;
    i = end - 1;
  }
}
// RAII owner for an AVDictionary (native/AGENTS.md rules 1 and 6).
// Thread affinity: the thread running the current media operation.
struct Dictionary {
  AVDictionary *value = nullptr;
  Dictionary() = default;
  ~Dictionary() { av_dict_free(&value); }
  Dictionary(const Dictionary &) = delete;
  Dictionary &operator=(const Dictionary &) = delete;
  Dictionary(Dictionary &&other) noexcept
      : value(std::exchange(other.value, nullptr)) {}
  Dictionary &operator=(Dictionary &&other) noexcept {
    if (this != &other) {
      av_dict_free(&value);
      value = std::exchange(other.value, nullptr);
    }
    return *this;
  }
};
struct FrameDelete {
  void operator()(AVFrame *f) const { av_frame_free(&f); }
};
using Frame = std::unique_ptr<AVFrame, FrameDelete>;
Frame frame() {
  Frame f(av_frame_alloc());
  if (!f)
    throw std::bad_alloc();
  return f;
}
struct PacketDelete {
  void operator()(AVPacket *p) const { av_packet_free(&p); }
};
using Packet = std::unique_ptr<AVPacket, PacketDelete>;
Packet newPacket() {
  Packet p(av_packet_alloc());
  if (!p)
    throw std::bad_alloc();
  return p;
}
// Unrefs a borrowed AVPacket on scope exit so early continues/exceptions never
// retain packet buffers.
// Thread affinity: the thread running the current media operation (stack-scoped).
struct PacketUnref {
  AVPacket *packet = nullptr;
  explicit PacketUnref(AVPacket *p) : packet(p) {}
  ~PacketUnref() {
    if (packet)
      av_packet_unref(packet);
  }
  PacketUnref(const PacketUnref &) = delete;
  PacketUnref &operator=(const PacketUnref &) = delete;
  PacketUnref(PacketUnref &&) = delete;
  PacketUnref &operator=(PacketUnref &&) = delete;
};
struct CodecDelete {
  void operator()(AVCodecContext *c) const { avcodec_free_context(&c); }
};
using Codec = std::unique_ptr<AVCodecContext, CodecDelete>;
Codec codecFor(const AVCodec *c) {
  Codec codec(avcodec_alloc_context3(c));
  if (!codec)
    throw std::bad_alloc();
  return codec;
}
struct InputFormatDelete {
  void operator()(AVFormatContext *f) const { avformat_close_input(&f); }
};
using InputFormat = std::unique_ptr<AVFormatContext, InputFormatDelete>;
struct OutputFormatDelete {
  void operator()(AVFormatContext *f) const {
    if (f->pb)
      avio_closep(&f->pb);
    avformat_free_context(f);
  }
};
using OutputFormat = std::unique_ptr<AVFormatContext, OutputFormatDelete>;
struct SwsDelete {
  void operator()(SwsContext *s) const { sws_freeContext(s); }
};
using Sws = std::unique_ptr<SwsContext, SwsDelete>;
// avformat_alloc_output_context2 leaves null on failure.
OutputFormat outputFormat(const char *format, const std::string &path) {
  AVFormatContext *raw = nullptr;
  const int result =
      avformat_alloc_output_context2(&raw, nullptr, format, path.c_str());
  OutputFormat owned(raw);
  check(result);
  return owned;
}
constexpr size_t kMaxFrameMetadataEntries = 256;
constexpr size_t kMaxFrameMetadataBytes = 32 * 1024;
void extractFrameMetadata(const AVFrame *f,
                          std::vector<std::pair<std::string, std::string>> &out) {
  if (!f || !f->metadata)
    return;
  size_t totalBytes = 0;
  for (const auto &[k, v] : out)
    totalBytes += k.size() + v.size();
  const AVDictionaryEntry *entry = nullptr;
#if LIBAVUTIL_VERSION_INT >= AV_VERSION_INT(57, 28, 100)
  while ((entry = av_dict_iterate(f->metadata, entry)) != nullptr) {
#else
  while ((entry = av_dict_get(f->metadata, "", entry, AV_DICT_IGNORE_SUFFIX)) !=
         nullptr) {
#endif
    if (!entry->key || !entry->value)
      continue;
    const size_t entryBytes =
        std::strlen(entry->key) + std::strlen(entry->value);
    auto it = std::find_if(out.begin(), out.end(), [&](const auto &kv) {
      return kv.first == entry->key;
    });
    if (it != out.end()) {
      const size_t nextTotal = totalBytes - it->second.size() +
                               std::strlen(entry->value);
      if (nextTotal > kMaxFrameMetadataBytes)
        continue;
      totalBytes = nextTotal;
      it->second = entry->value;
    } else {
      if (out.size() >= kMaxFrameMetadataEntries ||
          totalBytes + entryBytes > kMaxFrameMetadataBytes)
        break;
      out.emplace_back(entry->key, entry->value);
      totalBytes += entryBytes;
    }
  }
}
AVSampleFormat pickAudioSampleFormat(const AVCodec *codec) {
  std::vector<AVSampleFormat> supported;
#if LIBAVCODEC_VERSION_INT >= AV_VERSION_INT(61, 13, 100)
  const void *list = nullptr;
  int count = 0;
  if (avcodec_get_supported_config(nullptr, codec,
                                   AV_CODEC_CONFIG_SAMPLE_FORMAT, 0, &list,
                                   &count) >= 0 &&
      list != nullptr && count > 0) {
    const auto *fmts = static_cast<const AVSampleFormat *>(list);
    for (int i = 0; i < count && fmts[i] != AV_SAMPLE_FMT_NONE; ++i)
      supported.push_back(fmts[i]);
  }
#else
  if (codec && codec->sample_fmts) {
    for (const AVSampleFormat *p = codec->sample_fmts;
         *p != AV_SAMPLE_FMT_NONE; ++p)
      supported.push_back(*p);
  }
#endif
  if (supported.empty())
    return AV_SAMPLE_FMT_FLTP;
  for (AVSampleFormat preferred :
       {AV_SAMPLE_FMT_FLTP, AV_SAMPLE_FMT_FLT, AV_SAMPLE_FMT_S16,
        AV_SAMPLE_FMT_S16P, AV_SAMPLE_FMT_S32}) {
    if (std::find(supported.begin(), supported.end(), preferred) !=
        supported.end())
      return preferred;
  }
  return supported.front();
}
// RAII owner for an AVChannelLayout (native/AGENTS.md rules 1 and 6).
// Thread affinity: caller-owned value type.
struct ChannelLayout {
  AVChannelLayout value {};
  ChannelLayout() = default;
  ~ChannelLayout() { av_channel_layout_uninit(&value); }
  ChannelLayout(const ChannelLayout &) = delete;
  ChannelLayout &operator=(const ChannelLayout &) = delete;
  ChannelLayout(ChannelLayout &&other) noexcept : value(other.value) {
    other.value = AVChannelLayout{};
  }
  ChannelLayout &operator=(ChannelLayout &&other) noexcept {
    if (this != &other) {
      av_channel_layout_uninit(&value);
      value = other.value;
      other.value = AVChannelLayout{};
    }
    return *this;
  }
};
std::string describeChannelLayoutSafe(const AVChannelLayout &layout) {
  char buf[128] = {};
  if (av_channel_layout_describe(&layout, buf, sizeof(buf)) < 0 ||
      buf[0] == '\0') {
    throw std::runtime_error("native media invalid channel layout");
  }
  std::string out(buf);
  for (char c : out) {
    if (c == ',' || c == ';' || c == '[' || c == ']' || c == '\'' ||
        c == '\\' || c == '=' || c == ':') {
      throw std::runtime_error("native media invalid channel layout: " + out);
    }
  }
  return out;
}
// Resolves the output channel layout for audio filtering and encoder
// initialization, preserving the selected stream's actual speaker layout and
// applying layout conversion only when the chosen codec's supported layouts
// require it (ASTRA-R4-GR-5).
std::string resolveAudioChannelLayout(const AVCodec *codec, int channels,
                                      const std::string &requestedLayout) {
  ChannelLayout desired;
  if (!requestedLayout.empty()) {
    if (av_channel_layout_from_string(&desired.value,
                                      requestedLayout.c_str()) < 0 ||
        desired.value.nb_channels < 1 || desired.value.nb_channels > 8) {
      throw std::runtime_error(
          "RangeError: native media invalid channelLayout: " + requestedLayout);
    }
    if (desired.value.order == AV_CHANNEL_ORDER_UNSPEC) {
      const int n = desired.value.nb_channels;
      av_channel_layout_uninit(&desired.value);
      av_channel_layout_default(&desired.value, n);
    }
  } else {
    av_channel_layout_default(&desired.value, channels);
  }
  std::vector<const AVChannelLayout *> supported;
#if LIBAVCODEC_VERSION_INT >= AV_VERSION_INT(61, 13, 100)
  const void *list = nullptr;
  int count = 0;
  if (avcodec_get_supported_config(nullptr, codec,
                                   AV_CODEC_CONFIG_CHANNEL_LAYOUT, 0, &list,
                                   &count) >= 0 &&
      list != nullptr && count > 0) {
    const auto *layouts = static_cast<const AVChannelLayout *>(list);
    for (int i = 0; i < count && layouts[i].nb_channels > 0; ++i)
      supported.push_back(&layouts[i]);
  }
#else
  if (codec && codec->ch_layouts) {
    for (const AVChannelLayout *p = codec->ch_layouts; p->nb_channels > 0; ++p)
      supported.push_back(p);
  }
#endif
  if (supported.empty())
    return describeChannelLayoutSafe(desired.value);
  for (const AVChannelLayout *cand : supported) {
    if (av_channel_layout_compare(&desired.value, cand) == 0)
      return describeChannelLayoutSafe(desired.value);
  }
  const AVChannelLayout *best = nullptr;
  for (const AVChannelLayout *cand : supported) {
    if (cand->nb_channels == desired.value.nb_channels) {
      best = cand;
      break;
    }
  }
  if (!best) {
    for (const AVChannelLayout *cand : supported) {
      if (cand->nb_channels <= desired.value.nb_channels &&
          (!best || cand->nb_channels > best->nb_channels)) {
        best = cand;
      }
    }
  }
  if (!best)
    best = supported.front();
  return describeChannelLayoutSafe(*best);
}
struct GraphDelete {
  void operator()(AVFilterGraph *g) const { avfilter_graph_free(&g); }
};
using Graph = std::unique_ptr<AVFilterGraph, GraphDelete>;
Graph filterGraph() {
  Graph g(avfilter_graph_alloc());
  if (!g)
    throw std::bad_alloc();
  g->nb_threads = 1;
  return g;
}
struct InOutDelete {
  void operator()(AVFilterInOut *i) const { avfilter_inout_free(&i); }
};
using InOut = std::unique_ptr<AVFilterInOut, InOutDelete>;
InOut inOut(const std::string &name, AVFilterContext *context) {
  InOut io(avfilter_inout_alloc());
  if (!io)
    throw std::bad_alloc();
  io->name = av_strdup(name.c_str());
  io->filter_ctx = context;
  io->pad_idx = 0;
  return io;
}
// avfilter_graph_parse_ptr consumes and rewrites both lists.
void parseGraph(AVFilterGraph &graph, const std::string &chain, InOut &inputs,
                InOut &outputs) {
  AVFilterInOut *in = inputs.release(), *out = outputs.release();
  const int result =
      avfilter_graph_parse_ptr(&graph, chain.c_str(), &in, &out, nullptr);
  inputs.reset(in);
  outputs.reset(out);
  check(result);
}

// Returns whether `codec` can accept software pixel frames (and, when
// `requested != AV_PIX_FMT_NONE`, specifically supports `requested`).
bool encoderSupportsPixelFormat(const AVCodec *codec,
                                AVPixelFormat requested = AV_PIX_FMT_NONE) {
  if (!codec)
    return false;
  if (codec->type != AVMEDIA_TYPE_VIDEO)
    return true;
  if (requested != AV_PIX_FMT_NONE) {
    const AVPixFmtDescriptor *reqDesc = av_pix_fmt_desc_get(requested);
    if (!reqDesc || (reqDesc->flags & AV_PIX_FMT_FLAG_HWACCEL) != 0)
      return false;
  }
  std::vector<AVPixelFormat> supported;
#if LIBAVCODEC_VERSION_INT >= AV_VERSION_INT(61, 13, 100)
  const void *list = nullptr;
  int count = 0;
  if (avcodec_get_supported_config(nullptr, codec, AV_CODEC_CONFIG_PIX_FORMAT,
                                   0, &list, &count) >= 0 &&
      list != nullptr && count > 0) {
    const auto *fmts = static_cast<const AVPixelFormat *>(list);
    for (int i = 0; i < count && fmts[i] != AV_PIX_FMT_NONE; ++i)
      supported.push_back(fmts[i]);
  }
#else
  if (codec->pix_fmts) {
    for (const AVPixelFormat *p = codec->pix_fmts; *p != AV_PIX_FMT_NONE; ++p)
      supported.push_back(*p);
  }
#endif
  if (supported.empty())
    return true;
  if (requested != AV_PIX_FMT_NONE) {
    return std::find(supported.begin(), supported.end(), requested) !=
           supported.end();
  }
  for (AVPixelFormat fmt : supported) {
    const AVPixFmtDescriptor *desc = av_pix_fmt_desc_get(fmt);
    if (desc && (desc->flags & AV_PIX_FMT_FLAG_HWACCEL) == 0)
      return true;
  }
  return false;
}

bool sameMediaFileIdentity(const std::string &a, const std::string &b) {
  if (a == b)
    return true;
  fsapi::FileStat sa {}, sb {};
  if (fsapi::stat(a.c_str(), &sa) == 0 && fsapi::stat(b.c_str(), &sb) == 0) {
    return sa.st_dev == sb.st_dev && sa.st_ino == sb.st_ino;
  }
  std::error_code ec;
  auto toFsPath = [](const std::string &p) {
    return std::filesystem::path(std::u8string_view(
        reinterpret_cast<const char8_t *>(p.data()), p.size()));
  };
  return std::filesystem::equivalent(toFsPath(a), toFsPath(b), ec) && !ec;
}

std::string randomMediaTempTag() {
  std::random_device rd;
  std::array<uint32_t, 4> words{rd(), rd(), rd(), rd()};
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out = ".nt-media-tmp-" + std::to_string(fsapi::getpid()) + "-";
  out.reserve(out.size() + 32);
  for (uint32_t w : words) {
    for (unsigned nibble = 0; nibble < 8U; ++nibble)
      out.push_back(kHex[(w >> (28U - nibble * 4U)) & 0xFU]);
  }
  return out;
}

// Exclusive sibling staging directory + file for atomic media output
// publication. Must be declared BEFORE `OutputFormat` so the muxer closes
// `avio_closep` before `~StagedMediaOutput` removes any unpublished temp file.
//
// Thread affinity: the lane thread running the owning media job or serialized
// session operation; for streaming encoders (`Encoder::staged`), created on the
// lane during the first write and destroyed on the destruction lane's reaper /
// disposer when the session retires (ASTRA-R4-GR-15).
// Ownership: uniquely owned either on the lane stack (muxAudio, encodeAudio,
// muxStreamCopy, concatCopy, runPipeline) or by value inside `Encoder::staged`
// within a heap-allocated `EncoderBody` owned by `ResourceControl`.
class StagedMediaOutput {
public:
  explicit StagedMediaOutput(const std::string &outPath,
                             const MediaTestHooks *hooks = nullptr)
      : outPath_(outPath), hooks_(hooks) {
    // Independent rollback guard so any throw during construction (including
    // fstat failures) cleans up created staging entries even though
    // ~StagedMediaOutput() will not run (ASTRA-R3-GR-18). All cleanup names
    // and `tempPath_` are prepared before creating filesystem entries so
    // noexcept rollback never allocates on Windows or POSIX (ASTRA-R4-GR-14).
    // Thread affinity: the lane thread constructing this StagedMediaOutput.
    struct DiscardGuard {
      StagedMediaOutput *owner = nullptr;
      explicit DiscardGuard(StagedMediaOutput *o) : owner(o) {}
      DiscardGuard(const DiscardGuard &) = delete;
      DiscardGuard &operator=(const DiscardGuard &) = delete;
      DiscardGuard(DiscardGuard &&) = delete;
      DiscardGuard &operator=(DiscardGuard &&) = delete;
      ~DiscardGuard() noexcept {
        if (owner != nullptr)
          owner->discard();
      }
    } guard(this);

    auto injectedError = [hooks](std::string_view point) -> int {
      return hooks && hooks->failErrno ? hooks->failErrno(point) : 0;
    };
    const size_t slash = outPath.find_last_of("/\\");
    const std::string parentDir = parentOf(outPath);
    outLeaf_ =
        slash == std::string::npos ? outPath : outPath.substr(slash + 1);
    if (outLeaf_.empty() || outLeaf_ == "." || outLeaf_ == "..")
      throw std::runtime_error("native media invalid output path");
    std::string ext;
    const size_t dot = outLeaf_.rfind('.');
    if (dot != std::string::npos && dot > 0 && dot + 1 < outLeaf_.size()) {
      const std::string candidate = outLeaf_.substr(dot);
      if (candidate.size() <= 12 &&
          candidate.find('/') == std::string::npos &&
          candidate.find('\\') == std::string::npos) {
        ext = candidate;
      }
    }
    tempLeaf_ = "out" + ext;
    if (!fsapi::prepareName(tempLeaf_.c_str(), preparedTempLeaf_))
      throwErrno(errno, "open", outPath);
    parentFd_ = UniqueFd(fsapi::open(
        parentDir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
    if (!parentFd_)
      throwErrno(errno, "open", outPath);

    const std::string parentPrefix =
        parentDir.ends_with('/') ? parentDir : parentDir + "/";
    for (int attempt = 0; !stageDir_; ++attempt) {
      std::string dirName = randomMediaTempTag();
      fsapi::PreparedName preparedDir;
      if (!fsapi::prepareName(dirName.c_str(), preparedDir))
        throwErrno(errno, "open", outPath);
      std::string candidateTempPath = parentPrefix + dirName + "/" + tempLeaf_;
      if (fsapi::mkdirat(parentFd_.get(), dirName.c_str(), 0700) == 0) {
        // Move-only noexcept assignments after directory creation.
        stageDirName_ = std::move(dirName);
        preparedStageDirName_ = std::move(preparedDir);
        tempPath_ = std::move(candidateTempPath);
        stageDir_ = UniqueFd(fsapi::openat(
            parentFd_.get(), stageDirName_.c_str(),
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
        if (!stageDir_) {
          const int err = errno;
          throwErrno(err, "open", outPath);
        }
        const int fstatDirErr = injectedError("stage:fstat_dir");
        if (fstatDirErr != 0 || fsapi::fstat(stageDir_.get(), &stageDirStat_) != 0) {
          const int err = fstatDirErr != 0 ? fstatDirErr : errno;
          throwErrno(err, "fstat", outPath);
        }
        hasStageDirIdentity_ = true;
      } else if (errno != EEXIST || attempt >= 100) {
        throwErrno(errno, "open", outPath);
      }
    }

    UniqueFd created(fsapi::openat(
        stageDir_.get(), tempLeaf_.c_str(),
        O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644));
    if (!created) {
      const int err = errno;
      throwErrno(err, "open", outPath);
    }
    hasTempFile_ = true;
    const int fstatDataErr = injectedError("stage:fstat_data");
    if (fstatDataErr != 0 || fsapi::fstat(created.get(), &tempFileStat_) != 0) {
      const int err = fstatDataErr != 0 ? fstatDataErr : errno;
      created.reset();
      throwErrno(err, "fstat", outPath);
    }
    hasTempFileIdentity_ = true;
    created.reset();
    guard.owner = nullptr;
  }
  StagedMediaOutput(const StagedMediaOutput &) = delete;
  StagedMediaOutput &operator=(const StagedMediaOutput &) = delete;
  ~StagedMediaOutput() { discard(); }

  const std::string &path() const noexcept { return tempPath_; }

  void publish(MediaStop stop) {
    if (!hasTempFileIdentity_) {
      throw std::runtime_error("native media staged output identity unavailable");
    }
    fsapi::FileStat entryStat {};
    if (fsapi::fstatat(stageDir_.get(), tempLeaf_.c_str(), &entryStat,
                       AT_SYMLINK_NOFOLLOW) != 0 ||
        entryStat.st_dev != tempFileStat_.st_dev ||
        entryStat.st_ino != tempFileStat_.st_ino) {
      throw std::runtime_error("native media staged output was replaced");
    }
    fsapi::FileStat dstStat {};
    if (fsapi::fstatat(parentFd_.get(), outLeaf_.c_str(), &dstStat,
                       AT_SYMLINK_NOFOLLOW) == 0) {
      if (S_ISDIR(dstStat.st_mode))
        throw FsError("EISDIR", "open", outPath_);
      if (S_ISLNK(dstStat.st_mode))
        throwErrno(ELOOP, "open", outPath_);
      if (!S_ISREG(dstStat.st_mode))
        throw FsError("EACCES", "open", outPath_, "not a regular file");
      if (dstStat.st_nlink > 1)
        throw FsError("EACCES", "open", outPath_, "hard-linked file");
      UniqueFd existing(fsapi::openat(
          parentFd_.get(), outLeaf_.c_str(),
          O_WRONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK));
      if (!existing && errno != ENOENT)
        throwErrno(errno, "open", outPath_);
#ifndef _WIN32
      if (existing) {
        fsapi::FileStat openStat {};
        if (fsapi::fstat(existing.get(), &openStat) != 0)
          throwErrno(errno, "fstat", outPath_);
        if ((openStat.st_mode & 0222u) == 0u)
          throw FsError("EACCES", "open", outPath_, "read-only file");
        UniqueFd stagedFd(fsapi::openat(
            stageDir_.get(), tempLeaf_.c_str(),
            O_RDONLY | O_NOFOLLOW | O_CLOEXEC));
        if (stagedFd)
          (void)fsapi::fchmod(stagedFd.get(), openStat.st_mode & 0777u);
      }
#endif
    } else if (errno != ENOENT) {
      throwErrno(errno, "open", outPath_);
    }

    if (hooks_ && hooks_->at)
      hooks_->at("stage:before_publish");
    // Final cancellation gate immediately before the atomic rename, after
    // avio_closep() and destination validation (ASTRA-R2-GR-9).
    stop.check();

    if (fsapi::renameat(stageDir_.get(), tempLeaf_.c_str(), parentFd_.get(),
                        outLeaf_.c_str()) != 0) {
      throwErrno(errno, "rename", outPath_);
    }
    hasTempFile_ = false;
    hasTempFileIdentity_ = false;
    removeStageDirIfOwned();
  }

  void discard() noexcept {
    if (hasTempFile_ && stageDir_ && !preparedTempLeaf_.empty()) {
      if (hasTempFileIdentity_) {
        fsapi::FileStat entryStat {};
        if (fsapi::fstatatNoAlloc(stageDir_.get(), preparedTempLeaf_,
                                  &entryStat, AT_SYMLINK_NOFOLLOW) == 0 &&
            entryStat.st_dev == tempFileStat_.st_dev &&
            entryStat.st_ino == tempFileStat_.st_ino) {
          (void)fsapi::unlinkatNoAlloc(stageDir_.get(), preparedTempLeaf_, 0);
        }
      } else {
        (void)fsapi::unlinkatNoAlloc(stageDir_.get(), preparedTempLeaf_, 0);
      }
      hasTempFile_ = false;
      hasTempFileIdentity_ = false;
    }
    removeStageDirIfOwned();
  }

private:
  void removeStageDirIfOwned() noexcept {
    stageDir_.reset();
    if (!preparedStageDirName_.empty() && parentFd_) {
      if (hasStageDirIdentity_) {
        fsapi::FileStat dirStat {};
        if (fsapi::fstatatNoAlloc(parentFd_.get(), preparedStageDirName_,
                                  &dirStat, AT_SYMLINK_NOFOLLOW) == 0 &&
            dirStat.st_dev == stageDirStat_.st_dev &&
            dirStat.st_ino == stageDirStat_.st_ino) {
          (void)fsapi::unlinkatNoAlloc(parentFd_.get(), preparedStageDirName_,
                                       AT_REMOVEDIR);
        }
      } else {
        (void)fsapi::unlinkatNoAlloc(parentFd_.get(), preparedStageDirName_,
                                     AT_REMOVEDIR);
      }
      stageDirName_.clear();
      preparedStageDirName_.clear();
      hasStageDirIdentity_ = false;
    }
  }

  std::string outPath_;
  std::string outLeaf_;
  std::string tempLeaf_;
  std::string stageDirName_;
  std::string tempPath_;
  fsapi::PreparedName preparedTempLeaf_;
  fsapi::PreparedName preparedStageDirName_;
  const MediaTestHooks *hooks_ = nullptr;
  UniqueFd parentFd_;
  UniqueFd stageDir_;
  fsapi::FileStat stageDirStat_ {};
  fsapi::FileStat tempFileStat_ {};
  bool hasStageDirIdentity_ = false;
  bool hasTempFile_ = false;
  bool hasTempFileIdentity_ = false;
};

// Returns the exact swscale coefficient table for `cs`, or std::nullopt when
// swscale cannot represent `cs` accurately (e.g. BT.2020 constant-luminance,
// YCgCo, ICtCp, ASTRA-R4-GR-7).
std::optional<int> swsColorspaceFor(AVColorSpace cs) noexcept {
  switch (cs) {
    case AVCOL_SPC_BT709:
      return SWS_CS_ITU709;
    case AVCOL_SPC_FCC:
      return SWS_CS_FCC;
    case AVCOL_SPC_BT470BG:
    case AVCOL_SPC_SMPTE170M:
      return SWS_CS_ITU601;
    case AVCOL_SPC_SMPTE240M:
      return SWS_CS_SMPTE240M;
    case AVCOL_SPC_BT2020_NCL:
      return SWS_CS_BT2020;
    default:
      return std::nullopt;
  }
}

bool isYuvPixelFormat(AVPixelFormat fmt) noexcept {
  const AVPixFmtDescriptor *desc = av_pix_fmt_desc_get(fmt);
  return desc != nullptr && (desc->flags & AV_PIX_FMT_FLAG_RGB) == 0 &&
         desc->nb_components >= 3;
}

void validateRequestedColorspace(AVColorSpace requested,
                                 AVPixelFormat targetFmt) {
  if (requested == AVCOL_SPC_UNSPECIFIED)
    return;
  const char *name = av_color_space_name(requested);
  const std::string label = name ? std::string(name) : std::to_string(int(requested));
  if (isYuvPixelFormat(targetFmt)) {
    if (!swsColorspaceFor(requested).has_value()) {
      throw std::runtime_error("native media unsupported colorspace: " + label);
    }
    return;
  }
  if (requested != AVCOL_SPC_RGB) {
    throw std::runtime_error(
        "native media unsupported colorspace for RGB pixel format: " + label);
  }
}

bool isJpegFullRangeFormat(AVPixelFormat fmt) noexcept {
  return fmt == AV_PIX_FMT_YUVJ420P || fmt == AV_PIX_FMT_YUVJ422P ||
         fmt == AV_PIX_FMT_YUVJ444P || fmt == AV_PIX_FMT_YUVJ440P ||
         fmt == AV_PIX_FMT_YUVJ411P;
}

std::string lowerAscii(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(),
                 [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return out;
}

bool isColorOptionKey(std::string_view key) noexcept {
  return key == "colorspace" || key == "color_primaries" ||
         key == "color_trc" || key == "color_range";
}

// Requested output color tags extracted from EncoderSpec::codecOptions so
// output tags stay separate from source frame color metadata (ASTRA-R2-GR-14).
// Thread affinity: value type (no shared state).
struct RequestedColorTags {
  AVColorSpace colorspace = AVCOL_SPC_UNSPECIFIED;
  AVColorPrimaries primaries = AVCOL_PRI_UNSPECIFIED;
  AVColorTransferCharacteristic trc = AVCOL_TRC_UNSPECIFIED;
  AVColorRange range = AVCOL_RANGE_UNSPECIFIED;
};

RequestedColorTags parseRequestedColorTags(
    const std::vector<std::pair<std::string, std::string>> &codecOptions) {
  RequestedColorTags tags;
  for (const auto &[key, rawValue] : codecOptions) {
    if (!isColorOptionKey(key))
      continue;
    const std::string val = lowerAscii(rawValue);
    if (key == "colorspace") {
      const int parsed = av_color_space_from_name(val.c_str());
      if (parsed >= 0) {
        tags.colorspace = static_cast<AVColorSpace>(parsed);
      } else if (val == "bt601" || val == "601") {
        tags.colorspace = AVCOL_SPC_SMPTE170M;
      } else if (val == "709") {
        tags.colorspace = AVCOL_SPC_BT709;
      } else if (val == "bt2020") {
        tags.colorspace = AVCOL_SPC_BT2020_NCL;
      } else {
        throw std::runtime_error("native media invalid colorspace: " + rawValue);
      }
    } else if (key == "color_primaries") {
      const int parsed = av_color_primaries_from_name(val.c_str());
      if (parsed >= 0) {
        tags.primaries = static_cast<AVColorPrimaries>(parsed);
      } else if (val == "bt601" || val == "601") {
        tags.primaries = AVCOL_PRI_SMPTE170M;
      } else if (val == "709") {
        tags.primaries = AVCOL_PRI_BT709;
      } else {
        throw std::runtime_error("native media invalid color_primaries: " +
                                 rawValue);
      }
    } else if (key == "color_trc") {
      const int parsed = av_color_transfer_from_name(val.c_str());
      if (parsed >= 0) {
        tags.trc = static_cast<AVColorTransferCharacteristic>(parsed);
      } else if (val == "srgb") {
        tags.trc = AVCOL_TRC_IEC61966_2_1;
      } else {
        throw std::runtime_error("native media invalid color_trc: " + rawValue);
      }
    } else if (key == "color_range") {
      const int parsed = av_color_range_from_name(val.c_str());
      if (parsed >= 0) {
        tags.range = static_cast<AVColorRange>(parsed);
      } else if (val == "tv" || val == "mpeg" || val == "limited") {
        tags.range = AVCOL_RANGE_MPEG;
      } else if (val == "pc" || val == "jpeg" || val == "full") {
        tags.range = AVCOL_RANGE_JPEG;
      } else if (val == "unknown" || val == "unspecified" || val == "auto") {
        tags.range = AVCOL_RANGE_UNSPECIFIED;
      } else {
        throw std::runtime_error("native media invalid color_range: " +
                                 rawValue);
      }
    }
  }
  return tags;
}

// Computes the container's shared timeline origin in AV_TIME_BASE_Q across all
// video and audio streams so filtering a single stream preserves its relative
// start offset against sibling streams (ASTRA-R2-GR-8).
int64_t sharedFileOriginUs(const AVFormatContext *fmt) noexcept {
  if (!fmt)
    return 0;
  bool found = false;
  int64_t originUs = 0;
  for (unsigned i = 0; i < fmt->nb_streams; ++i) {
    const AVStream *st = fmt->streams[i];
    const AVMediaType type = st->codecpar->codec_type;
    if (type != AVMEDIA_TYPE_VIDEO && type != AVMEDIA_TYPE_AUDIO)
      continue;
    if (st->start_time == AV_NOPTS_VALUE)
      continue;
    const int64_t us = av_rescale_q(st->start_time, st->time_base, AV_TIME_BASE_Q);
    if (!found || us < originUs) {
      originUs = us;
      found = true;
    }
  }
  if (found)
    return originUs;
  if (fmt->start_time != AV_NOPTS_VALUE)
    return fmt->start_time;
  return 0;
}

// The media grant's limits and codecs. Immutable after installMedia.
//
// Thread affinity: thread-safe, since it is never written after creation.
// Ownership: shared by the host's state and every job and session body,
// which can outlive the engine.
struct Limits {
  size_t maxPixels = 0;
  size_t maxFrames = 0;
  size_t maxBytes = 0;
  size_t maxSessions = 0;
  std::set<std::string> encoders;
  MediaTestHooks hooks;
  void pixels(int w, int h) const {
    if (w <= 0 || h <= 0 || size_t(w) > maxPixels / size_t(h))
      throw std::runtime_error("native media pixel quota exceeded");
  }
  const AVCodec *encoder(const std::string &name,
                         AVPixelFormat requestedFmt = AV_PIX_FMT_NONE) const {
    if (!encoders.contains(name))
      throw std::runtime_error("native media codec is not granted: " + name);
    auto c = avcodec_find_encoder_by_name(name.c_str());
    if (!c)
      throw std::runtime_error("native media encoder unavailable: " + name);
    if (c->type == AVMEDIA_TYPE_VIDEO &&
        !encoderSupportsPixelFormat(c, requestedFmt)) {
      if (requestedFmt != AV_PIX_FMT_NONE &&
          encoderSupportsPixelFormat(c, AV_PIX_FMT_NONE)) {
        throw std::runtime_error(
            "native media encoder does not support pixel format: " + name);
      }
      throw std::runtime_error(
          "native media encoder requires hardware frames: " + name);
    }
    return c;
  }
  // The most bytes one decoded frame hands to JavaScript: what each `next`
  // reserves for its result (design section 4.7).
  uint64_t frameBytes() const {
    return std::min<uint64_t>(maxBytes, checkedMul(maxPixels, 4));
  }
};
size_t byteLimit(const Limits &limits, size_t maxOutputBytes) {
  return maxOutputBytes > 0 ? std::min(limits.maxBytes, maxOutputBytes)
                            : limits.maxBytes;
}
size_t parseMaxOutputBytes(const Json &opts, const Limits &limits) {
  if (!opts.contains("maxOutputBytes") || opts["maxOutputBytes"].is_null())
    return 0;
  const double raw = opts["maxOutputBytes"].get<double>();
  if (!std::isfinite(raw) || raw <= 0.0)
    return 0;
  const double floored = std::floor(raw);
  if (floored >= static_cast<double>(limits.maxBytes))
    return limits.maxBytes;
  return static_cast<size_t>(floored);
}
std::vector<std::pair<std::string, std::string>>
parseMuxerOptions(const Json &opts) {
  std::vector<std::pair<std::string, std::string>> out;
  if (!opts.contains("muxerOptions") || opts["muxerOptions"].is_null())
    return out;
  const auto &mo = opts["muxerOptions"];
  if (!mo.is_object())
    throw std::runtime_error("native media muxerOptions must be an object");
  for (auto it = mo.begin(); it != mo.end(); ++it) {
    if (it.key() != "movflags")
      throw std::runtime_error("native media muxer option not granted");
    out.emplace_back(it.key(), it.value().get<std::string>());
  }
  return out;
}
InputFormat openDemuxer(const Limits &limits, MediaStop stop,
                        const std::string &resolved) {
  InputFormat allocated(avformat_alloc_context());
  if (!allocated)
    throw std::bad_alloc();
  // The bridge, not this operation's stop token: libav keeps the callback
  // for the life of the context (design section 4.9).
  allocated->interrupt_callback = {&SessionStopBridge::interrupt,
                                   stop.opaque()};
  Dictionary dictionary;
  auto &opts = dictionary.value;
  av_dict_set(&opts, "protocol_whitelist", "file", 0);
  // Exclude playlist/concat/image-sequence demuxers that can open additional
  // paths.
  av_dict_set(
      &opts, "format_whitelist",
      "mov,matroska,webm,wav,mp3,ogg,flac,aac,png_pipe,jpeg_pipe,webp_pipe",
      0);
  // avformat_open_input frees the context on failure and leaves null.
  AVFormatContext *raw = allocated.release();
  const int opened =
      avformat_open_input(&raw, resolved.c_str(), nullptr, &opts);
  InputFormat format(raw);
  check(opened);
  if (format->pb && avio_size(format->pb) > int64_t(limits.maxBytes))
    throw std::runtime_error("native media input byte quota exceeded");
  check(avformat_find_stream_info(format.get(), nullptr));
  return format;
}
// The most JSON text a probe returns. Codec and format names are short.
constexpr uint64_t kProbeBytes = 64 * 1024;

// One filter input, its path resolved and leased on the worker.
// Thread affinity: created on the worker, moved into a job/operation, read on the lane.
struct InputSpec {
  std::string path;
  bool audio = false;
  std::string label;
  double seekSec = 0;
  std::optional<ExactPts> seekExact;
  int streamIndex = -1;  // -1 = best stream; >= 0 = N-th stream of requested kind
  std::optional<double> originSec;
};
// A filter graph and its inputs, read from the guest's options on the
// worker. Plain data owned by the job or operation that opens it.
// Thread affinity: created on the worker, moved into a job/operation, read on the lane.
struct FilterSpec {
  std::vector<InputSpec> inputs;
  std::string graph;
  std::string output;
  bool audio = false;
  bool allowNonRgba = false;
};

// An opened input file and its decoder.
//
// Thread affinity: the thread of the operation that uses it: inside one
// job, or a session's active operation, handed over by its control.
// Ownership: by value in the body or job that opened it, after its stop
// bridge, so the interrupt callback never outlives the bridge.
struct Input {
  InputFormat format;
  Codec codec;
  Packet packet;
  int stream = -1;
  bool eof = false;
  double seek = 0;
  bool hasSeek = false;
  int64_t seekPts = 0;
  int64_t originUs = 0;
  const Limits *limits = nullptr;
  MediaStop stop;
  void open(const Limits &l, MediaStop s, const std::string &resolved,
            bool audio = false, double start = 0, bool decode = true,
            int streamOrdinal = -1,
            std::optional<double> explicitOriginSec = std::nullopt,
            std::optional<ExactPts> exactSeek = std::nullopt) {
    limits = &l;
    stop = s;
    packet = newPacket();
    format = openDemuxer(l, s, resolved);
    if (explicitOriginSec.has_value()) {
      originUs = secondsToPts(std::max(0.0, *explicitOriginSec), AV_TIME_BASE_Q);
    } else {
      originUs = sharedFileOriginUs(format.get());
    }
    const AVMediaType mediaType =
        audio ? AVMEDIA_TYPE_AUDIO : AVMEDIA_TYPE_VIDEO;
    if (streamOrdinal >= 0) {
      stream = -1;
      int seen = 0;
      for (unsigned i = 0; i < format->nb_streams; ++i) {
        if (format->streams[i]->codecpar->codec_type == mediaType) {
          if (seen == streamOrdinal) {
            stream = static_cast<int>(i);
            break;
          }
          ++seen;
        }
      }
      if (stream < 0) {
        throw std::runtime_error(
            std::string("native media input has no ") +
            (audio ? "audio" : "video") + " stream at index " +
            std::to_string(streamOrdinal));
      }
    } else {
      stream =
          av_find_best_stream(format.get(), mediaType, -1, -1, nullptr, 0);
    }
    if (stream < 0 || !decode)
      return;
    auto par = format->streams[stream]->codecpar;
    if (!audio)
      l.pixels(par->width, par->height);
    auto decoder = avcodec_find_decoder(par->codec_id);
    if (!decoder)
      throw std::runtime_error("native media decoder unavailable");
    codec = codecFor(decoder);
    check(avcodec_parameters_to_context(codec.get(), par));
    codec->thread_count = 1;
    codec->max_pixels = l.maxPixels;
    check(avcodec_open2(codec.get(), decoder, nullptr));
    if (!std::isfinite(start) || start > kMaxSeekSec)
      throw std::runtime_error("RangeError: native media seekSec out of range");
    seek = std::max(0.0, start);
    AVStream *st = format->streams[stream];
    const int64_t originPts = av_rescale_q(originUs, AV_TIME_BASE_Q, st->time_base);
    hasSeek = false;
    seekPts = 0;
    if (exactSeek.has_value()) {
      seekPts = std::max<int64_t>(
          0, av_rescale_q(exactSeek->pts, exactSeek->timeBase, st->time_base));
      hasSeek = seekPts > 0;
    } else if (seek > 0.0) {
      seekPts = secondsToPts(seek, st->time_base);
      hasSeek = seekPts > 0;
    }
    if (hasSeek) {
      const int64_t targetPts = checkedAddI64(originPts, seekPts);
      check(av_seek_frame(format.get(), stream, targetPts, AVSEEK_FLAG_BACKWARD));
    }
  }
  Frame next() {
    if (!codec)
      return {};
    for (;;) {
      stop.check();
      auto f = frame();
      int r = avcodec_receive_frame(codec.get(), f.get());
      if (r == AVERROR_EOF)
        return {};
      if (r >= 0) {
        if (codec->codec_type == AVMEDIA_TYPE_AUDIO &&
            f->ch_layout.order == AV_CHANNEL_ORDER_UNSPEC &&
            f->ch_layout.nb_channels > 0) {
          const int n = f->ch_layout.nb_channels;
          av_channel_layout_uninit(&f->ch_layout);
          av_channel_layout_default(&f->ch_layout, n);
        }
        const auto tb = format->streams[stream]->time_base;
        f->time_base = tb;
        f->pts = f->best_effort_timestamp;
        // Subtract the container's shared timeline origin (not this stream's
        // private start_time) so sibling video/audio streams keep their
        // relative start offsets across filters and remuxing (ASTRA-R2-GR-8),
        // and compare against the rescaled integer seekPts in `tb` so
        // microsecond rounding never drops a resolved keyframe (ASTRA-R4-GR-3).
        if (f->pts != AV_NOPTS_VALUE) {
          const int64_t originPts = av_rescale_q(originUs, AV_TIME_BASE_Q, tb);
          f->pts = checkedSubI64(f->pts, originPts);
          if (hasSeek && f->pts < seekPts)
            continue;
          if (hasSeek)
            f->pts = checkedSubI64(f->pts, seekPts);
        }
        if (f->width)
          limits->pixels(f->width, f->height);
        return f;
      }
      if (r != AVERROR(EAGAIN))
        check(r);
      if (eof)
        return {};
      for (;;) {
        // Between packets (evidence restriction Q2.3).
        stop.check();
        r = av_read_frame(format.get(), packet.get());
        if (r < 0) {
          if (r != AVERROR_EOF)
            check(r);
          eof = true;
          check(avcodec_send_packet(codec.get(), nullptr));
          break;
        }
        if (packet->stream_index == stream) {
          int sent = avcodec_send_packet(codec.get(), packet.get());
          av_packet_unref(packet.get());
          check(sent);
          break;
        }
        av_packet_unref(packet.get());
      }
    }
  }
};
// A filter graph fed by decoded inputs.
//
// Thread affinity and ownership: as Input.
struct Filter {
  Graph graph;
  // Owned by `graph`.
  AVFilterContext *sink = nullptr;
  std::vector<AVFilterContext *> sources;
  std::vector<std::unique_ptr<Input>> inputs;
  std::vector<Frame> first;
  std::vector<bool> ended;
  size_t count = 0;
  const Limits *limits = nullptr;
  MediaStop stop;
  bool audio = false;
  bool allowNonRgba = false;
  void init(const Limits &l, MediaStop s, const FilterSpec &spec) {
    limits = &l;
    stop = s;
    audio = spec.audio;
    allowNonRgba = spec.allowNonRgba;
    graph = filterGraph();
    check(avfilter_graph_create_filter(
        &sink, avfilter_get_by_name(audio ? "abuffersink" : "buffersink"),
        "out", nullptr, nullptr, graph.get()));
    InOut in = inOut(spec.output, sink);
    InOut outputs;
    for (const auto &item : spec.inputs) {
      if (inputs.size() >= l.maxSessions)
        throw std::runtime_error("native media input quota exceeded");
      auto input = std::make_unique<Input>();
      input->open(l, s, item.path, item.audio, item.seekSec, true,
                  item.streamIndex, item.originSec, item.seekExact);
      auto f = input->next();
      if (!f)
        throw std::runtime_error("native media input has no frames");
      AVFilterContext *src = nullptr;
      std::string args;
      auto tb = input->format->streams[input->stream]->time_base;
      if (item.audio) {
        char layout[128];
        av_channel_layout_describe(&f->ch_layout, layout, sizeof(layout));
        args = "time_base=" + std::to_string(tb.num) + "/" +
               std::to_string(tb.den) +
               ":sample_rate=" + std::to_string(f->sample_rate) +
               ":sample_fmt=" +
               av_get_sample_fmt_name(AVSampleFormat(f->format)) +
               ":channel_layout=" + layout;
      } else {
        AVRational sar = f->sample_aspect_ratio;
        if (sar.num <= 0 || sar.den <= 0) {
          sar = av_guess_sample_aspect_ratio(
              input->format.get(), input->format->streams[input->stream],
              f.get());
        }
        if (sar.num <= 0 || sar.den <= 0)
          sar = AVRational{1, 1};
        AVRational fr = av_guess_frame_rate(
            input->format.get(), input->format->streams[input->stream], f.get());
        args = "video_size=" + std::to_string(f->width) + "x" +
               std::to_string(f->height) +
               ":pix_fmt=" + std::to_string(f->format) +
               ":time_base=" + std::to_string(tb.num) + "/" +
               std::to_string(tb.den) +
               ":pixel_aspect=" + std::to_string(sar.num) + "/" +
               std::to_string(sar.den);
        if (fr.num > 0 && fr.den > 0) {
          args += ":frame_rate=" + std::to_string(fr.num) + "/" +
                  std::to_string(fr.den);
        }
      }
      check(avfilter_graph_create_filter(
          &src, avfilter_get_by_name(item.audio ? "abuffer" : "buffer"),
          ("in" + std::to_string(inputs.size())).c_str(), args.c_str(),
          nullptr, graph.get()));
      InOut out = inOut(item.label, src);
      out->next = outputs.release();
      outputs = std::move(out);
      sources.push_back(src);
      first.push_back(std::move(f));
      inputs.push_back(std::move(input));
      ended.push_back(false);
    }
    filterPolicy(spec.graph);
    parseGraph(*graph, spec.graph, in, outputs);
    if (in || outputs)
      throw std::runtime_error("native media unconnected filter pads");
    if (graph->nb_filters > 256)
      throw std::runtime_error("native media filter count quota exceeded");
    check(avfilter_graph_config(graph.get(), nullptr));
    if (!audio)
      l.pixels(av_buffersink_get_w(sink), av_buffersink_get_h(sink));
  }
  Frame next() {
    if (!sink)
      throw std::runtime_error("native media reader is not open");
    stop.check();
    if (++count > limits->maxFrames)
      throw std::runtime_error("native media frame quota exceeded");
    for (;;) {
      auto f = frame();
      int r = av_buffersink_get_frame(sink, f.get());
      if (r == AVERROR_EOF)
        return {};
      if (r >= 0) {
        f->time_base = av_buffersink_get_time_base(sink);
        if (f->width)
          limits->pixels(f->width, f->height);
        return f;
      }
      if (r != AVERROR(EAGAIN))
        check(r);
      bool fed = false;
      for (size_t i = 0; i < sources.size(); ++i) {
        // Between frames (evidence restriction Q2.3).
        stop.check();
        if (ended[i])
          continue;
        auto next = first[i] ? std::move(first[i]) : inputs[i]->next();
        const int addRc = av_buffersrc_add_frame_flags(
            sources[i], next.get(), AV_BUFFERSRC_FLAG_KEEP_REF);
        if (addRc == AVERROR_EOF) {
          ended[i] = true;
        } else {
          check(addRc);
          if (!next)
            ended[i] = true;
        }
        fed = true;
      }
      if (!fed)
        throw std::runtime_error("native media filter stalled");
    }
  }
};
// The encoder options openEncoder reads, field by field, from the guest's
// object. Only these fields are copied, each after its bytes were reserved,
// so extra properties never reach native memory. A codec or muxer option
// that is not granted, or not a string, is kept as `invalid` and fails the
// first write, as before.
//
// Thread affinity: created on the worker, moved into an EncoderBody or
// MediaJob, read on the CPU lane.
struct EncoderSpec {
  int width = 0;
  int height = 0;
  double fps = 0;
  std::string codec;
  std::string pixelFormat = "yuv420p";
  std::string filter;
  std::vector<std::pair<std::string, std::string>> codecOptions;
  std::vector<std::pair<std::string, std::string>> muxerOptions;
  std::string invalid;
  // Disable B-frame reordering (max_b_frames = 0) during boundary-recovery
  // re-encodes so a subsequent shortest/copy mux cannot hit the same rejected
  // B-frame reference boundary (ASTRA-R4-GR-2).
  bool noReorder = false;
  // The native bytes the strings hold.
  uint64_t bytes() const {
    uint64_t total = codec.size() + pixelFormat.size() + filter.size() +
                     invalid.size();
    for (const auto *options : {&codecOptions, &muxerOptions})
      for (const auto &[key, value] : *options)
        total += key.size() + value.size();
    return total;
  }
};
// An output file, its encoder, optional staged output, color converter, and
// RGBA filter graph.
//
// Thread affinity: for streaming encoders, initialized on the guest worker
// thread inside `openEncoder` before handoff to `ResourceControl`, accessed by
// one lane thread at a time during serialized operations ordered by
// `ResourceControl`'s mutex, and destroyed on the destruction lane's reaper /
// disposer when the session retires (`RetiredBody`). For one-shot jobs
// (`muxAudio`, `encodeAudio`, `runPipeline`), stack-owned on the job's lane
// thread.
// Ownership: by value inside heap-allocated `EncoderBody` (uniquely owned by
// `ResourceControl`), or by value on the lane stack in one-shot jobs.
// Members destroy in reverse declaration order: `sws`, `packet`, `graph`,
// `codec`, `format` (closes AVIO), then `staged` (discards any unpublished
// temp file) (ASTRA-R3-GR-2, ASTRA-R3-GR-11, ASTRA-R4-GR-15).
struct Encoder {
  const Limits *limits = nullptr;
  MediaStop stop;
  std::optional<StagedMediaOutput> staged;
  OutputFormat format;
  Codec codec;
  Graph graph;
  // Owned by `graph`.
  AVFilterContext *source = nullptr;
  AVFilterContext *sink = nullptr;
  Packet packet;
  Sws sws;
  AVPixelFormat targetFmt = AV_PIX_FMT_NONE;
  AVPixelFormat swsSrcFmt = AV_PIX_FMT_NONE;
  AVColorSpace swsSrcSpace = AVCOL_SPC_UNSPECIFIED;
  AVColorSpace swsDstSpace = AVCOL_SPC_UNSPECIFIED;
  int swsSrcRange = -1;
  int swsDstRange = -1;
  AVColorSpace outColorSpace = AVCOL_SPC_UNSPECIFIED;
  AVColorPrimaries outColorPrimaries = AVCOL_PRI_UNSPECIFIED;
  AVColorTransferCharacteristic outColorTrc = AVCOL_TRC_UNSPECIFIED;
  AVColorRange outColorRange = AVCOL_RANGE_UNSPECIFIED;
  // Owned by `format`.
  AVStream *stream = nullptr;
  size_t count = 0;
  int64_t nextEncodedPts = 0;
  // The number of the last write that succeeded. Writes are numbered on the
  // worker as they are submitted.
  uint64_t applied = 0;
  size_t maxOutputBytes = 0;
  EncoderSpec spec;
  std::vector<EncoderSpec> fallbackSpecs;
  std::string path;

  void prepareAndSend(AVFrame *srcFrame, int64_t framePts) {
    if (srcFrame->width != codec->width || srcFrame->height != codec->height)
      throw std::runtime_error("native media frame size changed");
    const int outW = codec->width;
    const int outH = codec->height;
    const auto srcFmt = AVPixelFormat(srcFrame->format);
    const AVColorSpace defaultSrcSpace =
        (outH >= 720 || outW >= 1280) ? AVCOL_SPC_BT709 : AVCOL_SPC_SMPTE170M;
    const AVColorSpace srcSpace =
        (srcFrame->colorspace != AVCOL_SPC_UNSPECIFIED &&
         srcFrame->colorspace != AVCOL_SPC_RGB)
            ? srcFrame->colorspace
            : (isYuvPixelFormat(srcFmt) ? defaultSrcSpace : AVCOL_SPC_RGB);
    const int srcFullRange =
        (srcFrame->color_range == AVCOL_RANGE_JPEG ||
         isJpegFullRangeFormat(srcFmt))
            ? 1
            : (isYuvPixelFormat(srcFmt) ? 0 : 1);
    const int dstFullRange =
        (outColorRange == AVCOL_RANGE_JPEG || isJpegFullRangeFormat(targetFmt))
            ? 1
            : (isYuvPixelFormat(targetFmt) ? 0 : 1);
    const bool needsColorConvert =
        srcFmt != targetFmt ||
        (isYuvPixelFormat(srcFmt) && isYuvPixelFormat(targetFmt) &&
         (srcSpace != outColorSpace || srcFullRange != dstFullRange));
    if (!needsColorConvert) {
      srcFrame->pts = framePts;
      srcFrame->pict_type = AV_PICTURE_TYPE_NONE;
      srcFrame->colorspace = outColorSpace;
      srcFrame->color_primaries = outColorPrimaries;
      srcFrame->color_trc = outColorTrc;
      srcFrame->color_range = outColorRange;
      send(srcFrame);
      return;
    }
    if (!sws || swsSrcFmt != srcFmt || swsSrcSpace != srcSpace ||
        swsDstSpace != outColorSpace || swsSrcRange != srcFullRange ||
        swsDstRange != dstFullRange) {
      sws.reset(sws_getContext(outW, outH, srcFmt, outW, outH, targetFmt,
                               SWS_BILINEAR, nullptr, nullptr, nullptr));
      if (!sws)
        throw std::runtime_error("native media failed to initialize swscale");
      if (isYuvPixelFormat(srcFmt) || isYuvPixelFormat(targetFmt)) {
        const std::optional<int> srcCs = isYuvPixelFormat(srcFmt)
                                             ? swsColorspaceFor(srcSpace)
                                             : std::optional<int>(SWS_CS_DEFAULT);
        const std::optional<int> dstCs = isYuvPixelFormat(targetFmt)
                                             ? swsColorspaceFor(outColorSpace)
                                             : std::optional<int>(SWS_CS_DEFAULT);
        if (!srcCs.has_value() || !dstCs.has_value()) {
          throw std::runtime_error(
              "native media unsupported colorspace for swscale conversion");
        }
        const int *invTable = sws_getCoefficients(*srcCs);
        const int *table = sws_getCoefficients(*dstCs);
        if (sws_setColorspaceDetails(sws.get(), invTable, srcFullRange, table,
                                     dstFullRange, 0, 65536, 65536) < 0) {
          throw std::runtime_error(
              "native media failed to configure swscale colorspace");
        }
      }
      swsSrcFmt = srcFmt;
      swsSrcSpace = srcSpace;
      swsDstSpace = outColorSpace;
      swsSrcRange = srcFullRange;
      swsDstRange = dstFullRange;
    }
    Frame converted = frame();
    converted->format = targetFmt;
    converted->width = outW;
    converted->height = outH;
    converted->pts = framePts;
    converted->color_range = outColorRange;
    converted->color_primaries = outColorPrimaries;
    converted->color_trc = outColorTrc;
    converted->colorspace = outColorSpace;
    check(av_frame_get_buffer(converted.get(), 32));
    const int scaledRows =
        sws_scale(sws.get(), srcFrame->data, srcFrame->linesize, 0, outH,
                  converted->data, converted->linesize);
    if (scaledRows != outH)
      throw std::runtime_error("native media sws_scale failed");
    send(converted.get());
  }

  // `rgba` holds `w` x `h` pixels when `decoded`, else the options' size.
  void write(const std::vector<uint8_t> &bytes, bool decoded, int decodedW,
             int decodedH) {
    if (limits->hooks.encoderWrite)
      limits->hooks.encoderWrite();
    stop.check();
    if (++count > limits->maxFrames)
      throw std::runtime_error("native media frame quota exceeded");
    int w = decoded ? decodedW : spec.width,
        h = decoded ? decodedH : spec.height;
    limits->pixels(w, h);
    if (!decoded && bytes.size() != size_t(w) * h * 4)
      throw std::runtime_error("native media RGBA frame length mismatch");
    if (!packet)
      packet = newPacket();
    auto input = frame();
    input->format = AV_PIX_FMT_RGBA;
    input->width = w;
    input->height = h;
    input->pts = count - 1;
    check(av_frame_get_buffer(input.get(), 32));
    for (int y = 0; y < h; ++y)
      std::memcpy(input->data[0] + y * input->linesize[0],
                  bytes.data() + size_t(y) * w * 4, size_t(w) * 4);
    if (!graph) {
      graph = filterGraph();
      auto rate = av_d2q(spec.fps, 1000000);
      if (rate.num <= 0)
        throw std::runtime_error("native media invalid fps");
      std::string args = "video_size=" + std::to_string(w) + "x" +
                         std::to_string(h) +
                         ":pix_fmt=" + std::to_string(AV_PIX_FMT_RGBA) +
                         ":time_base=" + std::to_string(rate.den) + "/" +
                         std::to_string(rate.num) + ":pixel_aspect=1/1";
      check(avfilter_graph_create_filter(&source,
                                         avfilter_get_by_name("buffer"), "in",
                                         args.c_str(), nullptr, graph.get()));
      check(avfilter_graph_create_filter(&sink,
                                         avfilter_get_by_name("buffersink"),
                                         "out", nullptr, nullptr, graph.get()));
      InOut in = inOut("out", sink), out = inOut("in", source);
      std::string chain = spec.filter;
      filterPolicy(chain);
      if (chain.empty())
        chain = "null";
      parseGraph(*graph, chain, in, out);
      check(avfilter_graph_config(graph.get(), nullptr));
    }
    check(av_buffersrc_add_frame_flags(source, input.get(),
                                       AV_BUFFERSRC_FLAG_KEEP_REF));
    auto filtered = frame();
    check(av_buffersink_get_frame(sink, filtered.get()));
    w = filtered->width;
    h = filtered->height;
    limits->pixels(w, h);
    if (!codec) {
      if (!spec.invalid.empty())
        throw std::runtime_error(spec.invalid);
      targetFmt = av_get_pix_fmt(spec.pixelFormat.c_str());
      if (targetFmt == AV_PIX_FMT_NONE)
        throw std::runtime_error("native media invalid pixel format: " +
                                 spec.pixelFormat);
      const AVOutputFormat *guessedFmt =
          av_guess_format(nullptr, path.c_str(), nullptr);
      const bool needsGlobalHeader =
          guessedFmt != nullptr &&
          (static_cast<unsigned>(guessedFmt->flags) &
           static_cast<unsigned>(AVFMT_GLOBALHEADER)) != 0u;

      // Try primary spec then any granted fallback candidates strictly during
      // initialization BEFORE creating the staged file or accepting frame 0
      // (ASTRA-R2-GR-1, ASTRA-R2-GR-12, ASTRA-R3-GR-2, ASTRA-R3-GR-11).
      std::vector<const EncoderSpec *> candidates;
      candidates.reserve(1 + fallbackSpecs.size());
      candidates.push_back(&spec);
      for (const auto &fb : fallbackSpecs)
        candidates.push_back(&fb);

      std::string initError;
      const EncoderSpec *chosenSpec = nullptr;
      for (const EncoderSpec *cand : candidates) {
        if (!cand->invalid.empty()) {
          if (initError.empty())
            initError = cand->invalid;
          continue;
        }
        const AVCodec *c = nullptr;
        try {
          c = limits->encoder(cand->codec, targetFmt);
        } catch (const std::exception &e) {
          if (initError.empty())
            initError = e.what();
          continue;
        }
        // Resolve output color metadata independently of source frame samples
        // so swscale converts limited/full range and colorspace cleanly, and
        // reject matrices swscale cannot represent accurately (ASTRA-R3-GR-11,
        // ASTRA-R4-GR-7).
        const RequestedColorTags requested =
            parseRequestedColorTags(cand->codecOptions);
        validateRequestedColorspace(requested.colorspace, targetFmt);
        AVColorPrimaries candPrimaries =
            requested.primaries != AVCOL_PRI_UNSPECIFIED
                ? requested.primaries
                : filtered->color_primaries;
        AVColorTransferCharacteristic candTrc =
            requested.trc != AVCOL_TRC_UNSPECIFIED ? requested.trc
                                                   : filtered->color_trc;
        AVColorSpace candSpace =
            requested.colorspace != AVCOL_SPC_UNSPECIFIED
                ? requested.colorspace
                : filtered->colorspace;
        AVColorRange candRange =
            requested.range != AVCOL_RANGE_UNSPECIFIED ? requested.range
                                                       : filtered->color_range;
        if (isYuvPixelFormat(targetFmt)) {
          if (candSpace == AVCOL_SPC_RGB ||
              candSpace == AVCOL_SPC_UNSPECIFIED) {
            candSpace = (h >= 720 || w >= 1280) ? AVCOL_SPC_BT709
                                                : AVCOL_SPC_SMPTE170M;
          }
          if (isJpegFullRangeFormat(targetFmt)) {
            candRange = AVCOL_RANGE_JPEG;
          } else if (candRange == AVCOL_RANGE_UNSPECIFIED) {
            candRange = AVCOL_RANGE_MPEG;
          }
        } else {
          candSpace = AVCOL_SPC_RGB;
          if (candRange == AVCOL_RANGE_UNSPECIFIED)
            candRange = AVCOL_RANGE_JPEG;
        }

        Codec trial = codecFor(c);
        trial->width = w;
        trial->height = h;
        trial->pix_fmt = targetFmt;
        trial->framerate = av_d2q(spec.fps, 1000000);
        trial->time_base = av_inv_q(trial->framerate);
        trial->thread_count = 1;
        if (trial->framerate.num <= 0)
          throw std::runtime_error("native media invalid fps");
        if (candSpace != AVCOL_SPC_UNSPECIFIED)
          trial->colorspace = candSpace;
        if (candPrimaries != AVCOL_PRI_UNSPECIFIED)
          trial->color_primaries = candPrimaries;
        if (candTrc != AVCOL_TRC_UNSPECIFIED)
          trial->color_trc = candTrc;
        if (candRange != AVCOL_RANGE_UNSPECIFIED)
          trial->color_range = candRange;
        if (needsGlobalHeader) {
          trial->flags = static_cast<int>(
              static_cast<unsigned>(trial->flags) |
              static_cast<unsigned>(AV_CODEC_FLAG_GLOBAL_HEADER));
        }
        Dictionary codecDictionary;
        auto &options = codecDictionary.value;
        for (const auto &[key, value] : cand->codecOptions) {
          if (isColorOptionKey(key))
            continue;
          av_dict_set(&options, key.c_str(), value.c_str(), 0);
        }
        if (cand->noReorder) {
          trial->max_b_frames = 0;
          trial->has_b_frames = 0;
          av_dict_set(&options, "bf", "0", 0);
          if (cand->codec == "libvpx-vp9")
            av_dict_set(&options, "lag-in-frames", "0", 0);
        }
        const int openRc = avcodec_open2(trial.get(), c, &options);
        if (openRc >= 0) {
          codec = std::move(trial);
          outColorSpace = candSpace;
          outColorPrimaries = candPrimaries;
          outColorTrc = candTrc;
          outColorRange = candRange;
          chosenSpec = cand;
          break;
        }
        char errBuf[AV_ERROR_MAX_STRING_SIZE];
        av_strerror(openRc, errBuf, sizeof(errBuf));
        initError = std::string("native media: ") + errBuf;
      }
      if (!codec || !chosenSpec)
        throw std::runtime_error(initError.empty()
                                     ? "native media encoder failed to initialize"
                                     : initError);

      // Write exclusively to sibling staging and publish only in finish()
      // after trailer, quota, close, and cancellation checks (ASTRA-R3-GR-2).
      staged.emplace(path, &limits->hooks);
      format = outputFormat(guessedFmt ? guessedFmt->name : nullptr,
                            staged->path());
      stream = avformat_new_stream(format.get(), nullptr);
      if (!stream)
        throw std::bad_alloc();
      stream->time_base = codec->time_base;
      stream->avg_frame_rate = codec->framerate;
      check(avcodec_parameters_from_context(stream->codecpar, codec.get()));
      check(avio_open(&format->pb, staged->path().c_str(), AVIO_FLAG_WRITE));
      Dictionary muxerDictionary;
      auto &muxer = muxerDictionary.value;
      for (const auto &[key, value] : spec.muxerOptions)
        av_dict_set(&muxer, key.c_str(), value.c_str(), 0);
      check(avformat_write_header(format.get(), &muxer));
    }
    const int64_t pts = nextEncodedPts++;
    prepareAndSend(filtered.get(), pts);
  }

  void send(AVFrame *f) {
    check(avcodec_send_frame(codec.get(), f));
    for (;;) {
      // Between packets. The write itself is not interruptible (Q2.3).
      stop.check();
      int r = avcodec_receive_packet(codec.get(), packet.get());
      if (r == AVERROR(EAGAIN) || r == AVERROR_EOF)
        break;
      check(r);
      if (packet->duration <= 0 && codec->codec_type == AVMEDIA_TYPE_VIDEO)
        packet->duration = 1;
      av_packet_rescale_ts(packet.get(), codec->time_base, stream->time_base);
      packet->stream_index = stream->index;
      r = av_interleaved_write_frame(format.get(), packet.get());
      av_packet_unref(packet.get());
      check(r);
      if (avio_tell(format->pb) > int64_t(byteLimit(*limits, maxOutputBytes)))
        throw std::runtime_error("native media output byte quota exceeded");
    }
  }
  // Publishes the file: when finish returns, the trailer is written, byte
  // quota and cancellation are checked, the staging file is closed and
  // atomically renamed into place, so the guest can read it at once.
  void finish() {
    if (!codec)
      throw std::runtime_error("native media no frames written");
    check(av_buffersrc_add_frame_flags(source, nullptr, 0));
    for (;;) {
      stop.check();
      auto f = frame();
      int r = av_buffersink_get_frame(sink, f.get());
      if (r == AVERROR_EOF || r == AVERROR(EAGAIN))
        break;
      check(r);
      const int64_t pts = nextEncodedPts++;
      prepareAndSend(f.get(), pts);
    }
    send(nullptr);
    check(av_write_trailer(format.get()));
    if (avio_tell(format->pb) > int64_t(byteLimit(*limits, maxOutputBytes)))
      throw std::runtime_error("native media output byte quota exceeded");
    stop.check();
    check(avio_closep(&format->pb));
    if (staged)
      staged->publish(stop);
  }
};
// muxAudio's inputs, resolved and checked on the worker.
// Thread affinity: created on the worker, moved into a MediaJob, read on the CPU lane.
struct MuxSpec {
  std::string videoPath;
  std::string outPath;
  std::string codec;
  std::string formatHint;
  std::vector<std::pair<std::string, std::string>> muxerOptions;
  int sampleRate = 48000;
  int channels = 2;
  std::string channelLayout;
  int videoStreamIndex = -1;
  AVSampleFormat sampleFmt = AV_SAMPLE_FMT_FLTP;
  bool shortest = true;
  std::optional<double> maxDurationSec;
  std::optional<double> videoOriginSec;
  size_t maxOutputBytes = 0;
  std::vector<std::string> forbiddenOutputPaths;
  FilterSpec filter;
};
// Keep video packets compressed while encoding the filter graph's audio.
// Holds one pending item per selected stream before committing so shortest=true
// never writes delayed audio or out-of-window reordered video past the earlier
// stream's end (ASTRA-R3-GR-6).
void muxAudio(const Limits &limits, MediaStop stop, const MuxSpec &spec) {
  if (sameMediaFileIdentity(spec.videoPath, spec.outPath))
    throw std::runtime_error("native media muxAudio output cannot alias an input");
  for (const auto &inSpec : spec.filter.inputs) {
    if (sameMediaFileIdentity(inSpec.path, spec.outPath))
      throw std::runtime_error(
          "native media muxAudio output cannot alias an input");
  }
  for (const auto &origPath : spec.forbiddenOutputPaths) {
    if (sameMediaFileIdentity(origPath, spec.outPath))
      throw std::runtime_error(
          "native media muxAudio output cannot alias an input");
  }
  const size_t maxBytes = byteLimit(limits, spec.maxOutputBytes);
  Input video;
  video.open(limits, stop, spec.videoPath, false, 0, false,
             spec.videoStreamIndex, spec.videoOriginSec);
  if (video.stream < 0)
    throw std::runtime_error("native media mux needs video");
  AVStream *original = video.format->streams[video.stream];
  const int64_t videoOriginPts =
      av_rescale_q(video.originUs, AV_TIME_BASE_Q, original->time_base);
  const size_t maxReorder =
      static_cast<size_t>(std::clamp(original->codecpar->video_delay, 0, 16)) +
      16;
  int64_t defaultVideoDur = 1;
  {
    const AVRational rate =
        (original->avg_frame_rate.num > 0 && original->avg_frame_rate.den > 0)
            ? original->avg_frame_rate
            : original->r_frame_rate;
    if (rate.num > 0 && rate.den > 0) {
      defaultVideoDur = std::max<int64_t>(
          1, av_rescale_q(1, av_inv_q(rate), original->time_base));
    }
  }

  // Declared before `output` so `output.format` closes AVIO before cleanup.
  StagedMediaOutput staged(spec.outPath, &limits.hooks);
  Encoder output;
  output.limits = &limits;
  output.stop = stop;
  output.maxOutputBytes = spec.maxOutputBytes;
  output.packet = newPacket();
  const char *fmtHint =
      spec.formatHint.empty() ? nullptr : spec.formatHint.c_str();
  output.format = outputFormat(fmtHint, staged.path());
  auto picture = avformat_new_stream(output.format.get(), nullptr);
  if (!picture)
    throw std::bad_alloc();
  check(avcodec_parameters_copy(picture->codecpar, original->codecpar));
  picture->codecpar->codec_tag = 0;
  picture->time_base = original->time_base;
  picture->avg_frame_rate = original->avg_frame_rate;
  picture->r_frame_rate = original->r_frame_rate;
  auto codec = limits.encoder(spec.codec);
  output.codec = codecFor(codec);
  output.codec->sample_rate = spec.sampleRate;
  output.codec->sample_fmt = spec.sampleFmt;
  if (!spec.channelLayout.empty()) {
    check(av_channel_layout_from_string(&output.codec->ch_layout,
                                        spec.channelLayout.c_str()));
  } else {
    av_channel_layout_default(&output.codec->ch_layout, spec.channels);
  }
  output.codec->time_base = {1, output.codec->sample_rate};
  output.codec->bit_rate = 192000;
  if (output.format->oformat->flags & AVFMT_GLOBALHEADER)
    output.codec->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
  check(avcodec_open2(output.codec.get(), codec, nullptr));
  output.stream = avformat_new_stream(output.format.get(), nullptr);
  if (!output.stream)
    throw std::bad_alloc();
  output.stream->time_base = output.codec->time_base;
  check(avcodec_parameters_from_context(output.stream->codecpar,
                                        output.codec.get()));
  Filter audio;
  audio.init(limits, stop, spec.filter);
  if (output.codec->frame_size)
    av_buffersink_set_frame_size(audio.sink, output.codec->frame_size);
  check(avio_open(&output.format->pb, staged.path().c_str(), AVIO_FLAG_WRITE));
  Dictionary muxerDictionary;
  auto &muxerOpts = muxerDictionary.value;
  for (const auto &[key, value] : spec.muxerOptions)
    av_dict_set(&muxerOpts, key.c_str(), value.c_str(), 0);
  check(avformat_write_header(output.format.get(), &muxerOpts));

  const bool variableAudioFrameSize =
      (output.codec->codec != nullptr &&
       (static_cast<unsigned>(output.codec->codec->capabilities) &
        static_cast<unsigned>(AV_CODEC_CAP_VARIABLE_FRAME_SIZE)) != 0u) ||
      output.codec->frame_size <= 0;

  bool videoDone = false;
  bool audioDone = false;
  bool videoHasEmitted = false;
  bool audioHasEmitted = false;
  int64_t videoMaxEndUs = 0;
  int64_t audioMaxEndUs = 0;
  int64_t videoLastTimeUs = 0;
  int64_t nextAudioPts = 0;
  bool hasAudioPts = false;
  std::optional<int64_t> shortestEndUs;
  const std::optional<int64_t> maxDurationUs =
      spec.maxDurationSec.has_value()
          ? std::optional<int64_t>(secondsToPts(
                std::max(0.0, *spec.maxDurationSec), AV_TIME_BASE_Q))
          : std::nullopt;
  size_t frames = 0;

  // Pending uncommitted video packet and decode-order reorder lookahead buffer.
  Packet pendingVideo;
  int64_t pendingVideoTimeUs = 0;
  int64_t pendingVideoDtsUs = 0;
  int64_t pendingVideoEndUs = 0;
  bool hasPendingVideo = false;
  std::deque<Packet> deferredVideo;

  // Pending uncommitted audio frame and consumed sample offset (ASTRA-R4-GR-1).
  Frame pendingAudio;
  int pendingAudioOffset = 0;
  int64_t pendingAudioSamplePts = 0;
  int64_t pendingAudioStartUs = 0;
  int64_t pendingAudioEndUs = 0;

  auto effectiveLimitUs = [&]() -> std::optional<int64_t> {
    std::optional<int64_t> limit = maxDurationUs;
    if (spec.shortest && shortestEndUs.has_value()) {
      if (!limit.has_value() || *shortestEndUs < *limit)
        limit = shortestEndUs;
    }
    return limit;
  };

  auto tightenShortest = [&](int64_t endUs) {
    if (!spec.shortest)
      return;
    const int64_t clamped = std::max<int64_t>(0, endUs);
    if (!shortestEndUs.has_value() || clamped < *shortestEndUs)
      shortestEndUs = clamped;
  };

  auto checkFrameQuota = [&]() {
    stop.check();
    if (++frames > limits.maxFrames * 4)
      throw std::runtime_error("native media mux packet quota exceeded");
  };

  auto fillVideo = [&]() {
    while (!videoDone && !hasPendingVideo) {
      checkFrameQuota();
      int r = av_read_frame(video.format.get(), video.packet.get());
      if (r == AVERROR_EOF) {
        deferredVideo.clear();
        videoDone = true;
        tightenShortest(videoHasEmitted ? videoMaxEndUs : 0);
        return;
      }
      check(r);
      PacketUnref unref(video.packet.get());
      if (video.packet->stream_index != video.stream)
        continue;
      if (video.packet->pts != AV_NOPTS_VALUE)
        video.packet->pts = checkedSubI64(video.packet->pts, videoOriginPts);
      if (video.packet->dts != AV_NOPTS_VALUE)
        video.packet->dts = checkedSubI64(video.packet->dts, videoOriginPts);
      const int64_t pktTs = video.packet->pts != AV_NOPTS_VALUE
                                ? video.packet->pts
                                : video.packet->dts;
      const int64_t pktDts = video.packet->dts != AV_NOPTS_VALUE
                                 ? video.packet->dts
                                 : video.packet->pts;
      const int64_t pktDur = video.packet->duration > 0 ? video.packet->duration
                                                        : defaultVideoDur;
      const int64_t pktUs =
          pktTs != AV_NOPTS_VALUE
              ? av_rescale_q(pktTs, original->time_base, AV_TIME_BASE_Q)
              : videoLastTimeUs;
      const int64_t pktDtsUs =
          pktDts != AV_NOPTS_VALUE
              ? av_rescale_q(pktDts, original->time_base, AV_TIME_BASE_Q)
              : pktUs;
      const int64_t pktEndUs =
          pktTs != AV_NOPTS_VALUE
              ? av_rescale_q(checkedAddI64(pktTs, pktDur), original->time_base,
                             AV_TIME_BASE_Q)
              : pktUs;
      const std::optional<int64_t> limitUs = effectiveLimitUs();
      if (limitUs.has_value() && pktTs != AV_NOPTS_VALUE &&
          pktUs >= *limitUs - 1) {
        Packet saved = newPacket();
        av_packet_move_ref(saved.get(), video.packet.get());
        deferredVideo.push_back(std::move(saved));
        const bool pastDts =
            pktDts == AV_NOPTS_VALUE || pktDtsUs >= *limitUs - 1;
        if ((pastDts && deferredVideo.size() >= maxReorder) ||
            deferredVideo.size() >= maxReorder * 2) {
          deferredVideo.clear();
          videoDone = true;
          return;
        }
        continue;
      }
      if (!deferredVideo.empty()) {
        throw std::runtime_error(
            "native media stream-copy boundary requires out-of-window "
            "reference frame; re-encode required");
      }
      pendingVideo = newPacket();
      av_packet_move_ref(pendingVideo.get(), video.packet.get());
      pendingVideoTimeUs = pktUs;
      pendingVideoDtsUs = pktDtsUs;
      pendingVideoEndUs = pktEndUs;
      hasPendingVideo = true;
      return;
    }
  };

  auto trimOrDropPendingAudio = [&]() -> bool {
    const std::optional<int64_t> limitUs = effectiveLimitUs();
    if (!pendingAudio || !limitUs.has_value())
      return false;
    const int64_t endSample =
        av_rescale_q(*limitUs, AV_TIME_BASE_Q, output.codec->time_base);
    const int remaining = pendingAudio->nb_samples - pendingAudioOffset;
    if (remaining <= 0 || pendingAudioSamplePts >= endSample) {
      pendingAudio.reset();
      pendingAudioOffset = 0;
      audioDone = true;
      output.send(nullptr);
      return true;
    }
    const int keep = int(std::min<int64_t>(
        remaining, endSample - pendingAudioSamplePts));
    if (keep <= 0) {
      pendingAudio.reset();
      pendingAudioOffset = 0;
      audioDone = true;
      output.send(nullptr);
      return true;
    }
    if (keep < remaining) {
      pendingAudio->nb_samples = pendingAudioOffset + keep;
      pendingAudioEndUs = av_rescale_q(pendingAudioSamplePts + keep,
                                       output.codec->time_base, AV_TIME_BASE_Q);
    }
    return false;
  };

  auto fillAudio = [&]() {
    if (audioDone || pendingAudio)
      return;
    checkFrameQuota();
    auto f = audio.next();
    if (!f) {
      audioDone = true;
      tightenShortest(audioHasEmitted ? audioMaxEndUs : 0);
      output.send(nullptr);
      return;
    }
    int64_t samplePts =
        f->pts != AV_NOPTS_VALUE
            ? av_rescale_q(f->pts, f->time_base, output.codec->time_base)
            : nextAudioPts;
    if (hasAudioPts && samplePts < nextAudioPts)
      samplePts = nextAudioPts;
    pendingAudio = std::move(f);
    pendingAudioOffset = 0;
    pendingAudioSamplePts = samplePts;
    pendingAudioStartUs =
        av_rescale_q(samplePts, output.codec->time_base, AV_TIME_BASE_Q);
    pendingAudioEndUs = av_rescale_q(samplePts + pendingAudio->nb_samples,
                                     output.codec->time_base, AV_TIME_BASE_Q);
    (void)trimOrDropPendingAudio();
  };

  auto emitVideo = [&]() {
    Packet toWrite = std::move(pendingVideo);
    hasPendingVideo = false;
    videoLastTimeUs = pendingVideoTimeUs;
    if (!videoHasEmitted || pendingVideoEndUs > videoMaxEndUs)
      videoMaxEndUs = pendingVideoEndUs;
    videoHasEmitted = true;
    av_packet_rescale_ts(toWrite.get(), original->time_base,
                         picture->time_base);
    toWrite->stream_index = picture->index;
    toWrite->pos = -1;
    check(av_interleaved_write_frame(output.format.get(), toWrite.get()));
    if (avio_tell(output.format->pb) > int64_t(maxBytes))
      throw std::runtime_error("native media output byte quota exceeded");
  };

  auto emitAudio = [&](int takeSamples) {
    const int remaining = pendingAudio->nb_samples - pendingAudioOffset;
    const int take = std::min(takeSamples, remaining);
    if (pendingAudioOffset == 0 && take == remaining) {
      Frame toSend = std::move(pendingAudio);
      pendingAudioOffset = 0;
      toSend->pts = pendingAudioSamplePts;
      hasAudioPts = true;
      nextAudioPts = pendingAudioSamplePts + take;
      if (!audioHasEmitted || pendingAudioEndUs > audioMaxEndUs)
        audioMaxEndUs = pendingAudioEndUs;
      audioHasEmitted = true;
      output.send(toSend.get());
    } else {
      Frame slice = frame();
      slice->format = pendingAudio->format;
      slice->sample_rate = pendingAudio->sample_rate;
      check(av_channel_layout_copy(&slice->ch_layout, &pendingAudio->ch_layout));
      slice->nb_samples = take;
      slice->pts = pendingAudioSamplePts;
      check(av_frame_get_buffer(slice.get(), 0));
      check(av_samples_copy(slice->extended_data, pendingAudio->extended_data,
                            0, pendingAudioOffset, take,
                            slice->ch_layout.nb_channels,
                            static_cast<AVSampleFormat>(slice->format)));
      const int64_t sliceEndPts = pendingAudioSamplePts + take;
      const int64_t sliceEndUs =
          av_rescale_q(sliceEndPts, output.codec->time_base, AV_TIME_BASE_Q);
      pendingAudioOffset += take;
      pendingAudioSamplePts = sliceEndPts;
      pendingAudioStartUs = sliceEndUs;
      if (pendingAudioOffset >= pendingAudio->nb_samples) {
        pendingAudio.reset();
        pendingAudioOffset = 0;
      }
      hasAudioPts = true;
      nextAudioPts = sliceEndPts;
      if (!audioHasEmitted || sliceEndUs > audioMaxEndUs)
        audioMaxEndUs = sliceEndUs;
      audioHasEmitted = true;
      output.send(slice.get());
    }
    const std::optional<int64_t> limitUs = effectiveLimitUs();
    if (!audioDone && !pendingAudio && limitUs.has_value()) {
      const int64_t endSample =
          av_rescale_q(*limitUs, AV_TIME_BASE_Q, output.codec->time_base);
      if (nextAudioPts >= endSample) {
        audioDone = true;
        output.send(nullptr);
      }
    }
  };

  while (!videoDone || !audioDone || hasPendingVideo || pendingAudio) {
    stop.check();
    fillVideo();
    fillAudio();

    bool recheck = false;
    const std::optional<int64_t> limitUs = effectiveLimitUs();
    if (hasPendingVideo && limitUs.has_value() &&
        pendingVideoTimeUs >= *limitUs - 1) {
      deferredVideo.push_back(std::move(pendingVideo));
      hasPendingVideo = false;
      const bool pastDts = pendingVideoDtsUs >= *limitUs - 1;
      if ((pastDts && deferredVideo.size() >= maxReorder) ||
          deferredVideo.size() >= maxReorder * 2) {
        deferredVideo.clear();
        videoDone = true;
      }
      recheck = true;
    }
    if (trimOrDropPendingAudio())
      recheck = true;
    if (recheck)
      continue;

    if (!hasPendingVideo && !pendingAudio)
      break;

    // Bound audio commitment by the confirmed video presentation interval when
    // shortest=true so a large audio frame (e.g. PCM asetnsamples=n=48000) can
    // never be committed past an undiscovered video EOF (ASTRA-R4-GR-1).
    if (spec.shortest && !videoDone && pendingAudio) {
      int64_t confirmedVideoEndUs = videoHasEmitted ? videoMaxEndUs : 0;
      if (hasPendingVideo &&
          (!videoHasEmitted || pendingVideoEndUs > confirmedVideoEndUs)) {
        confirmedVideoEndUs = pendingVideoEndUs;
      }
      if (pendingAudioEndUs > confirmedVideoEndUs) {
        if (hasPendingVideo && pendingVideoTimeUs <= pendingAudioStartUs) {
          emitVideo();
          continue;
        }
        if (variableAudioFrameSize &&
            confirmedVideoEndUs > pendingAudioStartUs) {
          const int64_t limitSample = av_rescale_q(
              confirmedVideoEndUs, AV_TIME_BASE_Q, output.codec->time_base);
          const int64_t canTake = limitSample - pendingAudioSamplePts;
          if (canTake > 0) {
            emitAudio(static_cast<int>(std::min<int64_t>(
                canTake, pendingAudio->nb_samples - pendingAudioOffset)));
            continue;
          }
        }
        if (hasPendingVideo) {
          emitVideo();
          continue;
        }
      }
    }

    if (hasPendingVideo &&
        (!pendingAudio || pendingVideoTimeUs <= pendingAudioStartUs)) {
      emitVideo();
    } else {
      emitAudio(pendingAudio->nb_samples - pendingAudioOffset);
    }
  }
  check(av_write_trailer(output.format.get()));
  if (avio_tell(output.format->pb) > int64_t(maxBytes))
    throw std::runtime_error("native media output byte quota exceeded");
  stop.check();
  check(avio_closep(&output.format->pb));
  staged.publish(stop);
}

// encodeAudio's inputs, resolved and checked on the worker.
// Thread affinity: created on the worker, moved into a MediaJob, read on the CPU lane.
struct AudioEncodeSpec {
  std::string outPath;
  std::string encoderName;
  std::string requestedCodec;
  std::string formatHint;
  AVSampleFormat sampleFmt = AV_SAMPLE_FMT_S16;
  int sampleRate = 48000;
  int channels = 2;
  std::string channelLayout;
  int64_t bitrate = 0;
  bool allowUncompressedPcm = false;
  size_t maxOutputBytes = 0;
  std::vector<std::string> forbiddenOutputPaths;
  FilterSpec filter;
};
const AVCodec *resolveAudioCodec(const Limits &limits,
                                 const std::string &requested,
                                 const std::string &outPath,
                                 AudioEncodeSpec &spec) {
  std::string key = requested;
  if (key.empty()) {
    auto dot = outPath.rfind('.');
    std::string ext = dot == std::string::npos ? "" : outPath.substr(dot + 1);
    std::transform(ext.begin(), ext.end(), ext.begin(),
                   [](unsigned char c) { return char(std::tolower(c)); });
    if (ext == "mp3")
      key = "mp3";
    else if (ext == "aac" || ext == "m4a")
      key = "aac";
    else if (ext == "opus" || ext == "ogg")
      key = "opus";
    else if (ext == "flac")
      key = "flac";
    else
      key = "wav";
  }
  spec.requestedCodec = key;
  int64_t defaultBitrate = 192000;
  if (key == "wav" || key == "pcm_s16le") {
    spec.encoderName = "pcm_s16le";
    spec.formatHint = "wav";
    spec.allowUncompressedPcm = true;
    defaultBitrate = 0;
  } else if (key == "mp3" || key == "libmp3lame") {
    spec.encoderName = "libmp3lame";
    spec.formatHint = "mp3";
    defaultBitrate = 192000;
  } else if (key == "opus" || key == "libopus") {
    spec.encoderName = "libopus";
    spec.formatHint = "";
    defaultBitrate = 128000;
  } else if (key == "flac") {
    spec.encoderName = "flac";
    spec.formatHint = "flac";
    defaultBitrate = 0;
  } else {
    // Handles aac, aac_at, and any other granted encoder by name.
    spec.encoderName = key;
    spec.formatHint = "";
    defaultBitrate = 192000;
  }
  if (spec.bitrate <= 0)
    spec.bitrate = defaultBitrate;
  if (!spec.allowUncompressedPcm &&
      !limits.encoders.contains(spec.encoderName) &&
      !limits.encoders.contains(key)) {
    throw std::runtime_error("native media codec is not granted: " +
                             spec.encoderName);
  }
  const AVCodec *codec = avcodec_find_encoder_by_name(spec.encoderName.c_str());
  if (!codec)
    throw std::runtime_error("native media encoder unavailable: " +
                             spec.encoderName);
  spec.sampleFmt = pickAudioSampleFormat(codec);
  return codec;
}
void encodeAudio(const Limits &limits, MediaStop stop,
                 const AudioEncodeSpec &spec) {
  for (const auto &inSpec : spec.filter.inputs) {
    if (sameMediaFileIdentity(inSpec.path, spec.outPath))
      throw std::runtime_error(
          "native media encodeAudio output cannot alias an input");
  }
  for (const auto &origPath : spec.forbiddenOutputPaths) {
    if (sameMediaFileIdentity(origPath, spec.outPath))
      throw std::runtime_error(
          "native media encodeAudio output cannot alias an input");
  }
  const AVCodec *codec = avcodec_find_encoder_by_name(spec.encoderName.c_str());
  if (!codec)
    throw std::runtime_error("native media encoder unavailable: " +
                             spec.encoderName);
  // Declared before `output` so `output.format` closes AVIO before cleanup.
  StagedMediaOutput staged(spec.outPath, &limits.hooks);
  Encoder output;
  output.limits = &limits;
  output.stop = stop;
  output.maxOutputBytes = spec.maxOutputBytes;
  output.packet = newPacket();
  {
    AVFormatContext *raw = nullptr;
    const char *hint = spec.formatHint.empty() ? nullptr : spec.formatHint.c_str();
    int r = avformat_alloc_output_context2(&raw, nullptr, hint,
                                           staged.path().c_str());
    if (r < 0 && !raw && spec.formatHint.empty()) {
      const char *fallback =
          (spec.encoderName == "aac" || spec.encoderName == "aac_at")
              ? "adts"
              : (spec.encoderName == "libopus" ? "ogg" : nullptr);
      if (fallback)
        r = avformat_alloc_output_context2(&raw, nullptr, fallback,
                                           staged.path().c_str());
    }
    output.format.reset(raw);
    check(r);
  }
  output.codec = codecFor(codec);
  output.codec->sample_rate = spec.sampleRate;
  output.codec->sample_fmt = spec.sampleFmt;
  if (!spec.channelLayout.empty()) {
    check(av_channel_layout_from_string(&output.codec->ch_layout,
                                        spec.channelLayout.c_str()));
  } else {
    av_channel_layout_default(&output.codec->ch_layout, spec.channels);
  }
  output.codec->time_base = {1, output.codec->sample_rate};
  output.codec->thread_count = 1;
  if (spec.bitrate > 0)
    output.codec->bit_rate = spec.bitrate;
  if (output.format->oformat->flags & AVFMT_GLOBALHEADER)
    output.codec->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
  check(avcodec_open2(output.codec.get(), codec, nullptr));
  output.stream = avformat_new_stream(output.format.get(), nullptr);
  if (!output.stream)
    throw std::bad_alloc();
  output.stream->time_base = output.codec->time_base;
  check(avcodec_parameters_from_context(output.stream->codecpar,
                                        output.codec.get()));
  Filter audio;
  audio.init(limits, stop, spec.filter);
  if (output.codec->frame_size > 0)
    av_buffersink_set_frame_size(audio.sink, output.codec->frame_size);
  check(avio_open(&output.format->pb, staged.path().c_str(), AVIO_FLAG_WRITE));
  check(avformat_write_header(output.format.get(), nullptr));
  int64_t nextPts = 0;
  bool hasPts = false;
  size_t frames = 0;
  for (;;) {
    stop.check();
    if (++frames > limits.maxFrames * 4)
      throw std::runtime_error("native media audio frame quota exceeded");
    auto f = audio.next();
    if (!f) {
      output.send(nullptr);
      break;
    }
    int64_t pts = f->pts != AV_NOPTS_VALUE
                      ? av_rescale_q(f->pts, f->time_base, output.codec->time_base)
                      : nextPts;
    if (hasPts && pts < nextPts)
      pts = nextPts;
    hasPts = true;
    f->pts = pts;
    nextPts = pts + f->nb_samples;
    output.send(f.get());
  }
  check(av_write_trailer(output.format.get()));
  if (avio_tell(output.format->pb) > int64_t(byteLimit(limits, spec.maxOutputBytes)))
    throw std::runtime_error("native media output byte quota exceeded");
  stop.check();
  check(avio_closep(&output.format->pb));
  staged.publish(stop);
}

// muxStreamCopy's inputs, resolved and checked on the worker.
// Thread affinity: created on the worker, moved into a MediaJob, read on the CPU lane.
struct StreamCopyInputSpec {
  std::string filePath;
  bool audio = false;
  int streamIndex = -1;
  double seekSec = 0.0;
  std::optional<ExactPts> seekExact;
  double toSec = -1.0; // < 0 means unset (read to EOF)
  std::optional<double> originSec;
};
// Full stream-copy mux job specification.
// Thread affinity: created on the worker, moved into a MediaJob, read on the CPU lane.
struct StreamCopySpec {
  std::vector<StreamCopyInputSpec> inputs;
  std::string outPath;
  std::string formatHint;
  std::vector<std::pair<std::string, std::string>> muxerOptions;
  bool shortest = false;
  std::optional<double> maxDurationSec;
  size_t maxOutputBytes = 0;
  std::vector<std::string> forbiddenOutputPaths;
};

// Resolved keyframe-aligned copy start preserving both seconds and exact
// stream-timebase ticks (ASTRA-R3-GR-7, ASTRA-R4-GR-3).
// Thread affinity: plain value type.
struct CopyStart {
  double startSec = 0.0;
  ExactPts exact;
};

// Resolves the keyframe-aligned copy start time (seconds + exact stream ticks
// relative to the container's shared origin) for a video stream so direct copy,
// B-frame re-encode fallback, and companion audio filters share one exact
// timeline without AV_TIME_BASE_Q rounding drift (ASTRA-R3-GR-7, ASTRA-R4-GR-3).
std::optional<CopyStart> resolveCopyStartSec(const Limits &limits,
                                             MediaStop stop,
                                             const std::string &filePath,
                                             double seekSec, int streamIndex) {
  Input in;
  in.open(limits, stop, filePath, false, 0, false, streamIndex);
  if (in.stream < 0)
    throw std::runtime_error("native media input has no video stream");
  AVStream *src = in.format->streams[in.stream];
  if (!(seekSec > 0.0))
    return CopyStart{0.0, ExactPts{0, src->time_base}};
  const int64_t fileOriginUs = sharedFileOriginUs(in.format.get());
  const int64_t originPts =
      av_rescale_q(fileOriginUs, AV_TIME_BASE_Q, src->time_base);
  const int64_t targetPts =
      checkedAddI64(originPts, secondsToPts(seekSec, src->time_base));
  check(av_seek_frame(in.format.get(), in.stream, targetPts,
                      AVSEEK_FLAG_BACKWARD));
  Packet pkt = newPacket();
  for (;;) {
    stop.check();
    const int r = av_read_frame(in.format.get(), pkt.get());
    if (r == AVERROR_EOF)
      return std::nullopt;
    check(r);
    if (pkt->stream_index != in.stream ||
        (static_cast<unsigned int>(pkt->flags) &
         static_cast<unsigned int>(AV_PKT_FLAG_KEY)) == 0U) {
      av_packet_unref(pkt.get());
      continue;
    }
    const int64_t keyTs = pkt->pts != AV_NOPTS_VALUE ? pkt->pts : pkt->dts;
    av_packet_unref(pkt.get());
    if (keyTs == AV_NOPTS_VALUE)
      return CopyStart{0.0, ExactPts{0, src->time_base}};
    const int64_t relPts =
        std::max<int64_t>(0, checkedSubI64(keyTs, originPts));
    const double exactSec = std::max(0.0, double(relPts) * av_q2d(src->time_base));
    return CopyStart{exactSec, ExactPts{relPts, src->time_base}};
  }
}

void muxStreamCopy(const Limits &limits, MediaStop stop,
                   const StreamCopySpec &spec) {
  for (const auto &item : spec.inputs) {
    const double effSeek = item.seekSec > 0.0 ? item.seekSec : 0.0;
    if (item.toSec >= 0.0 && item.toSec <= effSeek) {
      throw std::runtime_error(
          "RangeError: native media toSec must be greater than seekSec");
    }
    if (sameMediaFileIdentity(item.filePath, spec.outPath)) {
      throw std::runtime_error(
          "native media muxStreamCopy output cannot alias an input");
    }
  }
  for (const auto &origPath : spec.forbiddenOutputPaths) {
    if (sameMediaFileIdentity(origPath, spec.outPath)) {
      throw std::runtime_error(
          "native media muxStreamCopy output cannot alias an input");
    }
  }

  // Per-stream demux/trim/reorder state for muxStreamCopy.
  // Thread affinity: the CPU lane thread running this muxStreamCopy job.
  struct StreamState {
    std::unique_ptr<Input> input;
    // Owned by `out`.
    AVStream *outStream = nullptr;
    Packet pending;
    // Decode-order reorder buffer for video packets arriving with PTS >= cutoff
    // while DTS < cutoff: if a later in-window B-frame depends on them, this
    // exact stream-copy boundary cannot hide the out-of-window reference in
    // standard containers and is rejected so callers can re-encode the boundary
    // (ASTRA-R2-GR-6).
    std::deque<Packet> deferred;
    size_t maxReorder = 16;
    bool done = false;
    bool hasReady = false;
    bool audio = false;
    bool hasWindow = false;
    bool hasEndPts = false;
    bool hasEmitted = false;
    double seekSec = 0.0;
    std::optional<ExactPts> seekExact;
    double toSec = -1.0;
    double actualStartSec = 0.0;
    // Shared output-timeline cursor in seconds for the uncommitted ready packet
    // (separated from decoder reorder lookahead, ASTRA-R2-GR-5, ASTRA-R3-GR-5).
    double curTime = 0.0;
    int64_t fileOriginUs = 0;
    int64_t originPts = 0;
    int64_t basePts = AV_NOPTS_VALUE;
    int64_t endPts = AV_NOPTS_VALUE;
    int64_t epsPts = 0;
    int64_t defaultDur = 1;
    int64_t maxEndOutUs = 0;
    int64_t lastOutDts = AV_NOPTS_VALUE;
  };
  const size_t maxBytes = byteLimit(limits, spec.maxOutputBytes);
  const char *fmtHint =
      spec.formatHint.empty() ? nullptr : spec.formatHint.c_str();
  // Declared before `out` so `out` closes its AVIO handle before any failure
  // cleanup removes the staged file.
  StagedMediaOutput staged(spec.outPath, &limits.hooks);
  OutputFormat out = outputFormat(fmtHint, staged.path());
  std::vector<StreamState> streams;
  streams.reserve(spec.inputs.size());

  // Pass 1: open every input and compute a single shared file origin (in
  // AV_TIME_BASE_Q) per distinct input file so streams copied from the same
  // container preserve intentional relative delays (e.g. 500 ms audio offset).
  std::map<std::string, int64_t> fileOriginsUs;
  for (const auto &item : spec.inputs) {
    stop.check();
    auto in = std::make_unique<Input>();
    in->open(limits, stop, item.filePath, item.audio, 0, false,
             item.streamIndex, item.originSec);
    if (in->stream < 0)
      throw std::runtime_error(
          std::string("native media muxStreamCopy input has no ") +
          (item.audio ? "audio" : "video") + " stream");
    AVStream *src = in->format->streams[in->stream];
    AVStream *dst = avformat_new_stream(out.get(), nullptr);
    if (!dst)
      throw std::bad_alloc();
    check(avcodec_parameters_copy(dst->codecpar, src->codecpar));
    dst->codecpar->codec_tag = 0;
    dst->time_base = src->time_base;
    dst->avg_frame_rate = src->avg_frame_rate;
    dst->r_frame_rate = src->r_frame_rate;

    if (!item.originSec.has_value()) {
      const int64_t fOrigin = sharedFileOriginUs(in->format.get());
      auto it = fileOriginsUs.find(item.filePath);
      if (it == fileOriginsUs.end())
        fileOriginsUs[item.filePath] = fOrigin;
      else
        it->second = std::min(it->second, fOrigin);
    }

    StreamState st;
    st.input = std::move(in);
    st.outStream = dst;
    st.audio = item.audio;
    st.seekSec = item.seekSec > 0.0 ? item.seekSec : 0.0;
    st.seekExact = item.seekExact;
    st.toSec = item.toSec;
    st.hasWindow = st.seekSec > 0.0 ||
                   (st.seekExact.has_value() && st.seekExact->pts > 0) ||
                   st.toSec >= 0.0;
    st.maxReorder = static_cast<size_t>(
                        std::clamp(src->codecpar->video_delay, 0, 16)) +
                    16;
    st.epsPts = std::max<int64_t>(
        0, av_rescale_q(1, AVRational{1, 1000000}, src->time_base));
    if (st.audio) {
      if (src->codecpar->frame_size > 0 && src->codecpar->sample_rate > 0) {
        st.defaultDur = std::max<int64_t>(
            1, av_rescale_q(src->codecpar->frame_size,
                            AVRational{1, src->codecpar->sample_rate},
                            src->time_base));
      }
    } else {
      const AVRational rate =
          (src->avg_frame_rate.num > 0 && src->avg_frame_rate.den > 0)
              ? src->avg_frame_rate
              : src->r_frame_rate;
      if (rate.num > 0 && rate.den > 0) {
        st.defaultDur = std::max<int64_t>(
            1, av_rescale_q(1, av_inv_q(rate), src->time_base));
      }
    }
    streams.push_back(std::move(st));
  }

  for (size_t i = 0; i < streams.size(); ++i) {
    if (spec.inputs[i].originSec.has_value()) {
      streams[i].fileOriginUs =
          secondsToPts(std::max(0.0, *spec.inputs[i].originSec), AV_TIME_BASE_Q);
    } else {
      auto it = fileOriginsUs.find(spec.inputs[i].filePath);
      if (it != fileOriginsUs.end()) {
        streams[i].fileOriginUs = it->second;
      } else if (streams[i].input->format->start_time != AV_NOPTS_VALUE) {
        streams[i].fileOriginUs = streams[i].input->format->start_time;
      } else {
        streams[i].fileOriginUs = 0;
      }
    }
    AVStream *src = streams[i].input->format->streams[streams[i].input->stream];
    streams[i].originPts =
        av_rescale_q(streams[i].fileOriginUs, AV_TIME_BASE_Q, src->time_base);
  }

  // Pass 2: resolve keyframe-aligned relative start timestamps in each video
  // stream's exact time base so companion copied audio tracks from the same
  // input share the exact window start and end without microsecond drift
  // (ASTRA-R4-GR-3).
  struct VideoKeyStart {
    std::string filePath;
    double requestedSeekSec = 0.0;
    ExactPts exact;
    double actualStartSec = 0.0;
  };
  std::vector<VideoKeyStart> videoKeyStarts;
  for (size_t i = 0; i < streams.size(); ++i) {
    auto &st = streams[i];
    if (st.audio || !st.hasWindow)
      continue;
    AVStream *src = st.input->format->streams[st.input->stream];
    const int64_t fileOriginPts = st.originPts;
    const int64_t seekOffsetPts =
        st.seekExact.has_value()
            ? std::max<int64_t>(0, av_rescale_q(st.seekExact->pts,
                                                st.seekExact->timeBase,
                                                src->time_base))
            : (st.seekSec > 0.0 ? secondsToPts(st.seekSec, src->time_base) : 0);
    if (seekOffsetPts > 0) {
      const int64_t targetPts = checkedAddI64(fileOriginPts, seekOffsetPts);
      check(av_seek_frame(st.input->format.get(), st.input->stream, targetPts,
                          AVSEEK_FLAG_BACKWARD));
      Packet pkt = newPacket();
      int64_t relKeyPts = 0;
      for (;;) {
        stop.check();
        const int r = av_read_frame(st.input->format.get(), pkt.get());
        if (r == AVERROR_EOF) {
          st.done = true;
          break;
        }
        check(r);
        if (pkt->stream_index != st.input->stream ||
            (static_cast<unsigned int>(pkt->flags) &
             static_cast<unsigned int>(AV_PKT_FLAG_KEY)) == 0U) {
          av_packet_unref(pkt.get());
          continue;
        }
        const int64_t keyTs =
            pkt->pts != AV_NOPTS_VALUE ? pkt->pts : pkt->dts;
        if (keyTs != AV_NOPTS_VALUE) {
          st.basePts = keyTs;
          relKeyPts = std::max<int64_t>(0, checkedSubI64(keyTs, fileOriginPts));
          st.actualStartSec =
              std::max(0.0, double(relKeyPts) * av_q2d(src->time_base));
        } else {
          st.basePts = fileOriginPts;
          relKeyPts = 0;
          st.actualStartSec = 0.0;
        }
        st.pending = std::move(pkt);
        break;
      }
      videoKeyStarts.push_back(VideoKeyStart{
          spec.inputs[i].filePath, st.seekSec,
          ExactPts{relKeyPts, src->time_base}, st.actualStartSec});
    } else {
      st.basePts = fileOriginPts;
      st.actualStartSec = 0.0;
      videoKeyStarts.push_back(VideoKeyStart{
          spec.inputs[i].filePath, 0.0, ExactPts{0, src->time_base}, 0.0});
    }
    st.originPts = st.basePts;
    if (st.toSec >= 0.0) {
      st.endPts =
          checkedAddI64(fileOriginPts, secondsToPts(st.toSec, src->time_base));
      st.hasEndPts = true;
    }
  }

  for (size_t i = 0; i < streams.size(); ++i) {
    auto &st = streams[i];
    if (!st.audio || !st.hasWindow)
      continue;
    AVStream *src = st.input->format->streams[st.input->stream];
    const int64_t fileOriginPts = st.originPts;
    int64_t relOffsetPts =
        st.seekExact.has_value()
            ? std::max<int64_t>(0, av_rescale_q(st.seekExact->pts,
                                                st.seekExact->timeBase,
                                                src->time_base))
            : (st.seekSec > 0.0 ? secondsToPts(st.seekSec, src->time_base) : 0);
    double effectiveSeek = st.seekSec;
    for (const auto &vk : videoKeyStarts) {
      if (vk.filePath == spec.inputs[i].filePath &&
          std::abs(vk.requestedSeekSec - st.seekSec) < 1e-9) {
        relOffsetPts = std::max<int64_t>(
            0, av_rescale_q(vk.exact.pts, vk.exact.timeBase, src->time_base));
        effectiveSeek = vk.actualStartSec;
        break;
      }
    }
    st.actualStartSec = effectiveSeek;
    st.basePts = checkedAddI64(fileOriginPts, relOffsetPts);
    st.originPts = st.basePts;
    if (relOffsetPts > 0) {
      check(av_seek_frame(st.input->format.get(), st.input->stream, st.basePts,
                          AVSEEK_FLAG_BACKWARD));
    }
    if (st.toSec >= 0.0) {
      st.endPts =
          checkedAddI64(fileOriginPts, secondsToPts(st.toSec, src->time_base));
      st.hasEndPts = true;
    }
  }

  // Initialize each stream's shared-output-timeline cursor from its actual
  // start offset relative to the shared origin so delayed tracks (e.g. audio
  // starting at 500 ms) are scheduled on the shared clock from packet 0.
  for (auto &st : streams) {
    AVStream *src = st.input->format->streams[st.input->stream];
    if (src->start_time != AV_NOPTS_VALUE) {
      const int64_t relStart = checkedSubI64(src->start_time, st.originPts);
      const double startSec = double(relStart) * av_q2d(src->time_base);
      if (std::isfinite(startSec) && startSec > 0.0)
        st.curTime = startSec;
    }
  }

  check(avio_open(&out->pb, staged.path().c_str(), AVIO_FLAG_WRITE));
  Dictionary muxerDictionary;
  auto &muxerOpts = muxerDictionary.value;
  for (const auto &[key, value] : spec.muxerOptions)
    av_dict_set(&muxerOpts, key.c_str(), value.c_str(), 0);
  check(avformat_write_header(out.get(), &muxerOpts));

  // Shared earliest stream end (in output-timeline microseconds) when
  // `spec.shortest` applies. Establish any known finite `toSec` cutoffs BEFORE
  // reading packets so decoder lookahead can never let companion tracks advance
  // past a known video cutoff (ASTRA-R2-GR-5, ASTRA-R3-GR-5).
  std::optional<int64_t> shortestLimitUs;
  auto tightenShortest = [&](int64_t endOutUs) {
    if (!spec.shortest)
      return;
    const int64_t clamped = std::max<int64_t>(0, endOutUs);
    if (!shortestLimitUs.has_value() || clamped < *shortestLimitUs)
      shortestLimitUs = clamped;
  };
  if (spec.shortest) {
    for (const auto &st : streams) {
      if (st.done) {
        tightenShortest(0);
      } else if (st.hasEndPts) {
        AVStream *src = st.input->format->streams[st.input->stream];
        const int64_t cutoffOutUs = av_rescale_q(
            checkedSubI64(st.endPts, st.originPts), src->time_base,
            AV_TIME_BASE_Q);
        tightenShortest(cutoffOutUs);
      }
    }
  }

  // Explicit output duration cap (e.g. resolved copy window duration) enforced
  // across ALL streams independently of `spec.shortest` (ASTRA-R4-GR-4).
  const std::optional<int64_t> maxDurationUs =
      spec.maxDurationSec.has_value()
          ? std::optional<int64_t>(secondsToPts(
                std::max(0.0, *spec.maxDurationSec), AV_TIME_BASE_Q))
          : std::nullopt;

  auto effectiveEndPtsFor = [&](const StreamState &st) -> std::optional<int64_t> {
    AVStream *src = st.input->format->streams[st.input->stream];
    std::optional<int64_t> limit;
    if (st.hasEndPts)
      limit = st.endPts;
    if (maxDurationUs.has_value()) {
      const int64_t durPts = checkedAddI64(
          st.originPts,
          av_rescale_q(*maxDurationUs, AV_TIME_BASE_Q, src->time_base));
      if (!limit.has_value() || durPts < *limit)
        limit = durPts;
    }
    if (spec.shortest && shortestLimitUs.has_value()) {
      const int64_t shortPts = checkedAddI64(
          st.originPts,
          av_rescale_q(*shortestLimitUs, AV_TIME_BASE_Q, src->time_base));
      if (!limit.has_value() || shortPts < *limit)
        limit = shortPts;
    }
    return limit;
  };

  auto emitPacket = [&](StreamState &st, AVPacket *pkt) {
    AVStream *src = st.input->format->streams[st.input->stream];
    const int64_t origPts = pkt->pts != AV_NOPTS_VALUE ? pkt->pts : pkt->dts;
    const int64_t pktDur = pkt->duration > 0 ? pkt->duration : st.defaultDur;
    if (origPts != AV_NOPTS_VALUE) {
      const int64_t relEnd =
          checkedAddI64(checkedSubI64(origPts, st.originPts), pktDur);
      const int64_t endUs =
          av_rescale_q(relEnd, src->time_base, AV_TIME_BASE_Q);
      if (!st.hasEmitted || endUs > st.maxEndOutUs)
        st.maxEndOutUs = endUs;
    }
    st.hasEmitted = true;

    if (st.hasWindow && st.basePts != AV_NOPTS_VALUE) {
      if (pkt->pts != AV_NOPTS_VALUE)
        pkt->pts = checkedSubI64(pkt->pts, st.basePts);
      if (pkt->dts != AV_NOPTS_VALUE)
        pkt->dts = checkedSubI64(pkt->dts, st.basePts);
    } else if (st.originPts != 0) {
      if (pkt->pts != AV_NOPTS_VALUE)
        pkt->pts = checkedSubI64(pkt->pts, st.originPts);
      if (pkt->dts != AV_NOPTS_VALUE)
        pkt->dts = checkedSubI64(pkt->dts, st.originPts);
    }
    av_packet_rescale_ts(pkt, src->time_base, st.outStream->time_base);
    if (st.hasWindow && pkt->dts != AV_NOPTS_VALUE) {
      if (st.lastOutDts != AV_NOPTS_VALUE && pkt->dts <= st.lastOutDts) {
        const int64_t nextDts = checkedAddI64(st.lastOutDts, 1);
        const int64_t delta = checkedSubI64(nextDts, pkt->dts);
        pkt->dts = nextDts;
        if (pkt->pts != AV_NOPTS_VALUE && pkt->pts < pkt->dts)
          pkt->pts = checkedAddI64(pkt->pts, delta);
      }
      if (pkt->pts != AV_NOPTS_VALUE && pkt->pts < pkt->dts)
        pkt->pts = pkt->dts;
      st.lastOutDts = pkt->dts;
    }
    pkt->stream_index = st.outStream->index;
    pkt->pos = -1;
    check(av_interleaved_write_frame(out.get(), pkt));
    if (avio_tell(out->pb) > int64_t(maxBytes))
      throw std::runtime_error("native media output byte quota exceeded");
  };

  size_t packets = 0;
  // Populates `st.pending` with the next uncommitted in-window packet, running
  // any video reorder lookahead completely locally without advancing `st.curTime`
  // past the committed presentation timeline (ASTRA-R3-GR-5).
  auto fillReady = [&](StreamState &st) {
    AVStream *src = st.input->format->streams[st.input->stream];
    while (!st.done && !st.hasReady) {
      stop.check();
      if (++packets > limits.maxFrames * 4)
        throw std::runtime_error("native media mux packet quota exceeded");
      Packet ownedPending;
      AVPacket *pkt = nullptr;
      if (st.pending) {
        ownedPending = std::move(st.pending);
        pkt = ownedPending.get();
      } else {
        const int r =
            av_read_frame(st.input->format.get(), st.input->packet.get());
        if (r == AVERROR_EOF) {
          st.deferred.clear();
          st.done = true;
          tightenShortest(st.hasEmitted ? st.maxEndOutUs : 0);
          return;
        }
        check(r);
        pkt = st.input->packet.get();
      }
      PacketUnref unref(pkt);
      if (pkt->stream_index != st.input->stream)
        continue;

      const int64_t pktPts = pkt->pts != AV_NOPTS_VALUE ? pkt->pts : pkt->dts;
      if (st.hasWindow) {
        if (st.audio && st.basePts != AV_NOPTS_VALUE &&
            pktPts != AV_NOPTS_VALUE &&
            pktPts < checkedSubI64(st.basePts, st.epsPts)) {
          continue;
        }
        if (!st.audio && st.basePts != AV_NOPTS_VALUE &&
            pkt->pts != AV_NOPTS_VALUE &&
            pkt->pts < checkedSubI64(st.basePts, st.epsPts)) {
          continue;
        }
      }

      const std::optional<int64_t> effEndPts = effectiveEndPtsFor(st);
      if (effEndPts.has_value() && pktPts != AV_NOPTS_VALUE &&
          pktPts >= checkedSubI64(*effEndPts, st.epsPts)) {
        const int64_t cutoffOutUs = av_rescale_q(
            checkedSubI64(*effEndPts, st.originPts), src->time_base,
            AV_TIME_BASE_Q);
        tightenShortest(cutoffOutUs);
        if (st.audio) {
          st.done = true;
          return;
        }
        Packet saved = newPacket();
        av_packet_move_ref(saved.get(), pkt);
        const int64_t rawDts =
            saved->dts != AV_NOPTS_VALUE ? saved->dts : saved->pts;
        st.deferred.push_back(std::move(saved));
        const bool pastDts =
            rawDts == AV_NOPTS_VALUE || rawDts >= *effEndPts;
        if ((pastDts && st.deferred.size() >= st.maxReorder) ||
            st.deferred.size() >= st.maxReorder * 2) {
          st.deferred.clear();
          st.done = true;
          return;
        }
        continue;
      }

      if (!st.audio && !st.deferred.empty()) {
        throw std::runtime_error(
            "native media stream-copy boundary requires out-of-window "
            "reference frame; re-encode required");
      }

      if (pktPts != AV_NOPTS_VALUE) {
        const double ptsSec =
            double(checkedSubI64(pktPts, st.originPts)) * av_q2d(src->time_base);
        if (std::isfinite(ptsSec))
          st.curTime = ptsSec;
      }
      st.pending = newPacket();
      av_packet_move_ref(st.pending.get(), pkt);
      st.hasReady = true;
      return;
    }
  };

  for (;;) {
    stop.check();
    for (auto &st : streams) {
      if (!st.done && !st.hasReady)
        fillReady(st);
    }
    bool recheck = false;
    for (auto &st : streams) {
      if (!st.done && st.hasReady) {
        const std::optional<int64_t> effEndPts = effectiveEndPtsFor(st);
        const int64_t pktPts =
            st.pending->pts != AV_NOPTS_VALUE ? st.pending->pts : st.pending->dts;
        if (effEndPts.has_value() && pktPts != AV_NOPTS_VALUE &&
            pktPts >= checkedSubI64(*effEndPts, st.epsPts)) {
          st.hasReady = false;
          recheck = true;
        }
      }
    }
    if (recheck)
      continue;

    size_t best = SIZE_MAX;
    for (size_t i = 0; i < streams.size(); ++i) {
      if (streams[i].done || !streams[i].hasReady)
        continue;
      if (best == SIZE_MAX || streams[i].curTime < streams[best].curTime)
        best = i;
    }
    if (best == SIZE_MAX)
      break;
    auto &st = streams[best];
    Packet toEmit = std::move(st.pending);
    st.hasReady = false;
    emitPacket(st, toEmit.get());
  }
  check(av_write_trailer(out.get()));
  if (avio_tell(out->pb) > int64_t(maxBytes))
    throw std::runtime_error("native media output byte quota exceeded");
  stop.check();
  check(avio_closep(&out->pb));
  staged.publish(stop);
}

// concatCopy's inputs, resolved and checked on the worker.
// Thread affinity: created on the worker, moved into a MediaJob, read on the lane.
struct ConcatCopySpec {
  std::vector<std::string> inputPaths;
  std::string outPath;
  std::string formatHint;
  size_t maxOutputBytes = 0;
};
int64_t defaultPacketDuration(const AVStream *src, const AVStream *dst,
                              bool isAudio) {
  int64_t dur = 0;
  if (isAudio) {
    if (src->codecpar->frame_size > 0 && src->codecpar->sample_rate > 0) {
      dur = av_rescale_q(src->codecpar->frame_size,
                         AVRational{1, src->codecpar->sample_rate},
                         dst->time_base);
    }
  } else {
    const AVRational rate =
        (src->avg_frame_rate.num > 0 && src->avg_frame_rate.den > 0)
            ? src->avg_frame_rate
            : src->r_frame_rate;
    if (rate.num > 0 && rate.den > 0) {
      dur = av_rescale_q(1, av_inv_q(rate), dst->time_base);
    }
  }
  return std::max<int64_t>(1, dur);
}
void validateCompatibleStream(const AVCodecParameters *expected,
                              const AVCodecParameters *actual, bool isAudio) {
#ifdef AV_PROFILE_UNKNOWN
  constexpr int kProfileUnknown = AV_PROFILE_UNKNOWN;
#else
  constexpr int kProfileUnknown = FF_PROFILE_UNKNOWN;
#endif
  if (actual->codec_id != expected->codec_id) {
    throw std::runtime_error(
        std::string("native media concatCopy incompatible ") +
        (isAudio ? "audio" : "video") + " codec");
  }
  if (expected->profile != kProfileUnknown &&
      actual->profile != kProfileUnknown &&
      actual->profile != expected->profile) {
    throw std::runtime_error(
        std::string("native media concatCopy incompatible ") +
        (isAudio ? "audio" : "video") + " profile");
  }
  if (actual->extradata_size != expected->extradata_size ||
      (expected->extradata_size > 0 &&
       (!expected->extradata || !actual->extradata ||
        std::memcmp(expected->extradata, actual->extradata,
                    static_cast<size_t>(expected->extradata_size)) != 0))) {
    throw std::runtime_error(
        std::string("native media concatCopy incompatible ") +
        (isAudio ? "audio" : "video") + " codec configuration (extradata)");
  }
  if (isAudio) {
    if (actual->sample_rate != expected->sample_rate ||
        actual->ch_layout.nb_channels != expected->ch_layout.nb_channels ||
        av_channel_layout_compare(&expected->ch_layout, &actual->ch_layout) != 0 ||
        (expected->format != AV_SAMPLE_FMT_NONE &&
         actual->format != AV_SAMPLE_FMT_NONE &&
         actual->format != expected->format)) {
      throw std::runtime_error(
          "native media concatCopy incompatible audio parameters");
    }
  } else {
    if (actual->width != expected->width ||
        actual->height != expected->height ||
        (expected->format != AV_PIX_FMT_NONE &&
         actual->format != AV_PIX_FMT_NONE &&
         actual->format != expected->format)) {
      throw std::runtime_error(
          "native media concatCopy incompatible video parameters");
    }
  }
}
// Join compatible input containers sequentially at the packet level without
// decoding or re-encoding.
void concatCopy(const Limits &limits, MediaStop stop,
                const ConcatCopySpec &spec) {
  if (spec.inputPaths.empty())
    throw std::runtime_error("native media concatCopy requires inputPaths");
  for (const auto &inputPath : spec.inputPaths) {
    if (sameMediaFileIdentity(inputPath, spec.outPath)) {
      throw std::runtime_error(
          "native media concatCopy output cannot alias an input");
    }
  }

  // Pass 1: validate ALL input segments (0..N-1) BEFORE creating or opening
  // any output file so incompatible segments never truncate an existing target.
  InputFormat firstIn = openDemuxer(limits, stop, spec.inputPaths.front());
  const int firstVideo = av_find_best_stream(firstIn.get(), AVMEDIA_TYPE_VIDEO,
                                             -1, -1, nullptr, 0);
  const int firstAudio = av_find_best_stream(firstIn.get(), AVMEDIA_TYPE_AUDIO,
                                             -1, -1, nullptr, 0);
  if (firstVideo < 0 && firstAudio < 0)
    throw std::runtime_error(
        "native media concatCopy input has no video or audio stream");
  const AVCodecParameters *expectedVideo =
      firstVideo >= 0 ? firstIn->streams[firstVideo]->codecpar : nullptr;
  const AVCodecParameters *expectedAudio =
      firstAudio >= 0 ? firstIn->streams[firstAudio]->codecpar : nullptr;

  for (size_t segIndex = 1; segIndex < spec.inputPaths.size(); ++segIndex) {
    stop.check();
    InputFormat probeIn = openDemuxer(limits, stop, spec.inputPaths[segIndex]);
    const int probeVideo = av_find_best_stream(
        probeIn.get(), AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
    const int probeAudio = av_find_best_stream(
        probeIn.get(), AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
    if ((expectedVideo != nullptr) != (probeVideo >= 0))
      throw std::runtime_error(
          "native media concatCopy inputs have mismatched video streams");
    if ((expectedAudio != nullptr) != (probeAudio >= 0))
      throw std::runtime_error(
          "native media concatCopy inputs have mismatched audio streams");
    if (expectedVideo != nullptr) {
      validateCompatibleStream(expectedVideo,
                               probeIn->streams[probeVideo]->codecpar, false);
    }
    if (expectedAudio != nullptr) {
      validateCompatibleStream(expectedAudio,
                               probeIn->streams[probeAudio]->codecpar, true);
    }
  }

  const size_t maxBytes = byteLimit(limits, spec.maxOutputBytes);
  const char *fmtHint =
      spec.formatHint.empty() ? nullptr : spec.formatHint.c_str();
  // Declared before `out` so `out` closes its AVIO handle before any failure
  // cleanup unlinks the sibling staging file.
  StagedMediaOutput staged(spec.outPath, &limits.hooks);
  OutputFormat out = outputFormat(fmtHint, staged.path());

  // Output track state across segments in concatCopy.
  // Thread affinity: the CPU lane thread running this concatCopy job.
  struct OutTrack {
    // Owned by `out`.
    AVStream *stream = nullptr;
    bool audio = false;
    int64_t lastDts = AV_NOPTS_VALUE;
    int64_t lastDuration = 0;
  };

  OutTrack videoTrack;
  OutTrack audioTrack;
  audioTrack.audio = true;

  if (firstVideo >= 0) {
    AVStream *src = firstIn->streams[firstVideo];
    AVStream *dst = avformat_new_stream(out.get(), nullptr);
    if (!dst)
      throw std::bad_alloc();
    check(avcodec_parameters_copy(dst->codecpar, src->codecpar));
    dst->codecpar->codec_tag = 0;
    dst->time_base = src->time_base;
    dst->avg_frame_rate = src->avg_frame_rate;
    dst->r_frame_rate = src->r_frame_rate;
    videoTrack.stream = dst;
  }
  if (firstAudio >= 0) {
    AVStream *src = firstIn->streams[firstAudio];
    AVStream *dst = avformat_new_stream(out.get(), nullptr);
    if (!dst)
      throw std::bad_alloc();
    check(avcodec_parameters_copy(dst->codecpar, src->codecpar));
    dst->codecpar->codec_tag = 0;
    dst->time_base = src->time_base;
    audioTrack.stream = dst;
  }

  check(avio_open(&out->pb, staged.path().c_str(), AVIO_FLAG_WRITE));
  check(avformat_write_header(out.get(), nullptr));

  Packet pkt = newPacket();
  size_t totalPackets = 0;
  // Shared timeline cursor across video and audio tracks (in AV_TIME_BASE_Q),
  // advancing both tracks together to prevent cross-segment A/V drift.
  int64_t sharedTimelineUs = 0;

  for (size_t segIndex = 0; segIndex < spec.inputPaths.size(); ++segIndex) {
    stop.check();
    InputFormat segIn =
        segIndex == 0 ? std::exchange(firstIn, nullptr)
                      : openDemuxer(limits, stop, spec.inputPaths[segIndex]);
    const int segVideo = av_find_best_stream(segIn.get(), AVMEDIA_TYPE_VIDEO,
                                             -1, -1, nullptr, 0);
    const int segAudio = av_find_best_stream(segIn.get(), AVMEDIA_TYPE_AUDIO,
                                             -1, -1, nullptr, 0);

    if ((videoTrack.stream != nullptr) != (segVideo >= 0))
      throw std::runtime_error(
          "native media concatCopy inputs have mismatched video streams");
    if ((audioTrack.stream != nullptr) != (segAudio >= 0))
      throw std::runtime_error(
          "native media concatCopy inputs have mismatched audio streams");
    if (segIndex > 0) {
      if (videoTrack.stream != nullptr) {
        validateCompatibleStream(videoTrack.stream->codecpar,
                                 segIn->streams[segVideo]->codecpar, false);
      }
      if (audioTrack.stream != nullptr) {
        validateCompatibleStream(audioTrack.stream->codecpar,
                                 segIn->streams[segAudio]->codecpar, true);
      }
    }

    // Per-segment track state for concatCopy.
    // Thread affinity: the CPU lane thread running this concatCopy job.
    struct SegTrack {
      int srcIndex = -1;
      OutTrack *track = nullptr;
      int64_t defaultDur = 1;
      int64_t maxEndPts = AV_NOPTS_VALUE;
      bool hasPackets = false;
    };

    SegTrack segVideoState;
    if (videoTrack.stream != nullptr) {
      segVideoState.srcIndex = segVideo;
      segVideoState.track = &videoTrack;
      segVideoState.defaultDur = defaultPacketDuration(
          segIn->streams[segVideo], videoTrack.stream, false);
    }
    SegTrack segAudioState;
    if (audioTrack.stream != nullptr) {
      segAudioState.srcIndex = segAudio;
      segAudioState.track = &audioTrack;
      segAudioState.defaultDur = defaultPacketDuration(
          segIn->streams[segAudio], audioTrack.stream, true);
    }

    // Compute ONE shared segment origin (in AV_TIME_BASE_Q) across all active
    // streams in this segment so intentional per-stream delays are preserved.
    bool segOriginResolved = false;
    int64_t segOriginUs = 0;
    auto considerOrigin = [&](const AVStream *src) {
      if (src->start_time == AV_NOPTS_VALUE)
        return;
      const int64_t us =
          av_rescale_q(src->start_time, src->time_base, AV_TIME_BASE_Q);
      if (!segOriginResolved) {
        segOriginUs = us;
        segOriginResolved = true;
      } else {
        segOriginUs = std::min(segOriginUs, us);
      }
    };
    if (segVideoState.srcIndex >= 0)
      considerOrigin(segIn->streams[segVideoState.srcIndex]);
    if (segAudioState.srcIndex >= 0)
      considerOrigin(segIn->streams[segAudioState.srcIndex]);
    if (!segOriginResolved && segIn->start_time != AV_NOPTS_VALUE) {
      segOriginUs = segIn->start_time;
      segOriginResolved = true;
    }

    for (;;) {
      stop.check();
      const int r = av_read_frame(segIn.get(), pkt.get());
      if (r == AVERROR_EOF)
        break;
      check(r);
      PacketUnref unref(pkt.get());

      SegTrack *st = nullptr;
      if (pkt->stream_index == segVideoState.srcIndex)
        st = &segVideoState;
      else if (pkt->stream_index == segAudioState.srcIndex)
        st = &segAudioState;
      else
        continue;

      if (++totalPackets > limits.maxFrames * 4)
        throw std::runtime_error(
            "native media concatCopy packet quota exceeded");

      AVStream *src = segIn->streams[st->srcIndex];
      AVStream *dst = st->track->stream;
      av_packet_rescale_ts(pkt.get(), src->time_base, dst->time_base);

      const int64_t prevStep = st->track->lastDuration > 0
                                   ? st->track->lastDuration
                                   : st->defaultDur;
      const int64_t curDur = pkt->duration > 0
                                 ? pkt->duration
                                 : (st->track->lastDuration > 0
                                        ? st->track->lastDuration
                                        : st->defaultDur);

      if (pkt->pts == AV_NOPTS_VALUE && pkt->dts == AV_NOPTS_VALUE) {
        const int64_t trackBase =
            av_rescale_q(sharedTimelineUs, AV_TIME_BASE_Q, dst->time_base);
        int64_t synth = trackBase;
        if (!st->hasPackets) {
          // First unstamped packet of this segment track: initialize from the
          // shared segment boundary so video/audio stay aligned across uneven
          // segments (ASTRA-R2-GR-10).
          if (st->track->lastDts != AV_NOPTS_VALUE) {
            const int64_t minNext = checkedAddI64(st->track->lastDts, prevStep);
            if (synth < minNext)
              synth = minNext;
          }
        } else {
          // Later unstamped packet in the same segment: advance from previous
          // DTS by the PREVIOUS packet's duration (falling back to defaultDur).
          synth = checkedAddI64(st->track->lastDts, prevStep);
        }
        pkt->dts = synth;
        pkt->pts = synth;
      } else {
        if (pkt->dts == AV_NOPTS_VALUE)
          pkt->dts = pkt->pts;
        if (pkt->pts == AV_NOPTS_VALUE)
          pkt->pts = pkt->dts;

        if (!segOriginResolved) {
          segOriginUs =
              av_rescale_q(pkt->pts, dst->time_base, AV_TIME_BASE_Q);
          segOriginResolved = true;
        }
        // Apply identical timestamp shift (sharedTimelineUs - segOriginUs) to
        // both PTS and DTS so relative A/V offsets and B-frame CTS stay intact.
        const int64_t shiftUs = checkedSubI64(sharedTimelineUs, segOriginUs);
        const int64_t shiftDst =
            av_rescale_q(shiftUs, AV_TIME_BASE_Q, dst->time_base);
        pkt->dts = checkedAddI64(pkt->dts, shiftDst);
        pkt->pts = checkedAddI64(pkt->pts, shiftDst);
      }

      if (st->track->lastDts != AV_NOPTS_VALUE &&
          pkt->dts <= st->track->lastDts) {
        const int64_t nextDts = checkedAddI64(st->track->lastDts, 1);
        const int64_t delta = checkedSubI64(nextDts, pkt->dts);
        pkt->dts = nextDts;
        if (pkt->pts != AV_NOPTS_VALUE && pkt->pts < pkt->dts)
          pkt->pts = checkedAddI64(pkt->pts, delta);
      }
      if (pkt->pts != AV_NOPTS_VALUE && pkt->pts < pkt->dts)
        pkt->pts = pkt->dts;

      st->track->lastDts = pkt->dts;
      st->track->lastDuration = curDur;
      const int64_t endPts = checkedAddI64(pkt->pts, curDur);
      if (!st->hasPackets || endPts > st->maxEndPts)
        st->maxEndPts = endPts;
      st->hasPackets = true;

      pkt->stream_index = dst->index;
      pkt->pos = -1;
      check(av_interleaved_write_frame(out.get(), pkt.get()));
      if (avio_tell(out->pb) > int64_t(maxBytes))
        throw std::runtime_error("native media output byte quota exceeded");
    }

    // Advance both video and audio to ONE shared segment end timestamp.
    int64_t nextSharedUs = sharedTimelineUs;
    if (segVideoState.hasPackets) {
      const int64_t videoEndUs = av_rescale_q(
          segVideoState.maxEndPts, videoTrack.stream->time_base, AV_TIME_BASE_Q);
      nextSharedUs = std::max(nextSharedUs, videoEndUs);
    }
    if (segAudioState.hasPackets) {
      const int64_t audioEndUs = av_rescale_q(
          segAudioState.maxEndPts, audioTrack.stream->time_base, AV_TIME_BASE_Q);
      nextSharedUs = std::max(nextSharedUs, audioEndUs);
    }
    sharedTimelineUs = nextSharedUs;
  }

  check(av_write_trailer(out.get()));
  if (avio_tell(out->pb) > int64_t(maxBytes))
    throw std::runtime_error("native media output byte quota exceeded");
  stop.check();
  check(avio_closep(&out->pb));
  staged.publish(stop);
}

// runPipeline's inputs and result (zero-copy filter -> swscale -> encode).
// Thread affinity: created on the worker, moved into a MediaJob, read on the CPU lane.
struct PipelineSpec {
  FilterSpec filter;
  EncoderSpec encoder;
  std::vector<EncoderSpec> fallbackEncoders;
  std::string outPath;
  std::string formatHint;
  size_t maxOutputBytes = 0;
  std::vector<std::string> forbiddenOutputPaths;
};
// Thread affinity: none. Created on the CPU lane, delivered to and destroyed
// on the worker, or destroyed where a closed mailbox drops it (ASTRA-R3-GR-20).
struct PipelineResult final : JobPayload {
  size_t frames = 0;
  int width = 0;
  int height = 0;
};
std::unique_ptr<PipelineResult> runPipeline(const Limits &limits,
                                            MediaStop stop,
                                            const PipelineSpec &spec) {
  for (const auto &inSpec : spec.filter.inputs) {
    if (sameMediaFileIdentity(inSpec.path, spec.outPath))
      throw std::runtime_error(
          "native media runPipeline output cannot alias an input");
  }
  for (const auto &origPath : spec.forbiddenOutputPaths) {
    if (sameMediaFileIdentity(origPath, spec.outPath))
      throw std::runtime_error(
          "native media runPipeline output cannot alias an input");
  }
  if (!spec.encoder.invalid.empty())
    throw std::runtime_error(spec.encoder.invalid);
  if (!(spec.encoder.fps > 0 && std::isfinite(spec.encoder.fps)))
    throw std::runtime_error("native media invalid fps");
  const AVPixelFormat targetFmt = av_get_pix_fmt(spec.encoder.pixelFormat.c_str());
  if (targetFmt == AV_PIX_FMT_NONE)
    throw std::runtime_error("native media invalid pixel format: " +
                             spec.encoder.pixelFormat);
  Filter filter;
  filter.init(limits, stop, spec.filter);
  // Declared before `output` so `output.format` closes AVIO before any failure
  // cleanup removes the staged temp file (ASTRA-R2-GR-1).
  std::optional<StagedMediaOutput> staged;
  Encoder output;
  output.limits = &limits;
  output.stop = stop;
  output.maxOutputBytes = spec.maxOutputBytes;
  output.packet = newPacket();
  Sws sws;
  AVPixelFormat swsSrcFmt = AV_PIX_FMT_NONE;
  AVColorSpace swsSrcSpace = AVCOL_SPC_UNSPECIFIED;
  AVColorSpace swsDstSpace = AVCOL_SPC_UNSPECIFIED;
  int swsSrcRange = -1;
  int swsDstRange = -1;
  AVColorSpace outColorSpace = AVCOL_SPC_UNSPECIFIED;
  AVColorPrimaries outColorPrimaries = AVCOL_PRI_UNSPECIFIED;
  AVColorTransferCharacteristic outColorTrc = AVCOL_TRC_UNSPECIFIED;
  AVColorRange outColorRange = AVCOL_RANGE_UNSPECIFIED;
  AVRational outSar{1, 1};
  size_t frameCount = 0;
  int outWidth = 0;
  int outHeight = 0;
  int64_t lastPts = 0;
  bool hasLastPts = false;
  for (;;) {
    stop.check();
    Frame src = filter.next();
    if (!src)
      break;
    if (++frameCount > limits.maxFrames)
      throw std::runtime_error("native media frame quota exceeded");
    limits.pixels(src->width, src->height);
    const auto srcFmt = AVPixelFormat(src->format);
    if (!output.codec) {
      outWidth = src->width;
      outHeight = src->height;
      outSar = (src->sample_aspect_ratio.num > 0 &&
                src->sample_aspect_ratio.den > 0)
                   ? src->sample_aspect_ratio
                   : AVRational{1, 1};
      const char *fmtHint =
          spec.formatHint.empty() ? nullptr : spec.formatHint.c_str();
      const AVOutputFormat *guessedFmt =
          av_guess_format(fmtHint, spec.outPath.c_str(), nullptr);
      const bool needsGlobalHeader =
          guessedFmt != nullptr &&
          (static_cast<unsigned>(guessedFmt->flags) &
           static_cast<unsigned>(AVFMT_GLOBALHEADER)) != 0u;

      // Try primary encoder spec then granted fallback candidates strictly
      // during initialization BEFORE staging or writing any output
      // (ASTRA-R2-GR-1, ASTRA-R2-GR-12).
      std::vector<const EncoderSpec *> candidates;
      candidates.reserve(1 + spec.fallbackEncoders.size());
      candidates.push_back(&spec.encoder);
      for (const auto &fb : spec.fallbackEncoders)
        candidates.push_back(&fb);

      std::string initError;
      const EncoderSpec *chosenSpec = nullptr;
      for (const EncoderSpec *cand : candidates) {
        if (!cand->invalid.empty()) {
          if (initError.empty())
            initError = cand->invalid;
          continue;
        }
        const AVCodec *c = nullptr;
        try {
          c = limits.encoder(cand->codec, targetFmt);
        } catch (const std::exception &e) {
          if (initError.empty())
            initError = e.what();
          continue;
        }
        // Keep ACTUAL source frame color metadata distinct from REQUESTED
        // output color tags so limited-vs-full range and colorspace conversions
        // actually convert pixels instead of relabeling them, and reject
        // matrices swscale cannot represent accurately (ASTRA-R2-GR-14,
        // ASTRA-R4-GR-7).
        const RequestedColorTags requested =
            parseRequestedColorTags(cand->codecOptions);
        validateRequestedColorspace(requested.colorspace, targetFmt);
        AVColorPrimaries candPrimaries =
            requested.primaries != AVCOL_PRI_UNSPECIFIED ? requested.primaries
                                                         : src->color_primaries;
        AVColorTransferCharacteristic candTrc =
            requested.trc != AVCOL_TRC_UNSPECIFIED ? requested.trc
                                                   : src->color_trc;
        AVColorSpace candSpace =
            requested.colorspace != AVCOL_SPC_UNSPECIFIED ? requested.colorspace
                                                          : src->colorspace;
        AVColorRange candRange =
            requested.range != AVCOL_RANGE_UNSPECIFIED ? requested.range
                                                       : src->color_range;
        if (isYuvPixelFormat(targetFmt)) {
          if (candSpace == AVCOL_SPC_RGB ||
              candSpace == AVCOL_SPC_UNSPECIFIED) {
            candSpace = (outHeight >= 720 || outWidth >= 1280)
                            ? AVCOL_SPC_BT709
                            : AVCOL_SPC_SMPTE170M;
          }
          if (isJpegFullRangeFormat(targetFmt)) {
            candRange = AVCOL_RANGE_JPEG;
          } else if (candRange == AVCOL_RANGE_UNSPECIFIED) {
            candRange = AVCOL_RANGE_MPEG;
          }
        } else {
          candSpace = AVCOL_SPC_RGB;
          if (candRange == AVCOL_RANGE_UNSPECIFIED)
            candRange = AVCOL_RANGE_JPEG;
        }

        Codec trial = codecFor(c);
        trial->width = outWidth;
        trial->height = outHeight;
        trial->pix_fmt = targetFmt;
        trial->sample_aspect_ratio = outSar;
        if (candSpace != AVCOL_SPC_UNSPECIFIED)
          trial->colorspace = candSpace;
        if (candPrimaries != AVCOL_PRI_UNSPECIFIED)
          trial->color_primaries = candPrimaries;
        if (candTrc != AVCOL_TRC_UNSPECIFIED)
          trial->color_trc = candTrc;
        if (candRange != AVCOL_RANGE_UNSPECIFIED)
          trial->color_range = candRange;
        trial->framerate = av_d2q(spec.encoder.fps, 1000000);
        trial->time_base = av_inv_q(trial->framerate);
        trial->thread_count = 1;
        if (trial->framerate.num <= 0)
          throw std::runtime_error("native media invalid fps");
        if (needsGlobalHeader) {
          trial->flags = static_cast<int>(
              static_cast<unsigned>(trial->flags) |
              static_cast<unsigned>(AV_CODEC_FLAG_GLOBAL_HEADER));
        }
        Dictionary codecDictionary;
        auto &codecOpts = codecDictionary.value;
        for (const auto &[key, value] : cand->codecOptions) {
          if (isColorOptionKey(key))
            continue;
          av_dict_set(&codecOpts, key.c_str(), value.c_str(), 0);
        }
        if (cand->noReorder) {
          trial->max_b_frames = 0;
          trial->has_b_frames = 0;
          av_dict_set(&codecOpts, "bf", "0", 0);
          if (cand->codec == "libvpx-vp9")
            av_dict_set(&codecOpts, "lag-in-frames", "0", 0);
        }
        const int openRc = avcodec_open2(trial.get(), c, &codecOpts);
        if (openRc >= 0) {
          output.codec = std::move(trial);
          outColorSpace = candSpace;
          outColorPrimaries = candPrimaries;
          outColorTrc = candTrc;
          outColorRange = candRange;
          chosenSpec = cand;
          break;
        }
        char errBuf[AV_ERROR_MAX_STRING_SIZE];
        av_strerror(openRc, errBuf, sizeof(errBuf));
        initError = std::string("native media: ") + errBuf;
      }
      if (!output.codec || !chosenSpec)
        throw std::runtime_error(initError.empty()
                                     ? "native media encoder failed to initialize"
                                     : initError);

      staged.emplace(spec.outPath, &limits.hooks);
      output.format = outputFormat(fmtHint, staged->path());
      output.stream = avformat_new_stream(output.format.get(), nullptr);
      if (!output.stream)
        throw std::bad_alloc();
      output.stream->time_base = output.codec->time_base;
      output.stream->avg_frame_rate = output.codec->framerate;
      output.stream->sample_aspect_ratio = outSar;
      check(avcodec_parameters_from_context(output.stream->codecpar,
                                            output.codec.get()));
      check(avio_open(&output.format->pb, staged->path().c_str(), AVIO_FLAG_WRITE));
      Dictionary muxerDictionary;
      auto &muxerOpts = muxerDictionary.value;
      for (const auto &[key, value] : spec.encoder.muxerOptions)
        av_dict_set(&muxerOpts, key.c_str(), value.c_str(), 0);
      check(avformat_write_header(output.format.get(), &muxerOpts));
    }
    if (src->width != outWidth || src->height != outHeight)
      throw std::runtime_error("native media frame size changed");

    // Preserve filtered presentation timestamp offset (ASTRA-R2-GR-8).
    int64_t framePts =
        src->pts != AV_NOPTS_VALUE
            ? av_rescale_q(src->pts, src->time_base, output.codec->time_base)
            : (hasLastPts ? checkedAddI64(lastPts, 1) : 0);
    if (hasLastPts && framePts <= lastPts)
      framePts = checkedAddI64(lastPts, 1);
    lastPts = framePts;
    hasLastPts = true;

    const AVColorSpace defaultSrcSpace =
        (outHeight >= 720 || outWidth >= 1280) ? AVCOL_SPC_BT709
                                               : AVCOL_SPC_SMPTE170M;
    const AVColorSpace srcSpace =
        (src->colorspace != AVCOL_SPC_UNSPECIFIED && src->colorspace != AVCOL_SPC_RGB)
            ? src->colorspace
            : (isYuvPixelFormat(srcFmt) ? defaultSrcSpace : AVCOL_SPC_RGB);
    const int srcFullRange =
        (src->color_range == AVCOL_RANGE_JPEG || isJpegFullRangeFormat(srcFmt))
            ? 1
            : (isYuvPixelFormat(srcFmt) ? 0 : 1);
    const int dstFullRange =
        (outColorRange == AVCOL_RANGE_JPEG || isJpegFullRangeFormat(targetFmt))
            ? 1
            : (isYuvPixelFormat(targetFmt) ? 0 : 1);
    const bool needsColorConvert =
        srcFmt != targetFmt ||
        (isYuvPixelFormat(srcFmt) && isYuvPixelFormat(targetFmt) &&
         (srcSpace != outColorSpace || srcFullRange != dstFullRange));
    if (!needsColorConvert) {
      src->pts = framePts;
      src->pict_type = AV_PICTURE_TYPE_NONE;
      src->sample_aspect_ratio = outSar;
      src->colorspace = outColorSpace;
      src->color_primaries = outColorPrimaries;
      src->color_trc = outColorTrc;
      src->color_range = outColorRange;
      output.send(src.get());
    } else {
      if (!sws || swsSrcFmt != srcFmt || swsSrcSpace != srcSpace ||
          swsDstSpace != outColorSpace || swsSrcRange != srcFullRange ||
          swsDstRange != dstFullRange) {
        sws.reset(sws_getContext(outWidth, outHeight, srcFmt, outWidth,
                                 outHeight, targetFmt, SWS_BILINEAR, nullptr,
                                 nullptr, nullptr));
        if (!sws)
          throw std::runtime_error("native media failed to initialize swscale");
        if (isYuvPixelFormat(srcFmt) || isYuvPixelFormat(targetFmt)) {
          const std::optional<int> srcCs = isYuvPixelFormat(srcFmt)
                                               ? swsColorspaceFor(srcSpace)
                                               : std::optional<int>(SWS_CS_DEFAULT);
          const std::optional<int> dstCs = isYuvPixelFormat(targetFmt)
                                               ? swsColorspaceFor(outColorSpace)
                                               : std::optional<int>(SWS_CS_DEFAULT);
          if (!srcCs.has_value() || !dstCs.has_value()) {
            throw std::runtime_error(
                "native media unsupported colorspace for swscale conversion");
          }
          const int *invTable = sws_getCoefficients(*srcCs);
          const int *table = sws_getCoefficients(*dstCs);
          if (sws_setColorspaceDetails(sws.get(), invTable, srcFullRange, table,
                                       dstFullRange, 0, 65536, 65536) < 0) {
            throw std::runtime_error(
                "native media failed to configure swscale colorspace");
          }
        }
        swsSrcFmt = srcFmt;
        swsSrcSpace = srcSpace;
        swsDstSpace = outColorSpace;
        swsSrcRange = srcFullRange;
        swsDstRange = dstFullRange;
      }
      Frame converted = frame();
      converted->format = targetFmt;
      converted->width = outWidth;
      converted->height = outHeight;
      converted->pts = framePts;
      converted->sample_aspect_ratio = outSar;
      converted->color_range = outColorRange;
      converted->color_primaries = outColorPrimaries;
      converted->color_trc = outColorTrc;
      converted->colorspace = outColorSpace;
      check(av_frame_get_buffer(converted.get(), 32));
      const int scaledRows =
          sws_scale(sws.get(), src->data, src->linesize, 0, outHeight,
                    converted->data, converted->linesize);
      if (scaledRows != outHeight)
        throw std::runtime_error("native media sws_scale failed");
      output.send(converted.get());
    }
  }
  if (!output.codec)
    throw std::runtime_error("native media no frames written");
  output.send(nullptr);
  check(av_write_trailer(output.format.get()));
  if (avio_tell(output.format->pb) > int64_t(byteLimit(limits, spec.maxOutputBytes)))
    throw std::runtime_error("native media output byte quota exceeded");
  stop.check();
  check(avio_closep(&output.format->pb));
  // Allocate result BEFORE publication so OOM cannot fail after replacing target (ASTRA-R3-GR-17).
  auto result = std::make_unique<PipelineResult>();
  result->frames = frameCount;
  result->width = outWidth;
  result->height = outHeight;
  staged->publish(stop);
  return result;
}
// Backing cursor for in-memory AVIOContext demuxing (probe / packetTimes on
// byte sources, ASTRA-R2-GR-15).
// Thread affinity: the CPU lane thread running the probe job.
struct MemoryAvioState {
  std::vector<uint8_t> data;
  size_t pos = 0;
};

// RAII deleter for a custom AVIOContext allocated by avio_alloc_context.
// Thread affinity: the thread freeing the demuxer.
struct AvioContextDelete {
  void operator()(AVIOContext *ctx) const noexcept {
    if (ctx) {
      av_freep(static_cast<void *>(&ctx->buffer));
      avio_context_free(&ctx);
    }
  }
};
using UniqueAvio = std::unique_ptr<AVIOContext, AvioContextDelete>;

int readMemoryAvio(void *opaque, uint8_t *buf, int bufSize) noexcept {
  auto *st = static_cast<MemoryAvioState *>(opaque);
  if (!st || bufSize <= 0 || st->pos >= st->data.size())
    return AVERROR_EOF;
  const size_t avail = st->data.size() - st->pos;
  const size_t take = std::min(avail, static_cast<size_t>(bufSize));
  std::memcpy(buf, st->data.data() + st->pos, take);
  st->pos += take;
  return static_cast<int>(take);
}

int64_t seekMemoryAvio(void *opaque, int64_t offset, int whence) noexcept {
  auto *st = static_cast<MemoryAvioState *>(opaque);
  if (!st)
    return AVERROR(EINVAL);
  if (whence == AVSEEK_SIZE)
    return static_cast<int64_t>(st->data.size());
  const int base = static_cast<int>(
      static_cast<unsigned>(whence) & ~static_cast<unsigned>(AVSEEK_FORCE));
  int64_t next = 0;
  if (base == SEEK_SET)
    next = offset;
  else if (base == SEEK_CUR)
    next = static_cast<int64_t>(st->pos) + offset;
  else if (base == SEEK_END)
    next = static_cast<int64_t>(st->data.size()) + offset;
  else
    return AVERROR(EINVAL);
  if (next < 0 || next > static_cast<int64_t>(st->data.size()))
    return AVERROR(EINVAL);
  st->pos = static_cast<size_t>(next);
  return next;
}

// In-memory demuxer owning buffer, custom AVIOContext, and AVFormatContext in
// strict destruction order: format -> avio -> state (native/AGENTS.md rule 1).
// Thread affinity: the CPU lane thread running the media operation.
struct MemoryInput {
  std::unique_ptr<MemoryAvioState> state;
  UniqueAvio avio;
  InputFormat format;
  Packet packet;
  int stream = -1;

  void open(const Limits &l, MediaStop s, std::vector<uint8_t> bytes) {
    if (bytes.empty())
      throw std::runtime_error("native media empty input buffer");
    if (bytes.size() > l.maxBytes)
      throw std::runtime_error("native media input byte quota exceeded");
    packet = newPacket();
    state = std::make_unique<MemoryAvioState>();
    state->data = std::move(bytes);
    constexpr int kAvioBufSize = 32768;
    auto *rawBuf = static_cast<uint8_t *>(av_malloc(kAvioBufSize));
    if (!rawBuf)
      throw std::bad_alloc();
    AVIOContext *rawAvio = avio_alloc_context(
        rawBuf, kAvioBufSize, 0, state.get(), &readMemoryAvio, nullptr,
        &seekMemoryAvio);
    if (!rawAvio) {
      av_free(rawBuf);
      throw std::bad_alloc();
    }
    avio.reset(rawAvio);
    InputFormat allocated(avformat_alloc_context());
    if (!allocated)
      throw std::bad_alloc();
    allocated->pb = avio.get();
    allocated->flags = static_cast<int>(
        static_cast<unsigned>(allocated->flags) |
        static_cast<unsigned>(AVFMT_FLAG_CUSTOM_IO));
    allocated->interrupt_callback = {&SessionStopBridge::interrupt, s.opaque()};
    Dictionary dictionary;
    auto &opts = dictionary.value;
    av_dict_set(
        &opts, "format_whitelist",
        "mov,matroska,webm,wav,mp3,ogg,flac,aac,png_pipe,jpeg_pipe,webp_pipe",
        0);
    AVFormatContext *raw = allocated.release();
    const int opened = avformat_open_input(&raw, nullptr, nullptr, &opts);
    format.reset(raw);
    check(opened);
    check(avformat_find_stream_info(format.get(), nullptr));
    stream = av_find_best_stream(format.get(), AVMEDIA_TYPE_VIDEO, -1, -1,
                                 nullptr, 0);
  }
};

Json probeFormat(AVFormatContext *fmt) {
  Json result = {{"format", fmt->iformat->name},
                 {"durationSec", nullptr},
                 {"video", nullptr},
                 {"audio", nullptr},
                 {"videoStreams", Json::array()},
                 {"audioStreams", Json::array()}};
  if (fmt->duration != AV_NOPTS_VALUE)
    result["durationSec"] = double(fmt->duration) / AV_TIME_BASE;
  for (unsigned n = 0; n < fmt->nb_streams; ++n) {
    auto s = fmt->streams[n];
    auto p = s->codecpar;
    if (p->codec_type == AVMEDIA_TYPE_VIDEO) {
      double rate = av_q2d(s->r_frame_rate),
             average = av_q2d(s->avg_frame_rate);
      auto pix = av_pix_fmt_desc_get(AVPixelFormat(p->format));
      double rotation = 0;
      auto matrix = av_packet_side_data_get(
          p->coded_side_data, p->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
      if (matrix && matrix->size >= 9 * sizeof(int32_t)) {
        double angle = -av_display_rotation_get(
            reinterpret_cast<const int32_t *>(matrix->data));
        if (std::isfinite(angle))
          rotation = std::fmod(std::fmod(angle, 360.0) + 360.0, 360.0);
      }
      bool swap =
          std::abs(rotation - 90) < 0.01 || std::abs(rotation - 270) < 0.01;
      const char *csName = av_color_space_name(p->color_space);
      const char *priName = av_color_primaries_name(p->color_primaries);
      const char *trcName = av_color_transfer_name(p->color_trc);
      const char *rngName = av_color_range_name(p->color_range);
      const char *pixName = av_get_pix_fmt_name(AVPixelFormat(p->format));
      Json videoInfo = {
          {"codec", avcodec_get_name(p->codec_id)},
          {"width", p->width},
          {"height", p->height},
          {"displayWidth", swap ? p->height : p->width},
          {"displayHeight", swap ? p->width : p->height},
          {"rotation", rotation},
          {"nominalFps", rate > 0 ? Json(rate) : Json(nullptr)},
          {"averageFps", average},
          {"constantFrameRate", rate > 0 && rate == average},
          {"alpha", pix && bool(pix->flags & AV_PIX_FMT_FLAG_ALPHA)},
          {"pixelFormat", pixName ? Json(pixName) : Json(nullptr)},
          {"colorspace", csName ? Json(csName) : Json(nullptr)},
          {"colorPrimaries", priName ? Json(priName) : Json(nullptr)},
          {"colorTrc", trcName ? Json(trcName) : Json(nullptr)},
          {"colorRange", rngName ? Json(rngName) : Json(nullptr)},
          {"timeResolution",
           s->time_base.num ? double(s->time_base.den) / s->time_base.num : 0}};
      if (result["video"].is_null())
        result["video"] = videoInfo;
      result["videoStreams"].push_back(std::move(videoInfo));
    }
    if (p->codec_type == AVMEDIA_TYPE_AUDIO) {
      char layoutBuf[128] = {};
      std::string layoutStr;
      if (p->ch_layout.nb_channels > 0 &&
          p->ch_layout.order != AV_CHANNEL_ORDER_UNSPEC &&
          av_channel_layout_describe(&p->ch_layout, layoutBuf,
                                     sizeof(layoutBuf)) >= 0) {
        layoutStr = layoutBuf;
      }
      Json audioInfo = {
          {"codec", avcodec_get_name(p->codec_id)},
          {"sampleRate", p->sample_rate},
          {"channels", p->ch_layout.nb_channels},
          {"channelLayout",
           layoutStr.empty() ? Json(nullptr) : Json(layoutStr)}};
      if (result["audio"].is_null())
        result["audio"] = audioInfo;
      result["audioStreams"].push_back(std::move(audioInfo));
    }
  }
  return result;
}
Json probe(Input &i) { return probeFormat(i.format.get()); }

// A reader session (design section 4.8): a filter graph and its inputs.
//
// Thread affinity: only its control's active operation touches it, one
// lane thread at a time, each handoff ordered by the control's mutex.
// Ownership: uniquely owned by its ResourceControl, which hands it to the
// CPU lane's reaper to be destroyed: the libav contexts are freed on that
// one owner lane, whose lifetime the lane's timed shutdown covers. The
// reader's staging leases are released after that.
struct ReaderBody final : nodetool::jobs::ResourceBody {
  explicit ReaderBody(std::shared_ptr<const Limits> l) : limits(std::move(l)) {}
  // Declared before the filter, which points at both.
  const std::shared_ptr<const Limits> limits;
  SessionStopBridge bridge;
  Filter filter;
  // A batched audio read that stopped at its size target holds the frame
  // that did not fit here, and an end of stream that came after frames.
  decltype(std::declval<Filter &>().next()) pending;
  bool ended = false;
  SessionStopBridge *stopBridge() override { return &bridge; }
  MediaStop stop() const { return {bridge, limits->hooks}; }
};
// An encoder session (design section 4.8).
//
// Thread affinity: constructed and initialized on the guest worker thread
// inside `openEncoder` before unique-ownership handoff to `ResourceControl`,
// then accessed one lane thread at a time during serialized operations ordered
// by `ResourceControl`'s mutex, and destroyed on the destruction lane's reaper
// / disposer after retirement (`RetiredBody`, ASTRA-R4-GR-15).
// Ownership: uniquely owned on the heap by `ResourceControl`; members destroy
// in reverse declaration order (`encoder` including `encoder.staged` ->
// `bridge` -> `options` reservation -> `limits`), before `RetiredBody` releases
// dependency leases.
struct EncoderBody final : nodetool::jobs::ResourceBody {
  EncoderBody(std::shared_ptr<const Limits> l, Reservation o)
      : limits(std::move(l)), options(std::move(o)) {}
  const std::shared_ptr<const Limits> limits;
  // The charge for the copied options in `encoder.spec` and its path,
  // retained for the session's life (design section 4.7) and released when
  // the body is destroyed.
  Reservation options;
  SessionStopBridge bridge;
  Encoder encoder;
  SessionStopBridge *stopBridge() override { return &bridge; }
};

// A Value result carrying JSON text, parsed on the worker.
//
// Thread affinity: none. Created on the lane, read and destroyed on the
// worker, or destroyed where a closed mailbox drops it.
struct JsonText final : JobPayload {
  explicit JsonText(std::string t) : text(std::move(t)) {}
  std::string text;
};
// packetTimes' result: null when the file has no video stream.
// Thread affinity: none. Created on the CPU lane, read and destroyed on the
// worker, or destroyed where a closed mailbox drops it (ASTRA-R3-GR-20).
struct PacketTimes final : JobPayload {
  bool none = false;
  std::vector<double> times;
};
// packetTiming's result: video packet PTS, max packet presentation end, final
// packet duration, video stream metadata duration, and primary audio end
// (ASTRA-F-GUEST-27). Null when the input has no video stream.
// Thread affinity: none. Created on the CPU lane, read and destroyed on the worker.
struct PacketTiming final : JobPayload {
  bool none = false;
  std::vector<double> times;
  std::optional<double> maxPacketEnd;
  double lastPacketDuration = 0.0;
  std::optional<double> trackMetadataEnd;
  std::optional<double> audioEndSeconds;
};

std::unique_ptr<PacketTiming> collectPacketTiming(AVFormatContext *fmt,
                                                  AVPacket *pkt,
                                                  int videoStream,
                                                  size_t maxPackets,
                                                  MediaStop &stop) {
  auto result = std::make_unique<PacketTiming>();
  if (videoStream < 0 || !fmt) {
    result->none = true;
    return result;
  }
  const AVStream *vs = fmt->streams[videoStream];
  const auto vtb = vs->time_base;
  if (vs->duration != AV_NOPTS_VALUE && vs->duration > 0) {
    const double startSec =
        (vs->start_time != AV_NOPTS_VALUE && vs->start_time > 0)
            ? vs->start_time * av_q2d(vtb)
            : 0.0;
    result->trackMetadataEnd = startSec + vs->duration * av_q2d(vtb);
  }
  const int audioStream =
      av_find_best_stream(fmt, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
  AVRational atb{1, 1};
  if (audioStream >= 0) {
    const AVStream *as = fmt->streams[audioStream];
    atb = as->time_base;
    if (as->duration != AV_NOPTS_VALUE && as->duration > 0) {
      const double aStart =
          (as->start_time != AV_NOPTS_VALUE && as->start_time > 0)
              ? as->start_time * av_q2d(atb)
              : 0.0;
      result->audioEndSeconds = aStart + as->duration * av_q2d(atb);
    }
  }
  while (result->times.size() < maxPackets) {
    stop.check();
    const int r = av_read_frame(fmt, pkt);
    if (r == AVERROR_EOF)
      break;
    check(r);
    if (pkt->stream_index == videoStream && pkt->pts != AV_NOPTS_VALUE) {
      const double ptsSec = pkt->pts * av_q2d(vtb);
      result->times.push_back(ptsSec);
      if (pkt->duration > 0) {
        const double durSec = pkt->duration * av_q2d(vtb);
        const double endSec = ptsSec + durSec;
        if (!result->maxPacketEnd || endSec > *result->maxPacketEnd) {
          result->maxPacketEnd = endSec;
        }
        result->lastPacketDuration = durSec;
      }
    } else if (audioStream >= 0 && pkt->stream_index == audioStream &&
               pkt->pts != AV_NOPTS_VALUE) {
      const double aPts = pkt->pts * av_q2d(atb);
      const double aDur = pkt->duration > 0 ? pkt->duration * av_q2d(atb) : 0.0;
      const double aEnd = aPts + aDur;
      if (!result->audioEndSeconds || aEnd > *result->audioEndSeconds) {
        result->audioEndSeconds = aEnd;
      }
    }
    av_packet_unref(pkt);
  }
  return result;
}

js::Value parse(ResultConversion &conversion, const std::string &text);

js::Value packetTimingToJs(ResultConversion &c) {
  auto *result = static_cast<PacketTiming *>(c.payload());
  if (result->none)
    return c.engine().null();
  Json obj = {
      {"times", result->times},
      {"maxPacketEnd", result->maxPacketEnd ? Json(*result->maxPacketEnd) : Json(nullptr)},
      {"lastPacketDuration", result->lastPacketDuration},
      {"trackMetadataEnd", result->trackMetadataEnd ? Json(*result->trackMetadataEnd) : Json(nullptr)},
      {"audioEndSeconds", result->audioEndSeconds ? Json(*result->audioEndSeconds) : Json(nullptr)},
  };
  return parse(c, obj.dump());
}
// resolveCopyStart's result: keyframe-aligned copy start time in seconds and
// exact source-stream timebase ticks (ASTRA-R4-GR-3).
// Thread affinity: none. Created on the CPU lane, read and destroyed on the
// worker, or destroyed where a closed mailbox drops it (ASTRA-R3-GR-20).
struct CopyStartResult final : JobPayload {
  std::optional<CopyStart> start;
};
// One decoded frame copied out of libav on the lane: the payload never holds
// an AVFrame (native/AGENTS.md rule 5).
// Thread affinity: none. Created on the CPU lane, read and destroyed on the
// worker, or destroyed where a closed mailbox drops it (ASTRA-R3-GR-20).
struct DecodedFrame final : JobPayload {
  bool end = false;
  bool video = false;
  double pts = 0;
  int width = 0, height = 0, channels = 0, sampleRate = 0;
  std::vector<uint8_t> bytes;
  std::vector<std::pair<std::string, std::string>> metadata;
};

js::Value parse(ResultConversion &conversion, const std::string &text) {
  auto &e = conversion.engine();
  conversion.chargeCopy(text.size());
  return e.call(e.get(e.get(e.global(), "JSON"), "parse"), e.undefined(),
                {e.string(text)});
}
js::Value convertFrame(ResultConversion &conversion) {
  auto &e = conversion.engine();
  auto *f = static_cast<DecodedFrame *>(conversion.payload());
  if (f->end)
    return e.null();
  auto out = e.object();
  e.set(out, "ptsSec", e.number(f->pts));
  if (f->video) {
    e.set(out, "rgba", conversion.adoptBytes(std::move(f->bytes)));
    e.set(out, "width", e.number(f->width));
    e.set(out, "height", e.number(f->height));
  } else {
    e.set(out, "pcm", conversion.adoptBytes(std::move(f->bytes)));
    e.set(out, "channels", e.number(f->channels));
    e.set(out, "sampleRate", e.number(f->sampleRate));
  }
  auto meta = e.object();
  size_t metaBytes = 0;
  for (const auto &[k, v] : f->metadata)
    metaBytes += k.size() + v.size();
  if (metaBytes > 0)
    conversion.chargeCopy(metaBytes);
  for (const auto &[k, v] : f->metadata)
    e.define(meta, k, e.string(v));
  e.set(out, "metadata", meta);
  return out;
}

// A media session as the worker sees it.
// Thread affinity: worker thread only (`control` itself is thread-safe).
struct Session {
  std::shared_ptr<ResourceControl> control;
  bool pngInput = false;
  // Set when a write failed before it reached the session's queue. The
  // session was closed, and later writes and finish fail with it.
  std::string failure;
  // Writes submitted, which numbers them. A write that leaves the run's
  // admission queue refused never reaches the session: the next write or
  // finish sees the gap in the numbers and fails before it runs.
  uint64_t writes = 0;
};

// The engine's media host: the grant, the open sessions and the run they
// serve.
//
// Thread affinity: worker only: the host functions and the run cleanup.
// Jobs never reach it. The controls it holds are thread-safe.
// Ownership: shared by the host functions and the run cleanup the engine
// keeps.
struct State {
  bool enabled = false;
  std::function<bool()> cancelled;
  std::vector<Root> roots;
  std::string cwd;
  std::shared_ptr<const Limits> limits;
  std::shared_ptr<RunBinding> binding;
  std::shared_ptr<MediaStaging> staging;
  int id = 0;
  std::map<int, Session> readers;
  std::map<int, Session> encoders;
  // Per-call stop sources backing AbortSignal cancellation for one-shot media
  // jobs (ASTRA-R2-GR-9). Worker thread only; jobs hold copyable stop_tokens.
  std::map<int, std::stop_source> jobCancels;

  std::stop_token lookupCancelToken(int token) const {
    if (token <= 0)
      return {};
    auto it = jobCancels.find(token);
    return it == jobCancels.end() ? std::stop_token{} : it->second.get_token();
  }
  std::stop_token cancelTokenFromJson(const Json &opts) const {
    if (!opts.contains("cancelToken") || opts["cancelToken"].is_null())
      return {};
    const double raw = opts["cancelToken"].get<double>();
    if (!std::isfinite(raw) || raw < 1.0 ||
        raw > static_cast<double>(INT_MAX) || raw != std::floor(raw))
      return {};
    return lookupCancelToken(static_cast<int>(raw));
  }
  std::stop_token cancelTokenFromJs(js::Engine &en,
                                    const js::Value &val) const {
    if (en.isUndefined(val) || en.isNull(val))
      return {};
    return lookupCancelToken(intArg(en, val));
  }

  void poll() const {
    if (!enabled)
      throw std::runtime_error("native media grant is disabled");
    if (cancelled && cancelled())
      throw std::runtime_error("native media cancelled");
  }
  std::string path(const std::string &p, bool write = false) const {
    poll();
    return confine(roots, cwd, p, write ? Access::Write : Access::Read, "media",
                   true)
        .real;
  }
  AsyncRun &run() const {
    AsyncRun *bound = binding->run();
    if (!bound)
      throw std::runtime_error("Native media calls need a running graph");
    return *bound;
  }
  std::shared_ptr<const MediaTestHooks> hooks() const {
    return {limits, &limits->hooks};
  }
  // Forgets sessions that left Open, then refuses one past the quota.
  void room() {
    poll();
    const auto closed = [](const auto &entry) {
      return entry.second.control->state() != ResourceControl::State::Open;
    };
    std::erase_if(readers, closed);
    std::erase_if(encoders, closed);
    if (readers.size() + encoders.size() >= limits->maxSessions)
      throw std::runtime_error("native media session quota exceeded");
  }
  // A write of encoder `id` failed before it reached the queue: the session
  // takes nothing more, and the writes accepted before it still run.
  void failEncoder(int id, std::string reason) {
    auto it = encoders.find(id);
    if (it == encoders.end())
      return;
    if (it->second.failure.empty())
      it->second.failure = std::move(reason);
    it->second.control->close();
  }
  // Run cleanup. Each session's queued operations reject, its active one is
  // asked to stop, and its body is destroyed once that returned.
  void abortAll() {
    for (auto *table : {&readers, &encoders})
      for (auto &[id, session] : *table)
        session.control->abort("The run ended");
    readers.clear();
    encoders.clear();
    for (auto &[token, src] : jobCancels) {
      (void)token;
      src.request_stop();
    }
    jobCancels.clear();
  }
  // Reads the guest's filter options: resolves and leases each input.
  FilterSpec filter(const Json &opts, std::vector<ResourceLease> &leases) const {
    FilterSpec spec;
    spec.audio = opts.value("outputKind", "video") == "audio";
    spec.allowNonRgba = opts.value("allowNonRgba", false);
    spec.graph = opts.at("graph").get<std::string>();
    spec.output = opts.value("output", "out");
    filterPolicy(spec.graph);
    for (const auto &item : opts.at("inputs")) {
      if (spec.inputs.size() >= limits->maxSessions)
        throw std::runtime_error("native media input quota exceeded");
      InputSpec input;
      input.path = path(item.at("filePath").get<std::string>());
      input.audio = item.value("kind", "video") == "audio";
      input.label = item.value("label", "in");
      input.seekSec = item.value("seekSec", 0.0);
      input.seekExact = parseExactPtsFromJson(item);
      if (item.contains("streamIndex") && !item["streamIndex"].is_null()) {
        input.streamIndex = jsonIntRange(item["streamIndex"], "streamIndex", 0);
      }
      if (item.contains("originSec") && !item["originSec"].is_null()) {
        const double rawOrigin = item["originSec"].get<double>();
        if (!std::isfinite(rawOrigin) || rawOrigin < 0.0 ||
            rawOrigin > kMaxSeekSec) {
          throw std::runtime_error(
              "RangeError: native media originSec out of range");
        }
        input.originSec = rawOrigin;
      }
      if (!std::isfinite(input.seekSec) || input.seekSec > kMaxSeekSec)
        throw std::runtime_error("RangeError: native media seekSec out of range");
      if (input.seekSec < 0.0)
        input.seekSec = 0.0;
      staging->lease(input.path, leases);
      spec.inputs.push_back(std::move(input));
    }
    return spec;
  }
};
// One string property of `object`, its bytes reserved before the copy.
// Undefined gives `fallback`.
std::string stringField(js::Engine &e, const js::Value &object,
                        const char *name, Reservation &reservation,
                        const char *fallback = nullptr) {
  js::Value value = e.get(object, name);
  if (fallback && e.isUndefined(value))
    return fallback;
  return snapshotString(e, value, std::string("Media encoder ") + name,
                        reservation);
}
// One number property of `object`. Undefined gives 0, so a missing size or
// frame rate fails the first write as before.
double numberField(js::Engine &e, const js::Value &object, const char *name) {
  js::Value value = e.get(object, name);
  if (e.isUndefined(value))
    return 0;
  if (!e.isNumber(value))
    throw std::invalid_argument(std::string("Media encoder ") + name +
                                " must be a number");
  return e.toNumber(value);
}
int dimension(double value) {
  return std::isfinite(value) && value >= 0 && value <= 1e9 ? int(value) : 0;
}
// The string entries of an options object whose keys `granted` accepts, in
// the order the former JSON copy (JSON.stringify into ordered JSON) kept:
// Object.keys order, without the keys JSON.stringify drops. The first
// refused key, or the first granted value that is not a JSON string, is
// recorded in `invalid` with the message the former copy gave. Only string
// values are copied, each under its reservation.
// The JSON type name nlohmann::json gives the value JSON.stringify makes of
// `v` under key `k`: toJSON is applied and boxed primitives are unboxed as
// JSON.stringify does, "dropped" for what it leaves out, and "string" with
// the text for a string. A BigInt throws, as JSON.stringify does.
constexpr const char *kJsonType = R"((function (v, k) {
  if (v !== null && (typeof v === 'object' || typeof v === 'bigint') && typeof v.toJSON === 'function') v = v.toJSON(k);
  if (v instanceof Number) v = Number(v);
  else if (v instanceof String) v = String(v);
  else if (v instanceof Boolean) v = v.valueOf();
  switch (typeof v) {
    case 'string': return ['string', v];
    case 'number': return [Number.isFinite(v) ? 'number' : 'null'];
    case 'boolean': return ['boolean'];
    case 'undefined': case 'function': case 'symbol': return ['dropped'];
    case 'bigint': throw new TypeError('Do not know how to serialize a BigInt');
  }
  return [v === null ? 'null' : Array.isArray(v) ? 'array' : 'object'];
}))";
void optionEntries(js::Engine &e, const js::Value &object, const char *name,
                   const std::function<bool(const std::string &)> &granted,
                   const std::function<std::string(const std::string &)> &refusal,
                   std::vector<std::pair<std::string, std::string>> &out,
                   std::string &invalid, Reservation &reservation) {
  js::Value options = e.get(object, name);
  if (e.isUndefined(options) || e.isNull(options))
    return;
  if (!e.isObject(options) || e.isFunction(options))
    throw std::invalid_argument(std::string("Media encoder ") + name +
                                " must be an object");
  js::Value keys = e.call(e.get(e.get(e.global(), "Object"), "keys"),
                          e.undefined(), {options});
  const double count = e.toNumber(e.get(keys, "length"));
  std::optional<js::Value> jsonType;
  for (double i = 0; i < count; ++i) {
    std::string key = snapshotString(
        e, e.get(keys, std::to_string(size_t(i))), "Media encoder option",
        reservation);
    js::Value value = e.get(options, key);
    // The JSON type the former copy saw, read from the JavaScript value
    // without serializing or parsing it: a parsed array or object can need
    // far more native memory than its text.
    std::string type = "string";
    if (!e.isString(value)) {
      if (!jsonType)
        jsonType = e.evaluateScript(kJsonType, "media-encoder-options.js");
      js::Value seen = e.call(*jsonType, e.undefined(), {value, e.string(key)});
      type = e.toString(e.get(seen, "0"));
      if (type == "dropped")
        continue;
      if (type == "string")
        value = e.get(seen, "1");
    }
    if (!granted(key)) {
      if (invalid.empty())
        invalid = refusal(key);
      continue;
    }
    if (type != "string") {
      // The JSON library's text for reading this type as a string.
      if (invalid.empty())
        invalid = "[json.exception.type_error.302] type must be string, but is " + type;
      continue;
    }
    std::string text =
        snapshotString(e, value, "Media encoder option", reservation);
    out.emplace_back(std::move(key), std::move(text));
  }
}
EncoderSpec encoderCodecSpec(js::Engine &e, const js::Value &codecObj,
                             double fps, int width, int height,
                             Reservation &reservation) {
  if (!e.isObject(codecObj) || e.isFunction(codecObj))
    throw std::invalid_argument("Media encoder spec must be an object");
  EncoderSpec spec;
  spec.width = width;
  spec.height = height;
  spec.fps = fps;
  spec.codec = stringField(e, codecObj, "codec", reservation, "libx264");
  spec.pixelFormat =
      stringField(e, codecObj, "pixelFormat", reservation, "yuv420p");
  spec.filter = stringField(e, codecObj, "filter", reservation, "");
  static const std::set<std::string> allowed = {
      "preset",      "crf",     "b",        "profile",  "level",
      "colorspace",  "color_primaries",     "color_trc", "color_range",
      "q",           "qscale",  "deadline", "cpu-used", "lossless",
      "row-mt"};
  optionEntries(
      e, codecObj, "options",
      [](const std::string &key) { return allowed.contains(key); },
      [](const std::string &key) {
        return "native media encoder option not granted: " + key;
      },
      spec.codecOptions, spec.invalid, reservation);
  return spec;
}
std::vector<EncoderSpec> parseFallbackSpecs(js::Engine &e,
                                            const js::Value &object,
                                            double fps, int width, int height,
                                            Reservation &reservation) {
  std::vector<EncoderSpec> out;
  js::Value fallbacks = e.get(object, "fallbackSpecs");
  if (e.isUndefined(fallbacks) || e.isNull(fallbacks))
    return out;
  if (!e.isObject(fallbacks) || e.isFunction(fallbacks))
    throw std::invalid_argument("Media encoder fallbackSpecs must be an array");
  const double rawLen = e.toNumber(e.get(fallbacks, "length"));
  const size_t count =
      (std::isfinite(rawLen) && rawLen > 0.0)
          ? std::min<size_t>(static_cast<size_t>(rawLen), 8)
          : 0;
  out.reserve(count);
  for (size_t i = 0; i < count; ++i) {
    js::Value item = e.get(fallbacks, std::to_string(i));
    out.push_back(encoderCodecSpec(e, item, fps, width, height, reservation));
  }
  return out;
}
// Reads the encoder options openEncoder keeps, field by field. Every string
// is reserved before its copy, so an oversized one is refused before it is
// allocated, and properties the encoder does not use are never copied.
EncoderSpec encoderSpec(js::Engine &e, const js::Value &object,
                        Reservation &reservation) {
  if (!e.isObject(object) || e.isFunction(object))
    throw std::invalid_argument("Media encoder options must be an object");
  const int width = dimension(numberField(e, object, "width"));
  const int height = dimension(numberField(e, object, "height"));
  const double fps = numberField(e, object, "fps");
  js::Value codec = e.get(object, "spec");
  if (!e.isObject(codec))
    throw std::invalid_argument("Media encoder spec must be an object");
  EncoderSpec spec =
      encoderCodecSpec(e, codec, fps, width, height, reservation);
  optionEntries(
      e, object, "muxerOptions",
      [](const std::string &key) { return key == "movflags"; },
      [](const std::string &) {
        return std::string("native media muxer option not granted");
      },
      spec.muxerOptions, spec.invalid, reservation);
  return spec;
}
// The guest's options as JSON, its text reserved before the copy (design
// section 4.7). Returns the reserved size in `bytes`.
Json optionsArgument(js::Engine &e, const js::Value &v,
                     Reservation &reservation, uint64_t &bytes) {
  js::Value text = e.call(e.get(e.get(e.global(), "JSON"), "stringify"),
                          e.undefined(), {v});
  std::string copied = snapshotString(e, text, "Media options", reservation);
  bytes = copied.size();
  return Json::parse(copied);
}
size_t maxOutputBytesField(js::Engine &e, const js::Value &object,
                           const Limits &limits) {
  js::Value value = e.get(object, "maxOutputBytes");
  if (e.isUndefined(value) || e.isNull(value))
    return 0;
  if (!e.isNumber(value))
    throw std::invalid_argument("Media maxOutputBytes must be a number");
  const double raw = e.toNumber(value);
  if (!std::isfinite(raw) || raw <= 0.0)
    return 0;
  const double floored = std::floor(raw);
  if (floored >= static_cast<double>(limits.maxBytes))
    return limits.maxBytes;
  return static_cast<size_t>(floored);
}
std::string pathArgument(js::Engine &e, const js::Value &v,
                         Reservation &reservation) {
  return snapshotString(e, v, "Media path", reservation);
}
} // namespace
void installMedia(js::Engine &e, const js::Value &object,
                  const HostOptions &host, const MediaOptions &options) {
  // Shared: every host function and the run cleanup keep it, and the engine
  // destroys them in no fixed order.
  auto s = std::make_shared<State>();
  s->enabled = options.enabled;
  s->cancelled = options.cancelled;
  auto limits = std::make_shared<Limits>();
  limits->maxPixels = options.maxPixels;
  limits->maxFrames = options.maxFrames;
  limits->maxBytes = options.maxBytes;
  limits->maxSessions = options.maxSessions;
  limits->encoders = options.encoders;
  limits->hooks = options.hooks;
  s->limits = std::move(limits);
  std::vector<std::pair<std::string, bool>> roots;
  if (!host.workspaceDir.empty())
    roots.emplace_back(host.workspaceDir, true);
  if (!host.assetDir.empty())
    roots.emplace_back(host.assetDir, true);
  for (auto &p : host.readRoots)
    roots.emplace_back(p, false);
  s->roots = canonicalRoots(roots);
  reserveWorkspace(s->roots, host.workspaceDir);
  s->cwd = host.workspaceDir;
  s->binding = RunBinding::of(e);
  s->staging = MediaStaging::of(e);
  e.addRunCleanup([s] { s->abortAll(); });
  auto bind = [&](const char *name, js::HostFunction f) {
    e.set(object, name, e.function(name, 1, std::move(f)));
  };
  bind("createCancelToken", [s](auto &en, const auto &) {
    s->poll();
    if (s->jobCancels.size() >= std::max<size_t>(s->limits->maxSessions * 8, 128))
      throw std::runtime_error("native media cancel token quota exceeded");
    const int token = ++s->id;
    s->jobCancels.emplace(token, std::stop_source{});
    return en.number(token);
  });
  bind("cancelToken", [s](auto &en, const auto &a) {
    if (a.empty())
      return en.undefined();
    const int token = intArg(en, a.at(0));
    auto it = s->jobCancels.find(token);
    if (it != s->jobCancels.end()) {
      it->second.request_stop();
      s->jobCancels.erase(it);
    }
    return en.undefined();
  });
  bind("releaseCancelToken", [s](auto &en, const auto &a) {
    if (a.empty())
      return en.undefined();
    const int token = intArg(en, a.at(0));
    s->jobCancels.erase(token);
    return en.undefined();
  });
  bind("sameFile", [s](auto &en, const auto &a) {
    s->poll();
    const std::string resolvedA = s->path(en.toString(a.at(0)), false);
    const std::string resolvedB = s->path(en.toString(a.at(1)), true);
    return en.boolean(sameMediaFileIdentity(resolvedA, resolvedB));
  });
  bind("resolveCopyStart", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    std::string resolved = s->path(pathArgument(en, a.at(0), reservation));
    const double seekSec = en.toNumber(a.at(1));
    if (!std::isfinite(seekSec) || seekSec < 0.0 || seekSec > kMaxSeekSec)
      throw std::runtime_error("RangeError: native media seekSec out of range");
    int streamIndex = 0;
    if (a.size() > 2 && !en.isUndefined(a[2]) && !en.isNull(a[2])) {
      streamIndex = intArg(en, a[2]);
      if (streamIndex < -1)
        throw std::runtime_error(
            "RangeError: native media streamIndex out of range");
    }
    std::stop_token extraStop =
        a.size() > 3 ? s->cancelTokenFromJs(en, a[3]) : std::stop_token{};
    std::vector<ResourceLease> leases;
    s->staging->lease(resolved, leases);
    const size_t resolvedBytes = resolved.size();
    return run.submit(
        run.executor(),
        makeMediaJob(
            "resolveCopyStart", s->hooks(),
            JobCost{resolvedBytes, sizeof(double), 0}, std::move(leases),
            [limits = s->limits, resolved = std::move(resolved), seekSec,
             streamIndex](MediaStop stop) {
              auto res = std::make_unique<CopyStartResult>();
              res->start = resolveCopyStartSec(*limits, stop, resolved,
                                               seekSec, streamIndex);
              return JobOutcome::value(std::move(res));
            },
            std::move(extraStop)),
        [](ResultConversion &c) {
          auto *r = static_cast<CopyStartResult *>(c.payload());
          if (!r->start.has_value())
            return c.engine().null();
          auto &e = c.engine();
          auto out = e.object();
          e.set(out, "startSec", e.number(r->start->startSec));
          constexpr int64_t kMaxSafe = 9007199254740991LL;
          if (r->start->exact.pts >= 0 && r->start->exact.pts <= kMaxSafe &&
              r->start->exact.timeBase.num > 0 &&
              r->start->exact.timeBase.den > 0) {
            e.set(out, "pts", e.number(static_cast<double>(r->start->exact.pts)));
            e.set(out, "timeBaseNum", e.number(r->start->exact.timeBase.num));
            e.set(out, "timeBaseDen", e.number(r->start->exact.timeBase.den));
          }
          return out;
        },
        true, std::move(reservation));
  });
  auto parseForbiddenFromJson = [s](const Json &opts,
                                    const std::string &outPath,
                                    const char *op) {
    std::vector<std::string> out;
    if (!opts.contains("sourceInputPaths") ||
        opts["sourceInputPaths"].is_null())
      return out;
    const auto &arr = opts["sourceInputPaths"];
    if (!arr.is_array())
      throw std::runtime_error(
          "native media sourceInputPaths must be an array");
    for (const auto &entry : arr) {
      if (!entry.is_string())
        continue;
      const std::string resolved = s->path(entry.get<std::string>());
      if (sameMediaFileIdentity(resolved, outPath))
        throw std::runtime_error(std::string("native media ") + op +
                                 " output cannot alias an input");
      out.push_back(resolved);
    }
    return out;
  };
  bind("muxAudio", [s, parseForbiddenFromJson](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    uint64_t bytes = 0;
    Json opts = optionsArgument(en, a.at(0), reservation, bytes);
    std::stop_token extraStop = s->cancelTokenFromJson(opts);
    std::vector<ResourceLease> leases;
    MuxSpec spec;
    spec.videoPath = s->path(opts.at("videoPath").get<std::string>());
    s->staging->lease(spec.videoPath, leases);
    spec.outPath = s->path(opts.at("outPath").get<std::string>(), true);
    s->staging->lease(spec.outPath, leases);
    if (sameMediaFileIdentity(spec.videoPath, spec.outPath))
      throw std::runtime_error(
          "native media muxAudio output cannot alias an input");
    spec.forbiddenOutputPaths =
        parseForbiddenFromJson(opts, spec.outPath, "muxAudio");
    spec.codec = opts.value("codec", "aac");
    if (opts.contains("format") && opts["format"].is_string()) {
      spec.formatHint = normalizeFormatHint(opts["format"].get<std::string>());
    }
    spec.muxerOptions = parseMuxerOptions(opts);
    spec.maxOutputBytes = parseMaxOutputBytes(opts, *s->limits);
    const AVCodec *codec = s->limits->encoder(spec.codec);
    spec.sampleFmt = pickAudioSampleFormat(codec);
    spec.sampleRate =
        opts.contains("sampleRate") && !opts["sampleRate"].is_null()
            ? jsonIntRange(opts["sampleRate"], "sampleRate", 1, 384000)
            : 48000;
    spec.channels =
        opts.contains("channels") && !opts["channels"].is_null()
            ? jsonIntRange(opts["channels"], "channels", 1, 8)
            : 2;
    std::string requestedLayout;
    if (opts.contains("channelLayout") && !opts["channelLayout"].is_null()) {
      if (!opts["channelLayout"].is_string()) {
        throw std::runtime_error(
            "RangeError: native media channelLayout must be a string");
      }
      requestedLayout = opts["channelLayout"].get<std::string>();
    }
    spec.channelLayout =
        resolveAudioChannelLayout(codec, spec.channels, requestedLayout);
    if (opts.contains("videoStreamIndex") &&
        !opts["videoStreamIndex"].is_null()) {
      spec.videoStreamIndex =
          jsonIntRange(opts["videoStreamIndex"], "videoStreamIndex", -1);
    }
    spec.shortest = opts.value("shortest", true);
    if (opts.contains("maxDurationSec") && !opts["maxDurationSec"].is_null()) {
      if (!opts["maxDurationSec"].is_number()) {
        throw std::runtime_error(
            "RangeError: native media maxDurationSec out of range");
      }
      const double rawDur = opts["maxDurationSec"].get<double>();
      if (!std::isfinite(rawDur) || rawDur < 0.0 || rawDur > kMaxSeekSec)
        throw std::runtime_error(
            "RangeError: native media maxDurationSec out of range");
      spec.maxDurationSec = rawDur;
    }
    if (opts.contains("videoOriginSec") && !opts["videoOriginSec"].is_null()) {
      const double rawOrigin = opts["videoOriginSec"].get<double>();
      if (!std::isfinite(rawOrigin) || rawOrigin < 0.0 ||
          rawOrigin > kMaxSeekSec)
        throw std::runtime_error(
            "RangeError: native media videoOriginSec out of range");
      spec.videoOriginSec = rawOrigin;
    }
    auto filter = opts.at("filter");
    std::string label = filter.value("output", "out");
    std::string graph = filter.at("graph");
    const std::string fmtName(av_get_sample_fmt_name(spec.sampleFmt));
    graph += ";[" + label + "]aresample=osr=" +
             std::to_string(spec.sampleRate) +
             ":ochl=" + spec.channelLayout + ":osf=" + fmtName +
             ",aformat=sample_fmts=" + fmtName +
             ":sample_rates=" + std::to_string(spec.sampleRate) +
             ":channel_layouts=" + spec.channelLayout +
             "[native_audio]";
    filter["graph"] = graph;
    filter["output"] = "native_audio";
    spec.filter = s->filter(filter, leases);
    for (const auto &inSpec : spec.filter.inputs) {
      if (sameMediaFileIdentity(inSpec.path, spec.outPath))
        throw std::runtime_error(
            "native media muxAudio output cannot alias an input");
    }
    return run.submit(
        run.executor(),
        makeMediaJob("muxAudio", s->hooks(), JobCost{bytes, 0, 0},
                     std::move(leases),
                     [limits = s->limits, spec = std::move(spec)](
                         MediaStop stop) {
                       muxAudio(*limits, stop, spec);
                       return JobOutcome::value(nullptr);
                     },
                     std::move(extraStop)),
        nullptr, true, std::move(reservation));
  });
  bind("encodeAudio", [s, parseForbiddenFromJson](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    uint64_t bytes = 0;
    Json opts = optionsArgument(en, a.at(0), reservation, bytes);
    std::stop_token extraStop = s->cancelTokenFromJson(opts);
    std::vector<ResourceLease> leases;
    AudioEncodeSpec spec;
    spec.outPath = s->path(opts.at("outPath").get<std::string>(), true);
    s->staging->lease(spec.outPath, leases);
    spec.forbiddenOutputPaths =
        parseForbiddenFromJson(opts, spec.outPath, "encodeAudio");
    spec.sampleRate =
        opts.contains("sampleRate") && !opts["sampleRate"].is_null()
            ? jsonIntRange(opts["sampleRate"], "sampleRate", 1, 384000)
            : 48000;
    spec.channels =
        opts.contains("channels") && !opts["channels"].is_null()
            ? jsonIntRange(opts["channels"], "channels", 1, 8)
            : 2;
    std::string requestedLayout;
    if (opts.contains("channelLayout") && !opts["channelLayout"].is_null()) {
      if (!opts["channelLayout"].is_string()) {
        throw std::runtime_error(
            "RangeError: native media channelLayout must be a string");
      }
      requestedLayout = opts["channelLayout"].get<std::string>();
    }
    if (opts.contains("bitrate") && !opts["bitrate"].is_null())
      spec.bitrate = opts.at("bitrate").get<int64_t>();
    const std::string requestedCodec =
        opts.contains("codec") && opts["codec"].is_string()
            ? opts["codec"].get<std::string>()
            : std::string();
    const AVCodec *resolvedAudio =
        resolveAudioCodec(*s->limits, requestedCodec, spec.outPath, spec);
    spec.channelLayout =
        resolveAudioChannelLayout(resolvedAudio, spec.channels, requestedLayout);
    if (opts.contains("format") && opts["format"].is_string() &&
        !opts["format"].get<std::string>().empty()) {
      spec.formatHint = normalizeFormatHint(opts["format"].get<std::string>());
    }
    spec.maxOutputBytes = parseMaxOutputBytes(opts, *s->limits);
    auto filter = opts.at("filter");
    std::string label = filter.value("output", "out");
    std::string graph = filter.at("graph").get<std::string>();
    const std::string fmtName(av_get_sample_fmt_name(spec.sampleFmt));
    graph += ";[" + label + "]aresample=osr=" +
             std::to_string(spec.sampleRate) +
             ":ochl=" + spec.channelLayout + ":osf=" + fmtName +
             ",aformat=sample_fmts=" + fmtName +
             ":sample_rates=" + std::to_string(spec.sampleRate) +
             ":channel_layouts=" + spec.channelLayout +
             "[native_audio]";
    filter["graph"] = graph;
    filter["output"] = "native_audio";
    filter["outputKind"] = "audio";
    spec.filter = s->filter(filter, leases);
    for (const auto &inSpec : spec.filter.inputs) {
      if (sameMediaFileIdentity(inSpec.path, spec.outPath))
        throw std::runtime_error(
            "native media encodeAudio output cannot alias an input");
    }
    return run.submit(
        run.executor(),
        makeMediaJob("encodeAudio", s->hooks(), JobCost{bytes, 0, 0},
                     std::move(leases),
                     [limits = s->limits, spec = std::move(spec)](
                         MediaStop stop) {
                       encodeAudio(*limits, stop, spec);
                       return JobOutcome::value(nullptr);
                     },
                     std::move(extraStop)),
        nullptr, true, std::move(reservation));
  });
  bind("muxStreamCopy", [s, parseForbiddenFromJson](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    uint64_t bytes = 0;
    Json opts = optionsArgument(en, a.at(0), reservation, bytes);
    std::stop_token extraStop = s->cancelTokenFromJson(opts);
    std::vector<ResourceLease> leases;
    StreamCopySpec spec;
    spec.outPath = s->path(opts.at("outPath").get<std::string>(), true);
    s->staging->lease(spec.outPath, leases);
    spec.forbiddenOutputPaths =
        parseForbiddenFromJson(opts, spec.outPath, "muxStreamCopy");
    spec.shortest = opts.value("shortest", false);
    if (opts.contains("maxDurationSec") && !opts["maxDurationSec"].is_null()) {
      if (!opts["maxDurationSec"].is_number()) {
        throw std::runtime_error(
            "RangeError: native media maxDurationSec out of range");
      }
      const double rawDur = opts["maxDurationSec"].get<double>();
      if (!std::isfinite(rawDur) || rawDur < 0.0 || rawDur > kMaxSeekSec)
        throw std::runtime_error(
            "RangeError: native media maxDurationSec out of range");
      spec.maxDurationSec = rawDur;
    }
    if (opts.contains("format") && opts["format"].is_string() &&
        !opts["format"].get<std::string>().empty()) {
      spec.formatHint = normalizeFormatHint(opts["format"].get<std::string>());
    } else if (opts.contains("container") && opts["container"].is_string() &&
               !opts["container"].get<std::string>().empty()) {
      spec.formatHint =
          normalizeFormatHint(opts["container"].get<std::string>());
    }
    spec.muxerOptions = parseMuxerOptions(opts);
    spec.maxOutputBytes = parseMaxOutputBytes(opts, *s->limits);
    if (opts.contains("inputs")) {
      const auto &inputs = opts.at("inputs");
      if (!inputs.is_array() || inputs.empty())
        throw std::runtime_error("native media muxStreamCopy requires inputs");
      for (const auto &item : inputs) {
        if (spec.inputs.size() >= s->limits->maxSessions)
          throw std::runtime_error("native media input quota exceeded");
        const std::string kind = item.at("kind").get<std::string>();
        if (kind != "video" && kind != "audio")
          throw std::runtime_error(
              "native media muxStreamCopy kind must be video or audio");
        StreamCopyInputSpec input;
        input.filePath = s->path(item.at("filePath").get<std::string>());
        input.audio = kind == "audio";
        if (item.contains("streamIndex") && !item["streamIndex"].is_null()) {
          input.streamIndex =
              jsonIntRange(item["streamIndex"], "streamIndex", -1);
        }
        input.seekSec = item.value("seekSec", 0.0);
        input.seekExact = parseExactPtsFromJson(item);
        if (!std::isfinite(input.seekSec) || input.seekSec > kMaxSeekSec)
          throw std::runtime_error("RangeError: native media seekSec out of range");
        if (input.seekSec < 0.0)
          input.seekSec = 0.0;
        if (item.contains("toSec") && !item["toSec"].is_null()) {
          input.toSec = item["toSec"].get<double>();
          if (!std::isfinite(input.toSec) || input.toSec < 0.0 ||
              input.toSec > kMaxSeekSec)
            throw std::runtime_error("RangeError: native media toSec out of range");
          if (input.toSec <= input.seekSec)
            throw std::runtime_error(
                "RangeError: native media toSec must be greater than seekSec");
        }
        if (item.contains("originSec") && !item["originSec"].is_null()) {
          const double rawOrigin = item["originSec"].get<double>();
          if (!std::isfinite(rawOrigin) || rawOrigin < 0.0 ||
              rawOrigin > kMaxSeekSec)
            throw std::runtime_error(
                "RangeError: native media originSec out of range");
          input.originSec = rawOrigin;
        }
        if (sameMediaFileIdentity(input.filePath, spec.outPath))
          throw std::runtime_error(
              "native media muxStreamCopy output cannot alias an input");
        s->staging->lease(input.filePath, leases);
        spec.inputs.push_back(std::move(input));
      }
    } else {
      if (opts.contains("videoPath") && opts["videoPath"].is_string()) {
        StreamCopyInputSpec input;
        input.filePath = s->path(opts["videoPath"].get<std::string>());
        input.audio = false;
        if (sameMediaFileIdentity(input.filePath, spec.outPath))
          throw std::runtime_error(
              "native media muxStreamCopy output cannot alias an input");
        s->staging->lease(input.filePath, leases);
        spec.inputs.push_back(std::move(input));
      }
      if (opts.contains("audioPath") && opts["audioPath"].is_string()) {
        StreamCopyInputSpec input;
        input.filePath = s->path(opts["audioPath"].get<std::string>());
        input.audio = true;
        if (sameMediaFileIdentity(input.filePath, spec.outPath))
          throw std::runtime_error(
              "native media muxStreamCopy output cannot alias an input");
        s->staging->lease(input.filePath, leases);
        spec.inputs.push_back(std::move(input));
      }
      if (spec.inputs.empty())
        throw std::runtime_error("native media muxStreamCopy requires inputs");
    }
    return run.submit(
        run.executor(),
        makeMediaJob("muxStreamCopy", s->hooks(), JobCost{bytes, 0, 0},
                     std::move(leases),
                     [limits = s->limits, spec = std::move(spec)](
                         MediaStop stop) {
                       muxStreamCopy(*limits, stop, spec);
                       return JobOutcome::value(nullptr);
                     },
                     std::move(extraStop)),
        nullptr, true, std::move(reservation));
  });
  bind("concatCopy", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    uint64_t bytes = 0;
    Json opts = optionsArgument(en, a.at(0), reservation, bytes);
    std::stop_token extraStop = s->cancelTokenFromJson(opts);
    std::vector<ResourceLease> leases;
    ConcatCopySpec spec;
    spec.outPath = s->path(opts.at("outPath").get<std::string>(), true);
    s->staging->lease(spec.outPath, leases);
    if (opts.contains("format") && opts["format"].is_string()) {
      spec.formatHint = normalizeFormatHint(opts["format"].get<std::string>());
    }
    spec.maxOutputBytes = parseMaxOutputBytes(opts, *s->limits);
    const auto &inputs = opts.at("inputPaths");
    if (!inputs.is_array() || inputs.empty())
      throw std::runtime_error("native media concatCopy requires inputPaths");
    constexpr size_t kMaxConcatInputs = 1024;
    if (inputs.size() > kMaxConcatInputs)
      throw std::runtime_error("native media concatCopy input quota exceeded");
    spec.inputPaths.reserve(inputs.size());
    for (const auto &item : inputs) {
      std::string resolved = s->path(item.get<std::string>());
      if (sameMediaFileIdentity(resolved, spec.outPath))
        throw std::runtime_error(
            "native media concatCopy output cannot alias an input");
      s->staging->lease(resolved, leases);
      spec.inputPaths.push_back(std::move(resolved));
    }
    return run.submit(
        run.executor(),
        makeMediaJob("concatCopy", s->hooks(), JobCost{bytes, 0, 0},
                     std::move(leases),
                     [limits = s->limits, spec = std::move(spec)](
                         MediaStop stop) {
                       concatCopy(*limits, stop, spec);
                       return JobOutcome::value(nullptr);
                     },
                     std::move(extraStop)),
        nullptr, true, std::move(reservation));
  });
  bind("runPipeline", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    const js::Value object = a.at(0);
    if (!en.isObject(object) || en.isFunction(object))
      throw std::invalid_argument("Media pipeline options must be an object");
    std::stop_token extraStop =
        s->cancelTokenFromJs(en, en.get(object, "cancelToken"));
    Reservation reservation = run.reserve();
    std::vector<ResourceLease> leases;
    PipelineSpec spec;
    spec.outPath = s->path(stringField(en, object, "outPath", reservation), true);
    s->staging->lease(spec.outPath, leases);
    js::Value fmtVal = en.get(object, "format");
    if (!en.isUndefined(fmtVal) && !en.isNull(fmtVal)) {
      const std::string rawFormat =
          snapshotString(en, fmtVal, "Media format", reservation);
      if (!rawFormat.empty())
        spec.formatHint = normalizeFormatHint(rawFormat);
    }
    spec.maxOutputBytes = maxOutputBytesField(en, object, *s->limits);
    const double fps = numberField(en, object, "fps");
    if (!(fps > 0 && std::isfinite(fps)))
      throw std::runtime_error("native media invalid fps");
    js::Value encVal = en.get(object, "spec");
    if (en.isUndefined(encVal) || en.isNull(encVal)) {
      spec.encoder.fps = fps;
      spec.encoder.codec = "libx264";
      spec.encoder.pixelFormat = "yuv420p";
    } else {
      spec.encoder = encoderCodecSpec(en, encVal, fps, 0, 0, reservation);
    }
    spec.fallbackEncoders =
        parseFallbackSpecs(en, object, fps, 0, 0, reservation);
    const js::Value noReorderVal = en.get(object, "noReorder");
    if (!en.isUndefined(noReorderVal) && !en.isNull(noReorderVal) &&
        en.toBoolean(noReorderVal)) {
      spec.encoder.noReorder = true;
      for (auto &fb : spec.fallbackEncoders)
        fb.noReorder = true;
    }
    optionEntries(
        en, object, "muxerOptions",
        [](const std::string &key) { return key == "movflags"; },
        [](const std::string &) {
          return std::string("native media muxer option not granted");
        },
        spec.encoder.muxerOptions, spec.encoder.invalid, reservation);
    if (!spec.encoder.invalid.empty())
      throw std::runtime_error(spec.encoder.invalid);
    const AVPixelFormat requestedFmt =
        av_get_pix_fmt(spec.encoder.pixelFormat.c_str());
    if (requestedFmt == AV_PIX_FMT_NONE)
      throw std::runtime_error("native media invalid pixel format: " +
                               spec.encoder.pixelFormat);
    // Validate that at least one granted candidate supports `requestedFmt`
    // (if no fallback is present, surface the exact error from the primary).
    if (spec.fallbackEncoders.empty()) {
      s->limits->encoder(spec.encoder.codec, requestedFmt);
    } else {
      bool anyValid = false;
      std::string firstErr;
      try {
        s->limits->encoder(spec.encoder.codec, requestedFmt);
        anyValid = true;
      } catch (const std::exception &err) {
        firstErr = err.what();
      }
      for (const auto &fb : spec.fallbackEncoders) {
        if (!fb.invalid.empty())
          continue;
        try {
          s->limits->encoder(fb.codec, requestedFmt);
          anyValid = true;
          break;
        } catch (const std::exception &err) {
          if (firstErr.empty())
            firstErr = err.what();
        }
      }
      if (!anyValid)
        throw std::runtime_error(
            firstErr.empty() ? "native media encoder unavailable" : firstErr);
    }
    uint64_t filterBytes = 0;
    Json filterJson =
        optionsArgument(en, en.get(object, "filter"), reservation, filterBytes);
    if (!spec.encoder.filter.empty()) {
      filterPolicy(spec.encoder.filter);
      std::string label = filterJson.value("output", "out");
      std::string graph = filterJson.at("graph").get<std::string>();
      graph += ";[" + label + "]" + spec.encoder.filter + "[__pipe_out]";
      filterJson["graph"] = graph;
      filterJson["output"] = "__pipe_out";
    }
    filterJson["outputKind"] = "video";
    spec.filter = s->filter(filterJson, leases);
    for (const auto &inSpec : spec.filter.inputs) {
      if (sameMediaFileIdentity(inSpec.path, spec.outPath))
        throw std::runtime_error(
            "native media runPipeline output cannot alias an input");
    }
    js::Value srcInputsVal = en.get(object, "sourceInputPaths");
    if (!en.isUndefined(srcInputsVal) && !en.isNull(srcInputsVal) &&
        en.isObject(srcInputsVal)) {
      const double rawLen = en.toNumber(en.get(srcInputsVal, "length"));
      const size_t count =
          (std::isfinite(rawLen) && rawLen > 0.0)
              ? std::min<size_t>(static_cast<size_t>(rawLen), 64)
              : 0;
      for (size_t i = 0; i < count; ++i) {
        js::Value item = en.get(srcInputsVal, std::to_string(i));
        if (!en.isString(item))
          continue;
        const std::string resolved =
            s->path(snapshotString(en, item, "Media input", reservation));
        if (sameMediaFileIdentity(resolved, spec.outPath))
          throw std::runtime_error(
              "native media runPipeline output cannot alias an input");
        spec.forbiddenOutputPaths.push_back(resolved);
      }
    }
    uint64_t encBytes = spec.encoder.bytes();
    for (const auto &fb : spec.fallbackEncoders)
      encBytes = nodetool::jobs::checkedAdd(encBytes, fb.bytes());
    const uint64_t inputBytes = nodetool::jobs::checkedAdd(
        filterBytes,
        nodetool::jobs::checkedAdd(
            encBytes,
            nodetool::jobs::checkedAdd(spec.outPath.size(),
                                       spec.formatHint.size())));
    return run.submit(
        run.executor(),
        makeMediaJob(
            "runPipeline", s->hooks(), JobCost{inputBytes, 64, 0},
            std::move(leases),
            [limits = s->limits, spec = std::move(spec)](MediaStop stop) {
              return JobOutcome::value(runPipeline(*limits, stop, spec));
            },
            std::move(extraStop)),
        [](ResultConversion &c) {
          auto *r = static_cast<PipelineResult *>(c.payload());
          auto &e = c.engine();
          auto out = e.object();
          e.set(out, "frames", e.number(double(r->frames)));
          e.set(out, "width", e.number(r->width));
          e.set(out, "height", e.number(r->height));
          return out;
        },
        true, std::move(reservation));
  });
  // Output-relative staging directory binding distinct from
  // sandbox_av_tracks's zero-argument workspace `tempDir` (ASTRA-R2-GR-11).
  bind("createOutputTempDir", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    nodetool::jobs::JobExecutor *lane =
        s->binding->io() ? s->binding->io() : &run.executor();
    if (s->staging->open() >= std::max<size_t>(s->limits->maxSessions, 16))
      throw std::runtime_error("native media staging session limit exceeded");
    std::string parentDir;
    if (!a.empty() && !en.isUndefined(a[0]) && !en.isNull(a[0])) {
      const std::string confinedOut = s->path(en.toString(a[0]), true);
      parentDir = parentOf(confinedOut);
    } else if (!s->cwd.empty()) {
      parentDir = s->path(s->cwd, true);
    } else {
      throw std::runtime_error("native media staging requires an output path");
    }
    const std::string prefix =
        (parentDir.ends_with('/') ? parentDir : parentDir + "/") +
        ".nt-media-XXXXXX";
    std::string pattern = prefix;
    if (!fsapi::mkdtemp(pattern.data()))
      throwErrno(errno, "mkdtemp", parentDir);
    const std::string canonical = s->path(pattern, true);
    s->staging->add(canonical, *lane);
    return en.string(canonical);
  });
  bind("releaseOutputTempDir", [s](auto &en, const auto &a) {
    if (a.empty())
      throw std::runtime_error("native media staging path is required");
    s->staging->release(en.toString(a[0]));
    return en.undefined();
  });
  bind("hasEncoder", [s](auto &en, const auto &a) {
    s->poll();
    auto name = en.toString(a.at(0));
    if (!s->limits->encoders.contains(name))
      return en.boolean(false);
    const AVCodec *codec = avcodec_find_encoder_by_name(name.c_str());
    if (!codec)
      return en.boolean(false);
    AVPixelFormat requestedFmt = AV_PIX_FMT_NONE;
    if (a.size() > 1 && !en.isUndefined(a[1]) && !en.isNull(a[1])) {
      const std::string fmtName = en.toString(a[1]);
      if (!fmtName.empty()) {
        requestedFmt = av_get_pix_fmt(fmtName.c_str());
        if (requestedFmt == AV_PIX_FMT_NONE)
          return en.boolean(false);
      }
    }
    return en.boolean(codec->type != AVMEDIA_TYPE_VIDEO ||
                      encoderSupportsPixelFormat(codec, requestedFmt));
  });
  bind("probe", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    std::stop_token extraStop =
        a.size() > 1 ? s->cancelTokenFromJs(en, a[1]) : std::stop_token{};
    if (en.isBytes(a.at(0))) {
      if (en.byteLength(a.at(0)) > s->limits->maxBytes)
        throw std::runtime_error("native media input byte quota exceeded");
      std::vector<uint8_t> bytes =
          snapshotBytes(en, a.at(0), "Media probe bytes", reservation);
      const uint64_t byteCount = bytes.size();
      return run.submit(
          run.executor(),
          makeMediaJob("probe", s->hooks(), JobCost{byteCount, kProbeBytes, 0},
                       {},
                       [limits = s->limits, bytes = std::move(bytes)](
                           MediaStop stop) mutable {
                         MemoryInput mem;
                         mem.open(*limits, stop, std::move(bytes));
                         auto text = probeFormat(mem.format.get()).dump();
                         if (text.size() > kProbeBytes)
                           throw std::runtime_error(
                               "native media probe result is too large");
                         return JobOutcome::value(
                             std::make_unique<JsonText>(std::move(text)));
                       },
                       std::move(extraStop)),
          [](ResultConversion &c) {
            return parse(c, static_cast<JsonText *>(c.payload())->text);
          },
          true, std::move(reservation));
    }
    const auto resolved = s->path(pathArgument(en, a.at(0), reservation));
    std::vector<ResourceLease> leases;
    s->staging->lease(resolved, leases);
    return run.submit(
        run.executor(),
        makeMediaJob("probe", s->hooks(),
                     JobCost{resolved.size(), kProbeBytes, 0},
                     std::move(leases),
                     [limits = s->limits, resolved](MediaStop stop) {
                       Input i;
                       i.open(*limits, stop, resolved, false, 0, false);
                       auto text = probe(i).dump();
                       if (text.size() > kProbeBytes)
                         throw std::runtime_error(
                             "native media probe result is too large");
                       return JobOutcome::value(
                           std::make_unique<JsonText>(std::move(text)));
                     },
                     std::move(extraStop)),
        [](ResultConversion &c) {
          return parse(c, static_cast<JsonText *>(c.payload())->text);
        },
        true, std::move(reservation));
  });
  bind("packetTimes", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    const double requested = en.toNumber(a.at(1));
    const size_t max =
        !(requested > 0) ? 0
        : requested >= double(s->limits->maxFrames)
            ? s->limits->maxFrames
            : size_t(requested);
    std::stop_token extraStop =
        a.size() > 2 ? s->cancelTokenFromJs(en, a[2]) : std::stop_token{};
    if (en.isBytes(a.at(0))) {
      if (en.byteLength(a.at(0)) > s->limits->maxBytes)
        throw std::runtime_error("native media input byte quota exceeded");
      std::vector<uint8_t> bytes =
          snapshotBytes(en, a.at(0), "Media packetTimes bytes", reservation);
      const uint64_t byteCount = bytes.size();
      return run.submit(
          run.executor(),
          makeMediaJob(
              "packetTimes", s->hooks(),
              JobCost{byteCount, checkedMul(max, sizeof(double)), 0}, {},
              [limits = s->limits, bytes = std::move(bytes),
               max](MediaStop stop) mutable {
                MemoryInput mem;
                mem.open(*limits, stop, std::move(bytes));
                auto result = std::make_unique<PacketTimes>();
                if (mem.stream < 0) {
                  result->none = true;
                  return JobOutcome::value(std::move(result));
                }
                const auto tb = mem.format->streams[mem.stream]->time_base;
                while (result->times.size() < max) {
                  stop.check();
                  int r = av_read_frame(mem.format.get(), mem.packet.get());
                  if (r == AVERROR_EOF)
                    break;
                  check(r);
                  if (mem.packet->stream_index == mem.stream &&
                      mem.packet->pts != AV_NOPTS_VALUE)
                    result->times.push_back(mem.packet->pts * av_q2d(tb));
                  av_packet_unref(mem.packet.get());
                }
                return JobOutcome::value(std::move(result));
              },
              std::move(extraStop)),
          [](ResultConversion &c) {
            auto *result = static_cast<PacketTimes *>(c.payload());
            if (result->none)
              return c.engine().null();
            return parse(c, Json(result->times).dump());
          },
          true, std::move(reservation));
    }
    const auto resolved = s->path(pathArgument(en, a.at(0), reservation));
    std::vector<ResourceLease> leases;
    s->staging->lease(resolved, leases);
    return run.submit(
        run.executor(),
        makeMediaJob(
            "packetTimes", s->hooks(),
            JobCost{resolved.size(), checkedMul(max, sizeof(double)), 0},
            std::move(leases),
            [limits = s->limits, resolved, max](MediaStop stop) {
              Input i;
              i.open(*limits, stop, resolved, false, 0, false);
              auto result = std::make_unique<PacketTimes>();
              if (i.stream < 0) {
                result->none = true;
                return JobOutcome::value(std::move(result));
              }
              const auto tb = i.format->streams[i.stream]->time_base;
              while (result->times.size() < max) {
                // Between packets (evidence restriction Q2.3).
                stop.check();
                int r = av_read_frame(i.format.get(), i.packet.get());
                if (r == AVERROR_EOF)
                  break;
                check(r);
                if (i.packet->stream_index == i.stream &&
                    i.packet->pts != AV_NOPTS_VALUE)
                  result->times.push_back(i.packet->pts * av_q2d(tb));
                av_packet_unref(i.packet.get());
              }
              return JobOutcome::value(std::move(result));
            },
            std::move(extraStop)),
        [](ResultConversion &c) {
          auto *result = static_cast<PacketTimes *>(c.payload());
          if (result->none)
            return c.engine().null();
          return parse(c, Json(result->times).dump());
        },
        true, std::move(reservation));
  });
  bind("packetTiming", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    const double requested = en.toNumber(a.at(1));
    const size_t max =
        !(requested > 0) ? 0
        : requested >= double(s->limits->maxFrames)
            ? s->limits->maxFrames
            : size_t(requested);
    std::stop_token extraStop =
        a.size() > 2 ? s->cancelTokenFromJs(en, a[2]) : std::stop_token{};
    if (en.isBytes(a.at(0))) {
      if (en.byteLength(a.at(0)) > s->limits->maxBytes)
        throw std::runtime_error("native media input byte quota exceeded");
      std::vector<uint8_t> bytes =
          snapshotBytes(en, a.at(0), "Media packetTiming bytes", reservation);
      const uint64_t byteCount = bytes.size();
      return run.submit(
          run.executor(),
          makeMediaJob(
              "packetTiming", s->hooks(),
              JobCost{byteCount, checkedMul(max, sizeof(double)), 0}, {},
              [limits = s->limits, bytes = std::move(bytes),
               max](MediaStop stop) mutable {
                MemoryInput mem;
                mem.open(*limits, stop, std::move(bytes));
                return JobOutcome::value(collectPacketTiming(
                    mem.format.get(), mem.packet.get(), mem.stream, max, stop));
              },
              std::move(extraStop)),
          &packetTimingToJs, true, std::move(reservation));
    }
    const auto resolved = s->path(pathArgument(en, a.at(0), reservation));
    std::vector<ResourceLease> leases;
    s->staging->lease(resolved, leases);
    return run.submit(
        run.executor(),
        makeMediaJob(
            "packetTiming", s->hooks(),
            JobCost{resolved.size(), checkedMul(max, sizeof(double)), 0},
            std::move(leases),
            [limits = s->limits, resolved, max](MediaStop stop) {
              Input i;
              i.open(*limits, stop, resolved, false, 0, false);
              return JobOutcome::value(collectPacketTiming(
                  i.format.get(), i.packet.get(), i.stream, max, stop));
            },
            std::move(extraStop)),
        &packetTimingToJs, true, std::move(reservation));
  });
  // Resolves with the reader's id once its inputs and graph are open. A
  // reader that fails to open is retired, so its id never reaches the guest.
  bind("openFilter", [s](auto &en, const auto &a) {
    s->room();
    AsyncRun &run = s->run();
    Reservation reservation = run.reserve();
    uint64_t bytes = 0;
    Json opts = optionsArgument(en, a.at(0), reservation, bytes);
    nodetool::jobs::ResourceOptions resource;
    FilterSpec spec = s->filter(opts, resource.dependencies);
    const int id = ++s->id;
    auto control = ResourceControl::create(
        "native media reader " + std::to_string(id),
        std::make_unique<ReaderBody>(s->limits), run.executor(),
        std::move(resource));
    s->readers[id] = Session{control};
    try {
      return run.submit(
          control->operations(),
          makeSessionOperation<ReaderBody>(
              control, "openFilter", s->hooks(), JobCost{bytes, 0, 0},
              [spec = std::move(spec)](ReaderBody &body,
                                       ResourceOperationContext &context) {
                try {
                  body.filter.init(*body.limits, body.stop(), spec);
                } catch (const std::exception &e) {
                  context.retireSession(e.what());
                  throw;
                }
                return JobOutcome::value(nullptr);
              }),
          [id](js::Engine &engine, JobPayload *) { return engine.number(id); },
          true, std::move(reservation));
    } catch (...) {
      s->readers.erase(id);
      control->abort("native media reader was refused");
      throw;
    }
  });
  bind("next", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    int id = intArg(en, a.at(0));
    auto it = s->readers.find(id);
    if (it == s->readers.end())
      throw std::runtime_error("native media reader closed");
    // Optional: batch audio frames up to about `batchSec` seconds for each
    // call, and make 16-bit samples from the float output. Video ignores
    // both. A batch is reserved at the audio ceiling, not the video one.
    double batchSec = 0.0;
    if (a.size() > 1 && en.isNumber(a[1])) {
      const double raw = en.toNumber(a[1]);
      if (!std::isfinite(raw) || raw > kMaxBatchSec)
        throw std::runtime_error("RangeError: native media batchSec out of range");
      batchSec = std::max(0.0, raw);
    }
    const bool s16 = a.size() > 2 && en.toBoolean(a[2]);
    constexpr uint64_t kAudioBatchBytes = 8ull * 1024 * 1024;
    const uint64_t cap = batchSec > 0
                             ? std::min(s->limits->frameBytes(), kAudioBatchBytes)
                             : s->limits->frameBytes();
    auto control = it->second.control;
    return run.submit(
        control->operations(),
        makeSessionOperation<ReaderBody>(
            control, "next", s->hooks(), JobCost{0, cap, 0},
            [cap, batchSec, s16](ReaderBody &body, ResourceOperationContext &) {
              auto out = std::make_unique<DecodedFrame>();
              auto pull = [&] {
                if (body.pending)
                  return std::move(body.pending);
                if (body.ended)
                  return decltype(body.pending){};
                return body.filter.next();
              };
              auto f = pull();
              if (!f) {
                body.ended = true;
                out->end = true;
                return JobOutcome::value(std::move(out));
              }
              out->pts = f->pts * av_q2d(f->time_base);
              if (f->width) {
                body.limits->pixels(f->width, f->height);
                extractFrameMetadata(f.get(), out->metadata);
                out->video = true;
                out->width = f->width;
                out->height = f->height;
                if (f->format == AV_PIX_FMT_RGBA) {
                  const size_t size = size_t(f->width) * f->height * 4;
                  if (size > cap)
                    throw std::runtime_error(
                        "native media frame exceeds its reserved size");
                  out->bytes.resize(size);
                  for (int y = 0; y < f->height; ++y)
                    std::memcpy(out->bytes.data() + size_t(y) * f->width * 4,
                                f->data[0] + y * f->linesize[0],
                                size_t(f->width) * 4);
                } else if (!body.filter.allowNonRgba) {
                  throw std::runtime_error(
                      "native media expected RGBA output");
                }
                return JobOutcome::value(std::move(out));
              }
              out->channels = f->ch_layout.nb_channels;
              out->sampleRate = f->sample_rate;
              const double rawTarget =
                  batchSec * static_cast<double>(f->sample_rate) *
                  static_cast<double>(f->ch_layout.nb_channels) * 4.0;
              const uint64_t maxTarget = s16 ? cap * 2 : cap;
              const uint64_t target =
                  (!std::isfinite(rawTarget) || rawTarget <= 0.0)
                      ? 0
                      : (rawTarget >= static_cast<double>(maxTarget)
                             ? maxTarget
                             : static_cast<uint64_t>(rawTarget));
              uint64_t sourceBytes = 0;
              // The bytes of the output so far are in `out->bytes`.
              for (;;) {
                extractFrameMetadata(f.get(), out->metadata);
                if (f->format != AV_SAMPLE_FMT_FLT)
                  throw std::runtime_error(
                      "native media expected interleaved float output");
                const size_t count =
                    size_t(f->nb_samples) * f->ch_layout.nb_channels;
                const size_t size = count * 4;
                if (size > body.limits->maxBytes)
                  throw std::runtime_error("native media audio quota exceeded");
                const size_t outSize = s16 ? count * 2 : size;
                if (out->bytes.size() + outSize > cap) {
                  if (out->bytes.empty())
                    throw std::runtime_error(
                        "native media frame exceeds its reserved size");
                  body.pending = std::move(f);
                  break;
                }
                const size_t at = out->bytes.size();
                if (s16) {
                  out->bytes.resize(at + outSize);
                  const float *in = reinterpret_cast<const float *>(f->data[0]);
                  auto *dst = out->bytes.data() + at;
                  for (size_t i = 0; i < count; ++i) {
                    // As the guest's Math.max(-1, Math.min(1, s)) followed
                    // by s < 0 ? s * 0x8000 : s * 0x7fff, truncated.
                    double v = in[i];
                    int16_t q = 0;
                    if (!std::isnan(v)) {
                      v = std::max(-1.0, std::min(1.0, v));
                      q = int16_t(v < 0 ? v * 0x8000 : v * 0x7fff);
                    }
                    dst[i * 2] = uint8_t(uint16_t(q) & 0xff);
                    dst[i * 2 + 1] = uint8_t(uint16_t(q) >> 8);
                  }
                } else {
                  out->bytes.insert(out->bytes.end(), f->data[0],
                                    f->data[0] + size);
                }
                sourceBytes += size;
                if (sourceBytes >= target)
                  break;
                f = body.filter.next();
                if (!f) {
                  body.ended = true;
                  break;
                }
              }
              return JobOutcome::value(std::move(out));
            }),
        convertFrame, true);
  });
  // Explicit close: operations already accepted still run, in order, then
  // the reader's body is destroyed (design section 4.8).
  bind("close", [s](auto &en, const auto &a) {
    auto it = s->readers.find(intArg(en, a.at(0)));
    if (it != s->readers.end()) {
      auto control = std::move(it->second.control);
      s->readers.erase(it);
      control->close();
    }
    return en.undefined();
  });
  // Synchronous: checks the grant and registers the session. The output
  // file is created by the first write.
  bind("openEncoder", [s](auto &en, const auto &a) {
    s->room();
    AsyncRun &run = s->run();
    const js::Value object = a.at(0);
    if (!en.isObject(object) || en.isFunction(object))
      throw std::invalid_argument("Media encoder options must be an object");
    Reservation reservation = run.reserve();
    nodetool::jobs::ResourceOptions resource;
    const auto path =
        s->path(stringField(en, object, "outPath", reservation), true);
    EncoderSpec spec = encoderSpec(en, object, reservation);
    std::vector<EncoderSpec> fallbacks = parseFallbackSpecs(
        en, object, spec.fps, spec.width, spec.height, reservation);
    const js::Value noReorderVal = en.get(object, "noReorder");
    if (!en.isUndefined(noReorderVal) && !en.isNull(noReorderVal) &&
        en.toBoolean(noReorderVal)) {
      spec.noReorder = true;
      for (auto &fb : fallbacks)
        fb.noReorder = true;
    }
    const AVPixelFormat requestedFmt = av_get_pix_fmt(spec.pixelFormat.c_str());
    if (fallbacks.empty()) {
      s->limits->encoder(spec.codec, requestedFmt);
    } else {
      bool anyValid = false;
      std::string firstErr;
      try {
        s->limits->encoder(spec.codec, requestedFmt);
        anyValid = true;
      } catch (const std::exception &err) {
        firstErr = err.what();
      }
      for (const auto &fb : fallbacks) {
        if (!fb.invalid.empty())
          continue;
        try {
          s->limits->encoder(fb.codec, requestedFmt);
          anyValid = true;
          break;
        } catch (const std::exception &err) {
          if (firstErr.empty())
            firstErr = err.what();
        }
      }
      if (!anyValid)
        throw std::runtime_error(
            firstErr.empty() ? "native media encoder unavailable" : firstErr);
    }
    s->staging->lease(path, resource.dependencies);
    const bool png =
        stringField(en, object, "input", reservation, "rgba") == "png";
    // Keeps the charge for what the session holds, for as long as it does.
    // It can be more than was reserved for the copies: a default value, a
    // diagnostic, or a resolved path longer than the guest's. The growth is
    // charged, or refused, before the session exists.
    uint64_t encBytes = spec.bytes();
    for (const auto &fb : fallbacks)
      encBytes = nodetool::jobs::checkedAdd(encBytes, fb.bytes());
    const uint64_t kept = nodetool::jobs::checkedAdd(encBytes, path.size());
    if (kept > reservation.bytes())
      reservation.reserveSnapshot(kept - reservation.bytes());
    else
      reservation.releaseSnapshot(reservation.bytes() - kept);
    reservation.retain();
    auto body = std::make_unique<EncoderBody>(s->limits, std::move(reservation));
    body->encoder.limits = body->limits.get();
    body->encoder.stop = MediaStop(body->bridge, body->limits->hooks);
    body->encoder.maxOutputBytes = maxOutputBytesField(en, object, *s->limits);
    body->encoder.spec = std::move(spec);
    body->encoder.fallbackSpecs = std::move(fallbacks);
    body->encoder.path = path;
    const int id = ++s->id;
    s->encoders[id] = Session{
        ResourceControl::create("native media encoder " + std::to_string(id),
                                std::move(body), run.executor(),
                                std::move(resource)),
        png};
    return en.number(id);
  });
  // A failed write retires the encoder, so no finish can publish a file
  // without it. A write that fails in the session's queue rejects the
  // operations queued behind it, a finish among them, with its error. A
  // write refused at the call (a quota, its snapshot, admission) closes the
  // session: the writes accepted before it still run, and every later write
  // and finish fails with its error.
  bind("write", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    int id = intArg(en, a.at(0));
    auto it = s->encoders.find(id);
    if (it == s->encoders.end())
      throw std::runtime_error("native media encoder closed");
    if (!it->second.failure.empty())
      throw std::runtime_error(it->second.failure);
    auto control = it->second.control;
    const bool png = it->second.pngInput;
    try {
      if (en.byteLength(a.at(1)) > s->limits->maxBytes)
        throw std::runtime_error("native media input byte quota exceeded");
      Reservation reservation = run.reserve();
      std::vector<uint8_t> bytes =
          snapshotBytes(en, a.at(1), "Media frame", reservation);
      int w = 0, h = 0;
      if (png) {
        // stb_image decodes on the worker, as before: the evidence does not
        // cover it on another thread.
        uint32_t width = 0, height = 0;
        imageSize(bytes.data(), bytes.size(), width, height);
        reservation.reserveSnapshot(
            checkedMul(checkedMul(width, height), 4));
        RgbaImage decoded = decodeImage(bytes.data(), bytes.size());
        reservation.releaseSnapshot(bytes.size());
        bytes = std::move(decoded.pixels);
        w = int(decoded.width);
        h = int(decoded.height);
      }
      const uint64_t size = bytes.size();
      const uint64_t number = it->second.writes + 1;
      js::Value promise = run.submit(
          control->operations(),
          makeSessionOperation<EncoderBody>(
              control, "write", s->hooks(),
              JobCost{size, 0, checkedMul(size, 2)},
              [bytes = std::move(bytes), png, w, h,
               number](EncoderBody &body, ResourceOperationContext &context) {
                try {
                  // A write before this one never reached the session, such
                  // as one the run's admission queue refused.
                  if (body.encoder.applied + 1 != number)
                    throw std::runtime_error(
                        "native media encoder write " +
                        std::to_string(body.encoder.applied + 1) +
                        " was refused before it ran");
                  body.encoder.write(bytes, png, w, h);
                  body.encoder.applied = number;
                } catch (const std::exception &e) {
                  context.retireSession(e.what());
                  throw;
                }
                return JobOutcome::value(nullptr);
              }),
          nullptr, true, std::move(reservation));
      it->second.writes = number;
      return promise;
    } catch (const std::exception &e) {
      s->failEncoder(id, e.what());
      throw;
    } catch (...) {
      s->failEncoder(id, "native media write failed");
      throw;
    }
  });
  // The terminal operation: it runs after the writes accepted before it,
  // publishes only when they all succeeded, and nothing is accepted after
  // it. An abort before it starts supersedes it.
  bind("finish", [s](auto &en, const auto &a) {
    s->poll();
    AsyncRun &run = s->run();
    int id = intArg(en, a.at(0));
    auto it = s->encoders.find(id);
    if (it == s->encoders.end())
      throw std::runtime_error("native media encoder closed");
    if (!it->second.failure.empty())
      throw std::runtime_error(it->second.failure);
    auto control = it->second.control;
    const uint64_t writes = it->second.writes;
    return run.submit(
        control->terminal(),
        makeSessionOperation<EncoderBody>(
            control, "finish", s->hooks(), JobCost{},
            [writes](EncoderBody &body, ResourceOperationContext &context) {
              if (context.precedingFailed())
                throw std::runtime_error(
                    "native media encoder failed before finish");
              // Publishes only the whole sequence: every write submitted
              // before finish succeeded.
              if (body.encoder.applied != writes)
                throw std::runtime_error(
                    "native media encoder write " +
                    std::to_string(body.encoder.applied + 1) +
                    " was refused before it ran");
              body.encoder.finish();
              return JobOutcome::value(nullptr);
            }),
        nullptr, true);
  });
  // Rejects the queued operations with an AbortError, asks the running one
  // to stop, and destroys the encoder once it returned. A finish that is
  // already running may still publish.
  bind("abort", [s](auto &en, const auto &a) {
    auto it = s->encoders.find(intArg(en, a.at(0)));
    if (it != s->encoders.end()) {
      auto control = std::move(it->second.control);
      s->encoders.erase(it);
      control->abort("native media encoder was aborted");
    }
    return en.undefined();
  });
}
} // namespace gr::host
