// ClaudeAgentChatBackend against a fake claude script on PATH. The script
// logs its arguments, stdin and environment, then prints recorded
// stream-json lines. The real CLI never runs.
#include "backend/ClaudeAgentChatBackend.h"
#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QtTest>
using namespace nt::chat;
namespace {
const char *kScript = R"(#!/bin/sh
dir=$(dirname "$0")
printf '%s\n' "$*" >> "$dir/args.txt"
env > "$dir/env.txt"
cat > "$dir/stdin.txt"
cat "$dir/lines.jsonl"
[ -f "$dir/stderr.txt" ] && cat "$dir/stderr.txt" >&2
[ -f "$dir/hang" ] && exec sleep 30
exit $(cat "$dir/exit" 2>/dev/null || echo 0)
)";
QByteArray line(const QJsonObject &object) {
  return QJsonDocument(object).toJson(QJsonDocument::Compact) + '\n';
}
QByteArray delta(const QString &text) {
  return line({{"type", "stream_event"},
               {"event", QJsonObject{{"type", "content_block_delta"},
                                     {"delta", QJsonObject{{"type", "text_delta"},
                                                           {"text", text}}}}}});
}
QByteArray result(const QString &text, const QString &session = "s1") {
  return line({{"type", "result"}, {"subtype", "success"}, {"is_error", false},
               {"result", text}, {"session_id", session}});
}
} // namespace

// GUI thread only.
class ClaudeAgentBackendTests : public QObject {
  Q_OBJECT
  QTemporaryDir bin;
  QByteArray savedPath;
  std::unique_ptr<ClaudeAgentChatBackend> backend;
  QList<QJsonObject> events;
  QString threadId;

