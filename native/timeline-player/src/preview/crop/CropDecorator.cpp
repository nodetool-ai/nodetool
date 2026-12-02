#include "preview/ClipFieldJson.h"
#include "Reframe.h"
#include "preview/ScenePlaybackHooks.h"
#include "preview/layers/SceneHooks.h"
#include <QJsonArray>

namespace nt::reframe {
namespace {
void decorateCrop(ActiveLayer& layer, const Clip& clip, const SceneDecorationContext& context) {
    if (layer.sourceWidth <= 0 || layer.sourceHeight <= 0) {
        return;
    }
    auto crop = nt::reframe::cropAt(clip, context.timeMs);
    const auto& node = clip.node.get();
    if (nt::preview::fieldPresent(node.reframe(), node.extras, u"reframe")) {
        QJsonObject reframeTrack;
        const auto trackId = nt::preview::reframeTrackId(node);
        if (!trackId.isEmpty()) {
            reframeTrack = nt::preview::mediaTrackJson(context.timeline.document(), trackId);  // json-boundary: resolveReframeCrop takes a JSON track
        }
        const auto activeReframe = nt::reframe::renderableReframe(nt::preview::reframeView(node), reframeTrack);  // json-boundary: renderableReframe takes a JSON clip
        if (activeReframe.isObject()) {
            const auto reframe = activeReframe.toObject();
            const auto resolved = nt::reframe::resolveReframeCrop(reframe,
                nt::clipSourceMsAt(clip, context.sequenceTimeMs),
                {{"width", reframe.value("sourceWidth").toDouble(layer.sourceWidth)},
                 {"height", reframe.value("sourceHeight").toDouble(layer.sourceHeight)}},
                {{"width", context.timeline.width}, {"height", context.timeline.height}}, reframeTrack);
            if (resolved.isObject()) {
                crop = resolved.toObject();
            }
        }
    }
    const auto rect = nt::reframe::cropRectPx(crop, layer.sourceWidth, layer.sourceHeight);
    layer.sourceRect = {static_cast<float>(rect["x"].toDouble() / layer.sourceWidth),
                        static_cast<float>(rect["y"].toDouble() / layer.sourceHeight),
                        static_cast<float>(rect["width"].toDouble() / layer.sourceWidth),
                        static_cast<float>(rect["height"].toDouble() / layer.sourceHeight)};
}
}

SceneHookToken registerCropDecorator() { return registerContextLayerDecorator(decorateCrop, LayerDecorationOrder::Geometry); }

bool hasCropDecorator() { return hasContextLayerDecorator(decorateCrop); }
}
