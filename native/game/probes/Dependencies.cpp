#include <Jolt/Jolt.h>

#include <Jolt/Core/Factory.h>
#include <Jolt/Core/JobSystemSingleThreaded.h>
#include <Jolt/Core/TempAllocator.h>
#include <Jolt/Physics/Body/BodyCreationSettings.h>
#include <Jolt/Physics/Collision/Shape/SphereShape.h>
#include <Jolt/Physics/PhysicsSystem.h>
#include <Jolt/RegisterTypes.h>

extern "C" {
#include <quickjs.h>
}

#include <Luau/Compiler.h>
#include <lua.h>
#include <lualib.h>

#if GAME_LUAU_HAS_CODEGEN
#include <Luau/CodeGen.h>
#endif

#include <cmath>
#include <cstddef>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <string>

static_assert(LUA_USE_LONGJMP == 0, "Luau must use C++ exception unwinding (LUA_USE_LONGJMP=0)");

namespace {

struct RuntimeDeleter {
  void operator()(JSRuntime *value) const { JS_FreeRuntime(value); }
};

struct ContextDeleter {
  void operator()(JSContext *value) const { JS_FreeContext(value); }
};

struct LuaStateDeleter {
  void operator()(lua_State *value) const { lua_close(value); }
};

using LuaStatePtr = std::unique_ptr<lua_State, LuaStateDeleter>;

class BroadPhase final : public JPH::BroadPhaseLayerInterface {
public:
  JPH::uint GetNumBroadPhaseLayers() const override { return 1; }
  JPH::BroadPhaseLayer GetBroadPhaseLayer(JPH::ObjectLayer) const override {
    return JPH::BroadPhaseLayer(0);
  }
#if defined(JPH_EXTERNAL_PROFILE) || defined(JPH_PROFILE_ENABLED)
  const char *GetBroadPhaseLayerName(JPH::BroadPhaseLayer) const override { return "all"; }
#endif
};

class BroadFilter final : public JPH::ObjectVsBroadPhaseLayerFilter {
public:
  bool ShouldCollide(JPH::ObjectLayer, JPH::BroadPhaseLayer) const override { return true; }
};

class PairFilter final : public JPH::ObjectLayerPairFilter {
public:
  bool ShouldCollide(JPH::ObjectLayer, JPH::ObjectLayer) const override { return true; }
};

struct ScopeGuard {
  bool *destroyed;
  ~ScopeGuard() { *destroyed = true; }
};

int probeErrorCallback(lua_State *L) {
  auto *destroyed = static_cast<bool *>(lua_tolightuserdata(L, lua_upvalueindex(1)));
  ScopeGuard guard{destroyed};
  luaL_error(L, "probe error");
}

struct LuaMemoryBudget {
  std::size_t used = 0;
  std::size_t limit = 0;
};

void *boundedLuaAlloc(void *ud, void *ptr, std::size_t osize, std::size_t nsize) {
  auto *budget = static_cast<LuaMemoryBudget *>(ud);
  const std::size_t previousSize = ptr ? osize : 0;
  if (nsize == 0) {
    if (ptr) {
      budget->used -= previousSize;
      std::free(ptr);
    }
    return nullptr;
  }
  if (nsize > previousSize && nsize - previousSize > budget->limit - budget->used) {
    return nullptr;
  }
  void *next = std::realloc(ptr, nsize);
  if (!next) {
    return nullptr;
  }
  budget->used = budget->used - previousSize + nsize;
  return next;
}

int loadLuauChunk(lua_State *L, const char *chunkName, const std::string &source,
                  const Luau::CompileOptions &options = {}) {
  const std::string bytecode = Luau::compile(source, options);
  return luau_load(L, chunkName, bytecode.data(), bytecode.size(), 0);
}

bool evalLuauNumber(lua_State *L, const char *chunkName, const std::string &source,
                    double expected) {
  if (loadLuauChunk(L, chunkName, source) != LUA_OK) {
    lua_pop(L, 1);
    return false;
  }
  if (lua_pcall(L, 0, 1, 0) != LUA_OK) {
    lua_pop(L, 1);
    return false;
  }
  const bool ok = lua_isnumber(L, -1) && lua_tonumber(L, -1) == expected;
  lua_pop(L, 1);
  return ok;
}

int verifyLuau() {
  LuaStatePtr state(luaL_newstate());
  if (!state) {
    return 5;
  }
  luaL_openlibs(state.get());

  bool guardDestroyed = false;
  lua_pushlightuserdata(state.get(), &guardDestroyed);
  lua_pushcclosure(state.get(), &probeErrorCallback, "probe_throw", 1);
  lua_setglobal(state.get(), "probe_throw");
  luaL_sandbox(state.get());

  // 1. Compile, load, sandbox, and execute a basic chunk.
  if (!evalLuauNumber(state.get(), "=probe_mul", "return 6 * 7", 42.0)) {
    return 6;
  }

  // 2. Protected C++ callback error unwind verifies RAII destructor execution.
  if (loadLuauChunk(state.get(), "=probe_unwind", "return probe_throw()") != LUA_OK) {
    return 7;
  }
  const int unwindStatus = lua_pcall(state.get(), 0, 1, 0);
  const char *unwindError = lua_tostring(state.get(), -1);
  const bool unwindOk = unwindStatus == LUA_ERRRUN && guardDestroyed && unwindError != nullptr &&
                        std::string(unwindError).find("probe error") != std::string::npos;
  lua_pop(state.get(), 1);
  if (!unwindOk) {
    return 8;
  }

  // 3. Stack overflow recovery: recursive Luau call fails cleanly and VM stays reusable.
  if (loadLuauChunk(state.get(), "=probe_overflow",
                    "local function f(n) return f(n + 1) + 1 end return f(0)") != LUA_OK) {
    return 9;
  }
  const int overflowStatus = lua_pcall(state.get(), 0, 1, 0);
  lua_pop(state.get(), 1);
  if (overflowStatus != LUA_ERRRUN) {
    return 10;
  }
  if (!evalLuauNumber(state.get(), "=probe_post_overflow", "return 20 + 22", 42.0)) {
    return 11;
  }

  // 4. Custom lua_Alloc 4 MiB OOM recovery.
  LuaMemoryBudget budget{0, 4 * 1024 * 1024};
  {
    LuaStatePtr oomState(lua_newstate(&boundedLuaAlloc, &budget));
    if (!oomState) {
      return 12;
    }
    luaL_openlibs(oomState.get());
    luaL_sandbox(oomState.get());

    if (loadLuauChunk(oomState.get(), "=probe_oom",
                      "local t = {} local s = string.rep('x', 1024) "
                      "for i = 1, 100000 do t[i] = s .. tostring(i) end return #t") != LUA_OK) {
      return 13;
    }
    const int oomStatus = lua_pcall(oomState.get(), 0, 1, 0);
    lua_settop(oomState.get(), 0);
    if (oomStatus != LUA_ERRMEM) {
      return 14;
    }
    lua_gc(oomState.get(), LUA_GCCOLLECT, 0);
    if (budget.used >= budget.limit) {
      return 15;
    }
    if (!evalLuauNumber(oomState.get(), "=probe_post_oom", "return 6 * 7", 42.0)) {
      return 16;
    }
  }
  if (budget.used != 0) {
    return 17;
  }

#if GAME_LUAU_HAS_CODEGEN
  // 5. Desktop CodeGen qualification when GAME_LUAU_HAS_CODEGEN == 1.
  if (!Luau::CodeGen::isSupported()) {
    return 18;
  }
  LuaStatePtr codegenState(luaL_newstate());
  if (!codegenState) {
    return 19;
  }
  luaL_openlibs(codegenState.get());
  luaL_sandbox(codegenState.get());
  Luau::CodeGen::create(codegenState.get());

  Luau::CompileOptions codegenOptions;
  codegenOptions.optimizationLevel = 2;
  codegenOptions.typeInfoLevel = 1;
  if (loadLuauChunk(codegenState.get(), "=probe_codegen",
                    "local function mul(a: number, b: number): number return a * b end "
                    "return mul(6, 7)",
                    codegenOptions) != LUA_OK) {
    return 20;
  }
  const auto compiled = Luau::CodeGen::compile(codegenState.get(), -1, 0);
  if (compiled.hasErrors() || compiled.result != Luau::CodeGen::CodeGenCompilationResult::Success) {
    return 21;
  }
  if (lua_pcall(codegenState.get(), 0, 1, 0) != LUA_OK) {
    lua_pop(codegenState.get(), 1);
    return 22;
  }
  const bool codegenOk =
      lua_isnumber(codegenState.get(), -1) && lua_tonumber(codegenState.get(), -1) == 42.0;
  lua_pop(codegenState.get(), 1);
  if (!codegenOk) {
    return 23;
  }
#endif

  return 0;
}

} // namespace

