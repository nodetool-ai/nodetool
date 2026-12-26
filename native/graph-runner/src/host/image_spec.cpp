#include "host/image_spec.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <system_error>

#if defined(__APPLE__)
// strtod_l.
#include <xlocale.h>
#endif

namespace gr::host {
namespace {

// A strict JSON reader over the spec text that stores nothing but the
// ImageSpec: it scans in place, decodes the keys and string values it
// compares into fixed arrays, and converts numbers with std::from_chars
// (strtod_l in the C locale on Apple platforms).
// Recursion is bounded by kMaxImageSpecDepth.
//
// Thread affinity: the calling thread, for one parse.
class SpecParser {
public:
  explicit SpecParser(std::string_view text) : text_(text) {}

  ImageSpec parse() {
    space();
    if (peek() != '{') fail("Image spec must be an object");
    root();
    space();
    if (pos_ != text_.size()) syntax();
    return spec_;
  }

private:
  // A decoded key or string value. One longer than the array matches no
  // field, so its view is empty.
  struct Word {
    std::array<char, 32> chars{};
    size_t size = 0;
    bool overflow = false;
    std::string_view view() const { return overflow ? std::string_view() : std::string_view(chars.data(), size); }
  };
  struct Number {
    double value = 0;
    bool integral = true;
  };
  // Required members a reader validated, one bit each.
  enum : unsigned { kWidth = 1, kHeight = 2, kChannels = 4, kBackground = 8, kLeft = 16, kTop = 32, kR = 64, kG = 128, kB = 256 };

  [[noreturn]] static void fail(const char* message) { throw std::runtime_error(message); }
  [[noreturn]] static void syntax() { fail("Invalid image spec JSON"); }
  [[noreturn]] static void mistyped() { fail("Invalid image spec field type"); }

  char peek() const { return pos_ < text_.size() ? text_[pos_] : '\0'; }
  static bool digit(char c) { return c >= '0' && c <= '9'; }
  void space() {
    while (pos_ < text_.size() && (text_[pos_] == ' ' || text_[pos_] == '\t' || text_[pos_] == '\n' || text_[pos_] == '\r')) {
      ++pos_;
    }
  }
  void expect(char c) {
    space();
    if (peek() != c) syntax();
    ++pos_;
  }
  void literal(std::string_view word) {
    if (text_.substr(pos_, word.size()) != word) syntax();
    pos_ += word.size();
  }

  // Reads an object, calling member(key) with the position at each value.
  // member must read or skip the value.
  template <class Member>
  void members(Member&& member) {
    expect('{');
    space();
    if (peek() == '}') {
      ++pos_;
      return;
    }
    for (;;) {
      space();
      if (peek() != '"') syntax();
      const Word key = string();
      expect(':');
      space();
      member(key.view());
      space();
      if (peek() == ',') {
        ++pos_;
        continue;
      }
      if (peek() != '}') syntax();
      ++pos_;
      return;
    }
  }

