#include "account_helper.h"

#include "nodetool/account/accounts_index.h"
#include "nodetool/account/cloud_transfer.h"
#include "nodetool/account/origin.h"
#include "nodetool/account/session_record.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <deque>
#include <exception>
#include <map>
#include <set>
#include <stop_token>
#include <string_view>
#include <system_error>
#include <utility>

namespace nodetool::account_helper {

using account::AccountSession;
using account::SessionState;

namespace {

enum class State { SignedOut, SigningIn, SignedIn };

const char* stateName(State state) {
  switch (state) {
  case State::SigningIn:
    return "signingIn";
  case State::SignedIn:
    return "signedIn";
  case State::SignedOut:
    break;
  }
  return "signedOut";
}

// Request threads. Each one blocks on the main process for the length of
// one request, so a few let a slow response not hold the others.
constexpr size_t kRequestThreads = 6;
// Long-running transfer calls (up to 30 min) run on their own pool so they
// never starve short cloud requests or socketToken lookups.
constexpr size_t kTransferThreads = 6;
constexpr size_t kSocketTokenThreads = 2;
// Requests waiting for a thread. More are answered BUSY.
constexpr size_t kMaxQueuedRequests = 256;
constexpr size_t kMaxQueuedTransfers = 64;
constexpr size_t kMaxQueuedSocketTokens = 256;
constexpr std::chrono::milliseconds kDefaultRequestTimeout{30000};
constexpr std::chrono::milliseconds kMaxRequestTimeout{120000};
// Independent bounded lock wait for compensating local sign-out after a
// cancelled sign-in persists or when helper shutdown interrupts sign-in.
constexpr std::chrono::milliseconds kCompensatingLockTimeout{500};

// The shape of a path the main process may ask for. The main process
// applies the list of routes. This rules out what no route has: another
// host, a fragment, a dot segment, and the token endpoints, which a
// credential must never reach on behalf of the renderer.
bool cloudPath(std::string_view path) {
  if (path.empty() || path.size() > 4096 || path.front() != '/' || path.starts_with("//")) {
    return false;
  }
  for (const char c : path) {
    if (c < 0x21 || c > 0x7e || c == '\\' || c == '#') {
      return false;
    }
  }
  const auto hexDigit = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
  };
  const std::string_view route = path.substr(0, path.find('?'));
  std::string decoded;
  decoded.reserve(route.size());
  for (std::size_t i = 0; i < route.size(); ++i) {
    char c = route[i];
    if (c == '%') {
      if (i + 2 >= route.size()) return false;
      const int hi = hexDigit(route[i + 1]);
      const int lo = hexDigit(route[i + 2]);
      if (hi < 0 || lo < 0) return false;
      const auto byte = static_cast<unsigned char>((hi << 4) | lo);
      // Reject control characters, path/query/fragment delimiters that alter routing,
      // and double-encoded '%' in the route component.
      if (byte < 0x20 || byte >= 0x7f || byte == '\\' || byte == '#' || byte == '?' || byte == '%') {
        return false;
      }
      c = static_cast<char>(byte);
      i += 2;
    }
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    decoded.push_back(c);
  }
  if (decoded.empty() || decoded.front() != '/' || decoded.starts_with("//")) {
    return false;
  }
  bool checkedFirstSegment = false;
  std::size_t start = 1;
  while (start <= decoded.size()) {
    const std::size_t slash = decoded.find('/', start);
    const std::string_view segment =
        slash == std::string_view::npos ? std::string_view(decoded).substr(start) : std::string_view(decoded).substr(start, slash - start);
    if (segment == "." || segment == "..") {
      return false;
    }
    if (!checkedFirstSegment && !segment.empty()) {
      checkedFirstSegment = true;
      if (segment == "oauth") {
        return false;
      }
    }
    if (slash == std::string_view::npos) break;
    start = slash + 1;
  }
  return true;
}

bool cloudMethod(std::string_view method) {
  static constexpr std::array<std::string_view, 6> kMethods = {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"};
  return std::find(kMethods.begin(), kMethods.end(), method) != kMethods.end();
}

// The main process's id of a request: a whole number of at least 0.
std::optional<uint64_t> requestId(const nlohmann::json& message) {
  const auto id = message.find("id");
  if (id == message.end() || !id->is_number_integer() || (!id->is_number_unsigned() && id->get<int64_t>() < 0)) {
    return std::nullopt;
  }
  return id->get<uint64_t>();
}

const char* transferStatusName(account::TransferStatus status) {
  switch (status) {
  case account::TransferStatus::Ok:
    return "ok";
  case account::TransferStatus::SignedOut:
    return "signedOut";
  case account::TransferStatus::Offline:
    return "offline";
  case account::TransferStatus::Refused:
    return "refused";
  case account::TransferStatus::LocalUnavailable:
    break;
  }
  return "localUnavailable";
}

// Final non-throwing exception boundary for every native thread entry point
// in AccountHelper so no std::exception or unknown exception can reach
// std::terminate().
template <typename Fn>
void runThreadSafely(const char* threadName, Fn&& fn) noexcept {
  try {
    fn();
  } catch (const std::exception& e) {
    std::fprintf(stderr, "nodetool-account-helper: %s thread failed: %s\n", threadName, e.what());
  } catch (...) {
    std::fprintf(stderr, "nodetool-account-helper: %s thread failed with unknown exception\n", threadName);
  }
}

} // namespace

// The helper's state and the work on it. Every thread of the helper reaches
// it through a shared or weak reference.
//
// Thread affinity: thread-safe. `mutex` guards every member below it.
// `policyAllows` is an atomic that sessions read on any thread.
struct AccountHelper::Core : std::enable_shared_from_this<Core> {
  Core(HelperOptions o, Emit e) : options(std::move(o)), emit(std::move(e)) {}

  const HelperOptions options;
  const Emit emit;
  std::atomic<bool> policyAllows{false};
  // Signalled in ~AccountHelper() to interrupt lock waits and server calls.
  std::stop_source shutdownStop;

