#pragma once

#include "save_json.h"
#include "save_sql.h"

#include <optional>
#include <string>
#include <string_view>
#include <variant>

// The sketch project file `Sketches/<name>.sketch.ora`: one OpenRaster zip
// per sketch (packages/project-services/src/sketch-file.ts, which names every
// entry). It replaces the sketch codec and the sketch adapter of that module
// for the daemon. The zip is sketch_zip.h, the pixels are sketch_render.h.
//
// The document text of a sketch file is the JSON a text project file would
// hold: `format`, `version`, `id`, `width`, `height`, `background_color`,
// `workflow_id` and `document`. encode() and decode() go between that text
// and the bytes of the zip, so the save path compares text as it does for
// every other kind, and records the hash of the bytes on the disk.
//
// A file one side wrote is read by the other. The bytes differ, because the
// PNG encoder and the renderer differ (sketch_render.h), so the two sides
// never compare the bytes of a file, only its document text.
//
// Free functions with no state: each is safe on any thread.
namespace nodetool::daemon::server::sketchfile {

using savejson::Ordered;

constexpr std::string_view kDirectory = "Sketches";
constexpr std::string_view kSuffix = ".sketch.ora";
constexpr std::string_view kFormat = "nodetool.sketch";
constexpr std::string_view kContentType = "image/openraster";
constexpr std::string_view kDocumentEntry = "nodetool/sketch.json";
constexpr std::string_view kThumbnailEntry = "Thumbnails/thumbnail.png";
// Longest side of the thumbnail, in pixels.
constexpr int kThumbnailSize = 256;
// Largest sketch zip decode() inflates.
constexpr std::uint64_t kMaxArchiveBytes = 256ULL * 1024 * 1024;

// The zip for the document text of a sketch file (encodeSketchFile). Equal
// text gives equal bytes. Nullopt: `error` says why, such as a layer over the
// render limit.
std::optional<std::string> encode(std::string_view text, std::string& error);

// The document text of a sketch zip (decodeSketchFile). A zip with no
// `nodetool/sketch.json`, as Krita or GIMP saves it, is read from `stack.xml`
// as plain raster layers. Nullopt: the bytes are no sketch file, and `error`
// says why.
std::optional<std::string> decode(std::string_view bytes, std::string& error);

// The row as the content of its edited file makes it (parseSketchFile and the
// update of the sketch adapter), or the reason the content is refused. `body`
// is the document text without `format`, `version` and `id`.
std::variant<savesql::Row, std::string> rowOfFileEdit(const savesql::Row& row, const Ordered& body);

} // namespace nodetool::daemon::server::sketchfile
