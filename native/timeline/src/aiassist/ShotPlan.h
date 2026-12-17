#pragma once
#include "model/DocumentEdit.h"
#include <QJsonObject>
#include <QJsonArray>
#include <QStringList>
#include <optional>
namespace nt::aiassist {
struct ShotRenderPlan { QJsonObject request; QJsonObject renderInputs; QJsonObject shot; QJsonArray requests; QJsonArray productionCandidates; QStringList unresolvedEntityIds; QString shotId; QString error; };
QStringList storyboardEntityIds(const QJsonObject& board, const QString& shotId = {});
QString unresolvedCastMessage(const QStringList& unresolvedIds);
QJsonArray shotEntityLibrary(const QJsonArray& assets);
std::optional<double> linkedShotRenderSeconds(const QJsonObject& shot, const QJsonObject& script);
// The prompt text a still ("image") or clip ("video") render of the shot starts from. board is the document.
QString composeShotPrompt(const QJsonObject& board, const QJsonObject& shot, const QString& kind);
ShotRenderPlan planShotRender(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model, const QJsonArray& entityLibrary = {}, std::optional<double> linkedDurationSeconds = std::nullopt);
QJsonObject appendShotCandidate(QJsonObject board, const QString& shotId, const QString& kind, const QJsonObject& candidate);
QJsonObject acceptShotCandidate(QJsonObject board, const QString& shotId, const QString& kind, int index);
bool shotClipEditable(const QJsonObject& timeline, const QString& clipId);
QJsonObject linkShot(QJsonObject timeline, const QJsonObject& input);
QJsonObject insertDerivedClip(QJsonObject timeline, const QJsonObject& input);
QJsonObject deriveShot(QJsonObject board, const QJsonObject& sourceClip, const QJsonArray& references, const QString& action, const QString& newShotId);
}
namespace nt::aiassist::typed {
// The edits "shot.link" and "shot.insertDerived" on the typed document.
app::EditResult linkShot(const schema::Root& root, const QJsonObject& input);
app::EditResult insertDerivedClip(const schema::Root& root, const QJsonObject& input);
}