  std::mutex mutex;
  std::condition_variable wake;
  std::condition_variable tickerWake;
  std::deque<std::function<void()>> tasks;
  // Server ends, on their own thread, so a server that holds one never
  // delays a sign-out or a state change on `tasks`.
  std::condition_variable networkWake;
  std::deque<std::function<void()>> networkTasks;
  bool serverEndRunning = false;
  // A sign-out came while a server end ran: the next one runs at once.
  bool serverEndAgain = false;
  bool stopping = false;
  State state = State::SignedOut;
  std::string displayName;
  // The signed-in account's id, which the desktop app's caches are keyed by.
  // Empty until the refresh after a sign-in reads it.
  std::string accountId;
  bool serverEndPending = false;
  bool cloudAvailable = true;
  std::string message;
  bool policyMessageShown = false;
  bool browserFailed = false;
  // Set by a cancel for the current attempt, from its start until its
  // credential is stored. The attempt checks it before it waits and after
  // the exchange.
  bool attemptCancelled = false;
  // The sign-in that waits for the browser, owned by the sign-in thread,
  // which sets and clears it.
  account::SignInFlow* flow = nullptr;
  // Shared with the tasks that use it while the index may replace it.
  std::shared_ptr<AccountSession> session;
  // Reuses one AccountSession per listed userId so each account keeps its
  // generation-keyed status cache across ticker ticks. Pruned whenever
  // AccountsIndex::list() drops an account.
  std::map<std::string, std::shared_ptr<AccountSession>> sessionsByUser;
  // Per-account backoff state for pending server-end retries so one offline
  // account never starves another account's pending revocation.
  //
  // Thread affinity: guarded by Core::mutex.
  struct ServerEndRetry {
    unsigned attempt = 0;
    std::optional<int64_t> nextMs;
  };
  std::map<std::string, ServerEndRetry> serverEndRetryByUser;
  std::optional<nlohmann::json> lastState;
  // FIFO queue + drainer flag so state messages always reach emit() in the
  // exact order they were committed under `mutex`, while emit() runs unlocked.
  std::deque<nlohmann::json> pendingStates;
  bool emittingState = false;
  // False until the first read of the record, so the main process never
  // sees a signed-out state that only means "not read yet".
  bool stateKnown = false;
  // One queued protocol-v2 operation (request, transfer, or socketToken) and
  // its cancellation handle.
  //
  // Thread affinity: created on the stdin thread under Core::mutex, moved out
  // and executed on a single worker-pool thread.
  struct QueuedWork {
    uint64_t id = 0;
    std::function<void(std::shared_ptr<account::RequestCancel>)> fn;
    std::function<void()> onException;
    std::shared_ptr<account::RequestCancel> cancel;
  };
  // Protocol version 2: isolated queues for cloud requests, long-running
  // transfers, and fast socketToken lookups, sharing `inFlight` by id.
  std::condition_variable requestWake;
  std::deque<QueuedWork> requestTasks;
  std::condition_variable transferWake;
  std::deque<QueuedWork> transferTasks;
  std::condition_variable socketTokenWake;
  std::deque<QueuedWork> socketTokenTasks;
  std::map<uint64_t, std::shared_ptr<account::RequestCancel>> inFlight;

  int64_t now() const {
    if (options.nowMs) {
      return options.nowMs();
    }
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
  }

  bool post(std::function<void()> task) {
    {
      const std::lock_guard lock(mutex);
      if (stopping) {
        return false;
      }
      tasks.push_back(std::move(task));
    }
    wake.notify_one();
    return true;
  }

  void postNetwork(std::function<void()> task) {
    {
      const std::lock_guard lock(mutex);
      if (stopping) {
        return;
      }
      networkTasks.push_back(std::move(task));
    }
    networkWake.notify_one();
  }

  void runNetwork() {
    for (;;) {
      std::function<void()> task;
      {
        std::unique_lock lock(mutex);
        networkWake.wait(lock, [this] { return stopping || !networkTasks.empty(); });
        if (stopping) {
          return;
        }
        task = std::move(networkTasks.front());
        networkTasks.pop_front();
      }
      try {
        task();
      } catch (const std::exception& e) {
        std::fprintf(stderr, "nodetool-account-helper: network task failed: %s\n", e.what());
        const std::lock_guard lock(mutex);
        serverEndRunning = false;
      } catch (...) {
        std::fprintf(stderr, "nodetool-account-helper: network task failed with unknown exception\n");
        const std::lock_guard lock(mutex);
        serverEndRunning = false;
      }
    }
  }

  void postRefresh() {
    (void)post([weak = weak_from_this()] {
      if (const auto core = weak.lock()) {
        core->refresh();
      }
    });
  }

  void runTasks() {
    for (;;) {
      std::function<void()> task;
      {
        std::unique_lock lock(mutex);
        wake.wait(lock, [this] { return stopping || !tasks.empty(); });
        if (stopping) {
          return;
        }
        task = std::move(tasks.front());
        tasks.pop_front();
      }
      try {
        task();
      } catch (const std::exception& e) {
        std::fprintf(stderr, "nodetool-account-helper: task failed: %s\n", e.what());
      } catch (...) {
        std::fprintf(stderr, "nodetool-account-helper: task failed with unknown exception\n");
      }
    }
  }

  // Non-throwing wrapper around `emit` so an emitter exception can never
  // escape a worker, task, network, or sign-in thread.
  bool safeEmit(const nlohmann::json& payload) const noexcept {
    try {
      return emit(payload);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "nodetool-account-helper: emit failed: %s\n", e.what());
    } catch (...) {
      std::fprintf(stderr, "nodetool-account-helper: emit failed with unknown exception\n");
    }
    return false;
  }

  void runTicker() {
    std::unique_lock lock(mutex);
    while (!stopping) {
      tickerWake.wait_for(lock, options.tick, [this] { return stopping; });
      if (stopping) {
        return;
      }
      if (!tasks.empty()) {
        continue;
      }
      try {
        tasks.push_back([weak = weak_from_this()] {
          if (const auto core = weak.lock()) {
            core->readPolicy();
            core->refresh();
          }
        });
      } catch (const std::exception& e) {
        std::fprintf(stderr, "nodetool-account-helper: ticker enqueue failed: %s\n", e.what());
        continue;
      } catch (...) {
        std::fprintf(stderr, "nodetool-account-helper: ticker enqueue failed with unknown exception\n");
        continue;
      }
      lock.unlock();
      wake.notify_one();
      lock.lock();
    }
  }

