#pragma once
#include <QJsonObject>
#include <QJsonArray>
#include <QUrl>
namespace nt::script {
// Document editing retains the full script response for CAS saving.
QJsonObject addScriptLine(QJsonObject script, const QJsonObject& payload = {});
QJsonObject patchScriptLineText(QJsonObject script, const QJsonObject& payload);
QJsonObject removeEmptyScriptLine(QJsonObject script, const QJsonObject& payload);
// The web ScriptStore line and section actions. Each returns the script
// unchanged when the payload names nothing that exists. A generated id is
// used when the payload carries none ("lineId", "newLineId", "sectionId").
// {lineId}: removes the line, whatever its text or takes.
QJsonObject removeScriptLine(QJsonObject script, const QJsonObject& payload);
// {anchorLineId, placement: "above" | "below", lineId?, speakerId?} or
// {sectionId, index, lineId?, speakerId?}: inserts an empty line.
QJsonObject insertScriptLine(QJsonObject script, const QJsonObject& payload);
// {lineId, newLineId?}: copies the line below itself without its takes.
QJsonObject duplicateScriptLine(QJsonObject script, const QJsonObject& payload);
// {lineId, before, after, newLineId?}: keeps `before` on the line and moves
// `after` to a new line below that continues the speaker and direction.
QJsonObject splitScriptLine(QJsonObject script, const QJsonObject& payload);
// {lineId, targetSectionId, beforeLineId | null}: moves the line before
// another line, or to the end of the target section.
QJsonObject moveScriptLine(QJsonObject script, const QJsonObject& payload);
// {lineId, delta: -1 | 1}: moves the line one place. At a section edge the
// line crosses into the end of the previous or the start of the next section.
QJsonObject stepScriptLine(QJsonObject script, const QJsonObject& payload);
// {sectionId?, title?, afterSectionId?, lineId?}: adds a section after
// another section or at the end, with one empty line when lineId is given.
QJsonObject addScriptSection(QJsonObject script, const QJsonObject& payload);
// {sectionId, title}
QJsonObject setScriptSectionTitle(QJsonObject script, const QJsonObject& payload);
// {sectionId}: removes the section and its lines.
QJsonObject removeScriptSection(QJsonObject script, const QJsonObject& payload);
// {speakerId?, name, lineId?}: adds a speaker and assigns it to the line.
QJsonObject addScriptSpeaker(QJsonObject script, const QJsonObject& payload);
// {speakerId}: removes the speaker and unassigns it from every line.
QJsonObject removeScriptSpeaker(QJsonObject script, const QJsonObject& payload);
// Flat section-heading and line rows, with the web panel's speaker runs, status and focus target.
QJsonObject scriptPanelHeader(const QJsonObject& script);
QUrl scriptEditorUrl(const QUrl& server, const QString& scriptId);
QJsonArray scriptPanelRows(const QJsonObject& script, const QJsonObject& timeline = {});
}
