#include "DocumentApplier.h"
#include "TimelineMerge.h"
#include "app/EditRegistry.h"
#include "model/DocumentEdit.h"
#include "model/DocumentFields.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>

namespace {
const bool registered = [] {
    nt::server::sync::setMediaRegistrar([](QObject* timeline, const nt::Clip& media) {
        if (auto* model = qobject_cast<TimelineModel*>(timeline)) {
            model->registerMedia(media);
        }
    });
    nt::server::sync::setDocumentApplier([](QUndoStack* undo, const QJsonObject& raw, const nt::Timeline& server) {
        auto* model = undo ? qobject_cast<TimelineModel*>(undo->parent()) : nullptr;
        if (!model) {
            return false;
        }
        auto parsed = nt::parseTimeline(raw);
        if (!parsed.timeline) {
            return false;
        }
        parsed.timeline->pendingMedia = server.pendingMedia;
        parsed.timeline->sourceJson = server.sourceJson;
        const auto hasPrimaryState = [](const nt::Clip& clip) {
            return !clip.mediaPath.empty() || !clip.originalMediaPath.empty() || !clip.audioPath.empty() ||
                   clip.media.picture || clip.media.audio || clip.media.original ||
                   clip.pictureLoadState != nt::MediaLoadState::Unresolved ||
                   clip.audioLoadState != nt::MediaLoadState::Unresolved ||
                   clip.pictureRequestGeneration != 0 ||
                   clip.audioRequestGeneration != 0;
        };
        const auto hasMatteState = [](const nt::Clip& clip) {
            return !clip.generatedMattePath.empty() || clip.media.matte ||
                   clip.matteLoadState != nt::MediaLoadState::Unresolved ||
                   clip.matteRequestGeneration != 0;
        };
        const auto matteKeyFor = [](const nt::Clip& clip) {
            return nt::app::matteMediaKey(nt::doc::generatedMatteAssetId(clip.node.get()));
        };
        QHash<QString, const nt::Clip*> resolvedPrimary;
        QHash<QString, const nt::Clip*> resolvedMatte;
        QHash<QString, const nt::Clip*> currentById;
        QHash<QString, const nt::Clip*> currentPrimary;
        QHash<QString, const nt::Clip*> currentMatte;
        for (const auto& clip : server.clips) {
            const QString primaryKey = nt::app::mediaKey(clip.node.get());
            const auto primaryIt = resolvedPrimary.constFind(primaryKey);
            if (primaryIt == resolvedPrimary.cend() || hasPrimaryState(clip) || !hasPrimaryState(*primaryIt.value())) {
                resolvedPrimary.insert(primaryKey, &clip);
            }
            const QString matteKey = matteKeyFor(clip);
            if (!matteKey.isEmpty()) {
                const auto matteIt = resolvedMatte.constFind(matteKey);
                if (matteIt == resolvedMatte.cend() || hasMatteState(clip) || !hasMatteState(*matteIt.value())) {
                    resolvedMatte.insert(matteKey, &clip);
                }
            }
        }
        for (const auto& clip : model->timeline().clips) {
            currentById.insert(QString::fromStdString(clip.id), &clip);
            if (hasPrimaryState(clip)) {
                currentPrimary.insert(nt::app::mediaKey(clip.node.get()), &clip);
            }
            const QString matteKey = matteKeyFor(clip);
            if (!matteKey.isEmpty() && hasMatteState(clip)) {
                currentMatte.insert(matteKey, &clip);
            }
        }
        for (auto& clip : parsed.timeline->clips) {
            const auto* previous = currentById.value(QString::fromStdString(clip.id), nullptr);
            const QString primaryKey = nt::app::mediaKey(clip.node.get());
            const auto* primarySource = resolvedPrimary.value(primaryKey, nullptr);
            if (!primarySource && previous && nt::app::mediaKey(previous->node.get()) == primaryKey) {
                primarySource = previous;
            }
            if (!primarySource) {
                primarySource = currentPrimary.value(primaryKey, nullptr);
            }
            if (primarySource) {
                // ServerTimeline sets these paths and load states beyond parsed JSON.
                clip.mediaPath = primarySource->mediaPath;
                clip.originalMediaPath = primarySource->originalMediaPath;
                clip.audioPath = primarySource->audioPath;
                clip.media.picture = primarySource->media.picture;
                clip.media.audio = primarySource->media.audio;
                clip.media.original = primarySource->media.original;
                clip.pictureLoadState = primarySource->pictureLoadState;
                clip.audioLoadState = primarySource->audioLoadState;
                clip.pictureLoadError = primarySource->pictureLoadError;
                clip.audioLoadError = primarySource->audioLoadError;
                clip.pictureRequestGeneration = primarySource->pictureRequestGeneration;
                clip.audioRequestGeneration = primarySource->audioRequestGeneration;
            }
            const QString matteKey = matteKeyFor(clip);
            if (!matteKey.isEmpty()) {
                const auto* matteSource = resolvedMatte.value(matteKey, nullptr);
                if (!matteSource && previous && matteKeyFor(*previous) == matteKey) {
                    matteSource = previous;
                }
                if (!matteSource) {
                    matteSource = currentMatte.value(matteKey, nullptr);
                }
                if (matteSource) {
                    clip.generatedMattePath = matteSource->generatedMattePath;
                    clip.media.matte = matteSource->media.matte;
                    clip.matteLoadState = matteSource->matteLoadState;
                    clip.matteLoadError = matteSource->matteLoadError;
                    clip.matteRequestGeneration = matteSource->matteRequestGeneration;
                }
            }
        }
        // The delta from the draft to the adopted document rebases undo, so a
        // server write no longer costs the local history (B54).
        const auto draft = model->documentObject();
        model->adoptExternalTimeline(std::move(*parsed.timeline), [&draft, &raw](const QJsonObject& snapshot) {
            return nt::server::sync::rebaseHistoryDocument(snapshot, draft, raw);
        });
        return true;
    });
    return nt::app::registerEdit(QStringLiteral("acceptExternalUnit"), nt::server::sync::acceptExternalUnit);
}();
} // namespace
