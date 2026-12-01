#pragma once
#include "scripts/ScriptBackend.h"
#include <memory>

namespace nodetool::game {

std::unique_ptr<IScriptBackend> makeQuickJsBackend();

} // namespace nodetool::game