  // Sends the state message when it differs from the last one sent. Called
  // with `mutex` held through `lock`, which it releases around the write.
  void emitStateLocked(std::unique_lock<std::mutex>& lock) {
    nlohmann::json next = {{"type", "state"},
                           {"state", stateName(state)},
                           {"displayName", displayName},
                           {"accountId", accountId},
                           {"serverOrigin", options.serverOrigin},
                           {"serverEndPending", serverEndPending},
                           {"cloudAvailable", cloudAvailable},
                           {"keychainAvailable", options.keychainAvailable},
                           {"message", message}};
    if (!stateKnown || (lastState && *lastState == next)) {
      return;
    }
    lastState = next;
    pendingStates.push_back(std::move(next));
    if (emittingState) {
      return;
    }
    emittingState = true;
    // Thread affinity: stack-scoped to the thread holding Core::mutex.
    struct EmitGuard {
      std::unique_lock<std::mutex>& heldLock;
      bool& active;
      EmitGuard(std::unique_lock<std::mutex>& l, bool& a) : heldLock(l), active(a) {}
      EmitGuard(const EmitGuard&) = delete;
      EmitGuard& operator=(const EmitGuard&) = delete;
      ~EmitGuard() {
        if (!heldLock.owns_lock()) {
          heldLock.lock();
        }
        active = false;
      }
    } guard{lock, emittingState};
    while (!pendingStates.empty()) {
      nlohmann::json outgoing = std::move(pendingStates.front());
      pendingStates.pop_front();
      lock.unlock();
      const bool sent = safeEmit(outgoing);
      lock.lock();
      if (!sent) {
        // Transport failed, threw, or is shutting down: do not record this
        // state as delivered.
        lastState.reset();
        pendingStates.clear();
        break;
      }
    }
  }

  // Reads the managed policy. Returns whether it allows the server.
  bool readPolicy() {
    account::PolicyCheck check =
        options.policy ? account::checkServer(options.policy(), options.serverOrigin) : account::PolicyCheck{};
    if (check.decision == account::PolicyDecision::Allowed && options.serverOrigin.empty()) {
      // No browser opens and nothing is sent to a server that is not an
      // HTTPS origin.
      check.decision = account::PolicyDecision::ServerNotAllowed;
      check.reason = "The cloud server address is not an HTTPS address, so sign-in is turned off.";
    }
    const bool allows = check.decision == account::PolicyDecision::Allowed;
    policyAllows.store(allows, std::memory_order_release);
    std::unique_lock lock(mutex);
    cloudAvailable = check.decision != account::PolicyDecision::CloudOff;
    // The policy's reason replaces any message. An allowing policy clears
    // only a reason it showed, never a sign-in's own message.
    if (!allows) {
      message = check.reason;
    } else if (policyMessageShown) {
      message.clear();
    }
    policyMessageShown = !allows;
    emitStateLocked(lock);
    return allows;
  }

  account::AccountSessionOptions sessionOptions(const std::string& userId) {
    account::AccountSessionOptions o;
    o.dataDir = options.dataDir;
    o.serverOrigin = options.serverOrigin;
    o.userId = userId;
    o.nowMs = options.nowMs;
    o.fault = options.fault;
    o.lockTimeout = options.lockTimeout;
    // Runs on the thread that noticed, with no lock held. The helper holds
    // the credential nowhere else, so it only reads the state again. The
    // Core owns the session, so the session holds the Core weakly.
    o.onSignedOut = [weak = weak_from_this()] {
      if (const auto core = weak.lock()) {
        core->postRefresh();
      }
    };
    o.credentialAllowed = [weak = weak_from_this()] {
      const auto core = weak.lock();
      return core && core->policyAllows.load(std::memory_order_acquire);
    };
    return o;
  }

  std::shared_ptr<AccountSession> currentSession() {
    const std::lock_guard lock(mutex);
    return session;
  }

  // Result of scanning `accounts.json` and entry files for the active session
  // plus every account that has pending server-end revocations.
  //
  // Thread affinity: value type returned on the calling thread.
  struct IndexSelection {
    std::shared_ptr<AccountSession> session;
    AccountSession::Status status;
    bool listedInIndex = false;
    std::vector<std::shared_ptr<AccountSession>> pendingSessions;
  };

  void pruneSessions(const std::set<std::string>& activeUsers) {
    const std::lock_guard lock(mutex);
    std::erase_if(sessionsByUser, [&](const auto& entry) { return !activeUsers.contains(entry.first); });
    std::erase_if(serverEndRetryByUser, [&](const auto& entry) { return !activeUsers.contains(entry.first); });
  }

  std::shared_ptr<AccountSession> sessionForUser(const std::string& userId) {
    {
      const std::lock_guard lock(mutex);
      if (session && session->accountId() == userId) {
        sessionsByUser[userId] = session;
        return session;
      }
      if (const auto it = sessionsByUser.find(userId); it != sessionsByUser.end()) {
        return it->second;
      }
    }
    auto created = std::make_shared<AccountSession>(*options.store, *options.endpoint, sessionOptions(userId));
    const std::lock_guard lock(mutex);
    auto& slot = sessionsByUser[userId];
    if (!slot) {
      slot = std::move(created);
    }
    return slot;
  }

  void invalidateStatusCaches() {
    std::vector<std::shared_ptr<AccountSession>> sessions;
    {
      const std::lock_guard lock(mutex);
      if (session) {
        sessions.push_back(session);
      }
      for (const auto& [userId, s] : sessionsByUser) {
        if (s && s != session) {
          sessions.push_back(s);
        }
      }
    }
    for (const auto& s : sessions) {
      s->invalidateStatusCache();
    }
  }

  // The session of the account signed in to this server, read again from
  // `accounts.json` and the generation-cached status at each call, so an
  // account another app signed in to replaces the one held here without
  // re-reading the keychain when `session.gen` has not changed. Always scans
  // every account for this server so pending revocations on another account
  // are scheduled independently of the selected UI account.
  IndexSelection sessionFromIndex() {
    const std::shared_ptr<AccountSession> held = currentSession();
    const std::string origin = account::normalizeOrigin(options.serverOrigin);
    const std::vector<account::AccountEntry> entries = account::AccountsIndex(options.dataDir).list();
    std::set<std::string> activeUsers;
    for (const account::AccountEntry& entry : entries) {
      if (account::normalizeOrigin(entry.serverOrigin) == origin) {
        activeUsers.insert(entry.userId);
      }
    }
    pruneSessions(activeUsers);
    IndexSelection signedIn;
    IndexSelection first;
    std::optional<AccountSession::Status> heldStatus;
    std::vector<std::shared_ptr<AccountSession>> pendingSessions;
    for (const account::AccountEntry& entry : entries) {
      if (account::normalizeOrigin(entry.serverOrigin) != origin) {
        continue;
      }
      // Without a keychain the helper's store is its own memory, which
      // holds no other app's record. An account it can't read is left
      // alone: its repair rule would take the missing record for a
      // sign-out and end that app's session.
      if (!options.keychainAvailable &&
          !account::hasStoredAccountState(*options.store, options.dataDir, options.serverOrigin, entry.userId)) {
        continue;
      }
      std::shared_ptr<AccountSession> candidate = sessionForUser(entry.userId);
      const AccountSession::Status status = candidate->status();
      if (!status.storeAccessDenied && status.serverEndPending) {
        pendingSessions.push_back(candidate);
      }
      if (!signedIn.session && status.state == SessionState::SignedIn) {
        signedIn = {candidate, status, true, {}};
      }
      if (candidate == held) {
        heldStatus = status;
      }
      if (!first.session) {
        first = {std::move(candidate), status, true, {}};
      }
    }
    if (held && !heldStatus) {
      heldStatus = held->status();
      if (!heldStatus->storeAccessDenied && heldStatus->serverEndPending) {
        pendingSessions.push_back(held);
      }
    }
    if (signedIn.session) {
      return {adopt(held, std::move(signedIn.session)), signedIn.status, true, std::move(pendingSessions)};
    }
    if (held) {
      return {held, *heldStatus, activeUsers.contains(held->accountId()), std::move(pendingSessions)};
    }
    if (!first.session) {
      return {{}, {}, false, std::move(pendingSessions)};
    }
    return {adopt(held, std::move(first.session)), first.status, true, std::move(pendingSessions)};
  }

