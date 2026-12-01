#pragma once
#include "scripts/ScriptBackend.h"
#include <memory>

namespace nodetool::game {

std::unique_ptr<IScriptBackend> makeLuauBackend();

} // namespace nodetool::game
