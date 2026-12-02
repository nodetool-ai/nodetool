#include "aiassist/TranscriptBeats.h"
#include "aiassist/JsonBoundary.h"
#include "aiassist/StoryEdits.h"
namespace nt::aiassist {
QJsonObject reflowTranscript(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::reorderBeats, payload); }
QJsonObject addTranscriptBeat(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::addBeat, payload); }
QJsonObject setTranscriptBeatText(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::setBeatText, payload); }
QJsonObject deleteTranscriptParagraph(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::deleteBeat, payload); }
QJsonObject applyTranscriptBeatTake(QJsonObject document, const QJsonObject& payload) { return typed::viaTyped(document, typed::applyBeatTake, payload); }
}
