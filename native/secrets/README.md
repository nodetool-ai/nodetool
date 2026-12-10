# NodeTool Secrets (`native/secrets`)

`nodetool_secrets` stores, lists, deletes, and validates provider API keys by name (such as `OPENAI_API_KEY`) for native host applications. Secret values enter through `set()` and never return to UI code: `list()` reports names and `configured` flags only, while `source()` exposes a read-only `SecretSource` to the provider host (`ProviderOptions::secrets`). `native/chat-local` (`nodetool_chat_local`) and `native/timeline` (`timeline_server`) link it directly.

The package is C++20, Qt-free (`CMAKE_AUTOMOC OFF`), QuickJS-free, and network-free. It depends publicly on `nodetool_core`, privately on `nodetool_account` (for OS keychain access) and `nlohmann_json`, and delegates server RPCs to a caller-supplied `SecretCall` callback.

## Targets and Dependencies

| Target | Kind | Sources | Dependencies | Notes |
|---|---|---|---|---|
| `nodetool_secrets` | `STATIC` library | `src/secrets.cpp` | `PUBLIC nodetool_core`; `PRIVATE nodetool_account`, `nlohmann_json::nlohmann_json` | C++20 required, public include dir `include/`, `CMAKE_AUTOMOC OFF`, `-Wall -Wextra` on non-MSVC. Auto-adds `../core` and `../account` (`EXCLUDE_FROM_ALL`) when those targets are absent. |
| `tst_secrets` | Executable | `tests/tst_secrets.cpp` | `PRIVATE nodetool_secrets`, `nlohmann_json::nlohmann_json` | Built when `BUILD_TESTING` is on (`include(CTest)` when configured top-level). Registers 6 CTest cases with 60 s timeout each. |

No `ALIAS` target is defined; consumers link `nodetool_secrets` directly.

## Secret Crypto (`nodetool_secret_crypto`)

[`crypto/CMakeLists.txt`](crypto/CMakeLists.txt) defines a second static library, `nodetool_secret_crypto`, for the [daemon](../../docs/plans/native-apps/daemon.md) (D9, Q7). It depends on `nodetool_core` only on macOS, and on `nodetool_account` on Windows and Linux. `nodetool_secrets` does not link it.

