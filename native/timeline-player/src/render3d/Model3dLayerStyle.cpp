#include "render3d/Model3dLayerStyle.h"

#include <QColor>
#include <QRegularExpression>

#include <algorithm>
#include <cmath>
#include <variant>

namespace nt::render3d {

namespace {

bool isFinitePositive(double v) noexcept {
    return std::isfinite(v) && v > 0.0;
}

float clamp01f(double v) noexcept {
    return static_cast<float>(std::clamp(v, 0.0, 1.0));
}

}  // namespace

bool parseModel3dBackgroundColor(const QString& cssColor, std::array<float, 3>& out) noexcept {
    const QString trimmed = cssColor.trimmed();
    if (trimmed.isEmpty()) {
        return false;
    }

    const QColor qcolor = QColor::fromString(trimmed);
    if (qcolor.isValid()) {
        out = {
            clamp01f(qcolor.redF()),
            clamp01f(qcolor.greenF()),
            clamp01f(qcolor.blueF()),
        };
        return true;
    }

    // Fallback for CSS rgb(r, g, b) / rgba(r, g, b, a) notation.
    static const QRegularExpression rgbRe(
        QStringLiteral("^rgba?\\s*\\(\\s*([0-9.]+)\\s*,\\s*([0-9.]+)\\s*,\\s*([0-9.]+)(?:\\s*,\\s*[0-9.]+)?\\s*\\)$"),
        QRegularExpression::CaseInsensitiveOption);
    const QRegularExpressionMatch m = rgbRe.match(trimmed);
    if (m.hasMatch()) {
        bool okR = false;
        bool okG = false;
        bool okB = false;
        const double r = m.captured(1).toDouble(&okR);
        const double g = m.captured(2).toDouble(&okG);
        const double b = m.captured(3).toDouble(&okB);
        if (okR && okG && okB) {
            out = {
                clamp01f(r / 255.0),
                clamp01f(g / 255.0),
                clamp01f(b / 255.0),
            };
            return true;
        }
    }
    return false;
}

Model3dLayerStyle resolveModel3dLayerStyle(const schema::ClipModel3DStyle& style,
                                           const scene::AnimationSample& sample,
                                           const std::string& mediaPath,
                                           const std::string& assetId) {
    Model3dLayerStyle out;
    out.camera = resolveModel3dCamera(style.camera, sample);

    if (style.animation.clipName.has_value()) {
        out.animationClipName = style.animation.clipName->toStdString();
    }
    out.animationLoop = style.animation.has(schema::ClipModel3DAnimation::Field::Loop)
                            ? style.animation.loop
                            : true;
    const double speed = style.animation.has(schema::ClipModel3DAnimation::Field::Speed)
                             ? style.animation.speed
                             : 1.0;
    out.animationSpeed = static_cast<float>(isFinitePositive(speed) ? speed : 1.0);

    out.lighting = style.has(schema::ClipModel3DStyle::Field::Lighting)
                       ? style.lighting
                       : schema::ClipModel3DStyleLighting::Studio;
    const double intensity = style.has(schema::ClipModel3DStyle::Field::LightIntensity)
                                 ? style.lightIntensity
                                 : 1.0;
    out.lightIntensity = static_cast<float>(std::isfinite(intensity) ? std::max(0.0, intensity) : 1.0);

    if (std::holds_alternative<schema::ClipModel3DStyleBackgroundFalse>(style.background)) {
        const auto& solid = std::get<schema::ClipModel3DStyleBackgroundFalse>(style.background);
        out.backgroundTransparent = false;
        std::array<float, 3> parsed{1.0f, 1.0f, 1.0f};
        if (parseModel3dBackgroundColor(solid.color, parsed)) {
            out.backgroundColor = parsed;
        } else {
            out.backgroundColor = {1.0f, 1.0f, 1.0f};
        }
    } else {
        out.backgroundTransparent = true;
        out.backgroundColor = {0.0f, 0.0f, 0.0f};
    }

    out.pass = Model3dRenderPass::Beauty;
    if (style.reference.has_value()) {
        const auto& ref = style.reference->get();
        if (ref.has(schema::ClipModel3DStyleReference::Field::Pass)) {
            switch (ref.pass) {
            case schema::ClipModel3DStyleReferencePass::Clay:
                out.pass = Model3dRenderPass::Clay;
                break;
            case schema::ClipModel3DStyleReferencePass::Depth:
                out.pass = Model3dRenderPass::Depth;
                break;
            case schema::ClipModel3DStyleReferencePass::Normal:
                out.pass = Model3dRenderPass::Normal;
                break;
            }
        }
    }

    out.mediaPath = mediaPath;
    out.assetId = assetId;
    return out;
}

void decorateModel3dLayer(ActiveLayer& layer, const Clip& clip, double /*timeMs*/) {
    if (layer.kind != "model3d") {
        return;
    }
    const auto& styleOpt = clip.node.get().model3dStyle();
    if (!styleOpt.has_value()) {
        return;
    }
    const std::string assetId = layer.assetId.value_or(std::string{});
    auto resolved = resolveModel3dLayerStyle(styleOpt->get(), layer.animationSample, layer.mediaPath, assetId);
    // Shared immutable payload: copied across ActiveLayer snapshots and FramePlan values without cloning.
    layer.model3d = std::make_shared<const Model3dLayerStyle>(std::move(resolved));
}

std::shared_ptr<const Model3dLayerStyle> model3dLayerStyle(const ActiveLayer& layer) {
    if (layer.kind != "model3d" || !layer.model3d) {
        return nullptr;
    }
    return std::static_pointer_cast<const Model3dLayerStyle>(layer.model3d);
}

}  // namespace nt::render3d
