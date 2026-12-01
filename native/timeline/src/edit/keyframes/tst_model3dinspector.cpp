#include "../../tests/TestAssetCacheRoot.h"
#include "ClipInspectorController.h"
#include "Keyframes.h"
#include "Model3dBridge.h"
#include "Model3dCameraMoves.h"
#include "edit/ClipGestureController.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"

#include <QDir>
#include <QFile>
#include <QGuiApplication>
#include <QJSValue>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QThreadPool>
#include <QtTest>

#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <vector>

namespace {

bool approx(double a, double b, double eps = 1e-4) {
    return std::abs(a - b) <= eps;
}

QQuickItem* findItem(QQuickItem* root, const QString& name) {
    if (!root) {
        return nullptr;
    }
    if (root->objectName() == name) {
        return root;
    }
    for (auto* child : root->childItems()) {
        if (auto* found = findItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}

bool sendSignal(QObject* item, const char* signal, const QVariant& value) {
    if (!item) {
        return false;
    }
    if (value.metaType() == QMetaType::fromType<bool>()) {
        return QMetaObject::invokeMethod(item, signal, Q_ARG(bool, value.toBool()));
    }
    if (value.metaType() == QMetaType::fromType<double>()) {
        return QMetaObject::invokeMethod(item, signal, Q_ARG(double, value.toDouble()));
    }
    return QMetaObject::invokeMethod(item, signal, Q_ARG(QString, value.toString()));
}

void appendU32LE(std::vector<std::uint8_t>& dst, std::uint32_t v) {
    dst.push_back(static_cast<std::uint8_t>(v & 0xffu));
    dst.push_back(static_cast<std::uint8_t>((v >> 8u) & 0xffu));
    dst.push_back(static_cast<std::uint8_t>((v >> 16u) & 0xffu));
    dst.push_back(static_cast<std::uint8_t>((v >> 24u) & 0xffu));
}

template <typename T>
std::size_t appendBytes(std::vector<std::uint8_t>& bin, const std::vector<T>& items) {
    while ((bin.size() & 3u) != 0u) {
        bin.push_back(0u);
    }
    const std::size_t offset = bin.size();
    const std::size_t byteLen = items.size() * sizeof(T);
    bin.resize(offset + byteLen);
    if (byteLen > 0u) {
        std::memcpy(bin.data() + offset, items.data(), byteLen);
    }
    return offset;
}

// Writes a valid synthetic GLB with 1 triangle (bounds centered at (1, 2, 0), radius ~sqrt(2)),
// 2 named glTF cameras ("HeroCam", "WideCam"), and 2 named animations ("Idle", "Walk").
QString writeSyntheticGlb(const QTemporaryDir& dir, const QString& fileName) {
    std::vector<std::uint8_t> bin;
    const std::vector<float> positions = {
        0.0f, 1.0f, 0.0f,
        2.0f, 1.0f, 0.0f,
        1.0f, 3.0f, 0.0f,
    };
    const std::vector<std::uint16_t> indices = {0u, 1u, 2u};
    const std::vector<float> animTimes = {0.0f, 1.0f};
    const std::vector<float> animTranslations = {
        0.0f, 0.0f, 0.0f,
        0.0f, 1.0f, 0.0f,
    };

    const std::size_t posOffset = appendBytes(bin, positions);
    const std::size_t idxOffset = appendBytes(bin, indices);
    const std::size_t timeOffset = appendBytes(bin, animTimes);
    const std::size_t transOffset = appendBytes(bin, animTranslations);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0, 1, 2}}}}},
        {"nodes",
         QJsonArray{
             QJsonObject{{"name", "MeshNode"}, {"mesh", 0}},
             QJsonObject{{"name", "HeroCam"}, {"camera", 0}},
             QJsonObject{{"name", "WideCam"}, {"camera", 1}},
         }},
        {"cameras",
         QJsonArray{
             QJsonObject{{"name", "HeroCam"},
                         {"type", "perspective"},
                         {"perspective", QJsonObject{{"yfov", 0.6}, {"znear", 0.1}, {"zfar", 100.0}}}},
             QJsonObject{{"name", "WideCam"},
                         {"type", "perspective"},
                         {"perspective", QJsonObject{{"yfov", 1.1}, {"znear", 0.1}, {"zfar", 100.0}}}},
         }},
        {"meshes",
         QJsonArray{QJsonObject{
             {"name", "Tri"},
             {"primitives", QJsonArray{QJsonObject{{"attributes", QJsonObject{{"POSITION", 0}}}, {"indices", 1}}}}}}},
        {"animations",
         QJsonArray{
             QJsonObject{
                 {"name", "Idle"},
                 {"samplers", QJsonArray{QJsonObject{{"input", 2}, {"output", 3}, {"interpolation", "LINEAR"}}}},
                 {"channels", QJsonArray{QJsonObject{{"sampler", 0}, {"target", QJsonObject{{"node", 0}, {"path", "translation"}}}}}},
             },
             QJsonObject{
                 {"name", "Walk"},
                 {"samplers", QJsonArray{QJsonObject{{"input", 2}, {"output", 3}, {"interpolation", "LINEAR"}}}},
                 {"channels", QJsonArray{QJsonObject{{"sampler", 0}, {"target", QJsonObject{{"node", 0}, {"path", "translation"}}}}}},
             },
         }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<int>(bin.size())}}}},
        {"bufferViews",
         QJsonArray{
             QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<int>(posOffset)}, {"byteLength", static_cast<int>(positions.size() * sizeof(float))}},
             QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<int>(idxOffset)}, {"byteLength", static_cast<int>(indices.size() * sizeof(std::uint16_t))}},
             QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<int>(timeOffset)}, {"byteLength", static_cast<int>(animTimes.size() * sizeof(float))}},
             QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<int>(transOffset)}, {"byteLength", static_cast<int>(animTranslations.size() * sizeof(float))}},
         }},
        {"accessors",
         QJsonArray{
             QJsonObject{{"bufferView", 0},
                         {"componentType", 5126},
                         {"count", 3},
                         {"type", "VEC3"},
                         {"min", QJsonArray{0.0, 1.0, 0.0}},
                         {"max", QJsonArray{2.0, 3.0, 0.0}}},
             QJsonObject{{"bufferView", 1}, {"componentType", 5123}, {"count", 3}, {"type", "SCALAR"}},
             QJsonObject{{"bufferView", 2}, {"componentType", 5126}, {"count", 2}, {"type", "SCALAR"}, {"min", QJsonArray{0.0}}, {"max", QJsonArray{1.0}}},
             QJsonObject{{"bufferView", 3}, {"componentType", 5126}, {"count", 2}, {"type", "VEC3"}},
         }},
    };

    const QByteArray jsonBytes = QJsonDocument(json).toJson(QJsonDocument::Compact);
    const std::size_t jsonPad = (4u - (static_cast<std::size_t>(jsonBytes.size()) % 4u)) % 4u;
    const std::size_t binPad = (4u - (bin.size() % 4u)) % 4u;
    const std::size_t jsonChunkLen = static_cast<std::size_t>(jsonBytes.size()) + jsonPad;
    const std::size_t binChunkLen = bin.size() + binPad;
    const std::size_t total = 12u + 8u + jsonChunkLen + 8u + binChunkLen;

    std::vector<std::uint8_t> glb;
    glb.reserve(total);
    appendU32LE(glb, 0x46546c67u);  // "glTF"
    appendU32LE(glb, 2u);
    appendU32LE(glb, static_cast<std::uint32_t>(total));
    appendU32LE(glb, static_cast<std::uint32_t>(jsonChunkLen));
    appendU32LE(glb, 0x4e4f534au);  // "JSON"
    glb.insert(glb.end(), jsonBytes.begin(), jsonBytes.end());
    glb.insert(glb.end(), jsonPad, 0x20u);
    appendU32LE(glb, static_cast<std::uint32_t>(binChunkLen));
    appendU32LE(glb, 0x004e4942u);  // "BIN\0"
    glb.insert(glb.end(), bin.begin(), bin.end());
    glb.insert(glb.end(), binPad, 0x00u);

    const QString fullPath = dir.filePath(fileName);
    QFile file(fullPath);
    if (!file.open(QIODevice::WriteOnly)) {
        return {};
    }
    file.write(reinterpret_cast<const char*>(glb.data()), static_cast<qint64>(glb.size()));
    file.close();
    return fullPath;
}

