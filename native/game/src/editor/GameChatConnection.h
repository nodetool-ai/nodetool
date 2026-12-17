#pragma once
#include "editor/host/GameHost.h"
#include <QObject>
#include <QString>
#include <QTimer>
#include <QUrl>
#include <functional>
#include <memory>
#include <nodetool/qt/receiver.h>
#include <optional>
#include <stop_token>

namespace nt::chat {
class ChatBackend;
class ChatSession;
} // namespace nt::chat

namespace nodetool::game {

// Connects the assistant's ChatSession (game-editor-migration A5).
//
// - File mode (A5c): connectToServer with the URL and token of
//   SessionOptions. The session shows its disconnected state when no server
//   answers.
// - Host mode with a server (A5a): connectToHost takes the URL and the
//   authorizer of the host's ServerSession. A sign-out or a revocation of
//   that session disconnects the chat.
// - Host mode with no server (A5b): connectToHost runs the chat on
//   HostProviderChatBackend with the host's Secrets.
//
// No token or key value goes to a log or a property.
//
// Thread affinity: UI thread only. The authorizer answers on a session
// thread and the revocation callback runs on the thread that revokes. Both
// only post to the receiver, which runs the result on the UI thread while
// this object lives.
//
// Ownership and destruction: main or a test owns this object and the
// ChatSession, and destroys this object first. The destructor removes the
// revocation callback (it waits for a running one, which only posts), drops
// the receiver so that late results are discarded, disconnects the session,
// then destroys the backend, which the session no longer uses.
class GameChatConnection final : public QObject {
  Q_OBJECT
public:
  enum class State { Idle, Authorizing, Server, Backend, SignedOut, Failed };
  Q_ENUM(State)
  // Makes the in-process backend over the host's Secrets. The default makes
  // a HostProviderChatBackend.
  using BackendFactory = std::function<std::unique_ptr<nt::chat::ChatBackend>(
      std::shared_ptr<nodetool::Secrets> secrets, QString *error)>;

  explicit GameChatConnection(nt::chat::ChatSession *session, QObject *parent = nullptr);
  ~GameChatConnection() override;
  GameChatConnection(const GameChatConnection &) = delete;
  GameChatConnection &operator=(const GameChatConnection &) = delete;

  // A5c.
  void connectToServer(const QUrl &server, const QString &token);
  // A5a with a session on `host`, else A5b. A null host disconnects.
  void connectToHost(std::shared_ptr<GameHost> host, BackendFactory backendFactory = {});
  void disconnect();

  State state() const { return state_; }
  // Why the state is Failed or SignedOut. Holds no secret value.
  QString error() const { return error_; }
  // The in-process backend in state Backend, else null.
  nt::chat::ChatBackend *backend() const { return backend_.get(); }

  // How often the host's signedOut() is checked while connected.
  static constexpr int kSignOutCheckMs = 1000;

signals:
  void stateChanged();

private:
  void setState(State state, QString error = {});
  void reset();
  void authorized(quint64 generation, nodetool::Result<nodetool::session::Authorization> authorization);
  void revoke(quint64 generation);

  nt::chat::ChatSession *const session_;
  State state_ = State::Idle;
  QString error_;
  // Advances on every connect and disconnect. A result of an older one is dropped.
  quint64 generation_ = 0;
  std::shared_ptr<GameHost> host_;
  std::shared_ptr<nodetool::session::ServerSession> server_;
  std::unique_ptr<nt::chat::ChatBackend> backend_;
  QTimer signOutCheck_;
  // Declaration order is destruction order in reverse: the revocation
  // callback goes first, then the receiver.
  std::shared_ptr<nodetool::qt::Receiver> receiver_;
  std::optional<std::stop_callback<std::function<void()>>> revocation_;
};

} // namespace nodetool::game
