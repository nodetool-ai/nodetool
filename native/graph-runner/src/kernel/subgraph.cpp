#include "kernel/subgraph.h"

#include <cstdint>
#include <deque>
#include <exception>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <utility>

namespace gr {
namespace {

constexpr unsigned kMaxInnerGraphDepth = 8;

std::string modeName(InnerGraphMode mode) {
  switch (mode) {
    case InnerGraphMode::Subgraph:
      return "Subgraph";
    case InnerGraphMode::Workflow:
      return "Workflow";
    case InnerGraphMode::App:
      return "App";
  }
  return "Subgraph";
}

std::string stringField(const Json& obj, const char* key) {
  if (!obj.is_object()) return {};
  const auto it = obj.find(key);
  if (it == obj.end() || !it->is_string()) return {};
  return it->get<std::string>();
}

std::string trimWhitespace(const std::string& text) {
  const char* ws = " \t\n\r\f\v";
  const size_t first = text.find_first_not_of(ws);
  if (first == std::string::npos) return {};
  const size_t last = text.find_last_not_of(ws);
  return text.substr(first, last - first + 1);
}

bool hasValidGraphShape(const Json& graph) {
  return graph.is_object() && graph.contains("nodes") && graph["nodes"].is_array() &&
         graph.contains("edges") && graph["edges"].is_array();
}

Json collectChildOutputs(const Json& rawOutputs) {
  Json outputs = Json::object();
  if (!rawOutputs.is_object()) return outputs;
  for (const auto& [name, values] : rawOutputs.items()) {
    if (!values.is_array()) continue;
    if (values.size() == 1) {
      outputs[name] = values.front();
    } else if (values.size() > 1) {
      outputs[name] = values;
    }
  }
  return outputs;
}

std::map<std::string, std::string> normalizeInnerNodesAndCollectOutputs(Json& graph) {
  std::map<std::string, std::string> outputNodeNames;
  if (!graph.is_object() || !graph.contains("nodes") || !graph["nodes"].is_array()) {
    return outputNodeNames;
  }
  for (auto& node : graph["nodes"]) {
    if (!node.is_object()) continue;
    if (!node.contains("properties") && node.contains("data")) {
      const auto& data = node["data"];
      if (data.is_object()) {
        if (data.contains("properties") && data["properties"].is_object()) {
          node["properties"] = data["properties"];
        } else {
          node["properties"] = data;
        }
      } else {
        node["properties"] = Json::object();
      }
      node.erase("data");
    }
    const std::string type = stringField(node, "type");
    if (type.rfind("nodetool.output.", 0) == 0) {
      const std::string nodeId = stringField(node, "id");
      const Json props = node.contains("properties") && node["properties"].is_object()
                             ? node["properties"]
                             : Json::object();
      const std::string propName = trimWhitespace(stringField(props, "name"));
      std::string outputName = propName;
      if (!propName.empty()) {
        node["name"] = propName;
      } else {
        const std::string nodeName = trimWhitespace(stringField(node, "name"));
        outputName = nodeName.empty() ? nodeId : nodeName;
      }
      if (!nodeId.empty()) {
        outputNodeNames[nodeId] = outputName;
      }
    }
  }
  return outputNodeNames;
}

Task<Json> failBufferedNode(std::string message) {
  throw NodeError(std::move(message));
  co_return Json::object();
}

// Wraps a forked child NodeCatalog to propagate the active workflowId set down
// nested inner graph runs without mutating RunOptions or adding global state.
//
// Thread affinity: the kernel Loop thread only.
class InnerGraphCatalog final : public NodeCatalog {
public:
  InnerGraphCatalog(std::unique_ptr<NodeCatalog> inner,
                    std::set<std::string> activeWorkflowIds)
      : inner_(std::move(inner)),
        activeWorkflowIds_(std::move(activeWorkflowIds)) {}

  const std::set<std::string>& activeWorkflowIds() const {
    return activeWorkflowIds_;
  }