| Header | Contents |
|---|---|
| `nodetool/secrets/crypto.h` | The value formats of the `nodetool_secrets` table as `packages/security-core` writes them: `deriveKey` (PBKDF2-SHA256, 100000 iterations, the user id as salt), `encryptFernet`, `decryptFernet`, `decryptAesGcm`, `decryptStored` (AES-256-GCM first, then Fernet) and `generateMasterKey`. |
| `nodetool/secrets/master_key.h` | `MasterKeyStore`, the one OS store entry of the master key (service `nodetool`, account `secrets_master_key`, the entry Node's keytar uses), `osMasterKeyStore`, `memoryMasterKeyStore` and `loadMasterKey`. |

The platform primitives are CommonCrypto on macOS (`src/crypto_mac.cpp`), BCrypt on Windows (`src/crypto_win.cpp`) and OpenSSL on Linux (`src/crypto_openssl.cpp`). `loadMasterKey` uses `SECRETS_MASTER_KEY` when it is set, then the stored entry. It creates a key only when the store answers that no entry exists. A store with no answer is an error with the subject `master_key_unavailable`. The daemon suite `tst_daemon_secrets` tests both headers against the Node packages with a fake store. No test reads the keychain.

## Architecture and Public API

Core types live in `namespace nodetool`, and backend/store factories live in `namespace nodetool::secrets`.

### Headers

| Header | Contents |
|---|---|
| `nodetool/secrets/secret_source.h` | `SecretSource` abstract read-only interface (`read(std::string_view name)`). Guarded by `NODETOOL_SECRET_SOURCE_DEFINED` so it shares one definition with `nodetool/providers/secret_source.h` without coupling `providers` to `secrets`. |
| `nodetool/secrets/secrets.h` | `SecretInfo`, `SecretCheck`, `Secrets`, `SecretItems`, `SecretChecker`, `SecretCall`, and `secrets::{keychainItems, memoryItems, local, server}`. Includes `nodetool/core/result.h` and `secret_source.h`. |

### Types and Factories

| Symbol | Role |
|---|---|
| `SecretInfo` | Immutable metadata row: `{ std::string name; bool configured = false; }`. |
| `SecretCheck` | Validation result: `Status` (`uint8_t`: `Valid`, `Invalid`, `Unverifiable`) and `message`. |
| `Secrets` | Async key-management interface: `list()`, `set(name, value)`, `remove(name)`, `check(name)` returning `Op<T>`, plus `source()` returning `std::shared_ptr<SecretSource>`. |
| `SecretSource` | Synchronous read-only lookup (`std::optional<std::string> read(std::string_view name)`), passed into `ProviderOptions::secrets`. |
| `SecretItems` | Synchronous, thread-safe, blocking item store (`read`, `write`, `remove`). `remove()` returns `false` when no value was stored. |
| `SecretChecker` | `std::function<Op<SecretCheck>(std::string name, std::string value)>` — validates a stored key against a vendor without exposing the value to callers. |
| `SecretCall` | `std::function<Op<std::string>(std::string procedure, std::string input, bool mutation)>` — executes one JSON-in/JSON-out tRPC call for the server backend. |
| `secrets::keychainItems()` | Returns a `SecretItems` over `nodetool::account::KeychainStore`, or `nullptr` when the machine has no available credential store. |
| `secrets::memoryItems()` | Returns a mutex-guarded in-memory `std::map` `SecretItems` for tests and headless fallback. |
| `secrets::local(items, names, checker = {})` | Local `Secrets` backend over `items`. `list()` returns the sorted union of `names` and any additional keys written via `set()` in the current session. |
| `secrets::server(call)` | Server `Secrets` backend over tRPC. `source()` always returns `nullptr` because provider calls execute on the server. |

### Storage Layout and Server Wire Protocol

`secrets::keychainItems()` stores entries through `nodetool::account::KeychainStore` under service `ai.nodetool.provider` and account `<key name>` (macOS Security framework, Windows Credential Manager, or Linux `libsecret`, capped at `kMaxSecretBytes` = 2,560 bytes). `remove()` checks `read()` first and returns `false` when absent so `LocalSecrets::remove()` reports `Errc::NotFound`.

`secrets::server()` maps each operation onto one tRPC procedure:

| Method | Procedure | Mutation | Request JSON | Response handling |
|---|---|---|---|---|
| `list()` | `settings.secrets.list` | `false` | `{}` | Reads `secrets` array objects with `key` and `is_configured` (defaults `false`); skips non-objects or entries missing `key`. |
| `set(name, value)` | `settings.secrets.upsert` | `true` | `{"key": name, "value": trimmed}` | Completes `Result<void>` on valid JSON. |
| `remove(name)` | `settings.secrets.delete` | `true` | `{"key": name}` | Completes `Result<void>`; transport/server errors pass through unchanged. |
| `check(name)` | `settings.secrets.validate` | `true` | `{"key": name}` | Maps `status` `"valid"` to `Valid`, `"invalid"` to `Invalid`, other values to `Unverifiable`, with `message`. |

Non-JSON server replies complete with `Errc::Corrupt`.

## Ownership, Threading, and Lifecycle

Follow [native/AGENTS.md](../AGENTS.md). Concrete rules enforced in `src/secrets.cpp`:

- **Thread safety**: `Secrets`, `SecretSource`, `SecretItems`, `KeychainItems` (`account::KeychainStore`), `MemoryItems` (`std::mutex`), `LocalSecrets`, and `ServerSecrets` (immutable thread-safe `SecretCall`) are safe to call from any thread. `SecretInfo` and `SecretCheck` are immutable value types.
- **Worker thread affinity**: `LocalSecrets` serializes all `SecretItems` operations (`list`, `set`, `remove`, and the `read` step of `check`) on one dedicated `std::thread` tagged `ThreadRole::HostLane`. Blocking keychain I/O never runs on the caller's thread. `SecretSource::read()` calls `SecretItems::read()` synchronously and can block, so callers must invoke it on a worker lane only.
- **Validation and error codes**: `set()` trims ASCII whitespace (`" \t\r\n"`) and immediately fails with `Errc::Invalid` (subject `"value"`) if `name` or trimmed `value` is empty. Local `set()` returns `Errc::Internal` when `SecretItems::write()` returns `false`; local `remove()` returns `Errc::NotFound` when `SecretItems::remove()` returns `false`. Local `check()` returns `Errc::Unsupported` when no `SecretChecker` was supplied, and `SecretCheck::Status::Invalid` without calling `SecretChecker` when no key is stored.
- **Exception containment**: Exceptions thrown by `SecretItems` or `SecretChecker` on the local worker thread are caught and completed as `Errc::Internal` rather than calling `std::terminate`.
- **Cancellation propagation**: Queued local jobs check `stopToken().stop_requested()` before executing and complete cancelled when stopped. Chained async calls (`LocalSecrets::check()` -> `SecretChecker`, and `ServerSecrets` -> `SecretCall`) attach a `std::stop_callback` to the outer `Completion::stopToken()` and forward `cancel(false)` to the inner `Op`.
- **Bounded shutdown and shared state**: `~LocalSecrets()` sets `stopping = true`, swaps and cancels queued jobs outside `LocalState::mutex`, notifies the worker, and waits up to 2 seconds for exit before joining. If a blocking `SecretItems` call exceeds 2 seconds, the destructor detaches the worker thread safely because `LocalState` (holding `items`, `names`, `checker`, mutex, queue, and condition variables) is owned by `std::shared_ptr<LocalState>`.
- **Independent `SecretSource` lifetime**: `LocalSecrets::source()` returns an `ItemsSource` holding a `std::shared_ptr<SecretItems>`, so the provider host can continue reading keys even after the `Secrets` instance is destroyed.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_secrets)
    set(_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../secrets"
        "${CMAKE_CURRENT_BINARY_DIR}/secrets" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_saved_build_testing}")