nt::Timeline makeModel3dTimeline() {
    auto parsed = nt::parseTimelineJson(R"({
        "name": "Model3D Test",
        "width": 1280,
        "height": 720,
        "fps": 30,
        "durationMs": 5000,
        "tracks": [{"id": "v", "type": "video", "name": "Video"}],
        "clips": [
            {
                "id": "m3d",
                "trackId": "v",
                "mediaType": "model3d",
                "name": "Hero Mesh",
                "startMs": 0,
                "durationMs": 3000,
                "model3dStyle": {
                    "camera": {
                        "mode": "orbit",
                        "azimuthDeg": 45,
                        "elevationDeg": 25,
                        "fovDeg": 35,
                        "zoom": 1
                    },
                    "animation": {"loop": true, "speed": 1},
                    "lighting": "studio",
                    "lightIntensity": 1,
                    "background": {"transparent": true}
                }
            },
            {
                "id": "plain",
                "trackId": "v",
                "mediaType": "image",
                "name": "Still",
                "startMs": 3000,
                "durationMs": 2000
            }
        ]
    })");
    return std::move(*parsed.timeline);
}

struct EditorHarness {
    TimelineModel model;
    PlaybackClock clock;
    TestAssetCacheRoot cache;
    QQmlEngine engine;
    QQuickWindow window;
    std::unique_ptr<QObject> object;
    QString error;

