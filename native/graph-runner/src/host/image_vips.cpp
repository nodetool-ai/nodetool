#include "host/image_vips.h"
#include <vips/vips8>
#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace gr::host {
namespace {
using vips::VImage;
constexpr size_t maxPixels = kMaxImagePixels;
constexpr size_t maxEncoded = 64 * 1024 * 1024;
constexpr size_t maxSvgBytes = 2 * 1024 * 1024;

const char* formatName(ImageSpec::Format format) {
  switch (format) {
    case ImageSpec::Format::Webp: return "webp";
    case ImageSpec::Format::Jpeg: return "jpeg";
    case ImageSpec::Format::Raw: return "raw";
    case ImageSpec::Format::Png: break;
  }
  return "png";
}

std::pair<int, int> calculateEmbedPosition(int inW, int inH, int outW, int outH,
                                           ImageSpec::Position pos) {
  int left = 0;
  int top = 0;
  switch (pos) {
    case ImageSpec::Position::North:
      left = (outW - inW) / 2;
      break;
    case ImageSpec::Position::East:
      left = outW - inW;
      top = (outH - inH) / 2;
      break;
    case ImageSpec::Position::South:
      left = (outW - inW) / 2;
      top = outH - inH;
      break;
    case ImageSpec::Position::West:
      top = (outH - inH) / 2;
      break;
    case ImageSpec::Position::Northeast:
      left = outW - inW;
      break;
    case ImageSpec::Position::Southeast:
      left = outW - inW;
      top = outH - inH;
      break;
    case ImageSpec::Position::Southwest:
      top = outH - inH;
      break;
    case ImageSpec::Position::Northwest:
      break;
    case ImageSpec::Position::Centre:
      left = (outW - inW) / 2;
      top = (outH - inH) / 2;
      break;
  }
  return {left, top};
}

std::pair<int, int> calculateCropPosition(int inW, int inH, int outW, int outH,
                                          ImageSpec::Position pos) {
  int left = 0;
  int top = 0;
  switch (pos) {
    case ImageSpec::Position::North:
      left = (inW - outW + 1) / 2;
      break;
    case ImageSpec::Position::East:
      left = inW - outW;
      top = (inH - outH + 1) / 2;
      break;
    case ImageSpec::Position::South:
      left = (inW - outW + 1) / 2;
      top = inH - outH;
      break;
    case ImageSpec::Position::West:
      top = (inH - outH + 1) / 2;
      break;
    case ImageSpec::Position::Northeast:
      left = inW - outW;
      break;
    case ImageSpec::Position::Southeast:
      left = inW - outW;
      top = inH - outH;
      break;
    case ImageSpec::Position::Southwest:
      top = inH - outH;
      break;
    case ImageSpec::Position::Northwest:
      break;
    case ImageSpec::Position::Centre:
      left = (inW - outW + 1) / 2;
      top = (inH - outH + 1) / 2;
      break;
  }
  return {left, top};
}

VipsKernel vipsKernel(ImageSpec::Kernel kernel) {
  switch (kernel) {
    case ImageSpec::Kernel::Nearest: return VIPS_KERNEL_NEAREST;
    case ImageSpec::Kernel::Linear: return VIPS_KERNEL_LINEAR;
    case ImageSpec::Kernel::Cubic: return VIPS_KERNEL_CUBIC;
    case ImageSpec::Kernel::Mitchell: return VIPS_KERNEL_MITCHELL;
    case ImageSpec::Kernel::Lanczos2: return VIPS_KERNEL_LANCZOS2;
    case ImageSpec::Kernel::Lanczos3: break;
  }
  return VIPS_KERNEL_LANCZOS3;
}

void checkSize(int w, int h) {
  if (w < 1 || h < 1 || size_t(w) * size_t(h) > maxPixels) throw std::runtime_error("Image exceeds native pixel limit");
}
VImage alpha(VImage image) {
  return image.has_alpha() ? image : image.bandjoin(255);
}

bool looksLikeSvg(const std::vector<uint8_t>& bytes) {
  size_t i = 0;
  if (bytes.size() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) i = 3;
  while (i < bytes.size() && (bytes[i] == ' ' || bytes[i] == '\t' || bytes[i] == '\n' || bytes[i] == '\r')) ++i;
  if (i >= bytes.size() || bytes[i] != '<') return false;
  const size_t limit = std::min<size_t>(bytes.size(), i + 512);
  std::string head;
  head.reserve(limit - i);
  for (size_t j = i; j < limit; ++j) {
    head.push_back(char(std::tolower(static_cast<unsigned char>(bytes[j]))));
  }
  return head.find("<svg") != std::string::npos;
}

bool isWordBoundary(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '/' || c == '>' || c == '\0';
}

// Rejects any SVG markup that could trigger XXE, external resource loads,
// scripts, or file/network fetches inside librsvg. Allows self-contained
// vector markup (paths, shapes, text, defs, gradients, masks, clipPaths,
// internal `#fragment` references).
void validateSafeSvg(const std::vector<uint8_t>& bytes) {
  if (bytes.empty() || bytes.size() > maxSvgBytes) {
    throw std::runtime_error("Native SVG exceeds native markup limit");
  }
  for (uint8_t b : bytes) {
    if (b == 0) throw std::runtime_error("Native SVG must be valid UTF-8 text");
  }
  std::string lower;
  lower.resize(bytes.size());
  for (size_t i = 0; i < bytes.size(); ++i) {
    lower[i] = char(std::tolower(static_cast<unsigned char>(bytes[i])));
  }
  if (lower.find("<svg") == std::string::npos) {
    throw std::runtime_error("Native SVG must contain an <svg> root element");
  }
  for (const char* forbidden : {"<!doctype", "<!entity", "<?xml-stylesheet", "xi:include", "@import"}) {
    if (lower.find(forbidden) != std::string::npos) {
      throw std::runtime_error("Native SVG must be resource-free markup");
    }
  }
  for (const char* tag : {"<image", "<feimage", "<script", "<foreignobject", "<iframe", "<embed", "<object"}) {
    const std::string_view needle(tag);
    size_t pos = 0;
    while ((pos = lower.find(needle, pos)) != std::string::npos) {
      const char next = (pos + needle.size() < lower.size()) ? lower[pos + needle.size()] : '\0';
      if (isWordBoundary(next)) {
        throw std::runtime_error("Native SVG must be resource-free markup");
      }
      pos += needle.size();
    }
  }
  // Check every url(...) reference (including optional whitespace before '('):
  // only internal `#id` fragments are permitted.
  {
    size_t pos = 0;
    while ((pos = lower.find("url", pos)) != std::string::npos) {
      const bool boundaryBefore =
          pos == 0 || (!std::isalnum(static_cast<unsigned char>(lower[pos - 1])) &&
                       lower[pos - 1] != '_' && lower[pos - 1] != '-');
      size_t p = pos + 3;
      while (p < lower.size() && std::isspace(static_cast<unsigned char>(lower[p]))) ++p;
      if (!boundaryBefore || p >= lower.size() || lower[p] != '(') {
        pos += 3;
        continue;
      }
      ++p;
      while (p < lower.size() && std::isspace(static_cast<unsigned char>(lower[p]))) ++p;
      if (p < lower.size() && (lower[p] == '\'' || lower[p] == '"')) ++p;
      while (p < lower.size() && std::isspace(static_cast<unsigned char>(lower[p]))) ++p;
      if (p >= lower.size() || lower[p] != '#') {
        throw std::runtime_error("Native SVG must not reference external url() resources");
      }
      const size_t close = lower.find(')', p);
      if (close == std::string::npos) {
        throw std::runtime_error("Native SVG has unterminated url()");
      }
      for (size_t k = p + 1; k < close; ++k) {
        const char ch = lower[k];
        if (ch == ':' || ch == '/' || ch == '\\' || ch == '&') {
          throw std::runtime_error("Native SVG must not reference external url() resources");
        }
      }
      pos = close + 1;
    }
  }
  // Check every href= and src= attribute: only internal `#id` fragments are permitted.
  for (const char* attr : {"href", "src"}) {
    const std::string_view needle(attr);
    size_t pos = 0;
    while ((pos = lower.find(needle, pos)) != std::string::npos) {
      const char prev = pos > 0 ? lower[pos - 1] : ' ';
      const bool validPrefix = std::isspace(static_cast<unsigned char>(prev)) || prev == ':';
      size_t p = pos + needle.size();
      while (p < lower.size() && std::isspace(static_cast<unsigned char>(lower[p]))) ++p;
      if (validPrefix && p < lower.size() && lower[p] == '=') {
        ++p;
        while (p < lower.size() && std::isspace(static_cast<unsigned char>(lower[p]))) ++p;
        if (p >= lower.size() || (lower[p] != '"' && lower[p] != '\'')) {
          throw std::runtime_error("Native SVG must be resource-free markup");
        }
        const char quote = lower[p++];
        const size_t end = lower.find(quote, p);
        if (end == std::string::npos) {
          throw std::runtime_error("Native SVG has unterminated attribute");
        }
        if (p >= end || lower[p] != '#') {
          throw std::runtime_error("Native SVG must not reference external href/src resources");
        }
        for (size_t k = p + 1; k < end; ++k) {
          const char ch = lower[k];
          if (ch == ':' || ch == '/' || ch == '\\' || ch == '&') {
            throw std::runtime_error("Native SVG must not reference external href/src resources");
          }
        }
        pos = end + 1;
      } else {
        pos += needle.size();
      }
    }
  }
}

VImage loadSvgBuffer(const std::vector<uint8_t>& bytes, double density, double scale = 1.0) {
  validateSafeSvg(bytes);
  if (!vips_type_find("VipsOperation", "svgload_buffer")) {
    throw std::runtime_error("Native SVG rasterization is unavailable: libvips lacks svgload_buffer");
  }
  const double dpi = (std::isfinite(density) && density > 0.0 && density <= 2400.0) ? density : 72.0;
  VipsImage* raw = nullptr;
  int rc = 0;
  if (std::isfinite(scale) && scale > 0.0 && std::abs(scale - 1.0) > 1e-6) {
    rc = vips_svgload_buffer(const_cast<uint8_t*>(bytes.data()), bytes.size(), &raw,
                             "dpi", dpi, "scale", scale, nullptr);
  } else {
    rc = vips_svgload_buffer(const_cast<uint8_t*>(bytes.data()), bytes.size(), &raw,
                             "dpi", dpi, nullptr);
  }
  if (rc != 0 || !raw) {
    const std::string err = vips_error_buffer();
    vips_error_clear();
    throw std::runtime_error("Native SVG rasterization failed: " +
                             (err.empty() ? std::string("vips_svgload_buffer failed") : err));
  }
  VImage image(raw, vips::STEAL);
  checkSize(image.width(), image.height());
  return image;
}

VImage open(const std::vector<uint8_t>& bytes, const ImageSpec& spec) {
  if (spec.raw) {
    const int w = spec.raw->width, h = spec.raw->height, c = spec.raw->channels;
    checkSize(w, h);
    if (c > 4 || bytes.size() != size_t(w) * h * c) throw std::runtime_error("Invalid raw pixel data");
    return VImage::new_from_memory(const_cast<uint8_t*>(bytes.data()), bytes.size(), w, h, c, VIPS_FORMAT_UCHAR)
      .copy(VImage::option()->set("interpretation", c < 3 ? VIPS_INTERPRETATION_B_W : VIPS_INTERPRETATION_sRGB));
  }
  if (spec.create) {
    const int w = spec.create->width, h = spec.create->height, c = spec.create->channels;
    checkSize(w, h);
    if (c != 3 && c != 4) throw std::runtime_error("Image creation needs RGB or RGBA");
    const auto& bg = spec.background;
    std::vector<double> color{bg.r, bg.g, bg.b};
    if (c == 4) color.push_back(bg.alpha * 255);
    return VImage::black(w, h, VImage::option()->set("bands", c)).new_from_image(color)
      .copy(VImage::option()->set("interpretation", VIPS_INTERPRETATION_sRGB));
  }
  if (bytes.empty() || bytes.size() > maxEncoded) throw std::runtime_error("Invalid encoded image size");
  // Restrict loaders to in-memory raster formats and validated resource-free SVG.
  const char* loader = vips_foreign_find_load_buffer(bytes.data(), bytes.size());
  const std::string name = loader ? loader : "";
  if (name == "VipsForeignLoadSvgBuffer" || (name.empty() && looksLikeSvg(bytes))) {
    return loadSvgBuffer(bytes, spec.density);
  }
  if (name != "VipsForeignLoadPngBuffer" && name != "VipsForeignLoadJpegBuffer" &&
      name != "VipsForeignLoadWebpBuffer" && name != "VipsForeignLoadNsgifBuffer") {
    throw std::runtime_error("Native sharp: encoded format is not an allowed in-memory raster format");
  }
  auto image = VImage::new_from_buffer(bytes.data(), bytes.size(), "", VImage::option()->set("access", VIPS_ACCESS_RANDOM));
  checkSize(image.width(), image.height());
  return image;
}
VipsInfo info(VImage image, std::string format) {
  return {image.width(), image.height(), image.bands(), image.has_alpha(), std::move(format)};
}
const char* formatOf(const std::vector<uint8_t>& b, const ImageSpec& spec) {
  if (spec.raw || spec.create) return "raw";
  if (b.size() >= 12 && b[0] == 'R' && b[8] == 'W') return "webp";
  if (b.size() >= 8 && b[0] == 137 && b[1] == 80) return "png";
  if (b.size() >= 2 && b[0] == 255 && b[1] == 216) return "jpeg";
  if (b.size() >= 6 && b[0] == 'G') return "gif";
  if (looksLikeSvg(b)) return "svg";
  return "unknown";
}
}  // namespace

