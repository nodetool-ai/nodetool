#pragma once

#include "StoryDrafts.h"
#include "storyboard/storyboard_core.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QMetaType>
#include <QSet>
#include <QStringList>

#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <utility>

namespace nt::documentservice {

class Storyboard {
public:
    enum class EditError {
        None,
        UnknownCommand,
        InvalidPayload,
        EditRefused
    };

    struct CommandSpec {
        const char* name;
        const char* description;
    };

    static const auto& catalogue() {
        static const auto specs = std::to_array<CommandSpec>({
            {"moveShot", "Move a shot to a zero-based position in a scene"},
            {"nudgeShot", "Move a shot by a relative delta within its scene"},
            {"addShot", "Append a new shot"},
            {"insertShot", "Insert a shot at a position or after an anchor shot"},
            {"duplicateShot", "Duplicate an existing shot"},
            {"removeShot", "Remove a shot by id"},
            {"removeShots", "Remove multiple shots by id"},
            {"reorderShots", "Reorder shots by an explicit id sequence"},
            {"upsertShot", "Insert or update a shot record"},
            {"patchShotField", "Patch a single field on a shot"},
            {"updateShot", "Patch multiple fields on a shot"},
            {"applyShotDraft", "Apply a validated shot editor draft patch"},
            {"setShotStatus", "Set a shot's render status"},
            {"assignShotMedia", "Assign a keyframe or clip asset to a shot"},
            {"setShotKeyframe", "Set the active keyframe on a shot"},
            {"setShotClip", "Set the active clip on a shot"},
            {"appendShotKeyframeVersion", "Append a keyframe version to a shot"},
            {"appendShotClipVersion", "Append a clip version to a shot"},
            {"acceptShotKeyframeVersion", "Select a keyframe version on a shot"},
            {"acceptShotClipVersion", "Select a clip version on a shot"},
            {"removeShotVersion", "Remove a keyframe or clip version from a shot"},
            {"setShotClipEdits", "Set clip edit settings on a shot"},
            {"setShotTakeNotes", "Set notes on a shot take"},
            {"createScene", "Create a new scene and initial shot"},
            {"updateScene", "Update a scene's slugline or metadata"},
            {"mergeSceneIntoPrevious", "Merge a scene's shots into the previous scene"},
            {"setBeats", "Replace the storyboard beat list"},
            {"addBeat", "Add a beat to the beat sheet"},
            {"updateBeat", "Update fields on a beat"},
            {"removeBeat", "Remove a beat"},
            {"moveBeat", "Move a beat to a new index"},
            {"setEntityIds", "Set board-level cast/reference entity ids"},
            {"toggleShotEntity", "Toggle an entity id on a shot"},
            {"setStylePreset", "Apply a visual style preset to the board"},
            {"setOneTake", "Configure one-take direction settings"},
            {"setSceneClip", "Set a multi-shot scene clip"},
            {"removeSceneClip", "Remove a multi-shot scene clip"},
            {"setSceneClips", "Replace all scene clips"},
            {"setScreenplay", "Set screenplay metadata on the storyboard"},
            {"setScriptLink", "Link a script to the storyboard"},
            {"reprojectScriptShots", "Reproject shots from linked script lines"},
            {"clearScriptLink", "Clear the storyboard's script link"},
            {"setBoardMeta", "Update board metadata fields such as name, brief, style, aspectRatio"},
            {"applyTextEdit", "Apply a parsed Markdown text edit to the storyboard"},
            {"replaceStoryboard", "Replace the storyboard document content"},
        });
        return specs;
    }

    static bool hasCommand(QStringView name) {
        for (const auto& spec : catalogue()) {
            if (name == QLatin1String(spec.name)) { return true; }
        }
        return false;
    }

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
        QJsonArray names;
        QJsonObject contracts;
        for (const auto& spec : catalogue()) {
            const auto name = QString::fromLatin1(spec.name);
            names.append(name);
            QJsonObject contract{
                {"payload", QString::fromLatin1(spec.description)},
                {"legacyNames", QJsonArray{name}}};
            if (name == u"moveShot") {
                contract.insert(QStringLiteral("fields"), QJsonArray{"shotId", "sceneId", "position"});
            }
            contracts.insert(name, contract);
        }
        return {{"type", "commands"}, {"kind", "storyboard"}, {"revision", revision},
                {"commands", names}, {"canonicalCommands", names}, {"legacyCommands", names},
                {"contracts", contracts}, {"legacyAliases", QJsonObject{}}};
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

