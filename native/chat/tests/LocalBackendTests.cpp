#include "backend/ScriptedChatBackend.h"
#include "model/MessageModel.h"
#include "runtime/ChatSession.h"
#include <QFile>
#include <QtTest>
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
private slots:
  void init() {
    backend = std::make_unique<ScriptedChatBackend>();
    QFile file(QStringLiteral(CHAT_FIXTURE_DIR "/local-backend-script.json"));
    QVERIFY(file.open(QIODevice::ReadOnly));
    QCOMPARE(backend->loadScript(file.readAll()), QString());
    backend->setTickInterval(1);
    session = std::make_unique<ChatSession>();
    session->setProvider("local");
    session->setModel("scripted");
    session->connectToBackend(backend.get());
    QCOMPARE(session->connectionStatus(), QString("connected"));
    QTRY_COMPARE(session->selectedThreadId(), backend->initialThreadId());
    QTRY_VERIFY(!session->historyLoading());
  }
  void cleanup() {
    session.reset();
    backend.reset();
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
  void closeSilencesDelivery() {
    backend->setTickInterval(20);
    say("Hello");
    QTRY_COMPARE(session->turnStatus(), QString("streaming"));
    session->disconnectFromServer();
    QCOMPARE(session->connectionStatus(), QString("disconnected"));
    QVERIFY(!backend->send({{"command", "stop"}}));
  }
};
QTEST_MAIN(LocalBackendTests)
#include "LocalBackendTests.moc"
