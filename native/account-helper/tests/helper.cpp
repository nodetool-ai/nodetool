// In-process tests of the account helper: two helpers, or a helper and a
// session of the library, stand in for the desktop app and a Qt app on one
// computer (TC109, TC112), and the pipe transport's deadlines (TC110's
// helper half). tests/process.test.mjs runs the real program.
#include "account_helper.h"
#include "data_dir.h"
#include "pipe_transport.h"
#include "stdio_io.h"

#include "nodetool/account/account_session.h"
#include "nodetool/account/accounts_index.h"
#include "nodetool/account/session_record.h"
#include "test_support.h"

#include <chrono>
#include <condition_variable>
#include <csignal>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <algorithm>
#include <atomic>
#include <optional>
#include <vector>

#ifndef _WIN32
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

using namespace nodetool::account;
using namespace nodetool::account_helper;
using namespace account_test;

namespace {

const std::string kServer = "https://cloud.example.com";

// The messages one helper sent, for the checks.
//
// Thread affinity: thread-safe. `State::mutex` guards `State::messages`;
// `State::failEmit` is an atomic. Deferred emit() callbacks capture `state_`
// weakly so no raw `this` crosses threads (Rule 12).
class Outbox {
public:
  Outbox() : state_(std::make_shared<State>()) {}

  AccountHelper::Emit emit() const {
    return [weak = std::weak_ptr<State>(state_)](const nlohmann::json& message) {
      const auto state = weak.lock();
      if (!state || state->failEmit.load(std::memory_order_acquire)) {
        return false;
      }
      {
        const std::lock_guard lock(state->mutex);
        state->messages.push_back(message);
      }
      state->changed.notify_all();
      return true;
    };
  }

  void setFailEmit(bool fail) { state_->failEmit.store(fail, std::memory_order_release); }

  // Waits until the last state message satisfies `predicate`.
  bool waitForState(const std::function<bool(const nlohmann::json&)>& predicate,
                    std::chrono::milliseconds timeout = std::chrono::milliseconds(3000)) {
    std::unique_lock lock(state_->mutex);
    return state_->changed.wait_for(lock, timeout, [&] {
      for (auto it = state_->messages.rbegin(); it != state_->messages.rend(); ++it) {
        if ((*it)["type"] == "state") {
          return predicate(*it);
        }
      }
      return false;
    });
  }

  // Waits for a message that satisfies `predicate` and returns it, or null.
  nlohmann::json waitFor(const std::function<bool(const nlohmann::json&)>& predicate,
                         std::chrono::milliseconds timeout = std::chrono::milliseconds(5000)) {
    std::unique_lock lock(state_->mutex);
    nlohmann::json found;
    state_->changed.wait_for(lock, timeout, [&] {
      for (const auto& message : state_->messages) {
        if (predicate(message)) {
          found = message;
          return true;
        }
      }
      return false;
    });
    return found;
  }

  std::vector<nlohmann::json> all() {
    const std::lock_guard lock(state_->mutex);
    return state_->messages;
  }

private:
  // Thread affinity: thread-safe. `mutex` guards `messages`; `failEmit` is
  // atomic.
  struct State {
    std::atomic<bool> failEmit{false};
    std::mutex mutex;
    std::condition_variable changed;
    std::vector<nlohmann::json> messages;
  };
  // Shared between Outbox on the test thread and weak emit() callbacks invoked
  // asynchronously from AccountHelper threads (Rules 1 and 12).
  std::shared_ptr<State> state_;
};

bool signedInAs(const nlohmann::json& state, const std::string& name) {
  return state["state"] == "signedIn" && state["displayName"] == name;
}

bool signedOut(const nlohmann::json& state) { return state["state"] == "signedOut"; }

// One computer: the shared keychain, data folder, clock and server.
struct Computer {
  TempDir data;
  MemorySecretStore keychain;
  FakeClock clock;
  FakeTokenServer server{clock};

  HelperOptions helperOptions(std::function<ManagedPolicy()> policy = {}) {
    HelperOptions o;
    o.dataDir = data.path();
    o.serverOrigin = kServer;
    o.deviceName = "test";
    o.store = &keychain;
    o.endpoint = &server;
    o.policy = std::move(policy);
    o.nowMs = clock.fn();
    o.tick = std::chrono::milliseconds(50);
    o.lockTimeout = std::chrono::milliseconds(200);
    return o;
  }

  AccountSessionOptions sessionOptions(const std::string& userId = "u1") {
    AccountSessionOptions o;
    o.dataDir = data.path();
    o.serverOrigin = kServer;
    o.userId = userId;
    o.nowMs = clock.fn();
    o.lockTimeout = std::chrono::milliseconds(2000);
    return o;
  }

  // A Qt app signs in: the code exchange and the stored session.
  void signInElsewhere(const std::string& userId = "u1", const std::string& name = "Ada") {
    server.addCode("code-" + userId, userId, name);
    const TokenResult r = server.exchangeCode({"code-" + userId, "v", "http://127.0.0.1/callback", kServer});
    recordSignIn(keychain, sessionOptions(userId), r.tokens);
  }

  SessionRecord record(const std::string& userId = "u1") {
    return readSessionRecord(keychain, keychainAccount(kServer, userId)).value_or(SessionRecord{});
  }
};

// TC109: a sign-in in another app shows in the helper, and a sign-out
// through the helper ends the credential for the other app.
void signInElsewhereThenSignOutHere(TestContext& t) {
  Computer pc;
  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  CHECK(out.waitForState(signedOut));

  pc.signInElsewhere();
  // The state names the account, which keys the desktop app's caches.
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada") && s["accountId"] == "u1"; }));

  AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::Ready);

  helper.handle({{"type", "signOut"}});
  CHECK(out.waitForState([](const auto& s) { return signedOut(s) && s["accountId"] == ""; }));
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::SignedOut);
  const SessionRecord record = pc.record();
  CHECK(record.state == SessionState::SignedOut);
  CHECK(record.refreshToken.empty());
  CHECK(record.accessToken.empty());
  // The server session ended at once, so nothing is pending.
  CHECK(out.waitForState([](const auto& s) { return signedOut(s) && s["serverEndPending"] == false; }));
  CHECK(!pc.server.grantActive(1));
}

// TC109, the reverse: a sign-out in another app shows in the helper, and
// two helpers see each other's sign-out.
void signOutElsewhereShowsHere(TestContext& t) {
  Computer pc;
  Outbox a;
  Outbox b;
  AccountHelper first(pc.helperOptions(), a.emit());
  AccountHelper second(pc.helperOptions(), b.emit());
  pc.signInElsewhere();
  CHECK(a.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
  CHECK(b.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));

  first.handle({{"type", "signOut"}});
  CHECK(a.waitForState(signedOut));
  CHECK(b.waitForState(signedOut));

  // The Qt app signs in again, then out. The helper follows both.
  pc.signInElsewhere("u1", "Ada");
  CHECK(b.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
  AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
  qtApp.signOut();
  CHECK(a.waitForState(signedOut));
  CHECK(b.waitForState(signedOut));
}

// TC112: the helper signs out while the Qt app's refresh is held at the
// server. The held response is discarded and no token is stored again.
void signOutDuringHeldRefresh(TestContext& t) {
  Computer pc;
  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  pc.signInElsewhere();
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));

  AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::Ready);
  pc.clock.advance(15 * 60 * 1000);

  std::mutex holdMutex;
  std::condition_variable holdSignal;
  bool reached = false;
  bool release = false;
  pc.server.beforeRefreshReturns = [&] {
    std::unique_lock lock(holdMutex);
    reached = true;
    holdSignal.notify_all();
    holdSignal.wait(lock, [&] { return release; });
  };
  RefreshOutcome outcome = RefreshOutcome::Offline;
  std::thread refresher([&] { outcome = qtApp.refresh(); });
  {
    std::unique_lock lock(holdMutex);
    holdSignal.wait(lock, [&] { return reached; });
  }
  helper.handle({{"type", "signOut"}});
  CHECK(out.waitForState(signedOut));
  {
    const std::lock_guard lock(holdMutex);
    release = true;
  }
  holdSignal.notify_all();
  refresher.join();
  pc.server.beforeRefreshReturns = nullptr;

  CHECK(outcome == RefreshOutcome::SignedOut);
  const SessionRecord record = pc.record();
  CHECK(record.state == SessionState::SignedOut);
  CHECK(record.refreshToken.empty());
  CHECK(record.accessToken.empty());
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::SignedOut);
}

// Offline sign-out keeps the handle, says so, and ends the session once the
// server answers.
void offlineSignOutEndsLater(TestContext& t) {
  Computer pc;
  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  pc.signInElsewhere();
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));

  pc.server.offline = true;
  helper.handle({{"type", "signOut"}});
  CHECK(out.waitForState([](const auto& s) { return signedOut(s) && s["serverEndPending"] == true; }));
  CHECK(pc.server.grantActive(1));

  pc.server.offline = false;
  pc.clock.advance(6000);
  CHECK(out.waitForState([](const auto& s) { return signedOut(s) && s["serverEndPending"] == false; }));
  CHECK(!pc.server.grantActive(1));
}