    std::optional<Storyboard> edit(const QString& name, const QJsonObject& payload,
                                   const QString& idSeed = {}, std::uint64_t batchIndex = 0,
                                   EditError* errorOut = nullptr) const {
        const auto fail = [&](EditError code) -> std::optional<Storyboard> {
            if (errorOut) { *errorOut = code; }
            return {};
        };
        if (errorOut) { *errorOut = EditError::None; }
        if (!hasCommand(name)) {
            return fail(EditError::UnknownCommand);
        }
        if (name == u"moveShot") {
            if (!validMove(payload)) { return fail(EditError::InvalidPayload); }
            auto moved = move(payload);
            if (!moved) { return fail(EditError::EditRefused); }
            return moved;
        }
        using nodetool::document_cores::savejson::Ordered;
        using nodetool::document_cores::storyboard::StoryboardDocumentCore;

        Ordered op = toOrdered(payload);
        if (!op.is_object()) {
            return fail(EditError::InvalidPayload);
        }
        op["op"] = name.toStdString();

        StoryboardDocumentCore core;
        const auto initRes = core.init(dumpExactJson(toOrdered(m_resource)));
        if (!initRes.ok) {
            return fail(EditError::EditRefused);
        }
        const std::string seed = idSeed.isEmpty() ? std::string("storyboard-service") : idSeed.toStdString();
        const auto res = core.applyOp(dumpExactJson(op), seed, batchIndex);
        if (!res.ok) {
            if (res.errorCode == "invalid_argument" || res.errorCode == "invalid_op" || res.errorCode == "invalid_json") {
                return fail(EditError::InvalidPayload);
            }
            return fail(EditError::EditRefused);
        }
        if (!res.changed) {
            return fail(EditError::EditRefused);
        }
        const auto nextResource = fromOrdered(res.document).toObject();
        if (nextResource == m_resource) {
            return fail(EditError::EditRefused);
        }
        return Storyboard(nextResource, m_wrapped);
    }

    QJsonObject deltaTo(const Storyboard& after) const {
        if (m_resource == after.m_resource) { return {}; }
        if (isLegacyMoveOnlyDelta(after)) {
            return legacyMoveDeltaTo(after);
        }
        using nodetool::document_cores::savejson::Ordered;
        using nodetool::document_cores::storyboard::StoryboardDocumentCore;

        StoryboardDocumentCore core;
        const auto initRes = core.init(dumpExactJson(toOrdered(m_resource)));
        if (!initRes.ok) { return {}; }
        Ordered op = Ordered::object();
        op["op"] = "replaceStoryboard";
        op["document"] = toOrdered(after.m_resource.value(u"document").toObject());
        if (after.m_resource.contains(u"name") && after.m_resource.value(u"name").isString()) {
            op["name"] = after.m_resource.value(u"name").toString().toStdString();
        }
        if (after.m_resource.contains(u"timelineId") &&
            (after.m_resource.value(u"timelineId").isString() || after.m_resource.value(u"timelineId").isNull())) {
            op["timelineId"] = toOrdered(after.m_resource.value(u"timelineId"));
        }
        const auto res = core.applyOp(dumpExactJson(op), "delta", 0);
        if (!res.ok || !res.changed || !res.delta.is_object()) {
            return {};
        }
        return fromOrdered(res.delta).toObject();
    }

private:
    using Ordered = nodetool::document_cores::savejson::Ordered;

