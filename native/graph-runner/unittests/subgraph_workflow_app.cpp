// Unit tests for Subgraph, Workflow, and App inner graph execution in the
// C++ kernel (src/kernel/subgraph.cpp and src/kernel/runner.cpp).
#include "kernel/executor.h"
#include "kernel/runner.h"
#include "kernel/subgraph.h"
#include "kernel/task.h"

#include <cstdio>
#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace {

using gr::Executor;
using gr::FrameIterator;
using gr::InnerGraphMode;
using gr::Json;
using gr::Loop;
using gr::NodeCatalog;
using gr::NodeError;
using gr::RunOptions;
using gr::Runner;
using gr::RunStatus;
using gr::StreamIO;
using gr::Task;
using gr::Tick;

// Test check counters kept on the stack instead of file-scope globals.
//
// Thread affinity: the test main thread only.
struct TestStats {
  int checks = 0;
  int failures = 0;

  void check(bool condition, const char* expr, int line) {
    ++checks;
    if (!condition) {
      ++failures;
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, line, expr);
    }
  }
};

#define CHECK(stats, cond) (stats).check((cond), #cond, __LINE__)

// Shared observations across forked FakeCatalog instances in one test case.
// Unique ownership is impossible because FakeCatalog::forkContext() hands out
// child catalogs owned by child Runners while the test inspects observations.
//
// Thread affinity: the kernel Loop thread only.
struct SpyState {
  int producedCount = 0;
  std::vector<Json> downstreamValues;
  std::function<void()> onFirstDownstream;
};

Task<Json> failBufferedTestNode(std::string message) {
  throw NodeError(std::move(message));
  co_return Json::object();
}

// Single-frame iterator for simple buffered test executors.
//
// Thread affinity: the kernel Loop thread only.
class OneFrame final : public FrameIterator {
public:
  OneFrame(Executor& executor, Json inputs)
      : executor_(executor), inputs_(std::move(inputs)) {}

  Task<std::optional<Json>> next() override {
    if (done_) co_return std::nullopt;
    done_ = true;
    co_return co_await executor_.process(inputs_);
  }

private:
  Executor& executor_;
  Json inputs_;
  bool done_ = false;
};

// Simple buffered node executor driven by a synchronous callback.
//
// Thread affinity: the kernel Loop thread only.
class FnExecutor final : public Executor {
public:
  explicit FnExecutor(std::function<Json(const Json&)> fn) : fn_(std::move(fn)) {}

  Task<void> initialize() override { co_return; }
  Task<void> preProcess() override { co_return; }
  Task<void> finalize() override { co_return; }

  Task<Json> process(Json inputs) override {
    co_await Tick{};
    co_return fn_(inputs);
  }

  std::unique_ptr<FrameIterator> genProcess(Json inputs) override {
    return std::make_unique<OneFrame>(*this, std::move(inputs));
  }

  bool hasRun() const override { return false; }

  Task<Json> run(StreamIO& io) override {
    (void)io;
    return failBufferedTestNode("FnExecutor is buffered");
  }

private:
  std::function<Json(const Json&)> fn_;
};

// Yields `count` items one per Loop turn to test incremental streaming and
// early cancellation deterministically.
//
// Thread affinity: the kernel Loop thread only.
class StreamProducerFrames final : public FrameIterator {
public:
  StreamProducerFrames(int count, std::string prefix,
                       // Shared with SpyState owner; see SpyState comment.
                       std::shared_ptr<SpyState> spy)
      : count_(count), prefix_(std::move(prefix)), spy_(std::move(spy)) {}

  Task<std::optional<Json>> next() override {
    co_await Tick{};
    if (index_ >= count_) co_return std::nullopt;
    const int current = index_++;
    if (spy_) ++spy_->producedCount;
    co_return Json{{"output", prefix_ + "-" + std::to_string(current)}};
  }

private:
  int count_ = 0;
  int index_ = 0;
  std::string prefix_;
  // Shared with test harness; see SpyState comment.
  std::shared_ptr<SpyState> spy_;
};

// Streaming producer executor for incremental App tests.
//
// Thread affinity: the kernel Loop thread only.
class StreamProducerExecutor final : public Executor {
public:
  explicit StreamProducerExecutor(
      // Shared with test harness; see SpyState comment.
      std::shared_ptr<SpyState> spy)
      : spy_(std::move(spy)) {}

  Task<void> initialize() override { co_return; }
  Task<void> preProcess() override { co_return; }
  Task<void> finalize() override { co_return; }

  Task<Json> process(Json inputs) override {
    auto frames = genProcess(std::move(inputs));
    Json last = Json::object();
    for (;;) {
      auto frame = co_await frames->next();
      if (!frame) break;
      last = std::move(*frame);
    }
    co_return last;
  }

