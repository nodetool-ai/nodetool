#pragma once
#include "backend/ChatBackend.h"
#include "nodetool/providers/providers.h"
#include "nodetool/qt/receiver.h"
#include "nodetool/rows/rows.h"
#include "nodetool/secrets/secrets.h"
#include "nodetool/settings/settings.h"
#include <QHash>
#include <QJsonArray>
#include <QObject>
#include <QSet>
#include <map>
#include <memory>
#include <vector>
namespace nt::chat {
// Where the backend keeps threads and messages: the row reads of the Host and
// the write call of its documents module (threads.*, messages.create).
// Value. Both members are thread-safe. Without them the rows last as long as
// the backend.
struct ChatStore {
  // Shared with the AppHost that made it and with its other readers.
  std::shared_ptr<nodetool::rows::Rows> rows;
  nodetool::ModuleCall write;
  explicit operator bool() const { return rows && write; }
};

// A backend that runs agent turns through the Host provider guest
// (nodetool::ProviderHost::runTurn) with no server. It answers the
// model picker from listProviders and listModels. Threads and messages are
// rows of the ChatStore, written as a server's chat turn writes them: the user
// message when the turn starts, each assistant message and tool result when
// it ends. A failed turn stores the error as an assistant message. A stopped
// turn stores no partial text. Calls that got no result get an interrupted
// tool row. m_threads caches the history a running turn sends to the model.
// The guest runs execute_code (CodeAct) and web_fetch. The tools of the
// session's client_tools_manifest run in the session: the backend sends a
// tool_call event and gives the tool_result to the guest.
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
  // An empty `store`: threads and messages last for this object only.
  HostProviderChatBackend(nodetool::ProviderOptions options,
                          std::shared_ptr<nodetool::Secrets> secrets,
                          std::shared_ptr<nodetool::Settings> settings,
                          ChatStore store = {},
                          QObject *parent = nullptr);
  ~HostProviderChatBackend() override;
  // Empty when the provider guest opened.
  QString openError() const { return m_openError; }
  // The thread a backend with no store starts with. Empty with a store.
  QString initialThreadId() const { return m_initialThread; }
  // The cached history of a thread, oldest first.
  QJsonArray history(const QString &threadId) const;
  // True while a thread or message write has no answer yet. Destroying the
  // backend ends such a write, so a caller that must keep it waits first.
  bool storing() const;
  // The provider ids the guest may use.
  static std::vector<std::string> grantedProviders();

  void open(Events events) override;
  void close() override;
  void call(const QString &procedure, const QJsonObject &input,
            Reply reply) override;
  bool send(const QJsonObject &command) override;

private:
  struct Thread {
    QJsonObject row;
    QJsonArray history;
    // The history holds every stored message of the thread.
    bool loaded = false;
  };
  struct Turn {
    nodetool::Task task;
    QString text;     // streamed since the last stored assistant message
    QJsonArray calls; // calls of that assistant message
    bool usedTools = false;
    quint64 serial = 0; // tells a replacement turn in the same thread apart
    QString provider;
    QString model;
    // call id -> tool name, for the calls that have no result yet
    QHash<QString, QString> openCalls;
  };
  struct HostCall {
    QString threadId;
    std::uint64_t turnId = 0;
  };
  // Runs on the GUI thread while the backend lives and stays open.
  using Done = std::function<void(HostProviderChatBackend &self, QJsonObject result, QString error)>;
  struct Approval {
    QString threadId;
    std::uint64_t turnId = 0;
    std::string id;
    QString name;
  };
  void flushAssistant(const QString &threadId, Turn &turn);
  // Stores what a turn that ends early leaves: its calls and an interrupted
  // result for each call that has none.
  void closeCalls(const QString &threadId, Turn &turn);
  // Runs a store operation and gives its JSON result to `done` on this thread.
  void request(nodetool::Op<nodetool::Bytes> operation, Done done);
  void write(const QString &procedure, const QJsonObject &input, Done done);
  void callStore(const QString &procedure, const QJsonObject &input, Reply reply);
  void callMemory(const QString &procedure, const QJsonObject &input, Reply reply);
  // Reads the stored messages of a thread into the cache, then runs its turns.
  void loadHistory(const QString &threadId, const QString &cursor, QJsonArray rows);
  void dropThread(const QString &threadId);
  void answerHostCall(const QJsonObject &result);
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
  // Adds a message to the history and to the store, without an event.
  void store(const QString &threadId, QJsonObject message, bool first = false);
  void keep(nodetool::Task task);

  // Declared before m_host, so the provider host ends first. Shared with the
  // AppHost that made them, when one did.
  std::shared_ptr<nodetool::Secrets> m_secrets;
  std::shared_ptr<nodetool::Settings> m_settings;
  ChatStore m_store;
  std::unique_ptr<nodetool::ProviderHost> m_host;
  std::shared_ptr<nodetool::qt::Receiver> m_receiver;
  QString m_openError;
  QHash<QString, Thread> m_threads;
  std::map<QString, Turn> m_turns;
  // approval_id -> the open approval of a running turn
  QHash<QString, Approval> m_approvals;
  // call id -> the open host tool call of a running turn
  QHash<QString, HostCall> m_hostCalls;
  // The tools of the session's last client_tools_manifest.
  QJsonArray m_hostTools;
  std::vector<nodetool::Task> m_calls;
  // Store reads and writes. close() keeps them, so a write still runs. The
  // destructor ends the ones that have not run.
  std::vector<nodetool::Task> m_storeCalls;
  // thread id -> the turns that wait for its history
  QHash<QString, std::vector<QJsonObject>> m_loading;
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
