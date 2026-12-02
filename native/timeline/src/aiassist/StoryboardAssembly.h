#pragma once
#include "model/DocumentEdit.h"
#include <QJsonObject>
#include <QJsonArray>
namespace nt::aiassist {
struct StoryboardAssemblyResult {
    QJsonObject document;
    QString error;
    QJsonArray skippedShotIds;
    QJsonArray skippedLineIds;
    QJsonArray trimmedShots;
    QJsonArray retimedShots;
};
StoryboardAssemblyResult assembleStoryboard(const QJsonObject& existing, const QJsonObject& boardResponse,
                                           const QJsonObject& scriptResponse = {});
}
namespace nt::aiassist::typed {
// The edit "assist.assembleStoryboard" on the typed document. Payload: board, script. A refusal returns a null root.
app::EditResult assembleStoryboard(const schema::Root& root, const QJsonObject& payload);
}