  static void put(Word& word, char c) {
    if (word.size < word.chars.size()) {
      word.chars[word.size++] = c;
    } else {
      word.overflow = true;
    }
  }
  static void putCodePoint(Word& word, unsigned code) {
    if (code < 0x80) {
      put(word, char(code));
    } else if (code < 0x800) {
      put(word, char(0xC0 | (code >> 6)));
      put(word, char(0x80 | (code & 0x3F)));
    } else if (code < 0x10000) {
      put(word, char(0xE0 | (code >> 12)));
      put(word, char(0x80 | ((code >> 6) & 0x3F)));
      put(word, char(0x80 | (code & 0x3F)));
    } else {
      put(word, char(0xF0 | (code >> 18)));
      put(word, char(0x80 | ((code >> 12) & 0x3F)));
      put(word, char(0x80 | ((code >> 6) & 0x3F)));
      put(word, char(0x80 | (code & 0x3F)));
    }
  }
  unsigned hex4() {
    if (pos_ + 4 > text_.size()) syntax();
    unsigned code = 0;
    for (int i = 0; i < 4; ++i) {
      const char c = text_[pos_++];
      code <<= 4;
      if (digit(c)) {
        code |= unsigned(c - '0');
      } else if (c >= 'a' && c <= 'f') {
        code |= unsigned(c - 'a' + 10);
      } else if (c >= 'A' && c <= 'F') {
        code |= unsigned(c - 'A' + 10);
      } else {
        syntax();
      }
    }
    return code;
  }
  // Reads a string at its opening quote.
  Word string() {
    Word word;
    ++pos_;
    for (;;) {
      if (pos_ >= text_.size()) syntax();
      const auto c = static_cast<unsigned char>(text_[pos_++]);
      if (c == '"') return word;
      if (c < 0x20) syntax();
      if (c != '\\') {
        put(word, char(c));
        continue;
      }
      if (pos_ >= text_.size()) syntax();
      switch (text_[pos_++]) {
        case '"': put(word, '"'); break;
        case '\\': put(word, '\\'); break;
        case '/': put(word, '/'); break;
        case 'b': put(word, '\b'); break;
        case 'f': put(word, '\f'); break;
        case 'n': put(word, '\n'); break;
        case 'r': put(word, '\r'); break;
        case 't': put(word, '\t'); break;
        case 'u': {
          unsigned code = hex4();
          if (code >= 0xD800 && code <= 0xDBFF) {
            if (text_.substr(pos_, 2) != "\\u") syntax();
            pos_ += 2;
            const unsigned low = hex4();
            if (low < 0xDC00 || low > 0xDFFF) syntax();
            code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
          } else if (code >= 0xDC00 && code <= 0xDFFF) {
            syntax();
          }
          putCodePoint(word, code);
          break;
        }
        default: syntax();
      }
    }
  }
  // Reads a number. Out of range for a double, it is infinite, which no
  // field accepts.
  Number number() {
    const size_t start = pos_;
    Number out;
    if (peek() == '-') ++pos_;
    if (peek() == '0') {
      ++pos_;
    } else if (digit(peek())) {
      while (digit(peek())) ++pos_;
    } else {
      syntax();
    }
    if (peek() == '.') {
      out.integral = false;
      ++pos_;
      if (!digit(peek())) syntax();
      while (digit(peek())) ++pos_;
    }
    if (peek() == 'e' || peek() == 'E') {
      out.integral = false;
      ++pos_;
      if (peek() == '+' || peek() == '-') ++pos_;
      if (!digit(peek())) syntax();
      while (digit(peek())) ++pos_;
    }
    const char* first = text_.data() + start;
#if defined(__APPLE__)
    // libc++ has std::from_chars for double only from macOS 26, and the
    // deployment target can be older. strtod_l with a null locale reads in the
    // C locale, in place: it needs a character after the number to stop at,
    // and text that ends with the number is no JSON object in any case. The
    // scan above admitted the JSON number grammar only, so a conversion that
    // ends elsewhere met text that the grammar refuses after a number.
    if (pos_ == text_.size()) syntax();
    char* end = nullptr;
    errno = 0;
    out.value = strtod_l(first, &end, nullptr);
    if (end != text_.data() + pos_) syntax();
    // from_chars reports a magnitude too large or too small as out of range.
    if (errno == ERANGE && (std::isinf(out.value) || out.value == 0.0)) {
      out.value = *first == '-' ? -HUGE_VAL : HUGE_VAL;
    }
#else
    const auto [end, error] = std::from_chars(first, text_.data() + pos_, out.value);
    if (error == std::errc::result_out_of_range) {
      out.value = *first == '-' ? -HUGE_VAL : HUGE_VAL;
    } else if (error != std::errc() || end != text_.data() + pos_) {
      syntax();
    }
#endif
    return out;
  }

  // Skips a value the adapter does not read.
  void skip(size_t depth) {
    if (depth > kMaxImageSpecDepth) fail("Image spec nests too deeply");
    switch (peek()) {
      case '{':
        members([&](std::string_view) { skip(depth + 1); });
        return;
      case '[':
        ++pos_;
        space();
        if (peek() == ']') {
          ++pos_;
          return;
        }
        for (;;) {
          space();
          skip(depth + 1);
          space();
          if (peek() == ',') {
            ++pos_;
            continue;
          }
          if (peek() != ']') syntax();
          ++pos_;
          return;
        }
      case '"': string(); return;
      case 't': literal("true"); return;
      case 'f': literal("false"); return;
      case 'n': literal("null"); return;
      default: number(); return;
    }
  }

  // Readers of the values the adapter uses. Each rejects null and every
  // other type but its own.
  bool boolean() {
    if (peek() == 't') {
      literal("true");
      return true;
    }
    if (peek() == 'f') {
      literal("false");
      return false;
    }
    mistyped();
  }
  Number numeric() {
    if (peek() != '-' && !digit(peek())) mistyped();
    return number();
  }
  int dimension() {
    const Number n = numeric();
    if (!n.integral || !(n.value >= 1 && n.value <= 65535)) fail("Invalid image dimension");
    return static_cast<int>(n.value);
  }
  void object() {
    if (peek() != '{') mistyped();
  }

