#pragma once
#include "backend/CliChatBackend.h"
namespace nt::chat {
// A backend that runs each chat turn through the installed `claude` CLI in
// print mode with stream-json output. The CLI keeps its own session per
// thread, and later turns resume it. The child runs in the default permission
// mode with read-only tools in a temporary working folder.
//
// GUI thread only. QProcess signals arrive on this object's thread.
class ClaudeAgentChatBackend : public CliChatBackend {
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
  ~ClaudeAgentChatBackend() override = default;
  static QStringList models();
  static QStringList allowedTools();
  // The parent environment without nested-session variables.
  static QProcessEnvironment childEnvironment(const QProcessEnvironment &parent);

protected:
  QStringList arguments(const QJsonObject &message,
                        const QString &sessionId) const override;
  QProcessEnvironment environment() const override;
  void readEvent(const QString &threadId, const QJsonObject &event) override;
  void listModels(Reply reply) override;
};
} // namespace nt::chat
