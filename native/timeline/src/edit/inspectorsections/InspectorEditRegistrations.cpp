#include "app/EditRegistry.h"
#include "edit/TimingEdits.h"
#include "edit/clipboard/RawDocument.h"
#include "scene/ParamCurves.h"

namespace {
using namespace nt::edit;
QJsonObject patchClip(QJsonObject raw, const QJsonObject& payload) {
    auto clips = raw.value("clips").toArray();
    for (qsizetype i = 0; i < clips.size(); ++i) {
        auto clip = clips[i].toObject();
        if (clipId(clip) != payload.value("clipId").toString()) { continue; }
        const auto patch = payload.value("patch").toObject();
        for (auto it = patch.begin(); it != patch.end(); ++it) {
            // JSON null represents the web's `undefined` for optional fields.
            if (it.value().isNull()) { clip.remove(it.key()); }
            else { clip.insert(it.key(), it.value()); }
        }
        // Keys go with the effect they belong to. An undo brings both back.
        if (patch.contains("effects") && clip.contains("paramCurves")) {
            const auto curves = nt::scene::withoutOrphanEffectCurves(clip.value("paramCurves").toArray(), clip.value("effects").toArray());
            if (curves.isEmpty()) { clip.remove("paramCurves"); }
            else { clip.insert("paramCurves", curves); }
        }
        clips[i] = clip;
        break;
    }
    raw.insert("clips", clips);
    return raw;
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
