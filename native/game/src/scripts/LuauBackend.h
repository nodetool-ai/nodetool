#pragma once
#include "scripts/ScriptBackend.h"
#include <memory>

namespace nodetool::game {

bool luauCodeGenSupported() noexcept;
bool defaultLuauCodeGenEnabled() noexcept;
std::unique_ptr<IScriptBackend> makeLuauBackend();

} // namespace nodetool::game