// A server end the server holds does not hold a later sign-out: the other
// app loses the credential at once.
void heldServerEndDoesNotDelaySignOut(TestContext& t) {
  Computer pc;
  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  pc.signInElsewhere();
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));

  std::mutex holdMutex;
  std::condition_variable holdSignal;
  bool reached = false;
  bool release = false;
  pc.server.beforeEndSessionReturns = [&] {
    std::unique_lock lock(holdMutex);
    reached = true;
    holdSignal.notify_all();
    holdSignal.wait(lock, [&] { return release; });
  };
  const auto releaseHeld = [&] {
    {
      const std::lock_guard lock(holdMutex);
      release = true;
    }
    holdSignal.notify_all();
  };
  helper.handle({{"type", "signOut"}});
  {
    std::unique_lock lock(holdMutex);
    CHECK(holdSignal.wait_for(lock, std::chrono::seconds(3), [&] { return reached; }));
  }

  // The first server end is held. The account signs in again and the
  // helper signs it out.
  pc.signInElsewhere("u1", "Ada");
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
  AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::Ready);
  helper.handle({{"type", "signOut"}});
  CHECK(out.waitForState(signedOut, std::chrono::milliseconds(1000)));
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::SignedOut);

  releaseHeld();
  CHECK(out.waitForState([](const auto& s) { return signedOut(s) && s["serverEndPending"] == false; }));
  pc.server.beforeEndSessionReturns = nullptr;
}

// TC112: reading the state never renews a token, also not an expired one
// at start. Only a cloud request does.
void helperNeverRefreshes(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  pc.clock.advance(60 * 60 * 1000);
  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  CHECK(pc.server.refreshCalls.load() == 0);
}

// A helper without a keychain keeps its session in its own memory. It
// leaves alone an account another app keeps in the keychain it can't read.
void memoryStoreLeavesOtherAppsAlone(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::Ready);

  MemorySecretStore helperMemory;
  HelperOptions options = pc.helperOptions();
  options.store = &helperMemory;
  options.keychainAvailable = false;
  Outbox out;
  AccountHelper helper(std::move(options), out.emit());
  CHECK(out.waitForState(signedOut));
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  CHECK(qtApp.credentialForRequest().status == CredentialStatus::Ready);
  CHECK(pc.record().state == SessionState::SignedIn);
}

// A policy that turns the cloud off refuses sign-in without a browser.
void policyRefusesSignIn(TestContext& t) {
  Computer pc;
  Outbox out;
  ManagedPolicy policy;
  policy.present = true;
  policy.cloudEnabled = false;
  AccountHelper helper(pc.helperOptions([policy] { return policy; }), out.emit());
  helper.handle({{"type", "signIn"}});
  CHECK(out.waitForState([](const auto& s) { return s["cloudAvailable"] == false && signedOut(s); }));
  helper.runOnTaskThread([] {});
  for (const auto& message : out.all()) {
    CHECK(message["type"] != "openBrowser");
  }

  // A session another app holds is not shown as signed in here.
  pc.signInElsewhere();
  helper.runOnTaskThread([] {});
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  CHECK(out.waitForState(signedOut));
}

// A server that is not an HTTPS origin turns sign-in off.
void noServerRefusesSignIn(TestContext& t) {
  Computer pc;
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.serverOrigin.clear();
  AccountHelper helper(std::move(options), out.emit());
  helper.handle({{"type", "signIn"}});
  CHECK(out.waitForState([](const auto& s) {
    return signedOut(s) && s["message"].template get<std::string>().find("HTTPS") != std::string::npos;
  }));
  for (const auto& message : out.all()) {
    CHECK(message["type"] != "openBrowser");
  }
}

// The sign-in opens the browser at the server's authorize endpoint, and a
// browser that does not open ends the attempt with a message.
void browserNotOpened(TestContext& t) {
  Computer pc;
  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  helper.handle({{"type", "signIn"}});
  std::string url;
  for (int i = 0; i < 100 && url.empty(); ++i) {
    for (const auto& message : out.all()) {
      if (message["type"] == "openBrowser") {
        url = message["url"];
      }
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
  CHECK(url.rfind(kServer + "/oauth/authorize?", 0) == 0);
  CHECK(url.find("app=desktop") != std::string::npos);
  helper.handle({{"type", "browserResult"}, {"opened", false}});
  CHECK(out.waitForState([](const auto& s) {
    return signedOut(s) && s["message"].template get<std::string>().find("browser") != std::string::npos;
  }));
}

// No state message carries a token or a handle (TC114's helper half).
void stateHoldsNoSecret(TestContext& t) {
  Computer pc;
  Outbox out;
  {
    AccountHelper helper(pc.helperOptions(), out.emit());
    pc.signInElsewhere();
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    pc.server.offline = true;
    helper.handle({{"type", "signOut"}});
    CHECK(out.waitForState([](const auto& s) { return s["serverEndPending"] == true; }));
  }
  for (const auto& message : out.all()) {
    const std::string text = message.dump();
    CHECK(text.find("ntd_") == std::string::npos);
    CHECK(text.find("ntr_") == std::string::npos);
    CHECK(text.find("nth_") == std::string::npos);
  }
}

// The pipe transport: an answer, a deadline, a cancel and a closed pipe.
void pipeTransport(TestContext& t) {
  std::mutex mutex;
  std::vector<nlohmann::json> sent;
  PipeTransport transport([&](const nlohmann::json& message) {
    const std::lock_guard lock(mutex);
    sent.push_back(message);
    return true;
  });
  auto lastId = [&]() -> uint64_t {
    for (int i = 0; i < 200; ++i) {
      {
        const std::lock_guard lock(mutex);
        if (!sent.empty() && sent.back()["type"] == "http") {
          return sent.back()["id"].get<uint64_t>();
        }
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return 0;
  };

  HttpRequest request;
  request.method = "POST";
  request.url = kServer + "/oauth/token";
  request.requiredOrigin = kServer;
  request.timeout = std::chrono::milliseconds(2000);
  HttpResponse answer;
  std::thread sender([&] { answer = transport.send(request); });
  const uint64_t id = lastId();
  CHECK(id != 0);
  {
    const std::lock_guard lock(mutex);
    CHECK(sent.back()["requiredOrigin"] == kServer);
    CHECK(sent.back()["url"] == kServer + "/oauth/token");
  }
  transport.deliver(id, {200, "ok"});
  sender.join();
  CHECK(answer.status == 200);
  CHECK(answer.body == "ok");

  // A late answer to an ended request is ignored.
  request.timeout = std::chrono::milliseconds(100);
  CHECK(transport.send(request).status == 0);
  {
    const std::lock_guard lock(mutex);
    CHECK(sent.back()["type"] == "httpCancel");
  }
  transport.deliver(id + 1, {200, "late"});

  auto cancel = std::make_shared<RequestCancel>();
  request.cancel = cancel;
  request.timeout = std::chrono::milliseconds(5000);
  std::thread cancelled([&] { answer = transport.send(request); });
  CHECK(lastId() != 0);
  cancel->cancel();
  cancelled.join();
  CHECK(answer.status == 0);

  request.cancel.reset();
  std::thread closing([&] { answer = transport.send(request); });
  CHECK(lastId() != 0);
  transport.close();
  closing.join();
  CHECK(answer.status == 0);
  CHECK(transport.send(request).status == 0);
}

// The data folder matches QStandardPaths' generic data location.
void dataFolder(TestContext& t) {
  const auto env = [](std::map<std::string, std::string> values) {
    return [values](const char* name) -> std::optional<std::string> {
      const auto it = values.find(name);
      if (it == values.end()) {
        return std::nullopt;
      }
      return it->second;
    };
  };
#if defined(__APPLE__)
  CHECK(sharedDataDir(env({{"HOME", "/Users/ada"}})) ==
        std::filesystem::path("/Users/ada/Library/Application Support/NodeTool/native"));
#elif defined(_WIN32)
  CHECK(sharedDataDir(env({{"LOCALAPPDATA", "C:\\Users\\ada\\AppData\\Local"}})) ==
        std::filesystem::path("C:\\Users\\ada\\AppData\\Local") / "NodeTool" / "native");
#else
  CHECK(sharedDataDir(env({{"HOME", "/home/ada"}})) == std::filesystem::path("/home/ada/.local/share/NodeTool/native"));
  CHECK(sharedDataDir(env({{"HOME", "/home/ada"}, {"XDG_DATA_HOME", "/data"}})) ==
        std::filesystem::path("/data/NodeTool/native"));
  // A relative XDG_DATA_HOME is ignored, as Qt ignores it.
  CHECK(sharedDataDir(env({{"HOME", "/home/ada"}, {"XDG_DATA_HOME", "rel"}})) ==
        std::filesystem::path("/home/ada/.local/share/NodeTool/native"));
  CHECK(!sharedDataDir(env({})));
#endif
}

// The main process for the requests of protocol version 2: the pipe
// transport's `http` messages, answered by `answer`, which returns no
// answer to hold a request until its cancel.
//
// Thread affinity: thread-safe. `State::mutex` guards `State::sent` and
// `State::answer`. PipeTransport's emit callback captures `state_` weakly so
// no raw `this` crosses threads (Rule 12).
// Ownership: owns the transport inside `state_`, which the helper borrows.
// Destroy the helper first; `~FakeMain()` closes the pipe before releasing
// `state_`.
class FakeMain {
public:
  using Answer = std::function<std::optional<HttpResponse>(const nlohmann::json&)>;
  explicit FakeMain(Answer answer) : state_(std::make_shared<State>(std::move(answer))) {
    state_->pipe = std::make_unique<PipeTransport>(
        [weak = std::weak_ptr<State>(state_)](const nlohmann::json& message) {
          if (const auto state = weak.lock()) {
            state->onMessage(message);
            return true;
          }
          return false;
        });
  }
  FakeMain(const FakeMain&) = delete;
  FakeMain& operator=(const FakeMain&) = delete;
  ~FakeMain() {
    if (state_ && state_->pipe) {
      state_->pipe->close();
    }
  }

  PipeTransport& pipe() { return *state_->pipe; }

  std::vector<nlohmann::json> sent() {
    const std::lock_guard lock(state_->mutex);
    return state_->sent;
  }

  bool waitForHttp(size_t count, std::chrono::milliseconds timeout = std::chrono::milliseconds(3000)) {
    std::unique_lock lock(state_->mutex);
    return state_->changed.wait_for(lock, timeout, [&] {
      return std::count_if(state_->sent.begin(), state_->sent.end(),
                           [](const auto& m) { return m["type"] == "http"; }) >= static_cast<std::ptrdiff_t>(count);
    });
  }

private:
  // Thread affinity: thread-safe. `mutex` guards `sent` and `answer`; `pipe`
  // is immutable after FakeMain construction.
  struct State {
    explicit State(Answer a) : answer(std::move(a)) {}

    void onMessage(const nlohmann::json& message) {
      Answer handler;
      {
        const std::lock_guard lock(mutex);
        sent.push_back(message);
        handler = answer;
      }
      changed.notify_all();
      if (message["type"] != "http") {
        return;
      }
      // The transport waits for the answer after this returns, and takes it
      // from deliver() at once.
      if (const auto response = handler(message)) {
        pipe->deliver(message["id"].get<uint64_t>(), *response);
      }
    }

    std::mutex mutex;
    std::condition_variable changed;
    Answer answer;
    std::vector<nlohmann::json> sent;
    std::unique_ptr<PipeTransport> pipe;
  };

  // Shared between FakeMain and weak PipeTransport callbacks so deferred
  // transport emissions from helper worker threads never capture raw `this`
  // (Rules 1 and 12).
  std::shared_ptr<State> state_;
};

std::string bearerOf(const nlohmann::json& http) {
  for (const auto& header : http["headers"]) {
    if (header[0] == "Authorization") {
      const std::string value = header[1];
      return value.starts_with("Bearer ") ? value.substr(7) : std::string();
    }
  }
  return {};
}

// A field of a message the test waited for, or null when none came.
nlohmann::json field(const nlohmann::json& message, const char* key) {
  return message.is_object() && message.contains(key) ? message[key] : nlohmann::json();
}

bool responseTo(const nlohmann::json& message, uint64_t id) {
  return message["type"] == "response" && message["id"] == id;
}

// The cloud answers a request with a valid token, and 401 otherwise.
FakeMain::Answer cloudAnswers(FakeTokenServer& server) {
  return [&server](const nlohmann::json& http) -> std::optional<HttpResponse> {
    return HttpResponse{server.request(bearerOf(http)) ? 200 : 401, ""};
  };
}

// TC116, the helper's half: a cloud request goes to the session's server
// with the credential, and nothing the helper sends back holds it.
void cloudRequestCarriesTheCredential(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main(cloudAnswers(pc.server));
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "request"}, {"id", 7}, {"method", "GET"}, {"path", "/trpc/workflows.get?input=%7B%7D"}});
    const nlohmann::json response = out.waitFor([](const auto& m) { return responseTo(m, 7); });
    CHECK(field(response, "status") == 200);
    CHECK(field(response, "error") == "");
    const auto sent = main.sent();
    CHECK(sent.size() == 1);
    if (sent.size() == 1) {
      CHECK(sent[0]["url"] == kServer + "/trpc/workflows.get?input=%7B%7D");
      CHECK(sent[0]["method"] == "GET");
      CHECK(sent[0]["request"] == 7);
      CHECK(sent[0]["requiredOrigin"] == kServer);
      // The main process holds the body: the helper sends none.
      CHECK(sent[0]["body"] == "");
      const std::string token = bearerOf(sent[0]);
      CHECK(token == pc.record().accessToken && !token.empty());
      for (const auto& message : out.all()) {
        CHECK(message.dump().find(token) == std::string::npos);
      }
    }
  }
  main.pipe().close();
}

