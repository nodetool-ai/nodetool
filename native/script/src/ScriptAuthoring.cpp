#include "ScriptAuthoring.h"
#include "script/script_core.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QMetaType>
#include <QUuid>
#include <QVariant>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <string>

namespace nt::script {
namespace {

using nodetool::document_cores::savejson::Ordered;
using nodetool::document_cores::script::ScriptDocumentCore;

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

QJsonObject runScriptOp(const QJsonObject& script, const Ordered& op) {
    ScriptDocumentCore core;
    const auto initRes = core.init(dumpExactJson(toOrdered(script)));
    if (!initRes.ok) {
        return script;
    }
    const auto res = core.applyOp(dumpExactJson(op), freshSeed(), 0);
    if (!res.ok || !res.changed) {
        return script;
    }
    return fromOrdered(res.document).toObject();
}

QJsonValue effectiveVoice(const QJsonObject& line, const QJsonObject& speaker) {
    const auto overridden = line.value("voiceOverride");
    if (!overridden.isUndefined() && !overridden.isNull()) { return overridden; }
    const auto voice = speaker.value("voice");
    return voice.isUndefined() ? QJsonValue::Null : voice;
}

QString lineStatus(const QJsonObject& line, const QJsonValue& voice, const QJsonValue& speed) {
    QJsonObject current;
    for (const auto& value : line.value("takes").toArray()) {
        const auto take = value.toObject();
        if (take.value("id") == line.value("currentTakeId")) { current = take; break; }
    }
    if (current.isEmpty()) { return "draft"; }
    const auto voiceSnapshot = current.value("voiceSnapshot");
    const bool voiceMatches = (voiceSnapshot.isUndefined() ? QJsonValue::Null : voiceSnapshot) == voice;
    const bool directionMatches = !current.contains("directionSnapshot") || current.value("directionSnapshot") == QJsonValue(line.value("direction").toString().trimmed());
    const bool speedMatches = !current.contains("speedSnapshot") || current.value("speedSnapshot") == speed;
    return current.value("textSnapshot") == line.value("text") && voiceMatches && directionMatches && speedMatches ? "voiced" : "stale";
}

} // namespace

QJsonObject addScriptLine(QJsonObject script, const QJsonObject& payload) {
    if (!script.value("document").toObject().value("sections").isArray()) {
        auto document = script.value("document").toObject();
        document.insert("sections", QJsonArray{});
        script.insert("document", document);
    }
    Ordered op = Ordered::object();
    op["op"] = "addScriptLine";
    const auto lineId = payload.value("lineId").toString();
    if (!lineId.isEmpty()) {
        op["lineId"] = lineId.toStdString();
    }
    const auto newSectionId = payload.value("newSectionId").toString();
    if (!newSectionId.isEmpty()) {
        op["newSectionId"] = newSectionId.toStdString();
    }
    const auto sectionId = payload.value("sectionId").toString();
    if (!sectionId.isEmpty()) {
        op["sectionId"] = sectionId.toStdString();
    }
    return runScriptOp(script, op);
}

QJsonObject patchScriptLineText(QJsonObject script, const QJsonObject& payload) {
    if (!payload.value("text").isString()) { return script; }
    const auto lineId = payload.value("lineId").toString();
    if (lineId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "patchScriptLineText";
    op["lineId"] = lineId.toStdString();
    op["text"] = payload.value("text").toString().toStdString();
    return runScriptOp(script, op);
}

QJsonObject removeEmptyScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = payload.value("lineId").toString();
    if (lineId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "removeEmptyScriptLine";
    op["lineId"] = lineId.toStdString();
    return runScriptOp(script, op);
}

QJsonObject removeScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = payload.value("lineId").toString();
    if (lineId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "removeScriptLine";
    op["lineId"] = lineId.toStdString();
    return runScriptOp(script, op);
}

QJsonObject insertScriptLine(QJsonObject script, const QJsonObject& payload) {
    Ordered op = Ordered::object();
    op["op"] = "insertScriptLine";
    const auto lineId = payload.value("lineId").toString();
    if (!lineId.isEmpty()) {
        op["lineId"] = lineId.toStdString();
    }
    if (payload.contains("anchorLineId")) {
        const auto anchor = payload.value("anchorLineId").toString();
        if (anchor.isEmpty()) { return script; }
        op["anchorLineId"] = anchor.toStdString();
        op["placement"] = payload.value("placement").toString() == "above" ? "above" : "below";
    } else {
        const auto sectionId = payload.value("sectionId").toString();
        if (sectionId.isEmpty()) { return script; }
        op["sectionId"] = sectionId.toStdString();
        const qint64 idx = std::max<qint64>(0, payload.value("index").toInteger());
        op["index"] = static_cast<std::int64_t>(idx);
    }
    if (payload.value("speakerId").isString() && !payload.value("speakerId").toString().isEmpty()) {
        op["speakerId"] = payload.value("speakerId").toString().toStdString();
    }
    return runScriptOp(script, op);
}

QJsonObject duplicateScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = payload.value("lineId").toString();
    if (lineId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "duplicateScriptLine";
    op["lineId"] = lineId.toStdString();
    const auto newLineId = payload.value("newLineId").toString();
    if (!newLineId.isEmpty()) {
        op["newLineId"] = newLineId.toStdString();
    }
    return runScriptOp(script, op);
}

QJsonObject splitScriptLine(QJsonObject script, const QJsonObject& payload) {
    if (!payload.value("before").isString() || !payload.value("after").isString()) { return script; }
    const auto lineId = payload.value("lineId").toString();
    if (lineId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "splitScriptLine";
    op["lineId"] = lineId.toStdString();
    op["before"] = payload.value("before").toString().toStdString();
    op["after"] = payload.value("after").toString().toStdString();
    const auto newLineId = payload.value("newLineId").toString();
    if (!newLineId.isEmpty()) {
        op["newLineId"] = newLineId.toStdString();
    }
    return runScriptOp(script, op);
}

QJsonObject moveScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = payload.value("lineId").toString();
    const auto targetSectionId = payload.value("targetSectionId").toString();
    if (lineId.isEmpty() || targetSectionId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "moveScriptLine";
    op["lineId"] = lineId.toStdString();
    op["targetSectionId"] = targetSectionId.toStdString();
    if (payload.value("beforeLineId").isString() && !payload.value("beforeLineId").toString().isEmpty()) {
        op["beforeLineId"] = payload.value("beforeLineId").toString().toStdString();
    } else {
        op["beforeLineId"] = nullptr;
    }
    return runScriptOp(script, op);
}

QJsonObject stepScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = payload.value("lineId").toString();
    const auto delta = payload.value("delta").toInteger();
    if (lineId.isEmpty() || (delta != -1 && delta != 1)) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "stepScriptLine";
    op["lineId"] = lineId.toStdString();
    op["delta"] = static_cast<std::int64_t>(delta);
    return runScriptOp(script, op);
}

QJsonObject addScriptSection(QJsonObject script, const QJsonObject& payload) {
    Ordered op = Ordered::object();
    op["op"] = "addScriptSection";
    const auto sectionId = payload.value("sectionId").toString();
    if (!sectionId.isEmpty()) {
        op["sectionId"] = sectionId.toStdString();
    }
    if (payload.value("lineId").isString() && !payload.value("lineId").toString().isEmpty()) {
        op["lineId"] = payload.value("lineId").toString().toStdString();
    }
    if (payload.value("title").isString() && !payload.value("title").toString().isEmpty()) {
        op["title"] = payload.value("title").toString().toStdString();
    }
    if (payload.contains("afterSectionId")) {
        const auto afterId = payload.value("afterSectionId").toString();
        if (!afterId.isEmpty()) {
            op["afterSectionId"] = afterId.toStdString();
        }
    }
    return runScriptOp(script, op);
}

QJsonObject setScriptSectionTitle(QJsonObject script, const QJsonObject& payload) {
    if (!payload.value("title").isString()) { return script; }
    const auto sectionId = payload.value("sectionId").toString();
    if (sectionId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "setScriptSectionTitle";
    op["sectionId"] = sectionId.toStdString();
    op["title"] = payload.value("title").toString().toStdString();
    return runScriptOp(script, op);
}

QJsonObject removeScriptSection(QJsonObject script, const QJsonObject& payload) {
    const auto sectionId = payload.value("sectionId").toString();
    if (sectionId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "removeScriptSection";
    op["sectionId"] = sectionId.toStdString();
    return runScriptOp(script, op);
}

QJsonObject addScriptSpeaker(QJsonObject script, const QJsonObject& payload) {
    Ordered op = Ordered::object();
    op["op"] = "addScriptSpeaker";
    const auto speakerId = payload.value("speakerId").toString();
    if (!speakerId.isEmpty()) {
        op["speakerId"] = speakerId.toStdString();
    }
    op["name"] = payload.value("name").toString().toStdString();
    const auto lineId = payload.value("lineId").toString();
    if (!lineId.isEmpty()) {
        op["lineId"] = lineId.toStdString();
    }
    return runScriptOp(script, op);
}

QJsonObject removeScriptSpeaker(QJsonObject script, const QJsonObject& payload) {
    const auto speakerId = payload.value("speakerId").toString();
    if (speakerId.isEmpty()) { return script; }
    Ordered op = Ordered::object();
    op["op"] = "removeScriptSpeaker";
    op["speakerId"] = speakerId.toStdString();
    return runScriptOp(script, op);
}

QJsonObject scriptPanelHeader(const QJsonObject& script) {
    int count = 0;
    for (const auto& section : script.value("document").toObject().value("sections").toArray()) { count += section.toObject().value("lines").toArray().size(); }
    const auto title = script.value("name").toString();
    return {{"title", title.isEmpty() ? QStringLiteral("Untitled script") : title}, {"lineCount", count}};
}

QUrl scriptEditorUrl(const QUrl& server, const QString& scriptId) {
    if (scriptId.isEmpty() || server.host().isEmpty() || (server.scheme() != "http" && server.scheme() != "https")) { return {}; }
    const auto origin = server.adjusted(QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment | QUrl::RemoveUserInfo);
    return QUrl::fromEncoded(origin.toEncoded() + QByteArray("/studio/script/") + QUrl::toPercentEncoding(scriptId));
}

QJsonArray scriptPanelRows(const QJsonObject& script, const QJsonObject& timeline) {
    const auto document = script.value("document").toObject();
    QHash<QString, QJsonObject> cast;
    for (const auto& value : document.value("cast").toArray()) { const auto speaker = value.toObject(); const auto speakerId = speaker.value("id").toString(); if (!cast.contains(speakerId)) { cast.insert(speakerId, speaker); } }
    QHash<QString, QJsonObject> linkedClips;
    for (const auto& value : timeline.value("clips").toArray()) {
        const auto clip = value.toObject(); const auto lineId = clip.value("scriptLineId").toString();
        if (clip.value("scriptId") == script.value("id") && !lineId.isEmpty() && !linkedClips.contains(lineId)) { linkedClips.insert(lineId, clip); }
    }
    const auto pace = document.value("setup").toObject().value("pace").toString();
    const QJsonValue speed = pace == "slow" ? QJsonValue(0.85) : pace == "fast" ? QJsonValue(1.15) : QJsonValue(QJsonValue::Null);
    QJsonArray rows;
    for (const auto& value : document.value("sections").toArray()) {
        const auto section = value.toObject();
        if (!section.value("title").toString().isEmpty()) { rows.append(QJsonObject{{"kind", "section"}, {"id", section.value("id")}, {"title", section.value("title")}}); }
        QJsonValue previousSpeaker;
        const auto lines = section.value("lines").toArray();
        for (qsizetype i = 0; i < lines.size(); ++i) {
            auto line = lines.at(i).toObject();
            const auto speaker = cast.value(line.value("speakerId").toString());
            const auto clip = linkedClips.value(line.value("id").toString());
            const bool showSpeaker = i == 0 || previousSpeaker != line.value("speakerId");
            previousSpeaker = line.value("speakerId");
            const auto status = lineStatus(line, effectiveVoice(line, speaker), speed);
            line.insert("kind", "line"); line.insert("sectionId", section.value("id")); line.insert("showSpeaker", showSpeaker && !speaker.isEmpty());
            line.insert("speakerName", speaker.value("name").toString());
            if (speaker.contains("color")) { line.insert("speakerColor", speaker.value("color")); }
            line.insert("status", status); line.insert("hasVoice", effectiveVoice(line, speaker).isObject()); line.insert("canVoice", status != "voiced" && !line.value("text").toString().trimmed().isEmpty());
            line.insert("clipId", clip.value("id").isUndefined() ? QJsonValue::Null : clip.value("id"));
            if (!clip.isEmpty()) { line.insert("clipStartMs", clip.value("startMs")); }
            rows.append(line);
        }
    }
    return rows;
}

} // namespace nt::script