  Json prepareGraph(Json graph) override {
    return inner_->prepareGraph(std::move(graph));
  }
  Json prepareInputs(const Node& node, Json inputs) override {
    return inner_->prepareInputs(node, std::move(inputs));
  }
  Json prepareInnerGraph(Json graph) override {
    return inner_->prepareInnerGraph(std::move(graph));
  }
  std::unique_ptr<NodeCatalog> forkContext() override {
    return inner_->forkContext();
  }
  Task<std::optional<Json>> triggerEvent(const Node& node, Json event,
                                         StreamIO& io) override {
    return inner_->triggerEvent(node, std::move(event), io);
  }
  std::optional<Json> describe(const Json& node) override {
    return inner_->describe(node);
  }
  std::optional<Json> resolve(const std::string& type) override {
    return inner_->resolve(type);
  }
  Json validate(const Json& node,
                const std::vector<std::string>& connected) override {
    return inner_->validate(node, connected);
  }
  std::unique_ptr<Executor> create(const Json& node) override {
    return inner_->create(node);
  }
  void variableChannel(const std::string& op, const std::string& name) override {
    inner_->variableChannel(op, name);
  }

private:
  std::unique_ptr<NodeCatalog> inner_;
  std::set<std::string> activeWorkflowIds_;
};

// Prepared parameters and child catalog for one inner graph execution.
//
// Thread affinity: the kernel Loop thread only.
struct PreparedInnerRun {
  bool skipEmpty = false;
  Json graph = Json::object();
  Json params = Json::object();
  RunOptions childOptions;
  std::unique_ptr<NodeCatalog> catalog;
  std::string failureLabel;
  std::map<std::string, std::string> outputNodeNames;
};

// Shared handoff state between AppFrames (consumer) and driveChild (producer).
// Unique ownership is impossible because AppFrames can be destroyed early on
// consumer stop while driveChild is still unwinding child Runner cancellation
// on Loop::current().
//
// Thread affinity: the kernel Loop thread only.
struct StreamState {
  Runner* parent = nullptr;
  Runner* child = nullptr;
  size_t cancelToken = 0;
  bool consumerStopped = false;
  bool settled = false;
  std::string failureLabel;
  std::string childError = "unknown error";
  std::map<std::string, std::string> outputNodeNames;
  std::deque<Json> pending;
  std::optional<RunStatus> status;
  std::exception_ptr failure;
  Signal wake;
};

// RAII cleanup for driveChild's child Runner registration. Runs before `child`
// is destroyed, including when Loop::abandon() destroys the coroutine frame.
//
// Thread affinity: the kernel Loop thread only.
struct ChildGuard {
  // Shared with AppFrames so the guard can safely clear the child pointer even
  // if AppFrames was already destroyed.
  std::shared_ptr<StreamState> state;

  explicit ChildGuard(std::shared_ptr<StreamState> s) : state(std::move(s)) {}
  ChildGuard(const ChildGuard&) = delete;
  ChildGuard& operator=(const ChildGuard&) = delete;
  ~ChildGuard() noexcept {
    if (!state) return;
    try {
      if (state->cancelToken != 0 && state->parent != nullptr) {
        state->parent->removeCancelListener(state->cancelToken);
        state->cancelToken = 0;
      }
      state->child = nullptr;
      state->settled = true;
      state->wake.notifyAll();
    } catch (...) {
      state->child = nullptr;
      state->settled = true;
    }
  }
};

Task<void> driveChild(
    // Shared with AppFrames; see StreamState comment.
    std::shared_ptr<StreamState> state,
    std::unique_ptr<NodeCatalog> catalog,
    Json graph,
    Json params,
    RunOptions childOptions) {
  std::weak_ptr<StreamState> weakState = state;
  Runner child(
      *catalog,
      [weakState](const Json& message) {
        auto locked = weakState.lock();
        if (!locked) return;
        const std::string type = stringField(message, "type");
        if (type == "job_update") {
          if (stringField(message, "status") == "failed") {
            const std::string err = stringField(message, "error");
            locked->childError = err.empty() ? "unknown error" : err;
          }
          return;
        }
        if (locked->consumerStopped) return;
        if (locked->parent != nullptr) {
          locked->parent->emitMessage(message);
        }
        if (type == "output_update" && message.contains("value")) {
          const std::string nodeId = stringField(message, "node_id");
          const auto it = locked->outputNodeNames.find(nodeId);
          if (it != locked->outputNodeNames.end()) {
            Json frame = Json::object();
            frame[it->second] = message["value"];
            locked->pending.push_back(std::move(frame));
            locked->wake.notifyAll();
          }
        }
      },
      std::move(childOptions));

  ChildGuard guard(state);
  state->child = &child;
  if (state->consumerStopped) {
    child.cancel();
  } else if (state->parent != nullptr) {
    state->cancelToken = state->parent->onCancel([weakState] {
      if (auto locked = weakState.lock()) {
        if (locked->child != nullptr) locked->child->cancel();
      }
    });
  }

  std::exception_ptr failure;
  std::optional<RunStatus> status;
  try {
    status = co_await child.run(std::move(graph), std::move(params));
  } catch (...) {
    failure = std::current_exception();
  }

  if (state->cancelToken != 0 && state->parent != nullptr) {
    state->parent->removeCancelListener(state->cancelToken);
    state->cancelToken = 0;
  }
  state->child = nullptr;
  state->failure = failure;
  state->status = status;
  state->settled = true;
  state->wake.notifyAll();
}

// Executes Subgraph, Workflow, and App inner graphs on child Runner instances.
//
// Thread affinity: the kernel Loop thread only.
class SubgraphExecutor final : public Executor {
public:
  SubgraphExecutor(NodeCatalog& catalog, Runner& parent, std::string nodeId,
                   RunOptions options, InnerGraphMode mode)
      : catalog_(catalog),
        parent_(parent),
        nodeId_(std::move(nodeId)),
        options_(std::move(options)),
        mode_(mode) {}