    EditorHarness() {
        model.setTimeline(makeModel3dTimeline());
        clock.setDurationMs(5000);
        cache.install(engine);
        QQmlComponent component(&engine, QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Timeline/qml/TimelineEditor.qml")));
        object.reset(component.createWithInitialProperties({
            {QStringLiteral("timeline"), QVariant::fromValue(&model)},
            {QStringLiteral("clock"), QVariant::fromValue(&clock)},
            {QStringLiteral("width"), 1280},
            {QStringLiteral("height"), 800},
        }));
        error = component.errorString();
        window.resize(1280, 800);
        if (auto* root = qobject_cast<QQuickItem*>(object.get())) {
            root->setParentItem(window.contentItem());
        }
        window.show();  // QT_QPA_PLATFORM=offscreen
    }

    QQuickItem* rootItem() const { return qobject_cast<QQuickItem*>(object.get()); }
    QQuickItem* inspector() const { return findItem(rootItem(), QStringLiteral("timelineInspector")); }
    ClipGestureController* gestures() const { return object ? object->findChild<ClipGestureController*>(QStringLiteral("clipGestures")) : nullptr; }

    const nt::schema::TimelineClip* clip(const QString& id) const { return model.findSchemaClip(id); }

    void patch(const QString& id, const QJsonObject& patchObj) {
        model.applyEdit(QStringLiteral("patchClip"), {{QStringLiteral("clipId"), id}, {QStringLiteral("patch"), patchObj}});
        model.undoStack()->clear();
        QCoreApplication::processEvents();
    }
};

}  // namespace

// Thread affinity: QtTest main thread only.
class TestModel3dInspector : public QObject {
    Q_OBJECT

private slots:
    void init() {
        QTest::failOnWarning(QRegularExpression(QStringLiteral(".*(Binding loop|ReferenceError|TypeError|Cannot assign).*")));
    }

    // ── 1. Model3dCameraMoves pure math & all 10 presets ─────────────────────

    void cameraMovesAllTenPresetsAndOrbitConversion() {
        const auto& specs = nt::keyframes::model3dCameraMoveSpecs();
        QCOMPARE(specs.size(), std::size_t(10));

        const nt::keyframes::Model3dFreeCameraPose start{
            {0.0, 1.6, 5.0},
            {0.0, 1.0, 0.0},
            0.0,
            35.0,
        };

        const QStringList expectedIds = {
            QStringLiteral("pan"),     QStringLiteral("tilt"),      QStringLiteral("orbit"),
            QStringLiteral("pushIn"),  QStringLiteral("truck"),     QStringLiteral("crane"),
            QStringLiteral("pedestal"), QStringLiteral("zoom"),     QStringLiteral("dollyZoom"),
            QStringLiteral("dutch"),
        };

        for (const QString& moveId : expectedIds) {
            const auto* spec = nt::keyframes::model3dCameraMoveSpec(moveId);
            QVERIFY2(spec != nullptr, qPrintable(moveId));

            const auto curves = nt::keyframes::model3dCameraMoveCurves(moveId, start, 500.0, 2500.0);
            QCOMPARE(curves.size(), static_cast<std::size_t>(spec->properties.size()));
            for (const auto& curve : curves) {
                QVERIFY(spec->properties.contains(curve.property));
                QVERIFY(curve.keyframes.size() >= 2);
                QVERIFY(approx(curve.keyframes.front().atMs, 500.0));
                QVERIFY(approx(curve.keyframes.front().value, 0.0));
                QVERIFY(approx(curve.keyframes.back().atMs, 2500.0));
                if (spec->sampled) {
                    QCOMPARE(curve.keyframes.size(), static_cast<std::size_t>(nt::keyframes::kModel3dCameraMoveSamples + 1));
                } else {
                    QCOMPARE(curve.keyframes.size(), std::size_t(2));
                }
            }
        }

        // Spot-check geometric direction of key moves.
        const auto pushPose = nt::keyframes::model3dCameraMovePoseAt(nt::keyframes::Model3dCameraMoveId::PushIn, start, 1.0, 0.5);
        QVERIFY(approx(pushPose.position[2], 2.5));
        QVERIFY(approx(pushPose.target[2], 0.0));

        const auto dutchPose = nt::keyframes::model3dCameraMovePoseAt(nt::keyframes::Model3dCameraMoveId::Dutch, start, 1.0, 20.0);
        QVERIFY(approx(dutchPose.rollDeg, 20.0));

        const auto zoomPose = nt::keyframes::model3dCameraMovePoseAt(nt::keyframes::Model3dCameraMoveId::Zoom, start, 1.0, 2.0);
        QVERIFY(zoomPose.fovDeg < start.fovDeg);

        const auto dollyZoomPose = nt::keyframes::model3dCameraMovePoseAt(nt::keyframes::Model3dCameraMoveId::DollyZoom, start, 1.0, 0.4);
        QVERIFY(dollyZoomPose.position[2] < start.position[2]);
        QVERIFY(dollyZoomPose.fovDeg > start.fovDeg);

        const auto cranePose = nt::keyframes::model3dCameraMovePoseAt(nt::keyframes::Model3dCameraMoveId::Crane, start, 1.0, 0.25);
        QVERIFY(cranePose.position[1] > start.position[1]);
        QVERIFY(approx(cranePose.target[1], start.target[1]));

        const auto pedestalPose = nt::keyframes::model3dCameraMovePoseAt(nt::keyframes::Model3dCameraMoveId::Pedestal, start, 1.0, 0.25);
        QVERIFY(pedestalPose.position[1] > start.position[1]);
        QVERIFY(approx(pedestalPose.target[1] - start.target[1], pedestalPose.position[1] - start.position[1]));

        // Unknown move or invalid span returns empty.
        QVERIFY(nt::keyframes::model3dCameraMoveCurves(QStringLiteral("unknownMove"), start, 0.0, 1000.0).empty());
        QVERIFY(nt::keyframes::model3dCameraMoveCurves(QStringLiteral("pan"), start, 1000.0, 1000.0).empty());

        // Focal length round-trip.
        const double fov = nt::keyframes::focalLengthMmToFovDeg(50.0);
        QVERIFY(approx(nt::keyframes::fovDegToFocalLengthMm(fov), 50.0, 1e-3));

        // orbitCameraToFree framing check.
        const nt::keyframes::Model3dOrbitCamera orbit{0.0, 0.0, 40.0, 1.0, {0.5, 0.0, 0.0}};
        const nt::keyframes::Model3dOrbitFit fit{{1.0, 2.0, 0.0}, 2.0, 16.0 / 9.0};
        const auto freePose = nt::keyframes::orbitCameraToFree(orbit, fit);
        QVERIFY(approx(freePose.target[0], 1.5));
        QVERIFY(approx(freePose.target[1], 2.0));
        QVERIFY(approx(freePose.target[2], 0.0));
        QVERIFY(approx(freePose.position[0], 1.5));
        QVERIFY(approx(freePose.position[1], 2.0));
        QVERIFY(freePose.position[2] > 2.0);
        QVERIFY(approx(freePose.rollDeg, 0.0));
        QVERIFY(approx(freePose.fovDeg, 40.0));
    }