    static Ordered toOrdered(const QJsonValue& value) {
        switch (value.type()) {
        case QJsonValue::Null:
        case QJsonValue::Undefined:
            return nullptr;
        case QJsonValue::Bool:
            return value.toBool();
        case QJsonValue::Double: {
            const QVariant var = value.toVariant();
            if (var.metaType().id() == QMetaType::LongLong || var.metaType().id() == QMetaType::Int) {
                return static_cast<std::int64_t>(value.toInteger());
            }
            if (var.metaType().id() == QMetaType::ULongLong || var.metaType().id() == QMetaType::UInt) {
                const qulonglong u = var.toULongLong();
                if (u <= static_cast<qulonglong>(std::numeric_limits<std::int64_t>::max())) {
                    return static_cast<std::int64_t>(u);
                }
                return static_cast<std::uint64_t>(u);
            }
            const double d = value.toDouble();
            if (!std::isfinite(d)) { return nullptr; }
            if (std::trunc(d) == d && d >= -9007199254740991.0 && d <= 9007199254740991.0) {
                return static_cast<std::int64_t>(d);
            }
            return d;
        }
        case QJsonValue::String:
            return value.toString().toStdString();
        case QJsonValue::Array: {
            Ordered arr = Ordered::array();
            for (const auto& entry : value.toArray()) { arr.push_back(toOrdered(entry)); }
            return arr;
        }
        case QJsonValue::Object: {
            Ordered obj = Ordered::object();
            const auto source = value.toObject();
            for (auto it = source.constBegin(); it != source.constEnd(); ++it) {
                if (it.value().isUndefined()) { continue; }
                obj[it.key().toStdString()] = toOrdered(it.value());
            }
            return obj;
        }
        }
        return nullptr;
    }

    static QJsonValue fromOrdered(const Ordered& value) {
        if (value.is_null()) { return QJsonValue::Null; }
        if (value.is_boolean()) { return QJsonValue(value.get<bool>()); }
        if (value.is_number_integer()) { return QJsonValue(static_cast<qint64>(value.get<std::int64_t>())); }
        if (value.is_number_unsigned()) {
            const auto u = value.get<std::uint64_t>();
            if (u <= static_cast<std::uint64_t>(std::numeric_limits<qint64>::max())) {
                return QJsonValue(static_cast<qint64>(u));
            }
            return QJsonValue(static_cast<double>(u));
        }
        if (value.is_number_float()) { return QJsonValue(value.get<double>()); }
        if (value.is_string()) { return QJsonValue(QString::fromStdString(value.get<std::string>())); }
        if (value.is_array()) {
            QJsonArray arr;
            for (const auto& entry : value) { arr.append(fromOrdered(entry)); }
            return arr;
        }
        if (value.is_object()) {
            QJsonObject obj;
            for (const auto& [k, v] : value.items()) { obj.insert(QString::fromStdString(k), fromOrdered(v)); }
            return obj;
        }
        return QJsonValue::Null;
    }

    static std::string dumpExactJson(const Ordered& value) {
        return value.dump(-1, ' ', false, Ordered::error_handler_t::replace);
    }

    bool isLegacyMoveOnlyDelta(const Storyboard& after) const {
        if (m_resource.size() != after.m_resource.size()) { return false; }
        for (auto it = m_resource.constBegin(); it != m_resource.constEnd(); ++it) {
            if (it.key() == u"document") { continue; }
            if (after.m_resource.value(it.key()) != it.value()) { return false; }
        }
        const auto oldDoc = m_resource.value(u"document").toObject();
        const auto newDoc = after.m_resource.value(u"document").toObject();
        if (oldDoc.size() != newDoc.size()) { return false; }
        for (auto it = oldDoc.constBegin(); it != oldDoc.constEnd(); ++it) {
            if (it.key() == u"shots") { continue; }
            if (newDoc.value(it.key()) != it.value()) { return false; }
        }
        const auto oldShots = shots();
        const auto newShots = after.shots();
        if (oldShots.size() != newShots.size()) { return false; }
        QHash<QString, QJsonObject> oldById;
        oldById.reserve(oldShots.size());
        for (const auto& entry : oldShots) {
            const auto obj = entry.toObject();
            oldById.insert(obj.value(u"id").toString(), obj);
        }
        for (const auto& entry : newShots) {
            auto nextShot = entry.toObject();
            const auto id = nextShot.value(u"id").toString();
            const auto found = oldById.constFind(id);
            if (found == oldById.cend()) { return false; }
            auto prevShot = *found;
            prevShot.remove(QStringLiteral("index"));
            prevShot.remove(QStringLiteral("scene_id"));
            nextShot.remove(QStringLiteral("index"));
            nextShot.remove(QStringLiteral("scene_id"));
            if (prevShot != nextShot) { return false; }
        }
        return true;
    }

    QJsonObject legacyMoveDeltaTo(const Storyboard& after) const {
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

    Storyboard(QJsonObject resource, bool wrapped) : m_resource(std::move(resource)), m_wrapped(wrapped) {}

    QJsonArray shots() const {
        return m_resource.value(u"document").toObject().value(u"shots").toArray();
    }

    QJsonObject m_resource;
    bool m_wrapped;
};

} // namespace nt::documentservice