  void beginInvocation(const std::string& key) override {
    const auto lineage = nlohmann::json::parse(key.empty() ? "{}" : key);
    if (!lineage.is_object()) {
      throw NodeError("Subgraph invocation lineage must be an object");
    }
    auto scope = Json::parse(options_.executionScope);
    if (!scope.is_array()) {
      throw NodeError("Subgraph execution scope must be a path");
    }
    auto& occurrence = occurrences_[lineage.dump()];
    scope.push_back(Json::array({nodeId_, Json::parse(lineage.dump()), occurrence++}));
    invocationScope_ = scope.dump();
  }

  Task<void> initialize() override { co_return; }
  Task<void> preProcess() override { co_return; }
  Task<void> finalize() override { co_return; }

  PreparedInnerRun prepareRun(const Json& inputs) {
    PreparedInnerRun prepared;
    Json graph;
    Json params = Json::object();
    std::string jobPrefix = "sub";
    std::string childWorkflowId;
    std::string failureLabel = "Subgraph";

    if (mode_ == InnerGraphMode::Subgraph) {
      if (!inputs.is_object() || !inputs.contains("graph") ||
          !hasValidGraphShape(inputs["graph"]) || inputs["graph"]["nodes"].empty()) {
        prepared.skipEmpty = true;
        return prepared;
      }
      graph = inputs["graph"];
      params = inputs;
      params.erase("graph");
      jobPrefix = "sub";
      failureLabel = "Subgraph";
    } else if (mode_ == InnerGraphMode::Workflow) {
      if (!inputs.is_object() || !inputs.contains("workflow_json") ||
          !inputs["workflow_json"].is_object()) {
        prepared.skipEmpty = true;
        return prepared;
      }
      const Json& workflowJson = inputs["workflow_json"];
      if (!workflowJson.contains("graph") || !hasValidGraphShape(workflowJson["graph"])) {
        prepared.skipEmpty = true;
        return prepared;
      }
      graph = workflowJson["graph"];
      childWorkflowId = stringField(inputs, "workflow_id");
      if (childWorkflowId.empty()) {
        childWorkflowId = stringField(workflowJson, "id");
      }
      params = inputs;
      params.erase("workflow_id");
      params.erase("workflow_json");
      jobPrefix = "sub";
      failureLabel = "Sub-workflow";
    } else {
      const std::string appId = stringField(inputs, "app_id");
      if (!inputs.is_object() || !inputs.contains("app_json") ||
          !inputs["app_json"].is_object()) {
        throw NodeError("Select an app to run.");
      }
      const Json& appJson = inputs["app_json"];
      if (!appJson.contains("graph") || !hasValidGraphShape(appJson["graph"])) {
        if (appId.empty() && appJson.empty()) {
          throw NodeError("Select an app to run.");
        }
        throw NodeError(
            "The selected app has no workflow to run. Select the app again.");
      }
      graph = appJson["graph"];
      childWorkflowId = stringField(appJson, "workflow_id");
      if (childWorkflowId.empty()) {
        childWorkflowId = appId;
      }
      std::string appName = stringField(appJson, "name");
      if (appName.empty()) {
        appName = appId;
      }
      failureLabel = "App \"" + appName + "\"";
      jobPrefix = "app";
      if (appJson.contains("constants") && appJson["constants"].is_object()) {
        for (const auto& [k, v] : appJson["constants"].items()) {
          params[k] = v;
        }
      }
      for (const auto& [k, v] : inputs.items()) {
        if (k == "app_id" || k == "app_json") continue;
        params[k] = v;
      }
    }

    graph = catalog_.prepareInnerGraph(std::move(graph));
    if (options_.innerGraphDepth >= kMaxInnerGraphDepth) {
      throw NodeError("Inner graphs are nested more than 8 levels deep.");
    }

    std::set<std::string> activeWorkflowIds;
    if (const auto* wrapped = dynamic_cast<const InnerGraphCatalog*>(&catalog_)) {
      activeWorkflowIds = wrapped->activeWorkflowIds();
    } else if (!options_.workflowId.empty()) {
      activeWorkflowIds.insert(options_.workflowId);
    }
    if (!childWorkflowId.empty() && activeWorkflowIds.count(childWorkflowId) > 0) {
      throw NodeError("Workflow " + childWorkflowId +
                      " runs itself through an App or Workflow node.");
    }
    if (!childWorkflowId.empty()) {
      activeWorkflowIds.insert(childWorkflowId);
    }

    auto forked = catalog_.forkContext();
    if (!forked) {
      throw NodeError(failureLabel + " context cloning is unavailable");
    }

    prepared.outputNodeNames = normalizeInnerNodesAndCollectOutputs(graph);
    if (!invocationScope_) beginInvocation("{}");

    RunOptions childOptions = options_;
    ++childOptions.innerGraphDepth;
    if (invocationScope_.has_value()) childOptions.executionScope = *invocationScope_;
    if (!childOptions.rootJobId) childOptions.rootJobId = options_.jobId;
    if (!childWorkflowId.empty()) childOptions.workflowId = childWorkflowId;
    if (childOptions.executionPolicy) {
      // Shared with StatefulExecutor wrappers inside the child Runner
      // (RunOptions::executionPolicy is std::shared_ptr).
      childOptions.executionPolicy =
          std::make_shared<ExecutionPolicy>(*childOptions.executionPolicy);
    }
    // Display IDs may vary. Persistence and callback identity use executionScope.
    childOptions.jobId +=
        "/" + jobPrefix + "-" + nodeId_ + "-" + std::to_string(++nextJob_);

    prepared.graph = std::move(graph);
    prepared.params = std::move(params);
    prepared.childOptions = std::move(childOptions);
    prepared.catalog = std::make_unique<InnerGraphCatalog>(
        std::move(forked), std::move(activeWorkflowIds));
    prepared.failureLabel = std::move(failureLabel);
    return prepared;
  }

