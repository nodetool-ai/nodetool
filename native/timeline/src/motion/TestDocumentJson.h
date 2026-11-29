#pragma once

// Test helpers: set and read a scratch clip or timeline through the typed
// document instead of `raw` (typed-document.md step 3.4).

#include "model/DocumentFields.h"
#include "model/TimelineTypes.h"
#include "scene/ClipScene.h"

#include <QJsonObject>
#include <QJsonValue>
#include <memory>

namespace nt::testjson {

inline QJsonObject json(const nt::Clip& clip) { return clip.node.get().toJson(); }
inline QJsonObject json(const nt::Timeline& timeline) { return timeline.document().toJson(); }

inline void set(nt::Clip& clip, const QJsonObject& object) { clip.node = nt::doc::clipNode(object); }
inline void set(nt::Timeline& timeline, const QJsonObject& object) {
    timeline.root = std::make_shared<const schema::Document>(schema::Document::fromJson(object));
}
template <typename Holder>
void put(Holder& holder, const QString& key, const QJsonValue& value) {
    auto object = json(holder);
    object.insert(key, value);
    set(holder, object);
}
template <typename Holder>
void drop(Holder& holder, const QString& key) {
    auto object = json(holder);
    object.remove(key);
    set(holder, object);
}
inline std::shared_ptr<const nt::scene::ClipScene> parse(const nt::Clip& clip) {
    return nt::scene::parseClipScene(json(clip));
}

}  // namespace nt::testjson