  // Holds `next` unless a sign-in replaced `expected` meanwhile.
  std::shared_ptr<AccountSession> adopt(const std::shared_ptr<AccountSession>& expected,
                                        std::shared_ptr<AccountSession> next) {
    const std::lock_guard lock(mutex);
    if (session == expected) {
      session = std::move(next);
    }
    return session;
  }

  int64_t retryAt(unsigned attempt) const {
    return now() +
           std::chrono::duration_cast<std::chrono::milliseconds>(account::endSessionRetryDelay(attempt)).count();
  }

  // Task thread.
  void refresh() {
    if (options.serverOrigin.empty()) {
      std::unique_lock lock(mutex);
      stateKnown = true;
      emitStateLocked(lock);
      return;
    }
    const IndexSelection selection = sessionFromIndex();
    const std::shared_ptr<AccountSession>& current = selection.session;
    State next = State::SignedOut;
    std::string name;
    std::string id;
    bool pending = false;
    if (current) {
      const bool allowed = policyAllows.load(std::memory_order_acquire);
      // The state comes from the record and the generation file. Reading it
      // never renews a token: only a cloud request does (TC112).
      const AccountSession::Status& status = selection.status;
      if (!status.storeAccessDenied && status.state == SessionState::SignedOut) {
        // A sign-out in another app. The session adopts it, which stops the
        // cloud requests it authorized that are still on the wire (TC119).
        // With the file signed out this makes no server call.
        current->checkGenerationFile(shutdownStop.get_token());
      }
      next = allowed && status.state == SessionState::SignedIn ? State::SignedIn : State::SignedOut;
      name = status.displayName;
      if (next == State::SignedIn) {
        id = current->accountId();
      }
      pending = status.serverEndPending;
    }
    const bool anyPending = pending || !selection.pendingSessions.empty();

    std::vector<std::shared_ptr<AccountSession>> dueSessions;
    {
      std::unique_lock lock(mutex);
      if (current && !selection.listedInIndex && next == State::SignedOut && !pending && session == current) {
        session.reset();
      }
      stateKnown = true;
      if (state != State::SigningIn) {
        state = next;
      }
      displayName = name;
      accountId = id;
      serverEndPending = anyPending;
      std::set<std::string> pendingUserIds;
      for (const auto& s : selection.pendingSessions) {
        if (s) {
          pendingUserIds.insert(s->accountId());
        }
      }
      std::erase_if(serverEndRetryByUser, [&](const auto& item) { return !pendingUserIds.contains(item.first); });
      if (!selection.pendingSessions.empty() && !serverEndRunning) {
        const int64_t currentTime = now();
        for (const auto& s : selection.pendingSessions) {
          if (!s) {
            continue;
          }
          const auto it = serverEndRetryByUser.find(s->accountId());
          if (it == serverEndRetryByUser.end() || !it->second.nextMs || currentTime >= *it->second.nextMs) {
            dueSessions.push_back(s);
          }
        }
        if (!dueSessions.empty()) {
          serverEndRunning = true;
        }
      }
      emitStateLocked(lock);
    }
    if (!dueSessions.empty()) {
      postNetwork([weak = weak_from_this(), dueSessions = std::move(dueSessions)] {
        const auto core = weak.lock();
        if (!core) {
          return;
        }
        // Thread affinity: stack-scoped to networkThread_.
        struct ServerEndResetGuard {
          Core& target;
          bool completed = false;
          explicit ServerEndResetGuard(Core& c) : target(c) {}
          ServerEndResetGuard(const ServerEndResetGuard&) = delete;
          ServerEndResetGuard& operator=(const ServerEndResetGuard&) = delete;
          ~ServerEndResetGuard() {
            if (!completed) {
              const std::lock_guard lock(target.mutex);
              target.serverEndRunning = false;
            }
          }
        } resetGuard{*core};
        std::vector<std::pair<std::string, bool>> results;
        results.reserve(dueSessions.size());
        for (const auto& targetSession : dueSessions) {
          if (core->shutdownStop.stop_requested()) {
            break;
          }
          const bool stillPending =
              targetSession->endPendingSessions(core->shutdownStop.get_token()) == account::ServerEnd::Pending;
          results.emplace_back(targetSession->accountId(), stillPending);
        }
        {
          const std::lock_guard lock(core->mutex);
          core->serverEndRunning = false;
          resetGuard.completed = true;
          const bool retryImmediately = core->serverEndAgain;
          core->serverEndAgain = false;
          for (const auto& [userId, stillPending] : results) {
            if (!stillPending) {
              core->serverEndRetryByUser.erase(userId);
            } else if (retryImmediately) {
              core->serverEndRetryByUser[userId] = ServerEndRetry{0, std::nullopt};
            } else {
              auto& retry = core->serverEndRetryByUser[userId];
              retry.attempt += 1;
              retry.nextMs = core->retryAt(retry.attempt);
            }
          }
        }
        core->postRefresh();
      });
    }
  }