    // ── 2. KeyframeRules typed free-camera reads & commits ───────────────────

    void keyframeRulesFreeCameraTypedReadAndCommit() {
        TimelineModel model;
        model.setTimeline(makeModel3dTimeline());
        PlaybackClock clock;
        clock.setDurationMs(5000);
        ClipInspectorController controller;
        controller.setTimeline(&model);
        controller.setClock(&clock);
        controller.setClipId(QStringLiteral("m3d"));

        // Default free-camera base values when position/target/rollDeg are omitted.
        QCOMPARE(controller.row(QStringLiteral("cameraPosition"))->values(), (QList<double>{0.0, 1.6, 5.0}));
        QCOMPARE(controller.row(QStringLiteral("cameraTarget"))->values(), (QList<double>{0.0, 1.0, 0.0}));
        QCOMPARE(controller.row(QStringLiteral("cameraRoll"))->values(), (QList<double>{0.0}));

        // Commit unkeyed base edits to position.1, target.2, and rollDeg.
        QVERIFY(controller.write({{"action", "input"}, {"row", "cameraPosition"}, {"input", 1}, {"value", 2.75}}));
        QVERIFY(controller.write({{"action", "input"}, {"row", "cameraTarget"}, {"input", 2}, {"value", -1.25}}));
        QVERIFY(controller.write({{"action", "input"}, {"row", "cameraRoll"}, {"input", 0}, {"value", 12.5}}));

        const auto* clip = model.findSchemaClip(QStringLiteral("m3d"));
        QVERIFY(clip && clip->model3dStyle());
        const auto& cam = clip->model3dStyle()->get().camera;
        QVERIFY(cam.position.has_value());
        QVERIFY(approx((*cam.position)[0], 0.0));
        QVERIFY(approx((*cam.position)[1], 2.75));
        QVERIFY(approx((*cam.position)[2], 5.0));
        QVERIFY(cam.target.has_value());
        QVERIFY(approx((*cam.target)[0], 0.0));
        QVERIFY(approx((*cam.target)[1], 1.0));
        QVERIFY(approx((*cam.target)[2], -1.25));
        QVERIFY(cam.rollDeg.has_value());
        QVERIFY(approx(*cam.rollDeg, 12.5));

        // Keyframe cameraPosition at 0 ms and 1500 ms and check midpoint interpolation.
        clock.seek(0);
        QVERIFY(controller.write({{"action", "stopwatch"}, {"row", "cameraPosition"}}));
        clock.seek(1500);
        QVERIFY(controller.write({{"action", "input"}, {"row", "cameraPosition"}, {"input", 0}, {"value", 4.0}}));
        clock.seek(750);
        QVERIFY(approx(controller.row(QStringLiteral("cameraPosition"))->values()[0], 2.0));

        // Undo restores the unkeyed state cleanly.
        model.undoStack()->undo();
        model.undoStack()->undo();
        QVERIFY(!controller.row(QStringLiteral("cameraPosition"))->keyframed());
    }

