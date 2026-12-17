// AntigravityChatBackend against a fake agy script on PATH that prints
// recorded `agy --output-format stream-json` event streams.
#include "FakeCli.h"
#include "backend/AntigravityChatBackend.h"
#include <QDir>
#include <QJsonArray>
#include <QRegularExpression>
#include <QtTest>
using namespace nt::chat;
using nt::chat::test::line;
namespace {
QByteArray initEvent() {
  return line({{"event", "init"}, {"cwd", "/tmp"}, {"permission_mode", "request-review"}});
}
// agy 1.5.3 nests the fields under the event name. Older versions do not.
QByteArray delta(const QString &conversation, const QString &text, bool nested) {
  const QJsonObject fields{{"conversation_id", conversation},
                           {"step_type", "agent_response"},
                           {"state", "ACTIVE"},
                           {"text_delta", text}};
  if (nested) {
    return line({{"event", "step_update"}, {"step_update", fields}});
  }
  auto flat = fields;
  flat["event"] = "step_update";
  return line(flat);
}
QByteArray success(const QString &conversation, const QString &response) {
  return line({{"event", "result"},
               {"result", QJsonObject{{"conversation_id", conversation},
                                      {"status", "SUCCESS"},
                                      {"response", response}}}});
}
} // namespace

// GUI thread only.
class AntigravityBackendTests : public QObject {
  Q_OBJECT
  test::FakeCli cli;
  QByteArray savedPath;
  std::unique_ptr<AntigravityChatBackend> backend;
  QList<QJsonObject> events;
  QString threadId;