  std::unique_ptr<FrameIterator> genProcess(Json inputs) override {
    const int count = inputs.is_object() && inputs.contains("count") &&
                              inputs["count"].is_number_integer()
                          ? inputs["count"].get<int>()
                          : 0;
    const std::string prefix = inputs.is_object() && inputs.contains("prefix") &&
                                       inputs["prefix"].is_string()
                                   ? inputs["prefix"].get<std::string>()
                                   : std::string("item");
    return std::make_unique<StreamProducerFrames>(count, prefix, spy_);
  }

  bool hasRun() const override { return false; }

  Task<Json> run(StreamIO& io) override {
    (void)io;
    return failBufferedTestNode("StreamProducerExecutor is buffered");
  }

private:
  // Shared with test harness; see SpyState comment.
  std::shared_ptr<SpyState> spy_;
};

// Minimal in-memory NodeCatalog supporting Input, Output, Subgraph, Workflow,
// App, and deterministic test nodes.
//
// Thread affinity: the kernel Loop thread only.
class FakeCatalog final : public NodeCatalog {
public:
  explicit FakeCatalog(
      // Shared with forked child catalogs; see SpyState comment.
      std::shared_ptr<SpyState> spy = std::make_shared<SpyState>())
      : spy_(std::move(spy)) {}

  std::unique_ptr<NodeCatalog> forkContext() override {
    return std::make_unique<FakeCatalog>(spy_);
  }

  std::optional<Json> describe(const Json& node) override {
    const std::string type = node.value("type", std::string());
    if (type == "nodetool.output.Output") {
      return Json{
          {"is_streaming_input", false},
          {"is_streaming_output", true},
          {"is_controlled", false},
          {"is_join_node", false},
          {"is_trigger", false},
          {"retry_safe", false},
          {"always_emit_output_updates", false},
          {"input_mode", "buffered"},
          {"output_correlation",
           {{"output", {{"kind", "forward"}, {"source", "value"}}}}},
          {"append_static_inputs", Json::array()},
          {"has_run", false},
      };
    }
    if (type == "nodetool.workflows.subgraph.Subgraph" ||
        type == "nodetool.workflows.workflow_node.Workflow" ||
        type == "nodetool.workflows.app_node.App") {
      Json flags{
          {"is_streaming_input", false},
          {"is_streaming_output", true},
          {"is_controlled", false},
          {"is_join_node", false},
          {"is_trigger", false},
          {"retry_safe", false},
          {"always_emit_output_updates", false},
          {"input_mode", "buffered"},
          {"append_static_inputs", Json::array()},
          {"has_run", false},
      };
      if (node.is_object() && node.contains("dynamic_output_correlation") &&
          node["dynamic_output_correlation"].is_object()) {
        flags["output_correlation"] = node["dynamic_output_correlation"];
      }
      return flags;
    }
    if (type == "test.StreamProducer") {
      return Json{
          {"is_streaming_input", false},
          {"is_streaming_output", true},
          {"is_controlled", false},
          {"is_join_node", false},
          {"is_trigger", false},
          {"retry_safe", false},
          {"always_emit_output_updates", false},
          {"input_mode", "buffered"},
          {"output_correlation",
           {{"output",
             {{"kind", "iteration"},
              {"source", "__execution__"},
              {"group", "items"}}}}},
          {"append_static_inputs", Json::array()},
          {"has_run", false},
      };
    }
    if (type == "nodetool.input.StringInput" ||
        type == "nodetool.input.IntegerInput" || type == "test.Input" ||
        type == "test.Combine" || type == "test.Fail" ||
        type == "test.CancelOnFirst") {
      return Json{
          {"is_streaming_input", false},
          {"is_streaming_output", false},
          {"is_controlled", false},
          {"is_join_node", false},
          {"is_trigger", false},
          {"retry_safe", false},
          {"always_emit_output_updates", false},
          {"input_mode", "buffered"},
          {"append_static_inputs", Json::array()},
          {"has_run", false},
      };
    }
    return std::nullopt;
  }

  std::optional<Json> resolve(const std::string& type) override {
    if (type == "nodetool.output.Output") {
      return Json{
          {"nodeType", type},
          {"propertyTypes", {{"name", "str"}, {"value", "any"}}},
          {"outputs", {{"output", "any"}}},
          {"supportsDynamicInputs", false},
          {"descriptorDefaults",
           {{"name", "Output"},
            {"is_streaming_output", true},
            {"input_mode", "buffered"},
            {"output_correlation",
             {{"output", {{"kind", "forward"}, {"source", "value"}}}}}}},
      };
    }
    if (type == "nodetool.workflows.subgraph.Subgraph" ||
        type == "nodetool.workflows.workflow_node.Workflow" ||
        type == "nodetool.workflows.app_node.App") {
      return Json{
          {"nodeType", type},
          {"propertyTypes", Json::object()},
          {"outputs", Json::object()},
          {"supportsDynamicInputs", true},
          {"descriptorDefaults",
           {{"is_streaming_output", true}, {"input_mode", "buffered"}}},
      };
    }
    if (type == "test.StreamProducer") {
      return Json{
          {"nodeType", type},
          {"propertyTypes", {{"count", "int"}, {"prefix", "str"}}},
          {"outputs", {{"output", "str"}}},
          {"supportsDynamicInputs", false},
          {"descriptorDefaults",
           {{"is_streaming_output", true},
            {"input_mode", "buffered"},
            {"output_correlation",
             {{"output",
               {{"kind", "iteration"},
                {"source", "__execution__"},
                {"group", "items"}}}}}}},
      };
    }
    if (type == "nodetool.input.StringInput" ||
        type == "nodetool.input.IntegerInput" || type == "test.Input" ||
        type == "test.Combine" || type == "test.Fail" ||
        type == "test.CancelOnFirst") {
      return Json{
          {"nodeType", type},
          {"propertyTypes", Json::object()},
          {"outputs", {{"output", "any"}}},
          {"supportsDynamicInputs", true},
          {"descriptorDefaults",
           {{"is_streaming_output", false}, {"input_mode", "buffered"}}},
      };
    }
    return std::nullopt;
  }