endif()

target_link_libraries(my_host PUBLIC nodetool_secrets)
```

### Local and Server Backends

```cpp
#include "nodetool/secrets/secrets.h"

#include <memory>
#include <utility>

using namespace nodetool;

// Local backend: OS keychain with in-memory fallback when no keychain exists.
auto items = secrets::keychainItems();
if (!items) items = secrets::memoryItems();

auto localSecrets = secrets::local(
    std::move(items),
    {"OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"});

// Hand the read-only source to ProviderOptions::secrets.
std::shared_ptr<SecretSource> providerSource = localSecrets->source();

// On a Worker thread (or use .then(receiver, ...) from a UI thread):
auto saved = localSecrets->set("OPENAI_API_KEY", "sk-example").wait();
auto listed = localSecrets->list().wait();

// Server backend: forward tRPC calls through ServerSession::callTrpc.
auto remoteSecrets = secrets::server(
    [session](std::string procedure, std::string input, bool mutation) {
        return session->callTrpc(std::move(procedure), std::move(input), mutation);
    });
```

## Build and Test

Standalone configure, build, and test from the repository root:

```bash
cmake -S native/secrets -B native/secrets/build -DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/secrets/build
ctest --test-dir native/secrets/build -R '^secrets_' --output-on-failure
```

Because `CMakeLists.txt` adds `../core` without `EXCLUDE_FROM_ALL`, running `ctest` without `-R '^secrets_'` also runs the 6 `core` tests.

Sanitizer builds:

```bash
# ASan + UBSan
cmake -S native/secrets -B native/secrets/build-asan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=address,undefined"
cmake --build native/secrets/build-asan --target tst_secrets
ctest --test-dir native/secrets/build-asan -R '^secrets_' --output-on-failure

# TSan (CMakeLists.txt sets TSAN_OPTIONS=ignore_noninstrumented_modules=0 on secrets_check_outlives_destroy)
cmake -S native/secrets -B native/secrets/build-tsan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=thread"
cmake --build native/secrets/build-tsan --target tst_secrets
ctest --test-dir native/secrets/build-tsan -R '^secrets_' --output-on-failure
```

Repo-level affected tests and clang-tidy lint (respects `NODETOOL_SECRETS_BUILD_DIR`, defaulting to `native/secrets/build`):

```bash
npm run test:affected:native -- --build secrets=native/secrets/build
npm run lint:native -- --build native/secrets/build
```

### Test Coverage (`tst_secrets`)

All 6 tests use in-memory or fake stores and never touch the OS keychain:

- `secrets_local`: known vs. dynamically stored names in `list()`, whitespace trimming and empty-value rejection, `source()->read()`, `remove()` and `Errc::NotFound`, `Errc::Unsupported` without a checker, and `SecretSource` outliving `Secrets`.
- `secrets_check`: missing key completes `Invalid` without invoking `SecretChecker`; stored key passes the trimmed value to `SecretChecker` and returns `Valid`.
- `secrets_server`: verifies all four `settings.secrets.*` procedures, JSON request/response parsing, trimmed upsert values, delete error pass-through, validate status mapping, and `source() == nullptr`.
- `secrets_concurrent`: 8 threads running 50 iterations each of `set()`, `list()`, and `source()->read()` concurrently (TSan stress test).
- `secrets_check_outlives_destroy`: destroys `LocalSecrets` while `SecretItems::read()` blocks past the 2 s shutdown deadline, then unblocks `read()` and verifies `check()` completes validly with no use-after-free.
- `secrets_items_exception`: verifies exceptions thrown by `SecretItems::{read, write, remove}` complete with `Errc::Internal` across `list()`, `set()`, `remove()`, and `check()`.

## Related

- [native/AGENTS.md](../AGENTS.md) — native ownership, threading, sanitizer, and lint rules
- [native/.clang-tidy](../.clang-tidy) — clang-tidy configuration used by `npm run lint:native`
- [docs/plans/native-apps/host-interface-native.md](../../docs/plans/native-apps/host-interface-native.md) — native Host interface design (`D21`, `D28`, `M12`)
- [docs/plans/native-apps/service-modules.md](../../docs/plans/native-apps/service-modules.md) — guest secret isolation and origin-bound injection rules
- Dependencies: [core](../core/README.md), [account](../account/README.md)
- Sibling consumers and peers: [providers](../providers/README.md), [chat-local](../chat-local/README.md), [timeline](../timeline/README.md), [settings](../settings/README.md), [server-session](../server-session/README.md)