    // ── 3. Model3dBridge async GLB metadata, applyCameraMove, setReferencePass ──

    void bridgeAsyncGlbMetadataAndErrorPath() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString glbPath = writeSyntheticGlb(dir, QStringLiteral("hero.glb"));
        QVERIFY(!glbPath.isEmpty());

        TimelineModel model;
        model.setTimeline(makeModel3dTimeline());

        Model3dBridge bridge;
        bridge.setTimeline(&model);
        bridge.setClipId(QStringLiteral("m3d"));
        QCOMPARE(bridge.status(), QStringLiteral("ready"));

        // Register resolved media path on the timeline model -> triggers async load.
        nt::Clip media;
        media.mediaType = nt::MediaType::Model3d;
        media.mediaPath = glbPath.toStdString();
        bridge.setAssetPath(glbPath);

        QTRY_COMPARE_WITH_TIMEOUT(bridge.status(), QStringLiteral("ready"), 5000);
        QCOMPARE(bridge.cameraNames(), (QStringList{QStringLiteral("HeroCam"), QStringLiteral("WideCam")}));
        QCOMPARE(bridge.animationNames(), (QStringList{QStringLiteral("Idle"), QStringLiteral("Walk")}));
        const auto bounds = bridge.bounds();
        const auto center = bounds.value(QStringLiteral("center")).toList();
        QCOMPARE(center.size(), 3);
        QVERIFY(approx(center[0].toDouble(), 1.0, 1e-3));
        QVERIFY(approx(center[1].toDouble(), 2.0, 1e-3));
        QVERIFY(approx(center[2].toDouble(), 0.0, 1e-3));
        QVERIFY(bounds.value(QStringLiteral("radius")).toDouble() > 1.0);

        // orbitToFree uses loaded bounds.
        const auto converted = bridge.orbitToFree({{"azimuthDeg", 0.0}, {"elevationDeg", 0.0}, {"fovDeg", 35.0}, {"zoom", 1.0}}, 16.0 / 9.0);
        const auto freeTarget = converted.value(QStringLiteral("target")).toList();
        QCOMPARE(freeTarget.size(), 3);
        QVERIFY(approx(freeTarget[0].toDouble(), 1.0, 1e-3));
        QVERIFY(approx(freeTarget[1].toDouble(), 2.0, 1e-3));

        // Non-existent path -> status "unavailable" with message.
        bridge.setAssetPath(dir.filePath(QStringLiteral("missing.glb")));
        QTRY_COMPARE_WITH_TIMEOUT(bridge.status(), QStringLiteral("unavailable"), 5000);
        QVERIFY(!bridge.statusMessage().isEmpty());

