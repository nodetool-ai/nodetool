#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::runs {

enum class RunMode : std::uint8_t { Full, Selected, Preview };

// Immutable value, safe to hand to another thread.
struct RunRequest {
    std::string workflowId;
    std::string projectId;             // empty: Personal
    Bytes graph;                       // workflow JSON: a snapshot with "graph", or {nodes, edges}
    Bytes params;                      // JSON object
    Bytes triggerEvent;                // optional JSON object: {node_id, payload, input_id}
    std::vector<std::string> nodeIds;  // Selected and Preview
    RunMode mode = RunMode::Full;
    // The caller's job ID, 32 lowercase hexadecimal characters, so the caller can
    // track the run before start() completes. Empty: the backend makes one.
    std::string jobId;
};

// Immutable value. jobId is empty for a message that belongs to no run, such as
// prediction, system_stats or resource_change.
struct RunEvent {
    std::string jobId;
    Bytes message;                     // one run message as JSON
};

enum class LinkState : std::uint8_t { Ready, Connecting, Reconnecting, Down };

// Thread-safe. Callbacks arrive on the given Receiver. Operations run on the
// backend's lane, never on the calling thread.
class Runs {
public:
    virtual ~Runs() = default;
    virtual bool admits(const RunRequest& request) const = 0;
    virtual Op<std::string> start(RunRequest request) = 0;       // job id
    virtual Op<void> cancel(std::string jobId) = 0;
    virtual Op<void> updateNode(std::string jobId, std::string nodeId, Bytes properties) = 0;
    virtual Subscription watch(std::shared_ptr<Receiver> on,
                               std::function<void(const RunEvent&)> fn) = 0;
    // Delivers the current state at once, then every change.
    virtual Subscription watchLink(std::shared_ptr<Receiver> on,
                                   std::function<void(LinkState, int attempt)> fn) = 0;
    virtual std::string_view backend() const noexcept = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
};

// Empty, "default" and "personal:<user>" name Personal.
bool isPersonalProject(std::string_view projectId) noexcept;

// The parts of a workflow JSON that a run sends. Stateless and thread-safe.
struct RunGraph {
    std::string graph;      // {nodes, edges} without bypassed nodes and their edges, compact JSON
    std::string name;       // the snapshot's name, or empty
    std::string settings;   // the snapshot's settings object, or "{}"
};

// Invalid when the JSON has no nodes and edges arrays.
Result<RunGraph> runGraph(std::span<const std::byte> workflowJson);

// 32 lowercase hexadecimal characters from a random device. Thread-safe.
std::string newJobId();
// request.jobId, or a new job ID when it is empty.
std::string jobIdOf(const RunRequest& request);

Bytes bytesOf(std::string text);
std::string textOf(const Bytes& bytes);

} // namespace nodetool::runs
