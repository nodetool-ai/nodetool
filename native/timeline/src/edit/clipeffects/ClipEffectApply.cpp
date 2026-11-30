#include "app/EditRegistry.h"
#include "edit/ClipChromeEdits.h"
#include "edit/TypedEdits.h"
#include <QJsonArray>
#include <QJsonObject>

namespace {
// Adds effects to several clips as one edit, so one action in the Effects panel is one undo step.
// A locked clip, a clip on a locked track, or a clip of the wrong kind keeps what it has.
nt::app::EditResult applyClipEffects(const nt::schema::Root& root, const QJsonObject& payload) {
    using namespace nt::edit::chrome;
    nt::edit::DocIndex index(root);
    nt::edit::ClipChanges changes(index);
    for (const auto& value : payload.value("visual").toArray()) {
        const auto entry = value.toObject();
        for (std::size_t i = 0; i < root->clips.size(); ++i) {
            const auto& clip = root->clips[i].get();
            if (QJsonValue(clip.idOr()) != entry.value("clipId") || clipOrTrackLocked(root, clip) || isAudioOrMidi(clip)) { continue; }
            auto next = changes.clip(i);
            next.effects = next.effects.value_or(nt::schema::List<nt::schema::ClipEffect>{})
                               .push_back(nt::schema::fromJson_ClipEffect(entry.value("effect")));  // json-boundary: the payload effect
            nt::schema::dropExtrasKey(next.extras, QStringLiteral("effects"));
            changes.set(i, std::move(next));
        }
    }
    auto current = changes.commit();
    const auto addAudio = nt::app::findEdit("addClipAudioEffect");
    for (const auto& value : payload.value("audio").toArray()) {
        const auto entry = value.toObject();
        for (const auto& candidate : root->clips) {
            const auto& clip = candidate.get();
            if (QJsonValue(clip.idOr()) == entry.value("clipId") && !clipOrTrackLocked(root, clip) && addAudio) {
                const auto added = addAudio(current ? current : root, entry);
                if (added.root) { current = added.root; }
            }
        }
    }
    return {current, {}};
}
const bool registered = nt::app::registerEdit("applyClipEffects", applyClipEffects);
}
