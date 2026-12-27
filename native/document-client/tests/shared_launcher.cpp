#include <QJsonArray>
#include "../documentservice/SharedDocumentLauncher.h"
#include <QCoreApplication>
#include <QTemporaryDir>
#include <QTcpSocket>
#include <iostream>

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    const bool joinNode = argc == 5;
    if (!joinNode && argc != 2) { return 2; }
    QTemporaryDir dir;
    if (!dir.isValid()) { return 3; }
    if (!joinNode) { qputenv("HOME", dir.path().toUtf8()); }
    const auto file = joinNode ? app.arguments().at(2) : dir.filePath(QStringLiteral("doc.json"));
    QFile seed(file);
    if (!joinNode && (!seed.open(QIODevice::WriteOnly) || seed.write(R"({"id":"test","tracks":[],"clips":[]})") < 0)) { return 4; }
    seed.close();
    const auto binary = QFileInfo(app.arguments().at(1)).absoluteFilePath();
    const auto checkpoint = joinNode ? app.arguments().at(3) : dir.filePath(QStringLiteral("checkpoint"));
    QTcpSocket socket;
    QTimer::singleShot(15000, &app, [&] { app.exit(5); });
    QTimer::singleShot(0, &app, [&] {
        nt::documentservice::launchSharedDocument(binary, file, checkpoint, QStringLiteral("timeline"), &app,
            [&](quint16 port, const QString& token) {
                if (!port) { app.exit(6); return; }
                socket.connectToHost(QStringLiteral("127.0.0.1"), port);
                if (!socket.waitForConnected(2000)) { app.exit(7); return; }
                socket.write(QJsonDocument(QJsonObject{{"op", "open"}, {"token", token}}).toJson(QJsonDocument::Compact) + '\n');
                while (!socket.canReadLine()) {
                    if (!socket.waitForReadyRead(2000)) { app.exit(8); return; }
                }
                const auto snapshot = QJsonDocument::fromJson(socket.readLine()).object();
                if (snapshot.value(u"type").toString() != u"snapshot") { app.exit(8); return; }
                if (joinNode) {
                    const auto doc = snapshot.value(u"document").toObject();
                    const auto markers = doc.value(u"markers").toArray();
                    const bool matches = port == app.arguments().at(4).toUShort() &&
                        snapshot.value(u"revision").toInt() == 2 && doc.value(u"clips").toArray().size() == 2 &&
                        markers.size() == 1 && markers.first().toObject().value(u"id").toString() == u"m";
                    app.exit(matches ? 0 : 10);
                    return;
                }
                nt::documentservice::launchSharedDocument(binary, file, checkpoint, QStringLiteral("timeline"), &app,
                    [&, port, token](quint16 second, const QString& key) {
                        if (port != second || key != token) { app.exit(9); return; }
                        socket.disconnectFromHost();
                        std::cout << "PASS Qt desktop launcher joined one authenticated C++ session\n";
                        QTimer::singleShot(3500, &app, [&] { app.quit(); });
                    });
            });
    });
    return app.exec();
}