int main() {
  std::unique_ptr<JSRuntime, RuntimeDeleter> runtime(JS_NewRuntime());
  if (!runtime) {
    return 1;
  }
  JS_SetMemoryLimit(runtime.get(), 8 * 1024 * 1024);
  std::unique_ptr<JSContext, ContextDeleter> context(JS_NewContext(runtime.get()));
  if (!context) {
    return 2;
  }
  constexpr char source[] = "JSON.stringify({state:{score:6*7}})";
  JSValue result =
      JS_Eval(context.get(), source, sizeof(source) - 1, "probe.js", JS_EVAL_TYPE_GLOBAL);
  const char *text = JS_ToCString(context.get(), result);
  const bool scriptOk =
      !JS_IsException(result) && text && std::string(text) == "{\"state\":{\"score\":42}}";
  if (text) {
    JS_FreeCString(context.get(), text);
  }
  JS_FreeValue(context.get(), result);
  if (!scriptOk) {
    return 3;
  }

  JPH::RegisterDefaultAllocator();
  const auto factory = std::make_unique<JPH::Factory>();
  JPH::Factory::sInstance = factory.get();
  JPH::RegisterTypes();
  bool physicsOk = false;
  {
    BroadPhase broadPhase;
    BroadFilter broadFilter;
    PairFilter pairFilter;
    JPH::PhysicsSystem world;
    world.Init(16, 0, 16, 16, broadPhase, broadFilter, pairFilter);
    JPH::TempAllocatorImpl allocator(1024 * 1024);
    JPH::JobSystemSingleThreaded jobs(JPH::cMaxPhysicsJobs);
    auto &bodies = world.GetBodyInterface();
    const auto body = bodies.CreateAndAddBody(
        JPH::BodyCreationSettings(new JPH::SphereShape(0.5F), JPH::RVec3(0, 10, 0),
                                  JPH::Quat::sIdentity(), JPH::EMotionType::Dynamic, 0),
        JPH::EActivation::Activate);
    const auto status = world.Update(1.0F / 60.0F, 1, &allocator, &jobs);
    const auto height = bodies.GetPosition(body).GetY();
    physicsOk = status == JPH::EPhysicsUpdateError::None && std::isfinite(height) && height < 10;
    bodies.RemoveBody(body);
    bodies.DestroyBody(body);
  }
  JPH::UnregisterTypes();
  JPH::Factory::sInstance = nullptr;
  if (!physicsOk) {
    return 4;
  }

  if (const int luauStatus = verifyLuau(); luauStatus != 0) {
    return luauStatus;
  }

  std::cout << "QuickJS, Luau " << GAME_LUAU_VERSION
            << (GAME_LUAU_HAS_CODEGEN ? " (CodeGen ON)" : " (CodeGen OFF)")
            << ", and Jolt fixed step passed\n";
  return 0;
}
