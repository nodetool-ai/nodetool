#pragma once

#include <nodetool/core/result.h>

#include <string>
#include <string_view>

namespace nodetool::documents {

// True when this build of nodetool_documents compiled the native OpenRaster (.sketch.ora)
// codec (libvips + zlib). Stateless and thread-safe.
bool hasNativeSketchCodec() noexcept;

// Encodes a sketch JSON envelope (`format: "nodetool.sketch"`, `version: 1`, `id`, `width`,
// `height`, `background_color`, `workflow_id`, `document`) into OpenRaster `.sketch.ora`
// zip bytes (mimetype, stack.xml, mergedimage.png, Thumbnails/thumbnail.png, data/*,
// nodetool/sketch.json). Equal input yields equal bytes. Stateless and thread-safe.
Result<std::string> encodeSketchProjectFile(std::string_view envelopeJson);

// Decodes OpenRaster `.sketch.ora` zip bytes (including external Krita/GIMP stack.xml-only
// files) into the sketch JSON envelope text. Stateless and thread-safe.
Result<std::string> decodeSketchProjectFile(std::string_view oraBytes);

} // namespace nodetool::documents
