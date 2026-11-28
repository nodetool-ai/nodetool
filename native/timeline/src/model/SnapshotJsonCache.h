#pragma once

#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>

// Single-thread-owned codec cache. Immutable JSON parts are shared with the
// snapshot. Only changed entities are encoded again at the persistence boundary.
class SnapshotJsonCache {
public:
    QByteArray serialize(const QJsonObject& raw) {
        return object(raw, m_fields, true);
    }
    quint64 encodedEntities() const { return m_encodedEntities; }

private:
    struct Entity {
        QJsonValue value;
        QByteArray bytes;
    };
    struct Part : Entity {
        QHash<QString, Entity> entities;
    };
    QHash<QString, Part> m_fields;
    QHash<QString, Part> m_documentFields;
    quint64 m_encodedEntities = 0;

    static QByteArray valueBytes(const QJsonValue& value) {
        auto bytes = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact);
        return bytes.mid(1, bytes.size() - 2);
    }
    QByteArray object(const QJsonObject& raw, QHash<QString, Part>& fields, bool envelope) {
        QByteArray result("{");
        bool first = true;
        for (auto it = raw.begin(); it != raw.end(); ++it) {
            if (!first) { result += ','; }
            first = false;
            result += valueBytes(it.key());
            result += ':';
            auto& part = fields[it.key()];
            if (part.bytes.isEmpty() || part.value != it.value()) {
                const auto key = it.key();
                const auto value = it.value();
                if (envelope && key == "document" && value.isObject()) {
                    part.bytes = object(value.toObject(), m_documentFields, false);
                } else if ((key == "clips" || key == "tracks" || key == "markers") && value.isArray()) {
                    QHash<QString, Entity> retained;
                    QByteArray array("[");
                    qsizetype index = 0;
                    for (const auto& row : value.toArray()) {
                        if (index != 0) { array += ','; }
                        // Index also distinguishes malformed or missing ids. The
                        // cache is a codec, never an authority for entity identity.
                        const auto id = QString::number(index++) + ':' + row.toObject().value("id").toString();
                        auto entity = part.entities.value(id);
                        if (entity.bytes.isEmpty() || entity.value != row) {
                            entity = {row, valueBytes(row)};
                            ++m_encodedEntities;
                        }
                        array += entity.bytes;
                        retained.insert(id, std::move(entity));
                    }
                    array += ']';
                    part.entities = std::move(retained);
                    part.bytes = std::move(array);
                } else { part.bytes = valueBytes(value); }
                part.value = value;
            }
            result += part.bytes;
        }
        for (auto it = fields.begin(); it != fields.end();) {
            if (!raw.contains(it.key())) { it = fields.erase(it); }
            else { ++it; }
        }
        result += '}';
        return result;
    }
};
