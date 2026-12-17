#pragma once
#include "backend/CliChatBackend.h"
namespace nt::chat {
// A backend that runs each chat turn through the installed `codex` CLI with
// `codex exec --json`, which prints one JSONL event per line. The CLI keeps
// its own session per thread, and later turns continue it with
// `codex exec resume <session-id>`. The child runs in the read-only sandbox in
// a temporary working folder.
//
// GUI thread only. QProcess signals arrive on this object's thread.
class CodexChatBackend : public CliChatBackend {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(CodexChatBackend)
public:
  struct Options {
    // A path. Empty: CODEX_CLI_PATH, else codex on PATH or in an install folder.
    QString program;
    // Empty: a temporary folder that lives as long as the backend.
    QString workingDirectory;
  };
  explicit CodexChatBackend(Options options = {}, QObject *parent = nullptr);
  ~CodexChatBackend() override = default;
  // The parent environment without nested Claude or Codex session variables,
  // with the install folders on PATH.
  static QProcessEnvironment childEnvironment(const QProcessEnvironment &parent);

protected:
  QStringList arguments(const QJsonObject &message,
                        const QString &sessionId) const override;
  QProcessEnvironment environment() const override;
  void readEvent(const QString &threadId, const QJsonObject &event) override;
  QString exitError(const QString &threadId, int exitCode,
                    const QString &stderrTail) override;
  QString startError(const QString &reason) const override;
  void listModels(Reply reply) override;

private:
  void readItem(const QString &threadId, const QString &type, const QJsonObject &item);
  // The last `error` event of each running turn. Codex also reports retries
  // this way, so it fails the turn only when no turn.completed follows.
  QHash<QString, QString> m_lastErrors;
};
} // namespace nt::chat
