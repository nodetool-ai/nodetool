#pragma once

// The one test-only helper header for scratch documents. A test builds a
// clip, track or timeline by hand and changes one key of it. The typed node
// is the document, so each mutator encodes the node, changes the key and
// decodes the node again (typed-document.md step 3.4). Production code reads
// through model/DocumentFields.h and never includes this header.

#include "model/DocumentFields.h"
#include "model/TimelineTypes.h"
#include "scene/ClipScene.h"

#include <QJsonObject>
#include <QJsonValue>
#include <QString>

#include <memory>

namespace nt::testjson {

inline QJsonObject json(const nt::Clip& clip) { return clip.node.get().toJson(); }
inline QJsonObject json(const nt::Track& track) { return track.node.get().toJson(); }
inline QJsonObject json(const nt::Timeline& timeline) { return timeline.document().toJson(); }

inline void set(nt::Clip& clip, const QJsonObject& object) { clip.node = nt::doc::clipNode(object); }
inline void set(nt::Track& track, const QJsonObject& object) {
    track.node = schema::Box<schema::TimelineTrack>(schema::TimelineTrack::fromJson(object));
}
inline void set(nt::Timeline& timeline, const QJsonObject& object) {
    timeline.root = std::make_shared<const schema::Document>(schema::Document::fromJson(object));
}

// Sets one key of a clip, track or timeline.
template <typename Holder>
void put(Holder& holder, const QString& key, const QJsonValue& value) {
    auto object = json(holder);
    object.insert(key, value);
    set(holder, object);
}

// Removes one key of a clip, track or timeline.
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
