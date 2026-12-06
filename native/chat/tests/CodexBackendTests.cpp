// CodexChatBackend against a fake codex script on PATH that prints recorded
// `codex exec --json` event streams.
#include "FakeCli.h"
#include "backend/CodexChatBackend.h"
#include <QDir>
#include <QJsonArray>
#include <QRegularExpression>
#include <QtTest>
using namespace nt::chat;
using nt::chat::test::line;
namespace {
QByteArray item(const QString &event, const QJsonObject &body) {
  return line({{"type", event}, {"item", body}});
}
QByteArray message(const QString &id, const QString &text) {
  return item("item.completed", {{"id", id}, {"type", "agent_message"}, {"text", text}});
}
QByteArray started(const QString &thread) {
  return line({{"type", "thread.started"}, {"thread_id", thread}}) +
         line({{"type", "turn.started"}});
}
QByteArray completed() {
  return line({{"type", "turn.completed"},
               {"usage", QJsonObject{{"input_tokens", 10}, {"output_tokens", 2}}}});
}
} // namespace

// GUI thread only.
class CodexBackendTests : public QObject {
  Q_OBJECT
  test::FakeCli cli;
  QByteArray savedPath;
  std::unique_ptr<CodexChatBackend> backend;
  QList<QJsonObject> events;
  QString threadId;

  void sendPrompt(const QString &text, const QString &model = "gpt-test") {
    QVERIFY(backend->send({{"command", "chat_message"},
                           {"data", QJsonObject{{"thread_id", threadId},
                                                {"content", text},
                                                {"provider", "codex"},
                                                {"model", model}}}}));
  }
  bool has(const QString &type) const {
    return std::any_of(events.cbegin(), events.cend(),
                       [&](const QJsonObject &e) { return e["type"] == type; });
  }
  QJsonObject first(const QString &type) const {
    for (const auto &event : events) {
      if (event["type"] == type) {
        return event;
      }
    }
    return {};
  }
  void restart() {
    backend = std::make_unique<CodexChatBackend>();
    threadId = backend->initialThreadId();
    backend->open([this](const QJsonObject &event) { events.append(event); });
  }

private slots:
  void initTestCase() {
    QVERIFY(cli.install("codex"));
    savedPath = qgetenv("PATH");
    qputenv("PATH", cli.folder().toUtf8() + ':' + savedPath);
    qunsetenv("CODEX_CLI_PATH");
  }
  void cleanupTestCase() { qputenv("PATH", savedPath); }
  void init() {
    cli.reset();
    events.clear();
    restart();
  }
  void cleanup() { backend.reset(); }

  void findsTheCliOnPath() {
    QCOMPARE(QDir(QFileInfo(backend->program()).path()).canonicalPath(),
             QDir(cli.folder()).canonicalPath());
  }

  void streamsAReplyAndResumesTheSession() {
    cli.write("lines.jsonl",
              started("t-1") +
                  item("item.completed",
                       {{"id", "item_0"}, {"type", "reasoning"}, {"text", "Thinking"}}) +
                  message("item_1", "Hello") + message("item_2", "World") + completed());
    sendPrompt("-hi there");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    QStringList chunks;
    bool thought = false;
    for (const auto &event : events) {
      if (event["type"] == "chunk" && event["thinking"].toBool()) {
        thought = event["content"] == "Thinking";
      } else if (event["type"] == "chunk") {
        chunks.append(event["content"].toString());
      }
    }
    QVERIFY(thought);
    QCOMPARE(chunks, QStringList({"Hello", "\n\nWorld"}));
    QCOMPARE(first("message")["content"].toString(), QString("Hello\n\nWorld"));
    QVERIFY(!has("error"));
    QCOMPARE(cli.read("stdin.txt"), QByteArray("-hi there"));
    const auto args = cli.argumentLines().constFirst();
    QCOMPARE(args, QString("exec --json --sandbox read-only --skip-git-repo-check "
                           "--model gpt-test -"));
    QCOMPARE(backend->history(threadId).size(), 2);

    events.clear();
    cli.write("lines.jsonl", started("t-1") + message("item_0", "Again") + completed());
    sendPrompt("more", "default");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    QCOMPARE(cli.argumentLines().constLast(),
             QString("exec --json --sandbox read-only --skip-git-repo-check resume t-1 -"));
  }