  // The sign-in thread.
  void runSignIn() {
    try {
      account::SignInFlow flowOfAttempt(*options.store, *options.endpoint, sessionOptions({}));
      const std::optional<std::string> url = flowOfAttempt.begin(options.app, options.deviceName);
      if (!url) {
        finishSignInSafe(false, {}, "The sign-in could not open a port on this computer for the browser to return to.");
        return;
      }
      // Thread affinity: stack-scoped to signInThread_.
      struct FlowPublishGuard {
        Core& target;
        account::SignInFlow* published = nullptr;
        explicit FlowPublishGuard(Core& c) : target(c) {}
        FlowPublishGuard(const FlowPublishGuard&) = delete;
        FlowPublishGuard& operator=(const FlowPublishGuard&) = delete;
        ~FlowPublishGuard() {
          if (published != nullptr) {
            const std::lock_guard lock(target.mutex);
            if (target.flow == published) {
              target.flow = nullptr;
            }
          }
        }
      } flowGuard{*this};
      {
        const std::lock_guard lock(mutex);
        flow = &flowOfAttempt;
        flowGuard.published = &flowOfAttempt;
        // A cancel that came before the flow was published.
        if (attemptCancelled || stopping) {
          flowOfAttempt.cancel();
        }
      }
      if (!safeEmit({{"type", "openBrowser"}, {"url", *url}})) {
        {
          const std::lock_guard lock(mutex);
          flow = nullptr;
          flowGuard.published = nullptr;
        }
        finishSignInSafe(false, {}, {});
        return;
      }
      const account::SignInResult result =
          flowOfAttempt.finish(options.signInTimeout, shutdownStop.get_token());
      bool cancelled = false;
      {
        const std::lock_guard lock(mutex);
        flow = nullptr;
        flowGuard.published = nullptr;
        cancelled = attemptCancelled || stopping;
      }
      std::string text;
      switch (result.status) {
      case account::SignInStatus::SignedIn: {
        // Shared with Core::session / sessionsByUser and concurrent requests.
        auto signedIn =
            std::make_shared<AccountSession>(*options.store, *options.endpoint, sessionOptions(result.userId));
        bool publishCancelled = cancelled;
        if (!publishCancelled) {
          // Re-check attemptCancelled under the same lock that adopts the new
          // session and leaves SigningIn, so a signOut or shutdown arriving
          // right after finish() is never clobbered by this sign-in.
          std::unique_lock lock(mutex);
          publishCancelled = attemptCancelled || stopping;
          if (!publishCancelled) {
            sessionsByUser[result.userId] = signedIn;
            session = std::move(signedIn);
            state = State::SignedIn;
            displayName = result.displayName;
            message.clear();
            browserFailed = false;
            emitStateLocked(lock);
            lock.unlock();
            postRefresh();
            return;
          }
        }
        // The cancel, sign-out, or helper shutdown arrived after persistence.
        // Run identity-checked compensation under `account.lock` so a newer
        // session is never signed out and this attempt's revocation handle is
        // ended or durably preserved for retry.
        const auto boundedLock = std::min(options.lockTimeout, kCompensatingLockTimeout);
        const account::CompensationOutcome comp =
            result.persisted
                ? account::compensateSignIn(*options.store, *options.endpoint, sessionOptions(result.userId),
                                            *result.persisted, boundedLock, shutdownStop.get_token())
                : account::CompensationOutcome::Failed;
        finishSignInSafe(false, {},
                         comp == account::CompensationOutcome::Completed
                             ? std::string_view{}
                             : std::string_view{"The cancelled sign-in could not be cleared on this computer."});
        return;
      }
      case account::SignInStatus::Denied:
        text = result.message.empty() ? "The sign-in was declined." : "The sign-in was declined: " + result.message;
        break;
      case account::SignInStatus::TimedOut:
        // A cancel ends the wait the same way. The person chose it.
        break;
      case account::SignInStatus::Failed:
        text = result.message.empty() ? "The sign-in failed." : result.message;
        break;
      }
      finishSignInSafe(false, {}, text);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "nodetool-account-helper: sign-in failed: %s\n", e.what());
      finishSignInSafe(false, {}, "The sign-in failed unexpectedly.");
    } catch (...) {
      std::fprintf(stderr, "nodetool-account-helper: sign-in failed with unknown exception\n");
      finishSignInSafe(false, {}, "The sign-in failed unexpectedly.");
    }
  }

  void finishSignInSafe(bool signedIn, std::string_view name, std::string_view text) noexcept {
    try {
      finishSignIn(signedIn, std::string(name), std::string(text));
    } catch (...) {
      try {
        const std::lock_guard lock(mutex);
        state = State::SignedOut;
        browserFailed = false;
        flow = nullptr;
        message.clear();
        lastState.reset();
        pendingStates.clear();
      } catch (...) {
        std::fputs("nodetool-account-helper: sign-in fallback reset failed\n", stderr);
      }
    }
  }

  void finishSignIn(bool signedIn, const std::string& name, const std::string& text) {
    if (!signedIn) {
      invalidateStatusCaches();
    }
    {
      std::unique_lock lock(mutex);
      state = signedIn ? State::SignedIn : State::SignedOut;
      if (signedIn) {
        displayName = name;
      }
      message = browserFailed && !signedIn
                    ? "The browser could not be opened. Set a default browser, then sign in again."
                    : text;
      browserFailed = false;
      emitStateLocked(lock);
    }
    postRefresh();
  }

  void cancelAttempt(bool becauseBrowserFailed) {
    const std::lock_guard lock(mutex);
    if (state != State::SigningIn) {
      return;
    }
    attemptCancelled = true;
    if (becauseBrowserFailed) {
      browserFailed = true;
    }
    if (flow != nullptr) {
      flow->cancel();
    }
  }

  void runWorkerPool(std::condition_variable& cv, std::deque<QueuedWork>& queue) {
    for (;;) {
      QueuedWork task;
      {
        std::unique_lock lock(mutex);
        cv.wait(lock, [&] { return stopping || !queue.empty(); });
        if (stopping) {
          return;
        }
        task = std::move(queue.front());
        queue.pop_front();
      }
      try {
        task.fn(task.cancel);
      } catch (const std::exception& e) {
        std::fprintf(stderr, "nodetool-account-helper: worker task %llu failed: %s\n",
                     static_cast<unsigned long long>(task.id), e.what());
        forget(task.id);
        if (task.onException) {
          try {
            task.onException();
          } catch (const std::exception& nested) {
            std::fprintf(stderr, "nodetool-account-helper: error settlement failed: %s\n", nested.what());
          } catch (...) {
            std::fprintf(stderr, "nodetool-account-helper: error settlement failed with unknown exception\n");
          }
        }
      } catch (...) {
        std::fprintf(stderr, "nodetool-account-helper: worker task %llu failed with unknown exception\n",
                     static_cast<unsigned long long>(task.id));
        forget(task.id);
        if (task.onException) {
          try {
            task.onException();
          } catch (...) {
            std::fprintf(stderr, "nodetool-account-helper: error settlement failed with unknown exception\n");
          }
        }
      }
    }
  }

  void runRequests() { runWorkerPool(requestWake, requestTasks); }
  void runTransfers() { runWorkerPool(transferWake, transferTasks); }
  void runSocketTokens() { runWorkerPool(socketTokenWake, socketTokenTasks); }

  // Registers the id and queues `work` onto `queue` with its cancel flag.
  // Returns the error to answer at once: INVALID for an id already in flight,
  // BUSY when the queue is full, OFFLINE while the helper stops.
  std::string queueOnPool(uint64_t id, std::condition_variable& cv, std::deque<QueuedWork>& queue, size_t maxQueued,
                          std::function<void(std::shared_ptr<account::RequestCancel>)> work,
                          std::function<void()> onException) {
    // Shared between Core::inFlight (signalled by requestCancel or shutdown)
    // and the worker-pool task / PipeTransport call.
    auto cancel = std::make_shared<account::RequestCancel>();
    {
      const std::lock_guard lock(mutex);
      if (stopping) {
        return "OFFLINE";
      }
      if (inFlight.contains(id)) {
        return "INVALID";
      }
      if (queue.size() >= maxQueued) {
        return "BUSY";
      }
      inFlight.emplace(id, cancel);
      queue.push_back(QueuedWork{id, std::move(work), std::move(onException), std::move(cancel)});
    }
    cv.notify_one();
    return {};
  }

  std::string queueRequest(uint64_t id, std::function<void(std::shared_ptr<account::RequestCancel>)> work,
                           std::function<void()> onException) {
    return queueOnPool(id, requestWake, requestTasks, kMaxQueuedRequests, std::move(work), std::move(onException));
  }

  std::string queueTransfer(uint64_t id, std::function<void(std::shared_ptr<account::RequestCancel>)> work,
                            std::function<void()> onException) {
    return queueOnPool(id, transferWake, transferTasks, kMaxQueuedTransfers, std::move(work), std::move(onException));
  }

  std::string queueSocketToken(uint64_t id, std::function<void(std::shared_ptr<account::RequestCancel>)> work,
                               std::function<void()> onException) {
    return queueOnPool(id, socketTokenWake, socketTokenTasks, kMaxQueuedSocketTokens, std::move(work),
                       std::move(onException));
  }

  void forget(uint64_t id) {
    const std::lock_guard lock(mutex);
    inFlight.erase(id);
  }

  void cancelRequest(uint64_t id) {
    const std::lock_guard lock(mutex);
    if (const auto it = inFlight.find(id); it != inFlight.end()) {
      it->second->cancel();
    }
  }

  // The signed-in session the credential comes from, or null.
  std::shared_ptr<AccountSession> signedInSession() {
    if (!policyAllows.load(std::memory_order_acquire)) {
      return nullptr;
    }
    std::shared_ptr<AccountSession> current = currentSession();
    if (!current) {
      current = sessionFromIndex().session;
    }
    return current;
  }

  void answer(uint64_t id, int status, std::string_view error) {
    forget(id);
    (void)safeEmit({{"type", "response"}, {"id", id}, {"status", status}, {"error", error}});
  }

  // A request thread. One cloud request of the renderer: the request rule
  // before each attach, and on a 401 one renewal and one more send. The
  // main process holds the request's body and headers and the response's,
  // so the helper sees the status only.
  void runCloudRequest(uint64_t id, const std::string& method, const std::string& path,
                       std::chrono::milliseconds timeout, const std::shared_ptr<account::RequestCancel>& mine) {
    const std::shared_ptr<AccountSession> current = signedInSession();
    if (!current) {
      answer(id, 0, "SIGNED_OUT");
      return;
    }
    if (options.transport == nullptr) {
      answer(id, 0, "OFFLINE");
      return;
    }
    std::string rejected;
    for (int attempt = 0; attempt < 2; ++attempt) {
      if (mine->cancelled()) {
        answer(id, 0, "CANCELLED");
        return;
      }
      if (attempt == 1) {
        const account::RefreshOutcome renewed = current->refresh(rejected, mine->stopToken());
        if (mine->cancelled()) {
          answer(id, 0, "CANCELLED");
          return;
        }
        if (renewed == account::RefreshOutcome::SignedOut) {
          answer(id, 0, "SIGNED_OUT");
          return;
        }
        if (renewed == account::RefreshOutcome::Offline) {
          answer(id, 0, "OFFLINE");
          return;
        }
      }
      const account::Authorization auth = current->authorizeRequest(mine->stopToken());
      if (mine->cancelled()) {
        answer(id, 0, "CANCELLED");
        return;
      }
      if (auth.status != account::CredentialStatus::Ready) {
        answer(id, 0, auth.status == account::CredentialStatus::SignedOut ? "SIGNED_OUT" : "OFFLINE");
        return;
      }
      account::HttpRequest request;
      request.method = method;
      request.url = options.serverOrigin + path;
      request.headers = {{"Authorization", "Bearer " + auth.accessToken}};
      request.timeout = timeout;
      request.requiredOrigin = options.serverOrigin;
      request.cancel = auth.cancel;
      const account::HttpResponse response = options.transport->send(request, {{"request", id}}, mine);
      if (mine->cancelled()) {
        answer(id, 0, "CANCELLED");
        return;
      }
      if (auth.cancel->cancelled()) {
        // This app moved to signed out while the request was on the wire.
        answer(id, 0, "SIGNED_OUT");
        return;
      }
      if (response.status == 401 && attempt == 0) {
        rejected = auth.accessToken;
        continue;
      }
      answer(id, response.status, response.status == 0 ? "OFFLINE" : "");
      return;
    }
    answer(id, 401, "");
  }

  // A transfer thread. One call of the local server's transfer router, with
  // the account and, where the procedure carries it, the access token added
  // here (technical design, "Transfer call").
  void runTransfer(uint64_t id, const std::string& procedure, const std::string& inputJson,
                   const std::string& localOrigin, const std::shared_ptr<account::RequestCancel>& mine) {
    const auto finish = [&](std::string_view status, const std::string& reason, nlohmann::json data) {
      forget(id);
      (void)safeEmit(
          {{"type", "transferResult"}, {"id", id}, {"status", status}, {"reason", reason}, {"data", std::move(data)}});
    };
    const std::shared_ptr<AccountSession> current = signedInSession();
    if (!current || current->status().state != SessionState::SignedIn) {
      finish("signedOut", "SIGNED_OUT", nullptr);
      return;
    }
    if (options.transport == nullptr) {
      finish("localUnavailable", "", nullptr);
      return;
    }
    TaggedTransport tagged(*options.transport, {{"transfer", id}}, nullptr);
    account::LocalTransferClient client(tagged, localOrigin, {}, *current, mine);
    const account::LocalTransferClient::Answer result = client.call(procedure, inputJson);
    if (mine->cancelled()) {
      finish("cancelled", "CANCELLED", nullptr);
      return;
    }
    nlohmann::json data = nullptr;
    if (result.status == account::TransferStatus::Ok) {
      data = nlohmann::json::parse(result.data, nullptr, false);
      if (data.is_discarded()) {
        data = nullptr;
      }
    }
    finish(transferStatusName(result.status), result.reason, std::move(data));
  }

  // A socketToken thread. An access token for one WebSocket upgrade to the
  // server (D25). The main process drops it once the socket is open.
  void runSocketToken(uint64_t id, const std::shared_ptr<account::RequestCancel>& mine) {
    const auto finish = [&](nlohmann::json fields) {
      forget(id);
      fields["type"] = "socketTokenResult";
      fields["id"] = id;
      (void)safeEmit(fields);
    };
    if (mine->cancelled()) {
      finish({{"error", "CANCELLED"}});
      return;
    }
    const std::shared_ptr<AccountSession> current = signedInSession();
    if (!current) {
      finish({{"error", "SIGNED_OUT"}});
      return;
    }
    const account::Authorization auth = current->authorizeRequest(mine->stopToken());
    if (mine->cancelled()) {
      finish({{"error", "CANCELLED"}});
      return;
    }
    if (auth.status != account::CredentialStatus::Ready) {
      finish({{"error", auth.status == account::CredentialStatus::SignedOut ? "SIGNED_OUT" : "OFFLINE"}});
      return;
    }
    finish({{"token", auth.accessToken}});
  }

  // Task thread.
  void signOut() {
    std::shared_ptr<AccountSession> current = currentSession();
    if (!current) {
      current = sessionFromIndex().session;
    }
    if (!current) {
      return;
    }
    // The local steps only. The server end follows on the network thread,
    // from refresh(), so this sign-out reaches the other apps at once.
    const bool saved = current->signOutLocally(shutdownStop.get_token());
    if (shutdownStop.stop_requested()) {
      return;
    }
    {
      std::unique_lock lock(mutex);
      serverEndRetryByUser.erase(current->accountId());
      serverEndAgain = serverEndRunning;
      if (!saved) {
        message = "The sign-out could not be saved on this computer. This app no longer uses the sign-in. "
                  "Restart the other NodeTool apps so they stop using it too.";
      }
      emitStateLocked(lock);
    }
    refresh();
  }
};