// TC117, the helper's half: a path no route has, another host, the token
// endpoints and an unknown method are refused before a credential is read.
void cloudRequestRefusesOddPaths(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main(cloudAnswers(pc.server));
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    const std::vector<std::pair<std::string, std::string>> refused = {
        {"POST", "/oauth/token"},           {"GET", "//evil.example/x"},       {"GET", "https://evil.example/"},
        {"GET", "/trpc/../oauth/token"},    {"GET", "/api/assets/a#b"},        {"GET", "/api/assets/a b"},
        {"TRACE", "/trpc/workflows.get"},   {"GET", "trpc/workflows.get"},     {"GET", "/api/assets/.."},
        {"GET", "/oauth?x=1"},              {"POST", "/OAuth/token"},          {"POST", "/%6fauth/token"},
        {"GET", "/api/%2e%2e/oauth/token"}, {"GET", "/api/%2e/workflows"},     {"GET", "/%2fevil.example/x"},
        {"GET", "/api/%252e%252e/oauth"},   {"GET", "/api/bad%2"},
    };
    uint64_t id = 100;
    for (const auto& [method, path] : refused) {
      helper.handle({{"type", "request"}, {"id", id}, {"method", method}, {"path", path}});
      const nlohmann::json response = out.waitFor([id](const auto& m) { return responseTo(m, id); });
      CHECK(field(response, "error") == "INVALID");
      ++id;
    }
    CHECK(main.sent().empty());
    CHECK(pc.server.refreshCalls.load() == 0);
  }
  main.pipe().close();
}

// A 401 renews the token once and sends again. A second 401 is the answer.
void cloudRequestRenewsOnce(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  std::atomic<int> refusals{1};
  FakeMain main([&](const nlohmann::json& http) -> std::optional<HttpResponse> {
    if (refusals.load() > 0) {
      --refusals;
      return HttpResponse{401, ""};
    }
    return HttpResponse{pc.server.request(bearerOf(http)) ? 200 : 401, ""};
  });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "request"}, {"id", 1}, {"method", "POST"}, {"path", "/trpc/workflows.update"}});
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 1); }), "status") == 200);
    CHECK(pc.server.refreshCalls.load() == 1);
    const auto sent = main.sent();
    CHECK(sent.size() == 2 && bearerOf(sent[0]) != bearerOf(sent[1]));

    refusals = 5;
    helper.handle({{"type", "request"}, {"id", 2}, {"method", "POST"}, {"path", "/trpc/workflows.update"}});
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 2); }), "status") == 401);
    CHECK(main.sent().size() == 4);
  }
  main.pipe().close();
}

// FC30 and TC119, the helper's half: a sign-out in a Qt app stops the next
// request before the helper's poll notices it, and the poll stops one that
// is on the wire.
void signOutElsewhereStopsRequests(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  std::atomic<bool> hold{false};
  FakeMain main([&](const nlohmann::json& http) -> std::optional<HttpResponse> {
    if (hold.load()) {
      return std::nullopt;
    }
    return HttpResponse{pc.server.request(bearerOf(http)) ? 200 : 401, ""};
  });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  // No poll during the first part.
  options.tick = std::chrono::hours(1);
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "request"}, {"id", 1}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 1); }), "status") == 200);

    AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
    qtApp.signOut();
    helper.handle({{"type", "request"}, {"id", 2}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 2); }), "error") == "SIGNED_OUT");
    CHECK(main.sent().size() == 1);
  }
  main.pipe().close();

  // A request on the wire when another app signs out answers SIGNED_OUT
  // once the poll notices.
  Computer again;
  again.signInElsewhere();
  FakeMain held([](const nlohmann::json&) -> std::optional<HttpResponse> { return std::nullopt; });
  Outbox second;
  HelperOptions polled = again.helperOptions();
  polled.transport = &held.pipe();
  {
    AccountHelper helper(std::move(polled), second.emit());
    CHECK(second.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "request"}, {"id", 3}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    CHECK(held.waitForHttp(1));
    AccountSession qtApp(again.keychain, again.server, again.sessionOptions());
    qtApp.signOut();
    const nlohmann::json response =
        second.waitFor([](const auto& m) { return responseTo(m, 3); }, std::chrono::milliseconds(2000));
    CHECK(field(response, "error") == "SIGNED_OUT");
    CHECK(second.waitForState(signedOut));
  }
  held.pipe().close();
}

