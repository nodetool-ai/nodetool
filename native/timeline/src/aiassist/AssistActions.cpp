#include "aiassist/StoryEdits.h"
#include "app/MenuRegistry.h"
#include "edit/ClipGestureController.h"
#include "edit/audioroles/AudioRoles.h"
#include "model/TimelineModel.h"
#include "wiring/KeyActions.h"
namespace {
// Whether the edit would change anything. It runs only when a menu opens.
bool hasFillers(const QVariantMap& context) {
    auto* gestures = qobject_cast<ClipGestureController*>(context.value("gestures").value<QObject*>());
    if (!gestures || !gestures->timeline()) { return false; }
    return static_cast<bool>(nt::aiassist::typed::removeFillers(gestures->timeline()->root(), {}).root);
}
const bool registered = [] {
    const QString noFillers = QStringLiteral("No filler words in the captions.");
    nt::app::registerMenuItem({"ruler", "assist.removeFillers", "Remove filler words", {}, {}, {}, 0, {}, {}, {}, hasFillers});
    nt::app::registerShellMenuItem({"Sequence", "assist.removeFillers", "Remove Filler Words", {}, {}, "assist", 35, hasFillers, {}, {}, noFillers});
    nt::wiring::registerKeyAction({"assist.removeFillers", "Remove filler words", {},
        [](ClipGestureController& gestures, const QVariantMap&) {
            // The cuts are measured against the audio first (issue #8145), so the edit lands when that finishes.
            auto* roles = AudioRoles::forTimeline(gestures.timeline());
            if (!roles || roles->busy()) { return false; }
            roles->removeFillers();
            return roles->busy();
        }});
    return true;
}();
}
