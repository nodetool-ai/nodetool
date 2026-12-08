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
#include <utility>
class QProcess;
namespace nt::chat {
// A backend that runs each chat turn as a child process of an installed agent
// CLI that prints one JSON event per line on stdout. The CLI keeps its own
// session per thread, and later turns resume it. A subclass builds the command
// line and reads the events. This class owns the threads, the processes, the
// stored history and the wire events.
//
// GUI thread only. QProcess signals arrive on this object's thread. Each turn's
// QProcess is a child of this object (rule 2). It is destroyed with
// deleteLater() when its turn ends, or with this object.
class CliChatBackend : public QObject, public ChatBackend {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(CliChatBackend)
public:
  struct Profile {
    // The provider id in the picker and on messages, such as "codex".
    QString provider;
    // The provider name people read, such as "Codex".
    QString name;
    // The title of the first thread.
    QString threadTitle;
    // A path, or a name that QProcess looks up on PATH.
    QString program;
    // Empty: a temporary folder that lives as long as the backend.
    QString workingDirectory;
    // Above 0: kill a process that still runs this long after its result.
    int settleGraceMs = 0;
  };
  using ModelRows = QList<std::pair<QString, QString>>;
  ~CliChatBackend() override;
  QString initialThreadId() const { return m_initialThread; }
  QJsonArray history(const QString &threadId) const;
  QString workingDirectory() const { return m_workDir; }
  QString program() const { return m_profile.program; }
  // The parent environment without Claude nested-session variables, keeping
  // the Claude credential and cloud-routing settings.
  static QProcessEnvironment withoutNestedSessions(const QProcessEnvironment &parent);
  // The program in `variable` when it is set, else `name` on PATH, else `name`
  // in the first of `folders` that has it. Empty when none has it.
  static QString findProgram(const char *variable, const QString &name,
                             const QStringList &folders);
  // Where installers put agent CLIs outside the PATH of a desktop app.
  static QStringList installFolders();
  // Appends the install folders that PATH lacks to PATH.
  static void appendInstallFolders(QProcessEnvironment &env);
  // The text parts of a message content, one per line.
  static QString promptText(const QJsonValue &content);

  void open(Events events) override;
  void close() override;
  void call(const QString &procedure, const QJsonObject &input,
            Reply reply) override;
  bool send(const QJsonObject &command) override;

protected:
  CliChatBackend(Profile profile, QObject *parent);

  // The command line of one turn. `sessionId` is empty on a thread's first turn.
  virtual QStringList arguments(const QJsonObject &message,
                                const QString &sessionId) const = 0;
  // The bytes written to the child's stdin before it is closed.
  virtual QByteArray standardInput(const QJsonObject &message) const;
  virtual QProcessEnvironment environment() const = 0;
  // One JSON event line from stdout.
  virtual void readEvent(const QString &threadId, const QJsonObject &event) = 0;
  // The error of a turn that ended without a result or with a non-zero exit.
  virtual QString exitError(const QString &threadId, int exitCode,
                            const QString &stderrTail);
  // The error of a child that did not start.
  virtual QString startError(const QString &reason) const;
  // Replies with the picker rows for this provider: id and name.
  virtual void listModels(Reply reply);

  // Helpers for readEvent. Each one is a no-op when the turn is gone.
  void setSession(const QString &threadId, const QString &sessionId);
  void streamText(const QString &threadId, const QString &text, bool thinking = false);
  // A tool call row. A repeated id is ignored.
  void toolCall(const QString &threadId, const QJsonValue &id, const QString &name,
                const QJsonValue &args);
  // The result of a tool call. A repeated id is ignored.
  void toolResult(const QString &threadId, const QJsonValue &id, const QString &text,
                  bool failed);
  // Ends the turn's event stream with a result text, or an error when `error`
  // is not empty. The turn ends when the process exits.
  void settle(const QString &threadId, const QString &error, const QString &result);
  // The text streamed so far in the running turn.
  QString streamedText(const QString &threadId) const;
  QJsonArray modelRows(const ModelRows &models) const;
  void later(Reply reply, QJsonValue result, QString error);
  const Profile &profile() const { return m_profile; }
  bool generationIs(quint64 generation) const { return generation == m_generation; }
  quint64 generation() const { return m_generation; }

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
    bool graceKilled = false;
  };
  Thread &thread(const QString &id);
  Turn *turn(const QString &threadId);
  void dropTurn(const QString &threadId);
  void startTurn(const QJsonObject &message);
  void readLines(const QString &threadId);
  void onFinished(const QString &threadId, const QProcess *process, int exitCode,
                  bool crashed);
  void endTurn(const QString &threadId);
  void deliver(const QString &threadId, QJsonObject event);

  Profile m_profile;
  std::unique_ptr<QTemporaryDir> m_tempDir;
  QString m_workDir;
  QHash<QString, Thread> m_threads;
  std::map<QString, Turn> m_turns;
  QString m_initialThread;
  Events m_events;
  quint64 m_generation = 0;
};
} // namespace nt::chat
