#pragma once
#include "model/DocumentEdit.h"
#include <QJsonObject>
namespace nt::aiassist {
// Script response contains id and document:{cast,sections}. Unrelated fields survive.
QJsonObject reconcileScript(QJsonObject timeline, const QJsonObject& script);
// Only unlocked shot-source video/audio edit units change. Duration and active take
// follow shotLink.ts, preserving or fitting the existing source window.
QJsonObject syncStoryboardShot(QJsonObject timeline, const QJsonObject& payload);
}
namespace nt::aiassist::typed {
// The edits "assist.reconcileScript" (payload: the script response) and "assist.syncStoryboardShot" / "shot.accept"
// on the typed document. A line clip changes through its typed fields.
app::EditResult reconcileScript(const schema::Root& root, const QJsonObject& script);
app::EditResult syncStoryboardShot(const schema::Root& root, const QJsonObject& payload);
}
