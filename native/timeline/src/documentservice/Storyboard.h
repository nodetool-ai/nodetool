#pragma once

#include "StoryDrafts.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QSet>

#include <limits>
#include <optional>
#include <utility>

namespace nt::documentservice {

class Storyboard {
public:
    static std::optional<Storyboard> parse(const QJsonObject& json) {
        const bool wrapped = !json.value(u"shots").isArray();
        const auto board = wrapped ? json.value(u"document").toObject() : json;
        const auto shots = board.value(u"shots");
        if (!shots.isArray()) { return {}; }

        QSet<QString> ids;
        for (const auto& shot : shots.toArray()) {
            const auto id = shot.toObject().value(u"id").toString();
            if (id.trimmed().isEmpty() || ids.contains(id)) { return {}; }
            ids.insert(id);
        }
        // StoryDrafts takes a resource envelope. Keep the client's original shape.
        return Storyboard(wrapped ? json : QJsonObject{{"document", json}}, wrapped);
    }

    QJsonObject snapshotDocument() const {
        return m_wrapped ? m_resource : m_resource.value(u"document").toObject();
    }

    static QJsonObject commands(qint64 revision) {
        const QJsonArray names{"moveShot"};
        const QJsonObject contract{
            {"payload", "Move a shot to a zero-based position in a scene"},
            {"fields", QJsonArray{"shotId", "sceneId", "position"}},
            {"legacyNames", names}};
        return {{"type", "commands"}, {"kind", "storyboard"}, {"revision", revision},
                {"commands", names}, {"canonicalCommands", names}, {"legacyCommands", names},
                {"contracts", QJsonObject{{"moveShot", contract}}}, {"legacyAliases", QJsonObject{}}};
    }

    static bool validMove(const QJsonObject& payload) {
        const auto position = payload.value(u"position").toInteger(std::numeric_limits<qint64>::min());
        return payload.size() == 3 && !payload.value(u"shotId").toString().trimmed().isEmpty()
            && payload.value(u"sceneId").isString()
            && position >= std::numeric_limits<int>::min() && position <= std::numeric_limits<int>::max();
    }

    std::optional<Storyboard> move(const QJsonObject& payload) const {
        auto result = storyworkspace::moveShot(m_resource, payload.value(u"shotId").toString(),
                                              payload.value(u"sceneId").toString(), payload.value(u"position").toInt());
        if (!result.ok() || result.resource == m_resource) { return {}; }
        return Storyboard(std::move(result.resource), m_wrapped);
    }

    QJsonObject deltaTo(const Storyboard& after) const {
        // A move preserves membership and opaque shot data. Send only displaced
        // IDs and changed authoring fields, including field removal on undo.
        const auto oldShots = shots();
        const auto newShots = after.shots();
        QHash<QString, qsizetype> oldIndices;
        oldIndices.reserve(oldShots.size());
        for (qsizetype i = 0; i < oldShots.size(); ++i) {
            oldIndices.insert(oldShots.at(i).toObject().value(u"id").toString(), i);
        }

        QJsonArray order;
        QJsonArray fields;
        for (qsizetype i = 0; i < newShots.size(); ++i) {
            const auto shot = newShots.at(i).toObject();
            const auto id = shot.value(u"id").toString();
            const auto oldIndex = oldIndices.value(id);
            if (oldIndex != i) { order.append(QJsonObject{{"at", i}, {"id", id}}); }
            const auto oldShot = oldShots.at(oldIndex).toObject();
            QJsonObject set;
            QJsonArray unset;
            for (const auto& key : {QStringLiteral("index"), QStringLiteral("scene_id")}) {
                const auto value = shot.value(key);
                if (oldShot.value(key) == value) { continue; }
                if (value.isUndefined()) { unset.append(key); } else { set.insert(key, value); }
            }
            if (!set.isEmpty() || !unset.isEmpty()) {
                fields.append(QJsonObject{{"id", id}, {"set", set}, {"unset", unset}});
            }
        }
        if (order.isEmpty() && fields.isEmpty()) { return {}; }
        return {{"kind", "storyboard"}, {"shots", QJsonObject{{"order", order}, {"fields", fields}}}};
    }

private:
    Storyboard(QJsonObject resource, bool wrapped) : m_resource(std::move(resource)), m_wrapped(wrapped) {}

    QJsonArray shots() const {
        return m_resource.value(u"document").toObject().value(u"shots").toArray();
    }

    QJsonObject m_resource;
    bool m_wrapped;
};

} // namespace nt::documentservice
