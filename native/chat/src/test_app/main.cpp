// A chat test app with an in-process scripted backend: no server, no
// network. --self-test runs one turn offscreen and prints the state.
#include "appearance/AppearanceSettings.h"
#include "backend/ScriptedChatBackend.h"
#include "runtime/ChatSession.h"
#include <QCommandLineParser>
#include <QFile>
#include <QGuiApplication>
#include <QJsonDocument>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QTimer>
#include <QtQml/QQmlExtensionPlugin>
#include <cstring>
Q_IMPORT_QML_PLUGIN(NodeTool_ChatPlugin)

int main(int argc, char *argv[]) {
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--self-test") == 0) {
      qputenv("QT_QPA_PLATFORM", "offscreen");
      qputenv("QT_QUICK_BACKEND", "software");
    }
  }
  QGuiApplication app(argc, argv);
  QCoreApplication::setApplicationName(QStringLiteral("nodetool-chat-test"));
  QCommandLineParser parser;
  parser.setApplicationDescription(
      QStringLiteral("Native chat against a local scripted backend"));
  parser.addHelpOption();
  parser.addOption({QStringLiteral("script"),
                    QStringLiteral("JSON file with the scripted replies"),
                    QStringLiteral("file")});
  parser.addOption({QStringLiteral("tick"),
                    QStringLiteral("Milliseconds between streamed tokens"),
                    QStringLiteral("ms"), QStringLiteral("30")});
  parser.addOption({QStringLiteral("self-test"),
                    QStringLiteral("Send one prompt offscreen, print the "
                                   "state and exit")});
  parser.process(app);

  nt::chat::ScriptedChatBackend backend;
  if (parser.isSet(QStringLiteral("script"))) {
    QFile file(parser.value(QStringLiteral("script")));
    if (!file.open(QIODevice::ReadOnly) || file.size() > qint64{4} * 1024 * 1024) {
      qCritical("Cannot read the script file");
      return 2;
    }
    if (const auto error = backend.loadScript(file.readAll());
        !error.isEmpty()) {
      qCritical("Invalid script: %s", qPrintable(error));
      return 2;
    }
  }
  backend.setTickInterval(parser.value(QStringLiteral("tick")).toInt());

  // The backend is declared first so it outlives the session.
  nt::chat::ChatSession session;
  session.setProvider(QStringLiteral("local"));
  session.setModel(QStringLiteral("scripted"));
  session.connectToBackend(&backend);

  nt::chat::AppearanceSettings appearance;
  QQmlApplicationEngine engine;
  engine.rootContext()->setContextProperty(QStringLiteral("chatAppearance"),
                                           &appearance);
  engine.rootContext()->setContextProperty(QStringLiteral("chatSession"),
                                           &session);
  QObject::connect(
      &engine, &QQmlApplicationEngine::objectCreationFailed, &app,
      [] { QCoreApplication::exit(1); }, Qt::QueuedConnection);
  engine.loadFromModule("NodeTool.Chat", "Main");

  if (parser.isSet(QStringLiteral("self-test"))) {
    bool sent = false;
    QObject::connect(&session, &nt::chat::ChatSession::stateChanged, &app,
                     [&] {
                       if (!sent && !session.selectedThreadId().isEmpty() &&
                           !session.historyLoading()) {
                         sent = true;
                         QTimer::singleShot(0, &app, [&] {
                           session.setDraft(QStringLiteral("Hello"));
                           session.send();
                         });
                       } else if (sent && session.turnStatus() == "idle" &&
                                  session.messages()->rowCount() >= 2) {
                         QFile output;
                         if (output.open(stdout, QIODevice::WriteOnly)) {
                           output.write(
                               QJsonDocument(session.dumpState()).toJson());
                         }
                         app.exit(0);
                       }
                     });
    QTimer::singleShot(10000, &app, [&] { app.exit(1); });
  }
  return app.exec();
}