  void showsAToolStep() {
    const QJsonObject running{{"id", "item_1"},
                              {"type", "command_execution"},
                              {"command", "ls"},
                              {"aggregated_output", ""},
                              {"status", "in_progress"}};
    auto done = running;
    done["aggregated_output"] = "a.txt\n";
    done["exit_code"] = 0;
    done["status"] = "completed";
    cli.write("lines.jsonl", started("t-2") + item("item.started", running) +
                                 item("item.completed", done) +
                                 message("item_2", "Done") + completed());
    sendPrompt("list");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto call = first("tool_call_update");
    QCOMPARE(call["tool_call_id"].toString(), QString("item_1"));
    QCOMPARE(call["name"].toString(), QString("shell"));
    QCOMPARE(call["args"].toObject()["command"].toString(), QString("ls"));
    const auto result = first("tool_result_update");
    QCOMPARE(result["result"].toString(), QString("a.txt\n"));
    QVERIFY(!result.contains("error"));
    QCOMPARE(std::count_if(events.cbegin(), events.cend(),
                           [](const QJsonObject &e) { return e["type"] == "tool_call_update"; }),
             1);
    bool stored = false;
    for (const auto value : backend->history(threadId)) {
      stored = stored || (value.toObject()["role"] == "tool" &&
                          value.toObject()["tool_call_id"] == "item_1");
    }
    QVERIFY(stored);
  }

  void failedTurnIsAnError() {
    cli.write("lines.jsonl",
              started("t-3") + line({{"type", "turn.failed"},
                                     {"error", QJsonObject{{"message", "stream disconnected"}}}}));
    cli.write("exit", "1");
    sendPrompt("x");
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    QCOMPARE(first("error")["message"].toString(),
             QString("Codex turn failed: stream disconnected"));
    QVERIFY(!has("message"));
  }

  void signInFailureNamesTheFix() {
    cli.write("lines.jsonl", line({{"type", "error"}, {"message", "401 Unauthorized"}}));
    cli.write("exit", "1");
    sendPrompt("x");
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    const auto text = first("error")["message"].toString();
    QVERIFY2(text.contains("sign-in required") && text.contains("codex login"),
             qPrintable(text));
  }

  void missingExecutableIsAnError() {
    qputenv("CODEX_CLI_PATH", cli.path("missing-codex").toUtf8());
    restart();
    qunsetenv("CODEX_CLI_PATH");
    sendPrompt("x");
    QVERIFY(!has("error"));
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    QVERIFY2(first("error")["message"].toString().startsWith("Codex CLI (codex) not found"),
             qPrintable(first("error")["message"].toString()));
  }

  void stopKillsTheProcess() {
    cli.write("lines.jsonl", started("t-4") + message("item_0", "Partial"));
    cli.write("hang", "1");
    sendPrompt("long");
    QTRY_VERIFY_WITH_TIMEOUT(has("chunk"), 10000);
    QVERIFY(backend->send({{"command", "stop"},
                           {"data", QJsonObject{{"thread_id", threadId}}}}));
    QTRY_VERIFY_WITH_TIMEOUT(has("generation_stopped"), 5000);
    QVERIFY(!has("error"));
    QVERIFY(!has("message"));
  }

  void stripsNestedSessionEnvironment() {
    qputenv("CLAUDECODE", "1");
    qputenv("CODEX_SANDBOX", "seatbelt");
    qputenv("CODEX_SANDBOX_NETWORK_DISABLED", "1");
    qputenv("CODEX_HOME", "/tmp/codex-home");
    qputenv("HTTPS_PROXY", "http://proxy:3128");
    cli.write("lines.jsonl", started("t-5") + message("item_0", "ok") + completed());
    sendPrompt("env");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto env = QString::fromUtf8(cli.read("env.txt")).split('\n');
    QVERIFY(env.filter(QRegularExpression("^(CLAUDECODE|CODEX_SANDBOX[A-Z_]*)=")).isEmpty());
    QVERIFY(env.contains("CODEX_HOME=/tmp/codex-home"));
    QVERIFY(env.contains("HTTPS_PROXY=http://proxy:3128"));
    const auto pwd = env.filter(QRegularExpression("^PWD="));
    QVERIFY(!pwd.isEmpty());
    QCOMPARE(QDir(pwd.first().mid(4)).canonicalPath(),
             QDir(backend->workingDirectory()).canonicalPath());
    for (const auto *name : {"CLAUDECODE", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED",
                             "CODEX_HOME", "HTTPS_PROXY"}) {
      qunsetenv(name);
    }
  }

  void pickerListsCachedModels() {
    cli.write("models_cache.json",
              QJsonDocument(QJsonObject{
                                {"models",
                                 QJsonArray{QJsonObject{{"slug", "gpt-a"},
                                                        {"display_name", "GPT A"},
                                                        {"visibility", "list"}},
                                            QJsonObject{{"slug", "gpt-hidden"},
                                                        {"visibility", "hide"}}}}})
                  .toJson());
    qputenv("CODEX_HOME", cli.folder().toUtf8());
    QJsonValue rows;
    backend->call("models.llmByProvider", {{"provider", "codex"}},
                  [&](QJsonValue value, QString) { rows = value; });
    QTRY_VERIFY(rows.isArray());
    qunsetenv("CODEX_HOME");
    QStringList ids;
    for (const auto row : rows.toArray()) {
      ids.append(row.toObject()["id"].toString());
    }
    QCOMPARE(ids, QStringList({"default", "gpt-a"}));
  }
};
QTEST_GUILESS_MAIN(CodexBackendTests)
#include "CodexBackendTests.moc"
