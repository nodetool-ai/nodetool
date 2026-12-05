#pragma once
#include "backend/ChatBackend.h"
#include <QHash>
#include <QJsonArray>
#include <QObject>
#include <QProcessEnvironment>
#include <QStringList>
#include <QTemporaryDir>
#include <map>
#include <memory>
class QProcess;
namespace nt::chat {
// A backend that runs each chat turn through the installed `claude` CLI in
// print mode with stream-json output. The CLI keeps its own session per
// thread, and later turns resume it. The child runs in the default permission
// mode with read-only tools in a temporary working folder.
//
// GUI thread only. QProcess signals arrive on this object's thread.
class ClaudeAgentChatBackend : public QObject, public ChatBackend {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(ClaudeAgentChatBackend)
public:
  struct Options {
    // A name looked up on PATH, or a path. Empty: CLAUDE_CLI_PATH, else claude.
    QString program;
    // Empty: a temporary folder that lives as long as the backend.
    QString workingDirectory;
  };
  explicit ClaudeAgentChatBackend(Options options = {}, QObject *parent = nullptr);
  ~ClaudeAgentChatBackend() override;
  QString initialThreadId() const { return m_initialThread; }
  QJsonArray history(const QString &threadId) const;
  QString workingDirectory() const { return m_workDir; }
  static QStringList models();
  static QStringList allowedTools();
  // The parent environment without nested-session variables.
  static QProcessEnvironment childEnvironment(const QProcessEnvironment &parent);

  void open(Events events) override;
  void close() override;
  void call(const QString &procedure, const QJsonObject &input,
            Reply reply) override;
  bool send(const QJsonObject &command) override;

private:
  struct Thread {
    QJsonObject row;
    QJsonArray history;
    QString sessionId;
  };
  struct Turn {
    QProcess *process = nullptr;
    QByteArray buffer;
    QString text;
    QString result;
    QString error;
    QByteArray stderrTail;
    QJsonArray calls;
    QJsonArray results;
    bool settled = false;
    bool stopping = false;
  };
  Thread &thread(const QString &id);
  void later(Reply reply, QJsonValue result, QString error);
  void startTurn(const QJsonObject &message);
  void readLines(const QString &threadId);
  void onLine(const QString &threadId, const QJsonObject &line);
  void onFinished(const QString &threadId, int exitCode, bool crashed);
  void endTurn(const QString &threadId);
  void deliver(const QString &threadId, QJsonObject event);

  QString m_program;
  std::unique_ptr<QTemporaryDir> m_tempDir;
  QString m_workDir;
  QHash<QString, Thread> m_threads;
  std::map<QString, Turn> m_turns;
  QString m_initialThread;
  Events m_events;
  quint64 m_generation = 0;
};
} // namespace nt::chat
