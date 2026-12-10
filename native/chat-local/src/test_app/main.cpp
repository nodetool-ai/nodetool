// A chat test app with an in-process backend and no server. --backend
// scripted (the default) plays a script with no network. --backend host runs
// turns through the provider sidecar with keys from the keychain, and keeps
// tool rules in the local database of the app's data folder.
// --backend claude-agent, codex and antigravity run turns through the
// installed claude, codex and agy CLIs.
// --self-test runs one turn offscreen and prints the state.
#include "appearance/AppearanceSettings.h"
#include "backend/AntigravityChatBackend.h"
#include "backend/ClaudeAgentChatBackend.h"
#include "backend/CodexChatBackend.h"
#include "backend/HostProviderChatBackend.h"
#include "backend/ScriptedChatBackend.h"
#include "test_app/TestAppHost.h"
#include "test_app/TestAppSettings.h"
#include <QStandardPaths>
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

int main(int argc, char *argv[]) try {
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--self-test") == 0) {
      qputenv("QT_QPA_PLATFORM", "offscreen");
      qputenv("QT_QUICK_BACKEND", "software");
    }
  }
  QGuiApplication app(argc, argv);
  QCoreApplication::setApplicationName(QStringLiteral("nodetool-chat-test"));
  QCoreApplication::setOrganizationName(nt::chat::testAppOrganization());
  nt::chat::isolateTestAppSettings(
      QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation) +
      QStringLiteral("/nodetool-chat-test"));
  QCommandLineParser parser;
  parser.setApplicationDescription(
      QStringLiteral("Native chat against an in-process backend"));
  parser.addHelpOption();
  parser.addOption({QStringLiteral("script"),
                    QStringLiteral("JSON file with the scripted replies"),
                    QStringLiteral("file")});
  parser.addOption({QStringLiteral("tick"),
                    QStringLiteral("Milliseconds between streamed tokens"),
                    QStringLiteral("ms"), QStringLiteral("30")});
  parser.addOption({QStringLiteral("backend"),
                    QStringLiteral("scripted, host, claude-agent, codex or antigravity"), QStringLiteral("name"),
                    QStringLiteral("scripted")});
  parser.addOption({QStringLiteral("base-url"),
                    QStringLiteral("Provider origin for --backend host, such "
                                   "as openai=http://127.0.0.1:8080. Repeatable."),
                    QStringLiteral("provider=url")});
  parser.addOption({QStringLiteral("sidecar"),
                    QStringLiteral("Provider sidecar script for --backend host"),
                    QStringLiteral("file"),
                    QStringLiteral(NODETOOL_PROVIDER_SIDECAR_SCRIPT)});
  parser.addOption({QStringLiteral("self-test"),
                    QStringLiteral("Send one prompt offscreen, print the "
                                   "state and exit")});
  parser.process(app);

  const auto backendName = parser.value(QStringLiteral("backend"));
  // Shared app-level datastore composed into LocalDocuments and Settings;
  // declared before domain facades and backend so it outlives their calls.
  std::shared_ptr<nodetool::datastore::Datastore> datastore;
  std::unique_ptr<nodetool::documents::local::LocalDocuments> localDocuments;
  std::unique_ptr<nt::chat::ChatBackend> backend;
  if (backendName == QStringLiteral("host")) {
    nodetool::ProviderOptions options;
    options.sidecarScript = parser.value(QStringLiteral("sidecar")).toStdString();
    options.node = qEnvironmentVariable("NODETOOL_NODE").toStdString();
    for (const auto &entry : parser.values(QStringLiteral("base-url"))) {
      const auto split = entry.indexOf('=');
      if (split <= 0) {
        qCritical("--base-url needs provider=url");
        return 2;
      }
      options.baseUrls[entry.left(split).toStdString()] =
          entry.mid(split + 1).toStdString();
    }
    // Keys live in the OS keychain (H:D28). Without one they last for this run.
    auto items = nodetool::secrets::keychainItems();
    if (!items) {
      items = nodetool::secrets::memoryItems();
    }
    auto secrets = nodetool::secrets::local(
        std::move(items), {"OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY"});
    // Tool rules and settings live in the local database of the app's data
    // folder. The first start creates and migrates it.
    auto opened = nt::chat::openTestAppDatastore(
        QStandardPaths::writableLocation(QStandardPaths::AppDataLocation).toStdString(),
        NODETOOL_SERVICE_MODULE_DIR, NODETOOL_READ_MODULE_DIR);
    if (!opened) {
      if (opened.error().code == nodetool::Errc::Busy) {
        qCritical("%s", opened.error().message.c_str());
      } else {
        qCritical("Cannot open the local database: %s", opened.error().message.c_str());
      }
      return 2;
    }
    datastore = std::move(opened).value();
    auto openedDocs = nt::chat::openTestAppDocuments(datastore);
    if (!openedDocs) {
      qCritical("Cannot open local documents: %s", openedDocs.error().message.c_str());
      return 2;
    }
    localDocuments = std::move(openedDocs).value();
    auto settings = nt::chat::openTestAppSettings(*datastore);
    // Threads and messages are rows of the same database.
    auto store = nt::chat::openTestAppChatStore(datastore);
    if (!store) {
      qCritical("Cannot open the stored chats: %s", store.error().message.c_str());
      return 2;
    }
    auto host = std::make_unique<nt::chat::HostProviderChatBackend>(
        std::move(options), std::move(secrets), std::move(settings), std::move(store).value());
    if (!host->openError().isEmpty()) {
      qCritical("Cannot open the provider host: %s", qPrintable(host->openError()));
      return 2;
    }
    backend = std::move(host);
  } else if (backendName == QStringLiteral("claude-agent")) {
    backend = std::make_unique<nt::chat::ClaudeAgentChatBackend>();
  } else if (backendName == QStringLiteral("codex")) {
    backend = std::make_unique<nt::chat::CodexChatBackend>();
  } else if (backendName == QStringLiteral("antigravity")) {
    backend = std::make_unique<nt::chat::AntigravityChatBackend>();
  } else if (backendName == QStringLiteral("scripted")) {
    auto scripted = std::make_unique<nt::chat::ScriptedChatBackend>();
    if (parser.isSet(QStringLiteral("script"))) {
      QFile file(parser.value(QStringLiteral("script")));
      if (!file.open(QIODevice::ReadOnly) || file.size() > qint64{4} * 1024 * 1024) {
        qCritical("Cannot read the script file");
        return 2;
      }
      if (const auto error = scripted->loadScript(file.readAll());
          !error.isEmpty()) {
        qCritical("Invalid script: %s", qPrintable(error));
        return 2;
      }
    }
    scripted->setTickInterval(parser.value(QStringLiteral("tick")).toInt());
    backend = std::move(scripted);
  } else {
    qCritical("--backend is scripted, host, claude-agent, codex or antigravity");
    return 2;
  }

  // The backend is declared first so it outlives the session.
  nt::chat::ChatSession session;
  session.connectToBackend(backend.get());

  const auto settings = nt::chat::testAppSettings();
  session.usePreferences(nt::chat::testAppSettings());
  nt::chat::AppearanceSettings appearance(*settings);
  QQmlApplicationEngine engine;
  engine.setInitialProperties(
      {{QStringLiteral("chatAppearance"), QVariant::fromValue<QObject *>(&appearance)},
       {QStringLiteral("chatSession"), QVariant::fromValue<QObject *>(&session)}});
  QObject::connect(
      &engine, &QQmlApplicationEngine::objectCreationFailed, &app,
      [] { QCoreApplication::exit(1); }, Qt::QueuedConnection);
  engine.loadFromModule("NodeTool.Chat", "Main");

  if (parser.isSet(QStringLiteral("self-test"))) {
    bool sent = false;
    QObject::connect(&session, &nt::chat::ChatSession::stateChanged, &app,
                     [&] {
                       if (!sent && !session.selectedThreadId().isEmpty() &&
                           !session.historyLoading() &&
                           !session.model().isEmpty()) {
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
} catch (const std::exception &error) {
  qCritical("nodetool-chat-test: %s", error.what());
  return 2;
}