// The main process cancels a request: the helper stops waiting, tells the
// main process to drop the send, and answers CANCELLED.
void requestCancelStopsARequest(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main([](const nlohmann::json&) -> std::optional<HttpResponse> { return std::nullopt; });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "request"}, {"id", 4}, {"method", "GET"}, {"path", "/api/assets/a1"}});
    CHECK(main.waitForHttp(1));
    helper.handle({{"type", "requestCancel"}, {"id", 4}});
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 4); }), "error") == "CANCELLED");
    const auto sent = main.sent();
    CHECK(std::any_of(sent.begin(), sent.end(), [](const auto& m) { return m["type"] == "httpCancel"; }));
    // An id in flight is refused a second time; a free one is not.
    helper.handle({{"type", "request"}, {"id", 5}, {"method", "GET"}, {"path", "/api/assets/a1"}});
    CHECK(main.waitForHttp(2));
    helper.handle({{"type", "request"}, {"id", 5}, {"method", "GET"}, {"path", "/api/assets/a1"}});
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 5); }), "error") == "INVALID");
  }
  // The helper's destructor ends the request still held.
  main.pipe().close();
}

// TC122, the helper's half: a transfer call goes to the local server only,
// with the session's server, account and token in its input. The
// renderer's own values for them are replaced.
void transferAddsTheAccount(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main([](const nlohmann::json&) -> std::optional<HttpResponse> {
    return HttpResponse{200, R"({"result":{"data":{"json":{"state":"cancelled"}}}})"};
  });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  const auto transferResult = [](uint64_t id) {
    return [id](const nlohmann::json& m) { return m["type"] == "transferResult" && m["id"] == id; };
  };
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    const nlohmann::json forged = {{"transfer_id", "t1"}, {"access_token", "forged"}, {"origin", "https://evil"}};
    helper.handle({{"type", "transfer"},
                   {"id", 9},
                   {"procedure", "cloudTransfer.send.cancel"},
                   {"input", forged},
                   {"localOrigin", "http://127.0.0.1:7777"}});
    const nlohmann::json result = out.waitFor(transferResult(9));
    CHECK(field(result, "status") == "ok");
    CHECK(field(result, "data") == nlohmann::json({{"state", "cancelled"}}));
    const auto sent = main.sent();
    CHECK(sent.size() == 1);
    if (sent.size() == 1) {
      CHECK(sent[0]["url"] == "http://127.0.0.1:7777/trpc/cloudTransfer.send.cancel");
      CHECK(sent[0]["transfer"] == 9);
      const nlohmann::json input = nlohmann::json::parse(sent[0]["body"].get<std::string>());
      CHECK(input["origin"] == kServer);
      CHECK(input["account_id"] == "u1");
      CHECK(input["transfer_id"] == "t1");
      CHECK(input["access_token"] == pc.record().accessToken);
      CHECK(result.dump().find(pc.record().accessToken) == std::string::npos);
    }

    // Another origin, an unknown procedure, and an input that is no object.
    helper.handle({{"type", "transfer"}, {"id", 10}, {"procedure", "cloudTransfer.link"},
                   {"input", nlohmann::json::object()}, {"localOrigin", "https://evil.example"}});
    helper.handle({{"type", "transfer"}, {"id", 11}, {"procedure", "workflows.delete"},
                   {"input", nlohmann::json::object()}, {"localOrigin", "http://127.0.0.1:7777"}});
    helper.handle({{"type", "transfer"}, {"id", 12}, {"procedure", "cloudTransfer.link"},
                   {"input", "project"}, {"localOrigin", "http://127.0.0.1:7777"}});
    for (uint64_t id : {10, 11, 12}) {
      const nlohmann::json refused = out.waitFor(transferResult(id));
      CHECK(field(refused, "status") == "refused" && field(refused, "reason") == "INVALID");
    }
    CHECK(main.sent().size() == 1);

    // Signed out: nothing reaches the local server.
    AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
    qtApp.signOut();
    CHECK(out.waitForState(signedOut));
    helper.handle({{"type", "transfer"}, {"id", 13}, {"procedure", "cloudTransfer.link"},
                   {"input", {{"project_id", "p"}}}, {"localOrigin", "http://127.0.0.1:7777"}});
    CHECK(field(out.waitFor(transferResult(13)), "status") == "signedOut");
    CHECK(main.sent().size() == 1);
  }
  main.pipe().close();
}

// D25: a token for one socket upgrade while signed in, none after.
void socketTokenFollowsTheSession(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  Outbox out;
  {
    AccountHelper helper(pc.helperOptions(), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "socketToken"}, {"id", 1}});
    const auto result = out.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 1; });
    CHECK(result.value("token", std::string()) == pc.record().accessToken);
    AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
    qtApp.signOut();
    helper.handle({{"type", "socketToken"}, {"id", 2}});
    const auto refused = out.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 2; });
    CHECK(field(refused, "error") == "SIGNED_OUT");
    CHECK(!refused.contains("token"));
  }
}

// TC118: both Qt apps and the helper hold tokens that expire together, and
// each sends a request. One call to the token endpoint, one token for all.
void threeAppsRenewOnce(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  AccountSession nodeEditor(pc.keychain, pc.server, pc.sessionOptions());
  AccountSession timeline(pc.keychain, pc.server, pc.sessionOptions());
  CHECK(nodeEditor.credentialForRequest().status == CredentialStatus::Ready);
  CHECK(timeline.credentialForRequest().status == CredentialStatus::Ready);
  std::mutex tokensMutex;
  std::vector<std::string> tokens;
  FakeMain main([&](const nlohmann::json& http) -> std::optional<HttpResponse> {
    const std::lock_guard lock(tokensMutex);
    tokens.push_back(bearerOf(http));
    return HttpResponse{pc.server.request(bearerOf(http)) ? 200 : 401, ""};
  });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  options.lockTimeout = std::chrono::milliseconds(5000);
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    pc.clock.advance(15 * 60 * 1000);
    std::string first;
    std::string second;
    std::thread a([&] { first = nodeEditor.credentialForRequest().accessToken; });
    std::thread b([&] { second = timeline.credentialForRequest().accessToken; });
    helper.handle({{"type", "request"}, {"id", 1}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    a.join();
    b.join();
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 1); }), "status") == 200);
    CHECK(pc.server.refreshCalls.load() == 1);
    CHECK(!first.empty() && first == second);
    const std::lock_guard lock(tokensMutex);
    CHECK(tokens.size() == 1 && tokens[0] == first);
  }
  main.pipe().close();
}

