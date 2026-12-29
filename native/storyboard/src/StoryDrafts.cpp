#include "StoryDrafts.h"
#include "script/script_core.h"
#include "storyboard/storyboard_core.h"

#include <QJsonArray>
#include <QMetaType>
#include <QStringList>
#include <QUuid>
#include <QVariant>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <string>

namespace nt::storyworkspace {
namespace {

using nodetool::document_cores::savejson::Ordered;
using nodetool::document_cores::script::ScriptDocumentCore;
using nodetool::document_cores::storyboard::StoryboardDocumentCore;

DraftResult invalid(const QString& message) { return {{}, message}; }

Ordered toOrdered(const QJsonValue& value) {
    switch (value.type()) {
    case QJsonValue::Null:
    case QJsonValue::Undefined:
        return nullptr;
    case QJsonValue::Bool:
        return value.toBool();
    case QJsonValue::Double: {
        // Qt preserves exact signed 64-bit integers inside QJsonValue::Double; read
        // via QVariant/toInteger before falling back to IEEE-754 double (CPP-172).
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
        if (!std::isfinite(d)) {
            return nullptr;
        }
        if (std::trunc(d) == d &&
            d >= -9007199254740991.0 && d <= 9007199254740991.0) {
            return static_cast<std::int64_t>(d);
        }
        return d;
    }
    case QJsonValue::String:
        return value.toString().toStdString();
    case QJsonValue::Array: {
        Ordered arr = Ordered::array();
        const auto source = value.toArray();
        for (const auto& entry : source) {
            arr.push_back(toOrdered(entry));
        }
        return arr;
    }
    case QJsonValue::Object: {
        Ordered obj = Ordered::object();
        const auto source = value.toObject();
        for (auto it = source.constBegin(); it != source.constEnd(); ++it) {
            if (it.value().isUndefined()) {
                continue;
            }
            obj[it.key().toStdString()] = toOrdered(it.value());
        }
        return obj;
    }
    }
    return nullptr;
}

QJsonValue fromOrdered(const Ordered& value) {
    if (value.is_null()) {
        return QJsonValue::Null;
    }
    if (value.is_boolean()) {
        return QJsonValue(value.get<bool>());
    }
    if (value.is_number_integer()) {
        return QJsonValue(static_cast<qint64>(value.get<std::int64_t>()));
    }
    if (value.is_number_unsigned()) {
        const auto u = value.get<std::uint64_t>();
        if (u <= static_cast<std::uint64_t>(std::numeric_limits<qint64>::max())) {
            return QJsonValue(static_cast<qint64>(u));
        }
        return QJsonValue(static_cast<double>(u));
    }
    if (value.is_number_float()) {
        return QJsonValue(value.get<double>());
    }
    if (value.is_string()) {
        return QJsonValue(QString::fromStdString(value.get<std::string>()));
    }
    if (value.is_array()) {
        QJsonArray arr;
        for (const auto& entry : value) {
            arr.append(fromOrdered(entry));
        }
        return arr;
    }
    if (value.is_object()) {
        QJsonObject obj;
        for (const auto& [k, v] : value.items()) {
            obj.insert(QString::fromStdString(k), fromOrdered(v));
        }
        return obj;
    }
    return QJsonValue::Null;
}

std::string dumpExactJson(const Ordered& value) {
    // Preserve exact 64-bit integers across the Qt <-> document-core boundary
    // (savejson::stringify rounds integers beyond 2^53 - 1 to IEEE-754 double).
    return value.dump(-1, ' ', false, Ordered::error_handler_t::replace);
}

std::string freshSeed() {
    return QUuid::createUuid().toString(QUuid::Id128).toStdString();
}

DraftResult runStoryboardOp(const QJsonObject& board, const Ordered& op, const QString& fallbackError) {
    StoryboardDocumentCore core;
    const auto initRes = core.init(dumpExactJson(toOrdered(board)));
    if (!initRes.ok) {
        return invalid(fallbackError);
    }
    const auto res = core.applyOp(dumpExactJson(op), freshSeed(), 0);
    if (!res.ok) {
        return invalid(res.errorMessage.empty() ? fallbackError : QString::fromStdString(res.errorMessage));
    }
    return {fromOrdered(res.document).toObject(), {}};
}

bool identifier(const QJsonValue& value) {
    if (!value.isString() || value.toString().trimmed().isEmpty()) { return false; }
    const auto text = value.toString();
    // References have no authorized lookup scope here. Keep full and named ids.
    const bool hexPrefix = text.size() == 12 && std::all_of(text.begin(), text.end(), [](QChar c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
    return !hexPrefix;
}

} // namespace

DraftResult patchShot(const QJsonObject& board, const QString& shotId, const QString& field, const QJsonValue& value) {
    if (!board.value("document").toObject().value("shots").isArray()) {
        return invalid("Open a storyboard before editing a shot.");
    }
    Ordered op = Ordered::object();
    op["op"] = "patchShotField";
    op["shotId"] = shotId.toStdString();
    op["field"] = field.toStdString();
    op["value"] = toOrdered(value);
    return runStoryboardOp(board, op, "Unsupported shot field or invalid value. Reference ids must be full ids.");
}

DraftResult patchSpeaker(const QJsonObject& script, const QString& speakerId, const QString& field, const QJsonValue& value) {
    const auto document = script.value("document").toObject();
    if (!document.value("cast").isArray()) {
        return invalid("Open a script before editing its cast.");
    }
    if (field != "name" && field != "entityId" && field != "voice") {
        return invalid("Unsupported speaker field or invalid value. Entity ids must be full ids.");
    }
    QJsonObject normalized = script;
    if (!document.value("sections").isArray()) {
        auto docCopy = document;
        docCopy.insert("sections", QJsonArray{});
        normalized.insert("document", docCopy);
    }
    ScriptDocumentCore core;
    const auto initRes = core.init(dumpExactJson(toOrdered(normalized)));
    if (!initRes.ok) {
        return invalid("Open a script before editing its cast.");
    }
    Ordered patch = Ordered::object();
    patch[field.toStdString()] = toOrdered(value);
    Ordered op = Ordered::object();
    op["op"] = "updateScriptSpeaker";
    op["speakerId"] = speakerId.toStdString();
    op["patch"] = std::move(patch);
    const auto res = core.applyOp(dumpExactJson(op), freshSeed(), 0);
    if (!res.ok) {
        return invalid(res.errorMessage.empty()
                           ? QStringLiteral("Unsupported speaker field or invalid value. Entity ids must be full ids.")
                           : QString::fromStdString(res.errorMessage));
    }
    auto out = fromOrdered(res.document).toObject();
    if (!document.value("sections").isArray()) {
        auto outDoc = out.value("document").toObject();
        outDoc.remove("sections");
        out.insert("document", outDoc);
    }
    return {out, {}};
}

DraftResult patchEntity(const QJsonObject& asset, const QString& field, const QJsonValue& value) {
    auto metadata = asset.value("metadata").toObject();
    auto marker = metadata.value("nodetool_entity").toObject();
    if (!QStringList{"character", "location", "style", "prop"}.contains(marker.value("kind").toString())) {
        return invalid("This asset is not a production entity.");
    }
    const bool text = QStringList{"name", "descriptor", "description"}.contains(field) && value.isString();
    const bool voice = field == "voice_id" && (value.isString() || value.isNull());
    const bool reference = field == "reference_asset_id" && (value.isNull() || identifier(value));
    if (!text && !voice && !reference) {
        return invalid("Unsupported entity field or invalid value. Reference ids must be full ids.");
    }
    if (reference && value.isNull()) {
        marker.remove(field);
    } else {
        marker.insert(field, value);
    }
    metadata.insert("nodetool_entity", marker);
    auto result = asset;
    result.insert("metadata", metadata);
    return {result, {}};
}

DraftResult patchDocument(const QJsonObject& resource, const QString& field, const QJsonValue& value) {
    if (!resource.value("document").toObject().value("shots").isArray() || field != "entityIds") {
        return invalid("Unsupported document field or invalid value. Entity ids must be full ids.");
    }
    Ordered op = Ordered::object();
    op["op"] = "setEntityIds";
    op["entityIds"] = toOrdered(value);
    return runStoryboardOp(resource, op, "Unsupported document field or invalid value. Entity ids must be full ids.");
}

DraftResult applyShotDraft(const QJsonObject& board, const QString& shotId, const QJsonObject& patch) {
    if (!board.value("document").toObject().value("shots").isArray()) {
        return invalid("Open a storyboard before editing a shot.");
    }
    const QStringList text{"slug", "action", "dialogue", "notes", "motion", "end_state", "sound"};
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        const auto& value = it.value();
        const auto& key = it.key();
        const bool valid =
            (text.contains(key) && (value.isString() || (value.isNull() && key != "action"))) ||
            (key == "duration_seconds" && (value.isNull() || (value.isDouble() && std::isfinite(value.toDouble()) && value.toDouble() > 0))) ||
            (key == "duration_source" && (value.isNull() || QStringList{"manual", "audio"}.contains(value.toString()))) ||
            (key == "render_mode" && QStringList{"keyframe", "direct", "reference"}.contains(value.toString())) ||
            ((key == "camera" || key == "graphics") && (value.isNull() || value.isObject()));
        if (!valid) {
            return invalid("Unsupported shot field or invalid value: " + key);
        }
    }
    Ordered op = Ordered::object();
    op["op"] = "applyShotDraft";
    op["shotId"] = shotId.toStdString();
    op["patch"] = toOrdered(patch);
    return runStoryboardOp(board, op, "The shot is no longer on this storyboard.");
}

DraftResult nudgeShot(const QJsonObject& board, const QString& shotId, int direction) {
    Ordered op = Ordered::object();
    op["op"] = "nudgeShot";
    op["shotId"] = shotId.toStdString();
    op["direction"] = direction < 0 ? -1 : 1;
    return runStoryboardOp(board, op, "The shot is no longer on this storyboard.");
}

DraftResult removeShotVersion(const QJsonObject& board, const QString& shotId, const QString& kind, int index) {
    if (kind != "image" && kind != "video") {
        return invalid("Choose a still or clip take.");
    }
    Ordered op = Ordered::object();
    op["op"] = "removeShotVersion";
    op["shotId"] = shotId.toStdString();
    op["mediaKind"] = kind.toStdString();
    op["index"] = index;
    return runStoryboardOp(board, op, "The take is no longer on this shot.");
}

DraftResult assignShotMedia(const QJsonObject& board, const QString& shotId, const QString& kind,
                            const QString& assetId, const QString& uri) {
    if (kind != "image" && kind != "video") {
        return invalid("Drop an image or video onto a shot card.");
    }
    if (assetId.isEmpty() && uri.isEmpty()) {
        return invalid("The dropped media has no asset reference.");
    }
    Ordered op = Ordered::object();
    op["op"] = "assignShotMedia";
    op["shotId"] = shotId.toStdString();
    op["mediaKind"] = kind.toStdString();
    if (!assetId.isEmpty()) {
        op["assetId"] = assetId.toStdString();
    }
    if (!uri.isEmpty()) {
        op["uri"] = uri.toStdString();
    }
    return runStoryboardOp(board, op, "The shot is no longer on this storyboard.");
}

DraftResult insertShot(const QJsonObject& board, const QString& afterShotId, const QString& newShotId) {
    if (!board.value("document").toObject().value("shots").isArray() || newShotId.isEmpty()) {
        return invalid("Open a storyboard before adding a shot.");
    }
    Ordered op = Ordered::object();
    op["op"] = "insertShot";
    if (!afterShotId.isEmpty()) {
        op["afterShotId"] = afterShotId.toStdString();
    }
    op["newShotId"] = newShotId.toStdString();
    return runStoryboardOp(board, op, "Open a storyboard before adding a shot.");
}

DraftResult duplicateShot(const QJsonObject& board, const QString& shotId, const QString& newShotId) {
    if (newShotId.isEmpty()) {
        return invalid("The shot is no longer on this storyboard.");
    }
    Ordered op = Ordered::object();
    op["op"] = "duplicateShot";
    op["shotId"] = shotId.toStdString();
    op["newShotId"] = newShotId.toStdString();
    return runStoryboardOp(board, op, "The shot is no longer on this storyboard.");
}

DraftResult removeShot(const QJsonObject& board, const QString& shotId) {
    Ordered op = Ordered::object();
    op["op"] = "removeShot";
    op["shotId"] = shotId.toStdString();
    return runStoryboardOp(board, op, "The shot is no longer on this storyboard.");
}

DraftResult moveShot(const QJsonObject& board, const QString& shotId, const QString& sceneId, int position) {
    Ordered op = Ordered::object();
    op["op"] = "moveShot";
    op["shotId"] = shotId.toStdString();
    op["sceneId"] = sceneId.toStdString();
    op["position"] = position;
    return runStoryboardOp(board, op, "The shot is no longer on this storyboard.");
}

DraftResult patchBoard(const QJsonObject& board, const QString& field, const QJsonValue& value) {
    if (!board.value("document").toObject().value("shots").isArray()) {
        return invalid("Open a storyboard before changing its settings.");
    }
    const QStringList ratios{"16:9", "9:16", "1:1", "4:3", "21:9"};
    const bool valid =
        (field == "name" && value.isString() && !value.toString().trimmed().isEmpty()) ||
        ((field == "brief" || field == "style") && value.isString()) ||
        (field == "aspectRatio" && value.isString() && ratios.contains(value.toString()));
    if (!valid) {
        return invalid("Unsupported board field or invalid value: " + field);
    }
    Ordered op = Ordered::object();
    op["op"] = "setBoardMeta";
    op[field.toStdString()] = toOrdered(value);
    return runStoryboardOp(board, op, "Unsupported board field or invalid value: " + field);
}

} // namespace nt::storyworkspace