  // raw, create (with `background`) and resize (without `channels`).
  ImageSpec::Size size(bool channels, bool background) {
    object();
    ImageSpec::Size out;
    unsigned valid = 0;
    members([&](std::string_view key) {
      if (key == "width") {
        out.width = dimension();
        valid |= kWidth;
      } else if (key == "height") {
        out.height = dimension();
        valid |= kHeight;
      } else if (channels && key == "channels") {
        out.channels = dimension();
        valid |= kChannels;
      } else if (background && key == "background") {
        spec_.background = colour();
        valid |= kBackground;
      } else {
        skip(2);
      }
    });
    const unsigned dims = kWidth | kHeight | (channels ? unsigned(kChannels) : 0u);
    if ((valid & dims) != dims) fail("Invalid image dimension");
    if (background && !(valid & kBackground)) fail("Image creation needs a background colour");
    return out;
  }
  ImageSpec::Fit fit() {
    if (peek() != '"') mistyped();
    const Word word = string();
    const std::string_view name = word.view();
    if (name == "fill") return ImageSpec::Fit::Fill;
    if (name == "contain") return ImageSpec::Fit::Contain;
    if (name == "cover") return ImageSpec::Fit::Cover;
    if (name == "inside") return ImageSpec::Fit::Inside;
    if (name == "outside") return ImageSpec::Fit::Outside;
    fail("Unsupported image resize fit");
  }
  ImageSpec::Kernel kernel() {
    if (peek() != '"') mistyped();
    const Word word = string();
    const std::string_view name = word.view();
    if (name == "lanczos3") return ImageSpec::Kernel::Lanczos3;
    if (name == "nearest") return ImageSpec::Kernel::Nearest;
    if (name == "cubic") return ImageSpec::Kernel::Cubic;
    if (name == "mitchell") return ImageSpec::Kernel::Mitchell;
    if (name == "lanczos2") return ImageSpec::Kernel::Lanczos2;
    if (name == "linear") return ImageSpec::Kernel::Linear;
    fail("Unsupported image resize kernel");
  }
  ImageSpec::Position position() {
    if (peek() != '"') mistyped();
    const Word word = string();
    const std::string_view name = word.view();
    if (name == "centre" || name == "center") return ImageSpec::Position::Centre;
    if (name == "top" || name == "north") return ImageSpec::Position::North;
    if (name == "right top" || name == "northeast") return ImageSpec::Position::Northeast;
    if (name == "right" || name == "east") return ImageSpec::Position::East;
    if (name == "right bottom" || name == "southeast") return ImageSpec::Position::Southeast;
    if (name == "bottom" || name == "south") return ImageSpec::Position::South;
    if (name == "left bottom" || name == "southwest") return ImageSpec::Position::Southwest;
    if (name == "left" || name == "west") return ImageSpec::Position::West;
    if (name == "left top" || name == "northwest") return ImageSpec::Position::Northwest;
    fail("Unsupported image resize position");
  }
  ImageSpec::Size resize() {
    object();
    spec_.resizeFit = ImageSpec::Fit::Fill;
    spec_.resizeKernel = ImageSpec::Kernel::Lanczos3;
    spec_.resizePosition = ImageSpec::Position::Centre;
    spec_.resizeWithoutEnlargement = false;
    spec_.resizeWithoutReduction = false;
    spec_.resizeBackground = {};
    spec_.resizeHasBackground = false;
    ImageSpec::Size out;
    unsigned valid = 0;
    bool hasFit = false;
    members([&](std::string_view key) {
      if (key == "width") {
        out.width = dimension();
        valid |= kWidth;
      } else if (key == "height") {
        out.height = dimension();
        valid |= kHeight;
      } else if (key == "fit") {
        spec_.resizeFit = fit();
        hasFit = true;
      } else if (key == "kernel") {
        spec_.resizeKernel = kernel();
      } else if (key == "position") {
        spec_.resizePosition = position();
      } else if (key == "withoutEnlargement") {
        spec_.resizeWithoutEnlargement = boolean();
      } else if (key == "withoutReduction") {
        spec_.resizeWithoutReduction = boolean();
      } else if (key == "background") {
        spec_.resizeBackground = colour();
        spec_.resizeHasBackground = true;
      } else {
        skip(2);
      }
    });
    if ((valid & (kWidth | kHeight)) == 0) fail("Invalid image dimension");
    // Single-axis resize defaults to aspect-preserving fit (sharp default: cover).
    if (((valid & (kWidth | kHeight)) != (kWidth | kHeight)) && !hasFit) {
      spec_.resizeFit = ImageSpec::Fit::Cover;
    }
    return out;
  }
  ImageSpec::Color colour() {
    object();
    ImageSpec::Color out;
    unsigned valid = 0;
    members([&](std::string_view key) {
      if (key == "r") {
        out.r = numeric().value;
        valid |= kR;
      } else if (key == "g") {
        out.g = numeric().value;
        valid |= kG;
      } else if (key == "b") {
        out.b = numeric().value;
        valid |= kB;
      } else if (key == "alpha") {
        out.alpha = numeric().value;
      } else {
        skip(3);
      }
    });
    if ((valid & (kR | kG | kB)) != (kR | kG | kB)) fail("Image creation needs a background colour");
    if (!std::isfinite(out.r) || !std::isfinite(out.g) || !std::isfinite(out.b) || !std::isfinite(out.alpha)) {
      fail("Invalid background colour");
    }
    return out;
  }
  ImageSpec::Rect rect() {
    object();
    ImageSpec::Rect out;
    unsigned valid = 0;
    auto offset = [&] {
      // Any number, truncated, as the base read it with get<int>().
      const double value = numeric().value;
      if (!(value > -65536 && value < 65536)) fail("Invalid extract area");
      return static_cast<int>(value);
    };
    members([&](std::string_view key) {
      if (key == "left") {
        out.left = offset();
        valid |= kLeft;
      } else if (key == "top") {
        out.top = offset();
        valid |= kTop;
      } else if (key == "width") {
        out.width = dimension();
        valid |= kWidth;
      } else if (key == "height") {
        out.height = dimension();
        valid |= kHeight;
      } else {
        skip(2);
      }
    });
    const unsigned all = kLeft | kTop | kWidth | kHeight;
    if ((valid & all) != all) fail("Invalid image dimension");
    return out;
  }
  void webp() {
    object();
    members([&](std::string_view key) {
      if (key == "lossless") {
        spec_.webpLossless = boolean();
      } else if (key == "quality") {
        const double value = numeric().value;
        if (!(value >= 1 && value < 101)) fail("Invalid WebP quality");
        spec_.webpQuality = static_cast<int>(value);
      } else {
        // The base rejected other WebP options when it wrote WebP.
        webpExtra_ = true;
        skip(2);
      }
    });
  }
  void jpeg() {
    object();
    members([&](std::string_view key) {
      if (key == "quality") {
        const double value = numeric().value;
        if (!(value >= 1 && value < 101)) fail("Invalid JPEG quality");
        spec_.jpegQuality = static_cast<int>(value);
      } else {
        skip(2);
      }
    });
  }
  void png() {
    object();
    members([&](std::string_view key) {
      if (key == "compressionLevel") {
        const Number n = numeric();
        if (!n.integral || !(n.value >= 0 && n.value <= 9)) fail("Invalid PNG compression level");
        spec_.pngCompressionLevel = static_cast<int>(n.value);
      } else if (key == "palette") {
        spec_.pngPalette = boolean();
      } else {
        skip(2);
      }
    });
  }
  void format() {
    if (peek() != '"') mistyped();
    const Word word = string();
    const std::string_view name = word.view();
    if (name == "png") {
      spec_.format = ImageSpec::Format::Png;
    } else if (name == "webp") {
      spec_.format = ImageSpec::Format::Webp;
    } else if (name == "jpeg") {
      spec_.format = ImageSpec::Format::Jpeg;
    } else if (name == "raw") {
      spec_.format = ImageSpec::Format::Raw;
    } else {
      fail("Unsupported image output format");
    }
  }
  void root() {
    members([&](std::string_view key) {
      if (key == "raw") {
        spec_.raw = size(true, false);
      } else if (key == "create") {
        spec_.create = size(true, true);
      } else if (key == "resize") {
        spec_.resize = resize();
      } else if (key == "density") {
        const double value = numeric().value;
        if (!std::isfinite(value) || value <= 0 || value > 2400) fail("Invalid image density");
        spec_.density = value;
      } else if (key == "extract") {
        spec_.extract = rect();
      } else if (key == "extractBeforeResize") {
        spec_.extractBeforeResize = boolean();
      } else if (key == "extractBefore") {
        spec_.extractBefore = rect();
      } else if (key == "extractAfter") {
        spec_.extractAfter = rect();
      } else if (key == "webp") {
        webp();
      } else if (key == "jpeg") {
        jpeg();
      } else if (key == "png") {
        png();
      } else if (key == "greyscale") {
        spec_.greyscale = boolean();
      } else if (key == "removeAlpha") {
        spec_.removeAlpha = boolean();
      } else if (key == "ensureAlpha") {
        spec_.ensureAlpha = boolean();
      } else if (key == "format") {
        format();
      } else {
        skip(1);
      }
    });
    if (webpExtra_ && spec_.format == ImageSpec::Format::Webp) fail("Unsupported native WebP option");
  }