// TC112, the second case: a Qt app signs out while the helper's renewal for
// a cloud request is held at the server. The held response is discarded.
void signOutElsewhereDuringHelperRefresh(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main(cloudAnswers(pc.server));
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  std::mutex holdMutex;
  std::condition_variable holdSignal;
  bool reached = false;
  bool release = false;
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    pc.clock.advance(15 * 60 * 1000);
    pc.server.beforeRefreshReturns = [&] {
      std::unique_lock lock(holdMutex);
      reached = true;
      holdSignal.notify_all();
      holdSignal.wait(lock, [&] { return release; });
    };
    helper.handle({{"type", "request"}, {"id", 1}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    {
      std::unique_lock lock(holdMutex);
      CHECK(holdSignal.wait_for(lock, std::chrono::seconds(3), [&] { return reached; }));
    }
    // The renewal holds account.lock, so the sign-out goes ahead without it
    // after its wait (Sign-out, local step 1).
    AccountSession qtApp(pc.keychain, pc.server, pc.sessionOptions());
    qtApp.signOut();
    {
      const std::lock_guard lock(holdMutex);
      release = true;
    }
    holdSignal.notify_all();
    CHECK(field(out.waitFor([](const auto& m) { return responseTo(m, 1); }), "error") == "SIGNED_OUT");
    pc.server.beforeRefreshReturns = nullptr;
    CHECK(main.sent().empty());
    const SessionRecord record = pc.record();
    CHECK(record.state == SessionState::SignedOut);
    CHECK(record.refreshToken.empty());
    CHECK(record.accessToken.empty());
  }
  main.pipe().close();
}

// Ticker refreshes reuse cached status across ticks without hitting the
// keychain again, and a denied keychain read neither loops nor corrupts
// session.gen.
void tickerCachesStatusAndDoesNotLoopOnDenial(TestContext& t) {
  class CountingDeniedStore final : public SecretStore {
  public:
    explicit CountingDeniedStore(SecretStore& inner) : inner_(inner) {}
    bool available() const override { return true; }
    std::optional<std::string> read(std::string_view s, std::string_view a) override {
      const SecretReadResult r = readResult(s, a);
      return r.status == SecretReadStatus::Ok ? std::optional<std::string>(r.value) : std::nullopt;
    }
    SecretReadResult readResult(std::string_view s, std::string_view a) override {
      ++reads;
      if (denyReads.load()) {
        return {SecretReadStatus::AccessDenied, {}};
      }
      return inner_.readResult(s, a);
    }
    bool write(std::string_view s, std::string_view a, std::string_view v) override { return inner_.write(s, a, v); }
    void remove(std::string_view s, std::string_view a) override { inner_.remove(s, a); }
    std::atomic<int> reads{0};
    std::atomic<bool> denyReads{false};

  private:
    SecretStore& inner_;
  };

  Computer pc;
  pc.signInElsewhere("u1", "Ada");
  CountingDeniedStore denied(pc.keychain);
  denied.denyReads = true;
  HelperOptions o = pc.helperOptions();
  o.store = &denied;
  Outbox out;
  AccountHelper helper(o, out.emit());
  CHECK(out.waitForState(signedOut));
  const int afterStart = denied.reads.load();
  CHECK(afterStart == 1);

  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  CHECK(denied.reads.load() == afterStart);
  CHECK(readGenerationFile(accountDir(pc.data.path(), kServer, "u1") / "session.gen").state == SessionState::SignedIn);

  denied.denyReads = false;
  helper.handle({{"type", "reload"}});
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
  const int afterReload = denied.reads.load();
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  CHECK(denied.reads.load() == afterReload);
}

// PipeTransport wakes immediately on RequestCancel without a 50 ms polling lag.
void pipeTransportCancelIsImmediate(TestContext& t) {
  std::mutex sentMutex;
  std::condition_variable sentCv;
  uint64_t seenHttp = 0;
  PipeTransport transport([&](const nlohmann::json& message) {
    if (message["type"] == "http") {
      {
        const std::lock_guard lock(sentMutex);
        ++seenHttp;
      }
      sentCv.notify_all();
    }
    return true;
  });
  int64_t totalMs = 0;
  constexpr int kTrials = 5;
  for (int i = 0; i < kTrials; ++i) {
    auto cancel = std::make_shared<RequestCancel>();
    HttpRequest request;
    request.method = "GET";
    request.url = kServer + "/slow";
    request.requiredOrigin = kServer;
    request.timeout = std::chrono::seconds(5);
    request.cancel = cancel;
    const uint64_t target = static_cast<uint64_t>(i) + 1U;
    HttpResponse answer;
    std::thread sender([&] { answer = transport.send(request); });
    {
      std::unique_lock lock(sentMutex);
      CHECK(sentCv.wait_for(lock, std::chrono::seconds(2), [&] { return seenHttp >= target; }));
    }
    const auto t0 = std::chrono::steady_clock::now();
    cancel->cancel();
    sender.join();
    totalMs += std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    CHECK(answer.status == 0);
  }
  CHECK(totalMs / kTrials < 25);
}

// requestCancel and helper shutdown exit promptly even while another process
// holds account.lock during a 401 refresh.
void requestCancelAndShutdownUnblockWhileAccountLockHeld(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main([](const nlohmann::json&) -> std::optional<HttpResponse> { return HttpResponse{401, ""}; });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  options.lockTimeout = std::chrono::seconds(10);
  const auto lockFile = accountDir(pc.data.path(), kServer, "u1") / "account.lock";
  {
    AccountHelper helper(options, out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    // Warm held_ credential before taking account.lock.
    helper.handle({{"type", "socketToken"}, {"id", 1}});
    CHECK(field(out.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 1; }), "token")
              .is_string());

    auto heldLock = AccountLock::acquire(lockFile, std::chrono::seconds(2));
    CHECK(heldLock.has_value());

    helper.handle({{"type", "request"}, {"id", 2}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    CHECK(main.waitForHttp(1));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    const auto tCancel = std::chrono::steady_clock::now();
    helper.handle({{"type", "requestCancel"}, {"id", 2}});
    const auto cancelled =
        out.waitFor([](const auto& m) { return responseTo(m, 2); }, std::chrono::milliseconds(1500));
    CHECK(field(cancelled, "error") == "CANCELLED");
    CHECK(std::chrono::steady_clock::now() - tCancel < std::chrono::seconds(2));

    // Also verify ~AccountHelper() exits promptly while another request waits
    // on account.lock.
    helper.handle({{"type", "request"}, {"id", 3}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    CHECK(main.waitForHttp(2));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    const auto tDestroy = std::chrono::steady_clock::now();
    main.pipe().close();
    // Scope ends here -> ~AccountHelper() must return well below lockTimeout.
    (void)tDestroy;
  }
  // If ~AccountHelper() had waited on the 10s lockTimeout, the check below
  // would never run while heldLock was alive; verify explicitly with a scope.
  {
    FakeMain main2([](const nlohmann::json&) -> std::optional<HttpResponse> { return HttpResponse{401, ""}; });
    Outbox out2;
    HelperOptions options2 = pc.helperOptions();
    options2.transport = &main2.pipe();
    options2.lockTimeout = std::chrono::seconds(10);
    auto helper = std::make_unique<AccountHelper>(std::move(options2), out2.emit());
    CHECK(out2.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper->handle({{"type", "socketToken"}, {"id", 10}});
    CHECK(field(out2.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 10; }), "token")
              .is_string());
    auto heldLock = AccountLock::acquire(lockFile, std::chrono::seconds(2));
    CHECK(heldLock.has_value());
    helper->handle({{"type", "request"}, {"id", 11}, {"method", "GET"}, {"path", "/trpc/workflows.list"}});
    CHECK(main2.waitForHttp(1));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    const auto tDestroy = std::chrono::steady_clock::now();
    main2.pipe().close();
    helper.reset();
    CHECK(std::chrono::steady_clock::now() - tDestroy < std::chrono::seconds(2));
  }
  // Verify transfer and socketToken cancel promptly while account.lock is held.
  {
    FakeMain main3([](const nlohmann::json&) -> std::optional<HttpResponse> { return HttpResponse{200, ""}; });
    Outbox out3;
    HelperOptions options3 = pc.helperOptions();
    options3.transport = &main3.pipe();
    options3.lockTimeout = std::chrono::seconds(10);
    auto heldLock = AccountLock::acquire(lockFile, std::chrono::seconds(2));
    CHECK(heldLock.has_value());
    {
      AccountHelper helper(std::move(options3), out3.emit());
      CHECK(out3.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
      helper.handle({{"type", "transfer"},
                     {"id", 21},
                     {"procedure", "cloudTransfer.send.cancel"},
                     {"localOrigin", "http://127.0.0.1:7777"},
                     {"input", {{"transfer_id", "t1"}}}});
      helper.handle({{"type", "socketToken"}, {"id", 22}});
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
      const auto tCancel = std::chrono::steady_clock::now();
      helper.handle({{"type", "requestCancel"}, {"id", 21}});
      helper.handle({{"type", "requestCancel"}, {"id", 22}});
      const auto tr = out3.waitFor([](const auto& m) { return m["type"] == "transferResult" && m["id"] == 21; },
                                   std::chrono::milliseconds(1500));
      const auto st = out3.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 22; },
                                   std::chrono::milliseconds(1500));
      CHECK(field(tr, "status") == "cancelled");
      CHECK(field(st, "error") == "CANCELLED");
      CHECK(std::chrono::steady_clock::now() - tCancel < std::chrono::seconds(2));
    }
    main3.pipe().close();
  }
}

// Six slow in-flight transfer calls do not starve socketToken lookups.
void transferDoesNotStarveSocketToken(TestContext& t) {
  Computer pc;
  pc.signInElsewhere();
  FakeMain main([](const nlohmann::json&) -> std::optional<HttpResponse> { return std::nullopt; });
  Outbox out;
  HelperOptions options = pc.helperOptions();
  options.transport = &main.pipe();
  {
    AccountHelper helper(std::move(options), out.emit());
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    for (uint64_t id = 100; id < 106; ++id) {
      helper.handle({{"type", "transfer"},
                     {"id", id},
                     {"procedure", "cloudTransfer.send.run"},
                     {"localOrigin", "http://127.0.0.1:7777"},
                     {"input", {{"transfer_id", "t" + std::to_string(id)}}}});
    }
    CHECK(main.waitForHttp(6));

    const auto start = std::chrono::steady_clock::now();
    helper.handle({{"type", "socketToken"}, {"id", 200}});
    const auto result = out.waitFor(
        [](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 200; },
        std::chrono::milliseconds(1000));
    CHECK(field(result, "token") == pc.record().accessToken);
    CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(500));
  }
  main.pipe().close();
}

// Removed accounts are pruned from the helper's per-user session cache.
void removedAccountsArePrunedFromSessionCache(TestContext& t) {
  class UserReadCounter final : public SecretStore {
  public:
    explicit UserReadCounter(SecretStore& inner) : inner_(inner) {}
    bool available() const override { return true; }
    std::optional<std::string> read(std::string_view s, std::string_view a) override {
      const SecretReadResult r = readResult(s, a);
      return r.status == SecretReadStatus::Ok ? std::optional<std::string>(r.value) : std::nullopt;
    }
    SecretReadResult readResult(std::string_view s, std::string_view a) override {
      if (a.ends_with("#u2")) {
        ++u2Reads;
      }
      return inner_.readResult(s, a);
    }
    bool write(std::string_view s, std::string_view a, std::string_view v) override { return inner_.write(s, a, v); }
    void remove(std::string_view s, std::string_view a) override { inner_.remove(s, a); }
    std::atomic<int> u2Reads{0};

  private:
    SecretStore& inner_;
  };

  Computer pc;
  pc.signInElsewhere("u2", "Bo");
  AccountSession u2Session(pc.keychain, pc.server, pc.sessionOptions("u2"));
  CHECK(u2Session.signOut() == ServerEnd::Ended);
  pc.signInElsewhere("u1", "Ada");

  UserReadCounter counter(pc.keychain);
  HelperOptions o = pc.helperOptions();
  o.store = &counter;
  Outbox out;
  AccountHelper helper(std::move(o), out.emit());
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));

  CHECK(AccountsIndex(pc.data.path()).remove(kServer, "u2", std::chrono::seconds(2)));
  helper.handle({{"type", "reload"}});
  helper.runOnTaskThread([] {});
  const int readsAfterPrune = counter.u2Reads.load();
  // A subsequent reload invalidates caches and rescans; u2 must not be read.
  helper.handle({{"type", "reload"}});
  helper.runOnTaskThread([] {});
  CHECK(counter.u2Reads.load() == readsAfterPrune);
}

