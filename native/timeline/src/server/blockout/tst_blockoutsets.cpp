// Blockout set clip and model placement (web model3dSet.test.ts and
// addModelToSet.test.ts).

#include "server/blockout/BlockoutSetClip.h"

#include <QJsonArray>
#include <QtTest>

#include <cmath>

class BlockoutSetsTest : public QObject {
    Q_OBJECT
private slots:
    void clipFilmsTheSetWithAFreeCamera() {
        const QJsonObject asset{{"id", "set1"}, {"name", "Blockout set.glb"}, {"content_type", "model/gltf-binary"}};
        const auto clip = nt::server::blockoutSetClip(asset, "v1", 2000, "Blockout set");
        QCOMPARE(clip.value("mediaType").toString(), QStringLiteral("model3d"));
        QCOMPARE(clip.value("currentAssetId").toString(), QStringLiteral("set1"));
        QCOMPARE(clip.value("trackId").toString(), QStringLiteral("v1"));
        QCOMPARE(clip.value("startMs").toDouble(), 2000.0);
        QCOMPARE(clip.value("name").toString(), QStringLiteral("Blockout set"));
        const auto style = clip.value("model3dStyle").toObject();
        const auto camera = style.value("camera").toObject();
        QCOMPARE(camera.value("mode").toString(), QStringLiteral("free"));
        QCOMPARE(camera.value("position").toArray(), (QJsonArray{0.0, 1.6, 5.0}));
        QCOMPARE(camera.value("target").toArray(), (QJsonArray{0.0, 1.0, 0.0}));
        QCOMPARE(camera.value("rollDeg").toDouble(), 0.0);
        // A 35 mm lens on the 24 mm sensor the web uses.
        const double fov = 2.0 * std::atan(12.0 / 35.0) * 180.0 / M_PI;
        QVERIFY(std::abs(camera.value("fovDeg").toDouble() - fov) < 1e-9);
        QCOMPARE(style.value("lighting").toString(), QStringLiteral("studio"));
        QCOMPARE(style.value("background").toObject(),
                 (QJsonObject{{"transparent", false}, {"color", "#7d828a"}}));
    }

    void clipWithoutANameDropsTheExtension() {
        const QJsonObject asset{{"id", "s"}, {"name", "Street.GLB"}, {"content_type", "model/gltf-binary"}};
        QCOMPARE(nt::server::blockoutSetClip(asset, "v1", 0, {}).value("name").toString(), QStringLiteral("Street"));
    }

    void aModelStandsUnderTheCameraTarget() {
        QCOMPARE(nt::server::groundPointUnder({1.5, 2.0, -3.0}), (QList<double>{1.5, 0.0, -3.0}));
        QCOMPARE(nt::server::groundPointUnder({}), (QList<double>{0.0, 0.0, 0.0}));
    }
};

QTEST_GUILESS_MAIN(BlockoutSetsTest)
#include "tst_blockoutsets.moc"
