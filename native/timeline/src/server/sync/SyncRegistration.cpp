#include "DocumentApplier.h"
#include "TimelineMerge.h"
#include "app/EditRegistry.h"
#include "model/DocumentEdit.h"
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
        QHash<QString, const nt::Clip*> resolved;
        QHash<QString, const nt::Clip*> current;
        for (const auto& clip : server.clips) {
            resolved.insert(nt::app::mediaKey(clip.node.get()), &clip);
        }
        for (const auto& clip : model->timeline().clips) {
            current.insert(QString::fromStdString(clip.id), &clip);
        }
        for (auto& clip : parsed.timeline->clips) {
            const auto* source = resolved.value(nt::app::mediaKey(clip.node.get()), nullptr);
            if (!source) {
                const auto* previous = current.value(QString::fromStdString(clip.id), nullptr);
                if (previous && nt::app::mediaKey(previous->node.get()) == nt::app::mediaKey(clip.node.get())) {
                    source = previous;
                }
            }
            if (source) {
                // ServerTimeline sets these paths and load states beyond parsed JSON.
                clip.mediaPath = source->mediaPath;
                clip.originalMediaPath = source->originalMediaPath;
                clip.audioPath = source->audioPath;
                clip.generatedMattePath = source->generatedMattePath;
                clip.media = source->media;
                clip.pictureLoadState = source->pictureLoadState;
                clip.audioLoadState = source->audioLoadState;
                clip.matteLoadState = source->matteLoadState;
                clip.pictureLoadError = source->pictureLoadError;
                clip.audioLoadError = source->audioLoadError;
                clip.matteLoadError = source->matteLoadError;
                clip.pictureRequestGeneration = source->pictureRequestGeneration;
                clip.audioRequestGeneration = source->audioRequestGeneration;
                clip.matteRequestGeneration = source->matteRequestGeneration;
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