// ASTRA-R3-OTH-14: shutting down AccountHelper while sign-in is blocked in
// AccountsIndex::upsert() must run compensating local sign-out with an
// independent bounded timeout and never leave the cancelled sign-in persisted
// as signed in.
void shutdownDuringAccountsIndexUpsertDoesNotPersistSignedIn(TestContext& t) {
#ifndef _WIN32
  Computer pc;
  pc.server.addCode("code-shutdown", "u1", "Ada");
  auto heldAccountsLock = AccountLock::acquire(pc.data.path() / "accounts.lock", std::chrono::seconds(2));
  CHECK(heldAccountsLock.has_value());

  const auto browserCallback = [](uint16_t port, const std::string& target) {
    const int s = ::socket(AF_INET, SOCK_STREAM, 0);
    if (s < 0) {
      return;
    }
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (::connect(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
      const std::string req = "GET " + target + " HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
      (void)::send(s, req.data(), req.size(), 0);
      char buf[256];
      while (::recv(s, buf, sizeof(buf), 0) > 0) {
      }
    }
    ::close(s);
  };
  const auto queryValue = [](const std::string& url, const std::string& key) {
    const auto at = url.find("&" + key + "=");
    if (at == std::string::npos) {
      return std::string();
    }
    const auto start = at + key.size() + 2;
    const auto end = url.find('&', start);
    return urlDecode(url.substr(start, end == std::string::npos ? std::string::npos : end - start));
  };

  Outbox out;
  HelperOptions opts = pc.helperOptions();
  opts.lockTimeout = std::chrono::seconds(10);
  {
    AccountHelper helper(std::move(opts), out.emit());
    CHECK(out.waitForState(signedOut));
    helper.handle({{"type", "signIn"}});
    const nlohmann::json openMsg = out.waitFor([](const auto& m) { return m["type"] == "openBrowser"; });
    const std::string url = field(openMsg, "url").is_string() ? openMsg["url"].get<std::string>() : std::string();
    CHECK(!url.empty());
    const std::string state = queryValue(url, "state");
    const std::string redirect = queryValue(url, "redirect_uri");
    const uint16_t port = static_cast<uint16_t>(std::stoi(redirect.substr(17, redirect.find('/', 17) - 17)));

    std::thread browser([&] { browserCallback(port, "/callback?code=code-shutdown&state=" + urlEncode(state)); });
    const auto genPath = accountDir(pc.data.path(), kServer, "u1") / "session.gen";
    bool sawSignedInGen = false;
    for (int i = 0; i < 300; ++i) {
      if (readGenerationFile(genPath).state == SessionState::SignedIn) {
        sawSignedInGen = true;
        break;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    CHECK(sawSignedInGen);
    browser.join();
    // Scope ends: ~AccountHelper() requests shutdownStop and cancels sign-in
    // while recordSignIn() is blocked on accounts.lock.
  }
  heldAccountsLock.reset();

  CHECK(readGenerationFile(accountDir(pc.data.path(), kServer, "u1") / "session.gen").state == SessionState::SignedOut);
  CHECK(pc.record("u1").state == SessionState::SignedOut);
  CHECK(pc.record("u1").accessToken.empty());
  CHECK(pc.record("u1").refreshToken.empty());

  // Subsequent launch discovers the account, stays signed out, and ends the
  // pending server session.
  Outbox restartedOut;
  AccountHelper restarted(pc.helperOptions(), restartedOut.emit());
  CHECK(restartedOut.waitForState([](const auto& s) { return signedOut(s) && s["serverEndPending"] == false; }));
  CHECK(!pc.server.grantActive(1));
#else
  (void)t;
#endif
}

// ASTRA-R3-OTH-18: PipeTransport fails immediately when emit returns false,
// AccountHelper does not permanently drop state updates after a failed emit,
// and StdoutWriter triggers broken teardown on queue overflow instead of
// silently discarding protocol messages.
void stdoutOverflowAndEmitFailureDoNotSilentlyDrop(TestContext& t) {
  // 1. PipeTransport fails immediately when emit returns false.
  {
    PipeTransport transport([](const nlohmann::json&) { return false; });
    HttpRequest req;
    req.method = "GET";
    req.url = kServer + "/fast-fail";
    req.requiredOrigin = kServer;
    req.timeout = std::chrono::seconds(10);
    const auto start = std::chrono::steady_clock::now();
    const HttpResponse resp = transport.send(req);
    const auto elapsed = std::chrono::steady_clock::now() - start;
    CHECK(resp.status == 0);
    CHECK(elapsed < std::chrono::seconds(1));
  }

  // 2. AccountHelper does not record an undelivered state as lastState.
  {
    Computer pc;
    pc.signInElsewhere();
    Outbox out;
    out.setFailEmit(true);
    AccountHelper helper(pc.helperOptions(), out.emit());
    helper.runOnTaskThread([] {});
    CHECK(out.all().empty());
    out.setFailEmit(false);
    helper.handle({{"type", "reload"}});
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
  }

  // 3. StdoutWriter overflow marks broken and fires onBroken instead of
  // silently dropping messages.
#ifndef _WIN32
  {
    std::array<int, 2> fds{-1, -1};
    CHECK(::pipe(fds.data()) == 0);
    if (fds[0] >= 0) {
      UniqueFd readEnd(fds[0]);
      UniqueFd writeEnd(fds[1]);
      // Pre-fill the OS pipe so the writer thread blocks in poll(POLLOUT).
      const int wFlags = ::fcntl(writeEnd.get(), F_GETFL);
      CHECK(wFlags >= 0 && ::fcntl(writeEnd.get(), F_SETFL, addFlag(wFlags, O_NONBLOCK)) == 0);
      const std::string fill(4096, 'A');
      while (::write(writeEnd.get(), fill.data(), fill.size()) > 0) {
      }

      std::atomic<int> brokenCalls{0};
      StdoutWriter writer(writeEnd.get(), WakePipe::create(), 4, 4096, [&] { ++brokenCalls; });
      bool sawFalse = false;
      for (int i = 0; i < 32; ++i) {
        if (!writer.emit({{"type", "response"}, {"id", i}, {"status", 200}, {"error", ""}})) {
          sawFalse = true;
          break;
        }
      }
      CHECK(sawFalse);
      CHECK(writer.broken());
      CHECK(brokenCalls.load() == 1);
      writer.stopAndDrain(std::chrono::milliseconds(200));
    }
  }
#endif
}

// ASTRA-R3-OTH-30: WakePipe initialization is transactional (closes both fds
// on fcntl failure) and invalid WakePipes fall back to bounded polling instead
// of blocking indefinitely in StdoutWriter or readStdinLines.
void wakePipeTransactionalAndBoundedPollingFallback(TestContext& t) {
#ifndef _WIN32
  // 1. Transactional failure closes both fds and returns invalid WakePipe.
  {
    int capturedRead = -1;
    int capturedWrite = -1;
    int calls = 0;
    const WakePipe failed = WakePipe::createWithHooks(
        [&](int* fds) {
          const int rc = ::pipe(fds);
          if (rc == 0) {
            capturedRead = fds[0];
            capturedWrite = fds[1];
          }
          return rc;
        },
        [&](int fd, int cmd, int arg) {
          ++calls;
          if (cmd == F_SETFL) {
            errno = EINVAL;
            return -1;
          }
          if (cmd == F_GETFD || cmd == F_GETFL) {
            return ::fcntl(fd, cmd);
          }
          return ::fcntl(fd, cmd, arg);
        });
    CHECK(!failed.valid());
    CHECK(failed.readFd() == -1);
    CHECK(calls > 0);
    CHECK(capturedRead >= 0 && ::fcntl(capturedRead, F_GETFD) == -1 && errno == EBADF);
    CHECK(capturedWrite >= 0 && ::fcntl(capturedWrite, F_GETFD) == -1 && errno == EBADF);
  }

  // 2. StdoutWriter with an invalid WakePipe still respects stopAndDrain
  // deadline via bounded polling when output pipe is full.
  {
    std::array<int, 2> outFds{-1, -1};
    CHECK(::pipe(outFds.data()) == 0);
    if (outFds[0] >= 0) {
      UniqueFd outRead(outFds[0]);
      UniqueFd outWrite(outFds[1]);
      const int wFlags = ::fcntl(outWrite.get(), F_GETFL);
      CHECK(wFlags >= 0 && ::fcntl(outWrite.get(), F_SETFL, addFlag(wFlags, O_NONBLOCK)) == 0);
      const std::string fill(4096, 'B');
      while (::write(outWrite.get(), fill.data(), fill.size()) > 0) {
      }
      StdoutWriter writer(outWrite.get(), WakePipe{}, 64, size_t{64} * 1024, [] {});
      CHECK(writer.emit({{"type", "ready"}, {"protocol", 2}}));
      std::this_thread::sleep_for(std::chrono::milliseconds(30));
      const auto start = std::chrono::steady_clock::now();
      writer.stopAndDrain(std::chrono::milliseconds(80));
      const auto elapsed = std::chrono::steady_clock::now() - start;
      CHECK(elapsed < std::chrono::seconds(2));
    }
  }

  // 3. readStdinLines with an invalid WakePipe still exits promptly when
  // writer becomes broken (without stdin EOF).
  {
    std::array<int, 2> inFds{-1, -1};
    std::array<int, 2> outFds{-1, -1};
    CHECK(::pipe(inFds.data()) == 0 && ::pipe(outFds.data()) == 0);
    if (inFds[0] >= 0 && outFds[0] >= 0) {
      UniqueFd inRead(inFds[0]);
      UniqueFd inWrite(inFds[1]);
      UniqueFd outRead(outFds[0]);
      UniqueFd outWrite(outFds[1]);
      StdoutWriter writer(outWrite.get(), WakePipe{}, 64, size_t{64} * 1024, [] {});
      // Close read end of stdout so a write breaks stdout.
      outRead.reset();
      std::thread breaker([&] {
        std::this_thread::sleep_for(std::chrono::milliseconds(40));
        (void)writer.emit({{"type", "ready"}, {"protocol", 2}});
      });
      const auto start = std::chrono::steady_clock::now();
      const WakePipe invalidWake;
      readStdinLines([](const std::string&) {}, invalidWake, writer, inRead.get());
      const auto elapsed = std::chrono::steady_clock::now() - start;
      breaker.join();
      CHECK(writer.broken());
      CHECK(elapsed < std::chrono::seconds(2));
      writer.stopAndDrain(std::chrono::milliseconds(100));
    }
  }
#else
  (void)t;
#endif
}

// ASTRA-R3-OTH-21: unexpected exceptions inside worker tasks must settle the
// request cleanly, free its in-flight id, and keep the helper alive.
void workerExceptionSettlesRequestAndStaysAlive(TestContext& t) {
  // Thread affinity: thread-safe. `shouldThrow` is an atomic.
  class ThrowingStore final : public SecretStore {
  public:
    explicit ThrowingStore(SecretStore& inner) : inner_(inner) {}
    bool available() const override { return true; }
    std::optional<std::string> read(std::string_view s, std::string_view a) override {
      if (shouldThrow.load(std::memory_order_acquire)) {
        throw std::runtime_error("injected store failure");
      }
      return inner_.read(s, a);
    }
    SecretReadResult readResult(std::string_view s, std::string_view a) override {
      if (shouldThrow.load(std::memory_order_acquire)) {
        throw std::runtime_error("injected store failure");
      }
      return inner_.readResult(s, a);
    }
    bool write(std::string_view s, std::string_view a, std::string_view v) override { return inner_.write(s, a, v); }
    void remove(std::string_view s, std::string_view a) override { inner_.remove(s, a); }
    std::atomic<bool> shouldThrow{false};

  private:
    SecretStore& inner_;
  };

  Computer pc;
  pc.signInElsewhere();
  ThrowingStore store(pc.keychain);
  Outbox out;
  HelperOptions opts = pc.helperOptions();
  opts.store = &store;
  AccountHelper helper(std::move(opts), out.emit());
  CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));

  // Force the socketToken worker to throw during session lookup/refresh.
  store.shouldThrow.store(true, std::memory_order_release);
  helper.handle({{"type", "reload"}});
  helper.runOnTaskThread([] {});
  helper.handle({{"type", "socketToken"}, {"id", 55}});
  const nlohmann::json failed =
      out.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 55; });
  CHECK(field(failed, "error") == "OFFLINE");

  // Worker pool is still alive and id 55 is free for reuse.
  store.shouldThrow.store(false, std::memory_order_release);
  helper.handle({{"type", "socketToken"}, {"id", 55}});
  const nlohmann::json recovered =
      out.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 55 && m.contains("token"); });
  CHECK(field(recovered, "token") == pc.record().accessToken);
}

