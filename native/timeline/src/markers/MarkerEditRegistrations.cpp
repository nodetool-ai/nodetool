#include "app/EditRegistry.h"
#include "markers/MarkerOps.h"

namespace {
using namespace nt::markers;
const bool registered = [] {
    nt::app::registerEdit("markers.add", &addTyped);
    nt::app::registerEdit("markers.update", &updateTyped);
    nt::app::registerEdit("markers.remove", &removeTyped);
    return true;
}();
} // namespace
