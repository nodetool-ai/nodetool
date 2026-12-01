#include "app/EditRegistry.h"
#include "assets/AssetDrop.h"

namespace {
const bool registered = nt::app::registerEdit("assets.dropAsset", nt::assets::dropAssetEdit);
const bool musicPlacementRegistered = nt::app::registerEdit("add_media_clip", nt::assets::dropAssetEdit);
}