  void write(const QString &name, const QByteArray &bytes) {
    QFile file(bin.filePath(name));
    QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
    file.write(bytes);
  }
  QByteArray read(const QString &name) {
    QFile file(bin.filePath(name));
    return file.open(QIODevice::ReadOnly) ? file.readAll() : QByteArray{};
  }
  void sendPrompt(const QString &text) {
    QVERIFY(backend->send({{"command", "chat_message"},
                           {"data", QJsonObject{{"thread_id", threadId},
                                                {"content", text},
                                                {"provider", "claude_agent"},
                                                {"model", "sonnet"}}}}));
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

private slots:
  void initTestCase() {
    QVERIFY(bin.isValid());
    write("claude", kScript);
    QFile(bin.filePath("claude"))
        .setPermissions(QFileDevice::ReadOwner | QFileDevice::WriteOwner |
                        QFileDevice::ExeOwner);
    savedPath = qgetenv("PATH");
    qputenv("PATH", bin.path().toUtf8() + ':' + savedPath);
    qunsetenv("CLAUDE_CLI_PATH");
  }
  void cleanupTestCase() { qputenv("PATH", savedPath); }
  void init() {
    for (const auto *name : {"args.txt", "env.txt", "stdin.txt", "stderr.txt", "hang", "exit"}) {
      QFile::remove(bin.filePath(name));
    }
    write("lines.jsonl", {});
    events.clear();
    backend = std::make_unique<ClaudeAgentChatBackend>();
    threadId = backend->initialThreadId();
    backend->open([this](const QJsonObject &event) { events.append(event); });
  }
  void cleanup() { backend.reset(); }

  void streamsTextAndResumesTheSession() {
    write("lines.jsonl",
          line({{"type", "system"}, {"subtype", "init"}, {"session_id", "s1"}}) +
              delta("Hel") + delta("lo") + result("Hello"));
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
    QCOMPARE(read("stdin.txt"), QByteArray("-hi there"));
    const auto args = QString::fromUtf8(read("args.txt")).trimmed();
    QVERIFY(args.startsWith("-p --output-format stream-json --verbose --include-partial-messages"));
    QVERIFY(args.contains("--allowedTools Read,Grep,Glob,WebSearch,WebFetch"));
    QVERIFY(args.contains("--model sonnet"));
    QVERIFY(!args.contains("--resume"));
    QVERIFY(!args.contains("dangerously") && !args.contains("permission-mode"));
    QCOMPARE(backend->history(threadId).size(), 2);

    events.clear();
    write("lines.jsonl", delta("Again") + result("Again"));
    sendPrompt("more");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto second = QString::fromUtf8(read("args.txt")).split('\n', Qt::SkipEmptyParts).last();
    QVERIFY2(second.contains("--resume s1"), qPrintable(second));
  }

  void showsAToolRow() {
    write("lines.jsonl",
          line({{"type", "assistant"},
                {"message", QJsonObject{{"content", QJsonArray{QJsonObject{
                                {"type", "tool_use"}, {"id", "tu1"}, {"name", "Read"},
                                {"input", QJsonObject{{"file_path", "/a.txt"}}}}}}}}}) +
              line({{"type", "user"},
                    {"message", QJsonObject{{"content", QJsonArray{QJsonObject{
                                    {"type", "tool_result"}, {"tool_use_id", "tu1"},
                                    {"content", "file text"}}}}}}}) +
              delta("Done") + result("Done"));
    sendPrompt("read it");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto call = first("tool_call_update");
    QCOMPARE(call["tool_call_id"].toString(), QString("tu1"));
    QCOMPARE(call["name"].toString(), QString("Read"));
    QCOMPARE(call["args"].toObject()["file_path"].toString(), QString("/a.txt"));
    const auto toolResult = first("tool_result_update");
    QCOMPARE(toolResult["tool_call_id"].toString(), QString("tu1"));
    QCOMPARE(toolResult["result"].toString(), QString("file text"));
    bool stored = false;
    for (const auto value : backend->history(threadId)) {
      stored = stored || (value.toObject()["role"] == "tool" &&
                          value.toObject()["tool_call_id"] == "tu1");
    }
    QVERIFY(stored);
  }

  void stopTerminatesTheProcess() {
    write("lines.jsonl", delta("Partial"));
    write("hang", "1");
    sendPrompt("long");
    QTRY_VERIFY_WITH_TIMEOUT(has("chunk"), 10000);
    QVERIFY(backend->send({{"command", "stop"},
                           {"data", QJsonObject{{"thread_id", threadId}}}}));
    QTRY_VERIFY_WITH_TIMEOUT(has("generation_stopped"), 5000);
    QVERIFY(!has("error"));
    QVERIFY(!has("message"));
  }

  void nonZeroExitIsAnError() {
    write("stderr.txt", "boom\n");
    write("exit", "3");
    sendPrompt("fail");
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    const auto message = first("error")["message"].toString();
    QVERIFY2(message.contains("code 3") && message.contains("boom"), qPrintable(message));
    QVERIFY(!has("message"));
  }

  void errorResultIsAnError() {
    write("lines.jsonl", line({{"type", "result"}, {"subtype", "success"},
                               {"is_error", true}, {"result", "Not logged in"}}));
    sendPrompt("x");
    QTRY_VERIFY_WITH_TIMEOUT(has("error"), 10000);
    QCOMPARE(first("error")["message"].toString(), QString("Not logged in"));
  }

  void stripsNestedSessionEnvironment() {
    qputenv("CLAUDECODE", "1");
    qputenv("CLAUDE_CODE_ENTRYPOINT", "cli");
    qputenv("CLAUDE_SESSION_ID", "abc");
    qputenv("CLAUDE_AUTO_X", "1");
    qputenv("CLAUDE_CODE_OAUTH_TOKEN", "tok");
    qputenv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9");
    qputenv("HTTPS_PROXY", "http://proxy:3128");
    write("lines.jsonl", result("ok"));
    sendPrompt("env");
    QTRY_VERIFY_WITH_TIMEOUT(has("message"), 10000);
    const auto env = QString::fromUtf8(read("env.txt")).split('\n');
    for (const auto *name : {"CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_SESSION_ID", "CLAUDE_AUTO_X"}) {
      QVERIFY2(!env.contains(QString(name) + "=" + qgetenv(name)), name);
    }
    QVERIFY(env.contains("CLAUDE_CODE_OAUTH_TOKEN=tok"));
    QVERIFY(env.contains("ANTHROPIC_BASE_URL=http://127.0.0.1:9"));
    QVERIFY(env.contains("HTTPS_PROXY=http://proxy:3128"));
    const auto pwd = env.filter(QRegularExpression("^PWD="));
    QVERIFY(!pwd.isEmpty());
    QCOMPARE(QDir(pwd.first().mid(4)).canonicalPath(),
             QDir(backend->workingDirectory()).canonicalPath());
    for (const auto *name : {"CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_SESSION_ID",
                             "CLAUDE_AUTO_X", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "HTTPS_PROXY"}) {
      qunsetenv(name);
    }
  }

  void pickerListsClaudeModels() {
    QJsonValue rows;
    backend->call("models.llmByProvider", {{"provider", "claude_agent"}},
                  [&](QJsonValue value, QString) { rows = value; });
    QTRY_VERIFY(rows.isArray());
    QStringList ids;
    for (const auto row : rows.toArray()) {
      ids.append(row.toObject()["id"].toString());
    }
    QCOMPARE(ids, QStringList({"sonnet", "opus", "haiku"}));
  }
};
QTEST_GUILESS_MAIN(ClaudeAgentBackendTests)
#include "ClaudeAgentBackendTests.moc"