        QVERIFY(QThreadPool::globalInstance()->waitForDone(5000));
    }

    void bridgeCameraMoveAndReferencePassUndoRedo() {
        TimelineModel model;
        model.setTimeline(makeModel3dTimeline());

        Model3dBridge bridge;
        bridge.setTimeline(&model);
        bridge.setClipId(QStringLiteral("m3d"));

        // All 10 specs exposed to QML.
        QCOMPARE(bridge.cameraMoveSpecs().size(), 10);

        // Refuses camera move while in orbit mode.
        QVERIFY(!bridge.applyCameraMove(QStringLiteral("m3d"), QStringLiteral("pushIn"), 0.3, 0.0, 2000.0));
        QCOMPARE(model.undoStack()->count(), 0);

        // Switch to free mode via patchClip.
        QVERIFY(model.applyEdit(QStringLiteral("patchClip"),
                                {{"clipId", "m3d"},
                                 {"patch", QJsonObject{{"model3dStyle",
                                                        QJsonObject{{"camera",
                                                                     QJsonObject{{"mode", "free"},
                                                                                 {"azimuthDeg", 45},
                                                                                 {"elevationDeg", 25},
                                                                                 {"fovDeg", 35},
                                                                                 {"zoom", 1},
                                                                                 {"position", QJsonArray{0, 1.6, 5}},
                                                                                 {"target", QJsonArray{0, 1, 0}},
                                                                                 {"rollDeg", 0}}},
                                                                    {"animation", QJsonObject{{"loop", true}, {"speed", 1}}},
                                                                    {"lighting", "studio"},
                                                                    {"lightIntensity", 1},
                                                                    {"background", QJsonObject{{"transparent", true}}}}}}}}));
        model.undoStack()->clear();

        const auto beforeMove = model.documentJson();
        QVERIFY(bridge.applyCameraMove(QStringLiteral("m3d"), QStringLiteral("pushIn"), 0.4, 0.0, 2000.0, QStringLiteral("easeInOut")));
        QCOMPARE(model.undoStack()->count(), 1);

        const auto* movedClip = model.findSchemaClip(QStringLiteral("m3d"));
        QVERIFY(movedClip && movedClip->animations && !movedClip->animations->empty());
        const auto& anim = (*movedClip->animations)[0];
        QVERIFY(anim.custom.has_value());
        QCOMPARE(anim.custom->get().curves.size(), std::size_t(3));  // cameraPosX, Y, Z

        const auto afterMove = model.documentJson();
        model.undoStack()->undo();
        QCOMPARE(model.documentJson(), beforeMove);
        model.undoStack()->redo();
        QCOMPARE(model.documentJson(), afterMove);

        // Reference pass: clay -> depth -> beauty (clears) with undo/redo.
        model.undoStack()->clear();
        const auto beforePass = model.documentJson();
        QVERIFY(!bridge.setReferencePass(QStringLiteral("m3d"), QStringLiteral("invalidPass")));
        QVERIFY(bridge.setReferencePass(QStringLiteral("m3d"), QStringLiteral("clay")));
        QCOMPARE(model.undoStack()->count(), 1);
        {
            const auto* c = model.findSchemaClip(QStringLiteral("m3d"));
            QVERIFY(c && c->model3dStyle() && c->model3dStyle()->get().reference);
            QCOMPARE(c->model3dStyle()->get().reference->get().passOr(), QStringLiteral("clay"));
        }
        QVERIFY(bridge.setReferencePass(QStringLiteral("m3d"), QStringLiteral("beauty")));
        QCOMPARE(model.undoStack()->count(), 2);
        {
            const auto* c = model.findSchemaClip(QStringLiteral("m3d"));
            QVERIFY(c && c->model3dStyle() && !c->model3dStyle()->get().reference.has_value());
        }
        model.undoStack()->undo();
        {
            const auto* c = model.findSchemaClip(QStringLiteral("m3d"));
            QVERIFY(c && c->model3dStyle() && c->model3dStyle()->get().reference);
            QCOMPARE(c->model3dStyle()->get().reference->get().passOr(), QStringLiteral("clay"));
        }
        model.undoStack()->undo();
        QCOMPARE(model.documentJson(), beforePass);

        // Shared cameraDragEnabled syncs across two bridges on the same TimelineModel.
        Model3dBridge overlayBridge;
        overlayBridge.setTimeline(&model);
        QSignalSpy dragSpy(&overlayBridge, &Model3dBridge::cameraDragEnabledChanged);
        QVERIFY(!overlayBridge.cameraDragEnabled());
        bridge.setCameraDragEnabled(true);
        QVERIFY(overlayBridge.cameraDragEnabled());
        QCOMPARE(dragSpy.count(), 1);
    }

    // ── 4. QML Inspector, Preview Overlay & Clip Badge Interactions ──────────

    void inspectorSectionEditsAndCameraModeSwitch() {
        EditorHarness e;
        QVERIFY2(e.object != nullptr, qPrintable(e.error));
        QVERIFY(QTest::qWaitForWindowExposed(&e.window));

        auto* section = findItem(e.inspector(), QStringLiteral("inspectorModel3d"));
        QVERIFY2(section != nullptr, "Model3dStyleSection not registered in TimelineInspector");

        // Hidden for image clip, visible for model3d clip.
        e.gestures()->setSelection({QStringLiteral("plain")});
        QCoreApplication::processEvents();
        QVERIFY(!section->isVisible());

        e.gestures()->setSelection({QStringLiteral("m3d")});
        QCoreApplication::processEvents();
        QVERIFY(section->isVisible());
        section->setProperty("open", true);
        QCoreApplication::processEvents();

        // Orbit azimuth commit.
        auto* az = findItem(section, QStringLiteral("model3dOrbitAzimuth"));
        QVERIFY(az && az->isVisible());
        QVERIFY(sendSignal(az, "commit", QStringLiteral("120")));
        QCOMPARE(e.model.undoStack()->count(), 1);
        QVERIFY(approx(e.clip(QStringLiteral("m3d"))->model3dStyle()->get().camera.azimuthDegOr(), 120.0));
        e.model.undoStack()->undo();
        QVERIFY(approx(e.clip(QStringLiteral("m3d"))->model3dStyle()->get().camera.azimuthDegOr(), 45.0));
        e.model.undoStack()->clear();

        // Lighting preset + transparent toggle + reference pass.
        auto* lighting = findItem(section, QStringLiteral("model3dLightingPreset"));
        QVERIFY(lighting);
        QVERIFY(sendSignal(lighting, "change", QStringLiteral("soft")));
        QCOMPARE(e.clip(QStringLiteral("m3d"))->model3dStyle()->get().lightingOr(), QStringLiteral("soft"));
        QCOMPARE(e.model.undoStack()->count(), 1);

        auto* transparent = findItem(section, QStringLiteral("model3dBackgroundTransparent"));
        QVERIFY(transparent);
        QVERIFY(sendSignal(transparent, "change", false));
        QCOMPARE(e.model.undoStack()->count(), 2);
        auto* bgColor = findItem(section, QStringLiteral("model3dBackgroundColor"));
        QVERIFY(bgColor && bgColor->isVisible());

        auto* refPass = findItem(section, QStringLiteral("model3dReferencePass"));
        QVERIFY(refPass);
        QVERIFY(sendSignal(refPass, "change", QStringLiteral("normal")));
        QCOMPARE(e.model.undoStack()->count(), 3);
        QVERIFY(e.clip(QStringLiteral("m3d"))->model3dStyle()->get().reference.has_value());
        QCOMPARE(e.clip(QStringLiteral("m3d"))->model3dStyle()->get().reference->get().passOr(), QStringLiteral("normal"));

        // Switch camera mode orbit -> free preserves framing via Model3dBridge::orbitToFree.
        auto* modeSelect = findItem(section, QStringLiteral("model3dCameraMode"));
        QVERIFY(modeSelect);
        QVERIFY(sendSignal(modeSelect, "change", QStringLiteral("free")));
        QCoreApplication::processEvents();
        const auto& freeCam = e.clip(QStringLiteral("m3d"))->model3dStyle()->get().camera;
        QCOMPARE(freeCam.modeOr(), QStringLiteral("free"));
        QVERIFY(freeCam.position.has_value());
        QVERIFY(freeCam.target.has_value());
        QVERIFY(findItem(section, QStringLiteral("model3dFreePosX"))->isVisible());
        QVERIFY(!az->isVisible());

        // Apply camera move button writes keyframes in one undo step.
        e.model.undoStack()->clear();
        QVERIFY(QMetaObject::invokeMethod(section, "applySelectedMove"));
        QCOMPARE(e.model.undoStack()->count(), 1);
        const auto* keyedClip = e.clip(QStringLiteral("m3d"));
        QVERIFY(keyedClip->animations.has_value() && !keyedClip->animations->empty());
    }

    void previewOverlayAltDragCommitsSingleUndo() {
        EditorHarness e;
        QVERIFY2(e.object != nullptr, qPrintable(e.error));
        QVERIFY(QTest::qWaitForWindowExposed(&e.window));

        e.gestures()->setSelection({QStringLiteral("m3d")});
        QCoreApplication::processEvents();

        // SlotItems loads preview overlays on a 0 ms timer.
        QQuickItem* overlay = nullptr;
        QTRY_VERIFY_WITH_TIMEOUT((overlay = findItem(e.rootItem(), QStringLiteral("model3dCameraOverlay"))) != nullptr, 3000);
        auto* dragArea = findItem(overlay, QStringLiteral("model3dCameraDragArea"));
        QVERIFY(dragArea && dragArea->isVisible());
        QVERIFY(dragArea->width() > 20.0 && dragArea->height() > 20.0);

        const auto beforeDoc = e.model.documentJson();
        const double startAz = e.clip(QStringLiteral("m3d"))->model3dStyle()->get().camera.azimuthDegOr();
        const double startEl = e.clip(QStringLiteral("m3d"))->model3dStyle()->get().camera.elevationDegOr();

        const QPointF center = dragArea->mapToScene(QPointF(dragArea->width() * 0.5, dragArea->height() * 0.5));
        const QPoint p0 = center.toPoint();
        const QPoint p1 = (center + QPointF(40.0, 20.0)).toPoint();
        const QPoint p2 = (center + QPointF(80.0, 35.0)).toPoint();

        // Alt-drag orbit gesture -> preview updates during drag, 1 single undo entry on release.
        QTest::mousePress(&e.window, Qt::LeftButton, Qt::AltModifier, p0);
        QTest::mouseMove(&e.window, p1);
        QCoreApplication::processEvents();
        QCOMPARE(e.model.undoStack()->count(), 0);
        QTest::mouseMove(&e.window, p2);
        QCoreApplication::processEvents();
        QCOMPARE(e.model.undoStack()->count(), 0);
        QTest::mouseRelease(&e.window, Qt::LeftButton, Qt::AltModifier, p2);
        QCoreApplication::processEvents();

        QCOMPARE(e.model.undoStack()->count(), 1);
        const auto& afterCam = e.clip(QStringLiteral("m3d"))->model3dStyle()->get().camera;
        QVERIFY(!approx(afterCam.azimuthDegOr(), startAz, 0.5));
        QVERIFY(!approx(afterCam.elevationDegOr(), startEl, 0.5));

        e.model.undoStack()->undo();
        QCOMPARE(e.model.documentJson(), beforeDoc);
    }

    void clipBodyDisplays3dAndBakeBadge() {
        EditorHarness e;
        QVERIFY2(e.object != nullptr, qPrintable(e.error));
        QVERIFY(QTest::qWaitForWindowExposed(&e.window));

        QQuickItem* icon3d = nullptr;
        QTRY_VERIFY_WITH_TIMEOUT((icon3d = findItem(e.rootItem(), QStringLiteral("clipModel3dIcon-m3d"))) != nullptr, 3000);
        auto* bakeIcon = findItem(e.rootItem(), QStringLiteral("clipModel3dBakeIcon-m3d"));
        QVERIFY(bakeIcon != nullptr);
        QCOMPARE(icon3d->property("name").toString(), QStringLiteral("viewInAr"));
        QCOMPARE(bakeIcon->property("name").toString(), QStringLiteral("autoAwesome"));

        // Non-model3d clip has no 3D badge.
        QVERIFY(findItem(e.rootItem(), QStringLiteral("clipModel3dIcon-plain")) == nullptr);

        // Setting model3dStyle.bake.assetId switches the badge icon to checkCircle.
        QJsonObject style{
            {"camera", QJsonObject{{"mode", "orbit"}, {"azimuthDeg", 45}, {"elevationDeg", 25}, {"fovDeg", 35}, {"zoom", 1}}},
            {"animation", QJsonObject{{"loop", true}, {"speed", 1}}},
            {"lighting", "studio"},
            {"lightIntensity", 1},
            {"background", QJsonObject{{"transparent", true}}},
            {"bake", QJsonObject{{"assetId", "baked-asset-1"}, {"dependencyHash", "hash-1"}}},
        };
        e.patch(QStringLiteral("m3d"), {{"model3dStyle", style}});
        QTRY_COMPARE(bakeIcon->property("name").toString(), QStringLiteral("checkCircle"));
    }

    void effectControlsUpdatesRowsOnCameraModeSwitch() {
        EditorHarness e;
        QVERIFY2(e.object != nullptr, qPrintable(e.error));
        QVERIFY(QTest::qWaitForWindowExposed(&e.window));

        e.gestures()->setSelection({QStringLiteral("m3d")});
        QCoreApplication::processEvents();

        QQmlComponent ecComp(&e.engine, QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Timeline/qml/effectcontrols/EffectControlsPanel.qml")));
        std::unique_ptr<QObject> ecObj(ecComp.create());
        QVERIFY2(ecObj != nullptr, qPrintable(ecComp.errorString()));
        auto* ecItem = qobject_cast<QQuickItem*>(ecObj.get());
        QVERIFY(ecItem != nullptr);
        ecItem->setParentItem(e.rootItem());
        ecItem->setSize(QSizeF(800, 500));
        ecItem->setProperty("editor", QVariant::fromValue(e.rootItem()));
        ecItem->setProperty("gestures", QVariant::fromValue(e.gestures()));
        QCoreApplication::processEvents();

        QTRY_VERIFY_WITH_TIMEOUT(findItem(ecItem, QStringLiteral("effectControlsRow_cameraOrbit")) != nullptr, 3000);
        QVERIFY(findItem(ecItem, QStringLiteral("effectControlsRow_cameraPosition")) == nullptr);

        // Switch camera mode orbit -> free: Effect Controls immediately swaps to free-camera rows.
        QJsonObject freeStyle{
            {"camera", QJsonObject{{"mode", "free"}, {"azimuthDeg", 45}, {"elevationDeg", 25}, {"fovDeg", 35}, {"zoom", 1}, {"position", QJsonArray{0, 1.6, 5}}, {"target", QJsonArray{0, 1, 0}}, {"rollDeg", 0}}},
            {"animation", QJsonObject{{"loop", true}, {"speed", 1}}},
            {"lighting", "studio"},
            {"lightIntensity", 1},
            {"background", QJsonObject{{"transparent", true}}},
        };
        e.patch(QStringLiteral("m3d"), {{"model3dStyle", freeStyle}});
        QTRY_VERIFY_WITH_TIMEOUT(findItem(ecItem, QStringLiteral("effectControlsRow_cameraPosition")) != nullptr, 3000);
        QVERIFY(findItem(ecItem, QStringLiteral("effectControlsRow_cameraTarget")) != nullptr);
        QVERIFY(findItem(ecItem, QStringLiteral("effectControlsRow_cameraRoll")) != nullptr);
        QVERIFY(findItem(ecItem, QStringLiteral("effectControlsRow_cameraOrbit")) == nullptr);

        // Switch camera mode free -> scene: camera group disappears.
        QJsonObject sceneStyle = freeStyle;
        auto sceneCam = sceneStyle.value(QStringLiteral("camera")).toObject();
        sceneCam.insert(QStringLiteral("mode"), QStringLiteral("scene"));
        sceneStyle.insert(QStringLiteral("camera"), sceneCam);
        e.patch(QStringLiteral("m3d"), {{"model3dStyle", sceneStyle}});
        QTRY_VERIFY_WITH_TIMEOUT(findItem(ecItem, QStringLiteral("effectControlsGroup_camera")) == nullptr, 3000);
    }
};

int main(int argc, char** argv) {
    QGuiApplication app(argc, argv);
    TestModel3dInspector tests;
    return QTest::qExec(&tests, argc, argv);
}

#include "tst_model3dinspector.moc"