  Runner& parent() { return parent_; }

  Task<Json> process(Json inputs) override {
    if (mode_ == InnerGraphMode::App) {
      auto frames = genProcess(std::move(inputs));
      Json result = Json::object();
      for (;;) {
        auto partial = co_await frames->next();
        if (!partial) break;
        if (partial->is_object()) {
          for (auto& [k, v] : partial->items()) {
            result[k] = std::move(v);
          }
        }
      }
      co_return result;
    }

    PreparedInnerRun prepared = prepareRun(inputs);
    if (prepared.skipEmpty) co_return Json::object();

    std::string childError = "unknown error";
    Runner child(
        *prepared.catalog,
        [this, &childError](const Json& message) {
          if (stringField(message, "type") != "job_update") {
            parent_.emitMessage(message);
          } else if (stringField(message, "status") == "failed") {
            const std::string err = stringField(message, "error");
            childError = err.empty() ? "unknown error" : err;
          }
        },
        std::move(prepared.childOptions));

    // Local guard tied to this coroutine frame; disconnects before `child` dies.
    // Thread affinity: the kernel Loop thread only.
    struct CancellationWatch {
      Runner& parent;
      size_t token = 0;
      CancellationWatch(Runner& p, size_t t) : parent(p), token(t) {}
      CancellationWatch(const CancellationWatch&) = delete;
      CancellationWatch& operator=(const CancellationWatch&) = delete;
      ~CancellationWatch() { parent.removeCancelListener(token); }
    };
    CancellationWatch watch(parent_, parent_.onCancel([&child] { child.cancel(); }));

    std::exception_ptr failure;
    std::optional<RunStatus> status;
    try {
      status = co_await child.run(std::move(prepared.graph), std::move(prepared.params));
    } catch (...) {
      failure = std::current_exception();
    }
    if (failure) std::rethrow_exception(failure);
    if (*status == RunStatus::Cancelled) {
      throw NodeError(prepared.failureLabel + " cancelled");
    }
    if (*status == RunStatus::Failed) {
      throw NodeError(prepared.failureLabel + " failed: " + childError);
    }
    co_return collectChildOutputs(child.outputs());
  }

