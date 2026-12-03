#include "core/Session.h"
#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <limits>
#include <new>
using namespace nodetool::game;
namespace {
bool counting = false;
std::size_t allocatedBytes = 0;
Json document(std::size_t inactiveCount) {
  Json inactive = Json::array();
  for (std::size_t i = 0; i < inactiveCount; ++i) {
    inactive.push_back({{"id", "inactive" + std::to_string(i)},
                        {"props", {{"payload", std::string(4096, 'x')}}}});
  }
  return {{"engine", "native-cpp-1"}, {"schemaVersion", 5}, {"dimension", "2d"},
          {"id", "checkpoint-allocation"}, {"title", "Checkpoint allocation"},
          {"initialSceneId", "active"},
          {"scenes", Json::array({
            {{"id", "active"}, {"entities", Json::array({{{"id", "actor"}}})}},
            {{"id", "inactive"}, {"entities", std::move(inactive)}}
          })}};
}
std::size_t stepAllocation(std::size_t inactiveCount) {
  Session session(document(inactiveCount));
  const auto input = Json::object();
  allocatedBytes = 0;
  counting = true;
  try { session.step(input); }
  catch (...) { counting = false; throw; }
  counting = false;
  return allocatedBytes;
}
std::size_t stepTypedAllocation(std::size_t inactiveCount) {
  Session session(document(inactiveCount));
  const TickInput input{};
  allocatedBytes = 0;
  counting = true;
  try { session.stepTyped(input); }
  catch (...) { counting = false; throw; }
  counting = false;
  return allocatedBytes;
}
Json activeStaticDocument(std::size_t activeCount) {
  Json entities = Json::array();
  for (std::size_t i = 0; i < activeCount; ++i) {
    entities.push_back({{"id", "static" + std::to_string(i)}});
  }
  return {{"engine", "native-cpp-1"}, {"schemaVersion", 5}, {"dimension", "2d"},
          {"id", "active-scaling"}, {"title", "Active entity scaling"},
          {"initialSceneId", "active"},
          {"scenes", Json::array({
            {{"id", "active"}, {"entities", std::move(entities)}}
          })}};
}
std::size_t steadyStateActiveStepTypedAllocation(std::size_t activeCount) {
  Session session(activeStaticDocument(activeCount));
  const TickInput input{};
  // Warm up one tick to measure steady-state stepTyped() heap allocations.
  (void)session.stepTyped(input);
  allocatedBytes = 0;
  counting = true;
  try { (void)session.stepTyped(input); }
  catch (...) { counting = false; throw; }
  counting = false;
  return allocatedBytes;
}
}
void *operator new(std::size_t size) {
  if (counting) {
    if (size > std::numeric_limits<std::size_t>::max() - allocatedBytes) { throw std::bad_alloc(); }
    allocatedBytes += size;
  }
  if (void *memory = std::malloc(size == 0 ? 1 : size)) { return memory; }
  throw std::bad_alloc();
}
void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
int main() {
  try {
    const auto small = stepAllocation(1), large = stepAllocation(100);
    const auto typedSmall = stepTypedAllocation(1), typedLarge = stepTypedAllocation(100);
    const auto activeSmall = steadyStateActiveStepTypedAllocation(1);
    const auto activeMedium = steadyStateActiveStepTypedAllocation(50);
    const auto activeLarge = steadyStateActiveStepTypedAllocation(100);
    std::cout << "step allocation bytes: small=" << small << " large=" << large
              << " typedSmall=" << typedSmall << " typedLarge=" << typedLarge
              << " active1=" << activeSmall << " active50=" << activeMedium
              << " active100=" << activeLarge << '\n';
    if (large > small + std::max<std::size_t>(small / 10, 32768)) {
      throw std::runtime_error("Tick checkpoint allocations scale with inactive authored document");
    }
    if (typedLarge > typedSmall + std::max<std::size_t>(typedSmall / 10, 32768)) {
      throw std::runtime_error("Typed tick allocations scale with inactive authored document");
    }
    // Steady-state stepTyped() allocations must stay strictly bounded per active static entity
    // and scale no worse than linearly (no quadratic rebuilds or spurious entity-view copies).
    constexpr std::size_t kMaxBytesPerActiveStaticEntity = 4096;
    if (activeLarge > activeSmall + 99 * kMaxBytesPerActiveStaticEntity) {
      throw std::runtime_error("Steady-state typed tick allocations exceeded per-entity budget");
    }
    const std::size_t delta50 = activeMedium > activeSmall ? activeMedium - activeSmall : 0;
    const std::size_t delta100 = activeLarge > activeSmall ? activeLarge - activeSmall : 0;
    if (delta50 > 0 && delta100 > delta50 * 2 + std::max<std::size_t>(delta50 / 4, 8192)) {
      throw std::runtime_error("Steady-state typed tick allocations scaled super-linearly with active entities");
    }
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
