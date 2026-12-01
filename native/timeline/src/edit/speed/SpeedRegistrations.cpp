#include "SpeedOperations.h"
#include "app/EditRegistry.h"
#include "app/MenuRegistry.h"
#include "edit/TimingEdits.h"
namespace {
const bool menu = nt::app::registerMenuItem(
    {"clip", "speedDuration", "Speed / Duration…", "Ctrl+R", [](const QVariantMap& context) {
         return context.value("editable", true).toBool() && context.value("mediaType").toString() != "midi";
     }, {}, 0, {}, "Unlock the clip first. MIDI clips have no speed."});
const bool speed = nt::app::overrideEdit("setClipSpeed", &nt::edit::timing::setClipSpeed);
const bool speeds = nt::app::registerEdit("setClipsSpeed", &nt::edit::timing::setClipsSpeed);
const bool remap = nt::app::registerEdit("setClipTimeRemap", nt::speed::setClipTimeRemap);
} // namespace