  // Yields one collected output frame for Subgraph and Workflow nodes.
  //
  // Thread affinity: the kernel Loop thread only.
  class SingleFrameIterator final : public FrameIterator {
  public:
    SingleFrameIterator(SubgraphExecutor& executor, Json inputs)
        : executor_(executor), inputs_(std::move(inputs)) {}
    Task<std::optional<Json>> next() override {
      if (done_) co_return std::nullopt;
      done_ = true;
      co_return co_await executor_.process(inputs_);
    }

  private:
    SubgraphExecutor& executor_;
    Json inputs_;
    bool done_ = false;
  };

  // Streams `{ [outputName]: value }` frames incrementally from an App child
  // Runner and cancels the child if destroyed before completion.
  //
  // Thread affinity: the kernel Loop thread only.
  class AppFrames final : public FrameIterator {
  public:
    AppFrames(SubgraphExecutor& executor, Json inputs)
        : executor_(executor), inputs_(std::move(inputs)) {}
    AppFrames(const AppFrames&) = delete;
    AppFrames& operator=(const AppFrames&) = delete;
    ~AppFrames() override {
      if (!state_) return;
      state_->consumerStopped = true;
      if (state_->cancelToken != 0 && state_->parent != nullptr) {
        state_->parent->removeCancelListener(state_->cancelToken);
        state_->cancelToken = 0;
      }
      state_->parent = nullptr;
      if (!state_->settled && state_->child != nullptr) {
        state_->child->cancel();
      }
    }

    Task<std::optional<Json>> next() override {
      if (done_) co_return std::nullopt;
      if (!started_) {
        started_ = true;
        if (executor_.parent().cancelled()) {
          done_ = true;
          co_return std::nullopt;
        }
        PreparedInnerRun prepared;
        try {
          prepared = executor_.prepareRun(inputs_);
        } catch (...) {
          done_ = true;
          throw;
        }
        if (prepared.skipEmpty) {
          done_ = true;
          co_return std::nullopt;
        }
        // Shared with driveChild so early destruction of AppFrames cannot
        // invalidate state while child Runner cancellation unwinds.
        state_ = std::make_shared<StreamState>();
        state_->parent = &executor_.parent();
        state_->failureLabel = std::move(prepared.failureLabel);
        state_->outputNodeNames = std::move(prepared.outputNodeNames);
        driver_.emplace(driveChild(state_, std::move(prepared.catalog),
                                   std::move(prepared.graph),
                                   std::move(prepared.params),
                                   std::move(prepared.childOptions)));
      }

      for (;;) {
        if (!state_->pending.empty()) {
          Json frame = std::move(state_->pending.front());
          state_->pending.pop_front();
          co_return frame;
        }
        if (state_->settled) {
          done_ = true;
          if (state_->failure) std::rethrow_exception(state_->failure);
          if (state_->status && *state_->status == RunStatus::Failed) {
            throw NodeError(state_->failureLabel + " failed: " + state_->childError);
          }
          co_return std::nullopt;
        }
        co_await state_->wake.wait();
      }
    }

  private:
    SubgraphExecutor& executor_;
    Json inputs_;
    bool started_ = false;
    bool done_ = false;
    // Shared with driveChild; see StreamState comment.
    std::shared_ptr<StreamState> state_;
    std::optional<Task<void>> driver_;
  };

  std::unique_ptr<FrameIterator> genProcess(Json inputs) override {
    if (mode_ == InnerGraphMode::App) {
      return std::make_unique<AppFrames>(*this, std::move(inputs));
    }
    return std::make_unique<SingleFrameIterator>(*this, std::move(inputs));
  }

  bool hasRun() const override { return false; }

  Task<Json> run(StreamIO& io) override {
    (void)io;
    return failBufferedNode(modeName(mode_) + " is a buffered node");
  }

private:
  NodeCatalog& catalog_;
  Runner& parent_;
  std::string nodeId_;
  RunOptions options_;
  InnerGraphMode mode_ = InnerGraphMode::Subgraph;
  std::uint64_t nextJob_ = 0;
  std::map<std::string, unsigned long long> occurrences_;
  std::optional<std::string> invocationScope_;
};

}  // namespace

std::unique_ptr<Executor> makeSubgraphExecutor(NodeCatalog& catalog,
                                               Runner& parent,
                                               std::string nodeId,
                                               RunOptions options,
                                               InnerGraphMode mode) {
  return std::make_unique<SubgraphExecutor>(catalog, parent, std::move(nodeId),
                                            std::move(options), mode);
}

}  // namespace gr
