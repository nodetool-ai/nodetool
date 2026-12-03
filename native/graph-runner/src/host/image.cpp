#include "host/image.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <exception>
#include <limits>
#include <memory>
#include <stdexcept>
#include <thread>
#include <webp/decode.h>
#ifdef GR_HAVE_ZLIB
#include <zlib.h>
#endif

#define STB_IMAGE_IMPLEMENTATION
#define STBI_NO_HDR
#define STBI_NO_PIC
#define STBI_FAILURE_USERMSG
#include <stb_image.h>
#ifndef GR_HAVE_ZLIB
#define STB_IMAGE_WRITE_IMPLEMENTATION
#define STBI_WRITE_NO_STDIO
#include <stb_image_write.h>
#endif

namespace gr::host {
RgbaImage decodeImage(const uint8_t* data, size_t size) {
  if (size > size_t(std::numeric_limits<int>::max())) throw std::runtime_error("encoded image is too large");
  uint32_t checkedW = 0, checkedH = 0;
  imageSize(data, size, checkedW, checkedH);
  if (checkedW > 65535 || checkedH > 65535 || size_t(checkedW) * checkedH > 16777216) throw std::runtime_error("Image exceeds native pixel limit");
  if (size >= 12 && data[0] == 'R' && data[8] == 'W') {
    RgbaImage out{checkedW, checkedH, std::vector<uint8_t>(size_t(checkedW) * checkedH * 4)};
    if (!WebPDecodeRGBAInto(data, size, out.pixels.data(), out.pixels.size(), checkedW * 4)) throw std::runtime_error("cannot decode WebP");
    return out;
  }
  int w = 0, h = 0, channels = 0;
  std::unique_ptr<stbi_uc, decltype(&stbi_image_free)> pixels(stbi_load_from_memory(data, int(size), &w, &h, &channels, 4), stbi_image_free);
  if (!pixels) {
    throw std::runtime_error(std::string("cannot decode image: ") + stbi_failure_reason());
  }
  RgbaImage out;
  out.width = uint32_t(w);
  out.height = uint32_t(h);
  out.pixels.assign(pixels.get(), pixels.get() + size_t(w) * size_t(h) * 4);
  return out;
}

void imageSize(const uint8_t* data, size_t size, uint32_t& width, uint32_t& height) {
  if (size > size_t(std::numeric_limits<int>::max())) throw std::runtime_error("encoded image is too large");
  int w = 0, h = 0, channels = 0;
  if (size >= 12 && data[0] == 'R' && data[8] == 'W') {
    if (!WebPGetInfo(data, size, &w, &h)) throw std::runtime_error("cannot read WebP size");
    width = uint32_t(w); height = uint32_t(h); return;
  }
  if (!stbi_info_from_memory(data, int(size), &w, &h, &channels)) {
    throw std::runtime_error(std::string("cannot read image size: ") + stbi_failure_reason());
  }
  width = uint32_t(w);
  height = uint32_t(h);
}

EncodedImageInfo encodedImageInfo(const uint8_t* data, size_t size) {
  EncodedImageInfo out;
  imageSize(data, size, out.width, out.height);
  int iw = 0, ih = 0, channels = 0;
  stbi_info_from_memory(data, int(size), &iw, &ih, &channels);
  WebPBitstreamFeatures features{};
  if (WebPGetFeatures(data, size, &features) == VP8_STATUS_OK) channels = features.has_alpha ? 4 : 3;
  out.channels = channels;
  out.format = size >= 12 && data[0] == 'R' && data[8] == 'W' ? "webp"
      : size >= 8 && data[0] == 137 && data[1] == 80 ? "png"
      : size >= 2 && data[0] == 255 && data[1] == 216 ? "jpeg"
      : size >= 6 && data[0] == 'G' && data[1] == 'I' ? "gif"
      : size >= 2 && data[0] == 'B' && data[1] == 'M' ? "bmp" : "unknown";
  return out;
}

#ifdef GR_HAVE_ZLIB
namespace {

void writeBE32(uint8_t* dst, uint32_t v) noexcept {
  dst[0] = uint8_t((v >> 24u) & 0xffu);
  dst[1] = uint8_t((v >> 16u) & 0xffu);
  dst[2] = uint8_t((v >> 8u) & 0xffu);
  dst[3] = uint8_t(v & 0xffu);
}

void appendBE32(std::vector<uint8_t>& out, uint32_t v) {
  uint8_t b[4];
  writeBE32(b, v);
  out.insert(out.end(), b, b + 4);
}

void appendChunk(std::vector<uint8_t>& out, const char type[4], const uint8_t* data, size_t len) {
  appendBE32(out, uint32_t(len));
  const size_t start = out.size();
  out.insert(out.end(), type, type + 4);
  if (len > 0) out.insert(out.end(), data, data + len);
  uLong c = crc32(0L, Z_NULL, 0);
  c = crc32(c, out.data() + start, uInt(4 + len));
  appendBE32(out, uint32_t(c));
}

}  // namespace
#endif

std::vector<uint8_t> encodePng(const uint8_t* rgba, uint32_t width, uint32_t height, uint64_t maxBytes) {
  const size_t count = size_t(width) * size_t(height);
  if (!width || !height || width > 65535 || height > 65535 || count > 16777216) {
    throw std::runtime_error("Invalid native image dimensions");
  }
  bool opaque = true;
  for (size_t i = 0; i < count; ++i) {
    if (rgba[i * 4 + 3] != 255) {
      opaque = false;
      break;
    }
  }
  const int channels = opaque ? 3 : 4;

#ifdef GR_HAVE_ZLIB
  // Parallel row-by-row zlib PNG encoder (O2 + O5):
  // - Uses fixed 64 KiB stack output chunks (no per-row vector zero-fill).
  // - Uses Z_RLE on Sub/Up-filtered scanlines (faster and smaller on both
  //   smooth gradients and photographic noise).
  // - Splits large images into independent horizontal strips compressed in
  //   parallel with raw deflate (-15) + Z_SYNC_FLUSH and joined into one
  //   standard RFC 1950 zlib stream via adler32_combine().
  // Fixed framing: 8 (sig) + 25 (IHDR) + 12 (IDAT framing) + 12 (IEND) = 57 bytes.
  constexpr uint64_t kPngOverhead = 57;
  constexpr uint64_t kZlibFraming = 6;  // 2-byte header + 4-byte adler32
  if (maxBytes < kPngOverhead + kZlibFraming) {
    throw std::runtime_error("PNG output exceeds its reserved size");
  }
  const uint64_t maxIdat = maxBytes - kPngOverhead;
  const size_t rowBytes = size_t(width) * size_t(channels);

  uint32_t strips = 1;
  if (count >= 65536 && height >= 32) {
    const uint32_t hw = std::max(1u, std::thread::hardware_concurrency());
    const uint32_t maxStrips = count >= 262144 ? 8u : 4u;
    strips = std::min({hw, maxStrips, height / 16u});
    if (strips < 1) strips = 1;
  }

  struct StripResult {
    std::vector<uint8_t> compressed;
    uLong adler = 0;
    size_t rawBytes = 0;
    std::string error;
    std::exception_ptr failure;
  };
  std::vector<StripResult> parts(strips);
  std::atomic<uint64_t> totalIdat{kZlibFraming};
  std::atomic<bool> overflow{false};

  auto stripAlphaRow = [width](const uint8_t* srcRgba, uint8_t* dstRgb) {
    for (uint32_t x = 0; x < width; ++x) {
      dstRgb[size_t(x) * 3] = srcRgba[size_t(x) * 4];
      dstRgb[size_t(x) * 3 + 1] = srcRgba[size_t(x) * 4 + 1];
      dstRgb[size_t(x) * 3 + 2] = srcRgba[size_t(x) * 4 + 2];
    }
  };

  auto compressStripBody = [&](uint32_t idx) {
    auto& st = parts[idx];
    const uint32_t y0 = uint32_t((uint64_t(height) * idx) / strips);
    const uint32_t y1 = uint32_t((uint64_t(height) * (idx + 1)) / strips);
    const bool isLast = (idx + 1 == strips);
    st.adler = adler32(0L, Z_NULL, 0);
    st.rawBytes = size_t(y1 - y0) * (1 + rowBytes);
    st.compressed.reserve(size_t(std::min<uint64_t>(maxIdat, std::max<size_t>(4096, st.rawBytes / 3))));

    z_stream zs{};
    if (deflateInit2(&zs, Z_BEST_SPEED, Z_DEFLATED, -15, 9, Z_RLE) != Z_OK) {
      st.error = "cannot initialize PNG compressor";
      return;
    }
    struct ZGuard {
      explicit ZGuard(z_stream *stream) : s(stream) {}
      ZGuard(const ZGuard &) = delete;
      ZGuard &operator=(const ZGuard &) = delete;
      z_stream* s;
      ~ZGuard() { deflateEnd(s); }
    } zguard{&zs};

    std::vector<uint8_t> filtered(1 + rowBytes);
    std::vector<uint8_t> curRgb;
    std::vector<uint8_t> prevRgb;
    if (opaque) {
      curRgb.resize(rowBytes);
      prevRgb.resize(rowBytes);
      if (y0 > 0) stripAlphaRow(rgba + size_t(y0 - 1) * size_t(width) * 4, prevRgb.data());
    }
    uint8_t outChunk[65536];

    auto pump = [&](const uint8_t* inData, size_t inLen, int flush) -> bool {
      zs.next_in = const_cast<Bytef*>(inData);
      zs.avail_in = uInt(inLen);
      for (;;) {
        if (overflow.load(std::memory_order_relaxed)) return false;
        zs.next_out = outChunk;
        zs.avail_out = sizeof(outChunk);
        const int r = deflate(&zs, flush);
        if (r != Z_OK && r != Z_STREAM_END && r != Z_BUF_ERROR) {
          st.error = "cannot encode PNG";
          return false;
        }
        const size_t got = sizeof(outChunk) - zs.avail_out;
        if (got > 0) {
          const uint64_t after = totalIdat.fetch_add(got, std::memory_order_relaxed) + got;
          if (after > maxIdat) {
            overflow.store(true, std::memory_order_relaxed);
            return false;
          }
          st.compressed.insert(st.compressed.end(), outChunk, outChunk + got);
        }
        if (flush == Z_FINISH) {
          if (r == Z_STREAM_END) return true;
          if (zs.avail_out > 0) {
            st.error = "cannot encode PNG";
            return false;
          }
        } else if (flush == Z_SYNC_FLUSH) {
          if (zs.avail_in == 0 && zs.avail_out > 0) return true;
        } else if (zs.avail_in == 0) {
          return true;
        }
      }
    };

    for (uint32_t y = y0; y < y1; ++y) {
      if (overflow.load(std::memory_order_relaxed)) return;
      const uint8_t* curRow = nullptr;
      const uint8_t* prevRow = nullptr;
      if (opaque) {
        stripAlphaRow(rgba + size_t(y) * size_t(width) * 4, curRgb.data());
        curRow = curRgb.data();
        prevRow = y > 0 ? prevRgb.data() : nullptr;
      } else {
        curRow = rgba + size_t(y) * rowBytes;
        prevRow = y > 0 ? rgba + size_t(y - 1) * rowBytes : nullptr;
      }

      if (y == 0) {
        filtered[0] = 1;
        std::memcpy(filtered.data() + 1, curRow, size_t(channels));
        for (size_t i = size_t(channels); i < rowBytes; ++i) {
          filtered[1 + i] = uint8_t(curRow[i] - curRow[i - size_t(channels)]);
        }
      } else {
        filtered[0] = 2;
        uint8_t* dst = filtered.data() + 1;
        for (size_t i = 0; i < rowBytes; ++i) {
          dst[i] = uint8_t(curRow[i] - prevRow[i]);
        }
      }

      st.adler = adler32(st.adler, filtered.data(), uInt(filtered.size()));
      const int flush = (y + 1 == y1) ? (isLast ? Z_FINISH : Z_SYNC_FLUSH) : Z_NO_FLUSH;
      if (!pump(filtered.data(), filtered.size(), flush)) return;
      if (opaque) std::swap(curRgb, prevRgb);
    }
  };
  auto compressStrip = [&](uint32_t idx) noexcept {
    try {
      compressStripBody(idx);
    } catch (...) {
      parts[idx].failure = std::current_exception();
    }
  };

  if (strips == 1) {
    compressStrip(0);
  } else {
    std::vector<std::thread> workers;
    workers.reserve(strips - 1);
    struct JoinGuard {
      explicit JoinGuard(std::vector<std::thread> &workers)
          : threads(workers) {}
      JoinGuard(const JoinGuard &) = delete;
      JoinGuard &operator=(const JoinGuard &) = delete;
      std::vector<std::thread>& threads;
      ~JoinGuard() {
        for (auto& t : threads) {
          if (t.joinable()) t.join();
        }
      }
    } joinGuard{workers};
    for (uint32_t i = 1; i < strips; ++i) workers.emplace_back(compressStrip, i);
    compressStrip(0);
  }

  if (overflow.load(std::memory_order_relaxed)) {
    throw std::runtime_error("PNG output exceeds its reserved size");
  }
  for (const auto& st : parts) {
    if (st.failure) {
      std::rethrow_exception(st.failure);
    }
    if (!st.error.empty()) throw std::runtime_error(st.error);
  }

  uint64_t idatLen = kZlibFraming;
  for (const auto& st : parts) idatLen += st.compressed.size();
  if (idatLen > maxIdat) throw std::runtime_error("PNG output exceeds its reserved size");
  if (idatLen > std::numeric_limits<uint32_t>::max()) {
    throw std::runtime_error("PNG output exceeds chunk size limit");
  }

  std::vector<uint8_t> png;
  png.reserve(size_t(kPngOverhead + idatLen));
  static constexpr uint8_t kSig[8] = {137, 80, 78, 71, 13, 10, 26, 10};
  png.insert(png.end(), kSig, kSig + 8);

  uint8_t ihdr[13] = {};
  writeBE32(ihdr, width);
  writeBE32(ihdr + 4, height);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  appendChunk(png, "IHDR", ihdr, 13);

  appendBE32(png, uint32_t(idatLen));
  const size_t idatTypeOff = png.size();
  static constexpr char kIdat[4] = {'I', 'D', 'A', 'T'};
  png.insert(png.end(), kIdat, kIdat + 4);
  // RFC 1950 zlib header: CMF=0x78 (deflate, 32K window), FLG=0x01 (fastest).
  png.push_back(0x78);
  png.push_back(0x01);
  uLong totalAdler = parts[0].adler;
  png.insert(png.end(), parts[0].compressed.begin(), parts[0].compressed.end());
  for (uint32_t i = 1; i < strips; ++i) {
    png.insert(png.end(), parts[i].compressed.begin(), parts[i].compressed.end());
    totalAdler = adler32_combine(totalAdler, parts[i].adler, z_off_t(parts[i].rawBytes));
  }
  appendBE32(png, uint32_t(totalAdler));

  uLong idatCrc = crc32(0L, Z_NULL, 0);
  idatCrc = crc32(idatCrc, png.data() + idatTypeOff, uInt(4 + idatLen));
  appendBE32(png, uint32_t(idatCrc));
  appendChunk(png, "IEND", nullptr, 0);
  return png;
#else
  std::vector<uint8_t> rgb;
  const uint8_t* source = rgba;
  if (opaque) {
    rgb.resize(count * 3);
    for (size_t i = 0; i < count; ++i) {
      rgb[i * 3] = rgba[i * 4];
      rgb[i * 3 + 1] = rgba[i * 4 + 1];
      rgb[i * 3 + 2] = rgba[i * 4 + 2];
    }
    source = rgb.data();
  }
  struct Sink {
    std::vector<uint8_t> out;
    uint64_t maxBytes;
    bool overflow = false;
  } sink{{}, maxBytes};
  auto append = [](void* context, void* data, int size) {
    auto* to = static_cast<Sink*>(context);
    if (to->overflow || size < 0 || uint64_t(size) > to->maxBytes - to->out.size()) {
      to->overflow = true;
      return;
    }
    auto* bytes = static_cast<uint8_t*>(data);
    to->out.insert(to->out.end(), bytes, bytes + size);
  };
  if (!stbi_write_png_to_func(append, &sink, int(width), int(height), channels, source,
                              int(width) * channels)) {
    throw std::runtime_error("cannot encode PNG");
  }
  if (sink.overflow) throw std::runtime_error("PNG output exceeds its reserved size");
  return std::move(sink.out);
#endif
}

std::string base64Encode(const uint8_t* data, size_t size) {
  static constexpr char kAlphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.resize(((size + 2) / 3) * 4);
  char* dst = out.data();
  size_t i = 0;
  for (; i + 2 < size; i += 3) {
    const uint32_t v = (uint32_t(data[i]) << 16u) |
                       (uint32_t(data[i + 1]) << 8u) | data[i + 2];
    *dst++ = kAlphabet[v >> 18u];
    *dst++ = kAlphabet[(v >> 12u) & 63u];
    *dst++ = kAlphabet[(v >> 6u) & 63u];
    *dst++ = kAlphabet[v & 63u];
  }
  if (i < size) {
    uint32_t v = uint32_t(data[i]) << 16u;
    if (i + 1 < size)
      v |= uint32_t(data[i + 1]) << 8u;
    *dst++ = kAlphabet[v >> 18u];
    *dst++ = kAlphabet[(v >> 12u) & 63u];
    *dst++ = i + 1 < size ? kAlphabet[(v >> 6u) & 63u] : '=';
    *dst++ = '=';
  }
  return out;
}

}  // namespace gr::host
