#pragma once
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <memory>
#include <span>
#include <string>
#include <unordered_map>
namespace nodetool::game {
class ScriptWorld {
public:
    explicit ScriptWorld(const Json& entities);
    explicit ScriptWorld(std::span<const RuntimeEntity> entities);
    const Json* find(const std::string& id) const;
    const RuntimeEntity* findTyped(const std::string& id) const;
private:
    std::unordered_map<std::string, const Json*> entities_;
    std::unordered_map<std::string, const RuntimeEntity*> typedEntities_;
};
/**
 * Bounded QuickJS invocations. Persistent behavior state is explicit JSON.
 * One runtime and one hardened realm for each distinct source are reused across calls.
 * Each call evaluates the source again, so closures never carry state between calls.
 * Calls require exclusive ownership. A host may move between threads sequentially.
 */
class ScriptHost {
public:
    ScriptHost();
    ~ScriptHost();
    ScriptHost(ScriptHost&&) noexcept;
    ScriptHost& operator=(ScriptHost&&) noexcept;
    Json invoke(const Json& call);
    Json invoke(const Json& call, const ScriptWorld& world);
    ScriptResult invokeTyped(const ScriptCall& call, const ScriptWorld& world);
    void validateSource(const std::string& source, const std::string& scriptId);
    struct Engine;
private:
    std::unique_ptr<Engine> engine_;
};
}