const std::optional<std::string>& vipsStartup(const std::function<bool(std::string&)>& start) {
  // libvips's own state is process-wide, so the outcome of starting it is
  // too. Set once, under the thread-safe initialization of a local static,
  // and never changed afterwards.
  static const std::optional<std::string> outcome = [&]() -> std::optional<std::string> {
    std::string why;
    if (start) {
      // Caught, so the initialization completes and is never retried.
      try {
        if (start(why)) return std::nullopt;
      } catch (const std::exception& e) {
        why = e.what();
      } catch (...) {
        why = "the libvips starter threw";
      }
    } else if (vips_init("nodetool-graph-runner") == 0) {
      // Do not retain guest buffers in the process-wide operation cache.
      vips_cache_set_max(0);
      return std::nullopt;
    } else {
      why = vips_error_buffer();
    }
    return why.empty() ? std::string("vips_init failed") : why;
  }();
  return outcome;
}

void requireVips() {
  if (const auto& failure = vipsStartup()) {
    throw std::runtime_error("Native sharp is unavailable: libvips failed to start: " + *failure);
  }
}

VipsInfo vipsMetadata(const std::vector<uint8_t>& bytes, const ImageSpec& spec) {
  requireVips();
  return info(open(bytes, spec), formatOf(bytes, spec));
}