  Json validate(const Json&, const std::vector<std::string>&) override {
    return Json::array();
  }

  std::unique_ptr<Executor> create(const Json& node) override {
    const std::string type = node.value("type", std::string());
    if (type == "nodetool.workflows.subgraph.Subgraph" ||
        type == "nodetool.workflows.workflow_node.Workflow" ||
        type == "nodetool.workflows.app_node.App") {
      throw std::logic_error("Inner graph node was not intercepted by Runner: " +
                             type);
    }
    if (type == "nodetool.output.Output") {
      return gr::makeOutputExecutor(
          node.contains("properties") ? node["properties"] : Json());
    }
    if (type == "nodetool.input.StringInput" ||
        type == "nodetool.input.IntegerInput") {
      return std::make_unique<FnExecutor>([](const Json& inputs) {
        return Json{{"output", inputs.contains("value") ? inputs["value"] : Json()}};
      });
    }
    if (type == "test.Input") {
      return std::make_unique<FnExecutor>([](const Json& inputs) { return inputs; });
    }
    if (type == "test.Combine") {
      return std::make_unique<FnExecutor>([](const Json& inputs) {
        const std::string a = inputs.contains("a") && inputs["a"].is_string()
                                  ? inputs["a"].get<std::string>()
                                  : std::string();
        const std::string b = inputs.contains("b") && inputs["b"].is_string()
                                  ? inputs["b"].get<std::string>()
                                  : std::string();
        const std::string c = inputs.contains("c") && inputs["c"].is_string()
                                  ? inputs["c"].get<std::string>()
                                  : std::string();
        return Json{{"output", a + "|" + b + "|" + c}};
      });
    }
    if (type == "test.Fail") {
      return std::make_unique<FnExecutor>([](const Json& inputs) -> Json {
        const std::string msg =
            inputs.contains("message") && inputs["message"].is_string()
                ? inputs["message"].get<std::string>()
                : std::string("boom");
        throw NodeError(msg);
      });
    }
    if (type == "test.StreamProducer") {
      return std::make_unique<StreamProducerExecutor>(spy_);
    }
    if (type == "test.CancelOnFirst") {
      // Shared with FakeCatalog; see SpyState comment.
      std::shared_ptr<SpyState> spy = spy_;
      return std::make_unique<FnExecutor>([spy](const Json& inputs) {
        const Json value = inputs.contains("value") ? inputs["value"] : Json();
        if (spy) {
          const bool first = spy->downstreamValues.empty();
          spy->downstreamValues.push_back(value);
          if (first && spy->onFirstDownstream) spy->onFirstDownstream();
        }
        return Json{{"output", value}};
      });
    }
    throw std::runtime_error("Unknown test node type: " + type);
  }

private:
  // Shared with forked child catalogs; see SpyState comment.
  std::shared_ptr<SpyState> spy_;
};

// Captured outcome of one synchronous Loop-driven Runner::run().
//
// Thread affinity: the kernel Loop thread only.
struct RunResult {
  RunStatus status = RunStatus::Failed;
  Json outputs = Json::object();
  std::string jobError;
  std::vector<Json> messages;
};

RunResult runGraph(NodeCatalog& catalog, const Json& graph,
                   const Json& params = Json::object(),
                   RunOptions options = {}) {
  RunResult result;
  Runner runner(
      catalog,
      [&result](const Json& message) {
        result.messages.push_back(message);
        if (message.value("type", std::string()) == "job_update" &&
            message.value("status", std::string()) == "failed") {
          result.jobError = message.value("error", std::string());
        }
      },
      std::move(options));
  auto task = runner.run(graph, params);
  Loop::current().run();
  result.status = task.get();
  result.outputs = runner.outputs();
  return result;
}

