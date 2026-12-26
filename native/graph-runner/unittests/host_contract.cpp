// Runs unittests/host-contract.test.mjs: the shared Host contract suite
// (packages/runtime-core/tests/host-contract/cases.ts) against GuestContext.host.
#include "host/capabilities.h"
#include "js/engine.h"
#include "kernel/guest.h"
#include <chrono>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>
#include <vector>

int main(int argc, char** argv) {
  try {
    namespace fs = std::filesystem;
    const auto temp =
        fs::temp_directory_path() /
        ("gr-host-contract-" +
         std::to_string(
             std::chrono::steady_clock::now().time_since_epoch().count()));
    struct RemoveDirectory {
      fs::path path;
      explicit RemoveDirectory(fs::path p) : path(std::move(p)) {}
      ~RemoveDirectory() {
        std::error_code ec;
        fs::remove_all(path, ec);
      }
      RemoveDirectory(const RemoveDirectory&) = delete;
      RemoveDirectory& operator=(const RemoveDirectory&) = delete;
      RemoveDirectory(RemoveDirectory&&) = delete;
      RemoveDirectory& operator=(RemoveDirectory&&) = delete;
    } cleanup{temp};

    if (argc != 2) {
      throw std::runtime_error("Expected fixture bundle");
    }
    fs::create_directories(temp / "assets");
    fs::create_directories(temp / "nested-proj" / ".nodetool");
    // ASTRA-R4-GR-8: literal `workspace` and `workspace/child` project folders.
    fs::create_directories(temp / "child");
    fs::create_directories(temp / "workspace" / "child" / ".nodetool");
    fs::create_directories(temp / "literal-ws-root" / "workspace" / ".nodetool");

    gr::HostOptions options;
    options.sqliteDirectory = temp.string();
    options.assetDir = (temp / "assets").string();
    // workspaceDir intentionally left empty so io.files("project") exercises
    // the not_granted contract case on the native backend.

    auto engine = gr::js::createQuickJsEngine();
    engine->set(engine->global(), "__hostContractRoot",
                engine->string(temp.string()));
    gr::Guest guest(*engine, options);

    std::ifstream input(argv[1], std::ios::binary);
    const std::vector<uint8_t> bundle{std::istreambuf_iterator<char>(input), {}};
    if (bundle.empty()) throw std::runtime_error("Empty host contract bundle");
    guest.load(bundle, argv[1]);

    const auto result = nlohmann::json::parse(engine->toString(
        engine->evaluateScript("String(globalThis.__hostContractResult)",
                               "result.js")));
    std::cout << result.dump(2) << '\n';
    if (!result.at("ok").get<bool>() || result.at("total").get<int>() < 27) {
      throw std::runtime_error("Native host contract suite failed");
    }
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "Unknown exception\n");
    return 1;
  }
}