VipsOutput vipsTransform(const std::vector<uint8_t>& bytes, const ImageSpec& spec,
                         const std::vector<std::vector<uint8_t>>& overlays, uint64_t maxBytes) {
  requireVips();
  auto image = open(bytes, spec);
  if (spec.extract && spec.extractBeforeResize) {
    const auto& r = *spec.extract;
    image = image.extract_area(r.left, r.top, r.width, r.height);
  }
  if (spec.greyscale) image = image.colourspace(VIPS_INTERPRETATION_B_W);
  if (spec.resize) {
    const ResizePlan plan = planImageResize(image.width(), image.height(), spec);
    if (plan.exceedsLimit) throw std::runtime_error("Image exceeds native pixel limit");
    const VipsKernel kernel = vipsKernel(spec.resizeKernel);
    auto scaleImage = [&](VImage img, double hscale, double vscale) -> VImage {
      const bool hasAlpha = img.has_alpha();
      const auto originalFormat = img.format();
      const bool premul = hasAlpha && kernel != VIPS_KERNEL_NEAREST;
      // Match upstream sharp (`sharp/src/pipeline.cc`: `premultiply().cast(premultiplyFormat)`
      // before resize and `unpremultiply().cast(premultiplyFormat)` after) so
      // native sharp stays byte-for-byte identical to npm sharp on alpha images.
      if (premul) img = img.premultiply().cast(originalFormat);
      img = img.resize(hscale, VImage::option()->set("vscale", vscale)->set("kernel", kernel));
      if (premul) img = img.unpremultiply().cast(originalFormat);
      return img;
    };
    if (plan.needsScale) {
      image = scaleImage(image, double(plan.scaledW) / image.width(), double(plan.scaledH) / image.height());
    }
    if (spec.resizeFit == ImageSpec::Fit::Contain) {
      if (image.width() > plan.outputW || image.height() > plan.outputH) {
        image = image.extract_area(0, 0, std::min(image.width(), plan.outputW),
                                   std::min(image.height(), plan.outputH));
      }
      if (image.width() != plan.outputW || image.height() != plan.outputH) {
        const auto& bg = spec.resizeBackground;
        if (bg.alpha < 1.0 && !image.has_alpha()) {
          if (image.bands() < 3 && !spec.greyscale) {
            image = image.colourspace(VIPS_INTERPRETATION_sRGB);
          }
          image = alpha(image);
        }
        std::vector<double> bgColor;
        const int bands = image.bands();
        if (bands == 1) {
          bgColor = {0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b};
        } else if (bands == 2) {
          bgColor = {0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b, bg.alpha * 255.0};
        } else if (bands == 3) {
          bgColor = {bg.r, bg.g, bg.b};
        } else {
          bgColor = {bg.r, bg.g, bg.b, bg.alpha * 255.0};
        }
        const auto [left, top] = calculateEmbedPosition(image.width(), image.height(),
                                                        plan.outputW, plan.outputH, spec.resizePosition);
        image = image.embed(left, top, plan.outputW, plan.outputH,
                            VImage::option()->set("extend", VIPS_EXTEND_BACKGROUND)->set("background", bgColor));
      }
    } else if (spec.resizeFit == ImageSpec::Fit::Cover) {
      if (image.width() < plan.outputW || image.height() < plan.outputH) {
        const int fixW = std::max(plan.outputW, image.width());
        const int fixH = std::max(plan.outputH, image.height());
        image = scaleImage(image, double(fixW) / image.width(), double(fixH) / image.height());
      }
      if (image.width() > plan.outputW || image.height() > plan.outputH) {
        const auto [left, top] = calculateCropPosition(image.width(), image.height(),
                                                       plan.outputW, plan.outputH, spec.resizePosition);
        image = image.crop(left, top, plan.outputW, plan.outputH);
      }
    }
  }
  if (spec.extract && !spec.extractBeforeResize) {
    const auto& r = *spec.extract;
    image = image.extract_area(r.left, r.top, r.width, r.height);
  }
  for (const auto& overlay : overlays) {
    auto top = alpha(open(overlay, ImageSpec{}).colourspace(VIPS_INTERPRETATION_sRGB));
    if (top.width() > image.width() || top.height() > image.height()) throw std::runtime_error("Image to composite must have same dimensions or smaller");
    image = alpha(image).composite2(top, VIPS_BLEND_MODE_OVER, VImage::option()->set("compositing_space", VIPS_INTERPRETATION_sRGB)
      ->set("x", (image.width() - top.width() + 1) / 2)->set("y", (image.height() - top.height() + 1) / 2));
  }
  const auto format = spec.format;
  // Sharp raw greyscale stays one/two bands. Encoded greyscale is sRGB.
  if (!(format == ImageSpec::Format::Raw && spec.greyscale)) image = image.colourspace(VIPS_INTERPRETATION_sRGB);
  if (spec.removeAlpha && image.has_alpha()) image = image.extract_band(0, VImage::option()->set("n", image.bands() - 1));
  if (spec.ensureAlpha) image = alpha(image);
  if (format == ImageSpec::Format::Jpeg && image.has_alpha()) {
    image = image.flatten(VImage::option()->set("background", std::vector<double>{0.0, 0.0, 0.0}));
  }
  image = image.cast(VIPS_FORMAT_UCHAR);
  void* buffer = nullptr; size_t length = 0;
  if (format == ImageSpec::Format::Raw) {
    if (spec.greyscale) image = image[0];
    buffer = image.write_to_memory(&length);
  } else if (format == ImageSpec::Format::Png) {
    if (spec.pngPalette) {
      image.write_to_buffer(".png", &buffer, &length,
                            VImage::option()->set("compression", spec.pngCompressionLevel)->set("palette", true));
    } else {
      image.write_to_buffer(".png", &buffer, &length,
                            VImage::option()->set("compression", spec.pngCompressionLevel));
    }
  } else if (format == ImageSpec::Format::Jpeg) {
    image.write_to_buffer(".jpg", &buffer, &length,
                          VImage::option()->set("Q", spec.jpegQuality));
  } else {
    image.write_to_buffer(".webp", &buffer, &length,
                          VImage::option()->set("lossless", spec.webpLossless)->set("Q", spec.webpQuality));
  }
  std::unique_ptr<void, decltype(&g_free)> owner(buffer, g_free);
  if (length > maxBytes) throw std::runtime_error("Image output exceeds its reserved size");
  const auto* data = static_cast<const uint8_t*>(buffer);
  return {std::vector<uint8_t>(data, data + length), info(image, formatName(format))};
}

