// nodetool-account-helper: the cloud account of the Electron desktop app.
//
//   nodetool-account-helper --server https://api.nodetool.ai [--data-dir DIR]
//
// Reads JSON lines on stdin and writes JSON lines on stdout (README,
// "Protocol"). Exits when stdin closes or stdout breaks.
#include "account_helper.h"
#include "data_dir.h"
#include "pipe_transport.h"
#include "stdio_io.h"

#include "nodetool/account/http_token_endpoint.h"
#include "nodetool/account/keychain_store.h"
#include "nodetool/account/origin.h"
#include "nodetool/account/policy.h"

#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
#include "file_secret_store.h"
#endif

#include <nlohmann/json.hpp>

#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <fcntl.h>
#include <io.h>
#include <winsock2.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace {

using nodetool::account_helper::AccountHelper;
using nodetool::account_helper::HelperOptions;
using nodetool::account_helper::kStdoutDrainTimeout;
using nodetool::account_helper::PipeTransport;
using nodetool::account_helper::readStdinLines;
using nodetool::account_helper::StdoutWriter;
#ifdef _WIN32
using nodetool::account_helper::WinStdinCanceller;
#else
using nodetool::account_helper::WakePipe;
#endif

std::string hostName() {
  char name[256] = {};
#ifdef _WIN32
  WSADATA data;
  WSAStartup(MAKEWORD(2, 2), &data);
#endif
  if (gethostname(name, sizeof(name) - 1) != 0) {
    return "Desktop";
  }
  return name;
}

std::optional<std::string> argValue(int argc, char** argv, std::string_view flag) {
  for (int i = 1; i + 1 < argc; ++i) {
    if (flag == argv[i]) {
      return std::string(argv[i + 1]);
    }
  }
  return std::nullopt;
}

#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
// NODETOOL_ACCOUNT_HELPER_TEST_FAULT names a FaultPoint at which the test
// helper exits at once, as a process kill would.
std::function<void(nodetool::account::FaultPoint)> testFault() {
  const char* value = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_FAULT");
  if (value == nullptr) {
    return {};
  }
  const std::string name(value);
  return [name](nodetool::account::FaultPoint point) {
    using nodetool::account::FaultPoint;
    const bool hit = (name == "AfterGenerationWrite" && point == FaultPoint::AfterGenerationWrite) ||
                     (name == "AfterRecordWrite" && point == FaultPoint::AfterRecordWrite);
    if (hit) {
      std::fflush(stdout);
      std::_Exit(70);
    }
  };
}
#endif

} // namespace

int main(int argc, char** argv) {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#else
  std::signal(SIGPIPE, SIG_IGN);
#endif

#ifndef _WIN32
  // Shared between main() (polling in readStdinLines) and the weak onBroken
  // callback invoked on StdoutWriter's thread or overflowing emitters so no
  // raw pointer or stack reference crosses threads (Rule 12).
  auto stdinWake = std::make_shared<WakePipe>(WakePipe::create());
  StdoutWriter writer([weakWake = std::weak_ptr<WakePipe>(stdinWake)] {
    if (const auto wake = weakWake.lock()) {
      wake->signal();
    }
  });
#else
  WinStdinCanceller stdinCanceller;
  if (!stdinCanceller.ready()) {
    std::fprintf(stderr, "nodetool-account-helper: failed to initialize Windows stdin cancellation\n");
    return 2;
  }
  StdoutWriter writer(stdinCanceller.callback());
#endif
  if (!writer.ready()) {
    std::fprintf(stderr, "nodetool-account-helper: failed to initialize bounded stdout writer\n");
    return 2;
  }

  const auto emit = writer.emitter();

  const std::string server = argValue(argc, argv, "--server").value_or("");
  std::optional<std::filesystem::path> dataDir;
  if (auto dir = argValue(argc, argv, "--data-dir")) {
    dataDir = std::filesystem::path(*dir);
  } else {
    dataDir = nodetool::account_helper::sharedDataDir();
  }
  if (!dataDir) {
    (void)emit({{"type", "fatal"}, {"message", "The data folder of this user is unknown."}});
    if (!writer.stopAndDrain(kStdoutDrainTimeout)) {
      std::fprintf(stderr, "nodetool-account-helper: stdout shutdown deadline exceeded\n");
      std::fflush(stderr);
      std::_Exit(1);
    }
    return 2;
  }

  PipeTransport transport(emit);
  const std::string origin = nodetool::account::canonicalHttpsOrigin(server).value_or(std::string());
  nodetool::account::HttpTokenEndpoint endpoint(transport, origin);

  std::unique_ptr<nodetool::account::SecretStore> store;
  bool keychainAvailable = true;
#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
  if (const char* dir = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_STORE")) {
    store = std::make_unique<nodetool::account_helper::FileSecretStore>(dir);
  }
#endif
  if (!store) {
    auto keychain = std::make_unique<nodetool::account::KeychainStore>();
    if (keychain->available()) {
      store = std::move(keychain);
    } else {
      // The sign-in then lasts until the app closes (SR2).
      store = std::make_unique<nodetool::account::MemorySecretStore>();
      keychainAvailable = false;
    }
  }

  HelperOptions options;
  options.dataDir = *dataDir;
  options.serverOrigin = origin;
  options.deviceName = hostName();
  options.store = store.get();
  options.keychainAvailable = keychainAvailable;
  options.endpoint = &endpoint;
  options.transport = &transport;
  options.policy = nodetool::account::readManagedPolicy;
#ifdef NODETOOL_ACCOUNT_HELPER_TESTING
  options.fault = testFault();
  if (const char* tick = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS")) {
    options.tick = std::chrono::milliseconds(std::atoi(tick));
  }
  if (const char* policy = std::getenv("NODETOOL_ACCOUNT_HELPER_TEST_POLICY")) {
    const std::filesystem::path policyPath(policy);
    options.policy = [policyPath] { return nodetool::account::readPolicyFile(policyPath); };
  }
#endif

  {
    AccountHelper helper(std::move(options), emit);
    if (emit({{"type", "ready"}, {"protocol", 2}})) {
      readStdinLines(
          [&](const std::string& line) {
            const nlohmann::json message = nlohmann::json::parse(line, nullptr, false);
            if (!message.is_object()) {
              return;
            }
            const auto type = message.find("type");
            if (type != message.end() && type->is_string() && *type == "httpResponse") {
              const auto id = message.find("id");
              const auto status = message.find("status");
              const auto body = message.find("body");
              if (id == message.end() || !id->is_number_unsigned()) {
                return;
              }
              nodetool::account::HttpResponse response;
              response.status = status != message.end() && status->is_number_integer() ? status->get<int>() : 0;
              response.body = body != message.end() && body->is_string() ? body->get<std::string>() : std::string();
              transport.deliver(id->get<uint64_t>(), std::move(response));
              return;
            }
            helper.handle(message);
          },
#ifndef _WIN32
          *stdinWake,
#else
          stdinCanceller,
#endif
          writer);
    }
    // stdin closed or stdout broke/overflowed: the app is quitting. Waiting
    // requests end first, so the helper's threads can be joined.
    transport.close();
  }
  if (!writer.stopAndDrain(kStdoutDrainTimeout)) {
    std::fprintf(stderr, "nodetool-account-helper: stdout shutdown deadline exceeded\n");
    std::fflush(stderr);
    std::_Exit(1);
  }
  return 0;
}
