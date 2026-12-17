#include "server/blockout/BlockoutSetClip.h"

#include "assets/AssetClip.h"
#include "edit/keyframes/Model3dCameraMoves.h"

#include <QJsonArray>
#include <QRegularExpression>

namespace nt::server {
namespace {

QJsonArray vec3(const nt::keyframes::Model3dVec3& v) { return {v[0], v[1], v[2]}; }

}  // namespace

QJsonObject blockoutSetClip(const QJsonObject& asset, const QString& trackId, double startMs, const QString& name) {
    auto clip = nt::assets::assetToClip(asset, trackId, startMs).value_or(QJsonObject{});
    if (clip.isEmpty()) return clip;
    // The clip names the set, not its file: "Blockout set", not "….glb".
    static const QRegularExpression extension(QStringLiteral("\\.(glb|gltf)$"), QRegularExpression::CaseInsensitiveOption);
    clip.insert(QStringLiteral("name"), name.isEmpty() ? clip.value(u"name").toString().remove(extension) : name);
    auto style = clip.value(u"model3dStyle").toObject();
    // The free camera is merged over the default orbit camera, as the web's
    // model3dStyleWithPatch merges a camera patch.
    auto camera = style.value(u"camera").toObject();
    camera.insert(QStringLiteral("mode"), QStringLiteral("free"));
    camera.insert(QStringLiteral("position"), vec3(nt::keyframes::kDefaultFreeCameraPosition));
    camera.insert(QStringLiteral("target"), vec3(nt::keyframes::kDefaultFreeCameraTarget));
    camera.insert(QStringLiteral("rollDeg"), 0);
    camera.insert(QStringLiteral("fovDeg"), nt::keyframes::focalLengthMmToFovDeg(kBlockoutSetLensMm));
    style.insert(QStringLiteral("camera"), camera);
    style.insert(QStringLiteral("background"),
                 QJsonObject{{"transparent", false}, {"color", QString::fromLatin1(kBlockoutSetBackground)}});
    clip.insert(QStringLiteral("model3dStyle"), style);
    return clip;
}

QList<double> groundPointUnder(const QList<double>& cameraTarget) {
    if (cameraTarget.size() != 3) return {0.0, 0.0, 0.0};
    return {cameraTarget[0], 0.0, cameraTarget[2]};
}

}  // namespace nt::server
