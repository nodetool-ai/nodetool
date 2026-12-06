#pragma once

#include "save_json.h"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The sketch compositor of the daemon: the draw rules of
// packages/image-editor/src/render (normalize.ts, compose.ts, document.ts) on
// plain memory. The server draws the same rules on a Skia canvas
// (packages/agents/src/sketch-render). libvips decodes the layer images,
// rasterizes an SVG through librsvg and encodes the PNG. The blend, the
// transforms and the resampling are in this unit.
//
// What differs from the Skia canvas:
//  - A raster layer that sits unscaled at whole pixels composites to the same
//    pixels, within 1 of 255 for a pixel that is partly transparent.
//  - A scaled, rotated or warped layer is sampled bilinearly with the edge
//    coverage of the pixel centre, so its edge pixels differ.
//  - An SVG is drawn by librsvg, not by Skia: edges and text differ.
//  - The smaller output of the thumbnail is an area average, not Skia's filter.
//  - A filter amount below zero counts as zero.
//
// Free functions with no state: each is safe on any thread once libvips
// started, which every entry point makes sure of (gr::host::vipsStartup).
namespace nodetool::daemon::server::sketchrender {

using savejson::Ordered;

// Longest edge of any surface, and the pixels of one (sketch-render/render.ts).
constexpr int kMaxDimension = 16384;
constexpr std::int64_t kMaxPixels = 32LL * 1024 * 1024;

// Pixels with straight alpha: `rgba` holds width * height * 4 bytes. A value.
struct Image {
    int width = 0;
    int height = 0;
    std::vector<std::uint8_t> rgba;
};

struct Options {
    // The output size. Unset: the size of the canvas.
    std::optional<int> width;
    std::optional<int> height;
    // Draw this one layer alone, with its transform and effects, without its
    // opacity and blend mode, visible or not.
    std::optional<std::string> layerId;
};

// The flattened sketch, or one layer of it. `document` is the document of an
// image document row (with its `sketch` key) or the sketch itself. Nullopt:
// `error` says why, such as a surface over the limit or a layer id the sketch
// lacks. A layer whose image does not decode draws nothing and is no failure.
std::optional<Image> render(const Ordered& document, const Options& options, std::string& error);

// `image` as a PNG.
std::optional<std::string> encodePng(const Image& image, std::string& error);
// The pixels of an encoded PNG, JPEG, WebP, GIF or SVG.
std::optional<Image> decode(std::string_view bytes, std::string& error);

// Base64 text as bytes. `strict` is atob of JavaScript: white space is
// skipped and anything else that is not base64 is refused. Otherwise it is
// Buffer.from(text, "base64") of Node: other characters are skipped, the
// URL-safe alphabet counts and the first padding character ends the data.
std::optional<std::string> fromBase64(std::string_view text, bool strict);
std::string toBase64(std::string_view bytes);

} // namespace nodetool::daemon::server::sketchrender