Json makeEdge(const std::string& id, const std::string& source,
              const std::string& sourceHandle, const std::string& target,
              const std::string& targetHandle) {
  return Json{{"id", id},
              {"source", source},
              {"sourceHandle", sourceHandle},
              {"target", target},
              {"targetHandle", targetHandle}};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

void workflowMissingJsonReturnsEmpty(TestStats& stats) {
  FakeCatalog catalog;
  const Json missingAll = {
      {"nodes",
       Json::array({{{"id", "wf"},
                     {"name", "wf"},
                     {"type", "nodetool.workflows.workflow_node.Workflow"},
                     {"properties", Json::object()}}})},
      {"edges", Json::array()}};
  const RunResult r1 = runGraph(catalog, missingAll);
  CHECK(stats, r1.status == RunStatus::Completed);
  CHECK(stats, r1.outputs["wf"] == Json::array());

  const Json missingGraph = {
      {"nodes",
       Json::array({{{"id", "wf"},
                     {"name", "wf"},
                     {"type", "nodetool.workflows.workflow_node.Workflow"},
                     {"properties",
                      {{"workflow_id", "sub-1"},
                       {"workflow_json", {{"id", "sub-1"}}}}}}})},
      {"edges", Json::array()}};
  const RunResult r2 = runGraph(catalog, missingGraph);
  CHECK(stats, r2.status == RunStatus::Completed);
  CHECK(stats, r2.outputs["wf"] == Json::array());
  CHECK(stats, Loop::current().liveFrames() == 0);
}

void workflowForwardsParamsAndStripsOwnFields(TestStats& stats) {
  FakeCatalog catalog;
  // Inner graph reads `text`, plus `workflow_id` and `workflow_json` (both
  // must stay at their defaults because Workflow strips them from params).
  const Json innerGraph = {
      {"nodes",
       Json::array({
           {{"id", "in_text"},
            {"type", "nodetool.input.StringInput"},
            {"data", {{"name", "text"}, {"value", "default_text"}}}},
           {{"id", "in_wf_id"},
            {"type", "nodetool.input.StringInput"},
            {"data", {{"name", "workflow_id"}, {"value", "kept_wf_id_default"}}}},
           {{"id", "in_wf_json"},
            {"type", "nodetool.input.StringInput"},
            {"data", {{"name", "workflow_json"}, {"value", "kept_wf_json_default"}}}},
           {{"id", "combine"}, {"type", "test.Combine"}, {"properties", Json::object()}},
           {{"id", "out"},
            {"type", "nodetool.output.Output"},
            {"data", {{"name", "answer"}, {"value", ""}}}},
       })},
      {"edges",
       Json::array({
           makeEdge("e1", "in_text", "output", "combine", "a"),
           makeEdge("e2", "in_wf_id", "output", "combine", "b"),
           makeEdge("e3", "in_wf_json", "output", "combine", "c"),
           makeEdge("e4", "combine", "output", "out", "value"),
       })},
  };

  const Json parentGraph = {
      {"nodes",
       Json::array({
           {{"id", "p_in"}, {"type", "test.Input"}, {"name", "greeting"}},
           {{"id", "wf"},
            {"name", "wf"},
            {"type", "nodetool.workflows.workflow_node.Workflow"},
            {"properties",
             {{"workflow_id", "sub-wf-1"},
              {"workflow_json", {{"id", "sub-wf-1"}, {"graph", innerGraph}}}}}},
           {{"id", "p_out"},
            {"type", "nodetool.output.Output"},
            {"properties", {{"name", "final"}, {"value", ""}}}},
       })},
      {"edges",
       Json::array({
           makeEdge("pe1", "p_in", "value", "wf", "text"),
           makeEdge("pe2", "wf", "answer", "p_out", "value"),
       })},
  };

  RunOptions opts;
  opts.workflowId = "root-wf";
  const RunResult r = runGraph(catalog, parentGraph, {{"greeting", "hello"}}, opts);
  CHECK(stats, r.status == RunStatus::Completed);
  CHECK(stats, r.outputs["final"] ==
                   Json::array({"hello|kept_wf_id_default|kept_wf_json_default"}));

  // Verify failure label is "Sub-workflow".
  const Json failingInner = {
      {"nodes",
       Json::array({{{"id", "boom"},
                     {"type", "test.Fail"},
                     {"properties", {{"message", "inner broken"}}}}})},
      {"edges", Json::array()}};
  const Json failingParent = {
      {"nodes",
       Json::array({{{"id", "wf"},
                     {"name", "wf"},
                     {"type", "nodetool.workflows.workflow_node.Workflow"},
                     {"properties",
                      {{"workflow_json",
                        {{"id", "sub-fail"}, {"graph", failingInner}}}}}}})},
      {"edges", Json::array()}};
  const RunResult failed = runGraph(catalog, failingParent, Json::object(), opts);
  CHECK(stats, failed.status == RunStatus::Failed);
  CHECK(stats, failed.jobError.find("Sub-workflow failed:") != std::string::npos);
  CHECK(stats, failed.jobError.find("inner broken") != std::string::npos);
  CHECK(stats, Loop::current().liveFrames() == 0);
}

void appErrorMessages(TestStats& stats) {
  FakeCatalog catalog;
  RunOptions opts;
  opts.workflowId = "root-app-err";

  // 1. Missing app_json -> "Select an app to run."
  const Json missingJson = {
      {"nodes",
       Json::array({{{"id", "app"},
                     {"type", "nodetool.workflows.app_node.App"},
                     {"properties", Json::object()}}})},
      {"edges", Json::array()}};
  const RunResult r1 = runGraph(catalog, missingJson, Json::object(), opts);
  CHECK(stats, r1.status == RunStatus::Failed);
  CHECK(stats, r1.jobError.find("Select an app to run.") != std::string::npos);

  // 2. Empty default props (app_id: "", app_json: {}) -> "Select an app to run."
  const Json emptyDefaults = {
      {"nodes",
       Json::array({{{"id", "app"},
                     {"type", "nodetool.workflows.app_node.App"},
                     {"properties", {{"app_id", ""}, {"app_json", Json::object()}}}}})},
      {"edges", Json::array()}};
  const RunResult r2 = runGraph(catalog, emptyDefaults, Json::object(), opts);
  CHECK(stats, r2.status == RunStatus::Failed);
  CHECK(stats, r2.jobError.find("Select an app to run.") != std::string::npos);

  // 2b. Empty app_id with non-empty app_json lacking a graph still reports
  // "Select an app to run." (matches TS AppNode).
  const Json emptyIdWithMetadata = {
      {"nodes",
       Json::array({{{"id", "app"},
                     {"type", "nodetool.workflows.app_node.App"},
                     {"properties", {{"app_id", ""}, {"app_json", {{"name", "Stale"}}}}}}})},
      {"edges", Json::array()}};
  const RunResult r2b = runGraph(catalog, emptyIdWithMetadata, Json::object(), opts);
  CHECK(stats, r2b.status == RunStatus::Failed);
  CHECK(stats, r2b.jobError.find("Select an app to run.") != std::string::npos);

  // 3. Selected app with missing graph -> "The selected app has no workflow to run. Select the app again."
  const Json missingGraph = {
      {"nodes",
       Json::array({{{"id", "app"},
                     {"type", "nodetool.workflows.app_node.App"},
                     {"properties",
                      {{"app_id", "app-1"}, {"app_json", {{"name", "Demo"}}}}}}})},
      {"edges", Json::array()}};
  const RunResult r3 = runGraph(catalog, missingGraph, Json::object(), opts);
  CHECK(stats, r3.status == RunStatus::Failed);
  CHECK(stats,
        r3.jobError.find(
            "The selected app has no workflow to run. Select the app again.") !=
            std::string::npos);

  // 4. Child failure carries App "<name>" label.
  const Json failingApp = {
      {"nodes",
       Json::array({{{"id", "app"},
                     {"type", "nodetool.workflows.app_node.App"},
                     {"properties",
                      {{"app_id", "app-1"},
                       {"app_json",
                        {{"name", "Greeter"},
                         {"workflow_id", "wf-greeter"},
                         {"graph",
                          {{"nodes",
                            Json::array({{{"id", "boom"},
                                          {"type", "test.Fail"},
                                          {"properties", {{"message", "bad input"}}}}})},
                           {"edges", Json::array()}}}}}}}}})},
      {"edges", Json::array()}};
  const RunResult r4 = runGraph(catalog, failingApp, Json::object(), opts);
  CHECK(stats, r4.status == RunStatus::Failed);
  CHECK(stats, r4.jobError.find("App \"Greeter\" failed:") != std::string::npos);
  CHECK(stats, r4.jobError.find("bad input") != std::string::npos);
  CHECK(stats, Loop::current().liveFrames() == 0);
}

void appConstantsOverridesAndIncrementalStreaming(TestStats& stats) {
  auto spy = std::make_shared<SpyState>();
  FakeCatalog catalog(spy);

  const Json innerGraph = {
      {"nodes",
       Json::array({
           {{"id", "in_fixed"},
            {"type", "nodetool.input.StringInput"},
            {"data", {{"name", "fixed"}, {"value", "unused"}}}},
           {{"id", "in_override"},
            {"type", "nodetool.input.StringInput"},
            {"data", {{"name", "prefix"}, {"value", "unused"}}}},
           {{"id", "in_app_id"},
            {"type", "nodetool.input.StringInput"},
            {"data", {{"name", "app_id"}, {"value", "app_id_not_forwarded"}}}},
           {{"id", "combine"}, {"type", "test.Combine"}, {"properties", Json::object()}},
           {{"id", "meta_out"},
            {"type", "nodetool.output.Output"},
            {"data", {{"name", "meta"}, {"value", ""}}}},
           {{"id", "prod"},
            {"type", "test.StreamProducer"},
            {"properties", {{"count", 4}, {"prefix", "unused"}}}},
           {{"id", "item_out"},
            {"type", "nodetool.output.Output"},
            {"data", {{"name", "item"}, {"value", ""}}}},
       })},
      {"edges",
       Json::array({
           makeEdge("e1", "in_fixed", "output", "combine", "a"),
           makeEdge("e2", "in_override", "output", "combine", "b"),
           makeEdge("e3", "in_app_id", "output", "combine", "c"),
           makeEdge("e4", "combine", "output", "meta_out", "value"),
           makeEdge("e5", "in_override", "output", "prod", "prefix"),
           makeEdge("e6", "prod", "output", "item_out", "value"),
       })},
  };

  const Json appSnapshot = {
      {"name", "Streamer"},
      {"workflow_id", "wf-streamer"},
      {"constants", {{"fixed", "from_const"}, {"prefix", "const_prefix"}}},
      {"graph", innerGraph},
  };

  const Json parentGraph = {
      {"nodes",
       Json::array({
           {{"id", "p_prefix"}, {"type", "test.Input"}, {"name", "dyn_prefix"}},
           {{"id", "app"},
            {"name", "app"},
            {"type", "nodetool.workflows.app_node.App"},
            {"properties", {{"app_id", "app-stream"}, {"app_json", appSnapshot}}},
            {"dynamic_outputs",
             {{"item", {{"type", "any"}}}, {"meta", {{"type", "any"}}}}},
            {"dynamic_output_correlation",
             {{"item", {{"kind", "chunk"}, {"source", "__execution__"}}}}}},
           {{"id", "meta_final"},
            {"type", "nodetool.output.Output"},
            {"properties", {{"name", "meta_final"}, {"value", ""}}}},
           {{"id", "item_final"},
            {"type", "nodetool.output.Output"},
            {"properties", {{"name", "item_final"}, {"value", ""}}}},
       })},
      {"edges",
       Json::array({
           makeEdge("pe1", "p_prefix", "value", "app", "prefix"),
           makeEdge("pe2", "app", "meta", "meta_final", "value"),
           makeEdge("pe3", "app", "item", "item_final", "value"),
       })},
  };

  RunOptions opts;
  opts.jobId = "parent-job";
  opts.workflowId = "root-stream";
  const RunResult r = runGraph(catalog, parentGraph, {{"dyn_prefix", "live"}}, opts);
  CHECK(stats, r.status == RunStatus::Completed);
  Json itemUpdates = Json::array();
  Json metaUpdates = Json::array();
  for (const auto& msg : r.messages) {
    if (msg.value("type", std::string()) == "output_update") {
      if (msg.value("node_id", std::string()) == "item_final") {
        itemUpdates.push_back(msg["value"]);
      } else if (msg.value("node_id", std::string()) == "meta_final") {
        metaUpdates.push_back(msg["value"]);
      }
    }
    if (msg.value("type", std::string()) == "job_update") {
      CHECK(stats, msg.value("job_id", std::string()) == "parent-job");
    }
  }
  CHECK(stats, metaUpdates == Json::array({"from_const|live|app_id_not_forwarded"}));
  CHECK(stats, itemUpdates == Json::array({"live-0", "live-1", "live-2", "live-3"}));
  CHECK(stats, Loop::current().liveFrames() == 0);
}

Task<void> runEarlyStopCoroutine(
    TestStats* stats,
    NodeCatalog* catalog,
    Runner* parent,
    RunOptions opts,
    // Shared with test harness; see SpyState comment.
    std::shared_ptr<SpyState> spy,
    Json innerGraph) {
  auto executor = gr::makeSubgraphExecutor(*catalog, *parent, "app-node",
                                           std::move(opts), InnerGraphMode::App);
  const Json inputs = {
      {"app_id", "app-early"},
      {"app_json",
       {{"name", "Early"},
        {"workflow_id", "wf-early"},
        {"graph", std::move(innerGraph)}}},
  };

  auto frames = executor->genProcess(inputs);
  const std::optional<Json> firstFrame = co_await frames->next();
  CHECK(*stats, firstFrame.has_value());
  if (firstFrame.has_value()) {
    CHECK(*stats, *firstFrame == Json({{"item", "chunk-0"}}));
  }
  // Frame 0 arrived incrementally before the 50-item producer finished.
  CHECK(*stats, spy->producedCount < 50);

  // Consumer stops early: destroying FrameIterator must cancel child Runner.
  frames.reset();
}

void appEarlyStopCancelsChildRunner(TestStats& stats) {
  // Part A: Direct FrameIterator early destruction stops child before all 50 items.
  {
    auto spy = std::make_shared<SpyState>();
    FakeCatalog catalog(spy);
    RunOptions opts;
    opts.jobId = "direct-parent";
    opts.workflowId = "root-early";
    Runner parent(catalog, [](const Json&) {}, opts);

    const Json innerGraph = {
        {"nodes",
         Json::array({
             {{"id", "prod"},
              {"type", "test.StreamProducer"},
              {"properties", {{"count", 50}, {"prefix", "chunk"}}}},
             {{"id", "out"},
              {"type", "nodetool.output.Output"},
              {"properties", {{"name", "item"}, {"value", ""}}}},
         })},
        {"edges", Json::array({makeEdge("e1", "prod", "output", "out", "value")})},
    };

    auto task = runEarlyStopCoroutine(&stats, &catalog, &parent, opts, spy, innerGraph);
    Loop::current().run();
    task.get();
    CHECK(stats, spy->producedCount < 50);
    CHECK(stats, Loop::current().liveFrames() == 0);
  }

  // Part B: Parent Runner::cancel() triggered by downstream node on first item.
  {
    auto spy = std::make_shared<SpyState>();
    FakeCatalog catalog(spy);
    RunOptions opts;
    opts.jobId = "cancel-parent";
    opts.workflowId = "root-cancel";

    Runner parent(catalog, [](const Json&) {}, opts);
    spy->onFirstDownstream = [&parent] { parent.cancel(); };

    const Json innerGraph = {
        {"nodes",
         Json::array({
             {{"id", "prod"},
              {"type", "test.StreamProducer"},
              {"properties", {{"count", 50}, {"prefix", "val"}}}},
             {{"id", "out"},
              {"type", "nodetool.output.Output"},
              {"properties", {{"name", "item"}, {"value", ""}}}},
         })},
        {"edges", Json::array({makeEdge("e1", "prod", "output", "out", "value")})},
    };
    const Json parentGraph = {
        {"nodes",
         Json::array({
             {{"id", "app"},
              {"type", "nodetool.workflows.app_node.App"},
              {"properties",
               {{"app_id", "app-cancel"},
                {"app_json",
                 {{"name", "CancelMe"},
                  {"workflow_id", "wf-cancel"},
                  {"graph", innerGraph}}}}},
              {"dynamic_outputs", {{"item", {{"type", "any"}}}}},
              {"dynamic_output_correlation",
               {{"item", {{"kind", "chunk"}, {"source", "__execution__"}}}}}},
             {{"id", "sink"}, {"type", "test.CancelOnFirst"}, {"properties", Json::object()}},
         })},
        {"edges", Json::array({makeEdge("pe1", "app", "item", "sink", "value")})},
    };

    auto task = parent.run(parentGraph, Json::object());
    Loop::current().run();
    spy->onFirstDownstream = nullptr;
    CHECK(stats, task.get() == RunStatus::Cancelled);
    CHECK(stats, !spy->downstreamValues.empty());
    CHECK(stats, spy->downstreamValues.front() == "val-0");
    CHECK(stats, spy->producedCount < 50);
    CHECK(stats, Loop::current().liveFrames() == 0);
  }
}

void cycleDetectionAndDepthLimit(TestStats& stats) {
  FakeCatalog catalog;
  const std::string expectedSelf =
      "Workflow wf-self runs itself through an App or Workflow node.";

  // 1. Direct self-cycle: root workflowId "wf-self" invokes Workflow "wf-self".
  {
    RunOptions opts;
    opts.workflowId = "wf-self";
    const Json graph = {
        {"nodes",
         Json::array({{{"id", "wf"},
                       {"type", "nodetool.workflows.workflow_node.Workflow"},
                       {"properties",
                        {{"workflow_id", "wf-self"},
                         {"workflow_json",
                          {{"id", "wf-self"},
                           {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}}}}}}})},
        {"edges", Json::array()}};
    const RunResult r = runGraph(catalog, graph, Json::object(), opts);
    CHECK(stats, r.status == RunStatus::Failed);
    CHECK(stats, r.jobError.find(expectedSelf) != std::string::npos);
  }

  // 2. Nested cross-node cycle: root -> Workflow("wf-a") -> Subgraph -> App("wf-a").
  {
    RunOptions opts;
    opts.workflowId = "wf-root";
    const Json leafApp = {
        {"nodes",
         Json::array({{{"id", "inner_app"},
                       {"type", "nodetool.workflows.app_node.App"},
                       {"properties",
                        {{"app_id", "app-a"},
                         {"app_json",
                          {{"name", "LoopApp"},
                           {"workflow_id", "wf-a"},
                           {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}}}}}}})},
        {"edges", Json::array()}};
    const Json midSubgraph = {
        {"nodes",
         Json::array({{{"id", "mid_sub"},
                       {"type", "nodetool.workflows.subgraph.Subgraph"},
                       {"properties", {{"graph", leafApp}}}}})},
        {"edges", Json::array()}};
    const Json rootGraph = {
        {"nodes",
         Json::array({{{"id", "outer_wf"},
                       {"type", "nodetool.workflows.workflow_node.Workflow"},
                       {"properties",
                        {{"workflow_id", "wf-a"},
                         {"workflow_json", {{"id", "wf-a"}, {"graph", midSubgraph}}}}}}})},
        {"edges", Json::array()}};
    const RunResult r = runGraph(catalog, rootGraph, Json::object(), opts);
    CHECK(stats, r.status == RunStatus::Failed);
    CHECK(stats,
          r.jobError.find(
              "Workflow wf-a runs itself through an App or Workflow node.") !=
              std::string::npos);
  }

  // 3. Concurrent sibling Workflows targeting the same workflow_id are NOT a cycle.
  {
    RunOptions opts;
    opts.workflowId = "wf-root";
    const Json sharedInner = {
        {"nodes",
         Json::array({
             {{"id", "in"},
              {"type", "nodetool.input.StringInput"},
              {"properties", {{"name", "x"}, {"value", "ok"}}}},
             {{"id", "out"},
              {"type", "nodetool.output.Output"},
              {"properties", {{"name", "y"}, {"value", ""}}}},
         })},
        {"edges", Json::array({makeEdge("e", "in", "output", "out", "value")})}};
    const Json rootGraph = {
        {"nodes",
         Json::array({
             {{"id", "left"},
              {"name", "left"},
              {"type", "nodetool.workflows.workflow_node.Workflow"},
              {"properties",
               {{"workflow_id", "wf-shared"},
                {"workflow_json", {{"id", "wf-shared"}, {"graph", sharedInner}}},
                {"x", "L"}}}},
             {{"id", "right"},
              {"name", "right"},
              {"type", "nodetool.workflows.workflow_node.Workflow"},
              {"properties",
               {{"workflow_id", "wf-shared"},
                {"workflow_json", {{"id", "wf-shared"}, {"graph", sharedInner}}},
                {"x", "R"}}}},
         })},
        {"edges", Json::array()}};
    const RunResult r = runGraph(catalog, rootGraph, Json::object(), opts);
    CHECK(stats, r.status == RunStatus::Completed);
    CHECK(stats, r.outputs["left"] == Json::array({"L"}));
    CHECK(stats, r.outputs["right"] == Json::array({"R"}));
  }

  // 4. Existing Subgraph mode works unchanged inside a root workflowId.
  {
    RunOptions opts;
    opts.workflowId = "wf";
    const Json subInner = {
        {"nodes",
         Json::array({
             {{"id", "in"},
              {"type", "nodetool.input.StringInput"},
              {"properties", {{"name", "v"}, {"value", "sub-ok"}}}},
             {{"id", "out"},
              {"type", "nodetool.output.Output"},
              {"properties", {{"name", "res"}, {"value", ""}}}},
         })},
        {"edges", Json::array({makeEdge("e", "in", "output", "out", "value")})}};
    const Json rootGraph = {
        {"nodes",
         Json::array({{{"id", "sub"},
                       {"name", "sub"},
                       {"type", "nodetool.workflows.subgraph.Subgraph"},
                       {"properties", {{"graph", subInner}}}}})},
        {"edges", Json::array()}};
    const RunResult r = runGraph(catalog, rootGraph, Json::object(), opts);
    CHECK(stats, r.status == RunStatus::Completed);
    CHECK(stats, r.outputs["sub"] == Json::array({"sub-ok"}));
  }

  // 5. Nesting deeper than 8 levels fails with exact depth message.
  {
    Json nested = {
        {"nodes",
         Json::array({{{"id", "leaf"},
                       {"type", "nodetool.output.Output"},
                       {"properties", {{"name", "out"}, {"value", "ok"}}}}})},
        {"edges", Json::array()}};
    for (int depth = 9; depth >= 1; --depth) {
      nested = {
          {"nodes",
           Json::array({{{"id", "wf-" + std::to_string(depth)},
                         {"type", "nodetool.workflows.workflow_node.Workflow"},
                         {"properties",
                          {{"workflow_id", "wf-depth-" + std::to_string(depth)},
                           {"workflow_json",
                            {{"id", "wf-depth-" + std::to_string(depth)},
                             {"graph", nested}}}}}}})},
          {"edges", Json::array()}};
    }
    RunOptions opts;
    opts.workflowId = "wf-depth-0";
    const RunResult r = runGraph(catalog, nested, Json::object(), opts);
    CHECK(stats, r.status == RunStatus::Failed);
    CHECK(stats,
          r.jobError.find("Inner graphs are nested more than 8 levels deep.") !=
              std::string::npos);
  }

  CHECK(stats, Loop::current().liveFrames() == 0);
}

}  // namespace

int main() {
  TestStats stats;
  const std::vector<std::pair<const char*, std::function<void(TestStats&)>>> tests = {
      {"workflowMissingJsonReturnsEmpty", workflowMissingJsonReturnsEmpty},
      {"workflowForwardsParamsAndStripsOwnFields",
       workflowForwardsParamsAndStripsOwnFields},
      {"appErrorMessages", appErrorMessages},
      {"appConstantsOverridesAndIncrementalStreaming",
       appConstantsOverridesAndIncrementalStreaming},
      {"appEarlyStopCancelsChildRunner", appEarlyStopCancelsChildRunner},
      {"cycleDetectionAndDepthLimit", cycleDetectionAndDepthLimit},
  };
  for (const auto& [name, fn] : tests) {
    const int before = stats.failures;
    try {
      fn(stats);
    } catch (const std::exception& error) {
      ++stats.failures;
      std::fprintf(stderr, "EXCEPTION in %s: %s\n", name, error.what());
    }
    std::fprintf(stderr, "%s %s\n", stats.failures == before ? "PASS" : "FAIL", name);
  }
  std::fprintf(stderr, "%d checks, %d failed\n", stats.checks, stats.failures);
  return stats.failures == 0 ? 0 : 1;
}
