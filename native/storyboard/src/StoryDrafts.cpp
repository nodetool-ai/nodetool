#include "StoryDrafts.h"
#include "qt-json/OrderedJson.h"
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

std::string dumpExactJson(const Ordered& value) {
    // Preserve exact 64-bit integers across the Qt <-> document-core boundary
    // (savejson::stringify rounds integers beyond 2^53 - 1 to IEEE-754 double).
    return value.dump(-1, ' ', false, Ordered::error_handler_t::replace);
}

std::string freshSeed() {
    return QUuid::createUuid().toString(QUuid::Id128).toStdString();
}

DraftResult runStoryboardOp(const QJsonObject& board, const Ordered& op, const QString& fallbackError) {
    auto boardOrd = nt::qtjson::toOrdered(board);
    if (!boardOrd) {
        return invalid(boardOrd.error);
    }
    StoryboardDocumentCore core;
    const auto initRes = core.init(dumpExactJson(boardOrd.value));
    if (!initRes.ok) {
        return invalid(fallbackError);
    }
    const auto res = core.applyOp(dumpExactJson(op), freshSeed(), 0);
    if (!res.ok) {
        return invalid(res.errorMessage.empty() ? fallbackError : QString::fromStdString(res.errorMessage));
    }
    auto outJson = nt::qtjson::toQJson(res.document);
    if (!outJson || !outJson.value.isObject()) {
        return invalid(!outJson ? outJson.error : fallbackError);
    }
    return {outJson.value.toObject(), {}};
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
    auto orderedValue = nt::qtjson::toOrdered(value);
    if (!orderedValue) {
        return invalid(orderedValue.error);
    }
    Ordered op = Ordered::object();
    op["op"] = "patchShotField";
    op["shotId"] = shotId.toStdString();
    op["field"] = field.toStdString();
    op["value"] = std::move(orderedValue.value);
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
    auto orderedValue = nt::qtjson::toOrdered(value);
    if (!orderedValue) {
        return invalid(orderedValue.error);
    }
    QJsonObject normalized = script;
    if (!document.value("sections").isArray()) {
        auto docCopy = document;
        docCopy.insert("sections", QJsonArray{});
        normalized.insert("document", docCopy);
    }
    auto normalizedOrd = nt::qtjson::toOrdered(normalized);
    if (!normalizedOrd) {
        return invalid(normalizedOrd.error);
    }
    ScriptDocumentCore core;
    const auto initRes = core.init(dumpExactJson(normalizedOrd.value));
    if (!initRes.ok) {
        return invalid("Open a script before editing its cast.");
    }
    Ordered patch = Ordered::object();
    patch[field.toStdString()] = std::move(orderedValue.value);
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
    auto outJson = nt::qtjson::toQJson(res.document);
    if (!outJson || !outJson.value.isObject()) {
        return invalid(!outJson ? outJson.error : QStringLiteral("Unsupported speaker field or invalid value."));
    }
    auto out = outJson.value.toObject();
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
    auto orderedValue = nt::qtjson::toOrdered(value);
    if (!orderedValue) {
        return invalid(orderedValue.error);
    }
    Ordered op = Ordered::object();
    op["op"] = "setEntityIds";
    op["entityIds"] = std::move(orderedValue.value);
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
    auto orderedPatch = nt::qtjson::toOrdered(patch);
    if (!orderedPatch) {
        return invalid(orderedPatch.error);
    }
    Ordered op = Ordered::object();
    op["op"] = "applyShotDraft";
    op["shotId"] = shotId.toStdString();
    op["patch"] = std::move(orderedPatch.value);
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
    auto orderedValue = nt::qtjson::toOrdered(value);
    if (!orderedValue) {
        return invalid(orderedValue.error);
    }
    Ordered op = Ordered::object();
    op["op"] = "setBoardMeta";
    op[field.toStdString()] = std::move(orderedValue.value);
    return runStoryboardOp(board, op, "Unsupported board field or invalid value: " + field);
}

} // namespace nt::storyworkspace