AccountHelper::AccountHelper(HelperOptions options, Emit emit)
    : core_(std::make_shared<Core>(std::move(options), std::move(emit))) {
  try {
    core_->readPolicy();
    taskThread_ = std::thread([core = core_] { runThreadSafely("task", [&] { core->runTasks(); }); });
    networkThread_ = std::thread([core = core_] { runThreadSafely("network", [&] { core->runNetwork(); }); });
    tickerThread_ = std::thread([core = core_] { runThreadSafely("ticker", [&] { core->runTicker(); }); });
    requestThreads_.reserve(kRequestThreads);
    for (size_t i = 0; i < kRequestThreads; ++i) {
      requestThreads_.emplace_back([core = core_] { runThreadSafely("request", [&] { core->runRequests(); }); });
    }
    core_->postRefresh();
  } catch (...) {
    shutdownAndJoinThreads();
    throw;
  }
}

AccountHelper::~AccountHelper() { shutdownAndJoinThreads(); }

void AccountHelper::shutdownAndJoinThreads() {
  (void)core_->shutdownStop.request_stop();
  {
    const std::lock_guard lock(core_->mutex);
    core_->stopping = true;
    core_->attemptCancelled = true;
    if (core_->flow != nullptr) {
      core_->flow->cancel();
    }
    // Wake every waiting request, transfer, and socketToken immediately.
    for (const auto& [id, cancel] : core_->inFlight) {
      cancel->cancel();
    }
  }
  core_->wake.notify_all();
  core_->tickerWake.notify_all();
  core_->networkWake.notify_all();
  core_->requestWake.notify_all();
  core_->transferWake.notify_all();
  core_->socketTokenWake.notify_all();
  for (std::thread& thread : requestThreads_) {
    if (thread.joinable()) {
      thread.join();
    }
  }
  for (std::thread& thread : transferThreads_) {
    if (thread.joinable()) {
      thread.join();
    }
  }
  for (std::thread& thread : socketTokenThreads_) {
    if (thread.joinable()) {
      thread.join();
    }
  }
  if (signInThread_.joinable()) {
    signInThread_.join();
  }
  if (tickerThread_.joinable()) {
    tickerThread_.join();
  }
  if (taskThread_.joinable()) {
    taskThread_.join();
  }
  if (networkThread_.joinable()) {
    networkThread_.join();
  }
  // Tasks that never started hold the Core. Dropping them ends the cycle.
  const std::lock_guard lock(core_->mutex);
  core_->tasks.clear();
  core_->networkTasks.clear();
  core_->requestTasks.clear();
  core_->transferTasks.clear();
  core_->socketTokenTasks.clear();
  core_->pendingStates.clear();
}

