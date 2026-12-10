#include "backend/ScriptedChatBackend.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include <QFile>
#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>
#include <optional>
using namespace nt::chat;
namespace {
QString text(QAbstractItemModel *model, int row) {
  return model->data(model->index(row, 0), MessageModel::TextRole).toString();
}
QString role(QAbstractItemModel *model, int row) {
  return model->data(model->index(row, 0), MessageModel::RoleRole).toString();
}
QList<QVariantMap> parts(QAbstractItemModel *model) {
  QList<QVariantMap> result;
  for (int row = 0; row < model->rowCount(); ++row) {
    auto *list = model->data(model->index(row, 0), MessageModel::PartsRole)
                     .value<QAbstractItemModel *>();
    if (!list) {
      continue;
    }
    const auto roles = list->roleNames();
    const int dataRole = roles.key("modelData");
    for (int i = 0; i < list->rowCount(); ++i) {
      result.append(list->data(list->index(i, 0), dataRole).toMap());
    }
  }
  return result;
}
} // namespace

class LocalBackendTests : public QObject {
  Q_OBJECT
  // Declared before the session so it outlives it.
  std::unique_ptr<ScriptedChatBackend> backend;
  std::unique_ptr<ChatSession> session;
  void say(const QString &prompt) {
    session->setDraft(prompt);
    session->send();
    QCOMPARE(session->turnStatus(), QString("loading"));
  }
  void waitIdle() { QTRY_VERIFY(session->turnStatus() != "loading" &&
                                session->turnStatus() != "streaming"); }
  QStringList listedModels() {
    QStringList ids;
    for (const auto &model : session->modelCatalog()->models()) {
      ids.append(model.toMap()["provider"].toString() + "/" +
                 model.toMap()["id"].toString());
    }
    ids.sort();
    return ids;
  }
  QTemporaryDir settingsDir;
private slots:
  void initTestCase() {
    // The picker stores its choice in QSettings. Keep it out of the user's.
    QVERIFY(settingsDir.isValid());
    QSettings::setPath(QSettings::IniFormat, QSettings::UserScope,
                       settingsDir.path());
  }
  void init() {
    QSettings(QSettings::IniFormat, QSettings::UserScope, "NodeTool",
              "ModelPicker").clear();
    backend = std::make_unique<ScriptedChatBackend>();
    QFile file(QStringLiteral(CHAT_FIXTURE_DIR "/local-backend-script.json"));
    QVERIFY(file.open(QIODevice::ReadOnly));
    QCOMPARE(backend->loadScript(file.readAll()), QString());
    backend->setTickInterval(1);
    session = std::make_unique<ChatSession>();
    session->connectToBackend(backend.get());
    QCOMPARE(session->connectionStatus(), QString("connected"));
    QTRY_COMPARE(session->selectedThreadId(), backend->initialThreadId());
    QTRY_VERIFY(!session->historyLoading());
    // The composer starts on the first usable scripted model.
    QTRY_VERIFY(session->modelCatalog()->loaded());
    QVERIFY(!session->model().isEmpty());
  }
  void cleanup() {
    session.reset();
    backend.reset();
  }
  void scriptWithoutProvidersListsTheDefaultProviders() {
    QCOMPARE(backend->loadScript(R"({"turns": [{"steps": [{"text": "Hi"}]}]})"), QString());
    std::optional<QJsonValue> providers;
    backend->call("models.providers", {}, [&](const QJsonValue &result, const QString &error) {
      QCOMPARE(error, QString());
      providers = result;
    });
    QTRY_VERIFY(providers.has_value());
    QStringList ids;
    for (const auto value : providers.value_or(QJsonValue{}).toArray()) {
      ids.append(value.toObject().value("provider").toString());
    }
    QCOMPARE(ids, QStringList({"scripted", "echo"}));
  }
  void rejectsInvalidScript() {
    QVERIFY(!backend->loadScript("{\"turns\": []}").isEmpty());
    QVERIFY(!backend->loadScript("{\"turns\": [{\"steps\": [{}]}]}").isEmpty());
    QVERIFY(!backend->loadScript("not json").isEmpty());
  }
  void streamsReplyTokenByToken() {
    backend->setTickInterval(40);
    auto *messages = session->messages();
    QStringList seen;
    connect(messages, &QAbstractItemModel::dataChanged, this, [&] {
      if (messages->rowCount() == 2) {
        seen.append(text(messages, 1));
      }
    });
    say("Hello");
    QTRY_COMPARE(session->turnStatus(), QString("streaming"));
    QTRY_COMPARE(session->turnStatus(), QString("idle"));
    QCOMPARE(messages->rowCount(), 2);
    QCOMPARE(role(messages, 0), QString("user"));
    QCOMPARE(text(messages, 0), QString("Hello"));
    QCOMPARE(role(messages, 1), QString("assistant"));
    QCOMPARE(text(messages, 1), QString("First scripted reply, in five tokens."));
    // Every observed text is a prefix of the reply, and some are partial.
    seen.removeDuplicates();
    QVERIFY2(seen.size() >= 3, qPrintable(seen.join('|')));
    for (const auto &value : seen) {
      QVERIFY2(QString("First scripted reply, in five tokens.").startsWith(value),
               qPrintable(value));
    }
  }
  void cancelsMidStream() {
    backend->setTickInterval(20);
    say("Hello");
    QTRY_COMPARE(session->turnStatus(), QString("streaming"));
    session->stop();
    QTRY_COMPARE(session->turnStatus(), QString("idle"));
    auto *messages = session->messages();
    const auto partial = text(messages, messages->rowCount() - 1);
    QVERIFY(!partial.isEmpty());
    QVERIFY(partial != "First scripted reply, in five tokens.");
    QTest::qWait(200);
    QCOMPARE(text(messages, messages->rowCount() - 1), partial);
    const auto stored = backend->history(session->selectedThreadId());
    QCOMPARE(stored.size(), 2);
    QCOMPARE(stored.last()["content"].toString(), partial);
  }
  void showsToolCallRow() {
    say("Use a tool");
    waitIdle();
    QCOMPARE(session->turnStatus(), QString("idle"));
    bool found = false;
    for (const auto &part : parts(session->messages())) {
      if (part["name"] == "read_file" && part["displayStatus"] == "Done") {
        found = true;
        QCOMPARE(part["args"].toMap()["path"].toString(), QString("notes.txt"));
        QVERIFY(part["resultText"].toString().contains("quiet street"));
      }
    }
    QVERIFY(found);
    auto *messages = session->messages();
    QCOMPARE(text(messages, messages->rowCount() - 1),
             QString("The file describes a quiet street."));
  }
  void showsErrorRow() {
    say("Cause an error");
    waitIdle();
    QCOMPARE(session->turnStatus(), QString("error"));
    QCOMPARE(session->error(), QString("The scripted provider failed."));
    bool found = false;
    for (const auto &part : parts(session->messages())) {
      found = found || (part["type"] == "error" &&
                        part["text"] == "The scripted provider failed.");
    }
    QVERIFY(found);
  }
  void keepsHistoryAcrossTurns() {
    const auto thread = session->selectedThreadId();
    say("Hello");
    waitIdle();
    say("Again");
    waitIdle();
    QCOMPARE(session->messages()->rowCount(), 4);
    QCOMPARE(text(session->messages(), 3), QString("Second scripted reply."));
    // Reload from the backend: switch away, release the projection, return.
    session->createThread();
    QTRY_VERIFY(session->selectedThreadId() != thread);
    session->unloadThread(thread);
    session->selectThread(thread);
    QTRY_VERIFY(!session->historyLoading());
    auto *messages = session->messages();
    QCOMPARE(messages->rowCount(), 4);
    QCOMPARE(text(messages, 0), QString("Hello"));
    QCOMPARE(text(messages, 1), QString("First scripted reply, in five tokens."));
    QCOMPARE(text(messages, 2), QString("Again"));
    QCOMPARE(text(messages, 3), QString("Second scripted reply."));
  }
  void pickerListsScriptedModels() {
    auto *catalog = session->modelCatalog();
    QCOMPARE(catalog->error(), QString());
    QCOMPARE(catalog->providers(), QStringList({"echo", "scripted"}));
    QCOMPARE(catalog->providerLabel("echo"), QString("Echo"));
    // The chat picker hides a model that declares no tool support, as it
    // does for a server.
    QCOMPARE(listedModels(), QStringList({"echo/echo-tools",
                                          "scripted/scripted-mini",
                                          "scripted/scripted-pro"}));
    QVERIFY(catalog->hasAvailable("scripted-mini", "scripted"));
  }
  void sendsChosenModel() {
    session->modelCatalog()->selectModel("scripted-pro", "scripted");
    QCOMPARE(session->model(), QString("scripted-pro"));
    say("Hello");
    waitIdle();
    QCOMPARE(backend->sentModels().size(), 1);
    QCOMPARE(backend->sentModels()[0].toObject(),
             QJsonObject({{"provider", "scripted"}, {"model", "scripted-pro"}}));
  }
  void usesModelChangeOnNextTurn() {
    session->modelCatalog()->selectModel("echo-tools", "echo");
    say("Hello");
    waitIdle();
    session->modelCatalog()->selectModel("scripted-mini", "scripted");
    say("Again");
    waitIdle();
    const auto sent = backend->sentModels();
    QCOMPARE(sent.size(), 2);
    QCOMPARE(sent[0].toObject()["model"].toString(), QString("echo-tools"));
    QCOMPARE(sent[1].toObject()["model"].toString(), QString("scripted-mini"));
    auto *messages = session->messages();
    QCOMPARE(text(messages, 1), QString("First scripted reply, in five tokens."));
    QCOMPARE(text(messages, 3), QString("Mini reply."));
  }
  void emptyProvidersShowEmptyState_data() {
    QTest::addColumn<QByteArray>("providers");
    QTest::newRow("empty") << QByteArray("[]");
    QTest::newRow("not an array") << QByteArray("\"none\"");
    QTest::newRow("no ids") << QByteArray("[{\"models\": [{\"name\": \"x\"}]}, 7]");
  }
  void emptyProvidersShowEmptyState() {
    QFETCH(QByteArray, providers);
    session.reset();
    backend = std::make_unique<ScriptedChatBackend>();
    QCOMPARE(backend->loadScript(
                 R"({"turns": [{"steps": [{"text": "x"}]}], "providers": )" +
                 providers + "}"),
             QString());
    session = std::make_unique<ChatSession>();
    QSignalSpy setup(session.get(), &ChatSession::providerSetupRequested);
    session->connectToBackend(backend.get());
    QTRY_VERIFY(!session->historyLoading() &&
                !session->selectedThreadId().isEmpty());
    auto *catalog = session->modelCatalog();
    QTRY_VERIFY(catalog->loaded());
    // The picker's empty pane shows when loading ends with no rows and no
    // error: "No models available".
    QVERIFY(!catalog->loading());
    QCOMPARE(catalog->error(), QString());
    QCOMPARE(catalog->results()->rowCount(), 0);
    QVERIFY(catalog->providers().isEmpty());
    QCOMPARE(session->model(), QString());
    session->setDraft("Hello");
    session->send();
    QCOMPARE(setup.count(), 1);
    QCOMPARE(session->draft(), QString("Hello"));
    QVERIFY(backend->sentModels().isEmpty());
  }
  void closeSilencesDelivery() {
    backend->setTickInterval(20);
    say("Hello");
    QTRY_COMPARE(session->turnStatus(), QString("streaming"));
    session->disconnectFromServer();
    QCOMPARE(session->connectionStatus(), QString("disconnected"));
    QVERIFY(!backend->send({{"command", "stop"}}));
  }
  void switchingBackendsTearsDownSessionState() {
    say("Hello on first backend");
    waitIdle();
    QCOMPARE(session->messages()->rowCount(), 2);
    const QString firstThread = session->selectedThreadId();
    QVERIFY(!firstThread.isEmpty());

    auto second = std::make_unique<ScriptedChatBackend>();
    QCOMPARE(second->loadScript(R"({"turns": [{"steps": [{"text": "Second backend reply"}]}]})"),
             QString());
    second->setTickInterval(1);
    session->connectToBackend(second.get());
    QCOMPARE(session->connectionStatus(), QString("connected"));
    QTRY_COMPARE(session->selectedThreadId(), second->initialThreadId());
    QVERIFY(session->selectedThreadId() != firstThread);
    QCOMPARE(session->messages()->rowCount(), 0);

    // Switching to nullptr tears down the active local backend session cleanly.
    session->connectToBackend(nullptr);
    QCOMPARE(session->connectionStatus(), QString("disconnected"));
    QVERIFY(session->selectedThreadId().isEmpty());
    QCOMPARE(session->messages()->rowCount(), 0);
  }
  void resolveImagePreservesNamedAssetIds() {
    struct RecordingBackend final : ChatBackend {
      QString requestedAssetId;
      void open(Events) override {}
      void close() override {}
      void call(const QString &procedure, const QJsonObject &input, Reply reply) override {
        if (procedure == "assets.get") {
          requestedAssetId = input["id"].toString();
          reply(QJsonObject{}, QStringLiteral("not found"));
          return;
        }
        reply(QJsonObject{}, {});
      }
      bool send(const QJsonObject &) override { return true; }
    } recorder;

    ChatSession recordingSession;
    recordingSession.connectToBackend(&recorder);
    recordingSession.resolveImage(QStringLiteral("asset://personal:User_42"));
    QCOMPARE(recorder.requestedAssetId, QStringLiteral("personal:User_42"));
  }
};
QTEST_MAIN(LocalBackendTests)
#include "LocalBackendTests.moc"
