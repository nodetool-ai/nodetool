#pragma once

// Scratch-document setters for tests: change one field of a Timeline or Clip
// that a test builds by hand. The typed node is the document, so each setter
// encodes the node, sets the key and decodes the node again.

#include "model/DocumentFields.h"
#include "model/TimelineTypes.h"

#include <QJsonObject>
#include <QJsonValue>
#include <QString>

#include <memory>

inline void setDocumentField(nt::Timeline& timeline, const QString& key, const QJsonValue& value) {
    QJsonObject json = timeline.root ? timeline.root->toJson() : QJsonObject{};
    json.insert(key, value);
    timeline.root = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(json));
}

inline void setClipField(nt::Clip& clip, const QString& key, const QJsonValue& value) {
    QJsonObject json = clip.node.get().toJson();
    json.insert(key, value);
    clip.node = nt::doc::clipNode(json);
}