void AccountHelper::runOnTaskThread(const std::function<void()>& fn) {
  // Thread affinity: thread-safe. `mutex` guards `done` and `error`.
  struct DoneState {
    std::mutex mutex;
    std::condition_variable signal;
    bool done = false;
    std::exception_ptr error;
  };
  // Shared between runOnTaskThread() and the task lambda posted to taskThread_
  // so no stack references cross threads (Rule 12).
  auto state = std::make_shared<DoneState>();
  const bool queued = core_->post([state, fn] {
    try {
      fn();
    } catch (...) {
      const std::lock_guard lock(state->mutex);
      state->error = std::current_exception();
    }
    {
      const std::lock_guard lock(state->mutex);
      state->done = true;
    }
    state->signal.notify_all();
  });
  if (!queued) {
    return;
  }
  std::unique_lock lock(state->mutex);
  state->signal.wait(lock, [&state] { return state->done; });
  if (state->error) {
    std::rethrow_exception(state->error);
  }
}

void AccountHelper::handle(const nlohmann::json& message) {
  if (!message.is_object()) {
    return;
  }
  const auto type = message.find("type");
  if (type == message.end() || !type->is_string()) {
    return;
  }
  const std::string& name = type->get_ref<const std::string&>();
  if (name == "signIn") {
    signIn();
  } else if (name == "cancelSignIn") {
    core_->cancelAttempt(false);
  } else if (name == "browserResult") {
    const auto opened = message.find("opened");
    if (opened == message.end() || !opened->is_boolean() || !opened->get<bool>()) {
      core_->cancelAttempt(true);
    }
  } else if (name == "signOut") {
    core_->cancelAttempt(false);
    (void)core_->post([core = core_] { core->signOut(); });
  } else if (name == "request" || name == "transfer" || name == "socketToken") {
    handleRequest(name, message);
  } else if (name == "requestCancel") {
    if (const auto id = requestId(message)) {
      core_->cancelRequest(*id);
    }
  } else if (name == "reload") {
    (void)core_->post([core = core_] {
      core->readPolicy();
      core->invalidateStatusCaches();
      core->refresh();
    });
  }
}

