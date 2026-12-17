#include "ScriptAuthoring.h"
#include <QHash>
#include <algorithm>
#include <QRegularExpression>
#include <optional>
#include <QUuid>
namespace nt::script {
namespace {
// A 12-character prefix resolves only when one full id matches it.
std::optional<QString> resolveId(const QString& input, const QStringList& authorized) {
    if (authorized.contains(input)) { return input; }
    static const QRegularExpression shortId(QStringLiteral("^[0-9a-f]{12}$"));
    if (input.size() != 12 || !shortId.match(input).hasMatch()) { return std::nullopt; }
    static const QRegularExpression fullId(QStringLiteral("^[0-9a-f]{32}$"));
    std::optional<QString> result;
    for (const auto& id : authorized) {
        if (id.size() == 32 && fullId.match(id).hasMatch() && id.startsWith(input)) {
            if (result) { return std::nullopt; }
            result = id;
        }
    }
    return result;
}
QString id() { return QUuid::createUuid().toString(QUuid::Id128); }
QString resolvedLineId(const QJsonObject& script, const QString& input) {
    QStringList ids;
    for (const auto& section : script.value("document").toObject().value("sections").toArray()) {
        for (const auto& line : section.toObject().value("lines").toArray()) { ids.append(line.toObject().value("id").toString()); }
    }
    return resolveId(input, ids).value_or(QString{});
}
QJsonValue effectiveVoice(const QJsonObject& line, const QJsonObject& speaker) {
    const auto overridden = line.value("voiceOverride");
    if (!overridden.isUndefined() && !overridden.isNull()) { return overridden; }
    const auto voice = speaker.value("voice");
    return voice.isUndefined() ? QJsonValue::Null : voice;
}
QJsonArray sectionsOf(const QJsonObject& script) { return script.value("document").toObject().value("sections").toArray(); }
QJsonObject withSections(QJsonObject script, const QJsonArray& sections) {
    auto document = script.value("document").toObject(); document.insert("sections", sections); script.insert("document", document); return script;
}
QJsonArray linesAt(const QJsonArray& sections, qsizetype index) { return sections.at(index).toObject().value("lines").toArray(); }
void setLinesAt(QJsonArray& sections, qsizetype index, const QJsonArray& lines) {
    auto section = sections.at(index).toObject(); section.insert("lines", lines); sections[index] = section;
}
struct LinePosition { qsizetype section = -1; qsizetype line = -1; };
LinePosition findLine(const QJsonArray& sections, const QString& lineId) {
    if (lineId.isEmpty()) { return {}; }
    for (qsizetype i = 0; i < sections.size(); ++i) {
        const auto lines = linesAt(sections, i);
        for (qsizetype j = 0; j < lines.size(); ++j) { if (lines.at(j).toObject().value("id").toString() == lineId) { return {i, j}; } }
    }
    return {};
}
qsizetype findSection(const QJsonArray& sections, const QString& sectionId) {
    if (sectionId.isEmpty()) { return -1; }
    for (qsizetype i = 0; i < sections.size(); ++i) { if (sections.at(i).toObject().value("id").toString() == sectionId) { return i; } }
    return -1;
}
QString resolvedSectionId(const QJsonObject& script, const QString& input) {
    QStringList ids;
    for (const auto& section : sectionsOf(script)) { ids.append(section.toObject().value("id").toString()); }
    return resolveId(input, ids).value_or(QString{});
}
QString newId(const QJsonObject& payload, const QString& key) {
    const auto given = payload.value(key).toString();
    return given.isEmpty() ? id() : given;
}
// A new line copies only the fields the web store carries forward.
QJsonObject continuedLine(const QJsonObject& source, const QString& lineId, const QString& text, const QStringList& fields) {
    QJsonObject line{{"id", lineId}, {"text", text}, {"speakerId", source.value("speakerId").isString() ? source.value("speakerId") : QJsonValue::Null},
        {"takes", QJsonArray{}}, {"currentTakeId", QJsonValue::Null}};
    for (const auto& field : fields) { if (source.contains(field)) { line.insert(field, source.value(field)); } }
    return line;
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
}
QJsonObject addScriptLine(QJsonObject script, const QJsonObject& payload) {
    auto document = script.value("document").toObject();
    auto sections = document.value("sections").toArray();
    const auto lineId = payload.value("lineId").toString().isEmpty() ? id() : payload.value("lineId").toString();
    for (const auto& section : sections) {
        for (const auto& line : section.toObject().value("lines").toArray()) { if (line.toObject().value("id").toString() == lineId) { return script; } }
    }
    const QJsonObject line{{"id", lineId}, {"text", ""}, {"takes", QJsonArray{}}};
    if (sections.isEmpty()) {
        const auto sectionId = payload.value("newSectionId").toString().isEmpty() ? id() : payload.value("newSectionId").toString();
        sections.append(QJsonObject{{"id", sectionId}, {"lines", QJsonArray{line}}});
    } else {
        auto section = sections.last().toObject();
        auto lines = section.value("lines").toArray(); lines.append(line); section.insert("lines", lines); sections[sections.size() - 1] = section;
    }
    document.insert("sections", sections); script.insert("document", document); return script;
}
QJsonObject patchScriptLineText(QJsonObject script, const QJsonObject& payload) {
    if (!payload.value("text").isString()) { return script; }
    const auto lineId = resolvedLineId(script, payload.value("lineId").toString());
    if (lineId.isEmpty()) { return script; }
    auto document = script.value("document").toObject(); auto sections = document.value("sections").toArray();
    for (qsizetype i = 0; i < sections.size(); ++i) {
        auto section = sections.at(i).toObject(); auto lines = section.value("lines").toArray();
        for (qsizetype j = 0; j < lines.size(); ++j) {
            auto line = lines.at(j).toObject(); if (line.value("id").toString() != lineId) { continue; }
            line.insert("text", payload.value("text")); lines[j] = line;
        }
        section.insert("lines", lines); sections[i] = section;
    }
    document.insert("sections", sections); script.insert("document", document); return script;
}
QJsonObject removeEmptyScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = resolvedLineId(script, payload.value("lineId").toString());
    if (lineId.isEmpty()) { return script; }
    auto document = script.value("document").toObject(); auto sections = document.value("sections").toArray();
    for (qsizetype i = 0; i < sections.size(); ++i) {
        auto section = sections.at(i).toObject(); QJsonArray lines;
        for (const auto& value : section.value("lines").toArray()) {
            const auto line = value.toObject();
            if (line.value("id").toString() == lineId && line.value("text").isString() && line.value("text").toString().isEmpty()) { continue; }
            lines.append(value);
        }
        section.insert("lines", lines); sections[i] = section;
    }
    document.insert("sections", sections); script.insert("document", document); return script;
}
QJsonObject removeScriptLine(QJsonObject script, const QJsonObject& payload) {
    auto sections = sectionsOf(script);
    const auto at = findLine(sections, resolvedLineId(script, payload.value("lineId").toString()));
    if (at.section < 0) { return script; }
    auto lines = linesAt(sections, at.section); lines.removeAt(at.line); setLinesAt(sections, at.section, lines);
    return withSections(script, sections);
}
QJsonObject insertScriptLine(QJsonObject script, const QJsonObject& payload) {
    auto sections = sectionsOf(script);
    const auto lineId = newId(payload, "lineId");
    if (findLine(sections, lineId).section >= 0) { return script; }
    qsizetype section = -1, index = -1;
    if (payload.contains("anchorLineId")) {
        const auto at = findLine(sections, resolvedLineId(script, payload.value("anchorLineId").toString()));
        if (at.section < 0) { return script; }
        section = at.section; index = payload.value("placement").toString() == "above" ? at.line : at.line + 1;
    } else {
        section = findSection(sections, resolvedSectionId(script, payload.value("sectionId").toString()));
        if (section < 0) { return script; }
        index = std::clamp<qsizetype>(payload.value("index").toInteger(), 0, linesAt(sections, section).size());
    }
    QJsonObject line{{"id", lineId}, {"text", ""}, {"takes", QJsonArray{}}};
    if (payload.value("speakerId").isString() && !payload.value("speakerId").toString().isEmpty()) { line.insert("speakerId", payload.value("speakerId")); }
    auto lines = linesAt(sections, section); lines.insert(index, line); setLinesAt(sections, section, lines);
    return withSections(script, sections);
}
QJsonObject duplicateScriptLine(QJsonObject script, const QJsonObject& payload) {
    auto sections = sectionsOf(script);
    const auto at = findLine(sections, resolvedLineId(script, payload.value("lineId").toString()));
    const auto lineId = newId(payload, "newLineId");
    if (at.section < 0 || findLine(sections, lineId).section >= 0) { return script; }
    auto lines = linesAt(sections, at.section);
    const auto source = lines.at(at.line).toObject();
    lines.insert(at.line + 1, continuedLine(source, lineId, source.value("text").toString(), {"direction", "pauseAfterMs", "targetDurationMs", "voiceOverride"}));
    setLinesAt(sections, at.section, lines);
    return withSections(script, sections);
}
QJsonObject splitScriptLine(QJsonObject script, const QJsonObject& payload) {
    if (!payload.value("before").isString() || !payload.value("after").isString()) { return script; }
    auto sections = sectionsOf(script);
    const auto at = findLine(sections, resolvedLineId(script, payload.value("lineId").toString()));
    const auto lineId = newId(payload, "newLineId");
    if (at.section < 0 || findLine(sections, lineId).section >= 0) { return script; }
    auto lines = linesAt(sections, at.section);
    auto head = lines.at(at.line).toObject();
    const auto tail = continuedLine(head, lineId, payload.value("after").toString(), {"direction", "pauseAfterMs", "voiceOverride"});
    // The pause belongs after the last part of the line.
    head.insert("text", payload.value("before")); head.remove("pauseAfterMs");
    lines[at.line] = head; lines.insert(at.line + 1, tail); setLinesAt(sections, at.section, lines);
    return withSections(script, sections);
}
QJsonObject moveScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto lineId = resolvedLineId(script, payload.value("lineId").toString());
    const auto beforeId = payload.value("beforeLineId").isString() ? resolvedLineId(script, payload.value("beforeLineId").toString()) : QString{};
    if (lineId.isEmpty() || lineId == beforeId) { return script; }
    auto sections = sectionsOf(script);
    const auto from = findLine(sections, lineId);
    const auto target = findSection(sections, resolvedSectionId(script, payload.value("targetSectionId").toString()));
    if (from.section < 0 || target < 0) { return script; }
    auto lines = linesAt(sections, from.section);
    const auto line = lines.takeAt(from.line); setLinesAt(sections, from.section, lines);
    auto targetLines = linesAt(sections, target);
    qsizetype index = targetLines.size();
    for (qsizetype j = 0; !beforeId.isEmpty() && j < targetLines.size(); ++j) { if (targetLines.at(j).toObject().value("id").toString() == beforeId) { index = j; break; } }
    targetLines.insert(index, line); setLinesAt(sections, target, targetLines);
    return withSections(script, sections);
}
QJsonObject stepScriptLine(QJsonObject script, const QJsonObject& payload) {
    const auto delta = payload.value("delta").toInteger();
    if (delta != -1 && delta != 1) { return script; }
    const auto sections = sectionsOf(script);
    const auto lineId = resolvedLineId(script, payload.value("lineId").toString());
    const auto at = findLine(sections, lineId);
    if (at.section < 0) { return script; }
    const auto lines = linesAt(sections, at.section);
    const auto sectionId = [&](qsizetype index) { return sections.at(index).toObject().value("id").toString(); };
    const auto lineAt = [](const QJsonArray& list, qsizetype index) { return list.at(index).toObject().value("id").toString(); };
    if (delta < 0) {
        if (at.line > 0) { return moveScriptLine(script, {{"lineId", lineId}, {"targetSectionId", sectionId(at.section)}, {"beforeLineId", lineAt(lines, at.line - 1)}}); }
        if (at.section == 0) { return script; }
        return moveScriptLine(script, {{"lineId", lineId}, {"targetSectionId", sectionId(at.section - 1)}, {"beforeLineId", QJsonValue::Null}});
    }
    if (at.line + 2 < lines.size()) { return moveScriptLine(script, {{"lineId", lineId}, {"targetSectionId", sectionId(at.section)}, {"beforeLineId", lineAt(lines, at.line + 2)}}); }
    if (at.line + 1 < lines.size()) { return moveScriptLine(script, {{"lineId", lineId}, {"targetSectionId", sectionId(at.section)}, {"beforeLineId", QJsonValue::Null}}); }
    if (at.section + 1 >= sections.size()) { return script; }
    const auto next = linesAt(sections, at.section + 1);
    return moveScriptLine(script, {{"lineId", lineId}, {"targetSectionId", sectionId(at.section + 1)}, {"beforeLineId", next.isEmpty() ? QJsonValue(QJsonValue::Null) : QJsonValue(lineAt(next, 0))}});
}
QJsonObject addScriptSection(QJsonObject script, const QJsonObject& payload) {
    auto sections = sectionsOf(script);
    const auto sectionId = newId(payload, "sectionId");
    if (findSection(sections, sectionId) >= 0) { return script; }
    QJsonArray lines;
    if (payload.value("lineId").isString() && !payload.value("lineId").toString().isEmpty()) {
        if (findLine(sections, payload.value("lineId").toString()).section >= 0) { return script; }
        lines.append(QJsonObject{{"id", payload.value("lineId")}, {"text", ""}, {"takes", QJsonArray{}}});
    }
    QJsonObject section{{"id", sectionId}, {"lines", lines}};
    if (payload.value("title").isString() && !payload.value("title").toString().isEmpty()) { section.insert("title", payload.value("title")); }
    const auto after = payload.contains("afterSectionId") ? findSection(sections, resolvedSectionId(script, payload.value("afterSectionId").toString())) : sections.size() - 1;
    sections.insert(after < 0 ? sections.size() : after + 1, section);
    return withSections(script, sections);
}
QJsonObject setScriptSectionTitle(QJsonObject script, const QJsonObject& payload) {
    if (!payload.value("title").isString()) { return script; }
    auto sections = sectionsOf(script);
    const auto index = findSection(sections, resolvedSectionId(script, payload.value("sectionId").toString()));
    if (index < 0) { return script; }
    auto section = sections.at(index).toObject(); section.insert("title", payload.value("title")); sections[index] = section;
    return withSections(script, sections);
}
QJsonObject removeScriptSection(QJsonObject script, const QJsonObject& payload) {
    auto sections = sectionsOf(script);
    const auto index = findSection(sections, resolvedSectionId(script, payload.value("sectionId").toString()));
    if (index < 0) { return script; }
    sections.removeAt(index);
    return withSections(script, sections);
}
QJsonObject addScriptSpeaker(QJsonObject script, const QJsonObject& payload) {
    auto document = script.value("document").toObject();
    auto cast = document.value("cast").toArray();
    const auto speakerId = newId(payload, "speakerId");
    for (const auto& speaker : cast) { if (speaker.toObject().value("id").toString() == speakerId) { return script; } }
    const auto name = payload.value("name").toString().trimmed();
    cast.append(QJsonObject{{"id", speakerId}, {"name", name.isEmpty() ? QStringLiteral("Speaker %1").arg(cast.size() + 1) : name}, {"voice", QJsonValue::Null}});
    document.insert("cast", cast); script.insert("document", document);
    if (!payload.value("lineId").toString().isEmpty()) {
        auto sections = sectionsOf(script);
        const auto at = findLine(sections, resolvedLineId(script, payload.value("lineId").toString()));
        if (at.section >= 0) {
            auto lines = linesAt(sections, at.section); auto line = lines.at(at.line).toObject();
            line.insert("speakerId", speakerId); lines[at.line] = line; setLinesAt(sections, at.section, lines);
            script = withSections(script, sections);
        }
    }
    return script;
}
QJsonObject removeScriptSpeaker(QJsonObject script, const QJsonObject& payload) {
    auto document = script.value("document").toObject();
    const auto speakerId = payload.value("speakerId").toString();
    QJsonArray cast;
    for (const auto& speaker : document.value("cast").toArray()) { if (speaker.toObject().value("id").toString() != speakerId) { cast.append(speaker); } }
    if (speakerId.isEmpty() || cast.size() == document.value("cast").toArray().size()) { return script; }
    auto sections = document.value("sections").toArray();
    for (qsizetype i = 0; i < sections.size(); ++i) {
        auto lines = linesAt(sections, i);
        for (qsizetype j = 0; j < lines.size(); ++j) {
            auto line = lines.at(j).toObject();
            if (line.value("speakerId").toString() == speakerId) { line.insert("speakerId", QJsonValue::Null); lines[j] = line; }
        }
        setLinesAt(sections, i, lines);
    }
    document.insert("cast", cast); document.insert("sections", sections); script.insert("document", document);
    return script;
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
}
