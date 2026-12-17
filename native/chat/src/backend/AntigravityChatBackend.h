#pragma once
#include "backend/CliChatBackend.h"
namespace nt::chat {
// A backend that runs each chat turn through the installed Antigravity CLI
// (`agy`) in headless mode: `agy --input-format stream-json --output-format
// stream-json`, the prompt as one `user` event on stdin, and NDJSON events
// (`init`, `step_update`, `result`) on stdout. The CLI keeps its own
// conversation per thread, and later turns resume it with `--conversation`.
// The child runs in a temporary empty working folder and never gets
// `--dangerously-skip-permissions`, so shell commands stay soft-denied.
//
// GUI thread only. QProcess signals arrive on this object's thread. The
// `agy models` process of a picker request is a child of this object and
// deletes itself with deleteLater() when it ends.
class AntigravityChatBackend : public CliChatBackend {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(AntigravityChatBackend)
public:
  struct Options {
    // A path. Empty: AGY_CLI_PATH, else agy on PATH or in an install folder.
    QString program;
    // Empty: a temporary folder that lives as long as the backend.
    QString workingDirectory;
  };
  explicit AntigravityChatBackend(Options options = {}, QObject *parent = nullptr);
  ~AntigravityChatBackend() override;
  void close() override;
  // The parent environment without nested-session variables, with the
  // install folders on PATH.
  static QProcessEnvironment childEnvironment(const QProcessEnvironment &parent);
  // Model ids and names from `agy models` output, one model per line.
  static ModelRows parseModels(const QByteArray &output);

protected:
  QStringList arguments(const QJsonObject &message,
                        const QString &sessionId) const override;
  QByteArray standardInput(const QJsonObject &message) const override;
  QProcessEnvironment environment() const override;
  void readEvent(const QString &threadId, const QJsonObject &event) override;
  QString exitError(const QString &threadId, int exitCode,
                    const QString &stderrTail) override;
  QString startError(const QString &reason) const override;
  void listModels(Reply reply) override;

private:
  void cancelModelProcesses();
  // Active `agy models` child processes (parented to this backend) and their
  // incrementally drained stdout buffers.
  QHash<QProcess *, QByteArray> m_modelOutputs;
};
} // namespace nt::chat
