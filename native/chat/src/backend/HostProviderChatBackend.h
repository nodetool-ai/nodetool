#pragma once
#include "backend/ChatBackend.h"
#include "nodetool/providers/providers.h"
#include "nodetool/host/secrets.h"
#include "nodetool/host/settings.h"
#include <QHash>
#include <QJsonArray>
#include <QObject>
#include <QSet>
#include <map>
#include <memory>
#include <vector>
namespace nt::chat {
// A backend that runs agent turns through the Host provider guest
// (nodetool::host::ProviderHost::runTurn) with no server. It answers the
// model picker from listProviders and listModels, and keeps threads and
// history in memory. The guest runs execute_code (CodeAct) and web_fetch.
// Each web_fetch call waits for the person: the backend emits a
// tool_approval_request, and the session's tool_approval_response goes back
// through ProviderHost::answerApproval. Keys come from Host::secrets(), and
// settings.secrets.upsert stores one there (H:D28). "Always allow" is a tool
// rule in Host::settings(): a tool with the rule runs without asking, in
// this turn and after a restart (H:D29).
//
// GUI thread only. Host results arrive on Host threads and come back to this
// object through a receiver before any Reply or Events call.
class HostProviderChatBackend : public QObject, public ChatBackend {
  Q_OBJECT
  Q_DISABLE_COPY_MOVE(HostProviderChatBackend)
public:
  // The provider host reads its keys from `secrets`. Null `secrets` keeps
  // options.secrets. Null `settings`: "Always allow" lasts for this object only.
  HostProviderChatBackend(nodetool::ProviderOptions options,
                          std::unique_ptr<nodetool::host::Secrets> secrets,
                          std::unique_ptr<nodetool::host::Settings> settings,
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
  class CoreGuiReceiver;
  struct Thread {
    QJsonObject row;
    QJsonArray history;
  };
  struct Turn {
    nodetool::Task task;
    QString text;     // streamed since the last stored assistant message
    QJsonArray calls; // calls of that assistant message
    bool usedTools = false;
    quint64 serial = 0; // tells a replacement turn in the same thread apart
  };
  struct Approval {
    QString threadId;
    std::uint64_t turnId = 0;
    std::string id;
    QString name;
  };
  void flushAssistant(const QString &threadId, Turn &turn);
  Thread &thread(const QString &id);
  void later(Reply reply, QJsonValue result, QString error);
  void answerProviders(bool catalog, Reply reply);
  void answerModels(const QString &provider, Reply reply);
  void startTurn(const QJsonObject &message);
  void runTurn(const QJsonObject &message);
  void loadRules();
  void saveSecret(const QJsonObject &input, Reply reply);
  void listSecrets(Reply reply);
  void onChunks(const QString &threadId,
                std::span<const nodetool::ChatChunk> chunks);
  void onEnd(const QString &threadId,
             nodetool::Result<nodetool::ChatEnd> end);
  void deliver(const QString &threadId, QJsonObject event);
  // Adds a message to the history without an event.
  void store(const QString &threadId, QJsonObject message);
  void keep(nodetool::host::Task task);
  void keepProvider(nodetool::Task task);

  // Declared before m_host, so the provider host ends first.
  std::unique_ptr<nodetool::host::Secrets> m_secrets;
  std::unique_ptr<nodetool::host::Settings> m_settings;
  std::unique_ptr<nodetool::ProviderHost> m_host;
  std::shared_ptr<GuiReceiver> m_receiver;
  std::shared_ptr<CoreGuiReceiver> m_coreReceiver;
  QString m_openError;
  QHash<QString, Thread> m_threads;
  std::map<QString, Turn> m_turns;
  // approval_id -> the open approval of a running turn
  QHash<QString, Approval> m_approvals;
  std::vector<nodetool::host::Task> m_calls;
  std::vector<nodetool::Task> m_providerCalls;
  // One listModels per picker load, shared by the per-provider calls.
  std::optional<QJsonArray> m_models;
  QString m_modelsError;
  std::vector<std::pair<QString, Reply>> m_modelWaiters;
  bool m_modelsRunning = false;
  // Tool names with the "Always allow" rule. Turns wait until they load.
  QSet<QString> m_alwaysAllow;
  bool m_rulesLoaded = false;
  bool m_rulesLoading = false;
  std::vector<QJsonObject> m_waitingTurns;
  QString m_initialThread;
  Events m_events;
  quint64 m_generation = 0;
  quint64 m_nextTurn = 0;
};
} // namespace nt::chat
