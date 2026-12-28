// The three calls the account module makes to the server's authorization
// server: the code exchange and the refresh at `/oauth/token`, and
// `/oauth/session/end`. The HTTP implementation belongs to the request layer
// (WP1.10); tests use a fake.
#pragma once

#include <cstdint>
#include <stop_token>
#include <string>
#include <string_view>

namespace nodetool::account {

// What `/oauth/token` returns for the native scope.
struct TokenSet {
  std::string accessToken;
  std::string refreshToken;
  int64_t expiresInSeconds = 0;
  std::string sessionId;
  // The code exchange only: who signed in, and the revocation handle. A
  // refresh leaves them empty.
  std::string userId;
  std::string displayName;
  std::string revocationHandle;
};

enum class TokenStatus {
  Ok,
  // The server refused the grant: the session ended, or the code is spent.
  InvalidGrant,
  // The server could not be reached, or did not answer in time.
  Offline,
  // Any other refusal, such as desktop sign-in turned off on the server.
  Refused,
};

struct TokenResult {
  TokenStatus status = TokenStatus::Offline;
  TokenSet tokens;
  // The server's error description, shown to the person on a refusal.
  std::string message;
};

struct CodeExchange {
  std::string code;
  std::string codeVerifier;
  std::string redirectUri;
  std::string resource;
};

enum class EndSessionStatus {
  // 200: the session is ended, or was already.
  Ended,
  // 404: the server does not know the handle.
  Unknown,
  Offline,
};

// Thread affinity: implementations are thread-safe. Each call blocks until
// the server answered or the call's limit passed (10 seconds for a refresh).
class TokenEndpoint {
public:
  virtual ~TokenEndpoint() = default;
  virtual TokenResult exchangeCode(const CodeExchange& exchange) = 0;
  // A code exchange that answers Offline soon after `stop` is requested. The
  // default ignores `stop`, for an endpoint that never blocks.
  virtual TokenResult exchangeCodeUntilStopped(const CodeExchange& exchange, std::stop_token stop) {
    (void)stop;
    return exchangeCode(exchange);
  }
  virtual TokenResult refresh(std::string_view refreshToken) = 0;
  // A refresh that answers Offline soon after `stop` is requested. The
  // default ignores `stop`, for an endpoint that never blocks.
  virtual TokenResult refreshUntilStopped(std::string_view refreshToken, std::stop_token stop) {
    (void)stop;
    return refresh(refreshToken);
  }
  virtual EndSessionStatus endSession(std::string_view revocationHandle) = 0;
  // An end-session call that answers Offline soon after `stop` is requested.
  // The default ignores `stop`, for an endpoint that never blocks.
  virtual EndSessionStatus endSessionUntilStopped(std::string_view revocationHandle, std::stop_token stop) {
    (void)stop;
    return endSession(revocationHandle);
  }
  // The canonical HTTPS origin the calls go to, or empty for an endpoint
  // that is not HTTP, such as a test fake. A session refuses to refresh
  // through an endpoint bound to another origin.
  virtual std::string serverOrigin() const { return {}; }
};

} // namespace nodetool::account
