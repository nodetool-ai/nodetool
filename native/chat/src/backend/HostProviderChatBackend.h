#pragma once
#include "backend/ChatBackend.h"
#include "nodetool/host/providers.h"
#include <QHash>
#include <QJsonArray>
#include <QObject>
#include <map>
#include <memory>
#include <vector>
namespace nt::chat {
// Reads provider keys from the environment, such as OPENAI_API_KEY.
// Thread-safe: it only reads the process environment.
class EnvSecretSource final : public nodetool::host::SecretSource {
public:
  std::optional<std::string> read(std::string_view name) override;
};

// A backend that runs chat turns through the Host provider guest
// (nodetool::host::ProviderHost) with no server. It answers the model picker
// from listProviders and listModels, and keeps threads and history in memory.
// No tool runs here: a tool call shows as a row with an error result.
//
// GUI thread only. Host results arrive on Host threads and come back to this
// object through a receiver before any Reply or Events call.
class HostProviderChatBackend : public QObject, public ChatBackend {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(HostProviderChatBackend)
public:
  HostProviderChatBackend(nodetool::host::ProviderOptions options,
                          QObject *parent = nullptr);
  ~HostProviderChatBackend() override;
  // Empty when the provider guest opened.
  QString openError() const { return m_openError; }
  QString initialThreadId() const { return m_initialThread; }
  // Stored history of a thread, oldest first.
  QJsonArray history(const QString &threadId) const;
  // The provider ids the guest may use.
  static std::vector<std::string> grantedProviders();

  void open(Events events) override;
  void close() override;
  void call(const QString &procedure, const QJsonObject &input,
            Reply reply) override;
  bool send(const QJsonObject &command) override;

private:
  class GuiReceiver;
  struct Thread {
    QJsonObject row;
    QJsonArray history;
  };
  struct Turn {
    nodetool::host::Task task;
    QString text;
    QJsonArray calls;
  };
  Thread &thread(const QString &id);
  void later(Reply reply, QJsonValue result, QString error);
  void answerProviders(bool catalog, Reply reply);
  void answerModels(const QString &provider, Reply reply);
  void startTurn(const QJsonObject &message);
  void onChunks(const QString &threadId,
                std::span<const nodetool::host::ChatChunk> chunks);
  void onEnd(const QString &threadId,
             nodetool::host::Result<nodetool::host::ChatEnd> end);
  void deliver(const QString &threadId, QJsonObject event);
  void keep(nodetool::host::Task task);

  std::unique_ptr<nodetool::host::ProviderHost> m_host;
  std::shared_ptr<GuiReceiver> m_receiver;
  QString m_openError;
  QHash<QString, Thread> m_threads;
  std::map<QString, Turn> m_turns;
  std::vector<nodetool::host::Task> m_calls;
  // One listModels per picker load, shared by the per-provider calls.
  std::optional<QJsonArray> m_models;
  QString m_modelsError;
  std::vector<std::pair<QString, Reply>> m_modelWaiters;
  bool m_modelsRunning = false;
  QString m_initialThread;
  Events m_events;
  quint64 m_generation = 0;
};
} // namespace nt::chat
