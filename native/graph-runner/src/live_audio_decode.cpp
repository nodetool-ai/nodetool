// Audio decoder & resampler for LiveSession prepare thread (design 5.5 rule 3, 10.4).
// Every FFmpeg C resource is immediately wrapped in an RAII unique_ptr deleter
// (native rule 6). Runs on the prepare thread; never touches realtime threads.
#include "live_session_internal.h"

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/error.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
}

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <limits>
#include <stdexcept>

namespace gr::detail {
namespace {

constexpr size_t kMaxDecodedAudioFrames = size_t{48000} * size_t{600}; // 10 minutes cap at 48 kHz
constexpr const char* kAllowedAudioDemuxers =
    "wav,mp3,flac,ogg,aac,aiff,matroska,webm,mov,mp4,m4a,3gp,caf,opus";

// Deny all secondary file/network opens from FFmpeg demuxers (S3 / DEVELOPMENT_STANDARDS §16).
int denySecondaryIoOpen(AVFormatContext*, AVIOContext**, const char*, int, AVDictionary**) {
  return AVERROR(EPERM);
}

int denySecondaryIoClose(AVFormatContext*, AVIOContext*) {
  return 0;
}

struct DictDeleter {
  void operator()(AVDictionary* d) const noexcept {
    if (d) av_dict_free(&d);
  }
};

struct AvioMem {
  const uint8_t* data = nullptr;
  size_t size = 0;
  size_t pos = 0;
};

int readPacket(void* opaque, uint8_t* buf, int bufSize) {
  auto* mem = static_cast<AvioMem*>(opaque);
  if (!mem || bufSize <= 0 || mem->pos >= mem->size) return AVERROR_EOF;
  const size_t avail = mem->size - mem->pos;
  const size_t count = std::min<size_t>(avail, static_cast<size_t>(bufSize));
  std::memcpy(buf, mem->data + mem->pos, count);
  mem->pos += count;
  return static_cast<int>(count);
}

int64_t seekPacket(void* opaque, int64_t offset, int whence) {
  auto* mem = static_cast<AvioMem*>(opaque);
  if (!mem) return AVERROR(EINVAL);
  if (whence == AVSEEK_SIZE) return static_cast<int64_t>(mem->size);
  int64_t next = 0;
  if (whence == SEEK_SET) next = offset;
  else if (whence == SEEK_CUR) next = static_cast<int64_t>(mem->pos) + offset;
  else if (whence == SEEK_END) next = static_cast<int64_t>(mem->size) + offset;
  else return AVERROR(EINVAL);
  if (next < 0 || static_cast<size_t>(next) > mem->size) return AVERROR(EINVAL);
  mem->pos = static_cast<size_t>(next);
  return next;
}

struct AvioDeleter {
  void operator()(AVIOContext* ctx) const noexcept {
    if (!ctx) return;
    if (ctx->buffer) av_freep(static_cast<void*>(&ctx->buffer));
    avio_context_free(&ctx);
  }
};
struct FormatDeleter {
  void operator()(AVFormatContext* ctx) const noexcept {
    if (ctx) avformat_close_input(&ctx);
  }
};
struct CodecDeleter {
  void operator()(AVCodecContext* ctx) const noexcept {
    if (ctx) avcodec_free_context(&ctx);
  }
};
struct SwrDeleter {
  void operator()(SwrContext* ctx) const noexcept {
    if (ctx) swr_free(&ctx);
  }
};
struct PacketDeleter {
  void operator()(AVPacket* pkt) const noexcept {
    if (pkt) av_packet_free(&pkt);
  }
};
struct FrameDeleter {
  void operator()(AVFrame* frame) const noexcept {
    if (frame) av_frame_free(&frame);
  }
};

std::string ffError(int err) {
  char buf[AV_ERROR_MAX_STRING_SIZE]{};
  av_strerror(err, buf, sizeof(buf));
  return std::string(buf);
}

}  // namespace

std::vector<uint8_t> decodeBase64(const std::string& input) {
  static constexpr std::array<int8_t, 256> kTable = [] {
    std::array<int8_t, 256> t{};
    t.fill(-1);
    for (int i = 'A'; i <= 'Z'; ++i) t[static_cast<size_t>(i)] = static_cast<int8_t>(i - 'A');
    for (int i = 'a'; i <= 'z'; ++i) t[static_cast<size_t>(i)] = static_cast<int8_t>(i - 'a' + 26);
    for (int i = '0'; i <= '9'; ++i) t[static_cast<size_t>(i)] = static_cast<int8_t>(i - '0' + 52);
    t[static_cast<size_t>('+')] = 62;
    t[static_cast<size_t>('-')] = 62;
    t[static_cast<size_t>('/')] = 63;
    t[static_cast<size_t>('_')] = 63;
    return t;
  }();

  std::vector<uint8_t> out;
  out.reserve((input.size() * 3) / 4);
  uint32_t accum = 0;
  unsigned bits = 0;
  for (unsigned char c : input) {
    if (c == '=' || c == '\r' || c == '\n' || c == ' ' || c == '\t') continue;
    const int8_t val = kTable[c];
    if (val < 0) continue;
    accum = (accum << 6u) | static_cast<uint32_t>(val);
    bits += 6u;
    if (bits >= 8u) {
      bits -= 8u;
      out.push_back(static_cast<uint8_t>((accum >> bits) & 0xffu));
    }
  }
  return out;
}

std::vector<float> decodeAudioToPlanarFloat32(const uint8_t* data,
                                              size_t size,
                                              unsigned targetSampleRate,
                                              unsigned targetChannels) {
  if (!data || size == 0) {
    throw std::runtime_error("Empty audio input");
  }
  if ((targetSampleRate != 44100 && targetSampleRate != 48000) || (targetChannels != 1 && targetChannels != 2)) {
    throw std::runtime_error("Unsupported target audio format");
  }

  AvioMem mem{data, size, 0};
  constexpr int kBufSize = 32768;
  auto* avioBuf = static_cast<uint8_t*>(av_malloc(kBufSize));
  if (!avioBuf) throw std::runtime_error("av_malloc failed for audio decode buffer");

  std::unique_ptr<AVIOContext, AvioDeleter> avio(
      avio_alloc_context(avioBuf, kBufSize, 0, &mem, &readPacket, nullptr, &seekPacket));
  if (!avio) {
    av_free(avioBuf);
    throw std::runtime_error("avio_alloc_context failed");
  }

  AVFormatContext* rawFmt = avformat_alloc_context();
  if (!rawFmt) throw std::runtime_error("avformat_alloc_context failed");
  rawFmt->pb = avio.get();
  rawFmt->flags = static_cast<int>(static_cast<unsigned>(rawFmt->flags) | static_cast<unsigned>(AVFMT_FLAG_CUSTOM_IO));
  rawFmt->io_open = &denySecondaryIoOpen;
  rawFmt->io_close2 = &denySecondaryIoClose;
  rawFmt->format_whitelist = av_strdup(kAllowedAudioDemuxers);
  rawFmt->protocol_whitelist = av_strdup("");
  if (!rawFmt->format_whitelist || !rawFmt->protocol_whitelist) {
    avformat_free_context(rawFmt);
    throw std::runtime_error("av_strdup failed for FFmpeg demuxer allowlist");
  }

  AVDictionary* rawOpts = nullptr;
  av_dict_set(&rawOpts, "format_whitelist", kAllowedAudioDemuxers, 0);
  av_dict_set(&rawOpts, "protocol_whitelist", "", 0);
  std::unique_ptr<AVDictionary, DictDeleter> opts(rawOpts);
  AVDictionary* openOpts = opts.release();

  int rc = avformat_open_input(&rawFmt, nullptr, nullptr, &openOpts);
  opts.reset(openOpts);
  if (rc < 0) {
    throw std::runtime_error("avformat_open_input failed: " + ffError(rc));
  }
  std::unique_ptr<AVFormatContext, FormatDeleter> fmt(rawFmt);

  rc = avformat_find_stream_info(fmt.get(), nullptr);
  if (rc < 0) {
    throw std::runtime_error("avformat_find_stream_info failed: " + ffError(rc));
  }

  const int streamIdx = av_find_best_stream(fmt.get(), AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
  if (streamIdx < 0) {
    throw std::runtime_error("No audio stream found in encoded audio");
  }
  AVStream* stream = fmt->streams[streamIdx];
  const AVCodec* decoder = avcodec_find_decoder(stream->codecpar->codec_id);
  if (!decoder) {
    throw std::runtime_error("Unsupported audio codec");
  }

  std::unique_ptr<AVCodecContext, CodecDeleter> codec(avcodec_alloc_context3(decoder));
  if (!codec) throw std::runtime_error("avcodec_alloc_context3 failed");
  rc = avcodec_parameters_to_context(codec.get(), stream->codecpar);
  if (rc < 0) throw std::runtime_error("avcodec_parameters_to_context failed: " + ffError(rc));
  rc = avcodec_open2(codec.get(), decoder, nullptr);
  if (rc < 0) throw std::runtime_error("avcodec_open2 failed: " + ffError(rc));

  AVChannelLayout outLayout{};
  av_channel_layout_default(&outLayout, static_cast<int>(targetChannels));
  AVChannelLayout inLayout{};
  if (codec->ch_layout.nb_channels > 0) {
    av_channel_layout_copy(&inLayout, &codec->ch_layout);
  } else {
    av_channel_layout_default(&inLayout, 2);
  }

  SwrContext* rawSwr = nullptr;
  rc = swr_alloc_set_opts2(&rawSwr, &outLayout, AV_SAMPLE_FMT_FLTP, static_cast<int>(targetSampleRate),
                           &inLayout, codec->sample_fmt, codec->sample_rate, 0, nullptr);
  av_channel_layout_uninit(&outLayout);
  av_channel_layout_uninit(&inLayout);
  if (rc < 0 || !rawSwr) {
    throw std::runtime_error("swr_alloc_set_opts2 failed: " + ffError(rc));
  }
  std::unique_ptr<SwrContext, SwrDeleter> swr(rawSwr);
  rc = swr_init(swr.get());
  if (rc < 0) throw std::runtime_error("swr_init failed: " + ffError(rc));

  std::unique_ptr<AVPacket, PacketDeleter> packet(av_packet_alloc());
  std::unique_ptr<AVFrame, FrameDeleter> frame(av_frame_alloc());
  if (!packet || !frame) throw std::runtime_error("Failed to allocate AVPacket/AVFrame");

  std::array<std::vector<float>, 2> planes;
  auto drainSwr = [&](const uint8_t** inData, int inSamples) -> int {
    const int outCap = std::max<int>(
        256, static_cast<int>(av_rescale_rnd(swr_get_delay(swr.get(), codec->sample_rate) + inSamples,
                                             targetSampleRate, std::max(codec->sample_rate, 1), AV_ROUND_UP)));
    std::array<std::vector<float>, 2> tmp;
    uint8_t* dstPtrs[2]{nullptr, nullptr};
    for (unsigned c = 0; c < targetChannels; ++c) {
      tmp[c].resize(static_cast<size_t>(outCap));
      dstPtrs[c] = reinterpret_cast<uint8_t*>(tmp[c].data());
    }
    const int converted = swr_convert(swr.get(), dstPtrs, outCap, inData, inSamples);
    if (converted < 0) throw std::runtime_error("swr_convert failed: " + ffError(converted));
    if (converted == 0) return 0;
    if (planes[0].size() + static_cast<size_t>(converted) > kMaxDecodedAudioFrames) {
      throw std::runtime_error("Decoded audio exceeds session duration limit");
    }
    for (unsigned c = 0; c < targetChannels; ++c) {
      const size_t prev = planes[c].size();
      planes[c].resize(prev + static_cast<size_t>(converted));
      for (int i = 0; i < converted; ++i) {
        const float s = tmp[c][static_cast<size_t>(i)];
        planes[c][prev + static_cast<size_t>(i)] = std::isfinite(s) ? s : 0.0f;
      }
    }
    return converted;
  };

  auto receiveFrames = [&] {
    for (;;) {
      const int r = avcodec_receive_frame(codec.get(), frame.get());
      if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) break;
      if (r < 0) throw std::runtime_error("avcodec_receive_frame failed: " + ffError(r));
      const int nbPlanes = av_sample_fmt_is_planar(codec->sample_fmt) ? std::max(frame->ch_layout.nb_channels, 1) : 1;
      std::vector<const uint8_t*> inPlanes(static_cast<size_t>(nbPlanes), nullptr);
      for (int p = 0; p < nbPlanes; ++p) {
        inPlanes[static_cast<size_t>(p)] = frame->extended_data[p];
      }
      (void)drainSwr(inPlanes.data(), frame->nb_samples);
      av_frame_unref(frame.get());
    }
  };

  for (;;) {
    rc = av_read_frame(fmt.get(), packet.get());
    if (rc == AVERROR_EOF) break;
    if (rc < 0) throw std::runtime_error("av_read_frame failed: " + ffError(rc));
    if (packet->stream_index == streamIdx) {
      for (;;) {
        rc = avcodec_send_packet(codec.get(), packet.get());
        if (rc == AVERROR(EAGAIN)) {
          receiveFrames();
          continue;
        }
        if (rc < 0) {
          av_packet_unref(packet.get());
          throw std::runtime_error("avcodec_send_packet failed: " + ffError(rc));
        }
        receiveFrames();
        break;
      }
    }
    av_packet_unref(packet.get());
  }
  rc = avcodec_send_packet(codec.get(), nullptr);
  if (rc < 0 && rc != AVERROR_EOF) {
    throw std::runtime_error("avcodec_send_packet flush failed: " + ffError(rc));
  }
  receiveFrames();
  while (drainSwr(nullptr, 0) > 0) {}

  const size_t totalFrames = planes[0].size();
  if (totalFrames == 0) {
    throw std::runtime_error("Decoded audio produced zero frames");
  }
  std::vector<float> planar(totalFrames * targetChannels);
  for (unsigned c = 0; c < targetChannels; ++c) {
    std::memcpy(planar.data() + c * totalFrames, planes[c].data(), totalFrames * sizeof(float));
  }
  return planar;
}

}  // namespace gr::detail