  void sendPrompt(const QString &text, const QString &model = "gemini-test-1") {
    QVERIFY(backend->send({{"command", "chat_message"},
                           {"data", QJsonObject{{"thread_id", threadId},
                                                {"content", text},
                                                {"provider", "antigravity"},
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
    backend = std::make_unique<AntigravityChatBackend>();
    threadId = backend->initialThreadId();
    backend->open([this](const QJsonObject &event) { events.append(event); });
  }

private slots:
  void initTestCase() {
    QVERIFY(cli.install("agy"));
    savedPath = qgetenv("PATH");
    qputenv("PATH", cli.folder().toUtf8() + ':' + savedPath);
    qunsetenv("AGY_CLI_PATH");
  }
  void cleanupTestCase() { qputenv("PATH", savedPath); }
  void init() {
    cli.reset();
    events.clear();
    restart();
  }
  void cleanup() { backend.reset(); }

  void streamsAReplyAndResumesTheConversation() {
    cli.write("lines.jsonl", initEvent() + delta("c-1", "Hel", true) + delta("c-1", "lo", false) +
                                 success("c-1", "Hello"));
    sendPrompt("-hi there");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    QStringList chunks;
    for (const auto &event : events) {
      if (event["type"] == "chunk") {
        chunks.append(event["content"].toString());
      }
    }
    QCOMPARE(chunks, QStringList({"Hel", "lo"}));
    QCOMPARE(first("message")["content"].toString(), QString("Hello"));
    QVERIFY(!has("error"));
    const auto input = QJsonDocument::fromJson(cli.read("stdin.txt")).object();
    QCOMPARE(input["event"].toString(), QString("user"));
    QCOMPARE(input["message"].toObject()["content"].toString(), QString("-hi there"));
    QCOMPARE(cli.argumentLines().constFirst(),
             QString("--input-format stream-json --output-format stream-json "
                     "--model gemini-test-1"));
    QCOMPARE(backend->history(threadId).size(), 2);

    events.clear();
    cli.write("lines.jsonl", success("c-1", "Again"));
    sendPrompt("more", "default");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    // No deltas: the result's response is the reply.
    QCOMPARE(first("message")["content"].toString(), QString("Again"));
    const auto second = cli.argumentLines().constLast();
    QCOMPARE(second, QString("--input-format stream-json --output-format stream-json "
                             "--conversation c-1"));
    QVERIFY(!second.contains("dangerously"));
  }

  void showsAToolStep() {
    const QJsonObject info{{"name", "view_file"},
                           {"parameters", QJsonObject{{"path", "/a.txt"}}}};
    auto done = info;
    done["output"] = "file text";
    cli.write("lines.jsonl",
              initEvent() +
                  line({{"event", "step_update"},
                        {"step_update", QJsonObject{{"conversation_id", "c-2"},
                                                    {"step_index", 1},
                                                    {"state", "ACTIVE"},
                                                    {"step_type", "tool"},
                                                    {"tool_name", "view_file"},
                                                    {"tool_info", info}}}}) +
                  line({{"event", "step_update"},
                        {"step_update", QJsonObject{{"conversation_id", "c-2"},
                                                    {"step_index", 1},
                                                    {"state", "DONE"},
                                                    {"step_type", "tool"},
                                                    {"tool_name", "view_file"},
                                                    {"tool_info", done}}}}) +
                  delta("c-2", "Done", true) + success("c-2", "Done"));
    sendPrompt("read it");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto call = first("tool_call_update");
    QCOMPARE(call["tool_call_id"].toString(), QString("step-1"));
    QCOMPARE(call["name"].toString(), QString("view_file"));
    QCOMPARE(call["args"].toObject()["path"].toString(), QString("/a.txt"));
    QCOMPARE(std::count_if(events.cbegin(), events.cend(),
                           [](const QJsonObject &e) { return e["type"] == "tool_call_update"; }),
             1);
    const auto result = first("tool_result_update");
    QCOMPARE(result["tool_call_id"].toString(), QString("step-1"));
    QCOMPARE(result["result"].toString(), QString("file text"));
  }

  void failedResultIsAnError() {
    cli.write("lines.jsonl",
              line({{"event", "result"},
                    {"result", QJsonObject{{"conversation_id", "c-3"},
                                           {"status", "ERROR"},
                                           {"error", QJsonObject{{"message", "quota exceeded"}}}}}}));
    sendPrompt("x");
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    QCOMPARE(first("error")["message"].toString(), QString("agy returned ERROR: quota exceeded"));
    QVERIFY(!has("message"));
  }

  void signInFailureNamesTheFix() {
    cli.write("stderr.txt", "Error: not signed in\n");
    cli.write("exit", "1");
    sendPrompt("x");
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    const auto text = first("error")["message"].toString();
    QVERIFY2(text.startsWith("Antigravity sign-in required: Error: not signed in"),
             qPrintable(text));
  }

  void missingExecutableIsAnError() {
    qputenv("AGY_CLI_PATH", cli.path("missing-agy").toUtf8());
    restart();
    qunsetenv("AGY_CLI_PATH");
    sendPrompt("x");
    QVERIFY(!has("error"));
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    QVERIFY2(first("error")["message"].toString().startsWith("Antigravity CLI (agy) not found"),
             qPrintable(first("error")["message"].toString()));
  }

  void stopKillsTheProcess() {
    cli.write("lines.jsonl", initEvent() + delta("c-4", "Partial", true));
    cli.write("hang", "1");
    sendPrompt("long");
    QTRY_VERIFY_WITH_TIMEOUT(has("chunk"), 10000);
    QVERIFY(backend->send({{"command", "stop"},
                           {"data", QJsonObject{{"thread_id", threadId}}}}));
    QTRY_VERIFY_WITH_TIMEOUT(has("generation_stopped"), 5000);
    QVERIFY(!has("error"));
    QVERIFY(!has("message"));
    // The stopped turn keeps its streamed text.
    QCOMPARE(backend->history(threadId).last().toObject()["content"].toString(),
             QString("Partial"));
  }

  void stripsNestedSessionEnvironment() {
    qputenv("CLAUDECODE", "1");
    qputenv("CLAUDE_CODE_ENTRYPOINT", "cli");
    qputenv("HTTPS_PROXY", "http://proxy:3128");
    cli.write("lines.jsonl", success("c-5", "ok"));
    sendPrompt("env");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto env = QString::fromUtf8(cli.read("env.txt")).split('\n');
    QVERIFY(env.filter(QRegularExpression("^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)=")).isEmpty());
    QVERIFY(env.contains("HTTPS_PROXY=http://proxy:3128"));
    QVERIFY(!env.filter(QRegularExpression("^PATH=.*/\\.local/bin")).isEmpty());
    const auto pwd = env.filter(QRegularExpression("^PWD="));
    QVERIFY(!pwd.isEmpty());
    QCOMPARE(QDir(pwd.first().mid(4)).canonicalPath(),
             QDir(backend->workingDirectory()).canonicalPath());
    for (const auto *name : {"CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "HTTPS_PROXY"}) {
      qunsetenv(name);
    }
  }

  void parsesModelList() {
    const auto rows = AntigravityChatBackend::parseModels(
        "Fetching available models...\n"
        "gemini-4-neon-high\tGemini 4 Neon (High)\n"
        "claude-opus-5-5-low\tClaude Opus 5.5 (Low)\n"
        "gemini-4-neon-high\tDuplicate\n");
    QCOMPARE(rows.size(), 2);
    QCOMPARE(rows[0].first, QString("gemini-4-neon-high"));
    QCOMPARE(rows[0].second, QString("Gemini 4 Neon (High)"));
    QCOMPARE(rows[1].first, QString("claude-opus-5-5-low"));
  }

  void pickerRunsAgyModels() {
    cli.write("lines.jsonl", "gemini-x-1\tGemini X\n");
    QJsonValue rows;
    backend->call("models.llmByProvider", {{"provider", "antigravity"}},
                  [&](QJsonValue value, QString) { rows = value; });
    QTRY_VERIFY_WITH_TIMEOUT(rows.isArray(), 10000);
    QStringList ids;
    for (const auto row : rows.toArray()) {
      ids.append(row.toObject()["id"].toString());
    }
    QCOMPARE(ids, QStringList({"default", "gemini-x-1"}));
    QCOMPARE(cli.argumentLines().constLast(), QString("models"));
  }

  void listModelsDrainsLargeOutputAndCloseKillsHangingProcess() {
    // 1. >128 KiB on stdout + >128 KiB on stderr must not deadlock pipe buffers.
    QByteArray bigOut;
    for (int i = 0; i < 4000; ++i) {
      bigOut.append("noise line without a model slug padding padding padding\n");
    }
    bigOut.append("gemini-9-pro\tGemini 9 Pro\n");
    cli.write("lines.jsonl", bigOut);
    cli.write("stderr.txt", QByteArray(150 * 1024, 'e'));

    QJsonValue rows;
    backend->call("models.llmByProvider", {{"provider", "antigravity"}},
                  [&](QJsonValue value, QString) { rows = value; });
    QTRY_VERIFY_WITH_TIMEOUT(rows.isArray(), 10000);
    QStringList ids;
    for (const auto row : rows.toArray()) {
      ids.append(row.toObject()["id"].toString());
    }
    QCOMPARE(ids, QStringList({"default", "gemini-9-pro"}));

    // 2. close() kills and reaps an in-flight `agy models` process cleanly.
    cli.reset();
    cli.write("hang", "1");
    bool replied = false;
    backend->call("models.llmByProvider", {{"provider", "antigravity"}},
                  [&](QJsonValue, QString) { replied = true; });
    QTRY_VERIFY_WITH_TIMEOUT(!cli.argumentLines().isEmpty(), 5000);
    backend->close();
    QCoreApplication::processEvents();
    QVERIFY(!replied);
    // Verify no running child QProcess remains attached to the backend.
    for (auto *child : backend->findChildren<QProcess *>()) {
      QCOMPARE(child->state(), QProcess::NotRunning);
    }
  }
};
QTEST_GUILESS_MAIN(AntigravityBackendTests)
#include "AntigravityBackendTests.moc"
