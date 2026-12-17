// Loads the spike bundle in gr::Guest, prints the guest result, the load
// time and the peak resident size.
//   agent-loop-driver <turn.js> <workspace dir>
#include "kernel/guest.h"
#include <sys/resource.h>
#include <chrono>
#include <fstream>
#include <iostream>
#include <iterator>

int main(int argc, char** argv) {
  if (argc != 3) { std::cerr << "usage: agent-loop-driver <bundle> <workspace>\n"; return 2; }
  std::ifstream input(argv[1], std::ios::binary);
  const std::vector<uint8_t> bundle{std::istreambuf_iterator<char>(input), {}};
  rusage before{};
  getrusage(RUSAGE_SELF, &before);
  gr::HostOptions options;
  options.workspaceDir = argv[2];
  auto engine = gr::js::createQuickJsEngine();
  gr::Guest guest(*engine, options);
  const auto start = std::chrono::steady_clock::now();
  try {
    guest.load(bundle, argv[1]);
  } catch (const std::exception& e) {
    std::cerr << "load failed: " << e.what() << '\n';
  }
  const auto ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
  rusage after{};
  getrusage(RUSAGE_SELF, &after);
  std::cout << engine->toString(engine->evaluateScript("String(globalThis.__agentLoopResult)", "result.js")) << '\n';
  std::cout << "load_ms " << ms << " maxrss_mb_before " << before.ru_maxrss / 1e6 << " maxrss_mb " << after.ru_maxrss / 1e6 << '\n';
}
