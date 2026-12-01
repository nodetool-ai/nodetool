#include "app/EditRegistry.h"
#include "edit/ClipChromeEdits.h"
#include "edit/TimingEdits.h"
#include "edit/clipboard/RawDocument.h"
#include "scene/ParamCurves.h"

#include <QSet>

namespace {
using namespace nt::edit;
// A patch writes any clip key. `applyPatch` decodes each key into its field with the rules
// of `fromJson`: the payload is the JSON boundary, the clip stays typed.
nt::app::EditResult patchClip(const nt::schema::Root& root, const QJsonObject& payload) {
    const auto at = nt::edit::chrome::findClipRow(root, payload.value("clipId").toString());
    if (!at) { return {}; }
    auto clip = root->clips[*at].get();
    const auto patch = payload.value("patch").toObject();
    nt::schema::applyPatch(clip, patch);
    nt::edit::chrome::normalizeClipDefaults(clip);
    // Keys go with the effect they belong to. An undo brings both back.
    if (patch.contains("effects") && (clip.paramCurves || clip.extras.contains(QStringLiteral("paramCurves")))) {
        QSet<QString> ids;
        if (clip.effects) {
            for (const auto& effect : *clip.effects) { ids.insert(nt::edit::chrome::effectId(effect)); }
        }
        nt::schema::List<nt::schema::AnimationPropertyCurve> kept;
        if (clip.paramCurves) {
            for (const auto& curve : *clip.paramCurves) {
                const auto name = nt::scene::parseEffectCurveName(curve.propertyOr());
                if (!name || ids.contains(name->effectId)) { kept = kept.push_back(curve); }
            }
        }
        nt::schema::dropExtrasKey(clip.extras, QStringLiteral("paramCurves"));
        if (kept.empty()) { clip.paramCurves.reset(); }
        else if (kept.size() != clip.paramCurves->size()) { clip.paramCurves = std::move(kept); }
    }
    return {nt::edit::chrome::replaceClipRow(root, *at, std::move(clip)), {}};
}
const bool registered = [] {
    nt::app::registerEdit("patchClip", patchClip);
    nt::app::registerEdit("setClipSpeed", &nt::edit::timing::setClipSpeedInspector);
    // The Inspector's Start field moves the clip and then drops it, as a drag
    // does, in the timeline's drop mode: Overwrite replaces what it lands on and
    // Insert pushes it right. Without the drop a typed Start could stack two clips on
    // one track, with the lower one hidden.
    nt::app::registerEdit("moveSelectedClipsAndDrop",
                          [](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        const auto move = nt::app::findEdit("moveSelectedClips");
        const auto drop = nt::app::findEdit("resolveDropAction");
        if (!move || !drop) { return {}; }
        const auto moved = move(root, payload);
        if (!moved.error.isEmpty()) { return moved; }
        auto selected = payload.value("selectedIds").toArray();
        if (selected.isEmpty()) { selected.append(payload.value("clipId")); }
        auto dropPayload = payload;
        dropPayload.insert("selectedIds", selected);
        if (payload.value("mode").toString().isEmpty()) { dropPayload.insert("mode", "overwrite"); }
        auto dropped = drop(moved.root ? moved.root : root, dropPayload);
        return dropped.root || !dropped.error.isEmpty() ? dropped : moved;
    });
    return true;
}();
}
