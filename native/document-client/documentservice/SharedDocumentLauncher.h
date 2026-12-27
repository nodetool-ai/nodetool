#pragma once

#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QTemporaryDir>
#include <QTimer>
#include <functional>
#include <memory>

namespace nt::documentservice {

// Both a joining process and the original owner print one endpoint line.
// Detach so closing the first window cannot terminate another editor's owner.
inline void launchSharedDocument(const QString& binary, const QString& input, const QString& state,
                                 const QString& kind, QObject* context,
                                 std::function<void(quint16, QString)> ready) {
    auto dir = std::make_shared<QTemporaryDir>();
    if (!dir->isValid() || !QFileInfo(binary).isAbsolute() || input.isEmpty() || state.isEmpty() ||
        (kind != u"timeline" && kind != u"storyboard" && kind != u"script")) {
        ready(0, {});
        return;
    }
    const auto response = dir->filePath(QStringLiteral("endpoint"));
    QProcess launcher;
    QStringList args{QStringLiteral("--shared"), QStringLiteral("--state"), QFileInfo(state).absoluteFilePath()};
    if (kind != u"timeline") { args << QStringLiteral("--") + kind; }
    args << QFileInfo(input).absoluteFilePath();
    launcher.setProgram(binary);
    launcher.setArguments(args);
    launcher.setStandardOutputFile(response);
    launcher.setStandardErrorFile(QProcess::nullDevice());
    if (!launcher.startDetached()) {
        ready(0, {});
        return;
    }
    auto* timer = new QTimer(context);
    QObject::connect(timer, &QTimer::timeout, timer,
        [timer, dir, response, kind, ready = std::move(ready), remaining = 400]() mutable {
            QFile file(response);
            const auto line = file.open(QIODevice::ReadOnly) ? file.read(4096) : QByteArray{};
            if (!line.endsWith('\n') && --remaining > 0) { return; }
            timer->stop();
            timer->deleteLater();
            const auto ep = QJsonDocument::fromJson(line).object();
            const int port = ep.value(u"port").toInt();
            const auto token = ep.value(u"token").toString();
            if (ep.value(u"service").toString() != u"nodetool-document-service" ||
                ep.value(u"protocolVersion").toInt() != 2 || ep.value(u"kind").toString() != kind ||
                !ep.value(u"persistent").toBool() || token.isEmpty() || port < 1 || port > 65535) {
                ready(0, {});
                return;
            }
            ready(static_cast<quint16>(port), token);
        });
    timer->start(25);
}

} // namespace nt::documentservice
