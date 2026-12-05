#include "editor/GameChatConnection.h"
#include "backend/ChatBackend.h"
#include "backend/HostProviderChatBackend.h"
#include "runtime/ChatSession.h"

namespace nodetool::game {
namespace {

// Hands the host's shared Secrets to HostProviderChatBackend, which takes
// sole ownership of its Secrets. Thread-safe as the wrapped Secrets is.
class SharedSecrets final : public nodetool::Secrets {
public:
  explicit SharedSecrets(std::shared_ptr<nodetool::Secrets> secrets) : secrets_(std::move(secrets)) {}
  nodetool::Op<std::vector<nodetool::SecretInfo>> list() override { return secrets_->list(); }
  nodetool::Op<void> set(std::string name, std::string value) override {
    return secrets_->set(std::move(name), std::move(value));
  }
  nodetool::Op<void> remove(std::string name) override { return secrets_->remove(std::move(name)); }
  nodetool::Op<nodetool::SecretCheck> check(std::string name) override { return secrets_->check(std::move(name)); }
  std::shared_ptr<nodetool::SecretSource> source() override { return secrets_->source(); }

private:
  const std::shared_ptr<nodetool::Secrets> secrets_;
};

// `guestBundle` is the installed provider guest the host found. Empty uses
// the bundle the build tree made.
std::unique_ptr<nt::chat::ChatBackend> makeProviderBackend(std::shared_ptr<nodetool::Secrets> secrets,
                                                           const std::filesystem::path &guestBundle, QString *error) {
  nodetool::ProviderOptions options;
  options.guestBundle = guestBundle.empty() ? std::filesystem::path(NODETOOL_PROVIDER_GUEST_BUNDLE) : guestBundle;
  auto backend = std::make_unique<nt::chat::HostProviderChatBackend>(
      std::move(options), std::make_unique<SharedSecrets>(std::move(secrets)), nullptr);
  if (!backend->openError().isEmpty()) {
    *error = backend->openError();
    return nullptr;
  }
  return backend;
}

} // namespace

GameChatConnection::GameChatConnection(nt::chat::ChatSession *session, QObject *parent)
    : QObject(parent), session_(session), receiver_(nodetool::qt::Receiver::create(this)) {
  signOutCheck_.setInterval(kSignOutCheckMs);
  connect(&signOutCheck_, &QTimer::timeout, this, [this] {
    // signedOut() is nonblocking by the Authorization contract. A sign-out
    // marks the session revoked, which runs the revocation callback.
    if (server_) {
      (void)server_->checkSignedOut();
    }
  });
}

GameChatConnection::~GameChatConnection() {
  revocation_.reset();
  receiver_.reset();
  signOutCheck_.stop();
  if (backend_ || state_ == State::Server) {
    session_->disconnectFromServer();
  }
  backend_.reset();
  GameHost::release(std::move(host_));
}

void GameChatConnection::setState(State state, QString error) {
  if (state == state_ && error == error_) {
    return;
  }
  state_ = state;
  error_ = std::move(error);
  emit stateChanged();
}

void GameChatConnection::reset() {
  ++generation_;
  revocation_.reset();
  signOutCheck_.stop();
  if (backend_ || state_ == State::Server) {
    session_->disconnectFromServer();
  }
  backend_.reset();
  server_.reset();
  GameHost::release(std::move(host_));
}

void GameChatConnection::disconnect() {
  reset();
  setState(State::Idle);
}

void GameChatConnection::connectToServer(const QUrl &server, const QString &token) {
  reset();
  session_->connectToServer(server, token);
  setState(State::Server);
}

void GameChatConnection::connectToHost(std::shared_ptr<GameHost> host, BackendFactory backendFactory) {
  reset();
  if (!host) {
    setState(State::Idle);
    return;
  }
  host_ = std::move(host);
  const quint64 generation = generation_;
  std::weak_ptr<nodetool::qt::Receiver> receiver = receiver_;
  if (auto server = host_->session()) {
    // A5a: the URL and the authorizer of the host's session.
    server_ = server;
    revocation_.emplace(server->revocationStopToken(), std::function<void()>([receiver, this, generation] {
                          // Any thread. Posts only. `this` is used on the UI thread while the receiver lives.
                          if (auto live = receiver.lock()) {
                            live->post([this, generation] { revoke(generation); });
                          }
                        }));
    setState(State::Authorizing);
    server->authorize([receiver, this, generation](nodetool::Result<nodetool::session::Authorization> result) {
      if (auto live = receiver.lock()) {
        live->post([this, generation, result = std::move(result)]() mutable {
          authorized(generation, std::move(result));
        });
      }
    });
    return;
  }
  // A5b: no server. The chat runs in process with the host's keys.
  auto secrets = host_->secrets();
  if (!secrets) {
    setState(State::Failed, QStringLiteral("The host has no provider keys"));
    return;
  }
  QString error;
  backend_ = backendFactory ? backendFactory(std::move(secrets), &error)
                            : makeProviderBackend(std::move(secrets), host_->providerGuestBundle(), &error);
  if (!backend_) {
    setState(State::Failed, error.isEmpty() ? QStringLiteral("Cannot start the assistant") : error);
    return;
  }
  session_->connectToBackend(backend_.get());
  setState(State::Backend);
}

void GameChatConnection::authorized(quint64 generation,
                                    nodetool::Result<nodetool::session::Authorization> authorization) {
  if (generation != generation_ || !server_ || state_ != State::Authorizing) {
    return;
  }
  if (!authorization) {
    const bool signedOut = authorization.error().code == nodetool::Errc::SignedOut;
    setState(signedOut ? State::SignedOut : State::Failed,
             signedOut ? QStringLiteral("Signed out") : QString::fromStdString(authorization.error().message));
    return;
  }
  const auto &value = authorization.value();
  if (value.signedOut && value.signedOut()) {
    server_->markRevoked();
    return;
  }
  session_->connectToServer(QUrl(QString::fromStdString(server_->baseUrl())), QString::fromStdString(value.token));
  signOutCheck_.start();
  setState(State::Server);
}

void GameChatConnection::revoke(quint64 generation) {
  if (generation != generation_) {
    return;
  }
  // Ends the chat connection. The host stays, so a new sign-in can connect again.
  ++generation_;
  revocation_.reset();
  signOutCheck_.stop();
  if (state_ == State::Server) {
    session_->disconnectFromServer();
  }
  server_.reset();
  GameHost::release(std::move(host_));
  setState(State::SignedOut, QStringLiteral("Signed out"));
}

} // namespace nodetool::game
