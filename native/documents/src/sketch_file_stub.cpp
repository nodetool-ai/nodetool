#include <nodetool/documents/sketch_file.h>

namespace nodetool::documents {

bool hasNativeSketchCodec() noexcept { return false; }

Result<std::string> encodeSketchProjectFile(std::string_view) {
    return Error{Errc::Unsupported, "native OpenRaster sketch codec is not built into this binary", "sketch"};
}

Result<std::string> decodeSketchProjectFile(std::string_view) {
    return Error{Errc::Unsupported, "native OpenRaster sketch codec is not built into this binary", "sketch"};
}

} // namespace nodetool::documents