  std::string_view text_;
  size_t pos_ = 0;
  ImageSpec spec_;
  bool webpExtra_ = false;
};

}  // namespace

ImageSpec parseImageSpec(std::string_view text) {
  static_assert(kMaxImageSpecBytes == 4096, "the message below names the limit");
  if (text.size() > kMaxImageSpecBytes) throw std::runtime_error("Image spec exceeds 4096 bytes");
  return SpecParser(text).parse();
}

ResizePlan planImageResize(int srcW, int srcH, const ImageSpec& spec) {
  if (srcW < 1 || srcH < 1 || srcW > 65535 || srcH > 65535 ||
      static_cast<size_t>(srcW) * static_cast<size_t>(srcH) > kMaxImagePixels) {
    return {0, 0, 0, 0, false, true};
  }
  if (!spec.resize) {
    return {srcW, srcH, srcW, srcH, false, false};
  }
  const int reqW = spec.resize->width;
  const int reqH = spec.resize->height;
  if (reqW < 0 || reqH < 0 || (reqW == 0 && reqH == 0)) {
    return {0, 0, 0, 0, false, true};
  }

  double hshrink = 1.0;
  double vshrink = 1.0;
  if (reqW > 0 && reqH > 0) {
    hshrink = static_cast<double>(srcW) / static_cast<double>(reqW);
    vshrink = static_cast<double>(srcH) / static_cast<double>(reqH);
    switch (spec.resizeFit) {
      case ImageSpec::Fit::Cover:
      case ImageSpec::Fit::Outside: {
        const double s = std::min(hshrink, vshrink);
        hshrink = s;
        vshrink = s;
        break;
      }
      case ImageSpec::Fit::Contain:
      case ImageSpec::Fit::Inside: {
        const double s = std::max(hshrink, vshrink);
        hshrink = s;
        vshrink = s;
        break;
      }
      case ImageSpec::Fit::Fill:
        break;
    }
  } else if (reqW > 0) {
    hshrink = static_cast<double>(srcW) / static_cast<double>(reqW);
    if (spec.resizeFit != ImageSpec::Fit::Fill) vshrink = hshrink;
  } else {
    vshrink = static_cast<double>(srcH) / static_cast<double>(reqH);
    if (spec.resizeFit != ImageSpec::Fit::Fill) hshrink = vshrink;
  }

  if (spec.resizeWithoutReduction) {
    hshrink = std::min(1.0, hshrink);
    vshrink = std::min(1.0, vshrink);
  } else if (spec.resizeWithoutEnlargement) {
    hshrink = std::max(1.0, hshrink);
    vshrink = std::max(1.0, vshrink);
  }

  hshrink = std::min(hshrink, static_cast<double>(srcW));
  vshrink = std::min(vshrink, static_cast<double>(srcH));

  const double estW = (hshrink == 1.0) ? static_cast<double>(srcW) : static_cast<double>(srcW) / hshrink;
  const double estH = (vshrink == 1.0) ? static_cast<double>(srcH) : static_cast<double>(srcH) / vshrink;
  if (!std::isfinite(estW) || !std::isfinite(estH) || estW > 65535.0 || estH > 65535.0) {
    return {0, 0, 0, 0, false, true};
  }

  const int scaledW = std::max(1, static_cast<int>(std::round(estW)));
  const int scaledH = std::max(1, static_cast<int>(std::round(estH)));
  if (scaledW < 1 || scaledH < 1 ||
      static_cast<size_t>(scaledW) * static_cast<size_t>(scaledH) > kMaxImagePixels) {
    return {0, 0, 0, 0, false, true};
  }

  const int targetW = reqW > 0 ? reqW : scaledW;
  const int targetH = reqH > 0 ? reqH : scaledH;
  int outputW = scaledW;
  int outputH = scaledH;
  if (spec.resizeFit == ImageSpec::Fit::Contain) {
    outputW = std::max(scaledW, targetW);
    outputH = std::max(scaledH, targetH);
  } else if (spec.resizeFit == ImageSpec::Fit::Cover) {
    outputW = std::min(scaledW, targetW);
    outputH = std::min(scaledH, targetH);
  }

  if (outputW < 1 || outputH < 1 || outputW > 65535 || outputH > 65535 ||
      static_cast<size_t>(outputW) * static_cast<size_t>(outputH) > kMaxImagePixels) {
    return {0, 0, 0, 0, false, true};
  }

  return {scaledW, scaledH, outputW, outputH, scaledW != srcW || scaledH != srcH, false};
}

}  // namespace gr::host
