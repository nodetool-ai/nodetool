#include "assets/AssetImport.h"
#include "assets/AssetDuration.h"
#include "assets/AssetDrop.h"
#include "server/SessionRpc.h"
#include <QJsonArray>
#include <QCoreApplication>
#include <QJsonDocument>
#include <cstdio>

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    if (argc != 3 && argc != 4) { return 2; }
    const QUrl url(QString::fromLocal8Bit(argv[1]));
    if (!url.isValid() || url.port() == 7777 || url.host().isEmpty()) { return 2; }
    nt::server::SessionRpcClient client(url);
    client.setExpectedInstance(qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE"));
    if (argc == 4) {
        const auto fields = QJsonDocument::fromJson(QByteArray(argv[3])).object();
        const auto uploaded = client.upload(fields, QString::fromLocal8Bit(argv[2]), fields.value("content_type").toString());
        if (!uploaded.ok()) { std::fprintf(stderr, "%s\n", qPrintable(uploaded.describe())); return 1; }
        std::printf("%s\n", QJsonDocument(uploaded.data.toObject()).toJson(QJsonDocument::Compact).constData());
        return 0;
    }
    const auto assets = nt::assets::serverAssets(url, {}, qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE"));
    if (!assets) { std::fprintf(stderr, "Could not create server asset session.\n"); return 1; }
    const auto result = nt::assets::importFile(*assets, QString::fromLocal8Bit(argv[2]));
    auto unknownDuration = result.asset;
    unknownDuration.remove("duration");
    const auto resolved = nt::assets::withProbedVideoDuration(client, unknownDuration);
    const auto empty = std::make_shared<const nt::schema::Document>(
        nt::schema::Document::fromJson({{"tracks", QJsonArray{}}, {"clips", QJsonArray{}}}));
    const auto drop = nt::assets::dropAssetEdit(empty, {{"asset", resolved}, {"startMs", 1000}, {"mode", "insert"}});
    const auto dropped = (drop.root ? drop.root : empty)->toJson();
    const QJsonObject report{{"ok", result.ok()}, {"asset", result.asset}, {"error", result.error},
        {"proxyError", result.proxyError}, {"proxyAvailable", result.proxyAvailable},
        {"probedAsset", resolved}, {"probedDrop", dropped}};
    std::printf("%s\n", QJsonDocument(report).toJson(QJsonDocument::Compact).constData());
}