// Rule 16 lock hierarchy verification under TSan: concurrent send(), cancel(),
// deliver(), and close() never nest PendingRequest::mutex with
// PipeTransport::mutex_.
void pipeTransportConcurrentCancelDeliverCloseStress(TestContext& t) {
  for (int round = 0; round < 10; ++round) {
    std::mutex sentMutex;
    std::vector<uint64_t> sentIds;
    PipeTransport transport([&](const nlohmann::json& message) {
      if (message["type"] == "http") {
        const std::lock_guard lock(sentMutex);
        sentIds.push_back(message["id"].get<uint64_t>());
      }
      return true;
    });
    // Shared between the test's `driver` thread (which triggers cancel()),
    // each `sender` thread's HttpRequest::cancel, and PipeTransport::send()'s
    // scoped stop_callback (Rule 1).
    std::vector<std::shared_ptr<RequestCancel>> cancels;
    std::vector<std::thread> senders;
    for (int i = 0; i < 8; ++i) {
      // Shared between `cancels` (driven by `driver`), `req.cancel`, and
      // PipeTransport::send() (Rule 1).
      auto c = std::make_shared<RequestCancel>();
      if (i % 3 == 0) {
        c->cancel();
      }
      cancels.push_back(c);
      senders.emplace_back([&, c] {
        HttpRequest req;
        req.method = "GET";
        req.url = kServer + "/stress";
        req.requiredOrigin = kServer;
        req.timeout = std::chrono::milliseconds(500);
        req.cancel = c;
        (void)transport.send(req);
      });
    }
    std::thread driver([&] {
      for (int step = 0; step < 20; ++step) {
        std::vector<uint64_t> ids;
        {
          const std::lock_guard lock(sentMutex);
          ids = sentIds;
        }
        for (const uint64_t id : ids) {
          if (id % 2 == 0) {
            transport.deliver(id, {200, "ok"});
          }
        }
        for (size_t i = 0; i < cancels.size(); ++i) {
          if (i % 2 == 1) {
            cancels[i]->cancel();
          }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
      }
      transport.close();
    });
    for (auto& s : senders) {
      s.join();
    }
    driver.join();
  }
  CHECK(true);
}

// ASTRA-R4-OTH-11: pending revocations belonging to a second (non-selected)
// account must be scheduled and ended independently even while the primary
// account remains signed in.
void pendingRevocationForOtherAccountDrainsWhilePrimarySignedIn(TestContext& t) {
  Computer pc;
  // Primary account u1 is signed in (grant 1).
  pc.signInElsewhere("u1", "Ada");
  // Secondary account u2 has a cancelled sign-in whose handle was persisted
  // (grant 2), both in a signed-out record and via independent spool (grant 3).
  pc.server.addCode("code-u2-rec", "u2", "Bo");
  const TokenResult u2Rec = pc.server.exchangeCode({"code-u2-rec", "v", "http://127.0.0.1/callback", kServer});
  CHECK(recordPendingRevocationHandle(pc.keychain, pc.sessionOptions("u2"), u2Rec.tokens,
                                      std::chrono::milliseconds(500)));

  pc.server.addCode("code-u3-spool", "u3", "Cy");
  const TokenResult u3Spool = pc.server.exchangeCode({"code-u3-spool", "v", "http://127.0.0.1/callback", kServer});
  {
    const auto u3Dir = accountDir(pc.data.path(), kServer, "u3");
    auto heldLock = AccountLock::acquire(u3Dir / "account.lock", std::chrono::seconds(2));
    CHECK(heldLock.has_value());
    CHECK(recordPendingRevocationHandle(pc.keychain, pc.sessionOptions("u3"), u3Spool.tokens,
                                        std::chrono::milliseconds(30)));
  }

  CHECK(pc.server.grantActive(1));
  CHECK(pc.server.grantActive(2));
  CHECK(pc.server.grantActive(3));

  Outbox out;
  AccountHelper helper(pc.helperOptions(), out.emit());
  CHECK(out.waitForState([](const auto& s) {
    return signedInAs(s, "Ada") && s["accountId"] == "u1" && s["serverEndPending"] == false;
  }));
  CHECK(pc.server.grantActive(1));
  CHECK(!pc.server.grantActive(2));
  CHECK(!pc.server.grantActive(3));
}

// ASTRA-R4-OTH-16 (and single absolute queue drain deadline for OTH-14/16):
// POSIX StdoutWriter refuses non-blocking setup failure without starting a
// blocking writer thread, and enforces one absolute drain deadline across the
// entire queue even against a slowly draining reader.
void posixStdoutSetupFailureAndSingleDrainDeadline(TestContext& t) {
#ifndef _WIN32
  // 1. Failing fcntl(F_SETFL, O_NONBLOCK) on a pipe leaves writer not ready
  // and broken without issuing blocking writes.
  {
    std::array<int, 2> fds{-1, -1};
    CHECK(::pipe(fds.data()) == 0);
    if (fds[0] >= 0) {
      UniqueFd readEnd(fds[0]);
      UniqueFd writeEnd(fds[1]);
      StdoutWriter writer(
          StdoutWriter::HooksTag{}, writeEnd.get(), WakePipe::create(), 16, 4096, [] {},
          [](int fd, struct stat* st) { return ::fstat(fd, st); },
          [](int fd, int cmd, int arg) {
            if (cmd == F_SETFL) {
              errno = EPERM;
              return -1;
            }
            return cmd == F_GETFL ? ::fcntl(fd, cmd) : ::fcntl(fd, cmd, arg);
          });
      CHECK(!writer.ready());
      CHECK(writer.broken());
      CHECK(!writer.emit({{"type", "ready"}, {"protocol", 2}}));
      CHECK(writer.stopAndDrain(std::chrono::milliseconds(50)));
    }
  }

  // 2. Failing fstat() leaves writer not ready and broken.
  {
    StdoutWriter writer(
        StdoutWriter::HooksTag{}, -1, WakePipe::create(), 16, 4096, [] {},
        [](int, struct stat*) {
          errno = EBADF;
          return -1;
        },
        [](int, int, int) { return -1; });
    CHECK(!writer.ready());
    CHECK(writer.broken());
    CHECK(!writer.emit({{"type", "ready"}, {"protocol", 2}}));
    CHECK(writer.stopAndDrain(std::chrono::milliseconds(50)));
  }

  // 3. Single absolute drainDeadline across the entire queue: a slow reader
  // draining 1 byte every 20 ms cannot extend stopAndDrain() per message.
  {
    std::array<int, 2> fds{-1, -1};
    CHECK(::pipe(fds.data()) == 0);
    if (fds[0] >= 0) {
      UniqueFd readEnd(fds[0]);
      UniqueFd writeEnd(fds[1]);
      const int wFlags = ::fcntl(writeEnd.get(), F_GETFL);
      CHECK(wFlags >= 0 && ::fcntl(writeEnd.get(), F_SETFL, addFlag(wFlags, O_NONBLOCK)) == 0);
      const std::string fill(4096, 'P');
      while (::write(writeEnd.get(), fill.data(), fill.size()) > 0) {
      }

      StdoutWriter writer(writeEnd.get(), WakePipe::create(), 512, size_t{2} * 1024 * 1024, [] {});
      CHECK(writer.ready());
      const std::string payload(2048, 'X');
      for (int i = 0; i < 64; ++i) {
        CHECK(writer.emit({{"type", "response"}, {"id", i}, {"pad", payload}}));
      }

      const int rFlags = ::fcntl(readEnd.get(), F_GETFL);
      CHECK(rFlags >= 0 && ::fcntl(readEnd.get(), F_SETFL, addFlag(rFlags, O_NONBLOCK)) == 0);
      std::atomic<bool> stopReader{false};
      std::thread slowReader([&] {
        char byte = 0;
        while (!stopReader.load(std::memory_order_acquire)) {
          (void)::read(readEnd.get(), &byte, 1);
          std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
      });

      const auto start = std::chrono::steady_clock::now();
      CHECK(writer.stopAndDrain(std::chrono::milliseconds(100)));
      const auto elapsed = std::chrono::steady_clock::now() - start;
      stopReader.store(true, std::memory_order_release);
      writeEnd.reset();
      slowReader.join();
      CHECK(elapsed < std::chrono::milliseconds(800));
    }
  }
#else
  (void)t;
#endif
}

// ASTRA-R4-OTH-17: a throwing Emit callback during sign-in (including inside
// finishSignIn's state emission) and during worker tasks must never escape a
// native thread or invoke std::terminate().
void throwingEmitterDoesNotTerminateThreads(TestContext& t) {
  // Thread affinity: thread-safe. `shouldThrow` and `throwCount` are atomics;
  // `innerEmit` holds a weak reference to Outbox::State.
  struct ThrowState {
    std::atomic<bool> shouldThrow{true};
    std::atomic<int> throwCount{0};
    AccountHelper::Emit innerEmit;
  };
  Computer pc;
  pc.signInElsewhere();
  Outbox out;
  // Shared between this test frame and the weak emitter callback passed to
  // AccountHelper worker threads so no raw pointers/stack refs cross threads
  // (Rules 1 and 12).
  auto state = std::make_shared<ThrowState>();
  state->innerEmit = out.emit();
  AccountHelper::Emit throwingEmit = [weak = std::weak_ptr<ThrowState>(state)](const nlohmann::json& message) -> bool {
    const auto s = weak.lock();
    if (!s) {
      return false;
    }
    if (s->shouldThrow.load(std::memory_order_acquire)) {
      ++s->throwCount;
      throw std::runtime_error("injected emit failure");
    }
    return s->innerEmit(message);
  };

  {
    AccountHelper helper(pc.helperOptions(), std::move(throwingEmit));
    helper.handle({{"type", "signIn"}});
    helper.handle({{"type", "socketToken"}, {"id", 77}});
    helper.runOnTaskThread([] {});
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    CHECK(state->throwCount.load() > 0);

    // Once the emitter stops throwing, the helper and its threads remain alive
    // and serve requests normally.
    state->shouldThrow.store(false, std::memory_order_release);
    helper.handle({{"type", "reload"}});
    CHECK(out.waitForState([](const auto& s) { return signedInAs(s, "Ada"); }));
    helper.handle({{"type", "socketToken"}, {"id", 78}});
    const auto tok = out.waitFor([](const auto& m) { return m["type"] == "socketTokenResult" && m["id"] == 78; });
    CHECK(field(tok, "token") == pc.record().accessToken);
  }
}

// ASTRA-R4-OTH-26: Outbox::emit() and FakeClock::fn() capture weak state so
// invoking them after their owning test fixture is destroyed is safe.
void testFixtureCallbacksDoNotDangleAfterOwnerDestruction(TestContext& t) {
  AccountHelper::Emit detachedEmit;
  {
    Outbox out;
    detachedEmit = out.emit();
    CHECK(detachedEmit({{"type", "ready"}}));
  }
  CHECK(!detachedEmit({{"type", "afterDestroy"}}));

  std::function<int64_t()> detachedClock;
  {
    FakeClock clock;
    detachedClock = clock.fn();
    CHECK(detachedClock() > 0);
  }
  CHECK(detachedClock() == 0);
}

} // namespace

int main() {
#ifndef _WIN32
  std::signal(SIGPIPE, SIG_IGN);
#endif
  return runTests({
      {"signInElsewhereThenSignOutHere", signInElsewhereThenSignOutHere},
      {"signOutElsewhereShowsHere", signOutElsewhereShowsHere},
      {"signOutDuringHeldRefresh", signOutDuringHeldRefresh},
      {"offlineSignOutEndsLater", offlineSignOutEndsLater},
      {"heldServerEndDoesNotDelaySignOut", heldServerEndDoesNotDelaySignOut},
      {"helperNeverRefreshes", helperNeverRefreshes},
      {"memoryStoreLeavesOtherAppsAlone", memoryStoreLeavesOtherAppsAlone},
      {"policyRefusesSignIn", policyRefusesSignIn},
      {"noServerRefusesSignIn", noServerRefusesSignIn},
      {"browserNotOpened", browserNotOpened},
      {"stateHoldsNoSecret", stateHoldsNoSecret},
      {"pipeTransport", pipeTransport},
      {"dataFolder", dataFolder},
      {"cloudRequestCarriesTheCredential", cloudRequestCarriesTheCredential},
      {"cloudRequestRefusesOddPaths", cloudRequestRefusesOddPaths},
      {"cloudRequestRenewsOnce", cloudRequestRenewsOnce},
      {"signOutElsewhereStopsRequests", signOutElsewhereStopsRequests},
      {"requestCancelStopsARequest", requestCancelStopsARequest},
      {"transferAddsTheAccount", transferAddsTheAccount},
      {"socketTokenFollowsTheSession", socketTokenFollowsTheSession},
      {"threeAppsRenewOnce", threeAppsRenewOnce},
      {"signOutElsewhereDuringHelperRefresh", signOutElsewhereDuringHelperRefresh},
      {"tickerCachesStatusAndDoesNotLoopOnDenial", tickerCachesStatusAndDoesNotLoopOnDenial},
      {"pipeTransportCancelIsImmediate", pipeTransportCancelIsImmediate},
      {"requestCancelAndShutdownUnblockWhileAccountLockHeld", requestCancelAndShutdownUnblockWhileAccountLockHeld},
      {"transferDoesNotStarveSocketToken", transferDoesNotStarveSocketToken},
      {"removedAccountsArePrunedFromSessionCache", removedAccountsArePrunedFromSessionCache},
      {"shutdownDuringAccountsIndexUpsertDoesNotPersistSignedIn",
       shutdownDuringAccountsIndexUpsertDoesNotPersistSignedIn},
      {"stdoutOverflowAndEmitFailureDoNotSilentlyDrop", stdoutOverflowAndEmitFailureDoNotSilentlyDrop},
      {"wakePipeTransactionalAndBoundedPollingFallback", wakePipeTransactionalAndBoundedPollingFallback},
      {"workerExceptionSettlesRequestAndStaysAlive", workerExceptionSettlesRequestAndStaysAlive},
      {"pipeTransportConcurrentCancelDeliverCloseStress", pipeTransportConcurrentCancelDeliverCloseStress},
      {"pendingRevocationForOtherAccountDrainsWhilePrimarySignedIn",
       pendingRevocationForOtherAccountDrainsWhilePrimarySignedIn},
      {"posixStdoutSetupFailureAndSingleDrainDeadline", posixStdoutSetupFailureAndSingleDrainDeadline},
      {"throwingEmitterDoesNotTerminateThreads", throwingEmitterDoesNotTerminateThreads},
      {"testFixtureCallbacksDoNotDangleAfterOwnerDestruction", testFixtureCallbacksDoNotDangleAfterOwnerDestruction},
  });
}