std::vector<uint8_t> vipsRasterizeSvg(const std::vector<uint8_t>& svgBytes,
                                      int width, int height, double density,
                                      uint64_t maxBytes) {
  requireVips();
  if (width < 0 || height < 0) {
    throw std::runtime_error("Native SVG rasterization: width and height must be non-negative");
  }
  if (width > 0 && height > 0) {
    checkSize(width, height);
  } else if (width > 65535 || height > 65535) {
    throw std::runtime_error("Image exceeds native pixel limit");
  }
  auto image = loadSvgBuffer(svgBytes, density, 1.0);
  if (width > 0 || height > 0) {
    const double sx = width > 0 ? double(width) / double(image.width()) : 0.0;
    const double sy = height > 0 ? double(height) / double(image.height()) : 0.0;
    const double scale = (width > 0 && height > 0) ? std::max(sx, sy) : (width > 0 ? sx : sy);
    if (std::isfinite(scale) && scale > 0.0 && std::abs(scale - 1.0) > 1e-6) {
      image = loadSvgBuffer(svgBytes, density, scale);
    }
    const int targetW = width > 0 ? width : image.width();
    const int targetH = height > 0 ? height : image.height();
    checkSize(targetW, targetH);
    if (image.width() != targetW || image.height() != targetH) {
      const bool hasAlpha = image.has_alpha();
      const auto originalFormat = image.format();
      if (hasAlpha) image = image.premultiply().cast(originalFormat);
      image = image.resize(double(targetW) / image.width(),
                           VImage::option()->set("vscale", double(targetH) / image.height())
                                           ->set("kernel", VIPS_KERNEL_LANCZOS3));
      if (hasAlpha) image = image.unpremultiply().cast(originalFormat);
    }
  }
  image = image.colourspace(VIPS_INTERPRETATION_sRGB).cast(VIPS_FORMAT_UCHAR);
  void* buffer = nullptr;
  size_t length = 0;
  image.write_to_buffer(".png", &buffer, &length);
  std::unique_ptr<void, decltype(&g_free)> owner(buffer, g_free);
  if (length > maxBytes) throw std::runtime_error("Image output exceeds its reserved size");
  const auto* data = static_cast<const uint8_t*>(buffer);
  return std::vector<uint8_t>(data, data + length);
}

}  // namespace gr::host
