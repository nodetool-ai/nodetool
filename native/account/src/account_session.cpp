#include "nodetool/account/account_session.h"

#include "nodetool/account/accounts_index.h"
#include "nodetool/account/crypto.h"
#include "nodetool/account/origin.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <map>
#include <system_error>

namespace nodetool::account {
namespace {

int64_t systemNowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

// How often a refresh starts again after a sign-out intervened, before it
// gives up as offline. One restart reads the signed-out record and stops, so
// a second only happens when the record changed again meanwhile.
constexpr int kRefreshAttempts = 3;

void signOutRecord(SessionRecord& record, uint64_t generation) {
  record.state = SessionState::SignedOut;
  record.generation = generation;
  record.refreshToken.clear();
  record.accessToken.clear();
  record.accessExpiresAtMs = 0;
  if (!record.revocationHandle.empty()) {
    record.handlePending = true;
  }
}

std::filesystem::path pendingRevocationsDir(const std::filesystem::path& dir) { return dir / "pending-revocations"; }

bool isSpooledKeyName(std::string_view name) {
  if (name.size() != 32) {
    return false;
  }
  return std::all_of(name.begin(), name.end(), [](unsigned char c) { return std::isxdigit(c) != 0; });
}

std::string pendingRevocationKey(std::string_view revocationHandle) {
  const auto digest = sha256(revocationHandle);
  return hexEncode(digest.data(), digest.size()).substr(0, 32);
}

std::string pendingRevocationKeychainAccount(std::string_view serverOrigin, std::string_view userId,
                                             std::string_view key) {
  return keychainAccount(serverOrigin, userId) + "#pending#" + std::string(key);
}

std::vector<std::string> listSpooledPendingKeys(const std::filesystem::path& dir) {
  std::vector<std::string> keys;
  const auto spoolDir = pendingRevocationsDir(dir);
  std::error_code ec;
  for (const auto& entry : std::filesystem::directory_iterator(spoolDir, ec)) {
    if (ec) {
      break;
    }
    std::error_code statusEc;
    const auto st = entry.symlink_status(statusEc);
    if (statusEc || !std::filesystem::is_regular_file(st)) {
      continue;
    }
    const std::string name = entry.path().filename().string();
    if (isSpooledKeyName(name)) {
      keys.push_back(name);
    }
  }
  std::sort(keys.begin(), keys.end());
  return keys;
}

bool hasSpooledPendingRevocations(const std::filesystem::path& dir) { return !listSpooledPendingKeys(dir).empty(); }

void removeSpooledMarker(const std::filesystem::path& dir, std::string_view key) {
  const auto spoolDir = pendingRevocationsDir(dir);
  std::error_code ec;
  std::filesystem::remove(spoolDir / std::string(key), ec);
  std::error_code dirEc;
  std::filesystem::remove(spoolDir, dirEc);
}

void removeSpooledPendingRevocation(SecretStore& store, const std::filesystem::path& dir,
                                    std::string_view serverOrigin, std::string_view userId, std::string_view key) {
  // Remove the marker file first, then the SecretStore item, so a crash
  // between the two never leaves a marker pointing to a missing secret.
  removeSpooledMarker(dir, key);
  store.remove(kKeychainService, pendingRevocationKeychainAccount(serverOrigin, userId, key));
}

bool writeSpooledPendingRevocation(SecretStore& store, const std::filesystem::path& dir, std::string_view serverOrigin,
                                   std::string_view userId, std::string_view displayName,
                                   std::string_view revocationHandle) {
  if (userId.empty() || revocationHandle.empty()) {
    return false;
  }
  const std::string key = pendingRevocationKey(revocationHandle);
  const std::string itemAccount = pendingRevocationKeychainAccount(serverOrigin, userId, key);
  // Write the SecretStore item first, then the non-secret marker file, so any
  // reader that observes the marker can read the handle immediately.
  if (!store.write(kKeychainService, itemAccount, revocationHandle)) {
    return false;
  }
  const auto markerPath = pendingRevocationsDir(dir) / key;
  if (!writeFileAtomically(markerPath, "{\"version\":1}\n")) {
    store.remove(kKeychainService, itemAccount);
    return false;
  }
  std::error_code ec;
  if (!std::filesystem::exists(dir / "entry.json", ec)) {
    if (!writeAccountEntry(dir, {std::string(serverOrigin), std::string(userId), std::string(displayName)})) {
      removeSpooledPendingRevocation(store, dir, serverOrigin, userId, key);
      return false;
    }
  }
  return true;
}

struct SpooledPendingRead {
  bool storeFailed = false;
  std::vector<std::pair<std::string, std::string>> items;
  std::vector<std::string> missingKeys;
};

SpooledPendingRead readSpooledPendingRevocations(SecretStore& store, const std::filesystem::path& dir,
                                                 std::string_view serverOrigin, std::string_view userId) {
  SpooledPendingRead out;
  for (const std::string& key : listSpooledPendingKeys(dir)) {
    const SecretReadResult raw =
        store.readResult(kKeychainService, pendingRevocationKeychainAccount(serverOrigin, userId, key));
    if (raw.status == SecretReadStatus::Ok) {
      if (!raw.value.empty()) {
        out.items.emplace_back(key, raw.value);
      } else {
        out.missingKeys.push_back(key);
      }
    } else if (raw.status == SecretReadStatus::NotFound) {
      out.missingKeys.push_back(key);
    } else {
      out.storeFailed = true;
    }
  }
  return out;
}

void appendUniquePendingHandle(SessionRecord& record, std::string_view handle) {
  if (handle.empty()) {
    return;
  }
  const auto existing = record.pendingHandles();
  if (std::find(existing.begin(), existing.end(), handle) != existing.end()) {
    return;
  }
  if (record.state == SessionState::SignedOut && record.revocationHandle.empty()) {
    record.revocationHandle = std::string(handle);
    record.handlePending = true;
  } else {
    record.earlierPendingHandles.emplace_back(handle);
  }
}

std::string displayNameFromEntryFile(const std::filesystem::path& dir) {
  const auto raw = readWholeFile(dir / "entry.json");
  if (!raw) {
    return {};
  }
  const auto j = nlohmann::json::parse(*raw, nullptr, false);
  if (!j.is_object()) {
    return {};
  }
  const auto it = j.find("display_name");
  return it != j.end() && it->is_string() ? it->get<std::string>() : std::string();
}

// Merges any independent per-handle spooled revocations into `read.record`
// while holding `account.lock`. Never promotes a signed-out account to signed
// in and never overwrites an existing signed-in session's tokens.
bool mergeSpooledIntoRecordLocked(SecretStore& store, const std::filesystem::path& dir, std::string_view serverOrigin,
                                  std::string_view userId, std::string_view account, SessionRecordRead& read,
                                  const GenerationStamp& stamp, uint64_t marker, bool& mutated) {
  mutated = false;
  if (read.storeFailed()) {
    return false;
  }
  const SpooledPendingRead spooled = readSpooledPendingRevocations(store, dir, serverOrigin, userId);
  for (const std::string& missingKey : spooled.missingKeys) {
    removeSpooledMarker(dir, missingKey);
  }
  if (spooled.items.empty()) {
    return !spooled.storeFailed;
  }
  SessionRecord updated;
  bool keepSignedIn = false;
  if (read.record) {
    updated = *read.record;
    const bool effectivelySignedOut =
        updated.state == SessionState::SignedOut || updated.generation <= marker ||
        (stamp.generation > updated.generation && stamp.state == SessionState::SignedOut);
    if (effectivelySignedOut) {
      const uint64_t next = std::max({stamp.generation, marker, updated.generation}) + 1;
      signOutRecord(updated, next);
    } else {
      keepSignedIn = true;
    }
  } else {
    updated.state = SessionState::SignedOut;
    updated.generation = std::max(stamp.generation, marker) + 1;
    updated.userId = std::string(userId);
    updated.displayName = displayNameFromEntryFile(dir);
  }
  for (const auto& [key, handle] : spooled.items) {
    appendUniquePendingHandle(updated, handle);
  }
  if (!writeSessionRecord(store, account, updated)) {
    return false;
  }
  if (!keepSignedIn) {
    (void)writeGenerationFile(dir / "session.gen", {updated.generation, SessionState::SignedOut});
  }
  for (const auto& [key, handle] : spooled.items) {
    removeSpooledPendingRevocation(store, dir, serverOrigin, userId, key);
  }
  read.status = SecretReadStatus::Ok;
  read.record = std::move(updated);
  mutated = true;
  return !spooled.storeFailed;
}

bool forgetHandleUnderLock(SecretStore& store, const std::filesystem::path& dir, std::string_view account,
                           std::string_view handle, std::chrono::milliseconds lockTimeout, std::stop_token stop) {
  const auto lock = AccountLock::acquire(dir / "account.lock", lockTimeout, std::move(stop));
  if (!lock) {
    return false;
  }
  const SessionRecordRead currentRead = readSessionRecordResult(store, account);
  if (currentRead.storeFailed()) {
    return false;
  }
  if (auto current = currentRead.record) {
    const auto pending = current->pendingHandles();
    if (std::find(pending.begin(), pending.end(), handle) != pending.end()) {
      current->forgetHandle(handle);
      if (current->state == SessionState::SignedOut && current->pendingHandles().empty()) {
        store.remove(kKeychainService, account);
      } else if (!writeSessionRecord(store, account, *current)) {
        return false;
      }
    }
  }
  return true;
}

bool matchesPersistedSignIn(const SessionRecord& record, const PersistedSignIn& target) {
  if (record.state != SessionState::SignedIn) {
    return false;
  }
  if (record.revocationHandle != target.revocationHandle) {
    return false;
  }
  if (!target.sessionId.empty() && record.sessionId != target.sessionId) {
    return false;
  }
  return record.generation >= target.generation;
}

} // namespace

std::chrono::seconds endSessionRetryDelay(unsigned attempt) {
  constexpr int64_t kFirst = 5;
  constexpr int64_t kLast = 15 * 60;
  int64_t delay = kFirst;
  for (unsigned i = 0; i < attempt && delay < kLast; ++i) {
    delay *= 2;
  }
  return std::chrono::seconds(std::min(delay, kLast));
}

AccountSession::AccountSession(SecretStore& store, TokenEndpoint& endpoint, AccountSessionOptions options)
    : store_(store), endpoint_(endpoint), options_(std::move(options)),
      dir_(account::accountDir(options_.dataDir, options_.serverOrigin, options_.userId)),
      keychainAccount_(keychainAccount(options_.serverOrigin, options_.userId)),
      origin_(canonicalHttpsOrigin(options_.serverOrigin).value_or(std::string())),
      endpointMismatch_(!endpoint.serverOrigin().empty() && endpoint.serverOrigin() != origin_) {}

int64_t AccountSession::now() const { return options_.nowMs ? options_.nowMs() : systemNowMs(); }

void AccountSession::fault(FaultPoint point) const {
  if (options_.fault) {
    options_.fault(point);
  }
}

AccountSession::Held AccountSession::heldFrom(const SessionRecord& record) const {
  Held held;
  held.generation = record.generation;
  held.state = record.state;
  if (record.state == SessionState::SignedIn) {
    held.accessToken = record.accessToken;
    held.accessExpiresAtMs = record.accessExpiresAtMs;
  }
  return held;
}

void AccountSession::adopt(const Held& next) {
  bool signedOutNow = false;
  {
    const std::lock_guard lock(mutex_);
    const bool wasSignedIn = held_ && held_->state == SessionState::SignedIn;
    held_ = next;
    signedOutNow = wasSignedIn && next.state == SessionState::SignedOut;
    if (next.state == SessionState::SignedOut) {
      // No request authorized while signed in may start or go on.
      for (const auto& weak : requests_) {
        if (const auto request = weak.lock()) {
          request->cancel();
        }
      }
      requests_.clear();
    }
  }
  if (signedOutNow && options_.onSignedOut) {
    options_.onSignedOut();
  }
}

uint64_t AccountSession::signOutMarker() const { return readGenerationFile(signOutMarkerPath()).generation; }

void AccountSession::invalidateStatusCache() {
  const std::lock_guard lock(mutex_);
  cachedStatus_.reset();
}

bool AccountSession::publishSignOut(SessionRecord record, uint64_t atLeast) {
  const GenerationStamp stamp = readGenerationFile(generationPath());
  const uint64_t next = std::max({stamp.generation, record.generation, signOutMarker(), atLeast}) + 1;
  // The marker first: from this write on, no credential of this generation
  // or lower is used, whatever a refresh in flight writes after it.
  bool saved = writeGenerationFile(signOutMarkerPath(), {next, SessionState::SignedOut});
  saved = writeGenerationFile(generationPath(), {next, SessionState::SignedOut}) && saved;
  fault(FaultPoint::AfterGenerationWrite);
  signOutRecord(record, next);
  const bool recordSaved = writeSessionRecord(store_, keychainAccount_, record);
  if (!recordSaved) {
    // The record still holds the session as signed in, with no handle
    // pending. Keep the handles here so the server end can reach them.
    const std::lock_guard lock(mutex_);
    for (const std::string& handle : record.pendingHandles()) {
      if (std::find(unsavedHandles_.begin(), unsavedHandles_.end(), handle) == unsavedHandles_.end()) {
        unsavedHandles_.push_back(handle);
      }
    }
  }
  invalidateStatusCache();
  Held signedOut;
  signedOut.generation = next;
  adopt(signedOut);
  return saved && recordSaved;
}

SessionRecordRead AccountSession::repairLocked() {
  const GenerationStamp stamp = readGenerationFile(generationPath());
  const uint64_t marker = signOutMarker();
  SessionRecordRead read = readSessionRecordResult(store_, keychainAccount_);
  if (read.storeFailed()) {
    // A denied or failed keychain read does not mean the record was deleted.
    // Leave session.gen untouched so other apps keep their session.
    return read;
  }
  bool mergedSpooled = false;
  (void)mergeSpooledIntoRecordLocked(store_, dir_, options_.serverOrigin, options_.userId, keychainAccount_, read,
                                     stamp, marker, mergedSpooled);
  if (mergedSpooled) {
    invalidateStatusCache();
  }
  const GenerationStamp currentStamp = mergedSpooled ? readGenerationFile(generationPath()) : stamp;
  if (read.record && read.record->state == SessionState::SignedIn && read.record->generation <= marker) {
    // A refresh published after a sign-out that did not hold the lock. The
    // sign-out wins.
    publishSignOut(*read.record, 0);
    signOutRecord(*read.record, readGenerationFile(generationPath()).generation);
    return read;
  }
  if (!read.record) {
    // No record: nothing to sign in with. A file that still says signed in
    // is set to signed out so the other app stops too.
    if (currentStamp.state == SessionState::SignedIn) {
      writeGenerationFile(generationPath(), {currentStamp.generation + 1, SessionState::SignedOut});
      invalidateStatusCache();
    }
    return read;
  }
  if (currentStamp.generation > read.record->generation) {
    if (currentStamp.state == SessionState::SignedOut) {
      // A sign-out stopped between its two writes. Complete it.
      signOutRecord(*read.record, currentStamp.generation);
      writeSessionRecord(store_, keychainAccount_, *read.record);
      invalidateStatusCache();
    } else {
      // A refresh stopped between its two writes. The record still holds
      // the refresh token the server rotated, which the lost-rotation rule
      // accepts once more.
      writeGenerationFile(generationPath(), {read.record->generation, read.record->state});
      invalidateStatusCache();
    }
  } else if (currentStamp.generation < read.record->generation ||
             (currentStamp.generation == read.record->generation && currentStamp.state != read.record->state)) {
    // A sign-in stopped between its two writes, or the file was lost.
    writeGenerationFile(generationPath(), {read.record->generation, read.record->state});
    invalidateStatusCache();
  }
  return read;
}

Credential AccountSession::credentialForRequest(std::stop_token stop) {
  if (options_.credentialAllowed && !options_.credentialAllowed()) {
    return {CredentialStatus::SignedOut, {}};
  }
  const GenerationStamp stamp = readGenerationFile(generationPath());
  const uint64_t marker = signOutMarker();
  {
    const std::lock_guard lock(mutex_);
    if (held_ && held_->generation == stamp.generation && held_->state == stamp.state &&
        (held_->state == SessionState::SignedOut || held_->generation > marker)) {
      if (held_->state == SessionState::SignedOut) {
        return {CredentialStatus::SignedOut, {}};
      }
      if (held_->accessExpiresAtMs - now() > kRefreshMarginMs) {
        return {CredentialStatus::Ready, held_->accessToken};
      }
    }
  }
  switch (refresh({}, stop)) {
  case RefreshOutcome::Adopted:
  case RefreshOutcome::Refreshed: {
    // Compare once more: a sign-out that landed during the refresh changed
    // the file, and the request is then not sent.
    const GenerationStamp after = readGenerationFile(generationPath());
    const uint64_t markerAfter = signOutMarker();
    const std::lock_guard lock(mutex_);
    if (held_ && held_->state == SessionState::SignedIn && held_->generation == after.generation &&
        after.state == SessionState::SignedIn && held_->generation > markerAfter) {
      return {CredentialStatus::Ready, held_->accessToken};
    }
    return {after.state == SessionState::SignedOut ? CredentialStatus::SignedOut : CredentialStatus::Offline,
            {}};
  }
  case RefreshOutcome::SignedOut:
    return {CredentialStatus::SignedOut, {}};
  case RefreshOutcome::Offline:
    break;
  }
  return {CredentialStatus::Offline, {}};
}

Authorization AccountSession::authorizeRequest(std::stop_token stop) {
  const Credential credential = credentialForRequest(stop);
  Authorization out;
  out.status = credential.status;
  if (credential.status != CredentialStatus::Ready) {
    return out;
  }
  const std::lock_guard lock(mutex_);
  // Registered under the same mutex adopt() cancels under: a sign-out this
  // app noticed since the check above refuses the request here, and one it
  // notices later cancels it.
  if (!held_ || held_->state != SessionState::SignedIn || held_->accessToken != credential.accessToken) {
    out.status = CredentialStatus::SignedOut;
    return out;
  }
  std::erase_if(requests_, [](const std::weak_ptr<RequestCancel>& weak) { return weak.expired(); });
  out.accessToken = credential.accessToken;
  out.cancel = std::make_shared<RequestCancel>();
  requests_.push_back(out.cancel);
  return out;
}

RefreshOutcome AccountSession::refresh(std::string_view rejectedAccessToken, std::stop_token stop) {
  if (options_.credentialAllowed && !options_.credentialAllowed()) {
    return RefreshOutcome::SignedOut;
  }
  std::unique_lock operation(operationMutex_, std::defer_lock);
  while (!operation.try_lock_for(std::chrono::milliseconds(5))) {
    if (stop.stop_requested()) {
      return RefreshOutcome::Offline;
    }
  }
  if (endpointMismatch_) {
    // The refresh token never goes to a server the session did not sign in
    // to.
    return RefreshOutcome::Offline;
  }
  for (int attempt = 0; attempt < kRefreshAttempts; ++attempt) {
    // Step 1.
    const auto lock = AccountLock::acquire(lockPath(), options_.lockTimeout, stop);
    if (!lock || stop.stop_requested()) {
      return RefreshOutcome::Offline;
    }
    SessionRecordRead read = repairLocked();
    if (read.storeFailed()) {
      return RefreshOutcome::Offline;
    }
    // Step 2.
    const GenerationStamp before = readGenerationFile(generationPath());
    auto& record = read.record;
    if (!record || record->state == SessionState::SignedOut || record->generation <= signOutMarker()) {
      Held signedOut;
      signedOut.generation = before.generation;
      adopt(signedOut);
      return RefreshOutcome::SignedOut;
    }
    // Step 3: the other app renewed the token already.
    const bool rejected = !rejectedAccessToken.empty() && record->accessToken == rejectedAccessToken;
    if (!rejected && record->accessExpiresAtMs - now() > kRefreshMarginMs) {
      adopt(heldFrom(*record));
      return RefreshOutcome::Adopted;
    }
    // Step 4.
    const TokenResult result = endpoint_.refreshUntilStopped(record->refreshToken, stop);
    if (stop.stop_requested()) {
      // The server may have rotated the refresh token. The lost-rotation
      // rule accepts the stored one once more.
      return RefreshOutcome::Offline;
    }
    // Step 5: a sign-out intervened. Its tokens are never stored.
    if (readGenerationFile(generationPath()) != before || signOutMarker() > before.generation) {
      continue;
    }
    fault(FaultPoint::BeforeRefreshPublish);
    const uint64_t next = before.generation + 1;
    switch (result.status) {
    case TokenStatus::Ok: {
      // Step 6. A failed write publishes nothing: the repair rule returns
      // the file to the record, whose refresh token the lost-rotation rule
      // accepts once more.
      if (!writeGenerationFile(generationPath(), {next, SessionState::SignedIn})) {
        return RefreshOutcome::Offline;
      }
      fault(FaultPoint::AfterGenerationWrite);
      record->generation = next;
      record->refreshToken = result.tokens.refreshToken;
      record->accessToken = result.tokens.accessToken;
      record->accessExpiresAtMs = now() + result.tokens.expiresInSeconds * 1000;
      if (!writeSessionRecord(store_, keychainAccount_, *record)) {
        return RefreshOutcome::Offline;
      }
      invalidateStatusCache();
      // A sign-out without the lock may have written its marker after step
      // 5, and its stamp and record before ours. It wins.
      if (signOutMarker() >= next) {
        publishSignOut(*record, next);
        return RefreshOutcome::SignedOut;
      }
      adopt(heldFrom(*record));
      return RefreshOutcome::Refreshed;
    }
    case TokenStatus::InvalidGrant:
      // Step 7: the server ended the session.
      publishSignOut(*record, before.generation);
      return RefreshOutcome::SignedOut;
    case TokenStatus::Offline:
    case TokenStatus::Refused:
      return RefreshOutcome::Offline;
    }
  }
  return RefreshOutcome::Offline;
}

ServerEnd AccountSession::signOut(std::stop_token stop) {
  const bool saved = signOutLocally(stop);
  if (stop.stop_requested()) {
    return saved ? ServerEnd::Pending : ServerEnd::NotSaved;
  }
  const ServerEnd server = endPendingSessions(stop);
  return saved ? server : ServerEnd::NotSaved;
}

bool AccountSession::signOutLocally(std::stop_token stop) {
  std::unique_lock operation(operationMutex_, std::defer_lock);
  while (!operation.try_lock_for(std::chrono::milliseconds(5))) {
    if (stop.stop_requested()) {
      return false;
    }
  }
  // Local 1. Without the lock the sign-out still proceeds: its marker
  // makes a refresh that holds the lock discard or undo its write. When
  // stopped (e.g. helper shutdown), exit promptly instead of waiting out
  // `lockTimeout`.
  const auto lock = AccountLock::acquire(lockPath(), options_.lockTimeout, stop);
  if (stop.stop_requested()) {
    return false;
  }
  const SessionRecord record = readSessionRecord(store_, keychainAccount_).value_or(SessionRecord{});
  // Local 2 to 4: the marker, the file, the record, then this app.
  return publishSignOut(record, 0);
}

ServerEnd AccountSession::endPendingSessions(std::stop_token stop) {
  if (stop.stop_requested()) {
    return ServerEnd::Pending;
  }
  std::vector<std::string> handles;
  std::map<std::string, std::string> spooledKeyByHandle;
  bool readFailed = false;
  {
    // Held for the local steps only: a sign-out never waits for a server
    // end that the server holds. Ending a handle twice is harmless.
    std::unique_lock operation(operationMutex_, std::defer_lock);
    while (!operation.try_lock_for(std::chrono::milliseconds(5))) {
      if (stop.stop_requested()) {
        return ServerEnd::Pending;
      }
    }
    // A sign-out killed between its two writes leaves the record signed in
    // with its handle unmarked. The repair rule completes it and marks the
    // handle pending, so an app that only retries the server end, and makes
    // no request, still ends that session.
    SessionRecordRead read;
    if (const auto lock = AccountLock::acquire(lockPath(), options_.lockTimeout, stop)) {
      if (stop.stop_requested()) {
        return ServerEnd::Pending;
      }
      read = repairLocked();
    } else if (stop.stop_requested()) {
      return ServerEnd::Pending;
    } else {
      read = readSessionRecordResult(store_, keychainAccount_);
    }
    readFailed = read.storeFailed();
    if (read.record) {
      handles = read.record->pendingHandles();
    }
    const SpooledPendingRead spooled =
        readSpooledPendingRevocations(store_, dir_, options_.serverOrigin, options_.userId);
    readFailed = readFailed || spooled.storeFailed;
    for (const auto& [key, handle] : spooled.items) {
      spooledKeyByHandle[handle] = key;
      if (std::find(handles.begin(), handles.end(), handle) == handles.end()) {
        handles.push_back(handle);
      }
    }
  }
  {
    const std::lock_guard lock(mutex_);
    for (const std::string& handle : unsavedHandles_) {
      if (std::find(handles.begin(), handles.end(), handle) == handles.end()) {
        handles.push_back(handle);
      }
    }
  }
  bool allEnded = !readFailed;
  for (const std::string& handle : handles) {
    if (stop.stop_requested()) {
      return ServerEnd::Pending;
    }
    const EndSessionStatus status = endpoint_.endSessionUntilStopped(handle, stop);
    if (status == EndSessionStatus::Offline) {
      allEnded = false;
      if (stop.stop_requested()) {
        return ServerEnd::Pending;
      }
      continue;
    }
    {
      const std::lock_guard lock(mutex_);
      std::erase(unsavedHandles_, handle);
    }
    if (const auto spooledIt = spooledKeyByHandle.find(handle); spooledIt != spooledKeyByHandle.end()) {
      removeSpooledPendingRevocation(store_, dir_, options_.serverOrigin, options_.userId, spooledIt->second);
      invalidateStatusCache();
    }
    // Ended or unknown: nothing on the server is left to end. Forget the
    // handle under the lock, re-reading the record another app may have
    // changed. Ended counts only once that is written.
    const auto lock = AccountLock::acquire(lockPath(), options_.lockTimeout, stop);
    if (!lock) {
      if (!spooledKeyByHandle.contains(handle)) {
        allEnded = false;
      }
      if (stop.stop_requested()) {
        return ServerEnd::Pending;
      }
      continue;
    }
    const SessionRecordRead currentRead = readSessionRecordResult(store_, keychainAccount_);
    if (currentRead.storeFailed()) {
      allEnded = false;
      continue;
    }
    if (auto current = currentRead.record) {
      const auto pending = current->pendingHandles();
      if (std::find(pending.begin(), pending.end(), handle) != pending.end()) {
        current->forgetHandle(handle);
        if (current->state == SessionState::SignedOut && current->pendingHandles().empty()) {
          // Every token and handle is gone: drop the empty keychain item so
          // later launches while signed out do not prompt on macOS.
          store_.remove(kKeychainService, keychainAccount_);
          invalidateStatusCache();
        } else if (!writeSessionRecord(store_, keychainAccount_, *current)) {
          allEnded = false;
        } else {
          invalidateStatusCache();
        }
      }
    }
  }
  return allEnded ? ServerEnd::Ended : ServerEnd::Pending;
}

bool AccountSession::checkGenerationFile(std::stop_token stop) {
  const GenerationStamp stamp = readGenerationFile(generationPath());
  {
    const std::lock_guard lock(mutex_);
    if (held_ && held_->generation == stamp.generation && held_->state == stamp.state) {
      return false;
    }
  }
  if (stamp.state == SessionState::SignedOut) {
    // Stop at once, before taking the lock: the file alone is enough to
    // refuse the credential.
    Held signedOut;
    signedOut.generation = stamp.generation;
    adopt(signedOut);
    return true;
  }
  refresh({}, std::move(stop));
  return true;
}

AccountSession::Status AccountSession::status() {
  const GenerationStamp stamp = readGenerationFile(generationPath());
  const uint64_t marker = signOutMarker();
  const bool hasSpooled = hasSpooledPendingRevocations(dir_);
  {
    const std::lock_guard lock(mutex_);
    if (cachedStatus_ && cachedStatus_->stamp == stamp && cachedStatus_->marker == marker &&
        cachedStatus_->hasSpooled == hasSpooled &&
        (!cachedStatus_->status.serverEndPending || cachedStatus_->status.storeAccessDenied)) {
      return cachedStatus_->status;
    }
  }
  Status out;
  const SessionRecordRead read = readSessionRecordResult(store_, keychainAccount_);
  if (read.storeFailed()) {
    out.storeAccessDenied = true;
    const std::lock_guard lock(mutex_);
    cachedStatus_ = CachedStatus{stamp, marker, hasSpooled, out};
    return out;
  }
  if (!read.record) {
    out.serverEndPending = hasSpooled;
    const std::lock_guard lock(mutex_);
    cachedStatus_ = CachedStatus{stamp, marker, hasSpooled, out};
    return out;
  }
  const SessionRecord& record = *read.record;
  const bool fileSignedOut = (stamp.generation > record.generation && stamp.state == SessionState::SignedOut) ||
                             (record.state == SessionState::SignedIn && record.generation <= marker);
  out.state = fileSignedOut ? SessionState::SignedOut : record.state;
  out.displayName = record.displayName;
  out.serverEndPending =
      hasSpooled || !record.pendingHandles().empty() || (fileSignedOut && !record.revocationHandle.empty());
  {
    const std::lock_guard lock(mutex_);
    cachedStatus_ = CachedStatus{stamp, marker, hasSpooled, out};
  }
  return out;
}

RecordSignInResult recordSignInDetailed(SecretStore& store, const AccountSessionOptions& options,
                                        const TokenSet& tokens, std::stop_token stop) {
  if (stop.stop_requested()) {
    return {RecordSignInStatus::NotRecorded, std::nullopt};
  }
  const auto dir = accountDir(options.dataDir, options.serverOrigin, tokens.userId);
  const std::string account = keychainAccount(options.serverOrigin, tokens.userId);
  PersistedSignIn persisted;
  {
    const auto lock = AccountLock::acquire(dir / "account.lock", options.lockTimeout, stop);
    if (!lock || stop.stop_requested()) {
      return {RecordSignInStatus::NotRecorded, std::nullopt};
    }
    const GenerationStamp stamp = readGenerationFile(dir / "session.gen");
    const uint64_t marker = readGenerationFile(dir / "signout.gen").generation;
    const SessionRecordRead earlierRead = readSessionRecordResult(store, account);
    if (earlierRead.storeFailed()) {
      return {RecordSignInStatus::NotRecorded, std::nullopt};
    }
    const auto& earlier = earlierRead.record;
    const SpooledPendingRead spooled =
        readSpooledPendingRevocations(store, dir, options.serverOrigin, tokens.userId);
    for (const std::string& missingKey : spooled.missingKeys) {
      removeSpooledMarker(dir, missingKey);
    }
    // The entry file first: an account whose record exists is always found,
    // even when `accounts.json` cannot be written below.
    if (!writeAccountEntry(dir, {options.serverOrigin, tokens.userId, tokens.displayName})) {
      return {RecordSignInStatus::NotRecorded, std::nullopt};
    }
    SessionRecord record;
    // Above the sign-out marker, so the new session is not taken for one it
    // signed out.
    record.generation = std::max({stamp.generation, marker, earlier ? earlier->generation : 0}) + 1;
    if (earlier) {
      record.earlierPendingHandles = earlier->pendingHandles();
      if (earlier->state == SessionState::SignedIn && !earlier->revocationHandle.empty()) {
        // A second sign-in replaces a live session: end the earlier one too.
        appendUniquePendingHandle(record, earlier->revocationHandle);
      }
    }
    for (const auto& [key, handle] : spooled.items) {
      appendUniquePendingHandle(record, handle);
    }
    const int64_t now = options.nowMs ? options.nowMs() : systemNowMs();
    record.state = SessionState::SignedIn;
    record.refreshToken = tokens.refreshToken;
    record.accessToken = tokens.accessToken;
    record.accessExpiresAtMs = now + tokens.expiresInSeconds * 1000;
    record.revocationHandle = tokens.revocationHandle;
    record.handlePending = false;
    record.sessionId = tokens.sessionId;
    record.userId = tokens.userId;
    record.displayName = tokens.displayName;
    if (!writeSessionRecord(store, account, record)) {
      return {RecordSignInStatus::NotRecorded, std::nullopt};
    }
    persisted = PersistedSignIn{record.generation, record.sessionId, record.revocationHandle, record.userId,
                                record.displayName};
    if (options.fault) {
      options.fault(FaultPoint::AfterRecordWrite);
    }
    if (!writeGenerationFile(dir / "session.gen", {record.generation, SessionState::SignedIn})) {
      // Generation write failed after the signed-in record was persisted.
      // Roll back the record immediately while still holding `account.lock`
      // so the failed sign-in is never left locally active, while keeping its
      // revocation handle pending until server cleanup completes.
      const bool earlierWasActive =
          earlier && earlier->state == SessionState::SignedIn && earlier->generation > marker &&
          !(stamp.generation > earlier->generation && stamp.state == SessionState::SignedOut);
      SessionRecord rollback;
      if (earlierWasActive) {
        rollback = *earlier;
        for (const auto& [key, handle] : spooled.items) {
          appendUniquePendingHandle(rollback, handle);
        }
        appendUniquePendingHandle(rollback, tokens.revocationHandle);
      } else {
        rollback = record;
        signOutRecord(rollback, record.generation);
      }
      if (writeSessionRecord(store, account, rollback)) {
        for (const auto& [key, handle] : spooled.items) {
          removeSpooledPendingRevocation(store, dir, options.serverOrigin, tokens.userId, key);
        }
        if (!earlierWasActive) {
          (void)writeGenerationFile(dir / "session.gen", {rollback.generation, SessionState::SignedOut});
        }
        return {RecordSignInStatus::GenerationWriteFailedRolledBack, std::move(persisted)};
      }
      if (!earlierWasActive) {
        (void)writeGenerationFile(dir / "signout.gen", {record.generation, SessionState::SignedOut});
      }
      return {RecordSignInStatus::GenerationWriteFailedUnrolled, std::move(persisted)};
    }
    for (const auto& [key, handle] : spooled.items) {
      removeSpooledPendingRevocation(store, dir, options.serverOrigin, tokens.userId, key);
    }
  }
  // Best effort: AccountsIndex::list also reads the entry file written above.
  AccountsIndex index(options.dataDir);
  index.upsert({options.serverOrigin, tokens.userId, tokens.displayName}, options.lockTimeout, std::move(stop));
  return {RecordSignInStatus::Recorded, std::move(persisted)};
}

bool recordSignIn(SecretStore& store, const AccountSessionOptions& options, const TokenSet& tokens,
                  std::stop_token stop) {
  return recordSignInDetailed(store, options, tokens, std::move(stop)).status == RecordSignInStatus::Recorded;
}

CompensationOutcome compensateSignIn(SecretStore& store, TokenEndpoint& endpoint,
                                     const AccountSessionOptions& options, const PersistedSignIn& target,
                                     std::chrono::milliseconds lockTimeout, std::stop_token cleanupStop) {
  if (target.userId.empty() || target.revocationHandle.empty()) {
    return CompensationOutcome::Failed;
  }
  const auto dir = accountDir(options.dataDir, options.serverOrigin, target.userId);
  const std::string account = keychainAccount(options.serverOrigin, target.userId);
  TokenSet targetTokens;
  targetTokens.userId = target.userId;
  targetTokens.displayName = target.displayName;
  targetTokens.revocationHandle = target.revocationHandle;
  targetTokens.sessionId = target.sessionId;

  const auto revokeOrPersistIndependently = [&]() -> bool {
    EndSessionStatus endStatus = EndSessionStatus::Offline;
    if (!cleanupStop.stop_requested()) {
      endStatus = endpoint.endSessionUntilStopped(target.revocationHandle, cleanupStop);
    }
    if (endStatus != EndSessionStatus::Offline) {
      (void)forgetHandleUnderLock(store, dir, account, target.revocationHandle, lockTimeout, cleanupStop);
      return true;
    }
    return recordPendingRevocationHandle(store, options, targetTokens, lockTimeout);
  };

  bool matchedCurrent = false;
  bool localCleared = false;
  bool lockAcquired = false;
  bool storeReadFailed = false;
  {
    const auto lock = AccountLock::acquire(dir / "account.lock", lockTimeout);
    if (lock) {
      lockAcquired = true;
      const SessionRecordRead currentRead = readSessionRecordResult(store, account);
      if (currentRead.storeFailed()) {
        storeReadFailed = true;
      } else if (currentRead.record && matchesPersistedSignIn(*currentRead.record, target)) {
        matchedCurrent = true;
        const GenerationStamp stamp = readGenerationFile(dir / "session.gen");
        const uint64_t marker = readGenerationFile(dir / "signout.gen").generation;
        const uint64_t next =
            std::max({stamp.generation, currentRead.record->generation, marker, target.generation}) + 1;
        bool filesSaved = writeGenerationFile(dir / "signout.gen", {next, SessionState::SignedOut});
        filesSaved = writeGenerationFile(dir / "session.gen", {next, SessionState::SignedOut}) && filesSaved;
        SessionRecord updated = *currentRead.record;
        signOutRecord(updated, next);
        const bool recordSaved = writeSessionRecord(store, account, updated);
        localCleared = filesSaved && recordSaved;
      }
    }
  }

  if (!lockAcquired || storeReadFailed) {
    // Never write signout.gen, session.gen, or SessionRecord without holding
    // `account.lock` and confirming session identity; revoke or durably spool
    // only this attempt's handle and report failure because local state could
    // not be verified.
    (void)revokeOrPersistIndependently();
    return CompensationOutcome::Failed;
  }

  if (matchedCurrent) {
    if (localCleared) {
      if (!cleanupStop.stop_requested()) {
        const EndSessionStatus endStatus = endpoint.endSessionUntilStopped(target.revocationHandle, cleanupStop);
        if (endStatus != EndSessionStatus::Offline) {
          (void)forgetHandleUnderLock(store, dir, account, target.revocationHandle, lockTimeout, cleanupStop);
        }
      }
      return CompensationOutcome::Completed;
    }
    // Local write failed partially: still attempt immediate server revocation
    // or independent spool persistence, and propagate failure.
    (void)revokeOrPersistIndependently();
    return CompensationOutcome::Failed;
  }

  // Current record is already signed out or belongs to a newer session:
  // leave local session untouched and only end/persist this attempt's handle.
  return revokeOrPersistIndependently() ? CompensationOutcome::Completed : CompensationOutcome::Failed;
}

bool recordPendingRevocationHandle(SecretStore& store, const AccountSessionOptions& options, const TokenSet& tokens,
                                   std::chrono::milliseconds lockTimeout) {
  if (tokens.userId.empty() || tokens.revocationHandle.empty()) {
    return false;
  }
  const auto dir = accountDir(options.dataDir, options.serverOrigin, tokens.userId);
  const std::string account = keychainAccount(options.serverOrigin, tokens.userId);
  if (const auto lock = AccountLock::acquire(dir / "account.lock", lockTimeout)) {
    const SessionRecordRead earlierRead = readSessionRecordResult(store, account);
    if (!earlierRead.storeFailed()) {
      const GenerationStamp stamp = readGenerationFile(dir / "session.gen");
      const uint64_t marker = readGenerationFile(dir / "signout.gen").generation;
      const SpooledPendingRead spooled =
          readSpooledPendingRevocations(store, dir, options.serverOrigin, tokens.userId);
      for (const std::string& missingKey : spooled.missingKeys) {
        removeSpooledMarker(dir, missingKey);
      }
      std::error_code ec;
      if (!std::filesystem::exists(dir / "entry.json", ec) &&
          !writeAccountEntry(dir, {options.serverOrigin, tokens.userId, tokens.displayName})) {
        return false;
      }
      SessionRecord record;
      bool keepSignedIn = false;
      if (earlierRead.record) {
        record = *earlierRead.record;
        const bool effectivelySignedOut =
            record.state == SessionState::SignedOut || record.generation <= marker ||
            (stamp.generation > record.generation && stamp.state == SessionState::SignedOut);
        if (effectivelySignedOut) {
          const uint64_t next = std::max({stamp.generation, marker, record.generation}) + 1;
          signOutRecord(record, next);
        } else {
          keepSignedIn = true;
        }
      } else {
        record.state = SessionState::SignedOut;
        record.generation = std::max(stamp.generation, marker) + 1;
        record.userId = tokens.userId;
        record.displayName = tokens.displayName;
      }
      for (const auto& [key, handle] : spooled.items) {
        appendUniquePendingHandle(record, handle);
      }
      appendUniquePendingHandle(record, tokens.revocationHandle);
      if (writeSessionRecord(store, account, record)) {
        if (!keepSignedIn) {
          (void)writeGenerationFile(dir / "session.gen", {record.generation, SessionState::SignedOut});
        }
        for (const auto& [key, handle] : spooled.items) {
          removeSpooledPendingRevocation(store, dir, options.serverOrigin, tokens.userId, key);
        }
        return true;
      }
    }
  }
  // `account.lock` could not be acquired (or shared record update failed):
  // never modify the shared SessionRecord without its lock. Persist this
  // handle independently for merge under `account.lock` on the next operation.
  return writeSpooledPendingRevocation(store, dir, options.serverOrigin, tokens.userId, tokens.displayName,
                                       tokens.revocationHandle);
}

bool hasStoredAccountState(SecretStore& store, const std::filesystem::path& dataDir, std::string_view serverOrigin,
                           std::string_view userId) {
  if (readSessionRecord(store, keychainAccount(serverOrigin, userId)).has_value()) {
    return true;
  }
  const auto dir = accountDir(dataDir, serverOrigin, userId);
  for (const std::string& key : listSpooledPendingKeys(dir)) {
    const SecretReadResult raw =
        store.readResult(kKeychainService, pendingRevocationKeychainAccount(serverOrigin, userId, key));
    if (raw.status == SecretReadStatus::Ok && !raw.value.empty()) {
      return true;
    }
  }
  return false;
}

} // namespace nodetool::account
