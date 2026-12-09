#pragma once

#include "kernel/runner.h"

#include <memory>
#include <string>

namespace gr {

enum class InnerGraphMode { Subgraph, Workflow, App };

std::unique_ptr<Executor> makeSubgraphExecutor(
    NodeCatalog& catalog,
    Runner& parent,
    std::string nodeId,
    RunOptions options,
    InnerGraphMode mode = InnerGraphMode::Subgraph);

}  // namespace gr
