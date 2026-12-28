// The sharp chain a guest describes in JSON (guest/host/sharp.mjs), as the
// fixed-size struct the native image jobs keep instead of a JSON tree.
//
// Thread affinity: none. parseImageSpec() and planImageResize() are pure
// functions, and ImageSpec and ResizePlan are values.
#pragma once

#include <cstddef>
#include <optional>
#include <string_view>

namespace gr::host {

// The longest spec text a sharp call may pass.
constexpr size_t kMaxImageSpecBytes = 4096;

// Native maximum pixel count enforced across image_vips.cpp and image_jobs.cpp.
constexpr size_t kMaxImagePixels = 16777216;

// The most heap memory parseImageSpec() allocates through operator new. It
// scans the text in place and decodes the keys and string values it
// compares into 32-byte arrays on its stack, and std::from_chars converts
// numbers without allocating, so a parse that succeeds allocates nothing.
// One that fails throws std::runtime_error built from a fixed message of at
// most 64 bytes: libstdc++ copies it once into a reference-counted string,
// a 24-byte header plus the text and its terminator, 89 bytes at most. The
// exception object itself comes from the C++ runtime's exception
// allocator, not operator new. The bound adds room for that one block.
constexpr size_t kImageSpecParseBytes = 128;

// Unknown keys may hold values nested at most this deep.
constexpr size_t kMaxImageSpecDepth = 64;

// The fields of a sharp chain the native adapter evaluates. Holds no heap
// storage.
struct ImageSpec {
  enum class Format { Png, Webp, Jpeg, Raw };
  enum class Fit { Fill, Contain, Cover, Inside, Outside };
  enum class Kernel { Lanczos3, Nearest, Cubic, Mitchell, Lanczos2, Linear };
  enum class Position {
    Centre,
    North,
    East,
    South,
    West,
    Northeast,
    Southeast,
    Southwest,
    Northwest,
  };
  struct Size {
    int width = 0;
    int height = 0;
    int channels = 0;
  };
  struct Rect {
    int left = 0;
    int top = 0;
    int width = 0;
    int height = 0;
  };
  struct Color {
    double r = 0;
    double g = 0;
    double b = 0;
    double alpha = 1;
  };
  std::optional<Size> raw;
  std::optional<Size> create;
  // With `create` only.
  Color background;
  // `channels` unused. Either `width` or `height` may be 0 for single-axis
  // resize, with at least one axis >= 1.
  std::optional<Size> resize;
  Fit resizeFit = Fit::Fill;
  Kernel resizeKernel = Kernel::Lanczos3;
  Position resizePosition = Position::Centre;
  bool resizeWithoutEnlargement = false;
  bool resizeWithoutReduction = false;
  Color resizeBackground;
  bool resizeHasBackground = false;
  std::optional<Rect> extract;
  bool extractBeforeResize = false;
  std::optional<Rect> extractBefore;
  std::optional<Rect> extractAfter;

  std::optional<Rect> preResizeExtract() const {
    if (extractBefore) return extractBefore;
    if (extract && extractBeforeResize) return extract;
    return std::nullopt;
  }
  std::optional<Rect> postResizeExtract() const {
    if (extractAfter) return extractAfter;
    if (extract && !extractBeforeResize) return extract;
    return std::nullopt;
  }
  bool greyscale = false;
  bool removeAlpha = false;
  bool ensureAlpha = false;
  Format format = Format::Png;
  bool webpLossless = false;
  int webpQuality = 80;
  int jpegQuality = 80;
  int pngCompressionLevel = 6;
  bool pngPalette = false;
  // SVG rasterization density in DPI.
  double density = 72.0;
};

// Planned resize dimensions for a `srcW` x `srcH` image under `spec.resize`.
struct ResizePlan {
  int scaledW = 0;
  int scaledH = 0;
  int outputW = 0;
  int outputH = 0;
  bool needsScale = false;
  bool exceedsLimit = false;
};

// Parses spec JSON into an ImageSpec without building a JSON tree, and
// allocates at most kImageSpecParseBytes. Keys the adapter does not read
// are skipped with their values, at any depth up to kMaxImageSpecDepth, as
// sharp ignores options it does not know. Throws std::runtime_error for
// text longer than kMaxImageSpecBytes, malformed JSON, a top level that is
// not an object, and a field the adapter reads that holds null or the wrong
// type, or lacks a required member, or is out of range.
ImageSpec parseImageSpec(std::string_view text);

// Computes the scaled and final (post cover-crop / contain-embed) dimensions
// for `spec.resize` on a `srcW` x `srcH` image, matching sharp's ResolveShrink
// and crop/embed rules. Sets `exceedsLimit` if any intermediate or final
// dimension is out of range or exceeds kMaxImagePixels.
ResizePlan planImageResize(int srcW, int srcH, const ImageSpec& spec);

}  // namespace gr::host