void AccountHelper::handleRequest(const std::string& name, const nlohmann::json& message) {
  const std::optional<uint64_t> parsedId = requestId(message);
  if (!parsedId) {
    return;
  }
  const uint64_t id = *parsedId;
  const auto text = [&](const char* key) {
    const auto it = message.find(key);
    return it != message.end() && it->is_string() ? it->get<std::string>() : std::string();
  };
  const auto refuse = [&](const std::string& error) {
    if (name == "transfer") {
      (void)core_->safeEmit(
          {{"type", "transferResult"}, {"id", id}, {"status", "refused"}, {"reason", error}, {"data", nullptr}});
    } else if (name == "socketToken") {
      (void)core_->safeEmit({{"type", "socketTokenResult"}, {"id", id}, {"error", error}});
    } else {
      (void)core_->safeEmit({{"type", "response"}, {"id", id}, {"status", 0}, {"error", error}});
    }
  };
  std::string error;
  if (name == "request") {
    std::string method = text("method");
    std::string path = text("path");
    if (!cloudMethod(method) || !cloudPath(path)) {
      refuse("INVALID");
      return;
    }
    std::chrono::milliseconds timeout = kDefaultRequestTimeout;
    if (const auto ms = message.find("timeoutMs"); ms != message.end() && ms->is_number_integer()) {
      timeout = std::clamp(std::chrono::milliseconds(ms->get<int64_t>()), std::chrono::milliseconds(1000),
                           kMaxRequestTimeout);
    }
    error = core_->queueRequest(
        id,
        [core = core_, id, method = std::move(method), path = std::move(path), timeout](auto cancel) {
          core->runCloudRequest(id, method, path, timeout, cancel);
        },
        [core = core_, id] { core->answer(id, 0, "OFFLINE"); });
  } else if (name == "transfer") {
    std::string procedure = text("procedure");
    std::string localOrigin = text("localOrigin");
    const auto input = message.find("input");
    if (!account::LocalTransferClient::carriesToken(procedure) || !account::isLoopbackHttpOrigin(localOrigin) ||
        input == message.end() || !input->is_object()) {
      refuse("INVALID");
      return;
    }
    std::string inputJson = input->dump();
    if (!ensureTransferThreads()) {
      refuse("BUSY");
      return;
    }
    error = core_->queueTransfer(
        id,
        [core = core_, id, procedure = std::move(procedure), inputJson = std::move(inputJson),
         localOrigin = std::move(localOrigin)](auto cancel) {
          core->runTransfer(id, procedure, inputJson, localOrigin, cancel);
        },
        [core = core_, id] {
          (void)core->safeEmit({{"type", "transferResult"},
                                {"id", id},
                                {"status", "localUnavailable"},
                                {"reason", ""},
                                {"data", nullptr}});
        });
  } else {
    if (!ensureSocketTokenThreads()) {
      refuse("BUSY");
      return;
    }
    error = core_->queueSocketToken(
        id, [core = core_, id](auto cancel) { core->runSocketToken(id, cancel); },
        [core = core_, id] { (void)core->safeEmit({{"type", "socketTokenResult"}, {"id", id}, {"error", "OFFLINE"}}); });
  }
  if (!error.empty()) {
    refuse(error);
  }
}

bool AccountHelper::ensureTransferThreads() {
  if (!transferThreads_.empty()) {
    return true;
  }
  transferThreads_.reserve(kTransferThreads);
  for (size_t i = 0; i < kTransferThreads; ++i) {
    try {
      transferThreads_.emplace_back([core = core_] { runThreadSafely("transfer", [&] { core->runTransfers(); }); });
    } catch (const std::system_error& e) {
      std::fprintf(stderr, "nodetool-account-helper: failed to start transfer worker %zu: %s\n", i, e.what());
      break;
    }
  }
  return !transferThreads_.empty();
}

bool AccountHelper::ensureSocketTokenThreads() {
  if (!socketTokenThreads_.empty()) {
    return true;
  }
  socketTokenThreads_.reserve(kSocketTokenThreads);
  for (size_t i = 0; i < kSocketTokenThreads; ++i) {
    try {
      socketTokenThreads_.emplace_back(
          [core = core_] { runThreadSafely("socketToken", [&] { core->runSocketTokens(); }); });
    } catch (const std::system_error& e) {
      std::fprintf(stderr, "nodetool-account-helper: failed to start socketToken worker %zu: %s\n", i, e.what());
      break;
    }
  }
  return !socketTokenThreads_.empty();
}

void AccountHelper::signIn() {
  {
    const std::lock_guard lock(core_->mutex);
    if (core_->state == State::SigningIn || core_->stopping) {
      return;
    }
  }
  if (!core_->readPolicy()) {
    return;
  }
  {
    std::unique_lock lock(core_->mutex);
    core_->attemptCancelled = false;
    core_->browserFailed = false;
    core_->state = State::SigningIn;
    core_->message.clear();
    core_->emitStateLocked(lock);
  }
  if (signInThread_.joinable()) {
    // The last sign-in posted its result, so its thread is ending.
    signInThread_.join();
  }
  try {
    signInThread_ = std::thread([core = core_] { runThreadSafely("signIn", [&] { core->runSignIn(); }); });
  } catch (const std::system_error& e) {
    std::fprintf(stderr, "nodetool-account-helper: failed to start sign-in thread: %s\n", e.what());
    core_->finishSignInSafe(false, {}, "The sign-in could not be started on this computer.");
  }
}

// Final non-throwing exception boundary for every native thread entry point
// in AccountHelper so no std::exception or unknown exception can reach
// std::terminate().
template <typename Fn>
void runThreadSafely(const char* threadName, Fn&& fn) noexcept {
  try {
    fn();
  } catch (const std::exception& e) {
    std::fprintf(stderr, "nodetool-account-helper: %s thread failed: %s\n", threadName, e.what());
  } catch (...) {
    std::fprintf(stderr, "nodetool-account-helper: %s thread failed with unknown exception\n", threadName);
  }
}

} // namespace nodetool::account_helper
